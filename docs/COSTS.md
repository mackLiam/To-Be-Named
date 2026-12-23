# Costs, pricing and the CAD tool question

Written 2026-12-22 from a conversation between Liam and Claude. All USD. Nothing
here is decided yet. Per-pair costs and the printer price are guesses until Liam
fills in real numbers (see "Still to fill in").

## Short version

- Sell at about $80 a pair.
- Testing costs about $150 a year. Selling costs about $450 a year without
  Onshape, or about $2,400 a year with it and paid hosting.
- Do not buy Onshape yet. Zane tries FreeCAD first.
- Before spending more than Apple's $99, find about 10 people outside the family
  who say they would pay $80.

## Fixed costs per year

| Item | Full price | Cheaper option | Catch |
|---|---|---|---|
| Onshape Standard | $1,500 | $0 | Needs the model moved to another tool (below) |
| Supabase | $300 | $0 while testing | Free tier has no backups; pay once there are real customers |
| Website hosting | ~$240 | $0 on a free host that allows business use | Not checked that our site runs on one |
| Pipeline worker | ~$180 | $0 on Liam's Mac | Orders wait while it is asleep or offline |
| Apple Developer Program | $99 | none | Required for TestFlight |
| Domain and email | ~$50 | none | |
| **Total** | **~$2,400** | **~$450 selling, ~$150 testing** | |

## Cost per pair (guesses)

About $16: material $4, failed prints and wear $2, straps and packaging $2,
shipping $8. Power is about 20 cents. Handing pairs over in person drops it to
about $8.

## Price and break-even

"Left per pair" is after the $16 and card fees (2.9% + $0.30).

| Price | Left per pair | Break even at $2,400/yr | Break even at $450/yr | Monthly profit at 20 pairs, $2,400/yr costs |
|---|---|---|---|---|
| $60 | ~$42 | 5 pairs a month | 11 pairs a year | ~$640 |
| **$80** | ~$61 | 4 pairs a month | 8 pairs a year | ~$1,030 |
| $100 | ~$81 | 3 pairs a month | 6 pairs a year | ~$1,420 |

Not included: Liam's and Zane's time, tax, the printer, and liability insurance.
Get an insurance quote: this is protective gear and kids will wear it. An $800
printer takes about 13 pairs at $80 to pay off.

Other prices seen: regular guards about $9 to $35 (Dick's Sporting Goods),
handmade custom-graphic guards $40 (Next Level), a 3D-printed brand at 139 euros
in 2016 (Zweikampf). No current scan-to-fit competitor price was found.

## Capacity

- Printer: about 3 pairs a day (Liam's estimate), about 75 a month.
- Onshape: Free and Standard allow 2,500 API calls per user per year,
  Professional ($2,500/yr) 5,000. Our code makes about 12 calls per guard file.
  If each leg is its own file, Standard covers about 100 pairs a year, or 8 a
  month. On Onshape, the API limit runs out long before the printer does.

## Onshape: what we know

- The free plan does not allow commercial use or private documents. Our code
  refuses to build a customer guard in a public document.
- TestFlight does not need paid Onshape while testers only scan and see previews.
  Onshape runs only after a purchase.
- The original model is in Zane's account. Which plan he has is unknown.
- `Leg_Length` in Zane's latest model means guard length, not leg length. Settle
  that before copying the model again (SCAN-V3-PLAN.md section 6a.5).
- The full automatic run from scan to print file is not recorded as done yet.

## Where the guard gets designed: three options

| Option | How Zane builds | How he sees it | Cost |
|---|---|---|---|
| **1. FreeCAD (try first)** | Visual CAD program | On screen as he works | Free, business use allowed |
| 2. Python (CadQuery or build123d) | Designs in Onshape, Claude turns it into code | A page with measurement sliders and a 3D guard (not built) | Free to run; designing in Onshape for a product we sell may still need a paid seat |
| 3. Stay on Onshape | Same as now | Same as now | $1,500/yr plus the API limit |

FreeCAD keeps Zane in control of the design. Its downsides: clunkier than
Onshape, the guard has to be rebuilt there (an export carries the shape, not the
adjustable measurements), and curved shapes can be fussy. That the pipeline can
drive a FreeCAD file is expected but untested.

Zane keeps designing in Onshape for now. Nothing gets moved until he settles on
one design, because he is still trying several.

## Next steps

- [ ] Ask Zane which Onshape plan he is on.
- [ ] Zane picks the one design to sell first.
- [ ] Zane spends an evening rebuilding the basic shell in FreeCAD.
- [ ] Claude tests that file with small, medium and large legs. If it holds up,
  option 1. If Zane hates FreeCAD, option 2.
- [ ] Print one guard from the new tool and check the fit before relying on it.
- [ ] Get a liability insurance quote.
- [ ] Ask about 10 people outside the family whether they would pay $80. Local
  teams are probably the easiest first orders.

## Still to fill in

- Printer model and price.
- Grams of material and print hours per pair.
- Real shipping, strap and packaging costs.

## Sources (checked 2026-12-22)

- Onshape plans: https://www.onshape.com/en/pricing
- Onshape API limits: https://onshape-public.github.io/docs/auth/limits
- Regular guards: https://www.dickssportinggoods.com/a/custom-fit-shin-guards.html
- Next Level: https://nextlvlproshop.com/products/elite-custom
- Zweikampf: https://3dprint.com/130326/3d-printed-shin-guards/
