#!/usr/bin/env node
// cli-manners: check that a command-line tool behaves well in terminals, pipes and CI.
import { run, parse, fail, colors, detect, spinner } from '../src/manners.js'

const NAME = 'cli-manners'
const VERSION = '1.0.0' // kept equal to package.json by a test

const HELP = `Check that a command-line tool behaves well in a terminal, a pipe and CI.

Examples:
  $ cli-manners check -- node ./cli.js
  $ cli-manners check --json -- python tool.py > report.json
  $ npx github:ch3aly-jpg/cli-manners check -- mytool
  $ node skills/cli-manners/assets/cli-manners.js check -- ./tool.sh

Usage:
  cli-manners check [options] -- <command> [args...]
  cli-manners list

Commands:
  check     run 18 black-box probes against <command> and print a scored report
  list      print the checks with the rule each one enforces

Options:
  --json             print the report as JSON on stdout
  --timeout <ms>     time limit for each probe (default 3000)
  --allow-stdin      the tool reads stdin by design: skip the no-tty-no-hang check
  --no-color         never colour the report (NO_COLOR=1 does the same)
  --verbose          show stack traces for unexpected errors
  -h, --help         show this help
  --version          print the version (add --json for JSON)

Each probe runs <command> with pipes for stdin, stdout and stderr, inside a
temporary folder, with HOME and the XDG/AppData folders pointed at a temporary
folder. Still, do not point it at a tool that deletes things outside its own data.

Exit status: 0 when no check fails, 1 when any check fails, 2 for usage errors.
`

const MARK = { pass: 'PASS', warn: 'WARN', fail: 'FAIL', skip: 'SKIP' }

function report(res, c) {
  const paint = { pass: c.green, warn: c.yellow, fail: c.red, skip: c.dim }
  const lines = [`${c.bold('cli-manners')} ${res.command.join(' ')}`, '']
  const w = Math.max(...res.results.map((r) => r.id.length))
  for (const r of res.results) {
    lines.push(`  ${paint[r.status](MARK[r.status])}  ${r.id.padEnd(w)}  ${r.rule}`)
    if (r.status !== 'pass') {
      lines.push(`        ${c.dim('saw:')} ${r.evidence}`)
      if (r.status !== 'skip') lines.push(`        ${c.dim('fix:')} ${r.fix}`)
    }
  }
  const s = res.score
  lines.push('', `${c.bold(`Score ${s.passed}/${s.total}`)}  ${s.failed} failed, ${s.warned} warnings, ${s.skipped} skipped`)
  return lines.join('\n') + '\n'
}

run(async (argv) => {
  const dash = argv.indexOf('--')
  const own = dash === -1 ? argv : argv.slice(0, dash)
  const target = dash === -1 ? [] : argv.slice(dash + 1)
  const { values, positionals, command } = parse({
    name: NAME,
    args: own,
    commands: { check: ['json', 'timeout', 'allow-stdin'], list: ['json'] },
    global: ['json'],
    options: {
      json: { type: 'boolean' }, timeout: { type: 'string' }, 'allow-stdin': { type: 'boolean' },
    },
  })
  if (values.help) { process.stdout.write(HELP); return 0 }
  if (values.version) { process.stdout.write(values.json ? JSON.stringify({ name: NAME, version: VERSION }) + '\n' : `${NAME} ${VERSION}\n`); return 0 }

  const { CHECKS, check } = await import('../src/check.js')
  if (command === 'list') {
    if (values.json) process.stdout.write(JSON.stringify(CHECKS, null, 2) + '\n')
    else for (const c of CHECKS) process.stdout.write(`${c.id.padEnd(18)} ${c.rule}\n`)
    return 0
  }
  if (!command) {
    process.stderr.write(`Usage: ${NAME} check [options] -- <command> [args...]\nRun '${NAME} --help' for examples.\n`)
    return 2
  }
  if (positionals.length && !target.length) fail(`put the command to check after '--'`, { code: 2, hint: `${NAME} check -- ${positionals.join(' ')}` })
  if (!target.length) fail('no command to check', { code: 2, hint: `${NAME} check -- node ./cli.js` })
  const timeout = values.timeout === undefined ? 3000 : Number(values.timeout)
  if (!Number.isFinite(timeout) || timeout < 100) fail(`--timeout must be a number of milliseconds >= 100, got '${values.timeout}'`, { code: 2 })

  const spin = values.json ? null : spinner(`checking ${target.join(' ')}`)
  const res = await check(target, { timeout, allowStdin: values['allow-stdin'] })
  spin?.stop()
  if (values.json) process.stdout.write(JSON.stringify(res, null, 2) + '\n')
  else process.stdout.write(report(res, colors(detect({ stream: process.stdout }).color)))
  return res.score.failed ? 1 : 0
}, { name: NAME })
