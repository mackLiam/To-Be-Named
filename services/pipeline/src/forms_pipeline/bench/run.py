"""Run a corpus through the production reconstruct and measure steps and score it.

Each case runs the real handle_reconstructing (parse_capture with the sweep flag on,
the file validators, depth or silhouette routing, the mm OBJ export) and then the
real handle_measuring (OBJ load, extraction with the anterior_world hint, the
schema plausibility gate), joined the way the queue joins them: the reconstruct
step's advance artifacts, round-tripped through JSON as jsonb would, become the
measure job's artifacts. Only storage and the database are local stand-ins
(bench/storage.py). One case failing never stops the run: every exception becomes
the case's outcome, as process_job turns it into a failed job.
"""

from __future__ import annotations

import json
import logging
import os
import tempfile
import time
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass
from multiprocessing import get_context
from pathlib import Path
from typing import Any

from forms_pipeline.bench import BenchError
from forms_pipeline.bench.leg import measure_circumferences
from forms_pipeline.bench.score import (
    angle_deg,
    errors_mm,
    load_truth,
    render_markdown,
    silent_bad,
    summarize,
)
from forms_pipeline.bench.storage import (
    BenchContext,
    BenchStore,
    CaseStorage,
    job_id_for,
    scan_id_for,
)
from forms_pipeline.config import Settings
from forms_pipeline.contract import SCHEMA_VERSION
from forms_pipeline.extraction.measure import EXTRACTION_VERSION
from forms_pipeline.extraction.mesh_loading import load_mesh
from forms_pipeline.jobs.runner import GateViolationError, Job, anterior_hint, handle_measuring
from forms_pipeline.reconstruct import BundleValidationError, ReconstructionQualityError
from forms_pipeline.reconstruct.depth import DEPTH_VERSION
from forms_pipeline.reconstruct.handler import handle_reconstructing
from forms_pipeline.reconstruct.silhouette import SILHOUETTE_VERSION

RESULTS_FORMAT = "forms.scan-bench-results"
CAPTURE_FILE = "capture.json"
CORPUS_FILE = "corpus.json"
MAX_REASON_CHARS = 400
MAX_CAPTURE_PEEK_BYTES = 1024 * 1024
# Per-process BLAS threads: the corpus is parallel across cases already.
_THREAD_VARS = ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS",
                "VECLIB_MAXIMUM_THREADS")  # fmt: skip


@dataclass(frozen=True)
class ReconJob:
    id: str
    scan_id: str
    step: str = "reconstructing"


def git_commit(start: Path) -> str | None:
    """HEAD's commit read from .git files (no git process), or None outside a checkout."""
    for root in (start, *start.parents):
        git = root / ".git"
        if not git.is_dir():
            continue
        try:
            head = (git / "HEAD").read_text().strip()
            if not head.startswith("ref: "):
                return head[:40] or None
            ref = head[5:]
            loose = git / ref
            if loose.is_file():
                return loose.read_text().strip()[:40]
            for line in (git / "packed-refs").read_text().splitlines():
                if line.endswith(f" {ref}"):
                    return line.split(" ", 1)[0][:40]
        except OSError:
            return None
        return None
    return None


def code_versions() -> dict[str, str | None]:
    return {
        "git_commit": git_commit(Path(__file__).resolve().parent),
        "extraction_version": EXTRACTION_VERSION,
        "silhouette_version": SILHOUETTE_VERSION,
        "depth_version": DEPTH_VERSION,
        "schema_version": SCHEMA_VERSION,
    }


def find_cases(corpus: Path, name_filter: str | None = None) -> list[Path]:
    """Case directories: the corpus itself if it holds a capture.json, else every child
    directory that does, sorted by name."""
    if (corpus / CAPTURE_FILE).is_file():
        cases = [corpus]
    else:
        cases = sorted(p for p in corpus.iterdir() if p.is_dir() and (p / CAPTURE_FILE).is_file())
    if name_filter:
        cases = [p for p in cases if name_filter in p.name]
    return cases


def _peek_capture_type(case_dir: Path) -> str:
    """'lidar' or 'standard' from capture.json's device.lidar, without trusting the rest."""
    try:
        data = (case_dir / CAPTURE_FILE).read_bytes()[:MAX_CAPTURE_PEEK_BYTES]
        lidar = json.loads(data).get("device", {}).get("lidar")
    except (OSError, ValueError, AttributeError):
        return "standard"
    return "lidar" if lidar is True else "standard"


def _reason(exc: BaseException) -> str:
    return str(exc)[:MAX_REASON_CHARS]


