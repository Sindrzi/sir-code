// How the screens reach Sir Code. They know only this, so the way there can
// change (this computer, a relay, another address) without touching them.

export type TransportRequest = { method?: string; headers?: Record<string, string>; body?: string | Blob; signal?: AbortSignal; /** Goes on when the page is left. Only on this computer. */ keepalive?: boolean }

/**
 * `path` starts with "/" and leaves out "/api". A stream is the response's body,
 * and stopping is the request's signal.
 */
export type Transport = {
  /** `cloud`: the agent works at the Sir Code service, and no computer has a say. */
  kind: 'local' | 'relay' | 'direct' | 'cloud'
  send(path: string, request?: TransportRequest): Promise<Response>
  /** A file of the agent in the cloud, by the address the service gave it. Only there. */
  file?(path: string): Promise<Response>
  /**
   * After a lost connection: true once requests can leave again, false when that
   * will not happen or `signal` stops the wait. Missing when nothing reconnects.
   */
  ready?(signal?: AbortSignal): Promise<boolean>
}
