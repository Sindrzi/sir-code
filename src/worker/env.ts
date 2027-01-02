import type { ServiceRequest } from './service'

export interface Env {
  ASSETS: Fetcher
  // The local D1 database. Optional so the app can explain what is missing
  // instead of crashing.
  DB?: D1Database
  // The server-side model API key. It is read here and nowhere else, and never
  // leaves the Worker.
  OPENAI_API_KEY?: string
  // Optional override of the built-in OpenAI-compatible endpoint.
  OPENAI_BASE_URL?: string
  // Another OpenCode console to sign in to, for testing the sign-in.
  OPENCODE_CONSOLE_URL?: string
  // Another address for OpenCode's decision and audio models, for testing them.
  OPENCODE_INFERENCE_URL?: string
  // Another address for the public model catalog (models.dev), for testing it.
  MODELS_CATALOG_URL?: string
  // The desktop app's local file service, where the model's tools run. Absent
  // outside the desktop shell, and then the tools say files are out of reach.
  SIRCODE_FILES_URL?: string
  // What the app's own window and services know and no other program is told.
  // The dev server passes it in; without it /api stays closed.
  SIRCODE_LOCAL_KEY?: string
  // The cloud's own file and tool service, in place of the computer's. It must
  // heed the request's signal like fetch. Absent on the computer.
  SERVICE?: (path: string, request: ServiceRequest) => Promise<Response>
  /** The tools there are, when not all: in the cloud, and for a chat in Chat mode (chatTools.ts). */
  TOOLS?: ReadonlySet<string>
  /** Files only in the folder of this chat (shared/chatPlace.ts). */
  OWN_FILES?: string
  // What is different without a computer. Absent on one.
  CLOUD?: {
    /** The app runs in the person's phone itself, not at the service. */
    phone?: true
    /** Why an address may not be a provider's, or null. */
    refuse(address: string): string | null
    /** Whether its work was let go on purpose, because no phone was there, and not cut off. */
    paused(): boolean
    /** How often a running reply is written down, in ms. Every row written counts against the day's. */
    draftEvery: number
  }
}

/** The single local identity that owns chats, memory and settings. */
export type AppUser = {
  sub: string
  name?: string
  email?: string
  picture?: string
  email_verified?: boolean
}

export type Variables = {
  user: AppUser
  db: D1Database
}

export type AppContext = { Bindings: Env; Variables: Variables }
