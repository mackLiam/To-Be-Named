"""Shin sections from the scan where the leg was seen, a typical leg where it was not.

One person scanning their own leg shows the phone about 230 of its 360 degrees. Closing
each section on its own left lumps and shelves on the unseen calf (first real scans,
2026-12-22), so the customer's leg did not look like a leg. Here the whole surface is
one smooth ratio to a typical leg: pinned to the points where there are points, fading
to the typical leg over the back. The front is the scan; only the back is a guess.

Everything is in the axis frame (depth._Axis coordinates), meters.
"""

from __future__ import annotations

import numpy as np
from scipy import ndimage, sparse
from scipy.interpolate import PchipInterpolator
from scipy.sparse.linalg import spsolve

LEGFORM_VERSION = "1.0.0"

HEIGHTS = 61
ANGLES = 96
CELL_M = 0.003  # one point per cell, so slow parts of a sweep do not outvote the rest
CELL_MIN_POINTS = 2
END_MARGIN_M = 0.015
# Box about the axis that holds any shin; past it is the other leg, the foot or the chair.
REACH_SIDE_M = 0.085
REACH_BACK_M = 0.13
REACH_FRONT_M = 0.09

# Depth over width of a leg section up the shin, ankle to knee.
_DEPTH_AT = (0.0, 0.15, 0.35, 0.55, 0.72, 0.88, 1.0)
_DEPTH_RATIO = (1.25, 1.22, 1.14, 1.09, 1.07, 1.05, 1.05)
# How far the front of a section draws in toward the shin ridge.
RIDGE = 0.3
# Only this deep behind the front do the side edges count as the shin's width.
SIDE_DEPTH_M = 0.075
FRONT_HALF_M = 0.018
MIN_ROW_POINTS = 25

# The foot moves against the shin while someone scans themselves, which smears the ankle
# wide. Below the guard (it starts at 0.2, SLICE_FRACTIONS) the sides lean on typical
# ankle width instead, as a share of the calf's.
ANKLE_FADE = (0.05, 0.25)
_ANKLE_AT = (0.0, 0.1, 0.25)
_ANKLE_SHARE = (0.62, 0.58, 0.67)
ANKLE_MIN_TRUST = 0.1
FRONT_UP = 0.6  # sine of the angle above which a point is on the front, always trusted

# Smoothing. Angles and heights are penalised for bending, not for differing.
LINE_STIFF = 30.0
WIDTH_STIFF = 300.0
BEND_ROUND = 4.0
BEND_ALONG = 3.0
SLOPE_ALONG = 0.05
TYPICAL_WEIGHT = 0.004
# The rim of the seen area is grazing depth: full trust this many cells inside it.
RIM_CELLS = 4
OUTLIER_LOG = 0.03
MAX_LOG_RATIO = 0.35


def _line(values: np.ndarray, stiffness: float) -> np.ndarray:
    """Smooth, outlier-resistant line through values with gaps (NaN)."""
    ok = np.isfinite(values)
    x = np.where(ok, values, 0.0)
    bend = np.diff(np.eye(len(values)), 2, axis=0)
    w = ok.astype(float)
    fit = x
    for _ in range(4):
        fit = np.linalg.solve(np.diag(w) + stiffness * bend.T @ bend, w * x)
        off = np.where(ok, x - fit, 0.0)
        scale = max(1.5 * float(np.median(np.abs(off[ok]))), 5e-4)
        w = ok / (1 + (off / scale) ** 2)
    return fit


def _thin(points: np.ndarray) -> np.ndarray:
    cells = np.floor(points / CELL_M).astype(np.int64)
    _, inverse, count = np.unique(cells, axis=0, return_inverse=True, return_counts=True)
    inverse = inverse.ravel()
    mean = np.column_stack([np.bincount(inverse, points[:, c]) / count for c in range(3)])
    return mean[count >= CELL_MIN_POINTS]


