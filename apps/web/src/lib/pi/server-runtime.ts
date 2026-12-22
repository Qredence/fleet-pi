import {
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  getAgentDir,
} from "@earendil-works/pi-coding-agent"

import {
  getSandboxWorkspaceFS,
  resolveUserSandboxContext,
} from "@/lib/daytona/resolve-user-sandbox-context"
import { SANDBOX_WORKSPACE_ROOT } from "@/lib/daytona/sandbox-prepare"
import {
  resolveDaytonaToolUser,
  trackDaytonaToolSession,
  untrackDaytonaToolSession,
} from "@/lib/daytona/tool-context"
import {
  getCachedUserSandbox,
  isDaytonaEnabled,
  releaseUserSandbox,
} from "@/lib/daytona/user-sandbox"
import { isHostedDeployment } from "@/lib/deployment/environment"
import { logger } from "@/lib/logger"

import {
  createSessionCircuitBreaker,
  createSessionFallbackError,
} from "./circuit-breaker"
import {
  CHAT_TOOL_ALLOWLIST,
  answerPlanDecision,
  applyPlanMode,
  clearPlanModeSession,
  createPlanToolPart,
  getPlanState,
  isPlanDecisionToolCall,
  resolveQuestionnaireAnswer,
  restorePlanModeSession,
  snapshotPlanModeSession,
} from "./plan-mode"
import {
  deleteActiveSessionRecord,
  getActiveSessionRecords,
  hasOtherActiveSessionForUser,
  setActiveSessionRecord,
} from "./runtime/active-sessions"
import { sessionHasRestorableModel } from "./runtime/default-chat-model"
import {
  resolveChatWorkspaceStatus,
  withoutWorkspaceTools,
} from "./runtime/fleet-pi-core-extensions"
import {
  applyModelSelection,
  assertEnabledChatModel,
  resolveModelSelection,
  resolveServerDefaultChatModel,
} from "./runtime/model-catalog"
import { reconcileRuntimeOccModel } from "./runtime/openai-chat-completions-compat"
import { applyRuntimeAuth } from "./runtime/session-factory"
import { resolveDaytonaRuntimeApiKey } from "./runtime/user-provider-secrets"
import { createSessionManager, isUsableSessionFile } from "./server-sessions"
import {
  collectDiagnostics,
  createSessionServices,
  getSessionDir,
  safeRealpath,
} from "./server-shared"

import type { PlanModeSessionSnapshot } from "./plan-mode"
import type { ActiveSessionRecord } from "./runtime/active-sessions"
import type { AppRuntimeContext } from "@/lib/app-runtime"
import type {
  AgentSessionRuntime,
  CreateAgentSessionRuntimeFactory,
} from "@earendil-works/pi-coding-agent"
import type {
  ChatMode,
  ChatModelSelection,
  ChatPlanAction,
  ChatQuestionAnswerRequest,
  ChatQuestionAnswerResponse,
  ChatSessionMetadata,
  ChatWorkspaceStatus,
} from "@workspace/pi-protocol/chat-protocol"

// Cap concurrent runtime instances to prevent unbounded memory growth
const MAX_CONCURRENT_RUNTIMES = 50

const DEFAULT_RUNTIME_TTL_MS = 600_000

function resolveRuntimeTtlMs(value: string | undefined) {
  const trimmed = value?.trim()
  if (!trimmed || !/^\d+$/.test(trimmed)) {
    return DEFAULT_RUNTIME_TTL_MS
  }

  const parsed = Number.parseInt(trimmed, 10)
  return Number.isSafeInteger(parsed) ? parsed : DEFAULT_RUNTIME_TTL_MS
}

const RUNTIME_TTL_MS = resolveRuntimeTtlMs(process.env.FLEET_PI_RUNTIME_TTL_MS)

type ChatRuntimeMetadata = ChatSessionMetadata & {
  mode?: ChatMode
  planAction?: ChatPlanAction
  userId?: string
  userEmail?: string
}

const runtimeRecords = getActiveSessionRecords()

async function invokeAgentSessionCreation(
  params: Parameters<typeof createAgentSessionFromServices>[0]
) {
  return createAgentSessionFromServices(params)
}

