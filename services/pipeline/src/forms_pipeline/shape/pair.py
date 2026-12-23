"""Two scanned legs of one person, drawn as a pair (forms.leg-model v1, view only).

A person's legs differ by a few millimetres; two scans of them differ by far more (up to
27% in girth and 30 mm in length on 2026-12-22, where the tape said 6% and 0). So both
legs take one shared size and shape, and keep a small bounded part of their own. Each
keeps its own shin line, the part the phone sees best.
"""

from __future__ import annotations

import copy
from typing import Any

import numpy as np
from scipy.ndimage import gaussian_filter1d

from forms_pipeline.shape.contract import LEG_MODEL_RING_POINTS, parse_leg_model

PAIR_VERSION = "1.0.0"

# Joining views that do not quite line up can only make a leg wider, so the narrower
# scan is nearer the truth and leads.
NARROWER_WEIGHT = 0.8
OWN_KEPT = 0.25
OWN_SIZE_MAX = 0.02  # of the radius
OWN_LENGTH_MAX_MM = 4.0
SMOOTH_RINGS = 1.0

# Girth near the ankle as a share of the calf's, at most: the foot moving against the
# shin smears it wide. Stops below the guard.
_ANKLE_AT = (0.0, 0.1, 0.2, 0.3)
_ANKLE_SHARE = (0.62, 0.57, 0.63, 0.74)
ANKLE_FADE = (0.15, 0.35)

_THETA = np.arange(LEG_MODEL_RING_POINTS) * 2 * np.pi / LEG_MODEL_RING_POINTS
_MIRROR = (LEG_MODEL_RING_POINTS // 2 - np.arange(LEG_MODEL_RING_POINTS)) % LEG_MODEL_RING_POINTS
_FRONT = LEG_MODEL_RING_POINTS // 4

# The calf muscles of a typical leg, which no front scan sees: (height, reach down, reach
# up, angle, spread, share of the radius). Angles are for a left leg, inner side at 0 and
# straight back at 270. The inner head is bigger and hangs lower than the outer one.
_CALF = (
    (0.62, 0.075, 0.22, 312.0, 24.0, 0.105),
    (0.69, 0.075, 0.18, 232.0, 21.0, 0.080),
    (0.68, 0.13, 0.17, 271.0, 9.0, -0.065),
    (0.40, 0.12, 0.10, 270.0, 30.0, -0.025),
    (0.22, 0.16, 0.16, 304.0, 15.0, -0.080),
    (0.22, 0.16, 0.16, 236.0, 15.0, -0.080),
    (0.20, 0.20, 0.20, 270.0, 12.0, 0.050),
)


def calf_muscles(t: np.ndarray) -> np.ndarray:
    """(len(t), 48) log change of radius; zero over the front half, which was scanned."""
    degrees = np.degrees(_THETA)
    out = np.zeros((len(t), LEG_MODEL_RING_POINTS))
    for height, down, up, angle, spread, size in _CALF:
        reach = np.where(t < height, down, up)
        around = (degrees - angle + 180) % 360 - 180
        out += size * np.outer(
            np.exp(-(((t - height) / reach) ** 2)), np.exp(-((around / spread) ** 2))
        )
    behind = np.clip(-np.sin(_THETA) / 0.4, 0.0, 1.0)
    behind = behind**2 * (3 - 2 * behind)
    out *= behind
    # Shape only: the size around stays the scan's.
    return out - out.sum(axis=1, keepdims=True) / behind.sum() * behind


def _slim_ankle(t: np.ndarray, log_r: np.ndarray) -> np.ndarray:
    size = np.exp(log_r).mean(axis=1)
    share = size / size.max()
    over = np.log(np.minimum(1.0, np.interp(t, _ANKLE_AT, _ANKLE_SHARE) / share))
    fade = np.clip((ANKLE_FADE[1] - t) / (ANKLE_FADE[1] - ANKLE_FADE[0]), 0.0, 1.0)
    return log_r + (over * fade**2 * (3 - 2 * fade))[:, None]


def _read(doc: dict[str, Any]) -> tuple[np.ndarray, np.ndarray]:
    """Ring middles (21, 2) and log radii (21, 48), as a left leg."""
    points = np.array([ring["points"] for ring in doc["rings"]], dtype=np.float64)
    if doc["leg"] == "R":
        points = points[:, _MIRROR] * [-1.0, 1.0]
    middle = (points.min(axis=1) + points.max(axis=1)) / 2
    around = points - middle[:, None]
    angle = np.unwrap(np.arctan2(around[..., 1], around[..., 0]), axis=1)
    radius = np.linalg.norm(around, axis=2)
    even = [np.interp(_THETA, a, r, period=2 * np.pi) for a, r in zip(angle, radius, strict=True)]
    return middle, np.log(even)


def _write(doc: dict[str, Any], length: float, middle: np.ndarray, log_r: np.ndarray) -> dict:
    points = middle[:, None] + np.exp(log_r)[..., None] * np.stack(
        [np.cos(_THETA), np.sin(_THETA)], axis=-1
    )
    if doc["leg"] == "R":
        points = points[:, _MIRROR] * [-1.0, 1.0]
    out = copy.deepcopy(doc)
    out["leg_length_mm"] = round(length, 1)
    out["estimator_version"] = PAIR_VERSION
    for ring, p in zip(out["rings"], points, strict=True):
        ring["points"] = (np.round(p, 1) + 0.0).tolist()
        ring["center"] = (np.round((p.min(axis=0) + p.max(axis=0)) / 2, 1) + 0.0).tolist()
        ring["crest"] = ring["points"][int(np.argmax(p[:, 1]))]
    parse_leg_model(out)
    return out


def match_pair(left: dict[str, Any], right: dict[str, Any]) -> tuple[dict, dict]:
    """The two documents as one person's pair. The inputs are the scans as measured."""
    if (left["leg"], right["leg"]) != ("L", "R"):
        raise ValueError("a pair is a left and a right leg")
    docs = (left, right)
    middles, radii = zip(*(_read(d) for d in docs), strict=True)
    t = np.array([ring["t"] for ring in left["rings"]])

    left_is_wider = np.tanh((radii[0] - radii[1]).mean(axis=1) / 0.03)
    left_share = 0.5 - (NARROWER_WEIGHT - 0.5) * gaussian_filter1d(left_is_wider, 2.0)
    shares = (left_share[:, None], 1 - left_share[:, None])
    shape = shares[0] * radii[0] + shares[1] * radii[1]
    side = shares[0][:, 0] * middles[0][:, 0] + shares[1][:, 0] * middles[1][:, 0]
    lengths = [float(d["leg_length_mm"]) for d in docs]
    muscles = calf_muscles(t)

    out = []
    for doc, middle, radius, length in zip(docs, middles, radii, lengths, strict=True):
        own = np.clip(OWN_KEPT * (radius - shape), -OWN_SIZE_MAX, OWN_SIZE_MAX)
        log_r = _slim_ankle(t, shape + own)
        log_r = gaussian_filter1d(log_r, SMOOTH_RINGS, axis=0, mode="nearest") + muscles
        shin = middle[:, 1] + np.exp(radius[:, _FRONT])
        both = np.column_stack([side, shin - np.exp(log_r[:, _FRONT])])
        kept = OWN_KEPT * (length - np.mean(lengths))
        size = np.mean(lengths) + np.clip(kept, -OWN_LENGTH_MAX_MM, OWN_LENGTH_MAX_MM)
        out.append(_write(doc, float(size), both, log_r))
    return out[0], out[1]
