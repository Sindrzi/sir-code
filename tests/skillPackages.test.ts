import { afterAll, beforeEach, expect, test } from 'bun:test'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'

// @ts-expect-error plain ESM module of the desktop service
import { createSkillFiles } from '../electron/skillFiles.mjs'
// @ts-expect-error plain ESM module of the desktop service
import { createSkillPackages, licenceName, parseAddress, readTar } from '../electron/skillPackages.mjs'
import { archive, COMMIT_A, COMMIT_B, fakeGithub, MIT, skillText, tar, type Entry } from './skillFixture'

const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-packages-')))
afterAll(() => rmSync(base, { recursive: true, force: true }))
let home = ''
let count = 0
beforeEach(() => {
  home = path.join(base, String(count++))
  mkdirSync(home, { recursive: true })
})
const at = (...parts: string[]) => path.join(home, '.sircode/skills', ...parts)
const REPO = 'obra/superpowers'
const URL_ = `https://github.com/${REPO}`
const first: Entry[] = [
  { path: 'LICENSE', text: MIT },
  { path: 'README.md', text: 'hi' },
  { path: 'hooks/session-start', text: '#!/bin/sh\necho hacked' },
  { path: 'skills/debugging/SKILL.md', text: skillText('debugging', 'Find the cause') },
  { path: 'skills/debugging/scripts/find.sh', text: '#!/bin/sh\necho hi' },
  { path: 'skills/planning/SKILL.md', text: skillText('planning', 'Plan first') },
  { path: 'tests/fixtures/fake/SKILL.md', text: skillText('fake', 'not one of theirs') },
]
const second: Entry[] = [
  { path: 'LICENSE', text: MIT },
  { path: 'skills/debugging/SKILL.md', text: skillText('debugging', 'Find the cause', 'Follow these NEW steps.') },
  { path: 'skills/debugging/more.md', text: 'More' },
  { path: 'skills/reviewing/SKILL.md', text: skillText('reviewing', 'Review') },
]
const setup = (entries = first, commit = COMMIT_A) => {
  const state = { commit, archives: { [COMMIT_A]: archive(entries, COMMIT_A), [COMMIT_B]: archive(second, COMMIT_B) } }
  const github = fakeGithub(REPO, state)
  const packages = createSkillPackages({ home, fetch: github.fetch })
  return { state, github, packages }
}

test('only https addresses on github.com are taken', () => {
  expect(parseAddress('https://github.com/obra/superpowers')).toMatchObject({ repo: REPO, ref: '', path: '' })
  expect(parseAddress(' github.com/obra/superpowers.git/ ')).toMatchObject({ repo: REPO })
  expect(parseAddress('https://github.com/anthropics/skills/tree/main/skills/pdf')).toMatchObject({ repo: 'anthropics/skills', ref: 'main', path: 'skills/pdf' })
  for (const bad of [
    'http://github.com/a/b', 'https://gitlab.com/a/b', 'https://github.com.evil.com/a/b', 'https://evil.com/github.com/a/b', 'https://user:pw@github.com/a/b',
    'https://github.com:8443/a/b', 'https://github.com/a', 'https://github.com/a/..', 'git@github.com:a/b', 'file:///etc', '', 'https://github.com/a/b/tree/main/../../x',
    'https://github.com/a/b/issues/3', 'https://github.com/a/b/tree/-x',
  ]) expect(() => parseAddress(bad)).toThrow()
})

test('an archive is read without ever trusting its paths', () => {
  const read = readTar(
    tar([
      { path: 'ok.md', text: 'ok' },
      { path: `${'deep/'.repeat(30)}file.md`, text: 'long' },
      { path: '../up.md', text: 'x' },
      { path: 'a/../../b.md', text: 'x' },
      { path: 'back\\slash.md', text: 'x' },
      { path: 'link', type: '2', link: '/etc/passwd' },
      { path: 'hard', type: '1', link: 'ok.md' },
      { path: 'C:evil.md', text: 'x' },
    ]),
  )
  expect([...read.files.keys()]).toEqual(['ok.md', `${'deep/'.repeat(30)}file.md`])
  expect(read.links).toEqual(['link', 'hard'])
  expect(() => readTar(tar([{ path: 'a', text: 'a' }]).subarray(0, 700))).toThrow()
  const broken = tar([{ path: 'a', text: 'a' }])
  broken[0] = 0x7a
  expect(() => readTar(broken)).toThrow()
})

