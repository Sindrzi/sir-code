// Computer Use, running in the desktop process.
//
// The tool descriptions and schemas live in src/worker/computerUseTools.ts,
// generated from electron/computer-use/tools.ts. This module loads the bundled
// implementation and turns its result into the same shape as every other
// tool (text plus optional pictures). The native work is done by the PowerShell
// bridge and the agent-cursor daemon, both copied into electron/computer-use.

import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const bundle = path.join(here, 'computer-use', 'plugin.mjs')
const MAX_IMAGE = 3_800_000

export const COMPUTER_USE_TOOL_NAMES = [
  'windows',
  'screenshot',
  'ocr',
  'keyboard',
  'mouse',
  'script',
  'explore',
  'macros',
  'verify',
  'write',
  'user_click',
  'ui',
  'mode',
]

let loaded = null

async function tools() {
  if (!loaded) loaded = await import(pathToFileURL(bundle).href)
  return loaded.makeTools()
}

const windowLine = (window) =>
  `- id ${window?.id ?? '?'} "${window?.title ?? ''}" (${window?.process ?? '?'}, pid ${window?.pid ?? '?'})`

async function normalize(result) {
  if (typeof result === 'string') return { output: result }
  if (!result || typeof result !== 'object') return { output: 'Done.' }
  const text = []
  const content = result.content
  if (typeof content === 'string') text.push(content)
  else if (Array.isArray(content)) {
    for (const part of content) {
      if (part && typeof part.text === 'string') text.push(part.text)
    }
  }
  const images = []
  const file = typeof result.metadata?.path === 'string' ? result.metadata.path : ''
  if (file && /\.(png|jpe?g|webp)$/i.test(file)) {
    try {
      const bytes = await readFile(file)
      if (bytes.length <= MAX_IMAGE) {
        const mime = /\.png$/i.test(file) ? 'image/png' : /\.webp$/i.test(file) ? 'image/webp' : 'image/jpeg'
        images.push({ name: path.basename(file), dataUrl: `data:${mime};base64,${bytes.toString('base64')}` })
      } else {
        text.push(`(The screenshot is ${(bytes.length / 1024 / 1024).toFixed(1)} MB, over the 3.8 MB limit; take it with a smaller scale.)`)
      }
    } catch {
      /* a missing temporary screenshot leaves the text result intact */
    }
  }
  return { output: text.join('\n') || 'Done.', ...(images.length ? { images } : {}) }
}

/** Runs one computer_use_* tool; the prefix is removed by the caller. */
export async function runComputerUse(name, input) {
  if (process.platform !== 'win32') {
    throw new Error('Computer Use is only available on Windows.')
  }
  const available = await tools()
  const tool = available.find((entry) => entry.name === name)
  if (!tool) throw new Error(`There is no Computer Use tool called ${name}.`)
  try {
    return await normalize(await tool.execute(input ?? {}, {}))
  } catch (error) {
    const candidates = Array.isArray(error?.candidates) ? error.candidates : []
    const suffix = candidates.length ? `\nCandidates:\n${candidates.map(windowLine).join('\n')}` : ''
    throw new Error(`${error?.message ?? 'Computer Use failed.'}${suffix}`)
  }
}
