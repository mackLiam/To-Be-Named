"""Capture v3 (sweep) bundles for the bundle and handler tests: capture.json and PNGs.

Test support only. Every case id in V3_REJECTIONS has a twin of the same name in
apps/app/src/lib/upload.test.ts (the TS validator must reject exactly these too).
"""

from __future__ import annotations

import zlib
from typing import Any

import numpy as np
from test_reconstruct_synthetic import camera_ring, capture_info

from forms_pipeline.reconstruct.bundle import matrix_from_column_major

SIGNATURE = b"\x89PNG\r\n\x1a\n"
MASK_W, MASK_H = 64, 48


def _chunk(kind: bytes, body: bytes) -> bytes:
    return len(body).to_bytes(4, "big") + kind + body + zlib.crc32(kind + body).to_bytes(4, "big")


def encode_png(pixels: np.ndarray, interlace: int = 0) -> bytes:
    """Grayscale PNG, filter type 0: uint8 -> 8-bit, uint16 -> 16-bit big-endian."""
    h, w = pixels.shape
    depth = 16 if pixels.dtype == np.uint16 else 8
    samples = pixels.astype(">u2").view(np.uint8).reshape(h, -1) if depth == 16 else pixels
    raw = np.hstack([np.zeros((h, 1), dtype=np.uint8), samples]).tobytes()
    ihdr = w.to_bytes(4, "big") + h.to_bytes(4, "big") + bytes([depth, 0, 0, 0, interlace])
    return (
        SIGNATURE
        + _chunk(b"IHDR", ihdr)
        + _chunk(b"IDAT", zlib.compress(raw, 6))
        + _chunk(b"IEND", b"")
    )


def png_header_only(width: int, height: int, depth: int = 8, color: int = 0) -> bytes:
    body = width.to_bytes(4, "big") + height.to_bytes(4, "big") + bytes([depth, color, 0, 0, 0])
    return SIGNATURE + _chunk(b"IHDR", body)


def _column_major(m: np.ndarray) -> list[float]:
    return [float(v) for v in m.T.ravel()]


def v3_image(
    i: int,
    c2w: np.ndarray,
    *,
    depth: bool = False,
    photo: bool = False,
    width: int = MASK_W,
    height: int = MASK_H,
    intrinsics: tuple[float, float, float, float] | None = None,
) -> dict[str, Any]:
    image_id = f"{i:03d}"
    png = f"{image_id}.png"
    return {
        "id": image_id,
        "photo": f"{image_id}.jpg" if photo else None,
        "mask": png,
        "depth": png if depth else None,
        "depth_confidence": png if depth else None,
        "timestamp": 12.0 + 0.1 * i,
        "camera_to_world": _column_major(c2w),
        "intrinsics": list(intrinsics or (50.0, 50.0, width / 2 - 0.5, height / 2 - 0.5)),
        "width": width,
        "height": height,
        "tracking": "normal",
        "sharpness": 182.5,
        "azimuth_rad": 1.31,
        "joints": {"knee": [32.0, 10.2, 0.81], "ankle": [30.4, 40.0, 0.77]},
    }


def v3_doc(count: int = 8, *, lidar: bool = False, depth: bool = False) -> dict[str, Any]:
    """A valid capture.json v3: depth on every image when depth (requires lidar)."""
    cams = camera_ring(count)
    return {
        "format": "forms.photo-capture",
        "version": 3,
        "method": "sweep",
        "device": {"model": "iPhone17,3", "os": "26.1", "lidar": lidar},
        "floor_y": -0.42,
        "capture": capture_info(),
        "images": [v3_image(i, cams[name], depth=depth) for i, name in enumerate(sorted(cams))],
    }


def pose(doc: dict[str, Any], i: int) -> np.ndarray:
    return matrix_from_column_major(doc["images"][i]["camera_to_world"])


def _set(path: tuple[Any, ...], value: Any):
    def mutate(doc: dict[str, Any]) -> None:
        target = doc
        for key in path[:-1]:
            target = target[key]
        target[path[-1]] = value

    return mutate


def _drop(path: tuple[Any, ...]):
    def mutate(doc: dict[str, Any]) -> None:
        target = doc
        for key in path[:-1]:
            target = target[key]
        del target[path[-1]]

    return mutate


def _image(field: str, value: Any, index: int = 1):
    return _set(("images", index, field), value)


def _both(*mutations):
    def mutate(doc: dict[str, Any]) -> None:
        for m in mutations:
            m(doc)

    return mutate


def _lidar_depth_on(index: int):
    return _both(_set(("device", "lidar"), True), _image("depth", f"{index:03d}.png", index))


_NON_RIGID = [1.0] * 16

