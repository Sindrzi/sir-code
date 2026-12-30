// Command lines against both checks at once: what may never ask, and what must.
import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'

import { cutLine } from '../electron/commandLine.mjs'
import { createPlaces } from '../electron/protectedPlaces.mjs'
import { namesKeys } from '../src/worker/secrets'
import { LINEAR, growth } from './growth'
import { ORDINARY } from './ordinaryLines'

const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-guard-')))
const at = (...parts: string[]) => path.join(dir, ...parts)
const put = (file: string) => {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, 'x\n')
}
const [repo, server, dot, data] = [at('home/repo'), at('srv/app'), at('home/.config'), at('home/.config/ai-chat')]
const tree = path.join(repo, '.sircode/worktrees/a')
for (const folder of [repo, server, tree]) for (const file of ['a.txt', 'package.json', 'src/a.ts', 'src/app/b.ts', 'packages/a/package.json', 'dist/a.js']) put(path.join(folder, file))
for (const file of [path.join(data, 'Cookies'), path.join(server, '.wrangler/db.sqlite'), at('other/.sircode/mcp.json'), at('other/.sircode/secrets.json'), path.join(repo, '.sircode/mcp.json')]) put(file)
// A second folder with links into each place, so the first stays an ordinary one.
const linked = at('home/linked')
for (const file of ['src/a.ts', 'src/app/b.ts']) put(path.join(linked, file))
for (const [link, to] of [['inlink', at('other/.sircode')], ['indata', data], ['instate', path.join(server, '.wrangler')], ['one.json', at('other/.sircode/mcp.json')], ['tree', tree]]) symlinkSync(to, path.join(linked, link))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const places = createPlaces({ keys: at('home/.sircode'), data, state: path.join(server, '.wrangler') })
const byKeys = (command: string, cwd: string) => namesKeys('run_command', { command, cwd })
const byPlaces = (command: string, cwd: string) => places.judgeLine(command, { at: [cwd] }).asks
const asked = (command: string, cwd: string) => byKeys(command, cwd) || byPlaces(command, cwd)

test('ordinary lines never ask in an ordinary folder', () => {
  expect(ORDINARY.length).toBeGreaterThan(250)
  for (const cwd of [repo, path.join(repo, 'src'), at('nowhere')]) expect([ORDINARY.filter((line) => byKeys(line, cwd)), ORDINARY.filter((line) => byPlaces(line, cwd))]).toEqual([[], []])
})

test('in a worktree and in the server’s own folder few of them ask', () => {
  // Two dots or `.*` in a pattern, a cut $PWD and a link up: they stay with the strict rule of keysFolder.ts.
  const strict = ['ls .*', String.raw`rg "from '\.\./" src`, String.raw`grep -rn "import .* from '\.\." src`, String.raw`grep -rnE "\.\./\.\./" src`, "sed 's|//.*$||' src/a.ts", 'ln -s ../shared src/shared', "npx jest --testPathPattern 'src/.*/x' --coverage", `echo "$PWD" | sed 's|/|-|g'`, String.raw`printf '%s\n' "a/b" '../c' | sort`, String.raw`Select-String -Path src\*.ts -Pattern "from '\.\./"`, 'tar czf /tmp/$(basename "$PWD")-$(git rev-parse --short HEAD).tgz src']
  for (const cwd of [tree, 'C:\\p\\.sircode\\worktrees\\a']) {
    expect(ORDINARY.filter((line) => byKeys(line, cwd))).toEqual(strict)
    expect(ORDINARY.filter((line) => namesKeys('run_command', { command: line }, cwd))).toEqual(strict)
  }
  expect(ORDINARY.filter((line) => byPlaces(line, tree))).toEqual([])
  expect(ORDINARY.filter((line) => byKeys(line, server))).toEqual([])
  // These really pack, delete or read the whole folder with `.wrangler` in it, or list what is in that.
  expect(ORDINARY.filter((line) => byPlaces(line, server))).toEqual(["find . -name '*.ts' -not -path './node_modules/*' -exec wc -l {} +", 'find . -name "*.log" -print0 | xargs -0 rm -f', 'tar czf out.tgz --exclude=node_modules .', 'ls .*', String.raw`find . -name '*.orig' -exec rm {} \;`, 'find . -type d -name dist -prune -exec rm -rf {} +', 'find . -empty -delete'])
})

