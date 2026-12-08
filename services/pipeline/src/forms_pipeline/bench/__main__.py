"""python -m forms_pipeline.bench generate|run|compare|baseline (docs/SCAN-BENCH.md)."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from forms_pipeline.bench import BenchError

PIPELINE_ROOT = Path(__file__).resolve().parents[3]
BENCH_RECORDINGS = PIPELINE_ROOT / "recordings" / "bench"
DEFAULT_BASELINE = PIPELINE_ROOT / "bench" / "baseline-standard.json"


def _parser() -> argparse.ArgumentParser:
    from forms_pipeline.bench.generate import SUITES

    parser = argparse.ArgumentParser(prog="python -m forms_pipeline.bench")
    sub = parser.add_subparsers(dest="command", required=True)

    gen = sub.add_parser("generate", help="write a synthetic corpus")
    gen.add_argument("--out", type=Path, help="default recordings/bench/corpus-<suite>")
    gen.add_argument("--suite", choices=sorted(SUITES), default="standard")
    gen.add_argument("--seed", type=int, default=0)
    gen.add_argument("--jobs", default="auto", help="worker processes, or auto")
    gen.add_argument(
        "--if-missing",
        action="store_true",
        help="skip when out already holds this suite, seed and generator version",
    )

    run = sub.add_parser("run", help="run a corpus through the production steps")
    run.add_argument("corpus", type=Path)
    run.add_argument("--out", type=Path, help="default recordings/bench/results-<corpus name>")
    run.add_argument("--filter", help="only cases whose directory name contains this")
    run.add_argument("--jobs", default="auto", help="worker processes, or auto")
    run.add_argument("--keep-meshes", action="store_true", help="write each measured OBJ")

    cmp = sub.add_parser("compare", help="regression table; exit 1 on a regression")
    cmp.add_argument("baseline", type=Path)
    cmp.add_argument("new", type=Path)
    cmp.add_argument("--retake-points", type=float, default=5.0)
    cmp.add_argument("--p90-mm", type=float, default=0.5)

    base = sub.add_parser("baseline", help="write a compact baseline from a results.json")
    base.add_argument("results", type=Path)
    base.add_argument("--out", type=Path, default=DEFAULT_BASELINE)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    try:
        return _dispatch(args)
    except BenchError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2


def _dispatch(args: argparse.Namespace) -> int:
    from forms_pipeline.bench import compare as cmp
    from forms_pipeline.bench.run import resolve_jobs

    if args.command == "generate":
        from forms_pipeline.bench.generate import corpus_is_current, generate_corpus

        out = (args.out or BENCH_RECORDINGS / f"corpus-{args.suite}").resolve()
        if args.if_missing and corpus_is_current(out, args.suite, args.seed):
            print(f"corpus is current: {out}")
            return 0
        done = generate_corpus(out, args.suite, args.seed, resolve_jobs(args.jobs))
        print(f"{len(done)} cases written to {out}")
        return 0
    if args.command == "run":
        from forms_pipeline.bench.run import run_corpus

        corpus = args.corpus.resolve()
        if not corpus.is_dir():
            raise BenchError(f"corpus directory not found: {corpus}")
        out = (args.out or BENCH_RECORDINGS / f"results-{corpus.name}").resolve()
        results = run_corpus(
            corpus,
            out,
            name_filter=args.filter,
            jobs=resolve_jobs(args.jobs),
            keep_meshes=args.keep_meshes,
        )
        for ctype, s in results["summary"]["by_type"].items():
            print(
                f"{ctype}: {s['cases']} cases, {s['measured']} measured, {s['retakes']} retake, "
                f"{s['errors'] + s['invalid']} failed, {s['silent_bad']} silent bad"
            )
        print(f"see {out / 'results.md'}")
        return 0
    if args.command == "compare":
        thresholds = cmp.Thresholds(retake_points=args.retake_points, p90_mm=args.p90_mm)
        baseline, new = cmp.load_summary(args.baseline), cmp.load_summary(args.new)
        checks, warnings = cmp.compare(baseline, new, thresholds)
        print(cmp.render(checks, warnings, cmp.family_changes(baseline, new)))
        return 1 if any(c.regressed for c in checks) else 0
    doc = cmp.load_summary(args.results)
    if doc.get("format") != cmp.RESULTS_FORMAT:
        raise BenchError("baseline needs a results.json from bench run")
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(cmp.baseline_from_results(doc), indent=1) + "\n")
    print(f"baseline written to {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
