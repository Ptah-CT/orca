import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from './settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getHermesInstancesPaneSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.hermes.instances.search.title', 'Hermes Instances'),
    description: translate(
      'auto.components.settings.hermes.instances.search.description',
      'Define Hermes instances by name and home path, and pick the active one Orca operates against.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.hermes.instances.search.hermes',
        'hermes'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.hermes.instances.search.instance',
        'instance'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.hermes.instances.search.instances',
        'instances'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.hermes.instances.search.profile',
        'profile'
      ),
      ...translateSearchKeyword('auto.components.settings.hermes.instances.search.home', 'home'),
      ...translateSearchKeyword('auto.components.settings.hermes.instances.search.path', 'path'),
      ...translateSearchKeyword(
        'auto.components.settings.hermes.instances.search.gateway',
        'gateway'
      ),
      ...translateSearchKeyword('auto.components.settings.hermes.instances.search.agent', 'agent'),
      ...translateSearchKeyword(
        'auto.components.settings.hermes.instances.search.automations',
        'automations'
      )
    ]
  }
])