# (case id, base doc kind, mutation). Base kinds: "plain" (no LiDAR) or "depth" (LiDAR,
# depth on every image). Mirror in upload.test.ts under the same ids.
V3_REJECTIONS: list[tuple[str, str, Any]] = [
    ("method-missing", "plain", _drop(("method",))),
    ("method-silhouette", "plain", _set(("method",), "silhouette")),
    ("leg-field", "plain", _set(("leg",), "L")),
    ("unknown-top-field", "plain", _set(("station",), "front")),
    ("floor-missing", "plain", _drop(("floor_y",))),
    ("floor-string", "plain", _set(("floor_y",), "0")),
    ("floor-bool", "plain", _set(("floor_y",), True)),
    ("capture-missing", "plain", _drop(("capture",))),
    ("capture-key-missing", "plain", _drop(("capture", "coverage"))),
    ("capture-mode", "plain", _set(("capture", "mode"), "tripod")),
    ("device-missing", "plain", _drop(("device",))),
    ("device-extra-key", "plain", _set(("device", "name"), "x")),
    ("device-lidar-missing", "plain", _drop(("device", "lidar"))),
    ("device-lidar-string", "plain", _set(("device", "lidar"), "true")),
    ("device-model-empty", "plain", _set(("device", "model"), "")),
    ("device-model-space", "plain", _set(("device", "model"), "iPhone 17")),
    ("device-model-long", "plain", _set(("device", "model"), "i" * 65)),
    ("device-os-prefixed", "plain", _set(("device", "os"), "iOS 26.1")),
    ("device-os-four-parts", "plain", _set(("device", "os"), "26.1.2.3")),
    ("images-not-list", "plain", _set(("images",), {})),
    ("image-not-object", "plain", _set(("images", 1), "001")),
    ("image-key-missing", "plain", _drop(("images", 1, "sharpness"))),
    ("image-station-field", "plain", _image("station", "sweep_01")),
    ("image-file-field", "plain", _image("file", "001.jpg")),
    ("id-short", "plain", _image("id", "1")),
    ("id-letters", "plain", _image("id", "abc")),
    ("id-number", "plain", _image("id", 1)),
    ("id-duplicate", "plain", _both(_image("id", "000"), _image("mask", "000.png"))),
    ("mask-null", "plain", _image("mask", None)),
    ("mask-other-id", "plain", _image("mask", "002.png")),
    ("mask-traversal", "plain", _image("mask", "../001.png")),
    ("photo-png", "plain", _image("photo", "001.png")),
    ("photo-other-id", "plain", _image("photo", "002.jpg")),
    ("depth-without-lidar", "plain", _both(_image("depth", "001.png"),
                                           _image("depth_confidence", "001.png"))),
    ("depth-name", "depth", _image("depth", "001.jpg")),
    ("depth-other-id", "depth", _image("depth", "002.png")),
    ("confidence-name", "depth", _image("depth_confidence", "conf.png")),
    ("depth-without-confidence", "depth", _image("depth_confidence", None)),
    ("confidence-without-depth", "depth", _image("depth", None)),
    ("timestamp-null", "plain", _image("timestamp", None)),
    ("timestamp-nan", "plain", _image("timestamp", float("nan"))),
    ("pose-short", "plain", _image("camera_to_world", [0.0] * 15)),
    ("pose-not-rigid", "plain", _image("camera_to_world", _NON_RIGID)),
    ("intrinsics-zero-fx", "plain", _image("intrinsics", [0.0, 50.0, 32.0, 24.0])),
    ("intrinsics-short", "plain", _image("intrinsics", [50.0, 50.0])),
    ("width-zero", "plain", _image("width", 0)),
    ("width-over-1024", "plain", _image("width", 1025)),
    ("height-fraction", "plain", _image("height", 48.5)),
    ("tracking-number", "plain", _image("tracking", 3)),
    ("tracking-long", "plain", _image("tracking", "x" * 33)),
    ("sharpness-negative", "plain", _image("sharpness", -1.0)),
    ("sharpness-string", "plain", _image("sharpness", "high")),
    ("azimuth-null", "plain", _image("azimuth_rad", None)),
    ("joints-list", "plain", _image("joints", [])),
    ("joints-missing-ankle", "plain", _image("joints", {"knee": None})),
    ("joints-hip", "plain", _image("joints", {"knee": None, "ankle": None, "hip": None})),
    ("joint-short", "plain", _image("joints", {"knee": [1.0, 2.0], "ankle": None})),
    ("joint-u-at-width", "plain", _image("joints", {"knee": [64.0, 2.0, 0.5], "ankle": None})),
    ("joint-v-negative", "plain", _image("joints", {"knee": [1.0, -1.0, 0.5], "ankle": None})),
    ("joint-confidence", "plain", _image("joints", {"knee": [1.0, 2.0, 1.5], "ankle": None})),
    ("joint-bool", "plain", _image("joints", {"knee": [1.0, True, 0.5], "ankle": None})),
]  # fmt: skip

# Valid variants (case id, mutation applied to the "plain" doc), mirrored in TS too.
V3_ACCEPTED: list[tuple[str, Any]] = [
    ("floor-null", _set(("floor_y",), None)),
    ("photo-consented", _image("photo", "001.jpg")),
    ("joints-null", _image("joints", None)),
    ("joints-both-null", _image("joints", {"knee": None, "ankle": None})),
    ("lidar-without-depth", _set(("device", "lidar"), True)),
    ("lidar-some-depth", _both(_lidar_depth_on(1), _image("depth_confidence", "001.png"))),
    ("tracking-limited", _image("tracking", "limited")),
    ("os-major-only", _set(("device", "os"), "26")),
    ("model-simulator", _set(("device", "model"), "arm64")),
]


def mutated(kind: str, mutate: Any) -> dict[str, Any]:
    doc = v3_doc(lidar=kind == "depth", depth=kind == "depth")
    mutate(doc)
    return doc
