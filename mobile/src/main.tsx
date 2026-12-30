import { SplashScreen } from '@capacitor/splash-screen'

import { setPlatform } from '../../src/app/lib/platform'
import { nativePlatform } from './native'

setPlatform(nativePlatform())

// The screens read the platform while they load, so they come after it.
const screens = import('../../src/main')

// A timer, because the web view may draw no frame while the splash covers it.
void screens.finally(() => setTimeout(() => void SplashScreen.hide(), 50))
