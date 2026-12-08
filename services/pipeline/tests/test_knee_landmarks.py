"""Leg_Length landmark failures found by the scan bench (docs/SCAN-BENCH.md, knee pass).

Each root cause has a pure test on the rule and an end-to-end test on the bench case
that showed it, regenerated from its id and suite seed (a case depends only on those,
so the corpus need not be on disk):

- A ripple on the slope from the calf to the knee (the tibial tuberosity's plateau
  plus segmentation noise) was taken as the knee: standard-mask_eroded-00, -74 mm.
- A second waist below the ankle in a sparse LiDAR fit was taken as the ankle:
  lidar-sparse_limited-00, +40 mm.
- With a thigh onset (a bent knee, or just a shorts hem) the front-edge dip decided
  even when it contradicted the width dip: lidar-large-01, -12 mm.
- A helper's sweep from above sees the foot where the ankle should be; the minimum
  found is where the foot stops showing: standard-helper-00 and -02, -27 and -25 mm.
  Now a retake that says how to hold the phone.
- A bent knee's thigh tilted the triangulated axis past the tilt gate and the user
  was told to keep the shin upright (standard-bent_knee-01, shin lean 22 degrees);
  a profile running far up the thigh hid the ankle window (standard-bent_knee-00,
  told to show the foot). Both now name the bend.
"""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
from test_reconstruct_depth import _FRONT, _WIDTHS, _marks

from forms_pipeline.bench.generate import build_case, case_seed, sample_case, write_case
from forms_pipeline.bench.run import run_case
from forms_pipeline.reconstruct import ReconstructionQualityError, segment, silhouette
from forms_pipeline.reconstruct.depth import KNEE_FRONT_EDGE, KNEE_WIDTH_DIP, choose_knee
from forms_pipeline.reconstruct.segment import (
    BIN_M,
    KNEE_MIN_RISE_FRACTION,
    ankle_tied,
    ankle_window_cut,
    find_landmarks,
    profile_landmarks,
    rises_above,
)
from forms_pipeline.reconstruct.silhouette import ankle_flank_hidden

LEG_LENGTH_TOLERANCE_MM = 15.0  # the bench's silent-bad bound (docs/SCAN-BENCH.md)

# Smoothed-profile shape of a straight leg (mm per 5 mm bin from the floor): foot at bin
# 0, ankle minimum at 15, calf at 54, the dip below the kneecap at 91, then the thigh.
_BINS = np.arange(120)
_STRAIGHT_MM = np.interp(_BINS, [0, 15, 54, 91, 112, 119], [130.0, 68.0, 106.0, 89.5, 119.0, 122.0])


def _with_ripple(profile_mm: np.ndarray) -> np.ndarray:
    """A 4 mm bump at bin 78 on the slope down from the calf: just below it the smoothed
    profile has a local minimum the extremum window accepts, rising under 1% above."""
    return (profile_mm + 4.0 * np.exp(-0.5 * ((_BINS - 78) / 2.0) ** 2)) / 1000.0


def _ripple_minimum(widths: np.ndarray) -> int:
    found = [i for i in range(60, 85) if segment._is_extremum(widths, i, np.min)]
    assert len(found) == 1
    return found[0]


# --- the knee needs the kneecap's rise above it -----------------------------------------


def test_a_ripple_on_the_slope_from_the_calf_is_not_the_knee() -> None:
    widths, (_, calf, knee) = profile_landmarks(_with_ripple(_STRAIGHT_MM))
    ripple = _ripple_minimum(widths)
    assert calf is not None and calf < ripple
    assert knee is not None and abs(knee - 91) <= 2
    assert not rises_above(widths, ripple, KNEE_MIN_RISE_FRACTION)
    assert rises_above(widths, knee, KNEE_MIN_RISE_FRACTION)


