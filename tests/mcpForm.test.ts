import { expect, test } from 'bun:test'

import { mcpNames } from '../src/shared/mcp'
import { joinArgs, readPairs, splitArgs, writePairs } from '../src/app/lib/mcp'

test('a typed command splits into words, and goes back into the same line', () => {
  expect(splitArgs('  npx -y "@a/b c"  \'x "y"\' ')).toEqual(['npx', '-y', '@a/b c', 'x "y"'])
  expect(splitArgs('C:\\tools\\srv.exe "C:\\My Files"')).toEqual(['C:\\tools\\srv.exe', 'C:\\My Files'])
  for (const words of [['a', '', 'b c'], [`it's`, `"both" it's`], ['Authorization: Bearer ••••1234']]) expect(splitArgs(joinArgs(words))).toEqual(words)
})

test('variables and headers, one on a line', () => {
  expect(readPairs('A=1=2\n\n B = x ', '=')).toEqual({ pairs: { A: '1=2', B: 'x' } })
  expect(readPairs('Authorization: Bearer a:b', ':').pairs).toEqual({ Authorization: 'Bearer a:b' })
  expect(readPairs('A=1\noops', '=').problem).toBe('oops')
  expect(writePairs({ A: '1', B: '2' }, '=')).toBe('A=1\nB=2')
})

test('a tool name says its server and tool', () => {
  expect(mcpNames('mcp__github__create_issue')).toEqual({ server: 'github', tool: 'create_issue' })
  expect(mcpNames('read_file')).toBe(null)
})
