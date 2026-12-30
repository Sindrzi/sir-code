import { expect, test } from 'bun:test'

import { cleanSpeech, createSpeechChunker, guessLanguage, isEcho, editBetween, isNoiseTranscript, shiftPlace, spokenPieces, type Piece, type Place } from '../src/app/lib/voiceText'

const movePlace = (before: string, after: string, place: Place, caret?: number) => shiftPlace(place, editBetween(before, after, caret))

const textOf = (piece: Piece) => (typeof piece === 'string' ? piece : piece.text)

/** Feeds a reply in small pieces, as the stream does. */
const stream = (text: string, step = 3, lang = 'en') => pieces(text, step, lang).map(textOf).filter(Boolean)
const pieces = (text: string, step = 3, lang = 'en') => {
  const chunker = createSpeechChunker(lang)
  const out: Piece[] = []
  for (let at = step; at < text.length; at += step) out.push(...chunker.update(text.slice(0, at)))
  out.push(...chunker.update(text, true))
  return out
}

test('sentences are spoken one by one, as soon as each is over', () => {
  const chunker = createSpeechChunker('en')
  expect(chunker.update('Hello the')).toEqual([])
  expect(chunker.update('Hello there. How')).toEqual(['Hello there.'])
  expect(chunker.update('Hello there. How are you?')).toEqual([])
  expect(chunker.update('Hello there. How are you?', true)).toEqual(['How are you?'])
  expect(chunker.update('Hello there. How are you?', true)).toEqual([])
})

test('numbers, abbreviations and file names do not end a sentence', () => {
  expect(stream('It costs 3.5 dollars, e.g. at Dr. Smith. Open app.ts now. Np. tak, m.in. to.')).toEqual([
    'It costs 3.5 dollars,',
    'e.g. at Dr. Smith.',
    'Open app.ts now.',
    'Np. tak, m.in. to.',
  ])
})

test('the pieces do not depend on how the stream was cut', () => {
  const text = '# Plan\n\nFirst **bold** thing. Then [the docs. Here](https://a.b/c?d=e.f) help!\n\n```ts\nconst a = 1. \n```\n\n1. One\n2. Two\n\nDone.'
  const whole = stream(text, 1000)
  for (const step of [1, 2, 5, 17]) expect(stream(text, step)).toEqual(whole)
  expect(whole).toEqual(['Plan.', 'First bold thing.', 'Then the docs. Here help!', 'The code is in the chat.', '1. One.', '2. Two.', 'Done.'])
})

test('code and tables are announced once, in the reply’s language', () => {
  expect(stream('Oto kod, który jest gotowy.\n```js\nx()\n```\nI jeszcze jeden.\n~~~\ny\n~~~\n', 3, 'en')).toEqual([
    'Oto kod, który jest gotowy.',
    'Kod jest na czacie.',
    'I jeszcze jeden.',
  ])
  expect(stream('Here is the list.\n\n| a | b |\n|---|---|\n| 1. x | 2 |\n\nThat is it.')).toEqual(['Here is the list.', 'The table is in the chat.', 'That is it.'])
})

test('an unfinished code block stays silent', () => {
  expect(stream('Look.\n```ts\nconst secret = 1. Not this. ')).toEqual(['Look.', 'The code is in the chat.'])
})

test('a long sentence is cut at a pause instead of waiting for its end', () => {
  const long = `${'word '.repeat(40)}and then, ${'more '.repeat(40)}`
  const chunker = createSpeechChunker('en')
  const first = chunker.update(long)
  expect(first.length).toBeGreaterThan(0)
  expect(textOf(first[0]!).length).toBeLessThanOrEqual(260)
})

