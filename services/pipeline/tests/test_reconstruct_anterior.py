"""The anatomical front (reconstruct/anterior.py): foot cue, camera cue, their choice.

Slice-plane convention in these tests: leg-local x across, z forward, so the true
front is (0, 1) and a toe-out of t degrees turns the foot by t toward -x.
"""

from __future__ import annotations

from dataclasses import replace

import numpy as np
import pytest

from forms_pipeline.bench.generate import build_case, sample_case, write_case
from forms_pipeline.bench.run import run_case
from forms_pipeline.reconstruct import anterior
from forms_pipeline.reconstruct.anterior import (
    FOOT_CONE_DEG,
    SOURCE_CAMERA,
    SOURCE_CAMERA_IN_CONE,
    SOURCE_FOOT,
    SOURCE_FOOT_CONE_EDGE,
    SOURCE_NONE,
    camera_direction,
    choose_anterior,
    foot_from_centers,
    foot_from_points,
    signed_angle_rad,
    to_world,
)

FRONT = np.array([0.0, 1.0])
ANKLE_H = 0.09  # reference adult, meters above the floor
LEG_LENGTH = 0.38


def unit(deg: float) -> np.ndarray:
    """Unit slice-plane vector deg degrees from the front, positive toward +x."""
    a = np.radians(deg)
    return np.array([np.sin(a), np.cos(a)])


def off_front_deg(v: np.ndarray) -> float:
    """Signed angle of v from the front, positive toward +x (as unit())."""
    return float(np.degrees(-signed_angle_rad(FRONT, v)))


def leg_points(
    toe_deg: float = 0.0,
    scale: float = 1.0,
    tilt_deg: float = 0.0,
    seen_from_deg: float | None = None,
    foot: bool = True,
    seed: int = 0,
) -> tuple[np.ndarray, np.ndarray, float, float]:
    """A noisy shin plus a flat foot as depth points: (s, xy, s_ankle, s_knee).

    The foot is an ellipse 0.26 m long (times scale) a quarter of it behind the ankle,
    turned toe_deg toward -x; the shin leans back tilt_deg about the ankle while the
    foot stays on the floor, and s, xy are along and across the leaning shin.
    seen_from_deg keeps only the surface within 80 degrees of that azimuth (a
    one-sided sweep); None keeps the front half-plane's 200 degrees round the front.
    """
    rng = np.random.default_rng(seed)
    ankle_h, length = ANKLE_H * scale, LEG_LENGTH * scale
    pts = []
    theta = rng.uniform(0.0, 2 * np.pi, 60000)
    h = rng.uniform(ankle_h - 0.03 * scale, ankle_h + length, len(theta))
    r = scale * (0.032 + 0.02 * np.sin(np.pi * np.clip((h / scale - 0.06) / 0.4, 0, 1)))
    shin = np.column_stack([r * np.cos(theta), h, r * np.sin(theta)])
    lean = np.radians(tilt_deg)
    pivot_h = 0.05 * scale
    dy, dz = shin[:, 1] - pivot_h, shin[:, 2]
    shin[:, 1] = pivot_h + dy * np.cos(lean) + dz * np.sin(lean)
    shin[:, 2] = -dy * np.sin(lean) + dz * np.cos(lean)
    pts.append(shin)
    if foot:
        theta = rng.uniform(0.0, 2 * np.pi, 30000)
        h = rng.uniform(0.012, 0.05, len(theta)) * scale
        grow = 1.0 - h / (0.06 * scale)  # the foot narrows and shortens upward
        a, b = 0.045 * scale * grow + 0.01, 0.13 * scale * grow + 0.01
        shift = 0.065 * scale * grow
        local = np.column_stack([a * np.cos(theta), b * np.sin(theta) + shift])
        turn = np.radians(-toe_deg)
        c, s = np.cos(turn), np.sin(turn)
        x = c * local[:, 0] + s * local[:, 1]
        z = -s * local[:, 0] + c * local[:, 1]
        pts.append(np.column_stack([x, h, z]))
    world = np.vstack(pts) + rng.normal(0.0, 0.0015, (sum(len(p) for p in pts), 3))
    azimuth = np.degrees(np.arctan2(world[:, 0], world[:, 2]))
    center, half = (0.0, 100.0) if seen_from_deg is None else (seen_from_deg, 80.0)
    world = world[np.abs((azimuth - center + 180.0) % 360.0 - 180.0) <= half]
    axis = np.array([0.0, np.cos(lean), -np.sin(lean)])
    across = np.array([0.0, np.sin(lean), np.cos(lean)])
    rel = world - np.array([0.0, pivot_h, 0.0])
    s = rel @ axis + pivot_h
    xy = np.column_stack([rel[:, 0], rel @ across])
    return s, xy, ankle_h, ankle_h + length


