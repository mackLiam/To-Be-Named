"""LiDAR depth reconstruction (reconstruct/depth.py) on simulated ARKit sweeps.

Sweeps come from tests/lidar_synth.py at the iPhone's 256 x 192 depth resolution: a
truth leg with malleoli, tibial crest and kneecap in a room with a box beside it (a
chair under a seated thigh), and a sensor model with distance-dependent noise, bias,
flying pixels, confidence, dropout, pose drift and jitter and subject sway. Truth is
extraction/measure.py on the true leg cropped at its true ankle and knee planes.

Achieved on 2026-12-08 over seeds 0-3 (scripts/depth_accuracy.py has the full table):
clean within 0.6 mm (Leg_Length) and 0.5 mm (OW/OD); realistic noise within 3.6 mm and
2.1 mm; a bent knee (30 to 90 degrees) within 2.3 mm and 2.3 mm. Those OW/OD figures
are in extraction's PCA frame (depth_accuracy.py --no-hint); measured with the sweep's
anterior_world against the anatomical truth, realistic OW/OD are within 2.4 mm.
"""

from __future__ import annotations

import functools
import json
from dataclasses import replace

import numpy as np
import pytest
import trimesh
from lidar_synth import (
    TRUE_ANTERIOR,
    NoiseConfig,
    SweepConfig,
    anchor_world,
    measure_mesh_m,
    render_sweep,
    truth_values,
)
from scipy import ndimage
from test_silhouette import FLOOR_Y

from forms_pipeline.extraction.measure import SLICE_FRACTIONS
from forms_pipeline.reconstruct import ReconstructionQualityError, depth
from forms_pipeline.reconstruct.anterior import FOOT_CONE_DEG, SOURCE_FOOT_CONE_EDGE
from forms_pipeline.reconstruct.depth import (
    DEPTH_VERSION,
    KNEE_FRONT_EDGE,
    KNEE_WIDTH_DIP,
    DepthFrame,
    ankle_window_cut,
    choose_knee,
    depth_scale_error,
    detect_floor,
    fit_contour,
    fit_ellipse,
    frame_points,
    front_edge_knees,
    fuse,
    reconstruct_depth,
    vertex_offset,
)
from forms_pipeline.reconstruct.segment import BIN_M

CLEAN_LEG_MM = 3.0
CLEAN_OW_OD_MM = 1.5
# Required realistic bounds are 10 mm and 4 mm; achieved 3.6 and 2.1 over seeds 0-3.
REALISTIC_LEG_MM = 6.0
REALISTIC_OW_OD_MM = 3.5
NEVER_SHORT_MM = 15.0
WIDTHS = [f"{s}_{d}" for s in SLICE_FRACTIONS for d in ("OW", "OD")]
REALISTIC = SweepConfig(noise=NoiseConfig.realistic())


def errors(result: depth.DepthResult) -> dict[str, float]:
    truth = truth_values()
    values = measure_mesh_m(result.mesh)
    return {k: values[k] - truth[k] for k in ["Leg_Length", *WIDTHS]}


@functools.lru_cache
def result_of(cfg: SweepConfig, floor: bool = True) -> depth.DepthResult:
    return reconstruct_depth(render_sweep(cfg), FLOOR_Y if floor else None)


def assert_within(err: dict[str, float], leg_mm: float, width_mm: float) -> None:
    assert abs(err["Leg_Length"]) <= leg_mm, err
    worst = max(WIDTHS, key=lambda k: abs(err[k]))
    assert abs(err[worst]) <= width_mm, (worst, err)


def retake(match: str) -> pytest.RaisesContext:
    return pytest.raises(ReconstructionQualityError, match=match)


def frame(depth_m: np.ndarray, **overrides: object) -> DepthFrame:
    fields = {
        "depth_m": depth_m,
        "confidence": None,
        "intrinsics": (100.0, 100.0, (depth_m.shape[1] - 1) / 2, (depth_m.shape[0] - 1) / 2),
        "camera_to_world": np.eye(4),
    }
    fields.update(overrides)
    return DepthFrame(**fields)  # type: ignore[arg-type]


# --- conventions and pure parts ---------------------------------------------------------


