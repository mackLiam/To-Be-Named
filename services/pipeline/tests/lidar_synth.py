"""Simulated ARKit LiDAR sweeps of a synthetic leg, for reconstruct/depth.py.

Test support only. The scene, in ARKit world meters (+Y up):
- the truth leg of test_silhouette (tapered rotated elliptical sections, a foot on the
  floor, calf bulge, the dip below the kneecap) with non-elliptical detail added as
  radial bumps: both malleoli, the tibial crest, the tibial tuberosity and the kneecap;
- a hinged knee as in bent_knee_synth (hinge 25 mm above the knee dip, thigh rotated
  backward by the flexion, the joint section swept between) and an optional shin tilt
  (knee backward, as when seated with the foot forward) that bends smoothly at the
  ankle joint, below the true ankle landmark, so the foot stays flat on the floor;
- a room (floor, four walls, ceiling), a box on the floor beside the leg and, for a
  seated leg, a chair seat under the thigh.
Every object is a closed surface, so the z-buffer of their union is exactly the first
hit along each pixel ray. Depth is rendered at the depth map's own resolution by
rasterizing the leg's triangles (perspective-correct, 1/z is affine in the image) and
intersecting the boxes analytically.

The sensor model (NoiseConfig, each part switchable): z-depth Gaussian noise growing
with distance and incidence, half of it spatially correlated as ARKit's filtered depth
is; a multiplicative depth bias; flying pixels mixed between the two sides of a depth
discontinuity; confidence lowered at grazing incidence, at edges and on flying pixels;
random dropout; pose drift and jitter (the recorded pose is not the true one); and
subject sway (the leg pivots rigidly about the foot during the sweep).

Truth: extraction/measure.py on the truth leg cropped at the true ankle and knee
planes (the equivalent-diameter minima, the shared landmark definition).
"""

from __future__ import annotations

import functools
from collections.abc import Sequence
from dataclasses import dataclass, field

import numpy as np
import trimesh
from scipy import ndimage
from scipy.spatial.transform import Rotation
from test_silhouette import (
    ANKLE_H,
    ELLIPSE_ANGLE_RAD,
    FLOOR_Y,
    KNEE_H,
    leg_base,
    portrait_camera,
    section,
)

from forms_pipeline.extraction.measure import SLICE_FRACTIONS, extract_measurements
from forms_pipeline.reconstruct.depth import DepthFrame
from forms_pipeline.reconstruct.segment import meters_to_mm

# The depth map of an iPhone Pro: 256 x 192, the wide camera's intrinsics scaled from
# 1920 x 1440 (fx 1450) by 256 / 1920, pixel centers kept.
DEPTH_W, DEPTH_H = 256, 192
_SCALE = DEPTH_W / 1920.0
DEPTH_INTRINSICS = (1450.0 * _SCALE, 1450.0 * _SCALE, 959.5 * _SCALE + 0.5 * _SCALE - 0.5,
                    719.5 * _SCALE + 0.5 * _SCALE - 0.5)  # fmt: skip

JOINT_H = KNEE_H + 0.025  # hinge height, as bent_knee_synth
THIGH_LENGTH_M = 0.35
RING_POINTS = 96
RING_STEP_M = 0.0025
SWEEP_STEP_DEG = 3.0
NEAR_M = 0.02
LIDAR_RANGE_M = 5.0
# The shin tilt bends the leg smoothly over this band of leg-local heights (the ankle
# joint, below the true ankle at ~0.09 m): below it the foot is flat, above it rigid.
ANKLE_BEND_M = (0.03, 0.07)
ROOM_HALF_M = 1.6
ROOM_HEIGHT_M = 2.5

