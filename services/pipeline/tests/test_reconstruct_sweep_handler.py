"""Capture v3 (sweep) in the reconstructing step: depth frames, routing, fallback."""

from __future__ import annotations

import io
import json
from dataclasses import replace
from typing import Any

import numpy as np
import pytest
import trimesh
from lidar_synth import NoiseConfig, SweepConfig, anchor_world, render_sweep, truth_values
from sweep_synth import MASK_H, MASK_W, encode_png, v3_doc, v3_image
from test_reconstruct_handler import PREFIX, SCAN, USER, Ctx, FakeStorage, FakeStore, Job
from test_silhouette import FLOOR_Y

from forms_pipeline.config import Settings
from forms_pipeline.extraction.measure import extract_measurements
from forms_pipeline.reconstruct import BundleValidationError, ReconstructionQualityError, bundle
from forms_pipeline.reconstruct import handler as handler_module
from forms_pipeline.reconstruct.depth import MIN_FRAMES, DepthFrame, DepthResult
from forms_pipeline.reconstruct.handler import (
    build_depth_frame,
    depth_intrinsics,
    depth_mm_to_m,
    downsample_mask,
    handle_reconstructing,
)
from forms_pipeline.reconstruct.segment import LEG_LENGTH_KEY
from forms_pipeline.reconstruct.silhouette import SilhouetteResult, View

DEPTH_W, DEPTH_H = 32, 24
SWEEP_ON = Settings(_env_file=None, sweep_capture_enabled=True)


# --- the DepthFrame builder ---------------------------------------------------------------


def test_depth_mm_to_m_is_the_one_conversion() -> None:
    mm = np.array([[0, 1, 523], [1000, 1234, 65535]], dtype=np.uint16)
    m = depth_mm_to_m(mm)
    assert m.dtype == np.float32
    assert np.allclose(m, [[0.0, 0.001, 0.523], [1.0, 1.234, 65.535]], rtol=1e-6, atol=0)
    assert m[0, 0] == 0.0  # no data stays no data


def test_depth_intrinsics_keep_pixel_centers() -> None:
    # The iPhone Pro wide camera at 1920 x 1440 -> its 256 x 192 depth map (lidar_synth).
    fx, fy, cx, cy = depth_intrinsics((1450.0, 1450.0, 959.5, 719.5), (1920, 1440), (256, 192))
    s = 256 / 1920
    assert (fx, fy) == pytest.approx((1450.0 * s, 1450.0 * s))
    assert (cx, cy) == pytest.approx((127.5, 95.5))  # the image center stays the center
    # A mask pixel center maps to the depth pixel center at the same ray.
    fx4, _, cx4, _ = depth_intrinsics((200.0, 200.0, 10.0, 7.0), (64, 48), (16, 12))
    assert (fx4, cx4) == pytest.approx((50.0, (10.0 + 0.5) / 4 - 0.5))


def test_downsample_mask_takes_the_majority_of_each_footprint() -> None:
    mask = np.zeros((8, 8), dtype=np.uint8)
    mask[0:4, 0:4] = 255  # block (0, 0): all leg
    mask[0:2, 4:8] = 255  # block (0, 1): exactly half leg -> leg
    mask[4, 4] = 255  # block (1, 1): one in sixteen -> not leg
    mask[4:8, 0:4] = 127  # below MASK_THRESHOLD: not leg
    out = downsample_mask(mask, (2, 2))
    assert out.dtype == np.bool_
    assert out.tolist() == [[True, True], [False, False]]


def test_downsample_mask_non_integer_ratio_and_upsampling() -> None:
    mask = np.zeros((48, 64), dtype=np.uint8)
    mask[:, 20:44] = 255
    out = downsample_mask(mask, (10, 15))
    cols = np.flatnonzero(out[5])
    # Leg spans mask columns 20..43 of 64 -> depth columns about 4.7..10.3 of 15.
    assert cols.min() in (4, 5) and cols.max() in (9, 10)
    assert out.all(axis=0)[cols].all()
    tiny = np.array([[255, 0], [0, 0]], dtype=np.uint8)
    up = downsample_mask(tiny, (4, 4))
    assert up[:2, :2].all() and not up[2:, :].any() and not up[:, 2:].any()


