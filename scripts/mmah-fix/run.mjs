// Review loop: picks characters whose root segmentation is automatic and uncertain, asks `codex exec` for the
// correct segmentation, validates each answer and records it in work/mmah-fix/results.jsonl. Resumable: characters
// with a recorded result are skipped.
//   node scripts/mmah-fix/run.mjs --approx 35 --none 15 --concurrency 4 [--model m] [--chars 辩胁]
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, appendFileSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { loadWubi, loadChars } from '../lib/load.mjs'
import { WORK, checkSegments, sameSeg } from './common.mjs'
import { pack, typeMismatches } from './pack.mjs'

const args = process.argv.slice(2)
const opt = (k, d) => {
  const i = args.indexOf(`--${k}`)
  return i >= 0 ? args[i + 1] : d
}
const nApprox = Number(opt('approx', 35))
const nNone = Number(opt('none', 15))
const conc = Number(opt('concurrency', 4))
const model = opt('model', null)
const timeoutMs = Number(opt('timeout', 600)) * 1000

mkdirSync(WORK, { recursive: true })
const RESULTS = join(WORK, 'results.jsonl')
const done = new Set(
  existsSync(RESULTS) ? readFileSync(RESULTS, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).char) : [],
)

function selectQueue() {
  const explicit = opt('chars', null)
  if (explicit) return [...explicit]
  const wubi = loadWubi()
  const chars = loadChars()
  const approx = [], none = []
  for (const f of readdirSync('public/data/c'))
    for (const [ch, r] of Object.entries(JSON.parse(readFileSync(join('public/data/c', f), 'utf8')))) {
      // hand-made segments (wubi.segments) are trusted; only automatic results are reviewed
      // characters without a root list (empty units in data-wubi-v86.tsv) need roots first, not segmentation
      if (r.t !== 0 || !r.s || !r.r?.length || wubi.get(ch)?.segments) continue
      if (r.q === 'approx') approx.push(ch)
      else if (!r.q) none.push(ch)
    }
  const fq = (c) => chars.get(c)?.freq ?? 0
  const byFreq = (a, b) => fq(b) - fq(a)
  return [...approx.sort(byFreq).slice(0, nApprox), ...none.sort(byFreq).slice(0, nNone)]
}

function runCodex(dir) {
  return new Promise((res) => {
    const out = resolve(dir, 'answer.json')
    const a = ['exec', '--ephemeral', '--skip-git-repo-check', '-s', 'read-only', '-C', resolve(dir),
      '--output-schema', resolve('scripts/mmah-fix/schema.json'), '-o', out, '-i', resolve(dir, 'task.png')]
    if (model) a.push('-m', model)
    a.push('-')
    const t0 = Date.now()
    // codex is an npm .cmd shim on Windows
    const p = spawn('codex', a, { shell: process.platform === 'win32', stdio: ['pipe', 'pipe', 'pipe'] })
    let log = ''
    p.stdout.on('data', (d) => (log += d))
    p.stderr.on('data', (d) => (log += d))
    const timer = setTimeout(() => p.kill(), timeoutMs)
    p.stdin.end(readFileSync(join(dir, 'prompt.md')))
    p.on('close', (code) => {
      clearTimeout(timer)
      writeFileSync(join(dir, 'codex.log'), log)
      let answer = null
      try {
        answer = JSON.parse(readFileSync(out, 'utf8'))
      } catch {}
      res({ code, answer, secs: Math.round((Date.now() - t0) / 1000) })
    })
  })
}

async function work(ch) {
  const t = await pack(ch)
  let r = await runCodex(t.dir)
  // upstream 503s come in bursts: back off and retry before giving up on the character
  for (let k = 1; !r.answer && k <= 2; k++) {
    await new Promise((s) => setTimeout(s, 60000 * k))
    r = await runCodex(t.dir)
  }
  let errs = r.answer ? checkSegments(r.answer.segments, t.nRoots, t.nStrokes) : ['no answer']
  // one retry with the validation errors appended
  if (errs.length && r.answer) {
    const prompt = readFileSync(join(t.dir, 'prompt.md'), 'utf8')
    writeFileSync(join(t.dir, 'prompt.md'), `${prompt}\n## 上一次回答未通过校验，请改正\n上一次 segments：${JSON.stringify(r.answer.segments)}\n问题：${errs.join('；')}\n`)
    r = await runCodex(t.dir)
    errs = r.answer ? checkSegments(r.answer.segments, t.nRoots, t.nStrokes) : ['no answer']
  }
  const a = r.answer
  // API / transport failures are not recorded, so the next run retries them
  if (!a) throw new Error(`no answer (exit ${r.code}); see ${join(t.dir, 'codex.log')}`)
  const result = {
    char: ch,
    before: t.rec.seg ?? null,
    quality: t.rec.q ?? null,
    verdict: a?.verdict ?? null,
    after: a?.segments ?? null,
    changed: a ? !sameSeg(a.segments, t.rec.seg) : null,
    data_issue: a?.data_issue ?? null,
    note: a?.note ?? null,
    valid: !errs.length,
    // roots whose stroke types fit none of their known sequences: needs a human look before merging
    typeMismatch: typeMismatches(ch, a.segments),
    errors: errs,
    secs: r.secs,
    exit: r.code,
  }
  // a "current_ok" that differs from the current segmentation is self-contradictory
  if (a?.verdict === 'current_ok' && result.changed) result.errors.push('verdict current_ok but segments changed')
  appendFileSync(RESULTS, JSON.stringify(result) + '\n')
  return result
}

const queue = selectQueue().filter((c) => !done.has(c))
console.log(`queue ${queue.length} (skipping ${done.size} done), concurrency ${conc}`)
let next = 0
await Promise.all(
  Array.from({ length: conc }, async () => {
    while (next < queue.length) {
      const ch = queue[next++]
      try {
        const r = await work(ch)
        console.log(`${ch} ${r.verdict ?? 'FAIL'}${r.changed ? ' (changed)' : ''} ${r.valid ? '' : 'INVALID ' + r.errors.join('; ')} ${r.secs}s`)
      } catch (e) {
        console.log(`${ch} ERROR ${e.message}`)
      }
    }
  }),
)
