// Runs one Python program and is then thrown away. It lives in a frame without
// an origin and without network (frame.html), so a program reaches the files it
// was given and nothing else of the phone. The page hands in all that Python is
// made of, and each package when the program imports it (src/app/remote/python.ts).

const HOME = '/home/chat'
const FOLDER = `${HOME}/files`
const MAX_SIDE = 1568

let page
const wanted = new Map()
const ask = (name) =>
  new Promise((resolve, reject) => {
    wanted.set(name, { resolve, reject })
    page.postMessage({ type: 'need', name })
  })

self.onmessage = ({ data, ports }) => {
  page = ports[0]
  page.onmessage = ({ data: { name, bytes, error } }) => {
    const waiting = wanted.get(name)
    wanted.delete(name)
    if (bytes) waiting?.resolve(bytes)
    else waiting?.reject(new Error(error ?? `${name} is not available.`))
  }
  run(data).then(
    (result) => page.postMessage({ type: 'done', ...result }, result.files.map(({ bytes }) => bytes.buffer)),
    (error) => page.postMessage({ type: 'done', error: String(error?.message ?? error).slice(0, 4000), files: [], images: [] }),
  )
}

const codeAt = (text) => URL.createObjectURL(new Blob([text], { type: 'text/javascript' }))

/** Pandas and others use these without an import in the program. */
const HIDDEN = [
  [/\b(?:read_excel|to_excel|ExcelWriter)\b/, 'openpyxl'],
  [/\.(?:plot|hist|boxplot)\b/, 'matplotlib', /\bpandas\b/],
  [/['"]lxml(?:-xml)?['"]/, 'lxml'],
  [/['"]html5lib['"]/, 'html5lib'],
]

const RUN = `
import ast, inspect, linecache, sys, traceback, warnings
# For whoever works on a package, not for who asked for a chart.
warnings.filterwarnings('ignore', category=DeprecationWarning)
async def _run(code):
    name = 'program.py'
    linecache.cache[name] = (len(code), None, code.splitlines(True), name)
    try:
        made = compile(code, name, 'exec', flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)
        result = eval(made, {'__name__': '__main__', '__file__': name, '__builtins__': __builtins__})
        if inspect.iscoroutine(result):
            await result
        return ''
    except SystemExit as stop:
        return '' if stop.code in (None, 0) else f'The program ended with {stop.code!r}.'
    except BaseException as error:
        rest = error.__traceback__
        while rest and rest.tb_frame.f_code.co_filename != name:
            rest = rest.tb_next
        return ''.join(traceback.format_exception(type(error), error, rest))
    finally:
        sys.stdout.flush()
        sys.stderr.flush()
_run
`
const LOOK = `
import base64, io
from PIL import Image, ImageOps
def _look(path, side):
    with Image.open(path) as opened:
        picture = ImageOps.exif_transpose(opened)
        picture.thumbnail((side, side))
        clear = picture.mode in ('RGBA', 'LA', 'PA') or 'transparency' in picture.info
        picture = picture.convert('RGBA' if clear else 'RGB')
        kept = io.BytesIO()
        picture.save(kept, 'PNG', optimize=True)
        kind = 'png'
        if kept.tell() > 900_000:
            kept = io.BytesIO()
            picture.convert('RGB').save(kept, 'JPEG', quality=85)
            kind = 'jpeg'
        return f'data:image/{kind};base64,' + base64.b64encode(kept.getvalue()).decode()
_look
`

async function run({ core, lock, code, look, files }) {
  // The only files Python ever asks for: its own, and packages by their name.
  self.fetch = async (address) => {
    const name = decodeURIComponent(String(address?.url ?? address).split('/').at(-1))
    const bytes = core[name] ?? (await ask(name))
    return new Response(bytes, { headers: { 'content-type': name.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream' } })
  }
  const [{ loadPyodide }, { default: createPyodideModule }] = await Promise.all([import(codeAt(core['pyodide.mjs'])), import(codeAt(core['pyodide.asm.mjs']))])
  const at = 'https://python.invalid/'
  const print = (text) => page.postMessage({ type: 'print', text })
  const python = await loadPyodide({ indexURL: at, packageBaseUrl: at, lockFileContents: lock, createPyodideModule, env: { HOME, MPLBACKEND: 'Agg', PYTHONDONTWRITEBYTECODE: '1' }, stdout: () => {}, stderr: () => {} })
  for (const stream of ['setStdout', 'setStderr']) {
    const decoder = new TextDecoder()
    python[stream]({ write: (bytes) => (print(decoder.decode(bytes, { stream: true })), bytes.length) })
  }
  python.setStdin({ error: true })

  const { FS } = python
  const folderOf = (path) => path.slice(0, path.lastIndexOf('/'))
  const before = new Map()
  FS.mkdirTree(FOLDER)
  for (const { path, bytes } of files) {
    const full = `${FOLDER}/${path}`
    FS.mkdirTree(folderOf(full))
    FS.writeFile(full, new Uint8Array(bytes))
    FS.utime(full, 1_000_000, 1_000_000)
    before.set(path, FS.stat(full).mtime.getTime())
  }
  FS.chdir(FOLDER)

  // The program's own files may import packages too.
  const own = new Map(files.filter(({ path }) => path.endsWith('.py')).map(({ path, bytes }) => [path.slice(0, -3).replaceAll('/', '.').replace(/\.__init__$/, ''), new TextDecoder().decode(bytes)]))
  const quiet = { messageCallback: () => {}, errorCallback: () => {} }
  const load = async (texts) => {
    const seen = new Set()
    while (texts.length) {
      const text = texts.pop()
      await python.loadPackagesFromImports(text, quiet)
      for (const [sign, name, also] of HIDDEN) if (sign.test(text) && (!also || also.test(text))) await python.loadPackage(name, quiet)
      for (const name of python.pyodide_py.code.find_imports(text).toJs()) {
        if (!own.has(name) || seen.has(name)) continue
        seen.add(name)
        texts.push(own.get(name))
      }
    }
  }
  await load([code])
  page.postMessage({ type: 'started' })
  let error = await (await python.runPythonAsync(RUN))(code)
  if (/^ModuleNotFoundError: /m.test(error)) error += 'Packages are loaded when the program itself imports them and Pyodide has them. This one is not among them.\n'

  const made = []
  const walk = (folder, prefix) => {
    for (const name of FS.readdir(folder)) {
      if (name === '.' || name === '..' || name === '__pycache__') continue
      const full = `${folder}/${name}`
      const path = prefix + name
      const { mode, mtime } = FS.lstat(full)
      if (FS.isDir(mode)) walk(full, `${path}/`)
      else if (FS.isFile(mode) && before.get(path) !== mtime.getTime()) made.push({ path, bytes: FS.readFile(full) })
    }
  }
  walk(FOLDER, '')

  const images = []
  if (look.length && !error) {
    await python.loadPackage('pillow', quiet)
    const shrink = python.runPython(LOOK)
    for (const path of look) {
      try {
        images.push({ name: path.split('/').at(-1), dataUrl: shrink(path.startsWith('/') ? path : `${FOLDER}/${path}`, MAX_SIDE) })
      } catch (problem) {
        print(`\n${path} could not be shown: ${String(problem.message).trim().split('\n').at(-1)}\n`)
      }
    }
  }
  return { error, files: made, images }
}
