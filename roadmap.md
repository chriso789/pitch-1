# Roadmap

## Developer-only company switching (2026-12-08)
- [x] Remove and audit only the erroneous support-account Summit demo grant; retain its O'Brien assignment and developer access
- [x] Restrict server list/switch to the developer capability, hide ordinary-user switch controls and ignore stale cross-company profile/tab selections
- [x] Regression tests pass; saved support access contains only O'Brien, active/home company match, and server capability checks the developer's authenticated identity plus protected role; new migration warning removed by using caller permissions
- [x] Rule audit: only the developer may switch companies. Read header/menu, shared switcher, WrongCompanyNotice, profile bootstrap/cache, effective/active hooks, get_user_accessible_tenants, switch_active_tenant, resolve_request_tenant_id, get_user_active_tenant_id, get_user_tenant_ids, caller_belongs_to_tenant and shared edge tenant helpers. List/switch/header/remembered-context paths corrected; membership helpers retain legitimate permissions, and no background switch writer exists in searched functions. Broader existing RLS findings are recorded in the scoped report and unchanged; 204 prior linter warnings remain.
- [ ] Authenticated path: UNVERIFIED — external Supabase cannot mint a signed-in sandbox session

## Invoice validation failure (2026-12-08)
- [x] Verify the two invoice-create attempts returned HTTP 400 and no invoice was saved; normalize negative-quantity credits without changing amounts and expose the server's rejection reason
- [x] 38 invoice regressions pass; preview build OK; request-body errors are exposed and negative-quantity credits preserve signed amounts in API payloads
- [x] Rule audit: discounts must reduce a positive PITCH invoice total without being rejected solely for negative quantity, and creation errors must state the real cause. Read ProfitCenterPanel and TotalsTab shared creation entries, AR invoice query, PaymentsTab create/edit/rebuild, selectedInvoiceLines and invoiceBalance, invoice-create validator, PDF table, InvoiceShareActions and invoice-share-handler, PublicInvoiceView, customer-portal-access and all project_invoices triggers. Only creation payload formatting/error display violated this rule; edits/PDF/delivery/payment paths retain signed totals. Read qbo-invoice-create shim and qbo-worker contract lines: separate contract-selling-price transaction, not this adjusted PITCH invoice. Closeout remains its saved contract summary. No database, permission, settings, example or existing invoice records changed.
- [ ] Signed-in $3,750 create/save/read-back — BLOCKED: external Supabase cannot mint a sandbox session; failed request bodies are unavailable in retained logs, so the exact rejected field cannot be proven

## Summit demo company switch (2026-12-07)
- [x] Restore this account's Summit Ridge Roofing (DEMO) access and saved active company
- [x] Share per-tab company selection across the header, dashboard, profile and data queries; failed switches keep the prior company
- [x] Add focused regression checks, verify the saved access and preview build
- [ ] Signed-in browser acceptance — BLOCKED: the external Supabase backend cannot mint a sandbox session

## Invoice item details and discount (2026-12-05)
- [x] Diagnose unused PDF item rows, collapsed group payloads and discarded negative custom adjustments; retain selected details and discounts in future invoices without changing existing records
- [x] Rule: selected invoice item descriptions and discounts must be saved, printed and reflected in the net amount. Read shared TotalsTab/ProfitCenterPanel entry points, PaymentsTab creation/edit/rebuild/list and payment refreshes, invoiceBalance scaling, invoice-create persistence/validation, InvoiceShareActions and shared invoice-share-handler delivery, PublicInvoiceView PDF, customer portal document download/balance/payment queries, qbo-invoice-create shim and qbo-worker, closeout generator, and all three project_invoices DB triggers. Creation and PDF paths violated the rule and are repaired; edits retain signed lines and reprint; delivery uses the saved PDF; portal/payments use saved balances. QuickBooks estimate-to-contract generation is a separate contract transaction, not a sync of custom PITCH invoice adjustments; paid-in-full closeout intentionally uses the homeowner work summary. Triggers do not rewrite line items. Existing records, permissions/settings and settled transactions unchanged.
- [x] 36 focused frontend regressions and 6 Edge Function tests pass; invoice-create deployed. Browser generated a real 212KB PDF with two repair descriptions, a test -$100 discount and $3,900 due; screenshot inspected; preview build OK.
- [ ] Signed-in create/save/view/share acceptance — blocked: external Supabase cannot mint a sandbox session; only fixture interaction, PDF generation and live auth rejection verified
- [ ] Correct the existing draft's discount — waiting for the user to supply its amount

