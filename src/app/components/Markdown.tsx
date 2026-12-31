import { Check, Copy } from 'lucide-react'
import { Component, memo, useEffect, useMemo, useState, type ComponentPropsWithoutRef, type ReactNode } from 'react'
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown'

import { cx } from '../lib/cx'
import type { Node, Tree } from '../lib/formatText'
import { drawnNow, inTurn, type Place } from '../lib/shownFormat'
import { standing } from '../lib/standing'
import { formatted, stood, useFormat } from '../lib/useFormat'
import { Chart, parseChart } from './Chart'
import { Embeds, FileEmbed } from './FileEmbed'
import { FileLink, filePathFromHref, PathText } from './FileLink'
import { isMentionLink, mentionFromLink, MentionChip } from './MentionChip'

// Messages are Markdown with LaTeX in it ($x^2$, $$\int_0^1$$). Links open in
// a new tab and never carry a referrer; raw HTML is not rendered (react-markdown
// default), so model output cannot inject markup; images are shown as their alt
// text rather than fetched from wherever the model pointed. Math is rendered by
// KaTeX, code is coloured once the reply is complete, tables sit in a scroll
// container, and a `chart` block becomes a drawn chart. The formatting itself is
// in lib/formatText.ts; long texts wait for a worker (lib/formatPool.ts).

function textOf(node: Node | undefined): string {
  if (!node) return ''
  if (node.type === 'text') return node.value ?? ''
  return (node.children ?? []).map(textOf).join('')
}

function languageOf(node: Node | undefined): string | null {
  const className = node?.properties?.className
  const classes = Array.isArray(className) ? className.map(String) : typeof className === 'string' ? className.split(/\s+/) : []
  const found = classes.find((name) => name.startsWith('language-'))
  return found ? found.slice('language-'.length) : null
}

function CodeBlock({ node, children, ...rest }: ComponentPropsWithoutRef<'pre'> & { node?: Node }) {
  const [copied, setCopied] = useState(false)
  const language = languageOf(node?.children?.[0])
  const source = textOf(node)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(source.replace(/\n$/, ''))
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      /* clipboard unavailable */
    }
  }

  // A `chart` block is data, not code: draw it instead of showing its JSON.
  if (language === 'chart') {
    const spec = parseChart(source)
    if (spec) return <Chart spec={spec} />
  }

  return (
    <div className="group relative">
      <pre {...rest}>{children}</pre>
      <span className="pointer-events-none absolute left-3.5 top-2.5 text-[10.5px] font-medium uppercase tracking-[0.08em] text-white/35">
        {language ?? 'code'}
      </span>
      <button
        type="button"
        onClick={copy}
        aria-label={copied ? 'Copied' : 'Copy code'}
        className="absolute right-2 top-2 grid size-7 place-items-center rounded-[8px] bg-white/10 text-white/70 opacity-0 transition-[opacity,background-color] hover:bg-white/20 hover:text-white focus-visible:opacity-100 group-hover:opacity-100 [&_svg]:size-3.5"
      >
        {copied ? <Check /> : <Copy />}
      </button>
    </div>
  )
}

// A Windows drive path (C:/…) is not a URL protocol, but react-markdown's
// default transform would drop it; file links must keep their target.
const urlTransform = (value: string) => (value.startsWith(FILE_LINK) || filePathFromHref(value) || isMentionLink(value) ? value : defaultUrlTransform(value))

/** The same name as in lib/formatText.ts, which would bring the whole parser along. */
const FILE_LINK = 'sircode-file:'
/** A path that was found in the text itself. */
function foundPath(href: string | undefined) {
  const [, kind, look, text] = /^sircode-file:(sure|maybe):(code|text):(.*)$/.exec(href ?? '') ?? []
  try {
    return text ? { text: decodeURIComponent(text), sure: kind === 'sure', code: look === 'code' } : null
  } catch {
    return null
  }
}

/** An @path: the file, and what was written in its place when nothing is there. */
function shownFile(href: string | undefined) {
  const [, file, written] = /^sircode-file:embed:([^:]*):([^:]*)$/.exec(href ?? '') ?? []
  try {
    return file ? { file: decodeURIComponent(file), written: decodeURIComponent(written) } : null
  } catch {
    return null
  }
}

const components: Components = {
  pre: CodeBlock as Components['pre'],
  // Tables scroll on their own instead of stretching the message.
  table: (({ children }: { children?: ReactNode }) => (
    <div className="table-wrap">
      <table>{children}</table>
    </div>
  )) as Components['table'],
  img: ({ alt }: { alt?: string }) => <span className="text-muted">{alt ? `[${alt}]` : '[image]'}</span>,
  a: ({ href, children }: { href?: string; children?: ReactNode }) => {
    const mention = isMentionLink(href) ? mentionFromLink(href) : null
    if (mention) return <MentionChip kind={mention.kind} target={mention.ref} label={typeof children === 'string' ? children : String(children)} />
    const shown = shownFile(href)
    if (shown) return <FileEmbed {...shown} />
    const found = foundPath(href)
    if (found) return <PathText text={found.text} sure={found.sure} code={found.code} whole={found.code} plain={found.sure ? undefined : children} />
    // A linked file opens in the sidebar; a web address opens in a new tab.
    const file = filePathFromHref(href)
    if (file) return <FileLink path={file}>{children}</FileLink>
    const safe = href && /^(https?:|mailto:)/i.test(href) ? href : undefined
    return safe ? (
      <a href={safe} target="_blank" rel="noopener noreferrer nofollow">
        {children}
      </a>
    ) : (
      <span>{children}</span>
    )
  },
}

