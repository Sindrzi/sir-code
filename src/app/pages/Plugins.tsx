import { ArrowUpRight, Search } from 'lucide-react'
import { useDeferredValue, useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router'

import { CommandsView } from '../components/CommandsView'
import { McpView } from '../components/McpView'
import { QuickConnect } from '../components/QuickConnect'
import { OwnToolsView } from '../components/OwnToolsView'
import { SkillInstall } from '../components/SkillInstall'
import { SkillsView } from '../components/SkillsView'
import { Button, Dialog, Input } from '../components/ui'
import { byComputer, isPhone } from '../lib/platform'
import { noComputer } from '../lib/transport'
import { cx } from '../lib/cx'
import { desktop } from '../lib/desktop'
import { CONNECTORS, ITEMS, type Plugin } from '../lib/pluginCatalog'

const ALL_TABS = [
  { id: 'all', label: 'All' },
  { id: 'connectors', label: 'Connectors' },
  { id: 'skills', label: 'Skills' },
  { id: 'commands', label: 'Commands' },
  { id: 'mcp', label: 'MCP servers' },
  { id: 'own', label: 'Own tools' },
] as const
/** The computer alone decides which programs it starts; in the cloud there are none. */
const tabs = () => ALL_TABS.filter(({ id }) => (noComputer() ? id === 'skills' : id !== 'mcp' || !isPhone()))

function PluginMark({ item, large }: { item: Plugin; large?: boolean }) {
  return (
    <span
      className={cx('grid shrink-0 place-items-center rounded-tile', large ? 'size-11' : 'size-9')}
      style={{ background: `${item.color}18`, color: item.color }}
      aria-hidden
    >
      {item.iconUrl ? (
        <img
          src={item.iconUrl}
          alt=""
          loading="lazy"
          className={cx('object-contain', item.round ? 'size-full rounded-tile object-cover' : large ? 'size-6' : 'size-5')}
        />
      ) : item.Icon ? (
        <item.Icon className={large ? 'size-5' : 'size-4.5'} />
      ) : null}
    </span>
  )
}

const showTab = (tab: HTMLElement | null) => tab?.scrollIntoView({ block: 'nearest', inline: 'nearest' })

export function Plugins() {
  const [params] = useSearchParams()
  const [tab, setTab] = useState<(typeof ALL_TABS)[number]['id']>(() => tabs().find((entry) => entry.id === params.get('tab'))?.id ?? tabs()[0]!.id)
  const [installing, setInstalling] = useState<string | null>(null)
  const [searchText, setSearchText] = useState(() => params.get('q') ?? '')
  // The search palette opens this page with ?q=, also while it is already open.
  const linked = params.get('q')
  useEffect(() => {
    if (linked !== null) setSearchText(linked)
  }, [linked])
  const [selected, setSelected] = useState<Plugin | null>(null)
  const query = useDeferredValue(searchText.trim().toLowerCase())
  const items = ITEMS.filter(
    (item) =>
      (tab === 'all' || (tab === 'connectors' ? item.kind === 'connector' : item.kind === 'skill')) &&
      (!query ||
        `${item.name} ${item.id} ${item.description} ${item.provider} ${(item.tools ?? []).map((tool) => `${tool.name} ${tool.description} ${tool.source}`).join(' ')}`
          .toLowerCase()
          .includes(query)),
  )
  const counts = { all: ITEMS.length, connectors: CONNECTORS.length, skills: null, commands: null, mcp: null, own: null }

  return (
    <div className="scrollbar-thin h-full overflow-y-auto">
      <div className="mx-auto max-w-5xl px-6 py-10 md:px-10">
        <header>
          <h1 className="text-[28px] font-semibold tracking-tight">Plugins</h1>
          <p className="mt-1 max-w-2xl text-[13.5px] leading-relaxed text-muted">
            Connectors, skills, commands, MCP servers and tools of your own that extend what Sir Code can reach and do. Search the catalog or browse by kind.
          </p>
        </header>

        <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint" aria-hidden />
            <Input
              value={searchText}
              onChange={(event) => setSearchText(event.target.value)}
              placeholder="Search plugins"
              aria-label="Search plugins"
              className="h-10 pl-9 text-[13px]"
            />
          </div>
          <div role="tablist" aria-label="Plugin kinds" className="flex max-w-full shrink-0 overflow-x-auto rounded-control bg-surface-2 p-0.5">
            {tabs().map(({ id, label }) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                // On a phone the strip is wider than the screen.
                ref={tab === id ? showTab : undefined}
                onClick={() => setTab(id)}
                className={cx(
                  'flex h-8 shrink-0 items-center gap-1.5 rounded-[7px] px-3 text-[12.5px] font-medium transition-colors',
                  tab === id ? 'bg-surface text-fg shadow-card' : 'text-faint hover:text-muted',
                )}
              >
                {label}
                {counts[id] !== null && <span className={cx('tabular-nums', tab === id ? 'text-faint' : 'text-faint/70')}>{counts[id]}</span>}
              </button>
            ))}
          </div>
        </div>

        {tab === 'commands' && <CommandsView query={query} />}
        {tab === 'skills' && <SkillsView query={query} onInstall={setInstalling} />}

        {tab === 'commands' ? null : tab === 'mcp' ? (
          <McpView query={query} />
        ) : tab === 'own' ? (
          <OwnToolsView query={query} />
        ) : (
          <>
            <div className={cx('flex items-baseline justify-between gap-4', tab === 'skills' ? 'mt-10 border-t border-line pt-6' : 'mt-6')}>
              <h2 className="text-[13px] font-semibold uppercase tracking-[0.08em] text-faint">{tab === 'skills' ? 'Ready to install' : 'Popular'}</h2>
              <p className="text-[12px] text-faint" aria-live="polite">
                {items.length} {items.length === 1 ? 'plugin' : 'plugins'}
              </p>
            </div>

            {tab === 'connectors' && desktop()?.sync && (
              <p className="mt-3 rounded-card bg-surface px-4 py-3 text-[13px] leading-relaxed text-muted shadow-card">
                The same chats on all your computers, over Wi-Fi or in your own Google Drive, OneDrive, Nextcloud or S3 storage: set it up in{' '}
                <Link to="/settings?tab=sync" className="font-medium text-fg underline underline-offset-2">
                  Settings → Sync
                </Link>
                .
              </p>
            )}

            {items.length ? (
              <ul className="mt-3 grid auto-rows-fr gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {items.map((item) => (
                  <li key={`${item.kind}-${item.id}`}>
                    <button
                      type="button"
                      onClick={() => setSelected(item)}
                      className="group h-full w-full rounded-card border border-line/80 bg-surface p-4 text-left shadow-card transition-colors hover:border-line-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-line-strong"
                    >
                      <div className="flex items-start gap-3">
                        <PluginMark item={item} />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <h3 className="min-w-0 flex-1 truncate text-[13.5px] font-semibold">{item.name}</h3>
                            {item.builtIn && <span className="shrink-0 text-[11px] text-faint">Built-in</span>}
                          </div>
                          <p className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-muted">{item.description}</p>
                          <p className="mt-2 truncate text-[11px] text-faint">{item.provider}</p>
                        </div>
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="mt-10 rounded-card border border-dashed border-line px-6 py-12 text-center">
                <span className="mx-auto grid size-10 place-items-center rounded-tile bg-surface-2 text-faint">
                  <Search className="size-4" />
                </span>
                <p className="mt-3 text-[13.5px] font-medium">No plugins match “{searchText.trim()}”</p>
                <p className="mt-1 text-[12.5px] text-faint">Try a shorter word, or switch to All.</p>
              </div>
            )}

            {!noComputer() && (
              <p className="mt-8 border-t border-line pt-4 text-[11.5px] leading-relaxed text-faint">
                Roblox Studio and Blender connect from their own cards; the other connectors are set up in Settings → General → Connections. Computer Use is built in and needs no key; Browser Control is built in and needs the one-time browser extension load.
                Skills come from anthropics/skills and obra/superpowers on GitHub. Installing one saves its files to ~/.sircode/skills after you have seen
                them; nothing is run.
              </p>
            )}
          </>
        )}
      </div>

      <Dialog
        open={selected !== null}
        onClose={() => setSelected(null)}
        title={selected?.name ?? ''}
        description={selected?.provider}
        width={640}
        footer={
          <>
            <Button onClick={() => setSelected(null)}>Close</Button>
            {selected?.kind === 'skill' && selected.source && !byComputer() && (
              <Button
                variant="primary"
                onClick={() => {
                  setInstalling(selected.source!)
                  setSelected(null)
                }}
              >
                Install…
              </Button>
            )}
          </>
        }
      >
        {selected && (
          <div className="space-y-5">
            <div className="flex items-start gap-3">
              <PluginMark item={selected} large />
              <div className="min-w-0 flex-1">
                <p className="text-[13px] leading-relaxed text-muted">{selected.description}</p>
                <p className="mt-2 text-[11px] uppercase tracking-[0.06em] text-faint">{selected.bundle ? 'Package' : selected.kind}</p>
              </div>
            </div>

            {selected.tools && (
              <section>
                <h3 className="text-[12px] font-semibold uppercase tracking-[0.08em] text-faint">
                  Tools in this connector ({selected.tools.length})
                </h3>
                <ul className="mt-2 divide-y divide-line rounded-control border border-line">
                  {selected.tools.map((tool) => (
                    <li key={tool.name} className="px-3 py-2.5">
                      <div className="flex items-start gap-2">
                        <code className="min-w-0 flex-1 break-all text-[12px] font-medium text-fg">{tool.name}</code>
                        <span className="shrink-0 rounded-full bg-surface-2 px-1.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-[0.04em] text-faint">
                          {tool.source}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[11.5px] leading-relaxed text-muted">{tool.description}</p>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {selected.bundle && (
              <>
                <section>
                  <h3 className="text-[12px] font-semibold uppercase tracking-[0.08em] text-faint">Skills in this package</h3>
                  <ul className="mt-2 divide-y divide-line rounded-control border border-line">
                    {selected.bundle.skills.map((skill) => (
                      <li key={skill.name} className="px-3 py-2.5">
                        <p className="text-[12.5px] font-medium">{skill.name}</p>
                        <p className="mt-0.5 text-[11.5px] leading-relaxed text-muted">{skill.description}</p>
                      </li>
                    ))}
                  </ul>
                </section>

                <section>
                  <h3 className="text-[12px] font-semibold uppercase tracking-[0.08em] text-faint">Scripts inside the skills</h3>
                  <p className="mt-1 text-[11.5px] leading-relaxed text-faint">Saved with the skill and never run by installing it. The repository’s hooks are not installed.</p>
                  <ul className="mt-2 space-y-1.5">
                    {selected.bundle.code.map((entry) => (
                      <li key={entry} className="text-[11.5px] leading-relaxed text-muted">
                        <code className="rounded bg-surface-2 px-1.5 py-0.5 text-[11px] text-fg">{entry}</code>
                      </li>
                    ))}
                  </ul>
                </section>
              </>
            )}

            {selected.mcp ? (
              <QuickConnect
                key={selected.id}
                id={selected.mcp}
                name={selected.name}
                onOpenServers={() => {
                  setSelected(null)
                  setTab('mcp')
                }}
              />
            ) : selected.builtIn ? (
              selected.note ? (
                <p className="text-[11.5px] leading-relaxed text-faint">{selected.note}</p>
              ) : (
                <p className="text-[11.5px] leading-relaxed text-faint">
                  Built into Sir Code. These tools are available in every chat; mouse and keyboard input stays blocked until
                  <code className="mx-1 rounded bg-surface-2 px-1 py-0.5 text-[11px] text-fg">computer_use_mode</code>
                  is turned on, which also shows a notice on screen.
                </p>
              )
            ) : selected.source ? (
              <a
                href={selected.source}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-fg underline decoration-line-strong underline-offset-2 hover:decoration-fg"
              >
                View source on GitHub
                <ArrowUpRight className="size-3.5" />
              </a>
            ) : selected.kind === 'connector' ? (
              <p className="text-[11.5px] leading-relaxed text-faint">Connect it in Settings → General → Connections.</p>
            ) : (
              <p className="text-[11.5px] leading-relaxed text-faint">Built into Sir Code and available to the agent in every chat.</p>
            )}
          </div>
        )}
      </Dialog>
      <SkillInstall address={installing} onClose={() => setInstalling(null)} />
    </div>
  )
}
