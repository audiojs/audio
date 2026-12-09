/**
 * Regression tests for the 2026-07 plan-engine rework:
 * reversed-segment math (segSrcStart), per-stage pipeline buffers (remix chains),
 * resolve-stage stat remapping, ref loading/rates, engine automation/range scoping,
 * mid-stream edits, serialization, guards.
 */
import test from 'tst'
import { tone as genTone } from './gen.js'
import audio from '../audio.js'
import { prepared, playback, builtin, LONGEST } from '../plan.js'
import { tailed } from '../core.js'

const ramp = n => { let ch = new Float32Array(n); for (let i = 0; i < n; i++) ch[i] = i; return ch }
const tone = (freq, dur, sr = 44100, amp = 1) => genTone(freq, dur, amp, sr)
const rms = buf => { let s = 0; for (let v of buf) s += v * v; return Math.sqrt(s / buf.length) }
const arrEq = (a, b) => a.length === b.length && [...a].every((v, i) => v === b[i])

// Reference model: apply reverse/crop/etc. on plain arrays
const refReverse = (arr, at, dur) => { let a = [...arr]; let seg = a.slice(at, at + dur).reverse(); a.splice(at, dur, ...seg); return a }

test('reverse + crop (asymmetric window inside reversed range)', async t => {
  let a = audio.from([ramp(20)], { sampleRate: 1 })
  a.reverse({ at: 1, duration: 8 }).crop({ at: 4, duration: 3 })
  let out = [...(await a.read())[0]]
  let expect = refReverse([...ramp(20)], 1, 8).slice(4, 7)
  t.ok(arrEq(out, expect), JSON.stringify([...out].slice(0,12))) // [5,4,3]
})

test('reverse + remove (split inside reversed range)', async t => {
  let a = audio.from([ramp(20)], { sampleRate: 1 })
  a.reverse({ at: 1, duration: 8 }).remove({ at: 3, duration: 4 })
  let ref = refReverse([...ramp(20)], 1, 8); ref.splice(3, 4)
  t.ok(arrEq([...(await a.read())[0]], ref), JSON.stringify([...[...(await a.read())[0]]].slice(0,12)))
})

test('reverse + insert (split preserves reversed content order)', async t => {
  let a = audio.from([ramp(20)], { sampleRate: 1 })
  a.reverse({ at: 1, duration: 8 }).insert(audio.from([new Float32Array([-1, -1])], { sampleRate: 1 }), { at: 4 })
  let ref = refReverse([...ramp(20)], 1, 8); ref.splice(4, 0, -1, -1)
  t.ok(arrEq([...(await a.read())[0]], ref), JSON.stringify([...[...(await a.read())[0]]].slice(0,12))) // [...,6,-1,-1,5,...]
})

test('nested reverse (asymmetric sub-range un-reverses)', async t => {
  let a = audio.from([ramp(20)], { sampleRate: 1 })
  a.reverse({ at: 1, duration: 8 }).reverse({ at: 4, duration: 3 })
  let ref = refReverse(refReverse([...ramp(20)], 1, 8), 4, 3)
  t.ok(arrEq([...(await a.read())[0]], ref), JSON.stringify([...[...(await a.read())[0]]].slice(0,12))) // [0,8,7,6,3,4,5,2,1,9,...]
})

test('repeat straddling a reversed range', async t => {
  let a = audio.from([ramp(20)], { sampleRate: 1 })
  a.reverse({ at: 1, duration: 8 }).repeat(1, { at: 2, duration: 4 })
  let ref = refReverse([...ramp(20)], 1, 8)
  let rep = ref.slice(2, 6); ref.splice(6, 0, ...rep)
  t.ok(arrEq([...(await a.read())[0]], ref), JSON.stringify([...[...(await a.read())[0]]].slice(0,12)))
})

test('remix chained with 2+ process ops (per-stage buffers)', async t => {
  let sr = 44100
  let a = audio.from([tone(440, 1, sr), tone(220, 1, sr)], { sampleRate: sr })
  a.remix(1).highpass(200).gain(-3)
  let read = await a.read()
  t.is(read.length, 1, 'downmix to mono survives 2 subsequent ops')
  let streamed = []
  for await (let chunk of a.stream()) streamed.push(chunk[0].slice())
  let total = streamed.reduce((s, c) => s + c.length, 0)
  t.is(total, read[0].length, 'stream length matches read')
  // stream ≡ read
  let flat = new Float32Array(total), p = 0
  for (let c of streamed) { flat.set(c, p); p += c.length }
  let maxDiff = 0
  for (let i = 0; i < flat.length; i++) maxDiff = Math.max(maxDiff, Math.abs(flat[i] - read[0][i]))
  t.ok(maxDiff < 1e-3, `stream≡read maxDiff ${maxDiff}`)

  // widening remix: mono → stereo then two ops
  let b = audio.from([tone(440, 0.5, sr)], { sampleRate: sr })
  b.remix(2).lowpass(2000).gain(-1)
  let rb = await b.read()
  t.is(rb.length, 2, 'upmix to stereo survives 2 subsequent ops')
})

test('trim after crop is a no-op (stats remapped to output space)', async t => {
  let BS = audio.BLOCK_SIZE
  audio.BLOCK_SIZE = 100
  try {
    let ch = new Float32Array(300)
    for (let i = 100; i < 200; i++) ch[i] = 0.5 * Math.sin(2 * Math.PI * 50 * (i - 100) / 1000)
    let a = audio.from([ch], { sampleRate: 1000 })
    a.crop({ at: 0.1, duration: 0.1 }).trim()
    t.is((await a.read())[0].length, 100, 'crop already isolated the loud block — trim removes nothing')
  } finally { audio.BLOCK_SIZE = BS }
})

test('normalize after crop measures cropped range only', async t => {
  let ch = new Float32Array(3000)
  for (let i = 2000; i < 3000; i++) ch[i] = 0.1 * Math.sin(2 * Math.PI * 100 * i / 1000)
  let a = audio.from([ch], { sampleRate: 1000 })
  a.crop({ at: 2 }).normalize({ mode: 'rms', target: -6 })
  let out = (await a.read())[0]
  let db = 20 * Math.log10(rms(out))
  t.ok(Math.abs(db - -6) < 0.2, `post-crop RMS ${db.toFixed(2)} dB ≈ target -6 dB`)
})

test('insert foreign-sample-rate source: duration + pitch preserved', async t => {
  let target = audio.from([new Float32Array(2 * 44100)], { sampleRate: 44100 })
  let foreign = audio.from([tone(440, 1, 22050)], { sampleRate: 22050 })
  target.insert(foreign, { at: 0.5 })
  t.is(target.duration, 3, 'inserted 1s stays 1s at target rate')
  let out = (await target.read())[0]
  // zero-crossing pitch probe over the inserted middle second
  let seg = out.subarray(Math.round(0.6 * 44100), Math.round(1.4 * 44100))
  let zc = 0
  for (let i = 1; i < seg.length; i++) if (seg[i - 1] < 0 && seg[i] >= 0) zc++
  let freq = zc / (seg.length / 44100)
  t.ok(Math.abs(freq - 440) < 10, `inserted tone reads ~440Hz (got ${freq.toFixed(1)}), not 880`)
})

test('mix foreign-sample-rate source occupies real duration', async t => {
  let base = audio.from([new Float32Array(44100)], { sampleRate: 44100 })
  let src = audio.from([tone(440, 1, 22050, 0.5)], { sampleRate: 22050 })
  base.mix(src)
  let out = (await base.read())[0]
  let last = out.length - 1
  while (last > 0 && out[last] === 0) last--
  t.ok(last > 44000, `mixed content spans the full second (last nonzero at ${last})`)
})

test('insert awaits a still-decoding ref (loadRefs)', async t => {
  let ref = audio('test/fixture.wav')  // async decode, not awaited
  let main = audio.from([new Float32Array(10)], { sampleRate: 44100 })
  main.insert(ref, { at: 0 })
  let out = await main.read()
  t.ok(out[0].length > 10, `inserted ref contributes samples (len ${out[0].length})`)
  let nonzero = out[0].some(v => v !== 0)
  t.ok(nonzero, 'inserted region carries the ref PCM, not silence')
})

test('circular source reference throws instead of stack overflow', async t => {
  let a = audio.from([tone(440, 0.1)], { sampleRate: 44100 })
  a.insert(a)
  let err = null
  try { await a.read() } catch (e) { err = e }
  t.ok(/circular/.test(err?.message), `throws circular-ref error (got: ${err?.message})`)
})

test('toJSON keeps edits with instance sources', t => {
  let a = audio.from([tone(440, 0.2)], { sampleRate: 44100 })
  let src = audio.from([tone(220, 0.1)], { sampleRate: 44100 })
  a.mix(src, { at: 0 })
  t.is(a.toJSON().edits.length, 1, 'mix edit survives serialization')
  let b = audio.from([tone(440, 0.2)], { sampleRate: 44100 })
  b.gain(t2 => Math.sin(t2))  // function-valued edit still omitted
  t.is(b.toJSON().edits.length, 0)
})

test('toJSON says which edits it leaves out, once a call, the JSON as it was', t => {
  let a = audio.from([tone(440, 0.2)], { sampleRate: 44100 })
  a.gain(-3); a.gain(t2 => -6 * t2); a.transform(chs => chs); a.gain({ value: { t: [0, 1], v: [0, -6] } }); a.gain(t2 => t2)
  let said = [], warn = console.warn
  console.warn = (...m) => said.push(m.join(' '))
  let json
  try { json = JSON.parse(JSON.stringify(a)) } finally { console.warn = warn }
  t.is(said.length, 1, 'one warning for the call')
  t.ok(/3 edits/.test(said[0]) && /gain, transform/.test(said[0]), `the count and the ops: ${said[0]}`)
  t.is(Object.keys(json), ['source', 'edits', 'sampleRate', 'channels', 'duration', 'schemaVersion'], 'the same shape')
  t.is(json.edits.map(e => e[0]), ['gain', 'gain'], 'the number and the curve kept')
  said = []
  console.warn = (...m) => said.push(m.join(' '))
  try { audio.from([tone(440, 0.2)], { sampleRate: 44100 }).gain(-3).toJSON() } finally { console.warn = warn }
  t.is(said.length, 0, 'nothing left out, nothing said')
})

test('speed/stretch honor {at, duration}', async t => {
  let a = audio.from([tone(440, 1)], { sampleRate: 44100 })
  a.speed(2, { at: 0.4, duration: 0.2 })
  t.ok(Math.abs(a.duration - 0.9) < 0.01, `ranged speed(2) → 0.9s (got ${a.duration.toFixed(3)})`)

  let b = audio.from([tone(440, 1)], { sampleRate: 44100 })
  b.stretch(2, { at: 0, duration: 0.5 })
  t.ok(Math.abs(b.duration - 1.5) < 0.02, `ranged stretch(2) → 1.5s (got ${b.duration.toFixed(3)})`)
})

test('mid-stream edits apply to an in-flight stream of decoded audio', async t => {
  let a = audio.from([tone(440, 10 * 1024 / 44100)], { sampleRate: 44100 })
  let maxAbs = [], i = 0
  for await (let chunk of a.stream()) {
    let m = 0; for (let v of chunk[0]) m = Math.max(m, Math.abs(v))
    maxAbs.push(m)
    if (++i === 2) a.gain(-100)
  }
  t.ok(maxAbs[0] > 0.4, 'pre-edit chunks at full level')
  t.ok(maxAbs.at(-1) < 1e-4, `post-edit chunks attenuated (last ${maxAbs.at(-1)})`)
})

