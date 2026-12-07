# The rules in each language

How to meet each rule with the standard library or the usual libraries. Behaviour marked **(checked)** was run and observed while writing this file (Node 24, commander 12.1, ora 6.3, picocolors 1.1.1, Python 3.14, click 8.3). The rest comes from each library's documentation; check your version.

## Node.js

| Rule | Do this |
|---|---|
| Strict parsing | `util.parseArgs({ strict: true, allowPositionals: true, options })` throws `ERR_PARSE_ARGS_UNKNOWN_OPTION` on an unknown flag **(checked)**. Catch it, print one line, exit 2. `manners.js` `parse()` does this and adds "did you mean". |
| commander | Rejects unknown options and commands and suggests the nearest one by default **(checked)**, but exits **1**, not 2 **(checked)**. Map usage errors to 2: call `program.exitOverride()`, wrap `await program.parseAsync()` in try/catch, and for a `CommanderError` set `process.exitCode = err.exitCode === 0 ? 0 : 2` (help and version have exit code 0; `commander.unknownOption`, `unknownCommand`, `missingArgument` and the other parse errors become 2). `--help` goes to stdout, exit 0 **(checked)**. `.version('1.2.3')` uses `-V, --version`. |
| yargs | Call `.strict()` (unknown flags are allowed without it), `.recommendCommands()` for suggestions, `.demandCommand(1)`. Failures exit 1; use `.fail((msg, err, y) => { ...; process.exit(2) })` for usage errors. |
| Exit code | `process.exitCode = 2; return` instead of `process.exit(2)`, so buffered pipe output is not lost. |
| TTY | `process.stdout.isTTY`, `process.stderr.isTTY`, `process.stdin.isTTY` (each is `undefined` when not a terminal). |
| Colour | `util.styleText(fmt, text, { stream })` checks the stream and colour env vars **(checked: no codes when piped)**. picocolors turns colour **on** when piped on Windows and whenever `CI` is set **(checked, 1.1.1)**: create your own with `pc.createColors(process.stdout.isTTY && !process.env.NO_COLOR)`. Never write raw `\x1b[...m` strings. |
| NO_COLOR vs FORCE_COLOR | Node itself lets FORCE_COLOR win and prints a warning **(checked)**. `manners.js` lets NO_COLOR win. |
| Spinners | ora writes to stderr, and when not a TTY prints plain lines (`- working`, `✔ done`) instead of frames **(checked)**. |
| Prompts | @clack/prompts, inquirer, enquirer and `readline.question` all wait on a piped stdin. Guard every call: `if (!process.stdin.isTTY) fail('...', { code: 2, hint: 'pass --yes' })`. With clack, check `isCancel(value)` after each prompt and exit on Ctrl-C. |
| Ctrl-C | `process.once('SIGINT', () => { cleanup(); process.kill(process.pid, 'SIGINT') })`. Restore the cursor with `\x1b[?25h` in cleanup. |
| Config dirs | `process.env.XDG_CONFIG_HOME \|\| path.join(os.homedir(), '.config')`; on Windows `process.env.APPDATA`. The `env-paths` package does all platforms. |
| Speed | `await import('heavy-module')` inside the command that needs it, not at the top of the file. |

## Python

| Rule | Do this |
|---|---|
| argparse | Usage errors print to stderr and exit 2; `--help` prints to stdout and exits 0. Python 3.14 adds `ArgumentParser(suggest_on_error=True)` ("maybe you meant 'check'?") **(checked)** and coloured help that is off when piped and when NO_COLOR is set, even with FORCE_COLOR **(checked)**. |
| click | `UsageError` exits 2 on stderr; unknown options get "Did you mean --json?" **(checked)**, unknown commands get no suggestion **(checked)**: subclass `Group.resolve_command` and use `difflib.get_close_matches`. `click.echo`/`secho` drop colour when not writing to a terminal **(checked)**. `click.confirm` writes the question to **stdout** and, at end of input, prints `Aborted!` and exits 1 **(checked)**; on an open pipe it waits. Add `--yes` and check `sys.stdin.isatty()` first. |
| typer | Built on click, same rules. Unexpected exceptions print a large rich traceback by default; for end users set `typer.Typer(pretty_exceptions_enable=False)` and catch expected errors yourself. |
| rich | `Console(stderr=True)` for messages. Progress bars and status spinners are removed when not writing to a terminal. NO_COLOR beats FORCE_COLOR; `TERM=dumb` turns off colour and animation. |
| Exit code | `sys.exit(2)` for usage, `sys.exit(1)` for failures. `raise SystemExit(main())`. |
| Errors | Catch expected exceptions in `main()` and print `prog: error: ...` to `sys.stderr`. Let unexpected ones show a traceback only when `--verbose` or `DEBUG` is set. |
| TTY | `sys.stdout.isatty()`, `sys.stdin.isatty()`. |
| Ctrl-C | `except KeyboardInterrupt:` clean up, then on POSIX `signal.signal(signal.SIGINT, signal.SIG_DFL); os.kill(os.getpid(), signal.SIGINT)`; on Windows `sys.exit(130)`. click turns Ctrl-C into `Aborted!` and exit 1. |
| Config dirs | `platformdirs.user_config_dir("tool")`, or `os.environ.get("XDG_CONFIG_HOME", "~/.config")`. |
| Speed | Import heavy modules (pandas, requests, boto3) inside the command function. `python -X importtime tool.py --help` shows what is slow. |

