"""capture.json v3 (method "sweep") and its PNG files: SCAN-V3-PLAN.md 5.5."""

from __future__ import annotations

import json
import zlib

import numpy as np
import pytest
from sweep_synth import (
    MASK_H,
    MASK_W,
    SIGNATURE,
    V3_ACCEPTED,
    V3_REJECTIONS,
    _chunk,
    encode_png,
    mutated,
    png_header_only,
    pose,
    v3_doc,
)
from test_reconstruct_synthetic import camera_ring, capture_bytes, capture_doc

from forms_pipeline.reconstruct import BundleValidationError
from forms_pipeline.reconstruct.bundle import (
    MAX_CONFIDENCE_BYTES,
    MAX_DEPTH_BYTES,
    MAX_SWEEP_BUNDLE_BYTES,
    MAX_SWEEP_MASK_BYTES,
    MAX_SWEEP_V3_IMAGES,
    METHOD_PHOTOGRAMMETRY,
    METHOD_SWEEP,
    MIN_SWEEP_V3_IMAGES,
    CaptureBundle,
    SweepBundle,
    check_sweep_bundle_size,
    parse_capture,
    validate_depth,
    validate_depth_confidence,
    validate_sweep_mask,
)


def _parse(doc: dict) -> SweepBundle:
    bundle = parse_capture(json.dumps(doc).encode(), sweep_enabled=True)
    assert isinstance(bundle, SweepBundle)
    return bundle


def test_v3_without_depth_parses() -> None:
    doc = v3_doc()
    bundle = _parse(doc)
    assert bundle.method == METHOD_SWEEP
    assert bundle.lidar is False and bundle.depth_count() == 0
    assert bundle.floor_y == -0.42
    assert bundle.capture.mode == "solo"
    first = bundle.images[0]
    assert (first.id, first.mask, first.photo, first.depth, first.depth_confidence) == (
        "000",
        "000.png",
        None,
        None,
        None,
    )
    assert (first.width, first.height) == (MASK_W, MASK_H)
    assert first.joints == {"knee": (32.0, 10.2, 0.81), "ankle": (30.4, 40.0, 0.77)}
    assert (first.sharpness, first.azimuth_rad) == (182.5, 1.31)
    assert np.allclose(first.camera_to_world, pose(doc, 0))


def test_v3_with_depth_parses() -> None:
    bundle = _parse(v3_doc(lidar=True, depth=True))
    assert bundle.lidar is True and bundle.depth_count() == len(bundle.images)
    assert all(img.depth == img.depth_confidence == f"{img.id}.png" for img in bundle.images)


@pytest.mark.parametrize(("case", "mutate"), V3_ACCEPTED, ids=[c for c, _ in V3_ACCEPTED])
def test_v3_valid_variants_parse(case: str, mutate) -> None:
    assert len(_parse(mutated("plain", mutate)).images) == 8


@pytest.mark.parametrize(
    ("case", "kind", "mutate"), V3_REJECTIONS, ids=[c for c, _, _ in V3_REJECTIONS]
)
def test_v3_violations_rejected(case: str, kind: str, mutate) -> None:
    doc = mutated(kind, mutate)
    with pytest.raises(BundleValidationError, match="Please rescan") as exc:
        parse_capture(json.dumps(doc).encode(), sweep_enabled=True)
    assert "iPhone" not in str(exc.value)  # no capture.json content echoed


def test_v3_rejected_with_the_flag_off() -> None:
    for doc in (v3_doc(), v3_doc(lidar=True, depth=True)):
        with pytest.raises(BundleValidationError, match="sweep capture is not enabled"):
            parse_capture(capture_bytes(doc))


@pytest.mark.parametrize("count", [MIN_SWEEP_V3_IMAGES, MAX_SWEEP_V3_IMAGES])
def test_v3_image_count_bounds_inclusive(count: int) -> None:
    assert len(_parse(v3_doc(count)).images) == count


@pytest.mark.parametrize("count", [MIN_SWEEP_V3_IMAGES - 1, MAX_SWEEP_V3_IMAGES + 1])
def test_v3_image_count_bounds(count: int) -> None:
    with pytest.raises(BundleValidationError, match="expected 8 to 36 photos"):
        _parse(v3_doc(count))


def test_v1_and_v2_unchanged_with_the_flag_on() -> None:
    bundle = parse_capture(capture_bytes(capture_doc(camera_ring(24))), sweep_enabled=True)
    assert isinstance(bundle, CaptureBundle) and bundle.method == METHOD_PHOTOGRAMMETRY


def test_v3_shape_with_a_v2_method_is_rejected() -> None:
    doc = v3_doc()
    doc["version"] = 2
    with pytest.raises(BundleValidationError, match="unsupported capture method"):
        parse_capture(capture_bytes(doc), sweep_enabled=True)


def test_bundle_size_cap() -> None:
    check_sweep_bundle_size(MAX_SWEEP_BUNDLE_BYTES)
    with pytest.raises(BundleValidationError, match="larger than 16MB"):
        check_sweep_bundle_size(MAX_SWEEP_BUNDLE_BYTES + 1)


# --- the PNG files ----------------------------------------------------------------------


def _image(**overrides):
    doc = v3_doc(lidar=True, depth=True)
    doc["images"][0].update(overrides)
    return _parse(doc).images[0]


