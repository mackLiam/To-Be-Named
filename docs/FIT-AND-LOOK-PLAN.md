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
- So scans err wide, never clearly narrow. Next: find what the three wide sessions share
  (socks, stance, distance), and scan bare legs twice in a row to see if they agree.

## 5. The guard on screen is the guard they get

- Status: to do (asked by Liam 2026-12-23).
- While placing it, the customer must see their real guard, following the contour of
  their own leg at the size and place they chose.
- Today the two differ. The screen bends a stored design round the whole scanned contour.
  The made guard comes from the CAD model, which only gets the width and depth of the leg
  at four heights and has a fixed length and place.
- First step: work out the shape the CAD model would make for a saved leg, draw it over
  the preview, and measure how far apart they are in mm.
- Then close the gap: give the CAD model more of the contour plus the size and place
  (Zane), and draw the preview from those same numbers.
- Done when: for every saved leg, preview and exported guard agree within a tolerance
  agreed with Zane.

## Later, not started

- The made guard follows the customer's size and place. Needs the CAD model to take
  them (Zane) and an order field; must close before real orders (DESIGN.md 7a.6).
- The customer picks how thick the foam backing is. Needs the thicknesses on offer, and
  the fit must leave that much room (`cad/profile.py`).
- Real product photos in the shop once guards have been made and photographed.
- Maybe a strap.
