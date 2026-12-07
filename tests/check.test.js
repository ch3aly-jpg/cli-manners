import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { check, CHECKS, findCommands, findFlags, typo } from '../src/check.js'

const path = (p) => fileURLToPath(new URL(p, import.meta.url))
const GOOD = ['node', path('./fixtures/good.js')]
const BAD = ['node', path('./fixtures/bad.js')]
const BIN = path('../bin/cli-manners.js')

test('help parsing finds subcommands and long flags', () => {
  const help = 'Usage: x <cmd>\n\nCommands:\n  add <text>   add\n  list, ls     list\n  help         help\n\nOptions:\n  --json  json\n  --dry-run  preview\n'
  assert.deepEqual(findCommands(help), ['add', 'list'])
  assert.deepEqual(findFlags(help), ['--json', '--dry-run'])
})

test('typo() makes a word one swap away', () => {
  assert.equal(typo('list'), 'lsit')
  assert.equal(typo('--verbose'), '--vebrose')
  assert.notEqual(typo('aa'), 'aa')
})

let good, bad
test('the good fixture passes every check', async () => {
  good = await check(GOOD)
  for (const r of good.results) assert.equal(r.status, 'pass', `${r.id}: ${r.evidence}`)
  assert.deepEqual(good.score, { passed: 18, total: 18, warned: 0, failed: 0, skipped: 0 })
})

test('the bad fixture is caught by every check', async () => {
  bad = await check(BAD)
  for (const r of bad.results) assert.notEqual(r.status, 'pass', `${r.id} should not pass: ${r.evidence}`)
  assert.equal(bad.score.passed, 0)
})

test('each probe reports what it saw', () => {
  const by = Object.fromEntries(bad.results.map((r) => [r.id, r]))
  assert.match(by['help-stdout'].evidence, /stderr/)
  assert.match(by['version-flag'].evidence, /stderr/)
  assert.match(by['unknown-flag'].evidence, /accepted: exit 0/)
  assert.match(by['suggest-typo'].evidence, /lsit \(typo of list\)/)
  assert.match(by['no-stack-trace'].evidence, /stack trace/)
  assert.match(by['no-ansi-piped'].evidence, /colour codes/)
  assert.match(by['no-tty-no-hang'].evidence, /still running/)
  assert.match(by['no-cr-spam'].evidence, /export/)
  assert.match(by['json-output'].evidence, /not valid JSON/)
  assert.match(by['destructive-guard'].evidence, /'clear' waited for input/)
  assert.match(by['startup-time'].evidence, /\d+ ms/)
  for (const r of bad.results) assert.ok(r.fix.length > 20, `${r.id} has a fix`)
})

test('the checker passes its own checks', async () => {
  const self = await check(['node', BIN])
  const failed = self.results.filter((r) => r.status === 'fail' || r.status === 'warn')
  assert.deepEqual(failed, [])
})

test('the CLI exits 1 when a check fails, 0 when none fail, 2 on usage errors, and --json is valid', () => {
  const bin = (args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } })
  const ok = bin(['check', '--json', '--', ...GOOD])
  assert.equal(ok.status, 0)
  assert.equal(JSON.parse(ok.stdout).score.passed, 18)
  assert.equal(bin(['check', '--timeout', '1500', '--', ...BAD]).status, 1)
  const usage = bin(['chekc'])
  assert.equal(usage.status, 2)
  assert.match(usage.stderr, /did you mean 'check'/)
  assert.equal(bin(['check']).status, 2)
  assert.equal(JSON.parse(bin(['list', '--json']).stdout).length, CHECKS.length)
})
