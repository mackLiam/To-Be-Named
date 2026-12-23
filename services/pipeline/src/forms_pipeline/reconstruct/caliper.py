"""How far round the shin is, from its two edges in each view.

Joining views that do not quite line up can only make a leg wider: ten scans of one person
read a 349 mm calf as 359 to 391 mm and a 371 mm one as 357 to 410 mm (2026-12-22). The two
edges of the leg in one depth image do not depend on how views are joined. Each edge is a
line touching the leg, so a section's outline is described by its support function: how far
out the touching line lies in each direction. Its mean times 2 pi is the distance round
(Cauchy), and a view that slipped sideways moves one edge out and the other in, which
cancels.

Only the size comes from here. The shape, and where the front is, stay with the points.
Meters throughout, in the slice plane of depth._Axis.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

import numpy as np
from scipy.spatial import ConvexHull

CALIPER_VERSION = "1.0.0"

HEIGHTS = np.linspace(0.05, 0.95, 19)
SLAB_HALF_M = 0.008
# Round the section's middle: farther out is the other leg, the chair or the floor.
LEG_REACH_M = 0.085
MIN_SLAB_POINTS = 20
# A leg fills between these angles of a phone's view.
SPAN_RAD = (0.05, 0.9)
MIN_EDGES = 16
# The leg's edge lies this far beyond the middle of its last clean pixel: half that pixel,
# and the rim pixel that frame_points drops.
RIM_PX = 1.5
# A view may have slipped this much; the outline departs from round by about as much.
SLIP_M = 0.01
EDGE_NOISE_M = 0.003
EDGE_OUTLIER_M = 0.004
SOLVE_STEPS = 15
# Past these the two ways of measuring disagree about what the leg is.
SCALE_RANGE = (0.6, 1.15)
MIN_HEIGHTS = 12


@dataclass(frozen=True)
class View:
    """One depth image, moved along with the shin."""

    s: np.ndarray  # (N,) along the axis
    xy: np.ndarray  # (N, 2) in the slice plane, every pixel whatever its confidence
    cam: np.ndarray  # (2,)
    depth: np.ndarray  # (N,) along the camera's own axis
    focal_px: float


def _edges(view: View, at: float, middle: np.ndarray) -> list[tuple[float, float]]:
    """(direction, distance from middle) of the two lines from the camera touching the leg."""
    here = np.abs(view.s - at) < SLAB_HALF_M
    slab = view.xy[here]
    near = np.linalg.norm(slab - middle, axis=1) < LEG_REACH_M
    if near.sum() < MIN_SLAB_POINTS:
        return []
    ahead = middle - view.cam
    facing = np.arctan2(ahead[1], ahead[0])
    rel = slab - view.cam
    angle = np.mod(np.arctan2(rel[:, 1], rel[:, 0]) - facing + np.pi, 2 * np.pi) - np.pi
    # Seen at a slant, a pixel is wider in the slice plane than in the image.
    reach = np.linalg.norm(rel[near], axis=1)
    pixel_rad = float(np.median(view.depth[here][near] / reach)) / view.focal_px
    pixel = np.round(angle / pixel_rad).astype(int)
    lowest = int(pixel.min()) - 2
    seen = np.bincount(pixel - lowest, minlength=int(pixel.max()) - lowest + 3)
    on_leg = np.bincount(pixel - lowest, near, minlength=len(seen)) > 0.5 * np.maximum(seen, 1)
    if not (0 <= -lowest < len(on_leg)) or not on_leg[-lowest]:
        return []
    ends = []
    for way in (-1, 1):
        k = -lowest
        # One empty pixel is a hole, two are the edge.
        while on_leg[k + way] or (0 < k + 2 * way < len(on_leg) and on_leg[k + 2 * way]):
            k += way
        ends.append((k + lowest + way * RIM_PX) * pixel_rad)
    if not SPAN_RAD[0] < ends[1] - ends[0] < SPAN_RAD[1]:
        return []
    out = []
    for way, end in zip((-1, 1), ends, strict=True):
        ray = facing + end
        normal = way * np.array([-np.sin(ray), np.cos(ray)])
        out.append((float(np.arctan2(normal[1], normal[0])), float(normal @ (view.cam - middle))))
    return out


def _mean_support(edges: Sequence[tuple[int, float, float]]) -> float:
    """Mean support distance from (view, direction, distance), each view free to have slipped."""
    view, direction, distance = np.array(edges).T
    _, view = np.unique(view, return_inverse=True)
    n = int(view.max()) + 1
    row = np.arange(len(view))
    a = np.zeros((len(view), 5 + 2 * n))
    a[:, 0] = 1.0
    for col, turns in ((1, 2), (3, 3)):
        a[:, col], a[:, col + 1] = np.cos(turns * direction), np.sin(turns * direction)
    a[row, 5 + 2 * view], a[row, 6 + 2 * view] = np.cos(direction), np.sin(direction)
    prior = np.full(a.shape[1], (EDGE_NOISE_M / SLIP_M) ** 2)
    prior[0] = 1e-9
    w = np.ones(len(view))
    x = np.zeros(a.shape[1])
    for _ in range(SOLVE_STEPS):
        x = np.linalg.solve((a.T * w) @ a + np.diag(prior), a.T @ (w * distance))
        w = 1 / (1 + ((distance - a @ x) / EDGE_OUTLIER_M) ** 2)
    return float(x[0])


def girths(views: Sequence[View], s: np.ndarray, middles: np.ndarray) -> np.ndarray:
    """Distance round the leg at each height s; NaN where too few views show both edges."""
    out = np.full(len(s), np.nan)
    for i, (at, middle) in enumerate(zip(s, middles, strict=True)):
        edges = [(v, *edge) for v, view in enumerate(views) for edge in _edges(view, at, middle)]
        if len(edges) >= MIN_EDGES:
            out[i] = 2 * np.pi * _mean_support(edges)
    return out


def _round(ring: np.ndarray) -> float:
    hull = ring[ConvexHull(ring).vertices]  # a tape and an edge both skip hollows
    return float(np.linalg.norm(np.roll(hull, -1, axis=0) - hull, axis=1).sum())


def resize(
    rings: np.ndarray, ring_s: np.ndarray, views: Sequence[View], anterior: np.ndarray
) -> tuple[np.ndarray, np.ndarray] | None:
    """The sections (R, T, 2) at their measured size, and the scale of each. The shin's
    front line stays where it is. None when the edges were not seen well enough."""
    s = ring_s[0] + HEIGHTS * (ring_s[-1] - ring_s[0])
    near = [int(np.argmin(np.abs(ring_s - at))) for at in s]
    around = girths(views, s, rings[near].mean(axis=1))
    scale = around / np.array([_round(rings[k]) for k in near])
    ok = np.isfinite(scale) & (scale > SCALE_RANGE[0]) & (scale < SCALE_RANGE[1])
    if ok.sum() < MIN_HEIGHTS:
        return None
    # A cubic: how far joining smears a leg changes slowly along it.
    t = 2 * HEIGHTS - 1
    w = ok.astype(float)
    known = np.where(ok, scale, 1.0)
    fit = known
    for _ in range(6):
        fit = np.polyval(np.polyfit(t, known, 3, w=np.sqrt(w)), t)
        w = ok / (1 + ((known - fit) / 0.03) ** 2)
    each = np.interp(ring_s, s, fit)
    crest = rings[np.arange(len(rings)), np.argmax(rings @ anterior, axis=1)]
    return crest[:, None] + each[:, None, None] * (rings - crest[:, None]), each
