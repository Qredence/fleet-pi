import {
  IconChevronDown,
  IconChevronUp,
  IconMessageCircleQuestion,
} from "@tabler/icons-react"
import { useEffect, useMemo, useState } from "react"

import { QuestionPrompt } from "./question-prompt"

import type { QuestionAnswer, QuestionConfig } from "./question-prompt"

type RawQuestion = Omit<QuestionConfig, "kind" | "title"> & {
  kind?: QuestionConfig["kind"]
  title?: string
  prompt?: string
}

export type QuestionToolPart = {
  type: string
  toolCallId?: string
  state?: string
  input?: {
    questions: Array<RawQuestion>
    questionIndex?: number
    totalQuestions?: number
    onPreviousQuestion?: () => void
    onNextQuestion?: () => void
    submitLabel?: string
    nextLabel?: string
    skipLabel?: string
    allowSkip?: boolean
    onSubmitAnswer?: (answer: QuestionAnswer) => void
  }
  output?: unknown
}

export type QuestionToolProps = {
  part: QuestionToolPart
  chatStatus?: string
}

type StoredAnswer = {
  id?: string
  questionId?: string
  value?: string
  label?: string
  wasCustom?: boolean
}

type StoredQuestionnaireDetails = {
  questions?: Array<{ id?: string; prompt?: string }>
  answers?: Array<StoredAnswer>
  cancelled?: boolean
}

function isQuestionAnswer(value: unknown): value is QuestionAnswer {
  if (!value || typeof value !== "object") return false
  const kind: unknown = Reflect.get(value, "kind")
  return (
    kind === "single" || kind === "multi" || kind === "text" || kind === "skip"
  )
}

function readStoredAnswer(output: unknown): QuestionAnswer | undefined {
  if (typeof output === "string") {
    try {
      return readStoredAnswer(JSON.parse(output) as unknown)
    } catch {
      return undefined
    }
  }
  if (!output || typeof output !== "object") return undefined
  if (isQuestionAnswer(output)) return output
  if (Object.hasOwn(output, "answer")) {
    return readStoredAnswer(Reflect.get(output, "answer"))
  }
  const details = (output as { details?: unknown }).details
  if (details && typeof details === "object") {
    const stored = details as StoredQuestionnaireDetails
    if (stored.cancelled) return { kind: "skip" }
    const answers = Array.isArray(stored.answers) ? stored.answers : []
    const labels = answers
      .map((item) => item?.label ?? item?.value ?? "")
      .filter((label): label is string => label.length > 0)
    if (labels.length > 0) {
      return { kind: "text", text: labels.join(", ") }
    }
    if (answers.length > 0) return { kind: "text", text: "Answered" }
  }
  return undefined
}

function questionIdAt(
  questions: Array<QuestionConfig>,
  index: number
): string | undefined {
  return questions[index]?.id
}

function readStoredAnswerRecords(
  output: unknown
): Array<StoredAnswer> | undefined {
  if (typeof output === "string") {
    try {
      return readStoredAnswerRecords(JSON.parse(output) as unknown)
    } catch {
      return undefined
    }
  }
  if (!output || typeof output !== "object") return undefined
  const details = (output as { details?: unknown }).details
  if (details && typeof details === "object") {
    const stored = details as StoredQuestionnaireDetails
    if (Array.isArray(stored.answers)) return stored.answers
  }
  return undefined
}

function normalizeQuestions(
  raw: Array<RawQuestion> | undefined
): Array<QuestionConfig> {
  return (raw ?? []).map((question) => {
    const options = question.options?.map((option) => ({
      ...option,
      id: option.id ?? option.value ?? option.label,
      label: option.label || option.value || option.id || "",
    }))
    return {
      ...question,
      title: question.title || question.prompt || "",
      kind:
        question.kind ?? (options && options.length > 0 ? "single" : "text"),
      options,
    }
  })
}

function optionLabel(
  questions: Array<QuestionConfig>,
  id: string,
  questionIndex?: number
) {
  const candidates =
    typeof questionIndex === "number" && questions[questionIndex]
      ? [questions[questionIndex]]
      : questions
  for (const question of candidates) {
    const option = question.options?.find(
      (item) => (item.id ?? item.value ?? item.label) === id
    )
    if (option) return option.label
  }
  return id
}

function formatAnswer(
  answer: QuestionAnswer,
  questions: Array<QuestionConfig>,
  questionIndex?: number
) {
  if (answer.kind === "skip") return "Skipped"
  if (answer.kind === "text") return answer.text || "Answered"
  const labels = (answer.selectedIds ?? [])
    .map((id) => optionLabel(questions, id, questionIndex))
    .filter(Boolean)
    .join(", ")
  if (answer.text) return labels ? `${labels} (${answer.text})` : answer.text
  return labels || "Answered"
}

