---
name: cli-manners
description: Build or fix command-line tools so they behave well in a terminal, in a pipe, in CI and for a person who typed the wrong thing - stdout vs stderr, exit codes, --help and --version, unknown flags with "did you mean", NO_COLOR and TTY detection, spinners and progress that do not spam logs, prompts that never hang without a TTY, --json output, --dry-run and --yes for destructive commands, Ctrl-C cleanup, config precedence and fast start-up. Use whenever you write, extend or review a CLI, a script with arguments, a bin entry in package.json, a console_scripts/entry point, a cobra/clap/click/typer/argparse/commander/yargs program, or when the user says a tool is "not production ready", breaks in CI, hangs, prints garbage into files or "needs polish".
---

# CLI manners

A CLI has three users at once: a person at a terminal, a script that pipes it, and a CI job with no terminal at all. Most agent-written CLIs only work for the first. This skill makes them work for all three. Every rule below has a check you can run, and most have an ID that the `cli-manners` checker tests from the outside.

Two rules before anything else:

1. **stdout is for the result, stderr is for everything else.** Data, the thing the user asked for, `--help` text they asked for, and `--json` go to stdout. Errors, warnings, progress, spinners, prompts and "done" messages go to stderr. A pipe must receive only the result.
2. **The exit code is the API.** 0 means it worked. Non-zero means it did not. Never print an error and exit 0.

## Workflow

### 1. Inventory

Read the entry point and list: every subcommand, every flag, every place it writes output, every prompt, every destructive action (delete, overwrite, deploy, clear, reset), every slow step (network, big files), and every `process.exit` / `sys.exit` / `os.Exit`. Note the argument parser in use. If it has none (hand-rolled `argv` slicing), replace it with the standard one for the language: see `references/languages.md`.

### 2. Streams and exit codes

| Situation | Stream | Exit |
|---|---|---|
| Success, result printed | stdout | 0 |
| `--help` / `-h` / `help` asked for | stdout | 0 |
| `--version` | stdout | 0 |
| Bad flag, missing or extra argument, unknown command | stderr | 2 |
| Runtime failure (file missing, network down, validation failed) | stderr | 1 |
| Person answered "no" to a confirmation | stderr | 1 |
| Interrupted by Ctrl-C | stderr | re-raise SIGINT (shell sees 130) |
| stdout closed early (`tool \| head -1`) | nothing | 0, quietly (handle `EPIPE`) |

What counts as "the result": anything a script would capture. `id=$(todo add milk)` should work, so print the new id (or path, or URL) on stdout, and the sentence "Added todo 3" on stderr. An empty list prints nothing on stdout and exits 0; a hint such as "no todos yet" goes to stderr.

- Use 2 for usage errors and 1 for everything else. That is what argparse, click, clap and Go's `flag` already do. Use BSD `sysexits.h` codes (64-78) only if the tool already does or a caller (mail filter, supervisor) expects them; the FreeBSD man page itself marks them deprecated.
- Add specific codes only when a caller needs to tell failures apart (for example 3 = "not found" for a lookup tool), and document them in `--help`.
- In Node, set `process.exitCode = n` and return. `process.exit()` can cut off output that is still being written to a pipe.

### 3. Help, version, usage errors

- `-h` and `--help` print full help to stdout and exit 0, even with other flags present. Never use `-h` for anything else.
- Help starts with one line saying what the tool does, then **Examples** (1-3 real invocations prefixed with `$ `), then usage, commands, options. Keep lines under 80 columns.
- Running with no arguments: if the tool has a sensible default action, do it. If it needs arguments, print a short usage (3-6 lines, pointing at `--help`) to stderr and exit 2.
- `--version` prints `name 1.2.3` on one line to stdout and exits 0. Keep the version in a constant (a test can compare it with package.json) so `--version` does not read files. Do not use `-v` for version if `-v` could mean verbose.
- Parse strictly. An unknown flag or command is a usage error: one line naming it, a "did you mean" for the nearest candidate (Damerau-Levenshtein distance <= 1 for words of up to 4 letters, <= 2 up to 8, <= 3 beyond, or a unique prefix of 3+ letters), and a pointer to `--help`. Never silently ignore an unknown flag; `--forse` must not run without force.
- A known flag on a command that does not use it (`list --yes`) is also a usage error, not ignored.
- Never guess and run the corrected command. Suggest it.
- Support `--` to end options, and `-` for stdin/stdout where a file is expected (POSIX Guidelines 10 and 13).

