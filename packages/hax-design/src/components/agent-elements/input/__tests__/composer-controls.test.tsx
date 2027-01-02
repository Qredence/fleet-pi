import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { ChatCommandPalette } from "../../../fleet-pi/chat-command-palette"
import {
  FleetPiInputBar,
  resolveComposerPlaceholder,
} from "../../../fleet-pi/chat/fleet-pi-input-bar"
import { AgentLoopSection } from "../../../fleet-pi/pi/config-panel/sections/agent-loop-section"
import { ModeSelector } from "../mode-selector"
import {
  ModelPicker,
  filterPickerModels,
  formatPickerProviderLabel,
  groupModelsByProvider,
} from "../model-picker"
import { PermissionSelector } from "../permission-selector"
import { Suggestions } from "../suggestions"

describe("Suggestions slash metadata", () => {
  it("renders right-aligned argumentHint and description on slash suggestions", () => {
    const html = renderToStaticMarkup(
      <Suggestions
        activeIndex={0}
        items={[
          {
            id: "model",
            label: "/model",
            argumentHint: "[provider/id]",
            description: "Open the model picker",
          },
        ]}
        onSelect={() => {}}
      />
    )

    expect(html).toContain("/model")
    expect(html).toContain("[provider/id]")
    expect(html).toContain("Open the model picker")
    expect(html).toContain("ms-auto")
  })
})

describe("ModelPicker and ModeSelector contrast and grouping", () => {
  it("raises trigger contrast to text-foreground/60 on ModelPicker and ModeSelector", () => {
    const modelHtml = renderToStaticMarkup(
      <ModelPicker
        models={[
          {
            id: "anthropic/claude-sonnet",
            name: "Claude Sonnet",
            provider: "anthropic",
          },
        ]}
        value="anthropic/claude-sonnet"
      />
    )
    const modeHtml = renderToStaticMarkup(
      <ModeSelector
        modes={[
          { id: "agent", label: "Agent", description: "Full tool access" },
          { id: "plan", label: "Plan", description: "Read-only planning" },
        ]}
        value="agent"
      />
    )

    expect(modelHtml).toContain("text-foreground/60")
    expect(modelHtml).not.toContain("text-foreground/40")
    expect(modeHtml).toContain("text-foreground/60")
    expect(modeHtml).not.toContain("text-foreground/40")
  })

  it("groups and filters models by provider", () => {
    const models = [
      {
        id: "anthropic/claude-sonnet",
        name: "Claude Sonnet",
        provider: "anthropic",
      },
      { id: "openai/gpt-5", name: "GPT-5", provider: "openai" },
      {
        id: "google/gemini-2.5-pro",
        name: "Gemini 2.5 Pro",
        provider: "google",
      },
    ]

    const groups = groupModelsByProvider(models)
    expect(groups.map((g) => g.label)).toEqual([
      "Anthropic",
      "OpenAI",
      "Google",
    ])
    expect(formatPickerProviderLabel("custom+my-gateway")).toBe("my gateway")
    expect(filterPickerModels(models, "gemini").map((m) => m.id)).toEqual([
      "google/gemini-2.5-pro",
    ])
  })
})

