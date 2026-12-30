// What the screens say of a ChatGPT account whose list is read, not readable,
// or without the chosen model.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test } from 'bun:test'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'

import { MissingModel } from '../src/app/components/ChatGptModels'
import { AssistantMessage } from '../src/app/components/Message'
import { ModelPicker } from '../src/app/components/ModelPicker'
import { ProvidersSettings } from '../src/app/components/ProvidersSettings'
import { ToastProvider } from '../src/app/components/ui'
import type { ChatGptList, ChatGptModel } from '../src/shared/types'

function draw(screen: ReactNode, chatgpt: ChatGptList, models: ChatGptModel[] = []) {
  const client = new QueryClient()
  const info = (id: string, name: string) => ({ id, name, description: '', available: true, images: true, multiplier: 1, efforts: [] })
  client.setQueryData(['models'], { items: [info('built-in', 'Built In Model'), ...models.map((model) => info(`cg:${model.id}`, model.name ?? model.id))], chatgpt })
  client.setQueryData(['providers'], { items: [], chatgpt: { connected: chatgpt !== 'off', email: 'a@example.com', models, list: chatgpt }, opencode: { connected: false, email: '', organization: '' }, builtin: true })
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter>{screen}</MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
}
const LUNA = { id: 'gpt-6-luna', name: 'GPT-6 Luna' }

test('Settings names the models, or says that they could not be read', () => {
  const read = draw(<ProvidersSettings />, 'read', [LUNA, { id: 'gpt-old' }])
  expect(read).toContain('GPT-6 Luna, gpt-old.')
  expect(read).not.toContain('Try again')
  const many = draw(<ProvidersSettings />, 'read', Array.from({ length: 9 }, (_, nth) => ({ id: `gpt-${nth}` })))
  expect(many).toContain('gpt-4 and <button')
  expect(many).toContain('4 more</button>.')
  expect(many).not.toContain('gpt-5')
  const reading = draw(<ProvidersSettings />, 'reading')
  expect(reading).toContain('Reading the models')
  expect(reading).not.toContain('could not be read')
  expect(draw(<ProvidersSettings />, 'read')).toContain('lists no models')
  const unread = draw(<ProvidersSettings />, 'unread')
  expect(unread).toContain('could not be read')
  expect(unread).toContain('Try again')
})

test('the picker shows a missing model by its own name, never by that of another', () => {
  const html = draw(<ModelPicker value="cg:gpt-5.1" onChange={() => {}} />, 'read', [LUNA])
  expect(html).toContain('gpt-5.1')
  expect(html).not.toContain('Built In Model')
})

test('a missing model has a way to another, and an unread list a way to try again', () => {
  const line = (chatgpt: ChatGptList, model = 'cg:gpt-5.1') => draw(<MissingModel model={model} onChoose={() => {}} />, chatgpt, chatgpt === 'read' ? [LUNA] : [])
  expect(line('read')).toContain('Choose another model')
  expect(line('read')).not.toContain('Try again')
  expect(line('unread')).toContain('Try again')
  expect(line('read', 'cg:gpt-6-luna')).not.toContain('Choose')
})

test('the page of the plan’s limits is a link in the error', () => {
  const html = draw(<AssistantMessage content="" error="All used. See https://chatgpt.com/settings/usage, or choose another model." />, 'read')
  expect(html).toContain('href="https://chatgpt.com/settings/usage"')
  expect(html).toContain('</a>, or choose')
})
