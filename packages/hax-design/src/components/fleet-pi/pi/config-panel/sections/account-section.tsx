import { ShieldAlert, Trash2, User } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "../../../../alert-dialog"
import { Button } from "../../../../button"
import { Spinner } from "../../../../spinner"
import { useSettingsActionsContext } from "../../../layout/right-panel-context"
import { ItemRow } from "../../../primitives/item-row"
import { SettingsPane } from "../../../primitives/settings-pane"

export function AccountSection() {
  const { accountUser, onEraseAccount } = useSettingsActionsContext()
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [erasing, setErasing] = useState(false)

  const handleConfirmErase = async () => {
    if (!onEraseAccount || erasing) return
    setErasing(true)
    try {
      const result = await onEraseAccount()
      if (result.ok) {
        toast.success(result.message ?? "Pi transcripts and BYOK keys erased.")
        setConfirmOpen(false)
      } else {
        toast.error(result.message ?? "Failed to erase account data.")
      }
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to erase account data."
      )
    } finally {
      setErasing(false)
    }
  }

  const identityTitle = accountUser
    ? accountUser.name || accountUser.email || "Signed-in account"
    : "Local anonymous session"
  const identitySubtitle = accountUser
    ? accountUser.name && accountUser.email
      ? accountUser.email
      : accountUser.id
        ? `User ID: ${accountUser.id}`
        : "Signed in to Fleet Pi"
    : "No hosted account connected. Sessions and settings remain local to this workspace."

  return (
    <SettingsPane
      title="Account"
      description="Manage your Fleet Pi identity and data privacy controls."
    >
      <div className="flex min-w-0 flex-col gap-2">
        <ItemRow
          interactive={false}
          icon={<User className="size-4 text-foreground/80" />}
          title={identityTitle}
          subtitle={
            <span className="block text-pretty whitespace-normal">
              {identitySubtitle}
            </span>
          }
        />

        <div className="mt-2 px-1 text-label font-medium text-muted-foreground">
          Data privacy
        </div>

        <ItemRow
          interactive={false}
          icon={<ShieldAlert className="size-4 text-destructive" />}
          title="Erase Pi transcripts & BYOK keys"
          subtitle={
            <span className="block text-pretty whitespace-normal">
              Permanently remove hosted conversation transcripts, saved session
              projections, and encrypted provider credentials.
            </span>
          }
          trailing={
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={!onEraseAccount || erasing}
              onClick={() => setConfirmOpen(true)}
            >
              {erasing ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <Trash2 data-icon="inline-start" />
              )}
              Erase data
            </Button>
          }
        />
        {!onEraseAccount ? (
          <p className="px-1 text-label text-pretty text-muted-foreground">
            Account erasure is available when connected to a hosted Fleet Pi
            account.
          </p>
        ) : null}
      </div>

      <AlertDialog
        open={confirmOpen}
        onOpenChange={(nextOpen) => {
          if (!erasing) setConfirmOpen(nextOpen)
        }}
      >
        <AlertDialogContent>
          <div className="flex flex-col gap-2">
            <AlertDialogTitle>
              Erase Pi transcripts &amp; BYOK keys?
            </AlertDialogTitle>
            <AlertDialogDescription>
              This permanently deletes your hosted Pi transcripts, saved session
              records, and stored BYOK provider keys. This action cannot be
              undone.
            </AlertDialogDescription>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={erasing}>Cancel</AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              disabled={erasing}
              onClick={() => {
                void handleConfirmErase()
              }}
            >
              {erasing ? <Spinner data-icon="inline-start" /> : null}
              Erase Pi transcripts &amp; BYOK keys
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsPane>
  )
}
