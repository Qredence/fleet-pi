import { readDurableNamespace } from "./durable-namespace"

/** Durable Object storage key for the v2 sandbox id `create` returned. */
export const HOSTED_SANDBOX_ID_KEY = "fleet-pi:hosted-sandbox-id"

/**
 * The sandbox id stored on the user's chat object.
 * The Worker reads it through a route that does not open the harness, so a
 * panel request cannot deadlock the object and a session list does not start
 * a sandbox just to learn its id.
 */
export async function readStoredHostedSandboxId(
  userId: string
): Promise<string | undefined> {
  const namespace = readDurableNamespace()
  if (!namespace) return undefined
  try {
    const response = await namespace
      .getByName(userId)
      .fetch(new Request("https://user-pi-durable/hosted-sandbox-id"))
    if (!response.ok) return undefined
    const body: unknown = await response.json()
    if (!body || typeof body !== "object" || !("sandboxId" in body)) {
      return undefined
    }
    const sandboxId = body.sandboxId
    return typeof sandboxId === "string" && sandboxId.length > 0
      ? sandboxId
      : undefined
  } catch {
    return undefined
  }
}
