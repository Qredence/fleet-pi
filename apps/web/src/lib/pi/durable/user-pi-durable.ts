import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context"
import { createModels } from "@earendil-works/pi-ai"
import { RemoteCodemodeSandbox } from "@earendil-works/pi-codemode/portable"
import {
  AgentDoc,
  ConversationBusy,
  ConversationIdle,
  Harness,
  InboxDoc,
  LiveDoc,
  createRegistry,
} from "@earendil-works/pi-durable"
import { PiHarness } from "agents/harness/pi"
import { Lifecycle } from "agents/lifecycle"
import { DurableObject } from "cloudflare:workers"

import { loadUserProjectSettings } from "../../db/user-settings"
import {
  bindWorkerCtx,
  bindWorkerEnv,
  runInRequestScope,
} from "../../runtime/request-scope"
import {
  applyPlanModeSelection,
  attachPersistedPlanPart,
  isPlanDecisionToolCall,
  restorePlanState,
} from "../plan-state"
import { readMcpServers } from "../runtime/mcp-settings"

import {
  createDoWorkspaceStore,
  handleWorkspaceFsRequest,
} from "./do-workspace-store"
import { messagesFromEntries } from "./durable-events"
import {
  durableLoopSettingsFromProject,
  harnessSettingsFromLoop,
} from "./durable-loop-settings"
import { createDurableModels } from "./durable-model"
import { resolveDurableAgentModel } from "./durable-model-resolve"
import {
  HostedSandboxNotReadyError,
  hostedSandboxWarmUp,
  lookupHostedSandbox,
  prepareHostedSandbox,
} from "./durable-sandbox"
import { durableSessionId } from "./durable-session"
import {
  hostedChatStream,
  readHostedEntries,
  reconcileCommittedPlanState,
} from "./hosted-chat-stream"
import { listHostedSlashCommands } from "./hosted-commands"
import { registerHostedTurn } from "./hosted-harness"
import { decideHostedPlanAnswer } from "./hosted-plan-decision"
import { daytonaSandboxPort } from "./hosted-sandbox"
import { HOSTED_SANDBOX_ID_KEY } from "./hosted-sandbox-record"
import {
  createHostedSessionSummaryStore,
  refreshHostedSessionSummary,
  summarizeHostedSession,
  toPublicSessionSummary,
} from "./hosted-session-summaries"
import { QuestionnaireSignal, ToolApprovalSignal } from "./hosted-signals"
import { normalizePermissionMode } from "./hosted-tool-gate"
import { hostedWorkspaceReader } from "./hosted-workspace-context"
import { migratePiStorage } from "./migrate-pi-storage"
import { bundledSeedTemplate } from "./seed-template-bundle"

import type { PlanModeState } from "../plan-state"
import type { McpServerSetting } from "../runtime/mcp-settings"
import type { DoWorkspaceStore, WorkspaceFsRequest } from "./do-workspace-store"
import type { DurableLoopSettings } from "./durable-loop-settings"
import type {
  HostedSessionSummary,
  HostedTurnRequest,
} from "./hosted-agent-turn"
import type { HostedSandboxPort } from "./hosted-sandbox-env"
import type {
  HostedSessionSummaryStore,
  StoredSessionSummary,
} from "./hosted-session-summaries"
import type { HostedWorkspaceContext } from "./hosted-workspace-context"
import type { Models } from "@earendil-works/pi-ai"
import type { CodemodeRemote } from "@earendil-works/pi-codemode/portable"
import type {
  Conversation,
  ConversationId,
  HarnessSettings,
  ModelRef,
} from "@earendil-works/pi-durable"
import type {
  ChatMode,
  ChatModelSelection,
  ChatPermissionMode,
  ChatThinkingLevel,
} from "@workspace/pi-protocol/chat-protocol"
import type { DurableObjectState } from "cloudflare:workers"

const context = BACKGROUND_CONTEXT
const deletedConversationsKey = "fleet-pi:deleted-conversations"
const turnKey = "fleet-pi:active-turn"
// The old unscoped record has no reliable owner. Never attach it to a conversation.
const conversationPlanKey = (id: string) => "fleet-pi:plan-state:" + id

type StoredPlanState = Partial<PlanModeState> & {
  assistantId?: string
  version?: number
}

const storedPlanVersion = (stored: StoredPlanState | undefined) =>
  stored === undefined ? -1 : (stored.version ?? 0)

