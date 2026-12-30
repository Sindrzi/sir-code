import { afterEach, expect, test } from 'bun:test'

import { cancel, checkAgain, dictate, dictationIn, dropNote, finish, noteIn, openBox, record, sendWaits, sentFrom, spokenIn, uncheckedIn, type Dictation } from '../src/app/lib/dictations'
import { dropWordsOf, setWords, wordsFor } from '../src/app/lib/returnedWords'
import { compactMentions } from '../src/shared/mentions'

const settle = async (ms = 0) => {
  for (let i = 0; i < 30; i++) await Promise.resolve()
  await Bun.sleep(ms)
  for (let i = 0; i < 30; i++) await Promise.resolve()
}

/** What the message box of a chat does, without a page: typing goes to the draft, and a selection is kept. */
class Field extends EventTarget {
  selectionStart = 0
  selectionEnd = 0
  value = ''
  blurred = 0
  chat: string
  constructor(chat: string) {
    super()
    this.chat = chat
    this.value = compactMentions(wordsFor(chat))
    this.setSelectionRange(this.value.length, this.value.length)
  }
  setSelectionRange(start: number, end: number) {
    ;[this.selectionStart, this.selectionEnd] = [start, end]
  }
  focus() {}
  blur() {
    this.blurred++
    this.dispatchEvent(new Event('compositionend'))
  }
  type(text: string, start = this.selectionStart, end = this.selectionEnd) {
    this.value = this.value.slice(0, start) + text + this.value.slice(end)
    this.setSelectionRange(start + text.length, start + text.length)
    setWords(this.chat, this.value)
  }
}

let ids = 0
const closing: (() => void)[] = []
afterEach(() => {
  for (const close of closing.splice(0)) close()
  dropWordsOf(() => true)
})

const open = (chat: string) => {
  const field = new Field(chat)
  let sends = 0
  const close = openBox(chat, field as unknown as HTMLTextAreaElement, (start, end, text) => field.type(text, start, end), () => sends++)
  closing.push(close)
  return { field, close, sends: () => sends }
}

type Request = { answer(text: string): Promise<void>; fail(): Promise<void>; aborted(): boolean }
const requests: Request[] = []
let readied = 0
const last = () => requests[requests.length - 1]!
/** Speaks in a chat; a frame is 20 ms, but nobody waits for it. */
async function speak(chat: string) {
  dictate(chat)
  const { id } = dictationIn(chat)!
  let frame: (samples: Float32Array, level: number) => void = () => {}
  let stopped = false
  await record(id, () => ({ listen: 'pl', liveText: true }), {
    open: async (onFrame) => {
      frame = onFrame
      return { stop: () => void (stopped = true) }
    },
    ready: () => void readied++,
    transcribe: (_audio, _language, signal) =>
      new Promise((resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
        requests.push({ answer: (text) => (resolve({ text }), settle()), fail: () => (reject(new Error('No connection')), settle()), aborted: () => Boolean(signal?.aborted) })
      }),
  })
  const sound = async (seconds: number, loud: boolean) => {
    for (let i = 0; i < seconds * 50; i++) frame(new Float32Array(320), loud && i % 15 > 1 ? 0.1 : 0.004)
    await settle()
  }
  await sound(0.4, false)
  return { id, now: () => dictationIn(chat) as Dictation, say: (seconds: number) => sound(seconds, true), stopped: () => stopped }
}
const shown = (one: Dictation | undefined) => one && `${one.draft.slice(0, one.place.start)}{${one.live.settled}${one.live.provisional}}${one.draft.slice(one.place.end)}`
const newChat = (draft = '') => {
  const chat = `chat-${++ids}`
  setWords(chat, draft)
  return chat
}

test('what listens is made ready as soon as the microphone opens', async () => {
  const before = readied
  await speak(newChat())
  expect(readied).toBe(before + 1)
})

