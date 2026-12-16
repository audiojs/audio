/**
 * Playback in a browser, recorded where it reaches the speakers: every node connected to the destination feeds a
 * recorder too, an AudioWorklet keeping each render quantum with its context frame. Real time, on the page's one
 * AudioContext, through the local engine and the worker facade. Run by test/browser.js (Playwright, Chromium).
 *
 * "Heard" is the output timestamp: getOutputTimestamp() maps the context frame the speakers play to performance time
 * (W3C Web Audio API, AudioContext.getOutputTimestamp).
 */
import test from 'tst'
import audio from '../audio.js'
import audioWorker from '../worker.js'
import Speaker from '@audio/speaker'

const ctx = audio.context, sr = ctx.sampleRate
await ctx.resume()

// ── The recorder ─────────────────────────────────────────────────────────
// The frame a quantum is: counted on from the last, as the deck counts it (deck.js WORKLET): currentFrame holds while the
// page's thread has the graph, and a quantum labelled with the one before it would land on it, a click where there's none
const REC = `registerProcessor('rec', class extends AudioWorkletProcessor {
  constructor() { super(); this.q = []; this.f = 0; this.at = -Infinity }
  flush(width) {
    let n = this.q[0].length, ch = Array.from({ length: n }, (_, c) => { let o = new Float32Array(this.q.length * 128); this.q.forEach((b, k) => o.set(b[c] || b[0], k * 128)); return o })
    this.port.postMessage({ frame: this.f, ch, width })
    this.q = []
  }
  process(i) {
    let x = i[0], f = this.at = Math.max(currentFrame, this.at + 128)
    // a batch holds contiguous quanta only
    if (this.q.length && f !== this.f + 128 * this.q.length) this.flush(x.length)
    if (!this.q.length) this.f = f
    this.q.push(Array.from({ length: Math.max(2, x.length) }, (_, c) => x[c] ? x[c].slice() : x[0] ? x[0].slice() : new Float32Array(128)))
    if (this.q.length === 8) this.flush(x.length)
    return true
  }
})`
await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([REC], { type: 'text/javascript' })))
const rec = new AudioWorkletNode(ctx, 'rec', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] })
const connect = AudioNode.prototype.connect
connect.call(rec, ctx.destination)
// a silent source keeps the recorder's input live, so it runs every quantum whatever else connects
let keep = new ConstantSourceNode(ctx, { offset: 0 })
connect.call(keep, rec)
keep.start()
let reports = []   // what decks report (diagnostics)
AudioNode.prototype.connect = function (target, ...rest) {
  if (target === ctx.destination && this !== rec) { connect.call(this, rec); this.port?.addEventListener('message', e => reports.push(e.data)) }
  return connect.call(this, target, ...rest)
}
let chunks = []
rec.port.onmessage = e => chunks.push(e.data)
// channel c of what reached the destination over context frames [f0, f1), and which of them the recorder had (heard):
// not those the host never rendered (a busy machine drops quanta, currentFrame jumping), nor the last few not posted
// yet. The measures below leave those out: a host's dropout is no click of the deck's
const heards = new WeakMap()
const tape = (f0, f1, c = 0) => {
  f0 = Math.floor(f0); f1 = Math.floor(f1)
  let out = new Float32Array(Math.max(0, f1 - f0)), had = new Uint8Array(out.length)
  for (let k of chunks) {
    let a = Math.max(f0, k.frame), b = Math.min(f1, k.frame + k.ch[0].length)
    if (a < b) out.set((k.ch[c] || k.ch[0]).subarray(a - k.frame, b - k.frame), a - f0), had.fill(1, a - f0, b - f0)
  }
  heards.set(out.buffer, had)
  return out
}
// which samples of x (a tape, or part of one) were heard; all of any other array
const heard = x => heards.get(x.buffer)?.subarray(x.byteOffset / 4, x.byteOffset / 4 + x.length) ?? new Uint8Array(x.length).fill(1)
const recorded = f => chunks.length && chunks.at(-1).frame + chunks.at(-1).ch[0].length > f

