import { useCallback, useEffect, useRef } from "react"
import { toast } from "sonner"

import {
  captureChatSessionStarted,
  captureConversationSaved,
} from "@/lib/analytics/posthog"

import { ChatRequestError } from "./chat-fetch"
import { createTextMessage } from "./chat-message-helpers"
import {
  DAYTONA_SANDBOX_NOT_READY_MESSAGE,
  applyChatStreamEvent,
} from "./chat-stream-state"
import { hostedWhenBusy } from "./hosted-busy-delivery"
import { failChatRequest } from "./use-pi-chat-forbidden-session"

import type { ChatClient } from "./chat-client"
import type { QueueState } from "./chat-fetch"
import type {
  ChatStreamSnapshot,
  ChatStreamTransition,
} from "./chat-stream-state"
import type { SendMessageInput } from "./use-pi-chat"
import type { ChatStateSetters } from "./use-pi-chat-forbidden-session"
import type {
  ChatMode,
  ChatModelSelection,
  ChatRequest,
  ChatSessionMetadata,
  ChatStreamEvent,
  ChatUsageSnapshot,
} from "@workspace/pi-protocol/chat-protocol"
import type { ChatMessage, ChatStatus } from "@workspace/pi-protocol/chat-types"
import type { MutableRefObject } from "react"

type PendingStreamBuffer = {
  assistantIdRef: { current: string | null } | null
  delta: string
  thinking: string | null
}

function getAnimationFrameApis() {
  const host = globalThis as {
    requestAnimationFrame?: typeof requestAnimationFrame
    cancelAnimationFrame?: typeof cancelAnimationFrame
  }
  return {
    requestFrame: host.requestAnimationFrame,
    cancelFrame: host.cancelAnimationFrame,
  }
}

type PiChatMessagingRefs = {
  abortRef: MutableRefObject<AbortController | null>
  followUpAbortRef: MutableRefObject<AbortController | null>
  activityLabelRef: MutableRefObject<string | undefined>
  messagesRef: MutableRefObject<Array<ChatMessage>>
  planLabelRef: MutableRefObject<string | undefined>
  usageRef: MutableRefObject<ChatUsageSnapshot | undefined>
  queueRef: MutableRefObject<QueueState>
  sessionMetadataRef: MutableRefObject<ChatSessionMetadata>
}

export type UsePiChatMessagingOptions = PiChatMessagingRefs &
  ChatStateSetters & {
    client: ChatClient
    hostedAgentOnly?: boolean
    mode: ChatMode
    model: ChatModelSelection | undefined
    permissionMode?: ChatRequest["permissionMode"]
    recoverFromForbiddenSession: () => Promise<void>
    refreshSessions: () => Promise<void>
    setUsageSynced: (usage: ChatUsageSnapshot | undefined) => void
    status: ChatStatus
    steeringMode?: string
  }

type StreamDispatcherOptions = Pick<
  UsePiChatMessagingOptions,
  | "activityLabelRef"
  | "messagesRef"
  | "planLabelRef"
  | "usageRef"
  | "queueRef"
  | "refreshSessions"
  | "sessionMetadataRef"
  | "setActivityLabelSynced"
  | "setError"
  | "setMessagesSynced"
  | "setPlanLabelSynced"
  | "setUsageSynced"
  | "setQueueSynced"
  | "setSessionMetadataSynced"
  | "setStatus"
>

