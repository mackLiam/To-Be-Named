# FORMS - System Design Document

**Status:** Draft v1 · **Date:** 2026-07-01 · **Author:** Liam Mackenzie (with Claude)

---

## 1. Product Summary

FORMS sells custom-fit, 3D-printed soccer shin guards. A user scans their leg with
their phone; the app extracts 25 measurements from the reconstructed mesh; those
measurements drive a parametric CAD model that generates a print-ready STL; the
guard is printed and shipped. The core value proposition is a **fully automated
scan-to-print pipeline** - no human touches a CAD file per customer.

The scan is never printed directly. It is a _measurement instrument_. The printed
geometry always comes from the parametric model, which guarantees printability,
consistent wall thickness, and consistent protective properties regardless of
scan noise.

One contract, many products: the same 25 measurements drive multiple guard
models (a minimal Pro cut, a standard Club cut, an extended-coverage Junior
Max) and, later, standard S/M/L presets. Product-line architecture: §7a.

### The 25 variables

- `Leg_Length` (1): bottom of the ankle to the knee
- Four cross-sections S1-S4 at 20/40/60/80% of leg length measured up from
  the bottom of the ankle (S1 nearest the ankle, S4 nearest the knee), each
  with six dimensions: `ISW`, `ISD`, `ICW`, `ICD`, `OW`, `OD` (24)

Names and slice positions CONFIRMED 2026-07-02 against the Onshape model's
variable table (schema 1.0.0). The model's current values are placeholders
(for example Leg_Length 250mm with S1_ISW 15mm); the geometric meaning of
each dimension within the model's sketches still needs a walkthrough with
the collaborator (see section 12).

---

## 2. Goals and Non-Goals

### Goals

1. Prove the scan → measurements → CAD → STL pipeline end-to-end with real scans.
2. Ship an iOS app first; keep the architecture Android- and web-ready.
3. Fully automated per-order geometry generation - zero manual CAD work.
4. A stack a solo/small team can operate, that won't need a rewrite at 10k orders/month.
5. Treat leg scans as sensitive personal data from day one.

### Non-Goals (for now)

- Android on-device photogrammetry (no OS API exists; addressed via server-side path, §6).
- Owning print hardware / print-farm software (outsource fulfillment initially).
- Real-time scan feedback beyond what Apple's capture UI provides.
- Multi-region deployment, SSO/enterprise features, team accounts.

---

## 3. Architecture Overview

```
┌─────────────────────┐     ┌──────────────────────┐
│  iOS app (RN/Expo   │     │  Web app (Next.js)   │
│  + Swift capture    │     │  account, orders,    │
│  native module)     │     │  marketing, admin    │
└─────────┬───────────┘     └──────────┬───────────┘
          │  HTTPS (Supabase client + REST)
          ▼                            ▼
┌──────────────────────────────────────────────────┐
│                 Supabase (managed)               │
│  Auth · Postgres (RLS) · Storage (meshes, STLs)  │
│  Edge Functions (thin API glue, webhooks)        │
└─────────────────────┬────────────────────────────┘
                      │ job queue (Postgres-backed)
                      ▼
┌──────────────────────────────────────────────────┐
│         Pipeline worker (Python / FastAPI)       │
│  1. fetch OBJ from Storage                       │
│  2. PCA axis-find + slice → 25 measurements      │
│  3. push variables → Onshape REST API            │
│  4. poll regen, export STL → Storage             │
│  5. mark order ready-to-print                    │
└─────────────────────┬────────────────────────────┘
                      ▼
        Fulfillment (print partner API / manual)
        Payments: Stripe · Errors: Sentry · Analytics: PostHog
```

Guiding principle: **the phone captures; the backend computes.** Everything after
mesh upload is server-side, so iOS, Android, and web all converge on the same
pipeline, and the pipeline can be tested without any phone at all.

---

## 4. Tech Stack (recommended, with rationale)

| Layer                             | Choice                                                                                                                                                                                                          | Why                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Product app (iOS + Android + web) | React Native + **Expo Router universal app** (custom dev client / EAS)                                                                                                                                          | Already started; one codebase ships as both native apps _and_ the web app (`app.zells.com`) - identical UX across platforms by construction (see §5). Must move off Expo Go.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Capture module                    | **Swift native module** wrapping `ObjectCaptureSession` / `PhotogrammetrySession`                                                                                                                               | Only way to reach Apple photogrammetry. Small, isolated, testable surface. iOS-only; gated off on other platforms.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Marketing + admin                 | **Next.js (TypeScript)** on Vercel                                                                                                                                                                              | `zells.com` SEO pages + internal admin panel. Server components keep admin secrets off the client.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Monorepo                          | **pnpm workspaces + Turborepo**                                                                                                                                                                                 | Share types (measurement JSON schema, order states), API client, and design tokens between mobile and web.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Language (app tier)               | **TypeScript everywhere**                                                                                                                                                                                       | One shared type for the 25-variable payload prevents the most likely class of pipeline bug: key/unit mismatches.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Backend platform                  | **Supabase** (Auth, Postgres, Storage, Edge Functions)                                                                                                                                                          | Already planned. Postgres + Row Level Security + signed storage URLs covers 90% of backend needs with near-zero ops. Portable: it's just Postgres if you ever leave.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Pipeline service                  | **Python 3.12 + FastAPI worker** (trimesh/numpy/scipy)                                                                                                                                                          | The measurement script is already Python; the geometry ecosystem (trimesh, open3d) is Python-native. Runs as a queue consumer, not a user-facing API.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Job queue                         | **Postgres-backed queue** (pgmq or Graphile Worker)                                                                                                                                                             | Pipeline jobs are minutes-long and must survive restarts/retries. Using Postgres avoids a second piece of infrastructure (no Redis/SQS yet). Swap for SQS later if needed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Worker hosting                    | **Fly.io or Railway** (Docker)                                                                                                                                                                                  | Cheap always-on container, scale-to-N later. Modal is a good alternative if jobs become bursty/GPU-bound.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| CAD generation                    | **Onshape REST API** (MVP)                                                                                                                                                                                      | Collaborator's parametric model already exists and accepts the 25 variables. See §7 for the scaling caveat and exit strategy.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Payments                          | **Stripe hosted Checkout on every platform** (decided 2026-09-30, replacing Payment Sheet on mobile)                                                                                                            | Industry default; handles SCA/tax/receipts. Hosted Checkout keeps PCI scope at SAQ-A, needs no native SDK or EAS rebuild, and physical goods may be sold outside in-app purchase. The app asks `POST /api/checkout` (apps/web) for a session URL and opens it; the server prices every guard in the cart (base price per guard times legs, one function in apps/web/src/lib/checkout.ts; §7a.7) and the signed webhook marks it paid. Cards only (wallets included).                                                                                                                                                                                                                                                             |
| Auth                              | **Supabase Auth**: email one-time code (sign-in and sign-up are one flow) + guest mode as Supabase anonymous users; Sign in with Apple once the Apple Developer account exists (+ Google for Android/web later) | Sign in with Apple is required by App Store review when any third-party login is offered. Guests are real auth users so the existing RLS scopes their scans unchanged, and a guest upgrades by attaching an email, keeping the user id, so nothing migrates. A guest whose email already has an account brings its scans along through a single-use transfer token (migration 0012). **Paying needs a member account**: RLS refuses order inserts from anonymous users. Sessions live in Keychain/Keystore on native. Accounts can be deleted and exported in-app (App Store 5.1.1(v), GDPR). Staff (admin panel) need password + TOTP (AAL2). See section 9 and supabase/README.md "Accounts and sign-in". |
| CI/CD                             | **GitHub Actions** + **EAS Build/Submit** (mobile), Vercel (web), Docker deploy (worker)                                                                                                                        | Solves the "no Mac" problem for release builds - EAS builds iOS in the cloud (see §5).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Errors / analytics                | **Sentry** (app + worker) · **PostHog** (funnel: scan started → scan succeeded → order)                                                                                                                         | Scan failure rate is the #1 product metric; instrument it from day one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

