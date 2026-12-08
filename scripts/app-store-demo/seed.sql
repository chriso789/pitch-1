\set ON_ERROR_STOP on

BEGIN;
SELECT set_config('pitch.demo_photo_base', :'photo_base', true);
SELECT pg_advisory_xact_lock(hashtext('summit-ridge-demo-job-photos'));

CREATE TEMP TABLE summit_photo_config ON COMMIT DROP AS
SELECT t.id AS tenant_id, owner_user.id AS uploader_id,
       rtrim(current_setting('pitch.demo_photo_base'), '/') AS photo_base
FROM public.tenants t
JOIN auth.users owner_user ON owner_user.id = '11111111-1111-4111-8111-1111111110a1'
WHERE t.id = '11111111-1111-4111-8111-111111111111'
  AND t.subdomain = 'summit-ridge-demo';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM summit_photo_config) THEN
    RAISE EXCEPTION 'The existing Summit Ridge Roofing demo company and demo owner are required';
  END IF;
  IF EXISTS (SELECT 1 FROM summit_photo_config WHERE photo_base !~ '^https://[^[:space:]]+$') THEN
    RAISE EXCEPTION 'Provide the HTTPS base URL of the demo photo folder';
  END IF;
END $$;

-- Scope presentation changes to the fixtures created by the Summit Ridge seed.
CREATE TEMP TABLE summit_demo_records ON COMMIT DROP AS
WITH fixture AS (
  SELECT lead.id AS lead_id, lead.tenant_id,
         nullif(concat_ws(' ', nullif(btrim(c.first_name), ''), nullif(btrim(c.last_name), '')), '') AS customer_name,
         substring(c.email FROM '^demo[.]customer([0-9]{1,3})@example[.]com$')::integer AS fixture_number,
         lead.status AS lead_status,
         EXISTS (
           SELECT FROM public.projects p
           WHERE p.tenant_id = lead.tenant_id AND p.pipeline_entry_id = lead.id
         ) AS has_project
  FROM summit_photo_config config
  JOIN public.pipeline_entries lead ON lead.tenant_id = config.tenant_id
  JOIN public.contacts c ON c.id = lead.contact_id AND c.tenant_id = lead.tenant_id
  WHERE NOT coalesce(lead.is_deleted, false)
    AND c.metadata->>'is_demo' = 'true'
    AND c.email ~ '^demo[.]customer[0-9]{1,3}@example[.]com$'
)
SELECT *,
       CASE
         WHEN lead_status IN ('lost', 'closed', 'completed', 'cancelled', 'canceled', 'duplicate') THEN lead_status
         WHEN has_project AND lead_status IN ('production', 'final_payment', 'ready_for_approval') THEN lead_status
         WHEN has_project THEN
           CASE fixture_number % 9
             WHEN 3 THEN 'ready_for_approval'
             WHEN 5 THEN 'final_payment'
             WHEN 6 THEN 'closed'
             WHEN 7 THEN 'completed'
             ELSE 'production'
           END
         WHEN lead_status IN ('contingency_signed', 'hold_manager_review', 'ready_for_approval') THEN lead_status
         WHEN lead_status = 'contingency' THEN 'contingency_signed'
         ELSE (ARRAY['lead', 'contingency_signed', 'hold_manager_review', 'ready_for_approval'])[1 + fixture_number % 4]
       END AS target_status
FROM fixture;

UPDATE public.pipeline_entries lead
SET lead_name = coalesce(r.customer_name, lead.lead_name),
    status = r.target_status,
    status_entered_at = CASE WHEN lead.status IS DISTINCT FROM r.target_status THEN now() ELSE lead.status_entered_at END
FROM summit_demo_records r
WHERE lead.id = r.lead_id AND lead.tenant_id = r.tenant_id
  AND (lead.status IS DISTINCT FROM r.target_status
       OR (r.customer_name IS NOT NULL AND lead.lead_name IS DISTINCT FROM r.customer_name));

UPDATE public.projects p
SET name = coalesce(r.customer_name, p.name),
    status = CASE WHEN r.target_status IN ('completed', 'closed', 'final_payment') THEN 'completed'
                  WHEN r.target_status = 'production' THEN 'in_progress' ELSE p.status END
FROM summit_demo_records r
WHERE p.tenant_id = r.tenant_id AND p.pipeline_entry_id = r.lead_id
  AND (p.name IS DISTINCT FROM coalesce(r.customer_name, p.name)
       OR p.status IS DISTINCT FROM CASE WHEN r.target_status IN ('completed', 'closed', 'final_payment') THEN 'completed'
                                        WHEN r.target_status = 'production' THEN 'in_progress' ELSE p.status END);