function useCoalescedStreamDispatcher({
  activityLabelRef,
  messagesRef,
  planLabelRef,
  usageRef,
  queueRef,
  refreshSessions,
  sessionMetadataRef,
  setActivityLabelSynced,
  setError,
  setMessagesSynced,
  setPlanLabelSynced,
  setUsageSynced,
  setQueueSynced,
  setSessionMetadataSynced,
  setStatus,
}: StreamDispatcherOptions) {
  const rafIdRef = useRef<number | null>(null)
  const pendingBufferRef = useRef<PendingStreamBuffer>({
    assistantIdRef: null,
    delta: "",
    thinking: null,
  })

  const readSnapshot = useCallback(
    (): ChatStreamSnapshot => ({
      activityLabel: activityLabelRef.current,
      messages: messagesRef.current,
      planLabel: planLabelRef.current,
      usage: usageRef.current,
      queue: queueRef.current,
      sessionMetadata: sessionMetadataRef.current,
    }),
    [
      activityLabelRef,
      messagesRef,
      planLabelRef,
      queueRef,
      sessionMetadataRef,
      usageRef,
    ]
  )

  const commitSnapshotChanges = useCallback(
    (prevSnapshot: ChatStreamSnapshot, nextSnapshot: ChatStreamSnapshot) => {
      if (nextSnapshot.messages !== prevSnapshot.messages) {
        setMessagesSynced(nextSnapshot.messages)
      }
      if (nextSnapshot.sessionMetadata !== prevSnapshot.sessionMetadata) {
        setSessionMetadataSynced(nextSnapshot.sessionMetadata)
      }
      if (nextSnapshot.queue !== prevSnapshot.queue) {
        setQueueSynced(nextSnapshot.queue)
      }
      if (nextSnapshot.activityLabel !== prevSnapshot.activityLabel) {
        setActivityLabelSynced(nextSnapshot.activityLabel)
      }
      if (nextSnapshot.planLabel !== prevSnapshot.planLabel) {
        setPlanLabelSynced(nextSnapshot.planLabel)
      }
      if (nextSnapshot.usage !== prevSnapshot.usage) {
        setUsageSynced(nextSnapshot.usage)
      }
    },
    [
      setActivityLabelSynced,
      setMessagesSynced,
      setPlanLabelSynced,
      setQueueSynced,
      setSessionMetadataSynced,
      setUsageSynced,
    ]
  )

  const cancelPendingFrame = useCallback(() => {
    if (rafIdRef.current !== null) {
      const { cancelFrame } = getAnimationFrameApis()
      cancelFrame?.(rafIdRef.current)
      rafIdRef.current = null
    }
  }, [])

  const clearPendingStreamEvents = useCallback(() => {
    cancelPendingFrame()
    pendingBufferRef.current.assistantIdRef = null
    pendingBufferRef.current.delta = ""
    pendingBufferRef.current.thinking = null
  }, [cancelPendingFrame])

  const drainPendingIntoTransition = useCallback(
    (transition: ChatStreamTransition): ChatStreamTransition => {
      const pending = pendingBufferRef.current
      const pendingThinking = pending.thinking
      const pendingDelta = pending.delta
      pending.assistantIdRef = null
      pending.delta = ""
      pending.thinking = null

      let next = transition
      if (pendingThinking !== null) {
        next = applyChatStreamEvent(next, {
          type: "thinking",
          text: pendingThinking,
        })
      }
      if (pendingDelta.length > 0) {
        next = applyChatStreamEvent(next, {
          type: "delta",
          text: pendingDelta,
        })
      }
      return next
    },
    []
  )

  const flushPendingStreamEvents = useCallback(() => {
    cancelPendingFrame()
    const pending = pendingBufferRef.current
    const targetRef = pending.assistantIdRef
    if (
      !targetRef ||
      (pending.delta.length === 0 && pending.thinking === null)
    ) {
      pending.assistantIdRef = null
      pending.delta = ""
      pending.thinking = null
      return
    }

    const prevSnapshot = readSnapshot()
    const next = drainPendingIntoTransition({
      assistantId: targetRef.current,
      snapshot: prevSnapshot,
    })
    targetRef.current = next.assistantId
    commitSnapshotChanges(prevSnapshot, next.snapshot)
  }, [
    cancelPendingFrame,
    commitSnapshotChanges,
    drainPendingIntoTransition,
    readSnapshot,
  ])

  useEffect(() => clearPendingStreamEvents, [clearPendingStreamEvents])

  const handleStreamEvent = useCallback(
    (event: ChatStreamEvent, assistantIdRef: { current: string | null }) => {
      if (event.type === "delta" || event.type === "thinking") {
        if (!assistantIdRef.current) return
        const pending = pendingBufferRef.current
        if (
          pending.assistantIdRef &&
          pending.assistantIdRef !== assistantIdRef
        ) {
          flushPendingStreamEvents()
        }
        pending.assistantIdRef = assistantIdRef
        if (event.type === "delta") {
          pending.delta += event.text
        } else {
          pending.thinking = event.text
        }

        const { requestFrame } = getAnimationFrameApis()
        if (requestFrame) {
          if (rafIdRef.current === null) {
            rafIdRef.current = requestFrame(() => {
              rafIdRef.current = null
              flushPendingStreamEvents()
            })
          }
        } else {
          flushPendingStreamEvents()
        }
        return
      }

      if (event.type === "error") {
        flushPendingStreamEvents()
        throw new Error(event.message)
      }

      cancelPendingFrame()
      const pending = pendingBufferRef.current
      if (pending.assistantIdRef && pending.assistantIdRef !== assistantIdRef) {
        flushPendingStreamEvents()
      }

      const prevSnapshot = readSnapshot()
      let transition: ChatStreamTransition = {
        assistantId: assistantIdRef.current,
        snapshot: prevSnapshot,
      }
      if (pending.assistantIdRef === assistantIdRef) {
        transition = drainPendingIntoTransition(transition)
      }

      const next = applyChatStreamEvent(transition, event)
      assistantIdRef.current = next.assistantId
      commitSnapshotChanges(prevSnapshot, next.snapshot)

      if (event.type === "start") {
        setStatus("streaming")
      }

      if (event.type === "done") {
        setStatus("ready")
        void refreshSessions().catch(() => undefined)
      }
      if (event.type === "snapshot") {
        setError(event.failure ? new Error(event.failure) : null)
        setStatus(
          event.isRunning ? "streaming" : event.failure ? "error" : "ready"
        )
        if (!event.isRunning) void refreshSessions().catch(() => undefined)
      }
    },
    [
      cancelPendingFrame,
      commitSnapshotChanges,
      drainPendingIntoTransition,
      flushPendingStreamEvents,
      readSnapshot,
      refreshSessions,
      setError,
      setStatus,
    ]
  )

  return {
    clearPendingStreamEvents,
    flushPendingStreamEvents,
    handleStreamEvent,
  }
}

