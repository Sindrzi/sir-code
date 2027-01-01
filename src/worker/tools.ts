// The tools the model may call, and the way this Worker runs them.
//
// A Worker has no filesystem, so the tools are passed over loopback to the
// desktop app's local service (electron/agent-service.mjs), which owns the
// user's workspace folder and does the actual reading and writing. When the
// desktop app is not running the tools say so instead of failing silently.

import { DECIDE_TOOL } from './decide'
import { COMMAND_MODES, MAX_COMMANDS } from '../shared/commandList'
import { EFFORT_LEVELS } from '../shared/config'
import type { ChatLaunch, ChatsChanged, MessageAttachment } from '../shared/types'
import { runApiTool } from './apiTools'
import { notHere } from './available'
import type { CheckpointRef } from './checkpoints'
import { BROWSER_TOOLS } from './browserTools'
import { defaultTimeoutMs } from './callOptions'
import { COMPUTER_USE_TOOLS } from './computerUseTools'
import type { Env } from './env'
import { OWN_TOOL_DEFS } from './ownToolDefs'
import { SCHEDULE_TOOLS } from './scheduleTools'
import type { SecretUse } from './secrets'
import { runVoiceSettings, VOICE_SETTINGS_TOOL } from './voice'
import { callService } from './service'

export type ToolDef = {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
  }
}

const pathProp = { type: 'string', description: 'A path relative to the workspace folder, e.g. "src/index.ts" or "notes". "~/" is the home folder.' }

const secretsProp = {
  type: 'array',
  items: { type: 'string' },
  description: 'Names of saved secrets the program gets as environment variables, e.g. ["OPENAI_API_KEY"]. The person is asked. Read them as variables in the program; never write a value into the command.',
}

export const NEEDS_COMPUTER = 'This tool needs a computer. It is not available in the cloud yet.'

