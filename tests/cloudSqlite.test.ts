import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { startCloud, type Cloud } from './cloudFixture'

let cloud: Cloud
beforeAll(async () => void (cloud = await startCloud()), 60_000)
afterAll(() => cloud.stop())

const batch = (...statements: [string, unknown[]][]) => cloud.json('sql', 'batch', statements)

describe('the database of the cloud', () => {
  test('takes the whole schema, also a second time', async () => {
    expect(await cloud.json('schema', 'schema')).toBe('ok')
    expect(await cloud.json('schema', 'schema')).toBe('ok')
  })

  test('takes parameters with a number and without', async () => {
    await batch(['CREATE TABLE t (a TEXT, b INTEGER, c TEXT)', []])
    await batch(['INSERT INTO t VALUES (?2, ?1, ?2)', [7, 'x']], ['INSERT INTO t VALUES (?, ?, ?)', ['y', true, null]])
    const [{ results }] = await batch(['SELECT * FROM t ORDER BY a', []])
    expect(results).toEqual([{ a: 'x', b: 7, c: 'x' }, { a: 'y', b: 1, c: null }])
  })

  test('says how many rows a statement changed, and nothing of the one before', async () => {
    await batch(['CREATE TABLE n (a INTEGER)', []], ['INSERT INTO n VALUES (1), (2), (3)', []])
    const answers = await batch(['UPDATE n SET a = a + 1 WHERE a > ?', [1]], ['SELECT * FROM n', []], ['DELETE FROM n WHERE a = 99', []], ['UPDATE n SET a = 0 WHERE a = 1 RETURNING a', []])
    expect(answers.map((answer: { meta: { changes: number } }) => answer.meta.changes)).toEqual([2, 0, 0, 1])
    expect(answers[3].results).toEqual([{ a: 0 }])
  })

  test('undoes the whole batch when its last statement fails', async () => {
    await batch(['CREATE TABLE u (a INTEGER PRIMARY KEY)', []], ['INSERT INTO u VALUES (1)', []])
    expect((await batch(['INSERT INTO u VALUES (2)', []], ['INSERT INTO u VALUES (1)', []])).error).toContain('UNIQUE')
    expect((await batch(['SELECT a FROM u', []]))[0].results).toEqual([{ a: 1 }])
  })

  test('keeps a text of 1.5 MB', async () => {
    const text = 'ż'.repeat(750_000)
    await batch(['CREATE TABLE big (a TEXT)', []], ['INSERT INTO big VALUES (?)', [text]])
    expect((await batch(['SELECT a FROM big', []]))[0].results[0].a).toBe(text)
  })
})
