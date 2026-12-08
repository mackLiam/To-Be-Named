"""Grayscale PNG writer for the corpus (the decoders live in reconstruct/png.py).

Non-interlaced, filter type 0, color type 0: exactly the formats bundle.py accepts
(8-bit masks and confidence maps, 16-bit big-endian depth in millimetres).
"""

from __future__ import annotations

import zlib

import numpy as np

SIGNATURE = b"\x89PNG\r\n\x1a\n"


def _chunk(kind: bytes, body: bytes) -> bytes:
    return len(body).to_bytes(4, "big") + kind + body + zlib.crc32(kind + body).to_bytes(4, "big")


def encode_gray(pixels: np.ndarray) -> bytes:
    """(h, w) uint8 -> 8-bit PNG, uint16 -> 16-bit PNG."""
    if pixels.ndim != 2 or pixels.dtype not in (np.uint8, np.uint16):
        raise ValueError("expected a 2D uint8 or uint16 array")
    h, w = pixels.shape
    depth = 16 if pixels.dtype == np.uint16 else 8
    samples = pixels.astype(">u2").view(np.uint8).reshape(h, -1) if depth == 16 else pixels
    raw = np.hstack([np.zeros((h, 1), dtype=np.uint8), samples]).tobytes()
    ihdr = w.to_bytes(4, "big") + h.to_bytes(4, "big") + bytes([depth, 0, 0, 0, 0])
    return (
        SIGNATURE
        + _chunk(b"IHDR", ihdr)
        + _chunk(b"IDAT", zlib.compress(raw, 9))
        + _chunk(b"IEND", b"")
    )
