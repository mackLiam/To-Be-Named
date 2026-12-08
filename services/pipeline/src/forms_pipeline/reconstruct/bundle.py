"""Parse and validate an uploaded photo-capture bundle (capture.json + NNN.jpg [+ NNN.png]).

The client is untrusted: every cap in the capture contract is enforced here,
server-side, whatever the app claims to have checked. JPEG dimensions are read
from the file's own SOF header and mask dimensions from the PNG's IHDR, never
from capture.json.

Version 1 is the 3D photo capture (photogrammetry). Version 2, method
"silhouette", is 4..12 station photos, each with an 8-bit grayscale leg mask.

Sweep spike (docs/SCAN-V3-PLAN.md Phase 0.5): the same v2 bundle with stations
named sweep_NN instead of the five fixed ones, up to 24 photos. Accepted only
when the caller passes sweep_enabled (Settings.sweep_capture_enabled, default
off); a bundle never mixes the two kinds.

Version 3, method "sweep" (docs/SCAN-V3-PLAN.md 5.5, the frozen contract), is
8..36 keyframes of a continuous sweep: per keyframe a leg mask, optionally a
consented photo and, on LiDAR phones, an ARKit depth map plus its confidence map.
Accepted only with sweep_enabled, like the v2 sweep. Choices the contract leaves
open, pinned here and mirrored in apps/app/src/lib/upload.ts:
- Every top-level, device and image key is required and no other key is allowed
  (so a stray "leg" is rejected); photo, depth, depth_confidence and joints may be
  null, and joints, when not null, has exactly knee and ankle.
- device.model is 1..64 of [A-Za-z0-9,._-] starting alphanumeric (utsname machine,
  e.g. iPhone17,3); device.os is 1 to 3 dot-separated groups of 1..3 digits
  (systemVersion, e.g. 26.1).
- depth and depth_confidence are both null or both <id>.png; non-null only when
  device.lidar is true.
- Masks are at most 1024 px on the long side (SCAN-V3-PLAN.md 5.4).
- The 16 MB whole-bundle cap counts what the server downloads (capture.json,
  masks, depth and confidence maps); the server never downloads v3 photos.
"""

from __future__ import annotations

import json
import math
import re
from dataclasses import dataclass
from typing import Any

import numpy as np

from forms_pipeline.reconstruct import BundleValidationError
from forms_pipeline.reconstruct.png import (
    COLOR_GRAYSCALE,
    PngHeader,
    decode_gray8,
    decode_gray16,
    png_header,
)

FORMAT = "forms.photo-capture"
VERSION = 1
MIN_IMAGES = 20
MAX_IMAGES = 120
MAX_CAPTURE_JSON_BYTES = 1024 * 1024
MAX_JPEG_BYTES = 2 * 1024 * 1024
MAX_IMAGE_SIDE_PX = 2048
FILE_NAME_RE = re.compile(r"^\d{3}\.jpg$")
MASK_NAME_RE = re.compile(r"^\d{3}\.png$")
VERSION_SILHOUETTE = 2
METHOD_PHOTOGRAMMETRY = "photogrammetry"
METHOD_SILHOUETTE = "silhouette"
# The app allows finishing with 4 (front plus one station each side); the
# silhouette quality gates (views, azimuth span) are the real coverage check.
MIN_SILHOUETTE_IMAGES = 4
MAX_SILHOUETTE_IMAGES = 12
MAX_SWEEP_IMAGES = 24
MAX_PNG_BYTES = 1024 * 1024
STATIONS = frozenset({"front", "front_inner", "inner", "front_outer", "outer"})
SWEEP_STATION_RE = re.compile(r"^sweep_\d{2}$")
JOINT_NAMES = frozenset({"knee", "ankle"})

Joint = tuple[float, float, float]  # u, v (written-image pixels), confidence 0..1
CAPTURE_MODES = frozenset({"solo", "helper"})
_CAPTURE_KEYS = frozenset(
    {"mode", "anchor_world", "front_azimuth_rad", "coverage", "finished_early"}
)

_RESCAN = "Please rescan."

