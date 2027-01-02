import { useImperativeHandle, useLayoutEffect, useRef, useState, type AudioHTMLAttributes, type IframeHTMLAttributes, type ImgHTMLAttributes, type ReactNode, type Ref, type VideoHTMLAttributes } from 'react'

import { isCloudFile, readCloudFile, useShownUrl } from '../lib/cloudFiles'
import { readCloudPage } from '../lib/cloudPage'
import { saveFile } from '../lib/exportChat'
import { useToast } from './ui'

const PAGE_SANDBOX = 'allow-scripts allow-forms allow-modals allow-popups allow-pointer-lock'

// Pictures, players and downloads of a file that may be in the cloud, where the
// page cannot ask for it by its address alone. Anywhere else they are the plain ones.

export function ShownImage({ src, ...rest }: ImgHTMLAttributes<HTMLImageElement>) {
  const url = useShownUrl(src)
  return url ? <img src={url} {...rest} /> : <span role="img" aria-label={rest.alt} className={url === null ? 'block px-3 py-6 text-center text-[12px] text-faint' : 'block min-h-24 w-full animate-pulse'}>{url === null && 'This picture is no longer there.'}</span>
}

export function ShownVideo({ src, ...rest }: VideoHTMLAttributes<HTMLVideoElement>) {
  return <video src={useShownUrl(src) ?? undefined} {...rest} />
}

export function ShownAudio({ src, ...rest }: AudioHTMLAttributes<HTMLAudioElement>) {
  return <audio src={useShownUrl(src) ?? undefined} {...rest} />
}

/** A page an agent made. In the cloud its text goes into a frame without an origin (mobile/frames/page.html), so that it reaches nothing of the app. */
export function PageFrame({ src, ref, ...rest }: IframeHTMLAttributes<HTMLIFrameElement> & { src: string; ref?: Ref<HTMLIFrameElement> }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const cloud = isCloudFile(src)
  useImperativeHandle(ref, () => frame.current!)
  useLayoutEffect(() => {
    if (!cloud) return
    const page = readCloudPage(src).catch(() => '<p style="font:15px system-ui;padding:24px">This page is no longer there.</p>')
    let live = true
    const ready = ({ source, data }: MessageEvent) => {
      if (source !== frame.current?.contentWindow || !data?.ready) return
      // '*': the frame has no origin to name.
      void page.then((text) => live && frame.current?.contentWindow?.postMessage({ page: text }, '*'))
    }
    window.addEventListener('message', ready)
    return () => {
      live = false
      window.removeEventListener('message', ready)
    }
  }, [cloud, src])
  return <iframe ref={frame} {...rest} sandbox={PAGE_SANDBOX} src={cloud ? '/frames/page.html' : src} />
}

/** A link that saves a file. */
export function SaveLink({ href, name, label, className, children }: { href: string; name?: string; label?: string; className?: string; children: ReactNode }) {
  const toast = useToast()
  const [saving, setSaving] = useState(false)
  if (!isCloudFile(href)) return <a href={href} download={name ?? true} aria-label={label} title={label && 'Download'} className={className}>{children}</a>
  const save = async () => {
    setSaving(true)
    try {
      if (await saveFile(name ?? 'file', await readCloudFile(href))) toast(`Saved ${name ?? 'the file'}`)
    } catch (error) {
      toast(error instanceof Error ? error.message : 'The file could not be saved.', 'danger')
    }
    setSaving(false)
  }
  return <button type="button" disabled={saving} onClick={() => void save()} aria-label={label} title={label && 'Download'} className={className}>{children}</button>
}
