import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { RightPanelProvider } from "../../layout/right-panel-context"
import { AccountSection } from "../config-panel/sections/account-section"
import { SettingsDialog } from "../settings-dialog"
import { SETTINGS_SECTIONS, isSettingsSectionId } from "../settings-sections"

import type {
  ChatPanelDataContextValue,
  SettingsActionsContextValue,
  WorkspaceTreeContextValue,
} from "../../layout/right-panel-context"
import type { ChatSettingsResponse } from "@workspace/pi-protocol/chat-protocol"

const BASE_SETTINGS_RESPONSE: ChatSettingsResponse = {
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

const CHAT_DATA: ChatPanelDataContextValue = {
  mode: "agent",
  models: [],
  queue: { followUp: [], steering: [] },
  refreshResources: () => {},
  resources: null,
  resourcesError: null,
  resourcesLoading: false,
  rightPanel: null,
  setRightPanel: () => {},
  status: "ready",
}

const WORKSPACE_DATA: WorkspaceTreeContextValue = {
  loadWorkspaceFile: (path) =>
    Promise.resolve({
      content: "",
      mediaType: "text/plain",
      name: "f.txt",
      path,
    }),
  openWorkspacePath: () => {},
  refreshWorkspace: () => {},
  selectedWorkspacePath: null,
  setSelectedWorkspacePath: () => {},
  workspaceError: null,
  workspaceLoading: false,
  workspaceTree: null,
}

function makeSettingsActions(
  overrides?: Partial<SettingsActionsContextValue>
): SettingsActionsContextValue {
  return {
    loadSandboxStatus: () => Promise.resolve(null),
    onThemePreferenceChange: () => {},
    saveSettings: () => Promise.resolve(BASE_SETTINGS_RESPONSE),
    settings: BASE_SETTINGS_RESPONSE,
    settingsError: null,
    settingsLoading: false,
    themePreference: "system",
    ...overrides,
  }
}

describe("SettingsDialog closed guard and Account section", () => {
  it("registers account section in SETTINGS_SECTIONS", () => {
    expect(isSettingsSectionId("account")).toBe(true)
    expect(SETTINGS_SECTIONS.some((section) => section.id === "account")).toBe(
      true
    )
  })

  it("does not mount SettingsDialogBody or run useSettingsForm when closed", () => {
    // Rendering outside RightPanelProvider would throw if useSettingsForm ran.
    const html = renderToStaticMarkup(
      <SettingsDialog open={false} onOpenChange={() => {}} />
    )
    expect(html).toBe("")
  })

  it("renders signed-in identity and Erase Pi transcripts & BYOK keys action in AccountSection", () => {
    const html = renderToStaticMarkup(
      <RightPanelProvider
        chatPanelData={CHAT_DATA}
        settingsActions={makeSettingsActions({
          accountUser: {
            id: "user_123",
            name: "Ada Lovelace",
            email: "ada@example.com",
          },
          onEraseAccount: () => Promise.resolve({ ok: true }),
        })}
        workspaceTree={WORKSPACE_DATA}
      >
        <AccountSection />
      </RightPanelProvider>
    )

    expect(html).toContain("Ada Lovelace")
    expect(html).toContain("ada@example.com")
    expect(html).toContain("Erase Pi transcripts &amp; BYOK keys")
    expect(html).not.toContain(' disabled=""')
  })

  it("renders local anonymous state when accountUser is absent", () => {
    const html = renderToStaticMarkup(
      <RightPanelProvider
        chatPanelData={CHAT_DATA}
        settingsActions={makeSettingsActions({
          accountUser: null,
          onEraseAccount: undefined,
        })}
        workspaceTree={WORKSPACE_DATA}
      >
        <AccountSection />
      </RightPanelProvider>
    )

    expect(html).toContain("Local anonymous session")
    expect(html).toContain("Erase Pi transcripts &amp; BYOK keys")
    expect(html).toContain(' disabled=""')
  })
})