VERSION_SWEEP = 3
METHOD_SWEEP = "sweep"
MIN_SWEEP_V3_IMAGES = 8
MAX_SWEEP_V3_IMAGES = 36
MAX_SWEEP_MASK_SIDE_PX = 1024
MAX_SWEEP_MASK_BYTES = 256 * 1024
MAX_DEPTH_BYTES = 128 * 1024
MAX_CONFIDENCE_BYTES = 128 * 1024
MAX_SWEEP_BUNDLE_BYTES = 16 * 1024 * 1024
# ARKit sceneDepth on every LiDAR iPhone to date, landscape sensor orientation.
MAX_DEPTH_WIDTH, MAX_DEPTH_HEIGHT = 256, 192
# The depth map and the mask share the camera's field of view, so their x and y
# scale factors agree up to the rounding of a downscaled mask's size.
DEPTH_ASPECT_TOLERANCE = 0.02
CONFIDENCE_MAX_LEVEL = 2  # ARConfidenceLevel high
ID_RE = re.compile(r"^[0-9]{3}$")  # ASCII digits only, as the TS validator
DEVICE_MODEL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9,._-]{0,63}$")
DEVICE_OS_RE = re.compile(r"^[0-9]{1,3}(\.[0-9]{1,3}){0,2}$")
_V3_KEYS = frozenset({"format", "version", "method", "device", "floor_y", "capture", "images"})
_V3_DEVICE_KEYS = frozenset({"model", "os", "lidar"})
_V3_IMAGE_KEYS = frozenset(
    {
        "id",
        "photo",
        "mask",
        "depth",
        "depth_confidence",
        "timestamp",
        "camera_to_world",
        "intrinsics",
        "width",
        "height",
        "tracking",
        "sharpness",
        "azimuth_rad",
        "joints",
    }
)


@dataclass(frozen=True)
class CaptureImage:
    file: str
    camera_to_world: np.ndarray  # 4x4, meters, ARKit world (gravity -Y)
    intrinsics: tuple[float, float, float, float]
    width: int
    height: int
    tracking: str
    mask: str | None = None  # v2 only: NNN.png with the same stem as file
    station: str | None = None  # v2 only
    joints: dict[str, Joint | None] | None = None  # v2 only, optional


@dataclass(frozen=True)
class CaptureInfo:
    """Capture v2 metadata. anchor_world is ARKit world meters, same frame as camera_to_world."""

    mode: str
    anchor_world: tuple[float, float, float]
    front_azimuth_rad: float
    coverage: float  # client-reported, untrusted, recorded only
    finished_early: bool


@dataclass(frozen=True)
class CaptureBundle:
    images: tuple[CaptureImage, ...]
    capture: CaptureInfo | None = None  # None: legacy (pre-v2) capture
    method: str = METHOD_PHOTOGRAMMETRY
    floor_y: float | None = None  # v2 only: ARKit world meters

    def camera_to_world_by_file(self) -> dict[str, np.ndarray]:
        return {img.file: img.camera_to_world for img in self.images}


@dataclass(frozen=True)
class SweepImage:
    """A capture v3 keyframe. width, height, intrinsics and joints refer to the mask."""

    id: str
    mask: str  # <id>.png under masks/
    photo: str | None  # <id>.jpg under images/, consented uploads only; never read here
    depth: str | None  # <id>.png under depth/: 16-bit unsigned millimetres
    depth_confidence: str | None  # <id>.png under depth_conf/: 8-bit ARConfidenceLevel
    timestamp: float
    camera_to_world: np.ndarray  # 4x4, meters, ARKit world (gravity -Y)
    intrinsics: tuple[float, float, float, float]
    width: int
    height: int
    tracking: str
    sharpness: float  # client-reported, recorded only
    azimuth_rad: float  # advisory: the server derives azimuth from the pose
    joints: dict[str, Joint | None] | None


@dataclass(frozen=True)
class SweepBundle:
    images: tuple[SweepImage, ...]
    capture: CaptureInfo
    floor_y: float | None  # ARKit world meters
    lidar: bool
    method: str = METHOD_SWEEP

    def depth_count(self) -> int:
        return sum(img.depth is not None for img in self.images)


def _fail(reason: str) -> BundleValidationError:
    return BundleValidationError(f"Photo capture upload is invalid: {reason}. {_RESCAN}")


