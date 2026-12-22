import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const createAgentSessionFromServices = vi.fn()
const createAgentSessionRuntime = vi.fn()
const createAgentSessionServices = vi.fn()
const getAgentDir = vi.fn(() => "/tmp/pi-agent")
const isDaytonaEnabled = vi.fn(() => false)
const releaseUserSandbox = vi.fn(() => Promise.resolve())

vi.mock("@earendil-works/pi-coding-agent", () => ({
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  createAgentSessionServices,
  getAgentDir,
}))

vi.mock("@/lib/daytona/user-sandbox", () => ({
  getCachedUserSandbox: vi.fn(() => undefined),
  getUserSandbox: vi.fn(),
  isDaytonaEnabled,
  releaseUserSandbox,
}))

describe("answerChatQuestion", () => {
  let root = ""

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "fleet-pi-server-runtime-"))
    createAgentSessionFromServices.mockReset()
    createAgentSessionRuntime.mockReset()
    createAgentSessionServices.mockReset()
    releaseUserSandbox.mockClear()
    getAgentDir.mockClear()
  })

  afterEach(() => {
    vi.resetModules()
    rmSync(root, { force: true, recursive: true })
  })

  it("rejects stale plan decision tool call ids", async () => {
    const sessionFile = createSessionFile(root, "session-a.jsonl")
    const { answerChatQuestion, retainPiRuntime } =
      await import("../server-runtime")
    const { applyPlanMode, finalizePlanTurn, getPlanState } =
      await import("../plan-mode")
    const runtime = createMockRuntime("session-a", sessionFile)

    retainPiRuntime(runtime)
    addAssistantMessage(
      runtime,
      "assistant-plan",
      `Plan:\n1. Inspect the runtime\n2. Verify the queue`
    )
    applyPlanMode(runtime, "plan")
    const planTurn = finalizePlanTurn({
      runtime,
      assistantId: "assistant-plan",
      assistantText: `Plan:\n1. Inspect the runtime\n2. Verify the queue`,
      mode: "plan",
    })

    const result = answerChatQuestion({
      sessionId: "session-a",
      toolCallId: "plan-mode-decision-stale",
      answer: { kind: "single", selectedIds: ["execute"] },
    })

    expect(planTurn?.planPart?.toolCallId).toBe(
      "plan-mode-decision-assistant-plan"
    )
    expect(result).toEqual({
      ok: false,
      message: "Plan question is no longer active.",
    })
    expect(getPlanState(runtime).pendingDecision).toBe(true)
  })

  it("accepts the active plan decision token for the same session", async () => {
    const sessionFile = createSessionFile(root, "session-b.jsonl")
    const { answerChatQuestion, retainPiRuntime } =
      await import("../server-runtime")
    const { applyPlanMode, finalizePlanTurn, getPlanState } =
      await import("../plan-mode")
    const runtime = createMockRuntime("session-b", sessionFile)

    retainPiRuntime(runtime)
    addAssistantMessage(
      runtime,
      "assistant-active",
      `Plan:\n1. Confirm the fix`
    )
    applyPlanMode(runtime, "plan")
    const planTurn = finalizePlanTurn({
      runtime,
      assistantId: "assistant-active",
      assistantText: `Plan:\n1. Confirm the fix`,
      mode: "plan",
    })
    const toolCallId = planTurn?.planPart?.toolCallId

    const result = answerChatQuestion({
      sessionId: "session-b",
      toolCallId,
      answer: { kind: "single", selectedIds: ["execute"] },
    })

    expect(toolCallId).toBe("plan-mode-decision-assistant-active")
    expect(result).toMatchObject({
      ok: true,
      mode: "agent",
      planAction: "execute",
    })
    expect(getPlanState(runtime).pendingDecision).toBe(false)
    expect(getPlanState(runtime).executing).toBe(true)
  })

  it("rejects stale non-plan questionnaire answers", async () => {
    const { answerChatQuestion } = await import("../server-runtime")

    expect(
      answerChatQuestion({
        toolCallId: "questionnaire-missing",
        answer: { kind: "skip" },
      })
    ).toEqual({
      ok: false,
      message: "Question is no longer active.",
    })
  })

  it("does not reuse a conflicting sessionId when sessionFile points elsewhere", async () => {
    const sessionFile = createSessionFile(root, "session-c.jsonl")
    const conflictingFile = createSessionFile(root, "session-other.jsonl")
    const { answerChatQuestion, retainPiRuntime } =
      await import("../server-runtime")
    const { applyPlanMode, finalizePlanTurn } = await import("../plan-mode")
    const runtime = createMockRuntime("session-c", sessionFile)

    retainPiRuntime(runtime)
    addAssistantMessage(
      runtime,
      "assistant-conflict",
      `Plan:\n1. Keep session safe`
    )
    applyPlanMode(runtime, "plan")
    const planTurn = finalizePlanTurn({
      runtime,
      assistantId: "assistant-conflict",
      assistantText: `Plan:\n1. Keep session safe`,
      mode: "plan",
    })

    const result = answerChatQuestion({
      sessionFile: conflictingFile,
      sessionId: "session-c",
      toolCallId: planTurn?.planPart?.toolCallId,
      answer: { kind: "single", selectedIds: ["execute"] },
    })

    expect(result).toEqual({
      ok: false,
      message:
        "Plan session is no longer active. Send a new message to continue.",
    })
  })

  it("matches queued follow-ups on a fresh session before the session file exists", async () => {
    const sessionFile = join(
      root,
      ".fleet",
      "sessions",
      "pending-session.jsonl"
    )
    const { queuePromptOnActiveSession, retainPiRuntime } =
      await import("../server-runtime")
    const runtime = createMockRuntime("session-queue", sessionFile)
    runtime.session.isStreaming = true

    retainPiRuntime(runtime)

    const queued = await queuePromptOnActiveSession(
      {
        sessionFile,
        sessionId: "session-queue",
      },
      "queued prompt",
      "followUp"
    )

    expect(runtime.session.prompt).toHaveBeenCalledWith("queued prompt", {
      expandPromptTemplates: true,
      streamingBehavior: "followUp",
    })
    expect(queued).toEqual({
      steering: [],
      followUp: [],
    })
  })

  it("aborts only active streaming sessions", async () => {
    const sessionFile = createSessionFile(root, "session-abort.jsonl")
    const { abortActiveSession, retainPiRuntime } =
      await import("../server-runtime")
    const runtime = createMockRuntime("session-abort", sessionFile)

    retainPiRuntime(runtime)

    await expect(
      abortActiveSession({
        sessionFile,
        sessionId: "session-abort",
      })
    ).resolves.toBe(false)
    expect(runtime.session.abort).not.toHaveBeenCalled()

    runtime.session.isStreaming = true

    await expect(
      abortActiveSession({
        sessionFile,
        sessionId: "session-abort",
      })
    ).resolves.toBe(true)
    expect(runtime.session.abortBash).toHaveBeenCalledTimes(1)
    expect(runtime.session.abortRetry).toHaveBeenCalledTimes(1)
    expect(runtime.session.abortCompaction).toHaveBeenCalledTimes(1)
    expect(runtime.session.abort).toHaveBeenCalledTimes(1)
  })

  it("does not queue prompts or aborts when no matching runtime is active", async () => {
    const sessionFile = createSessionFile(root, "session-idle.jsonl")
    const { abortActiveSession, queuePromptOnActiveSession, retainPiRuntime } =
      await import("../server-runtime")
    const runtime = createMockRuntime("session-idle", sessionFile)

    retainPiRuntime(runtime)

    await expect(
      queuePromptOnActiveSession(
        {
          sessionFile,
          sessionId: "session-idle",
        },
        "queued prompt",
        "followUp"
      )
    ).resolves.toBeUndefined()
    expect(runtime.session.prompt).not.toHaveBeenCalled()

    await expect(
      abortActiveSession({
        sessionId: "missing-session",
      })
    ).resolves.toBe(false)
  })

  it("clears a pending disposal timer when retaining the same runtime again", async () => {
    vi.useFakeTimers()
    const sessionFile = createSessionFile(root, "session-retain.jsonl")
    const runtime = createMockRuntime("session-retain", sessionFile)

    try {
      const { retainPiRuntime } = await import("../server-runtime")
      const releaseRuntime = retainPiRuntime(runtime)

      releaseRuntime()
      retainPiRuntime(runtime)
      await vi.runOnlyPendingTimersAsync()

      expect(runtime.dispose).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it("does not queue a follow-up onto another user's active runtime", async () => {
    const sessionFile = join(root, ".fleet", "sessions", "shared-session.jsonl")
    const { queuePromptOnActiveSession, retainPiRuntime } =
      await import("../server-runtime")
    const runtime = createMockRuntime("session-shared", sessionFile)
    runtime.session.isStreaming = true

    retainPiRuntime(runtime, "user-a")

    const queued = await queuePromptOnActiveSession(
      {
        sessionFile,
        sessionId: "session-shared",
        userId: "user-b",
      },
      "queued prompt",
      "followUp"
    )

    expect(queued).toBeUndefined()
    expect(runtime.session.prompt).not.toHaveBeenCalled()
  })

  it("limits active tools in harness mode to workspace architecture tools", async () => {
    const sessionFile = createSessionFile(root, "session-harness.jsonl")
    const { applyPlanMode, getChatMode } = await import("../plan-mode")
    const runtime = createMockRuntime("session-harness", sessionFile)

    applyPlanMode(runtime, "harness")

    const activeTools =
      runtime.session.setActiveToolsByName.mock.calls.at(-1)?.[0]
    expect(getChatMode(runtime)).toBe("harness")
    expect(activeTools).toContain("workspace_write")
    expect(activeTools).toContain("resource_install")
    expect(activeTools).toContain("project_inventory")
    expect(activeTools).not.toContain("edit")
    expect(activeTools).not.toContain("write")
  })

  it("clears cached chat mode when a runtime is disposed", async () => {
    vi.useFakeTimers()
    const previousTtl = process.env.FLEET_PI_RUNTIME_TTL_MS
    process.env.FLEET_PI_RUNTIME_TTL_MS = "0"
    const sessionFile = createSessionFile(root, "session-disposal.jsonl")
    const runtime = createMockRuntime("session-disposal", sessionFile)

    try {
      const { retainPiRuntime } = await import("../server-runtime")
      const { applyPlanMode, getChatMode } = await import("../plan-mode")
      const releaseRuntime = retainPiRuntime(runtime)
      applyPlanMode(runtime, "harness")

      expect(getChatMode(runtime)).toBe("harness")

      releaseRuntime()
      await vi.advanceTimersToNextTimerAsync()

      expect(runtime.dispose).toHaveBeenCalledTimes(1)
      expect(getChatMode(runtime)).toBe("agent")
    } finally {
      process.env.FLEET_PI_RUNTIME_TTL_MS = previousTtl
      vi.useRealTimers()
    }
  })

  it("keeps a user's sandbox alive while another runtime for that user is active", async () => {
    vi.useFakeTimers()
    const previousTtl = process.env.FLEET_PI_RUNTIME_TTL_MS
    process.env.FLEET_PI_RUNTIME_TTL_MS = "0"
    const firstRuntime = createMockRuntime(
      "session-disposal-a",
      createSessionFile(root, "session-disposal-a.jsonl")
    )
    const secondRuntime = createMockRuntime(
      "session-disposal-b",
      createSessionFile(root, "session-disposal-b.jsonl")
    )

    try {
      const { retainPiRuntime } = await import("../server-runtime")
      const releaseFirst = retainPiRuntime(firstRuntime, "user-1")
      const releaseSecond = retainPiRuntime(secondRuntime, "user-1")

      releaseFirst()
      await vi.advanceTimersToNextTimerAsync()

      expect(firstRuntime.dispose).toHaveBeenCalledTimes(1)
      expect(releaseUserSandbox).not.toHaveBeenCalled()

      releaseSecond()
      await vi.advanceTimersToNextTimerAsync()

      expect(secondRuntime.dispose).toHaveBeenCalledTimes(1)
      expect(releaseUserSandbox).toHaveBeenCalledWith("user-1")
    } finally {
      process.env.FLEET_PI_RUNTIME_TTL_MS = previousTtl
      vi.useRealTimers()
    }
  })

  it("disposes the replaced runtime when two runtimes are tracked for the same session", async () => {
    const sessionFile = createSessionFile(root, "session-sequential.jsonl")
    const { retainPiRuntime } = await import("../server-runtime")
    const first = createMockRuntime("session-sequential", sessionFile)
    const second = createMockRuntime("session-sequential", sessionFile)

    const releaseFirst = retainPiRuntime(first)
    releaseFirst()
    retainPiRuntime(second)

    expect(first.dispose).toHaveBeenCalledTimes(1)
    expect(second.dispose).not.toHaveBeenCalled()
  })

  it("a stale scheduled disposal never disposes a newer runtime", async () => {
    vi.useFakeTimers()
    const previousTtl = process.env.FLEET_PI_RUNTIME_TTL_MS
    process.env.FLEET_PI_RUNTIME_TTL_MS = "0"
    const sessionFile = createSessionFile(root, "session-stale.jsonl")
    try {
      const { retainPiRuntime } = await import("../server-runtime")
      const first = createMockRuntime("session-stale", sessionFile)
      const releaseFirst = retainPiRuntime(first)
      // Schedule disposal targeting the first runtime.
      releaseFirst()

      // Tracking a newer runtime for the same session replaces the first.
      const second = createMockRuntime("session-stale", sessionFile)
      retainPiRuntime(second)

      await vi.runOnlyPendingTimersAsync()

      // The replaced runtime is disposed once; the stale timer (if it survived)
      // must never dispose the newer runtime.
      expect(first.dispose).toHaveBeenCalledTimes(1)
      expect(second.dispose).not.toHaveBeenCalled()
    } finally {
      process.env.FLEET_PI_RUNTIME_TTL_MS = previousTtl
      vi.useRealTimers()
    }
  })

  it("only evicts released idle sessions and refuses admission when all are busy", async () => {
    const { retainPiRuntime } = await import("../server-runtime")
    const sessions = Array.from({ length: 51 }, (_, i) =>
      createMockRuntime(String(i), join(root, String(i)))
    )
    const releases = sessions
      .slice(0, 50)
      .map((runtime) => retainPiRuntime(runtime))
    for (const runtime of sessions)
      Object.assign(runtime.session, { isStreaming: true })
    retainPiRuntime(sessions[49])()
    releases[0]()
    expect(() =>
      retainPiRuntime(createMockRuntime("0", join(root, "0")))
    ).toThrow(/streaming/)
    expect(() => retainPiRuntime(sessions[50])).toThrow(/busy/)
    expect(
      sessions.every((runtime) => runtime.dispose.mock.calls.length === 0)
    ).toBe(true)
    Object.assign(sessions[1].session, { isStreaming: false })
    releases[1]()
    retainPiRuntime(sessions[50])
    expect(sessions[1].dispose).toHaveBeenCalledOnce()
    expect(sessions[0].dispose).not.toHaveBeenCalled()
  })

  it("does not evict the same-session record at the concurrency cap", async () => {
    const { retainPiRuntime } = await import("../server-runtime")
    const sessionFile = createSessionFile(root, "session-cap.jsonl")
    const first = createMockRuntime("cap-session", sessionFile)
    const releaseFirst = retainPiRuntime(first)
    releaseFirst()

    // Fill up to MAX_CONCURRENT_RUNTIMES (50) with distinct sessions so that
    // `first` is the oldest idle record.
    for (let i = 1; i < 50; i++) {
      retainPiRuntime(
        createMockRuntime(
          `cap-other-${i}`,
          createSessionFile(root, `cap-other-${i}.jsonl`)
        )
      )
    }

    // Tracking a replacement for the oldest session must not evict its record;
    // the old runtime is disposed by the replacement, the new one stays alive.
    const replacement = createMockRuntime("cap-session", sessionFile)
    retainPiRuntime(replacement)

    expect(first.dispose).toHaveBeenCalledTimes(1)
    expect(replacement.dispose).not.toHaveBeenCalled()
  })
})

describe("runtime retention and setup failures", () => {
  const mockedModules = [
    "@/lib/daytona/resolve-user-sandbox-context",
    "@/lib/daytona/tool-context",
    "@/lib/deployment/environment",
    "../server-shared",
    "../server-sessions",
    "../runtime/model-catalog",
    "../runtime/openai-chat-completions-compat",
    "../runtime/session-factory",
    "../runtime/user-provider-secrets",
  ]
  let root = ""

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "fleet-pi-server-runtime-"))
    createAgentSessionFromServices.mockReset()
    createAgentSessionRuntime.mockReset()
    createAgentSessionServices.mockReset()
    isDaytonaEnabled.mockReset()
    isDaytonaEnabled.mockReturnValue(false)
    releaseUserSandbox.mockClear()
    getAgentDir.mockClear()
  })

  afterEach(() => {
    for (const modulePath of mockedModules) {
      vi.doUnmock(modulePath)
    }
    vi.resetModules()
    rmSync(root, { force: true, recursive: true })
  })

  it("refuses to replace a retained non-streaming runtime", async () => {
    const sessionFile = createSessionFile(root, "session-retained.jsonl")
    const { retainPiRuntime } = await import("../server-runtime")
    const first = createMockRuntime("session-retained", sessionFile)
    const second = createMockRuntime("session-retained", sessionFile)

    retainPiRuntime(first)

    expect(() => retainPiRuntime(second)).toThrow(
      "This session is already in use."
    )
    expect(first.dispose).not.toHaveBeenCalled()
    expect(second.dispose).not.toHaveBeenCalled()
  })

  it("disposes the runtime and clears plan mode without leaving a slot when setup fails", async () => {
    const sessionFile = createSessionFile(root, "session-setup-fail.jsonl")
    const fresh = createMockRuntime("session-setup-fail", sessionFile)
    fresh.session.setActiveToolsByName.mockImplementation(() => {
      throw new Error("plan mode setup failed")
    })
    mockCreatePiRuntimeDeps(root, "session-setup-fail", sessionFile)
    createAgentSessionRuntime.mockResolvedValueOnce(fresh)

    const { createPiRuntime } = await import("../server-runtime")
    const { getChatMode } = await import("../plan-mode")
    const { getActiveSessionRecords } =
      await import("../runtime/active-sessions")

    await expect(
      createPiRuntime(
        { projectRoot: root, workspaceRoot: root },
        { sessionId: "session-setup-fail", mode: "harness" },
        undefined
      )
    ).rejects.toThrow("plan mode setup failed")

    expect(fresh.dispose).toHaveBeenCalledTimes(1)
    expect(getActiveSessionRecords().has("session-setup-fail")).toBe(false)
    expect(getChatMode(fresh)).toBe("agent")
  })

  it("disposes a newly created runtime without leaving a slot when trackRuntime throws", async () => {
    const sessionFile = createSessionFile(root, "session-overflow.jsonl")
    const overflow = createMockRuntime("session-overflow", sessionFile)
    mockCreatePiRuntimeDeps(root, "session-overflow", sessionFile)
    createAgentSessionRuntime.mockResolvedValueOnce(overflow)

    const { createPiRuntime, retainPiRuntime } =
      await import("../server-runtime")
    const { getChatMode } = await import("../plan-mode")
    const { getActiveSessionRecords } =
      await import("../runtime/active-sessions")

    for (let i = 0; i < 50; i++) {
      retainPiRuntime(
        createMockRuntime(
          `busy-${i}`,
          createSessionFile(root, `busy-${i}.jsonl`)
        )
      )
    }

    await expect(
      createPiRuntime(
        { projectRoot: root, workspaceRoot: root },
        { sessionId: "session-overflow", mode: "harness" },
        undefined
      )
    ).rejects.toThrow(/busy/)

    expect(overflow.dispose).toHaveBeenCalledTimes(1)
    expect(getActiveSessionRecords().has("session-overflow")).toBe(false)
    expect(getChatMode(overflow)).toBe("agent")
  })

  it("preserves the new runtime's mode and plan state when createPiRuntime replaces an idle runtime", async () => {
    const oldFile = createSessionFile(root, "session-idle-old.jsonl")
    const newFile = createSessionFile(root, "session-idle-new.jsonl")
    const first = createMockRuntime("session-idle-replace", oldFile)
    const replacement = createMockRuntime("session-idle-replace", newFile)
    mockCreatePiRuntimeDeps(root, "session-idle-replace", newFile, false)
    createAgentSessionRuntime.mockResolvedValueOnce(replacement)

    const { createPiRuntime, retainPiRuntime } =
      await import("../server-runtime")
    const { applyPlanMode, getChatMode, getPlanState } =
      await import("../plan-mode")
    const { getActiveSessionRecords } =
      await import("../runtime/active-sessions")

    const releaseFirst = retainPiRuntime(first)
    applyPlanMode(first, "harness")
    releaseFirst()

    const result = await createPiRuntime(
      { projectRoot: root, workspaceRoot: root },
      {
        sessionId: "session-idle-replace",
        sessionFile: newFile,
        mode: "plan",
      },
      undefined
    )

    expect(result.runtime).toBe(replacement)
    expect(first.dispose).toHaveBeenCalledTimes(1)
    expect(replacement.dispose).not.toHaveBeenCalled()
    expect(getActiveSessionRecords().get("session-idle-replace")?.runtime).toBe(
      replacement
    )
    expect(getChatMode(replacement)).toBe("plan")
    expect(getPlanState(replacement).enabled).toBe(true)
  })

  it("leaves a retained or streaming session's mode and plan state untouched on colliding createPiRuntime", async () => {
    const oldFile = createSessionFile(root, "session-collide-old.jsonl")
    const newFile = createSessionFile(root, "session-collide-new.jsonl")
    const existing = createMockRuntime("session-collide", oldFile)
    const firstCollision = createMockRuntime("session-collide", newFile)
    const secondCollision = createMockRuntime("session-collide", newFile)
    mockCreatePiRuntimeDeps(root, "session-collide", newFile, false)
    createAgentSessionRuntime
      .mockResolvedValueOnce(firstCollision)
      .mockResolvedValueOnce(secondCollision)

    const { createPiRuntime, retainPiRuntime } =
      await import("../server-runtime")
    const { applyPlanMode, finalizePlanTurn, getChatMode, getPlanState } =
      await import("../plan-mode")
    const { getActiveSessionRecords } =
      await import("../runtime/active-sessions")

    const releaseExisting = retainPiRuntime(existing)
    seedPendingPlan(
      existing,
      "assistant-live",
      "Stay intact",
      applyPlanMode,
      finalizePlanTurn
    )

    await expect(
      createPiRuntime(
        { projectRoot: root, workspaceRoot: root },
        {
          sessionId: "session-collide",
          sessionFile: newFile,
          mode: "harness",
        },
        undefined
      )
    ).rejects.toThrow("This session is already in use.")

    expect(firstCollision.dispose).toHaveBeenCalledTimes(1)
    expect(existing.dispose).not.toHaveBeenCalled()
    expect(getActiveSessionRecords().get("session-collide")?.runtime).toBe(
      existing
    )
    expect(getChatMode(existing)).toBe("plan")
    expect(getPlanState(existing).enabled).toBe(true)
    expect(getPlanState(existing).pendingDecision).toBe(true)

    releaseExisting()
    existing.session.isStreaming = true

    await expect(
      createPiRuntime(
        { projectRoot: root, workspaceRoot: root },
        {
          sessionId: "session-collide",
          sessionFile: newFile,
          mode: "harness",
        },
        undefined
      )
    ).rejects.toThrow("This session is already streaming.")

    expect(secondCollision.dispose).toHaveBeenCalledTimes(1)
    expect(existing.dispose).not.toHaveBeenCalled()
    expect(getActiveSessionRecords().get("session-collide")?.runtime).toBe(
      existing
    )
    expect(getChatMode(existing)).toBe("plan")
    expect(getPlanState(existing).enabled).toBe(true)
    expect(getPlanState(existing).pendingDecision).toBe(true)
  })

  it("keeps the incoming user's sandbox alive when evicting their own idle runtime", async () => {
    const { retainPiRuntime } = await import("../server-runtime")
    const oldestSameUser = createMockRuntime(
      "evict-same-0",
      createSessionFile(root, "evict-same-0.jsonl")
    )
    retainPiRuntime(oldestSameUser, "user-u")()
    for (let i = 1; i < 50; i++) {
      retainPiRuntime(
        createMockRuntime(
          `evict-busy-${i}`,
          createSessionFile(root, `evict-busy-${i}.jsonl`)
        ),
        `other-${i}`
      )
    }

    retainPiRuntime(
      createMockRuntime(
        "evict-same-new",
        createSessionFile(root, "evict-same-new.jsonl")
      ),
      "user-u"
    )
    expect(oldestSameUser.dispose).toHaveBeenCalledTimes(1)
    expect(releaseUserSandbox).not.toHaveBeenCalledWith("user-u")
  })

  it("releases another user's sandbox when evicting their idle runtime", async () => {
    const { retainPiRuntime } = await import("../server-runtime")
    const oldestOtherUser = createMockRuntime(
      "evict-other-0",
      createSessionFile(root, "evict-other-0.jsonl")
    )
    retainPiRuntime(oldestOtherUser, "user-v")()
    for (let i = 1; i < 50; i++) {
      retainPiRuntime(
        createMockRuntime(
          `evict-other-busy-${i}`,
          createSessionFile(root, `evict-other-busy-${i}.jsonl`)
        ),
        `other-${i}`
      )
    }

    retainPiRuntime(
      createMockRuntime(
        "evict-other-new",
        createSessionFile(root, "evict-other-new.jsonl")
      ),
      "user-u"
    )
    expect(oldestOtherUser.dispose).toHaveBeenCalledTimes(1)
    expect(releaseUserSandbox).toHaveBeenCalledWith("user-v")
  })

  it("cleans up Daytona registration on failed fresh admission but keeps live session registration", async () => {
    const trackDaytonaToolSession = vi.fn()
    const untrackDaytonaToolSession = vi.fn()
    vi.doMock("@/lib/daytona/resolve-user-sandbox-context", () => ({
      getSandboxWorkspaceFS: vi.fn(),
      resolveUserSandboxContext: vi.fn(() => Promise.resolve()),
    }))
    vi.doMock("@/lib/daytona/tool-context", () => ({
      resolveDaytonaToolUser: vi.fn(() => undefined),
      trackDaytonaToolSession,
      untrackDaytonaToolSession,
    }))
    isDaytonaEnabled.mockReturnValue(true)

    const freshFile = createSessionFile(root, "daytona-fresh.jsonl")
    const freshRuntime = createMockRuntime("daytona-fresh", freshFile)
    mockCreatePiRuntimeDeps(root, "daytona-fresh", freshFile, false)
    createAgentSessionRuntime.mockRejectedValueOnce(
      new Error("model not enabled")
    )

    const { createPiRuntime, retainPiRuntime } =
      await import("../server-runtime")

    await expect(
      createPiRuntime(
        { projectRoot: root, workspaceRoot: root },
        { sessionId: "daytona-fresh", sessionFile: freshFile, userId: "user-1" }
      )
    ).rejects.toThrow("model not enabled")
    expect(trackDaytonaToolSession).toHaveBeenCalledWith(
      "daytona-fresh",
      freshFile,
      "user-1"
    )
    expect(untrackDaytonaToolSession).toHaveBeenCalledWith(
      "daytona-fresh",
      freshFile
    )

    untrackDaytonaToolSession.mockClear()
    const liveFile = createSessionFile(root, "daytona-live.jsonl")
    const liveRuntime = createMockRuntime("daytona-fresh", liveFile)
    retainPiRuntime(liveRuntime, "user-1")
    createAgentSessionRuntime.mockResolvedValueOnce(freshRuntime)

    await expect(
      createPiRuntime(
        { projectRoot: root, workspaceRoot: root },
        { sessionId: "daytona-fresh", sessionFile: freshFile, userId: "user-1" }
      )
    ).rejects.toThrow("This session is already in use.")
    expect(untrackDaytonaToolSession).not.toHaveBeenCalled()
    expect(freshRuntime.dispose).toHaveBeenCalledTimes(1)
  })

  it("restores the surviving runtime mode and plan state when idle replacement applyPlanMode fails", async () => {
    const oldFile = createSessionFile(root, "session-restore-old.jsonl")
    const newFile = createSessionFile(root, "session-restore-new.jsonl")
    const existing = createMockRuntime("session-restore", oldFile)
    const failingApply = createMockRuntime("session-restore", newFile)
    failingApply.session.setActiveToolsByName.mockImplementation(() => {
      throw new Error("replacement applyPlanMode failed")
    })

    mockCreatePiRuntimeDeps(root, "session-restore", newFile, false)
    createAgentSessionRuntime.mockResolvedValueOnce(failingApply)

    const { createPiRuntime, retainPiRuntime } =
      await import("../server-runtime")
    const { applyPlanMode, finalizePlanTurn, getChatMode, getPlanState } =
      await import("../plan-mode")
    const { getActiveSessionRecords } =
      await import("../runtime/active-sessions")

    const releaseExisting = retainPiRuntime(existing)
    seedPendingPlan(
      existing,
      "assistant-keep",
      "Keep me intact",
      applyPlanMode,
      finalizePlanTurn
    )
    releaseExisting()

    await expect(
      createPiRuntime(
        { projectRoot: root, workspaceRoot: root },
        {
          sessionId: "session-restore",
          sessionFile: newFile,
          mode: "harness",
        }
      )
    ).rejects.toThrow("replacement applyPlanMode failed")

    expect(failingApply.dispose).toHaveBeenCalledTimes(1)
    expect(existing.dispose).not.toHaveBeenCalled()
    expect(getActiveSessionRecords().get("session-restore")?.runtime).toBe(
      existing
    )
    expect(getChatMode(existing)).toBe("plan")
    expect(getPlanState(existing)).toMatchObject({
      enabled: true,
      pendingDecision: true,
      todos: [{ step: 1, text: "Keep me intact", completed: false }],
    })

    // Reusing the surviving runtime without an explicit mode must preserve its restored mode and todos.
    // Starting a new turn in plan mode clears pendingDecision via applyPlanModeSelection.
    const reused = await createPiRuntime(
      { projectRoot: root, workspaceRoot: root },
      { sessionId: "session-restore" }
    )
    expect(reused.runtime).toBe(existing)
    expect(getChatMode(existing)).toBe("plan")
    expect(getPlanState(existing)).toMatchObject({
      enabled: true,
      pendingDecision: false,
      todos: [{ step: 1, text: "Keep me intact", completed: false }],
    })
  })

  it("restores both mode and plan state when idle replacement applyWorkspaceToolRestriction fails", async () => {
    const oldFile = createSessionFile(root, "session-restrict-old.jsonl")
    const newFile = createSessionFile(root, "session-restrict-new.jsonl")
    const existing = createMockRuntime("session-restrict", oldFile)
    const failingRestrict = createMockRuntime("session-restrict", newFile)
    failingRestrict.session.getActiveToolNames = vi.fn(() => ["read"])
    failingRestrict.session.setActiveToolsByName
      .mockImplementationOnce(() => undefined)
      .mockImplementationOnce(() => {
        throw new Error("replacement applyWorkspaceToolRestriction failed")
      })

    vi.doMock("@/lib/deployment/environment", () => ({
      isHostedDeployment: () => true,
    }))
    mockCreatePiRuntimeDeps(root, "session-restrict", newFile, false)
    createAgentSessionRuntime.mockResolvedValueOnce(failingRestrict)

    const { createPiRuntime, retainPiRuntime } =
      await import("../server-runtime")
    const { applyPlanMode, finalizePlanTurn, getChatMode, getPlanState } =
      await import("../plan-mode")
    const { getActiveSessionRecords } =
      await import("../runtime/active-sessions")

    const releaseExisting = retainPiRuntime(existing)
    seedPendingPlan(
      existing,
      "assistant-keep",
      "Keep me intact",
      applyPlanMode,
      finalizePlanTurn
    )
    releaseExisting()

    await expect(
      createPiRuntime(
        { projectRoot: root, workspaceRoot: root },
        {
          sessionId: "session-restrict",
          sessionFile: newFile,
          mode: "agent",
        }
      )
    ).rejects.toThrow("replacement applyWorkspaceToolRestriction failed")

    expect(failingRestrict.dispose).toHaveBeenCalledTimes(1)
    expect(existing.dispose).not.toHaveBeenCalled()
    expect(getActiveSessionRecords().get("session-restrict")?.runtime).toBe(
      existing
    )
    expect(getChatMode(existing)).toBe("plan")
    expect(getPlanState(existing)).toMatchObject({
      enabled: true,
      pendingDecision: true,
      todos: [{ step: 1, text: "Keep me intact", completed: false }],
    })
  })
})

