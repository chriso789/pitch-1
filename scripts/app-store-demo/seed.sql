\set ON_ERROR_STOP on
-- Run with psql against a disposable Pitch database that already has the app schema.
BEGIN;
SELECT set_config('pitch.demo_user_id', :'demo_user_id', true);
SELECT set_config('pitch.demo_photo_base', :'photo_base', true);

CREATE OR REPLACE FUNCTION pg_temp.demo_id(kind text, number integer)
RETURNS uuid LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT md5('pitch-app-store-demo-2026:' || kind || ':' || number)::uuid
$$;

CREATE TEMP TABLE demo_config ON COMMIT DROP AS
SELECT pg_temp.demo_id('tenant', 1) AS tenant_id,
       current_setting('pitch.demo_user_id')::uuid AS user_id,
       rtrim(current_setting('pitch.demo_photo_base'), '/') AS photo_base;

DO $$
DECLARE config demo_config%ROWTYPE;
BEGIN
  SELECT * INTO STRICT config FROM demo_config;
  IF config.photo_base !~ '^https://[^[:space:]]+$' THEN
    RAISE EXCEPTION 'Provide the HTTPS base URL for the six demo photo files';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM auth.users u JOIN public.profiles p ON p.id = u.id WHERE u.id = config.user_id
  ) THEN
    RAISE EXCEPTION 'The demo user must have an existing Pitch profile in this environment';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('pitch-app-store-demo-2026'));
  IF EXISTS (
    SELECT 1 FROM public.tenants t WHERE t.id = config.tenant_id
      AND t.settings->>'app_store_demo' IS DISTINCT FROM '2026-v1'
  ) THEN
    RAISE EXCEPTION 'Demo ID belongs to a company without the demo marker';
  END IF;
END $$;

INSERT INTO public.tenants (id, name, email, phone, address_city, address_state, is_active, subscription_tier, subscription_status, settings)
SELECT tenant_id, 'Seabright Roofing & Exteriors', 'office@seabright.example',
       '561-555-0100', 'Boca Raton', 'FL', true, 'enterprise', 'active', '{"app_store_demo":"2026-v1"}'
FROM demo_config
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.user_company_access (user_id, tenant_id, access_level, is_active)
SELECT user_id, tenant_id, 'admin', true FROM demo_config
ON CONFLICT (user_id, tenant_id) DO NOTHING;

INSERT INTO public.locations (id, tenant_id, name, address_city, address_state, location_code, is_primary)
SELECT pg_temp.demo_id('location', branch.id), tenant_id, branch.name, branch.city, 'FL', branch.code, branch.id = 1
FROM demo_config CROSS JOIN (VALUES
  (1, 'Palm Beach', 'Boca Raton', 'PB'),
  (2, 'Gulf Coast', 'Naples', 'GC')
) AS branch(id, name, city, code)
ON CONFLICT (id) DO NOTHING;