WITH desired_jobs AS (
  SELECT j.id, j.tenant_id, coalesce(r.customer_name, j.name) AS customer_name,
         CASE r.target_status
           WHEN 'lead' THEN 'lead' WHEN 'contingency_signed' THEN 'contingency'
           WHEN 'ready_for_approval' THEN 'ready_for_approval'
           WHEN 'production' THEN 'production' WHEN 'final_payment' THEN 'final_payment'
           WHEN 'closed' THEN 'closed' WHEN 'completed' THEN 'closed'
           ELSE j.status::text
         END::public.job_status AS job_status
  FROM public.jobs j
  LEFT JOIN public.projects p ON p.id = j.project_id AND p.tenant_id = j.tenant_id
  JOIN summit_demo_records r ON r.tenant_id = j.tenant_id
    AND r.lead_id = coalesce(p.pipeline_entry_id, j.pipeline_entry_id)
  WHERE NOT coalesce(j.is_deleted, false)
)
UPDATE public.jobs j SET name = d.customer_name, status = d.job_status
FROM desired_jobs d
WHERE j.id = d.id AND j.tenant_id = d.tenant_id
  AND (j.name IS DISTINCT FROM d.customer_name OR j.status IS DISTINCT FROM d.job_status);

WITH active_projects AS (
  SELECT p.id, p.tenant_id, p.pipeline_entry_id,
         row_number() OVER (ORDER BY r.fixture_number, p.id) - 1 AS position
  FROM public.projects p
  JOIN summit_demo_records r ON r.lead_id = p.pipeline_entry_id AND r.tenant_id = p.tenant_id
  WHERE r.target_status = 'production'
)
INSERT INTO public.production_workflows (tenant_id, project_id, pipeline_entry_id, current_stage, created_by)
SELECT p.tenant_id, p.id, p.pipeline_entry_id,
       (ARRAY['submit_documents', 'permit_processing', 'materials_labor', 'in_progress',
              'quality_control', 'final_inspection'])[1 + p.position % 6],
       config.uploader_id
FROM active_projects p
JOIN summit_photo_config config USING (tenant_id)
ON CONFLICT (project_id, tenant_id) DO UPDATE
SET current_stage = excluded.current_stage, stage_changed_at = now()
WHERE production_workflows.current_stage IS DISTINCT FROM excluded.current_stage;

CREATE TEMP TABLE summit_photo_projects ON COMMIT DROP AS
SELECT p.id AS project_id, p.name AS project_name, p.tenant_id,
       p.pipeline_entry_id, lead.contact_id, lead.roof_type::text AS roof_type,
       row_number() OVER (PARTITION BY lead.roof_type ORDER BY p.created_at, p.id) AS roof_position
FROM summit_photo_config config
JOIN public.projects p ON p.tenant_id = config.tenant_id
LEFT JOIN public.pipeline_entries lead ON lead.id = p.pipeline_entry_id AND lead.tenant_id = p.tenant_id;

DO $$
DECLARE unmatched text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM summit_photo_projects) THEN
    RAISE EXCEPTION 'No projects found in the Summit Ridge demo';
  END IF;
  SELECT string_agg(project_name || ' (' || coalesce(roof_type, 'missing roof type') || ')', ', ')
  INTO unmatched
  FROM summit_photo_projects
  WHERE roof_type IS NULL OR roof_type NOT IN ('shingle', 'tile', 'metal', 'flat');
  IF unmatched IS NOT NULL THEN
    RAISE EXCEPTION 'Assign a known roof type before adding demo photos to these projects: %', unmatched;
  END IF;
END $$;

CREATE TEMP TABLE summit_photo_matches ON COMMIT DROP AS
SELECT p.*, a.filename, a.caption, a.mobile_label, config.uploader_id,
       config.photo_base || '/' || a.filename AS photo_url,
       (a.angle + 3 - p.roof_position % 3) % 3 AS photo_position
