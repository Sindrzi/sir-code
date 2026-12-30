// From the text of a message to the tree that is drawn: Markdown, formulas and
// colours. It touches nothing of a page, so it runs in markdownWorker.ts, and
// for short texts in the window itself.

import ReactMarkdown from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import rehypeKatex from 'rehype-katex'
import remarkBreaks from 'remark-breaks'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import type { PluggableList } from 'unified'

/** Text and elements of a page, as `hast` names them. */
export type Node = { type?: string; value?: string; url?: string; tagName?: string; properties?: Record<string, unknown>; children?: Node[]; position?: unknown; align?: unknown }

const BARE_FILE = /(?:[a-z]:[\\/][^\s<>"'`]+|file:\/\/[^\s<>"'`]+)/gi
const INLINE_FILE = /^(?:[a-z]:[\\/][^\s<>"'`]+|file:\/\/[^\s<>"'`]+|\.{0,2}\/?[\w .@()+-]+\/[\w ./@()+-]+\.[a-z0-9]{1,10})$/i

/** Turns a bare Windows or file:// path in a reply into a file link. */
function remarkFilePaths() {
  return (tree: Node) => {
    const walk = (node: Node) => {
      if (!node.children) return
      const children: Node[] = []
      for (const child of node.children) {
        if (child.type === 'inlineCode' && typeof child.value === 'string' && INLINE_FILE.test(child.value)) {
          children.push({ type: 'link', url: child.value, children: [child] })
          continue
        }
        if (['link', 'linkReference', 'image', 'imageReference', 'code', 'inlineCode', 'html', 'math', 'inlineMath', 'definition'].includes(child.type ?? '')) {
          children.push(child)
          continue
        }
        if (child.type === 'text' && typeof child.value === 'string') {
          let at = 0
          for (const match of child.value.matchAll(BARE_FILE)) {
            const index = match.index ?? 0
            if (index > at) children.push({ type: 'text', value: child.value.slice(at, index) })
            let path = match[0]
            let tail = ''
            const punctuation = /[.,;:!?]+$/.exec(path)?.[0] ?? ''
            if (punctuation) {
              path = path.slice(0, -punctuation.length)
              tail = punctuation
            }
            children.push({ type: 'link', url: path, children: [{ type: 'text', value: path }] })
            if (tail) children.push({ type: 'text', value: tail })
            at = index + match[0].length
          }
          if (at && at < child.value.length) children.push({ type: 'text', value: child.value.slice(at) })
          if (!at) children.push(child)
          else continue
        } else {
          walk(child)
          children.push(child)
        }
      }
      node.children = children
    }
    walk(tree)
  }
}

/**
 * \( … \) and \[ … \] mean the same as $ … $ and $$ … $$, and people type the
 * backslash form as often as the dollar one. Only fenced code is left alone:
 * math delimiters inside it must stay literal.
 */
function normalizeMath(text: string): string {
  if (!text.includes('\\(') && !text.includes('\\[')) return text
  let fence: string | null = null
  return text
    .split('\n')
    .map((line) => {
      const start = line.trimStart()
      if (start.startsWith('```') || start.startsWith('~~~')) {
        const marker = start.slice(0, 3)
        if (fence === null) fence = marker
        else if (marker === fence) fence = null
        return line
      }
      if (fence) return line
      return line
        .replace(/\\\[/g, () => '$$')
        .replace(/\\\]/g, () => '$$')
        .replace(/\\\(/g, () => '$')
        .replace(/\\\)/g, () => '$')
    })
    .join('\n')
}

const katex: PluggableList[number] = [rehypeKatex, { throwOnError: false, strict: false, errorColor: 'var(--color-danger)', output: 'html' }]

/** What is drawn: the blocks of a text, after which of them each slice ends, and how many parts each slice has. */
export type Tree = { children: Node[]; slices: number[]; sizes: number[]; parts: number }

export type How = {
  /** Single newlines are line breaks, for messages people typed. */
  breaks: boolean
  /** Code gets its colours: once a reply is complete. */
  colours: boolean
}

/** The tree is larger than the window can draw. */
export class TooLarge extends Error {}

/** Each row of a table is drawn as wide as its first, so a short text can ask for very many cells. They are counted before they exist. */
const countCells = (most: number) => () => (tree: Node) => {
  let cells = 0
  const walk = (node: Node) => {
    if (node.type === 'table') cells += (node.children?.length ?? 0) * (node.children?.[0]?.children?.length ?? 0)
    if (cells > most) throw new TooLarge()
    for (const child of node.children ?? []) walk(child)
  }
  walk(tree)
}

const DEEPEST = 400
/** A block that is drawn in one piece, such as a table, has at most this many parts. */
const MOST_IN_BLOCK = 65_000
/** A part of a formula takes about twice as long as one of a table, so a block has at most this many of those. */
const MOST_IN_FORMULAS = 22_000
/** One formula. No ordinary one comes near it, and a chat can hold many such large ones. */
const MOST_IN_FORMULA = 12_000
/** Blocks are drawn together until they have this many. */
const SLICE = 3_000
/** What the app draws around a block of code and a link counts too. */
const EXTRA: Record<string, number> = { pre: 12, a: 4 }

/**
 * Takes away what is not drawn and cuts the blocks into slices the window can
 * draw one after the other. Stops at a tree with more than `most` parts, or
 * with a block that is too large or too deep.
 */
function slim(root: Node, most: number): Tree {
  const slices: number[] = []
  const sizes: number[] = []
  let parts = 0
  let sliced = 0
  for (const [at, block] of (root.children ?? []).entries()) {
    const before = parts
    let formulas = 0
    let formula = 0
    const open: [Node, number, boolean][] = [[block, 0, false]]
    for (let next = open.pop(); next; next = open.pop()) {
      const [node, depth, within] = next
      const classes = node.properties?.className
      const begins = !within && Array.isArray(classes) && classes.includes('katex')
      if (begins) formula = 0
      parts += 1 + (EXTRA[node.tagName ?? ''] ?? 0)
      if (begins || within) {
        formulas++
        formula++
      }
      if (parts > most || parts - before > MOST_IN_BLOCK || formulas > MOST_IN_FORMULAS || formula > MOST_IN_FORMULA || depth > DEEPEST) throw new TooLarge()
      delete node.position
      for (const child of node.children ?? []) open.push([child, depth + 1, begins || within])
    }
    if (parts - sliced >= SLICE || at === root.children!.length - 1) {
      slices.push(at + 1)
      sizes.push(parts - sliced)
      sliced = parts
    }
  }
  return { children: root.children ?? [], slices, sizes, parts }
}

/** Formats a text. It takes as long as it takes, and throws when there is more than `most` parts to draw. */
export function formatText(text: string, { breaks, colours }: How, most: number): Tree {
  let tree: Node = { type: 'root', children: [] }
  const take = () => (found: Node) => {
    tree = found
    return { type: 'root', children: [] }
  }
  const remark = [remarkFilePaths, remarkGfm, remarkMath, ...(breaks ? [remarkBreaks] : []), countCells(most)] as PluggableList
  const rehype = [katex, ...(colours ? [[rehypeHighlight, { detect: false, ignoreMissing: true }]] : []), take] as PluggableList
  // The component is a plain function. Its last plugin hands the tree over, so nothing is left for it to draw.
  ReactMarkdown({ children: normalizeMath(text), remarkPlugins: remark, rehypePlugins: rehype })
  return slim(tree, most)
}
