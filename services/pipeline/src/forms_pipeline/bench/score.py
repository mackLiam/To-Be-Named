"""Pure scoring: truth files, per-case errors, the scoreboard and its markdown.

Errors are measured minus true, in mm. A case is scored on whatever truth it has
(a real scan may carry only a taped Leg_Length or a girth). "Silent bad" is the
dangerous outcome: the scan measured without asking for a retake, yet Leg_Length is
off by more than LEG_LENGTH_TOL_MM or an OW or OD by more than WIDTH_TOL_MM.
"""

from __future__ import annotations

import json
import math
import re
from collections.abc import Iterable, Sequence
from pathlib import Path
from typing import Any

import numpy as np

from forms_pipeline.bench import BenchError
from forms_pipeline.bench.leg import CIRCUMFERENCE_KEYS
from forms_pipeline.contract import MEASUREMENT_KEYS
from forms_pipeline.extraction.measure import SLICE_FRACTIONS

TRUTH_FORMAT = "forms.scan-bench-truth"
TRUTH_SOURCES = frozenset({"synthetic", "phantom", "real"})
CAPTURE_TYPES = ("standard", "lidar")
MAX_TRUTH_BYTES = 1024 * 1024
FAMILY_RE = re.compile(r"^[a-z0-9_]{1,64}$")

# Provisional product tolerances (the guard still fits within them).
LEG_LENGTH_TOL_MM = 15.0
WIDTH_TOL_MM = 6.0

LEG_LENGTH = "Leg_Length"


def measurement_group(key: str) -> str:
    """S1_OW -> OW; keys without a slice prefix are their own group (Leg_Length)."""
    prefix, _, dim = key.partition("_")
    return dim if prefix in SLICE_FRACTIONS and dim else key


GROUPS: tuple[str, ...] = tuple(dict.fromkeys(measurement_group(k) for k in MEASUREMENT_KEYS))
# cad/profile.py builds the v1 guard from Leg_Length, OW and OD only; the inner and
# outer half widths and depths are reported but do not reach the print.
V1_CAD_GROUPS = (LEG_LENGTH, "OW", "OD")
WIDTH_GROUPS = ("OW", "OD")
CIRC_GROUPS = {"S1-S4": tuple(SLICE_FRACTIONS), "calf_max": ("calf_max",),
               "ankle_min": ("ankle_min",)}  # fmt: skip


# --- truth -------------------------------------------------------------------------------


def _number_map(raw: Any, allowed: Iterable[str], what: str) -> dict[str, float]:
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise BenchError(f"truth {what} is not an object")
    allowed = set(allowed)
    unknown = sorted(set(raw) - allowed)
    if unknown:
        raise BenchError(f"truth {what} has unknown keys {unknown}")
    out: dict[str, float] = {}
    for key, value in raw.items():
        if (
            not isinstance(value, int | float)
            or isinstance(value, bool)
            or not math.isfinite(value)
            or value <= 0
        ):
            raise BenchError(f"truth {what}.{key} is not a positive number of mm")
        out[key] = float(value)
    return out


def parse_truth(data: bytes) -> dict[str, Any]:
    """Validate a truth.json (docs/SCAN-BENCH.md) and return its normalised fields."""
    if len(data) > MAX_TRUTH_BYTES:
        raise BenchError("truth.json is too large")
    try:
        doc = json.loads(data)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise BenchError("truth.json is not valid JSON") from exc
    if not isinstance(doc, dict) or doc.get("format") != TRUTH_FORMAT or doc.get("version") != 1:
        raise BenchError(f"truth.json must have format {TRUTH_FORMAT!r} and version 1")
    source = doc.get("source")
    if source not in TRUTH_SOURCES:
        raise BenchError(f"truth.json source must be one of {sorted(TRUTH_SOURCES)}")
    capture_type = doc.get("capture_type")
    if capture_type is not None and capture_type not in CAPTURE_TYPES:
        raise BenchError(f"truth.json capture_type must be one of {list(CAPTURE_TYPES)}")
    family = doc.get("family", None if source == "synthetic" else source)
    if not isinstance(family, str) or not FAMILY_RE.fullmatch(family):
        raise BenchError("truth.json family must be 1..64 of [a-z0-9_]")
    anterior = doc.get("anterior_world")
    if anterior is not None and not (
        isinstance(anterior, list)
        and len(anterior) == 3
        and all(isinstance(v, int | float) and not isinstance(v, bool) for v in anterior)
        and all(math.isfinite(v) for v in anterior)
        and any(anterior)
    ):
        raise BenchError("truth.json anterior_world must be a nonzero 3-vector or null")
    return {
        "source": source,
        "capture_type": capture_type,
        "family": family,
        "measurements_mm": _number_map(
            doc.get("measurements_mm"), MEASUREMENT_KEYS, "measurements_mm"
        ),  # fmt: skip
        "circumferences_mm": _number_map(
            doc.get("circumferences_mm"), CIRCUMFERENCE_KEYS, "circumferences_mm"
        ),  # fmt: skip
        "anterior_world": None if anterior is None else [float(v) for v in anterior],
        "truth_gate_violations": list(doc.get("truth_gate_violations") or []),
    }


