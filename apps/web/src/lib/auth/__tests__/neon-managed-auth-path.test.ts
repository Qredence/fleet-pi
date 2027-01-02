import { afterEach, describe, expect, it, vi } from "vitest"

import {
  extractAuthProxyPath,
  handleNeonManagedAuthRequest,
  isBlockedHostedAuthPath,
} from "../neon-managed-auth"

const originalDeployment = process.env.FLEET_PI_DEPLOYMENT
const originalNeonAuthBaseUrl = process.env.NEON_AUTH_BASE_URL
const originalNeonAuthCookieSecret = process.env.NEON_AUTH_COOKIE_SECRET

afterEach(() => {
  vi.unstubAllGlobals()
  if (originalDeployment === undefined) {
    delete process.env.FLEET_PI_DEPLOYMENT
  } else {
    process.env.FLEET_PI_DEPLOYMENT = originalDeployment
  }
  if (originalNeonAuthBaseUrl === undefined) {
    delete process.env.NEON_AUTH_BASE_URL
  } else {
    process.env.NEON_AUTH_BASE_URL = originalNeonAuthBaseUrl
  }
  if (originalNeonAuthCookieSecret === undefined) {
    delete process.env.NEON_AUTH_COOKIE_SECRET
  } else {
    process.env.NEON_AUTH_COOKIE_SECRET = originalNeonAuthCookieSecret
  }
})

function configureHostedAuthEnv() {
  process.env.FLEET_PI_DEPLOYMENT = "cloudflare"
  process.env.NEON_AUTH_BASE_URL =
    "https://ep-example.neonauth.aws.neon.tech/neondb/auth"
  process.env.NEON_AUTH_COOKIE_SECRET = "fixture-cookie-secret-0123456789abcdef"
}

describe("extractAuthProxyPath", () => {
  it("returns empty when URL normalization escapes /api/auth", () => {
    const request = new Request("https://app.example/api/auth/../admin/secret")
    // URL API resolves to /admin/secret before we parse.
    expect(extractAuthProxyPath(request)).toEqual([])
  })

  it("rejects percent-encoded traversal and backslashes", () => {
    expect(
      extractAuthProxyPath(
        new Request("https://app.example/api/auth/%252e%252e/admin")
      )
    ).toBeNull()
    expect(
      extractAuthProxyPath(
        new Request("https://app.example/api/auth/sign-in%2f..%2fadmin")
      )
    ).toBeNull()
    expect(
      extractAuthProxyPath(
        new Request("https://app.example/api/auth/sign-in%5cemail")
      )
    ).toBeNull()
    expect(
      extractAuthProxyPath(
        new Request("https://app.example/api/auth/%25252573ign-up/email")
      )
    ).toBeNull()
  })

  it("returns canonical decoded auth path segments", () => {
    expect(
      extractAuthProxyPath(
        new Request("https://app.example/api/auth/sign-in/social")
      )
    ).toEqual(["sign-in", "social"])
    expect(
      extractAuthProxyPath(
        new Request("https://app.example/api/auth/%73ign-up/email")
      )
    ).toEqual(["sign-up", "email"])
    expect(
      extractAuthProxyPath(
        new Request("https://app.example/api/auth/%2573ign-up/email")
      )
    ).toEqual(["sign-up", "email"])
  })
})

describe("isBlockedHostedAuthPath", () => {
  it("blocks email/password and organization paths on hosted deployments", () => {
    process.env.FLEET_PI_DEPLOYMENT = "cloudflare"
    expect(isBlockedHostedAuthPath(["sign-up", "email"])).toBe(true)
    expect(isBlockedHostedAuthPath(["sign-in", "email"])).toBe(true)
    expect(isBlockedHostedAuthPath(["forget-password"])).toBe(true)
    expect(isBlockedHostedAuthPath(["organization", "create"])).toBe(true)

    expect(isBlockedHostedAuthPath(["sign-in", "social"])).toBe(false)
    expect(isBlockedHostedAuthPath(["callback", "google"])).toBe(false)
    expect(isBlockedHostedAuthPath(["get-session"])).toBe(false)
    expect(isBlockedHostedAuthPath(["token"])).toBe(false)
  })
})

