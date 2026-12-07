// Copies the library and the checker into the skill folder, so an agent that installs only
// the skill can use the helpers and run the checker offline:
//   node <skill>/assets/cli-manners.js check -- node ./cli.js
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
const at = (p) => new URL(p, import.meta.url)
copyFileSync(at('../src/manners.js'), at('../skills/cli-manners/assets/manners.js'))
copyFileSync(at('../src/check.js'), at('../skills/cli-manners/assets/check.js'))
const bin = readFileSync(at('../bin/cli-manners.js'), 'utf8').replaceAll("'../src/", "'./")
writeFileSync(at('../skills/cli-manners/assets/cli-manners.js'), bin)
console.log('skills/cli-manners/assets updated: manners.js, check.js, cli-manners.js')
