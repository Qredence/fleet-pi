import { createRemoteJWKSet, jwtVerify } from "jose"

import {
  isNeonManagedAuthConfigured,
  resolveNeonAuthBaseUrl,
} from "@/lib/auth/auth-mode"

export type VerifiedNeonAuthToken = {
  sub: string
  email?: string
}

let jwks: ReturnType<typeof createRemoteJWKSet> | null = null
let jwksUrl: string | null = null

function resolveJwksUrl(env: NodeJS.ProcessEnv = process.env) {
  return env.NEON_AUTH_JWKS_URL?.trim() || env.NEON_AUTH_JWKS?.trim() || ""
}

function resolveNeonAuthIssuers(
  env: NodeJS.ProcessEnv = process.env
): Array<string> {
  const configured = env.NEON_AUTH_ISSUER?.trim() || ""
  if (!configured) {
    return []
  }

  const issuers = [configured]
  const baseUrl = resolveNeonAuthBaseUrl(env)
  if (baseUrl) {
    try {
      const configuredUrl = new URL(configured)
      const baseParsed = new URL(baseUrl)
      // Managed Better Auth emits JWT `iss` as the auth endpoint origin
      // (e.g. `https://ep-….neonauth.…`), while env files and preview
      // derivation often pin `NEON_AUTH_ISSUER` to `NEON_AUTH_BASE_URL`
      // (`…/<db>/auth`). When both match, accept the exact configured value
      // and its branch-unique origin.
      if (
        configuredUrl.origin === baseParsed.origin &&
        configuredUrl.pathname.replace(/\/+$/, "") ===
          baseParsed.pathname.replace(/\/+$/, "") &&
        configuredUrl.origin !== configured
      ) {
        issuers.push(configuredUrl.origin)
      }
    } catch {
      // Keep the raw configured value so malformed URLs fail verification.
    }
  }

  return issuers
}

function getJwks(env: NodeJS.ProcessEnv = process.env) {
  const resolvedJwksUrl = resolveJwksUrl(env)
  if (!resolvedJwksUrl) {
    throw new Error("NEON_AUTH_JWKS_URL is required for JWT verification.")
  }

  if (!jwks || jwksUrl !== resolvedJwksUrl) {
    jwks = createRemoteJWKSet(new URL(resolvedJwksUrl))
    jwksUrl = resolvedJwksUrl
  }

  return jwks
}

export function parseBearerToken(request: Request) {
  const header = request.headers.get("authorization")
  if (!header?.startsWith("Bearer ")) {
    return null
  }
  const token = header.slice("Bearer ".length).trim()
  return token.length > 0 ? token : null
}

export async function verifyNeonAuthAccessToken(
  token: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<VerifiedNeonAuthToken | null> {
  if (!resolveJwksUrl(env)) {
    return null
  }

  const issuers = resolveNeonAuthIssuers(env)
  // Fail closed: Neon Managed Auth (and dual-host) must pin issuer so JWKS-only
  // tokens from unexpected issuers are rejected.
  if (isNeonManagedAuthConfigured(env) && issuers.length === 0) {
    return null
  }

  try {
    const issuerOption =
      issuers.length === 0
        ? undefined
        : issuers.length === 1
          ? issuers[0]
          : issuers
    const { payload } = await jwtVerify(token, getJwks(env), {
      issuer: issuerOption,
      audience: env.NEON_AUTH_AUDIENCE?.trim() || undefined,
    })

    const sub = typeof payload.sub === "string" ? payload.sub : null
    if (!sub) {
      return null
    }

    const email =
      typeof payload.email === "string"
        ? payload.email
        : typeof payload.user_email === "string"
          ? payload.user_email
          : undefined

    return { sub, email }
  } catch {
    return null
  }
}
