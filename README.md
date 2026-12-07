<div align="center">

# cli-manners

**Command-line tools that behave well, written by coding agents.**

An Agent Skill, a zero-dependency Node helper library, and a black-box checker.<br>
The tool works in a terminal, in a pipe, in CI, and for the person who typed the wrong thing.

[**See the live demo**](https://ch3aly-jpg.github.io/cli-manners/) &nbsp;·&nbsp; [Install](#install) &nbsp;·&nbsp; [The checker](#the-checker) &nbsp;·&nbsp; [Benchmark](#benchmark) &nbsp;·&nbsp; [manners.js](#mannersjs)

<img src="media/demo.gif" width="640" alt="Two terminals side by side replaying the same todo CLI before and after the skill: help, a typo, output piped to a file, a CI run with no terminal, and Ctrl-C">

<sub>Replayed from recorded runs of the two real example CLIs. The checker scores them 4/18 and 18/18.</sub>

</div>

---

## Why

Coding agents write command-line tools every day, and they tend to get the same things wrong. Colour codes and spinner frames end up in files and CI logs. Errors go to stdout and the exit code is 0, so a script carries on after a failure. A typo in a flag is ignored or saved as data. A confirmation prompt waits forever in CI because there is no terminal to answer it. `--help` is missing, goes to stderr, or exits 1. Ctrl-C reports success.

None of this is new knowledge. It is written down in the [Command Line Interface Guidelines](https://clig.dev), POSIX, the GNU standards, [no-color.org](https://no-color.org) and the docs of every argument parser. It is just a lot of small rules, and nothing checks them.

`cli-manners` packages those rules as:

1. **An Agent Skill** (`skills/cli-manners/SKILL.md`): a workflow and the rules with concrete numbers. stdout vs stderr, exit codes 0/1/2, help and version, strict parsing with "did you mean", colour and TTY detection, progress in CI, prompts and `--yes`, `--dry-run`, Ctrl-C, `--json`, config precedence and XDG paths, start-up time. It ends with a self-check list that maps to the checker.
2. **`manners.js`**, one zero-dependency ES module for Node CLIs: strict parsing with suggestions, one-line errors with hints, colour that turns itself off, spinners and progress bars that degrade to plain lines, a `confirm()` that never hangs without a TTY, Ctrl-C cleanup.
3. **A checker** that runs any CLI (any language) through 18 black-box probes and prints a scored report with the evidence and a fix for each check.
4. **A per-language reference** for Node (util.parseArgs, commander, yargs, ora, picocolors), Python (argparse, click, typer, rich), Go (flag, cobra) and Rust (clap, anstream, indicatif).

## One prompt, before and after

[`examples/todo-before/cli.js`](examples/todo-before/cli.js) is a small todo CLI written the way agents usually write them. A fresh agent (Claude Opus) got the skill folder, that file and one sentence: *"make this CLI production quality"*. It wrote [`examples/todo-after/`](examples/todo-after/). The commands and the data file are the same.

| Before: 4/18 checks | After: 18/18 checks |
|---|---|
| <img src="media/before.png" width="420" alt="Before: a typo exits 0, and the misspelt flag is saved inside the todo text"> | <img src="media/after.png" width="420" alt="After: the typo exits 2 with did you mean list, and the bad flag is rejected"> |

```
node bin/cli-manners.js check -- node examples/todo-before/cli.js   # Score 4/18, 12 failed, 2 warnings
node bin/cli-manners.js check -- node examples/todo-after/cli.js    # Score 18/18
```

After that run, the vendored `lib/manners.js` in the after example was refreshed to the current library, which fixes the gaps the agent reported (see [below](#how-the-skill-was-tested)).

## Benchmark

One example could be luck, so four small CLI tasks were each given to two fresh agents (Claude Sonnet, one run each). One agent got only the task. The other got the same task and the skill folder, without the checker, so the score measures the instructions alone. Neither saw the other's output. Then the checker scored every CLI. All eight CLIs are kept in [`bench/runs/`](bench/runs/), the prompts in [`bench/tasks.json`](bench/tasks.json), the full results in [`bench/results.json`](bench/results.json). Re-run the scoring with `node bench/score.js`.

| Task | Without the skill | With the skill |
|---|---|---|
| todo list (add, list, done, remove, clear) | 12/18 | **18/18** |
| bulk file renamer (find/replace, regex, case) | 15/17 | **16/17** |
| JSON to CSV converter (file or stdin) | 13/16 | **15/16** |
| deploy tool (deploy, rollback, status, prune) | 12/18 | **17/18** |
| **Total** | **52/69** (5 failed, 12 warnings) | **66/69** (0 failed, 3 warnings) |

The totals differ by task because checks that do not apply are skipped (no subcommands, no destructive command, or a converter that reads stdin by design). What the agents without the skill missed: all four had no `--version`; two exited 1 instead of 2 on a bad flag; three had no help examples; the todo app's `clear` deleted everything without asking when there was no terminal; the deploy tool had no "did you mean" and no `--yes` on `deploy`, `rollback` and `prune`. The three warnings left with the skill are `json-output`: two tools document `--json` but need arguments the checker cannot guess, and the CSV converter has no JSON output.

Read it as a small sample: one model, four tasks, one run per arm. The checker sees only what happens without a terminal, so prompts, spinners and Ctrl-C on a real TTY are covered by the skill but not by this score.

## Install

**Claude Code (plugin)**

```
/plugin marketplace add ch3aly-jpg/cli-manners
/plugin install cli-manners@cli-manners
```

**Any agent with a skills folder** (Claude Code, Codex, Cursor and others)

```bash
npx skills add ch3aly-jpg/cli-manners
```

**Manual**

```bash
git clone https://github.com/ch3aly-jpg/cli-manners
cp -r cli-manners/skills/cli-manners ~/.claude/skills/     # Claude Code
cp -r cli-manners/skills/cli-manners ~/.codex/skills/      # Codex
```

For agents without skill support, paste `skills/cli-manners/SKILL.md` into your rules file (`AGENTS.md`, `.cursorrules`, `CLAUDE.md`).

Then ask as you normally would: *"write a CLI that..."*, *"make this CLI production quality"*, *"this script hangs in CI"*, or *"review this tool's UX"*.

## What the skill covers

| Area | The rule, in short |
|---|---|
| Streams | Result on stdout. Errors, warnings, progress, prompts on stderr. |
| Exit codes | 0 success, 1 failure, 2 usage error, 130 after Ctrl-C. sysexits only where a caller expects them. |
| Help and version | `-h`/`--help` to stdout, exit 0, examples first. `--version` prints `name x.y.z`. |
| Parsing | Strict. Unknown flags and commands are usage errors with "did you mean". `--` ends options. |
| Errors | What failed, why, what to do, in at most three lines. Stack only with `--verbose` or `DEBUG=1`. |
| Colour | Off when not a TTY, with `NO_COLOR`, `TERM=dumb` or `--no-color`; on with `FORCE_COLOR`. Meaning never by colour alone. |
| Progress | Animated only on a TTY. In pipes and CI: a line at start, one every few seconds, one at the end. |
| Prompts | Only when stdin is a TTY. Every prompt has a flag. `--no-input`. Never wait in CI. |
| Destructive actions | `--dry-run`; `[y/N]` confirmation skipped by `--yes`; type the name for severe ones. |
| Ctrl-C | Restore the cursor, clean up in under a second, re-raise SIGINT so the shell stops the script. |
| Scripts | `--json` on stdout, one record per line by default, `-q`, never break released output. |
| Config | Flags > env > project config > user config > system > defaults. XDG paths. No secrets in flags. |
| Speed | First output within 100 ms. Lazy-load heavy modules. Timeouts on every network call. |

Where the sources disagree (usage-error code 2 vs 1 vs 64, NO_COLOR vs FORCE_COLOR, help on stdout vs Go's stderr, how to exit after Ctrl-C), [`references/sources.md`](skills/cli-manners/references/sources.md) lists both sides and the choice made.

## The checker

```bash
npx github:ch3aly-jpg/cli-manners check -- node ./cli.js
npx github:ch3aly-jpg/cli-manners check -- python tool.py
npx github:ch3aly-jpg/cli-manners check --json -- ./mytool > report.json
node skills/cli-manners/assets/cli-manners.js check -- ./mytool      # the copy inside the skill, offline
```

It runs the target about 20 times with pipes for stdin, stdout and stderr (never a TTY), in a temporary working folder, with `HOME`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA` and `XDG_*` pointed at a temporary folder. Commands and flags are read from the tool's own `--help`. It exits 1 when any check fails, so it can gate CI. It passes its own checks (`npm run check:self`).

| ID | Probe | Passes when |
|---|---|---|
| `help-flag` | `--help` | exit 0 with output |
| `help-stdout` | `--help` | help is on stdout |
| `help-short` | `-h` | same as `--help`, not an error |
| `help-examples` | `--help` | an `Examples:` section or `$ ` lines (warn) |
| `version-flag` | `--version` | a version number on stdout, exit 0 |
| `unknown-flag` | `--definitely-not-a-real-flag` | non-zero exit |
| `usage-exit-code` | same | exit 2 (or 64); 1 is a warning |
| `errors-stderr` | same | message on stderr, stdout empty |
| `suggest-typo` | a real command or flag with two letters swapped | non-zero exit and the right name suggested |
| `no-stack-trace` | every failing run | no Node, Python, Go, Rust or Java stack trace |
| `error-exit-code` | every run | nothing that says "error", "unknown", "invalid"... with exit 0 |
| `no-ansi-piped` | every run | no colour codes in a pipe |
| `no-color-env` | `--help` and an error with `NO_COLOR=1` | no colour codes |
| `no-tty-no-hang` | no arguments, stdin open but silent | finishes within the timeout |
| `no-cr-spam` | every run, plus a slow-looking command (`export`, `build`, `sync`...) | no `\r` or cursor codes |
| `json-output` | `<list command> --json`, `--json` | stdout parses as JSON |
| `destructive-guard` | each `delete`/`clear`/`prune`/`deploy`... command | `--yes`/`--force` and `--dry-run` documented; no hang and no action without a TTY |
| `startup-time` | `--help`, 3 runs | median first output under 250 ms (fail above 1 s) |

The checker still runs the tool's real commands. Only point it at tools you trust, and not at tools that change things outside their own data files.

## manners.js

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

| Export | Does |
|---|---|
| `run(main, {name})` | Expected errors print one line plus a hint; system errors (`ENOENT`, `EACCES`...) are explained; others exit 1 with the stack only under `--verbose`/`DEBUG=1`. Quiet on `EPIPE`. Uses `process.exitCode`. |
| `parse({options, commands, global})` | Strict `node:util` parseArgs with `-h`, `--version`, `--verbose`, `--no-input`, `--color[=when]`, `--no-color` built in. Unknown option or command: exit 2 with "did you mean". Per-command options. |
| `fail(msg, {hint, code})`, `explain(err)` | Throw an expected error; turn a system error into one. |
| `detect({stream})`, `term.out`, `term.err` | `{ tty, color, interactive, animate, ci, columns }` from flags, `NO_COLOR`, `FORCE_COLOR`, `CLICOLOR_FORCE`, `TERM` and `isTTY`. |
| `color`, `colorErr`, `colors(on)` | Colour functions that return plain text when colour is off. |
| `confirm(question, {yes, flag})` | `[y/N]` on a TTY. Without one it fails at once and names the flag. Ctrl-C exits 130. |
| `spinner(text)`, `progress(total)` | Animated on a TTY, a few plain lines in pipes and CI, nothing with `quiet`. |
| `onExit(fn)` | Cleanup on exit, SIGINT and SIGTERM; restores the cursor; re-raises the signal. |
| `paths(name)` | `{ config, data, state, cache }` per XDG, macOS and Windows conventions. |
| `suggest(input, list)`, `distance(a, b)` | Damerau-Levenshtein "did you mean". |

Copy [`src/manners.js`](src/manners.js) into your project. Node 18.3 or newer. `npm test` runs 31 tests.

## How the skill was tested

- `npm test`: 31 tests. Unit tests for every helper, and the checker run against two fixture CLIs: a good one that must pass all 18 checks and a bad one that each check must catch.
- The before/after example above. The agent that wrote the after version also listed 22 gaps and confusions in the skill. All the real ones were fixed: `parse()` now accepts the flags the other helpers read, `--color=always|never|auto` works, flags after `--` are data, the last colour flag wins, expected errors never show a stack, Ctrl-C at a prompt exits 130, `EPIPE` is quiet, system errors get hints, destructive actions are sorted into mild, moderate and severe, the exit code for "no" and the stdout/stderr split for "done" messages are stated, and the checker ships inside the skill so it works offline.
- The four-task benchmark above.

The demo transcripts were recorded on Windows with Node 24. For the terminal scenarios the recorder marks the streams as a TTY and sends key presses as raw bytes ([`scripts/record-demo.js`](scripts/record-demo.js)); Ctrl-C on a real POSIX terminal was not tested.

## Credits

The rules come from people who wrote them down carefully:

- Aanand Prasad, Ben Firshman, Carl Tashian and Eva Parish, [Command Line Interface Guidelines](https://clig.dev)
- The Open Group, [POSIX Utility Conventions](https://pubs.opengroup.org/onlinepubs/9799919799/basedefs/V1_chap12.html) (Base Definitions, chapter 12)
- GNU Coding Standards, [--help](https://www.gnu.org/prep/standards/html_node/_002d_002dhelp.html) and [--version](https://www.gnu.org/prep/standards/html_node/_002d_002dversion.html)
- [NO_COLOR](https://no-color.org), [FORCE_COLOR](https://force-color.org), [CLICOLOR](https://bixense.com/clicolors/)
- [sysexits(3)](https://man.freebsd.org/cgi/man.cgi?query=sysexits&sektion=3), FreeBSD manual
- Martin Cracauer, [Proper handling of SIGINT/SIGQUIT](https://www.cons.org/cracauer/sigint.html)
- Jeff Dickey, [12 Factor CLI Apps](https://medium.com/@jdxcode/12-factor-cli-apps-dd3c227a0e46)
- [Heroku CLI Style Guide](https://devcenter.heroku.com/articles/cli-style-guide)
- [Command Line Applications in Rust](https://rust-cli.github.io/book/)
- [XDG Base Directory Specification](https://specifications.freedesktop.org/basedir/latest/)
- The documentation of click, typer, rich, argparse, cobra, clap, commander, yargs and Node.js

## Contributing

Useful additions: more probes (a real pseudo-terminal mode for prompts and Ctrl-C on POSIX), language references for Ruby, C# and Deno, and more benchmark tasks and runs. Open an issue or a pull request. Run `npm test` and `npm run sync` before you send it.

## Licence

MIT. See [LICENSE](LICENSE).
