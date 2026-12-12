import { defineTool } from "@earendil-works/pi-durable"
import { createCodingTools } from "@earendil-works/pi-durable/tools"
import { Type } from "typebox"

import { QuestionnaireSignal } from "./hosted-signals"

import type { Context } from "@earendil-works/chord/context"
import type {
  ToolExecutionApi,
  ToolExecutionResult,
  ToolRegistration,
} from "@earendil-works/pi-durable"

type StockCall = {
  execute: (
    args: Record<string, unknown>,
    api: ToolExecutionApi,
    context: Context
  ) => Promise<ToolExecutionResult>
}

function stockCall(tool: ToolRegistration): StockCall {
  return tool as unknown as StockCall
}

function isErrorResult(result: ToolExecutionResult) {
  return result.isError === true
}

async function delegate(
  tool: ToolRegistration,
  args: Record<string, unknown>,
  api: ToolExecutionApi,
  context: Context,
  afterSuccess?: () => void
) {
  const result = await stockCall(tool).execute(args, api, context)
  if (!isErrorResult(result)) afterSuccess?.()
  return result
}

/**
 * pi-images on Workers. The cloudflare entry imports a Wasm module, so node
 * tests and local dev never load it.
 */
export async function loadHostedImageProcessor() {
  if (process.env.FLEET_PI_DEPLOYMENT !== "cloudflare") return undefined
  try {
    const { createCloudflarePiImages } =
      await import("@earendil-works/pi-durable/images/pi-images/cloudflare")
    return createCloudflarePiImages()
  } catch (error) {
    // Wrangler compiles this wasm import. The Durable Object test pool reads
    // the file itself and cannot, so image resizing is skipped there only.
    const message = error instanceof Error ? error.message : String(error)
    if (!message.includes("pi-images.wasm")) throw error
    return undefined
  }
}

export async function createHostedCodingTools() {
  const images = await loadHostedImageProcessor()
  const coding = createCodingTools(images ? { images } : undefined)
  const byName = new Map((coding.tools ?? []).map((tool) => [tool.name, tool]))
  const read = byName.get("read")
  const write = byName.get("write")
  const edit = byName.get("edit")
  const bash = byName.get("bash")
  if (!read || !write || !edit || !bash) {
    throw new Error(
      "Pi coding tools did not register read, write, edit, and bash."
    )
  }
  return { coding, images, read, write, edit, bash }
}

export function createHostedMutationTools(input: {
  write: ToolRegistration
  edit: ToolRegistration
  bash: ToolRegistration
  onWrite: (path: string) => void
  onShell: (command: string) => void
}) {
  const write = defineTool({
    name: "write",
    description:
      "Write a file in the user sandbox. confirm is required before a protected system/ or evals/ path.",
    parameters: Type.Object({
      path: Type.String(),
      content: Type.String(),
      rationale: Type.Optional(Type.String()),
      confirm: Type.Optional(Type.Boolean()),
    }),
    execute: (args, api, context) =>
      delegate(
        input.write,
        { path: args.path, content: args.content },
        api,
        context,
        () => input.onWrite(args.path)
      ),
  })
  const edit = defineTool({
    name: "edit",
    description:
      "Edit a file in the user sandbox. Pass edits, or content to overwrite. confirm is required before a protected system/ or evals/ path.",
    parameters: Type.Object({
      path: Type.String(),
      content: Type.Optional(Type.String()),
      oldText: Type.Optional(Type.String()),
      newText: Type.Optional(Type.String()),
      edits: Type.Optional(
        Type.Array(
          Type.Object({
            oldText: Type.String(),
            newText: Type.String(),
          })
        )
      ),
      rationale: Type.Optional(Type.String()),
      confirm: Type.Optional(Type.Boolean()),
    }),
    execute: (args, api, context) => {
      const edits =
        args.edits ??
        (args.oldText !== undefined
          ? [{ oldText: args.oldText, newText: args.newText ?? "" }]
          : undefined)
      if (edits && edits.length > 0) {
        return delegate(
          input.edit,
          { path: args.path, edits },
          api,
          context,
          () => input.onWrite(args.path)
        )
      }
      if (args.content === undefined) {
        return Promise.resolve({
          output: [
            {
              type: "text" as const,
              text: `Edit tool requires content, oldText, or non-empty edits for ${args.path}`,
            },
          ],
          isError: true,
        })
      }
      return delegate(
        input.write,
        { path: args.path, content: args.content },
        api,
        context,
        () => input.onWrite(args.path)
      )
    },
  })
  const bash = defineTool({
    name: "bash",
    description:
      "Run a command in the user sandbox. confirm is required before a command writes system/ or evals/.",
    parameters: Type.Object({
      command: Type.String(),
      timeout: Type.Optional(Type.Number()),
      confirm: Type.Optional(Type.Boolean()),
    }),
    execute: async (args, api, context) => {
      try {
        return await delegate(
          input.bash,
          { command: args.command, timeout: args.timeout },
          api,
          context
        )
      } finally {
        input.onShell(args.command)
      }
    },
  })
  return { write, edit, bash }
}

export function createHostedSearchTool() {
  return defineTool({
    name: "search",
    description: "Search one file in the user sandbox.",
    replay: "safe",
    parameters: Type.Object({
      path: Type.String(),
      pattern: Type.Optional(Type.String()),
    }),
    execute: async (args, api, context) => {
      if (!api.env)
        throw new Error("Pi Durable harness tool has no execution env")
      const text = await api.env.readTextFile(args.path, context)
      if (!text.ok) throw new Error(text.error.message)
      if (!args.pattern) {
        return { output: [{ type: "text" as const, text: text.value }] }
      }
      const needle = args.pattern.toLowerCase()
      const matches = text.value
        .split("\n")
        .flatMap((line, index) =>
          line.toLowerCase().includes(needle) ? [`${index + 1}:${line}`] : []
        )
      return { output: [{ type: "text" as const, text: matches.join("\n") }] }
    },
  })
}

export function createHostedQuestionnaireTool() {
  return defineTool({
    name: "questionnaire",
    description:
      "Ask the user one or more questions. Use for clarifying requirements, preferences, or decisions before continuing.",
    executionMode: "sequential",
    parameters: Type.Object({
      questions: Type.Array(
        Type.Object({
          id: Type.String(),
          label: Type.Optional(Type.String()),
          prompt: Type.String(),
          options: Type.Array(
            Type.Object({
              value: Type.String(),
              label: Type.String(),
              description: Type.Optional(Type.String()),
            })
          ),
          allowOther: Type.Optional(Type.Boolean()),
        })
      ),
    }),
    execute: async (_args, api, context) => {
      const state = await api.readSignal(
        QuestionnaireSignal,
        api.callId,
        context
      )
      const payload = state?.kind === "value" ? state.value.payload : ""
      return {
        output: [
          {
            type: "text" as const,
            text: payload || "No answer.",
          },
        ],
      }
    },
  })
}
