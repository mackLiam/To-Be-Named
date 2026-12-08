"""A parameterised synthetic leg in leg-local meters, and its truth.

Leg-local frame: x mediolateral, y up from the floor (the sole at y = 0), z forward
(the front of the shin, the anatomical anterior). Each section is a rotated ellipse
whose semi-axes follow a monotone (PCHIP) profile through a foot, an ankle minimum,
a calf maximum, a knee minimum below the kneecap and a thigh, plus radial bumps that
make it non-elliptical where it matters: both malleoli, the tibial crest, the tibial
tuberosity and the kneecap. Every minimum is flanked by larger values so its true
height is unambiguous. The shape follows tests/lidar_synth.py's truth leg (the
defaults are close to its sizes) with the dimensions sampled instead of fixed.

Truth is the shared landmark definition: the ankle and knee are the minima of the
equivalent diameter near their nominal heights; the 25 values are
extraction/measure.py run on the leg between those planes with the true front as
the anterior hint, so they are in the anatomical frame. Circumferences are the
convex hull perimeter of a section (a tape bridges concavities), measured by
measure_circumferences on any mesh, truth or reconstruction alike.
"""

from __future__ import annotations

import functools
from collections.abc import Sequence
from dataclasses import asdict, dataclass

import numpy as np
import trimesh
from scipy.interpolate import PchipInterpolator
from scipy.spatial import ConvexHull, QhullError

from forms_pipeline.extraction.measure import (
    SLICE_FRACTIONS,
    extract_measurements,
    oriented_leg_mesh,
)
from forms_pipeline.reconstruct.segment import meters_to_mm

# The reference adult the sizes scale from (tests/test_silhouette.py's truth leg).
REFERENCE_LEG_LENGTH_M = 0.38
JOINT_ABOVE_KNEE_M = 0.025  # knee hinge above the knee landmark, reference size
THIGH_LENGTH_M = 0.35
FLANK_M = 0.03  # minima flanks, reference size
FLANK_GIRTH = 1.12
KNEE_FLANK_M = 0.04
KNEE_FLANK_GIRTH = 1.07
LANDMARK_SEARCH_M = 0.03
TRUTH_STEP_M = 0.001
TRUTH_RING_POINTS = 256
ANTERIOR_LOCAL = (0.0, 0.0, 1.0)

# Circumference profile: fractions of Leg_Length. The ankle minimum is sought in the
# lower part only (above it the shin narrows again toward the knee).
CIRC_PROFILE = np.arange(0.01, 0.995, 0.01)
ANKLE_MIN_RANGE = (0.01, 0.35)
CIRCUMFERENCE_KEYS = (*SLICE_FRACTIONS, "calf_max", "ankle_min")


@dataclass(frozen=True)
class LegParams:
    """Every free dimension of the synthetic leg (meters, degrees, ratios)."""

    leg_length_m: float = 0.38  # nominal ankle to knee landmark
    ankle_h_m: float = 0.09  # nominal ankle landmark above the floor
    ankle_girth_m: float = 0.201
    calf_girth_m: float = 0.333
    knee_girth_m: float = 0.279
    distal_thigh_girth_m: float = 0.350  # just above the kneecap
    thigh_girth_m: float = 0.450  # mid thigh
    calf_fraction: float = 0.5  # calf maximum, fraction of leg length above the ankle
    ankle_depth_ratio: float = 1.13  # front-back over mediolateral semi-axis
    calf_depth_ratio: float = 1.12
    knee_depth_ratio: float = 1.07
    section_angle_deg: float = 20.0  # ellipse rotation about the leg axis
    center_offset_m: tuple[float, float] = (0.012, -0.008)  # section center off the axis
    crest_m: float = 0.003
    malleolus_m: float = 0.007
    kneecap_m: float = 0.007
    foot_scale: float = 1.0

    @property
    def size(self) -> float:
        return self.leg_length_m / REFERENCE_LEG_LENGTH_M

    @property
    def knee_h_m(self) -> float:
        return self.ankle_h_m + self.leg_length_m

    @property
    def joint_h_m(self) -> float:
        return self.knee_h_m + JOINT_ABOVE_KNEE_M * self.size

    def to_dict(self) -> dict[str, object]:
        out = asdict(self)
        out["center_offset_m"] = list(self.center_offset_m)
        return out