def test_depth_is_z_depth_not_ray_length() -> None:
    """A corner pixel at depth d lies on the plane z = -d, not at distance d."""
    d = np.full((32, 48), 0.5, dtype=np.float32)
    pts = frame_points(frame(d))
    assert np.allclose(pts[:, 2], -0.5)
    fx, _, cx, cy = 100.0, 100.0, 23.5, 15.5
    corner = pts[np.argmin(pts[:, 0] + pts[:, 1])]  # image left (x min), bottom row (y min)
    assert corner[0] == pytest.approx((0 - cx) / fx * 0.5)
    assert corner[1] == pytest.approx(-(31 - cy) / fx * 0.5)


def test_pose_maps_camera_points_to_world() -> None:
    c2w = np.eye(4)
    c2w[:3, :3] = [[0.0, 0.0, 1.0], [0.0, 1.0, 0.0], [-1.0, 0.0, 0.0]]  # camera +Z is world +X
    c2w[:3, 3] = [1.0, 2.0, 3.0]
    pts = frame_points(frame(np.full((32, 48), 0.5, dtype=np.float32), camera_to_world=c2w))
    assert np.allclose(pts[:, 0], 0.5)  # looking down world -X, 0.5 m ahead
    # Pixel (row 0, column 0), image top left: camera (-0.1175, +0.0775, -0.5).
    assert pts[0] == pytest.approx([0.5, 2.0 + 0.0775, 3.0 + 0.1175])


def test_pixels_are_filtered_by_confidence_range_mask_and_discontinuity() -> None:
    d = np.full((32, 48), 0.5, dtype=np.float32)
    d[:, 24:] = 0.9  # a step: both columns next to it are flying-pixel candidates
    d[0, 0] = 1.5  # beyond MAX_DEPTH_M
    d[1, 0] = np.nan
    conf = np.full(d.shape, 2, dtype=np.uint8)
    conf[5, 5] = 1
    mask = np.ones(d.shape, dtype=bool)
    mask[:, 40:] = False
    pts = frame_points(frame(d, confidence=conf, mask=mask))
    cols = np.rint(pts[:, 0] / -pts[:, 2] * 100.0 + 23.5).astype(int)
    rows = np.rint(-pts[:, 1] / -pts[:, 2] * 100.0 + 15.5).astype(int)
    kept = set(zip(rows.tolist(), cols.tolist(), strict=True))
    assert (5, 5) not in kept
    assert not any(c in (23, 24) for _, c in kept)
    assert not any(c >= 39 for _, c in kept)  # mask, eroded by one pixel
    assert (10, 10) in kept and (10, 30) in kept
    assert len(frame_points(frame(d, confidence=conf), depth.CONFIDENCE_MEDIUM)) > len(
        frame_points(frame(d, confidence=conf))
    )


def _ellipse_points(n: int, arc_deg: float, bump: float = 0.0) -> np.ndarray:
    t = np.radians(np.linspace(-arc_deg / 2, arc_deg / 2, n)) + np.pi / 2
    r_bump = bump * np.exp(-0.5 * ((t - np.pi / 2) / 0.3) ** 2)
    a, b, rot = 0.05, 0.04, np.radians(25.0)
    x, y = (a + r_bump) * np.cos(t), (b + r_bump) * np.sin(t)
    c, s = np.cos(rot), np.sin(rot)
    return np.column_stack([0.01 + c * x - s * y, -0.02 + s * x + c * y])


def test_direct_ellipse_fit_is_exact_on_a_partial_arc() -> None:
    fit = fit_ellipse(_ellipse_points(200, 220.0))
    assert fit is not None
    center, shape = fit
    assert np.allclose(center, [0.01, -0.02], atol=1e-9)
    assert np.allclose(np.sqrt(np.linalg.eigvalsh(shape)), [0.04, 0.05], atol=1e-9)


def test_degenerate_points_fit_no_ellipse() -> None:
    line = np.column_stack([np.linspace(0, 0.1, 50), np.zeros(50)])
    assert fit_ellipse(line) is None
    assert fit_contour(line) is None
    assert fit_contour(_ellipse_points(10, 270.0)) is None  # too few points


