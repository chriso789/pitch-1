import { createClient } from "npm:@supabase/supabase-js@2.49.1";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-api-key, x-pitch-tenant',
};

interface LeadPayload {
  first_name: string;
  last_name?: string;
  email?: string;
  phone: string;
  address?: string;
  city?: string;
  state?: string;
  zip?: string;
  message?: string;
  lead_source?: string;
  source_url?: string;
  appointment_requested?: string;
  appointment_date?: string;
  appointment_time?: string;
  appointment_notes?: string;
  service_type?: string;
  custom_fields?: Record<string, unknown>;
  location_code?: string;
  location_id?: string;
}

interface ExternalLeadRequest {
  api_key: string;
  lead: LeadPayload;
  location_code?: string;
  expected_tenant_id?: string;
  external_event_id?: string;
}

// Hash API key for comparison
async function hashApiKey(key: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(key);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

// Normalize phone number
function normalizePhone(phone: string): string {
  return phone.replace(/\D/g, '').slice(-10);
}

// Parse appointment date and time into a Date object
function parseAppointmentDateTime(date?: string, time?: string): Date {
  if (!date) {
    // Default to tomorrow at 10am
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(10, 0, 0, 0);
    return tomorrow;
  }
  
  const appointmentDate = new Date(date);
  
  if (time) {
    // Try to parse time like "10:00 AM", "2:30 PM", "14:00", etc.
    const timeMatch = time.match(/(\d{1,2}):?(\d{2})?\s*(am|pm)?/i);
    if (timeMatch) {
      let hours = parseInt(timeMatch[1], 10);
      const minutes = parseInt(timeMatch[2] || "0", 10);
      const ampm = timeMatch[3]?.toLowerCase();
      
      if (ampm === "pm" && hours < 12) hours += 12;
      if (ampm === "am" && hours === 12) hours = 0;
      
      appointmentDate.setHours(hours, minutes, 0, 0);
    }
  } else {
    appointmentDate.setHours(10, 0, 0, 0);
  }
  
  return appointmentDate;
}

Deno.serve(async (req: Request) => {
  console.log('[external-lead-webhook] Request received');
  
  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  if (req.method !== 'POST') return new Response(null, { status: 405, headers: corsHeaders });

  // Handle comma-separated IPs from Cloudflare - take only the first one
  const rawClientIp = req.headers.get('x-forwarded-for') || req.headers.get('cf-connecting-ip') || 'unknown';
  const clientIp = rawClientIp.split(',')[0].trim();
  const userAgent = req.headers.get('user-agent') || 'unknown';

  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    );

    const body: ExternalLeadRequest = await req.json();
    const { lead } = body;
    const api_key = req.headers.get('x-api-key') || body.api_key;
    const externalId = typeof body.external_event_id === 'string' ? body.external_event_id.trim() : null;

    // Validate required fields - only first_name and phone are truly required
    if (typeof api_key !== 'string' || !api_key) {
      return new Response(
        JSON.stringify({ success: false, error: 'API key is required' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (typeof lead?.first_name !== 'string' || !lead.first_name.trim() ||
        typeof lead.phone !== 'string' || normalizePhone(lead.phone).length !== 10 ||
        (externalId !== null && (!externalId || externalId.length > 200))) {
      return new Response(
        JSON.stringify({ success: false, error: 'A first name and 10-digit phone are required. Event IDs must be 1–200 characters.' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Hash the API key and lookup
    const keyHash = await hashApiKey(api_key);
    const keyPrefix = api_key.substring(0, 8);

    console.log('[external-lead-webhook] Looking up API key:', keyPrefix);

    const { data: apiKeyRecord, error: keyError } = await supabase
      .from('company_api_keys')
      .select('id, tenant_id, permissions, rate_limit_per_hour, allowed_ips, usage_count, lead_intake_source')
      .eq('api_key_hash', keyHash)
      .eq('is_active', true)
      .is('revoked_at', null)
      .single();

    if (keyError || !apiKeyRecord || !apiKeyRecord.permissions?.includes('lead_submission')) {
      console.error('[external-lead-webhook] Invalid API key:', keyPrefix);
      return new Response(
        JSON.stringify({ success: false, error: 'Invalid or expired API key' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Check rate limit (simple hourly check)
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const { count: recentSubmissions } = await supabase
      .from('external_lead_submissions')
      .select('id', { count: 'exact', head: true })
      .eq('api_key_id', apiKeyRecord.id)
      .gte('created_at', oneHourAgo);

    if ((recentSubmissions || 0) >= apiKeyRecord.rate_limit_per_hour) {
      console.error('[external-lead-webhook] Rate limit exceeded for key:', keyPrefix);
      return new Response(
        JSON.stringify({ success: false, error: 'Rate limit exceeded. Try again later.' }),
        { status: 429, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Check IP allowlist if configured
    if (apiKeyRecord.allowed_ips && apiKeyRecord.allowed_ips.length > 0) {
      if (!apiKeyRecord.allowed_ips.includes(clientIp)) {
        console.error('[external-lead-webhook] IP not in allowlist:', clientIp);
        return new Response(
          JSON.stringify({ success: false, error: 'IP address not authorized' }),
          { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
    }

    const tenantId = apiKeyRecord.tenant_id;
    const source = apiKeyRecord.lead_intake_source ?? lead.lead_source ?? 'website_form';
    if (apiKeyRecord.lead_intake_source && !externalId) {
      return new Response(JSON.stringify({ success: false, error: 'external_event_id is required for this connection' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    // Tenant guardrail: if caller passed expected_tenant_id, reject mismatch
    if (body.expected_tenant_id && body.expected_tenant_id !== tenantId) {
      console.error('[external-lead-webhook] expected_tenant_id mismatch. expected=', body.expected_tenant_id, 'actual=', tenantId);
      return new Response(
        JSON.stringify({
          success: false,
          error: 'API key tenant mismatch',
          expected_tenant_id: body.expected_tenant_id,
          actual_tenant_id: tenantId,
        }),
        { status: 409, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Resolve location_code -> location_id (top-level wins, then custom_fields)
    const rawLocCode =
      (body.location_code as string | undefined) ||
      (lead.location_code as string | undefined) ||
      (lead.custom_fields?.location_code as string | undefined) ||
      (lead.custom_fields?.location as string | undefined);
    const locationCode = rawLocCode ? String(rawLocCode).trim().toUpperCase().replace(/[^A-Z0-9]/g, '') : null;
    let locationId: string | null = (lead.location_id as string | undefined) ?? null;
    if (!locationId && locationCode) {
      // Accept common synonyms
      const codeCandidates = [locationCode];
      if (locationCode === 'WESTCOAST' || locationCode === 'WEST') codeCandidates.push('WC');
      if (locationCode === 'EASTCOAST' || locationCode === 'EAST') codeCandidates.push('EC');
      const { data: locRow } = await supabase
        .from('locations')
        .select('id, location_code')
        .eq('tenant_id', tenantId)
        .eq('is_active', true)
        .in('location_code', codeCandidates)
        .limit(1)
        .maybeSingle();
      if (locRow) {
        locationId = locRow.id;
        console.log('[external-lead-webhook] Resolved location_code', locationCode, '->', locationId);
      } else {
        console.warn('[external-lead-webhook] Unknown location_code for tenant:', locationCode);
      }
    }

    if (locationId) {
      const { data: location } = await supabase.from('locations').select('id')
        .eq('id', locationId).eq('tenant_id', tenantId).eq('is_active', true).maybeSingle();
      if (!location) return new Response(JSON.stringify({ success: false, error: 'Invalid company location' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    } else if (locationCode) {
      return new Response(JSON.stringify({ success: false, error: 'Unknown company location code' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    // Retry-tolerant contact lookup helper
    async function lookupExistingContact(): Promise<{
      id: string;
      first_name: string;
      last_name: string;
      email: string | null;
      phone: string;
      assigned_to: string | null;
    } | null> {
      const normalizedPhone = normalizePhone(lead.phone);

      const { data: phoneMatch } = await supabase
        .from('contacts')
        .select('id, first_name, last_name, email, phone, assigned_to')
        .eq('tenant_id', tenantId)
        .eq('is_deleted', false)
        .or(`phone.ilike.%${normalizedPhone}`)
        .limit(1)
        .maybeSingle();

      if (phoneMatch) return phoneMatch;

      if (lead.email) {
        const { data: emailMatch } = await supabase
          .from('contacts')
          .select('id, first_name, last_name, email, phone, assigned_to')
          .eq('tenant_id', tenantId)
          .eq('is_deleted', false)
          .ilike('email', lead.email)
          .limit(1)
          .maybeSingle();

        if (emailMatch) return emailMatch;
      }

      return null;
    }

    let existingContact = await lookupExistingContact();

    let contactId: string;
    let pipelineEntryId: string | null = null;
    let appointmentId: string | null = null;
    let isDuplicate = false;

    if (existingContact) {
      // Use existing contact
      contactId = existingContact.id;
      isDuplicate = true;
      console.log('[external-lead-webhook] Found existing contact:', contactId);

      // Backfill location_id on the existing contact if we resolved one and it's empty
      if (locationId) {
        await supabase
          .from('contacts')
          .update({ location_id: locationId })
          .eq('id', contactId)
          .is('location_id', null);
      }
    } else {
      // Create new contact with correct column names
      // Only include fields that have values - dismiss missing optional fields
      const contactData: Record<string, unknown> = {
        tenant_id: tenantId,
        first_name: lead.first_name,
        last_name: lead.last_name || '',
        phone: lead.phone,
        lead_source: source,
        lead_status: 'new',
      };

      // Add optional fields only if provided
      if (lead.email) contactData.email = lead.email;
      if (lead.address) contactData.address_street = lead.address;
      if (lead.city) contactData.address_city = lead.city;
      if (lead.state) contactData.address_state = lead.state;
      if (lead.zip) contactData.address_zip = lead.zip;
      if (lead.message) contactData.notes = lead.message;
      if (lead.custom_fields) contactData.metadata = lead.custom_fields;
      if (locationId) contactData.location_id = locationId;

      // CLJ retry loop: contacts.trigger assigns a tenant-scoped contact_number
      // that can race under concurrency. If we hit uniq_contacts_tenant_clj,
      // re-lookup the contact that won and use it instead of failing.
      const maxAttempts = 3;
      let contactError: { code?: string; message: string } | null = null;

      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        contactError = null;
        const { data: newContact, error: insertError } = await supabase
          .from('contacts')
          .insert(contactData)
          .select('id')
          .single();

        if (!insertError) {
          contactId = newContact.id;
          console.log('[external-lead-webhook] Created new contact:', contactId);
          break;
        }

        contactError = insertError;
        console.warn(`[external-lead-webhook] Contact insert attempt ${attempt} failed:`, insertError);

        // Postgres unique violation (e.g., uniq_contacts_tenant_clj) -> retry after re-lookup
        if (insertError.code === '23505') {
          const winner = await lookupExistingContact();
          if (winner) {
            existingContact = winner;
            contactId = winner.id;
            isDuplicate = true;
            console.log('[external-lead-webhook] CLJ collision resolved; using existing contact:', contactId);
            break;
          }
          // If we can't find the winner yet, small backoff before retry
          if (attempt < maxAttempts) {
            await new Promise((resolve) => setTimeout(resolve, 150 * attempt));
          }
        } else {
          // Non-retryable error
          break;
        }
      }

      if (!contactId) {
        console.error('[external-lead-webhook] Error creating contact after retries:', contactError);
        throw new Error('Failed to create contact');
      }

      // If we resolved an existing contact after a CLJ collision, apply the same
      // backfill updates we would have applied in the "existing contact" branch.
      if (isDuplicate && existingContact) {
        if (locationId) {
          await supabase
            .from('contacts')
            .update({ location_id: locationId })
            .eq('id', contactId)
            .is('location_id', null);
        }
      }
    }


    const { data: routed, error: pipelineError } = await supabase.rpc('create_routed_external_lead', {
      p_key_id: apiKeyRecord.id,
      p_contact_id: contactId,
      p_location_id: locationId,
      p_name: [lead.first_name, lead.last_name].filter(Boolean).join(' '),
      p_notes: lead.message ?? null,
      p_source: source,
      p_external_id: externalId,
      p_metadata: { source_url: lead.source_url, external_submission: true, service_type: lead.service_type }
    });
    if (pipelineError || !routed?.id) {
      console.error('[external-lead-webhook] Pipeline creation failed:', pipelineError?.code);
      throw new Error('Failed to create lead');
    }

    pipelineEntryId = routed.id;
    const defaultAssigneeId = routed.assigned_to;
    if (routed.duplicate) {
      return new Response(JSON.stringify({ success: true, data: {
        lead_id: pipelineEntryId, contact_id: routed.contact_id, lead_number: routed.lead_number,
        assigned_to: defaultAssigneeId, is_duplicate: true
      } }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    if (defaultAssigneeId) {
      await supabase.from('contacts').update({ assigned_to: defaultAssigneeId })
        .eq('id', contactId).eq('tenant_id', tenantId).is('assigned_to', null);
    }

    // Create appointment if requested - support both appointment_requested and appointment_date/time
    if (lead.appointment_requested || lead.appointment_date) {
      try {
        let appointmentDate: Date;
        
        if (lead.appointment_requested) {
          // Direct datetime string
          appointmentDate = new Date(lead.appointment_requested);
        } else {
          // Parse from date + time fields
          appointmentDate = parseAppointmentDateTime(lead.appointment_date, lead.appointment_time);
        }
        
        const appointmentEnd = new Date(appointmentDate.getTime() + 60 * 60 * 1000); // 1 hour

        // Build appointment title with service type if provided
        const serviceType = lead.service_type || 'Consultation';
        const contactName = `${lead.first_name} ${lead.last_name || ''}`.trim();

        const appointmentData: Record<string, unknown> = {
          tenant_id: tenantId,
          contact_id: contactId,
          title: `${serviceType} - ${contactName}`,
          appointment_type: lead.service_type?.toLowerCase().replace(/\s+/g, '_') || 'consultation',
          scheduled_start: appointmentDate.toISOString(),
          scheduled_end: appointmentEnd.toISOString(),
          status: 'pending'
        };
        
        // Build notes from appointment_notes and message
        const notesParts = [
          lead.appointment_notes,
          lead.message,
          'Requested via website form.'
        ].filter(Boolean);
        appointmentData.notes = notesParts.join('\n\n');
        
        // Build address if provided
        const addressParts = [lead.address, lead.city, lead.state, lead.zip].filter(Boolean);
        if (addressParts.length > 0) {
          appointmentData.address = addressParts.join(', ');
        }
        
        // Assign appointment to default assignee
        if (defaultAssigneeId) {
          appointmentData.assigned_to = defaultAssigneeId;
        }


        const { data: appointment, error: apptError } = await supabase
          .from('appointments')
          .insert(appointmentData)
          .select('id')
          .single();

        if (apptError) {
          console.error('[external-lead-webhook] Error creating appointment:', apptError);
        } else {
          appointmentId = appointment.id;
          console.log('[external-lead-webhook] Created appointment:', appointmentId);
        }
      } catch (dateError) {
        console.error('[external-lead-webhook] Invalid appointment date:', lead.appointment_requested || lead.appointment_date, dateError);
      }
    }

    // Log the submission
    const { error: submissionError } = await supabase
      .from('external_lead_submissions')
      .insert({
        tenant_id: tenantId,
        api_key_id: apiKeyRecord.id,
        contact_id: contactId,
        pipeline_entry_id: pipelineEntryId,
        appointment_id: appointmentId,
        raw_payload: { lead, external_event_id: externalId },
        lead_source: source,
        source_url: lead.source_url,
        ip_address: clientIp,
        user_agent: userAgent,
        processing_status: 'processed',
        processed_at: new Date().toISOString()
      });

    if (submissionError) {
      console.error('[external-lead-webhook] Error logging submission:', submissionError);
    }

    // Update API key usage count
    await supabase
      .from('company_api_keys')
      .update({ 
        last_used_at: new Date().toISOString(),
        usage_count: (apiKeyRecord.usage_count || 0) + 1
      })
      .eq('id', apiKeyRecord.id);

    // Create notification for assigned user or admins
    const notifyUserIds: string[] = [];
    
    if (defaultAssigneeId) {
      notifyUserIds.push(defaultAssigneeId);
    } else {
      // Fallback: notify admins if no default assignee
      const { data: adminUsers } = await supabase
        .from('profiles')
        .select('id')
        .eq('tenant_id', tenantId)
        .in('role', ['owner', 'office_admin', 'sales_manager'])
        .limit(5);
      
      if (adminUsers) {
        notifyUserIds.push(...adminUsers.map(u => u.id));
      }
    }

    if (notifyUserIds.length > 0) {
      const notifications = notifyUserIds.map(userId => ({
        tenant_id: tenantId,
        user_id: userId,
        type: 'new_lead',
        title: 'New External Lead',
        message: `${lead.first_name} ${lead.last_name || ''} submitted a lead via ${source}.`,
        metadata: {
          contact_id: contactId,
          pipeline_entry_id: pipelineEntryId,
          lead_source: source
        }
      }));

      await supabase.from('notifications').insert(notifications);
    }

    console.log('[external-lead-webhook] Lead processed successfully');

    return new Response(
      JSON.stringify({
        success: true,
        data: {
          lead_id: pipelineEntryId,
          contact_id: contactId,
          appointment_id: appointmentId,
          is_duplicate: isDuplicate,
          lead_number: routed.lead_number,
          assigned_to: defaultAssigneeId || null
        }
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );

  } catch (error) {
    console.error('[external-lead-webhook] Error:', error);
    return new Response(
      JSON.stringify({ 
        success: false, 
        error: error instanceof Error ? error.message : 'Internal server error' 
      }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
