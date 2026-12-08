"""The bench generator: sampled ranges, contract-valid uploads, truth, determinism."""

from __future__ import annotations

import json
from dataclasses import replace

import numpy as np
import pytest
import trimesh

from forms_pipeline.bench import BenchError
from forms_pipeline.bench.generate import (
    CAPTURE_TYPES,
    FAMILIES,
    MASK_SIZE,
    SUITES,
    TINY_MASK_SIZE,
    build_case,
    case_seed,
    fit_radius_m,
    sample_case,
    suite_cases,
)
from forms_pipeline.bench.leg import (
    CIRCUMFERENCE_KEYS,
    Leg,
    LegParams,
    leg_truth,
    measure_circumferences,
)
from forms_pipeline.bench.pngenc import encode_gray
from forms_pipeline.bench.scene import (
    MaskNoise,
    corrupt_mask,
    render,
    scaled_intrinsics,
)
from forms_pipeline.contract import MEASUREMENT_KEYS
from forms_pipeline.reconstruct.bundle import (
    MAX_SWEEP_V3_IMAGES,
    MIN_SWEEP_V3_IMAGES,
    SweepBundle,
    parse_capture,
    validate_depth,
    validate_depth_confidence,
    validate_sweep_mask,
)
from forms_pipeline.reconstruct.handler import depth_intrinsics
from forms_pipeline.reconstruct.png import decode_gray8, decode_gray16
from forms_pipeline.reconstruct.segment import BIN_M, profile_landmarks


@pytest.fixture(scope="module")
def standard_specs():
    return suite_cases("standard", 0)


def test_standard_suite_covers_both_types_and_every_family(standard_specs) -> None:
    assert 60 <= len(standard_specs) <= 80
    assert {s.capture_type for s in standard_specs} == set(CAPTURE_TYPES)
    assert {s.family for s in standard_specs} == set(FAMILIES)
    assert len({s.case_id for s in standard_specs}) == len(standard_specs)
    assert sum(SUITES["smoke"].values()) * len(CAPTURE_TYPES) <= 4
    assert 300 <= sum(SUITES["full"].values()) * len(CAPTURE_TYPES) <= 500


def test_sampled_ranges_are_the_documented_population(standard_specs) -> None:
    for spec in standard_specs:
        leg = spec.leg
        assert 0.24 <= leg.leg_length_m <= 0.46
        assert 0.85 <= leg.calf_depth_ratio <= 1.2
        assert MIN_SWEEP_V3_IMAGES <= spec.sweep.frames <= MAX_SWEEP_V3_IMAGES
        assert 120.0 <= spec.sweep.span_deg <= 270.0
        assert spec.mask_size == MASK_SIZE
        assert 0.0 <= spec.sway_m <= 0.010
        if spec.capture_type == "standard":
            assert abs(spec.scale_error) <= 0.02
        if spec.family == "bent_knee":
            assert 30.0 <= spec.pose.flexion_deg <= 90.0
        if spec.family == "child":
            assert leg.leg_length_m <= 0.30
        if spec.family == "large":
            assert leg.leg_length_m >= 0.42
        if spec.family == "lopsided_sweep":
            assert abs(spec.sweep.center_deg) >= 25.0
        if spec.family == "scale_error" and spec.capture_type == "standard":
            assert abs(spec.scale_error) >= 0.015
        if spec.family == "close_framing":
            fit = fit_radius_m(leg, spec.sweep.aim_fraction, spec.fx_full)
            assert spec.sweep.radius_m < fit
        if spec.family not in ("close_framing", "clean"):
            fit = fit_radius_m(leg, spec.sweep.aim_fraction, spec.fx_full)
            assert spec.sweep.radius_m >= fit - 1e-9


def test_a_case_depends_only_on_its_id_and_the_seed(standard_specs) -> None:
    spec = next(s for s in standard_specs if s.case_id == "lidar-sway-00")
    assert sample_case("lidar-sway-00", "lidar", "sway", case_seed(0, "lidar-sway-00")) == spec
    assert case_seed(0, "a") != case_seed(1, "a")
    assert case_seed(0, "a") != case_seed(0, "b")


def test_unknown_suite_family_or_type_is_refused() -> None:
    with pytest.raises(BenchError):
        suite_cases("huge", 0)
    with pytest.raises(BenchError):
        sample_case("x", "android", "clean", 1)
    with pytest.raises(BenchError):
        sample_case("x", "lidar", "underwater", 1)


