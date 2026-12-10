import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context"
import { createModels } from "@earendil-works/pi-ai"
import { RemoteCodemodeSandbox } from "@earendil-works/pi-codemode/portable"
import {
  AgentDoc,
  ConversationBusy,
  ConversationIdle,
  Harness,
  InboxDoc,
  createRegistry,
} from "@earendil-works/pi-durable"
import { PiHarness } from "agents/harness/pi"
import { Lifecycle } from "agents/lifecycle"
import { DurableObject } from "cloudflare:workers"

import { loadUserProjectSettings } from "../../db/user-settings"
import { bindWorkerEnv, runInRequestScope } from "../../runtime/request-scope"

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
import { readHostedSandboxStatus } from "./durable-sandbox"
import { openDaytonaSandboxPort } from "./durable-sandbox-port"
import { durableSessionId } from "./durable-session"
import { hostedChatStream, readHostedEntries } from "./hosted-chat-stream"
import { registerHostedTurn } from "./hosted-harness"
import { migratePiStorage } from "./migrate-pi-storage"
import { bundledSeedTemplate } from "./seed-template-bundle"

import type { DoWorkspaceStore, WorkspaceFsRequest } from "./do-workspace-store"
import type { DurableLoopSettings } from "./durable-loop-settings"
import type {
  HostedSessionSummary,
  HostedTurnRequest,
} from "./hosted-agent-turn"
import type { HostedSandboxPort } from "./hosted-sandbox-env"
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
  ChatThinkingLevel,
} from "@workspace/pi-protocol/chat-protocol"
import type { DurableObjectState } from "cloudflare:workers"

const context = BACKGROUND_CONTEXT
const deletedConversationsKey = "fleet-pi:deleted-conversations"
const turnKey = "fleet-pi:active-turn"

type HostedBindings = {
  CODEMODE_SANDBOX?: { getByName: (name: string) => CodemodeRemote }
}