def test_build_depth_frame() -> None:
    image = bundle.parse_capture(
        json.dumps(v3_doc(lidar=True, depth=True)).encode(), sweep_enabled=True
    ).images[0]
    mask = np.zeros((MASK_H, MASK_W), dtype=np.uint8)
    mask[:, 16:48] = 255
    depth_mm = np.full((DEPTH_H, DEPTH_W), 500, dtype=np.uint16)
    conf = np.full((DEPTH_H, DEPTH_W), 2, dtype=np.uint8)
    frame = build_depth_frame(image, mask, depth_mm, conf)
    assert isinstance(frame, DepthFrame)
    assert frame.depth_m.shape == frame.mask.shape == (DEPTH_H, DEPTH_W)
    assert frame.depth_m.dtype == np.float32 and np.allclose(frame.depth_m, 0.5)
    assert (
        frame.mask.dtype == np.bool_ and frame.mask[:, 8:24].all() and not frame.mask[:, :8].any()
    )
    assert frame.confidence is conf
    assert frame.intrinsics == depth_intrinsics(image.intrinsics, (MASK_W, MASK_H), (32, 24))
    assert np.array_equal(frame.camera_to_world, image.camera_to_world)
    assert frame.tracking == "normal"


# --- routing (reconstructions faked) ------------------------------------------------------


def _sweep_storage(doc: dict[str, Any]) -> FakeStorage:
    storage = FakeStorage()
    storage.files[("meshes", f"{PREFIX}capture.json")] = json.dumps(doc).encode()
    mask = np.zeros((MASK_H, MASK_W), dtype=np.uint8)
    mask[:, 16:48] = 255
    depth = np.full((DEPTH_H, DEPTH_W), 480, dtype=np.uint16)
    conf = np.full((DEPTH_H, DEPTH_W), 2, dtype=np.uint8)
    for image in doc["images"]:
        storage.files[("meshes", f"{PREFIX}masks/{image['mask']}")] = encode_png(mask)
        if image["depth"] is not None:
            storage.files[("meshes", f"{PREFIX}depth/{image['depth']}")] = encode_png(depth)
            storage.files[("meshes", f"{PREFIX}depth_conf/{image['depth']}")] = encode_png(conf)
    return storage


class Recorder:
    """Fake reconstructions: record the call, then return a mesh or raise a retake."""

    def __init__(self, fail: str | None = None) -> None:
        self.calls: list[tuple[Any, ...]] = []
        self.fail = fail

    def _mesh(self) -> trimesh.Trimesh:
        return trimesh.creation.box(extents=(0.1, 0.38, 0.1))

    def depth(self, frames, floor_y, *, anchor_world=None) -> DepthResult:
        self.calls.append((list(frames), floor_y, anchor_world))
        if self.fail:
            raise ReconstructionQualityError(self.fail)
        return DepthResult(
            mesh=self._mesh(), artifacts={"method": "depth", "anterior_world": [0.0, 0.0, 1.0]}
        )

    def silhouette(self, views, floor_y) -> SilhouetteResult:
        self.calls.append((list(views), floor_y))
        if self.fail:
            raise ReconstructionQualityError(self.fail)
        return SilhouetteResult(
            mesh=self._mesh(),
            artifacts={
                "method": "silhouette",
                "views_used": len(views),
                "anterior_world": [1, 0, 0],
            },
        )


@pytest.fixture
def fakes(monkeypatch: pytest.MonkeyPatch):
    def install(
        depth_fail: str | None = None,
        silhouette_fail: str | None = None,
        shin_fail: str | None = "SHIN reason. Please scan again.",
    ):
        depth, silhouette = Recorder(depth_fail), Recorder(silhouette_fail)
        monkeypatch.setattr(handler_module, "reconstruct_shin", Recorder(shin_fail).depth)
        monkeypatch.setattr(handler_module, "reconstruct_depth", depth.depth)
        monkeypatch.setattr(
            handler_module,
            "reconstruct_silhouette",
            lambda views, floor_y: silhouette.silhouette(views, floor_y),
        )
        return depth, silhouette

    return install


