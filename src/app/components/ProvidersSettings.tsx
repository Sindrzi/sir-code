import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowUpRight, CheckCircle2, Image as ImageIcon, KeyRound, Loader2, LogOut, MessageSquare, Mic, Plus, RefreshCw, ScanText, Server, Trash2, TriangleAlert } from 'lucide-react'
import { useState } from 'react'

import { AI_PROVIDERS, NOT_READY, isOpenCode, normalizeProviderId, paysFromBalance, type ProviderId } from '../../shared/config'
import type { ChatGptStatus, OpenCodeStatus, ProviderConnection } from '../../shared/types'
import { api, lookAgain } from '../lib/api'
import { cx } from '../lib/cx'
import { desktop } from '../lib/desktop'
import { inPhone, noComputer } from '../lib/transport'
import { ClaudeAgentCard } from './ClaudeAgentCard'
import { ChatGptNames, ChatGptUnread } from './ChatGptModels'
import { KeysPlaceLine } from './KeysPlaceLine'
import { OpenCodeSignIn } from './OpenCodeSignIn'
import { SettingsIntro } from './SettingsIntro'
import { Badge, Button, ConfirmDialog, Input, useToast } from './ui'

type ProvidersPage = { items: ProviderConnection[]; chatgpt: ChatGptStatus; opencode: OpenCodeStatus; builtin: boolean }

/** `note`: what the person should know about a key that works. */
type Catalog = { models: string[]; note?: string; /** Nobody said whether the key works. */ unchecked?: boolean }

type Draft = { provider: ProviderId; name: string; baseUrl: string; apiKey: string; kind: 'chat' | 'image' | 'audio' }

/** Cloudflare's address holds the account id, which the person types apart. */
const accountIn = (baseUrl: string) => /\/accounts\/([^/]*)\/ai\/v1$/.exec(baseUrl)?.[1] ?? ''

/** An empty form for a provider. Between OpenCode's two, a key typed for OpenCode's own address stays. */
export const draftFor = (provider: ProviderId, before?: Draft): Draft => {
  const presetOf = (id: ProviderId) => AI_PROVIDERS.find((entry) => entry.id === id) ?? AI_PROVIDERS[0]
  const keeps = before && isOpenCode(provider) && isOpenCode(before.provider) && before.baseUrl === presetOf(before.provider).baseUrl
  return { provider, name: '', baseUrl: presetOf(provider).baseUrl, apiKey: keeps ? before.apiKey : '', kind: 'chat' }
}

/** What "Check key" found. */
export const CatalogResult = ({ catalog: { models, note, unchecked } }: { catalog: Catalog }) => (
  <div className="rounded-tile border border-line bg-surface px-3 py-2">
    {unchecked ? (
      <p className="text-[12px] font-medium text-fg">{models.length} models found, but OpenCode did not say whether this key works.</p>
    ) : (
      <p className="flex items-center gap-1.5 text-[12px] font-medium text-success">
        <CheckCircle2 className="size-3.5" /> Key works · {models.length} models
      </p>
    )}
    <p className="mt-1 line-clamp-2 text-[11.5px] text-faint">{models.slice(0, 12).join(', ')}{models.length > 12 ? '…' : ''}</p>
    {note && <p className="mt-1 text-[12px] leading-relaxed text-fg">{note}</p>}
  </div>
)

