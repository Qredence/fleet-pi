import { parseCookies } from "better-auth/cookies"

import {
  resolveNeonAuthBaseUrl,
  resolveNeonAuthCookieSecret,
} from "@/lib/auth/auth-mode"
import { isHostedDeployment } from "@/lib/deployment/environment"

const NEON_AUTH_COOKIE_PREFIX = "__Secure-neon-auth"
const NEON_AUTH_MIDDLEWARE_HEADER = "x-neon-auth-middleware"
const MAX_AUTH_PROXY_BODY_BYTES = 64 * 1024
const ALLOWED_OAUTH_REDIRECT_ORIGINS = new Set([
  "https://accounts.google.com",
  "https://github.com",
])
const BLOCKED_HOSTED_AUTH_EXACT_PATHS = new Set([
  "sign-up/email",
  "sign-in/email",
  "forget-password",
  "request-password-reset",
  "reset-password",
])
const PROXY_REQUEST_HEADERS = [
  "user-agent",
  "authorization",
  "referer",
  "content-type",
] as const
const PROXY_RESPONSE_HEADERS = [
  "content-type",
  "content-length",
  "content-encoding",
  "transfer-encoding",
  "connection",
  "date",
  "location",
  "set-cookie",
  "set-auth-jwt",
  "set-auth-token",
  "x-neon-ret-request-id",
] as const

function validateNeonCookieSecret(secret: string) {
  if (secret.length < 32) {
    throw new Error(
      "NEON_AUTH_COOKIE_SECRET (or BETTER_AUTH_SECRET fallback) must be at least 32 characters."
    )
  }
}

function requireNeonAuthBaseUrl() {
  const baseUrl = resolveNeonAuthBaseUrl()
  if (!baseUrl) {
    throw new Error(
      "NEON_AUTH_BASE_URL (or NEON_AUTH_URL) is required for Neon Managed Auth."
    )
  }
  validateNeonCookieSecret(resolveNeonAuthCookieSecret())
  return baseUrl.replace(/\/$/, "")
}

function extractNeonAuthCookies(cookieHeader: string | null) {
  if (!cookieHeader) {
    return ""
  }

  const parsed = parseCookies(cookieHeader)
  const parts: Array<string> = []
  for (const [name, value] of parsed.entries()) {
    if (name.startsWith(NEON_AUTH_COOKIE_PREFIX)) {
      parts.push(`${name}=${value}`)
    }
  }
  return parts.join("; ")
}

function resolveRequestOrigin(request: Request) {
  // Always pin upstream Origin to the app's own request origin rather than
  // blindly forwarding an untrusted client Origin/Referer header.
  return new URL(request.url).origin
}

function isMutatingAuthMethod(method: string) {
  const normalized = method.toUpperCase()
  return (
    normalized === "POST" ||
    normalized === "PUT" ||
    normalized === "PATCH" ||
    normalized === "DELETE"
  )
}

export function isTrustedSameOriginAuthMutation(request: Request): boolean {
  const expectedOrigin = resolveRequestOrigin(request)
  const fetchSite = request.headers.get("sec-fetch-site")?.trim().toLowerCase()
  if (fetchSite && fetchSite !== "same-origin") {
    return false
  }
  const origin = request.headers.get("origin")?.trim()
  if (origin) {
    return origin === expectedOrigin
  }
  const referer = request.headers.get("referer")?.trim()
  if (referer) {
    try {
      return new URL(referer).origin === expectedOrigin
    } catch {
      return false
    }
  }
  return false
}

function buildUpstreamUrl(
  baseUrl: string,
  path: Array<string>,
  request: Request
): URL | null {
  const normalizedBase = baseUrl.replace(/\/+$/, "")
  const base = new URL(`${normalizedBase}/`)
  const joined = path.map((segment) => encodeURIComponent(segment)).join("/")
  const upstream = new URL(joined, base)
  if (
    upstream.origin !== base.origin ||
    (upstream.pathname !== normalizedBase.slice(base.origin.length) &&
      !upstream.pathname.startsWith(base.pathname))
  ) {
    return null
  }
  upstream.search = new URL(request.url).search
  return upstream
}

