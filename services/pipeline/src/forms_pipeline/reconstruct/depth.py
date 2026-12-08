"""LiDAR depth sweep: ARKit depth frames -> metric ankle-to-knee mesh.

Pure numpy/scipy, no IO. Output matches the photogrammetry and silhouette paths'
hand-off to the measuring step: a closed mesh in ARKit world meters, cropped to
[ankle, knee], not reoriented (extraction's PCA orients it).

Camera and pixel convention (identical to silhouette.py; the iOS writer must match it):
- camera_to_world maps camera space to ARKit world (meters, gravity aligned, +Y up).
- Camera space: +X is image right, +Y is image up, the camera looks down -Z.
- Pixel (row r, column c) has its center at (u, v) = (c, r); a camera-space point
  (x, y, z) with z < 0 projects to u = cx + fx * x / -z, v = cy - fy * y / -z.
  Intrinsics refer to the DEPTH MAP's own resolution (the caller rescales them from
  the camera image). Depth maps are in sensor orientation (landscape).
- depth_m is ARKit sceneDepth: z-depth, the distance along the viewing axis, not the
  length of the pixel's ray. So pixel (r, c) with depth d is the camera-space point
  ((c - cx) / fx * d, -(r - cy) / fy * d, -d).

Algorithm:
1. Per frame (tracking "normal" only): keep pixels with confidence >= min_confidence,
   depth within [MIN_DEPTH_M, MAX_DEPTH_M], inside the mask when one is given (eroded),
   and not next to a depth discontinuity (flying pixels); back-project to world and
   crop to a box around the axis the cameras aim at (or the anchor).
2. Fuse on a VOXEL_M grid: points averaged per voxel. No multi-frame support is
   required: the ends of a sweep's arc are seen by one frame, and they are what pins
   the unseen back of the calf (fuse). Stray points are rejected per slab (step 5).
3. Remove the floor (floor_y, else the lowest dense horizontal band) and keep the
   connected component nearest the anchor, else the largest one near the aimed-at
   axis. Per slab, only the 2D cluster nearest the axis counts (a chair seat touching
   the component through the thigh).
4. Shin axis: fitted 3D line through slab ellipse centers, iterated: first on a band
   around where the cameras aim, then on the lower shin above the ankle, so a thigh at
   any flexion never enters the fit.
5. Every SLAB_STEP_M along the axis, a closed contour per slab: a direct least-squares
   ellipse (well-posed on the 220 to 300 degree arc a front sweep sees), refined on
   its radial residuals with the bony front down-weighted, then a regularised radial
   Fourier correction pulled toward the ellipse where no points are (the back of the
   calf). Coverage (angular span) and residual RMS are recorded per slab; contours are
   smoothed along the axis.
6. Per-frame rigid refinement (pose drift, subject sway): each frame's points are
   aligned to the fitted surface (point-to-surface Gauss-Newton with a zero-mean prior),
   then fusion, axis and contours are redone, REFINE_ROUNDS times. After each round the
   scale of the depth against the poses is estimated over all frames at once
   (depth_scale_error), the camera positions are rescaled about the leg and the model
   is rebuilt: a visual-inertial scale error or a depth bias moves every frame along
   its own line of sight, a breathing the frames agree on that per-frame alignment
   barely removes. A disagreement beyond MAX_DEPTH_SCALE_ERROR is a retake.
7. Landmarks: segment.profile_landmarks on the equivalent-diameter profile, the cut
   placed inside its bin by a parabola. The front-edge profile's dip below the kneecap
   cross-checks the width dip (a false width minimum from a noisy back is replaced or
   retaken), and with the knee bent, where the thigh hides the width dip
   (segment.thigh_onset), the front-edge dip is the knee: it survives because the thigh
   enters from behind. With an onset, a width dip the front edge confirms still decides
   (a shorts hem is an onset too) and one it contradicts is a retake. Any front-edge dip
   that passes the rule confirms, not only the lowest: a flat calf top can hold a
   shallow one below the knee. A knee no rule can trust is a retake, never a short leg.
8. Loft a closed mesh between the ankle and knee planes. Above a thigh onset below the
   knee the rings repeat the last section clear of the thigh, which must lie above the
   top measurement slice.
9. The anterior_world artifact (the anatomical OW/OD frame): the toe direction of the
   points below the ankle, refined by the cameras' mean direction within a cone round
   it (anterior.py). Steps 4 to 7 still use the camera mean as their front sector.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

import numpy as np
import trimesh
from scipy import ndimage

from forms_pipeline.extraction.measure import SLICE_FRACTIONS
from forms_pipeline.reconstruct import ReconstructionQualityError
from forms_pipeline.reconstruct.anterior import (
    Anterior,
    camera_direction,
    choose_anterior,
    foot_from_points,
    to_world,
)
from forms_pipeline.reconstruct.segment import (
    BIN_M,
    EXTREMUM_WINDOW_BINS,
    LEG_LENGTH_MAX_MM,
    LEG_LENGTH_MIN_MM,
    SMOOTH_BINS,
    ankle_window_cut,
    meters_to_mm,
    profile_landmarks,
    thigh_onset,
)

METHOD = "depth"
# Versions the algorithm, not the capture contract. Bump whenever the mesh or the
# failure verdict can change for the same frames.
DEPTH_VERSION = "3"
TRUSTED_TRACKING = "normal"  # a pose ARKit flags as limited is not metric enough

# ARConfidenceLevel.
CONFIDENCE_LOW, CONFIDENCE_MEDIUM, CONFIDENCE_HIGH = 0, 1, 2

KNEE_WIDTH_DIP = "width_dip"
KNEE_FRONT_EDGE = "front_edge"

# Hostile input caps: a sweep is 20 to 36 frames of 256 x 192.
MAX_FRAMES = 64
MAX_FRAME_PIXELS = 640 * 480
MIN_FRAME_SIDE = 16
# Tuning values, not physical constants: revisit against real captures.
MIN_FRAMES = 6
# LiDAR returns nearer than this are unreliable; beyond the far bound the noise
# (about 4 mm at 1 m) exceeds what a leg slice can absorb.
MIN_DEPTH_M = 0.15
MAX_DEPTH_M = 1.2
# Relative depth step to any 8-neighbour that marks a discontinuity: a flying pixel
# sits between a foreground and a background. 4% of 0.5 m is 20 mm, a surface tilted
# beyond about 82 degrees at a 2.6 mm pixel footprint, which is low confidence anyway.
EDGE_JUMP_FRACTION = 0.04
MASK_ERODE_PX = 1  # mask edges are the least certain pixels of a segmentation
VOXEL_M = 0.002
# Horizontal radius around the aimed-at axis kept before fusion: the leg plus a
# seated thigh's first part, not the room.
CROP_RADIUS_M = 0.4
# And vertically around the aimed-at height: floor to above the knee from mid-shin, with
# room for an aim anywhere on the leg. Bounds every grid built from the points.
CROP_HALF_HEIGHT_M = 1.0
FLOOR_BIN_M = 0.002
FLOOR_SEARCH_M = 0.15  # floor band sought this far above the lowest point
FLOOR_PEAK_RATIO = 4.0  # floor bin count over the median bin count of the search window
FLOOR_MIN_POINTS = 100
FLOOR_BAND_M = 0.006
# Above the floor: 6 sigma of the fused floor's noise; only the sole of the foot is lost.
FLOOR_CLEARANCE_M = 0.012
CONNECT_CELL_M = 0.01
# The crop box (0.8 x 2 x 0.8 m) holds 1.3e6 cells; this only guards the allocation.
MAX_CONNECT_CELLS = 5e6
MIN_CELL_POINTS = 2
ANCHOR_MAX_DISTANCE_M = 0.15
CENTER_MAX_DISTANCE_M = 0.15
MIN_LEG_POINTS = 2000
AXIS_ITERATIONS = 6
AXIS_STEP_M = 0.01
AXIS_RADIUS_M = 0.15
AXIS_BAND_M = (-0.12, 0.08)  # around the aimed-at height: the shin at any flexion
# The lower shin above the ankle: a thigh never reaches it (Leg_Length >= 150 mm).
AXIS_SHIN_BAND_M = (0.03, 0.14)
AXIS_MIN_CENTERS = 5
# A refit this close to the current axis changes no contour measurably: keep the model.
AXIS_STABLE_DEG = 0.05
AXIS_STABLE_M = 0.0002
SLAB_STEP_M = 0.002
SLAB_HALF_M = 0.002
# Reach from the axis: the foot runs up to ~0.15 m forward of the ankle axis and must
# stay in, or the ankle rule loses its reference.
SLICE_RADIUS_M = 0.2
MIN_SLICE_POINTS = 30
MIN_SEMI_AXIS_M = 0.01
MAX_SEMI_AXIS_M = 0.2
OUTLIER_FACTOR = 3.0
OUTLIER_FLOOR_M = 0.002
ELLIPSE_REFINE_STEPS = 4
# Weight of the front sector's points in the ellipse that fills the unseen back
# (fit_contour): the tibia there is not the smooth shape the calf continues.
FRONT_SECTOR_DEG = 45.0
FRONT_WEIGHT = 0.25
RING_POINTS = 64
FOURIER_ORDER = 8
# Points this far off the ellipse are not the section (the deepest crest or bump on a
# shin is a few mm); closer ones feed the correction.
CONTOUR_BAND_M = 0.008
FOURIER_BINS = 36
# Pseudo-observation weight (in occupied bins' units) pulling the correction to zero,
# i.e. toward the ellipse, in angular bins without points: the back of the calf.
GAP_PRIOR_WEIGHT = 0.3
FOURIER_RIDGE = 1e-4  # times k^4: higher harmonics cost more
# Per slab only the 2D cluster nearest the axis is the leg: a chair seat or a box that
# touches the leg's component through the thigh sits centimeters behind the calf.
SLAB_CLUSTER_CELL_M = 0.008
SMOOTH_SLABS = 5
MAX_GAP_SLABS = 10
MIN_PROFILE_BINS = 10
# Front-edge extent per slab: a high quantile of the points within this angle of the
# anterior direction (the mean direction to the cameras), robust to stray points.
FRONT_HALF_ANGLE_DEG = 30.0
FRONT_QUANTILE = 0.9
# The kneecap must rise at least this far in front of the front-edge dip within
# FRONT_RISE_WINDOW_M above it.
MIN_FRONT_RISE_M = 0.0015
FRONT_RISE_WINDOW_M = 0.06
# Rings above a thigh onset below the knee repeat the section this far below it: the
# smoothed onset bin trails the raw thigh entry by up to half the smoothing window.
HOLD_MARGIN_M = BIN_M * (SMOOTH_BINS // 2)
# Width-dip and front-edge knees closer than this confirm each other. Beyond it, the
# width profile's minimum nearest the front-edge dip is the knee, or the scan is retaken.
KNEE_AGREE_BINS = 4
# A width-dip knee without a front-edge dip needs this much scanned leg above it.
UNCONFIRMED_KNEE_CLEARANCE_M = 0.06
TOP_SLICE_FRACTION = max(SLICE_FRACTIONS.values())
# Held rings (above a thigh onset below the knee) must start this far above the top
# measurement slice, so that slice and its smoothing see the shin, not extrapolation.
HOLD_COVER_MARGIN_M = 0.01
# Camera azimuth span around the shin axis, and median angular span of the measured
# sections' points: below these the back of the calf is guesswork.
MIN_SWEEP_SPAN_DEG = 90.0
MIN_COVERAGE_DEG = 160.0
# Median slab residual, which tracks depth noise: realistic iPhone noise leaves 1.9 mm
# (OW/OD within 2.1 mm), 1.5 times it 2.7 mm (within 4.2), twice it 3.3 mm (6.8) and
# three times 3.9 mm (11.8): scripts/depth_accuracy.py, seeds 0-3.
MAX_MEDIAN_RESIDUAL_M = 0.003
# Per-frame rigid refinement against the fitted surface (pose drift, subject sway).
REFINE_ROUNDS = 4
REFINE_STEPS = 4
# Points farther from the surface are not the leg, or not aligned yet: 10 mm of sway at
# the knee must stay inside on the first round.
REFINE_BAND_M = 0.02
REFINE_MIN_POINTS = 200
REFINE_MAX_POINTS = 3000
REFINE_SIGMA_M = 0.002  # per-point residual: fused depth noise near 0.5 m
# Prior on each frame's correction: ARKit's pose error plus a few mm of sway, so a
# direction the frame's points barely constrain (along or about a near-cylinder) stays
# put. A smooth sway across the sweep is nearly confounded with shape (each frame is
# aligned to a model its neighbours dominate), so rounds converge slowly: 10 mm of
# sway at the knee leaves about half (tests/lidar_synth.py, scripts/depth_accuracy.py).
REFINE_PRIOR_SHIFT_M = 0.01
REFINE_EFFECTIVE_POINTS = 50
REFINE_PRIOR_ROT_DEG = 1.0
REFINE_BELOW_ANKLE_M = 0.03
REFINE_REACH_M = 0.3
# A frame whose correction moves the measured segment's ends further than this saw a
# different leg pose: the leg moved. Spin about the shin axis moves neither end.
MAX_FRAME_SHIFT_M = 0.025
# Depth against pose scale (step 6, depth_scale_error). Scan bench seed 0, before this
# step: the mean OW/OD error followed the depth bias minus the pose scale error with
# correlation 0.81 (about 0.56 mm per 0.1 percent), and four rounds of per-frame
# alignment left 64 percent of it; correcting it took lidar OW p90 from 4.6 to 2.2 mm.
# Points are grouped into cells of the fitted surface, SCALE_S_BIN_M along the axis by
# 360 / SCALE_ANGLE_BINS degrees round it; only differences between frames within a
# cell count, so the model's own error in a cell cancels.
SCALE_S_BIN_M = 0.01
SCALE_ANGLE_BINS = 36
SCALE_BAND_M = 0.01  # farther from the surface is not the leg or not aligned yet
# Incidence (cosine) below which a pixel's ray meets the surface too obliquely to place
# the intersection: the step along the ray is the residual over this.
SCALE_MIN_INCIDENCE = 0.3
SCALE_MIN_POINTS = 2000
# Spread of the camera-offset regressor between the frames seeing a cell, below which
# their lines of sight do not differ enough to tell scale from a frame's own shift.
SCALE_MIN_SPREAD_M = 0.01
# A correction smaller than this changes no contour measurably: the rebuild is skipped.
SCALE_STABLE = 0.0002
# LiDAR iPhones keep the visual-inertial scale within about 0.15 percent (sd); the
# bench's scale_error family reaches 0.8 and its depth bias 0.33 (largest correction
# 0.75 percent on seed 0, 0.87 on seed 1). Twice that is not a phone keeping track.
MAX_DEPTH_SCALE_ERROR = 0.02
THIGH_MIN_POINTS = 200
THIGH_START_M = 0.04
THIGH_REACH_M = 0.45
THIGH_ELONGATION = 1.8

_RETAKE = "Please scan again."
_BAD_DATA = "The depth scan could not be read."
_NO_FRAMES = (
    "Too few depth frames were usable; move the phone slowly around the front of the "
    "leg, from one side to the other."
)
_NO_LEG = (
    "No leg was found in the depth scan; keep the whole lower leg, from the floor to "
    "above the knee, in the middle of the view."
)
_NARROW = "The scan must go around the front of the leg, from the inner to the outer side."
_ANKLE_MISSING = "The ankle could not be found; keep the foot and ankle in view."
_KNEE_OUT = (
    "The knee could not be found; hold the phone further back so the knee and a little "
    "of the thigh stay in view."
)
_KNEE_BENT = (
    "The knee was bent too far to measure; sit with your foot further forward so the "
    "leg is straighter."
)
_MOVED = (
    "The leg surfaces in the scan do not agree; keep the leg still and move the phone "
    "slowly, about half a meter from the leg."
)
_SCALE = (
    "The phone's motion tracking and its depth sensor disagree about the leg's size; "
    "move the phone slowly and steadily, about half a meter from the leg, in good light."
)


@dataclass(frozen=True)
class DepthFrame:
    depth_m: np.ndarray  # (H, W) float32, meters, z-depth; 0 or NaN = no data
    confidence: np.ndarray | None  # (H, W) uint8 ARConfidenceLevel 0/1/2, None = all high
    intrinsics: tuple[float, float, float, float]  # fx, fy, cx, cy at (H, W)
    camera_to_world: np.ndarray  # 4x4, ARKit world meters
    mask: np.ndarray | None = None  # (H, W) bool, True = leg; None = no mask
    tracking: str = "normal"  # frames with any other value are skipped


@dataclass(frozen=True)
class DepthResult:
    mesh: trimesh.Trimesh  # ARKit world meters, cropped to [ankle, knee]
    artifacts: dict[str, Any]


@dataclass(frozen=True)
class Contour:
    center: np.ndarray  # (2,) slice-plane coordinates, meters
    radii: np.ndarray  # (RING_POINTS,) at angles 2 pi k / RING_POINTS about center
    rms: float  # radial residual of the inliers, meters
    span_deg: float  # angular span of the inliers about center


def _retake(reason: str) -> ReconstructionQualityError:
    return ReconstructionQualityError(f"{reason} {_RETAKE}")


# --- input --------------------------------------------------------------------------------


def _validate(frame: Any) -> None:
    """Raise unless frame honours the DepthFrame contract (shapes, dtypes, finite pose)."""
    if not isinstance(frame, DepthFrame):
        raise _retake(_BAD_DATA)
    depth = frame.depth_m
    if not isinstance(depth, np.ndarray) or depth.ndim != 2:
        raise _retake(_BAD_DATA)
    h, w = depth.shape
    if min(h, w) < MIN_FRAME_SIDE or h * w > MAX_FRAME_PIXELS:
        raise _retake(_BAD_DATA)
    if not np.issubdtype(depth.dtype, np.floating):
        raise _retake(_BAD_DATA)
    conf = frame.confidence
    if conf is not None and (
        not isinstance(conf, np.ndarray)
        or conf.shape != depth.shape
        or not np.issubdtype(conf.dtype, np.integer)
    ):
        raise _retake(_BAD_DATA)
    mask = frame.mask
    if mask is not None and (
        not isinstance(mask, np.ndarray) or mask.shape != depth.shape or mask.dtype != np.bool_
    ):
        raise _retake(_BAD_DATA)
    try:
        intr = np.asarray(frame.intrinsics, dtype=np.float64)
        c2w = np.asarray(frame.camera_to_world, dtype=np.float64)
    except (TypeError, ValueError):
        raise _retake(_BAD_DATA) from None
    if intr.shape != (4,) or not np.all(np.isfinite(intr)) or intr[0] <= 0 or intr[1] <= 0:
        raise _retake(_BAD_DATA)
    if c2w.shape != (4, 4) or not np.all(np.isfinite(c2w)):
        raise _retake(_BAD_DATA)
    rot = c2w[:3, :3]
    if (
        not np.allclose(c2w[3], [0.0, 0.0, 0.0, 1.0], atol=1e-6)
        or not np.allclose(rot.T @ rot, np.eye(3), atol=1e-3)
        or np.linalg.det(rot) <= 0
    ):
        raise _retake(_BAD_DATA)
    if not isinstance(frame.tracking, str):
        raise _retake(_BAD_DATA)


def _discontinuity(depth: np.ndarray, has_data: np.ndarray) -> np.ndarray:
    """Pixels whose depth differs from any 8-neighbour with data by > EDGE_JUMP_FRACTION."""
    d = np.where(has_data, depth, np.nan)
    padded = np.pad(d, 1, mode="constant", constant_values=np.nan)
    h, w = depth.shape
    jump = np.zeros((h, w))
    for dr in (-1, 0, 1):
        for dc in (-1, 0, 1):
            if dr == 0 and dc == 0:
                continue
            neigh = padded[1 + dr : 1 + dr + h, 1 + dc : 1 + dc + w]
            with np.errstate(invalid="ignore"):
                step = np.abs(neigh - d) / d
            jump = np.fmax(jump, np.where(np.isnan(step), 0.0, step))
    return jump > EDGE_JUMP_FRACTION


def frame_points(frame: DepthFrame, min_confidence: int = CONFIDENCE_HIGH) -> np.ndarray:
    """World points (N, 3) of one frame's trusted pixels (step 1)."""
    depth = frame.depth_m.astype(np.float64)
    has_data = np.isfinite(depth) & (depth > 0)
    keep = has_data & (depth >= MIN_DEPTH_M) & (depth <= MAX_DEPTH_M)
    if frame.confidence is not None:
        keep &= frame.confidence >= min_confidence
    if frame.mask is not None:
        keep &= ndimage.binary_erosion(frame.mask, iterations=MASK_ERODE_PX)
    keep &= ~_discontinuity(depth, has_data)
    rows, cols = np.nonzero(keep)
    d = depth[rows, cols]
    fx, fy, cx, cy = (float(x) for x in frame.intrinsics)
    cam = np.column_stack([(cols - cx) / fx * d, -(rows - cy) / fy * d, -d])
    c2w = np.asarray(frame.camera_to_world, dtype=np.float64)
    return cam @ c2w[:3, :3].T + c2w[:3, 3]


