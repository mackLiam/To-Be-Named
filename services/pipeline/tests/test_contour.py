"""The guard read off a leg, against the numbers the app's preview gives.

Regenerate the shared fixture (only when the recipe changes, in both languages) with
    python tests/test_contour.py
    pnpm -s prettier --write packages/shared/tests/fixtures/guard-values-v1.json
and then run the app's tests, which work the same cases out on their own.
"""

import json
from pathlib import Path
from typing import Any

import pytest

from forms_pipeline.cad.contour import ContourError, Placement
from forms_pipeline.cad.model import ContourWrap, CrestSplineV1Profile, LegContourV1Profile, Wrap
from forms_pipeline.cad.profile import ProfileError, apply_profile
from forms_pipeline.contract import MEASUREMENT_KEYS

FIXTURES = Path(__file__).parents[3] / "packages/shared/tests/fixtures"
VALUES = FIXTURES / "guard-values-v1.json"
LEGS = ("valid-python-output", "valid-none-right")
PLACEMENTS: tuple[dict[str, float] | None, ...] = (
    None,
    {"size": 1.15, "up": 0.0, "around": 0.0},
    {"size": 0.6, "up": 0.26, "around": 0.0},
    {"size": 0.6, "up": -0.23, "around": 0.35},
    {"size": 0.85, "up": 0.03, "around": -0.35},
)
WRAP = ContourWrap(inner=0.8, outer=0.92)


def leg(name: str) -> dict[str, Any]:
    return json.loads((FIXTURES / "leg-model-v1" / f"{name}.json").read_text())


def values(
    name: str, placement: dict[str, float] | None = None, wrap: ContourWrap = WRAP
) -> dict[str, float]:
    profile = LegContourV1Profile(kind="leg_contour_v1", wrap=wrap)
    return apply_profile({}, profile, leg_model=leg(name), placement=placement)


@pytest.mark.parametrize("i", range(len(LEGS) * len(PLACEMENTS)))
def test_the_guard_ordered_is_the_guard_on_screen(i: int) -> None:
    case = json.loads(VALUES.read_text())["cases"][i]
    got = values(case["leg_model"], case["placement"], ContourWrap(**case["wrap"]))
    assert list(got) == list(MEASUREMENT_KEYS)
    assert got == pytest.approx(case["values"], abs=0.02)


def test_a_guard_is_as_long_as_the_leg_it_covers() -> None:
    # Leg_Length says how far apart the slices are, so half a guard is half of it.
    whole = values("valid-python-output")["Leg_Length"]
    assert whole == pytest.approx(380.0)
    smaller = values("valid-python-output", {"size": 0.7, "up": 0.0, "around": 0.0})
    assert smaller["Leg_Length"] == pytest.approx(380.0 * 0.7, abs=0.01)


def test_the_mirror_of_a_leg_gets_the_same_values() -> None:
    left = leg("valid-python-output")
    right = {**left, "leg": "R"}
    right["rings"] = [
        {
            **ring,
            "center": [-ring["center"][0], ring["center"][1]],
            "crest": [-ring["crest"][0], ring["crest"][1]],
            "points": [[-x, y] for x, y in reversed(ring["points"])],
        }
        for ring in left["rings"]
    ]
    profile = LegContourV1Profile(kind="leg_contour_v1", wrap=WRAP)
    placement = {"size": 0.8, "up": 0.05, "around": 0.2}
    a, b = (apply_profile({}, profile, leg_model=m, placement=placement) for m in (left, right))
    assert b == pytest.approx(a, abs=0.02)


def test_a_moved_guard_is_refused_by_a_model_that_cannot_follow() -> None:
    profile = CrestSplineV1Profile(
        kind="crest_spline_v1", wrap=Wrap(inner_shin=0.35, inner_calf=0.6, outer=0.7)
    )
    leg_values = {key: 100.0 for key in MEASUREMENT_KEYS}
    assert apply_profile(leg_values, profile, placement=None)
    with pytest.raises(ProfileError, match="moved or resized"):
        apply_profile(leg_values, profile, placement={"size": 0.8, "up": 0.0, "around": 0.0})


def test_no_leg_model_or_a_broken_one_fails_without_saying_what_was_in_it() -> None:
    profile = LegContourV1Profile(kind="leg_contour_v1", wrap=WRAP)
    with pytest.raises(ProfileError, match="no leg model"):
        apply_profile({}, profile)
    broken = {**leg("valid-python-output"), "leg_length_mm": 98765.4}
    with pytest.raises(ProfileError) as error:
        apply_profile({}, profile, leg_model=broken)
    assert "98765" not in str(error.value)


@pytest.mark.parametrize(
    "placement",
    [
        {"size": 1.0, "up": 0.0},
        {"size": "1", "up": 0.0, "around": 0.0},
        {"size": True, "up": 0.0, "around": 0.0},
        {"size": float("nan"), "up": 0.0, "around": 0.0},
        {"size": 1.0, "up": 0.5, "around": 0.0},
        {"size": 0.0, "up": 0.0, "around": 0.0},
        {"size": 1.0, "up": 0.0, "around": 0.0, "tilt": 0.0},
    ],
)
def test_a_placement_that_is_not_one_is_refused(placement: dict[str, Any]) -> None:
    with pytest.raises(ContourError):
        Placement.parse(placement)


if __name__ == "__main__":
    cases = [
        {
            "leg_model": name,
            "wrap": WRAP.model_dump(),
            "placement": placement,
            "values": values(name, placement),
        }
        for name in LEGS
        for placement in PLACEMENTS
    ]
    VALUES.write_text(json.dumps({"cases": cases}, indent=2) + "\n")
