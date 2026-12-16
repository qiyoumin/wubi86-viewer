// Builds work/mmah-fix/review.html: before/after segmentation per reviewed character, with right/wrong buttons
// (kept in localStorage) and an export of the judgements, to measure how often Codex is right.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { WORK, COLORS, charRec, medians, charPanel, rootLabel } from './common.mjs'

const results = readFileSync(join(WORK, 'results.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const panel = (rec, med, seg) =>
  `<svg viewBox="0 0 1024 1024" width="200" height="200">${charPanel(rec, med, seg)}</svg>`

const count = (f) => results.filter(f).length
const summary = {
  total: results.length,
  current_ok: count((r) => r.verdict === 'current_ok'),
  fixed: count((r) => r.verdict === 'fixed'),
  unsure: count((r) => r.verdict === 'unsure'),
  invalid: count((r) => !r.valid),
  type_mismatch: count((r) => r.typeMismatch?.length),
  data_issue: count((r) => r.data_issue && r.data_issue !== 'none'),
  avg_secs: Math.round(results.reduce((a, r) => a + r.secs, 0) / (results.length || 1)),
}

const cards = results
  .map((r) => {
    const rec = charRec(r.char)
    const med = medians(r.char)
    const legend = rec.r.map((h, i) => `<span style="color:${COLORS[i % COLORS.length]}">#${i}${esc(rootLabel(h))}</span>`).join(' ')
    return `<div class="card" data-ch="${esc(r.char)}" data-verdict="${r.verdict}">
  <div class="head"><b class="ch">${esc(r.char)}</b> <code>${esc(rec.full)}</code> ${legend}
    <span class="tag ${r.verdict}">${r.verdict ?? 'FAIL'}</span>${r.data_issue && r.data_issue !== 'none' ? `<span class="tag issue">${r.data_issue}</span>` : ''}${r.valid ? '' : '<span class="tag bad">校验失败</span>'}${r.typeMismatch?.length ? '<span class="tag issue">笔画类型不符</span>' : ''}</div>
  <div class="panels"><figure>${panel(rec, med, r.before)}<figcaption>原自动拆分（${r.quality ?? '无'}）</figcaption></figure>
  ${r.changed ? `<figure>${panel(rec, med, r.after)}<figcaption>Codex 拆分</figcaption></figure>` : ''}</div>
  <p class="note">${esc(r.note)}${r.errors?.length ? `<br><span class="err">${esc(r.errors.join('；'))}</span>` : ''}${r.typeMismatch?.length ? `<br><span class="err">字根笔画类型不符：${esc(r.typeMismatch.join('；'))}</span>` : ''}</p>
  <div class="judge"><span>Codex 的结论：</span><button data-v="right">对</button><button data-v="wrong">错</button><button data-v="unsure">不确定</button></div>
</div>`
  })
  .join('\n')

const html = `<!doctype html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>拆分抽检</title>
<style>
:root{--bg:#f6f5f2;--card:#fff;--ink:#222;--mute:#777;--line:#ddd}
@media (prefers-color-scheme:dark){:root{--bg:#1b1b1d;--card:#26262a;--ink:#eee;--mute:#999;--line:#3a3a3f}}
body{margin:0;padding:16px;background:var(--bg);color:var(--ink);font:14px/1.5 system-ui,sans-serif}
h1{font-size:20px;margin:0 0 8px}.sum{color:var(--mute);margin-bottom:12px}
.bar{position:sticky;top:0;background:var(--bg);padding:8px 0;z-index:1;display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(440px,1fr));gap:12px}
@media (max-width:480px){.grid{grid-template-columns:1fr}}
.card{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px}
.card.right{outline:3px solid #2e9e44}.card.wrong{outline:3px solid #e6194b}.card.unsure{outline:3px solid #f5a623}
.ch{font-size:28px;font-family:KaiTi,STKaiti,serif}.head{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.panels{display:flex;gap:8px;flex-wrap:wrap;margin-top:8px}figure{margin:0}figcaption{font-size:12px;color:var(--mute);text-align:center}
svg{max-width:100%;height:auto;background:#fff;border-radius:4px}
.tag{font-size:12px;padding:1px 6px;border-radius:4px;background:#8883}.tag.fixed{background:#4363d855}.tag.unsure,.tag.issue{background:#f5823155}.tag.bad{background:#e6194b66}
.note{margin:8px 0}.err{color:#e6194b}.judge button,.bar button{padding:4px 12px;border:1px solid var(--line);border-radius:4px;background:var(--card);color:var(--ink);cursor:pointer}
.judge button.on{background:var(--ink);color:var(--bg)}
</style></head><body>
<h1>Make Me a Hanzi 拆分抽检</h1>
<div class="sum">共 ${summary.total} 字：Codex 判定原拆分正确 ${summary.current_ok}，修改 ${summary.fixed}，不确定 ${summary.unsure}，校验失败 ${summary.invalid}，报告数据源错误 ${summary.data_issue}，字根笔画类型不符 ${summary.type_mismatch}。平均每字 ${summary.avg_secs} 秒。</div>
<div class="bar"><span id="stat"></span><button id="export">导出评判 JSON</button></div>
<div class="grid">${cards}</div>
<script>
const KEY='mmah-fix-judge';let J={};try{J=JSON.parse(localStorage.getItem(KEY)||'{}')}catch{}
const save=()=>{try{localStorage.setItem(KEY,JSON.stringify(J))}catch{}}
function paint(){let n={right:0,wrong:0,unsure:0};document.querySelectorAll('.card').forEach(c=>{const v=J[c.dataset.ch];c.classList.remove('right','wrong','unsure');if(v){c.classList.add(v);n[v]++}c.querySelectorAll('.judge button').forEach(b=>b.classList.toggle('on',b.dataset.v===v))});
const done=n.right+n.wrong;document.getElementById('stat').textContent='已评 '+(done+n.unsure)+' 字，对 '+n.right+'，错 '+n.wrong+'，不确定 '+n.unsure+(done?'，准确率 '+Math.round(100*n.right/done)+'%':'')}
document.querySelectorAll('.judge button').forEach(b=>b.onclick=()=>{const ch=b.closest('.card').dataset.ch;J[ch]=J[ch]===b.dataset.v?undefined:b.dataset.v;save();paint()})
document.getElementById('export').onclick=()=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(J,null,1)],{type:'application/json'}));a.download='judgements.json';a.click()}
paint()
</script></body></html>`
writeFileSync(join(WORK, 'review.html'), html)
console.log(summary, '->', join(WORK, 'review.html'))