# Radial bumps: (height m, angle rad about the section center from leg-local +x toward
# +z (forward), amplitude m, sigma along the leg m, angular sigma rad).
BUMPS = (
    (0.060, 0.0, 0.007, 0.012, 0.45),  # medial malleolus (+x side)
    (0.050, np.pi, 0.006, 0.012, 0.45),  # lateral malleolus, lower
    (KNEE_H - 0.030, np.pi / 2, 0.003, 0.012, 0.40),  # tibial tuberosity
    (KNEE_H + 0.035, np.pi / 2, 0.007, 0.015, 0.60),  # kneecap
)
# Tibial crest: a ridge just medial of the front along the shaft, so sections are not
# ellipses where the slices are measured.
CREST_AMPLITUDE_M = 0.003
CREST_ANGLE = np.pi / 2 - 0.25
CREST_SIGMA = 0.30
CREST_RANGE = (0.13, 0.42)
CREST_RAMP_M = 0.03


@dataclass(frozen=True)
class NoiseConfig:
    depth_sigma_scale: float = 0.0  # 1.0 = 1 mm at 0.3 m rising to 4 mm at 1 m
    depth_bias: float = 0.0  # multiplicative: measured = true * (1 + bias)
    flying_fraction: float = 0.0  # share of edge pixels mixed between the two sides
    confidence: bool = False  # lower confidence at grazing incidence and edges
    pose_jitter_m: float = 0.0  # per frame, independent
    pose_jitter_deg: float = 0.0
    pose_drift_m: float = 0.0  # end to end over the sweep
    pose_drift_deg: float = 0.0
    sway_m: float = 0.0  # peak displacement of the knee while the foot stays planted
    dropout: float = 0.0  # share of pixels with no data

    @classmethod
    def clean(cls) -> NoiseConfig:
        return cls()

    @classmethod
    def realistic(cls, scale: float = 1.0, sway_m: float | None = None) -> NoiseConfig:
        return cls(
            depth_sigma_scale=1.0 * scale,
            depth_bias=0.0025 * scale,
            flying_fraction=min(0.5 * scale, 1.0),
            confidence=True,
            pose_jitter_m=0.001 * scale,
            pose_jitter_deg=0.1 * scale,
            pose_drift_m=0.003 * scale,
            pose_drift_deg=0.3 * scale,
            sway_m=0.003 * scale if sway_m is None else sway_m,
            dropout=min(0.02 * scale, 0.5),
        )


@dataclass(frozen=True)
class SweepConfig:
    flexion_deg: float = 0.0
    tilt_deg: float = 0.0
    span_deg: float = 180.0
    radius_m: float = 0.5
    frames: int = 30
    camera_height_m: float = 0.30  # above the floor
    target_height_m: float = 0.28  # along the leg, where the cameras aim
    resolution_scale: float = 1.0  # 0.5 renders 128 x 96 (intrinsics scaled)
    noise: NoiseConfig = field(default_factory=NoiseConfig)
    seed: int = 0
    side_box: bool = True
    chair: bool | None = None  # None: a seat under the thigh from 60 degrees of flexion
    with_leg: bool = True
    with_mask: bool = False


# --- the truth leg ----------------------------------------------------------------------


def _wrap(a: np.ndarray) -> np.ndarray:
    return (a + np.pi) % (2 * np.pi) - np.pi


def _smoothstep(x: np.ndarray) -> np.ndarray:
    t = np.clip(x, 0.0, 1.0)
    return t * t * (3 - 2 * t)


def radius(h: np.ndarray, theta: np.ndarray) -> np.ndarray:
    """Section radius (m) about the section center at leg-local heights h (n,) and
    angles theta (m,): (n, m)."""
    a, b, _, _ = section(h)
    phi = theta[None, :] - ELLIPSE_ANGLE_RAD
    r = 1.0 / np.sqrt((np.cos(phi) / a[:, None]) ** 2 + (np.sin(phi) / b[:, None]) ** 2)
    hh = h[:, None]
    for h0, t0, amp, sh, st in BUMPS:
        r = r + amp * np.exp(-0.5 * ((hh - h0) / sh) ** 2 - 0.5 * (_wrap(theta - t0) / st) ** 2)
    lo, hi = CREST_RANGE
    window = _smoothstep((hh - lo) / CREST_RAMP_M) * _smoothstep((hi - hh) / CREST_RAMP_M)
    crest = np.exp(-0.5 * (_wrap(theta - CREST_ANGLE) / CREST_SIGMA) ** 2)
    return r + CREST_AMPLITUDE_M * window * crest