test('words spoken while another chat is opened stay in their own draft, at their place', async () => {
  const [a, b] = [newChat('Plan: na dziś'), newChat('inny')]
  const first = open(a)
  first.field.setSelectionRange(5, 5)
  const spoken = await speak(a)
  await spoken.say(1.2)
  await last().answer('Może')
  first.close()
  expect(spoken.stopped()).toBe(true)
  const second = open(b)
  await settle()
  second.field.type(' tekst')
  expect(dictationIn(b)).toBeUndefined()
  await last().answer('Morze')
  expect(wordsFor(a)).toBe('Plan: Morze na dziś')
  expect(wordsFor(b)).toBe('inny tekst')
  expect(second.field.value).toBe('inny tekst')
  expect(dictationIn(a)).toBeUndefined()
})

test('when that check fails the shown words stay there, and the chat says so', async () => {
  const [a, b] = [newChat(), newChat()]
  const first = open(a)
  const spoken = await speak(a)
  await spoken.say(1.2)
  await last().answer('Może')
  first.close()
  open(b)
  await settle()
  await last().fail()
  expect(wordsFor(a)).toBe('Może')
  expect(uncheckedIn(a)).toHaveLength(1)
  expect(uncheckedIn(b)).toHaveLength(0)
})

test('back in the chat while the check runs, the words are there once', async () => {
  const [a, b] = [newChat('x'), newChat()]
  const first = open(a)
  const spoken = await speak(a)
  await spoken.say(1.2)
  await last().answer('Może')
  first.close()
  const second = open(b)
  second.close()
  const back = open(a)
  await settle()
  expect(shown(spoken.now())).toBe('x{Może}')
  await last().answer('Morze')
  expect(back.field.value).toBe('x Morze')
  expect(wordsFor(a)).toBe('x Morze')
})

test('a chat that was deleted meanwhile gets nothing back', async () => {
  const a = newChat('x')
  open(a)
  const spoken = await speak(a)
  await spoken.say(1.2)
  void finish(spoken.id, false)
  await settle()
  dropWordsOf((chat) => chat === a)
  await last().answer('Morze').catch(() => {})
  expect(wordsFor(a)).toBe('')
})

test('the final words wait for a word the keyboard is still composing', async () => {
  const a = newChat('a  b')
  const { field } = open(a)
  field.setSelectionRange(2, 2)
  const spoken = await speak(a)
  await spoken.say(1.2)
  field.dispatchEvent(new Event('compositionstart'))
  field.type('に')
  void finish(spoken.id, false)
  await settle()
  await last().answer('MOWA')
  field.dispatchEvent(new Event('compositionupdate'))
  field.type('ほ')
  await settle(60)
  expect(field.value).toBe('a にほ b')
  field.dispatchEvent(new Event('compositionend'))
  await settle(80)
  expect(field.value).toBe('a MOWA にほ b')
  expect(field.blurred).toBe(0)
})

test('a composition that never ends does not keep the words out', async () => {
  const a = newChat('')
  const { field } = open(a)
  const spoken = await speak(a)
  await spoken.say(1.2)
  field.dispatchEvent(new Event('compositionstart'))
  field.type('ab')
  void finish(spoken.id, false)
  await settle()
  await last().answer('Morze')
  await settle(1700)
  expect(field.value).toBe('Morze ab')
})

test('a second check replaces the dictated words, not the first ones like them', async () => {
  const a = newChat('Kotek i ')
  const { field } = open(a)
  const spoken = await speak(a)
  await spoken.say(1.2)
  await last().answer('Kot')
  void finish(spoken.id, false)
  await settle()
  await last().fail()
  expect(field.value).toBe('Kotek i Kot')
  field.type('Mój ', 0, 0)
  field.type('!', field.value.length, field.value.length)
  void checkAgain(spoken.id)
  await settle()
  await last().answer('Kod')
  expect(field.value).toBe('Mój Kotek i Kod!')
  expect(uncheckedIn(a)).toHaveLength(0)
})

