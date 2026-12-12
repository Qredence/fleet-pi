import { createContext, useContext } from "react"

import type { ReactNode } from "react"

export type ToolApprovalDecision = {
  callId: string
  decision: "approve" | "reject"
}

const ToolApprovalContext = createContext<
  ((decision: ToolApprovalDecision) => void) | undefined
>(undefined)

export function ToolApprovalProvider({
  decide,
  children,
}: {
  decide: (decision: ToolApprovalDecision) => void
  children: ReactNode
}) {
  return (
    <ToolApprovalContext.Provider value={decide}>
      {children}
    </ToolApprovalContext.Provider>
  )
}

export function useToolApproval() {
  return useContext(ToolApprovalContext)
}
