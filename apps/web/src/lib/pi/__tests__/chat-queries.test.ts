// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderHook, waitFor } from "@testing-library/react"
import { createElement } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { chatClient } from "../chat-client"
import { getSettingsInvalidationKeys, useChatProviders } from "../chat-queries"

import type { ReactNode } from "react"

describe("getSettingsInvalidationKeys", () => {
  it("invalidates nothing extra for agent-loop and runtime-only updates", () => {
    expect(
      getSettingsInvalidationKeys({
        compaction: { enabled: true, reserveTokens: 16384 },
        retry: { enabled: true, maxRetries: 3 },
        steeringMode: "one-at-a-time",
        followUpMode: "all",
        transport: "sse",
        codemode: { enabled: false },
      })
    ).toEqual([])
  })

  it("invalidates only model queries for model setting changes", () => {
    expect(
      getSettingsInvalidationKeys({
        defaultModel: "gemini-2.5-pro",
        defaultProvider: "google",
      })
    ).toEqual([
      ["chat", "models"],
      ["chat", "models", "catalog"],
    ])

    expect(
      getSettingsInvalidationKeys({
        enabledModels: ["google/gemini-2.5-pro"],
      })
    ).toEqual([
      ["chat", "models"],
      ["chat", "models", "catalog"],
    ])
  })

  it("invalidates only commands when enableSkillCommands toggles", () => {
    expect(getSettingsInvalidationKeys({ enableSkillCommands: true })).toEqual([
      ["chat", "commands"],
    ])
  })

  it("invalidates resources and commands when skill or prompt paths change", () => {
    expect(
      getSettingsInvalidationKeys({ skills: ["../agent-workspace/pi/skills"] })
    ).toEqual([
      ["chat", "resources"],
      ["chat", "commands"],
    ])
  })

  it("invalidates only resources for themes or mcpServers changes", () => {
    expect(getSettingsInvalidationKeys({ themes: ["dark"] })).toEqual([
      ["chat", "resources"],
    ])
  })
})

describe("useChatProviders", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("skips fetching providers when enabled is false and fetches when enabled", async () => {
    const spy = vi
      .spyOn(chatClient, "getProviders")
      .mockResolvedValue({ providers: [] })
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children)

    const { rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) => useChatProviders({ enabled }),
      { initialProps: { enabled: false }, wrapper }
    )

    expect(spy).not.toHaveBeenCalled()

    rerender({ enabled: true })

    await waitFor(() => {
      expect(spy).toHaveBeenCalledTimes(1)
    })
  })
})
