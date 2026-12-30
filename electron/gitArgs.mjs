// What the read-only git tool passes on. git has many options that read a file
// of any place, write one or start a program, so only known ones go through;
// a shortened long option counts as unknown.

const words = (text) => new Set(text.trim().split(/\s+/))

/** Long options that only choose what is shown. With a value after `=`, or in the next argument. */
const LONG = words(`
  abbrev abbrev-commit abbrev-ref absolute-git-dir after ahead-behind all all-match always and annotate author author-date-order basic-regexp
  before binary boundary branch branches break cached cc check cherry cherry-mark cherry-pick children clear-decorations color color-moved color-words
  column combined-all-paths committer committer-date contains count cumulative date date-order debug decorate decorate-refs decorate-refs-exclude deleted
  diff-algorithm diff-filter diff-merges directory dirstat dirty eol error-unmatch exact-match exclude-standard exit-code extended-regexp files
  files-with-matches files-without-match find-copies find-copies-harder find-renames first-parent fixed-strings follow format format-email full-diff
  full-history full-index full-name function-context glob graph grep grep-reflog group heading histogram ignore-all-space ignore-blank-lines
  ignore-case ignore-cr-at-eol ignore-matching-lines ignore-space-at-eol ignore-space-change ignore-submodules ignored incremental indent-heuristic
  inter-hunk-context invert-grep invert-match is-bare-repository is-inside-git-dir is-inside-work-tree is-shallow-repository killed left-only
  left-right line-number line-porcelain list local-env-vars log-size long match max-count max-depth max-parents merge-base merged merges min-parents
  minimal modified name-only name-rev name-status next no-abbrev no-abbrev-commit no-color no-color-moved no-column no-contains no-decorate
  no-empty-directory no-ext-diff no-find-renames no-ignored no-indent-heuristic no-merged no-merges no-notes no-patch no-prefix
  no-recursive no-renames no-show-signature no-textconv no-untracked-files no-walk not notes null numbered numstat only-matching oneline or
  others parents patch patch-with-raw patch-with-stat patience perl-regexp pickaxe-all pickaxe-regex points-at porcelain pretty progress quiet raw
  recursive regexp-ignore-case relative relative-date remotes remove-empty rename-empty reverse right-only score-debug shortstat short show-cdup
  show-current show-function show-linear-break show-notes show-number show-object-format show-prefix show-pulls show-root show-signature
  show-stash show-superproject-working-tree show-toplevel simplify-by-decoration simplify-merges since skip sort sparse src-prefix dst-prefix stage
  staged stat stat-count stat-graph-width stat-name-width stat-width submodule subject summary symbolic symbolic-full-name tags text topo-order
  unified unmerged untracked-files until verbose verify walk-reflogs word-diff word-diff-regex word-regexp ws-error-highlight email
`)
/** Those whose value may be the next argument. */
const LONG_VALUE = words('after author before committer date diff-algorithm diff-filter format glob grep grep-reflog group max-count max-depth match skip since until sort inter-hunk-context stat-count stat-width word-diff-regex decorate-refs decorate-refs-exclude ignore-matching-lines')

const DIFF = { flags: 'aBbcCDEFghilmMPpqRrstuvwWXz0123456789', values: 'GSLnUI' }
/** One-letter options of each command; `values` take the rest of the argument, or the next one. */
const SHORT = {
  status: { flags: 'bsuvz', values: '' },
  diff: DIFF,
  log: DIFF,
  show: DIFF,
  stash: DIFF,
  reflog: DIFF,
  shortlog: { flags: 'cens0123456789', values: 'nw' },
  branch: { flags: 'ailrvq', values: '' },
  tag: { flags: 'li0123456789', values: 'n' },
  remote: { flags: 'v', values: '' },
  blame: { flags: 'bceflnpstwCM', values: 'L' },
  'rev-parse': { flags: 'q', values: '' },
  'ls-files': { flags: 'cdikmostuvz', values: '' },
  describe: { flags: '', values: '' },
  grep: { flags: 'abcEFGHhIiLlnoPpqrvWwz0123456789', values: 'ABCem' },
}
/** What only prints with this one command, and would lead elsewhere with another. */
const REV_PARSE = words('git-dir git-common-dir')
/** Values written right behind their letter. */
const TAIL = { u: /^(?:no|all|normal)$/, M: /^\d+%?$/, C: /^\d+%?$/, B: /^\d+%?(?:\/\d+%?)?$/, X: /^[a-z0-9,]+$/ }

/**
 * Sorts the arguments of one call: `{ refused }` names the first that does not
 * go through, else `paths` holds what git may take for a path and `texts` what
 * it takes for a value.
 */
export function gitArgs(subcommand, args) {
  const short = SHORT[subcommand] ?? { flags: '', values: '' }
  const paths = []
  const texts = []
  let pattern = subcommand === 'grep'
  let open = true
  for (let at = 0; at < args.length; at++) {
    const arg = args[at]
    if (!open || !arg.startsWith('-') || arg === '-') {
      if (pattern && open) texts.push(arg)
      else paths.push(arg)
      pattern = false
      continue
    }
    if (arg === '--') {
      open = false
      continue
    }
    const long = /^--([a-z][a-z-]*)(?:=([\s\S]*))?$/.exec(arg)
    if (long) {
      const [, name, value] = long
      if (!LONG.has(name) && !(subcommand === 'rev-parse' && REV_PARSE.has(name) && value === undefined)) return { refused: arg }
      if (value !== undefined) texts.push(value)
      else if (LONG_VALUE.has(name) && at + 1 < args.length) texts.push(args[++at])
      continue
    }
    if (arg.startsWith('--')) return { refused: arg }
    for (let n = 1; n < arg.length; n++) {
      if (short.values.includes(arg[n])) {
        const rest = arg.slice(n + 1)
        if (arg[n] === 'e') pattern = false
        if (rest) texts.push(rest)
        else if (at + 1 < args.length) texts.push(args[++at])
        break
      }
      if (!short.flags.includes(arg[n])) return { refused: arg }
      if (TAIL[arg[n]]?.test(arg.slice(n + 1))) break
    }
  }
  return { paths, texts }
}
