import {
  BuiltinActionType,
  buildMessage,
  createParser,
} from "@openuidev/react-lang"
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import {
  collectOpenUIDiagnostics,
  formatContinueConversationMessage,
  resolveInitialState,
} from "../openui-block"
import { openUILibrary } from "../openui-library"
import { GenerativeTextRenderer } from "../openui-renderer"

import type { OpenUIDiagnostic } from "../openui-block"
import type { ActionEvent, OpenUIError } from "@openuidev/react-lang"
import type { ReactNode } from "react"

async function renderAsync(node: ReactNode): Promise<string> {
  const stream = await renderToReadableStream(node)
  await stream.allReady
  return new Response(stream).text()
}

describe("GenerativeTextRenderer", () => {
  it("renders plain markdown synchronously without loading the lazy OpenUI chunk", () => {
    const html = renderToStaticMarkup(
      <GenerativeTextRenderer
        content="Hello **plain** markdown"
        messageId="m0"
      />
    )

    expect(html).toContain("Hello")
    expect(html).toContain("plain")
    expect(html).not.toContain("Loading interactive view")
  })

  it("renders mixed markdown and OpenUI segments", async () => {
    const html = await renderAsync(
      <GenerativeTextRenderer
        content={`Intro
\`\`\`openui
root = Root([card])
card = Card("Hello", Text("World"))
\`\`\`
Outro`}
        messageId="m1"
      />
    )

    expect(html).toContain("Intro")
    expect(html).toContain("Hello")
    expect(html).toContain("World")
    expect(html).toContain("Outro")
  })

  it("renders OpenUI blocks starting with reactive $variables and unclosed streaming fences", async () => {
    const html = await renderAsync(
      <GenerativeTextRenderer
        content={`\`\`\`openui
$query = "fleet"
root = Root([card])
card = Card("Streaming UI", Text("Progressive"))`}
        isStreaming={true}
        messageId="m-stream"
      />
    )

    expect(html).toContain("Streaming UI")
    expect(html).toContain("Progressive")
    expect(html).not.toContain("OpenUI Render Error")
  })

  it("renders a bare ToAssistant button", async () => {
    const html = await renderAsync(
      <GenerativeTextRenderer
        content={`\`\`\`openui
root = Root([ask])
ask = Button("Explain", @ToAssistant("Explain this chart"))
\`\`\``}
        messageId="m2"
      />
    )

    expect(html).toContain("Explain")
    expect(html).not.toContain("OpenUI Render Error")
  })

  it("renders a ]]>openui: framed OpenUI program cleanly via buildMessage", async () => {
    const framed = buildMessage({
      content: [
        '$query = "fleet"',
        "root = Root([card])",
        'card = Card("Framed View", Text("Hydrated program"))',
      ].join("\n"),
      context: { formState: { $query: "fleet" } },
      end: true,
    })

    expect(resolveInitialState(framed, undefined)).toEqual({
      $query: "fleet",
    })

    const html = await renderAsync(
      <GenerativeTextRenderer content={framed} messageId="m-framed" />
    )

    expect(html).toContain("Framed View")
    expect(html).toContain("Hydrated program")
    expect(html).not.toContain("OpenUI Render Error")
    expect(html).not.toContain("]]>openui:")
  })

  it("renders a ]]>openui: framed Markdown-only message without leaking markers or context JSON", () => {
    const framedMarkdown = buildMessage({
      content: "Hello **framed** markdown",
      context: { secret: "never-leak-context" },
      end: true,
    })

    const html = renderToStaticMarkup(
      <GenerativeTextRenderer
        content={framedMarkdown}
        messageId="m-framed-md"
      />
    )

    expect(html).toContain("Hello")
    expect(html).toContain("framed")
    expect(html).not.toContain("]]>openui:")
    expect(html).not.toContain("never-leak-context")
    expect(html).not.toContain("Loading interactive view")
  })

  it("renders a fenced no-root fallback program without an error banner", async () => {
    const html = await renderAsync(
      <GenerativeTextRenderer
        content={'```openui\npage = Root([Text("Fallback")])\n```'}
        messageId="m-fallback"
      />
    )

    expect(html).toContain("Fallback")
    expect(html).not.toContain("OpenUI Render Error")
  })

  it("does not contain raw Tailwind red-500 classes in OpenUI diagnostics", async () => {
    const { readFileSync } = await import("node:fs")
    const { join } = await import("node:path")
    const blockSource = readFileSync(
      join(__dirname, "..", "openui-block.tsx"),
      "utf8"
    )
    expect(blockSource).toContain("border-destructive/40")
    expect(blockSource).toContain("bg-destructive/10")
    expect(blockSource).toContain("text-destructive")
    expect(blockSource).not.toContain("red-500")
  })
})