// ── Helpers ──────────────────────────────────────────────────────────────
const sleep = ms => new Promise(r => setTimeout(r, ms))
const busy = ms => { let t = performance.now(); while (performance.now() - t < ms); }
const until = async (cond, ms = 5000) => { for (let t = performance.now(); !cond() && performance.now() - t < ms;) await sleep(5) }
const now = () => ctx.currentTime * sr
const stamp = () => { let s = ctx.getOutputTimestamp(); return s.contextTime > 0 ? s : { contextTime: ctx.currentTime - (ctx.outputLatency || 0) - (ctx.baseLatency || 0), performanceTime: performance.now() } }
// the context frame the speakers play now
const heardFrame = () => { let s = stamp(); return (s.contextTime + (performance.now() - s.performanceTime) / 1000) * sr }
// where there is sound
const sounding = (x, floor = 1e-4) => [x.findIndex(v => Math.abs(v) > floor), x.findLastIndex(v => Math.abs(v) > floor)]
// the largest second difference: a sine of amplitude A at f Hz has A·(2πf/sr)²; a gap or a click has orders more
const bend = (x, from = 1, to = x.length - 1) => { let m = 0, at = 0, h = heard(x); for (let i = Math.max(1, from); i < Math.min(to, x.length - 1); i++) { if (!(h[i - 1] & h[i] & h[i + 1])) continue; let d = Math.abs(x[i + 1] - 2 * x[i] + x[i - 1]); if (d > m) { m = d; at = i } } bend.at = at; return m }
const sineBend = (f, A) => A * (2 * Math.PI * f / sr) ** 2
// the quietest 128 frames (a gap is silent): the smallest block peak
const hollow = x => { let m = Infinity, h = heard(x); for (let i = 0; i + 128 <= x.length; i += 128) { if (h.subarray(i, i + 128).includes(0)) continue; let p = 0; for (let j = i; j < i + 128; j++) p = Math.max(p, Math.abs(x[j])); m = Math.min(m, p) } return m }
const peakOf = x => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0)
const sine = (f, A, d, rate = 44100) => audio.from(t => A * Math.sin(2 * Math.PI * f * t), { duration: d, sampleRate: rate })
const ended = a => new Promise(r => a.on('ended', r))
const worker = url => new Worker(url, { type: 'module' })
const engine = worker('/test/dist/worker.js')

// ── Tests ────────────────────────────────────────────────────────────────

test('context: one per page, reachable, shared by the engine and the worker facade', t => {
  t.ok(ctx instanceof AudioContext, 'audio.context')
  t.is(audioWorker.context, ctx, 'audioWorker.context is the same one')
  t.is(ctx.state, 'running', 'running')
})

test('local: a sine plays gapless and click-free through a main thread busy for 0.5 s', { timeout: 20000 }, async t => {
  let a = sine(441, 0.5, 3), f0 = now()
  a.play()
  await a.played
  await sleep(500)
  busy(500)
  await ended(a)
  await sleep(50)
  let x = tape(f0, now()), [s, e] = sounding(x)
  let b = bend(x, s, e), fAt = f0 + bend.at
  t.ok(b < 3 * sineBend(441, 0.5), `no click, no gap: bend ${b.toExponential(1)} (the sine's ${sineBend(441, 0.5).toExponential(1)}) at ${((bend.at - s) / sr).toFixed(4)} s: ${Array.from(x.subarray(bend.at - 3, bend.at + 4), v => v.toFixed(4))} ${b > 0.01 ? JSON.stringify(reports.filter(r => Math.abs(r.frame - fAt) < 2200)) + ' chunks ' + JSON.stringify(chunks.filter(c => Math.abs(c.frame - fAt) < 2200).map(c => c.frame)) : ''}`)
  t.ok(hollow(x.subarray(s + 256, e - 256)) > 0.45, 'never silent inside')
  t.ok(Math.abs(e - s - 3 * sr) < 0.005 * sr, `all 3 s of it (${((e - s) / sr).toFixed(3)} s)`)
})

