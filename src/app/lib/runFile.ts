// The command that runs a file in the console of the side panel. The console
// starts in the file's folder, so the file needs only its name.

type Runner = { program: string; windows?: string; args?: string }
const RUNNERS: [RegExp, Runner][] = [
  // Without -u the output would wait until the program ends.
  [/\.pyw?$/i, { program: 'python3', windows: 'python', args: '-u' }],
  [/\.(?:[cm]?js|[cm]?ts)$/i, { program: 'node' }],
  [/\.(?:sh|bash)$/i, { program: 'bash' }],
  [/\.zsh$/i, { program: 'zsh' }],
  [/\.ps1$/i, { program: 'pwsh', windows: 'powershell', args: '-ExecutionPolicy Bypass -File' }],
  [/\.(?:bat|cmd)$/i, { program: '', windows: 'cmd', args: '/c' }],
  [/\.exe$/i, { program: '', windows: '&' }],
  [/\.rb$/i, { program: 'ruby' }],
  [/\.php$/i, { program: 'php' }],
  [/\.go$/i, { program: 'go', args: 'run' }],
  [/\.java$/i, { program: 'java' }],
  [/\.lua$/i, { program: 'lua' }],
  [/\.pl$/i, { program: 'perl' }],
  [/\.r$/i, { program: 'Rscript' }],
  [/\.jl$/i, { program: 'julia' }],
  [/\.dart$/i, { program: 'dart', args: 'run' }],
  [/\.swift$/i, { program: 'swift' }],
]

/** Null when this kind of file does not run by itself. */
export function runCommand(file: string, shell: string, windows: boolean): string | null {
  const name = file.slice(Math.max(file.lastIndexOf('/'), windows ? file.lastIndexOf('\\') : -1) + 1)
  const runner = RUNNERS.find(([ending]) => ending.test(name))?.[1]
  const program = windows ? (runner?.windows ?? runner?.program) : runner?.program
  if (!runner || !program || /[\r\n]/.test(name)) return null
  if (program === '&') return /powershell|pwsh/i.test(shell) ? `& './${name.replace(/'/g, "''")}'` : `"${name}"`
  const given = name.startsWith('-') ? `./${name}` : name
  const quoted = /powershell|pwsh/i.test(shell) ? `'${given.replace(/'/g, "''")}'` : /cmd/i.test(shell) ? `"${given}"` : `'${given.replace(/'/g, `'\\''`)}'`
  return [program, runner.args, quoted].filter(Boolean).join(' ')
}
