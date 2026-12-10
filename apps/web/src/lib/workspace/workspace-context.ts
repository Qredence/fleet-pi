import {
  DaytonaCredentialRequiredError,
  resolveAppRuntimeContext,
} from "@/lib/app-runtime"
import {
  getSandboxWorkspaceFS,
  resolveUserSandboxContext,
} from "@/lib/daytona/resolve-user-sandbox-context"
import { SANDBOX_WORKSPACE_ROOT } from "@/lib/daytona/sandbox-prepare"
import {
  getCachedUserSandbox,
  isDaytonaEnabled,
} from "@/lib/daytona/user-sandbox"
import { isHostedDeployment } from "@/lib/deployment/environment"
import {
  DURABLE_WORKSPACE_ROOT,
  durableWorkspaceFSForUser,
} from "@/lib/pi/durable/durable-workspace-fs"
import { resolveDaytonaRuntimeApiKey } from "@/lib/pi/runtime/user-provider-secrets"

import type { AppRuntimeContext } from "@/lib/app-runtime"

export async function resolveWorkspaceContext(
  request: Request,
  authenticatedUser?: { id: string; email?: string | null },
  options: { requireDaytona?: boolean } = {}
): Promise<AppRuntimeContext> {
  const context = resolveAppRuntimeContext()

  let user = authenticatedUser
  if (!user) {
    const { auth } = await import("@/lib/auth/server")
    const session = await Promise.resolve(auth.api.getSession(request)).catch(
      () => null
    )
    user = session?.user
  }
  const userId = user?.id

  if (!userId) {
    return context
  }

  const resolvedDaytonaApiKey = await resolveDaytonaRuntimeApiKey(userId)

  if (!resolvedDaytonaApiKey && options.requireDaytona === false) {
    // Chat-only surfaces (e.g. the slash-command catalog) degrade to the
    // bundled runtime context instead of gating users without Daytona.
    return context
  }

  if (isHostedDeployment()) {
    // Reuse a sandbox that chat has already warmed. Workspace reads must not
    // synchronously create or recover a Daytona sandbox; that can fail or hold
    // the panel open while the Durable Object workspace is already available.
    const cachedSandbox = resolvedDaytonaApiKey
      ? getCachedUserSandbox(userId)
      : undefined
    if (cachedSandbox) {
      context.workspaceFS = getSandboxWorkspaceFS(cachedSandbox.sandbox)
      context.workspaceRoot = SANDBOX_WORKSPACE_ROOT
      return context
    }

    // Keep the built-in workspace available until a sandbox is warm. Its
    // normal sync path preserves volume edits when Daytona becomes available.
    const durableFS = durableWorkspaceFSForUser(userId)
    if (!durableFS) throw new DaytonaCredentialRequiredError()
    context.workspaceFS = durableFS
    context.workspaceRoot = DURABLE_WORKSPACE_ROOT
    return context
  }

  if (
    !resolvedDaytonaApiKey ||
    !isDaytonaEnabled(userId, resolvedDaytonaApiKey)
  ) {
    return context
  }

  const sandboxContext = await resolveUserSandboxContext({
    userId,
    userEmail: user?.email ?? undefined,
    apiKey: resolvedDaytonaApiKey,
    surface: "workspace",
  })

  context.workspaceFS = sandboxContext.workspaceFS
  context.workspaceRoot = sandboxContext.workspaceRoot
  return context
}
