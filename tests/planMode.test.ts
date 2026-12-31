import { expect, test } from 'bun:test'

import { messageForModel } from '../src/worker/context'
import { META_TOOLS } from '../src/worker/catalogPrompt'
import { PLAN_PROMPT, PLAN_TOOLS, parsePlan, parsePlanDecision, planAllows, planDecisionForModel, planRefusal, planTools, withoutPlanTool } from '../src/worker/planMode'
import { ALL_TOOLS, type ToolDef } from '../src/worker/tools'

const names = [...ALL_TOOLS, ...META_TOOLS].map((tool) => tool.function.name)

/**
 * Tools plan mode refuses whatever the input. A new tool belongs either here
 * or in PLAN_TOOLS; the test below fails until someone decides which.
 */
const REFUSED = [
  // Files
  'write_file', 'edit_file', 'edit_lines', 'edit_many', 'create_dir', 'move_file', 'delete_file', 'download_file',
  // Sidebar browser: acting on the page
  'web_click', 'web_type', 'web_press', 'web_hover', 'web_select', 'web_eval',
  // Artifacts
  'artifact_create', 'artifact_update', 'artifact_delete',
  // Shells that take any input
  'terminal_start', 'terminal_shell', 'terminal_write', 'terminal_close',
  'clipboard_write',
  // Made files, or a model download
  'generate_image', 'speak', 'image_bbox',
  // Secrets
  'request_secret', 'write_env_file',
  // Own tools
  'create_own_tool', 'update_own_tool', 'test_own_tool', 'delete_own_tool',
  // Memory writes
  'save_fact', 'delete_fact', 'save_note', 'append_note', 'delete_note',
  // An older helper may still be in auto mode, so it is not given work
  'send_subagent_message', 'resume_subagent', 'delete_subagent',
  // Chats and the queue
  'create_chats', 'open_chat', 'start_chat', 'update_chat', 'duplicate_chat', 'delete_chat',
  'add_prompt_to_queue', 'update_queued_prompt', 'remove_queued_prompt',
  'schedule_task', 'update_schedule', 'delete_schedule',
  // The desktop and the person's Chrome: acting
  'computer_use_keyboard', 'computer_use_mouse', 'computer_use_script', 'computer_use_explore', 'computer_use_macros',
  'computer_use_write', 'computer_use_user_click', 'computer_use_mode',
  'browser_click', 'browser_type', 'browser_press', 'browser_eval',
]

test('every tool is deliberately allowed or refused', () => {
  const undecided = names.filter((name) => !PLAN_TOOLS.has(name) && !REFUSED.includes(name))
  expect(undecided).toEqual([])
  expect(REFUSED.filter((name) => PLAN_TOOLS.has(name))).toEqual([])
  expect(REFUSED.filter((name) => !names.includes(name))).toEqual([])
  for (const name of REFUSED) expect({ name, ok: planAllows(name, {}) }).toEqual({ name, ok: false })
})

test('unknown names are refused, including inherited ones', () => {
  for (const name of ['no_such_tool', '', 'constructor', '__proto__', 'toString']) expect(planAllows(name, {})).toBe(false)
})

test('reading, searching and planning are allowed', () => {
  for (const name of [
    'read_file', 'read_many', 'list_files', 'find_files', 'grep', 'web_search', 'fetch_url', 'list_notes', 'read_note', 'read_history',
    'search_chats', 'read_chat', 'todo_write', 'ask_questions', 'open_tools', 'search_tools', 'present_plan', 'task_output', 'list_tasks',
    'task_stop', 'wait_subagent', 'list_subagents', 'spawn_subagent', 'list_agents', 'send_message',
  ]) expect({ name, ok: planAllows(name, {}) }).toEqual({ name, ok: true })
})

const command = (line: string) => planAllows('run_command', { command: line })

test('run_command allows a short list of reading commands', () => {
  for (const line of [
    'ls', 'ls -la src', 'cat package.json', 'head -n 20 README.md', 'tail -5 a.log', 'wc -l src/index.ts', 'pwd', 'tree -L 2',
    'git status', 'git status --short', 'git --no-pager log --oneline -5', 'git diff HEAD~1 -- src/a.ts', 'git show HEAD', 'git diff main..HEAD',
    'git branch', 'git branch -a', 'git branch --show-current', 'git branch --contains abc', 'git tag', 'git tag -l "v1.*"', 'git remote -v',
    'git stash list', 'git blame src/a.ts', 'git ls-files', 'git reflog', 'git grep -n foo',
    'rg "approval mode" src', 'rg -n --type ts foo', 'grep -rn foo src', 'find src -name "*.ts" -type f', 'find . -maxdepth 2 -not -name "*.md"',
    'sort -u names.txt', 'sort -k2 names.txt', 'node --version', 'bun -v', 'dir src', 'type src\\index.ts', 'du -sh src', 'which node',
  ]) expect({ line, ok: command(line) }).toEqual({ line, ok: true })
})