### Deliberately deferred

- Kubernetes, microservices, GraphQL, Redis, Kafka: unnecessary below ~10k orders/month.
- Custom auth, custom file CDN: Supabase covers both.
- In-house print farm software: use a fulfillment partner's API first.

---

## 5. Platform Strategy

### iOS (first)

- `ObjectCaptureSession` (guided capture UI) requires **iOS 17+ and a LiDAR
  device** (iPhone 12 Pro and later Pro models). On-device
  `PhotogrammetrySession` reconstruction has its own device floor (A14+, RAM
  gated). **Decide and enforce a minimum supported device list early** - it
  directly shapes the addressable market and the App Store listing.
- **Critical:** `PhotogrammetrySession` cannot run inside Expo Go. The path is:
  Expo custom dev client (`expo-dev-client`), a Swift native module (config
  plugin) exposing capture + reconstruction, built via **EAS Build** - which
  also removes the Windows/Mac-VM blocker for producing installable builds.
  A physical iPhone with LiDAR is still required for testing capture itself.
- **Dev-machine recommendation:** skip MacStadium (~$100+/mo). A **used M1 Mac
  mini (~$250-350 one-time)** pays for itself inside three months, gives real
  Xcode + device debugging (EAS cloud builds are slow for iterate-debug loops on
  a native module), and later becomes the server-side reconstruction worker for
  Android/older iPhones (§ below) - one purchase, three jobs.

### Android (later)

- No OS photogrammetry API. Two options:
  1. **Server-side reconstruction (recommended):** Android app captures a guided
     photo burst, uploads images, backend reconstructs. Reconstruction options:
     a Mac mini worker running macOS `PhotogrammetrySession` (cheap, same output
     format as iOS), or a paid API (Luma AI, KIRI Engine).
  2. Third-party on-device SDK - pricier and quality varies.
- Because the pipeline is server-side from the OBJ onward (§3), Android support
  is _only_ a capture problem, not a pipeline problem. This is the main payoff
  of the "phone captures, backend computes" split.
- The server-side reconstruction path is also a **fallback for older iPhones**
  (photo upload instead of on-device reconstruction), widening the iOS market.

### Web

- No capture on web (no camera-based photogrammetry worth shipping). Everything
  else has **full parity** with the mobile app: same account, same scan library,
  same shop, same order history - guaranteed structurally because there is only
  one backend (Supabase) and both clients are thin views over it. A scan made on
  the phone is immediately visible and orderable on the web, and vice-versa for
  orders.