def blend_rings(
    s: np.ndarray, side: np.ndarray, ahead: np.ndarray, ring_s: np.ndarray, theta: np.ndarray
) -> np.ndarray | None:
    """Closed sections (R, T, 2) as (side, ahead) at heights ring_s and angles theta
    (radians from +side toward +ahead). None when too little of the shin was seen.

    s, side, ahead: the leg's points along the axis, across it and toward the front."""
    lo, hi = float(ring_s[0]), float(ring_s[-1])
    z = np.linspace(lo, hi, HEIGHTS)
    step = z[1] - z[0]
    t = (z - lo) / (hi - lo)
    near = (s > lo - END_MARGIN_M) & (s < hi + END_MARGIN_M) & (np.abs(side) < REACH_SIDE_M)
    near &= (ahead > -REACH_BACK_M) & (ahead < REACH_FRONT_M)
    q = _thin(np.column_stack([s[near], side[near], ahead[near]]))

    front, middle, half = (np.full(HEIGHTS, np.nan) for _ in range(3))
    for j, at in enumerate(z):
        row = q[np.abs(q[:, 0] - at) < 0.007]
        if len(row) < MIN_ROW_POINTS:
            continue
        row = row[row[:, 2] > np.percentile(row[:, 2], 99) - SIDE_DEPTH_M]
        left, right = np.percentile(row[:, 1], [1, 99])
        middle[j], half[j] = (left + right) / 2, (right - left) / 2
        ridge = row[np.abs(row[:, 1] - middle[j]) < FRONT_HALF_M]
        if len(ridge) > 5:
            front[j] = np.percentile(ridge[:, 2], 95)
    if min(np.isfinite(front).sum(), np.isfinite(half).sum()) < HEIGHTS // 2:
        return None
    front, middle, half = (
        _line(front, LINE_STIFF),
        _line(middle, WIDTH_STIFF),
        _line(half, WIDTH_STIFF),
    )
    fade = np.clip((t - ANKLE_FADE[0]) / (ANKLE_FADE[1] - ANKLE_FADE[0]), 0.0, 1.0)
    fade = fade**2 * (3 - 2 * fade)
    slim = np.minimum(half, half.max() * np.interp(t, _ANKLE_AT, _ANKLE_SHARE))
    half = fade * half + (1 - fade) * slim
    depth = half * PchipInterpolator(_DEPTH_AT, _DEPTH_RATIO)(t)
    center = front - depth

    grid = np.arange(ANGLES) * 2 * np.pi / ANGLES
    up = np.sin(grid)
    typical = np.empty((HEIGHTS, ANGLES))
    for j in range(HEIGHTS):
        x = half[j] * np.cos(grid) * (1 - RIDGE * np.maximum(0, up) ** 2)
        y = depth[j] * up
        typical[j] = np.interp(
            grid, np.mod(np.arctan2(y, x), 2 * np.pi), np.hypot(x, y), period=2 * np.pi
        )

    row = np.clip(np.round((q[:, 0] - lo) / step).astype(int), 0, HEIGHTS - 1)
    dx = q[:, 1] - np.interp(q[:, 0], z, middle)
    dy = q[:, 2] - np.interp(q[:, 0], z, center)
    col = np.round(np.mod(np.arctan2(dy, dx), 2 * np.pi) / (2 * np.pi) * ANGLES).astype(int)
    col %= ANGLES
    ratio = np.log(np.maximum(np.hypot(dx, dy), 1e-6) / typical[row, col])
    # Farther out than this is the other leg, the chair or the foot.
    ok = np.abs(ratio) < MAX_LOG_RATIO
    seen_at, inverse = np.unique(row[ok] * ANGLES + col[ok], return_inverse=True)
    if len(seen_at) < HEIGHTS * ANGLES // 4:
        return None
    measured = np.zeros(HEIGHTS * ANGLES)
    measured[seen_at] = ndimage.median(ratio[ok], inverse, np.arange(len(seen_at)))
    seen = np.zeros(HEIGHTS * ANGLES, dtype=bool)
    seen[seen_at] = True

    # Distance from the rim, round the leg (tiled three times) and not off its ends.
    tiled = np.pad(np.tile(seen.reshape(HEIGHTS, ANGLES), 3), ((3, 3), (0, 0)), mode="edge")
    inside = ndimage.distance_transform_edt(ndimage.binary_closing(tiled, np.ones((3, 3))))
    if not tiled.all():
        inside = inside[3:-3, ANGLES : 2 * ANGLES]
        trust = np.clip(inside / RIM_CELLS, 0.05, 1.0).ravel() * seen
    else:
        trust = seen.astype(float)

    sides = np.where(up > FRONT_UP, 1.0, np.maximum(fade, ANKLE_MIN_TRUST)[:, None])
    trust = trust * sides.ravel()

    around = sparse.diags([1.0, -2.0, 1.0], [-1, 0, 1], shape=(ANGLES, ANGLES)).tolil()
    around[0, -1] = around[-1, 0] = 1.0
    bend_a = sparse.kron(sparse.eye(HEIGHTS), around.tocsr())
    bend_z = sparse.kron(sparse.csr_matrix(np.diff(np.eye(HEIGHTS), 2, axis=0)), sparse.eye(ANGLES))
    slope_z = sparse.kron(
        sparse.csr_matrix(np.diff(np.eye(HEIGHTS), 1, axis=0)), sparse.eye(ANGLES)
    )
    stiff = (
        BEND_ROUND * bend_a.T @ bend_a
        + BEND_ALONG * bend_z.T @ bend_z
        + SLOPE_ALONG * slope_z.T @ slope_z
    )
    weight = trust
    field = measured
    for _ in range(4):
        lhs = sparse.diags(weight + TYPICAL_WEIGHT) + stiff
        field = spsolve(lhs.tocsc(), weight * measured)
        weight = trust / (1 + ((measured - field) / OUTLIER_LOG) ** 2)
    radius = typical * np.exp(field.reshape(HEIGHTS, ANGLES))

    at_height = np.column_stack([np.interp(ring_s, z, radius[:, c]) for c in range(ANGLES)])
    wanted = np.mod(theta, 2 * np.pi)
    r = np.array([np.interp(wanted, grid, line, period=2 * np.pi) for line in at_height])
    return np.stack(
        [
            np.interp(ring_s, z, middle)[:, None] + r * np.cos(theta),
            np.interp(ring_s, z, center)[:, None] + r * np.sin(theta),
        ],
        axis=-1,
    )
