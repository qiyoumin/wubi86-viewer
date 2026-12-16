// Shared helpers for the Make Me a Hanzi segmentation review loop (scripts/mmah-fix).
// Reads the built site data (public/data, run `npm run data` first) plus the raw hanzi-writer medians.
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { loadHanziWriter } from '../lib/load.mjs'

export const WORK = 'work/mmah-fix'
export const TYPE_NAMES = { 1: '横/提', 2: '竖/竖钩', 3: '撇', 4: '点/捺', 5: '折' }
export const COLORS = ['#e6194b', '#2e9e44', '#4363d8', '#f58231', '#911eb4']
export const GAP_COLOR = '#9a9a9a'

const shardCache = new Map()
export function charRec(ch) {
  const b = (ch.codePointAt(0) >> 4).toString(16)
  if (!shardCache.has(b)) {
    const p = join('public/data/c', `${b}.json`)
    if (!existsSync(p)) throw new Error(`missing ${p}; run npm run data first`)
    shardCache.set(b, JSON.parse(readFileSync(p, 'utf8')))
  }
  return shardCache.get(b)[ch] ?? null
}

let rootsCache = null
export function roots() {
  rootsCache ??= JSON.parse(readFileSync('public/data/roots.json', 'utf8'))
  return rootsCache
}
export const rootLabel = (hex) => {
  const r = roots()[hex]
  return r?.n || r?.a || `U+${hex.toUpperCase()}`
}

export const medians = (ch) => loadHanziWriter(ch)?.medians ?? null

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

// One character panel (1024 box, hanzi-writer coordinates are y-up with baseline 900).
// seg: per-root stroke index arrays; strokes not in any root are drawn grey. numbers: label each stroke start.
export function charPanel(rec, med, seg, { x = 0, y = 0, numbers = true, colored = true } = {}) {
  const owner = new Map()
  if (colored && seg) seg.forEach((idx, r) => idx.forEach((i) => owner.set(i, r)))
  const paths = rec.s
    .map((d, i) => {
      const fill = !colored ? '#222' : owner.has(i) ? COLORS[owner.get(i) % COLORS.length] : GAP_COLOR
      return `<path d="${d}" fill="${fill}"/>`
    })
    .join('')
  let labels = ''
  if (numbers && med)
    labels = med
      .map((m, i) => {
        const [mx, my] = m[0]
        const sx = Math.max(40, Math.min(984, mx))
        const sy = Math.max(50, Math.min(1000, 900 - my))
        return `<text x="${sx}" y="${sy}" font-size="56" font-family="Arial, sans-serif" font-weight="700" text-anchor="middle" dominant-baseline="middle" fill="#000" stroke="#fff" stroke-width="12" paint-order="stroke">${i}</text>`
      })
      .join('')
  return `<g transform="translate(${x},${y})"><rect width="1024" height="1024" fill="#fff" stroke="#ccc" stroke-width="4"/><g transform="translate(0,900) scale(1,-1)">${paths}</g>${labels}</g>`
}

// Root strip: each root glyph (font path, 100-unit box) with its index, colour and code letter.
export function rootStrip(rec, { x = 0, y = 0 } = {}) {
  const R = roots()
  return rec.r
    .map((hex, i) => {
      const p = R[hex]?.p
      const color = COLORS[i % COLORS.length]
      const glyph = p
        ? `<g transform="translate(20,20) scale(1.6)"><path d="${p}" fill="${color}"/></g>`
        : `<text x="100" y="120" font-size="120" text-anchor="middle" dominant-baseline="middle" fill="${color}">${esc(rootLabel(hex))}</text>`
      const key = rec.full?.[i] ?? ''
      return `<g transform="translate(${x + i * 240},${y})"><rect width="200" height="200" fill="#fff" stroke="${color}" stroke-width="6"/>${glyph}<text x="100" y="250" font-size="40" font-family="Arial, sans-serif" text-anchor="middle" fill="#000">#${i} ${esc(key)}</text></g>`
    })
    .join('')
}

// Task image: numbered plain strokes (left), current segmentation coloured by root (right), root strip below.
export function taskSvg(rec, med, seg) {
  const w = Math.max(2088, rec.r.length * 240 + 40)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="1340" viewBox="0 0 ${w} 1340"><rect width="100%" height="100%" fill="#fff"/>${charPanel(rec, med, null, { colored: false })}${charPanel(rec, med, seg, { x: 1064 })}${rootStrip(rec, { x: 20, y: 1060 })}</svg>`
}

// Validates a proposed segmentation against the char's roots and stroke count. Returns a list of problems.
export function checkSegments(seg, nRoots, nStrokes) {
  const errs = []
  if (!Array.isArray(seg) || seg.length !== nRoots) return [`need ${nRoots} root groups, got ${seg?.length}`]
  const seen = new Set()
  seg.forEach((idx, r) => {
    if (!Array.isArray(idx) || !idx.length) errs.push(`root #${r} has no strokes`)
    for (const i of idx ?? []) {
      if (!Number.isInteger(i) || i < 0 || i >= nStrokes) errs.push(`root #${r}: stroke ${i} out of range 0..${nStrokes - 1}`)
      else if (seen.has(i)) errs.push(`stroke ${i} used twice`)
      seen.add(i)
    }
  })
  // only characters with 4 coded roots (>4 real roots) may leave strokes uncoded
  if (nRoots < 4 && seen.size !== nStrokes) {
    const miss = [...Array(nStrokes).keys()].filter((i) => !seen.has(i))
    errs.push(`strokes ${miss.join(',')} not assigned (only 4-root characters may leave uncoded strokes)`)
  }
  return errs
}

export const sameSeg = (a, b) =>
  !!a && !!b && a.length === b.length && a.every((x, i) => [...x].sort((p, q) => p - q).join() === [...b[i]].sort((p, q) => p - q).join())
