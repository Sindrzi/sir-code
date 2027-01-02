// The only way to the service that keeps the files and runs the tools: on the
// computer the desktop app's local service, in the cloud its own (env.SERVICE).

import type { Env } from './env'

export type ServiceEnv = Pick<Env, 'SIRCODE_FILES_URL' | 'SIRCODE_LOCAL_KEY' | 'SERVICE' | 'CLOUD' | 'TOOLS' | 'OWN_FILES'>
/** `json` is sent as such, `body` as it is; with either, the method is POST unless given. */
export type ServiceRequest = { method?: 'GET' | 'POST'; json?: unknown; body?: BodyInit; headers?: Record<string, string>; signal?: AbortSignal }

export const serviceUrl = (env: ServiceEnv): string => (env.SIRCODE_FILES_URL || 'http://127.0.0.1:4319').replace(/\/$/, '')

export const serviceHeaders = (env: ServiceEnv): Record<string, string> => ({ 'x-sircode-key': env.SIRCODE_LOCAL_KEY ?? '' })

/** What works on files for a chat, and so has to know when it may use only its own. */
const ON_FILES = /^\/(?:tool|binary|attach|mentions|resolve|tasks\/start)$/

/** Throws like fetch when nothing answers. */
export async function callService(env: ServiceEnv, path: string, request: ServiceRequest = {}): Promise<Response> {
  const { body, headers, signal } = request
  const json = env.OWN_FILES !== undefined && ON_FILES.test(path) ? { ...(request.json as object), own: env.OWN_FILES } : request.json
  const method = request.method ?? (json === undefined && body === undefined ? 'GET' : 'POST')
  if (env.SERVICE) {
    signal?.throwIfAborted()
    return env.SERVICE(path, { ...request, method })
  }
  return fetch(`${serviceUrl(env)}${path}`, {
    method,
    headers: { ...(json === undefined ? {} : { 'content-type': 'application/json' }), ...headers, ...serviceHeaders(env) },
    body: json === undefined ? body : JSON.stringify(json),
    signal,
  })
}

/** Opens a folder for the tools. False when it does not exist, null when the desktop app does not answer. */
export async function openFolder(env: ServiceEnv, folder: string, signal = AbortSignal.timeout(10_000)): Promise<boolean | null> {
  try {
    const response = await callService(env, '/workspace', {
      json: { folder },
      signal,
    })
    const { open } = (await response.json()) as { open?: unknown }
    return typeof open === 'boolean' ? open : null
  } catch {
    return null
  }
}
