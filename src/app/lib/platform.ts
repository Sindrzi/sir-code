// What the screens may ask of the device they run on. A browser and the desktop
// app use the plain version here; the phone app sets its own before it starts.

import { worksAlone, type ApprovalMode } from '../../shared/config'
import type { PlanDecision } from '../../shared/types'
import { noComputer } from './transport'

export type KeyStore = { get(name: string): Promise<string | null>; set(name: string, value: string): Promise<void>; remove(name: string): Promise<void> }

/** What an agent in the phone itself needs of the phone. */
export type PhoneAgent = {
  /** A new worker with the agent in it (src/worker/phone/engine.ts). */
  start(): Worker
  /** What only the phone's own side can do: mobile/android, AgentPlugin.java. */
  call(what: string, options: object): Promise<unknown>
}

export type Notice = { title: string; body: string; conversationId?: string }

export type Platform = {
  phone: boolean
  keys: KeyStore
  /** Null where no agent can work without a computer or the service. */
  agent: PhoneAgent | null
  /** Null where there is no scanner. The answer is null when the person gave up. */
  scanCode: (() => Promise<string | null>) | null
  /** Biometry or the phone's PIN; on a phone without a lock, a plain question. */
  confirmPerson(reason: string): Promise<boolean>
  /** Lets the person choose where a file goes; false when they closed it. Null where a download does. */
  saveFile: ((name: string, content: Blob) => Promise<boolean>) | null
  notify(notice: Notice): Promise<void>
  /** Opens an address in the browser, not in this app. */
  openOutside(url: string): void
  /** A `sircode://` link that another app opened. */
  onLink(listener: (link: string) => void): () => void
  /** The link this start of the app is for. */
  firstLink(): Promise<string | null>
  /** A tapped notification. */
  onOpenChat(listener: (conversationId: string) => void): () => void
  /** True when the listener handled it; otherwise the app goes to the background. */
  onBack(listener: () => boolean): () => void
  /** Photos another app shared. */
  onShare(listener: (files: File[]) => void): () => void
  onActive(listener: (active: boolean) => void): () => void
}

const KEY = 'sircode.key.'
const never = () => () => {}

export const browserPlatform = (): Platform => ({
  phone: false,
  keys: {
    get: async (name) => localStorage.getItem(KEY + name),
    set: async (name, value) => localStorage.setItem(KEY + name, value),
    remove: async (name) => localStorage.removeItem(KEY + name),
  },
  agent: null,
  scanCode: null,
  confirmPerson: async (reason) => confirm(reason),
  saveFile: null,
  notify: async () => {},
  openOutside: (url) => void window.open(url, '_blank', 'noopener'),
  onLink: never,
  firstLink: async () => null,
  onOpenChat: never,
  onBack: never,
  onShare: never,
  onActive: never,
})

let current = browserPlatform()

export const platform = (): Platform => current

export function setPlatform(next: Platform): void {
  current = next
}

/** `?phone` shows the phone's screens in a browser while developing. */
export const isPhone = (): boolean => current.phone || (Boolean(import.meta.env.DEV) && new URLSearchParams(location.search).has('phone'))

/** A phone that shows a computer: what the computer decides cannot be changed here. */
export const byComputer = (): boolean => isPhone() && !noComputer()

/** A yes from a phone needs its owner: it can lie unlocked on a table. Without a computer a tool reaches no more than the chat's own files. */
export const mayApprove = async (decision: 'approve' | 'deny', tool: string): Promise<boolean> =>
  decision === 'deny' || !byComputer() || current.confirmPerson(`Allow ${tool} on your computer?`)

/** Guarded and Auto mode are a yes to tools to come, so they need the owner as well. */
export const mayUseMode = async (mode: ApprovalMode | PlanDecision): Promise<boolean> =>
  !worksAlone(mode) || !byComputer() || current.confirmPerson(mode === 'all' ? 'Let Sir Code do everything without asking?' : 'Let Sir Code run tools without asking?')

/** What a phone says instead of trying what the computer refuses it. */
export const ON_COMPUTER = 'This can only be changed on your computer.'
