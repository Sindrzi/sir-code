// The phone's side of src/app/lib/platform.ts.

import { App } from '@capacitor/app'
import { Capacitor, registerPlugin } from '@capacitor/core'
import { LocalNotifications } from '@capacitor/local-notifications'

import type { Platform } from '../../src/app/lib/platform'
import { scanCode } from './scan'

type SharedFile = { path: string; type: string }

/** android/app/src/main/java/app/sircode/mobile/PhonePlugin.java */
type PhonePlugin = {
  getKey(options: { name: string }): Promise<{ value?: string }>
  setKey(options: { name: string; value: string }): Promise<void>
  removeKey(options: { name: string }): Promise<void>
  confirmPerson(options: { reason: string }): Promise<{ answer: 'yes' | 'no' | 'unlocked' }>
  /** `data` is in base64. */
  saveFile(options: { name: string; type: string; data: string }): Promise<{ saved: boolean }>
  setDark(options: { dark: boolean }): Promise<void>
  addListener(event: 'share', listener: (event: { files: SharedFile[]; missed: number }) => void): Promise<unknown>
}

const Phone = registerPlugin<PhonePlugin>('Phone')
/** AgentPlugin.java, and all that the agent in the phone may ask of it. */
const Agent = registerPlugin<Record<string, (options: object) => Promise<unknown>>>('Agent')
const ASKED = ['webOpen', 'webRead', 'webClose', 'copyStart', 'copySums', 'copyRead', 'copyPut', 'copyClear']
const CHANNEL = 'chats'

/** Events for whoever listens now. What comes before anybody does waits for the first one. */
function events<T>() {
  const listeners = new Set<(value: T) => void>()
  const waiting: T[] = []
  return {
    emit: (value: T) => void (listeners.size ? listeners.forEach((listener) => listener(value)) : waiting.push(value)),
    on: (listener: (value: T) => void) => {
      listeners.add(listener)
      waiting.splice(0).forEach(listener)
      return () => void listeners.delete(listener)
    },
  }
}

/** One notification per chat: a newer one takes the older one's place. */
const noticeId = (text: string) => [...text].reduce((hash, char) => (Math.imul(hash, 31) + char.charCodeAt(0)) | 0, 7)

const base64 = (content: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(content)
  })

async function readShared({ path, type }: SharedFile, index: number): Promise<File> {
  const blob = await (await fetch(Capacitor.convertFileSrc(path))).blob()
  const ending = type.slice('image/'.length).replace('jpeg', 'jpg').replace(/\W.*$/, '')
  return new File([blob], `photo-${Date.now().toString(36)}-${index + 1}.${ending}`, { type })
}

export function nativePlatform(): Platform {
  const chats = events<string>()
  const shares = events<File[]>()
  const links = events<string>()
  const active = new Set<(active: boolean) => void>()
  const back: (() => boolean)[] = []
  const onBack: Platform['onBack'] = (listener) => {
    back.push(listener)
    return () => void back.splice(back.indexOf(listener), 1)
  }

  // The latest listener is the one on top of the screen, so it goes first.
  void App.addListener('backButton', () => {
    if (!back.slice().reverse().some((listener) => listener())) void App.minimizeApp()
  })
  void App.addListener('appUrlOpen', ({ url }) => links.emit(url))
  void App.addListener('appStateChange', ({ isActive }) => {
    active.forEach((listener) => listener(isActive))
    if (isActive) void LocalNotifications.removeAllDeliveredNotifications()
  })
  void LocalNotifications.createChannel({ id: CHANNEL, name: 'Chats', description: 'A chat has finished or needs you', importance: 4, visibility: 0 })
  void LocalNotifications.addListener('localNotificationActionPerformed', ({ notification }) => {
    const id: unknown = notification.extra?.conversationId
    if (typeof id === 'string' && /^[\w-]+$/.test(id)) chats.emit(id)
  })
  void Phone.addListener('share', async ({ files, missed }) => {
    const read = await Promise.allSettled(files.map(readShared))
    const good = read.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []))
    if (good.length) shares.emit(good)
    if (missed || good.length < files.length) alert('Some of the shared photos could not be added. Up to 10 at once, 25 MB each and 60 MB together.')
  })

  const theme = () => void Phone.setDark({ dark: document.documentElement.dataset.theme === 'dark' })
  new MutationObserver(theme).observe(document.documentElement, { attributeFilter: ['data-theme'] })
  theme()

  let askedForNotices = false
  return {
    phone: true,
    keys: {
      get: async (name) => (await Phone.getKey({ name })).value ?? null,
      set: (name, value) => Phone.setKey({ name, value }),
      remove: (name) => Phone.removeKey({ name }),
    },
    agent: {
      start: () => new Worker(new URL('./engine.ts', import.meta.url), { type: 'module' }),
      call: async (what, options) => {
        if (!ASKED.includes(what)) throw new Error('The phone does not know that.')
        return Agent[what]!(options)
      },
    },
    scanCode: () => scanCode(onBack),
    confirmPerson: async (reason) => {
      const { answer } = await Phone.confirmPerson({ reason })
      return answer === 'unlocked' ? confirm(reason) : answer === 'yes'
    },
    saveFile: async (name, content) => (await Phone.saveFile({ name, type: content.type.split(';')[0]! || 'application/octet-stream', data: await base64(content) })).saved,
    notify: async ({ title, body, conversationId }) => {
      if ((await LocalNotifications.checkPermissions()).display !== 'granted') return
      await LocalNotifications.schedule({
        notifications: [
          {
            id: noticeId(conversationId ?? title),
            title,
            body,
            channelId: CHANNEL,
            // Otherwise the plugin opens Android's page for exact alarms.
            isExactNotification: false,
            extra: { conversationId },
          },
        ],
      })
    },
    // The web view hands every foreign address to the phone's browser.
    openOutside: (url) => void window.open(url, '_blank'),
    onLink: links.on,
    firstLink: async () => (await App.getLaunchUrl())?.url ?? null,
    onOpenChat: (listener) => {
      // The chats are on screen for the first time: the moment to ask, because
      // Android does not show the question once the app is in the background.
      if (!askedForNotices) {
        askedForNotices = true
        void LocalNotifications.requestPermissions()
      }
      return chats.on(listener)
    },
    onBack,
    onShare: shares.on,
    onActive: (listener) => {
      active.add(listener)
      return () => void active.delete(listener)
    },
  }
}
