// manners.js - small helpers that make a Node command-line tool behave well
// in a terminal, in a pipe, in CI, and for a person who typed the wrong thing.
// Zero dependencies. ES module. MIT licence.
//
//   import { run, parse, fail, confirm, spinner, progress, color, colorErr, onExit } from './manners.js'
//
// Every helper takes optional streams and env so it can be tested without a terminal.
// Flags are read from the arguments given to run() (default process.argv.slice(2)),
// and only up to a bare `--`, so `tool add -- --verbose` treats --verbose as text.

import { parseArgs } from 'node:util'
import { createInterface } from 'node:readline'
import { homedir } from 'node:os'
import { join, isAbsolute } from 'node:path'

const truthy = (v) => v !== undefined && v !== '' && v !== '0' && String(v).toLowerCase() !== 'false'

let ARGS = process.argv.slice(2)
/** The arguments before a bare `--`. */
const flagsOf = (args) => { const i = args.indexOf('--'); return i === -1 ? args : args.slice(0, i) }
const has = (args, flag) => flagsOf(args).includes(flag)

// ---------------------------------------------------------------------------
// Terminal detection
// ---------------------------------------------------------------------------

/**
 * Decide colour and interactivity for one output stream.
 * Colour precedence (first match wins; among flags the last one typed wins):
 *   --no-color / --color=never  -> off      --color / --color=always -> on    --color=auto -> continue
 *   NO_COLOR (non-empty)        -> off   (no-color.org)
 *   FORCE_COLOR (non-empty)     -> on, except FORCE_COLOR=0/false -> off
 *   CLICOLOR_FORCE (non-empty, not 0) -> on
 *   TERM=dumb                   -> off
 *   otherwise                   -> on only if the stream is a TTY
 * interactive = stdin and the stream are both TTYs, and --no-input is not set.
 */
export function detect({ stream = process.stdout, stdin = process.stdin, env = process.env, argv = ARGS } = {}) {
  const tty = Boolean(stream && stream.isTTY)
  const flag = flagsOf(argv).findLast((a) => a === '--no-color' || a === '--color' || a.startsWith('--color='))
  let colorOn
  if (flag === '--no-color' || flag === '--color=never') colorOn = false
  else if (flag === '--color' || flag === '--color=always') colorOn = true
  else if (env.NO_COLOR) colorOn = false
  else if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== '') colorOn = truthy(env.FORCE_COLOR)
  else if (env.CLICOLOR_FORCE && env.CLICOLOR_FORCE !== '0') colorOn = true
  else if (env.TERM === 'dumb') colorOn = false
  else colorOn = tty
  return {
    tty,
    color: colorOn,
    interactive: tty && Boolean(stdin && stdin.isTTY) && !has(argv, '--no-input'),
    ci: truthy(env.CI),
    // Animations (spinners, redrawn bars) need a real terminal that understands cursor codes.
    animate: tty && env.TERM !== 'dumb',
    columns: (stream && stream.columns) || Number(env.COLUMNS) || 80,
  }
}

/** Detection for stdout (data) and stderr (messages, progress). Recomputed on each access. */
export const term = {
  get out() { return detect({ stream: process.stdout }) },
  get err() { return detect({ stream: process.stderr }) },
}

// ---------------------------------------------------------------------------
// Colour
// ---------------------------------------------------------------------------

const CODES = { bold: [1, 22], dim: [2, 22], red: [31, 39], green: [32, 39], yellow: [33, 39], blue: [34, 39], magenta: [35, 39], cyan: [36, 39], gray: [90, 39] }

/** Colour functions. `enabled` is a boolean, or a function asked on every call. */
export function colors(enabled) {
  const on = typeof enabled === 'function' ? enabled : () => enabled
  const out = {}
  for (const [name, [a, b]] of Object.entries(CODES)) out[name] = (s) => (on() ? `\x1b[${a}m${s}\x1b[${b}m` : String(s))
  Object.defineProperty(out, 'enabled', { get: on, enumerable: true })
  return out
}

/** Colours for text written to stdout and to stderr. Decided at each call, so --no-color parsed later still counts. */
export const color = colors(() => detect({ stream: process.stdout }).color)
export const colorErr = colors(() => detect({ stream: process.stderr }).color)