def _depth(w: int = 32, h: int = 24) -> np.ndarray:
    return np.random.default_rng(1).integers(0, 65536, (h, w), dtype=np.uint16)


def test_mask_decodes() -> None:
    mask = np.zeros((MASK_H, MASK_W), dtype=np.uint8)
    mask[10:40, 20:44] = 255
    assert np.array_equal(validate_sweep_mask(_image(), encode_png(mask)), mask)


def test_depth_and_confidence_decode() -> None:
    depth = _depth()
    conf = np.random.default_rng(2).integers(0, 3, depth.shape, dtype=np.uint8)
    image = _image()
    decoded = validate_depth(image, encode_png(depth))
    assert decoded.dtype == np.uint16 and np.array_equal(decoded, depth)
    assert np.array_equal(validate_depth_confidence(image, encode_png(conf), depth.shape), conf)


def test_full_size_depth_against_a_1024_mask() -> None:
    image = _image(width=1024, height=768, joints=None)
    assert validate_depth(image, encode_png(_depth(256, 192))).shape == (192, 256)


def _with_body(w: int, h: int, raw: bytes, depth: int, interlace: int = 0) -> bytes:
    ihdr = w.to_bytes(4, "big") + h.to_bytes(4, "big") + bytes([depth, 0, 0, 0, interlace])
    return (
        SIGNATURE
        + _chunk(b"IHDR", ihdr)
        + _chunk(b"IDAT", zlib.compress(raw))
        + _chunk(b"IEND", b"")
    )


_DEPTH_RAW = b"".join(b"\x00" + bytes(64) for _ in range(24))  # 32 x 24 x 2 bytes, zero


@pytest.mark.parametrize(
    ("data", "match"),
    [
        (encode_png(np.zeros((24, 32), dtype=np.uint8)), "16-bit grayscale"),
        (png_header_only(32, 24, depth=16, color=2), "16-bit grayscale"),
        (_with_body(32, 24, _DEPTH_RAW, 16, interlace=1), "16-bit grayscale"),
        (encode_png(_depth(258, 194)), "larger than 256x192"),
        (png_header_only(257, 192, depth=16), "larger than 256x192"),
        (png_header_only(256, 193, depth=16), "larger than 256x192"),
        (encode_png(_depth(24, 32)), "aspect ratio"),
        (encode_png(_depth(32, 16)), "aspect ratio"),
        (png_header_only(32, 24, depth=16), "not a valid PNG"),  # header only: truncated
        (encode_png(_depth())[:-20], "not a valid PNG"),
        (_with_body(32, 24, _DEPTH_RAW[:-1], 16), "not a valid PNG"),  # short stream
        (b"\x89PNG\r\n\x1a\nxx", "not a valid PNG"),
        (png_header_only(32, 24, depth=16) + b"\0" * MAX_DEPTH_BYTES, "larger than 128KB"),
    ],
    ids=["8-bit", "rgb", "interlaced", "oversize", "wide", "tall", "portrait", "aspect",
         "truncated-header", "truncated", "short-stream", "garbled", "oversize-bytes"],
)  # fmt: skip
def test_depth_rejections(data: bytes, match: str) -> None:
    with pytest.raises(BundleValidationError, match=match):
        validate_depth(_image(), data)


def test_depth_bomb_stops_at_the_header_size() -> None:
    bomb = _with_body(32, 24, _DEPTH_RAW + bytes(50_000_000), 16)
    assert len(bomb) < MAX_DEPTH_BYTES
    with pytest.raises(BundleValidationError, match="not a valid PNG"):
        validate_depth(_image(), bomb)


@pytest.mark.parametrize(
    ("data", "match"),
    [
        (encode_png(np.full((24, 32), 3, dtype=np.uint8)), "other than 0, 1 and 2"),
        (encode_png(np.zeros((24, 31), dtype=np.uint8)), "do not match its depth map"),
        (encode_png(np.zeros((24, 32), dtype=np.uint16)), "8-bit grayscale"),
        (_with_body(32, 24, b"\x00" * (25 * 24), 8, interlace=1), "8-bit grayscale"),
        (png_header_only(32, 24) + b"\0" * MAX_CONFIDENCE_BYTES, "larger than 128KB"),
        (png_header_only(32, 24), "not a valid PNG"),
    ],
    ids=["level-3", "size", "16-bit", "interlaced", "oversize-bytes", "truncated"],
)
def test_confidence_rejections(data: bytes, match: str) -> None:
    with pytest.raises(BundleValidationError, match=match):
        validate_depth_confidence(_image(), data, (24, 32))


@pytest.mark.parametrize(
    ("data", "match"),
    [
        (encode_png(np.zeros((MASK_H, MASK_W + 1), dtype=np.uint8)), "do not match"),
        (encode_png(np.zeros((MASK_H, MASK_W), dtype=np.uint16)), "8-bit grayscale"),
        (png_header_only(MASK_W, MASK_H, color=2), "8-bit grayscale"),
        (png_header_only(MASK_W, MASK_H) + b"\0" * MAX_SWEEP_MASK_BYTES, "larger than 256KB"),
        (png_header_only(MASK_W, MASK_H), "not a valid PNG"),
    ],
    ids=["size", "16-bit", "rgb", "oversize-bytes", "truncated"],
)
def test_mask_rejections(data: bytes, match: str) -> None:
    with pytest.raises(BundleValidationError, match=match):
        validate_sweep_mask(_image(), data)