- **Codebase strategy - one product app, three platforms:** build the product
  surface (login, scans, shop, orders, profile) as a single **Expo Router
  universal app** that ships as the iOS app, the Android app, _and_ the web app
  (served at `app.zells.com` via Expo's web output). Identical look and behavior
  across all three is then automatic, not a discipline to maintain across two
  codebases. Platform-only features (the capture flow) are gated: on web/Android
  the "Scan" tab becomes "scan on your iPhone, it appears here" until server-side
  reconstruction ships.
- **Browser upload path:** because the pipeline starts at "mesh file in storage,"
  the web app can also accept a **direct upload** instead of capturing:
  1. _Mesh upload (OBJ/USDZ)_ - e.g. from Polycam/Scaniverse or any scanner app.
     Technically trivial to support, but carries the **scale problem**: an OBJ
     has no units, and pure-photogrammetry meshes (no LiDAR) have _arbitrary
     scale_ - every measurement would be precisely, plausibly wrong. Accept only
     sources with trustworthy real-world scale (LiDAR-derived), enforce the §6
     plausibility gates, and require a user-confirmed reference measurement
     (e.g. knee-to-ankle length in cm) as a cross-check - and to rescale when
     the mesh is uniform but unscaled - before the scan is marked valid.
  2. _Photo/video upload → server-side reconstruction_ - same backend path
     already planned for Android (§ above); the browser is just another capture
     client. Ships when the reconstruction worker ships; capture-guidance UX
     (coverage, lighting, distance) is the quality risk without a native
     guided-capture UI.
     Primary path stays the guided iPhone capture (best quality, known scale);
     upload is the fallback/compatibility path, not the default.
- **Next.js stays, but smaller:** `zells.com` marketing/SEO pages and the
  **internal admin panel** (orders: status moves, tracking, history;
  products: catalog, price, availability, CAD descriptor; pipeline job
  status, failed-scan triage, break-glass STL download). The panel writes
  the same Supabase tables the app's Shop and Orders tabs read, through the
  service role; there is no separate shop backend. These want SEO and server-side secrets
  respectively - the two things Expo web is worst at.
- **Scan reuse & reorder:** a validated scan's 25 measurements are small JSON
  kept indefinitely (only the heavy raw mesh is deleted per the retention policy
  in §9.3). Reordering - same measurements, different guard model/style - is a
  measurements-only operation, so it works forever, from any platform, with no
  rescan, and costs nothing to store.

---

## 6. Scan → Print Pipeline Design

Model the pipeline as an **explicit state machine persisted in Postgres**, one row
per scan job. Every arrow is a queue-driven worker step with retries and a
dead-letter state:

```
captured → uploaded → measuring → measured → generating_cad
        → stl_ready → queued_for_print → printing → shipped
   (any step) → failed(step, reason, retriable)
```

Step details:

1. **Capture (device):** Apple capture UI → USDZ/OBJ export → compress → upload
   to Supabase Storage via short-lived signed URL. Client never talks to the
   worker directly.
2. **Measure (worker):** `extract_shin_measurements.py` logic - PCA axis, four
   slices, 25 values. Add **validation gates**: each measurement checked against
   human-plausible ranges (e.g., calf width 6-16 cm); out-of-range → job fails
   with a user-facing "please rescan" reason rather than generating garbage
   geometry. Log all 25 values per job for drift analysis.
   The leg estimator (`forms_pipeline/shape`, SCAN-V3-PLAN.md section 4,
   contracts in docs/ESTIMATOR-V1.md) and its versioned prior exist since
   2026-11-11 but are **not wired**: measuring still runs extraction only
   until Phase 1b, after the Phase 0 ground truth.
3. **CAD (worker):** push variables to Onshape via REST, poll regeneration,
   export STL, store next to the scan. **Units:** Onshape stores meters
   internally regardless of display units - the worker owns a single
   canonical-units boundary (pipeline computes in mm, converts to meters exactly
   once, at the Onshape client). The 25 variable names must match the Onshape
   model exactly - frozen in a shared, versioned JSON Schema that the
   extraction script, the TypeScript types, and the Onshape client all validate
   against. Names confirmed against the model's variable table 2026-07-02
   (schema 1.0.0); the remaining integration risk is the geometric meaning of
   each dimension inside the model's sketches, not the names.
4. **Fulfillment:** initially manual (admin downloads STL, sends to print
   partner, marks shipped). Later: print partner API + webhook status updates.

**What the customer sees (migration 0013):** `scans.status` is driven by a
trigger on the scan's measure job (pending/running -> processing,
succeeded -> ready, dead_letter -> failed with `scans.failed_step`), never
by the client and never by worker code, so every path that moves a job
(worker, deletion RPC, admin retry) keeps the app truthful. CAD jobs belong
to orders: one active CAD job per (order, scan) (migration 0016), started
by the paid transition and dead-lettered if the order is cancelled.

Cross-cutting rules:

- **Idempotency everywhere.** Every step keyed by `job_id`; re-running a step is
  safe. Onshape calls carry the job id so a retry doesn't double-generate.
- **Never mutate, always version.** Keep raw mesh, measurements JSON, and STL
  per job. A pipeline bug can be re-run against stored meshes without asking
  users to rescan; measurement history enables regression testing when the
  extraction algorithm changes.
- **Golden-file test suite:** a library of real OBJ scans with hand-verified
  expected measurements, run in CI against the extraction script. Start building
  it with the first real scan (the Sketchfab OBJ works as scan #0 for plumbing
  tests, not accuracy tests).

---

## 7. Onshape: Fine for MVP, a Bottleneck at Scale

Onshape is the right MVP choice - the model exists and is validated. Known
constraints to design around:

- **Rate limits & latency:** API regeneration + export is seconds-to-minutes per
  part and rate-limited per account. At meaningful order volume this becomes the
  pipeline's throughput ceiling. Mitigation now: queue with concurrency of 1-2
  and measure per-order latency from day one.
- **Concurrency:** parallel orders must not fight over one workspace. Pattern:
  create a per-job branch/version (or per-job copy of the document), set
  variables, export, delete. Never write variables into a shared workspace two
  jobs use simultaneously.
- **Vendor risk:** per-seat pricing, API terms, and the model living in a
  collaborator's account. Get the document into a company-owned Onshape account
  early.
- **Exit strategy (post-PMF):** port the parametric model to code-CAD -
  **CadQuery or build123d** (Python, OCCT kernel). Geometry generation then runs
  in-process in the worker: no external API, no rate limits, pennies per part,
  horizontally scalable. Significant one-time effort; do it only after the
  product is validated. The architecture already isolates this behind a single
  "CAD client" interface in the worker, so it's a swap, not a rewrite.

**Implementation status (2026-07-06):** the provider layer exists. Descriptor +
registry live in `services/pipeline/src/forms_pipeline/cad/` (Python) and
`packages/shared/src/cad.ts` (TypeScript); `products.cad_model` added in
migration `0006_cad_models.sql`; the worker resolves job -> order -> product
descriptor with an env-driven Onshape default (degrading to `dry_run` without
credentials) for product-less Phase 0 jobs. The two descriptor validators are
one logical artifact: change them in the same commit. Full model-line design:
§7a.

---

## 7a. Product Line: One Contract, Multiple Guard Models

The measurement contract is singular and frozen; the product line is plural and
open-ended. Every product FORMS sells is a separate parametric CAD model that
consumes the **same** 25-variable schema. New products never fork the contract;
they only add a new model behind it. This is the second major payoff of the
"scan is a measurement instrument, not a printable" decision in §1.

### 7a.1 Planned model tiers

Different players want different guards. Pros wear the smallest, lightest guard
the rules allow; parents of young players want maximum coverage and visible
protection. Both are the same pipeline with a different model at the end:

| Tier (working name)  | Coverage philosophy                                                                                                  | Target buyer                                                    | Notes                                                                                                                                                                                            |
| -------------------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **FORMS Pro**        | Minimal footprint: shortest legal shell, thinnest profile, lowest weight. Sits low on the shin.                      | Serious/adult players who cut down stock guards today           | Coverage floor bounded by league rules (IFAB Law 4 requires "reasonable protection"; NOCSAE/EN 13061 define testable coverage zones, see §12.4). Do not undercut a certifiable minimum silently. |
| **FORMS Club**       | Balanced coverage and weight. The default.                                                                           | Most players                                                    | This is the collaborator's existing model; Phase 0-2 ship only this.                                                                                                                             |
| **FORMS Junior Max** | Extended coverage: shell runs higher toward the knee and wraps further around the calf; optional ankle-guard add-on. | Parents buying for kids/toddlers; safety is the purchase driver | Same 25 inputs; the model internally extends margins as functions of Leg_Length and slice dims. Youth leagues are also where certification matters most (§12.4).                                 |

