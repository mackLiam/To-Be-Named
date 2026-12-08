"""Generate a deterministic corpus of phone uploads with known truth.

Each case directory holds exactly what the phone uploads under the scan prefix
(capture.json v3 per docs/SCAN-V3-PLAN.md 5.5, masks/<id>.png and, for LiDAR cases,
depth/<id>.png and depth_conf/<id>.png; never photos) plus truth.json, which is
bench-only and never uploaded. Sampling is seeded per case from (suite seed, case
id), so a case is identical whichever suite or worker count produced it.

Sampling is deliberately not flattering: legs from a child to a large adult with
round, deep and wide sections; standing and seated poses; lopsided, narrow and
helper sweeps; LiDAR noise, segmentation error, ARKit pose drift and, on phones
without LiDAR, a visual-inertial scale error of up to 2 percent.
"""

from __future__ import annotations

import json
import math
import os
import zlib
from collections.abc import Callable
from concurrent.futures import ProcessPoolExecutor
from dataclasses import asdict, dataclass, field, replace
from multiprocessing import get_context
from pathlib import Path
from typing import Any

import numpy as np
from scipy.spatial.transform import Rotation

from forms_pipeline.bench import BenchError
from forms_pipeline.bench.leg import (
    REFERENCE_LEG_LENGTH_M,
    THIGH_LENGTH_M,
    Leg,
    LegParams,
    leg_truth,
)
from forms_pipeline.bench.pngenc import encode_gray
from forms_pipeline.bench.scene import (
    SENSOR_H,
    SENSOR_W,
    DepthNoise,
    MaskNoise,
    Pose,
    PosedLeg,
    PoseNoise,
    block_majority,
    corrupt_mask,
    look_at_portrait,
    pose_errors,
    project,
    render,
    scaled_intrinsics,
    sense_depth,
    sway_rotvecs,
)
from forms_pipeline.bench.score import CAPTURE_TYPES, TRUTH_FORMAT
from forms_pipeline.contract import validate_measurements
from forms_pipeline.reconstruct.bundle import MAX_SWEEP_V3_IMAGES, MIN_SWEEP_V3_IMAGES
from forms_pipeline.reconstruct.segment import meters_to_mm

GENERATOR_VERSION = "1"
CORPUS_FORMAT = "forms.scan-bench-corpus"
CORPUS_FILE = "corpus.json"
TRUTH_FILE = "truth.json"
CAPTURE_FILE = "capture.json"

FAMILIES = (
    "clean",
    "realistic",
    "narrow_sweep",
    "lopsided_sweep",
    "helper",
    "bent_knee",
    "sway",
    "child",
    "large",
    "mask_dilated",
    "mask_eroded",
    "scale_error",
    "sparse_limited",
    "close_framing",
)
# Cases per (capture type, family). Smoke is tiny (half-size masks, few keyframes).
SUITES: dict[str, dict[str, int]] = {
    "smoke": {"clean": 1, "realistic": 1},
    "standard": {"clean": 1, "realistic": 3, **{f: 3 for f in FAMILIES[2:]}},
    "full": {"clean": 4, "realistic": 30, **{f: 12 for f in FAMILIES[2:]}},
}
TINY_SUITES = frozenset({"smoke"})

MASK_SIZE = (1024, 768)  # contract cap: 1024 px on the long side
DEPTH_SIZE = (256, 192)  # ARKit sceneDepth
TINY_MASK_SIZE = (512, 384)
TINY_DEPTH_SIZE = DEPTH_SIZE  # depth stays real size: quarter-size maps bias the depth fit
TINY_MAX_FRAMES = 13
# The phone keeps a keyframe at least this far in azimuth from every other
# (SCAN-V3-PLAN.md 5.2), which caps the keyframes a narrow arc can hold.
MIN_KEYFRAME_SPACING_DEG = 6.0
# The phone's framing check keeps the foot and the knee with a little thigh inside
# this share of the half field of view; close_framing cases break it on purpose.
FRAME_FILL = 0.9
ABOVE_KNEE_IN_FRAME_M = 0.08  # reference-size thigh above the knee to keep in frame
SWEEP_SPEED_DEG_S = 20.0
# Shorts hem above the knee landmark (reference-size m): the capture asks for shorts
# above the knee, so from about the top of the kneecap upward.
SHORTS_HEM_M = (0.06, 0.18)
# Captures whose keyframes carry Vision body-pose joints: close-up frames rarely show
# a body (0 of 223 in docs/VIDEO-HARNESS.md), so most captures have none.
JOINTS_RATE = 0.25
LIDAR_DEVICE = "iPhone16,1"
STANDARD_DEVICE = "iPhone17,3"
DEVICE_OS = "26.1"


