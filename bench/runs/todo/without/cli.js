#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');

const FILE = process.env.TODO_FILE || path.join(os.homedir(), '.todos.json');

function load() {
  try {
    const data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    console.error(`Could not read ${FILE}: ${e.message}`);
    process.exit(1);
  }
}

function save(todos) {
  fs.writeFileSync(FILE, JSON.stringify(todos, null, 2) + '\n');
}

function usage() {
  console.log(`Usage: node cli.js <command> [args]

Commands:
  add <text>     Add a todo
  list           List all todos
  done <id>      Mark a todo as done
  remove <id>    Remove a todo
  clear          Remove all todos

Todos are stored in ${FILE} (override with TODO_FILE).`);
}

function findById(todos, arg) {
  const id = Number(arg);
  const t = Number.isInteger(id) ? todos.find((x) => x.id === id) : undefined;
  if (!t) {
    console.error(`No todo with id "${arg}".`);
    process.exit(1);
  }
  return t;
}

const [cmd, ...args] = process.argv.slice(2);
const todos = load();

switch (cmd) {
  case 'add': {
    const text = args.join(' ').trim();
    if (!text) { console.error('Usage: add <text>'); process.exit(1); }
    const id = todos.reduce((m, t) => Math.max(m, t.id), 0) + 1;
    todos.push({ id, text, done: false });
    save(todos);
    console.log(`Added #${id}: ${text}`);
    break;
  }
  case 'list':
    if (!todos.length) console.log('No todos.');
    for (const t of todos) console.log(`${t.id}. [${t.done ? 'x' : ' '}] ${t.text}`);
    break;
  case 'done': {
    if (!args[0]) { console.error('Usage: done <id>'); process.exit(1); }
    const t = findById(todos, args[0]);
    t.done = true;
    save(todos);
    console.log(`Done #${t.id}: ${t.text}`);
    break;
  }
  case 'remove': {
    if (!args[0]) { console.error('Usage: remove <id>'); process.exit(1); }
    const t = findById(todos, args[0]);
    save(todos.filter((x) => x !== t));
    console.log(`Removed #${t.id}: ${t.text}`);
    break;
  }
  case 'clear':
    save([]);
    console.log('Cleared all todos.');
    break;
  case undefined:
  case 'help':
  case '--help':
  case '-h':
    usage();
    break;
  default:
    console.error(`Unknown command "${cmd}".`);
    usage();
    process.exit(1);
}