export function QuestionTool({ part }: QuestionToolProps) {
  const [localIndex, setLocalIndex] = useState(part.input?.questionIndex ?? 1)
  const questions = useMemo(
    () => normalizeQuestions(part.input?.questions),
    [part.input?.questions]
  )
  const outputAnswer = readStoredAnswer(part.output)
  const settled =
    part.state === "output-available" || part.state === "output-error"
  const totalQuestions = part.input?.totalQuestions ?? questions.length
  const isControlled = typeof part.input?.questionIndex === "number"
  const questionIndex = isControlled
    ? (part.input?.questionIndex ?? 1)
    : questions.length > 0
      ? localIndex
      : (part.input?.questionIndex ?? 1)
  const clampedIndex = Math.max(1, Math.min(questionIndex, totalQuestions))
  const question = questions[clampedIndex - 1]
  const [localAnswers, setLocalAnswers] = useState<
    Record<number, QuestionAnswer>
  >({})

  useEffect(() => {
    if (typeof part.input?.questionIndex === "number") {
      setLocalIndex(part.input.questionIndex)
    }
  }, [part.input?.questionIndex])

  useEffect(() => {
    setLocalAnswers({})
    setLocalIndex(part.input?.questionIndex ?? 1)
  }, [part.toolCallId])

  const storedAnswers = useMemo(
    () => readStoredAnswerRecords(part.output),
    [part.output]
  )
  const answeredCount = Object.keys(localAnswers).length
  const isComplete =
    settled ||
    (totalQuestions === 1
      ? !!outputAnswer || answeredCount >= 1
      : totalQuestions > 0 && answeredCount >= totalQuestions)
  const showNavigation = totalQuestions > 1 && !isComplete
  const canGoPrev = clampedIndex > 1
  const canGoNext = clampedIndex < totalQuestions
  const summaryAnswers = useMemo(() => {
    if (!isComplete || totalQuestions <= 1) return []
    return Array.from({ length: totalQuestions }, (_, idx) => {
      const questionId = questionIdAt(questions, idx)
      const storedRecord = storedAnswers?.find(
        (item) =>
          (questionId && (item.id ?? item.questionId) === questionId) ||
          (!questionId && storedAnswers?.length === totalQuestions)
      )
      const storedAnswer: QuestionAnswer | undefined = storedRecord
        ? {
            kind: "text",
            text: storedRecord.label ?? storedRecord.value ?? "",
          }
        : undefined
      return {
        index: idx + 1,
        answer: localAnswers[idx + 1] ?? storedAnswer,
      }
    })
  }, [isComplete, localAnswers, storedAnswers, totalQuestions, questions])
  const summaryText = useMemo(() => {
    if (!isComplete) return ""
    if (part.state === "output-error" && !outputAnswer) {
      return summaryAnswers.some((item) => item.answer)
        ? summaryAnswers
            .map(
              (item) =>
                `${item.index}: ${item.answer ? formatAnswer(item.answer, questions, item.index - 1) : "Pending"}`
            )
            .join(" • ")
        : "Failed"
    }
    if (summaryAnswers.length > 0) {
      return summaryAnswers
        .map(
          (item) =>
            `${item.index}: ${item.answer ? formatAnswer(item.answer, questions, item.index - 1) : "Pending"}`
        )
        .join(" • ")
    }
    if (outputAnswer)
      return formatAnswer(outputAnswer, questions, clampedIndex - 1)
    if (localAnswers[clampedIndex])
      return formatAnswer(
        localAnswers[clampedIndex],
        questions,
        clampedIndex - 1
      )
    return settled ? "Answered" : "Pending"
  }, [
    isComplete,
    part.state,
    summaryAnswers,
    outputAnswer,
    localAnswers,
    clampedIndex,
    questions,
    settled,
  ])

  if (!isComplete && !question) return null

  const goPrev = () => {
    if (!canGoPrev) return
    part.input?.onPreviousQuestion?.()
    if (!isControlled) {
      setLocalIndex((prev) => Math.max(1, prev - 1))
    }
  }

  const goNext = () => {
    if (!canGoNext) return
    part.input?.onNextQuestion?.()
    if (!isControlled) {
      setLocalIndex((prev) => Math.min(totalQuestions, prev + 1))
    }
  }

  return (
    <div className="overflow-hidden rounded-an-tool-border-radius border border-border bg-an-tool-background">
      <div className="flex h-7 items-center justify-between border-b border-border px-3 text-xs text-an-tool-color-muted">
        <div className="inline-flex items-center gap-1.5">
          <IconMessageCircleQuestion className="size-3.5" />
          Question
        </div>
        {showNavigation && (
          <div className="inline-flex items-center gap-1">
            <button
              type="button"
              onClick={goPrev}
              disabled={!canGoPrev}
              className="inline-flex size-5 items-center justify-center rounded-[4px] hover:bg-an-background-secondary disabled:opacity-40"
              aria-label="Previous question"
            >
              <IconChevronUp className="size-3.5" />
            </button>
            <span className="tabular-nums">
              {clampedIndex} of {totalQuestions}
            </span>
            <button
              type="button"
              onClick={goNext}
              disabled={!canGoNext}
              className="inline-flex size-5 items-center justify-center rounded-[4px] hover:bg-an-background-secondary disabled:opacity-40"
              aria-label="Next question"
            >
              <IconChevronDown className="size-3.5" />
            </button>
          </div>
        )}
      </div>

      {isComplete ? (
        <div className="bg-background px-3 py-2 text-xs text-an-tool-color-muted">
          {summaryText}
        </div>
      ) : question ? (
        <QuestionPrompt
          key={`${clampedIndex}-${question.title}`}
          questions={questions}
          questionIndex={clampedIndex}
          totalQuestions={totalQuestions}
          initialAnswer={localAnswers[clampedIndex]}
          submitLabel={part.input?.submitLabel}
          nextLabel={part.input?.nextLabel}
          skipLabel={part.input?.skipLabel}
          allowSkip={part.input?.allowSkip}
          onSubmit={(nextAnswer) => {
            setLocalAnswers((prev) => ({
              ...prev,
              [clampedIndex]: nextAnswer,
            }))
            part.input?.onSubmitAnswer?.(nextAnswer)
            if (clampedIndex < totalQuestions) {
              goNext()
            }
          }}
        />
      ) : null}
    </div>
  )
}