function mockCreatePiRuntimeDeps(
  root: string,
  sessionId: string,
  sessionFile: string,
  usableSessionFile = true
) {
  vi.doMock("../server-shared", () => ({
    collectDiagnostics: vi.fn(() => []),
    createSessionServices: vi.fn(() => Promise.resolve({})),
    getSessionDir: vi.fn(() => join(root, ".fleet", "sessions")),
    safeRealpath: vi.fn((path: string) => path),
  }))
  vi.doMock("../server-sessions", () => ({
    createSessionManager: vi.fn(() =>
      Promise.resolve({
        sessionManager: {
          getSessionFile: () => sessionFile,
          getSessionId: () => sessionId,
        },
        sessionReset: false,
      })
    ),
    isUsableSessionFile: vi.fn(() => usableSessionFile),
  }))
  vi.doMock("../runtime/model-catalog", () => ({
    applyModelSelection: vi.fn(),
    assertEnabledChatModel: vi.fn(),
    resolveModelSelection: vi.fn(() => ({})),
    resolveServerDefaultChatModel: vi.fn(),
  }))
  vi.doMock("../runtime/openai-chat-completions-compat", () => ({
    reconcileRuntimeOccModel: vi.fn(),
  }))
  vi.doMock("../runtime/session-factory", () => ({
    applyRuntimeAuth: vi.fn(),
  }))
  vi.doMock("../runtime/user-provider-secrets", () => ({
    resolveDaytonaRuntimeApiKey: vi.fn(() => Promise.resolve(undefined)),
  }))
}