test('the first words of a reply go out at its first pause, and only those', () => {
  const chunker = createSpeechChunker('en')
  expect(chunker.update('Sure, I can help you with that,')).toEqual([])
  expect(chunker.update('Sure, I can help you with that, but first we')).toEqual([{ text: 'Sure, I can help you with that,', end: false }])
  expect(chunker.update('Sure, I can help you with that, but first we look at the file, then')).toEqual([])
  expect(chunker.update('Sure, I can help you with that, but first we look at the file, then we start. ')).toEqual([{ text: 'but first we look at the file, then we start.', end: true }])
  // Three words are too few to be said by themselves, and nothing is cut inside of something.
  expect(stream('Yes, of course. It is, as I said, here.')).toEqual(['Yes, of course.', 'It is, as I said, here.'])
  expect(stream('Open the big file (it has one, two or three parts) now, please.')).toEqual(['Open the big file (it has one, two or three parts) now,', 'please.'])
  expect(stream('Now have a look at `f(a, b)` first, then go on.')).toEqual(['Now have a look at f(a, b) first,', 'then go on.'])
  expect(stream('Please have a look at [the docs, part two](https://a.b/c, d) today.')).toEqual(['Please have a look at the docs, part two today.'])
})

test('the early start does not cut a range, a list of numbers or a formula', () => {
  const uncut = [
    'It will take you about 5 – 10 minutes.',
    'It will take you about 5 — maybe 10 minutes.',
    'You can pick the numbers 1, 2, 3 or 4.',
    'You can pick the numbers 1, 2, or 3.',
    'This is between 5 % – 10 % of it.',
    'It will cost you between $5 – $10 there.',
    'It takes you 5 cm – 10 cm of cloth.',
    'Now we work out a + b – c here.',
    'We take the numbers a, b, c here.',
    'So now we have x = y, z = w here.',
    'So now we have n – k of them.',
    'So now we know that $f = g, h = k$ here.',
    'The time of it is 10: 30 now.',
    'There were 1,000 of them there; 2,000 now.',
  ]
  for (const text of uncut) for (const step of [1, 2, 3, 1000]) expect(stream(text, step)).toEqual([text])
  // A number or a short word elsewhere does not matter.
  for (const step of [1, 2, 3, 1000]) {
    expect(stream('In 2019 it was still small, I think.', step)).toEqual(['In 2019 it was still small,', 'I think.'])
    expect(stream('Mamy 3 pliki w folderze – a potem nic.', step, 'pl')).toEqual(['Mamy 3 pliki w folderze –', 'a potem nic.'])
  }
})

test('the parts of one sentence belong together, and it always gets its end', () => {
  const chunker = createSpeechChunker('en')
  const begun = { text: 'I will look at that,', end: false }
  const over = { text: '', end: true }
  expect(pieces('I will look at that, then. Two.')).toEqual([begun, { text: 'then.', end: true }, 'Two.'])
  // Nothing came after it, in the end or because it was taken back.
  expect(chunker.update('I will look at that, now we')).toEqual([begun])
  expect(chunker.update('I will look at that,', true)).toEqual([over])
  const other = createSpeechChunker('en')
  other.update('I will look at that, now we')
  expect(other.update('')).toEqual([over])
  expect(other.update('Done now. ')).toEqual(['Done now.'])
  const left = createSpeechChunker('en')
  left.update('I will look at that, now we')
  expect(left.close()).toEqual([over])
  expect(left.close()).toEqual([])
  // So do the parts of a long one.
  const long = pieces(`${'word '.repeat(60)}and then, ${'more '.repeat(60)}end. Next.`)
  expect(long.length).toBeGreaterThan(3)
  expect(long.at(-1)).toBe('Next.')
  expect(long.slice(0, -1).map((piece) => (piece as { end: boolean }).end)).toEqual([...Array(long.length - 2).fill(false), true])
})

test('no word of a reply is lost or said twice by the early start', () => {
  const words = (text: string) => text.match(/[\p{L}\p{N}]+/gu)
  const text = 'Tak, mogę ci pomóc z tym plikiem – ale najpierw go otwórz. Potem, jeśli chcesz, zmień kolor: jasny, ciemny albo żaden. Gotowe!'
  for (const step of [1, 2, 3, 7, 40, 1000]) expect(words(stream(text, step, 'pl').join(' '))).toEqual(words(text))
})

test('withdrawn text and text that became a note do not confuse it', () => {
  const chunker = createSpeechChunker('en')
  expect(chunker.update('I will check that. And')).toEqual(['I will check that.'])
  expect(chunker.update('')).toEqual([])
  expect(chunker.update('It is done. ')).toEqual(['It is done.'])
  chunker.skip('It is done. Never mind this')
  expect(chunker.update('It is done. Never mind this. New one. ')).toEqual(['New one.'])
})

