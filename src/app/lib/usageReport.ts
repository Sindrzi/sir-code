import type { PlanLimit, PlanLimits } from '../../shared/usageTypes'

/** From here on a limit is worth a word in the meter. */
const NEAR_LIMIT = 80

/** The fullest limit once it passes 80%, or null. */
export function hottestLimit(plan: PlanLimits): PlanLimit | null {
  const [first] = [...(plan?.limits ?? [])].sort((a, b) => b.percent - a.percent)
  return first && first.percent >= NEAR_LIMIT ? first : null
}

/** Where today, this week and this month began, by the person's own clock and calendar. */
export function periodStarts(now = new Date(), language = typeof navigator === 'undefined' ? 'en-GB' : navigator.language) {
  const midnight = (back: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - back).getTime()
  let first = 1
  try {
    const locale = new Intl.Locale(language) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } }
    first = (locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay ?? 1
  } catch {
    /* Monday */
  }
  return { day: midnight(0), week: midnight((now.getDay() - (first % 7) + 7) % 7), month: new Date(now.getFullYear(), now.getMonth(), 1).getTime() }
}

/** "resets at 14:30", "resets Mon, Dec 28, 01:00": in the person's own time zone. */
export function resetLabel(at: number, now = Date.now()): string {
  if (at <= now) return 'resetting now'
  const time = new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  if (new Date(at).toDateString() === new Date(now).toDateString()) return `resets at ${time}`
  return `resets ${new Date(at).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}, ${time}`
}

export const shareLabel = (percent: number) => (percent > 0 && percent < 1 ? '<1%' : `${Math.round(percent)}%`)