def test_contour_keeps_a_bump_the_ellipse_cannot() -> None:
    """A 4 mm crest on a 270 degree arc: the Fourier correction keeps most of it."""
    pts = _ellipse_points(600, 270.0, bump=0.004)
    contour = fit_contour(pts)
    assert contour is not None
    ring = contour.center + contour.radii[:, None] * depth._RING_UNIT
    rot = np.radians(25.0)
    front = np.array([-np.sin(rot), np.cos(rot)])  # the ellipse's +y axis, where the bump is
    true_extent = (pts - [0.01, -0.02]) @ front
    fit_extent = (ring - [0.01, -0.02]) @ front
    assert abs(fit_extent.max() - true_extent.max()) < 0.0008
    assert contour.span_deg > 250.0  # 270 degrees of the ellipse's parameter, nothing dropped
    assert contour.rms < 0.0005


def test_vertex_offset_places_a_minimum_inside_its_bin() -> None:
    x = np.arange(10.0)
    assert vertex_offset((x - 4.3) ** 2, 4) == pytest.approx(0.3)
    assert vertex_offset((x - 3.8) ** 2, 4) == pytest.approx(-0.2)
    assert vertex_offset(np.ones(10), 4) == 0.0
    assert vertex_offset((x - 4.3) ** 2, 0) == 0.0


def test_ankle_window_cut_ends_below_where_the_calf_outgrows_the_foot() -> None:
    bins = np.arange(130)
    widths = np.interp(bins, [0, 6, 22, 51, 60, 98, 129], [90, 99, 63, 100, 106, 89, 120]) / 1e3
    cut = ankle_window_cut(widths)
    assert cut is not None
    assert int(cut * 0.4) <= 50
    assert ankle_window_cut(np.linspace(0.1, 0.05, 50)) is None  # nothing outgrows the foot


def _marks(
    widths: np.ndarray,
    front: np.ndarray,
    knee: int | None,
    onset: int | None = None,
    s_top: float | None = None,
) -> depth._Landmarks:
    grid = np.arange(len(widths)) * BIN_M
    return depth._Landmarks(
        grid=grid,
        widths=widths,
        front=front,
        s_top=float(grid[-1]) if s_top is None else s_top,
        ankle=15,
        calf=54,
        knee=knee,
        onset=onset,
    )


_BINS = np.arange(120)
_WIDTHS = np.interp(_BINS, [0, 15, 54, 91, 112, 119], [130, 68, 106, 89.5, 119, 122]) / 1e3
_FRONT = np.interp(_BINS, [0, 15, 54, 91, 99, 119], [100, 34, 57, 50, 56, 52]) / 1e3


def test_a_confirmed_width_dip_is_the_knee() -> None:
    s, method = choose_knee(_marks(_WIDTHS, _FRONT, knee=91))
    assert method == KNEE_WIDTH_DIP
    assert s == pytest.approx(91 * BIN_M, abs=BIN_M / 2)


def test_a_width_dip_the_front_edge_contradicts_is_replaced() -> None:
    """A false width minimum at bin 80 (a noisy back): the front edge dips at 91, and the
    width minimum nearest it is the knee, not the short one."""
    widths = _WIDTHS.copy()
    widths[78:83] -= np.array([0.0, 0.002, 0.004, 0.002, 0.0])
    s, method = choose_knee(_marks(widths, _FRONT, knee=80))
    assert method == KNEE_WIDTH_DIP
    assert s == pytest.approx(91 * BIN_M, abs=BIN_M)


def test_a_bent_knee_uses_the_front_edge() -> None:
    s, method = choose_knee(_marks(_WIDTHS, _FRONT, knee=None, onset=80))
    assert method == KNEE_FRONT_EDGE
    assert s == pytest.approx(91 * BIN_M, abs=BIN_M)


def test_a_bent_knee_without_a_front_dip_is_a_retake() -> None:
    with retake("bent too far"):
        choose_knee(_marks(_WIDTHS, np.linspace(0.03, 0.06, 120), knee=None, onset=80))


def test_an_unconfirmed_width_dip_at_the_scan_edge_is_a_retake() -> None:
    flat_front = np.linspace(0.03, 0.06, 120)
    s, _ = choose_knee(_marks(_WIDTHS, flat_front, knee=91))
    assert s == pytest.approx(91 * BIN_M, abs=BIN_M / 2)
    with retake("knee could not be found"):
        choose_knee(_marks(_WIDTHS, flat_front, knee=91, s_top=93 * BIN_M))


