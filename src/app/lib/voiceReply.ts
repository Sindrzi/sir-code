// Which sentences of a chat to read aloud. Fed with the running turn and the
// saved messages each time they change, it answers with what is new to say:
// the streaming reply sentence by sentence, and whole replies that arrive on
// their own when background work wakes the chat.

import type { Message } from '../../shared/types'
import type { Turn } from './turn'
import { createSpeechChunker, type Piece } from './voiceText'

export type ReadableTurn = Pick<Turn, 'key' | 'assistantMessageId' | 'text' | 'activity' | 'tools' | 'status'>

export type Reading = {
  say: Piece[]
  replying: boolean
  /** The person stopped the reply: what is queued should not be read either. */
  stopped: boolean
  /** The agent changed how it speaks; load the settings before the next sentence. */
  settingsChanged: boolean
}

/** A direction reaches the running reply within about a second; until then it still writes the old answer. */
const STEER_MS = 1_500

export function createReplyReader(language: string, now: () => number = Date.now) {
  const startedAt = now()
  const read = new Set<string>()
  let first = true
  let quietUntil = 0
  // How far the last reply was read. A lost connection joins the same reply
  // again under a new key and replays it from its beginning.
  let last: { messageId: string; text: string; notes: number } | null = null
  let current: { key: string; messageId: string | null; text: string; notes: number; tuned: number; chunker: ReturnType<typeof createSpeechChunker> } | null = null

  const notesOf = (turn: ReadableTurn) => turn.activity.filter((step) => step.kind === 'note' && !step.notice)
  const tunedOf = (turn: ReadableTurn) => turn.tools.filter((tool) => tool.name === 'voice_settings' && tool.status !== 'running' && tool.status !== 'pending').length

  return {
    /** The person talked over the reply. */
    interrupted() {
      if (current) quietUntil = now() + STEER_MS
    },
    observe(turn: ReadableTurn | null, messages: Message[]): Reading {
      const result: Reading = { say: [], replying: false, stopped: false, settingsChanged: false }
      const replies = messages.filter((message) => message.role === 'assistant')
      if (first) for (const message of replies) read.add(message.id)

      if (current && turn?.key !== current.key) {
        const { messageId, chunker, text, notes } = current
        const saved = replies.find((message) => message.id === messageId)
        if (saved?.interrupted) result.stopped = true
        else if (quietUntil <= now()) result.say.push(...chunker.update(saved?.content ?? text, true))
        else result.say.push(...chunker.close())
        if (messageId) {
          read.add(messageId)
          last = { messageId, text, notes }
        }
        current = null
        quietUntil = 0
      }

      if (turn && turn.status !== 'error') {
        result.replying = true
        const notes = notesOf(turn)
        if (!current) {
          current = { key: turn.key, messageId: turn.assistantMessageId, text: '', notes: first ? notes.length : 0, tuned: first ? tunedOf(turn) : 0, chunker: createSpeechChunker(language) }
          if (first) {
            current.text = turn.text
            current.chunker.skip(turn.text)
          }
        }
        current.messageId ??= turn.assistantMessageId
        if (last && last.messageId === current.messageId) {
          const { text, notes: heard } = last
          if (notes.length < heard || (notes.length === heard && turn.text.length < text.length && text.startsWith(turn.text))) {
            current.notes = notes.length
            current.text = turn.text
            current.tuned = tunedOf(turn)
            return result
          }
          if (notes.length === heard) current.chunker.skip(text)
          current.notes = heard
          current.text = notes.length === heard ? text : ''
          last = null
        }
        const quiet = quietUntil > now()
        if (notes.length > current.notes) {
          // The text became commentary on the work: finish saying it. What is
          // left of the text may already hold the first words after it.
          const fresh = notes.slice(current.notes).map((step) => (step as { text: string }).text)
          let kept = 0
          while (kept < turn.text.length && turn.text[kept] === current.text[kept]) kept++
          const heardFrom = (from: number) => current!.text.slice(from).trim()
          while (kept > 0 && !fresh[0].startsWith(heardFrom(kept))) kept--
          const heard = heardFrom(kept)
          if (fresh[0].startsWith(heard)) {
            const said = current.chunker.update(current.text.trimEnd() + fresh.shift()!.slice(heard.length), true)
            if (!quiet) result.say.push(...said)
          } else {
            // Another draft: the one heard so far was taken back in between.
            quietUntil = 0
            result.say.push(...current.chunker.close())
          }
          for (const whole of fresh) result.say.push(...createSpeechChunker(language).update(whole, true))
          current.chunker.skip(turn.text.slice(0, kept))
          current.text = turn.text.slice(0, kept)
          current.notes = notes.length
        }
        if (turn.text.length < current.text.length) quietUntil = 0
        if (quietUntil > now()) {
          result.say.push(...current.chunker.close())
          current.chunker.skip(turn.text)
        } else result.say.push(...current.chunker.update(turn.text))
        current.text = turn.text
        const tuned = tunedOf(turn)
        if (tuned > current.tuned) {
          current.tuned = tuned
          result.settingsChanged = true
        }
      } else if (current) result.say.push(...current.chunker.close())

      for (const message of replies) {
        if (read.has(message.id) || message.id === current?.messageId || !message.content.trim()) continue
        read.add(message.id)
        if (message.createdAt >= startedAt && !message.interrupted) result.say.push(...createSpeechChunker(language).update(message.content, true))
      }
      first = false
      return result
    },
  }
}