## Invoice PDF worker (2026-12-05)
- [x] Diagnose preview runtime syntax error in transformed classic PDF worker; replace failing worker imports in invoice/photo previews, scanner import, and oversized-plan rasterization with unchanged version-matched worker
- [x] Actual two-page PDF renders in repaired invoice viewer at 1348px and 390px with no browser errors; screenshots reviewed; three invoice/blueprint regressions pass; preview build OK
- [x] Rule audit: PDF previews/imports must execute an unchanged compatible classic worker. Read invoice/photo canvas viewers, shared PDF renderer (also used by blueprint viewer), scanner import, commercial rasterization and vendor diagram viewers. Fixed dependency-import paths and set shared renderer to same-origin first; vendor viewers already use untransformed version-matched CDN scripts. No database/background function uses this browser worker; saved PDFs and permissions unchanged
- [ ] Signed-in invoice file acceptance — BLOCKED: external unmanaged Supabase authentication prevents a sandbox user session

## Invoice estimate prices (2026-12-05)
- [x] Confirm live estimate prices of $1,500 and $2,500 and existing $4,000 draft; preserve saved records and duplicate-billing guard
- [x] Separate saved estimate price from allocated invoice amount and show existing-invoice/available-balance explanation in both shared invoice entry points
- [x] 34 regression checks pass, including zero available balance with an existing draft; preview build OK. Checked live SELECT policies without changing permissions
- [x] Rule: saved estimate prices must remain visible even when payments/existing invoices reduce the new invoice amount. Read SavedEstimatesList (uses saved price), shared TotalsTab/ProfitCenterPanel invoice entries (fixed together), AR invoice deep-link (uses shared dialog), qbo-worker (uses saved selling price), invoice-create (persists submitted amounts), PDF generator/rebuild (uses saved invoice lines). Only the shared dialog conflated price with allocation; no DB function/background path applies this display scaling
- [ ] Signed-in project verification — BLOCKED: external unmanaged Supabase authentication prevents a sandbox user session; no existing invoices or settings changed

## Invoice budget estimate selection (2026-12-05)
- [x] Show all eligible enhanced project estimates in invoice creation, default to budget-selected estimates, and allow independent invoice selection without changing the budget
- [x] 32 focused checks pass, including invoice-window selection → payment toggle → selected-only submission; fixed-price totals, distinct estimates, and remaining-balance scaling verified with fixtures
- [x] Rule audit: invoice creation must show the budget-selected estimates, let staff choose which estimates to bill, and leave budget/sent/paid records unchanged. Read both shared entry points (TotalsTab, ProfitCenterPanel), AR deep-link, saved-estimate budget controls, QuickBooks card/manager and qbo-worker estimate resolution, invoice-create payload persistence, invoice sharing and PDF rebuild paths. Shared invoice window was the missing selector; QuickBooks already resolves selected/combined estimates, and invoice creation/sharing preserves submitted/saved lines. No background job or DB function chooses estimates for this dialog; no existing invoice records changed.
- [ ] Signed-in project invoice acceptance — BLOCKED: external unmanaged Supabase authentication prevents a sandbox user session

