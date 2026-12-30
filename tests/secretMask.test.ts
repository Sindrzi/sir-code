import { expect, test } from 'bun:test'

import { createMask, createStreamMask, formsOf, wholeLetters } from '../electron/secretMask.mjs'

const VALUE = 'cnry/Va+lue "7f3e" & 91xQ=='
const forms = formsOf({ name: 'DEMO_KEY', value: VALUE, username: 'ann' })
const mask = createMask(() => forms)
const MARK = '[secret DEMO_KEY]'

test('hides a value in every common encoding', () => {
  const b64 = Buffer.from(VALUE).toString('base64')
  const seen: Record<string, string> = {
    raw: VALUE,
    base64: b64,
    unpadded: b64.replace(/=+$/, ''),
    base64url: Buffer.from(VALUE).toString('base64url'),
    url: encodeURIComponent(VALUE),
    lowerUrl: encodeURIComponent(VALUE).replace(/%[0-9A-F]{2}/g, (code) => code.toLowerCase()),
    form: new URLSearchParams({ q: VALUE }).toString().slice(2),
    json: JSON.stringify(VALUE).slice(1, -1),
    phpJson: JSON.stringify(VALUE).slice(1, -1).replace(/\//g, '\\/'),
    html: VALUE.replace(/&/g, '&amp;').replace(/"/g, '&quot;'),
    basic: Buffer.from(`ann:${VALUE}`).toString('base64'),
  }
  for (const [how, text] of Object.entries(seen)) expect([how, mask.text(`<${text}>`)]).toEqual([how, `<${MARK}>`])
})

test('hides it in the middle of other base64', () => {
  for (const before of ['', 'a', 'ab', 'abc']) {
    const text = Buffer.from(`${before}${VALUE}, and more`).toString('base64')
    const shown = mask.text(text)
    expect(shown).toContain(MARK)
    expect(Buffer.from(shown.split(MARK).join(''), 'base64').toString()).not.toContain(VALUE.slice(2, 12))
  }
})

test('hides it deep in an answer, also as a name, and leaves pictures', () => {
  const body = { a: [{ [VALUE]: `x${VALUE}y` }], n: 3, ok: true, none: null, dataUrl: 'data:image/png;base64,AAAA' }
  expect(mask.deep(body)).toEqual({ a: [{ [MARK]: `x${MARK}y` }], n: 3, ok: true, none: null, dataUrl: 'data:image/png;base64,AAAA' })
})

test('each line of a longer value counts, but not what all key files share', () => {
  const pem = '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0B\nAQEFAASCBKcwggSjAgEAAoIB\n-----END PRIVATE KEY-----'
  const lines = createMask(() => formsOf({ name: 'PEM', value: pem }))
  expect(lines.text(`-----BEGIN PRIVATE KEY-----\n  2| AQEFAASCBKcwggSjAgEAAoIB`)).toBe('-----BEGIN PRIVATE KEY-----\n  2| [secret PEM]')
})

test('a value cut anywhere across chunks never shows, and nothing else is lost', () => {
  const text = `before ${VALUE} mid ${VALUE}${VALUE} after`
  const want = `before ${MARK} mid ${MARK}${MARK} after`
  for (let a = 0; a <= text.length; a++) {
    const stream = createStreamMask(() => forms)
    expect(stream.push(text.slice(0, a)) + stream.push(text.slice(a)) + stream.end()).toBe(want)
  }
  const slow = createStreamMask(() => forms)
  let out = ''
  for (const char of text) {
    out += slow.push(char)
    expect(out).not.toContain(VALUE.slice(0, 8))
  }
  expect(out + slow.end()).toBe(want)
})

test('a long beginning at the very end is hidden, ordinary text comes out', () => {
  expect(mask.ending(`log: ${VALUE.slice(0, 15)}`)).toBe(`log: ${MARK}`)
  expect(mask.ending('log: cn')).toBe('log: cn')
  expect(mask.ending('nothing here')).toBe('nothing here')
})

test('overlapping values leave nothing over', () => {
  const both = createMask(() => [...formsOf({ name: 'A', value: 'abcdefgh' }), ...formsOf({ name: 'B', value: 'efghijkl' })])
  expect(both.text('-abcdefghijkl-')).toBe('-[secret A]-')
})

test('without secrets texts pass as they are', () => {
  const none = createMask(() => [])
  const body = { a: VALUE }
  expect(none.deep(body)).toBe(body)
  const stream = none.stream()
  expect(stream.push('abc') + stream.end()).toBe('abc')
})

test('letters of several bytes survive the edge of a chunk', () => {
  const bytes = Buffer.from('zażółć 🙂 ok')
  for (let at = 0; at <= bytes.length; at++) {
    const letters = wholeLetters()
    expect(Buffer.concat([letters.push(bytes.subarray(0, at)), letters.push(bytes.subarray(at)), letters.end()]).toString()).toBe('zażółć 🙂 ok')
    const again = wholeLetters()
    expect(again.push(bytes.subarray(0, at)).toString('utf8')).not.toContain('\ufffd')
  }
})

test('in a terminal at most two letters come out before the rest is known', () => {
  const text = `before ${VALUE} after`
  for (let a = 0; a <= text.length; a++) {
    const stream = createStreamMask(() => forms, 3)
    expect(stream.push(text.slice(0, a)) + stream.push(text.slice(a)) + stream.end()).toMatch(/^before (?:cn?)?\[secret DEMO_KEY\] after$/)
  }
})

test('a value that is a word of the answer itself does not break the answer', () => {
  const word = createMask(() => formsOf({ name: 'W', value: 'output' }))
  expect(word.deep({ output: 'the output', list: [{ output: 1 }] })).toEqual({ output: 'the [secret W]', list: [{ '[secret W]': 1 }] })
})

const LONG = `sk-proj-${'aB3dE5fG7hJ9'.repeat(13)}`
test('a piece of a long value is hidden without any sign of a cut', () => {
  const long = createMask(() => formsOf({ name: 'K', value: LONG }))
  for (const size of [20, 80, 100, 120, LONG.length - 1]) {
    expect([size, long.text(`value="${LONG.slice(0, size)}" next`)]).toEqual([size, 'value="[secret K]" next'])
    expect([size, long.text(`…${LONG.slice(-size)}, next`)]).toEqual([size, '…[secret K], next'])
  }
  expect(long.text(Buffer.from(LONG).toString('base64').slice(0, 76))).toBe('[secret K]')
  // The same in a stream that breaks anywhere.
  const text = `a ${LONG.slice(0, 80)}\nb`
  for (let at = 0; at <= text.length; at++) {
    const stream = long.stream()
    expect(stream.push(text.slice(0, at)) + stream.push(text.slice(at)) + stream.end()).toBe('a [secret K]\nb')
  }
})

test('what many values begin with stays readable', () => {
  const url = 'https://hooks.example.com/services/T0AA11/B0CC22/kkeeyyKKEEYY1234'
  const token = `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${'pAyLoAd0'.repeat(6)}.sIgNaTuRe123456789`
  const db = 'postgres://shop:hunter2hunter2hunter2@db.example.com/shop?sslmode=require'
  const all = createMask(() => [url, token, db].flatMap((value, n) => formsOf({ name: `S${n}`, value })))
  for (const text of ['https://hooks.example.com/docs', 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJvdGhlciI6MX0.x', 'postgres://other:pw@db.example.org/x?sslmode=require']) expect(all.text(text)).toBe(text)
  expect(all.text(url.slice(0, 55))).not.toContain('T0AA11')
  expect(all.text(db.slice(0, 40))).not.toContain('hunter2')
})

test('in a longer value, what a telling name or a random look marks as secret is hidden by itself', () => {
  const value = 'user: shop\npassword: aZ9x\ntoken: "Qq7wEe"\nexport API_PASS=s3cret-pass\nregion_code=k7Qp2Lx9Vb4Nt6Rz\nhost: localhost\nssl: require\n[default]\n-----BEGIN X-----'
  const lines = createMask(() => formsOf({ name: 'CONF', value }))
  for (const line of ['password: aZ9x', 'token: "Qq7wEe"', 'export API_PASS=s3cret-pass', 'region_code=k7Qp2Lx9Vb4Nt6Rz']) expect(lines.text(`  7| ${line}`)).toContain('[secret CONF]')
  expect(lines.text('login with Qq7wEe or s3cret-pass or k7Qp2Lx9Vb4Nt6Rz')).toBe('login with [secret CONF] or [secret CONF] or [secret CONF]')
  for (const line of ['user: shop', 'host: localhost', 'ssl: require']) expect(lines.text(line)).toBe(line)
  expect(lines.text(`<${value}>`)).toBe('<[secret CONF]>')
})

test('a plain word behind a telling name is hidden only together with the name', () => {
  const lines = createMask(() => formsOf({ name: 'CONF', value: 'name: my-shop\npassword: sunshine\nauth_uri: https://accounts.example.com/o/oauth2/auth\nsecret_name: my-shop' }))
  expect(lines.text('password: sunshine')).toBe('[secret CONF]')
  for (const text of ['The sunshine in my-shop', 'https://accounts.example.com/o/oauth2/auth']) expect(lines.text(text)).toBe(text)
})

const base64 = (letters: number, seed: number) => {
  let at = seed
  return Array.from({ length: letters }, () => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'[(at = (at * 1103515245 + 12345) % 2147483648) >> 16 & 63]).join('')
}
const pemOf = (seed: number) => `-----BEGIN PRIVATE KEY-----\n${base64(1624, seed).match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----\n`

test('of a service account only the key and its id are hidden', () => {
  const pem = pemOf(7)
  const account = {
    type: 'service_account', project_id: 'my-shop', private_key_id: '3f9a0c5be7d1428896aa01cd4e6b72f05d8e913a', private_key: pem,
    client_email: 'deploy-bot@my-shop.iam.gserviceaccount.com', client_id: '104567890123456789012', auth_uri: 'https://accounts.google.com/o/oauth2/auth',
    token_uri: 'https://oauth2.googleapis.com/token', auth_provider_x509_cert_url: 'https://www.googleapis.com/oauth2/v1/certs',
    client_x509_cert_url: 'https://www.googleapis.com/robot/v1/metadata/x509/deploy-bot%40my-shop.iam.gserviceaccount.com', universe_domain: 'googleapis.com',
  }
  // As downloaded, and on one line.
  for (const value of [JSON.stringify(account, null, 2), JSON.stringify(account)]) {
    const gcp = createMask(() => formsOf({ name: 'GCP', value }))
    expect(gcp.text(value)).toBe('[secret GCP]')
    expect(gcp.text(JSON.stringify(JSON.parse(value), null, 4))).not.toMatch(/3f9a0c5b|MII|[A-Za-z0-9+/]{40}/)
    expect(gcp.text(`id 3f9a0c5be7d1428896aa01cd4e6b72f05d8e913a.`)).toBe('id [secret GCP].')
    expect(gcp.text(pem)).toBe('[secret GCP]')
    for (const line of pem.split('\n').slice(1, -2)) if (line.length >= 12) expect(gcp.text(`  4| ${line}`)).toBe('  4| [secret GCP]')
    const open = ['{ "name": "my-shop", "projectId": "my-shop", "url": "https://my-shop.web.app" }', '"type": "service_account",', '  "project_id": "my-shop",', ...Object.entries(account).filter(([key]) => !key.startsWith('private')).map(([, each]) => String(each)), 'my-shop.iam.gserviceaccount.com', '-----BEGIN PRIVATE KEY-----']
    for (const text of open) expect(gcp.text(text)).toBe(text)
  }
})

test('beginnings that everybody knows are not hidden by themselves', () => {
  const tail = 'x9Yk2LmQ7wEe4RtB8uNc3Vf6'
  for (const start of ['sk-ant-api03-', 'sk-proj-', 'ghp_', 'github_pat_', 'sk_live_', 'AKIA', 'glpat-', 'DefaultEndpointsProtocol=https;AccountName=shop;AccountKey=']) {
    const value = start + tail
    const known = createMask(() => formsOf({ name: 'K', value }))
    const doc = `Keys start with ${start} and are long: ${start}xxxx, ${start}…`
    expect(known.text(doc)).toBe(doc)
    expect(known.ending(`Keys start with ${start}`)).toBe(`Keys start with ${start}`)
    expect(known.text(`it is ${value}`)).toBe('it is [secret K]')
    expect(known.text(`cut ${value.slice(0, start.length + 16)} here`)).toBe('cut [secret K] here')
    expect(known.ending(`cut ${value.slice(0, start.length + 9)}`)).toBe('cut [secret K]')
  }
})

test('many long values do not make it slow', () => {
  const known = Array.from({ length: 200 }, (_, n) => formsOf({ name: 'OLD', value: pemOf(n + 1) })).flat()
  const slow = createMask(() => known)
  const text = Array.from({ length: 2_000 }, (_, n) => `  const value${n} = await load("src/module-${n}.ts", { retries: 3, sk: true }) // line`).join('\n')
  // The first call also builds the index; the best of three leaves other work on the computer out.
  const best = (work: () => void) => Math.min(...[1, 2, 3].map(() => {
    const started = performance.now()
    work()
    return performance.now() - started
  }))
  expect(slow.text(`${text}\n${pemOf(200)}`)).toBe(`${text}\n[secret OLD]`)
  expect(best(() => void slow.text(text))).toBeLessThan(100)
  expect(best(() => {
    const stream = slow.stream()
    for (let n = 0; n < 100; n++) stream.push(text.slice(n * 100, n * 100 + 100))
    stream.end()
  })).toBeLessThan(100)
})

test('random values broken anywhere never show in a stream, and nothing else is lost', () => {
  let seed = 11
  const next = (below: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % below
  for (let round = 0; round < 3_000; round++) {
    const values = Array.from({ length: 1 + next(3) }, () => Array.from({ length: 4 + next(9) }, () => 'abcA1'[next(5)]).join(''))
    if (round % 3 === 0) values.push(values[0].slice(1) + 'b')
    const all = values.flatMap((value, n) => formsOf({ name: `N${n}`, value }))
    const text = Array.from({ length: 8 }, () => (next(2) ? values[next(values.length)] : 'abcA1 '[next(6)].repeat(next(3)))).join('')
    const want = createMask(() => all).text(text)
    for (const value of values) expect(want.replace(/\[secret N\d\]/g, '|')).not.toContain(value)
    const stream = createStreamMask(() => all)
    let out = ''
    for (let at = 0; at < text.length; ) {
      const size = 1 + next(5)
      out += stream.push(text.slice(at, at + size))
      at += size
    }
    out += stream.end()
    for (const value of values) expect(out.replace(/\[secret N\d\]/g, '|')).not.toContain(value)
    // Only a beginning at the very end may be hidden in addition.
    const same = out === want || want.startsWith(out.replace(/\[secret N\d\]$/, ''))
    expect([text, values, want, out, same]).toEqual([text, values, want, out, true])
  }
})

test('an ordinary text beside a secret with many lines stays as it is', () => {
  const value = 'user: shop\npassword: aZ9x-81kd\nhost: localhost\nport: 5432\nssl: require\nenv: production\n[default]\n-----BEGIN PRIVATE KEY-----\n-----END PRIVATE KEY-----\n----------\n{\n}'
  const lines = createMask(() => formsOf({ name: 'CONF', value }))
  const text = ['# How to run the shop', 'user: admin', 'Open http://localhost:5432 for the production copy.', 'ssl: prefer, or require', '[default]', '-----BEGIN PRIVATE KEY-----', '-----END PRIVATE KEY-----', '----------', 'const password = readPassword()', 'function shop() {', '}'].join('\n')
  expect(lines.text(text)).toBe(text)
})

test('a value without a name has its own mark', () => {
  const old = createMask(() => [...formsOf({ name: 'NOW', value: 'value-one' }), ...formsOf({ name: '', value: 'value-two', mark: '[old secret]' })])
  expect(old.text('value-one value-two')).toBe('[secret NOW] [old secret]')
  const stream = old.stream()
  expect(stream.push('value-t') + stream.push('wo') + stream.end()).toBe('[old secret]')
})

test('a password inside an address or a login is hidden, wherever it stands in a secret', () => {
  const pass = 'Sunshine2026'
  const block = (line: string) => `PORT=3000\nNODE_ENV=production\n${line}`
  for (const [value, line] of [
    [block(`DATABASE_URL=postgres://shop:${pass}@db.example.com:5432/shop`), `DATABASE_URL=postgres://shop:${pass}@db.example.com:5432/shop`],
    [block(`MONGO=mongodb+srv://shop:${pass}@cluster0.example.net/x # live`), `MONGO=mongodb+srv://shop:${pass}@cluster0.example.net/x`],
    [block(`postgres://shop:${pass}@db.example.com/shop`), `could not reach postgres://shop:${pass}@db.example.com/shop`],
    [block(`admin:${pass}`), `admin:${pass}`],
    [block(`db.example.com:5432:shop:ann:${pass}`), `db.example.com:5432:shop:ann:${pass}`],
    [JSON.stringify({ database: `postgres://shop:${pass}@db.example.com/shop` }), `"postgres://shop:${pass}@db.example.com/shop"`],
    [`postgres://shop:${pass}@db.example.com/shop`, `{"password": "${pass}"}`],
    [`Server=db.example.com;User=shop;Password=${pass};Encrypt=yes`, `Password=${pass}`],
    [block(`DB_PASSWORD=${pass} # the live one`), `DB_PASSWORD=${pass}`],
    [block(`$env:DB_PASSWORD="${pass}"`), `it is ${pass}`],
    [`-----BEGIN PRIVATE KEY-----\\n${pass}abcDEF1234567890\\n-----END PRIVATE KEY-----\\n`, `${pass}abcDEF1234567890`],
  ]) {
    const out = createMask(() => formsOf({ name: 'ENV_FILE', value: value! })).text(line!)
    expect(out).not.toContain(pass)
    expect(out).toContain('[secret ENV_FILE]')
  }
  const mask = createMask(() => formsOf({ name: 'ENV_FILE', value: block('HOST=db.example.com:5432\nSITE=https://shop.example.com/a\nWHO=ann@example.com\nredis:6379\nIMAGE=node') }))
  for (const text of ['db.example.com:5432', 'https://shop.example.com/a', 'ann@example.com', 'redis:6379', 'PORT=3000', 'NODE_ENV=production']) expect(mask.text(text)).toBe(text)
})
