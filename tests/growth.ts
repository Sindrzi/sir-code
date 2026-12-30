import { realpathSync } from 'node:fs'
import path from 'node:path'

/**
 * How many signs of text a piece of work goes through: with regular
 * expressions, the usual functions of strings, and looks at paths. It is a
 * count and no time, so it is the same in every run on every computer. What it
 * does not see is a regular expression that goes back and forth in one text.
 */
export function signsRead(work: () => void): number {
  let read = 0
  const undo: (() => void)[] = []
  const count = (on: object, name: string, cost: (self: any, args: any[], result: any) => number) => {
    const real = (on as any)[name]
    ;(on as any)[name] = function (this: unknown, ...args: unknown[]) {
      let result: unknown
      try {
        return (result = real.apply(this, args))
      } finally {
        read += 1 + cost(this, args, result)
      }
    }
    undo.push(() => void ((on as any)[name] = real))
  }
  const { exec } = RegExp.prototype
  // Every use of a regular expression comes by here, `replace` and `split` too.
  RegExp.prototype.exec = function (text) {
    const from = this.global || this.sticky ? this.lastIndex : 0
    const found = exec.call(this, text)
    read += 1 + (found ? found.index + found[0].length - from : this.sticky ? 0 : Math.max(0, String(text).length - from))
    return found
  }
  undo.push(() => void (RegExp.prototype.exec = exec))
  for (const name of ['indexOf', 'includes']) count(String.prototype, name, (self, [part, from = 0]) => {
    const at = indexOf.call(self, part, from)
    return (at < 0 ? self.length : at) - Math.min(from, self.length)
  })
  for (const name of ['slice', 'toLowerCase', 'trim']) count(String.prototype, name, (_self, _args, result) => result.length)
  for (const name of ['dirname', 'basename', 'normalize', 'resolve']) count(path, name, (_self, args) => args.join().length)
  count(realpathSync, 'native', (_self, [file]) => String(file).length)
  try {
    work()
    return read
  } finally {
    for (const back of undo.reverse()) back()
  }
}
const { indexOf } = String.prototype

/** How many times more is read for four times the length: about 4 when it grows with the line, 16 when with its square. */
export const growth = (work: (times: number) => void): number => signsRead(() => work(4)) / signsRead(() => work(1))
export const LINEAR = 6
