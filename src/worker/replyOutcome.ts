/**
 * Whether a reply that ended without finishing is worth keeping: it has answer
 * text, a step on its timeline, or a tool still in flight. Otherwise it is an
 * empty row and goes.
 */
export const keepStoppedReply = (text: string, steps: readonly { kind: string }[], pendingTools: number): boolean =>
  Boolean(text.trim()) || steps.length > 0 || pendingTools > 0
