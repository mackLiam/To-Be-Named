"""The scanned leg for the 3D view (shape/scanned.py) and how the measure step saves it."""

from __future__ import annotations

import numpy as np
import pytest
import trimesh
from test_runner import FakeJobStore, FakeStorageClient

from forms_pipeline.cad.dispatch import CadDispatcher
from forms_pipeline.config import Settings
from forms_pipeline.extraction.measure import EXTRACTION_VERSION, extract_measurements
from forms_pipeline.jobs.runner import PAIR_ROW_VERSION, Job, JobContext, handle_measuring
from forms_pipeline.reconstruct.depth import _loft_rings
from forms_pipeline.shape.contract import LegModelError, parse_leg_model
from forms_pipeline.shape.scanned import scanned_leg_model

FRONT = [0.0, 1.0, 0.0]
UP = [0.0, 0.0, 1.0]
LENGTH = 340.0


def _leg_mesh() -> trimesh.Trimesh:
    """A 340 mm leg, front to +y, with a calf that swells backward and to +x."""
    z = np.linspace(0, LENGTH, 120)
    a = np.arange(64) * 2 * np.pi / 64
    half = np.interp(z, [0, 60, 240, 340], [36, 34, 58, 54])[:, None]
    lean = np.exp(-(((z - 230) / 60) ** 2))[:, None] * 14 * np.maximum(0, -np.sin(a)) ** 2
    x = half * np.cos(a) + lean
    y = 50 - 1.1 * half + 1.1 * half * np.sin(a)
    return _loft_rings(np.stack([x, y, np.broadcast_to(z[:, None], x.shape)], axis=-1))


def test_the_document_is_the_scanned_surface() -> None:
    doc = scanned_leg_model(_leg_mesh(), leg="R", anterior=FRONT, axis=UP)
    model = parse_leg_model(doc)
    assert model.leg == "R" and model.leg_length_mm == pytest.approx(LENGTH, abs=0.2)
    ring = np.array(model.rings[14].points)  # 238 mm up, the calf
    assert np.ptp(ring[:, 1]) == pytest.approx(2 * 1.1 * 57.9, abs=1.5)
    # The calf's lean survives; an ellipse would be symmetric about its middle.
    assert ring[np.argmin(ring[:, 1]), 0] > np.mean(ring[:, 0]) + 4
    # The front stays where it was scanned instead of being centred ring by ring.
    crests = np.array([r.crest[1] for r in model.rings])
    assert np.ptp(crests) < 1.5


def test_a_leg_with_no_known_front_has_no_document() -> None:
    with pytest.raises(LegModelError):
        scanned_leg_model(_leg_mesh(), leg="L", anterior=None, axis=UP)


def test_the_known_axis_gives_the_true_length() -> None:
    free = extract_measurements(_leg_mesh(), anterior=FRONT).values["Leg_Length"]
    held = extract_measurements(_leg_mesh(), anterior=FRONT, axis=UP).values["Leg_Length"]
    assert held == pytest.approx(LENGTH, abs=0.1)
    assert free > held + 1


@pytest.mark.parametrize("bad", [[0, 0, 0], [1.0, 0.0, 0.0], ["x"], [0, 0, float("nan")], "up"])
def test_an_unusable_axis_is_ignored(bad: object) -> None:
    plain = extract_measurements(_leg_mesh(), anterior=FRONT).values
    assert extract_measurements(_leg_mesh(), anterior=FRONT, axis=bad).values == plain  # type: ignore[arg-type]


def test_the_second_leg_makes_both_a_matched_pair() -> None:
    hints = {"anterior_world": FRONT, "axis_direction": UP, "method_used": "shin_tracking"}
    store = _measure("L", hints)
    assert set(store.leg_models) == {("scan-1", EXTRACTION_VERSION)}
    other = scanned_leg_model(_leg_mesh(), leg="R", anterior=FRONT, axis=UP)
    other["leg_length_mm"] = 370.0
    store = _measure("L", hints, other)
    pair = [store.leg_models[(s, PAIR_ROW_VERSION)] for s in ("scan-1", "scan-2")]
    assert [d["leg"] for d in pair] == ["L", "R"]
    assert abs(pair[0]["leg_length_mm"] - pair[1]["leg_length_mm"]) <= 8.0
    # The scan's own leg stays as it was measured.
    assert store.leg_models[("scan-2", EXTRACTION_VERSION)] == other


def _measure(leg: str | None, artifacts: dict, other: dict | None = None) -> FakeJobStore:
    store = FakeJobStore()
    store.leg = leg
    if other is not None:
        store.pair = {"scan-1", "scan-2"}
        store.leg_models[("scan-2", EXTRACTION_VERSION)] = other
    store.scans = {"scan-1": "owner/scan-1.obj"}
    storage = FakeStorageClient()
    storage.files[("meshes", "owner/scan-1.obj")] = _leg_mesh().export(file_type="obj").encode()
    ctx = JobContext(store, storage, CadDispatcher(Settings()))
    handle_measuring(
        Job("job-1", "scan-1", None, "measuring", "processing", 1, 3, None, artifacts), ctx
    )
    return store


def test_measuring_saves_the_leg_beside_the_measurements() -> None:
    hints = {"anterior_world": FRONT, "axis_direction": UP, "method_used": "shin_tracking"}
    store = _measure("L", hints)
    key = ("scan-1", EXTRACTION_VERSION)
    assert store.leg_models[key]["leg"] == "L"
    assert store.leg_models[key]["leg_length_mm"] == pytest.approx(
        store.measurements[key]["Leg_Length"], abs=0.1
    )


@pytest.mark.parametrize(("leg", "artifacts"), [(None, {"anterior_world": FRONT}), ("L", {})])
def test_no_picture_never_costs_the_scan(leg: str | None, artifacts: dict) -> None:
    store = _measure(leg, artifacts)
    assert store.leg_models == {}
    assert len(store.measurements) == 1 and len(store.completed) == 1
