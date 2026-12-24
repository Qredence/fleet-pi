// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const posthogMock = vi.hoisted(() => ({
  init: vi.fn(),
  capture: vi.fn(),
  identify: vi.fn(),
  reset: vi.fn(),
}))

vi.mock("posthog-js", () => ({ default: posthogMock }))

describe("posthog analytics", () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    vi.unstubAllEnvs()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it("stays disabled and never captures when no key is configured", async () => {
    vi.stubEnv("VITE_PUBLIC_POSTHOG_KEY", "")
    const analytics = await import("../posthog")

    analytics.captureChatSessionStarted({ promptLength: 12, sessionId: "s1" })
    analytics.captureConversationSaved({ messageCount: 4, sessionId: "s1" })
    analytics.identifyAnalyticsUser({ id: "u1", email: "a@b.co" })
    analytics.resetAnalytics()

    await Promise.resolve()

    expect(posthogMock.init).not.toHaveBeenCalled()
    expect(posthogMock.capture).not.toHaveBeenCalled()
    expect(posthogMock.identify).not.toHaveBeenCalled()
    expect(posthogMock.reset).not.toHaveBeenCalled()
  })

  it("capture helpers are safe no-ops that do not throw", async () => {
    vi.stubEnv("VITE_PUBLIC_POSTHOG_KEY", "")
    const analytics = await import("../posthog")

    expect(() =>
      analytics.captureChatSessionStarted({ promptLength: 0 })
    ).not.toThrow()
    expect(() =>
      analytics.captureConversationSaved({ messageCount: 0 })
    ).not.toThrow()
  })

  it("lazily loads posthog-js when configured and flushes queued calls in order", async () => {
    vi.stubEnv("VITE_PUBLIC_POSTHOG_KEY", "phc_test_key")
    vi.stubEnv("VITE_PUBLIC_POSTHOG_HOST", "https://posthog.example.com")
    const analytics = await import("../posthog")

    analytics.identifyAnalyticsUser({
      id: "u1",
      email: "u1@example.com",
      name: "Ada",
    })
    analytics.captureChatSessionStarted({ promptLength: 18, sessionId: "s1" })
    analytics.captureConversationSaved({ messageCount: 2, sessionId: "s1" })
    analytics.resetAnalytics()

    await vi.waitFor(() => {
      expect(posthogMock.init).toHaveBeenCalledTimes(1)
      expect(posthogMock.reset).toHaveBeenCalledTimes(1)
    })

    expect(posthogMock.init).toHaveBeenCalledWith("phc_test_key", {
      api_host: "https://posthog.example.com",
      capture_pageview: true,
      capture_pageleave: true,
      person_profiles: "identified_only",
    })
    expect(posthogMock.identify).toHaveBeenCalledWith("u1", {
      email: "u1@example.com",
      name: "Ada",
    })
    expect(posthogMock.capture).toHaveBeenNthCalledWith(
      1,
      "chat_session_started",
      { prompt_length: 18, session_id: "s1" }
    )
    expect(posthogMock.capture).toHaveBeenNthCalledWith(
      2,
      "conversation_saved",
      { message_count: 2, session_id: "s1" }
    )

    // Subsequent calls go straight to the loaded client without re-initializing.
    analytics.captureConversationSaved({ messageCount: 4, sessionId: "s1" })
    expect(posthogMock.init).toHaveBeenCalledTimes(1)
    expect(posthogMock.capture).toHaveBeenCalledTimes(3)
  })
})
