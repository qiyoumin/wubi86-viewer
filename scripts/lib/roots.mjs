// Learns stroke-type sequences of every wubi root (PUA glyph) from the known segment data.
import { solveSegments, solveSegmentsAnyOrder, solveSegmentsLoose } from './segment.mjs'
import { approxSegments } from './approx.mjs'

const isSplit = (idx) => idx.some((x, i) => i > 0 && x !== idx[i - 1] + 1)

// Maps data-chars stroke indices to hanzi-writer stroke indices when the two list the same stroke types in a
// different writing order (虐: data-chars 一㇗一, hanzi-writer 一一㇗; 衙: hanzi-writer writes 亍 before 吾).
// The data-chars sequence is cut into contiguous chunks that keep their inner order (whole components move);
// the mapping with the fewest moved chunks wins, ties go to the smallest total displacement (幃: swap two strokes
// rather than move 巾). Returns null when the sequences are equal, not a permutation of each other, or the search
// is too large.
export function strokeOrderMap(dcSeq, hwSeq, budget = 200000) {
  const n = dcSeq.length
  if (dcSeq === hwSeq || n !== hwSeq.length || [...dcSeq].sort().join('') !== [...hwSeq].sort().join('')) return null
  const used = Array(n).fill(false)
  const map = Array(n)
  let best = null
  let steps = 0
  const worse = (m, d) => best && (m > best.m || (m === best.m && d >= best.d))
  function rec(j, m, d) {
    if (++steps > budget || worse(m, d)) return
    if (j === n) {
      best = { m, d, map: map.slice() }
      return
    }
    for (let p = 0; p < n; p++) {
      if (used[p] || dcSeq[p] !== hwSeq[j]) continue
      let L = 0
      while (p + L < n && j + L < n && !used[p + L] && dcSeq[p + L] === hwSeq[j + L]) L++
      // longest chunk first finds a good bound quickly
      for (let l = L; l >= 1; l--) {
        for (let t = 0; t < l; t++) {
          used[p + t] = true
          map[p + t] = j + t
        }
        rec(j + l, m + (p === j ? 0 : 1), d + Math.abs(p - j) * l)
        for (let t = 0; t < l; t++) used[p + t] = false
      }
    }
  }
  rec(0, 0, 0)
  return steps > budget ? null : best?.map ?? null
}

const invert = (map) => {
  const inv = []
  map.forEach((h, d) => (inv[h] = d))
  return inv
}
const remap = (seg, map) => seg.map((idx) => idx.map((i) => map[i]).sort((a, b) => a - b))

// hand-made segments use hanzi-writer stroke indices; orderOf(ch) gives the data-chars -> hanzi-writer index map
export function buildRootModel(wubi, chars, orderOf = () => null) {
  const idUnits = new Set()
  for (const w of wubi.values()) if (w.flag) idUnits.add(w.units[w.units.length - 1])

  const learned = new Map()
  const split = new Map()
  const add = (u, s, sp) => {
    if (!s) return
    if (!learned.has(u)) learned.set(u, new Map())
    const m = learned.get(u)
    m.set(s, (m.get(s) ?? 0) + 1)
    if (sp !== undefined) {
      const v = split.get(u) ?? [0, 0]
      v[0] += sp ? 1 : 0
      v[1]++
      split.set(u, v)
    }
  }
  for (const w of wubi.values()) {
    const c = chars.get(w.char)
    if (!c) continue
    if (w.keyUnit || w.charUnit) { add(w.units[0], c.strokeSeq); continue }
    if (!w.segments || w.strokeUnit) continue
    const ru = rootUnitsOf(w, idUnits)
    if (w.segments.length !== ru.length) continue
    if (w.segments.some((s) => !s.length || s.some((x) => x == null || x >= c.strokeSeq.length))) continue
    const order = orderOf(w.char)
    const segs = order ? remap(w.segments, invert(order)) : w.segments
    // interleaved roots (兆) are split by necessity; keep them out of the split-rate prior
    segs.forEach((idx, i) => add(ru[i], idx.map((k) => c.strokeSeq[k]).join(''), w.interleaved ? undefined : isSplit(idx)))
  }
  const seqs = new Map()
  for (const [u, m] of learned) {
    const e = [...m.entries()].sort((a, b) => b[1] - a[1])
    const top = e[0][1]
    seqs.set(u, e.filter(([, n], i) => i === 0 || n >= Math.max(2, top * 0.15)).map((x) => x[0]))
  }
  const splitRate = new Map([...split].map(([u, [a, b]]) => [u, (a + 0.1) / (b + 1)]))
  return { idUnits, seqs, splitRate, variants: new Map() }
}

export function rootUnitsOf(w, idUnits) {
  const u = w.units.slice()
  if (w.flag && idUnits.has(u[u.length - 1])) u.pop()
  return u
}

