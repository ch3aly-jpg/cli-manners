# cli-manners

An Agent Skill that makes coding agents write command-line tools which behave in a terminal, a pipe and CI, with a small Node library and a checker to hold them to it.

Here is a small todo CLI written the way agents usually write them:

```
$ todo lsit
Unknown command: lsit
todo - a tiny todo list
...
$ echo $?
0
$ todo add "call Sam" --priorty high
✔ Added: call Sam --priorty high
$ todo list
Your todos:
  ○ #1 buy milk
  ✔ #2 write the release notes
  ○ #3 book the dentist
  ○ #4 call Sam --priorty high
```

And the same CLI after a fresh agent (Claude Opus) was given the skill and told *"make this CLI production quality"*:

```
$ todo lsit
todo: error: unknown command 'lsit'
hint: did you mean 'list'? run 'todo --help' to see the options
$ echo $?
2
$ todo add "call Sam" --priorty high
todo: error: unknown option '--priorty'
hint: run 'todo --help' to see the options
```

In the first, a typo exits 0, so a script carries on, and the misspelt flag is saved as part of the todo. The checker in this repo scores that version 4 of 18 and the rewrite 18 of 18. Both are in [`examples/`](examples/), and [the demo page](https://ch3aly-jpg.github.io/cli-manners/) replays recorded runs of them side by side: help, the typo, output piped to a file, a CI job with no terminal, and Ctrl-C.

## Install

```
/plugin marketplace add ch3aly-jpg/cli-manners
/plugin install cli-manners@cli-manners
```

That is for Claude Code. Agents with a skills folder can use `npx skills add ch3aly-jpg/cli-manners`, or you can copy `skills/cli-manners` into `~/.claude/skills/` or `~/.codex/skills/`. Without skill support, paste `skills/cli-manners/SKILL.md` into `AGENTS.md`, `.cursorrules` or `CLAUDE.md`. After that, ask as you normally would: "write a CLI that...", "this script hangs in CI", "review this tool's UX".

## What the skill asks for

| Area | The rule, in short |
|---|---|
| Streams | Result on stdout. Errors, warnings, progress and prompts on stderr. |
| Exit codes | 0 success, 1 failure, 2 usage error, 130 after Ctrl-C. sysexits only where a caller expects them. |
| Help and version | `-h`/`--help` to stdout, exit 0, examples first. `--version` prints `name x.y.z`. |
| Parsing | Strict. Unknown flags and commands are usage errors with "did you mean". `--` ends options. |
| Errors | What failed, why, what to do, in at most three lines. Stack only with `--verbose` or `DEBUG=1`. |
| Colour | Off when not a TTY, with `NO_COLOR`, `TERM=dumb` or `--no-color`; on with `FORCE_COLOR`. Meaning never by colour alone. |
| Progress | Animated only on a TTY. In pipes and CI, a line at the start, one every few seconds, one at the end. |
| Prompts | Only when stdin is a TTY. Every prompt has a flag. `--no-input`. Never wait in CI. |
| Destructive actions | `--dry-run`; a `[y/N]` confirmation skipped by `--yes`; type the name for severe ones. |
| Ctrl-C | Restore the cursor, clean up in under a second, re-raise SIGINT so the shell stops the script. |
| Scripts | `--json` on stdout, one record per line by default, `-q`, never break released output. |
| Config | Flags, then env, project config, user config, system, defaults. XDG paths. No secrets in flags. |
| Speed | First output within 100 ms. Lazy-load heavy modules. Timeouts on every network call. |

Where the sources disagree (usage-error code 2, 1 or 64; NO_COLOR against FORCE_COLOR; help on stdout against Go's stderr; how to exit after Ctrl-C), [`references/sources.md`](skills/cli-manners/references/sources.md) gives both sides and the choice I made. [`references/languages.md`](skills/cli-manners/references/languages.md) maps the rules onto util.parseArgs, commander, yargs, ora and picocolors in Node; argparse, click, typer and rich in Python; flag and cobra in Go; clap, anstream and indicatif in Rust.

## Checking a tool

```bash
npx github:ch3aly-jpg/cli-manners check -- python tool.py
```

The checker works on a CLI in any language. It runs the tool about 20 times through pipes in a throwaway home folder, reads the commands from its `--help`, and reports 18 checks with the evidence and a fix for each; it exits 1 if any fail. It runs the tool's real commands, so only point it at tools you trust. The checks are listed in [docs/checker.md](docs/checker.md).

For Node tools the skill vendors [`src/manners.js`](src/manners.js), one file with no dependencies: strict parsing with suggestions, one-line errors with hints, colour that turns itself off, spinners that become plain lines in CI, a `confirm()` that never hangs without a TTY, and Ctrl-C cleanup. Its API is in [docs/manners.md](docs/manners.md).

## Four tasks, with and without

One example could be luck. I gave four small CLI tasks to two fresh Claude Sonnet agents each, one run per arm. One agent got only the task; the other also got the skill folder without the checker, so the score measures the instructions alone. Then the checker scored all eight. The CLIs are in [`bench/runs/`](bench/runs/), the prompts in [`bench/tasks.json`](bench/tasks.json), and `node bench/score.js` re-scores them.

| Task | Without the skill | With the skill |
|---|---|---|
| todo list (add, list, done, remove, clear) | 12/18 | 18/18 |
| bulk file renamer (find/replace, regex, case) | 15/17 | 16/17 |
| JSON to CSV converter (file or stdin) | 13/16 | 15/16 |
| deploy tool (deploy, rollback, status, prune) | 12/18 | 17/18 |
| Total | 52/69, 5 failed, 12 warnings | 66/69, 0 failed, 3 warnings |

Totals differ by task because checks that do not apply are skipped. Without the skill, none of the four had `--version`, two exited 1 instead of 2 on a bad flag, three had no examples in their help, the todo app's `clear` deleted everything without asking when there was no terminal, and the deploy tool had no "did you mean" and no `--yes` on `deploy`, `rollback` or `prune`. The three warnings left with the skill are all `json-output`: two tools document `--json` behind arguments the checker cannot guess, and the converter has no JSON output.

It is a small sample: one model, four tasks, one run each. The checker also sees only what happens without a terminal, so prompts, spinners and Ctrl-C on a real TTY are taught by the skill but not measured here.

## How it was tested

`npm test` runs 31 tests: unit tests for every helper, and the checker against a good fixture CLI that must pass all 18 checks and a bad one that each check must catch. The agent that wrote the after example also listed 22 gaps and confusions in the skill, and I fixed the real ones. `parse()` now accepts the flags the other helpers read, `--color=always|never|auto` works and the last colour flag wins, flags after `--` are data, expected errors never show a stack, system errors get hints, `EPIPE` is quiet, and Ctrl-C at a prompt exits 130. The skill now sorts destructive actions into mild, moderate and severe, states the exit code for "no" and where "done" messages go, and carries its own copy of the checker so it works offline. The example's vendored `lib/manners.js` was then refreshed to the current library.

The demo was recorded on Windows with Node 24. For the terminal scenarios the recorder ([`scripts/record-demo.js`](scripts/record-demo.js)) marks the streams as a TTY and sends key presses as raw bytes; Ctrl-C on a real POSIX terminal was not tested.

## Credits

- Aanand Prasad, Ben Firshman, Carl Tashian and Eva Parish, [Command Line Interface Guidelines](https://clig.dev)
- The Open Group, [POSIX Utility Conventions](https://pubs.opengroup.org/onlinepubs/9799919799/basedefs/V1_chap12.html)
- GNU Coding Standards, [--help](https://www.gnu.org/prep/standards/html_node/_002d_002dhelp.html) and [--version](https://www.gnu.org/prep/standards/html_node/_002d_002dversion.html)
- [NO_COLOR](https://no-color.org), [FORCE_COLOR](https://force-color.org), [CLICOLOR](https://bixense.com/clicolors/), [sysexits(3)](https://man.freebsd.org/cgi/man.cgi?query=sysexits&sektion=3)
- Martin Cracauer, [Proper handling of SIGINT/SIGQUIT](https://www.cons.org/cracauer/sigint.html)
- Jeff Dickey, [12 Factor CLI Apps](https://medium.com/@jdxcode/12-factor-cli-apps-dd3c227a0e46); the [Heroku CLI Style Guide](https://devcenter.heroku.com/articles/cli-style-guide); [Command Line Applications in Rust](https://rust-cli.github.io/book/)
- [XDG Base Directory Specification](https://specifications.freedesktop.org/basedir/latest/), and the docs of click, typer, rich, argparse, cobra, clap, commander, yargs and Node.js

MIT licence, see [LICENSE](LICENSE).