def _is_number(v: Any) -> bool:
    return isinstance(v, int | float) and not isinstance(v, bool) and math.isfinite(v)


def _is_int(v: Any) -> bool:
    return isinstance(v, int) and not isinstance(v, bool)


def matrix_from_column_major(values: list[float]) -> np.ndarray:
    """16 column-major numbers -> 4x4 matrix (ARKit and RealityKit both use this order)."""
    return np.asarray(values, dtype=np.float64).reshape(4, 4).T


def _parse_image(i: int, raw: Any, silhouette: bool, sweep: bool = False) -> CaptureImage:
    if not isinstance(raw, dict):
        raise _fail(f"image entry {i} is not an object")
    name = raw.get("file")
    if not isinstance(name, str) or not FILE_NAME_RE.fullmatch(name):
        raise _fail(f"image entry {i} has an invalid file name")
    if not _is_number(raw.get("timestamp")):
        raise _fail(f"{name} has an invalid timestamp")
    matrix = _parse_pose(name, raw)

    intr = raw.get("intrinsics")
    if not isinstance(intr, list) or len(intr) != 4 or not all(_is_number(v) for v in intr):
        raise _fail(f"{name} has invalid intrinsics")
    if intr[0] <= 0 or intr[1] <= 0:
        raise _fail(f"{name} has invalid intrinsics")

    width, height = raw.get("width"), raw.get("height")
    if not (_is_int(width) and _is_int(height)) or width <= 0 or height <= 0:
        raise _fail(f"{name} has invalid dimensions")
    if max(width, height) > MAX_IMAGE_SIDE_PX:
        raise _fail(f"{name} is larger than {MAX_IMAGE_SIDE_PX}px")

    tracking = raw.get("tracking")
    if not isinstance(tracking, str) or len(tracking) > 32:
        raise _fail(f"{name} has an invalid tracking state")

    mask = station = joints = None
    if silhouette:
        mask, station = raw.get("mask"), raw.get("station")
        if not isinstance(mask, str) or not MASK_NAME_RE.fullmatch(mask) or mask[:3] != name[:3]:
            raise _fail(f"{name} has an invalid mask file name")
        valid = SWEEP_STATION_RE.fullmatch if sweep else STATIONS.__contains__
        if not isinstance(station, str) or not valid(station):
            raise _fail(f"{name} has an invalid station")
        joints = _parse_joints(name, raw.get("joints"), width, height)

    return CaptureImage(
        file=name,
        camera_to_world=matrix,
        intrinsics=(float(intr[0]), float(intr[1]), float(intr[2]), float(intr[3])),
        width=width,
        height=height,
        tracking=tracking,
        mask=mask,
        station=station,
        joints=joints,
    )


def _parse_joints(
    name: str, raw: Any, width: int, height: int, exact: bool = False
) -> dict[str, Joint | None] | None:
    if raw is None:
        return None
    if not isinstance(raw, dict) or not set(raw) <= JOINT_NAMES:
        raise _fail(f"{name} has invalid joints")
    if exact and set(raw) != JOINT_NAMES:
        raise _fail(f"{name} has invalid joints")
    joints: dict[str, Joint | None] = {}
    for joint, value in raw.items():
        if value is None:
            joints[joint] = None
            continue
        if not isinstance(value, list) or len(value) != 3 or not all(_is_number(v) for v in value):
            raise _fail(f"{name} has an invalid {joint} joint")
        u, v, confidence = (float(x) for x in value)
        if not (0.0 <= u < width and 0.0 <= v < height and 0.0 <= confidence <= 1.0):
            raise _fail(f"{name} has an invalid {joint} joint")
        joints[joint] = (u, v, confidence)
    return joints