@pytest.fixture(scope="module")
def tiny_cases():
    out = {}
    for ctype in CAPTURE_TYPES:
        spec = sample_case(f"{ctype}-realistic-00", ctype, "realistic", 7, tiny=True)
        spec = replace(spec, mask_noise=replace(spec.mask_noise, blob_rate=1.0, hole_rate=1.0))
        out[ctype] = (spec, build_case(spec))
    return out


def test_built_bundle_passes_the_production_validators(tiny_cases) -> None:
    for ctype, (spec, built) in tiny_cases.items():
        bundle = parse_capture(json.dumps(built.capture).encode(), sweep_enabled=True)
        assert isinstance(bundle, SweepBundle)
        assert bundle.lidar is (ctype == "lidar")
        assert len(bundle.images) == spec.sweep.frames
        for image in bundle.images:
            assert image.photo is None
            mask = validate_sweep_mask(image, built.files[f"masks/{image.mask}"])
            assert set(np.unique(mask)) <= {0, 255}
            assert (image.width, image.height) == TINY_MASK_SIZE
            if ctype == "lidar":
                depth = validate_depth(image, built.files[f"depth/{image.depth}"])
                validate_depth_confidence(
                    image, built.files[f"depth_conf/{image.depth_confidence}"], depth.shape
                )
                assert depth.max() > 0
            else:
                assert image.depth is None and image.depth_confidence is None
        photos = [k for k in built.files if k.startswith("images/") or k.endswith(".jpg")]
        assert photos == []
        if ctype == "standard":
            assert not any(k.startswith(("depth/", "depth_conf/")) for k in built.files)


def test_truth_is_complete_and_in_mm(tiny_cases) -> None:
    for ctype, (spec, built) in tiny_cases.items():
        truth = built.truth
        assert truth["source"] == "synthetic" and truth["capture_type"] == ctype
        assert set(truth["measurements_mm"]) == set(MEASUREMENT_KEYS)
        assert set(truth["circumferences_mm"]) == set(CIRCUMFERENCE_KEYS)
        ll = truth["measurements_mm"]["Leg_Length"]
        assert abs(ll - truth["params"]["landmark_leg_length_mm"]) < 3.0
        assert abs(ll - spec.leg.leg_length_m * 1000.0) < 20.0
        assert truth["circumferences_mm"]["calf_max"] > truth["circumferences_mm"]["ankle_min"]
        assert np.linalg.norm(truth["anterior_world"]) == pytest.approx(1.0)
        json.dumps(truth)


def test_building_is_deterministic(tiny_cases) -> None:
    spec, built = tiny_cases["lidar"]
    again = build_case(spec)
    assert again.capture == built.capture
    assert again.files == built.files
    assert again.truth == built.truth


def test_scale_error_scales_the_recorded_world_only() -> None:
    spec = sample_case("standard-clean-00", "standard", "clean", 3, tiny=True)
    spec = replace(spec, sweep=replace(spec.sweep, frames=8), world_yaw_deg=0.0)
    a = build_case(spec)
    b = build_case(replace(spec, scale_error=0.02))
    pa = np.array([img["camera_to_world"][12:15] for img in a.capture["images"]])
    pb = np.array([img["camera_to_world"][12:15] for img in b.capture["images"]])
    assert np.allclose(pb, pa * 1.02)
    assert b.capture["floor_y"] == pytest.approx(a.capture["floor_y"] * 1.02)
    assert a.files == b.files  # the sensors saw the same leg
    assert a.truth["measurements_mm"] == b.truth["measurements_mm"]


def test_depth_intrinsics_agree_with_the_handler_rescale() -> None:
    full = (1500.0, 1500.0, 961.0, 718.0)
    mask = scaled_intrinsics(full, *MASK_SIZE)
    assert scaled_intrinsics(full, 256, 192) == pytest.approx(
        depth_intrinsics(mask, MASK_SIZE, (256, 192))
    )


def test_leg_truth_matches_its_parameters() -> None:
    leg = Leg(LegParams())
    h0, h1 = leg.landmarks
    assert abs(h0 - 0.09) < 0.01 and abs(h1 - 0.47) < 0.01
    truth = leg_truth(leg)
    assert truth.measurements_mm["Leg_Length"] == pytest.approx((h1 - h0) * 1000.0, abs=2.0)
    # The ankle girth parameter is the ankle section's ellipse; bumps add a little.
    assert truth.circumferences_mm["ankle_min"] == pytest.approx(201.0, rel=0.05)


