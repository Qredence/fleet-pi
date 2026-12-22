// Reuse TextEncoder instance to eliminate one allocation per streamed event
const encoder = new TextEncoder()

export function encodeEvent(event: unknown) {
  return encoder.encode(`${JSON.stringify(event)}\n`)
}

export function getErrorMessage(error: unknown) {
  if (error instanceof Error) return error.message
  return String(error)
}