# --- fusion and segmentation ----------------------------------------------------------------


def _cell_keys(points: np.ndarray, cell: float) -> np.ndarray:
    """One int64 key per point for its cell on a grid of size cell."""
    idx = np.floor(points / cell).astype(np.int64)
    idx -= idx.min(axis=0)
    dims = idx.max(axis=0) + 1
    return (idx[:, 0] * dims[1] + idx[:, 1]) * dims[2] + idx[:, 2]


def fuse(points: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Voxel means (M, 3) and points per voxel (M,) (step 2).

    Every voxel counts, also one a single frame saw. A sweep's arc ends are seen by
    one frame each, about 25 degrees of section either side; requiring 3 frames per
    6 mm cell cut them, and the ellipse then extrapolated the back of the calf from a
    200 degree arc (scan bench seed 0, lidar-mask_eroded-02: S2 OD +12 mm; dropping the
    requirement took lidar OD p90 from 3.3 to 2.7 mm and retakes from 12.5 to 5
    percent). Stray points are the slab fit's outliers (fit_contour)."""
    if len(points) == 0:
        return np.zeros((0, 3)), np.zeros(0, dtype=np.int64)
    _, inverse, counts = np.unique(
        _cell_keys(points, VOXEL_M), return_inverse=True, return_counts=True
    )
    means = np.column_stack([np.bincount(inverse, weights=points[:, k]) / counts for k in range(3)])
    return means, counts


def focus_point(c2ws: np.ndarray) -> np.ndarray:
    """Least-squares closest point to every camera's optical axis."""
    centers = c2ws[:, :3, 3]
    dirs = -c2ws[:, :3, 2]
    dirs = dirs / np.linalg.norm(dirs, axis=1, keepdims=True)
    proj = np.eye(3)[None] - dirs[:, :, None] * dirs[:, None, :]
    a = proj.sum(axis=0)
    if np.linalg.cond(a) > 1e6:
        raise _retake(_NARROW)
    return np.linalg.solve(a, np.einsum("kij,kj->i", proj, centers))


def detect_floor(y: np.ndarray) -> float | None:
    """Height of the lowest dense horizontal band within FLOOR_SEARCH_M of the bottom."""
    if len(y) == 0:
        return None
    lo = float(y.min())
    window = y[y <= lo + FLOOR_SEARCH_M]
    counts, edges = np.histogram(window, bins=np.arange(lo, lo + FLOOR_SEARCH_M, FLOOR_BIN_M))
    nonzero = counts[counts > 0]
    if len(nonzero) == 0:
        return None
    dense = np.flatnonzero(
        (counts >= FLOOR_PEAK_RATIO * np.median(nonzero)) & (counts >= FLOOR_MIN_POINTS)
    )
    if len(dense) == 0:
        return None
    # The lowest dense bin may sit on the rising flank; take the local peak above it.
    first = int(dense[0])
    peak = first + int(np.argmax(counts[first : first + 4]))
    center = 0.5 * (edges[peak] + edges[peak + 1])
    band = window[np.abs(window - center) <= FLOOR_BAND_M]
    return float(np.median(band))


def leg_points(points: np.ndarray, anchor: np.ndarray | None, center_xz: np.ndarray) -> np.ndarray:
    """The connected component holding the leg (step 3), or an empty array."""
    if len(points) == 0:
        return points
    idx = np.floor(points / CONNECT_CELL_M).astype(np.int64)
    lo = idx.min(axis=0)
    idx -= lo
    dims = idx.max(axis=0) + 1
    if np.prod(dims.astype(np.float64)) > MAX_CONNECT_CELLS:
        raise _retake(_NO_LEG)
    counts = np.zeros(tuple(dims), dtype=np.int32)
    np.add.at(counts, (idx[:, 0], idx[:, 1], idx[:, 2]), 1)
    labels, n = ndimage.label(counts >= MIN_CELL_POINTS, structure=np.ones((3, 3, 3)))
    if n == 0:
        return points[:0]
    point_label = labels[idx[:, 0], idx[:, 1], idx[:, 2]]
    occupied = np.argwhere(labels > 0)
    centers = (occupied + lo + 0.5) * CONNECT_CELL_M
    cell_label = labels[occupied[:, 0], occupied[:, 1], occupied[:, 2]]
    if anchor is not None:
        dist = np.linalg.norm(centers - anchor, axis=1)
        best = int(np.argmin(dist))
        if dist[best] > ANCHOR_MAX_DISTANCE_M:
            return points[:0]
        chosen = int(cell_label[best])
    else:
        near = np.hypot(centers[:, 0] - center_xz[0], centers[:, 2] - center_xz[1])
        candidates = np.unique(cell_label[near <= CENTER_MAX_DISTANCE_M])
        if len(candidates) == 0:
            return points[:0]
        sizes = np.bincount(point_label, minlength=n + 1)
        chosen = int(candidates[np.argmax(sizes[candidates])])
    return points[point_label == chosen]


# --- sections -----------------------------------------------------------------------------


def fit_ellipse(xy: np.ndarray) -> tuple[np.ndarray, np.ndarray] | None:
    """Direct least-squares ellipse (Halir and Flusser 1998) through points (N >= 6, 2):
    (center, shape S) with boundary {c + x : x^T S^-1 x = 1}, or None if not an ellipse."""
    mean = xy.mean(axis=0)
    scale = float(np.sqrt(((xy - mean) ** 2).sum(axis=1).mean()))
    if not scale > 0:
        return None
    x, y = ((xy - mean) / scale).T
    d1 = np.column_stack([x * x, x * y, y * y])
    d2 = np.column_stack([x, y, np.ones_like(x)])
    s1, s2, s3 = d1.T @ d1, d1.T @ d2, d2.T @ d2
    try:
        t = -np.linalg.solve(s3, s2.T)
    except np.linalg.LinAlgError:
        return None
    m = s1 + s2 @ t
    m = np.array([m[2] / 2.0, -m[1], m[0] / 2.0])
    try:
        _, vecs = np.linalg.eig(m)
    except np.linalg.LinAlgError:
        return None
    vecs = np.real(vecs)
    cond = 4 * vecs[0] * vecs[2] - vecs[1] ** 2
    ok = np.flatnonzero(cond > 0)
    if len(ok) != 1:
        return None
    a1 = vecs[:, ok[0]]
    a, b, c = a1
    d, e, f = t @ a1
    q = np.array([[a, b / 2.0], [b / 2.0, c]])
    try:
        center = np.linalg.solve(2.0 * q, [-d, -e])
    except np.linalg.LinAlgError:
        return None
    value = center @ q @ center + d * center[0] + e * center[1] + f
    if not value < 0:
        q, value = -q, -value
    shape = -value * np.linalg.inv(q)
    if not np.all(np.isfinite(shape)) or np.linalg.eigvalsh(shape).min() <= 0:
        return None
    return center * scale + mean, shape * scale * scale


def _ellipse_radius(shape: np.ndarray, theta: np.ndarray) -> np.ndarray:
    u = np.column_stack([np.cos(theta), np.sin(theta)])
    inv = np.linalg.inv(shape)
    return 1.0 / np.sqrt(np.einsum("ni,ij,nj->n", u, inv, u))


def _span_deg(theta: np.ndarray) -> float:
    if len(theta) < 2:
        return 0.0
    az = np.sort(theta)
    gaps = np.diff(np.append(az, az[0] + 2 * np.pi))
    return float(np.degrees(2 * np.pi - gaps.max()))


def refine_ellipse(
    xy: np.ndarray, center: np.ndarray, shape: np.ndarray, weights: np.ndarray | None = None
) -> tuple[np.ndarray, np.ndarray]:
    """Gauss-Newton on the radial residuals from a direct fit's (center, shape).

    The direct fit is algebraic: with noise on a partial arc it shrinks the ellipse
    along the unseen direction, and the back of the calf is extrapolated from it.
    Returns the input unchanged when a step would leave the set of ellipses."""
    inv = np.linalg.inv(shape)
    params = np.array([center[0], center[1], inv[0, 0], inv[0, 1], inv[1, 1]])
    sw = np.ones(len(xy)) if weights is None else np.sqrt(weights)
    for _ in range(ELLIPSE_REFINE_STEPS):
        # r = rho - (u^T Q u)^(-1/2) with u = (p - c) / rho; analytic Jacobian.
        rel = xy - params[:2]
        rho = np.maximum(np.hypot(rel[:, 0], rel[:, 1]), 1e-12)
        u = rel / rho[:, None]
        q = np.array([[params[2], params[3]], [params[3], params[4]]])
        qu = u @ q
        quad = np.maximum((qu * u).sum(axis=1), 1e-18)
        r0 = rho - 1.0 / np.sqrt(quad)
        k = quad**-1.5
        d_center = -u - (k / rho)[:, None] * (qu - u * quad[:, None])
        d_q = (
            0.5 * k[:, None] * np.column_stack([u[:, 0] ** 2, 2 * u[:, 0] * u[:, 1], u[:, 1] ** 2])
        )
        jac = np.column_stack([d_center, d_q])
        step = np.linalg.lstsq(jac * sw[:, None], -r0 * sw, rcond=None)[0]
        trial = params + step
        if trial[2] <= 0 or trial[2] * trial[4] - trial[3] ** 2 <= 0:
            break
        params = trial
        if np.abs(step[:2]).max() < 1e-6:
            break
    q = np.array([[params[2], params[3]], [params[3], params[4]]])
    if np.linalg.eigvalsh(q).min() <= 0:
        return center, shape
    return params[:2].copy(), np.linalg.inv(q)


def _fourier_basis(theta: np.ndarray) -> np.ndarray:
    k = np.arange(1, FOURIER_ORDER + 1)
    return np.column_stack(
        [np.ones_like(theta), np.cos(np.outer(theta, k)), np.sin(np.outer(theta, k))]
    )


def fit_contour(xy: np.ndarray, anterior: np.ndarray | None = None) -> Contour | None:
    """Closed contour of one slab's points (N, 2) in slice coordinates (step 5).

    anterior (unit, slice coordinates) down-weights the front sector in the ellipse
    that fills the unseen back: there the shin is bone (tibial crest, flat medial
    face), not the smooth muscle the back of the calf continues."""
    if len(xy) < MIN_SLICE_POINTS:
        return None
    keep = np.ones(len(xy), dtype=bool)
    fit = fit_ellipse(xy)
    for _ in range(2):
        if fit is None:
            return None
        rel = xy - fit[0]
        theta = np.arctan2(rel[:, 1], rel[:, 0])
        resid = np.hypot(rel[:, 0], rel[:, 1]) - _ellipse_radius(fit[1], theta)
        mad = 1.4826 * float(np.median(np.abs(resid[keep] - np.median(resid[keep]))))
        keep = np.abs(resid) <= max(OUTLIER_FACTOR * mad, OUTLIER_FLOOR_M)
        if keep.sum() < MIN_SLICE_POINTS:
            return None
        fit = fit_ellipse(xy[keep])
    if fit is None:
        return None
    weights = None
    if anterior is not None:
        rel = xy[keep] - fit[0]
        cos_front = (rel @ anterior) / np.maximum(np.hypot(rel[:, 0], rel[:, 1]), 1e-12)
        weights = np.where(cos_front > np.cos(np.radians(FRONT_SECTOR_DEG)), FRONT_WEIGHT, 1.0)
    center, shape = refine_ellipse(xy[keep], *fit, weights)
    rel = xy - center
    theta = np.arctan2(rel[:, 1], rel[:, 0])
    resid = np.hypot(rel[:, 0], rel[:, 1]) - _ellipse_radius(shape, theta)
    semi = np.sqrt(np.linalg.eigvalsh(shape))
    if semi.min() < MIN_SEMI_AXIS_M or semi.max() > MAX_SEMI_AXIS_M:
        return None
    # The ellipse's outliers include real non-elliptical detail (a crest): the correction
    # sees every point near the ellipse, and outliers are judged against the contour.
    near = np.abs(resid) <= CONTOUR_BAND_M
    if near.sum() < MIN_SLICE_POINTS:
        return None
    theta_n, resid_n = theta[near], resid[near]
    basis_n = _fourier_basis(theta_n)
    inliers = np.ones(len(theta_n), dtype=bool)
    for _ in range(2):
        coeffs = _fourier_fit(theta_n[inliers], basis_n[inliers], resid_n[inliers])
        off = resid_n - basis_n @ coeffs
        mad = 1.4826 * float(np.median(np.abs(off[inliers] - np.median(off[inliers]))))
        inliers = np.abs(off) <= max(OUTLIER_FACTOR * mad, OUTLIER_FLOOR_M)
        if inliers.sum() < MIN_SLICE_POINTS:
            return None
    coeffs = _fourier_fit(theta_n[inliers], basis_n[inliers], resid_n[inliers])
    off = resid_n[inliers] - basis_n[inliers] @ coeffs
    rms = float(np.sqrt(np.mean(off**2)))
    radii = _ellipse_radius(shape, _RING_THETA) + _RING_BASIS @ coeffs
    if np.any(radii <= 0):
        return None
    return Contour(center=center, radii=radii, rms=rms, span_deg=_span_deg(theta_n[inliers]))


def _fourier_fit(theta: np.ndarray, basis: np.ndarray, resid: np.ndarray) -> np.ndarray:
    """Regularised radial Fourier correction to the ellipse (basis: _fourier_basis of
    theta): equal weight per occupied angular bin, and empty bins pull toward the
    ellipse (zero correction)."""
    bins = np.floor((theta + np.pi) / (2 * np.pi) * FOURIER_BINS).astype(np.int64)
    bins = np.clip(bins, 0, FOURIER_BINS - 1)
    per_bin = np.bincount(bins, minlength=FOURIER_BINS)
    weights = 1.0 / per_bin[bins]
    empty = np.flatnonzero(per_bin == 0)
    gap_theta = -np.pi + (empty + 0.5) * 2 * np.pi / FOURIER_BINS
    basis = np.vstack([basis, _fourier_basis(gap_theta)])
    target = np.concatenate([resid, np.zeros(len(empty))])
    w = np.concatenate([weights, np.full(len(empty), GAP_PRIOR_WEIGHT)])
    k = np.arange(1, FOURIER_ORDER + 1).astype(np.float64)
    ridge = FOURIER_RIDGE * np.concatenate([[0.0], k**4, k**4])
    lhs = basis.T @ (basis * w[:, None]) + np.diag(ridge)
    return np.linalg.solve(lhs, basis.T @ (w * target))


def _wrap(a: np.ndarray) -> np.ndarray:
    return (a + np.pi) % (2 * np.pi) - np.pi


def _slice_frame(axis: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """e1, e2 spanning the plane perpendicular to axis, (e1, e2, axis) right-handed."""
    ref = np.array([1.0, 0.0, 0.0]) if abs(axis[0]) < 0.9 else np.array([0.0, 0.0, 1.0])
    e1 = ref - (ref @ axis) * axis
    e1 /= np.linalg.norm(e1)
    return e1, np.cross(axis, e1)


@dataclass(frozen=True)
class _Axis:
    origin: np.ndarray
    direction: np.ndarray  # unit, +Y up
    e1: np.ndarray
    e2: np.ndarray

    @classmethod
    def of(cls, origin: np.ndarray, direction: np.ndarray) -> _Axis:
        direction = direction / np.linalg.norm(direction)
        if direction[1] < 0:
            direction = -direction
        e1, e2 = _slice_frame(direction)
        return cls(origin, direction, e1, e2)

    def coords(self, points: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """(s along the axis (N,), slice-plane coordinates (N, 2))."""
        rel = points - self.origin
        return rel @ self.direction, np.column_stack([rel @ self.e1, rel @ self.e2])

    def world(self, s: np.ndarray, xy: np.ndarray) -> np.ndarray:
        """Slice coordinates xy (..., 2) at s (broadcast) -> world (..., 3)."""
        return (
            self.origin
            + np.asarray(s)[..., None] * self.direction
            + xy[..., 0:1] * self.e1
            + xy[..., 1:2] * self.e2
        )


def _fit_axis(points: np.ndarray, axis: _Axis, band: tuple[float, float]) -> _Axis | None:
    """Iterated line through slab ellipse centers within band (s relative to origin)."""
    for _ in range(AXIS_ITERATIONS):
        s, xy = axis.coords(points)
        near = (np.hypot(xy[:, 0], xy[:, 1]) <= AXIS_RADIUS_M) & (s >= band[0]) & (s <= band[1])
        centers = []
        for lo in np.arange(band[0], band[1], AXIS_STEP_M):
            sel = near & (s >= lo) & (s < lo + AXIS_STEP_M)
            if sel.sum() < MIN_SLICE_POINTS:
                continue
            fit = fit_ellipse(xy[sel])
            if fit is None:
                continue
            centers.append(axis.world(np.array(lo + AXIS_STEP_M / 2), fit[0]))
        if len(centers) < AXIS_MIN_CENTERS:
            return None
        pts = np.array(centers)
        mean = pts.mean(axis=0)
        direction = np.linalg.svd(pts - mean, full_matrices=False)[2][0]
        off = pts - mean - np.outer((pts - mean) @ direction, direction)
        dist = np.linalg.norm(off, axis=1)
        inl = dist <= max(OUTLIER_FACTOR * float(np.median(dist)), OUTLIER_FLOOR_M)
        if inl.sum() >= AXIS_MIN_CENTERS:
            mean = pts[inl].mean(axis=0)
            direction = np.linalg.svd(pts[inl] - mean, full_matrices=False)[2][0]
        # Keep the origin level (along the old axis) so band offsets stay meaningful.
        new = _Axis.of(mean, direction)
        shift = (axis.origin - new.origin) @ new.direction
        new = _Axis.of(new.origin + shift * new.direction, new.direction)
        moved = float(np.degrees(np.arccos(np.clip(new.direction @ axis.direction, -1, 1))))
        axis = new
        if moved < 0.05:
            break
    return axis


_RING_THETA = 2 * np.pi * np.arange(RING_POINTS) / RING_POINTS
_RING_UNIT = np.column_stack([np.cos(_RING_THETA), np.sin(_RING_THETA)])
_RING_BASIS = _fourier_basis(_RING_THETA)


@dataclass(frozen=True)
class _Model:
    """The fitted surface along one axis: smoothed contours over the longest run of
    fitted slabs, with each slab's raw quality and front-edge values."""

    axis: _Axis
    s: np.ndarray  # (S,) slab centers, SLAB_STEP_M apart
    centers: np.ndarray  # (S, 2) smoothed
    radii: np.ndarray  # (S, RING_POINTS) smoothed, at _RING_THETA about centers
    rms: np.ndarray  # (S,) NaN where the slab was not fit
    span: np.ndarray  # (S,) degrees
    # Front-edge extent from the axis per slab over ALL slabs, not just the run: above
    # a bent knee's thigh onset the contours fail but the front stays the kneecap.
    front_s: np.ndarray
    front: np.ndarray  # NaN where unseen

    def rings(self) -> np.ndarray:
        return self.centers[:, None, :] + self.radii[..., None] * _RING_UNIT


def _longest_run(valid: np.ndarray) -> slice:
    idx = np.flatnonzero(valid)
    groups = np.split(idx, np.flatnonzero(np.diff(idx) > MAX_GAP_SLABS) + 1)
    best = max(groups, key=lambda g: g[-1] - g[0])
    return slice(int(best[0]), int(best[-1]) + 1)


def _fill(values: np.ndarray) -> np.ndarray:
    """Interpolate NaN rows of values (S, K) along the first axis."""
    ok = np.isfinite(values[:, 0])
    idx = np.arange(len(values))
    return np.column_stack([np.interp(idx, idx[ok], values[ok, c]) for c in range(values.shape[1])])


def _smooth_along(values: np.ndarray) -> np.ndarray:
    values = ndimage.median_filter(values, size=(SMOOTH_SLABS, 1), mode="nearest")
    return ndimage.uniform_filter1d(values, SMOOTH_SLABS, axis=0, mode="nearest")


def _nearest_cluster(xy: np.ndarray) -> np.ndarray:
    """The 8-connected cluster of slab points (on a SLAB_CLUSTER_CELL_M grid) holding the
    cell nearest the axis."""
    if len(xy) < 2:
        return xy
    idx = np.floor(xy / SLAB_CLUSTER_CELL_M).astype(np.int64)
    lo = idx.min(axis=0)
    idx -= lo
    occupied = np.zeros(tuple(idx.max(axis=0) + 1), dtype=bool)
    occupied[idx[:, 0], idx[:, 1]] = True
    labels, n = ndimage.label(occupied, structure=np.ones((3, 3)))
    if n <= 1:
        return xy
    cells = np.argwhere(labels > 0)
    dist = np.linalg.norm((cells + lo + 0.5) * SLAB_CLUSTER_CELL_M, axis=1)
    nearest = cells[int(np.argmin(dist))]
    return xy[labels[idx[:, 0], idx[:, 1]] == labels[nearest[0], nearest[1]]]


def _build_model(points: np.ndarray, axis: _Axis, anterior: np.ndarray) -> _Model:
    """Contours every SLAB_STEP_M along axis (step 5); raises when too few fit."""
    s, xy = axis.coords(points)
    near = np.hypot(xy[:, 0], xy[:, 1]) <= SLICE_RADIUS_M
    s, xy = s[near], xy[near]
    if len(s) < MIN_SLICE_POINTS:
        raise _retake(_NO_LEG)
    order = np.argsort(s)
    s, xy = s[order], xy[order]
    grid = np.arange(s[0] + SLAB_HALF_M, s[-1] - SLAB_HALF_M, SLAB_STEP_M)
    lo = np.searchsorted(s, grid - SLAB_HALF_M)
    hi = np.searchsorted(s, grid + SLAB_HALF_M)
    n = len(grid)
    centers = np.full((n, 2), np.nan)
    radii = np.full((n, RING_POINTS), np.nan)
    rms = np.full(n, np.nan)
    span = np.full(n, np.nan)
    front = np.full(n, np.nan)
    cos_front = np.cos(np.radians(FRONT_HALF_ANGLE_DEG))
    for j in range(n):
        pts = _nearest_cluster(xy[lo[j] : hi[j]])
        if len(pts) == 0:
            continue
        ahead = pts @ anterior
        in_front = ahead >= cos_front * np.hypot(pts[:, 0], pts[:, 1])
        if in_front.sum() >= 3:
            front[j] = float(np.quantile(ahead[in_front], FRONT_QUANTILE))
        contour = fit_contour(pts, anterior)
        if contour is None:
            continue
        centers[j], radii[j] = contour.center, contour.radii
        rms[j], span[j] = contour.rms, contour.span_deg
    valid = np.isfinite(centers[:, 0])
    if valid.sum() < MIN_PROFILE_BINS:
        raise _retake(_NO_LEG)
    run = _longest_run(valid)
    return _Model(
        axis=axis,
        s=grid[run],
        centers=_smooth_along(_fill(centers[run])),
        radii=_smooth_along(_fill(radii[run])),
        rms=rms[run],
        span=span[run],
        front_s=grid,
        front=front,
    )


def _diameters(rings: np.ndarray) -> np.ndarray:
    """Equivalent diameter sqrt(4A / pi) of each ring polygon (S, P, 2)."""
    x, y = rings[..., 0], rings[..., 1]
    area = 0.5 * np.abs((x * np.roll(y, -1, axis=1) - np.roll(x, -1, axis=1) * y).sum(axis=1))
    return np.sqrt(4.0 * area / np.pi)


def _smooth_profile(raw: np.ndarray) -> np.ndarray:
    """segment.profile_landmarks' gap fill and smoothing, for the front-edge profile."""
    valid = np.isfinite(raw)
    filled = np.interp(np.arange(len(raw)), np.flatnonzero(valid), raw[valid])
    kernel = np.ones(SMOOTH_BINS) / SMOOTH_BINS
    padded = np.pad(filled, SMOOTH_BINS // 2, mode="edge")
    return np.convolve(padded, kernel, mode="valid")


def vertex_offset(values: np.ndarray, i: int) -> float:
    """Sub-bin position of the extremum at bin i: the vertex of the parabola through
    bins i - 1..i + 1, in bins, within half a bin (0 at the ends or without curvature).

    The landmark rule picks the bin; this only places the cut inside it, so a 5 mm bin
    does not quantize Leg_Length."""
    if i <= 0 or i >= len(values) - 1:
        return 0.0
    a, b, c = float(values[i - 1]), float(values[i]), float(values[i + 1])
    curvature = a - 2.0 * b + c
    if abs(curvature) < 1e-12:
        return 0.0
    return float(np.clip(0.5 * (a - c) / curvature, -0.5, 0.5))


@dataclass(frozen=True)
class _Landmarks:
    grid: np.ndarray  # BIN_M bin centers along the axis
    widths: np.ndarray  # smoothed equivalent diameter per bin
    front: np.ndarray | None  # smoothed front-edge extent per bin, same origin, may run on
    s_top: float  # highest slab with a contour or a front-edge value
    ankle: int | None
    calf: int | None
    knee: int | None  # by the width dip
    onset: int | None  # thigh onset above the calf

    def s_at(self, i: int, profile: np.ndarray) -> float:
        return float(self.grid[0] + (i + vertex_offset(profile, i)) * BIN_M)


def _landmarks(model: _Model) -> _Landmarks:
    grid = np.arange(model.s[0] + BIN_M / 2, model.s[-1], BIN_M)
    if len(grid) < MIN_PROFILE_BINS:
        raise _retake(_NO_LEG)
    raw = np.interp(grid, model.s, _diameters(model.rings()))
    widths, (ankle, calf, knee) = profile_landmarks(raw)
    if ankle is None:
        cut = ankle_window_cut(widths)
        if cut is not None:
            retry_widths, retry = profile_landmarks(raw[:cut])
            if retry[0] is not None:
                grid, widths, (ankle, calf, knee) = grid[:cut], retry_widths, retry
    onset = None if calf is None else thigh_onset(widths, calf)
    seen = np.isfinite(model.front)
    front = None
    if seen.sum() >= 2:
        top = max(float(model.front_s[seen][-1]), float(grid[-1]))
        front_grid = np.arange(grid[0], top, BIN_M)
        front_raw = np.interp(
            front_grid, model.front_s[seen], model.front[seen], left=np.nan, right=np.nan
        )
        front = _smooth_profile(front_raw) if np.isfinite(front_raw).sum() >= 2 else None
    s_top = float(model.s[-1])
    if seen.any():
        s_top = max(s_top, float(model.front_s[seen][-1]))
    return _Landmarks(
        grid=grid,
        widths=widths,
        front=front,
        s_top=s_top,
        ankle=ankle,
        calf=calf,
        knee=knee,
        onset=onset,
    )


def front_edge_knees(front: np.ndarray, ankle: int, calf: int) -> list[int]:
    """Every local minimum of the smoothed front-edge profile above the calf with a
    plausible Leg_Length and the kneecap rising MIN_FRONT_RISE_M in front of it, lowest
    first."""
    rise_bins = int(round(FRONT_RISE_WINDOW_M / BIN_M))
    found = []
    for i in range(max(calf + 1, EXTREMUM_WINDOW_BINS), len(front) - EXTREMUM_WINDOW_BINS):
        length_mm = meters_to_mm((i - ankle) * BIN_M)
        if length_mm > LEG_LENGTH_MAX_MM:
            break
        if length_mm < LEG_LENGTH_MIN_MM:
            continue
        window = front[i - EXTREMUM_WINDOW_BINS : i + EXTREMUM_WINDOW_BINS + 1]
        if front[i] != window.min():
            continue
        if front[i + 1 : i + 1 + rise_bins].max(initial=-np.inf) - front[i] >= MIN_FRONT_RISE_M:
            found.append(i)
    return found


def front_edge_knee(front: np.ndarray, ankle: int, calf: int) -> int | None:
    """The lowest of front_edge_knees, or None: the knee when no width dip decides."""
    found = front_edge_knees(front, ankle, calf)
    return found[0] if found else None


def front_knee_s(marks: _Landmarks) -> float | None:
    """The front-edge rule's knee along the axis, or None."""
    if marks.front is None or marks.calf is None or marks.ankle is None:
        return None
    knee = front_edge_knee(marks.front, marks.ankle, marks.calf)
    return None if knee is None else marks.s_at(knee, marks.front)


def choose_knee(marks: _Landmarks) -> tuple[float, str]:
    """The knee's position along the axis and the rule that placed it (step 7).

    A width dip any front-edge dip confirms decides. Otherwise, with a thigh onset the
    knee may be bent and the width dip hidden: the lowest front-edge dip decides
    without a width dip, and a width dip it contradicts is a retake. Without an onset,
    the shared width-dip rule decides when the front edge has no dip (no kneecap rise
    in view); when they disagree, the width minimum nearest the lowest front-edge dip
    is the knee, and without one the scan is retaken: a false width minimum from a
    noisy back would otherwise measure a short leg.
    """
    if marks.ankle is None:
        raise _retake(_ANKLE_MISSING)
    knee_w, front = marks.knee, marks.front
    dips: list[int] = []
    if front is not None and marks.calf is not None:
        dips = front_edge_knees(front, marks.ankle, marks.calf)
    knee_f = dips[0] if dips else None
    # Any front-edge dip at the width dip confirms it, not just the lowest: a flat calf
    # top can hold a 0.5 mm ripple that passes the rise test below the knee (scan bench
    # seed 0, lidar-sparse_limited-00: width dip within 1 mm of the true knee, the
    # lowest front dip 125 mm below it, a retake by contradiction).
    if knee_w is not None and any(abs(knee_w - i) <= KNEE_AGREE_BINS for i in dips):
        return marks.s_at(knee_w, marks.widths), KNEE_WIDTH_DIP
    if marks.onset is not None:
        if knee_f is None or front is None:
            raise _retake(_KNEE_BENT)
        if knee_w is None:
            return marks.s_at(knee_f, front), KNEE_FRONT_EDGE
        # A confirmed width dip (kept clear of the onset by the shared rule) decided
        # above: the front-edge dip sits between the tuberosity and the kneecap, up to
        # 15 mm below the knee, and a shorts hem above a straight knee is an onset too
        # (scan bench seed 0, lidar-large-01: -12 mm by the front edge). When they
        # disagree neither is trusted: a small kneecap rises too little for the
        # front-edge rule, which then takes a dip on the bent thigh (scan bench seed 1,
        # lidar-child-02: +84 mm by the front edge, the width dip at the knee).
        raise _retake(_KNEE_BENT)
    if knee_f is None:
        # Unconfirmed: only trusted with leg in view above it, so a false minimum where
        # the scan ends (the knee out of frame) is never measured.
        if knee_w is None or marks.s_top < marks.grid[knee_w] + UNCONFIRMED_KNEE_CLEARANCE_M:
            raise _retake(_KNEE_OUT)
        return marks.s_at(knee_w, marks.widths), KNEE_WIDTH_DIP
    lo = max(knee_f - KNEE_AGREE_BINS, 0)
    hi = min(knee_f + KNEE_AGREE_BINS, len(marks.widths) - 1)
    if hi - lo < 2:  # the front-edge dip lies beyond the fitted sections
        raise _retake(_KNEE_OUT)
    j = lo + int(np.argmin(marks.widths[lo : hi + 1]))
    if lo < j < hi:
        return marks.s_at(j, marks.widths), KNEE_WIDTH_DIP
    raise _retake(_KNEE_OUT)


def _shin_axis(points: np.ndarray, axis: _Axis, anterior: np.ndarray) -> tuple[_Axis, _Model]:
    """Refit the axis on the lower shin above the ankle (step 4) and rebuild the model.

    The origin keeps its level along the axis so slab positions stay comparable."""
    model = _build_model(points, axis, anterior)
    marks = _landmarks(model)
    if marks.ankle is None:
        raise _retake(_ANKLE_MISSING)
    s_ankle = float(marks.grid[marks.ankle])
    start = _Axis.of(axis.origin + s_ankle * axis.direction, axis.direction)
    refit = _fit_axis(points, start, AXIS_SHIN_BAND_M)
    if refit is None:
        return axis, model
    new = _Axis.of(refit.origin - s_ankle * refit.direction, refit.direction)
    turned = np.degrees(np.arccos(np.clip(new.direction @ axis.direction, -1.0, 1.0)))
    rel = new.origin - axis.origin
    moved = np.linalg.norm(rel - (rel @ axis.direction) * axis.direction)
    if turned < AXIS_STABLE_DEG and moved < AXIS_STABLE_M:
        return axis, model
    return new, _build_model(points, new, anterior)


def _surface(model: _Model, pts: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Signed distance (N,) (+ outside), unit outward normal (N, 3) and s (N,) of points
    against the model surface (first order: radial offset over the gradient norm)."""
    axis = model.axis
    s, xy = axis.coords(pts)
    n_slabs = len(model.s)
    f = np.clip((s - model.s[0]) / SLAB_STEP_M, 0.0, n_slabs - 1 - 1e-9)
    i0 = np.floor(f).astype(np.int64)
    i1 = np.minimum(i0 + 1, n_slabs - 1)
    ws = (f - i0)[:, None]
    center = model.centers[i0] * (1 - ws) + model.centers[i1] * ws
    rel = xy - center
    rho = np.maximum(np.hypot(rel[:, 0], rel[:, 1]), 1e-9)
    g = np.mod(np.arctan2(rel[:, 1], rel[:, 0]), 2 * np.pi) / (2 * np.pi / RING_POINTS)
    k0 = np.floor(g).astype(np.int64) % RING_POINTS
    k1 = (k0 + 1) % RING_POINTS
    wt = g - np.floor(g)
    ws = ws[:, 0]
    r0 = model.radii[i0, k0] * (1 - wt) + model.radii[i0, k1] * wt
    r1 = model.radii[i1, k0] * (1 - wt) + model.radii[i1, k1] * wt
    r = r0 * (1 - ws) + r1 * ws
    dr_ds = (r1 - r0) / SLAB_STEP_M
    rk0 = model.radii[i0, k0] * (1 - ws) + model.radii[i1, k0] * ws
    rk1 = model.radii[i0, k1] * (1 - ws) + model.radii[i1, k1] * ws
    dr_dt = (rk1 - rk0) / (2 * np.pi / RING_POINTS)
    u = rel / rho[:, None]
    n2 = u - (dr_dt / rho)[:, None] * np.column_stack([-u[:, 1], u[:, 0]])
    normal = n2[:, 0:1] * axis.e1 + n2[:, 1:2] * axis.e2 - dr_ds[:, None] * axis.direction
    norm = np.linalg.norm(normal, axis=1)
    return (rho - r) / norm, normal / norm[:, None], s


def _rotation(rotvec: np.ndarray) -> np.ndarray:
    angle = float(np.linalg.norm(rotvec))
    if angle < 1e-15:
        return np.eye(3)
    k = rotvec / angle
    cross = np.array([[0.0, -k[2], k[1]], [k[2], 0.0, -k[0]], [-k[1], k[0], 0.0]])
    return np.eye(3) + np.sin(angle) * cross + (1 - np.cos(angle)) * cross @ cross


def _align(
    pts: np.ndarray, model: _Model, pivot: np.ndarray, s_range: tuple[float, float]
) -> np.ndarray:
    """4x4 rigid correction of one frame's points onto the model (Gauss-Newton,
    point-to-surface, MAP with a zero-mean prior); identity when too little overlaps."""
    total = np.eye(4)
    x = np.zeros(6)
    prior = np.diag(
        [(REFINE_SIGMA_M / REFINE_PRIOR_SHIFT_M) ** 2] * 3
        + [(REFINE_SIGMA_M / np.radians(REFINE_PRIOR_ROT_DEG)) ** 2] * 3
    )
    cur = pts
    for _ in range(REFINE_STEPS):
        d, n, s = _surface(model, cur)
        sel = np.flatnonzero((np.abs(d) < REFINE_BAND_M) & (s >= s_range[0]) & (s <= s_range[1]))
        if len(sel) < REFINE_MIN_POINTS:
            return np.eye(4)
        if len(sel) > REFINE_MAX_POINTS:
            sel = sel[np.linspace(0, len(sel) - 1, REFINE_MAX_POINTS).astype(np.int64)]
        d, n, p = d[sel], n[sel], cur[sel]
        mad = 1.4826 * float(np.median(np.abs(d - np.median(d))))
        keep = np.abs(d - np.median(d)) <= max(OUTLIER_FACTOR * mad, OUTLIER_FLOOR_M)
        jac = np.column_stack([n, np.cross(p - pivot, n)])[keep]
        # Depth noise is spatially correlated (ARKit filters it), so a frame's points
        # count as REFINE_EFFECTIVE_POINTS independent ones against the prior.
        scale = REFINE_EFFECTIVE_POINTS / len(jac)
        lhs = scale * jac.T @ jac + prior
        rhs = -scale * jac.T @ d[keep] - prior @ x
        dx = np.linalg.solve(lhs, rhs)
        x = x + dx
        rot = _rotation(dx[3:])
        step = np.eye(4)
        step[:3, :3] = rot
        step[:3, 3] = pivot - rot @ pivot + dx[:3]
        total = step @ total
        cur = cur @ rot.T + step[:3, 3]
        if np.abs(dx[:3]).max() < 1e-5 and np.abs(dx[3:]).max() < 1e-5:
            break
    return total


def _apply(transform: np.ndarray, pts: np.ndarray) -> np.ndarray:
    return pts @ transform[:3, :3].T + transform[:3, 3]


def _ray_residuals(
    model: _Model, pts: np.ndarray, cam: np.ndarray
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Where each point's ray from cam meets the model surface, and the point's offset.

    Returns (keep (N,) bool, the intersection (N, 3), its unit normal (N, 3), the
    point's signed distance from it along its ray, projected on that normal (N,)).
    Depth noise moves a point along its ray, so judged at the intersection neither the
    normal, the surface cell nor whether the point is kept depends on the noise. Judged
    at the point, noise also slides it round the section and turns its normal: the
    scale fit read noise as scale, -0.3 percent at 2 mm of noise on an exact cylinder
    (tests/test_reconstruct_depth.py pins the intersection form)."""
    u = pts - cam
    u /= np.maximum(np.linalg.norm(u, axis=1, keepdims=True), 1e-12)
    d, n, _ = _surface(model, pts)
    near = np.abs(d) <= SCALE_BAND_M
    t = np.zeros(len(pts))
    for _ in range(2):  # Newton along the ray: the second step absorbs the curvature
        un = np.minimum((u * n).sum(axis=1), -SCALE_MIN_INCIDENCE)
        t -= d / un
        d, n, _ = _surface(model, pts + t[:, None] * u)
    un = (u * n).sum(axis=1)
    keep = (
        near
        & (un < -SCALE_MIN_INCIDENCE)
        & (np.abs(d) <= OUTLIER_FLOOR_M)  # converged onto the surface
        & (np.abs(t) <= SCALE_BAND_M / SCALE_MIN_INCIDENCE)
    )
    return keep, pts + t[:, None] * u, n, -t * un


def depth_scale_error(
    per_frame: Sequence[np.ndarray],
    cams: np.ndarray,
    model: _Model,
    center: np.ndarray,
    s_range: tuple[float, float],
) -> float | None:
    """Relative scale of the depth against the poses (step 6), or None when the sweep
    cannot tell it from shape. per_frame: each frame's world points; cams (K, 3): their
    camera positions; center: a point on the leg.

    Depth too long by beta (or camera positions too close by beta: a pose scale error)
    moves frame k's points by -beta (cams[k] - center), so a surface point's offset
    along its normal n is -beta n.(cams[k] - center). Within one cell of the surface the
    model's own error is the same for every frame; regressing the offsets on that
    camera term after removing each cell's means leaves beta. The correction translates
    frame k by +beta (cams[k] - center)."""
    offsets, regressor, cells, frame_ids = [], [], [], []
    for k, (pts, cam) in enumerate(zip(per_frame, cams, strict=True)):
        if len(pts) == 0:
            continue
        keep, hit, normal, offset = _ray_residuals(model, pts, cam)
        s, xy = model.axis.coords(hit[keep])
        inside = (s >= s_range[0]) & (s <= s_range[1])
        angle = np.arctan2(xy[inside, 1], xy[inside, 0])
        s_bin = np.floor((s[inside] - s_range[0]) / SCALE_S_BIN_M).astype(np.int64)
        a_bin = np.floor((angle + np.pi) / (2 * np.pi) * SCALE_ANGLE_BINS).astype(np.int64)
        cells.append(s_bin * SCALE_ANGLE_BINS + np.clip(a_bin, 0, SCALE_ANGLE_BINS - 1))
        offsets.append(offset[keep][inside])
        regressor.append(normal[keep][inside] @ (cam - center))
        frame_ids.append(np.full(int(inside.sum()), k))
    if not cells:
        return None
    d, g, cell = np.concatenate(offsets), np.concatenate(regressor), np.concatenate(cells)
    frame = np.concatenate(frame_ids)
    keep = np.ones(len(d), dtype=bool)
    beta = 0.0
    for _ in range(3):  # trimmed: refit without the points beyond OUTLIER_FACTOR MADs
        if keep.sum() < SCALE_MIN_POINTS:
            return None
        _, inverse = np.unique(cell[keep], return_inverse=True)
        counts = np.bincount(inverse)
        d_in = d[keep] - (np.bincount(inverse, d[keep]) / counts)[inverse]
        g_in = g[keep] - (np.bincount(inverse, g[keep]) / counts)[inverse]
        # Between frames only: within one frame the regressor varies with the normal,
        # which a frame's own translation explains as well as a scale.
        _, pair = np.unique(cell[keep] * len(cams) + frame[keep], return_inverse=True)
        g_pair = (np.bincount(pair, g_in) / np.bincount(pair))[pair]
        if float(np.sqrt(np.mean(g_pair**2))) < SCALE_MIN_SPREAD_M:
            return None
        beta = -float(d_in @ g_in) / float(g_in @ g_in)
        resid = d_in + beta * g_in
        mad = 1.4826 * float(np.median(np.abs(resid - np.median(resid))))
        idx = np.flatnonzero(keep)
        keep[idx[np.abs(resid) > max(OUTLIER_FACTOR * mad, OUTLIER_FLOOR_M)]] = False
    return beta


def _fused(per_frame: list[np.ndarray]) -> np.ndarray:
    fused, _ = fuse(np.vstack(per_frame))
    if len(fused) < MIN_LEG_POINTS:
        raise _retake(_NO_LEG)
    return fused


def _leg(
    fused: np.ndarray, floor: float | None, anchor: np.ndarray | None, center_xz: np.ndarray
) -> np.ndarray:
    above = fused if floor is None else fused[fused[:, 1] > floor + FLOOR_CLEARANCE_M]
    leg = leg_points(above, anchor, center_xz)
    if len(leg) < MIN_LEG_POINTS:
        raise _retake(_NO_LEG)
    return leg


def _refine_range(marks: _Landmarks) -> tuple[float, float]:
    """Slabs the frames are aligned on: from below the ankle (the malleoli fix the
    height) to the knee, or to the thigh onset when the knee is not found yet."""
    if marks.ankle is None:
        raise _retake(_ANKLE_MISSING)
    s_ankle = float(marks.grid[marks.ankle])
    top = marks.knee if marks.knee is not None else marks.onset
    s_top = float(marks.grid[top]) if top is not None else s_ankle + REFINE_REACH_M
    return s_ankle - REFINE_BELOW_ANKLE_M, s_top


def _knee_angle_deg(points: np.ndarray, axis: _Axis, s_knee: float) -> float | None:
    """Angle between the shin axis and the thigh's principal direction, when enough of
    an elongated thigh is in view; None otherwise."""
    s, _ = axis.coords(points)
    knee_point = axis.origin + s_knee * axis.direction
    dist = np.linalg.norm(points - knee_point, axis=1)
    thigh = points[(s > s_knee + THIGH_START_M) & (dist <= THIGH_REACH_M)]
    if len(thigh) < THIGH_MIN_POINTS:
        return None
    mean = thigh.mean(axis=0)
    _, sv, vt = np.linalg.svd(thigh - mean, full_matrices=False)
    if sv[0] < THIGH_ELONGATION * sv[1]:
        return None
    direction = vt[0] if (mean - knee_point) @ vt[0] >= 0 else -vt[0]
    return float(np.degrees(np.arccos(np.clip(direction @ axis.direction, -1.0, 1.0))))


def _loft_rings(rings: np.ndarray) -> trimesh.Trimesh:
    """Closed mesh through world rings (R, P, 3), counterclockwise about the axis."""
    n_rings, p, _ = rings.shape
    caps = rings[[0, -1]].mean(axis=1)
    vertices = np.vstack([rings.reshape(-1, 3), caps])
    ids = np.arange(n_rings * p).reshape(n_rings, p)
    a, b = ids[:-1], np.roll(ids[:-1], -1, axis=1)
    c, d = ids[1:], np.roll(ids[1:], -1, axis=1)
    side = np.vstack(
        [np.column_stack([a.ravel(), b.ravel(), c.ravel()]),
         np.column_stack([b.ravel(), d.ravel(), c.ravel()])]
    )  # fmt: skip
    bottom, top = n_rings * p, n_rings * p + 1
    bottom_cap = np.column_stack([np.full(p, bottom), np.roll(ids[0], -1), ids[0]])
    top_cap = np.column_stack([np.full(p, top), ids[-1], np.roll(ids[-1], -1)])
    return trimesh.Trimesh(
        vertices=vertices, faces=np.vstack([side, bottom_cap, top_cap]), process=False
    )


def anatomical_anterior(
    axis: _Axis, leg: np.ndarray, cam_pos: np.ndarray, s_ankle: float, s_knee: float
) -> Anterior:
    """The front of the shin from the foot in the leg's points and the cameras (step 9,
    anterior.py), in axis's slice plane (to_world with axis.e1, axis.e2)."""
    _, cam_xy = axis.coords(cam_pos)
    s, xy = axis.coords(leg)
    return choose_anterior(camera_direction(cam_xy), foot_from_points(s, xy, s_ankle, s_knee))


def _check_inputs(
    frames: Sequence[DepthFrame],
    floor_y: float | None,
    anchor_world: np.ndarray | None,
    min_confidence: int,
) -> tuple[float | None, np.ndarray | None]:
    if min_confidence not in (CONFIDENCE_LOW, CONFIDENCE_MEDIUM, CONFIDENCE_HIGH):
        raise ValueError("min_confidence must be an ARConfidenceLevel")
    if not isinstance(frames, Sequence):
        raise _retake(_BAD_DATA)
    if len(frames) == 0:
        raise _retake(_NO_FRAMES)
    if len(frames) > MAX_FRAMES:
        raise _retake(_BAD_DATA)
    for frame in frames:
        _validate(frame)
    anchor = None
    if anchor_world is not None:
        try:
            anchor = np.asarray(anchor_world, dtype=np.float64)
        except (TypeError, ValueError):
            raise _retake(_BAD_DATA) from None
        if anchor.shape != (3,) or not np.all(np.isfinite(anchor)):
            raise _retake(_BAD_DATA)
    floor = None
    if floor_y is not None:
        try:
            floor = float(floor_y)
        except (TypeError, ValueError):
            raise _retake(_BAD_DATA) from None
        if not np.isfinite(floor):
            raise _retake(_BAD_DATA)
    return floor, anchor


def reconstruct_depth(
    frames: Sequence[DepthFrame],
    floor_y: float | None,
    *,
    anchor_world: np.ndarray | None = None,
    min_confidence: int = CONFIDENCE_HIGH,
) -> DepthResult:
    """Depth frames -> ankle-to-knee mesh (ARKit world meters) plus artifacts.

    floor_y: ARKit floor plane height when the client detected one. anchor_world: a
    world point on or next to the leg (picks the leg's component). min_confidence:
    lowest ARConfidenceLevel kept.

    Raises ReconstructionQualityError with a user-facing retake reason.
    """
    floor, anchor = _check_inputs(frames, floor_y, anchor_world, min_confidence)
    tracked = [f for f in frames if f.tracking == TRUSTED_TRACKING]
    if len(tracked) < MIN_FRAMES:
        raise _retake(_NO_FRAMES)
    c2ws = np.array([np.asarray(f.camera_to_world, dtype=np.float64) for f in tracked])
    focus = focus_point(c2ws)
    center_xz = focus[[0, 2]] if anchor is None else anchor[[0, 2]]

    per_frame: list[np.ndarray] = []
    cams: list[np.ndarray] = []
    for f, c2w in zip(tracked, c2ws, strict=True):
        pts = frame_points(f, min_confidence)
        pts = pts[
            (np.hypot(pts[:, 0] - center_xz[0], pts[:, 2] - center_xz[1]) <= CROP_RADIUS_M)
            & (np.abs(pts[:, 1] - focus[1]) <= CROP_HALF_HEIGHT_M)
        ]
        if len(pts) >= MIN_SLICE_POINTS:
            per_frame.append(pts)
            cams.append(c2w[:3, 3])
    if len(per_frame) < MIN_FRAMES:
        raise _retake(_NO_LEG)
    cam_pos = np.array(cams)

    fused = _fused(per_frame)
    floor_source = "given"
    if floor is None:
        floor = detect_floor(fused[:, 1])
        floor_source = "none" if floor is None else "detected"
    leg = _leg(fused, floor, anchor, center_xz)

    origin = np.array([center_xz[0], focus[1], center_xz[1]])
    axis = _fit_axis(leg, _Axis.of(origin, np.array([0.0, 1.0, 0.0])), AXIS_BAND_M)
    if axis is None:
        raise _retake(_NO_LEG)
    _, cam_xy = axis.coords(cam_pos)
    span = _span_deg(np.arctan2(cam_xy[:, 1], cam_xy[:, 0]))
    if span < MIN_SWEEP_SPAN_DEG:
        raise _retake(_NARROW)
    anterior = (cam_xy / np.linalg.norm(cam_xy, axis=1, keepdims=True)).mean(axis=0)
    anterior /= np.linalg.norm(anterior)

    axis, model = _shin_axis(leg, axis, anterior)
    corrections = [np.eye(4) for _ in per_frame]
    # The scale correction's share of each frame's translation: it is not leg motion.
    scale_shift = np.zeros((len(per_frame), 3))
    scale_error = 0.0
    s_range = (0.0, 0.0)
    for _ in range(REFINE_ROUNDS):
        marks = _landmarks(model)
        s_range = _refine_range(marks)
        pivot = axis.world(np.array(0.5 * (s_range[0] + s_range[1])), np.zeros(2))
        for i, pts in enumerate(per_frame):
            corrections[i] = (
                _align(_apply(corrections[i], pts), model, pivot, s_range) @ (corrections[i])
            )
        fused = _fused([_apply(m, p) for m, p in zip(corrections, per_frame, strict=True)])
        leg = _leg(fused, floor, anchor, center_xz)
        axis, model = _shin_axis(leg, axis, anterior)
        # Rebuilt before the next alignment, which would otherwise pull every frame
        # back onto the model the scale error shaped.
        pivot = axis.world(np.array(0.5 * (s_range[0] + s_range[1])), np.zeros(2))
        cams_now = np.array([_apply(m, c) for m, c in zip(corrections, cam_pos, strict=True)])
        beta = depth_scale_error(
            [_apply(m, p) for m, p in zip(corrections, per_frame, strict=True)],
            cams_now,
            model,
            pivot,
            s_range,
        )
        if beta is None or abs(beta) < SCALE_STABLE:
            continue
        scale_error += beta
        if abs(scale_error) > MAX_DEPTH_SCALE_ERROR:
            raise _retake(_SCALE)
        shifts = beta * (cams_now - pivot)
        scale_shift += shifts
        for i, shift in enumerate(shifts):
            corrections[i] = corrections[i].copy()
            corrections[i][:3, 3] += shift
        fused = _fused([_apply(m, p) for m, p in zip(corrections, per_frame, strict=True)])
        leg = _leg(fused, floor, anchor, center_xz)
        axis, model = _shin_axis(leg, axis, anterior)
    # Measured at the segment's ends: a matrix's own translation is the world origin's,
    # meters away. The scale correction is taken out (later rotations turn it by under
    # a degree).
    ends = axis.world(np.array(s_range)[:, None], np.zeros((2, 2)))
    shift_max = max(
        float(np.linalg.norm(_apply(m, ends) - ends - shift, axis=1).max())
        for m, shift in zip(corrections, scale_shift, strict=True)
    )
    rot_max = max(
        float(np.degrees(np.arccos(np.clip((np.trace(m[:3, :3]) - 1) / 2, -1.0, 1.0))))
        for m in corrections
    )
    if shift_max > MAX_FRAME_SHIFT_M:
        raise _retake(_MOVED)

    marks = _landmarks(model)
    if marks.ankle is None:
        raise _retake(_ANKLE_MISSING)
    s_knee, knee_method = choose_knee(marks)
    s_ankle = marks.s_at(marks.ankle, marks.widths)
    s_front = front_knee_s(marks)
    onset = marks.onset
    # Above a thigh onset below the knee, or above the last fitted section (a front-edge
    # knee past them), the rings repeat the last section that is shin.
    s_hold = min(s_knee, float(model.s[-1]))
    if onset is not None and marks.grid[onset] < s_knee:
        s_hold = min(s_hold, float(marks.grid[onset]) - HOLD_MARGIN_M)
    if s_hold < s_knee:
        s_top_slice = s_ankle + TOP_SLICE_FRACTION * (s_knee - s_ankle)
        if s_hold < s_top_slice + HOLD_COVER_MARGIN_M:
            raise _retake(_KNEE_BENT)
    leg_length_mm = meters_to_mm(s_knee - s_ankle)
    if not LEG_LENGTH_MIN_MM <= leg_length_mm <= LEG_LENGTH_MAX_MM:
        raise _retake(_KNEE_OUT)

    in_leg = (model.s >= s_ankle) & (model.s <= min(s_knee, s_hold)) & np.isfinite(model.rms)
    if in_leg.sum() < MIN_PROFILE_BINS:
        raise _retake(_NO_LEG)
    residual_median = float(np.median(model.rms[in_leg]))
    coverage_median = float(np.median(model.span[in_leg]))
    coverage_min = float(model.span[in_leg].min())
    if coverage_median < MIN_COVERAGE_DEG:
        raise _retake(_NARROW)
    if residual_median > MAX_MEDIAN_RESIDUAL_M:
        raise _retake(_MOVED)

    ring_s = np.append(np.arange(s_ankle, s_knee, SLAB_STEP_M), s_knee)
    ring_at = np.minimum(ring_s, s_hold)
    flat = model.rings().reshape(len(model.s), -1)
    ring_xy = np.column_stack(
        [np.interp(ring_at, model.s, flat[:, c]) for c in range(flat.shape[1])]
    ).reshape(len(ring_s), RING_POINTS, 2)
    mesh = _loft_rings(axis.world(ring_s[:, None], ring_xy))
    front = anatomical_anterior(axis, leg, cam_pos, s_ankle, s_knee)

    artifacts: dict[str, Any] = {
        "method": METHOD,
        "depth_version": DEPTH_VERSION,
        "frames_total": len(frames),
        "frames_used": len(per_frame),
        "frames_skipped": len(frames) - len(per_frame),
        "min_confidence": int(min_confidence),
        "fused_points": int(len(fused)),
        "leg_points": int(len(leg)),
        "floor_source": floor_source,
        "anchor_used": anchor is not None,
        "azimuth_span_deg": span,
        "axis_point_m": [float(x) for x in axis.origin],
        "axis_direction": [float(x) for x in axis.direction],
        "axis_tilt_deg": float(np.degrees(np.arccos(np.clip(axis.direction[1], -1.0, 1.0)))),
        "anterior_world": to_world(front.direction, axis.e1, axis.e2),
        "anterior_source": front.source,
        "anterior_camera_disagreement_deg": front.camera_disagreement_deg,
        "frame_shift_max_mm": float(meters_to_mm(shift_max)),
        # The depth-against-pose scale this step removed (+: the depth read long), after
        # per-frame alignment had taken part of it.
        "depth_scale_error": float(scale_error),
        "frame_rotation_max_deg": rot_max,
        "leg_length_mm": float(leg_length_mm),
        "coverage_median_deg": coverage_median,
        "coverage_min_deg": coverage_min,
        "residual_median_mm": float(meters_to_mm(residual_median)),
        "knee_method": knee_method,
        "leg_length_front_edge_mm": (
            None if s_front is None else float(meters_to_mm(s_front - s_ankle))
        ),
        "knee_angle_deg": _knee_angle_deg(leg, axis, s_knee),
        "thigh_onset_mm": (
            None if onset is None else float(meters_to_mm(marks.grid[onset] - s_ankle))
        ),
        "slices": len(ring_s),
    }
    return DepthResult(mesh=mesh, artifacts=artifacts)
