import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import path from 'node:path'

// Text on what it stands on, in both themes. WCAG AA asks for 4.5:1.
const css = readFileSync(path.join(import.meta.dir, '../src/styles.css'), 'utf8')
const block = (start: string) => {
  const at = css.indexOf(start)
  return Object.fromEntries([...css.slice(at, css.indexOf('\n}', at)).matchAll(/--color-([\w-]+):\s*(#[0-9a-f]{6})/g)].map(([, name, hex]) => [name!, hex!]))
}
const light = block('@theme {')
const themes = { light, dark: { ...light, ...block("html[data-theme='dark'] {") } }

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}
const contrast = (a: string, b: string) => {
  const [dark, bright] = [luminance(a), luminance(b)].sort((x, y) => x - y)
  return (bright! + 0.05) / (dark! + 0.05)
}

const pairs: [string, string[]][] = [
  ['fg', ['bg', 'surface', 'surface-2']],
  ['muted', ['bg', 'surface', 'surface-2']],
  ['faint', ['bg', 'surface', 'surface-2']],
  ['accent', ['bg', 'surface', 'accent-soft']],
  ['success', ['surface', 'success-soft']],
  ['warning', ['bg', 'surface', 'warning-soft']],
  ['danger', ['bg', 'surface', 'danger-soft']],
  ['info', ['surface', 'info-soft']],
  // Danger buttons and toasts.
  ['#ffffff', ['danger-solid', 'danger-solid-hover']],
]

for (const [theme, colors] of Object.entries(themes)) {
  test(`text is readable in the ${theme} theme`, () => {
    const low = pairs.flatMap(([text, grounds]) =>
      grounds.map((ground) => `${text} on ${ground}: ${contrast(colors[text] ?? text, colors[ground]!).toFixed(2)}`).filter((line) => Number(line.split(': ')[1]) < 4.5),
    )
    expect(low).toEqual([])
  })
}
