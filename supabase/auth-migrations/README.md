# Dedicated Pandora MCP Auth migrations

Apply these migrations only to the verified dedicated Auth project
`ezevdupejriywcwqaskl`. They are deliberately outside `supabase/migrations`,
which belongs to the shared control project's existing integration.

The legacy ChatGPT bridge authenticates the exact production Vercel workload
and the existing legacy OAuth session. An administrator must establish an
explicit account binding after verifying both identities. Runtime email
matching, automatic account creation, role copying, and token minting are not
supported. The current membership and current user's status are checked on
every request.

The binding table defaults to disabled and grants no access to anonymous or
authenticated API callers. The table grants the Edge Function's service role
SELECT only. Removing the current membership cascades its binding; disabling a
binding immediately denies the migration path. The current issuer's normal
authentication remains independent.

Release order: verify the exact source and negative tests, apply the migration,
deploy the authenticated Edge Function to the dedicated Auth project, insert
only the owner-approved verified binding, and set the production-only gateway
flag `PANDORA_MCP_LEGACY_CHATGPT_BRIDGE_ENABLED=true` on the reviewed candidate.
An absent or differently valued flag keeps the bridge disabled. Confirm both
existing and current ChatGPT apps. The dedicated issuer's OAuth metadata and
authentication path remain unchanged.

Rollback: disable the affected binding immediately and restore the prior
gateway deployment. Also remove the gateway feature flag for future builds;
Vercel environment changes do not alter an existing deployment's snapshot.
Retain migration and incident evidence;
do not delete users, clients, sessions, or stored Memory as part of rollback.
