# manners.js

One ES module with no dependencies, for Node 18.3 or newer. Copy [`src/manners.js`](../src/manners.js) into your project.

```js
import { run, parse, fail, confirm, spinner, color } from './lib/manners.js'

run(async () => {
  const { values, command, positionals } = parse({
    name: 'todo',
    commands: { add: ['json'], list: ['json'], clear: ['yes', 'dry-run'] },
    options: { json: { type: 'boolean' }, yes: { type: 'boolean', short: 'y' }, 'dry-run': { type: 'boolean', short: 'n' } },
  })
  if (values.help) return void process.stdout.write(HELP)
  if (values.version) return void process.stdout.write('todo 1.0.0\n')
  if (command === 'clear' && !(await confirm('Delete all todos?', { yes: values.yes }))) return 1
  if (!found) fail('no todo with id 9', { hint: "list ids with 'todo list'" })
}, { name: 'todo' })
```

```
$ todo lsit
todo: error: unknown command 'lsit'
hint: did you mean 'list'? run 'todo --help' to see the options
$ echo '' | todo clear
todo: error: refusing to ask "Delete all todos?" without an interactive terminal
hint: pass --yes to confirm
```

## Exports

`run(main, {name})` wraps your program. Expected errors print one line and a hint. System errors such as `ENOENT` and `EACCES` are explained. Anything else exits 1, with the stack only under `--verbose` or `DEBUG=1`. It stays quiet on `EPIPE` and sets `process.exitCode` rather than calling `process.exit`.

`parse({options, commands, global})` is strict `node:util` parseArgs with `-h`, `--version`, `--verbose`, `--no-input`, `--color[=when]` and `--no-color` built in. An unknown option or command exits 2 with "did you mean". Options can be limited to particular commands.

`fail(msg, {hint, code})` throws an expected error, and `explain(err)` turns a system error into one.

`detect({stream})`, `term.out` and `term.err` give `{ tty, color, interactive, animate, ci, columns }`, worked out from the flags, `NO_COLOR`, `FORCE_COLOR`, `CLICOLOR_FORCE`, `TERM` and `isTTY`. `color`, `colorErr` and `colors(on)` are colour functions that return plain text when colour is off.

`confirm(question, {yes, flag})` asks `[y/N]` on a TTY. Without one it fails at once and names the flag to pass. Ctrl-C at the prompt exits 130.

`spinner(text)` and `progress(total)` animate on a TTY, print a few plain lines in pipes and CI, and print nothing with `quiet`.

`onExit(fn)` runs cleanup on exit, SIGINT and SIGTERM, restores the cursor and re-raises the signal.

`paths(name)` returns `{ config, data, state, cache }` by the XDG, macOS and Windows conventions.

`suggest(input, list)` and `distance(a, b)` are the Damerau-Levenshtein "did you mean".
