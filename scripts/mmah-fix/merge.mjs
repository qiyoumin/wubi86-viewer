// Writes data-src/seg-overrides.tsv from the segmentations both passes agree on (results.jsonl + verify.jsonl).
// Characters the second model disagreed with keep their automatic segmentation.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { WORK } from './common.mjs'

const read = (f) => readFileSync(join(WORK, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
const verify = new Map(read('verify.jsonl').map((v) => [v.char, v]))

// [0,1,2,5] -> "0-2,5"
const fmt = (idx) => {
  const s = [...idx].sort((a, b) => a - b)
  const out = []
  for (let i = 0; i < s.length; ) {
    let j = i
    while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++
    out.push(j - i >= 2 ? `${s[i]}-${s[j]}` : s.slice(i, j + 1).join(','))
    i = j + 1
  }
  return out.join(',')
}
const clean = (s) => String(s ?? '').replace(/[\t\r\n]+/g, ' ')

const rows = []
for (const r of read('results.jsonl')) {
  const v = verify.get(r.char)
  if (!v?.agree) continue
  rows.push([r.char, v.proposed.map(fmt).join('/'), clean(r.note)])
}
rows.sort((a, b) => a[0].codePointAt(0) - b[0].codePointAt(0))
writeFileSync('data-src/seg-overrides.tsv', ['char\tsegments\tnote', ...rows.map((r) => r.join('\t'))].join('\n') + '\n')
console.log(`seg-overrides.tsv: ${rows.length} rows (${verify.size} verified)`)