test('worker: renders straight into the worklet; a main thread busy for 2.5 s changes nothing', { timeout: 20000 }, async t => {
  let w = audioWorker(null, { worker: engine, sampleRate: 44100, channels: 1 })
  await w.push([Float32Array.from({ length: 6 * 44100 }, (_, i) => 0.5 * Math.sin(2 * Math.PI * 441 * i / 44100))])
  await w.stop()
  let f0 = now()
  await w.play()
  await sleep(1000)
  busy(2500)    // longer than the 2 s rendered ahead: only the worker's port to the worklet feeds it now
  await ended(w)
  await sleep(50)
  let x = tape(f0, now()), [s, e] = sounding(x)
  t.ok(bend(x, s, e) < 3 * sineBend(441, 0.5), `no click, no gap (${bend(x, s, e).toExponential(1)})`)
  t.ok(hollow(x.subarray(s + 256, e - 256)) > 0.45, 'never silent inside')
  t.ok(Math.abs(e - s - 6 * sr) < 0.005 * sr, `all 6 s of it (${((e - s) / sr).toFixed(3)} s)`)
  await w.dispose()
})

test('start: under 30 ms from play() to sound, the audio there and the context warm', { timeout: 20000 }, async t => {
  for (let [name, make] of [['local', async () => sine(441, 0.5, 0.2)], ['worker', async () => {
    let w = audioWorker(null, { worker: engine, sampleRate: 44100, channels: 1 })
    await w.push([Float32Array.from({ length: 8820 }, (_, i) => 0.5 * Math.sin(2 * Math.PI * 441 * i / 44100))])
    await w.stop()
    return w
  }]]) {
    let a = await make(), f0 = now()
    a.play()
    await ended(a)
    await sleep(30)
    let x = tape(f0, now()), [s] = sounding(x)
    // on the context clock: from the frame being rendered at the call to the first frame that sounds; the device's
    // own latency (outputLatency + baseLatency) comes on top of both
    t.ok(s >= 0 && s / sr < 0.03, `${name}: ${(s / sr * 1000).toFixed(1)} ms (the device adds ${((ctx.outputLatency + ctx.baseLatency) * 1000).toFixed(1)} ms)`)
    a.dispose?.()
  }
})

// A seek crossfades two moments at equal power, as for unrelated sound; two moments of a tone meet φ apart in phase,
// whatever it is there, and come to √(1 + cos φ) of the level midway (√2 in phase, 0 opposite): a dip, not a gap. So
// gaps are measured at the seams before the seek, and from where its run has taken over (the deck reports it): it came
// in with enough to play on
test('loop: seamless seams, and the playhead (and a seek) stays in the span', { timeout: 20000 }, async t => {
  let a = sine(437, 0.5, 1), f0 = now(), times = []   // 109.25 periods a pass: a cut seam would click
  a.play({ at: 0.1, duration: 0.25, loop: true })
  await a.played
  for (let i = 0; i < 40; i++) { await sleep(20); times.push(a.currentTime) }
  let f1 = now(), was = reports.at(-1).run
  a.seek(0.9)
  for (let i = 0; i < 10; i++) { await sleep(20); times.push(a.currentTime) }
  a.stop()
  await sleep(50)
  let x = tape(f0, now()), [s, e] = sounding(x), f2 = reports.find(r => r.frame >= f1 && r.run != null && r.run !== was)?.frame
  let before = hollow(x.subarray(s + 300, f1 - f0)), after = f2 == null ? 0 : hollow(x.subarray(f2 - f0, e - 300))
  t.ok(bend(x, s + 300, e - 300) < 3 * sineBend(437, 0.5), `no click at the seams (${bend(x, s + 300, e - 300).toExponential(1)})`)
  t.ok(before > 0.45, `no gap (${before.toFixed(2)})`)
  t.ok(after > 0.45, `none once the seek has come in (${after.toFixed(2)}, ${f2 == null ? 'no report of it' : `${((f2 - f1) / sr * 1000).toFixed(0)} ms on`})`)
  t.ok(times.every(v => v >= 0.1 - 1e-6 && v <= 0.35 + 1e-6), `the playhead stays in [0.1, 0.35] (${Math.min(...times).toFixed(3)}..${Math.max(...times).toFixed(3)})`)
  t.ok(times.some((v, i) => i && v < times[i - 1] - 0.1), 'and wraps')
})