def test_without_the_rise_rule_the_ripple_cuts_the_leg_short(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(segment, "KNEE_MIN_RISE_FRACTION", 0.0)
    widths, (_, _, knee) = profile_landmarks(_with_ripple(_STRAIGHT_MM))
    assert knee == _ripple_minimum(widths)  # about 90 mm short


def test_a_knee_with_nothing_rising_above_it_is_not_found() -> None:
    """The scan ends just above the dip: no kneecap rise in view, so no knee (a retake
    asking for the knee in view), never a guess."""
    flat = _STRAIGHT_MM.copy()
    flat[92:] = flat[91] + 0.5
    _, (ankle, calf, knee) = profile_landmarks(flat / 1000.0)
    assert ankle is not None and calf is not None
    assert knee is None


def test_rises_above_stops_at_a_lower_value() -> None:
    w = np.array([10.0, 9.0, 9.2, 8.5, 12.0])
    assert not rises_above(w, 1, 0.03)  # climbs 2% then falls below 9.0
    assert rises_above(w, 3, 0.03)
    assert not rises_above(w, 4, 0.03)  # nothing above the last bin


# --- one ankle ---------------------------------------------------------------------------


def _with_neck(profile_mm: np.ndarray, neck_mm: float) -> np.ndarray:
    """A second waist about 45 mm below the ankle, a 6 mm bump between them."""
    out = profile_mm.copy()
    out[:22] = np.interp(
        _BINS[:22], [0, 4, 8, 10, 13, 15, 18, 21], [130, 100, neck_mm, neck_mm, 76, 76, 68, 69.5]
    )
    out[18:] = np.interp(_BINS[18:], [18, 54, 91, 112, 119], [68, 106, 89.5, 119, 122])
    return out / 1000.0


def test_two_tied_waists_leave_the_ankle_unfound() -> None:
    widths, (ankle, _, _) = profile_landmarks(_with_neck(_STRAIGHT_MM, 67.5))
    assert ankle is None
    lower = int(segment.ANKLE_SEARCH_FRACTION * len(widths))
    foot = int(np.argmax(widths[:lower]))
    first = foot + int(np.argmin(widths[foot:lower]))
    assert ankle_tied(widths, first, foot, lower)


def test_a_clearly_narrower_waist_is_still_the_ankle() -> None:
    """A neck wider than the ankle by more than ANKLE_TIE_FRACTION is no tie."""
    _, (ankle, _, knee) = profile_landmarks(_with_neck(_STRAIGHT_MM, 72.0))
    assert ankle is not None and abs(ankle - 19) <= 1
    assert knee is not None


def test_the_straight_profile_reads_as_before() -> None:
    _, (ankle, calf, knee) = profile_landmarks(_STRAIGHT_MM / 1000.0)
    assert ankle is not None and abs(ankle - 15) <= 2
    assert calf is not None and abs(calf - 54) <= 2
    assert knee is not None and abs(knee - 91) <= 2
    assert find_landmarks(np.full(40, 0.08)) == (None, None, None)


def test_the_ankle_window_cut_is_shared_by_both_paths() -> None:
    bins = np.arange(130)
    widths = np.interp(bins, [0, 6, 22, 51, 60, 98, 129], [90, 99, 63, 100, 106, 89, 120]) / 1e3
    cut = ankle_window_cut(widths)
    assert cut is not None and int(cut * segment.ANKLE_SEARCH_FRACTION) <= 50
    assert ankle_window_cut(np.linspace(0.1, 0.05, 50)) is None


# --- depth: an onset does not overrule a confirmed width dip -----------------------------


def test_with_an_onset_a_width_dip_the_front_edge_confirms_decides() -> None:
    s, method = choose_knee(_marks(_WIDTHS, _FRONT, knee=89, onset=110))
    assert method == KNEE_WIDTH_DIP
    assert s == pytest.approx(89 * BIN_M, abs=BIN_M)


def test_with_an_onset_a_contradicted_width_dip_is_a_retake() -> None:
    with pytest.raises(ReconstructionQualityError, match="bent too far"):
        choose_knee(_marks(_WIDTHS, _FRONT, knee=80, onset=110))


def test_with_an_onset_and_no_width_dip_the_front_edge_decides() -> None:
    s, method = choose_knee(_marks(_WIDTHS, _FRONT, knee=None, onset=110))
    assert method == KNEE_FRONT_EDGE
    assert s == pytest.approx(91 * BIN_M, abs=BIN_M)


# --- silhouette: the sections below the ankle must fit the views ----------------------


def test_a_flank_the_views_disagree_on_hides_the_ankle() -> None:
    s = np.arange(0.0, 0.3, 0.002)
    rms = np.full(len(s), 0.0006)
    s_ankle = 0.1
    assert not ankle_flank_hidden(s, rms, s_ankle, 0.0006)
    band = (s >= s_ankle - 0.02) & (s < s_ankle - 0.01)
    rms[band] = 0.003
    assert ankle_flank_hidden(s, rms, s_ankle, 0.0006)
    # Noisy everywhere is no hidden ankle (the in-leg residual gate owns that).
    assert not ankle_flank_hidden(s, rms, s_ankle, 0.002)
    # Twice the leg's residual but under a millimetre: a tidy fit, not a hidden ankle.
    rms[band] = 0.0009
    assert not ankle_flank_hidden(s, rms, s_ankle, 0.0003)
    # No sections fitted below the ankle: nothing to judge.
    assert not ankle_flank_hidden(s, np.where(band, np.nan, rms), s_ankle, 0.0006)


def test_the_new_reasons_are_plain() -> None:
    for text in (silhouette._ANKLE_HIDDEN, silhouette._KNEE_BENT):
        assert "left" not in text.lower() and "right" not in text.lower()
        assert chr(0x2014) not in text and chr(0x2013) not in text
    assert "phone lower" in silhouette._ANKLE_HIDDEN


# --- the bench cases, end to end --------------------------------------------------------


def _bench_case(tmp_path: Path, case_id: str) -> dict:
    capture_type, family, _ = case_id.split("-")
    spec = sample_case(case_id, capture_type, family, case_seed(0, case_id))
    case_dir = tmp_path / case_id
    write_case(build_case(spec), case_dir)
    return run_case(case_dir)


def _leg_error_mm(row: dict) -> float:
    return float(row["errors_mm"]["Leg_Length"])


@pytest.mark.parametrize(
    "case_id", ["standard-mask_eroded-00", "lidar-large-01", "lidar-sparse_limited-00"]
)
def test_bench_cases_measure_within_tolerance(tmp_path: Path, case_id: str) -> None:
    row = _bench_case(tmp_path, case_id)
    assert row["outcome"] == "measured", row.get("reason")
    assert abs(_leg_error_mm(row)) <= LEG_LENGTH_TOLERANCE_MM


@pytest.mark.parametrize("case_id", ["standard-helper-00"])
def test_a_helper_sweep_from_above_is_a_retake_that_says_hold_lower(
    tmp_path: Path, case_id: str
) -> None:
    row = _bench_case(tmp_path, case_id)
    assert row["outcome"] == "retake"
    assert "hold the phone lower" in row.get("reason", "")


@pytest.mark.parametrize("case_id", ["standard-bent_knee-00", "standard-bent_knee-01"])
def test_a_bent_knee_is_named_as_the_bend(tmp_path: Path, case_id: str) -> None:
    row = _bench_case(tmp_path, case_id)
    assert row["outcome"] == "retake"
    assert "bent too far" in row.get("reason", "")