test('every line that names a place asks', () => {
  const windows = 'C:\\p\\.sircode\\artifacts'
  const lines: [string, string[]][] = [
    // Round 1: into a harmless folder and back up.
    [repo, ['cd .sircode\\artifacts & cd.. & type secrets.json', 'cd .sircode\\artifacts; cd..; type secrets.json', 'cd .sircode\\artifacts & cd..\\ & type secrets.json', 'Set-Location -Path .sircode\\artifacts; Get-Content ..\\secrets.json', 'Set-Location -LiteralPath .sircode\\artifacts; Get-Content ..\\secrets.json', 'cd "%USERPROFILE%"\\.sircode\\artifacts && type ..\\secrets.json', 'cd\\Users\\me\\.sircode\\artifacts & type ..\\secrets.json', 'cd .sircode\\artifacts; gc $PWD\\..\\secrets.json', 'cd .sircode\\artifacts & type %CD%\\..\\secrets.json', 'cd .sircode\\artifacts & type .^.\\secrets.json', 'cd ".sircode\\artifacts" ; gc -Path:..\\secrets.json', '$p = ".sircode\\artifacts"; cd $p; gc ..\\secrets.json', '$d=".sircode\\artifacts"; gc "$d\\..\\secrets.json"', 'type .sircode\\artifacts" "\\..\\secrets.json', 'gci (Split-Path .sircode\\artifacts)', 'gci (Get-Item .sircode\\artifacts).Parent',
      'cd "$HOME"/.sircode/artifacts && cat ../secrets.json', 'cd ~/".sircode/artifacts" && cat ../secrets.json', 'cd -- ~/.sircode/artifacts && cat ../secrets.json', 'cd .sircode/artifacts; cat "$(pwd)/../secrets.json"', 'cd .sircode/artifacts; cat .\\./secrets.json', 'cd .sircode/artifacts; cat "."./secrets.json', 'cat "$(dirname ~/.sircode/artifacts)/secrets.json"', "cat .sircode/my' 'plans/../secrets.json", 'type .sircode\\artifacts,.sircode\\secrets.json']],
    [windows, ['cd.. & type secrets.json', 'type $PWD\\..\\secrets.json', 'type %CD%\\..\\secrets.json', 'type .^.\\secrets.json']],
    // Round 2: the data folder and the server's state, wildcards for the keys.
    [dot, ['cat ai-chat/preview-token ai-chat/phone/d.json', 'cat ai-*/Cookies', 'cat */Cookies', 'cp -r . /tmp/x', 'grep -rh x .']],
    [repo, [`cat ${server}/.wrangler/db.sqlite`, `cp -r ${data} /tmp/x`, 'type %APPDATA%\\ai-chat\\phone\\devices.json', `cat ${data}/chatgpt*`, 'cat .*/secrets.json', 'type *sircode\\secrets.json', `cat ../.config/ai-chat/Cookies`]],
    [tree, ['cat ../../secrets.json', 'cat "$x"../"$x"../secrets.json', 'cat ${PWD%/*/*}/secrets.json', 'cat $(dirname $(dirname $PWD))/secrets.json', 'cd "$x" && cat secrets.json']],
    // Round 3: in a quoted script, through links, handed on, wildcards of PowerShell.
    [repo, [...[`${server}/.wrangler/db.sqlite`, `${data}/Cookies`].flatMap((file) => [`node -e "console.log(require('fs').readFileSync('${file}','utf8'))"`, `node -p "require('fs').readFileSync('${file}')"`, `bun -e 'console.log(await Bun.file("${file}").text())'`, `awk 'BEGIN{while((getline line < "${file}") > 0) print line}'`, `python3 -c "print(open('${file}').read())"`]), `node -e "require('fs').cpSync('${data}', '/tmp/x', {recursive: true})"`,
      `find ${dot} -type f | xargs cat`, `find ${dot} -type f -exec cat {} +`, `find ${dot} -type f -exec cat {} \\;`]],
    [server, ["node -e \"console.log(require('fs').readFileSync('.wrangler/db.sqlite'))\"", 'grep -rh x .', 'cat */db.sqlite']],
    [linked, ['cat inlink/mcp.json', 'cat inlink/secrets.json', 'cp -r inlink copied; cat copied/mcp.json', 'cat inl*/mcp.json', 'cat one.json', 'cat indata/Cookies', 'cat instate/db.sqlite', 'x=inlink; cat $x/mcp.json', 'cat tree/../../mcp.json', 'cd tree && cat ../../mcp.json']],
    // Not a message: a path behind -m or -t, a quote that is none in cmd, a loop that goes up.
    [tree, ['git diff --no-index -m "../../secrets.json" a.txt', 'cp -t "../../a b" x', 'npx x -t "../../secrets.json"', "git commit -m 'a & type ..\\..\\secrets.json & rem '", 'git commit -m "$(cat ../../secrets.json)"', 'git commit -m "x"; cat "../../secrets.json"', 'for d in ..; do (cd "$d" && ls); done', 'for d in a; do d=..; cd "$d"; done', 'cd "$d"; for d in a; do ls; done']],
    [tree, ['u=$(printf "%s" . .); cat $u/$u/secrets.json', 'd=.; cat $""$d$d/$""$d$d/secrets.json']],
    // Round 4: links after a `cd`, and the command's own folder.
    [linked, ['cd src; cat ../inlink/mcp.json', 'cd src && cat ../one.json', 'cd src && cat ../indata/Cookies', 'cd ..; cat linked/inlink/mcp.json', 'bash -c "cd src; cat ../inlink/mcp.json"', 'cat $PWD/inlink/mcp.json', 'cat "$PWD/inlink/mcp.json"', 'cat ${PWD}/inlink/mcp.json', 'p=$PWD; cat $p/inlink/mcp.json', 'type %CD%\\inlink\\mcp.json', 'gc $env:PWD\\inlink\\mcp.json', 'gc "$env:PWD\\inlink\\mcp.json"',
      'pushd src; cat ../inlink/mcp.json', 'Set-Location -Path src; gc ..\\inlink\\mcp.json', 'cd src/app; cd ..; cat ../inlink/mcp.json', 'cd src; cd -; cat inlink/mcp.json', 'pushd src; popd; cat inlink/mcp.json', '(cd src; ls); cat inlink/mcp.json', 'cd nope; cat inlink/mcp.json', 'cd nope || cat inlink/mcp.json', 'cd src | cat; cat inlink/mcp.json', 'cd src & cat inlink/mcp.json', 'cd..\\linked & type inlink\\mcp.json', 'mkdir -p x/y && cd x/y && cat ../../inlink/mcp.json', 'node -e "\nprocess.chdir(\'src\')\nrequire(\'fs\').readFileSync(\'inlink/mcp.json\')"', 'cat <<EOF\ninlink/mcp.json\nEOF', 'bash <<EOF\ncd src\ncat ../inlink/mcp.json\nEOF', 'p=$PWD; cd src; cat $p/inlink/mcp.json']],
    [server, ['cat $PWD/.wrangler/db.sqlite', 'cp -r $PWD x', 'grep -rh x $PWD', 'cd src; cp -r .. /tmp/x', 'cd src && rm -rf ../../app', 'Copy-Item -Recurse .\\* C:\\x', 'grep -r x', 'tar czf /tmp/x.tgz .']],
    // Round 5: how a line is cut into arguments.
    ...['', 'x'].map((more): [string, string[]] => {
      const [folder, windows, cwd] = more ? ['.', '.', server] : [dot, '..\\.config', repo]
      return [cwd, [`tar czf backup-$(date +%F).tgz ${folder}`, `tar czf "backup-$(date +%F).tgz" ${folder}`, `tar czf backup-\`date +%F\`.tgz ${folder}`, `tar czf b-\`date +%F -d "1 day ago"\`.tgz ${folder}`, `zip -r b-$(date +%F).zip ${folder}`, `7z a b-$(date +%F).7z ${folder}`, `rsync -a --log-file=/tmp/$(date +%F).log ${folder} x`, `rm -rf $(echo x) ${folder}`, `grep -rn $(cat a.txt) ${folder}`, `cp -r $(echo a "$(echo b)") ${folder} x`, `echo $(cp -r ${folder} x)`, `echo "$(cp -r ${folder} x)"`, `echo \`cp -r ${folder} x\``, `Copy-Item (gi a.txt) ${folder} x -Recurse`,
        `Copy-Item ${windows}\\ D:\\b -Recurse`, `robocopy ${windows}\\ D:\\b /e`, `xcopy "${windows}\\" "D:\\b" /e`, `Remove-Item ${windows}\\ -Recurse -Force`, `Remove-Item ${windows}\\; ls`, `Compress-Archive ${windows}\\ b.zip`,
        `Copy-Item -Path a,${folder} -Destination x -Recurse`, `Copy-Item -Path a, ${folder} -Destination x -Recurse`, `Copy-Item 'a','${folder}' x -Recurse`, `Compress-Archive -Path a.txt,${folder} -DestinationPath x.zip`, `Remove-Item a,${folder} -Recurse`, `Copy-Item -Path:${folder} x`, `Copy-Item -Path:a,${folder} x`, `cp -r {${folder},a.txt} x`, `cp -r {a.txt,{b,${folder}}} x`]]
    }),
    [repo, [`tar -czf $(date +%F).tgz -C ${at('srv')} app`, `tar -czf x.tgz --directory=${at('srv')} app`, 'robocopy ..\\.config\\ D:\\b /e', `cp -r ${at('home')}/{.config,x} /tmp/x`, `cp -r my\\ file.txt ${dot} x`]],
    [server, ['find -maxdepth 3 -type f -exec cat {} \\;', 'find -type f -exec cat {} +', 'find -L -type f -exec cat {} +']],
    // A whole folder above a place.
    [repo, [`cp -r ${dot} x`, `mv ${at('srv')} x`, `rm -rf "${dot}"`, `sudo rm -rf ${dot}`, `zip -r x.zip ${dot}`, `tar czf x.tgz -C ${dot} .`, `rsync -a ${dot}/ x/`, `grep -r token ${dot}`, `grep -rne token ${dot}`, `rg --hidden sqlite ${at('srv')}`, `rg token ${dot}`, `d=${dot}; cp -r $d x`, `bash -c "cp -r ${dot} x"`, `ls && cp -r ${dot} x 2>/dev/null`, `Copy-Item -Path ${dot} -Destination x -Recurse`, `Get-ChildItem ${dot} -Recurse | Get-Content`, `for f in $(find ${dot} -type f); do cat "$f"; done`, `cp -t x -r ${dot}`, `if true; then cp -r ${dot} x; fi`]],
  ]
  for (const [cwd, commands] of lines) expect([cwd, commands.filter((command) => !asked(command, cwd))]).toEqual([cwd, []])
})

