// What a file says about itself, on real files made by sharp and ffmpeg.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import sharp from 'sharp'

// @ts-expect-error plain ESM module of the desktop service
import { attachPaths } from '../electron/attachments.mjs'
// @ts-expect-error plain ESM module of the desktop service
import { fileFacts } from '../electron/fileFacts.mjs'
import { durationText, factsText, shortFacts, type FileFacts } from '../src/shared/fileFacts'
import { mentionNote } from '../src/worker/mentions'

const dir = mkdtempSync(path.join(tmpdir(), 'sircode-facts-'))
const at = (name: string) => path.join(dir, name)
const facts = (name: string): Promise<FileFacts> => fileFacts(at(name), statSync(at(name)))
const hasFfmpeg = Bun.which('ffmpeg') !== null
const make = (name: string, ...args: string[]) => {
  const run = Bun.spawnSync(['ffmpeg', '-v', 'error', '-y', ...args, at(name)])
  if (run.exitCode) throw new Error(run.stderr.toString())
}
const SOUND = ['-f', 'lavfi', '-i', 'sine=duration=12']
const FILM = ['-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=10:duration=3']

beforeAll(async () => {
  const blank = sharp({ create: { width: 40, height: 20, channels: 3, background: '#fff' } })
  await blank.clone().png().toFile(at('a.png'))
  await blank.clone().webp().toFile(at('a.webp'))
  await blank.clone().jpeg().withExif({ IFD2: { DateTimeOriginal: '2026:05:01 14:03:22' }, IFD3: { GPSLatitude: '52/1 13/1 0/1' } }).withMetadata({ orientation: 6 }).toFile(at('turned.jpg'))
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

test('pictures: dimensions as they are shown, and the day they were taken', async () => {
  expect(await facts('a.png')).toEqual({ width: 40, height: 20, modified: expect.stringMatching(/^\d{4}-\d\d-\d\d \d\d:\d\d$/) })
  expect(await facts('a.webp')).toMatchObject({ width: 40, height: 20 })
  const photo = await facts('turned.jpg')
  expect(photo).toMatchObject({ width: 20, height: 40, taken: '2026-05-01 14:03' })
  // Where it was taken is nobody's business.
  expect(Object.keys(photo).sort()).toEqual(['height', 'modified', 'taken', 'width'])
})

test('the kind comes from the content, and what is damaged or unknown is not guessed', async () => {
  writeFileSync(at('really-a-png.mp4'), readFileSync(at('a.png')))
  expect(await facts('really-a-png.mp4')).toMatchObject({ width: 40 })
  const only = { modified: expect.any(String) }
  for (const [name, bytes] of [
    ['empty.png', Buffer.alloc(0)],
    ['cut.png', readFileSync(at('a.png')).subarray(0, 20)],
    ['text.mp3', Buffer.from('ID3 is what this text begins with')],
    ['ones.mp3', Buffer.alloc(5_000, 0xff)],
    ['cut.mp4', Buffer.from('\0\0\0\x18ftypisom\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\x20moov\0\0\0\x18mvhd', 'latin1')],
    ['cut.webm', Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0xff])],
    ['cut.flac', Buffer.from('fLaC')],
    ['cut.ogg', Buffer.from('OggS....OpusHead')],
    ['cut.wav', Buffer.from('RIFF....WAVEfmt ')],
    ['BM.txt', Buffer.from('BMW is a car, and this is a text about it, long enough.')],
  ] as [string, Buffer][]) {
    writeFileSync(at(name), bytes)
    expect([name, await facts(name)]).toEqual([name, only])
  }
  expect(await fileFacts(dir, statSync(dir))).toEqual(only)
})

test.if(hasFfmpeg)('sounds: how long they are', async () => {
  for (const [name, ...args] of [
    ['a.wav'], ['a.mp3', '-b:a', '64k'], ['vbr.mp3', '-q:a', '5'], ['bare.mp3', '-b:a', '64k', '-write_xing', '0', '-id3v2_version', '0'],
    ['a.flac'], ['a.m4a', '-c:a', 'aac'], ['a.opus', '-c:a', 'libopus'], ['a.ogg', '-c:a', 'libvorbis'], ['a.mka', '-c:a', 'aac'],
  ]) {
    make(name, ...SOUND, ...args)
    const { durationMs, width } = await facts(name)
    expect([name, Math.abs((durationMs ?? 0) - 12_000) < 150, width]).toEqual([name, true, undefined])
  }
}, 30_000)