def _run(doc: dict[str, Any]) -> tuple[Ctx, dict[str, Any]]:
    ctx = Ctx(FakeStore(), _sweep_storage(doc))
    handle_reconstructing(Job(), ctx, SWEEP_ON)
    job_id, step, artifacts = ctx.store.advanced[-1]
    assert (job_id, step) == ("job-1", "measuring")
    assert ctx.store.mesh_paths == {SCAN: f"{USER}/{SCAN}.obj"}
    assert artifacts is not None
    json.dumps(artifacts)  # lands in a jsonb column
    return ctx, artifacts


def _downloaded_dirs(ctx: Ctx) -> set[str]:
    return {path[len(PREFIX) :].split("/")[0] for _, path in ctx.storage.downloads}


def test_without_lidar_runs_the_silhouette_on_views_keyed_by_id(fakes) -> None:
    depth, silhouette = fakes()
    doc = v3_doc()
    doc["images"][2]["photo"] = "002.jpg"  # consented photo: never downloaded
    ctx, artifacts = _run(doc)
    assert depth.calls == []
    views, floor_y = silhouette.calls[0]
    assert [v.station for v in views] == [f"{i:03d}" for i in range(8)]
    assert all(isinstance(v, View) and v.mask.shape == (MASK_H, MASK_W) for v in views)
    assert views[0].joints == {"knee": (32.0, 10.2, 0.81), "ankle": (30.4, 40.0, 0.77)}
    assert floor_y == -0.42
    assert artifacts["method_used"] == "silhouette"
    assert "depth_fallback_reason" not in artifacts
    assert artifacts["anterior_world"] == [1, 0, 0]  # reconstruction keys survive the merge
    assert (artifacts["total"], artifacts["lidar"], artifacts["depth_frames"]) == (8, False, 0)
    assert (artifacts["mode"], artifacts["coverage"]) == ("solo", 0.6)
    assert _downloaded_dirs(ctx) == {"capture.json", "masks"}


def test_lidar_with_depth_runs_depth(fakes) -> None:
    depth, silhouette = fakes()
    doc = v3_doc(lidar=True, depth=True)
    ctx, artifacts = _run(doc)
    assert silhouette.calls == []
    frames, floor_y, anchor = depth.calls[0]
    assert len(frames) == 8 and all(isinstance(f, DepthFrame) for f in frames)
    assert np.allclose(frames[0].depth_m, 0.48)
    assert frames[0].mask.shape == (DEPTH_H, DEPTH_W) and frames[0].mask[:, 8:24].all()
    assert floor_y == -0.42
    assert np.allclose(anchor, doc["capture"]["anchor_world"])
    assert artifacts["method_used"] == "depth"
    assert artifacts["method"] == "depth" and artifacts["anterior_world"] == [0.0, 0.0, 1.0]
    assert (artifacts["lidar"], artifacts["depth_frames"]) == (True, 8)
    assert "depth_fallback_reason" not in artifacts
    assert _downloaded_dirs(ctx) == {"capture.json", "masks", "depth", "depth_conf"}


def test_depth_on_only_some_frames_feeds_only_those(fakes) -> None:
    depth, _ = fakes()
    doc = v3_doc(lidar=True, depth=True)
    for image in doc["images"][MIN_FRAMES:]:
        image["depth"] = image["depth_confidence"] = None
    _, artifacts = _run(doc)
    assert len(depth.calls[0][0]) == MIN_FRAMES
    assert (artifacts["method_used"], artifacts["depth_frames"]) == ("depth", MIN_FRAMES)


def test_too_few_depth_frames_use_the_silhouette_without_downloading_depth(fakes) -> None:
    depth, silhouette = fakes()
    doc = v3_doc(lidar=True, depth=True)
    for image in doc["images"][MIN_FRAMES - 1 :]:
        image["depth"] = image["depth_confidence"] = None
    ctx, artifacts = _run(doc)
    assert depth.calls == [] and len(silhouette.calls) == 1
    assert (artifacts["method_used"], artifacts["depth_frames"]) == ("silhouette", MIN_FRAMES - 1)
    assert "depth_fallback_reason" not in artifacts
    assert _downloaded_dirs(ctx) == {"capture.json", "masks"}


