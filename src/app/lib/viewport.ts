// Test sizes for the sidebar's preview and browser: a page laid out at a real
// viewport size, so media queries behave as they would on the device.

export type ViewportPreset = 'fill' | '9:16' | '16:9' | '3:4' | 'custom'

export type Viewport = { preset: ViewportPreset; width: number; height: number }

export const VIEWPORT_SIZES: Record<'9:16' | '16:9' | '3:4', { width: number; height: number }> = {
  '9:16': { width: 360, height: 640 },
  '16:9': { width: 960, height: 540 },
  '3:4': { width: 600, height: 800 },
}

export const VIEWPORT_OPTIONS: { id: ViewportPreset; label: string }[] = [
  { id: 'fill', label: 'Fill panel' },
  { id: '9:16', label: '9:16 · 360×640' },
  { id: '16:9', label: '16:9 · 960×540' },
  { id: '3:4', label: '3:4 · 600×800' },
  { id: 'custom', label: 'Custom size' },
]

const DEFAULT: Viewport = { preset: 'fill', width: 390, height: 844 }

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, Math.round(value)))

export function viewportSize(value: Viewport): { width: number; height: number } | null {
  if (value.preset === 'fill') return null
  if (value.preset === 'custom') return { width: clamp(value.width, 160, 3840), height: clamp(value.height, 160, 2160) }
  return VIEWPORT_SIZES[value.preset]
}

export function readViewport(key: string): Viewport {
  if (typeof window === 'undefined') return DEFAULT
  try {
    const stored = JSON.parse(window.localStorage.getItem(`sircode.viewport.${key}`) ?? '{}') as Partial<Viewport>
    const preset = VIEWPORT_OPTIONS.some((option) => option.id === stored.preset) ? (stored.preset as ViewportPreset) : DEFAULT.preset
    return {
      preset,
      width: clamp(Number(stored.width) || DEFAULT.width, 160, 3840),
      height: clamp(Number(stored.height) || DEFAULT.height, 160, 2160),
    }
  } catch {
    return DEFAULT
  }
}

export function writeViewport(key: string, value: Viewport) {
  try {
    window.localStorage.setItem(`sircode.viewport.${key}`, JSON.stringify(value))
  } catch {
    /* the choice still applies for this session */
  }
}

export const viewportLabel = (value: Viewport) => {
  const size = viewportSize(value)
  return size ? `${size.width}×${size.height}` : 'Fill'
}