def load_truth(case_dir: Path) -> dict[str, Any] | None:
    path = case_dir / "truth.json"
    if not path.is_file():
        return None
    return parse_truth(path.read_bytes())


# --- one case -----------------------------------------------------------------------------


def errors_mm(truth: dict[str, float], measured: dict[str, float] | None) -> dict[str, float]:
    if not measured:
        return {}
    return {k: measured[k] - v for k, v in truth.items() if k in measured}


def silent_bad(outcome: str, errors: dict[str, float]) -> bool | None:
    """True or False for a measured case with Leg_Length or OW/OD truth, else None."""
    if outcome != "measured":
        return None
    judged = [k for k in errors if k == LEG_LENGTH or measurement_group(k) in WIDTH_GROUPS]
    if not judged:
        return None
    return any(
        abs(errors[k]) > (LEG_LENGTH_TOL_MM if k == LEG_LENGTH else WIDTH_TOL_MM) for k in judged
    )


def angle_deg(a: Sequence[float] | None, b: Sequence[float] | None) -> float | None:
    if a is None or b is None:
        return None
    va, vb = np.asarray(a, float), np.asarray(b, float)
    na, nb = np.linalg.norm(va), np.linalg.norm(vb)
    if not (na > 0 and nb > 0):
        return None
    return float(np.degrees(np.arccos(np.clip(va @ vb / (na * nb), -1.0, 1.0))))


# --- the scoreboard -------------------------------------------------------------------------


def stats(values: Sequence[float]) -> dict[str, float | int | None]:
    arr = np.asarray(values, dtype=float)
    if arr.size == 0:
        return {"n": 0, "bias": None, "mean_abs": None, "p90_abs": None, "max_abs": None}
    absolute = np.abs(arr)
    return {
        "n": int(arr.size),
        "bias": float(arr.mean()),
        "mean_abs": float(absolute.mean()),
        "p90_abs": float(np.percentile(absolute, 90)),
        "max_abs": float(absolute.max()),
    }


def summarize_rows(rows: Sequence[dict[str, Any]]) -> dict[str, Any]:
    n = len(rows)
    outcomes = [r["outcome"] for r in rows]
    retakes = outcomes.count("retake")
    judged = [r["silent_bad"] for r in rows if r.get("silent_bad") is not None]
    runtimes = [r["runtime_s"] for r in rows if r.get("runtime_s") is not None]
    groups = {g: stats([e for r in rows for k, e in (r.get("errors_mm") or {}).items()
                        if measurement_group(k) == g]) for g in GROUPS}  # fmt: skip
    circ = {
        name: stats(
            [
                e
                for r in rows
                for k, e in (r.get("circumference_errors_mm") or {}).items()
                if k in keys
            ]
        )  # fmt: skip
        for name, keys in CIRC_GROUPS.items()
    }
    reasons: dict[str, int] = {}
    for r in rows:
        if r["outcome"] == "retake" and r.get("reason"):
            reasons[r["reason"]] = reasons.get(r["reason"], 0) + 1
    return {
        "cases": n,
        "measured": outcomes.count("measured"),
        "retakes": retakes,
        "invalid": outcomes.count("invalid"),
        "errors": outcomes.count("error"),
        "retake_rate": retakes / n if n else 0.0,
        "silent_bad": int(sum(judged)),
        "silent_bad_judged": len(judged),
        "median_runtime_s": float(np.median(runtimes)) if runtimes else None,
        "groups": groups,
        "circumference": circ,
        "retake_reasons": dict(sorted(reasons.items(), key=lambda kv: (-kv[1], kv[0]))),
    }


def summarize(rows: Sequence[dict[str, Any]]) -> dict[str, Any]:
    """Per capture type and per (capture type, family): the scoreboard's numbers."""
    by_type: dict[str, list[dict[str, Any]]] = {}
    by_family: dict[str, list[dict[str, Any]]] = {}
    for r in rows:
        by_type.setdefault(r["capture_type"], []).append(r)
        by_family.setdefault(f"{r['capture_type']}/{r['family']}", []).append(r)
    return {
        "by_type": {k: summarize_rows(v) for k, v in sorted(by_type.items())},
        "by_family": {k: summarize_rows(v) for k, v in sorted(by_family.items())},
    }


# --- markdown -----------------------------------------------------------------------------


def _num(v: float | None, fmt: str = ".1f") -> str:
    return "-" if v is None else format(v, fmt)


def _brief(s: dict[str, Any]) -> str:
    if not s["n"]:
        return "-"
    return f"{s['bias']:+.1f} / {s['mean_abs']:.1f} / {s['p90_abs']:.1f} / {s['max_abs']:.1f}"


