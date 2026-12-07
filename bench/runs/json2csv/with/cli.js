#!/usr/bin/env node
'use strict'
// json2csv: convert a JSON array of objects to CSV. Single file, no dependencies.

const NAME = 'json2csv'
const VERSION = '1.0.0'

const HELP = `${NAME} - convert a JSON array of objects to CSV

Examples:
  $ ${NAME} data.json                  # CSV to stdout
  $ ${NAME} data.json -o data.csv      # CSV to a file
  $ curl -s https://example.com/api | ${NAME} > out.csv

Usage:
  ${NAME} [options] [input]

Arguments:
  input                 JSON file to read; omit or use - to read stdin

Options:
  -o, --output <file>   write CSV to <file> instead of stdout (- = stdout)
  -d, --delimiter <c>   field separator, one character (default ",")
      --no-header       do not print the header row
  -f, --force           overwrite an existing output file
  -y, --yes             same as --force
  -n, --dry-run         show what would be written, write nothing
      --no-input        never ask questions
      --color[=when]    always, never or auto (default auto)
      --no-color        turn colour off (NO_COLOR is also honoured)
      --verbose         show stack traces for unexpected errors (or DEBUG=1)
  -h, --help            show this help
      --version         show the version

Nested objects become dotted columns: {"a":{"b":1}} gives column a.b.
Arrays are written as JSON text in one cell. null and missing values are empty.
A single object is treated as an array with one row.

Exit codes: 0 ok, 1 failure (bad JSON, file error), 2 usage error.
`

const fs = require('node:fs')
const path = require('node:path')

// ---- errors ---------------------------------------------------------------

class CliError extends Error {
  constructor(message, { hint, code = 1, cause } = {}) {
    super(message, cause ? { cause } : undefined)
    this.hint = hint
    this.code = code
    this.expected = true
  }
}
const fail = (message, opts) => { throw new CliError(message, opts) }

const SYSTEM = {
  ENOENT: ['no such file or directory', 'check the path'],
  EACCES: ['permission denied', 'check the file permissions'],
  EPERM: ['operation not permitted', 'check the file permissions'],
  EISDIR: ['is a directory, expected a file', 'give a file path'],
  ENOTDIR: ['a part of the path is not a directory', 'check the path'],
  EEXIST: ['already exists', 'pass --force to overwrite'],
  ENOSPC: ['no space left on the device', 'free some disk space and run again'],
  EROFS: ['the file system is read-only', 'write somewhere else'],
}
function explain(err) {
  if (err instanceof CliError || !err || !SYSTEM[err.code]) return err
  const [what, hint] = SYSTEM[err.code]
  return new CliError(`${err.path ? err.path + ': ' : ''}${what}`, { hint, cause: err })
}

// ---- colour (stderr only; decided once per call) ---------------------------

function colorOn(argv) {
  const cut = argv.indexOf('--')
  const flags = cut === -1 ? argv : argv.slice(0, cut)
  let flag
  for (const a of flags) if (a === '--no-color' || a === '--color' || a.startsWith('--color=')) flag = a
  if (flag === '--no-color' || flag === '--color=never') return false
  if (flag === '--color' || flag === '--color=always') return true
  const env = process.env
  if (env.NO_COLOR) return false
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== '') return env.FORCE_COLOR !== '0' && env.FORCE_COLOR.toLowerCase() !== 'false'
  if (env.CLICOLOR_FORCE && env.CLICOLOR_FORCE !== '0') return true
  if (env.TERM === 'dumb') return false
  return Boolean(process.stderr.isTTY)
}

// ---- typo suggestions -----------------------------------------------------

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
  for (const c of list) { const x = distance(s, c); if (x < bestD) { best = c; bestD = x } }
  if (best !== null && bestD <= limit && bestD < s.length) return best
  const pre = s.length >= 3 ? list.filter((c) => c.startsWith(s)) : []
  return pre.length === 1 ? pre[0] : null
}

// ---- arguments ------------------------------------------------------------

