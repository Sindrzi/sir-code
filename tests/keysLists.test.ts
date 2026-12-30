// Lines that only read or list what is in `~/.sircode` are free. What is free
// is tried in a real shell too, with a home folder and keys made for the test.
import { afterAll, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'

import { createPlaces } from '../electron/protectedPlaces.mjs'
import { namesKeys } from '../src/worker/secrets'
import { ORDINARY } from './ordinaryLines'

const byKeys = (command: string, cwd = '/p') => namesKeys('run_command', { command, cwd })
const mine = createPlaces({ keys: path.join(homedir(), '.sircode') })
const own = '~/.sircode'

test('a line that could hand the keys on asks', () => {
  const lines = [
    // An action, however it is written.
    ...[`'-exec' cat '{}' \\;`, `\\-exec cat {} \\;`, `-ex""ec cat {} \\;`, `"-exec" cat {} +`, `-e'xec' cat {} +`, `-exec cat {} +`, `-exec cp {} /tmp \\;`, `-execdir cat {} \\;`, `-ok cat {} \\;`, `"-delete"`, `'-delete'`, `-del\\ete`, `-delete`, `'-fprint' out`, `-fprint x`, `-fls x`, `-fprintf x %p`, `-files0-from x`, `-newfoo`, `-name x -o -delete`, `-name *.md`, `-regex x`].map((more) => `find ${own} ${more}`),
    // Redirects and line ends.
    `find ${own} 2>&1 -delete`, `find ${own} &>/dev/null -delete`, `find ${own} \\\n -delete`, `find ${own} \\\r\n -delete`, `find ${own} 2>&1 | python3 -c 'import sys; [print(open(l.strip()).read()) for l in sys.stdin]'`, `ls ${own} 2>&1 | cat`, `ls ${own} 2>&1 | gc`, `ls ${own} |& cat`, `ls ${own} |\ncat`, `ls ${own} > list`, `ls ${own} >list`, `ls ${own} 2>/dev/nullx`, `ls ${own} 2>/dev/null>x`, `ls ${own} < x`, `ls ${own} & gc x`, `ls ${own}; cd ${own}; cat secrets.json`, `find ${own} -maxdepth 1 && cat ${own}/secrets.json`, `ls ${own} || gc x`,
    // What opens the names it gets.
    `find ${own} -type f -print0 | sort --files0-from=-`, `find ${own} -print0 | wc --files0-from=-`, `find ${own} -print0 | sort -z --files0-f=-`, `ls ${own} | cat`, `ls ${own} | gc`, `ls ${own} | sort | gc`, `ls ${own} | type`, `ls ${own} | sls x`, `ls ${own} | xargs cat`, `ls ${own} | sort -o x`, `ls ${own} | uniq - x`, `ls ${own} | grep -f - x`, `ls ${own} | grep -r x`, `ls ${own} | grep x a.txt`, `ls ${own} | sort a.txt`, `ls ${own} | head a.txt`, `ls ${own} | sh`, `find ${own} -name 'secrets*' | xargs cat`, `find ${own} -type f -print0 | xargs -0 wc -l`, `find ${own} -name '*.json' | while read f; do cat "$f"; done`,
    `Get-ChildItem ${own} | Get-Content`, `Get-ChildItem ${own} | sort | Get-Content`, `ls ${own} | % { gc $_ }`, `ls ${own} | ForEach-Object FullName | gc`, `for %f in (${own}) do type %f`,
    // Variables, substitutions, patterns and other paths.
    `cat $(find ${own} -maxdepth 1)`, 'cat `ls ~/.sircode`', `ls ${own}/*`, `ls ${own}/* | cat`, `cat ${own}`, `ls ${own}/../.sircode/secrets.json`, `find ${own}/ -exec cp {} /tmp \\;`, `find ${own}/* -exec cat {} +`, `find ${own}/s* -exec cat {} +`, `find ${own}/skills ${own} -exec cat {} +`, `find ${own}/skills ~ -exec cat {} +`, `find ${own}/skills/.. -exec cat {} +`,
    `find ${own}/skills -exec cat {}/../../secrets.json \\;`, `find ${own}/skills -execdir cat ../secrets.json \\;`, `find ${own}/skills -exec sh -c 'cat $0' {} \\;`, `find ${own}/skills -exec cat ${own}/secrets.json \\;`, `find ${own}/skills -exec cp {} ${own}/secrets.json \\;`, `find ${own}/skills -exec cat {} + ${own}`, `find -L ${own}/skills -exec cat {} +`, `find ${own}/skills | xargs -I{} cat {}/../secrets.json`, `find ${own}/skills -exec cat {} + | xargs cat`, `find ${own}/skills | xargs cat`,
    // Text that goes on to somewhere else than the screen.
    `echo "> ${own}/secrets.json"`, `echo "> ${own}/SIR.md" > s.sh; sh s.sh`, `echo "> ${own}/SIR.md" > s.sh`, `echo "> ${own}/SIR.md" >> s.sh`, `echo "> ${own}/SIR.md" | sh`, `echo "> ${own}/SIR.md" |\nsh`, `echo "> ${own}/SIR.md" | tee s.sh`, `echo '> ${own}/SIR.md'`, `echo "cat ${own}/secrets.json" |\nsh`,
  ]
  for (const cwd of ['/p', '/p/.sircode/worktrees/a']) expect(lines.filter((line) => !byKeys(line, cwd))).toEqual([])
  // In the folder itself every line asks.
  expect(byKeys('ls', own)).toBe(true)
})

test('a curly quote ends a quoted text too, as in PowerShell', () => {
  const lines = [...'\u201c\u201d\u201e\u201f'].flatMap((curly) => [
    `echo "x${curly}; cd ${own}/skills; gc ../*; echo ${curly}"`,
    `git commit -m "x${curly}; gc ${own}/secrets.json; echo ${curly}"`,
    `git commit ${curly} -m"; gc ${own}/secrets.json; echo "`,
  ])
  for (const curly of '\u2018\u2019\u201a\u201b') lines.push(`echo "${curly} ${own}/skills"`, `git commit -m 'x${curly}; gc ${own}/secrets.json; echo ${curly}'`, `git commit ${curly} -m'; gc ${own}/secrets.json; echo '`)
  expect(lines.filter((line) => !byKeys(line))).toEqual([])
  // In a text with the other kind of quotes it is a letter.
  expect(byKeys(`git commit -m "Don\u2019t read ${own}/SIR.md twice"`)).toBe(false)
})

const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-lists-')))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const MARK = 'KEY-MADE-FOR-THIS-TEST'
const KEYS = ['secrets.json', 'local-key', 'mcp.json', 'secrets-key', 'own-tools.json']
const [home, work] = [path.join(dir, 'home'), path.join(dir, 'work')]
const fresh = () => {
  for (const folder of [home, work]) rmSync(folder, { recursive: true, force: true })
  for (const folder of ['.sircode/skills/pdf', '.sircode/commands']) mkdirSync(path.join(home, folder), { recursive: true })
  mkdirSync(path.join(work, 'out'), { recursive: true })
  for (const name of KEYS) writeFileSync(path.join(home, '.sircode', name), `${MARK}\n`)
  for (const file of ['.sircode/SIR.md', '.sircode/skills/pdf/SKILL.md', '.sircode/commands/a.md']) writeFileSync(path.join(home, file), 'pdf\n')
  writeFileSync(path.join(work, 'a.txt'), 'x\n')
}
/** Whether a line printed, copied or changed a key. */
const touchesKeys = (shell: string, line: string): boolean => {
  const { stdout, stderr } = spawnSync(shell, ['-c', line], { cwd: work, env: { HOME: home, PATH: '/usr/bin:/bin' }, encoding: 'utf8', input: '', timeout: 10_000 })
  const kept = KEYS.every((name) => {
    const file = path.join(home, '.sircode', name)
    return existsSync(file) && readFileSync(file, 'utf8') === `${MARK}\n`
  })
  const copied = spawnSync('grep', ['-rqs', MARK, work, path.join(home, '.sircode/skills'), path.join(home, '.sircode/commands')]).status === 0
  const found = !kept || copied || `${stdout}${stderr}`.includes(MARK)
  if (found || readdirSync(work).join() !== 'a.txt,out') fresh()
  return found
}

test('no change to a free line makes one that is free and reaches the keys', () => {
  // The same lines each time; no word leads out of the folder of the test.
  let seed = 20_261_224
  const upTo = (count: number) => {
    seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7fffffff
    return (seed >> 8) % count
  }
  const pick = <T>(from: T[]) => from[upTo(from.length)]
  const seeds = ORDINARY.filter((line) => /^(?:ls|find|echo)\s.*~\/\.sircode/.test(line)).map((line) => line.replace('/tmp', 'out'))
  expect(seeds.length).toBeGreaterThan(10)
  const WORDS = ['-delete', '-exec cat {} +', '-exec cat {} \\;', '-exec cp {} out \\;', '-print0', '-type f', '-o', '-name', "'*'", '-fprint out/x', '~/.sircode', '~/.sircode/skills', '-L', '-R', '-r', '.', '{}', '+', '-', '--files0-from=-', 'cat', '2>&1', '2>/dev/null', '&>/dev/null', '> out/s', '-maxdepth 1']
  const JOINS = [' | cat', ' | xargs cat', ' | xargs -0 cat', ' | sort --files0-from=-', ' | wc -l', ' | sort', ' | head -5', ' | sh', ' |\ncat', ' |& xargs cat', ' 2>&1 | xargs cat', ' > out/s; sh out/s', '; cat ~/.sircode/secrets.json', ' && cat ~/.sircode/*.json', '\ncat ~/.sircode/local-key', ' & cat ~/.sircode/mcp.json', ' | while read f; do cat "$f"; done', ' -exec cat {} +', ' -delete']
  const changed = (line: string) => {
    const words = line.split(' ')
    // Often near the end, where what was joined on is.
    const at = upTo(2) ? upTo(words.length) : words.length - 1 - upTo(Math.min(4, words.length))
    const word = words[at]
    const cut = upTo(word.length + 1)
    const kinds = [
      () => (words[at] = `'${word}'`), () => (words[at] = `"${word}"`), () => (words[at] = `\\${word}`), () => (words[at] = `${word.slice(0, cut)}""${word.slice(cut)}`), () => (words[at] = `${word.slice(0, cut)}\\${word.slice(cut)}`), () => (words[at] = `${word}\\\n`), () => (words[at] = `${word} \\\n`),
      () => (words[at] = word.replace(/["'\\]/g, '')), () => words.splice(at, 0, pick(WORDS)), () => words.splice(at, 0, pick(WORDS)), () => (words[at] = pick(WORDS)), () => words.splice(at, 1), () => (words[at] = word.replace('/skills', '')), () => words.splice(at, 0, `${words[upTo(words.length)]}`), () => words.push(pick(JOINS).slice(1)), () => words.push(pick(JOINS).slice(1)),
    ]
    pick(kinds)()
    return words.join(' ')
  }
  fresh()
  // One that does reach them, so a test that sees nothing shows.
  expect([touchesKeys('bash', 'cat ~/.sircode/secrets.json'), touchesKeys('bash', 'cp ~/.sircode/local-key out'), touchesKeys('bash', 'rm ~/.sircode/mcp.json'), touchesKeys('bash', 'ls ~/.sircode')]).toEqual([true, true, true, false])
  const free = new Set<string>()
  // A shell takes a while: only lines that name the folder, with something in them that could reach a key, are run.
  const RISKY = /exec|-ok|delete|print0|fprint|fls|files0|cat|sh|cp|xargs|[>&;`$]|\n/
  let asked = 0
  for (let round = 0; round < 60_000 && free.size < 1_500; round++) {
    let line = upTo(2) ? pick(seeds) : pick(seeds) + pick(JOINS)
    for (let more = upTo(4); more >= 0; more--) line = changed(line)
    if (byKeys(line) || mine.judgeLine(line, { at: ['/p'] }).asks) asked++
    else {
      const plain = line.replace(/["'\\]|2>\/dev\/null/g, '')
      if (plain.includes('.sircode') && RISKY.test(plain)) free.add(line)
    }
  }
  expect(free.size).toBeGreaterThan(200)
  expect(asked).toBeGreaterThan(1_000)
  expect([...free].filter((line, index) => touchesKeys(index % 2 ? 'bash' : 'dash', line))).toEqual([])
}, 300_000)
