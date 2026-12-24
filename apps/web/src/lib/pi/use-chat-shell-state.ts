import { useCallback, useEffect, useMemo, useRef, useState } from "react"

import {
  applyThemePreference,
  clampResourceCanvasWidth,
  readStoredResourceCanvasWidth,
  readStoredThemePreference,
  storeResourceCanvasWidth,
  storeThemePreference,
} from "@workspace/hax-design/lib/canvas-utils"
import { startHorizontalResize } from "@workspace/hax-design/lib/horizontal-resize"
import {
  toModelOption,
  toModelSelection,
} from "@workspace/hax-design/lib/pi/chat-helpers"
import { resolveWorkspacePanelTarget } from "@workspace/hax-design/lib/workspace-path-nav"

import { useChatStorage } from "./use-chat-storage"

import type {
  RightPanel,
  ThemePreference,
} from "@workspace/hax-design/lib/canvas-utils"
import type {
  ChatMode,
  ChatModelsResponse,
  ChatSessionMetadata,
} from "@workspace/pi-protocol/chat-protocol"
import type { PointerEvent as ReactPointerEvent } from "react"

/**
 * Pick the model to preselect. The server reports `selectedModelKey: ""` when
 * the user has no saved choice; treating that (or a key that is no longer
 * listed/available) as a real selection left `modelSelection` undefined, so
 * `useSendWhenModelReady` held the first message forever and Enter sent
 * nothing.
 */
export function resolvePreferredModelKey(
  models: ReadonlyArray<{ id: string; available?: boolean }>,
  selectedModelKey: string | null | undefined
) {
  const saved = selectedModelKey
    ? models.find((model) => model.id === selectedModelKey)
    : undefined
  if (saved && saved.available !== false) return saved.id
  return (models.find((model) => model.available !== false) ?? models[0]).id
}