function prepareUpstreamHeaders(request: Request) {
  const headers = new Headers()
  for (const header of PROXY_REQUEST_HEADERS) {
    const value = request.headers.get(header)
    if (value) {
      headers.set(header, value)
    }
  }
  headers.set("Origin", resolveRequestOrigin(request))
  headers.set("Cookie", extractNeonAuthCookies(request.headers.get("cookie")))
  headers.set(NEON_AUTH_MIDDLEWARE_HEADER, "true")
  return headers
}

/**
 * Rewrite upstream Neon Auth Set-Cookie values for the app host.
 * Strip `Domain` / `Partitioned` so cookies bind to the proxy origin
 * (first-party) instead of the neonauth.* upstream host.
 */
export function rewriteNeonAuthSetCookieForAppHost(setCookie: string) {
  const parts = setCookie
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
  if (parts.length === 0) {
    return setCookie
  }

  const [nameValue, ...attributes] = parts
  const rewrittenAttributes: Array<string> = []
  let hasPath = false
  let hasSameSite = false

  for (const attribute of attributes) {
    if (/^domain=/i.test(attribute) || /^partitioned$/i.test(attribute)) {
      continue
    }
    if (/^path=/i.test(attribute)) {
      hasPath = true
    }
    if (/^samesite=/i.test(attribute)) {
      hasSameSite = true
      // Same-origin proxy: Lax is correct; None was for cross-site neonauth.
      rewrittenAttributes.push("SameSite=Lax")
      continue
    }
    rewrittenAttributes.push(attribute)
  }

  if (!hasPath) {
    rewrittenAttributes.push("Path=/")
  }
  if (!hasSameSite) {
    rewrittenAttributes.push("SameSite=Lax")
  }

  return [nameValue, ...rewrittenAttributes].join("; ")
}

function isSafeAuthRedirectLocation(
  location: string,
  requestOrigin: string,
  upstreamOrigin: string
) {
  const trimmed = location.trim()
  if (!trimmed) return false
  // Allow same-origin relative paths (reject protocol-relative `//evil.example`).
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return true
  }
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return false
    }
    return (
      parsed.origin === requestOrigin ||
      parsed.origin === upstreamOrigin ||
      ALLOWED_OAUTH_REDIRECT_ORIGINS.has(parsed.origin)
    )
  } catch {
    return false
  }
}

function prepareDownstreamHeaders(
  response: Response,
  requestOrigin: string,
  upstreamOrigin: string
) {
  const headers = new Headers()
  for (const header of PROXY_RESPONSE_HEADERS) {
    if (header === "set-cookie") {
      for (const cookie of response.headers.getSetCookie()) {
        headers.append("Set-Cookie", rewriteNeonAuthSetCookieForAppHost(cookie))
      }
      continue
    }
    const value = response.headers.get(header)
    if (!value) continue
    if (
      header === "location" &&
      !isSafeAuthRedirectLocation(value, requestOrigin, upstreamOrigin)
    ) {
      continue
    }
    headers.set(header, value)
  }
  return headers
}

function hasControlChars(value: string) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 31 || code === 127) return true
  }
  return false
}

export function isBlockedHostedAuthPath(
  segments: ReadonlyArray<string>
): boolean {
  if (!isHostedDeployment()) return false
  const joined = segments.join("/").toLowerCase()
  return (
    BLOCKED_HOSTED_AUTH_EXACT_PATHS.has(joined) ||
    joined === "organization" ||
    joined.startsWith("organization/")
  )
}

