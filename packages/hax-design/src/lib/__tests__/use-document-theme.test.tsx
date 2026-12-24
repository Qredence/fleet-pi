import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { Toaster } from "../../components/sonner"
import {
  getDocumentThemeSnapshot,
  subscribeDocumentTheme,
  useDocumentTheme,
} from "../use-document-theme"

function ThemeProbe() {
  const theme = useDocumentTheme()
  return <span data-theme={theme}>{theme}</span>
}

describe("useDocumentTheme & Toaster", () => {
  it("returns light on the server and renders Toaster without next-themes", () => {
    expect(renderToStaticMarkup(<ThemeProbe />)).toContain('data-theme="light"')
    expect(() => renderToStaticMarkup(<Toaster />)).not.toThrow()
  })

  it("shares a single MutationObserver across subscribers and disconnects on cleanup", () => {
    const originalDocument = globalThis.document
    const originalObserver = globalThis.MutationObserver
    let isDark = false
    let observerCount = 0
    let disconnectCount = 0
    const triggerRef: { current: (() => void) | null } = { current: null }

    class FakeMutationObserver {
      private callback: () => void
      constructor(callback: () => void) {
        observerCount += 1
        this.callback = callback
        triggerRef.current = () => this.callback()
      }
      observe() {}
      disconnect() {
        disconnectCount += 1
      }
    }

    try {
      Object.defineProperty(globalThis, "document", {
        configurable: true,
        value: {
          documentElement: {
            classList: {
              contains: (cls: string) => cls === "dark" && isDark,
            },
          },
        },
      })
      Object.defineProperty(globalThis, "MutationObserver", {
        configurable: true,
        value: FakeMutationObserver,
      })

      const first = vi.fn()
      const second = vi.fn()
      const unsubFirst = subscribeDocumentTheme(first)
      const unsubSecond = subscribeDocumentTheme(second)

      expect(observerCount).toBe(1)
      expect(getDocumentThemeSnapshot()).toBe("light")

      isDark = true
      triggerRef.current?.()
      expect(first).toHaveBeenCalledTimes(1)
      expect(second).toHaveBeenCalledTimes(1)
      expect(getDocumentThemeSnapshot()).toBe("dark")

      unsubFirst()
      expect(disconnectCount).toBe(0)
      unsubSecond()
      expect(disconnectCount).toBe(1)
    } finally {
      Object.defineProperty(globalThis, "document", {
        configurable: true,
        value: originalDocument,
      })
      Object.defineProperty(globalThis, "MutationObserver", {
        configurable: true,
        value: originalObserver,
      })
    }
  })
})
