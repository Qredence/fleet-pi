import { describe, expect, it } from "vitest"

import { buildOpenUIPrompt } from "../openui-prompt"

describe("buildOpenUIPrompt", () => {
  it("includes Fleet Pi chat rules and component signatures", () => {
    const prompt = buildOpenUIPrompt("agent")

    expect(prompt).toContain("```openui")
    expect(prompt).toContain("Root(")
    expect(prompt).toContain("Button(")
    expect(prompt).toContain("root = Root(...)")
    expect(prompt).not.toContain("root = SomeComponent(")
    expect(prompt).toContain("### Layout")
    expect(prompt).toContain("### Typography & Status")
    expect(prompt).toContain("### Data Display")
    expect(prompt).toContain("### Interactive Controls")
    expect(prompt).not.toContain("### Other")
    expect(prompt).toContain("Reactive State ($variables)")
    expect(prompt).toContain('@ToAssistant("Explain this chart")')
    expect(prompt).toContain("@Set(")
    expect(prompt).toContain(
      'Action([@Set($searchQuery, ""), @ToAssistant("Applying search filters")])'
    )
    expect(prompt).toContain("Do not use @OpenUrl")
    expect(prompt).not.toContain("@Run(")
    expect(prompt).not.toContain("Query(")
    expect(prompt).not.toContain("Mutation(")
  })

  it("starts every openui example block with root = Root(", () => {
    const prompt = buildOpenUIPrompt("agent")
    const blocks = Array.from(prompt.matchAll(/```openui\n([\s\S]*?)```/g)).map(
      (match) => match[1]
    )

    expect(blocks.length).toBeGreaterThanOrEqual(3)
    for (const block of blocks) {
      const firstNonEmptyLine = block
        .split("\n")
        .map((line) => line.trim())
        .find((line) => line.length > 0)
      expect(firstNonEmptyLine).toMatch(/^root = Root\(/)
    }
  })

  it("keeps plan mode markdown-first", () => {
    const plan = buildOpenUIPrompt("plan")

    expect(plan).toContain("```openui")
    expect(plan).toContain("root = Root(...)")
    expect(plan).not.toContain("root = SomeComponent(")
    expect(plan).toContain("keep the numbered plan in Markdown")
    expect(plan).toContain("Do not use OpenUI actions in Plan mode.")
    expect(plan).not.toContain("Explain this chart")
    expect(plan).not.toContain("Apply Filters")
    expect(plan).not.toContain("Do not use @OpenUrl")
  })
})
