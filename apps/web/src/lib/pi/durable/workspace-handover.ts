/** Finishes an earlier volume copy, then this one, before the caller continues. */
export async function awaitPendingWorkspaceCopy<T>(
  pending: Promise<void>,
  copy: () => Promise<T>
): Promise<T> {
  await pending
  return copy()
}
