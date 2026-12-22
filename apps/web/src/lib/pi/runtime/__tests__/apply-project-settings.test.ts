import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  rmSync,
  mkdirSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  DefaultResourceLoader,
  SettingsManager,
} from "@earendil-works/pi-coding-agent"
import { afterEach, describe, expect, it } from "vitest"

import { applyProjectSettingsToServices } from "../apply-project-settings"
import { hydrateSessionServicesSettings } from "../durable-project-settings"
import {
  createIsolatedProjectSettings,
  replaceIsolatedProjectSettings,
} from "../isolated-project-settings"

import type { AgentSessionServices } from "@earendil-works/pi-coding-agent"

const originalHosted = process.env.FLEET_PI_DEPLOYMENT

afterEach(() => {
  if (originalHosted === undefined) delete process.env.FLEET_PI_DEPLOYMENT
  else process.env.FLEET_PI_DEPLOYMENT = originalHosted
})

describe("applyProjectSettingsToServices", () => {
  it("applies transient skill and queue preferences without writing global or project files", async () => {
    delete process.env.FLEET_PI_DEPLOYMENT
    const root = mkdtempSync(join(tmpdir(), "pi-overrides-"))
    try {
      const global = join(root, "settings.json")
      mkdirSync(join(root, ".pi"))
      const project = join(root, ".pi", "settings.json")
      const original = JSON.stringify({
        enableSkillCommands: false,
        steeringMode: "one-at-a-time",
        followUpMode: "one-at-a-time",
      })
      writeFileSync(global, original)
      writeFileSync(project, "{}\n")
      const manager = SettingsManager.create(root, root)
      for (let i = 0; i < 2; i++) {
        await manager.reload()
        expect(manager.getEnableSkillCommands()).toBe(false)
        applyProjectSettingsToServices(
          { settingsManager: manager } as AgentSessionServices,
          {
            enabledModels: [],
            defaultThinkingLevel: "high",
            enableSkillCommands: true,
            steeringMode: "all",
            followUpMode: "all",
          }
        )
        await manager.flush()
        expect(manager.getEnableSkillCommands()).toBe(true)
        expect(manager.getEnabledModels()).toEqual([])
        expect(manager.getDefaultThinkingLevel()).toBe("high")
        expect(manager.getSteeringMode()).toBe("all")
        expect(manager.getFollowUpMode()).toBe("all")
        expect(readFileSync(global, "utf8")).toBe(original)
        expect(readFileSync(project, "utf8")).toBe("{}\n")
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("replaces hosted defaults and preserves explicit clears after reload", async () => {
    const manager = createIsolatedProjectSettings({
      defaultProvider: "old",
      defaultModel: "old",
      enabledModels: ["old/model"],
    })
    await replaceIsolatedProjectSettings(manager, {
      defaultProvider: "custom+demo",
      defaultModel: "demo",
      enabledModels: [],
    })
    await manager.reload()
    expect(manager.getProjectSettings()).toMatchObject({
      defaultProvider: "custom+demo",
      defaultModel: "demo",
      enabledModels: [],
    })
    await replaceIsolatedProjectSettings(manager, {})
    await manager.reload()
    expect(manager.getDefaultProvider()).toBeUndefined()
    expect(manager.getDefaultModel()).toBeUndefined()
    expect(manager.getEnabledModels()).toBeUndefined()
  })

  it("preserves transient preferences after DefaultResourceLoader.reload()", async () => {
    delete process.env.FLEET_PI_DEPLOYMENT
    const root = mkdtempSync(join(tmpdir(), "pi-hydrate-reload-"))
    try {
      const global = join(root, "settings.json")
      mkdirSync(join(root, ".pi"))
      const project = join(root, ".pi", "settings.json")
      const original = JSON.stringify({
        enableSkillCommands: false,
        defaultThinkingLevel: "low",
        steeringMode: "one-at-a-time",
        followUpMode: "one-at-a-time",
      })
      writeFileSync(global, original)
      // Override base npm packages so the real loader stays offline.
      writeFileSync(project, JSON.stringify({ packages: [] }))

      const settingsManager = SettingsManager.create(root, root)
      const resourceLoader = new DefaultResourceLoader({
        cwd: root,
        agentDir: root,
        settingsManager,
        noExtensions: true,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
      })
      const services = {
        settingsManager,
        resourceLoader,
        diagnostics: [],
      } as unknown as AgentSessionServices

      await hydrateSessionServicesSettings(services, { projectRoot: root })

      expect(settingsManager.getEnableSkillCommands()).toBe(true)
      expect(settingsManager.getDefaultThinkingLevel()).toBe("high")
      expect(settingsManager.getSteeringMode()).toBe("one-at-a-time")
      expect(settingsManager.getFollowUpMode()).toBe("one-at-a-time")
      expect(readFileSync(global, "utf8")).toBe(original)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
