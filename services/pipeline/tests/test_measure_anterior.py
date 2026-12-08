"""Anterior hint in extraction/measure.py: OW/OD in the anatomical frame (step 3a).

Synthetic sections with known extents along a chosen front direction. Without a
hint, extraction's X/Y are PCA's minor axes, which follow the section's own long
axis; with one, OD runs along the front direction and OW across it, whatever the
section's shape or its rotation about the leg axis.
"""

from __future__ import annotations

import logging
from collections.abc import Callable

import numpy as np
import pytest
import trimesh
from scipy.spatial.transform import Rotation

from forms_pipeline.contract import MEASUREMENT_KEYS
from forms_pipeline.extraction.measure import (
    ANTERIOR_MIN_ANGLE_DEG,
    SLICE_FRACTIONS,
    extract_measurements,
)

HEIGHT_MM = 400.0
SIDES = 360
# Polygon sampling slack: a 360-gon's extent along any direction is within
# r (1 - cos(0.5 deg)) of the true one, under 0.01 mm at these radii.
EXTENT_TOL_MM = 0.05
FRONT = np.array([0.0, 1.0, 0.0])

# Per slice suffix pair, derived from the slice table rather than restated.
OW_KEYS = [f"{s}_OW" for s in SLICE_FRACTIONS]
OD_KEYS = [f"{s}_OD" for s in SLICE_FRACTIONS]

Section = Callable[[float, np.ndarray], tuple[np.ndarray, np.ndarray]]


def loft(section: Section, rings: int = 37) -> trimesh.Trimesh:
    """Closed mesh lofted along +Z through section(t, theta) -> (x, y), t in [0, 1]."""
    theta = np.linspace(0.0, 2 * np.pi, SIDES, endpoint=False)
    ts = np.linspace(0.0, 1.0, rings)
    pts = []
    for t in ts:
        x, y = section(float(t), theta)
        pts.append(np.column_stack([x, y, np.full(SIDES, t * HEIGHT_MM)]))
    verts = np.vstack(pts)
    ids = np.arange(rings * SIDES).reshape(rings, SIDES)
    a, b = ids[:-1], np.roll(ids[:-1], -1, 1)
    c, d = ids[1:], np.roll(ids[1:], -1, 1)
    side = np.vstack(
        [
            np.column_stack([a.ravel(), b.ravel(), c.ravel()]),
            np.column_stack([b.ravel(), d.ravel(), c.ravel()]),
        ]
    )
    caps = np.array([verts[ids[0]].mean(axis=0), verts[ids[-1]].mean(axis=0)])
    bottom, top = rings * SIDES, rings * SIDES + 1
    cap_faces = np.vstack(
        [
            np.column_stack([np.full(SIDES, bottom), np.roll(ids[0], -1), ids[0]]),
            np.column_stack([np.full(SIDES, top), ids[-1], np.roll(ids[-1], -1)]),
        ]
    )
    return trimesh.Trimesh(np.vstack([verts, caps]), np.vstack([side, cap_faces]), process=False)


def semi_axes(t: float, width: float, depth: float) -> tuple[float, float]:
    """Narrow (ankle) end at t = 0 widening 1.6x toward the knee."""
    grow = 1.0 + 0.6 * t
    return width * grow, depth * grow


