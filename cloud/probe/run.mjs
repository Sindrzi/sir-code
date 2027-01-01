// Deploys the probe, asks it for measurements and prints each as one JSON line.
//
//   CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… node cloud/probe/run.mjs deploy
//   … node cloud/probe/run.mjs budget | turn | long | limit | slow | cpu | renewal | worker | size | hold | redeploy | beat | recorded
//   … node cloud/probe/run.mjs delete
//
// Behind a proxy, set NODE_USE_ENV_PROXY=1 as well.

import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const NAME = 'sir-code-probe'
const API = 'https://api.cloudflare.com/client/v4'
const account = process.env.CLOUDFLARE_ACCOUNT_ID
if (!account || !process.env.CLOUDFLARE_API_TOKEN) throw new Error('Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.')

// The run's secret, outside the repository and readable only by its owner.
const secretFile = process.env.PROBE_SECRETS ?? join(tmpdir(), 'sir-code-probe.json')
const secret = () => JSON.parse(readFileSync(secretFile, 'utf8')).PROBE_SECRET
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const print = (line) => console.log(JSON.stringify({ time: new Date().toISOString(), ...line }))

async function api(path, init = {}) {
  const response = await fetch(`${API}/accounts/${account}${path}`, { ...init, headers: { authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, 'content-type': 'application/json' } })
  const body = await response.json()
  // Only the codes: the messages can name the account.
  if (!body.success) throw new Error(`${path.split('?')[0]}: ${response.status}, codes ${body.errors?.map((error) => error.code).join(' ')}`)
  return body.result
}