test('currentTime: what the speakers play, within 2 ms; held at pause, and resume goes on from there', { timeout: 20000 }, async t => {
  // a ramp: each sample tells where it is (0.1 + 0.4 t)
  let a = audio.from(t => 0.1 + 0.4 * t, { duration: 2, sampleRate: 44100 }), errs = []
  a.play()
  await a.played
  await sleep(150)
  for (let i = 0; i < 12; i++) {
    await sleep(30 + 30 * Math.random())
    let ct = a.currentTime, f = heardFrame()
    await until(() => recorded(f + 256))
    errs.push(Math.abs(ct - (tape(f, f + 1)[0] - 0.1) / 0.4))
  }
  let most = Math.max(...errs)
  t.ok(most < 0.002, `|currentTime − heard| ≤ ${(most * 1000).toFixed(2)} ms over ${errs.length} readings`)
  a.pause()
  await sleep(200)   // the speakers play out what they had
  let held = a.currentTime
  await sleep(100)
  t.is(a.currentTime, held, 'held while paused')
  let f1 = now()
  a.resume()
  await sleep(150)
  let x = tape(f1, now()), [s] = sounding(x), R = Math.round(sr / 200)
  let back = (x[s + 2 * R] - 0.1) / 0.4
  t.ok(Math.abs(back - (held + 2 * R / sr)) < 0.001, `resumes where it held: ${held.toFixed(4)} → ${back.toFixed(4)} two ramps in`)
  a.stop()
})

// The deck dates each report by the frame it renders then. Chromium's currentFrame holds while the page's thread has the
// graph (here asking getOutputTimestamp, as the playhead does) and then catches up: taken as it came, it dated some a
// quantum or more early. Playing on, a report every 1024 frames, each 1024 after the last
test('reports: dated by the frames rendered, 1024 apart playing on, the page holding the graph now and then', { timeout: 20000 }, async t => {
  let a = sine(441, 0.5, 3)
  a.play()
  await a.played
  await sleep(100)
  let run = reports.at(-1).run, i0 = reports.length
  for (let end = performance.now() + 1500; performance.now() < end;) {
    for (let s = performance.now(); performance.now() - s < 20;) ctx.getOutputTimestamp()
    await sleep(0)
  }
  let fs = reports.slice(i0).filter(r => r.run === run && r.frame != null).map(r => r.frame)
  a.stop()
  let off = fs.slice(1).map((f, i) => f - fs[i]).filter(d => d !== 1024)
  t.ok(fs.length > 30 && !off.length, `${fs.length} reports, ${off.length} not 1024 after the last (${off.join(', ')})`)
})

