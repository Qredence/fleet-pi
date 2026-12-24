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

  it("recognizes OpenUI programs with leading reactive $variable declarations", () => {
    const bareProgram = `$query = "fleet"
$showAdvanced = false

root = Root([card])
card = Card("Controls", Text("Ready"))`

    const fencedProgram = `Intro\n\`\`\`openui\n${bareProgram}\n\`\`\`\nOutro`
    const multilineReactive = `$filters = {
  env: "prod",
  status: "open"
}
$items = [
  "a",
  "b"
]
root = Root([Text("OK")])`

    expect(isOpenUIProgram(bareProgram)).toBe(true)
    expect(isOpenUIProgram(`\`\`\`openui-lang\n${bareProgram}\n\`\`\``)).toBe(
      true
    )
    expect(isOpenUIProgram(multilineReactive)).toBe(true)
    expect(segmentOpenUIContent(bareProgram)).toEqual([
      { type: "openui", content: bareProgram },
    ])
    expect(segmentOpenUIContent(fencedProgram)).toEqual([
      { type: "markdown", content: "Intro\n" },
      { type: "openui", content: bareProgram },
      { type: "markdown", content: "\nOutro" },
    ])
    expect(segmentOpenUIContent(multilineReactive)).toEqual([
      { type: "openui", content: multilineReactive },
    ])
  })

  it("supports unclosed multiline openui and openui-lang fences during streaming", () => {
    const streamingOpenUI =
      'Intro\n```openui\nroot = Root([card])\ncard = Card("Live"'
    expect(
      segmentOpenUIContent(streamingOpenUI, { isStreaming: true })
    ).toEqual([
      { type: "markdown", content: "Intro\n" },
      {
        type: "openui",
        content: 'root = Root([card])\ncard = Card("Live"',
      },
    ])

    const streamingWithReactive =
      '```openui-lang\n$query = "fleet"\nroot = Root([Text("Hi")])\n``'
    expect(
      segmentOpenUIContent(streamingWithReactive, { isStreaming: true })
    ).toEqual([
      {
        type: "openui",
        content: '$query = "fleet"\nroot = Root([Text("Hi")])',
      },
    ])

    const earlyReactiveOnly = 'Intro\n```openui\n$query = "fleet"'
    expect(
      segmentOpenUIContent(earlyReactiveOnly, { isStreaming: true })
    ).toEqual([
      { type: "markdown", content: "Intro\n" },
      { type: "openui", content: '$query = "fleet"' },
    ])
    // Once finished (non-streaming), a fence with no root stays markdown.
    expect(
      segmentOpenUIContent('```openui\n$query = "fleet"\n```', {
        isStreaming: false,
      })
    ).toEqual([
      { type: "markdown", content: '```openui\n$query = "fleet"\n```' },
    ])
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