// Created lazily: opossum starts a stats interval in its constructor, and
// Cloudflare Workers forbid timers in global (module-load) scope.
let sessionCircuitBreaker:
  | ReturnType<
      typeof createSessionCircuitBreaker<
        Parameters<typeof invokeAgentSessionCreation>,
        Awaited<ReturnType<typeof invokeAgentSessionCreation>>
      >
    >
  | undefined

function getSessionCircuitBreaker() {
  if (sessionCircuitBreaker) return sessionCircuitBreaker
  const breaker = createSessionCircuitBreaker(invokeAgentSessionCreation)
  // Circuit breaker fallback with observability hooks
  breaker.fallback((error) => {
    // Log circuit breaker trip for observability
    const errorMessage = error instanceof Error ? error.message : String(error)
    logger.warn(
      { error: errorMessage },
      "[pi-runtime] session circuit breaker triggered"
    )
    throw createSessionFallbackError()
  })
  sessionCircuitBreaker = breaker
  return breaker
}

export function retainPiRuntime(runtime: AgentSessionRuntime, userId?: string) {
  const record = trackRuntime(runtime, userId)
  if (record.disposeTimer) {
    clearTimeout(record.disposeTimer)
    record.disposeTimer = undefined
  }

  record.retainCount = (record.retainCount ?? 0) + 1
  let released = false
  return () => {
    if (
      released ||
      record.runtime !== runtime ||
      runtimeRecords.get(record.sessionId) !== record
    )
      return
    released = true
    record.retainCount = (record.retainCount ?? 1) - 1
    if (!record.retainCount) scheduleRuntimeDisposal(record)
  }
}

export async function abortActiveSession(metadata: ChatRuntimeMetadata) {
  const active = findRuntimeRecord(metadata)
  if (!active) return false

  const { session } = active.runtime
  if (!session.isStreaming) return false

  session.abortBash()
  session.abortRetry()
  session.abortCompaction()
  await session.abort()
  return true
}

export function evictPiRuntimeForDeletedSession(input: {
  sessionId: string
  sessionFile?: string
  userId?: string
}) {
  const active =
    runtimeRecords.get(input.sessionId) ??
    findRuntimeRecord({
      sessionId: input.sessionId,
      sessionFile: input.sessionFile,
      userId: input.userId,
    })
  if (!active) return

  disposeRuntimeRecord(active)
}

export function evictAllPiRuntimesForUser(userId: string) {
  // Map iteration tolerates deleting the current entry, which
  // `disposeRuntimeRecord` does, so no defensive copy is needed here.
  for (const record of runtimeRecords.values()) {
    if (record.userId === userId) {
      disposeRuntimeRecord(record)
    }
  }
}

function disposeRuntimeRecord(
  record: ActiveSessionRecord,
  options: { keepSandboxForUserId?: string } = {}
) {
  if (record.disposeTimer) {
    clearTimeout(record.disposeTimer)
    record.disposeTimer = undefined
  }

  clearPlanModeSession(record.sessionId)
  deleteActiveSessionRecord(record.sessionId)
  untrackDaytonaToolSession(record.sessionId, record.sessionFile)
  if (
    record.userId &&
    record.userId !== options.keepSandboxForUserId &&
    !hasOtherActiveSessionForUser(record.userId, record.sessionId)
  ) {
    void releaseUserSandbox(record.userId)
  }
  void record.runtime.dispose()
}

// Disposes a runtime that is being replaced by a newer one for the same
// session. Unlike disposeRuntimeRecord, it keeps the active-session record
// (the record is immediately reassigned to the new runtime) and does not
// release the user's sandbox (the replacement runtime still needs it).
function disposeReplacedRuntime(
  record: ActiveSessionRecord,
  clearPlanState = true
) {
  if (clearPlanState) clearPlanModeSession(record.sessionId)
  untrackDaytonaToolSession(record.sessionId, record.sessionFile)
  void record.runtime.dispose()
}

