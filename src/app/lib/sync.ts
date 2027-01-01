import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { desktop, type SyncStatus } from './desktop'

/** What went wrong, without the name of the channel that Electron puts before it. */
export const reason = (error: unknown) => (error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '') : 'That did not work.')

/** The sync as the desktop app reports it; undefined while it is not known, null where there is none. */
export function useSync(): SyncStatus | null | undefined {
  const [status, setStatus] = useState<SyncStatus | null | undefined>(() => (desktop()?.sync ? undefined : null))
  useEffect(() => {
    const sync = desktop()?.sync
    if (!sync) return
    sync.act<SyncStatus>('status').then(setStatus, () => setStatus(null))
    return sync.onChange(setStatus)
  }, [])
  return status
}

/** Reads the chats again when a round brought something. */
export function useSyncedChats() {
  const client = useQueryClient()
  useEffect(() => {
    let seen: number | null = null
    return desktop()?.sync?.onChange(({ changes }) => {
      if (changes === seen || (seen === null && changes === 0)) return
      seen = changes
      for (const key of ['conversations', 'conversation', 'projects', 'search']) void client.invalidateQueries({ queryKey: [key] })
    })
  }, [client])
}
