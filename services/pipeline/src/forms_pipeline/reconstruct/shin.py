"""LiDAR reconstruction that follows the shin from frame to frame (docs/DESIGN.md 5).

depth.py assumes a leg that stands still and close to upright. On the first real scans
(2026-12-22) one person scanned their own extended leg: it lay 35 to 50 degrees from
vertical, moved up to 80 mm while they reached round it, and the foot turned against
the shin. This path makes none of those assumptions:

1. Tracking. Starting at the middle frame, each frame's shin points are aligned
   (point to plane) to the surface built so far, starting from its neighbour's pose, so
   leg motion only has to be small between consecutive frames. Only a cylinder round
   the shin takes part: the foot and the floor move differently.
2. Axis. The shin's front edge is nearly straight and always in view, while the back of
   the calf is often unseen and pulls fitted section centers sideways. The axis is
   parallel to that edge in the sagittal plane and follows the side edges' midline.
3. Sections follow the points where the leg was seen and a typical leg where it was
   not (legform.py), or depth.py's contours when too little was seen for that. How far
   round each is comes from the leg's edges in the single views (caliper.py).
4. Landmarks. The ankle is the narrowest place above the foot, the knee the front
   edge's step onto the kneecap, or its fall over a bent one. Checked against one
   person's approximate tape only, which is why the artifacts say "estimated".

Works in ARKit meters like the rest of reconstruct/.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, replace
from typing import Any

import numpy as np
from scipy import ndimage
from scipy.spatial import cKDTree

from forms_pipeline.reconstruct import depth as d
from forms_pipeline.reconstruct.anterior import to_world
from forms_pipeline.reconstruct.caliper import CALIPER_VERSION, View, resize
from forms_pipeline.reconstruct.legform import LEGFORM_VERSION, blend_rings
from forms_pipeline.reconstruct.segment import meters_to_mm

METHOD_SHIN = "shin_tracking"
SHIN_VERSION = 5

# Tracking cylinder about the shin's middle.
TRACK_HALF_M = 0.20
TRACK_RADIUS_M = 0.10
TRACK_VOXEL_M = 0.006
# Points this close to the floor are floor or foot.
TRACK_FLOOR_CLEARANCE_M = 0.06
SEED_FLOOR_CLEARANCE_M = 0.08
FLOOR_CUT_M = 0.025
SEED_RADIUS_M = 0.085
ALIGN_STEPS = 14
ALIGN_COARSE_STEPS = 5
ALIGN_COARSE_REACH_M = 0.03
ALIGN_REACH_M = 0.012
ALIGN_NORMAL_COS = 0.7
ALIGN_MIN_POINTS = 100
ALIGN_SOFT_M = 0.003
# Prior toward the neighbour's pose: a shin barely resists its own twist and slide.
ALIGN_ROT_PRIOR = 7.5e-4
ALIGN_SHIFT_PRIOR = 1e-2
NEW_SURFACE_M = 0.004
# Good real frames leave 1.0 to 1.4 mm; beyond this the frame did not lock on.
MAX_TRACK_RESIDUAL_M = 0.003
MIN_TRACKED_FRACTION = 0.6

EDGE_STEP_M = 0.01
EDGE_RANGE_M = (-0.40, 0.26)
EDGE_START_BAND_M = (-0.13, 0.05)
EDGE_STRAIGHT_M = 0.004
EDGE_MIN_STRAIGHT_M = 0.10
AXIS_DEPTH_M = 0.05  # how far the axis runs behind the front edge
AXIS_STEPS = 12
# Widening below a minimum that makes it the ankle and not a ripple.
ANKLE_WIDENS_M = 0.008
# Ankle bone height over kneecap height, foot flat. One person's tape gives 0.21 to 0.23;
# body-segment tables put it a little lower. Used up to this lean of the shin.
ANKLE_OF_KNEE = 0.20
FLAT_FOOT_TILT_DEG = 35.0
# The knee is where the front's step onto the kneecap reaches KNEECAP_FRACTION of its
# height: the kneecap's top is flat, so the peak itself wanders. Real kneecaps stepped
# 14 to 36 mm (one person, 2026-12-22), the simulated leg's 7 mm.
KNEE_STEP_WINDOW_M = 0.12
KNEE_RANGE_M = (0.24, 0.50)
KNEECAP_RISE_M = 0.004
KNEECAP_FRACTION = 0.9
# Falling this far behind the shin's front edge is the top of a bent knee.
KNEE_FALL_M = 0.012
# A top: nothing within this reach above it stands further forward by more than FLAT.
KNEECAP_TOP_M = 0.03
KNEECAP_FLAT_M = 0.001
CALF_SEARCH_M = 0.05
# The middle of the kneecap, as a share of the way from the floor to where the front has
# fallen KNEE_TOP_FALL_M away over a bent knee. One person's tape, eight scans.
KNEE_OF_TOP = 0.854
KNEE_TOP_FALL_M = 0.010
# How far the front falls in the next 20 mm over a knee bent to sit: 13 mm or more on real
# scans. A standing leg's thigh drifts back slower, and says nothing about the knee.
KNEE_TOP_STEEP_M = 0.012
MIN_COVERAGE_DEG = 130.0

_LOST = "The leg moved too much to follow; rest your foot on the floor and move slowly."


@dataclass(frozen=True)
class _Tracked:
    points: list[np.ndarray]
    off_floor: list[np.ndarray]  # the same without floor points
    cams: np.ndarray
    residuals: np.ndarray
    shift_max_m: float
    total: int
    poses: list[tuple[int, np.ndarray, np.ndarray]]  # frame, rotation, shift


def _thin(points: np.ndarray, cell: float) -> np.ndarray:
    if len(points) == 0:
        return points
    _, first = np.unique(d._cell_keys(points, cell), return_index=True)
    return points[np.sort(first)]


def _normals(points: np.ndarray, cam: np.ndarray) -> np.ndarray:
    """Unit surface normals facing the camera, from each point's 14 neighbours."""
    _, near = cKDTree(points).query(points, k=min(14, len(points)))
    rel = points[near] - points[near].mean(axis=1, keepdims=True)
    normals = np.linalg.eigh(np.einsum("nki,nkj->nij", rel, rel))[1][:, :, 0]
    sign = np.sign(((cam - points) * normals).sum(axis=1))
    return normals * np.where(sign == 0, 1.0, sign)[:, None]


