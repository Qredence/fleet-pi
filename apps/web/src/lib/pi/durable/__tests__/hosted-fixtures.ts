import { createModels } from "@earendil-works/pi-ai"

import { agentWorkspaceBashBlock } from "../../command-policy"
import { hostedPathBlock } from "../hosted-tool-registry"

import type { HostedSandboxPort } from "../hosted-sandbox-env"

export const HOSTED_MODEL_REPLY = "hosted model reply"

export type HostedTrace = {
  reads: number
  writes: number
  bashes: number
  /** The first read or bash waits forever so a second harness can recover it. */
  hang: boolean
}

export function createHostedTrace(): HostedTrace {
  return { reads: 0, writes: 0, bashes: 0, hang: false }
}

const hostedModel = {
  provider: "hosted",
  id: "hosted",
  api: "openai-completions",
  name: "hosted",
  contextWindow: 128_000,
  maxTokens: 32_000,
  reasoning: false,
}

/** Names any model other than the default so tests can see which one ran. */
function modelReplyMessage(modelId = "hosted") {
  const text =
    modelId === "hosted"
      ? HOSTED_MODEL_REPLY
      : `${HOSTED_MODEL_REPLY} from ${modelId}`
  return {
    role: "assistant" as const,
    content: [{ type: "text" as const, text }],
    stopReason: "stop" as const,
    api: "openai-completions" as const,
    provider: "hosted",
    model: modelId,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    timestamp: Date.now(),
  }
}

/**
 * A scripted model that does not reply until its turn is aborted, so a test
 * can act on a turn that is still in flight instead of racing its reply.
 */
export const HOSTED_HOLD_MODEL_ID = "hosted-hold"
export const HOSTED_DELAY_MODEL_ID = "hosted-delay"
export const HOSTED_DEFERRED_MODEL_ID = "hosted-deferred"
export const HOSTED_FAIL_MODEL_ID = "hosted-fail"
export const HOSTED_MULTI_STEP_DONE_MODEL_ID = "hosted-multi-step-done"
export const HOSTED_WRITE_TOOL_MODEL_ID = "hosted-write-tool"

function toolResultsAfterLastUser(context: unknown): number {
  const messages =
    context &&
    typeof context === "object" &&
    "messages" in context &&
    Array.isArray(context.messages)
      ? context.messages
      : []
  let count = 0
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const entry = messages[index]
    if (!entry || typeof entry !== "object" || !("role" in entry)) continue
    if (entry.role === "user") break
    if (entry.role === "toolResult") count += 1
  }
  return count
}

function untilAborted(signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (!signal || signal.aborted) {
      resolve()
      return
    }
    signal.addEventListener("abort", () => resolve(), { once: true })
  })
}

