# Sources, and where they disagree

Each rule in `SKILL.md` comes from one or more of these. Where sources disagree, the choice made is stated with the reason.

## Primary sources

- **Command Line Interface Guidelines** (Aanand Prasad, Ben Firshman, Carl Tashian, Eva Parish), https://clig.dev. stdout for output and stderr for messages; zero on success; full help on `-h`/`--help`; lead help with examples; disable colour when not a TTY, when `NO_COLOR` is set, when `TERM=dumb`, or with `--no-color`; no animations when not a TTY; "Print something to the user in <100ms"; suggest corrections but do not run them; prompts only when stdin is a TTY, `--no-input`; confirm dangerous actions, `-n`/`--dry-run`, `--force`, type the name for severe ones; Ctrl-C exits fast with a bounded cleanup and a second Ctrl-C skips it; config precedence flags > env > project > user > system; XDG; `--json`, `--plain`, `-q`; secrets never in flags.
- **POSIX.1-2024, Base Definitions, Chapter 12 "Utility Conventions"**, https://pubs.opengroup.org/onlinepubs/9799919799/basedefs/V1_chap12.html. Guideline 3 (single-character options), 5 (grouping), 9 (options before operands), 10 (`--` ends options), 13 (`-` means stdin/stdout).
- **GNU Coding Standards**, "--help" and "--version", https://www.gnu.org/prep/standards/html_node/_002d_002dhelp.html and https://www.gnu.org/prep/standards/html_node/_002d_002dversion.html. Both print to standard output, exit successfully, and ignore other options. The first line of `--version` is `name version` with the version after the last space.
- **NO_COLOR**, https://no-color.org. When `NO_COLOR` is present and not empty, regardless of its value, no ANSI colour. User config and command-line flags may override it.
- **FORCE_COLOR**, https://force-color.org. When present and not empty, force ANSI colour. The page does not define numeric levels or precedence over NO_COLOR.
- **CLICOLOR / CLICOLOR_FORCE**, https://bixense.com/clicolors/. NO_COLOR first, then CLICOLOR_FORCE forces colour, then CLICOLOR means "colour if a TTY". Empty variables count as unset.
- **sysexits(3)**, FreeBSD manual, https://man.freebsd.org/cgi/man.cgi?query=sysexits&sektion=3. Codes 64 (`EX_USAGE`) to 78 (`EX_CONFIG`). The page states the interface is deprecated and its use discouraged.
- **Proper handling of SIGINT/SIGQUIT** (Martin Cracauer), https://www.cons.org/cracauer/sigint.html. A program that catches SIGINT must clean up, reset the handler and kill itself with SIGINT, so a calling shell sees the signal and stops the script. An exit code cannot fake this.
- **XDG Base Directory Specification**, https://specifications.freedesktop.org/basedir/latest/. Defaults `~/.config`, `~/.local/share`, `~/.local/state`, `~/.cache`; relative paths in these variables are invalid and must be ignored.
- **12 Factor CLI Apps** (Jeff Dickey, 2018), https://medium.com/@jdxcode/12-factor-cli-apps-dd3c227a0e46. Great help, prefer flags to args, `--version`, stdout for output and stderr for messages, actionable errors, fancy output only on a TTY, prompt only on a TTY, tables that grep, be fast, XDG config.
- **Heroku CLI Style Guide**, https://devcenter.heroku.com/articles/cli-style-guide. Action progress goes to stderr; spinners only on a TTY; red and yellow reserved for errors and warnings; `--json`; one record per row; do not change stdout of a released command; every prompt has a flag.
- **Command Line Applications in Rust**, https://rust-cli.github.io/book/. Signals chapter (ctrlc, signal-hook; a second Ctrl-C quits at once) and exit codes chapter.
- Library documentation: argparse, click (exceptions and exit codes), typer, rich (Console: terminal detection, `NO_COLOR`, `FORCE_COLOR`, `TERM=dumb`, animations removed when not a terminal), cobra user guide (suggestions with minimum distance 2, `Version`), clap `Error::exit` (stderr errors exit 2, others stdout exit 0), commander README, Node.js `tty` and `util` docs.

## Disagreements and the choice made

| Question | Sources | Choice |
|---|---|---|
| Usage-error exit code | argparse, click, clap, Go `flag`: 2. commander and yargs: 1. sysexits: 64. clig.dev: "non-zero". | **2.** It is the most common value across languages and lets a script tell "you called me wrong" from "it failed". Accept 64 where a tool already uses sysexits. |
| sysexits for everything | Rust CLI book recommends the `exitcode` crate; FreeBSD marks sysexits deprecated. | 0 / 1 / 2, plus documented specific codes only when a caller needs them. |
| NO_COLOR and FORCE_COLOR both set | rich, CLICOLOR spec, Python 3.14 (checked): NO_COLOR wins. Node.js (checked) and the force-color.org sample code: FORCE_COLOR wins. | **NO_COLOR wins.** It is a person's explicit opt-out; FORCE_COLOR is usually set globally by CI. Flags beat both, as no-color.org allows. |
| Help on stdout or stderr | GNU, clig.dev, clap, cobra, click, argparse: stdout. Go `flag`: stderr. | **stdout** when asked for, exit 0. Short usage after a usage error goes to stderr with exit 2. |
| `-v` | Some tools use it for version, many for verbose. clig.dev: avoid `-v` for version if it could mean verbose. | `--version` always; `-V` (commander) or no short form. |
| Ctrl-C exit | Cracauer: re-raise SIGINT. click: `Aborted!` and exit 1. Many tools: exit 130. | Re-raise SIGINT on POSIX (the shell shows 130); exit 130 on Windows. |
| Typo correction | clig.dev: suggest, ask before running. Some shells and git (`help.autocorrect`) can run the correction. | Suggest only. Never run a guessed command. |
| Distance threshold | cobra: Levenshtein <= 2. click: difflib ratio. | Damerau-Levenshtein <= 1 for words of up to 4 letters, <= 2 up to 8, <= 3 beyond; a unique 3+ letter prefix also counts. Short words get a tighter limit so `rm` never suggests `ls`. |
| CI detection | picocolors turns colour on when `CI` is set; ora turns animation off in CI. | Colour follows the TTY and the colour variables, not `CI`. Animation needs a TTY. `CI` only lowers progress frequency. |

## Numbers and where they come from

| Number | Source |
|---|---|
| First output within 100 ms | clig.dev, "Responsiveness is more important than speed". The checker warns above 250 ms and fails above 1 s to allow for interpreter start-up (Node prints help in about 50-100 ms on a typical machine). |
| Spinner frame every 80 ms | cli-spinners `dots` interval (80 ms), used by ora. |
| Non-TTY progress line at most every 5 s | Chosen so a 10-minute job writes about 120 lines. No source gives a number; clig.dev and rich only say "no animations". |
| Edit distance 2 | cobra `SuggestionsMinimumDistance` default. |
| 80 columns for help | Heroku style guide (descriptions fit in 80 columns); the traditional terminal width. |