test('dictated words that were changed by hand are left alone', async () => {
  const a = newChat('')
  const { field } = open(a)
  const spoken = await speak(a)
  await spoken.say(1.2)
  await last().answer('Kot')
  void finish(spoken.id, false)
  await settle()
  await last().fail()
  void checkAgain(spoken.id)
  await settle()
  field.type('u', 1, 2)
  await last().answer('Kod')
  expect(field.value).toBe('Kut')
  expect(uncheckedIn(a)).toHaveLength(0)
  dropNote(a)
})

test('a dictation that starts while the last one is checked again: one request at a time, each at its place', async () => {
  const a = newChat('')
  const { field } = open(a)
  const first = await speak(a)
  await first.say(1.2)
  await last().answer('Kot')
  void finish(first.id, false)
  await settle()
  await last().fail()
  const second = await speak(a)
  expect(shown(second.now())).toBe('Kot{}')
  expect(uncheckedIn(a)).toHaveLength(1)
  void checkAgain(first.id)
  await settle()
  const count = requests.length
  await second.say(1.2)
  expect(requests).toHaveLength(count)
  await last().answer('Koty')
  expect(field.value).toBe('Koty')
  // The old words were not drawn as the new ones.
  expect(shown(second.now())).toBe('Koty{}')
  expect(requests).toHaveLength(count + 1)
  await last().answer('i psy')
  expect(shown(second.now())).toBe('Koty{i psy}')
  void finish(second.id, false)
  await settle()
  await last().answer('i psy')
  expect(field.value).toBe('Koty i psy')
})

test('the first live words move the caret only when the selected words are still selected', async () => {
  const a = newChat('jeden dwa trzy')
  const { field } = open(a)
  field.setSelectionRange(6, 9)
  const spoken = await speak(a)
  field.type(' p', 14, 14)
  await spoken.say(1.2)
  await last().answer('Może')
  expect(field.selectionStart).toBe(16)
  field.type('ięć')
  expect(shown(spoken.now())).toBe('jeden {Może} trzy pięć')
  cancel(spoken.id)
  const b = newChat('jeden dwa trzy')
  const other = open(b)
  other.field.setSelectionRange(6, 9)
  const next = await speak(b)
  await next.say(1.2)
  await last().answer('Może')
  expect([other.field.selectionStart, other.field.selectionEnd]).toEqual([9, 9])
  // Only once: later a selection there is the person's own.
  other.field.setSelectionRange(6, 9)
  await next.say(1)
  await last().answer('Może jest')
  expect(other.field.selectionStart).toBe(6)
})

test('Send pressed while the check runs sends once, after the words are in', async () => {
  const a = newChat('Hej')
  const { field, sends } = open(a)
  const spoken = await speak(a)
  await spoken.say(1.2)
  void finish(spoken.id, false)
  await settle()
  void finish(spoken.id, true)
  await settle()
  expect(sends()).toBe(0)
  await last().answer('Morze')
  expect(field.value).toBe('Hej Morze')
  expect(sends()).toBe(1)
})

test('a mention in the draft and its address do not move the words', async () => {
  const a = newChat('@[b.png](attachment:local-1)  koniec')
  const { field } = open(a)
  expect(field.value).toBe('@[b.png]  koniec')
  field.setSelectionRange(9, 9)
  const spoken = await speak(a)
  // The file got its address on the disk.
  setWords(a, '@[b.png](attachment:/home/me/b.png)  koniec')
  await spoken.say(1.2)
  void finish(spoken.id, false)
  await settle()
  field.type = function (text, start = 0, end = 0) {
    this.value = this.value.slice(0, start) + text + this.value.slice(end)
    setWords(a, this.value.replace('@[b.png]', '@[b.png](attachment:/home/me/b.png)'))
  }
  await last().answer('widać')
  expect(wordsFor(a)).toBe('@[b.png](attachment:/home/me/b.png) widać koniec')
})