def test_depth_failure_falls_back_to_the_silhouette(fakes) -> None:
    depth, silhouette = fakes(depth_fail="Keep the leg still. Please scan again.")
    _, artifacts = _run(v3_doc(lidar=True, depth=True))
    assert len(depth.calls) == len(silhouette.calls) == 1
    assert [v.station for v in silhouette.calls[0][0]] == [f"{i:03d}" for i in range(8)]
    assert artifacts["method_used"] == "silhouette"
    assert artifacts["method"] == "silhouette" and artifacts["views_used"] == 8
    assert artifacts["depth_fallback_reason"] == "Keep the leg still. Please scan again."


def test_a_moving_leg_is_tracked_before_outlines_are_tried(fakes) -> None:
    _, silhouette = fakes(depth_fail="Keep the leg still. Please scan again.", shin_fail=None)
    _, artifacts = _run(v3_doc(lidar=True, depth=True))
    assert silhouette.calls == []
    assert artifacts["method_used"] == "shin_tracking"
    assert artifacts["depth_fallback_reason"] == "Keep the leg still. Please scan again."


def test_all_failing_raises_the_tracking_reason(fakes) -> None:
    fakes(depth_fail="DEPTH reason. Please scan again.", silhouette_fail="SILHOUETTE reason.")
    ctx = Ctx(FakeStore(), _sweep_storage(v3_doc(lidar=True, depth=True)))
    with pytest.raises(ReconstructionQualityError, match="^SHIN reason") as exc:
        handle_reconstructing(Job(), ctx, SWEEP_ON)
    assert "DEPTH" in str(exc.value.__cause__)
    assert ctx.store.advanced == [] and ctx.store.mesh_paths == {}


def test_silhouette_only_failure_is_its_own_reason(fakes) -> None:
    fakes(silhouette_fail="SILHOUETTE reason.")
    ctx = Ctx(FakeStore(), _sweep_storage(v3_doc()))
    with pytest.raises(ReconstructionQualityError, match="SILHOUETTE reason"):
        handle_reconstructing(Job(), ctx, SWEEP_ON)


def test_flag_off_rejects_v3_before_any_file(fakes) -> None:
    depth, silhouette = fakes()
    storage = _sweep_storage(v3_doc(lidar=True, depth=True))
    with pytest.raises(BundleValidationError, match="sweep capture is not enabled"):
        handle_reconstructing(Job(), Ctx(FakeStore(), storage), Settings(_env_file=None))
    assert storage.downloads == [("meshes", f"{PREFIX}capture.json")]
    assert depth.calls == silhouette.calls == []


def test_a_bad_depth_file_is_rejected_not_fallen_back_from(fakes) -> None:
    depth, silhouette = fakes()
    doc = v3_doc(lidar=True, depth=True)
    storage = _sweep_storage(doc)
    storage.files[("meshes", f"{PREFIX}depth/003.png")] = encode_png(
        np.zeros((DEPTH_H, DEPTH_W), dtype=np.uint8)
    )
    with pytest.raises(BundleValidationError, match="003.png is not a 16-bit"):
        handle_reconstructing(Job(), Ctx(FakeStore(), storage), SWEEP_ON)
    assert depth.calls == silhouette.calls == []