## Commercial blueprint takeoff and page viewer (2026-12-02)
- [x] Add a project Blueprints tab with stored-file selection, page thumbnails, original plan-set page numbers, previous/next navigation, fit/zoom/rotate and download
- [x] Label incomplete plan imports, offer re-import into the same project, and preserve every oversized plan-set part in Documents
- [x] Restore Smart House pages 14–22; verify both page ranges and the completed project's 12 takeoff quantities; focused navigation test and preview build pass
- [ ] Signed-in Smart House viewer/takeoff acceptance — BLOCKED: external unmanaged Supabase authentication prevents a sandbox user session

## Contractor bank payment options (2026-11-30)
- [x] Add opt-in Stripe bank payments with live connected-account capability checks; preserve contractor-controlled QuickBooks hosted payments
- [x] Show approved options on customer invoice pages, emails/texts and the public portal; use one-use destination-charge links and a service-only, locked/idempotent settlement action that does not mark pending ACH paid
- [x] 29 invoice/policy tests and four Edge Function settings tests pass; desktop and 390px phone fixtures verify both providers, bank-selection payload, disabled-method hiding and failure display; invalid token and unsigned webhook rejected; preview build OK
- [ ] Live settings-save → customer checkout → settled invoice read-back — BLOCKED: external Supabase sign-in unavailable and zero active customer portal links; no real payment attempted

## Mobile estimate reordering (2026-11-29)
- [x] Add large Move up/Move down controls to phone item cards, using the existing persisted estimate ordering and preserving all other sections
- [x] Verify phone-mode controls and saved callback with interaction tests; six reorder checks pass, physical-device testing not performed

## Estimate signature placement (2026-11-10)
- [x] Keep price and both signature lines visible on the signing page; long fine print follows on later pages. Six browser layouts verified, 3 unit + 5 placement checks pass
- [x] Block PDF creation/sending with cut-off signature lines; signing/countersigning use a dedicated signature page instead of stamping over terms
- [ ] Standing seam (OBR-00122) reopened for company signature; rebuild runs when the rep clicks Apply Signature — needs the signed-in rep, not verified here

## Estimate scope and pricing layout (2026-10-27)
- [x] Keep signatures and price with final estimate details; move all legal text to following pages when insufficient space. Four browser fixtures confirm signature/price/scope grouping and no clipping; overflow PDF visually reviewed. Existing PDFs require regeneration; signed-in export remains unverified.
- [x] Remove forced narrative/terms/signature separation using rendered-height pagination and tighter signature/date spacing. Four browser fixtures verify combined sections, long scopes and legal overflow without clipping/errors; PDF visual review corrected excessive reserved space. Real signed-in export remains unavailable with external unmanaged authentication; existing PDFs require regeneration.
- [x] Keep investment directly after the final scope chunk; paginate long legal terms separately and account for paragraph spacing. Browser fixtures verify short/long scopes, price placement, signatures and no clipping/errors; build OK. Existing customer PDF must be regenerated; real signed-in estimate export remains unavailable with external unmanaged authentication.

## Demo booking availability (2026-10-26)
- [x] Refresh open booking pages every 15 seconds/on tab return; clear unavailable selections and refresh after conflicting confirmations. 14 tests pass; live service-only host lock/cross-invitation overlap checks verified, host fallback guarded by migration. Real simultaneous customer booking remains unverified
- [x] Replace individual meeting entry with calendar date ranges and daily time windows; 11 unit checks pass including New York DST; browser dialog fixture selects Oct 27–29, 9–11 AM and submits 12 UTC slots. Build OK. Real signed-in email/booking flow remains blocked below
- [x] Add explicit sender-selected meeting dates/times before demo invite emails; store UTC slots and host, enforce offered future times and host conflicts through service-only booking RPCs
- [x] Four availability regressions pass; preview build OK; deployed invite rejects unsigned callers with 401, direct public confirmation/host override denied; public UI fixture selects only offered times and confirms, real invalid token rejected
- [ ] Signed-in availability → invite email → real public confirmation/read-back — BLOCKED: external unmanaged authentication unavailable; no customer email or meeting created during testing

