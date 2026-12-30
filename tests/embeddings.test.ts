import { afterAll, afterEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop service
import { createRanker, EMBEDDING_VERSION, vectorFile } from '../electron/embeddings.mjs'

const unit = (vector: number[]) => {
  const length = Math.hypot(...vector)
  return vector.map((value) => value / length)
}

const fakeEmbed = () => {
  const calls: string[][] = []
  const table: Record<string, number[]> = { query: [1, 0], a: [0, 1], b: [1, 0], c: [1, 1] }
  const embed = async (texts: string[]) => {
    calls.push(texts)
    return texts.map((text) => unit(table[text] ?? [0.5, 0.5]))
  }
  return { embed, calls }
}

test('ranks by cosine similarity', async () => {
  const { embed } = fakeEmbed()
  const ranker = createRanker({ embed })
  await ranker.warm()
  const scores = await ranker.rank('query', [
    { id: 'a', text: 'a' },
    { id: 'b', text: 'b' },
  ])
  expect(scores[0].id).toBe('b')
  expect(scores[0].score).toBeCloseTo(1, 5)
  expect(scores.find((item: { id: string }) => item.id === 'a').score).toBeCloseTo(0, 5)
})

test('doc vectors are computed once per text', async () => {
  const { embed, calls } = fakeEmbed()
  const ranker = createRanker({ embed })
  await ranker.warm()
  const docs = [
    { id: 'a', text: 'a' },
    { id: 'c', text: 'c' },
  ]
  await ranker.rank('query', docs)
  await ranker.rank('query', docs)
  const docCalls = calls.filter((texts) => texts.includes('a') || texts.includes('c'))
  expect(docCalls.length).toBe(1)
})

test('not ready until warm resolves', async () => {
  const { embed } = fakeEmbed()
  const ranker = createRanker({ embed })
  expect(ranker.ready()).toBe(false)
  await ranker.warm()
  expect(ranker.ready()).toBe(true)
})

test('concurrent searches embed the same docs once', async () => {
  const { embed, calls } = fakeEmbed()
  const slowEmbed = async (texts: string[]) => {
    await new Promise((resolve) => setTimeout(resolve, 20))
    return embed(texts)
  }
  const ranker = createRanker({ embed: slowEmbed })
  await ranker.warm()
  const docs = [
    { id: 'a', text: 'a' },
    { id: 'c', text: 'c' },
  ]
  await Promise.all([ranker.prepare(docs), ranker.rank('query', docs), ranker.rank('query', docs)])
  expect(calls.filter((texts) => texts.includes('a')).length).toBe(1)
})

describe('vectors kept between starts', () => {
  type Doc = { id: string; text: string }
  type Vectors = Map<string, number[]>
  const DAY = 24 * 60 * 60 * 1000
  const sha = (text: string) => createHash('sha1').update(text).digest('hex')
  const folders: string[] = []
  const folder = () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'sircode-vectors-'))
    folders.push(dir)
    return dir
  }
  /** A store of the running test. A search saves half a second later, which would bring a removed folder back. */
  const saving = new Set<Promise<unknown>>()
  const storeIn = (dir: string, version: string) => {
    const store = vectorFile(dir, version)
    const isOpen = () => folders.some((folder) => dir === folder || dir.startsWith(folder + path.sep))
    const save = async (vectors: Vectors) => {
      if (!isOpen()) return
      const work = store.save(vectors)
      saving.add(work)
      await work
    }
    return { load: store.load, save }
  }
  afterEach(async () => {
    setSystemTime()
    const used = folders.splice(0)
    await Promise.allSettled(saving)
    saving.clear()
    for (const dir of used) rmSync(dir, { recursive: true, force: true })
    removed.push(...used)
  })
  const removed: string[] = []
  afterAll(async () => {
    await Bun.sleep(700)
    expect(removed.filter((dir) => existsSync(dir))).toEqual([])
  })

  const DIMS = 8
  /** A vector that depends on the text alone, as the model's does. */
  const vectorOf = (text: string) => unit([...createHash('sha256').update(text).digest().subarray(0, DIMS)].map((byte) => byte - 127.5))
  /** One start of the app: a new ranker that knows only what the folder holds. */
  const start = (dir: string, version = 'model|q8|mean|1', log?: (line: string) => void) => {
    const embedded: string[] = []
    const ranker = createRanker({
      embed: async (texts: string[]) => {
        embedded.push(...texts)
        return texts.map(vectorOf)
      },
      store: storeIn(dir, version),
      log,
    })
    const search = async (docs: Doc[], query = 'the query') => {
      await ranker.warm()
      embedded.length = 0
      const scores: { id: string; score: number }[] = await ranker.rank(query, docs)
      return { scores, embedded: embedded.filter((text) => text !== query) }
    }
    return { ranker, search }
  }
  const held = async (dir: string, version = 'model|q8|mean|1'): Promise<Vectors> => vectorFile(dir, version).load()
  const until = async (check: () => boolean | Promise<boolean>) => {
    for (const end = performance.now() + 4000; performance.now() < end; await Bun.sleep(20)) if (await check()) return
    throw new Error('It did not happen in time.')
  }
  const saved = (dir: string, texts: string[], version?: string) =>
    until(async () => {
      const vectors = await held(dir, version)
      return texts.every((text) => vectors.has(sha(text)))
    })
  const docsOf = (...texts: string[]): Doc[] => texts.map((text) => ({ id: `id ${text}`, text }))
  const onlyFile = (dir: string) => {
    const names = readdirSync(dir)
    expect(names.length).toBe(1)
    return path.join(dir, names[0])
  }

  test('after a restart a search embeds only the query, and ranks as before', async () => {
    const dir = folder()
    const docs = docsOf('one', 'two', 'three')
    const first = await start(dir).search(docs)
    expect(first.embedded).toEqual(['one', 'two', 'three'])
    await saved(dir, ['one', 'two', 'three'])
    const second = await start(dir).search(docs)
    expect(second.embedded).toEqual([])
    expect(second.scores.map((item) => item.id)).toEqual(first.scores.map((item) => item.id))
    second.scores.forEach((item, index) => expect(item.score).toBeCloseTo(first.scores[index].score, 5))
  })

  test('one changed skill among 500 embeds one text, a new or renamed one its own', async () => {
    const dir = folder()
    const texts = Array.from({ length: 500 }, (_, index) => `skill ${index}`)
    await start(dir).search(docsOf(...texts))
    await saved(dir, texts)
    const changed = texts.with(250, 'skill 250, described anew')
    expect((await start(dir).search(docsOf(...changed))).embedded).toEqual(['skill 250, described anew'])
    expect((await start(dir).search(docsOf(...texts, 'a new skill'))).embedded).toEqual(['a new skill'])
    expect((await start(dir).search(docsOf(...texts.with(0, 'another name')))).embedded).toEqual(['another name'])
  })

  test('a document that is gone is not found, though its vector is still kept', async () => {
    const dir = folder()
    await start(dir).search(docsOf('stays', 'goes'))
    await saved(dir, ['stays', 'goes'])
    const { scores } = await start(dir).search(docsOf('stays'), 'goes')
    expect(scores.map((item) => item.id)).toEqual(['id stays'])
    expect((await held(dir)).has(sha('goes'))).toBe(true)
  })

  test('a search before the file is read waits for it and answers with every document', async () => {
    const embedded: string[] = []
    let read = (_: Vectors) => {}
    const ranker = createRanker({
      embed: async (texts: string[]) => {
        embedded.push(...texts)
        return texts.map(vectorOf)
      },
      store: { load: () => new Promise<Vectors>((resolve) => (read = resolve)), save: async () => {} },
    })
    let done = false
    const search = ranker.rank('the query', docsOf('one', 'two')).then((scores: unknown[]) => {
      done = true
      return scores
    })
    await Bun.sleep(30)
    expect(done).toBe(false)
    expect(ranker.ready()).toBe(false)
    read(new Map([[sha('one'), vectorOf('one')]]))
    expect((await search).length).toBe(2)
    expect(embedded.filter((text) => ['one', 'two'].includes(text))).toEqual(['two'])
  })

  test('another version computes everything again, once', async () => {
    const dir = folder()
    const docs = docsOf('one', 'two')
    await start(dir).search(docs)
    await saved(dir, ['one', 'two'])
    for (const version of ['other|q8|mean|1', 'other|fp32|mean|1', 'other|fp32|mean|2']) {
      expect((await start(dir, version).search(docs)).embedded).toEqual(['one', 'two'])
      await saved(dir, ['one', 'two'], version)
      // From a copy: this start saves too, half a second later, over the file of the next version.
      const copy = folder()
      cpSync(dir, copy, { recursive: true })
      expect((await start(copy, version).search(docs)).embedded).toEqual([])
    }
  })

  test('the version names the model and how it is used, not the app', () => {
    expect(EMBEDDING_VERSION).toBe('Xenova/all-MiniLM-L6-v2|q8|mean|1')
  })

  test('a damaged part of the file costs only the vectors in it', async () => {
    const dir = folder()
    const texts = ['one', 'two', 'three', 'four']
    await start(dir).search(docsOf(...texts))
    await saved(dir, texts)
    const file = onlyFile(dir)
    const whole = readFileSync(file)

    truncateSync(file, whole.length - 5)
    expect((await start(dir).search(docsOf(...texts))).embedded.length).toBe(1)

    const flipped = Buffer.from(whole)
    flipped[whole.length - 10] ^= 0xff
    writeFileSync(file, flipped)
    const { scores, embedded } = await start(dir).search(docsOf(...texts))
    expect(embedded.length).toBe(1)
    expect(scores.length).toBe(4)
  })

  test('a file that is missing, empty, foreign or a folder is as none, and is replaced', async () => {
    const dir = folder()
    const texts = ['one', 'two']
    await start(dir).search(docsOf(...texts))
    await saved(dir, texts)
    const file = onlyFile(dir)
    const head = readFileSync(file).subarray(0, 20)
    for (const content of ['', '{"not":"ours"}', 'x'.repeat(5000), head]) {
      writeFileSync(file, content)
      expect((await start(dir).search(docsOf(...texts))).embedded).toEqual(texts)
      await saved(dir, texts)
    }
    for (const inside of [[], ['notes']]) {
      rmSync(file, { recursive: true })
      mkdirSync(file)
      for (const name of inside) writeFileSync(path.join(file, name), 'mine')
      const { scores, embedded } = await start(dir).search(docsOf(...texts))
      expect(embedded).toEqual(texts)
      expect(scores.length).toBe(2)
      await saved(dir, texts)
    }
    const aside = readdirSync(dir).filter((name) => name !== path.basename(file))
    expect(aside.map((name) => readdirSync(path.join(dir, name)))).toContainEqual(['notes'])
  })

  test('a date of use later than now counts as now: it is renewed, and the vector leaves in time', async () => {
    const dir = folder()
    const begin = Date.now()
    setSystemTime(begin + 400 * DAY)
    const { search } = start(dir)
    await search(docsOf('used', 'unused'))
    await saved(dir, ['used', 'unused'])
    // The clock is right again.
    setSystemTime(begin)
    await search(docsOf('used', 'day 0'))
    await saved(dir, ['day 0'])
    expect((await held(dir)).has(sha('unused'))).toBe(true)
    setSystemTime(begin + 20 * DAY)
    await search(docsOf('used', 'day 20'))
    await saved(dir, ['day 20'])
    setSystemTime(begin + 32 * DAY)
    await search(docsOf('day 32'))
    await saved(dir, ['day 32'])
    const vectors = await held(dir)
    expect(vectors.has(sha('unused'))).toBe(false)
    expect(vectors.has(sha('used'))).toBe(true)
  })

  test('uses are saved again after the clock went back', async () => {
    const saves: string[][] = []
    const ranker = createRanker({
      embed: async (texts: string[]) => texts.map(vectorOf),
      store: { load: async () => new Map(), save: async (vectors: Vectors) => void saves.push([...vectors.keys()]) },
    })
    const begin = Date.now()
    setSystemTime(begin + 400 * DAY)
    await ranker.rank('the query', docsOf('one'))
    await until(() => saves.length === 1)
    setSystemTime(begin)
    await ranker.rank('the query', docsOf('one'))
    await until(() => saves.length === 2)
  })

  test('a save that fails is told once per start, without a path or a text', async () => {
    const dir = path.join(folder(), 'a private folder')
    writeFileSync(dir, '')
    const lines: string[] = []
    const { search } = start(dir, undefined, (line) => lines.push(line))
    await search(docsOf('a private skill'))
    await until(() => lines.length > 0)
    expect(lines).toEqual(['Tool search: its vectors could not be saved (EEXIST).'])

    const timers = spyOn(globalThis, 'setTimeout')
    try {
      const told: string[] = []
      let tries = 0
      const broken = createRanker({
        embed: async (texts: string[]) => texts.map(vectorOf),
        store: { load: async () => new Map(), save: () => (tries++, Promise.reject(new Error('no room at /home/me/private'))) },
        log: (line: string) => told.push(line),
      })
      // Every pause is over at once.
      timers.mockImplementation(((act: () => void) => (queueMicrotask(act), { unref() {} })) as never)
      for (const text of ['one', 'two', 'three']) await broken.rank('the query', docsOf(text))
      expect(tries).toBeGreaterThan(1)
      expect(told).toEqual(['Tool search: its vectors could not be saved (Error).'])
    } finally {
      timers.mockRestore()
    }
  })

  test('drafts that a killed write left go at the next save, when they are an hour old', async () => {
    const dir = folder()
    const names = ['vectors.bin.0123456789ab', 'vectors.bin.ba9876543210', 'vectors.bin.backup', 'vectors.bin.00000000aaaa']
    for (const name of names) writeFileSync(path.join(dir, name), 'half')
    const old = new Date(Date.now() - 61 * 60_000)
    for (const name of [names[0], names[2]]) utimesSync(path.join(dir, name), old, old)
    const store = vectorFile(dir, 'v')
    await store.load()
    expect(readdirSync(dir).length).toBe(4)
    await store.save(new Map([[sha('one'), [1, 0]]]))
    expect(readdirSync(dir).sort()).toEqual(['vectors.bin', names[1], names[2], names[3]].sort())
  })

  test('a kept vector of the wrong length or with a value that is no number is computed again', async () => {
    const embedded: string[] = []
    const ranker = createRanker({
      embed: async (texts: string[]) => {
        embedded.push(...texts)
        return texts.map(vectorOf)
      },
      store: {
        load: async () =>
          new Map([
            [sha('short'), [1, 0]],
            [sha('nan'), vectorOf('nan').with(3, NaN)],
            [sha('infinite'), vectorOf('infinite').with(0, Infinity)],
            [sha('good'), vectorOf('good')],
          ]),
        save: async () => {},
      },
    })
    await ranker.warm()
    embedded.length = 0
    const scores = await ranker.rank('the query', docsOf('short', 'nan', 'infinite', 'good'))
    expect(embedded.filter((text) => text !== 'the query')).toEqual(['short', 'nan', 'infinite'])
    expect(scores.every((item: { score: number }) => Number.isFinite(item.score))).toBe(true)
  })

  test('the file never takes a vector with a value that is no number', async () => {
    const dir = folder()
    await vectorFile(dir, 'v').save(new Map([[sha('good'), [1, 0]], [sha('nan'), [NaN, 0]], [sha('long'), [1, 0, 0]]]))
    expect([...(await held(dir, 'v')).keys()]).toEqual([sha('good')])
  })

  test('a store that cannot be read or written does not stop a search', async () => {
    const dir = path.join(folder(), 'a file, not a folder')
    writeFileSync(dir, '')
    const { ranker, search } = start(dir)
    expect((await search(docsOf('one', 'two'))).scores.length).toBe(2)
    await Bun.sleep(700)
    expect((await search(docsOf('one', 'two'))).embedded).toEqual([])
    expect(ranker.ready()).toBe(true)

    const broken = createRanker({
      embed: async (texts: string[]) => texts.map(vectorOf),
      store: { load: () => Promise.reject(new Error('unreadable')), save: () => Promise.reject(new Error('read-only')) },
    })
    expect((await broken.rank('the query', docsOf('one'))).length).toBe(1)
  })

  test('many searches write once, soon after the new vectors', async () => {
    const saves: string[][] = []
    const ranker = createRanker({
      embed: async (texts: string[]) => texts.map(vectorOf),
      store: { load: async () => new Map(), save: async (vectors: Vectors) => void saves.push([...vectors.keys()]) },
    })
    for (let index = 0; index < 20; index++) await ranker.rank(`query ${index}`, docsOf('one', 'two'))
    await until(() => saves.length > 0)
    for (let index = 0; index < 20; index++) await ranker.rank(`query ${index}`, docsOf('one', 'two'))
    await Bun.sleep(700)
    expect(saves).toEqual([[sha('one'), sha('two')]])
  })

  test('two processes that write at once leave a readable file and no drafts', async () => {
    const dir = folder()
    const stores = [vectorFile(dir, 'v'), vectorFile(dir, 'v')]
    const batch = (name: string) => new Map(Array.from({ length: 200 }, (_, index) => [sha(`${name} ${index}`), vectorOf(`${name} ${index}`)]))
    await Promise.all(Array.from({ length: 10 }, (_, index) => stores[index % 2].save(batch(`batch ${index}`))))
    const vectors = await held(dir, 'v')
    expect(vectors.size).toBeGreaterThanOrEqual(1000)
    expect(vectors.size % 200).toBe(0)
    onlyFile(dir)
  })

  test('a vector no search used for 30 days leaves, one that searches use stays', async () => {
    const dir = folder()
    const begin = Date.now()
    const { search } = start(dir)
    await search(docsOf('used', 'unused'))
    await saved(dir, ['used', 'unused'])
    setSystemTime(begin + 20 * DAY)
    await search(docsOf('used', 'day 20'))
    await saved(dir, ['day 20'])
    expect((await held(dir)).has(sha('unused'))).toBe(true)
    setSystemTime(begin + 32 * DAY)
    await search(docsOf('day 20', 'day 32'))
    await saved(dir, ['day 32'])
    const vectors = await held(dir)
    expect(vectors.has(sha('unused'))).toBe(false)
    expect(vectors.has(sha('used'))).toBe(true)
  })

  test('the file stays under 20 MB: what was used longest ago goes first', async () => {
    const dir = folder()
    const store = vectorFile(dir, 'v')
    const wide = Array.from({ length: 4096 }, () => 1 / 64)
    const batch = (name: string, count: number) => new Map(Array.from({ length: count }, (_, index) => [sha(`${name} ${index}`), wide]))
    const begin = Date.now()
    setSystemTime(begin)
    await store.save(batch('old', 800))
    setSystemTime(begin + DAY)
    await store.save(batch('new', 800))
    expect(statSync(onlyFile(dir)).size).toBeLessThanOrEqual(20_000_000)
    const vectors = await held(dir, 'v')
    expect([...batch('new', 800).keys()].every((key) => vectors.has(key))).toBe(true)
    expect(vectors.size).toBeGreaterThan(1000)
  })

  test('the file holds 32-bit numbers and no texts, and takes the place of the saved texts', async () => {
    const dir = folder()
    writeFileSync(path.join(dir, 'tool-docs.json'), '[{"id":"a","text":"a private skill"}]')
    await start(dir).search(docsOf('a private skill'))
    await saved(dir, ['a private skill'])
    await until(() => readdirSync(dir).length === 1)
    const bytes = readFileSync(onlyFile(dir))
    expect(bytes.includes('private')).toBe(false)
    expect(bytes.length).toBeLessThan(DIMS * 4 + 200)
  })
})