/** Remove ANSI escape sequences (for width maths and for logs). */
export const stripAnsi = (s) => String(s).replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*(\x07|\x1b\\)/g, '')

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** An expected failure: printed as one line plus an optional hint, never with a stack trace. */
export class CliError extends Error {
  constructor(message, { hint, code = 1, cause } = {}) {
    super(message, cause ? { cause } : undefined)
    this.name = 'CliError'
    this.hint = hint
    this.code = code
  }
}

/** Throw an expected failure. `code`: 1 general failure (default), 2 usage error. */
export function fail(message, { hint, code = 1, cause } = {}) {
  throw new CliError(message, { hint, code, cause })
}

const SYSTEM = {
  ENOENT: ['no such file or directory', 'check the path'],
  EACCES: ['permission denied', 'check the file permissions'],
  EPERM: ['operation not permitted', 'check the file permissions, or close programs that hold the file'],
  EISDIR: ['is a directory, expected a file', 'give a file path'],
  ENOTDIR: ['a part of the path is not a directory', 'check the path'],
  EEXIST: ['already exists', 'choose another name, or pass --force to overwrite'],
  ENOSPC: ['no space left on the device', 'free some disk space and run again'],
  EROFS: ['the file system is read-only', 'write somewhere else'],
  EMFILE: ['too many open files', 'run again with fewer files at once'],
  ECONNREFUSED: ['connection refused', 'check that the server is running and the address is right'],
  ENOTFOUND: ['host not found', 'check the address and your network'],
  ETIMEDOUT: ['the connection timed out', 'check your network, or raise the timeout'],
  ECONNRESET: ['the connection was reset', 'run again'],
}

/**
 * Turn a Node system error (err.code like ENOENT, EACCES) into an expected CliError with a hint.
 * Returns other errors unchanged. run() applies this automatically.
 */
export function explain(err) {
  if (!err || err instanceof CliError || !SYSTEM[err.code]) return err
  const [what, hint] = SYSTEM[err.code]
  const target = err.path ? `${err.path}: ` : err.hostname ? `${err.hostname}: ` : ''
  return new CliError(`${target}${what}`, { hint, code: 1, cause: err })
}

/** Format an error for stderr. Expected errors never show a stack; unexpected ones only when `verbose`. */
export function formatError(err, { name = '', verbose = false, c = colors(false) } = {}) {
  const prefix = name ? `${name}: ` : ''
  const expected = err instanceof CliError
  const lines = [`${prefix}${c.red('error:')} ${expected ? err.message : `unexpected error: ${err && err.message ? err.message : err}`}`]
  if (expected && err.hint) lines.push(`${c.dim('hint:')} ${err.hint}`)
  if (expected && verbose && err.cause) lines.push(c.dim(`cause: ${err.cause.message || err.cause}`))
  if (!expected && !verbose) lines.push(`${c.dim('hint:')} run again with --verbose (or DEBUG=1) to see the details`)
  if (!expected && verbose && err && err.stack) lines.push(c.dim(err.stack))
  return lines.join('\n') + '\n'
}

/**
 * Run `main(argv)` with the error, exit-code and pipe handling a CLI needs.
 * - Expected errors (CliError, and system errors such as ENOENT via explain()) print one line plus a hint.
 * - Anything else prints a short message and exits 1; --verbose or DEBUG=1 shows the stack.
 * - A closed stdout pipe (`tool | head -1`) ends the program quietly with exit 0.
 * - `main` may return a number to use as the exit code.
 * Sets process.exitCode instead of calling process.exit, so piped output is not cut off.
 */
export async function run(main, { name = '', argv = process.argv.slice(2), stdout = process.stdout, stderr = process.stderr, env = process.env } = {}) {
  ARGS = argv
  stdout.on?.('error', (err) => {
    if (err.code === 'EPIPE') { process.exitCode = 0; process.exit() }
    throw err
  })
  try {
    const code = await main(argv)
    if (typeof code === 'number') process.exitCode = code
  } catch (raw) {
    const err = explain(raw)
    const verbose = has(argv, '--verbose') || truthy(env.DEBUG)
    stderr.write(formatError(err, { name, verbose, c: colors(detect({ stream: stderr, argv, env }).color) }))
    process.exitCode = err instanceof CliError ? err.code : 1
  }
}

