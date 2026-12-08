"""Bench scoring, truth files, the regression gate and the local storage seam."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

import pytest

from forms_pipeline.bench import BenchError
from forms_pipeline.bench.__main__ import main
from forms_pipeline.bench.compare import (
    BASELINE_FORMAT,
    Thresholds,
    baseline_from_results,
    compare,
    family_changes,
    load_summary,
)
from forms_pipeline.bench.score import (
    GROUPS,
    LEG_LENGTH,
    V1_CAD_GROUPS,
    measurement_group,
    parse_truth,
    render_markdown,
    silent_bad,
    stats,
    summarize,
)
from forms_pipeline.bench.storage import CaseStorage, scan_id_for
from forms_pipeline.contract import MEASUREMENT_KEYS
from forms_pipeline.extraction.measure import SLICE_FRACTIONS

S1 = next(iter(SLICE_FRACTIONS))


def truth_doc(**fields: Any) -> bytes:
    doc = {"format": "forms.scan-bench-truth", "version": 1, "source": "real", **fields}
    return json.dumps(doc).encode()


# --- groups and truth ---------------------------------------------------------------------


def test_groups_come_from_the_schema_keys() -> None:
    assert {measurement_group(k) for k in MEASUREMENT_KEYS} == set(GROUPS)
    assert measurement_group(LEG_LENGTH) == LEG_LENGTH
    assert measurement_group(f"{S1}_OW") == "OW"
    assert len(GROUPS) == 7 and set(V1_CAD_GROUPS) <= set(GROUPS)


def test_partial_real_truth_is_accepted() -> None:
    truth = parse_truth(
        truth_doc(measurements_mm={LEG_LENGTH: 372}, circumferences_mm={"calf_max": 361.5})
    )
    assert truth["source"] == "real" and truth["family"] == "real"
    assert truth["measurements_mm"] == {LEG_LENGTH: 372.0}
    assert truth["circumferences_mm"] == {"calf_max": 361.5}
    assert truth["capture_type"] is None and truth["anterior_world"] is None
    assert parse_truth(truth_doc())["measurements_mm"] == {}


@pytest.mark.parametrize(
    "fields",
    [
        {"format": "other"},
        {"version": 2},
        {"source": "guess"},
        {"capture_type": "android"},
        {"family": "Bad Family"},
        {"measurements_mm": {"Calf": 300}},
        {"measurements_mm": {LEG_LENGTH: -1}},
        {"measurements_mm": {LEG_LENGTH: True}},
        {"measurements_mm": [1, 2]},
        {"circumferences_mm": {"thigh": 400}},
        {"anterior_world": [0, 0, 0]},
        {"anterior_world": [0, 1]},
    ],
)
def test_bad_truth_is_refused(fields: dict[str, Any]) -> None:
    doc = {"format": "forms.scan-bench-truth", "version": 1, "source": "real", **fields}
    with pytest.raises(BenchError):
        parse_truth(json.dumps(doc).encode())


def test_truth_that_is_not_json_or_too_large_is_refused() -> None:
    with pytest.raises(BenchError):
        parse_truth(b"{not json")
    with pytest.raises(BenchError):
        parse_truth(b" " * (1024 * 1024 + 1))


# --- one case -----------------------------------------------------------------------------


def test_silent_bad_uses_the_product_tolerances() -> None:
    ow, isw = f"{S1}_OW", f"{S1}_ISW"
    assert silent_bad("measured", {LEG_LENGTH: 15.0, ow: -6.0}) is False
    assert silent_bad("measured", {LEG_LENGTH: -15.1}) is True
    assert silent_bad("measured", {ow: 6.1}) is True
    assert silent_bad("measured", {isw: 40.0}) is None  # not judged on non-CAD groups
    assert silent_bad("retake", {LEG_LENGTH: 80.0}) is None  # a retake is never silent
    assert silent_bad("measured", {}) is None


def test_stats() -> None:
    s = stats([1.0, -3.0, 2.0])
    assert s["n"] == 3 and s["bias"] == pytest.approx(0.0)
    assert s["mean_abs"] == pytest.approx(2.0) and s["max_abs"] == 3.0
    assert stats([])["p90_abs"] is None


def _row(case_id: str, ctype: str, family: str, outcome: str, **kw: Any) -> dict[str, Any]:
    errors = kw.pop("errors_mm", {})
    return {
        "case_id": case_id,
        "capture_type": ctype,
        "family": family,
        "outcome": outcome,
        "errors_mm": errors,
        "silent_bad": silent_bad(outcome, errors),
        "runtime_s": 1.0,
        "circumference_errors_mm": {},
        **kw,
    }


ROWS = [
    _row("a", "lidar", "clean", "measured", errors_mm={LEG_LENGTH: 1.0, f"{S1}_OW": 0.5}),
    _row("b", "lidar", "sway", "measured", errors_mm={LEG_LENGTH: -20.0, f"{S1}_OD": 1.0}),
    _row("c", "lidar", "sway", "retake", reason="Hold still. Please scan again."),
    _row("d", "standard", "clean", "measured", errors_mm={LEG_LENGTH: 2.0}),
    _row("e", "standard", "clean", "error", reason="RuntimeError: boom"),
]


def test_summary_by_type_and_family() -> None:
    s = summarize(ROWS)
    lidar = s["by_type"]["lidar"]
    assert (lidar["cases"], lidar["measured"], lidar["retakes"]) == (3, 2, 1)
    assert lidar["retake_rate"] == pytest.approx(1 / 3)
    assert (lidar["silent_bad"], lidar["silent_bad_judged"]) == (1, 2)
    assert lidar["groups"][LEG_LENGTH]["n"] == 2
    assert lidar["retake_reasons"] == {"Hold still. Please scan again.": 1}
    assert s["by_type"]["standard"]["errors"] == 1
    assert set(s["by_family"]) == {"lidar/clean", "lidar/sway", "standard/clean"}
    md = render_markdown({"summary": s, "cases": ROWS, "corpus": {}, "code": {}})
    assert "not used by v1 CAD" in md and "SILENT BAD" in md and "| lidar/sway |" in md


# --- compare ------------------------------------------------------------------------------


def _results(rows: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "format": "forms.scan-bench-results",
        "corpus": {"suite": "standard", "seed": 0, "generator_version": "1"},
        "summary": summarize(rows),
        "cases": rows,
    }


def _regressed(checks) -> set[tuple[str, str]]:
    return {(c.scope, c.metric) for c in checks if c.regressed}


def test_identical_results_do_not_regress() -> None:
    checks, warnings = compare(_results(ROWS), _results(ROWS))
    assert _regressed(checks) == set() and warnings == []


def test_each_threshold_trips() -> None:
    base = _results(ROWS)
    worse_silent = [*ROWS[:3], _row("d", "standard", "clean", "measured",
                                    errors_mm={LEG_LENGTH: 30.0}), ROWS[4]]  # fmt: skip
    assert ("standard", "silent bad") in _regressed(compare(base, _results(worse_silent))[0])
    retake = [*ROWS[:3], _row("d", "standard", "clean", "retake", reason="x"), ROWS[4]]
    assert ("standard", "retake %") in _regressed(compare(base, _results(retake))[0])
    crashed = [*ROWS[:3], _row("d", "standard", "clean", "error"), ROWS[4]]
    assert ("standard", "errors + invalid") in _regressed(compare(base, _results(crashed))[0])
    drift = [_row("a", "lidar", "clean", "measured",
                  errors_mm={LEG_LENGTH: 1.0, f"{S1}_OW": 1.1}), *ROWS[1:]]  # fmt: skip
    assert ("lidar", "OW p90 abs mm") in _regressed(compare(base, _results(drift))[0])
    small = [_row("a", "lidar", "clean", "measured",
                  errors_mm={LEG_LENGTH: 1.0, f"{S1}_OW": 0.9}), *ROWS[1:]]  # fmt: skip
    assert _regressed(compare(base, _results(small))[0]) == set()


def test_retake_threshold_is_in_points() -> None:
    base = _results(ROWS)
    retake = [*ROWS[:3], _row("d", "standard", "clean", "retake", reason="x"), ROWS[4]]
    checks, _ = compare(base, _results(retake), Thresholds(retake_points=60.0))
    assert _regressed(checks) == set()


def test_corpus_mismatch_and_family_changes_are_reported() -> None:
    other = _results(ROWS[:3])
    other["corpus"] = {"suite": "smoke", "seed": 0, "generator_version": "1"}
    _, warnings = compare(_results(ROWS), other)
    assert any("suite" in w for w in warnings)
    assert any("standard" in w for w in warnings)
    changes = family_changes(_results(ROWS), _results([*ROWS[:2], ROWS[3], ROWS[4]]))
    assert changes == ["lidar/sway: retakes 1 -> 0"]


def test_baseline_is_compact_and_loadable(tmp_path: Path) -> None:
    results = _results([{**r, "artifacts": {"axis_point_m": [0.1] * 3}} for r in ROWS])
    baseline = baseline_from_results(results)
    assert baseline["format"] == BASELINE_FORMAT
    assert "artifacts" not in json.dumps(baseline)
    assert baseline["cases"][1]["leg_length_err_mm"] == -20.0
    path = tmp_path / "baseline.json"
    path.write_text(json.dumps(baseline))
    assert load_summary(path)["summary"]["by_type"]["lidar"]["cases"] == 3
    bad = tmp_path / "bad.json"
    bad.write_text(json.dumps({"format": "something"}))
    with pytest.raises(BenchError):
        load_summary(bad)


def test_cli_compare_exit_codes(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    base, same, worse = tmp_path / "a.json", tmp_path / "b.json", tmp_path / "c.json"
    base.write_text(json.dumps(_results(ROWS)))
    same.write_text(json.dumps(_results(ROWS)))
    retake = [*ROWS[:3], _row("d", "standard", "clean", "retake", reason="x"), ROWS[4]]
    worse.write_text(json.dumps(_results(retake)))
    assert main(["compare", str(base), str(same)]) == 0
    assert main(["compare", str(base), str(worse)]) == 1
    assert "REGRESSED" in capsys.readouterr().out
    assert main(["compare", str(base), str(tmp_path / "missing.json")]) == 2


# --- the storage seam ---------------------------------------------------------------------


def test_case_storage_serves_only_the_case_directory(tmp_path: Path) -> None:
    case = tmp_path / "case"
    (case / "masks").mkdir(parents=True)
    (case / "masks" / "000.png").write_bytes(b"mask")
    (tmp_path / "secret.txt").write_bytes(b"secret")
    os.symlink(tmp_path / "secret.txt", case / "masks" / "001.png")
    storage = CaseStorage(case, scan_id_for("case"))
    assert storage.download("meshes", f"{storage.prefix}masks/000.png") == b"mask"
    for path in (
        f"{storage.prefix}../secret.txt",
        f"{storage.prefix}masks/001.png",
        f"{storage.prefix}masks//000.png",
        "other-owner/x/masks/000.png",
        f"{storage.prefix}masks/404.png",
    ):
        with pytest.raises(FileNotFoundError):
            storage.download("meshes", path)
    with pytest.raises(FileNotFoundError):
        storage.download("stls", f"{storage.prefix}masks/000.png")
    storage.upload("meshes", "owner/scan.obj", b"obj", content_type="model/obj")
    assert storage.download("meshes", "owner/scan.obj") == b"obj"


def test_phantom_truth_defaults_its_family() -> None:
    doc = json.loads(truth_doc())
    doc["source"] = "phantom"
    assert parse_truth(json.dumps(doc).encode())["family"] == "phantom"
    doc["source"] = "synthetic"
    with pytest.raises(BenchError):  # synthetic truth must name its family
        parse_truth(json.dumps(doc).encode())


def test_git_commit_is_read_from_the_checkout_files(tmp_path: Path) -> None:
    from forms_pipeline.bench.run import git_commit

    sha = "a" * 40
    git = tmp_path / "repo" / ".git"
    (git / "refs" / "heads").mkdir(parents=True)
    (git / "HEAD").write_text("ref: refs/heads/develop\n")
    (git / "packed-refs").write_text(f"# pack\n{sha} refs/heads/develop\n")
    nested = tmp_path / "repo" / "src" / "pkg"
    nested.mkdir(parents=True)
    assert git_commit(nested) == sha
    (git / "refs" / "heads" / "develop").write_text("b" * 40 + "\n")
    assert git_commit(nested) == "b" * 40
    assert git_commit(tmp_path) is None
