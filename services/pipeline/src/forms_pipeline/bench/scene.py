"""The capture simulator: a posed leg in a room, cameras on a sweep, and the phone's
sensors (masks, LiDAR depth and confidence, ARKit poses), all as numpy arrays.

Pure: no IO. Scene coordinates are meters, +Y up, the sole of the foot on the floor
at y = 0 under the origin, the leg's front along +Z before any world transform.
The camera and pixel convention is the capture contract's (reconstruct/silhouette.py):
camera +X is image right, +Y image up, looking down -Z; pixel (row r, column c) has its
center at (u, v) = (c, r) and a camera point projects to u = cx + fx x / -z,
v = cy - fy y / -z. A phone held upright puts image right toward the floor.

The leg is posed as tests/lidar_synth.py poses it: a knee hinge above the knee
landmark (the thigh rotates backward by the flexion), an ankle bend that tilts the
rigid shin backward while the foot stays flat, and subject sway that pivots the
whole leg about the foot. Shorts are a wider sleeve over the thigh from the hem up;
person segmentation includes them, so they are part of the scene.

The LiDAR sensor model (depth noise growing with distance and incidence, half of it
spatially correlated, multiplicative bias, flying pixels at discontinuities, lowered
confidence at grazing incidence and edges, dropout) and the pose error model (drift
plus jitter) are tests/lidar_synth.py's. The mask model is new: Vision-like boundary
jitter, a systematic dilation or erosion, blobs and holes, and the foot or the
shorts hem cut off.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import trimesh
from scipy import ndimage
from scipy.spatial.transform import Rotation

from forms_pipeline.bench.leg import THIGH_LENGTH_M, Leg, loft

# The wide camera's full sensor image; masks and depth maps are this field of view
# downscaled (ARKit's sceneDepth matches the captured image's aspect).
SENSOR_W, SENSOR_H = 1920, 1440
RING_POINTS = 96
RING_STEP_M = 0.0025
SWEEP_STEP_DEG = 3.0
NEAR_M = 0.02
LIDAR_RANGE_M = 5.0
ROOM_HALF_M = 1.6
ROOM_HEIGHT_M = 2.5
# Triangle-pixel candidates per rasterizer chunk: bounds memory for a close-up frame.
RASTER_CHUNK = 3_000_000

# LiDAR sensor model constants (tests/lidar_synth.py).
EDGE_JUMP = 0.05
GRAZING_NOISE = 1.5
MEDIUM_BELOW_COS = np.cos(np.radians(65.0))
LOW_BELOW_COS = np.cos(np.radians(80.0))
CORRELATION_PX = 12


@dataclass(frozen=True)
class Pose:
    flexion_deg: float = 0.0  # knee: thigh rotated backward from the shin's line
    tilt_deg: float = 0.0  # shin leaning backward from vertical, foot flat
    shorts_hem_m: float = 0.08  # hem above the knee landmark, reference-size meters
    shorts_extra_m: float = 0.015  # sleeve over the thigh
    chair: bool = False
    side_box: bool = True


@dataclass(frozen=True)
class DepthNoise:
    sigma_scale: float = 0.0  # 1.0: 1 mm at 0.3 m rising to 4 mm at 1 m
    bias: float = 0.0  # multiplicative
    flying_fraction: float = 0.0
    confidence: bool = False
    dropout: float = 0.0


@dataclass(frozen=True)
class MaskNoise:
    dilation_px: float = 0.0  # signed: positive grows the mask
    jitter_px: float = 0.0  # amplitude of the smooth boundary wobble
    blob_rate: float = 0.0  # expected false-positive blobs per frame
    hole_rate: float = 0.0  # expected holes per frame
    foot_cut_rate: float = 0.0  # share of frames with the foot segmented away
    hem_cut: bool = False  # segmentation stops at the shorts hem in every frame


@dataclass(frozen=True)
class PoseNoise:
    jitter_m: float = 0.0
    jitter_deg: float = 0.0
    drift_m: float = 0.0  # end to end
    drift_deg: float = 0.0
    limited_factor: float = 5.0  # jitter multiplier on tracking-limited frames


# --- posing ---------------------------------------------------------------------------


def _smoothstep(x: np.ndarray) -> np.ndarray:
    t = np.clip(x, 0.0, 1.0)
    return t * t * (3 - 2 * t)


class PosedLeg:
    """The leg mesh in leg-local meters and the maps that pose it into the scene."""

    def __init__(self, leg: Leg, pose: Pose) -> None:
        self.leg, self.pose = leg, pose
        s = leg.params.size
        self.joint_h = leg.params.joint_h_m
        self.joint_z = float(leg.section(np.array([self.joint_h]))[3][0])
        self.bend = (0.03 * s, 0.07 * s)  # ankle joint band, below the ankle landmark
        lo, hi = self.bend
        self.pivot_y = 0.5 * (lo + hi)
        self.pivot_z = float(leg.section(np.array([self.pivot_y]))[3][0])
        self.thigh_top = self.joint_h + THIGH_LENGTH_M
        self.hem_h = min(leg.params.knee_h_m + pose.shorts_hem_m * s, self.thigh_top - 0.05)

    def hinge(self, points: np.ndarray, flexion_deg: float | None = None) -> np.ndarray:
        """Leg-local points rotated about the knee hinge: +y turns toward -z."""
        phi = np.radians(self.pose.flexion_deg if flexion_deg is None else flexion_deg)
        out = points.copy()
        dy, dz = points[..., 1] - self.joint_h, points[..., 2] - self.joint_z
        out[..., 1] = self.joint_h + dy * np.cos(phi) + dz * np.sin(phi)
        out[..., 2] = self.joint_z - dy * np.sin(phi) + dz * np.cos(phi)
        return out

    def ankle_bend(self, points: np.ndarray, full: bool = False) -> np.ndarray:
        """Shin tilted backward about the ankle joint, growing smoothly across the band
        (full: the rigid shin's rotation everywhere, for points known to be above it)."""
        if self.pose.tilt_deg == 0:
            return points
        lo, hi = self.bend
        ramp = 1.0 if full else _smoothstep((points[..., 1] - lo) / (hi - lo))
        phi = np.radians(self.pose.tilt_deg) * ramp
        out = points.copy()
        dy, dz = points[..., 1] - self.pivot_y, points[..., 2] - self.pivot_z
        out[..., 1] = self.pivot_y + dy * np.cos(phi) + dz * np.sin(phi)
        out[..., 2] = self.pivot_z - dy * np.sin(phi) + dz * np.cos(phi)
        return out

    def to_scene(self, local: np.ndarray, sway_rotvec: np.ndarray | None = None) -> np.ndarray:
        """Leg-local (knee already hinged) -> scene: ankle bend, then sway about the foot."""
        bent = self.ankle_bend(local)
        if sway_rotvec is None:
            return bent
        return bent @ Rotation.from_rotvec(sway_rotvec).as_matrix().T

    def mesh(self) -> trimesh.Trimesh:
        """Shin, swept knee joint, hinged thigh and shorts sleeve, leg-local meters."""
        leg = self.leg
        shin = loft(leg.rings(np.arange(0.0, self.joint_h + 1e-9, RING_STEP_M), RING_POINTS))
        hs = np.arange(self.joint_h, self.thigh_top + 1e-9, RING_STEP_M)
        parts = [shin, loft(self.hinge(leg.rings(hs, RING_POINTS)))]
        if self.pose.flexion_deg > 0:
            joint = leg.rings(np.array([self.joint_h]), RING_POINTS)[0]
            steps = int(np.ceil(self.pose.flexion_deg / SWEEP_STEP_DEG)) + 1
            angles = np.linspace(0.0, self.pose.flexion_deg, steps)
            parts.append(loft(np.stack([self.hinge(joint, f) for f in angles])))
        if self.pose.shorts_extra_m > 0:
            sleeve_h = np.arange(self.hem_h, self.thigh_top + 1e-9, RING_STEP_M)
            sleeve = leg.rings(sleeve_h, RING_POINTS, extra_m=self.pose.shorts_extra_m)
            parts.append(loft(self.hinge(sleeve) if self.hem_h >= self.joint_h else sleeve))
        return trimesh.util.concatenate(parts)

    def axis_point(self, h: float) -> np.ndarray:
        """Scene point on the section-center line of the rigid shin at leg-local h."""
        _, _, cx, cz = self.leg.section(np.array([h]))
        return self.ankle_bend(np.array([cx[0], h, cz[0]]), full=h > self.bend[1])

    def thigh_point(self, along_m: float) -> np.ndarray:
        """Scene point on the thigh's center line, along_m above the hinge."""
        h = self.joint_h + along_m
        _, _, cx, cz = self.leg.section(np.array([h]))
        return self.ankle_bend(self.hinge(np.array([cx[0], h, cz[0]])), full=True)

    def anterior(self) -> np.ndarray:
        """The rigid shin's front direction in the scene."""
        phi = np.radians(self.pose.tilt_deg)
        return np.array([0.0, np.sin(phi), np.cos(phi)])

    def boxes(self) -> list[np.ndarray]:
        """Axis-aligned obstacles [[lo], [hi]]: a box beside the foot, a chair seat."""
        s = self.leg.params.size
        out = []
        if self.pose.side_box:
            lo = np.array([0.22, 0.0, -0.10]) * max(s, 0.8)
            out.append(np.array([lo, lo + np.array([0.15, 0.15, 0.15])]))
        if self.pose.chair:
            far = self.thigh_point(THIGH_LENGTH_M)
            a, _, _, _ = self.leg.section(np.array([self.thigh_top]))
            top = far[1] - 1.05 * a[0]  # the thigh's underside at its far end
            knee = self.thigh_point(0.0)
            front = knee[2] - 0.09 * s
            seat = np.array([[-0.25, top - 0.04, front - 0.40], [0.25, top, front]])
            out.append(seat)
            mid = seat.mean(axis=0)
            out.append(np.array([[mid[0] - 0.04, 0.0, mid[2] - 0.04],
                                 [mid[0] + 0.04, top - 0.04, mid[2] + 0.04]]))  # fmt: skip
        return out


# --- cameras ---------------------------------------------------------------------------


def look_at_portrait(position: np.ndarray, target: np.ndarray, roll_rad: float) -> np.ndarray:
    """Phone held upright looking at target (image right toward the floor), rolled
    about the viewing axis by roll_rad."""
    back = position - target
    back /= np.linalg.norm(back)
    down = np.array([0.0, -1.0, 0.0])
    x = down - (down @ back) * back
    x /= np.linalg.norm(x)
    y = np.cross(back, x)
    c, s = np.cos(roll_rad), np.sin(roll_rad)
    m = np.eye(4)
    m[:3, 0], m[:3, 1] = c * x + s * y, -s * x + c * y
    m[:3, 2], m[:3, 3] = back, position
    return m


def scaled_intrinsics(
    full: tuple[float, float, float, float], width: int, height: int
) -> tuple[float, float, float, float]:
    """Sensor intrinsics rescaled to a (width, height) image, pixel centers kept."""
    fx, fy, cx, cy = full
    sx, sy = width / SENSOR_W, height / SENSOR_H
    return (fx * sx, fy * sy, (cx + 0.5) * sx - 0.5, (cy + 0.5) * sy - 0.5)


def project(
    c2w: np.ndarray, intr: tuple[float, float, float, float], points: np.ndarray
) -> tuple[np.ndarray, np.ndarray]:
    """Scene points (n, 3) -> pixels (n, 2) as (u, v), and depth in front (n,)."""
    fx, fy, cx, cy = intr
    cam = (points - c2w[:3, 3]) @ c2w[:3, :3]
    d = -cam[:, 2]
    with np.errstate(divide="ignore", invalid="ignore"):
        uv = np.column_stack([cx + fx * cam[:, 0] / d, cy - fy * cam[:, 1] / d])
    return uv, d


# --- rendering -------------------------------------------------------------------------


def camera_rays(intr: tuple[float, float, float, float], h: int, w: int) -> np.ndarray:
    """Camera-space ray per pixel (h, w, 3) with z = -1, so the ray parameter is z-depth."""
    fx, fy, cx, cy = intr
    v, u = np.mgrid[0:h, 0:w].astype(np.float64)
    return np.stack([(u - cx) / fx, -(v - cy) / fy, -np.ones_like(u)], axis=-1)


def rasterize(
    tri: np.ndarray, intr: tuple[float, float, float, float], h: int, w: int
) -> tuple[np.ndarray, np.ndarray]:
    """Z-buffer of camera-space triangles (T, 3, 3): z-depth (h, w) (inf = none) and the
    nearest triangle's unit normal (h, w, 3). Perspective-correct (1/z is affine)."""
    fx, fy, cx, cy = intr
    depth = np.full(h * w, np.inf)
    normal = np.zeros((h * w, 3))
    tri = tri[(-tri[..., 2] > NEAR_M).all(axis=1)]
    d = -tri[..., 2]
    u = cx + fx * tri[..., 0] / d
    v = cy - fy * tri[..., 1] / d
    u0 = np.maximum(np.ceil(u.min(axis=1)), 0).astype(np.int64)
    u1 = np.minimum(np.floor(u.max(axis=1)), w - 1).astype(np.int64)
    v0 = np.maximum(np.ceil(v.min(axis=1)), 0).astype(np.int64)
    v1 = np.minimum(np.floor(v.max(axis=1)), h - 1).astype(np.int64)
    nu, nv = u1 - u0 + 1, v1 - v0 + 1
    keep = (nu > 0) & (nv > 0)
    tri, d, u, v, u0, v0, nu, nv = (x[keep] for x in (tri, d, u, v, u0, v0, nu, nv))
    det = (u[:, 1] - u[:, 0]) * (v[:, 2] - v[:, 0]) - (u[:, 2] - u[:, 0]) * (v[:, 1] - v[:, 0])
    tri_n = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    tri_n /= np.maximum(np.linalg.norm(tri_n, axis=1, keepdims=True), 1e-18)
    count = nu * nv
    bounds = np.searchsorted(np.cumsum(count), np.arange(RASTER_CHUNK, count.sum(), RASTER_CHUNK))
    for sel in np.split(np.arange(len(count)), bounds):
        if len(sel) == 0:
            continue
        c = count[sel]
        idx = np.repeat(sel, c)
        local = np.arange(c.sum()) - np.repeat(np.cumsum(c) - c, c)
        pu = (u0[idx] + local % nu[idx]).astype(np.float64)
        pv = (v0[idx] + local // nu[idx]).astype(np.float64)
        with np.errstate(divide="ignore", invalid="ignore"):
            du, dv = pu - u[idx, 0], pv - v[idx, 0]
            l1 = (du * (v[idx, 2] - v[idx, 0]) - (u[idx, 2] - u[idx, 0]) * dv) / det[idx]
            l2 = ((u[idx, 1] - u[idx, 0]) * dv - du * (v[idx, 1] - v[idx, 0])) / det[idx]
            l0 = 1.0 - l1 - l2
            eps = -1e-9
            inside = (l0 >= eps) & (l1 >= eps) & (l2 >= eps) & (det[idx] != 0)
            z = 1.0 / (l0 / d[idx, 0] + l1 / d[idx, 1] + l2 / d[idx, 2])
        pix = (pv * w + pu).astype(np.int64)[inside]
        z, idx = z[inside], idx[inside]
        order = np.lexsort((z, pix))
        pix, z, idx = pix[order], z[order], idx[order]
        first = np.ones(len(pix), dtype=bool)
        first[1:] = pix[1:] != pix[:-1]
        pix, z, idx = pix[first], z[first], idx[first]
        closer = z < depth[pix]
        depth[pix[closer]] = z[closer]
        normal[pix[closer]] = tri_n[idx[closer]]
    return depth.reshape(h, w), normal.reshape(h, w, 3)


def analytic(
    c2w: np.ndarray, rays_cam: np.ndarray, boxes: list[np.ndarray], room: bool = True
) -> tuple[np.ndarray, np.ndarray]:
    """Room interior (floor, walls, ceiling) and obstacle boxes: z-depth and world normal.
    Without the room, pixels that hit no box are inf."""
    o = c2w[:3, 3]
    d = rays_cam @ c2w[:3, :3].T
    shape = rays_cam.shape[:2]
    depth = np.full(shape, np.inf)
    normal = np.zeros((*shape, 3))
    if room:
        lo = np.array([-ROOM_HALF_M, 0.0, -ROOM_HALF_M])
        hi = np.array([ROOM_HALF_M, ROOM_HEIGHT_M, ROOM_HALF_M])
        with np.errstate(divide="ignore", invalid="ignore"):
            exit_t = np.where(d > 0, (hi - o) / d, (lo - o) / d)
            exit_t = np.where(np.isfinite(exit_t), exit_t, np.inf)
        axis = np.argmin(exit_t, axis=-1)
        depth = np.take_along_axis(exit_t, axis[..., None], -1)[..., 0]
        normal = np.eye(3)[axis]
    for box in boxes:
        with np.errstate(divide="ignore", invalid="ignore"):
            t_a, t_b = (box[0] - o) / d, (box[1] - o) / d
            t_near = np.where(np.isnan(t_a), -np.inf, np.minimum(t_a, t_b))
            t_far = np.where(np.isnan(t_a), np.inf, np.maximum(t_a, t_b))
        enter, leave = t_near.max(axis=-1), t_far.min(axis=-1)
        hit = (enter < leave) & (enter > NEAR_M) & (enter < depth)
        depth = np.where(hit, enter, depth)
        normal = np.where(hit[..., None], np.eye(3)[np.argmax(t_near, axis=-1)], normal)
    return depth, normal


def render(
    leg_world: np.ndarray,
    faces: np.ndarray,
    boxes: list[np.ndarray],
    c2w: np.ndarray,
    intr: tuple[float, float, float, float],
    h: int,
    w: int,
    room: bool,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Scene z-depth (h, w), |cos incidence| (h, w) and the visible-leg mask (h, w)."""
    rays = camera_rays(intr, h, w)
    depth, normal_w = analytic(c2w, rays, boxes, room=room)
    ray_len = np.linalg.norm(rays, axis=-1)
    cos_inc = np.abs(np.einsum("hwk,hwk->hw", rays @ c2w[:3, :3].T, normal_w)) / ray_len
    cam = (leg_world - c2w[:3, 3]) @ c2w[:3, :3]
    leg_d, leg_n = rasterize(cam[faces], intr, h, w)
    closer = leg_d < depth
    depth = np.where(closer, leg_d, depth)
    leg_cos = np.abs(np.einsum("hwk,hwk->hw", rays, leg_n)) / ray_len
    cos_inc = np.where(closer, leg_cos, cos_inc)
    return depth, cos_inc, closer


# --- the LiDAR sensor ------------------------------------------------------------------


def depth_sigma_m(depth_m: np.ndarray) -> np.ndarray:
    """1 mm at 0.3 m rising linearly to 4 mm at 1 m (at normal incidence)."""
    return 0.001 * np.maximum(1.0 + 3.0 * (depth_m - 0.3) / 0.7, 0.5)


def _neighbour_jump(depth: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    padded = np.pad(depth, 1, mode="edge")
    neigh = np.stack([padded[:-2, 1:-1], padded[2:, 1:-1], padded[1:-1, :-2], padded[1:-1, 2:]])
    with np.errstate(invalid="ignore"):
        step = np.abs(neigh - depth[None]) / depth[None]
    step = np.where(np.isfinite(step), step, np.inf)
    k = np.argmax(step, axis=0)
    return np.take_along_axis(step, k[None], 0)[0], np.take_along_axis(neigh, k[None], 0)[0]


def sense_depth(
    depth: np.ndarray, cos_inc: np.ndarray, noise: DepthNoise, rng: np.random.Generator
) -> tuple[np.ndarray, np.ndarray]:
    """True z-depth (m) -> (measured depth in m with 0 = no data, confidence uint8)."""
    h, w = depth.shape
    d = depth.copy()
    conf = np.full((h, w), 2, dtype=np.uint8)
    jump, far = _neighbour_jump(depth)
    edge = jump > EDGE_JUMP
    if noise.flying_fraction > 0:
        fly = edge & np.isfinite(d) & (rng.random((h, w)) < noise.flying_fraction)
        other = np.where(np.isfinite(far), far, d + rng.uniform(0.05, 0.5, (h, w)))
        mix = rng.random((h, w))
        d = np.where(fly, mix * d + (1 - mix) * other, d)
        if noise.confidence:
            conf = np.where(fly, rng.choice([0, 1, 2], size=(h, w), p=[0.6, 0.3, 0.1]), conf)
    if noise.sigma_scale > 0:
        finite = np.isfinite(d)
        sigma = noise.sigma_scale * depth_sigma_m(np.where(finite, d, 1.0))
        sigma *= 1.0 + GRAZING_NOISE * (1.0 - cos_inc)
        coarse = rng.normal(size=(h // CORRELATION_PX + 2, w // CORRELATION_PX + 2))
        corr = ndimage.zoom(coarse, (h / coarse.shape[0], w / coarse.shape[1]), order=1)[:h, :w]
        corr /= max(float(corr.std()), 1e-9)
        white = rng.normal(size=(h, w))
        d = np.where(finite, d + sigma * np.sqrt(0.5) * (white + corr), d)
    d = d * (1.0 + noise.bias)
    if noise.confidence:
        graze = np.where(cos_inc < LOW_BELOW_COS, 0, np.where(cos_inc < MEDIUM_BELOW_COS, 1, 2))
        conf = np.minimum(conf, graze.astype(np.uint8))
        edge_conf = rng.choice([0, 1], size=(h, w)).astype(np.uint8)
        conf = np.where(edge & (conf == 2), edge_conf, conf)
    if noise.dropout > 0:
        drop = rng.random((h, w)) < noise.dropout
        d = np.where(drop, 0.0, d)
        conf = np.where(drop, 0, conf)
    d = np.where(np.isfinite(d) & (d > 0) & (d < LIDAR_RANGE_M), d, 0.0)
    return d, conf.astype(np.uint8)


def block_majority(mask: np.ndarray, shape: tuple[int, int]) -> np.ndarray:
    """A bool mask reduced to shape (an integer factor smaller) by majority per block."""
    h, w = shape
    fh, fw = mask.shape[0] // h, mask.shape[1] // w
    blocks = mask[: h * fh, : w * fw].reshape(h, fh, w, fw)
    return blocks.mean(axis=(1, 3)) >= 0.5


# --- the segmentation model --------------------------------------------------------------


def _smooth_field(shape: tuple[int, int], rng: np.random.Generator, cell: int) -> np.ndarray:
    """Unit-variance noise varying smoothly over about `cell` pixels."""
    h, w = shape
    coarse = rng.normal(size=(h // cell + 3, w // cell + 3))
    field = ndimage.zoom(coarse, ((h + 2 * cell) / coarse.shape[0],
                                  (w + 2 * cell) / coarse.shape[1]), order=3)  # fmt: skip
    field = field[cell : cell + h, cell : cell + w]
    return field / max(float(field.std()), 1e-9)


def _ellipse(shape: tuple[int, int], center: np.ndarray, radii: np.ndarray, angle: float):
    """(region slices, bool mask within the region) of a filled ellipse, clipped."""
    h, w = shape
    reach = float(radii.max()) + 1.0
    rows = int(np.clip(center[1] - reach, 0, h)), int(np.clip(center[1] + reach + 1, 0, h))
    cols = int(np.clip(center[0] - reach, 0, w)), int(np.clip(center[0] + reach + 1, 0, w))
    vv, uu = np.mgrid[rows[0] : max(rows), cols[0] : max(cols)]
    du, dv = uu - center[0], vv - center[1]
    ca, sa = np.cos(angle), np.sin(angle)
    inside = ((ca * du + sa * dv) / radii[0]) ** 2 + ((-sa * du + ca * dv) / radii[1]) ** 2 <= 1
    return (slice(rows[0], max(rows)), slice(cols[0], max(cols))), inside


def half_plane(shape: tuple[int, int], point: np.ndarray, toward: np.ndarray) -> np.ndarray:
    """Pixels on the side of the line through point (u, v) that `toward` points into."""
    h, w = shape
    vv, uu = np.mgrid[0:h, 0:w]
    direction = toward - point
    return (uu - point[0]) * direction[0] + (vv - point[1]) * direction[1] > 0


def corrupt_mask(
    leg: np.ndarray,
    noise: MaskNoise,
    rng: np.random.Generator,
    foot_cut: tuple[np.ndarray, np.ndarray] | None = None,
    hem_cut: tuple[np.ndarray, np.ndarray] | None = None,
) -> np.ndarray:
    """The true visible-leg mask (bool) -> what on-device segmentation would write
    (uint8, 0 or 255). foot_cut / hem_cut: (point, toward) pixel pairs of a half plane
    the segmentation loses (the foot below the cut, the thigh above the hem)."""
    shape = leg.shape
    if leg.any() and (noise.dilation_px != 0 or noise.jitter_px > 0):
        signed = np.where(
            leg,
            ndimage.distance_transform_edt(leg) - 0.5,
            0.5 - ndimage.distance_transform_edt(~leg),
        )
        signed = signed + noise.dilation_px
        if noise.jitter_px > 0:
            signed = signed + noise.jitter_px * _smooth_field(shape, rng, 24)
        out = signed > 0
    else:
        out = leg.copy()
    edge = np.argwhere(leg & ~ndimage.binary_erosion(leg))
    if len(edge):
        for _ in range(int(rng.poisson(noise.blob_rate))):
            v, u = edge[rng.integers(len(edge))]
            radii = rng.uniform(4.0, 18.0, 2)
            center = np.array([u, v]) + rng.normal(0.0, radii.max(), 2)
            region, inside = _ellipse(shape, center, radii, rng.uniform(0, np.pi))
            out[region] |= inside
        inner = np.argwhere(ndimage.binary_erosion(leg, iterations=6))
        for _ in range(int(rng.poisson(noise.hole_rate))):
            if not len(inner):
                break
            v, u = inner[rng.integers(len(inner))]
            region, inside = _ellipse(shape, np.array([u, v]), rng.uniform(3.0, 10.0, 2),
                                      rng.uniform(0, np.pi))  # fmt: skip
            out[region] &= ~inside
    for cut in (foot_cut, hem_cut):
        if cut is not None:
            out &= ~half_plane(shape, cut[0], cut[1])
    return np.where(out, 255, 0).astype(np.uint8)


# --- poses -------------------------------------------------------------------------------


def pose_errors(
    n: int, noise: PoseNoise, limited: np.ndarray, rng: np.random.Generator
) -> tuple[np.ndarray, np.ndarray]:
    """Per frame (n, 3) translation error (m) and rotation-vector error: drift plus
    jitter, the jitter larger on tracking-limited frames."""

    def unit(size: int) -> np.ndarray:
        v = rng.normal(size=(size, 3))
        return v / np.linalg.norm(v, axis=1, keepdims=True)

    factor = np.where(limited, noise.limited_factor, 1.0)[:, None]
    ramp = np.linspace(-0.5, 0.5, n)[:, None]
    t = ramp * noise.drift_m * unit(1) + factor * noise.jitter_m * unit(n) * rng.random((n, 1))
    r = ramp * np.radians(noise.drift_deg) * unit(1)
    r = r + factor * np.radians(noise.jitter_deg) * unit(n) * rng.random((n, 1))
    return t, r


def sway_rotvecs(
    n: int, sway_m: float, pivot_height_m: float, rng: np.random.Generator
) -> np.ndarray:
    """Per frame rotation vector of the leg about the foot: a smooth wobble whose peak
    moves the knee by sway_m."""
    if sway_m <= 0:
        return np.zeros((n, 3))
    t = np.linspace(0.0, 1.0, n)
    phase = rng.uniform(0, 2 * np.pi, 2)
    cycles = rng.uniform(0.7, 1.5)
    ax = np.sin(2 * np.pi * cycles * t + phase[0])
    az = np.sin(2 * np.pi * cycles * t + phase[1])
    scale = sway_m / pivot_height_m / max(float(np.hypot(ax, az).max()), 1e-9)
    return np.column_stack([ax * scale, np.zeros(n), az * scale])
