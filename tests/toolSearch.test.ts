import { expect, test } from 'bun:test'

import { searchTools } from '../src/worker/toolSearch'

const names = (query: string) => searchTools(query).map((hit) => hit.name)

test('finds by name words', () => {
  expect(names('click').slice(0, 3)).toEqual(expect.arrayContaining(['browser_click', 'web_click']))
})
test('finds by description and category', () => {
  expect(names('screenshot')).toContain('web_screenshot')
  expect(names('screenshot')).toContain('computer_use_screenshot')
  expect(names('pdf')).toContain('open_path')
})
test('never more than 8', () => {
  expect(searchTools('a').length).toBeLessThanOrEqual(8)
  expect(searchTools('page', 3).length).toBeLessThanOrEqual(3)
})
test('no hits returns empty', () => {
  expect(searchTools('kliknij')).toEqual([])
  expect(searchTools('   ')).toEqual([])
})
test('core tools are not returned', () => {
  expect(names('read file')).not.toContain('read_file')
})
test('hits carry category and a one-line description', () => {
  const hit = searchTools('click')[0]!
  expect(hit.category.length).toBeGreaterThan(0)
  expect(hit.description).not.toContain('\n')
})

test('short and common words do not pull in unrelated tools', () => {
  expect(searchTools('to')).toEqual([])
  expect(searchTools('na stronie')).toEqual([])
  expect(searchTools('go to page').filter((hit) => hit.category.startsWith('browser')).length).toBeGreaterThanOrEqual(5)
  expect(searchTools('go to page').every((hit) => !['read_history', 'add_prompt_to_queue', 'code_outline'].includes(hit.name))).toBe(true)
})

test('every catalog tool has 3 to 8 English keywords', () => {
  const { TOOL_KEYWORDS } = require('../src/worker/toolKeywords')
  const { CATEGORIES } = require('../src/worker/toolCatalog')
  for (const name of CATEGORIES.flatMap((category: { tools: string[] }) => category.tools)) {
    const words = TOOL_KEYWORDS[name]
    expect({ name, ok: Array.isArray(words) && words.length >= 3 && words.length <= 8 }).toEqual({ name, ok: true })
    for (const word of words) expect(word).toMatch(/^[a-z0-9 \-]+$/)
  }
})

test('keywords find tools their names miss', () => {
  expect(names('take a picture of the page').slice(0, 3)).toContain('web_screenshot')
  expect(names('capture screen')).toContain('computer_use_screenshot')
})

test('names alone find the tool', () => {
  const hits = searchTools({ query: '', keywords: [], names: ['page_capture'], limit: 8 }).map((hit) => hit.name)
  expect(hits).toContain('web_screenshot')
})

test('keywords and query combine', () => {
  const hits = searchTools({ query: 'open a website', keywords: ['navigate'], names: [], limit: 8 })
  expect(hits[0]?.category.startsWith('browser')).toBe(true)
})

test('limit is clamped', () => {
  const { parseToolQuery } = require('../src/worker/toolSearch')
  expect(parseToolQuery({ query: 'file', limit: 50 }).limit).toBe(20)
  expect(parseToolQuery({ query: 'file', limit: 0 }).limit).toBe(1)
  expect(parseToolQuery({ query: 'file' }).limit).toBe(8)
})

test('empty input is an error', () => {
  const { parseToolQuery } = require('../src/worker/toolSearch')
  expect(parseToolQuery({}).error).toContain('query, keywords or names')
})

const q = (query: string) => ({ query, keywords: [], names: [], limit: 8 })

test('semantic scores lift a tool the words miss', () => {
  const plain = searchTools(q('talk to the backend service')).map((hit) => hit.name)
  const lifted = searchTools(q('talk to the backend service'), undefined, new Map([['http_request', 0.8]])).map((hit) => hit.name)
  expect(lifted[0]).toBe('http_request')
  expect(plain).not.toContain('http_request')
})

test('weak semantic scores are ignored', () => {
  const plain = searchTools(q('rename a file')).map((hit) => hit.name)
  expect(searchTools(q('rename a file'), undefined, new Map([['web_eval', 0.3]])).map((hit) => hit.name)).toEqual(plain)
})

test('a slow model falls back to words', async () => {
  const { semanticScores } = require('../src/worker/toolSearch')
  const slow = () => new Promise((resolve) => setTimeout(() => resolve(new Response('{"scores":[]}')), 2000))
  const started = Date.now()
  expect(await semanticScores({ SERVICE: slow }, q('screenshot'))).toBeNull()
  expect(Date.now() - started).toBeLessThan(600)
})

test('an unreachable or loading model falls back to words', async () => {
  const { semanticScores } = require('../src/worker/toolSearch')
  const broken = async () => {
    throw new Error('refused')
  }
  const loading = async () => new Response('{"error":"loading"}', { status: 503 })
  expect(await semanticScores({ SERVICE: broken }, q('screenshot'))).toBeNull()
  expect(await semanticScores({ SERVICE: loading }, q('screenshot'))).toBeNull()
})

test('a ready model returns scores by tool name', async () => {
  const { semanticScores } = require('../src/worker/toolSearch')
  let sent: { query: string; docs: { id: string }[] } | null = null
  const ok = async (_path: string, request: { json: typeof sent }) => {
    sent = request.json
    return new Response('{"scores":[{"id":"web_screenshot","score":0.7}]}')
  }
  const scores = await semanticScores({ SERVICE: ok }, q('screenshot'))
  expect(scores.get('web_screenshot')).toBe(0.7)
  expect(sent!.docs.some((doc) => doc.id === 'web_screenshot')).toBe(true)
})

test('a word only matches at the start of a word', () => {
  expect(names('let the server know about it').some((name) => name.startsWith('delete') || name.endsWith('_delete'))).toBe(false)
})

test('smart search off never calls the model', async () => {
  const { toolSearchSemantic } = require('../src/worker/toolSearch')
  let called = false
  const SERVICE = async () => {
    called = true
    return new Response('{"scores":[]}')
  }
  expect(await toolSearchSemantic({ SERVICE }, q('screenshot'), false)).toBeNull()
  expect(called).toBe(false)
  await toolSearchSemantic({ SERVICE }, q('screenshot'), true)
  expect(called).toBe(true)
})

test('plural and -ing forms still match a tool name', () => {
  expect(names('downloading files')[0]).toBe('download_file')
  expect(names('taking screenshots')).toContain('web_screenshot')
})

test('a clear match by meaning beats one generic word', () => {
  const hits = searchTools(q('fetch remote files'), undefined, new Map([['download_file', 0.7], ['diff_files', 0.3]])).map((hit) => hit.name)
  expect(hits[0]).toBe('download_file')
})