# --- foot from depth points -------------------------------------------------------------


@pytest.mark.parametrize("toe_deg", [-5.0, 0.0, 10.0, 15.0, 25.0])
def test_foot_points_follow_the_toe(toe_deg: float) -> None:
    foot = foot_from_points(*leg_points(toe_deg))
    assert foot is not None
    assert off_front_deg(foot) == pytest.approx(-toe_deg, abs=3.0)


@pytest.mark.parametrize("scale", [0.65, 1.25], ids=["child", "large"])
def test_foot_points_on_child_and_large_legs(scale: float) -> None:
    foot = foot_from_points(*leg_points(10.0, scale=scale))
    assert foot is not None
    assert off_front_deg(foot) == pytest.approx(-10.0, abs=3.0)


def test_foot_points_on_a_seated_leaning_shin() -> None:
    foot = foot_from_points(*leg_points(10.0, tilt_deg=25.0))
    assert foot is not None
    assert off_front_deg(foot) == pytest.approx(-10.0, abs=5.0)


@pytest.mark.parametrize("seen_from_deg", [-50.0, 50.0])
def test_foot_points_seen_from_one_side_still_point_forward(seen_from_deg: float) -> None:
    # A lopsided sweep sees one side of the foot; the toe tip is in view either way.
    foot = foot_from_points(*leg_points(10.0, seen_from_deg=seen_from_deg))
    assert foot is not None
    assert off_front_deg(foot) == pytest.approx(-10.0, abs=5.0)


def test_no_foot_in_the_points_is_no_cue() -> None:
    assert foot_from_points(*leg_points(foot=False)) is None


def test_points_ending_above_the_foot_band_are_no_cue() -> None:
    s, xy, s_ankle, s_knee = leg_points()
    above = s > s_ankle - 0.5 * anterior.FOOT_BAND_FRACTION * (s_knee - s_ankle)
    assert foot_from_points(s[above], xy[above], s_ankle, s_knee) is None


def test_foot_points_reject_a_bad_leg_length() -> None:
    s, xy, s_ankle, _ = leg_points()
    assert foot_from_points(s, xy, s_ankle, s_ankle) is None
    assert foot_from_points(s, xy, s_ankle, float("nan")) is None


def test_a_scattered_band_is_no_cue() -> None:
    # Clutter all round the ankle (not one toe): the toe points do not agree.
    rng = np.random.default_rng(1)
    s, xy, s_ankle, s_knee = leg_points(foot=False)
    theta = rng.uniform(0.0, 2 * np.pi, 5000)
    ring = 0.15 * np.column_stack([np.cos(theta), np.sin(theta)])
    s_all = np.concatenate([s, rng.uniform(0.01, 0.04, len(theta))])
    assert foot_from_points(s_all, np.vstack([xy, ring]), s_ankle, s_knee) is None


# --- foot from silhouette section centers ------------------------------------------------


def section_centers(
    toe_deg: float = 0.0, scale: float = 1.0, start: float = 0.012, malleolus: bool = False
) -> tuple[np.ndarray, np.ndarray, float, float]:
    """Section centers along the axis (s from the floor) for a foot turned toe_deg:
    0.065 m forward at the sole (times scale), none from 0.06 m up."""
    s = np.arange(start * scale, 0.5 * scale, 0.002)
    shift = 0.065 * scale * np.clip(1.0 - s / (0.06 * scale), 0.0, 1.0) ** 1.5
    centers = shift[:, None] * unit(-toe_deg) + np.array([0.004, -0.003])
    if malleolus:  # a backward bump just below the ankle, where the foot shift is small
        near = np.abs(s - 0.045 * scale) < 0.01 * scale
        centers[near] -= 0.006 * FRONT
    return s, centers, ANKLE_H * scale, (ANKLE_H + LEG_LENGTH) * scale


