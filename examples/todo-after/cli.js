#!/usr/bin/env node
// todo - a tiny todo list for the terminal, a pipe or a CI job.

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { run, parse, fail, confirm, spinner, color, colorErr, onExit } from './lib/manners.js'

const NAME = 'todo'
const VERSION = '1.0.0'
const COMMANDS = ['add', 'list', 'done', 'remove', 'clear', 'export', 'help']

const HELP = `todo - keep a small todo list from the terminal

Examples:
  $ todo add "buy milk"
  $ todo done 1
  $ todo list --json | jq '.[] | select(.done == false)'

Usage: todo [command] [options] [--] [args]

Commands:
  add <text...>      add a todo (use -- before text that starts with -)
  list               list todos, one per line (the default command)
  done <id>          mark a todo as done
  remove <id>        remove one todo
  clear              remove all todos (asks first; --yes in scripts)
  export [file]      write todos as a text checklist (default todos.txt,
                     '-' for stdout; asks before overwriting a file)
  help               show this help

Options:
  -n, --dry-run      show what remove, clear or export would change, then stop
  -y, --yes          answer yes to the confirmation (clear, export)
  -f, --force        same as --yes
      --no-input     never ask a question; fail if one is needed
      --json         print the result as JSON on stdout
  -q, --quiet        print only the result, no status messages
      --file <path>  the todo list file to use
      --no-color     no colour (also NO_COLOR=1); --color forces it on
      --verbose      show details (stack traces) for unexpected errors
  -h, --help         show this help
      --version      show the version

Environment:
  TODO_FILE          the todo list file (--file wins over it)
  NO_COLOR, FORCE_COLOR, DEBUG=1 (same as --verbose)

Files:
  The list is kept in $XDG_DATA_HOME/todo/todos.json (default
  ~/.local/share/todo/todos.json; %APPDATA%\\todo\\todos.json on Windows).
  An existing ~/.todos.json from older versions is used if it exists.

Exit status:
  0 success, 1 failure (or confirmation declined), 2 usage error
`

const SHORT_USAGE_HINT = `run '${NAME} --help' to see the options`

// Which commands accept which of the optional flags. Anything else is a usage error.
const ALLOWED = {
  'dry-run': ['remove', 'clear', 'export'],
  yes: ['clear', 'export'],
  force: ['clear', 'export'],
  json: ['add', 'list', 'done', 'remove', 'clear'],
}

// ---------------------------------------------------------------------------
// Where the list lives
// ---------------------------------------------------------------------------

const absOrNull = (p) => (p && path.isAbsolute(p) ? p : null)

function dataHome(env) {
  return (
    absOrNull(env.XDG_DATA_HOME) ||
    (process.platform === 'win32' ? absOrNull(env.APPDATA) : null) ||
    path.join(os.homedir(), '.local', 'share')
  )
}

function listFile(values, env) {
  if (values.file) return path.resolve(values.file)
  if (env.TODO_FILE) return path.resolve(env.TODO_FILE)
  const legacy = path.join(os.homedir(), '.todos.json')
  if (fs.existsSync(legacy)) return legacy
  return path.join(dataHome(env), NAME, 'todos.json')
}

// ---------------------------------------------------------------------------
// Reading and writing
// ---------------------------------------------------------------------------

function ioError(err, verb, file, hint = 'check the path, or choose another list with --file or TODO_FILE') {
  const why = {
    EACCES: 'permission denied',
    EPERM: 'permission denied',
    EISDIR: 'it is a directory',
    ENOTDIR: 'a part of the path is not a directory',
    ENOSPC: 'the disk is full',
    EROFS: 'the file system is read-only',
    EINVAL: 'the name is not valid',
    // Reads treat ENOENT as "no list yet"; on a write it means the name or folder is not usable.
    ENOENT: 'the name or a folder in the path is not valid',
  }[err.code]
  if (!why) throw err
  fail(`cannot ${verb} ${file}: ${why}`, { hint, cause: err })
}

