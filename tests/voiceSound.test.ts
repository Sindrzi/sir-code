import { expect, test } from 'bun:test'

import { SOUND_END } from '../src/shared/voice'
import { incomingSound } from '../src/app/lib/voiceSound'

const bytes = (text: string) => new TextEncoder().encode(text)
const response = (parts: string[], type = `audio/mpeg; end="${SOUND_END}"`) =>
  new Response(
    new ReadableStream<Uint8Array>({
      async start(to) {
        for (const part of parts) {
          await Bun.sleep(1)
          to.enqueue(bytes(part))
        }
        to.close()
      },
    }),
    { headers: { 'content-type': type } },
  )
const heard = async (sound: ReturnType<typeof incomingSound>) => {
  let text = ''
  for await (const part of sound.parts()) text += new TextDecoder().decode(part)
  return text
}

test('the mark at the end is taken off, wherever the parts were cut', async () => {
  const text = `one two three${SOUND_END}`
  for (const size of [1, 5, SOUND_END.length, 1000]) {
    const sound = incomingSound(response(text.match(new RegExp(`[^]{1,${size}}`, 'g'))!))
    expect(sound.type).toBe('audio/mpeg')
    expect(await heard(sound)).toBe('one two three')
    expect(await (await sound.all()).text()).toBe('one two three')
    expect(sound.whole()).toBe(true)
  }
})

test('sound that ends without its mark broke off, though the connection says nothing', async () => {
  const sound = incomingSound(response(['one ', 'two ', 'thr', SOUND_END.slice(0, 4)]))
  await expect(sound.all()).rejects.toThrow('stopped in the middle')
  await expect(heard(sound)).rejects.toThrow('stopped in the middle')
  expect(sound.whole()).toBe(false)
})

test('a computer with an older Sir Code sends no mark, and no sound at all is a failure', async () => {
  expect(await heard(incomingSound(response(['one ', 'two'], 'audio/mpeg')))).toBe('one two')
  await expect(incomingSound(response([])).all()).rejects.toThrow()
  await expect(incomingSound(response([SOUND_END])).all()).rejects.toThrow('no sound')
})