export const hostedModels = {
  getAuth: createModels().getAuth,
  getModel(provider: string, modelId: string) {
    if (provider !== "hosted") return undefined
    return { ...hostedModel, id: modelId, name: modelId }
  },
  streamSimple(
    model?: { id?: string },
    context?: unknown,
    options?: { signal?: AbortSignal }
  ) {
    const message = modelReplyMessage(model?.id)
    if (model?.id === HOSTED_FAIL_MODEL_ID) {
      return {
        async *[Symbol.asyncIterator]() {},
        result: () =>
          Promise.resolve({
            ...message,
            content: [],
            stopReason: "error" as const,
            errorMessage: "fixture failure",
          }),
      }
    }
    if (model?.id === HOSTED_MULTI_STEP_DONE_MODEL_ID) {
      const step = toolResultsAfterLastUser(context)
      const reply =
        step === 0
          ? {
              ...message,
              content: [
                { type: "text" as const, text: "Finished step 1 [DONE:1]" },
                {
                  type: "toolCall" as const,
                  id: "call-done-1",
                  name: "read",
                  arguments: { path: "notes.txt" },
                },
              ],
              stopReason: "toolUse" as const,
            }
          : step === 1
            ? {
                ...message,
                content: [
                  { type: "text" as const, text: "Finished step 2 [DONE:2]" },
                  {
                    type: "toolCall" as const,
                    id: "call-done-2",
                    name: "read",
                    arguments: { path: "notes.txt" },
                  },
                ],
                stopReason: "toolUse" as const,
              }
            : {
                ...message,
                content: [
                  {
                    type: "text" as const,
                    text: "Summary: all planned work is complete.",
                  },
                ],
                stopReason: "stop" as const,
              }
      return {
        async *[Symbol.asyncIterator]() {},
        result: () => Promise.resolve(reply),
      }
    }
    if (model?.id === HOSTED_WRITE_TOOL_MODEL_ID) {
      const step = toolResultsAfterLastUser(context)
      const reply =
        step === 0
          ? {
              ...message,
              content: [
                {
                  type: "toolCall" as const,
                  id: "call-write-perm",
                  name: "write",
                  arguments: {
                    path: "scratch/perm-check.txt",
                    content: "written via permission mode",
                  },
                },
              ],
              stopReason: "toolUse" as const,
            }
          : {
              ...message,
              content: [{ type: "text" as const, text: "Write finished." }],
              stopReason: "stop" as const,
            }
      return {
        async *[Symbol.asyncIterator]() {},
        result: () => Promise.resolve(reply),
      }
    }
    if (model?.id === HOSTED_DEFERRED_MODEL_ID) {
      return {
        async *[Symbol.asyncIterator]() {},
        result: async () => ({
          ...message,
          content: [],
          stopReason: "deferred" as const,
          deferred: {
            provider: "hosted",
            api: "openai-completions",
            modelId: model.id,
            id: "fixture-poll",
            pollAfterMs: 1800,
          },
        }),
      }
    }
    const held =
      model?.id === HOSTED_HOLD_MODEL_ID
        ? untilAborted(options?.signal)
        : model?.id === HOSTED_DELAY_MODEL_ID ||
            model?.id?.startsWith(`${HOSTED_DELAY_MODEL_ID}\n`)
          ? new Promise<void>((resolve) => setTimeout(resolve, 750))
          : Promise.resolve()
    return {
      async *[Symbol.asyncIterator]() {
        await held
        if (options?.signal?.aborted) return
        yield {
          type: "text_delta",
          partial: message,
          contentIndex: 0,
          delta: message.content[0].text,
        }
      },
      result: async () => {
        await held
        return options?.signal?.aborted
          ? { ...message, content: [], stopReason: "aborted" as const }
          : message
      },
    }
  },
  fetchDeferred(_model: unknown, handle: { modelId: string }) {
    return Promise.resolve(modelReplyMessage(handle.modelId))
  },
  cancelDeferred() {
    return undefined
  },
}

function hangFirst(trace: HostedTrace, count: number) {
  if (trace.hang && count === 1) return new Promise<void>(() => undefined)
  return Promise.resolve()
}

export function createScriptedSandboxPort(
  trace: HostedTrace,
  seed: Record<string, string> = {}
): HostedSandboxPort {
  const files = new Map<string, string>([
    ["notes.txt", "notes"],
    ...Object.entries(seed),
  ])
  return {
    async read(path) {
      const pathBlock = hostedPathBlock(path)
      if (pathBlock) throw new Error(pathBlock)
      trace.reads += 1
      await hangFirst(trace, trace.reads)
      return files.get(path) ?? ""
    },
    write(path, content) {
      const pathBlock = hostedPathBlock(path)
      if (pathBlock) return Promise.reject(new Error(pathBlock))
      trace.writes += 1
      files.set(path, content)
      return Promise.resolve()
    },
    list(dir) {
      const prefix = dir ? `${dir.replace(/\/+$/, "")}/` : ""
      const children = new Map<string, boolean>()
      for (const path of files.keys()) {
        if (!path.startsWith(prefix)) continue
        const [name, ...rest] = path.slice(prefix.length).split("/")
        if (name)
          children.set(name, rest.length > 0 || children.get(name) === true)
      }
      return Promise.resolve(
        [...children].map(([name, isDirectory]) => ({ name, isDirectory }))
      )
    },
    async exec(command) {
      const block = agentWorkspaceBashBlock(command)
      if (block) return { exitCode: 1, output: block }
      trace.bashes += 1
      await hangFirst(trace, trace.bashes)
      const output = command.startsWith("echo ")
        ? `${command.slice("echo ".length)}\n`
        : ""
      return { exitCode: 0, output }
    },
  }
}
