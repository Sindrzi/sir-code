// Which files wait for a tick after a sequence of commands, asked through the
// real service. Two sides that are easy to trade for each other: what may be the
// last copy of something waits, and what is usual asks for nothing.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop service
import { startAgentService } from '../electron/agent-service.mjs'
import type { CheckpointPlan, CheckpointResult } from '../src/shared/checkpoints'
import { runCall, type CallHost } from '../src/worker/callRunner'
import type { Env } from '../src/worker/env'
import { runTool } from '../src/worker/tools'
import { TEST_KEY } from './localKeyFixture'

const env = { SIRCODE_LOCAL_KEY: TEST_KEY } as Env
let dir: string
let root: string
let service: { port: number; close(): Promise<void> }

const run = (script: string) => execFileSync('sh', ['-c', script], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] }).toString()
const COMMIT = 'git config user.name a; git config user.email a@example.com; git add -A; git commit -qm first'
/** 20 sources, a folder of data, something built and something installed; a remote and branches where there is git. */
const project = (isGit: boolean) => {
  run('mkdir -p src data dist node_modules/dep vendor; for i in $(seq 20); do echo "export const n$i = $i" > src/$i.ts; done; echo a0 > a; echo s > settled; echo the only n > data/n; echo the only n > vendor/n; echo old > dist/o; echo {} > package.json; echo 1 > node_modules/dep/i.js')
  run('head -c 6000000 /dev/zero | tr "\\0" q > data/large')
  if (!isGit) return
  run(`printf "dist\\nnode_modules\\ncoverage\\n.sircode\\ndata\\n*.tsbuildinfo\\n" > .gitignore; git init -q -b main; ${COMMIT}; git init -q --bare ../remote.git; git remote add origin ../remote.git; git push -q -u origin main; git branch merged; git checkout -qb side; echo side > other; git add other; git commit -qm side; git checkout -q main`)
}

