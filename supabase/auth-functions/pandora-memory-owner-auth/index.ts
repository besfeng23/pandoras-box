import { createRemoteJWKSet, decodeJwt, jwtVerify } from "npm:jose@5.10.0";
import { assertProductionVercelClaims } from "./identity-policy.mjs";
import { BridgeError } from "./legacy-bridge-core.mjs";
import { createOwnerAuthHandler } from "./owner-core.mjs";

const EXPECTED_AUDIENCE = "https://vercel.com/mbanatao";
const jwksByIssuer = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function trustedIssuer(token: string): string {
  const decoded = decodeJwt(token);
  if (typeof decoded.iss !== "string") throw new Error("missing issuer");
  const issuer = new URL(decoded.iss);
  const segments = issuer.pathname.split("/").filter(Boolean);
  if (issuer.protocol !== "https:" || issuer.hostname !== "oidc.vercel.com"
    || issuer.port || issuer.username || issuer.password || issuer.search || issuer.hash
    || segments.length > 1 || (segments.length === 1 && segments[0] !== "mbanatao")) {
    throw new Error("untrusted issuer");
  }
  issuer.pathname = segments.length === 1 ? `/${segments[0]}` : "";
  return issuer.toString().replace(/\/$/, "");
}

async function verifyVercelToken(token: string): Promise<void> {
  const issuer = trustedIssuer(token);
  let jwks = jwksByIssuer.get(issuer);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks`), {
      timeoutDuration: 4000,
      cooldownDuration: 30000,
      cacheMaxAge: 600000,
    });
    jwksByIssuer.set(issuer, jwks);
  }
  try {
    const { payload } = await jwtVerify(token, jwks, {
      issuer,
      audience: EXPECTED_AUDIENCE,
      requiredClaims: ["exp", "iat"],
    });
    const audiences = typeof payload.aud === "string" ? [payload.aud] : payload.aud;
    assertProductionVercelClaims(payload, audiences);
  } catch (error) {
    if (error instanceof TypeError || (error instanceof Error && "code" in error && error.code === "ERR_JWKS_TIMEOUT")) {
      throw new BridgeError(503, "verification_unavailable");
    }
    throw error;
  }
}

function serviceRoleKey(): string | undefined {
  const modernKeys = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (modernKeys) {
    try {
      const parsed = JSON.parse(modernKeys) as Record<string, unknown>;
      if (typeof parsed.default === "string" && parsed.default.length > 0) return parsed.default;
    } catch {
      // The only fallback is Supabase's built-in server-side service key.
    }
  }
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? undefined;
}

Deno.serve(createOwnerAuthHandler({
  verifyWorkload: verifyVercelToken,
  getServiceConfig: () => ({
    supabaseUrl: Deno.env.get("SUPABASE_URL"),
    key: serviceRoleKey(),
  }),
}));