test('run_command refuses anything that writes, runs or is unclear', () => {
  for (const line of [
    '', '   ', 'npm install', 'npm test', 'bun run build', 'rm -rf src', 'touch a', 'mkdir a', 'echo hi', 'sed -i s/a/b/ x', 'sed w x', 'awk 1 x', 'tee x', 'xargs rm', 'env rm x',
    'sudo ls', './ls', '/bin/ls', 'LS_COLORS=x ls', 'node -e 1', 'node --version x.js', 'python -c 1', 'less a', 'vi a',
    // Shell syntax, quoted or not: cmd.exe does not honour single quotes
    'ls; rm a', 'ls && rm a', 'ls & rm a', 'ls | tee a', 'ls > a', 'cat < a', 'cat $(rm a)', 'cat `rm a`', 'cat $HOME/x', 'ls\nrm a', 'ls\r\nrm a', 'cat <(rm a)', "rg 'a & del b'", 'rg "$(rm a)"', 'type %COMSPEC%', 'ls {a,b}', 'cat ^a', 'ls !x',
    'ls "unclosed', "ls 'unclosed", 'ls\u0000', 'ls\u2028rm',
    // Flags that write or execute
    'find . -delete', 'find . -exec rm a', 'find . -execdir x', 'find . -ok rm', 'find . -fprint a', 'find . -fls a', 'find . -fprintf a b', 'find . "-delete"', 'find . -del\\ete',
    'sort -o a b', 'sort -oa b', 'sort -uo a b', 'sort --output=a b', 'sort --outp a b', 'sort --compress-program=x a', 'sort -S1 --comp=x a', 'sort "-o" a b', 'sort -T x a',
    'tree -o a', 'tree -ao a', 'rg --pre ./x foo', 'rg --pre=./x foo', 'rg -z foo', 'rg --hostname-bin=x foo', "rg 'x --pre=y z'", 'rg --search-zip a',
    'uniq a b', 'date -s x', 'hostname evil', 'file -C',
    'git', 'git commit -m x', 'git add .', 'git checkout .', 'git fetch', 'git push', 'git -c core.pager=x log', 'git -C .. log', 'git --exec-path=x status', 'git config --list',
    'git diff --output=a', 'git diff --output a', 'git diff --outp=a', 'git log --output=a', 'git show --out"put"=a', 'git diff --ext-diff', 'git log --textconv', 'git format-patch -1',
    'git grep -Orm foo', 'git grep -O foo', 'git grep -nOrm foo', 'git grep --open-files-in-pager=rm foo', 'git grep --open=rm foo',
    'git branch new', 'git branch -D x', 'git branch -d x', 'git branch -m x', 'git branch -a new', 'git branch -l new', 'git branch -u o/m', 'git branch --unset-upstream', 'git branch --edit-description',
    'git tag v1', 'git tag -d v1', 'git tag -a v1', 'git tag -f v1 --list', 'git stash', 'git stash pop', 'git stash drop', 'git stash push', 'git stash -- a',
    'git remote add x y', 'git remote remove x', 'git remote prune origin', 'git remote set-url a b', 'git remote update', 'git reflog expire --all', 'git reflog delete x', 'git reflog drop',
    // Paths outside the folder: read_file asks the person about those
    'cat /etc/passwd', 'cat ~/.ssh/id_rsa', 'cat ../secret', 'cat src/../../x', 'cat C:\\x', 'cat C:/x', 'cat \\\\host\\x', 'grep -f/etc/passwd a', 'grep --file=/etc/passwd a', 'cat ..\\x', 'grep --file=../x a', 'ls "/etc"',
    // A glob that starts a word can turn into a flag
    'sort *', 'git diff *', 'rg foo ?-pre', 'sort [-]o',
  ]) expect({ line, ok: command(line) }).toEqual({ line, ok: false })
  expect(planAllows('run_command', {})).toBe(false)
  expect(planAllows('run_command', { command: ['ls'] })).toBe(false)
  expect(planAllows('run_command', 'not json')).toBe(false)
  expect(planAllows('run_command', '{"command":"git status"}')).toBe(true)
})

