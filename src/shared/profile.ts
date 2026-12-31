// Who the person is, in their own words: asked once at the first start, edited
// in Settings → Profile, and read by the model unless they turn that off.

export type Profile = {
  /** Kept whole; the app shows shortName(). */
  fullName: string
  nickname: string
  /** What they do, enjoy and want: ready-made answers and their own. */
  work: string[]
  hobbies: string[]
  uses: string[]
  experience: string[]
  style: string[]
  about: string
  /** The model gets the profile, except the picture. */
  shared: boolean
}

export type ProfilePage = Profile & { picture: string }
/** What a save may carry; only what is there changes. `done` ends the first-start questions. */
export type ProfileChanges = Partial<ProfilePage> & { done?: boolean }

export const EMPTY_PROFILE: Profile = { fullName: '', nickname: '', work: [], hobbies: [], uses: [], experience: [], style: [], about: '', shared: true }

export const MAX_NAME = 80
export const MAX_ANSWER = 80
export const MAX_ANSWERS = 20
export const MAX_ABOUT = 1_000
/** Characters of the picture's data URL. The app sends a small square, far below this. */
export const MAX_PICTURE = 400_000

type TextId = 'fullName' | 'nickname' | 'about'
type ListId = 'work' | 'hobbies' | 'uses' | 'experience' | 'style'
export type ProfileQuestion = { title: string; label: string; hint: string } & (
  | { id: TextId; kind: 'line' | 'text'; placeholder: string; max: number }
  | { id: ListId; kind: 'one' | 'many'; options: string[]; /** The box for an answer of their own. */ own?: string }
)

/** The questions of the first start, in order. Settings shows the same ones. */
export const PROFILE_QUESTIONS: ProfileQuestion[] = [
  { id: 'fullName', kind: 'line', title: 'What is your name?', label: 'First and last name', hint: 'Kept whole. The app shows only the first letter of your last name.', placeholder: 'Jan Kowalski', max: MAX_NAME },
  { id: 'nickname', kind: 'line', title: 'What should I call you?', label: 'Nickname', hint: 'A nickname, or whatever you like to be called.', placeholder: 'Nickname', max: MAX_NAME },
  {
    id: 'work',
    kind: 'many',
    title: 'What do you do?',
    label: 'What you do',
    hint: 'Pick any, or add your own.',
    options: ['School', 'University', 'Software', 'Design', 'Games', 'Science', 'Teaching', 'Business', 'Marketing', 'Looking for work'],
    own: 'Something else',
  },
  {
    id: 'hobbies',
    kind: 'many',
    title: 'What do you enjoy?',
    label: 'Hobbies',
    hint: 'It helps with examples and ideas you will like.',
    options: ['Gaming', 'Music', 'Drawing', 'Film and series', 'Reading', 'Sport', 'Cooking', 'Travel', 'Photography', '3D and animation', 'Electronics', 'Nature'],
    own: 'Another hobby',
  },
  {
    id: 'uses',
    kind: 'many',
    title: 'What do you want to do with Sir Code?',
    label: 'What you use Sir Code for',
    hint: 'Pick any, or add your own.',
    options: ['Build apps', 'Build websites', 'Make games', 'Fix bugs', 'Learn to code', 'Automate things', 'Write texts', 'Make pictures', 'Research'],
    own: 'Something else',
  },
  {
    id: 'experience',
    kind: 'one',
    title: 'How much have you coded?',
    label: 'Coding experience',
    hint: 'So explanations are neither too basic nor too hard.',
    options: ['Never', 'A little', 'Comfortable', 'It is my job'],
  },
  {
    id: 'style',
    kind: 'many',
    title: 'How do you like your answers?',
    label: 'How answers should be',
    hint: 'Your instructions in Settings can say more.',
    options: ['Short', 'Detailed', 'Step by step', 'Plain words', 'With examples', 'Friendly', 'Formal', 'Explain why'],
    own: 'Another wish',
  },
  { id: 'about', kind: 'text', title: 'Anything else I should know?', label: 'Anything else', hint: 'Your computer, projects you work on, things to avoid.', placeholder: 'I use Windows 11 and make games in Roblox Studio.', max: MAX_ABOUT },
]

/** "Jan Maria Kowalski" is shown as "Jan K". */
export function shortName(fullName: string): string {
  const words = fullName.trim().split(/\s+/).filter(Boolean)
  if (words.length < 2) return words[0] ?? ''
  return `${words[0]} ${[...words.at(-1)!][0].toLocaleUpperCase()}`
}

/** What the app calls the person: the nickname, else the first name, else ''. */
export const callName = (profile: Pick<Profile, 'fullName' | 'nickname'>) => profile.nickname || (profile.fullName.trim().split(/\s+/)[0] ?? '')

const oneLine = (text: string) => text.replace(/[\s\p{Cc}]+/gu, ' ').trim()

/** Trimmed, without doubles or empty ones. */
export function cleanAnswers(answers: string[]): string[] {
  const seen = new Set<string>()
  return answers.map(oneLine).filter((answer) => {
    const key = answer.toLocaleLowerCase()
    if (!answer || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** Checks what a save brought. */
export function readProfileChanges(input: unknown): { changes: ProfileChanges } | { error: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'Nothing to update.' }
  const given = input as Record<string, unknown>
  const changes: ProfileChanges = {}
  for (const question of PROFILE_QUESTIONS) {
    const value = given[question.id]
    if (value === undefined) continue
    if (question.kind === 'line' || question.kind === 'text') {
      if (typeof value !== 'string') return { error: `${question.label} must be text.` }
      const text = question.kind === 'line' ? oneLine(value) : value.replace(/\r\n?/g, '\n').trim()
      if (text.length > question.max) return { error: `${question.label} can be up to ${question.max} characters.` }
      changes[question.id] = text
    } else {
      if (!Array.isArray(value) || !value.every((answer) => typeof answer === 'string')) return { error: `${question.label} must be a list of texts.` }
      const answers = cleanAnswers(value)
      const most = question.kind === 'one' ? 1 : MAX_ANSWERS
      if (answers.length > most) return { error: `${question.label} takes up to ${most} answer${most === 1 ? '' : 's'}.` }
      if (answers.some((answer) => answer.length > MAX_ANSWER)) return { error: `An answer can be up to ${MAX_ANSWER} characters.` }
      changes[question.id as ListId] = answers
    }
  }
  if (given.shared !== undefined) {
    if (typeof given.shared !== 'boolean') return { error: 'shared must be true or false.' }
    changes.shared = given.shared
  }
  if (given.picture !== undefined) {
    const picture = given.picture
    if (typeof picture !== 'string' || (picture && !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(picture))) return { error: 'The picture must be a PNG, JPEG or WebP.' }
    if (picture.length > MAX_PICTURE) return { error: 'This picture is too large.' }
    changes.picture = picture
  }
  if (given.done === true) changes.done = true
  return Object.keys(changes).length ? { changes } : { error: 'Nothing to update.' }
}
