import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'app.sircode.mobile',
  appName: 'Sir Code',
  webDir: 'www',
  // Capacitor's debug log would write every value that crosses to the native
  // side, the phone's private key among them, into the system log.
  loggingBehavior: 'none',
  server: { errorPath: 'update.html' },
  android: {
    // Lets the page, which is https://localhost, open ws:// to a computer on
    // the same Wi-Fi: that tunnel is encrypted end to end by the app itself.
    // Any other plain http is refused by the policy in vite.config.ts.
    allowMixedContent: true,
    // The first web view that draws the screens' colours; older ones show update.html.
    minWebViewVersion: 111,
  },
  plugins: {
    // The app hides it when the screens are up; this is only the longest wait.
    SplashScreen: { launchShowDuration: 4000, launchAutoHide: true, launchFadeOutDuration: 150 },
    LocalNotifications: { smallIcon: 'ic_notice', iconColor: '#B64A11' },
  },
}

export default config