// ---------------------------------------------------------------------------
// Arguments and typos
// ---------------------------------------------------------------------------

/** Damerau-Levenshtein distance (optimal string alignment): insert, delete, substitute, swap neighbours. */
export function distance(a, b) {
  a = String(a); b = String(b)
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1)
    }
  }
  return d[a.length][b.length]
}

/**
 * The closest candidate to `input`, or null when nothing is close enough.
 * Close enough: distance <= 1 for words up to 4 letters, <= 2 for 5-8, <= 3 above;
 * or the input is a prefix (3+ letters) of exactly one candidate.
 */
export function suggest(input, candidates) {
  const s = String(input).toLowerCase()
  const limit = s.length <= 4 ? 1 : s.length <= 8 ? 2 : 3
  let best = null, bestD = Infinity
  for (const c of candidates) {
    const dist = distance(s, String(c).toLowerCase())
    if (dist < bestD) { best = c; bestD = dist }
  }
  if (best !== null && bestD <= limit && bestD < s.length) return best
  const prefixed = s.length >= 3 ? candidates.filter((c) => String(c).toLowerCase().startsWith(s)) : []
  return prefixed.length === 1 ? prefixed[0] : null
}

/** Options every CLI gets from parse(). The helpers in this file read them. */
export const BUILTIN_OPTIONS = {
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean' },
  verbose: { type: 'boolean' },
  'no-input': { type: 'boolean' },
  'no-color': { type: 'boolean' },
  color: { type: 'boolean' },
}

/**
 * Strict argument parsing on top of node:util parseArgs.
 * - Adds --help/-h, --version, --verbose, --no-input, --color[=always|never|auto], --no-color.
 * - Unknown options and unknown commands become a usage error (exit 2) with a "did you mean" hint.
 * - `commands` is a list of names, or an object { name: ['option', ...] } listing the options each
 *   command accepts; an option given to a command that does not take it is a usage error.
 *   `global` lists options every command accepts (the built-ins are always global).
 *   const { values, positionals, command } = parse({ options: { json: { type: 'boolean' } }, commands: ['add', 'list'] })
 */