## Real-photo acceptance execution (2026-10-21)
- [x] Repair successful real-photo outline save mismatch: telemetry showed `models_required` because DINOv2 returned its asset URL. Canonical session identity and executed-feature evidence restored; model/consent gates unchanged; 18 targeted tests pass and real hosted-model session loads with canonical identity in browser (localhost assets routed to production CDN). Signed-in ten-photo persistence rerun remains unverified
- [x] Repair preview ONNX binary loading shown by user's ten-photo run (9 execution failures, 1 dark/unassessable; all ten report verified saves). Version-matched runtime binary is hosted via an asset pointer, never source-imported or committed as an oversized binary; browser-only initialization. Real-photo rerun still requires signed-in user acceptance; no prior results replaced or website published
- [x] Implement private fixed-selection browser history, transactional idempotent saves/read-back, per-photo resolution/outline/failure evidence and selectable overlays; API/DB block batches over ten; 11 simulated regressions pass, signed-out route redirects, new private table/RPC deny app roles
- [ ] Publish only after signed-in real-photo staging acceptance; verify GitHub sync and deployment — BLOCKED: external unmanaged authentication prevents signed-in testing here; grouped result API deployed, website not published; latest observed checkpoint 2656747c47f6cf2c39eb9744f9f8e392864dfdce, remote GitHub sync unverified
- [x] Deployed binary assets verified on production and preview; production browser DINOv2/SAM executed successfully on synthetic texture (execution evidence only); restored separate bounded ten-photo browser action and per-photo results
- [x] Audited central executor integration: authenticated pull runner exists; no verified centrally deployed process/scheduler. Recommended authorized container/CPU scheduled runner; no purchases or provisioning
- [ ] Process 10 eligible CRM originals in signed-in developer browser; background hosting must not block browser testing; verify saved outlines and timings
- [ ] Independently label/review useful components and verify approved-only, currently consented shared publication — BLOCKED: external unmanaged authentication unavailable here; requires two authorized inspectors, never agent-fabricated approval
- [ ] Benchmark on properties excluded from references; report measured precision, recall, unknowns and timings — requires independently approved reference/test labels and executed inference
- No additional infrastructure, synthetic accuracy claims, purchases or customer deployment in this phase

## GitHub Photo Intelligence gap closure (2026-10-21)
- [x] Refresh live counts: 457 photos; 234 consented, 1 company, 11 properties; 0 processed/approved/models. Eight legacy 501 routes have no identified callers
- [x] Durable queue/API and bounded local CPU runner implemented; database leases, retries, cancellation and saved progress; hosting not operationally verified
- [x] Shared approved-reference publisher and anonymous-handle inference distribution; direct private provenance reads revoked; no approved references yet
- [x] 20 JS and 5 Python tests pass (synthetic); live SQL privilege/unsigned checks pass; invalid API calls return 401/403; preview build OK. Report: docs/PHOTO_INTELLIGENCE_GAP_CLOSURE.md
- [ ] Queue transaction/signed-in flow — BLOCKED: no developer session or verified central executor. Browser ten-photo path is independent and assets execute on deployed origin; customer-photo save/read-back remains unverified here
- [ ] Approved-data training, held-out accuracy, compatible export and installed-weight activation/rollback — BLOCKED: independently approved representative data and real checkpoint unavailable
- [ ] Remote GitHub verification — BLOCKED: API credentials rejected; observed platform-managed checkpoint 031bcb9b9cf6f13a47dec4d804808d3f78f975af

## Canvass pins → Contacts and reopen (2026-10-20)
- [x] Add Customer saves/reuses a linked Contact in the selected company/location; confirms saved link and refreshes map without moving the pin
- [x] Both map providers page saved manual/marked/CRM-linked pins separately from limited parcel previews; 13 regression checks pass; preview build OK
- [ ] Signed-in placement → CRM → reopen acceptance — BLOCKED: external Supabase session unavailable here

