"""The ankle walk: the leg's outline traced down from the calf, view by view.

Scan bench seed 0 (docs/SCAN-BENCH.md, standard tuning round two): from a helper's
height, or a phone held close, the camera looks down on the ankle by 32 to 44 degrees,
and in the views where the foot points away from the camera the foot rises into the
ankle's rows. Those outlines are the foot, the sections fitted there come out wide and
the ankle minimum lands where the foot stops showing: standard-close_framing-00 +11 mm
(Leg_Length -13, measured), lidar-helper-01 through the silhouette +16 mm (-19),
standard-helper-00 and -02 +23 and +22 mm (retaken by the v5 flank gate, as was
helper-01, whose ankle was right).

Synthetic tangent lines (exact ellipses, so the truth is known) pin the rule; the bench
cases pin it end to end.
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pytest
from scipy.interpolate import PchipInterpolator

from forms_pipeline.bench.generate import build_case, case_seed, sample_case, write_case
from forms_pipeline.bench.run import run_case
from forms_pipeline.reconstruct import silhouette
from forms_pipeline.reconstruct.bundle import parse_capture, validate_sweep_mask
from forms_pipeline.reconstruct.segment import BIN_M, meters_to_mm, profile_landmarks
from forms_pipeline.reconstruct.silhouette import (
    ANKLE_WALK_MIN_REACH_M,
    STEP_M,
    View,
    ankle_walk,
    reconstruct_silhouette,
)

LEG_LENGTH_TOLERANCE_MM = 15.0  # the bench's silent-bad bound (docs/SCAN-BENCH.md)

S = np.arange(0.0, 0.30, STEP_M)
ANKLE_S = 0.08
# Equivalent radius from the floor: the foot, an ankle minimum with equal flanks, the
# calf. Sections are ellipses 1.15 times as deep as wide, turned 20 degrees.
_RADIUS = PchipInterpolator(
    [0.0, 0.04, 0.06, ANKLE_S, 0.10, 0.20, 0.30], [0.060, 0.042, 0.035, 0.032, 0.035, 0.050, 0.045]
)
_RATIO, _ANGLE = 1.15, np.radians(20.0)
# A helper's arc round the front, 16 views over 200 degrees.
AZIMUTHS_DEG = np.linspace(-100.0, 100.0, 16)
# Where the foot starts showing in the contaminated views, and how far out it pushes
# their outlines there: a few millimetres at once, growing toward the floor as more of
# the foot shows.
FOOT_TOP_S = ANKLE_S + 0.03
FOOT_PUSH = (0.006, 1.0)  # (m at FOOT_TOP_S, m per m below it)


def _shape(s: float) -> np.ndarray:
    r = float(_RADIUS(s))
    semi = np.array([r / np.sqrt(_RATIO), r * np.sqrt(_RATIO)])
    c, sn = np.cos(_ANGLE), np.sin(_ANGLE)
    rot = np.array([[c, -sn], [sn, c]])
    return rot @ np.diag(semi**2) @ rot.T


def _true_params(s: float) -> np.ndarray:
    shape = _shape(s)
    return np.array([0.004, -0.002, shape[0, 0], shape[0, 1], shape[1, 1]])


def _lines(foot: np.ndarray, push: tuple[float, float] = FOOT_PUSH) -> np.ndarray:
    """(V, S, 2, 3) exact tangent lines of the true sections; the (view, edge) pairs
    flagged in foot (V, 2) show the foot instead below FOOT_TOP_S."""
    out = np.full((len(AZIMUTHS_DEG), len(S), 2, 3), np.nan)
    for j, sj in enumerate(S):
        p = _true_params(sj)
        shape = np.array([[p[2], p[3]], [p[3], p[4]]])
        for i, az in enumerate(np.radians(AZIMUTHS_DEG)):
            for side, sign in enumerate((-1.0, 1.0)):
                n = sign * np.array([-np.sin(az), np.cos(az)])
                c = -(n @ p[:2]) - np.sqrt(n @ shape @ n)
                if foot[i, side] and sj < FOOT_TOP_S:
                    c -= push[0] + push[1] * (FOOT_TOP_S - sj)
                out[i, j, side] = [n[0], n[1], c]
    return out


def _ankle_s(params: np.ndarray) -> float:
    """The landmark rule's ankle on these per-slice fits."""
    det = params[:, 2] * params[:, 4] - params[:, 3] ** 2
    diameter = 2.0 * np.sqrt(np.sqrt(det))
    grid = np.arange(S[0] + BIN_M / 2, S[-1], BIN_M)
    _, (ankle, _, _) = profile_landmarks(np.interp(grid, S, diameter))
    assert ankle is not None
    return float(grid[ankle])


def _walked(foot: np.ndarray, push: tuple[float, float] = FOOT_PUSH):
    lines = _lines(foot, push)
    params, rms = silhouette._fit_slices(lines)
    start = int(np.argmin(np.abs(S - 0.20)))  # the calf
    return params, ankle_walk(lines, params, rms, S, start)