describe("handleNeonManagedAuthRequest CSRF and canonical blocklist", () => {
  it.each<{ name: string; headers: Record<string, string> }>([
    {
      name: "same-site sibling origin",
      headers: {
        origin: "https://preview.qredence.ai",
        "sec-fetch-site": "same-site",
      },
    },
    {
      name: "null origin",
      headers: { origin: "null" },
    },
    {
      name: "missing origin and referer",
      headers: {},
    },
    {
      name: "matching origin with same-site fetch metadata",
      headers: {
        origin: "https://pi.qredence.ai",
        "sec-fetch-site": "same-site",
      },
    },
    {
      name: "matching origin with cross-site fetch metadata",
      headers: {
        origin: "https://pi.qredence.ai",
        "sec-fetch-site": "cross-site",
      },
    },
  ])("rejects untrusted mutating auth POST ($name)", async ({ headers }) => {
    configureHostedAuthEnv()
    const fetchMock = vi.fn(async () => new Response("ok"))
    vi.stubGlobal("fetch", fetchMock)

    const response = await handleNeonManagedAuthRequest(
      new Request("https://pi.qredence.ai/api/auth/sign-out", {
        method: "POST",
        headers,
      })
    )

    expect(response.status).toBe(403)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("forwards trusted same-origin POSTs and cross-site OAuth callback GETs", async () => {
    configureHostedAuthEnv()
    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json({ ok: true })
    )
    vi.stubGlobal("fetch", fetchMock)

    const originPost = await handleNeonManagedAuthRequest(
      new Request("https://pi.qredence.ai/api/auth/sign-out", {
        method: "POST",
        headers: {
          origin: "https://pi.qredence.ai",
          "sec-fetch-site": "same-origin",
        },
      })
    )
    expect(originPost.status).toBe(200)
    const firstHeaders = new Headers(fetchMock.mock.calls[0]?.[1]?.headers)
    expect(firstHeaders.get("origin")).toBe("https://pi.qredence.ai")

    const refererPost = await handleNeonManagedAuthRequest(
      new Request("https://pi.qredence.ai/api/auth/sign-out", {
        method: "POST",
        headers: {
          referer: "https://pi.qredence.ai/login",
          "sec-fetch-site": "same-origin",
        },
      })
    )
    expect(refererPost.status).toBe(200)

    const oauthGet = await handleNeonManagedAuthRequest(
      new Request("https://pi.qredence.ai/api/auth/callback/google?code=123", {
        method: "GET",
        headers: { "sec-fetch-site": "cross-site" },
      })
    )
    expect(oauthGet.status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it("blocks percent-encoded hosted auth blocklist paths before calling upstream", async () => {
    configureHostedAuthEnv()
    const fetchMock = vi.fn(async () => Response.json({ ok: true }))
    vi.stubGlobal("fetch", fetchMock)

    const encoded = await handleNeonManagedAuthRequest(
      new Request("https://pi.qredence.ai/api/auth/%73ign-up/email", {
        method: "POST",
        headers: {
          origin: "https://pi.qredence.ai",
          "sec-fetch-site": "same-origin",
        },
      })
    )
    expect(encoded.status).toBe(403)

    const doubleEncoded = await handleNeonManagedAuthRequest(
      new Request("https://pi.qredence.ai/api/auth/%2573ign-up/email", {
        method: "POST",
        headers: {
          origin: "https://pi.qredence.ai",
          "sec-fetch-site": "same-origin",
        },
      })
    )
    expect(doubleEncoded.status).toBe(403)

    const overEncoded = await handleNeonManagedAuthRequest(
      new Request("https://pi.qredence.ai/api/auth/%25252573ign-up/email", {
        method: "POST",
        headers: {
          origin: "https://pi.qredence.ai",
          "sec-fetch-site": "same-origin",
        },
      })
    )
    expect(overEncoded.status).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
