// A pressed key as Electron names a shortcut ("Control+Alt+P"), and how to show one.

export interface PressedKey {
  key: string
  code: string
  keyCode: number
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  metaKey: boolean
}

const NAMED: Record<string, string> = {
  ' ': 'Space', Tab: 'Tab', Enter: 'Return', Backspace: 'Backspace', Delete: 'Delete', Insert: 'Insert', Home: 'Home', End: 'End',
  PageUp: 'PageUp', PageDown: 'PageDown', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', PrintScreen: 'PrintScreen',
}
const SIGNS: Record<number, string> = { 186: ';', 187: '=', 188: ',', 189: '-', 190: '.', 191: '/', 192: '`', 219: '[', 220: '\\', 221: ']', 222: "'" }

// The key code follows the keyboard's layout and, unlike `key`, stays the letter
// while Option or AltGr is held.
const mainKey = ({ key, code, keyCode }: PressedKey) =>
  /^F([1-9]|1\d|2[0-4])$/.test(key) ? key
  : NAMED[key] ?? (code === 'Space' ? 'Space'
  : (keyCode >= 48 && keyCode <= 57) || (keyCode >= 65 && keyCode <= 90) ? String.fromCharCode(keyCode)
  : SIGNS[keyCode])

const MODIFIERS = ['Control', 'Shift', 'Alt', 'AltGraph', 'Meta', 'OS']
const EDITING = 'ACVXZSY'

/** The shortcut that was pressed; null while only modifiers are held, or why it cannot be one. */
export function shortcutOf(event: PressedKey, mac: boolean): { shortcut: string } | { problem: string } | null {
  if (MODIFIERS.includes(event.key)) return null
  const key = mainKey(event)
  if (!key) return { problem: 'This key cannot be used. Try a letter, a digit or F1 to F24.' }
  const held = [event.ctrlKey && 'Control', event.altKey && 'Alt', event.shiftKey && 'Shift', event.metaKey && (mac ? 'Command' : 'Super')].filter((name): name is string => Boolean(name))
  if (!held.some((name) => name !== 'Shift') && !/^(F\d+|PrintScreen)$/.test(key)) return { problem: `Add ${mac ? 'Control, Option or Command' : 'Ctrl or Alt'}: every program would lose this key.` }
  if (held.length === 1 && held[0] === (mac ? 'Command' : 'Control') && EDITING.includes(key)) return { problem: 'Every program uses this one, for copying, pasting or saving.' }
  return { shortcut: [...held, key].join('+') }
}

/** "Control+Alt+P" as the keys are labelled. */
export const shortcutKeys = (shortcut: string, mac: boolean) =>
  shortcut.split('+').map((name) => (name === 'Control' ? (mac ? 'Control' : 'Ctrl') : name === 'Alt' && mac ? 'Option' : name === 'Command' ? 'Cmd' : name === 'PrintScreen' ? 'Print Screen' : name))