export async function queuePromptOnActiveSession(
  metadata: ChatRuntimeMetadata,
  prompt: string,
  streamingBehavior: "steer" | "followUp"
) {
  const active = findRuntimeRecord(metadata)
  const session = active?.runtime.session
  if (!active || !session?.isStreaming) return undefined

  assertEnabledChatModel(active.runtime.services, session.model)
  await session.prompt(prompt, {
    expandPromptTemplates: true,
    streamingBehavior,
  })

  return {
    steering: [...session.getSteeringMessages()],
    followUp: [...session.getFollowUpMessages()],
  }
}

export async function createPiRuntime(
  context: AppRuntimeContext,
  metadata: ChatRuntimeMetadata,
  modelSelection?: ChatModelSelection
) {
  if (!metadata.sessionFile) {
    const reusable = findRuntimeRecord(metadata)
    if (reusable) {
      return tryReuseRuntime(
        reusable,
        modelSelection,
        metadata,
        collectDiagnostics(reusable.runtime.services)
      )
    }
  }

  const daytona = await resolveDaytonaWorkspaceForUser(context, metadata)
  const workspace = resolveChatWorkspaceStatus({
    daytonaEnabled: daytona.enabled,
    hostedDeployment: isHostedDeployment(),
  })

  const services = await createSessionServices(context, undefined, {
    userId: metadata.userId,
    workspace,
  })
  const requestDiagnostics = collectDiagnostics(services)
  const sessionDir = getSessionDir(context.projectRoot, services, {
    userId: metadata.userId,
  })
  const reusable = metadata.sessionFile
    ? isUsableSessionFile(metadata.sessionFile, sessionDir)
      ? findRuntimeRecord(metadata)
      : undefined
    : undefined

  if (reusable) {
    return tryReuseRuntime(
      reusable,
      modelSelection,
      metadata,
      requestDiagnostics
    )
  }

  const { sessionManager, sessionReset } = await createSessionManager(
    metadata,
    context.projectRoot,
    sessionDir,
    { userId: metadata.userId }
  )
  const sessionId = sessionManager.getSessionId()
  const sessionFile = sessionManager.getSessionFile()
  // Only track Daytona sessions when enabled — adapter fail-closed uses this.
  if (daytona.enabled) {
    trackDaytonaToolSession(sessionId, sessionFile, metadata.userId)
    if (daytona.warmUp) {
      void daytona.warmUp.catch((error) => {
        logger.debug(
          { error, userId: metadata.userId },
          "[daytona] clearing fail-closed tracking after warm-up failure"
        )
        untrackDaytonaToolSession(sessionId, sessionFile)
      })
    }
  }
  // Reuse the already-created services instead of creating new ones
  const createRuntime: CreateAgentSessionRuntimeFactory = async ({
    cwd: _cwd,
    agentDir: _runtimeAgentDir,
    sessionManager: runtimeSessionManager,
    sessionStartEvent,
    projectTrustContext: _trust,
  }) => {
    const { model, thinkingLevel } = resolveModelSelection(
      services,
      modelSelection,
      metadata.userId
    )

    await applyRuntimeAuth(services, { userId: metadata.userId })

    // No model from the client (e.g. sent before the picker loaded): resolve
    // the default here so Pi never falls back to its hard-coded provider
    // defaults. Sessions with a restorable model keep Pi's restore path.
    const initialModel =
      model ??
      (sessionHasRestorableModel(runtimeSessionManager, services)
        ? undefined
        : await resolveServerDefaultChatModel(services, metadata.userId))

    // Eager warm-up ran above when Daytona is enabled. Fleet adapter extension
    // owns sandbox tool registration (not customTools). Stock npm:@daytona/pi
    // is excluded from the web resource loader.

    const result = await getSessionCircuitBreaker().fire({
      services,
      sessionManager: runtimeSessionManager,
      sessionStartEvent,
      model: initialModel,
      thinkingLevel,
      tools: CHAT_TOOL_ALLOWLIST,
    })

    return {
      ...result,
      services,
      diagnostics: services.diagnostics,
    }
  }
  let runtime: AgentSessionRuntime | undefined
  let existingPlanSnapshot:
    | {
        sessionId: string
        runtime: AgentSessionRuntime
        snapshot: PlanModeSessionSnapshot
      }
    | undefined
  try {
    runtime = await createAgentSessionRuntime(createRuntime, {
      cwd: context.projectRoot,
      agentDir: process.env.PI_AGENT_DIR ?? getAgentDir(),
      sessionManager,
    })
    reconcileRuntimeOccModel(runtime, metadata.userId)
    assertEnabledChatModel(runtime.services, runtime.session.model)
    const { existing } = assertCanTrackRuntime(runtime)
    if (existing && existing.runtime !== runtime) {
      existingPlanSnapshot = {
        sessionId: runtime.session.sessionId,
        runtime: existing.runtime,
        snapshot: snapshotPlanModeSession(runtime.session.sessionId),
      }
    }
    runtimeWorkspaceStatus.set(runtime, workspace)
    applyPlanMode(runtime, metadata.mode, metadata.planAction)
    applyWorkspaceToolRestriction(runtime)
    trackRuntime(runtime, metadata.userId, { clearPlanStateOnReplace: false })
  } catch (error) {
    const targetSessionId = runtime?.session.sessionId ?? sessionId
    if (
      existingPlanSnapshot &&
      runtimeRecords.get(existingPlanSnapshot.sessionId)?.runtime ===
        existingPlanSnapshot.runtime
    ) {
      restorePlanModeSession(
        existingPlanSnapshot.sessionId,
        existingPlanSnapshot.snapshot
      )
    } else if (!runtimeRecords.has(targetSessionId)) {
      clearPlanModeSession(targetSessionId)
    }
    if (daytona.enabled && !runtimeRecords.has(sessionId)) {
      untrackDaytonaToolSession(sessionId, sessionFile)
    }
    await runtime?.dispose()
    throw error
  }

  return {
    runtime,
    workspace,
    diagnostics: collectDiagnostics(
      runtime.services,
      runtime.modelFallbackMessage
    ),
    sessionReset,
  }
}

