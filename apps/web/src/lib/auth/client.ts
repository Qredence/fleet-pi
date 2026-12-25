import { createAuthClient as createNeonAuthClient } from "@neondatabase/auth"
import { BetterAuthReactAdapter } from "@neondatabase/auth/react/adapters"
import { createAuthClient as createBetterAuthClient } from "better-auth/react"

import {
  isNeonManagedAuthClientEnabled,
  resolveClientNeonAuthUrl,
} from "@/lib/auth/auth-mode"

type BetterAuthReactClient = ReturnType<typeof createBetterAuthClient>

type NeonAuthTokenClient = BetterAuthReactClient & {
  token: () => Promise<{
    data?: {
      token?: string
      session?: { token?: string } | null
    } | null
    error?: unknown
  }>
}

type GetChatAuthBearerTokenOptions = {
  forceRefresh?: boolean
}

type CachedBearer = {
  token: string
  expiresAtMs: number
}

/** Refresh a bit before JWT `exp` to avoid edge expiry on slow requests. */
const BEARER_EXPIRY_SKEW_MS = 60_000
/** Minimum remaining lifetime for a freshly returned direct `/token` JWT. */
const BEARER_MIN_DIRECT_LIFETIME_MS = 5_000
/** Fallback TTL when the JWT payload has no usable `exp`. */
const BEARER_DEFAULT_TTL_MS = 4 * 60_000

let cachedBearer: CachedBearer | null = null
let inFlightBearer: Promise<string | null> | null = null

/**
 * Neon Auth's React adapter mirrors Better Auth's client surface
 * (`useSession`, `signIn`, `token`, …). Cast once at this boundary rather
 * than forcing a union through every consumer.
 *
 * Prefer `authClient.token()` (JWT plugin) for bearer minting. Do not call
 * `getJWTToken()` on this client — `createAuthClient()` returns the adapter
 * API only, and Better Auth proxies `getJWTToken` to a 404 path.
 */
function createFleetAuthClient(): BetterAuthReactClient {
  if (isNeonManagedAuthClientEnabled()) {
    return createNeonAuthClient(resolveClientNeonAuthUrl(), {
      adapter: BetterAuthReactAdapter({
        // Required when minting through the same-origin `/api/auth` proxy
        // (and previously for cross-origin neonauth hosts).
        fetchOptions: { credentials: "include" },
      }),
    })
  }

  return createBetterAuthClient()
}

export const authClient = createFleetAuthClient()

function readJwtExpiryMs(token: string): number | null {
  try {
    const payloadPart = token.split(".")[1]
    if (!payloadPart) return null
    const normalized = payloadPart.replace(/-/g, "+").replace(/_/g, "/")
    const padded = normalized.padEnd(
      normalized.length + ((4 - (normalized.length % 4)) % 4),
      "="
    )
    const payload = JSON.parse(atob(padded)) as { exp?: unknown }
    return typeof payload.exp === "number" ? payload.exp * 1000 : null
  } catch {
    return null
  }
}

function cacheBearerToken(token: string): string {
  const expMs = readJwtExpiryMs(token)
  const expiresAtMs = expMs
    ? Math.max(Date.now() + 1_000, expMs - BEARER_EXPIRY_SKEW_MS)
    : Date.now() + BEARER_DEFAULT_TTL_MS
  cachedBearer = { token, expiresAtMs }
  return token
}

function getCachedBearerToken(): string | null {
  if (!cachedBearer) return null
  if (Date.now() >= cachedBearer.expiresAtMs) {
    cachedBearer = null
    return null
  }
  return cachedBearer.token
}

/** Clears the in-memory bearer cache (e.g. after a 401 so the next call remints). */
export function clearChatAuthBearerTokenCache() {
  cachedBearer = null
  inFlightBearer = null
}

function isJwtLike(value: unknown): value is string {
  if (typeof value !== "string") return false
  const parts = value.split(".")
  return (
    parts.length === 3 &&
    parts[0].length > 0 &&
    parts[1].length > 0 &&
    parts[2].length > 0
  )
}

