#!/usr/bin/env node
// shipit - deploy a local folder to a server directory as numbered releases.
// Single file, no dependencies. The "server" is a local directory.
// Terminal behaviour (streams, exit codes, colour, prompts, Ctrl-C) follows the cli-manners rules.

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { parseArgs } from 'node:util'

const NAME = 'shipit'
const VERSION = '1.0.0'

const HELP = `shipit - deploy a local folder to a server directory as numbered releases

Examples:
$ shipit deploy ./dist --target /srv/app --yes
$ shipit status --target /srv/app
$ shipit rollback --target /srv/app --dry-run

Usage:
  shipit <command> [options]
  shipit deploy [<source>] [options]

Commands:
  deploy [<source>]  Copy a folder into a new release and make it current
  rollback           Make the previous release current again
  status             List releases and show which one is current
  prune              Delete old releases (the current one is always kept)
  help               Show this help

Options:
  -t, --target <dir>  The server directory (releases live in <dir>/releases)
  -n, --dry-run       Show what would change; change nothing (deploy,
                      rollback, prune)
  -y, --yes           Do not ask for confirmation (deploy, rollback, prune)
      --keep <n>      Releases to keep when pruning (default 5, prune only)
      --json          Print one JSON document on stdout
  -q, --quiet         Print only the result (no progress or messages)
      --verbose       Show error details and which config files are used
      --no-input      Never ask questions; fail if confirmation is needed
      --no-color      Turn colour off (also NO_COLOR; --color forces it on)
  -h, --help          Show this help
      --version       Show the version

Output:
  The result goes to stdout (the new release id, one release per line for
  status). Progress, messages and errors go to stderr.

Exit codes:
  0  success (also --dry-run and --help)
  1  runtime failure, or you answered "no" to a confirmation
  2  usage error (bad flag, missing target, no terminal to ask on)
  130 interrupted with Ctrl-C

Configuration, highest priority first:
  1. flags
  2. environment: SHIPIT_TARGET, SHIPIT_SOURCE, SHIPIT_KEEP
  3. project file: ./shipit.json
  4. user file: $XDG_CONFIG_HOME/shipit/config.json
     (default ~/.config/shipit/config.json; %APPDATA%\\shipit on Windows)
  Files hold JSON such as {"target": "/srv/app", "source": "dist", "keep": 5}.
  Relative paths in a file are relative to the folder of that file.

Layout of the target folder:
  releases/<id>/   one folder per release (id = UTC timestamp)
  current          text file holding the id of the current release
`

// ---------------------------------------------------------------------------
// Terminal helpers (colour, errors, prompts, progress, cleanup)
// ---------------------------------------------------------------------------

const truthy = (v) => v !== undefined && v !== '' && v !== '0' && String(v).toLowerCase() !== 'false'
let ARGS = process.argv.slice(2)
const flagsOf = (args) => { const i = args.indexOf('--'); return i === -1 ? args : args.slice(0, i) }
const hasFlag = (f) => flagsOf(ARGS).includes(f)

function detect(stream) {
  const env = process.env
  const tty = Boolean(stream && stream.isTTY)
  const flag = flagsOf(ARGS).findLast((a) => a === '--no-color' || a === '--color' || a.startsWith('--color='))
  let on
  if (flag === '--no-color' || flag === '--color=never') on = false
  else if (flag === '--color' || flag === '--color=always') on = true
  else if (env.NO_COLOR) on = false
  else if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== '') on = truthy(env.FORCE_COLOR)
  else if (env.CLICOLOR_FORCE && env.CLICOLOR_FORCE !== '0') on = true
  else if (env.TERM === 'dumb') on = false
  else on = tty
  return { tty, color: on, animate: tty && env.TERM !== 'dumb', columns: stream.columns || Number(env.COLUMNS) || 80 }
}

const paint = (code, end) => (s) => (detect(process.stderr).color ? `\x1b[${code}m${s}\x1b[${end}m` : String(s))
const c = { red: paint(31, 39), green: paint(32, 39), yellow: paint(33, 39), dim: paint(2, 22) }

class CliError extends Error {
  constructor(message, { hint, code = 1, cause } = {}) {
    super(message, cause ? { cause } : undefined)
    this.hint = hint
    this.code = code
  }
}
const fail = (message, opts) => { throw new CliError(message, opts) }

