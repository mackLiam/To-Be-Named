"""CAD dispatch: resolve a job's descriptor and run the right provider.

This is the single entry point the worker uses for CAD generation. It resolves
the per-product descriptor (or falls back to an env-configured default model),
converts the leg measurements to model values per the descriptor's profile
(cad/profile.py, the only place that conversion happens), selects the
provider from the registry, and logs per-job CAD latency
(docs/DESIGN.md section 7: measure per-order latency from day one, since
Onshape regen/export is the pipeline's throughput ceiling).
"""

from __future__ import annotations

import logging
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from forms_pipeline.cad.contour import Placement
from forms_pipeline.cad.model import (
    GUARD_DESIGN_PROVIDER,
    CadModelDescriptor,
    CadResult,
    DescriptorError,
    LegContourV1Profile,
)
from forms_pipeline.cad.profile import DEFAULT_PROFILE, apply_profile
from forms_pipeline.cad.providers import CadProvider, get_provider
from forms_pipeline.cad.stl import mirrored
from forms_pipeline.cad.wrap import WrapError, read_design, wrapped_stl
from forms_pipeline.config import Settings
from forms_pipeline.contract import SCHEMA_VERSION
from forms_pipeline.shape.contract import parse_leg_model

logger = logging.getLogger(__name__)


def default_descriptor(settings: Settings) -> CadModelDescriptor:
    """The fallback CAD model, built from env config.

    Used when a job has no order, or the ordered product carries no cad_model.
    Provider is "onshape" when credentials are configured, else "dry_run", so
    Phase 0 plumbing works end to end without an Onshape account. Carries the
    default crest_spline_v1 profile.
    """
    provider = "dry_run" if settings.dry_run else "onshape"
    return CadModelDescriptor(
        provider=provider,
        schema_version=SCHEMA_VERSION,
        ref={
            "document_id": settings.onshape_document_id,
            "workspace_id": settings.onshape_workspace_id,
            "element_id": settings.onshape_element_id,
        },
        variable_map=None,
        profile=DEFAULT_PROFILE,
    )


def resolve_descriptor(cad_model: dict[str, Any] | None, settings: Settings) -> CadModelDescriptor:
    """Parse a product's stored descriptor, or return the env default when absent."""
    if cad_model is None:
        return default_descriptor(settings)
    return CadModelDescriptor.parse(cad_model)


def _wrap(
    descriptor: CadModelDescriptor,
    design: dict[str, Any] | None,
    leg_model: dict[str, Any] | None,
    placement: dict[str, Any] | None,
) -> CadResult:
    """The product's own 3D design on the customer's leg: no CAD service, and no 25 values."""
    if not isinstance(descriptor.profile, LegContourV1Profile):
        raise DescriptorError(f"provider {GUARD_DESIGN_PROVIDER} needs profile leg_contour_v1")
    if design is None:
        raise WrapError("the product has no 3D design to make the guard from")
    if leg_model is None:
        raise WrapError("the scan has no leg model to follow")
    stl, artifacts = wrapped_stl(
        read_design(design),
        parse_leg_model(leg_model),
        descriptor.profile.wrap,
        Placement() if placement is None else Placement.parse(placement),
    )
    return CadResult(stl, {**artifacts, "profile_kind": descriptor.profile.kind})


@dataclass
class CadDispatcher:
    """Resolves the descriptor, picks the provider, generates the CadResult, times it.

    `provider_factory` is a test seam: when set it overrides the registry
    lookup so runner tests can inject a recording/fake provider.
    """

    settings: Settings
    provider_factory: Callable[[str], CadProvider] | None = None

    def generate(
        self,
        job_id: str,
        values_mm: dict[str, float],
        cad_model: dict[str, Any] | None,
        *,
        leg: str | None = None,
        leg_model: dict[str, Any] | None = None,
        placement: dict[str, Any] | None = None,
        design: dict[str, Any] | None = None,
    ) -> CadResult:
        descriptor = resolve_descriptor(cad_model, self.settings)
        if descriptor.provider == GUARD_DESIGN_PROVIDER:
            return _wrap(descriptor, design, leg_model, placement)
        provider = (
            self.provider_factory(descriptor.provider)
            if self.provider_factory is not None
            else get_provider(descriptor.provider, self.settings)
        )

        # Leg measurements in, model values out (mm both sides). Raises
        # ProfileError (non-retriable) before any provider call.
        values_model = apply_profile(
            values_mm, descriptor.profile, leg_model=leg_model, placement=placement
        )

        start = time.monotonic()
        result = provider.generate_stl(job_id, values_model, descriptor)
        elapsed = time.monotonic() - start
        logger.info(
            "cad generation complete job=%s provider=%s elapsed_seconds=%.3f",
            job_id,
            descriptor.provider,
            elapsed,
        )
        # Every model draws a left guard: its values say inner and outer, and inner is
        # always at -x. Without this a right leg would be sent a guard for the left.
        right = leg == "R"
        return CadResult(
            mirrored(result.stl_bytes) if right else result.stl_bytes,
            {
                **result.artifacts,
                "profile_kind": descriptor.profile.kind,
                "model_values_mm": values_model,
                "mirrored": right,
            },
        )