def _parse_capture_info(raw: Any) -> CaptureInfo:
    if not isinstance(raw, dict):
        raise _fail("capture info is not an object")
    if set(raw) != _CAPTURE_KEYS:
        raise _fail("capture info has missing or unknown fields")
    mode = raw["mode"]
    if not isinstance(mode, str) or mode not in CAPTURE_MODES:
        raise _fail("capture info has an invalid mode")
    anchor = raw["anchor_world"]
    if not isinstance(anchor, list) or len(anchor) != 3 or not all(_is_number(v) for v in anchor):
        raise _fail("capture info has an invalid anchor")
    if not _is_number(raw["front_azimuth_rad"]):
        raise _fail("capture info has an invalid front azimuth")
    coverage = raw["coverage"]
    if not _is_number(coverage) or not 0.0 <= coverage <= 1.0:
        raise _fail("capture info has an invalid coverage")
    if not isinstance(raw["finished_early"], bool):
        raise _fail("capture info has an invalid finished_early")
    return CaptureInfo(
        mode=mode,
        anchor_world=(float(anchor[0]), float(anchor[1]), float(anchor[2])),
        front_azimuth_rad=float(raw["front_azimuth_rad"]),
        coverage=float(coverage),
        finished_early=raw["finished_early"],
    )


def _is_sweep(raw_images: list[Any], sweep_enabled: bool) -> bool:
    """Whether a v2 image list is a sweep. Mixed kinds and a sweep with the flag off
    are rejected; malformed entries are left to _parse_image."""
    stations = [
        raw.get("station")
        for raw in raw_images
        if isinstance(raw, dict) and isinstance(raw.get("station"), str)
    ]
    sweep = [s for s in stations if SWEEP_STATION_RE.fullmatch(s)]
    if not sweep:
        return False
    if not sweep_enabled:
        raise _fail("sweep capture is not enabled")
    if len(sweep) != len(stations):
        raise _fail("capture mixes sweep and station photos")
    if len(set(sweep)) != len(sweep):
        raise _fail("duplicate sweep stations")
    return True


def _parse_pose(name: str, raw: dict[str, Any]) -> np.ndarray:
    c2w = raw.get("camera_to_world")
    if not isinstance(c2w, list) or len(c2w) != 16 or not all(_is_number(v) for v in c2w):
        raise _fail(f"{name} has an invalid camera_to_world")
    matrix = matrix_from_column_major(c2w)
    if not np.allclose(matrix[3], [0.0, 0.0, 0.0, 1.0], atol=1e-4):
        raise _fail(f"{name} camera_to_world is not a rigid transform")
    return matrix


def _parse_sweep_image(i: int, raw: Any, lidar: bool) -> SweepImage:
    if not isinstance(raw, dict):
        raise _fail(f"image entry {i} is not an object")
    if set(raw) != _V3_IMAGE_KEYS:
        raise _fail(f"image entry {i} has missing or unknown fields")
    image_id = raw["id"]
    if not isinstance(image_id, str) or not ID_RE.fullmatch(image_id):
        raise _fail(f"image entry {i} has an invalid id")
    name = f"image {image_id}"
    png = f"{image_id}.png"
    if raw["mask"] != png:
        raise _fail(f"{name} has an invalid mask file name")
    photo = raw["photo"]
    if photo is not None and photo != f"{image_id}.jpg":
        raise _fail(f"{name} has an invalid photo file name")
    depth, conf = raw["depth"], raw["depth_confidence"]
    if depth is not None and depth != png:
        raise _fail(f"{name} has an invalid depth file name")
    if conf is not None and conf != png:
        raise _fail(f"{name} has an invalid depth confidence file name")
    if (depth is None) != (conf is None):
        raise _fail(f"{name} must have both depth and depth confidence, or neither")
    if depth is not None and not lidar:
        raise _fail(f"{name} has depth but the device has no LiDAR")
    if not _is_number(raw["timestamp"]):
        raise _fail(f"{name} has an invalid timestamp")
    matrix = _parse_pose(name, raw)

    intr = raw["intrinsics"]
    if not isinstance(intr, list) or len(intr) != 4 or not all(_is_number(v) for v in intr):
        raise _fail(f"{name} has invalid intrinsics")
    if intr[0] <= 0 or intr[1] <= 0:
        raise _fail(f"{name} has invalid intrinsics")
    width, height = raw["width"], raw["height"]
    if not (_is_int(width) and _is_int(height)) or width <= 0 or height <= 0:
        raise _fail(f"{name} has invalid dimensions")
    if max(width, height) > MAX_SWEEP_MASK_SIDE_PX:
        raise _fail(f"{name} is larger than {MAX_SWEEP_MASK_SIDE_PX}px")
    tracking = raw["tracking"]
    if not isinstance(tracking, str) or len(tracking) > 32:
        raise _fail(f"{name} has an invalid tracking state")
    sharpness = raw["sharpness"]
    if not _is_number(sharpness) or sharpness < 0:
        raise _fail(f"{name} has an invalid sharpness")
    if not _is_number(raw["azimuth_rad"]):
        raise _fail(f"{name} has an invalid azimuth")
    joints = _parse_joints(name, raw["joints"], width, height, exact=True)

    return SweepImage(
        id=image_id,
        mask=png,
        photo=photo,
        depth=depth,
        depth_confidence=conf,
        timestamp=float(raw["timestamp"]),
        camera_to_world=matrix,
        intrinsics=(float(intr[0]), float(intr[1]), float(intr[2]), float(intr[3])),
        width=width,
        height=height,
        tracking=tracking,
        sharpness=float(sharpness),
        azimuth_rad=float(raw["azimuth_rad"]),
        joints=joints,
    )