def rings(h: np.ndarray, points: int) -> np.ndarray:
    """Leg-local section rings (n, points, 3), counterclockwise seen from +y."""
    theta = np.linspace(0.0, 2 * np.pi, points, endpoint=False)
    r = radius(h, theta)
    _, _, cx, cz = section(h)
    x = cx[:, None] + r * np.cos(theta)
    z = cz[:, None] + r * np.sin(theta)
    return np.stack([x, np.broadcast_to(h[:, None], x.shape), z], axis=-1)


def loft(ring_pts: np.ndarray) -> trimesh.Trimesh:
    """Closed mesh through rings (n, p, 3) with a fan cap at each end."""
    n, p, _ = ring_pts.shape
    ids = np.arange(n * p).reshape(n, p)
    a, b, c, d = ids[:-1], np.roll(ids[:-1], -1, 1), ids[1:], np.roll(ids[1:], -1, 1)
    side = np.vstack([np.column_stack([a.ravel(), c.ravel(), b.ravel()]),
                      np.column_stack([b.ravel(), c.ravel(), d.ravel()])])  # fmt: skip
    caps = ring_pts[[0, -1]].mean(axis=1)
    bottom, top = n * p, n * p + 1
    cap_faces = np.vstack(
        [
            np.column_stack([np.full(p, bottom), ids[0], np.roll(ids[0], -1)]),
            np.column_stack([np.full(p, top), np.roll(ids[-1], -1), ids[-1]]),
        ]
    )
    return trimesh.Trimesh(
        np.vstack([ring_pts.reshape(-1, 3), caps]), np.vstack([side, cap_faces]), process=False
    )


def _equivalent_diameter(h: np.ndarray) -> np.ndarray:
    theta = np.linspace(0.0, 2 * np.pi, 720, endpoint=False)
    area = 0.5 * (radius(h, theta) ** 2).mean(axis=1) * 2 * np.pi
    return np.sqrt(4.0 * area / np.pi)


@functools.lru_cache
def true_landmarks() -> tuple[float, float]:
    """Leg-local heights of the true ankle and knee: the equivalent-diameter minima."""
    out = []
    for nominal in (ANKLE_H, KNEE_H):
        h = np.arange(nominal - 0.03, nominal + 0.03, 0.0001)
        out.append(float(h[int(np.argmin(_equivalent_diameter(h)))]))
    return out[0], out[1]


def truth_mesh() -> trimesh.Trimesh:
    h0, h1 = true_landmarks()
    return loft(rings(np.linspace(h0, h1, int(round((h1 - h0) / 0.001)) + 1), 256))


# The leg's front in leg-local and world coordinates (the scene only translates the
# leg, and tilts the shin about x, which keeps +z across the shin).
TRUE_ANTERIOR = (0.0, 0.0, 1.0)


def measure_mesh_m(
    mesh_m: trimesh.Trimesh, anterior: Sequence[float] | None = None
) -> dict[str, float]:
    """extraction/measure.py on a mesh in meters (converted at the one mesh boundary)."""
    mm = trimesh.Trimesh(vertices=meters_to_mm(mesh_m.vertices), faces=mesh_m.faces, process=False)
    return extract_measurements(mm, anterior=anterior).values


@functools.lru_cache
def truth_values(anterior: tuple[float, float, float] | None = None) -> dict[str, float]:
    """Truth in extraction's PCA frame, or in the anatomical frame given the front."""
    return measure_mesh_m(truth_mesh(), anterior)


def _shin_to_local(points: np.ndarray, cfg: SweepConfig) -> np.ndarray:
    """World -> leg-local for the rigid shin above the ankle bend (no sway)."""
    local = points - leg_base()
    if cfg.tilt_deg == 0:
        return local
    lo, hi = ANKLE_BEND_M
    pivot_y = 0.5 * (lo + hi)
    pivot_z = float(section(np.array([pivot_y]))[3][0])
    phi = np.radians(cfg.tilt_deg)
    out = local.copy()
    dy, dz = local[..., 1] - pivot_y, local[..., 2] - pivot_z
    out[..., 1] = pivot_y + dy * np.cos(phi) - dz * np.sin(phi)
    out[..., 2] = pivot_z + dy * np.sin(phi) + dz * np.cos(phi)
    return out


