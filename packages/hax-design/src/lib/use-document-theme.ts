import { useSyncExternalStore } from "react"

export type DocumentTheme = "light" | "dark"

const listeners = new Set<() => void>()
let observer: MutationObserver | null = null

export function getDocumentThemeSnapshot(): DocumentTheme {
  if (typeof document === "undefined") return "light"
  return document.documentElement.classList.contains("dark") ? "dark" : "light"
}

function getServerSnapshot(): DocumentTheme {
  return "light"
}

function notifyListeners() {
  for (const listener of listeners) {
    listener()
  }
}

export function subscribeDocumentTheme(listener: () => void) {
  listeners.add(listener)

  if (
    !observer &&
    typeof document !== "undefined" &&
    typeof MutationObserver !== "undefined"
  ) {
    observer = new MutationObserver(notifyListeners)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    })
  }

  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && observer) {
      observer.disconnect()
      observer = null
    }
  }
}

/**
 * Subscribes to `.dark` class mutations on `document.documentElement` using a
 * single shared `MutationObserver` across all mounted consumers.
 */
export function useDocumentTheme(): DocumentTheme {
  return useSyncExternalStore(
    subscribeDocumentTheme,
    getDocumentThemeSnapshot,
    getServerSnapshot
  )
}
