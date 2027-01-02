// How release/app becomes the installers; scripts/package.mjs runs it.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const assets = path.join(here, '..', 'electron', 'assets')
const electron = JSON.parse(readFileSync(path.join(here, '..', 'node_modules', 'electron', 'package.json'), 'utf8')).version

export default {
  // The identity Windows files notifications under too: APP_USER_MODEL_ID.
  appId: 'SirCode.Desktop',
  productName: 'Sir Code',
  electronVersion: electron,
  directories: { output: path.join(here, '..', 'release', 'out'), buildResources: here },
  // onnxruntime-web is for browsers; the app runs onnxruntime-node.
  files: ['**/*', '!node_modules/onnxruntime-web', '!node_modules/@huggingface/transformers/{src,types}', '!node_modules/zod/src', '!**/*.map', '!bun.lock', '!build', '!node_modules/@anthropic-ai/claude-agent-sdk-*'],
  // Python, PowerShell and node read files of the app from the disk.
  asar: false,
  npmRebuild: false,
  // An alpha is announced in latest.yml like every version.
  detectUpdateChannel: false,
  publish: { provider: 'github', owner: 'sindrzi', repo: 'sir-code', releaseType: 'release' },
  win: { icon: path.join(assets, 'icon.ico'), target: ['nsis', 'msiWrapped'], executableName: 'Sir Code' },
  linux: { icon: path.join(assets, 'icon.png'), target: ['AppImage', 'deb'], category: 'Development', executableName: 'sir-code', syncDesktopName: true },
  // Its runtime needs no libfuse2, which newer systems leave out.
  toolsets: { appimage: '1.0.3' },
  // No version in the name: an update takes the place of the file, and the menu entry goes on leading to it.
  appImage: { artifactName: 'Sir-Code.${ext}' },
  // pkexec is how the system asks for the password when the app updates or removes itself.
  deb: { artifactName: 'Sir-Code-${version}.${ext}', recommends: ['libappindicator3-1', 'pkexec | policykit-1'] },
  mac: {
    icon: path.join(assets, 'icon.png'),
    // The .zip is what electron/macUpdater.mjs downloads.
    target: ['dmg', 'zip'],
    category: 'public.app-category.developer-tools',
    // Signed without a certificate: Macs with Apple's chip start nothing unsigned.
    identity: '-',
    hardenedRuntime: false,
    gatekeeperAssess: false,
    artifactName: 'Sir-Code-${version}.${ext}',
    extendInfo: {
      NSMicrophoneUsageDescription: 'Sir Code listens when you dictate or talk with the agent.',
      NSCameraUsageDescription: 'A page in the built-in browser asks for the camera.',
      NSScreenCaptureUsageDescription: 'Sir Code takes a screenshot of the window in front when you press its shortcut.',
      NSAppleEventsUsageDescription: 'The agent asks another app to do something for you.',
    },
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    deleteAppDataOnUninstall: false,
    installerSidebar: path.join(here, 'installerSidebar.bmp'),
    uninstallerSidebar: path.join(here, 'installerSidebar.bmp'),
    include: path.join(here, 'installer.nsh'),
    // The installer asks about the desktop; installer.nsh makes that shortcut.
    createDesktopShortcut: false,
    createStartMenuShortcut: true,
    installerLanguages: ['en_US', 'pl_PL'],
    artifactName: 'Sir-Code-Setup-${version}.${ext}',
    uninstallDisplayName: 'Sir Code',
  },
  // The .msi runs the .exe without questions, so both leave one entry in Installed apps.
  msiWrapped: {
    // The same name as the .exe: that is how it finds it.
    artifactName: 'Sir-Code-Setup-${version}.${ext}',
    upgradeCode: '{6E0D7B0A-3C1F-4B52-9C55-7E2B0C9E1D44}',
    impersonate: true,
    wrappedInstallerArgs: '/S',
  },
}
