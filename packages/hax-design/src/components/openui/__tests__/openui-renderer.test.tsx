import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { GenerativeTextRenderer } from "../openui-renderer"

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
