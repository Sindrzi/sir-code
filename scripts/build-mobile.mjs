// Builds the Android app into a debug APK: the screens, the native project, and
// a check that the result asks for nothing more than it should.
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const mobile = join(root, 'mobile')
const windows = process.platform === 'win32'

// Why each one is there is written in mobile/android/app/src/main/AndroidManifest.xml.
const PERMISSIONS = [
  'android.permission.INTERNET',
  'android.permission.CAMERA',
  'android.permission.RECORD_AUDIO',
  'android.permission.MODIFY_AUDIO_SETTINGS',
  'android.permission.POST_NOTIFICATIONS',
  // Added by androidx.biometric; the second is its name before Android 9.
  'android.permission.USE_BIOMETRIC',
  'android.permission.USE_FINGERPRINT',
  // Added by androidx.core for receivers inside the app; no other app can hold it.
  'app.sircode.mobile.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION',
]

function stop(message) {
  console.error(`\n${message}`)
  process.exit(1)
}

function run(command, args, { cwd = root, quiet = false } = {}) {
  if (!quiet) console.log(`\n> ${[command.split(/[\\/]/).at(-1), ...args].join(' ')}`)
  // On Windows gradlew and apksigner are batch files, which need a shell.
  const shell = windows && !command.endsWith('.exe')
  const done = spawnSync(shell ? `"${command}"` : command, args, { cwd, shell, encoding: 'utf8', stdio: quiet ? 'pipe' : 'inherit' })
  if (done.error || done.status !== 0) stop(`${command} failed${done.error ? `: ${done.error.message}` : ''}\n${quiet ? done.stderr : ''}`)
  return done.stdout
}
const node = (script, ...args) => run(process.execPath, [script, ...args], { cwd: mobile })

if (Number(process.versions.node.split('.')[0]) < 24) stop('Building the phone app needs Node 24 or newer.')
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT
if (!sdk || !existsSync(join(sdk, 'build-tools'))) stop('Set ANDROID_HOME to an Android SDK with build-tools. See mobile/README.md.')
if (!existsSync(join(root, 'node_modules'))) stop('Run "bun install" first.')

if (!existsSync(join(mobile, 'node_modules'))) run(windows ? 'npm.cmd' : 'npm', ['ci'], { cwd: mobile })
node(join(root, 'node_modules/typescript/bin/tsc'), '--noEmit', '-p', '.')
node(join(root, 'node_modules/vite/bin/vite.js'), 'build', '--config', 'vite.config.ts')
node('node_modules/@capacitor/cli/bin/capacitor', 'sync', 'android')
// Capacitor keeps some names for itself, such as a folder "plugins", and leaves them out without a word.
const copied = join(mobile, 'android/app/src/main/assets/public')
const lost = readdirSync(join(mobile, 'www'), { recursive: true }).filter((file) => !existsSync(join(copied, file)))
if (lost.length) stop(`These files did not get into the app: ${lost.slice(0, 5).join(', ')}${lost.length > 5 ? ` and ${lost.length - 5} more` : ''}`)
run(join(mobile, 'android', windows ? 'gradlew.bat' : 'gradlew'), ['testDebugUnitTest', 'assembleDebug', '--console=plain', '--quiet'], { cwd: join(mobile, 'android') })

const apk = join(mobile, 'android/app/build/outputs/apk/debug/app-debug.apk')
const newest = readdirSync(join(sdk, 'build-tools')).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1)
const tool = (name) => join(sdk, 'build-tools', newest, name)
const asked = [...run(tool(windows ? 'aapt2.exe' : 'aapt2'), ['dump', 'permissions', apk], { quiet: true }).matchAll(/uses-permission: name='([^']+)'/g)].map((match) => match[1])
const extra = asked.filter((name) => !PERMISSIONS.includes(name))
if (!asked.length || extra.length) stop(`The app asks for permissions nobody decided on: ${extra.join(', ') || 'none found at all'}`)
run(tool(windows ? 'apksigner.bat' : 'apksigner'), ['verify', apk], { quiet: true })

console.log(`\n${apk}\n${(statSync(apk).size / 1024 / 1024).toFixed(1)} MB, debug, ${asked.length} permissions, signature checked`)