CREATE TEMP TABLE demo_work ON COMMIT DROP AS
WITH records AS (
  SELECT n, n <= 352 AS closed, n <= 388 AS awarded,
         n BETWEEN 321 AND 352 OR (n > 352 AND n % 4 = 2) AS commercial,
         CASE WHEN n % 6 < 4 THEN 1 ELSE 2 END AS branch,
         CASE WHEN n = 353 THEN 'Palmetto Grove Residence'
              WHEN n = 354 THEN 'Harbor Point Commerce Center'
              ELSE (ARRAY['Cypress', 'Bayview', 'Sandpiper', 'Coral', 'Seaglass', 'Buttonwood',
                          'Palm', 'Banyan', 'Mangrove', 'Egret', 'Pelican'])[1 + n % 11]
                   || ' ' ||
                   (ARRAY['Ridge', 'Trace', 'Court', 'Point', 'Terrace', 'Walk', 'Cove'])[1 + (n / 11) % 7]
                   || ' ' || (100 + n)
         END AS name
  FROM generate_series(1, 460) AS g(n)
), priced AS (
  SELECT *,
         CASE WHEN n <= 320 THEN 27500 + (2 * n - 321) * 35
              WHEN n <= 352 THEN 350000 + (2 * (n - 320) - 33) * 5000
              WHEN commercial THEN 145000 + n % 21 * 15300
              ELSE 18950 + n % 31 * 1120
         END AS price,
         CASE WHEN commercial THEN 'flat'
              WHEN n = 353 THEN 'metal'
              ELSE (ARRAY['shingle', 'metal', 'tile', 'shingle'])[1 + n % 4]
         END AS system,
         CASE WHEN closed THEN current_date - 1 - ((352 - n) * 360 / 352)
              WHEN n IN (353, 354) THEN current_date - 2
              ELSE current_date + n % 26 - 8
         END AS work_date,
         CASE WHEN branch = 1 THEN (ARRAY['Boca Raton', 'Delray Beach', 'Boynton Beach'])[1 + n % 3]
              ELSE (ARRAY['Naples', 'Bonita Springs', 'Estero'])[1 + n % 3]
         END AS city,
         CASE WHEN closed THEN 'closed'
              WHEN n IN (353, 354) THEN 'production'
              WHEN awarded THEN (ARRAY['production', 'project', 'production'])[1 + n % 3]
              ELSE (ARRAY['lead', 'lead', 'contingency_signed', 'ready_for_approval'])[1 + n % 4]
         END AS pipeline_status
  FROM records
)
SELECT priced.*, demo_config.tenant_id, demo_config.user_id,
       pg_temp.demo_id('location', branch) AS location_id,
       pg_temp.demo_id('contact', n) AS contact_id, pg_temp.demo_id('lead', n) AS lead_id,
       pg_temp.demo_id('project', n) AS project_id, pg_temp.demo_id('job', n) AS job_id,
       (800 + n) || ' Sample Key Way' AS street,
       (ARRAY['Avery', 'Cameron', 'Jordan', 'Morgan', 'Parker', 'Reese', 'Sasha', 'Taylor'])[1 + n % 8] AS first_name,
       (ARRAY['Ellis', 'Bennett', 'Reed', 'Foster', 'Monroe', 'Sullivan', 'Brooks', 'Carter'])[1 + (n / 8) % 8] AS last_name
FROM priced CROSS JOIN demo_config;

INSERT INTO public.contacts (
  id, tenant_id, location_id, first_name, last_name, company_name, email, type,
  address_street, address_city, address_state, assigned_to, created_by, created_at
)
SELECT contact_id, tenant_id, location_id, first_name, last_name, CASE WHEN commercial THEN name END,
       'customer-' || n || '@seabright.example', 'homeowner', street, city, 'FL', user_id, user_id,
       least(current_date, work_date - 14)
FROM demo_work
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.pipeline_entries (
  id, tenant_id, location_id, contact_id, lead_name, status, roof_type, priority, estimated_value,
  expected_close_date, probability_percent, assigned_to, created_by, created_at, notes
)
SELECT lead_id, tenant_id, location_id, contact_id, name, pipeline_status, system::public.roof_type,
       CASE WHEN commercial OR n % 7 = 0 THEN 'high' ELSE 'medium' END,
       price, work_date, CASE WHEN awarded THEN 100 ELSE 25 + n % 50 END,
       user_id, user_id, least(current_date, work_date - 14),
       CASE WHEN commercial THEN 'Coordinate rooftop access and staging with the property manager.'
            ELSE 'Review tear-off, deck allowance, flashing and warranty with the homeowner.'
       END
FROM demo_work
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.projects (
  id, tenant_id, location_id, pipeline_entry_id, name, description, status, start_date,
  estimated_completion_date, actual_completion_date, project_manager_id, created_by, created_at
)
SELECT project_id, tenant_id, location_id, lead_id, name,
       CASE WHEN commercial THEN 'Commercial TPO reroof and flashing replacement.'
            ELSE initcap(system) || ' reroof with tear-off, dry-in, flashing and final inspection.' END,
       CASE WHEN closed THEN 'completed' WHEN pipeline_status = 'production' THEN 'in_progress' ELSE 'active' END,
       CASE WHEN closed THEN work_date - 12 ELSE work_date END,
       CASE WHEN closed THEN work_date ELSE work_date + CASE WHEN commercial THEN 24 ELSE 4 END END,
       CASE WHEN closed THEN work_date END, user_id, user_id, least(current_date, work_date - 8)
FROM demo_work WHERE awarded
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.jobs (
  id, tenant_id, contact_id, pipeline_entry_id, project_id, name, address_street, status, roof_type,
  estimated_value, assigned_to, created_by, created_at
)
SELECT job_id, tenant_id, contact_id, lead_id, project_id, name, street,
       (CASE WHEN closed THEN 'closed' ELSE 'production' END)::public.job_status, system, price,
       user_id, user_id, least(current_date, work_date - 8)