const SYSTEM = {
  ENOENT: ['no such file or directory', 'check the path'],
  EACCES: ['permission denied', 'check the file permissions'],
  EPERM: ['operation not permitted', 'check the file permissions, or close programs that hold the file'],
  EISDIR: ['is a directory, expected a file', 'give a file path'],
  ENOTDIR: ['a part of the path is not a directory', 'check the path'],
  EEXIST: ['already exists', 'run again'],
  ENOSPC: ['no space left on the device', 'free some disk space and run again'],
  EROFS: ['the file system is read-only', 'choose another target'],
  EMFILE: ['too many open files', 'run again'],
  EBUSY: ['the file is in use', 'close programs that use it and run again'],
}
function explain(err) {
  if (!err || err instanceof CliError || !SYSTEM[err.code]) return err
  const [what, hint] = SYSTEM[err.code]
  return new CliError(`${err.path ? err.path + ': ' : ''}${what}`, { hint, cause: err })
}

function formatError(err, verbose) {
  const expected = err instanceof CliError
  const lines = [`${NAME}: ${c.red('error:')} ${expected ? err.message : `unexpected error: ${err && err.message ? err.message : err}`}`]
  if (expected && err.hint) lines.push(`${c.dim('hint:')} ${err.hint}`)
  if (expected && verbose && err.cause) lines.push(c.dim(`cause: ${err.cause.message || err.cause}`))
  if (!expected && !verbose) lines.push(`${c.dim('hint:')} run again with --verbose (or DEBUG=1) to see the details`)
  if (!expected && verbose && err && err.stack) lines.push(c.dim(err.stack))
  return lines.join('\n') + '\n'
}

// Cleanup on exit, Ctrl-C and SIGTERM; then end the way the signal would.
const cleanups = new Set()
let cursorHidden = false
let installed = false
const showCursor = () => { if (cursorHidden) { process.stderr.write('\x1b[?25h'); cursorHidden = false } }
const hideCursor = () => { if (process.stderr.isTTY) { process.stderr.write('\x1b[?25l'); cursorHidden = true; install() } }
function runCleanups() {
  for (const fn of [...cleanups].reverse()) { try { fn() } catch { /* best effort */ } }
  cleanups.clear()
  showCursor()
}
function interrupt(sig) {
  runCleanups()
  if (process.platform === 'win32') process.exit(sig === 'SIGINT' ? 130 : 143)
  process.removeAllListeners(sig)
  process.kill(process.pid, sig)
}
function install() {
  if (installed) return
  installed = true
  process.on('exit', runCleanups)
  for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => interrupt(sig))
}
function onExit(fn) {
  cleanups.add(fn)
  install()
  return () => cleanups.delete(fn)
}

// Yes/no question on stderr; never waits without a terminal.
async function confirm(question, { yes, flag = '--yes' }) {
  if (yes) return true
  if (!process.stdin.isTTY || !process.stderr.isTTY || hasFlag('--no-input')) {
    fail(`refusing to ask "${question}" without an interactive terminal`, { code: 2, hint: `pass ${flag} to confirm` })
  }
  const { createInterface } = await import('node:readline')
  const rl = createInterface({ input: process.stdin, output: process.stderr })
  try {
    const answer = await new Promise((resolve) => {
      rl.on('close', () => resolve(''))
      rl.on('SIGINT', () => { process.stderr.write('\n'); rl.close(); interrupt('SIGINT') })
      rl.question(`${question} [y/N] `, resolve)
    })
    return /^y(es)?$/i.test(answer.trim())
  } finally {
    rl.close()
  }
}

// Progress on stderr: a bar on a terminal, a few plain lines elsewhere.
function progress(total, { label, quiet }) {
  if (quiet) return { tick() {}, finish() {} }
  const t = detect(process.stderr)
  let done = 0
  let last = -Infinity
  const pct = () => (total ? Math.floor((done / total) * 100) : 100)
  const line = () => `${label} ${done}/${total} (${pct()}%)`
  const render = (force) => {
    const now = Date.now()
    if (t.animate) {
      if (!force && now - last < 50) return
      last = now
      const width = Math.max(10, Math.min(30, t.columns - line().length - 4))
      const fill = Math.round((width * pct()) / 100)
      process.stderr.write(`\r\x1b[2K${'█'.repeat(fill)}${'░'.repeat(width - fill)} ${line()}`)
    } else if (force || now - last >= 5000) {
      last = now
      process.stderr.write(line() + '\n')
    }
  }
  if (t.animate) hideCursor()
  return {
    tick() { done = Math.min(total, done + 1); render(false) },
    finish() { done = total; render(true); if (t.animate) { process.stderr.write('\r\x1b[2K'); showCursor() } },
  }
}

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

