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

import { pathPieces, replaceEmbeds, wholePath } from '../../shared/pathText'

/** Text and elements of a page, as `hast` names them. */
export type Node = { type?: string; value?: string; url?: string; tagName?: string; properties?: Record<string, unknown>; children?: Node[]; position?: unknown; align?: unknown }

/** A link to a file, with how it is drawn; Markdown.tsx reads it. */
export const FILE_LINK = 'sircode-file:'
const fileLink = (text: string, kind: 'sure' | 'maybe', look: 'code' | 'text', children: Node[]): Node => ({
  type: 'link',
  url: `${FILE_LINK}${kind}:${look}:${encodeURIComponent(text.replace(/[\uD800-\uDFFF]/gu, '\uFFFD'))}`,
  children,
})

const cutPaths = (value: string, make: (text: string, kind: 'sure' | 'maybe') => Node): Node[] | null => {
  const pieces = pathPieces(value)
  return pieces.some((piece) => piece.path) ? pieces.map((piece) => (piece.path ? make(piece.text, piece.path) : { type: 'text', value: piece.text })) : null
}

const LEFT_ALONE = ['link', 'linkReference', 'image', 'imageReference', 'code', 'inlineCode', 'html', 'math', 'inlineMath', 'definition']
/** Each @path as a link that Markdown.tsx draws as the file. What was written goes along, for when nothing is there. */
const markEmbeds = (text: string) =>
  replaceEmbeds(text, (file, written) => {
    const part = (value: string) => encodeURIComponent(value.replace(/[\uD800-\uDFFF]/gu, '\uFFFD')).replace(/[()'*!~_]/g, (char) => `%${char.charCodeAt(0).toString(16)}`)
    return `[&#64;](${FILE_LINK}embed:${part(file)}:${part(written)})`
  })

/** Turns the paths in a text into file links. */
function remarkFilePaths() {
  return (tree: Node) => {
    const walk = (node: Node) => {
      if (!node.children) return
      node.children = node.children.flatMap((child): Node[] => {
        if (child.type === 'inlineCode' && typeof child.value === 'string') {
          const kind = wholePath(child.value)
          return kind ? [fileLink(child.value, kind, 'code', [child])] : [child]
        }
        if (LEFT_ALONE.includes(child.type ?? '')) return [child]
        if (child.type === 'text' && typeof child.value === 'string') return cutPaths(child.value, (text, kind) => fileLink(text, kind, 'text', [{ type: 'text', value: text }])) ?? [child]
        walk(child)
        return [child]
      })
    }
    walk(tree)
  }
}

/** The same in a block of plain text. Code in a language keeps its colours instead. */
function rehypeFilePaths() {
  return (tree: Node) => {
    const walk = (node: Node) => {
      for (const child of node.children ?? []) {
        if (child.tagName !== 'pre') {
          walk(child)
          continue
        }
        const code = child.children?.[0]
        const classes = Array.isArray(code?.properties?.className) ? code.properties.className.map(String) : []
        const language = classes.find((name) => name.startsWith('language-'))?.slice('language-'.length)
        if (!code || (language && !/^(?:text|txt|plain|plaintext|path|paths)$/i.test(language))) continue
        code.children = (code.children ?? []).flatMap((part) =>
          part.type === 'text' && typeof part.value === 'string'
            ? (cutPaths(part.value, (text, kind) => ({ type: 'element', tagName: 'a', properties: { href: fileLink(text, kind, 'text', []).url }, children: [{ type: 'text', value: text }] })) ?? [part])
            : [part],
        )
      }
    }
    walk(tree)
  }
}

/**
 * Markdown takes the backslash out of `C:\Users\Ada\.config` and ends a link at the
 * first space of its address. Paths are written so that neither happens.
 */
function keepPaths(text: string): string {
  if (!text.includes('\\') && !text.includes('](')) return text
  let fence: string | null = null
  let math = false
  return text
    .split('\n')
    .map((line) => {
      const mark = /^\s*(```|~~~)/.exec(line)?.[1]
      if (mark && (fence === null || fence === mark)) {
        fence = fence === null ? mark : null
        return line
      }
      if (fence) return line
      const wasMath = math
      if ((line.split('$$').length - 1) % 2) math = !math
      return line
        .split(/(`+[^`]*`+)/)
        .map((part, at) => {
          if (at % 2) return part
          const linked = part.replace(/\]\(((?:[^()<>\n]|\([^()\n]*\))+)\)/g, (whole, address: string) =>
            /[\s()]/.test(address) && !/^\s*(?!file:|[a-z]:[\\/])[a-z][a-z0-9+.-]*:/i.test(address) && !/\s(?:"[^"]*"|'[^']*')\s*$/.test(address) ? `](<${address.trim()}>)` : whole,
          )
          if (wasMath || line.includes('$')) return linked
          return linked
            .replace(/(?<![\p{L}\p{N}])[a-z]:\\[^\n<>"|?*]*/giu, (path) => path.replace(/\\(?=[!-/:-@[-`{-~])/g, '\\\\'))
            .replace(/(?<![\\\w])\\\\(?=[\w.-]+\\)/g, '\\\\\\\\')
        })
        .join('')
    })
    .join('\n')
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
  const rehype = [rehypeFilePaths, katex, ...(colours ? [[rehypeHighlight, { detect: false, ignoreMissing: true }]] : []), take] as PluggableList
  // The component is a plain function. Its last plugin hands the tree over, so nothing is left for it to draw.
  ReactMarkdown({ children: keepPaths(markEmbeds(normalizeMath(text))), remarkPlugins: remark, rehypePlugins: rehype })
  return slim(tree, most)
}
