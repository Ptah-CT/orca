import { useEffect, useRef, useState } from 'react'
import type { HermesInstance } from '../../../../shared/types'
import type { SshTarget } from '../../../../shared/ssh-types'
import { normalizeHermesInstanceConnectionId } from '../../../../shared/hermes-instance-agent'
import { createBrowserUuid } from '@/lib/browser-uuid'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { getScreenSubmitShortcutLabel, isScreenSubmitShortcut } from '@/lib/screen-submit-shortcut'
import { translate } from '@/i18n/i18n'

// Why: Radix Select reserves the empty string for "no value", so the local
// (no SSH connection) choice needs an explicit sentinel that maps back to null.
const LOCAL_CONNECTION_VALUE = '__local__'

type HermesInstanceDialogMode = 'add' | 'edit'

type HermesInstanceDialogProps = {
  open: boolean
  mode: HermesInstanceDialogMode
  instance: HermesInstance
  onOpenChange: (open: boolean) => void
  onSave: (instance: HermesInstance) => void
}

export function createHermesInstanceDraft(): HermesInstance {
  return {
    id: `hermes-instance-${createBrowserUuid()}`,
    name: '',
    home: ''
  }
}

export function HermesInstanceDialog({
  open,
  mode,
  instance,
  onOpenChange,
  onSave
}: HermesInstanceDialogProps): React.JSX.Element {
  const [draft, setDraft] = useState<HermesInstance>(instance)
  const [sshTargets, setSshTargets] = useState<SshTarget[]>([])
  const [sshError, setSshError] = useState<string | null>(null)
  const wasOpenRef = useRef(open)
  const syncedInstanceRef = useRef(instance)

  // Why: load the SSH targets only while the dialog is open so the connection
  // picker reflects the current target list without polling in the background.
  useEffect(() => {
    if (!open) {
      return
    }
    let cancelled = false
    void window.api.ssh
      .listTargets()
      .then((targets) => {
        if (!cancelled) {
          setSshTargets(targets as SshTarget[])
          setSshError(null)
        }
      })
      .catch((error: unknown) => {
        // Why: fail loud — surface the failure in the dialog (not just a console
        // log) so the user knows the connection list is incomplete rather than
        // mistaking the empty picker for "no SSH connections configured".
        console.error('Failed to load SSH targets for Hermes instance dialog:', error)
        if (!cancelled) {
          setSshTargets([])
          setSshError(error instanceof Error ? error.message : String(error))
        }
      })
    return () => {
      cancelled = true
    }
  }, [open])

  // Why: settings can change while the editor is open; re-seed the draft when a
  // different instance is opened rather than closing over a stale snapshot.
  if (!open) {
    wasOpenRef.current = false
  } else if (!wasOpenRef.current || syncedInstanceRef.current !== instance) {
    wasOpenRef.current = true
    syncedInstanceRef.current = instance
    setDraft({ ...instance })
  }

  const canSave = draft.name.trim().length > 0

  const saveDraft = (): void => {
    const connectionId = normalizeHermesInstanceConnectionId(draft.connectionId)
    const cliPath = draft.cliPath?.trim() ?? ''
    const next: HermesInstance = {
      id: draft.id,
      name: draft.name.trim(),
      home: draft.home.trim(),
      // Why: omit cliPath/connectionId when empty so the saved row stays
      // identical to a pre-issue-9/-12 instance (matches normalizeHermesInstances
      // serialization).
      ...(cliPath ? { cliPath } : {}),
      ...(connectionId ? { connectionId } : {})
    }
    if (!next.name) {
      return
    }
    onSave(next)
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg sm:max-w-lg" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle className="text-sm">
            {mode === 'edit'
              ? translate(
                  'auto.components.hermes.instances.HermesInstanceDialog.edit',
                  'Edit Hermes Instance'
                )
              : translate(
                  'auto.components.hermes.instances.HermesInstanceDialog.add',
                  'Add Hermes Instance'
                )}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {translate(
              'auto.components.hermes.instances.HermesInstanceDialog.description',
              'An instance points Orca at a Hermes home directory (config.yaml, plugins, sessions, cron). Leave the home empty to use the default (~/.hermes or $HERMES_HOME).'
            )}
          </DialogDescription>
        </DialogHeader>

        <div
          className="space-y-4"
          onKeyDown={(event) => {
            if (isScreenSubmitShortcut(event) && canSave) {
              event.preventDefault()
              saveDraft()
            }
          }}
        >
          <div className="space-y-2">
            <Label htmlFor="hermes-instance-name">
              {translate('auto.components.hermes.instances.HermesInstanceDialog.nameLabel', 'Name')}
            </Label>
            <Input
              id="hermes-instance-name"
              value={draft.name}
              onChange={(event) =>
                setDraft((current) => ({ ...current, name: event.target.value }))
              }
              placeholder={translate(
                'auto.components.hermes.instances.HermesInstanceDialog.namePlaceholder',
                'e.g. Personal, Work bot, Staging'
              )}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="hermes-instance-home">
              {translate(
                'auto.components.hermes.instances.HermesInstanceDialog.homeLabel',
                'Home path'
              )}
            </Label>
            <Input
              id="hermes-instance-home"
              value={draft.home}
              onChange={(event) =>
                setDraft((current) => ({ ...current, home: event.target.value }))
              }
              placeholder={translate(
                'auto.components.hermes.instances.HermesInstanceDialog.homePlaceholder',
                '~/.hermes (leave empty for the default)'
              )}
              className="font-mono text-xs"
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="hermes-instance-cli-path">
              {translate(
                'auto.components.hermes.instances.HermesInstanceDialog.cliPathLabel',
                'CLI path'
              )}
            </Label>
            <Input
              id="hermes-instance-cli-path"
              value={draft.cliPath ?? ''}
              onChange={(event) =>
                setDraft((current) => ({ ...current, cliPath: event.target.value }))
              }
              placeholder={translate(
                'auto.components.hermes.instances.HermesInstanceDialog.cliPathPlaceholder',
                'hermes (leave empty to use the one on PATH)'
              )}
              className="font-mono text-xs"
            />
            <p className="text-xs text-muted-foreground">
              {translate(
                'auto.components.hermes.instances.HermesInstanceDialog.cliPathHelp',
                "Path to this instance's Hermes CLI when it ships its own wrapper that is not on PATH (used for launching and for loading its automations)."
              )}
            </p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="hermes-instance-connection">
              {translate(
                'auto.components.hermes.instances.HermesInstanceDialog.connectionLabel',
                'SSH connection'
              )}
            </Label>
            <Select
              value={
                normalizeHermesInstanceConnectionId(draft.connectionId) ?? LOCAL_CONNECTION_VALUE
              }
              onValueChange={(value) =>
                setDraft((current) => ({
                  ...current,
                  connectionId: value === LOCAL_CONNECTION_VALUE ? null : value
                }))
              }
            >
              <SelectTrigger id="hermes-instance-connection" className="text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" side="bottom" align="start" sideOffset={4}>
                <SelectItem value={LOCAL_CONNECTION_VALUE} className="text-xs">
                  {translate(
                    'auto.components.hermes.instances.HermesInstanceDialog.connectionLocal',
                    'This computer (local)'
                  )}
                </SelectItem>
                {sshTargets.map((target) => (
                  <SelectItem key={target.id} value={target.id} className="text-xs">
                    {target.label}
                  </SelectItem>
                ))}
                {/* Why: keep a stored connection visible even if its SSH target
                    is gone, so saving doesn't silently drop the binding. */}
                {(() => {
                  const stored = normalizeHermesInstanceConnectionId(draft.connectionId)
                  if (!stored || sshTargets.some((target) => target.id === stored)) {
                    return null
                  }
                  return (
                    <SelectItem value={stored} className="text-xs">
                      {translate(
                        'auto.components.hermes.instances.HermesInstanceDialog.connectionMissing',
                        '{{value0}} (not connected)',
                        { value0: stored }
                      )}
                    </SelectItem>
                  )
                })()}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              {translate(
                'auto.components.hermes.instances.HermesInstanceDialog.connectionHelp',
                'Run this instance on an SSH connection. Local keeps it on this computer.'
              )}
            </p>
            {sshError ? (
              <p className="text-xs text-destructive">
                {translate(
                  'auto.components.hermes.instances.HermesInstanceDialog.connectionLoadError',
                  'Could not load SSH connections: {{value0}}',
                  { value0: sshError }
                )}
              </p>
            ) : null}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            {translate('auto.components.hermes.instances.HermesInstanceDialog.cancel', 'Cancel')}
          </Button>
          <Button type="button" size="sm" disabled={!canSave} onClick={saveDraft}>
            {translate('auto.components.hermes.instances.HermesInstanceDialog.save', 'Save')}
            <span className="ml-1.5 text-[10px] opacity-70">{getScreenSubmitShortcutLabel()}</span>
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