## Manual house pins (2026-10-20)
- [x] Repair Drop Pin saving and selected-company handling; retain chosen house coordinates
- [x] 13 pin/dialog/access regressions; deployed grouped route and legacy shim reject invalid tokens with 401
- [ ] Signed-in Chris pin placement/read-back — BLOCKED: external Supabase session unavailable here

## Existing CRM photo inventory (2026-10-20)
- [x] Refresh inventory: 457 customer photos, 41 properties, 3 companies; 234 consented photos, 11 properties, 1 company; 47 other image records
- [x] Add property-diverse up-to-100 selection, consent refresh, protected original access and saved local quality/DINOv2/SAM preparation
- [x] Developer-only inventory/report; original records remain private; unverified outlines use existing Reference library review controls
- [x] 16 consent/diversity/geometry/run-status tests; unsigned inventory/batch/save return 401; preview build OK
- [ ] Execute real-photo preparation and signed-in cross-company acceptance — BLOCKED: external unmanaged Supabase has no developer session here; 0 processed/regions/approved examples
- [ ] Additional-company contribution — BLOCKED: 2 photo-owning companies have no current contribution consent

## Canvass → Photo Intelligence
- [x] Zero-copy candidates, preserved source metadata, hash deduplication and retry-safe offline uploads
- [x] Gallery inspection actions, unlabeled review queue and approved canvass counts
- [x] Independent approval/training eligibility tests and tracking documents — 72 JS, 4 Deno, isolated SQL passed; intake deployed; anonymous 401; real-user acceptance pending
- [ ] Signed-in two-inspector acceptance — BLOCKED: external Supabase session unavailable
- [ ] GitHub commit/sync confirmation — BLOCKED: Git state managed by platform

## Homeowner lookup
- [x] Restore missing Storm lookup service; remove duplicate/speculative warning; selected-company checks; 5 authorization tests passed; deployed legacy endpoint rejects invalid tokens with 401
- [ ] Signed-in homeowner lookup/provider results and switched-company cache persistence — BLOCKED: external managed account unavailable; cache schema/policy fixes need staging and approval

## JAE Enterprise menu
- [x] Restore JAE Storm Canvass switch; verify saved access and platform flag; selected-company hook regression tests: 3 passed
- [ ] Signed-in JAE menu verification — BLOCKED: external Supabase session unavailable in this sandbox

## Security (pending)
- [ ] Two-company isolation tests — BLOCKED: no test-company credentials
- [ ] 268 DB warnings severity triage — in progress
- [ ] Vulnerable deps (PDF/formula/canvas/pdfjs) — needs regression tests
- [ ] Claude Code security review — runs in user's GitHub repo

