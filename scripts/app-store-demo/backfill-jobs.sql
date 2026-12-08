-- Summit Ridge demo only. Creates job rows from existing demo projects.
BEGIN;
SELECT pg_advisory_xact_lock(hashtext('summit-ridge-demo-job-backfill'));

WITH summit AS (
  SELECT id FROM public.tenants
  WHERE id = '11111111-1111-4111-8111-111111111111' AND subdomain = 'summit-ridge-demo'
)
INSERT INTO public.jobs (
  id, tenant_id, job_number, contact_id, project_id, pipeline_entry_id,
  name, description, status, address_street, roof_type, estimated_value,
  assigned_to, created_by, created_at
)
SELECT md5('summit-demo-job:' || p.id)::uuid, p.tenant_id,
       'SUMMIT-' || c.contact_number || '-' || l.lead_number, c.id, p.id, l.id,
       concat_ws(' ', c.first_name, c.last_name), p.description,
       (CASE l.status
         WHEN 'closed' THEN 'closed'
         WHEN 'completed' THEN 'closed'
         WHEN 'final_payment' THEN 'final_payment'
         WHEN 'ready_for_approval' THEN 'ready_for_approval'
         ELSE 'production'
       END)::public.job_status,
       c.address_street, l.roof_type::text, l.estimated_value,
       l.assigned_to, p.created_by, p.created_at
FROM summit
JOIN public.projects p ON p.tenant_id = summit.id
JOIN public.pipeline_entries l ON l.id = p.pipeline_entry_id AND l.tenant_id = summit.id
JOIN public.contacts c ON c.id = l.contact_id AND c.tenant_id = summit.id
WHERE c.metadata->>'is_demo' = 'true'
  AND c.email ~ '^demo[.]customer[0-9]{1,3}@example[.]com$'
  AND l.status IN ('ready_for_approval', 'project', 'production', 'final_payment', 'completed', 'closed')
  AND NOT EXISTS (
    SELECT 1 FROM public.jobs j WHERE j.tenant_id = summit.id AND j.project_id = p.id
  )
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.job_media (
  id, job_id, company_id, uploaded_by, file_url, thumbnail_url, category, label, metadata_json
)
SELECT md5('summit-demo-job-media:' || j.id || ':' || m.id)::uuid, j.id, j.tenant_id,
       m.uploaded_by, m.file_url, m.thumbnail_url, m.category, m.label, m.metadata_json
FROM public.jobs j
JOIN public.tenants t ON t.id = j.tenant_id AND t.subdomain = 'summit-ridge-demo'
JOIN public.job_media m ON m.job_id = j.project_id AND m.company_id = t.id
WHERE j.tenant_id = '11111111-1111-4111-8111-111111111111'
  AND j.id = md5('summit-demo-job:' || j.project_id)::uuid
  AND m.metadata_json->>'source' = 'summit_demo'
ON CONFLICT (id) DO NOTHING;

SELECT j.status, count(*) AS summit_jobs
FROM public.jobs j JOIN public.tenants t ON t.id = j.tenant_id AND t.subdomain = 'summit-ridge-demo'
WHERE t.id = '11111111-1111-4111-8111-111111111111'
GROUP BY j.status ORDER BY j.status;
COMMIT;
