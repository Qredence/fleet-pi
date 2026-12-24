// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

import { ChatRequestError } from "../chat-fetch"
import { DAYTONA_SANDBOX_NOT_READY_MESSAGE } from "../chat-stream-state"
import { usePiChatMessaging } from "../use-pi-chat-messaging"

import type { ChatClient } from "../chat-client"
import type { QueueState } from "../chat-fetch"
import type { ChatSessionMetadata } from "@workspace/pi-protocol/chat-protocol"
import type { ChatMessage } from "@workspace/pi-protocol/chat-types"
import type { MutableRefObject } from "react"

function deferredSignal() {
  let rejectSignal: ((error: Error) => void) | undefined
  const promise = new Promise<void>((_resolve, reject) => {
    rejectSignal = reject
  })
  return {
    promise,
    rejectSignal(error: Error) {
      rejectSignal?.(error)
    },
  }
}

function renderMessaging(
  streamMessage: ChatClient["streamMessage"],
  attachSession?: ChatClient["attachSession"]
) {
  const abortRef: MutableRefObject<AbortController | null> = { current: null }
  const followUpAbortRef: MutableRefObject<AbortController | null> = {
    current: null,
  }
  const messagesRef: MutableRefObject<Array<ChatMessage>> = { current: [] }
  const sessionMetadataRef: MutableRefObject<ChatSessionMetadata> = {
    current: { sessionId: "session-1" },
  }
  const queueRef: MutableRefObject<QueueState> = {
    current: { followUp: [], steering: [] },
  }
  const client = { streamMessage, attachSession } as ChatClient
  const setActivityLabelSynced = vi.fn()

  const hook = renderHook(() =>
    usePiChatMessaging({
      abortRef,
      activityLabelRef: { current: undefined },
      client,
      followUpAbortRef,
      messagesRef,
      mode: "agent",
      model: { id: "model", provider: "google" },
      planLabelRef: { current: undefined },
      usageRef: { current: undefined },
      queueRef,
      recoverFromForbiddenSession: () => Promise.resolve(),
      refreshSessions: () => Promise.resolve(),
      sessionMetadataRef,
      setActivityLabelSynced,
      setError: vi.fn(),
      setMessagesSynced: vi.fn(),
      setPlanLabelSynced: vi.fn(),
      setUsageSynced: vi.fn(),
      setQueueSynced: vi.fn(),
      setSessionMetadataSynced: vi.fn(),
      setStatus: vi.fn(),
      status: "streaming",
    })
  )

  return { ...hook, abortRef, followUpAbortRef, setActivityLabelSynced }
}

it("keeps a completed hosted snapshot if the transport errors before EOF", async () => {
  const attachSession = vi.fn<ChatClient["attachSession"]>(
    async (_id, onEvent) => {
      onEvent({
        type: "snapshot",
        sessionId: "durable:2",
        replace: true,
        isRunning: false,
        messages: [],
        steering: [],
        followUp: [],
      })
      throw new Error("Transport closed after the completed snapshot")
    }
  )
  const { result } = renderMessaging(vi.fn(), attachSession)

  await act(() =>
    result.current.observeHostedSession(
      "durable:2",
      new AbortController().signal
    )
  )

  expect(attachSession).toHaveBeenCalledTimes(1)
})

it("does not submit again after Stop aborts the hosted reconnect delay", async () => {
  vi.useFakeTimers()
  try {
    const streamMessage = vi.fn<ChatClient["streamMessage"]>(async () => {
      throw new ChatRequestError(503, "unavailable")
    })
    const controller = new AbortController()
    const { result } = renderMessaging(streamMessage)
    let pending!: Promise<void>
    act(() => {
      pending = result.current.observeHostedSession(
        "durable:2",
        controller.signal,
        {
          message: "hello",
          operationId: "op-1",
          sessionId: "durable:2",
        }
      )
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(streamMessage).toHaveBeenCalledTimes(1)

    act(() => {
      controller.abort()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
      await pending
    })

    expect(streamMessage).toHaveBeenCalledTimes(1)
  } finally {
    vi.useRealTimers()
  }
})

it("retries a sandbox that is not ready for up to 90 seconds", async () => {
  vi.useFakeTimers()
  try {
    const streamMessage = vi.fn<ChatClient["streamMessage"]>(async () => {
      throw new ChatRequestError(
        503,
        JSON.stringify({ message: "daytona_sandbox_not_ready" })
      )
    })
    const { result, setActivityLabelSynced } = renderMessaging(streamMessage)
    let pending!: Promise<void>
    act(() => {
      pending = result.current.observeHostedSession(
        "durable:2",
        new AbortController().signal,
        {
          message: "hello",
          operationId: "op-1",
          sessionId: "durable:2",
        }
      )
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(streamMessage).toHaveBeenCalledTimes(1)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000)
    })
    expect(streamMessage.mock.calls.length).toBeGreaterThan(1)
    expect(setActivityLabelSynced).toHaveBeenCalledWith(
      DAYTONA_SANDBOX_NOT_READY_MESSAGE
    )

    const rejected = expect(pending).rejects.toBeInstanceOf(ChatRequestError)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(90_000)
    })
    await rejected
  } finally {
    vi.useRealTimers()
  }
})