function wrangler(...args) {
  try {
    return execFileSync('npx', ['wrangler', ...args, '-c', new URL('wrangler.jsonc', import.meta.url).pathname], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (error) {
    // The rest of what it says can name the account. Its own log has it.
    throw new Error(`wrangler ${args[0]} failed: ${/\[code: \d+\]/.exec(String(error.stderr))?.[0] ?? 'no code given'}`)
  }
}

function deploy() {
  if (!existsSync(secretFile)) writeFileSync(secretFile, JSON.stringify({ PROBE_SECRET: randomBytes(32).toString('hex') }), { mode: 0o600 })
  const build = randomBytes(2).toString('hex')
  const out = wrangler('deploy', '--secrets-file', secretFile, '--define', `BUILD:"${build}"`)
  print({ measured: 'deploy', build, size: /Total Upload: (.*)/.exec(out)?.[1], startup: /Startup Time: (.*)/.exec(out)?.[1] })
}

let base
async function ask(path, body) {
  base ??= `https://${NAME}.${(await api('/workers/subdomain')).subdomain}.workers.dev`
  const init = { headers: { 'x-probe-secret': secret() }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) }
  const response = await fetch(`${base}${path}`, init)
  return { status: response.status, text: await response.text() }
}
async function marks(object) {
  // A new address answers with Cloudflare's own error page for the first moments.
  for (let attempt = 1; ; attempt++) {
    const { status, text } = await ask(`/object/${object}/marks`)
    if (status === 200) return JSON.parse(text)
    if (attempt === 10) throw new Error(`marks: ${status} ${text.slice(0, 100)}`)
    await pause(2000)
  }
}

async function seed(object, chats = 1) {
  const { status, text } = await ask(`/object/${object}/seed?chats=${chats}`)
  if (status !== 200) throw new Error(`seed: ${status} ${text.slice(0, 100)}`)
  return JSON.parse(text)
}

/**
 * Starts a job in an object and waits for its last mark, or for the retry of a
 * killed alarm. Looking is a request too: it keeps the object awake and may
 * renew its limits, so nothing looks before `blind` ms have passed. With
 * `every`, one small request does come in that often meanwhile.
 */
async function run(object, place, job, { limit = 60_000, blind = 0, every = 0 } = {}) {
  const answer = await ask(`/object/${object}/${place === 'alarm' ? 'job' : 'now'}`, job)
  for (const until = Date.now() + blind; Date.now() < until; ) {
    await pause(Math.min(every || blind, until - Date.now()))
    if (every) await ask(`/object/${object}/ping`)
  }
  const last = job.then?.id ?? job.id
  for (const until = Date.now() + limit; Date.now() < until; await pause(1000)) {
    const rows = (await marks(object)).filter((row) => row.job.startsWith(job.id) || row.job === last)
    if (rows.some((row) => (row.job === last && row.step === 'end') || row.step === 'retry' || row.step === 'threw') || (place !== 'alarm' && answer.status !== 200)) return { status: answer.status, rows }
  }
  return { status: answer.status, rows: await marks(object), timedOut: true }
}

/** Prints what a job left behind, without the marks that only say it goes on. The clock stands still in a run that never waits. */
function report(measured, { status, rows, timedOut }) {
  const start = rows[0]?.at
  const quiet = new Set(['step', 'beat', 'row'])
  const turns = rows.filter((row) => row.step === 'turn').map((row) => JSON.parse(row.data))
  const failed = turns.filter((turn) => turn.failed || turn.status !== 200 || turn.saved !== turn.letters).length
  print({
    measured,
    ...(timedOut ? { timedOut } : {}),
    ...(status === 200 ? {} : { failedWith: status }),
    ...(turns.length ? { turns: turns.length, failedTurns: failed } : {}),
    lives: new Set(rows.map((row) => row.life)).size,
    goingOn: rows.filter((row) => quiet.has(row.step)).length,
    marks: rows.filter((row, at) => !quiet.has(row.step) || (rows[at + 1] && !quiet.has(rows[at + 1].step))).map((row) => `${row.at - start} ${row.step} ${row.data}`.trim()),
  })
}

/** One round of the loop takes about 0.15 ms of CPU. */
const rounds = (ms) => Math.max(1, Math.round(ms / 0.15))

/**
 * What the platform itself recorded, some minutes later. The CPU of a run that
 * waits is right only in the figures per minute; per run it is too low.
 */
async function recorded(minutes) {
  const query = `query($a: string!, $f: Time!, $t: Time!) { viewer { accounts(filter: { accountTag: $a }) {
    durableObjectsInvocationsAdaptiveGroups(limit: 2000, orderBy: [datetime_ASC], filter: { datetime_geq: $f, datetime_leq: $t }) { sum { requests wallTime } quantiles { cpuTimeP99 } dimensions { datetime name type status } }
    durableObjectsPeriodicGroups(limit: 2000, filter: { datetime_geq: $f, datetime_leq: $t }) { sum { cpuTime activeTime exceededCpuErrors } dimensions { datetimeMinute name } }
    workersInvocationsAdaptive(limit: 2000, orderBy: [datetime_ASC], filter: { scriptName: "${NAME}", datetime_geq: $f, datetime_leq: $t }) { sum { requests } quantiles { cpuTimeP99 } dimensions { datetime status } }
  } } }`
  const variables = { a: account, f: new Date(Date.now() - minutes * 60_000).toISOString(), t: new Date().toISOString() }
  const response = await fetch(`${API}/graphql`, { method: 'POST', headers: { authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ query, variables }) })
  const { data, errors } = await response.json()
  if (errors) throw new Error(`analytics: ${errors.length} errors`)
  const [found] = data.viewer.accounts
  // A minute can be missing from the figures, so the minutes are named.
  const objects = new Map()
  for (const { sum, dimensions } of found.durableObjectsPeriodicGroups) {
    const total = objects.get(dimensions.name) ?? { cpuMs: 0, activeMs: 0, exceededCpu: 0, minutes: [] }
    total.cpuMs += sum.cpuTime / 1000
    total.activeMs += sum.activeTime / 1000
    total.exceededCpu += sum.exceededCpuErrors
    total.minutes.push(`${dimensions.datetimeMinute.slice(11, 16)} ${Math.round(sum.cpuTime / 1000)}`)
    objects.set(dimensions.name, total)
  }
  return { objects, runs: found.durableObjectsInvocationsAdaptiveGroups, worker: found.workersInvocationsAdaptive }
}

const tag = randomBytes(2).toString('hex')
/** Every measurement gets a name of its own, and usually an object of its own. */
const alarm = async (name, job, { object = `${name}-${tag}`, ...wait } = {}) => report(name, await run(object, 'alarm', { id: `${name}-${tag}`, ...job }, wait))