const OPTIONS = {
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean' },
  verbose: { type: 'boolean' },
  'no-input': { type: 'boolean' },
  'no-color': { type: 'boolean' },
  color: { type: 'boolean' },
  target: { type: 'string', short: 't' },
  json: { type: 'boolean' },
  quiet: { type: 'boolean', short: 'q' },
  'dry-run': { type: 'boolean', short: 'n' },
  yes: { type: 'boolean', short: 'y' },
  keep: { type: 'string' },
}
const BUILTIN = ['help', 'version', 'verbose', 'no-input', 'no-color', 'color']
const COMMANDS = {
  deploy: ['target', 'json', 'quiet', 'dry-run', 'yes'],
  rollback: ['target', 'json', 'quiet', 'dry-run', 'yes'],
  status: ['target', 'json', 'quiet'],
  prune: ['target', 'json', 'quiet', 'dry-run', 'yes', 'keep'],
  help: [],
}
const POSITIONALS = { deploy: 1, rollback: 0, status: 0, prune: 0, help: 1 }

function distance(a, b) {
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
function suggest(input, candidates) {
  const s = String(input).toLowerCase()
  const limit = s.length <= 4 ? 1 : s.length <= 8 ? 2 : 3
  let best = null
  let bestD = Infinity
  for (const cand of candidates) {
    const dist = distance(s, cand.toLowerCase())
    if (dist < bestD) { best = cand; bestD = dist }
  }
  if (best !== null && bestD <= limit && bestD < s.length) return best
  const pre = s.length >= 3 ? candidates.filter((x) => x.toLowerCase().startsWith(s)) : []
  return pre.length === 1 ? pre[0] : null
}

function parse(args) {
  const usage = `run '${NAME} --help' to see the options`
  const cut = args.indexOf('--')
  const head = cut === -1 ? args : args.slice(0, cut)
  const normal = head.map((a) => {
    if (!a.startsWith('--color=')) return a
    const v = a.slice(8)
    if (v === 'always') return '--color'
    if (v === 'never') return '--no-color'
    if (v === 'auto') return null
    return fail(`--color must be always, never or auto, got '${v}'`, { code: 2, hint: usage })
  }).filter((a) => a !== null)
  let parsed
  try {
    parsed = parseArgs({ args: cut === -1 ? normal : [...normal, ...args.slice(cut)], options: OPTIONS, allowPositionals: true, strict: true })
  } catch (err) {
    const bad = (/'(-{1,2}[^']+)'/.exec(err.message) || [])[1]
    if (err.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' && bad) {
      const near = suggest(bad.split('=')[0], Object.keys(OPTIONS).map((k) => `--${k}`))
      fail(`unknown option '${bad}'`, { code: 2, hint: near ? `did you mean '${near}'? ${usage}` : usage })
    }
    const msg = err.message.replace(/\. To specify.*$/s, '').replace(/^Option '/, "option '")
    fail(msg.charAt(0).toLowerCase() + msg.slice(1), { code: 2, hint: usage })
  }
  const out = { values: parsed.values, positionals: parsed.positionals, command: undefined }
  if (parsed.values.help || parsed.values.version || !parsed.positionals.length) return out
  const [cmd, ...rest] = parsed.positionals
  if (!COMMANDS[cmd]) {
    const near = suggest(cmd, Object.keys(COMMANDS))
    fail(`unknown command '${cmd}'`, { code: 2, hint: near ? `did you mean '${near}'? ${usage}` : usage })
  }
  const allowed = new Set([...BUILTIN, ...COMMANDS[cmd]])
  const extra = Object.keys(parsed.values).find((k) => !allowed.has(k))
  if (extra) fail(`'${cmd}' does not take --${extra}`, { code: 2, hint: `run '${NAME} --help' to see which options each command takes` })
  if (rest.length > POSITIONALS[cmd]) fail(`'${cmd}' got an unexpected argument '${rest[POSITIONALS[cmd]]}'`, { code: 2, hint: usage })
  out.command = cmd
  out.positionals = rest
  return out
}

// ---------------------------------------------------------------------------
// Configuration: flags > environment > project file > user file > defaults
// ---------------------------------------------------------------------------

function userConfigDir(env = process.env) {
  const xdg = env.XDG_CONFIG_HOME && path.isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : null
  const home = env.HOME || env.USERPROFILE || os.homedir()
  const base = xdg || (process.platform === 'win32' ? env.APPDATA || path.join(home, 'AppData', 'Roaming')
    : process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support')
      : path.join(home, '.config'))
  return path.join(base, NAME)
}

function readConfigFile(file, used) {
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return {}
    throw err
  }
  let data
  try { data = JSON.parse(text) } catch (err) {
    fail(`${file}: invalid JSON (${err.message})`, { hint: 'fix the file, or remove it' })
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail(`${file}: expected a JSON object`, { hint: 'for example {"target": "/srv/app"}' })
  const dir = path.dirname(file)
  const out = {}
  for (const key of ['target', 'source']) {
    if (data[key] === undefined) continue
    if (typeof data[key] !== 'string') fail(`${file}: "${key}" must be a string`, { hint: 'use a path in quotes' })
    out[key] = path.resolve(dir, data[key])
  }
  if (data.keep !== undefined) {
    if (!Number.isInteger(data.keep) || data.keep < 1) fail(`${file}: "keep" must be a whole number of 1 or more`, { hint: 'for example "keep": 5' })
    out.keep = data.keep
  }
  used.push(file)
  return out
}

function loadConfig(values, positionals) {
  const env = process.env
  const used = []
  const user = readConfigFile(path.join(userConfigDir(env), 'config.json'), used)
  const project = readConfigFile(path.resolve('shipit.json'), used)
  const cfg = { target: undefined, source: undefined, keep: 5, ...user, ...project }
  if (env.SHIPIT_TARGET) cfg.target = path.resolve(env.SHIPIT_TARGET)
  if (env.SHIPIT_SOURCE) cfg.source = path.resolve(env.SHIPIT_SOURCE)
  if (env.SHIPIT_KEEP) cfg.keep = parseKeep(env.SHIPIT_KEEP, 'SHIPIT_KEEP')
  if (values.target) cfg.target = path.resolve(values.target)
  if (positionals[0]) cfg.source = path.resolve(positionals[0])
  if (values.keep !== undefined) cfg.keep = parseKeep(values.keep, '--keep')
  cfg.used = used
  return cfg
}

function parseKeep(v, label) {
  if (!/^\d+$/.test(String(v)) || Number(v) < 1) fail(`${label} must be a whole number of 1 or more, got '${v}'`, { code: 2, hint: 'for example --keep 5' })
  return Number(v)
}

// ---------------------------------------------------------------------------
// Release store
// ---------------------------------------------------------------------------

const ID_RE = /^\d{8}T\d{9}(-\d+)?$/
const releasesDir = (t) => path.join(t, 'releases')
const currentFile = (t) => path.join(t, 'current')

function listReleases(target) {
  let names
  try { names = fs.readdirSync(releasesDir(target), { withFileTypes: true }) } catch (err) {
    if (err.code === 'ENOENT') return []
    throw err
  }
  return names.filter((d) => d.isDirectory() && ID_RE.test(d.name)).map((d) => d.name).sort()
}

function readCurrent(target) {
  let text
  try { text = fs.readFileSync(currentFile(target), 'utf8').trim() } catch (err) {
    if (err.code === 'ENOENT') return null
    throw err
  }
  if (!ID_RE.test(text)) fail(`${currentFile(target)}: does not hold a release id`, { hint: 'remove the file, or run a new deploy' })
  return text
}

function writeCurrent(target, id) {
  const tmp = `${currentFile(target)}.tmp-${process.pid}`
  fs.writeFileSync(tmp, id + '\n')
  fs.renameSync(tmp, currentFile(target))
}

function readMeta(target, id) {
  try { return JSON.parse(fs.readFileSync(path.join(releasesDir(target), id, '.shipit-release.json'), 'utf8')) } catch { return {} }
}

function newId(target) {
  const base = new Date().toISOString().replace(/[-:.Z]/g, '')   // 20261207T101530123
  let id = base
  for (let n = 2; fs.existsSync(path.join(releasesDir(target), id)); n++) id = `${base}-${n}`
  return id
}

function requireTarget(cfg) {
  if (!cfg.target) {
    fail('no target given', { code: 2, hint: 'pass --target <dir>, set SHIPIT_TARGET, or put "target" in shipit.json' })
  }
  return cfg.target
}

function requireExistingTarget(cfg) {
  const target = requireTarget(cfg)
  if (!fs.existsSync(target)) fail(`${target}: target folder does not exist`, { hint: `run '${NAME} deploy <source> --target ${target}' first` })
  return target
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`
const fmtBytes = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`)
const out = (s) => process.stdout.write(s + '\n')
const info = (opts, s) => { if (!opts.quiet) process.stderr.write(s + '\n') }
const json = (v) => out(JSON.stringify(v, null, 2))

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

async function scanSource(source, skipDir) {
  let st
  try { st = await fs.promises.stat(source) } catch (err) {
    if (err.code === 'ENOENT') fail(`${source}: source folder does not exist`, { hint: 'pass the folder to deploy, for example: shipit deploy ./dist' })
    throw err
  }
  if (!st.isDirectory()) fail(`${source}: source is not a folder`, { hint: 'pass a folder, not a file' })
  const files = []
  let skipped = 0
  const walk = async (dir, rel) => {
    for (const e of await fs.promises.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name)
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) {
        if (e.name === '.git' || path.resolve(full) === skipDir) continue
        await walk(full, r)
      } else if (e.isFile()) {
        files.push({ rel: r, full, size: (await fs.promises.stat(full)).size })
      } else skipped++
    }
  }
  await walk(source, '')
  files.sort((a, b) => (a.rel < b.rel ? -1 : 1))
  return { files, skipped }
}