def run_case(case_dir: Path, mesh_dir: Path | None = None) -> dict[str, Any]:
    """One case through the production steps; never raises."""
    started = time.perf_counter()
    case_id = case_dir.name
    row: dict[str, Any] = {"case_id": case_id, "outcome": "error", "stage": "truth"}
    try:
        truth = load_truth(case_dir)
    except (BenchError, OSError) as exc:
        truth = None
        row["reason"] = f"truth.json: {_reason(exc)}"
    row["source"] = truth["source"] if truth else "real"
    row["family"] = truth["family"] if truth else "real"
    row["capture_type"] = (truth or {}).get("capture_type") or _peek_capture_type(case_dir)
    if "reason" in row:
        row["runtime_s"] = time.perf_counter() - started
        return row

    scan_id, job_id = scan_id_for(case_id), job_id_for(case_id)
    store, storage = BenchStore(), CaseStorage(case_dir, scan_id)
    ctx = BenchContext(store=store, storage=storage)
    settings = Settings(_env_file=None, sweep_capture_enabled=True)
    artifacts: dict[str, Any] = {}
    try:
        row["stage"] = "reconstructing"
        handle_reconstructing(ReconJob(job_id, scan_id), ctx, settings)
        artifacts = json.loads(json.dumps(store.advanced[-1][2] or {}))
        row["stage"] = "measuring"
        job = Job(
            id=job_id,
            scan_id=scan_id,
            order_id=None,
            step="measuring",
            status="running",
            attempts=1,
            max_attempts=1,
            artifacts=artifacts,
        )
        handle_measuring(job, ctx)  # type: ignore[arg-type]
        row["outcome"], row["stage"] = "measured", "measured"
    except (ReconstructionQualityError, GateViolationError) as exc:
        row["outcome"], row["reason"] = "retake", _reason(exc)
    except BundleValidationError as exc:
        row["outcome"], row["reason"] = "invalid", _reason(exc)
    except Exception as exc:  # noqa: BLE001 - one case never stops the run
        row["outcome"], row["reason"] = "error", f"{type(exc).__name__}: {_reason(exc)}"

    row["method_used"] = artifacts.get("method_used")
    row["depth_fallback_reason"] = artifacts.get("depth_fallback_reason")
    row["values_mm"] = store.measurements
    row["artifacts"] = artifacts
    _score(row, truth, store, storage, artifacts, mesh_dir)
    row["runtime_s"] = time.perf_counter() - started
    return row


def _score(
    row: dict[str, Any],
    truth: dict[str, Any] | None,
    store: BenchStore,
    storage: CaseStorage,
    artifacts: dict[str, Any],
    mesh_dir: Path | None,
) -> None:
    truth = truth or {"measurements_mm": {}, "circumferences_mm": {}, "anterior_world": None}
    row["truth_gate_violations"] = len(truth.get("truth_gate_violations") or [])
    errors = errors_mm(truth["measurements_mm"], store.measurements)
    row["errors_mm"] = errors
    row["silent_bad"] = silent_bad(row["outcome"], errors)
    hint = anterior_hint(Job("", "", None, "", "", 0, 0, artifacts=artifacts))
    row["anterior_error_deg"] = angle_deg(hint, truth["anterior_world"])
    row["circumferences_mm"] = None
    row["circumference_errors_mm"] = {}
    obj = storage.uploads.get(("meshes", store.mesh_path)) if store.mesh_path else None
    if obj is None or row["outcome"] != "measured":
        return
    if mesh_dir is not None:
        mesh_dir.mkdir(parents=True, exist_ok=True)
        (mesh_dir / f"{row['case_id']}.obj").write_bytes(obj)
    try:
        with tempfile.NamedTemporaryFile(suffix=".obj") as tmp:
            tmp.write(obj)
            tmp.flush()
            circ = measure_circumferences(load_mesh(tmp.name), anterior=hint)
    except Exception as exc:  # noqa: BLE001 - scoring trouble is reported, not fatal
        row["circumference_error"] = f"{type(exc).__name__}: {_reason(exc)}"
        return
    row["circumferences_mm"] = circ
    row["circumference_errors_mm"] = {
        k: circ[k] - v for k, v in truth["circumferences_mm"].items() if circ.get(k) is not None
    }


def _worker_init() -> None:
    logging.disable(logging.WARNING)


def _run_one(args: tuple[str, str | None]) -> dict[str, Any]:
    case_dir, mesh_dir = args
    return run_case(Path(case_dir), Path(mesh_dir) if mesh_dir else None)


def resolve_jobs(jobs: int | str | None) -> int:
    if jobs in (None, "auto"):
        return max(1, os.cpu_count() or 1)
    count = int(jobs)
    if count < 1:
        raise BenchError("--jobs must be at least 1")
    return count


def run_corpus(
    corpus: Path,
    out: Path,
    *,
    name_filter: str | None = None,
    jobs: int = 1,
    keep_meshes: bool = False,
) -> dict[str, Any]:
    """Run every case, write results.json and results.md under out, return the results."""
    cases = find_cases(corpus, name_filter)
    if not cases:
        raise BenchError(f"no case directories with a {CAPTURE_FILE} under {corpus}")
    mesh_dir = str(out / "meshes") if keep_meshes else None
    tasks = [(str(c), mesh_dir) for c in cases]
    if jobs == 1 or len(cases) == 1:
        rows = [_run_one(t) for t in tasks]
    else:
        for var in _THREAD_VARS:
            os.environ.setdefault(var, "1")
        with ProcessPoolExecutor(
            max_workers=min(jobs, len(cases)),
            mp_context=get_context("spawn"),
            initializer=_worker_init,
        ) as pool:
            rows = list(pool.map(_run_one, tasks))
    rows.sort(key=lambda r: r["case_id"])
    manifest = corpus / CORPUS_FILE
    corpus_meta: dict[str, Any] = {"path_name": corpus.name}
    if manifest.is_file():
        try:
            meta = json.loads(manifest.read_bytes())
            corpus_meta.update({k: meta.get(k) for k in ("suite", "seed", "generator_version")})
        except ValueError:
            pass
    results = {
        "format": RESULTS_FORMAT,
        "version": 1,
        "corpus": corpus_meta,
        "code": code_versions(),
        "filter": name_filter,
        "summary": summarize(rows),
        "cases": rows,
    }
    out.mkdir(parents=True, exist_ok=True)
    (out / "results.json").write_text(json.dumps(results, indent=1) + "\n", encoding="utf-8")
    (out / "results.md").write_text(render_markdown(results), encoding="utf-8")
    return results