// A restart param and a buffer are read once, as their processor is built (contract § Lifecycle: a change of either is
// a new instance): a new one while it plays rebuilds the instance, with the crossfade a pipeline change gets, where a
// patch in place would leave the instance holding the first
test('mid-stream: a restart param or a buffer changed while it plays rebuilds its processor, crossfaded', async t => {
  let built = []
  let sized = ctx => { let v = ctx.params.size[0] / 100; built.push(v * 100); return (inputs, outputs) => { for (let c of outputs[0]) c.fill(v) } }
  Object.assign(sized, { id: 'sized', channels: 'any', params: { size: { type: 'number', min: 1, max: 64, default: 8, restart: true } } })
  audio.use(sized)
  let a = audio.from([new Float32Array(16 * 1024)], { sampleRate: 44100 }).sized({ size: 8 }), out = [], i = 0
  for await (let chunk of a.stream()) { out.push(...chunk[0]); if (++i === 3) { a.undo(); a.sized({ size: 32 }) } }
  let fade = Math.round(44100 * 0.02), at = 3 * 1024
  t.ok(out.slice(0, at).every(v => Math.abs(v - 0.08) < 1e-7), 'size 8 until the edit')
  t.ok(out.slice(at + fade).every(v => Math.abs(v - 0.32) < 1e-7), 'size 32 once the crossfade is done')
  t.ok(out.slice(at, at + fade).every((v, k) => k === 0 || v >= out[at + k - 1]), 'rising through the crossfade, no step')
  t.is(built.at(-1), 32, 'a new instance, built with 32')
  // another buffer is another instance too; the same one again, the same instance
  let read = ctx => { let v = ctx.buffers.ir?.[0][0] ?? 0; built.push(v); return (inputs, outputs) => { for (let c of outputs[0]) c.fill(v) } }
  Object.assign(read, { id: 'buffer-read', channels: 'any', params: {}, buffers: { ir: {} } })
  audio.use(read)
  let c = audio.from([new Float32Array(16 * 1024)], { sampleRate: 44100 })['buffer-read']({ ir: Float32Array.of(0.1) }), same = []
  built = []; i = 0
  for await (let chunk of c.stream()) {
    same.push(chunk[0].at(-1))
    if (++i === 3) { let ir = c.edits[0][1].ir; c.undo(); c['buffer-read']({ ir }) }
    if (i === 6) { c.undo(); c['buffer-read']({ ir: Float32Array.of(0.4) }) }
  }
  t.is(built, [0.10000000149011612, 0.4000000059604645], 'built twice: the same buffer again kept its instance, another made one')
  t.ok(Math.abs(same.at(-1) - 0.4) < 1e-7, 'and plays the other')
  // a live param's change stays a patch: the instance kept
  let live = ctx => { built.push('live'); return (inputs, outputs, params) => { for (let c of outputs[0]) c.fill(params.level[0]) } }
  Object.assign(live, { id: 'live-level', channels: 'any', params: { level: { type: 'number', min: 0, max: 1, default: 0.5 } } })
  audio.use(live)
  let b = audio.from([new Float32Array(8 * 1024)], { sampleRate: 44100 })['live-level']({ level: 0.25 })
  built = []; i = 0
  for await (let chunk of b.stream()) if (++i === 3) { b.undo(); b['live-level']({ level: 0.75 }) }
  t.is(built, ['live'], 'one instance throughout')
})

// The layouts an instance runs with are another thing only a new instance takes (contract § Lifecycle: a change of
// layouts is a new instance): a `layouts` option changed while it plays rebuilds it, crossfaded, where a patch in place
// would leave it built with the first. Quad and first-order ambisonics are 4 channels each: the stream's width stays
test('mid-stream: a layouts option changed while it plays rebuilds its processor, crossfaded', async t => {
  let built = []
  let speakers = ctx => { let tag = ctx.layouts.outputs[0], v = tag === 'quad' ? 0.25 : 0.5; built.push(tag); return (inputs, outputs) => { for (let c of outputs[0]) c.fill(v) } }
  Object.assign(speakers, { id: 'speakers', params: {}, channels: { inputs: 1, outputs: [{ layouts: ['quad', 'ambisonic-1'] }] } })
  audio.use(speakers)
  let a = audio.from([new Float32Array(16 * 1024)], { sampleRate: 44100 }).speakers({ layouts: { outputs: ['quad'] } }), out = [], i = 0
  for await (let chunk of a.stream()) { out.push(...chunk[0]); if (++i === 3) { a.undo(); a.speakers({ layouts: { outputs: ['ambisonic-1'] } }) } }
  let fade = Math.round(44100 * 0.02), at = 3 * 1024
  t.ok(out.slice(0, at).every(v => v === 0.25), 'quad until the edit')
  t.ok(out.slice(at + fade).every(v => v === 0.5), 'first-order ambisonics once the crossfade is done')
  t.ok(out.slice(at, at + fade).every((v, k) => k === 0 || v >= out[at + k - 1]), 'rising through the crossfade, no step')
  t.is(built.at(-1), 'ambisonic-1', 'a new instance, built with it')
  t.is(out.length, 16 * 1024, 'its frames, 4 channels throughout')
})

test('mid-stream parameter patches update range, zero duration and channel through the final sample', async t => {
  const sr = 48000, n = audio.BLOCK_SIZE, gain = 10 ** (-6 / 20)
  const a = audio.from([new Float32Array(5 * n + 1).fill(.25), new Float32Array(5 * n + 1).fill(.5)], { sampleRate: sr })
  a.gain(-6, { at: 4 * n / sr, duration: n / sr, channel: 0 })
  const stream = a.stream()
  const check = (chunk, left, right, label) => {
    t.ok(chunk[0].every((value, i) => Math.abs(value - left(i)) < 1e-7), label + ': left samples')
    t.ok(chunk[1].every((value, i) => Math.abs(value - right(i)) < 1e-7), label + ': right samples')
  }
  check((await stream.next()).value, () => .25, () => .5, 'before range')
  a.undo(); a.gain(-6, { at: 1.5 * n / sr, duration: .5 * n / sr, channel: 1 })
  check((await stream.next()).value, () => .25, i => i < n / 2 ? .5 : .5 * gain, 'moved half-block range and channel')
  a.undo(); a.gain(-6, { at: 2 * n / sr, duration: 0 })
  check((await stream.next()).value, () => .25, () => .5, 'empty range')
  a.undo(); a.gain(-6, { at: -(n + 1) / sr, channel: 0 })
  check((await stream.next()).value, () => .25, () => .5, 'before negative range')
  check((await stream.next()).value, () => .25 * gain, () => .5, 'negative range with duration removed')
  const last = (await stream.next()).value
  t.is(last[0].length, 1, 'partial final block')
  check(last, () => .25 * gain, () => .5, 'final sample')
  t.ok((await stream.next()).done, 'ends exactly after the final sample')
  a.dispose()
})

test('stream boundaries: zero work, EOF, final sample and replay around one block', async t => {
  const sr = 48000, gain = 10 ** (-6 / 20)
  for (const n of [1, audio.BLOCK_SIZE - 1, audio.BLOCK_SIZE, audio.BLOCK_SIZE + 1]) {
    const pcm = Float32Array.from({ length: n }, (_, i) => (i + 1) / (n + 1))
    const a = audio.from([pcm], { sampleRate: sr }).gain(-6)
    const collect = async opts => {
      const result = []
      for await (const chunk of a.stream(opts)) result.push(...chunk[0])
      return result
    }
    t.is((await collect({ duration: 0 })).length, 0, `${n}: zero-duration request`)
    t.is((await collect({ at: n / sr })).length, 0, `${n}: request at EOF`)
    const last = await collect({ at: (n - 1) / sr, duration: 1 / sr })
    t.is(last.length, 1, `${n}: final sample only`)
    t.ok(Math.abs(last[0] - pcm[n - 1] * gain) < 1e-7, `${n}: final sample value`)
    const first = await collect(), second = await collect()
    t.is(first.length, n, `${n}: complete stream length after empty requests`)
    t.ok(first.every((value, i) => Math.abs(value - pcm[i] * gain) < 1e-7), `${n}: exact gained samples`)
    t.ok(arrEq(first, second), `${n}: replay is identical`)
    a.dispose()
  }
})

test('flat read guard: huge virtual length throws instead of allocating', async t => {
  let a = audio.from([new Float32Array(1e6)], { sampleRate: 44100 })
  a.repeat(600)  // 601M virtual samples > 2^29
  let err = null
  try { await a.read() } catch (e) { err = e }
  t.ok(/too large/i.test(err?.message), `read() refuses flat render (${err?.message})`)
})

test('NaN op params throw at call time', t => {
  let a = audio.from([tone(440, 0.1)], { sampleRate: 44100 })
  let err = null
  try { a.gain(NaN) } catch (e) { err = e }
  t.ok(/NaN/.test(err?.message), 'gain(NaN) rejected')
})

test('engine range scoping: dither/lowpass leave out-of-range samples bit-exact', async t => {
  let sr = 44100
  let src = tone(440, 1, sr, 0.5)
  let a = audio.from([src.slice()], { sampleRate: sr })
  a.dither(8, { at: 0.5 })
  let out = (await a.read())[0]
  let pre = Math.round(0.4 * sr)
  let same = true
  for (let i = 0; i < pre; i++) if (out[i] !== src[i]) { same = false; break }
  t.ok(same, 'samples before {at} untouched by dither')
  let changed = false
  for (let i = Math.round(0.6 * sr); i < Math.round(0.7 * sr); i++) if (out[i] !== src[i]) { changed = true; break }
  t.ok(changed, 'samples inside range are dithered')

  let b = audio.from([src.slice()], { sampleRate: sr })
  b.lowpass(200, { at: 0.5 })
  let ob = (await b.read())[0]
  let same2 = true
  for (let i = 0; i < pre; i++) if (ob[i] !== src[i]) { same2 = false; break }
  t.ok(same2, 'samples before {at} untouched by lowpass')
  t.ok(rms(ob.subarray(Math.round(0.6 * sr), sr)) < rms(src.subarray(Math.round(0.6 * sr), sr)) * 0.5,
    '440Hz tone attenuated inside lowpass(200) range')
})

test('filter automation: function-valued freq sweeps the cutoff', async t => {
  let sr = 44100
  let a = audio.from([tone(4000, 1, sr, 0.5)], { sampleRate: sr })
  // sweep cutoff from wide open (10kHz) down to 100Hz — tail must be attenuated
  a.lowpass(t2 => 10000 - 9900 * Math.min(1, t2))
  let out = (await a.read())[0]
  let head = rms(out.subarray(0, Math.round(0.2 * sr)))
  let tail = rms(out.subarray(Math.round(0.8 * sr)))
  t.ok(head > 0.2, `head passes 4kHz under 10kHz cutoff (rms ${head.toFixed(3)})`)
  t.ok(tail < head * 0.2, `tail attenuated as cutoff sweeps below 4kHz (rms ${tail.toFixed(4)})`)
})

test('crossfade "equal" curve holds power constant for uncorrelated signals', async t => {
  // Equal-power law g1=cos(xπ/2), g2=sin(xπ/2): g1²+g2²=1 (W3C Web Audio equal-power panning)
  let sr = 44100
  let a = audio.from([tone(440, 1, sr, 0.8)], { sampleRate: sr })
  let b = audio.from([tone(1000, 1, sr, 0.8)], { sampleRate: sr })
  a.crossfade(b, 0.5, 'equal')
  let out = (await a.read())[0]
  let before = rms(out.subarray(Math.round(0.2 * sr), Math.round(0.4 * sr)))
  let mid = rms(out.subarray(Math.round(0.7 * sr), Math.round(0.8 * sr)))  // transition center
  let dip = 20 * Math.log10(mid / before)
  t.ok(Math.abs(dip) < 1, `mid-transition RMS within ±1 dB (got ${dip.toFixed(2)} dB)`)
})

test('ref mutation invalidates the plan cache (refVersion)', async t => {
  let sr = 44100
  let ref = audio.from([tone(440, 0.2, sr, 0.5)], { sampleRate: sr })
  let a = audio.from([new Float32Array(sr)], { sampleRate: sr })
  a.insert(ref, { at: 0 })
  let before = rms((await a.read())[0].subarray(0, Math.round(0.15 * sr)))
  ref.gain(-40)  // mutate the ref AFTER the plan was built and cached
  let after = rms((await a.read())[0].subarray(0, Math.round(0.15 * sr)))
  t.ok(after < before * 0.05, `re-read reflects ref edit (${before.toFixed(3)} → ${after.toFixed(4)})`)
})

test('mix awaits a still-decoding ref', async t => {
  let ref = audio('test/fixture.wav')  // async decode, not awaited
  let main = audio.from([new Float32Array(44100)], { sampleRate: 44100 })
  main.mix(ref, { at: 0 })
  let out = (await main.read())[0]
  t.ok(out.some(v => v !== 0), 'mixed region carries the ref PCM, not silence')
})

test('resolve exact-stats fallback: unaligned crop + normalize', async t => {
  // crop offset not block-aligned → algebraic remap infeasible → full sync stat pass
  let sr = 44100
  let ch = new Float32Array(sr * 2)
  for (let i = sr; i < 2 * sr; i++) ch[i] = 0.1 * Math.sin(2 * Math.PI * 440 * i / sr)
  let a = audio.from([ch], { sampleRate: sr })
  a.crop({ at: 1.0037 }).normalize({ mode: 'rms', target: -6 })
  let db = 20 * Math.log10(rms((await a.read())[0]))
  t.ok(Math.abs(db - -6) < 0.2, `unaligned crop + normalize hits target (${db.toFixed(2)} dB)`)
})

