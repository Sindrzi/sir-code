// "Does this column hold these words", ignoring case in every alphabet. SQLite's
// LIKE and lower() only know ASCII, and D1 takes a LIKE pattern of 50 bytes at
// most, so the other capitals of what is looked for are replaced first and the
// match is made with instr. The rows stay in the database.

import { fold } from '../shared/fold'

export function holds(column: string, needle: string): { sql: string; values: string[] } {
  const wanted = fold(needle)
  let text = column
  for (const letter of new Set(wanted)) {
    if (letter.codePointAt(0)! < 128) continue
    const others = [letter.toUpperCase(), ...(letter === 'σ' ? ['ς'] : [])]
    for (const other of others) {
      if (other === letter || [...other].length !== 1) continue
      text = `replace(${text}, char(${other.codePointAt(0)}), char(${letter.codePointAt(0)}))`
    }
  }
  // Text copied from a file name may keep its accents apart from their letters.
  const values = [...new Set([wanted, wanted.normalize('NFD')])]
  return { sql: `(${values.map(() => `instr(lower(${text}), ?) > 0`).join(' OR ')})`, values }
}