def _parse_sweep(doc: dict[str, Any], sweep_enabled: bool) -> SweepBundle:
    if not sweep_enabled:
        raise _fail("sweep capture is not enabled")
    if doc.get("method") != METHOD_SWEEP:
        raise _fail("unsupported capture method")
    if set(doc) != _V3_KEYS:
        raise _fail("capture.json has missing or unknown fields")
    device = doc["device"]
    if not isinstance(device, dict) or set(device) != _V3_DEVICE_KEYS:
        raise _fail("device info has missing or unknown fields")
    model, os_version, lidar = device["model"], device["os"], device["lidar"]
    if not isinstance(model, str) or not DEVICE_MODEL_RE.fullmatch(model):
        raise _fail("invalid device model")
    if not isinstance(os_version, str) or not DEVICE_OS_RE.fullmatch(os_version):
        raise _fail("invalid device os")
    if not isinstance(lidar, bool):
        raise _fail("invalid device lidar flag")
    floor_y = doc["floor_y"]
    if floor_y is not None and not _is_number(floor_y):
        raise _fail("invalid floor height")
    capture = _parse_capture_info(doc["capture"])

    raw_images = doc["images"]
    if not isinstance(raw_images, list):
        raise _fail("missing image list")
    lo, hi = MIN_SWEEP_V3_IMAGES, MAX_SWEEP_V3_IMAGES
    if not lo <= len(raw_images) <= hi:
        raise _fail(f"expected {lo} to {hi} photos, got {len(raw_images)}")
    images = tuple(_parse_sweep_image(i, raw, lidar) for i, raw in enumerate(raw_images))
    if len({img.id for img in images}) != len(images):
        raise _fail("duplicate image ids")
    return SweepBundle(
        images=images,
        capture=capture,
        floor_y=None if floor_y is None else float(floor_y),
        lidar=lidar,
    )


