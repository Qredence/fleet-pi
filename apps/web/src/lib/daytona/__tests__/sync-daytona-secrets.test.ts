import { describe, expect, it, vi } from "vitest"

import { isDaytonaSecretsEligibleProvider } from "../secret-hosts"
import {
  fingerprintDaytonaSecretsConfig,
  syncDaytonaSecrets,
} from "../sync-daytona-secrets"

import type { DaytonaV2Client as Daytona } from "@daytona/sdk"

describe("syncDaytonaSecrets", () => {
  it("fingerprints Secrets-eligible values stably", () => {
    const configured = new Map([
      ["google", "gem-key"],
      ["openai", "oai-key"],
      ["daytona", "ignored"],
    ])
    const a = fingerprintDaytonaSecretsConfig(configured)
    const b = fingerprintDaytonaSecretsConfig(configured)
    expect(a).toBe(b)
    expect(a).toHaveLength(64)
  })

  it("upserts secrets and returns env→name map", async () => {
    const set = vi.fn().mockResolvedValue({
      name: "fleet_pi_google",
      allowedDomains: ["generativelanguage.googleapis.com"],
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    })
    const list = vi.fn().mockResolvedValue({
      items: [],
      nextCursor: undefined,
    })
    const client = {
      secrets: { list, set },
    } as unknown as Daytona

    const result = await syncDaytonaSecrets(
      client,
      new Map([["google", "gem-key"]])
    )

    expect(set).toHaveBeenCalledWith(
      "fleet_pi_google",
      "gem-key",
      expect.objectContaining({
        allowedDomains: ["generativelanguage.googleapis.com"],
      })
    )
    expect(result.secrets).toEqual({ GEMINI_API_KEY: "fleet_pi_google" })
    expect(result.mode).toBe("mounted")
    expect(result.fingerprint).toBe(
      fingerprintDaytonaSecretsConfig(new Map([["google", "gem-key"]]))
    )
  })

  it("returns empty secrets when Secrets API is unavailable", async () => {
    const list = vi.fn().mockRejectedValue(new Error("Access denied"))
    const client = {
      secrets: { list, set: vi.fn() },
    } as unknown as Daytona

    const configured = new Map([["google", "gem-key"]])
    const result = await syncDaytonaSecrets(client, configured)

    expect(result.secrets).toEqual({})
    expect(result.mode).toBe("plaintext-fallback")
    expect(result.fingerprint).toBe(fingerprintDaytonaSecretsConfig(configured))
    expect(list).toHaveBeenCalled()
  })

  it("returns partial secrets map when a later upsert is denied", async () => {
    let setCalls = 0
    const set = vi.fn().mockImplementation((name: string) => {
      setCalls += 1
      if (setCalls === 1) {
        return Promise.resolve({
          name,
          allowedDomains: ["api.openai.com"],
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-01T00:00:00Z",
        })
      }
      return Promise.reject(new Error("Access denied"))
    })
    const list = vi.fn().mockResolvedValue({
      items: [],
      nextCursor: undefined,
    })
    const client = {
      secrets: { list, set },
    } as unknown as Daytona

    const configured = new Map([
      ["google", "gem-key"],
      ["openai", "oai-key"],
    ])
    const result = await syncDaytonaSecrets(client, configured)

    expect(result.secrets).toEqual({ OPENAI_API_KEY: "fleet_pi_openai" })
    expect(result.mode).toBe("mounted")
    expect(set).toHaveBeenCalledTimes(2)
  })

  it("updates existing secrets by name", async () => {
    const set = vi.fn().mockResolvedValue({
      name: "fleet_pi_openai",
      allowedDomains: ["api.openai.com"],
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    })
    const list = vi.fn().mockResolvedValue({
      items: [
        {
          name: "fleet_pi_openai",
          allowedDomains: ["api.openai.com"],
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-01T00:00:00Z",
        },
      ],
      nextCursor: undefined,
    })
    const client = {
      secrets: { list, set },
    } as unknown as Daytona

    await syncDaytonaSecrets(client, new Map([["openai", "new-key"]]))

    expect(set).toHaveBeenCalledWith(
      "fleet_pi_openai",
      "new-key",
      expect.objectContaining({
        allowedDomains: ["api.openai.com"],
      })
    )
  })

  it("treats OCC as eligible only with an HTTPS base URL", () => {
    const provider = { id: "openai-chat-completions" }
    expect(
      isDaytonaSecretsEligibleProvider(provider, {
        occBaseUrl: "https://api.example.com",
      })
    ).toBe(true)
    expect(
      isDaytonaSecretsEligibleProvider(provider, {
        occBaseUrl: "http://api.example.com",
      })
    ).toBe(false)
    expect(isDaytonaSecretsEligibleProvider(provider)).toBe(false)
  })
})
