import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { loadDecryptedUserProviderSecrets } from "@/lib/db/user-providers"
import { runInRequestScope } from "@/lib/runtime/request-scope"
import {
  OPENAI_CHAT_COMPLETIONS_BASE_URL_PROVIDER_ID,
  OPENAI_CHAT_COMPLETIONS_MODEL_PROVIDER_ID,
  OPENAI_CHAT_COMPLETIONS_PROVIDER_ID,
} from "@workspace/pi-protocol/provider-catalog"

import {
  hasExplicitOccByok,
  invalidateUserProviderSecretsCache,
  loadLlmProviderSecrets,
  resolveUserProviderSecret,
  resolveUserProviderSecrets,
} from "../user-provider-secrets"

vi.mock("@/lib/db/user-providers", () => ({
  loadDecryptedUserProviderSecrets: vi.fn(),
}))

const originalDeployment = process.env.FLEET_PI_DEPLOYMENT

describe("batched request-scoped user provider secrets", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.FLEET_PI_DEPLOYMENT = "cloudflare"
    vi.mocked(loadDecryptedUserProviderSecrets).mockResolvedValue(
      new Map([
        [OPENAI_CHAT_COMPLETIONS_PROVIDER_ID, "sk-occ"],
        [
          OPENAI_CHAT_COMPLETIONS_BASE_URL_PROVIDER_ID,
          "https://api.example.com/v1",
        ],
        [OPENAI_CHAT_COMPLETIONS_MODEL_PROVIDER_ID, "model-a"],
        ["google", "gemini-key"],
        ["daytona", "daytona-key"],
      ])
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    if (originalDeployment === undefined) {
      delete process.env.FLEET_PI_DEPLOYMENT
    } else {
      process.env.FLEET_PI_DEPLOYMENT = originalDeployment
    }
  })

  it("shares a single Postgres read across all provider secret lookups in one Workers request", async () => {
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" })

    await runInRequestScope(async () => {
      const llm = await loadLlmProviderSecrets("user-1")
      const occ = await resolveUserProviderSecrets("user-1", [
        OPENAI_CHAT_COMPLETIONS_PROVIDER_ID,
        OPENAI_CHAT_COMPLETIONS_BASE_URL_PROVIDER_ID,
        OPENAI_CHAT_COMPLETIONS_MODEL_PROVIDER_ID,
      ])
      const daytona = await resolveUserProviderSecret("user-1", "daytona")
      const explicit = await hasExplicitOccByok("user-1")

      expect(llm.get("google")).toBe("gemini-key")
      expect(llm.has("daytona")).toBe(false)
      expect(occ.get(OPENAI_CHAT_COMPLETIONS_PROVIDER_ID)).toBe("sk-occ")
      expect(occ.get(OPENAI_CHAT_COMPLETIONS_BASE_URL_PROVIDER_ID)).toBe(
        "https://api.example.com/v1"
      )
      expect(occ.get(OPENAI_CHAT_COMPLETIONS_MODEL_PROVIDER_ID)).toBe("model-a")
      expect(daytona).toBe("daytona-key")
      expect(explicit).toBe(true)

      expect(loadDecryptedUserProviderSecrets).toHaveBeenCalledTimes(1)

      invalidateUserProviderSecretsCache("user-1")
      await resolveUserProviderSecret("user-1", "google")
      expect(loadDecryptedUserProviderSecrets).toHaveBeenCalledTimes(2)
    })
  })

  it("batches hasExplicitOccByok into one query even outside a Workers request scope", async () => {
    await expect(hasExplicitOccByok("user-1")).resolves.toBe(true)
    expect(loadDecryptedUserProviderSecrets).toHaveBeenCalledTimes(1)
  })
})
