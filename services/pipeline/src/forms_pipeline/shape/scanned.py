"""The customer's scanned leg as a forms.leg-model v1 document, for the 3D view.

legmodel.py draws ellipses from an estimate; this reads the reconstructed surface itself
at the 21 heights, so the leg on screen is the leg that was scanned. The document is for
showing only: the guard is made from the measurements.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any, Literal

import numpy as np
import trimesh

from forms_pipeline.extraction.measure import oriented_leg_mesh
from forms_pipeline.reconstruct.legform import LEGFORM_VERSION
from forms_pipeline.shape.contract import (
    LEG_MODEL_FORMAT,
    LEG_MODEL_FRAME,
    LEG_MODEL_RING_COUNT,
    LEG_MODEL_RING_POINTS,
    LEG_MODEL_VERSION,
    LegModelError,
    parse_leg_model,
)

SCANNED_VERSION = "1.0.0"
# The end sections lie in the mesh's flat caps, where a cut is ambiguous.
_END_INSET_MM = 0.5


def _ring(mesh: trimesh.Trimesh, z: float) -> np.ndarray:
    """(48, 2) points at even angles about the section's middle, from +x counterclockwise."""
    section = mesh.section(plane_origin=[0.0, 0.0, z], plane_normal=[0.0, 0.0, 1.0])
    if section is None:
        raise LegModelError("scanned leg has no section at a ring height")
    xy = np.asarray(section.vertices)[:, :2]  # a leg section is star-shaped: no order needed
    middle = (xy.min(axis=0) + xy.max(axis=0)) / 2
    angle = np.arctan2(*(xy - middle).T[::-1])
    order = np.argsort(angle)
    wanted = np.arange(LEG_MODEL_RING_POINTS) * 2 * np.pi / LEG_MODEL_RING_POINTS
    radius = np.interp(
        wanted, angle[order], np.linalg.norm(xy - middle, axis=1)[order], period=2 * np.pi
    )
    return middle + radius[:, None] * np.column_stack([np.cos(wanted), np.sin(wanted)])


def scanned_leg_model(
    mesh: trimesh.Trimesh,
    *,
    leg: Literal["L", "R"],
    anterior: Sequence[float] | None,
    axis: Sequence[float] | None,
) -> dict[str, Any]:
    """The document for a reconstructed mesh. Raises LegModelError when it has none:
    without `anterior` nothing says which way the shin faces."""
    if anterior is None:
        raise LegModelError("scanned leg has no known front")
    oriented, length, _ = oriented_leg_mesh(mesh, anterior=anterior, axis=axis)
    heights = np.linspace(0.0, 1.0, LEG_MODEL_RING_COUNT)
    rings = [
        _ring(oriented, float(np.clip(t * length, _END_INSET_MM, length - _END_INSET_MM)))
        for t in heights
    ]

    def xy(point: np.ndarray) -> list[float]:
        return [round(float(v), 1) + 0.0 for v in point]

    doc = {
        "format": LEG_MODEL_FORMAT,
        "version": LEG_MODEL_VERSION,
        "leg": leg,
        "units": "mm",
        "frame": LEG_MODEL_FRAME,
        "estimator_version": SCANNED_VERSION,
        "prior_version": LEGFORM_VERSION,
        "leg_length_mm": round(length, 1),
        "rings": [
            {
                "t": round(float(t), 2),
                "center": xy((ring.min(axis=0) + ring.max(axis=0)) / 2),
                "crest": xy(ring[int(np.argmax(ring[:, 1]))]),
                "points": [xy(p) for p in ring],
            }
            for t, ring in zip(heights, rings, strict=True)
        ],
        "fit_check": "none",
        "fit_action": None,
    }
    parse_leg_model(doc)
    return doc
