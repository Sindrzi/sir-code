// The person's perchance.org/api-gen page, reached as that page is: over MQTT
// 3.1.1 with TLS, through a public broker. Anyone who knows the topic can read
// what goes through it and can answer in the page's place.

import { randomUUID } from 'node:crypto'
import tls from 'node:tls'

export const BROKER = 'broker.emqx.io'
const MAX_PACKET = 2_097_152

const field = (text) => {
  const data = Buffer.from(text)
  return Buffer.concat([Buffer.from([data.length >> 8, data.length & 255]), data])
}

/** One MQTT packet. */
export function packet(command, body) {
  const header = [command]
  let size = body.length
  do {
    const digit = size % 128
    size = Math.floor(size / 128)
    header.push(digit + (size ? 128 : 0))
  } while (size)
  return Buffer.concat([Buffer.from(header), body])
}

/** The whole packets at the start of `buffer`, and what is left of it. */
export function readPackets(buffer) {
  const packets = []
  let at = 0
  for (;;) {
    let size = 0
    let next = at + 1
    let done = false
    for (let i = 0; i < 4 && next < buffer.length; i++) {
      const digit = buffer[next++]
      size += (digit & 127) * 128 ** i
      if (digit < 128) {
        done = true
        break
      }
      if (i === 3) throw new Error('The broker sent a packet with a bad size.')
    }
    if (size > MAX_PACKET) throw new Error('The broker sent a packet that is too large.')
    if (!done || next + size > buffer.length) break
    packets.push({ command: buffer[at], body: buffer.subarray(next, next + size) })
    at = next + size
  }
  return { packets, rest: buffer.subarray(at) }
}

const httpsAddress = (url) => typeof url === 'string' && /^https:\/\/\S+$/.test(url)
const count = (n) => Number.isInteger(n) && n >= 1 && n <= 4096

/** Keeps only what has an https address. */
const pictures = (list) => (Array.isArray(list) ? list.filter((item) => httpsAddress(item?.url)) : [])

/** Gathers numbered pieces of one answer; gives them in order once all are here. */
function pieces(numberKey, totalKey) {
  const got = new Map()
  let total = 0
  return (event) => {
    const n = event[numberKey] ?? 1
    if (!count(n)) return undefined
    got.set(n, event)
    if (count(event[totalKey])) total = event[totalKey]
    else if (event.complete || event[numberKey] === undefined) total = n
    if (!total || got.size < total) return undefined
    return [...got.keys()].sort((a, b) => a - b).map((key) => got.get(key))
  }
}

// What the page calls the event that answers each request that is not a job.
const SINGLE = { ping: 'pong', status: 'status', hello: 'hello', workers: 'workers', styles: 'styles', tokens: 'tokens', config: 'config', cancel: 'cancelled' }

/** Reads the events of one request, and returns the answer once it is whole. */
function reader(type, params, id) {
  const images = new Map()
  const texts = new Map()
  const chunks = pieces('chunk', 'chunks')
  const parts = pieces('part', 'parts')
  let plan
  const image = (event) => images.set(event.index ?? event.url, event)
  const gathered = () => [...images.values()].sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).map(({ id: _, type: __, ok: ___, t: ____, n: _____, bridge: ______, ...rest }) => rest)
  const text = (event) => {
    const task = event.task ?? 0
    if (!texts.has(task)) texts.set(task, { label: event.label, join: pieces('part', 'parts'), text: undefined })
    const entry = texts.get(task)
    const whole = entry.join(event)
    if (whole) entry.text = whole.map((piece) => String(piece.text ?? '')).join('')
  }
  const written = () => [...texts].sort(([a], [b]) => a - b).map(([task, entry]) => ({ task, label: entry.label, text: entry.text }))

  const job = (event) => {
    if (event.type === 'image' && httpsAddress(event.url)) image(event)
    else if (event.type === 'text') text(event)
    else if (type === 'agent' && event.type === 'agentPlan') plan = event.plan
    else if (type === 'agent' && event.type === 'agentResult') {
      if (!httpsAddress(event.url)) throw new Error('The answer holds no image.')
      const { url, images: variants, score, judge, rounds, width, height, temporary } = event
      return { url, images: variants ? pictures(variants) : undefined, score, judge, rounds, width, height, temporary, plan: event.plan ?? plan }
    } else if (type === 'generate' && (event.type === 'result' || event.type === 'preview')) {
      const whole = chunks(event)
      if (event.type === 'result') pictures(event.images).forEach(image)
      if (!whole) return undefined
      if (event.type === 'preview') return { preview: whole.flatMap((piece) => piece.jobs ?? []), warnings: whole[0].warnings }
      if (!images.size) throw new Error(whole[0].failed?.length ? `No image was made: ${JSON.stringify(whole[0].failed)}` : 'The answer holds no image.')
      return { images: gathered(), failed: whole[0].failed, warnings: whole[0].warnings, cancelled: whole[0].cancelled || undefined }
    } else if (type === 'text' && event.type === 'textResult') {
      const whole = chunks(event)
      if (!whole) return undefined
      const expected = whole.flatMap((piece) => piece.texts ?? [])
      const done = written()
      if (expected.some((meta) => done.find((entry) => entry.task === meta.task)?.text === undefined)) throw new Error('The whole text did not arrive.')
      if (!done.length) throw new Error(whole[0].failed?.length ? `No text was written: ${JSON.stringify(whole[0].failed)}` : 'No text was written.')
      return { texts: done, failed: whole[0].failed, warnings: whole[0].warnings }
    }
    return undefined
  }

  return (event) => {
    if (type === 'resend') {
      if (event.id === id && event.type === 'resent') return { images: gathered(), texts: written(), count: event.count }
      if (event.id === params.target) {
        if (event.type === 'image' && httpsAddress(event.url)) image(event)
        else if (event.type === 'result') pictures(event.images).forEach(image)
        else if (event.type === 'text') text(event)
        else if (event.type === 'agentResult' && httpsAddress(event.url)) image(event)
      }
      return undefined
    }
    if (type === 'generate' || type === 'text' || type === 'agent') return job(event)
    if (type === 'stats' || type === 'help') {
      if (event.type !== type) return undefined
      const whole = parts(event)
      return whole && Object.assign({}, ...whole.map(({ id: _, type: __, ok: ___, t: ____, n: _____, part: ______, parts: _______, complete: ________, ...rest }) => rest))
    }
    if (event.type !== SINGLE[type]) return undefined
    const { id: _, type: __, ok: ___, t: ____, n: _____, bridge: ______, ...rest } = event
    return rest
  }
}