// Resolves Daytona per-user state for a chat request: applies a cached sandbox
// to the context (workspaceFS + sandbox workspace root) or kicks off a
// background warm-up. Mutates `context` exactly as the inline block did.
async function resolveDaytonaWorkspaceForUser(
  context: AppRuntimeContext,
  metadata: ChatRuntimeMetadata
): Promise<{ enabled: boolean; warmUp: Promise<unknown> | undefined }> {
  if (isHostedDeployment()) {
    return { enabled: false, warmUp: undefined }
  }
  const daytonaApiKey = await resolveDaytonaRuntimeApiKey(metadata.userId)
  const enabled = isDaytonaEnabled(metadata.userId, daytonaApiKey)
  if (!enabled || context.workspaceFS || !metadata.userId) {
    return { enabled, warmUp: undefined }
  }

  const cachedSandbox = getCachedUserSandbox(metadata.userId)
  if (cachedSandbox) {
    context.workspaceFS = getSandboxWorkspaceFS(cachedSandbox.sandbox)
    context.workspaceRoot = SANDBOX_WORKSPACE_ROOT
    return { enabled, warmUp: undefined }
  }

  const warmUp = resolveUserSandboxContext({
    userId: metadata.userId,
    userEmail: metadata.userEmail,
    apiKey: daytonaApiKey!,
    surface: "chat",
  })
  // Mark the background warm-up handled immediately. The caller attaches its
  // own handler only after further awaits (and not at all on the runtime-reuse
  // path), so a fast rejection (e.g. a volume still in `pending_create`) would
  // otherwise surface as an unhandled rejection and crash the server process.
  warmUp.catch((error: unknown) => {
    logger.warn(
      { error, userId: metadata.userId },
      "[daytona] background warm-up failed"
    )
  })

  return { enabled, warmUp }
}

