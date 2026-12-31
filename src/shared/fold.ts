/**
 * Two texts that differ only in the case of their letters, or in how an accent
 * is encoded, fold to the same one. SQLite does this for ASCII only, so what is
 * compared inside the database is folded here first (or see worker/textMatch.ts).
 */
export const fold = (text: string): string => text.normalize('NFC').toLowerCase().replace(/ς/g, 'σ')