export function extractAuthProxyPath(request: Request): Array<string> | null {
  const url = new URL(request.url)
  const prefix = "/api/auth"
  const pathname = url.pathname
  if (!pathname.startsWith(prefix)) {
    return []
  }
  const remainder = pathname.slice(prefix.length).replace(/^\//, "")
  if (!remainder) {
    return []
  }
  if (remainder.includes("\\") || hasControlChars(remainder)) {
    return null
  }
  const segments = remainder.split("/").filter(Boolean)
  const decodedSegments: Array<string> = []
  for (const segment of segments) {
    let current = segment
    for (let round = 0; round < 3; round += 1) {
      if (
        current === "." ||
        current === ".." ||
        current.includes("/") ||
        current.includes("\\") ||
        hasControlChars(current)
      ) {
        return null
      }
      if (!current.includes("%")) break
      try {
        const next = decodeURIComponent(current)
        if (next === current) break
        current = next
      } catch {
        return null
      }
    }
    if (
      current.length === 0 ||
      current === "." ||
      current === ".." ||
      current.includes("/") ||
      current.includes("\\") ||
      current.includes("%") ||
      current.includes("?") ||
      current.includes("#") ||
      hasControlChars(current)
    ) {
      return null
    }
    decodedSegments.push(current)
  }
  return decodedSegments
}

async function readBoundedAuthBody(
  request: Request
): Promise<
  { ok: true; body: Uint8Array<ArrayBuffer> | undefined } | { ok: false }
> {
  if (request.method === "GET") {
    return { ok: true, body: undefined }
  }
  const declared = Number(request.headers.get("content-length"))
  if (Number.isFinite(declared) && declared > MAX_AUTH_PROXY_BODY_BYTES) {
    return { ok: false }
  }
  const reader = request.body?.getReader()
  if (!reader) {
    return { ok: true, body: undefined }
  }
  const chunks: Array<Uint8Array> = []
  let total = 0
  try {
    let next = await reader.read()
    while (!next.done) {
      total += next.value.byteLength
      if (total > MAX_AUTH_PROXY_BODY_BYTES) {
        await reader.cancel().catch(() => undefined)
        return { ok: false }
      }
      chunks.push(next.value)
      next = await reader.read()
    }
  } finally {
    reader.releaseLock()
  }
  const merged = new Uint8Array(new ArrayBuffer(total))
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { ok: true, body: merged }
}

/**
 * Framework-agnostic reverse proxy to Neon Auth (no Next.js adapter).
 * Mirrors the upstream proxy behavior of `@neondatabase/auth/next/server`
 * without importing `next/headers` or `next/server`.
 */
export async function handleNeonManagedAuthRequest(request: Request) {
  if (
    request.method !== "GET" &&
    request.method !== "POST" &&
    request.method !== "PUT" &&
    request.method !== "DELETE" &&
    request.method !== "PATCH"
  ) {
    return new Response("Method Not Allowed", { status: 405 })
  }

  if (
    isMutatingAuthMethod(request.method) &&
    !isTrustedSameOriginAuthMutation(request)
  ) {
    return Response.json(
      { error: "Cross-origin auth request rejected." },
      { status: 403 }
    )
  }

  const baseUrl = requireNeonAuthBaseUrl()
  const path = extractAuthProxyPath(request)
  if (path === null) {
    return new Response("Bad Request", { status: 400 })
  }
  if (isBlockedHostedAuthPath(path)) {
    return Response.json(
      { error: "This authentication method is disabled." },
      { status: 403 }
    )
  }
  const upstreamUrl = buildUpstreamUrl(baseUrl, path, request)
  if (!upstreamUrl) {
    return new Response("Bad Request", { status: 400 })
  }
  const headers = prepareUpstreamHeaders(request)
  const bodyResult = await readBoundedAuthBody(request)
  if (!bodyResult.ok) {
    return Response.json({ error: "Request body too large." }, { status: 413 })
  }

  try {
    // Manual redirect handling keeps OAuth 302 + Set-Cookie flows intact and
    // prevents the Worker from following arbitrary upstream redirects.
    const upstream = await fetch(upstreamUrl.toString(), {
      method: request.method,
      headers,
      body: bodyResult.body,
      redirect: "manual",
    })

    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: prepareDownstreamHeaders(
        upstream,
        resolveRequestOrigin(request),
        upstreamUrl.origin
      ),
    })
  } catch (error) {
    console.error(
      "[neon-managed-auth] Upstream auth request failed:",
      error instanceof Error ? error.message : String(error)
    )
    return Response.json(
      { error: "Authentication service unavailable." },
      { status: 502 }
    )
  }
}

type SessionPayload = {
  user?: {
    id: string
    email?: string | null
    name?: string | null
    image?: string | null
  }
  session?: {
    id: string
    userId: string
  } | null
}

export async function getNeonManagedSessionFromRequest(request: Request) {
  const baseUrl = requireNeonAuthBaseUrl()
  const sessionRequest = new Request(`${baseUrl}/get-session`, {
    method: "GET",
    headers: prepareUpstreamHeaders(request),
  })

  let response: Response
  try {
    response = await fetch(sessionRequest)
  } catch {
    return null
  }

  if (!response.ok) {
    return null
  }

  const payload = (await response.json()) as SessionPayload | null
  // Neon Auth may return HTTP 200 with a literal `null` body when signed out.
  if (!payload?.user?.id) {
    return null
  }

  return payload
}