// on the context clock, as the start is: from the frame being rendered at the edit to the first that has it; the device's
// own latency comes on top (CI's PulseAudio sink: 95 ms)
test('live edit: in the output within 50 ms at the same place, crossfaded', { timeout: 20000 }, async t => {
  let a = sine(441, 0.5, 3)
  a.play()
  await a.played
  await sleep(500)
  let f0 = now()
  a.gain(-12)
  await sleep(400)
  a.stop()
  await sleep(50)
  let x = tape(f0, f0 + 0.4 * sr), k = 0
  while (k + 128 <= x.length && peakOf(x.subarray(k, k + 128)) > 0.45) k += 128
  let latency = k / sr * 1000
  t.ok(k + 128 <= x.length && latency < 50, `${latency.toFixed(0)} ms after the edit (the device adds ${((ctx.outputLatency + ctx.baseLatency) * 1000).toFixed(1)} ms)`)
  t.ok(Math.abs(peakOf(x.subarray(k + 0.05 * sr, k + 0.1 * sr)) - 0.5 * 10 ** (-12 / 20)) < 0.005, 'the edited level')
  let b = bend(x), at = bend.at, frame = Math.floor(f0) + at
  t.ok(b < 3 * sineBend(441, 0.5), `no click (${b.toExponential(1)}) at ${(at / sr).toFixed(4)} s ${b > 0.01 ? JSON.stringify({ samples: [...x.subarray(Math.max(0, at - 3), at + 4)], reports: reports.filter(r => Math.abs(r.frame - frame) < 2200), chunks: chunks.filter(c => Math.abs(c.frame - frame) < 2200).map(c => c.frame) }) : ''}`)
})

test('hand-off: another instance takes over where playback is, no gap, no click', { timeout: 20000 }, async t => {
  let a = sine(441, 0.5, 3), b = a.clone().gain(-6), f0 = now()
  a.play()
  await a.played
  await sleep(400)
  b.play({ from: a })
  t.ok(!a.playing && b.playing, 'the other stops')
  await sleep(400)
  b.stop()
  await sleep(50)
  let x = tape(f0, now()), [s, e] = sounding(x)
  t.ok(bend(x, s + 300, e - 300) < 3 * sineBend(441, 0.5), `no click (${bend(x, s + 300, e - 300).toExponential(1)})`)
  t.ok(hollow(x.subarray(s + 300, e - 300)) > 0.2, 'no gap')
  t.ok(Math.abs(peakOf(x.subarray(s + 0.1 * sr, s + 0.2 * sr)) - 0.5) < 0.005 && Math.abs(peakOf(x.subarray(e - 0.2 * sr, e - 0.1 * sr)) - 0.25) < 0.005, 'from the one to the other')
})

// A loop plays its span, whatever takes playback over or moves it: a hand-off at once (the deck not open, or not yet
// reporting), a seek or a new span just before one, hand-off after hand-off while the main thread renders, at 1.5×; local
// and through the worker. The span sounds loud and the rest quiet, so a quiet stretch longer than a seam's is playback
// outside the span.
test('loop: stays in its span through hand-offs, seeks and new spans, at once or with the main thread busy', { timeout: 120000 }, async t => {
  const S = 0.5, E = 0.8, span = { at: S, duration: E - S, loop: true }
  const wave = x => (x >= S && x < E ? 0.5 : 0.05) * Math.sin(2 * Math.PI * 440 * x)
  const kinds = {
    local: async () => audio.from(wave, { duration: 2, sampleRate: 44100 }),
    worker: async () => {
      let w = audioWorker(null, { worker: engine, sampleRate: 44100, channels: 1 })
      await w.push([Float32Array.from({ length: 2 * 44100 }, (_, i) => wave(i / 44100))])
      await w.stop()
      return w
    },
  }
  const out = []
  for (const [kind, src] of Object.entries(kinds)) {
    const handoff = async from => { let b = await src(); b.play({ from }); return b }
    const cases = {
      'a hand-off at once': async () => { let a = await src(); a.play(span); return handoff(a) },
      'a hand-off at once, from inside the span': async () => { let a = await src(); a.play(span); a.seek(0.7); return handoff(a) },
      'a new span at once': async () => { let a = await src(); a.play(); a.play(span); return a },
      'a hand-off just after a seek': async () => { let a = await src(); a.play(span); await a.played; await sleep(300); a.seek(0.6); return handoff(a) },
      'hand-offs while the main thread renders': async () => { let a = await src(); a.play(span); await a.played; for (let i = 0; i < 8; i++) { busy(80); a = await handoff(a); await sleep(20) } return a },
      'hand-offs at 1.5×': async () => { let a = await src(); a.play({ ...span, rate: 1.5 }); await a.played; for (let i = 0; i < 4; i++) { await sleep(150); a = await handoff(a) } return a },
    }
    for (const [name, run] of Object.entries(cases)) {
      let f0 = now(), a = await run(), times = []
      for (let i = 0; i < 60; i++) { await sleep(20); times.push(a.currentTime) }
      a.stop()
      await sleep(80)
      let x = tape(f0, now()), [s, e] = sounding(x), quiet = 0, most = 0
      for (let i = s + 0.05 * sr; i + 128 <= e - 300; i += 128) { quiet = peakOf(x.subarray(i, i + 128)) < 0.2 ? quiet + 128 : 0; most = Math.max(most, quiet) }
      if (most >= 0.02 * sr) out.push(`${kind}, ${name}: quiet for ${(most / sr * 1000).toFixed(0)} ms`)
      if (!times.every(v => v >= S - 1e-6 && v <= E + 1e-6)) out.push(`${kind}, ${name}: the playhead at ${Math.min(...times).toFixed(3)}..${Math.max(...times).toFixed(3)}`)
    }
  }
  t.ok(!out.length, out.join('; ') || 'only the span sounds, the playhead in it')
})

