# Scan bench

A repeatable harness plus a generated corpus for iterating on scan accuracy
for both capture types, with regressions visible immediately. Written
2026-12-08. Code: `services/pipeline/src/forms_pipeline/bench/`. It never
touches the network, and the worker never imports it (a test pins that).

- **lidar**: an iPhone Pro sweep. capture.json v3 with `depth/` and
  `depth_conf/` maps, so the handler routes it to `reconstruct_depth` (and
  falls back to the silhouette when the depth fit fails).
- **standard**: any other iPhone. capture.json v3 with masks only, so the
  handler routes it to `reconstruct_silhouette`.

Generated corpora, results and real scans live under
`services/pipeline/recordings/` (gitignored). Real scans there are body data,
often minors', and are never committed. The only committed output is the
compact baseline `services/pipeline/bench/baseline-standard.json`.

## Quick start

```
make bench            # from the repo root: generate the standard corpus if missing,
                      # run it, compare to the committed baseline (exit 1 on regression)

cd services/pipeline
.venv/bin/python -m forms_pipeline.bench generate --suite standard   # or smoke, full; --seed N
.venv/bin/python -m forms_pipeline.bench run recordings/bench/corpus-standard \
    --out recordings/bench/results-standard [--filter lidar-bent] [--jobs 4] [--keep-meshes]
.venv/bin/python -m forms_pipeline.bench compare bench/baseline-standard.json \
    recordings/bench/results-standard/results.json
.venv/bin/python -m forms_pipeline.bench baseline \
    recordings/bench/results-standard/results.json      # rewrite the committed baseline
```

`--jobs` defaults to `auto` (one process per core). Results do not depend on
the worker count; only `runtime_s` changes. On an M3 Max (14 cores) the
standard suite generates in about 2 minutes and runs in about 1. The smoke
suite (4 half-size cases) runs in seconds and backs the pytest round trip in
`tests/test_bench_smoke.py`.

## What `run` exercises

Every case goes through the production code, not a copy of it:

1. `reconstruct.handler.handle_reconstructing` with `sweep_capture_enabled`:
   `parse_capture`, the byte caps, `validate_sweep_mask`, `validate_depth`,
   `validate_depth_confidence`, depth-versus-silhouette routing (LiDAR with at
   least `depth.MIN_FRAMES` depth keyframes), the depth-to-silhouette fallback,
   and the mm OBJ export.
2. The reconstruct step's advance artifacts, round-tripped through JSON as the
   jsonb column would, become the measure job's artifacts.
3. `jobs.runner.handle_measuring`: `load_mesh`, `extract_measurements` with the
   `anterior_world` hint (`anterior_hint`), then the schema plausibility gate.

Only storage and the database are local stand-ins (`bench/storage.py`): a case
directory plays the scan prefix `<owner>/<scan_id>/`, uploads stay in memory,
and the store records the advance, the measurements upsert and the completion.
One failing case never stops a run; every exception becomes the case outcome:

| outcome | raised by | meaning |
|---|---|---|
| measured | - | measurements passed the gate |
| retake | ReconstructionQualityError, GateViolationError | the user would be asked to scan again |
| invalid | BundleValidationError | the upload breaks the capture contract |
| error | anything else | a crash: a bug, never acceptable |

## Corpus layout

```
<corpus>/corpus.json             suite, seed, generator_version, case ids
<corpus>/<case_id>/capture.json  capture.json v3, exactly as the phone uploads it
<corpus>/<case_id>/masks/NNN.png      8-bit, 0 or 255, 1024x768 (smoke: 512x384)
<corpus>/<case_id>/depth/NNN.png      lidar only: 16-bit unsigned mm, 256x192, 0 = no data
<corpus>/<case_id>/depth_conf/NNN.png lidar only: 8-bit ARConfidenceLevel 0/1/2
<corpus>/<case_id>/truth.json    bench only, never uploaded
```

No photos, matching the v3 default (SCAN-V3-PLAN.md 5.4). Depth is zeroed
outside the leg mask, as the phone does. Case ids are
`<capture type>-<family>-<NN>`. Each case is seeded from (suite seed, case
id), so a case is identical in every suite that contains it.

`run` treats a corpus directory that holds a `capture.json` as one case, and
otherwise every child directory that holds one, in name order.

## truth.json (format pinned, version 1)