export function useChatShellState(modelsData: ChatModelsResponse | undefined) {
  const {
    mode: storedMode,
    setMode: setStoredMode,
    sessionMetadata: storedSessionMetadata,
    setSessionMetadata: setStoredSessionMetadata,
  } = useChatStorage()

  const models = useMemo(
    () => modelsData?.models.map(toModelOption) ?? [],
    [modelsData]
  )
  const [modelKey, setModelKey] = useState<string | undefined>()
  const mode = storedMode
  const modeRef = useRef(mode)
  const [rightPanel, setRightPanelState] = useState<RightPanel>(null)
  const [selectedWorkspacePath, setSelectedWorkspacePath] = useState<
    string | null
  >(null)
  const [commandPaletteOpen, setCommandPaletteOpenState] = useState(false)
  const [hasOpenedCommandPalette, setHasOpenedCommandPalette] = useState(false)
  const [themePreference, setThemePreference] = useState<ThemePreference>(() =>
    readStoredThemePreference()
  )
  const [resourceCanvasWidth, setResourceCanvasWidth] = useState(() =>
    readStoredResourceCanvasWidth()
  )

  const setCommandPaletteOpen = useCallback((open: boolean) => {
    if (open) setHasOpenedCommandPalette(true)
    setCommandPaletteOpenState(open)
  }, [])

  useEffect(() => {
    modeRef.current = mode
  }, [mode])

  useEffect(() => {
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- `window` is absent during SSR; DOM lib types always define it.
    if (typeof window === "undefined") return undefined

    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        !event.altKey &&
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === "k"
      ) {
        event.preventDefault()
        setCommandPaletteOpen(!commandPaletteOpen)
      }
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [commandPaletteOpen, setCommandPaletteOpen])

  useEffect(() => {
    if (models.length === 0) return

    const preferredKey = resolvePreferredModelKey(
      models,
      modelsData?.selectedModelKey
    )

    if (!modelKey) {
      setModelKey(preferredKey)
      return
    }

    const selected = models.find((model) => model.id === modelKey)
    if (!selected || selected.available === false) {
      setModelKey(preferredKey)
    }
  }, [models, modelKey, modelsData])

  useEffect(() => {
    applyThemePreference(themePreference)

    if (themePreference !== "system") return
    const media = window.matchMedia("(prefers-color-scheme: dark)")
    const handleChange = () => applyThemePreference("system")
    media.addEventListener("change", handleChange)
    return () => media.removeEventListener("change", handleChange)
  }, [themePreference])

  const prevRightPanelRef = useRef<RightPanel>(null)

  useEffect(() => {
    const prevRightPanel = prevRightPanelRef.current
    prevRightPanelRef.current = rightPanel

    if (!rightPanel || prevRightPanel !== null) return

    const nextWidth = readStoredResourceCanvasWidth()
    setResourceCanvasWidth(nextWidth)
    storeResourceCanvasWidth(nextWidth)
  }, [rightPanel])

  useEffect(() => {
    if (rightPanel !== null) return
    setSelectedWorkspacePath(null)
  }, [rightPanel])

  useEffect(() => {
    if (!rightPanel) return

    const handleViewportResize = () => {
      setResourceCanvasWidth((currentWidth) => {
        const nextWidth = clampResourceCanvasWidth(currentWidth)
        storeResourceCanvasWidth(nextWidth)
        return nextWidth
      })
    }

    window.addEventListener("resize", handleViewportResize)
    return () => {
      window.removeEventListener("resize", handleViewportResize)
    }
  }, [rightPanel])

  const handleModeChange = useCallback(
    (nextMode: string) => {
      const normalized: ChatMode =
        nextMode === "plan"
          ? "plan"
          : nextMode === "harness"
            ? "harness"
            : "agent"
      modeRef.current = normalized
      setStoredMode(normalized)
    },
    [setStoredMode]
  )

  const handleThemePreferenceChange = useCallback(
    (preference: ThemePreference) => {
      setThemePreference(preference)
      storeThemePreference(preference)
      applyThemePreference(preference)
    },
    []
  )

  const handleResourceCanvasResizeStart = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      const startWidth = resourceCanvasWidth

      startHorizontalResize({
        event,
        startWidth,
        getNextWidth: (clientX, startX, width) =>
          clampResourceCanvasWidth(width - (clientX - startX)),
        onWidthChange: (nextWidth) => {
          setResourceCanvasWidth(nextWidth)
          storeResourceCanvasWidth(nextWidth)
        },
      })
    },
    [resourceCanvasWidth]
  )

  const setRightPanel = useCallback((panel: RightPanel) => {
    setRightPanelState(panel)

    if (panel === null) return

    setSelectedWorkspacePath((current) => {
      if (!current) return current
      const target = resolveWorkspacePanelTarget(current)
      if (!target || target.panel === panel) return current
      return null
    })
  }, [])

  const openWorkspacePath = useCallback(
    (rawPath: string) => {
      const target = resolveWorkspacePanelTarget(rawPath)
      if (!target) return

      setRightPanel(target.panel)
      setSelectedWorkspacePath(target.path)
    },
    [setRightPanel]
  )

  const persistSession = useCallback(
    (metadata: ChatSessionMetadata, modeOverride?: ChatMode) => {
      setStoredSessionMetadata(metadata, modeOverride ?? modeRef.current)
    },
    [setStoredSessionMetadata]
  )

  const selectedModel = models.find((model) => model.id === modelKey)
  const modelSelection = useMemo(
    () => toModelSelection(selectedModel),
    [selectedModel]
  )

  return {
    commandPaletteOpen,
    handleModeChange,
    handleResourceCanvasResizeStart,
    handleThemePreferenceChange,
    hasOpenedCommandPalette,
    initialSessionMetadata: storedSessionMetadata,
    mode,
    modelKey,
    modelSelection,
    models,
    openWorkspacePath,
    persistSession,
    resourceCanvasWidth,
    rightPanel,
    selectedWorkspacePath,
    setCommandPaletteOpen,
    setModelKey,
    setRightPanel,
    setSelectedWorkspacePath,
    themePreference,
  }
}
