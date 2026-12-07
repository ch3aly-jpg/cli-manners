#!/usr/bin/env node
'use strict'
// todo - a small todo list for the terminal. Single file, no dependencies.

const VERSION = '1.0.0'
const NAME = 'todo'

const HELP = `todo - keep a list of things to do

Examples:
  $ todo add buy milk
  $ todo list
  $ todo done 1

Usage:
  todo <command> [options]

Commands:
  add <text...>     add a todo; prints the new id on stdout
  list              list todos, one per line: id, mark, text
  done <id>         mark a todo as done
  remove <id>       remove one todo (use --dry-run to preview)
  clear             remove all todos, or only done ones with --done

Options:
  -h, --help        show this help
  --version         show the version
  --json            print JSON on stdout (add, list, done, remove, clear)
  -n, --dry-run     show what would change, change nothing (remove, clear)
  -y, --yes         do not ask for confirmation (clear)
  --done            clear only the done todos (clear)
  --pending         list only todos that are not done (list)
  --no-input        never ask questions
  --color, --no-color   force colour on or off
  --verbose         show details for unexpected errors

Environment:
  TODO_FILE         path of the JSON file that stores the todos
                    (default: ${'$XDG_DATA_HOME'}/todo/todos.json, or
                    ~/.local/share/todo/todos.json; %APPDATA%\\todo\\todos.json
                    on Windows)
  NO_COLOR          turn colour off
  DEBUG             same as --verbose

Exit codes: 0 ok, 1 failure or answered no, 2 usage error, 130 interrupted.
`

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { parseArgs } = require('node:util')

// ---------------------------------------------------------------- errors

class CliError extends Error {
  constructor(message, { hint, code = 1, cause } = {}) {
    super(message, cause ? { cause } : undefined)
    this.hint = hint
    this.code = code
  }
}
const fail = (message, opts) => { throw new CliError(message, opts) }
const usageErr = (message, hint) => fail(message, { code: 2, hint: hint || `run '${NAME} --help' to see the usage` })

const SYSTEM = {
  ENOENT: ['no such file or directory', 'check the path'],
  EACCES: ['permission denied', 'check the file permissions'],
  EPERM: ['operation not permitted', 'check the file permissions, or close programs that hold the file'],
  EISDIR: ['is a directory, expected a file', 'set TODO_FILE to a file path'],
  ENOTDIR: ['a part of the path is not a directory', 'check the path'],
  ENOSPC: ['no space left on the device', 'free some disk space and run again'],
  EROFS: ['the file system is read-only', 'set TODO_FILE to a writable path'],
  EMFILE: ['too many open files', 'close other programs and run again'],
}

function explain(err) {
  if (err instanceof CliError || !err || !SYSTEM[err.code]) return err
  const [what, hint] = SYSTEM[err.code]
  return new CliError(`${err.path ? err.path + ': ' : ''}${what}`, { hint, cause: err })
}

// ---------------------------------------------------------------- terminal

const argv = process.argv.slice(2)
const flagArgs = (() => { const i = argv.indexOf('--'); return i === -1 ? argv : argv.slice(0, i) })()
const truthy = (v) => v !== undefined && v !== '' && v !== '0' && String(v).toLowerCase() !== 'false'

function colorOn(stream) {
  const env = process.env
  const flag = flagArgs.findLast((a) => a === '--no-color' || a === '--color' || a.startsWith('--color='))
  if (flag === '--no-color' || flag === '--color=never') return false
  if (flag === '--color' || flag === '--color=always') return true
  if (env.NO_COLOR) return false
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== '') return truthy(env.FORCE_COLOR)
  if (env.CLICOLOR_FORCE && env.CLICOLOR_FORCE !== '0') return true
  if (env.TERM === 'dumb') return false
  return Boolean(stream.isTTY)
}
const paint = (code, stream) => (s) => (colorOn(stream) ? `\x1b[${code}m${s}\x1b[0m` : String(s))
const out = { green: paint(32, process.stdout), dim: paint(2, process.stdout) }
const err = { red: paint(31, process.stderr), yellow: paint(33, process.stderr), dim: paint(2, process.stderr) }

