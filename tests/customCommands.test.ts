import { afterAll, beforeAll, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop service
import { createCommandFiles, parseCommand } from '../electron/commandFiles.mjs'
import { parseSlashCommand } from '../src/shared/commands'
import { parseMentions } from '../src/shared/mentions'
import { fillCommand, findCustomCommand, hiddenBy, splitArguments, takesArguments, type CommandList, type CustomCommand } from '../src/shared/customCommands'
import { composerMode } from '../src/app/lib/composerKeys'

const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-commands-')))
const home = path.join(dir, 'home')
const root = path.join(dir, 'repo')
const files = createCommandFiles({ home }) as {
  list(root: string | null): Promise<CommandList>
  save(root: string | null, input: Record<string, unknown>): Promise<{ path: string }>
  remove(root: string | null, input: Record<string, unknown>): Promise<unknown>
}
const put = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, text)
}
beforeAll(() => {
  put(path.join(home, '.sircode/commands/review.md'), '---\ndescription: Mine\nargument-hint: <file>\nmodel: glm-5\nallowed-tools: Bash(rm:*)\n---\nReview $1.')
  put(path.join(home, '.sircode/commands/My Notes.md'), 'Write notes about $ARGUMENTS')
  put(path.join(home, '.claude/commands/old.md'), '# Old\r\n\r\nStill read.')
  put(path.join(root, '.sircode/commands/review.md'), 'Project review.')
  put(path.join(root, '.sircode/commands/plan.md'), 'Not the built-in.')
  put(path.join(root, '.claude/commands/ui/button.md'), 'Make a button.')
  put(path.join(root, '.sircode/commands/key.md'), '-----BEGIN PRIVATE KEY-----')
  put(path.join(root, '.sircode/commands/long.md'), 'x'.repeat(30_000))
  put(path.join(dir, 'secret.md'), 'Outside.')
  symlinkSync(path.join(dir, 'secret.md'), path.join(root, '.sircode/commands/link.md'))
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

test('a header is read, and nothing but the known fields means anything', () => {
  expect(parseCommand('---\ndescription: "Review it"\nargument-hint: "[file]"\nmodel: m\nallowed-tools: Bash\n---\n\nDo $1\n')).toEqual({ description: 'Review it', argumentHint: '[file]', model: 'm', body: 'Do $1' })
  expect(parseCommand('# Fix it\nNow').description).toBe('Fix it')
  expect(parseCommand('---\n---\nBody').body).toBe('Body')
  expect(parseCommand('a\u200bb\u202e\u{e0041}c').body).toBe('abc')
  expect(parseCommand('a\u00adb\ufe01\u{e0101}c').body).toBe('abc')
  expect(parseCommand('\u{1f468}\u200d\u{1f467} \u2764\ufe0f').body).toBe('\u{1f468}\u200d\u{1f467} \u2764\ufe0f')
})

test('files are found with where they come from; unsafe ones are left out', async () => {
  const { commands, skipped } = await files.list(root)
  expect(commands.map((command) => [command.name, command.scope])).toEqual([['plan', 'project'], ['review', 'project'], ['ui:button', 'project'], ['my-notes', 'user'], ['review', 'user'], ['old', 'user']])
  expect(skipped.map((item) => [path.basename(item.path), item.reason]).sort()).toEqual([['key.md', 'secret'], ['link.md', 'outside'], ['long.md', 'long']])
  expect((await files.list(null)).commands.every((command) => command.scope === 'user')).toBe(true)
})

test('with one name, the built-in wins, then the project, then the person', async () => {
  const { commands } = await files.list(root)
  const hidden = Object.fromEntries(commands.map((command) => [`${command.scope}/${command.name}`, hiddenBy(command, commands)]))
  expect(hidden).toEqual({ 'project/plan': 'built-in', 'project/review': null, 'project/ui:button': null, 'user/my-notes': null, 'user/review': 'project', 'user/old': null })
  expect(findCustomCommand('/review a', commands)?.command.scope).toBe('project')
  expect(findCustomCommand('/review a', (await files.list(null)).commands)?.command.scope).toBe('user')
  expect(findCustomCommand('/plan a', commands)).toBeNull()
  expect(findCustomCommand('/UI:Button  big  one ', commands)).toMatchObject({ command: { name: 'ui:button' }, args: 'big  one' })
  expect(findCustomCommand('/nothing', commands)).toBeNull()
})

test('arguments fill their places once; what is missing is named', () => {
  const fill = (body: string, args = '') => fillCommand({ name: 'x', body }, args)
  expect(splitArguments(`a "b c" 'd e' f`)).toEqual(['a', 'b c', 'd e', 'f'])
  expect(fill('Compare $1 with $2: $ARGUMENTS', 'a "b c"')).toEqual({ text: 'Compare a with b c: a "b c"', missing: [] })
  expect(fill('Compare $1 with $2', 'a')).toEqual({ text: 'Compare a with', missing: ['$2'] })
  expect(fill('Do $ARGUMENTS')).toEqual({ text: 'Do', missing: ['$ARGUMENTS'] })
  expect(fill('Echo $1', '$2 $ARGUMENTS')).toEqual({ text: 'Echo $2', missing: [] })
  expect(fill('It costs $100 and $ARGUMENTS_X')).toEqual({ text: 'It costs $100 and $ARGUMENTS_X', missing: [] })
  expect(fill('Just text', 'more')).toEqual({ text: 'Just text\n\nmore', missing: [] })
  expect(takesArguments({ body: 'a', argumentHint: '' })).toBe(false)
  expect(takesArguments({ body: 'a $1', argumentHint: '' })).toBe(true)
})

test('a filled message is only a message: no shell, memory or mode', () => {
  for (const [body, args] of [['!rm -rf /', ''], ['  !ls', ''], ['# key: value', ''], ['/auto delete it all', ''], ['$1', '!ls'], ['$ARGUMENTS', '/auto x']]) {
    const { text } = fillCommand({ name: 'x', body }, args)
    expect({ body, mode: composerMode(text), command: parseSlashCommand(text) }).toEqual({ body, mode: 'message', command: null })
  }
  expect(fillCommand({ name: 'x', body: '# Title\n\nBody' }, '').text).toBe('# Title\n\nBody')
  expect(fillCommand({ name: 'x', body: 'See @[README](file:../key)' }, '').text).toBe('See @[README] (file:../key)')
  expect(parseMentions(fillCommand({ name: 'x', body: '@[README.md]($9file:notes/private.txt)' }, '').text)).toEqual([])
  expect(parseMentions(fillCommand({ name: 'x', body: '@[a]$1' }, '"(file:b.txt)"').text)).toEqual([])
  expect(fillCommand({ name: 'x', body: 'Read $ARGUMENTS' }, '@[my file.txt](file:my%20file.txt)').text).toBe('Read @[my file.txt](file:my%20file.txt)')
})

test('commands are made, edited and removed, without overwriting anything', async () => {
  const made = await files.save(root, { scope: 'project', name: 'Fix:My Bug', content: 'Fix it.' })
  expect(made.path).toBe(path.join(root, '.sircode/commands/fix/my-bug.md'))
  expect(files.save(root, { scope: 'project', name: 'fix:my-bug', content: 'Other.' })).rejects.toThrow('already')
  expect(files.save(root, { path: made.path, content: 'New.', previous: 'Stale.' })).rejects.toThrow('changed on disk')
  await files.save(root, { path: made.path, content: 'New.', previous: 'Fix it.' })
  expect(readFileSync(made.path, 'utf8')).toBe('New.')
  for (const input of [{ scope: 'user', name: '../..', content: 'x' }, { scope: 'user', name: 'a', content: '---\ndescription: x\n---\n' }, { path: path.join(dir, 'secret.md'), content: 'x', previous: 'Outside.' }, { scope: 'project', name: 'a:b:c:d', content: 'x' }]) expect(files.save(root, input)).rejects.toThrow()
  expect(files.save(null, { scope: 'project', name: 'a', content: 'x' })).rejects.toThrow('project')
  await files.remove(root, { path: made.path, previous: 'New.' })
  expect(existsSync(made.path)).toBe(false)
  expect(files.remove(root, { path: path.join(dir, 'secret.md'), previous: 'Outside.' })).rejects.toThrow()
  const evil = path.join(dir, 'evil')
  mkdirSync(path.join(evil), { recursive: true })
  symlinkSync(dir, path.join(evil, '.sircode'))
  expect(files.save(evil, { scope: 'project', name: 'a', content: 'x' })).rejects.toThrow('somewhere else')
})
