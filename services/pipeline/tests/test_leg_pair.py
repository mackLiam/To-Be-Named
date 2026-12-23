"""Matching two scanned legs of one person (shape/pair.py)."""

from __future__ import annotations

import numpy as np
import pytest

from forms_pipeline.shape.contract import LEG_MODEL_FORMAT, LEG_MODEL_FRAME, parse_leg_model
from forms_pipeline.shape.pair import calf_muscles, match_pair

T = np.arange(21) / 20
A = np.arange(48) * 2 * np.pi / 48


def _doc(leg: str, length: float = 345.0, wider: float = 1.0, bump_mm: float = 0.0) -> dict:
    half = np.interp(T, [0, 0.1, 0.7, 1], [36, 33, 55, 52]) * wider
    front = 50 + bump_mm * np.exp(-(((T - 0.5) / 0.15) ** 2))
    rings = []
    for t, h, f in zip(T, half, front, strict=True):
        p = np.column_stack([h * np.cos(A), f - 1.1 * h + 1.1 * h * np.sin(A)]).round(1) + 0.0
        middle = ((p.min(axis=0) + p.max(axis=0)) / 2).round(1).tolist()
        rings.append({"t": round(float(t), 2), "center": middle, "crest": p[12].tolist()})
        rings[-1]["points"] = p.tolist()
    return {
        "format": LEG_MODEL_FORMAT,
        "version": 1,
        "leg": leg,
        "units": "mm",
        "frame": LEG_MODEL_FRAME,
        "estimator_version": "1.0.0",
        "prior_version": "1.0.0",
        "leg_length_mm": length,
        "rings": rings,
        "fit_check": "none",
        "fit_action": None,
    }


def _points(doc: dict) -> np.ndarray:
    return np.array([r["points"] for r in doc["rings"]])


def _girth(doc: dict) -> np.ndarray:
    p = _points(doc)
    return np.linalg.norm(np.roll(p, -1, axis=1) - p, axis=2).sum(axis=1)


def test_a_scan_that_came_out_wide_is_brought_to_the_narrower_one() -> None:
    left, right = match_pair(_doc("L"), _doc("R", length=375.0, wider=1.2))
    ratio = _girth(right) / _girth(left)
    assert ratio.min() > 1.0 and ratio.max() < 1.045  # still the bigger leg
    assert _girth(left).max() < 1.07 * _girth(_doc("L")).max()
    assert 0 < right["leg_length_mm"] - left["leg_length_mm"] <= 8.0
    parse_leg_model(left)
    parse_leg_model(right)


def test_equal_legs_come_out_as_mirror_images() -> None:
    left, right = match_pair(_doc("L"), _doc("R"))
    mirrored = _points(right)[:, (24 - np.arange(48)) % 48] * [-1.0, 1.0]
    assert np.abs(_points(left) - mirrored).max() <= 0.11


def test_each_leg_keeps_its_own_shin_line() -> None:
    left, right = match_pair(_doc("L"), _doc("R", bump_mm=4.0))
    fronts = [_points(d)[:, 12, 1] for d in (left, right)]
    assert (fronts[1] - fronts[0])[10] == pytest.approx(4.0, abs=0.3)
    assert np.abs(fronts[0] - 50).max() < 0.3


def test_the_muscles_leave_the_scanned_front_and_the_size_alone() -> None:
    muscles = calf_muscles(T)
    assert np.all(muscles[:, 1:24] == 0)
    assert np.abs(muscles.mean(axis=1)).max() < 1e-9
    assert np.abs(muscles).max() < 0.12


def test_legs_in_the_wrong_order_are_refused() -> None:
    with pytest.raises(ValueError):
        match_pair(_doc("R"), _doc("L"))
