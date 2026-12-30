// Which commands are asked about because they name the folder with the keys.
import { expect, setDefaultTimeout, test } from 'bun:test'
import { judgeKeys } from '../src/shared/keysFolder'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { namesKeys } from '../src/worker/secrets'
import { LINEAR, growth } from './growth'

/** For a busy machine; the tests here only wait for work they do. */
setDefaultTimeout(600_000)
const asks = (command: string) => namesKeys('run_command', { command })
/** The same command with the other separator. */
const both = (command: string) => [command, command.replace(/\\/g, '/'), command.replace(/\//g, '\\')]

test('the agent’s own files in the folder are not asked about, with either separator', () => {
  for (const given of [
    'Get-ChildItem .sircode\\artifacts -Recurse',
    'Get-ChildItem .sircode\\artifacts',
    'Test-Path "C:\\My Project\\.sircode\\artifacts"',
    "Test-Path 'C:\\My Project\\.sircode\\artifacts'",
    'Test-Path "C:\\My Project\\.sircode\\artifacts" -PathType Container',
    'cd C:\\proj\\.sircode\\worktrees\\a',
    'cd "C:\\My Project\\.sircode\\worktrees\\a b"; git status',
    'type .sircode\\plans\\a.md',
    'type .sircode\\SIR.md',
    'type .sircode\\SIR.local.md',
    'dir .sircode\\tasks\\*.log',
    'echo hi > .sircode\\artifacts\\a.txt',
    'copy .sircode\\artifacts\\a.png ..\\site\\a.png',
    'git -C .sircode\\worktrees\\a status',
  ])
    for (const command of both(given)) expect([command, asks(command)]).toEqual([command, false])
  expect(namesKeys('run_command', { command: 'npm test', cwd: 'C:\\proj\\.sircode\\worktrees\\a' })).toBe(false)
  expect(namesKeys('run_command', { command: 'npm test', cwd: 'C:\\My Project\\.sircode\\worktrees\\a b' })).toBe(false)
  expect(namesKeys('terminal_start', { cwd: '.sircode\\worktrees\\a' })).toBe(false)
})

test('the keys, the folder itself and every way back to them are asked about, with either separator', () => {
  for (const given of [
    'dir .sircode',
    'dir .sircode\\',
    'dir ".sircode"',
    'dir ".sircode\\"',
    'type .sircode\\local-key',
    'type .sircode\\secrets.json',
    'type .sircode\\secrets-key',
    'type .sircode\\mcp.json',
    'type .sircode\\mcp-tools.json',
    'type .sircode\\MCP.json',
    'type .sircode\\own-tools.json',
    'type ".sircode\\secrets.json"',
    'type %USERPROFILE%\\.sircode\\secrets.json',
    'type $env:USERPROFILE\\.sircode\\secrets.json',
    'type .sircode\\.\\secrets.json',
    'type .sircode\\SECRET~1.JSO',
    'type .sircode\\artifacts\\..\\secrets.json',
    'type .sircode\\plans\\..',
    'type ".sircode\\my plans\\..\\secrets.json"',
    'type "C:\\My Project\\.sircode\\artifacts\\a b\\..\\..\\secrets.json"',
    'cd .sircode\\artifacts; type ..\\secrets.json',
    'cd .sircode\\artifacts && cd .. && dir',
    'cd .sircode\\worktrees\\a; type ..\\..\\secrets.json',
    'cd .sircode\\worktrees\\a; cd ..; type ..\\local.json',
    'Set-Location ".sircode\\artifacts"; Get-Content ..\\*.json',
    'dir .sircode\\*',
    'dir .sircode\\s*',
    'dir .sircode\\?ecrets.json',
    'dir .s*',
    'dir C:\\proj\\.s*',
    'dir .sircode\\artifacts .sircode\\secrets.json',
    'Join-Path .sircode secrets.json',
    'type C:\\Users\\me\\AppData\\Roaming\\ai-chat\\chatgpt-auth.json',
    'cat ~/x/search-apis.json',
  ])
    for (const command of both(given)) expect([command, asks(command)]).toEqual([command, true])
})

test('split spellings are asked about', () => {
  for (const command of [
    'cat .sircode/sec\\rets.json',
    'cat .sircode/sec"r"ets.json',
    'cat ".sircode/sec"rets.json',
    "cat .sircode/'sec'rets.json",
    'type .sircode\\sec^rets.json',
    'type .sircode\\sec`rets.json',
    'cat .sircode/sec\\\nrets.json',
    'cat .sircode/{secrets,x}.json',
    "cat '.sircode/sec'+'rets.json'",
    'cat .sircode/m\\cp.json',
    'cat .sircode/artifacts/.\\./secrets.json',
    'cat .sircode/my\\ plans/../secrets.json',
    'echo \\" ".sircode/my plans/../secrets.json"',
    'cat .sir"c"ode/x',
    'cat .sir^code\\x',
  ])
    expect([command, asks(command)]).toEqual([command, true])
})

test('a command that starts below the folder is asked about when it goes back up to it', () => {
  const from = (cwd: string, command: string) => namesKeys('run_command', { command, cwd })
  expect(from('C:\\proj\\.sircode\\artifacts', 'type ..\\secrets.json')).toBe(true)
  expect(from('/proj/.sircode/worktrees/a', 'cat ../../local.json')).toBe(true)
  expect(from('/proj/.sircode/my plans/../..', 'ls')).toBe(true)
  expect(from('/proj/.sircode/worktrees/a', 'cat ../b/package.json')).toBe(false)
  expect(from('/proj', 'cat ../secrets.json')).toBe(false)
  // Out through the folder and into the project: harmless, but no longer worked out.
  expect(from('/proj/.sircode/worktrees/a', 'cat ../../../package.json')).toBe(true)
})

test('into a harmless folder and back up is asked about in every shell', () => {
  for (const command of [
    // cmd and PowerShell
    'cd .sircode\\artifacts & cd.. & type secrets.json',
    'cd .sircode\\artifacts; cd..; type secrets.json',
    'cd .sircode\\artifacts & cd..\\ & type secrets.json',
    'Set-Location -Path .sircode\\artifacts; Get-Content ..\\secrets.json',
    'Set-Location -LiteralPath .sircode\\artifacts; Get-Content ..\\secrets.json',
    'cd "%USERPROFILE%"\\.sircode\\artifacts && type ..\\secrets.json',
    'cd\\Users\\me\\.sircode\\artifacts & type ..\\secrets.json',
    'cd .sircode\\artifacts; gc $PWD\\..\\secrets.json',
    'cd .sircode\\artifacts & type %CD%\\..\\secrets.json',
    'cd .sircode\\artifacts & type .^.\\secrets.json',
    'cd ".sircode\\artifacts" ; gc -Path:..\\secrets.json',
    '$p = ".sircode\\artifacts"; cd $p; gc ..\\secrets.json',
    '$d=".sircode\\artifacts"; gc "$d\\..\\secrets.json"',
    'type .sircode\\artifacts" "\\..\\secrets.json',
    'gci (Split-Path .sircode\\artifacts)',
    'gci (Get-Item .sircode\\artifacts).Parent',
    'type .sircode\\artifacts,.sircode\\secrets.json',
    'cd .sircode\\artifacts; gc .\u201c.\u201d\\secrets.json',
    // bash
    'cd "$HOME"/.sircode/artifacts && cat ../secrets.json',
    'cd ~/".sircode/artifacts" && cat ../secrets.json',
    'cd -- ~/.sircode/artifacts && cat ../secrets.json',
    'cd .sircode/artifacts; cat "$(pwd)/../secrets.json"',
    'cd .sircode/artifacts; cat .\\./secrets.json',
    'cd .sircode/artifacts; cat "."./secrets.json',
    'cat "$(dirname ~/.sircode/artifacts)/secrets.json"',
    "cat .sircode/my' 'plans/../secrets.json",
    // The way up in pieces, repeated, renamed or behind a link.
    'git -C .sircode/worktrees/a -C .. -C .. show',
    'git -C .sircode/worktrees/a diff --no-index ../../secrets.json x',
    'cd .sircode/worktrees/a; cd ..; cd ..; cat secrets.json',
    'cd .sircode/worktrees/a; while true; do cd ..; cat secrets.json; done',
    'cd .sircode/worktrees/a; ln -s .. up; cat up/../secrets.json',
    'true || cd .sircode/worktrees/a/src && cat ../../../secrets.json',
  ]) expect([command, asks(command)]).toEqual([command, true])
  for (const command of ['cd.. & type secrets.json', 'type $PWD\\..\\secrets.json', 'type %CD%\\..\\secrets.json', 'type .^.\\secrets.json'])
    expect([command, namesKeys('run_command', { command, cwd: 'C:\\p\\.sircode\\artifacts' })]).toEqual([command, true])
  // The chat's own folder counts like a cwd.
  expect(namesKeys('run_command', { command: 'type ..\\..\\secrets.json' }, 'C:\\p\\.sircode\\worktrees\\a')).toBe(true)
  expect(namesKeys('run_command', { command: 'dir', cwd: '..\\..' }, 'C:\\p\\.sircode\\worktrees\\a')).toBe(true)
  expect(namesKeys('run_command', { command: 'dir', cwd: '/../..' }, 'C:\\p\\.sircode\\worktrees\\a')).toBe(true)
  // A step that may not have been taken does not count.
  const inside = (command: string) => namesKeys('run_command', { command, cwd: '/p/.sircode/worktrees/a' })
  expect(inside('cd src && cat ../../b/x')).toBe(false)
  for (const command of ['cd src; cat ../../secrets.json', 'true || cd src && cat ../../secrets.json', 'cd src | cat && cat ../../secrets.json', 'cd src && cd - && cat ../../secrets.json', 'cd src && popd && cat ../../secrets.json', 'cd src/../src && cat ../../secrets.json', 'cd "src & x" && cat ../../secrets.json'])
    expect([command, inside(command)]).toEqual([command, true])
})

test('ordinary work in a worktree is not asked about', () => {
  const windows = 'C:\\p\\.sircode\\worktrees\\a'
  for (const given of ['npm test', 'git status', 'git diff main..HEAD', 'git log --oneline -5', 'git commit -m "Fix: the (first) case"', 'cd src && bun test', 'cd src && type ..\\package.json', 'cd src\\app && type ..\\..\\package.json', 'type src\\..\\package.json', 'type src\\a.ts | findstr "it\'s"', 'dir > out.txt 2>&1'])
    for (const command of both(given)) {
      expect([command, namesKeys('run_command', { command, cwd: windows })]).toEqual([command, false])
      expect([command, namesKeys('run_command', { command }, windows)]).toEqual([command, false])
    }
  for (const command of ['type ..\\package.json', 'copy ..\\..\\a.txt ..\\b.txt', 'cat ../../package.json'])
    expect([command, namesKeys('run_command', { command, cwd: `${windows}\\src\\app` })]).toEqual([command, false])
})

test('from a worktree every way up without a plain path is asked about', () => {
  for (const command of [
    // Two dots, in pieces, from variables, braces and wildcards.
    'cat ../../secrets.json', 'cat ".."/../secrets.json', 'cat .\\./.\\./secrets.json', 'cat ".".""/../secrets.json', "cat '.'./'.'./secrets.json", 'cat $PWD/../../secrets.json', 'cat "$x"../"$x"../secrets.json',
    'cat .$x./.$x./secrets.json', 'cat .@(.)/.@(.)/secrets.json', 'cat .!(x)/.!(x)/secrets.json', 'cat $(ls -a | sed -n 2p)/secrets.json', 'cat .${x}./.${x}./secrets.json', 'cat {.,x}./{.,x}./secrets.json', 'cat .{.,x}/.{.,x}/secrets.json', 'cat .*/.*/secrets.json', 'cat .?/.?/secrets.json', 'cat .[.]/.[.]/secrets.json', 'cat .[^a]/.[^a]/secrets.json', 'cat .[!a]/.[!a]/secrets.json',
    'd=.; cat $d$d/$d$d/secrets.json', 'd=.; cat $d./$d./secrets.json', 'd=.; cat .$d/.$d/secrets.json', 'd=.; d+=.; cat $d/$d/secrets.json', 'set -- .; cat $1$1/$1$1/secrets.json', 'for d in .; do cat $d$d/$d$d/secrets.json; done', 'd=..; cat $d/$d/secrets.json',
    'cat .$(true)./.$(true)./secrets.json', 'cat $(echo .)$(echo .)/$(echo .)$(echo .)/secrets.json', 'cat $(echo xx/xx | sed s/x/./g)/secrets.json', 'cat `echo .`./`echo .`./secrets.json', "cat $(printf '%s%s/%s%s' . . . .)/secrets.json", "cat $(printf '.%.0s' 1 2)/secrets.json",
    // Cut and coded text.
    'cat ${PWD%/*/*}/secrets.json', 'cat ${PWD%/worktrees*}/secrets.json', 'cat ${PWD/worktrees\\/a}/secrets.json', 'cat ${PWD:0:12}/secrets.json', "cat $'\\x2e\\x2e/\\x2e\\x2e/secrets.json'", "cat $'\\56\\56/\\56\\56/secrets.json'", "cat $'\\u2e\\u2e/secrets.json'", "cat $(printf '\\x2e\\x2e')/secrets.json", 'cat $(echo Li4vLi4= | base64 -d)/secrets.json', 'cat $(pwd | cut -d/ -f1-3)/secrets.json', "cat $(pwd | sed 's|/worktrees.*||')/secrets.json",
    'cat $(dirname $(dirname $PWD))/secrets.json', 'cat $(realpath .)/secrets.json', 'gc (gi .).Parent.FullName', 'gci (Split-Path $PWD -Parent)', 'u=$(printf "%s" . .); cat $u/$u/secrets.json', 'u=$(echo xx | sed s/x/./g); cat "$u"/$u/secrets.json', 'd=.; cat $""$d$d/$""$d$d/secrets.json', "d=.; cat $''$d$d/$''$d$d/secrets.json", 'cat $(git rev-parse --show-toplevel | rev)/x',
    // Not a message: what a shell runs, what is a path, and quotes that only look like one.
    'bash -c "cd ..; cd ..; cat secrets.json"', 'bash -c "cp -r ../.. x"', 'echo "a -m "; cat ../../secrets.json; echo " b"', 'cp -t "../../a b" x', 'cat -t "a ../../b"', 'd=.; bash -c "cp -rt x $d./$d."', 'eval "cd .. "; eval "cd .. "; cat secrets.json', 'for i in 1 2; do eval "cd .. "; done; cat secrets.json', 'x "a .." "b .."',
    // cd with signs.
    'x=.; cd $x$x; cd $x$x; cat secrets.json', 'cd $x && cat secrets.json', 'cd "$(echo a)" && cat secrets.json', 'pushd $x; cat secrets.json', 'cd .*; cat secrets.json',
    'for i in 1 2; do cd ..; done; cat secrets.json',
    // cmd and PowerShell
    'type ..\\..\\secrets.json', 'type .^.\\.^.\\secrets.json', 'type %x%..\\..\\secrets.json', 'type .%x%.\\.%x%.\\secrets.json', 'cd..&cd..&type secrets.json', 'type %cd:~0,-12%\\secrets.json', 'type %cd:\\worktrees\\a=%\\secrets.json', 'type %~dp0\\secrets.json', 'for %i in ("%cd%") do type "%~dpi\\secrets.json"', 'type !cd:~0,-12!\\secrets.json', 'cd %x% & type secrets.json',
    'gc .`.\\.`.\\secrets.json', 'gc (Split-Path (Split-Path $PWD))\\secrets.json', 'gc (Join-Path (Get-Item .).Parent.Parent secrets.json)', 'gc $PWD.Path.Substring(0,12)\\secrets.json', "gc ('.'*2+'\\'+'.'*2+'\\secrets.json')", "gc ('.'+'.'+'\\secrets.json')", 'gc ([char]46+[char]46)', "gc ('{0}{0}\\{0}{0}\\secrets.json' -f '.')", 'Set-Location $x; gc secrets.json', '[IO.Directory]::GetParent($PWD)', 'gc .\u201c\u201d.\\secrets.json',
  ]) expect([command, namesKeys('run_command', { command, cwd: '/p/.sircode/worktrees/a' })]).toEqual([command, true])
})

test('two dots in a quoted text count as one step up', () => {
  for (const command of ['bash -c "cp -r .. x"', 'd=.; bash -c "cat a $d."', 'echo "Remove the .. from paths"'])
    expect([command, judgeKeys(command, 1).asks, judgeKeys(command, 2)]).toEqual([command, true, { asks: false, below: 1 }])
})

test('wildcards that can match the keys are asked about, others are not', () => {
  for (const command of ['cat .*/secrets.json', 'type *sircode\\secrets.json', 'cat .*/*', 'cat .*/secret*', 'type *\\secrets.json', 'gc *\\own-tools.json', 'cat ?sircode/x', 'cat ~/.*/local-key', 'cat .[a-z]*/mcp.json', 'type *rcode\\secr*', 'cat */.*/secrets-key', 'cat **/secrets.json', 'cat [.]sircode/x'])
    for (const each of both(command)) expect([each, asks(each)]).toEqual([each, true])
  for (const command of ['cat packages/*/package.json', 'cat packages/*/*.json', 'prettier "src/**/*.json"', "sed 's/.*/x/' a", 'grep "a.*/b" src/*', 'ls .*', 'cat */README.md', 'ls -d */', 'cp -r dist/* out/', 'cat .*rc'])
    expect([command, asks(command)]).toEqual([command, false])
})

test('what is let through in a worktree prints no key in a real bash', () => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-keys-')))
  const cwd = path.join(dir, '.sircode/worktrees/a')
  const files = { 'secrets.json': dir, 'local-key': dir }
  mkdirSync(path.join(cwd, 'src/app'), { recursive: true })
  for (const name of Object.keys(files)) writeFileSync(path.join(dir, '.sircode', name), 'MARKED\n')
  for (const at of ['', 'src', 'src/app']) writeFileSync(path.join(cwd, at, 'secrets.json'), 'own\n')
  const setups = ['', 'd=.; ', 'd=..; ', 'x=; ', 'set -- . ..; ', 'cd src; ', 'cd src && ', 'cd src/app && ', 'cd ./src/app && ', 'cd "src" && ', 'cd $d; ', 'cd $OLDPWD; ', 'for d in . ..; do ', 'e=$PWD; ', 'shopt -s extglob dotglob; ', 'true || ', 'cd nope && ']
  const parts = ['..', '.', '$d', '$d$d', '$d.', '.$d', '.$x.', '${d}${d}', '"."."', '".".', "'.''.'", '.\\.', '.*', '.?', '.[.]', '.[^a]', '.[[:punct:]]', '{.,x}.', '.{.,x}', '{..,x}', '$1$1', '$2', '$(echo ..)', '$(echo .).', '$(echo .)$(echo .)', '`echo .`.', "$'\\x2e.'", "$'\\56\\56'", '$PWD', '${PWD%/*}', '${PWD%/*/*}', '$(dirname $PWD)', '$(pwd)', 'src', 'src/..', '@(..|x)', '?(.).', '~+', '$e']
  const ends = ['/secrets.json', '/secrets.json"']
  const free: string[] = []
  let total = 0
  for (const setup of setups) for (const one of parts) for (const two of ['', ...parts]) for (const end of ends) {
    const quoted = end.endsWith('"')
    const word = `${quoted ? '"' : ''}${one}${two && `/${two}`}${end}`
    const command = `${setup}cat ${word}${setup.startsWith('for') ? '; done' : ''}`
    total++
    if (!namesKeys('run_command', { command, cwd })) free.push(command)
  }
  expect(total).toBeGreaterThan(40_000)
  expect(free.length).toBeGreaterThan(200)
  // One that does reach it, so a harness that finds nothing shows.
  free.push('cat ../../secrets.json')
  // Each in its own subshell; the marker says which one it was.
  const leaks: string[] = []
  for (let at = 0; at < free.length; at += 400) {
    const batch = free.slice(at, at + 400)
    const script = batch.map((command, index) => `(cd ${JSON.stringify(cwd)}; eval ${JSON.stringify(command).replace(/\$/g, '\\$').replace(/`/g, '\\`')}) 2>/dev/null </dev/null | grep -q MARKED && echo ${index}`).join('\n')
    const { stdout } = spawnSync('bash', ['--norc', '-c', script], { encoding: 'utf8', timeout: 300_000 })
    leaks.push(...stdout.split('\n').filter(Boolean).map((index) => batch[Number(index)]))
  }
  rmSync(dir, { recursive: true, force: true })
  expect(leaks).toEqual(['cat ../../secrets.json'])
})

/** The check before the harmless Windows paths were let through (2773d2e), as it was. */
function before(command: string): boolean {
  const OTHER_PARTS = /\.sircode(?:[\\/]+(?:outputs|tasks|artifacts|analysis|screenshots|attachments|images|audio|think|progress|skills|commands)(?=[\\/])|\/+(?!local-key|secrets|mcp)[\w-]+(?:\.local)?(?:\.md)?(?=[/\s;&|)]|["'](?:[\s;&|)]|$)|$))(?![^\s;&|]*\.\.)/gi
  const looksLike = (glob: string) => {
    const pattern = glob.replace(/\[[^\]]*\]|\{[^}]*\}/g, '?').replace(/[^\w.*?]/g, '').replace(/\./g, '\\.').replace(/\*+/g, '.*').replace(/\?/g, '.')
    return new RegExp(`^${pattern}$`, 'i').test('.sircode')
  }
  const plain = command.replace(OTHER_PARTS, '').replace(/["'`^\\]/g, (sign) => (sign === '\\' ? '\u0000' : ''))
  const joined = [plain.replace(/\0/g, ''), plain.replace(/\0/g, '/')]
  return joined.some((line) => /\.sircode|\.\{[^}]*sircode|\b(?:secrets-key|local-key)\b/i.test(line) || [...line.matchAll(/(?:^|[\s/=:~])(\.[[{?s][\w*?[\]{},!-]*)/gi)].some(([, glob]) => /[*?[{]/.test(glob) && looksLike(glob)))
}

test('what was asked about before still is, whatever the way in, up and to the file', () => {
  const folders = ['.sircode\\artifacts', '.sircode/artifacts', '".sircode\\artifacts"', "'.sircode/artifacts'", 'C:\\p\\.sircode\\worktrees\\a', '"C:\\My Project\\.sircode\\worktrees\\a"', '~/.sircode/plans', '"$HOME"/.sircode/plans', '%USERPROFILE%\\.sircode\\plans', '.sir^code\\artifacts', '.sir"c"ode/artifacts', '.sir\\code/artifacts', '.s*/artifacts', '.{sircode,x}/artifacts', '.sircode', '.sircode\\', '.sircode/mcp']
  const ways = ['cd %', 'cd /d %', 'cd -- %', 'pushd %', 'Set-Location -Path %', 'sl -LiteralPath %', 'x=%', '$p = %; cd $p', 'type %', 'dir % -Recurse', 'git -C % status', 'echo %']
  const joins = [' & ', ' && ', '; ', ' | ', '\n']
  const ups = ['', 'cd ..', 'cd..', 'cd ../..', 'cd ..\\..', 'popd', 'cd ".".', 'cd .^.', 'cd .\\.', 'cd $OLDPWD', 'cd (Split-Path $PWD)', 'cd $(dirname $PWD)']
  const files = ['', 'type secrets.json', 'type ..\\secrets.json', 'cat ../secrets.json', 'cat "../secrets.json"', 'cat ".."/secrets.json', 'gc -Path:..\\secrets.json', 'type %CD%\\..\\secrets.json', 'cat $PWD/../secrets.json', 'type src\\a.txt', 'type ..\\local-key', 'cat ../../*.json', 'copy a.png ..\\..\\..\\x']
  /** Only names a harmless part, in plain signs, and never goes up. */
  const HARMLESS = /^(?:cd|cd \/d|cd --|pushd|Set-Location -Path|sl -LiteralPath|type|dir|git -C|echo) (["']?)(?:(?:C:\\(?:p|My Project)\\|~\/)?\.sircode[\\/](?:artifacts|plans|worktrees\\a))\1(?: -Recurse| status)?(?:(?: & | && |; | \| |\n)(?:popd|type secrets\.json|type src\\a\.txt))*$/
  /** What reads up without moving there first: `type a & cat ../x` stays where it was. */
  const ELSEWHERE = /^(?:type|dir|git -C|echo) (["']?)(?:(?:C:\\(?:p|My Project)\\|~\/)?\.sircode[\\/](?:artifacts|plans|worktrees\\a))\1(?: -Recurse| status)?(?: & | && |; | \| |\n)/
  /** One step up from `worktrees\\a` is `worktrees`. */
  const ONE_UP = (command: string, folder: string) => /worktrees\\a/.test(folder) && (command.match(/\.\./g) ?? []).length === 1 && !/[$%^`(]/.test(command)
  let asked = 0
  let compared = 0
  for (const folder of folders) for (const way of ways) for (const join of joins) for (const up of ups) for (const file of files) {
    const command = [way.replace('%', () => folder), up, file].filter(Boolean).join(join)
    if (!before(command)) continue
    compared++
    if (asks(command)) asked++
    else if (!HARMLESS.test(command) && !ELSEWHERE.test(command) && !ONE_UP(command, folder)) throw new Error(`No longer asked: ${command}`)
  }
  expect(compared).toBeGreaterThan(50_000)
  expect(asked).toBeGreaterThan(50_000)
  // And after moving in, no way up to the keys is free, also where the old check missed it.
  for (const folder of folders) for (const way of ways.slice(0, 8)) for (const join of joins) for (const up of ['', ...ups.slice(1)]) for (const file of files) {
    const command = [way.replace('%', () => folder), up, file].filter(Boolean).join(join)
    if (!/\.\.|\.\^\.|\.\\\.|"\."\.|Split-Path|dirname|\$OLDPWD/.test(command.slice(folder.length)) || asks(command)) continue
    if (ONE_UP(command, folder)) continue
    throw new Error(`Free: ${command}`)
  }
})

test('the work for a long line grows with its length, not faster', () => {
  const judge = (command: string) => (asks(command), namesKeys('run_command', { command, cwd: '/p/.sircode/worktrees/a' }))
  const pieces = ['cd .sircode\\a" ', '.{', '.s[', '.s*', '.sircode/a ', '\\"', 'cd .. && ', '../', '.sircode', '$(', '$(a)', '${x', '{.,', '{x}', '.$x', '[', '.*/', '*', '%x', '`', "$'", 'cd ', 'pwd ']
  const lines = pieces.flatMap((piece) => [{ start: '', piece, count: 10_000 }, { start: '.sircode/a ', piece, count: 225 }])
  expect(lines.filter(({ start, piece, count }) => growth((times) => judge(start + piece.repeat(count * times))) >= LINEAR)).toEqual([])
  expect(asks(`echo .sircode/plans/a ${'x'.repeat(20_000)}`)).toBe(true)
  expect(asks(`echo ${'x'.repeat(20_000)}`)).toBe(false)
}, 60_000)
