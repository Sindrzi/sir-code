export const SKIPPED: ReadonlySet<string>
export function safeName(name: unknown): string
export function fuzzyScore(query: string, name: string, path?: string): number
export function isSecret(file: string): boolean
export function holdsPrivateKey(text: string): boolean
