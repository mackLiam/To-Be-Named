"""Scan bench: a generated corpus of phone uploads plus a runner that scores the
production reconstruct and measure steps against known truth (docs/SCAN-BENCH.md).

Local tooling only. The worker never imports this package: it holds a synthetic leg
and capture simulator, which is test support shipped in src so the CLI can run it.
Nothing here touches the network; real scans placed in a corpus are body data and
stay under services/pipeline/recordings/ (gitignored).
"""

from __future__ import annotations


class BenchError(RuntimeError):
    """A corpus, truth file or results file the bench cannot use (operator error)."""