test('stat() on a fresh un-awaited instance (README recipe)', async t => {
  let a = audio('test/fixture.wav')  // no await — decode in flight
  let clips = await a.stat('clipping')
  t.ok(Array.isArray(clips) || typeof clips === 'object', 'stat(clipping) resolves without null-deref')
  let b = audio('test/fixture.wav')
  let [mins, maxs] = await b.stat(['min', 'max'], { bins: 64 })
  t.is(mins.length, 64, 'binned waveform query works pre-await')
  t.is(maxs.length, 64)
})

test('streaming stretch extends the safe limit (adjustLimit _stretch_seg)', async t => {
  let sr = 44100, N = 8192
  let a = audio(null, { sampleRate: sr, channels: 1 })
  a.stretch(2)
  let got = 0
  let consumer = (async () => {
    for await (let c of a.stream()) { got += c[0].length; if (got >= 12000) return got }
    return got
  })()
  a.push(tone(440, N / sr, sr, 0.5))
  // With the limit scaled by the stretch factor, ~2·N output samples are deterministic
  // from N source samples — the consumer must pass 12000 without waiting for stop().
  let r = await Promise.race([consumer, new Promise(res => setTimeout(() => res('stalled'), 2000))])
  a.stop()
  t.ok(r !== 'stalled' && r >= 12000, `streamed ${r} samples from ${N} pushed (expect ≥12000 pre-stop)`)
})

test('range options rejected on channel-changing ops', t => {
  let a = audio.from([tone(440, 0.2), tone(220, 0.2)], { sampleRate: 44100 })
  let err = null
  try { a.remix(1, { at: 0.05 }) } catch (e) { err = e }
  t.ok(/range/.test(err?.message), `remix with {at} throws (${err?.message})`)
})

test('expand hook: macro ops rewrite without stats', async t => {
  // Plugin-facing contract: expand receives no stats and rewrites into simpler edits
  let seen = null
  audio.op('_test_double', {
    params: ['times'],
    hidden: false,
    expand: ctx => { seen = ctx; return ['repeat', { times: ctx.times }] }
  })
  let a = audio.from([tone(440, 0.1)], { sampleRate: 44100 })
  a._test_double(1)
  t.is(a.length, 2 * Math.round(0.1 * 44100), 'expansion applied structurally')
  t.ok(!('stats' in seen), 'expand ctx carries no stats (pure macro)')
  // built-in macros migrated: descriptor tells the story
  t.ok(audio.op('fade').expand && audio.op('stretch').expand && audio.op('resample').expand && audio.op('crossfade').expand, 'macro ops declare expand')
  t.ok(audio.op('trim').resolve && audio.op('normalize').resolve, 'stat-conditioned ops keep resolve')
})

test('ensurePlan primes evicted pages of mix pull sources', async t => {
  let sr = 44100
  let src = audio.from([tone(440, 1, sr, 0.5)], { sampleRate: sr })
  // mock page cache + zero budget → all pages evicted
  let store = new Map()
  src.cache = {
    read: async i => store.get(i), write: async (i, d) => { store.set(i, d) },
    has: async i => store.has(i), evict: async () => {}, clear: async () => {}
  }
  src.budget = 0
  await audio.evict(src)
  t.ok(src.pages.every(p => p === null), 'source pages evicted')
  let target = audio.from([new Float32Array(sr)], { sampleRate: sr })
  target.mix(src)
  let out = (await target.read())[0]
  t.ok(rms(out) > 0.2, `mixed content restored from cache, not silence (rms ${rms(out).toFixed(3)})`)
})

test('effective format derives through edits (single home)', t => {
  let a = audio.from([tone(440, 0.1), tone(220, 0.1)], { sampleRate: 44100 })
  a.remix(1)
  t.is(a.channels, 1)
  a.resample(22050)
  t.is(a.sampleRate, 22050)
  t.is(a.channels, 1, 'both hooks fold through one derivation')
})

test('breakpoint curves: serializable automation ≡ function automation', async t => {
  let sr = 44100, src = tone(440, 1, sr, 0.8)
  let fn = t2 => -24 * Math.min(1, t2)                    // linear dive to -24dB
  let cv = { t: [0, 1], v: [0, -24] }                     // same shape as breakpoints
  let a = audio.from([src.slice()], { sampleRate: sr }); a.gain(fn)
  let b = audio.from([src.slice()], { sampleRate: sr }); b.gain(cv)
  let [ra, rb] = [(await a.read())[0], (await b.read())[0]]
  let maxDiff = 0
  for (let i = 0; i < ra.length; i++) maxDiff = Math.max(maxDiff, Math.abs(ra[i] - rb[i]))
  t.ok(maxDiff < 1e-6, `curve ≡ fn (maxDiff ${maxDiff})`)

  t.is(a.toJSON().edits.length, 0, 'fn edit omitted from JSON (not serializable)')
  t.is(b.toJSON().edits.length, 1, 'curve edit survives JSON')

  // engine-level: curves work on any op param (filter sweep)
  let c = audio.from([tone(4000, 1, sr, 0.5)], { sampleRate: sr })
  c.lowpass({ t: [0, 1], v: [10000, 100] })
  let out = (await c.read())[0]
  let head = rms(out.subarray(0, Math.round(0.2 * sr)))
  let tail = rms(out.subarray(Math.round(0.8 * sr)))
  t.ok(tail < head * 0.2, `curve sweeps filter cutoff (head ${head.toFixed(3)} → tail ${tail.toFixed(4)})`)
})

test('stat after undo restores source stats (wavearea undo/redo path)', async t => {
  let ch = new Float32Array(44100)
  ch.fill(0.9, 0, 22050); ch.fill(0.1, 22050)
  let a = audio.from([ch], { sampleRate: 44100 })
  let before = await a.stat('max')
  a.remove({ at: 0, duration: 0.5 })
  t.ok(Math.abs(await a.stat('max') - 0.1) < 1e-3, 'edited stats reflect remove')
  a.undo()
  t.is(await a.stat('max'), before, 'undo to zero edits restores source stats')
  let bins = await a.stat('max', { bins: Math.ceil(a.length / 1024) })
  t.ok(Math.abs(bins[0] - 0.9) < 1e-3, 'binned waveform restored')
  a.remove({ at: 0, duration: 0.5 })  // redo-equivalent: re-apply after undo
  t.ok(Math.abs(await a.stat('max') - 0.1) < 1e-3, 're-applied edit derives fresh stats')
})

test('mix/write past the first block — unranged position ops anchor at absolute 0', async t => {
  // opRange defaulted `at` to 0 per block, so mix/write restarted at every block
  // boundary: mix tiled the source's first BLOCK_SIZE samples across the whole file.
  // Fixed: unset `at` resolves to −blockOffset (absolute 0 in block-relative terms).
  let sr = 44100
  let ramp = new Float32Array(sr / 2)
  for (let i = 0; i < ramp.length; i++) ramp[i] = i / sr

  let a = audio.from([new Float32Array(sr)], { sampleRate: sr })
  a.mix(audio.from([ramp], { sampleRate: sr }))
  let pcm = (await a.read())[0]
  t.ok(Math.abs(pcm[5000] - 5000 / sr) < 1e-6, `mix source offset advances across blocks (${pcm[5000].toFixed(5)})`)
  t.ok(Math.abs(pcm[20000] - 20000 / sr) < 1e-6, 'deep into the source, still aligned')
  t.is(pcm[30000], 0, 'no source energy past its end (was tiled)')

  let b = audio.from([new Float32Array(sr).fill(0.5)], { sampleRate: sr })
  b.write(new Float32Array(3000).fill(-0.9))  // spans 3 blocks, default position
  let q = (await b.read())[0]
  t.ok(Math.abs(q[2000] + 0.9) < 1e-6, 'write covers its full span')
  t.is(q[3500], 0.5, 'untouched after data ends')

  // ranged behavior unchanged
  let c = audio.from([new Float32Array(sr).fill(0.5)], { sampleRate: sr })
  c.mix(audio.from([new Float32Array(sr).fill(0.3)], { sampleRate: sr }), { at: 0.2, duration: 0.3 })
  let r = (await c.read())[0]
  t.ok(Math.abs(r[Math.round(sr * 0.3)] - 0.8) < 0.01, 'ranged mix adds inside range')
  t.ok(Math.abs(r[Math.round(sr * 0.6)] - 0.5) < 0.01, 'ranged mix silent outside range')
})

// ── Sequential semantics: a structural op works on the processed audio before it ──
// Reference: render the processed audio, then apply the structural edit to plain arrays.

const sr0 = 8000
const dc = (v, n = sr0) => audio.from([new Float32Array(n).fill(v)], { sampleRate: sr0 })
const maxDiff = (a, b) => { let m = a.length === b.length ? 0 : Infinity; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i])); return m }

test('gain then insert: inserted audio stays unprocessed', async t => {
  let pcm = (await dc(0.5).gain(-6).insert(dc(0.5), { at: 0.5 }).read())[0]
  t.ok(Math.abs(pcm[100] - 0.5 * 10 ** (-6 / 20)) < 1e-6, `before splice: gained (${pcm[100]})`)
  t.is(pcm[sr0 / 2 + 100], 0.5, 'inserted: untouched')
  t.ok(Math.abs(pcm[sr0 + sr0 / 2 + 100] - 0.5 * 10 ** (-6 / 20)) < 1e-6, 'after splice: gained')
})

test('ranged gain then insert before it: the range follows its samples', async t => {
  let pcm = (await dc(0.5).gain(-60, { at: 0.5, duration: 0.25 }).insert(dc(0.5, sr0 / 4), { at: 0 }).read())[0]
  t.is(pcm[sr0 / 2 + 100], 0.5, 'old range position now holds unprocessed audio')
  t.ok(pcm[sr0 * 0.75 + 100] < 0.001, `range moved by the insert (${pcm[sr0 * 0.75 + 100]})`)
})

test('fade-out then pad: the fade stays on the original end', async t => {
  let pcm = (await dc(0.5).fade(0, 0.5).pad(0, 0.5).read())[0]
  t.ok(pcm[sr0 - 10] < 0.01, `original end faded (${pcm[sr0 - 10]})`)
  t.is(pcm[sr0 + 100], 0, 'padding is silence')
})

test('automation then remove: time follows the original samples', async t => {
  let pcm = (await dc(1).gain(t => t < 0.5 ? 0 : -60).remove({ at: 0, duration: 0.25 }).read())[0]
  t.ok(Math.abs(pcm[sr0 / 4 + 100]) < 0.01, `sample from 0.5s keeps its -60dB (${pcm[sr0 / 4 + 100]})`)
  t.ok(Math.abs(pcm[100] - 1) < 1e-6, 'sample from 0.25s keeps 0dB')
})

// Unbounded memory: any state restart shows, however long the warm-up
audio.op('runsum', { process: (input, output, ctx) => {
  for (let c = 0; c < input.length; c++) {
    let acc = (ctx.acc ??= [])[c] ?? 0
    for (let i = 0; i < input[c].length; i++) output[c][i] = acc += input[c][i]
    ctx.acc[c] = acc
  }
}})

test('stateful op then insert: contiguous stage reads keep state exact', async t => {
  let src = () => dc(1e-4, sr0 * 3)
  let summed = (await src().runsum().read())[0]
  let out = (await src().runsum().insert(0.25, { at: 2 }).read())[0]
  let expect = new Float32Array(summed.length + sr0 / 4)
  expect.set(summed.subarray(0, sr0 * 2)); expect.set(summed.subarray(sr0 * 2), sr0 * 2 + sr0 / 4)
  t.is(maxDiff(out, expect), 0, 'bit-exact vs render-then-splice, past the warm-up horizon')
})

test('filter then crop / reverse match render-then-edit', async t => {
  let src = () => audio.from([tone(440, 1, sr0)], { sampleRate: sr0 })
  let filtered = (await src().lowpass(1000).read())[0]
  let crop = (await src().lowpass(1000).crop({ at: 0.5, duration: 0.25 }).read())[0]
  t.ok(maxDiff(crop, filtered.subarray(sr0 / 2, sr0 * 0.75)) < 1e-4, `crop within warm-up tolerance (${maxDiff(crop, filtered.subarray(sr0 / 2, sr0 * 0.75))})`)
  let rev = (await src().lowpass(1000).reverse().read())[0]
  t.ok(maxDiff(rev, filtered.slice().reverse()) < 1e-4, `reverse within warm-up tolerance (${maxDiff(rev, filtered.slice().reverse())})`)
})

