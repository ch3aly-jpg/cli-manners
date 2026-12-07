import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync, spawn } from 'node:child_process'
import { sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  detect, colors, stripAnsi, distance, suggest, parse, CliError, fail, formatError, confirm, spinner, progress, explain, paths,
} from '../src/manners.js'

const tty = (extra = {}) => ({ isTTY: true, columns: 80, ...extra })
const pipe = () => ({ isTTY: false })
const sink = (isTTY = false) => { const s = { isTTY, columns: 80, out: '', write(x) { s.out += x; return true } }; return s }
const env0 = { TERM: 'xterm-256color' }

test('colour is on for a TTY and off for a pipe', () => {
  assert.equal(detect({ stream: tty(), env: env0, argv: [] }).color, true)
  assert.equal(detect({ stream: pipe(), env: env0, argv: [] }).color, false)
})

test('NO_COLOR with any non-empty value turns colour off; empty NO_COLOR is ignored', () => {
  for (const v of ['1', 'true', '0', 'anything']) assert.equal(detect({ stream: tty(), env: { ...env0, NO_COLOR: v }, argv: [] }).color, false, v)
  assert.equal(detect({ stream: tty(), env: { ...env0, NO_COLOR: '' }, argv: [] }).color, true)
})

test('FORCE_COLOR turns colour on in a pipe; FORCE_COLOR=0 turns it off on a TTY', () => {
  assert.equal(detect({ stream: pipe(), env: { ...env0, FORCE_COLOR: '1' }, argv: [] }).color, true)
  assert.equal(detect({ stream: tty(), env: { ...env0, FORCE_COLOR: '0' }, argv: [] }).color, false)
  assert.equal(detect({ stream: pipe(), env: { ...env0, CLICOLOR_FORCE: '1' }, argv: [] }).color, true)
})

test('NO_COLOR beats FORCE_COLOR, flags beat both, TERM=dumb turns colour and animation off', () => {
  assert.equal(detect({ stream: tty(), env: { NO_COLOR: '1', FORCE_COLOR: '1' }, argv: [] }).color, false)
  assert.equal(detect({ stream: pipe(), env: { NO_COLOR: '1' }, argv: ['--color'] }).color, true)
  assert.equal(detect({ stream: tty(), env: { FORCE_COLOR: '1' }, argv: ['--no-color'] }).color, false)
  assert.equal(detect({ stream: tty(), env: { FORCE_COLOR: '1' }, argv: ['--color=never'] }).color, false)
  const dumb = detect({ stream: tty(), env: { TERM: 'dumb' }, argv: [] })
  assert.equal(dumb.color, false)
  assert.equal(dumb.animate, false)
})

test('interactive needs a TTY on stdin and on the stream, and no --no-input', () => {
  assert.equal(detect({ stream: tty(), stdin: tty(), env: env0, argv: [] }).interactive, true)
  assert.equal(detect({ stream: tty(), stdin: pipe(), env: env0, argv: [] }).interactive, false)
  assert.equal(detect({ stream: tty(), stdin: tty(), env: env0, argv: ['--no-input'] }).interactive, false)
})

test('colour functions are no-ops when off and wrap with reset codes when on', () => {
  assert.equal(colors(false).red('x'), 'x')
  assert.equal(colors(true).red('x'), '\x1b[31mx\x1b[39m')
  assert.equal(stripAnsi(colors(true).bold(colors(true).green('ok'))), 'ok')
})

test('Damerau-Levenshtein counts a swap of neighbours as one edit', () => {
  assert.equal(distance('lsit', 'list'), 1)
  assert.equal(distance('kitten', 'sitting'), 3)
  assert.equal(distance('', 'abc'), 3)
  assert.equal(distance('same', 'same'), 0)
})

test('suggest finds the nearest candidate and refuses wild guesses', () => {
  const cmds = ['list', 'add', 'remove', 'export', 'status']
  assert.equal(suggest('lsit', cmds), 'list')
  assert.equal(suggest('remvoe', cmds), 'remove')
  assert.equal(suggest('STATSU', cmds), 'status')
  assert.equal(suggest('exp', cmds), 'export') // unique prefix
  assert.equal(suggest('zzz', cmds), null)
  assert.equal(suggest('rm', ['ls', 'cp']), null) // 2 edits on a 2-letter word is a guess, not a typo
  assert.equal(suggest('--jsno', ['--json', '--yes']), '--json')
})

