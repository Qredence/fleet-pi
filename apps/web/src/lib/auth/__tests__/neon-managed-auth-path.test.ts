import { afterEach, describe, expect, it } from "vitest"

import {
  extractAuthProxyPath,
  isBlockedHostedAuthPath,
} from "../neon-managed-auth"

const originalDeployment = process.env.FLEET_PI_DEPLOYMENT

afterEach(() => {
  if (originalDeployment === undefined) {
    delete process.env.FLEET_PI_DEPLOYMENT
  } else {
    process.env.FLEET_PI_DEPLOYMENT = originalDeployment
  }
})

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
  })

  it("returns auth path segments", () => {
    const request = new Request("https://app.example/api/auth/sign-in/social")
    expect(extractAuthProxyPath(request)).toEqual(["sign-in", "social"])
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