// Learns extra stroke sequences of roots (e.g. traditional 4-stroke 艹 "2121", 糹 "554444") from characters the
// model cannot segment exactly: when every other root matches exactly and the remaining root's chunk is unambiguous.
// items: [{ ru: root units, ss: stroke-type string }]. Learned variants are tracked in model.variants so results
// relying on them can be flagged as approximate.
export function learnVariants(model, items, minCount = 3) {
  const found = new Map()
  for (const { ru, ss } of items) {
    const seqs = ru.map((u) => model.seqs.get(u) ?? [])
    const gap = ru.length === 4
    if (seqs.filter((q) => !q.length).length > 1) continue
    if (seqs.every((q) => q.length)) {
      if (solveSegments(seqs, ss, gap, 1).length) continue
      if ((solveSegmentsAnyOrder(seqs, ss, gap)?.cost ?? Infinity) <= 3) continue
    }
    const subs = new Set()
    for (let a = 0; a < ss.length; a++) for (let L = 1; L <= 10 && a + L <= ss.length; L++) subs.add(ss.slice(a, a + L))
    for (let r = 0; r < ru.length; r++) {
      if (seqs.some((q, i) => i !== r && !q.length)) continue
      const trial = seqs.slice()
      trial[r] = [...subs]
      const sols = solveSegments(trial, ss, gap, 64)
      if (!sols.length || sols.length >= 64) continue
      const cand = new Set(sols.map((s) => (isSplit(s.seg[r]) ? '' : s.seg[r].map((i) => ss[i]).join(''))))
      if (cand.size !== 1) continue
      const v = [...cand][0]
      if (!v || seqs[r].includes(v) || (seqs[r].length && Math.abs(v.length - seqs[r][0].length) > 2)) continue
      if (!found.has(ru[r])) found.set(ru[r], new Map())
      const m = found.get(ru[r])
      m.set(v, (m.get(v) ?? 0) + 1)
    }
  }
  let added = 0
  for (const [u, m] of found)
    for (const [v, n] of m)
      if (n >= minCount) {
        model.seqs.set(u, [...(model.seqs.get(u) ?? []), v])
        if (!model.variants.has(u)) model.variants.set(u, new Set())
        model.variants.get(u).add(v)
        added++
      }
  return added
}

// returns { seg, quality: 'source' | 'exact' | 'approx' } or null
// inferredSeq: stroke types inferred from the stroke vectors, used when data-chars' count disagrees with them
// order: { map, seq } when data-chars and hanzi-writer list the strokes in different orders: map is the data-chars ->
// hanzi-writer index map (strokeOrderMap), seq the stroke types in hanzi-writer order. Hand-made segments are kept
// when every root has the right stroke types (strokes inside a root may be reordered too, e.g. 羽 in 翰); otherwise
// segmentation runs in data-chars order and the result is mapped back to hanzi-writer indices.
export function segmentChar(w, c, model, nStrokes, inferredSeq, order) {
  if (order) {
    const s = w.segments
    const ru = rootUnitsOf(w, model.idUnits)
    const sorted = (str) => [...str].sort().join('')
    if (
      s?.length === ru.length &&
      s.every((idx, r) => {
        const q = model.seqs.get(ru[r])
        return idx.length && idx.every((i) => i < nStrokes) && (!q || q.some((x) => sorted(x) === sorted(idx.map((i) => order.seq[i]).join(''))))
      })
    )
      return { seg: s, quality: 'source' }
    const r = segmentChar({ ...w, segments: s && remap(s, invert(order.map)) }, c, model, nStrokes)
    return r && { ...r, seg: remap(r.seg, order.map) }
  }
  if (!c) return null
  const matches = c.strokeSeq.length === nStrokes
  if (!matches && inferredSeq?.length !== nStrokes) return null
  const ss = matches ? c.strokeSeq : inferredSeq
  const ru = rootUnitsOf(w, model.idUnits)
  const seqs = ru.map((u) => model.seqs.get(u) ?? [])
  // hand-made segment indices refer to hanzi-writer's stroke order, which equals data-chars' here
  const s = matches ? w.segments : null
  const structSource =
    s && s.length === ru.length && s.every((x) => x.length && x.every((i) => Number.isInteger(i) && i < nStrokes))
  const validSource =
    structSource && s.every((x, r) => !seqs[r].length || seqs[r].includes(x.map((i) => ss[i]).join('')))
  if (validSource) return { seg: s, quality: 'source' }
  const gap = ru.length === 4
  // exact matches that rely on a learned root variant are only as good as the variant
  const exact = (seg) => ({
    seg,
    quality: seg.some((idx, r) => model.variants.get(ru[r])?.has(idx.map((i) => ss[i]).join(''))) ? 'approx' : 'exact',
  })
  if (seqs.every((q) => q.length)) {
    const sols = solveSegments(seqs, ss, gap)
    if (sols.length) {
      const score = (sol) =>
        sol.gaps * 0.5 +
        sol.seg.reduce((acc, idx, r) => {
          const rate = model.splitRate.get(ru[r]) ?? 0.05
          return acc + (isSplit(idx) ? 1 - rate : rate)
        }, 0)
      sols.sort((a, b) => score(a) - score(b))
      return exact(sols[0].seg)
    }
  }
  // Hand-made segments whose root shapes are deformed (e.g. 止 in 延) beat any fuzzy guess.
  if (structSource) return { seg: s, quality: 'approx' }
  if (seqs.every((q) => q.length)) {
    const any = solveSegmentsAnyOrder(seqs, ss, gap)
    if (any && any.cost <= 3) return exact(any.seg)
    const loose = solveSegmentsLoose(seqs, ss, gap)
    if (loose) return { seg: loose, quality: 'approx' }
  }
  const ap = approxSegments(seqs, ss, gap)
  if (ap && ap.cost <= Math.max(1, Math.floor(nStrokes / 4))) return { seg: ap.seg, quality: 'approx' }
  return null
}