test('parse rejects unknown options and commands as usage errors with a suggestion', () => {
  const spec = { options: { json: { type: 'boolean' }, verbose: { type: 'boolean' } }, commands: ['list', 'add'], name: 'todo' }
  assert.throws(() => parse({ ...spec, args: ['--jsno'] }), (e) => e instanceof CliError && e.code === 2 && /did you mean '--json'/.test(e.hint))
  assert.throws(() => parse({ ...spec, args: ['lsit'] }), (e) => e.code === 2 && /unknown command 'lsit'/.test(e.message) && /'list'/.test(e.hint))
  const ok = parse({ ...spec, args: ['add', 'milk', '--json'] })
  assert.equal(ok.command, 'add')
  assert.deepEqual(ok.positionals, ['milk'])
  assert.equal(ok.values.json, true)
  assert.equal(parse({ ...spec, args: ['-h'] }).values.help, true)
})

test('expected errors format as one line plus a hint, with no stack trace', () => {
  let err
  try { fail('todo 9 does not exist', { hint: 'see ids with: todo list' }) } catch (e) { err = e }
  const text = formatError(err, { name: 'todo' })
  assert.equal(text, 'todo: error: todo 9 does not exist\nhint: see ids with: todo list\n')
  assert.equal(err.code, 1)
})

test('unexpected errors hide the stack unless verbose', () => {
  const quiet = formatError(new TypeError('x is undefined'))
  assert.match(quiet, /unexpected error: x is undefined/)
  assert.doesNotMatch(quiet, /\n\s+at /)
  assert.match(formatError(new TypeError('x'), { verbose: true }), /\n\s+at /)
})

test('confirm never waits when stdin is not a TTY: it fails and names the flag', async () => {
  await assert.rejects(confirm('Delete 3 todos?', { stdin: pipe(), stderr: tty(), argv: [] }), (e) => e.code === 2 && /--yes/.test(e.hint))
  assert.equal(await confirm('Delete?', { yes: true, stdin: pipe(), stderr: pipe() }), true)
  await assert.rejects(confirm('Delete?', { stdin: tty(), stderr: tty(), argv: ['--no-input'] }))
})

test('spinner degrades to plain lines without a TTY', () => {
  const s = sink(false)
  const sp = spinner('uploading', { stream: s, env: env0, argv: [] })
  sp.succeed('uploaded 3 files')
  assert.equal(s.out, 'uploading...\nuploaded 3 files\n')
  assert.doesNotMatch(s.out, /\r|\x1b/)
})