def _group_label(g: str) -> str:
    return g if g in V1_CAD_GROUPS else f"{g} (not used by v1 CAD)"


def _short(reason: str | None, limit: int = 90) -> str:
    if not reason:
        return ""
    text = reason.replace("|", "/").replace("\n", " ")
    return text if len(text) <= limit else text[: limit - 3] + "..."


def render_markdown(results: dict[str, Any]) -> str:
    summary, rows = results["summary"], results["cases"]
    corpus, code = results.get("corpus") or {}, results.get("code") or {}
    out = [
        "# Scan bench results",
        "",
        f"Corpus: suite {corpus.get('suite', '-')}, seed {corpus.get('seed', '-')}, "
        f"generator {corpus.get('generator_version', '-')}, {len(rows)} cases. "
        f"Code: commit {(code.get('git_commit') or '-')[:10]}, extraction "
        f"{code.get('extraction_version')}, silhouette "
        f"{code.get('silhouette_version')}, depth {code.get('depth_version')}, schema "
        f"{code.get('schema_version')}.",
        "",
        "Errors are measured minus true, mm, over measured cases. Cells read bias / mean "
        "abs / p90 abs / max abs. Silent bad: measured without a retake but Leg_Length off "
        f"by more than {LEG_LENGTH_TOL_MM:g} mm or an OW/OD by more than {WIDTH_TOL_MM:g} mm.",
        "",
        "## By capture type",
        "",
    ]
    for ctype, s in summary["by_type"].items():
        out += [
            f"### {ctype}",
            "",
            f"{s['cases']} cases: {s['measured']} measured, {s['retakes']} retake "
            f"({100 * s['retake_rate']:.0f}%), {s['invalid']} invalid, {s['errors']} errors. "
            f"Silent bad: {s['silent_bad']} of {s['silent_bad_judged']} judged. "
            f"Median runtime {_num(s['median_runtime_s'])} s.",
            "",
            "| group | n | bias | mean abs | p90 abs | max abs |",
            "|---|---|---|---|---|---|",
        ]
        for g, st in s["groups"].items():
            out.append(
                f"| {_group_label(g)} | {st['n']} | {_num(st['bias'], '+.2f')} | "
                f"{_num(st['mean_abs'], '.2f')} | {_num(st['p90_abs'], '.2f')} | "
                f"{_num(st['max_abs'], '.2f')} |"
            )
        for name, st in s["circumference"].items():
            out.append(
                f"| circumference {name} | {st['n']} | {_num(st['bias'], '+.2f')} | "
                f"{_num(st['mean_abs'], '.2f')} | {_num(st['p90_abs'], '.2f')} | "
                f"{_num(st['max_abs'], '.2f')} |"
            )
        if s["retake_reasons"]:
            out += ["", "Retake reasons:", ""]
            out += [f"- {count} x {_short(r, 160)}" for r, count in s["retake_reasons"].items()]
        out.append("")
    others = [g for g in GROUPS if g not in V1_CAD_GROUPS]
    out += [
        "## By scenario family",
        "",
        "| type/family | n | retake | silent bad | errors | Leg_Length | OW | OD | "
        f"p90 {'/'.join(others)} (not used by v1 CAD) | median s |",
        "|---|---|---|---|---|---|---|---|---|---|",
    ]
    for key, s in summary["by_family"].items():
        p90s = "/".join(_num(s["groups"][g]["p90_abs"]) for g in others)
        out.append(
            f"| {key} | {s['cases']} | {100 * s['retake_rate']:.0f}% | {s['silent_bad']} | "
            f"{s['errors'] + s['invalid']} | {_brief(s['groups'][LEG_LENGTH])} | "
            f"{_brief(s['groups']['OW'])} | {_brief(s['groups']['OD'])} | {p90s} | "
            f"{_num(s['median_runtime_s'])} |"
        )
    out += [
        "",
        "## Cases",
        "",
        "| case | outcome | method | Leg_Length err | worst OW/OD err | anterior err deg | "
        "reason |",
        "|---|---|---|---|---|---|---|",
    ]
    for r in rows:
        errs = r.get("errors_mm") or {}
        widths = [e for k, e in errs.items() if measurement_group(k) in WIDTH_GROUPS]
        worst = max(widths, key=abs) if widths else None
        flag = " SILENT BAD" if r.get("silent_bad") else ""
        method = r.get("method_used") or "-"
        if r.get("depth_fallback_reason"):
            method += " (depth fell back)"
        out.append(
            f"| {r['case_id']} | {r['outcome']}{flag} | {method} | "
            f"{_num(errs.get(LEG_LENGTH), '+.1f')} | {_num(worst, '+.1f')} | "
            f"{_num(r.get('anterior_error_deg'))} | {_short(r.get('reason'))} |"
        )
    return "\n".join(out) + "\n"