const say = (s) => process.stderr.write(s + '\n') // messages for people go to stderr

// ---------------------------------------------------------------- typos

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
function suggest(input, list) {
  const s = input.toLowerCase()
  const limit = s.length <= 4 ? 1 : s.length <= 8 ? 2 : 3
  let best = null, bestD = Infinity
  for (const c of list) { const d = distance(s, c.toLowerCase()); if (d < bestD) { best = c; bestD = d } }
  if (best !== null && bestD <= limit && bestD < s.length) return best
  const pre = s.length >= 3 ? list.filter((c) => c.toLowerCase().startsWith(s)) : []
  return pre.length === 1 ? pre[0] : null
}

// ---------------------------------------------------------------- arguments

const OPTIONS = {
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean' },
  verbose: { type: 'boolean' },
  'no-input': { type: 'boolean' },
  'no-color': { type: 'boolean' },
  color: { type: 'boolean' },
  json: { type: 'boolean' },
  'dry-run': { type: 'boolean', short: 'n' },
  yes: { type: 'boolean', short: 'y' },
  done: { type: 'boolean' },
  pending: { type: 'boolean' },
}
const COMMANDS = {
  add: ['json'],
  list: ['json', 'pending'],
  done: ['json'],
  remove: ['json', 'dry-run'],
  clear: ['json', 'dry-run', 'yes', 'done'],
}
const GLOBAL = ['help', 'version', 'verbose', 'no-input', 'no-color', 'color']

function parseCommandLine() {
  const cut = argv.indexOf('--')
  const head = cut === -1 ? argv : argv.slice(0, cut)
  const tail = cut === -1 ? [] : argv.slice(cut)
  const normal = head.map((a) => {
    if (!a.startsWith('--color=')) return a
    const v = a.slice(8)
    if (v === 'always') return '--color'
    if (v === 'never') return '--no-color'
    if (v === 'auto') return null
    return usageErr(`--color must be always, never or auto, got '${v}'`)
  }).filter((a) => a !== null)

  let parsed
  try {
    parsed = parseArgs({ args: [...normal, ...tail], options: OPTIONS, allowPositionals: true, strict: true })
  } catch (e) {
    const bad = (/'(-{1,2}[^']+)'/.exec(e.message) || [])[1]
    if (e.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' && bad) {
      const near = suggest(bad.split('=')[0], Object.keys(OPTIONS).map((k) => `--${k}`))
      usageErr(`unknown option '${bad}'`, `${near ? `did you mean '${near}'? ` : ''}run '${NAME} --help' to see the options`)
    }
    const msg = e.message.replace(/\. To specify.*$/s, '').replace(/^Option '/, "option '")
    usageErr(msg.charAt(0).toLowerCase() + msg.slice(1))
  }
  const { values, positionals } = parsed
  if (values.help || values.version) return { values, command: null, args: [] }
  if (positionals.length === 0) return { values, command: null, args: [] }

  const [command, ...args] = positionals
  if (!(command in COMMANDS)) {
    const near = suggest(command, Object.keys(COMMANDS))
    usageErr(`unknown command '${command}'`, `${near ? `did you mean '${near}'? ` : ''}run '${NAME} --help' to see the commands`)
  }
  const allowed = new Set([...GLOBAL, ...COMMANDS[command]])
  const extra = Object.keys(values).find((k) => !allowed.has(k))
  if (extra) usageErr(`'${command}' does not take --${extra}`, `run '${NAME} --help' to see the options`)
  return { values, command, args }
}

// ---------------------------------------------------------------- storage

function dataFile() {
  if (process.env.TODO_FILE) return path.resolve(process.env.TODO_FILE)
  const env = process.env
  const home = env.HOME || env.USERPROFILE || os.homedir()
  const xdg = env.XDG_DATA_HOME && path.isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : null
  let base = xdg
  if (!base) {
    if (process.platform === 'win32') base = env.APPDATA || path.join(home, 'AppData', 'Roaming')
    else if (process.platform === 'darwin') base = path.join(home, 'Library', 'Application Support')
    else base = path.join(home, '.local', 'share')
  }
  return path.join(base, NAME, 'todos.json')
}

