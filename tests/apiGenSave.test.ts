import { afterAll, expect, test } from 'bun:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop service
import { save, target } from '../electron/apiGenSave.mjs'

const dir = await mkdtemp(path.join(tmpdir(), 'save-'))
afterAll(() => rm(dir, { recursive: true, force: true }))
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2])
const jpg = Buffer.from([0xff, 0xd8, 0xff, 1])
const fetch = async (url: string) => new Response(url.endsWith('a') ? png : url.endsWith('b') ? jpg : '#!/bin/sh')
const name = (file: string) => path.relative(dir, file)

test('one picture is written where asked, and nothing is replaced', async () => {
  await writeFile(path.join(dir, 'fox.png'), 'mine')
  const answer = await save({ url: 'https://x/a' }, await target(path.join(dir, 'fox.png')), { fetch })
  expect(name(answer.file)).toBe('fox-2.png')
  expect(await readFile(answer.file)).toEqual(png)
  expect(await readFile(path.join(dir, 'fox.png'), 'utf8')).toBe('mine')
})

test('several go into a folder, each named by what it is; what is no picture is not written', async () => {
  const answer = await save({ images: [{ url: 'https://x/a' }, { url: 'https://x/b' }, { url: 'https://x/c' }, { url: 'http://x/a' }] }, await target(`${dir}/new/`), { fetch })
  expect(answer.images.map((image: { file?: string }) => image.file && name(image.file))).toEqual(['new/image-1.png', 'new/image-2.jpg', undefined, undefined])
  expect(answer.images[2].saveError).toBe('This is not a picture.')
  expect(answer.images[3].saveError).toBe('Not an https address.')
})

test('a path that is not full, or names something else, is refused', async () => {
  await expect(target('fox.png')).rejects.toThrow('full path')
  await expect(target(path.join(dir, 'run.sh'))).rejects.toThrow('names a picture')
})
