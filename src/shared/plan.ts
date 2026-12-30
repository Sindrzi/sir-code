// The plan inside a present_plan call: read by the Worker when the model
// presents it, and by the app when it draws the saved call as a file.

/** A tool call's input as an object; it may still be the model's JSON text. Null when it is neither. */
export function inputRecord(input: unknown): Record<string, unknown> | null {
  let value = input
  if (typeof value === 'string') {
    if (!value.trim()) return {}
    try {
      value = JSON.parse(value)
    } catch {
      return null
    }
  }
  if (value === undefined || value === null) return {}
  return typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

/** The plan in a present_plan call, or null when there is none to show. */
export function parsePlan(input: unknown): { title: string; plan: string } | null {
  const record = inputRecord(input)
  const plan = typeof record?.plan === 'string' ? record.plan.trim() : ''
  if (!plan) return null
  const given = typeof record?.title === 'string' ? record.title : ''
  const heading = /^#{1,6}\s+(.+)$/m.exec(plan)?.[1].replace(/[*_`#]/g, '') ?? ''
  const title = (given.trim() || heading).replace(/\s+/g, ' ').trim().slice(0, 120)
  return { title: title || 'Plan', plan }
}