FROM demo_work WHERE awarded
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.production_workflows (
  id, tenant_id, pipeline_entry_id, project_id, current_stage, created_by, stage_changed_at
)
SELECT pg_temp.demo_id('workflow', n), tenant_id, lead_id, project_id,
       CASE WHEN closed THEN 'closed' WHEN n IN (353,354) THEN 'in_progress'
            ELSE (ARRAY['submit_documents','permit_processing','materials_labor',
                        'in_progress','quality_control','final_inspection'])[1 + n % 6] END,
       user_id, least(current_date, work_date)
FROM demo_work WHERE awarded
ON CONFLICT DO NOTHING;

INSERT INTO public.estimates (
  id, tenant_id, pipeline_entry_id, project_id, location_id, estimate_number, status,
  material_cost, labor_cost, overhead_amount, overhead_percent, selling_price, actual_profit,
  actual_margin_percent, created_by, created_at, approved_at
)
SELECT pg_temp.demo_id('estimate', n), tenant_id, lead_id, CASE WHEN awarded THEN project_id END,
       location_id, 'SB-E-' || (1000 + n),
       (CASE WHEN awarded THEN 'approved' WHEN n % 2 = 0 THEN 'sent' ELSE 'draft' END)::public.estimate_status,
       round(price * .37, 2), round(price * .30, 2), round(price * .08, 2), 8, price,
       round(price * .25, 2), 25, user_id, least(current_date, work_date - 12),
       CASE WHEN awarded THEN least(current_date, work_date - 8) END
FROM demo_work WHERE awarded OR n % 3 <> 0
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.project_budget_items (
  id, tenant_id, project_id, category, item_name, budgeted_quantity, budgeted_unit_cost,
  budgeted_total_cost, actual_quantity, actual_unit_cost, actual_total_cost, created_by
)
SELECT pg_temp.demo_id('budget', w.n * 10 + line.id), w.tenant_id, w.project_id, line.category,
       line.description, 1, round(w.price * line.share, 2), round(w.price * line.share, 2),
       CASE WHEN w.closed OR w.n IN (353,354) THEN 1 END,
       CASE WHEN w.closed OR w.n IN (353,354) THEN round(w.price * line.share * line.variance, 2) END,
       CASE WHEN w.closed OR w.n IN (353,354) THEN round(w.price * line.share * line.variance, 2) END,
       w.user_id
FROM demo_work w CROSS JOIN (VALUES
  (1, 'materials', 'Roofing materials', .37, 1.02),
  (2, 'labor', 'Tear-off and installation', .30, .99)
) AS line(id, category, description, share, variance)
WHERE w.awarded
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.enhanced_estimates (
  id, tenant_id, pipeline_entry_id, project_id, estimate_number, customer_name, customer_address,
  display_name, status, roof_area_sq_ft, material_cost, labor_cost, selling_price, total_with_tax,
  created_by, created_at, approved_at, follow_up_enabled, tracking_enabled, line_items
)
SELECT pg_temp.demo_id('estimate', n), tenant_id, lead_id, CASE WHEN awarded THEN project_id END,
       'SB-E-' || (1000 + n), CASE WHEN commercial THEN name ELSE first_name || ' ' || last_name END,
       street || ', ' || city || ', FL', initcap(system) || ' Roof Replacement',
       (CASE WHEN awarded THEN 'approved' WHEN n % 2 = 0 THEN 'sent' ELSE 'draft' END)::public.estimate_status,
       CASE WHEN commercial THEN 14000 + n % 20 * 1185 ELSE 1600 + n % 21 * 90 END,
       round(price * .37, 2), round(price * .30, 2), price, price, user_id,
       least(current_date, work_date - 12), CASE WHEN awarded THEN least(current_date, work_date - 8) END,
       false, false,
       jsonb_build_array(
         jsonb_build_object('category', 'materials', 'item_name', initcap(system) || ' roofing system',
                            'quantity', 1, 'unit_type', 'LOT', 'unit_cost', round(price * .37, 2),
                            'total_price', round(price * .37, 2)),
         jsonb_build_object('category', 'labor', 'item_name', 'Tear-off and installation',
                            'quantity', 1, 'unit_type', 'LOT', 'unit_cost', round(price * .30, 2),
                            'total_price', round(price * .30, 2))
       )
