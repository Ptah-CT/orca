import { Check, Pencil, Trash2 } from 'lucide-react'
import type { HermesInstance } from '../../../../shared/types'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'

function HermesInstanceActiveToggle({
  active,
  label,
  onActivate
}: {
  active: boolean
  label: string
  onActivate: () => void
}): React.JSX.Element {
  // Why: single-select "active instance" — clicking the active row again clears
  // the selection so Orca falls back to the default home without deleting.
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      aria-label={label}
      onClick={onActivate}
      className={cn(
        'relative inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-full border transition-colors',
        active
          ? 'border-foreground bg-foreground text-background'
          : 'border-muted-foreground/40 bg-background text-transparent hover:border-foreground/60'
      )}
    >
      <Check className="h-3 w-3" />
    </button>
  )
}

function HermesInstanceRow({
  instance,
  active,
  connectionLabel,
  onActivate,
  onEdit,
  onRemove
}: {
  instance: HermesInstance
  active: boolean
  connectionLabel: string | null
  onActivate: (instance: HermesInstance) => void
  onEdit: (instance: HermesInstance) => void
  onRemove: (instance: HermesInstance) => void
}): React.JSX.Element {
  const untitled = translate(
    'auto.components.settings.HermesInstancesList.untitled',
    'Untitled instance'
  )
  const displayName = instance.name || untitled
  const homeLabel =
    instance.home ||
    translate('auto.components.settings.HermesInstancesList.defaultHome', 'Default (~/.hermes)')
  return (
    <div
      className={cn(
        'flex items-center gap-3 rounded-md border border-border/60 bg-background px-3 py-2 shadow-xs',
        active && 'border-foreground/40'
      )}
    >
      <HermesInstanceActiveToggle
        active={active}
        label={translate(
          'auto.components.settings.HermesInstancesList.activateAria',
          'Make {{value0}} the active Hermes instance',
          { value0: displayName }
        )}
        onActivate={() => onActivate(instance)}
      />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <div className="truncate text-sm font-medium">{displayName}</div>
          {active ? (
            <Badge variant="outline" className="gap-1.5">
              {translate('auto.components.settings.HermesInstancesList.activeBadge', 'Active')}
            </Badge>
          ) : null}
        </div>
        <div className="truncate font-mono text-xs text-foreground/70">{homeLabel}</div>
        {connectionLabel ? (
          <div className="truncate text-xs text-muted-foreground">{connectionLabel}</div>
        ) : null}
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={translate(
          'auto.components.settings.HermesInstancesList.editAria',
          'Edit {{value0}}',
          { value0: displayName }
        )}
        onClick={() => onEdit(instance)}
      >
        <Pencil />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={translate(
          'auto.components.settings.HermesInstancesList.removeAria',
          'Remove {{value0}}',
          { value0: displayName }
        )}
        onClick={() => onRemove(instance)}
        className="text-muted-foreground hover:text-destructive"
      >
        <Trash2 />
      </Button>
    </div>
  )
}

export function HermesInstancesList({
  instances,
  activeInstanceId,
  connectionLabels,
  onActivate,
  onEdit,
  onRemove
}: {
  instances: HermesInstance[]
  activeInstanceId: string | null
  /** Map of SshTarget id → display label, for showing the bound connection. */
  connectionLabels: Record<string, string>
  onActivate: (instance: HermesInstance) => void
  onEdit: (instance: HermesInstance) => void
  onRemove: (instance: HermesInstance) => void
}): React.JSX.Element {
  return (
    <div className="overflow-hidden rounded-lg border border-border/50 bg-muted/20">
      {instances.length === 0 ? (
        <div className="px-3 py-6 text-sm text-muted-foreground">
          {translate(
            'auto.components.settings.HermesInstancesList.empty',
            'No Hermes instances yet. Orca uses the default home (~/.hermes or $HERMES_HOME).'
          )}
        </div>
      ) : (
        <div className="max-h-[60vh] space-y-2 overflow-y-auto p-2 scrollbar-sleek">
          {instances.map((instance) => (
            <HermesInstanceRow
              key={instance.id}
              instance={instance}
              active={instance.id === activeInstanceId}
              connectionLabel={
                instance.connectionId
                  ? connectionLabels[instance.connectionId]
                    ? translate(
                        'auto.components.settings.HermesInstancesList.connection',
                        'SSH: {{value0}}',
                        { value0: connectionLabels[instance.connectionId] }
                      )
                    : translate(
                        'auto.components.settings.HermesInstancesList.connectionMissing',
                        'SSH: {{value0}} (not connected)',
                        { value0: instance.connectionId }
                      )
                  : null
              }
              onActivate={onActivate}
              onEdit={onEdit}
              onRemove={onRemove}
            />
          ))}
        </div>
      )}
    </div>
  )
}
