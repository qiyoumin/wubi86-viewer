// Builds one review task per character: work/mmah-fix/tasks/<char>/{task.svg,task.png,prompt.md}.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { loadWubi, loadChars, loadHanziWriter } from '../lib/load.mjs'
import { buildRootModel, rootUnitsOf } from '../lib/roots.mjs'
import { buildStrokeClassifier } from '../lib/strokes.mjs'
import { WORK, TYPE_NAMES, charRec, medians, rootLabel, taskSvg } from './common.mjs'

let ctx = null
function context() {
  if (ctx) return ctx
  const wubi = loadWubi()
  const chars = loadChars()
  ctx = { wubi, chars, model: buildRootModel(wubi, chars), classify: null }
  return ctx
}
// the kNN classifier is slow to build; only needed when data-chars' stroke count disagrees with hanzi-writer
function classifier() {
  const c = context()
  c.classify ??= buildStrokeClassifier(c.chars, loadHanziWriter)
  return c.classify
}

export const taskDir = (ch) => join(WORK, 'tasks', ch)

// opts.seg / opts.dir: draw another segmentation into another directory (used by verify.mjs)
export async function pack(ch, opts = {}) {
  const { wubi, model } = context()
  const rec = charRec(ch)
  const w = wubi.get(ch)
  const med = medians(ch)
  if (!rec?.s || !w || !med) throw new Error(`${ch}: no stroke data or wubi entry`)
  const n = rec.s.length
  let ss = rec.ss ?? ''
  let ssSource = 'data-chars.tsv（已按 Make Me a Hanzi 笔顺对齐）'
  if (ss.length !== n) {
    const cls = classifier()
    ssSource = `由笔画矢量自动推断（data-chars.tsv 记为 ${ss.length} 画 ${ss}，与图中 ${n} 画不符）`
    ss = med.map(cls).join('')
  }
  const ru = rootUnitsOf(w, model.idUnits).map((u) => u.codePointAt(0).toString(16))
  const seg = opts.seg !== undefined ? opts.seg : rec.seg ?? null
  const dir = opts.dir ?? taskDir(ch)
  mkdirSync(dir, { recursive: true })
  const svg = taskSvg(rec, med, seg)
  writeFileSync(join(dir, 'task.svg'), svg)
  await sharp(Buffer.from(svg)).resize({ width: 1400 }).png().toFile(join(dir, 'task.png'))

  const rootLines = ru.map((hex, i) => {
    const u = String.fromCodePoint(parseInt(hex, 16))
    const seqs = model.seqs.get(u) ?? []
    return `- #${i} 「${rootLabel(hex)}」 码元 ${rec.full?.[i] ?? '?'}，常见笔画类型序列：${seqs.length ? seqs.join(' / ') : '（未知）'}`
  })
  const strokeLines = [...ss].map((t, i) => `${i}:${t}(${TYPE_NAMES[t] ?? '?'})`).join('  ')
  const segText = seg ? seg.map((idx, i) => `#${i}=[${idx.join(',')}]`).join('  ') : '（自动拆分失败，无结果）'
  const facts = `## 字：${ch}
- 五笔 86 全码：${rec.full}${rec.idu ? `（末码是末笔识别码，不对应字根）` : ''}
- IDS 结构：${rec.ids ?? '?'}
- 共 ${n} 画（Make Me a Hanzi 的笔画，序号从 0 开始，即图中数字）

## 五笔拆分出的字根（按取码顺序）
${rootLines.join('\n')}
${ru.length === 4 ? '\n注意：字根超过 4 个时五笔只取第一、二、三和最后一个字根，中间未取码字根的笔画不分给任何字根（允许留空）。\n' : ''}
## 每笔的笔画类型（1横/提 2竖/竖钩 3撇 4点/捺 5折）
来源：${ssSource}
${strokeLines}
`
  const prompt = `你在校对五笔 86 字根和 Make Me a Hanzi 笔画数据的对应关系。只做判断并按 JSON schema 输出，不要修改任何文件。

${facts}
## 当前自动拆分（质量 ${rec.q ?? '无'}）
${segText}

## 图片说明
附图左侧是 Make Me a Hanzi 的原始笔画，数字标在每笔的起笔处；右侧按当前自动拆分着色（颜色对应下方字根框，灰色为未分配）；下方是各字根字形，#序号 后是码元。

## 任务
判断每个字根实际由哪些笔画组成。字根可能变形（例如末笔横变提、捺变点），也可能被其他字根穿插，此时可以分到不连续的笔画。
- verdict = "current_ok"：当前自动拆分完全正确，segments 原样抄写当前拆分。
- verdict = "fixed"：当前拆分有误或缺失，segments 给出正确拆分。
- verdict = "unsure"：无法确定（例如笔画数据本身明显有错、字根列表和字形对不上），segments 给出你最好的猜测。
- data_issue：如果发现数据源本身有错，指出哪一方：stroke_types（笔画类型序列错）、hanzi_writer_strokes（Make Me a Hanzi 笔画切分或笔顺错，如两笔粘连、一笔断成两笔）、wubi_roots（五笔字根列表与字形不符）；否则 none。
- note：一句话说明依据，指出变形或穿插的字根。

segments 是数组，第 i 项为第 #i 个字根的笔画序号数组，长度必须等于字根数（${ru.length}）。${ru.length < 4 ? `必须覆盖全部 ${n} 画且不重复。` : '不能重复。'}
`
  writeFileSync(join(dir, 'prompt.md'), prompt)
  return { dir, rec, nRoots: ru.length, nStrokes: n, facts }
}

// Roots whose assigned stroke types match none of the root's known sequences (order-insensitive). A wrong
// answer usually shows up here (酶: two-dot root given the whole 母), so these need a human look.
export function typeMismatches(ch, seg) {
  const { wubi, model } = context()
  const rec = charRec(ch)
  const w = wubi.get(ch)
  if (!rec || !w || !seg) return []
  const ss = rec.ss?.length === rec.s.length ? rec.ss : null
  if (!ss) return []
  const sorted = (s) => [...s].sort().join('')
  return rootUnitsOf(w, model.idUnits)
    .map((u, r) => {
      const known = model.seqs.get(u) ?? []
      const got = (seg[r] ?? []).map((i) => ss[i]).join('')
      return known.length && !known.some((k) => sorted(k) === sorted(got)) ? `#${r} ${rootLabel(u.codePointAt(0).toString(16))}: ${got} ≠ ${known.join('/')}` : null
    })
    .filter(Boolean)
}