async function cmdDeploy(cfg, v) {
  const target = requireTarget(cfg)
  if (!cfg.source) fail('no source folder given', { code: 2, hint: 'pass it as an argument: shipit deploy ./dist --target <dir>' })
  info(v, `Scanning ${cfg.source}...`)
  const { files, skipped } = await scanSource(cfg.source, target)
  if (!files.length) fail(`${cfg.source}: no files to deploy`, { hint: 'check that the folder is not empty' })
  const bytes = files.reduce((n, f) => n + f.size, 0)
  const id = newId(target)
  const previous = (() => { try { return readCurrent(target) } catch { return null } })()

  if (v['dry-run']) {
    if (v.json) return json({ dryRun: true, release: id, target, source: cfg.source, files: files.length, bytes, paths: files.map((f) => f.rel) })
    for (const f of files) out(`would copy ${f.rel}`)
    info(v, `Dry run: would deploy ${plural(files.length, 'file')} (${fmtBytes(bytes)}) to ${path.join(releasesDir(target), id)}`)
    return 0
  }

  if (!(await confirm(`Deploy ${plural(files.length, 'file')} (${fmtBytes(bytes)}) to ${target}?`, { yes: v.yes }))) {
    process.stderr.write(`${NAME}: aborted, nothing was deployed\n`)
    return 1
  }

  fs.mkdirSync(releasesDir(target), { recursive: true })
  // Leftovers from an interrupted run are safe to remove: they were never made current.
  for (const e of fs.readdirSync(releasesDir(target))) {
    if (e.startsWith('.tmp-')) fs.rmSync(path.join(releasesDir(target), e), { recursive: true, force: true })
  }
  const tmp = path.join(releasesDir(target), `.tmp-${id}`)
  const dropTmp = onExit(() => fs.rmSync(tmp, { recursive: true, force: true }))
  info(v, `Deploying ${plural(files.length, 'file')} to release ${id}`)
  const bar = progress(files.length, { label: 'Copying', quiet: v.quiet })
  fs.mkdirSync(tmp, { recursive: true })
  for (const f of files) {
    const dest = path.join(tmp, f.rel)
    await fs.promises.mkdir(path.dirname(dest), { recursive: true })
    await fs.promises.copyFile(f.full, dest)
    bar.tick()
  }
  bar.finish()
  fs.writeFileSync(path.join(tmp, '.shipit-release.json'), JSON.stringify({ id, files: files.length, bytes, source: cfg.source, createdAt: new Date().toISOString() }) + '\n')
  fs.renameSync(tmp, path.join(releasesDir(target), id))
  dropTmp()
  writeCurrent(target, id)

  if (skipped) process.stderr.write(`${NAME}: ${c.yellow('warning:')} skipped ${plural(skipped, 'entry')} that are not regular files\n`)
  info(v, `${c.green('✔')} Deployed ${plural(files.length, 'file')} (${fmtBytes(bytes)}) as release ${id}`)
  if (v.json) json({ release: id, previous, target, files: files.length, bytes })
  else out(id)
  return 0
}

