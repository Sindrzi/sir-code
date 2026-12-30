// Runs one action of an own tool with example values and shows the real answer.

import { useEffect, useId, useRef, useState } from 'react'

import { actionsOf, secretsOf, visibleText, type OwnToolInfo } from '../../shared/ownTools'
import { cx } from '../lib/cx'
import { inputOf, testTool, type TestAnswer, type ToolProblem } from '../lib/ownTools'
import { codeBox, Heading, hostOf } from './OwnToolFacts'
import { showProblem } from './SecretCard'
import { Field } from './SecretForm'
import { Button, ConfirmDialog, Dialog, inputClass } from './ui'

export function OwnToolTest({ item, projectId, onClose, onEdit }: { item: OwnToolInfo; projectId: string; onClose: () => void; onEdit: () => void }) {
  const tool = item.tool!
  const actions = actionsOf(tool)
  const [name, setName] = useState(() => (actions.find((action) => action.reads) ?? actions[0]).name)
  const action = actions.find((entry) => entry.name === name) ?? actions[0]
  const [typed, setTyped] = useState<Record<string, string>>({})
  const [problem, setProblem] = useState<ToolProblem | null>(null)
  const [answer, setAnswer] = useState<TestAnswer | null>(null)
  const [running, setRunning] = useState<AbortController | null>(null)
  const [asking, setAsking] = useState<Record<string, unknown> | null>(null)
  const form = useRef<HTMLFormElement>(null)
  const id = useId()
  const secrets = secretsOf(tool)
  const current = useRef<AbortController | null>(null)
  useEffect(() => () => current.current?.abort(), [])

  const run = async (input: Record<string, unknown>) => {
    const controller = new AbortController()
    current.current = controller
    setAsking(null)
    setAnswer(null)
    setRunning(controller)
    const result = await testTool(projectId, { id: item.id, digest: item.digest, action: action.name, input }, controller.signal).catch((error: Error): TestAnswer => ({ error: controller.signal.aborted ? 'Stopped.' : error.message }))
    setRunning(null)
    setAnswer(result)
  }
  const submit = () => {
    if (running) return
    const read = inputOf(action.parameters, typed)
    setProblem('field' in read ? read : null)
    if ('field' in read) return showProblem(form.current)
    // A program was written to be run; a request may change what others see.
    if (tool.kind === 'api' && !action.reads) setAsking(read.input)
    else void run(read.input)
  }

  return (
    <>
      <Dialog
        open
        onClose={() => !asking && onClose()}
        title={`Test ${item.name}`}
        width={600}
        footer={
          <>
            <Button className="mr-auto" onClick={onEdit}>
              Edit
            </Button>
            <Button onClick={onClose}>Close</Button>
            {running ? (
              <Button onClick={() => running.abort()}>Stop</Button>
            ) : (
              <Button variant="primary" onClick={submit}>
                Test
              </Button>
            )}
          </>
        }
      >
        <form
          ref={form}
          noValidate
          autoComplete="off"
          className="space-y-3.5"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          {actions.length > 1 && (
            <Field label="Action" id={`${id}-action`}>
              <select id={`${id}-action`} value={action.name} onChange={(event) => (setName(event.target.value), setProblem(null), setAnswer(null))} className={cx(inputClass, 'pr-8')}>
                {actions.map((entry) => (
                  <option key={entry.name}>{entry.name}</option>
                ))}
              </select>
            </Field>
          )}
          {tool.kind === 'api' && <p className="text-[12.5px] leading-snug text-muted [overflow-wrap:anywhere]">{visibleText(action.description)}</p>}
          {action.parameters.map((entry) => {
            const at = `${id}-${entry.name}`
            const wrong = problem?.field === entry.name ? problem.text : undefined
            const shared = { id: at, value: typed[entry.name] ?? '', 'aria-invalid': Boolean(wrong), 'aria-describedby': `${at}-note`, onChange: (event: { target: { value: string } }) => setTyped({ ...typed, [entry.name]: event.target.value }) }
            const style = cx(inputClass, wrong && 'border-danger')
            return (
              <Field key={entry.name} label={entry.required ? entry.name : `${entry.name} (optional)`} id={at} hint={visibleText(entry.description) || undefined} problem={wrong}>
                {entry.type === 'boolean' ? (
                  <select {...shared} className={cx(style, 'pr-8')}>
                    <option value="">Not set</option>
                    <option value="true">Yes</option>
                    <option value="false">No</option>
                  </select>
                ) : entry.type === 'array' || entry.type === 'object' ? (
                  <textarea {...shared} rows={3} spellCheck={false} placeholder={entry.type === 'array' ? '["a", "b"]' : '{"a": 1}'} className={cx(style, 'block h-auto resize-y py-2 font-mono text-[12.5px]')} />
                ) : (
                  <input {...shared} inputMode={entry.type === 'string' ? undefined : 'decimal'} spellCheck={false} autoCapitalize="off" className={style} />
                )}
              </Field>
            )
          })}
          <p className="text-[12.5px] leading-snug text-muted [overflow-wrap:anywhere]">
            {tool.kind === 'api' ? `Test sends a real request to ${hostOf(tool.address)}${secrets.length ? ` with your secret ${secrets[0]}` : ''}.` : `Test runs the program on this computer${secrets.length ? ` and gives it ${secrets.join(', ')}` : ''}.`}
          </p>
          <div aria-live="polite">
            {running && <p className="text-[12.5px] text-faint">Waiting for the answer…</p>}
            {answer && (
              <section className="space-y-2">
                <Heading>{answer.error ? 'It did not work' : 'Answer'}</Heading>
                <pre className={cx(codeBox, 'scrollbar-thin max-h-80 overflow-auto', answer.error && 'text-danger')}>{visibleText(answer.error ?? answer.output ?? '')}</pre>
              </section>
            )}
          </div>
          <button type="submit" hidden />
        </form>
      </Dialog>
      <ConfirmDialog open={asking !== null} onClose={() => setAsking(null)} title={`Run ${action.name} for real?`} description="This action changes something at the service. A test is not a rehearsal." confirmLabel="Run it" onConfirm={() => asking && void run(asking)} />
    </>
  )
}