type HostedBindings = {
  CODEMODE_SANDBOX?: { getByName: (name: string) => CodemodeRemote }
}

type TurnConfiguration = {
  conversationId: string
  model?: ModelRef
  mode: ChatMode
  permissionMode?: ChatPermissionMode
  useDaytona: boolean
  loop: DurableLoopSettings
  /** Prompt for this turn. Missing only on an in-flight Pi 1.2 record. */
  prompt?: string
  /** MCP servers admitted with this turn. Missing only on an older record. */
  mcpServers?: Array<McpServerSetting>
}

type TurnRuntime = Awaited<ReturnType<typeof registerHostedTurn>> & {
  models: Models
  settings: HarnessSettings | undefined
}

const noModel = createModels()

/** One SQLite Durable Object per authenticated user. */
export class UserPiDurable extends DurableObject<HostedBindings> {
  #lifecycle: Lifecycle<HostedBindings>
  #harness: PiHarness
  #registry = createRegistry()
  #runtime: TurnRuntime | undefined
  #permissionMode: ChatPermissionMode = "manual"
  #workspaceContext:
    | { source: "do" | "volume"; context: HostedWorkspaceContext }
    | undefined
  #store: DoWorkspaceStore | undefined
  #summaries: HostedSessionSummaryStore | undefined
  #mutations = Promise.resolve()
  #ready: Promise<void>

  constructor(ctx: DurableObjectState, env: HostedBindings) {
    super(ctx, env)
    this.#ready = ctx.blockConcurrencyWhile(() => migratePiStorage(ctx))
    this.#harness = this.#newHarness()
    this.#lifecycle = new Lifecycle(this).use(this.#harness)
  }