Tier count and names are product decisions, not architecture: the architecture
supports N models from day one.

### 7a.2 How a product selects its model (the CAD descriptor)

Each row in `products` carries a `cad_model` JSONB descriptor (contract shape in
`packages/shared/src/cad.ts`, mirrored in the Python pipeline):

- `provider`: registry key (`onshape` now; `cadquery` post-port, §7; `dry_run`
  for credential-free pipeline tests).
- `ref`: provider-specific address (Onshape: document_id / workspace_id /
  element_id).
- `variable_map`: optional mapping from schema names to that model's variable
  names, for models whose internal naming drifted before the freeze. Absent
  means identity mapping.
- `schema_version`: which measurement schema version the model was built
  against, so a future schema 2.x cannot be silently fed to a 1.x model.
- `profile` (required, added with schema 1.1.0): how the stored leg
  measurements become the model's variables. `{"kind": "identity"}` passes
  them through; `{"kind": "crest_spline_v1", "wrap": {"inner_shin",
"inner_calf", "outer"}}` builds the crest-relative points the FORMS
  Onshape model reads (section 12.2), with the wrap fractions saying how far
  round each side the guard reaches. Wrap is per product, which is how one
  model serves a narrow Pro and a wide Junior Max. `{"kind": "leg_contour_v1",
  "wrap": {"inner", "outer"}}` (2026-12-23) reads those points off the scan's
  leg model instead, at the size and place the customer chose (7a.6). It is the
  recipe the app draws, and `guard-values-v1.json` holds both to the same numbers.
  Its wrap must be the one the app draws. Like the preview, it
  goes by the scan alone: measurements typed in later do not change the guard. No product uses it yet.
- **Left and right:** every model draws a left guard. The pipeline mirrors the STL
  for a right leg (`cad/dispatch.py`), whatever the provider or profile.

The Onshape client resolves the descriptor per job from the ordered product.
Nothing about a specific document is hardcoded in the worker. Adding a model =
inserting a product row + validating the new document regenerates across the
schema's plausible ranges. Zero new pipeline code.

### 7a.3 Sizing modes: custom-fit and standard presets

Two sizing modes per product, both flowing through the identical pipeline:

1. **Custom (primary):** the 25 values come from the customer's scan.
2. **Preset S/M/L (§12.7):** a preset is nothing more than a canonical,
   hand-curated 25-variable value set stored as data (per size, per model),
   sourced initially from anthropometric tables and later refined from
   accumulated real-scan distributions. Because inputs are fixed, preset STLs
   are cacheable: generate once per (model, size, model-version), reuse
   forever. Presets give: a no-scan fallback product (Android/older-iPhone
   users before server-side reconstruction ships), a toddler path (scanning a
   wiggling three-year-old may never be reliable; a Junior Max preset in
   toddler sizes is the realistic product there), a print-partner calibration
   article, and a sellable SKU before scan UX is perfected.

### 7a.4 Per-model launch checklist

Every new model (and every material/process change to an existing one) must
pass before it becomes purchasable:

1. Regeneration sweep: model regenerates cleanly across the schema's full
   plausible ranges (automated sweep via the pipeline, not spot checks).
2. Fit validation: printed on 3+ real scanned legs in the target segment,
   fit feedback recorded in `docs/accuracy-log.md`.
3. Print validation: test prints in the production material with the
   fulfillment partner; wall thickness / impact behavior signed off (§12.5).
4. Compliance position stated for the tier (§12.4): certified, certifiable,
   or explicitly "training use" marketing.
5. Catalog entry: product row with correct `cad_model` descriptor, pricing,
   photos, and (if preset-capable) preset value sets.

### 7a.5 Colors, per part

Customers pick the guard's colors; we set which are available (decided
2026-12-22). Colors belong to parts, not to the product as a whole, so a design
with more parts (a soft TPU body under a harder outer shell, a strap, a badge)
is more rows in the admin, not new code. Up to 6 parts with up to 12 colors.

- `products.color_options` (0027) lists the parts and their colors, edited on the
  admin product page. No parts means no picker; a part with one color is shown
  but not a choice. The first color of a part is the default.
- `orders.colors` is a snapshot of names and values, so withdrawing or renaming
  a color never changes a paid order. Remakes copy it. It is shown in the print
  queue, on the order and on the packing slip.
- Checkout refuses a pick that is no longer offered (`color_unavailable`); it
  never substitutes one. Colors do not change the price.
- Shape and rules: `packages/shared/src/colors.ts`, the only validator. The 3D
  preview paints any part whose id its guard design has (7a.6).
- Not modeled yet: which material a part is printed in, and per-color stock.
  Color is not part of the CAD descriptor and never reaches the pipeline: each
  STL is one mesh today, so printing parts in different colors needs the model to
  export its parts separately.

### 7a.6 Trying a guard on in the app

The app draws the real CAD parts on the customer's leg, not a look-alike. Each
product may have one **guard design** (`forms.guard-design` v1, contract in
`packages/shared/src/guardDesign.ts`, stored in `guard_designs`, 0029): the parts,
slimmed to about 5000 triangles each and stored relative to the shin (how far round
from the crest, how far up, how many mm off the skin), so one design wraps any leg.

- **What is printed, for a `guard_design` product.** With that provider in `cad_model`
  (profile `leg_contour_v1`) the pipeline bends this same design onto the scanned leg
  (`cad/wrap.py`), with no CAD service. Both sides are held to the same points
  (`wrapped-guard-v1.json`, within 0.1 mm). It refuses a part with holes. For any other
  provider the design is a drawing aid and the guard comes from the CAD model. The
  preview lays a design on an inside surface built like the CAD model's (four points at
  four heights, straight front), so it is stiff and shows real gaps. Exported guards still
  differ from it by up to 5 mm, and it reaches farther round (docs/FIT-AND-LOOK-PLAN.md 5).
- **Part ids match `color_options`**, so a picked color lands on its part. A guard
  that is one part in CAD is one color.
- **Adding one:** export a left guard from Onshape as binary STL, one file per part,
  and choose them under "3D preview" on the product's admin page. The browser
  converts them; the server gets under 1 MB, validates it and writes an audit row.
  Removing it there takes the guard off customers' legs; pausing the product takes
  it out of the shop. No app release for either.
