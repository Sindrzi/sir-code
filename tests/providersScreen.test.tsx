// What Settings → AI providers says of connected APIs, and what its form keeps.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'

import { CatalogResult, ProvidersSettings, draftFor } from '../src/app/components/ProvidersSettings'
import { ToastProvider } from '../src/app/components/ui'

const BALANCE = 'Paid from your OpenCode balance, not from a Go plan.'
function draw(provider: string, baseUrl: string) {
  const client = new QueryClient()
  client.setQueryData(['providers'], { items: [{ id: 'c1', name: 'Mine', kind: 'chat', provider, baseUrl, models: ['m'], keyHint: '…0001', createdAt: 1 }], chatgpt: { connected: false, models: [], list: 'off' }, opencode: { connected: false, email: '', organization: '' }, builtin: true })
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter>
          <ProvidersSettings />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
}

test('the card of a connection paid from the balance says so', () => {
  expect(draw('opencode-zen', 'https://opencode.ai/inference/openai/v1')).toContain(BALANCE)
  expect(draw('opencode', 'https://opencode.ai/inference/openai/v1')).toContain(BALANCE)
  expect(draw('opencode', 'https://opencode.ai/inference/go/openai/v1')).not.toContain(BALANCE)
  expect(draw('custom', 'https://example.com/inference/openai/v1')).not.toContain(BALANCE)
})

test('the key stays when the other OpenCode preset is chosen, and only then', () => {
  const typed = { ...draftFor('opencode'), apiKey: 'made-up-key' }
  expect(draftFor('opencode-zen', typed)).toMatchObject({ provider: 'opencode-zen', baseUrl: 'https://opencode.ai/inference/openai/v1', apiKey: 'made-up-key' })
  expect(draftFor('openai', typed).apiKey).toBe('')
  expect(draftFor('opencode', { ...draftFor('openai'), apiKey: 'made-up-key' }).apiKey).toBe('')
  // A key typed for an address of the person's own does not go to another host.
  expect(draftFor('opencode-zen', { ...typed, baseUrl: 'https://proxy.example.com/v1' }).apiKey).toBe('')
})

test('"Key works" is said only of a key that was checked', () => {
  const html = (more: object) => renderToStaticMarkup(<CatalogResult catalog={{ models: ['a', 'b'], ...more }} />)
  expect(html({})).toContain('Key works · 2 models')
  expect(html({ unchecked: true })).not.toContain('Key works')
  expect(html({ unchecked: true })).toContain('2 models found, but OpenCode did not say whether this key works.')
})