it("does not spend the sandbox retry window on a healthy stream", async () => {
  vi.useFakeTimers()
  try {
    const streamMessage = vi.fn<ChatClient["streamMessage"]>(
      async (_request, onEvent) => {
        onEvent({
          type: "snapshot",
          sessionId: "durable:2",
          replace: true,
          isRunning: true,
          messages: [],
          steering: [],
          followUp: [],
        })
        await new Promise((resolve) => {
          setTimeout(resolve, 90_000)
        })
      }
    )
    let attaches = 0
    const attachSession = vi.fn<ChatClient["attachSession"]>(
      async (_sessionId, onEvent) => {
        attaches += 1
        if (attaches === 1) {
          throw new ChatRequestError(
            503,
            JSON.stringify({ message: "daytona_sandbox_not_ready" })
          )
        }
        onEvent({
          type: "snapshot",
          sessionId: "durable:2",
          replace: true,
          isRunning: false,
          messages: [],
          steering: [],
          followUp: [],
        })
      }
    )
    const { result } = renderMessaging(streamMessage, attachSession)
    let pending!: Promise<void>
    act(() => {
      pending = result.current.observeHostedSession(
        "durable:2",
        new AbortController().signal,
        {
          message: "hello",
          operationId: "op-1",
          sessionId: "durable:2",
        }
      )
    })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(90_000)
    })
    expect(streamMessage).toHaveBeenCalledTimes(1)
    expect(attachSession).not.toHaveBeenCalled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_250)
    })
    await act(async () => {
      await pending
    })
    expect(attachSession).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
  }
})

it("does not retry a hosted client error", async () => {
  const streamMessage = vi.fn<ChatClient["streamMessage"]>(async () => {
    throw new ChatRequestError(400, "bad request")
  })
  const { result } = renderMessaging(streamMessage)

  await expect(
    result.current.observeHostedSession(
      "durable:2",
      new AbortController().signal,
      {
        message: "hello",
        operationId: "op-1",
        sessionId: "durable:2",
      }
    )
  ).rejects.toBeInstanceOf(ChatRequestError)
  expect(streamMessage).toHaveBeenCalledTimes(1)
})

describe("queueFollowUp", () => {
  it("passes an abort signal and stays quiet when that signal aborts", async () => {
    let signal: AbortSignal | undefined
    const { promise, rejectSignal } = deferredSignal()
    const { result, followUpAbortRef, abortRef } = renderMessaging(
      (_request, _onEvent, nextSignal) => {
        signal = nextSignal
        nextSignal?.addEventListener("abort", () => {
          rejectSignal(
            new DOMException("The operation was aborted.", "AbortError")
          )
        })
        return promise
      }
    )

    let pending!: Promise<void>
    act(() => {
      pending = result.current.queueFollowUp("next step", "agent", "followUp")
    })

    expect(signal?.aborted).toBe(false)
    expect(abortRef.current).toBeNull()

    act(() => {
      followUpAbortRef.current?.abort()
    })

    await act(async () => {
      await pending
    })
    expect(signal?.aborted).toBe(true)
  })

  it("aborts the previous follow-up when another one starts", () => {
    const signals: Array<AbortSignal> = []
    const { result, abortRef, followUpAbortRef } = renderMessaging(
      (_request, _onEvent, nextSignal) => {
        if (!nextSignal) throw new Error("missing signal")
        signals.push(nextSignal)
        return new Promise<void>((_resolve, reject) => {
          nextSignal.addEventListener("abort", () => {
            reject(new DOMException("The operation was aborted.", "AbortError"))
          })
        })
      }
    )

    act(() => {
      void result.current.queueFollowUp("first", "agent", "followUp")
    })
    act(() => {
      void result.current.queueFollowUp("second", "agent", "steer")
    })

    expect(signals).toHaveLength(2)
    expect(signals[0]?.aborted).toBe(true)
    expect(signals[1]?.aborted).toBe(false)
    expect(abortRef.current).toBeNull()

    act(() => {
      followUpAbortRef.current?.abort()
    })
  })

  it("rejects when the follow-up request fails", async () => {
    const { result } = renderMessaging(() =>
      Promise.reject(new Error("queue failed"))
    )

    await expect(
      result.current.queueFollowUp("next step", "agent", "followUp")
    ).rejects.toThrow("queue failed")
  })
})

