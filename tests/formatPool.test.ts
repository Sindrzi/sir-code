// Long texts are formatted by a worker that is ended when it takes too long.
// The texts here are those that hold the parser for minutes, whatever stands before them.
import { afterEach, describe, expect, test } from 'bun:test'

import { ask, known, quick, type Outcome } from '../src/app/lib/formatPool'
import { formatText, TooLarge, type Node } from '../src/app/lib/formatText'

const how = { breaks: false, colours: true }
const format = (text: string, options?: Parameters<typeof ask>[3]) => new Promise<Outcome>((resolve) => void ask(text, how, resolve, options))
const words = (nodes: Node[]): string => nodes.map((node) => node.value ?? words(node.children ?? [])).join('')
const tags = (nodes: Node[]): string[] => nodes.flatMap((node) => [...(node.tagName ? [node.tagName] : []), ...tags(node.children ?? [])])

const SLOW: Record<string, string> = {
  'a line that only looks like a fence': `\`\`\`a\`b\n${'1. '.repeat(33_000)}`,
  'a fence that ends with its list': `- \`\`\`\n  x\n\n${']('.repeat(49_000)}`,
  'signs in a formula': `$$\n\n${'**a'.repeat(33_000)}\n$$`,
  'code whose colours are slow to find': `\`\`\`cpp\n${'a '.repeat(49_000)}\n\`\`\``,
  'a wide matrix': `$$\n\\begin{matrix}${'a&'.repeat(49_000)}\\end{matrix}\n$$`,
}

describe('a text that would hold the window ends as text:', () => {
  for (const [name, text] of Object.entries(SLOW)) {
    test(name, async () => {
      const at = performance.now()
      let turns = 0
      const beat = setInterval(() => turns++, 10)
      // Some of them are quick on a quick machine; none may take longer than its limits.
      await format(text, { limits: [100, 200], keep: false })
      clearInterval(beat)
      expect(performance.now() - at).toBeLessThan(10_000)
      // What asked stays able to do other things.
      expect(turns).toBeGreaterThan(3)
    }, 40_000)
  }
  test('and the outcome is that it has no format', async () => {
    expect(await format(SLOW['a line that only looks like a fence']!, { limits: [100, 200] })).toBeNull()
    expect(known(SLOW['a line that only looks like a fence']!, how)).toBeNull()
  }, 40_000)
})

test('a slow text does not keep the others waiting, and later ones get a new worker', async () => {
  const done: string[] = []
  const slow = ['1. ', '> 1. ', '- 1. '].map((unit) => format(unit.repeat(20_000), { limits: [300, 3_000], keep: false }).then(() => done.push('slow')))
  const quickOnes = Array.from({ length: 5 }, (_, n) => format(`**Number ${n}** ${'word '.repeat(2_000)}`).then((tree) => done.push(tags(tree!.children).join())))
  await Promise.all(quickOnes)
  expect(done.filter((each) => each === 'slow').length).toBeLessThan(3)
  expect(done.filter((each) => each === 'p,strong')).toHaveLength(5)
  await Promise.all(slow)
}, 60_000)

test('the worker gives the same tree as the window would, and it is kept', async () => {
  const text = `# Title\n\nSome &nbsp;&copy; **bold** <b>raw</b> C:\\notes\\a.txt \\(x^2\\)\n\n| a | b |\n| - | - |\n| 1 | \`2\` |\n\n\`\`\`ts\nconst a = 1\n\`\`\`\n\n$$\\frac{1}{2}$$\n\n${'More words. '.repeat(500)}`
  const tree = await format(text)
  expect(tree).toEqual(JSON.parse(JSON.stringify(formatText(text, how, 100_000))))
  expect(known(text, how)).toBe(tree!)
  expect(words(tree!.children)).toContain('©')
  expect(tags(tree!.children)).toEqual(expect.arrayContaining(['h1', 'strong', 'a', 'table', 'code', 'pre']))
}, 30_000)

test('a question that is taken back is not answered', async () => {
  let told = 0
  const cancel = ask(`gone ${'word '.repeat(2_000)}`, how, () => told++)
  cancel()
  await format(`after ${'word '.repeat(2_000)}`)
  expect(told).toBe(0)
}, 30_000)

test('what is drawn has a limit, and is cut into slices', () => {
  const wide = `${'|a'.repeat(300)}|\n${'|-'.repeat(300)}|\n${'|\n'.repeat(600)}`
  expect(() => formatText(wide, how, 120_000)).toThrow(TooLarge)
  expect(() => formatText('1. '.repeat(700), how, 120_000)).toThrow(TooLarge)
  const { children, slices } = formatText('Some **words** here.\n\n'.repeat(3_000), how, 120_000)
  expect(slices.length).toBeGreaterThan(3)
  expect(slices.at(-1)).toBe(children.length)
  expect(formatText('', how, 100)).toEqual({ children: [], slices: [], sizes: [], parts: 0 })
}, 30_000)

test('a formula that is too large is plain, and ordinary tables and formulas are not', () => {
  const matrix = (cells: number) => `$$\n\\begin{matrix}${'a&'.repeat(cells)}\\end{matrix}\n$$`
  const table = (rows: number, columns: number) => `${'|a'.repeat(columns)}|\n${'|-'.repeat(columns)}|\n${`${'|b'.repeat(columns)}|\n`.repeat(rows)}`
  const formula = '$\\frac{a_i^2+b}{\\sqrt{c}}$'
  for (const large of [matrix(800), matrix(4_000), `- a point with ${formula}\n`.repeat(400)]) expect(() => formatText(large, how, 120_000)).toThrow(TooLarge)
  const ordinary = [matrix(700), table(900, 3), table(960, 20), `- a point with ${formula}\n`.repeat(300), `a word and ${formula} `.repeat(300), `${matrix(600)}\n\n`.repeat(10)]
  for (const text of ordinary) expect(formatText(text, how, 120_000).parts).toBeGreaterThan(5_000)
}, 30_000)

describe('in a window', () => {
  afterEach(() => void Reflect.deleteProperty(globalThis, 'document'))
  test('only a short text without a macro is formatted at once', () => {
    Object.assign(globalThis, { document: {} })
    expect(tags(quick('**a** $x$', how)!.children)).toContain('strong')
    expect(quick('a '.repeat(1_000), how)).toBeUndefined()
    expect(quick('$\\def\\a{xxxx}\\a\\a$', how)).toBeUndefined()
    expect(quick('$\\left( x \\right)$', how)).toBeDefined()
    // Few letters, but very many cells.
    expect(quick(`${'|a'.repeat(140)}|\n${'|-'.repeat(140)}|\n${'|\n'.repeat(300)}`, how)).toBeUndefined()
  })
})

test('the newest text goes first, and none waits for the second tries of others', async () => {
  const slow = Array.from({ length: 6 }, (_, n) => format(`${n} ${'1. '.repeat(20_000)}`, { limits: [150, 2_000], keep: false }))
  await new Promise((resolve) => setTimeout(resolve, 1_200))
  // All of them had their first try; only one of the workers is busy with second tries.
  const at = performance.now()
  const order: number[] = []
  await Promise.all([1, 2, 3, 4, 5].map((n) => format(`fresh ${n} ${'word '.repeat(2_000)}`).then(() => order.push(n))))
  expect(performance.now() - at).toBeLessThan(1_000)
  // The first two may each find a worker that is free.
  expect(order.indexOf(5)).toBeLessThan(order.indexOf(3))
  await Promise.all(slow)
}, 60_000)