// Reuse path for a still-active runtime record: cancels the disposal timer,
// bumps lastUsedAt, applies the new model selection and plan mode, and merges
// request diagnostics with the runtime diagnostics (de-duplicated). Failures
// schedule disposal and propagate so a broken runtime is not reused again.
async function tryReuseRuntime(
  record: ActiveSessionRecord,
  modelSelection: ChatModelSelection | undefined,
  metadata: ChatRuntimeMetadata,
  requestDiagnostics: Array<string>
) {
  if (record.disposeTimer) {
    clearTimeout(record.disposeTimer)
    record.disposeTimer = undefined
  }
  record.lastUsedAt = Date.now()
  try {
    await applyModelSelection(record.runtime, modelSelection, metadata.userId)
    applyPlanMode(record.runtime, metadata.mode, metadata.planAction)
    applyWorkspaceToolRestriction(record.runtime)
  } catch (error) {
    if (!record.retainCount) scheduleRuntimeDisposal(record)
    throw error
  }
  return {
    runtime: record.runtime,
    workspace: runtimeWorkspaceStatus.get(record.runtime),
    sessionReset: false,
    diagnostics: mergeDiagnostics(
      requestDiagnostics,
      collectDiagnostics(
        record.runtime.services,
        record.runtime.modelFallbackMessage
      )
    ),
  }
}

// Workspace tool availability per live runtime (set when it is created).
const runtimeWorkspaceStatus = new WeakMap<
  AgentSessionRuntime,
  ChatWorkspaceStatus
>()

/**
 * Without a workspace (hosted deploy, no Daytona key) drop file/shell/search
 * tools from the active set; plan mode re-applies tool sets every request, so
 * this runs after each applyPlanMode.
 */
export function applyWorkspaceToolRestriction(runtime: AgentSessionRuntime) {
  const status = runtimeWorkspaceStatus.get(runtime)
  if (!status || status.toolsAvailable) return
  const session = runtime.session
  session.setActiveToolsByName(
    withoutWorkspaceTools(session.getActiveToolNames())
  )
}

function mergeDiagnostics(...diagnosticLists: Array<Array<string>>) {
  return [...new Set(diagnosticLists.flat())]
}

export function answerChatQuestion(
  request: ChatQuestionAnswerRequest & { userId?: string }
): ChatQuestionAnswerResponse {
  if (isPlanDecisionToolCall(request.toolCallId)) {
    const active = findRuntimeRecord(request)
    if (!active) {
      return {
        ok: false,
        message:
          "Plan session is no longer active. Send a new message to continue.",
      }
    }
    if (
      !matchesPendingPlanDecisionToolCall(active.runtime, request.toolCallId)
    ) {
      return {
        ok: false,
        message: "Plan question is no longer active.",
      }
    }
    return answerPlanDecision(active.runtime, request.answer)
  }

  const active =
    request.sessionId || request.sessionFile
      ? findRuntimeRecord(request)
      : undefined
  if (
    (request.userId !== undefined ||
      request.sessionFile !== undefined ||
      (request.sessionId !== undefined &&
        runtimeRecords.has(request.sessionId))) &&
    !active
  ) {
    return {
      ok: false,
      message: "Question is no longer active.",
    }
  }
  const expectedSessionId = active?.sessionId ?? request.sessionId
  const ok = resolveQuestionnaireAnswer(
    request.toolCallId,
    request.answer,
    expectedSessionId
  )
  return ok
    ? { ok: true }
    : {
        ok: false,
        message: "Question is no longer active.",
      }
}

function findRuntimeRecord(metadata: ChatRuntimeMetadata) {
  const matchesUser = (active: ActiveSessionRecord) =>
    metadata.userId === undefined || active.userId === metadata.userId

  if (metadata.sessionFile) {
    const requested = safeRealpath(metadata.sessionFile)
    if (!requested) {
      if (!metadata.sessionId) return undefined
      const active = runtimeRecords.get(metadata.sessionId)
      if (!active?.sessionFile) return undefined

      return active.sessionFile === metadata.sessionFile && matchesUser(active)
        ? active
        : undefined
    }

    for (const active of runtimeRecords.values()) {
      if (
        active.sessionFile &&
        matchesUser(active) &&
        (active.sessionFile === metadata.sessionFile ||
          safeRealpath(active.sessionFile) === requested)
      ) {
        return active
      }
    }

    return undefined
  }

  if (!metadata.sessionId) return undefined
  const active = runtimeRecords.get(metadata.sessionId)
  return active && matchesUser(active) ? active : undefined
}