- A guard with a design can be tried on even while it is coming soon.
- **Move or resize** (2026-12-23): the view holds still, a drag moves the guard and a
  pinch sizes it (60 to 115 percent), the same on both legs, mirrored. Kept per product
  on the device (`apps/app/src/lib/placement.ts`). At payment the order keeps it as
  `orders.placement` `{size, up, around}` (0032), null when as designed; the limits are in
  `packages/shared/src/placement.ts` and again in SQL, and checkout refuses anything
  outside them. A remake copies it. The CAD job follows it for a product whose profile
  is `leg_contour_v1`; under any other profile a moved guard fails its job rather than
  come out as designed. No product may open for sale without that profile
  (FIT-AND-LOOK-PLAN.md 5 says what is still in the way).
- Five designs from the Onshape "MVP" document live in
  `packages/shared/guard-designs/` for local seeding and sample mode. They are
  derived, 120 to 230 KB of JSON each, and are the one exception to "no meshes in
  git". `packages/shared/scripts/guard-design.mjs` makes them.
- Three rounded designs (`oval`, `ridge`, `drop`, 2026-12-23) are our own, drawn from
  formulas by `packages/shared/scripts/oval-designs.mjs`: an oval outline with no
  corners, a shell over 3 mm of foam, 1 mm off the skin. They are coming soon and cannot
  be made yet: each needs a CAD model that follows the leg (section 7a.4). Their shells
  hold about as much plastic as the MVP guard and, by section shape alone, resist
  bending along the shin about as well (within about 10 percent), with more thickness
  over the bone. That is arithmetic on the shape, not a strength test: none was done.

### 7a.7 The cart

Customers collect guards in a cart and pay once (decided 2026-12-22).

- **The cart lives on the device** (`apps/app/src/lib/cart.ts`): product, colors and
  how many. Names and prices always come from the current catalog. A guard or color
  that went off sale is flagged and blocks payment; nothing is swapped silently.
- **One scan for the whole cart**, the newest finished one unless the customer picks
  another. A cart can be filled before scanning and as a guest; paying needs both a
  scan and a saved account.
- **At most 6 guards or pairs per payment** (`MAX_CHECKOUT_ITEMS`).
- **Each one is its own order** (0030), so production, tracking, remakes and support
  work as before. The orders share a Checkout Session and payment intent;
  `orders.checkout_size` says how many there are.
- **What was charged is split** over the orders by price, tax and shipping included,
  so they always add up to the payment.
- **Refunds stay per order.** A refund on a shared payment always names an amount
  and the order. A partial refund made in the Stripe dashboard on a shared payment
  names no order, so the admin panel refuses further refunds there and points to the
  dashboard.
- **The app empties the cart only when the server says the order is paid**, never
  because the payment page opened or a return link was followed.

---

## 8. Data Model (sketch)

```
users          id, auth_id, email, created_at
profiles       user_id, name, shipping_address, preferred_leg_sizes
scans          id, user_id (null after account deletion), storage_user_id
               (immutable: whose storage prefix holds the files), leg (L/R),
               status, mesh_path, capture_meta, deleted_at, mesh_deleted_at
               (device model, iOS version, capture duration), created_at
measurements   id, scan_id, schema_version, values(jsonb: 25 vars),
               extraction_version, validated(bool), created_at
products       id, name, base_price, active (archived or not),
               availability (available | coming_soon | paused), display_order,
               sizing_modes (custom, preset_s/m/l; §7a.3),
               color_options (jsonb: parts and their colors; §7a.5, 0027),
               -- guard_designs (0029): one 3D preview document per product (§7a.6)
               cad_model(jsonb: provider, ref, variable_map, schema_version)
               -- one row per guard model tier (§7a.2); descriptor contract in §7a.2;
               -- 'available' requires cad_model (0022)
product_images id, product_id, storage_path (<product_id>/<uuid>.<ext>), alt_text,
               sort_order, is_main (one per product)
               -- public bucket product-images, no listing policy (0023)
orders         id, user_id (null after account deletion), product_id, scan_id_left, scan_id_right,
               status, stripe_payment_intent, stripe_checkout_session_id
               (both shared by orders bought together), checkout_size (0030; §7a.7),
               amount, address(json), paid_at, refunded_at, created_at,
               remake_of, remake_reason (0024: zero-cost remake, created paid,
               never Stripe), colors (jsonb snapshot of the picks, 0027),
               placement (jsonb size and place on the legs, 0032; §7a.6), stripe_refunded_cents (0025: Stripe's cumulative
               refunded total, a high-water mark)
order_refunds  id, order_id, seq, kind (full|partial), amount_cents, stripe_refund_id,
               stripe_status, actor, created_at
               -- admin refund ledger, append-only, service role only (0025);
               -- refunded so far = greatest(ledger sum, stripe_refunded_cents)
order_notes    id, order_id, body (<= 2000), author, request_id, created_at
               -- internal, append-only, service role only (0026)
stripe_events  id (Stripe event id), type, received_at
               -- recorded inside the same transaction as each webhook effect
pipeline_jobs  id, order_id, step, status, attempts, error, started_at,
               finished_at, artifacts(jsonb: stl_path, onshape_refs)
```

Notes:

- Measurements stored as versioned JSONB against the frozen schema - when the
  extraction algorithm changes, `extraction_version` lets you re-run and compare.
- A guard is per-leg: orders reference up to two scans.
- Estimator tables exist but ship unwired (2026-11-11, migrations 0018,
  0019, 0021; 0020 reserved for scan_context; contracts in
  docs/ESTIMATOR-V1.md): `measurement_quality` (one per measurement,
  forms.measurement-quality v1, server and admin only), `leg_models`
  (forms.leg-model v1, owner SELECT via scans, in export_my_data),
  `measurements.superseded_at` with the `accepted_measurement(scan_id)` read
  rule (newest validated, not superseded), `request_scan_refusion` (owner
  RPC; refused for manual rows, paid orders, erased captures), and a per-leg
  order snapshot (`orders.snapshot_left`, `snapshot_right`, `snapshot_at`,
  forms.order-leg-snapshot v1) taken once at the paid transition inside a
  guarded block, so it never blocks a payment. No app or worker code uses
  them until Phase 1b.