describe("rAF stream coalescing and minimal slice updates", () => {
  function renderTrackedMessaging() {
    const abortRef: MutableRefObject<AbortController | null> = { current: null }
    const followUpAbortRef: MutableRefObject<AbortController | null> = {
      current: null,
    }
    const activityLabelRef: MutableRefObject<string | undefined> = {
      current: undefined,
    }
    const messagesRef: MutableRefObject<Array<ChatMessage>> = { current: [] }
    const planLabelRef: MutableRefObject<string | undefined> = {
      current: undefined,
    }
    const usageRef: MutableRefObject<
      { input: number; output: number; totalTokens: number } | undefined
    > = { current: undefined }
    const queueRef: MutableRefObject<QueueState> = {
      current: { followUp: [], steering: [] },
    }
    const sessionMetadataRef: MutableRefObject<ChatSessionMetadata> = {
      current: { sessionId: "session-1" },
    }

    const setActivityLabelSynced = vi.fn((next: string | undefined) => {
      activityLabelRef.current = next
    })
    const setMessagesSynced = vi.fn(
      (
        next:
          | Array<ChatMessage>
          | ((current: Array<ChatMessage>) => Array<ChatMessage>)
      ) => {
        messagesRef.current =
          typeof next === "function" ? next(messagesRef.current) : next
      }
    )
    const setPlanLabelSynced = vi.fn((next: string | undefined) => {
      planLabelRef.current = next
    })
    const setUsageSynced = vi.fn(
      (
        next: { input: number; output: number; totalTokens: number } | undefined
      ) => {
        usageRef.current = next
      }
    )
    const setQueueSynced = vi.fn((next: QueueState) => {
      queueRef.current = next
    })
    const setSessionMetadataSynced = vi.fn((next: ChatSessionMetadata) => {
      sessionMetadataRef.current = next
    })
    const setStatus = vi.fn()
    const setError = vi.fn()

    const hook = renderHook(() =>
      usePiChatMessaging({
        abortRef,
        activityLabelRef,
        client: { streamMessage: vi.fn() } as unknown as ChatClient,
        followUpAbortRef,
        messagesRef,
        mode: "agent",
        model: { id: "model", provider: "google" },
        planLabelRef,
        usageRef,
        queueRef,
        recoverFromForbiddenSession: () => Promise.resolve(),
        refreshSessions: () => Promise.resolve(),
        sessionMetadataRef,
        setActivityLabelSynced,
        setError,
        setMessagesSynced,
        setPlanLabelSynced,
        setUsageSynced,
        setQueueSynced,
        setSessionMetadataSynced,
        setStatus,
        status: "streaming",
      })
    )

    return {
      ...hook,
      messagesRef,
      setActivityLabelSynced,
      setMessagesSynced,
      setPlanLabelSynced,
      setQueueSynced,
      setSessionMetadataSynced,
      setUsageSynced,
    }
  }

  it("coalesces delta and thinking events into a single animation frame commit", () => {
    const callbacks = new Map<number, FrameRequestCallback>()
    let nextId = 1
    const rafMock = vi.fn((cb: FrameRequestCallback) => {
      const id = nextId++
      callbacks.set(id, cb)
      return id
    })
    const cafMock = vi.fn((id: number) => {
      callbacks.delete(id)
    })
    vi.stubGlobal("requestAnimationFrame", rafMock)
    vi.stubGlobal("cancelAnimationFrame", cafMock)

    try {
      const tracked = renderTrackedMessaging()
      const assistantId = { current: null as string | null }

      act(() => {
        tracked.result.current.handleStreamEvent(
          { type: "start", id: "a1", runId: "a1", sessionId: "session-1" },
          assistantId
        )
      })
      tracked.setMessagesSynced.mockClear()
      tracked.setSessionMetadataSynced.mockClear()
      tracked.setQueueSynced.mockClear()
      tracked.setActivityLabelSynced.mockClear()
      tracked.setPlanLabelSynced.mockClear()
      tracked.setUsageSynced.mockClear()

      act(() => {
        tracked.result.current.handleStreamEvent(
          { type: "thinking", text: "step 1" },
          assistantId
        )
        tracked.result.current.handleStreamEvent(
          { type: "thinking", text: "step 1 + 2" },
          assistantId
        )
        tracked.result.current.handleStreamEvent(
          { type: "delta", text: "Hello " },
          assistantId
        )
        tracked.result.current.handleStreamEvent(
          { type: "delta", text: "world" },
          assistantId
        )
        tracked.result.current.handleStreamEvent(
          { type: "delta", text: "!" },
          assistantId
        )
      })

      expect(rafMock).toHaveBeenCalledTimes(1)
      expect(tracked.setMessagesSynced).not.toHaveBeenCalled()

      act(() => {
        for (const cb of callbacks.values()) cb(16)
      })

      expect(tracked.setMessagesSynced).toHaveBeenCalledTimes(1)
      expect(tracked.setSessionMetadataSynced).not.toHaveBeenCalled()
      expect(tracked.setQueueSynced).not.toHaveBeenCalled()
      expect(tracked.setActivityLabelSynced).not.toHaveBeenCalled()
      expect(tracked.setPlanLabelSynced).not.toHaveBeenCalled()
      expect(tracked.setUsageSynced).not.toHaveBeenCalled()

      expect(tracked.messagesRef.current[0]?.parts).toEqual([
        {
          type: "tool-Thinking",
          toolCallId: "a1-thinking-0",
          state: "input-streaming",
          input: { thought: "step 1 + 2" },
          output: "step 1 + 2",
        },
        { type: "text", text: "Hello world!" },
      ])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("flushes buffered tokens immediately when a structural event arrives and skips unchanged slice setters", () => {
    const callbacks = new Map<number, FrameRequestCallback>()
    let nextId = 1
    const rafMock = vi.fn((cb: FrameRequestCallback) => {
      const id = nextId++
      callbacks.set(id, cb)
      return id
    })
    const cafMock = vi.fn((id: number) => {
      callbacks.delete(id)
    })
    vi.stubGlobal("requestAnimationFrame", rafMock)
    vi.stubGlobal("cancelAnimationFrame", cafMock)

    try {
      const tracked = renderTrackedMessaging()
      const assistantId = { current: null as string | null }

      act(() => {
        tracked.result.current.handleStreamEvent(
          { type: "start", id: "a1", runId: "a1", sessionId: "session-1" },
          assistantId
        )
      })
      tracked.setMessagesSynced.mockClear()
      tracked.setPlanLabelSynced.mockClear()
      tracked.setQueueSynced.mockClear()
      tracked.setActivityLabelSynced.mockClear()
      tracked.setSessionMetadataSynced.mockClear()
      tracked.setUsageSynced.mockClear()

      act(() => {
        tracked.result.current.handleStreamEvent(
          { type: "delta", text: "Before tool " },
          assistantId
        )
        tracked.result.current.handleStreamEvent(
          {
            type: "tool",
            part: {
              type: "tool-Read",
              toolCallId: "t1",
              state: "input-available",
              input: { path: "README.md" },
            },
          },
          assistantId
        )
      })

      expect(cafMock).toHaveBeenCalledTimes(1)
      expect(tracked.setMessagesSynced).toHaveBeenCalledTimes(1)
      expect(tracked.setQueueSynced).not.toHaveBeenCalled()
      expect(tracked.setPlanLabelSynced).not.toHaveBeenCalled()
      expect(tracked.messagesRef.current[0]?.parts).toEqual([
        {
          type: "tool-Read",
          toolCallId: "t1",
          state: "input-available",
          input: { path: "README.md" },
        },
        { type: "text", text: "Before tool " },
      ])

      tracked.setMessagesSynced.mockClear()
      act(() => {
        tracked.result.current.handleStreamEvent(
          {
            type: "queue",
            steering: ["steer-1"],
            followUp: [],
          },
          assistantId
        )
      })

      expect(tracked.setQueueSynced).toHaveBeenCalledTimes(1)
      expect(tracked.setMessagesSynced).not.toHaveBeenCalled()
      expect(tracked.setPlanLabelSynced).not.toHaveBeenCalled()
      expect(tracked.setActivityLabelSynced).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("flushes buffered delta before throwing on an error event", () => {
    const rafMock = vi.fn(() => 1)
    const cafMock = vi.fn()
    vi.stubGlobal("requestAnimationFrame", rafMock)
    vi.stubGlobal("cancelAnimationFrame", cafMock)

    try {
      const tracked = renderTrackedMessaging()
      const assistantId = { current: null as string | null }

      act(() => {
        tracked.result.current.handleStreamEvent(
          { type: "start", id: "a1", runId: "a1", sessionId: "session-1" },
          assistantId
        )
        tracked.result.current.handleStreamEvent(
          { type: "delta", text: "Partial output" },
          assistantId
        )
      })

      expect(() =>
        tracked.result.current.handleStreamEvent(
          { type: "error", message: "Stream failed" },
          assistantId
        )
      ).toThrow("Stream failed")

      expect(cafMock).toHaveBeenCalledWith(1)
      expect(tracked.messagesRef.current[0]?.parts).toEqual([
        { type: "text", text: "Partial output" },
      ])
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
