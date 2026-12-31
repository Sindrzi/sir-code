import { afterAll, beforeAll, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop service
import { startAgentService } from '../electron/agent-service.mjs'
import { sourceAddress, type SkillList, type SkillPackage } from '../src/shared/skills'
import { ensureSchema } from '../src/worker/db'
import type { AppContext, Env } from '../src/worker/env'
import { skills } from '../src/worker/routes/skills'
import { findSkill, loadSkills, runSkillTool, skillsGuide } from '../src/worker/skills'
import { memoryD1 } from './d1'
import { archive, COMMIT_A, COMMIT_B, fakeGithub, MIT, skillText } from './skillFixture'
import { TEST_KEY } from './localKeyFixture'

const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-skill-routes-')))
const home = path.join(dir, 'home')
const root = path.join(dir, 'repo')
const env = { SIRCODE_LOCAL_KEY: TEST_KEY } as Env
const github = {
  commit: COMMIT_A,
  archives: {
    [COMMIT_A]: archive([
      { path: 'LICENSE', text: MIT },
      { path: 'skills/brainstorming/SKILL.md', text: skillText('brainstorming', 'Ideas into designs.') },
      { path: 'skills/tdd/SKILL.md', text: skillText('tdd', 'Tests first.') },
      { path: 'skills/tdd/ref/more.md', text: 'More.' },
    ]),
    [COMMIT_B]: archive([
      { path: 'LICENSE', text: MIT },
      { path: 'skills/brainstorming/SKILL.md', text: skillText('brainstorming', 'Ideas into designs.') },
      { path: 'skills/tdd/SKILL.md', text: skillText('tdd', 'Tests first, always.') },
    ]),
  } as Record<string, Buffer>,
}
let service: { port: number; close(): Promise<void> }

/** A real database: the switches are one statement that does its own reading. */
const db = memoryD1()
const off = async () => (await db.prepare(`SELECT skills_off FROM user_settings WHERE owner_sub = 'me'`).first<{ skills_off: string }>())?.skills_off ?? '[]'

const app = new Hono<AppContext>()
app.use('*', async (c, next) => {
  c.set('db', db)
  c.set('user', { sub: 'me' } as never)
  await next()
})
app.route('/skills', skills)
const call = async <T>(url: string, method = 'GET', json?: unknown) => {
  const response = await app.request(url, { method, ...(json ? { body: JSON.stringify(json), headers: { 'content-type': 'application/json' } } : {}) }, env)
  return { status: response.status, body: (await response.json()) as T & { message?: string } }
}

beforeAll(async () => {
  await ensureSchema(db)
  await db.prepare(`INSERT INTO projects (id, owner_sub, name, path, created_at, updated_at) VALUES ('p1', 'me', 'repo', ?, 1, 1)`).bind(root).run()
  for (const [file, text] of [
    [path.join(home, '.sircode/skills/letters/SKILL.md'), '---\ndescription: Writes letters.\ncategory: Creative Writing\nkeywords: [mail, post]\n---\nDear …'],
    [path.join(root, '.sircode/skills/deploy/SKILL.md'), skillText('deploy', 'Ships it.')],
  ]) {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, text)
  }
  service = await startAgentService({ key: TEST_KEY, root, port: 0, home, githubFetch: fakeGithub('obra/superpowers', github).fetch })
  env.SIRCODE_FILES_URL = `http://127.0.0.1:${service.port}`
})
afterAll(async () => {
  await service.close()
  rmSync(dir, { recursive: true, force: true })
})

test('the list has built-in, project and own skills with their categories', async () => {
  const { body } = await call<SkillList>('/skills?projectId=p1')
  const by = (name: string) => body.skills.find((skill) => skill.name === name)!
  expect(by('sir-code')).toMatchObject({ origin: 'built-in', on: true, category: 'skills/app' })
  expect(by('sir-code').sections!.length).toBeGreaterThan(8)
  expect(by('deploy')).toMatchObject({ origin: 'project', category: 'skills/project' })
  expect(by('letters')).toMatchObject({ origin: 'user', category: 'skills/creative-writing' })
  expect(body.root).toBe(root)
  // Without a folder there is no project.
  expect((await call<SkillList>('/skills')).body.skills.some((skill) => skill.origin === 'project')).toBe(false)
})

