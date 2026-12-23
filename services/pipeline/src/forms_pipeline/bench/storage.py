"""Local stand-ins for the reconstruct and measure steps' Storage and ScanStore seams.

A case directory plays the scan prefix `<owner>/<scan_id>/` in the meshes bucket;
uploads (the reconstructed OBJ) stay in memory. The store records what the real
queue helpers would persist: the mesh path, the advance artifacts, the
measurements upsert and the completion. Paths are confined to the case directory,
since a real scan in a corpus is body data and the bench must read nothing else.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from forms_pipeline.jobs.runner import ScanInfo
from forms_pipeline.reconstruct.handler import BUCKET, PHOTO_CAPTURE_KIND

# Fixed ids: the handler derives every storage key from them, never from the corpus.
_NAMESPACE = uuid.UUID("6b2f1f0e-3c1d-4f0a-9a52-0d9c7c1b5e21")
OWNER_ID = str(uuid.uuid5(_NAMESPACE, "bench-owner"))
MAX_FILE_BYTES = 32 * 1024 * 1024  # above every contract cap: the validators decide


def scan_id_for(case_id: str) -> str:
    return str(uuid.uuid5(_NAMESPACE, f"scan:{case_id}"))


def job_id_for(case_id: str) -> str:
    return str(uuid.uuid5(_NAMESPACE, f"job:{case_id}"))


class CaseStorage:
    """Storage over one case directory: downloads under the scan prefix, uploads kept."""

    def __init__(self, case_dir: Path, scan_id: str, owner: str = OWNER_ID) -> None:
        self.root = case_dir.resolve()
        self.prefix = f"{owner}/{scan_id}/"
        self.uploads: dict[tuple[str, str], bytes] = {}
        self.downloads: list[str] = []

    def download(self, bucket: str, path: str) -> bytes:
        if (bucket, path) in self.uploads:
            return self.uploads[(bucket, path)]
        if bucket != BUCKET or not path.startswith(self.prefix):
            raise FileNotFoundError(f"no object {bucket}/{path}")
        rel = path[len(self.prefix) :]
        parts = rel.split("/")
        if any(part in ("", ".", "..") for part in parts):
            raise FileNotFoundError("object path is not a plain relative path")
        target = self.root.joinpath(*parts)
        if target.is_symlink() or not target.is_file():
            raise FileNotFoundError(f"no object {rel}")
        if not target.resolve().is_relative_to(self.root):
            raise FileNotFoundError("object path leaves the case directory")
        if target.stat().st_size > MAX_FILE_BYTES:
            raise FileNotFoundError(f"object {rel} is larger than the bench reads")
        self.downloads.append(rel)
        return target.read_bytes()

    def upload(self, bucket: str, path: str, data: bytes, content_type: str) -> None:
        self.uploads[(bucket, path)] = data


@dataclass
class BenchStore:
    """ScanStore for the reconstruct step and the JobStore methods the measure step uses."""

    owner: str = OWNER_ID
    mesh_path: str | None = None
    advanced: list[tuple[str, str, dict[str, Any] | None]] = field(default_factory=list)
    measurements: dict[str, float] | None = None
    completed: list[tuple[str, str, dict[str, Any] | None]] = field(default_factory=list)

    def get_scan(self, scan_id: str) -> ScanInfo:
        return ScanInfo(
            storage_user_id=self.owner, capture_kind=PHOTO_CAPTURE_KIND, mesh_path=self.mesh_path
        )

    def set_scan_mesh_path(self, scan_id: str, path: str) -> None:
        self.mesh_path = path

    def advance(self, job_id: str, next_step: str, artifacts: dict[str, Any] | None = None) -> None:
        self.advanced.append((job_id, next_step, artifacts))

    def upsert_measurements(
        self,
        scan_id: str,
        schema_version: str,
        extraction_version: str,
        values: dict[str, float],
        validated: bool,
        source: str,
    ) -> None:
        self.measurements = dict(values)

    def upsert_leg_model(
        self, scan_id: str, extraction_version: str, model: dict[str, Any]
    ) -> None:
        """The bench scores measurements; the picture is not scored."""

    def get_pair_leg_models(
        self, scan_id: str, extraction_version: str
    ) -> dict[str, tuple[str, dict[str, Any]]]:
        return {}

    def complete(self, job_id: str, step: str, artifacts: dict[str, Any] | None = None) -> None:
        self.completed.append((job_id, step, artifacts))


@dataclass
class BenchContext:
    """What both step handlers read from their context: the store and the storage."""

    store: BenchStore
    storage: CaseStorage
