import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context"
import {
  createRegistry,
  Harness,
  MemoryStorage,
} from "@earendil-works/pi-durable"
import { describe, expect, it } from "vitest"

import {
  HOSTED_CONTEXT_LIMITS,
  affectsWorkspaceContext,
  createHostedWorkspaceContext,
  expandHostedPromptTemplate,
  parseFrontmatter,
} from "@/lib/pi/durable/hosted-workspace-context"
import { PROJECT_MEMORY_LIMITS } from "@/lib/pi/workspace-memory-core"

import {
  formatProjectMemoryForStartupContext,
  readProjectMemoryIndex,
} from "../../../../../../../.pi/extensions/lib/workspace-memory-index"
import { registerHostedTurn } from "../hosted-harness"

import {
  createHostedTrace,
  createScriptedSandboxPort,
  hostedModels,
} from "./hosted-fixtures"

import type { HostedWorkspaceReader } from "@/lib/pi/durable/hosted-workspace-context"
import type { Models } from "@earendil-works/pi-ai"

type Files = Record<string, string>

/** In-memory workspace reader that counts reads. */
function fakeReader(files: Files) {
  const reads: Array<string> = []
  const reader: HostedWorkspaceReader = {
    read: (path) => {
      reads.push(path)
      return Promise.resolve(files[path])
    },
    list: (dir) => {
      const prefix = `${dir}/`
      const children = new Map<string, boolean>()
      for (const path of Object.keys(files)) {
        if (!path.startsWith(prefix)) continue
        const [name, ...rest] = path.slice(prefix.length).split("/")
        children.set(name, rest.length > 0 || children.get(name) === true)
      }
      return Promise.resolve(
        [...children].map(([name, isDirectory]) => ({ name, isDirectory }))
      )
    },
  }
  return { reader, reads }
}

type RenderableSection = {
  key: string
  render: (input: never, context: never) => unknown
}

async function renderSections(
  context: ReturnType<typeof createHostedWorkspaceContext>
) {
  const sections = (context.extension.sections ??
    []) as unknown as Array<RenderableSection>
  const rendered: Record<string, string | undefined> = {}
  for (const section of sections) {
    rendered[section.key] = (await section.render({} as never, {} as never)) as
      | string
      | undefined
  }
  return rendered
}

const MEMORY: Files = {
  "memory/project/decisions.md":
    "# Decisions\n\n- We deploy previews from the staging branch.\n- Billing uses Stripe webhooks.\n",
  "memory/project/preferences.md":
    "# Preferences\n\n- The user prefers small pull requests.\n",
  "memory/project/scratchpad.md": "# Scratchpad\n\n- an orphaned note\n",
}

