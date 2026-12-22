import { getActiveSessionRecords } from "./active-sessions"
import {
  applyProjectSettingsToServices,
  applyRuntimeSettingsOverrides,
} from "./apply-project-settings"
import { NoChatModelAvailableError } from "./default-chat-model"
import { usesDatabaseBackedProjectSettings } from "./deployed-chat-runtime"
import { resolveDefaultModelSelection } from "./diagnostics"
import { resolveProjectSettings } from "./durable-project-settings"
import { replaceIsolatedProjectSettings } from "./isolated-project-settings"
import { applyModelSelection } from "./model-catalog"
import { reconcileRuntimeOccModel } from "./openai-chat-completions-compat"
import { applyRuntimeAuth } from "./session-factory"
import { normalizeChatThinkingLevel } from "./thinking-level"
import { RESOURCE_SETTING_KEYS } from "./types"

import type { ActiveSessionRecord } from "./active-sessions"
import type { ChatPiSettingsUpdate } from "@workspace/pi-protocol/chat-protocol"

/**
 * Reloads a session runtime's settings, project configuration, resources, model selection, and authentication.
 *
 * @param record - The active session record whose runtime should be reloaded
 * @param update - Optional settings update that may require resource reloading and reapplication of the configured default model
 * @param projectRoot - Optional project root used to resolve project settings
 */
async function reloadRuntimeForRecord(
  record: ActiveSessionRecord,
  update?: ChatPiSettingsUpdate,
  projectRoot?: string
) {
  const { runtime } = record
  const resourceReloadRequired =
    update && RESOURCE_SETTING_KEYS.some((key) => update[key] !== undefined)

  const merged = await resolveProjectSettings({
    userId: record.userId,
    projectRoot,
  })
  const databaseBacked = usesDatabaseBackedProjectSettings()
  if (databaseBacked) {
    await replaceIsolatedProjectSettings(
      runtime.services.settingsManager,
      merged
    )
  } else {
    await runtime.services.settingsManager.reload()
    applyProjectSettingsToServices(runtime.services, merged)
  }

  if (resourceReloadRequired || databaseBacked) {
    await runtime.services.resourceLoader.reload()
    if (!databaseBacked) {
      applyRuntimeSettingsOverrides(runtime.services, merged)
    }
  }

  if (update) {
    const { defaultProvider, defaultModel } = resolveDefaultModelSelection(
      runtime.services.settingsManager
    )
    // Only (re)assert a model the user actually configured; never apply a
    // platform default when none is set.
    if (defaultProvider && defaultModel) {
      const defaultThinkingLevel =
        runtime.services.settingsManager.getDefaultThinkingLevel()

      try {
        await applyModelSelection(
          runtime,
          {
            provider: defaultProvider,
            id: defaultModel,
            thinkingLevel: normalizeChatThinkingLevel(defaultThinkingLevel),
          },
          record.userId
        )
      } catch (error) {
        // Disabling a default is a valid settings edit. The next turn must choose an enabled model.
        if (!(error instanceof NoChatModelAvailableError)) throw error
      }
    }
  }

  await applyRuntimeAuth(runtime.services, { userId: record.userId })
}

export async function hotReloadActiveRuntimes(
  update: ChatPiSettingsUpdate,
  projectRoot?: string
) {
  for (const record of getActiveSessionRecords().values()) {
    await reloadRuntimeForRecord(record, update, projectRoot)
  }
}

export async function hotReloadActiveRuntimesForUser(
  userId: string,
  update?: ChatPiSettingsUpdate,
  projectRoot?: string
) {
  for (const record of getActiveSessionRecords().values()) {
    if (record.userId !== userId) continue
    await reloadRuntimeForRecord(record, update, projectRoot)
  }
}

export async function hotReloadProviderAuthForActiveRuntimes() {
  for (const record of getActiveSessionRecords().values()) {
    await applyRuntimeAuth(record.runtime.services, { userId: record.userId })
    reconcileRuntimeOccModel(record.runtime, record.userId)
  }
}