test('stream equals read across a baked prefix', async t => {
  let mk = () => audio.from([tone(440, 1, sr0)], { sampleRate: sr0 }).highpass(200).gain(-3).insert(dc(0.1, sr0 / 3), { at: 0.3 }).fade(0.1, 0.1)
  let flat = (await mk().read())[0], parts = []
  for await (let b of mk()) parts.push(b[0])
  let streamed = new Float32Array(parts.reduce((n, p) => n + p.length, 0)), o = 0
  for (let p of parts) { streamed.set(p, o); o += p.length }
  t.is(maxDiff(streamed, flat), 0, 'streamed output identical')
})

test('gain then trim: resolve-emitted crop bakes the prefix too', async t => {
  let x = new Float32Array(sr0).fill(0.5); x.fill(0, 0, sr0 / 4)
  let plain = audio.from([x], { sampleRate: sr0 }).trim(-40)
  let a = audio.from([x], { sampleRate: sr0 }).gain(-6).trim(-40)
  let pcm = (await a.read())[0]
  await plain.read()
  t.ok(a.duration < 1 && a.duration === plain.duration, `trims like the ungained source (${a.duration} vs ${plain.duration})`)
  t.ok(Math.abs(pcm[pcm.length - 100] - 0.5 * 10 ** (-6 / 20)) < 1e-6, 'gain applied')
})

test('stats after a baked prefix stay on the fast path and correct', async t => {
  let a = dc(0.5).gain(-6).crop({ at: 0.25, duration: 0.5 })
  let db = await a.stat('db')
  t.ok(Math.abs(db - 20 * Math.log10(0.5 * 10 ** (-6 / 20))) < 0.01, `db (${db})`)
})

test('markers and regions project through a baked prefix', async t => {
  let a = dc(0.5, sr0 * 2)
  a.markers = [{ time: 1, label: 'm' }]
  a.regions = [{ at: 1, duration: 0.5, label: 'r' }]
  a.gain(-6).insert(dc(0.5, sr0 / 2), { at: 0 })
  t.is(a.markers.map(m => m.time).join(), '1.5', 'marker shifted by the insert')
  t.is(a.regions.map(r => [r.at, r.duration].join('/')).join(), '1.5/0.5', 'region shifted by the insert')
})

test('an edited source inserted elsewhere streams with continuous state', async t => {
  let b = dc(1e-4, sr0 * 3).runsum()
  let own = (await b.read())[0]
  let out = (await dc(0, sr0 / 2).insert(b, { at: 0.25 }).read())[0]
  t.is(maxDiff(out.subarray(sr0 / 4, sr0 / 4 + own.length), own), 0, 'bit-exact vs its own render (no per-block re-warm)')
})

// ── Bake edge cases ──

const g6 = 0.5 * 10 ** (-6 / 20)
const cat = parts => { let o = new Float32Array(parts.reduce((n, p) => n + p.length, 0)), i = 0; for (let p of parts) { o.set(p, i); i += p.length }; return o }

test('bake: empty source, and splices at the start and at the very end', async t => {
  let empty = await audio.from([new Float32Array(0)], { sampleRate: sr0 }).gain(-6).insert(dc(0.5, 100), { at: 0 }).read()
  t.is(empty[0].length, 100, 'empty processed prefix + insert → only the insert')
  t.ok(empty[0].every(v => v === 0.5), 'inserted samples untouched')
  let a = (await dc(0.5, 1000).gain(-6).insert(dc(0.5, 10), { at: 0 }).insert(dc(0.5, 10), { at: 1010 / sr0 }).read())[0]
  t.is(a.length, 1020, 'lengths add')
  t.ok(a.subarray(0, 10).every(v => v === 0.5) && a.subarray(1010).every(v => v === 0.5), 'head and tail inserts untouched')
  t.ok(a.subarray(10, 1010).every(v => Math.abs(v - g6) < 1e-6), 'processed body in between')
})

test('bake: A → A — the same instance reads and streams identically twice', async t => {
  let a = dc(1e-4, sr0 * 3).runsum().insert(0.1, { at: 1 })
  let r1 = (await a.read())[0], r2 = (await a.read())[0]
  t.is(maxDiff(r1, r2), 0, 'two reads match')
  let s1 = [], s2 = []
  for await (let b of a) s1.push(b[0])
  for await (let b of a) s2.push(b[0])
  t.is(maxDiff(cat(s1), r1), 0, 'first stream matches read')
  t.is(maxDiff(cat(s2), r1), 0, 'second stream matches read')
})

test('bake: one edited source inserted twice reads exactly both times', async t => {
  let b = dc(1e-4, sr0 * 3).runsum()
  let own = (await b.read())[0]
  let out = (await dc(0, 10).insert(b, { at: 0 }).insert(b, { at: 3 }).read())[0]
  t.is(maxDiff(out.subarray(0, own.length), own), 0, 'first copy exact')
  t.is(maxDiff(out.subarray(sr0 * 3, sr0 * 3 + own.length), own), 0, 'second copy exact (cursor re-seeks to 0)')
})

test('bake: channel-changing, latency and resampling prefixes', async t => {
  let st = (await dc(0.5, 1000).remix(2).gain(-6).insert(audio.from([new Float32Array(10).fill(0.5), new Float32Array(10).fill(0.5)], { sampleRate: sr0 }), { at: 0 }).read())
  t.is(st.length, 2, 'stage keeps the widened channel count')
  t.ok(st.every(c => c.subarray(0, 10).every(v => v === 0.5) && Math.abs(c[500] - g6) < 1e-6), 'both channels: insert untouched, body processed')

  let mk = () => audio.from([tone(440, 1, sr0)], { sampleRate: sr0 }).pitch(2).insert(dc(0.25, sr0 / 4), { at: 0.5 })
  let flat = (await mk().read())[0], parts = []
  for await (let b of mk()) parts.push(b[0])
  t.is(maxDiff(cat(parts), flat), 0, 'latency stage (pitch): stream ≡ read')
  t.ok(flat.subarray(sr0 / 2, sr0 * 0.75).every(v => v === 0.25), 'insert after a latency stage lands aligned and untouched')

  let rs = (await dc(0.5).gain(-6).resample(16000).read())[0]
  t.is(rs.length, 16000, 'resampled prefix length')
  t.ok(rs.subarray(4, -4).every(v => Math.abs(v - g6) < 1e-5), 'resampled stage reads contiguous overlaps without re-seeking artifacts')
})

// ── A chain is its steps made one by one ──
// A stage's sound is what the stages before it make of the timeline, from its first sample to its last: it does not
// process what they give while their delay lines fill (the latency before it), nor hear them ring on past the end as the
// lines flush. `grid`, late by its frame, halves every other frame, counted from the first sample it is given, and adds
// a quarter of the sample a frame ahead: where its frames lie, and what it hears past the end, both show in what it
// gives. `ring` (a one-pole, no latency) rings on past its input's end. Each chain against its steps, each read whole
// and the next run on what was read: the same samples, read and streamed
const GRID = 64
audio.op('grid', { latency: GRID, process: (input, output, ctx) => {
  let st = ctx.grid ??= { n: 0, line: input.map(() => new Float32Array(GRID)) }
  for (let c = 0; c < input.length; c++) for (let i = 0, n = st.n; i < input[c].length; i++, n++) {
    let j = n % GRID, was = st.line[c][j]
    st.line[c][j] = input[c][i]
    output[c][i] = was * (Math.floor(n / GRID) % 2 ? .5 : 1) + .25 * input[c][i]
  }
  st.n += input[0].length
} })
audio.op('ring', { process: (input, output, ctx) => {
  let st = ctx.ring ??= input.map(() => 0)
  for (let c = 0; c < input.length; c++) for (let i = 0; i < input[c].length; i++) output[c][i] = st[c] = .98 * st[c] + input[c][i]
} })
test('a chain is its steps made one by one: a late stage after one that rings, after a late one, among others', async t => {
  let x = [Float32Array.from({ length: 5000 }, (_, i) => Math.sin(i / 7) + .3 * Math.sin(i * i))]
  for (let names of [['grid'], ['ring', 'grid'], ['grid', 'grid'], ['grid', 'ring', 'grid'], ['ring', 'grid', 'grid', 'ring']]) {
    let made = () => names.reduce((a, n) => a.run([n, {}]), audio.from(x, { sampleRate: sr0 }))
    let pcm = x
    for (let n of names) pcm = await audio.from(pcm, { sampleRate: sr0 }).run([n, {}]).read()
    t.is(maxDiff((await made().read())[0], pcm[0]), 0, `${names.join(' → ')}: read`)
    let parts = []
    for await (let b of made()) parts.push(b[0].slice())
    t.is(maxDiff(cat(parts), pcm[0]), 0, `${names.join(' → ')}: streamed`)
  }
})

test('bake: streaming a still-decoding source equals reading it decoded', async t => {
  let done = await audio('test/fixture.wav'), sr = done.sampleRate
  let ins = () => audio.from(Array.from({ length: done.channels }, () => new Float32Array(sr / 10).fill(0.25)), { sampleRate: sr })
  let flat = await done.clone().highpass(200).gain(-6).insert(ins(), { at: 0.05 }).read()
  let live = audio('test/fixture.wav').highpass(200).gain(-6).insert(ins(), { at: 0.05 }), parts = []
  for await (let b of live) parts.push(b[0])
  t.is(maxDiff(cat(parts), flat[0]), 0, 'recompiles during decode carry the stage cursor without seams')
})

test('bake: replacing the edits mid-stream (A → B) keeps streaming the new chain', async t => {
  let a = dc(0.5, sr0 * 4).gain(-6).insert(dc(0.1, sr0 / 4), { at: 1 }), parts = [], n = 0
  for await (let b of a) {
    parts.push(b[0])
    if (++n === 2) { a.undo(a.edits.length); a.run(['gain', { value: -12 }], ['insert', { source: dc(0.2, sr0 / 4), at: 3 }]) }
  }
  let out = cat(parts)
  t.is(out.length, sr0 * 4 + sr0 / 4, 'length follows the new chain')
  t.ok(Math.abs(out[sr0 * 2] - 0.5 * 10 ** (-12 / 20)) < 1e-6, `new gain after the switch (${out[sr0 * 2]})`)
  t.ok(out.subarray(sr0 * 3, sr0 * 3.25).every(v => v === Math.fround(0.2)), 'new insert untouched')
})

// ── Streaming guarantees over baked prefixes ──
// A baked prefix is read like any stream: contiguous reads continue its state, a jump
// (crop far in, reverse, seek) re-seeks with the same warm-up as seeking the prefix itself.
// runsum never forgets, so these pin the exact seek model, not just "close enough".

const collect = async it => { let p = []; for await (let b of it) p.push(b[0]); return cat(p) }

test('stream: a jump into a baked prefix equals seeking that prefix', async t => {
  let src = () => dc(1e-4, sr0 * 4).runsum()
  let seek = (await src().read({ at: 2, duration: 1 }))[0]
  t.is(maxDiff((await src().crop({ at: 2, duration: 1 }).read())[0], seek), 0, 'crop far into the effect ≡ read({at}) of the effect')
  t.is(maxDiff(await collect(src().crop({ at: 2, duration: 1 })), seek), 0, 'streamed crop ≡ the same seek')
})

test('stream: reverse over a long-memory effect is blockwise seeks, stream ≡ read', async t => {
  let T = sr0 * 3, n = audio.BLOCK_SIZE
  let src = () => dc(1e-4, T).runsum()
  let out = (await src().reverse().read())[0]
  t.is(maxDiff(await collect(src().reverse()), out), 0, 'stream ≡ read')
  t.is(maxDiff((await src().reverse().read())[0], out), 0, 'deterministic across renders')
  for (let o of [0, n * 10]) {
    let seek = (await src().read({ at: (T - o - n) / sr0, duration: n / sr0 }))[0]
    t.is(maxDiff(out.subarray(o, o + n), seek.slice().reverse()), 0, `output block at ${o} ≡ reversed seek into the effect`)
  }
})

test('stream: stream({at}) ≡ read({at}) on a baked chain, and a backward seek on the same instance', async t => {
  let mk = () => dc(1e-4, sr0 * 4).runsum().insert(dc(0.25, sr0 / 2), { at: 1 }).fade(0.1, 0.1)
  for (let at of [0.5, 1.25, 3]) {
    let read = (await mk().read({ at }))[0]
    t.is(maxDiff(await collect(mk().stream({ at })), read), 0, `stream({at: ${at}}) ≡ read({at: ${at}})`)
  }
  let a = mk()
  await collect(a.stream({ at: 3 }))
  t.is(maxDiff(await collect(a.stream({ at: 0.5 })), (await mk().read({ at: 0.5 }))[0]), 0, 'seek back on a used instance ≡ fresh seek')
})