@dataclass(frozen=True)
class Sweep:
    span_deg: float = 180.0
    center_deg: float = 0.0  # arc center from the leg's front, toward leg-local +x
    frames: int = 30
    radius_m: float = 0.5  # horizontal, camera to the shin axis
    radius_taper: float = 0.0  # share the radius shrinks at the arc ends
    radius_jitter: float = 0.0  # per frame, relative
    height_offset_m: float = 0.0  # camera above the aimed-at point
    height_wobble_m: float = 0.0
    aim_jitter_m: float = 0.0
    aim_fraction: float = 0.5  # aimed-at height, share of sole to knee plus margin
    roll_deg: float = 0.0
    roll_jitter_deg: float = 0.0
    spacing_irregularity: float = 0.0  # 0 evenly spaced keyframes, 1 very uneven
    mode: str = "solo"


@dataclass(frozen=True)
class CaseSpec:
    case_id: str
    capture_type: str
    family: str
    seed: int
    leg: LegParams = field(default_factory=LegParams)
    pose: Pose = field(default_factory=Pose)
    sweep: Sweep = field(default_factory=Sweep)
    mask_noise: MaskNoise = field(default_factory=MaskNoise)
    depth_noise: DepthNoise = field(default_factory=DepthNoise)
    pose_noise: PoseNoise = field(default_factory=PoseNoise)
    sway_m: float = 0.0
    limited_fraction: float = 0.0
    scale_error: float = 0.0  # recorded world = true world * (1 + scale_error)
    floor_sigma_m: float = 0.0
    floor_missing: bool = False
    anchor_sigma_m: float = 0.0
    joints: bool = False
    joint_sigma_px: float = 0.0
    fx_full: float = 1450.0
    mask_size: tuple[int, int] = MASK_SIZE
    depth_size: tuple[int, int] = DEPTH_SIZE
    world_yaw_deg: float = 0.0
    world_offset_m: tuple[float, float, float] = (0.0, -1.1, 0.0)
    finished_early: bool = False

    def to_dict(self) -> dict[str, Any]:
        return json.loads(json.dumps(asdict(self)))


# --- sampling -------------------------------------------------------------------------


def case_seed(suite_seed: int, case_id: str) -> int:
    state = np.random.SeedSequence([suite_seed, zlib.crc32(case_id.encode())]).generate_state(2)
    return int(state[0]) << 32 | int(state[1])


def sample_leg(rng: np.random.Generator, family: str) -> LegParams:
    if family == "child":
        length = rng.uniform(0.24, 0.30)
    elif family == "large":
        length = rng.uniform(0.42, 0.46)
    else:
        length = rng.uniform(0.30, 0.44)
    s = length / REFERENCE_LEG_LENGTH_M
    girth = s**0.6 * rng.normal(1.0, 0.06)
    if family == "large":
        girth *= rng.uniform(1.05, 1.2)
    ankle = 0.201 * girth * rng.uniform(0.92, 1.08)
    calf = ankle * rng.uniform(1.45, 1.85)
    calf_ratio = rng.uniform(0.85, 1.2)
    return LegParams(
        leg_length_m=length,
        ankle_h_m=0.09 * s * rng.uniform(0.9, 1.1),
        ankle_girth_m=ankle,
        calf_girth_m=calf,
        knee_girth_m=calf * rng.uniform(0.80, 0.92),
        distal_thigh_girth_m=calf * rng.uniform(1.0, 1.15),
        thigh_girth_m=calf * rng.uniform(1.2, 1.5),
        calf_fraction=rng.uniform(0.45, 0.72),
        ankle_depth_ratio=float(np.clip(calf_ratio + rng.normal(0.0, 0.06), 0.85, 1.25)),
        calf_depth_ratio=calf_ratio,
        knee_depth_ratio=float(np.clip(rng.normal(1.05, 0.05), 0.9, 1.2)),
        section_angle_deg=rng.uniform(-15.0, 25.0),
        center_offset_m=(rng.normal(0.0, 0.008), rng.normal(0.0, 0.008)),
        crest_m=rng.uniform(0.0015, 0.0045),
        malleolus_m=rng.uniform(0.005, 0.009),
        kneecap_m=rng.uniform(0.005, 0.009),
        foot_scale=rng.uniform(0.9, 1.1),
    )