describe("collectOpenUIDiagnostics", () => {
  const parser = createParser(openUILibrary.toJSONSchema(), openUILibrary.root)

  it("returns empty diagnostics while streaming", () => {
    const parseResult = parser.parse('card = Card("No root", Text("Nope"))')
    expect(collectOpenUIDiagnostics([], parseResult, true)).toEqual({
      errors: [],
      warnings: [],
      hasRenderedTree: false,
    })
  })

  it("suppresses severity: warning (no-root fallback) into warnings and deduplicates runtime + parser entries", () => {
    const parseResult = parser.parse('page = Root([Text("Fallback")])')
    const parserWarning = parseResult.meta.errors[0]
    expect(parserWarning.code).toBe("no-root")
    expect(parserWarning.severity).toBe("warning")

    const runtimeErrors: Array<OpenUIError> = [
      {
        source: "parser",
        code: "no-root",
        component: parserWarning.component,
        path: parserWarning.path || undefined,
        statementId: parserWarning.statementId,
        message: parserWarning.message,
        severity: "warning",
        hint: "Name the entry statement root",
      },
    ]

    const result = collectOpenUIDiagnostics(runtimeErrors, parseResult, false)
    const warnings: Array<OpenUIDiagnostic> = result.warnings

    expect(result.errors).toEqual([])
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toMatchObject({
      code: "no-root",
      severity: "warning",
      hint: "Name the entry statement root",
    })
    expect(result.hasRenderedTree).toBe(true)
  })

  it("reports fatal no-root as an error with hasRenderedTree false and deduplicates duplicates", () => {
    const parseResult = parser.parse('card = Card("Missing Root", Text("Hi"))')
    const parserError = parseResult.meta.errors[0]
    expect(parserError.code).toBe("no-root")
    expect(parserError.severity).toBeUndefined()

    const runtimeErrors: Array<OpenUIError> = [
      {
        source: "parser",
        code: "no-root",
        component: parserError.component,
        path: parserError.path || undefined,
        statementId: parserError.statementId,
        message: parserError.message,
        hint: "Define root = Root([...])",
      },
    ]

    const result = collectOpenUIDiagnostics(runtimeErrors, parseResult, false)
    expect(result.warnings).toEqual([])
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]).toMatchObject({
      code: "no-root",
      hint: "Define root = Root([...])",
    })
    expect(result.hasRenderedTree).toBe(false)
  })

  it("deduplicates unknown-function across runtimeErrors and parseResult.meta.errors while marking partial render", () => {
    const parseResult = parser.parse(
      'bad = @UnknownHelper("x")\nroot = Root([Text("Still renders"), Text(bad)])'
    )
    const unknownFnError = parseResult.meta.errors.find(
      (error) => error.code === "unknown-function"
    )
    expect(unknownFnError).toBeDefined()

    const runtimeErrors: Array<OpenUIError> = [
      {
        source: "parser",
        code: "unknown-function",
        component: unknownFnError!.component,
        path: unknownFnError!.path || undefined,
        statementId: unknownFnError!.statementId,
        message: unknownFnError!.message,
        hint: "Use a supported builtin function",
      },
    ]

    const result = collectOpenUIDiagnostics(runtimeErrors, parseResult, false)
    const matchingErrors = result.errors.filter(
      (error) => error.code === "unknown-function"
    )

    expect(matchingErrors).toHaveLength(1)
    expect(matchingErrors[0]).toMatchObject({
      code: "unknown-function",
      hint: "Use a supported builtin function",
    })
    expect(result.hasRenderedTree).toBe(true)
  })
})