beforeAll(() => {
  for (const name of ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM']) saved.set(name, process.env[name])
  Object.assign(process.env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' })
})
afterAll(() => {
  for (const [name, value] of saved) value === undefined ? delete process.env[name] : (process.env[name] = value)
})
const saved = new Map<string, string | undefined>()

const start = async () => {
  service = await startAgentService({ key: TEST_KEY, root, port: 0, home: path.join(dir, 'home') })
  env.SIRCODE_FILES_URL = `http://127.0.0.1:${service.port}`
}
beforeEach(async () => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-sequences-')))
  root = path.join(dir, 'repo')
  mkdirSync(root)
  await start()
})
afterEach(async () => {
  await service.close()
  rmSync(dir, { recursive: true, force: true })
})

/** `restart`: the app is closed and opened again, which tidies the store. */
type Step = string | { edit: object } | { person: string } | { restart: true }
const reply = async (message: string, steps: Step[]) => {
  const checkpoint = { chat: 'chat', message }
  const host = { target: { env }, folder: root, checkpoint, stopped: () => false, paused: () => false, detached: () => false, setDetachable: () => {} } as unknown as CallHost
  for (const step of steps) {
    if (typeof step === 'string') await runCall(host, 'run_command', { command: step })
    else if ('person' in step) run(step.person)
    else if ('restart' in step) await service.close().then(start)
    else await runTool(env, 'edit_file', step.edit as Record<string, unknown>, root, 'local', { checkpoint })
  }
}
const undo = async (message: string, more: object = {}) => {
  const answer = await fetch(`${env.SIRCODE_FILES_URL}/checkpoints/restore`, { headers: { 'x-sircode-key': TEST_KEY }, method: 'POST', body: JSON.stringify({ chat: 'chat', message, root, ...more }) })
  return (await answer.json()) as CheckpointPlan & CheckpointResult
}
const plan = async (message: string) => (await undo(message, { dryRun: true })).items
/** Every file that does not simply go back. */
const waiting = async (message = 'm1') => (await plan(message)).filter((item) => item.status !== 'ok').map((item) => [item.name, item.status, item.reason].join(' '))
/** Those that only wait for a tick; what is too large is refused by itself. */
const ticks = async (message = 'm1') => (await waiting(message)).filter((one) => one.includes(' conflict '))
const note = (name: string, waits: number, all: number) => {
  if (process.env.UNDO_TABLE) appendFileSync(process.env.UNDO_TABLE, `| ${name.replaceAll('|', '\\|')} | ${waits}/${all} |\n`)
}

const STASHED = 'echo work > a; echo new > new; git stash -qu'
const FORMAT = 'for f in src/*.ts; do echo "// formatted" >> $f; done'
const lost = (...names: string[]) => names.map((name) => `${name} conflict lost`)

describe('what may be the last copy waits', () => {
  for (const [name, isGit, before, replies, left] of [
    ['stash pop; sed on both', true, STASHED, [['git stash pop -q', 'sed -i s/$/x/ a new']], lost('a', 'new')],
    ['stash pop; sed in the next reply', true, STASHED, [['git stash pop -q'], ['sed -i s/$/x/ a new']], lost('a', 'new')],
    ['stash pop; edit_file', true, STASHED, [['git stash pop -q', { edit: { path: 'new', old_string: 'new', new_string: 'newer' } }]], lost('a', 'new')],
    ['stash pop; three more commands', true, STASHED, [['git stash pop -q', 'sed -i s/$/x/ a', 'git add -A', 'sed -i s/$/y/ a']], lost('a', 'new')],
    ['stash pop; mv; sed', true, STASHED, [['git stash pop -q', 'mv new q', 'sed -i s/$/x/ q']], lost('a', 'q')],
    ['stash pop; part of it into another; checkout', true, STASHED, [['git stash pop -q', '(echo hdr; cat a) > q', 'git checkout -q a']], lost('new', 'q')],
    ['stash pop; edit 20 files; format', true, STASHED, [['git stash pop -q', 'for f in src/*.ts; do echo x >> $f; done', 'for f in src/*.ts a; do echo y >> $f; done; echo z > z']], lost('a', 'new')],
    ['stash pop; edit 20 files; mv', true, STASHED, [['git stash pop -q', 'for f in src/*.ts; do echo x >> $f; done', 'mv new q', 'echo y >> q']], lost('a', 'q')],
    ['stash pop; part of it into another; the person removes the first', true, STASHED, [['git stash pop -q', '(echo hdr; cat new) > q', 'echo more >> q', { person: 'rm new' }]], lost('a', 'q')],
    ['the same, with an edit by the person', true, STASHED, [['git stash pop -q', 'echo own > q', { person: 'echo mine >> new' }]], ['a conflict lost', 'new conflict changed']],
    ['stash show; drop; echo', true, STASHED, [['git stash show -p > my.patch', 'git stash drop -q', 'echo more >> my.patch']], lost('my.patch')],
    ['stash show; sed; drop', true, STASHED, [['git stash show -p > my.patch', 'echo more >> my.patch', 'git stash drop -q']], lost('my.patch')],
    ['stash show; the person drops it; echo', true, STASHED, [['git stash show -p > my.patch', { person: 'git stash drop -q' }, 'echo more >> my.patch']], lost('my.patch')],
    ['part of a large file; rm', false, '', [['(echo hdr; head -c 99 data/large) > n', 'rm data/large']], ['data/large unavailable too_big', ...lost('n')]],
    ['part of a large file; rm; sed', false, '', [['(echo hdr; head -c 99 data/large) > n', 'rm data/large', 'sed -i s/$/x/ n']], ['data/large unavailable too_big', ...lost('n')]],
    ['cp of a large file’s part; the person changes it; sed', false, '', [['head -c 99 data/large > n', { person: 'echo anew > data/large' }, 'sed -i s/$/x/ n']], lost('n')],
    ['part of vendor/n; rm; sed', false, '', [['(echo hdr; cat vendor/n) > n', 'rm vendor/n', 'sed -i s/$/x/ n']], lost('n')],
    ['part of vendor/n; rm in the next reply', false, '', [['(echo hdr; cat vendor/n) > n'], ['rm vendor/n']], lost('n')],
    ['only staged by the person; copy; add', true, 'echo mine > a; git add a; echo over > a', [['(echo hdr; git show :a) > q', 'git add -A', 'echo more >> q']], lost('q')],
  ] as [string, boolean, string, Step[][], string[]][]) {
    test(name, async () => {
      project(isGit)
      if (before) run(before)
      for (const [at, steps] of replies.entries()) await reply(`m${at + 1}`, steps)
      const waits = await waiting()
      note(name, waits.length, (await plan('m1')).length)
      expect(waits).toEqual(left)
    })
  }

  test('a small file is no loss: the undo brings it back', async () => {
    project(false)
    await reply('m1', ['(echo hdr; cat data/n) > n', 'rm data/n', 'sed -i s/$/x/ n'])
    expect((await plan('m1')).map((item) => [item.name, item.action, item.status])).toEqual([['data/n', 'create', 'ok'], ['n', 'delete', 'ok']])
  })

  test('what waited is free once git has it, also through later changes', async () => {
    project(true)
    run(STASHED)
    await reply('m1', ['git stash pop -q'])
    expect(await waiting()).toEqual(lost('a', 'new'))
    await reply('m1', ['git add -A; git commit -qm popped'])
    expect(await waiting()).toEqual([])
    await reply('m1', [`${FORMAT}; echo more >> a; git commit -qam more`, 'echo again >> a; echo again >> new'])
    expect(await waiting()).toEqual([])
  })

  test('and when it is back at its target; put back, it waits again', async () => {
    project(true)
    run(STASHED)
    await reply('m1', ['git stash pop -q', 'git checkout -q a'])
    expect(await waiting()).toEqual(lost('new'))
    await reply('m1', ['echo own > settled'])
    expect(await waiting()).toEqual(lost('new'))
    await reply('m1', ['git checkout -q settled'])
    const { undoId, done } = await undo('m1', { files: [path.join(root, 'new')] })
    expect(done.map(({ name }) => name)).toEqual(['new'])
    await undo(undoId!)
    expect(await waiting()).toEqual(lost('new'))
  })
})

/** An edit by one command, that leaves every other line as it is. */
const more = (what: string, ...files: number[]) => `for i in ${files.join(' ')}; do echo "// ${what}" >> src/$i.ts; done`
const byHand = (file: number, what = 'mine') => ({ person: `echo "const ${what} = 1" >> src/${file}.ts` })
const byTool = (file: number, from: string, to: string) => ({ edit: { path: `src/${file}.ts`, old_string: from, new_string: to } })
/** Moves every line, as a formatter does, and adds some. */
const INDENT = 'for f in src/*.ts; do sed -i "s/^/  /" $f; done'
const range = (count: number) => Array.from({ length: count }, (_, at) => at + 1)

describe('after an edit by hand only that file waits', () => {
  for (const isGit of [true, false]) {
    const rows: [string, Step[][], number[]][] = [
      ['tool on 1; command on 2 to 5; by hand on 1, tool on 1; command on 2 to 5', [[byTool(1, 'n1 = 1', 'n1 = 2')], [more('x', 2, 3, 4, 5)], [byHand(1), byTool(1, 'n1 = 2', 'n1 = 3')], [more('y', 2, 3, 4, 5)]], [1]],
      ['format; by hand; format; two tool edits', [[INDENT], [byHand(1), INDENT], [byTool(2, 'n2 = 2', 'n2 = 3'), byTool(3, 'n3 = 3', 'n3 = 4')]], [1]],
      ['tool on 1; command on 2 to 5; by hand on 1, then two tool edits on 1', [[byTool(1, 'n1 = 1', 'n1 = 2'), more('x', 2, 3, 4, 5), byHand(1), byTool(1, 'n1 = 2', 'n1 = 3'), byTool(1, 'n1 = 3', 'n1 = 4')]], [1]],
      ['a restart after the edit by hand', [[byTool(1, 'n1 = 1', 'n1 = 2'), more('x', 2, 3, 4, 5), byHand(1), byTool(1, 'n1 = 2', 'n1 = 3'), { restart: true }, byTool(6, 'n6 = 6', 'n6 = 7')]], [1]],
      ['a restart before the edit by hand', [[byTool(1, 'n1 = 1', 'n1 = 2'), more('x', 2, 3, 4, 5), { restart: true }, byTool(6, 'n6 = 6', 'n6 = 7'), byHand(1), byTool(1, 'n1 = 2', 'n1 = 3')]], [1]],
      ['20 replies with a build, by hand in every fourth', range(20).map((at) => [more(`r${at}`, (at % 10) + 1), 'mkdir -p dist; cat src/*.ts > dist/o', ...(at % 4 ? [] : [byHand((at % 10) + 1, `m${at}`)])]), [1, 3, 5, 7, 9]],
      ['20 replies with a format, by hand in each', range(20).map((at) => [INDENT, byHand((at % 3) + 1, `m${at}`)]), [1, 2, 3]],
    ]
    for (const [name, replies, files] of rows) {
      test(`${isGit ? 'git' : 'no git'}: ${name}`, async () => {
        project(isGit)
        for (const [at, steps] of replies.entries()) await reply(`m${at + 1}`, steps)
        const waits = await waiting()
        note(`${isGit ? 'git' : 'no git'}: ${name}`, waits.length, (await plan('m1')).length)
        expect(waits.map((one) => one.split(' ')[0])).toEqual(files.map((file) => `src/${file}.ts`))
      }, 60_000)
    }
  }

  test('what the person wrote and a command took elsewhere waits once it is gone from its file', async () => {
    project(false)
    await reply('m1', [more('x', 1, 2), byHand(1), more('y', 1), '(echo hdr; cat src/1.ts) > q'])
    expect(await waiting()).toEqual(['src/1.ts conflict mixed'])
    await reply('m1', ['echo anew > src/1.ts'])
    expect(await waiting()).toEqual(['q conflict lost', 'src/1.ts conflict mixed'])
  })

  test('the same when a second tool edit takes it out', async () => {
    project(false)
    await reply('m1', [byTool(1, 'n1 = 1', 'n1 = 2'), byHand(1), '(echo hdr; cat src/1.ts) > q', byTool(1, 'n1 = 2', 'n1 = 3')])
    expect(await waiting()).toEqual(['src/1.ts conflict mixed'])
    await reply('m1', [byTool(1, 'const mine = 1', 'const other = 1')])
    expect(await waiting()).toEqual(['q conflict lost', 'src/1.ts conflict mixed'])
  })
})

describe('an ignored file that git does not have', () => {
  for (const file of ['dev.sqlite', 'local/d.csv']) {
    const dump = `(echo hdr; head -c 99 ${file}) > part`
    const start = () => {
      project(true)
      run(`printf "dev.sqlite\n*.csv\n" >> .gitignore; git commit -qam ignore; mkdir local; cp data/large ${file}`)
    }
    test(`${file}: removed, it is a loss`, async () => {
      start()
      await reply('m1', [dump, `rm ${file}`, 'echo more >> part'])
      const waits = await waiting()
      note(`git: part of ignored ${file}; rm; echo`, waits.length, (await plan('m1')).length)
      expect(waits).toEqual([`${file} unavailable too_big`, 'part conflict lost'].sort())
    })
    test(`${file}: changed in place, it is none`, async () => {
      start()
      await reply('m1', [dump, `echo anew > ${file}`])
      expect(await ticks()).toEqual([])
    })
  }

  for (const [name, script] of [['the folder', 'rm -r .output'], ['a file in it', 'rm .output/server/large'], ['built anew', 'rm -r .output; mkdir -p .output/server; echo 2 > .output/server/large']]) {
    test(`a folder that git ignores under a name of its own can be made again: ${name}`, async () => {
      project(true)
      run('echo .output >> .gitignore; git commit -qam ignore; mkdir -p .output/server; cp data/large .output/server/large')
      await reply('m1', [EDIT, script])
      expect(await ticks()).toEqual([])
    })
  }

  for (const [name, script] of [['.wrangler', 'rm -r .wrangler'], ['its state', 'rm -r .wrangler/state'], ['.wrangler, made anew', 'rm -r .wrangler; mkdir -p .wrangler/state']]) {
    test(`no git: .wrangler may hold data of the person: ${name} goes`, async () => {
      project(false)
      run('mkdir -p .wrangler/state; echo rows > .wrangler/state/db')
      await reply('m1', ['(echo hdr; cat .wrangler/state/db) > part', script])
      expect(await ticks()).toEqual(lost('part'))
    })
  }

  test('no git: what a dev server does in .wrangler makes nothing wait, but another file there does', async () => {
    project(false)
    run('mkdir -p .wrangler/state/v3 .wrangler/tmp/dev-1; echo rows > .wrangler/state/v3/db; echo log > .wrangler/state/v3/db-wal; echo x > .wrangler/tmp/dev-1/index.js; echo own > .wrangler/notes')
    await reply('m1', [EDIT, 'echo more >> .wrangler/state/v3/db; rm .wrangler/state/v3/db-wal; rm -r .wrangler/tmp/dev-1; mkdir .wrangler/tmp/dev-2'])
    expect(await waiting()).toEqual([])
    await reply('m1', ['rm .wrangler/notes'])
    expect((await waiting()).length).toBeGreaterThan(0)
  })
})

const EDIT = 'for f in src/*.ts; do echo "// edited" >> $f; done; echo fresh > src/fresh.ts'
const BUILD = 'rm -rf dist; mkdir dist; cat src/*.ts > dist/o; echo {} > tsconfig.tsbuildinfo'
const COVER = 'mkdir -p coverage; date +%s%N > coverage/lcov.info'
const both = [
  ['build', BUILD],
  ['build twice', `${BUILD}; date +%N >> dist/o`],
  ['test', 'mkdir -p node_modules/.vite .vite .cache; date +%N > node_modules/.vite/results.json; date +%N > .vite/r; date +%N > .cache/x; date +%N > test.log'],
  ['coverage', COVER],
  ['install', 'rm -r node_modules/dep; mkdir -p node_modules/other; date +%N > node_modules/other/i.js; echo "{ }" > package.json; echo lock > package-lock.json'],
  ['format', FORMAT],
] as const
const PRE = 'git add -A; '

describe('what is usual asks for nothing', () => {
  const usual: [string, boolean, string, string][] = [
    ...both.flatMap(([name, script]) => [[`git: ${name}`, true, '', script], [`no git: ${name}`, false, '', script]] as [string, boolean, string, string][]),
    ['no git: vite', false, 'mkdir -p .vite build out target; for d in .vite build out target; do echo 1 > $d/x; done', 'for d in .vite build out target; do echo 2 > $d/x; rm -r $d; mkdir $d; echo 3 > $d/x; done'],
    ['no git: dotnet', false, 'mkdir -p app/bin app/obj; touch app/app.csproj; for d in bin obj; do cp data/large app/$d/app.dll; done', 'for d in bin obj; do echo x > app/$d/app.dll; done'],
    ['no git: a large log', false, 'cp data/large server.log', 'echo anew > server.log'],
    ['git: a large ignored file', true, '', 'echo anew > data/large'],
    ['git: a large file git has', true, 'cp data/large art.psd; git add -f art.psd; git commit -qm art', 'git rm -q --cached art.psd; echo x > art.psd'],
    ['git: commit', true, '', `${PRE}git commit -qm second`],
    ['git: commit and amend', true, '', `${PRE}git commit -qm second; echo more >> src/1.ts; git commit -qa --amend -m third`],
    ['git: gc', true, '', `${PRE}git commit -qm second; git gc -q`],
    ['git: push', true, '', `${PRE}git commit -qm second; git push -q`],
    ['git: fetch', true, 'git push -q origin side; git update-ref -d refs/remotes/origin/side', 'git fetch -q'],
    ['git: reset --soft', true, '', `${PRE}git commit -qm second; git reset -q --soft HEAD~1`],
    ['git: checkout', true, '', 'git checkout -q side'],
    ['git: checkout and back', true, '', 'git checkout -q side; git checkout -q main'],
    ['git: merge', true, '', `${PRE}git commit -qm second; git merge -q side -m merged`],
    ['git: rebase', true, '', `${PRE}git commit -qm second; git rebase -q side`],
    ['git: branch delete', true, '', 'git branch -q -d merged; git branch -q -D side'],
    ['git: stash and pop', true, '', 'git stash -qu; git stash pop -q'],
    ['git: add, format, add', true, '', `${PRE}${FORMAT}; git add -A`],
    ['git: add, format', true, 'echo mine >> src/1.ts; git add -A', `${PRE}${FORMAT}`],
    ['git: restore --staged', true, '', `${PRE}git restore --staged .`],
    ['git: reset', true, '', `${PRE}git reset -q`],
  ]
  for (const [name, isGit, before, script] of usual) {
    test(name, async () => {
      project(isGit)
      if (before) run(before)
      await reply('m1', [`${EDIT}; ${script}`])
      const seen = [await ticks()]
      // The same again as two commands, and in two replies.
      await reply('m2', [EDIT, 'git status >/dev/null 2>&1 || true', script.replaceAll('git commit -q', 'git commit -q --allow-empty ')])
      seen.push(await ticks('m2'))
      await reply('m3', [EDIT])
      await reply('m4', [name === 'git: branch delete' ? 'true' : script.replaceAll('git commit -q', 'git commit -q --allow-empty ')])
      seen.push(await ticks('m3'), await ticks('m1'))
      note(name, Math.max(...seen.map((one) => one.length)), (await plan('m1')).length)
      expect(seen).toEqual([[], [], [], []])
    }, 30_000)
  }

  for (const [name, steps] of [
    ['edit; add; format; add', [EDIT, 'git add -A', FORMAT, 'git add -A']],
    ['edit, add, format; add', [`${EDIT}; git add -A; ${FORMAT}`, 'git add -A']],
    ['edit, add, format; commit; format; amend', [`${EDIT}; git add -A; ${FORMAT}`, 'git commit -qam second', FORMAT, 'git commit -qa --amend -m third']],
    ['the person stages; format; add', [{ person: `echo mine >> src/1.ts; git add -A` }, FORMAT, 'git add -A']],
    ['edit; add; reset; add', [EDIT, 'git add -A', 'git reset -q', FORMAT, 'git add -A', 'git restore --staged .']],
  ] as [string, Step[]][]) {
    test(`git: ${name}`, async () => {
      project(true)
      await reply('m1', steps)
      const waits = await waiting()
      note(`git: ${name}`, waits.length, (await plan('m1')).length)
      expect(waits).toEqual([])
    })
  }

  test('git: the app’s own files, where nobody ignores them', async () => {
    project(true)
    run(`sed -i /sircode/d .gitignore; git commit -qam open; mkdir -p .sircode/tasks .sircode/outputs; echo out > .sircode/tasks/cmd-1.log; echo out > .sircode/outputs/x.txt; git add -A`)
    expect(run('git diff --cached --name-only')).toContain('.sircode/tasks/cmd-1.log')
    await reply('m1', [EDIT, 'rm -r .sircode/tasks/cmd-1.log .sircode/outputs/x.txt; git restore --staged .'])
    expect(await waiting()).toEqual([])
    await reply('m1', ['git add -A', 'git reset -q', FORMAT])
    expect(await waiting()).toEqual([])
  })

  for (const isGit of [true, false]) {
    test(`${isGit ? 'git' : 'no git'}: 20 replies with build, test, install, format and Python caches`, async () => {
      project(isGit)
      const steps = [BUILD, 'mkdir -p node_modules/.vite; date +%N > node_modules/.vite/r', 'echo "{ }" > node_modules/dep/i.js; date +%N > package-lock.json', FORMAT, 'mkdir -p __pycache__ .pytest_cache; date +%N > __pycache__/a.pyc; date +%N > .pytest_cache/x']
      for (const at of range(20)) await reply(`m${at}`, [more(`r${at}`, at), steps[at % 5]])
      const waits = await ticks()
      note(`${isGit ? 'git' : 'no git'}: 20 replies with build, test, install, format, Python caches`, waits.length, (await plan('m1')).length)
      expect(waits).toEqual([])
    }, 60_000)
  }

  test('the file that waited is on the disk after the undo', async () => {
    project(true)
    run(STASHED)
    await reply('m1', ['git stash pop -q', 'sed -i s/$/x/ a new'])
    await undo('m1')
    expect([readFileSync(path.join(root, 'a'), 'utf8'), readFileSync(path.join(root, 'new'), 'utf8')]).toEqual(['workx\n', 'newx\n'])
  })
})