function load(file) {
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (e) {
    if (e.code === 'ENOENT') return { nextId: 1, todos: [] }
    throw e
  }
  if (text.trim() === '') return { nextId: 1, todos: [] }
  let data
  try {
    data = JSON.parse(text)
  } catch (e) {
    return fail(`${file}: not valid JSON (${e.message})`, { hint: 'repair or delete the file, or set TODO_FILE to another path' })
  }
  if (!data || !Array.isArray(data.todos)) {
    return fail(`${file}: unexpected file contents`, { hint: 'repair or delete the file, or set TODO_FILE to another path' })
  }
  const max = data.todos.reduce((m, t) => Math.max(m, Number(t.id) || 0), 0)
  return { nextId: Math.max(Number(data.nextId) || 1, max + 1), todos: data.todos }
}

function save(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n')
    fs.renameSync(tmp, file)
  } catch (e) {
    try { fs.unlinkSync(tmp) } catch {}
    throw e
  }
}

// ---------------------------------------------------------------- helpers

const printJson = (v) => process.stdout.write(JSON.stringify(v, null, 2) + '\n')

function parseId(args, cmd) {
  if (args.length === 0) usageErr(`'${cmd}' needs a todo id`, `usage: ${NAME} ${cmd} <id>`)
  if (args.length > 1) usageErr(`'${cmd}' takes one id, got ${args.length} arguments`, `usage: ${NAME} ${cmd} <id>`)
  if (!/^\d+$/.test(args[0])) usageErr(`'${args[0]}' is not a todo id`, `ids are numbers; list them with '${NAME} list'`)
  return Number(args[0])
}

function find(data, id) {
  const todo = data.todos.find((t) => t.id === id)
  if (!todo) fail(`no todo with id ${id}`, { hint: `list ids with '${NAME} list'` })
  return todo
}

function confirm(question, { yes, noInput }) {
  if (yes) return Promise.resolve(true)
  if (!process.stdin.isTTY || !process.stderr.isTTY || noInput) {
    fail(`refusing to ask "${question}" without an interactive terminal`, { code: 2, hint: 'pass --yes to confirm, or --dry-run to preview' })
  }
  const rl = require('node:readline').createInterface({ input: process.stdin, output: process.stderr })
  return new Promise((resolve) => {
    rl.on('close', () => resolve(false))
    rl.on('SIGINT', () => {
      process.stderr.write('\n')
      rl.close()
      interrupt()
    })
    rl.question(`${question} [y/N] `, (a) => { rl.close(); resolve(/^y(es)?$/i.test(a.trim())) })
  })
}

function interrupt() {
  if (process.platform === 'win32') process.exit(130)
  process.removeAllListeners('SIGINT')
  process.kill(process.pid, 'SIGINT')
}

// ---------------------------------------------------------------- commands

function cmdAdd({ values, args }, file) {
  const text = args.join(' ').trim()
  if (!text) usageErr("'add' needs the text of the todo", `usage: ${NAME} add <text...>`)
  const data = load(file)
  const todo = { id: data.nextId, text, done: false, created: new Date().toISOString() }
  data.todos.push(todo)
  data.nextId += 1
  save(file, data)
  if (values.json) printJson(todo)
  else {
    process.stdout.write(`${todo.id}\n`)
    say(`Added todo ${todo.id}: ${text}`)
  }
}

function cmdList({ values, args }, file) {
  if (args.length) usageErr(`'list' takes no arguments, got '${args[0]}'`)
  const data = load(file)
  const todos = values.pending ? data.todos.filter((t) => !t.done) : data.todos
  if (values.json) return printJson(todos)
  if (todos.length === 0) return say(values.pending ? 'no pending todos' : `no todos yet; add one with '${NAME} add <text>'`)
  const width = String(Math.max(...todos.map((t) => t.id))).length
  for (const t of todos) {
    const mark = t.done ? out.green('[x]') : '[ ]'
    const text = t.done ? out.dim(t.text) : t.text
    process.stdout.write(`${String(t.id).padStart(width)}  ${mark}  ${text}\n`)
  }
}