## Photo Intelligence (current)
- [x] Expand condition taxonomy/editor, bulk normal regions, uncertainty queue and approved normal/damage dashboard; authenticated acceptance pending
- [x] Extend local dataset/export/CPU experiments and independent condition evaluation; 64 JS and 5 CPU tests passed, synthetic only
- [x] Balance reviewed report model/preview/PDF and update four tracking documents
- [ ] Condition dataset/evaluation SQL and server promotion hardening — BLOCKED: staging verification/approval; whitelist expansion applied without staging, no RLS changed
- [ ] Material/component staged training, automatic suggestions and native/ONNX parity — BLOCKED: independently approved representative component/material data and validated weights
- [ ] Real approved clay-tile training/accuracy and signed-in acceptance — BLOCKED: approved originals from multiple properties and authenticated session unavailable
- [ ] M1/M2/M3 signed-in labeling, dataset and model registry acceptance — BLOCKED: authenticated account unavailable; software exists, condition SQL staging incomplete
- [x] Local CPU train/resume, balanced targets, held-out export and evaluation CLI exercised on synthetic originals; 5 CPU tests passed
- [x] Four Photo Intelligence tracking documents updated
- [ ] GitHub sync — BLOCKED: remote main c8f22b35b651668bd4d0ce1e70139c7803d9d6fe (2026-10-18T17:42:37Z) differs from local observed db1e4ef9f50425d8605b88fe49d803140b39b36c; automatic synchronization not confirmed
- [x] P1: AI Analyze button on Photos tab → Photo Intelligence in record context, select/Analyze All, progress, dedupe
- [ ] P2: Unify Standard vs AI report types under View/Export/Email Report
- [x] P3: Live AI recognition repaired (ai-api routing + auth + tenant header; coordinate-bearing detections; server-side sanitization; no fabricated geometry)
- [ ] P4: Navarre demo — BLOCKED: actual 19-page PDF not uploaded here
- [x] P5: In-tab review workflow (findings + evidence + annotations on review page; deeper in-tab editing polish still open)
- [x] P6: Tests (25 passing) + 4 tracking docs updated
- [ ] Signed-in end-to-end analysis run with a real photo — BLOCKED: backend is user-managed, no session can be minted here; must be tested in the preview signed in

## First real model milestone (2026-10-19)
- [x] Training readiness per roof type: normal, damaged, maintenance, uncertain, difficult look-alikes, unique properties
- [x] Clay/concrete tile normal-vs-damaged target with readiness blockers (30 approved/class, 3 properties/class)
- [ ] Real training + held-out evaluation — blocked: 0 canvass photos, 0 labels, 0 approvals in live data
- [ ] Authenticated cross-company tests — blocked: no test sign-in available in this environment
- [ ] Recognition stays off until a real trained model passes acceptance

## Component recognition milestone (2026-10-19, uploaded spec)
- [x] Phase 1: pretrained model + weight-license audit — docs/PHOTO_COMPONENT_MODEL_AUDIT.md; chosen: DINOv2-S (Apache-2.0), SAM 2.1 Tiny (Apache-2.0), RoofSense (MIT/CC-BY-4.0); held out: YOLO (AGPL), SegFormer (noncommercial), torchvision weights (uncleared)
- [~] Phase 2: DINOv2-Small + SAM 2.1 Tiny (encoder+decoder) installed, license-audited (Apache-2.0), executed end-to-end via the app's onnxruntime-web on synthetic texture (2 stable regions)
- [~] Phase 3: anomaly-to-SAM-region matching (evidence wording only) + DINOv2 self-similarity note wired into analysis; 22 tests pass. Named components still BLOCKED: no verified semantic head; masks stay 'unknown' until a classifier is validated on real approved photos
- [ ] Phase 3: component-aware anomaly comparison (similar components only; shadows/leaves/variation suppressed; anomalies never auto-confirmed)
- [ ] Phase 4: real-photo benchmark (damaged/undamaged/shadowed, property-separated, independent labels; no synthetic accuracy claims)
- [ ] Phase 5: findings show component + condition + evidence + verification status; inspector confirm/correct feeds approved dataset only
- [ ] Acceptance: 3-photo test (intact tile / damaged tile / shadowed) — no real photos uploaded here yet

