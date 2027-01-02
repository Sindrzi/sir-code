/** What a file says about itself besides its name and size. Times are those of the person's computer, "2026-05-01 14:03". */
export type FileFacts = {
  /** In pixels, the way it is shown: a photo or film that is stored turned counts as turned. */
  width?: number
  height?: number
  durationMs?: number
  /** When the photo or film was taken, as the camera wrote it. */
  taken?: string
  modified?: string
}

/** 0:42, 12:05 or 1:02:05; what is shorter than ten seconds keeps a tenth. */
export function durationText(ms: number): string {
  if (ms < 9_950) return `${(ms / 1000).toFixed(1)} s`
  const seconds = Math.round(ms / 1000)
  const two = (value: number) => String(value).padStart(2, '0')
  const minutes = Math.floor(seconds / 60)
  return minutes < 60 ? `${minutes}:${two(seconds % 60)}` : `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${two(seconds % 60)}`
}

/** The size on screen and the length, for a chip. */
export const shortFacts = ({ width, height, durationMs }: FileFacts = {}): string[] => [
  ...(width && height ? [`${width}×${height}`] : []),
  ...(durationMs ? [durationText(durationMs)] : []),
]

/** Everything known, for the model. */
export const factsText = (facts: FileFacts = {}): string =>
  [
    ...(facts.width && facts.height ? [`${facts.width}×${facts.height} px`] : []),
    ...(facts.durationMs ? [`${durationText(facts.durationMs)} long`] : []),
    ...(facts.taken ? [`taken ${facts.taken}`] : []),
    ...(facts.modified ? [`last changed ${facts.modified}`] : []),
  ].join(', ')