test('worker: an app worker speaks its own messages, exposes its outputs; the page follows a new one while playing', { timeout: 20000 }, async t => {
  let w = worker('/test/dist/worker-app.js'), replies = []
  w.onmessage = e => replies.push(e.data)
  const make = async (id, gain) => {
    w.postMessage({ type: 'make', id, duration: 3, gain, freq: 441 })
    await until(() => replies.some(r => r.id === id))
    return audioWorker.adopt(replies.find(r => r.id === id).made, { worker: w })
  }
  let one = await make(1, -6), f0 = now()
  await one.play()
  await sleep(400)
  let two = await make(2, -12)
  two.play({ from: one })
  await sleep(400)
  await two.stop()
  await sleep(50)
  let x = tape(f0, now()), [s, e] = sounding(x)
  t.is(replies.length, 2, "the app's messages and the engine's never meet")
  t.ok(bend(x, s + 300, e - 300) < 3 * sineBend(441, 0.25), `no click (${bend(x, s + 300, e - 300).toExponential(1)})`)
  t.ok(hollow(x.subarray(s + 300, e - 300)) > 0.1, 'no gap')
  t.ok(Math.abs(peakOf(x.subarray(e - 0.2 * sr, e - 0.1 * sr)) - 0.5 * 10 ** (-12 / 20)) < 0.005, 'the new output plays on')
  w.terminate()
})

// Pages on disk in a worker (cache.js): OPFS opens a file there to one sync access handle at a time, refusing a second
// (NoModificationAllowedError), so a page written and read at once, as an eviction, a restore and a prefetch may, takes
// turns: every read gets the page as written
test('worker: a page on disk read and written at once takes turns, none refused', { timeout: 20000 }, async t => {
  let w = worker('/test/dist/worker-app.js'), replies = []
  w.onmessage = e => replies.push(e.data)
  w.postMessage({ type: 'pages', id: 1 })
  await until(() => replies.length)
  t.is(replies[0], { id: 1, read: [true, true, true] })
  w.terminate()
})