def fit_radius_m(leg: LegParams, aim_fraction: float, fx_full: float) -> float:
    """Smallest camera distance that keeps sole to knee plus a little thigh in frame
    (the leg runs along the image's long side)."""
    top = leg.knee_h_m + ABOVE_KNEE_IN_FRAME_M * leg.size
    aim = aim_fraction * top
    half_fov = math.atan((SENSOR_W / 2) / fx_full)
    return max(aim, top - aim) / math.tan(FRAME_FILL * half_fov)


def _max_frames(span_deg: float) -> int:
    return int(min(MAX_SWEEP_V3_IMAGES, span_deg // MIN_KEYFRAME_SPACING_DEG + 1))


def _clean(case_id: str, capture_type: str, rng: np.random.Generator, tiny: bool) -> CaseSpec:
    leg = sample_leg(rng, "clean")
    fx = 1450.0
    sweep = Sweep(
        span_deg=180.0, frames=12 if tiny else 30, radius_m=max(0.5, fit_radius_m(leg, 0.5, fx))
    )
    return CaseSpec(
        case_id=case_id,
        capture_type=capture_type,
        family="clean",
        seed=0,
        leg=leg,
        pose=Pose(shorts_hem_m=0.12),
        sweep=sweep,
        fx_full=fx,
        world_yaw_deg=rng.uniform(0.0, 360.0),
    )


def _realistic(
    case_id: str, capture_type: str, family: str, rng: np.random.Generator, tiny: bool
) -> CaseSpec:
    lidar = capture_type == "lidar"
    leg = sample_leg(rng, family)
    fx = rng.uniform(1400.0, 1600.0)
    if rng.random() < 0.6:
        pose = Pose(0.0, 0.0, rng.uniform(*SHORTS_HEM_M), rng.uniform(0.01, 0.025),
                    False, bool(rng.random() < 0.5))  # fmt: skip
    else:
        pose = Pose(rng.uniform(20.0, 45.0), rng.uniform(0.0, 15.0), rng.uniform(*SHORTS_HEM_M),
                    rng.uniform(0.01, 0.025), True, bool(rng.random() < 0.5))  # fmt: skip
    span = rng.uniform(150.0, 220.0)
    aim = rng.uniform(0.4, 0.6)
    frames = int(min(rng.integers(18, 34), _max_frames(span)))
    sweep = Sweep(
        span_deg=span,
        center_deg=rng.normal(0.0, 12.0),
        frames=int(rng.integers(10, 14)) if tiny else frames,
        radius_m=max(rng.uniform(0.40, 0.65), fit_radius_m(leg, aim, fx)),
        radius_taper=rng.uniform(0.0, 0.15),
        radius_jitter=0.02,
        height_offset_m=rng.normal(0.0, 0.05),
        height_wobble_m=0.015,
        aim_jitter_m=0.015,
        aim_fraction=aim,
        roll_deg=rng.normal(0.0, 6.0),
        roll_jitter_deg=2.0,
        spacing_irregularity=rng.uniform(0.2, 0.8),
    )
    k = rng.uniform(0.7, 1.3)
    depth_noise = DepthNoise(
        sigma_scale=k,
        bias=0.0025 * k * float(rng.choice([-1.0, 1.0])),
        flying_fraction=min(0.5 * k, 1.0),
        confidence=True,
        dropout=min(0.02 * k, 0.5),
    )
    p = rng.uniform(0.5, 1.5) * (1.0 if lidar else 1.5)
    pose_noise = PoseNoise(
        jitter_m=0.001 * p, jitter_deg=0.1 * p, drift_m=0.003 * p, drift_deg=0.3 * p
    )
    mask_noise = MaskNoise(
        dilation_px=rng.uniform(-1.5, 2.0),
        jitter_px=rng.uniform(0.5, 2.0),
        blob_rate=rng.uniform(0.0, 0.4),
        hole_rate=rng.uniform(0.0, 0.2),
        foot_cut_rate=rng.uniform(0.0, 0.08),
        hem_cut=bool(rng.random() < 0.15),
    )
    scale_error = float(np.clip(rng.normal(0.0, 0.0015 if lidar else 0.006), -0.02, 0.02))
    return CaseSpec(
        case_id=case_id,
        capture_type=capture_type,
        family=family,
        seed=0,
        leg=leg,
        pose=pose,
        sweep=sweep,
        mask_noise=mask_noise,
        depth_noise=depth_noise,
        pose_noise=pose_noise,
        sway_m=rng.uniform(0.0, 0.004),
        limited_fraction=rng.uniform(0.0, 0.08),
        scale_error=scale_error,
        floor_sigma_m=0.003,
        floor_missing=bool(rng.random() < 0.1),
        anchor_sigma_m=0.01,
        joints=bool(rng.random() < JOINTS_RATE),
        joint_sigma_px=rng.uniform(4.0, 12.0),
        fx_full=fx,
        world_yaw_deg=rng.uniform(0.0, 360.0),
        world_offset_m=(rng.normal(0.0, 0.5), rng.uniform(-1.4, -0.9), rng.normal(0.0, 0.5)),
    )


def _with_sweep(spec: CaseSpec, **changes: Any) -> CaseSpec:
    sweep = replace(spec.sweep, **changes)
    frames = min(sweep.frames, _max_frames(sweep.span_deg))
    return replace(spec, sweep=replace(sweep, frames=frames))


def _narrow(spec: CaseSpec, rng: np.random.Generator) -> CaseSpec:
    return _with_sweep(spec, span_deg=rng.uniform(120.0, 145.0))


def _lopsided(spec: CaseSpec, rng: np.random.Generator) -> CaseSpec:
    side = float(rng.choice([-1.0, 1.0]))
    return _with_sweep(
        spec, span_deg=rng.uniform(150.0, 200.0), center_deg=side * rng.uniform(25.0, 55.0)
    )


def _helper(spec: CaseSpec, rng: np.random.Generator) -> CaseSpec:
    span = rng.uniform(200.0, 270.0)
    frames = int(rng.integers(24, 37))
    spec = replace(spec, pose=replace(spec.pose, flexion_deg=0.0, tilt_deg=0.0, chair=False))
    return _with_sweep(
        spec,
        mode="helper",
        span_deg=span,
        frames=frames,
        radius_m=max(rng.uniform(0.5, 0.7), spec.sweep.radius_m),
        height_offset_m=rng.uniform(0.15, 0.35),
    )


def _bent(spec: CaseSpec, rng: np.random.Generator) -> CaseSpec:
    pose = replace(spec.pose, flexion_deg=rng.uniform(30.0, 90.0),
                   tilt_deg=rng.uniform(0.0, 25.0), chair=True)  # fmt: skip
    return replace(spec, pose=pose)


def _sway(spec: CaseSpec, rng: np.random.Generator) -> CaseSpec:
    return replace(spec, sway_m=rng.uniform(0.006, 0.010))


def _dilated(spec: CaseSpec, rng: np.random.Generator) -> CaseSpec:
    return replace(spec, mask_noise=replace(spec.mask_noise, dilation_px=rng.uniform(2.0, 4.0)))


def _eroded(spec: CaseSpec, rng: np.random.Generator) -> CaseSpec:
    return replace(spec, mask_noise=replace(spec.mask_noise, dilation_px=-rng.uniform(2.0, 4.0)))


def _scale(spec: CaseSpec, rng: np.random.Generator) -> CaseSpec:
    lo, hi = (0.003, 0.008) if spec.capture_type == "lidar" else (0.015, 0.02)
    return replace(spec, scale_error=float(rng.choice([-1.0, 1.0])) * rng.uniform(lo, hi))


def _sparse(spec: CaseSpec, rng: np.random.Generator) -> CaseSpec:
    spec = replace(spec, limited_fraction=rng.uniform(0.1, 0.25), finished_early=True)
    return _with_sweep(spec, frames=int(rng.integers(10, 15)))


def _close(spec: CaseSpec, rng: np.random.Generator) -> CaseSpec:
    fit = fit_radius_m(spec.leg, spec.sweep.aim_fraction, spec.fx_full)
    return _with_sweep(spec, radius_m=fit * rng.uniform(0.65, 0.85))


_OVERRIDES: dict[str, Callable[[CaseSpec, np.random.Generator], CaseSpec]] = {
    "narrow_sweep": _narrow,
    "lopsided_sweep": _lopsided,
    "helper": _helper,
    "bent_knee": _bent,
    "sway": _sway,
    "mask_dilated": _dilated,
    "mask_eroded": _eroded,
    "scale_error": _scale,
    "sparse_limited": _sparse,
    "close_framing": _close,
}


def sample_case(
    case_id: str, capture_type: str, family: str, seed: int, tiny: bool = False
) -> CaseSpec:
    """The case's full parameter set, a pure function of its arguments."""
    if capture_type not in CAPTURE_TYPES or family not in FAMILIES:
        raise BenchError(f"unknown capture type or family: {capture_type}/{family}")
    rng = np.random.default_rng(seed)
    for _ in range(50):
        if family == "clean":
            spec = _clean(case_id, capture_type, rng, tiny)
        else:
            spec = _realistic(case_id, capture_type, family, rng, tiny)
            if family in _OVERRIDES:
                spec = _OVERRIDES[family](spec, rng)
        try:
            Leg(spec.leg).landmarks  # noqa: B018 - resample a leg without clear landmarks
        except ValueError:
            continue
        sizes = (TINY_MASK_SIZE, TINY_DEPTH_SIZE) if tiny else (MASK_SIZE, DEPTH_SIZE)
        spec = replace(spec, seed=seed, mask_size=sizes[0], depth_size=sizes[1])
        frames = min(spec.sweep.frames, TINY_MAX_FRAMES) if tiny else spec.sweep.frames
        frames = int(np.clip(frames, MIN_SWEEP_V3_IMAGES, MAX_SWEEP_V3_IMAGES))
        return replace(spec, sweep=replace(spec.sweep, frames=frames))
    raise BenchError(f"{case_id}: no leg with clear landmarks in 50 samples")  # pragma: no cover


def suite_cases(suite: str, seed: int) -> list[CaseSpec]:
    if suite not in SUITES:
        raise BenchError(f"unknown suite {suite!r}; choose from {sorted(SUITES)}")
    tiny = suite in TINY_SUITES
    out = []
    for capture_type in CAPTURE_TYPES:
        for family, count in SUITES[suite].items():
            for k in range(count):
                case_id = f"{capture_type}-{family}-{k:02d}"
                out.append(
                    sample_case(case_id, capture_type, family, case_seed(seed, case_id), tiny)
                )
    return out


# --- building a case ---------------------------------------------------------------------


def _azimuths_deg(sweep: Sweep, rng: np.random.Generator) -> np.ndarray:
    n = sweep.frames
    gap = min(MIN_KEYFRAME_SPACING_DEG, sweep.span_deg / (n - 1))
    slack = sweep.span_deg - gap * (n - 1)
    if sweep.spacing_irregularity > 0:
        weights = rng.dirichlet(np.full(n - 1, 1.0 / max(sweep.spacing_irregularity, 1e-3)))
    else:
        weights = np.full(n - 1, 1.0 / (n - 1))
    steps = gap + slack * weights
    az = np.concatenate([[0.0], np.cumsum(steps)]) - sweep.span_deg / 2 + sweep.center_deg
    return az


def _column_major(m: np.ndarray) -> list[float]:
    return [float(v) for v in m.T.ravel()]


def _world_transform(spec: CaseSpec) -> np.ndarray:
    yaw = math.radians(spec.world_yaw_deg)
    c, s = math.cos(yaw), math.sin(yaw)
    w = np.eye(4)
    w[:3, :3] = [[c, 0.0, s], [0.0, 1.0, 0.0], [-s, 0.0, c]]
    w[:3, 3] = spec.world_offset_m
    return w


def _joint(uv: np.ndarray, depth: float, size: tuple[int, int], sigma: float,
           bias: np.ndarray, rng: np.random.Generator) -> list[float] | None:  # fmt: skip
    if rng.random() < 0.3 or not depth > 0:
        return None
    u, v = uv + bias + rng.normal(0.0, sigma, 2)
    if not (0.0 <= u < size[0] and 0.0 <= v < size[1]):
        return None
    return [float(u), float(v), float(rng.uniform(0.2, 0.95))]


@dataclass
class BuiltCase:
    capture: dict[str, Any]
    files: dict[str, bytes]  # relative path -> bytes
    truth: dict[str, Any]


def build_case(spec: CaseSpec) -> BuiltCase:
    """Render one case: the upload's files and its truth. Pure (no IO)."""
    rng = np.random.default_rng(np.random.SeedSequence([spec.seed, 1]))
    leg = Leg(spec.leg)
    truth = leg_truth(leg)
    posed = PosedLeg(leg, spec.pose)
    mesh = posed.mesh()
    lidar = spec.capture_type == "lidar"
    mw, mh = spec.mask_size
    dw, dh = spec.depth_size
    full = (spec.fx_full, spec.fx_full, (SENSOR_W - 1) / 2 + rng.normal(0.0, 3.0),
            (SENSOR_H - 1) / 2 + rng.normal(0.0, 3.0))  # fmt: skip
    mask_intr = scaled_intrinsics(full, mw, mh)
    depth_intr = scaled_intrinsics(full, dw, dh)
    px_scale = mw / MASK_SIZE[0]

    sweep = spec.sweep
    size = spec.leg.size
    top = spec.leg.knee_h_m + ABOVE_KNEE_IN_FRAME_M * size
    aim_h = float(np.clip(sweep.aim_fraction * top, posed.bend[1] + 0.01, spec.leg.knee_h_m))
    target = posed.axis_point(aim_h)
    n = sweep.frames
    az = np.radians(_azimuths_deg(sweep, rng))
    t_norm = np.linspace(-1.0, 1.0, n)
    cams = []
    for i in range(n):
        r = sweep.radius_m * (1 - sweep.radius_taper * t_norm[i] ** 2)
        r *= 1 + rng.normal(0.0, sweep.radius_jitter) if sweep.radius_jitter else 1.0
        aim = target + rng.normal(0.0, sweep.aim_jitter_m, 3) if sweep.aim_jitter_m else target
        pos = target + r * np.array([math.sin(az[i]), 0.0, math.cos(az[i])])
        pos[1] = (
            target[1]
            + sweep.height_offset_m
            + (rng.normal(0.0, sweep.height_wobble_m) if sweep.height_wobble_m else 0.0)
        )
        roll = sweep.roll_deg + (rng.normal(0.0, sweep.roll_jitter_deg) if sweep.roll_jitter_deg
                                 else 0.0)  # fmt: skip
        cams.append(look_at_portrait(pos, aim, math.radians(roll)))

    limited = rng.random(n) < spec.limited_fraction
    if limited.all():
        limited[n // 2] = False
    t_err, r_err = pose_errors(n, spec.pose_noise, limited, rng)
    sway = sway_rotvecs(n, spec.sway_m, spec.leg.knee_h_m, rng)
    boxes = posed.boxes()
    joint_bias = rng.normal(0.0, 5.0 * px_scale, 2) if spec.joints else np.zeros(2)
    hem_along = posed.hem_h - posed.joint_h

    world = _world_transform(spec)
    scale = 1.0 + spec.scale_error
    files: dict[str, bytes] = {}
    images = []
    timestamp = 10.0
    for i, c2w in enumerate(cams):
        rot = Rotation.from_rotvec(sway[i]).as_matrix()
        verts = posed.to_scene(mesh.vertices, sway[i])
        _, _, visible = render(verts, mesh.faces, boxes, c2w, mask_intr, mh, mw, room=False)

        def pix(point: np.ndarray, _c2w: np.ndarray = c2w, _rot: np.ndarray = rot):
            uv, d = project(_c2w, mask_intr, (_rot @ point)[None])
            return uv[0], float(d[0])

        foot_cut = hem_cut = None
        if rng.random() < spec.mask_noise.foot_cut_rate:
            cut_uv, cut_d = pix(posed.axis_point(spec.leg.ankle_h_m * rng.uniform(0.5, 1.2)))
            sole_uv, sole_d = pix(posed.axis_point(0.0))
            if cut_d > 0 and sole_d > 0:
                foot_cut = (cut_uv, sole_uv)
        if spec.mask_noise.hem_cut:
            hem_uv, hem_d = pix(posed.thigh_point(max(hem_along, 0.0)))
            far_uv, far_d = pix(posed.thigh_point(THIGH_LENGTH_M))
            if hem_d > 0 and far_d > 0:
                hem_cut = (hem_uv, far_uv)
        mask = corrupt_mask(visible, spec.mask_noise, rng, foot_cut, hem_cut)
        image_id = f"{i:03d}"
        png = f"{image_id}.png"
        files[f"masks/{png}"] = encode_gray(mask)

        if lidar:
            depth, cos_inc, _ = render(verts, mesh.faces, boxes, c2w, depth_intr, dh, dw, True)
            measured, conf = sense_depth(depth, cos_inc, spec.depth_noise, rng)
            on_leg = block_majority(mask >= 128, (dh, dw))
            measured = np.where(on_leg, measured, 0.0)
            depth_mm = np.clip(np.rint(meters_to_mm(measured)), 0, 65535).astype(np.uint16)
            conf = np.where(depth_mm > 0, conf, 0).astype(np.uint8)
            files[f"depth/{png}"] = encode_gray(depth_mm)
            files[f"depth_conf/{png}"] = encode_gray(conf)

        joints = None
        if spec.joints:
            sigma = spec.joint_sigma_px * px_scale
            knee_uv, knee_d = pix(posed.thigh_point(0.0))
            ankle_uv, ankle_d = pix(posed.axis_point(posed.pivot_y))
            joints = {
                "knee": _joint(knee_uv, knee_d, (mw, mh), sigma, joint_bias, rng),
                "ankle": _joint(ankle_uv, ankle_d, (mw, mh), sigma, joint_bias, rng),
            }

        recorded = c2w.copy()
        recorded[:3, :3] = Rotation.from_rotvec(r_err[i]).as_matrix() @ c2w[:3, :3]
        recorded[:3, 3] = c2w[:3, 3] + t_err[i]
        recorded = world @ recorded
        recorded[:3, 3] *= scale
        if i:
            timestamp += abs(math.degrees(az[i] - az[i - 1])) / SWEEP_SPEED_DEG_S
        images.append(
            {
                "id": image_id,
                "photo": None,
                "mask": png,
                "depth": png if lidar else None,
                "depth_confidence": png if lidar else None,
                "timestamp": round(timestamp, 4),
                "camera_to_world": _column_major(recorded),
                "intrinsics": [float(x) for x in mask_intr],
                "width": mw,
                "height": mh,
                "tracking": "limited" if limited[i] else "normal",
                "sharpness": round(float(rng.uniform(60.0, 260.0)), 2),
                "azimuth_rad": round(float(az[i]), 5),
                "joints": joints,
            }
        )

    floor_y = None
    if not spec.floor_missing:
        floor_y = (spec.world_offset_m[1] + rng.normal(0.0, spec.floor_sigma_m)) * scale
    mid = posed.axis_point(spec.leg.ankle_h_m + 0.5 * spec.leg.leg_length_m)
    anchor = world[:3, :3] @ (mid + rng.normal(0.0, spec.anchor_sigma_m, 3)) + world[:3, 3]
    anterior = world[:3, :3] @ posed.anterior()
    capture = {
        "format": "forms.photo-capture",
        "version": 3,
        "method": "sweep",
        "device": {
            "model": LIDAR_DEVICE if lidar else STANDARD_DEVICE,
            "os": DEVICE_OS,
            "lidar": lidar,
        },
        "floor_y": floor_y,
        "capture": {
            "mode": sweep.mode,
            "anchor_world": [float(x) for x in anchor * scale],
            "front_azimuth_rad": float(math.atan2(anterior[0], anterior[2])),
            "coverage": float(min(sweep.span_deg / 270.0, 1.0)),
            "finished_early": spec.finished_early,
        },
        "images": images,
    }
    h0, h1 = truth.landmarks_m
    truth_doc = {
        "format": TRUTH_FORMAT,
        "version": 1,
        "source": "synthetic",
        "case_id": spec.case_id,
        "capture_type": spec.capture_type,
        "family": spec.family,
        "measurements_mm": truth.measurements_mm,
        "circumferences_mm": truth.circumferences_mm,
        "anterior_world": [float(x) for x in anterior],
        "truth_gate_violations": validate_measurements(truth.measurements_mm),
        "params": {
            **spec.to_dict(),
            "generator_version": GENERATOR_VERSION,
            "landmarks_leg_local_m": [h0, h1],
            "landmark_leg_length_mm": float(meters_to_mm(h1 - h0)),
        },
    }
    return BuiltCase(capture=capture, files=files, truth=truth_doc)


# --- writing ----------------------------------------------------------------------------


def write_case(built: BuiltCase, case_dir: Path) -> None:
    for sub in ("masks", "depth", "depth_conf"):
        (case_dir / sub).mkdir(parents=True, exist_ok=True)
    for rel, data in built.files.items():
        (case_dir / rel).write_bytes(data)
    (case_dir / CAPTURE_FILE).write_text(json.dumps(built.capture, indent=1) + "\n")
    (case_dir / TRUTH_FILE).write_text(json.dumps(built.truth, indent=1) + "\n")


def generate_one(spec: CaseSpec, out: Path) -> str:
    """Build and write one case (a worker task: module-level so it pickles)."""
    write_case(build_case(spec), out / spec.case_id)
    return spec.case_id


def corpus_manifest(suite: str, seed: int, specs: list[CaseSpec]) -> dict[str, Any]:
    return {
        "format": CORPUS_FORMAT,
        "version": 1,
        "suite": suite,
        "seed": seed,
        "generator_version": GENERATOR_VERSION,
        "cases": [s.case_id for s in specs],
    }


def generate_corpus(out: Path, suite: str, seed: int, jobs: int = 1) -> list[str]:
    """Write every case of the suite under out, then corpus.json. Existing case files are
    overwritten in place; the case set and its content depend only on (suite, seed)."""
    specs = suite_cases(suite, seed)
    out.mkdir(parents=True, exist_ok=True)
    if jobs == 1:
        done = [generate_one(spec, out) for spec in specs]
    else:
        for var in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "VECLIB_MAXIMUM_THREADS"):
            os.environ.setdefault(var, "1")
        with ProcessPoolExecutor(
            max_workers=min(jobs, len(specs)), mp_context=get_context("spawn")
        ) as pool:
            done = list(pool.map(generate_one, specs, [out] * len(specs)))
    manifest = corpus_manifest(suite, seed, specs)
    (out / CORPUS_FILE).write_text(json.dumps(manifest, indent=1) + "\n")
    return done


def corpus_is_current(out: Path, suite: str, seed: int) -> bool:
    """Whether out holds a complete corpus of this suite, seed and generator version."""
    try:
        meta = json.loads((out / CORPUS_FILE).read_bytes())
    except (OSError, ValueError):
        return False
    if not isinstance(meta, dict) or (meta.get("suite"), meta.get("seed")) != (suite, seed):
        return False
    cases = meta.get("cases")
    return (
        meta.get("generator_version") == GENERATOR_VERSION
        and isinstance(cases, list)
        and all(isinstance(c, str) and (out / c / TRUTH_FILE).is_file() for c in cases)
    )