test.if(hasFfmpeg)('films: dimensions, length and when they were recorded', async () => {
  make('a.mp4', ...FILM, '-metadata', 'creation_time=2026-05-01T12:00:00Z', '-pix_fmt', 'yuv420p')
  make('front.mov', ...FILM, '-movflags', '+faststart', '-pix_fmt', 'yuv420p')
  make('parts.mp4', ...FILM, '-movflags', '+frag_keyframe+empty_moov+delay_moov', '-pix_fmt', 'yuv420p')
  make('a.webm', ...FILM, '-c:v', 'libvpx', '-metadata', 'creation_time=2026-05-01T12:00:00Z')
  make('a.gif', ...FILM)
  make('turned.mp4', '-display_rotation', '90', '-i', at('a.mp4'), '-c', 'copy')
  for (const name of ['a.mp4', 'front.mov', 'a.webm', 'a.gif']) {
    const found = await facts(name)
    expect([name, found.width, found.height, Math.abs((found.durationMs ?? 0) - 3_000) < 150]).toEqual([name, 320, 180, true])
  }
  expect(await facts('parts.mp4')).toMatchObject({ width: 320, height: 180 })
  expect(await facts('turned.mp4')).toMatchObject({ width: 180, height: 320 })
  const day = new Date('2026-05-01T12:00:00Z')
  const wall = `2026-05-${String(day.getDate()).padStart(2, '0')} ${String(day.getHours()).padStart(2, '0')}:00`
  expect((await facts('a.mp4')).taken).toBe(wall)
  expect((await facts('front.mov')).taken).toBeUndefined()
}, 30_000)

test('as words', () => {
  expect([420, 9_960, 65_000, 3_725_000].map(durationText)).toEqual(['0.4 s', '0:10', '1:05', '1:02:05'])
  expect(shortFacts({ width: 1920, height: 1080, durationMs: 42_000, modified: 'x' })).toEqual(['1920×1080', '0:42'])
  expect(factsText({ width: 4, height: 3, durationMs: 42_000, taken: '2026-05-01 14:03', modified: '2026-05-02 10:00' })).toBe('4×3 px, 0:42 long, taken 2026-05-01 14:03, last changed 2026-05-02 10:00')
  expect(factsText()).toBe('')
})

test('the model is told, and a copy keeps the date of the file', async () => {
  const mention = { kind: 'attachment' as const, ref: '/w/a', label: 'a', start: 0, end: 1 }
  const known = { width: 40, height: 20, modified: '2026-05-02 10:00' }
  const note = mentionNote([
    { type: 'image', mention, path: '/w/a.png', shown: true, facts: known },
    { type: 'binary', mention, path: '/w/a.mp4', mediaType: 'video/mp4', bytes: 1234, facts: { ...known, durationMs: 42_000 } },
    { type: 'text', mention, path: '/w/a.txt', content: 'x', truncated: false, facts: { modified: '2026-05-02 10:00' } },
    { type: 'image', mention, path: '/w/b.png', shown: true },
  ])
  expect(note).toContain('File: /w/a.png (40×20 px, last changed 2026-05-02 10:00)')
  expect(note).toContain('1,234 bytes, 40×20 px, 0:42 long, last changed')
  expect(note).toContain('path="/w/a.txt" last_changed="2026-05-02 10:00">')
  expect(note).toContain('File: /w/b.png\n'.trim())

  const old = new Date('2026-01-02T03:04:00')
  writeFileSync(at('model.rbxm'), Buffer.alloc(10))
  for (const name of ['model.rbxm', 'a.png']) utimesSync(at(name), old, old)
  const [copy, picture] = await attachPaths({ root: at('.'), paths: [at('model.rbxm'), at('a.png')], chat: '' })
  expect(copy.facts).toEqual({ modified: '2026-01-02 03:04' })
  expect(statSync(at(copy.path)).mtimeMs).toBe(old.getTime())
  expect(picture.modified).toBe(old.getTime())
})
