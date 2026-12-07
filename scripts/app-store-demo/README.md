# Seabright Roofing & Exteriors

A fictional South Florida roofing company for capturing Pitch CRM App Store screenshots. The seed uses Pitch's existing screens and tables.

| Demo data | Volume |
| --- | ---: |
| Completed jobs over the preceding 12 months | 352 |
| Completed contract value | $20,000,000 |
| Active jobs | 36 |
| Open leads | 72 |
| Estimates | 436 |
| Purchase orders with product line items | 100 |
| Invoices and recorded payments | 368 each |
| Branches and crews | 2 branches, 3 crews |
| Synthetic jobsite photos | 6 across 2 featured jobs |

## Load the company

Use a staging or disposable database with Pitch migrations applied. Sign into that environment once with the intended demo account so it has a Pitch profile. Use a demo account scoped to this environment so its company selector contains only demo workspaces.

Serve the six files in `photos/` over HTTPS. The photo URL must end at the folder containing the JPGs. An immutable commit URL on the public repository works, as does a staging asset host. The script grants the supplied profile access to the demo company and prints the company UUID and photo screen paths.

With `PITCH_STAGING_DATABASE_URL`, `PITCH_DEMO_USER_ID` and `PITCH_DEMO_PHOTO_BASE` set in the shell, run:

```sh
psql "$PITCH_STAGING_DATABASE_URL" \
  -v demo_user_id="$PITCH_DEMO_USER_ID" \
  -v photo_base="$PITCH_DEMO_PHOTO_BASE" \
  -f scripts/app-store-demo/seed.sql
```

Records have stable IDs, so rerunning the seed preserves existing demo edits. Use a fresh staging copy for a clean set of relative dates. Keep external connectors disconnected during screenshot capture. Contact emails use the reserved `.example` domain, and invoices and orders are sample records.

## Capture sequence

1. Switch to **Seabright Roofing & Exteriors** and select all locations for the dashboard.
2. Open the lead pipeline, then Production, to show active leads and jobs moving through the workflow.
3. Open **Palmetto Grove Residence** for a residential standing-seam reroof and its three photo views. Open **Harbor Point Commerce Center** for a commercial TPO reroof and photos of installation progress.
4. Open the material orders for the two featured jobs. Their purchase orders are **SB-PO-1353** and **SB-PO-1354**.
5. Capture the work order schedule and a job financial view to show crews, an estimate, budget line items, an invoice, and the deposit balance.

Capture in the iOS app or simulator after signing into the seeded environment. Check each frame for stale dates, real account details, and loading placeholders.
