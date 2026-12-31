import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const app = path.join(import.meta.dir, '../src/app')

/** Calls of `use…` that a component may not reach, since it can return before them. React then breaks the whole page. */
function lateHooks(name: string, code: string): string[] {
  const file = ts.createSourceFile(name, code, ts.ScriptTarget.Latest, true, name.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const found: string[] = []
  const inside = (body: ts.Block) => {
    let returned = false
    const look = (node: ts.Node) => {
      if (ts.isFunctionLike(node)) return
      if (returned && ts.isCallExpression(node) && /^use[A-Z]/.test(node.expression.getText())) {
        found.push(`${name}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${node.expression.getText()}`)
      }
      ts.forEachChild(node, look)
      if (ts.isReturnStatement(node)) returned = true
    }
    body.statements.forEach(look)
  }
  const visit = (node: ts.Node) => {
    if (ts.isFunctionLike(node) && 'body' in node && node.body && ts.isBlock(node.body as ts.Node)) inside(node.body as ts.Block)
    ts.forEachChild(node, visit)
  }
  visit(file)
  return found
}

test('no component returns before one of its hooks', () => {
  expect(lateHooks('a.tsx', 'function A() { if (x) { return null }\n const b = useB()\n return <p>{b}</p> }')).toEqual(['a.tsx:2 useB'])
  expect(lateHooks('a.tsx', 'function A() { const b = useB(() => { return 1 })\n useC()\n return <p>{b}</p> }')).toEqual([])
  const files = readdirSync(app, { recursive: true, encoding: 'utf8' }).filter((file) => /\.tsx?$/.test(file))
  expect(files.length).toBeGreaterThan(50)
  expect(files.flatMap((file) => lateHooks(file, readFileSync(path.join(app, file), 'utf8')))).toEqual([])
})
