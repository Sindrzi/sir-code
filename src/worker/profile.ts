import { EMPTY_PROFILE, PROFILE_QUESTIONS, type Profile, type ProfileChanges, type ProfilePage } from '../shared/profile'
import { now } from './db'

type Row = { data: string; picture: string; asked_at: number }

function profileOf(data: string | undefined): Profile {
  try {
    return { ...EMPTY_PROFILE, ...(JSON.parse(data || '{}') as Partial<Profile>) }
  } catch {
    return { ...EMPTY_PROFILE }
  }
}

/** The profile, and whether the first-start questions are over. */
export async function loadProfile(db: D1Database, owner: string): Promise<{ page: ProfilePage; asked: boolean }> {
  const row = await db.prepare(`SELECT data, picture, asked_at FROM user_profiles WHERE owner_sub = ?`).bind(owner).first<Row>()
  return { page: { ...profileOf(row?.data), picture: row?.picture ?? '' }, asked: Boolean(row?.asked_at) }
}

/** Changes only what is given, in one step, so two saves at once keep both. */
export async function saveProfile(db: D1Database, owner: string, { picture, done, ...changes }: ProfileChanges): Promise<ProfilePage> {
  const at = now()
  await db
    .prepare(
      `INSERT INTO user_profiles (owner_sub, data, picture, asked_at, updated_at) VALUES (?1, ?2, COALESCE(?3, ''), ?4, ?5)
       ON CONFLICT(owner_sub) DO UPDATE SET data = json_patch(data, excluded.data), picture = COALESCE(?3, picture),
         asked_at = CASE WHEN asked_at > 0 THEN asked_at ELSE excluded.asked_at END, updated_at = excluded.updated_at`,
    )
    .bind(owner, JSON.stringify(changes), picture ?? null, done ? at : 0, at)
    .run()
  return (await loadProfile(db, owner)).page
}

/** What the model reads about the person; '' when they gave nothing or keep it to themselves. */
export async function profileForModel(db: D1Database, owner: string): Promise<string> {
  const row = await db.prepare(`SELECT data FROM user_profiles WHERE owner_sub = ?`).bind(owner).first<Pick<Row, 'data'>>()
  return profileText(profileOf(row?.data))
}

export function profileText(profile: Profile): string {
  if (!profile.shared) return ''
  return PROFILE_QUESTIONS.flatMap((question) => {
    const value = profile[question.id]
    const text = Array.isArray(value) ? value.join(', ') : value.replace(/\n+/g, '\n  ')
    const label = question.id === 'nickname' ? 'Wants to be called' : question.label
    return text ? [`- ${label}: ${text}`] : []
  }).join('\n')
}
