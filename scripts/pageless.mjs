// Two parts of the Markdown packages have a version for browsers that needs a
// page. A worker has none, so the app uses their other version everywhere: a
// text looks the same wherever it was formatted. Vite would choose by itself
// only for a whole build, not for the worker in it.
import { fileURLToPath } from 'node:url'

const file = (path) => fileURLToPath(new URL(`../node_modules/${path}`, import.meta.url))

export const pageless = {
  'decode-named-character-reference': file('decode-named-character-reference/index.js'),
  'hast-util-from-html-isomorphic': file('hast-util-from-html-isomorphic/index.js'),
}
