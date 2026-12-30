// The setup steps of a connector that is an MCP server, and its Connect button.

import { useState } from 'react'

import { computerOs, QUICK_MCP } from '../lib/quickMcp'
import { useMcp, useSaveMcp, useTestMcp } from '../lib/mcp'
import { isPhone, ON_COMPUTER } from '../lib/platform'
import { Button, Input, useToast } from './ui'

export function QuickConnect({ id, name, onOpenServers }: { id: keyof typeof QUICK_MCP; name: string; onOpenServers: () => void }) {
  const toast = useToast()
  const list = useMcp('')
  const save = useSaveMcp()
  const test = useTestMcp('')
  const os = computerOs(navigator.userAgent)
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries((QUICK_MCP[id].fields ?? []).map((field) => [field.env, field.initial ?? ''])))
  const fields = QUICK_MCP[id].fields ?? []
  const filled = fields.every((field) => field.optional || values[field.env]?.trim())
  const settings = QUICK_MCP[id].settings(os, Object.fromEntries(fields.map((field) => [field.env, values[field.env]?.trim() ?? ''])))
  const added = list.data?.servers.find((server) => server.source === 'user' && server.name === id)
  const busy = save.isPending || test.isPending
  const failure = save.error?.message ?? test.data?.error ?? test.error?.message

  const connect = () =>
    save.mutate(
      { name: id, settings: settings! },
      {
        onSuccess: (saved) =>
          test.mutate(saved.id, { onSuccess: (result) => result.state === 'ready' && toast(`${name} is connected: ${result.tools ?? 0} tools`) }),
      },
    )

  return (
    <section className="space-y-3">
      <ol className="list-decimal space-y-1.5 pl-5 text-[12.5px] leading-relaxed text-muted">
        {QUICK_MCP[id].steps(os).map((step) => (
          <li key={step} className="break-words">
            {step}
          </li>
        ))}
      </ol>
      {!isPhone() &&
        !added &&
        fields.map((field) => (
          <label key={field.env} className="block">
            <span className="text-[12.5px] font-medium">{field.label}</span>
            <Input
              type={field.secret ? 'password' : 'text'}
              value={values[field.env] ?? ''}
              onChange={(event) => setValues((old) => ({ ...old, [field.env]: event.target.value }))}
              spellCheck={false}
              autoComplete="off"
              className="mt-1.5 font-mono text-[12.5px]"
            />
          </label>
        ))}
      {isPhone() ? (
        <p className="text-[12px] text-faint">{ON_COMPUTER}</p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {added ? (
            <>
              <Button loading={test.isPending} onClick={() => test.mutate(added.id)}>
                Test again
              </Button>
              <Button onClick={onOpenServers}>Open MCP servers</Button>
              <span className="text-[12px] text-faint">{added.state === 'ready' ? `Connected · ${added.tools.length} tools` : 'Added'}</span>
            </>
          ) : (
            <Button variant="primary" loading={busy} disabled={!settings || !list.data || !filled} onClick={connect}>
              Connect
            </Button>
          )}
        </div>
      )}
      {!isPhone() && !list.data && list.error && <p className="text-[12px] text-danger">{list.error.message}</p>}
      {failure && (
        <p role="alert" className="whitespace-pre-line break-words text-[12px] leading-relaxed text-danger">
          {failure}
        </p>
      )}
    </section>
  )
}