FROM demo_work WHERE awarded OR n % 3 <> 0
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.project_invoices (
  id, tenant_id, pipeline_entry_id, invoice_number, amount, balance, status, due_date, created_by, created_at
)
SELECT pg_temp.demo_id('invoice', n), tenant_id, lead_id, 'SB-INV-' || (1000 + n),
       price, CASE WHEN closed THEN 0 ELSE round(price * .65, 2) END,
       CASE WHEN closed THEN 'paid' ELSE 'partial' END, work_date + 15, user_id,
       CASE WHEN closed THEN work_date ELSE least(current_date, work_date - 5) END
FROM demo_work WHERE closed OR n BETWEEN 353 AND 368
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.project_payments (
  id, tenant_id, pipeline_entry_id, invoice_id, amount, payment_date, payment_method,
  reference_number, notes, created_by
)
SELECT pg_temp.demo_id('payment', n), tenant_id, lead_id, pg_temp.demo_id('invoice', n),
       CASE WHEN closed THEN price ELSE round(price * .35, 2) END,
       CASE WHEN closed THEN work_date + 1 ELSE least(current_date, work_date - 4) END,
       'check', 'SB-REC-' || (1000 + n), 'Fictional demo payment recorded for display.', user_id
FROM demo_work WHERE closed OR n BETWEEN 353 AND 368
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.vendors (id, tenant_id, code, name, contact_email, created_by)
SELECT pg_temp.demo_id('vendor', vendor.id), tenant_id, vendor.code, vendor.name,
       lower(vendor.code) || '@suppliers.example', user_id
FROM demo_config CROSS JOIN (VALUES
  (1, 'AHD', 'Atlantic Roofing Supply'), (2, 'GCM', 'Gulf Coast Building Materials')
) AS vendor(id, code, name)
ON CONFLICT (id) DO NOTHING;

CREATE TEMP TABLE demo_products ON COMMIT DROP AS
SELECT * FROM (VALUES
  (1, 'metal', 'Standing-seam steel panels, charcoal', 'SQ', 315.00),
  (2, 'flat', '60-mil white TPO membrane', 'RL', 840.00),
  (3, 'shingle', 'Architectural shingles, slate gray', 'BD', 39.50),
  (4, 'tile', 'Concrete flat profile roof tile', 'EA', 4.85),
  (5, 'accessory', 'Flashing and edge metal', 'LF', 13.50),
  (6, 'accessory', 'High-temperature underlayment', 'RL', 139.00)
) AS material(id, system, name, uom, unit_cost);

INSERT INTO public.products (id, tenant_id, sku, name, unit_of_measure, category, created_by)
SELECT pg_temp.demo_id('product', id), tenant_id, 'SB-MAT-' || id, name, uom, 'Roofing', user_id
FROM demo_products CROSS JOIN demo_config
ON CONFLICT (id) DO NOTHING;

CREATE TEMP TABLE demo_order_lines ON COMMIT DROP AS
SELECT w.n, w.tenant_id, p.id AS product_number, p.name, p.unit_cost,
       CASE p.id WHEN 1 THEN 24 + w.n % 19 WHEN 2 THEN 18 + w.n % 22
                 WHEN 3 THEN 77 + w.n % 64 WHEN 4 THEN 2475 + w.n % 1500
                 WHEN 5 THEN CASE WHEN w.commercial THEN 600 ELSE 145 END + w.n % 65
                 ELSE 4 + w.n % 5 END AS quantity
FROM demo_work w CROSS JOIN demo_products p
WHERE w.n BETWEEN 289 AND 388 AND (p.system = w.system OR p.id = 5 OR (p.id = 6 AND NOT w.commercial));

INSERT INTO public.purchase_orders (
  id, tenant_id, project_id, vendor_id, po_number, status, order_date, expected_delivery_date,
  actual_delivery_date, subtotal, tax_amount, shipping_amount, total_amount, delivery_address,
  notes, created_by, created_at
)
SELECT pg_temp.demo_id('order', w.n), w.tenant_id, w.project_id, pg_temp.demo_id('vendor', w.branch),
       'SB-PO-' || (1000 + w.n),
       CASE WHEN w.closed OR w.n IN (353,354) THEN 'delivered'
            WHEN w.n % 3 = 0 THEN 'draft' ELSE 'confirmed' END,
       least(current_date, w.work_date - 4), w.work_date - 1,
       CASE WHEN w.closed OR w.n IN (353,354) THEN w.work_date - 1 END,
       totals.subtotal, round(totals.subtotal * .07, 2), 125,
       totals.subtotal + round(totals.subtotal * .07, 2) + 125,
       jsonb_build_object('street', w.street, 'city', w.city, 'state', 'FL'),
       'Stage material in the designated loading area. Fictional supplier order.',
       w.user_id, least(current_date, w.work_date - 4)
