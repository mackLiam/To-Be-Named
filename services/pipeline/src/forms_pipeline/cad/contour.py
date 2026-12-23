"""A guard's CAD values read off the customer's own leg, where they put the guard.

The other half of `modelValues` in apps/app/src/lib/guardGeometry.ts, which draws the
preview: same recipe, so the guard on screen is the guard ordered. Change both together;
packages/shared/tests/fixtures/guard-values-v1.json holds both to the same numbers.

At four heights, evenly spaced over the guard, the leg's surface is read at four spots:
inner edge, inner shin, front, outer edge. `Leg_Length` is not the leg's here: the model
puts its slices at 0.2 to 0.8 of it, so it says how far apart they are
(docs/FIT-AND-LOOK-PLAN.md 5).

Millimeters in, millimeters out. Messages never carry a value: this is body data.
"""

from __future__ import annotations

import math
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from forms_pipeline.cad.model import ContourWrap
from forms_pipeline.shape.contract import LegModel

# The model's point between the front and the inner edge, as a share of the way round.
_INNER_SHIN = 0.58
# No edge goes farther round than this (radians): past it a stiff guard cannot be put on.
_FARTHEST = 1.45
# Radians to each side of the front that say which way "across" is.
_ACROSS = 0.12
# The leg a guard covers as designed, shares of leg length (GUARD_BAND in placement.ts).
_BAND = (0.2, 0.8)
SLICES_MADE = (0.0, 1 / 3, 2 / 3, 1.0)

Point = tuple[float, float]


class ContourError(ValueError):
    """Non-retriable: no guard can be read off this leg at this placement."""


@dataclass(frozen=True)
class Placement:
    """orders.placement. Its limits are the database's (0032); only what would break the
    reading below is refused here."""

    size: float = 1.0
    up: float = 0.0
    around: float = 0.0

    @classmethod
    def parse(cls, data: Mapping[str, Any]) -> Placement:
        if set(data) != {"size", "up", "around"} or any(
            isinstance(v, bool) or not isinstance(v, int | float) or not math.isfinite(v)
            for v in data.values()
        ):
            raise ContourError("placement must be exactly size, up and around, finite numbers")
        placement = cls(**{k: float(v) for k, v in data.items()})
        bottom, top = placement.covers()
        if not 0 <= bottom < top <= 1:
            raise ContourError("placement puts the guard off the leg")
        return placement

    def covers(self) -> tuple[float, float]:
        middle = sum(_BAND) / 2 + self.up
        half = (_BAND[1] - _BAND[0]) / 2 * self.size
        return middle - half, middle + half


def _catmull(a: float, b: float, c: float, d: float, s: float) -> float:
    return b + 0.5 * s * (c - a + s * (2 * a - 5 * b + 4 * c - d + s * (3 * (b - c) + d - a)))


class Skin:
    """The leg's surface: a smooth curve round each ring, and another up through the rings."""

    def __init__(self, model: LegModel) -> None:
        self.length = model.leg_length_mm
        self._z = [ring.t * self.length for ring in model.rings]
        self._centers = [(ring.center[0], ring.center[1]) for ring in model.rings]
        self._polar = [
            [(math.hypot(x - cx, y - cy), math.atan2(y - cy, x - cx)) for x, y in ring.points]
            for ring, (cx, cy) in zip(model.rings, self._centers, strict=True)
        ]

    def _between(self, z: float) -> tuple[int, float]:
        k = 0
        while k < len(self._z) - 2 and z > self._z[k + 1]:
            k += 1
        share = (z - self._z[k]) / (self._z[k + 1] - self._z[k])
        return k, min(1.0, max(0.0, share))

    def _ring_radius(self, k: int, phi: float) -> float:
        polar = self._polar[min(len(self._polar) - 1, max(0, k))]
        n = len(polar)
        turn = 2 * math.pi
        target = math.pi / 2 - phi
        for i, (r, angle) in enumerate(polar):
            following = polar[(i + 1) % n]
            span = (following[1] - angle) % turn
            into = (target - angle) % turn
            if span > 0 and into <= span:
                return _catmull(
                    polar[i - 1][0], r, following[0], polar[(i + 2) % n][0], into / span
                )
        return polar[0][0]

    def radius(self, z: float, phi: float) -> float:
        """At height z and angle phi from straight ahead (+y), toward +x."""
        k, s = self._between(z)
        return _catmull(*(self._ring_radius(k + i, phi) for i in (-1, 0, 1, 2)), s)

    def center(self, z: float) -> Point:
        k, s = self._between(z)
        (ax, ay), (bx, by) = self._centers[k], self._centers[k + 1]
        return ax + (bx - ax) * s, ay + (by - ay) * s

    def at(self, z: float, phi: float) -> Point:
        (x, y), r = self.center(z), self.radius(z, phi)
        return x + r * math.sin(phi), y + r * math.cos(phi)


