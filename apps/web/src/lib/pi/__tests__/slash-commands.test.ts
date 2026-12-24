import { describe, expect, it } from "vitest"

import {
  WEB_BUILTIN_SLASH_COMMANDS,
  buildSlashCommands,
  isWebBuiltinSlashCommand,
  parseSlashInput,
  resolveLocalSlashAction,
} from "../slash-commands"

describe("slash commands", () => {
  it("lists discovery builtins without unfinished package/oauth aliases", () => {
    const names = WEB_BUILTIN_SLASH_COMMANDS.map((command) => command.name)
    expect(names).toContain("model")
    expect(names).toContain("settings")
    expect(names).toContain("new")
    expect(names).toContain("session")
    expect(names).toContain("config")
    expect(names).not.toContain("install")
    expect(names).not.toContain("login")
    expect(names).not.toContain("logout")
    expect(names).not.toContain("compact")
    expect(names).not.toContain("reload")
  })

  it("falls back to builtins when command catalog is loading or empty", () => {
    const empty = buildSlashCommands(null, true, { commands: [] })
    const loading = buildSlashCommands(null, true, undefined)
    expect(empty.map((item) => item.id)).toEqual(
      WEB_BUILTIN_SLASH_COMMANDS.map((command) => command.name)
    )
    expect(loading.map((item) => item.id)).toEqual(
      WEB_BUILTIN_SLASH_COMMANDS.map((command) => command.name)
    )
  })

  it("still returns builtins when skill commands are disabled and resources missing", () => {
    const suggestions = buildSlashCommands(null, false)
    expect(suggestions.some((item) => item.id === "model")).toBe(true)
  })

  it("uses API catalog when present", () => {
    const suggestions = buildSlashCommands(null, true, {
      commands: [
        {
          name: "fleet-pi-orientation",
          description: "Project orientation",
          argumentHint: "",
        },
      ],
    })
    expect(suggestions).toEqual([
      {
        id: "fleet-pi-orientation",
        label: "/fleet-pi-orientation",
        value: "/fleet-pi-orientation ",
        description: "Project orientation",
      },
    ])
  })

  it("preserves argumentHint and description on builtin, catalog, and resource commands", () => {
    const builtins = buildSlashCommands(null, false)
    const modelCmd = builtins.find((item) => item.id === "model")
    expect(modelCmd).toEqual({
      id: "model",
      label: "/model",
      value: "/model [provider/id] ",
      description: "Open the model picker",
      argumentHint: "[provider/id]",
    })

    const fromCatalog = buildSlashCommands(null, true, {
      commands: [
        {
          name: "review",
          description: "Review recent diff",
          argumentHint: "[branch]",
        },
      ],
    })
    expect(fromCatalog).toEqual([
      {
        id: "review",
        label: "/review",
        value: "/review [branch] ",
        description: "Review recent diff",
        argumentHint: "[branch]",
      },
    ])

    const fromResources = buildSlashCommands(
      {
        packages: [],
        skills: [],
        prompts: [
          {
            name: "audit",
            description: "Run audit prompt",
            argumentHint: "<path>",
          },
        ],
        extensions: [],
        themes: [],
        agentsFiles: [],
        diagnostics: [],
      },
      true
    )
    expect(fromResources.find((item) => item.id === "audit")).toEqual({
      id: "audit",
      label: "/audit",
      value: "/audit <path> ",
      description: "Run audit prompt",
      argumentHint: "<path>",
    })
  })

  it("parses slash input with optional args", () => {
    expect(parseSlashInput("/model google/gemini-3.5-flash:high")).toEqual({
      command: "model",
      args: "google/gemini-3.5-flash:high",
    })
    expect(parseSlashInput("  /settings  ")).toEqual({
      command: "settings",
      args: "",
    })
    expect(parseSlashInput("hello")).toBeNull()
  })

  it("detects builtin command names", () => {
    expect(isWebBuiltinSlashCommand("settings")).toBe(true)
    expect(isWebBuiltinSlashCommand("reload")).toBe(false)
    expect(isWebBuiltinSlashCommand("fleet-pi-orientation")).toBe(false)
  })

  it("resolves local UI actions for builtins", () => {
    expect(resolveLocalSlashAction("model")).toEqual({
      type: "open-model-picker",
      modelKey: undefined,
    })
    expect(
      resolveLocalSlashAction("model", "google/gemini-3.5-flash:high")
    ).toEqual({
      type: "open-model-picker",
      modelKey: "google/gemini-3.5-flash",
    })
    expect(resolveLocalSlashAction("models")).toEqual({
      type: "open-settings",
      tab: "llm-models",
    })
    expect(resolveLocalSlashAction("settings")).toEqual({
      type: "open-settings",
      tab: "appearance",
    })
    expect(resolveLocalSlashAction("config")).toEqual({
      type: "open-settings",
      tab: "pi-harness",
    })
    expect(resolveLocalSlashAction("new")).toEqual({ type: "new-session" })
    expect(resolveLocalSlashAction("session")).toEqual({
      type: "show-session",
    })
    expect(resolveLocalSlashAction("fleet-pi-orientation")).toBeNull()
  })
})
