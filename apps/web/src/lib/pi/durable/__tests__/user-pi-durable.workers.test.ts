import { SELF, evictDurableObject } from "cloudflare:test"
import { env } from "cloudflare:workers"
import { describe, expect, it } from "vitest"

import {
  HOSTED_DEFERRED_MODEL_ID,
  HOSTED_DELAY_MODEL_ID,
  HOSTED_FAIL_MODEL_ID,
  HOSTED_HOLD_MODEL_ID,
  HOSTED_MULTI_STEP_DONE_MODEL_ID,
  HOSTED_WRITE_TOOL_MODEL_ID,
} from "./hosted-fixtures"

import type { PlanModeState } from "../../plan-state"
import type { ChatStreamEvent } from "@workspace/pi-protocol/chat-protocol"

type PlanFixtureStub = ReturnType<typeof env.USER_PI_DURABLE.getByName> & {
  replayPlanChange: (
    conversationId: string,
    state: PlanModeState,
    assistantId: string,
    expectedVersion?: number
  ) => Promise<{ state: PlanModeState; version: number }>
  storedPlanAssistantId: (conversationId: string) => Promise<string | undefined>
  storedPlanVersion: (conversationId: string) => Promise<number>
  sessionSummaryRows: () => Promise<
    Array<{
      conversation_id: string
      first_message: string
      message_count: number
      last_entry_id: number
      dirty: number
    }>
  >
  triggerAlarm: () => Promise<void>
}

function chat(user: string) {
  const stub = env.USER_PI_DURABLE.getByName(user) as PlanFixtureStub
  const request = (path: string, method = "GET", data?: object) =>
    stub.fetch(
      new Request("https://user-pi-durable" + path, {
        method,
        ...(data && {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        }),
      })
    )
  return {
    stub,
    request,
    async create() {
      const response = await request("/sessions", "POST")
      expect(response.status).toBe(200)
      const { session } = (await response.json()) as {
        session: { sessionId: string }
      }
      return session.sessionId.slice("durable:".length)
    },
    submit(
      conversationId: string | undefined,
      model = "hosted",
      operationId = crypto.randomUUID(),
      prompt = "hello"
    ) {
      return request("/agent", "POST", {
        prompt,
        conversationId,
        operationId,
        model: { provider: "hosted", id: model },
      })
    },
  }
}

async function events(response: Response) {
  expect(response.status).toBe(200)
  const body = await response.text()
  return body
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as ChatStreamEvent)
}

async function disconnectAfterSnapshot(response: Response) {
  expect(response.status).toBe(200)
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  try {
    while (!buffer.includes("\n")) {
      const { done, value } = await reader.read()
      if (done) throw new Error("Stream ended before its first snapshot")
      buffer += decoder.decode(value, { stream: true })
    }
    expect(JSON.parse(buffer.slice(0, buffer.indexOf("\n")))).toMatchObject({
      type: "snapshot",
      replace: true,
      isRunning: true,
    })
  } finally {
    await reader.cancel()
  }
}

