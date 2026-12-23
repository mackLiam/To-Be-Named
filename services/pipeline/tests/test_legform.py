"""Sections from a partly seen leg (reconstruct/legform.py), on a leg of known shape."""

from __future__ import annotations

import numpy as np
import pytest

from forms_pipeline.reconstruct.legform import blend_rings

RING_S = np.linspace(-0.30, 0.05, 80)
THETA = np.arange(64) * 2 * np.pi / 64
FRONT = 0.05


def _half_width(s: np.ndarray) -> np.ndarray:
    return np.interp(s, [-0.30, -0.25, -0.05, 0.05], [0.036, 0.034, 0.058, 0.055])


def _leg(seen_deg: float, seed: int = 0) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Points on an ellipse-section leg, front at FRONT, seen this far round it."""
    rng = np.random.default_rng(seed)
    s = rng.uniform(-0.32, 0.07, 150_000)
    a = np.pi / 2 + np.radians(rng.uniform(-seen_deg / 2, seen_deg / 2, s.size))
    half = _half_width(s)
    noise = rng.normal(0, 0.001, s.size)
    return s, half * np.cos(a) + noise, FRONT - 1.1 * half + 1.1 * half * np.sin(a) + noise


def _off_surface_mm(rings: np.ndarray, rows: slice) -> np.ndarray:
    half = _half_width(RING_S)[:, None]
    x, y = rings[..., 0] / half, (rings[..., 1] - FRONT + 1.1 * half) / (1.1 * half)
    return (np.abs(np.hypot(x, y) - 1) * half * 1000)[rows]


GUARD = slice(20, 64)  # the heights a guard covers


def test_the_front_is_the_scan_and_the_back_a_plausible_leg() -> None:
    rings = blend_rings(*_leg(230), RING_S, THETA)
    assert rings is not None
    off = _off_surface_mm(rings, GUARD)
    front = np.sin(THETA) > 0.0
    assert np.percentile(off[:, front], 90) < 1.0
    assert off[:, ~front].max() < 8.0


def test_the_unseen_back_has_no_lumps() -> None:
    rings = blend_rings(*_leg(200), RING_S, THETA)
    assert rings is not None
    # Straight behind, between the two corners of _half_width.
    back = rings[15:52, 48, 1]
    assert np.abs(np.diff(back, 2)).max() < 0.0005


def test_a_bump_on_the_shin_is_kept() -> None:
    s, side, ahead = _leg(230)
    bump = 0.004 * np.exp(-(((s + 0.12) / 0.03) ** 2) - (side / 0.02) ** 2) * (ahead > 0)
    plain, bumped = (blend_rings(s, side, a, RING_S, THETA) for a in (ahead, ahead + bump))
    assert plain is not None and bumped is not None
    at = int(np.argmin(np.abs(RING_S + 0.12)))
    assert bumped[at, 16, 1] - plain[at, 16, 1] == pytest.approx(0.004, abs=0.0015)


def test_the_other_leg_beside_it_is_ignored() -> None:
    s, side, ahead = _leg(230)
    keep = slice(0, 20_000)
    both = blend_rings(
        np.append(s, s[keep]),
        np.append(side, side[keep] + 0.17),
        np.append(ahead, ahead[keep]),
        RING_S,
        THETA,
    )
    assert both is not None
    assert np.percentile(_off_surface_mm(both, GUARD)[:, np.sin(THETA) > 0.0], 90) < 1.5


@pytest.mark.parametrize("part", ["few points", "one end only"])
def test_too_little_seen_gives_nothing(part: str) -> None:
    s, side, ahead = _leg(230)
    keep = slice(0, 300) if part == "few points" else s < -0.20
    assert blend_rings(s[keep], side[keep], ahead[keep], RING_S, THETA) is None