@pytest.mark.parametrize("toe_deg", [-10.0, 0.0, 15.0, 25.0])
def test_foot_centers_follow_the_toe(toe_deg: float) -> None:
    foot = foot_from_centers(*section_centers(toe_deg))
    assert foot is not None
    assert off_front_deg(foot) == pytest.approx(-toe_deg, abs=1.0)


@pytest.mark.parametrize("scale", [0.65, 1.25], ids=["child", "large"])
def test_foot_centers_ignore_a_malleolus_near_the_ankle(scale: float) -> None:
    foot = foot_from_centers(*section_centers(15.0, scale=scale, malleolus=True))
    assert foot is not None
    assert off_front_deg(foot) == pytest.approx(-15.0, abs=3.0)


def test_sections_starting_at_the_ankle_are_no_cue() -> None:
    assert foot_from_centers(*section_centers(start=0.08)) is None


def test_an_unshifted_band_is_no_cue() -> None:
    s, centers, s_ankle, s_knee = section_centers()
    flat = np.tile(centers[-1], (len(s), 1))
    assert foot_from_centers(s, flat, s_ankle, s_knee) is None


def test_unfitted_sections_are_skipped() -> None:
    s, centers, s_ankle, s_knee = section_centers(15.0)
    centers[::3] = np.nan
    foot = foot_from_centers(s, centers, s_ankle, s_knee)
    assert foot is not None
    assert off_front_deg(foot) == pytest.approx(-15.0, abs=1.0)
    assert foot_from_centers(s, np.full_like(centers, np.nan), s_ankle, s_knee) is None


# --- camera cue ---------------------------------------------------------------------------


def arc(center_deg: float, span_deg: float = 180.0, n: int = 25) -> np.ndarray:
    az = np.radians(np.linspace(center_deg - span_deg / 2, center_deg + span_deg / 2, n))
    return 0.5 * np.column_stack([np.sin(az), np.cos(az)])


def test_camera_cue_is_the_arc_center_wherever_the_user_stood() -> None:
    assert off_front_deg(camera_direction(arc(0.0))) == pytest.approx(0.0, abs=1e-9)
    # The failure this module exists for: a lopsided arc turns the camera cue with it.
    assert off_front_deg(camera_direction(arc(45.0))) == pytest.approx(45.0, abs=1e-9)


def test_cameras_all_round_have_no_front() -> None:
    ring = np.linspace(0.0, 2 * np.pi, 36, endpoint=False)
    around = 0.5 * np.column_stack([np.sin(ring), np.cos(ring)])
    assert camera_direction(around) is None
    assert camera_direction(np.zeros((0, 2))) is None
    assert off_front_deg(camera_direction(around[[34, 35, 0, 1, 2]])) == pytest.approx(0.0)


# --- the choice -----------------------------------------------------------------------------


def test_camera_inside_the_foot_cone_is_used_as_is() -> None:
    est = choose_anterior(unit(4.0), unit(-10.0))
    assert est.source == SOURCE_CAMERA_IN_CONE
    assert off_front_deg(est.direction) == pytest.approx(4.0)
    assert est.camera_disagreement_deg == pytest.approx(14.0)


@pytest.mark.parametrize("camera_deg", [-50.0, 50.0])
def test_lopsided_camera_is_pulled_to_the_cone_edge(camera_deg: float) -> None:
    toe_out = -10.0  # the foot, as the leg's front sees it
    est = choose_anterior(unit(camera_deg), unit(toe_out))
    assert est.source == SOURCE_FOOT_CONE_EDGE
    expected = toe_out + np.sign(camera_deg) * FOOT_CONE_DEG
    assert off_front_deg(est.direction) == pytest.approx(expected)
    assert est.camera_disagreement_deg == pytest.approx(abs(camera_deg - toe_out))
    assert np.linalg.norm(est.direction) == pytest.approx(1.0)


def test_worst_case_is_the_toe_angle_plus_the_cone() -> None:
    # Lopsided toward the same side the foot turns: the bound DESIGN.md 12.2 states.
    est = choose_anterior(unit(-60.0), unit(-20.0))
    assert abs(off_front_deg(est.direction)) == pytest.approx(20.0 + FOOT_CONE_DEG)