def parse_capture(data: bytes, *, sweep_enabled: bool = False) -> CaptureBundle | SweepBundle:
    """Validate capture.json bytes against the forms.photo-capture v1, v2 or v3 contract.

    sweep_enabled (Settings.sweep_capture_enabled) admits v2 sweep bundles and v3.
    """
    if len(data) > MAX_CAPTURE_JSON_BYTES:
        raise _fail("capture.json is too large")
    try:
        doc = json.loads(data)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise _fail("capture.json is not valid JSON") from exc
    if not isinstance(doc, dict):
        raise _fail("capture.json is not an object")
    if doc.get("format") != FORMAT:
        raise _fail("unknown capture format")
    version = doc.get("version")
    if _is_int(version) and version == VERSION_SWEEP:
        return _parse_sweep(doc, sweep_enabled)
    if not _is_int(version) or version not in (VERSION, VERSION_SILHOUETTE):
        raise _fail("unsupported capture version")
    silhouette = version == VERSION_SILHOUETTE
    if silhouette and doc.get("method") != METHOD_SILHOUETTE:
        raise _fail("unsupported capture method")
    device = doc.get("device")
    if not isinstance(device, dict) or not all(
        isinstance(device.get(k), str) for k in ("model", "os")
    ):
        raise _fail("missing device info")

    raw_images = doc.get("images")
    if not isinstance(raw_images, list):
        raise _fail("missing image list")
    sweep = silhouette and _is_sweep(raw_images, sweep_enabled)
    if sweep:
        lo, hi = MIN_SILHOUETTE_IMAGES, MAX_SWEEP_IMAGES
    elif silhouette:
        lo, hi = MIN_SILHOUETTE_IMAGES, MAX_SILHOUETTE_IMAGES
    else:
        lo, hi = MIN_IMAGES, MAX_IMAGES
    if not lo <= len(raw_images) <= hi:
        raise _fail(f"expected {lo} to {hi} photos, got {len(raw_images)}")

    images = tuple(_parse_image(i, raw, silhouette, sweep) for i, raw in enumerate(raw_images))
    if len({img.file for img in images}) != len(images):
        raise _fail("duplicate image file names")
    if not silhouette:
        capture = _parse_capture_info(doc["capture"]) if "capture" in doc else None
        return CaptureBundle(images=images, capture=capture)

    if "capture" not in doc:
        raise _fail("missing capture info")
    if "floor_y" not in doc:
        raise _fail("missing floor height")
    floor_y = doc["floor_y"]
    if floor_y is not None and not _is_number(floor_y):
        raise _fail("invalid floor height")
    return CaptureBundle(
        images=images,
        capture=_parse_capture_info(doc["capture"]),
        method=METHOD_SILHOUETTE,
        floor_y=None if floor_y is None else float(floor_y),
    )


# SOF0..SOF15 carry frame dimensions; C4 (DHT), C8 (JPG ext) and CC (DAC) do not.
_SOF_MARKERS = frozenset(range(0xC0, 0xD0)) - {0xC4, 0xC8, 0xCC}
# Markers with no length field.
_STANDALONE_MARKERS = frozenset({0x01, *range(0xD0, 0xD8)})


def jpeg_dimensions(data: bytes) -> tuple[int, int]:
    """(width, height) from the first SOF segment. Raises BundleValidationError."""
    if data[:2] != b"\xff\xd8":
        raise _fail("a photo is not a JPEG")
    pos, n = 2, len(data)
    while pos < n:
        if data[pos] != 0xFF:
            raise _fail("a photo is a corrupt JPEG")
        while pos < n and data[pos] == 0xFF:  # fill bytes
            pos += 1
        if pos >= n:
            break
        marker = data[pos]
        pos += 1
        if marker in _STANDALONE_MARKERS:
            continue
        if marker in (0xD9, 0xDA):  # EOI or SOS before any frame header
            break
        if pos + 2 > n:
            break
        length = int.from_bytes(data[pos : pos + 2], "big")
        if length < 2 or pos + length > n:
            break
        if marker in _SOF_MARKERS:
            if length < 7:
                break
            height = int.from_bytes(data[pos + 3 : pos + 5], "big")
            width = int.from_bytes(data[pos + 5 : pos + 7], "big")
            if width == 0 or height == 0:
                break
            return width, height
        pos += length
    raise _fail("a photo is a corrupt JPEG")


def validate_jpeg(image: CaptureImage, data: bytes) -> None:
    """Byte cap, real JPEG header, real dimensions within cap and matching capture.json.

    Run before validate_mask: the mask check relies on image.width/height having
    been confirmed against the JPEG's own header here.
    """
    if len(data) > MAX_JPEG_BYTES:
        raise _fail(f"{image.file} is larger than {MAX_JPEG_BYTES // (1024 * 1024)}MB")
    width, height = jpeg_dimensions(data)
    if max(width, height) > MAX_IMAGE_SIDE_PX:
        raise _fail(f"{image.file} is larger than {MAX_IMAGE_SIDE_PX}px")
    if (width, height) != (image.width, image.height):
        raise _fail(f"{image.file} dimensions do not match capture.json")


