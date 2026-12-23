"""A design bent onto a leg, against what the app draws.

Regenerate the shared fixture (only when the steps change, in both languages) with
    python tests/test_wrap.py
    pnpm -s prettier --write packages/shared/tests/fixtures/wrapped-guard-v1.json
and then run the app's tests, which work the same cases out on their own.
"""

import io
import json
from pathlib import Path
from typing import Any

import numpy as np
import pytest
import trimesh

from forms_pipeline.cad.contour import Placement
from forms_pipeline.cad.dispatch import CadDispatcher
from forms_pipeline.cad.model import ContourWrap, DescriptorError
from forms_pipeline.cad.wrap import (
    Mesh,
    WrapError,
    _check_solid,
    read_design,
    wrap_design,
    wrapped_stl,
)
from forms_pipeline.config import Settings
from forms_pipeline.shape.contract import LegModel, parse_leg_model

SHARED = Path(__file__).parents[3] / "packages/shared"
POINTS = SHARED / "tests/fixtures/wrapped-guard-v1.json"
WRAP = ContourWrap(inner=0.8, outer=0.92)
CASES = [
    ("oval", "valid-python-output", None),
    ("oval", "valid-none-right", {"size": 0.7, "up": 0.1, "around": 0.3}),
    ("mvp-1", "valid-none-right", None),
    ("mvp-1", "valid-python-output", {"size": 1.15, "up": 0.0, "around": -0.3}),
]


def design(name: str) -> dict[str, Any]:
    return json.loads((SHARED / f"guard-designs/{name}.json").read_text())


def leg(name: str) -> LegModel:
    path = SHARED / f"tests/fixtures/leg-model-v1/{name}.json"
    return parse_leg_model(json.loads(path.read_text()))


def worn(name: str, leg_name: str, placement: dict[str, float] | None) -> np.ndarray:
    where = Placement() if placement is None else Placement.parse(placement)
    parts = wrap_design(read_design(design(name)), leg(leg_name), WRAP, where)
    return parts[0].points


@pytest.mark.parametrize("i", range(len(CASES)))
def test_what_is_printed_is_what_was_on_screen(i: int) -> None:
    case = json.loads(POINTS.read_text())["cases"][i]
    got = worn(case["design"], case["leg_model"], case["placement"])
    assert got[:: case["every"]] == pytest.approx(np.array(case["points"]), abs=0.01)


@pytest.mark.parametrize("name", sorted(p.stem for p in (SHARED / "guard-designs").glob("*.json")))
@pytest.mark.parametrize("size", [0.6, 1.0, 1.15])
def test_every_design_is_printable_on_either_leg(name: str, size: float) -> None:
    for leg_name in ("valid-python-output", "valid-none-right"):
        stl, artifacts = wrapped_stl(
            read_design(design(name)), leg(leg_name), WRAP, Placement(size)
        )
        made = trimesh.load(io.BytesIO(stl), file_type="stl")
        assert made.volume > 0
        assert made.bounds[0][2] == pytest.approx(0, abs=1e-4)  # stands on the bed
        assert made.extents[2] == pytest.approx(0.6 * size * leg(leg_name).leg_length_mm, abs=3)
        assert artifacts["parts"] == [part["id"] for part in design(name)["parts"]]


def _dispatch(**given: Any) -> Any:
    model = {
        "provider": "guard_design",
        "schema_version": "1.1.0",
        "ref": {},
        "profile": {"kind": "leg_contour_v1", "wrap": {"inner": 0.8, "outer": 0.92}},
    }
    return CadDispatcher(settings=Settings(_env_file=None)).generate(
        "job-1", {}, {**model, **given.pop("model", {})}, **given
    )


def test_a_product_can_be_made_from_its_own_design() -> None:
    path = SHARED / "tests/fixtures/leg-model-v1/valid-none-right.json"
    given = {"leg": "R", "leg_model": json.loads(path.read_text()), "design": design("oval")}
    placement = {"size": 0.8, "up": 0.05, "around": 0.1}
    result = _dispatch(**given, placement=placement)
    # Already the right leg's: not mirrored a second time.
    expected, _ = wrapped_stl(
        read_design(design("oval")), leg("valid-none-right"), WRAP, Placement(**placement)
    )
    assert result.stl_bytes == expected
    assert result.artifacts == {"parts": ["shell", "foam"], "profile_kind": "leg_contour_v1"}

    for missing in ("leg_model", "design"):
        with pytest.raises(WrapError):
            _dispatch(**{**given, missing: None})
    with pytest.raises(DescriptorError, match="leg_contour_v1"):
        _dispatch(**given, model={"profile": {"kind": "identity"}})


def test_a_part_with_a_hole_or_inside_out_is_never_printed() -> None:
    box = trimesh.creation.box((1, 1, 1))
    points, faces = np.array(box.vertices), np.array(box.faces)
    _check_solid(Mesh("box", points, faces))
    with pytest.raises(WrapError, match="holes"):
        _check_solid(Mesh("box", points, faces[1:]))
    with pytest.raises(WrapError, match="inside out"):
        _check_solid(Mesh("box", points, faces[:, ::-1]))


@pytest.mark.parametrize(
    "damage",
    [
        None,
        {"format": "x"},
        {"version": 2},
        {"parts": []},
        {"parts": [{"id": "a"}]},
        {"parts": [{"id": "a", "vertices": "!", "indices": "AAAA"}]},
        {"parts": [{"id": "a", "vertices": "AAAA", "indices": "AAAA"}]},
    ],
)
def test_a_damaged_design_is_refused(damage: dict[str, Any] | None) -> None:
    with pytest.raises(WrapError):
        read_design(None if damage is None else {**design("oval"), **damage})


if __name__ == "__main__":
    cases = []
    for name, leg_name, placement in CASES:
        points = worn(name, leg_name, placement)
        every = len(points) // 60
        cases.append(
            {
                "design": name,
                "leg_model": leg_name,
                "wrap": WRAP.model_dump(),
                "placement": placement,
                "every": every,
                "points": points[::every].round(3).tolist(),
            }
        )
    POINTS.write_text(json.dumps({"cases": cases}) + "\n")