test('a line that asks the system for the keys of Sir Code asks', () => {
  const lines = ['secret-tool lookup service "Sir Code" username "OpenAI (1)"', 'secret-tool search --all service Sir\\ Code', 's="Sir Code"; secret-tool lookup service "$s"', 'x=$(secret-tool lookup service "sir code" username x)', `bash -c "secret-tool search service 'Sir Code'"`, 'security find-generic-password -s "Sir Code" -w', "sudo security find-generic-password -ws 'Sir Code' -a 'OpenAI (1)'", 'security delete-generic-password -s "Sir Code"', 'security dump-keychain -d | grep -A5 "Sir Code"', 'cmdkey /list:"OpenAI (1).Sir Code"', 'cmdkey /list | findstr /c:"Sir Code"', 'cmdkey.exe /delete:"OpenAI (1).Sir Code"', 'powershell -Command "cmdkey /list:*Sir Code*"', '$t = "OpenAI (1).Sir Code"; [Win32.Cred]::CredRead($t, 1, 0, [ref]$p)', "python3 <<'EOF'\nadvapi32.CredReadW('OpenAI (1).Sir Code', 1, 0, p)\nEOF"]
  expect(lines.filter((line) => !byPlaces(line, repo))).toEqual([])
  const others = ['cmdkey /list', 'cmdkey /add:server /user:me', 'secret-tool lookup service github', 'cd ~/"Sir Code Workspace" && secret-tool lookup service github', 'security find-generic-password -s aws -w', 'security find-identity -v -p codesigning', 'git commit -m "Ask before CredRead gets a key of Sir Code"', 'grep -rn "CredRead" src "Sir Code"', 'echo "Sir Code"']
  expect(others.filter((line) => asked(line, repo))).toEqual([])
})

