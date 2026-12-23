"""Distance round the shin from its edges in single views (reconstruct/caliper.py)."""

from __future__ import annotations

import numpy as np
import pytest

from forms_pipeline.reconstruct.caliper import View, girths, resize

HALF_W, HALF_D = 0.050, 0.056
FOCAL_PX = 190.0
S = np.linspace(0.0, 0.34, 35)
FRONT = np.array([0.0, 1.0])
ANGLES = np.arange(96) * 2 * np.pi / 96
RING = np.column_stack([HALF_W * np.cos(ANGLES), HALF_D * np.sin(ANGLES)])
TRUE_ROUND = float(np.linalg.norm(np.roll(RING, -1, axis=0) - RING, axis=1).sum())


def _view(bearing_deg: float, slip: tuple[float, float] = (0.0, 0.0), rise: float = 0.0) -> View:
    """An elliptic leg seen from half a meter; rise lifts the camera, which looks down at it.
    The rim pixel on either side is missing, as frame_points leaves it."""
    a = np.radians(bearing_deg)
    cam = 0.5 * np.array([np.cos(a), np.sin(a)])
    ahead = -cam / 0.5
    across = np.array([-ahead[1], ahead[0]])
    slant = np.hypot(0.5, rise) / 0.5
    cols = np.arange(-60, 61)
    rays = ahead + np.outer(cols * slant / FOCAL_PX, across)
    scale = np.array([1 / HALF_W, 1 / HALF_D])
    r, c = rays * scale, cam * scale
    qa, qb, qc = (r**2).sum(1), 2 * r @ c, c @ c - 1
    disc = qb**2 - 4 * qa * qc
    hit = np.flatnonzero(disc > 0)[1:-1]
    k = (-qb[hit] - np.sqrt(disc[hit])) / (2 * qa[hit])
    xy = cam + k[:, None] * rays[hit] + np.array(slip)
    heights = np.arange(-0.01, 0.351, 0.002)
    return View(
        s=np.repeat(heights, len(xy)),
        xy=np.tile(xy, (len(heights), 1)),
        cam=cam + np.array(slip),
        depth=np.tile(k * slant, len(heights)),
        focal_px=FOCAL_PX,
    )


def _sweep(**kwargs: float) -> list[View]:
    return [_view(b, **kwargs) for b in np.linspace(0, 180, 25)]


@pytest.mark.parametrize("rise", [0.0, 0.35], ids=["level", "looking down"])
def test_reads_the_distance_round_a_leg(rise: float) -> None:
    around = girths(_sweep(rise=rise), S[5:30:6], np.zeros((5, 2)))
    assert around == pytest.approx(TRUE_ROUND, rel=0.02)


def test_views_that_slipped_do_not_make_the_leg_bigger() -> None:
    rng = np.random.default_rng(0)
    views = [_view(b, tuple(rng.normal(0, 0.006, 2))) for b in np.linspace(0, 180, 25)]
    around = girths(views, S[5:30:6], np.zeros((5, 2)))
    assert around == pytest.approx(TRUE_ROUND, rel=0.03)


def test_a_leg_joined_too_wide_is_brought_back_about_its_front() -> None:
    wide = np.repeat(1.12 * RING[None], len(S), axis=0)
    sized = resize(wide, S, _sweep(), FRONT)
    assert sized is not None
    rings, scale = sized
    assert scale == pytest.approx(1 / 1.12, rel=0.025)
    front = np.argmax(wide[0] @ FRONT)
    assert rings[:, front] == pytest.approx(wide[:, front])


def test_other_things_in_view_are_not_the_leg() -> None:
    views = _sweep()
    for i, v in enumerate(views):
        wall = np.column_stack([np.linspace(-0.5, 0.5, 400), np.full(400, -0.4)])
        at = np.repeat(S[:, None], 400, axis=1).ravel()
        xy = np.tile(wall, (len(S), 1))
        views[i] = View(
            np.r_[v.s, at],
            np.vstack([v.xy, xy]),
            v.cam,
            np.r_[v.depth, np.linalg.norm(xy - v.cam, axis=1)],
            v.focal_px,
        )
    around = girths(views, S[5:30:6], np.zeros((5, 2)))
    assert np.nanmax(np.abs(around / TRUE_ROUND - 1)) < 0.04


def test_too_few_views_leave_the_sections_as_they_were() -> None:
    assert resize(np.repeat(RING[None], len(S), axis=0), S, _sweep()[:4], FRONT) is None


def test_a_size_far_from_the_joined_views_is_not_believed() -> None:
    assert resize(np.repeat(2 * RING[None], len(S), axis=0), S, _sweep(), FRONT) is None
