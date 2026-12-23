import io

import numpy as np
import pytest
import trimesh

from forms_pipeline.cad.stl import StlError, mirrored
from forms_pipeline.onshape.client import DRY_RUN_STL


def _wedge() -> trimesh.Trimesh:
    """A solid with no left-right symmetry."""
    corners = [[0, 0, 0], [7, 0, 0], [0, 3, 0], [0, 0, 2]]
    return trimesh.convex.convex_hull(np.array(corners, dtype=float))


def _load(stl: bytes) -> trimesh.Trimesh:
    return trimesh.load(io.BytesIO(stl), file_type="stl")


def test_the_mirror_is_the_same_solid_the_other_way_round() -> None:
    stl = _wedge().export(file_type="stl")
    out = _load(mirrored(stl))
    assert out.bounds.tolist() == [[-7, 0, 0], [0, 3, 2]]
    assert out.is_watertight
    # Positive only while the faces point outward.
    assert out.volume == pytest.approx(_wedge().volume)
    assert mirrored(mirrored(stl)) == stl


def test_the_dry_run_has_nothing_to_mirror() -> None:
    assert mirrored(DRY_RUN_STL) == DRY_RUN_STL


@pytest.mark.parametrize("stl", [b"", b"<html>", b"solid x\nfacet normal 0 0 1\n", b"\0" * 84])
def test_anything_else_is_refused_not_passed_on_as_a_left_guard(stl: bytes) -> None:
    with pytest.raises(StlError):
        mirrored(stl)
