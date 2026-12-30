// Which commands a permission rule covers.
//
// An allow rule is read strictly: a line passes only when sh and cmd.exe would
// split it the same way and every part of it is covered. Anything unclear is
// not covered, so the person is asked. A `*` stands for plain words and a few
// options known to be harmless, never for an option nobody thought of. A deny or ask rule is read broadly: it
// also catches the command behind sudo, inside `bash -c` or with odd quoting.
// It stops an agent that follows instructions; it is not a sandbox.

import { COMMANDS, LEAVES_FOLDER } from './planMode'

type Part = { text: string; words: string[] }

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f\u0085\u2018-\u201f\u2028\u2029\uff00-\uffef]/
/** Expanded or treated as an escape by one of the shells, inside quotes too. */
const LIVE = /[$`%!^]/
const MARKS = /[;&|<>(){}"]/

/** The commands of a line, or null when two shells could read it differently. */
export function splitLine(raw: string): Part[] | null {
  const line = raw.replace(/\r\n/g, '\n').trim()
  if (!line || line.length > 4_000 || CONTROL.test(line) || LIVE.test(line) || line.includes('\\"')) return null
  const parts: Part[] = []
  let words: string[] = []
  let word: string | null = null
  let quote = ''
  let from = 0
  const endWord = () => {
    if (word !== null) words.push(word)
    word = null
  }
  const endPart = (at: number) => {
    endWord()
    if (words.length) parts.push({ text: line.slice(from, at).trim(), words })
    words = []
    from = at + 1
  }
  for (let at = 0; at < line.length; at++) {
    const char = line[at]
    if (quote) {
      if (char === quote) quote = ''
      // cmd.exe does not know single quotes, and ends a line inside double ones.
      else if (char === '\n' || (quote === "'" && MARKS.test(char))) return null
      else word += char
    } else if (char === '"' || char === "'") {
      quote = char
      word ??= ''
    } else if (char === ' ' || char === '\t') endWord()
    else if (char === '\n' || char === ';' || char === '&' || char === '|') endPart(at)
    else if (MARKS.test(char)) return null
    else {
      // A file called "--exec=x" turns a leading glob into an option.
      if (word === null && /[*?[]/.test(char)) return null
      word = (word ?? '') + char
    }
  }
  if (quote) return null
  endPart(line.length)
  return parts.length ? parts : null
}

/** `/usr/bin/RM.exe` → `rm` */
const programOf = (word: string) =>
  (word.split(/[\\/]/).pop() ?? '').toLowerCase().replace(/\.(exe|cmd|bat|com|ps1)$/, '')

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'csh', 'tcsh', 'cmd', 'powershell', 'pwsh', 'wsl', 'busybox', 'eval', 'source', '.', 'ssh', 'iex', 'invoke-expression'])
/** Never allowed by a rule, whatever follows. */
const NEVER = new Set([
  ...SHELLS,
  'sudo', 'doas', 'su', 'runas', 'pkexec', 'gsudo',
  'rm', 'rmdir', 'rd', 'del', 'erase', 'unlink', 'shred', 'remove-item', 'ri', 'format', 'mkfs', 'fdisk', 'diskpart', 'dd', 'truncate',
  'chmod', 'chown', 'icacls', 'takeown', 'reg', 'regedit', 'schtasks', 'crontab', 'shutdown', 'reboot',
  'awk', 'gawk', 'mawk', 'nawk', 'osascript', 'mshta', 'rundll32', 'regsvr32', 'wscript', 'cscript', 'wmic', 'certutil', 'alias', 'trap', 'function', 'for', 'while', 'if', 'case',
])
/** Programs that run the command they are given. */
const WRAPPERS = new Set(['env', 'xargs', 'nohup', 'timeout', 'time', 'nice', 'ionice', 'stdbuf', 'setsid', 'watch', 'exec', 'command', 'builtin', 'call', 'start', 'start-process', 'parallel', 'forfiles', 'script', 'strace', 'unbuffer', 'sudo', 'doas', 'su', 'runas', 'pkexec', 'gsudo', 'toybox', 'chroot', 'flock', 'entr', 'nodemon', 'concurrently', 'cross-env', 'dotenv', 'npx', 'bunx', 'pnpx', 'uvx', 'pipx', 'shx', 'execa', 'zx', 'dotenv-cli', 'start-server-and-test', 'npm-run-all', 'run-s', 'run-p', 'corepack'])
/** Those whose next word is plainly the program they run. */
const CLEAR_RUNNERS = new Set(['env', 'nohup', 'time', 'nice', 'timeout', 'npx', 'bunx', 'pnpx', 'uvx'])
const RUNNERS: Record<string, string[]> = { uv: ['run'], poetry: ['run'], pipenv: ['run'], pdm: ['run'], hatch: ['run'], rye: ['run'], bundle: ['exec'], npm: ['exec', 'x'], pnpm: ['exec', 'dlx', 'x'], yarn: ['exec', 'dlx'], bun: ['x'] }
/** Words after which some program starts another, for block and ask rules. */
const STARTS_ANOTHER = new Set(['run', 'exec', 'x', 'dlx', 'tool', 'foreach'])
const INTERPRETER = /^(python[\d.]*|py|pypy[\d.]*|node|nodejs|bun|deno|ruby|perl|php|lua|tsx|ts-node|npx|npm|pnpm|yarn|rscript|julia)$/
const ASSIGNMENT = /^[A-Za-z_]\w*\+?=/

/** An interpreter given its program on the line, or waiting for it on stdin. */
function inlineCode([first, ...args]: string[]): boolean {
  const program = programOf(first)
  if (!INTERPRETER.test(program)) return false
  if (!args.length) return !/^(npm|pnpm|yarn|npx)$/.test(program)
  if (args.some((arg) => /^--(eval|print|call|exec|script-shell|import|require|loader|preload)(=|$)/i.test(arg) || /^data:|=data:/i.test(arg) || arg === '-')) return true
  if (/^(bun|deno)$/.test(program) && /^(exec|eval|repl)$/.test(args[0])) return true
  if ((program === 'npx' || /^(exec|x)$/.test(args[0])) && args.includes('-c')) return true
  if (/^py/.test(program) && args[0] === '-m' && args[1] === 'timeit') return true
  // Only options before the script belong to the interpreter.
  const end = args.findIndex((arg) => !arg.startsWith('-'))
  const letters = /^py/.test(program) ? /^-[a-zA-Z]*c/ : /^(npx|npm|pnpm|yarn)$/.test(program) ? /^-c/ : /^-[a-zA-Z]*[eEprR]/
  return (end < 0 ? args : args.slice(0, end)).some((arg) => letters.test(arg)) || (end < 0 && !args.every((arg) => /^(-v|-V|-h|--version|--help)$/.test(arg)))
}

/** A word as sh and as cmd.exe would name the program in it. */
const programsOf = (word: string) => [programOf(word), programOf(word.replace(/\\/g, ''))]

/**
 * The program that really runs, behind runners such as `uv run` or `npx`.
 * Null when that is not plain to see.
 */
function innerCommand(words: string[]): string[] | null {
  let rest = words
  for (;;) {
    const at = rest.findIndex((word) => !ASSIGNMENT.test(word))
    if (at < 0) return null
    rest = rest.slice(at)
    const program = programOf(rest[0])
    let next: string[]
    if (CLEAR_RUNNERS.has(program)) next = rest.slice(program === 'timeout' && /^\d+[smhd]?$/.test(rest[1] ?? '') ? 2 : 1)
    else if (WRAPPERS.has(program)) return null
    else if (Object.hasOwn(RUNNERS, program) && RUNNERS[program].includes(rest[1])) next = rest.slice(2)
    else if (/^(npm|pnpm|yarn|bun)$/.test(program)) {
      // These also start a program where a script's name belongs.
      next = rest.slice(rest[1] === 'run' ? 2 : 1)
      const inner = programOf(next[0] ?? '')
      if (FREE_TASK.test(next[0] ?? '') || (!NEVER.has(inner) && !WRAPPERS.has(inner) && !INTERPRETER.test(inner))) return rest
    } else return rest
    while (/^(-y|--yes|--no-install|--frozen|--locked|--)$/.test(next[0] ?? '')) next = next.slice(1)
    if (!next.length || next[0].startsWith('-')) return null
    rest = next
  }
}

/** Named anywhere in a command, these are most likely what it runs. */
const HARD = new Set([...NEVER].filter((name) => !/^(\.|source|format|for|while|if|case|function|alias|trap|reg|truncate|eval)$/.test(name)))
/** Options whose value is a program or code, for whichever program. */
const CODE_OPTION = /^--?(exec|execdir|ok|okdir|delete|toolexec|vettool|node-options|extcmd|script-shell|fsmonitor)(=|$)|data:/i

/** Whether a command may only be allowed word for word, and is never offered. */
function risky(words: string[]): boolean {
  const inner = innerCommand(words)
  if (!inner) return true
  const [program, ...args] = [programOf(inner[0]), ...inner.slice(1)]
  if (programsOf(inner[0]).some((name) => NEVER.has(name)) || inlineCode(inner)) return true
  // `rg bash src` only looks for the word.
  const reads = program === 'echo' || (program !== 'git' && program !== 'find' && !INTERPRETER.test(program) && Object.hasOwn(COMMANDS, program))
  if (words.some((word) => (!reads && programsOf(word).some((name) => HARD.has(name))) || CODE_OPTION.test(word.replace(/\\/g, '')))) return true
  if (program === 'git') return args.includes('foreach') || (args.includes('bisect') && args.includes('run')) || (args.some((arg) => arg === 'rebase' || arg === 'difftool') && args.some((arg) => /^-\w*x/.test(arg)))
  return /^(docker|podman|kubectl|nerdctl|conda|mamba|mise|direnv|nix|nix-shell|flatpak|snap|vagrant)$/.test(program) && args.some((arg) => STARTS_ANOTHER.has(arg) || arg === 'ssh')
}

const list = (options: string) => new Set(options.split(' '))
/** Options known to change only what is printed or which tests or files are looked at. */
const HARMLESS: Record<string, Set<string>> = {
  'git add': list('-A --all -u --update -v --verbose -n --dry-run -N --intent-to-add'),
  'git commit': list('-m --message -a --all -am -s --signoff -v --verbose -q --quiet --allow-empty --dry-run'),
  'git push': list('-u --set-upstream -v --verbose -q --quiet -n --dry-run'),
  'git pull': list('--ff-only -v --verbose -q --quiet'),
  'git fetch': list('--all --tags -v --verbose -q --quiet --dry-run'),
  'git switch': list('-c --create -q --quiet'),
  // Of the git commands that only read; planMode.ts knows which those are.
  'git read': list('-s --short -b --branch --porcelain --oneline --stat --shortstat --numstat --name-only --name-status --cached --staged --graph --decorate --all -n --max-count -p --patch -w -U0 --since --until --author --grep --format --pretty -S -G --color --no-color --word-diff --follow --abbrev-commit --abbrev-ref --reverse --merges --no-merges --first-parent --diff-filter -L -i -l -v -a -r --list --verbose --show-current --show-toplevel --tags --always'),
  sort: list('-n -r -u -k -t -f -h -nr -rn --numeric-sort --reverse --unique'),
  tree: list('-L -a -d -I'),
  rg: list('-n -i -l -g -t -w -c -A -B -C -F -e --files --glob --type --line-number --ignore-case'),
  'bun test': list('-t --test-name-pattern --bail --timeout --only --todo --coverage'),
  pytest: list('-q -v -vv -x -s -l -k -m --lf --ff --tb --maxfail --no-header --verbose --quiet --collect-only'),
  tsc: list('--noEmit --pretty --version'),
  eslint: list('--quiet --max-warnings'),
  prettier: list('-c --check -l --list-different'),
  jest: list('--verbose --silent --bail --coverage -t --testNamePattern'),
  vitest: list('--run --bail --coverage -t --testNamePattern'),
  'ruff check': list('--diff --statistics -q --quiet'),
  'cargo test': list('--release --all --workspace --all-targets --all-features --lib -p --package -q --quiet -v --verbose --locked --no-run'),
  'go test': list('-v -race -short -count -run -cover -failfast'),
  'go build': list('-v -race'),
}
for (const name of ['check', 'build', 'clippy']) HARMLESS[`cargo ${name}`] = HARMLESS['cargo test']
HARMLESS['go vet'] = HARMLESS['go build']
/** The git commands that change something and may still take any plain words. */
const GIT_FREE = /^(add|commit|push|pull|fetch|switch)$/

/** Programs whose plain words can be code, a command or a file to write. */
const CODE_ARGUMENTS = list('sed gsed tee tar bsdtar date xxd uniq vi vim nvim view ex ed emacs nano less more man sqlite3 psql mysql mariadb mongosh redis-cli duckdb cp mv ln install rsync scp sftp split csplit patch openssl gdb lldb expect m4 bc dc screen tmux at batch systemctl launchctl zip unzip 7z copy move xcopy robocopy ren rename mklink copy-item move-item set-content add-content out-file new-item git-bash wget')
/** Everything else such a program does is allowed word for word: it may fetch or run any package. */
const FREE_TASK = /^(test|t|start|build|lint|format|fmt|check|typecheck|dev|bench|clippy|vet|doc|compile|verify|analyze|validate)$/
const takesTask = (program: string, [task, name, more]: string[]) =>
  program === 'gh' ? /^(view|list|status|diff|checks)$/.test(name ?? '') && more === undefined : FREE_TASK.test(task) || (task === 'run' && name !== undefined && !name.startsWith('-'))
/** Their task names are the project's own. */
const OWN_TASKS = /^(make|gmake|nmake|just|rake|gradle|gradlew)$/

/** A name, a number or a file in the folder: nothing a program reads as an order. */
const plainArgument = (word: string) => !/^[-+/@]/.test(word) && !/^[\w.-]+[:+?]*=/.test(word) && !word.includes('://') && !LEAVES_FOLDER.test(word)

const harmlessOnly = (words: string[], harmless?: Set<string>) => words.every((word) => plainArgument(word) || word === '--' || /^-\d+$/.test(word) || harmless?.has(word.split('=')[0]))

/** Whether what follows a rule's words is covered by its `*`. Unknown options are not. */
function argumentsFine({ text, words }: Part, given: string[]): boolean {
  let inner = innerCommand(words)
  if (!inner) return false
  if (/^py/.test(programOf(inner[0])) && inner[1] === '-m' && inner[2]) inner = inner.slice(2)
  const [program, ...args] = [programOf(inner[0]), ...inner.slice(1)]
  const bare = text.replace(/["']/g, '')
  // As another shell would split it, so quotes and backslashes hide nothing.
  const all = [...args, ...bare.split(/\s+/).slice(1), ...bare.replace(/\\/g, '').split(/\s+/).slice(1)]
  const free = words.slice(given.length)
  if (/'|""/.test(text)) free.push(...bare.split(/\s+/).filter((word) => word && !given.includes(word)))
  const checked = [...free, ...free.map((word) => word.replace(/\\/g, ''))]
  if (checked.some((word) => LEAVES_FOLDER.test(word))) return false
  if (program === 'echo') return true
  if (program === 'git') {
    if (COMMANDS.git(args, all)) return harmlessOnly(checked, HARMLESS['git read'])
    if (!GIT_FREE.test(args[0])) return false
    // "a:b" writes or deletes the other side's branch, "+a" overwrites it.
    if (/^(push|pull|fetch)$/.test(args[0]) && checked.some((word) => word.includes(':'))) return false
  } else if (!INTERPRETER.test(program) && Object.hasOwn(COMMANDS, program)) {
    // The rest only read whatever their options are; find checks its own.
    return COMMANDS[program](args, all) && (Object.hasOwn(HARMLESS, program) ? harmlessOnly(checked, HARMLESS[program]) : !checked.some((word) => /^-[^-\w]/.test(word)))
  }
  const key = Object.hasOwn(HARMLESS, program) ? program : `${program} ${args[0]}`
  // `make "CC = x"` sets a variable a recipe runs; mvn reads a:b:c as a plugin to fetch.
  if (checked.some((word) => (word.includes('=') && !word.startsWith('-') && program !== 'git') || (/^mvnw?$/.test(program) && word.includes(':')))) return false
  return harmlessOnly(checked, Object.hasOwn(HARMLESS, key) ? HARMLESS[key] : undefined)
}

/** Why a beginning cannot be allowed with any arguments, or null. */
function wildcardProblem(words: string[]): string | null {
  const inner = innerCommand(words)
  const last = words[words.length - 1]
  if (!inner || risky(inner.length === 1 && INTERPRETER.test(programOf(inner[0])) ? [...words, 'x'] : words)) return `${words[0]} can do too much here to be allowed with any arguments. Allow one exact command instead.`
  const program = programOf(inner[0])
  if ((inner.length === 1 && (INTERPRETER.test(program) || program === 'git' || (SUBCOMMANDS.has(program) && !OWN_TASKS.test(program)) || /^(docker|podman|kubectl)$/.test(program))) || (inner.length === 2 && STARTS_ANOTHER.has(last))) return `Add what ${words.join(' ')} does, for example ${program === 'git' ? 'git status *' : 'bun test *'}.`
  if (CODE_ARGUMENTS.has(program)) return `What follows ${program} can be code or a file it writes. Allow one exact command instead.`
  if (SUBCOMMANDS.has(program) && program !== 'git' && !OWN_TASKS.test(program) && !takesTask(program, inner.slice(1))) return `${words.join(' ')} is allowed only word for word. A * can follow a task such as ${program} test.`
  if (last === '-m' && /^py/.test(program)) return 'Add the module, for example python -m pytest *.'
  if (program === 'git' && !GIT_FREE.test(inner[1]) && !COMMANDS.git(inner.slice(1), inner.slice(1)) && !/^(branch|tag|stash|remote|reflog)$/.test(inner[1])) return `git ${inner[1]} is allowed only word for word, without *.`
  return null
}

/** The app's own folder holds its key. */
const OWN_FILES = /\.sircode|local-key/i
const namesOwnFiles = (line: string) => OWN_FILES.test(line) || OWN_FILES.test(line.replace(/["'\\^]/g, ''))

const covers = (pattern: string, part: Part): boolean => {
  if (!pattern.endsWith(' *')) return pattern === part.text
  const start = splitLine(pattern.slice(0, -2))
  if (start?.length !== 1) return false
  const { words } = start[0]
  return words.every((word, index) => part.words[index] === word) && !risky(part.words) && !wildcardProblem(words) && argumentsFine(part, words)
}

/** Another folder, or on Windows another disk, for all that follows. */
const moves = ({ words }: Part) => [words[0], words[0].replace(/\\/g, '')].some((word) => /^(cd|chdir|pushd|popd|sl|set-location|push-location|pop-location)\b/i.test(word) || /^[A-Za-z]:$/.test(word))

/** Where a leading `cd` goes, or null when only a shell could tell. */
const movesTo = ({ words }: Part): string | null => {
  const [first, to] = words
  if (first !== 'cd' || words.length !== 2 || !to || /^[-~]/.test(to) || /[*?[\]]/.test(to) || /(^|[\\/])\.\.($|[\\/])/.test(to)) return null
  // sh drops a backslash, so it only counts in a path that is plainly Windows'.
  return to.includes('\\') && !/^[A-Za-z]:\\/.test(to) ? null : to
}

/**
 * The folder a line works in, as written: `cwd`, or what a leading `cd` makes
 * of it; '' for the chat's own. Null when the line does not say. It may be a
 * link, so somebody has to look where it really leads.
 */
export function commandStart(line: string, cwd: string): string | null {
  const parts = splitLine(line) ?? []
  const at = parts.findIndex(moves)
  if (at < 0) return cwd
  const to = at === 0 && !parts.slice(1).some(moves) ? movesTo(parts[0]) : null
  return to === null || !cwd || /^([\\/]|[A-Za-z]:)/.test(to) ? to : `${cwd}/${to}`
}

/** What a rule has to cover: all but a leading `cd` known to stay `inside` the chat's folder. No rule covers another `cd`. */
const toCover = (parts: Part[], inside: boolean): Part[] | null => {
  const rest = inside && movesTo(parts[0]) !== null ? parts.slice(1) : parts
  return rest.length && !rest.some(moves) ? rest : null
}

/** Whether these allow rules cover the whole line. `inside`: commandStart was looked up and is in the chat's folder. */
export function commandAllowed(line: string, patterns: string[], inside = false): boolean {
  const parts = splitLine(line)
  if (!parts || namesOwnFiles(line)) return false
  // Next to another command, a shell or interpreter could be fed by it.
  if (parts.some((part) => risky(part.words))) return parts.length === 1 && patterns.includes(parts[0].text)
  const rest = toCover(parts, inside)
  return rest !== null && rest.every((part) => patterns.some((pattern) => covers(pattern, part)))
}

// --- Deny and ask ---------------------------------------------------------

/** Splits at anything that can start a command. With `open`, quotes count too. */
function segments(line: string, open: boolean): string[][] {
  const found: string[][] = [[]]
  let word: string | null = null
  let quote = ''
  const endWord = () => {
    if (word) found[found.length - 1].push(word)
    word = null
  }
  for (const char of line.replace(/\^|\\\r?\n/g, '')) {
    if (!open && quote) {
      if (char === quote) quote = ''
      else word = (word ?? '') + char
    } else if (!open && (char === '"' || char === "'")) quote = char
    else if (/[;&|<>(){}\n\r`$"']/.test(char)) {
      endWord()
      found.push([])
    } else if (/\s/.test(char)) endWord()
    else word = (word ?? '') + char
  }
  endWord()
  return found.filter((words) => words.length)
}