test('a text opens for reading, a section and a skill in a folder', async () => {
  expect((await call<{ content: string }>('/skills/text?id=builtin:sir-code')).body.content).toContain('# Sir Code')
  expect((await call<{ content: string }>('/skills/text?id=builtin:sir-code&section=models')).body.content).toContain('list_models')
  expect((await call<{ content: string }>('/skills/text?id=user:letters')).body.content).toContain('Dear …')
  expect((await call('/skills/text?id=user:nothing')).status).toBe(400)
  expect((await call('/skills/text?id=user:letters&section=../../SIR.md')).status).toBe(400)
})

test('off means not in the prompt, not findable and not readable, for the agent too', async () => {
  expect((await call('/skills/state', 'PUT', { id: 'user:letters', on: false })).status).toBe(200)
  expect(await off()).toBe('["user:letters"]')
  const loaded = await loadSkills(env, db, 'me', root)
  expect(findSkill(loaded.skills, 'letters')?.on).toBe(false)
  expect(skillsGuide(loaded.skills)).not.toContain('creative-writing')
  expect((await runSkillTool(loaded, 'read_skill', { name: 'letters' }))?.error).toContain('turned off')
  await call('/skills/state', 'PUT', { id: 'user:letters', on: true })
  expect(await off()).toBe('[]')
  expect((await call('/skills/state', 'PUT', { id: 7 })).status).toBe(400)
})

test('a package: look, install the chosen ones, update, remove', async () => {
  const looked = await call<SkillPackage>('/skills/look', 'POST', { address: 'https://github.com/obra/superpowers' })
  expect(looked.body.licence).toContain('MIT')
  expect(looked.body.skills.map((skill) => [skill.name, skill.state])).toEqual([['brainstorming', 'new'], ['tdd', 'new']])
  expect(existsSync(path.join(home, '.sircode/skills/tdd'))).toBe(false)
  expect((await call('/skills/install', 'POST', { address: 'https://github.com/obra/superpowers', commit: COMMIT_A, names: ['tdd', 'brainstorming'] })).status).toBe(200)

  const loaded = await loadSkills(env, db, 'me', root)
  expect(skillsGuide(loaded.skills)).toContain('skills/superpowers — Installed from obra/superpowers (2)')
  const read = await runSkillTool(loaded, 'read_skill', { name: 'superpowers:brainstorming' })
  expect(read?.output).toContain('Folder: ' + path.join(home, '.sircode/skills/brainstorming'))
  expect(read?.skillRead).toBe('superpowers:brainstorming')
  expect((await runSkillTool(loaded, 'read_skill', { name: 'tdd', section: 'ref/more.md' }))?.output).toContain('More.')
  expect((await runSkillTool(loaded, 'read_skill', { name: 'tdd', section: '../letters/SKILL.md' }))?.error).toBeTruthy()

  github.commit = COMMIT_B
  const source = loaded.skills.find((skill) => skill.name === 'tdd')!.source!
  const again = await call<SkillPackage>('/skills/look', 'POST', { address: sourceAddress(source) })
  const tdd = again.body.skills.find((skill) => skill.name === 'tdd')!
  expect(tdd.state).toBe('changed')
  expect(tdd.changes).toMatchObject({ removed: ['ref/more.md'], changed: ['SKILL.md'] })
  expect((await call('/skills/remove', 'POST', { names: ['tdd'] })).status).toBe(200)
  expect(existsSync(path.join(home, '.sircode/skills/tdd'))).toBe(false)
  expect((await call('/skills/look', 'POST', { address: 'http://example.com/a/b' })).status).toBe(400)
})

test('without the desktop app the built-in skills remain', async () => {
  const alone = await loadSkills({ SIRCODE_FILES_URL: 'http://127.0.0.1:9' }, db, 'me', root)
  expect(alone.skills.every((skill) => skill.origin === 'built-in')).toBe(true)
})
