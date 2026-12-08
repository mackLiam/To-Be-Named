# Scan quality program: test data, harness and the iteration loop

Written 2026-12-08. Owner: Liam (decisions, human-only tasks), orchestrating
agent (everything else). This is the long-lived plan for how scan accuracy is
measured and improved for the life of the project, across every capture type.
The how-to for the tool itself is docs/SCAN-BENCH.md; the architecture is
docs/DESIGN.md; the scan design is docs/SCAN-V3-PLAN.md. When this plan and
those disagree, fix whichever is wrong in the same change.

## 1. Why this exists

A shin guard that is a few millimetres off still fits; one built on a
silently wrong measurement does not, and the wearers are mostly minors in
protective gear. So no change to capture, reconstruction or extraction is
judged by eye or by "the tests pass". It is judged by numbers against known
truth, on a corpus that grows every time reality surprises us.

Rules that hold for every change, forever:

1. **Every scan-path change ships with a bench before/after.** The scoreboard
   diff goes in the commit body. No table, no merge.
2. **Silent bad is the metric that matters most.** A retake costs the user a
   minute; a confident wrong measurement costs a guard and trust. A change
   that raises the silent-bad count is rejected even if mean error improves.
3. **Truth is ranked, and the rank is recorded.** Every case says where its
   truth came from (section 3). A number is only as good as its truth.
4. **Every real-world failure becomes a permanent synthetic case.** When a
   real scan breaks something, reproduce it in the generator as a named
   scenario family before fixing it, so it can never quietly come back.
5. **Tune on one set, judge on another.** Real data is split into a tuning
   set and a frozen holdout (section 5.3). Constants are never fitted to the
   holdout.
6. **Body data never leaves the machine it was recorded for.** It is never
   committed, never sent to CI or any cloud service, and only reduced numbers
   (errors, counts, ratios) appear in docs and commit messages.

## 2. What is being measured

Capture types, each with its own slice of every corpus and its own row in
every scoreboard:

| Capture type | Device | Server path | Scale source |
|---|---|---|---|
| `lidar` | iPhone Pro (LiDAR) | capture.json v3 with depth, reconstruct_depth | LiDAR depth (metric) |
| `standard` | any ARKit iPhone | capture.json v3 masks only, silhouette | ARKit VIO (metric, drifts about 1-2%) |
| `video` | any phone or camera roll | forms-video + harness (docs/VIDEO-HARNESS.md) | none (ratios only) |
| `manual` | typed or taped values | manual payload | user |
| `android` | later (SCAN-V3-PLAN 5.7) | same v3 contract | ARCore |

Outputs scored, per capture type and scenario family:

- Leg_Length, and OW/OD at S1 to S4 (the values v1 CAD uses). Bias, mean
  absolute, p90 absolute, max absolute error, in mm.
- ISW/ISD/ICW/ICD, reported but flagged "not used by v1 CAD" until the leg
  model drives them.
- Circumferences at S1 to S4, calf maximum and ankle minimum: not part of the
  25 values, but the one thing anyone can measure with a soft tape, so it is
  the bridge to real-leg truth.
- Retake rate, and the retake reasons (a retake must tell the user what to
  do differently).
- Silent bad: no retake, yet Leg_Length off by more than 15 mm or any OW/OD
  off by more than 6 mm. These are the provisional product tolerances
  (SCAN-V3-PLAN 4.6); they are replaced by the Zane sensitivity study numbers
  when those exist, and this file is updated then.
