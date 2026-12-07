#!/usr/bin/env node
// renamer - bulk-rename the files in a directory. Single file, no dependencies.
// Streams: the result (old<TAB>new lines, or JSON) goes to stdout; messages go to stderr.
// Exit codes: 0 ok, 1 runtime failure or declined, 2 usage error (130 on Ctrl-C).

'use strict'
const { parseArgs } = require('node:util')
const { readdir, rename, lstat } = require('node:fs/promises')
const { renameSync } = require('node:fs')
const { join, extname, resolve } = require('node:path')

const NAME = 'renamer'
const VERSION = '1.0.0'

const HELP = `renamer - bulk-rename the files in a directory

Examples:
  $ renamer photos --find "IMG_" --replace "holiday-" --dry-run
  $ renamer . --find "(\\d+)-(\\w+)" --replace "$2-$1" --regex --yes
  $ renamer ~/Downloads --kebab --yes

Usage:
  renamer [dir] [options]

Without --dry-run, renamer asks before it renames. Use --yes in scripts.
Names that would clash are refused before anything changes.

Options:
  -f, --find TEXT      text to find in each name (use --find=-x if it
                       starts with a dash)
  -r, --replace TEXT   replacement text (default: empty, which deletes TEXT)
  -e, --regex          treat --find as a regular expression; the replacement
                       may use $1, $2, $& and $<name>
  -i, --ignore-case    match --find without regard to case
      --first          replace only the first match in each name
  -l, --lower          lowercase the whole name
  -k, --kebab          make the name kebab-case (my Photo_01.JPG becomes
                       my-photo-01.JPG); the extension is kept
      --dirs           rename sub-directories too (default: files only)
  -a, --hidden         include names that start with a dot
  -n, --dry-run        show what would change and change nothing
  -y, --yes            do not ask for confirmation
      --json           print one JSON document on stdout
  -q, --quiet          print only the result, no messages on stderr
      --no-input       never ask questions (fails if confirmation is needed)
      --color[=WHEN]   always, never or auto (default); --no-color; NO_COLOR
      --verbose        show details for unexpected errors (or set DEBUG=1)
  -h, --help           show this help
      --version        show the version

Order of changes: find/replace, then --kebab, then --lower.
Result lines on stdout are "old<TAB>new", one per renamed file.
Exit codes: 0 done, 1 failed or declined, 2 usage error.
`

// ---------------------------------------------------------------------------
// Small helpers: errors, terminal detection, typo suggestions
// ---------------------------------------------------------------------------

class CliError extends Error {
  constructor(message, { hint, code = 1, cause } = {}) {
    super(message, cause ? { cause } : undefined)
    this.hint = hint
    this.code = code
  }
}
const fail = (message, opts) => { throw new CliError(message, opts) }

const truthy = (v) => v !== undefined && v !== '' && v !== '0' && String(v).toLowerCase() !== 'false'
const before = (args) => { const i = args.indexOf('--'); return i === -1 ? args : args.slice(0, i) }

function detect(stream, args) {
  const env = process.env
  const tty = Boolean(stream && stream.isTTY)
  const flag = before(args).findLast((a) => a === '--no-color' || a === '--color' || a.startsWith('--color='))
  let color
  if (flag === '--no-color' || flag === '--color=never') color = false
  else if (flag === '--color' || flag === '--color=always') color = true
  else if (env.NO_COLOR) color = false
  else if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== '') color = truthy(env.FORCE_COLOR)
  else if (env.CLICOLOR_FORCE && env.CLICOLOR_FORCE !== '0') color = true
  else if (env.TERM === 'dumb') color = false
  else color = tty
  return { tty, color }
}

const SYSTEM = {
  ENOENT: ['no such file or directory', 'check the path'],
  EACCES: ['permission denied', 'check the file permissions'],
  EPERM: ['operation not permitted', 'check the permissions, or close programs that hold the file'],
  EISDIR: ['is a directory', 'give a file path'],
  ENOTDIR: ['not a directory', 'give the path of a directory'],
  EEXIST: ['already exists', 'choose another name'],
  ENOSPC: ['no space left on the device', 'free some disk space and run again'],
  EROFS: ['the file system is read-only', 'use a writable directory'],
  EMFILE: ['too many open files', 'run again with fewer files'],
  EBUSY: ['the file is in use', 'close the program that uses it and run again'],
}