def _feet(views: np.ndarray, edges: tuple[int, ...]) -> np.ndarray:
    foot = np.zeros((len(AZIMUTHS_DEG), 2), dtype=bool)
    for edge in edges:
        foot[views, edge] = True
    return foot


def test_clean_outlines_walk_to_the_floor_and_change_nothing() -> None:
    raw, (params, _, lowest) = _walked(_feet(np.zeros(len(AZIMUTHS_DEG), dtype=bool), ()))
    assert lowest == 0
    assert params == pytest.approx(raw, abs=1e-9)
    assert _ankle_s(params) == pytest.approx(ANKLE_S, abs=BIN_M)


def test_the_foot_in_a_few_views_lifts_the_ankle_and_the_walk_drops_those_views() -> None:
    # The far edge of the 5 views at the end of the arc: 5 of 32 lines.
    foot = _feet(AZIMUTHS_DEG > 40.0, (1,))
    raw, (params, _, lowest) = _walked(foot)
    # Without the walk the foot widens the sections up to FOOT_TOP_S and the ankle
    # minimum lands where it stops showing.
    assert _ankle_s(raw) - ANKLE_S > 0.02
    # With it, those lines leave the walk where the foot appears; the rest trace the
    # leg's true sections through the ankle and below.
    for j in np.flatnonzero((S >= ANKLE_S - 0.02) & (S <= FOOT_TOP_S)):
        assert params[j] == pytest.approx(_true_params(S[j]), abs=1e-6)
    assert _ankle_s(params) == pytest.approx(ANKLE_S, abs=BIN_M)
    assert _ankle_s(params) - S[lowest] >= ANKLE_WALK_MIN_REACH_M


def test_the_foot_in_too_many_views_stops_the_walk_and_hides_the_ankle() -> None:
    # Both edges of half the views: more lines than the walk may drop. It stops above
    # the true ankle and the sections below keep their own, foot-wide, fits.
    foot = _feet(AZIMUTHS_DEG > 0.0, (0, 1))
    raw, (params, _, lowest) = _walked(foot, (0.004, 0.5))
    assert ANKLE_S < S[lowest] <= FOOT_TOP_S
    assert params[:lowest] == pytest.approx(raw[:lowest])
    # The minimum the landmark rule then finds sits where the traced sections meet the
    # foot-wide ones, too close above the walk's end to be the ankle: the reconstruction
    # retakes (_ANKLE_HIDDEN) rather than measure it.
    assert _ankle_s(params) - S[lowest] < ANKLE_WALK_MIN_REACH_M


# --- the bench cases, end to end --------------------------------------------------------


def _bench_case(tmp_path: Path, case_id: str) -> dict:
    capture_type, family, _ = case_id.split("-")
    spec = sample_case(case_id, capture_type, family, case_seed(0, case_id))
    case_dir = tmp_path / case_id
    write_case(build_case(spec), case_dir)
    return run_case(case_dir)


# v5: helper-00 and -02 retaken (ankle 23 and 22 mm high), close_framing-00 measured
# -13 mm (ankle 11 mm high). v6: -2.2, +0.4 and -3.1 mm on the bench.
@pytest.mark.parametrize(
    ("case_id", "bound_mm"),
    [
        ("standard-helper-00", LEG_LENGTH_TOLERANCE_MM),
        ("standard-helper-02", LEG_LENGTH_TOLERANCE_MM),
        ("standard-close_framing-00", 8.0),
    ],
)
def test_bench_cases_seen_from_above_measure(tmp_path: Path, case_id: str, bound_mm: float) -> None:
    row = _bench_case(tmp_path, case_id)
    assert row["outcome"] == "measured", row.get("reason")
    assert abs(float(row["errors_mm"]["Leg_Length"])) <= bound_mm


def test_a_lidar_helper_sweep_falling_back_to_the_silhouette_finds_the_ankle() -> None:
    # The LiDAR path measures this case from depth; its silhouette fallback (taken when
    # depth fails) put the ankle 16 mm high and Leg_Length 19 mm short in v5, silently.
    case_id = "lidar-helper-01"
    spec = sample_case(case_id, "lidar", "helper", case_seed(0, case_id))
    built = build_case(spec)
    bundle = parse_capture(json.dumps(built.capture).encode(), sweep_enabled=True)
    views = [
        View(
            image.id,
            validate_sweep_mask(image, built.files[f"masks/{image.mask}"]),
            image.camera_to_world,
            image.intrinsics,
            image.tracking,
            image.joints,
        )
        for image in bundle.images
    ]
    result = reconstruct_silhouette(views, floor_y=bundle.floor_y)
    truth_mm = built.truth["params"]["landmark_leg_length_mm"] * (1.0 + spec.scale_error)
    assert meters_to_mm(result.artifacts["leg_length_m"]) == pytest.approx(truth_mm, abs=10.0)