async function cmdRollback(cfg, v) {
  const target = requireExistingTarget(cfg)
  const releases = listReleases(target)
  if (!releases.length) fail(`${target}: no releases found`, { hint: `deploy one first: ${NAME} deploy <source> --target ${target}` })
  const current = readCurrent(target)
  if (!current) fail(`${target}: no current release is set`, { hint: `see '${NAME} status --target ${target}'` })
  const prev = releases.filter((r) => r < current).at(-1)
  if (!prev) fail(`no release older than ${current}`, { hint: 'this is the oldest release, there is nothing to roll back to' })

  if (v['dry-run']) {
    if (v.json) return json({ dryRun: true, from: current, to: prev, target })
    out(`would roll back ${current} -> ${prev}`)
    return 0
  }
  if (!(await confirm(`Roll back from ${current} to ${prev}?`, { yes: v.yes }))) {
    process.stderr.write(`${NAME}: aborted, current release is still ${current}\n`)
    return 1
  }
  writeCurrent(target, prev)
  info(v, `${c.green('✔')} Rolled back from ${current} to ${prev}`)
  if (v.json) json({ from: current, to: prev, target })
  else out(prev)
  return 0
}

async function cmdStatus(cfg, v) {
  const target = requireExistingTarget(cfg)
  const releases = listReleases(target)
  const current = readCurrent(target)
  if (v.json) return json({ target, current, releases: releases.map((id) => ({ id, current: id === current, ...pick(readMeta(target, id)) })) })
  if (!releases.length) { info(v, `${target}: no releases yet`); return 0 }
  for (const id of [...releases].reverse()) {
    const m = readMeta(target, id)
    out(`${id === current ? '*' : ' '} ${id}  ${String(m.files ?? '?').padStart(6)} files  ${m.createdAt ?? ''}`.trimEnd())
  }
  if (!current) info(v, 'no release is current (the current file is missing)')
  else if (!releases.includes(current)) info(v, `${NAME}: ${c.yellow('warning:')} current release ${current} is missing from releases/`)
  return 0
}
const pick = (m) => ({ files: m.files, bytes: m.bytes, createdAt: m.createdAt })