/** AI APIs beyond the built-in one: chat, image, and Sign in with ChatGPT. */
export function ProvidersSettings() {
  const client = useQueryClient()
  const toast = useToast()
  const bridge = desktop()?.chatgpt
  const cloud = noComputer()
  const { data, isLoading } = useQuery({ queryKey: ['providers'], queryFn: () => api<ProvidersPage>('/providers'), staleTime: 15_000, refetchInterval: (query) => lookAgain(query.state.data?.chatgpt.list) })
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState(() => draftFor('openai'))
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [checking, setChecking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [remove, setRemove] = useState<ProviderConnection | null>(null)
  const [signOut, setSignOut] = useState(false)
  const [connecting, setConnecting] = useState(false)

  const refresh = () => {
    void client.invalidateQueries({ queryKey: ['providers'] })
    void client.invalidateQueries({ queryKey: ['keys-place'] })
    void client.invalidateQueries({ queryKey: ['models'] })
    void client.invalidateQueries({ queryKey: ['me'] })
  }

  const chooseProvider = (provider: ProviderId) => {
    setCatalog(null)
    setDraft((before) => draftFor(provider, before))
  }

  const check = async () => {
    setChecking(true)
    setCatalog(null)
    try {
      const result = await api<Catalog>('/providers/catalog', {
        method: 'POST',
        json: { provider: draft.provider, baseUrl: draft.baseUrl, apiKey: draft.apiKey, kind: draft.kind },
      })
      setCatalog(result)
      toast(`${result.models.length} models found`)
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Could not read that API.', 'danger')
    } finally {
      setChecking(false)
    }
  }

  const save = async () => {
    setSaving(true)
    try {
      const { note } = await api<{ connection: ProviderConnection; note?: string }>('/providers', {
        method: 'POST',
        json: {
          provider: draft.provider,
          name: draft.name,
          baseUrl: draft.baseUrl,
          apiKey: draft.apiKey,
          // Without models the server reads the list and keeps it new.
          kind: draft.kind,
        },
      })
      toast(note ? `API connected. ${note}` : 'API connected')
      setAdding(false)
      setDraft(draftFor('openai'))
      setCatalog(null)
      refresh()
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Could not connect that API.', 'danger')
    } finally {
      setSaving(false)
    }
  }

  const test = async (connection: ProviderConnection) => {
    setBusy(connection.id)
    try {
      const result = await api<{ ok: boolean; models: number; unchecked?: boolean }>(`/providers/${connection.id}/test`, { method: 'POST' })
      toast(result.unchecked ? `${result.models} models visible, but OpenCode did not say whether this key works.` : `Connected · ${result.models} models visible`)
    } catch (error) {
      toast(error instanceof Error ? error.message : 'That API did not answer.', 'danger')
    } finally {
      setBusy(null)
    }
  }

  const connectChatGpt = async () => {
    if (!bridge) return
    setConnecting(true)
    try {
      const result = await bridge.connect()
      if (!result.ok) {
        toast(result.error, 'danger')
        return
      }
      await api('/providers/chatgpt', { method: 'PUT', json: result })
      toast(result.email ? `Signed in as ${result.email}` : 'Signed in with ChatGPT')
      refresh()
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Could not sign in with ChatGPT.', 'danger')
    } finally {
      setConnecting(false)
    }
  }

  const disconnectChatGpt = async () => {
    try {
      await api('/providers/chatgpt', { method: 'DELETE' })
      toast('Signed out of ChatGPT')
      setSignOut(false)
      refresh()
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Could not sign out.', 'danger')
    }
  }

  const removeConnection = async () => {
    if (!remove) return
    try {
      await api(`/providers/${remove.id}`, { method: 'DELETE' })
      toast(`Removed ${remove.name}`)
      setRemove(null)
      refresh()
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Could not remove that API.', 'danger')
    }
  }

  const preset = AI_PROVIDERS.find((entry) => entry.id === draft.provider) ?? AI_PROVIDERS[0]
  const chatgpt = data?.chatgpt
  const items = data?.items ?? []
  const keyReady = !draft.baseUrl.includes('ACCOUNT_ID') && (draft.apiKey.trim().length > 0 || (draft.provider === 'custom' && /127\.0\.0\.1|localhost/.test(draft.baseUrl)))
  // One Cloudflare connection does all, and OCR.space only reads.
  const oneUse = draft.provider === 'cloudflare' || draft.provider === 'ocrspace'

  return (
    <div className="space-y-4">
      <SettingsIntro
        Icon={Server}
        title="AI providers"
        description={cloud ? `Chat model access needs an OpenCode account or an API key from any supported provider. ${inPhone() ? 'This is for the agent on this phone' : 'This is for the agent in the cloud'}; your computers have their own.` : 'Chat model access needs one of these: an OpenCode account, your ChatGPT plan, or an API key from any supported provider. Images work without a key through a built-in default, and a connected image API offers other models. No account is needed to use the app.'}
      />

      <KeysPlaceLine onChange={refresh} />

      {/* The built-in API, so the list is complete. */}
      {!cloud && <div className="rounded-card border border-line bg-surface p-4 shadow-card">
        <div className="flex items-start gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-tile bg-surface-2 text-fg">
            <Server className="size-4" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[14px] font-semibold">Built-in API</h3>
              <Badge tone={data?.builtin ? 'success' : 'warning'}>{data?.builtin ? 'Ready' : 'No API key'}</Badge>
            </div>
            <p className="mt-0.5 text-[12.5px] leading-relaxed text-muted">
              The server-side endpoint the app ships with, or the address in <code className="font-mono">OPENAI_BASE_URL</code>. Its key lives on the server in <code className="font-mono">.env</code>.
              {data && !data.builtin && <> Set <code className="font-mono">OPENAI_API_KEY</code>, or connect any provider below.</>}
            </p>
          </div>
        </div>
      </div>}

      <OpenCodeSignIn status={data?.opencode} onChange={refresh} />

      {/* Sign in with ChatGPT. */}
      {!cloud && <div className="rounded-card border border-line bg-surface p-4 shadow-card">
        <div className="flex items-start gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-tile bg-surface-2 text-fg">
            <MessageSquare className="size-4" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[14px] font-semibold">ChatGPT</h3>
              {chatgpt?.keyGone ? <Badge tone="warning">Sign in again</Badge> : chatgpt?.connected ? <Badge tone="success">Connected</Badge> : <Badge>Not connected</Badge>}
            </div>
            {chatgpt?.keyGone ? (
              <p className="mt-0.5 text-[12.5px] leading-relaxed text-muted">This sign-in is no longer in the system's key manager. Sign out, then sign in again.</p>
            ) : chatgpt?.connected ? (
              <>
                <p className="mt-0.5 break-words text-[12.5px] leading-relaxed text-muted">
                  {chatgpt.email}
                  {chatgpt.email && chatgpt.models.length > 0 && ' · '}
                  {chatgpt.models.length > 0 && <ChatGptNames models={chatgpt.models} />}
                </p>
                {!chatgpt.models.length && <ChatGptUnread list={chatgpt.list} className="mt-2" />}
              </>
            ) : (
              <p className="mt-0.5 text-[12.5px] leading-relaxed text-muted">
                Use the ChatGPT plan you already pay for, without an API key. Sign-in opens the browser and comes back to the desktop app.
              </p>
            )}
            {!bridge && (
              <p className="mt-2 rounded-tile bg-surface-2 px-2.5 py-2 text-[12px] text-muted">
                Sign in with ChatGPT is available in the desktop app. In a browser, connect an OpenAI API key below instead.
              </p>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {chatgpt?.connected ? (
                <Button size="sm" onClick={() => setSignOut(true)}>
                  <LogOut /> Sign out
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="primary"
                  disabled={!bridge}
                  loading={connecting}
                  onClick={() => void connectChatGpt()}
                >
                  Sign in with ChatGPT
                </Button>
              )}
              <a
                href="https://developers.openai.com/siwc"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-[12px] text-muted underline underline-offset-2 hover:text-fg"
              >
                How it works <ArrowUpRight className="size-3" />
              </a>
            </div>
          </div>
        </div>
      </div>}

      {!cloud && <ClaudeAgentCard onChange={refresh} />}

      {/* Connected APIs. */}
      <div className="rounded-card border border-line bg-surface shadow-card">
        <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
          <div>
            <h3 className="text-[14px] font-semibold">Your APIs</h3>
            <p className="text-[12px] text-muted">{inPhone() ? 'Once saved, a key is not shown again.' : cloud ? 'Keys are never sent back to this phone.' : 'Keys stay on this computer and are never sent back to this page.'}</p>
          </div>
          <Button size="sm" onClick={() => setAdding((value) => !value)}>
            <Plus /> Add API
          </Button>
        </div>

        {isLoading ? (
          <div className="grid place-items-center py-10">
            <Loader2 className="size-5 animate-spin text-faint" />
          </div>
        ) : !items.length ? (
          <p className="px-4 py-6 text-[13px] text-muted">No APIs connected yet. Add Claude, OpenAI, OpenRouter, Groq{cloud ? '' : ', a local server'}, or another compatible API.</p>
        ) : (
          <ul className="divide-y divide-line">
            {items.map((connection) => (
              <li key={connection.id} className="flex flex-wrap items-start gap-3 px-4 py-3">
                <span className="grid size-8 shrink-0 place-items-center rounded-tile bg-surface-2 text-muted">
                  {connection.kind === 'image' ? <ImageIcon className="size-4" /> : connection.kind === 'ocr' ? <ScanText className="size-4" /> : connection.kind === 'audio' ? <Mic className="size-4" /> : <MessageSquare className="size-4" />}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13.5px] font-medium">{connection.name}</span>
                    <Badge tone="neutral">{connection.kind === 'image' ? 'Images' : connection.kind === 'audio' ? 'Audio' : connection.kind === 'ocr' ? 'OCR' : connection.provider === 'cloudflare' ? 'Chat, images, OCR' : 'Chat'}</Badge>
                    {connection.keyGone ? <Badge tone="warning">Key missing</Badge> : <span className="text-[11.5px] text-faint">{connection.keyHint}</span>}
                  </div>
                  <p className="mt-0.5 truncate font-mono text-[11.5px] text-faint">{connection.baseUrl}</p>
                  {paysFromBalance(connection.provider, connection.baseUrl) && <p className="mt-1 text-[12px] text-muted">Paid from your OpenCode balance, not from a Go plan.</p>}
                  {NOT_READY[normalizeProviderId(connection.provider)] && <p className="mt-1 text-[12px] text-fg">{NOT_READY[normalizeProviderId(connection.provider)]}</p>}
                  {connection.keyGone && <p className="mt-1 text-[12px] text-fg">Its key is no longer in the system's key manager. Remove this API and add it again.</p>}
                  {connection.kind !== 'ocr' && (
                    <p className="mt-1 text-[12px] text-muted">
                      {connection.models.length
                        ? `${connection.models.length} models · ${connection.models.slice(0, 3).join(', ')}${connection.models.length > 3 ? '…' : ''}`
                        : 'No model list; the provider may add image models only.'}
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {connection.kind !== 'ocr' && (
                    <Button size="sm" variant="ghost" loading={busy === connection.id} onClick={() => void test(connection)}>
                      <RefreshCw /> Test
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" aria-label={`Remove ${connection.name}`} onClick={() => setRemove(connection)}>
                    <Trash2 />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}

        {adding && (
          <div className="space-y-3 border-t border-line bg-surface-2/40 px-4 py-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block text-[11.5px] font-medium text-muted">Provider</span>
                <select
                  value={draft.provider}
                  onChange={(event) => chooseProvider(event.target.value as ProviderId)}
                  className="h-9 w-full rounded-control border border-line-strong bg-surface px-2.5 text-[13px] text-fg focus:border-accent/60 focus:outline-none"
                >
                  {AI_PROVIDERS.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="mb-1 block text-[11.5px] font-medium text-muted">Name (optional)</span>
                <Input value={draft.name} placeholder={preset.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
              </label>
            </div>
            {draft.provider === 'cloudflare' && (
              <label className="block">
                <span className="mb-1 block text-[11.5px] font-medium text-muted">Account ID</span>
                <Input
                  value={accountIn(draft.baseUrl) === 'ACCOUNT_ID' ? '' : accountIn(draft.baseUrl)}
                  placeholder="32 characters, from the Workers AI page"
                  onChange={(event) => {
                    setCatalog(null)
                    const id = event.target.value.trim().replace(/[^a-zA-Z0-9_-]/g, '')
                    setDraft({ ...draft, baseUrl: preset.baseUrl.replace('ACCOUNT_ID', id || 'ACCOUNT_ID') })
                  }}
                  className="font-mono text-[12.5px]"
                />
              </label>
            )}
            <label className="block">
              <span className="mb-1 block text-[11.5px] font-medium text-muted">Base URL</span>
              <Input
                value={draft.baseUrl}
                placeholder="https://api.example.com/v1"
                onChange={(event) => {
                  setCatalog(null)
                  setDraft({ ...draft, baseUrl: event.target.value })
                }}
                className="font-mono text-[12.5px]"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[11.5px] font-medium text-muted">API key</span>
              <Input
                type="password"
                autoComplete="off"
                value={draft.apiKey}
                placeholder={cloud && draft.provider === 'custom' ? 'API key' : preset.keyPlaceholder}
                onChange={(event) => {
                  setCatalog(null)
                  setDraft({ ...draft, apiKey: event.target.value })
                }}
                className="font-mono text-[12.5px]"
              />
            </label>
            {!oneUse && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11.5px] text-muted">Used for</span>
                {/* Claude makes neither pictures nor sound. */}
                {(draft.provider === 'anthropic' ? (['chat'] as const) : (['chat', 'image', 'audio'] as const)).map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    aria-pressed={draft.kind === kind}
                    onClick={() => setDraft({ ...draft, kind })}
                    className={cx(
                      'inline-flex h-7 items-center gap-1.5 rounded-[8px] border px-2.5 text-[12px] font-medium transition-colors',
                      draft.kind === kind ? 'border-fg/30 bg-surface text-fg shadow-control' : 'border-line text-muted hover:text-fg',
                    )}
                  >
                    {kind === 'chat' ? <MessageSquare className="size-3.5" /> : kind === 'image' ? <ImageIcon className="size-3.5" /> : <Mic className="size-3.5" />}
                    {kind === 'chat' ? 'Replies' : kind === 'image' ? 'Images' : 'Audio'}
                  </button>
                ))}
              </div>
            )}
            {preset.note && <p className="text-[12px] leading-relaxed text-faint">{preset.note}</p>}
            {NOT_READY[preset.id] && <p className="text-[12px] leading-relaxed text-fg">{NOT_READY[preset.id]}</p>}
            {catalog && <CatalogResult catalog={catalog} />}
            <div className="flex flex-wrap items-center justify-end gap-2">
              {preset.helpUrl && (
                <a href={preset.helpUrl} target="_blank" rel="noreferrer" className="mr-auto inline-flex items-center gap-1 text-[12px] text-muted underline underline-offset-2 hover:text-fg">
                  {preset.helpLabel} <ArrowUpRight className="size-3" />
                </a>
              )}
              {draft.provider !== 'ocrspace' && (
                <Button size="sm" onClick={() => void check()} loading={checking} disabled={!keyReady}>
                  <KeyRound /> Check key
                </Button>
              )}
              <Button size="sm" variant="primary" onClick={() => void save()} loading={saving} disabled={!keyReady}>
                Connect
              </Button>
            </div>
          </div>
        )}
      </div>

      {data && items.length > 0 && (
        <p className="flex items-start gap-1.5 px-1 text-[11.5px] leading-relaxed text-faint">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
          Connected models appear in the composer's model picker. Removing an API leaves chats that used it on the built-in model.
        </p>
      )}

      <ConfirmDialog
        open={Boolean(remove)}
        onClose={() => setRemove(null)}
        onConfirm={() => void removeConnection()}
        title="Remove this API?"
        description={remove ? `${remove.name} will be disconnected. Its models disappear from the picker; chats keep their history.` : ''}
        confirmLabel="Remove"
      />
      <ConfirmDialog
        open={signOut}
        onClose={() => setSignOut(false)}
        onConfirm={() => void disconnectChatGpt()}
        title="Sign out of ChatGPT?"
        description="The saved tokens are deleted from this computer. Chats that use a ChatGPT model ask you to choose another one."
        confirmLabel="Sign out"
      />
    </div>
  )
}