def _seed_axis(points: np.ndarray, focus: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """(direction, center) of the elongated blob the cameras look at."""
    near = points[np.linalg.norm(points - focus, axis=1) < 0.15]
    center, direction = focus, np.array([0.0, 1.0, 0.0])
    for _ in range(8):
        if len(near) < d.MIN_SLICE_POINTS:
            raise d._retake(d._NO_LEG)
        center = near.mean(axis=0)
        direction = np.linalg.svd(near - center, full_matrices=False)[2][0]
        rel = points - center
        s = rel @ direction
        off = np.linalg.norm(rel - s[:, None] * direction, axis=1)
        near = points[(np.abs(s) < 0.14) & (off < SEED_RADIUS_M)]
    return (direction if direction[1] >= 0 else -direction), center


def _align(
    src: np.ndarray,
    normals: np.ndarray,
    pose: tuple[np.ndarray, np.ndarray],
    model: tuple[np.ndarray, np.ndarray, cKDTree],
    pivot: np.ndarray,
) -> tuple[tuple[np.ndarray, np.ndarray], float] | None:
    """Robust point-to-plane alignment of src to the model, or None when it slips."""
    points, model_normals, tree = model
    rot, shift = pose
    start = rot @ pivot + shift
    start_rot = rot
    residual = np.inf
    for step in range(ALIGN_STEPS):
        x = src @ rot.T + shift
        reach = ALIGN_COARSE_REACH_M if step < ALIGN_COARSE_STEPS else ALIGN_REACH_M
        dist, idx = tree.query(x, distance_upper_bound=reach)
        ok = np.isfinite(dist)
        ok[ok] = ((normals[ok] @ rot.T) * model_normals[idx[ok]]).sum(axis=1) > ALIGN_NORMAL_COS
        count = int(ok.sum())
        if count < ALIGN_MIN_POINTS:
            return None
        n = model_normals[idx[ok]]
        gap = ((points[idx[ok]] - x[ok]) * n).sum(axis=1)
        residual = float(np.median(np.abs(gap)))
        jac = np.column_stack([np.cross(x[ok] - pivot, n), n])
        w = 1.0 / (1.0 + (gap / ALIGN_SOFT_M) ** 2)
        prior = count * np.array([ALIGN_ROT_PRIOR] * 3 + [ALIGN_SHIFT_PRIOR] * 3)
        delta = rot @ start_rot.T
        turned = 0.5 * np.array(
            [delta[2, 1] - delta[1, 2], delta[0, 2] - delta[2, 0], delta[1, 0] - delta[0, 1]]
        )
        away = np.concatenate([turned, rot @ pivot + shift - start])
        lhs = jac.T @ (jac * w[:, None]) + np.diag(prior)
        u = np.linalg.solve(lhs, jac.T @ (gap * w) - prior * away)
        turn = d._rotation(u[:3])
        rot, shift = turn @ rot, turn @ (shift - pivot) + pivot + u[3:]
    return (rot, shift), residual


def track_shin(
    per_frame: Sequence[np.ndarray], cams: np.ndarray, focus: np.ndarray, floor: float | None
) -> _Tracked:
    """Every frame's points moved to where the shin was in the middle frame (step 1)."""
    low = -np.inf if floor is None else floor
    fused = np.concatenate(per_frame)
    direction, center = _seed_axis(fused[fused[:, 1] > low + SEED_FLOOR_CLEARANCE_M], focus)
    n = len(per_frame)
    poses: list[tuple[np.ndarray, np.ndarray] | None] = [None] * n
    residuals: list[float] = []
    points, normals = np.zeros((0, 3)), np.zeros((0, 3))
    tree: cKDTree | None = None

    def add(k: int, start: tuple[np.ndarray, np.ndarray]) -> tuple[np.ndarray, np.ndarray]:
        nonlocal points, normals, tree
        rot, shift = start
        rel = per_frame[k] @ rot.T + shift - center
        s = rel @ direction
        off = np.linalg.norm(rel - s[:, None] * direction, axis=1)
        keep = (np.abs(s) < TRACK_HALF_M) & (off < TRACK_RADIUS_M)
        keep &= per_frame[k][:, 1] > low + TRACK_FLOOR_CLEARANCE_M
        src = _thin(per_frame[k][keep], TRACK_VOXEL_M)
        if len(src) < ALIGN_MIN_POINTS:
            return start
        src_normals = _normals(src, cams[k])
        pose = start
        if tree is not None:
            found = _align(src, src_normals, start, (points, normals, tree), center)
            if found is None or found[1] > MAX_TRACK_RESIDUAL_M:
                return start
            pose = found[0]
            residuals.append(found[1])
        poses[k] = pose
        x, nx = src @ pose[0].T + pose[1], src_normals @ pose[0].T
        if tree is not None:
            new = tree.query(x)[0] > NEW_SURFACE_M
            x, nx = x[new], nx[new]
        points, normals = np.vstack([points, x]), np.vstack([normals, nx])
        tree = cKDTree(points)
        return pose

    middle = n // 2
    first = add(middle, (np.eye(3), np.zeros(3)))
    if tree is None:
        raise d._retake(d._NO_LEG)
    for order in (range(middle + 1, n), range(middle - 1, -1, -1)):
        pose = first
        for k in order:
            pose = add(k, pose)
    kept = [(k, p) for k, p in enumerate(poses) if p is not None]
    if len(kept) < max(d.MIN_FRAMES, MIN_TRACKED_FRACTION * n):
        raise d._retake(_LOST)
    return _Tracked(
        points=[per_frame[k] @ r.T + t for k, (r, t) in kept],
        off_floor=[
            per_frame[k][per_frame[k][:, 1] > low + FLOOR_CUT_M] @ r.T + t for k, (r, t) in kept
        ],
        cams=np.array([r @ cams[k] + t for k, (r, t) in kept]),
        residuals=np.array(residuals),
        shift_max_m=max(float(np.linalg.norm(r @ center + t - center)) for _, (r, t) in kept),
        total=n,
        poses=[(k, r, t) for k, (r, t) in kept],
    )


@dataclass(frozen=True)
class _Edges:
    s: np.ndarray
    front: np.ndarray  # front edge ahead of the axis
    middle: np.ndarray  # midpoint between the side edges
    width: np.ndarray


def _edges(points: np.ndarray, axis: d._Axis, ant: np.ndarray) -> _Edges:
    """Front and side edges per slab, by depth.py's slice coordinates."""
    s, xy = axis.coords(points)
    ahead, side = xy @ ant, xy @ np.array([-ant[1], ant[0]])
    near = (np.abs(side) < 0.085) & (ahead > -0.13) & (ahead < 0.10)
    s, ahead, side = s[near], ahead[near], side[near]
    rows = []
    for at in np.arange(*EDGE_RANGE_M, EDGE_STEP_M):
        slab = np.abs(s - at) < EDGE_STEP_M / 2
        if slab.sum() < 2 * d.MIN_SLICE_POINTS:
            continue
        lo, hi = np.percentile(side[slab], [2, 98])
        front = np.abs(side[slab] - (lo + hi) / 2) < 0.03
        if front.sum() < d.MIN_SLICE_POINTS:
            continue
        rows.append((at, np.percentile(ahead[slab][front], 97), (lo + hi) / 2, hi - lo))
    if len(rows) < d.MIN_PROFILE_BINS:
        raise d._retake(d._NO_LEG)
    return _Edges(*np.array(rows).T)


def _anterior(axis: d._Axis, cams: np.ndarray) -> np.ndarray:
    _, xy = axis.coords(cams)
    mean = (xy / np.linalg.norm(xy, axis=1, keepdims=True)).mean(axis=0)
    return mean / np.linalg.norm(mean)


def crest_axis(
    points: np.ndarray, seed: tuple[np.ndarray, np.ndarray], cams: np.ndarray
) -> tuple[d._Axis, np.ndarray, _Edges]:
    """(axis, anterior, edges) (step 2)."""
    axis = d._Axis.of(seed[1], seed[0])
    band = EDGE_START_BAND_M
    for step in range(AXIS_STEPS + 1):
        ant = _anterior(axis, cams)
        edges = _edges(points, axis, ant)
        fit = (edges.s > band[0]) & (edges.s < band[1])
        if fit.sum() < 5:
            raise d._retake(d._NO_LEG)
        slope, at = np.polyfit(edges.s[fit], edges.front[fit], 1)
        rise = edges.front - (slope * edges.s + at)
        if step == AXIS_STEPS:
            break
        side_slope, side_at = np.polyfit(edges.s[fit], edges.middle[fit], 1)
        ahead3 = ant[0] * axis.e1 + ant[1] * axis.e2
        side3 = -ant[1] * axis.e1 + ant[0] * axis.e2
        straight = np.abs(rise) < EDGE_STRAIGHT_M
        lo = hi = int(np.argmin(np.abs(edges.s - np.mean(EDGE_START_BAND_M))))
        while lo > 0 and straight[lo - 1]:
            lo -= 1
        while hi < len(straight) - 1 and straight[hi + 1]:
            hi += 1
        if step >= AXIS_STEPS // 2 and edges.s[hi] - edges.s[lo] >= EDGE_MIN_STRAIGHT_M:
            band = (float(edges.s[lo]) - 1e-6, float(edges.s[hi]) + 1e-6)
        axis = d._Axis.of(
            axis.origin + (at - AXIS_DEPTH_M) * ahead3 + side_at * side3,
            axis.direction + slope * ahead3 + side_slope * side3,
        )
    return axis, ant, edges


def ankle_and_knee(edges: _Edges) -> tuple[float, float]:
    """(s_ankle, s_knee) (step 4)."""
    width = ndimage.uniform_filter1d(ndimage.median_filter(edges.width, 3), 3, mode="nearest")
    below = np.flatnonzero(edges.s < -CALF_SEARCH_M)[::-1]
    if len(below) < 3:
        raise d._retake(d._ANKLE_MISSING)
    # Down from the calf to the first real narrowing: past it the heel or foot widens.
    ankle = below[0]
    for i in below:
        if width[i] < width[ankle]:
            ankle = i
        elif width[i] > width[ankle] + ANKLE_WIDENS_M:
            break
    if ankle == below[-1]:
        raise d._retake(d._ANKLE_MISSING)  # still narrowing where the scan ends
    s_ankle = float(edges.s[ankle]) + d.vertex_offset(width, int(ankle)) * EDGE_STEP_M

    # The front edge steps forward onto the kneecap from the lowest front below it; how
    # far the shin itself bows or tapers does not matter. The widest place is no knee
    # here: above a bent knee the thigh is wider still.
    up = edges.s - s_ankle
    front = ndimage.median_filter(edges.front, 3, mode="nearest")
    before = [front[(edges.s <= at) & (edges.s >= at - KNEE_STEP_WINDOW_M)].min() for at in edges.s]
    rise = front - np.array(before)
    knee = np.flatnonzero((up >= KNEE_RANGE_M[0]) & (up <= KNEE_RANGE_M[1]))
    # The first top of a step, not the highest: a bent thigh can stand further forward.
    reach = int(round(KNEECAP_TOP_M / EDGE_STEP_M))
    tops = [
        int(i)
        for i in knee
        if rise[i] >= KNEECAP_RISE_M and rise[i] >= rise[i : i + reach + 1].max() - KNEECAP_FLAT_M
    ]
    if not tops:
        return s_ankle, _bent_knee(edges.s, front, knee)
    if tops[0] == len(rise) - 1:
        raise d._retake(d._KNEE_OUT)
    knee = knee[knee <= tops[0]]
    level = KNEECAP_FRACTION * float(rise[tops[0]])
    first = int(knee[int(np.argmax(rise[knee] >= level))])
    lo, hi = rise[first - 1], rise[first]
    part = 1.0 if hi <= lo else float(np.clip((level - lo) / (hi - lo), 0.0, 1.0))
    return s_ankle, float(edges.s[first - 1] + part * (edges.s[first] - edges.s[first - 1]))


def _bent_knee(s: np.ndarray, front: np.ndarray, knee: np.ndarray) -> float:
    """A knee bent to a right angle has no step: the shin's front runs straight up onto
    the kneecap and then falls away over its top. The knee is where the fall starts."""
    for i in knee:
        window = front[(s <= s[i]) & (s >= s[i] - KNEE_STEP_WINDOW_M)]
        top = float(np.median(window))
        if front[i] > top - KNEE_FALL_M:
            continue
        level = np.flatnonzero((s < s[i]) & (front >= top - KNEECAP_FLAT_M))
        return float(s[level[-1]])
    raise d._retake(d._KNEE_OUT)


def knee_from_top(edges: _Edges, s_knee: float, s_floor: float) -> float:
    """The knee of a bent leg whose foot is flat, from the top of the knee.

    The step onto the kneecap is 3 to 5 mm high on a real leg, so where it is read moved
    60 mm between scans of one person. Over the top of a bent knee the front drops away by
    centimeters, and that height above the floor repeats to within 17 mm. Unchanged when
    no steep drop was seen: a standing leg has none."""
    front = ndimage.median_filter(edges.front, 3, mode="nearest")
    shin = front[(edges.s <= s_knee) & (edges.s >= s_knee - KNEE_STEP_WINDOW_M)]
    if len(shin) == 0:
        return s_knee
    level = float(np.median(shin)) - KNEE_TOP_FALL_M
    above = np.flatnonzero((edges.s > s_knee) & (front < level))
    if len(above) == 0 or above[0] == 0:
        return s_knee
    i = int(above[0])
    part = (front[i - 1] - level) / max(front[i - 1] - front[i], 1e-9)
    top = float(edges.s[i - 1] + np.clip(part, 0.0, 1.0) * (edges.s[i] - edges.s[i - 1]))
    if level - np.interp(top + 0.02, edges.s, front) < KNEE_TOP_STEEP_M:
        return s_knee
    return s_floor + KNEE_OF_TOP * (top - s_floor)


def ankle_from_floor(s_ankle: float, s_knee: float, s_floor: float | None) -> float:
    """The ankle of a foot flat on the floor sits at a set share of the knee's height.

    Seen from the front a bare ankle hardly narrows before the foot widens, so the
    narrowest place landed 20 to 60 mm too high there. Never raises the ankle: a higher
    floor than that means the foot is not flat."""
    if s_floor is None:
        return s_ankle
    return min(s_ankle, s_floor + ANKLE_OF_KNEE * (s_knee - s_floor))


def _legform(
    points: np.ndarray, axis: d._Axis, ant: np.ndarray, ring_s: np.ndarray
) -> np.ndarray | None:
    """legform.py's sections in axis's slice plane, counterclockwise like depth.py's."""
    s, xy = axis.coords(points)
    # Clockwise from the front is +side here, so (side, ahead) keeps the turn direction.
    side = np.array([ant[1], -ant[0]])
    theta = np.arange(d.RING_POINTS) * 2 * np.pi / d.RING_POINTS
    rings = blend_rings(s, xy @ side, xy @ ant, ring_s, theta)
    return None if rings is None else rings[..., :1] * side + rings[..., 1:] * ant


def _views(frames: Sequence[d.DepthFrame], tracked: _Tracked, axis: d._Axis) -> list[View]:
    """Every tracked frame for caliper.py: an edge counts even where the depth is unsure."""
    out = []
    for (k, rot, shift), cam in zip(tracked.poses, tracked.cams, strict=True):
        points = d.frame_points(replace(frames[k], confidence=None))
        s, xy = axis.coords(points @ rot.T + shift)
        c2w = np.asarray(frames[k].camera_to_world, dtype=np.float64)
        depth = (c2w[:3, 3] - points) @ c2w[:3, 2]  # the camera looks along its -z
        focal = float(frames[k].intrinsics[0])
        out.append(View(s, xy, axis.coords(cam[None])[1][0], depth, focal))
    return out


def reconstruct_shin(
    frames: Sequence[d.DepthFrame],
    floor_y: float | None,
    *,
    anchor_world: np.ndarray | None = None,
) -> d.DepthResult:
    """Depth frames in time order -> ankle-to-knee mesh (ARKit meters) plus artifacts.

    Raises ReconstructionQualityError with a user-facing retake reason."""
    floor, anchor = d._check_inputs(frames, floor_y, anchor_world, d.CONFIDENCE_HIGH)
    used = [f for f in frames if f.tracking == d.TRUSTED_TRACKING]
    if len(used) < d.MIN_FRAMES:
        raise d._retake(d._NO_FRAMES)
    c2ws = np.array([np.asarray(f.camera_to_world, dtype=np.float64) for f in used])
    focus = d.focus_point(c2ws) if anchor is None else anchor
    per_frame, cams, sources = [], [], []
    for f, c2w in zip(used, c2ws, strict=True):
        pts = d.frame_points(f)
        pts = pts[np.linalg.norm(pts - focus, axis=1) < d.CROP_HALF_HEIGHT_M]
        if len(pts) >= d.MIN_SLICE_POINTS:
            per_frame.append(pts)
            cams.append(c2w[:3, 3])
            sources.append(f)
    if len(per_frame) < d.MIN_FRAMES:
        raise d._retake(d._NO_LEG)
    if floor is None:
        floor = d.detect_floor(d._fused(per_frame)[:, 1])

    tracked = track_shin(per_frame, np.array(cams), focus, floor)
    low = -np.inf if floor is None else floor
    # The floor is cut at its height in each frame's own pose: following the leg moves
    # the floor, which would smear up round the foot and hide the ankle.
    points = d._fused(tracked.off_floor)
    seed = _seed_axis(points[points[:, 1] > low + SEED_FLOOR_CLEARANCE_M], focus)
    axis, ant, edges = crest_axis(points, seed, tracked.cams)
    s_ankle, s_knee = ankle_and_knee(edges)
    if floor is not None and axis.direction[1] > np.cos(np.radians(FLAT_FOOT_TILT_DEG)):
        s_floor = float((floor - axis.origin[1]) / axis.direction[1])
        s_knee = knee_from_top(edges, s_knee, s_floor)
        s_ankle = ankle_from_floor(s_ankle, s_knee, s_floor)
    leg_length_mm = meters_to_mm(s_knee - s_ankle)
    if not d.LEG_LENGTH_MIN_MM <= leg_length_mm <= d.LEG_LENGTH_MAX_MM:
        raise d._retake(d._KNEE_OUT)

    s, _ = axis.coords(points)
    margin = 0.03
    model = d._build_model(points[(s > s_ankle - margin) & (s < s_knee + margin)], axis, ant)
    in_leg = (model.s >= s_ankle) & (model.s <= s_knee) & np.isfinite(model.rms)
    if in_leg.sum() < d.MIN_PROFILE_BINS:
        raise d._retake(d._NO_LEG)
    residual = float(np.median(model.rms[in_leg]))
    coverage = float(np.median(model.span[in_leg]))
    if coverage < MIN_COVERAGE_DEG:
        raise d._retake(d._NARROW)
    if residual > d.MAX_MEDIAN_RESIDUAL_M:
        raise d._retake(d._MOVED)

    ring_s = np.append(np.arange(s_ankle, s_knee, d.SLAB_STEP_M), s_knee)
    flat = model.rings().reshape(len(model.s), -1)
    ring_xy = np.column_stack(
        [np.interp(ring_s, model.s, flat[:, c]) for c in range(flat.shape[1])]
    ).reshape(len(ring_s), d.RING_POINTS, 2)
    legform = _legform(points, axis, ant, ring_s)
    if legform is not None:
        ring_xy = legform
    sized = resize(ring_xy, ring_s, _views(sources, tracked, axis), ant)
    if sized is not None:
        ring_xy = sized[0]
    artifacts: dict[str, Any] = {
        "method": METHOD_SHIN,
        "shin_version": SHIN_VERSION,
        "frames_total": len(frames),
        "frames_used": len(tracked.points),
        "track_residual_median_mm": float(meters_to_mm(float(np.median(tracked.residuals)))),
        "leg_motion_max_mm": float(meters_to_mm(tracked.shift_max_m)),
        "axis_point_m": [float(x) for x in axis.origin],
        "axis_direction": [float(x) for x in axis.direction],
        "axis_tilt_deg": float(np.degrees(np.arccos(np.clip(axis.direction[1], -1.0, 1.0)))),
        "anterior_world": to_world(ant, axis.e1, axis.e2),
        "anterior_source": "camera_mean",
        "leg_length_mm": float(leg_length_mm),
        "landmarks": "estimated",
        "coverage_median_deg": coverage,
        "residual_median_mm": float(meters_to_mm(residual)),
        "slices": len(ring_s),
        "legform_version": None if legform is None else LEGFORM_VERSION,
        "caliper_version": None if sized is None else CALIPER_VERSION,
        "caliper_scale_median": None if sized is None else float(np.median(sized[1])),
    }
    mesh = d._loft_rings(axis.world(ring_s[:, None], ring_xy))
    return d.DepthResult(mesh=mesh, artifacts=artifacts)