type TurnConfiguration = {
  conversationId: string
  model?: ModelRef
  mode: ChatMode
  useDaytona: boolean
  loop: DurableLoopSettings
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
  #store: DoWorkspaceStore | undefined
  #workspaceSync = Promise.resolve()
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
      return run()
    })
  }

  async alarm() {
    return this.#scoped(async () => {
      await this.#ready
      return this.#lifecycle.alarm()
    })
  }

  async fetch(request: Request): Promise<Response> {
    return this.#scoped(async () => {
      await this.#ready
      const url = new URL(request.url)
      const id = url.searchParams.get("id")
      if (url.pathname === "/workspace/fs" && request.method === "POST") {
        return this.#mutate(async () =>
          handleWorkspaceFsRequest(
            this.#workspaceStore(),
            (await request.json()) as Partial<WorkspaceFsRequest>
          )
        )
      }
      if (url.pathname === "/data" && request.method === "DELETE") {
        return this.#mutate(() =>
          this.ctx.blockConcurrencyWhile(() => this.#eraseAll())
        )
      }
      await this.#lifecycle.start()
      switch (request.method + " " + url.pathname) {
        case "POST /agent":
          return this.#mutate(() => this.#submit(request))
        case "POST /agent/abort":
          return this.#mutate(() => this.#abort(id))
        case "POST /sessions":
          return this.#mutate(() => this.#newSession())
        case "GET /sessions":
          return this.#listSessions()
        case "GET /session":
          return this.#readSession(id)
        case "GET /stream":
          return this.#stream(id, request.signal)
        case "DELETE /session":
          return this.#mutate(() => this.#deleteSession(id))
        case "POST /fork":
          return this.#mutate(() => this.#fork(id))
        default:
          return new Response("Not found", { status: 404 })
      }
    })
  }

  #mutate(operation: () => Promise<Response>) {
    const next = this.#mutations.then(operation)
    this.#mutations = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  #workspaceStore() {
    if (this.#store) return this.#store
    const store = createDoWorkspaceStore(this.ctx.storage.sql)
    try {
      store.seed(bundledSeedTemplate())
    } catch (error) {
      console.error("Could not seed the hosted workspace", error)
    }
    this.#store = store
    return store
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

  protected async resolveSandbox(): Promise<HostedSandboxPort | undefined> {
    const userId = this.ctx.id.name
    if (!userId) throw new Error("The hosted workspace has no owner.")
    const status = await readHostedSandboxStatus(userId)
    if (!status.sandboxReady || !status.sandboxId || !status.apiKey)
      return undefined
    return openDaytonaSandboxPort({
      apiKey: status.apiKey,
      sandboxId: status.sandboxId,
      apiUrl: status.apiUrl,
      target: status.target,
    })
  }

  async #prepareRuntime(
    config: TurnConfiguration,
    prompt: string,
    project: Record<string, unknown> | null,
    models: Models,
    volume: HostedSandboxPort | undefined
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
    if (!volume) await this.#workspaceSync
    const port = volume ?? this.#workspaceStore()
    const turn = await registerHostedTurn(this.#registry, {
      port,
      mode: config.mode,
      canExec: Boolean(volume),
      prompt,
      project,
      sandbox,
    })
    if (volume) {
      const store = this.#workspaceStore()
      this.#workspaceSync = this.#workspaceSync.then(async () => {
        try {
          const result = await store.syncToVolume(volume)
          if (result.failed.length)
            console.warn("Hosted workspace sync left files pending", {
              count: result.failed.length,
            })
        } catch {
          console.warn("Hosted workspace sync will retry on the next turn")
        }
      })
      this.ctx.waitUntil(this.#workspaceSync)
    }
    return {
      ...turn,
      models,
      settings: {
        ...harnessSettingsFromLoop(config.loop),
        afterFailedRun: "withdraw",
      },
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
    const [resolved, project, volume] = await Promise.all([
      model &&
        this.resolveModel({ provider: model.provider, id: model.modelId }),
      this.loadProjectSettings(),
      config.useDaytona ? this.resolveSandbox() : undefined,
    ])
    const usable =
      resolved &&
      model &&
      resolved.ref.provider === model.provider &&
      resolved.ref.modelId === model.modelId
    const conversation = await pi.conversation(active, context)
    const history = await conversation?.entries(
      { order: "descending" },
      20,
      undefined,
      context
    )
    const lastPrompt = history?.items
      .flatMap((entry) => entry.model ?? [])
      .find((message) => message.role === "user")?.content
    const prompt =
      typeof lastPrompt === "string"
        ? lastPrompt
        : lastPrompt
            ?.flatMap((part) => (part.type === "text" ? [part.text] : []))
            .join("\n")
    // A resumed turn that had selected the volume must never silently write
    // to the fallback store if the sandbox has disappeared.
    const unavailableVolume = config.useDaytona && !volume
    this.#runtime = await this.#prepareRuntime(
      unavailableVolume ? { ...config, mode: "plan" } : config,
      prompt ?? "",
      project,
      usable && !unavailableVolume ? resolved.models : noModel,
      volume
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
    if (body.whenBusy && !active) return busy()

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
    const loop = durableLoopSettingsFromProject(project)
    const config: TurnConfiguration = {
      conversationId: String(conversation.id),
      model: model.ref,
      mode,
      useDaytona: Boolean(volume),
      loop,
    }
    const runtime = await this.#prepareRuntime(
      config,
      body.prompt,
      project,
      model.models,
      volume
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
    return hostedChatStream(
      session,
      conversation,
      request.signal,
      runtime.diagnostics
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
    return hostedChatStream(
      session,
      conversation,
      signal,
      saved?.conversationId === session.id
        ? (this.#runtime?.diagnostics ?? [])
        : []
    )
  }

  async #newSession() {
    const session = await this.#harness.sessions.create()
    return Response.json({
      session: { sessionId: durableSessionId(session.id) },
      messages: [],
    })
  }

  async #listSessions() {
    const pi = await this.#harness.pi()
    const deleted = await this.ctx.storage.get<Array<string>>(
      deletedConversationsKey
    )
    const sessions: Array<HostedSessionSummary> = []
    for (const session of await this.#harness.sessions.list()) {
      if (deleted?.includes(session.id)) continue
      const conversation = await pi.conversation(
        Number(session.id) as ConversationId,
        context
      )
      if (!conversation) continue
      const entries = await readHostedEntries(conversation)
      const messages = messagesFromEntries(entries)
      const firstPart = messages
        .find((message) => message.role === "user")
        ?.parts.find((part) => part.type === "text")
      if (
        !firstPart ||
        !("text" in firstPart) ||
        typeof firstPart.text !== "string"
      )
        continue
      sessions.push({
        id: session.id,
        firstMessage: firstPart.text,
        messageCount: messages.length,
        created: entryDate(entries[0]),
        modified: entryDate(entries.at(-1)),
      })
    }
    return Response.json({ sessions })
  }

  async #readSession(id: string | null) {
    const conversation = await this.#conversation(id)
    if (!conversation) return notFound()
    return Response.json({
      id,
      messages: messagesFromEntries(await readHostedEntries(conversation)),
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
    await this.ctx.storage.put(deletedConversationsKey, [...deleted, id])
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
    await this.#workspaceSync
    await this.ctx.storage.deleteAll()
    this.#store = undefined
    this.#runtime = undefined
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

function entryDate(
  entry: Awaited<ReturnType<typeof readHostedEntries>>[number] | undefined
) {
  const timestamp = entry?.model?.[0]?.timestamp ?? Date.now()
  return new Date(timestamp).toISOString()
}
