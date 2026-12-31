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
  files: ['**/*', '!node_modules/onnxruntime-web', '!node_modules/@huggingface/transformers/{src,types}', '!node_modules/zod/src', '!**/*.map', '!bun.lock'],
  // Python, PowerShell and node read files of the app from the disk.
  asar: false,
  npmRebuild: false,
  // An alpha is announced in latest.yml like every version.
  detectUpdateChannel: false,
  publish: { provider: 'github', owner: 'sindrzi', repo: 'sir-code', releaseType: 'release' },
  win: { icon: path.join(assets, 'icon.ico'), target: ['nsis', 'msiWrapped'], executableName: 'Sir Code' },
  linux: { icon: path.join(assets, 'icon.png'), target: ['dir'], category: 'Development' },
  mac: { icon: path.join(assets, 'icon.png'), target: ['dir'] },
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