export function parse({ options = {}, commands, global = [], args = ARGS, name = '' } = {}) {
  const all = { ...BUILTIN_OPTIONS, ...options }
  const usage = name ? `run '${name} --help' to see the options` : 'run with --help to see the options'
  // --color=always|never|auto cannot be expressed in parseArgs: validate and normalise it here.
  const cut = args.indexOf('--')
  const head = cut === -1 ? args : args.slice(0, cut)
  const normal = head.map((a) => {
    if (!a.startsWith('--color=')) return a
    const v = a.slice(8)
    if (v === 'always') return '--color'
    if (v === 'never') return '--no-color'
    if (v === 'auto') return null
    fail(`--color must be always, never or auto, got '${v}'`, { code: 2, hint: usage })
  }).filter((a) => a !== null)
  let parsed
  try {
    parsed = parseArgs({ args: cut === -1 ? normal : [...normal, ...args.slice(cut)], options: all, allowPositionals: true, strict: true })
  } catch (err) {
    const bad = (/'(-{1,2}[^']+)'/.exec(err.message) || [])[1]
    if (err.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' && bad) {
      const longs = Object.keys(all).map((k) => `--${k}`)
      const near = suggest(bad.split('=')[0], longs)
      fail(`unknown option '${bad}'`, { code: 2, hint: near ? `did you mean '${near}'? ${usage}` : usage })
    }
    const msg = err.message.replace(/\. To specify.*$/s, '').replace(/^Option '/, "option '")
    fail(msg.charAt(0).toLowerCase() + msg.slice(1), { code: 2, hint: usage })
  }
  const out = { values: parsed.values, positionals: parsed.positionals, command: undefined }
  const names = commands ? (Array.isArray(commands) ? commands : Object.keys(commands)) : null
  if (names && !parsed.values.help && !parsed.values.version && parsed.positionals.length) {
    const [cmd, ...rest] = parsed.positionals
    if (!names.includes(cmd)) {
      const near = suggest(cmd, names)
      fail(`unknown command '${cmd}'`, { code: 2, hint: near ? `did you mean '${near}'? ${usage}` : usage })
    }
    out.command = cmd
    out.positionals = rest
    if (!Array.isArray(commands)) {
      const allowed = new Set([...Object.keys(BUILTIN_OPTIONS), ...global, ...(commands[cmd] || [])])
      const extra = Object.keys(parsed.values).find((k) => !allowed.has(k))
      if (extra) fail(`'${cmd}' does not take --${extra}`, { code: 2, hint: name ? `run '${name} ${cmd} --help'` : usage })
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------

/**
 * Ask a yes/no question on stderr. Returns true or false. Default answer is No.
 * `yes: true` (from --yes / --force) skips the question. `flag` names that flag in the error.
 * Without a TTY on stdin and stderr (or with --no-input) it never waits: it throws a usage error
 * (exit 2) that names the flag. Ctrl-C at the question cleans up and exits like any other Ctrl-C.
 * A "no" answer returns false: exit 1 is the usual code for "declined".
 */
export async function confirm(question, { yes = false, flag = '--yes', stdin = process.stdin, stderr = process.stderr, argv = ARGS } = {}) {
  if (yes) return true
  if (!stdin.isTTY || !stderr.isTTY || has(argv, '--no-input')) {
    fail(`refusing to ask "${question}" without an interactive terminal`, { code: 2, hint: `pass ${flag} to confirm` })
  }
  const rl = createInterface({ input: stdin, output: stderr })
  try {
    const answer = await new Promise((resolve) => {
      rl.on('close', () => resolve(''))
      rl.on('SIGINT', () => { stderr.write('\n'); rl.close(); interrupt('SIGINT') })
      rl.question(`${question} [y/N] `, resolve)
    })
    return /^y(es)?$/i.test(answer.trim())
  } finally {
    rl.close()
  }
}

// ---------------------------------------------------------------------------
// Cursor and signals
// ---------------------------------------------------------------------------

let cursorHidden = false
const cleanups = new Set()
let installed = false

export function hideCursor(stream = process.stderr) { if (stream.isTTY) { stream.write('\x1b[?25l'); cursorHidden = true; install() } }
export function showCursor(stream = process.stderr) { if (cursorHidden) { stream.write('\x1b[?25h'); cursorHidden = false } }

function runCleanups() {
  for (const fn of [...cleanups].reverse()) { try { fn() } catch {} }
  cleanups.clear()
  showCursor()
}

/** Run cleanups, then end the process the way the signal would: re-raise it (POSIX) or exit 128+n (Windows). */
function interrupt(sig) {
  runCleanups()
  if (process.platform === 'win32') process.exit(sig === 'SIGINT' ? 130 : 143)
  process.removeAllListeners(sig)
  process.kill(process.pid, sig)
}

/**
 * Register a synchronous cleanup that runs on normal exit, on Ctrl-C (SIGINT) and on SIGTERM.
 * After cleanup the signal is re-raised so the parent shell sees "killed by SIGINT"
 * and stops a running script (the shell reports 130). On Windows the exit code is 130.
 * Returns a function that removes the cleanup.
 */
export function onExit(fn) {
  cleanups.add(fn)
  install()
  return () => cleanups.delete(fn)
}

function install() {
  if (installed) return
  installed = true
  process.on('exit', runCleanups)
  for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => interrupt(sig))
}

// ---------------------------------------------------------------------------
// Spinner and progress
// ---------------------------------------------------------------------------

const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
const dots = (s) => (/(\.\.\.|…)$/.test(s) ? s : `${s}...`)

/**
 * A spinner on stderr. On a TTY it animates every 80 ms and hides the cursor.
 * Anywhere else (pipe, file, CI) it prints one line at start and one line at the end.
 * `quiet: true` (for -q or --json) prints nothing at all.
 * fail() with no message prints nothing in a pipe: let the error line from run() say what failed.
 */
export function spinner(text, { stream = process.stderr, env = process.env, argv = ARGS, quiet = false } = {}) {
  if (quiet) return { update() {}, succeed() {}, fail() {}, stop() {} }
  const t = detect({ stream, env, argv })
  const c = colors(t.color)
  let i = 0, timer = null, label = text
  const draw = () => stream.write(`\r\x1b[2K${c.cyan(FRAMES[i++ % FRAMES.length])} ${label}`)
  if (t.animate) {
    hideCursor(stream); draw()
    timer = setInterval(draw, 80); timer.unref?.()
  } else {
    stream.write(`${dots(label)}\n`)
  }
  const end = (ok, msg) => {
    if (timer) {
      clearInterval(timer); timer = null
      stream.write(msg ? `\r\x1b[2K${ok ? c.green('✔') : c.red('✖')} ${msg}\n` : '\r\x1b[2K')
      showCursor(stream)
    } else if (msg) stream.write(`${msg}\n`)
  }
  return {
    update(next) { label = next; if (!t.animate) stream.write(`${dots(label)}\n`) },
    succeed(msg) { end(true, msg ?? `${label} done`) },
    fail(msg) { end(false, msg) },
    stop() { end(true, '') },
  }
}

/**
 * A progress bar on stderr. On a TTY it redraws in place (at most every 50 ms).
 * Anywhere else it prints a plain line at most every `everyMs` (default 5000) and one at the end,
 * so CI logs get a few readable lines instead of thousands of carriage returns.
 */
export function progress(total, { label = 'progress', stream = process.stderr, env = process.env, argv = ARGS, everyMs = 5000, now = Date.now, quiet = false } = {}) {
  if (quiet) return { tick() {}, set() {}, finish() {} }
  const t = detect({ stream, env, argv })
  let done = 0, last = -Infinity
  const pct = () => (total ? Math.floor((done / total) * 100) : 100)
  const line = () => `${label} ${done}/${total} (${pct()}%)`
  const render = (force) => {
    const ts = now()
    if (t.animate) {
      if (!force && ts - last < 50) return
      last = ts
      const width = Math.max(10, Math.min(30, t.columns - line().length - 4))
      const fill = Math.round((width * pct()) / 100)
      stream.write(`\r\x1b[2K${'█'.repeat(fill)}${'░'.repeat(width - fill)} ${line()}`)
    } else if (force || ts - last >= everyMs) {
      last = ts
      stream.write(line() + '\n')
    }
  }
  if (t.animate) hideCursor(stream)
  return {
    tick(n = 1) { done = Math.min(total, done + n); render(false) },
    set(n) { done = Math.min(total, n); render(false) },
    finish() { done = total; render(true); if (t.animate) { stream.write('\n'); showCursor(stream) } },
  }
}

// ---------------------------------------------------------------------------
// Where files go
// ---------------------------------------------------------------------------

/**
 * Per-user folders for a tool called `name`. XDG variables win on every platform when set
 * to an absolute path (relative values are ignored, as the spec says).
 *   Linux/other: ~/.config, ~/.local/share, ~/.local/state, ~/.cache
 *   macOS:       ~/Library/Application Support (config, data, state), ~/Library/Caches
 *   Windows:     %APPDATA% (config, data), %LOCALAPPDATA% (state, cache)
 */
export function paths(name, { env = process.env, platform = process.platform, home = env.HOME || env.USERPROFILE || homedir() } = {}) {
  const xdg = (k) => (env[k] && isAbsolute(env[k]) ? env[k] : null)
  let base
  if (platform === 'win32') {
    const roaming = env.APPDATA || join(home, 'AppData', 'Roaming'), local = env.LOCALAPPDATA || join(home, 'AppData', 'Local')
    base = { config: roaming, data: roaming, state: local, cache: local }
  } else if (platform === 'darwin') {
    const support = join(home, 'Library', 'Application Support')
    base = { config: support, data: support, state: support, cache: join(home, 'Library', 'Caches') }
  } else {
    base = { config: join(home, '.config'), data: join(home, '.local', 'share'), state: join(home, '.local', 'state'), cache: join(home, '.cache') }
  }
  return {
    config: join(xdg('XDG_CONFIG_HOME') || base.config, name),
    data: join(xdg('XDG_DATA_HOME') || base.data, name),
    state: join(xdg('XDG_STATE_HOME') || base.state, name),
    cache: join(xdg('XDG_CACHE_HOME') || base.cache, name),
  }
}