  #newHarness() {
    return new PiHarness({
      harness: async ({ storage, context, instrument }) => {
        const pi = await Harness.open(
          storage,
          instrument({
            registry: this.#registry,
            models: () => this.#runtime?.models ?? noModel,
            settings: () => this.#runtime?.settings,
            env: () => this.#runtime?.environment,
          }),
          context
        )
        try {
          await this.#restoreRuntime(pi)
        } catch (error) {
          await pi.close(context)
          throw error
        }
        return pi
      },
    })
  }

  #scoped<T>(run: () => T) {
    return runInRequestScope(() => {
      bindWorkerEnv(this.env)
      bindWorkerCtx(this.ctx)
      return run()
    })
  }

  async alarm() {
    return this.#scoped(async () => {
      await this.#ready
      try {
        return await this.#lifecycle.alarm()
      } finally {
        const saved = await this.ctx.storage.get<TurnConfiguration>(turnKey)
        if (saved?.conversationId) {
          await this.#markSummaryDirtyAfterAlarm(saved.conversationId).catch(
            () => undefined
          )
        }
      }
    })
  }

  async fetch(request: Request): Promise<Response> {
    return this.#scoped(async () => {
      await this.#ready
      const url = new URL(request.url)
      const id = url.searchParams.get("id")
      if (url.pathname === "/hosted-sandbox-id" && request.method === "GET") {
        const sandboxId = await this.ctx.storage.get<string>(
          HOSTED_SANDBOX_ID_KEY
        )
        return Response.json({ sandboxId: sandboxId ?? null })
      }
      if (url.pathname === "/workspace/fs" && request.method === "POST") {
        const body = (await request.json()) as Partial<WorkspaceFsRequest>
        if (body.op === "stat" || body.op === "readdir" || body.op === "read") {
          return handleWorkspaceFsRequest(this.#workspaceStore(), body)
        }
        return this.#mutate(async () => {
          const response = await handleWorkspaceFsRequest(
            this.#workspaceStore(),
            body
          )
          if (
            response.ok &&
            body.op === "write" &&
            typeof body.path === "string"
          ) {
            this.#workspaceContext?.context.noteWrite(body.path)
          }
          return response
        })
      }
      if (url.pathname === "/data" && request.method === "DELETE") {
        return this.#mutate(() =>
          this.ctx.blockConcurrencyWhile(() => this.#eraseAll())
        )
      }
      try {
        await this.#lifecycle.start()
        switch (request.method + " " + url.pathname) {
          case "POST /agent":
            return await this.#mutate(() => this.#submit(request))
          case "POST /agent/abort":
            return await this.#mutate(() => this.#abort(id))
          case "POST /sessions":
            return await this.#mutate(() => this.#newSession())
          case "GET /sessions":
            return await this.#listSessions()
          case "GET /session":
            return await this.#readSession(id)
          case "GET /stream":
            return await this.#stream(id, request.signal)
          case "DELETE /session":
            return await this.#mutate(() => this.#deleteSession(id))
          case "POST /fork":
            return await this.#mutate(() => this.#fork(id))
          case "POST /signal":
            return await this.#mutate(() => this.#signal(id, request))
          case "POST /permission-mode":
            return await this.#mutate(() => this.#updatePermissionMode(request))
          case "GET /commands":
            return await this.#commands()
          default:
            return new Response("Not found", { status: 404 })
        }
      } catch (error) {
        if (isHostedSandboxNotReady(error)) {
          return Response.json(
            { message: "daytona_sandbox_not_ready" },
            { status: 503 }
          )
        }
        throw error
      }
    })
  }

  #mutate<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.#mutations.then(operation)
    this.#mutations = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  protected persistPlanChange(
    planKey: string,
    state: PlanModeState,
    assistantId: string,
    expectedVersion?: number
  ): Promise<{ state: PlanModeState; version: number }> {
    return this.#mutate(async () => {
      const existing = await this.ctx.storage.get<StoredPlanState>(planKey)
      const currentVersion = storedPlanVersion(existing)
      if (
        existing?.assistantId === assistantId ||
        (expectedVersion !== undefined && currentVersion !== expectedVersion)
      ) {
        return {
          state: restorePlanState(existing),
          version: currentVersion,
        }
      }
      const nextVersion = Math.max(0, existing?.version ?? 0) + 1
      await this.ctx.storage.put(planKey, {
        ...state,
        assistantId,
        version: nextVersion,
      })
      return { state, version: nextVersion }
    })
  }

  #workspaceStore() {
    if (this.#store) return this.#store
    const store = createDoWorkspaceStore(this.ctx.storage.sql, {
      transactionSync: (fn) => this.ctx.storage.transactionSync(fn),
    })
    try {
      store.seed(bundledSeedTemplate())
    } catch (error) {
      console.error("Could not seed the hosted workspace", error)
    }
    this.#store = store
    return store
  }

  #summaryStore(): HostedSessionSummaryStore {
    this.#summaries ??= createHostedSessionSummaryStore(this.ctx.storage.sql)
    return this.#summaries
  }

  async #markSummaryDirtyAfterAlarm(conversationId: string) {
    if (await this.#isDeleted(conversationId)) return
    const summaries = this.#summaryStore()
    const existing = summaries.read(conversationId)
    if (!existing) {
      summaries.markDirty(conversationId)
      return
    }
    if (existing.dirty) return
    const conversation = await this.#conversation(conversationId)
    if (!conversation) return
    const latest = await conversation.entries(
      { order: "descending" },
      1,
      undefined,
      context
    )
    const latestId = Number(latest.items.at(0)?.id ?? 0)
    const active = await this.#activeConversation(await this.#harness.pi())
    if (active === conversation.id || latestId > existing.lastEntryId) {
      summaries.markDirty(conversationId)
    }
  }

  protected loadProjectSettings() {
    return loadUserProjectSettings(this.ctx.id.name)
  }

  protected async resolveModel(
    selection: ChatModelSelection | undefined
  ): Promise<
    | {
        ref: ModelRef
        models: Models
      }
    | undefined
  > {
    const config = await resolveDurableAgentModel(this.ctx.id.name, selection)
    return (
      config && {
        ref: { provider: config.provider, modelId: config.modelId },
        models: createDurableModels(config),
      }
    )
  }

  async #lookupSandbox(userId: string) {
    const storedSandboxId = await this.ctx.storage.get<string>(
      HOSTED_SANDBOX_ID_KEY
    )
    return lookupHostedSandbox(userId, {
      storedSandboxId,
      rememberSandboxId: (sandboxId) =>
        this.ctx.storage.put(HOSTED_SANDBOX_ID_KEY, sandboxId),
      forgetSandboxId: async () => {
        await this.ctx.storage.delete(HOSTED_SANDBOX_ID_KEY)
      },
    })
  }

  protected async resolveSandbox(): Promise<HostedSandboxPort | undefined> {
    const userId = this.ctx.id.name
    if (!userId) throw new Error("The hosted workspace has no owner.")
    const lookup = await this.#lookupSandbox(userId)
    const warmUp = hostedSandboxWarmUp(lookup)
    if (warmUp) this.ctx.waitUntil(warmUp.catch(() => undefined))
    const sandbox = await prepareHostedSandbox(lookup)
    return sandbox ? daytonaSandboxPort(sandbox) : undefined
  }

  /**
   * Non-waking sandbox lookup for lightweight read-only operations like
   * slash-command autocomplete. Never starts a stopped sandbox or schedules
   * background provisioning; falls back to undefined so callers use the DO store.
   */
  protected async resolveStartedSandbox(): Promise<
    HostedSandboxPort | undefined
  > {
    const userId = this.ctx.id.name
    if (!userId) return undefined
    try {
      const lookup = await this.#lookupSandbox(userId)
      return lookup.kind === "started"
        ? daytonaSandboxPort(lookup.sandbox)
        : undefined
    } catch {
      return undefined
    }
  }

  async #prepareRuntime(
    config: TurnConfiguration,
    prompt: string,
    project: Record<string, unknown> | null,
    models: Models,
    volume: HostedSandboxPort | undefined,
    planState?: PlanModeState
  ): Promise<TurnRuntime> {
    const binding = this.env.CODEMODE_SANDBOX
    const sandbox =
      binding &&
      new RemoteCodemodeSandbox({
        remote: () =>
          binding.getByName(
            this.ctx.id.toString() + "-" + config.conversationId
          ),
      })
    if (volume) await this.#copyWorkspaceToVolume(volume)
    const source: "do" | "volume" = volume ? "volume" : "do"
    const reusableWorkspaceContext =
      this.#workspaceContext?.source === source
        ? this.#workspaceContext.context
        : undefined
    const port = volume ?? this.#workspaceStore()
    const turn = await registerHostedTurn(this.#registry, {
      port,
      mode: config.mode,
      getPermissionMode: () => this.#permissionMode,
      canExec: Boolean(volume),
      prompt,
      project,
      sandbox,
      mcpServers: config.mcpServers,
      planState,
      workspaceContext: reusableWorkspaceContext,
    })
    this.#workspaceContext = { source, context: turn.workspace }
    return {
      ...turn,
      models,
      settings: {
        ...harnessSettingsFromLoop(config.loop),
        afterFailedRun: "withdraw",
      },
    }
  }

  async #copyWorkspaceToVolume(volume: HostedSandboxPort) {
    const store = this.#workspaceStore()
    try {
      const result = await store.syncToVolume(volume)
      if (result.failed.length)
        console.warn("Hosted workspace sync left files pending", {
          count: result.failed.length,
        })
    } catch {
      console.warn("Hosted workspace sync will retry on the next turn")
    }
  }

  async #restoreRuntime(pi: Harness) {
    const active = await this.#activeConversation(pi)
    if (!active) return
    const id = String(active)
    const saved = await this.ctx.storage.get<TurnConfiguration>(turnKey)
    const agent = await pi.snapshot(AgentDoc, active, context)
    const config: TurnConfiguration =
      saved?.conversationId === id
        ? saved
        : {
            conversationId: id,
            model: agent?.model,
            // Pi 1.2 stored tool selections but no mode or credentials. Resume that
            // run with the read-only workspace policy until the user sends again.
            mode: "plan",
            useDaytona: false,
            loop: {},
          }
    const model = config.model
    const [resolved, project, volume, storedPlan] = await Promise.all([
      model &&
        this.resolveModel({ provider: model.provider, id: model.modelId }),
      this.loadProjectSettings(),
      config.useDaytona ? this.resolveSandbox() : undefined,
      this.ctx.storage.get<StoredPlanState>(conversationPlanKey(id)),
    ])
    const usable =
      resolved &&
      model &&
      resolved.ref.provider === model.provider &&
      resolved.ref.modelId === model.modelId
    const conversation = await pi.conversation(active, context)
    const prompt =
      config.prompt ??
      (conversation ? await promptFromRecentHistory(conversation) : "")
    if (config.useDaytona && !volume) throw new HostedSandboxNotReadyError()
    this.#permissionMode = normalizePermissionMode(
      config.permissionMode ?? project?.permissionMode
    )
    this.#runtime = await this.#prepareRuntime(
      config,
      prompt,
      project,
      usable ? resolved.models : noModel,
      volume,
      restorePlanState(storedPlan)
    )
  }

  async #activeConversation(pi: Harness) {
    const { submissions, tasks } = await pi.inspect(context)
    const active = submissions.find((item) => item.status === "placed")
    return (
      active?.conversationId ??
      tasks.find((task) => !task.record.background)?.record.conversationId
    )
  }

  async #conversation(id: string | null | undefined) {
    const numericId = Number(id)
    if (
      !id ||
      String(numericId) !== id ||
      !Number.isSafeInteger(numericId) ||
      numericId < 1
    )
      return undefined
    if (await this.#isDeleted(id)) return undefined
    const conversation = await (
      await this.#harness.pi()
    ).conversation(numericId as ConversationId, context)
    return conversation
  }

  async #submit(request: Request) {
    const body = (await request.json()) as Partial<HostedTurnRequest>
    if (!body.prompt?.trim() || !body.operationId) {
      return Response.json(
        { message: "A prompt and operation ID are required." },
        { status: 400 }
      )
    }
    const pi = await this.#harness.pi()
    const operationKey = body.conversationId
      ? undefined
      : "fleet-pi:initial-operation:" + body.operationId
    const conversationId = operationKey
      ? await this.ctx.storage.get<string>(operationKey)
      : body.conversationId
    let conversation = await this.#conversation(conversationId)
    if (conversationId && !conversation) return notFound()
    if (conversation) {
      const stored = await (
        await this.#harness.storage()
      ).submissionByRequest(conversation.id, body.operationId, context)
      if (stored) {
        return body.whenBusy
          ? this.#queueResponse(pi, conversation)
          : this.#stream(String(conversation.id), request.signal)
      }
    }

    const active = await this.#activeConversation(pi)
    if (
      active &&
      (!conversation || conversation.id !== active || !body.whenBusy)
    ) {
      return busy()
    }
    if (active && conversation && body.whenBusy) {
      const prompt =
        (await this.#runtime?.expandPrompt(body.prompt)) ?? body.prompt
      try {
        await this.#harness.session(String(conversation.id)).submit(prompt, {
          operationId: body.operationId,
          whenBusy: body.whenBusy,
          whenIdle: "reject",
        })
      } catch (error) {
        if (
          error instanceof ConversationIdle ||
          error instanceof ConversationBusy
        )
          return busy()
        throw error
      }
      this.#summaryStore().markDirty(String(conversation.id))
      return this.#queueResponse(pi, conversation)
    }

    const [model, project, volume] = await Promise.all([
      this.resolveModel(body.model),
      this.loadProjectSettings(),
      this.resolveSandbox(),
    ])
    if (!model)
      return Response.json(
        { message: "Choose a model in Settings." },
        { status: 400 }
      )
    if (!conversation) {
      const session = await this.#harness.sessions.create()
      conversation = await this.#harness.conversation(session.id)
      if (operationKey) await this.ctx.storage.put(operationKey, session.id)
    }
    const mode = body.mode ?? "agent"
    const planKey = conversationPlanKey(String(conversation.id))
    const stored = await this.ctx.storage.get<StoredPlanState>(planKey)
    const planState = applyPlanModeSelection(
      restorePlanState(stored),
      mode,
      body.planAction
    )
    const planVersion = Math.max(0, stored?.version ?? 0) + 1
    await this.ctx.storage.put(planKey, {
      ...planState,
      assistantId: stored?.assistantId,
      version: planVersion,
    })
    const loop = durableLoopSettingsFromProject(project)
    const permissionMode = normalizePermissionMode(
      body.permissionMode ?? project?.permissionMode
    )
    this.#permissionMode = permissionMode
    const config: TurnConfiguration = {
      conversationId: String(conversation.id),
      model: model.ref,
      mode,
      permissionMode,
      useDaytona: Boolean(volume),
      loop,
      prompt: body.prompt,
      mcpServers: readMcpServers(project?.mcpServers) ?? [],
    }
    const runtime = await this.#prepareRuntime(
      config,
      body.prompt,
      project,
      model.models,
      volume,
      planState
    )
    this.#runtime = runtime
    await this.ctx.storage.put(turnKey, config)
    await conversation.configure(
      {
        ...runtime.agent,
        model: model.ref,
        thinkingLevel:
          requestedThinkingLevel(body.model) ?? loop.thinkingLevel ?? "off",
      },
      context
    )
    const session = this.#harness.session(config.conversationId)
    await session.submit(await runtime.expandPrompt(body.prompt), {
      operationId: body.operationId,
      whenBusy: "reject",
    })
    this.#summaryStore().markDirty(config.conversationId, body.prompt)
    let expectedPlanVersion = planVersion
    return hostedChatStream(
      session,
      conversation,
      request.signal,
      runtime.diagnostics,
      {
        assistantId: stored?.assistantId,
        state: planState,
        onChange: async (state, assistantId) => {
          const persisted = await this.persistPlanChange(
            planKey,
            state,
            assistantId,
            expectedPlanVersion
          )
          expectedPlanVersion = persisted.version
          return persisted.state
        },
      },
      (entries) => {
        this.#summaryStore().updateFromEntries(
          config.conversationId,
          entries,
          false
        )
      }
    )
  }

  async #queueResponse(pi: Harness, conversation: Conversation) {
    const inbox = await pi.snapshot(InboxDoc, conversation.id, context)
    const pending = (inbox?.items ?? []).flatMap((item) =>
      item.mode !== "write" && typeof item.content === "string"
        ? [{ mode: item.mode, text: item.content }]
        : []
    )
    return new Response(
      JSON.stringify({
        type: "queue",
        steering: pending
          .filter((item) => item.mode === "steer")
          .map((item) => item.text),
        followUp: pending
          .filter((item) => item.mode === "followUp")
          .map((item) => item.text),
      }) + "\n",
      {
        headers: {
          "Content-Type": "application/x-ndjson; charset=utf-8",
          "Cache-Control": "no-store",
        },
      }
    )
  }

  async #stream(id: string | null, signal: AbortSignal) {
    const conversation = await this.#conversation(id)
    if (!conversation) return notFound()
    const session = this.#harness.session(String(conversation.id))
    const saved = await this.ctx.storage.get<TurnConfiguration>(turnKey)
    const planKey = conversationPlanKey(String(conversation.id))
    const stored = await this.ctx.storage.get<StoredPlanState>(planKey)
    const planState = restorePlanState(stored)
    let expectedPlanVersion = storedPlanVersion(stored)
    return hostedChatStream(
      session,
      conversation,
      signal,
      saved?.conversationId === session.id
        ? (this.#runtime?.diagnostics ?? [])
        : [],
      {
        assistantId: stored?.assistantId,
        state: planState,
        onChange: async (state, assistantId) => {
          const persisted = await this.persistPlanChange(
            planKey,
            state,
            assistantId,
            expectedPlanVersion
          )
          expectedPlanVersion = persisted.version
          return persisted.state
        },
      },
      (entries) => {
        this.#summaryStore().updateFromEntries(session.id, entries, false)
      }
    )
  }

  async #commands() {
    const volume = await this.resolveStartedSandbox()
    const reader = hostedWorkspaceReader(volume ?? this.#workspaceStore())
    return Response.json(await listHostedSlashCommands(reader))
  }

  async #updatePermissionMode(request: Request) {
    const body: unknown = await request.json().catch(() => undefined)
    const requested =
      body && typeof body === "object" && "permissionMode" in body
        ? body.permissionMode
        : undefined
    const permissionMode = normalizePermissionMode(requested)
    this.#permissionMode = permissionMode
    const saved = await this.ctx.storage.get<TurnConfiguration>(turnKey)
    if (saved) {
      await this.ctx.storage.put(turnKey, { ...saved, permissionMode })
    }
    return Response.json({ ok: true, permissionMode })
  }

  async #signal(id: string | null, request: Request) {
    const conversation = await this.#conversation(id)
    if (!conversation) return notFound()
    const body = (await request.json()) as {
      callId?: string
      kind?: "approval" | "question"
      decision?: "approve" | "reject"
      payload?: string
    }
    if (
      !body.callId ||
      (body.kind !== "approval" && body.kind !== "question")
    ) {
      return Response.json(
        { ok: false, message: "A call id and signal kind are required." },
        { status: 400 }
      )
    }
    if (
      body.kind === "approval" &&
      body.decision !== "approve" &&
      body.decision !== "reject"
    ) {
      return Response.json(
        { ok: false, message: "Approve or reject the tool call." },
        { status: 400 }
      )
    }
    if (body.kind === "question" && isPlanDecisionToolCall(body.callId)) {
      const planKey = conversationPlanKey(String(conversation.id))
      const stored = await this.ctx.storage.get<StoredPlanState>(planKey)
      const current = restorePlanState(stored)
      if (
        !current.pendingDecision ||
        !current.todos.length ||
        current.pendingDecisionToolCallId !== body.callId
      ) {
        return Response.json(
          { ok: false, message: "That plan decision is no longer pending." },
          { status: 409 }
        )
      }
      const decided = decideHostedPlanAnswer(current, body.payload)
      if (!decided.ok) {
        return Response.json(
          { ok: false, message: decided.message },
          { status: 400 }
        )
      }
      await this.ctx.storage.put(planKey, {
        ...decided.state,
        assistantId: stored?.assistantId,
        version: Math.max(0, stored?.version ?? 0) + 1,
      })
      return Response.json(decided.response)
    }
    const pi = await this.#harness.pi()
    const live = await pi.snapshot(LiveDoc, conversation.id, context)
    const slot = [...(live?.tools ?? []), ...(live?.nestedTools ?? [])].find(
      (candidate) => candidate.callId === body.callId
    )
    if (!slot?.taskId) {
      return Response.json(
        { ok: false, message: "That tool call is not waiting." },
        { status: 404 }
      )
    }
    const result =
      body.kind === "approval"
        ? await this.#harness.signal(
            slot.taskId,
            ToolApprovalSignal,
            slot.callId,
            {
              decision: body.decision === "reject" ? "reject" : "approve",
            }
          )
        : await this.#harness.signal(
            slot.taskId,
            QuestionnaireSignal,
            slot.callId,
            { payload: body.payload ?? "" }
          )
    if (result === "delivered" || result === "duplicate") {
      return Response.json({ ok: true })
    }
    return Response.json(
      { ok: false, message: "The tool call is no longer waiting." },
      { status: 404 }
    )
  }

  async #newSession() {
    const session = await this.#harness.sessions.create()
    this.#summaryStore().insertEmpty(session.id)
    return Response.json({
      session: { sessionId: durableSessionId(session.id) },
      messages: [],
    })
  }

  async #listSessions() {
    const pi = await this.#harness.pi()
    const [deleted, listed] = await Promise.all([
      this.ctx.storage.get<Array<string>>(deletedConversationsKey),
      this.#harness.sessions.list(),
    ])
    const deletedSet = deleted?.length ? new Set(deleted) : undefined
    const summaries = this.#summaryStore()
    const cached = summaries.readAll()
    const visible = deletedSet
      ? listed.filter((session) => !deletedSet.has(session.id))
      : listed
    const needsRefresh = visible.some((session) => {
      const existing = cached.get(session.id)
      return !existing || existing.dirty
    })
    const activeId = needsRefresh
      ? await this.#activeConversation(pi)
      : undefined

    const sessions: Array<HostedSessionSummary> = []
    for (const session of visible) {
      const existing = cached.get(session.id)
      if (existing && !existing.dirty) {
        sessions.push(toPublicSessionSummary(existing))
        continue
      }
      const conversation = await pi.conversation(
        Number(session.id) as ConversationId,
        context
      )
      if (!conversation) continue
      const computed =
        existing && existing.lastEntryId > 0
          ? await refreshHostedSessionSummary(conversation, existing)
          : await summarizeHostedSession(conversation)
      const nextRow: StoredSessionSummary = {
        id: session.id,
        ...computed,
        dirty: activeId === conversation.id,
      }
      summaries.upsert(nextRow)
      sessions.push(toPublicSessionSummary(nextRow))
    }
    return Response.json({ sessions })
  }

  async #readSession(id: string | null) {
    const conversation = await this.#conversation(id)
    if (!conversation) return notFound()
    const conversationId = String(conversation.id)
    const entries = await readHostedEntries(conversation)
    const messages = messagesFromEntries(entries)
    const planKey = conversationPlanKey(conversationId)
    const stored = await this.ctx.storage.get<StoredPlanState>(planKey)
    let planState = restorePlanState(stored)
    const active = await this.#activeConversation(await this.#harness.pi())
    this.#summaryStore().updateFromEntries(
      conversationId,
      entries,
      active === conversation.id
    )
    if (active !== conversation.id) {
      const reconciled = reconcileCommittedPlanState(
        messages,
        conversationId,
        planState,
        stored?.assistantId
      )
      if (reconciled.changed && reconciled.assistantId) {
        const persisted = await this.persistPlanChange(
          planKey,
          reconciled.state,
          reconciled.assistantId,
          storedPlanVersion(stored)
        )
        planState = persisted.state
      }
    }
    return Response.json({
      id,
      messages: attachPersistedPlanPart(messages, planState),
    })
  }

  async #fork(id: string | null) {
    if (await this.#activeConversation(await this.#harness.pi())) return busy()
    const conversation = await this.#conversation(id)
    if (!conversation) return notFound()
    if (
      (await conversation.entries({}, 1, undefined, context)).items.length === 0
    ) {
      return Response.json(
        { message: "Conversation has no entries to fork." },
        { status: 400 }
      )
    }
    const forked = await this.#harness.sessions.fork(String(conversation.id))
    const summaries = this.#summaryStore()
    const sourceSummary = summaries.read(String(conversation.id))
    const forkedConversation = await (
      await this.#harness.pi()
    ).conversation(Number(forked.id) as ConversationId, context)
    if (forkedConversation) {
      if (sourceSummary && !sourceSummary.dirty) {
        const latest = await forkedConversation.entries(
          { order: "descending" },
          1,
          undefined,
          context
        )
        summaries.upsert({
          ...sourceSummary,
          id: forked.id,
          lastEntryId: Number(latest.items.at(0)?.id ?? 0),
          dirty: false,
        })
      } else {
        summaries.upsert({
          id: forked.id,
          ...(await summarizeHostedSession(forkedConversation)),
          dirty: false,
        })
      }
    }
    return Response.json({
      conversationId: forked.id,
      sessionId: durableSessionId(forked.id),
    })
  }

  async #abort(id: string | null) {
    const active = await this.#activeConversation(await this.#harness.pi())
    if (!active || (id && id !== String(active)))
      return Response.json({ aborted: false })
    const aborted = await this.#harness.session(String(active)).abort()
    return Response.json({ aborted })
  }

  async #deleteSession(id: string | null) {
    if (!id) return notFound()
    const deleted =
      (await this.ctx.storage.get<Array<string>>(deletedConversationsKey)) ?? []
    if (deleted.includes(id)) return Response.json({ deleted: true })
    const conversation = await this.#conversation(id)
    if (!conversation) return notFound()
    await this.#harness.session(id).abort()
    await this.ctx.storage.delete(conversationPlanKey(id))
    await this.ctx.storage.put(deletedConversationsKey, [...deleted, id])
    this.#summaryStore().remove(id)
    return Response.json({ deleted: true })
  }

  async #isDeleted(id: string) {
    const deleted = await this.ctx.storage.get<Array<string>>(
      deletedConversationsKey
    )
    return deleted?.includes(id) ?? false
  }

  async #eraseAll() {
    // Close any live work without recovering an evicted turn or loading its settings.
    await this.#lifecycle.disableAlarms()
    await this.#lifecycle.dispose()
    await this.ctx.storage.deleteAll()
    this.#store = undefined
    this.#runtime = undefined
    this.#permissionMode = "manual"
    this.#workspaceContext = undefined
    this.#summaries = undefined
    this.#registry = createRegistry()
    this.#harness = this.#newHarness()
    this.#lifecycle = new Lifecycle(this).use(this.#harness)
    return Response.json({ erased: true })
  }
}

