"""Accuracy of the LiDAR depth reconstruction (reconstruct/depth.py) on simulated sweeps.

Synthetic geometry only, no body data: the truth leg and sensor model of
tests/lidar_synth.py at the iPhone's 256 x 192 depth resolution. Run from
services/pipeline:

    .venv/bin/python scripts/depth_accuracy.py [--seeds N] [--scenario NAME ...] [--no-hint]

Prints a markdown table, per scenario over N seeds: retakes (ReconstructionQualityError,
with their reasons), the Leg_Length error (signed mean and max abs), the mean and max
abs OW and OD error over S1..S4 (extraction/measure.py on the mesh, given the
reconstruction's anterior_world as the measure step is, against the truth leg measured
in its anatomical frame; --no-hint compares both in extraction's PCA frame instead),
the fixed-frame shape error (section extents along the leg's own axes, which leaves out
extraction's orientation) and the shortest leg measured relative to truth. Errors are
reconstructed minus true, in mm.
"""

from __future__ import annotations

import argparse
import sys
from dataclasses import replace
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tests"))

import lidar_synth as ls  # noqa: E402
from test_silhouette import FLOOR_Y  # noqa: E402

from forms_pipeline.extraction.measure import SLICE_FRACTIONS  # noqa: E402
from forms_pipeline.reconstruct import ReconstructionQualityError  # noqa: E402
from forms_pipeline.reconstruct.depth import reconstruct_depth  # noqa: E402

REALISTIC = ls.SweepConfig(noise=ls.NoiseConfig.realistic())
SCENARIOS: dict[str, ls.SweepConfig] = {
    "clean": ls.SweepConfig(),
    "realistic": REALISTIC,
    "noise x3": replace(REALISTIC, noise=ls.NoiseConfig.realistic(3.0)),
    "span 120": replace(REALISTIC, span_deg=120.0),
    "span 180": replace(REALISTIC, span_deg=180.0),
    "span 270": replace(REALISTIC, span_deg=270.0),
    "knee 0": replace(REALISTIC, flexion_deg=0.0),
    "knee 30": replace(REALISTIC, flexion_deg=30.0),
    "knee 60": replace(REALISTIC, flexion_deg=60.0),
    "knee 90": replace(REALISTIC, flexion_deg=90.0),
    "sway 0": replace(REALISTIC, noise=ls.NoiseConfig.realistic(sway_m=0.0)),
    "sway 5 mm": replace(REALISTIC, noise=ls.NoiseConfig.realistic(sway_m=0.005)),
    "sway 10 mm": replace(REALISTIC, noise=ls.NoiseConfig.realistic(sway_m=0.010)),
}
_OW = [f"{s}_OW" for s in SLICE_FRACTIONS]
_OD = [f"{s}_OD" for s in SLICE_FRACTIONS]


def run(cfg: ls.SweepConfig, hint: bool) -> tuple[dict[str, float], np.ndarray] | str:
    """(measurement errors, fixed-frame shape errors) of one sweep, or the retake reason."""
    try:
        result = reconstruct_depth(ls.render_sweep(cfg), FLOOR_Y)
    except ReconstructionQualityError as exc:
        return str(exc).split(";")[0].split(".")[0]
    anterior = result.artifacts["anterior_world"] if hint else None
    truth = ls.truth_values(ls.TRUE_ANTERIOR if hint else None)
    values = ls.measure_mesh_m(result.mesh, anterior)
    errors = {k: values[k] - truth[k] for k in ["Leg_Length", *_OW, *_OD]}
    return errors, ls.shape_errors_mm(result.mesh, cfg)


def _fmt(x: float) -> str:
    return "-" if not np.isfinite(x) else f"{x:+.1f}"


def _abs(x: float) -> str:
    return "-" if not np.isfinite(x) else f"{x:.1f}"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--seeds", type=int, default=4)
    parser.add_argument("--scenario", action="append", choices=list(SCENARIOS))
    parser.add_argument(
        "--no-hint", action="store_true", help="measure in the PCA frame, without anterior_world"
    )
    args = parser.parse_args()
    names = args.scenario or list(SCENARIOS)
    print(
        "| scenario | runs | retakes | Leg_Length mean | Leg_Length max abs | OW mean abs | "
        "OW max abs | OD mean abs | OD max abs | shape mean abs | shape max abs | "
        "shortest | retake reasons |"
    )
    print("|---|---|---|---|---|---|---|---|---|---|---|---|---|")
    cache: dict[ls.SweepConfig, tuple[dict[str, float], np.ndarray] | str] = {}
    for name in names:
        outcomes = []
        for seed in range(args.seeds):
            cfg = replace(SCENARIOS[name], seed=seed)
            if cfg not in cache:
                cache[cfg] = run(cfg, hint=not args.no_hint)
            outcomes.append(cache[cfg])
        measured = [o for o in outcomes if not isinstance(o, str)]
        reasons = sorted({o for o in outcomes if isinstance(o, str)})
        nan = float("nan")
        if measured:
            leg = np.array([m[0]["Leg_Length"] for m in measured])
            ow = np.abs([[m[0][k] for k in _OW] for m in measured])
            od = np.abs([[m[0][k] for k in _OD] for m in measured])
            shape = np.abs(np.array([m[1] for m in measured]))
            stats = [
                leg.mean(),
                np.abs(leg).max(),
                ow.mean(),
                ow.max(),
                od.mean(),
                od.max(),
                np.nanmean(shape),
                np.nanmax(shape),
                leg.min(),
            ]
        else:
            stats = [nan] * 9
        cells = [_fmt(stats[0])] + [_abs(x) for x in stats[1:8]] + [_fmt(stats[8])]
        print(
            f"| {name} | {len(outcomes)} | {len(outcomes) - len(measured)} | "
            + " | ".join(cells)
            + f" | {'; '.join(reasons) or '-'} |"
        )


if __name__ == "__main__":
    main()
