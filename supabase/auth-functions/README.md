# Dedicated Auth Edge functions

This directory contains Edge source for the dedicated RedApple Auth project
`ezevdupejriywcwqaskl`. It is separate from `supabase/functions` and the root
`supabase/config.toml`, which govern the shared control project. Keep Auth
functions outside that project's automatic bulk deployment and exact-source
release allowlist.

## pandora-mcp-legacy-auth

Deploy this function explicitly to project `ezevdupejriywcwqaskl`, with slug
`pandora-mcp-legacy-auth`. Read the following four files from the same reviewed,
full GitHub commit SHA in `besfeng23/pandoras-box`:

- `supabase/auth-functions/pandora-mcp-legacy-auth/index.ts`
- `supabase/auth-functions/pandora-mcp-legacy-auth/bridge-core.mjs`
- `supabase/auth-functions/pandora-mcp-legacy-auth/identity-policy.mjs`
- `supabase/auth-functions/pandora-mcp-legacy-auth/deno.json`

Preserve their relative names in the deployment bundle, use `index.ts` as the
entrypoint, and set deployment metadata `verify_jwt` to `false`. The function
verifies the production Vercel workload JWT itself before any privileged read;
the Supabase user-JWT gateway cannot validate that workload token. All four
files belong to the release artifact even though the entrypoint has no import
map dependency.

Apply the corresponding reviewed schema changes from `supabase/auth-migrations`
to the same dedicated project. The bridge requires an explicit active identity
binding and current active membership. It obtains its service credential only
from built-in Supabase environment variables, and fails closed if its configured
Supabase origin is not the pinned dedicated Auth origin.

The repository's `check:supabase:types` command explicitly checks this
entrypoint. Run `node --test test/pandora-mcp-legacy-auth-edge.test.js` for the
request, identity, revocation, and deployment-boundary tests. After deployment,
verify the provider's project, function slug, JWT setting, and deployed source
against the reviewed commit before enabling the gateway's migration path.