test('stream: a reversed effect over a huge virtual length streams without materializing', async t => {
  let a = audio.from([new Float32Array(1e6).fill(0.5)], { sampleRate: 44100 }).repeat(600).gain(-3).reverse()
  let err = null
  try { await a.read() } catch (e) { err = e }
  t.ok(/too large/i.test(err?.message), 'too large to materialize')
  let blocks = 0, ok = true
  for await (let b of a.stream()) { ok &&= b[0].every(v => Math.abs(v - 0.5 * 10 ** (-3 / 20)) < 1e-6); if (++blocks === 16) break }
  t.is(blocks, 16, 'first blocks stream')
  t.ok(ok, 'streamed blocks carry the processed samples')
})

test('stream: reverse and far crop while the source is still decoding ≡ decoded read', async t => {
  let done = await audio('test/fixture.wav')
  let cut = Math.min(0.3, done.duration / 2)
  for (let [name, chain] of [['reverse', a => a.runsum().reverse()], ['crop', a => a.runsum().crop({ at: cut })], ['splice', a => a.runsum().remove({ at: cut, duration: cut / 2 })]]) {
    let flat = (await chain(done.clone()).read())[0]
    t.is(maxDiff(await collect(chain(audio('test/fixture.wav'))), flat), 0, `${name}: live ≡ decoded`)
  }
})

test('stream: seeks and crops at the final boundary of a baked chain', async t => {
  let T = sr0 * 4, src = () => dc(1e-4, T).runsum()
  let last = (await src().read({ at: (T - 1) / sr0 }))[0]
  t.is(last.length, 1, 'one sample left before the end')
  t.is(maxDiff((await src().crop({ at: (T - 1) / sr0 }).read())[0], last), 0, 'crop to the last sample ≡ seek to it')
  let mk = () => src().insert(dc(0.25, sr0 / 2), { at: 1 })
  t.is((await collect(mk().stream({ at: 4.5 }))).length, 0, 'stream({at: end}) yields nothing')
  t.is((await mk().read({ at: 4.5 }))[0].length, 0, 'read({at: end}) is empty')
})

// Block stats (1024 samples a block) remap through a plan only where each segment ends on a block edge or at its
// source's end: a segment ending inside a block would read that block's samples past it. Here 0–1 s is a sine at
// 0.25 and 1–2 s the same at full scale; 1 s at 8 kHz ends inside block 7
test('stats remap — a crop from 0 or a remove ending inside a block measures only what stays', async t => {
  let SR = 8000, x = Float32Array.from({ length: SR * 2 }, (_, i) => (i < SR ? .25 : 1) * Math.sin(2 * Math.PI * 300 * i / SR))
  let peak = async a => Math.max(...(await a.read())[0].map(Math.abs))
  t.ok(Math.abs(await peak(audio.from([x], { sampleRate: SR }).crop({ at: 0, duration: 1 }).normalize(0)) - 1) < 1e-3, 'crop from 0: normalized by its own peak')
  // the loud second removed: what stays is the quiet first
  t.ok(Math.abs(await peak(audio.from([x], { sampleRate: SR }).remove({ at: 1, duration: 1 }).normalize(0)) - 1) < 1e-3, 'remove: the removed audio no longer counts')
  // block-aligned (1024 samples), the remap stands: the same answer, quickly
  let aligned = Float32Array.from({ length: 4096 }, (_, i) => (i < 2048 ? .25 : 1) * Math.sin(i / 7))
  t.ok(Math.abs(await peak(audio.from([aligned], { sampleRate: SR }).crop({ at: 0, duration: 2048 / SR }).normalize(0)) - 1) < 1e-3, 'aligned crop')
})

// mix: how much of an edit's output is heard, the rest its input lined up with it (1 by default). An op's own `mix` (an
// effect's dry/wet) is its own; structural and channel-changing edits take none
test('mix — an edit blended with its input: a share, a curve over time, through latency, resolve and patches', async t => {
  let sr = 8000, n = audio.BLOCK_SIZE, dc = (v, s = 1) => audio.from([new Float32Array(s * sr).fill(v)], { sampleRate: sr })
  let all = async a => (await a.read())[0], near = (x, v) => Math.abs(x - v) < 1e-6
  // −20 dB is ×0.1 exactly: half of it heard is 0.5·0.5 + 0.5·0.05
  t.ok((await all(dc(.5).gain(-20, { mix: .5 }))).every(x => near(x, .275)), 'a share: dry + mix·(wet − dry)')
  // off over 0.5–1 s with 10 ms ramps outside: the input there, the edit elsewhere
  let off = await all(dc(.5, 2).gain(-20, { mix: { t: [.49, .5, 1, 1.01], v: [1, 0, 0, 1] } }))
  t.ok(off.slice(.5 * sr, sr).every(x => near(x, .5)) && off.slice(0, .49 * sr).every(x => near(x, .05)) && off.slice(1.01 * sr).every(x => near(x, .05)), 'a curve: off where it is 0')
  t.ok(near(off[Math.round(.495 * sr)], .275), 'halfway down its ramp, half of each')
  // a function of the time: sampled every 128 samples, straight between
  let fn = await all(dc(.5, 2).gain(-20, { mix: t => t < 1 ? 0 : 1 }))
  t.ok(fn.slice(0, .95 * sr).every(x => near(x, .5)) && fn.slice(1.05 * sr).every(x => near(x, .05)), 'a function: the input, then the edit')
  // no samples, nothing to blend
  t.is((await all(audio.from([new Float32Array(0)], { sampleRate: sr }).gain(-20, { mix: .5 }))).length, 0, 'empty')
  // a lookahead limiter delays what it plays: the input is delayed as much, so none of it is the input exactly
  let x = Float32Array.from({ length: sr }, (_, i) => .5 * Math.sin(i / 3))
  t.is(await all(audio.from([x], { sampleRate: sr }).limiter({ ceiling: -12, mix: 0 })), x, 'through latency, aligned')
  // a whole render (roomtone reads all of it at once) blended alike, by its curve over time
  let quiet = Float32Array.from({ length: 2 * sr }, (_, i) => i % sr < sr / 2 ? .5 * Math.sin(i / 5) : 1e-4 * Math.sin(i))
  let room = audio.from([quiet], { sampleRate: sr }).roomtone(), [full] = await room.read()
  let [ramped] = await audio.from([quiet], { sampleRate: sr }).roomtone({ mix: { t: [.9, 1], v: [0, 1] } }).read()
  t.ok(ramped.subarray(0, .9 * sr).every((x, i) => x === quiet[i]) && ramped.subarray(sr).every((x, i) => x === full[sr + i]), 'a whole render: its input, then all of it')
  // resolved ops (normalize emits a gain) carry it on
  let peak = async a => Math.max(...(await all(a)).map(Math.abs)), sine = () => audio.from([x], { sampleRate: sr }), top = Math.max(...x.map(Math.abs))
  let [none, half] = [await peak(sine().normalize(0, { mix: 0 })), await peak(sine().normalize(0, { mix: .5 }))]
  t.ok(Math.abs(none - top) < 1e-3 && Math.abs(half - (top + 1) / 2) < 1e-3, `normalize: what it emits blended (${none}, ${half})`)
  // an op's own mix param is its own: handed to it, not blended
  audio.op('fix-own-mix', { params: ['mix'], process: (i, o, ctx) => o[0].fill(ctx.mix) })
  audio.op('fix-no-mix', { process: (i, o, ctx) => o[0].fill(ctx.mix ?? 1) })
  t.ok((await all(dc(0).run(['fix-own-mix', { mix: .3 }]))).every(x => near(x, .3)), "the op's own")
  t.ok((await all(dc(0).run(['fix-no-mix', { mix: .25 }]))).every(x => near(x, .25)), 'the engine\'s: not handed to the op')
  // a mix changed while it streams ramps across the next block, as a param patched does
  let a = dc(.5, 1).gain(-20, { mix: 1 }), s = a.stream()
  t.ok((await s.next()).value[0].every(x => near(x, .05)), 'all of it')
  a.edits[0][1].mix = 0; a.version++
  let r = (await s.next()).value[0]
  t.ok(near(r[0], .05) && r[n - 1] > .49 && r.every((x, i) => !i || x >= r[i - 1] - 1e-9), 'ramped up to the input')
  t.ok((await s.next()).value[0].every(x => near(x, .5)), 'then the input')
  // what it can't take
  t.throws(() => dc(1).remove({ at: 0, d: .1, mix: .5 }), /keep the timeline/, 'structural')
  t.throws(() => dc(1).gain(-3, { mix: 2 }), /a share, 0 to 1/, 'over 1')
})

// An edit made once ahead from its whole input (a model's pass, a codec's round trip) is made again when a sound an
// edit before it reads is edited: its input changes though the instance's own edits don't
test('prepared — made again when a sound it reads is edited', async t => {
  let sr = 44100, sound = v => audio.from([Float32Array.from({ length: sr }, (_, i) => v * Math.sin(i / 10))], { sampleRate: sr })
  let b = sound(.5), a = sound(.1).insert(b, { at: .5 }).codec('mp3')
  let peak = async () => { let [x] = await a.read({ at: .6, duration: .5 }); return x.reduce((m, v) => Math.max(m, Math.abs(v)), 0) }
  let loud = await peak()
  b.gain(-20)
  let quiet = await peak()
  t.ok(loud > .4 && quiet < .1, `the codec hears the inserted sound turned down: ${loud.toFixed(3)} → ${quiet.toFixed(3)}`)
})

// prepared(): made once over the input, its channels the edit's `channel`; an edit after it, the samples it reads the same,
// makes nothing again (one that changes them does: the codec's test above); an empty input passes as it is, nothing made
test('prepared — made once, not again for an edit after it; its channels; nothing for none', async t => {
  let made = [], MADE = Symbol('t.made')
  audio.op('_test_prepared', { hidden: true, params: ['k'], prepare: prepared(MADE, o => `${o.k ?? 1}`, (pcm, sr, o) => (made.push(pcm.length), pcm.map(x => x.map(v => v * (o.k ?? 1))))), process: playback('_test_prepared', MADE) })
  let x = Float32Array.from({ length: 1000 }, (_, i) => Math.sin(i / 10)), y = x.map(v => v / 2)
  let a = audio.from([x, y], { sampleRate: 1000 }).run(['_test_prepared', { k: 2 }])
  let [l, r] = await a.read()
  t.is([l[10], r[10], made], [Math.fround(x[10] * 2), Math.fround(y[10] * 2), [2]], 'both channels, made once')
  a.gain(0)
  await a.read()
  t.is(made, [2], 'an edit after it: its input the same, nothing made')
  let b = audio.from([x, y], { sampleRate: 1000 }).run(['_test_prepared', { channel: 1 }])
  let [l2, r2] = await b.read()
  t.is([l2[10], r2[10], made.at(-1)], [x[10], y[10], 1], 'channel 1 alone: one channel made, the other as it was')
  await audio.from([new Float32Array(0)], { sampleRate: 1000 }).run(['_test_prepared', {}]).read()
  t.is(made, [2, 1], 'an empty input: nothing made')
})

// tailed(): an op's decay as a pad after its hidden twin, none where there is no decay
test('tailed — the decay a pad after the twin, none for none', t => {
  t.is(tailed('_x', { a: 1 }, 0.5), [['pad', { before: 0, after: 0.5 }], ['_x', { a: 1 }]])
  t.is(tailed('_x', { a: 1 }, 0), [['_x', { a: 1 }]])
})

// The length is the edits' over what they read now: a sound inserted and then cropped shortens the one it is in
test('length — follows a sound an edit reads, edited after', async t => {
  let sr = 1000, s = (v, n) => audio.from([new Float32Array(n).fill(v)], { sampleRate: sr })
  let b = s(.5, 1000), a = s(.1, 2000).insert(b, { at: .5 })
  t.is(a.length, 3000, 'with all of it')
  b.crop({ at: 0, duration: .25 })
  t.is(a.length, 2250, 'the inserted sound cropped')
  t.is(a.duration, 2.25)
  t.is((await a.read())[0].length, 2250, 'as read')
})