def test_circumference_of_a_cylinder_is_its_perimeter() -> None:
    cyl = trimesh.creation.cylinder(radius=50.0, height=380.0, sections=256)
    circ = measure_circumferences(cyl)
    for key in CIRCUMFERENCE_KEYS:
        assert circ[key] == pytest.approx(2 * np.pi * 50.0, rel=0.002)


def test_mask_noise_dilates_erodes_and_cuts() -> None:
    leg = np.zeros((120, 160), dtype=bool)
    leg[40:80, 20:140] = True
    rng = np.random.default_rng(0)
    same = corrupt_mask(leg, MaskNoise(), rng)
    assert np.array_equal(same >= 128, leg)
    grown = corrupt_mask(leg, MaskNoise(dilation_px=3.0), rng) >= 128
    shrunk = corrupt_mask(leg, MaskNoise(dilation_px=-3.0), rng) >= 128
    assert grown.sum() > leg.sum() > shrunk.sum()
    assert grown[37, 80] and not shrunk[41, 80]
    cut = corrupt_mask(leg, MaskNoise(), rng, foot_cut=(np.array([100.0, 60.0]),
                                                        np.array([140.0, 60.0])))  # fmt: skip
    cut = cut >= 128
    assert cut[60, 90] and not cut[60, 120]


def test_rendered_leg_mask_is_inside_the_frame_at_the_fit_radius() -> None:
    spec = sample_case("standard-clean-00", "standard", "clean", 11, tiny=True)
    built = build_case(replace(spec, sweep=replace(spec.sweep, frames=8)))
    mask = decode_gray8(built.files["masks/004.png"]) >= 128
    assert 0.05 < mask.mean() < 0.6
    # Image right is the floor: the foot is in view (its toes may touch the edge, which
    # SCAN-V3-PLAN.md 5.3 calls harmless) and the thigh runs out of the top.
    w = mask.shape[1]
    assert mask[:, int(0.85 * w) : int(0.95 * w)].any()
    assert mask[:, -1].mean() < 0.3  # toes only, never the whole floor-side edge
    assert mask[:, 0].any()


def test_png_round_trip_with_the_production_decoders() -> None:
    img8 = (np.arange(48 * 64) % 256).astype(np.uint8).reshape(48, 64)
    img16 = (np.arange(24 * 32) * 97 % 65536).astype(np.uint16).reshape(24, 32)
    assert np.array_equal(decode_gray8(encode_gray(img8)), img8)
    assert np.array_equal(decode_gray16(encode_gray(img16)), img16)
    with pytest.raises(ValueError):
        encode_gray(np.zeros((2, 2), dtype=np.float32))


def test_render_sees_a_box_in_front_of_the_leg_as_occlusion() -> None:
    tri = np.array([[[-1.0, -1.0, -2.0], [1.0, -1.0, -2.0], [0.0, 1.0, -2.0]]])
    verts, faces = tri.reshape(-1, 3), np.arange(3).reshape(1, 3)
    c2w = np.eye(4)
    intr = (20.0, 20.0, 15.5, 11.5)
    depth, _, leg = render(verts, faces, [], c2w, intr, 24, 32, room=False)
    assert leg[12, 16] and depth[12, 16] == pytest.approx(2.0)
    wall = [np.array([[-5.0, -5.0, -1.5], [5.0, 5.0, -1.2]])]
    _, _, hidden = render(verts, faces, wall, c2w, intr, 24, 32, room=False)
    assert not hidden.any()


def test_every_sampled_leg_is_readable_from_its_exact_profile(standard_specs) -> None:
    """The production landmark rule finds the true ankle and knee on each sampled leg's
    exact width profile, so a bench retake measures the scan, not a leg outside the
    anatomy the rule assumes (a deliberately unreadable leg belongs in a named family)."""
    for spec in standard_specs:
        leg = Leg(spec.leg)
        h0, h1 = leg.landmarks
        grid = np.arange(0.01, spec.leg.joint_h_m + 0.30, BIN_M)
        _, (ankle, _, knee) = profile_landmarks(leg.equivalent_diameter(grid))
        assert ankle is not None and knee is not None, spec.case_id
        assert abs(grid[ankle] - h0) < 0.01 and abs(grid[knee] - h1) < 0.01, spec.case_id
