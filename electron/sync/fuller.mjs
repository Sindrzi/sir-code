// Which of two versions of a chat holds more. Apart from engine.mjs, because
// the app in a phone uses it too and has nothing of Node.

/** A chat as it travels, in its parts: a line about it, then its file. */
export function partsOf(given) {
  const text = typeof given === 'string' ? given : new TextDecoder().decode(given)
  const end = text.indexOf('\n')
  return { more: JSON.parse(text.slice(0, end)), file: JSON.parse(text.slice(end + 1)) }
}
const wordsOf = (message) => `${message.role}\n${String(message.content).replace(/\]\(attachment:[^)]*\)/g, ']')}\n${message.activity?.length ?? 0}`

/** The version that holds all that the other has: 'here', 'there' or null. */
export function fuller(here, there) {
  const [a, b] = [partsOf(here).file, partsOf(there).file]
  const has = (all) => new Map(all.messages.map((message) => [message.id, wordsOf(message)]))
  const [ours, theirs] = [has(a), has(b)]
  const holds = (big, small) => [...small].every(([id, words]) => big.get(id) === words)
  const [weHold, theyHold] = [holds(ours, theirs), holds(theirs, ours)]
  if (weHold && theyHold) return a.chat.updatedAt >= b.chat.updatedAt ? 'here' : 'there'
  return weHold ? 'here' : theyHold ? 'there' : null
}