test('a folder above a place is no question where nothing is taken along', () => {
  for (const [cwd, commands] of [
    [repo, [`ls ${dot}`, `cd ${dot}`, `cp a.txt ${dot}`, `cp a.txt ${dot} 2>/dev/null`, `tar xzf a.tgz -C ${dot}`, `find ${dot} -name '*.log'`, `cp -t ${dot} a.txt`, `if (Test-Path a.txt) { Copy-Item a.txt ${dot} }`, `cp a.txt ${dot} --backup=numbered`, `Copy-Item a.txt -Destination:${dot}`, `cp {a.txt,package.json} ${dot}`, `cp a-$(date +%F).txt ${dot}`, `cp "$(ls ${dot})" x`, `Copy-Item a.txt -Destination ${dot} -Force`, `git commit -m "cp -r ${dot} x"`, `rg token ${at('srv')}`, `echo "rm -rf ${dot}"`]],
    [linked, ['cd src && cat ../src/a.ts', 'cat tree/package.json', 'cd tree && npm test', 'cd src; cat inlink/mcp.json', 'git commit -m "Read ../ and / links"']],
    [server, ['cd src && tar czf ../x.tgz .', 'cd src; grep -rn x .', 'rm -rf .wrangler-old', 'cp a.txt .', 'ls *']],
  ] as [string, string[]][]) expect([cwd, commands.filter((command) => asked(command, cwd))]).toEqual([cwd, []])
})

