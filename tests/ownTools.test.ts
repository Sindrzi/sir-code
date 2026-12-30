// What an own tool may look like, and requests that cannot leave its address.
import { expect, test } from 'bun:test'

// @ts-expect-error plain ESM module of the desktop service
import { buildRequest } from '../src/shared/ownToolRequest'
import { catalogPrompt } from '../src/worker/catalogPrompt'
import { buildCatalog } from '../src/worker/mcp'
import { OWN } from '../src/worker/ownTools'
import { searchTools } from '../src/worker/toolSearch'
import { type ApiTool, cleanAddress, ownName, ownNames, readInput, readScript, readTool, schemaOf, toolNameProblem, visibleText } from '../src/shared/ownTools'

const API = {
  kind: 'api',
  description: 'Weather for a city',
  address: 'https://api.example.com/v1/',
  secret: 'WEATHER_KEY',
  actions: [{ name: 'get_forecast', description: 'The forecast', path: '/cities/{city}/days', parameters: [{ name: 'city' }, { name: 'days', type: 'integer' }, { name: 'X-Units', in: 'header' }] }],
}
const PROGRAM = { kind: 'program', description: 'Adds numbers', parameters: [{ name: 'numbers', type: 'array', required: true }] }
const problem = (raw: unknown) => {
  try {
    readTool(raw)
    return null
  } catch (error) {
    return error as Error & { field: string }
  }
}
const withAction = (more: object) => ({ ...API, actions: [{ ...API.actions[0], ...more }] })
const withParameter = (more: object) => withAction({ parameters: [{ name: 'city' }, { name: 'extra', ...more }] })

test('a definition is read into one shape', () => {
  expect(readTool(API)).toEqual({
    kind: 'api', description: 'Weather for a city', address: 'https://api.example.com/v1', secret: 'WEATHER_KEY',
    actions: [{
      name: 'get_forecast', description: 'The forecast', method: 'GET', path: '/cities/{city}/days', reads: true,
      parameters: [
        { name: 'city', type: 'string', description: '', required: true, in: 'path' },
        { name: 'days', type: 'integer', description: '', required: false, in: 'query' },
        { name: 'X-Units', type: 'string', description: '', required: false, in: 'header' },
      ],
    }],
  })
  expect(readTool(PROGRAM)).toEqual({ kind: 'program', description: 'Adds numbers', language: 'javascript', secrets: [], timeout: 60, parameters: [{ name: 'numbers', type: 'array', description: '', required: true }] })
  // Reading what was read changes nothing, so the card shows what is kept.
  expect(readTool(readTool(API))).toEqual(readTool(API))
})

test('what cannot work is refused with the place it is in', () => {
  for (const [raw, field] of [
    [null, ''], [{}, 'kind'], [{ ...API, extra: 1 }, ''], [{ ...API, description: ' ' }, 'description'], [{ ...API, actions: [] }, 'actions'], [{ ...API, secret: 'PATH' }, 'secret'],
    [{ ...API, actions: [API.actions[0], { ...API.actions[0], name: 'Get_Forecast' }] }, 'actions.1.name'],
    [withAction({ name: 'a__b' }), 'actions.0.name'], [withAction({ name: 'x'.repeat(33) }), 'actions.0.name'], [withAction({ method: 'TRACE' }), 'actions.0.method'],
    [withAction({ method: 'DELETE', reads: true }), 'actions.0.reads'], [withAction({ parameters: [] }), 'actions.0.parameters'],
    [withParameter({ in: 'body' }), 'actions.0.parameters.1.in'], [withParameter({ in: 'path' }), 'actions.0.parameters.1.in'], [withParameter({ type: 'object' }), 'actions.0.parameters.1.type'],
    [withParameter({ name: '__proto__' }), 'actions.0.parameters.1.name'], [withParameter({ name: 'City' }), 'actions.0.parameters.1.name'],
    [{ ...PROGRAM, language: 'ruby' }, 'language'], [{ ...PROGRAM, timeout: 601 }, 'timeout'], [{ ...PROGRAM, secrets: ['NODE_OPTIONS'] }, 'secrets'],
  ] as [unknown, string][]) expect([raw, problem(raw)?.field]).toEqual([raw, field])
  expect(() => readScript(readTool(PROGRAM), ' ')).toThrow('Write the program')
})

