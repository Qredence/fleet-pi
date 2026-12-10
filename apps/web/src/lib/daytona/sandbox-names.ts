const SANDBOX_NAME_PREFIX = "fleet-pi-user-"
const VOLUME_NAME_PREFIX = "fleet-pi-ws-"

/** Daytona sandbox name for one Fleet Pi user. Stable across v0 and v2. */
export function getSandboxName(userId: string): string {
  return `${SANDBOX_NAME_PREFIX}${userId}`
}

/** Daytona volume name for one Fleet Pi user. Stable across v0 and v2. */
export function getVolumeName(userId: string): string {
  return `${VOLUME_NAME_PREFIX}${userId}`
}
