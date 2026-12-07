#!/usr/bin/env node
// todo - a tiny todo list for the terminal.
// Written the way coding agents usually write small CLIs: it works when you type it
// correctly in a terminal, and misbehaves almost everywhere else.

import fs from 'fs'
import path from 'path'
import os from 'os'
import readline from 'readline'

const DB = path.join(os.homedir(), '.todos.json')

const red = (s) => `\x1b[31m${s}\x1b[0m`
const green = (s) => `\x1b[32m${s}\x1b[0m`
const dim = (s) => `\x1b[2m${s}\x1b[0m`
const bold = (s) => `\x1b[1m${s}\x1b[0m`

function load() {
  if (!fs.existsSync(DB)) return []
  return JSON.parse(fs.readFileSync(DB, 'utf8'))
}

function save(todos) {
  fs.writeFileSync(DB, JSON.stringify(todos, null, 2))
}

function printHelp() {
  console.log(bold('todo') + ' - a tiny todo list')
  console.log('')
  console.log('Usage: todo <command> [args]')
  console.log('')
  console.log('Commands:')
  console.log('  add <text>       add a todo')
  console.log('  list             list todos')
  console.log('  done <id>        mark a todo as done')
  console.log('  remove <id>      remove a todo')
  console.log('  clear            remove all todos')
  console.log('  export <file>    export todos to a file')
}

function list() {
  const todos = load()
  if (todos.length === 0) {
    console.log(dim('No todos yet! Add one with: todo add "something"'))
    return
  }
  console.log(bold('Your todos:'))
  for (const t of todos) {
    console.log(`  ${t.done ? green('✔') : '○'} ${dim('#' + t.id)} ${t.done ? dim(t.text) : t.text}`)
  }
}

function add(text) {
  if (!text) {
    console.log(red('Error: please provide some text'))
    return
  }
  const todos = load()
  const id = todos.length ? Math.max(...todos.map((t) => t.id)) + 1 : 1
  todos.push({ id, text, done: false })
  save(todos)
  console.log(green('✔ Added: ') + text)
}

function done(id) {
  const todos = load()
  const todo = todos.find((t) => t.id === parseInt(id))
  if (!todo) throw new Error('Todo not found: ' + id)
  todo.done = true
  save(todos)
  console.log(green('✔ Done: ') + todo.text)
}

function remove(id) {
  const todos = load()
  const index = todos.findIndex((t) => t.id === parseInt(id))
  if (index === -1) throw new Error('Todo not found: ' + id)
  const [gone] = todos.splice(index, 1)
  save(todos)
  console.log(red('✖ Removed: ') + gone.text)
}

function clear() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  rl.question('Are you sure you want to delete ALL todos? (y/n) ', (answer) => {
    if (answer.toLowerCase() === 'y') {
      save([])
      console.log(green('✔ All todos cleared'))
    } else {
      console.log('Cancelled')
    }
    rl.close()
  })
}

function exportTodos(file) {
  const todos = load()
  const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
  let i = 0
  process.stdout.write('\x1b[?25l')
  const spin = setInterval(() => {
    process.stdout.write(`\r${frames[i++ % frames.length]} Exporting ${todos.length} todos...`)
  }, 80)
  // pretend this is slow, like a real upload would be
  setTimeout(() => {
    clearInterval(spin)
    fs.writeFileSync(file, todos.map((t) => `[${t.done ? 'x' : ' '}] ${t.text}`).join('\n') + '\n')
    process.stdout.write(`\r${green('✔')} Exported ${todos.length} todos to ${file}\n`)
    process.stdout.write('\x1b[?25h')
  }, 1500)
}

const args = process.argv.slice(2)
const command = args[0]

if (args.includes('--help') || command === 'help') {
  printHelp()
  process.exit(0)
}

switch (command) {
  case 'add':
    add(args.slice(1).join(' '))
    break
  case 'list':
  case undefined:
    list()
    break
  case 'done':
    done(args[1])
    break
  case 'remove':
    remove(args[1])
    break
  case 'clear':
    clear()
    break
  case 'export':
    exportTodos(args[1] || 'todos.txt')
    break
  default:
    console.log(red(`Unknown command: ${command}`))
    printHelp()
}
