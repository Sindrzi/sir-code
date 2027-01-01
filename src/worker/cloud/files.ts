// An account's files, kept in its SQLite. Each root is a folder of its
// own (a project's or a chat's), and a path is clean when it comes here
// (shared/tools/paths.mjs).

const MB = 1024 * 1024
export const MAX_FILE = 25 * MB
export const MAX_FILES = 100 * MB
/** A row takes 2 MB with everything in it. */
const PIECE = MB

/** Said to the model as it stands. */
export class FileLimit extends Error {}

export type FileEntry = { path: string; bytes: number; changedAt: number; folder?: true }

export type Files = {
  read(root: string, path: string): Uint8Array | null
  write(root: string, path: string, bytes: Uint8Array): void
  /** A file, or a folder with all that is in it. */
  remove(root: string, path: string): boolean
  /** Takes a folder with all that is in it; what stands at `to` is replaced. */
  move(root: string, from: string, to: string): void
  /** A folder that stays when it is empty. */
  makeFolder(root: string, path: string): void
  /** The entry at a path; a folder also when only its files are known. */
  find(root: string, path: string): FileEntry | null
  /** Everything below a folder, by path: files, and the folders made on their own. */
  list(root: string, folder?: string): FileEntry[]
  used(): number
  copyRoot(from: string, to: string): void
  removeRoot(root: string): void
}

const size = (bytes: number) => `${Math.round((bytes / MB) * 10) / 10} MB`

export function filesIn(storage: Pick<DurableObjectStorage, 'sql' | 'transactionSync'>, most = MAX_FILES): Files {
  const { sql } = storage
  sql.exec('CREATE TABLE IF NOT EXISTS cloud_files (id INTEGER PRIMARY KEY, root TEXT NOT NULL, path TEXT NOT NULL, bytes INTEGER NOT NULL, folder INTEGER NOT NULL DEFAULT 0, changed_at INTEGER NOT NULL, UNIQUE(root, path))')
  sql.exec('CREATE TABLE IF NOT EXISTS cloud_pieces (file INTEGER NOT NULL, part INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (file, part)) WITHOUT ROWID')

  type Row = { id: number; path: string; bytes: number; folder: number; changed_at: number }
  const entry = ({ path, bytes, folder, changed_at }: Row): FileEntry => ({ path, bytes, changedAt: changed_at, ...(folder ? { folder: true as const } : {}) })
  const rowAt = (root: string, path: string) => sql.exec<Row>('SELECT id, path, bytes, folder, changed_at FROM cloud_files WHERE root = ? AND path = ?', root, path).toArray()[0]
  // "0" comes right after "/", so the index finds all that is below a folder, whatever letters are in its name.
  const below = (root: string, folder: string) =>
    folder
      ? sql.exec<Row>('SELECT id, path, bytes, folder, changed_at FROM cloud_files WHERE root = ? AND path > ? AND path < ? ORDER BY path', root, `${folder}/`, `${folder}0`).toArray()
      : sql.exec<Row>('SELECT id, path, bytes, folder, changed_at FROM cloud_files WHERE root = ? ORDER BY path', root).toArray()
  const used = () => Number(sql.exec('SELECT COALESCE(SUM(bytes), 0) AS n FROM cloud_files').one().n)
  const drop = (id: number) => {
    sql.exec('DELETE FROM cloud_pieces WHERE file = ?', id)
    sql.exec('DELETE FROM cloud_files WHERE id = ?', id)
  }
  const takeAway = (root: string, path: string) => {
    const gone = [...(path ? [rowAt(root, path)] : []), ...below(root, path)].filter((row) => row !== undefined)
    for (const row of gone) drop(row.id)
    return gone.length > 0
  }
  const refuse = (bytes: number, more: number) => {
    if (bytes > MAX_FILE) throw new FileLimit(`That file is ${size(bytes)}; the limit here is ${size(MAX_FILE)} a file.`)
    const total = used() + more
    if (total > most) throw new FileLimit(`There is no room for it: all files together may take ${size(most)} and would take ${size(total)}. Delete what is not needed any more.`)
  }

  return {
    read(root, path) {
      const row = rowAt(root, path)
      if (!row || row.folder) return null
      const whole = new Uint8Array(row.bytes)
      let at = 0
      for (const { data } of sql.exec<{ data: ArrayBuffer }>('SELECT data FROM cloud_pieces WHERE file = ? ORDER BY part', row.id)) {
        whole.set(new Uint8Array(data), at)
        at += data.byteLength
      }
      return whole
    },
    write(root, path, bytes) {
      const before = rowAt(root, path)
      refuse(bytes.length, bytes.length - (before?.bytes ?? 0))
      storage.transactionSync(() => {
        const now = Date.now()
        if (before) {
          sql.exec('DELETE FROM cloud_pieces WHERE file = ?', before.id)
          sql.exec('UPDATE cloud_files SET bytes = ?, folder = 0, changed_at = ? WHERE id = ?', bytes.length, now, before.id)
        } else sql.exec('INSERT INTO cloud_files (root, path, bytes, changed_at) VALUES (?, ?, ?, ?)', root, path, bytes.length, now)
        const { id } = before ?? rowAt(root, path)!
        for (let at = 0, part = 0; at < bytes.length; at += PIECE, part++) {
          sql.exec('INSERT INTO cloud_pieces (file, part, data) VALUES (?, ?, ?)', id, part, bytes.slice(at, at + PIECE).buffer)
        }
      })
    },
    remove: (root, path) => storage.transactionSync(() => takeAway(root, path)),
    move(root, from, to) {
      storage.transactionSync(() => {
        const moved = [rowAt(root, from), ...below(root, from)].filter((row) => row !== undefined)
        if (!moved.length || from === to) return
        takeAway(root, to)
        for (const row of moved) sql.exec('UPDATE cloud_files SET path = ? WHERE id = ?', `${to}${row.path.slice(from.length)}`, row.id)
      })
    },
    makeFolder(root, path) {
      if (path) sql.exec('INSERT OR IGNORE INTO cloud_files (root, path, bytes, folder, changed_at) VALUES (?, ?, 0, 1, ?)', root, path, Date.now())
    },
    find(root, path) {
      if (!path) return { path, bytes: 0, changedAt: 0, folder: true }
      const row = rowAt(root, path)
      if (row) return entry(row)
      const inside = sql.exec<{ at: number | null }>('SELECT MAX(changed_at) AS at FROM cloud_files WHERE root = ? AND path > ? AND path < ?', root, `${path}/`, `${path}0`).one().at
      return inside === null ? null : { path, bytes: 0, changedAt: inside, folder: true }
    },
    list: (root, folder = '') => below(root, folder).map(entry),
    used,
    copyRoot(from, to) {
      const rows = below(from, '')
      const bytes = rows.reduce((sum, row) => sum + row.bytes, 0)
      refuse(0, bytes)
      storage.transactionSync(() => {
        takeAway(to, '')
        for (const row of rows) {
          sql.exec('INSERT INTO cloud_files (root, path, bytes, folder, changed_at) VALUES (?, ?, ?, ?, ?)', to, row.path, row.bytes, row.folder, row.changed_at)
          sql.exec('INSERT INTO cloud_pieces (file, part, data) SELECT ?, part, data FROM cloud_pieces WHERE file = ?', rowAt(to, row.path)!.id, row.id)
        }
      })
    },
    removeRoot: (root) => void storage.transactionSync(() => takeAway(root, '')),
  }
}
