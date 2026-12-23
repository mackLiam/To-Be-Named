"""A guard design bent onto a customer's leg, as a file to print.

The same steps as `wearGuard` in apps/app/src/lib/guardGeometry.ts, so what is printed is
what was on screen; packages/shared/tests/fixtures/wrapped-guard-v1.json holds both to the
same points. Change both together. Needs no CAD service: any guard exported as an STL
becomes a design (packages/shared/src/guardDesignBuild.ts, docs/DESIGN.md 7a.6).

The design says how far round, how far up and how many mm off the leg each point is, so
walls keep their thickness at any size. Messages never carry a value: this is body data.
"""

from __future__ import annotations

import base64
import binascii
import math
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

import numpy as np
from scipy.interpolate import CubicSpline

from forms_pipeline.cad.contour import SLICES_MADE, Placement, Skin, slices_of
from forms_pipeline.cad.model import ContourWrap
from forms_pipeline.cad.stl import binary_stl
from forms_pipeline.shape.contract import LegModel

_FORMAT = "forms.guard-design"
_MAX_PARTS = 6
_MAX_VERTICES = 20000
_UV_SCALE = 20000
_MM_SCALE = 500

_ROWS = 48
_COLUMNS = 32
# How far off the skin the closest spot of a guard rests, on top of the design's own.
_REST_MM = -0.4
# The longest side a face may have, in u and in v, or it cannot follow the leg.
_FINEST = (0.1, 0.034)
_MAX_CUTS = 5


class WrapError(ValueError):
    """Non-retriable: this design cannot be made into a printable guard on this leg."""


@dataclass(frozen=True)
class Mesh:
    id: str
    points: np.ndarray  # (n, 3); u, v, h in a design, mm in the leg's frame once wrapped
    faces: np.ndarray  # (m, 3)


def read_design(value: Any) -> list[Mesh]:
    """forms.guard-design v1. Mirrors readGuardDesign in packages/shared."""
    if not isinstance(value, Mapping) or (value.get("format"), value.get("version")) != (
        _FORMAT,
        1,
    ):
        raise WrapError("not a guard design")
    parts = value.get("parts")
    if not isinstance(parts, list) or not 0 < len(parts) <= _MAX_PARTS:
        raise WrapError("the guard design has no usable parts")
    meshes = []
    for part in parts:
        try:
            raw = np.frombuffer(base64.b64decode(part["vertices"], validate=True), "<i2")
            corners = np.frombuffer(base64.b64decode(part["indices"], validate=True), "<u2")
            uvh = raw.reshape(-1, 3) / (_UV_SCALE, _UV_SCALE, _MM_SCALE)
            faces = corners.reshape(-1, 3).astype(np.int64)
            name = str(part["id"])
        except (binascii.Error, KeyError, TypeError, ValueError) as exc:
            raise WrapError("a part of the guard design is damaged") from exc
        if not 4 <= len(uvh) <= _MAX_VERTICES or not len(faces) or faces.max() >= len(uvh):
            raise WrapError("a part of the guard design is damaged")
        meshes.append(Mesh(name, uvh, faces))
    return meshes


def _bendable(mesh: Mesh) -> Mesh:
    """Cuts long faces up until they can bend. Neighbors cut a shared side alike, so no
    gap opens."""
    points = [tuple(p) for p in mesh.points.tolist()]
    faces = mesh.faces.tolist()

    def far(a: int, b: int) -> float:
        (au, av, _), (bu, bv, _) = points[a], points[b]
        return math.hypot((au - bu) / _FINEST[0], (av - bv) / _FINEST[1])

    for _ in range(_MAX_CUTS):
        halves: dict[tuple[int, int], int] = {}

        def half(a: int, b: int, halves: dict[tuple[int, int], int] = halves) -> int | None:
            if far(a, b) <= 1:
                return None
            key = (min(a, b), max(a, b))
            if key not in halves:
                halves[key] = len(points)
                points.append(tuple((p + q) / 2 for p, q in zip(points[a], points[b], strict=True)))
            return halves[key]

        cut: list[list[int]] = []
        for a, b, c in faces:
            ab, bc, ca = half(a, b), half(b, c), half(c, a)
            count = sum(m is not None for m in (ab, bc, ca))
            # Turned until the uncut sides come last, when only some are cut.
            while count in (1, 2) and (ab is None or ca is not None):
                a, b, c = b, c, a
                ab, bc, ca = bc, ca, ab
            if count == 0:
                cut.append([a, b, c])
            elif count == 1:
                cut += [[a, ab, c], [ab, b, c]]
            elif count == 2:
                cut.append([ab, b, bc])
                # Across the shorter way, or it would leave slivers.
                if far(a, bc) < far(ab, c):
                    cut += [[a, ab, bc], [a, bc, c]]
                else:
                    cut += [[a, ab, c], [ab, bc, c]]
            else:
                cut += [[a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]]
        if not halves:
            break
        faces = cut
    return Mesh(mesh.id, np.array(points), np.array(faces))