function isJwtExpiredSoon(token: string, skewMs: number): boolean {
  const expMs = readJwtExpiryMs(token)
  if (expMs === null) return false
  return Date.now() >= expMs - skewMs
}

function extractBearerFromTokenResponse(data: unknown): string | null {
  if (!data || typeof data !== "object") return null
  const record = data as {
    token?: unknown
    session?: { token?: unknown } | null
  }
  if (
    isJwtLike(record.token) &&
    !isJwtExpiredSoon(record.token, BEARER_MIN_DIRECT_LIFETIME_MS)
  ) {
    return record.token
  }
  // `@neondatabase/auth` maps `/token` onto its `getSession` cache hook, so
  // once `useSession()` populates the cache, `authClient.token()` returns the
  // `{ session: { token: "<jwt>" }, user }` shape instead of `{ token }`.
  if (
    isJwtLike(record.session?.token) &&
    !isJwtExpiredSoon(record.session.token, BEARER_EXPIRY_SKEW_MS)
  ) {
    return record.session.token
  }
  return null
}

async function fetchFreshNeonAuthBearerToken(): Promise<string | null> {
  const authUrl = resolveClientNeonAuthUrl().replace(/\/+$/, "")
  if (!authUrl || typeof fetch !== "function") {
    return null
  }

  try {
    const response = await fetch(`${authUrl}/token`, {
      method: "GET",
      credentials: "include",
    })
    if (!response.ok) {
      return null
    }

    const headerJwt = response.headers.get("set-auth-jwt")
    if (
      isJwtLike(headerJwt) &&
      !isJwtExpiredSoon(headerJwt, BEARER_MIN_DIRECT_LIFETIME_MS)
    ) {
      return cacheBearerToken(headerJwt)
    }

    const body = (await response.json().catch(() => null)) as unknown
    const token = extractBearerFromTokenResponse(body)
    return token ? cacheBearerToken(token) : null
  } catch {
    return null
  }
}

async function mintChatAuthBearerToken(
  forceRefresh: boolean
): Promise<string | null> {
  if (forceRefresh) {
    return fetchFreshNeonAuthBearerToken()
  }

  try {
    const { data, error } = await (authClient as NeonAuthTokenClient).token()
    if (error) {
      return null
    }

    const token = extractBearerFromTokenResponse(data)
    if (token) {
      return cacheBearerToken(token)
    }

    // Adapter cache hit without a usable JWT (e.g. opaque session token or
    // nearly expired cached JWT): bypass adapter hooks and mint directly.
    return fetchFreshNeonAuthBearerToken()
  } catch {
    return null
  }
}

/**
 * Returns a Neon Auth JWT for chat/workspace APIs. Cookies may live on the
 * app host via `/api/auth` proxy; bearer is still required for API routes.
 * Never throws — callers must tolerate null.
 *
 * Coalesces concurrent mint calls and caches until near JWT expiry.
 */
export async function getChatAuthBearerToken(
  options?: GetChatAuthBearerTokenOptions
): Promise<string | null> {
  if (!isNeonManagedAuthClientEnabled()) {
    return null
  }

  const forceRefresh = options?.forceRefresh === true
  if (forceRefresh) {
    clearChatAuthBearerTokenCache()
  } else {
    const cached = getCachedBearerToken()
    if (cached) {
      return cached
    }

    if (inFlightBearer) {
      return inFlightBearer
    }
  }

  const mintPromise = (async () => {
    const first = await mintChatAuthBearerToken(forceRefresh)
    if (first) return first
    // One retry covers transient proxy/session races on cold loads.
    return mintChatAuthBearerToken(forceRefresh)
  })().finally(() => {
    if (inFlightBearer === mintPromise) {
      inFlightBearer = null
    }
  })

  inFlightBearer = mintPromise
  return mintPromise
}