// A range given by its duration alone starts at 0, as the engine reads it for every op (plan.js opRange, core.js ranged):
// each op that reads its range itself renders { duration } as { at: 0, duration }, sample for sample
test('range — a duration alone starts at 0, in every op that reads its own range', { timeout: 60000 }, async t => {
  let sr = 48000, n = 2 * sr, seed = 1, rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647 - 0.5
  let x = Float32Array.from({ length: n }, (_, i) => (i % 4800 < 200 ? 0.9 : 0.05) * Math.sin(2 * Math.PI * 220 * i / sr) + 0.02 * rnd())
  let other = Float32Array.from({ length: n }, (_, i) => 0.3 * Math.sin(2 * Math.PI * 330 * i / sr))
  // every ranged op, and normalize, which resolves its range; repair asks for `at` itself, crossfade's duration is its length
  let args = { gain: { value: -6 }, fade: { in: 0.1 }, mix: { source: [other, other] }, write: { data: [other, other] },
    ceiling: { limit: -12 }, pan: { value: 0.5 }, _stretch_dsp: null, pitch: { semitones: 3 }, spectral: { band: [500, 2000], gain: -20 },
    repair: null, formant: { semitones: 3 }, crossfade: null, denoise: { noise: { at: 1.5, duration: 0.4 } }, declick: {},
    phase: { angle: 90 }, azimuth: { delay: 0.5 }, deconstruct: { tonal: -12 }, normalize: { target: -6, mode: 'lufs' } }
  let ranged = Object.keys(audio.op()).filter(k => audio.op(k).ranged)
  t.is(ranged.filter(k => !(k in args)), [], 'each ranged op is listed here')
  let off = {}
  for (let [name, o] of Object.entries(args)) {
    if (!o) continue
    let read = r => audio.from([x, x.slice()], { sampleRate: sr }).run([name, { ...o, ...r }]).read()
    let [a, b] = [await read({ duration: 1 }), await read({ at: 0, duration: 1 })]
    let d = 0; for (let c = 0; c < 2; c++) for (let i = 0; i < a[c].length; i++) d = Math.max(d, Math.abs(a[c][i] - b[c][i]))
    if (d) off[name] = d
  }
  t.is(off, {}, '{ duration: 1 } as { at: 0, duration: 1 }, sample for sample (the most any op parts by, if any)')
})

// A whole render on chosen channels is handed those alone, the others kept as they came, as a pipeline stage is
// (applyProcs): roomtone fills the digital silence of the channel chosen, not the other's (it filled both)
test('whole render – on chosen channels: those alone, the others as they came', async t => {
  let sr = 8000, x = Float32Array.from({ length: 3 * sr }, (_, i) => i >= 2 * sr ? 0 : i % sr < sr / 2 ? .5 * Math.sin(i / 5) : 1e-4 * Math.sin(i))
  let [mono] = await audio.from([x], { sampleRate: sr }).roomtone().read()
  t.ok(mono.subarray(2 * sr).some(v => v !== 0), 'roomtone fills the last second here')
  let [l, r] = await audio.from([x, x.slice()], { sampleRate: sr }).roomtone({ channel: 1 }).read()
  t.ok(l.every((v, i) => v === x[i]), 'channel 0 as it came, its silence kept')
  t.ok(r.every((v, i) => v === mono[i]), 'channel 1 as roomtone makes it alone')
})

// ── Documents (toJSON, audio(doc)) ───────────────────────────────────

// JSON holds no ±Infinity or NaN: JSON.stringify writes null, and a saved gain(-Infinity), silence, would read back at
// unity gain. A document writes them { $number } and says its form (schemaVersion 3); audio(doc) reads them back
test('documents: ±Infinity and NaN written { $number }, read back by audio(doc); the form said; nothing copied without one', async t => {
  let file = new URL('fixture.wav', import.meta.url).pathname
  let a = (await audio(file)).gain(-Infinity), json = JSON.parse(JSON.stringify(a))
  t.is(json.edits[0], ['gain', { value: { $number: '-Infinity' } }], 'written as { $number }')
  t.is(json.schemaVersion, 3, 'its form')
  let b = audio(json)
  t.is(b.edits[0], ['gain', { value: -Infinity }], 'read back')
  t.ok((await b.read())[0].every(v => v === 0), 'its render: silence')
  // an op of the user's: every number of its options, at any depth, a curve's too
  audio.op('docmine', { params: ['x'], process: (i, o) => { for (let c = 0; c < i.length; c++) o[c].set(i[c]) } })
  try {
    let o = { x: Infinity, y: [-Infinity, 1, NaN], z: { w: { n: NaN } }, v: { t: [0, 1], v: [0, -Infinity] } }
    let c = (await audio(file)).run(['docmine', o]), back = audio(JSON.parse(JSON.stringify(c))).edits[0][1]
    t.ok(Object.is(back.x, Infinity) && Object.is(back.y[0], -Infinity) && back.y[1] === 1 && Object.is(back.y[2], NaN) && Object.is(back.z.w.n, NaN) && Object.is(back.v.v[1], -Infinity), 'each as it was')
    // in code, run() takes what it is given: an object shaped as the tag is the user's object
    t.is((await audio(file)).run(['docmine', { x: { $number: 'Infinity' } }]).edits[0][1].x, { $number: 'Infinity' }, 'run() given the tag in code: the object itself')
  } finally { delete audio.op().docmine; delete audio.fn.docmine }
  let g = (await audio(file)).gain(-3).pad(0.1).gain({ value: { t: [0, 1], v: [0, -6] } })
  t.ok(g.toJSON().edits.every((e, i) => e === g.edits[i]), 'an edit without such a value: the edit itself, nothing copied')
  // a document of the form 2.16 and earlier wrote: no schemaVersion, null where JSON put it
  t.is(audio({ ...json, schemaVersion: undefined, edits: [['gain', { value: null }]] }).edits[0], ['gain', { value: null }], 'the form before: null as null')
})

// A reader older than a document cannot know what its later form means: the document is refused at the load, both forms
// named, before its source is opened
test('documents: a form later than the reader\'s refused at the load, naming both', async t => {
  let file = new URL('fixture.wav', import.meta.url).pathname, json = JSON.parse(JSON.stringify((await audio(file)).gain(-3)))
  t.throws(() => audio({ ...json, schemaVersion: 4 }), /the document is schemaVersion 4; audio \S+ reads schemaVersion 3 and earlier/)
  t.throws(() => audio({ ...json, schemaVersion: '2' }), /schemaVersion "2"/, 'a form that is not one')
  t.is(audio({ ...json, schemaVersion: 1 }).edits, [['gain', { value: -3 }]], 'an earlier one read')
})

// Form 3's deepfilter and rnnoise read a limit of 0 as nothing taken and Infinity as none (@audio/neural-denoise 0.8); an
// earlier form's 0 was none, and reads back as Infinity: what the document said, said as form 3 says it. deepfilter's
// 0, and rnnoise's 0 or under (its host clamped one under 0 to 0), by name or by place (an op not loaded holds its
// values so); any other value, any other op, and a form 3 document as written
test('documents: an earlier form\'s deepfilter(0), rnnoise(0), its limit of none, read back as Infinity; form 3\'s 0 as 0', async t => {
  let file = new URL('fixture.wav', import.meta.url).pathname
  let edits = [['deepfilter', { limit: 0 }], ['deepfilter', { args: [0] }], ['rnnoise', { args: [0] }], ['rnnoise', { limit: -3 }], ['rnnoise', { limit: '0db' }],
    ['deepfilter', { limit: 12, floor: 0 }], ['rnnoise', { args: [16] }], ['gain', { value: 0 }], ['deepfilter', {}]]
  let none = [['deepfilter', { limit: Infinity }], ['deepfilter', { args: [Infinity] }], ['rnnoise', { args: [Infinity] }], ['rnnoise', { limit: Infinity }], ['rnnoise', { limit: Infinity }],
    ['deepfilter', { limit: 12, floor: 0 }], ['rnnoise', { args: [16] }], ['gain', { value: 0 }], ['deepfilter', {}]]
  let doc = { source: file, edits, sampleRate: 44100 }, { docEdits } = await import('../core.js')
  for (let form of [undefined, 1, 2]) t.is(docEdits({ ...doc, schemaVersion: form }), none, `form ${form ?? 'none (2.16 and earlier)'}: a limit of none Infinity`)
  t.is(docEdits({ ...doc, schemaVersion: 3 }), edits, 'form 3: as written')
  // an edit as the CLI's --edits also reads one, an object naming its op
  let objects = [{ type: 'deepfilter', limit: 0 }, { op: 'rnnoise', args: [0] }, { name: 'deepfilter', limit: 12 }, { type: 'gain', value: 0 }]
  t.is(docEdits({ edits: objects, schemaVersion: 2 }), [{ type: 'deepfilter', limit: Infinity }, { op: 'rnnoise', args: [Infinity] }, objects[2], objects[3]], 'an edit as an object, form 2: a limit of none Infinity')
  t.is(docEdits({ edits: objects, schemaVersion: 3 }), objects, 'an edit as an object, form 3: as written')
  let saved = JSON.parse(JSON.stringify((await audio(file)).deepfilter(0).deepfilter(Infinity)))
  t.is([saved.schemaVersion, saved.edits], [3, [['deepfilter', { limit: 0 }], ['deepfilter', { limit: { $number: 'Infinity' } }]]], 'written: form 3, 0 and Infinity as they are')
  t.is(audio(saved).edits, [['deepfilter', { limit: 0 }], ['deepfilter', { limit: Infinity }]], 'read back as written')
  t.is(audio({ ...saved, schemaVersion: 2 }).edits, [['deepfilter', { limit: Infinity }], ['deepfilter', { limit: Infinity }]], 'the same, said to be form 2: both none')
})

// The summary toJSON writes beside the edits (channels, duration) is what can be said before their ops load: a trim or
// a normalize after spectral measures through spectral, whose module loads at the first read: the edits are written
// whole, the length null till then (in a process of its own: an op's module, once loaded, stays loaded)
test('documents: toJSON before an op\'s module loads: the edits whole, a length not yet known null', async t => {
  let { execFileSync } = await import('child_process')
  let script = `import audio from './audio.js'; let x = () => audio.from([new Float32Array(22050).fill(0.1)], { sampleRate: 44100 })
    let a = x().spectral([200, 400], -6).normalize(-3), b = x().spectral([200, 400], -6).trim(), say = s => { let j = JSON.parse(JSON.stringify(s)); return [j.edits.map(e => e[0]), j.channels, j.duration] }
    console.log(JSON.stringify([say(a), say(b)])); await a.read(); await b.read(); console.log(JSON.stringify([say(a), say(b)])); process.exit(0)`
  let [before, after] = execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: new URL('..', import.meta.url), encoding: 'utf8' }).trim().split('\n').map(l => JSON.parse(l))
  t.is(before, [[['spectral', 'normalize'], 1, null], [['spectral', 'trim'], 1, null]], 'before the load: the edits whole, the width, the length null')
  t.ok(after.every(([, , d]) => d > 0), `once loaded, the length: ${after.map(s => s[2])}`)
})

// A sound an edit takes (a mix's source) is written as a document of its own: read back, it is a sound again, as it
// was; one made from samples has no source to restore it from
test('documents: a sound in an edit read back as a sound; one made from samples refused at the load', async t => {
  let file = new URL('fixture.wav', import.meta.url).pathname
  let a = (await audio(file)).mix((await audio(file)).gain(-6).reverse(), 0.1), json = JSON.parse(JSON.stringify(a))
  t.is(json.edits[0][1].source.edits, [['gain', { value: -6 }], ['reverse', {}]], 'the source written as its document')
  let [x] = await a.read(), [y] = await audio(json).read()
  t.ok(x.length === y.length && x.every((v, i) => v === y[i]), 'read back, the same render')
  let p = (await audio(file)).mix(audio.from([tone(220, 0.1)], { sampleRate: 44100 }))
  t.throws(() => audio(JSON.parse(JSON.stringify(p))), /mix: a sound made from samples/)
})

// ── Values a render can hold (plan.js judge, long, returned) ─────────

const says = f => { try { f(); return null } catch (e) { return e instanceof RangeError ? e.message : `${e.constructor.name}: ${e.message}` } }
const saysAt = async f => { try { await f(); return null } catch (e) { return e.message } }

