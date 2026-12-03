-- Monitoring tables: remove "any signed-in user can read" policies (master policies remain)
DROP POLICY IF EXISTS "Health checks visible to authenticated users" ON public.health_checks;
DROP POLICY IF EXISTS "System crashes visible to authenticated users" ON public.system_crashes;
DROP POLICY IF EXISTS "System metrics visible to authenticated users" ON public.system_metrics;

DROP POLICY IF EXISTS "Anon users can insert crashes" ON public.system_crashes;
DROP POLICY IF EXISTS "Authenticated users can insert crashes" ON public.system_crashes;
CREATE POLICY "Anon users can insert crashes" ON public.system_crashes FOR INSERT TO anon
  WITH CHECK (user_id IS NULL AND tenant_id IS NULL);
CREATE POLICY "Authenticated users can insert crashes" ON public.system_crashes FOR INSERT TO authenticated
  WITH CHECK ((user_id IS NULL OR user_id = (select auth.uid())) AND (tenant_id IS NULL OR public.caller_belongs_to_tenant(tenant_id)));

DROP POLICY IF EXISTS "Anon users can insert metrics" ON public.system_metrics;
DROP POLICY IF EXISTS "Authenticated users can insert metrics" ON public.system_metrics;
CREATE POLICY "Anon users can insert metrics" ON public.system_metrics FOR INSERT TO anon
  WITH CHECK (tenant_id IS NULL);
CREATE POLICY "Authenticated users can insert metrics" ON public.system_metrics FOR INSERT TO authenticated
  WITH CHECK (tenant_id IS NULL OR public.caller_belongs_to_tenant(tenant_id));

-- user_activity_log
DROP POLICY IF EXISTS "Authenticated users can insert activity" ON public.user_activity_log;
DROP POLICY IF EXISTS "Authenticated users can insert user activity log" ON public.user_activity_log;
CREATE POLICY "Users can insert own activity" ON public.user_activity_log FOR INSERT TO authenticated
  WITH CHECK (user_id = (select auth.uid()) AND (tenant_id IS NULL OR public.caller_belongs_to_tenant(tenant_id)));

-- roof_measurement_validation_tests
DROP POLICY IF EXISTS "Authenticated users can manage validation tests" ON public.roof_measurement_validation_tests;
CREATE POLICY "Platform staff manage validation tests" ON public.roof_measurement_validation_tests FOR ALL TO authenticated
  USING (public.has_role((select auth.uid()), 'master'::app_role) OR public.has_role((select auth.uid()), 'platform_developer'::app_role))
  WITH CHECK (public.has_role((select auth.uid()), 'master'::app_role) OR public.has_role((select auth.uid()), 'platform_developer'::app_role));

-- company_activity_log
DROP POLICY IF EXISTS "System can insert activity logs" ON public.company_activity_log;
DROP POLICY IF EXISTS "Authenticated users can insert company activity log" ON public.company_activity_log;
CREATE POLICY "Members can insert own company activity" ON public.company_activity_log FOR INSERT TO authenticated
  WITH CHECK (user_id = (select auth.uid()) AND public.caller_belongs_to_tenant(tenant_id));

-- insurance tables: master/corporate insert policies already exist
DROP POLICY IF EXISTS "network_insert_own" ON public.insurance_network_contributions;
DROP POLICY IF EXISTS "mappings_insert_auth" ON public.insurance_line_item_mappings;

-- Service-only write policies (service role bypasses RLS)
DROP POLICY IF EXISTS "Service role can insert activity logs" ON public.session_activity_log;
DROP POLICY IF EXISTS "Service role can insert price history" ON public.price_history;
DROP POLICY IF EXISTS "Service role can insert sync logs" ON public.price_sync_logs;
DROP POLICY IF EXISTS "Service role can update sync logs" ON public.price_sync_logs;
DROP POLICY IF EXISTS "Service role can write rule executions" ON public.workflow_rule_executions;
DROP POLICY IF EXISTS "System can insert signatures" ON public.report_packet_signatures;
DROP POLICY IF EXISTS "System can insert events" ON public.report_packet_events;

-- visitor_consents
DROP POLICY IF EXISTS "Public can insert consents" ON public.visitor_consents;
CREATE POLICY "Public can insert consents" ON public.visitor_consents FOR INSERT TO anon, authenticated
  WITH CHECK (user_id IS NULL OR user_id = (select auth.uid()));

-- Storage: ai-admin-uploads
DROP POLICY IF EXISTS "Authenticated users can upload to tenant path" ON storage.objects;
CREATE POLICY "Authenticated users can upload to tenant path" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'ai-admin-uploads'
    AND (storage.foldername(name))[1] ~* '^[0-9a-f-]{36}$'
    AND public.caller_belongs_to_tenant(((storage.foldername(name))[1])::uuid));

-- Storage: pdf buckets
DO $$
DECLARE b text;
BEGIN
  FOREACH b IN ARRAY ARRAY['pdf-cache','pdf-compiled','pdf-originals','pdf-renders','pdf-thumbnails'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON storage.objects', 'Tenant access ' || b);
    EXECUTE format($p$CREATE POLICY %I ON storage.objects FOR ALL TO authenticated
      USING (bucket_id = %L AND (storage.foldername(name))[1] ~* '^[0-9a-f-]{36}$' AND public.caller_belongs_to_tenant(((storage.foldername(name))[1])::uuid))
      WITH CHECK (bucket_id = %L AND (storage.foldername(name))[1] ~* '^[0-9a-f-]{36}$' AND public.caller_belongs_to_tenant(((storage.foldername(name))[1])::uuid))$p$,
      'Tenant access ' || b, b, b);
  END LOOP;
END $$;

-- Storage: training data
DROP POLICY IF EXISTS "Training bucket: authenticated read" ON storage.objects;
CREATE POLICY "Training bucket: authenticated read" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'unet-training-data' AND (public.has_role((select auth.uid()), 'master'::app_role) OR public.has_role((select auth.uid()), 'platform_developer'::app_role)));