const measurements = {
  deploy,
  // The first minutes after a deploy still reach the version before: wait five.
  async budget() {
    const next = (name, job) => ({ ...job, then: { ...job, id: `${name}-next-${tag}` } })
    const count = (name, job, wait) => alarm(name, next(name, { kind: 'count', ...job }), wait)
    for (const round of [1, 2, 3]) await count(`budget-${round}`, { to: 'public', max: 60 }, { blind: 20_000 })
    // Slow enough for other requests to come in between: 40 s for 160.
    for (const round of [1, 2]) {
      await count(`budget-slow-alone-${round}`, { to: 'public', max: 160, wait: 250 }, { blind: 130_000 })
      await count(`budget-slow-asked-${round}`, { to: 'public', max: 160, wait: 250 }, { blind: 130_000, every: 3000 })
    }
    await alarm('budget-self', { kind: 'count', to: 'public', max: 60, self: true }, { blind: 20_000 })
    await count('budget-object-alone', { to: 'object', max: 3000 }, { blind: 60_000 })
    await count('budget-object-asked', { to: 'object', max: 3000 }, { blind: 60_000, every: 1000 })
    await alarm('budget-trace', { kind: 'count', to: 'trace', max: 55 }, { blind: 20_000 })
    await alarm('budget-storage', { kind: 'count', to: 'storage', max: 3000 }, { blind: 90_000 })
  },
  // `mode`: pieces, letters per piece, pieces per write, ms between writes, tool calls first, extra bytes per piece.
  async turn() {
    for (const round of [1, 2, 3]) {
      for (const [name, mode] of [['short', '1-50-1-0-0-0'], ['ordinary', '824-4-1-0-0-0'], ['ordinary-paced', '824-4-1-3-0-0'], ['tools39', '1-50-1-0-39-0']]) {
        const object = `${name}-${round}-${tag}`
        await seed(object)
        await alarm(`${name}-${round}`, { kind: 'turn', mode, times: 1 }, { blind: 15_000 })
      }
    }
  },
  /** Answers of 200,000 letters, one piece per write, each kind in three objects of its own. */
  async long() {
    // The app gives a model 240 s, so the answers at 20 ms fail there, after some 12,000 pieces.
    const kinds = [
      ['at-once', '50000-4-1-0-0-0', 1, 3],
      ['3ms', '50000-4-1-3-0-0', 1, 8],
      ['3ms-padded', '50000-4-1-3-0-250', 1, 8],
      ['3ms-large-pieces', '10000-20-1-3-0-0', 1, 3],
      ['20ms', '25000-8-1-20-0-0', 1, 12],
      ['3ms-three', '50000-4-1-3-0-0', 3, 10],
      ['20ms-three', '25000-8-1-20-0-0', 3, 12],
    ]
    const jobs = kinds.flatMap(([name, mode, chats, minutes]) => [1, 2, 3].map((round) => ({ name: `long-${name}-${round}`, mode, chats, minutes })))
    for (const { name, chats } of jobs) await seed(`${name}-${tag}`, chats)
    await Promise.all([
      ...jobs.map(({ name, mode, chats, minutes }) => alarm(name, { kind: 'turn', mode, times: 1, chats }, { blind: minutes * 60_000, limit: 5 * 60_000 })),
      alarm('read-3ms', { kind: 'read', mode: '50000-4-1-3-0-0' }, { blind: 8 * 60_000 }),
      alarm('read-20ms', { kind: 'read', mode: '25000-8-1-20-0-0' }, { blind: 12 * 60_000 }),
    ])
  },
  /** Half as much again as a segment may hold, 15,000 pieces: in one reply, and shared by three at once. */
  async limit() {
    const kinds = [
      ['one-3ms-padded', '15000-4-1-3-0-250', 1],
      ['three-3ms', '5000-4-1-3-0-0', 3],
      ['three-20ms', '5000-8-1-20-0-0', 3],
      ['three-40ms', '5000-8-1-40-0-0', 3],
    ]
    const jobs = kinds.flatMap(([name, mode, chats]) => [1, 2, 3, 4].map((round) => ({ name: `limit-${name}-${round}`, mode, chats })))
    for (const { name, chats } of jobs) await seed(`${name}-${tag}`, chats)
    await Promise.all(jobs.map(({ name, mode, chats }) => alarm(name, { kind: 'turn', mode, times: 1, chats }, { blind: 5 * 60_000 })))
  },
  /** Slow answers, three at once: what an alarm costs per minute when few pieces come. */
  async slow() {
    const kinds = [['one-100ms', '2300-8-1-100-0-0', 1], ['three-100ms', '2300-8-1-100-0-0', 3], ['three-400ms', '575-8-1-400-0-0', 3]]
    const jobs = kinds.flatMap(([name, mode, chats]) => [1, 2, 3, 4].map((round) => ({ name: `slow-${name}-${round}`, mode, chats })))
    for (const { name, chats } of jobs) await seed(`${name}-${tag}`, chats)
    await Promise.all(jobs.map(({ name, mode, chats }) => alarm(name, { kind: 'turn', mode, times: 1, chats }, { blind: 5 * 60_000 })))
  },
  async cpu() {
    for (let round = 0; round < 3; round++) {
      for (const ms of [5, 10, 20, 50, 100, 500, 2000, 10_000, 40_000]) {
        for (const place of ['alarm', 'request']) {
          const name = `${place}-${ms}ms-${round}`
          report(name, await run('burner', place, { id: `${name}-${tag}`, kind: 'burn', rounds: rounds(ms) }, { blind: 2000, limit: 60_000 }))
        }
      }
    }
  },
  /** The same 90 s of work in small parts, alone and with a request coming in every 10 s. */
  async renewal() {
    const work = { kind: 'burn', rounds: rounds(150), steps: 600 }
    // A new object is often reset in its first seconds of work.
    await alarm('renewal-first', { ...work, steps: 60 }, { object: `renewal-${tag}`, blind: 30_000 })
    for (const round of [1, 2]) {
      await alarm(`renewal-alone-${round}`, work, { object: `renewal-${tag}`, blind: 130_000 })
      await alarm(`renewal-asked-${round}`, work, { object: `renewal-${tag}`, blind: 130_000, every: 10_000 })
    }
  },
  /** Work no alarm waits for, with a new alarm every 10 s: requests, CPU, and a stream that is silent for 18 minutes. */
  async beat() {
    const beat = (name, work, minutes) => {
      const id = `${name}-${tag}`
      return alarm(name, { kind: 'beat', every: 10, works: [{ id: `${id}-work`, ...work }] }, { blind: minutes * 60_000, limit: 2 * 60_000 })
    }
    await Promise.all([
      ...[1, 2].map((round) => beat(`beat-requests-${round}`, { kind: 'count', to: 'public', max: 300, wait: 250 }, 3)),
      ...[1, 2, 3].map((round) => beat(`beat-cpu-${round}`, { kind: 'burn', rounds: rounds(150), steps: 600 }, 4)),
      ...[1, 2].map((round) => beat(`beat-silent-${round}`, { kind: 'hold', stream: 'worker', minutes: 18 }, 19)),
    ])
  },
  /** The Worker in front of the objects has a limit of its own. One run a second, so that the figures can be told apart. */
  async worker() {
    const from = Date.now()
    const answers = []
    for (const ms of [1, 2, 4, 7, 10, 20, 50]) {
      for (let at = 0; at < 30; at++, await pause(1100)) answers.push({ nominalMs: ms, status: (await ask('/burn', { id: 'worker', rounds: rounds(ms) })).status })
      print({ measured: 'worker', nominalMs: ms, refused: answers.filter((answer) => answer.nominalMs === ms && answer.status !== 200).length, of: 30 })
    }
    await pause(5 * 60_000)
    const { worker } = await recorded((Date.now() - from) / 60_000)
    for (const { sum, quantiles, dimensions } of worker) print({ recorded: 'worker', at: dimensions.datetime, status: dimensions.status, runs: sum.requests, cpuMs: quantiles.cpuTimeP99 / 1000 })
  },
  async size() {
    print({ measured: 'size', rows: JSON.parse((await ask(`/object/size-${tag}/size`)).text), chat: await seed(`chat-${tag}`) })
  },
  async hold() {
    const wait = { blind: 18 * 60_000, limit: 5 * 60_000 }
    await Promise.all([
      alarm('silent-worker', { kind: 'hold', stream: 'worker', minutes: 16 }, wait),
      alarm('silent-worker-beat', { kind: 'hold', stream: 'worker', minutes: 16, beat: 20 }, wait),
      alarm('silent-object', { kind: 'hold', stream: 'object', minutes: 16 }, wait),
      alarm('ping-worker', { kind: 'hold', stream: 'worker', minutes: 16, ping: 20 }, wait),
      alarm('no-stream', { kind: 'hold', stream: 'none', minutes: 16, beat: 20 }, wait),
    ])
  },
  async redeploy() {
    const held = alarm('redeploy', { kind: 'hold', stream: 'worker', minutes: 5, ping: 5, beat: 1 }, { blind: 5 * 60_000 })
    await pause(20_000)
    print({ measured: 'redeploy', at: Date.now() })
    deploy()
    await held
  },
  /** Cloudflare's figures come some minutes late. */
  async recorded() {
    const { objects, runs } = await recorded(Number(process.argv[3] ?? 60))
    for (const [name, total] of objects) print({ recorded: 'object', name, ...total })
    for (const { sum, quantiles, dimensions } of runs) if (dimensions.type === 'alarm' || dimensions.status !== 'success') print({ recorded: 'run', ...dimensions, runs: sum.requests, wallMs: sum.wallTime / 1000, cpuMs: quantiles.cpuTimeP99 / 1000 })
  },
  async delete() {
    // Not `wrangler delete`: it also looks through KV, which the token need not allow.
    await api(`/workers/scripts/${NAME}?force=true`, { method: 'DELETE' })
    rmSync(secretFile, { force: true })
    // Other Workers on the account are none of the probe's business.
    const workers = (await api('/workers/scripts')).filter(({ id }) => id === NAME).length
    const namespaces = (await api('/workers/durable_objects/namespaces')).filter(({ script }) => script === NAME).length
    print({ measured: 'delete', workersLeft: workers, namespacesLeft: namespaces })
  },
}

const wanted = measurements[process.argv[2]]
if (!wanted) throw new Error(`Say what to do: ${Object.keys(measurements).join(', ')}.`)
await wanted()