/**
 * Sends one request to the page and waits for its whole answer. `type` is one
 * of the page's request types and `params` its fields. `timeoutMs` is how long
 * the page may stay silent, not how long the whole answer may take.
 */
export function ask({ topic, token, type, params = {}, adminKey, timeoutMs = SINGLE[type] ? 20_000 : 240_000, signal, connect = () => tls.connect({ host: BROKER, port: 8883, servername: BROKER }) }) {
  if (!topic || !token) return Promise.reject(new Error('The topic and the token of the api-gen page are needed.'))
  if (type !== 'resend' && type !== 'help' && !SINGLE[type] && !['generate', 'text', 'agent', 'stats'].includes(type)) return Promise.reject(new Error(`The page has no request "${type}".`))
  const id = randomUUID().replaceAll('-', '')
  const client = `py${id.slice(0, 16)}`
  // The request's own fields come first, so none of them can replace these.
  const job = { ...params, id, client, type, token, ...(adminKey && ['generate', 'text', 'agent'].includes(type) ? { adminKey } : {}) }
  const answers = `${topic}/res`
  const read = reader(type, params, id)

  return new Promise((resolve, reject) => {
    const socket = connect()
    let buffer = Buffer.alloc(0)
    let step = 'connect'
    const end = (error, value) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', stop)
      socket.destroy()
      if (error) reject(error)
      else resolve(value)
    }
    const stop = () => end(new Error('Stopped.'))
    let timer
    // The id lets the person or the agent ask for a lost answer again.
    const silent = () => end(new Error(`No answer to request ${id}. Is the perchance.org/api-gen page open?`))
    const wait = () => {
      clearTimeout(timer)
      timer = setTimeout(silent, timeoutMs)
    }
    wait()
    signal?.addEventListener('abort', stop)
    const hello = () => socket.write(packet(16, Buffer.concat([field('MQTT'), Buffer.from([4, 2, 1, 44]), field(client)])))
    socket.once(socket.encrypted ? 'secureConnect' : 'connect', hello)
    socket.on('error', (error) => end(new Error(`The broker could not be reached: ${error.message}`)))
    socket.on('close', () => end(new Error('The broker closed the connection.')))
    socket.on('data', (chunk) => {
      try {
        const { packets, rest } = readPackets(Buffer.concat([buffer, chunk]))
        buffer = rest
        for (const { command, body } of packets) {
          if (step === 'connect') {
            if (command !== 32 || body[1] !== 0) throw new Error('The broker refused the connection.')
            step = 'subscribe'
            socket.write(packet(130, Buffer.concat([Buffer.from([0, 1]), field(answers), Buffer.from([0])])))
          } else if (step === 'subscribe') {
            if (command !== 144 || body[2] === 128) throw new Error('The broker refused the subscription.')
            step = 'wait'
            socket.write(packet(48, Buffer.concat([field(`${topic}/req`), Buffer.from(JSON.stringify(job))])))
          } else if (command === 48 && body.subarray(0, answers.length + 2).equals(field(answers))) {
            let event
            try {
              event = JSON.parse(body.subarray(answers.length + 2).toString('utf8'))
            } catch {
              continue
            }
            if (event?.id !== id && !(type === 'resend' && event?.id === params.target)) continue
            wait()
            if (event.id === id && event.type === 'error') throw new Error(`${event.message || event.error || 'The page reported an error.'}${event.hint ? ` ${event.hint}` : ''} (request ${id})`)
            const answer = read(event)
            if (answer !== undefined) return end(null, { request: id, ...answer })
          }
        }
      } catch (error) {
        end(error)
      }
    })
  })
}