function explain(err) {
  if (!err || err instanceof CliError || !SYSTEM[err.code]) return err
  const [what, hint] = SYSTEM[err.code]
  return new CliError(`${err.path ? err.path + ': ' : ''}${what}`, { hint, cause: err })
}

function formatError(err, { verbose, color }) {
  const c = (code, s) => (color ? `\x1b[${code}m${s}\x1b[39m` : s)
  const expected = err instanceof CliError
  const lines = [`${NAME}: ${c(31, 'error:')} ${expected ? err.message : `unexpected error: ${err && err.message ? err.message : err}`}`]
  if (expected && err.hint) lines.push(`hint: ${err.hint}`)
  if (!expected && !verbose) lines.push('hint: run again with --verbose (or DEBUG=1) to see the details')
  if (!expected && verbose && err && err.stack) lines.push(err.stack)
  return lines.join('\n') + '\n'
}

function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1)
    }
  }
  return d[a.length][b.length]
}

function suggest(input, candidates) {
  const s = input.toLowerCase()
  const limit = s.length <= 4 ? 1 : s.length <= 8 ? 2 : 3
  let best = null, bestD = Infinity
  for (const c of candidates) {
    const dist = distance(s, c.toLowerCase())
    if (dist < bestD) { best = c; bestD = dist }
  }
  if (best !== null && bestD <= limit && bestD < s.length) return best
  const pre = s.length >= 3 ? candidates.filter((c) => c.toLowerCase().startsWith(s)) : []
  return pre.length === 1 ? pre[0] : null
}

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

const OPTIONS = {
  find: { type: 'string', short: 'f' },
  replace: { type: 'string', short: 'r' },
  regex: { type: 'boolean', short: 'e' },
  'ignore-case': { type: 'boolean', short: 'i' },
  first: { type: 'boolean' },
  lower: { type: 'boolean', short: 'l' },
  kebab: { type: 'boolean', short: 'k' },
  dirs: { type: 'boolean' },
  hidden: { type: 'boolean', short: 'a' },
  'dry-run': { type: 'boolean', short: 'n' },
  yes: { type: 'boolean', short: 'y' },
  json: { type: 'boolean' },
  quiet: { type: 'boolean', short: 'q' },
  'no-input': { type: 'boolean' },
  'no-color': { type: 'boolean' },
  color: { type: 'boolean' },
  verbose: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean' },
}

const USAGE_HINT = `run '${NAME} --help' to see the options`

function parseArguments(args) {
  const cut = args.indexOf('--')
  const head = cut === -1 ? args : args.slice(0, cut)
  const tail = cut === -1 ? [] : args.slice(cut)
  const normal = head.map((a) => {
    if (!a.startsWith('--color=')) return a
    const v = a.slice(8)
    if (v === 'always') return '--color'
    if (v === 'never') return '--no-color'
    if (v === 'auto') return null
    fail(`--color must be always, never or auto, got '${v}'`, { code: 2, hint: USAGE_HINT })
  }).filter((a) => a !== null)
  try {
    return parseArgs({ args: [...normal, ...tail], options: OPTIONS, allowPositionals: true, strict: true })
  } catch (err) {
    const bad = (/'(-{1,2}[^']+)'/.exec(err.message) || [])[1]
    if (err.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' && bad) {
      const near = suggest(bad.split('=')[0], Object.keys(OPTIONS).map((k) => `--${k}`))
      fail(`unknown option '${bad}'`, { code: 2, hint: near ? `did you mean '${near}'? ${USAGE_HINT}` : USAGE_HINT })
    }
    const msg = err.message.replace(/\. To specify.*$/s, '').replace(/^Option '/, "option '")
    fail(msg.charAt(0).toLowerCase() + msg.slice(1), { code: 2, hint: USAGE_HINT })
  }
}

// ---------------------------------------------------------------------------
// Renaming rules
// ---------------------------------------------------------------------------

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function splitExt(name) {
  let ext = extname(name)
  let stem = name.slice(0, name.length - ext.length)
  if (/\.tar$/i.test(stem)) { ext = stem.slice(-4) + ext; stem = stem.slice(0, -4) }
  return [stem, ext]
}

function toKebab(stem) {
  return stem
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1-$2')
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1-$2')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
}