describe("UserPiDurable", () => {
  it("isolates pending plans and rejects stale answers after reconnect", async () => {
    const owner = chat("plan-owner")
    const a = await owner.create()
    await events(
      await owner.request("/agent", "POST", {
        prompt: "plan",
        mode: "plan",
        operationId: crypto.randomUUID(),
        conversationId: a,
        model: { provider: "hosted", id: "Plan:\n1. Atlas lighthouse" },
      })
    )
    const b = await owner.create()
    const other = JSON.stringify(await events(await owner.submit(b)))
    expect(other).not.toContain("tool-PlanWrite")
    expect(other).not.toContain("Atlas lighthouse")
    await evictDurableObject(owner.stub)
    const read = async () =>
      (await events(await owner.request("/stream?id=" + a)))
        .flatMap((event) => (event.type === "snapshot" ? event.messages : []))
        .flatMap((message) => message.parts)
        .find((part) => part.type === "tool-PlanWrite")
    const plan = await read()
    expect(await (await owner.request("/session?id=" + a)).text()).toContain(
      "tool-PlanWrite"
    )
    const fork = await owner.request("/fork?id=" + a, "POST")
    expect(fork.status).toBe(200)
    const { conversationId } = (await fork.json()) as { conversationId: string }
    expect(
      await (await owner.request("/session?id=" + conversationId)).text()
    ).not.toContain("tool-PlanWrite")
    expect(plan).toMatchObject({ input: { pendingDecision: true } })
    if (!plan || !("toolCallId" in plan) || !plan.toolCallId)
      throw new Error("Missing plan")
    const answer = (id: string, callId: string) =>
      owner.request("/signal?id=" + id, "POST", {
        kind: "question",
        callId,
        payload: JSON.stringify({ kind: "single", selectedIds: ["refine"] }),
      })
    expect((await answer(b, plan.toolCallId)).status).toBe(409)
    expect((await answer(a, plan.toolCallId + "-stale")).status).toBe(409)
    expect((await answer(a, plan.toolCallId)).status).toBe(200)
    expect(await read()).toMatchObject({ input: { pendingDecision: false } })
    expect((await answer(a, plan.toolCallId)).status).toBe(409)
  })
})

