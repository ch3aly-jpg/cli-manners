// Scores every CLI in bench/runs with the checker and writes bench/results.json.
//   node bench/score.js
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { check } from '../src/check.js'

const here = (p) => fileURLToPath(new URL(p, import.meta.url))
const tasks = JSON.parse(readFileSync(here('./tasks.json'), 'utf8'))
const out = []
for (const task of tasks) {
  const row = { task: task.id }
  for (const arm of ['without', 'with']) {
    const cli = here(`./runs/${task.id}/${arm}/cli.js`)
    if (!existsSync(cli)) { row[arm] = null; continue }
    const res = await check(['node', cli], { allowStdin: task.check.includes('--allow-stdin') })
    row[arm] = { ...res.score, failedIds: res.results.filter((r) => r.status === 'fail').map((r) => r.id), warnedIds: res.results.filter((r) => r.status === 'warn').map((r) => r.id) }
    process.stderr.write(`${task.id} ${arm}: ${res.score.passed}/${res.score.total}\n`)
  }
  out.push(row)
}
writeFileSync(here('./results.json'), JSON.stringify(out, null, 2) + '\n')
const cell = (s) => (s ? `${s.passed}/${s.total}` : 'n/a')
process.stdout.write('| Task | Without the skill | With the skill |\n|---|---|---|\n')
for (const r of out) process.stdout.write(`| ${r.task} | ${cell(r.without)} | ${cell(r.with)} |\n`)