export const ALL_TOOLS: ToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'ask_questions',
      description:
        "Asks the person one or more questions in a popup on their screen and waits for their answers. Call it when you are not sure what they want, need a preference or a fact only they know, or a choice changes the work. Ask as many questions as you need, all in one call rather than several: they are shown one after another and the answers come back together. Each question has a title, a one-line description of why it matters, and two to ten options with a short label and a description; set multiple for a question where more than one option can be true. The person can always type their own answer or skip a question, so do not add options such as \"Other\" or \"Skip\". Use it instead of guessing, but not for anything a tool can find out.",
      parameters: {
        type: 'object',
        properties: {
          questions: {
            type: 'array',
            description: 'The questions, as many as you need, shown one at a time.',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string', description: 'The question itself, short and concrete.' },
                description: { type: 'string', description: 'One line on why you are asking or what the answer changes.' },
                multiple: { type: 'boolean', description: 'Allow several options to be chosen. Default false.' },
                options: {
                  type: 'array',
                  description: 'Two to ten choices. An own-answer field and a Skip button are added for you.',
                  items: {
                    type: 'object',
                    properties: {
                      label: { type: 'string', description: 'The choice, a few words, e.g. "Dark colours".' },
                      description: { type: 'string', description: 'What this choice means, in one short line.' },
                    },
                    required: ['label'],
                  },
                },
              },
              required: ['title', 'options'],
            },
          },
        },
        required: ['questions'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'request_secret',
      description:
        'Asks the person for an API key, a token, a password or another private text in a form on their screen, and waits. They type the value there; it is kept on their computer and you only learn its name. Use it whenever the work needs a key, and never ask for one in the chat or in ask_questions. Look at list_secrets first. They can change what you suggest, so use the name in the result.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'The variable programs read it from, in capitals, e.g. "OPENAI_API_KEY".' },
          label: { type: 'string', description: 'What it is, in a few words, e.g. "OpenAI API key".' },
          kind: { type: 'string', enum: ['bearer', 'basic', 'value'], description: 'bearer: an API key or token. basic: a user name and a password; programs get NAME_USERNAME and NAME_PASSWORD. value: any other text, such as a connection string or a private key.' },
          host: { type: 'string', description: 'The one host it is for, e.g. "api.openai.com". http_request then adds it there by itself.' },
          header: { type: 'string', description: 'The header it is sent in, when that is not Authorization, e.g. "X-Api-Key".' },
          prefix: { type: 'string', description: 'The word before the key in that header. Default "Bearer" for Authorization, nothing for another header.' },
          username: { type: 'string', description: 'For basic: the user name, if you know it.' },
          place: { type: 'string', enum: ['all', 'project', 'chat'], description: 'Where it should work; the form starts with it. all: every project and chat, for a tool the person has everywhere. Default: this project, or this chat when it has none.' },
          note: { type: 'string', description: 'One line for the person: what it is needed for and where they find it.' },
        },
        required: ['name', 'label', 'kind', 'note'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_secrets',
      description: 'Lists the secrets this chat can use: name, kind, host and whether programs may get it. Never the values.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_env_file',
      description:
        "Writes saved secrets into a .env file in the chat's folder, for a program that only reads such a file. Other lines stay. The file is added to .gitignore first, and the person is always asked, because the value is then on disk in plain text. Say that it is in plain text. Prefer the secrets parameter of run_command or terminal_start.",
      parameters: {
        type: 'object',
        properties: {
          path: { ...pathProp, description: 'The file, e.g. ".env" or "app/.env.local".' },
          secrets: { type: 'array', items: { type: 'string' }, description: 'The names of the secrets to write.' },
        },
        required: ['path', 'secrets'],
      },
    },
  },
  ...OWN_TOOL_DEFS,
  {
    type: 'function',
    function: {
      name: 'present_plan',
      description:
        'Plan mode only: shows the person your finished plan as a document and waits until they approve it, ask for changes or decide later. Call it once the investigation is done, with the whole plan. The result says whether to carry it out now. Never ask for approval in text instead.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'What the plan does, in a few words, e.g. "Fix the login redirect".' },
          plan: { type: 'string', description: 'The full plan in Markdown: why, the approach, the files to change and how, and how to check it.' },
        },
        required: ['title', 'plan'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'todo_write',
      description:
        'Keeps the plan for the current task as a short checklist the person sees above the composer. Use it for work with three or more distinct steps (build, refactor, investigate, migrate): write the steps first, then send the whole list again whenever a step changes state. Mark exactly one step in_progress at a time and set it to done as soon as it is finished. It does not change any file; it replaces the previous list each call.',
      parameters: {
        type: 'object',
        properties: {
          todos: {
            type: 'array',
            description: 'The whole plan, in order, at most 20 steps.',
            items: {
              type: 'object',
              properties: {
                text: { type: 'string', description: 'One short step, in the imperative, e.g. "Add the retry to the upload route".' },
                status: { type: 'string', enum: ['pending', 'in_progress', 'done'], description: 'Where this step stands.' },
              },
              required: ['text', 'status'],
            },
          },
        },
        required: ['todos'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_skill',
      description:
        'Opens one skill: a short, proven procedure for a kind of work, written as Markdown. Read it before starting work that matches it, and follow it. open_tools lists a skill category and search_tools finds skills. "sir-code" explains this app.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'The skill name, e.g. "sir-code" or "writing-plans".' },
          section: { type: 'string', description: 'One section or supporting file the skill names, instead of its main text.' },
        },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_skills',
      description: 'Lists every skill by name, category by category. To find one for a task, search_tools with for "skills" is quicker.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_files',
      description:
        'Lists files and folders in the workspace. One level deep by default; pass depth to see a tree, or pattern to filter (e.g. "**/*.md"). Entry sizes are shown.',
      parameters: {
        type: 'object',
        properties: {
          path: { ...pathProp, description: 'Folder to list. Omit for the workspace root.' },
          depth: { type: 'integer', description: 'How many levels to walk, 1-5. Default 1.' },
          pattern: { type: 'string', description: 'Glob filter, e.g. "*.ts" or "src/**/*.tsx".' },
          limit: { type: 'integer', description: 'Maximum entries to show, default 200.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'find_files',
      description:
        'Finds files by name anywhere in the workspace without reading their contents. Use a glob such as "**/*.test.ts", "*.config.*" or "*invoice*" to locate files quickly, then read only the ones that matter. Skips node_modules, .git, dist and similar noise. For searching inside files, use grep.',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: 'File name glob, e.g. "**/*.test.ts" or "*config*" (matches a bare name anywhere).' },
          path: { ...pathProp, description: 'Folder to search inside. Omit for the whole workspace.' },
          limit: { type: 'integer', description: 'Maximum files to list, 1-500. Default 100.' },
        },
        required: ['pattern'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description:
        'Reads a text file. start_line/end_line or lines read a range (120 lines around the start by default when numbered), and numbered prefixes each line with "12| " so edit_lines can name it. Binary files are refused.',
      parameters: {
        type: 'object',
        properties: {
          path: pathProp,
          start_line: { type: 'integer', description: 'First line to return, 1-based.' },
          end_line: { type: 'integer', description: 'Last line to return, inclusive.' },
          lines: { type: 'integer', description: 'How many lines from start_line, 1-400.' },
          numbered: { type: 'boolean', description: 'Show line numbers ("12| text") for edit_lines. Default false.' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_many',
      description:
        'Reads several files or ranges in one call instead of many read_file calls. Each entry is a path, or "src/a.ts:10-40" for a range. At most 12 entries; long reads are cut.',
      parameters: {
        type: 'object',
        properties: {
          files: {
            type: 'array',
            description: 'Files to read, e.g. ["src/a.ts", "src/b.ts:10-40"].',
            items: { type: 'string' },
          },
        },
        required: ['files'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'file_info',
      description:
        'Reports a file or folder without reading its contents into context: exact size in bytes, created and modified times, permissions, MIME type, and for files a SHA-256 checksum. A picture, video or sound also gets its dimensions, its length and when it was taken, where the file says so. Text files also get line, word and character counts. Use it to verify a generated asset, compare builds, or check that a file exists and changed.',
      parameters: { type: 'object', properties: { path: pathProp }, required: ['path'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'code_outline',
      description:
        'Lists the declarations in one code file — functions, classes, types, methods, or Markdown headings — with their line numbers and a short signature, without reading the body. Use it before read_file on a large file to find the right range, or to check that a function exists. Supports JavaScript, TypeScript, Python, Go, Rust, Java, C#, Kotlin, Scala, PHP, Ruby and Markdown; use grep elsewhere.',
      parameters: {
        type: 'object',
        properties: {
          path: pathProp,
          filter: { type: 'string', description: 'Only names containing this text, ignoring case.' },
          limit: { type: 'integer', description: 'Maximum declarations to list, 1-400. Default 200.' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'diff_files',
      description:
        'Compares two text files and returns a unified diff with line numbers and surrounding context. Use it to see what changed between two versions, or to show exactly how a generated file differs from a reference. For a repository use git diff instead; this reads two paths. A pair that differs too much to diff in memory is refused rather than shown as broken.',
      parameters: {
        type: 'object',
        properties: {
          a: { ...pathProp, description: 'The original file.' },
          b: { ...pathProp, description: 'The file to compare it with.' },
          context: { type: 'integer', description: 'Lines of context around each change, 0-8. Default 3.' },
        },
        required: ['a', 'b'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'json_query',
      description:
        'Reads one value out of a JSON file without loading the whole file into context: pass a path such as "scripts.dev", "dependencies.react" or "items.*.id". Without a query it lists the top-level keys with their types, sizes and array lengths. Use it for package.json, tsconfig, lockfiles, config and API fixtures; use grep for text that is not JSON.',
      parameters: {
        type: 'object',
        properties: {
          path: pathProp,
          query: { type: 'string', description: 'Dot path to the value, e.g. "scripts.build", "dependencies.react", "array.0.name", or "*" to map every item.' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description:
        'Creates a file or replaces it entirely, creating folders as needed. Send the whole contents. Replacing an existing file with much less text is refused unless overwrite is true, which catches half-read files.',
      parameters: {
        type: 'object',
        properties: {
          path: pathProp,
          content: { type: 'string', description: 'The exact text to write.' },
          overwrite: { type: 'boolean', description: 'Allow shrinking an existing file drastically. Use only when you mean to.' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description:
        'Makes targeted changes to an existing file: every old_string is replaced by its new_string. Read the file first and copy the text exactly. Several edits can be sent at once.',
      parameters: {
        type: 'object',
        properties: {
          path: pathProp,
          old_string: { type: 'string', description: 'Exact text to replace. Include enough context to be unique.' },
          new_string: { type: 'string', description: 'The replacement. Empty deletes it.' },
          replace_all: { type: 'boolean', description: 'Replace every occurrence instead of requiring a unique match.' },
          edits: {
            type: 'array',
            description: 'Several replacements in one call, applied in order.',
            items: {
              type: 'object',
              properties: {
                old_string: { type: 'string' },
                new_string: { type: 'string' },
                replace_all: { type: 'boolean' },
              },
              required: ['old_string', 'new_string'],
            },
          },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_lines',
      description:
        'Changes a file by line number: replace, delete or insert lines. Use read_file with numbered (or grep) first, then send only the new lines — the whole file is never resent. Several edits in one call are applied from the bottom up; they may not overlap. Content is re-joined exactly, so indentation is yours to send.',
      parameters: {
        type: 'object',
        properties: {
          path: pathProp,
          edits: {
            type: 'array',
            description: 'The changes, e.g. [{op:"replace",start_line:12,end_line:13,content:"new line"}].',
            items: {
              type: 'object',
              properties: {
                op: { type: 'string', description: '"replace", "delete" or "insert". Default: replace when content is sent, otherwise delete.' },
                start_line: { type: 'integer', description: 'First line of the range, 1-based (replace and delete).' },
                end_line: { type: 'integer', description: 'Last line of the range, inclusive. Default start_line.' },
                after_line: { type: 'integer', description: 'Insert after this line; 0 puts it at the top of the file.' },
                content: { type: 'string', description: 'The replacement text, or the text to insert. Omit it to delete the range.' },
              },
            },
          },
        },
        required: ['path', 'edits'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_many',
      description:
        'Makes exact text replacements across several files in one call. Every edit is checked before anything is written: if one old_string is missing or ambiguous, no file changes. Use it for a rename, a repeated pattern or a change that spans files; read the files first and copy each old_string exactly. An edit can also replace every occurrence in its file with replace_all.',
      parameters: {
        type: 'object',
        properties: {
          edits: {
            type: 'array',
            description: 'Up to 30 edits, each with path, old_string and new_string. Applied in order.',
            items: {
              type: 'object',
              properties: {
                path: pathProp,
                old_string: { type: 'string', description: 'Exact text to replace in that file.' },
                new_string: { type: 'string', description: 'The replacement. Empty deletes it.' },
                replace_all: { type: 'boolean', description: 'Replace every occurrence instead of requiring a unique match.' },
              },
              required: ['path', 'old_string', 'new_string'],
            },
          },
        },
        required: ['edits'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'grep',
      description:
        'Searches file contents like grep: a regular expression (or literal text), with line numbers and optional surrounding lines. Can return only the files or a per-file count, which is cheapest when you just need to know where something lives.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Regular expression, or literal text when regex is false.' },
          path: { ...pathProp, description: 'Folder to search inside. Omit for the whole workspace.' },
          pattern: { type: 'string', description: 'Only search files matching this glob, e.g. "*.ts".' },
          regex: { type: 'boolean', description: 'Treat query as a regular expression. Default true; pass false for literal text.' },
          case_sensitive: { type: 'boolean', description: 'Match case exactly. Default false.' },
          whole_word: { type: 'boolean', description: 'Match the pattern only as a whole word.' },
          context: { type: 'integer', description: 'Lines of context before and after each match, 0-6. Default 0.' },
          max_results: { type: 'integer', description: 'Maximum matches, default 60.' },
          mode: { type: 'string', description: '"content" (default), "files" for paths only, or "count" for per-file totals.' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_dir',
      description: 'Creates a folder, including parents. Safe when it already exists.',
      parameters: { type: 'object', properties: { path: pathProp }, required: ['path'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'move_file',
      description: 'Moves or renames a file or folder. Existing destinations are kept unless overwrite is true.',
      parameters: {
        type: 'object',
        properties: {
          from: { ...pathProp, description: 'Current path.' },
          to: { ...pathProp, description: 'New path.' },
          overwrite: { type: 'boolean', description: 'Replace a destination that already exists.' },
        },
        required: ['from', 'to'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_file',
      description: 'Deletes a file, or an empty folder. Deleting a folder with contents needs recursive true — ask the user before doing that.',
      parameters: {
        type: 'object',
        properties: {
          path: pathProp,
          recursive: { type: 'boolean', description: 'Delete a folder and everything inside it.' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_command',
      description:
        'Runs a shell command, or a list of them, in the workspace folder and returns the output and exit code of each. Use it for builds, tests, git, scripts, and reading or changing files. It cannot prompt, and it stops after the timeout. Give either command or commands. Each command of a list has its own shell: a cd or a variable does not carry over to the next, so join such steps with &&. A program one leaves running in the background goes on after the call.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'One command line to run, e.g. "npm test" or "git status".' },
          commands: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: MAX_COMMANDS, description: 'Instead of command: several command lines. The other parameters hold for all.' },
          mode: { type: 'string', enum: [...COMMAND_MODES], description: 'How a list runs: in turn until one fails (stop_on_error, the default), in turn whatever happens (continue), or all at once (parallel).' },
          cwd: { ...pathProp, description: 'Folder to run in. Omit for the workspace root.' },
          timeout_seconds: { type: 'integer', description: 'Deadline in seconds for the whole call, default 30, maximum 600 (7200 in the background).' },
          secrets: secretsProp,
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_search',
      description:
        'Searches the web, opens the strongest results and returns concrete evidence passages with their source URLs. Use those passages to answer the question directly and cite sources as [1], [2] after the claims; do not reply with a list of links. The app tries the paid search APIs configured in Settings first, then falls back to its built-in search; both return the same numbered source blocks. Use depth "auto" by default. Use "deep" only for hard research that needs several sources, comparisons or fact-checking; it is slower and costs more, and still returns evidence rather than a written answer. Use it for current information, news, products or anything you cannot answer from the workspace.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'What to search for, in natural language or keywords.' },
          max_results: { type: 'integer', description: 'How many results to return, 1-10. Default 6.' },
          site: { type: 'string', description: 'Only search this site, e.g. "react.dev" or "github.com".' },
          depth: {
            type: 'string',
            enum: ['auto', 'deep'],
            description: 'Search depth. auto is the default and right for ordinary lookups. deep is only for complex research across multiple sources; it is slower and costs more, and still returns sources and highlights, not an answer.',
          },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fetch_url',
      description:
        'Reads a web page or any http(s) address and returns a numbered source block ([1] title, Source: URL) followed by its text, with HTML markup stripped. Use the page as evidence, cite that source as [1] after the claims and do not merely repeat the link. Use it when the user gives you a link or asks about current information you cannot know.',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string', description: 'The full http:// or https:// address.' } },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'http_request',
      description: 'Calls an HTTP API and returns the status, a few headers and the body. Send JSON with the json field; it sets the content type. A secret saved for exactly this https host is added by itself, so leave its header out.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'The full http:// or https:// address.' },
          method: { type: 'string', description: 'GET, POST, PUT, PATCH, DELETE or HEAD. Default GET.' },
          headers: { type: 'object', description: 'Extra request headers as name/value pairs.' },
          json: { description: 'A JSON value to send as the body.' },
          body: { type: 'string', description: 'A raw string body, when it is not JSON.' },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'port_check',
      description:
        'Checks whether a TCP port accepts connections, without making an HTTP request. Use it to tell whether a dev server, database or other service is listening before you connect or report it as down. Host defaults to 127.0.0.1. A closed result can also mean a firewall or a service bound to another interface, not only that nothing is running.',
      parameters: {
        type: 'object',
        properties: {
          port: { type: 'integer', description: 'Port number, 1-65535.' },
          host: { type: 'string', description: 'Host to reach. Default "127.0.0.1".' },
          wait_seconds: { type: 'integer', description: 'Keep checking for up to this long, 0-30. Default 0 (one check).' },
        },
        required: ['port'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'wait_for_http',
      description:
        'Polls an http(s) URL until it answers with the expected status (and optional text), instead of sleeping and guessing. Use it after starting a dev server, waiting for a deploy or checking that a local page is really serving. Returns the status and how long it took; fails with the last result after the timeout.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'The full http:// or https:// address to poll.' },
          expected_status: { type: 'integer', description: 'Exact HTTP status to wait for. Omit or 0 for any 2xx-3xx answer.' },
          text: { type: 'string', description: 'Wait until the response body contains this text.' },
          timeout_seconds: { type: 'integer', description: 'Give up after this many seconds, 1-120. Default 30.' },
          interval_ms: { type: 'integer', description: 'Delay between attempts, 200-5000 ms. Default 500.' },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'download_file',
      description: 'Downloads a file from a URL into the workspace folder (up to 100 MB). It does not overwrite an existing file unless overwrite is true.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'The full http:// or https:// address.' },
          path: { ...pathProp, description: 'Where to save it, relative to the workspace folder.' },
          overwrite: { type: 'boolean', description: 'Replace the file if it is already there.' },
        },
        required: ['url', 'path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'git',
      description:
        'Runs a read-only git command in the workspace: status, diff, log, show, branch, remote, stash, blame, rev-parse, ls-files, grep, describe, tag, shortlog, reflog. What changes something, such as stash drop, asks the person first and is off in Plan mode. To change the repository, use run_command.',
      parameters: {
        type: 'object',
        properties: {
          subcommand: { type: 'string', description: 'The git subcommand, e.g. "status" or "log".' },
          args: { type: 'array', items: { type: 'string' }, description: 'Arguments, e.g. ["--oneline", "-5"].' },
          cwd: { ...pathProp, description: 'Folder to run in. Omit for the workspace root.' },
        },
        required: ['subcommand'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'system_info',
      description: 'Reports the computer and its current state: OS, user, CPU, memory, free disk, uptime, local time and the workspace path.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'clipboard_read',
      description: 'Reads the text currently on the system clipboard. Use it when the user says they copied something.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'clipboard_write',
      description: 'Puts text on the system clipboard, so the user can paste it elsewhere.',
      parameters: { type: 'object', properties: { text: { type: 'string', description: 'The text to copy.' } }, required: ['text'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_open',
      description:
        "Opens a page in the app's right-sidebar browser, which the person can also use: a URL or a bare address (google.com, localhost:3000). Use it to look something up, test a running dev server, or show the user a page. Then web_text, web_click and web_type work on that page.",
      parameters: {
        type: 'object',
        properties: { url: { type: 'string', description: 'The page to open, e.g. "https://example.com" or "localhost:3000".' } },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_navigate',
      description: 'Goes to another URL in the browser panel, keeping the same page and history. Opens the panel if it is not open yet.',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string', description: 'The page to open, e.g. "https://example.com" or "localhost:3000/settings".' } },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_info',
      description: 'Reports the browser page state: title, URL, ready state, viewport and scroll size, history availability, and counts of links, forms and images. Use it to check where you are.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_snapshot',
      description:
        'Lists the page structure: headings, then every visible link, button and form field with a usable CSS selector and its position. Start here before clicking or typing, because the selectors it returns can be passed straight to web_click and web_type.',
      parameters: {
        type: 'object',
        properties: { max_elements: { type: 'integer', description: 'Maximum interactive elements to list, 10-300. Default 120.' } },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_find',
      description: 'Searches the visible text of the page (or of one element) for a phrase and returns the number of matches with a snippet around each. Use it to check that something is on the page or to locate the right section.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Text to find, ignoring case.' },
          selector: { type: 'string', description: 'Only search inside this element.' },
          max_results: { type: 'integer', description: 'Maximum matches, 1-100. Default 20.' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_text',
      description: 'Returns the visible text of one element (by CSS selector), or of the whole page when no selector is given. Use it to read a heading, a card or a result without the whole page.',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS selector for the element, e.g. "main" or "#result".' },
          max_chars: { type: 'integer', description: 'Maximum characters, 200-50000. Default 20000.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_html',
      description: 'Returns the HTML markup of one element (by CSS selector) or of the whole document. Use it to check classes, attributes and structure, not to read prose.',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS selector for the element. Omit for the whole page.' },
          max_chars: { type: 'integer', description: 'Maximum characters, 200-80000. Default 30000.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_get',
      description: 'Reports one element in detail: tag, text, value, checked and disabled state, every attribute, whether it is visible, and its box. Use it to check a control before acting on it.',
      parameters: {
        type: 'object',
        properties: { selector: { type: 'string', description: 'CSS selector for the element.' } },
        required: ['selector'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_wait',
      description:
        'Waits until a selector exists, some text appears, or the URL contains a value, then reports how long it took. Set gone to true to wait for something to disappear. Use it after navigating, clicking or submitting instead of guessing that the page is ready.',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'Wait for this CSS selector to match.' },
          text: { type: 'string', description: 'Wait for the page text to contain this, ignoring case.' },
          url_includes: { type: 'string', description: 'Wait for the address to contain this, ignoring case.' },
          timeout_ms: { type: 'integer', description: 'Deadline in milliseconds, 100-20000. Default 5000.' },
          gone: { type: 'boolean', description: 'Wait for the condition to be false instead of true.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_press',
      description: 'Presses a key on the page, e.g. Enter, Tab, Escape, ArrowDown, Space or a single character. Optionally focuses a field first and holds Control, Shift, Alt or Meta.',
      parameters: {
        type: 'object',
        properties: {
          key: { type: 'string', description: 'The key: Enter, Tab, Escape, Backspace, Delete, ArrowUp/Down/Left/Right, Home, End, PageUp, PageDown, Space, or one character.' },
          selector: { type: 'string', description: 'Focus this element first.' },
          modifiers: { type: 'array', items: { type: 'string' }, description: 'Held keys: "control", "shift", "alt" or "meta".' },
        },
        required: ['key'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_hover',
      description: 'Moves the mouse over an element (selector or visible text) or a point, without clicking. Use it to open menus and tooltips that appear on hover.',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS selector for the element.' },
          text: { type: 'string', description: 'Visible text of the element.' },
          x: { type: 'number', description: 'Page x coordinate when there is no element.' },
          y: { type: 'number', description: 'Page y coordinate when there is no element.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_scroll',
      description: 'Scrolls the page up, down, left, right, to the top or bottom, or brings an element into view. Returns the new scroll position.',
      parameters: {
        type: 'object',
        properties: {
          direction: { type: 'string', description: '"down" (default), "up", "top", "bottom", "left" or "right".' },
          amount: { type: 'integer', description: 'Pixels to scroll; default is about one viewport.' },
          selector: { type: 'string', description: 'Bring this element into view instead of scrolling by direction.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_select',
      description: 'Chooses an option in a <select> field by value, visible label or index, and fires the change events the page expects.',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS selector for the select element.' },
          value: { type: 'string', description: 'The option value to choose.' },
          label: { type: 'string', description: 'The visible option text to choose.' },
          index: { type: 'integer', description: 'The option position, starting at 0.' },
        },
        required: ['selector'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_eval',
      description:
        'Runs JavaScript in the page and returns what it returns (use return). For checks the other tools cannot express: reading app state, computing values, testing a condition. It runs in the page the person sees, so do not submit forms or change data this way unless that is the point.',
      parameters: {
        type: 'object',
        properties: { code: { type: 'string', description: 'JavaScript statements, e.g. "return document.title" or "return [...document.querySelectorAll(\'li\')].length".' } },
        required: ['code'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_console',
      description: 'Returns the console messages and load errors the page produced since it opened, with their level. Check it after driving a page to catch JavaScript errors.',
      parameters: {
        type: 'object',
        properties: {
          limit: { type: 'integer', description: 'How many of the newest messages, 1-200. Default 50.' },
          clear: { type: 'boolean', description: 'Clear the collected messages after reading them.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_screenshot',
      description: 'Captures the browser page as a PNG, saves it in the workspace (by default in this chat\'s own folder) and shows it in the sidebar preview. Use it when the look of the page matters.',
      parameters: {
        type: 'object',
        properties: { path: { ...pathProp, description: 'Where to save the PNG, e.g. "docs/home.png". Omit it unless the person wants the file somewhere: it then stays in this chat\'s own folder.' } },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_forward',
      description: 'Goes forward one page in the browser panel, after web_back.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_reload',
      description: 'Reloads the page in the browser panel and waits for it to load. Use it after changing the app you are testing.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_click',
      description:
        'Clicks something on the page open in the browser panel. Give a CSS selector, visible text to match, or x and y coordinates. The sidebar cursor glides to the spot and clicks like a person.',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'A CSS selector, e.g. "button[type=submit]" or "#search"' },
          text: { type: 'string', description: 'Visible text of the link or button to click.' },
          x: { type: 'number', description: 'Page x coordinate in CSS pixels, when there is no selector.' },
          y: { type: 'number', description: 'Page y coordinate in CSS pixels.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_type',
      description: 'Types into a field on the page open in the browser panel, replacing what was there. By default it presses Enter afterwards.',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS selector for the input or textarea.' },
          text: { type: 'string', description: 'What to type.' },
          submit: { type: 'boolean', description: 'Press Enter afterwards. Default true.' },
        },
        required: ['selector', 'text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_back',
      description: 'Goes back one page in the sidebar browser.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'preview_close',
      description: 'Closes the file preview in the sidebar and puts the Files panel back on the file list.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'preview_reload',
      description: 'Reloads the file currently shown in the sidebar preview, so a changed HTML page, image or text file is read again.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'artifact_create',
      description:
        'Creates an artifact in .sircode/artifacts and opens it in the sidebar preview. It appears in the Artifacts panel with a page, slide deck, Word document or multi-file page. For a normal report send the inner HTML in html; for a page with its own CSS, JS and assets send files (one entry per file) and entry; for a presentation send kind "slides" and slides (title + body/html per slide); for a Word file send kind "document" and text (Markdown headings and bullets are kept).',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'The artifact title, also used for its file name.' },
          html: { type: 'string', description: 'The body HTML for a one-file page.' },
          description: { type: 'string', description: 'One line shown under the title.' },
          full_page: { type: 'boolean', description: 'Write html as a complete document instead of wrapping it.' },
          kind: { type: 'string', enum: ['page', 'slides', 'document'], description: 'What to build. Default page.' },
          files: {
            type: 'array',
            description: 'For a multi-file page: every file, with paths relative to the artifact folder.',
            items: {
              type: 'object',
              properties: {
                path: { type: 'string', description: 'e.g. "index.html" or "assets/style.css".' },
                content: { type: 'string', description: 'The whole file, as text.' },
              },
              required: ['path', 'content'],
            },
          },
          entry: { type: 'string', description: 'The file to open, default index.html.' },
          slides: {
            type: 'array',
            description: 'For kind slides: one entry per slide.',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string', description: 'Slide heading.' },
                body: { type: 'string', description: 'Slide text or simple HTML.' },
              },
              required: ['title'],
            },
          },
          text: { type: 'string', description: 'For kind document: the content, with # headings and - bullets.' },
        },
        required: ['title'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'artifact_update',
      description: 'Rewrites an existing artifact and shows the new version in the preview. Send the whole new body HTML, not a patch.',
      parameters: {
        type: 'object',
        properties: {
          path: { ...pathProp, description: 'The artifact path, e.g. ".sircode/artifacts/report.html" or "report.html".' },
          title: { type: 'string', description: 'A new title, when it should change.' },
          html: { type: 'string', description: 'The whole new body HTML.' },
          description: { type: 'string', description: 'One line shown under the title.' },
          full_page: { type: 'boolean', description: 'Write html as a complete document instead of wrapping it.' },
        },
        required: ['path', 'html'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'artifact_read',
      description: 'Returns the source of one artifact, by path. Use it before updating an artifact you did not just write.',
      parameters: { type: 'object', properties: { path: { ...pathProp, description: 'The artifact path.' } }, required: ['path'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'artifact_list',
      description: 'Lists the artifacts in .sircode/artifacts with their titles, sizes and when each was last changed.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'artifact_delete',
      description: 'Deletes one artifact file. Ask the user before deleting an artifact you did not create in this task.',
      parameters: { type: 'object', properties: { path: { ...pathProp, description: 'The artifact path.' } }, required: ['path'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'terminal_start',
      description:
        'Opens a terminal session that stays alive: a shell running in the workspace folder. Use it for anything interactive or step-by-step (a dev server, a REPL, a long build, a command that needs a follow-up). Write to it with terminal_write and read what it printed with terminal_read.',
      parameters: {
        type: 'object',
        properties: {
          cwd: { ...pathProp, description: 'Folder to open it in. Omit for the workspace root.' },
          shell: { type: 'string', description: 'Which shell to run: cmd, powershell, pwsh, bash, sh or zsh. Omit for the default.' },
          secrets: { ...secretsProp, description: 'Names of saved secrets everything in this terminal gets as environment variables, for example for a dev server. The person is asked.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'terminal_shell',
      description:
        'Switches an open terminal to another shell (cmd, powershell, pwsh, bash, sh, zsh), keeping its id. Use it when the command you need is written for a different shell. The app\'s sidebar terminal is one of these sessions too, so a person can use it as well.',
      parameters: {
        type: 'object',
        properties: {
          session: { type: 'string', description: 'The terminal id, e.g. "term-1".' },
          shell: { type: 'string', description: 'cmd, powershell, pwsh, bash, sh or zsh.' },
        },
        required: ['session', 'shell'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'terminal_write',
      description: 'Types a line into an open terminal and presses Enter. Read the result with terminal_read — this tool returns no output.',
      parameters: {
        type: 'object',
        properties: {
          session: { type: 'string', description: 'The terminal id from terminal_start, e.g. "term-1".' },
          input: { type: 'string', description: 'The line to type, e.g. "npm run dev".' },
          submit: { type: 'boolean', description: 'Press Enter afterwards. Default true; set false for a partial line.' },
        },
        required: ['session', 'input'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'terminal_read',
      description: 'Returns everything a terminal printed since the last read. With wait_seconds it waits a little for output to arrive, which is how to watch a running command.',
      parameters: {
        type: 'object',
        properties: {
          session: { type: 'string', description: 'The terminal id from terminal_start.' },
          wait_seconds: { type: 'integer', description: 'Wait up to this many seconds (max 10) for new output.' },
        },
        required: ['session'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'terminal_list',
      description: 'Lists open terminals with their folder, whether they are running and how long they have been idle.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'terminal_close',
      description: 'Closes a terminal and stops the process tree it started.',
      parameters: { type: 'object', properties: { session: { type: 'string', description: 'The terminal id to close.' } }, required: ['session'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'process_list',
      description: 'Lists running processes on the computer, with a pid, name and memory. Pass filter to narrow it, e.g. "node" or "chrome".',
      parameters: {
        type: 'object',
        properties: { filter: { type: 'string', description: 'Only processes whose row contains this text.' } },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'notify',
      description: 'Shows a desktop notification on the user\'s computer. Use it when a long job finishes or something needs their attention. Do not use it for small talk.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short heading, up to 80 characters.' },
          body: { type: 'string', description: 'One or two sentences of detail.' },
        },
        required: ['title'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'open_path',
      description:
        "Opens a file or folder from the workspace in the app's right sidebar. Images, video, audio, PDFs, HTML pages, text and code all preview there; a folder opens as a file list. Use it when the person should see the thing itself rather than read its contents in the chat. It changes and runs nothing.",
      parameters: { type: 'object', properties: { path: pathProp }, required: ['path'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'image_info',
      description:
        "Reads an image's properties without changing it: pixel size, format, channels, alpha, orientation, density and file size. Use it before cropping so the coordinates are in the right range.",
      parameters: { type: 'object', properties: { path: pathProp }, required: ['path'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'image_crop',
      description:
        'Crops a rectangle out of an image and can enlarge it up to 4x in the same step, which is how to zoom into a small detail. Coordinates are source pixels unless normalized is true (0-1 fractions, as returned by image_bbox). The result is saved in this chat\'s own folder and attached to the conversation when the model can see images, so look at it before describing what is there. Refuses a rectangle outside the image.',
      parameters: {
        type: 'object',
        properties: {
          path: pathProp,
          x: { type: 'integer', description: 'Left edge of the crop.' },
          y: { type: 'integer', description: 'Top edge of the crop.' },
          width: { type: 'integer', minimum: 1, description: 'Crop width.' },
          height: { type: 'integer', minimum: 1, description: 'Crop height.' },
          normalized: { type: 'boolean', description: 'Read x, y, width and height as 0-1 fractions of the image instead of pixels. Default false.' },
          scale: { type: 'number', minimum: 1, maximum: 4, description: 'Enlarge the crop by this factor after cutting it. Default 1; use 2-4 to zoom.' },
          output: { type: 'string', description: 'Where to save the result, e.g. "detail.webp". Default is an automatic name in this chat\'s own folder.' },
        },
        required: ['path', 'x', 'y', 'width', 'height'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'image_ocr',
      description:
        'Reads the text in an image or PDF with OCR; you choose the engine. local (default): Tesseract on this computer, private and free, pictures only, with per-line boxes and an overlay; set lang to the language actually in the picture. The others send the file to a service the person connected in Settings → AI providers: ocrspace (free key, up to 1 MB and 3 PDF pages), cloudflare (a vision model, pictures only, free daily allowance), mistral (paid, long PDFs, Markdown). Use a service for handwriting, photos, PDFs or when local reads badly, and local for private things. A region helps with small text.',
      parameters: {
        type: 'object',
        properties: {
          path: pathProp,
          engine: { type: 'string', enum: ['local', 'ocrspace', 'cloudflare', 'mistral'], description: 'Who reads. Default local.' },
          lang: { type: 'string', description: 'Tesseract language codes, e.g. "eng", "pol" or "eng+pol". Local default eng; ocrspace finds it when left out.' },
          table: { type: 'boolean', description: 'Keep tables and lines (services).' },
          model: { type: 'string', description: 'A model of the service; for ocrspace "3" is its most accurate.' },
          x: { type: 'integer', description: 'Optional left edge of a region to read.' },
          y: { type: 'integer', description: 'Optional top edge of a region to read.' },
          width: { type: 'integer', minimum: 1, description: 'Optional region width.' },
          height: { type: 'integer', minimum: 1, description: 'Optional region height.' },
          normalized: { type: 'boolean', description: 'Read region coordinates as 0-1 fractions. Default false.' },
          output: { type: 'string', description: 'Where to save the overlay. Default is an automatic name in this chat\'s own folder.' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'image_bbox',
      description:
        'Finds things in an image by name with a zero-shot detector (OWL-ViT): pass ordinary labels such as "dog", "red car", "button". Returns each match with a score and a box, and saves an annotated copy. Scores are model confidence, not certainty: keep threshold around 0.03-0.05 for UI screenshots and 0.1-0.25 for photos, and check the boxes visually. The first call downloads the model (hundreds of MB) and can take minutes; later calls are much faster.',
      parameters: {
        type: 'object',
        properties: {
          path: pathProp,
          labels: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 12, description: 'What to look for, one phrase per item.' },
          threshold: { type: 'number', minimum: 0.01, maximum: 0.9, description: 'Minimum confidence. Default 0.05.' },
          max: { type: 'integer', minimum: 1, maximum: 100, description: 'Keep at most this many boxes. Default 30.' },
          output: { type: 'string', description: 'Where to save the annotated copy. Default is an automatic name in this chat\'s own folder.' },
        },
        required: ['path', 'labels'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'generate_image',
      description:
        'Creates a picture, or a new one from reference pictures. Uses the connected image API, or Cloudflare Workers AI for a @cf/ model or when it is the only one connected (both spend the person\'s allowance); with neither, a free default service (max 768 px, small watermark, no references). Cloudflare models: @cf/black-forest-labs/flux-1-schnell (default; fast; steps up to 8; no size or other settings), flux-2-klein-4b (default with references; up to 4; width, height, seed), flux-2-klein-9b and flux-2-dev (finer, dearer; dev takes steps and guidance), @cf/leonardo/phoenix-1.0 and lucid-origin (steps, guidance, size, seed, negative_prompt on phoenix). Give only settings the model takes: others are refused with a reason. Write a concrete prompt. The picture is saved, attached to the reply and shown to you; look at it before describing it.',
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'What the picture should show, in detail.' },
          size: { type: 'string', enum: ['1024x1024', '1536x1024', '1024x1536'], description: 'Shape of the picture. Default 1024x1024.' },
          width: { type: 'integer', minimum: 64, maximum: 4096, description: 'Exact width in pixels, instead of size.' },
          height: { type: 'integer', minimum: 64, maximum: 4096, description: 'Exact height in pixels, instead of size.' },
          model: { type: 'string', description: 'An image model. Default as above, or the connection\'s first.' },
          steps: { type: 'integer', minimum: 1, maximum: 100, description: 'Diffusion steps: more is finer and dearer.' },
          guidance: { type: 'number', minimum: 0, maximum: 30, description: 'How closely to keep to the prompt.' },
          seed: { type: 'integer', minimum: 0, description: 'The same seed and settings give the same picture.' },
          negative_prompt: { type: 'string', description: 'What should not be in it.' },
          reference_images: { type: 'array', items: { type: 'string' }, maxItems: 4, description: 'Images in the workspace to start from or edit. Name them in the prompt as image 0, image 1.' },
          strength: { type: 'number', minimum: 0, maximum: 1, description: 'For image-to-image models: how far from the reference.' },
          extra: { type: 'object', description: 'Further settings of the model, sent as they are, e.g. {"quality": "high"}.' },
          path: { ...pathProp, description: 'Where to save it, e.g. "images/cover.png". Default is an automatic name in this chat\'s own folder; give a path when the project uses the picture.' },
        },
        required: ['prompt'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'transcribe_audio',
      description:
        'Transcribes speech from an audio file in the workspace or from an http(s) URL, using an audio API the person connected in Settings → AI providers (Used for: Audio). Accepts mp3, mp4, m4a, wav, webm, ogg and flac up to 25 MB. Returns the text; set language when it is known for better accuracy. This spends the person\'s credits.',
      parameters: {
        type: 'object',
        properties: {
          path: { ...pathProp, description: 'Audio file in the workspace. Give this or url.' },
          url: { type: 'string', description: 'An http(s) address of the audio file. Give this or path.' },
          language: { type: 'string', description: 'ISO language code, e.g. "pl" or "en". Optional.' },
          model: { type: 'string', description: 'A transcription model from the connection, e.g. whisper-1. Default is chosen for you.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'speak',
      description:
        'Reads text aloud with an audio API the person connected in Settings → AI providers (Used for: Audio). Saves an mp3 in the workspace and returns its path, which can then be opened in the sidebar or sent to the person. Use it for narration, voiceovers or pronunciation. This spends the person\'s credits.',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'What to say, up to 4,000 characters.' },
          voice: { type: 'string', enum: ['alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer'], description: 'Voice to use. Default alloy.' },
          model: { type: 'string', description: 'A speech model from the connection, e.g. tts-1. Default is chosen for you.' },
          path: { ...pathProp, description: 'Where to save the mp3. Default is an automatic name in this chat\'s own folder.' },
        },
        required: ['text'],
      },
    },
  },
  DECIDE_TOOL,
  VOICE_SETTINGS_TOOL,
  {
    type: 'function',
    function: {
      name: 'read_history',
      description:
        'Reads this chat\'s messages word for word. Without a query it returns the newest X messages; set order "oldest" for chronological reading. A query uses ranked search by default (terms, quoted phrases, all/any) and can be narrowed by role, dates, quick literal mode or exact mode. For everything the person asked, use role "user" with view "list": one dated line each, up to 200 at once. Every message includes a [msg:id] citation. Use messageId to fetch exactly one message, optionally with context messages on each side; a long one comes in parts, by offset. This tool reads only the current chat; use search_chats and read_chat for other chats.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Words or a quoted phrase to find. Leave it out to read the newest messages.' },
          mode: { type: 'string', enum: ['ranked', 'quick', 'exact'], description: 'ranked (default) weighs terms and relevance; quick is a literal substring; exact requires the whole phrase.' },
          match: { type: 'string', enum: ['all', 'any'], description: 'In ranked mode, require all terms (default) or any term.' },
          role: { type: 'string', enum: ['user', 'assistant', 'app'], description: 'user: only what the person wrote; assistant: only replies; app: notices of the app and messages from other agents.' },
          from: { type: 'string', description: 'From this day or time on, on the person\'s clock: 2026-12-31, 2026-12 or 2026-12-31T18:30.' },
          to: { type: 'string', description: 'Up to this day or time. A day counts whole: for one day, give it as from and to.' },
          view: { type: 'string', enum: ['full', 'list'], description: 'full (default) shows the text; list shows one short dated line per message.' },
          messageId: { type: 'string', description: 'Return exactly this message by id, ignoring the query and paging.' },
          context: { type: 'integer', minimum: 0, maximum: 10, description: 'With messageId, also return this many messages before and after it. Default 0.' },
          limit: { type: 'integer', minimum: 1, maximum: 200, description: 'How many messages to return: up to 50, default 20; in a list up to 200, default 100.' },
          offset: { type: 'integer', minimum: 0, description: 'How many matching messages to skip; with messageId, the character to go on from. Default 0.' },
          order: { type: 'string', enum: ['ranked', 'newest', 'oldest'], description: 'Result order. Default ranked for a query, newest when browsing.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_chats',
      description:
        'Searches the person\'s entire chat history, including other chats. Use ranked mode for broad questions (terms are weighted with title matches and recency), quick for a literal phrase, and exact for one exact phrase. Results include a short snippet plus [chat:id msg:id] citations. Narrow with conversationId, project, role, from/to and match "all"/"any"; page with offset. Set in to "work" to search what was done instead of what was said: tool calls with their files, commands and results. For a list of prompts over some days, leave query out and use role "user" with view "list". Use read_chat to open a full message or its surrounding context.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Words or a quoted phrase to find. Leave empty for the newest messages across chats.' },
          mode: { type: 'string', enum: ['ranked', 'quick', 'exact'], description: 'ranked (default) weighs terms and relevance; quick is a literal substring; exact requires the whole phrase.' },
          match: { type: 'string', enum: ['all', 'any'], description: 'In ranked mode, require all terms (default) or any term.' },
          conversationId: { type: 'string', description: 'Only search this chat; "this" is the current one. Omit to search every chat.' },
          project: { type: 'string', description: 'Only chats of this project, by name or id.' },
          in: { type: 'string', enum: ['messages', 'work'], description: 'messages (default), or work: the tool calls of the replies.' },
          order: { type: 'string', enum: ['ranked', 'newest', 'oldest'], description: 'Default ranked for a query, newest without one.' },
          view: { type: 'string', enum: ['full', 'list'], description: 'full (default) shows the text; list shows one short dated line per message.' },
          role: { type: 'string', enum: ['user', 'assistant', 'app'], description: 'user: only what the person wrote; assistant: only replies; app: notices of the app and messages from other agents.' },
          from: { type: 'string', description: 'From this day or time on, on the person\'s clock: 2026-12-31, 2026-12 or 2026-12-31T18:30.' },
          to: { type: 'string', description: 'Up to this day or time. A day counts whole: for one day, give it as from and to.' },
          limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Results per page: up to 30, default 12; in a list up to 200, default 100.' },
          offset: { type: 'integer', minimum: 0, description: 'How many ranked results to skip.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_chat',
      description:
        'Reads exact messages from one chat: by messageIds for precise quotes, around a message for its surrounding context, or a page, with query, role, dates and order. Set work to see the tool calls of the replies too. Without id it reads the current chat. Every message is returned with its [msg:id] citation and timestamp. Use after search_chats when the snippet is not enough.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'The chat id from search_chats or list_chats. Defaults to this chat.' },
          messageIds: { type: 'array', items: { type: 'string' }, description: 'Up to 10 exact message ids to return.' },
          around: { type: 'string', description: 'Return this message and the messages before/after it.' },
          query: { type: 'string', description: 'Only messages in that chat containing this phrase.' },
          role: { type: 'string', enum: ['user', 'assistant', 'app'], description: 'For a page: whose messages.' },
          from: { type: 'string', description: 'For a page: from this day or time on, on the person\'s clock.' },
          to: { type: 'string', description: 'For a page: up to this day or time; a day counts whole.' },
          order: { type: 'string', enum: ['newest', 'oldest'], description: 'For a page. Default newest.' },
          work: { type: 'boolean', description: 'Also show the tool calls of each reply: input and result.' },
          before: { type: 'integer', minimum: 0, maximum: 20, description: 'Messages before the around message. Default 4.' },
          after: { type: 'integer', minimum: 0, maximum: 20, description: 'Messages after the around message. Default 4.' },
          limit: { type: 'integer', minimum: 1, maximum: 40, description: 'Page size for query or newest messages. Default 20.' },
          offset: { type: 'integer', minimum: 0, description: 'How many matching messages to skip; with one messageIds entry, the character to go on from.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'chat_usage',
      description:
        'Reports what chats spent and cost: replies, tool calls, estimated tool tokens, input and output tokens, cache reads and writes, thinking tokens and cost in USD. Without id it covers every chat and returns totals plus a ranked list; with id it reports one chat (list_chats gives ids). Narrow with from/to dates and choose the ranking with sort. With explain it returns the /usage report instead: what uses the most of the limits, how to use less, and how full the plan is.',
      parameters: {
        type: 'object',
        properties: {
          explain: { type: 'boolean', description: 'Return what used the most in the last day and week, with fixes and plan limits. The other options are ignored.' },
          id: { type: 'string', description: 'A chat id from list_chats. Omit to report every chat.' },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 50,
            description: 'How many chats to list. Totals still cover every chat in scope. Default 20.',
          },
          sort: { type: 'string', enum: ['cost', 'tokens', 'recent'], description: 'Ranking of the chats list. Default cost (most expensive first).' },
          from: { type: 'string', description: 'Only replies on or after this date/time (ISO date or epoch milliseconds).' },
          to: { type: 'string', description: 'Only replies on or before this date/time (ISO date or epoch milliseconds).' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'save_fact',
      description:
        'Saves one small, durable fact about the user: their name, age, city, language, job, family and relationships (for example "has a 14-year-old son"), how they like answers, a standing preference. Family details count even when they appear only as background to a gift, trip or purchase question. Call it as soon as you learn one, without waiting to be asked, and call it again with the same topic to correct it. Saved facts are shown to you at the start of every conversation.',
      parameters: {
        type: 'object',
        properties: {
          topic: { type: 'string', description: 'A short label, e.g. "name", "age", "languages", "answer style".' },
          value: { type: 'string', description: 'The fact itself, in one sentence.' },
        },
        required: ['topic', 'value'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_fact',
      description: 'Forgets one saved fact about the user. Use it when a fact was wrong or is no longer true.',
      parameters: { type: 'object', properties: { topic: { type: 'string', description: 'The topic of the fact to forget.' } }, required: ['topic'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_notes',
      description:
        'Lists the notes you keep about the user: title, short description and when each was last updated. A note is one topic (hobbies, the current project, all projects, past work, learning progress, and so on). The text is not loaded until you read a note.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_note',
      description: 'Reads one note in full, by its title. Its text is Markdown. Read it before relying on something from the note index.',
      parameters: { type: 'object', properties: { title: { type: 'string', description: 'The note title, as list_notes shows it.' } }, required: ['title'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'save_note',
      description:
        'Creates a note, or replaces its description and text. Keep one topic per note, with a short description that says what is inside, and write the text in Markdown as short bullets (one point per line). Use it when the user tells you something worth keeping across chats, or to rewrite a note that is out of date.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'A short title, e.g. "Hobbies" or "Spanish lessons".' },
          description: { type: 'string', description: 'One line saying what the note holds, shown in the index.' },
          content: { type: 'string', description: 'The whole note text. Left out, the existing text is kept.' },
        },
        required: ['title'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'append_note',
      description: 'Adds Markdown text (short bullet points) to the end of an existing note, keeping what is already there. Use it for progress and new developments.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'The note title.' },
          text: { type: 'string', description: 'The text to add.' },
        },
        required: ['title', 'text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_note',
      description: 'Deletes a note that is no longer true or useful.',
      parameters: { type: 'object', properties: { title: { type: 'string', description: 'The note title.' } }, required: ['title'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'spawn_subagent',
      description:
        'Starts a helper with its own session, tools and system prompt to work on one part of the task in parallel with you. Give it a task that is complete on its own: it cannot ask the person questions, and its last answer is what you get back. Use it for independent work (several files, several checks, a long search), not for the next step that depends on yours. The chat has a limit on how many helpers may work at once; when it is reached, wait for one or do the work yourself. The helper stays saved after it finishes, and you can stop, resume, steer or delete it.',
      parameters: {
        type: 'object',
        properties: {
          task: { type: 'string', description: 'The full task, with everything the helper needs to know and what to report back.' },
          title: { type: 'string', description: 'A short name shown on the list, e.g. "Restyle the settings page". Defaults to the first line of the task.' },
          model: { type: 'string', description: 'Optional model id, when a cheaper or stronger one fits the task; list_models shows them with the efforts each accepts. Defaults to yours.' },
          effort: { type: 'string', enum: [...EFFORT_LEVELS], description: 'Optional reasoning effort for this helper, one its model accepts. Defaults to yours when the model takes it.' },
          tools: {
            type: 'array',
            items: { type: 'string' },
            description: 'Tool categories the helper starts with, e.g. ["browser"]. It has the core tools anyway and can open more itself.',
          },
        },
        required: ['task'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'spawn_history_researcher',
      description:
        'Starts a cheap subagent whose only job is to search the person\'s chat history with search_chats and read_chat, then report a compact answer with exact quotes and [chat:id msg:id] citations. Use it for broad research across many chats or when you want a cheap helper to gather and summarise evidence; give it a complete question. It runs in the background: use wait_subagent to get the report. It cannot edit files or talk to the person.',
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string', description: 'What to find out from the chat history, with any names, dates or constraints that matter.' },
          title: { type: 'string', description: 'A short name for the researcher. Defaults to the question.' },
        },
        required: ['question'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_subagents',
      description:
        'Lists this chat\'s subagents with their status (running, idle, stopped, error), task and last answer. Use it to see what the helpers are doing or to collect results. Idle does not mean gone: their sessions stay until deleted.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'send_subagent_message',
      description:
        'Gives a subagent more work. mode "queue" (the default) waits until its current answer finishes; mode "steer" changes the direction of the run that is in progress. An idle or stopped subagent starts again with the message. The message is also kept in its transcript.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'The subagent id from spawn_subagent or list_subagents.' },
          message: { type: 'string', description: 'The new task or the direction change.' },
          mode: { type: 'string', enum: ['queue', 'steer'], description: '"queue" waits for the current run to finish; "steer" joins it at the next step.' },
        },
        required: ['id', 'message'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'stop_subagent',
      description:
        'Stops a running subagent at its next step. Omit id to stop every subagent working in this chat. Their work and transcripts stay, and resume_subagent starts one again.',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string', description: 'The subagent id. Omit to stop all of them.' } },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'resume_subagent',
      description: 'Starts an idle, stopped or failed subagent again, from its transcript. Optionally give it a new task at the same time.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'The subagent id.' },
          task: { type: 'string', description: 'Optional new task to add before it starts.' },
        },
        required: ['id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_subagent',
      description: 'Deletes a subagent and its whole transcript for good. Stop it first if it is still working. This cannot be undone.',
      parameters: { type: 'object', properties: { id: { type: 'string', description: 'The subagent id.' } }, required: ['id'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'wait_subagent',
      description:
        'Waits for a subagent to finish and returns its answer. Use it when your next step depends on that result; otherwise keep working and collect the answer later with list_subagents.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'The subagent id.' },
          timeout_seconds: { type: 'integer', description: 'How long to wait, 5-600 seconds. Default 60.' },
        },
        required: ['id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_chats',
      description:
        'Creates one or more separate chats and, when a task is given, starts each chat\'s first reply immediately in the background. Every chat is saved in the sidebar and runs independently with its own model and thinking effort, in this chat\'s project. Use it ONLY when the person explicitly asks you to create chats, open chats, or run the same task in several chats (for example "make five chats with deepseek, each at a different thinking effort"). Do not use it instead of subagents for hidden help, and do not fan out ordinary requests. There is no cap on how many chats run in parallel, and they never count toward the subagent limit. Omit task to create an empty chat without starting a reply.',
      parameters: {
        type: 'object',
        properties: {
          chats: {
            type: 'array',
            description: 'The chats to create. Each has its own model and effort; they all share this chat\'s project.',
            items: {
              type: 'object',
              properties: {
                task: { type: 'string', description: 'The first prompt for this chat, sent as its own reply. Omit to leave the chat empty.' },
                title: { type: 'string', description: 'Optional name shown in the sidebar. Defaults to the first line of the task.' },
                model: {
                  type: 'string',
                  description: 'Optional model id from list_models, e.g. "deepseek-v4.1-flash". Defaults to this chat\'s model.',
                },
                effort: {
                  type: 'string',
                  enum: [...EFFORT_LEVELS],
                  description: 'Optional thinking effort for this chat. Defaults to this chat\'s effort when the model accepts it.',
                },
              },
              required: [],
            },
          },
        },
        required: ['chats'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_chats',
      description:
        'Lists this account\'s chats with their ids, titles, models, project, pinned and archived state, pinned first. Use query to find chats by title words or an exact id. Use it when the person asks what chats exist, or before open_chat, start_chat, update_chat or delete_chat so you have the right id.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Optional words to find in titles, or an exact chat id.' },
          limit: { type: 'integer', description: 'How many chats to show, 1-50. Default 20.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_projects',
      description:
        'Lists this account\'s projects with their ids, names, workspace folders, chat counts and a short preview of their instructions. Use it before update_chat when moving a chat into a project, or when the person asks what projects exist.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_models',
      description:
        'Lists the models this app may use: id, name, provider, accepted thinking efforts, image support, context and price. There can be hundreds, so give a query when you look for one. Use it before choosing a model for create_chats, start_chat, update_chat, spawn_subagent or schedule_task.',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string', description: 'Words to find, e.g. "glm", "openrouter kimi", "free" or "new". Leave it out for the first ones.' } },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'open_chat',
      description:
        'Opens an existing chat in the app so the person sees it. Use it only when they ask to open or switch to a chat. It does not start a reply; use start_chat to give that chat work.',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string', description: 'The chat id from list_chats or create_chats.' } },
        required: ['id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'start_chat',
      description:
        'Starts a new reply in an existing chat immediately, optionally with a different model or thinking effort. Use it only when the person explicitly asks you to activate, continue or run that chat with a task. It runs in the background beside this reply; if that chat is already replying, the new reply replaces the old one. Use add_prompt_to_queue instead when the work should wait for this reply.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'The chat id from list_chats or create_chats.' },
          content: { type: 'string', description: 'The prompt to send in that chat.' },
          model: {
            type: 'string',
            description: 'Optional model id from list_models. Defaults to the model saved on that chat.',
          },
          effort: { type: 'string', enum: [...EFFORT_LEVELS], description: 'Optional thinking effort for this reply and the ones after it. Defaults to the one saved on that chat.' },
        },
        required: ['id', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_chat',
      description:
        'Changes an existing chat: its title, saved model, thinking effort, pinned state, archived state or project. Use list_projects first when moving it. Use it only when the person explicitly asks to rename, pin, unpin, archive, unarchive, change the model or effort or move a chat. It does not start a reply.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'The chat id from list_chats.' },
          title: { type: 'string', description: 'The new title, at most 80 characters.' },
          model: {
            type: 'string',
            description: 'The model saved for this chat and used by its next reply: an id from list_models.',
          },
          effort: { type: 'string', enum: [...EFFORT_LEVELS], description: 'The thinking effort saved for this chat, from its next reply on.' },
          pinned: { type: 'boolean', description: 'True pins the chat to the top; false unpins it.' },
          archived: { type: 'boolean', description: 'True hides the chat under Archived; false restores it to the normal list.' },
          projectId: {
            type: 'string',
            description: 'Move the chat into this project id. Use "none" to remove it from its project.',
          },
        },
        required: ['id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'duplicate_chat',
      description:
        'Copies an existing chat and its visible messages, context marks and usage into a new chat named “… (copy)”. The copy has no prompt queue, subagents or running reply. Use it only when the person asks for a copy of a chat; it does not start a reply.',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string', description: 'The chat id from list_chats.' } },
        required: ['id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_chat',
      description:
        'Permanently deletes an existing chat with its messages, prompt queue and helpers. Use it ONLY when the person explicitly asks to delete that chat. It cannot be undone, and it cannot delete the chat that is running this reply.',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string', description: 'The chat id from list_chats.' } },
        required: ['id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_prompt_queue',
      description:
        'Lists the prompts queued for this chat, in the order they will be sent. The top item sends when the current reply finishes. Use it when the person asked you to show or manage the queue, or while maintaining a staged plan for a very large task. Use it before editing, moving or removing one so you have its id. Lines at the top of a prompt, /model, /effort and /mode, say what it is sent with.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_prompt_to_queue',
      description:
        'Adds a follow-up prompt to this chat\'s queue — at the end, or at position when given (1 sends next). It is sent automatically after the current reply and any prompts already ahead of it. Use the queue ONLY when the person explicitly asked you to queue or manage prompts, OR when the request is so large that it must be split into stages (for example, "build the whole app at once"). In that case, plan the stages, keep each one small and self-contained, queue them in order, and finish this reply so the next one sends. If a stage is still too long when it runs, split it further into more queued stages. Never use it to split an ordinary request.',
      parameters: {
        type: 'object',
        properties: {
          content: { type: 'string', description: 'The prompt as it should be sent. To choose what it runs with, start it with lines of their own: /model <id from list_models>, /effort <level>, /mode <auto|guarded|ask|plan>. Without /effort a named model uses its default; without /model it goes with the model the chat has by then.' },
          position: { type: 'integer', description: 'Optional place in the queue; 1 is the front, past the end appends.' },
        },
        required: ['content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_queued_prompt',
      description:
        'Rewrites a queued prompt, moves it to another position, or both. Position 1 sends next. Use it only when the person asked you to manage the queue, or while maintaining the stages of a very large task. Use the id from list_prompt_queue.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'The queued prompt id.' },
          content: { type: 'string', description: 'The new prompt text, when it should change. Its /model, /effort and /mode lines at the top change the same way; those you leave out stay as they are, and content of such lines alone changes only them.' },
          position: { type: 'integer', description: 'The new 1-based position, when it should move.' },
        },
        required: ['id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'remove_queued_prompt',
      description:
        'Removes one prompt from the queue so it will not be sent, or every waiting prompt when id is omitted (the current reply is not stopped). This cannot be undone. Use it only when the person asked you to manage the queue, or while maintaining the stages of a very large task.',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string', description: 'The queued prompt id. Omit to clear the whole queue.' } },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'send_message',
      description:
        'Sends a message to another agent: a helper of this chat, the chat itself ("main"), or another chat. Use it to share findings, answer a question or coordinate. It arrives in the work the other is doing, or wakes it when it is idle; any reply arrives as a message to you.',
      parameters: {
        type: 'object',
        properties: {
          to: { type: 'string', description: '"main" (the chat a helper works for), "parent" (the helper that started you), or a title or id from list_agents.' },
          message: { type: 'string', description: 'What to say, up to 8000 characters. The other agent does not see your conversation, so make it complete.' },
        },
        required: ['to', 'message'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_agents',
      description: 'Lists the agents you can write to with send_message: helpers and chats, whether each is working, and what it is doing.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'wait_for',
      description:
        'Waits for something to happen and wakes you in this chat when it does. Use it whenever the next step depends on an event you do not control: the person asks for something "when" or "once" it happens, they must first do something in an app, or another program must write, finish or come back. Not for your own background tasks (you are told anyway), a server ready in seconds (wait_for_http) or a clock time (schedule_task). Give a path to watch a file or folder, or a tool with its input: the app repeats that call until its answer is what you wait for. It returns at once (or says that it is so already); the wait is a background task, needs no model meanwhile, and ends by itself after timeout_seconds; it is lost when the app closes. For example, the person ending Play mode in Roblox Studio is the Studio connector\'s tool that tells the mode, until its answer matches the edit mode. The repeated call must only look and change nothing.',
      parameters: {
        type: 'object',
        properties: {
          what: { type: 'string', description: 'What you wait for, in a few words the person understands, e.g. "Play mode in Roblox Studio is off".' },
          path: { ...pathProp, description: 'The file or folder to watch. Leave it out when you give a tool.' },
          tool: { type: 'string', description: 'The tool to repeat: run_command, git, process_list, port_check, http_request, fetch_url, grep, terminal_read, web_text and others that look, or the full name of a connector tool.' },
          input: { type: 'object', description: 'The input of that tool. For run_command one command.' },
          until: { type: 'string', enum: ['created', 'changed', 'deleted', 'new_line', 'matches', 'not_matches', 'succeeds', 'fails'], description: 'For a path: created, changed, deleted, new_line (a line written from now on matches pattern) or matches (any line does). For a tool: its answer matches, not_matches (the pattern) or changed, or the call succeeds or fails. Default: matches with a pattern, else changed.' },
          pattern: { type: 'string', description: 'A regular expression, whatever the case.' },
          every_seconds: { type: 'integer', description: 'How often to look. Default 2 for a path, 5 for a tool; more for a slow or outside service.' },
          timeout_seconds: { type: 'integer', description: 'Give up after this many seconds. Default 7200, at most 86400.' },
        },
        required: ['what'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'task_output',
      description:
        'Returns the status and output of a background task. By default it waits for the task to finish, up to timeout_seconds; pass block: false to look without waiting. You are notified when a task ends anyway, so use it only when your next step needs the result now.',
      parameters: {
        type: 'object',
        properties: {
          task_id: { type: 'string', description: 'The task id from the call that started it or from list_tasks.' },
          block: { type: 'boolean', description: 'Wait for the task to finish. Default true.' },
          timeout_seconds: { type: 'integer', description: 'How long to wait, 1-600 seconds. Default 30.' },
        },
        required: ['task_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'task_stop',
      description: 'Stops a background task: a command is killed with everything it started, a tool’s result is dropped, a helper or another chat stops working.',
      parameters: { type: 'object', properties: { task_id: { type: 'string', description: 'The task id.' } }, required: ['task_id'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_tasks',
      description: 'Lists this chat’s background tasks, running ones first: commands, tools, waits, helpers and chats, with their ids and how they ended.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  ...SCHEDULE_TOOLS,
  ...COMPUTER_USE_TOOLS,
  ...BROWSER_TOOLS,
]

/** Every tool, for code that still sends them all; the catalog decides what a reply gets. */
export const TOOLS = ALL_TOOLS

/** `from` is the tool that gave it. */
export type ToolImage = { name: string; dataUrl: string; from?: string }

/** Paths outside the chat's folder: true once the person said yes or without a folder, 'auto' for all but those where the app's own keys could be. */
export type AllowOutside = boolean | 'auto'

export type ToolOutcome = {
  output?: string
  error?: string
  launches?: ChatLaunch[]
  open?: string
  chatsChanged?: ChatsChanged
  /** The skill read_skill opened, for the chat to remember. */
  skillRead?: string
  /** Pictures the tool made, for the model to look at in this reply. */
  images?: ToolImage[]
  /** The complete result for a file, when the answer is a shorter reading of it. */
  file?: { text: string; extension: string; summary: string }
  /** What a call to another model cost, for the chat's usage. */
  spent?: { model: string; tokens: number; cost: number; requests: number }
  /** Workspace files to show in the chat, with preview and download links. */
  attachments?: MessageAttachment[]
  /**
   * The absolute path a tool was stopped from reaching because it is outside
   * the chat's folder. The reply asks the person, then runs the tool again.
   */
  outside?: string
  /** The app's own keys could be there, so that is asked in every mode. */
  outsideKeys?: true
}


const OFFLINE = 'The local file service is not running, so the user\'s files cannot be reached. Open the Sir Code desktop app and try again.'

/**
 * Runs one tool call and returns what it produced, or why it did not. `root`
 * is the folder of the chat's project; without one the desktop app's own
 * workspace is used.
 */
/** Whether this OCR call chose a service, not the reader on this computer. */
const sentAway = (input: unknown) => {
  const engine = (input as { engine?: unknown } | null)?.engine
  return typeof engine === 'string' && engine !== '' && engine !== 'local'
}

export async function runTool(
  env: Env,
  name: string,
  input: unknown,
  root?: string,
  owner?: string,
  /** chat is whose browser page and preview the call uses. startedBy marks a command, see tasks.mjs. secretUse says which secrets the call may use; saving marks the app's own copy of a result. memoryKey names the reply, so a subfolder's SIR.md is shown to it once; checkpoint is where its file changes are kept. auto says the call runs in Auto, whatever was allowed. */
  access: { chat?: string; fullAccess?: boolean; allowOutside?: AllowOutside; auto?: boolean; full?: boolean; timeoutMs?: number; memoryKey?: string; checkpoint?: CheckpointRef; startedBy?: string; secretUse?: SecretUse; saving?: boolean } = {},
): Promise<ToolOutcome> {
  const missing = notHere(env, name)
  if (missing) return { error: missing }
  if (!TOOLS.some((tool) => tool.function.name === name)) return { error: `There is no tool called ${name}.` }
  // A chat with no folder has the whole computer, but the places of the app only with a yes.
  const allowOutside: AllowOutside = access.allowOutside === true || ((access.fullAccess || access.allowOutside === 'auto') && 'auto')
  if (name === 'voice_settings') return runVoiceSettings(env, owner, input)
  // These call a person's connected image or audio API or OpenCode, so the key stays
  // in the Worker and only the finished file goes to the desktop service.
  if (name === 'generate_image' || name === 'transcribe_audio' || name === 'speak' || name === 'decide' || (name === 'image_ocr' && sentAway(input))) {
    if (!owner) return { error: 'Sign in to use this tool: its API connection belongs to an account.' }
    const result = await runApiTool(env, owner, name, input, { ...(root ? { root } : {}), ...(access.chat ? { chat: access.chat } : {}) }, allowOutside, access.checkpoint, access.allowOutside === 'auto' ? 'auto' : access.allowOutside === true && Boolean(access.auto))
    if (result) return result
  }
  // A command or a slow site may take its full deadline plus the time to start;
  // the service enforces the real limit, so this only stops a hung connection.
  const deadline = access.timeoutMs ?? defaultTimeoutMs(name)
  let response: Response
  try {
    response = await callService(env, '/tool', {
      json: { name, input: input ?? {}, ...(access.chat ? { chat: access.chat } : {}), ...(root ? { root } : {}), allowOutside, ...(access.auto ? { auto: true } : {}), ...(access.full ? { full: true } : {}), ...(access.memoryKey ? { memoryKey: access.memoryKey } : {}), ...(access.checkpoint ? { checkpoint: access.checkpoint } : {}), ...(access.startedBy ? { startedBy: access.startedBy } : {}), ...(access.secretUse ? { secretUse: access.secretUse } : {}), ...(access.saving ? { saving: true } : {}) },
      signal: AbortSignal.timeout(deadline),
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      return { error: `${name} did not finish within ${Math.round(deadline / 1000)} seconds. It may still be going; try a longer timeout_seconds or run_in_background.` }
    }
    return { error: OFFLINE }
  }
  if (response.status === 403) return { error: OFFLINE }
  let body: ToolOutcome
  try {
    body = (await response.json()) as ToolOutcome
  } catch {
    return { error: 'The file service gave an unreadable answer.' }
  }
  // The path was outside the chat's folder: the reply asks the person, then
  // calls again with allowOutside.
  if (typeof body.outside === 'string' && body.outside) return { outside: body.outside, ...((body as { keys?: unknown }).keys === true ? { outsideKeys: true as const } : {}) }
  if (!response.ok) return { error: body.error || 'The file service refused the request.' }
  if (body.error) return { error: body.error }
  // Pictures are only ever produced locally, by the image tools. Keep the
  // payload bounded so one tool call cannot flood the model's context.
  const images = Array.isArray(body.images)
    ? body.images
        .filter(
          (image): image is ToolImage =>
            !!image &&
            typeof image.name === 'string' &&
            typeof image.dataUrl === 'string' &&
            image.dataUrl.startsWith('data:image/') &&
            image.dataUrl.length < 4_000_000,
        )
        .slice(0, 3)
    : []
  return { output: typeof body.output === 'string' ? body.output : 'Done.', ...(images.length ? { images } : {}) }
}