function load(file) {
  let raw
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (err) {
    if (err.code === 'ENOENT') return []
    ioError(err, 'read', file)
  }
  if (raw.trim() === '') return []
  let data
  try {
    data = JSON.parse(raw)
  } catch {
    fail(`cannot read ${file}: it is not valid JSON`, { hint: 'repair the file by hand, or move it away to start a new list' })
  }
  const valid = Array.isArray(data) && data.every((t) => t && Number.isInteger(t.id) && typeof t.text === 'string')
  if (!valid) fail(`cannot read ${file}: it is not a todo list`, { hint: 'expected a JSON array of {id, text, done}' })
  return data
}

// Write to a temp file next to the target, then rename, so an interrupt never leaves half a file.
function writeAtomic(file, content, hint) {
  const tmp = `${file}.${process.pid}.tmp`
  const forget = onExit(() => fs.rmSync(tmp, { force: true }))
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(tmp, content)
    fs.renameSync(tmp, file)
  } catch (err) {
    fs.rmSync(tmp, { force: true })
    ioError(err, 'write', file, hint)
  } finally {
    forget()
  }
}

const save = (file, todos) => writeAtomic(file, JSON.stringify(todos, null, 2) + '\n')

// ---------------------------------------------------------------------------
// Output helpers
// ---------------------------------------------------------------------------

const out = (s) => process.stdout.write(s)
const json = (v) => out(JSON.stringify(v, null, 2) + '\n')

function formatTodo(t, width) {
  const id = color.dim(`#${String(t.id).padEnd(width)}`)
  const mark = t.done ? color.green('[x]') : '[ ]'
  return `${id} ${mark} ${t.done ? color.dim(t.text) : t.text}`
}

function parseId(arg, command) {
  if (arg === undefined) fail('missing todo id', { code: 2, hint: `usage: ${NAME} ${command} <id>; list ids with '${NAME} list'` })
  const m = /^#?(\d+)$/.exec(arg)
  if (!m) fail(`'${arg}' is not a todo id`, { code: 2, hint: `ids are whole numbers; list them with '${NAME} list'` })
  return Number(m[1])
}

function findIndex(todos, id) {
  const i = todos.findIndex((t) => t.id === id)
  if (i === -1) fail(`no todo with id ${id}`, { hint: `list ids with '${NAME} list'` })
  return i
}

