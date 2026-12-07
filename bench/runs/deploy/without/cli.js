#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');

const HELP = `shipit - deploy a local folder to a (simulated) server directory

Usage: node cli.js <command> [options]

Commands:
  deploy     Copy the source folder into a new release and make it current
  rollback   Make the previous release current again
  status     Show the current release and all releases
  prune      Delete old releases (keeps the newest N and the current one)

Options:
  --source <dir>   Folder to deploy (default: ".", or "source" in config)
  --target <dir>   Server directory (or "target" in config)
  --config <file>  Config file, JSON (default: ./shipit.json if present)
  --keep <n>       Releases to keep when pruning (default: 5)
  --dry-run        Prune: show what would be deleted
  --keep-going     (reserved) no effect
  -h, --help       Show this help

Config file example (shipit.json):
  { "source": "./dist", "target": "./server", "keep": 3, "ignore": ["node_modules", ".git"] }

Layout inside the target:
  releases/<id>/   one folder per release
  state.json       current and previous release ids
`;

function parseArgs(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') o.help = true;
    else if (a === '--dry-run') o.dryRun = true;
    else if (['--source', '--target', '--config', '--keep'].includes(a)) {
      if (i + 1 >= argv.length) fail(`Option ${a} needs a value.`);
      o[a.slice(2)] = argv[++i];
    } else if (a.startsWith('--') && a.includes('=')) {
      const [k, ...v] = a.slice(2).split('=');
      o[k] = v.join('=');
    } else if (a.startsWith('-')) fail(`Unknown option: ${a}\nRun with --help for usage.`);
    else o._.push(a);
  }
  return o;
}

function fail(msg) {
  console.error(`error: ${msg}`);
  process.exit(1);
}

function loadConfig(o) {
  let cfg = {};
  const file = o.config || (fs.existsSync('shipit.json') ? 'shipit.json' : null);
  if (file) {
    try {
      cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      fail(`Cannot read config ${file}: ${e.message}`);
    }
    cfg._dir = path.dirname(path.resolve(file));
  } else if (o.config) fail(`Config not found: ${o.config}`);
  const base = cfg._dir || process.cwd();
  const fromCfg = (v) => (v ? path.resolve(base, v) : null);
  const target = o.target ? path.resolve(o.target) : fromCfg(cfg.target);
  const source = o.source ? path.resolve(o.source) : fromCfg(cfg.source) || process.cwd();
  const keep = o.keep !== undefined ? Number(o.keep) : cfg.keep !== undefined ? Number(cfg.keep) : 5;
  if (!Number.isInteger(keep) || keep < 1) fail('--keep must be a whole number of 1 or more.');
  const ignore = Array.isArray(cfg.ignore) ? cfg.ignore : ['.git', 'node_modules'];
  return { target, source, keep, ignore };
}

const stateFile = (t) => path.join(t, 'state.json');
const relDir = (t) => path.join(t, 'releases');