describe("UserPiDurable plan state", () => {
  it("does not reopen an answered Stay plan when a subsequent Plan turn fails", async () => {
    const owner = chat("plan-stay-fail")
    const id = await owner.create()
    await events(
      await owner.request("/agent", "POST", {
        prompt: "plan",
        mode: "plan",
        operationId: crypto.randomUUID(),
        conversationId: id,
        model: { provider: "hosted", id: "Plan:\n1. Atlas lighthouse" },
      })
    )
    const readPlan = async () =>
      (await events(await owner.request("/stream?id=" + id)))
        .flatMap((event) => (event.type === "snapshot" ? event.messages : []))
        .flatMap((message) => message.parts)
        .find((part) => part.type === "tool-PlanWrite")
    const created = await readPlan()
    expect(created).toMatchObject({ input: { pendingDecision: true } })
    if (!created || !("toolCallId" in created) || !created.toolCallId)
      throw new Error("Missing plan tool call")
    const prefix = `plan-mode-decision-${id}-`
    const assistantId = created.toolCallId.slice(prefix.length)

    const stayed = await owner.request("/signal?id=" + id, "POST", {
      kind: "question",
      callId: created.toolCallId,
      payload: JSON.stringify({ kind: "single", selectedIds: ["stay"] }),
    })
    expect(stayed.status).toBe(200)
    await expect(stayed.json()).resolves.toEqual({ ok: true })
    expect(await readPlan()).toMatchObject({
      input: { pendingDecision: false },
    })

    const failed = await events(
      await owner.request("/agent", "POST", {
        prompt: "follow-up plan that fails",
        mode: "plan",
        operationId: crypto.randomUUID(),
        conversationId: id,
        model: { provider: "hosted", id: HOSTED_FAIL_MODEL_ID },
      })
    )
    expect(failed.at(-1)).toMatchObject({
      type: "snapshot",
      isRunning: false,
      planLabel: "Plan mode",
      failure: expect.any(String),
    })
    // #submit must preserve assistantId across subsequent Plan turns so an
    // answered plan cannot be reopened if the latest message stays assistantId.
    expect(await owner.stub.storedPlanAssistantId(id)).toBe(assistantId)

    await evictDurableObject(owner.stub)
    expect(await owner.stub.storedPlanAssistantId(id)).toBe(assistantId)
    expect(await readPlan()).toMatchObject({
      input: { pendingDecision: false },
    })
    const session = (await (
      await owner.request("/session?id=" + id)
    ).json()) as {
      messages: Array<{
        role: string
        parts: Array<{ type: string; input?: unknown }>
      }>
    }
    // Pi Durable's afterFailedRun: "withdraw" withdraws queued inbox inputs,
    // not the already-placed user entry of the failed run.
    expect(session.messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "user",
    ])
    expect(
      session.messages
        .flatMap((message) => message.parts)
        .find((part) => part.type === "tool-PlanWrite")
    ).toMatchObject({ input: { pendingDecision: false } })
  })

  it("marks all intermediate [DONE:n] steps complete across a multi-step executing turn", async () => {
    const owner = chat("plan-multi-step-done")
    expect(
      (
        await owner.request("/workspace/fs", "POST", {
          op: "write",
          path: "notes.txt",
          content: "workspace notes",
        })
      ).status
    ).toBe(200)
    const id = await owner.create()
    await events(
      await owner.request("/agent", "POST", {
        prompt: "plan two steps",
        mode: "plan",
        operationId: crypto.randomUUID(),
        conversationId: id,
        model: {
          provider: "hosted",
          id: "Plan:\n1. First step\n2. Second step",
        },
      })
    )
    const readPlan = async () =>
      (await events(await owner.request("/stream?id=" + id)))
        .flatMap((event) => (event.type === "snapshot" ? event.messages : []))
        .flatMap((message) => message.parts)
        .find((part) => part.type === "tool-PlanWrite")
    const created = await readPlan()
    if (!created || !("toolCallId" in created) || !created.toolCallId)
      throw new Error("Missing plan tool call")

    const executeDecision = await owner.request("/signal?id=" + id, "POST", {
      kind: "question",
      callId: created.toolCallId,
      payload: JSON.stringify({ kind: "single", selectedIds: ["execute"] }),
    })
    expect(executeDecision.status).toBe(200)
    await expect(executeDecision.json()).resolves.toMatchObject({
      ok: true,
      mode: "agent",
      planAction: "execute",
    })

    const turn = await events(
      await owner.request("/agent", "POST", {
        prompt: "Execute the plan.",
        mode: "agent",
        planAction: "execute",
        operationId: crypto.randomUUID(),
        conversationId: id,
        model: { provider: "hosted", id: HOSTED_MULTI_STEP_DONE_MODEL_ID },
      })
    )
    expect(turn.at(-1)).toMatchObject({
      type: "snapshot",
      isRunning: false,
      planLabel: null,
    })

    const completed = await readPlan()
    expect(completed).toMatchObject({
      input: {
        pendingDecision: false,
        executing: false,
        completed: 2,
        total: 2,
        plan: {
          status: "completed",
          todos: [
            { step: 1, completed: true },
            { step: 2, completed: true },
          ],
        },
      },
    })
  })

  it("ignores a stale concurrent onChange for an already-answered assistantId", async () => {
    const owner = chat("plan-stale-onchange")
    const id = await owner.create()
    await events(
      await owner.request("/agent", "POST", {
        prompt: "plan",
        mode: "plan",
        operationId: crypto.randomUUID(),
        conversationId: id,
        model: { provider: "hosted", id: "Plan:\n1. Atlas lighthouse" },
      })
    )
    const readPlan = async () =>
      (await events(await owner.request("/stream?id=" + id)))
        .flatMap((event) => (event.type === "snapshot" ? event.messages : []))
        .flatMap((message) => message.parts)
        .find((part) => part.type === "tool-PlanWrite")
    const created = await readPlan()
    if (!created || !("toolCallId" in created) || !created.toolCallId)
      throw new Error("Missing plan tool call")
    const prefix = `plan-mode-decision-${id}-`
    expect(created.toolCallId.startsWith(prefix)).toBe(true)
    const assistantId = created.toolCallId.slice(prefix.length)

    const stayed = await owner.request("/signal?id=" + id, "POST", {
      kind: "question",
      callId: created.toolCallId,
      payload: JSON.stringify({ kind: "single", selectedIds: ["stay"] }),
    })
    expect(stayed.status).toBe(200)
    await expect(stayed.json()).resolves.toEqual({ ok: true })

    const currentVersion = await owner.stub.storedPlanVersion(id)
    expect(currentVersion).toBeGreaterThan(0)

    const sameIdReplay = await owner.stub.replayPlanChange(
      id,
      {
        enabled: true,
        executing: false,
        pendingDecision: true,
        pendingDecisionToolCallId: created.toolCallId,
        todos: [{ step: 1, text: "Atlas lighthouse", completed: false }],
      },
      assistantId,
      currentVersion
    )
    expect(sameIdReplay).toMatchObject({
      version: currentVersion,
      state: { pendingDecision: false },
    })
    expect(await readPlan()).toMatchObject({
      input: { pendingDecision: false },
    })

    // A stale expectedVersion must not overwrite storage even for a newer assistantId.
    const staleVersionReplay = await owner.stub.replayPlanChange(
      id,
      {
        enabled: true,
        executing: false,
        pendingDecision: true,
        pendingDecisionToolCallId: `${prefix}assistant-next`,
        todos: [{ step: 1, text: "Stale write", completed: false }],
      },
      "assistant-next",
      currentVersion - 1
    )
    expect(staleVersionReplay).toMatchObject({
      version: currentVersion,
      state: {
        pendingDecision: false,
        todos: [{ step: 1, text: "Atlas lighthouse", completed: false }],
      },
    })
    expect(await owner.stub.storedPlanAssistantId(id)).toBe(assistantId)
    expect(await owner.stub.storedPlanVersion(id)).toBe(currentVersion)

    // A genuinely new assistantId with the matching version must still persist normally.
    const acceptedReplay = await owner.stub.replayPlanChange(
      id,
      {
        enabled: true,
        executing: false,
        pendingDecision: true,
        pendingDecisionToolCallId: `${prefix}assistant-next`,
        todos: [{ step: 1, text: "Updated plan", completed: false }],
      },
      "assistant-next",
      currentVersion
    )
    expect(acceptedReplay.version).toBe(currentVersion + 1)
    expect(await owner.stub.storedPlanVersion(id)).toBe(currentVersion + 1)
    const readStoredPlan = async () =>
      (
        (await (await owner.request("/session?id=" + id)).json()) as {
          messages: Array<{ parts: Array<{ type: string; input?: unknown }> }>
        }
      ).messages
        .flatMap((message) => message.parts)
        .find((part) => part.type === "tool-PlanWrite")
    expect(await readStoredPlan()).toMatchObject({
      input: {
        pendingDecision: true,
        plan: { todos: [{ step: 1, text: "Updated plan", completed: false }] },
      },
    })
  })

  it("persists a completed plan on session read even if the client disconnected mid-turn", async () => {
    const owner = chat("plan-disconnect-read")
    const id = await owner.create()
    await disconnectAfterSnapshot(
      await owner.request("/agent", "POST", {
        prompt: "plan",
        mode: "plan",
        operationId: crypto.randomUUID(),
        conversationId: id,
        model: {
          provider: "hosted",
          id: `${HOSTED_DELAY_MODEL_ID}\nPlan:\n1. Disconnected lighthouse`,
        },
      })
    )
    await expect
      .poll(() => owner.stub.hasAnswered(), { timeout: 3500 })
      .toBe(true)

    const readStoredPlan = async () =>
      (
        (await (await owner.request("/session?id=" + id)).json()) as {
          messages: Array<{
            parts: Array<{
              type: string
              toolCallId?: string
              input?: unknown
            }>
          }>
        }
      ).messages
        .flatMap((message) => message.parts)
        .find((part) => part.type === "tool-PlanWrite")

    // Read directly via GET /session without reattaching /stream.
    const plan = await readStoredPlan()
    expect(plan).toMatchObject({
      input: {
        pendingDecision: true,
        plan: {
          todos: [
            { step: 1, text: "Disconnected lighthouse", completed: false },
          ],
        },
      },
    })
    if (!plan?.toolCallId) throw new Error("Missing reconciled plan toolCallId")

    const stayed = await owner.request("/signal?id=" + id, "POST", {
      kind: "question",
      callId: plan.toolCallId,
      payload: JSON.stringify({ kind: "single", selectedIds: ["stay"] }),
    })
    expect(stayed.status).toBe(200)
    expect(await readStoredPlan()).toMatchObject({
      input: { pendingDecision: false },
    })
  })
})