function maxArgs(positionals, n, command) {
  if (positionals.length > n) {
    fail(`unexpected argument '${positionals[n]}' for '${command}'`, { code: 2, hint: SHORT_USAGE_HINT })
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

// A closed pipe (todo list | head -1) is not an error.
process.stdout.on('error', (err) => {
  if (err.code === 'EPIPE') process.exit(process.exitCode ?? 0)
  throw err
})

run(async () => {
  const { values, command: cmd, positionals } = parse({
    name: NAME,
    commands: COMMANDS,
    options: {
      'dry-run': { type: 'boolean', short: 'n' },
      yes: { type: 'boolean', short: 'y' },
      force: { type: 'boolean', short: 'f' },
      'no-input': { type: 'boolean' },
      json: { type: 'boolean' },
      quiet: { type: 'boolean', short: 'q' },
      file: { type: 'string' },
      color: { type: 'boolean' },
      'no-color': { type: 'boolean' },
      verbose: { type: 'boolean' },
    },
  })

  if (values.help || cmd === 'help') return void out(HELP)
  if (values.version) return void out(`${NAME} ${VERSION}\n`)

  const command = cmd ?? 'list'
  for (const [flag, cmds] of Object.entries(ALLOWED)) {
    if (values[flag] && !cmds.includes(command)) {
      fail(`option '--${flag}' does not apply to '${command}'`, { code: 2, hint: SHORT_USAGE_HINT })
    }
  }

  const say = values.quiet ? () => {} : (s) => process.stderr.write(s + '\n')
  const ok = (s) => say(`${colorErr.green('✔')} ${s}`)
  const file = listFile(values, process.env)
  const yes = Boolean(values.yes || values.force)

  switch (command) {
    case 'list': {
      maxArgs(positionals, 0, command)
      const todos = load(file)
      if (values.json) return void json(todos)
      if (todos.length === 0) return void say(`no todos yet; add one with: ${NAME} add "something"`)
      const width = Math.max(...todos.map((t) => String(t.id).length))
      out(todos.map((t) => formatTodo(t, width)).join('\n') + '\n')
      return
    }

    case 'add': {
      const text = positionals.join(' ').trim()
      if (!text) fail('missing todo text', { code: 2, hint: `usage: ${NAME} add <text...>, for example: ${NAME} add "buy milk"` })
      const todos = load(file)
      const id = todos.length ? Math.max(...todos.map((t) => t.id)) + 1 : 1
      const todo = { id, text, done: false }
      todos.push(todo)
      save(file, todos)
      if (values.json) return void json(todo)
      ok(`added #${id}: ${text}`)
      return
    }

    case 'done': {
      maxArgs(positionals, 1, command)
      const id = parseId(positionals[0], command)
      const todos = load(file)
      const todo = todos[findIndex(todos, id)]
      const already = todo.done
      if (!already) {
        todo.done = true
        save(file, todos)
      }
      if (values.json) return void json(todo)
      ok(already ? `#${id} was already done: ${todo.text}` : `done #${id}: ${todo.text}`)
      return
    }

    case 'remove': {
      maxArgs(positionals, 1, command)
      const id = parseId(positionals[0], command)
      const todos = load(file)
      const i = findIndex(todos, id)
      if (values['dry-run']) return void out(`would remove #${id}: ${todos[i].text}\n`)
      const [gone] = todos.splice(i, 1)
      save(file, todos)
      if (values.json) return void json(gone)
      ok(`removed #${id}: ${gone.text}`)
      return
    }

    case 'clear': {
      maxArgs(positionals, 0, command)
      const todos = load(file)
      const n = todos.length
      if (values['dry-run']) {
        out(todos.map((t) => `would remove #${t.id}: ${t.text}\n`).join(''))
        say(`${n} todo${n === 1 ? '' : 's'} would be removed; nothing was changed`)
        return
      }
      if (n === 0) {
        if (values.json) return void json({ removed: 0 })
        return void say('nothing to clear')
      }
      if (!(await confirm(`Delete all ${n} todo${n === 1 ? '' : 's'}?`, { yes }))) {
        say('cancelled; nothing was changed')
        return 1
      }
      save(file, [])
      if (values.json) return void json({ removed: n })
      ok(`removed all ${n} todo${n === 1 ? '' : 's'}`)
      return
    }

    case 'export': {
      maxArgs(positionals, 1, command)
      const target = positionals[0] ?? 'todos.txt'
      const todos = load(file)
      const text = todos.map((t) => `[${t.done ? 'x' : ' '}] ${t.text}\n`).join('')
      if (target === '-') {
        if (values['dry-run']) return void say(`would write ${todos.length} todos to stdout`)
        return void out(text)
      }
      const dest = path.resolve(target)
      const exists = fs.existsSync(dest)
      if (values['dry-run']) {
        return void out(`would ${exists ? 'overwrite' : 'create'} ${target} with ${todos.length} todos\n`)
      }
      if (exists && !(await confirm(`Overwrite ${target}?`, { yes, flag: '--force' }))) {
        say('cancelled; nothing was changed')
        return 1
      }
      const spin = values.quiet ? null : spinner(`exporting ${todos.length} todos`)
      try {
        writeAtomic(dest, text, 'check the path, or export to another file')
      } catch (err) {
        spin?.stop()
        throw err
      }
      spin?.succeed(`exported ${todos.length} todos to ${target}`)
      return
    }
  }
}, { name: NAME })
