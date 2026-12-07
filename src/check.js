// check.js - black-box probes for command-line manners.
// Runs a target command many times with pipes (never a TTY), in a throwaway working
// directory with HOME and the XDG/AppData folders pointed at a throwaway folder,
// and turns what it sees into pass / warn / fail results with evidence and a fix.

import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, existsSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/
const CURSOR = /\x1b\[\?25[lh]|\x1b\[\d*[ABCDK]|\x1b\[2K/
const STACK = /^\s+at .+\(.*:\d+:\d+\)|^\s+at .+:\d+:\d+$|^Traceback \(most recent call last\)|^goroutine \d+ \[|panicked at |^Exception in thread "/m
const ERRORWORDS = /\b(error|unknown|invalid|not found|no such|unrecognized|unrecognised|failed|cannot|can't)/i
const strip = (s) => String(s).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
const VERSION = /\d+\.\d+(\.\d+)?/
const DESTRUCTIVE = /^(rm|remove|delete|del|destroy|drop|clear|reset|purge|prune|wipe|nuke|uninstall|clean|deploy|rollback|overwrite|truncate|kill)$/i
const WORKERS = /^(export|build|backup|convert|process|generate|render|compile|index|sync|download|import)$/i
const LISTY =/^(list|ls|show|status|info|get|all)$/i

/** The 18 checks, in report order. Each has an id, a rule and a fix. */
export const CHECKS = [
  ['help-flag', '--help exits 0 and prints help', 'Handle --help before anything else: print help and exit 0.'],
  ['help-stdout', '--help writes to stdout, not stderr', 'Help that was asked for is output: write it to stdout so `cmd --help | less` works.'],
  ['help-short', '-h does the same as --help', 'Accept -h as an alias for --help. Do not use -h for anything else.'],
  ['help-examples', 'help shows at least one example', 'Start help with 1-3 real example invocations ("Examples:" or lines starting with "$ ").'],
  ['version-flag', '--version prints a version to stdout and exits 0', 'Add --version: print "name 1.2.3" on one line to stdout, exit 0.'],
  ['unknown-flag', 'an unknown flag is rejected with a non-zero exit', 'Parse strictly: reject unknown options instead of ignoring them (node:util parseArgs strict, commander default, argparse, clap).'],
  ['usage-exit-code', 'usage errors exit 2', 'Exit 2 for usage errors (bad flag, missing argument). Keep 1 for runtime failures.'],
  ['errors-stderr', 'error messages go to stderr; stdout stays empty', 'Write every error and warning to stderr. stdout is only for the result.'],
  ['suggest-typo', 'a mistyped command or flag gets a "did you mean"', 'On an unknown command or flag, suggest the nearest valid one (edit distance <= 2) and exit 2.'],
  ['no-stack-trace', 'expected errors print a message, not a stack trace', 'Catch expected errors and print one line with a hint. Show the stack only with --verbose or DEBUG=1.'],
  ['error-exit-code', 'output that reports an error comes with a non-zero exit', 'When the tool prints an error it must exit non-zero (1 for failure, 2 for usage).'],
  ['no-ansi-piped', 'no colour codes when stdout is not a terminal', 'Only colour when the stream is a TTY: check process.stdout.isTTY (or use a library that does).'],
  ['no-color-env', 'NO_COLOR=1 turns colour off', 'Honour NO_COLOR (any non-empty value) and --no-color. See no-color.org.'],
  ['no-tty-no-hang', 'does not wait for input when stdin is not a terminal', 'Prompt only when stdin is a TTY. Otherwise use the flag value or fail with a message that names the flag.'],
  ['no-cr-spam', 'no spinner frames or cursor codes in piped output', 'When stderr is not a TTY, replace spinners and redrawn bars with a few plain lines.'],
  ['json-output', '--json prints valid JSON on stdout', 'Add --json for scripts: one JSON document on stdout, no colour, no extra text.'],
  ['destructive-guard', 'destructive commands need --yes/--force and offer --dry-run', 'Give destructive commands --dry-run, and require --yes (or --force) when there is no TTY to confirm on.'],
  ['startup-time', 'prints help quickly (first output under 250 ms)', 'Print something within 100-250 ms: lazy-load heavy modules, avoid network calls before output.'],
].map(([id, rule, fix]) => ({ id, rule, fix }))

const byId = Object.fromEntries(CHECKS.map((c) => [c.id, c]))

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), 'cli-manners-'))
  const home = join(root, 'home'), work = join(root, 'work')
  for (const d of [home, work, join(home, '.config'), join(home, 'AppData', 'Roaming'), join(home, 'AppData', 'Local')]) mkdirSync(d, { recursive: true })
  return { root, home, work }
}

function baseEnv(home) {
  const env = { ...process.env }
  for (const k of ['NO_COLOR', 'FORCE_COLOR', 'CLICOLOR_FORCE', 'CI', 'DEBUG', 'NODE_DISABLE_COLORS']) delete env[k]
  return {
    ...env,
    TERM: 'xterm-256color', COLUMNS: '100',
    HOME: home, USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local', 'share'),
    XDG_STATE_HOME: join(home, '.local', 'state'), XDG_CACHE_HOME: join(home, '.cache'),
    APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local'),
  }
}

/** Make relative file arguments absolute so the command still works from the sandbox folder. */
export function resolveCommand(cmd, cwd = process.cwd()) {
  return cmd.map((a, i) => (i > 0 || a.includes('/') || a.includes('\\')) && !a.startsWith('-') && existsSync(resolve(cwd, a)) ? resolve(cwd, a) : a)
}

const quote = (a) => (/^[\w./:=@\\-]+$/.test(a) ? a : `"${a.replace(/"/g, '\\"')}"`)

/** Run one invocation. stdin: 'eof' (closed at once) or 'open' (a pipe that never sends anything). */
export function invoke(cmd, args, { cwd, env, timeout = 3000, stdin = 'eof' } = {}) {
  return new Promise((done) => {
    let [file, ...pre] = cmd
    const win = process.platform === 'win32'
    let shell = false
    if (file === 'node') file = process.execPath
    else if (win && !/\.exe$/i.test(file)) shell = true
    const argv = [...pre, ...args]
    const started = process.hrtime.bigint()
    let child
    try {
      child = shell
        ? spawn([file, ...argv].map(quote).join(' '), { cwd, env, shell: true, windowsHide: true })
        : spawn(file, argv, { cwd, env, windowsHide: true })
    } catch (err) {
      return done({ args, code: null, stdout: '', stderr: String(err.message), timedOut: false, ms: 0, firstMs: null, spawnError: true })
    }
    let stdout = '', stderr = '', firstMs = null, timedOut = false
    const first = () => { if (firstMs === null) firstMs = Number(process.hrtime.bigint() - started) / 1e6 }
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8')
    child.stdout.on('data', (d) => { first(); stdout += d })
    child.stderr.on('data', (d) => { first(); stderr += d })
    child.stdin.on('error', () => {})
    if (stdin === 'eof') child.stdin.end()
    const timer = setTimeout(() => {
      timedOut = true
      if (win) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
      else child.kill('SIGKILL')
    }, timeout)
    child.on('error', (err) => { stderr += String(err.message) })
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      done({ args, code: timedOut ? null : code, signal, stdout, stderr, timedOut, ms: Number(process.hrtime.bigint() - started) / 1e6, firstMs })
    })
  })
}