test('meters: known signals, released when heard (local and worker)', { timeout: 20000 }, async t => {
  let x = new Float32Array(44100)
  for (let i = 22050; i < 44100; i++) x[i] = 0.5 * Math.sin(2 * Math.PI * 1000 * i / 44100)
  // the mel band a 1 kHz tone falls in (fn/spectrum.js: 64 bands, 30 Hz to 20 kHz)
  let mel = f => 2595 * Math.log10(1 + f / 700), lo = mel(30), hi = mel(20000)
  let centers = Array.from({ length: 64 }, (_, b) => 700 * (10 ** ((lo + (hi - lo) * (b + 1) / 65) / 2595) - 1))
  let band = centers.reduce((k, c, b) => Math.abs(c - 1000) < Math.abs(centers[k] - 1000) ? b : k, 0)
  for (let [name, a] of [['local', audio.from([x], { sampleRate: 44100 })], ['worker', await (async () => {
    let w = audioWorker(null, { worker: engine, sampleRate: 44100, channels: 1 })
    await w.push([x]); await w.stop()
    return w
  })()]]) {
    let loud = null, rms = [], peak = 0, spec = null
    a.meter('rms', v => { rms.push(v); if (v > 0.1 && loud == null) loud = a.currentTime })
    a.meter('peak', v => { peak = Math.max(peak, v) })
    a.meter({ type: 'spectrum', bins: 64 }, v => { spec = v })
    a.play()
    await ended(a)
    let tone = rms.filter(v => v > 0.3).sort((p, q) => p - q), mid = tone[tone.length >> 1]
    t.ok(loud != null && Math.abs(loud - 0.5) < 0.03, `${name}: the tone's first value arrives as it is heard (${loud?.toFixed(3)} s of 0.5)`)
    t.ok(Math.abs(mid - 0.5 / Math.SQRT2) < 0.002, `${name}: rms ${mid.toFixed(4)} (0.5/√2 = 0.3536)`)
    t.ok(Math.abs(peak - 0.5) < 0.002, `${name}: peak ${peak.toFixed(4)}`)
    let top = spec.reduce((k, v, b) => v > spec[k] ? b : k, 0)
    t.ok(Math.abs(top - band) <= 1, `${name}: spectrum peaks in band ${top} (1 kHz: ${band})`)
    a.dispose()
  }
})

// Speed with the pitch kept (deck.js WSOLA), as a media element plays at a speed. A 441 Hz sine's pitch, from its rising
// zero crossings over the steady middle of what was heard, stays 441 Hz at 2× and 0.5× (a varispeed would read 882 and
// 220.5); it plays for its length over the rate; no click (the second difference within 3× the sine's own); the
// playhead goes at the rate. preservesPitch false: the tape's varispeed, the pitch × 2
const pitchOf = (x, s, e) => { let n = 0, a = -1, b = -1; for (let i = s + 1; i < e; i++) if (x[i - 1] < 0 && x[i] >= 0) { if (a < 0) a = i; b = i; n++ } return (n - 1) / ((b - a) / sr) }
test('speed: the pitch kept at 2× and 0.5×, the length over the rate, no click; preservesPitch false, a tape', { timeout: 30000 }, async t => {
  for (let [rate, keep, want] of [[2, true, 441], [0.5, true, 441], [2, false, 882]]) {
    let a = sine(441, 0.5, 2), f0 = now(), times = []
    a.playbackRate = rate
    a.preservesPitch = keep
    a.play()
    await a.played
    await sleep(100)
    let t0 = performance.now(), c0 = a.currentTime
    await sleep(400)
    times.push((a.currentTime - c0) / ((performance.now() - t0) / 1000))
    await ended(a)
    await sleep(50)
    let x = tape(f0, now()), [s, e] = sounding(x), len = (e - s) / sr, inner = [s + Math.round(0.1 * len * sr), e - Math.round(0.1 * len * sr)]
    let f = pitchOf(x, ...inner)
    t.ok(Math.abs(f / want - 1) < 0.01, `${rate}×, pitch ${keep ? 'kept' : 'following'}: ${f.toFixed(1)} Hz, ${want} wanted`)
    t.ok(Math.abs(len - 2 / rate) < 0.03 * 2 / rate, `${rate}×: ${len.toFixed(3)} s of it, ${2 / rate} wanted`)
    let b = bend(x, inner[0], inner[1])
    t.ok(b < 3 * sineBend(want, 0.5), `${rate}×: no click (${b.toExponential(1)}, the sine's ${sineBend(want, 0.5).toExponential(1)})`)
    t.ok(Math.abs(times[0] / rate - 1) < 0.1, `${rate}×: the playhead at ${times[0].toFixed(2)}× real time`)
  }
})

