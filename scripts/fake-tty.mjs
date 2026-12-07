// Preload used only by scripts/record-demo.js: makes the real example CLIs believe they are
// in an interactive terminal, so the demo can record what a person at a terminal sees.
//   node --import ./scripts/fake-tty.mjs examples/todo-after/cli.js ...
// FAKE_TTY=out    stdout and stderr are terminals (stdin is not)
// FAKE_TTY=all    stdin too; key presses arrive as raw bytes, as in raw mode
for (const s of [process.stdout, process.stderr]) {
  s.isTTY = true
  s.columns = 64
  s.rows = 20
  s.getColorDepth = () => 8
  s.hasColors = () => true
  s.cursorTo = (x, y, cb) => { s.write(`\x1b[${(x ?? 0) + 1}G`); cb?.(); return true }
  s.moveCursor = (dx, dy, cb) => { cb?.(); return true }
  s.clearLine = (dir, cb) => { s.write('\x1b[2K'); cb?.(); return true }
  s.clearScreenDown = (cb) => { cb?.(); return true }
}
if (process.env.FAKE_TTY === 'all') {
  process.stdin.isTTY = true
  process.stdin.setRawMode = function () { return this }
}