/** What stands where the format would be, when a text takes too long or is too large to draw. */
function AsText({ text, notice }: { text: string; notice: boolean }) {
  useEffect(formatted, [notice])
  return (
    <>
      <p className={cx('whitespace-pre-wrap break-words', !notice && 'format-wait')}>{text}</p>
      {notice && <p className="mt-2 text-[12.5px] text-muted">Shown as plain text, because formatting it would take too long.</p>}
    </>
  )
}

/** Blocks that are ready to draw. The parser gets nothing to read; it gives them the elements of this app. */
const Blocks = memo(function Blocks({ blocks }: { blocks: Node[] }) {
  return (
    <ReactMarkdown rehypePlugins={[() => () => ({ type: 'root', children: blocks }) as never]} components={components} urlTransform={urlTransform}>
      {''}
    </ReactMarkdown>
  )
})

/** Around a text whose height may change. */
class Still extends Component<{ place: Place; children: ReactNode }> {
  getSnapshotBeforeUpdate() {
    const { element, live } = this.props.place
    // The end of a reply that is arriving moves away from what is being read, and in an unfolded card the beginning stays.
    return !live && element?.hasAttribute('data-quote-message') ? standing(element) : null
  }
  componentDidUpdate(_: unknown, __: unknown, settle: (() => void) | null) {
    settle?.()
  }
  render() {
    return this.props.children
  }
}

/** Draws a text slice by slice, in turn with the others on the page, so that the window can answer in between. Once all of it stands, a reply that goes on is drawn as a whole. */
function Drawn({ tree, place, text, notice }: { tree: Tree; place: Place; text: string; notice: boolean }) {
  const { children, slices, sizes } = tree
  const [shown, setShown] = useState(() => (typeof document === 'undefined' || stood.has(tree) ? Infinity : drawnNow.add(sizes[0] ?? 0) ? 1 : 0))
  const parts = useMemo(() => slices.map((end, at) => children.slice(slices[at - 1] ?? 0, end)), [children, slices])
  useEffect(() => {
    if (shown === Infinity) return
    if (shown >= slices.length) return setShown(Infinity)
    return inTurn(place, sizes[shown]!, () => setShown(shown + 1))
  }, [shown, slices, sizes, place])
  useEffect(formatted, [shown, tree])
  return <Still place={place}>{shown ? parts.slice(0, shown).map((blocks, at) => <Blocks key={at} blocks={blocks} />) : <AsText text={text} notice={notice} />}</Still>
}

/**
 * A reply that is still arriving can hold anything, including a formula the
 * model is halfway through writing. If rendering ever throws, the message falls
 * back to the text it was given instead of taking the page down; the guard
 * retries as soon as more text arrives.
 */
class Guard extends Component<{ resetKey: string; fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidUpdate(previous: { resetKey: string }) {
    if (this.state.failed && previous.resetKey !== this.props.resetKey) this.setState({ failed: false })
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}

/** Chrome takes seconds to find the distances between very many of these in the font of the app. */
const BACKSLASHES = '\\'.repeat(2_000)

export const Markdown = memo(function Markdown({
  children,
  className,
  streaming,
  breaks,
  quoteSource,
  embeds,
}: {
  children: string
  className?: string
  /** Text is still arriving: keep the caret, tolerate half-written Markdown. */
  streaming?: boolean
  /** Treat single newlines as line breaks, for messages people typed. */
  breaks?: boolean
  /** Marks this text as quotable with the selection toolbar. */
  quoteSource?: 'user' | 'assistant'
  /** An @path shows its file, as it does in every reply. */
  embeds?: boolean
}) {
  const { outcome, notice, place } = useFormat(children, { breaks: Boolean(breaks), colours: !streaming }, Boolean(streaming))
  return (
    <div ref={(element) => {
        if (element) place.element = element
      }} className={className} style={children.includes(BACKSLASHES) ? { fontKerning: 'none' } : undefined} aria-busy={streaming || undefined} data-quote-message={quoteSource}>
      <Embeds.Provider value={embeds ?? quoteSource === 'assistant'}>
      <Still place={place}>
        {outcome ? (
          <Guard resetKey={children} fallback={<AsText text={children} notice />}>
            <Drawn tree={outcome} place={place} text={children} notice={notice} />
          </Guard>
        ) : (
          <AsText text={children} notice={notice} />
        )}
      </Still>
      </Embeds.Provider>
    </div>
  )
})
