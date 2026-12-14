import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { Reasoning } from "../reasoning"

describe("Reasoning", () => {
  it("collapses a finished thought to Thought", () => {
    const html = renderToStaticMarkup(
      <Reasoning
        part={{
          type: "tool-Thinking",
          state: "output-available",
          input: { thought: "The deploy log has three phases." },
        }}
      />
    )
    expect(html).toContain("Thought")
    expect(html).not.toContain("Thinking")
    expect(html).toContain("data-closed")
    expect(html).toContain('aria-expanded="false"')
  })

  it("reads Thinking while the thought is still streaming", () => {
    const html = renderToStaticMarkup(
      <Reasoning
        part={{
          type: "tool-Thinking",
          state: "input-streaming",
          input: { thought: "Still writing." },
        }}
      />
    )
    expect(html).toContain("Thinking")
    expect(html).toContain("data-open")
    expect(html).toContain('aria-expanded="true"')
  })
})
