"""Shin tracking (reconstruct/shin.py) on simulated sweeps of legs that move.

Truth is the simulated leg from its ankle to its kneecap, which is where this path puts
the knee (depth.py uses the dip below the kneecap instead).
"""

from __future__ import annotations

import json
from dataclasses import replace

import lidar_synth
import numpy as np
import pytest
from lidar_synth import (
    NoiseConfig,
    SweepConfig,
    anchor_world,
    render_sweep,
    shape_errors_mm,
    true_landmarks,
)

from forms_pipeline.reconstruct import ReconstructionQualityError
from forms_pipeline.reconstruct.shin import (
    METHOD_SHIN,
    _Edges,
    ankle_and_knee,
    ankle_from_floor,
    knee_from_top,
    reconstruct_shin,
)

TO_KNEECAP_MM = (lidar_synth.KNEE_H + 0.035 - true_landmarks()[0]) * 1000.0
REALISTIC = SweepConfig(noise=NoiseConfig.realistic())


@pytest.mark.parametrize(
    ("cfg", "surface_mm"),
    [
        (SweepConfig(), 1.5),
        (REALISTIC, 4.5),
        (replace(REALISTIC, tilt_deg=40.0), 4.5),
        # 3.8 to 4.8 over three seeds with the edges' size, 4.0 to 4.5 without.
        (SweepConfig(noise=NoiseConfig.realistic(sway_m=0.03)), 5.0),
    ],
    ids=["clean", "realistic", "extended", "moving"],
)
def test_measures_the_shin(cfg: SweepConfig, surface_mm: float) -> None:
    result = reconstruct_shin(render_sweep(cfg), None, anchor_world=anchor_world(cfg))
    assert result.artifacts["leg_length_mm"] == pytest.approx(TO_KNEECAP_MM, abs=20.0)
    assert np.percentile(np.abs(shape_errors_mm(result.mesh, cfg)), 90) <= surface_mm
    assert result.mesh.is_watertight
    assert result.artifacts["method"] == METHOD_SHIN
    json.dumps(result.artifacts)  # lands in a jsonb column


def test_reports_how_far_the_leg_moved() -> None:
    cfg = SweepConfig(noise=NoiseConfig.realistic(sway_m=0.03))
    result = reconstruct_shin(render_sweep(cfg), None, anchor_world=anchor_world(cfg))
    assert 15.0 < result.artifacts["leg_motion_max_mm"] < 60.0


@pytest.mark.parametrize("frames", [(), render_sweep(replace(SweepConfig(), frames=4))])
def test_too_few_frames_is_a_retake(frames) -> None:
    with pytest.raises(ReconstructionQualityError, match="Please scan again"):
        reconstruct_shin(frames, None)


def test_no_leg_in_view_is_a_retake() -> None:
    cfg = SweepConfig(with_leg=False)
    with pytest.raises(ReconstructionQualityError):
        reconstruct_shin(render_sweep(cfg), None, anchor_world=anchor_world(cfg))


def _profile(front_mm: dict[float, float], width_mm: dict[float, float]) -> _Edges:
    s = np.arange(-0.36, 0.26, 0.01)
    front = np.interp(s, list(front_mm), list(front_mm.values())) / 1000.0
    width = np.interp(s, list(width_mm), list(width_mm.values())) / 1000.0
    return _Edges(s=s, front=front, middle=np.zeros_like(s), width=width)


WIDTH = {-0.36: 90.0, -0.28: 55.0, -0.05: 112.0, 0.10: 120.0, 0.26: 150.0}


def test_the_knee_is_the_kneecap_not_the_wider_thigh_above_it() -> None:
    edges = _profile({-0.36: 90, -0.28: 50, -0.02: 50, 0.06: 75, 0.26: 60}, WIDTH)
    s_ankle, s_knee = ankle_and_knee(edges)
    assert s_ankle == pytest.approx(-0.28, abs=0.01)
    assert s_knee == pytest.approx(0.055, abs=0.012)


def test_a_knee_bent_to_a_right_angle_is_where_the_front_falls_away() -> None:
    # The first barefoot scan, foot flat (2026-12-22): 3 mm of step, then a drop.
    front = {-0.36: 100, -0.28: 66, -0.22: 52, 0.0: 50, 0.07: 52, 0.10: 44, 0.13: 26, 0.26: 0}
    _, s_knee = ankle_and_knee(_profile(front, WIDTH))
    assert s_knee == pytest.approx(0.07, abs=0.015)


def test_a_front_that_never_steps_forward_has_no_knee() -> None:
    with pytest.raises(ReconstructionQualityError, match="knee"):
        ankle_and_knee(_profile({-0.36: 90, -0.28: 50, 0.26: 45}, WIDTH))


def test_a_leg_still_narrowing_at_the_edge_of_the_scan_has_no_ankle() -> None:
    width = {-0.36: 60.0, -0.05: 112.0, 0.26: 120.0}
    with pytest.raises(ReconstructionQualityError, match="ankle"):
        ankle_and_knee(_profile({-0.36: 50, -0.02: 50, 0.06: 75, 0.26: 60}, width))


def test_a_flat_foot_puts_the_ankle_at_its_share_of_the_knee_height() -> None:
    # Barefoot scan of 2026-12-22: narrowest place 138 mm up, knee 441 mm up.
    assert ankle_from_floor(-0.303, 0.0, -0.441) == pytest.approx(-0.353, abs=0.001)


def test_the_floor_never_raises_the_ankle() -> None:
    assert ankle_from_floor(-0.33, 0.0, -0.36) == -0.33
    assert ankle_from_floor(-0.33, 0.0, None) == -0.33


def test_a_bent_knee_is_placed_from_its_top_whatever_the_step_said() -> None:
    # Shin front level from the floor at 0 up to a knee whose top is at 0.50.
    s = np.arange(0.0, 0.60, 0.01)
    front = np.where(s <= 0.49, 0.05, 0.05 - (s - 0.49))
    edges = _Edges(s, front, np.zeros(len(s)), np.full(len(s), 0.1))
    for step in (0.40, 0.46):
        assert knee_from_top(edges, step, 0.0) == pytest.approx(0.854 * 0.50, abs=0.003)


def test_a_straight_leg_keeps_the_knee_it_had() -> None:
    s = np.arange(0.0, 0.60, 0.01)
    edges = _Edges(s, np.full(len(s), 0.05), np.zeros(len(s)), np.full(len(s), 0.1))
    assert knee_from_top(edges, 0.43, 0.0) == 0.43


@pytest.mark.parametrize("bend_deg", [3, 5, 10, 25])
def test_a_standing_leg_keeps_the_knee_it_had(bend_deg: float) -> None:
    # The thigh leans back slowly above the knee at 0.43: no top of a bent knee.
    s = np.arange(0.0, 0.62, 0.01)
    front = 0.05 - np.maximum(0.0, s - 0.45) * np.tan(np.radians(bend_deg))
    edges = _Edges(s, front, np.zeros(len(s)), np.full(len(s), 0.1))
    assert knee_from_top(edges, 0.43, 0.0) == 0.43
