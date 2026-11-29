CREATE OR REPLACE FUNCTION public.can_write_presentation_session(p_session_id uuid, p_access_token text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.presentation_sessions s
    WHERE s.id = p_session_id
      AND s.status IN ('active','pending')
      AND (
        coalesce(auth.jwt() ->> 'role','') = 'service_role'
        OR (auth.uid() IS NOT NULL AND public.caller_belongs_to_tenant(s.tenant_id))
        OR (p_access_token IS NOT NULL AND length(p_access_token) >= 20
            AND s.viewer_metadata->>'access_token' = p_access_token
            AND (s.viewer_metadata->>'expires_at' IS NULL OR (s.viewer_metadata->>'expires_at')::timestamptz > now()))
      )
  );
$$;
REVOKE EXECUTE ON FUNCTION public.can_write_presentation_session(uuid, text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.can_write_presentation_session(uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.start_presentation_session(p_presentation_id uuid, p_contact_id uuid DEFAULT NULL::uuid, p_access_token text DEFAULT NULL::text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $function$
DECLARE v_session_id uuid; v_tenant_id uuid;
BEGIN
  SELECT tenant_id INTO v_tenant_id FROM public.presentations WHERE id = p_presentation_id;
  IF v_tenant_id IS NULL OR auth.uid() IS NULL OR NOT public.caller_belongs_to_tenant(v_tenant_id) THEN
    RAISE EXCEPTION 'Presentation not found' USING ERRCODE = '42501';
  END IF;
  IF p_contact_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = p_contact_id AND c.tenant_id = v_tenant_id) THEN
    RAISE EXCEPTION 'Contact not found' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.presentation_sessions (tenant_id, presentation_id, contact_id, status, viewer_metadata)
  VALUES (v_tenant_id, p_presentation_id, p_contact_id, 'active',
    jsonb_build_object('started_by', auth.uid(), 'slides_viewed', '[]'::jsonb, 'time_per_slide', '{}'::jsonb))
  RETURNING id INTO v_session_id;
  RETURN v_session_id;
END; $function$;
REVOKE EXECUTE ON FUNCTION public.start_presentation_session(uuid, uuid, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.start_presentation_session(uuid, uuid, text) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.track_slide_view(uuid, uuid, integer);
CREATE FUNCTION public.track_slide_view(p_session_id uuid, p_slide_id uuid, p_time_spent integer DEFAULT 0, p_access_token text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $function$
DECLARE v_seen jsonb; v_time jsonb; v_spent integer := least(greatest(coalesce(p_time_spent,0),0), 3600);
BEGIN
  IF NOT public.can_write_presentation_session(p_session_id, p_access_token) THEN
    RAISE EXCEPTION 'Session not found' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.presentation_slides sl JOIN public.presentation_sessions s ON s.presentation_id = sl.presentation_id
                 WHERE s.id = p_session_id AND sl.id = p_slide_id) THEN
    RAISE EXCEPTION 'Slide not found' USING ERRCODE = '42501';
  END IF;
  SELECT coalesce(viewer_metadata->'slides_viewed','[]'::jsonb), coalesce(viewer_metadata->'time_per_slide','{}'::jsonb)
    INTO v_seen, v_time FROM public.presentation_sessions WHERE id = p_session_id FOR UPDATE;
  IF NOT (v_seen @> to_jsonb(p_slide_id::text)) THEN v_seen := v_seen || to_jsonb(p_slide_id::text); END IF;
  v_time := jsonb_set(v_time, array[p_slide_id::text], to_jsonb(coalesce((v_time->>p_slide_id::text)::integer,0) + v_spent));
  UPDATE public.presentation_sessions
     SET viewer_metadata = jsonb_set(jsonb_set(viewer_metadata,'{slides_viewed}',v_seen),'{time_per_slide}',v_time), updated_at = now()
   WHERE id = p_session_id;
END; $function$;
REVOKE EXECUTE ON FUNCTION public.track_slide_view(uuid, uuid, integer, text) FROM public;
GRANT EXECUTE ON FUNCTION public.track_slide_view(uuid, uuid, integer, text) TO anon, authenticated, service_role;

DROP FUNCTION IF EXISTS public.complete_presentation_session(uuid, jsonb);
CREATE FUNCTION public.complete_presentation_session(p_session_id uuid, p_signature_data jsonb DEFAULT NULL, p_access_token text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $function$
BEGIN
  IF NOT public.can_write_presentation_session(p_session_id, p_access_token) THEN
    RAISE EXCEPTION 'Session not found' USING ERRCODE = '42501';
  END IF;
  UPDATE public.presentation_sessions
     SET status = 'completed', completed_at = now(),
         signature_captured = (p_signature_data IS NOT NULL), signature_data = p_signature_data, updated_at = now()
   WHERE id = p_session_id;
END; $function$;
REVOKE EXECUTE ON FUNCTION public.complete_presentation_session(uuid, jsonb, text) FROM public;
GRANT EXECUTE ON FUNCTION public.complete_presentation_session(uuid, jsonb, text) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.submit_demo_request_slots(p_id uuid, p_slot_1 timestamptz, p_slot_2 timestamptz, p_slot_3 timestamptz, p_timezone text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $function$
BEGIN
  IF p_slot_1 IS NULL OR p_slot_2 IS NULL OR p_slot_3 IS NULL
     OR least(p_slot_1,p_slot_2,p_slot_3) < now() OR greatest(p_slot_1,p_slot_2,p_slot_3) > now() + interval '180 days'
     OR length(coalesce(p_timezone,'')) > 64 THEN
    RAISE EXCEPTION 'Invalid time slots';
  END IF;
  UPDATE public.demo_requests
     SET preferred_slot_1 = p_slot_1, preferred_slot_2 = p_slot_2, preferred_slot_3 = p_slot_3, timezone = p_timezone
   WHERE id = p_id
     AND created_at > now() - interval '1 hour'
     AND preferred_slot_1 IS NULL AND preferred_slot_2 IS NULL AND preferred_slot_3 IS NULL
     AND confirmed_slot IS NULL
     AND status = 'new';
  IF NOT FOUND THEN RAISE EXCEPTION 'This request can no longer be updated' USING ERRCODE = '42501'; END IF;
END; $function$;