def validate_mask(image: CaptureImage, data: bytes) -> np.ndarray:
    """Byte cap, real PNG header matching the (already validated) JPEG size, decoded pixels."""
    name = image.mask or "a mask"
    if len(data) > MAX_PNG_BYTES:
        raise _fail(f"{name} is larger than {MAX_PNG_BYTES // (1024 * 1024)}MB")
    try:
        header = png_header(data)
    except ValueError as exc:
        raise _fail(f"{name} is not a valid PNG") from exc
    if (header.width, header.height) != (image.width, image.height):
        raise _fail(f"{name} dimensions do not match its photo")
    if header.bit_depth != 8 or header.color_type != COLOR_GRAYSCALE or header.interlace != 0:
        raise _fail(f"{name} is not an 8-bit grayscale PNG")
    try:
        return decode_gray8(data)
    except ValueError as exc:
        raise _fail(f"{name} is not a valid PNG") from exc


# --- capture v3 files ---------------------------------------------------------------------


def check_sweep_bundle_size(total_bytes: int) -> None:
    """The whole-bundle cap over the bytes downloaded so far."""
    if total_bytes > MAX_SWEEP_BUNDLE_BYTES:
        raise _fail(f"the upload is larger than {MAX_SWEEP_BUNDLE_BYTES // (1024 * 1024)}MB")


def _gray_header(name: str, data: bytes, max_bytes: int, bit_depth: int) -> PngHeader:
    """Byte cap, then a real PNG header of the given grayscale bit depth, before decoding."""
    if len(data) > max_bytes:
        raise _fail(f"{name} is larger than {max_bytes // 1024}KB")
    try:
        header = png_header(data)
    except ValueError as exc:
        raise _fail(f"{name} is not a valid PNG") from exc
    if (
        header.bit_depth != bit_depth
        or header.color_type != COLOR_GRAYSCALE
        or header.interlace != 0
    ):
        raise _fail(f"{name} is not a {bit_depth}-bit grayscale non-interlaced PNG")
    return header


def validate_sweep_mask(image: SweepImage, data: bytes) -> np.ndarray:
    """(height, width) uint8 mask; its header must match the size capture.json declares."""
    name = f"mask {image.mask}"
    header = _gray_header(name, data, MAX_SWEEP_MASK_BYTES, 8)
    if (header.width, header.height) != (image.width, image.height):
        raise _fail(f"{name} dimensions do not match capture.json")
    try:
        return decode_gray8(data)
    except ValueError as exc:
        raise _fail(f"{name} is not a valid PNG") from exc


def validate_depth(image: SweepImage, data: bytes) -> np.ndarray:
    """(h, w) uint16 depth in millimetres, at most MAX_DEPTH_WIDTH x MAX_DEPTH_HEIGHT and
    with the mask's aspect ratio (the depth intrinsics are the mask's, rescaled)."""
    name = f"depth map {image.depth}"
    header = _gray_header(name, data, MAX_DEPTH_BYTES, 16)
    w, h = header.width, header.height
    if w > MAX_DEPTH_WIDTH or h > MAX_DEPTH_HEIGHT:
        raise _fail(f"{name} is larger than {MAX_DEPTH_WIDTH}x{MAX_DEPTH_HEIGHT}")
    sx, sy = w / image.width, h / image.height
    if abs(sx - sy) > DEPTH_ASPECT_TOLERANCE * max(sx, sy):
        raise _fail(f"{name} does not have the mask's aspect ratio")
    try:
        return decode_gray16(data)
    except ValueError as exc:
        raise _fail(f"{name} is not a valid PNG") from exc


def validate_depth_confidence(image: SweepImage, data: bytes, shape: tuple[int, int]) -> np.ndarray:
    """(h, w) uint8 ARConfidenceLevel 0/1/2, the same (h, w) as the validated depth map."""
    name = f"depth confidence map {image.depth_confidence}"
    header = _gray_header(name, data, MAX_CONFIDENCE_BYTES, 8)
    if (header.height, header.width) != shape:
        raise _fail(f"{name} dimensions do not match its depth map")
    try:
        conf = decode_gray8(data)
    except ValueError as exc:
        raise _fail(f"{name} is not a valid PNG") from exc
    if int(conf.max()) > CONFIDENCE_MAX_LEVEL:
        raise _fail(f"{name} has values other than 0, 1 and 2")
    return conf
