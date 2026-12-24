"use client"

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react"

import { InputBar } from "./input-bar"
import { Suggestions } from "./input/suggestions"
import { createAssistantMessage } from "./message-factories"
import { MessageList } from "./message-list"
import { cn } from "./utils/cn"

import type { SuggestionItem } from "./input/suggestions"
import type { QuestionAnswer, QuestionConfig } from "./question/question-prompt"
import type { AgentChatProps, ChatSlots } from "./types"
import type { RefObject } from "react"

type DraftSetterRef = RefObject<((value: string) => void) | null>

type IsolatedComposerProps = {
  InputBarComponent: ChatSlots["InputBar"]
  onSend: AgentChatProps["onSend"]
  status: AgentChatProps["status"]
  onStop: AgentChatProps["onStop"]
  attachments?: AgentChatProps["attachments"]
  className?: string
  suggestions: AgentChatProps["suggestions"]
  setDraftRef: DraftSetterRef
}

/**
 * Isolates composer `draft` state from `AgentChat` so typing in the textarea
 * does not re-render `MessageList` on every keystroke, while still allowing
 * suggestion clicks to populate the input via `setDraftRef`.
 */
const IsolatedComposer = memo(function IsolatedComposerComponent({
  InputBarComponent,
  onSend,
  status,
  onStop,
  attachments,
  className,
  suggestions,
  setDraftRef,
}: IsolatedComposerProps) {
  const [draft, setDraft] = useState("")

  useEffect(() => {
    setDraftRef.current = setDraft
    return () => {
      if (setDraftRef.current === setDraft) {
        setDraftRef.current = null
      }
    }
  }, [setDraftRef])

  return (
    <InputBarComponent
      onSend={onSend}
      status={status}
      onStop={onStop}
      value={draft}
      onChange={setDraft}
      placeholder="Send a message..."
      className={className}
      onAttach={attachments?.onAttach}
      attachedImages={attachments?.images}
      attachedFiles={attachments?.files}
      onRemoveImage={attachments?.onRemoveImage}
      onRemoveFile={attachments?.onRemoveFile}
      onPaste={attachments?.onPaste}
      isDragOver={attachments?.isDragOver}
      suggestions={suggestions}
    />
  )
})

const EMPTY_SUGGESTIONS: Array<SuggestionItem> = []