function notFound() {
  return Response.json({ message: "Session not found" }, { status: 404 })
}

function busy() {
  return Response.json(
    { message: "An agent turn is already in progress or has just ended." },
    { status: 409 }
  )
}

function requestedThinkingLevel(
  model: ChatModelSelection | undefined
): ChatThinkingLevel | undefined {
  return typeof model === "object" ? model.thinkingLevel : undefined
}

async function promptFromRecentHistory(
  conversation: Conversation
): Promise<string> {
  const history = await conversation.entries(
    { order: "descending" },
    20,
    undefined,
    context
  )
  const lastPrompt = history.items
    .flatMap((entry) => entry.model ?? [])
    .find((message) => message.role === "user")?.content
  return textPrompt(lastPrompt)
}

function textPrompt(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .flatMap((part) => {
      if (!part || typeof part !== "object") return []
      if (
        "type" in part &&
        part.type === "text" &&
        "text" in part &&
        typeof part.text === "string"
      ) {
        return [part.text]
      }
      return []
    })
    .join("\n")
}

function isHostedSandboxNotReady(error: unknown, depth = 0): boolean {
  if (depth > 5) return false
  if (error instanceof HostedSandboxNotReadyError) return true
  if (error instanceof Error && error.message === "daytona_sandbox_not_ready") {
    return true
  }
  if (error !== null && typeof error === "object" && "cause" in error) {
    return isHostedSandboxNotReady(
      (error as { cause?: unknown }).cause,
      depth + 1
    )
  }
  return false
}