const OPTIONS = {
  output: { type: 'string', short: 'o' },
  delimiter: { type: 'string', short: 'd' },
  'no-header': { type: 'boolean' },
  force: { type: 'boolean', short: 'f' },
  yes: { type: 'boolean', short: 'y' },
  'dry-run': { type: 'boolean', short: 'n' },
  'no-input': { type: 'boolean' },
  color: { type: 'boolean' },
  'no-color': { type: 'boolean' },
  verbose: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean' },
}

function parseArguments(argv) {
  const { parseArgs } = require('node:util')
  const usage = `run '${NAME} --help' to see the options`
  const cut = argv.indexOf('--')
  const head = cut === -1 ? argv : argv.slice(0, cut)
  const tail = cut === -1 ? [] : argv.slice(cut)
  const normal = []
  for (const a of head) {
    if (a.startsWith('--color=')) {
      const v = a.slice(8)
      if (v === 'always') normal.push('--color')
      else if (v === 'never') normal.push('--no-color')
      else if (v !== 'auto') fail(`--color must be always, never or auto, got '${v}'`, { code: 2, hint: usage })
    } else normal.push(a)
  }
  try {
    return parseArgs({ args: [...normal, ...tail], options: OPTIONS, allowPositionals: true, strict: true })
  } catch (err) {
    const bad = (/'(-{1,2}[^']+)'/.exec(err.message) || [])[1]
    if (err.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' && bad) {
      const near = suggest(bad.split('=')[0], Object.keys(OPTIONS).map((k) => `--${k}`))
      fail(`unknown option '${bad}'`, { code: 2, hint: near ? `did you mean '${near}'? ${usage}` : usage })
    }
    const msg = err.message.replace(/\. To specify.*$/s, '')
    fail(msg.charAt(0).toLowerCase() + msg.slice(1), { code: 2, hint: usage })
  }
}

// ---- conversion -----------------------------------------------------------

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

function flatten(obj, prefix, out) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (isPlain(v) && Object.keys(v).length > 0) flatten(v, key, out)
    else out[key] = v
  }
  return out
}

