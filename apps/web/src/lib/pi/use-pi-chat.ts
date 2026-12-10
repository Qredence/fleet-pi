import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"

import { chatClient } from "./chat-client"
import { EMPTY_QUEUE_STATE } from "./chat-stream-state"
import { isDurableSessionId } from "./durable/durable-session"
import { isPlanDecisionToolCall } from "./plan-state"
import { getChatSessionScope } from "./use-chat-storage"
import {
  failChatRequest,
  runForbiddenSessionRecovery,
} from "./use-pi-chat-forbidden-session"
import { usePiChatMessaging } from "./use-pi-chat-messaging"
import {
  enhancePlanDecisionMessages,
  resolvePlanDecisionMessages,
} from "./use-pi-chat-plan-decisions"

import type { ChatClient } from "./chat-client"
import type { QueueState } from "./chat-fetch"
import type {
  ChatMode,
  ChatModelSelection,
  ChatPlanAction,
  ChatQuestionAnswer,
  ChatSessionInfo,
  ChatSessionMetadata,
} from "@workspace/pi-protocol/chat-protocol"
import type { ChatMessage, ChatStatus } from "@workspace/pi-protocol/chat-types"

export type SendMessageInput = {
  text: string
  mode?: ChatMode
  planAction?: ChatPlanAction
}

export type UsePiChatOptions = {
  client?: ChatClient
  initialSessionMetadata: ChatSessionMetadata
  onModeChange?: (mode: ChatMode) => void
  persistSession: (metadata: ChatSessionMetadata) => void
  hostedAgentOnly?: boolean
  /** Saved Settings › Agent loop steering mode. */
  steeringMode?: string
}

function releaseAbortController(controller: {
  current: AbortController | null
}) {
  controller.current?.abort()
  controller.current = null
}

