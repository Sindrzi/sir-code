/** What the computer and the account call this phone in their lists. */
export function phoneName(agent: string): string {
  if (/iPhone/.test(agent)) return 'iPhone'
  if (/iPad/.test(agent)) return 'iPad'
  // "K" is what a browser says instead of the model.
  const model = /Android [^;)]*; ([^;)]+)/.exec(agent)?.[1].replace(/ Build\/.*/, '').trim()
  return model && model !== 'K' && model !== 'wv' ? model.slice(0, 60) : /Android/.test(agent) ? 'Android phone' : 'Phone'
}
