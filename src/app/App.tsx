import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { lazy, Suspense, useCallback, useState } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router'

import { ProjectMemoryDialog } from './components/ProjectMemory'
import { Shell } from './components/Shell'
import { WindowBar } from './components/WindowBar'
import { Spinner, ToastProvider } from './components/ui'
import { ApiError, useMe } from './lib/api'
import { byComputer, isPhone } from './lib/platform'
import { Artifacts } from './pages/Artifacts'
import { Chat } from './pages/Chat'
import { Locked } from './pages/Locked'
import { Models } from './pages/Models'
import { Plugins } from './pages/Plugins'
import { Project } from './pages/Project'
import { Projects } from './pages/Projects'
import { Scheduled } from './pages/Scheduled'
import { Settings } from './pages/Settings'
import { SetupNeeded } from './pages/Setup'
import { Welcome } from './pages/Welcome'
import { Unreachable } from './remote/Unreachable'

const PhoneGate = lazy(() => import('./remote/PhoneGate'))

const client = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 15_000 } } })

const Wait = () => (
  <div className="grid min-h-dvh place-items-center">
    <Spinner />
  </div>
)

function Gate() {
  const me = useMe()
  const [welcomed, setWelcomed] = useState(false)
  const enter = useCallback(() => setWelcomed(true), [])
  if (me.isLoading) return <Wait />
  if (me.error instanceof ApiError && me.error.code === 'locked') return <Locked />
  // A phone goes on with its copies while the computer is away.
  if (me.error && isPhone()) return me.data ? <Screens /> : <Unreachable message={me.error.message} />
  if (me.error) return <SetupNeeded message={me.error.message} />
  if (me.data?.welcome && !welcomed && !byComputer()) return <Welcome onDone={enter} />
  return <Screens />
}

function Screens() {
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<Chat />} />
        <Route path="c/:id" element={<Chat />} />
        <Route path="projects" element={<Projects />} />
        <Route path="projects/:projectId" element={<Project />} />
        <Route path="artifacts" element={<Artifacts />} />
        <Route path="scheduled" element={<Scheduled />} />
        <Route path="plugins" element={<Plugins />} />
        <Route path="models" element={<Models />} />
        <Route path="settings" element={<Settings />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}

export function App() {
  return (
    <QueryClientProvider client={client}>
      <ToastProvider>
        {/* No transition: the old chat would stay up a moment longer and take what is typed for the new one. */}
        <BrowserRouter useTransitions={false}>
          {isPhone() ? (
            <Suspense fallback={<Wait />}>
              <PhoneGate>
                <Gate />
                <ProjectMemoryDialog />
              </PhoneGate>
            </Suspense>
          ) : (
            <>
              <WindowBar />
              <Gate />
              <ProjectMemoryDialog />
            </>
          )}
        </BrowserRouter>
      </ToastProvider>
    </QueryClientProvider>
  )
}