export function usePiChat(
  model: ChatModelSelection | undefined,
  mode: ChatMode,
  options: UsePiChatOptions
) {
  const {
    client = chatClient,
    initialSessionMetadata,
    onModeChange,
    persistSession,
    hostedAgentOnly = false,
    steeringMode,
  } = options
  const [messages, setMessages] = useState<Array<ChatMessage>>([])
  const [status, setStatus] = useState<ChatStatus>("ready")
  const [error, setError] = useState<Error | null>(null)
  const [sessionMetadata, setSessionMetadata] = useState<ChatSessionMetadata>(
    () => initialSessionMetadata
  )
  const [sessions, setSessions] = useState<Array<ChatSessionInfo>>([])
  const [activityLabel, setActivityLabel] = useState<string | undefined>()
  const [planLabel, setPlanLabel] = useState<string | undefined>()
  const [queue, setQueue] = useState<QueueState>(EMPTY_QUEUE_STATE)
  const [forking, setForking] = useState(false)
  const sessionScope = getChatSessionScope(mode)
  const initialSessionMetadataRef = useRef(initialSessionMetadata)
  const messagesRef = useRef(messages)
  const sessionMetadataRef = useRef(sessionMetadata)
  const activityLabelRef = useRef(activityLabel)
  const planLabelRef = useRef(planLabel)
  const queueRef = useRef(queue)
  const abortRef = useRef<AbortController | null>(null)
  const followUpAbortRef = useRef<AbortController | null>(null)
  const forkInFlight = useRef(false)
  const sendMessageRef = useRef<(input: SendMessageInput) => Promise<void>>(
    () => Promise.resolve()
  )
  const setMessagesSynced = useCallback(
    (
      updater:
        | Array<ChatMessage>
        | ((current: Array<ChatMessage>) => Array<ChatMessage>)
    ) => {
      const next =
        typeof updater === "function" ? updater(messagesRef.current) : updater
      messagesRef.current = next
      setMessages(next)
    },
    []
  )

  const setSessionMetadataSynced = useCallback(
    (metadata: ChatSessionMetadata) => {
      if (
        sessionMetadataRef.current.sessionFile === metadata.sessionFile &&
        sessionMetadataRef.current.sessionId === metadata.sessionId &&
        sessionMetadataRef.current.archived === metadata.archived
      ) {
        return
      }

      sessionMetadataRef.current = metadata
      setSessionMetadata(metadata)
      persistSession(metadata)
    },
    [persistSession]
  )

  const setActivityLabelSynced = useCallback(
    (nextLabel: string | undefined) => {
      activityLabelRef.current = nextLabel
      setActivityLabel(nextLabel)
    },
    []
  )

  const setPlanLabelSynced = useCallback((nextLabel: string | undefined) => {
    planLabelRef.current = nextLabel
    setPlanLabel(nextLabel)
  }, [])

  const setQueueSynced = useCallback((nextQueue: QueueState) => {
    queueRef.current = nextQueue
    setQueue(nextQueue)
  }, [])

  const refreshSessions = useCallback(async () => {
    const nextSessions = await client.listSessions()
    setSessions(nextSessions)
  }, [client])

  const recoverFromForbiddenSession = useCallback(
    () =>
      runForbiddenSessionRecovery({
        client,
        refreshSessions,
        setActivityLabelSynced,
        setError,
        setMessagesSynced,
        setPlanLabelSynced,
        setQueueSynced,
        setSessionMetadataSynced,
        setStatus,
      }),
    [
      client,
      refreshSessions,
      setActivityLabelSynced,
      setMessagesSynced,
      setPlanLabelSynced,
      setQueueSynced,
      setSessionMetadataSynced,
    ]
  )

  const submitQuestionAnswer = useCallback(
    async ({
      toolCallId,
      answer,
    }: {
      toolCallId?: string
      answer: ChatQuestionAnswer
    }) => {
      if (sessionMetadataRef.current.archived) return { ok: false }
      const result = await client.answerQuestion({
        sessionFile: sessionMetadataRef.current.sessionFile,
        sessionId: sessionMetadataRef.current.sessionId,
        toolCallId,
        answer,
      })

      if (result.mode) {
        onModeChange?.(result.mode)
      }
      if (result.ok && isPlanDecisionToolCall(toolCallId)) {
        setMessagesSynced((current) =>
          resolvePlanDecisionMessages(current, toolCallId, answer)
        )
      }
      if (result.message) {
        await sendMessageRef.current({
          text: result.message,
          mode: result.mode,
          planAction: result.planAction,
        })
      }

      return result
    },
    [client, onModeChange]
  )

  const enhanceMessages = useCallback(
    (currentMessages: Array<ChatMessage>) =>
      enhancePlanDecisionMessages(currentMessages, submitQuestionAnswer),
    [submitQuestionAnswer]
  )

  const { sendMessage, observeHostedSession } = usePiChatMessaging({
    abortRef,
    followUpAbortRef,
    activityLabelRef,
    client,
    hostedAgentOnly,
    messagesRef,
    mode,
    model,
    planLabelRef,
    queueRef,
    recoverFromForbiddenSession,
    refreshSessions,
    sessionMetadataRef,
    setActivityLabelSynced,
    setError,
    setMessagesSynced,
    setPlanLabelSynced,
    setQueueSynced,
    setSessionMetadataSynced,
    setStatus,
    status,
    steeringMode,
  })

  const attachHostedSession = useCallback(
    (sessionId: string) => {
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller
      setStatus("submitted")
      void observeHostedSession(sessionId, controller.signal)
        .catch(async (err) => {
          if (controller.signal.aborted) return
          await failChatRequest(err, recoverFromForbiddenSession, {
            setError,
            setStatus,
          })
        })
        .finally(() => {
          if (abortRef.current === controller) abortRef.current = null
        })
    },
    [observeHostedSession, recoverFromForbiddenSession]
  )

  useEffect(() => {
    initialSessionMetadataRef.current = initialSessionMetadata
  }, [initialSessionMetadata])

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
      followUpAbortRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    void refreshSessions().catch((err) => {
      const nextError = err instanceof Error ? err : new Error(String(err))
      setError(nextError)
      toast.error(nextError.message)
    })
  }, [refreshSessions])

  useEffect(() => {
    // Refs rather than `let`: React Compiler's immutability rule flags a
    // render-scope binding reassigned inside the effect's cleanup/callbacks.
    const cancelledRef = { current: false }
    const loadActiveSession = async () => {
      abortRef.current?.abort()
      abortRef.current = null
      followUpAbortRef.current?.abort()
      followUpAbortRef.current = null
      setStatus("ready")
      setError(null)
      setQueueSynced(EMPTY_QUEUE_STATE)
      setActivityLabelSynced(undefined)
      setPlanLabelSynced(undefined)
      setMessagesSynced([])

      const storedSession = initialSessionMetadataRef.current
      const hasStoredSession =
        storedSession.sessionFile || storedSession.sessionId
      if (!hasStoredSession) {
        setSessionMetadataSynced({})
        return
      }

      if (
        hostedAgentOnly &&
        !storedSession.sessionFile &&
        isDurableSessionId(storedSession.sessionId)
      ) {
        setSessionMetadataSynced(storedSession)
        attachHostedSession(storedSession.sessionId)
        return
      }

      const result = await client.loadSession(storedSession)
      if (cancelledRef.current) return
      setSessionMetadataSynced(result.session)
      setMessagesSynced(result.messages)
      setActivityLabelSynced(
        result.sessionReset ? "Started a fresh Pi session" : undefined
      )
    }

    void loadActiveSession().catch(async (err) => {
      if (cancelledRef.current) return
      await failChatRequest(err, recoverFromForbiddenSession, {
        setError,
        setStatus,
      })
    })

    return () => {
      cancelledRef.current = true
    }
  }, [
    attachHostedSession,
    client,
    hostedAgentOnly,
    sessionScope,
    setActivityLabelSynced,
    setMessagesSynced,
    setPlanLabelSynced,
    setQueueSynced,
    setSessionMetadataSynced,
    recoverFromForbiddenSession,
  ])

  const stop = useCallback(() => {
    if (hostedAgentOnly) {
      const metadata = sessionMetadataRef.current
      releaseAbortController(abortRef)
      releaseAbortController(followUpAbortRef)
      setQueueSynced(EMPTY_QUEUE_STATE)
      setActivityLabelSynced(undefined)
      setStatus("ready")
      if (!isDurableSessionId(metadata.sessionId)) return
      void client.abortSession(metadata).catch((err) => {
        toast.error(
          err instanceof Error ? err.message : "Could not stop the hosted turn."
        )
      })
      return
    }
    void client.abortSession(sessionMetadataRef.current).catch(() => undefined)
    releaseAbortController(abortRef)
    releaseAbortController(followUpAbortRef)
    setStatus("ready")
    setQueueSynced(EMPTY_QUEUE_STATE)
    setActivityLabelSynced(undefined)
  }, [client, hostedAgentOnly, setActivityLabelSynced, setQueueSynced])

  const startNewSession = useCallback(async () => {
    if (hostedAgentOnly) {
      abortRef.current?.abort()
      followUpAbortRef.current?.abort()
      setStatus("ready")
      setError(null)
      setSessionMetadataSynced({})
      setMessagesSynced([])
      setQueueSynced(EMPTY_QUEUE_STATE)
      setActivityLabelSynced(undefined)
      setPlanLabelSynced(undefined)
      toast.success("New session started")
      return
    }
    const result = await client.createSession()
    setSessionMetadataSynced(result.session)
    setMessagesSynced([])
    setQueueSynced(EMPTY_QUEUE_STATE)
    setActivityLabelSynced(undefined)
    setPlanLabelSynced(undefined)
    toast.success("New session started")
    await refreshSessions()
  }, [
    client,
    hostedAgentOnly,
    refreshSessions,
    setActivityLabelSynced,
    setMessagesSynced,
    setPlanLabelSynced,
    setQueueSynced,
    setSessionMetadataSynced,
  ])

  const resumeSession = useCallback(
    async (metadata: ChatSessionMetadata, notice = "Session resumed") => {
      try {
        const result = await client.resumeSession(metadata)
        if (hostedAgentOnly) {
          abortRef.current?.abort()
          followUpAbortRef.current?.abort()
          setStatus("ready")
          setError(null)
        }
        setSessionMetadataSynced(result.session)
        setMessagesSynced(result.messages)
        setQueueSynced(EMPTY_QUEUE_STATE)
        setActivityLabelSynced(
          result.sessionReset ? "Started a fresh Pi session" : undefined
        )
        setPlanLabelSynced(undefined)
        if (hostedAgentOnly && isDurableSessionId(result.session.sessionId)) {
          attachHostedSession(result.session.sessionId)
        }
        toast.success(notice)
        await refreshSessions()
      } catch (err) {
        await failChatRequest(err, recoverFromForbiddenSession, {
          setError,
          setStatus,
        })
      }
    },
    [
      attachHostedSession,
      client,
      hostedAgentOnly,
      recoverFromForbiddenSession,
      refreshSessions,
      setActivityLabelSynced,
      setMessagesSynced,
      setPlanLabelSynced,
      setQueueSynced,
      setSessionMetadataSynced,
    ]
  )

  async function deleteArchivedSession(sessionId: string) {
    const metadata = sessionMetadataRef.current
    if (!metadata.archived || metadata.sessionId !== sessionId) return
    try {
      await client.deleteSession(metadata)
      if (sessionMetadataRef.current === metadata) await startNewSession()
      await refreshSessions()
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Archive deletion failed."
      )
    }
  }

  const forkSession = useCallback(async () => {
    if (forkInFlight.current) return
    const sessionId = sessionMetadata.sessionId
    if (!sessionId) return
    forkInFlight.current = true
    setForking(true)
    try {
      const forked = await client.forkSession({ sessionId })
      await resumeSession(
        { sessionId: forked.sessionId },
        "Conversation forked"
      )
    } catch (err) {
      const nextError = err instanceof Error ? err : new Error(String(err))
      setError(nextError)
      setStatus("error")
      toast.error(nextError.message)
    } finally {
      forkInFlight.current = false
      setForking(false)
    }
  }, [client, resumeSession, sessionMetadata.sessionId])

  useEffect(() => {
    sendMessageRef.current = sendMessage
  }, [sendMessage])

  const enhancedMessages = useMemo(
    () => (sessionMetadata.archived ? messages : enhanceMessages(messages)),
    [messages, enhanceMessages, sessionMetadata.archived]
  )

  return {
    activityLabel,
    answerQuestion: submitQuestionAnswer,
    deleteArchivedSession,
    error,
    messages: enhancedMessages,
    planLabel,
    queue,
    forkSession,
    forking,
    refreshSessions,
    resumeSession,
    sendMessage,
    sessionMetadata,
    sessions,
    setError,
    startNewSession,
    status,
    stop,
  }
}
