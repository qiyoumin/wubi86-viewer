// Second-opinion pass: a different model checks each segmentation the first pass settled on (Codex's change, or
// the automatic one it confirmed) and records agree/disagree in work/mmah-fix/verify.jsonl. Resumable.
//   node scripts/mmah-fix/verify.mjs --model gpt-6.2-astra --effort high --concurrency 3
// or, through an OpenAI-compatible chat completions endpoint instead of the codex CLI:
//   node scripts/mmah-fix/verify.mjs --base-url https://ai.abc.red/v1 --key-env ABCRED_API_KEY --model gemini-4-neon
import { spawn, execSync } from 'node:child_process'
import { existsSync, readFileSync, appendFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { WORK, checkSegments, sameSeg } from './common.mjs'
import { pack, typeMismatches } from './pack.mjs'

const args = process.argv.slice(2)
const opt = (k, d) => {
  const i = args.indexOf(`--${k}`)
  return i >= 0 ? args[i + 1] : d
}
const model = opt('model', 'gpt-6.2-astra')
const effort = opt('effort', 'high')
const conc = Number(opt('concurrency', 3))
const timeoutMs = Number(opt('timeout', 900)) * 1000
const baseUrl = opt('base-url', null)
const keyEnv = opt('key-env', 'OPENAI_API_KEY')
// a user-level variable set after this shell started is only in the registry (Windows)
function apiKey() {
  if (process.env[keyEnv]) return process.env[keyEnv]
  if (process.platform !== 'win32') return ''
  try {
    return execSync(`reg query HKCU\\Environment /v ${keyEnv}`, { encoding: 'utf8' }).match(/REG_\w+\s+(\S+)/)?.[1] ?? ''
  } catch {
    return ''
  }
}
const key = baseUrl ? apiKey() : ''
if (baseUrl && !key) throw new Error(`${keyEnv} is not set`)

const OUT = join(WORK, opt('out', 'verify.jsonl'))
const done = new Set(existsSync(OUT) ? readFileSync(OUT, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).char) : [])
const results = readFileSync(join(WORK, 'results.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))

const SCHEMA = resolve('scripts/mmah-fix/verify-schema.json')
writeFileSync(
  SCHEMA,
  JSON.stringify({
    type: 'object',
    additionalProperties: false,
    required: ['verdict', 'segments', 'note'],
    properties: {
      verdict: { type: 'string', enum: ['agree', 'disagree'] },
      segments: { type: 'array', items: { type: 'array', items: { type: 'integer' } } },
      note: { type: 'string' },
    },
  }, null, 2) + '\n',
)

function runCodex(dir) {
  return new Promise((res) => {
    const out = resolve(dir, 'answer.json')
    const a = ['exec', '--ephemeral', '--skip-git-repo-check', '-s', 'read-only', '-C', resolve(dir), '-m', model,
      '-c', `model_reasoning_effort="${effort}"`, '--output-schema', SCHEMA, '-o', out, '-i', resolve(dir, 'task.png'), '-']
    const t0 = Date.now()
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

const API_FORMAT = `
## 输出格式
只输出一个 JSON 对象，不要代码块，不要其他文字：
{"verdict": "agree" 或 "disagree", "segments": [[笔画序号...], ...], "note": "一句话依据"}
`
// first {...} in the reply, tolerating code fences and surrounding prose
function parseAnswer(text) {
  const a = text.indexOf('{'), b = text.lastIndexOf('}')
  if (a < 0 || b < a) return null
  try {
    const j = JSON.parse(text.slice(a, b + 1))
    const ok = ['agree', 'disagree'].includes(j.verdict) && Array.isArray(j.segments) && j.segments.every(Array.isArray)
    return ok ? { verdict: j.verdict, segments: j.segments, note: String(j.note ?? '') } : null
  } catch {
    return null
  }
}

async function runApi(dir) {
  const t0 = Date.now()
  const img = readFileSync(join(dir, 'task.png')).toString('base64')
  const body = {
    model,
    reasoning_effort: effort,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: readFileSync(join(dir, 'prompt.md'), 'utf8') + API_FORMAT },
          { type: 'image_url', image_url: { url: `data:image/png;base64,${img}` } },
        ],
      },
    ],
  }
  let log = '', code = 0, answer = null
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
    code = res.status
    log = await res.text()
    if (res.ok) answer = parseAnswer(JSON.parse(log).choices?.[0]?.message?.content ?? '')
  } catch (e) {
    log += `\n${e}`
    code = -1
  }
  writeFileSync(join(dir, 'api.log'), `${code}\n${log}`)
  return { code, answer, secs: Math.round((Date.now() - t0) / 1000) }
}
const ask = (dir) => (baseUrl ? runApi(dir) : runCodex(dir))

