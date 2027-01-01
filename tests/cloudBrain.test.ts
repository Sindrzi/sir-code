import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { startCloud, type Cloud } from './cloudFixture'

let cloud: Cloud
beforeAll(async () => void (cloud = await startCloud()), 60_000)
afterAll(() => cloud.stop())

const names = async (account: string) => (await cloud.json(account, 'api/projects')).items.map((project: { name: string }) => project.name).sort()

describe('an account of the cloud', () => {
  test('sees its own projects and nobody else’s, also after its object started again', async () => {
    const make = (account: string, name: string) => cloud.send(account, 'api/projects', { name })
    const made = await Promise.all([make('ann', 'Ann one'), make('bob', 'Bob one'), make('ann', 'Ann two')])
    expect(made.map((answer) => answer.ok)).toEqual([true, true, true])
    expect(await names('ann')).toEqual(['Ann one', 'Ann two'])
    expect(await names('bob')).toEqual(['Bob one'])
    await cloud.restart('ann')
    expect(await names('ann')).toEqual(['Ann one', 'Ann two'])
  })
})
