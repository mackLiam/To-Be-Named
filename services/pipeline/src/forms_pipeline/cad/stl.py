"""Binary STL files: writing one, and turning a left guard into a right one."""

from __future__ import annotations

import numpy as np

_FACET = np.dtype([("normal", "<f4", 3), ("corners", "<f4", (3, 3)), ("attribute", "<u2")])
_HEADER = 84  # 80 bytes of text, then the facet count


class StlError(ValueError):
    """Non-retriable: a CAD backend returned something that is not a binary STL."""


def mirrored(stl: bytes) -> bytes:
    """The same solid with x negated. Corners change order so faces still point outward."""
    if stl.startswith(b"solid") and b"facet" not in stl:
        return stl  # the dry run's empty solid
    count = int.from_bytes(stl[80:_HEADER], "little")
    if count == 0 or len(stl) != _HEADER + count * _FACET.itemsize:
        raise StlError("cannot mirror: not a binary STL with facets")
    facets = np.frombuffer(stl, dtype=_FACET, offset=_HEADER).copy()
    facets["normal"][:, 0] *= -1
    facets["corners"] = facets["corners"][:, [0, 2, 1]]
    facets["corners"][:, :, 0] *= -1
    return stl[:_HEADER] + facets.tobytes()


def binary_stl(triangles: np.ndarray) -> bytes:
    """(n, 3, 3) corners, mm, counter-clockwise seen from outside."""
    facets = np.zeros(len(triangles), dtype=_FACET)
    facets["corners"] = triangles
    normals = np.cross(triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0])
    lengths = np.linalg.norm(normals, axis=1, keepdims=True)
    facets["normal"] = np.divide(normals, lengths, out=np.zeros_like(normals), where=lengths > 0)
    return bytes(80) + len(triangles).to_bytes(4, "little") + facets.tobytes()