test('plan mode checks every command of a list', () => {
  const list = (commands: unknown, more: object = {}) => planAllows('run_command', { commands, ...more })
  expect(list(['git status', 'ls src'], { mode: 'parallel' })).toBe(true)
  for (const commands of [['rm x', 'ls'], ['ls', 'rm x'], ['ls', 'git push'], ['ls', 'cat a > b'], ['ls', 'cat ../x'], [], 'ls', ['ls', 5], ['ls', ['ls']]]) expect({ commands, allowed: list(commands) }).toEqual({ commands, allowed: false })
  expect(list(['ls'], { command: 'rm x' })).toBe(false)
  expect(list(['ls'], { secrets: ['A_KEY'] })).toBe(false)
})

test('the git tool reads only, whatever its arguments', () => {
  const git = (subcommand: string, ...args: unknown[]) => planAllows('git', { subcommand, args })
  expect(git('status')).toBe(true)
  expect(git('log', '--grep=a | b', '-5')).toBe(true)
  expect(git('show', 'HEAD@{1}')).toBe(true)
  expect(git('branch', '-D', 'x')).toBe(false)
  expect(git('branch', 'new')).toBe(false)
  expect(git('stash')).toBe(false)
  expect(git('stash', 'list')).toBe(true)
  expect(git('stash', 'show', '-p')).toBe(true)
  expect(git('diff', '--output=x')).toBe(false)
  expect(git('grep', '-O', 'x')).toBe(false)
  expect(git('status', 5)).toBe(false)
  expect(git('commit')).toBe(false)
  expect(planAllows('git', { subcommand: 'status', args: '--x' })).toBe(false)
  expect(planAllows('git', { subcommand: ' status ' })).toBe(true)
  expect(planAllows('git', {})).toBe(false)
})

test('http_request only reads', () => {
  const http = (input: unknown) => planAllows('http_request', input)
  expect(http({ url: 'https://x' })).toBe(true)
  expect(http({ url: 'https://x', method: 'get' })).toBe(true)
  expect(http({ url: 'https://x', method: 'HEAD' })).toBe(true)
  expect(http('{"url":"https://x","method":"GET"}')).toBe(true)
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', ' POST', 5]) expect(http({ url: 'https://x', method })).toBe(false)
  expect(http({ url: 'https://x', headers: { 'X-HTTP-Method-Override': 'DELETE' } })).toBe(false)
  expect(http('{broken')).toBe(false)
})

test('browsers may open and read pages, not run script or act', () => {
  for (const name of ['web_open', 'web_navigate', 'browser_navigate']) {
    for (const url of ['https://example.com', 'example.com/a?b=c', 'localhost:3000', 'http://127.0.0.1:5173/x', 'about:blank']) expect({ name, url, ok: planAllows(name, { url }) }).toEqual({ name, url, ok: true })
    for (const url of ['javascript:alert(1)', ' JavaScript:alert(1)', 'java\nscript:alert(1)', 'data:text/html,x', 'vbscript:x', '', 'ms-settings:x', 'chrome://settings', undefined])
      expect({ name, url, ok: planAllows(name, { url }) }).toEqual({ name, url, ok: false })
  }
  for (const name of ['web_text', 'web_snapshot', 'web_scroll', 'web_back', 'web_console', 'browser_text', 'browser_snapshot']) expect(planAllows(name, {})).toBe(true)
  expect(planAllows('browser_tabs', { action: 'list' })).toBe(true)
  expect(planAllows('browser_tabs', {})).toBe(true)
  expect(planAllows('browser_tabs', { action: 'open', url: 'example.com' })).toBe(true)
  expect(planAllows('browser_tabs', { action: 'open', url: 'javascript:1' })).toBe(false)
  expect(planAllows('browser_tabs', { action: 'close' })).toBe(false)
})

test('looking is allowed only where it cannot overwrite a chosen file', () => {
  expect(planAllows('web_screenshot', {})).toBe(true)
  expect(planAllows('web_screenshot', { path: 'src/index.ts' })).toBe(false)
  expect(planAllows('image_crop', { path: 'a.png' })).toBe(true)
  expect(planAllows('image_crop', { path: 'a.png', output: 'b.png' })).toBe(false)
  expect(planAllows('image_ocr', { path: 'a.png', output: 'b.png' })).toBe(false)
  expect(planAllows('computer_use_windows', { action: 'list' })).toBe(true)
  expect(planAllows('computer_use_windows', { action: 'launch', app: 'x' })).toBe(false)
  expect(planAllows('computer_use_windows', {})).toBe(false)
  expect(planAllows('computer_use_ocr', {})).toBe(true)
  expect(planAllows('computer_use_ocr', { click: 'OK' })).toBe(false)
  expect(planAllows('computer_use_ui', { action: 'tree' })).toBe(true)
  expect(planAllows('computer_use_ui', { action: 'act', ref: '@u1' })).toBe(false)
})