export function AgentChat({
  messages,
  onSend,
  status,
  onStop,
  error,
  classNames,
  slots,
  toolRenderers,
  onOpenUIAction,
  attachments,
  showCopyToolbar,
  initialScrollBehavior,
  enableImagePreview,
  suggestions,
  emptyStatePosition = "default",
  emptySuggestionsPlacement = "input",
  emptySuggestionsPosition = "top",
  questionTool,
  suppressQuestionTool = false,
  className,
  style,
}: AgentChatProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const setDraftRef = useRef<((value: string) => void) | null>(null)

  const ResolvedInputBar = slots?.InputBar ?? InputBar
  const isEmpty = !error && messages.length === 0
  const isCenteredEmptyState = isEmpty && emptyStatePosition === "center"

  const messagesWithQuestionTool = useMemo(
    () => enhanceQuestionToolMessages(messages, questionTool),
    [messages, questionTool]
  )
  const displayedMessages = useMemo(
    () =>
      error
        ? [
            ...messagesWithQuestionTool,
            createAssistantMessage("agent-chat-error", [
              {
                type: "error",
                title: "Request failed",
                message: error.message,
              },
            ]),
          ]
        : messagesWithQuestionTool,
    [error, messagesWithQuestionTool]
  )

  const suggestionConfig = useMemo(
    () => resolveSuggestions(suggestions),
    [suggestions]
  )
  const showInputSuggestions =
    emptySuggestionsPlacement === "input" ||
    emptySuggestionsPlacement === "both"
  const showEmptySuggestions =
    isCenteredEmptyState &&
    (emptySuggestionsPlacement === "empty" ||
      emptySuggestionsPlacement === "both") &&
    suggestionConfig.items.length > 0

  const handleSuggestionSelect = useCallback((item: SuggestionItem) => {
    setDraftRef.current?.(item.value ?? item.label)
  }, [])

  const isInputDisabled = status === "streaming" || status === "submitted"

  const emptySuggestionsNode = useMemo(
    () =>
      showEmptySuggestions ? (
        <Suggestions
          items={suggestionConfig.items}
          onSelect={handleSuggestionSelect}
          disabled={isInputDisabled}
          className={cn(
            "w-full justify-center",
            emptySuggestionsPosition === "top" ? "mb-3" : "mt-3",
            suggestionConfig.className
          )}
          itemClassName={cn(
            "h-8 rounded-full px-3",
            suggestionConfig.itemClassName
          )}
        />
      ) : null,
    [
      emptySuggestionsPosition,
      handleSuggestionSelect,
      isInputDisabled,
      showEmptySuggestions,
      suggestionConfig,
    ]
  )

  // When there are messages (non-empty state), suggestions render as trailing
  // content inside the MessageList scroll area rather than above the InputBar.
  const conversationSuggestionsNode = useMemo(
    () =>
      !isCenteredEmptyState &&
      showInputSuggestions &&
      suggestionConfig.items.length > 0 ? (
        <Suggestions
          items={suggestionConfig.items}
          onSelect={handleSuggestionSelect}
          disabled={isInputDisabled}
          className={cn("mt-3 px-0", suggestionConfig.className)}
          itemClassName={suggestionConfig.itemClassName}
        />
      ) : null,
    [
      handleSuggestionSelect,
      isCenteredEmptyState,
      isInputDisabled,
      showInputSuggestions,
      suggestionConfig,
    ]
  )

  const inputBarClassName = cn(
    classNames?.inputBar,
    isCenteredEmptyState && "px-0 pb-0"
  )
  const inputBarSuggestions =
    isCenteredEmptyState && showInputSuggestions
      ? suggestions
      : EMPTY_SUGGESTIONS

  const inputBarNode = (
    <IsolatedComposer
      InputBarComponent={ResolvedInputBar}
      onSend={onSend}
      status={status}
      onStop={onStop}
      attachments={attachments}
      className={inputBarClassName}
      suggestions={inputBarSuggestions}
      setDraftRef={setDraftRef}
    />
  )

  return (
    <div
      ref={rootRef}
      className={cn(
        "flex h-full min-h-0 flex-col",
        classNames?.root,
        className
      )}
      style={style}
    >
      {isCenteredEmptyState ? (
        <div className="flex min-h-0 flex-1 items-center justify-center px-4 py-4">
          <div className="w-full max-w-an">
            {emptySuggestionsPosition === "top" ? emptySuggestionsNode : null}
            {inputBarNode}
            {emptySuggestionsPosition === "bottom"
              ? emptySuggestionsNode
              : null}
          </div>
        </div>
      ) : (
        <MessageList
          messages={displayedMessages}
          status={status}
          classNames={classNames}
          slots={slots}
          toolRenderers={toolRenderers}
          onOpenUIAction={onOpenUIAction}
          showCopyToolbar={showCopyToolbar}
          initialScrollBehavior={initialScrollBehavior}
          enableImagePreview={enableImagePreview}
          suppressQuestionTool={suppressQuestionTool}
          trailing={conversationSuggestionsNode}
        />
      )}
      {!isCenteredEmptyState ? inputBarNode : null}
    </div>
  )
}

function resolveSuggestions(suggestions: AgentChatProps["suggestions"]) {
  if (Array.isArray(suggestions)) {
    return {
      items: suggestions,
      className: undefined,
      itemClassName: undefined,
    }
  }
  return {
    items: suggestions?.items ?? [],
    className: suggestions?.className,
    itemClassName: suggestions?.itemClassName,
  }
}

export function enhanceQuestionToolMessages(
  messages: AgentChatProps["messages"],
  questionTool: AgentChatProps["questionTool"]
) {
  if (!questionTool?.onAnswer) return messages

  let anyChanged = false
  const nextMessages = messages.map((message) => {
    if (message?.role !== "assistant" || !Array.isArray(message.parts)) {
      return message
    }

    let messageChanged = false
    const nextParts = message.parts.map((rawPart) => {
      const part = rawPart as {
        type?: string
        toolCallId?: string
        input?: {
          questions?: Array<QuestionConfig>
          question?: QuestionConfig
          questionIndex?: number
          totalQuestions?: number
          onPreviousQuestion?: () => void
          onNextQuestion?: () => void
          submitLabel?: string
          skipLabel?: string
          allowSkip?: boolean
          onSubmitAnswer?: (answer: QuestionAnswer) => void
        }
      }

      if (part?.type !== "tool-Question") return rawPart

      const input = part.input ?? {}
      const questions = input.questions ?? []
      const activeQuestion =
        questions[Math.max(0, (input.questionIndex ?? 1) - 1)] ??
        questions[0] ??
        input.question

      if (!activeQuestion) return rawPart

      messageChanged = true
      anyChanged = true
      return {
        ...part,
        input: {
          ...input,
          submitLabel: questionTool.submitLabel ?? input.submitLabel,
          skipLabel: questionTool.skipLabel ?? input.skipLabel,
          allowSkip: questionTool.allowSkip ?? input.allowSkip,
          onSubmitAnswer: (answer: QuestionAnswer) => {
            questionTool.onAnswer?.({
              toolCallId: part.toolCallId,
              question: activeQuestion,
              answer,
            })
          },
        },
      } as typeof rawPart
    })

    return messageChanged ? { ...message, parts: nextParts } : message
  })

  return anyChanged ? nextMessages : messages
}
