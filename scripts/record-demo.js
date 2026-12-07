// Records the demo transcripts by running the real example CLIs, and runs the checker on both.
// Writes demo/sessions.json. Every byte shown in the demo comes from these runs.
//   node scripts/record-demo.js
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { check } from '../src/check.js'

const at = (p) => fileURLToPath(new URL(p, import.meta.url))
const CLI = { before: at('../examples/todo-before/cli.js'), after: at('../examples/todo-after/cli.js') }
const PRELOAD = at('./fake-tty.mjs')
const SEED = [
  { id: 1, text: 'buy milk', done: false },
  { id: 2, text: 'write the release notes', done: true },
  { id: 3, text: 'book the dentist', done: false },
]

// A step is a command typed at the prompt. `tty`: 'out' (stdout/stderr are a terminal), 'all' (stdin too), or null (pipes).
const SCENARIOS = [
  {
    id: 'help', title: '--help',
    caption: 'Asking for help. -h must print help to stdout and exit 0.',
    steps: [{ show: 'todo -h', args: ['-h'], tty: 'out' }, { show: 'echo $?', exitOf: -1 }],
  },
  {
    id: 'typo', title: 'Wrong flag',
    caption: 'A typo in a command and in a flag. A good CLI stops, says what was wrong and suggests the fix.',
    steps: [
      { show: 'todo lsit', args: ['lsit'], tty: 'out' }, { show: 'echo $?', exitOf: -1 },
      { show: 'todo add "call Sam" --priorty high', args: ['add', 'call Sam', '--priorty', 'high'], tty: 'out' },
      { show: 'todo list', args: ['list'], tty: 'out' },
    ],
  },
  {
    id: 'pipe', title: 'Piped to a file',
    caption: 'Output saved to a file. cat -v shows the bytes that landed in it.',
    steps: [
      { show: 'todo list > todos.txt', args: ['list'], tty: null, stdoutTo: 'file' },
      { show: 'cat -v todos.txt', catFile: true },
    ],
  },
  {
    id: 'ci', title: 'CI, no TTY',
    caption: 'In CI there is no terminal: no one can answer a prompt, and \\r does not redraw a line.',
    steps: [
      { show: 'todo export out.txt', args: ['export', 'out.txt'], tty: null, env: { CI: 'true' }, log: true },
      { show: 'todo clear', args: ['clear'], tty: null, env: { CI: 'true' }, stdinOpen: true, timeout: 4000 },
    ],
  },
  {
    id: 'ctrlc', title: 'Ctrl-C',
    caption: 'Pressing Ctrl-C at a confirmation. The shell must learn the command was interrupted (exit 130).',
    steps: [
      { show: 'todo clear', args: ['clear'], tty: 'all', keys: [{ at: 900, data: '\x03', echo: '^C' }] },
      { show: 'echo $?', exitOf: -1 },
    ],
  },
]

function runStep(cli, step, home, work) {
  return new Promise((done) => {
    const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData'), LOCALAPPDATA: join(home, 'Local'), XDG_DATA_HOME: '', TERM: 'xterm-256color', ...(step.env || {}) }
    for (const k of ['NO_COLOR', 'FORCE_COLOR', 'CI', 'DEBUG', 'XDG_DATA_HOME', 'XDG_CONFIG_HOME']) if (!(step.env && k in step.env)) delete env[k]
    if (step.tty) env.FAKE_TTY = step.tty
    const args = step.tty ? ['--import', `file:///${PRELOAD.replace(/\\/g, '/')}`, cli, ...step.args] : [cli, ...step.args]
    const child = spawn(process.execPath, args, { cwd: work, env, windowsHide: true })
    const chunks = []
    const t0 = Date.now()
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8')
    child.stdout.on('data', (d) => chunks.push({ s: 'out', t: Date.now() - t0, d }))
    child.stderr.on('data', (d) => chunks.push({ s: 'err', t: Date.now() - t0, d }))
    child.stdin.on('error', () => {})
    for (const k of step.keys || []) setTimeout(() => { chunks.push({ s: 'key', t: Date.now() - t0, d: k.echo }); child.stdin.write(k.data) }, k.at)
    // On a real terminal, once readline is closed the paused TTY no longer keeps Node alive.
    // A pipe does, so close it shortly after the last key press to get the same behaviour.
    if (step.keys) setTimeout(() => child.stdin.end(), Math.max(...step.keys.map((k) => k.at)) + 300)
    if (!step.stdinOpen && !step.keys) child.stdin.end()
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }); if (process.platform !== 'win32') child.kill('SIGKILL') }, step.timeout || 5000)
    child.on('close', (code) => { clearTimeout(timer); done({ chunks, code: timedOut ? null : code, timedOut, ms: Date.now() - t0 }) })
  })
}

async function record(variant) {
  const out = []
  for (const sc of SCENARIOS) {
    const root = mkdtempSync(join(tmpdir(), 'cli-manners-demo-'))
    const home = join(root, 'home'), work = join(root, 'work')
    mkdirSync(home, { recursive: true }); mkdirSync(work, { recursive: true })
    writeFileSync(join(home, '.todos.json'), JSON.stringify(SEED, null, 2))
    const steps = []
    let last = null, fileText = ''
    for (const step of sc.steps) {
      if (step.exitOf) { steps.push({ cmd: step.show, chunks: [{ s: 'out', t: 0, d: `${last.timedOut ? 'killed' : last.code}\n` }] }); continue }
      if (step.catFile) { steps.push({ cmd: step.show, chunks: [{ s: 'out', t: 0, d: fileText }], literal: true }); continue }
      const r = await runStep(CLI[variant], step, home, work)
      last = r
      if (step.stdoutTo === 'file') {
        fileText = r.chunks.filter((c) => c.s === 'out').map((c) => c.d).join('')
        r.chunks = r.chunks.filter((c) => c.s !== 'out')
      }
      steps.push({ cmd: step.show, chunks: r.chunks, code: r.code, timedOut: r.timedOut, ms: r.ms, log: Boolean(step.log), tty: step.tty })
    }
    rmSync(root, { recursive: true, force: true })
    out.push({ id: sc.id, steps })
  }
  return out
}

const before = await record('before')
const after = await record('after')
const reports = {
  before: await check(['node', CLI.before]),
  after: await check(['node', CLI.after]),
}
for (const r of Object.values(reports)) r.command = ['todo']
const data = {
  recorded: new Date().toISOString().slice(0, 10),
  node: process.version,
  scenarios: SCENARIOS.map((s, i) => ({ id: s.id, title: s.title, caption: s.caption, before: before[i].steps, after: after[i].steps })),
  reports,
}
// Keep local folder names out of the published file.
const root = at('..').replace(/[\\/]$/, '')
const forms = ['file:///' + root.replace(/\\/g, '/'), root, root.replace(/\\/g, '/')]
let json = JSON.stringify(data, null, 1)
for (const f of forms) json = json.split(JSON.stringify(f).slice(1, -1)).join('.')
json = json.split(JSON.stringify(tmpdir()).slice(1, -1)).join('$TMP')
writeFileSync(at('../demo/sessions.json'), json + '\n')
console.log(`demo/sessions.json written: before ${reports.before.score.passed}/${reports.before.score.total}, after ${reports.after.score.passed}/${reports.after.score.total}`)