function assertCanTrackRuntime(runtime: AgentSessionRuntime) {
  const existing = runtimeRecords.get(runtime.session.sessionId)
  if (!existing && runtimeRecords.size >= MAX_CONCURRENT_RUNTIMES) {
    const oldest = getOldestIdleRuntime()
    if (!oldest)
      throw new Error(
        "All chat sessions are busy. Try again when a turn finishes."
      )
    return { existing: undefined, evict: oldest }
  }
  if (existing && existing.runtime !== runtime) {
    if (existing.runtime.session.isStreaming)
      throw new Error("This session is already streaming.")
    if (existing.retainCount) throw new Error("This session is already in use.")
  }
  return { existing, evict: undefined }
}

function trackRuntime(
  runtime: AgentSessionRuntime,
  userId?: string,
  options: { clearPlanStateOnReplace?: boolean } = {}
) {
  const { clearPlanStateOnReplace = true } = options
  const session = runtime.session
  const { existing, evict } = assertCanTrackRuntime(runtime)
  if (evict) disposeRuntimeRecord(evict, { keepSandboxForUserId: userId })
  if (existing && existing.runtime !== runtime) {
    // A different runtime is being tracked for the same session. Cancel any
    // pending disposal for the current runtime and dispose it before replacing
    // it, so the old runtime is never left to leak and a stale timer can never
    // dispose the newly-assigned (in-use) runtime.
    if (existing.disposeTimer) {
      clearTimeout(existing.disposeTimer)
      existing.disposeTimer = undefined
    }
    disposeReplacedRuntime(existing, clearPlanStateOnReplace)
    existing.retainCount = 0
  }

  const record =
    existing ??
    ({
      runtime,
      sessionFile: session.sessionFile,
      sessionId: session.sessionId,
      lastUsedAt: Date.now(),
    } satisfies ActiveSessionRecord)

  record.runtime = runtime
  record.sessionFile = session.sessionFile
  record.sessionId = session.sessionId
  record.lastUsedAt = Date.now()
  if (userId) record.userId = userId
  // Re-bind only for Daytona sessions (warm cache or already tracked).
  if (
    userId &&
    (getCachedUserSandbox(userId) ||
      resolveDaytonaToolUser(session.sessionId, session.sessionFile))
  ) {
    trackDaytonaToolSession(session.sessionId, session.sessionFile, userId)
  }
  setActiveSessionRecord(session.sessionId, record)
  return record
}

function getOldestIdleRuntime() {
  let oldest: ActiveSessionRecord | undefined
  let oldestTimestamp = Number.MAX_SAFE_INTEGER // Start high, find minimum

  for (const record of runtimeRecords.values()) {
    if (
      !record.disposeTimer ||
      record.retainCount ||
      record.runtime.session.isStreaming
    )
      continue
    if (record.lastUsedAt < oldestTimestamp) {
      oldestTimestamp = record.lastUsedAt
      oldest = record
    }
  }
  return oldest
}

function scheduleRuntimeDisposal(record: ActiveSessionRecord) {
  record.lastUsedAt = Date.now()
  if (record.disposeTimer) {
    clearTimeout(record.disposeTimer)
    record.disposeTimer = undefined
  }

  const expectedRuntime = record.runtime
  record.disposeTimer = setTimeout(
    () => {
      if (
        runtimeRecords.get(record.sessionId) !== record ||
        record.runtime !== expectedRuntime ||
        record.retainCount
      )
        return
      if (record.runtime.session.isStreaming) {
        scheduleRuntimeDisposal(record)
        return
      }
      disposeRuntimeRecord(record)
    },
    record.runtime.session.isStreaming
      ? Math.max(1000, RUNTIME_TTL_MS)
      : RUNTIME_TTL_MS
  )
}

function matchesPendingPlanDecisionToolCall(
  runtime: AgentSessionRuntime,
  toolCallId: string | undefined
) {
  if (!toolCallId) return false

  const state = getPlanState(runtime)
  if (!state.pendingDecision || state.todos.length === 0) return false

  return (
    createPlanToolPart("pending-plan-decision", state)?.toolCallId ===
    toolCallId
  )
}

// Re-export runtime types for component library reuse
export type { ActiveSessionRecord } from "./runtime/active-sessions"