def ellipse_perimeter(a: float, b: float) -> float:
    """Ramanujan's approximation, accurate to well under 0.1% for these ratios."""
    return float(np.pi * (3 * (a + b) - np.sqrt((3 * a + b) * (a + 3 * b))))


def _semi_axes(girth: float, depth_ratio: float) -> tuple[float, float]:
    a = girth / ellipse_perimeter(1.0, depth_ratio)
    return a, a * depth_ratio


class Leg:
    """The leg's section shape: radius about the section center at height and angle."""

    def __init__(self, params: LegParams) -> None:
        self.params = p = params
        s = p.size
        # A foot about 0.68 leg lengths long (260 mm at the reference size) and 0.37 of
        # that wide, its heel a quarter of its length behind the ankle axis.
        f = s * p.foot_scale
        rows = [
            (0.0, 0.048 * f, 0.13 * f, 0.065 * f),
            (0.04 * s, 0.042 * f, 0.09 * f, 0.035 * f),
        ]

        def ring(h: float, girth: float, ratio: float) -> tuple[float, float, float, float]:
            a, b = _semi_axes(girth, ratio)
            return (h, a, b, 0.0)

        ha, hk = p.ankle_h_m, p.knee_h_m
        mid_ratio = 0.5 * (p.calf_depth_ratio + p.knee_depth_ratio)
        rows += [
            ring(ha - FLANK_M * s, p.ankle_girth_m * FLANK_GIRTH, p.ankle_depth_ratio),
            ring(ha, p.ankle_girth_m, p.ankle_depth_ratio),
            ring(ha + FLANK_M * s, p.ankle_girth_m * FLANK_GIRTH, p.ankle_depth_ratio),
            ring(ha + p.calf_fraction * p.leg_length_m, p.calf_girth_m, p.calf_depth_ratio),
            ring(hk - KNEE_FLANK_M * s, p.knee_girth_m * KNEE_FLANK_GIRTH, mid_ratio),
            ring(hk, p.knee_girth_m, p.knee_depth_ratio),
            ring(hk + KNEE_FLANK_M * s, p.knee_girth_m * KNEE_FLANK_GIRTH, p.knee_depth_ratio),
            # A thigh reaches its full girth well above the kneecap; a steeper rise reads
            # as the thigh of a bent knee crossing the slices (segment.MAX_LIMB_SLOPE).
            ring(hk + 0.11 * s, p.distal_thigh_girth_m, 1.03),
            ring(hk + 0.25 * s, p.thigh_girth_m, 1.0),
            ring(hk + 0.25 * s + THIGH_LENGTH_M, p.thigh_girth_m * 1.08, 1.0),
        ]
        table = np.array(rows)
        if np.any(np.diff(table[:, 0]) <= 0):
            raise ValueError("leg profile heights must increase")
        self.top_h = float(table[-1, 0])
        self._profile = PchipInterpolator(table[:, 0], table[:, 1:], axis=0)
        self._angle = np.radians(p.section_angle_deg)
        self.bumps = (
            (ha - 0.030 * s, 0.0, p.malleolus_m * s, 0.012 * s, 0.45),  # medial malleolus
            (ha - 0.040 * s, np.pi, 0.86 * p.malleolus_m * s, 0.012 * s, 0.45),  # lateral
            (hk - 0.030 * s, np.pi / 2, 0.43 * p.kneecap_m * s, 0.012 * s, 0.40),  # tuberosity
            (hk + 0.035 * s, np.pi / 2, p.kneecap_m * s, 0.015 * s, 0.60),  # kneecap
        )
        # The crest runs into the tuberosity, as on a tibia: ending it lower leaves a
        # false front-edge dip below the tuberosity that a knee finder can lock onto.
        self.crest_range = (ha + 0.04 * s, hk - 0.015 * s)
        self.crest_ramp = 0.03 * s

    def section(self, h: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
        """Semi-axes a, b and section center (cx, cz) at leg-local heights h."""
        vals = self._profile(np.clip(h, 0.0, self.top_h))
        a, b, shift = vals[..., 0], vals[..., 1], vals[..., 2]
        ox, oz = self.params.center_offset_m
        cx = ox - shift * np.sin(self._angle)
        cz = oz + shift * np.cos(self._angle)
        return a, b, cx, cz

    def radius(self, h: np.ndarray, theta: np.ndarray) -> np.ndarray:
        """Radius (m) about the section center at heights h (n,) and angles theta (m,),
        theta measured from leg-local +x toward +z: (n, m)."""
        a, b, _, _ = self.section(h)
        phi = theta[None, :] - self._angle
        r = 1.0 / np.sqrt((np.cos(phi) / a[:, None]) ** 2 + (np.sin(phi) / b[:, None]) ** 2)
        hh = h[:, None]
        for h0, t0, amp, sh, st in self.bumps:
            r = r + amp * np.exp(-0.5 * ((hh - h0) / sh) ** 2 - 0.5 * (_wrap(theta - t0) / st) ** 2)
        lo, hi = self.crest_range
        window = _smoothstep((hh - lo) / self.crest_ramp) * _smoothstep((hi - hh) / self.crest_ramp)
        crest = np.exp(-0.5 * (_wrap(theta - (np.pi / 2 - 0.25)) / 0.30) ** 2)
        return r + self.params.crest_m * window * crest

    def rings(self, h: np.ndarray, points: int, extra_m: np.ndarray | float = 0.0) -> np.ndarray:
        """Leg-local section rings (n, points, 3); extra_m (n,) widens them (clothing)."""
        theta = np.linspace(0.0, 2 * np.pi, points, endpoint=False)
        r = self.radius(h, theta) + np.broadcast_to(np.asarray(extra_m, float), h.shape)[:, None]
        _, _, cx, cz = self.section(h)
        x = cx[:, None] + r * np.cos(theta)
        z = cz[:, None] + r * np.sin(theta)
        return np.stack([x, np.broadcast_to(h[:, None], x.shape), z], axis=-1)

    def equivalent_diameter(self, h: np.ndarray) -> np.ndarray:
        theta = np.linspace(0.0, 2 * np.pi, 720, endpoint=False)
        area = 0.5 * (self.radius(h, theta) ** 2).mean(axis=1) * 2 * np.pi
        return np.sqrt(4.0 * area / np.pi)

    @functools.cached_property
    def landmarks(self) -> tuple[float, float]:
        """Leg-local heights of the true ankle and knee (equivalent-diameter minima).

        Raises ValueError when a minimum sits on the edge of its search window, i.e.
        the sampled shape has no clear landmark there (the generator resamples).
        """
        out = []
        for nominal in (self.params.ankle_h_m, self.params.knee_h_m):
            reach = LANDMARK_SEARCH_M * self.params.size
            h = np.arange(nominal - reach, nominal + reach, 0.0001)
            i = int(np.argmin(self.equivalent_diameter(h)))
            if i in (0, len(h) - 1):
                raise ValueError("landmark minimum on the edge of its window")
            out.append(float(h[i]))
        return out[0], out[1]

    def truth_mesh(self) -> trimesh.Trimesh:
        """The leg between the true ankle and knee planes, leg-local meters."""
        h0, h1 = self.landmarks
        hs = np.linspace(h0, h1, int(round((h1 - h0) / TRUTH_STEP_M)) + 1)
        return loft(self.rings(hs, TRUTH_RING_POINTS))


def _wrap(a: np.ndarray) -> np.ndarray:
    return (a + np.pi) % (2 * np.pi) - np.pi


def _smoothstep(x: np.ndarray) -> np.ndarray:
    t = np.clip(x, 0.0, 1.0)
    return t * t * (3 - 2 * t)


def loft(ring_pts: np.ndarray) -> trimesh.Trimesh:
    """Closed mesh through rings (n, p, 3) with a fan cap at each end."""
    n, p, _ = ring_pts.shape
    ids = np.arange(n * p).reshape(n, p)
    a, b, c, d = ids[:-1], np.roll(ids[:-1], -1, 1), ids[1:], np.roll(ids[1:], -1, 1)
    side = np.vstack(
        [np.column_stack([a.ravel(), c.ravel(), b.ravel()]),
         np.column_stack([b.ravel(), c.ravel(), d.ravel()])]
    )  # fmt: skip
    caps = ring_pts[[0, -1]].mean(axis=1)
    bottom, top = n * p, n * p + 1
    cap_faces = np.vstack(
        [
            np.column_stack([np.full(p, bottom), ids[0], np.roll(ids[0], -1)]),
            np.column_stack([np.full(p, top), np.roll(ids[-1], -1), ids[-1]]),
        ]
    )
    return trimesh.Trimesh(
        np.vstack([ring_pts.reshape(-1, 3), caps]), np.vstack([side, cap_faces]), process=False
    )


def mesh_mm(mesh_m: trimesh.Trimesh) -> trimesh.Trimesh:
    """A meters mesh in mm, converted at the one mesh boundary (segment.meters_to_mm)."""
    return trimesh.Trimesh(
        vertices=meters_to_mm(np.asarray(mesh_m.vertices)), faces=mesh_m.faces, process=False
    )


def _hull_perimeter(points_2d: np.ndarray) -> float | None:
    if len(points_2d) < 3:
        return None
    try:
        hull = ConvexHull(points_2d)
    except QhullError:
        return None
    ring = points_2d[hull.vertices]
    return float(np.linalg.norm(np.roll(ring, -1, axis=0) - ring, axis=1).sum())


def measure_circumferences(
    mesh_in_mm: trimesh.Trimesh, anterior: Sequence[float] | None = None
) -> dict[str, float | None]:
    """Tape-style girths (mm) of an ankle-to-knee mesh in extraction's own frame.

    S1..S4 at the slice fractions of the mesh's Leg_Length, the calf maximum over the
    whole profile and the ankle minimum over its lower part. None where a section
    is missing (a malformed mesh), so one bad section never hides the others.
    """
    mesh_rot, leg_length, _ = oriented_leg_mesh(mesh_in_mm, anterior=anterior)

    def girth(z: float) -> float | None:
        sec = mesh_rot.section(plane_origin=[0.0, 0.0, z], plane_normal=[0.0, 0.0, 1.0])
        if sec is None:
            return None
        return _hull_perimeter(np.asarray(sec.vertices)[:, :2])

    out: dict[str, float | None] = {
        name: girth(fraction * leg_length) for name, fraction in SLICE_FRACTIONS.items()
    }
    profile = np.array([np.nan if (g := girth(f * leg_length)) is None else g
                        for f in CIRC_PROFILE])  # fmt: skip
    lo, hi = ANKLE_MIN_RANGE
    lower = profile[(CIRC_PROFILE >= lo) & (CIRC_PROFILE <= hi)]
    out["calf_max"] = float(np.nanmax(profile)) if np.isfinite(profile).any() else None
    out["ankle_min"] = float(np.nanmin(lower)) if np.isfinite(lower).any() else None
    return out


@dataclass(frozen=True)
class Truth:
    measurements_mm: dict[str, float]
    circumferences_mm: dict[str, float]
    landmarks_m: tuple[float, float]


def leg_truth(leg: Leg) -> Truth:
    """The 25 values in the anatomical frame and the tape girths, all in mm."""
    mesh = mesh_mm(leg.truth_mesh())
    values = extract_measurements(mesh, anterior=ANTERIOR_LOCAL).values
    circ = measure_circumferences(mesh, anterior=ANTERIOR_LOCAL)
    missing = [k for k, v in circ.items() if v is None]
    if missing:  # pragma: no cover - the truth loft is closed and dense
        raise ValueError(f"truth mesh has no section for {missing}")
    return Truth(
        measurements_mm={k: float(v) for k, v in values.items()},
        circumferences_mm={k: float(v) for k, v in circ.items() if v is not None},
        landmarks_m=leg.landmarks,
    )