test('spinner on a TTY animates with carriage returns and restores the cursor', () => {
  const s = sink(true)
  const sp = spinner('working', { stream: s, env: env0, argv: [] })
  sp.succeed()
  assert.match(s.out, /\x1b\[\?25l/)
  assert.match(s.out, /\r/)
  assert.match(s.out, /\x1b\[\?25h$/)
})

test('progress in CI prints a few periodic lines, never carriage returns', () => {
  const s = sink(false)
  let t = 0
  const bar = progress(1000, { stream: s, env: { ...env0, CI: 'true' }, argv: [], label: 'files', everyMs: 5000, now: () => t })
  for (let i = 0; i < 1000; i++) { t += 30; bar.tick() } // 30 s of work
  bar.finish()
  const lines = s.out.trim().split('\n')
  assert.ok(lines.length >= 6 && lines.length <= 8, `got ${lines.length} lines`)
  assert.equal(lines.at(-1), 'files 1000/1000 (100%)')
  assert.doesNotMatch(s.out, /\r|\x1b/)
})

test('a CLI built with run() exits 2 on usage errors, 1 on failures, and never prints a stack', () => {
  const good = new URL('./fixtures/good.js', import.meta.url).pathname.replace(/^\/(\w:)/, '$1')
  const r1 = spawnSync(process.execPath, [good, '--jsno'], { encoding: 'utf8' })
  assert.equal(r1.status, 2)
  assert.equal(r1.stdout, '')
  assert.match(r1.stderr, /unknown option '--jsno'/)
  assert.match(r1.stderr, /did you mean '--json'/)
  const r2 = spawnSync(process.execPath, [good, 'remove', '99'], { encoding: 'utf8', cwd: new URL('.', import.meta.url).pathname.replace(/^\/(\w:)/, '$1') })
  assert.equal(r2.status, 1)
  assert.doesNotMatch(r2.stderr, /\n\s+at /)
})

test('the skill ships identical copies of the library and the checker', () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')
  assert.equal(read('../src/manners.js'), read('../skills/cli-manners/assets/manners.js'), 'run npm run sync')
  assert.equal(read('../src/check.js'), read('../skills/cli-manners/assets/check.js'), 'run npm run sync')
  assert.equal(read('../bin/cli-manners.js').replaceAll("'../src/", "'./"), read('../skills/cli-manners/assets/cli-manners.js'), 'run npm run sync')
  const version = JSON.parse(read('../package.json')).version
  assert.match(read('../bin/cli-manners.js'), new RegExp(`const VERSION = '${version.replace(/\./g, '\\.')}'`))
})

test('flags after a bare -- are text, not flags', () => {
  assert.equal(detect({ stream: tty(), env: env0, argv: ['add', '--', '--no-color'] }).color, true)
  const r = parse({ args: ['add', '--', '--verbose'], commands: ['add'] })
  assert.deepEqual(r.positionals, ['--verbose'])
  assert.equal(r.values.verbose, undefined)
})

test('the last colour flag wins, and --color=always|never|auto parse', () => {
  assert.equal(detect({ stream: pipe(), env: env0, argv: ['--no-color', '--color'] }).color, true)
  assert.equal(detect({ stream: tty(), env: env0, argv: ['--color', '--no-color'] }).color, false)
  assert.equal(parse({ args: ['--color=always'] }).values.color, true)
  assert.equal(parse({ args: ['--color=never'] }).values['no-color'], true)
  assert.throws(() => parse({ args: ['--color=sometimes'] }), (e) => e.code === 2)
  for (const f of ['--verbose', '--no-input', '--no-color', '--color']) assert.doesNotThrow(() => parse({ args: [f] }), f)
})

test('per-command options: a flag on a command that does not take it is a usage error', () => {
  const spec = { options: { json: { type: 'boolean' }, yes: { type: 'boolean' } }, commands: { list: ['json'], clear: ['yes'] } }
  assert.equal(parse({ ...spec, args: ['clear', '--yes'] }).values.yes, true)
  assert.throws(() => parse({ ...spec, args: ['list', '--yes'] }), (e) => e.code === 2 && /'list' does not take --yes/.test(e.message))
})

test('system errors become expected errors with a hint', () => {
  const e = explain(Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT', path: 'todos.json' }))
  assert.ok(e instanceof CliError)
  assert.equal(e.message, 'todos.json: no such file or directory')
  const other = new Error('boom')
  assert.equal(explain(other), other)
  assert.doesNotMatch(formatError(e, { verbose: true }), /\n\s+at /) // expected errors never show a stack
})

test('paths follow XDG when set, and the platform default otherwise', () => {
  const slash = (p) => p.replaceAll(sep, '/')
  assert.equal(slash(paths('todo', { env: { XDG_DATA_HOME: '/x/data' }, platform: 'linux', home: '/h' }).data), '/x/data/todo')
  assert.equal(slash(paths('todo', { env: { XDG_DATA_HOME: 'relative' }, platform: 'linux', home: '/h' }).data), '/h/.local/share/todo')
  assert.equal(slash(paths('todo', { env: { APPDATA: 'C:/R', LOCALAPPDATA: 'C:/L' }, platform: 'win32', home: 'C:/h' }).cache), 'C:/L/todo')
})

test('quiet spinners print nothing; labels ending in ... are not doubled', () => {
  const s = sink(false)
  spinner('x', { stream: s, quiet: true }).succeed()
  assert.equal(s.out, '')
  spinner('loading...', { stream: s, env: env0, argv: [] }).stop()
  assert.equal(s.out, 'loading...\n')
})

test('a closed stdout pipe (tool | head -1) ends quietly with exit 0', async () => {
  const lib = JSON.stringify(new URL('../src/manners.js', import.meta.url).href)
  const code = `import { run } from ${lib}; run(async () => { for (let i = 0; i < 1e6; i++) { if (!process.stdout.write('line ' + i + '\\n')) await new Promise((r) => process.stdout.once('drain', r)) } })`
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'pipe'] })
  let err = ''
  child.stderr.on('data', (d) => { err += d })
  child.stdout.once('data', () => child.stdout.destroy())
  const status = await new Promise((r) => child.on('close', r))
  assert.equal(status, 0)
  assert.doesNotMatch(err, /EPIPE|Error/)
})