def _inside(
    skin: Skin, model: LegModel, wrap: ContourWrap, placement: Placement
) -> tuple[np.ndarray, np.ndarray, float, float]:
    """The guard's inside surface and the way out of it, on a grid up and round the leg:
    built like a stiff guard, then slid, tilted and lifted until it rests on the skin."""
    s = slices_of(skin, model.leg, wrap, placement)
    outward = 1 if model.leg == "R" else -1
    z0, z1 = s.heights[0], s.heights[3]
    v = np.linspace(0, 1, _ROWS + 1)
    round_ = np.linspace(0, 2, _COLUMNS + 1)

    curves = []
    for points in s.points:
        p = np.array(points)
        at = np.append(0, np.cumsum(np.maximum(1e-3, np.hypot(*np.diff(p, axis=0).T))))
        spots = np.where(round_ <= 1, round_ * at[2], at[2] + (round_ - 1) * (at[3] - at[2]))
        curves.append(CubicSpline(at, p, bc_type="natural")(spots))
    made = np.array(SLICES_MADE)
    # The one cubic through the four slices.
    loft = np.array(
        [[np.prod([(x - o) / (own - o) for o in made if o != own]) for own in made] for x in v]
    )
    across, back = np.moveaxis(np.einsum("rs,sck->rck", loft, np.array(curves)), 2, 0)

    # The straight front line that lies closest to the leg's own.
    fronts = np.array(s.fronts)
    slope = ((made - 0.5) @ fronts) / ((made - 0.5) ** 2).sum()
    line = fronts.mean(axis=0) + np.outer(v - 0.5, slope)
    grid = (
        line[:, None, :]
        + across[..., None] * np.array(s.across)
        + back[..., None] * np.array(s.back)
    )
    along = np.empty_like(grid)
    along[:, 1:-1] = grid[:, 2:] - grid[:, :-2]
    along[:, 0], along[:, -1] = grid[:, 1] - grid[:, 0], grid[:, -1] - grid[:, -2]
    along /= outward * np.linalg.norm(along, axis=2, keepdims=True)
    out = np.stack([-along[..., 1], along[..., 0]], axis=2)

    def clear(rows: np.ndarray, places: np.ndarray) -> np.ndarray:
        """How far each place stands off the skin; negative is into it."""
        found = []
        for row, (x, y) in zip(rows, places, strict=True):
            z = z0 + (z1 - z0) * row / _ROWS
            cx, cy = skin.center(z)
            found.append(math.hypot(x - cx, y - cy) - skin.radius(z, math.atan2(x - cx, y - cy)))
        return np.array(found)

    rows = np.repeat(np.arange(_ROWS + 1), _COLUMNS + 1)
    flat, normal = grid.reshape(-1, 2), out.reshape(-1, 2)
    some = np.arange(0, len(flat), 3)
    tilt = (rows / _ROWS - 0.5)[:, None]
    a = np.hstack([normal, normal * tilt])[some]
    b = -clear(rows[some], flat[some])
    # The extra keeps a nearly flat guard from sliding off sideways.
    moved = np.linalg.solve(a.T @ a + 1e-3 * 4 * len(flat) * np.eye(4), a.T @ b)
    flat = flat + moved[:2] + tilt * moved[2:]
    flat = flat + normal * max(0.0, float((_REST_MM - clear(rows, flat)).max()))
    return flat.reshape(grid.shape), out, z0, z1


def wrap_design(
    design: list[Mesh], model: LegModel, wrap: ContourWrap, placement: Placement
) -> list[Mesh]:
    """Every part on the leg, in the leg's frame, mm. A right leg gets the mirror image."""
    grid, out, z0, z1 = _inside(Skin(model), model, wrap, placement)
    worn = []
    for mesh in map(_bendable, design):
        u, v, h = mesh.points.T
        c = (u + 1) / 2 * _COLUMNS
        r = np.clip(v, 0, 1) * _ROWS
        # A little past the edge the skin goes on in a straight line.
        column = np.clip(np.floor(c), 0, _COLUMNS - 1).astype(int)
        row = np.minimum(_ROWS - 1, np.floor(r)).astype(int)
        s, t = (c - column)[:, None], (r - row)[:, None]

        def mix(of: np.ndarray, row=row, column=column, s=s, t=t) -> np.ndarray:  # noqa: ANN001
            return (1 - t) * ((1 - s) * of[row, column] + s * of[row, column + 1]) + t * (
                (1 - s) * of[row + 1, column] + s * of[row + 1, column + 1]
            )

        way = mix(out)
        way /= np.linalg.norm(way, axis=1, keepdims=True)
        xy = mix(grid) + way * h[:, None]
        faces = mesh.faces if model.leg == "L" else mesh.faces[:, ::-1]
        worn.append(Mesh(mesh.id, np.column_stack([xy, z0 + v * (z1 - z0)]), faces))
    return worn


def wrapped_stl(
    design: list[Mesh], model: LegModel, wrap: ContourWrap, placement: Placement
) -> tuple[bytes, dict[str, Any]]:
    """One STL holding every part, standing on z = 0, and what to note on the job."""
    parts = wrap_design(design, model, wrap, placement)
    for part in parts:
        _check_solid(part)
    everything = np.concatenate([part.points for part in parts])
    low, high = everything.min(axis=0), everything.max(axis=0)
    origin = np.array([(low[0] + high[0]) / 2, (low[1] + high[1]) / 2, low[2]])
    triangles = np.concatenate([(part.points - origin)[part.faces] for part in parts])
    return binary_stl(triangles), {"parts": [part.id for part in parts]}


def _check_solid(part: Mesh) -> None:
    """A slicer guesses at a file with holes, so none is ever sent to print."""
    n = len(part.points)
    a, b = part.faces.ravel(), part.faces[:, [1, 2, 0]].ravel()
    # Every side must be walked as often one way as the other.
    if not np.array_equal(np.sort(a * n + b), np.sort(b * n + a)):
        raise WrapError(f"part {part.id} of the guard design has holes")
    p, q, r = (part.points[part.faces[:, k]] for k in range(3))
    if not np.isfinite(part.points).all() or np.einsum("ij,ij->", p, np.cross(q, r)) <= 0:
        raise WrapError(f"part {part.id} of the guard design is inside out")