function makeTransform(v) {
  const replacement = v.replace ?? ''
  let re = null
  if (v.find !== undefined) {
    if (v.find === '') fail('--find needs some text', { code: 2, hint: USAGE_HINT })
    const flags = (v.first ? '' : 'g') + (v['ignore-case'] ? 'i' : '')
    try {
      re = new RegExp(v.regex ? v.find : escapeRegExp(v.find), flags)
    } catch (err) {
      fail(`invalid regular expression '${v.find}': ${err.message.replace(/^Invalid regular expression: /, '')}`, { code: 2, hint: 'check the pattern, or drop --regex to match plain text' })
    }
  }
  return (name) => {
    let out = name
    if (re) out = v.regex ? out.replace(re, replacement) : out.replace(re, () => replacement)
    if (v.kebab) { const [stem, ext] = splitExt(out); out = toKebab(stem) + ext }
    if (v.lower) out = out.toLowerCase()
    return out
  }
}

function badName(name) {
  if (name === '' || name === '.' || name === '..') return 'the new name is empty'
  if (/[\\/\0]/.test(name)) return 'a name cannot contain / or \\'
  return null
}

// ---------------------------------------------------------------------------
// Plan and run
// ---------------------------------------------------------------------------

const CASE_FOLD = process.platform === 'win32' || process.platform === 'darwin'
const key = (n) => (CASE_FOLD ? n.toLowerCase() : n)

async function buildPlan(dir, v) {
  const transform = makeTransform(v)
  const entries = await readdir(dir, { withFileTypes: true })
  const names = entries
    .filter((e) => (e.isDirectory() ? v.dirs : true))
    .map((e) => e.name)
    .filter((n) => v.hidden || !n.startsWith('.'))
    .sort()
  const items = []
  for (const from of names) {
    const to = transform(from)
    if (to === from) continue
    const bad = badName(to)
    if (bad) fail(`cannot rename '${from}': ${bad}`, { hint: 'change the pattern so every new name is valid' })
    items.push({ from, to })
  }
  // Refuse clashes before anything changes.
  const seen = new Map()
  for (const it of items) {
    const k = key(it.to)
    if (seen.has(k)) fail(`'${seen.get(k)}' and '${it.from}' would both become '${it.to}'`, { hint: 'change the pattern so the new names stay unique' })
    seen.set(k, it.from)
  }
  const sources = new Set(items.map((it) => key(it.from)))
  for (const it of items) {
    if (sources.has(key(it.to))) continue
    let exists = true
    try { await lstat(join(dir, it.to)) } catch (err) { if (err.code === 'ENOENT') exists = false; else throw err }
    if (exists) fail(`cannot rename '${it.from}' to '${it.to}': '${it.to}' already exists`, { hint: 'move or rename the existing file first' })
  }
  return { items, sources }
}

async function execute(dir, { items, sources }) {
  let interrupted = false
  const onSigint = () => { interrupted = true }
  process.on('SIGINT', onSigint)
  const temps = new Map() // temp name -> original name, for roll-back
  let done = 0
  const step = async (a, b) => {
    if (interrupted) throw 'interrupted'
    await rename(join(dir, a), join(dir, b))
  }
  try {
    const chained = items.filter((it) => sources.has(key(it.to)))
    const direct = items.filter((it) => !sources.has(key(it.to)))
    // Names that swap or chain go through a temporary name so they never overwrite each other.
    chained.forEach((it, i) => { it.tmp = `.renamer-tmp-${process.pid}-${i}-${Date.now().toString(36)}` })
    for (const it of chained) { await step(it.from, it.tmp); temps.set(it.tmp, it.from) }
    for (const it of direct) { await step(it.from, it.to); done++ }
    for (const it of chained) { await step(it.tmp, it.to); temps.delete(it.tmp); done++ }
  } catch (err) {
    for (const [tmp, from] of temps) { try { renameSync(join(dir, tmp), join(dir, from)) } catch {} }
    if (err === 'interrupted') {
      process.removeListener('SIGINT', onSigint)
      process.stderr.write(`\n${NAME}: interrupted after ${done} of ${items.length} renames; unrenamed files were left as they were\n`)
      if (process.platform === 'win32') process.exit(130)
      process.kill(process.pid, 'SIGINT')
      return
    }
    if (done || temps.size) process.stderr.write(`${NAME}: stopped after ${done} of ${items.length} renames\n`)
    throw err
  } finally {
    process.removeListener('SIGINT', onSigint)
  }
}

