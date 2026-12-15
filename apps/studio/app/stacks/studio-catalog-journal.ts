import { createBrowserJournalStore } from '@tamesystems/rondo-stacks'

type BrowserJournalStore = NonNullable<ReturnType<typeof createBrowserJournalStore>>

export type StudioCatalogJournal =
  | { readonly ok: true; readonly store: BrowserJournalStore }
  | { readonly ok: false; readonly message: string }

/** Resolves the durable IndexedDB journal used by Studio catalog publish/rollback claims. */
export function resolveStudioCatalogJournal(): StudioCatalogJournal {
  const store = createBrowserJournalStore('studio-catalog')
  if (store === undefined) {
    return {
      ok: false,
      message:
        'Durable browser storage is unavailable, so Studio cannot safely publish or roll back because uncertain work would be lost on reload. Enable site storage or use a supported browser. Nothing was sent to JD Edwards.',
    }
  }
  return { ok: true, store }
}
