import {
  DaytonaCredentialRequiredError,
  DaytonaSandboxNotReadyError,
  resolveAppRuntimeContext,
} from "@/lib/app-runtime"
import { resolveUserSandboxContext } from "@/lib/daytona/resolve-user-sandbox-context"
import { SANDBOX_WORKSPACE_ROOT } from "@/lib/daytona/sandbox-prepare"
import { isDaytonaEnabled } from "@/lib/daytona/user-sandbox"
import { isHostedDeployment } from "@/lib/deployment/environment"
import { lookupHostedSandbox } from "@/lib/pi/durable/durable-sandbox"
import {
  DURABLE_WORKSPACE_ROOT,
  durableWorkspaceFSForUser,
} from "@/lib/pi/durable/durable-workspace-fs"
import { hostedSandboxWorkspaceFS } from "@/lib/pi/durable/hosted-sandbox"
import { readStoredHostedSandboxId } from "@/lib/pi/durable/hosted-sandbox-record"
import { resolveDaytonaRuntimeApiKey } from "@/lib/pi/runtime/user-provider-secrets"

import { bindWorkspaceFSBootstrapKey } from "./server"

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
    // The panel never creates or starts a sandbox. A started sandbox is the
    // volume. A stopped one is left alone so this request cannot write the
    // built-in store over files that live on that volume.
    const storedSandboxId = await readStoredHostedSandboxId(userId)
    const lookup = await lookupHostedSandbox(userId, { storedSandboxId })
    if (lookup.kind === "started") {
      context.workspaceFS = bindWorkspaceFSBootstrapKey(
        hostedSandboxWorkspaceFS(lookup.sandbox),
        `hosted-sandbox:${userId}:${lookup.sandboxId}:${SANDBOX_WORKSPACE_ROOT}`
      )
      context.workspaceRoot = SANDBOX_WORKSPACE_ROOT
      return context
    }
    if (lookup.kind === "notReady" || lookup.kind === "unavailable") {
      if (options.requireDaytona === false) return context
      throw new DaytonaSandboxNotReadyError()
    }

    const durableFS = durableWorkspaceFSForUser(userId)
    if (!durableFS) throw new DaytonaCredentialRequiredError()
    context.workspaceFS = bindWorkspaceFSBootstrapKey(
      durableFS,
      `hosted-durable:${userId}:${DURABLE_WORKSPACE_ROOT}`
    )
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

  context.workspaceFS = bindWorkspaceFSBootstrapKey(
    sandboxContext.workspaceFS,
    `local-daytona:${userId}:${sandboxContext.workspaceRoot}`
  )
  context.workspaceRoot = sandboxContext.workspaceRoot
  return context
}