## Go

| Rule | Do this |
|---|---|
| flag (stdlib) | `ExitOnError` exits 2 on a parse error and 0 for an undefined `-h`/`-help`. Usage goes to `flag.CommandLine.Output()`, which is **stderr** by default, even for `-h`: set a custom `flag.Usage` that writes help to stdout when help was asked for. No suggestions. |
| cobra | Help goes to stdout. Unknown commands get "Did you mean this?" (Levenshtein, `SuggestionsMinimumDistance` default 2). Set `Version` on the root to get `--version`. `Execute()` returns the error and your `main` decides the exit code: return 2 for flag and argument errors (wrap them with `cmd.SetFlagErrorFunc` and `Args` validators into a usage error type), 1 for the rest. Set `SilenceUsage: true` so a runtime error does not dump the whole usage. Use `RunE`, not `Run` plus `log.Fatal`. |
| TTY | `term.IsTerminal(int(os.Stdout.Fd()))` from `golang.org/x/term`, or `github.com/mattn/go-isatty`. |
| Colour | `github.com/fatih/color` turns off when NO_COLOR is set or stdout is not a terminal (`color.NoColor`). Check stderr separately if you colour it. |
| Ctrl-C | `ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)`; pass `ctx` down, clean up when `ctx.Done()`, then `stop()` and re-send the signal to yourself (or exit 130). |
| Config dirs | `os.UserConfigDir()`: `$XDG_CONFIG_HOME` or `~/.config` on Linux, `~/Library/Application Support` on macOS, `%AppData%` on Windows. |
| Errors | Print `fmt.Fprintf(os.Stderr, "tool: error: %v\nhint: %s\n", err, hint)`. Never `panic` for user errors. |

## Rust

| Rule | Do this |
|---|---|
| clap | Errors print to stderr and exit 2; `--help` and `--version` print to stdout and exit 0 (`Error::exit`). With the default `suggestions` feature, unknown subcommands and flags get "a similar ... exists". `#[command(version)]` adds `--version`. Colour follows `ColorChoice::Auto`. |
| TTY | `std::io::IsTerminal` (stable since 1.70): `std::io::stdout().is_terminal()`. |
| Colour | `anstream::stdout()` / `anstream::stderr()` strip styles when the stream is not a terminal or NO_COLOR is set, and honour CLICOLOR_FORCE. Use them with `anstyle` or `owo-colors`. |
| Progress | `indicatif` draws on stderr and hides itself when stderr is not a terminal. For CI, print your own line every few seconds when `!stderr().is_terminal()`. |
| Prompts | `dialoguer`: check `stdin().is_terminal()` first; otherwise require `--yes`. |
| Ctrl-C | `ctrlc::set_handler` sets an `AtomicBool`; the main loop checks it, cleans up and exits 130. `signal-hook` for SIGTERM and re-raising. |
| Exit code | Return `std::process::ExitCode` from `main`, or `std::process::exit(2)` after clap. A panic exits 101 with a backtrace hint: never `unwrap()` on user input, files or network results. |
| Errors | `anyhow`/`miette` for messages with context; print one line plus a help line, the chain only with `--verbose`. |
| Config dirs | `directories::ProjectDirs::from("", "", "tool").config_dir()`. |
