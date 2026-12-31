// The person's local clock and approximate place, added to every system
// prompt. The browser supplies the clock and timezone; Cloudflare supplies an
// IP-based location when the app is deployed. That location is city-level at
// best, never a street address, so the prompt says so plainly.

type ClientSituation = {
  now?: unknown
  timezone?: unknown
  locale?: unknown
  languages?: unknown
  platform?: unknown
}

type NetworkSituation = {
  city?: unknown
  region?: unknown
  regionCode?: unknown
  country?: unknown
  postalCode?: unknown
  latitude?: unknown
  longitude?: unknown
  timezone?: unknown
}

const clean = (value: unknown, max: number) =>
  typeof value === 'string'
    ? value
        .replace(/[\u0000-\u001f\u007f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, max)
    : ''

const asLanguage = (value: unknown) => {
  const text = clean(value, 35).replace(/_/g, '-')
  return /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(text) ? text : ''
}

const asTimeZone = (value: unknown) => {
  const zone = clean(value, 60)
  if (!zone) return ''
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone }).format()
    return zone
  } catch {
    return ''
  }
}

const countryName = (code: string, locale: string) => {
  if (!code) return ''
  try {
    return new Intl.DisplayNames([locale], { type: 'region' }).of(code) ?? code
  } catch {
    return code
  }
}

const countryFromLocale = (locale: string) => {
  try {
    return new Intl.Locale(locale).region ?? ''
  } catch {
    return ''
  }
}

const firstLanguage = (acceptLanguage: string) => {
  const first = acceptLanguage.split(',')[0]?.split(';')[0]?.trim() ?? ''
  return asLanguage(first)
}

/** `shareLocation: false` leaves out everything that says where the person is; `model` names who answers. */
export type SituationOptions = { shareLocation?: boolean; model?: string }

export function situationPrompt(client: unknown, network: unknown, acceptLanguage = '', { shareLocation = true, model = '' }: SituationOptions = {}): string {
  const sent = client && typeof client === 'object' ? (client as ClientSituation) : {}
  const cf = network && typeof network === 'object' ? (network as NetworkSituation) : {}

  const timeZone = asTimeZone(sent.timezone) || asTimeZone(cf.timezone) || 'UTC'
  const parsed = typeof sent.now === 'string' ? Date.parse(sent.now) : Number.NaN
  const at = new Date(Number.isFinite(parsed) ? parsed : Date.now())

  const locale = asLanguage(sent.locale) || firstLanguage(acceptLanguage) || 'en-US'
  const languages = Array.isArray(sent.languages)
    ? sent.languages
        .map(asLanguage)
        .filter(Boolean)
        .slice(0, 4)
    : []

  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'long',
    hourCycle: 'h23',
  }).formatToParts(at)
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value ?? ''
  const year = part('year')
  const month = part('month')
  const day = part('day')
  const hour = part('hour')
  const minute = part('minute')
  const second = part('second')
  const weekday = part('weekday')
  const monthName = new Intl.DateTimeFormat('en-US', { timeZone, month: 'long' }).format(at)
  const offset =
    new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' })
      .formatToParts(at)
      .find((item) => item.type === 'timeZoneName')?.value ?? ''

  const countryCode = clean(cf.country, 2).toUpperCase()
  const localeCountry = countryFromLocale(locale)
  const country = countryName(countryCode || localeCountry, locale)
  const city = clean(cf.city, 80)
  const region = clean(cf.region, 80)
  const regionCode = clean(cf.regionCode, 8)
  const postal = clean(cf.postalCode, 16)
  const latitude = Number(cf.latitude)
  const longitude = Number(cf.longitude)
  const coordinates =
    Number.isFinite(latitude) && Number.isFinite(longitude) && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180
      ? `${latitude.toFixed(4)}, ${longitude.toFixed(4)}`
      : ''

  const who = clean(model, 200)
  const lines = [
    ...(who ? [`- You are the model ${who}. Say so when asked which model you are.`] : []),
    `- Local date and time: ${year}-${month}-${day} ${hour}:${minute}:${second} (${weekday}); year ${year}, month ${month} (${monthName}), day ${day}, hour ${hour}, minute ${minute}, second ${second}.`,
    // The name of a zone and the region of a locale say where the person is.
    shareLocation ? `- Time zone: ${timeZone}${offset ? ` (${offset})` : ''}.` : `- Offset from UTC: ${offset || 'GMT'}.`,
    shareLocation ? `- Locale: ${locale}${languages.length ? `; browser languages: ${languages.join(', ')}` : ''}.` : `- Language: ${[...new Set([locale, ...languages].map((tag) => tag.split('-')[0]))].join(', ')}.`,
  ]
  const platform = clean(sent.platform, 80)
  if (platform) lines.push(`- Platform: ${platform}.`)

  if (!shareLocation) {
    lines.push('- The person turned off sharing their location. Do not guess it; ask when a task needs it.')
  } else if (city || region || countryCode || postal || coordinates) {
    const place = [
      country ? `${country}${countryCode ? ` (${countryCode})` : ''}` : '',
      region ? `${region}${regionCode ? ` (${regionCode})` : ''}` : '',
      city,
    ]
      .filter(Boolean)
      .join(', ')
    const extras = [postal ? `postal code ${postal}` : '', coordinates].filter(Boolean).join('; ')
    lines.push(
      `- Approximate location from the network (IP-based, not GPS and not a street address): ${place || 'unknown'}${extras ? `; ${extras}` : ''}.`,
    )
  } else if (country) {
    lines.push(`- Approximate location from the browser locale: ${country}. No IP-based city or region was available.`)
  }

  return [
    '# Current context',
    "This is what was true when the person sent this message. Treat it as current even if the conversation is old, and use it naturally when it matters without reciting it. Do not present the approximate location as a precise address; if a saved fact gives a more exact place, prefer that fact.",
    '',
    ...lines,
  ].join('\n')
}
