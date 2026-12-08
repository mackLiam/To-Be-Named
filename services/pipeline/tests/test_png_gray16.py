"""16-bit grayscale PNGs (LiDAR depth maps): every filter type, two bytes per pixel."""

from __future__ import annotations

import zlib

import numpy as np
import pytest
from test_silhouette_png import _chunk, _ihdr, _paeth

from forms_pipeline.reconstruct.png import SIGNATURE, decode_gray8, decode_gray16, png_header


def _filter_row(kind: int, row: list[int], prev: list[int], bpp: int) -> list[int]:
    """Forward PNG filter on bytes (the encoder side), written independently of the decoder."""
    out = []
    for i, x in enumerate(row):
        a = row[i - bpp] if i >= bpp else 0
        b = prev[i]
        c = prev[i - bpp] if i >= bpp else 0
        pred = [0, a, b, (a + b) // 2, _paeth(a, b, c)][kind]
        out.append((x - pred) % 256)
    return out


def encode16(pixels: np.ndarray, filters: list[int], split_idat: int = 1, **ihdr) -> bytes:
    h, w = pixels.shape
    rows = pixels.astype(">u2").view(np.uint8).reshape(h, 2 * w)
    raw = bytearray()
    prev = [0] * (2 * w)
    for y in range(h):
        row = rows[y].tolist()
        kind = filters[y % len(filters)]
        raw.append(kind)
        raw.extend(_filter_row(kind, row, prev, 2))
        prev = row
    data = zlib.compress(bytes(raw))
    step = -(-len(data) // split_idat)
    idats = b"".join(_chunk(b"IDAT", data[i : i + step]) for i in range(0, len(data), step))
    return SIGNATURE + _ihdr(w, h, **({"depth": 16} | ihdr)) + idats + _chunk(b"IEND", b"")


@pytest.fixture
def depth_mm() -> np.ndarray:
    pixels = np.random.default_rng(0).integers(0, 65536, (9, 13), dtype=np.uint16)
    pixels[0, :3] = (0, 255, 65535)  # byte carries in both lanes
    return pixels


@pytest.mark.parametrize("kind", [0, 1, 2, 3, 4], ids=["none", "sub", "up", "average", "paeth"])
def test_each_filter_type_round_trips(depth_mm: np.ndarray, kind: int) -> None:
    decoded = decode_gray16(encode16(depth_mm, [kind]))
    assert decoded.dtype == np.uint16
    assert np.array_equal(decoded, depth_mm)


def test_mixed_filters_and_split_idat_round_trip(depth_mm: np.ndarray) -> None:
    assert np.array_equal(
        decode_gray16(encode16(depth_mm, [4, 0, 3, 1, 2], split_idat=3)), depth_mm
    )


def test_smooth_depth_round_trips() -> None:
    depth = (400 + np.add.outer(np.arange(192), np.arange(256))).astype(np.uint16)
    depth[:, :40] = 0  # no data
    assert np.array_equal(decode_gray16(encode16(depth, [1, 2, 3, 4])), depth)


def test_header_reports_16_bit() -> None:
    header = png_header(encode16(np.zeros((3, 5), dtype=np.uint16), [0]))
    assert (header.width, header.height, header.bit_depth) == (5, 3, 16)


@pytest.mark.parametrize(
    "ihdr", [{"depth": 8}, {"color": 2}, {"interlace": 1}], ids=["8-bit", "rgb", "interlaced"]
)
def test_unsupported_formats_are_rejected(depth_mm: np.ndarray, ihdr: dict) -> None:
    with pytest.raises(ValueError, match="16-bit grayscale"):
        decode_gray16(encode16(depth_mm, [0], **ihdr))


def test_8_bit_decoder_rejects_16_bit(depth_mm: np.ndarray) -> None:
    with pytest.raises(ValueError, match="8-bit grayscale"):
        decode_gray8(encode16(depth_mm, [0]))


def _with_raw(w: int, h: int, raw: bytes) -> bytes:
    idat = _chunk(b"IDAT", zlib.compress(raw))
    return SIGNATURE + _ihdr(w, h, depth=16) + idat + _chunk(b"IEND", b"")


def test_inflated_size_must_match_header_exactly() -> None:
    raw = b"".join(b"\x00" + bytes(26) for _ in range(9))  # 13 px x 2 bytes per row
    assert decode_gray16(_with_raw(13, 9, raw)).shape == (9, 13)
    with pytest.raises(ValueError, match="corrupt"):
        decode_gray16(_with_raw(13, 9, raw[:-1]))  # short: an odd byte count
    with pytest.raises(ValueError, match="corrupt"):
        decode_gray16(_with_raw(13, 9, raw + bytes(10_000_000)))  # bomb: stops at the cap


def test_truncated_and_corrupt_files_are_rejected(depth_mm: np.ndarray) -> None:
    data = encode16(depth_mm, [0])
    for bad in (data[:-6], data[:20] + bytes([data[20] ^ 0xFF]) + data[21:], b"GIF89a" + data[6:]):
        with pytest.raises(ValueError):
            decode_gray16(bad)