// ±Infinity and NaN in an edit of a built-in op are refused at the call, naming the op, the option and the value, but
// where the op declares that one means something (its `nonfinite`), judged once its options are normalized: at any depth
// of its arrays and plain objects, as text that is a number, at a curve's points. A pad of Infinity has no end, a filter
// at Infinity Hz renders NaN
test('non-finite values: every built-in op refuses ±Infinity and NaN at the call, but where it declares a meaning', t => {
  let a = () => audio.from([tone(440, 0.1)], { sampleRate: 44100 }), n = 0, wrong = []
  for (let [name, d] of Object.entries(audio.op())) {
    if (!builtin.has(d) || d.hidden || d.nonfinite === true) continue
    for (let k of (d.params ?? []).map(p => p.replace(/^\.\.\./, ''))) for (let v of [Infinity, -Infinity, NaN]) {
      let nf = typeof d.nonfinite === 'function' ? d.nonfinite(k, {}) : d.nonfinite?.[k]
      if (nf === true || nf?.[String(v)]) continue
      let m = says(() => a().run([name, { [k]: v }])); n++
      if (!m?.startsWith(`${name}: ${k} is `)) wrong.push(`${name}(${k}: ${v}): ${m ?? 'taken'}`)
    }
  }
  t.is(wrong, [], `${n} values refused, each naming its op and option`)
  t.is(says(() => a().gain(Infinity)), 'gain: value is a finite number or -Infinity (silence), not Infinity', 'what it takes said')
  t.is(says(() => a().pad(0, Infinity)), 'pad: after is a finite number, not Infinity')
  t.is(says(() => a().repeat(Infinity)), 'repeat: times is a finite number, not Infinity')
  t.is(says(() => a().gain(-3, { at: Infinity })), 'gain: at is a finite number, not Infinity', 'a range\'s too, the op named')
  t.is(says(() => a().gain(-3, { d: NaN })), 'gain: duration is a finite number, not NaN', 'an option as normalized: d is duration')
  t.is(says(() => a().run(['gain', { value: -3, d: Infinity }])), 'gain: duration is a finite number, not Infinity', 'run() too, its edit normalized first')
  t.is(says(() => a().run(['pad', { args: [Infinity] }])), 'pad: before is a finite number, not Infinity', 'values by position, as the params they are placed in')
  t.is(says(() => a().spectral([200, NaN], -20)), 'spectral: band holds finite numbers or Infinity (to the top of the spectrum) or -Infinity (from 0 Hz), not NaN', 'in an array: what it holds')
  t.is(says(() => a().spectral([200, Infinity], -20)), null, "a band's edge at Infinity: the top of the spectrum, as [200, sampleRate / 2] reads")
  t.is(says(() => a().warp([[0, 0], [0.05, NaN], [0.1, 0.1]])), 'warp: markers holds finite numbers, not NaN', 'in an array of arrays')
  t.is(says(() => a().denoise({ noise: { at: 0, duration: Infinity } })), 'denoise: noise holds finite numbers, not Infinity', 'in a plain object')
  t.is(says(() => a().run(['paste', { at: Infinity }])), 'paste: at is a finite number, not Infinity', 'before its context is asked')
  t.is(says(() => a().gain(-Infinity, { unit: 'linear' })), 'gain: value is a finite number, not -Infinity', 'a multiplier of -Infinity: no silence, a product of none')
  // samples, a sound and a function are not read at the call; options a function of the user's takes are its own
  t.is(says(() => a().write([0.5, -Infinity])), null, 'samples given to write: theirs')
  t.is(says(() => a().transform((i, o) => o, { level: Infinity })), null, 'transform: its options its function\'s')
  t.is(says(() => a().filter((d, p) => {}, { cutoff: -Infinity })), null, 'a filter of the user\'s: the same')
  t.is(says(() => a().plugin('Some Plugin', { tail: Infinity, feedback: Infinity })), null, 'a native plugin: its tail endless, its parameters its own')
  t.is(says(() => a().plugin('Some Plugin', { tail: -Infinity })), 'plugin: tail is a finite number or Infinity (endless: audio.TAIL seconds rendered), not -Infinity')
  t.is(says(() => a().align(audio.from([tone(440, 0.1)], { sampleRate: 44100 }), { within: -Infinity })), 'align: within is a finite number or Infinity (no bound on the lag), not -Infinity', 'a bound: Infinity none, -Infinity refused')
  // an op of the user's takes what it is given, under a name of its own or a built-in's
  audio.op('nfmine', { params: ['level'], process: (i, o) => { for (let c = 0; c < i.length; c++) o[c].set(i[c]) } })
  let pad = audio.op('pad')
  try {
    t.is(says(() => a().nfmine(Infinity)), null, "an op of the user's: Infinity its own")
    t.is(says(() => a().run(['nfmine', { level: [-Infinity, 'Infinity', { t: [0, 1], v: [0, NaN] }] }])), null, 'text, a curve: its own')
    audio.op('pad', { params: ['before', 'after'], plan: s => s })
    t.is(says(() => a().pad(Infinity)), null, "one in place of a built-in's: the user's")
  } finally { delete audio.op().nfmine; delete audio.fn.nfmine; audio.op('pad', pad) }
})

// Three values that mean nothing their op can say: a separation of Infinity is NaN where a median is 0, a floor of
// Infinity the limit of Infinity again, a curve to -Infinity -Infinity from its first point
test('non-finite values: a curve\'s points are finite; deconstruct\'s separation and deepfilter\'s floor too', t => {
  let a = () => audio.from([tone(440, 0.1)], { sampleRate: 44100 })
  t.is(says(() => a().gain({ value: { t: [0, 1], v: [0, -Infinity] } })), 'gain: value is a curve of finite numbers, not -Infinity (silence: -Infinity as the value itself, a fade to ramp to it)')
  t.is(says(() => a().gain({ value: { t: [0, 1], v: [0, NaN] } })), 'gain: value is a curve of finite numbers, not NaN')
  t.is(says(() => a().gain({ value: { t: [0, Infinity], v: [0, -6] } })), 'gain: value is a curve of finite numbers, not Infinity', 'its times too')
  t.is(says(() => a().gain({ value: { t: Float64Array.of(0, 1), v: Float32Array.of(0, NaN) } })), 'gain: value is a curve of finite numbers, not NaN', 'of typed arrays')
  t.is(says(() => a().gain({ value: { t: [0, 1], v: [0, 'Infinity'] } })), "gain: value is a curve of finite numbers, not 'Infinity'", 'as text')
  t.is(says(() => a().deconstruct(0, -Infinity, 0, { separation: Infinity })), 'deconstruct: separation is a finite number, not Infinity')
  t.is(says(() => a().deepfilter({ floor: Infinity })), 'deepfilter: floor is a finite number, not Infinity')
  t.is(says(() => a().gain(-Infinity)), null, 'gain(-Infinity) itself: silence')
})

// Text a number is written in is judged as that number (a value from a JSON document, a form, a text box): pad('Infinity')
// has no end, lowpass('Infinity') renders NaN; a word is the op's to read, and a filter reads its values as it renders:
// one that is no number is refused there, in the same form
test('non-finite values: text that is a number judged as it; a word read by its op, a filter refusing one that is no number', async t => {
  let a = () => audio.from([tone(440, 0.1)], { sampleRate: 44100 })
  t.is(says(() => a().pad('Infinity')), "pad: before is a finite number, not 'Infinity'")
  t.is(says(() => a().pad('1e999')), "pad: before is a finite number, not '1e999'", 'past the largest double')
  t.is(says(() => a().lowpass(' -Infinity ')), "lowpass: freq is a finite number, not ' -Infinity '")
  t.is(says(() => a().gain('-Infinity')), null, "'-Infinity' to gain: silence, as the number")
  t.ok((await a().gain('-Infinity').read())[0].every(v => v === 0), 'and renders it')
  t.is(says(() => a().gain(-6, { unit: 'linear' }).codec('mp3').normalize('podcast')), null, 'words: their ops\'')
  t.is(await saysAt(() => a().eq(1000, 'inf').read()), "eq: gain is a finite number, not 'inf'", 'a word to a filter, refused as it renders')
  t.is(await saysAt(() => a().lowpass('1e999hz').read()), "lowpass: freq is a finite number, not '1e999hz'")
  t.is(await saysAt(() => a().filter('highpass', '300hz').read()), "filter: freq is a finite number, not '300hz'", 'through filter, named so')
  let [x] = await a().lowpass('300').read(), [y] = await a().lowpass(300).read()
  t.ok(x.every((v, i) => v === y[i]), "lowpass('300'): as lowpass(300)")
})

// What reads a value once reads it in place: a curve's points once each, samples and a sound not at all, nothing copied
// (a curve of 10^5 points, a write of 10^6 numbers: one walk, none)
test('non-finite values: a curve read once, in place; samples not read', t => {
  let a = () => audio.from([tone(440, 0.1)], { sampleRate: 44100 })
  // an array that counts its reads: by index, and any method or iterator (a copy, a second walk)
  let watched = xs => { let seen = { reads: 0, other: [] }; return [new Proxy(xs, { get(x, k, r) { if (/^\d+$/.test(String(k))) seen.reads++; else if (typeof k === 'symbol' || typeof x[k] === 'function') seen.other.push(String(k)); return Reflect.get(x, k, r) } }), seen] }
  let [t1, st] = watched([0, 0.5, 1]), [v1, sv] = watched([0, -3, -6])
  a().gain({ value: { t: t1, v: v1 } })
  t.ok(st.reads <= 4 && sv.reads === 3 && !st.other.length && !sv.other.length, `a curve's points: read once each at the call, no copy (t ${st.reads}, v ${sv.reads}; methods ${[...st.other, ...sv.other]})`)
  let [band, sb] = watched([200, 400])
  a().spectral(band, -6)
  t.ok(sb.reads === 2 && !sb.other.length, `an array: read once, in place (${sb.reads}; methods ${sb.other})`)
  let [d, sd] = watched([0.5, -0.5, 0.25])
  a().write([d])
  t.is(sd.reads, 0, 'samples given to write: not read at the call')
})

// A finite value no render can hold is refused as Infinity is: the length an edit makes must be a count of samples a
// position can hold exactly, 2^53 − 1 (Number.MAX_SAFE_INTEGER, the longest a typed array can be). One guard where the
// timeline's length is derived, at its first length, duration or read (before anything is written), naming the op and
// its options. A repeat's plan is bounded where it is made: 2^24 segments, past which memory holds no plan
test('non-finite values: a length no render can hold refused where it is derived, naming op and option', async t => {
  let a = () => audio.from([tone(440, 1)], { sampleRate: 44100 }), long = (op, k, v) => `${op}: ${k} ${k.includes(',') ? 'are values' : 'is a value'} that keep${k.includes(',') ? '' : 's'} the sound within ${LONGEST} samples, not ${v}`
  t.is(says(() => a().pad(1e300).length), long('pad', 'before', '1e+300'), 'pad(1e300): 2e300 s')
  t.is(says(() => a().pad(Number.MAX_VALUE).duration), long('pad', 'before', Number.MAX_VALUE), 'Number.MAX_VALUE: Infinity once scaled')
  t.is(says(() => a().pad(1, 1e300).length), long('pad', 'before, after', '1, 1e+300'), 'the options that made it')
  t.is(says(() => a().speed(1e-300).length), long('speed', 'rate', '1e-300'))
  t.is(says(() => a().stretch(1e300).length), long('stretch', 'factor', '1e+300'), 'through the edit it plans as')
  t.is(says(() => a().resample(1e300).length), long('resample', 'rate', '1e+300'))
  let s = a().speed(1e-12)
  t.is(says(() => s.length), long('speed', 'rate', '1e-12'), 'past the bound for this sound')
  t.is(await saysAt(() => s.read()), long('speed', 'rate', '1e-12'), 'and at the read')
  t.is([a().pad(1, 2).length, a().repeat(3).length, a().speed(0.5).length], [44100 * 4, 44100 * 4, 88200], 'lengths a sound holds, as before')
  let plan = v => `repeat: times is a value that keeps the plan within 16777216 segments, not ${v}`
  t.is(says(() => a().repeat(1e9).length), plan(1000000000), 'repeat(1e9): 10^9 segments, refused before they are made')
  t.is(says(() => a().pad(0.1, 0).repeat(2 ** 23).length), plan(2 ** 23), 'two segments 2^23 + 1 times: past 2^24')
  t.is(says(() => a().repeat(1e9, { at: 0.1, duration: 0.2 }).length), plan(1000000000), 'a range repeated: its segments counted')
})

