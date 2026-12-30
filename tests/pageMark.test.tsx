// A chat whose agent opened a page while another chat was on screen says so in the sidebar.
import { expect, test } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'

import { ConversationRow } from '../src/app/components/ConversationRow'
import { ToastProvider } from '../src/app/components/ui'
import { askForPage, changeTabs, showChat } from '../src/app/lib/chatTabs'
import type { WaitingChat } from '../src/app/lib/newChats'
import type { Conversation } from '../src/shared/types'

const row = (chat: object) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <MemoryRouter>
          <ConversationRow conversation={{ title: 'Chat', ...chat } as Conversation | WaitingChat} state={null} />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )

test('the row has a mark until the chat was on screen', () => {
  showChat('screen')
  for (const id of ['away', 'screen']) askForPage({ chat: id, url: 'https://a.test/' })
  expect(row({ id: 'away' })).toContain('aria-label="Page opened"')
  expect(row({ id: 'away', waiting: 'sending' })).toContain('aria-label="Page opened"')
  expect(row({ id: 'screen' })).not.toContain('Page opened')
  showChat('away')
  expect(row({ id: 'away' })).not.toContain('Page opened')
  showChat(null)
  changeTabs(() => ({ chats: {}, shared: [], live: [] }))
})