- A scan's files are always under `<storage_user_id>/` in storage. Ownership
  (`user_id`) can change (guest merge) or vanish (account deletion) without the
  files moving, so every worker derives storage paths from `storage_user_id`.
- **Row Level Security on every table**; users see only their own rows. Admin
  access via a service role used exclusively server-side (worker, admin panel
  API routes) - the service key never ships in any client.

---

## 9. Security & Privacy

A 3D scan of a body part is sensitive personal data (biometric-adjacent under
GDPR; special-category risk if minors use the app - likely, given youth soccer).
Design accordingly from day one; retrofitting privacy is far harder than
retrofitting features.

1. **Transport & storage:** TLS everywhere; Supabase Storage private buckets;
   all mesh/STL access via short-lived signed URLs; encryption at rest (managed).
   Exception: catalog photos live in the public bucket product-images (they
   are not personal data). Uploads are admin-only and validated server-side,
   and the bucket has no listing policy (0023).
2. **Least privilege:** clients get scoped, RLS-constrained tokens only. Worker
   uses the service role from server-side env/secrets manager. No secrets in the
   mobile bundle - anything in the app binary is public. Admin access is an
   email allowlist (confirmed email only) plus TOTP MFA (AAL2); it never reads
   user-writable data such as `profiles`.
3. **Data minimization & retention:** raw meshes exist to serve orders and debug
   the pipeline. Policy: auto-delete raw meshes N days after order delivery
   (keep only the 25 measurements, which are far less sensitive), with explicit
   opt-in to retain the scan for easy reordering. In-app "delete my scans" and
   full account deletion (App Store requires account deletion anyway). Scan
   deletion is a soft delete by the owner (RPC, refused for scans on a live
   order) followed by a service-role purge of storage and rows, armed
   explicitly (supabase/migrations/0011, forms_pipeline.jobs.scan_deletion).
   A live order is anything but cancelled-and-never-paid (migration 0015):
   an abandoned checkout must not pin a body scan forever, so its dead order
   is deleted with the scan, after a 24-hour hold so a late charge on a
   still-open Stripe session lands on a refundable row. `paid_at` is stamped
   on every transition to paid. Retention (30 days) covers every scan with
   files: measured, failed, never enqueued, and photo bundles whose
   reconstruction failed; the clock starts at the last finished job, or at
   creation.
   Account deletion (migration 0012, forms_pipeline.jobs.account_deletion,
   armed by `--arm`): refused while an order is paid, in production or
   shipped; cancels unpaid orders, purges unordered scans, erases the mesh
   files of ordered scans, then deletes the auth user. Order rows and the
   measurements of ordered scans are kept with `user_id` null as order
   records. **How long order records (including the shipping address) are
   kept is a legal decision for Liam, not yet made.** Abandoned guests
   (anonymous, no orders, no session refresh for 90 days) go through the same
   path. Users can export their data in-app (`export_my_data`).
4. **Minors:** likely under-16 users → parental-consent flow and a COPPA/GDPR-K
   review before launch. Flag for legal review; do not silently ignore.
   Every time the scan screen opens it asks whose legs they are: my own, my child's (as the
   parent or guardian), or an adult's who said yes. The answer, its time and the
   version of the wording go into `capture_meta.consent` with the scan
   (`apps/app/src/lib/scanConsent.ts`). It is a record, not a verified parental
   consent; whether that is enough is part of the legal review.
5. **Payments:** Stripe hosted Checkout only; PCI SAQ-A scope. Store the
   Stripe session/payment-intent ids, never card data. Checkout runs with the
   service role, so it repeats every refusal RLS would make: guests, a
   pending account deletion, scans not the caller's, not ready or not
   validated, inactive products, and more than 5 open checkouts a day.
6. **Pipeline hardening:** the worker parses user-supplied OBJ files - treat as
   untrusted input (size caps, vertex-count caps, parse in a sandboxed
   container, timeouts). Malformed mesh must fail a job, never the worker.
7. **Webhooks:** verify Stripe (and later print-partner) signatures; process
   idempotently. Implemented for Stripe (apps/web/src/app/api/stripe/webhook,
   migration 0013): each event is one RPC that records the event id and
   applies its effect in one transaction. A payment that lands on an order
   cancelled meanwhile is recorded on that order and flagged for refund.
8. **Operational:** Sentry PII scrubbing on; audit log on admin actions;
   dependency scanning (Dependabot) in CI; secrets in platform secret stores,
   never in the repo.

---

## 10. Scalability Posture

Scale problems arrive in this order, and the design meets each with the cheapest
adequate answer:

| Bottleneck                                         | When                           | Answer already in the design                                  |
| -------------------------------------------------- | ------------------------------ | ------------------------------------------------------------- |
| Pipeline throughput (Onshape)                      | ~100s of orders/week           | Queue + measured latency now; code-CAD port later (§7)        |
| Reconstruction compute (Android/older-iPhone path) | When server-side capture ships | Stateless workers; add Mac minis or cloud API horizontally    |
| Storage cost (meshes are 10-100 MB)                | ~1k scans                      | Retention policy (§9.3) + storage lifecycle rules             |
| Postgres                                           | Very late                      | Supabase scales vertically a long way; RLS design is portable |
| Web/API traffic                                    | Late                           | Vercel + Supabase are elastic; nothing stateful in app tier   |

Everything stateful lives in Postgres + object storage; every compute tier
(Next.js, Edge Functions, Python worker) is stateless and horizontally
scalable. That single property is what keeps this architecture from needing a
rewrite.

---

## 10a. Cost Posture (startup budget)

The stack was chosen so that pre-revenue burn is close to zero. Estimated
monthly costs:

| Item                    | Pre-launch               | Early revenue (~100 orders/mo)                       |
| ----------------------- | ------------------------ | ---------------------------------------------------- |
| Supabase                | $0 (free tier)           | $25 (Pro - needed for backups/retention)             |
| Vercel (web)            | $0 (Hobby)               | $0-20                                                |
| Worker (Fly.io/Railway) | ~$5                      | ~$10-20                                              |
| EAS Build               | $0 (free-tier builds)    | $19 (production plan, optional if builds infrequent) |
| Sentry + PostHog        | $0 (free tiers)          | $0                                                   |
| Stripe                  | $0                       | % of revenue only (no fixed fee)                     |
| Apple Developer         | $99/yr (unavoidable)     | $99/yr                                               |
| Onshape                 | ⚠ see below              | ⚠                                                    |
| Mac mini (used M1)      | ~$300 **one-time**       | -                                                    |
| **Total fixed**         | **≈ $15/mo + one-times** | **≈ $75/mo**                                         |