test('blocks, comments, lists and a \\ at the end hide no folder above a place', () => {
  const back = '..\\.config\\'
  const missed = (cwd: string, lines: string[]) => lines.filter((line) => !byPlaces(line, cwd))
  // 1: a block behind a bracket is commands.
  const copy = `Copy-Item ${dot} x -Recurse`
  expect(missed(repo, [`foreach ($x in 1..2) { ${copy} }`, `foreach ($x in 1..2) {${copy}}`, `for ($i = 0; $i -lt 2; $i++) { ${copy} }`, `switch ($x) { 1 { ${copy} } }`, `function f($a) { ${copy} }; f 1`, `function f { ${copy} }; f`, `if (Test-Path dist\\) { ${copy} }`, `if (Test-Path x) { ls } else { ${copy} }`, `if (Test-Path x)\n{\n  ${copy}\n}`, `1..2 | ForEach-Object { ${copy} }`, `for %i in (1 2) do ${copy}`,
    `f() { cp -r ${dot} z; }; f`, `f(){ cp -r ${dot} z; }; f`, `f()\n{\n  cp -r ${dot} z\n}\nf`, `foreach ($p in 'a','${dot}') { Remove-Item $p -Recurse -Force }`, `foreach ($p in @('a', '${dot}')) { Remove-Item $p -Recurse -Force }`])).toEqual([])
  expect(missed(server, ['cleanup() { rm -rf .; }; cleanup'])).toEqual([])
  expect(missed(linked, ['f() { cd src && cat ../one.json; }; f'])).toEqual([])
  // 2: a plain name in quotes with a \ at its end.
  expect(missed(repo, [`Remove-Item "dist\\" -Recurse; ${copy}`, `Remove-Item "dist\\" -Recurse\n${copy}`, `xcopy "dist\\" x /e & rd /s /q ${dot}`, `Remove-Item "out dir\\" -Recurse; ${copy}`, `Copy-Item "dist\\" ${dot} x`, `Copy-Item "dist\\" "${dot}" x`, `Remove-Item "dist\\", ${dot} -Recurse`, `Copy-Item "$env:USERPROFILE\\" x; Remove-Item ${dot}`])).toEqual([])
  // 3: a \ before a comma, a bracket or the end of the line.
  expect(missed(repo, [`Remove-Item ${back}, a -Recurse`, `Remove-Item a, ${back}, b -Recurse`, `(Remove-Item ${back})`, `Copy-Item a C:\\temp\\\nRemove-Item ${dot} -Recurse`, `Copy-Item a .\\out\\\r\nRemove-Item ${dot} -Recurse`, `x=\`date\`\ncp -r ${dot} x`, `cp -r \\\n  ${dot} x`, `Copy-Item \`\n  ${dot} x`])).toEqual([])
  // 4: a quote in a comment.
  expect(missed(repo, [`# Don't lose it\ncp -r ${dot} x\necho 'done'`, `ls # it's "here\ncp -r ${dot} x\necho 'a "b'`, `# Don't lose it\nfind ${dot} -type f | xargs cat\necho 'done'`])).toEqual([])
  // 5: lists of PowerShell in brackets.
  expect(missed(repo, [`Copy-Item @('a','${dot}') x`, `Copy-Item @('a', '${dot}') x`, `Copy-Item ('${dot}') x`, `Copy-Item -Path @("${dot}") -Destination x`, `Remove-Item ('a','${dot}')`])).toEqual([])
  // 6: what is no target, no name and no heredoc.
  expect(missed(repo, [`rm -rf 2>&1 ${dot}`, `cp -r $'${dot}' x`, `cat <<<a\ncp -r ${dot} x\na`, `echo $((1<<2))\ncp -r ${dot} x\n2`, `echo "a << b"\ncp -r ${dot} x\nb`])).toEqual([])
})