describe("hosted workspace context sections", () => {
  it("renders policy files in order and maps memory to tool paths", async () => {
    const { reader } = fakeReader({
      "AGENTS.md": "# Agent Workspace\nRead before writing.",
      "system/identity.md": "# Identity\nYou help one user.",
      ...MEMORY,
    })
    const context = createHostedWorkspaceContext(reader)
    context.beginTurn("how do we deploy previews?")
    const rendered = await renderSections(context)

    const workspace = rendered.workspace ?? ""
    expect(workspace.indexOf("--- AGENTS.md ---")).toBeLessThan(
      workspace.indexOf("--- system/identity.md ---")
    )
    expect(workspace).toContain("You help one user.")

    const memory = rendered["project-memory"] ?? ""
    expect(memory).toContain("memory/project/decisions.md")
    expect(memory).not.toContain("agent-workspace/")
    expect(memory).toContain("deploy previews")
    expect(memory.indexOf("deploy previews")).toBeLessThan(
      memory.indexOf("Billing uses Stripe")
    )
    expect(memory).toContain("orphaned: scratchpad.md")
  })

  it("falls back to a short rule set when the workspace has no policy", async () => {
    const context = createHostedWorkspaceContext(fakeReader({}).reader)
    const rendered = await renderSections(context)

    expect(rendered.workspace).toContain("has no AGENTS.md or system/ policy")
    expect(rendered["workspace-skills"]).toBeUndefined()
  })

  it("caps each policy file and the policy total", async () => {
    const huge = "x".repeat(HOSTED_CONTEXT_LIMITS.policyFileChars * 2)
    const { reader } = fakeReader({
      "AGENTS.md": huge,
      "system/identity.md": huge,
      "system/behavior.md": huge,
      "system/constraints.md": huge,
    })
    const rendered = await renderSections(createHostedWorkspaceContext(reader))

    const workspace = rendered.workspace ?? ""
    expect(workspace.length).toBeLessThan(
      HOSTED_CONTEXT_LIMITS.policyTotalChars + 1000
    )
    expect(workspace).toContain("…")
  })

  it("indexes skills with a description and skips unsafe or empty ones", async () => {
    const { reader } = fakeReader({
      "pi/skills/plan/SKILL.md":
        "---\nname: execution-plan\ndescription: Write a resumable plan.\n---\n# Plan\n",
      "pi/skills/blank/SKILL.md": "# No frontmatter\n",
      "pi/skills/..hidden/SKILL.md":
        "---\nname: x\ndescription: should not load\n---\n",
    })
    const rendered = await renderSections(createHostedWorkspaceContext(reader))

    expect(rendered["workspace-skills"]).toContain(
      "- execution-plan: Write a resumable plan. (pi/skills/plan/SKILL.md)"
    )
    expect(rendered["workspace-skills"]).not.toContain("blank")
    expect(rendered["workspace-skills"]).not.toContain("should not load")
  })

  it("retains the workspace snapshot across turns and invalidates on relevant writes, shell commands, or TTL expiry", async () => {
    const { reader, reads } = fakeReader({
      "AGENTS.md": "rules",
      ...MEMORY,
    })
    let now = 1_000
    const context = createHostedWorkspaceContext(reader, {
      snapshotTtlMs: 60_000,
      now: () => now,
    })
    context.beginTurn("first")
    await renderSections(context)
    const afterFirst = reads.length
    await renderSections(context)
    expect(reads.length).toBe(afterFirst)

    // Unrelated writes do not invalidate the snapshot.
    context.noteWrite("scratch/notes.md")
    await renderSections(context)
    expect(reads.length).toBe(afterFirst)

    // Relevant writes invalidate the snapshot.
    context.noteWrite("memory/project/decisions.md")
    await renderSections(context)
    expect(reads.length).toBe(afterFirst * 2)

    // Starting a new turn within TTL retains the snapshot while re-scoring memory.
    context.beginTurn("billing webhooks")
    const secondRendered = await renderSections(context)
    expect(reads.length).toBe(afterFirst * 2)
    expect(secondRendered["project-memory"]).toContain("Billing uses Stripe")

    // Simple read-only shell commands keep the snapshot warm.
    context.noteShell("ls memory/project")
    await renderSections(context)
    expect(reads.length).toBe(afterFirst * 2)

    // Shell redirection or chained commands invalidate the snapshot.
    context.noteShell("cat AGENTS.md > memory/project/decisions.md")
    await renderSections(context)
    expect(reads.length).toBe(afterFirst * 3)

    context.noteShell("ls; rm memory/project/decisions.md")
    await renderSections(context)
    expect(reads.length).toBe(afterFirst * 4)

    // Advancing past TTL invalidates the snapshot.
    now += 60_001
    await renderSections(context)
    expect(reads.length).toBe(afterFirst * 5)
  })

  it("renders hosted mode-context and OpenUI instructions for Agent, Plan, Harness, and Plan execution", async () => {
    const { reader } = fakeReader({ "AGENTS.md": "rules" })
    const context = createHostedWorkspaceContext(reader)

    context.beginTurn("build a chart", {
      mode: "agent",
      allowedTools: ["read", "write", "edit", "questionnaire"],
    })
    const agentRendered = await renderSections(context)
    expect(agentRendered["mode-context"]).toContain("[AGENT MODE ACTIVE]")
    expect(agentRendered["mode-context"]).toContain("root = Root(")

    context.beginTurn("plan this refactor", {
      mode: "plan",
      allowedTools: ["read", "search", "questionnaire"],
    })
    const planRendered = await renderSections(context)
    expect(planRendered["mode-context"]).toContain("[PLAN MODE ACTIVE]")
    expect(planRendered["mode-context"]).toContain(
      "You can only use: read, search, questionnaire"
    )
    expect(planRendered["mode-context"]).toContain("root = Root(")

    context.beginTurn("tune workspace policy", {
      mode: "harness",
      allowedTools: ["read", "write", "edit", "questionnaire"],
    })
    const harnessRendered = await renderSections(context)
    expect(harnessRendered["mode-context"]).toContain("[HARNESS MODE ACTIVE]")
    expect(harnessRendered["mode-context"]).toContain("confirm: true")
    expect(harnessRendered["mode-context"]).toContain("root = Root(")

    context.beginTurn("execute", {
      mode: "agent",
      planState: {
        enabled: false,
        executing: true,
        todos: [
          { step: 1, text: "Inspect files", completed: true },
          { step: 2, text: "Apply patch", completed: false },
        ],
      },
    })
    const execRendered = await renderSections(context)
    expect(execRendered["mode-context"]).toContain(
      "[EXECUTING PLAN - Full tool access enabled]"
    )
    expect(execRendered["mode-context"]).toContain("2. Apply patch")
    expect(execRendered["mode-context"]).toContain("[DONE:n]")
    expect(execRendered["mode-context"]).toContain("root = Root(")
  })

  it("bounds orphaned project memory reads and the rendered list", async () => {
    const orphans: Files = {}
    const total = PROJECT_MEMORY_LIMITS.orphanedFiles + 5
    for (let i = 0; i < total; i += 1) {
      orphans[`memory/project/note-${String(i).padStart(2, "0")}.md`] =
        "# Note\n\n- an orphaned note\n"
    }
    const { reader, reads } = fakeReader(orphans)
    const rendered = await renderSections(createHostedWorkspaceContext(reader))

    const orphanReads = reads.filter((path) => path.includes("/note-"))
    expect(orphanReads).toHaveLength(PROJECT_MEMORY_LIMITS.orphanedFiles)
    const memory = rendered["project-memory"] ?? ""
    expect(memory).toContain("note-00.md")
    expect(memory).not.toContain(`note-${total - 1}.md`)
    expect(memory).toContain("and 5 more")
  })

  it("classifies which writes change the rendered context", () => {
    expect(affectsWorkspaceContext("AGENTS.md")).toBe(true)
    expect(affectsWorkspaceContext("./system/identity.md")).toBe(true)
    expect(
      affectsWorkspaceContext(
        "/home/daytona/agent-workspace/memory/project/a.md"
      )
    ).toBe(true)
    expect(
      affectsWorkspaceContext("agent-workspace/pi/skills/x/SKILL.md")
    ).toBe(true)
    expect(affectsWorkspaceContext("system/../AGENTS.md")).toBe(true)
    expect(affectsWorkspaceContext("scratch/../memory/project/a.md")).toBe(true)
    expect(affectsWorkspaceContext("system/./identity.md")).toBe(true)
    expect(affectsWorkspaceContext("memory/project/../daily/a.md")).toBe(false)
    expect(affectsWorkspaceContext("memory/daily/2026-11-09.md")).toBe(false)
    expect(affectsWorkspaceContext("scratch/tmp/a")).toBe(false)
  })
})