test('the path of an action stays a path', () => {
  for (const path of ['', 'cities', '//evil.example', '/a//b', '/../x', '/%2e%2e/x', '/%252e%252e/x', '/a\\b', '/a#b', '/a b', '/{city', '/x?q={city}', '/..%2fx']) expect([path, problem(withAction({ path, parameters: [] }))?.field]).toEqual([path, 'actions.0.path'])
  for (const path of ['/', '/users/@me', '/v1/x:run', '/x?format=json&v=2', '/a/']) expect([path, problem(withAction({ path, parameters: [] }))]).toEqual([path, null])
})

test('a tool cannot set headers that steer the request or say who asks', () => {
  for (const name of ['Host', 'authorization', 'COOKIE', 'X-HTTP-Method-Override', 'Proxy-Authorization', 'X-Forwarded-Host', 'Transfer-Encoding', 'Content-Length', 'a.b']) expect([name, problem(withParameter({ name, in: 'header' }))?.field]).toEqual([name, 'actions.0.parameters.1.name'])
})

test('only https, or this computer without a secret', () => {
  const ok = (address: string, secret = '') => 'address' in cleanAddress(address, secret)
  expect([ok('https://a.example/x'), ok('http://a.example'), ok('http://localhost:8000'), ok('http://127.0.0.1:8000/a'), ok('http://localhost:8000', 'K'), ok('http://localhost.evil.example'), ok('ftp://a.example')]).toEqual([true, false, true, true, false, false, false])
  for (const address of ['https://user:pw@a.example', 'https://a.example/?q', 'https://a.example/#x', 'https://a.example\\@b.example', 'https://a.example/a//b', 'a.example', '', 'https://a.example/ x']) expect([address, ok(address)]).toEqual([address, false])
})

test('names fit the limit of every model API', () => {
  expect([toolNameProblem('my-tool-2'), toolNameProblem('a'.repeat(24))]).toEqual([null, null])
  for (const name of ['', 'My', 'a--b', '-a', 'a_b', 'a/b', '..', 'nul', 'com1', 'a'.repeat(25), 'ż']) expect([name, toolNameProblem(name) === null]).toEqual([name, false])
  const longest = ownName('a'.repeat(24), 'b'.repeat(32))
  expect(longest.length).toBeLessThanOrEqual(64)
  expect(ownNames('own__a-b__get_x')).toEqual({ tool: 'a-b', action: 'get_x' })
  expect(ownNames('mcp__a__b')).toBeNull()
})

test('the input is checked against the parameters', () => {
  const { parameters } = (readTool(API) as ApiTool).actions[0]
  expect(readInput(parameters, { city: 5, days: 3 })).toEqual({ city: '5', days: 3 })
  for (const [input, says] of [[{}, 'city is needed'], [{ city: 'a', days: 1.5 }, 'whole number'], [{ city: 'a', other: 1 }, 'no parameter "other"'], [{ city: {} }, 'must be text'], [[], 'is an object']] as const) expect(() => readInput(parameters, input)).toThrow(says)
  expect(schemaOf(parameters)).toMatchObject({ type: 'object', required: ['city'], properties: { days: { type: 'integer' } } })
})

test('characters that hide or reorder text are spelled out', () => {
  expect(visibleText('a\u202Eb\u200B\r\n\tc\u0000')).toBe('a\\u{202e}b\\u{200b}\n\tc\\u{0}')
})

const request = (input: object, more: object = {}) => {
  const tool = readTool(withAction(more)) as ApiTool
  return buildRequest(tool, tool.actions[0], input)
}

test('no value leads out of the address', () => {
  for (const city of ['..', '.', '%2e%2e', '%252e%252e', '../x', 'a/../../b', 'a\\..\\b', '..%2f..', '%2e%2e%5c', '', 'a\nb', 'a\u0000']) expect(() => request({ city })).toThrow()
  for (const [city, path] of [['Zażółć', '/v1/cities/Za%C5%BC%C3%B3%C5%82%C4%87/days'], ['a/b', '/v1/cities/a%2Fb/days'], ['//evil.example', '/v1/cities/%2F%2Fevil.example/days'], ['@evil.example', '/v1/cities/%40evil.example/days'], ['x?y=1#z', '/v1/cities/x%3Fy%3D1%23z/days'], ['100%', '/v1/cities/100%25/days'], ['v1.2..3', '/v1/cities/v1.2..3/days']]) {
    const url = new URL(request({ city }).url)
    expect([url.origin, url.pathname, url.search, url.hash]).toEqual(['https://api.example.com', path, '', ''])
  }
  const url = new URL(request({ city: 'a', q: 'x&admin=1#y' }, { path: '/c/{city}?v=2', parameters: [{ name: 'city' }, { name: 'q' }] }).url)
  expect([...url.searchParams]).toEqual([['v', '2'], ['q', 'x&admin=1#y']])
})