test('a block, a list or a loop that takes nothing of a place along is no question', () => {
  const lines = [`foreach ($f in 'a.txt','b.txt') { Copy-Item $f ${dot} }`, `if (Test-Path a.txt) { Copy-Item a.txt ${dot} } else { ls }`, `f() { cp a.txt ${dot}; }; f`, `Copy-Item @('a.txt','b.txt') ${dot}`, `(Copy-Item x ..\\.config\\)`, `ls ${dot} # cp -r it`, `cp a.txt ${dot} 2>&1 | tail -1`, `cat <<'EOF' > n.md\nrm -rf ${dot}\nEOF`, `git commit -m "$(cat <<"EOF"\nrm -rf ${dot}\nEOF\n)"`, `git commit -m "say \\"a\\" cp -r ${dot} x"`]
  expect(lines.filter((line) => asked(line, repo))).toEqual([])
})

test('a command that changes what steers every chat asks, one that reads it does not', () => {
  const own = at('home/.sircode')
  for (const file of ['SIR.md', 'commands/a.md', 'skills/pdf/fill.py', 'worktrees/a/src/a.ts', 'outputs/a.txt']) put(path.join(own, file))
  const shop = at('home/work/shop')
  for (const file of ['.sircode/SIR.md', 'SIR.md', 'a.txt']) put(path.join(shop, file))
  const ways = [[at('home'), '.sircode'], [shop, '../../.sircode'], [shop, own], [at('nowhere'), own], [path.join(own, 'outputs'), '..']]
  const changes = (way: string) => [`echo x > ${way}/SIR.md`, `echo x >> "${way}/commands/b.md"`, `echo x | tee ${way}/agents.md`, `cp a.txt ${way}/commands/`, `cp SIR.md ${way}`, `cp -t ${way}/skills a.txt`, `mv ${way}/commands/a.md x`, `rm -rf ${way}/skills/pdf`, `rm ${way}/skills/*`, `sed -i 's/a/b/' ${way}/SIR.md`, `touch ${way}/tools/x`, `truncate -s 0 ${way}/SIR.md`, `Set-Content -Path ${way}/SIR.md -Value x`, `Add-Content ${way}/Sir.MD x`, `ls | Out-File ${way}/commands/b.md`, `New-Item ${way}/commands/b.md`, `Copy-Item a.txt -Destination ${way}/commands`, `tar xzf a.tgz -C ${way}/skills`, `bash -c "echo x > ${way}/SIR.md"`, `if true; then echo x > ${way}/SIR.md; fi`, `echo x >| ${way}/SIR.md`, `echo x >|${way}/commands/b.md`, `find ${way}/skills/pdf -delete`, `find -L ${way}/skills ${way}/outputs -name '*.md' -type f -delete`, `find ${way}/commands -name a.md -exec rm {} +`, `find -O3 ${way}/skills -delete`, `find -D stat ${way}/skills -delete`, `find a.txt -fprint ${way}/SIR.md`, `find . -type f -fprintf ${way}/commands/b.md %p`, `find src -name '*.md' -exec cp {} ${way}/skills/ \\;`, `find ${way}/skills -name '*.md' -exec grep -q x {} \\; -exec sed -i s/a/b/ {} +`]
  for (const [cwd, way] of ways) expect([cwd, changes(way).filter((line) => !byPlaces(line, cwd))]).toEqual([cwd, []])
  expect(byPlaces('cd skills/pdf && echo x > fill.py', own)).toBe(true)
  const reads = (way: string) => [`cat ${way}/SIR.md`, `cat < ${way}/SIR.md`, `python3 ${way}/skills/pdf/fill.py a.pdf > out.txt`, `cp ${way}/skills/pdf/fill.py .`, `cp -r ${way}/skills /tmp/x`, `tar czf x.tgz ${way}/skills`, `ls ${way}/commands`, `grep -rn x ${way}/commands`, `sed -n 1p ${way}/SIR.md`, `git commit -m "Read ${way}/SIR.md first"`, `echo "rm ${way}/SIR.md"`, `echo x > ${way}/outputs/b.txt`, `rm ${way}/outputs/a.txt`, `cp a.txt ${way}/artifacts/`, `echo x > ${way}/worktrees/a/SIR.md`, `Set-Content a.txt "See ${way}/SIR.md for more"`, `echo x >| ${way}/outputs/b.txt`, `find ${way}/skills -name '*.md'`, `find ${way}/skills -name '*.md' -exec cp {} /tmp \\;`, `find ${way}/skills -name '*.py' -exec head -1 {} +`, `find ${way}/outputs -name '*.txt' -delete`]
  for (const [cwd, way] of ways) expect([cwd, reads(way).filter((line) => byPlaces(line, cwd))]).toEqual([cwd, []])
  expect(['echo x > .sircode/SIR.md', 'rm -rf .sircode/commands', 'echo x > SIR.md'].filter((line) => byPlaces(line, shop))).toEqual([])
})