test('markdown, links, symbols and emoji are not read out', () => {
  expect(cleanSpeech('- [x] See **the** `run()` *docs* at https://www.example.com/a/b?c=1 ✅')).toBe('See the run() docs at example.com')
  expect(cleanSpeech('> ## A ~~b~~ ![pic](x.png) <br> c[^1]')).toBe('A b c')
  expect(cleanSpeech('snake_case_name stays')).toBe('snake case name stays')
  expect(cleanSpeech('***')).toBe('')
})

test('the language is guessed from ordinary words', () => {
  expect(guessLanguage('Oto wynik, który jest dobry i nie ma błędów', 'en')).toBe('pl')
  expect(guessLanguage('This is the answer and it is fine', 'pl')).toBe('en')
  expect(guessLanguage('Das ist nicht der richtige Weg und es ist', 'en')).toBe('de')
  expect(guessLanguage('Привет, как дела', 'en')).toBe('ru')
  expect(guessLanguage('OK', 'pl-PL')).toBe('pl')
})

test('its own voice coming back through the microphone is recognised', () => {
  const spoken = ['I started two helpers to check the tests.', 'They will report soon.']
  expect(isEcho('started two helpers to check the tests', spoken)).toBe(true)
  expect(isEcho('stop', spoken)).toBe(false)
  expect(isEcho('no, check the build first please', spoken)).toBe(false)
})

test('phantom transcripts of silence are dropped', () => {
  expect(isNoiseTranscript('Napisy stworzone przez społeczność Amara.org')).toBe(true)
  expect(isNoiseTranscript(' [Music] ')).toBe(true)
  expect(isNoiseTranscript('...')).toBe(true)
  expect(isNoiseTranscript('Thanks for watching the build')).toBe(false)
})

test('spoken text keeps its place while the person types around it', () => {
  const at = (start: number, end = start) => ({ start, end })
  // Typed in front of it, at it and behind it.
  expect(movePlace('Zrób żółty', 'No zrób żółty', at(10), 3)).toEqual(at(13))
  expect(movePlace('Zrób', 'Zrób!', at(4), 5)).toEqual(at(4))
  expect(movePlace('ab', 'abc', at(1), 3)).toEqual(at(1))
  // The same letter beside it: the caret says which one is new.
  expect(movePlace('aa', 'aaa', at(1), 1)).toEqual(at(2))
  expect(movePlace('aa', 'aaa', at(1), 3)).toEqual(at(1))
  // Deleted in front of it, and across it.
  expect(movePlace('jeden dwa', 'jede dwa', at(6), 4)).toEqual(at(5))
  expect(movePlace('jeden dwa', 'ja', at(6), 1)).toEqual(at(1))
  expect(movePlace('jeden', '', at(5), 0)).toEqual(at(0))
  // Without a caret, as when a file gets its name.
  expect(movePlace('x', '@[a.png] x', at(1))).toEqual(at(10))
})

test('words that speech replaces are replaced only while nobody typed over them', () => {
  expect(movePlace('jeden dwa trzy', 'jeden dwa trzy!', { start: 6, end: 9 }, 15)).toEqual({ start: 6, end: 9 })
  expect(movePlace('jeden dwa', '1 jeden dwa', { start: 6, end: 9 }, 2)).toEqual({ start: 8, end: 11 })
  expect(movePlace('jeden dwa', 'jeden x', { start: 6, end: 9 }, 7)).toEqual({ start: 6, end: 6 })
})

test('spoken text gets the spaces it needs', () => {
  expect(spokenPieces('one', { start: 3, end: 3 }, ', two')).toEqual({ before: 'one', lead: '', tail: '', after: '' })
  expect(spokenPieces('a XX b', { start: 2, end: 4 }, 'yy')).toEqual({ before: 'a ', lead: '', tail: '', after: ' b' })
  expect(spokenPieces('Zrób teraz', { start: 4, end: 4 }, 'żółty')).toEqual({ before: 'Zrób', lead: ' ', tail: '', after: ' teraz' })
  expect(spokenPieces('', { start: 0, end: 0 }, 'żółty')).toEqual({ before: '', lead: '', tail: '', after: '' })
  expect(spokenPieces('a b', { start: 2, end: 2 }, 'x')).toEqual({ before: 'a ', lead: '', tail: ' ', after: 'b' })
})