test('headers take no line breaks, and the body is JSON', () => {
  expect(() => request({ city: 'a', 'X-Units': 'x\r\nHost: evil.example' })).toThrow('line')
  const post = request({ city: 'a', text: 'hi', tags: ['x'] }, { method: 'POST', parameters: [{ name: 'city' }, { name: 'text' }, { name: 'tags', type: 'array' }, { name: 'deep', in: 'query', type: 'array' }] })
  expect([post.method, post.body, post.headers.get('content-type')]).toEqual(['POST', '{"text":"hi","tags":["x"]}', 'application/json'])
})

test('own tools are found in the words of their maker, whatever the language', () => {
  const tool = (name: string, about: string, actions: [string, string][]) => ({ id: `user:${name}`, name, trusted: false, state: 'ready', about, tools: actions.map(([action, description]) => ({ name: action, description, inputSchema: { type: 'object', properties: {} } })) })
  const catalog = buildCatalog([tool('ogrod', 'Rośliny w ogrodzie i ich podlewanie', [['list_plants', 'Lista roślin'], ['water', 'Podlej jedną']]), tool('faktury', 'Żółte faktury klientów', [['find', 'Szuka faktur']])], OWN)
  const names = (query: string) => searchTools(query, undefined, null, catalog.entries).map((hit) => hit.name)
  expect(names('rośliny w ogrodzie')).toContain('own__ogrod__list_plants')
  expect(names('podlewanie')).toEqual(expect.arrayContaining(['own__ogrod__water']))
  expect(names('żółte faktury')[0]).toBe('own__faktury__find')
  // The middle of a word is no match, also behind a letter with a mark.
  expect(names('łte')).not.toContain('own__faktury__find')
  const prompt = catalogPrompt([], { mcp: Array.from({ length: 30 }, (_, at) => ({ ...catalog.categories[0], id: `own/tool-${at}` })) }).split('\n').filter((line) => line.includes('own/'))
  expect(prompt).toHaveLength(1)
  expect(prompt[0]).toContain('and 10 more')
})

test('letters nobody sees are spelled out too', () => {
  for (const char of ['\u3164', '\u115F', '\u1160', '\uFFA0', '\u2800', '\uFE0F', '\u{E0100}', '\u061C', '\u2066']) expect([char.codePointAt(0)!.toString(16), visibleText(`a${char}b`)]).toEqual([char.codePointAt(0)!.toString(16), `a\\u{${char.codePointAt(0)!.toString(16)}}b`])
  expect(visibleText('Zażółć 漢字 😀 é')).toBe('Zażółć 漢字 😀 é')
})

test('a Python program names no other encoding, so what is read is what runs', () => {
  const python = readTool({ kind: 'program', description: 'x', language: 'python' })
  const javascript = readTool({ kind: 'program', description: 'x' })
  for (const script of ['# coding: utf-7\nprint(1)', '#!/usr/bin/python3\n# -*- coding: unicode_escape -*-\nprint(1)', '\uFEFF# vim: set fileencoding=raw_unicode_escape :\nprint(1)', '\f# coding=latin-1\nprint(1)', '#x\r# coding: utf-7\rprint(1)', '# coding: utf-8 coding: utf-7\nprint(1)']) expect(() => readScript(python, script)).toThrow('utf-8')
  for (const script of ['# coding: utf-8\nprint(1)', '# -*- coding: UTF8 -*-\nprint(1)', '# one\n# two\n# coding: latin-1\nprint(1)', 'print("# coding: latin-1")']) expect(readScript(python, script)).toBe(script)
  expect(readScript(javascript, '// coding: utf-7\n1')).toContain('utf-7')
})

test('dots are found beside a broken escape, and no parameter speaks for the app', () => {
  for (const city of ['..%5c..%', '%', '%2e%2e%2f%zz', '%252e%252e%5c%']) if (city !== '%') expect([city, (() => { try { return request({ city }).url } catch { return 'refused' } })()]).toEqual([city, 'refused'])
  for (const name of ['x-sircode-key', 'X-Sircode-Anything']) expect(problem(withParameter({ name, in: 'header' }))?.message).toContain('cannot set this header')
})