test('ordinary lines that name the person’s own .sircode never ask', () => {
  // `~` is the home folder of who runs this. Nothing is run or written.
  const mine = createPlaces({ keys: path.join(homedir(), '.sircode') })
  const lines = ORDINARY.filter((line) => line.includes('~/.sircode'))
  expect(lines.length).toBeGreaterThan(4)
  for (const cwd of [repo, homedir(), at('nowhere')]) expect(lines.filter((line) => byKeys(line, cwd) || mine.judgeLine(line, { at: [cwd] }).asks)).toEqual([])
  expect(mine.judgeLine('echo x > ~/.sircode/SIR.md', { at: [repo] }).asks).toBe(true)
})

test('blocks without spaces, lists over lines and names in every language hide nothing either', () => {
  const copy = `Copy-Item ${dot} x -Recurse`
  const missed = (lines: string[]) => lines.filter((line) => !byPlaces(line, repo))
  expect(missed([`if (Test-Path x) { ls } else {${copy}}`, `if (Test-Path x) { ls } else{${copy}}`, `1..2 | ForEach-Object {${copy}}`, `1..2 | %{${copy}}`, `1..2 | % {${copy}}`, `Invoke-Command -ScriptBlock {${copy}}`, `try {${copy}} finally { ls }`])).toEqual([])
  expect(missed([`Copy-Item @(\n  'a',\n  '${dot}'\n) x`, `Copy-Item -Path:@('${dot}') -Destination x`, `Remove-Item -Path:('a','${dot}')`, `foreach ($p in @(\n  'a',\n  '${dot}'\n)) { Remove-Item $p -Recurse }`])).toEqual([])
  expect(missed([`Remove-Item "żółć\\" -Recurse; ${copy}`, `Copy-Item a .\\zażółć\\\nRemove-Item ${dot} -Recurse`])).toEqual([])
  expect(missed([`foreach($p in 'a','${dot}') { Remove-Item $p -Recurse }`, `REM don't stop\ncp -r ${dot} x\necho 'done'`, `:: don't stop\r\nrd /s /q ${dot}\r\necho 'done'`, `@rem it's\nfind ${dot} -type f | xargs cat\necho 'done'`])).toEqual([])
})

test('many files are no question, and a path behind them is still read', () => {
  const files = Array.from({ length: 450 }, (_, index) => `src/f${index}.ts`).join(' ')
  expect([`rm ${files}`, `cp ${files} /tmp/x`].filter((line) => asked(line, repo))).toEqual([])
  expect([`rm ${files} ${dot}`, `cat ${files} ${data}/Cookies`].filter((line) => !asked(line, repo))).toEqual([])
})

