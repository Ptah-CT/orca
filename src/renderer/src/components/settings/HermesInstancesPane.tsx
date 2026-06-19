import { useEffect, useState } from 'react'
import { Plus } from 'lucide-react'
import type { GlobalSettings, HermesInstance } from '../../../../shared/types'
import type { SshTarget } from '../../../../shared/ssh-types'
import {
  createHermesInstanceDraft,
  HermesInstanceDialog
} from '@/components/hermes-instances/HermesInstanceDialog'
import { useAppStore } from '../../store'
import { Button } from '../ui/button'
import { Label } from '../ui/label'
import { useConfirmationDialog } from '@/components/confirmation-dialog'
import { translate } from '@/i18n/i18n'
import { HermesInstancesList } from './HermesInstancesList'

type HermesInstancesPaneProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

type EditorState = { mode: 'add' | 'edit'; instance: HermesInstance } | null

// Why: settings can change between opening the editor and saving (another window
// edits the list), so always re-read the latest list from the store before
// writing rather than closing over a stale snapshot.
function getLatestHermesInstances(): HermesInstance[] {
  return useAppStore.getState().settings?.hermesInstances ?? []
}

export function HermesInstancesPane({
  settings,
  updateSettings
}: HermesInstancesPaneProps): React.JSX.Element {
  const instances = settings.hermesInstances ?? []
  const activeInstanceId = settings.activeHermesInstanceId ?? null
  const confirm = useConfirmationDialog()
  const [editor, setEditor] = useState<EditorState>(null)
  const [connectionLabels, setConnectionLabels] = useState<Record<string, string>>({})
  const [connectionError, setConnectionError] = useState<string | null>(null)

  // Why: resolve each instance's connectionId to its SSH target label for
  // display. Targets are listed once on mount; the list is small and rarely
  // changes while the settings pane is open.
  useEffect(() => {
    let cancelled = false
    void window.api.ssh
      .listTargets()
      .then((targets) => {
        if (cancelled) {
          return
        }
        const labels: Record<string, string> = {}
        for (const target of targets as SshTarget[]) {
          labels[target.id] = target.label
        }
        setConnectionLabels(labels)
        setConnectionError(null)
      })
      .catch((error: unknown) => {
        // Why: fail loud — surface the failure in the pane (not just a console
        // log) so bound instances showing "(not connected)" are explained by a
        // visible load error rather than mistaken for a real disconnection.
        console.error('Failed to load SSH targets for Hermes instances pane:', error)
        if (!cancelled) {
          setConnectionLabels({})
          setConnectionError(error instanceof Error ? error.message : String(error))
        }
      })
    return () => {
      cancelled = true
    }
  }, [])

  const saveInstance = (next: HermesInstance): void => {
    const latest = getLatestHermesInstances()
    const isEdit = latest.some((instance) => instance.id === next.id)
    const nextList = isEdit
      ? latest.map((instance) => (instance.id === next.id ? next : instance))
      : [...latest, next]
    updateSettings({ hermesInstances: nextList })
  }

  const activateInstance = (instance: HermesInstance): void => {
    // Toggle off when re-selecting the active instance → fall back to default.
    updateSettings({
      activeHermesInstanceId: activeInstanceId === instance.id ? null : instance.id
    })
  }

  const removeInstance = async (instance: HermesInstance): Promise<void> => {
    const confirmed = await confirm({
      title: translate(
        'auto.components.settings.HermesInstancesPane.deleteTitle',
        'Delete “{{value0}}”?',
        { value0: instance.name || 'Untitled instance' }
      ),
      description: translate(
        'auto.components.settings.HermesInstancesPane.deleteDescription',
        'This Hermes instance will be removed from your saved list. If it was active, Orca falls back to the default home.'
      ),
      confirmLabel: translate(
        'auto.components.settings.HermesInstancesPane.deleteConfirm',
        'Delete'
      ),
      confirmVariant: 'destructive'
    })
    if (!confirmed) {
      return
    }
    const latest = getLatestHermesInstances()
    updateSettings({
      hermesInstances: latest.filter((current) => current.id !== instance.id)
    })
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3 py-2">
        <div className="space-y-1">
          <Label>
            {translate('auto.components.settings.HermesInstancesPane.title', 'Hermes Instances')}
          </Label>
          <p className="text-xs text-muted-foreground">
            {translate(
              'auto.components.settings.HermesInstancesPane.description',
              'Each instance points Orca at a Hermes home directory. The active instance drives the status hook, session scanner, and automations. No active instance keeps the default (~/.hermes or $HERMES_HOME).'
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setEditor({ mode: 'add', instance: createHermesInstanceDraft() })}
          >
            <Plus />
            {translate('auto.components.settings.HermesInstancesPane.addInstance', 'Add Instance')}
          </Button>
        </div>
      </div>

      {connectionError ? (
        <p className="text-xs text-destructive">
          {translate(
            'auto.components.settings.HermesInstancesPane.connectionLoadError',
            'Could not load SSH connections: {{value0}}. Bound instances may show as not connected.',
            { value0: connectionError }
          )}
        </p>
      ) : null}

      <HermesInstancesList
        instances={instances}
        activeInstanceId={activeInstanceId}
        connectionLabels={connectionLabels}
        onActivate={activateInstance}
        onEdit={(instance) => setEditor({ mode: 'edit', instance })}
        onRemove={(instance) => void removeInstance(instance)}
      />

      {editor !== null ? (
        <HermesInstanceDialog
          open
          mode={editor.mode}
          instance={editor.instance}
          onOpenChange={(open) => !open && setEditor(null)}
          onSave={saveInstance}
        />
      ) : null}
    </div>
  )
}