def _front_with_a_ripple_below_the_knee() -> np.ndarray:
    """_FRONT plus a 2.5 mm dip at bin 66 that passes the kneecap-rise test: a flat calf
    top can hold one (scan bench seed 0, lidar-sparse_limited-00)."""
    front = _FRONT.copy()
    front[62:71] -= np.interp(np.arange(62, 71), [62, 66, 70], [0.0, 0.0025, 0.0])
    return front


def test_any_front_edge_dip_can_confirm_the_width_dip() -> None:
    front = _front_with_a_ripple_below_the_knee()
    assert front_edge_knees(front, 15, 54) == [66, 91]  # the ripple is the lowest
    for onset in (None, 110):  # 110: a shorts hem above a straight knee
        s, method = choose_knee(_marks(_WIDTHS, front, knee=91, onset=onset))
        assert method == KNEE_WIDTH_DIP
        assert s == pytest.approx(91 * BIN_M, abs=BIN_M / 2)


def test_a_width_dip_no_front_edge_dip_confirms_is_still_a_retake_with_an_onset() -> None:
    """A false width dip at bin 80 with the thigh in view: the front edge dips at 66 and
    91, neither at 80, so neither rule is trusted (scan bench seed 1, lidar-child-02)."""
    widths = _WIDTHS.copy()
    widths[78:83] -= np.array([0.0, 0.002, 0.004, 0.002, 0.0])
    with retake("bent too far"):
        choose_knee(_marks(widths, _front_with_a_ripple_below_the_knee(), knee=80, onset=110))


def test_fusion_keeps_what_one_frame_saw() -> None:
    """The ends of a sweep's arc are seen by one frame each, and they pin the back of the
    calf: fusion averages per voxel and drops nothing."""
    pts = np.random.default_rng(0).uniform(0.0, 0.05, (500, 3))
    fused, counts = fuse(pts)
    assert counts.sum() == len(pts)
    assert len(fused) == len(np.unique(np.floor(pts / depth.VOXEL_M), axis=0))
    assert fuse(np.zeros((0, 3)))[0].shape == (0, 3)


# --- depth against pose scale --------------------------------------------------------------

_SEMI_X, _SEMI_Z = 0.045, 0.038
_SCALE_CENTER = np.array([0.0, 0.15, 0.0])
_SCALE_RANGE = (0.05, 0.25)