async function cmdPrune(cfg, v) {
  const target = requireExistingTarget(cfg)
  const releases = listReleases(target)
  const current = readCurrent(target)
  const newest = new Set([...releases].reverse().slice(0, cfg.keep))
  if (current) newest.add(current)
  const doomed = releases.filter((r) => !newest.has(r))
  if (!doomed.length) {
    if (v.json) json({ target, deleted: [], kept: releases })
    else info(v, `Nothing to prune: ${plural(releases.length, 'release')}, keeping ${cfg.keep}`)
    return 0
  }
  if (v['dry-run']) {
    if (v.json) return json({ dryRun: true, target, deleted: doomed, kept: releases.filter((r) => newest.has(r)) })
    for (const id of doomed) out(`would delete ${id}`)
    return 0
  }
  if (!(await confirm(`Delete ${plural(doomed.length, 'old release')} from ${target}? This cannot be undone.`, { yes: v.yes }))) {
    process.stderr.write(`${NAME}: aborted, nothing was deleted\n`)
    return 1
  }
  const deleted = []
  for (const id of doomed) {
    fs.rmSync(path.join(releasesDir(target), id), { recursive: true, force: true })
    deleted.push(id)
    if (!v.json) out(id)
  }
  info(v, `${c.green('✔')} Deleted ${plural(deleted.length, 'release')}, kept ${newest.size}`)
  if (v.json) json({ target, deleted, kept: releases.filter((r) => newest.has(r)) })
  return 0
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(argv) {
  const { values, positionals, command } = parse(argv)
  if (values.help || command === 'help') { process.stdout.write(HELP); return 0 }
  if (values.version) { out(`${NAME} ${VERSION}`); return 0 }
  if (!command) {
    process.stderr.write(`usage: ${NAME} <deploy|rollback|status|prune> [options]\n`)
    process.stderr.write(`run '${NAME} --help' for examples and all options\n`)
    return 2
  }
  const cfg = loadConfig(values, positionals)
  if (values.verbose && cfg.used.length) info(values, `config: ${cfg.used.join(', ')}`)
  const handlers = { deploy: cmdDeploy, rollback: cmdRollback, status: cmdStatus, prune: cmdPrune }
  return handlers[command](cfg, values)
}

process.stdout.on('error', (err) => {
  if (err.code === 'EPIPE') process.exit(0)
  throw err
})

ARGS = process.argv.slice(2)
try {
  const code = await main(ARGS)
  if (typeof code === 'number') process.exitCode = code
} catch (raw) {
  const err = explain(raw)
  process.stderr.write(formatError(err, hasFlag('--verbose') || truthy(process.env.DEBUG)))
  process.exitCode = err instanceof CliError ? err.code : 1
}