```json
{
  "format": "forms.scan-bench-truth",
  "version": 1,
  "source": "real",
  "capture_type": "standard",
  "family": "real",
  "measurements_mm": { "Leg_Length": 372 },
  "circumferences_mm": { "calf_max": 361, "ankle_min": 214 },
  "anterior_world": null,
  "notes": "tape by Liam, 2026-12-10, seated, right leg"
}
```

- `format`, `version`, `source` ("synthetic", "phantom" or "real") are required.
- `measurements_mm`: any subset of the 25 schema keys (MEASUREMENT_KEYS), mm,
  positive. Synthetic cases carry all 25, measured by
  `extract_measurements` on the true leg between the true ankle and knee
  planes with the true front as the anterior hint (the anatomical frame).
- `circumferences_mm`: any subset of `S1`, `S2`, `S3`, `S4`, `calf_max`,
  `ankle_min` (mm). See "Circumference" below for how the bench measures
  them, so tape values are comparable.
- `capture_type` is optional; when absent it is read from capture.json's
  `device.lidar`. `family` (1..64 of `[a-z0-9_]`) defaults to the source for
  real and phantom scans. `anterior_world` is an optional unit 3-vector in the capture's world
  frame. `notes` is free text the bench ignores. Synthetic truth also carries `params` (every generation parameter),
  `truth_gate_violations` (the gate's verdict on the true leg) and `case_id`.
  Unknown measurement or circumference keys are refused, so a typo cannot
  silently drop truth.

### Adding a real scan

1. Copy what the phone uploaded under the scan prefix (capture.json, masks/,
   depth/, depth_conf/) into `services/pipeline/recordings/real/<case-id>/`,
   with case ids as docs/SCAN-QUALITY-PLAN.md 5.2 names them
   (`real-lidar-20261209-01`: no names, no initials). Only with the subject's
   (or guardian's) consent recorded per docs/accuracy-log.md, and never
   anywhere else.
2. Tape what you can: Leg_Length (bottom of the ankle to the knee, as the
   schema defines it), the calf maximum and the ankle minimum girth. Write
   them in `truth.json` as above. A scan without `truth.json` still runs and
   reports its outcome and measured values.
3. `python -m forms_pipeline.bench run recordings/real --out
   recordings/bench/results-real`. Real, phantom and synthetic cases can share
   a corpus directory; the scoreboard groups them by capture type and family.

## Metrics (results.json and results.md)

Every results.json records the code it ran (git commit read from `.git`,
EXTRACTION_VERSION, SILHOUETTE_VERSION, DEPTH_VERSION, schema version) and the
corpus (suite, seed, generator version).

Per case: capture type, family, outcome, stage, reason, `method_used`,
`depth_fallback_reason`, measured values, `errors_mm` (measured minus true,
per key with truth), circumferences and their errors, `anterior_error_deg`
(angle between the reconstruction's `anterior_world` and the true front),
`silent_bad`, runtime, and the reconstruction artifacts.

Scoreboard, per capture type and per (capture type, family):

- Measurement groups: Leg_Length; OW and OD (S1..S4 pooled); ISW, ISD, ICW,
  ICD reported separately and flagged "not used by v1 CAD" (cad/profile.py
  builds the v1 guard from Leg_Length, OW and OD only).
- **bias**: mean error (signed). **mean abs**, **p90 abs**, **max abs** of
  the absolute error. Over measured cases only.
- **retake rate**: retakes over all cases. A retake is safe but costs a user.
- **silent bad**: measured without a retake, yet Leg_Length off by more than
  15 mm or any OW/OD by more than 6 mm (the provisional product tolerances).
  These are the dangerous outcomes: a guard that does not fit, and nobody
  was told. Judged only on cases with Leg_Length or OW/OD truth.
- **errors**: invalid plus crashed cases.
- **Circumference**: the convex hull perimeter of a section (a tape bridges
  concavities), in extraction's own oriented frame: S1..S4 at the slice
  fractions of the mesh's own Leg_Length, the calf maximum over the profile,
  the ankle minimum over its lower 35%. Same function for truth and
  reconstruction (`bench/leg.py measure_circumferences`).
- Median runtime per case (generation excluded).

## compare

`compare <baseline> <new>` accepts a results.json or a baseline file and
prints, per capture type, a table of the gated checks; exit 1 when any
regresses, 2 on a usage error:

| check | regression when |
|---|---|
| silent bad | count goes up at all |
| errors + invalid | count goes up at all |
| retake % | up by more than 5 points (`--retake-points`) |
| Leg_Length, OW, OD p90 abs | up by more than 0.5 mm (`--p90-mm`) |

Family-level changes are listed but not gated (3 cases per family is too few).
A corpus mismatch (suite, seed, generator version) is a warning: the
comparison is then between different corpora.

Updating the baseline is a deliberate act in the same commit as the change
that moved it: run the standard suite, read results.md, write the baseline
with `bench baseline`, and say in the commit body which numbers moved and
why.

## The synthetic population

`bench/leg.py` (the leg), `bench/scene.py` (pose, room, sensors),
`bench/generate.py` (sampling and the files). Leg-local frame: x
mediolateral, y up, z the front of the shin.

- **Leg**: rotated elliptical sections on a monotone profile through foot,
  ankle minimum, calf maximum, knee minimum below the kneecap, distal and mid
  thigh, plus radial bumps for both malleoli, the tibial crest (running into
  the tuberosity), the tibial tuberosity and the kneecap. Leg_Length 300 to
  440 mm (child 240 to 300, large 420 to 460); ankle girth about 200 mm at
  adult size, calf 1.45 to 1.85 times the ankle, knee 0.80 to 0.92 times the
  calf, distal thigh 1.0 to 1.15 and mid thigh 1.2 to 1.5 times the calf;
  calf maximum at 45 to 72% of the leg; section depth over width 0.85 to 1.2;
  section rotation -15 to 25 degrees; a foot 0.68 leg lengths long with the
  heel a quarter of it behind the ankle. Every sampled leg is readable by the
  production landmark rule from its exact profile (a test pins this), so a
  retake measures the scan, not an unusual leg.
- **Pose**: standing, or seated (knee flexion 20 to 45 degrees in the
  general families, 30 to 90 in bent_knee; shin leaning back 0 to 25 degrees
  with the foot flat; a chair under the thigh). Shorts are a sleeve 10 to 25
  mm wider than the thigh from a hem 60 to 180 mm above the knee landmark
  (person segmentation includes them, so they are in the masks and depth).
- **Sweep**: an arc of 150 to 220 degrees (narrow 120 to 145, helper 200 to
  270) round the front, its center off the front by about 12 degrees
  (lopsided 25 to 55), uneven spacing with the phone's 6 degree minimum,
  radius 0.4 to 0.65 m (helper 0.5 to 0.7) but never closer than the framing
  check allows (close_framing breaks that on purpose), tapering at the ends,
  height and aim wobble, phone roll, 18 to 33 keyframes (sparse 10 to 14).
- **LiDAR sensor** (tests/lidar_synth.py's model): z-depth noise from 1 mm at
  0.3 m to 4 mm at 1 m, worse at grazing incidence, half spatially
  correlated; a multiplicative bias of up to 0.3%; flying pixels at
  discontinuities; confidence lowered at grazing incidence and edges;
  dropout; quantised to 1 mm in the 16-bit PNG.
- **Segmentation** (masks, both types): smooth boundary jitter of 0.5 to 2 px,
  a systematic dilation or erosion of -1.5 to 2 px (mask_dilated 2 to 4,
  mask_eroded -2 to -4), occasional blobs and holes, the foot segmented away
  in a few frames, and in some captures the mask stopping at the shorts hem.
- **ARKit**: pose jitter and drift (larger without LiDAR), tracking-limited
  frames with 5 times the jitter, floor height error of 3 mm (sometimes no
  floor), anchor error of 10 mm, a random world yaw and origin, and a
  visual-inertial scale error on the recorded world: about 0.6% (sd) on
  standard phones, 1.5 to 2% in scale_error; about 0.15% on LiDAR phones
  (0.3 to 0.8% in scale_error). Body-pose joints are present in a quarter of
  captures, at the knee hinge and the ankle joint (not the landmarks), with
  pixel noise and per-frame dropouts.
- **Subject**: sway about the foot of up to 4 mm at the knee (sway 6 to 10).

Families: clean, realistic, narrow_sweep, lopsided_sweep, helper, bent_knee,
sway, child, large, mask_dilated, mask_eroded, scale_error, sparse_limited,
close_framing. Each family is the realistic sampler with one thing pushed;
clean has no noise at all and is the canary. Suites: smoke (clean and
realistic, one per type, half-size masks), standard (80: clean 1, realistic 3,
every other family 3, per type), full (356).

Bump `GENERATOR_VERSION` (bench/generate.py) whenever a corpus would change
for the same seed; compare then warns that the corpora differ, and
`generate --if-missing` (what `make bench` uses) regenerates a stale corpus.

## First run (2026-12-08, commit c71ea9c, standard suite, seed 0)

The committed baseline is this run. Headline, measured cases only:

| type | retake | silent bad | Leg_Length p90 | OW p90 | OD p90 |
|---|---|---|---|---|---|
| lidar | 8% (3/40) | 11 of 37 | 6.8 mm | 4.9 mm | 5.7 mm |
| standard | 12% (5/40) | 4 of 35 | 11.1 mm | 3.8 mm | 3.6 mm |

Where it breaks (read from results.md; these are leads for the tuning task,
not tuned here):

- **Lopsided sweeps, both types** (lidar 3 of 3 silent bad, standard 1):
  `anterior_world` is the cameras' mean direction, so an arc centered 25 to
  55 degrees off the front turns the anatomical frame by 30 to 55 degrees and
  OW/OD trade 6 to 9 mm. Clean front sweeps sit under 1 degree.
- **LiDAR OW/OD in general**: p90 near 5 mm against 3.6 to 3.8 on masks
  alone, with silent bad across mask_dilated, narrow_sweep, scale_error and
  sway. The depth fit takes the mask (eroded by a pixel) as the leg boundary
  and fills the unseen back from an ellipse; a biased mask or a narrow arc
  moves both. Pose scale error of 0.3 to 0.8% against true-scale depth is
  not detected.
- **Front-edge knee (LiDAR)**: when a thigh onset triggers the front-edge
  rule, it can lock onto the shallow concavity below the tibial tuberosity
  (about 2 mm deep, real anatomy) instead of the deeper dip below the
  kneecap; sparse keyframes (10 to 14, a quarter tracking-limited) gave
  +40 mm once and -65 mm in earlier runs.
- **Silhouette, eroded masks and helper sweeps from above**: Leg_Length cut
  25 to 74 mm short with no retake (mask_eroded-00, helper-00, helper-02);
  the knee chosen low on a straight leg. Cause not yet isolated.
- **Standard bent_knee: 3 of 3 retake** (flexion 68 to 78 with the shin
  leaning 21 to 22 degrees): the known silhouette v4 behaviour plus a "keep
  your shin upright" verdict at a true lean of 22 degrees, under the 30
  degree gate, so the thigh is tilting the triangulated axis. LiDAR measured
  all three within 9 mm.
- Circumference error p90 is 11 to 14 mm on both types: girth integrates the
  OW/OD errors and the back of the calf neither sensor sees well.

### Anterior from the foot (depth 2, silhouette 5)

Fix for the lopsided-sweep lead above (`reconstruct/anterior.py`, DESIGN.md
12.2): the foot direction bounds the front to a 15 degree cone and the camera
mean picks within it. Tuned on seed 0 only; seed 1 run unchanged as the
holdout.

| corpus | type | silent bad | lopsided silent bad | OW p90 | OD p90 | anterior error median / p90 / max |
|---|---|---|---|---|---|---|
| seed 0 | lidar | 11 -> 7 | 3 -> 0 | 4.94 -> 4.60 | 5.69 -> 4.35 | 12.0 / 28.6 / 54.2 -> 7.9 / 19.5 / 28.3 deg |
| seed 0 | standard | 4 -> 3 | 1 -> 0 | 3.77 -> 3.83 | 3.56 -> 3.56 | 9.9 / 25.7 / 51.1 -> 9.8 / 16.7 / 33.4 deg |
| seed 1 | lidar | 11 -> 8 | 1 -> 0 | 5.54 -> 4.94 | 6.43 -> 5.20 | 7.5 / 28.8 / 56.4 -> 6.0 / 13.9 / 23.6 deg |
| seed 1 | standard | 4 -> 2 | 1 -> 0 | 5.48 -> 3.93 | 4.61 -> 4.16 | 11.5 / 22.1 / 54.1 -> 7.8 / 18.3 / 26.5 deg |

No family's silent bad rose on either seed. What was learned:

- The generator does model toe-out: the foot turns with `section_angle_deg`
  (-15 to 25 degrees toward leg-local -x, the lateral side), wider than adult
  thigh-foot angles. Every leg has the same handedness, so a fixed-sign
  toe-out correction would score well here and be wrong on the other leg; none
  is applied.
- The foot cue was found in every measured case of both corpora but one (a
  seed 1 retake). It leans toward the cameras by 0 to 6 degrees at full
  resolution and 4 to 11 at the smoke suite's half size.
- The rest of the frame error is the toe-out. Worst case: an arc lopsided
  toward the side the foot turns, where the frame lands near the toe-out plus
  15 degrees plus that lean (33 degrees on standard-lopsided_sweep-02, still
  within OW/OD tolerance on that leg's rounder sections).
- Tried and not kept: the mean of both cues within 30 degrees, else the foot
  (same lopsided fix, standard OW p90 +0.32 mm); camera within 15 degrees,
  mean to 30, else foot; a 2 to 1 camera-weighted mean. All fixed the
  lopsided family; the cone has the tightest worst case.
- Of the 20 silent bad cases left over both seeds, 19 have frame errors under
  14 degrees: shape error, not the frame. The exception, seed 0
  lidar-large-01 (22 degrees, silent bad before too), had its camera mean
  just inside the cone.

### Synthetic-leg lessons

Building the bench exposed three traits of the reference leg in
tests/test_silhouette.py and tests/lidar_synth.py that real legs do not
have, each of which produced failures that were the generator's, not the
scan's. Fixed in the bench leg; the test legs are unchanged:

- The tibial crest ended 50 mm below the knee, leaving a false front-edge dip
  below the tuberosity that the depth path's front-edge knee rule locked onto
  (Leg_Length 40 to 65 mm short).
- The thigh reached full girth about 100 mm above the knee dip. Real distal
  thigh girth is about 1.0 to 1.1 times the calf; full thigh girth comes about
  250 mm up. The steep rise tripped the silhouette's `MAX_LIMB_SLOPE` guard on
  straight legs ("knee outside the frame").
- The foot was 190 mm long. With a large calf its equivalent diameter no longer
  dominates the lower 40% of the profile, and `find_landmarks` loses the ankle
  even on the exact profile. A real adult foot is about 260 mm.

## Knee and ankle pass (2026-12-08, silhouette v5, depth v2)

The Leg_Length leads above, instrumented case by case (profile, truth profile,
per-view residuals). Root causes, each pinned by tests/test_knee_landmarks.py:

- **standard-mask_eroded-00, -74 mm**: not the knee rule's window but a
  ripple. The tibial tuberosity flattens the slope from the calf to the knee
  and eroded-mask noise left a 0.07 mm local minimum there, which the
  extremum window accepted. The knee now needs the kneecap's rise above it
  (`segment.KNEE_MIN_RISE_FRACTION`, 3% before the profile falls below the
  dip again); shared by every path.
- **standard-helper-00 and -02, -27 and -25 mm**: the ankle, not the knee, was
  wrong (35 and 21 mm high). From a helper's height (camera 32 to 44 degrees
  above the ankle) the foot rises into the ankle's rows in the side and back
  views, so the outline there is the foot and the minimum found is where the
  foot stops showing. Elevation alone does not decide it (clean captures to 44
  degrees measured), and dropping the disagreeing edges hid the symptom while
  the ankle stayed 16 to 30 mm off, so the ankle is not observable there: the
  sections 10 to 20 mm below the ankle must fit the views as well as the leg
  does (`silhouette.ankle_flank_hidden`), else a retake asking to hold the
  phone lower. helper-01 (+7 mm, but ankle -13 and knee -6) retakes too.
- **lidar-sparse_limited-00, +40 mm**: also the ankle (38 mm low). Eight
  usable frames left a neck below the malleoli 0.4 mm narrower than the
  ankle across a 5 mm bump. Two tied waists now leave the ankle unfound
  (`segment.ankle_tied`); the case falls back to the silhouette and measures.
- **lidar-large-01, -12 mm (front edge)**: a shorts hem above a straight knee is
  a thigh onset, and with one the front-edge dip decided; it sits between the
  tuberosity and the kneecap, 15 mm below the knee. A width dip the front edge
  confirms now decides; one it contradicts is a retake (`depth.choose_knee`).
  On seed 1 the contradiction rule also retakes lidar-child-02 (+84 mm: a
  child's kneecap rose 1.45 mm, under the 1.5 mm front-edge rise, and the
  front edge took a dip on the bent thigh).
- **standard bent_knee reasons**: the full-mask axis tilts toward a bent
  thigh, so a 22 degree shin lean read as over the 30 degree gate; a shin-only
  axis (`SHIN_CENTERLINE_RANGE`) now tells a bent knee from a leaning shin. A
  profile running far up the thigh stretched the ankle window up the calf
  ("show the foot"); the depth path's `ankle_window_cut` is now shared. All
  three now say the knee is bent; none measures (flexion 68 to 78).

Seed 0 against the committed baseline: Leg_Length p90 lidar 6.8 to 4.3 mm,
standard 11.1 to 6.0 mm; silent bad lidar 11 to 8, standard 4 to 2; retakes
lidar 7.5 to 12.5% (+5.0), standard 12.5 to 20% (+7.5, the three helpers).
Seed 1 (holdout, unchanged code): Leg_Length p90 lidar 8.5 to 6.6 mm, standard
9.5 to 7.4 mm; silent bad lidar 11 to 9, standard 4 to 3; retakes lidar 7.5 to
7.5%, standard 25 to 35% (+10: the ankle-flank gate on two helpers,
close_framing-00 and lopsided_sweep-00). Still silent past 15 mm on seed 1:
lidar-close_framing-00 (-16 mm, silhouette fallback, ankle 20 mm high from
sections cut by the frame's lower edge). Both overshoots are the open item:
the helper retakes are what the masks support, so the lever is the capture
(the phone at shin height, SCAN-V3-PLAN.md 5.1), not a looser gate.

## LiDAR depth pass (2026-12-08, depth 3)

The LiDAR silent-bad cases left after the knee and ankle pass were mostly
depth-path OW/OD errors. Instrumented case by case (per-slab points, per-frame
coverage, residuals against the fitted surface, the generator's parameters);
tuned on seed 0 only, seed 1 run once unchanged. Root causes, each pinned in
tests/test_reconstruct_depth.py:

- **Depth against pose scale, the largest.** A visual-inertial scale error s
  on the poses against true-scale depth, or a depth bias b, moves every
  frame's points along its own line of sight by about (b - s) times the
  camera distance. The frames agree with each other on the result, so it
  reads as a smaller or larger leg. Over seed 0's depth-measured cases the mean
  OW/OD error followed b - s with correlation 0.81 (0.56 mm per 0.1 percent;
  removing it took the RMS from 2.3 to 1.4 mm), and four rounds of per-frame
  alignment left 64 percent of it. The mask_dilated silent bads were this, not
  the mask: lidar-mask_dilated-01 and -02 carried b - s of +0.58 and +0.35
  percent. Fix: `depth.depth_scale_error` regresses each point's offset from
  the fitted surface on its camera's offset from the leg, after removing each
  surface cell's mean (so the model's own error cancels), over all frames at
  once. The camera positions are then rescaled about the leg after every
  refinement round, and the model is rebuilt. Beyond 2 percent it is a retake
  ("motion tracking and depth disagree"). The `depth_scale_error` artifact
  records what was removed.
- **The scale fit read depth noise as scale.** Judged at the noisy point (its
  own normal, surface cell and incidence), noise along a ray also slides the
  point round the section, so noise correlated with the regressor. The bench
  estimate sat -0.22 percent off truth on average, worse with noise (legs
  about 1.7 mm small). Judged where the pixel's ray meets the surface, the
  error on an exact cylinder is under 0.01 percent at 2 to 3 mm of noise
  against -0.3 to -0.6 percent before.
- **The arc ends were thrown away.** Fusion required 3 frames per 6 mm cell.
  The first and last frames of a sweep each see about 25 degrees of section
  nobody else does (lidar-mask_eroded-02: frame 0 saw the side to -129
  degrees from the front, the fused cloud stopped at -103), and that is what
  pins the unseen back of the calf: with it cut the ellipse put the back 12 mm
  too deep at S2. Every voxel now counts; stray points are the slab fit's
  outliers. The realistic synthetic sweep's coverage went from 280 to 299
  degrees.
- **The front-edge knee only offered its lowest dip.** On a flat calf top a
  0.5 mm ripple passed the kneecap-rise test 125 mm below the knee, so with a
  thigh onset (a shorts hem) the true width dip was "contradicted" and the
  scan went to the silhouette fallback, which measured S2 OD +8.8 mm
  (lidar-sparse_limited-00). Any front-edge dip that passes the rule now
  confirms a width dip; a width dip none confirms is still a retake.

Checked and not the cause here: the mask boundary. The phone zeroes depth
outside the mask, and the ring a dilated mask adds is a depth discontinuity,
low confidence or background; a 2 pixel dilation at depth resolution (8
pixels of a 1024 pixel mask) changes no measurement (a test pins it). Tried
and not kept: a discontinuity filter judged on the 3x3 median depth (no
change), no mask erosion (one more retake), 8 refinement rounds (sway does not
converge further: it is weakly observable, not slowly converging), only rays
within 60 degrees of the surface normal in the scale fit (OW p90 +0.9 mm).

| corpus | lidar | silent bad | retake | Leg_Length p90 | OW p90 | OD p90 | circumference S1-S4 p90 |
|---|---|---|---|---|---|---|---|
| seed 0 (tuning) | baseline to depth 3 | 5 to 0 | 12.5 to 5.0% | 4.34 to 4.72 | 4.56 to 2.37 | 4.37 to 2.77 | 12.8 to 4.7 |
| seed 1 (holdout) | develop to depth 3 | 6 to 1 | 7.5 to 5.0% | 6.56 to 7.12 | 5.14 to 2.94 | 4.66 to 2.62 | 13.3 to 6.7 |

The standard capture type is identical on both seeds (no shared code moved).
Leg_Length p90 rose on both, over the 0.5 mm gate on seed 1 (+0.55): over the
cases measured before and after it moved 4.34 to 4.51 (seed 0) and 6.56 to
7.13 mm (seed 1) with the mean absolute error unchanged (2.21, 3.33 to 3.38),
and the cases that were retakes and now measure add errors of 4 to 6 mm. No
landmark rule moved except the front-edge confirmation; this is landmark
noise on changed profiles. Left over:

- seed 1 lidar-close_framing-00 (-16 mm Leg_Length, silent): depth refuses it
  correctly (the foot is below the frame's edge, "the ankle could not be
  found") and the silhouette fallback measures it. The fix belongs to the
  silhouette's ankle or to the fallback, not the depth path.
- A +0.6 to +0.9 mm OW bias, mostly sway (sway family +2 to +3 mm): sway that
  is smooth across the sweep is nearly a change of shape, so per-frame
  alignment corrects about half of it however long it runs.
- LiDAR OD worst cases are now sparse sweeps (lidar-sparse_limited-00 S3 OD
  -5.6 mm on 8 usable frames): the back of the calf from few frames.

## Standard round two (2026-12-08, silhouette v6)

The overshoot above, instrumented per view against the true sections (each
tangent line's gap to the true convex section at its height).

- **The foot seen from above, not the frame.** In every case left over, the
  camera sat 31 to 44 degrees above the ankle (helpers 32 to 43; close framing
  33 to 39, because a closer phone aimed at mid-shin looks down more). In the
  views where the foot points away from the camera, the foot (and in some
  cases the bench's box beside it) shows in the ankle's rows, so those
  outlines are 5 to 100 mm outside the leg's section from the floor up to
  10 to 90 mm above the ankle. Every view counted equally in the per-slice
  ellipse, so the sections there came out wide and the ankle minimum landed
  where the foot stops showing: seed 0 standard-close_framing-00 ankle +11 mm
  (Leg_Length -13, measured), helper-00 and -02 +23 and +22 (retaken by the
  v5 flank gate, as was helper-01 whose ankle was right), and, latent behind
  the depth path, lidar-helper-01 through the silhouette +16 mm (-19, no
  retake). Seed 1 lidar-close_framing-00 is the same (ankle +18 before the
  fix; all 18 views also cut at the bottom of the frame, which the fix does
  not touch).
- **Fix: the ankle walk** (`silhouette.ankle_walk`). From the calf down, each
  slice is refitted from only the lines within 3 mm of the section fitted one
  slice up; a foot outline leaves the leg's section at once and drops out,
  the leg's own taper moves each line a fraction of a millimetre per slice
  and stays. The walk stops where fewer than 70% of a slice's lines agree
  (the foot proper, which every view sees) and the slices below keep their
  own fits; an ankle found less than 10 mm above that stop is a retake (the
  foot hid it, same "hold the phone lower" reason). The foot cue for the
  anterior frame keeps using the sections from before the walk. The v5 flank
  gate is gone: after the walk its residual ratio no longer separates
  anything (helper-00 measures within 2 mm at 2.02, lidar-clean-00 sits at
  2.21).
- **Tuned on seed 0 only**, all 80 captures run through the silhouette (the
  40 LiDAR ones too, as extra data). Ankle error within 3.9 mm in all 65 it
  measures (v5: 60 measured, up to 15.7 mm), worst Leg_Length 18.6 to 6.4 mm
  against truth projected on the reconstructed axis, and the walk reached at
  least 14.5 mm below every ankle it found. The window is narrow on one side: a 2.5 mm tolerance or a 0.75
  stop ends the walk above the true ankle in helper sweeps (lidar-helper-01
  back to +11 mm, standard-helper-00 +8). 3.5 mm or a 0.65 stop moves no
  ankle by more than 5 mm (slightly low: the walk lags the real flare below
  the ankle, which is why the stop exists). Tried and dropped: a
  median-centred tolerance (no better, worse at 2 mm), a hull rule keeping
  the tightest line per normal direction (helper-00 -19 mm: an occluder's
  line is tighter than the leg), and a check that the traced sections widen
  below the ankle (retook helper-00, measured within 2 mm, because of that
  lag).

Seed 0 against the committed baseline: standard retakes 20 to 12.5% (the
three helpers measure: -2.2, +7.1, +0.4 mm), Leg_Length p90 5.98 to 5.25 mm,
OD p90 3.61 to 3.37; OW p90 3.57 to 3.80 comes only from the three helpers
joining the measured set (3.57 to 3.57 on the 32 cases measured by both);
close_framing-00 -13.1 to -3.1, realistic-02 -8.1 to -3.1. LiDAR retakes
12.5 to 10% (sparse_limited-01 now measures through the fallback, +3.2),
nothing else moves. Seed 1 (holdout, run once, unchanged): standard retakes
35 to 22.5%, LiDAR silent bad 6 to 5 (lidar-close_framing-00 -16.2 to +3.8
mm), Leg_Length p90 standard 7.36 to 6.94 and LiDAR 6.56 to 5.80, OW/OD p90
down 0.2 to 0.3 mm on standard.

The eight seed 0 standard retakes under v5, one by one: bent_knee-00, -01,
-02 (flexion 68 to 78 degrees) justified, the thigh crosses the slices well
below the dip; large-01 (flexion 35) conservative, the dip below the kneecap
is visible 3 bins under a thigh onset and would measure within about 5 mm,
but the extremum-window rule that refuses it protects 45 to 90 degrees,
where the minimum at the foot of the thigh is 1 to 15% low (segment.py,
shared, not changed here); close_framing-02 justified, the profile ends at
the true knee, under the top of the frame; helper-00, -01, -02 not
justified, now measured.

Still silent, and why no change in the silhouette can fix them:

- **standard-mask_eroded-00 (seed 0, OD -7.2 mm) and -02 (seed 1, -7.0).** A
  systematic mask erosion of 2.9 and 3.8 px shrinks every section evenly:
  with the true frame the sections are 5 to 6 mm small in both directions,
  circumference 14 to 20 mm short, the shrink 2 x erosion x distance / focal
  length predicts. A uniformly eroded set of outlines is a consistent outline
  of a thinner leg; no residual, view correction or landmark reacts to it
  (the in-leg residual follows the edge jitter, not the erosion). The frame
  adds 1 to 2 mm on seed 0 (12.9 degrees off, foot cone edge). The fix is
  upstream: a mask bias measured on phantoms with known girth (tier 1) and
  either corrected on the phone or used as a calibration constant here.
- **lidar-sparse_limited-00 through the fallback (seed 0, S2_OD +8.6).** 9
  usable views over 135 degrees, lopsided by 20 degrees: the front-to-back
  extent is set by the few lines at the end of the arc, and 1 to 5 mm of edge
  error in several of them makes a 25 mm long +10 mm bump in OD. Its
  leave-one-view-out spread (1.4 mm at S2) is no larger than in sparse cases
  that measure well (standard-sparse_limited-01, 2.6 mm, error 3.4), and
  dropping lines the other views disagree with by 3 mm left the bump, so
  neither a conditioning gate nor per-line rejection separates it. Not a
  regression (same as baseline); the depth path's ankle tie is what sends it
  here.

## What the bench cannot yet simulate

- Real skin, hair and clothing texture, and Vision's real failure modes
  (the other leg, a hand, the chair merging into the mask). Segmentation
  error here is a statistical model, not a segmenter.
- Motion blur, rolling shutter, exposure, and the on-device keyframe choice
  driven by them.
- LiDAR on skin specifically (subsurface scattering, the multipath at the
  leg's silhouette), and ARKit's own depth smoothing beyond the correlated
  noise term.
- Real VIO failure shapes: relocalisation jumps, drift that correlates with
  the sweep's speed, scale error that varies within a capture.
- Anatomy outside the parametric family: very muscular or very thin calves
  with an off-center maximum, varus or valgus legs, swelling, braces, socks
  rolled over the ankle, and the medial/lateral asymmetry of real tibias.
- Real tape error: synthetic truth is exact, tape is not (a few mm).

Tape ground truth on real legs is what calibrates all of this; until then the
synthetic numbers are a regression signal and a map of failure modes, not an
accuracy claim.
