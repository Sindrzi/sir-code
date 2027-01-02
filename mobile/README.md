# Sir Code on Android

The phone app is the desktop's own screens in a [Capacitor](https://capacitorjs.com) shell. The work happens in the phone itself for a guest, in the cloud with an account, or on your computer. Python programs of a chat without a computer always run on the phone.

## Build

You need Node 24, Bun, a Java 21 JDK and the Android SDK (`platforms;android-37.0` and `build-tools;37.0.0`). The easiest way to get the last two is Android Studio.

```sh
bun install
export ANDROID_HOME=~/Android/Sdk        # Windows: %LOCALAPPDATA%\Android\Sdk
node scripts/build-mobile.mjs
```

It builds the screens into `mobile/www`, copies them into `mobile/android`, runs Gradle and its tests, and stops if the app asks for a permission that is not on its list. The last lines say where the APK is: `mobile/android/app/build/outputs/apk/debug/app-debug.apk`.

## Install on a phone

Android 8 or newer, with Android System WebView 111 or newer (it updates from Google Play).

- **By cable:** turn on USB debugging in the phone's developer options, then `adb install -r mobile/android/app/build/outputs/apk/debug/app-debug.apk`.
- **By file:** send the APK to the phone, open it, and allow that app to install unknown apps when Android asks.

A debug build is signed with a key that exists only on the computer that built it. An APK from another computer does not install over it: remove the old one first, which also forgets the pairing.

**A debug build is open to inspection.** On a phone with USB debugging on, a computer the phone trusts can look inside the running app, read the pairing key and use it to reach your computer as this phone. For everyday use turn USB debugging off, or install a release build, which cannot be inspected this way. If the phone was in other hands, remove it in Sir Code on the computer; that key is then worthless.

## What is where

| | |
|---|---|
| `src/main.tsx` | Starts the phone's side, then the screens |
| `src/native.ts` | The phone's side of `src/app/lib/platform.ts`, the only thing the screens know about it |
| `src/engine.ts` | The worker with the whole agent of a guest in it: SQLite in the page's own storage, and the blocks that go to its second copy. The rest is in `src/worker/phone/` |
| `src/scan.ts` | The QR scanner. It runs in the page, so it works offline and without Google Play Services |
| `vite.config.ts` | The desktop's `index.html` with the phone's entry file and a content policy |
| `frames/` | Where Python and the pages an agent makes run: frames without an origin, each with its own content policy. `python-packages.json` names the packages beyond Pyodide's own, with their hashes |
| `android/.../AgentPlugin.java` | What that agent needs of Android: requests to the web (`Web.java`), because a page may not read what most services answer, and the second copy of the database (`Mirror.java`) |
| `android/.../PhonePlugin.java` | Keys in the Android Keystore, the fingerprint or PIN question, shared photos, saving an exported chat, the colour of the system bars |

## Good to know

- The agent of a guest asks only public `https` addresses, without following a redirect by itself. Each address is looked up and checked in `Web.java`, so a page or a model cannot send it into the network the phone is in.
- The database is in the web view's private storage (OPFS), which Android may empty when the phone is almost full. The copy is in `noBackupFilesDir/agent`. It is brought up to date when the chats have been quiet for three seconds, at least every 20 seconds of work, and when the app leaves the screen. An empty storage is filled from it at the next start.
- `ws://` is allowed because the connection to the computer is encrypted end to end by the app itself. The page's content policy refuses plain `http://` for everything it loads.
- Notifications come only while the app is still connected. Android freezes an app soon after you leave it, often within a minute. Reliable ones need push, see below.
- The app targets Android 16 on purpose. From target 37 on, Android blocks the local network until the person allows it, so moving up needs the `ACCESS_LOCAL_NETWORK` permission and a question before the first connection.
- Python is [Pyodide](https://pyodide.org) (MPL-2.0), about 13 MB of the APK. Other packages are not in it: the phone loads them from jsDelivr and PyPI when a program first needs them, each under its own licence.
- To have the phone use a service, build with its address: `SIRCODE_SERVICE=https://… node scripts/build-mobile.mjs`, or put it in `service` in `package.json`. Without one there are no accounts: the app works as a guest's or connects to a computer.
- Capacitor's logging is off, because it writes everything that crosses to the native side, keys included, into the system log.

## What still needs you

**A release build**

1. Make a signing key once and keep it safe, outside the repository. Without it you cannot update an app people already have:
   `keytool -genkeypair -keystore sircode.jks -alias sircode -keyalg RSA -keysize 4096 -validity 10000`
2. Raise `versionCode` in `android/app/build.gradle`.
3. In `mobile/android` run `./gradlew bundleRelease` for Google Play or `./gradlew assembleRelease` for a file, and sign it with that key (Android Studio: Build → Generate Signed App Bundle or APK).
4. Google Play needs a developer account. Installing the file yourself does not.

**Push notifications** need a Firebase project of yours and a place that sends them.

**iPhone** needs a Mac with Xcode, a paid Apple Developer account, `npx cap add ios`, and a Swift version of `PhonePlugin.java`.
