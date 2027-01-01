import { localKey } from './localKey'
import type { Transport, TransportRequest } from '../../shared/transport'

/** The server this page came from. */
export const localTransport = (): Transport => ({
  kind: 'local',
  send: (path, request) => {
    const key = localKey()
    return fetch(`/api${path}`, { credentials: 'same-origin', ...request, headers: { ...request?.headers, ...(key ? { 'x-sircode-key': key } : {}) } })
  },
})

let current = localTransport()

export const setTransport = (next: Transport): void => {
  current = next
}

/** The agent works in the cloud, for the phone's own account. */
export const inCloud = (): boolean => current.kind === 'cloud'

/** How long to wait between two looks: every one is a request the service has only so many of. */
export const between = (ms: number): number => (inCloud() ? Math.max(ms * 3, 8_000) : ms)

/** Every request from the screens goes through here. */
export const send = (path: string, request?: TransportRequest): Promise<Response> => current.send(path, request)

/** See Transport.file. */
export const sendFile = (path: string): Promise<Response> => current.file?.(path) ?? Promise.reject(new Error('There are no such files here.'))

/** Waits for a connection that comes back by itself. False at once when there is none. */
export const reconnected = async (signal?: AbortSignal): Promise<boolean> => (await current.ready?.(signal)) ?? false
