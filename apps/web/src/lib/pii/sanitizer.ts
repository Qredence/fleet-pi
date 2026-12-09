const EMAIL_LOCAL_CHAR = /[a-zA-Z0-9._%+-]/
const EMAIL_LABEL_CHAR = /[a-zA-Z0-9-]/
const EMAIL_LETTER = /[a-zA-Z]/

const PHONE_PATTERN =
  /(?:\+?\d{1,3}[-.\s]+)?(?:\(\d{3}\)[-.\s]*|\d{3}[-.\s]+)\d{3}[-.\s]+\d{4}|\+\d{1,3}(?:[-.\s]+\d+){1,6}/g

function emailDomainEnd(text: string, start: number): number {
  let label = start
  let end = -1
  for (;;) {
    let cursor = label
    while (cursor < text.length && EMAIL_LETTER.test(text.charAt(cursor)))
      cursor++
    if (label !== start && cursor - label >= 2) end = cursor

    let hasLetter = cursor !== label
    while (cursor < text.length && EMAIL_LABEL_CHAR.test(text.charAt(cursor))) {
      if (EMAIL_LETTER.test(text.charAt(cursor))) hasLetter = true
      cursor++
    }
    if (!hasLetter || text.charAt(cursor) !== ".") return end
    label = cursor + 1
  }
}

export function sanitizeEmails(text: string): string {
  const parts: string[] = []
  let copied = 0
  let consumed = 0
  for (let at = text.indexOf("@"); at >= 0; at = text.indexOf("@", at + 1)) {
    let start = at
    while (start > consumed && EMAIL_LOCAL_CHAR.test(text.charAt(start - 1)))
      start--
    if (start === at) continue
    const end = emailDomainEnd(text, at + 1)
    if (end < 0) continue
    consumed = end

    // Keep URL and Git remote syntax unchanged.
    if (start >= 3 && text.startsWith("://", start - 3)) continue
    const suffix = text.slice(end, end + 2)
    if (/^:[a-zA-Z0-9._/-]/.test(suffix)) continue
    if (
      text.slice(start, start + 4).toLowerCase() === "git@" &&
      /^[:/]/.test(suffix)
    )
      continue

    parts.push(text.slice(copied, start), "[EMAIL_REDACTED]")
    copied = end
  }
  return parts.length ? parts.join("") + text.slice(copied) : text
}

export function sanitizePhones(text: string): string {
  return text.replace(PHONE_PATTERN, (match) => {
    const digitCount = (match.match(/\d/g) ?? []).length
    return digitCount >= 7 ? "[PHONE_REDACTED]" : match
  })
}

export function sanitizePii(text: string): string {
  return sanitizePhones(sanitizeEmails(text))
}
