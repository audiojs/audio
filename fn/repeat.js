import { subSeg, sliceSegs, planOffset, refuse } from '../plan.js'

function repeatSegs(segs, times, total, off, dur) {
  if (times <= 0) return segs
  if (off == null) {
    let r = []
    for (let t = 0; t <= times; t++)
      for (let s of segs) { let n = s.slice(); n[2] = s[2] + total * t; r.push(n) }
    return r
  }
  let segLen = Math.max(0, Math.min(dur ?? (total - off), total - off))
  if (!segLen) return segs
  let clip = sliceSegs(segs, off, segLen), r = []
  for (let s of segs) {
    let se = s[2] + s[1]
    if (se <= off + segLen) r.push(s)
    else if (s[2] >= off + segLen) { let n = s.slice(); n[2] = s[2] + segLen * times; r.push(n) }
    else {
      let split = off + segLen - s[2]
      r.push(subSeg(s, s[2], split, s[2]))
      r.push(subSeg(s, off + segLen, se - off - segLen, off + segLen * (times + 1)))
    }
  }
  for (let t = 1; t <= times; t++)
    for (let c of clip) { let n = c.slice(); n[2] = off + segLen * t + c[2]; r.push(n) }
  r.sort((a, b) => a[2] - b[2])
  return r
}

// The segments a plan holds: each a few hundred bytes, so a count's plan, not its length, is what memory cannot hold
// (10^9 segments of one: no heap holds them); 2^24 of them plan in seconds
const SEGMENTS = 2 ** 24

const repeatPlan = (segs, ctx) => {
  let { total, length } = ctx, times = Math.max(0, ctx.times ?? 1)
  let off = ctx.offset != null ? planOffset(ctx.offset, total) : null
  let segLen = off == null ? 0 : Math.max(0, Math.min(length ?? total - off, total - off))
  // what it makes, counted before it is made: every segment times + 1 times, or the range's `times` more
  let made = off == null ? (times + 1) * segs.length : segs.length + 2 + times * sliceSegs(segs, off, segLen).length
  if (!(made <= SEGMENTS)) throw refuse('repeat', 'times', `is a value that keeps the plan within ${SEGMENTS} segments`, ctx.times)
  return repeatSegs(segs, times, total, off, segLen)
}

import audio from '../core.js'
// of `limit` input samples, the output that is final: the repeats and what follows them once the whole range is in,
// before that what came alone (a range partly in has its copies placed after its end; all of it, or a range to the
// end, after an end still to come)
const limit = (limit, { offset, length, times }) =>
  offset != null && length != null && offset + length <= limit ? limit + length * Math.max(0, times ?? 1) : limit

audio.op('repeat', { params: ['times'], plan: repeatPlan, limit })
