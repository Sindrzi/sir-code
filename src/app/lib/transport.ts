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

/** Every request from the screens goes through here. */
export const send = (path: string, request?: TransportRequest): Promise<Response> => current.send(path, request)

/** Waits for a connection that comes back by itself. False at once when there is none. */
export const reconnected = async (signal?: AbortSignal): Promise<boolean> => (await current.ready?.(signal)) ?? false