/** Subcommand names listed in help under a "Commands:" style heading. */
export function findCommands(help) {
  const out = []
  let inSection = false
  for (const line of help.split(/\r?\n/)) {
    if (/^\s*(available\s+)?(sub)?commands?\s*:?\s*$/i.test(line)) { inSection = true; continue }
    if (inSection) {
      if (!line.trim()) { if (out.length) inSection = false; continue }
      if (/^\S/.test(line) && !/^\s/.test(line) && /:\s*$/.test(line)) { inSection = false; continue }
      const m = /^\s+([a-z][a-z0-9-]*)(?:[,|]\s*[a-z][\w-]*)*\b/.exec(line)
      if (m && m[1] !== 'help') out.push(m[1])
    }
  }
  return [...new Set(out)]
}

/** Long flags mentioned anywhere in help. */
export const findFlags = (help) => [...new Set((help.match(/(?<![\w-])--[a-z][a-z0-9-]+/g) || []))].filter((f) => !['--help', '--version'].includes(f))

/** A typo one swap away from `word` (Damerau distance 1). */
export function typo(word) {
  const lead = word.startsWith('--') ? '--' : ''
  const w = word.slice(lead.length)
  const i = Math.max(1, Math.floor(w.length / 2) - 1)
  let t = w.slice(0, i) + w[i + 1] + w[i] + w.slice(i + 2)
  if (t === w) t = w.slice(0, -1) + (w.endsWith('x') ? 'y' : 'x')
  return lead + t
}