test('what was sent is not checked any more', async () => {
  const a = newChat('')
  open(a)
  const spoken = await speak(a)
  await spoken.say(1.2)
  await last().answer('Kot')
  void finish(spoken.id, false)
  await settle()
  await last().fail()
  void checkAgain(spoken.id)
  await settle()
  sentFrom(a)
  expect(last().aborted()).toBe(true)
  expect(uncheckedIn(a)).toHaveLength(0)
})

test('180 random edits around spoken words lose, repeat and move nothing', async () => {
  let seed = 7
  const random = (below: number) => (seed = (seed * 48_271) % 2_147_483_647) % below
  for (let round = 0; round < 12; round++) {
    const a = newChat('Zażółć gęślą jaźń, aa bb aa')
    const { field, close } = open(a)
    field.setSelectionRange(random(20), 20)
    if (random(2)) field.setSelectionRange(field.selectionEnd, field.selectionEnd)
    const spoken = await speak(a)
    await spoken.say(1.2)
    await last().answer('Może')
    let before = field.value.slice(0, spoken.now().place.start)
    let after = field.value.slice(spoken.now().place.end)
    for (let i = 0; i < 15; i++) {
      const front = random(2) === 0
      const side = front ? before : after
      const from = random(side.length + 1)
      const to = random(3) ? from : Math.min(side.length, from + random(4))
      const text = ['a', 'ż', 'aa ', '', 'b'][random(5)]!
      // Typed right at the words, it stands behind them.
      if (front && to === before.length) continue
      const edited = side.slice(0, from) + text + side.slice(to)
      const base = front ? 0 : spoken.now().place.end
      field.type(text, base + from, base + to)
      if (front) before = edited
      else after = edited
    }
    expect(shown(spoken.now())).toBe(`${before}{Może}${after}`)
    void finish(spoken.id, false)
    await settle()
    await last().answer('Morze')
    expect(field.value.replace(/ ?Morze ?/, '·')).toBe(`${before}·${after}`.replace(/ ?· ?/, '·'))
    close()
  }
})

test('a message that waited for a file is not sent from another chat, and its own chat says so', () => {
  const [a, b] = [newChat('Morze'), newChat()]
  const first = open(a)
  sendWaits(a, true)
  first.close()
  open(b)
  expect(noteIn(a)).toBe('Not sent, because you opened another chat before the file was saved.')
  expect(noteIn(b)).toBe(null)
  // Said once: coming back and leaving again adds nothing.
  dropNote(a)
  open(a).close()
  expect(noteIn(a)).toBe(null)
})

test('a message that no longer waits leaves no note', () => {
  const chat = newChat('Morze')
  const box = open(chat)
  sendWaits(chat, true)
  sendWaits(chat, false)
  box.close()
  expect(noteIn(chat)).toBe(null)
})

test('a goal waits for the chats that are spoken in, also those not on screen, and for no failed dictation', async () => {
  const [a, b] = [newChat(), newChat()]
  const first = open(a)
  dictate(a)
  // It may wait there for a download; nobody speaks yet.
  expect(spokenIn()).not.toContain(a)
  expect(spokenIn(['starting'])).toContain(a)
  cancel(dictationIn(a)!.id)
  const spoken = await speak(a)
  first.close()
  open(b)
  expect(spokenIn()).toContain(a)
  expect(spokenIn()).not.toContain(b)
  cancel(spoken.id)
  expect(spokenIn()).not.toContain(a)
  dictate(b)
  await record(dictationIn(b)!.id, () => ({ listen: 'pl', liveText: true }), { open: () => Promise.reject(new Error('No microphone')), ready: () => {}, transcribe: async () => ({ text: '' }) })
  expect(dictationIn(b)?.step).toBe('failed')
  expect(spokenIn()).not.toContain(b)
})
