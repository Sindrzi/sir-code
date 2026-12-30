// Writes variables into the text of a .env file, leaving the rest as it is.

/** A value as the usual .env readers take it back, or null when none of their quotes can hold it. */
export function envValue(value) {
  if (/^[\w./:@%+=,-]+$/.test(value)) return value
  if (value.includes('\r')) return null
  if (!value.includes("'")) return `'${value}'`
  if (!/["\\$`]/.test(value)) return `"${value}"`
  return value.includes('`') ? null : `\`${value}\``
}

/** The text with each variable set once: in its old line, or in a new one at the end. */
export function withVariables(text, variables) {
  const eol = /\r\n/.test(text) ? '\r\n' : '\n'
  let result = text
  for (const [name, value] of Object.entries(variables)) {
    const line = new RegExp(`^([ \\t]*(?:export[ \\t]+)?)${name}[ \\t]*=[ \\t]*(?:'[^']*'|"(?:\\\\"|[^"])*"|\`[^\`]*\`|[^\\r\\n]*)[^\\r\\n]*`, 'gm')
    let found = false
    result = result.replace(line, (_, lead) => {
      found = true
      return `${lead}${name}=${value}`
    })
    if (!found) result += `${result && !result.endsWith('\n') ? eol : ''}${name}=${value}${eol}`
  }
  return result
}
