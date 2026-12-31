import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { App } from './app/App'
import { migrateLegacyStorage } from './app/lib/legacyMigration'
import { takeKeyFromAddress } from './app/lib/localKey'
import { isPhone, platform, setPlatform } from './app/lib/platform'
import { applyTheme, readTheme, startThemeSync } from './app/lib/theme'
import { followVisibleArea } from './app/lib/visibleArea'
import { makeRoomForWindowBar } from './app/lib/windowBar'
import 'katex/dist/katex.min.css'
import './styles.css'
import './phone.css'

// Before anything reads settings: the app used to be called Quill.
migrateLegacyStorage(localStorage)
applyTheme(readTheme())
startThemeSync()
makeRoomForWindowBar()
followVisibleArea()
// While developing `?phone` leaves the address with the first click.
if (isPhone()) setPlatform({ ...platform(), phone: true })
takeKeyFromAddress()
// The link opened in a tab that already shows the app only changes the hash.
addEventListener('hashchange', () => {
  if (takeKeyFromAddress()) location.reload()
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