async function work(r) {
  const proposed = r.changed ? r.after : r.before
  const dir = join(WORK, 'verify', r.char)
  const t = await pack(r.char, { seg: proposed, dir })
  const mism = typeMismatches(r.char, proposed)
  const prompt = `你在复核五笔 86 字根和 Make Me a Hanzi 笔画的对应关系。另一位校对者已给出一个拆分，请独立检查它是否完全正确。只做判断并按 JSON schema 输出，不要修改任何文件。

${t.facts}
## 待复核的拆分
${proposed.map((idx, i) => `#${i}=[${idx.join(',')}]`).join('  ')}
${r.note ? `校对者的说明：${r.note}\n` : ''}${mism.length ? `自动检查发现这些字根分到的笔画类型与该字根在其他字中的常见序列不一致（可能是字根变形，也可能是分错）：${mism.join('；')}\n` : ''}
## 图片说明
附图左侧是 Make Me a Hanzi 的原始笔画，数字标在每笔的起笔处；右侧按待复核的拆分着色（颜色对应下方字根框，灰色为未分配）；下方是各字根字形，#序号 后是码元。

## 任务
逐个字根核对：它的笔画是否全部且只包含图中属于该字根的笔画。字根可以变形（末笔横变提、捺变点、末笔变撇等），也可以被穿插而分到不连续的笔画。${t.nRoots === 4 ? '五笔只取第一、二、三和最后一个字根，中间未取码字根的笔画应留空（灰色）。' : ''}
- verdict = "agree"：拆分完全正确，segments 原样抄写待复核的拆分。
- verdict = "disagree"：有任何一笔分错、漏分或多分，segments 给出你认为正确的拆分。
- note：一句话说明依据；disagree 时指出哪一笔错了。

segments 长度必须等于字根数（${t.nRoots}）。${t.nRoots < 4 ? `必须覆盖全部 ${t.nStrokes} 画且不重复。` : '不能重复。'}
`
  writeFileSync(join(dir, 'prompt.md'), prompt)
  let c = await ask(dir)
  // the upstream drops out for minutes at a time: back off 1, 2, 4, 8, 10 minutes
  // empty API replies are retried right away; codex CLI failures are upstream outages
  for (let k = 1; !c.answer && k <= (baseUrl ? 6 : 5); k++) {
    const wait = baseUrl ? (c.code === 200 ? 3000 : Math.min(300000, 15000 * 2 ** (k - 1))) : Math.min(600000, 60000 * 2 ** (k - 1))
    await new Promise((s) => setTimeout(s, wait))
    c = await ask(dir)
  }
  const a = c.answer
  if (!a) throw new Error(`no answer (exit ${c.code}); see ${join(dir, baseUrl ? 'api.log' : 'codex.log')}`)
  const errs = checkSegments(a.segments, t.nRoots, t.nStrokes)
  const rec = {
    char: r.char,
    proposed,
    verdict: a.verdict,
    // an "agree" that rewrites the segments is self-contradictory and counts as disagree
    agree: a.verdict === 'agree' && sameSeg(a.segments, proposed),
    alt: a.verdict === 'disagree' && !errs.length ? a.segments : null,
    note: a.note,
    errors: errs,
    model,
    effort,
    secs: c.secs,
  }
  appendFileSync(OUT, JSON.stringify(rec) + '\n')
  return rec
}

const only = opt('chars', null)
const queue = results.filter((r) => (!only || only.includes(r.char)) && !done.has(r.char) && r.valid && (r.changed ? r.after : r.before))
console.log(`verify queue ${queue.length} (skipping ${done.size} done), ${model} ${effort}, concurrency ${conc}`)
let next = 0
await Promise.all(
  Array.from({ length: conc }, async () => {
    while (next < queue.length) {
      const r = queue[next++]
      try {
        const v = await work(r)
        console.log(`${r.char} ${v.agree ? 'agree' : 'DISAGREE'} ${v.secs}s ${v.agree ? '' : v.note}`)
      } catch (e) {
        console.log(`${r.char} ERROR ${e.message}`)
      }
    }
  }),
)
