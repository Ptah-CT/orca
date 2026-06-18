export type WorkItemPromptDelivery = 'draft' | 'submit-after-ready'

/** Decide how a work-item's linked context is delivered on launch. An explicit
 *  caller arg always wins; otherwise the global "submit prompt on launch"
 *  setting decides between sending it as the first turn or leaving a draft. */
export function resolveWorkItemPromptDelivery(
  args: { promptDelivery?: WorkItemPromptDelivery },
  settings: { submitWorkItemPromptOnLaunch?: boolean } | null | undefined
): WorkItemPromptDelivery {
  if (args.promptDelivery) {
    return args.promptDelivery
  }
  return settings?.submitWorkItemPromptOnLaunch === false ? 'draft' : 'submit-after-ready'
}
