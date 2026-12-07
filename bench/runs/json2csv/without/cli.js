#!/usr/bin/env node
'use strict';
const fs = require('fs');

const USAGE = `Usage: node cli.js [input.json] [-o output.csv] [-d delimiter]

Converts a JSON array of objects to CSV. Nested objects become dotted columns.
Reads stdin if no input file (or "-") is given; writes stdout unless -o is set.

Options:
  -o, --output <file>     Write CSV to file
  -d, --delimiter <char>  Field delimiter (default ",")
  -h, --help              Show this help
`;

function flatten(value, prefix, out) {
  if (value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date)) {
    const keys = Object.keys(value);
    if (keys.length === 0 && prefix) { out[prefix] = ''; return out; }
    for (const k of keys) flatten(value[k], prefix ? prefix + '.' + k : k, out);
  } else {
    out[prefix] = value;
  }
  return out;
}

function cell(v, delim) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') v = JSON.stringify(v);
  const s = String(v);
  return (s.includes(delim) || /["\r\n]/.test(s)) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function toCsv(data, delim) {
  if (!Array.isArray(data)) {
    if (data && typeof data === 'object') data = [data];
    else throw new Error('Input JSON must be an array of objects.');
  }
  const rows = data.map((r) => {
    if (r === null || typeof r !== 'object' || Array.isArray(r)) return { value: r };
    return flatten(r, '', {});
  });
  const cols = [];
  const seen = new Set();
  for (const r of rows) for (const k of Object.keys(r)) if (!seen.has(k)) { seen.add(k); cols.push(k); }
  const lines = [cols.map((c) => cell(c, delim)).join(delim)];
  for (const r of rows) lines.push(cols.map((c) => cell(r[c], delim)).join(delim));
  return lines.join('\n') + '\n';
}

function main() {
  const args = process.argv.slice(2);
  let input = null, output = null, delim = ',';
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-h' || a === '--help') { process.stdout.write(USAGE); return; }
    else if (a === '-o' || a === '--output') output = args[++i];
    else if (a === '-d' || a === '--delimiter') delim = args[++i] === '\\t' ? '\t' : args[i];
    else if (a !== '-' && a.startsWith('-')) { console.error('Unknown option: ' + a + '\n' + USAGE); process.exit(2); }
    else input = a;
  }
  if (output === undefined || delim === undefined || delim === '') {
    console.error('Missing option value.\n' + USAGE); process.exit(2);
  }
  let text;
  try {
    if (input && input !== '-') text = fs.readFileSync(input, 'utf8');
    else {
      if (process.stdin.isTTY) { console.error(USAGE); process.exit(2); }
      text = fs.readFileSync(0, 'utf8');
    }
    text = text.replace(/^﻿/, '');
    const csv = toCsv(JSON.parse(text), delim);
    if (output) fs.writeFileSync(output, csv); else process.stdout.write(csv);
  } catch (e) {
    console.error('Error: ' + e.message);
    process.exit(1);
  }
}

main();
