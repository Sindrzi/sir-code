// A page an agent made in the cloud, put together as one text: no address leads
// to the chat's files, so the styles, scripts and pictures it names beside it go into it.

import { readCloudFile } from './cloudFiles'

const MOST_FILES = 40
const MOST_BYTES = 15 * 1024 * 1024

const asDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(new Error('That file could not be read.'))
    reader.readAsDataURL(blob)
  })

/** Where a name in a page leads, when that is another file of the same chat. */
export function besideIt(page: string, name: string): string | null {
  if (!name || /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(name)) return null
  const [, , root] = page.split('/')
  const from = page.split('?')[0]!
  try {
    // A leading slash means the top of the chat's files, as on a server.
    const { pathname } = new URL(name.startsWith('/') ? `/files/${root}${name}` : name, `https://x${from}`)
    return pathname.startsWith(`/files/${root}/`) ? pathname : null
  } catch {
    return null
  }
}

export async function readCloudPage(url: string, read: (url: string) => Promise<Blob> = readCloudFile): Promise<string> {
  const page = new DOMParser().parseFromString(await (await read(url)).text(), 'text/html')
  let files = 0
  let bytes = 0
  const kept = new Map<string, Promise<Blob | null>>()
  const get = (at: string) => {
    const known = kept.get(at)
    if (known) return known
    if (++files > MOST_FILES) return Promise.resolve(null)
    const asked = read(at).then(
      (blob) => ((bytes += blob.size) > MOST_BYTES ? null : blob),
      () => null,
    )
    kept.set(at, asked)
    return asked
  }
  const data = async (from: string, name: string) => {
    const at = besideIt(from, name)
    const blob = at && (await get(at))
    return blob ? asDataUrl(blob) : null
  }
  const styled = async (css: string, from: string) => {
    const names = [...new Set([...css.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g)].map((match) => match[2]!))]
    const found = new Map(await Promise.all(names.map(async (name) => [name, await data(from, name)] as const)))
    return css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (whole, _quote, name: string) => (found.get(name) ? `url("${found.get(name)}")` : whole))
  }

  await Promise.all([
    ...[...page.querySelectorAll('link[rel~="stylesheet"][href]')].map(async (link) => {
      const at = besideIt(url, link.getAttribute('href')!)
      const blob = at && (await get(at))
      if (!blob) return
      const style = page.createElement('style')
      style.textContent = await styled(await blob.text(), at)
      const media = link.getAttribute('media')
      if (media) style.setAttribute('media', media)
      link.replaceWith(style)
    }),
    ...[...page.querySelectorAll('style')].map(async (style) => void (style.textContent = await styled(style.textContent ?? '', url))),
    ...[...page.querySelectorAll('script[src]')].map(async (script) => {
      const at = besideIt(url, script.getAttribute('src')!)
      const blob = at && (await get(at))
      if (!blob) return
      // As an address it keeps its place in the order, also with defer.
      script.setAttribute('src', await asDataUrl(blob.slice(0, blob.size, 'text/javascript')))
    }),
    ...[...page.querySelectorAll('img[src], audio[src], video[src], source[src], video[poster]')].map(async (element) => {
      for (const name of ['src', 'poster']) {
        const value = element.getAttribute(name)
        const found = value && (await data(url, value))
        if (found) element.setAttribute(name, found)
      }
    }),
  ])
  return `<!doctype html>\n${page.documentElement.outerHTML}`
}
