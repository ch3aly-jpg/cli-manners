#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const HELP = `Usage: node cli.js [directory] [options]

Bulk-rename the files in a directory. Dry run by default; use --apply to rename.

Options:
  -f, --find <text>       Text to find in file names
  -r, --replace <text>    Replacement text (default: empty)
  -e, --regex             Treat --find as a regular expression
  -i, --ignore-case       Case-insensitive find
  -g, --first-only        Replace only the first match (default: all matches)
  -l, --lowercase         Lowercase the names
  -k, --kebab-case        Convert names to kebab-case
      --ext               Include the extension when matching and changing case
                          (default: the extension is left unchanged)
  -R, --recursive         Include files in sub-directories
  -d, --dirs              Also rename directories
  -a, --apply             Actually rename (default is a dry run)
  -h, --help              Show this help

Order of operations: find/replace, then kebab-case, then lowercase.
Regex replacements may use $1, $&, $<name>.

Examples:
  node cli.js photos -f "IMG_" -r "holiday-" --apply
  node cli.js . -e -f "\\s+" -r "_" --apply
  node cli.js . --kebab-case
`;

function parseArgs(argv) {
  const o = { dir: '.', find: null, replace: '', regex: false, ignoreCase: false,
    firstOnly: false, lower: false, kebab: false, ext: false, recursive: false,
    dirs: false, apply: false };
  const need = (i, name) => {
    if (i + 1 >= argv.length) throw new Error(`Option ${name} needs a value`);
    return argv[i + 1];
  };
  let dirSet = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case '-f': case '--find': o.find = need(i, a); i++; break;
      case '-r': case '--replace': o.replace = need(i, a); i++; break;
      case '-e': case '--regex': o.regex = true; break;
      case '-i': case '--ignore-case': o.ignoreCase = true; break;
      case '-g': case '--first-only': o.firstOnly = true; break;
      case '-l': case '--lowercase': o.lower = true; break;
      case '-k': case '--kebab-case': o.kebab = true; break;
      case '--ext': o.ext = true; break;
      case '-R': case '--recursive': o.recursive = true; break;
      case '-d': case '--dirs': o.dirs = true; break;
      case '-a': case '--apply': o.apply = true; break;
      case '-h': case '--help': o.help = true; break;
      default:
        if (a.startsWith('--find=')) o.find = a.slice(7);
        else if (a.startsWith('--replace=')) o.replace = a.slice(10);
        else if (a.startsWith('-') && a !== '-') throw new Error(`Unknown option: ${a}`);
        else if (dirSet) throw new Error(`Unexpected argument: ${a}`);
        else { o.dir = a; dirSet = true; }
    }
  }
  return o;
}

function kebab(s) {
  return s
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
    .replace(/[\s_.]+/g, '-')
    .replace(/[^\p{L}\p{N}-]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
}

function makeTransform(o) {
  let re = null;
  if (o.find !== null && o.find !== '') {
    const src = o.regex ? o.find : o.find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    let flags = o.firstOnly ? '' : 'g';
    if (o.ignoreCase) flags += 'i';
    re = new RegExp(src, flags);
  }
  const lit = !o.regex;
  return (name) => {
    let ext = '';
    let base = name;
    if (!o.ext) {
      const ext0 = path.extname(name);
      if (ext0 && ext0 !== name) { ext = ext0; base = name.slice(0, -ext0.length); }
    }
    if (re) base = base.replace(re, lit ? () => o.replace : o.replace);
    if (o.kebab) base = kebab(base);
    if (o.lower) base = base.toLowerCase();
    return base + ext;
  };
}

function collect(dir, o, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (o.recursive) collect(full, o, out);
      if (o.dirs) out.push({ dir, name: e.name, isDir: true, depth: full.split(path.sep).length });
    } else {
      out.push({ dir, name: e.name, isDir: false, depth: full.split(path.sep).length });
    }
  }
}

function main() {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) {
    console.error(e.message + '\n'); console.error(HELP); process.exit(2);
  }
  if (o.help) { console.log(HELP); return; }
  if (o.find === null && !o.lower && !o.kebab) {
    console.error('Nothing to do: give --find, --lowercase or --kebab-case.\n');
    console.error(HELP); process.exit(2);
  }
  let transform;
  try { transform = makeTransform(o); } catch (e) {
    console.error('Invalid pattern: ' + e.message); process.exit(2);
  }
  if (!fs.existsSync(o.dir) || !fs.statSync(o.dir).isDirectory()) {
    console.error(`Not a directory: ${o.dir}`); process.exit(2);
  }

  const items = [];
  collect(path.resolve(o.dir), o, items);
  // Deepest first so renaming directories does not break child paths.
  items.sort((a, b) => b.depth - a.depth);

  const plan = [];
  const errors = [];
  const targets = new Set(items.map((i) => path.join(i.dir, i.name).toLowerCase()));
  const claimed = new Set();
  for (const it of items) {
    const next = transform(it.name);
    if (next === it.name) continue;
    if (!next || next === '.' || next === '..' || /[\\/]/.test(next) || /[<>:"|?*\x00-\x1f]/.test(next)) {
      errors.push(`${it.name}: invalid result "${next}"`); continue;
    }
    const from = path.join(it.dir, it.name);
    const to = path.join(it.dir, next);
    const key = to.toLowerCase();
    const caseOnly = from.toLowerCase() === key;
    if (claimed.has(key) || (!caseOnly && targets.has(key))) {
      errors.push(`${from}: target already exists or collides: ${next}`); continue;
    }
    claimed.add(key);
    plan.push({ from, to, caseOnly });
  }

  for (const p of plan) console.log(`${path.relative(process.cwd(), p.from) || p.from}  ->  ${path.basename(p.to)}`);
  for (const e of errors) console.error('SKIPPED ' + e);
  console.log(`\n${plan.length} to rename, ${items.length - plan.length - errors.length} unchanged, ${errors.length} skipped.`);

  if (!o.apply) {
    if (plan.length) console.log('Dry run. Add --apply to rename.');
    process.exit(errors.length ? 1 : 0);
  }
  let done = 0;
  for (const p of plan) {
    try {
      if (p.caseOnly) {
        const tmp = p.from + '.tmp-' + process.pid;
        fs.renameSync(p.from, tmp); fs.renameSync(tmp, p.to);
      } else {
        fs.renameSync(p.from, p.to);
      }
      done++;
    } catch (e) { console.error(`FAILED ${p.from}: ${e.message}`); errors.push(p.from); }
  }
  console.log(`Renamed ${done} file(s).`);
  process.exit(errors.length ? 1 : 0);
}

main();
