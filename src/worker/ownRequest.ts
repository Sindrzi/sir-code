/** A request the app makes to itself. A web view keeps `origin` for itself and leaves it out, so there it is put back. */
export function ownRequest(origin: string, path: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers)
  headers.set('origin', origin)
  const request = new Request(`${origin}${path}`, { ...init, headers })
  if (!request.headers.has('origin')) Object.defineProperty(request, 'headers', { value: headers })
  return request
}