Cost rules:

- **Onshape is the one licensing trap:** the free plan makes all documents
  _public_. A customer-measurement-driven CAD model must be private → Standard
  plan (~$1,500/yr) on a company account, or confirm the collaborator's existing
  paid seat can host it. This is the largest fixed cost in the stack and one
  more reason the code-CAD exit (§7) matters - CadQuery/build123d is free.
- **Buy, don't rent, the Mac:** used M1 mini beats MacStadium rental within
  ~3 months and doubles as the reconstruction worker later.
- **No fixed-cost infrastructure before it's earned:** no Redis, no dedicated
  queue service, no k8s - the Postgres-backed queue and free tiers carry the
  product to real order volume. Every paid upgrade in the table is triggered by
  revenue-linked volume, so costs scale _behind_ income, not ahead of it.
- **Storage is the sneaky variable cost** (meshes are 10-100 MB each): the
  retention policy in §9.3 is a cost control as much as a privacy control.
  Compress meshes (Draco/zip) before upload.

---

## 11. Roadmap

Dated, week-by-week execution plan for these phases: **`docs/ROADMAP.md`**.

**Phase 0 - prove the pipeline (current):**
real scan via EAS dev build on a LiDAR iPhone (or borrowed Mac for the interim) →
extraction on real mesh → 25-variable JSON Schema frozen with collaborator
(DONE 2026-07-02, schema 1.0.0) → Onshape API round-trip → hold a printed
guard generated with zero manual CAD. _Everything else waits on this._

**Phase 1 - walking skeleton:** monorepo, Supabase (auth, DB, storage, RLS),
worker + queue with the state machine, capture native module in the app, admin
page showing job states. One user can go scan → STL in production infrastructure.

**Phase 2 - sellable:** Stripe, orders flow, shipping capture, fulfillment
(manual admin path), Sentry + PostHog, measurement validation gates, golden-file
CI suite.

**Phase 3 - launch:** onboarding + scan-guidance UX (biggest quality lever),
privacy policy + data deletion + minors review, App Store assets, web build of
the product app (`app.zells.com`), re-order from stored measurements.

**Phase 4 - expand:** product-line growth per §7a (Pro and Junior Max models,
S/M/L presets), Android (server-side reconstruction), print-partner API,
code-CAD port when volume justifies it.

---

## 12. Top Risks & Open Questions

1. **Scan accuracy on real legs** (skin texture is low-feature; photogrammetry
   hates that). Mitigations: capture UX guidance; the parked **fiducial-marker
   sleeve** idea is genuinely strong - it doubles as a product accessory and a
   capture-consistency fix. Validate accuracy vs. tape-measure ground truth on
   ~10 real legs before trusting the pipeline.