def test_a_mask_of_the_wrong_size_is_rejected(fakes) -> None:
    fakes()
    storage = _sweep_storage(v3_doc())
    storage.files[("meshes", f"{PREFIX}masks/005.png")] = encode_png(
        np.zeros((MASK_H, MASK_W // 2), dtype=np.uint8)
    )
    with pytest.raises(BundleValidationError, match="005.png dimensions"):
        handle_reconstructing(Job(), Ctx(FakeStore(), storage), SWEEP_ON)


def test_the_whole_bundle_cap_counts_every_download(fakes, monkeypatch) -> None:
    fakes()
    doc = v3_doc(lidar=True, depth=True)
    storage = _sweep_storage(doc)
    sizes = sum(len(data) for data in storage.files.values())
    monkeypatch.setattr(bundle, "MAX_SWEEP_BUNDLE_BYTES", sizes - 1)
    with pytest.raises(BundleValidationError, match="upload is larger than"):
        handle_reconstructing(Job(), Ctx(FakeStore(), storage), SWEEP_ON)
    monkeypatch.setattr(bundle, "MAX_SWEEP_BUNDLE_BYTES", sizes)
    handle_reconstructing(Job(), Ctx(FakeStore(), _sweep_storage(doc)), SWEEP_ON)


def test_sweep_rerun_is_idempotent(fakes) -> None:
    fakes()
    ctx = Ctx(FakeStore(), _sweep_storage(v3_doc(lidar=True, depth=True)))
    handle_reconstructing(Job(), ctx, SWEEP_ON)
    first = dict(ctx.storage.files)
    handle_reconstructing(Job(), ctx, SWEEP_ON)
    assert ctx.storage.files == first
    assert ctx.store.advanced[0] == ctx.store.advanced[1]


# --- end to end: a rendered LiDAR sweep through reconstruct_depth -------------------------

MASK_SCALE = 4  # masks at 1024 x 768 for 256 x 192 depth, as an iPhone Pro writes them


def _lidar_bundle(cfg: SweepConfig) -> FakeStorage:
    frames = render_sweep(cfg)
    fx, fy, cx, cy = frames[0].intrinsics
    s = MASK_SCALE
    mask_intrinsics = (fx * s, fy * s, (cx + 0.5) * s - 0.5, (cy + 0.5) * s - 0.5)
    h, w = frames[0].depth_m.shape
    doc = v3_doc(lidar=True, depth=True)
    doc["floor_y"] = FLOOR_Y
    doc["capture"]["anchor_world"] = [float(v) for v in anchor_world(cfg)]
    doc["images"] = [
        v3_image(
            i,
            f.camera_to_world,
            depth=True,
            width=w * s,
            height=h * s,
            intrinsics=mask_intrinsics,
        )
        | {"joints": None}
        for i, f in enumerate(frames)
    ]
    storage = FakeStorage()
    storage.files[("meshes", f"{PREFIX}capture.json")] = json.dumps(doc).encode()
    for i, f in enumerate(frames):
        name = f"{i:03d}.png"
        assert f.mask is not None and f.confidence is not None
        mask = np.kron(f.mask, np.ones((s, s), dtype=bool)).astype(np.uint8) * 255
        finite = np.where(np.isfinite(f.depth_m), f.depth_m, 0.0)
        depth_mm = np.round(finite * 1000.0).astype(np.uint16)
        storage.files[("meshes", f"{PREFIX}masks/{name}")] = encode_png(mask)
        storage.files[("meshes", f"{PREFIX}depth/{name}")] = encode_png(depth_mm)
        storage.files[("meshes", f"{PREFIX}depth_conf/{name}")] = encode_png(f.confidence)
    return storage


def test_rendered_lidar_sweep_measures_through_the_depth_path() -> None:
    cfg = replace(SweepConfig(noise=NoiseConfig.realistic()), with_mask=True)
    ctx = Ctx(FakeStore(), _lidar_bundle(cfg))
    handle_reconstructing(Job(), ctx, SWEEP_ON)

    _, step, artifacts = ctx.store.advanced[-1]
    assert step == "measuring"
    assert artifacts["method_used"] == "depth" and "depth_fallback_reason" not in artifacts
    assert artifacts["frames_used"] == cfg.frames and artifacts["anchor_used"] is True
    json.dumps(artifacts)
    mesh = trimesh.load(
        io.BytesIO(ctx.storage.files[("meshes", f"{USER}/{SCAN}.obj")]),
        file_type="obj",
        process=False,
    )
    leg_mm = extract_measurements(mesh).values[LEG_LENGTH_KEY]
    assert leg_mm == pytest.approx(truth_values()[LEG_LENGTH_KEY], abs=6.0)