def _fixed_extents(mesh_local: trimesh.Trimesh) -> np.ndarray:
    """Section extents (mm) along leg-local x and z at the true slice heights: (8,)."""
    h0, h1 = true_landmarks()
    out = []
    for fraction in SLICE_FRACTIONS.values():
        h = h0 + fraction * (h1 - h0)
        sec = mesh_local.section(plane_origin=[0.0, h, 0.0], plane_normal=[0.0, 1.0, 0.0])
        if sec is None:
            out.extend([np.nan, np.nan])
            continue
        v = np.asarray(sec.vertices)
        out.extend([np.ptp(v[:, 0]), np.ptp(v[:, 2])])
    return meters_to_mm(np.array(out))


def shape_errors_mm(mesh_world: trimesh.Trimesh, cfg: SweepConfig) -> np.ndarray:
    """Reconstructed minus true section extents in the fixed leg frame (x, z per slice).

    Shape alone: extraction's PCA frame is ill-conditioned on near-round sections and
    turns between two meshes of nearly the same shape, which moves OW and OD in
    opposite directions without any shape error."""
    local = trimesh.Trimesh(
        vertices=_shin_to_local(np.asarray(mesh_world.vertices), cfg),
        faces=mesh_world.faces,
        process=False,
    )
    return _fixed_extents(local) - _fixed_extents(truth_mesh())


# --- the scene --------------------------------------------------------------------------


def _hinge(points: np.ndarray, flexion_deg: float) -> np.ndarray:
    """Leg-local points rotated about the knee hinge: +y turns toward -z (backward)."""
    phi = np.radians(flexion_deg)
    zj = float(section(np.array([JOINT_H]))[3][0])
    out = points.copy()
    dy, dz = points[..., 1] - JOINT_H, points[..., 2] - zj
    out[..., 1] = JOINT_H + dy * np.cos(phi) + dz * np.sin(phi)
    out[..., 2] = zj - dy * np.sin(phi) + dz * np.cos(phi)
    return out


@functools.lru_cache
def leg_local_mesh(flexion_deg: float) -> trimesh.Trimesh:
    """The whole leg in leg-local meters: shin, thigh and the swept joint section."""
    shin = loft(rings(np.arange(0.0, JOINT_H + 1e-9, RING_STEP_M), RING_POINTS))
    hs = np.arange(JOINT_H, JOINT_H + THIGH_LENGTH_M + 1e-9, RING_STEP_M)
    parts = [shin, loft(_hinge(rings(hs, RING_POINTS), flexion_deg))]
    if flexion_deg > 0:
        joint = rings(np.array([JOINT_H]), RING_POINTS)[0]
        steps = int(np.ceil(flexion_deg / SWEEP_STEP_DEG)) + 1
        swept = np.stack([_hinge(joint, f) for f in np.linspace(0.0, flexion_deg, steps)])
        parts.append(loft(swept))
    return trimesh.util.concatenate(parts)


def _ankle_bend(points: np.ndarray, tilt_deg: float) -> np.ndarray:
    """Leg-local points with the shin tilted backward by tilt_deg about the ankle joint;
    the rotation grows smoothly across ANKLE_BEND_M, so the mesh stays closed."""
    if tilt_deg == 0:
        return points
    lo, hi = ANKLE_BEND_M
    pivot_y = 0.5 * (lo + hi)
    pivot_z = float(section(np.array([pivot_y]))[3][0])
    phi = np.radians(tilt_deg) * _smoothstep((points[..., 1] - lo) / (hi - lo))
    out = points.copy()
    dy, dz = points[..., 1] - pivot_y, points[..., 2] - pivot_z
    out[..., 1] = pivot_y + dy * np.cos(phi) + dz * np.sin(phi)
    out[..., 2] = pivot_z - dy * np.sin(phi) + dz * np.cos(phi)
    return out