describe("FleetPiInputBar streaming placeholder and ChatCommandPalette", () => {
  it("indicates steering vs follow-up queueing while streaming", () => {
    expect(resolveComposerPlaceholder("streaming", "all")).toBe(
      "Steer the current turn…"
    )
    expect(resolveComposerPlaceholder("streaming", "one-at-a-time")).toBe(
      "Queue a follow-up message…"
    )
    expect(resolveComposerPlaceholder("ready", "all", "Ask anything")).toBe(
      "Ask anything"
    )

    const html = renderToStaticMarkup(
      <FleetPiInputBar
        mode="agent"
        modelKey={undefined}
        models={[]}
        status="streaming"
        steeringMode="all"
        onOpenProvidersSettings={() => {}}
        insertPrompt={{ id: 1, text: "/tdd" }}
        onModeChange={() => {}}
        onModelChange={() => {}}
        onSend={() => {}}
        onStop={() => {}}
      />
    )
    expect(html).toContain('placeholder="Steer the current turn…"')
  })

  it("compiles and renders ChatCommandPalette with optional commands and no Keyboard checkmark bug", () => {
    const html = renderToStaticMarkup(
      <ChatCommandPalette
        open={false}
        onOpenChange={() => {}}
        mode="agent"
        onModeChange={() => {}}
        onNewSession={() => {}}
        onStop={() => {}}
        onResumeSession={() => {}}
        onSetRightPanel={() => {}}
        onThemeChange={() => {}}
        onOpenSettings={() => {}}
        onOpenModelPicker={() => {}}
        onForkSession={() => {}}
        onCloseRightPanel={() => {}}
        hasOpenRightPanel
        sessions={[]}
        isStreaming={false}
        themePreference="dark"
      />
    )
    expect(html).not.toContain("lucide-keyboard")
  })

  it("renders PermissionSelector in composer and Settings AgentLoopSection", () => {
    const manualHtml = renderToStaticMarkup(
      <PermissionSelector value="manual" onChange={() => {}} />
    )
    expect(manualHtml).toContain('aria-label="Select tool permissions"')
    expect(manualHtml).toContain("Manual")
    expect(manualHtml).not.toContain("text-warning-foreground")

    const fullHtml = renderToStaticMarkup(
      <PermissionSelector value="full" onChange={() => {}} />
    )
    expect(fullHtml).toContain("Full Permission")
    expect(fullHtml).toContain("text-warning-foreground")

    const agentBarHtml = renderToStaticMarkup(
      <FleetPiInputBar
        mode="agent"
        permissionMode="auto"
        onPermissionModeChange={() => {}}
        modelKey={undefined}
        models={[]}
        status="ready"
        onModeChange={() => {}}
        onModelChange={() => {}}
        onSend={() => {}}
        onStop={() => {}}
      />
    )
    expect(agentBarHtml).toContain('aria-label="Select tool permissions"')
    expect(agentBarHtml).toContain("Auto")

    const planBarHtml = renderToStaticMarkup(
      <FleetPiInputBar
        mode="plan"
        permissionMode="full"
        onPermissionModeChange={() => {}}
        modelKey={undefined}
        models={[]}
        status="ready"
        onModeChange={() => {}}
        onModelChange={() => {}}
        onSend={() => {}}
        onStop={() => {}}
      />
    )
    expect(planBarHtml).not.toContain('aria-label="Select tool permissions"')

    const agentLoopHtml = renderToStaticMarkup(
      <AgentLoopSection
        saving={false}
        onSave={() => Promise.resolve()}
        settings={{
          compaction: {
            enabled: true,
            reserveTokens: 1000,
            keepRecentTokens: 2000,
          },
          enableSkillCommands: true,
          extensions: [],
          followUpMode: "one-at-a-time",
          packages: [],
          permissionMode: "auto",
          prompts: [],
          retry: { enabled: true, maxRetries: 2, baseDelayMs: 500 },
          skills: [],
          steeringMode: "all",
          themes: [],
          transport: "auto",
        }}
      />
    )
    expect(agentLoopHtml).toContain("Tool permissions")
    expect(agentLoopHtml).toContain(
      "Auto-approve workspace edits and read-only shell"
    )
  })

  it("shows Loading models state and disables Send while models load", () => {
    const loadingTriggerHtml = renderToStaticMarkup(
      <ModelPicker models={[]} isLoading />
    )
    expect(loadingTriggerHtml).toContain("Loading models…")

    const idleTriggerHtml = renderToStaticMarkup(<ModelPicker models={[]} />)
    expect(idleTriggerHtml).toContain("Auto")
    expect(idleTriggerHtml).not.toContain("Loading models…")

    const barHtml = renderToStaticMarkup(
      <FleetPiInputBar
        mode="agent"
        modelKey={undefined}
        models={[]}
        status="ready"
        value="draft"
        isLoadingModels
        isSendDisabled
        onModeChange={() => {}}
        onModelChange={() => {}}
        onSend={() => {}}
        onStop={() => {}}
      />
    )
    expect(barHtml).toContain("Loading models…")
    expect(barHtml).toMatch(/<button[^>]*aria-label="Send"[^>]*disabled=""/)
  })
})