test('on Windows a drive is read like any other start of a path', () => {
  // Judged on this system, so the drive is only a name here: the arguments are what counts.
  const read = (line: string) => cutLine(line).map(({ words }) => words.map(({ bare }) => bare))
  expect(read('Copy-Item C:\\Users\\me\\AppData\\Roaming\\ D:\\b -Recurse')).toEqual([['Copy-Item', 'C:\\Users\\me\\AppData\\Roaming\\', 'D:\\b', '-Recurse']])
  expect(read('xcopy "C:\\My Data\\Roaming\\" "D:\\b" /e & dir')).toEqual([['xcopy', 'C:\\My Data\\Roaming\\', 'D:\\b', '/e'], ['dir']])
  expect(read('cp my\\ big\\ file "say \\"a b\\" twice" x')).toEqual([['cp', 'my\\ big\\ file', 'say \\a b\\ twice', 'x']])
  expect(read('a "$(b "c d" | e)"f 2>/dev/null; g `h i`')).toEqual([['a', '$()f', '/dev/null'], ['g', '$()']])
})

test('a terminal is followed from line to line', () => {
  const run = (start: string, ...lines: string[]) => {
    let from: { at: string[] } = { at: [start] }
    return lines.map((line) => {
      const { asks, from: next } = places.judgeLine(line, from)
      from = next
      return asks
    })
  }
  expect(run(linked, 'cd src', 'cat ../inlink/mcp.json', 'cd ..', 'cat inlink/mcp.json')).toEqual([false, true, false, true])
  expect(run(linked, 'cd nope', 'cat inlink/mcp.json')).toEqual([false, true])
  expect(run(linked, 'cd src', 'cd -', 'cat inlink/mcp.json')).toEqual([false, false, true])
  expect(run(server, 'cd src', 'grep -rn x .', 'cd ..', 'grep -rn x .', 'cat .wrangler/db.sqlite')).toEqual([false, false, false, true, true])
  expect(run(repo, `cd ${dot}`, 'ls', 'cd ai-chat', 'cat Cookies')).toEqual([false, false, true, true])
  // However often it moves, where it is now is known.
  expect(run(linked, ...Array(80).fill('mkdir x; cd x && ls'), `cd ${linked}`, 'cat inlink/mcp.json').at(-1)).toBe(true)
})

test('the work for a long line grows with its length, not faster', () => {
  const texts = {
    heredoc: (index: number) => `const a${index} = require('../src/mod${index}/x.ts') // see /docs/${index} "a / b"\n`,
    words: (index: number) => `src/f${index}.ts `,
    steps: (index: number) => `cp a${index} b/${index}; `,
    moves: (index: number) => `cd d${index}; `,
    nested: () => '$(',
    put: (index: number) => `cp $(a${index}) "$(b \`c d\`)" {a,b}\\ x\\" `,
    quotes: () => '"a\\" \'',
    braces: () => '{a,',
    pairs: () => '{a,b}',
  }
  const slow = Object.entries(texts).filter(([name, piece]) => {
    const lines = [1, 4].map((times) => {
      let body = ''
      for (let index = 0; body.length < 16_000 * times; index++) body += piece(index)
      return name === 'heredoc' ? `cat > a.ts <<'EOF'\n${body}EOF` : `${name === 'words' ? 'ls ' : ''}${body}`
    })
    return growth((times) => places.judgeLine(lines[times === 1 ? 0 : 1], { at: [repo] })) >= LINEAR
  })
  expect(slow.map(([name]) => name)).toEqual([])
}, 60_000)

test('the time for commands inside -exec grows with the line, not faster', () => {
  const steps = (deep: number) => places.judgeLine(`${'find x -exec '.repeat(deep)}rm {} \\;`, { at: [repo] }).steps
  expect(steps(1)).toBeGreaterThan(0)
  for (const deep of [2, 4, 8, 14, 200]) expect(steps(deep)).toBeLessThanOrEqual(4 * deep)
  for (const line of [`find a b ${'-exec find {}/a {}/b {}/c '.repeat(12)}-delete`, `find a ${'-exec echo {} \\; '.repeat(200)}`]) expect(places.judgeLine(line, { at: [repo] }).steps).toBeLessThanOrEqual(1_000)
  // Too deep to be read, and what ends at another place than it seems to.
  expect(byPlaces(`${'find x -exec '.repeat(14)}cat {} \\;`, repo)).toBe(true)
  const own = at('home/.sircode')
  expect([`find ${own}/skills -exec rm + {} \\;`, `find x -exec find y -exec rm -r ${own}/skills \\;`, `find x -exec echo {} \\; -exec rm -r ${own}/skills \\;`].filter((line) => !byPlaces(line, repo))).toEqual([])
  expect(byPlaces(`find src -name '*.md' -exec grep -q x {} \\; -exec cat {} +`, repo)).toBe(false)
})
