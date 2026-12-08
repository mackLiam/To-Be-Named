"""Compare two bench results (or a committed baseline) and flag regressions.

Per capture type, a regression is any of: more silent-bad cases, more invalid or
errored cases, a retake rate up by more than Thresholds.retake_points, or a
Leg_Length, OW or OD p90 absolute error up by more than Thresholds.p90_mm.
Families are listed for diagnosis only; they are too small to gate on.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from forms_pipeline.bench import BenchError
from forms_pipeline.bench.score import LEG_LENGTH, V1_CAD_GROUPS, WIDTH_GROUPS, measurement_group

BASELINE_FORMAT = "forms.scan-bench-baseline"
RESULTS_FORMAT = "forms.scan-bench-results"
MAX_RESULTS_BYTES = 256 * 1024 * 1024


@dataclass(frozen=True)
class Thresholds:
    retake_points: float = 5.0
    p90_mm: float = 0.5
    silent_bad_increase: int = 0
    failures_increase: int = 0


def load_summary(path: Path) -> dict[str, Any]:
    """A results.json or a baseline file: {"corpus", "code", "summary", "cases"}."""
    if not path.is_file() or path.stat().st_size > MAX_RESULTS_BYTES:
        raise BenchError(f"{path} is not a readable results file")
    try:
        doc = json.loads(path.read_bytes())
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise BenchError(f"{path} is not valid JSON") from exc
    if not isinstance(doc, dict) or doc.get("format") not in (RESULTS_FORMAT, BASELINE_FORMAT):
        raise BenchError(f"{path} is not a bench results or baseline file")
    if not isinstance(doc.get("summary"), dict) or "by_type" not in doc["summary"]:
        raise BenchError(f"{path} has no summary")
    return doc


def _round(value: Any) -> Any:
    if isinstance(value, float):
        return round(value, 3)
    if isinstance(value, dict):
        return {k: _round(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_round(v) for v in value]
    return value


def baseline_from_results(results: dict[str, Any]) -> dict[str, Any]:
    """The committed baseline: the summary plus one compact line per case, no pixels."""
    cases = []
    for r in results["cases"]:
        errors = r.get("errors_mm") or {}
        widths = [abs(e) for k, e in errors.items() if measurement_group(k) in WIDTH_GROUPS]
        cases.append(
            {
                "case_id": r["case_id"],
                "outcome": r["outcome"],
                "method_used": r.get("method_used"),
                "leg_length_err_mm": errors.get(LEG_LENGTH),
                "ow_od_max_abs_err_mm": max(widths) if widths else None,
                "silent_bad": r.get("silent_bad"),
            }
        )
    return _round(
        {
            "format": BASELINE_FORMAT,
            "version": 1,
            "corpus": results.get("corpus"),
            "code": results.get("code"),
            "summary": results["summary"],
            "cases": cases,
        }
    )


@dataclass(frozen=True)
class Check:
    scope: str
    metric: str
    baseline: float | None
    new: float | None
    regressed: bool

    @property
    def delta(self) -> float | None:
        if self.baseline is None or self.new is None:
            return None
        return self.new - self.baseline


def _p90(block: dict[str, Any], group: str) -> float | None:
    return block["groups"].get(group, {}).get("p90_abs")


def compare(
    baseline: dict[str, Any], new: dict[str, Any], thresholds: Thresholds | None = None
) -> tuple[list[Check], list[str]]:
    """Gated checks per capture type, and warnings (corpus or coverage mismatches)."""
    thresholds = thresholds or Thresholds()
    warnings = []
    for key in ("suite", "seed", "generator_version"):
        a, b = (baseline.get("corpus") or {}).get(key), (new.get("corpus") or {}).get(key)
        if a != b:
            warnings.append(f"corpus {key} differs: baseline {a!r}, new {b!r}")
    old_types, new_types = baseline["summary"]["by_type"], new["summary"]["by_type"]
    checks: list[Check] = []
    for ctype in sorted(set(old_types) | set(new_types)):
        if ctype not in old_types or ctype not in new_types:
            side = "new" if ctype in new_types else "baseline"
            warnings.append(f"capture type {ctype} is only in the {side} results")
            continue
        a, b = old_types[ctype], new_types[ctype]
        if a["cases"] != b["cases"]:
            warnings.append(f"{ctype}: case count differs ({a['cases']} vs {b['cases']})")
        checks.append(
            Check(
                ctype,
                "silent bad",
                a["silent_bad"],
                b["silent_bad"],
                b["silent_bad"] - a["silent_bad"] > thresholds.silent_bad_increase,
            )  # fmt: skip
        )
        fa, fb = a["errors"] + a["invalid"], b["errors"] + b["invalid"]
        checks.append(
            Check(ctype, "errors + invalid", fa, fb, fb - fa > thresholds.failures_increase)
        )
        ra, rb = 100 * a["retake_rate"], 100 * b["retake_rate"]
        checks.append(Check(ctype, "retake %", ra, rb, rb - ra > thresholds.retake_points))
        for group in V1_CAD_GROUPS:
            pa, pb = _p90(a, group), _p90(b, group)
            worse = pa is not None and pb is not None and pb - pa > thresholds.p90_mm
            if pa is not None and pb is None:
                warnings.append(f"{ctype}: no measured {group} in the new results")
            checks.append(Check(ctype, f"{group} p90 abs mm", pa, pb, worse))
    return checks, warnings


def family_changes(baseline: dict[str, Any], new: dict[str, Any]) -> list[str]:
    """Families whose retakes, silent-bad count or failures changed (diagnosis only)."""
    old, cur = baseline["summary"]["by_family"], new["summary"]["by_family"]
    lines = []
    for key in sorted(set(old) | set(cur)):
        a, b = old.get(key), cur.get(key)
        if a is None or b is None:
            lines.append(f"{key}: only in the {'new' if a is None else 'baseline'} results")
            continue
        parts = []
        for metric in ("retakes", "silent_bad", "errors", "invalid"):
            if a[metric] != b[metric]:
                parts.append(f"{metric} {a[metric]} -> {b[metric]}")
        if parts:
            lines.append(f"{key}: " + ", ".join(parts))
    return lines


def _fmt(v: float | None) -> str:
    return "-" if v is None else f"{v:.2f}"


def render(checks: list[Check], warnings: list[str], families: list[str]) -> str:
    lines = [f"{'scope':<10} {'metric':<22} {'baseline':>9} {'new':>9} {'delta':>8}  verdict"]
    for c in checks:
        delta = "-" if c.delta is None else f"{c.delta:+.2f}"
        verdict = "REGRESSED" if c.regressed else "ok"
        lines.append(
            f"{c.scope:<10} {c.metric:<22} {_fmt(c.baseline):>9} {_fmt(c.new):>9} "
            f"{delta:>8}  {verdict}"
        )
    if families:
        lines += ["", "Family changes (not gated):"] + [f"  {f}" for f in families]
    if warnings:
        lines += ["", "Warnings:"] + [f"  {w}" for w in warnings]
    regressed = sum(c.regressed for c in checks)
    lines += ["", f"{regressed} regression(s)" if regressed else "No regressions."]
    return "\n".join(lines)
