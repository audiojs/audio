import { FADES as CURVES } from './curves.js'
export { CURVES }

const fade = (input, output, ctx) => {
  let dur = ctx.in
  if (!dur) { for (let c = 0; c < input.length; c++) output[c].set(input[c]); return }
  let fn = CURVES[ctx.curve] ?? CURVES.linear
  let fadeIn = dur > 0, n = Math.abs(dur)
  let sr = ctx.sampleRate, blockOffset = ctx.blockOffset || 0
  let at = ctx.at != null ? ctx.at + blockOffset : undefined
  if (at != null && at < 0) at = ctx.totalDuration + at

  // Adjustable fade: explicit start/end gain levels and/or mid-point skew
  // (mid = position of the half-amplitude point within the fade, 0..1).
  // Classic in/out fades (no levels) keep their legacy curve shapes.
  let { start, end, mid } = ctx
  let skew = mid > 0 && mid < 1 ? Math.log(0.5) / Math.log(mid) : 1
  let levels = start != null || end != null || skew !== 1
  let s0 = start ?? (fadeIn ? 0 : 1), s1 = end ?? (fadeIn ? 1 : 0)

  let totalSamples = Math.round((ctx.totalDuration || input[0].length / sr + blockOffset) * sr)
  let fadeStart = at != null
    ? Math.round(at * sr)
    : fadeIn ? 0 : totalSamples - Math.round(n * sr)
  let samples = Math.round(n * sr)
  let chunkStart = Math.round(blockOffset * sr)
  for (let c = 0; c < input.length; c++) {
    let inp = input[c], out = output[c]
    for (let i = 0; i < inp.length; i++) {
      let fi = chunkStart + i - fadeStart
      if (fi < 0 || fi >= samples) { out[i] = inp[i]; continue }
      let u = fi / samples
      out[i] = inp[i] * (levels
        ? s0 + (s1 - s0) * fn(skew === 1 ? u : u ** skew)
        : fn(fadeIn ? u : 1 - u))
    }
  }
}

import audio, { parseTime } from '../core.js'

// an edit's options, those given
const given = o => { for (let k in o) if (o[k] == null) delete o[k]; return o }
// text that says a time, in seconds (core.js parseTime); nothing for what says none
const time = v => { try { return parseTime(v) } catch {} }

audio.op('fade', {
  params: ['in', 'out', 'curve'],
  // the level along a fade in, 0..1 over 0..1, by the name `curve` takes: audio.op('fade').curves
  curves: CURVES,
  ranged: true,
  holdback: (o, sr) => o.in < 0 && o.at == null ? -o.in * sr : 0,  // a fade-out ends where the audio does
  process: fade,
  // The ways a fade is written, each as fades of one length `in` (under 0: out), with the curve and the levels given.
  // A length is seconds, or text as any time is ('250ms', '0:02'); what stands where `out` does and says no time is
  // the curve's name: fade(in, curve). `in` and `out` both are a fade in, then a fade out ending where the audio does,
  // with a level each: `start` the one the first comes up from, `end` the one the second goes down to. `out` alone is
  // one fade out, both levels its own. Null: one fade, its length in seconds, as it is
  expand: ({ in: i, out, curve, start, end, mid }) => {
    if (out == null && typeof i !== 'string') return null
    if (typeof out === 'string' && time(out) == null) [curve, out] = [out]
    i = parseTime(i)
    if (out == null) return [['fade', given({ in: i, curve, start, end, mid })]]
    out = -Math.abs(parseTime(out))
    if (i == null) return [['fade', given({ in: out, curve, start, end, mid })]]
    return [['fade', given({ in: i, curve, start, mid })], ['fade', given({ in: out, curve, end, mid })]]
  }
})
