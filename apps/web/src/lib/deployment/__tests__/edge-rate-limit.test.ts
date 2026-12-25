import { describe, expect, it } from "vitest"

import {
  EDGE_RATE_LIMIT_RULES,
  FLEET_PI_API_MUTATE_RATE_LIMIT,
  FLEET_PI_CHAT_START_RATE_LIMIT,
  FLEET_PI_SIGN_IN_RATE_LIMIT,
  enforceNamedEdgeRateLimit,
  rateLimitRuleForRequest,
  resetEdgeRateLimitMemoryForTests,
} from "../edge-rate-limit"

describe("rateLimitRuleForRequest", () => {
  it("applies chat burst limits to chat, new, resume, and fork POST routes", () => {
    for (const path of [
      "/api/chat",
      "/api/chat/new",
      "/api/chat/resume",
      "/api/chat/fork",
    ]) {
      expect(
        rateLimitRuleForRequest(
          new Request(`https://pi.qredence.ai${path}`, { method: "POST" })
        )
      ).toBe(FLEET_PI_CHAT_START_RATE_LIMIT)
    }
  })

  it("applies sign-in limits to auth mutations and OAuth callbacks", () => {
    expect(
      rateLimitRuleForRequest(
        new Request("https://pi.qredence.ai/api/auth/sign-in/social", {
          method: "POST",
        })
      )
    ).toBe(FLEET_PI_SIGN_IN_RATE_LIMIT)
    expect(
      rateLimitRuleForRequest(
        new Request("https://pi.qredence.ai/api/auth/callback/google?code=1", {
          method: "GET",
        })
      )
    ).toBe(FLEET_PI_SIGN_IN_RATE_LIMIT)
    expect(
      rateLimitRuleForRequest(
        new Request("https://pi.qredence.ai/api/auth/token", {
          method: "GET",
        })
      )
    ).toBe(FLEET_PI_API_MUTATE_RATE_LIMIT)
  })

  it("applies mutation limits to provider, settings, discovery, and account routes", () => {
    expect(
      rateLimitRuleForRequest(
        new Request("https://pi.qredence.ai/api/chat/models/discover", {
          method: "POST",
        })
      )
    ).toBe(FLEET_PI_API_MUTATE_RATE_LIMIT)
    expect(
      rateLimitRuleForRequest(
        new Request("https://pi.qredence.ai/api/chat/providers", {
          method: "POST",
        })
      )
    ).toBe(FLEET_PI_API_MUTATE_RATE_LIMIT)
    expect(
      rateLimitRuleForRequest(
        new Request("https://pi.qredence.ai/api/chat/settings", {
          method: "PATCH",
        })
      )
    ).toBe(FLEET_PI_API_MUTATE_RATE_LIMIT)
    expect(
      rateLimitRuleForRequest(
        new Request("https://pi.qredence.ai/api/chat/account", {
          method: "DELETE",
        })
      )
    ).toBe(FLEET_PI_API_MUTATE_RATE_LIMIT)
  })
})

describe("enforceNamedEdgeRateLimit", () => {
  it("returns 429 with Retry-After from the named chat rule before the handler runs", async () => {
    process.env.FLEET_PI_DEPLOYMENT = "cloudflare"
    resetEdgeRateLimitMemoryForTests()
    const request = new Request("https://pi.qredence.ai/api/chat", {
      method: "POST",
      headers: { "cf-connecting-ip": "203.0.113.5" },
    })
    const limit = EDGE_RATE_LIMIT_RULES[FLEET_PI_CHAT_START_RATE_LIMIT].limit

    let limited: Response | undefined
    for (let attempt = 0; attempt < limit + 1; attempt += 1) {
      limited = await enforceNamedEdgeRateLimit({ request, now: 1_000 })
    }

    expect(limited?.status).toBe(429)
    expect(limited?.headers.get("retry-after")).toBe("60")
    await expect(limited?.json()).resolves.toMatchObject({
      error: "rate-limited",
      rule: FLEET_PI_CHAT_START_RATE_LIMIT,
    })
    delete process.env.FLEET_PI_DEPLOYMENT
  })
})
