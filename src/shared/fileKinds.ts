// What kind of file a name says it is: how the side panel shows it, and which
// program of the computer it belongs to.

const KINDS = {
  image: /\.(png|jpe?g|jfif|gif|webp|avif|bmp|ico|svg|tiff?|heic|heif)$/i,
  video: /\.(mp4|webm|ogv|mov|m4v|mkv|avi|wmv|flv|mpe?g|3gp)$/i,
  audio: /\.(mp3|m4a|wav|ogg|oga|opus|flac|aac|wma|aiff?|mid|midi)$/i,
  page: /\.(html?|xhtml)$/i,
  pdf: /\.pdf$/i,
  office: /\.(docx|xlsx|pptx|odt|odp)$/i,
  text: /\.(txt|md|markdown|json|jsonc|json5|ndjson|js|mjs|cjs|ts|mts|cts|tsx|jsx|vue|svelte|astro|css|scss|sass|less|xml|yml|yaml|toml|ini|cfg|conf|env|properties|sh|bash|zsh|fish|ps1|psm1|bat|cmd|py|pyw|ipynb|rs|go|java|kt|kts|gradle|scala|c|h|cc|cpp|cxx|hpp|cs|csproj|sln|fs|vb|php|rb|swift|dart|lua|luau|r|jl|pl|ex|exs|erl|hs|clj|zig|nim|sql|graphql|proto|tf|cmake|glsl|hlsl|shader|log|csv|tsv|srt|vtt|tex|rst|adoc|diff|patch|lock|gitignore|gitattributes|editorconfig|dockerignore|npmrc)$/i,
}

/** `other` is anything else: its content decides how it is shown. */
export type FileKind = keyof typeof KINDS | 'other'

const NAMED_TEXT = /(?:^|[\\/])(?:Dockerfile|Makefile|LICENSE|README|CHANGELOG|Gemfile|Rakefile|Procfile|Jenkinsfile)$/i
/** Files of programs without a preview; with the kinds above, the endings that make a bare name a file. */
const OTHER = /\.(docm?|xlsm?|xls|pptm?|ppt|rtf|ods|zip|7z|rar|gz|tar|exe|msi|dll|apk|dmg|iso|psd|ai|fig|blend|fbx|obj|stl|glb|gltf|rbxlx?|rbxmx?|ttf|otf|woff2?|db|sqlite3?|wasm|jar|bin|dat|pem|crt)$/i

export const fileKind = (file: string): FileKind =>
  (Object.keys(KINDS) as (keyof typeof KINDS)[]).find((kind) => KINDS[kind].test(file)) ?? (NAMED_TEXT.test(file) ? 'text' : 'other')

/** Whether a name without any folder is plainly a file's. */
export const looksLikeFile = (name: string): boolean => fileKind(name) !== 'other' || OTHER.test(name)