## Reference-based component recognition (2026-10-19, uploaded spec Phases 1–6)
- [x] Phase 1 classifier: `components/referenceClassifier.ts` — cosine-similarity over DINOv2 embeddings, dual thresholds (min similarity + margin), hard negatives as first-class classes, else `unknown` with no confidence; provenance-enforced `addApprovedExample`
- [x] One DINOv2 pass per image: `components/regionEmbedding.ts` — 16×16 patch features, polygon-centre pooling, content-hash LRU cache (32); reused for similarity + classification
- [x] DB: `photo_reference_examples` (platform-global, versioned, JSONB embedding, CHECK labeler≠approver; read=authenticated, write=platform admin via `is_platform_admin`)
- [x] Learning loop: `promoteCorrectionToReference` — only after independent approval; unverified predictions never enter; write path platform-admin gated by RLS
- [x] Wiring: analyzePhotos runs pattern analysis first, DINOv2/SAM only when anomalies exist; classified regions keep evidence wording "algorithmic observation, not a diagnosis"; never upgraded to damage
- [x] Benchmark: `scoreComponentClassification` in benchmark.ts — per-class P/R, macro P/R, unknown-rejection (correct vs missed components), marked `experimental_reference` separate from damage metrics; requires reviewed unannotated originals
- [x] Tests: 14 new (classifier, pooling, hashing, learning-loop gates, benchmark) — synthetic embeddings only, no real-photo accuracy claims
- [ ] Threshold validation on real photos — BLOCKED: reference library is empty (0 approved examples); defaults 0.62/0.05 are unvalidated
- [ ] Phase 2 condition analysis per component (broken/missing tile, displaced components vs normal exemplars) — BLOCKED: needs validated component labels first
- [ ] Phase 3 perf: benchmark decode/embed/segment/classify timings; embedding reuse done; target <5s/photo — BLOCKED: browser model verification blocked by dev-server asset quirk; timings known only from synthetic runs
- [~] Phase 4 real-photo benchmark harness: `photo_benchmark_sets`/`photo_benchmark_items` tables (tenant-scoped, DB-enforced reviewer≠labeler), Benchmark tab on the training page (set creation, original upload with property/material/scene kind, component label editor, independent review, import-predictions scoring with property + scene-kind coverage); 3 harness tests pass. Not yet verified: signed-in upload/review/scoring in the preview (external Supabase, no session here)
- [ ] Phase 5 inspector correction UI feeding `promoteCorrectionToReference` — not wired to review screen yet
- [ ] GitHub sync — BLOCKED: remote/main divergence noted above

## Photo Intelligence — reference data preparation (2026-10-19)
- [x] GitHub: project head matches main 9ad202d0d
- [x] Auto-proposed outlines (SAM) + DINOv2 grouping + bulk assign; suggestions stay in notes, unverified
- [x] Quality/duplicate triage and diverse 100-photo recommendation across properties
- [x] Per-type property counts; bulk approve only checked items, never own labels
- [x] Reference / calibration / test property split; experimental under 5 test properties
- [x] Recognition report: outlines, suggestions + runner-up, unknowns, anomalies, versions, stage timings
- [ ] Real labeling on the 457 photos — needs signed-in inspectors (blocked here)

## Signed-in database actions company checks (2026-11-20)
- [x] Reviewed 25 signed-in actions that save data: 18 now server-only, 4 check the caller's company (template items, calc-template catalog link, canvass property → contact, measurements), 3 already safe. Undone live checks: other-company calls blocked, own/granted-company calls and server calls still work, contact numbering trigger still works
- [x] Fixed Fast Estimate canvass property → contact action that always failed on the street address
- [ ] Public (no sign-in) actions still need review: presentation completion/slide tracking and demo time-slot updates accept only an id

## Website and search positioning (2026-12-01)
- [x] Replace AI-powered public marketing wording and search/social descriptions with advanced construction CRM value positioning; preserve functionality and feature names
- [x] Verified home, features, pricing, comparison and terms pages plus home search/social descriptions in the preview; build OK. Live search changes require publishing and Google recrawling

## Invoice submission company access (2026-12-04)
- [x] Restore signed-in execution of the shared company-membership helper with caller permissions; anonymous execution remains denied
- [x] Verify active company membership and tenant-owning project/lead/change-order/file targets before invoice writes; deploy invoice, marketing ROI and SRS callers with the shared membership correction
- [x] Five invoice-target tests and four active-membership tests pass; unsigned/invalid invoice calls return 401; preview build OK
- [ ] Signed-in real invoice retry/read-back — BLOCKED: external unmanaged Supabase authentication prevents a sandbox user session
