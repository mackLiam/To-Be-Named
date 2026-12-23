# Fit and look: working list

Started 2026-12-23. What Liam asked for after trying the resize mode, worked top to
bottom. Update the status here in the same change as the work. Architecture stays in
DESIGN.md, the scan itself in SCAN-V3-PLAN.md.

Rules: tested on the computer only, never pushed to Liam's phone until Liam says so. Real scans
and pictures of them stay in the ignored `recordings/` folder. The drawing never changes
a measurement.

## 1. The legs lean back in the side view

- Status: done 2026-12-23 (`standing` in `apps/app/src/lib/guardGeometry.ts`).
- Cause: the pipeline lines legs up along the front of the shin, so the front is drawn
  upright and the ankle ends up about 3 cm ahead of the knee.
- Fix: stand each leg up in the app before drawing. Heights and cross-sections stay the same.
- Done when: all saved legs look like a standing person from the side, with a test.

## 2. Resizing and moving breaks in places

- Status: done 2026-12-23. The sides of the CAD guards crumpled and sank up to 0.7 mm
  into the skin, because long flat triangles in the CAD mesh bend badly round a leg. The app
  now cuts them up first (`bendable`). Then 8 designs on 11 legs at 60 places and sizes
  each never came closer than 0.7 mm to the skin, and 107 random drags and
  pinches in the browser gave no error. Pinching on a real phone is still to be tried.
- Fix: put every guard at every size, height and turn on real and sample legs, measure
  sinking into the skin, folding and stretching, look at the worst, fix the causes.
- Done when: the sweep finds nothing visible, and a short version runs with the tests.

## 3. How the legs and guards look

- Status: knee done 2026-12-23 (a rounded kneecap instead of a band across the leg). The
  cleat and the fade looked fine on the six legs compared. Open to more comments.
- Compare front, side and back of all saved legs. First suspects: where the leg meets
  the cleat, the knee, the fade above it.

## 4. The scan

- Status: checked 2026-12-23, nothing changed yet; needs a controlled scan from Liam.
- Ten scans are 337 to 347 mm long against a tape length of 343 mm.
- The two legs of a pair agree within 4 mm at the calf (they are matched to each other on
  purpose), but pairs from different sessions run from 343 to 371 mm.
- One scan is steady: most odd and even photos agree within 4 mm, usually with 2 to 4 mm of
  resampling noise (worst scan 10 mm). So more photos would not fix the drift.
- The rim allowance in `caliper.py` is not the cause: changing it does not bring near and
  far photos closer.
- Calves measured again 2026-12-23: 346 mm left, 343 mm right, so the legs really are
  alike and the first right number (371) was off. Against these the newest pair reads 2
  percent over, the closest pair 0 to 1 percent, and the other three pairs 5 to 8 percent over.
- A later pair the same day (11:27) reads 4 to 5 percent over, 336 and 337 mm long.
- So scans err wide, never clearly narrow. Next: find what the three wide sessions share
  (socks, stance, distance), and scan bare legs twice in a row to see if they agree.

## 5. The guard on screen is the guard they get

- Status: in progress. The screen side is done 2026-12-23; the order and CAD side is not.
- **Done, the screen:** the preview is built the way the CAD model builds a guard: at four
  heights a curve through four points of the customer's real contour, one surface through
  the four curves, a straight front (`insideOf` in `apps/app/src/lib/guardGeometry.ts`). It
  is stiff and rests on the leg, so it shows the gaps a made guard has. On 12 scans the
  middle gap is about 4 mm at full size and 1 mm at the smallest.
- **Found:** the pipeline's template copy can already make any size and place, with no
  change to the model. Its slices sit at 0.2 to 0.8 of `Leg_Length`, and a guard does not
  care where on a leg it is. For a guard from height `b` to `t` in mm, send
  `Leg_Length = (t - b) / 0.6` and take the four slices at `b`, `t` and the two between.
  Not true of the original document as it is now (SCAN-V3-PLAN.md 6a.5).
- Real contour points instead of the ellipse of `crest_spline_v1` helped little on these
  legs (0.9 against 1.0 mm typical, seated freely). Worth having so both sides share one
  recipe. All of this is simulated; Onshape's own curves are still to be compared.
- **Left:**
  1. Decide how far round guards reach. On screen 45 mm inside and 55 mm outside at the
     middle; `DEFAULT_WRAP` makes 31 and 36. The MVP document reaches 25 to 40 and 30 to 50.
  2. Build one synthetic leg's guard in the Onshape workbench copy and compare it with the
     preview in mm. Real scans are never sent there.
  3. A second CAD profile with the same recipe in Python, tested against the same example
     legs as the app.
  4. Carry the size and place on the order (migration, server-side limits) into the CAD job.
- Done when: preview and exported guard agree within a tolerance agreed with Zane.

## Later, not started

- The customer picks how thick the foam backing is. Needs the thicknesses on offer, and
  the fit must leave that much room (`cad/profile.py`).
- Real product photos in the shop once guards have been made and photographed.
- Maybe a strap.