const clip = (s, n = 160) => { s = String(s).replace(/\x1b/g, '\\e').replace(/\r/g, '\\r').trim(); return s.length > n ? s.slice(0, n) + '...' : s }
const firstLine = (s) => clip((String(s).trim().split(/\r?\n/)[0] || '').trim(), 120)
const describe = (r) => (r.timedOut ? 'did not finish (killed after timeout)' : `exit ${r.code}${r.signal ? ` (${r.signal})` : ''}, stdout ${Buffer.byteLength(r.stdout)} B, stderr ${Buffer.byteLength(r.stderr)} B`)

/**
 * Run every probe against `cmd` (an array: program and leading arguments).
 * Options: timeout (ms per probe, default 3000), allowStdin (the tool reads stdin by design).
 * Returns { command, results: [{ id, rule, status: 'pass'|'warn'|'fail'|'skip', evidence, fix }], score }.
 */
export async function check(cmd, { timeout = 3000, allowStdin = false, cwd = process.cwd() } = {}) {
  const box = sandbox()
  const env = baseEnv(box.home)
  const resolved = resolveCommand(cmd, cwd)
  const run = (args, opts = {}) => invoke(resolved, args, { cwd: box.work, env: { ...env, ...(opts.env || {}) }, timeout, stdin: opts.stdin || 'eof' })
  const results = {}
  const set = (id, status, evidence) => { results[id] = { ...byId[id], status, evidence } }
  const all = []
  const keep = async (args, opts) => { const r = await run(args, opts); all.push(r); return r }

  try {
    // --- help ---
    const help = await keep(['--help'])
    const helpText = help.stdout || help.stderr
    if (help.spawnError || (help.code !== 0 && !helpText)) {
      set('help-flag', 'fail', `--help: ${describe(help)}${help.stderr ? `: ${firstLine(help.stderr)}` : ''}`)
    } else if (help.timedOut) set('help-flag', 'fail', '--help did not finish within the timeout')
    else if (help.code !== 0) set('help-flag', 'fail', `--help: ${describe(help)}`)
    else if (!helpText.trim()) set('help-flag', 'fail', '--help printed nothing')
    else set('help-flag', 'pass', `--help: ${describe(help)}`)

    if (!helpText.trim()) set('help-stdout', 'fail', 'no help text at all')
    else if (help.stdout.trim()) set('help-stdout', 'pass', `help on stdout (${Buffer.byteLength(help.stdout)} B)`)
    else set('help-stdout', 'fail', `help went to stderr (${Buffer.byteLength(help.stderr)} B), stdout was empty`)

    const short = await keep(['-h'])
    const shortText = short.stdout || short.stderr
    const shortHead = strip(shortText).trim().split(/\r?\n/).slice(0, 2).join(' ')
    if (short.code === 0 && shortText.trim() && (shortText.trim() === helpText.trim() || (short.stdout.trim() && !ERRORWORDS.test(shortHead)))) set('help-short', 'pass', `-h: ${describe(short)}`)
    else set('help-short', 'fail', `-h: ${describe(short)}${shortText ? `: ${firstLine(shortText)}` : ''}`)

    if (/^\s*examples?\s*:?\s*$/im.test(helpText) || /^\s*\$ \S/m.test(helpText)) set('help-examples', 'pass', 'help has an examples section')
    else set('help-examples', helpText.trim() ? 'warn' : 'fail', 'no "Examples:" section and no "$ command" lines in help')

    // --- version ---
    const ver = await keep(['--version'])
    if (ver.code === 0 && VERSION.test(ver.stdout) && ver.stdout.trim().split(/\r?\n/).length <= 3) set('version-flag', 'pass', `--version: ${firstLine(ver.stdout)}`)
    else if (ver.code === 0 && VERSION.test(ver.stderr)) set('version-flag', 'fail', `version went to stderr: ${firstLine(ver.stderr)}`)
    else set('version-flag', 'fail', `--version: ${describe(ver)}${(ver.stdout || ver.stderr) ? `: ${firstLine(ver.stdout || ver.stderr)}` : ''}`)

    // --- unknown flag ---
    const bogus = '--definitely-not-a-real-flag'
    const unk = await keep([bogus])
    if (unk.timedOut) set('unknown-flag', 'fail', `${bogus}: did not finish (waited for input?)`)
    else if (unk.code === 0) set('unknown-flag', 'fail', `${bogus} was accepted: exit 0${unk.stdout.trim() ? `, printed: ${firstLine(unk.stdout)}` : ''}`)
    else set('unknown-flag', 'pass', `${bogus}: exit ${unk.code}: ${firstLine(unk.stderr || unk.stdout)}`)

    if (unk.code === 2 || unk.code === 64) set('usage-exit-code', 'pass', `${bogus}: exit ${unk.code}`)
    else if (unk.code === 0 || unk.timedOut) set('usage-exit-code', 'fail', `${bogus}: ${unk.timedOut ? 'no exit' : 'exit 0'}`)
    else set('usage-exit-code', 'warn', `${bogus}: exit ${unk.code} (2 is the convention for usage errors)`)

    if (unk.code !== 0 && !unk.timedOut) {
      if (unk.stderr.trim() && !unk.stdout.trim()) set('errors-stderr', 'pass', `error on stderr: ${firstLine(unk.stderr)}`)
      else if (unk.stderr.trim()) set('errors-stderr', 'warn', `error on stderr, but stdout also got ${Buffer.byteLength(unk.stdout)} B`)
      else set('errors-stderr', 'fail', `error went to stdout: ${firstLine(unk.stdout) || '(nothing printed)'}`)
    } else set('errors-stderr', 'fail', `${bogus}: ${unk.timedOut ? 'did not finish' : 'no error reported'}${unk.stdout.trim() ? `; stdout: ${firstLine(unk.stdout)}` : ''}`)

    // --- typo of a real subcommand or flag ---
    const commands = findCommands(helpText)
    const flags = findFlags(helpText).filter((f) => f.length >= 6)
    const target = commands.find((c) => c.length >= 4) || flags[0]
    if (!target) set('suggest-typo', 'skip', 'no subcommands or long flags found in help')
    else {
      const wrong = typo(target)
      const r = await keep([wrong])
      const text = r.stderr + r.stdout
      const plain = target.replace(/^--/, '')
      if (r.timedOut) set('suggest-typo', 'fail', `${wrong}: did not finish`)
      else if (r.code === 0) set('suggest-typo', 'fail', `${wrong} (typo of ${target}): exit 0${r.stdout.trim() ? `, printed: ${firstLine(r.stdout)}` : ''}`)
      else if (new RegExp(`(^|[^\\w-])(--)?${plain}([^\\w-]|$)`).test(text)) set('suggest-typo', 'pass', `${wrong}: exit ${r.code}, suggested "${target}"`)
      else set('suggest-typo', 'warn', `${wrong}: exit ${r.code} but no suggestion of "${target}": ${firstLine(r.stderr || r.stdout)}`)
    }

    // --- failing invocation with an unknown command word ---
    const unkCmd = await keep(['definitely-not-a-command'])

    // --- no-args and stdin left open ---
    let noArgs
    if (allowStdin) { noArgs = await keep([]); set('no-tty-no-hang', 'skip', 'skipped: --allow-stdin (the tool reads stdin by design)') }
    else {
      noArgs = await keep([], { stdin: 'open' })
      if (noArgs.timedOut) set('no-tty-no-hang', 'fail', `with no arguments and a non-TTY stdin it was still running after ${timeout} ms (waiting for input?)`)
      else set('no-tty-no-hang', 'pass', `no arguments, stdin not a TTY: ${describe(noArgs)}`)
    }

    // --- destructive commands ---
    const destructive = commands.filter((c) => DESTRUCTIVE.test(c))
    if (!destructive.length) set('destructive-guard', 'skip', 'no destructive-looking commands found in help')
    else {
      const problems = [], seen = []
      for (const d of destructive.slice(0, 3)) {
        const sub = await keep([d, '--help'])
        const subText = sub.stdout + sub.stderr
        const doc = subText + helpText
        const hasYes = /--(yes|force|confirm)\b|(^|\s)-[yf]\b/.test(doc)
        const hasDry = /--dry-run\b|(^|\s)-n\b/.test(doc)
        const r = await keep([d], { stdin: 'open' })
        seen.push(`${d}: ${r.timedOut ? 'hung' : `exit ${r.code}`}`)
        if (r.timedOut) problems.push(`'${d}' waited for input with no TTY`)
        if (!hasYes) problems.push(`'${d}' has no --yes/--force in help`)
        if (!hasDry) problems.push(`'${d}' has no --dry-run in help`)
        if (r.code === 0 && !r.timedOut && /deleted|removed|cleared|destroyed|deployed|wiped|reset/i.test(r.stdout + r.stderr) && !/dry.run|would/i.test(r.stdout + r.stderr)) problems.push(`'${d}' acted with no TTY and no --yes`)
      }
      const hard = problems.some((p) => /waited|acted/.test(p))
      set('destructive-guard', problems.length ? (hard || problems.length >= 2 * destructive.slice(0, 3).length ? 'fail' : 'warn') : 'pass', problems.length ? problems.join('; ') : `${seen.join(', ')}; help documents --yes/--force and --dry-run`)
    }

    // --- a slow-looking command, to catch spinners and progress bars in a pipe ---
    const worker = commands.find((c) => WORKERS.test(c))
    if (worker) await keep([worker], { stdin: 'eof' })

    // --- JSON ---
    const listSub = commands.find((c) => LISTY.test(c))
    if (!/--json\b/.test(helpText)) set('json-output', 'warn', 'help does not mention --json')
    else {
      const tries = [...(listSub ? [[listSub, '--json']] : []), ['--json'], ['--version', '--json']]
      let verdict = null
      for (const args of tries) {
        const r = await keep(args)
        if (r.code !== 0 || r.timedOut) continue
        const body = r.stdout.trim()
        let ok = false
        try { JSON.parse(body); ok = true } catch { try { body.split(/\r?\n/).forEach((l) => JSON.parse(l)); ok = body.length > 0 } catch {} }
        // GNU: --version may ignore other options, so plain text there is not a failure.
        if (!ok && args[0] === '--version') continue
        verdict = ok && !ANSI.test(r.stdout) ? ['pass', `${args.join(' ')}: valid JSON (${Buffer.byteLength(body)} B)`] : ['fail', `${args.join(' ')}: stdout is not valid JSON: ${firstLine(body) || '(empty)'}`]
        break
      }
      set('json-output', ...(verdict || ['warn', `help mentions --json but none of ${tries.map((t) => `'${t.join(' ')}'`).join(', ')} succeeded`]))
    }

    // --- colour ---
    const colourRun = await keep(['definitely-not-a-command'], { env: { NO_COLOR: '1' } })
    const helpNoColor = await keep(['--help'], { env: { NO_COLOR: '1' } })
    const noColorRuns = [colourRun, helpNoColor]
    const piped = all.filter((r) => !noColorRuns.includes(r))
    const ansiHit = piped.find((r) => ANSI.test(r.stdout.replace(CURSOR, '')) || ANSI.test(r.stderr.replace(CURSOR, '')))
    if (ansiHit) set('no-ansi-piped', 'fail', `'${ansiHit.args.join(' ') || '(no args)'}' wrote colour codes into a pipe: ${clip((ANSI.exec(ansiHit.stdout) ? ansiHit.stdout : ansiHit.stderr).split(/\r?\n/).find((l) => ANSI.test(l)), 80)}`)
    else set('no-ansi-piped', 'pass', `no escape codes in ${piped.length} piped runs`)
    const ncHit = noColorRuns.find((r) => ANSI.test(r.stdout) || ANSI.test(r.stderr))
    set('no-color-env', ncHit ? 'fail' : 'pass', ncHit ? `NO_COLOR=1 '${ncHit.args.join(' ')}' still printed colour codes` : 'no colour codes with NO_COLOR=1')

    // --- carriage returns and cursor codes ---
    const crHit = all.find((r) => /\r(?!\n)/.test(r.stdout + r.stderr) || CURSOR.test(r.stdout + r.stderr))
    set('no-cr-spam', crHit ? 'fail' : 'pass', crHit ? `'${crHit.args.join(' ') || '(no args)'}' wrote carriage returns or cursor codes into a pipe` : `no carriage returns or cursor codes in ${all.length} runs`)

    // --- stack traces ---
    const failing = all.filter((r) => r.code !== 0 && !r.timedOut && !r.args.includes('--verbose'))
    const traced = failing.find((r) => STACK.test(r.stderr) || STACK.test(r.stdout))
    if (traced) set('no-stack-trace', 'fail', `'${traced.args.join(' ')}' printed a stack trace: ${clip((traced.stderr + traced.stdout).split(/\r?\n/).find((l) => STACK.test(l)), 90)}`)
    else set('no-stack-trace', 'pass', `no stack traces in ${failing.length} failing runs`)

    // --- error text with exit 0 ---
    const helpish = (r) => r.args.includes('--help') || r.args.includes('-h') || r.args.includes('--version')
    const liar = all.find((r) => !helpish(r) && r.code === 0 && ERRORWORDS.test(strip(r.stderr + '\n' + r.stdout.split(/\r?\n/).slice(0, 3).join('\n'))))
    if (liar) set('error-exit-code', 'fail', `'${liar.args.join(' ') || '(no args)'}' printed "${firstLine(liar.stderr || liar.stdout)}" and exited 0`)
    else set('error-exit-code', 'pass', `${unkCmd.args[0]}: ${describe(unkCmd)}`)

    // --- startup ---
    const times = [help.firstMs]
    for (let i = 0; i < 2; i++) times.push((await run(['--help'])).firstMs)
    const valid = times.filter((t) => t !== null).sort((a, b) => a - b)
    if (!valid.length) set('startup-time', 'fail', 'no output from --help')
    else {
      const med = valid[Math.floor(valid.length / 2)]
      set('startup-time', med <= 250 ? 'pass' : med <= 1000 ? 'warn' : 'fail', `first output after ${Math.round(med)} ms (median of ${valid.length})`)
    }
  } finally {
    try { rmSync(box.root, { recursive: true, force: true }) } catch {}
  }

  const ordered = CHECKS.map((c) => results[c.id] || { ...c, status: 'skip', evidence: 'not run' })
  const applicable = ordered.filter((r) => r.status !== 'skip')
  const score = { passed: applicable.filter((r) => r.status === 'pass').length, total: applicable.length, warned: applicable.filter((r) => r.status === 'warn').length, failed: applicable.filter((r) => r.status === 'fail').length, skipped: ordered.length - applicable.length }
  return { command: cmd, results: ordered, score }
}