function createSessionFile(root: string, name: string) {
  const sessionsDir = join(root, ".fleet", "sessions")
  mkdirSync(sessionsDir, { recursive: true })
  const file = join(sessionsDir, name)
  writeFileSync(file, "")
  return file
}

function createMockRuntime(sessionId: string, sessionFile: string) {
  const entries: Array<Record<string, unknown>> = []

  return {
    dispose: vi.fn(() => Promise.resolve()),
    session: {
      abort: vi.fn(() => Promise.resolve()),
      abortBash: vi.fn(),
      abortCompaction: vi.fn(),
      abortRetry: vi.fn(),
      getFollowUpMessages: vi.fn(() => []),
      getSteeringMessages: vi.fn(() => []),
      isStreaming: false,
      prompt: vi.fn(() => Promise.resolve()),
      sessionFile,
      sessionId,
      setActiveToolsByName: vi.fn(),
      sessionManager: {
        appendCustomEntry(customType: string, data: unknown) {
          entries.push({
            type: "custom",
            customType,
            data,
          })
        },
        getBranch() {
          return entries
        },
        getEntries() {
          return entries
        },
      },
    },
  } as any
}

function addAssistantMessage(
  runtime: ReturnType<typeof createMockRuntime>,
  messageId: string,
  text: string
) {
  runtime.session.sessionManager.getBranch().push({
    type: "message",
    id: messageId,
    message: {
      role: "assistant",
      timestamp: Date.now(),
      content: [{ type: "text", text }],
    },
  })
}

function seedPendingPlan(
  runtime: ReturnType<typeof createMockRuntime>,
  assistantId: string,
  stepText: string,
  applyPlanMode: typeof import("../plan-mode").applyPlanMode,
  finalizePlanTurn: typeof import("../plan-mode").finalizePlanTurn
) {
  const assistantText = `Plan:\n1. ${stepText}`
  addAssistantMessage(runtime, assistantId, assistantText)
  applyPlanMode(runtime, "plan")
  finalizePlanTurn({
    runtime,
    assistantId,
    assistantText,
    mode: "plan",
  })
}