def to_world(local: np.ndarray, cfg: SweepConfig, sway_rotvec: np.ndarray) -> np.ndarray:
    """Leg-local (knee already hinged) -> world: ankle bend, sway about the foot."""
    rot = Rotation.from_rotvec(sway_rotvec).as_matrix()
    return leg_base() + _ankle_bend(local, cfg.tilt_deg) @ rot.T


def _boxes(cfg: SweepConfig) -> list[np.ndarray]:
    """Axis-aligned obstacle boxes [[lo], [hi]] in world meters."""
    base = leg_base()
    out = []
    if cfg.side_box:
        lo = base + np.array([0.22, 0.0, -0.10])
        out.append(np.array([lo, lo + np.array([0.15, 0.15, 0.15])]))
    chair = cfg.flexion_deg >= 60 if cfg.chair is None else cfg.chair
    if chair and cfg.with_leg:
        zj = float(section(np.array([JOINT_H]))[3][0])
        far = _hinge(np.array([0.0, JOINT_H + THIGH_LENGTH_M, zj]), cfg.flexion_deg)
        far_w = to_world(far, cfg, np.zeros(3))
        top = far_w[1] - 0.062  # the thigh's underside at its far end
        front = to_world(np.array([0.0, JOINT_H, zj]), cfg, np.zeros(3))[2] - 0.09
        seat = np.array([[base[0] - 0.25, top - 0.04, front - 0.40], [base[0] + 0.25, top, front]])
        out.append(seat)
        mid = seat.mean(axis=0)
        out.append(np.array([[mid[0] - 0.04, FLOOR_Y, mid[2] - 0.04],
                             [mid[0] + 0.04, top - 0.04, mid[2] + 0.04]]))  # fmt: skip
    return out


def sweep_cameras(cfg: SweepConfig) -> list[np.ndarray]:
    """True camera_to_world of each frame: a horizontal arc around the leg's front."""
    _, _, cx, cz = section(np.array([cfg.target_height_m]))
    target = to_world(np.array([cx[0], cfg.target_height_m, cz[0]]), cfg, np.zeros(3))
    half = np.radians(cfg.span_deg) / 2
    out = []
    for az in np.linspace(-half, half, cfg.frames):
        pos = target + cfg.radius_m * np.array([np.sin(az), 0.0, np.cos(az)])
        pos[1] = FLOOR_Y + cfg.camera_height_m
        out.append(portrait_camera(pos, target))
    return out


def anchor_world(cfg: SweepConfig) -> np.ndarray:
    """A point on the shin axis at mid-shin, as an AR anchor placed on the leg."""
    _, _, cx, cz = section(np.array([0.28]))
    return to_world(np.array([cx[0], 0.28, cz[0]]), cfg, np.zeros(3))


# --- rendering ----------------------------------------------------------------------------


def _intrinsics(cfg: SweepConfig) -> tuple[tuple[float, float, float, float], int, int]:
    s = cfg.resolution_scale
    fx, fy, cx, cy = DEPTH_INTRINSICS
    w, h = int(round(DEPTH_W * s)), int(round(DEPTH_H * s))
    return (fx * s, fy * s, (cx + 0.5) * s - 0.5, (cy + 0.5) * s - 0.5), h, w


def _camera_rays(intr: tuple[float, float, float, float], h: int, w: int) -> np.ndarray:
    """Camera-space ray per pixel (h, w, 3) with z = -1, so the ray parameter is z-depth."""
    fx, fy, cx, cy = intr
    v, u = np.mgrid[0:h, 0:w].astype(np.float64)
    return np.stack([(u - cx) / fx, -(v - cy) / fy, -np.ones_like(u)], axis=-1)


