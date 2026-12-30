import { expect, test } from 'bun:test'

import { inOrder, isProse, shownLine, shownText } from '../src/shared/shownText'

test('what can hide or reorder a command is spelled out', () => {
  expect(shownText('a\u202Eb\u200B\rc\x1b[2Kd\0')).toBe('a\\u202eb\\u200b\\rc\\x1b[2Kd\\x00')
  for (const char of ['\u200E', '\u200F', '\u061C', '\u2066', '\u2069', '\u2028', '\u2060', '\uFEFF', '\u00AD', '\u3164', '\u2800', '\x7f', '\x9b', '\u{E0041}']) {
    const shown = shownText(`rm${char}x`)
    expect(shown).toMatch(/^rm\\(x[0-9a-f]{2}|u[0-9a-f]{4}|u\{[0-9a-f]+\})x$/)
  }
})

test('line ends and tabs stay, and are spelled out where a value has one line', () => {
  expect(shownText('a\n\tb')).toBe('a\n\tb')
  expect(shownLine('a\n\tb\u200B')).toBe('a\\n\\tb\\u200b')
})

test('letters of every language and emoji stay as they are', () => {
  for (const text of ['Zażółć gęślą jaźń', 'مرحبا بالعالم', 'می\u200Cخواهم', 'क्\u200Dष', '漢字 日本語', 'e\u0301', '👩\u200D💻 👩🏽\u200D🚀 🏳️\u200D🌈 ❤️ 1️⃣ 🕵🏽\u200D♀️ 🇵🇱', '\u0600١٢']) expect(shownText(text)).toBe(text)
})

test('a joiner or a selector that joins nothing is spelled out', () => {
  expect(shownText('r\u200Dm')).toBe('r\\u200dm')
  expect(shownText('r\u200Cm')).toBe('r\\u200cm')
  expect(shownText('rm\uFE0F 1\uFE0F')).toBe('rm\\ufe0f 1\\ufe0f')
  expect(shownText('👩\u200D')).toBe('👩\\u200d')
  expect(shownText('👩\u200D\u200D💻')).toContain('\\u200d')
})

test('a space that is not the usual one is marked in a command, a path or a name, not in prose', () => {
  for (const char of ['\u00A0', '\u1680', '\u2000', '\u2003', '\u200A', '\u202F', '\u205F', '\u3000']) {
    expect(shownText(`rm${char}x`)).toMatch(/^rm\\[xu][0-9a-f]+x$/)
    expect(shownText(`w${char}domu`, true)).toBe(`w${char}domu`)
  }
  expect(shownText('a\u202E\u{1D159}b', true)).toBe('a\\u202e\\u{1d159}b')
  expect([isProse('send_message', 'message'), isProse('speak', 'text'), isProse('write_file', 'path'), isProse('run_command', 'command'), isProse('computer_use_keyboard', 'text'), isProse('mcp__a__b', 'message')]).toEqual([true, true, false, false, false, false])
})

test('each word written from right to left is a piece of its own', () => {
  const pieces = (text: string) => inOrder(text).map(({ text: piece, rtl }) => (rtl ? `<${piece}>` : piece)).join('')
  expect(pieces('mv \u05D0 \u05D1')).toBe('mv <\u05D0> <\u05D1>')
  expect(pieces('mv \u05D0\u05D0 \u05D1\u05D1\u05D1')).toBe('mv <\u05D0\u05D0> <\u05D1\u05D1\u05D1>')
  expect(pieces('cp /tmp/x \u05D0 && 5')).toBe('cp /tmp/x <\u05D0> && 5')
  for (const mark of ['/', '=', ':', '"', "'", '|', ';', '&', '>', '<', '(', ')', '`', '$', '\\', ',', '\n', '\t']) expect(pieces(`\u05D0${mark}\u05D1`)).toBe(`<\u05D0>${mark}<\u05D1>`)
  expect(pieces('\u05D0-\u05D1.txt')).toBe('<\u05D0-\u05D1.txt>')
  expect(pieces('\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645')).toBe('<\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645>')
  expect(inOrder('ls -la')).toEqual([{ text: 'ls -la', rtl: false }])
})

test('a special space does not change how the rest is judged', () => {
  // Marked although the letters further on would join.
  expect(shownText('\u2003x; rm ab\u200Ccd#\u0628\u0628\u0628\u0628\u0628\u0628')).toBe('\\u2003x; rm ab\\u200ccd#\u0628\u0628\u0628\u0628\u0628\u0628')
  const coder = '\u{1F469}\u200D\u{1F4BB}'
  expect(shownText(`\u00A0 ${coder}`)).toBe(`\\xa0 ${coder}`)
  expect(shownText(`\u00A0\u2003${coder}\u3000\u202F${coder}\u00A0`)).toBe(`\\xa0\\u2003${coder}\\u3000\\u202f${coder}\\xa0`)
})

test('any text is shown the same after a special space, and in one part or two around it', () => {
  const spaces = ['\u00A0', '\u1680', '\u2003', '\u202F', '\u3000']
  const pieces = [...spaces, 'a', ' ', '#', '1', '\n', '\r', '\u200C', '\u200D', '\u202E', '\uFE0F', '\u20E3', '\u0628', '\u06CC', '\u0915', '\u094D', '\u{1F469}', '\u{1F3FD}', '\u{1F4BB}', '\u6F22', '\u{E0100}', '\u{1D159}']
  let seed = 7
  const next = (below: number) => (seed = (seed * 48_271) % 2_147_483_647) % below
  const some = () => Array.from({ length: next(12) }, () => pieces[next(pieces.length)]).join('')
  for (let n = 0; n < 5_000; n++) {
    const [before, space, after] = [some(), spaces[next(spaces.length)], some()]
    expect(shownText(space + after)).toBe(shownText(space) + shownText(after))
    expect(shownText(before + space + after)).toBe(shownText(before) + shownText(space) + shownText(after))
  }
})