async function ask(question) {
  const { createInterface } = require('node:readline')
  const rl = createInterface({ input: process.stdin, output: process.stderr })
  try {
    const answer = await new Promise((res) => {
      rl.on('close', () => res(''))
      rl.on('SIGINT', () => {
        process.stderr.write('\n'); rl.close()
        if (process.platform === 'win32') process.exit(130)
        process.removeAllListeners('SIGINT'); process.kill(process.pid, 'SIGINT')
      })
      rl.question(`${question} [y/N] `, res)
    })
    return /^y(es)?$/i.test(answer.trim())
  } finally {
    rl.close()
  }
}

async function main(args) {
  if (args.length === 0) {
    process.stderr.write(`usage: ${NAME} [dir] [--find TEXT --replace TEXT] [--lower] [--kebab]\n` +
      `       ${NAME} --dry-run ...   show the changes without making them\n` +
      `run '${NAME} --help' for all options and examples\n`)
    return 2
  }
  const { values: v, positionals } = parseArguments(args)
  if (v.help) { process.stdout.write(HELP); return 0 }
  if (v.version) { process.stdout.write(`${NAME} ${VERSION}\n`); return 0 }

  if (positionals.length > 1) fail(`expected one directory, got ${positionals.length} arguments`, { code: 2, hint: USAGE_HINT })
  if (v.replace !== undefined && v.find === undefined) fail('--replace needs --find', { code: 2, hint: 'say which text to replace with --find TEXT' })
  if (v.regex && v.find === undefined) fail('--regex needs --find', { code: 2, hint: 'give the pattern with --find PATTERN' })
  if (v.find === undefined && !v.lower && !v.kebab) fail('nothing to do', { code: 2, hint: 'give --find, --lower or --kebab' })

  const dirArg = positionals[0] ?? '.'
  const dir = resolve(dirArg)
  const quiet = Boolean(v.quiet)
  const say = (msg) => { if (!quiet) process.stderr.write(msg + '\n') }

  const plan = await buildPlan(dir, v)
  const { items } = plan
  const count = items.length
  const noun = (n) => `${n} file${n === 1 ? '' : 's'}`

  const report = (renamed) => {
    if (v.json) {
      process.stdout.write(JSON.stringify({ directory: dir, dryRun: Boolean(v['dry-run']), renamed: renamed.map(({ from, to }) => ({ from, to })), count: renamed.length }) + '\n')
    } else if (renamed.length) {
      process.stdout.write(renamed.map((it) => `${it.from}\t${it.to}`).join('\n') + '\n')
    }
  }

  if (count === 0) {
    report([])
    say('nothing to rename: no names would change')
    return 0
  }
  if (v['dry-run']) {
    report(items)
    say(`dry run: ${noun(count)} would be renamed in ${dirArg}; nothing was changed`)
    return 0
  }
  if (!v.yes) {
    const interactive = process.stdin.isTTY && process.stderr.isTTY && !v['no-input']
    const question = `Rename ${noun(count)} in ${dirArg}?`
    if (!interactive) fail(`refusing to ask "${question}" without an interactive terminal`, { code: 2, hint: 'pass --yes to confirm, or --dry-run to preview' })
    if (!(await ask(question))) { process.stderr.write(`${NAME}: aborted, nothing was renamed\n`); return 1 }
  }
  say(`renaming ${noun(count)} in ${dirArg}`)
  await execute(dir, plan)
  if (process.exitCode === undefined || process.exitCode === 0) {
    report(items)
    say(`renamed ${noun(count)}`)
  }
  return undefined
}

// ---------------------------------------------------------------------------
// Entry
// ---------------------------------------------------------------------------

process.stdout.on('error', (err) => {
  if (err.code === 'EPIPE') { process.exitCode = 0; process.exit() }
  throw err
})

const argv = process.argv.slice(2)
;(async () => {
  try {
    const code = await main(argv)
    if (typeof code === 'number') process.exitCode = code
  } catch (raw) {
    const err = explain(raw)
    const verbose = before(argv).includes('--verbose') || truthy(process.env.DEBUG)
    process.stderr.write(formatError(err, { verbose, color: detect(process.stderr, argv).color }))
    process.exitCode = err instanceof CliError ? err.code : 1
  }
})()