function cell(v, delim) {
  let s
  if (v === null || v === undefined) s = ''
  else if (typeof v === 'object') s = Array.isArray(v) || Object.keys(v).length ? JSON.stringify(v) : ''
  else s = String(v)
  return s.includes(delim) || /["\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

function toCsv(data, { delimiter, header }) {
  const rowsIn = Array.isArray(data) ? data : [data]
  const rows = rowsIn.map((item, i) => {
    if (!isPlain(item)) fail(`item ${i} is not an object`, { hint: 'the input must be an array of objects' })
    return flatten(item, '', {})
  })
  const columns = []
  const seen = new Set()
  for (const r of rows) for (const k of Object.keys(r)) if (!seen.has(k)) { seen.add(k); columns.push(k) }
  const lines = []
  if (header && columns.length) lines.push(columns.map((c) => cell(c, delimiter)).join(delimiter))
  for (const r of rows) lines.push(columns.map((c) => cell(r[c], delimiter)).join(delimiter))
  return { text: lines.length ? lines.join('\r\n') + '\r\n' : '', rows: rows.length, columns: columns.length }
}

// ---- input / output -------------------------------------------------------

function readStdin() {
  return new Promise((resolve, reject) => {
    const chunks = []
    process.stdin.on('data', (c) => chunks.push(c))
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    process.stdin.on('error', reject)
  })
}

let tempToCleanUp = null
function cleanup() {
  if (tempToCleanUp) { try { fs.unlinkSync(tempToCleanUp) } catch {} tempToCleanUp = null }
}

function writeFileAtomic(file, text) {
  const dir = path.dirname(path.resolve(file))
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.tmp`)
  tempToCleanUp = tmp
  fs.writeFileSync(tmp, text)
  fs.renameSync(tmp, file)
  tempToCleanUp = null
}

function interrupt(sig) {
  cleanup()
  if (process.platform === 'win32') process.exit(130)
  process.removeAllListeners(sig)
  process.kill(process.pid, sig)
}

// ---- main -----------------------------------------------------------------

async function main(argv) {
  const { values, positionals } = parseArguments(argv)
  if (values.help) { process.stdout.write(HELP); return 0 }
  if (values.version) { process.stdout.write(`${NAME} ${VERSION}\n`); return 0 }

  const usage = `run '${NAME} --help' to see the options`
  if (positionals.length > 1) fail(`unexpected extra argument '${positionals[1]}'`, { code: 2, hint: usage })
  const delimiter = values.delimiter === undefined ? ',' : values.delimiter
  if (delimiter.length !== 1 || /["\r\n]/.test(delimiter)) {
    fail(`--delimiter must be one character other than a quote or a line break, got '${delimiter}'`, { code: 2, hint: usage })
  }
  const input = positionals[0]
  const useStdin = input === undefined || input === '-'
  if (useStdin && process.stdin.isTTY) {
    process.stderr.write(`usage: ${NAME} [options] [input]\n       ${NAME} data.json -o data.csv\n       cat data.json | ${NAME}\nrun '${NAME} --help' for more\n`)
    return 2
  }
  const output = values.output === undefined || values.output === '-' ? null : values.output
  const force = values.force || values.yes

  if (output && !force && !values['dry-run'] && fs.existsSync(output)) {
    if (!process.stdin.isTTY || !process.stderr.isTTY || values['no-input']) {
      fail(`refusing to overwrite '${output}' without an interactive terminal`, { code: 2, hint: 'pass --force to overwrite' })
    }
    const answer = await new Promise((resolve) => {
      const rl = require('node:readline').createInterface({ input: process.stdin, output: process.stderr })
      rl.on('close', () => resolve(''))
      rl.on('SIGINT', () => { process.stderr.write('\n'); rl.close(); interrupt('SIGINT') })
      rl.question(`Overwrite '${output}'? [y/N] `, (a) => { rl.close(); resolve(a) })
    })
    if (!/^y(es)?$/i.test(answer.trim())) { process.stderr.write(`${NAME}: not overwritten\n`); return 1 }
  }

  let raw
  try {
    raw = useStdin ? await readStdin() : fs.readFileSync(input, 'utf8')
  } catch (err) {
    throw explain(err)
  }
  raw = raw.replace(/^﻿/, '')
  let data
  try {
    data = JSON.parse(raw)
  } catch (err) {
    fail(`${useStdin ? 'stdin' : input}: invalid JSON (${err.message})`, { hint: 'the input must be a JSON array of objects' })
  }

  const { text, rows, columns } = toCsv(data, { delimiter, header: !values['no-header'] })

  if (values['dry-run']) {
    process.stdout.write(`would write ${rows} rows, ${columns} columns to ${output || 'stdout'}\n`)
    return 0
  }
  if (output) {
    try { writeFileAtomic(output, text) } catch (err) { cleanup(); throw explain(err) }
    process.stderr.write(`${NAME}: wrote ${rows} rows, ${columns} columns to ${output}\n`)
    process.stdout.write(`${output}\n`)
  } else {
    process.stdout.write(text)
  }
  return 0
}

process.on('exit', cleanup)
for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => interrupt(sig))
process.stdout.on('error', (err) => {
  if (err.code === 'EPIPE') { process.exitCode = 0; process.exit() }
  throw err
})

const argv = process.argv.slice(2)
main(argv).then(
  (code) => { if (typeof code === 'number') process.exitCode = code },
  (raw) => {
    const err = explain(raw)
    const cut = argv.indexOf('--')
    const verbose = (cut === -1 ? argv : argv.slice(0, cut)).includes('--verbose') || (process.env.DEBUG && process.env.DEBUG !== '0')
    const c = colorOn(argv)
    const red = (s) => (c ? `\x1b[31m${s}\x1b[39m` : s)
    const dim = (s) => (c ? `\x1b[2m${s}\x1b[22m` : s)
    const expected = err instanceof CliError
    const lines = [`${NAME}: ${red('error:')} ${expected ? err.message : `unexpected error: ${err && err.message ? err.message : err}`}`]
    if (expected && err.hint) lines.push(`${dim('hint:')} ${err.hint}`)
    if (!expected && !verbose) lines.push(`${dim('hint:')} run again with --verbose (or DEBUG=1) to see the details`)
    if (!expected && verbose && err && err.stack) lines.push(dim(err.stack))
    process.stderr.write(lines.join('\n') + '\n')
    process.exitCode = expected ? err.code : 1
  },
)