FROM summit_photo_projects p
JOIN summit_photo_config config USING (tenant_id)
JOIN (VALUES
  ('shingle', 0, 'shingle-street.jpg', 'Architectural shingles from the street', 'front_slope'),
  ('shingle', 1, 'shingle-aerial.jpg', 'Architectural shingle roof overview', 'drone'),
  ('shingle', 2, 'shingle-detail.jpg', 'Architectural shingles and ridge detail', 'ridge'),
  ('tile', 0, 'tile-street.jpg', 'Flat concrete tile from the street', 'front_slope'),
  ('tile', 1, 'tile-aerial.jpg', 'Flat concrete tile roof overview', 'drone'),
  ('tile', 2, 'tile-detail.jpg', 'Flat concrete tile course detail', 'other'),
  ('metal', 0, 'metal-street.jpg', 'Standing-seam metal from the street', 'front_slope'),
  ('metal', 1, 'metal-aerial.jpg', 'Standing-seam metal roof overview', 'drone'),
  ('metal', 2, 'metal-flashing.jpg', 'Standing-seam flashing detail', 'other'),
  ('flat', 0, 'tpo-aerial.jpg', 'Commercial TPO roof overview', 'drone'),
  ('flat', 1, 'tpo-install.jpg', 'Commercial TPO installation progress', 'other'),
  ('flat', 2, 'tpo-detail.jpg', 'Commercial TPO membrane and curb detail', 'other')
) AS a(roof_type, angle, filename, caption, mobile_label) USING (roof_type)
WHERE (a.angle + 3 - p.roof_position % 3) % 3 < 2;

INSERT INTO public.customer_photos (
  id, tenant_id, contact_id, lead_id, project_id, file_url, file_name, original_filename,
  category, description, mime_type, display_order, include_in_estimate, uploaded_by
)
SELECT md5('summit-demo-gallery:' || project_id || ':' || photo_position)::uuid,
       tenant_id, contact_id, pipeline_entry_id, project_id, photo_url, filename, filename,
       'general', caption || ' (synthetic demo photo)', 'image/jpeg', 100 + photo_position,
       false, uploader_id
FROM summit_photo_matches
ON CONFLICT (id) DO UPDATE
SET file_url = excluded.file_url,
    file_name = excluded.file_name,
    original_filename = excluded.original_filename,
    description = excluded.description
WHERE customer_photos.tenant_id = excluded.tenant_id
  AND customer_photos.project_id = excluded.project_id;

-- Pitch mobile job deep links can carry a project ID or a linked jobs.id.
-- Keep the real project association even when the demo has no separate jobs row.
INSERT INTO public.job_media (
  id, job_id, company_id, uploaded_by, file_url, thumbnail_url, category, label, metadata_json
)
SELECT md5('summit-demo-mobile:' || target.id || ':' || photo.photo_position)::uuid,
       target.id, photo.tenant_id, photo.uploader_id, photo.photo_url, photo.photo_url,
       'roof_photo', photo.mobile_label,
       jsonb_build_object('source', 'summit_demo', 'synthetic', true,
                          'caption', photo.caption, 'project_id', photo.project_id)
FROM summit_photo_matches photo
CROSS JOIN LATERAL (
  SELECT photo.project_id AS id
  UNION
  SELECT j.id FROM public.jobs j
  WHERE j.tenant_id = photo.tenant_id AND coalesce(j.is_deleted, false) = false
    AND (j.project_id = photo.project_id
      OR (j.project_id IS NULL AND j.pipeline_entry_id = photo.pipeline_entry_id))
) target
ON CONFLICT (id) DO UPDATE
SET file_url = excluded.file_url, thumbnail_url = excluded.thumbnail_url,
    label = excluded.label, metadata_json = excluded.metadata_json
WHERE job_media.company_id = excluded.company_id AND job_media.job_id = excluded.job_id;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM summit_photo_matches m
    LEFT JOIN public.customer_photos c
      ON c.id = md5('summit-demo-gallery:' || m.project_id || ':' || m.photo_position)::uuid
     AND c.project_id = m.project_id AND c.tenant_id = m.tenant_id AND c.file_url = m.photo_url
    WHERE c.id IS NULL
  ) THEN
    RAISE EXCEPTION 'One or more Summit projects are missing their assigned gallery photos';
  END IF;
END $$;

SELECT roof_type, count(DISTINCT project_id) AS projects, count(*) AS assigned_gallery_photos
FROM summit_photo_matches GROUP BY roof_type ORDER BY roof_type;

SELECT lead.status, count(*) AS summit_pipeline_records
FROM summit_demo_records r
JOIN public.pipeline_entries lead ON lead.id = r.lead_id AND lead.tenant_id = r.tenant_id
GROUP BY lead.status ORDER BY lead.status;

SELECT workflow.current_stage, count(*) AS summit_production_projects
FROM summit_demo_records r
JOIN public.production_workflows workflow ON workflow.pipeline_entry_id = r.lead_id AND workflow.tenant_id = r.tenant_id
WHERE r.target_status = 'production'
GROUP BY workflow.current_stage ORDER BY workflow.current_stage;

COMMIT;
