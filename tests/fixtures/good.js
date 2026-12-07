#!/usr/bin/env node
// A small CLI that follows every rule. Used by the tests to prove the checker passes good tools.
import { writeFileSync, readFileSync, existsSync } from 'node:fs'
import { run, parse, fail, confirm, progress, color } from '../../src/manners.js'

const HELP = `Keep a list of notes.

Examples:
  $ notes add "buy milk"
  $ notes list --json | jq length
  $ notes remove 3 --yes

Commands:
  add <text>     add a note
  list           show notes
  remove <id>    delete a note (asks first; --yes to skip, --dry-run to preview)
  export <file>  write notes to a file

Options:
  --json        machine-readable output
  --yes         do not ask for confirmation
  --dry-run     show what would change, change nothing
  -h, --help    show help
  --version     show version
`
const DB = 'notes.json'
const load = () => (existsSync(DB) ? JSON.parse(readFileSync(DB, 'utf8')) : [])

run(async () => {
  const { values, command, positionals } = parse({
    name: 'notes', commands: ['add', 'list', 'remove', 'export'],
    options: { json: { type: 'boolean' }, yes: { type: 'boolean' }, 'dry-run': { type: 'boolean' } },
  })
  if (values.help) return void process.stdout.write(HELP)
  if (values.version) return void process.stdout.write(values.json ? '{"version":"1.0.0"}\n' : 'notes 1.0.0\n')
  const notes = load()
  switch (command ?? 'list') {
    case 'list':
      if (values.json) process.stdout.write(JSON.stringify(notes) + '\n')
      else for (const [i, n] of notes.entries()) process.stdout.write(`${color.dim(String(i + 1))} ${n}\n`)
      return
    case 'add':
      if (!positionals.length) fail('missing note text', { code: 2, hint: 'notes add "buy milk"' })
      writeFileSync(DB, JSON.stringify([...notes, positionals.join(' ')]))
      return
    case 'remove': {
      const id = Number(positionals[0])
      if (!Number.isInteger(id)) fail('missing note id', { code: 2, hint: 'notes remove 3 (see ids with: notes list)' })
      if (!notes[id - 1]) fail(`no note with id ${id}`, { hint: 'see ids with: notes list' })
      if (values['dry-run']) return void process.stdout.write(`would remove: ${notes[id - 1]}\n`)
      if (!(await confirm(`Remove "${notes[id - 1]}"?`, { yes: values.yes }))) return 1
      notes.splice(id - 1, 1)
      writeFileSync(DB, JSON.stringify(notes))
      return
    }
    case 'export': {
      const bar = progress(notes.length || 1, { label: 'exporting', everyMs: 0 })
      bar.finish()
      writeFileSync(positionals[0] || 'notes.txt', notes.join('\n'))
      return
    }
  }
}, { name: 'notes' })
