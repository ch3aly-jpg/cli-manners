#!/usr/bin/env node
// A small CLI that breaks every rule the checker knows. Used by the tests to prove each probe fires.
import readline from 'node:readline'

const red = (s) => `\x1b[31m${s}\x1b[0m`
const args = process.argv.slice(2)
const cmd = args.find((a) => !a.startsWith('-'))

const HELP = `${red('notes')}
Commands:
  list           show notes (--json for JSON)
  remove <id>    delete a note
  clear          delete all notes
  export         export notes
`

function ask(q, then) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  rl.question(q, (a) => { rl.close(); then(a) })
}

if (args.includes('--help')) {
  const until = Date.now() + 1100
  while (Date.now() < until) {} // slow start-up
  process.stderr.write(HELP)
  process.exit(1)
} else if (args.includes('--version')) {
  process.stderr.write('1.0.0\n')
} else if (args.length && !cmd) {
  console.log(red('unknown option ' + args[0]))
} else if (cmd === 'list') {
  console.log(args.includes('--json') ? red('notes: none') : red('No notes'))
} else if (cmd === 'remove') {
  if (!args[1]) throw new Error('missing id')
} else if (cmd === 'clear') {
  ask('Delete everything? (y/n) ', () => console.log('cleared'))
} else if (cmd === 'export') {
  let i = 0
  const t = setInterval(() => process.stdout.write(`\r${'|/-\\'[i++ % 4]} exporting`), 20)
  setTimeout(() => { clearInterval(t); process.stdout.write('\rdone\n') }, 200)
} else if (!cmd) {
  ask('What do you want to do? ', (a) => console.log(a))
} else {
  console.log(red(`Error: unknown command ${cmd}`))
}