def _cylinder(theta: np.ndarray, y: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Points and unit outward normals of an elliptic cylinder along +Y."""
    p = np.stack([_SEMI_X * np.cos(theta), y, _SEMI_Z * np.sin(theta)], axis=-1)
    n = np.stack([np.cos(theta) / _SEMI_X, np.zeros_like(theta), np.sin(theta) / _SEMI_Z], -1)
    return p, n / np.linalg.norm(n, axis=-1, keepdims=True)


@functools.lru_cache
def _cylinder_model() -> depth._Model:
    theta, y = np.meshgrid(np.linspace(0, 2 * np.pi, 720, endpoint=False), np.arange(0, 0.3, 1e-3))
    pts, _ = _cylinder(theta.ravel(), y.ravel())
    axis = depth._Axis.of(np.zeros(3), np.array([0.0, 1.0, 0.0]))
    return depth._build_model(pts, axis, np.array([0.0, -1.0]))


def _cylinder_frames(
    beta: float, sigma_m: float, frames: int = 21
) -> tuple[list[np.ndarray], np.ndarray]:
    """A 180 degree sweep of the cylinder at 0.5 m: each frame's visible points with
    depth noise along its rays (growing at grazing incidence, as tests/lidar_synth.py),
    the frame then moved as depth too long by beta moves it."""
    rng = np.random.default_rng(0)
    theta, y = np.meshgrid(np.radians(np.arange(0.0, 360.0, 0.5)), np.arange(0.02, 0.28, 0.002))
    surface, normal = _cylinder(theta.ravel(), y.ravel())
    out, cams = [], []
    for az in np.radians(np.linspace(-90.0, 90.0, frames)):
        cam = _SCALE_CENTER + 0.5 * np.array([np.sin(az), 0.0, np.cos(az)])
        ray = surface - cam
        ray /= np.linalg.norm(ray, axis=1, keepdims=True)
        cos = -(ray * normal).sum(axis=1)
        seen = cos > 0.42  # high confidence only, as ARKit's
        noise = rng.normal(size=seen.sum()) * sigma_m * (1.0 + 1.5 * (1.0 - cos[seen]))
        out.append(surface[seen] + noise[:, None] * ray[seen] - beta * (cam - _SCALE_CENTER))
        cams.append(cam)
    return out, np.array(cams)


@pytest.mark.parametrize("sigma_m", [0.002, 0.003])
def test_depth_scale_error_reads_scale_not_depth_noise(sigma_m: float) -> None:
    """Noise moves a point along its ray; judged at the point (its own normal and cell),
    it read as -0.3 percent of scale at 2 mm and -0.6 at 3 mm: a leg shrunk by about
    2 mm. Judged where the ray meets the surface it reads as none."""
    model = _cylinder_model()
    beta = depth_scale_error(*_cylinder_frames(0.0, sigma_m), model, _SCALE_CENTER, _SCALE_RANGE)
    assert beta is not None
    assert abs(beta) < 0.0002
    for true in (0.006, -0.006):
        frames, cams = _cylinder_frames(true, sigma_m)
        beta = depth_scale_error(frames, cams, model, _SCALE_CENTER, _SCALE_RANGE)
        assert beta == pytest.approx(true, abs=0.0005)  # 0.25 mm at 0.5 m


def test_depth_scale_error_needs_lines_of_sight_that_differ() -> None:
    model = _cylinder_model()
    frames, cams = _cylinder_frames(0.0, 0.002)
    one_view = depth_scale_error([frames[10]] * 5, np.repeat(cams[10:11], 5, axis=0), model,
                                 _SCALE_CENTER, _SCALE_RANGE)  # fmt: skip
    assert one_view is None  # a frame's own translation explains it as well
    sparse = [f[:: len(f) // 50] for f in frames]  # about 50 points per frame
    assert depth_scale_error(sparse, cams, model, _SCALE_CENTER, _SCALE_RANGE) is None
    assert depth_scale_error([], np.zeros((0, 3)), model, _SCALE_CENTER, _SCALE_RANGE) is None


# --- whole sweeps ------------------------------------------------------------------------


def test_clean_sweep_measures_within_tolerance() -> None:
    result = result_of(SweepConfig())
    assert_within(errors(result), CLEAN_LEG_MM, CLEAN_OW_OD_MM)
    assert result.artifacts["knee_method"] == KNEE_WIDTH_DIP


def test_realistic_sweep_measures_within_tolerance() -> None:
    result = result_of(REALISTIC)
    assert_within(errors(result), REALISTIC_LEG_MM, REALISTIC_OW_OD_MM)
    assert result.artifacts["frame_shift_max_mm"] > 1.0  # drift and sway were corrected
    # A 180 degree arc plus about 60 degrees past either end that one frame saw (280
    # when 3 frames had to see every cell).
    assert result.artifacts["coverage_median_deg"] > 290.0
    # The depth reads 0.25 percent long (NoiseConfig.realistic's bias).
    assert result.artifacts["depth_scale_error"] == pytest.approx(0.0025, abs=0.001)


def _pose_scaled(frames: tuple[DepthFrame, ...], scale_error: float) -> list[DepthFrame]:
    """The poses as a visual-inertial scale error records them: positions scaled about
    the world origin, rotations and the true-scale depth untouched."""
    out = []
    for f in frames:
        c2w = f.camera_to_world.copy()
        c2w[:3, 3] *= 1.0 + scale_error
        out.append(replace(f, camera_to_world=c2w))
    return out


@pytest.mark.parametrize("scale_error", [0.012, -0.012])
def test_a_pose_scale_error_against_true_scale_depth_is_corrected(scale_error: float) -> None:
    """Every frame's points move along its line of sight by the scale error times the
    camera distance: the old fit read it as a leg 6.8 to 7.4 mm wider or narrower on
    average (worst 9.2 mm). The scale step removes it."""
    result = reconstruct_depth(_pose_scaled(render_sweep(REALISTIC), scale_error), FLOOR_Y)
    assert_within(errors(result), REALISTIC_LEG_MM, REALISTIC_OW_OD_MM)
    # Cameras too far read as depth too short, on top of the 0.25 percent depth bias;
    # per-frame alignment removes part of it first.
    found = result.artifacts["depth_scale_error"]
    assert np.sign(found) == -np.sign(scale_error)
    assert 0.004 < abs(found - 0.0025) < 0.014


def test_a_dilated_mask_changes_nothing() -> None:
    """Depth tells the leg from what a dilated mask lets in: the extra ring is a
    discontinuity or background, never surface (two depth pixels here, six to eight
    mask pixels at 1024 x 768)."""
    frames = render_sweep(replace(REALISTIC, with_mask=True))
    grown = [replace(f, mask=ndimage.binary_dilation(f.mask, iterations=2)) for f in frames]
    dilated = reconstruct_depth(grown, FLOOR_Y)
    plain = result_of(REALISTIC)  # no mask at all
    assert dilated.artifacts["leg_length_mm"] == pytest.approx(
        plain.artifacts["leg_length_mm"], abs=0.5
    )
    err_dilated, err_plain = errors(dilated), errors(plain)
    for key in WIDTHS:
        assert err_dilated[key] == pytest.approx(err_plain[key], abs=0.5), key


@pytest.mark.parametrize("cfg", [SweepConfig(), REALISTIC], ids=["clean", "realistic"])
def test_anterior_world_points_at_the_front_of_the_shin(cfg: SweepConfig) -> None:
    art = result_of(cfg).artifacts
    front = np.array(art["anterior_world"])
    assert front.shape == (3,)
    assert np.linalg.norm(front) == pytest.approx(1.0, abs=1e-9)
    assert front @ np.array(art["axis_direction"]) == pytest.approx(0.0, abs=1e-9)
    # The sweep is symmetric about the leg's front (+z), but test_silhouette's leg turns
    # its foot 20 degrees (a toe-out), beyond the foot cone: the front is the cone's
    # edge, 5 degrees off.
    assert art["anterior_source"] == SOURCE_FOOT_CONE_EDGE
    assert art["anterior_camera_disagreement_deg"] == pytest.approx(20.0, abs=3.0)
    off = np.degrees(np.arccos(front @ np.array(TRUE_ANTERIOR)))
    assert off == pytest.approx(20.0 - FOOT_CONE_DEG, abs=3.0)


def test_hinted_ow_od_match_the_anatomical_truth() -> None:
    result = result_of(REALISTIC)
    hinted = measure_mesh_m(result.mesh, result.artifacts["anterior_world"])
    truth = truth_values(TRUE_ANTERIOR)
    worst = max(WIDTHS, key=lambda k: abs(hinted[k] - truth[k]))
    assert abs(hinted[worst] - truth[worst]) <= REALISTIC_OW_OD_MM, worst


def test_mesh_is_closed_and_in_meters() -> None:
    mesh = result_of(SweepConfig()).mesh
    assert isinstance(mesh, trimesh.Trimesh)
    assert mesh.is_watertight
    assert mesh.volume > 0  # outward normals
    extents = mesh.bounding_box.extents
    assert 0.3 < extents.max() < 0.5  # a 379 mm shin in meters, not mm
    assert extents.min() > 0.05


def test_artifacts_are_json_and_record_the_reconstruction() -> None:
    art = result_of(SweepConfig()).artifacts
    json.dumps(art, allow_nan=False)
    assert art["method"] == "depth"
    assert art["depth_version"] == DEPTH_VERSION
    assert art["frames_used"] + art["frames_skipped"] == art["frames_total"] == 30
    assert art["fused_points"] > 10000
    assert art["leg_length_mm"] == pytest.approx(truth_values()["Leg_Length"], abs=CLEAN_LEG_MM)
    assert 250.0 < art["coverage_min_deg"] <= art["coverage_median_deg"] < 360.0
    assert 0.0 <= art["residual_median_mm"] < 0.5
    assert art["knee_method"] in (KNEE_WIDTH_DIP, KNEE_FRONT_EDGE)
    assert art["floor_source"] == "given"
    assert art["anterior_world"] is not None


def test_the_floor_is_the_lowest_dense_band() -> None:
    rng = np.random.default_rng(0)
    floor = rng.normal(-1.05, 0.002, 20000)
    leg = rng.uniform(-1.04, -0.5, 20000)
    assert detect_floor(np.concatenate([floor, leg])) == pytest.approx(-1.05, abs=0.001)
    assert detect_floor(leg) is None  # no floor in view: nothing removed
    assert detect_floor(np.zeros(0)) is None


def test_leg_masks_and_an_anchor_without_floor_height_still_measure() -> None:
    """Masked frames hold no floor at all: nothing to detect, nothing to remove."""
    cfg = replace(REALISTIC, with_mask=True)
    result = reconstruct_depth(render_sweep(cfg), None, anchor_world=anchor_world(cfg))
    assert_within(errors(result), REALISTIC_LEG_MM, REALISTIC_OW_OD_MM)
    assert result.artifacts["floor_source"] == "none"
    assert result.artifacts["anchor_used"] is True


@pytest.mark.parametrize("flexion_deg", [45.0, 90.0])
def test_bent_knee_measures_and_is_never_short(flexion_deg: float) -> None:
    """Seated (a chair under the thigh at 90): the thigh hides the width dip, the front
    edge finds the knee; at 45 the width dip survives and the front edge confirms it.
    A retake would also be acceptable; a short leg never is."""
    cfg = replace(REALISTIC, flexion_deg=flexion_deg)
    try:
        result = result_of(cfg)
    except ReconstructionQualityError:
        pytest.fail("the bent knee should measure")  # a retake is safe, but we measure it
    err = errors(result)
    assert err["Leg_Length"] > -NEVER_SHORT_MM
    assert_within(err, REALISTIC_LEG_MM, REALISTIC_OW_OD_MM)
    expected = KNEE_FRONT_EDGE if flexion_deg >= 90.0 else KNEE_WIDTH_DIP
    assert result.artifacts["knee_method"] == expected


def test_simulation_and_reconstruction_are_deterministic() -> None:
    frames = render_sweep(REALISTIC)
    again = render_sweep.__wrapped__(REALISTIC)  # re-rendered, not the cached tuple
    assert all(np.array_equal(a.depth_m, b.depth_m) for a, b in zip(frames, again, strict=True))
    assert all(
        np.array_equal(a.camera_to_world, b.camera_to_world)
        for a, b in zip(frames, again, strict=True)
    )
    first = result_of(SweepConfig())
    second = reconstruct_depth(render_sweep.__wrapped__(SweepConfig()), FLOOR_Y)
    assert np.array_equal(first.mesh.vertices, second.mesh.vertices)
    assert first.artifacts == second.artifacts


# --- failures: always a retake, never a crash or a garbage mesh -----------------------------


def test_empty_input_is_a_retake() -> None:
    with retake("Too few depth frames"):
        reconstruct_depth([], FLOOR_Y)


def test_too_few_usable_frames_is_a_retake() -> None:
    frames = render_sweep(REALISTIC)
    with retake("Too few depth frames"):
        reconstruct_depth(frames[:4], FLOOR_Y)
    limited = [replace(f, tracking="limited") if i % 6 else f for i, f in enumerate(frames)]
    with retake("Too few depth frames"):
        reconstruct_depth(limited, FLOOR_Y)


def test_all_low_confidence_is_a_retake() -> None:
    frames = [replace(f, confidence=np.zeros_like(f.confidence)) for f in render_sweep(REALISTIC)]
    with retake("No leg was found"):
        reconstruct_depth(frames, FLOOR_Y)


def test_no_leg_in_view_is_a_retake() -> None:
    with retake("No leg was found"):
        reconstruct_depth(render_sweep(replace(REALISTIC, with_leg=False)), FLOOR_Y)


def test_knee_out_of_frame_is_a_retake_not_a_short_leg() -> None:
    """The phone held low and close: the frame ends below the knee."""
    cfg = replace(REALISTIC, radius_m=0.35, target_height_m=0.16, camera_height_m=0.18, frames=20)
    with retake("knee could not be found"):
        reconstruct_depth(render_sweep(cfg), FLOOR_Y)


def test_foot_out_of_frame_is_a_retake() -> None:
    cfg = replace(REALISTIC, radius_m=0.4, target_height_m=0.36, camera_height_m=0.38)
    with retake("ankle could not be found"):
        reconstruct_depth(render_sweep(cfg), FLOOR_Y)


def test_a_narrow_sweep_is_a_retake() -> None:
    cfg = replace(REALISTIC, span_deg=40.0, frames=20)
    with retake("around the front of the leg"):
        reconstruct_depth(render_sweep(cfg), FLOOR_Y)


def test_an_implausible_depth_scale_disagreement_is_a_retake() -> None:
    """Three percent between the motion tracking and the depth is not a phone keeping
    track; the old fit lost the knee on it instead."""
    with retake("disagree about the leg's size"):
        reconstruct_depth(_pose_scaled(render_sweep(REALISTIC), 0.03), FLOOR_Y)


def test_very_noisy_depth_is_a_retake_not_a_rough_guess() -> None:
    """Twice the realistic noise: measured, it errs by up to 7 mm; the residual gate
    turns it into a retake (three times errs by up to 12 mm)."""
    cfg = replace(REALISTIC, noise=NoiseConfig.realistic(2.0), frames=20)
    with retake("do not agree"):
        reconstruct_depth(render_sweep(cfg), FLOOR_Y)


def test_an_anchor_away_from_the_leg_is_a_retake() -> None:
    with retake("No leg was found"):
        reconstruct_depth(
            render_sweep(REALISTIC), FLOOR_Y, anchor_world=anchor_world(REALISTIC) + [1.0, 0, 0]
        )


# --- hostile input ---------------------------------------------------------------------


def _good() -> DepthFrame:
    return render_sweep(REALISTIC)[0]


def _rotated_pose() -> np.ndarray:
    m = _good().camera_to_world.copy()
    m[:3, :3] *= 1.1  # not a rotation
    return m


def _nan_pose() -> np.ndarray:
    m = _good().camera_to_world.copy()
    m[0, 3] = np.nan
    return m


@pytest.mark.parametrize(
    "bad",
    [
        {"depth_m": np.zeros((192, 256, 3), dtype=np.float32)},
        {"depth_m": np.zeros((8, 8), dtype=np.float32)},
        {"depth_m": np.zeros((2000, 2000), dtype=np.float32)},
        {"depth_m": np.zeros((192, 256), dtype=np.int32)},
        {"depth_m": [[0.5] * 256] * 192},
        {"confidence": np.zeros((10, 10), dtype=np.uint8)},
        {"confidence": np.zeros((192, 256), dtype=np.float32)},
        {"mask": np.zeros((192, 256), dtype=np.uint8)},
        {"mask": np.zeros((10, 10), dtype=bool)},
        {"intrinsics": (0.0, 193.0, 127.5, 95.5)},
        {"intrinsics": (float("nan"), 193.0, 127.5, 95.5)},
        {"intrinsics": (193.0, 193.0)},
        {"camera_to_world": np.eye(3)},
        {"camera_to_world": "eye"},
        {"tracking": None},
    ],
)
def test_malformed_frames_are_a_retake(bad: dict) -> None:
    frames = list(render_sweep(REALISTIC))
    frames[3] = replace(frames[3], **bad)
    with retake("could not be read"):
        reconstruct_depth(frames, FLOOR_Y)


@pytest.mark.parametrize("pose", [_rotated_pose, _nan_pose])
def test_malformed_poses_are_a_retake(pose) -> None:
    frames = list(render_sweep(REALISTIC))
    frames[3] = replace(frames[3], camera_to_world=pose())
    with retake("could not be read"):
        reconstruct_depth(frames, FLOOR_Y)


def test_too_many_frames_or_not_frames_is_a_retake() -> None:
    frames = render_sweep(REALISTIC)
    with retake("could not be read"):
        reconstruct_depth(list(frames) * 3, FLOOR_Y)
    with retake("could not be read"):
        reconstruct_depth([*frames[:10], "frame"], FLOOR_Y)  # type: ignore[list-item]


def test_bad_floor_or_anchor_is_a_retake() -> None:
    frames = render_sweep(REALISTIC)
    with retake("could not be read"):
        reconstruct_depth(frames, float("nan"))
    with retake("could not be read"):
        reconstruct_depth(frames, FLOOR_Y, anchor_world=np.array([0.0, np.inf, 0.0]))
    with retake("could not be read"):
        reconstruct_depth(frames, FLOOR_Y, anchor_world=np.zeros(2))


def test_min_confidence_must_be_an_arkit_level() -> None:
    with pytest.raises(ValueError):
        reconstruct_depth(render_sweep(REALISTIC), FLOOR_Y, min_confidence=3)
