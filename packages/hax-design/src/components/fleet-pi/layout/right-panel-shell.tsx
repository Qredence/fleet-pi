import { Library } from "lucide-react"
import { useSyncExternalStore } from "react"

import { CHAT_PANEL_BREAKPOINT_PX } from "../../../lib/layout-constants"
import { ResizableCanvas } from "../pi/resizable-canvas"
import { MobilePanel } from "../pi/right-panel-launcher"

import { useRightPanelContext } from "./right-panel-context"
import { getRightPanelDefinition } from "./right-panel-registry"

import type { PointerEvent as ReactPointerEvent } from "react"

const DESKTOP_PANEL_MEDIA_QUERY = `(min-width: ${CHAT_PANEL_BREAKPOINT_PX}px)`

function subscribeDesktopPanel(callback: () => void) {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return () => {}
  }
  const media = window.matchMedia(DESKTOP_PANEL_MEDIA_QUERY)
  media.addEventListener("change", callback)
  return () => media.removeEventListener("change", callback)
}

function getDesktopPanelSnapshot() {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return true
  }
  return window.matchMedia(DESKTOP_PANEL_MEDIA_QUERY).matches
}

function useIsDesktopPanel() {
  return useSyncExternalStore(
    subscribeDesktopPanel,
    getDesktopPanelSnapshot,
    getDesktopPanelSnapshot
  )
}

export type RightPanelShellProps = {
  handleResourceCanvasResizeStart: (
    event: ReactPointerEvent<HTMLButtonElement>
  ) => void
  resourceCanvasWidth: number
}

export function RightPanelShell({
  handleResourceCanvasResizeStart,
  resourceCanvasWidth,
}: RightPanelShellProps) {
  const { rightPanel, setRightPanel, ...contentProps } = useRightPanelContext()
  const isDesktop = useIsDesktopPanel()
  const panelOpen = rightPanel !== null
  const definition = rightPanel ? getRightPanelDefinition(rightPanel) : null
  const panelContent = panelOpen ? definition?.render(contentProps) : null

  if (!isDesktop) {
    return (
      <MobilePanel
        dataTestid={definition?.mobileDataTestid}
        headerActions={null}
        icon={definition?.icon}
        onClose={() => setRightPanel(null)}
        open={panelOpen}
        title={definition?.title ?? ""}
      >
        {panelContent}
      </MobilePanel>
    )
  }

  return (
    <ResizableCanvas
      dataTestid={definition?.dataTestid}
      headerActions={null}
      loading={definition ? definition.getLoading(contentProps) : false}
      onClose={() => setRightPanel(null)}
      onRefresh={definition?.getOnRefresh(contentProps)}
      onResizeStart={handleResourceCanvasResizeStart}
      open={panelOpen}
      title={definition?.title ?? ""}
      titleIcon={definition?.icon ?? Library}
      width={resourceCanvasWidth}
    >
      {panelContent}
    </ResizableCanvas>
  )
}