test('pause, resume, seek and stop ramp: no click', { timeout: 20000 }, async t => {
  let a = sine(441, 0.5, 4), f0 = now()
  a.play()
  await a.played
  await sleep(200); a.pause()
  await sleep(150); a.resume()
  await sleep(150); a.seek(2.5)
  await sleep(150); a.pause(); a.seek(1); a.resume()
  await sleep(150); a.stop()
  await sleep(50)
  let x = tape(f0, now())
  t.ok(bend(x) < 3 * sineBend(441, 0.5), `no click anywhere (${bend(x).toExponential(1)})`)
})

test('progressive: a pushed source plays what has come, and goes on as more comes', { timeout: 20000 }, async t => {
  let tone = Float32Array.from({ length: 44100 }, (_, i) => 0.5 * Math.sin(2 * Math.PI * 441 * i / 44100))
  let a = audio(null, { sampleRate: 44100, channels: 1 }), f0 = now()
  a.push(tone.slice(0, 13230))              // 0.3 s
  a.play()
  await a.played
  await sleep(600)                          // it ran out: fades, waits
  a.push(tone.slice(13230, 26460))          // 0.3 s more
  await sleep(600)
  a.stop()
  await sleep(50)
  let x = tape(f0, now()), parts = [], on = false
  for (let i = 0; i + 128 <= x.length; i += 128) { let p = peakOf(x.subarray(i, i + 128)) > 0.1; if (p && !on) parts.push(i); on = p }
  t.is(parts.length, 2, 'what came, then the rest once it came')
  t.ok(bend(x) < 3 * sineBend(441, 0.5), `faded at the gap, no click (${bend(x).toExponential(1)})`)
})

test('channels: as the source has them, the device downmixes', { timeout: 20000 }, async t => {
  let n = 44100 / 2, chs = Array.from({ length: 6 }, (_, c) => c === 2 ? Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin(2 * Math.PI * 441 * i / 44100)) : new Float32Array(n))
  let a = audio.from(chs, { sampleRate: 44100 }), f0 = now()
  a.play()
  await ended(a)
  await sleep(50)
  let k = chunks.find(c => c.frame >= f0 + 0.1 * sr)
  t.is(k?.width, 6, 'six channels reach the destination')
  t.ok(peakOf(tape(f0, now(), 2)) > 0.45 && peakOf(tape(f0, now(), 0)) < 1e-6, 'each on its own channel')
})

test('@audio/speaker: chunks play back to back, no gap', { timeout: 20000 }, async t => {
  let write = Speaker({ context: ctx, channels: 1, bitDepth: 32 }), f0 = now(), n = 1024
  t.is(write.context, ctx, 'plays into the context given')
  for (let k = 0; k < 64; k++) {
    let c = Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin(2 * Math.PI * 441 * (k * n + i) / sr))
    if (!k) for (let i = 0; i < 64; i++) c[i] *= i / 64
    await new Promise(r => write(new Uint8Array(c.buffer), r))
  }
  await new Promise(r => write(null, r))
  await sleep(50)
  let x = tape(f0, now()), [s, e] = sounding(x)
  // past the first chunk's own fade-in (64 frames), whose corner bends more than the sine where the device runs at
  // 44.1 kHz: 0.5·|sin(63ω)|/64 + 0.5ω², 7.2e-3 there against 5.4e-3 at 48 kHz
  t.ok(bend(x, s + 128, e) < 3 * sineBend(441, 0.5), `no gap between chunks (${bend(x, s + 128, e).toExponential(1)})`)
  t.ok(Math.abs(e - s - 64 * n) < 64, `all of it (${e - s} of ${64 * n} frames)`)
})