const has = (tools: ToolDef[], name: string) => tools.some((tool) => tool.function.name === name)

test('the tool list follows the mode', () => {
  const plan = planTools([...ALL_TOOLS, ...META_TOOLS])
  expect(has(plan, 'present_plan')).toBe(true)
  expect(has(plan, 'open_tools')).toBe(true)
  expect(has(plan, 'run_command')).toBe(true)
  for (const name of REFUSED) expect({ name, there: has(plan, name) }).toEqual({ name, there: false })
  const other = withoutPlanTool(ALL_TOOLS)
  expect(has(other, 'present_plan')).toBe(false)
  expect(other.length).toBe(ALL_TOOLS.length - 1)
})

test('refusal names the tool and the way forward', () => {
  expect(planRefusal('write_file')).toContain('write_file')
  expect(planRefusal('write_file')).toContain('present_plan')
  expect(planRefusal('run_command')).toContain('read-only')
  expect(PLAN_PROMPT).toContain('present_plan')
  expect(PLAN_PROMPT).toContain('ask_questions')
})

test('parsePlan needs a plan and finds a title', () => {
  expect(parsePlan({ title: ' Fix  login ', plan: ' # Steps\n1. a ' })).toEqual({ title: 'Fix login', plan: '# Steps\n1. a' })
  expect(parsePlan('{"title":"A","plan":"b"}')).toEqual({ title: 'A', plan: 'b' })
  expect(parsePlan({ plan: 'Intro\n\n## Fix the **login**\ntext' })).toEqual({ title: 'Fix the login', plan: 'Intro\n\n## Fix the **login**\ntext' })
  expect(parsePlan({ plan: 'just text' })?.title).toBe('Plan')
  expect(parsePlan({ title: 'x', plan: '  ' })).toBe(null)
  expect(parsePlan({ title: 'x', plan: 4 })).toBe(null)
  expect(parsePlan(null)).toBe(null)
  expect(parsePlan('{')).toBe(null)
})

test('decisions are read strictly and told to the model', () => {
  expect(parsePlanDecision({ decision: 'auto' })).toEqual({ decision: 'auto', feedback: '' })
  // Each button of the card gets the mode it names: `all` is Auto mode, `auto` is Guarded.
  expect(parsePlanDecision({ decision: 'all' })).toEqual({ decision: 'all', feedback: '' })
  expect(planDecisionForModel('all')).toContain('Auto mode')
  expect(planDecisionForModel('auto')).toContain('Guarded mode')
  expect(parsePlanDecision({ decision: 'keep', feedback: ' use hono ' })).toEqual({ decision: 'keep', feedback: 'use hono' })
  expect(parsePlanDecision({ decision: 'yes' })).toBe(null)
  expect(parsePlanDecision(null)).toBe(null)
  expect(planDecisionForModel('auto')).toContain('Guarded mode')
  expect(planDecisionForModel('auto', 'skip step 2')).toContain('skip step 2')
  expect(planDecisionForModel('ask')).toContain('asks')
  expect(planDecisionForModel('keep')).toContain('plan mode')
  expect(planDecisionForModel('keep')).not.toContain('approved the plan')
  expect(planDecisionForModel('keep', 'use hono')).toContain('use hono')
})

test('a later reply still reads the whole plan', () => {
  const plan = `# Fix login\n${'step\n'.repeat(1_500)}LAST STEP`
  const tool = { id: 'p1', name: 'present_plan', status: 'completed' as const, input: { title: 'Fix login', plan } }
  const message = { id: 'm', conversationId: 'c', role: 'assistant' as const, content: 'Ready.', model: null, interrupted: false, createdAt: 1, activity: [{ kind: 'tool' as const, tool, startedAt: 1, ms: 1 }] }
  expect(messageForModel(message)).toContain('LAST STEP')
  expect(messageForModel(message)).toContain('<presented_plan title="Fix login">')
  expect(messageForModel({ ...message, activity: [] })).toBe('Ready.')
})