// A function of the time is read as the render reads it: what it returns judged as its option would be, once a value
// read (the engine's every 128 samples; gain's and pan's, which read it each sample, once a block where it reads first),
// naming op, option and the time; a value the op declares rendered (gain -Infinity: silence)
test('non-finite values: what a function of the time returns, refused as the render reads it, naming the time', async t => {
  let a = () => audio.from([tone(440, 1)], { sampleRate: 44100 })
  t.is(await saysAt(() => a().gain(t => Infinity).read()), 'gain: value is a finite number or -Infinity (silence), not Infinity (its function at 0 s)')
  t.is(await saysAt(() => a().gain(t => NaN).read()), 'gain: value is a finite number or -Infinity (silence), not NaN (its function at 0 s)')
  let m = await saysAt(() => a().gain(t => t < 0.5 ? -6 : NaN).read())
  t.ok(/^gain: value is .*, not NaN \(its function at 0\.5\d* s\)$/.test(m), `the first block it returns one in: ${m}`)
  m = await saysAt(() => a().lowpass(t => t < 0.25 ? 1000 : Infinity).read())
  t.ok(/^lowpass: freq is a finite number, not Infinity \(its function at 0\.25\d* s\)$/.test(m), `the engine's reads, every 128 samples: ${m}`)
  t.ok((await a().gain(t => -Infinity).read())[0].every(v => v === 0), 'gain(t => -Infinity): silence, its meaning')
  let [r] = await a().gain(t => 6 / t, { at: 0.5 }).read()
  t.ok(r.every(Number.isFinite), 'a function read only where its range is: 6 / t from 0.5 s')
  t.is(await saysAt(() => a().stream({ duration: 0.1 }).next()), null, 'a stream of what refuses nothing renders')
})

// Where a non-finite value means something it renders that: silence, a source not heard, no ceiling, digital silence
// alone, a band taken out, no bound on a search (the denoisers' and the separations' are held in test/plugin-denoise.js
// and test/rx.js)
test('non-finite values with a meaning render it', async t => {
  let sr = 44100, from = c => audio.from(c, { sampleRate: sr }), x = tone(440, 0.5, sr, 0.5)
  t.ok((await from([x]).gain(-Infinity).read())[0].every(v => v === 0), 'gain(-Infinity): silence')
  let [m] = await from([x]).mix(from([tone(1000, 0.5, sr)]), 0, -Infinity).read()
  t.ok(arrEq(m, x), 'mix at -Infinity dB: the input, sample for sample')
  let [c] = await from([x]).normalize(-3, { ceiling: Infinity }).read(), [f] = await from([x]).normalize(-3, { ceiling: false }).read()
  t.ok(arrEq(c, f), 'normalize with a ceiling of Infinity: as with none (false)')
  // digital silence, a tone, a tail 80 dB down, digital silence: -Infinity takes the silence and keeps the tail -60 takes
  let q = new Float32Array(2 * sr); q.set(x, sr / 2)
  for (let i = 0; i < 0.3 * sr; i++) q[sr + i] = 1e-4 * Math.sin(i / 9)
  let n = async f => (await f(from([q.slice()])).read())[0].length
  let [inf, sixty] = [await n(a => a.trim(-Infinity)), await n(a => a.trim(-60))]
  t.ok(inf < q.length && inf > sixty, `trim(-Infinity): digital silence alone (${q.length} → ${inf}; at -60 dB ${sixty})`)
  let p = new Float32Array(Math.round(2.4 * sr)); p.set(tone(440, 0.3, sr, 0.5)); p.set(tone(440, 0.3, sr, 0.5), Math.round(0.9 * sr)); p.set(tone(440, 0.3, sr, 0.5), Math.round(2.1 * sr))
  for (let i = Math.round(1.2 * sr); i < 2.1 * sr; i++) p[i] = 1e-4 * Math.sin(i / 9)
  let [sInf, sSixty] = [(await from([p.slice()]).shrink(0.1, -Infinity).read())[0].length, (await from([p.slice()]).shrink(0.1, -60).read())[0].length]
  t.ok(sInf < p.length && sInf > sSixty, `shrink(0.1, -Infinity): digital silence alone a pause (${p.length} → ${sInf}; at -60 dB ${sSixty})`)
  // two tones, the lower in the band: -Infinity takes it out and leaves the other
  let two = Float32Array.from({ length: sr }, (_, i) => 0.3 * Math.sin(2 * Math.PI * 300 * i / sr) + 0.3 * Math.sin(2 * Math.PI * 3000 * i / sr))
  let [s] = await from([two]).spectral([200, 400], -Infinity).read(), at = (y, f) => { let re = 0, im = 0; for (let i = 0.25 * sr; i < 0.75 * sr; i++) { re += y[i] * Math.cos(2 * Math.PI * f * i / sr); im += y[i] * Math.sin(2 * Math.PI * f * i / sr) } return 20 * Math.log10(Math.hypot(re, im) / (0.25 * sr)) }
  t.ok(at(s, 300) - at(two, 300) < -40 && Math.abs(at(s, 3000) - at(two, 3000)) < 1, `spectral at -Infinity dB: the band out (300 Hz ${(at(s, 300) - at(two, 300)).toFixed(1)} dB, 3 kHz ${(at(s, 3000) - at(two, 3000)).toFixed(2)})`)
  // decaying bursts, and the same 7000 samples late: aligned with no bound on the lag looked for, nor on what is read, as
  // with bounds past both
  let burst = d => Float32Array.from({ length: 2 * sr }, (_, i) => i < d ? 0 : 0.3 * Math.sin(2 * Math.PI * 440 * (i - d) / sr) * Math.exp(-((i - d) % 11025) / 4000))
  let aligned = async o => (await from([burst(7000)]).align(from([burst(0)]), o).read())[0]
  let [wide, far] = [await aligned({ within: 1e4 }), await aligned({ span: 1e4 })]
  t.ok(!arrEq(wide, burst(7000)), 'align: the late one moved')
  t.ok(arrEq(await aligned({ within: Infinity }), wide), 'align within Infinity: as within 10000 s')
  t.ok(arrEq(await aligned({ span: Infinity }), far), 'align span Infinity: as span 10000 s')
  // a native plugin's tail of Infinity: endless, audio.TAIL seconds of it rendered (core.js decay); planned without
  // @audio/host, so its tail pads the length
  let e = from([x]).plugin('Some Plugin', { tail: Infinity })
  t.is(e.edits[0][1].tail, Infinity, 'plugin tail Infinity: kept as given')
})

// What the shared check does not read keeps the call's NaN refusal: a native plugin's own parameter, a function's own option
test('non-finite values: NaN refused at the call where the check does not read', t => {
  let a = () => audio.from([tone(440, 0.1)], { sampleRate: 44100 })
  t.is(says(() => a().plugin('Some Plugin', { feedback: NaN })), 'plugin: feedback is NaN', "a native plugin's parameter")
  t.is(says(() => a().transform((i, o) => o, { level: NaN })), 'transform: level is NaN', "a function's own option")
})

// Two infinities 2.16.1 rendered as their finite spelling, kept: pan past ±1 is ±1; declick's longest Infinity no limit,
// as long as the span a click is looked for in (2.16.1 rendered it as 1e6 ms where it ended, and on a second of clicks
// did not end: its search of a click's ring ran to Infinity / 5)
test('non-finite values: pan at ±Infinity as at ±1; declick with no limit as with one longer than any burst', async t => {
  let sr = 44100, st = () => audio.from([tone(440, 0.3, sr, 0.5), tone(550, 0.3, sr, 0.5)], { sampleRate: sr }), same = (x, y) => x.every((c, k) => c.every((v, i) => v === y[k][i]))
  t.ok(same(await st().pan(Infinity).read(), await st().pan(1).read()), 'pan(Infinity): pan(1), sample for sample')
  t.ok(same(await st().pan(-Infinity).read(), await st().pan(-1).read()), 'pan(-Infinity): pan(-1)')
  t.ok(same(await st().pan(t => t < 0.1 ? -Infinity : Infinity).read(), await st().pan(t => t < 0.1 ? -1 : 1).read()), 'its function too')
  let x = n => [Float32Array.from({ length: n }, (_, i) => 0.3 * Math.sin(2 * Math.PI * 330 * i / sr) + (i % 4410 < 3 ? 0.8 : 0))]
  let dc = (n, l) => audio.from(x(n), { sampleRate: sr }).declick(8, l).read()
  t.ok(same(await dc(sr / 2, Infinity), await dc(sr / 2, 1e6)), 'declick(8, Infinity): declick(8, 1e6), as 2.16.1 rendered it')
  t.ok(same(await dc(sr, Infinity), await dc(sr, 1e6)), 'a second of clicks: rendered, as declick(8, 1e6)')
  // a ring search that stops short of the span would render 0.25 s of these otherwise (a burst as long as the span: the
  // search to a fifth of it)
  let y = n => [Float32Array.from({ length: n }, (_, i) => 0.3 * Math.sin(2 * Math.PI * 330 * i / sr) + (i % 4410 === 100 ? 0.8 : 0))]
  t.ok(same(await audio.from(y(sr / 4), { sampleRate: sr }).declick(8, Infinity).read(), await audio.from(y(sr / 4), { sampleRate: sr }).declick(8, 1e6).read()), 'single-sample clicks on 0.25 s: as declick(8, 1e6)')
})

// Samples are not read at the call: typed arrays given to an op that does not declare them, and a sound's samples given
// as plain arrays, are the op's to read, as 2.16.1 had them; and an edit an op emits is the op's own, not judged
test('non-finite values: samples not read, typed or plain, where an op takes a sound; an emitted edit the op\'s own', async t => {
  let a = () => audio.from([tone(440, 0.1)], { sampleRate: 44100 })
  t.is(says(() => a().mix([Float32Array.of(NaN, 0.5)])), null, 'typed samples holding NaN: not read')
  t.is(says(() => a().gain(-3, { kept: Float32Array.of(NaN, Infinity) })), null, 'a typed array in an option the check reads: samples, not read')
  t.is(says(() => a().mix([[0.1, NaN]])), null, "plain arrays where a sound goes: mix's to read")
  t.is(says(() => a().mix(NaN)), 'mix: source is NaN', 'NaN where a sound goes: refused at the call, as 2.16.1')
  audio.op('emitter', { expand: () => [['gain', { value: { t: [0, 1], v: [0, -Infinity] } }]] })
  try { t.is(await saysAt(() => a().emitter().read()), null, 'an op that emits what a call is refused (a curve to -Infinity): its own') }
  finally { delete audio.op().emitter; delete audio.fn.emitter }
})

// What a function of the time gives is judged as the op reads it, the first value of each block it reads: the function
// is called as often as the op calls it, so one that keeps state renders as it did
test('non-finite values: a function of the time called no more often than the op calls it', async t => {
  let calls = 0, st = () => audio.from([tone(440, 1), tone(550, 1)], { sampleRate: 44100 })
  await st().gain(t => (calls++, -3)).read()
  t.is(calls, 2 * 44100, 'gain: once a sample of each channel')
  calls = 0
  await st().pan(t => (calls++, 0.5)).read()
  t.is(calls, 44100, 'pan: once a sample')
})

// An object that holds itself among an op's options is not walked into
test('non-finite values: an object that holds itself among the options', t => {
  let cyc = { k: 1 }; cyc.self = cyc
  t.is(says(() => audio.from([tone(440, 0.1)], { sampleRate: 44100 }).gain(-3, { ctx: cyc })), null)
})

// A document of the form before wrote no tag: an object shaped as one, or with a source and edits but no sampleRate, is
// the edit's own; in form 2, a tag with any other key beside it is an object too
test('documents: the form before, its objects as written; a tag with another key, an object', t => {
  let file = new URL('fixture.wav', import.meta.url).pathname
  audio.op('docform', { params: ['x'], process: (i, o) => { for (let c = 0; c < i.length; c++) o[c].set(i[c]) } })
  try {
    let doc = { source: file, edits: [['docform', { x: { $number: 'NaN' }, y: { source: 'nowhere.wav', edits: [] } }]], sampleRate: 44100 }
    t.is(audio(doc).edits[0][1], { x: { $number: 'NaN' }, y: { source: 'nowhere.wav', edits: [] } }, 'the form before: the objects as written')
    t.ok(Number.isNaN(audio({ ...doc, schemaVersion: 2 }).edits[0][1].x), 'form 2: the tag read back')
    t.is(audio({ ...doc, schemaVersion: 2, edits: [['docform', { x: { $number: 'NaN', other: 1 } }]] }).edits[0][1].x, { $number: 'NaN', other: 1 }, 'form 2: a tag with another key beside it, the object')
  } finally { delete audio.op().docform; delete audio.fn.docform }
})

// The summary a document says beside its edits is what can be said before a read, whatever stops it: an align before its
// lag is found, as spectral before its module loads; toJSON writes the edits and null there, it does not throw
test('documents: toJSON before an align is prepared: its edits whole, its length null', async t => {
  let x = audio.from([tone(440, 0.5)], { sampleRate: 44100 }), y = audio.from([tone(440, 0.5)], { sampleRate: 44100 })
  let json = JSON.parse(JSON.stringify(x.align(y)))
  t.is([json.edits[0][0], json.duration, json.channels], ['align', null, 1], 'the edit, the length null, the width')
  await x.read()
  t.ok(JSON.parse(JSON.stringify(x)).duration > 0, 'once read, its length')
})
