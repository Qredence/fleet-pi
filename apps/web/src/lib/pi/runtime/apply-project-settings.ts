import { settingsValuesEqual } from "./project-settings-format"
import { normalizeChatThinkingLevel } from "./thinking-level"

import type {
  AgentSessionServices,
  CompactionSettings,
  PackageSource,
  RetrySettings,
} from "@earendil-works/pi-coding-agent"

type SettingsManager = AgentSessionServices["settingsManager"]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function asStringArray(value: unknown): Array<string> | undefined {
  if (!Array.isArray(value)) return undefined
  return value.filter((item): item is string => typeof item === "string")
}

function asPackageSources(value: unknown): Array<PackageSource> | undefined {
  if (!Array.isArray(value)) return undefined
  return value.filter(
    (item): item is PackageSource => typeof item === "string" || isRecord(item)
  )
}

/** Local resource paths seed the project. Preferences only affect this runtime.
 * Hosted sessions load a separate, isolated project snapshot. */
export function applyProjectSettingsToServices(
  services: AgentSessionServices,
  settings: Record<string, unknown>
) {
  const manager = services.settingsManager
  const project = manager.getProjectSettings()

  const packages = asPackageSources(settings.packages)
  if (packages && !settingsValuesEqual(project.packages, packages)) {
    manager.setProjectPackages(packages)
  }

  const skills = asStringArray(settings.skills)
  if (skills && !settingsValuesEqual(project.skills, skills)) {
    manager.setProjectSkillPaths(skills)
  }

  const extensions = asStringArray(settings.extensions)
  if (extensions && !settingsValuesEqual(project.extensions, extensions)) {
    manager.setProjectExtensionPaths(extensions)
  }

  const prompts = asStringArray(settings.prompts)
  if (prompts && !settingsValuesEqual(project.prompts, prompts)) {
    manager.setProjectPromptTemplatePaths(prompts)
  }

  const themes = asStringArray(settings.themes)
  if (themes && !settingsValuesEqual(project.themes, themes)) {
    manager.setProjectThemePaths(themes)
  }

  applyRuntimeSettingsOverrides(services, settings)
}

/** Reapply transient preferences without writing global or project settings.
 * `DefaultResourceLoader.reload()` reloads SettingsManager and clears overrides. */
export function applyRuntimeSettingsOverrides(
  services: AgentSessionServices,
  settings: Record<string, unknown>
) {
  const runtimeOverrides = buildRuntimeSettingsOverrides(settings)

  if (typeof settings.enableSkillCommands === "boolean") {
    runtimeOverrides.enableSkillCommands = settings.enableSkillCommands
  }

  const enabledModels = asStringArray(settings.enabledModels)
  if (enabledModels) runtimeOverrides.enabledModels = enabledModels
  const level = normalizeChatThinkingLevel(settings.defaultThinkingLevel)
  if (level) runtimeOverrides.defaultThinkingLevel = level

  if (
    settings.steeringMode === "all" ||
    settings.steeringMode === "one-at-a-time"
  ) {
    runtimeOverrides.steeringMode = settings.steeringMode
  }
  if (
    settings.followUpMode === "all" ||
    settings.followUpMode === "one-at-a-time"
  ) {
    runtimeOverrides.followUpMode = settings.followUpMode
  }

  if (Object.keys(runtimeOverrides).length > 0) {
    services.settingsManager.applyOverrides(runtimeOverrides)
  }
}

function buildRuntimeSettingsOverrides(settings: Record<string, unknown>) {
  const overrides: Parameters<SettingsManager["applyOverrides"]>[0] = {}

  if (isRecord(settings.compaction)) {
    const compaction: CompactionSettings = {}
    if (typeof settings.compaction.enabled === "boolean") {
      compaction.enabled = settings.compaction.enabled
    }
    if (typeof settings.compaction.reserveTokens === "number") {
      compaction.reserveTokens = settings.compaction.reserveTokens
    }
    if (typeof settings.compaction.keepRecentTokens === "number") {
      compaction.keepRecentTokens = settings.compaction.keepRecentTokens
    }
    if (Object.keys(compaction).length > 0) {
      overrides.compaction = compaction
    }
  }

  if (isRecord(settings.retry)) {
    const retry: RetrySettings = {}
    if (typeof settings.retry.enabled === "boolean") {
      retry.enabled = settings.retry.enabled
    }
    if (typeof settings.retry.maxRetries === "number") {
      retry.maxRetries = settings.retry.maxRetries
    }
    if (typeof settings.retry.baseDelayMs === "number") {
      retry.baseDelayMs = settings.retry.baseDelayMs
    }
    if (typeof settings.retry.maxAgentDelayMs === "number") {
      retry.maxAgentDelayMs = settings.retry.maxAgentDelayMs
    }
    if (Object.keys(retry).length > 0) {
      overrides.retry = retry
    }
  }

  if (
    settings.transport === "auto" ||
    settings.transport === "sse" ||
    settings.transport === "websocket"
  ) {
    overrides.transport = settings.transport
  }

  return overrides
}
