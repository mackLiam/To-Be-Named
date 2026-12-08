"""The anterior hint from reconstruction to the measure step.

reconstruct writes "anterior_world" through store.advance(artifacts=...);
advance_pipeline_job (0001_schema.sql) merges those artifacts into the SAME
pipeline_jobs row, whose next claim hands them to handle_measuring as
job.artifacts. These tests replay that hand-off with the in-memory fakes.
"""

from __future__ import annotations

import logging
from dataclasses import replace
from typing import Any

import pytest
import trimesh
from test_runner import FakeJobStore, FakeStorageClient, _dry_run_cad, _measuring_job
from test_silhouette import Job as ReconstructJob
from test_silhouette import _no_cli_settings, _silhouette_ctx, truth_mesh

from forms_pipeline.extraction import measure
from forms_pipeline.extraction.measure import EXTRACTION_VERSION, SLICE_FRACTIONS
from forms_pipeline.jobs import runner
from forms_pipeline.jobs.runner import JobContext, anterior_hint, handle_measuring
from forms_pipeline.reconstruct.handler import handle_reconstructing

WIDTHS = [f"{s}_{d}" for s in SLICE_FRACTIONS for d in ("OW", "OD")]
LEG_FRONT = (0.0, 0.0, 1.0)  # test_silhouette's leg-local and world front


def _job_with(artifacts: dict[str, Any]) -> runner.Job:
    return replace(_measuring_job("job-1", "scan-1"), artifacts=artifacts)


def _measure(mesh_obj: bytes, artifacts: dict[str, Any]) -> dict[str, float]:
    store = FakeJobStore()
    storage = FakeStorageClient(files={("meshes", "user-1/scan.obj"): mesh_obj})
    store.scans = {"scan-1": "user-1/scan.obj"}
    handle_measuring(_job_with(artifacts), JobContext(store, storage, _dry_run_cad()))
    assert [step for _, step, _ in store.completed] == ["measured"]
    return store.measurements[("scan-1", EXTRACTION_VERSION)]


def test_silhouette_hint_reaches_the_measure_step_and_fixes_the_frame(tmp_path) -> None:
    ctx = _silhouette_ctx()
    handle_reconstructing(ReconstructJob(), ctx, _no_cli_settings(tmp_path))
    _, step, advanced = ctx.store.advanced[-1]
    assert step == "measuring"
    # advance_pipeline_job merges these onto the row's artifacts: a fresh scan job's
    # are empty, so the next claim's job.artifacts is exactly this dict.
    merged = dict(advanced)
    obj = next(data for (_, path), data in ctx.storage.files.items() if path.endswith(".obj"))

    values = _measure(obj, merged)

    truth = trimesh.Trimesh(
        vertices=truth_mesh().vertices * 1000.0, faces=truth_mesh().faces, process=False
    )
    anatomical = measure.extract_measurements(truth, anterior=LEG_FRONT).values
    for key in WIDTHS:
        assert values[key] == pytest.approx(anatomical[key], rel=0.02), key


def test_measure_step_passes_the_artifact_to_extraction(
    frustum_mesh: trimesh.Trimesh, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen: list[Any] = []
    real = runner.extract_measurements

    def spy(mesh: trimesh.Trimesh, *, anterior: Any = None) -> measure.ExtractionResult:
        seen.append(anterior)
        return real(mesh, anterior=anterior)

    monkeypatch.setattr(runner, "extract_measurements", spy)
    obj = frustum_mesh.export(file_type="obj").encode("utf-8")
    _measure(obj, {"anterior_world": [1, 0.0, 0.0]})
    _measure(obj, {})
    assert seen == [[1.0, 0.0, 0.0], None]


def test_hint_turns_ow_od_on_the_frustum(frustum_mesh: trimesh.Trimesh) -> None:
    # conftest's frustum is wider along x than y; a front along +x makes x the depth.
    obj = frustum_mesh.export(file_type="obj").encode("utf-8")
    plain = _measure(obj, {})
    turned = _measure(obj, {"anterior_world": [1.0, 0.0, 0.0]})
    for name in SLICE_FRACTIONS:
        assert turned[f"{name}_OD"] == pytest.approx(plain[f"{name}_OW"], abs=0.5)
        assert turned[f"{name}_OW"] == pytest.approx(plain[f"{name}_OD"], abs=0.5)


@pytest.mark.parametrize(
    "bad",
    [
        [float("nan"), 0.0, 1.0],
        [float("inf"), 0.0, 1.0],
        [0, 0, 0],
        [1.0, 0.0],
        [1.0, 0.0, 0.0, 0.0],
        [True, 0, 0],
        ["1", "0", "0"],
        [10**400, 0, 0],
        "front",
        {"x": 1.0},
        7,
    ],
)
def test_malformed_artifact_is_ignored_with_a_log_line(
    bad: Any, frustum_mesh: trimesh.Trimesh, caplog: pytest.LogCaptureFixture
) -> None:
    obj = frustum_mesh.export(file_type="obj").encode("utf-8")
    with caplog.at_level(logging.WARNING, logger="forms_pipeline.jobs.runner"):
        values = _measure(obj, {"anterior_world": bad})
    assert values == _measure(obj, {})
    assert any("anterior_world" in r.getMessage() for r in caplog.records)


def test_absent_or_null_artifact_is_no_hint_without_a_log_line(
    caplog: pytest.LogCaptureFixture,
) -> None:
    with caplog.at_level(logging.WARNING, logger="forms_pipeline.jobs.runner"):
        assert anterior_hint(_job_with({})) is None
        assert anterior_hint(_job_with({"anterior_world": None})) is None
    assert not caplog.records


def test_hint_parallel_to_the_leg_axis_measures_as_pca(frustum_mesh: trimesh.Trimesh) -> None:
    # Well formed for the runner, unusable for extraction: still never a failure.
    obj = frustum_mesh.export(file_type="obj").encode("utf-8")
    assert _measure(obj, {"anterior_world": [0.0, 0.0, 1.0]}) == _measure(obj, {})
