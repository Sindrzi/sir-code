// The files of a chat in the cloud. Each is asked for with the account's token,
// which no <img> or link can send, so the page shows and saves copies of them.

import { useEffect, useState } from 'react'

import { fileKind } from '../../shared/fileKinds'
import type { EmbeddedFile } from './desktop'
import { sendFile } from './transport'

type Found = { path: string; name: string; bytes: number; mediaType: string; url: string; error?: string }

export const isCloudFile = (url: string | null | undefined): url is string => typeof url === 'string' && url.startsWith('/files/')

export async function readCloudFile(url: string): Promise<Blob> {
  const response = await sendFile(url)
  if (!response.ok) throw new Error(response.status === 404 ? 'That file is no longer there.' : 'That file could not be read.')
  return response.blob()
}

/** What a path in a chat is, or null. */
export async function findCloudFile(chat: string, path: string): Promise<EmbeddedFile | null> {
  const response = await sendFile(`/find?${new URLSearchParams({ chat, path })}`)
  const found = (await response.json()) as Found
  return !response.ok || found.error ? null : { path: found.path, size: found.bytes, kind: fileKind(found.path), url: found.url, plan: null }
}

// Every address made here holds its file in memory until nobody shows it.
type Copy = { users: number; address: Promise<string> }
const copies = new Map<string, Copy>()
const LINGERS = 30_000

function take(url: string): Copy {
  const copy = copies.get(url) ?? { users: 0, address: readCloudFile(url).then((blob) => URL.createObjectURL(blob)) }
  copy.users++
  copies.set(url, copy)
  return copy
}
function leave(url: string, copy: Copy) {
  copy.users--
  setTimeout(() => {
    if (copy.users > 0 || copies.get(url) !== copy) return
    copies.delete(url)
    copy.address.then(URL.revokeObjectURL, () => {})
  }, LINGERS)
}

/** An address the page can show; the same one for a file that is not in the cloud. Undefined until it is here, null when it cannot be had. */
export function useShownUrl(url: string | undefined | null): string | null | undefined {
  const cloud = isCloudFile(url) ? url : null
  const [shown, setShown] = useState<{ url: string; address: string | null }>()
  useEffect(() => {
    if (!cloud) return
    let live = true
    const copy = take(cloud)
    copy.address.then(
      (address) => live && setShown({ url: cloud, address }),
      () => live && setShown({ url: cloud, address: null }),
    )
    return () => {
      live = false
      leave(cloud, copy)
    }
  }, [cloud])
  if (!cloud) return url ?? undefined
  return shown?.url === cloud ? shown.address : undefined
}