describe("UserPiDurable lifecycle", () => {
  it("replays a first submission without a session ID in the original conversation", async () => {
    const owner = chat("implicit-replay")
    const operationId = crypto.randomUUID()
    const first = await events(
      await owner.submit(undefined, "hosted", operationId)
    )
    const snapshot = first.find((event) => event.type === "snapshot")
    expect(snapshot?.sessionId).toMatch(/^durable:\d+$/)
    await evictDurableObject(owner.stub)
    const replay = await events(
      await owner.submit(undefined, "hosted", operationId)
    )
    expect(replay).toMatchObject([
      {
        type: "snapshot",
        sessionId: snapshot?.sessionId,
        isRunning: false,
        messages: [{ role: "user" }, { role: "assistant" }],
      },
    ])
    expect(await (await owner.request("/sessions")).json()).toMatchObject({
      sessions: [{ messageCount: 2 }],
    })
  })

  it("continues after disconnect, reattaches to the same transcript, and deduplicates replayed submissions", async () => {
    const owner = chat("reconnect")
    const id = await owner.create()
    const operationId = crypto.randomUUID()
    await disconnectAfterSnapshot(
      await owner.submit(id, HOSTED_DELAY_MODEL_ID, operationId)
    )
    const observed = await events(await owner.request("/stream?id=" + id))

    expect(observed[0]).toMatchObject({
      type: "snapshot",
      sessionId: "durable:" + id,
      isRunning: true,
    })
    expect(observed.at(-1)).toMatchObject({
      type: "snapshot",
      isRunning: false,
    })
    expect(JSON.stringify(observed)).toContain("hosted model reply")
    expect(
      (
        await events(await owner.submit(id, HOSTED_DELAY_MODEL_ID, operationId))
      )[0]
    ).toMatchObject({
      type: "snapshot",
      isRunning: false,
      messages: [{ role: "user" }, { role: "assistant" }],
    })
    expect((await chat("other-owner").request("/stream?id=" + id)).status).toBe(
      404
    )

    await evictDurableObject(owner.stub)
    expect(
      await (await owner.request("/session?id=" + id)).json()
    ).toMatchObject({
      messages: [{ role: "user" }, { role: "assistant" }],
    })
  })

  it("serializes turns per user, scopes Stop to its conversation, and accepts a new turn after Stop", async () => {
    const owner = chat("stop")
    const first = await owner.create()
    const second = await owner.create()
    await disconnectAfterSnapshot(
      await owner.submit(first, HOSTED_HOLD_MODEL_ID)
    )
    expect((await owner.submit(second)).status).toBe(409)
    const queued = await owner.request("/agent", "POST", {
      prompt: "later",
      conversationId: first,
      operationId: crypto.randomUUID(),
      whenBusy: "followUp",
    })
    expect(await events(queued)).toEqual([
      { type: "queue", steering: [], followUp: ["later"] },
    ])
    expect(
      await (await owner.request("/agent/abort?id=" + second, "POST")).json()
    ).toEqual({ aborted: false })
    const watch = await owner.request("/stream?id=" + first)
    expect(
      await (await owner.request("/agent/abort?id=" + first, "POST")).json()
    ).toEqual({ aborted: true })
    expect((await events(watch)).at(-1)).toMatchObject({
      type: "snapshot",
      isRunning: false,
    })
    expect(JSON.stringify(await events(await owner.submit(second)))).toContain(
      "hosted model reply"
    )
  })

  it("admits a follow-up that arrives after the turn is already idle", async () => {
    const owner = chat("idle-follow-up")
    const id = await owner.create()
    await events(await owner.submit(id))
    const followUp = await owner.request("/agent", "POST", {
      prompt: "and then",
      conversationId: id,
      operationId: crypto.randomUUID(),
      whenBusy: "followUp",
      model: { provider: "hosted", id: "hosted" },
    })
    expect(followUp.status).toBe(200)
    const transcript = JSON.stringify(await events(followUp))
    expect(transcript).toContain("and then")
    expect(
      await (await owner.request("/session?id=" + id)).json()
    ).toMatchObject({
      messages: [
        { role: "user" },
        { role: "assistant" },
        { role: "user" },
        { role: "assistant" },
      ],
    })
  })

  it("restores the selected model and resumes a sleeping run after object eviction", async () => {
    const owner = chat("alarm-resume")
    const id = await owner.create()
    await disconnectAfterSnapshot(
      await owner.submit(id, HOSTED_DEFERRED_MODEL_ID)
    )
    await expect.poll(() => owner.stub.hasSleepingPoll()).toBe(true)
    await evictDurableObject(owner.stub)

    await expect
      .poll(() => owner.stub.hasAnswered(), { timeout: 3500 })
      .toBe(true)
    const stream = await events(await owner.request("/stream?id=" + id))
    expect(stream.at(-1)).toMatchObject({ type: "snapshot", isRunning: false })
    expect(JSON.stringify(stream)).toContain(
      "hosted model reply from " + HOSTED_DEFERRED_MODEL_ID
    )
  })

  it("migrates a Pi 1.2 database in place and preserves its conversation ID, workspace, and tombstones", async () => {
    const owner = chat("upgrade")
    await owner.stub.seedPi12()
    await evictDurableObject(owner.stub)
    expect(await (await owner.request("/session?id=2")).json()).toMatchObject({
      id: "2",
      messages: [
        { id: "user-3", parts: [{ type: "text", text: "From Pi 1.2" }] },
      ],
    })
    expect(await owner.stub.schemaState()).toMatchObject({
      versions: [{ version: 3 }],
      legacyTables: [],
      workspace: [{ content: "original" }],
      prefixedIndexes: expect.any(Number),
    })
    expect((await owner.request("/session?id=4")).status).toBe(404)
    expect(await owner.create()).toBe("5")
    expect(JSON.stringify(await events(await owner.submit("2")))).toContain(
      "From Pi 1.2"
    )
  })

  it("forks and tombstones sessions, and erases transcripts and workspace on account deletion", async () => {
    const owner = chat("erase")
    const id = await owner.create()
    await events(await owner.submit(id))
    const fork = await owner.request("/fork?id=" + id, "POST")
    expect(fork.status).toBe(200)
    const { conversationId } = (await fork.json()) as { conversationId: string }
    expect(conversationId).not.toBe(id)
    expect(
      await (await owner.request("/session?id=" + conversationId)).json()
    ).toMatchObject({
      messages: [{ role: "user" }, { role: "assistant" }],
    })
    expect((await owner.request("/session?id=" + id, "DELETE")).status).toBe(
      200
    )
    expect((await owner.request("/session?id=" + id)).status).toBe(404)
    expect((await owner.request("/data", "DELETE")).status).toBe(200)
    expect(await (await owner.request("/sessions")).json()).toEqual({
      sessions: [],
    })
    expect((await owner.request("/session?id=" + conversationId)).status).toBe(
      404
    )
  })

  it("erases a sleeping turn after eviction with project settings unavailable", async () => {
    const owner = chat("erase-sleeping-turn")
    const id = await owner.create()
    await disconnectAfterSnapshot(
      await owner.submit(id, HOSTED_DEFERRED_MODEL_ID)
    )
    await expect.poll(() => owner.stub.hasSleepingPoll()).toBe(true)
    await owner.stub.disableFixtureSettings()
    await evictDurableObject(owner.stub)

    const erased = await owner.request("/data", "DELETE")
    expect(erased.status).toBe(200)
    expect(await erased.json()).toEqual({ erased: true })
    expect((await owner.request("/session?id=" + id)).status).toBe(404)
    expect(await (await owner.request("/sessions")).json()).toEqual({
      sessions: [],
    })
  })

  it("reads the stored sandbox id without starting the harness", async () => {
    const owner = chat("sandbox-id")
    await owner.stub.reportSandboxNotReady()
    const response = await owner.request("/hosted-sandbox-id")
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ sandboxId: null })
  })

  it("returns 503 when the hosted sandbox is not ready to start", async () => {
    const owner = chat("not-ready")
    await owner.stub.reportSandboxNotReady()
    const id = await owner.create()
    const response = await owner.submit(id)
    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toEqual({
      message: "daytona_sandbox_not_ready",
    })
  })

  it("retries a failed workspace handover on the next turn", async () => {
    const owner = chat("volume")
    const path = "scratch/note.md"
    expect(
      (
        await owner.request("/workspace/fs", "POST", {
          op: "write",
          path,
          content: "keep me",
        })
      ).status
    ).toBe(200)
    await owner.stub.enableFixtureVolume()
    const id = await owner.create()
    await events(await owner.submit(id))
    expect(await owner.stub.readFixtureVolume(path)).toBe("")
    let submitted = false
    const retry = owner.submit(id).then((response) => {
      submitted = true
      return response
    })
    try {
      await expect.poll(() => owner.stub.copyPending()).toBe(true)
      expect(submitted).toBe(false)
    } finally {
      await owner.stub.resumeCopy()
    }
    await events(await retry)
    expect(await owner.stub.readFixtureVolume(path)).toBe("keep me")
  })

  it("lists slash commands from the DO store without waking a stopped sandbox", async () => {
    const owner = chat("commands-no-wake")
    expect(
      (
        await owner.request("/workspace/fs", "POST", {
          op: "write",
          path: "pi/prompts/deploy-check.md",
          content: "---\ndescription: Verify deploy\n---\nCheck deploy $1",
        })
      ).status
    ).toBe(200)
    await owner.stub.reportSandboxNotReady()

    const response = await owner.request("/commands")
    expect(response.status).toBe(200)
    const body = (await response.json()) as {
      commands: Array<{ name: string; description?: string; source: string }>
    }
    expect(body.commands).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "deploy-check",
          description: "Verify deploy",
          source: "prompt",
        }),
      ])
    )
  })

  it("serves read-only /workspace/fs operations and maintains fleet_session_summaries across lifecycle", async () => {
    const owner = chat("summaries-lifecycle")
    expect(
      (
        await owner.request("/workspace/fs", "POST", {
          op: "write",
          path: "scratch/read-check.md",
          content: "fast read",
        })
      ).status
    ).toBe(200)
    expect(
      await (
        await owner.request("/workspace/fs", "POST", {
          op: "read",
          path: "scratch/read-check.md",
        })
      ).json()
    ).toEqual({ content: "fast read" })
    expect(
      await (
        await owner.request("/workspace/fs", "POST", {
          op: "stat",
          path: "scratch/read-check.md",
        })
      ).json()
    ).toEqual({ kind: "file", size: 9 })

    const id = await owner.create()
    expect(await owner.stub.sessionSummaryRows()).toEqual([
      expect.objectContaining({
        conversation_id: id,
        first_message: "New chat",
        message_count: 0,
        dirty: 0,
      }),
    ])

    await events(
      await owner.submit(id, "hosted", crypto.randomUUID(), "summarize me")
    )
    // A delayed housekeeping alarm firing after a completed turn must not mark
    // an unchanged idle summary dirty.
    await owner.stub.triggerAlarm()
    expect(await owner.stub.sessionSummaryRows()).toEqual([
      expect.objectContaining({
        conversation_id: id,
        first_message: "summarize me",
        message_count: 2,
        dirty: 0,
      }),
    ])

    const fork = await owner.request("/fork?id=" + id, "POST")
    expect(fork.status).toBe(200)
    const { conversationId: forkedId } = (await fork.json()) as {
      conversationId: string
    }
    expect(await owner.stub.sessionSummaryRows()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          conversation_id: id,
          first_message: "summarize me",
          message_count: 2,
          dirty: 0,
        }),
        expect.objectContaining({
          conversation_id: forkedId,
          first_message: "summarize me",
          message_count: 2,
          dirty: 0,
        }),
      ])
    )

    expect((await owner.request("/session?id=" + id, "DELETE")).status).toBe(
      200
    )
    // An alarm firing after session deletion must not resurrect the summary row.
    await owner.stub.triggerAlarm()
    expect(await owner.stub.sessionSummaryRows()).toEqual([
      expect.objectContaining({
        conversation_id: forkedId,
        first_message: "summarize me",
        message_count: 2,
      }),
    ])
    expect(await (await owner.request("/sessions")).json()).toMatchObject({
      sessions: [
        {
          id: forkedId,
          firstMessage: "summarize me",
          messageCount: 2,
        },
      ],
    })
  })

  it("resolves workerd's callable ctx.exports.UserPiDurable without env.USER_PI_DURABLE", async () => {
    const response = await SELF.fetch(
      "https://fleet-pi.test/probe?user=ctx-exports-owner"
    )
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      namespaceType: "function",
      status: 200,
      body: {
        session: {
          sessionId: expect.stringMatching(/^durable:/),
        },
        messages: [],
      },
    })
  })
})