export function usePiChatMessaging({
  abortRef,
  followUpAbortRef,
  activityLabelRef,
  client,
  hostedAgentOnly = false,
  messagesRef,
  mode,
  model,
  permissionMode,
  planLabelRef,
  usageRef,
  queueRef,
  recoverFromForbiddenSession,
  refreshSessions,
  sessionMetadataRef,
  setActivityLabelSynced,
  setError,
  setMessagesSynced,
  setPlanLabelSynced,
  setUsageSynced,
  setQueueSynced,
  setSessionMetadataSynced,
  setStatus,
  status,
  steeringMode,
}: UsePiChatMessagingOptions) {
  const {
    clearPendingStreamEvents,
    flushPendingStreamEvents,
    handleStreamEvent,
  } = useCoalescedStreamDispatcher({
    activityLabelRef,
    messagesRef,
    planLabelRef,
    usageRef,
    queueRef,
    refreshSessions,
    sessionMetadataRef,
    setActivityLabelSynced,
    setError,
    setMessagesSynced,
    setPlanLabelSynced,
    setUsageSynced,
    setQueueSynced,
    setSessionMetadataSynced,
    setStatus,
  })

  const observeHostedSession = useCallback(
    async (sessionId: string, signal: AbortSignal, request?: ChatRequest) => {
      const assistantId = { current: null as string | null }
      const progress = { acknowledged: false, settled: false }
      const cancelled = () => signal.aborted
      const onEvent = (event: ChatStreamEvent) => {
        if (cancelled()) return
        handleStreamEvent(event, assistantId)
        if (event.type === "snapshot") {
          progress.acknowledged = true
          progress.settled = !event.isRunning
        }
      }

      let sandboxRetryDeadline: number | undefined
      let reconnectAttempt = 0
      while (!cancelled()) {
        try {
          if (request && !progress.acknowledged) {
            // A lost response can race admission. Retry with the same operation ID.
            await client.streamMessage(request, onEvent, signal)
          } else {
            await client.attachSession(sessionId, onEvent, signal)
          }
          sandboxRetryDeadline = undefined
          if (!cancelled()) flushPendingStreamEvents()
          if (progress.settled || cancelled()) return
        } catch (error) {
          if (progress.settled || cancelled()) return
          if (
            error instanceof ChatRequestError &&
            error.status < 500 &&
            error.status !== 429
          ) {
            throw error
          }
          if (isDaytonaSandboxNotReady(error)) {
            sandboxRetryDeadline ??= Date.now() + SANDBOX_NOT_READY_RETRY_MS
            if (Date.now() >= sandboxRetryDeadline) throw error
            setActivityLabelSynced(DAYTONA_SANDBOX_NOT_READY_MESSAGE)
            await waitForReconnect(signal, 1_000)
            continue
          }
          reconnectAttempt += 1
          if (reconnectAttempt >= 4) throw error
          setActivityLabelSynced("Reconnecting to hosted chat…")
          await waitForReconnect(signal, 250 * reconnectAttempt)
          continue
        }
        reconnectAttempt += 1
        if (reconnectAttempt >= 4) break
        setActivityLabelSynced("Reconnecting to hosted chat…")
        await waitForReconnect(signal, 250 * reconnectAttempt)
      }
      if (cancelled()) {
        clearPendingStreamEvents()
      } else {
        flushPendingStreamEvents()
        throw new Error("Chat disconnected. Reopen this chat to reconnect.")
      }
    },
    [
      clearPendingStreamEvents,
      client,
      flushPendingStreamEvents,
      handleStreamEvent,
      setActivityLabelSynced,
    ]
  )

  const queueFollowUp = useCallback(
    async (
      trimmed: string,
      requestMode: ChatMode,
      behavior: "steer" | "followUp"
    ) => {
      const userMessage = createTextMessage("user", trimmed)
      if (!hostedAgentOnly)
        setMessagesSynced((current) => [...current, userMessage])
      setError(null)

      const controller = new AbortController()
      followUpAbortRef.current?.abort()
      followUpAbortRef.current = controller

      try {
        await client.streamMessage(
          {
            message: trimmed,
            model,
            mode: requestMode,
            sessionFile: sessionMetadataRef.current.sessionFile,
            sessionId: sessionMetadataRef.current.sessionId,
            streamingBehavior: behavior,
            operationId: hostedAgentOnly ? crypto.randomUUID() : undefined,
          },
          (event) => {
            if (event.type === "queue") {
              setQueueSynced({
                steering: event.steering,
                followUp: event.followUp,
              })
              setActivityLabelSynced(
                behavior === "steer" ? "Steering the turn" : "Follow-up queued"
              )
            }
            if (event.type === "error") {
              throw new Error(event.message)
            }
          },
          controller.signal
        )
      } catch (err) {
        if (controller.signal.aborted) return
        throw err
      } finally {
        if (followUpAbortRef.current === controller) {
          followUpAbortRef.current = null
        }
      }
    },
    [
      client,
      followUpAbortRef,
      hostedAgentOnly,
      model,
      sessionMetadataRef,
      setActivityLabelSynced,
      setError,
      setMessagesSynced,
      setQueueSynced,
    ]
  )

  const sendMessage = useCallback(
    async ({ text, mode: requestedMode, planAction }: SendMessageInput) => {
      const trimmed = text.trim()
      if (
        !trimmed ||
        status === "submitted" ||
        sessionMetadataRef.current.archived
      )
        return
      const requestMode = requestedMode ?? mode

      if (status === "streaming") {
        try {
          await queueFollowUp(
            trimmed,
            requestMode,
            hostedWhenBusy({ hostedAgentOnly, steeringMode })
          )
        } catch (err) {
          const nextError = err instanceof Error ? err : new Error(String(err))
          setError(nextError)
          toast.error(nextError.message)
        }
        return
      }

      const controller = new AbortController()
      clearPendingStreamEvents()
      followUpAbortRef.current?.abort()
      followUpAbortRef.current = null
      abortRef.current?.abort()
      abortRef.current = controller
      setError(null)
      setActivityLabelSynced(undefined)
      setStatus("submitted")

      if (messagesRef.current.length === 0) {
        captureChatSessionStarted({
          promptLength: trimmed.length,
          sessionId: sessionMetadataRef.current.sessionId,
        })
      }

      const userMessage = createTextMessage("user", trimmed)
      setMessagesSynced((current) => [...current, userMessage])
      const assistantIdRef = { current: null as string | null }

      try {
        if (hostedAgentOnly && !sessionMetadataRef.current.sessionId) {
          const created = await client.createSession(controller.signal)
          if (controller.signal.aborted) return
          setSessionMetadataSynced(created.session)
        }
        const request: ChatRequest = {
          message: trimmed,
          model,
          mode: requestMode,
          ...(permissionMode ? { permissionMode } : {}),
          planAction,
          sessionFile: sessionMetadataRef.current.sessionFile,
          sessionId: sessionMetadataRef.current.sessionId,
        }
        if (hostedAgentOnly && request.sessionId) {
          await observeHostedSession(request.sessionId, controller.signal, {
            ...request,
            operationId: crypto.randomUUID(),
          })
        } else {
          await client.streamMessage(
            request,
            (event) => handleStreamEvent(event, assistantIdRef),
            controller.signal
          )
          flushPendingStreamEvents()
          setStatus("ready")
        }
        captureConversationSaved({
          messageCount: messagesRef.current.length,
          sessionId: sessionMetadataRef.current.sessionId,
        })
      } catch (err) {
        if (controller.signal.aborted) return
        await failChatRequest(err, recoverFromForbiddenSession, {
          setError,
          setStatus,
        })
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null
        }
      }
    },
    [
      abortRef,
      clearPendingStreamEvents,
      client,
      flushPendingStreamEvents,
      followUpAbortRef,
      handleStreamEvent,
      hostedAgentOnly,
      messagesRef,
      mode,
      model,
      observeHostedSession,
      permissionMode,
      queueFollowUp,
      recoverFromForbiddenSession,
      sessionMetadataRef,
      setActivityLabelSynced,
      setError,
      setMessagesSynced,
      setSessionMetadataSynced,
      setStatus,
      status,
      steeringMode,
    ]
  )

  return { handleStreamEvent, queueFollowUp, sendMessage, observeHostedSession }
}

const SANDBOX_NOT_READY_RETRY_MS = 90_000

function isDaytonaSandboxNotReady(error: unknown): boolean {
  return (
    error instanceof ChatRequestError &&
    error.status === 503 &&
    error.body.includes("daytona_sandbox_not_ready")
  )
}

function waitForReconnect(signal: AbortSignal, delayMs: number): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(finish, delayMs)
    signal.addEventListener("abort", finish, { once: true })

    function finish() {
      clearTimeout(timer)
      signal.removeEventListener("abort", finish)
      resolve()
    }
  })
}
