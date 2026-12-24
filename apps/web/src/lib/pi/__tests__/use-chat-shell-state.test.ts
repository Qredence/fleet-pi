// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { useChatShellState } from "../use-chat-shell-state"

vi.mock("@workspace/hax-design/lib/canvas-utils", () => ({
  applyThemePreference: vi.fn(),
  clampResourceCanvasWidth: vi.fn((width: number) => width),
  getResourceCanvasInitialWidth: vi.fn(() => 320),
  readStoredResourceCanvasWidth: vi.fn(() => 320),
  readStoredThemePreference: vi.fn(() => "light"),
  storeResourceCanvasWidth: vi.fn(),
  storeThemePreference: vi.fn(),
}))

describe("useChatShellState", () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it("persists a harness session using the synchronously selected scope", () => {
    const { result } = renderHook(() => useChatShellState(undefined))

    act(() => {
      result.current.handleModeChange("harness")
      result.current.persistSession({ sessionId: "harness-session" })
    })

    expect(result.current.mode).toBe("harness")
    const stored = JSON.parse(
      window.localStorage.getItem("fleet-pi-chat-sessions") ?? "{}"
    ) as Partial<Record<string, { sessionId?: string }>>
    expect(stored.harness?.sessionId).toBe("harness-session")
    expect(stored.normal?.sessionId).toBeUndefined()
  })

  it("still allows an explicit mode override when persisting", () => {
    window.localStorage.setItem("fleet-pi-chat-mode", "harness")
    const { result } = renderHook(() => useChatShellState(undefined))

    act(() => {
      result.current.persistSession({ sessionId: "agent-session" }, "agent")
    })

    const stored = JSON.parse(
      window.localStorage.getItem("fleet-pi-chat-sessions") ?? "{}"
    ) as Partial<Record<string, { sessionId?: string }>>
    expect(stored.normal?.sessionId).toBe("agent-session")
  })

  it("syncs mode with post-mount localStorage hydration", () => {
    window.localStorage.setItem("fleet-pi-chat-mode", "plan")

    const { result } = renderHook(() => useChatShellState(undefined))

    expect(result.current.mode).toBe("plan")
  })

  it("opens and toggles the lazy command palette on Cmd+K / Ctrl+K", () => {
    const { result } = renderHook(() => useChatShellState(undefined))

    expect(result.current.commandPaletteOpen).toBe(false)
    expect(result.current.hasOpenedCommandPalette).toBe(false)

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "K", metaKey: true })
      )
    })

    expect(result.current.commandPaletteOpen).toBe(true)
    expect(result.current.hasOpenedCommandPalette).toBe(true)

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", ctrlKey: true })
      )
    })

    expect(result.current.commandPaletteOpen).toBe(false)
    expect(result.current.hasOpenedCommandPalette).toBe(true)

    // Alt+Cmd+K should not toggle the palette.
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", metaKey: true, altKey: true })
      )
    })

    expect(result.current.commandPaletteOpen).toBe(false)
  })
})
