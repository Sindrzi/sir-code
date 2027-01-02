// Keeps the second copy of the phone's database (mobile/android, Mirror.java)
// as the first one is. The web view's own storage, which has the first, is
// emptied by Android when the phone is almost full.
//
// Only blocks that were written since go over. All of a copy's blocks are of
// one moment: one that changes again while the others are on their way is sent
// once more before the copy counts.

export const BLOCK = 1 << 16
const SUM = 16
/** So many go over at once. */
const AT_ONCE = 16
const QUIET = 3_000
const LONGEST = 20_000

/** The database's file. Read between two transactions, it is whole. */
export type Blocks = { size(): number; read(block: number): Uint8Array }

/** The phone's side of it. */
export type CopyKeeper = {
  /** The size of the copy there is, and its first 100 bytes. */
  start(): Promise<{ size: number; head: Uint8Array }>
  /** 16 bytes for each block. */
  sums(): Promise<Uint8Array>
  /** `fresh`: what came before and never counted is forgotten. `size`: these were the last, and the copy counts. */
  put(blocks: { at: number; data: Uint8Array }[], more: { fresh: boolean; size?: number }): Promise<void>
}

/** Where SQLite counts the file's changes; the same number in both means the same file. */
const count = (head: Uint8Array) => (head.length < 28 ? -1 : new DataView(head.buffer, head.byteOffset).getUint32(24))
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((value, at) => value === b[at])

export function keepCopy({ blocks, keeper, settle, had }: { blocks: Blocks; keeper: CopyKeeper; settle(): void; had: { size: number; head: Uint8Array } }) {
  const dirty = new Set<number>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let first = 0
  let running: Promise<void> | null = null
  /** Whether the copy is known to be an earlier state of this very file. */
  let known = had.size === blocks.size() && count(had.head) === count(blocks.read(0))

  /** An earlier start of the app ended before its last changes went over. */
  async function compare() {
    const theirs = had.size ? await keeper.sums() : new Uint8Array()
    // What changes from here on is marked by `wrote`.
    for (let block = 0; block * BLOCK < blocks.size(); block++) {
      const ours = new Uint8Array(await crypto.subtle.digest('SHA-256', blocks.read(block) as Uint8Array<ArrayBuffer>)).subarray(0, SUM)
      if (!same(ours, theirs.subarray(block * SUM, (block + 1) * SUM))) dirty.add(block)
    }
    dirty.add(0)
    known = true
  }

  async function copy() {
    if (!known) await compare()
    const sent = new Set<number>()
    try {
      for (let fresh = true; dirty.size; fresh = false) {
        settle()
        const some = [...dirty].slice(0, AT_ONCE)
        const size = blocks.size()
        const whole = some.length === dirty.size
        const now = some.filter((block) => block * BLOCK < size).map((block) => ({ at: block * BLOCK, data: blocks.read(block) }))
        for (const block of some) {
          dirty.delete(block)
          sent.add(block)
        }
        await keeper.put(now, { fresh, ...(whole ? { size } : {}) })
        if (whole) return
      }
    } catch (error) {
      for (const block of sent) dirty.add(block)
      throw error
    }
  }

  /** Brings the copy up to date now. */
  function run(): Promise<void> {
    clearTimeout(timer)
    timer = undefined
    first = 0
    if (!running) {
      running = copy().finally(() => {
        running = null
        if (dirty.size) plan()
      })
    }
    return running
  }
  function plan() {
    first ||= Date.now()
    clearTimeout(timer)
    timer = setTimeout(() => void run().catch((error) => console.error('The chats were not copied', error)), Math.max(0, Math.min(QUIET, first + LONGEST - Date.now())))
  }
  if (!known) plan()

  return {
    /** These bytes of the file were written. */
    wrote(at: number, length: number) {
      for (let block = Math.floor(at / BLOCK); block * BLOCK < at + length; block++) dirty.add(block)
      if (!running) plan()
    },
    run,
    stop: () => clearTimeout(timer),
  }
}