@dataclass(frozen=True)
class Slices:
    """What a guard is built on: four points of the leg at each of four heights."""

    heights: list[float]  # mm above the ankle
    fronts: list[Point]  # the leg's front point at each height
    # Across the front toward the outside, and straight into the leg: one pair for all.
    across: Point
    back: Point
    # Inner edge, inner shin, front, outer edge at each height, as (across, back) mm.
    points: list[tuple[Point, Point, Point, Point]]


def slices_of(skin: Skin, leg: str, wrap: ContourWrap, placement: Placement) -> Slices:
    # +x is the player's right: the outer side of a right leg, the inner of a left one.
    outward = 1 if leg == "R" else -1
    bottom, top = placement.covers()
    heights = [(bottom + (top - bottom) * v) * skin.length for v in SLICES_MADE]
    turned = outward * placement.around

    # Across the front toward the outside, one direction for all four slices.
    ax = ay = 0.0
    for z in heights:
        (px, py), (qx, qy) = (skin.at(z, turned + way * outward * _ACROSS) for way in (-1, 1))
        ax += qx - px
        ay += qy - py
    long = math.hypot(ax, ay)
    if long <= 0:
        raise ContourError("the leg's contour has no front")
    ax, ay = ax / long, ay / long
    # Straight into the leg from the front.
    bx, by = outward * ay, -outward * ax

    fronts, points = [], []
    for i, z in enumerate(heights, start=1):
        fx, fy = skin.at(z, turned)
        fronts.append((fx, fy))
        wide = (skin.radius(z, math.pi / 2) + skin.radius(z, -math.pi / 2)) / 2
        front = skin.radius(z, 0.0)

        def reach(share: float, way: int, part: float = 1.0) -> Point:
            # By angle, not by width: where the leg turns back, a hair of width is a lot
            # of depth.
            edge = math.atan2(share * wide, front * math.sqrt(1 - share**2))  # noqa: B023
            angle = min(edge * placement.size, _FARTHEST) * part
            x, y = skin.at(z, turned + way * outward * angle)  # noqa: B023
            dx, dy = x - fx, y - fy  # noqa: B023
            return dx * ax + dy * ay, dx * bx + dy * by

        calf, shin = reach(wrap.inner, -1), reach(wrap.inner, -1, _INNER_SHIN)
        outer = reach(wrap.outer, 1)
        # Or the guard would fold over itself.
        if not (-calf[0] > -shin[0] > 0 and outer[0] > 0):
            raise ContourError(f"the leg's contour at slice {i} does not make a guard")
        points.append((calf, shin, (0.0, 0.0), outer))
    return Slices(heights, fronts, (ax, ay), (bx, by), points)


def contour_values(model: LegModel, wrap: ContourWrap, placement: Placement) -> dict[str, float]:
    """The 25 values for a guard there. Inner and outer, never left and right: the CAD
    model draws a left guard, and a right one is that mirrored (cad/dispatch.py)."""
    slices = slices_of(Skin(model), model.leg, wrap, placement)
    heights = slices.heights
    values = {"Leg_Length": (heights[3] - heights[0]) / (_BAND[1] - _BAND[0])}
    for i, (calf, shin, _, outer) in enumerate(slices.points, start=1):
        values |= {
            f"S{i}_ICW": -calf[0],
            f"S{i}_ICD": calf[1],
            f"S{i}_ISW": -shin[0],
            f"S{i}_ISD": shin[1],
            f"S{i}_OW": outer[0],
            f"S{i}_OD": outer[1],
        }
    return values