const same = (word: string, wanted: string, first: boolean) => {
  const forms = word.includes('\\') ? [word, word.replace(/\\/g, '')] : [word]
  return forms.some((form) => (first ? programOf(form) === programOf(wanted) : form.toLowerCase() === wanted.toLowerCase()))
}

function matchesFrom(words: string[], at: number, wanted: string[]): boolean {
  if (!same(words[at], wanted[0], true)) return false
  let next = 1
  // A bounded look past options keeps a long line cheap to check.
  const end = Math.min(words.length, at + 12)
  let afterOption = false
  for (let index = at + 1; index < end && next < wanted.length; index++) {
    const option = /^[-/]/.test(words[index])
    if (same(words[index], wanted[next], false)) next++
    else if (!option && !afterOption) return false
    afterOption = option && !words[index].includes('=')
  }
  return next === wanted.length
}

const KEYWORDS = new Set(['then', 'do', 'else', '!', '{', '@'])
/** The words of a rule about commands, without the "any arguments" mark. */
const ruleWordsOf = (pattern: string) => pattern.replace(/\s*\*$/, '').replace(/["']/g, '').split(/\s+/).filter(Boolean)

/** Whether a deny or ask rule catches a line, with any arguments. '' catches all. */
export function commandCaught(line: string, pattern: string): boolean {
  const wanted = ruleWordsOf(pattern)
  if (!wanted.length) return true
  const plain = segments(line, false)
  const hidden = splitLine(line) === null || plain.some((words) => words.some((word) => SHELLS.has(programOf(word))))
  return [...plain, ...(hidden ? segments(line, true) : [])].some((words) => {
    let start = true
    let any = false
    return words.some((word, index) => {
      if (index && /^-(exec|execdir|ok|okdir)$/.test(words[index - 1])) start = true
      const hit = (start || any) && matchesFrom(words, index, wanted)
      const program = programOf(word)
      if (start && (WRAPPERS.has(program) || SHELLS.has(program) || words.slice(index + 1, index + 4).some((next) => STARTS_ANOTHER.has(next)))) any = true
      start = start && (ASSIGNMENT.test(word) || KEYWORDS.has(program) || KEYWORDS.has(word))
      return hit
    })
  })
}

/** Whether the line decides itself what it runs, so no deny rule can tell. */
export const commandUnclear = (line: string): boolean => /(?:^|[;&|(\n{])[^\S\n]*["']?(?:[$`!]|%\w+%)/.test(line)

// --- What the card offers -------------------------------------------------

const SUBCOMMANDS = new Set(['git', 'npm', 'pnpm', 'yarn', 'bun', 'deno', 'cargo', 'go', 'gh', 'dotnet', 'make', 'just', 'uv', 'uvx', 'poetry', 'pipenv', 'pdm', 'hatch', 'rye', 'pip', 'pip3', 'gem', 'gradle', 'gradlew', 'mvn', 'mvnw', 'ruff', 'biome', 'playwright', 'composer', 'bundle', 'rake', 'mix', 'flutter', 'dart', 'swift', 'npx', 'bunx', 'terraform', 'turbo', 'nx'])
const DEEPER = new Set(['run', 'x', 'dlx', 'tool'])
const TOOLS = new Set(['tsc', 'eslint', 'prettier', 'jest', 'vitest', 'pytest', 'black', 'mypy', 'oxlint', 'stylelint', 'rustfmt', 'gofmt', 'phpunit', 'rspec', 'rubocop', 'echo'])

/** The beginning of a command worth allowing with any arguments, or null. */
function beginning(words: string[]): string[] | null {
  const program = words[0]
  const inner = innerCommand(words)
  if (inner && inner.length < words.length) {
    const start = beginning(inner)
    return start && [...words.slice(0, words.length - inner.length), ...start]
  }
  const plain = (word: string | undefined) => word !== undefined && /^[A-Za-z@][\w:.@/-]*$/.test(word)
  if (TOOLS.has(program)) return [program]
  if (!INTERPRETER.test(program) && program !== 'git' && Object.hasOwn(COMMANDS, program)) return [program]
  if (/^(python[\d.]*|py|node|tsx|ts-node|ruby|perl|php)$/.test(program)) {
    if (words[1] === '-m' && /^py/.test(program)) return TOOLS.has(words[2]) || words[2] === 'unittest' ? words.slice(0, 3) : null
    return plain(words[1]) && /\.\w+$/.test(words[1]) ? words.slice(0, 2) : null
  }
  if (!SUBCOMMANDS.has(program) || !plain(words[1])) return null
  if (DEEPER.has(words[1]) || program === 'gh') return plain(words[2]) ? words.slice(0, 3) : null
  return words.slice(0, 2)
}

const nameAll = (texts: string[]) => texts.join(' and ')

const MAX_OFFERED = 4

/** The rules an approval card can offer for a command, or for all of a list; none when it should be asked every time. */
export function commandOffers(given: string | string[], inside = false): { label: string; matches: string[] }[] {
  const lines = [given].flat()
  const parts: Part[] = []
  for (const line of lines) {
    const split = splitLine(line)
    const own = split && toCover(split, inside)
    if (!own || own.length > MAX_OFFERED) return []
    parts.push(...own)
  }
  if (parts.some((part) => risky(part.words))) return []
  // The narrowest first: it is the one already chosen.
  const exact = [...new Set(parts.map((part) => part.text))]
  const offers = [{ label: `Only ${nameAll(exact)}`, matches: exact }]
  const starts = parts.map((part) => beginning(part.words))
  if (starts.every((start) => start !== null)) {
    const names = [...new Set(starts.map((start) => start!.join(' ')))]
    offers.push({ label: `${nameAll(names)}, also with other names or files`, matches: names.map((name) => `${name} *`) })
  }
  return offers.filter(({ matches }) => matches.length <= MAX_OFFERED && lines.every((line) => commandAllowed(line, matches, inside)))
}

/** Why a command rule cannot be kept, or null. */
export function commandRuleProblem(pattern: string, allow: boolean): string | null {
  if (!pattern) return allow ? 'Type the command to allow. Allowing every command is what Auto mode is for.' : null
  if (!allow) return ruleWordsOf(pattern).length ? null : 'Type the beginning of a command, for example git push.'
  const any = pattern.endsWith(' *')
  const parts = splitLine(any ? pattern.slice(0, -2) : pattern)
  if (!parts || parts.length !== 1) return 'An allowed command is one plain command, without ; & | > $ or `.'
  const { words } = parts[0]
  if (namesOwnFiles(pattern)) return 'Sir Code’s own folder stays private.'
  if (words.some((word) => ASSIGNMENT.test(word)) && any) return 'A rule that takes any arguments starts with the program’s name.'
  if (moves(parts[0])) return 'Sir Code looks itself where cd leads. Allow the command that follows it.'
  if (any) return wildcardProblem(words)
  return null
}
