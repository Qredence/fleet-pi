import { mkdirSync, realpathSync } from "node:fs"
import { resolve } from "node:path"

import { getErrorMessage } from "./error-message"
import { isDeployedChatRuntimeSurface } from "./runtime/deployed-chat-runtime"
import {
  collectDiagnostics,
  resolveDefaultModelSelection,
} from "./runtime/diagnostics"
import { createSessionServices } from "./runtime/session-factory"
import {
  HOSTED_EPHEMERAL_SESSION_BASE,
  resolveHostedUserSessionDir,
} from "./session-paths"

import type { AgentSessionServices } from "@earendil-works/pi-coding-agent"

export {
  collectDiagnostics,
  createSessionServices,
  getErrorMessage,
  resolveDefaultModelSelection,
}

export function getSessionDir(
  repoRoot: string,
  services: AgentSessionServices,
  options: { userId?: string } = {}
) {
  if (isDeployedChatRuntimeSurface()) {
    const sessionDir = options.userId
      ? resolveHostedUserSessionDir(options.userId)
      : HOSTED_EPHEMERAL_SESSION_BASE
    mkdirSync(sessionDir, { recursive: true })
    return sessionDir
  }

  const configuredSessionDir = services.settingsManager.getSessionDir()
  const sessionDir = configuredSessionDir
    ? resolve(repoRoot, configuredSessionDir)
    : getDefaultRepoSessionDir(repoRoot)

  mkdirSync(sessionDir, { recursive: true })
  return sessionDir
}

export function safeRealpath(path: string) {
  try {
    return realpathSync(resolve(path))
  } catch {
    return undefined
  }
}

function getDefaultRepoSessionDir(repoRoot: string) {
  return resolve(repoRoot, ".fleet", "sessions")
}
