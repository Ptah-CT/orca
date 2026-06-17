import { useRef, useState } from 'react'
import type { HermesInstance } from '../../../../shared/types'
import { createBrowserUuid } from '@/lib/browser-uuid'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { getScreenSubmitShortcutLabel, isScreenSubmitShortcut } from '@/lib/screen-submit-shortcut'
import { translate } from '@/i18n/i18n'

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
  const wasOpenRef = useRef(open)
  const syncedInstanceRef = useRef(instance)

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
    const next: HermesInstance = {
      id: draft.id,
      name: draft.name.trim(),
      home: draft.home.trim()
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
