import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"

import { UsageHoverCard } from "../../chat/usage-hover-card"
import {
  AccountMenu,
  SessionControls,
  formatRelativeSessionTime,
} from "../chat-header"
import { RightPanelProvider } from "../right-panel-context"
import { RightPanelShell } from "../right-panel-shell"

import type {
  ChatPanelDataContextValue,
  SettingsActionsContextValue,
  WorkspaceTreeContextValue,
} from "../right-panel-context"
import type { ChatSettingsResponse } from "@workspace/pi-protocol/chat-protocol"

const EMPTY_SETTINGS: ChatSettingsResponse = {
  diagnostics: [],
  effective: {
    compaction: { enabled: true, reserveTokens: 1000, keepRecentTokens: 2000 },
    enableSkillCommands: true,
    extensions: [],
    followUpMode: "one-at-a-time",
    packages: [],
    prompts: [],
    retry: { enabled: true, maxRetries: 2, baseDelayMs: 500 },
    skills: [],
    steeringMode: "all",
    themes: [],
    transport: "auto",
  },
  project: {},
  projectPath: "/tmp/fleet-pi",
  updateImpact: {
    newSessionRecommended: false,
    resourceReloadRequired: false,
  },
}

const BASE_CHAT_DATA: ChatPanelDataContextValue = {
  mode: "agent",
  models: [],
  queue: { followUp: [], steering: [] },
  refreshResources: () => {},
  resources: null,
  resourcesError: null,
  resourcesLoading: false,
  rightPanel: "workspace",
  setRightPanel: () => {},
  status: "ready",
}

const BASE_WORKSPACE: WorkspaceTreeContextValue = {
  loadWorkspaceFile: (path) =>
    Promise.resolve({
      content: "# Hello",
      mediaType: "text/markdown",
      name: "hello.md",
      path,
    }),
  openWorkspacePath: () => {},
  refreshWorkspace: () => {},
  selectedWorkspacePath: null,
  setSelectedWorkspacePath: () => {},
  workspaceError: null,
  workspaceLoading: false,
  workspaceTree: { diagnostics: [], nodes: [], root: "agent-workspace" },
}

const BASE_SETTINGS: SettingsActionsContextValue = {
  loadSandboxStatus: () => Promise.resolve(null),
  onThemePreferenceChange: () => {},
  saveSettings: () => Promise.resolve(EMPTY_SETTINGS),
  settings: null,
  settingsError: null,
  settingsLoading: false,
  themePreference: "system",
}

function stubMatchMedia(matches: boolean) {
  vi.stubGlobal("window", {
    localStorage: {
      getItem: () => null,
      setItem: () => {},
    },
    matchMedia: () => ({
      matches,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("RightPanelShell responsive single-mount", () => {
  it("mounts only desktop ResizableCanvas when viewport >= 960px", () => {
    stubMatchMedia(true)
    const html = renderToStaticMarkup(
      <RightPanelProvider
        chatPanelData={BASE_CHAT_DATA}
        settingsActions={BASE_SETTINGS}
        workspaceTree={BASE_WORKSPACE}
      >
        <RightPanelShell
          handleResourceCanvasResizeStart={() => {}}
          resourceCanvasWidth={500}
        />
      </RightPanelProvider>
    )

    expect(html).toContain('data-testid="pi-workspace-canvas"')
    expect(html).not.toContain('data-testid="pi-workspace-mobile-panel"')
  })

  it("mounts only MobilePanel when viewport < 960px", () => {
    stubMatchMedia(false)
    const html = renderToStaticMarkup(
      <RightPanelProvider
        chatPanelData={BASE_CHAT_DATA}
        settingsActions={BASE_SETTINGS}
        workspaceTree={BASE_WORKSPACE}
      >
        <RightPanelShell
          handleResourceCanvasResizeStart={() => {}}
          resourceCanvasWidth={500}
        />
      </RightPanelProvider>
    )

    expect(html).toContain('data-testid="pi-workspace-mobile-panel"')
    expect(html).not.toContain('data-testid="pi-workspace-canvas"')
  })
})

describe("Header chrome, UsageHoverCard, and SessionControls helpers", () => {
  it("formats relative session timestamps safely", () => {
    const now = Date.parse("2026-06-15T12:00:00Z")
    expect(formatRelativeSessionTime("2026-06-15T11:59:30Z", now)).toBe(
      "Just now"
    )
    expect(formatRelativeSessionTime("2026-06-15T11:45:00Z", now)).toBe(
      "15m ago"
    )
    expect(formatRelativeSessionTime("2026-06-15T09:00:00Z", now)).toBe(
      "3h ago"
    )
    expect(formatRelativeSessionTime("2026-06-13T12:00:00Z", now)).toBe(
      "2d ago"
    )
    expect(formatRelativeSessionTime("not-a-date", now)).toBe("")
  })

  it("aligns UsageHoverCard pill trigger with CHROME_PILL_CLASS tokens", () => {
    const html = renderToStaticMarkup(
      <UsageHoverCard
        usage={{ input: 1200, output: 800, totalTokens: 2000, cost: 0.0123 }}
        contextWindow={100000}
      />
    )

    expect(html).toContain("h-9")
    expect(html).toContain("rounded-full")
    expect(html).toContain("border-border/70")
    expect(html).toContain("bg-sidebar")
    expect(html).toContain("shadow-sm")
    expect(html).toContain("text-label")
    expect(html).toContain("tabular-nums")
    expect(html).toContain("2,000 tokens")
  })

  it("renders AccountMenu and SessionControls with optional callbacks", () => {
    const html = renderToStaticMarkup(
      <>
        <AccountMenu
          user={{ name: "Ada", email: "ada@example.com" }}
          onSignIn={() => {}}
          onSignOut={() => {}}
          onOpenAccount={() => {}}
          onOpenSettings={() => {}}
        />
        <SessionControls
          activeSessionId="s1"
          activeSessionLabel="Session 1"
          sessions={[]}
          onDeleteSession={() => {}}
          onNewSession={() => {}}
          onResumeSession={() => {}}
        />
      </>
    )

    expect(html).toContain("Qredence Fleet")
    expect(html).toContain("Session 1")
  })
})