FROM demo_work w
JOIN (SELECT n, sum(quantity * unit_cost) AS subtotal FROM demo_order_lines GROUP BY n) totals USING (n)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.purchase_order_items (
  id, tenant_id, po_id, product_id, item_description, quantity, unit_price, line_total, delivered_quantity
)
SELECT pg_temp.demo_id('order-line', line.n * 10 + line.product_number), line.tenant_id,
       pg_temp.demo_id('order', line.n), pg_temp.demo_id('product', line.product_number),
       line.name, line.quantity, line.unit_cost, line.quantity * line.unit_cost,
       CASE WHEN po.status = 'delivered' THEN line.quantity ELSE 0 END
FROM demo_order_lines line JOIN public.purchase_orders po ON po.id = pg_temp.demo_id('order', line.n)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.crews (id, tenant_id, name, color, is_active, created_by)
SELECT pg_temp.demo_id('crew', crew.id), tenant_id, crew.name, crew.color, true, user_id
FROM demo_config CROSS JOIN (VALUES
  (1, 'Atlantic Metal Crew', '#2563eb'), (2, 'Harbor Commercial Crew', '#0f766e'),
  (3, 'Gulf Coast Residential Crew', '#9333ea')
) AS crew(id, name, color)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.work_orders (
  id, tenant_id, project_id, crew_id, title, description, status, scheduled_date, scheduled_time,
  estimated_hours, assigned_to, created_by
)
SELECT pg_temp.demo_id('work-order', n), tenant_id, project_id,
       pg_temp.demo_id('crew', CASE WHEN commercial THEN 2 WHEN system = 'metal' THEN 1 ELSE 3 END),
       initcap(system) || ' Roof Installation', 'Verify delivery, confirm crew access and document daily progress.',
       CASE WHEN work_date < current_date THEN 'in_progress' ELSE 'pending' END,
       work_date, '07:30', CASE WHEN commercial THEN 160 ELSE 24 END, user_id, user_id
FROM demo_work WHERE awarded AND NOT closed
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.job_media (id, job_id, company_id, uploaded_by, file_url, thumbnail_url, category, label, metadata_json)
SELECT pg_temp.demo_id('photo-' || target.kind, photo.id), target.id, w.tenant_id, w.user_id,
       c.photo_base || '/' || photo.filename, c.photo_base || '/' || photo.filename,
       'roof_photo', photo.label, jsonb_build_object('source', 'app_store_demo', 'caption', photo.caption)
FROM demo_work w JOIN (VALUES
  (1, 353, 'metal-street.jpg', 'Street elevation', 'front_slope'),
  (2, 353, 'metal-aerial.jpg', 'Metal roof overview', 'drone'),
  (3, 353, 'metal-flashing.jpg', 'Standing seam flashing detail', 'other'),
  (4, 354, 'tpo-aerial.jpg', 'Commercial roof overview', 'drone'),
  (5, 354, 'tpo-install.jpg', 'TPO installation progress', 'other'),
  (6, 354, 'tpo-detail.jpg', 'Membrane and curb detail', 'other')
) AS photo(id, job, filename, caption, label) ON photo.job = w.n
CROSS JOIN LATERAL (VALUES ('job', w.job_id), ('project', w.project_id)) AS target(kind, id)
CROSS JOIN demo_config c
ON CONFLICT (id) DO NOTHING;

SELECT tenant_id, count(*) FILTER (WHERE NOT awarded) AS open_leads,
       count(*) FILTER (WHERE awarded AND NOT closed) AS active_jobs,
       count(*) FILTER (WHERE closed) AS completed_jobs,
       sum(price) FILTER (WHERE closed) AS fictional_completed_sales
FROM demo_work GROUP BY tenant_id;

SELECT name, '/app/mobile/jobs/' || job_id || '/photos' AS mobile_photos
FROM demo_work WHERE n IN (353, 354) ORDER BY n;
COMMIT;
