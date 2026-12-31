export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('')
}

export function timeOfDay(ts: number): string {
  return new Date(ts).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
}

/** Which sidebar group a conversation belongs to, by its last activity. */
export function dayGroup(ts: number, now = Date.now()): 'Today' | 'Yesterday' | 'Previous 7 days' | 'Older' {
  // By the calendar: a day with a clock change is 23 or 25 hours long.
  const midnight = (daysAgo: number) => {
    const day = new Date(now)
    day.setHours(0, 0, 0, 0)
    day.setDate(day.getDate() - daysAgo)
    return day.getTime()
  }
  if (ts >= midnight(0)) return 'Today'
  if (ts >= midnight(1)) return 'Yesterday'
  if (ts >= midnight(7)) return 'Previous 7 days'
  return 'Older'
}

export const DAY_GROUPS = ['Today', 'Yesterday', 'Previous 7 days', 'Older'] as const

/** When something was last used: "2:05 PM" today, else "3 Dec", with the year when it is another. */
export function shortDay(ts: number, now = Date.now()): string {
  const [day, today] = [new Date(ts), new Date(now)]
  if (day.toDateString() === today.toDateString()) return timeOfDay(ts)
  return day.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(day.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }) })
}

/** "812", "1.2k", "128k", "1.2M". */
export function tokenCount(tokens: number): string {
  if (tokens < 1_000) return String(tokens)
  if (tokens < 999_500) return `${(tokens / 1_000).toFixed(tokens < 10_000 ? 1 : 0).replace(/\.0$/, '')}k`
  return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
}

/** "812 tokens", "12k tokens", "1.2M tokens". */
export function tokenLabel(tokens: number): string {
  return `${tokenCount(tokens)} ${tokens === 1 ? 'token' : 'tokens'}`
}

/** A dollar amount small enough to read: "<$0.0001", "$0.0021", "$1.30". */
export function costLabel(cost: number): string {
  if (!Number.isFinite(cost) || cost <= 0) return '$0'
  if (cost < 0.0001) return '<$0.0001'
  if (cost < 0.01) return `$${cost.toFixed(4)}`
  return `$${cost.toFixed(2)}`
}

/** "in 3h" / "in 25m": when the daily limit resets. */
export function untilLabel(ts: number, now = Date.now()): string {
  const minutes = Math.max(1, Math.round((ts - now) / 60_000))
  if (minutes < 60) return `in ${minutes}m`
  const hours = Math.round(minutes / 60)
  return `in ${hours}h`
}
