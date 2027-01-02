// How the screens reach Sir Code. They know only this, so the way there can
// change (this computer, a relay, another address) without touching them.

export type TransportRequest = { method?: string; headers?: Record<string, string>; body?: string | Blob; signal?: AbortSignal; /** Goes on when the page is left. Only on this computer. */ keepalive?: boolean }

/**
 * `path` starts with "/" and leaves out "/api". A stream is the response's body,
 * and stopping is the request's signal.
 */
export type Transport = {
  /** Without a computer: `cloud` is the agent at the Sir Code service, `phone` the one in this phone itself. */
  kind: 'local' | 'relay' | 'direct' | 'cloud' | 'phone'
  send(path: string, request?: TransportRequest): Promise<Response>
  /** A file of an agent without a computer, by the address it gave it, or with a PUT one more. Only there. */
  file?(path: string, request?: TransportRequest): Promise<Response>
  /**
   * After a lost connection: true once requests can leave again, false when that
   * will not happen or `signal` stops the wait. Missing when nothing reconnects.
   */
  ready?(signal?: AbortSignal): Promise<boolean>
}