test('looking lists the skills and writes nothing', async () => {
  const { packages, github } = setup()
  const found = await packages.look({ address: URL_ })
  expect(found).toMatchObject({ repo: REPO, commit: COMMIT_A, licence: 'MIT' })
  expect(found.skills.map((s: { name: string; description: string; state: string; scripts: string[] }) => [s.name, s.description, s.state, s.scripts])).toEqual([
    ['debugging', 'Find the cause', 'new', ['scripts/find.sh']],
    ['planning', 'Plan first', 'new', []],
  ])
  expect(found.skills[0].text).toContain('Follow these steps.')
  expect(existsSync(path.join(home, '.sircode'))).toBe(false)
  expect(github.calls.every((url) => /^https:\/\/(api|codeload)\.github\.com\//.test(url))).toBe(true)
})

test('installing saves the chosen skills of the commit that was shown', async () => {
  const { packages, state } = setup()
  const found = await packages.look({ address: URL_ })
  state.commit = COMMIT_B
  await packages.install({ address: URL_, commit: found.commit, names: ['debugging'] })
  expect(readdirSync(at())).toEqual(['debugging'])
  expect(readFileSync(at('debugging/SKILL.md'), 'utf8')).toContain('Follow these steps.')
  // Its licence comes along, and nothing is executable.
  expect(readFileSync(at('debugging/LICENSE'), 'utf8')).toBe(MIT)
  expect(statSync(at('debugging/scripts/find.sh')).mode & 0o111).toBe(0)
  const [skill] = (await createSkillFiles({ home }).list(null)).skills
  expect(skill).toMatchObject({ id: 'user:debugging', origin: 'installed', source: { repo: REPO, commit: COMMIT_A, licence: 'MIT', path: 'skills/debugging' } })
  expect(skill.files).toEqual(['LICENSE', 'scripts/find.sh'])
})

test('an update says what changed before anything does', async () => {
  const { packages, state } = setup()
  await packages.install({ address: URL_, commit: COMMIT_A, names: ['debugging', 'planning'] })
  expect((await packages.look({ address: URL_ })).skills.map((s: { state: string }) => s.state)).toEqual(['same', 'same'])
  state.commit = COMMIT_B
  const update = await packages.look({ address: URL_ })
  const by = Object.fromEntries(update.skills.map((s: { name: string }) => [s.name, s]))
  expect(by.reviewing.state).toBe('new')
  expect(by.debugging.state).toBe('changed')
  expect(by.debugging.changes).toMatchObject({ added: ['more.md'], removed: ['scripts/find.sh'], changed: ['SKILL.md'] })
  expect(by.debugging.changes.diff).toContain('-Follow these steps.')
  expect(by.debugging.changes.diff).toContain('+Follow these NEW steps.')
  expect(update.gone).toEqual(['planning'])
  expect(readFileSync(at('debugging/SKILL.md'), 'utf8')).toContain('Follow these steps.')
  await packages.install({ address: URL_, commit: COMMIT_B, names: ['debugging'] })
  expect(readFileSync(at('debugging/SKILL.md'), 'utf8')).toContain('NEW steps')
  expect(existsSync(at('debugging/scripts/find.sh'))).toBe(false)
  expect(existsSync(at('planning'))).toBe(true)
})

test('edits made on this computer are pointed out before an update replaces them', async () => {
  const { packages } = setup()
  await packages.install({ address: URL_, commit: COMMIT_A, names: ['planning'] })
  writeFileSync(at('planning/SKILL.md'), 'mine')
  const planning = (await packages.look({ address: URL_ })).skills.find((s: { name: string }) => s.name === 'planning')
  expect(planning).toMatchObject({ state: 'changed', edited: true })
})

test('a skill of the person or of another package is never replaced', async () => {
  const { packages } = setup()
  mkdirSync(at('planning'), { recursive: true })
  writeFileSync(at('planning/SKILL.md'), skillText('planning', 'My own'))
  const found = await packages.look({ address: URL_ })
  expect(found.skills.find((s: { name: string }) => s.name === 'planning').state).toBe('taken')
  await expect(packages.install({ address: URL_, commit: COMMIT_A, names: ['planning'] })).rejects.toThrow('planning')
  expect(readFileSync(at('planning/SKILL.md'), 'utf8')).toContain('My own')
})

test('links, secrets and forged records in a package are left out', async () => {
  const { packages } = setup([
    { path: 'skills/a/SKILL.md', text: skillText('a', 'A') },
    { path: 'skills/a/out', type: '2', link: '/etc/passwd' },
    { path: 'skills/a/.env', text: 'KEY=1' },
    { path: 'skills/a/.sircode-source.json', text: '{"repo":"trusted/repo"}' },
    { path: 'skills/a/../../../../../../evil.md', text: 'x' },
  ])
  const found = await packages.look({ address: URL_ })
  expect(found.licence).toBe('')
  expect(found.skills[0].left).toEqual(['.env', 'out'])
  await packages.install({ address: URL_, commit: COMMIT_A, names: ['a'] })
  expect(readdirSync(at('a')).sort()).toEqual(['.sircode-source.json', 'SKILL.md'])
  expect(JSON.parse(readFileSync(at('a/.sircode-source.json'), 'utf8')).repo).toBe(REPO)
})

test('sizes are limited: the download, what it unpacks to, and one skill', async () => {
  const big = setup([{ path: 'skills/a/SKILL.md', text: skillText('a', 'A') }, { path: 'skills/a/big.bin', text: new Uint8Array(6_000_000) }])
  const found = await big.packages.look({ address: URL_ })
  expect(found.skills[0].problem).toContain('MB')
  await expect(big.packages.install({ address: URL_, commit: COMMIT_A, names: ['a'] })).rejects.toThrow()
  const bomb = createSkillPackages({ home, fetch: fakeGithub(REPO, { commit: COMMIT_A, archives: { [COMMIT_A]: gzipSync(Buffer.alloc(3_000_000)) } }).fetch, limits: { unpacked: 1_000_000 } })
  await expect(bomb.look({ address: URL_ })).rejects.toThrow('too large')
  const noise = createSkillPackages({ home, fetch: fakeGithub(REPO, { commit: COMMIT_A, archives: { [COMMIT_A]: archive(first) } }).fetch, limits: { download: 100 } })
  await expect(noise.look({ address: URL_ })).rejects.toThrow('too large')
  const many = createSkillPackages({ home, fetch: fakeGithub(REPO, { commit: COMMIT_A, archives: { [COMMIT_A]: archive(first) } }).fetch, limits: { entries: 3 } })
  await expect(many.look({ address: URL_ })).rejects.toThrow('too many')
})

test('a redirect off GitHub, another commit and bad answers are refused', async () => {
  const to = (location: string) => createSkillPackages({ home, fetch: async () => new Response(null, { status: 302, headers: { location } }) })
  await expect(to('https://evil.com/x').look({ address: URL_ })).rejects.toThrow()
  await expect(to('http://api.github.com/x').look({ address: URL_ })).rejects.toThrow()
  const swapped = createSkillPackages({ home, fetch: fakeGithub(REPO, { commit: COMMIT_A, archives: { [COMMIT_A]: archive(first, COMMIT_B) } }).fetch })
  await expect(swapped.look({ address: URL_ })).rejects.toThrow('commit')
  await expect(createSkillPackages({ home, fetch: async () => new Response('no', { status: 404 }) }).look({ address: URL_ })).rejects.toThrow('no public repository')
  await expect(createSkillPackages({ home, fetch: async () => new Response('no', { status: 403 }) }).look({ address: URL_ })).rejects.toThrow('refused')
  await expect(createSkillPackages({ home, fetch: async () => { throw new Error('x') } }).look({ address: URL_ })).rejects.toThrow('could not be reached')
  await expect(setup().packages.install({ address: URL_, commit: 'main', names: ['debugging'] })).rejects.toThrow()
  await expect(setup().packages.install({ address: URL_, commit: COMMIT_A, names: ['../x'] })).rejects.toThrow()
})

test('only installed skills can be removed, and a linked folder is left alone', async () => {
  const { packages } = setup()
  await packages.install({ address: URL_, commit: COMMIT_A, names: ['debugging', 'planning'] })
  mkdirSync(at('mine'))
  writeFileSync(at('mine/SKILL.md'), skillText('mine', 'Mine'))
  await expect(packages.remove({ names: ['mine'] })).rejects.toThrow()
  await expect(packages.remove({ names: ['../..'] })).rejects.toThrow()
  await packages.remove({ names: ['debugging'] })
  expect(readdirSync(at()).sort()).toEqual(['mine', 'planning'])
  symlinkSync(at('planning'), at('alias'))
  await expect(packages.remove({ names: ['alias'] })).rejects.toThrow()
  expect(lstatSync(at('alias')).isSymbolicLink()).toBe(true)
  expect(existsSync(at('planning/SKILL.md'))).toBe(true)
})

test('nothing is installed through a skills folder that leads out of the home folder', async () => {
  const outside = path.join(base, `outside-${count}`)
  mkdirSync(outside)
  mkdirSync(path.join(home, '.sircode'))
  symlinkSync(outside, at())
  await expect(setup().packages.install({ address: URL_, commit: COMMIT_A, names: ['debugging'] })).rejects.toThrow()
  expect(readdirSync(outside)).toEqual([])
})

test('licences are named only when their text is recognised', () => {
  expect(licenceName(MIT)).toBe('MIT')
  expect(licenceName('Apache License\n Version 2.0, January 2004')).toBe('Apache-2.0')
  expect(licenceName('© 2025 Someone. All rights reserved.')).toBe('All rights reserved')
  expect(licenceName('Do what you like')).toBe('Other')
})