describe("formatContinueConversationMessage", () => {
  it("returns plain trimmed message when neither context nor non-empty formState is present", () => {
    const event: ActionEvent = {
      type: BuiltinActionType.ContinueConversation,
      humanFriendlyMessage: "  Explain this chart  ",
      params: {},
    }
    expect(formatContinueConversationMessage(event)).toBe("Explain this chart")

    expect(
      formatContinueConversationMessage({
        ...event,
        formState: {},
      })
    ).toBe("Explain this chart")

    expect(
      formatContinueConversationMessage({
        ...event,
        humanFriendlyMessage: "   ",
      })
    ).toBeNull()
  })

  it("formats params.context, non-empty formState, and both together", () => {
    expect(
      formatContinueConversationMessage({
        type: BuiltinActionType.ContinueConversation,
        humanFriendlyMessage: "Drill into latency",
        params: { context: { metric: "p95", window: "24h" } },
      })
    ).toBe(
      'Drill into latency\n\nOpenUI context: {"context":{"metric":"p95","window":"24h"}}'
    )

    expect(
      formatContinueConversationMessage({
        type: BuiltinActionType.ContinueConversation,
        humanFriendlyMessage: "Apply filters",
        params: {},
        formState: { $query: "fleet", $showAdvanced: true },
      })
    ).toBe(
      'Apply filters\n\nOpenUI context: {"formState":{"$query":"fleet","$showAdvanced":true}}'
    )

    expect(
      formatContinueConversationMessage({
        type: BuiltinActionType.ContinueConversation,
        humanFriendlyMessage: "Run report",
        params: { context: "weekly" },
        formState: { $query: "fleet" },
      })
    ).toBe(
      'Run report\n\nOpenUI context: {"formState":{"$query":"fleet"},"context":"weekly"}'
    )
  })

  it("ignores OpenUrl and unknown action types", () => {
    expect(
      formatContinueConversationMessage({
        type: BuiltinActionType.OpenUrl,
        humanFriendlyMessage: "Open docs",
        params: { url: "https://example.com" },
      })
    ).toBeNull()

    expect(
      formatContinueConversationMessage({
        type: "custom_action",
        humanFriendlyMessage: "Custom",
        params: { context: { id: 1 } },
      })
    ).toBeNull()
  })
})

describe("resolveInitialState", () => {
  it("hydrates formState and $-prefixed keys from ]]>openui: context when initialState is absent", () => {
    const framedFormState = buildMessage({
      content: '$query = "default"\nroot = Root([Text($query)])',
      context: { formState: { $query: "fleet" } },
      end: true,
    })
    expect(resolveInitialState(framedFormState, undefined)).toEqual({
      $query: "fleet",
    })

    const framedMerged = buildMessage({
      content: 'root = Root([Text("Hi")])',
      context: {
        formState: { filterForm: { env: "prod" } },
        $query: "fleet",
        ignored: true,
      },
      end: true,
    })
    expect(resolveInitialState(framedMerged, {})).toEqual({
      filterForm: { env: "prod" },
      $query: "fleet",
    })

    const framedDirect = buildMessage({
      content: 'root = Root([Text("Hi")])',
      context: { $query: "direct" },
      end: true,
    })
    expect(resolveInitialState(framedDirect, undefined)).toEqual({
      $query: "direct",
    })
  })

  it("preserves non-empty caller initialState and skips non-framed content", () => {
    const framed = buildMessage({
      content: 'root = Root([Text("Hi")])',
      context: { formState: { $query: "from-message" } },
      end: true,
    })
    const existing = { $query: "from-caller" }
    expect(resolveInitialState(framed, existing)).toBe(existing)
    expect(resolveInitialState('root = Root([Text("Hi")])', undefined)).toBe(
      undefined
    )
  })
})
