import { expect, test } from 'bun:test'

import { headline, summarize } from '../src/app/components/ToolCallCard'

test('open_tools reads as the categories it opened', () => {
  expect(summarize({ id: '1', name: 'open_tools', status: 'completed', input: { categories: ['browser', 'memory'] } })).toBe('Browser, Memory')
  expect(summarize({ id: '2', name: 'open_tools', status: 'completed', input: { categories: ['browser/act'] } })).toBe('Browser: act')
})

test('search_tools reads as the query and how many it found', () => {
  const output = 'Now available (5):\n- a [files]: x'
  expect(summarize({ id: '3', name: 'search_tools', status: 'completed', input: { query: 'pdf' }, output })).toBe('"pdf" · 5 found')
  expect(summarize({ id: '4', name: 'search_tools', status: 'completed', input: { query: 'kliknij' }, output: 'No tool matches "kliknij".' })).toBe('"kliknij" · none found')
  expect(summarize({ id: '5', name: 'search_tools', status: 'running', input: { query: 'pdf' } })).toBe('"pdf"')
})

test('search_tools without a query reads as its keywords and names', () => {
  expect(summarize({ id: '6', name: 'search_tools', status: 'running', input: { keywords: ['screenshot'], names: ['page_capture'] } })).toBe('"screenshot, page_capture"')
})

test('send_message reads as who it is for and how it starts', () => {
  const long = `Found the cause\nin ${'x'.repeat(80)}`
  const sent = { id: '7', name: 'send_message', status: 'completed', input: { to: 'General', message: long } }
  expect(summarize(sent)).toBe(`General · ${long.replace('\n', ' ').slice(0, 60)}…`)
  expect(summarize({ ...sent, input: { to: 'main', message: 'Done' } })).toBe('main · Done')
  // The card's title already names the receiver.
  expect(headline({ ...sent, input: { to: 'main', message: 'Done' } })).toEqual({ label: 'Message to main', detail: 'Done' })
  expect(headline({ ...sent, input: {} })).toEqual({ label: 'Send message', detail: '' })
})

test('task and agent tools have names', () => {
  const line = (name: string, input: unknown = {}) => headline({ id: '8', name, status: 'completed', input })
  expect(line('list_agents').label).toBe('List agents')
  expect(line('list_tasks').label).toBe('List tasks')
  expect(line('wait_for', { what: 'Play mode is off', tool: 'run_command' })).toEqual({ label: 'Wait for', detail: 'Play mode is off' })
  expect(line('task_output', { task_id: 'task-1' })).toEqual({ label: 'Task output', detail: 'task-1' })
  expect(line('task_stop', { task_id: 'task-1' })).toEqual({ label: 'Stop task', detail: 'task-1' })
})

test('skills read as their category, their count and the section', () => {
  expect(summarize({ id: '7', name: 'open_tools', status: 'completed', input: { categories: ['skills/plan', 'memory'] } })).toBe('plan skills, Memory')
  const output = 'Now available (2):\n- a\n- b\nSkills that fit (1), open with read_skill:\n- c'
  expect(summarize({ id: '8', name: 'search_tools', status: 'completed', input: { query: 'review' }, output })).toBe('"review" · 3 found')
  expect(summarize({ id: '9', name: 'read_skill', status: 'completed', input: { name: 'sir-code', section: 'models' } })).toBe('sir-code · models')
})