def ellipse(width: float, depth: float) -> Section:
    """Semi-axes `width` across (x) and `depth` front to back (y)."""

    def section(t: float, theta: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        a, b = semi_axes(t, width, depth)
        return a * np.cos(theta), b * np.sin(theta)

    return section


def lopsided(right: float, left: float, depth: float) -> Section:
    """Half ellipses: semi-axis `right` on +x, `left` on -x."""

    def section(t: float, theta: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        r, b = semi_axes(t, right, depth)
        lf, _ = semi_axes(t, left, depth)
        c = np.cos(theta)
        return np.where(c >= 0, r, lf) * c, b * np.sin(theta)

    return section


def true_extents(width: float, depth: float) -> dict[str, float]:
    out = {}
    for s, f in SLICE_FRACTIONS.items():
        a, b = semi_axes(f, width, depth)
        out[f"{s}_OW"], out[f"{s}_OD"] = 2 * a, 2 * b
    return out


def rigid(mesh: trimesh.Trimesh, rotation: np.ndarray, shift: np.ndarray) -> trimesh.Trimesh:
    return trimesh.Trimesh(
        vertices=np.asarray(mesh.vertices) @ rotation.T + shift, faces=mesh.faces, process=False
    )


def about_leg_axis(deg: float) -> np.ndarray:
    return Rotation.from_euler("z", deg, degrees=True).as_matrix()


# --- the anatomical frame ---------------------------------------------------------------


def test_deep_section_keeps_depth_along_the_front() -> None:
    # Deeper than wide: PCA's X is the section's long axis, so without a hint OW and
    # OD swap. With the hint they are the true across and front-to-back extents.
    mesh = loft(ellipse(width=40.0, depth=52.0))
    truth = true_extents(40.0, 52.0)
    pca = extract_measurements(mesh).values
    hinted = extract_measurements(mesh, anterior=FRONT).values
    for ow, od in zip(OW_KEYS, OD_KEYS, strict=True):
        assert pca[ow] == pytest.approx(truth[od], abs=EXTENT_TOL_MM)  # swapped
        assert hinted[ow] == pytest.approx(truth[ow], abs=EXTENT_TOL_MM)
        assert hinted[od] == pytest.approx(truth[od], abs=EXTENT_TOL_MM)


@pytest.mark.parametrize("deg", [0.0, 17.0, 45.0, 90.0, 133.0, 260.0])
def test_rotating_the_section_about_the_leg_axis_does_not_move_ow_od(deg: float) -> None:
    # The section turns with the leg; the front stays +y. A rotated ellipse's extents
    # along fixed x and y are sqrt((a c)^2 + (b s)^2) and sqrt((a s)^2 + (b c)^2).
    width, depth = 45.0, 38.0
    mesh = rigid(loft(ellipse(width, depth)), about_leg_axis(deg), np.zeros(3))
    values = extract_measurements(mesh, anterior=FRONT).values
    c, s = np.cos(np.radians(deg)), np.sin(np.radians(deg))
    for name, f in SLICE_FRACTIONS.items():
        a, b = semi_axes(f, width, depth)
        assert values[f"{name}_OW"] == pytest.approx(2 * np.hypot(a * c, b * s), abs=EXTENT_TOL_MM)
        assert values[f"{name}_OD"] == pytest.approx(2 * np.hypot(a * s, b * c), abs=EXTENT_TOL_MM)


@pytest.mark.parametrize("deg", [10.0, 37.0, 90.0])
def test_near_round_section_follows_the_hint_not_pca(deg: float) -> None:
    # 2% out of round: PCA's minor axes are whatever the polygon and rotation make
    # them. Leg and front turned together: the anatomical OW/OD do not change.
    width, depth = 50.0, 51.0
    base = loft(ellipse(width, depth))
    rot = about_leg_axis(deg)
    turned = rigid(base, rot, np.zeros(3))
    expected = true_extents(width, depth)
    for mesh, front in ((base, FRONT), (turned, rot @ FRONT)):
        values = extract_measurements(mesh, anterior=front).values
        for key in [*OW_KEYS, *OD_KEYS]:
            assert values[key] == pytest.approx(expected[key], abs=EXTENT_TOL_MM)


def test_whole_mesh_rigid_motion_with_the_hint_changes_nothing() -> None:
    mesh = loft(lopsided(right=58.0, left=35.0, depth=44.0))
    rot = Rotation.from_euler("xyz", [70.0, -25.0, 140.0], degrees=True).as_matrix()
    moved = rigid(mesh, rot, np.array([310.0, -1200.0, 45.0]))
    before = extract_measurements(mesh, anterior=FRONT).values
    after = extract_measurements(moved, anterior=rot @ FRONT).values
    for key in MEASUREMENT_KEYS:
        assert after[key] == pytest.approx(before[key], abs=1e-6)


def test_hint_with_an_axial_component_is_projected_across_the_leg() -> None:
    mesh = loft(ellipse(width=40.0, depth=52.0))
    plain = extract_measurements(mesh, anterior=FRONT).values
    tilted = extract_measurements(mesh, anterior=FRONT * 3.0 + np.array([0.0, 0.0, 2.5])).values
    assert tilted == pytest.approx(plain, abs=1e-9)


def test_hint_works_on_a_meters_mesh() -> None:
    # A direction carries no units: the meters-to-mm rescale must not touch it.
    mesh = loft(ellipse(width=40.0, depth=52.0))
    meters = trimesh.Trimesh(vertices=mesh.vertices / 1000.0, faces=mesh.faces, process=False)
    result = extract_measurements(meters, anterior=FRONT)
    assert result.needs_scale_confirmation is True
    plain = extract_measurements(mesh, anterior=FRONT).values
    assert result.values == pytest.approx(plain, abs=1e-6)


# --- handedness: +X is the subject's right ----------------------------------------------


def test_plus_x_is_the_subjects_right() -> None:
    # Ankle at the bottom (narrow end at z = 0), front +y: the subject's right is
    # front x up = +x, the wide half here. ICW is the X > mean half.
    mesh = loft(lopsided(right=58.0, left=35.0, depth=44.0))
    values = extract_measurements(mesh, anterior=FRONT).values
    for name in SLICE_FRACTIONS:
        assert values[f"{name}_ICW"] > values[f"{name}_ISW"] + 5.0


def test_upside_down_mesh_keeps_the_sides() -> None:
    # A half turn about the front axis puts the ankle on top, so the long-axis flip
    # runs; the subject's right must stay +X (no mirroring), giving identical values.
    mesh = loft(lopsided(right=58.0, left=35.0, depth=44.0))
    flipped = rigid(mesh, Rotation.from_euler("y", 180.0, degrees=True).as_matrix(), np.zeros(3))
    upright = extract_measurements(mesh, anterior=FRONT).values
    turned = extract_measurements(flipped, anterior=FRONT).values
    for key in MEASUREMENT_KEYS:
        assert turned[key] == pytest.approx(upright[key], abs=1e-6)


# --- unusable hints: exactly the PCA result, logged, never a failure --------------------


@pytest.mark.parametrize(
    "bad",
    [
        [float("nan"), 1.0, 0.0],
        [float("inf"), 0.0, 0.0],
        [0.0, 0.0, 0.0],
        [0.0, 0.0, 1.0],  # along the leg axis
        [0.1, 0.2, -1.0],  # within the minimum angle of it
        [1.0, 0.0],
        [1.0, 0.0, 0.0, 0.0],
        [[1.0, 0.0, 0.0]],
        ["front", "x", "y"],
        "front",
        {"x": 1.0},
    ],
)
def test_unusable_hint_is_ignored_and_logged(bad: object, caplog: pytest.LogCaptureFixture) -> None:
    mesh = loft(ellipse(width=40.0, depth=52.0))
    plain = extract_measurements(mesh)
    with caplog.at_level(logging.WARNING, logger="forms_pipeline.extraction.measure"):
        hinted = extract_measurements(mesh, anterior=bad)  # type: ignore[arg-type]
    assert hinted == plain
    assert any("PCA frame" in r.getMessage() for r in caplog.records)


def test_hint_just_outside_the_minimum_angle_is_used() -> None:
    mesh = loft(ellipse(width=40.0, depth=52.0))
    angle = np.radians(ANTERIOR_MIN_ANGLE_DEG + 1.0)
    hint = np.array([0.0, np.sin(angle), np.cos(angle)])
    assert extract_measurements(mesh, anterior=hint).values == pytest.approx(
        extract_measurements(mesh, anterior=FRONT).values, abs=1e-9
    )


def test_huge_finite_hint_is_a_direction_not_an_overflow() -> None:
    mesh = loft(ellipse(width=40.0, depth=52.0))
    assert extract_measurements(mesh, anterior=[0.0, 1e308, 1e308]).values == pytest.approx(
        extract_measurements(mesh, anterior=FRONT).values, abs=1e-9
    )


def test_no_hint_is_the_pca_result(frustum_mesh: trimesh.Trimesh) -> None:
    assert extract_measurements(frustum_mesh, anterior=None) == extract_measurements(frustum_mesh)