### 4. Errors people can act on

An error message answers three questions in at most three short lines: what failed, why, and what to do.

```
todo: error: no todo with id 9
hint: list ids with 'todo list'
```

- Catch every error you expect (bad input, missing file, permission denied, network timeout, HTTP 4xx) and rewrite it like that. Prefix with the program name. System error codes that are always "expected": `ENOENT`, `EACCES`, `EPERM`, `EISDIR`, `ENOTDIR`, `EEXIST`, `ENOSPC`, `EROFS`, `EMFILE`, `ECONNREFUSED`, `ENOTFOUND`, `ETIMEDOUT`, `ECONNRESET`, corrupt or unparsable config/data files, and HTTP 4xx/5xx. Name the path or host in the message.
- No stack traces for expected errors. For unexpected ones print `unexpected error: <message>` and say how to get details: `--verbose` or `DEBUG=1` shows the stack.
- Put the important part last; that is where the eye lands.
- Do not dump the whole help after an error. One pointer line is enough.

### 5. Colour, animation and the terminal

Colour, spinners, progress bars, cursor movement and prompts all need a terminal. Decide per stream, once, at start-up:

1. `--no-color` (or `--color=never`) -> off. `--color` / `--color=always` -> on.
2. `NO_COLOR` set to any non-empty value -> off ([no-color.org](https://no-color.org)).
3. `FORCE_COLOR` non-empty -> on (`0` or `false` -> off). `CLICOLOR_FORCE` non-empty and not `0` -> on.
4. `TERM=dumb` -> off, and no cursor movement either.
5. Otherwise colour only if that stream `isTTY`.

When NO_COLOR and FORCE_COLOR are both set, sources disagree (Node's own `util.styleText` lets FORCE_COLOR win and prints a warning; rich and the CLICOLOR spec let NO_COLOR win). Pick NO_COLOR: it is the person's explicit opt-out, FORCE_COLOR is usually set globally by a CI system. (Node prints that warning itself at start-up in every program when both are set; it goes to stderr and you cannot turn it off from inside the program.) Among flags, the last one typed wins. Flags after a bare `--` are data, not flags.

- Colour is decoration. Meaning must survive without it: write `error:`, `warning:`, `✔ done`, not just red and green text.
- Use red only for errors and yellow only for warnings. 2-4 colours in total.
- Hard-coded `\x1b[31m` strings are the most common bug: they go straight into files and CI logs. Route every colour through one helper that knows whether colour is on.

### 6. Progress and spinners

- On a TTY: spinner frames every 80-100 ms, progress redraws at most 10-20 times a second, on stderr. Hide the cursor while animating and always show it again (see step 8).
- Not a TTY (pipe, file, CI): no `\r`, no cursor codes, no frames. Print one line when a step starts, then a plain status line at most every 5-10 s for long work, and one line at the end. 1,000 files must not become 1,000 log lines or one 40 KB line of carriage returns.
- Print something within 100 ms of start, before any network call, so the tool never looks hung.
- On success, clear the progress line and keep only the result. On failure, keep the context that explains it.

### 7. Prompts and destructive actions

- Prompt only when **stdin is a TTY** (and stderr, where the question is written). Write questions to stderr.
- Every prompt has a flag that answers it (`--name`, `--yes`, `--token-file`). Add `--no-input` to forbid all prompts.
- Without a TTY and without the flag: do not wait. Fail at once with exit 2 and name the flag: `error: refusing to ask "Delete all 12 todos?" without an interactive terminal` / `hint: pass --yes to confirm`.
- Confirmation defaults to No: `[y/N]`, and only `y` or `yes` (any case) means yes. "No" exits 1. Ctrl-C at the question behaves like Ctrl-C anywhere else (step 8).
- Sort destructive actions by how much is lost (clig.dev):
  - **Mild**, one item the person named explicitly (`todo remove 3`, `rm file`): no confirmation, but offer `--dry-run`.
  - **Moderate**, many items or items not named one by one (`clear`, `prune`, delete a folder, overwrite an existing output file, deploy): `--dry-run` (`-n`), a `[y/N]` confirmation on a TTY, and `--yes` (`-y`) to skip it. Use `--force` (`-f`) for "overwrite what exists", and accept it as an alias of `--yes` if the tool already uses it.
  - **Severe**, cannot be undone and hurts others (delete an app, a database, a production deploy): make the person type the resource name, with `--confirm=<name>` for scripts.
- `--dry-run` shows exactly what would change on stdout, changes nothing, exits 0, and never prompts.
- Never read secrets from flags (they land in shell history and `ps`). Use a file flag, stdin, or an env var.

### 8. Ctrl-C and cleanup

- On the first Ctrl-C, stop at once: restore the cursor (`\x1b[?25h`), stop spinners, remove temp files, then exit. Keep cleanup short (under ~1 s); a second Ctrl-C skips it.
- Exit so the parent shell knows: after cleanup, remove your handler and re-raise SIGINT (`process.kill(process.pid, 'SIGINT')`). The shell then reports 130 and stops a running script. A plain `exit(0)` makes `for f in *; do tool "$f"; done` keep going after the user pressed Ctrl-C. On Windows, exit 130.
- Make work restartable: a second run after an interrupt must not fail because of half-written state. Write to a temp file and rename.

### 9. Output for scripts

- `--json` prints one JSON document (or JSON Lines for streams) on stdout. No colour, no progress, no extra text on stdout. Errors still go to stderr with a non-zero exit.
- Default human output for lists: one record per line, stable columns, no decorative headers inside the data, so `grep` and `cut` work.
- Do not change existing output fields or JSON keys once released. Add, do not rename.
- `-q` / `--quiet` drops everything that is not the result.

### 10. Config and environment

- Precedence, highest first: **flags > environment variables > project config > user config > system config > defaults.**
- User config lives in `$XDG_CONFIG_HOME/<tool>/` (default `~/.config/<tool>/`), data in `$XDG_DATA_HOME` (`~/.local/share`), cache in `$XDG_CACHE_HOME` (`~/.cache`), state in `$XDG_STATE_HOME` (`~/.local/state`). Ignore relative values. Honour `XDG_*` on every OS when set. Otherwise on Windows: config and data in `%APPDATA%`, cache and state in `%LOCALAPPDATA%`; on macOS `~/Library/Application Support` and `~/Library/Caches`. `paths(name)` in manners.js does this.
- Never write new dotfiles straight into `$HOME`. If an older version already did, keep reading the old file when it exists (so nobody loses data) and use the XDG location for new installs. Say which file is in use in `--help` or `--verbose`.
- Prefix the tool's env vars (`TODO_FILE`, `TODO_TOKEN`) and document them in `--help`.

### 11. Speed

- `--help` and `--version` must not load heavy modules, read config over the network, or start a server. Load them lazily inside the command that needs them (`await import()` in Node, imports inside the function in Python).
- Target: first output within 100 ms of start (clig.dev). The checker fails above 1 s and warns above 250 ms to allow for interpreter start-up.
- Every network call has a timeout (10-30 s default) and a flag to change it.

## Using manners.js (Node, zero dependencies)

`manners.js` ships next to this file in `assets/manners.js`. Copy it into the project (for example `src/lib/manners.js`) instead of hand-writing these pieces. It is one ES module with no dependencies.

```js
import { run, parse, fail, confirm, spinner, progress, color, onExit } from './lib/manners.js'

run(async () => {
  const { values, command, positionals } = parse({
    name: 'todo',
    commands: { add: ['json'], list: ['json'], clear: ['yes', 'dry-run'] },   // options each command takes
    options: { json: { type: 'boolean' }, yes: { type: 'boolean', short: 'y' }, 'dry-run': { type: 'boolean', short: 'n' } },
  })
  if (values.help) return void process.stdout.write(HELP)        // stdout, exit 0
  if (values.version) return void process.stdout.write('todo 1.0.0\n')
  if (command === 'clear') {
    if (values['dry-run']) return void process.stdout.write(`would delete ${n} todos\n`)
    if (!(await confirm(`Delete all ${n} todos?`, { yes: values.yes, flag: '--yes' }))) return 1  // fails fast without a TTY
  }
  if (!found) fail(`no todo with id ${id}`, { hint: "list ids with 'todo list'" }) // stderr, exit 1, no stack
}, { name: 'todo' })
```

| Export | Does |
|---|---|
| `run(main, {name})` | Calls `main(argv)`; a returned number is the exit code. `CliError` -> one line + hint + its code; system errors (`ENOENT`...) via `explain`; anything else exit 1, stack only under `--verbose`/`DEBUG=1`. Quiet exit 0 on `EPIPE`. Sets `process.exitCode`. The other helpers read flags from the `argv` given to `run`. |
| `parse({options, commands, global, name})` | `node:util` parseArgs, strict. Always adds `-h/--help`, `--version`, `--verbose`, `--no-input`, `--color[=always\|never\|auto]`, `--no-color`. Unknown option or command -> exit 2 with "did you mean". `commands` as `{ name: [options] }` rejects options a command does not take. |
| `fail(msg, {hint, code})`, `explain(err)` | Throw an expected error (`code` 1 default, 2 usage). `explain` turns `ENOENT`, `EACCES`, `ENOSPC`... into one with a hint. |
| `detect({stream})`, `term.out`, `term.err` | `{ tty, color, interactive, animate, ci, columns }` using the order in step 5. |
| `color`, `colorErr`, `colors(on)` | `red green yellow blue magenta cyan gray bold dim`; no-ops when colour is off; decided at each call. |
| `confirm(q, {yes, flag})` | `[y/N]` on stderr on a TTY; without one it throws a usage error naming `flag`. Ctrl-C at the prompt cleans up and exits 130. |
| `spinner(text, {quiet})`, `progress(total, {label, everyMs, quiet})` | Animated on a TTY, plain periodic lines elsewhere, nothing with `quiet`. Both on stderr. |
| `onExit(fn)` | Cleanup on exit, SIGINT, SIGTERM; restores the cursor; re-raises the signal. |
| `paths(name)` | `{ config, data, state, cache }` folders per step 10. |
| `suggest(input, list)`, `distance(a, b)` | Damerau-Levenshtein "did you mean". |

Other languages: `references/languages.md` maps every rule to argparse/click/typer/rich, cobra/flag, clap/anstream/indicatif, commander/yargs/clack.

## Check it

Run the checker against the tool before you change it and again at the end. It ships next to this file and needs only Node 18+, no network:

```
node <this skill folder>/assets/cli-manners.js check -- node ./cli.js
node <this skill folder>/assets/cli-manners.js check -- python tool.py
npx github:ch3aly-jpg/cli-manners check -- ./tool        # same checker, fetched from GitHub
```

It runs the tool about 20 times with pipes (never a TTY), inside a temporary folder, with `HOME`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA` and `XDG_*` pointed at a temporary folder, and prints each check with what it saw and a fix. Point the same variables at a temporary folder when you test by hand, so you never touch real user data.

To see TTY-only behaviour (prompt, spinner, Ctrl-C) without a real terminal: `script -qec "node cli.js clear" /dev/null` on Linux, `script -q /dev/null node cli.js clear` on macOS. If no pseudo-terminal is available, say in your report that these were not tested.

Fix every FAIL. A WARN needs a reason you can state. Then walk this list yourself; the IDs match the checker:

- [ ] `help-flag` `help-stdout` `help-short`: `--help` and `-h` print help to stdout, exit 0.
- [ ] `help-examples`: help starts with 1-3 `$ ` examples.
- [ ] `version-flag`: `--version` prints `name x.y.z` to stdout, exit 0.
- [ ] `unknown-flag` `usage-exit-code`: `--bogus` exits 2 with one line on stderr.
- [ ] `suggest-typo`: a typo of a real command or flag gets "did you mean".
- [ ] `errors-stderr`: no error text on stdout, ever.
- [ ] `error-exit-code`: every error path exits non-zero.
- [ ] `no-stack-trace`: expected errors are one line + hint; stack only with `--verbose`/`DEBUG=1`.
- [ ] `no-ansi-piped` `no-color-env`: `tool ... | cat` and `NO_COLOR=1 tool ...` contain no `\x1b[`.
- [ ] `no-cr-spam`: `tool <slow command> 2>&1 | cat` shows no `\r` and no frame spam.
- [ ] `no-tty-no-hang`: `tool ... < /dev/null` and inside CI never waits for input.
- [ ] `destructive-guard`: destructive commands have `--dry-run`; moderate and severe ones need `--yes`/`--force` (or `--confirm=<name>`) without a TTY and never wait for input.
- [ ] `json-output`: `--json` output parses with `jq .`, no colour.
- [ ] `startup-time`: `--help` answers in under 250 ms.
- [ ] Not machine-checked: Ctrl-C during a spinner leaves a visible cursor and exits 130; flags beat env beats config files; config lives under XDG paths; secrets never come from flags.

Report to the user what you changed per rule, the checker score before and after, and any WARN you kept with the reason.
