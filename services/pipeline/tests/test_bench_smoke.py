"""The scan bench end to end on the smoke suite: generate, run, baseline, compare.

Keeps the harness from rotting: both capture types through the production steps,
a real case with partial tape truth, a case without truth, and determinism across
worker counts.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from forms_pipeline.bench.__main__ import main
from forms_pipeline.bench.score import LEG_LENGTH, TRUTH_FORMAT

SMOKE_CASES = ("lidar-clean-00", "lidar-realistic-00", "standard-clean-00",
               "standard-realistic-00")  # fmt: skip


@pytest.fixture(scope="module")
def bench(tmp_path_factory: pytest.TempPathFactory) -> dict[str, Path]:
    root = tmp_path_factory.mktemp("bench")
    corpus, out = root / "corpus", root / "results"
    assert main(["generate", "--suite", "smoke", "--out", str(corpus), "--jobs", "2"]) == 0
    source = corpus / "standard-clean-00"
    truth = json.loads((source / "truth.json").read_text())
    tape = corpus / "real-tape-00"
    shutil.copytree(source, tape)
    (tape / "truth.json").write_text(
        json.dumps(
            {
                "format": TRUTH_FORMAT,
                "version": 1,
                "source": "real",
                "measurements_mm": {LEG_LENGTH: truth["measurements_mm"][LEG_LENGTH]},
                "circumferences_mm": {"calf_max": truth["circumferences_mm"]["calf_max"]},
            }
        )
    )
    blind = corpus / "real-untaped-00"
    shutil.copytree(source, blind)
    (blind / "truth.json").unlink()
    assert main(["run", str(corpus), "--out", str(out), "--jobs", "2"]) == 0
    return {"corpus": corpus, "out": out, "root": root}


def _rows(results_dir: Path) -> dict[str, dict]:
    results = json.loads((results_dir / "results.json").read_text())
    return {r["case_id"]: r for r in results["cases"]}


def test_corpus_holds_exactly_the_upload_plus_truth(bench) -> None:
    corpus = bench["corpus"]
    manifest = json.loads((corpus / "corpus.json").read_text())
    assert manifest["suite"] == "smoke" and sorted(manifest["cases"]) == list(SMOKE_CASES)
    for case in SMOKE_CASES:
        names = {p.relative_to(corpus / case).parts[0] for p in (corpus / case).rglob("*")}
        assert names <= {"capture.json", "truth.json", "masks", "depth", "depth_conf"}
        assert not list((corpus / case).rglob("*.jpg"))
        depth_files = list((corpus / case / "depth").glob("*.png"))
        assert bool(depth_files) is case.startswith("lidar")


def test_every_case_runs_the_production_path(bench) -> None:
    rows = _rows(bench["out"])
    assert set(rows) == {*SMOKE_CASES, "real-tape-00", "real-untaped-00"}
    for case_id in ("lidar-clean-00", "standard-clean-00"):
        row = rows[case_id]
        assert row["outcome"] == "measured", row.get("reason")
        assert row["silent_bad"] is False
        assert abs(row["errors_mm"][LEG_LENGTH]) < 15.0
        assert row["artifacts"]["anterior_world"] is not None
    assert rows["lidar-clean-00"]["method_used"] == "depth"
    assert rows["standard-clean-00"]["method_used"] == "silhouette"
    assert {r["capture_type"] for r in rows.values()} == {"lidar", "standard"}
    for row in rows.values():
        assert row["outcome"] in ("measured", "retake", "invalid", "error")
        assert row["outcome"] != "error", row.get("reason")
    md = (bench["out"] / "results.md").read_text()
    assert "## By scenario family" in md and "lidar/realistic" in md


def test_real_cases_are_scored_on_the_truth_they_have(bench) -> None:
    rows = _rows(bench["out"])
    tape, blind = rows["real-tape-00"], rows["real-untaped-00"]
    assert (tape["source"], tape["family"], tape["capture_type"]) == ("real", "real", "standard")
    assert set(tape["errors_mm"]) == {LEG_LENGTH}
    assert set(tape["circumference_errors_mm"]) == {"calf_max"}
    assert tape["values_mm"] == rows["standard-clean-00"]["values_mm"]
    assert blind["source"] == "real" and blind["errors_mm"] == {}
    assert blind["silent_bad"] is None and blind["values_mm"] is not None


def test_results_do_not_depend_on_the_worker_count(bench) -> None:
    serial = bench["root"] / "serial"
    args = ["run", str(bench["corpus"]), "--out", str(serial), "--jobs", "1"]
    assert main([*args, "--filter", "standard-clean"]) == 0
    again = _rows(serial)["standard-clean-00"]
    first = _rows(bench["out"])["standard-clean-00"]
    again.pop("runtime_s")
    first.pop("runtime_s")
    assert again == first


def test_baseline_round_trip_compares_clean(bench, capsys: pytest.CaptureFixture[str]) -> None:
    results = bench["out"] / "results.json"
    baseline = bench["root"] / "baseline.json"
    assert main(["baseline", str(results), "--out", str(baseline)]) == 0
    assert baseline.stat().st_size < 64 * 1024
    assert main(["compare", str(baseline), str(results)]) == 0
    assert "No regressions." in capsys.readouterr().out


def test_the_worker_never_imports_the_bench() -> None:
    code = (
        "import sys, forms_pipeline.main, forms_pipeline.jobs.runner;"
        "bad = [m for m in sys.modules if m.startswith('forms_pipeline.bench')];"
        "sys.exit(1 if bad else 0)"
    )
    proc = subprocess.run([sys.executable, "-c", code], check=False)  # noqa: S603 - fixed argv
    assert proc.returncode == 0