2. **Onshape contract semantics** - names and slice positions confirmed
   2026-07-02 (schema 1.0.0); remaining open questions before the round-trip:
   (a) the geometric meaning of each of the six dimensions inside the model's
   sketches (the extraction encodes one documented interpretation), and
   (b) the model's current variable values are placeholders far below
   human-plausible leg dimensions (for example S1_ISW 15mm against a schema
   floor of 30mm), so verify the model regenerates cleanly across the
   schema's full plausible ranges, not just near the placeholder values.

   **(a) answered 2026-11-10 by reading the model through the API**
   (docs/SCAN-V3-PLAN.md section 6a has the evidence). Each slice sketch is
   one open interpolated spline through four points, in the slice plane,
   measured from a fixed reference at (0,0) on the shin crest (the front of
   the shin): inner calf (-ICW, -ICD), inner shin (-ISW, -ISD), the crest
   (0, 0), outer (+OW, -OD). Widths are how far round the guard's inner
   curve reaches on each side of the crest; depths are how far back the leg
   surface falls away at those points. They are **not** full section widths
   and depths. The current extraction (full extents, centroid split) and the
   schema ranges (30-220 mm for every slice value) both encode the wrong
   meaning: correct depth values are a few mm to about 15 mm. The model
   regenerated cleanly on a private workbench copy for child, adult and
   large-adult legs under the verified meaning.

   **Resolution (schema 1.1.0, 2026-11-10):** the stored 25 values stay LEG
   measurements (what extraction, manual entry, the fit preview and the
   measurement table all already use); schema 1.1.0 only makes their
   descriptions exact. The model's same-named variables are produced in one
   place, `services/pipeline/src/forms_pipeline/cad/profile.py`, selected by
   the descriptor's `profile` (section 7a.2), in mm before the provider's
   single mm-to-meter conversion. The wrap fractions are provisional until a
   print made through the automated path is checked on a real leg; until
   then the automated scan-to-CAD path is not enabled for real orders.
   **Limits (schema 1.2.0, 2026-12-23):** ISW and ICW may be 15 mm. They are half
   widths (ISW + ICW = OW), so their old 30 mm minimum refused every ankle under
   60 mm wide: one of eight good scans of an adult, and most children. OW and OD
   keep 30 mm, and the guard uses only those two.
   The leg estimator (docs/ESTIMATOR-V1.md, 2026-11-11) projects to the same
   1.1.0 leg meaning; its leg model's crest is model-derived (the section's
   anterior extreme in v1), and profile.py stays the only crest-relative
   converter.

   **Anatomical frame for OW/OD (extraction 0.3.0, 2026-12-08).** profile.py v1
   puts the crest at the anterior extreme of an ellipse built from OW and OD, so
   OD must run front to back and OW across. PCA's two minor axes do not
   guarantee that: on a near-round section they are ill-conditioned and can turn
   up to 90 degrees, swapping OW and OD. The LiDAR depth and silhouette
   reconstructions therefore report `anterior_world` (unit world direction from
   the leg axis toward the front of the shin, perpendicular to the axis) in the
   job artifacts, and the measure step passes it to
   `extract_measurements(anterior=...)`, which keeps PCA's long axis but sets
   depth along the projected hint and width across it (+X is the subject's
   right). No hint, or an unusable one, keeps the PCA frame exactly; the
   photogrammetry path has no hint yet.

   **Legs that move (`reconstruct/shin.py`, 2026-12-22).** The first real LiDAR
   scans, one person scanning their own extended leg, were all refused by the depth
   path: the leg lay 35 to 50 degrees from vertical and moved up to 80 mm. When it
   refuses, shin tracking now runs before the silhouette fallback. It follows the
   shin from frame to frame, takes the axis from the shin's front edge and places
   the knee at the kneecap's step forward, or where the front falls away over a knee
   bent to a right angle (the depth path uses the dip below the kneecap, up
   to 35 mm lower, so `Leg_Length` is not the same quantity on both paths; to be
   settled with the CAD owner). Two separate scans of the same leg agree over the
   front 120 degrees of the shin to 0.7 mm median, 1.9 mm at the 90th percentile.
   Known weak: the ankle, where the foot moves against the shin, and the unseen back.

   **How far round (`reconstruct/caliper.py`, 2026-12-22).** Joining views that do not
   quite line up can only widen a leg. The size of each section now comes from the
   leg's two edges in the single views, which a slipped view does not change (Cauchy:
   the mean support distance times 2 pi); shape and front line still come from the
   points. Ten scans of one person against an approximate tape: calf from 4% under to
   12% over, now 8% under to 7% over; ankle from up to 40% over to within 13%. Without
   enough edges the joined size stays. Averaging the two legs of a pair did not come
   closer to the tape, so each leg keeps its own measurements.

   **How long (shin 5, 2026-12-23).** The step onto the kneecap is 3 to 5 mm high, so
   the knee moved 60 mm between scans of one person. With the foot flat and the knee
   bent it now comes from where the front falls away over the top of the knee, as a
   share of its height above the floor. Eight scans of a 343 mm leg: 335 to 352 mm,
   before 340 to 388. The share was set on those same scans, so other people's legs
   still have to confirm it. A stretched-out leg keeps the old way (311 and 329 mm).

   **A leg that looks like the leg (`reconstruct/legform.py`, 2026-12-22).** The
   sections follow the points wherever the phone saw the leg and fade to a typical
   leg over the unseen back, as one smooth surface; closing each section alone left
   lumps. With the foot flat the ankle is set from the floor, because a bare ankle
   seen from the front hardly narrows. Extraction (0.4.0) measures along the tracked
   axis instead of PCA's, which had added 7 to 47 mm of length. The measure step
   also saves the surface as a `leg_models` row (`shape/scanned.py`) for the 3D view:
   a picture only, the guard is still made from the measurements. It replaces the
   estimator as the writer of that table until the estimator ships.

   **Two legs that look like one person's (`shape/pair.py`, 2026-12-22).** Scans of
   one person's legs differed by up to 27% in girth and 30 mm in length where the tape
   said 6% and 0. Once both legs are in, the measure step matches them: one shared
   shape led by the narrower scan (views that do not line up can only widen a leg),
   plus at most 2% of radius and 4 mm of length of each leg's own, and each leg's own
   shin line. Typical calf muscles are drawn on the unseen back. The result is a
   second `leg_models` row per scan (`<extraction>+pair-<version>`), the newest, so
   the app shows it; the scan's own row stays. View only: measurements are not matched.
   On the phone the scan ends at the bare legs, in clay grey with a drawn cleat over the
   made-up foot (`apps/app/src/lib/cleat.ts`, a CC BY 4.0 model credited on the Profile
   screen); guards are tried on and picked in the shop.
   Nothing stands in for the legs while they are measured, and the pair appears together.

   **Where the front comes from (depth 2, silhouette 5, 2026-12-08;
   `reconstruct/anterior.py`).** The mean camera direction alone followed the
   user: an arc centred 25 to 55 degrees off the front turned the frame as far
   and traded OW and OD by 6 to 9 mm with no retake (docs/SCAN-BENCH.md). The
   front is now anchored on the foot, which points forward whatever the user
   did: on the depth path the toe direction of the points below the ankle, on
   the silhouette path the direction from the ankle section's center to the
   foot sections' centers. The foot is turned out by the thigh-foot angle
   (about 10 degrees, -5 to 30 in children) and the scan does not say which leg
   it is, so the foot bounds the front to a cone of 15 degrees either side and
   the camera mean picks within it; a camera outside the cone is pulled to its
   edge, never followed further. Worst case: the toe-out plus 15 degrees plus the
   foot cue's lean toward the cameras (0 to 6 degrees at full resolution), when
   the arc is lopsided toward the side the foot turns. Without a foot in view
   (cut away, out of frame) the camera mean is used unchecked. Artifacts
   `anterior_source` (`camera_in_foot_cone`, `foot_cone_edge`, `foot`, `camera`,
   `none`) and `anterior_camera_disagreement_deg` record which. Not used yet:
   the kneecap's forward protrusion, the crest's ridge and the posterior calf,
   and the bent knee's thigh (always behind); they are the next cues if real
   captures show toe-out or lopsided sweeps beyond this bound. The depth path's
   front-edge knee profile still uses the camera mean as its front sector.

3. **Device floor** - LiDAR-only capture may exclude a large share of the target
   market; server-side reconstruction path (§5) is the hedge. Decide early.
4. **Protective-equipment compliance** - soccer shin guards are safety gear
   (NOCSAE ND090 in US school/college play, CE EN 13061 in the EU). A custom
   guard that isn't certified may be unusable in sanctioned matches. This is a
   business-model-level question; investigate before launch, not after.
5. **Print material/process choice** (impact resistance vs. printability) -
   affects the parametric model's wall thickness assumptions; needs testing with
   the fulfillment partner.
6. **Minors & consent** (§9.4) - legal review required pre-launch.
7. **Standard-size presets (adopted into the product-line plan, §7a.3)** -
   since every model is fully parameterized, S/M/L stock sizes are nearly
   free: pick a preset `Leg_Length` per size (fixed lengths or percentage
   steps around a base) and scale the 24 slice dimensions from anthropometric
   averages or from accumulated real-scan data. Gives a no-scan fallback
   product, a toddler path, a print partner calibration article, and a way to
   sell before the scan UX is perfect. Build after the scan-to-print path
   works; sequencing in `docs/ROADMAP.md`.
8. **Coverage floor for the Pro tier** - how small can a guard legally and
   ethically be? IFAB Law 4 only says "reasonable protection"; NOCSAE/EN
   13061 define coverage zones. The Pro model must not undercut a
   certifiable minimum without an explicit, informed decision. Resolve
   during the §12.4 compliance investigation, before the Pro model ships.
