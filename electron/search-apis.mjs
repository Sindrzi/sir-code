// The search APIs of this computer (src/shared/tools/searchApis.mjs). Their
// keys live in the system's key manager (keyStore.mjs), or, where there is
// none, in the settings file in the desktop app's user-data folder; never in a
// chat message or the web app's storage.

import { readFile } from 'node:fs/promises'

import { keyRef } from '../src/shared/keyStore.ts'
import { createSearchApis as overStore } from '../src/shared/tools/searchApis.mjs'
import { dropDrafts, writeWhole } from './wholeFile.mjs'

export function createSearchApis({ filePath, ...options }) {
  if (!filePath) throw new Error('Search APIs need a settings file path.')
  const store = {
    read: () =>
      readFile(filePath, 'utf8').catch((error) => {
        if (error?.code === 'ENOENT') return null
        throw error
      }),
    write: (text) => writeWhole(filePath, text),
    tidy: () => dropDrafts(filePath),
  }
  return overStore({ store, keyRef, ...options })
}
