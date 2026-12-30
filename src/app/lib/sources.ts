import type { ToolCall } from '../../shared/types'

/** One page behind a web answer, ready to show under it. */
export type WebSource = {
  url: string
  title: string
  host: string
  /** The citation number the tool wrote, so a [2] in the answer points at this row. */
  number?: number
}

const SOURCE_LINE = /^\[[^\]]+\]\s+(.+)\r?\nSource:\s*(https?:\/\/\S+)/gm

/** The unique pages returned by web_search or fetch_url, in first-seen order. */
export function webSources(tools: ToolCall[]): WebSource[] {
  const seen = new Set<string>()
  const sources: WebSource[] = []
  const webTools = new Set(['web_search', 'fetch_url'])
  for (const tool of tools) {
    if (!webTools.has(tool.name) || !tool.output || tool.status === 'error' || tool.status === 'declined') continue
    for (const match of tool.output.matchAll(SOURCE_LINE)) {
      const url = match[2].trim()
      const label = Number.parseInt(match[1].trim(), 10)
      if (seen.has(url)) continue
      let host = ''
      try {
        const parsed = new URL(url)
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue
        host = parsed.hostname.replace(/^www\./, '')
      } catch {
        continue
      }
      seen.add(url)
      sources.push({
        url,
        title: match[1].trim() || host,
        host,
        ...(Number.isFinite(label) && label > 0 ? { number: label } : {}),
      })
    }
  }
  return sources
}