- Runtime per scan (worker cost and the user's wait).
- Later: fit outcome (section 3, tier 4).

## 3. Test data tiers

Each tier answers a question the one before it cannot. All four are built
and kept up; none replaces another.

### Tier 0: synthetic (generated, unlimited, perfect truth)

The scan bench generator (`python -m forms_pipeline.bench generate`) renders
a seeded population of synthetic legs into exactly the files the phone
uploads, with a truth.json beside each case.

- **Population:** child to large adult (Leg_Length about 240 to 460 mm),
  varied girth, calf position and section shape (near round, deeper than
  wide, wider than deep), tibial crest, malleoli, kneecap, foot, thigh.
- **Scenario families:** clean, realistic, narrow and lopsided sweeps, bent
  knee 30 to 90 degrees, sway, child, large, mask dilation and erosion, VIO
  scale error, tracking loss, clutter (chair, other leg). Each family is
  named so the scoreboard says what breaks.
- **Suites:** `smoke` (a handful, runs in CI on every change), `standard`
  (about 60 to 80 cases across both capture types, minutes, run before every
  scan-path commit), `full` (hundreds, run before a release and nightly when
  a scheduled runner exists).
- **Determinism:** the same seed and generator version give byte-identical
  corpora. The generator is versioned; a generator change regenerates the
  corpus and re-baselines (section 6.3), never silently.
- **Weakness:** the generator only knows the failure modes we taught it.
  Tier 0 numbers are an upper bound on real accuracy, never the claim.

### Tier 1: physical phantoms (real sensors, perfect truth, no body data)

We own a printer. A printed leg is the cheapest way to get real LiDAR noise,
real Vision masks and real ARKit drift against geometry known to a tenth of a
millimetre, with no consent question.

- Print two or three phantoms from synthetic legs the generator already
  knows (child, adult, large), solid or thick-walled PETG, mounted upright
  on a base with a foot. Optionally one bent-knee phantom.
- Finish matte in a skin tone (LiDAR and segmentation both behave
  differently on shiny or grey plastic). Repaint later in a darker tone to
  cover skin-tone variation in the Vision masks.
- Add two or three reference cylinders of known diameter for quick sensor
  checks.
- Truth is the CAD file itself: the bench scores a phantom scan against the
  exact mesh that was printed (cases carry `"source": "phantom"` and the
  mesh id).
- This is how the simulator is calibrated (section 7): real noise from
  phantom scans, fed back into the generator's noise parameters.

### Tier 2: real legs with tape truth (consented)

The only tier that sees skin, hair, soft tissue, real knees and real people
holding phones.

- **Subjects:** start with Liam, then five, then ten family legs (SCAN-V3-PLAN
  section 16), adults first. Minors only with guardian consent recorded in
  docs/accuracy-log.md, per the existing consent rules there.
- **Tape protocol (per leg, about 10 minutes, written once in
  docs/accuracy-log.md and followed exactly):** Leg_Length from the bottom
  of the ankle to the knee point with two books and a tape; marks at 20, 40,
  60 and 80% of it; circumference at each mark and at the calf maximum and
  ankle minimum; width and depth at each mark with a caliper or two books
  when available. Each value measured twice; disagreements over 3 mm get a
  third measurement.
- **Captures per session:** standing with a helper, and seated solo, on both
  capture types when the phones are available, each repeated twice (the
  repeat gives repeatability, which no truth can).
- **Before our app writes v3 bundles:** captures come from a third-party
  LiDAR app's raw export (3D Scanner App "All Data"), converted to v3 by an
  importer in the bench. After: the app's dev build exports its own bundle
  (section 8).
- Cases carry `"source": "real"`, partial truth (only what was taped), and
  the truth's provenance (who measured, how, repeat spread).

### Tier 3: production and fit outcomes (consented field data)

Once real orders exist, the real truth is whether the guard fit.

- Opt-in only, with the training-data consent text from the legal review
  (SCAN-V3-PLAN section 15 item 4). Default is no retention beyond the
  existing retention policy.
- Signals: remake requests and their reasons, "does not fit" reports, and
  the measurement versions behind each order (already recorded per row).
- These never become bench cases with raw data unless the consent covers
  it; they feed aggregate fit-rate dashboards per algorithm version and
  calibrate the product tolerances.

## 4. The harness (scan bench)

One tool, `python -m forms_pipeline.bench`, with three verbs. Full usage in
docs/SCAN-BENCH.md.

- `generate`: writes a Tier 0 corpus (`--suite smoke|standard|full`,
  `--seed`).
- `run`: runs every case through the production path (bundle parse,
  validators, routing, reconstruction, OBJ round trip, extraction with the
  anterior hint, plausibility gate) with local storage fakes, in parallel,
  and writes results.json and a markdown scoreboard.
- `compare`: diffs two results files and exits non-zero on a regression.

Design rules that keep it trustworthy:

- **Production code, not a copy.** The bench calls the real handlers. If a
  routing or validation change is not visible in the bench, the bench is
  broken.
- **The bench never imports into the worker.** Test tooling is not shipped
  to the job runner.
- **Results carry every version:** SILHOUETTE_VERSION, DEPTH_VERSION,
  EXTRACTION_VERSION, generator version, corpus id and git commit, so two
  tables are only compared when that is meaningful.
- **One truth format for every tier** (truth.json, documented in
  SCAN-BENCH.md), with partial truth allowed and scored on what is present.
- **Importers are adapters at the edge:** anything foreign (a third-party
  export, a video, an old v2 bundle) is converted into a v3 case directory
  first, then runs the one path. No special cases inside the runner.

## 5. Corpus management

### 5.1 Where data lives

- Generated corpora and results: `services/pipeline/recordings/bench/`
  (gitignored). Regenerate rather than copy.
- Phantom and real cases: `services/pipeline/recordings/real/<case-id>/`
  (gitignored), on Liam's FileVault-encrypted Mac only. A backup, if any,
  goes to an encrypted drive Liam controls, never a shared cloud folder.
- Committed: only the generator, the bench code, small JSON baselines with
  aggregate numbers (`services/pipeline/bench/baseline-*.json`), and this
  documentation.

### 5.2 Case ids and the corpus manifest

- Case id: `<source>-<capture type>-<yyyymmdd>-<nn>`, for example
  `real-lidar-20261209-01`. No names, no initials: a separate private
  mapping (Liam's notes, not the repo) links ids to people for consent.
- Each corpus directory has a manifest.json listing case ids and a content
  hash per case, so a results file names exactly what it ran on.

### 5.3 Tuning set and holdout

- Real and phantom cases are assigned once, at intake, to `tune` (about 70%)
  or `holdout` (about 30%), recorded in truth.json and never changed.
- Algorithm work looks at tune results only. The holdout is run before a
  release or when a change claims a real-data improvement, and its numbers
  are what get quoted as "real accuracy".
- When the holdout has been looked at too often to be honest (more than
  about ten release checks), freeze it as history and recruit a fresh one.

### 5.4 Deletion

A subject who withdraws consent: delete their case directories, their rows
in any results file kept locally, and their entry in the private mapping.
Committed baselines hold only aggregates, so nothing in git needs changing.

## 6. How the bench gates work

### 6.1 When each suite runs

| Suite | When | Where | Gate |
|---|---|---|---|
| smoke | every commit (pytest) | local and CI | must pass |
| standard | every scan-path change before commit (`make bench`) | local | compare must pass, table in commit body |
| full | before a release, and nightly when a runner exists | local, or a scheduled cloud agent (synthetic only) | reviewed by the orchestrator |
| real tune | whenever new real cases arrive, and for any change that claims real improvement | Liam's Mac only | reviewed, numbers recorded in accuracy-log.md |
| real holdout | before a release | Liam's Mac only | ship gate (section 6.2) |

### 6.2 The ship gate for a capture type

A capture type is enabled for real orders only when, on the real holdout:

- at least 8 of 10 legs are within the product tolerances on every OW/OD and
  Leg_Length (SCAN-V3-PLAN section 12), none worse than 8% on any OW/OD;
- silent bad is zero;
- retake rate is under 20% for a careful first-time user;
- and the standard synthetic suite shows no silent bad in that capture type.

### 6.3 Baselines are changed on purpose

`compare` checks against a committed baseline. Updating a baseline is a
reviewed act: its own commit (`test(bench): rebaseline ...`) whose body
says why (an algorithm improvement, a new scenario family, a generator
version), with the old and new summary tables. A regression is never
"fixed" by rebaselining without that explanation.

## 7. Keeping the simulator honest

Tier 0 is only useful while it resembles reality. Every time Tier 1 or Tier 2
data arrives:

1. Run the same capture through the bench and through a "residual report"
   that measures what the generator models: depth noise against distance,
   flying-pixel rate at edges, confidence distribution, mask boundary error
   against the phantom's true silhouette, VIO scale error, pose drift, sway
   amplitude, typical sweep span and lopsidedness.
2. Compare those distributions with the generator's parameters.
3. Update the generator's defaults (a new generator version), regenerate,
   rebaseline (section 6.3).
4. If real data shows a failure mode the generator cannot produce at all,
   add a scenario family for it (rule 4 in section 1).

The goal is that the standard suite's error on a capture type predicts the
real tune set's error within a stated margin. That margin is written in
SCAN-BENCH.md and tracked; when it widens, the simulator is the next job.

## 8. Getting real captures in (the on-device loop)

1. **Now:** a third-party LiDAR app's raw export, through an importer into
   v3 cases. Lets the server side be validated on real depth before the app
   writes depth itself.
2. **Next:** the app's dev build gets a "share capture bundle" action after a
   scan (dev and internal builds only, behind the existing dev flag, never
   in production), so a capture can be AirDropped to the Mac and dropped
   into `recordings/real/` with a truth.json. This is the same bundle the
   server would receive, so the bench runs exactly what production runs.
3. **Later:** with consent, the admin panel can mark a production scan as a
   bench case, exported through the same path, for Tier 3.

## 9. The iteration loop (what an agent or a person does every time)

1. Pick the worst thing on the scoreboard: highest silent bad, then highest
   p90 on a value CAD uses, then retake rate.
2. Write the hypothesis and the scenario family that shows it.
3. Change one thing (an algorithm, a gate, a capture instruction).
4. `make bench` (standard suite) and `compare` against the baseline.
5. If it helps synthetic, run the real tune set.
6. Commit with the before/after table. Rebaseline only on purpose.
7. If the change moved a decision (a gate, a tolerance, a capture pose),
   update DESIGN.md or SCAN-V3-PLAN.md in the same series.

Agents follow docs/OPERATING-PROCEDURE.md for this as for anything else; the
bench output is the review evidence the orchestrator checks.

## 10. Phases

| Phase | Work | Who | Exit |
|---|---|---|---|
| A. now | Tier 0 generator, bench run/compare, baselines, smoke in CI | agents | `make bench` works; standard baseline committed |
| B. this month | 3D Scanner App importer; Liam's own leg, taped, both poses; first phantom printed and scanned | agents + Liam | first real and phantom rows in the scoreboard |
| C. | Simulator calibration report (section 7); generator v2 from phantom data | agents | synthetic predicts phantom error within a stated margin |
| D. | App writes v3 with depth (Swift); dev "share capture bundle"; on-device runs on Liam's Pro and a standard iPhone | agents + Liam | own-app captures in the real set, both capture types |
| E. | Five, then ten family legs; tune/holdout split; ship gate run | Liam + agents | ship gate (6.2) green for lidar, then standard |
| F. ongoing | Nightly full suite; Tier 3 fit-outcome dashboard; Android writer joins the same corpus | agents | fit rate per algorithm version visible in admin |

## 11. Human-only tasks this plan depends on

- Accept the Xcode license on the Mac (`sudo xcodebuild -license accept`):
  blocks every Swift build.
- Scan your own leg (3D Scanner App, LiDAR, "All Data" export), standing
  with a helper and seated solo, and tape it per the protocol.
- Print and paint the first phantom (the agents produce the STL).
- Consent and tape for family legs; guardian consent for any minor.
- The Zane sensitivity study that replaces the provisional tolerances.
- Legal review of the training-data consent text before Tier 3.
