"""Puts every guard on a sample leg and on the newest saved scans, for to_freecad.py.

Uses the pipeline's own print step (cad/wrap.py), so what opens in FreeCAD is what would be
printed. The scans are private and stay on this Mac.
"""

import json
from pathlib import Path

import numpy as np
from forms_pipeline.cad.contour import Placement, Skin
from forms_pipeline.cad.model import ContourWrap
from forms_pipeline.cad.stl import binary_stl
from forms_pipeline.cad.wrap import _check_solid, read_design, wrap_design
from forms_pipeline.shape.contract import parse_leg_model
from scipy.interpolate import CubicSpline

HERE = Path(__file__).parent
REPO = HERE.parents[1]
WORK = HERE / "work"
PRINT = HERE.parent / "print-files"
SCANS = WORK / "scans.txt"  # newest finished scan of each leg, from update.sh
SAMPLE = REPO / "packages/shared/tests/fixtures/leg-model-v1/valid-python-output.json"
# As far round the leg as the app's preview (DEFAULT_TEMPLATE in fitPreview.ts).
WRAP = ContourWrap(inner=0.8, outer=0.92)
SHOP_NAMES = {"mvp-1": "Custom Shin Guard"}
# The model leg every design is drawn on: SLICES in packages/shared/src/guardDesignBuild.ts.
MODEL_LEG = [
    ((-25, -15.6), (-15, -7.8), (0, 0), (30, -13)),
    ((-30, -19.5), (-18, -10.4), (0, 0), (38, -16.9)),
    ((-35, -23.4), (-20, -13), (0, 0), (45, -18.2)),
    ((-40, -20.8), (-22, -11.7), (0, 0), (50, -18.2)),
]


def title(stem: str) -> str:
    return SHOP_NAMES.get(stem, stem.replace("-", " ").title())


def leg_mesh(model) -> np.ndarray:
    skin = Skin(model)
    heights = np.linspace(0, model.leg_length_mm, 80)
    turns = np.linspace(-np.pi, np.pi, 96, endpoint=False)
    rings = np.array([[(*skin.at(z, a), z) for a in turns] for z in heights])
    quads = []
    for k in range(len(heights) - 1):
        a, b = rings[k], rings[k + 1]
        a2, b2 = np.roll(a, -1, axis=0), np.roll(b, -1, axis=0)
        quads += [np.stack([a, b, a2], 1), np.stack([a2, b, b2], 1)]
    return np.concatenate(quads)


def model_leg_curves() -> list[list[list[float]]]:
    curves = []
    for points in MODEL_LEG:
        p = np.array(points)
        at = np.append(0, np.cumsum(np.hypot(*np.diff(p, axis=0).T) ** 0.3))
        curve = CubicSpline(at, p, bc_type="natural")
        curves.append(curve(np.linspace(0, at[-1], 25)).round(4).tolist())
    return curves


def main() -> None:
    legs = {"sample": parse_leg_model(json.loads(SAMPLE.read_text()))}
    if SCANS.exists():
        for scan in json.loads(SCANS.read_text()):
            side = "left" if scan["leg"] == "L" else "right"
            legs[side] = parse_leg_model(scan["model"])
            print(f"{side} leg: scanned {scan['created_at'][:16]} UTC")
    PRINT.mkdir(exist_ok=True)
    for key, model in legs.items():
        (WORK / f"leg-{key}.stl").write_bytes(binary_stl(leg_mesh(model)))

    shop = sorted((REPO / "packages/shared/guard-designs").glob("*.json"))
    mine = sorted(p for p in WORK.glob("*.json") if p.name != "plan.json")
    guards = []
    for path in shop + mine:
        design = read_design(json.loads(path.read_text()))
        name = title(path.stem)
        for key, model in legs.items():
            for part in wrap_design(design, model, WRAP, Placement()):
                _check_solid(part)
                file = WORK / f"{path.stem}-{key}-{part.id}.stl"
                file.write_bytes(binary_stl(part.points[part.faces]))
                guards.append({"name": name, "leg": key, "part": part.id, "file": file.name})
                if key != "sample":
                    low, high = part.points.min(axis=0), part.points.max(axis=0)
                    stand = np.array([(low[0] + high[0]) / 2, (low[1] + high[1]) / 2, low[2]])
                    out = PRINT / f"{name} - {key} - {part.id}.stl"
                    out.write_bytes(binary_stl((part.points - stand)[part.faces]))
    plan = {"guards": guards, "legs": list(legs), "curves": model_leg_curves()}
    (WORK / "plan.json").write_text(json.dumps(plan))


if __name__ == "__main__":
    main()
