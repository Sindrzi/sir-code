// Skills as the desktop service finds them and as the Plugins page and the
// slash menu show them.

export type SkillOrigin = 'built-in' | 'project' | 'user' | 'installed'

/** Where an installed skill came from (electron/skillPackages.mjs). */
export type SkillSource = {
  repo: string
  url: string
  commit: string
  ref: string
  root: string
  path: string
  licence: string
  installedAt: number
}

/** A SKILL.md folder on this computer (electron/skillFiles.mjs). */
export type FoundSkill = {
  id: string
  origin: Exclude<SkillOrigin, 'built-in'>
  name: string
  folder: string
  description: string
  /** `category:` of its front matter, as written. */
  category: string
  /** `keywords:` of its front matter, as written. */
  keywords: string
  /** Its author wants it started by the person only. */
  userOnly: boolean
  path: string
  chars: number
  /** Supporting files, relative to the skill's folder. */
  files: string[]
  source?: SkillSource
}

export type SkippedSkill = { path: string; reason: 'outside' | 'secret' | 'unreadable' | 'name' }

/** A skill as the app lists it. */
export type SkillInfo = {
  id: string
  name: string
  /** What the agent and the slash menu call it: the name, with a prefix when two would clash. */
  call: string
  description: string
  origin: SkillOrigin
  /** `skills/plan`: the category the agent finds it in. */
  category: string
  on: boolean
  note?: string
  userOnly: boolean
  path?: string
  chars: number
  files: string[]
  sections?: { id: string; title: string }[]
  source?: SkillSource
}

export type SkillList = {
  skills: SkillInfo[]
  skipped: SkippedSkill[]
  /** The folder whose project skills are listed, or null. */
  root: string | null
  home?: string
  offline?: boolean
  notOpen?: boolean
}

/** A skill in a package on GitHub, before the person decides. */
export type PackageSkill = {
  name: string
  description: string
  text: string
  files: string[]
  scripts: string[]
  bytes: number
  licence: string
  left: string[]
  problem?: string
  state: 'new' | 'same' | 'changed' | 'taken'
  edited?: boolean
  installed?: { commit: string; installedAt: number }
  changes?: { added: string[]; removed: string[]; changed: string[]; diff: string }
}

export type SkillPackage = {
  repo: string
  url: string
  commit: string
  ref: string
  path: string
  licence: string
  /** Installed from here before, and no longer in the package. */
  gone: string[]
  skills: PackageSkill[]
}

/** The address an installed skill's package is looked up at again, for updates. */
export const sourceAddress = (source: Pick<SkillSource, 'url' | 'ref' | 'root'>): string =>
  source.ref || source.root ? `${source.url}/tree/${source.ref || 'HEAD'}${source.root ? `/${source.root}` : ''}` : source.url
