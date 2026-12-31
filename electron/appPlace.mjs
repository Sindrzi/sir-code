// Where this copy of the app runs: installed, or from its source folder. An
// installed one has its own port, so it never mistakes a web server that
// someone started on Vite's usual port for its own.

/** In the main process of an installed app; the source folder runs under Electron's default app. */
export const PACKED = process.type === 'browser' && !process.defaultApp

const PORT = PACKED ? 41730 : 5173

export const APP_PORT = PORT
export const APP_URL = `http://localhost:${PORT}`
/** Both ways the page may be spelled. */
export const APP_ORIGINS = [APP_URL, `http://127.0.0.1:${PORT}`]