def _rasterize(
    tri: np.ndarray, intr: tuple[float, float, float, float], h: int, w: int
) -> tuple[np.ndarray, np.ndarray]:
    """Z-buffer of camera-space triangles (T, 3, 3): depth (h, w) (inf = none) and the
    winning triangle's unit normal (h, w, 3)."""
    fx, fy, cx, cy = intr
    depth = np.full(h * w, np.inf)
    normal = np.zeros((h * w, 3))
    d = -tri[..., 2]
    tri = tri[(d > NEAR_M).all(axis=1)]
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
    idx = np.repeat(np.arange(len(tri)), count)
    local = np.arange(count.sum()) - np.repeat(np.cumsum(count) - count, count)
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
    depth[pix[first]] = z[first]
    normal[pix[first]] = tri_n[idx[first]]
    return depth.reshape(h, w), normal.reshape(h, w, 3)


def _analytic(
    c2w: np.ndarray, rays_cam: np.ndarray, boxes: list[np.ndarray]
) -> tuple[np.ndarray, np.ndarray]:
    """Room interior and obstacle boxes: z-depth (h, w) and world normal (h, w, 3)."""
    o = c2w[:3, 3]
    d = rays_cam @ c2w[:3, :3].T
    base = leg_base()
    room = np.array(
        [
            [base[0] - ROOM_HALF_M, FLOOR_Y, base[2] - ROOM_HALF_M],
            [base[0] + ROOM_HALF_M, FLOOR_Y + ROOM_HEIGHT_M, base[2] + ROOM_HALF_M],
        ]
    )
    with np.errstate(divide="ignore", invalid="ignore"):
        exit_t = np.where(d > 0, (room[1] - o) / d, (room[0] - o) / d)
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


