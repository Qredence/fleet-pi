import { describe, expect, it } from "vitest"

import { withSecurityHeaders } from "../security-headers"

describe("withSecurityHeaders", () => {
  it("attaches CSP and standard security headers to HTML responses", () => {
    const request = new Request("https://pi.qredence.ai/")
    const response = withSecurityHeaders(
      request,
      new Response("<html></html>", {
        headers: { "Content-Type": "text/html" },
      })
    )

    expect(response.headers.get("content-security-policy")).toContain(
      "frame-ancestors 'none'"
    )
    expect(response.headers.get("x-frame-options")).toBe("DENY")
    expect(response.headers.get("x-content-type-options")).toBe("nosniff")
    expect(response.headers.get("referrer-policy")).toBe(
      "strict-origin-when-cross-origin"
    )
    expect(response.headers.get("permissions-policy")).toContain("camera=()")
    expect(response.headers.get("strict-transport-security")).toBe(
      "max-age=31536000"
    )
    expect(response.headers.get("cache-control")).toBeNull()

    const localResponse = withSecurityHeaders(
      new Request("http://localhost:3000/"),
      new Response("<html></html>")
    )
    expect(localResponse.headers.get("strict-transport-security")).toBeNull()
  })

  it("sets Cache-Control: no-store on /api/* responses without clobbering existing values", () => {
    const apiDefault = withSecurityHeaders(
      new Request("https://pi.qredence.ai/api/chat/settings"),
      Response.json({ ok: true })
    )
    expect(apiDefault.headers.get("cache-control")).toBe("no-store")

    const apiCustom = withSecurityHeaders(
      new Request("https://pi.qredence.ai/api/chat"),
      new Response("", { headers: { "Cache-Control": "no-cache" } })
    )
    expect(apiCustom.headers.get("cache-control")).toBe("no-cache")
  })

  it("preserves multiple Set-Cookie headers", () => {
    const headers = new Headers()
    headers.append("Set-Cookie", "a=1; Path=/; HttpOnly")
    headers.append("Set-Cookie", "b=2; Path=/; HttpOnly")
    const response = withSecurityHeaders(
      new Request("https://pi.qredence.ai/api/auth/callback/google"),
      new Response(null, { status: 302, headers })
    )

    expect(response.headers.getSetCookie()).toEqual([
      "a=1; Path=/; HttpOnly",
      "b=2; Path=/; HttpOnly",
    ])
  })
})
