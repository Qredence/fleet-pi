import { describe, expect, it } from "vitest"

import {
  isOpenUIProgram,
  segmentOpenUIContent,
  stripOpenUIWrapper,
} from "../openui-utils"

describe("OpenUI content utilities", () => {
  it("detects pure and fenced OpenUI programs", () => {
    expect(isOpenUIProgram('root = Root([Text("Hi")])')).toBe(true)
    expect(isOpenUIProgram('```openui\nroot = Root([Text("Hi")])\n```')).toBe(
      true
    )
    expect(isOpenUIProgram('```openui root = Root([Text("Hi")])```')).toBe(true)
    expect(isOpenUIProgram("```ts\nroot = path.resolve('.')\n```")).toBe(false)
    expect(isOpenUIProgram("plain markdown")).toBe(false)
  })

  it("strips only OpenUI code fences", () => {
    expect(stripOpenUIWrapper("```openui\nroot = Root([])\n```")).toBe(
      "root = Root([])"
    )
    expect(stripOpenUIWrapper("```openui root = Root([])```")).toBe(
      "root = Root([])"
    )
    expect(stripOpenUIWrapper("```ts\nroot = path.resolve('.')\n```")).toBe(
      "```ts\nroot = path.resolve('.')\n```"
    )
  })

  it("segments mixed markdown and OpenUI blocks", () => {
    const segments = segmentOpenUIContent(
      'Before\n```openui\nroot = Root([body])\nbody = Text("Hi")\n```\nAfter'
    )

    expect(segments).toEqual([
      { type: "markdown", content: "Before\n" },
      { type: "openui", content: 'root = Root([body])\nbody = Text("Hi")' },
      { type: "markdown", content: "\nAfter" },
    ])
  })

  it("preserves prose between independent programs and incomplete fences", () => {
    const content =
      "```openui root = A()``` middle ```openui-lang\nroot = B()\n```"
    expect(isOpenUIProgram(content)).toBe(false)
    expect(segmentOpenUIContent(content)).toEqual([
      { type: "openui", content: "root = A()" },
      { type: "markdown", content: " middle " },
      { type: "openui", content: "root = B()" },
    ])
    for (const text of ["```openui root = A(", "```openui invalid```"])
      expect(segmentOpenUIContent(text)).toEqual([
        { type: "markdown", content: text },
      ])
  })

  it("preserves embedded backticks inside multiline OpenUI programs", () => {
    const body = 'root = Code("```ts\\nconst x = 1\\n```")'
    const multilineBody = 'root = Code("""\n```ts\nconst x = 1\n``` end\n""")'
    const spacedBackticksBody = 'root = Code("""\n` ` `\n""")'
    const fenced = `\`\`\`openui\n${multilineBody}\n\`\`\``
    const spacedFenced = `\`\`\`openui\n${spacedBackticksBody}\n  \`\`\`  \r\n`

    expect(isOpenUIProgram(`\`\`\`openui\n${body}\n\`\`\``)).toBe(true)
    expect(isOpenUIProgram(fenced)).toBe(true)
    expect(stripOpenUIWrapper(fenced)).toBe(multilineBody)
    expect(stripOpenUIWrapper(spacedFenced)).toBe(spacedBackticksBody)
    expect(segmentOpenUIContent(`Before\n${fenced}\nAfter`)).toEqual([
      { type: "markdown", content: "Before\n" },
      { type: "openui", content: multilineBody },
      { type: "markdown", content: "\nAfter" },
    ])
    expect(segmentOpenUIContent(`Before\n${spacedFenced}After`)).toEqual([
      { type: "markdown", content: "Before\n" },
      { type: "openui", content: spacedBackticksBody },
      { type: "markdown", content: "\r\nAfter" },
    ])
  })

  it("leaves non-OpenUI fenced code as markdown", () => {
    const content = "```ts\nroot = path.resolve('.')\n```"

    expect(segmentOpenUIContent(content)).toEqual([
      { type: "markdown", content },
    ])
  })
})
