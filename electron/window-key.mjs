// Puts the local key on what the app's own window asks its server. The page
// itself never sees the key, so nothing shown in the window can read it.

import { KEY_HEADER } from './local-key.mjs'

export const APP_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173']

/** The request's headers, with the key only from the app's page to its own /api. */
export function keyedHeaders({ url, initiatorOrigin }, headers, key) {
  const clean = Object.fromEntries(Object.entries(headers).filter(([name]) => name.toLowerCase() !== KEY_HEADER))
  if (!URL.canParse(url)) return clean
  const { origin, pathname } = new URL(url)
  const own = APP_ORIGINS.includes(origin) && initiatorOrigin === origin && pathname.startsWith('/api/')
  return own ? { ...clean, [KEY_HEADER]: key } : clean
}

/** Starts doing that for a session. */
export const keySession = (session, key) =>
  session.webRequest.onBeforeSendHeaders({ urls: APP_ORIGINS.map((origin) => `${origin}/api/*`) }, (details, callback) =>
    callback({ requestHeaders: keyedHeaders({ url: details.url, initiatorOrigin: details.initiatorOrigin ?? '' }, details.requestHeaders, key) }),
  )
