# External lead routing

Use an existing Pitch company owner login. In Settings → API Keys, create a dedicated key for each website, Facebook Lead Ads, or Google Ads integration. Open **Configure routing**, select the source and one or more active sales reps, and save. With one rep, that rep receives every eligible lead. With several reps, one receives each lead in rotation. Reps with explicit location assignments only receive leads for those locations. With no eligible rep, the lead stays unassigned and the existing admin notification path is used.

## Forward a lead

The source system or automation connector sends a server-to-server POST to the External Lead Webhook URL shown in Pitch. Store the key in the website backend or connector credentials. Keep it out of public website JavaScript.

Headers: `Content-Type: application/json` and `x-api-key: <connection key>`.

```json
{
  "external_event_id": "source-submission-123",
  "location_code": "EC",
  "lead": {
    "first_name": "Jordan",
    "last_name": "Smith",
    "phone": "5615550130",
    "email": "jordan@example.com",
    "message": "I'd like a roof replacement estimate."
  }
}
```

- **Website:** use the form submission ID from the website or WordPress form plugin.
- **Facebook:** in the automation connector, authenticate with the Facebook Page, trigger on a Meta Lead Ads submission, and map the Meta lead ID and form fields. The connector must have access to retrieve the lead.
- **Google:** use a connector that receives Google Ads lead forms, then map Google's lead ID and form fields. Google's native webhook sends a different payload and must pass through a connector that verifies Google's key and normalizes the fields.

Use the same event ID when retrying a submission. A duplicate request on the same key returns the existing lead without advancing the rep rotation. For a website, send the location code when the form is location-specific. For a source with leads that lack a phone number, make the phone field required in that form.

Existing unconfigured keys keep their legacy payload support. Enable source routing after the sender has been updated to provide an event ID. A successful response contains the created lead ID and the primary assignee, or null if unassigned. Provider account authorization happens inside the forwarding connector. Pitch stores the integration key hash and uses the key's company binding for ingestion.

## Deployment and acceptance

Apply the migration before deploying the webhook and UI. Use a test company and test submissions from each source. Verify rotation across two reps, location restrictions, an inactive or removed rep, an empty pool, a rep denied access to configure routing, a key tied to a different company, and a redelivered event. Check that appointment handling still works for an existing website integration. Native OAuth or a direct Facebook or Google webhook is outside this forwarding setup.
