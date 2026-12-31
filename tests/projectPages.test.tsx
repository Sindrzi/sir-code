// What the project pages offer on the computer, and what a phone is only shown:
// the computer refuses it these changes.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router'

import { useProjectMenu } from '../src/app/components/ProjectGroups'
import { browserPlatform, ON_COMPUTER, setPlatform } from '../src/app/lib/platform'
import { Project } from '../src/app/pages/Project'

const storage = globalThis.localStorage
afterEach(() => {
  setPlatform(browserPlatform())
  globalThis.localStorage = storage
})

const shop = { id: 'shop', name: 'Shop front', path: '/work/shop', instructions: 'Use bun.', createdAt: 1, updatedAt: 1 }
const chat = (id: string, more = {}) => ({ id, title: `Chat ${id}`, model: 'm', projectId: 'shop', workdir: null, pinned: false, archived: false, createdAt: 1, updatedAt: 1, ...more })

function page(address: string, phone = false) {
  globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} } as unknown as Storage
  setPlatform({ ...browserPlatform(), phone })
  const client = new QueryClient()
  client.setQueryData(['projects'], { items: [shop] })
  // The server was asked for this one by itself and has none.
  client.setQueryData(['projects', 'none'], null)
  client.setQueryData(['conversations'], { items: [chat('new', { updatedAt: 2 }), chat('fixed', { pinned: true }), chat('elsewhere', { projectId: null }), chat('put-away', { archived: true })] })
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[address]}>
        <Routes>
          <Route path="/projects/:projectId" element={<Project />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

test('the page lists the project’s chats, pinned first and archived apart', () => {
  const html = page('/projects/shop')
  expect(html).toContain('/work/shop')
  expect(html.indexOf('Chat fixed')).toBeLessThan(html.indexOf('Chat new'))
  expect(html).not.toContain('Chat elsewhere')
  expect(html).not.toContain('Chat put-away')
  expect(html).toContain('Archived')
})

test('an unknown project is said to be gone, and an unknown tab shows the chats', () => {
  expect(page('/projects/none')).toContain('This project is not here any more.')
  expect(page('/projects/shop?tab=what')).toContain('Chat new')
})

test('instructions are edited on the computer and only read on a phone', () => {
  const computer = page('/projects/shop?tab=instructions')
  expect(computer).toContain('Use bun.')
  expect(computer).toContain('>Save<')
  expect(computer).not.toContain('readOnly')
  const phone = page('/projects/shop?tab=instructions', true)
  expect(phone).toContain('Use bun.')
  expect(phone).not.toContain('>Save<')
  expect(phone).toContain('readOnly')
  expect(phone).toContain(ON_COMPUTER)
})

test('a phone can rename a project but not delete it', () => {
  let labels: string[] = []
  const Labels = () => {
    labels = useProjectMenu(shop).map((item) => item.label)
    return null
  }
  const menu = (phone: boolean) => {
    setPlatform({ ...browserPlatform(), phone })
    renderToStaticMarkup(<MemoryRouter><Labels /></MemoryRouter>)
    return labels
  }
  expect(menu(false)).toEqual(['Open', 'New chat', 'Edit', 'Delete'])
  expect(menu(true)).toEqual(['Open', 'New chat', 'Rename'])
})