describe("UserPiDurable permissions", () => {
  it("honors manual, auto, and full permission modes for hosted write calls", async () => {
    const manualOwner = chat("perm-manual")
    const manualId = await manualOwner.create()
    const manualStream = await manualOwner.request("/agent", "POST", {
      prompt: "write in manual mode",
      conversationId: manualId,
      operationId: crypto.randomUUID(),
      permissionMode: "manual",
      model: { provider: "hosted", id: HOSTED_WRITE_TOOL_MODEL_ID },
    })
    expect(manualStream.status).toBe(200)
    await expect.poll(() => manualOwner.stub.hasSleepingPoll()).toBe(true)
    expect(
      (
        await manualOwner.request("/signal?id=" + manualId, "POST", {
          kind: "approval",
          callId: "call-write-perm",
          decision: "approve",
        })
      ).status
    ).toBe(200)
    expect(JSON.stringify(await events(manualStream))).toContain(
      "Write finished."
    )

    const autoOwner = chat("perm-auto")
    const autoId = await autoOwner.create()
    const autoEvents = await events(
      await autoOwner.request("/agent", "POST", {
        prompt: "write in auto mode",
        conversationId: autoId,
        operationId: crypto.randomUUID(),
        permissionMode: "auto",
        model: { provider: "hosted", id: HOSTED_WRITE_TOOL_MODEL_ID },
      })
    )
    expect(JSON.stringify(autoEvents)).toContain("Write finished.")
    expect(
      await (
        await autoOwner.request("/workspace/fs", "POST", {
          op: "read",
          path: "scratch/perm-check.txt",
        })
      ).json()
    ).toEqual({ content: "written via permission mode" })

    const updated = await autoOwner.request("/permission-mode", "POST", {
      permissionMode: "full",
    })
    expect(updated.status).toBe(200)
    await expect(updated.json()).resolves.toEqual({
      ok: true,
      permissionMode: "full",
    })
  })
})