describe("hosted memory parity with the local extension", () => {
  it("renders the same memory block as the local reader", async () => {
    const root = mkdtempSync(join(tmpdir(), "fleet-memory-parity-"))
    try {
      for (const [path, content] of Object.entries(MEMORY)) {
        const target = join(root, "agent-workspace", path)
        mkdirSync(dirname(target), { recursive: true })
        writeFileSync(target, content)
      }
      const prompt = "who handles billing webhooks?"
      const local = formatProjectMemoryForStartupContext(
        await readProjectMemoryIndex(root),
        prompt
      )

      const context = createHostedWorkspaceContext(fakeReader(MEMORY).reader)
      context.beginTurn(prompt)
      const hosted = (await renderSections(context))["project-memory"]

      expect(hosted).toBe(local.replaceAll("agent-workspace/", ""))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe("hosted prompt templates", () => {
  const { reader } = fakeReader({
    "pi/prompts/review.md":
      "---\ndescription: Review a file\n---\nReview $1 carefully. All args: $ARGUMENTS",
  })

  it("expands /name with positional and full arguments", async () => {
    await expect(
      expandHostedPromptTemplate("/review src/app.ts fast", reader)
    ).resolves.toBe("Review src/app.ts carefully. All args: src/app.ts fast")
  })

  it("leaves plain prompts and unknown or unsafe templates alone", async () => {
    for (const prompt of ["hello", "/missing now", "/../etc/passwd", "/"]) {
      await expect(expandHostedPromptTemplate(prompt, reader)).resolves.toBe(
        prompt
      )
    }
  })

  it("parses flat frontmatter with quotes", () => {
    expect(
      parseFrontmatter("---\nname: \"demo\"\ndescription: 'a b'\n---\nbody")
    ).toEqual({ name: "demo", description: "a b" })
  })
})

describe("hosted harness workspace context", () => {
  it("sends workspace policy, memory, skills and expanded prompt to the model", async () => {
    const port = createScriptedSandboxPort(createHostedTrace(), {
      "AGENTS.md": "WORKSPACE-RULES-MARKER",
      "memory/project/preferences.md": [
        "# Preferences",
        "",
        "- PREFERENCE-MARKER",
        ...Array.from({ length: 10 }, (_, index) => `- filler ${index} alpha`),
        "- template-marker is admitted before scoring",
      ].join("\n"),
      "pi/skills/plan/SKILL.md":
        "---\nname: plan\ndescription: SKILL-MARKER\n---\n",
      "pi/prompts/hello.md": "TEMPLATE-MARKER for $1",
    })
    const requests: Array<string> = []
    const models = {
      ...hostedModels,
      streamSimple(model: { id?: string } | undefined, request: unknown) {
        requests.push(JSON.stringify(request))
        return hostedModels.streamSimple(model)
      },
    } as unknown as Models
    const registry = createRegistry()
    const turn = await registerHostedTurn(registry, {
      port,
      mode: "agent",
      canExec: false,
      project: null,
      prompt: "/hello world",
    })
    expect(turn.agent.tools.map((tool) => tool.name)).toEqual([
      "read",
      "write",
      "edit",
      "questionnaire",
    ])
    const context = BACKGROUND_CONTEXT
    const harness = await Harness.open(
      new MemoryStorage(),
      {
        registry,
        models,
        env: () => turn.environment,
      },
      context
    )
    try {
      const session = await harness.createConversation(
        {
          ownership: { kind: "ownerless" },
          agent: {
            ...turn.agent,
            model: { provider: "hosted", modelId: "hosted" },
          },
        },
        context
      )
      const submission = await session.submit(
        { type: "input", content: await turn.expandPrompt("/hello world") },
        context
      )
      await submission.wait(context)
      expect(requests[0]).toContain("WORKSPACE-RULES-MARKER")
      expect(requests[0]).toContain("PREFERENCE-MARKER")
      expect(requests[0]).toContain("SKILL-MARKER")
      expect(requests[0]).toContain("TEMPLATE-MARKER for world")
      expect(requests[0]).toContain(
        "template-marker is admitted before scoring"
      )
      expect(requests[0]).toContain("[AGENT MODE ACTIVE]")
      expect(requests[0]).toContain("root = Root(")
    } finally {
      await harness.close(context)
    }
  })
})
