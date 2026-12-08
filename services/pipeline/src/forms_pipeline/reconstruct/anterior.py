"""The front of the shin for the anatomical OW/OD frame (docs/DESIGN.md 12.2).

Pure numpy, no IO. Shared by the depth and silhouette reconstructions, which both
work in a slice plane perpendicular to the shin axis: every direction here is a
2-vector in that plane, and each caller maps the result to ARKit world (to_world).

Cues:
- camera: the mean direction from the axis to the cameras. A sweep round the front
  straddles the shin's front, but the mean follows whichever side the user favoured:
  an arc centred 25 to 55 degrees off the front turned the frame as far and swapped
  OW and OD by 6 to 9 mm (docs/SCAN-BENCH.md, lopsided_sweep).
- foot: the direction from the ankle axis to the foot below it. It does not depend
  on where the user stood. The foot points forward turned out by the thigh-foot
  angle (about 10 degrees, -5 to 30 in children), and the scan does not say which
  leg it is, so its error is that angle in an unknown direction.

choose_anterior: the foot bounds the front to a cone of FOOT_CONE_DEG either side of
it, and the camera picks within the cone. A camera outside it is pulled to the
cone's edge, never followed further; without a foot the camera is all there is.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

# anterior_source artifact values.
SOURCE_CAMERA_IN_CONE = "camera_in_foot_cone"  # camera inside the foot's cone, used as is
SOURCE_FOOT_CONE_EDGE = "foot_cone_edge"  # camera outside, pulled to the cone's edge
SOURCE_FOOT = "foot"  # no camera front: the foot direction
SOURCE_CAMERA = "camera"  # no foot found: the camera mean, unchecked
SOURCE_NONE = "none"

# Half-width of the cone round the foot direction that the camera may choose in:
# about the spread of the thigh-foot angle. Worst case error is the toe angle plus
# this. Bench seed 0 (docs/SCAN-BENCH.md): lopsided silent bad 4 -> 0 at 15; a mean
# of both cues within 30 degrees (else the foot) did the same but moved standard OW
# p90 by +0.32 mm against +0.06 here.
FOOT_CONE_DEG = 15.0
# The camera cue is withheld below this mean resultant length of the unit camera
# directions: an even sweep beyond about 325 degrees has no front. A 180 degree
# sweep gives 0.64, 300 degrees 0.19.
CAMERA_MIN_RESULTANT = 0.1
# The foot is sought below the ankle landmark by this share of Leg_Length: the ankle
# sits about 0.24 Leg_Length above the floor, so this is the lower half of that
# height, where the foot runs well forward of the shin.
FOOT_BAND_FRACTION = 0.12
FOOT_MIN_POINTS = 100
ANKLE_MIN_POINTS = 10
FOOT_MIN_SECTIONS = 3
# Depth points: the toe is the points beyond TOE_FRACTION of the band's reach (its
# REACH_QUANTILE radius from the axis), which a front sweep sees from either side, so
# a one-sided view of the foot does not pull it the way it pulls a centroid.
REACH_QUANTILE = 0.98
TOE_FRACTION = 0.85
# A foot reaches far beyond the ankle: its toe at least this many ankle radii from the
# axis (an adult foot, 260 mm long with a quarter behind the ankle, gives about 6 at
# the sole and 4 at 40 mm up), else the band is not a foot (cut away, out of frame)
# and the cue is absent.
MIN_TOE_REACH_ANKLES = 2.0
ANKLE_SLAB_M = 0.005
# The toe points must point one way: mean resultant length of their unit directions.
MIN_TOE_RESULTANT = 0.9
# Silhouette sections: the largest shift of a foot section's center from the ankle
# section's center must reach this share of Leg_Length (an adult foot gives 0.1 to
# 0.16), else the band is not a foot.
MIN_FOOT_SHIFT_FRACTION = 0.04
# Only sections shifted at least this share of the largest shift count: near the top
# of the band the shift is a few mm and a malleolus or the heel turns it (a child's
# short foot read 20 degrees off over the whole band, bench standard-child-01).
FOOT_CORE_FRACTION = 0.5


@dataclass(frozen=True)
class Anterior:
    direction: np.ndarray | None  # unit (2,) in the slice plane, None = unknown
    source: str  # one of the SOURCE_* values
    camera_disagreement_deg: float | None  # camera to foot angle; None without both


def _unit(v: np.ndarray) -> np.ndarray | None:
    norm = float(np.linalg.norm(v))
    if not np.isfinite(norm) or norm < 1e-12:
        return None
    return v / norm


def _rotate(v: np.ndarray, angle_rad: float) -> np.ndarray:
    c, s = np.cos(angle_rad), np.sin(angle_rad)
    return np.array([c * v[0] - s * v[1], s * v[0] + c * v[1]])


def signed_angle_rad(a: np.ndarray, b: np.ndarray) -> float:
    """Angle turning unit 2-vector a onto b, counterclockwise positive, in (-pi, pi]."""
    return float(np.arctan2(a[0] * b[1] - a[1] * b[0], a @ b))


def camera_direction(cam_xy: np.ndarray) -> np.ndarray | None:
    """Mean unit direction from the axis to the cameras (N, 2), or None without a front."""
    if len(cam_xy) == 0:
        return None
    dirs = cam_xy / np.maximum(np.linalg.norm(cam_xy, axis=1, keepdims=True), 1e-12)
    mean = dirs.mean(axis=0)
    resultant = float(np.linalg.norm(mean))
    if not np.isfinite(resultant) or resultant < CAMERA_MIN_RESULTANT:
        return None
    return mean / resultant


def _foot_band(s: np.ndarray, s_ankle: float, s_knee: float) -> np.ndarray | None:
    length = s_knee - s_ankle
    if not np.isfinite(length) or length <= 0:
        return None
    return s <= s_ankle - FOOT_BAND_FRACTION * length


def foot_from_points(
    s: np.ndarray, xy: np.ndarray, s_ankle: float, s_knee: float
) -> np.ndarray | None:
    """Toe direction from the leg's points (s along the axis, xy in the slice plane with
    the axis at the origin), or None when the points below the ankle are not a foot."""
    band = _foot_band(s, s_ankle, s_knee)
    if band is None or band.sum() < FOOT_MIN_POINTS:
        return None
    ankle = np.abs(s - s_ankle) <= ANKLE_SLAB_M
    if ankle.sum() < ANKLE_MIN_POINTS:
        return None
    ankle_radius = float(np.median(np.linalg.norm(xy[ankle], axis=1)))
    pts = xy[band]
    r = np.linalg.norm(pts, axis=1)
    reach = float(np.quantile(r, REACH_QUANTILE))
    if reach < MIN_TOE_REACH_ANKLES * ankle_radius:
        return None
    toe = (r >= TOE_FRACTION * reach) & (r <= reach)
    if toe.sum() < 3:
        return None
    mean = (pts[toe] / r[toe, None]).mean(axis=0)
    if float(np.linalg.norm(mean)) < MIN_TOE_RESULTANT:
        return None
    return _unit(mean)


def foot_from_centers(
    s: np.ndarray, centers: np.ndarray, s_ankle: float, s_knee: float
) -> np.ndarray | None:
    """Direction from the ankle section's center to the foot sections' centers (s along
    the axis, centers (N, 2) in the slice plane), or None when there is no foot."""
    ok = np.all(np.isfinite(centers), axis=1)
    band = _foot_band(s, s_ankle, s_knee)
    if band is None or ok.sum() < 2:
        return None
    band &= ok
    if band.sum() < FOOT_MIN_SECTIONS or not s[ok][0] <= s_ankle <= s[ok][-1]:
        return None
    at_ankle = np.array([np.interp(s_ankle, s[ok], centers[ok, c]) for c in range(2)])
    shifts = centers[band] - at_ankle
    size = np.linalg.norm(shifts, axis=1)
    peak = float(size.max())
    if peak < MIN_FOOT_SHIFT_FRACTION * (s_knee - s_ankle):
        return None
    return _unit(shifts[size >= FOOT_CORE_FRACTION * peak].sum(axis=0))


def choose_anterior(camera: np.ndarray | None, foot: np.ndarray | None) -> Anterior:
    """The front from the camera and foot cues (unit 2-vectors, or None when absent)."""
    if foot is None:
        return Anterior(camera, SOURCE_NONE if camera is None else SOURCE_CAMERA, None)
    if camera is None:
        return Anterior(foot, SOURCE_FOOT, None)
    turn = signed_angle_rad(foot, camera)
    disagreement = float(np.degrees(abs(turn)))
    cone = np.radians(FOOT_CONE_DEG)
    if abs(turn) <= cone:
        return Anterior(camera, SOURCE_CAMERA_IN_CONE, disagreement)
    return Anterior(_rotate(foot, float(np.sign(turn)) * cone), SOURCE_FOOT_CONE_EDGE, disagreement)


def to_world(direction: np.ndarray | None, e1: np.ndarray, e2: np.ndarray) -> list[float] | None:
    """A slice-plane direction as a world 3-vector (e1, e2: the plane's world basis)."""
    if direction is None:
        return None
    return [float(x) for x in direction[0] * e1 + direction[1] * e2]
