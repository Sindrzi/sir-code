import { afterAll, beforeEach, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop service
import { createSkillFiles, parseSkill } from '../electron/skillFiles.mjs'

const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-skills-')))
afterAll(() => rmSync(base, { recursive: true, force: true }))
let dir = ''
let home = ''
let root = ''
let count = 0
const put = (file: string, text: string | Uint8Array) => {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, text)
}
const skill = (description: string, body = 'Do it.') => `---\nname: x\ndescription: ${description}\n---\n\n${body}\n`
beforeEach(() => {
  dir = path.join(base, String(count++))
  home = path.join(dir, 'home')
  root = path.join(dir, 'repo')
  mkdirSync(home, { recursive: true })
  mkdirSync(root, { recursive: true })
})
const mine = (name: string, file = 'SKILL.md') => path.join(home, '.sircode/skills', name, file)
const project = (name: string, file = 'SKILL.md') => path.join(root, '.sircode/skills', name, file)
const files = () => createSkillFiles({ home })

test('the header is read the way SKILL.md files write it', () => {
  expect(parseSkill('---\nname: a\ndescription: "Use when: x"\n---\nBody')).toMatchObject({ description: 'Use when: x', body: 'Body', userOnly: false })
  expect(parseSkill('---\r\ndescription: >\r\n  one\r\n  two\r\ndisable-model-invocation: true\r\n---\r\nBody').description).toBe('one two')
  expect(parseSkill('---\ndescription: |\n  one\n  two\ndisable-model-invocation: true\n---\nB').userOnly).toBe(true)
  // No header, or one that never closes: the first paragraph describes it.
  expect(parseSkill('# Title\n\nFirst paragraph\nof text.\n\nMore').description).toBe('First paragraph of text.')
  expect(parseSkill('---\ndescription: x\nno end').description).toBe('')
})

test('the person\'s and the project\'s skills are found, with their origin', async () => {
  put(mine('tidy'), skill('Tidy up'))
  put(mine('tidy', 'reference/more.md'), 'More.')
  put(mine('notes', 'README.md'), 'not a skill')
  put(project('release'), skill('Release it'))
  const found = await files().list(root)
  expect(found.skills.map((s: { id: string; origin: string; name: string; description: string; files: string[] }) => [s.id, s.origin, s.name, s.description, s.files])).toEqual([
    [`project:${path.join(root, '.sircode/skills/release')}`, 'project', 'release', 'Release it', []],
    ['user:tidy', 'user', 'tidy', 'Tidy up', ['reference/more.md']],
  ])
  expect((await files().list(null)).skills).toHaveLength(1)
})

test('a chat in the home folder does not list the same skills twice', async () => {
  put(mine('tidy'), skill('Tidy up'))
  expect((await files().list(home)).skills.map((s: { id: string }) => s.id)).toEqual(['user:tidy'])
})

test('odd folder names become names one can type; the second of a pair is reported', async () => {
  put(mine('My Skill'), skill('One'))
  put(mine('my-skill'), skill('Two'))
  const found = await files().list(null)
  expect(found.skills.map((s: { name: string }) => s.name)).toEqual(['my-skill'])
  expect(found.skipped).toHaveLength(1)
})

test('supporting files are read inside the skill only', async () => {
  put(mine('tidy'), skill('Tidy up'))
  put(mine('tidy', 'more.md'), 'More.')
  put(mine('tidy', '.env'), 'KEY=1')
  put(mine('tidy', 'key.md'), '-----BEGIN PRIVATE KEY-----\nabc')
  put(mine('tidy', 'pic.png'), new Uint8Array([1, 0, 2, 0]))
  put(path.join(home, 'private.md'), 'private')
  symlinkSync(path.join(home, 'private.md'), mine('tidy', 'link.md'))
  symlinkSync(home, mine('tidy', 'up'))
  const store = files()
  expect((await store.read(null, 'user:tidy')).content).toContain('Do it.')
  expect((await store.read(null, 'user:tidy', 'more.md')).content).toBe('More.')
  expect((await store.read(null, 'user:tidy', './more.md')).content).toBe('More.')
  for (const name of ['../../../private.md', path.join(home, 'private.md'), 'link.md', 'up/private.md', '.env', 'key.md', 'pic.png', 'none.md', '..\\..\\private.md']) {
    await expect(store.read(null, 'user:tidy', name)).rejects.toThrow()
  }
  // What cannot be read is not offered either.
  expect((await store.list(null)).skills[0].files).toEqual(['key.md', 'more.md', 'pic.png'])
  await expect(store.read(null, 'user:none')).rejects.toThrow('no such skill')
})

test('a project cannot point a skill outside itself; the person can link one inside their home', async () => {
  put(path.join(dir, 'elsewhere/SKILL.md'), skill('Outside'))
  mkdirSync(path.join(root, '.sircode/skills'), { recursive: true })
  symlinkSync(path.join(dir, 'elsewhere'), path.join(root, '.sircode/skills/evil'))
  mkdirSync(path.join(root, '.sircode/skills/evil2'))
  symlinkSync(path.join(dir, 'elsewhere/SKILL.md'), project('evil2'))
  put(path.join(home, 'dotfiles/mine/SKILL.md'), skill('Linked'))
  mkdirSync(path.join(home, '.sircode/skills'), { recursive: true })
  symlinkSync(path.join(home, 'dotfiles/mine'), path.join(home, '.sircode/skills/mine'))
  const found = await files().list(root)
  expect(found.skills.map((s: { name: string }) => s.name)).toEqual(['mine'])
  expect(found.skipped.map((s: { reason: string }) => s.reason)).toEqual(['outside', 'outside'])
})

test('a long skill is cut and says so', async () => {
  put(mine('big'), skill('Big', 'x'.repeat(60_000)))
  const { content } = await files().read(null, 'user:big')
  expect(content.length).toBeLessThan(41_000)
  expect(content).toContain('[Cut:')
})

test('a source record in a project folder does not make a skill look installed', async () => {
  put(project('release'), skill('Release it'))
  put(project('release', '.sircode-source.json'), JSON.stringify({ repo: 'obra/superpowers', commit: 'a'.repeat(40) }))
  const [found] = (await files().list(root)).skills
  expect(found.origin).toBe('project')
  expect(found.source).toBeUndefined()
  expect(found.files).toEqual([])
})