def render_truth(
    cfg: SweepConfig, c2w: np.ndarray, sway_rotvec: np.ndarray
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """True z-depth (h, w), |cos incidence| (h, w) and leg mask (h, w) for one camera."""
    intr, h, w = _intrinsics(cfg)
    rays = _camera_rays(intr, h, w)
    depth, normal_w = _analytic(c2w, rays, _boxes(cfg))
    cos_inc = np.abs(np.einsum("hwk,hwk->hw", rays @ c2w[:3, :3].T, normal_w))
    cos_inc /= np.linalg.norm(rays, axis=-1)
    is_leg = np.zeros((h, w), dtype=bool)
    if cfg.with_leg:
        mesh = leg_local_mesh(cfg.flexion_deg)
        world = to_world(mesh.vertices, cfg, sway_rotvec)
        cam = (world - c2w[:3, 3]) @ c2w[:3, :3]
        leg_d, leg_n = _rasterize(cam[mesh.faces], intr, h, w)
        closer = leg_d < depth
        depth = np.where(closer, leg_d, depth)
        leg_cos = np.abs(np.einsum("hwk,hwk->hw", rays, leg_n)) / np.linalg.norm(rays, axis=-1)
        cos_inc = np.where(closer, leg_cos, cos_inc)
        is_leg = closer
    return depth, cos_inc, is_leg


# --- the sensor ---------------------------------------------------------------------------

EDGE_JUMP = 0.05  # relative depth step between neighbours that makes an edge pixel
GRAZING_NOISE = 1.5  # extra noise factor at grazing incidence: 1 + this * (1 - cos)
MEDIUM_BELOW_COS = np.cos(np.radians(65.0))
LOW_BELOW_COS = np.cos(np.radians(80.0))
CORRELATION_PX = 12  # spatial scale of the correlated half of the depth noise


def depth_sigma_m(depth_m: np.ndarray) -> np.ndarray:
    """1 mm at 0.3 m rising linearly to 4 mm at 1 m (at normal incidence)."""
    return 0.001 * np.maximum(1.0 + 3.0 * (depth_m - 0.3) / 0.7, 0.5)


def _neighbour_jump(depth: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Per pixel: the largest relative step to a 4-neighbour, and that neighbour's depth."""
    padded = np.pad(depth, 1, mode="edge")
    neigh = np.stack([padded[:-2, 1:-1], padded[2:, 1:-1], padded[1:-1, :-2], padded[1:-1, 2:]])
    with np.errstate(invalid="ignore"):
        step = np.abs(neigh - depth[None]) / depth[None]
    step = np.where(np.isfinite(step), step, np.inf)
    k = np.argmax(step, axis=0)
    return np.take_along_axis(step, k[None], 0)[0], np.take_along_axis(neigh, k[None], 0)[0]


def sense(
    depth: np.ndarray, cos_inc: np.ndarray, noise: NoiseConfig, rng: np.random.Generator
) -> tuple[np.ndarray, np.ndarray]:
    """True z-depth -> (measured depth float32 with 0 = no data, confidence uint8)."""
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
    if noise.depth_sigma_scale > 0:
        finite = np.isfinite(d)
        sigma = noise.depth_sigma_scale * depth_sigma_m(np.where(finite, d, 1.0))
        sigma *= 1.0 + GRAZING_NOISE * (1.0 - cos_inc)
        coarse = rng.normal(size=(h // CORRELATION_PX + 2, w // CORRELATION_PX + 2))
        corr = ndimage.zoom(coarse, (h / coarse.shape[0], w / coarse.shape[1]), order=1)[:h, :w]
        corr /= max(float(corr.std()), 1e-9)
        white = rng.normal(size=(h, w))
        d = np.where(finite, d + sigma * np.sqrt(0.5) * (white + corr), d)
    d = d * (1.0 + noise.depth_bias)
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
    return d.astype(np.float32), conf.astype(np.uint8)


def _pose_error(
    n: int, noise: NoiseConfig, rng: np.random.Generator
) -> tuple[np.ndarray, np.ndarray]:
    """Per frame (n, 3) translation error and rotation-vector error: drift plus jitter."""

    def unit(size: int) -> np.ndarray:
        v = rng.normal(size=(size, 3))
        return v / np.linalg.norm(v, axis=1, keepdims=True)

    ramp = (np.linspace(-0.5, 0.5, n))[:, None]
    t = ramp * noise.pose_drift_m * unit(1) + noise.pose_jitter_m * unit(n) * rng.random((n, 1))
    r = ramp * np.radians(noise.pose_drift_deg) * unit(1)
    r = r + np.radians(noise.pose_jitter_deg) * unit(n) * rng.random((n, 1))
    return t, r


def _sway(n: int, noise: NoiseConfig, rng: np.random.Generator) -> np.ndarray:
    """Per frame rotation vector of the leg about the foot: a smooth wobble whose peak
    moves the knee by noise.sway_m."""
    if noise.sway_m <= 0:
        return np.zeros((n, 3))
    t = np.linspace(0.0, 1.0, n)
    phase = rng.uniform(0, 2 * np.pi, 2)
    cycles = rng.uniform(0.7, 1.5)
    ax = np.sin(2 * np.pi * cycles * t + phase[0])
    az = np.sin(2 * np.pi * cycles * t + phase[1])
    scale = noise.sway_m / KNEE_H / max(float(np.hypot(ax, az).max()), 1e-9)
    return np.column_stack([ax * scale, np.zeros(n), az * scale])


@functools.lru_cache(maxsize=64)
def render_sweep(cfg: SweepConfig) -> tuple[DepthFrame, ...]:
    """The sweep as ARKit would record it. Cached: rendering dominates test time."""
    rng = np.random.default_rng(cfg.seed)
    cams = sweep_cameras(cfg)
    n = len(cams)
    t_err, r_err = _pose_error(n, cfg.noise, rng)
    sway = _sway(n, cfg.noise, rng)
    intr, _, _ = _intrinsics(cfg)
    frames = []
    for i, c2w in enumerate(cams):
        depth, cos_inc, is_leg = render_truth(cfg, c2w, sway[i])
        measured, conf = sense(depth, cos_inc, cfg.noise, rng)
        recorded = c2w.copy()
        recorded[:3, :3] = Rotation.from_rotvec(r_err[i]).as_matrix() @ c2w[:3, :3]
        recorded[:3, 3] = c2w[:3, 3] + t_err[i]
        frames.append(
            DepthFrame(
                depth_m=measured,
                confidence=conf,
                intrinsics=intr,
                camera_to_world=recorded,
                mask=is_leg if cfg.with_mask else None,
            )
        )
    return tuple(frames)