function cmdDone({ values, args }, file) {
  const id = parseId(args, 'done')
  const data = load(file)
  const todo = find(data, id)
  if (todo.done) {
    say(`todo ${id} was already done`)
  } else {
    todo.done = true
    todo.completed = new Date().toISOString()
    save(file, data)
    say(`Marked todo ${id} as done`)
  }
  if (values.json) printJson(todo)
}

function cmdRemove({ values, args }, file) {
  const id = parseId(args, 'remove')
  const data = load(file)
  const todo = find(data, id)
  if (values['dry-run']) {
    if (values.json) return printJson({ dryRun: true, removed: [todo] })
    return void process.stdout.write(`would remove todo ${id}: ${todo.text}\n`)
  }
  data.todos = data.todos.filter((t) => t.id !== id)
  save(file, data)
  if (values.json) printJson({ removed: [todo] })
  else say(`Removed todo ${id}: ${todo.text}`)
}

async function cmdClear({ values, args }, file) {
  if (args.length) usageErr(`'clear' takes no arguments, got '${args[0]}'`)
  const data = load(file)
  const victims = values.done ? data.todos.filter((t) => t.done) : data.todos
  const what = values.done ? 'done todos' : 'todos'
  if (values['dry-run']) {
    if (values.json) return printJson({ dryRun: true, removed: victims })
    for (const t of victims) process.stdout.write(`would remove todo ${t.id}: ${t.text}\n`)
    return
  }
  if (victims.length === 0) {
    if (values.json) printJson({ removed: [] })
    else say(`no ${what} to remove`)
    return
  }
  const ok = await confirm(`Delete ${victims.length} ${what}?`, { yes: values.yes, noInput: values['no-input'] })
  if (!ok) { say('cancelled; nothing was removed'); return 1 }
  const gone = new Set(victims.map((t) => t.id))
  data.todos = data.todos.filter((t) => !gone.has(t.id))
  save(file, data)
  if (values.json) printJson({ removed: victims })
  else say(`Removed ${victims.length} ${what}`)
}

// ---------------------------------------------------------------- main

async function main() {
  const cmd = parseCommandLine()
  if (cmd.values.help) return void process.stdout.write(HELP)
  if (cmd.values.version) return void process.stdout.write(`${NAME} ${VERSION}\n`)
  if (!cmd.command) {
    process.stderr.write(`usage: ${NAME} <add|list|done|remove|clear> [options]\n`)
    process.stderr.write(`run '${NAME} --help' for examples and options\n`)
    return 2
  }
  const file = dataFile()
  const handlers = { add: cmdAdd, list: cmdList, done: cmdDone, remove: cmdRemove, clear: cmdClear }
  return handlers[cmd.command](cmd, file)
}

process.stdout.on('error', (e) => {
  if (e.code === 'EPIPE') process.exit(0)
  throw e
})
process.once('SIGINT', interrupt)

main().then(
  (code) => { if (typeof code === 'number') process.exitCode = code },
  (raw) => {
    const e = explain(raw)
    const verbose = flagArgs.includes('--verbose') || truthy(process.env.DEBUG)
    const expected = e instanceof CliError
    const lines = [`${NAME}: ${err.red('error:')} ${expected ? e.message : `unexpected error: ${e && e.message ? e.message : e}`}`]
    if (expected && e.hint) lines.push(`${err.dim('hint:')} ${e.hint}`)
    if (!expected && !verbose) lines.push(`${err.dim('hint:')} run again with --verbose (or DEBUG=1) to see the details`)
    if (verbose && e && e.stack) lines.push(err.dim(e.stack))
    process.stderr.write(lines.join('\n') + '\n')
    process.exitCode = expected ? e.code : 1
  },
)
