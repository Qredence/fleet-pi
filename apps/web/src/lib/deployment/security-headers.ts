/**
 * Global HTTP security headers applied to every response served by the Worker.
 * Security best practice: enforce CSP, clickjacking protection, MIME-sniffing
 * protection, and strict referrer/permissions policies at the server boundary
 * while preserving streaming response bodies and multi-value Set-Cookie headers.
 */

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self' https://*.posthog.com https://*.i.posthog.com https://b.qredence.ai",
].join("; ")

const PERMISSIONS_POLICY =
  "camera=(), microphone=(), geolocation=(), payment=(), usb=()"

export const SECURITY_RESPONSE_HEADERS: ReadonlyArray<
  readonly [string, string]
> = [
  ["Content-Security-Policy", CONTENT_SECURITY_POLICY],
  ["X-Content-Type-Options", "nosniff"],
  ["X-Frame-Options", "DENY"],
  ["Referrer-Policy", "strict-origin-when-cross-origin"],
  ["Permissions-Policy", PERMISSIONS_POLICY],
]

export function withSecurityHeaders(
  request: Request,
  response: Response
): Response {
  const headers = new Headers(response.headers)
  for (const [name, value] of SECURITY_RESPONSE_HEADERS) {
    if (!headers.has(name)) {
      headers.set(name, value)
    }
  }

  const { pathname, protocol } = new URL(request.url)
  if (protocol === "https:" && !headers.has("strict-transport-security")) {
    headers.set("Strict-Transport-Security", "max-age=31536000")
  }
  if (pathname.startsWith("/api/") && !headers.has("cache-control")) {
    headers.set("Cache-Control", "no-store")
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}
