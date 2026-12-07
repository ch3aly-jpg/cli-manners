# The checker

```bash
npx github:ch3aly-jpg/cli-manners check -- node ./cli.js
npx github:ch3aly-jpg/cli-manners check -- python tool.py
npx github:ch3aly-jpg/cli-manners check --json -- ./mytool > report.json
node skills/cli-manners/assets/cli-manners.js check -- ./mytool      # the copy inside the skill, offline
```

The checker runs the target about 20 times with pipes for stdin, stdout and stderr, never a TTY. Each run happens in a temporary working folder, with `HOME`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA` and `XDG_*` pointed at a temporary folder. It reads commands and flags from the tool's own `--help`. It exits 1 when any check fails, so it can gate CI, and it passes its own checks (`npm run check:self`).

It still runs the tool's real commands. Only point it at tools you trust, and not at tools that change things outside their own data files.

## The 18 checks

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

Checks that do not apply to a tool are skipped: no subcommands, no destructive command, or a converter that reads stdin by design.