def test_missing_cues_fall_back_and_say_so() -> None:
    only_camera = choose_anterior(unit(40.0), None)
    assert only_camera.source == SOURCE_CAMERA and only_camera.camera_disagreement_deg is None
    assert off_front_deg(only_camera.direction) == pytest.approx(40.0)
    only_foot = choose_anterior(None, unit(-12.0))
    assert only_foot.source == SOURCE_FOOT and only_foot.camera_disagreement_deg is None
    neither = choose_anterior(None, None)
    assert neither.direction is None and neither.source == SOURCE_NONE


def test_to_world_maps_the_slice_plane_and_keeps_none() -> None:
    e1, e2 = np.array([1.0, 0.0, 0.0]), np.array([0.0, 0.0, -1.0])
    assert to_world(np.array([0.6, 0.8]), e1, e2) == pytest.approx([0.6, 0.0, -0.8])
    assert to_world(None, e1, e2) is None


@pytest.mark.parametrize("toe_deg", [15.0, -15.0])
@pytest.mark.parametrize("camera_deg", [-45.0, 0.0, 45.0])
def test_estimate_from_points_and_cameras_is_bounded_by_the_toe(
    toe_deg: float, camera_deg: float
) -> None:
    # 15 degrees of toe-out either way (left or right leg), cameras anywhere: the frame
    # stays within the toe angle plus the cone, where the camera alone was 45 off.
    foot = foot_from_points(*leg_points(toe_deg, seen_from_deg=camera_deg or None))
    est = choose_anterior(camera_direction(arc(camera_deg)), foot)
    assert abs(off_front_deg(est.direction)) <= abs(toe_deg) + FOOT_CONE_DEG + 3.0
    assert est.camera_disagreement_deg is not None


def test_a_centred_sweep_keeps_the_camera_front_despite_toe_out() -> None:
    foot = foot_from_points(*leg_points(10.0))
    est = choose_anterior(camera_direction(arc(0.0)), foot)
    assert est.source == SOURCE_CAMERA_IN_CONE
    assert off_front_deg(est.direction) == pytest.approx(0.0, abs=1e-9)


# --- end to end: a lopsided sweep through the production reconstruct and measure steps ---

LOPSIDED_ARC_DEG = 50.0
TOE_OUT_DEG = 10.0
# Arc turned away from the toe-out: the cone edge lands near the front. Toward it, both
# cues lean the same way and the frame lands near the toe-out plus the cone, plus the
# foot cue's lean toward the cameras (4 to 11 degrees at the smoke suite's half-size
# masks and depth, 0 to 6 at full size on bench seed 0).
OPPOSITE_SIDE_MAX_DEG = 15.0
SAME_SIDE_MAX_DEG = 40.0


@pytest.mark.parametrize("capture_type", ["lidar", "standard"])
@pytest.mark.parametrize("arc_sign", [1.0, -1.0], ids=["arc_away_from_toe", "arc_toward_toe"])
def test_lopsided_sweep_end_to_end_frame_is_near_the_front(
    capture_type: str, arc_sign: float, tmp_path
) -> None:
    case_id = f"{capture_type}-lopsided_sweep-00"
    spec = sample_case(case_id, capture_type, "lopsided_sweep", 1, tiny=True)
    # Bench legs turn the foot by section_angle_deg toward leg-local -x (a toe-out);
    # center_deg turns the arc toward +x.
    spec = replace(
        spec,
        leg=replace(spec.leg, section_angle_deg=TOE_OUT_DEG),
        sweep=replace(spec.sweep, center_deg=arc_sign * LOPSIDED_ARC_DEG),
    )
    write_case(build_case(spec), tmp_path / case_id)
    row = run_case(tmp_path / case_id)
    assert row["outcome"] == "measured", row.get("reason")
    assert row["method_used"] == ("depth" if capture_type == "lidar" else "silhouette")
    art = row["artifacts"]
    assert art["anterior_source"] == SOURCE_FOOT_CONE_EDGE
    assert art["anterior_camera_disagreement_deg"] > FOOT_CONE_DEG
    bound = OPPOSITE_SIDE_MAX_DEG if arc_sign > 0 else SAME_SIDE_MAX_DEG
    assert row["anterior_error_deg"] <= bound
    assert row["anterior_error_deg"] < LOPSIDED_ARC_DEG - 10.0  # the camera mean's error
