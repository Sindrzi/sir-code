// Formats long texts beside the window, so that one that takes too long can be
// ended (formatPool.ts) without the window standing still.

import { formatText, type How } from './formatText'

export type Job = { id: number; text: string; how: How; most: number }
/** `tree` is JSON: reading it is quicker than taking over the objects. Null when there is nothing the window could draw. */
export type Done = { id: number; tree: string | null }

const scope = self as unknown as { onmessage: (event: MessageEvent<Job>) => void; postMessage: (message: Done | 'ready') => void }

scope.onmessage = ({ data: { id, text, how, most } }) => {
  let tree: string | null = null
  try {
    tree = JSON.stringify(formatText(text, how, most))
  } catch {
    // Too large, too deep or a text the parser fails on: it is shown as it is.
  }
  scope.postMessage({ id, tree })
}
scope.postMessage('ready')