function readState(t) {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(t), 'utf8'));
    return { current: s.current || null, previous: s.previous || null };
  } catch {
    return { current: null, previous: null };
  }
}
function writeState(t, s) {
  const tmp = stateFile(t) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
  fs.renameSync(tmp, stateFile(t));
}
function listReleases(t) {
  if (!fs.existsSync(relDir(t))) return [];
  return fs.readdirSync(relDir(t), { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^\d{8}-\d{6}(-\d+)?$/.test(d.name))
    .map((d) => d.name).sort();
}
function newId(t) {
  const d = new Date();
  const p = (n, l = 2) => String(n).padStart(l, '0');
  const base = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  const have = new Set(listReleases(t));
  let id = base, n = 1;
  while (have.has(id)) id = `${base}-${n++}`;
  return id;
}
// Order by time, then by suffix, so same-second releases sort correctly.
function sortIds(ids) {
  const key = (id) => { const [a, b, c] = id.split('-'); return a + b + String(c || 0).padStart(6, '0'); };
  return ids.slice().sort((x, y) => key(x).localeCompare(key(y)));
}

function walk(dir, ignore, root = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ignore.includes(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { out.push({ rel: path.relative(root, full), dir: true }); walk(full, ignore, root, out); }
    else if (e.isFile()) out.push({ rel: path.relative(root, full), size: fs.statSync(full).size });
  }
  return out;
}

const fmt = (b) => (b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1048576).toFixed(1)} MB`);

function needTarget(c) {
  if (!c.target) fail('No target given. Use --target <dir> or set "target" in a config file.');
}

function deploy(c) {
  needTarget(c);
  if (!fs.existsSync(c.source) || !fs.statSync(c.source).isDirectory()) fail(`Source folder not found: ${c.source}`);
  const rel = path.resolve(c.target);
  if (rel === c.source || rel.startsWith(c.source + path.sep)) {
    // Target inside source would copy itself; skip it by adding to ignore.
    c.ignore = c.ignore.concat(path.basename(rel));
  }
  fs.mkdirSync(relDir(c.target), { recursive: true });
  const items = walk(c.source, c.ignore);
  const files = items.filter((i) => !i.dir);
  if (!files.length) fail('Source folder has no files to deploy.');
  const total = files.reduce((s, f) => s + f.size, 0);
  const id = newId(c.target);
  const dest = path.join(relDir(c.target), id);
  console.log(`Deploying ${c.source}`);
  console.log(`      to ${dest}`);
  console.log(`${files.length} files, ${fmt(total)}`);
  const tty = process.stdout.isTTY;
  let done = 0, bytes = 0;
  try {
    fs.mkdirSync(dest, { recursive: true });
    for (const it of items) if (it.dir) fs.mkdirSync(path.join(dest, it.rel), { recursive: true });
    for (const f of files) {
      fs.copyFileSync(path.join(c.source, f.rel), path.join(dest, f.rel));
      done++; bytes += f.size;
      const pct = Math.round((bytes / (total || 1)) * 100);
      const bar = '#'.repeat(Math.round(pct / 5)).padEnd(20, '.');
      const line = `[${bar}] ${String(pct).padStart(3)}%  ${done}/${files.length}  ${f.rel}`;
      if (tty) process.stdout.write('\r\x1b[K' + line.slice(0, (process.stdout.columns || 100) - 1));
      else console.log(line);
    }
    if (tty) process.stdout.write('\r\x1b[K');
  } catch (e) {
    if (tty) process.stdout.write('\n');
    fs.rmSync(dest, { recursive: true, force: true });
    fail(`Deploy failed, partial release removed: ${e.message}`);
  }
  const st = readState(c.target);
  writeState(c.target, { current: id, previous: st.current });
  console.log(`Release ${id} is now live (${done} files).`);
  if (st.current) console.log(`Previous release: ${st.current}. Undo with: rollback`);
}

function rollback(c) {
  needTarget(c);
  const st = readState(c.target);
  const have = new Set(listReleases(c.target));
  if (!st.current) fail('Nothing is deployed yet.');
  let prev = st.previous;
  if (!prev || !have.has(prev)) {
    // fall back to the newest release older than current
    const older = sortIds([...have]).filter((r) => sortIds([r, st.current])[0] === r && r !== st.current);
    prev = older[older.length - 1];
  }
  if (!prev) fail('No previous release to roll back to.');
  // After a rollback, "previous" is the release we left, so rollback twice toggles.
  writeState(c.target, { current: prev, previous: st.current });
  console.log(`Rolled back: ${st.current} -> ${prev}`);
}

function status(c) {
  needTarget(c);
  const st = readState(c.target);
  const ids = sortIds(listReleases(c.target));
  console.log(`Target:   ${c.target}`);
  console.log(`Current:  ${st.current || '(none)'}`);
  console.log(`Previous: ${st.previous || '(none)'}`);
  console.log(`Releases: ${ids.length}`);
  for (const id of ids.slice().reverse()) {
    const d = path.join(relDir(c.target), id);
    const files = walk(d, []).filter((i) => !i.dir);
    const size = files.reduce((s, f) => s + f.size, 0);
    const tag = id === st.current ? '  <- current' : id === st.previous ? '  (previous)' : '';
    console.log(`  ${id}  ${String(files.length).padStart(4)} files  ${fmt(size).padStart(9)}${tag}`);
  }
}

function prune(c, o) {
  needTarget(c);
  const st = readState(c.target);
  const ids = sortIds(listReleases(c.target));
  const keepSet = new Set(ids.slice(-c.keep));
  if (st.current) keepSet.add(st.current);
  if (st.previous) keepSet.add(st.previous); // keep rollback possible
  const doomed = ids.filter((i) => !keepSet.has(i));
  if (!doomed.length) return console.log(`Nothing to prune (${ids.length} releases, keeping ${c.keep} plus current and previous).`);
  for (const id of doomed) {
    if (o.dryRun) console.log(`Would delete ${id}`);
    else { fs.rmSync(path.join(relDir(c.target), id), { recursive: true, force: true }); console.log(`Deleted ${id}`); }
  }
  console.log(o.dryRun ? `${doomed.length} release(s) would be deleted.` : `Pruned ${doomed.length} release(s); ${ids.length - doomed.length} remain.`);
}

function main() {
  const o = parseArgs(process.argv.slice(2));
  const cmd = o._[0];
  if (o.help || !cmd || cmd === 'help') { console.log(HELP); return; }
  const c = loadConfig(o);
  const cmds = { deploy: () => deploy(c), rollback: () => rollback(c), status: () => status(c), prune: () => prune(c, o) };
  if (!cmds[cmd]) fail(`Unknown command: ${cmd}\nRun with --help for usage.`);
  cmds[cmd]();
}

main();
