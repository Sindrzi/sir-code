// Which calls show a picture, a film or a sound in place of a path, and which never do.
import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createPathFinder } from '../electron/filePaths.mjs'
import { toolMedia } from '../src/shared/toolMedia'
import type { ToolCall } from '../src/shared/types'

const dir = mkdtempSync(path.join(os.tmpdir(), 'tool-media-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const files = (name: string, input: unknown, output = '', status: ToolCall['status'] = 'completed') => toolMedia({ name, input, output, status }).map(({ file }) => file)

test('a tool that looked at a file shows it, whatever the tool is called', () => {
  expect(files('image_info', { path: 'zdjęcia/lis rudy.png' })).toEqual(['zdjęcia/lis rudy.png'])
  expect(files('transcribe_audio', { path: 'C:\\Users\\Jan Kowalski\\głos.mp3' })).toEqual(['C:\\Users\\Jan Kowalski\\głos.mp3'])
  expect(files('mcp__video__watch', { filePath: '/home/jan/film.mp4', fps: 2 })).toEqual(['/home/jan/film.mp4'])
  expect(files('mcp__x__compare', { images: ['a.png', 'b.webp', 'a.png'] })).toEqual(['a.png', 'b.webp'])
  expect(toolMedia({ name: 'open_path', input: { path: 'film.webm' }, status: 'completed' })).toEqual([{ file: 'film.webm', kind: 'video' }])
})

test('a tool that made one shows the result, not the source', () => {
  const crop = 'Cropped 10×10 px at 0,0 from a.png and scaled 2× → 20×20 px. Saved as .sircode/chats/c1/crop-1.png.'
  expect(files('image_crop', { path: 'a.png' }, crop)).toEqual(['.sircode/chats/c1/crop-1.png'])
  expect(files('image_bbox', { path: 'a.png' }, 'Zero-shot detection (OWL-ViT) for "dog": 1 box.\nAnnotated copy: boxes.png.\n1. dog')).toEqual(['boxes.png'])
  expect(files('web_screenshot', {}, 'Saved C:/work/my shots/home.v2.png (800×600) and showed it in the sidebar preview.')).toEqual(['C:/work/my shots/home.v2.png'])
  expect(files('generate_image', { prompt: 'a fox' }, 'Generated a picture.\nSaved to images/fox.jpg and attached it to the reply.')).toEqual(['images/fox.jpg'])
  expect(files('speak', { text: 'hi' }, 'Saved to audio/hi.mp3; open_path shows it in the sidebar.')).toEqual(['audio/hi.mp3'])
  expect(files('download_file', { url: 'https://a.b/c.mp4', path: 'c.mp4' }, 'Downloaded c.mp4 — 3.0 MB.')).toEqual(['c.mp4'])
})

test('nothing is shown for a call that is about something else', () => {
  for (const [name, input, output] of [
    ['read_file', { path: 'logo.svg' }],
    ['write_file', { path: 'logo.svg', content: '<svg/>' }],
    ['delete_file', { path: 'a.png' }],
    ['move_file', { from: 'a.png', to: 'b.png' }],
    ['find_files', { pattern: '*.png' }, 'a.png\nb.png'],
    ['grep', { query: 'a.png' }, 'x.ts:1: Saved to a.png'],
    ['run_command', { command: 'convert a.png b.png' }, 'Saved to b.png'],
    ['fetch_url', { url: 'https://a.b/c.png' }, 'Saved to a.png'],
    ['transcribe_audio', { url: 'https://a.b/c.mp3' }],
    ['generate_image', { prompt: 'a fox that looks just like the one in fox.png' }, 'It could not be saved: no folder.'],
    ['mcp__x__find', { pattern: 'img/*.png' }],
    ['mcp__x__open', { path: '\\\\server\\share\\a.png' }],
    ['image_info', { path: 'notes.txt' }],
    ['image_info', null],
  ] as [string, unknown, string?][])
    expect([name, files(name, input, output)]).toEqual([name, []])
  expect(files('image_info', { path: 'a.png' }, '', 'error')).toEqual([])
  expect(files('image_info', { path: 'a.png' }, '', 'running')).toEqual([])
})

test('a file that is gone is not taken for another of the same name', async () => {
  mkdirSync(path.join(dir, 'old'))
  writeFileSync(path.join(dir, 'old', 'logo.png'), 'x')
  const { resolve } = createPathFinder({ root: dir, home: dir })
  expect((await resolve('logo.png', null)).matches).toHaveLength(1)
  expect((await resolve('logo.png', null, '', true)).matches).toHaveLength(0)
  expect((await resolve('old/logo.png', null, '', true)).matches).toHaveLength(1)
})
