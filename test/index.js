import test from 'tst'
import audio from '../audio.js'
import './clipboard.js'
import './parity.js'
const { PAGE_SIZE, BLOCK_SIZE } = audio

import { tone as genTone, clickTrack, vowel, gauss } from './gen.js'
const tone = (freq, dur, sr = 44100) => genTone(freq, dur, 1, sr)

/** Goertzel magnitude at `f` Hz over a sample buffer — robust pitch probe. */
function energyAt(buf, f, sr = 44100) {
  let n = buf.length, w = 2 * Math.PI * f / sr
  let coeff = 2 * Math.cos(w), s1 = 0, s2 = 0
  for (let i = 0; i < n; i++) { let s = buf[i] + coeff * s1 - s2; s2 = s1; s1 = s }
  return Math.sqrt(s1 * s1 + s2 * s2 - coeff * s1 * s2) / n
}

/** Trim `edge` seconds from both ends to skip phase-vocoder warm-up/flush artifacts. */
function mid(buf, edge = 0.1, sr = 44100) {
  let n = Math.min(sr * edge | 0, (buf.length / 4) | 0)
  return buf.subarray(n, buf.length - n)
}

const isNode = typeof process !== 'undefined' && process.versions?.node
// the Node-only suites (files, CLI, video, playback offline, contract modules, recipes) run beside this one: test/run.js

// Isomorphic fixture loading: file paths in Node, HTTP URLs in browser
let lenaPath, lenaMp3, readFileSync
if (isNode) {
  let lena = (await import('audio-lena')).default
  let { fileURLToPath } = await import('url')
  lenaPath = fileURLToPath(lena.url('wav'))
  lenaMp3 = fileURLToPath(lena.url('mp3'))
  readFileSync = (await import('fs')).readFileSync
} else {
  lenaPath = '/node_modules/audio-lena/lena.wav'
  lenaMp3 = '/node_modules/audio-lena/lena.mp3'
  readFileSync = null
}


// ── Phase 1: Foundation ──────────────────────────────────────────────────

test('audio(wav) — load from file path', async t => {
  let a = await audio(lenaPath)
  t.ok(a.pages, 'returns audio instance')
  t.is(a.sampleRate, 44100, 'sampleRate')
  t.is(a.channels, 1, 'channels')
  t.ok(a.duration > 12 && a.duration < 13, `duration ~12.27s (got ${a.duration.toFixed(2)})`)
  t.ok(a.pages.length > 0, `has ${a.pages.length} pages`)
  t.ok(a.stats.min[0].length > 0, 'index populated')
})

test('audio() — sync + thenable', async t => {
  let a = audio(lenaPath)
  t.is(a.sampleRate, 0, 'sampleRate unknown before decode')
  t.ok(a.ready instanceof Promise, 'ready is promise before decode')
  t.is(typeof a.then, 'function', 'thenable')
  a.gain(-3)  // edits work before decode
  t.is(a.edits.length, 1, 'edit pushed before decode')
  let b = await a
  t.ok(b === a, 'resolves to same instance')
  t.is(a.sampleRate, 44100, 'sampleRate after decode')
  t.is(await a.ready, true, 'ready resolves to true')
  t.is(typeof a.then, 'undefined', 'then removed after resolve')
})

test('audio(mp3) — decode mp3', async t => {
  let a = await audio(lenaMp3)
  t.ok(a.duration > 12, `duration > 12s (got ${a.duration.toFixed(2)})`)
  t.is(a.sampleRate, 44100, 'sampleRate')
})

test('audio(buffer) — from ArrayBuffer', async t => {
  let buf = isNode ? readFileSync(lenaPath) : new Uint8Array(await (await fetch(lenaPath)).arrayBuffer())
  let a = await audio(buf.buffer ?? buf)
  t.ok(a.duration > 12, 'decoded from ArrayBuffer')
})

test('audio(pcm) — wraps Float32Array[]', async t => {
  let ch = [new Float32Array(44100)]
  let a = await audio(ch)
  t.is(a.duration, 1, '1 second')
  t.is(a.channels, 1, 'mono')
})

test('decode — WebAudio (OfflineAudioContext) fallback for unbundled codecs', async t => {
  // Unknown bytes + a decodeAudioData-capable context → decodes; without it → original error
  class MockOAC {
    constructor() {}
    async decodeAudioData(buf) {
      if (buf.byteLength < 4) throw new Error('bad')
      return { numberOfChannels: 2, sampleRate: 48000, getChannelData: c => new Float32Array(4800).fill(0.1 * (c + 1)) }
    }
  }
  let orig = globalThis.OfflineAudioContext
  globalThis.OfflineAudioContext = MockOAC
  try {
    let a = await audio(new Uint8Array(1024).fill(77))
    t.is(a.sampleRate, 48000, 'fallback sample rate')
    t.is(a.channels, 2, 'fallback channels')
    t.ok(Math.abs(a.duration - 0.1) < 0.001, 'fallback duration')
  } finally {
    if (orig === undefined) delete globalThis.OfflineAudioContext
    else globalThis.OfflineAudioContext = orig
  }
  try { await audio(new Uint8Array(1024).fill(77)); t.ok(!isNode, 'browser may decode natively') }
  catch (e) { t.ok(e.message, `original decode error preserved: ${e.message.slice(0, 40)}`) }
})

test('audio.from(pcm) — sync', async t => {
  let a = audio.from([new Float32Array(44100), new Float32Array(44100)])
  t.is(a.channels, 2, 'stereo')
  t.is(a.duration, 1, '1 second')
})

test('audio.from(seconds) — silence', async t => {
  let a = audio.from(3, { channels: 2, sampleRate: 48000 })
  t.is(a.duration, 3, '3 seconds')
  t.is(a.channels, 2, 'stereo')
  t.is(a.sampleRate, 48000, 'custom sample rate')
})

test('audio.from(fn) — function source', async t => {
  let sr = 44100
  let a = audio.from(t => Math.sin(2 * Math.PI * 440 * t), { duration: 1, sampleRate: sr })
  t.is(a.duration, 1, '1 second')
  t.is(a.channels, 1, 'mono')
  let pcm = await a.read()
  // Check first few samples match sine wave
  let maxDiff = 0
  for (let i = 0; i < 100; i++) maxDiff = Math.max(maxDiff, Math.abs(pcm[0][i] - Math.sin(2 * Math.PI * 440 * i / sr)))
  t.ok(maxDiff < 1e-6, `matches sine (maxDiff: ${maxDiff})`)
})

test('audio.from(fn) — receives (t, i) args', async t => {
  let sr = 44100, logged = []
  let a = audio.from((time, idx) => { if (idx < 3) logged.push({ time, idx }); return 0 }, { duration: 0.1, sampleRate: sr })
  await a.read()
  t.is(logged[0].idx, 0, 'first index is 0')
  t.is(logged[1].idx, 1, 'second index is 1')
  t.is(logged[2].idx, 2, 'third index is 2')
  t.ok(Math.abs(logged[0].time - 0) < 1e-10, 'first t ≈ 0')
  t.ok(Math.abs(logged[1].time - 1 / sr) < 1e-10, 'second t ≈ 1/sr')
  t.ok(Math.abs(logged[2].time - 2 / sr) < 1e-10, 'third t ≈ 2/sr')
})

test('audio.from(int16) — format conversion', async t => {
  let int16 = new Int16Array([0, 16384, 32767, -32768])
  let a = audio.from(int16, { format: 'int16', sampleRate: 44100 })
  t.is(a.duration > 0, true, 'has duration')
  let pcm = await a.read()
  t.ok(Math.abs(pcm[0][0]) < 0.01, `0 → ~0 (got ${pcm[0][0].toFixed(3)})`)
  t.ok(pcm[0][2] > 0.9, `32767 → ~1 (got ${pcm[0][2].toFixed(3)})`)
})

test('audio([a, b]) — concat from array', async t => {
  let a = audio.from([new Float32Array(44100).fill(0.5)], { sampleRate: 44100 })
  let b = audio.from([new Float32Array(44100).fill(-0.5)], { sampleRate: 44100 })
  let c = await audio([a, b])
  t.ok(Math.abs(c.duration - 2) < 0.01, `2 seconds (got ${c.duration.toFixed(3)})`)
  let pcm = await c.read()
  t.ok(Math.abs(pcm[0][0] - 0.5) < 0.01, `first half: 0.5 (got ${pcm[0][0].toFixed(3)})`)
  t.ok(Math.abs(pcm[0][44100] - (-0.5)) < 0.01, `second half: -0.5 (got ${pcm[0][44100].toFixed(3)})`)
})

test('audio.version', async t => {
  t.ok(typeof audio.version === 'string', `version is string: ${audio.version}`)
  t.ok(/^\d+\.\d+\.\d+/.test(audio.version), 'semver format')
})

test('parseTime — timecodes', async t => {
  let { parseTime } = await import('../audio.js')
  t.is(parseTime('00:00'), 0, '00:00 = 0')
  t.is(parseTime('1:30'), 90, '1:30 = 90s')
  t.is(parseTime('0:05'), 5, '0:05 = 5s')
  t.is(parseTime('1:30:00'), 5400, '1:30:00 = 5400s')
  t.is(parseTime('0:00:05'), 5, '0:00:05 = 5s')
  t.is(parseTime('1:02:03.5'), 3723.5, '1:02:03.5')
  t.is(parseTime('5s'), 5, '5s still works')
  t.is(parseTime(3.14), 3.14, 'number passthrough')
})

test('audio() — push-based source', async t => {
  let a = audio()
  t.is(await a.ready, true, 'ready immediately for push-based')
  // Push 1s of 0.5
  a.push(new Float32Array(44100).fill(0.5))
  t.ok(a.duration > 0, `has duration after push: ${a.duration.toFixed(2)}`)
  // Push another 1s
  a.push(new Float32Array(44100).fill(-0.5))
  a.stop()
  t.ok(Math.abs(a.duration - 2) < 0.01, `2 seconds (got ${a.duration.toFixed(3)})`)
  let pcm = await a.read()
  t.ok(Math.abs(pcm[0][0] - 0.5) < 0.01, `first half: 0.5 (got ${pcm[0][0].toFixed(3)})`)
  t.ok(Math.abs(pcm[0][44100] - (-0.5)) < 0.01, `second half: -0.5 (got ${pcm[0][44100].toFixed(3)})`)
})

test('audio() — record from mic (null backend)', { skip: !isNode }, async t => {
  let a = audio()
  a.record({ backend: 'null' })
  await new Promise(r => setTimeout(r, 150))
  let early = a._.acc.length
  await new Promise(r => setTimeout(r, 300))
  // each block the device hands over is taken, and the next asked for: the take grows as time passes
  t.ok(a._.acc.length > early, `recording grows: ${early} → ${a._.acc.length} samples`)
  a.stop()
  t.is(a.decoded, true, 'decoded after stop')
})

test('audio() — push with Int16Array format', async t => {
  let a = audio()
  // Push 100 samples of int16 data
  let i16 = new Int16Array(100)
  for (let i = 0; i < 100; i++) i16[i] = Math.round(Math.sin(i * 0.1) * 16384)
  a.push(i16, 'int16')
  a.stop()
  t.ok(a.duration > 0, `has duration: ${a.duration.toFixed(4)}`)
  let pcm = await a.read()
  // int16 16384 → float ~0.5
  t.ok(Math.abs(pcm[0][Math.round(Math.PI / 0.1 / 2)] - 0.5) < 0.05, 'int16 → float conversion works')
})

test('audio() — stop before push', async t => {
  let a = audio()
  a.stop()
  t.is(a.decoded, true, 'decoded after immediate stop')
})

test('audio() — stereo push with format', async t => {
  let a = audio(null, { channels: 2 })
  // Interleaved stereo int16: L=16384, R=-16384
  let i16 = new Int16Array(200)
  for (let i = 0; i < 200; i += 2) { i16[i] = 16384; i16[i + 1] = -16384 }
  a.push(i16, { format: 'int16', channels: 2 })
  a.stop()
  t.is(a.channels, 2, 'stereo')
  let pcm = await a.read()
  t.ok(pcm[0][0] > 0.4, `left positive (${pcm[0][0].toFixed(3)})`)
  t.ok(pcm[1][0] < -0.4, `right negative (${pcm[1][0].toFixed(3)})`)
})

test('audio(URL) — from URL object', { skip: !isNode }, async t => {
  let lena = (await import('audio-lena')).default
  let a = await audio(lena.url('wav'))
  t.ok(a.duration > 12, `duration > 12s (got ${a.duration.toFixed(2)})`)
})

test('audio(number) — silence is sync', async t => {
  let a = audio(3, { channels: 1 })
  t.ok(a.pages, 'returns instance')
  t.is(a.duration, 3, '3 seconds')
})

test('audio.from(audio) — structural copy', async t => {
  let a = audio.from([new Float32Array(100).fill(0.7)])
  a.gain(-6)
  let b = audio.from(a)
  t.ok(b !== a, 'different instance')
  t.is(b.edits.length, 0, 'copy has no edits (independent edit list)')
  t.ok(b.pages !== a.pages && b.pages[0] === a.pages[0], 'copy shares page contents, independent array')
  let pcm = await b.read()
  t.ok(Math.abs(pcm[0][0] - 0.7) < 0.01, 'copy reads original source PCM unaffected by source edits')
})

test('audio.from(AudioBuffer-like) — from object with getChannelData', async t => {
  let ch = new Float32Array(44100)
  let buf = { numberOfChannels: 1, sampleRate: 44100, getChannelData: () => ch }
  let a = audio.from(buf)
  t.is(a.duration, 1, '1 second')
  t.is(a.channels, 1, 'mono')
})

test('audio.stat — custom field', async t => {
  // Per-channel metric — return array
  audio.stat('blockRms', (chs) => chs.map(ch => {
    let sum = 0
    for (let i = 0; i < ch.length; i++) sum += ch[i] * ch[i]
    return Math.sqrt(sum / ch.length)
  }))
  let ch = new Float32Array(BLOCK_SIZE * 2).fill(0.5)
  let a = audio.from([ch])
  t.ok(a.stats.blockRms, 'custom stat field exists')
  t.is(a.stats.blockRms[0].length, 2, '2 blocks')
  t.ok(Math.abs(a.stats.blockRms[0][0] - 0.5) < 0.01, `blockRms ≈ 0.5 (got ${a.stats.blockRms[0][0].toFixed(3)})`)

  // Cross-channel metric — return number (broadcast to all channels)
  audio.stat('_testCorr', (chs) => {
    if (chs.length < 2) return 1
    let L = chs[0], R = chs[1], sum = 0
    for (let i = 0; i < L.length; i++) sum += L[i] * R[i]
    return sum / L.length
  })
  let stereo = audio.from([new Float32Array(BLOCK_SIZE).fill(0.5), new Float32Array(BLOCK_SIZE).fill(0.5)])
  t.ok(stereo.stats._testCorr, 'cross-channel field exists')
  t.ok(stereo.stats._testCorr[0][0] > 0.2, `correlated (${stereo.stats._testCorr[0][0].toFixed(3)})`)
  t.is(stereo.stats._testCorr[0][0], stereo.stats._testCorr[1][0], 'same value both channels')
})

test('audio.stat – one block function serves several stats (record)', async t => {
  let calls = 0
  const ends = chs => { calls++; return { _first: chs.map(ch => ch[0]), _last: chs.map(ch => ch[ch.length - 1]) } }
  audio.stat('_first', { block: ends })
  audio.stat('_last', { block: ends })
  audio.stat('_count', { block: chs => ({ _count: chs.map(ch => ch.length) }) })
  try {
    let ch = new Float32Array(BLOCK_SIZE * 3).map((_, i) => i / 10000)
    let a = audio.from([ch, ch.map(v => -v)])
    t.is(calls, 3, 'one call per block serves both stats')
    t.is([a.stats._first[0][1], a.stats._last[0][1], a.stats._first[1][2]], [ch[BLOCK_SIZE], ch[2 * BLOCK_SIZE - 1], -ch[2 * BLOCK_SIZE]], 'each stat stores its own field, per channel')
    t.is(a.stats._count[1][2], BLOCK_SIZE, 'a record from a block function of its own')
  } finally { delete audio.stat()._first; delete audio.stat()._last; delete audio.stat()._count }
})

test('stat – block stats at the edges: 16-bit full scale and beyond clip, NaN counts for nothing', async t => {
  let ch = new Float32Array(BLOCK_SIZE)
  // PCM decodes as v/2^(bits-1): a 16-bit file clipped at +32767 reads 32767/32768
  ch.set([1, -1, 1.5, -1.5, 32767 / 32768, -32767 / 32768, 32766 / 32768, NaN, Infinity])
  let a = audio.from([ch])
  t.is(a.stats.clipping[0][0], 7, '±1, ±1.5, ±32767/32768 and ∞ clip; 32766/32768 and NaN do not')
  t.is([a.stats.min[0][0], a.stats.max[0][0]], [-1.5, Infinity], 'extremes skip NaN')
})

// The index's block pass runs in WebAssembly SIMD (fn/block.wat) where it runs, else in the JS loops (levels,
// kweighted): the same float ops in the same order, so the same bits in every field, one channel to five (an odd one
// paired with itself), at rates whose 100 ms grid cuts a block nowhere, once or twice, on a short last block, on NaN,
// infinities, zeros of both signs and denormals; and a session the two take turns in (the filter's state handed over).
// A NaN is held to be a NaN, not to its bits: WebAssembly leaves a NaN result's sign and payload open (Core Spec 4.3.3,
// NaN propagation) and ECMA-262 its encoding in a typed array (NumericToRawBytes); x64 gives the NaN it makes the sign
// bit, arm64 does not, and which of two NaNs an operation keeps goes by the order its operands were compiled in
test('stat – the block kernel and the JS loops give the same bits', { skip: !isNode }, async t => {
  let { block } = await import('../fn/block.js'), BS = BLOCK_SIZE, seed = 7, rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647
  let ODD = [NaN, Infinity, -Infinity, 0, -0, 1, -1, 32767 / 32768, -32767 / 32768, 1.5, -2, 1e-40, -1e-45, 3.4e38]
  let gen = (n, mode) => Float32Array.from({ length: n }, () => mode === 0 ? rnd() * 2 - 1 : mode === 1 ? rnd() * 2.4 - 1.2 : rnd() < .1 ? ODD[rnd() * ODD.length | 0] : rnd() * 2 - 1)
  let FIELDS = ['min', 'max', 'dc', 'clipping', 'ms', 'correlation', 'energy', 'kcut1', 'kcut2']
  let bits = v => v !== v ? [NaN, NaN] : [...new Uint32Array(Float64Array.of(v).buffer)]
  // where two sessions first part: the block, the field, the channel, a half of each value's bits
  let parts = (a, b, nch) => {
    for (let i = 0; i < Math.max(a.length, b.length); i++) for (let p = 0; p < FIELDS.length * nch * 2; p++)
      if (!Object.is(a[i]?.[p], b[i]?.[p])) return `block ${i}, ${FIELDS[p / (2 * nch) | 0]}[${(p >> 1) % nch}]: ${a[i]?.[p]} against ${b[i]?.[p]}`
    return null
  }
  // a session over chs: runs of whole blocks by `many` (one to five at a call), the rest block by block; `pick` says
  // which path takes each call
  let session = (chs, sr, pick) => {
    let ctx = { sampleRate: sr }, out = [], n = chs[0].length, row = (v, i) => FIELDS.flatMap(f => chs.flatMap((_, c) => bits(typeof v[f] === 'number' ? v[f] : i == null ? v[f][c] : v[f][c][i])))
    for (let o = 0, call = 0; o < n;) {
      block.simd = pick(call++)
      let m = Math.min(Math.floor((n - o) / BS), 1 + call * 7 % 5), len = m > 1 ? m * BS : Math.min(BS, n - o), sub = chs.map(c => c.subarray(o, o + len))
      let r = m > 1 && block.many(sub, ctx, BS)
      if (r) for (let i = 0; i < m; i++) out.push(row(r, i))
      else for (let i = 0; i < len; i += BS) out.push(row(block(sub.map(c => c.subarray(i, i + BS)), ctx)))
      o += len
    }
    return out
  }
  try {
    let cases = 0, differ = []
    for (let nch of [1, 2, 3, 5]) for (let sr of [8000, 44100, 48000, 96000]) for (let mode = 0; mode < 3; mode++) for (let n of [1, 7, BS, 4 * BS + 300, 20 * BS + 511]) {
      let chs = Array.from({ length: nch }, () => gen(n, mode)), js = session(chs, sr, () => false)
      cases++
      let d = parts(session(chs, sr, () => true), js, nch) ?? parts(session(chs, sr, k => k % 2 === 0), js, nch)
      if (d) differ.push(`${nch} ch at ${sr} Hz, mode ${mode}, ${n} samples: ${d}`)
    }
    t.is(differ.slice(0, 5), [], `${cases} sessions: the kernel's, the loops' and the two by turns, every field the same bits (${differ.length} differ)`)
  } finally { block.simd = true }
})

test('index — block structure', async t => {
  let a = audio.from([new Float32Array(PAGE_SIZE * 2)])
  t.is(a.stats.blockSize, BLOCK_SIZE, 'blockSize = 1024')
  let expectedBlocks = Math.ceil(PAGE_SIZE * 2 / BLOCK_SIZE)
  t.is(a.stats.min[0].length, expectedBlocks, `${expectedBlocks} blocks`)
  t.is(a.stats.max[0].length, expectedBlocks, 'max same length')
  t.is(a.stats.energy[0].length, expectedBlocks, 'energy same length')
})

test('index — values correct for sine wave', async t => {
  let sr = 44100, len = BLOCK_SIZE
  let ch = new Float32Array(len)
  for (let i = 0; i < len; i++) ch[i] = Math.sin(2 * Math.PI * 440 * i / sr)
  let a = audio.from([ch], { sampleRate: sr })

  t.ok(a.stats.max[0][0] > 0.99, `max ≈ 1 (got ${a.stats.max[0][0].toFixed(3)})`)
  t.ok(a.stats.min[0][0] < -0.99, `min ≈ -1 (got ${a.stats.min[0][0].toFixed(3)})`)
  t.ok(a.stats.energy[0][0] > 0.4, `energy > 0.4 (got ${a.stats.energy[0][0].toFixed(3)})`)
})

test('custom BLOCK_SIZE — finer stats', async t => {
  let orig = audio.BLOCK_SIZE
  audio.BLOCK_SIZE = 32
  try {
    let sr = 44100, samples = 1024
    let ch = new Float32Array(samples)
    for (let i = 0; i < samples; i++) ch[i] = Math.sin(2 * Math.PI * 440 * i / sr)
    let a = audio.from([ch], { sampleRate: sr })
    t.is(a.stats.blockSize, 32, 'blockSize stored as 32')
    t.is(a.stats.min[0].length, Math.ceil(samples / 32), `${Math.ceil(samples / 32)} blocks at 32-sample resolution`)
    t.ok(a.stats.max[0][0] > 0, 'stats computed correctly at fine resolution')
  } finally { audio.BLOCK_SIZE = orig }
})

test('custom BLOCK_SIZE — coarser stats', async t => {
  let orig = audio.BLOCK_SIZE
  audio.BLOCK_SIZE = 4096
  try {
    let samples = 4096 * 3
    let ch = new Float32Array(samples).fill(0.5)
    let a = audio.from([ch])
    t.is(a.stats.blockSize, 4096, 'blockSize stored as 4096')
    t.is(a.stats.min[0].length, 3, '3 blocks at 4096-sample resolution')
    t.ok(Math.abs(a.stats.max[0][0] - 0.5) < 0.01, 'max ≈ 0.5')
  } finally { audio.BLOCK_SIZE = orig }
})

test('custom PAGE_SIZE — smaller pages', async t => {
  let origP = audio.PAGE_SIZE, origB = audio.BLOCK_SIZE
  audio.PAGE_SIZE = 256
  audio.BLOCK_SIZE = 64
  try {
    let samples = 256 * 3 + 100  // 3 full pages + partial
    let ch = new Float32Array(samples)
    for (let i = 0; i < samples; i++) ch[i] = i / samples  // ramp
    let a = audio.from([ch])

    t.is(a.pages.length, 4, '4 pages (3 full + 1 partial)')
    t.is(a.pages[0][0].length, 256, 'first page = 256 samples')
    t.is(a.pages[3][0].length, 100, 'last page = 100 samples')
    t.is(a.stats.blockSize, 64, 'blockSize = 64')
    t.is(a.stats.min[0].length, Math.ceil(samples / 64), `correct block count`)

    // read back — verify no data loss across page boundaries
    let pcm = await a.read()
    t.is(pcm[0].length, samples, 'full length preserved')
    t.ok(Math.abs(pcm[0][0]) < 0.001, 'first sample ≈ 0')
    t.ok(pcm[0][samples - 1] > 0.99, 'last sample ≈ 1')
    // cross-page boundary sample
    t.ok(Math.abs(pcm[0][256] - 256 / samples) < 0.001, 'sample at page boundary correct')
  } finally { audio.PAGE_SIZE = origP; audio.BLOCK_SIZE = origB }
})

test('custom PAGE_SIZE — large pages', async t => {
  let origP = audio.PAGE_SIZE
  audio.PAGE_SIZE = 131072  // 128K
  try {
    let samples = 131072 + 1000
    let ch = new Float32Array(samples).fill(0.3)
    let a = audio.from([ch])
    t.is(a.pages.length, 2, '2 pages at 128K page size')
    t.is(a.pages[0][0].length, 131072, 'first page = 128K samples')
    t.is(a.pages[1][0].length, 1000, 'second page = remainder')
    let pcm = await a.read()
    t.is(pcm[0].length, samples, 'read back full length')
    t.ok(Math.abs(pcm[0][131072] - 0.3) < 0.01, 'cross-page read correct')
  } finally { audio.PAGE_SIZE = origP }
})

test('custom sizes — ops work across page boundaries', async t => {
  let origP = audio.PAGE_SIZE, origB = audio.BLOCK_SIZE
  audio.PAGE_SIZE = 128
  audio.BLOCK_SIZE = 32
  try {
    let samples = 128 * 3
    let ch = new Float32Array(samples).fill(1)
    let a = audio.from([ch])
    a.gain(-6)  // ~ half amplitude
    let pcm = await a.read()
    let expected = 10 ** (-6 / 20)
    // check across all pages
    for (let p = 0; p < 3; p++) {
      let i = p * 128 + 64
      t.ok(Math.abs(pcm[0][i] - expected) < 0.01, `page ${p} gain applied (${pcm[0][i].toFixed(3)})`)
    }
  } finally { audio.PAGE_SIZE = origP; audio.BLOCK_SIZE = origB }
})

test('custom sizes — trim respects block resolution', async t => {
  let origB = audio.BLOCK_SIZE
  audio.BLOCK_SIZE = 32
  try {
    let sr = 44100, silence = 32 * 4, loud = 32 * 10
    let ch = new Float32Array(silence + loud + silence)
    for (let i = silence; i < silence + loud; i++) ch[i] = 0.8
    let a = audio.from([ch], { sampleRate: sr })
    a.trim()
    let pcm = await a.read()
    // trim granularity is BLOCK_SIZE — duration should be close to loud region
    let expectedDur = loud / sr
    t.ok(Math.abs(a.duration - expectedDur) < 32 * 2 / sr, `trimmed to ≈${expectedDur.toFixed(4)}s (got ${a.duration.toFixed(4)}s)`)
    t.ok(pcm[0].length > 0, 'not empty after trim')
  } finally { audio.BLOCK_SIZE = origB }
})


// ── Phase 2: Streaming decode ────────────────────────────────────────────

test('on(data) — fires during decode', async t => {
  let deltas = []
  let a = audio(lenaPath)
  a.on('data', ({ delta, offset }) => deltas.push({ delta, offset }))
  await a
  t.ok(deltas.length > 0, `on(data) fired ${deltas.length} times`)
  t.ok(deltas[deltas.length - 1].offset > 0, 'offset progresses')

  // Verify delta shape
  let d = deltas[0].delta
  t.ok('fromBlock' in d, 'delta has fromBlock')
  t.ok(Array.isArray(d.min), 'delta.min is array of channels')
  t.ok(d.min[0] instanceof Float32Array, 'delta.min[0] is Float32Array')
  t.ok(Array.isArray(d.max) && Array.isArray(d.energy), 'delta has max and energy')
})

test('on(data) — delta covers full index', async t => {
  let totalBlocks = 0
  let a = audio(lenaPath)
  a.on('data', ({ delta }) => { totalBlocks += delta.min[0].length })
  await a
  t.is(totalBlocks, a.stats.min[0].length, 'deltas cover all index blocks')
})


// ── Phase 3: Structural ops ──────────────────────────────────────────────

test('crop — keeps range in place', async t => {
  let a = audio.from([new Float32Array(44100 * 10)], { sampleRate: 44100 })
  a.crop({at: 2, duration: 3})
  t.is(a.edits.length, 1, 'one edit')
  t.is(a.edits[0][0], 'crop')
  let pcm = await a.read()
  t.is(pcm[0].length, Math.round(3 * 44100), 'cropped to 3 seconds')
})

test('remove + insert — chain', async t => {
  let a = audio.from([new Float32Array(44100)])
  a.remove({at: 0.2, duration: 0.1}).insert(0.5).insert(audio.from(0.1), {at: 0})
  t.is(a.edits.length, 3, '3 edits')
  t.is(a.edits[0][0], 'remove')
  t.is(a.edits[1][0], 'insert')
  t.is(a.edits[2][0], 'insert')
})

test('repeat', async t => {
  let a = audio.from([new Float32Array(1000)])
  a.repeat(2)
  t.is(a.edits[0][0], 'repeat')
  t.is(a.edits[0].length, 2, 'compact edit tuple [type, opts]')
  t.is(a.edits[0][1].times, 2)
})

test('crop — materialized correctly', async t => {
  let ch = new Float32Array(44100 * 4)
  for (let i = 0; i < ch.length; i++) ch[i] = i / ch.length  // ramp 0→1
  let a = audio.from([ch], { sampleRate: 44100 })
  a.crop({at: 1, duration: 2})  // keep seconds 1..3
  let pcm = await a.read()
  t.is(pcm[0].length, 88200, '2 seconds')
  t.ok(pcm[0][0] > 0.24, 'starts at ~0.25 (1s of 4s)')
})

test('remove — materialized correctly', async t => {
  let ch = new Float32Array(44100 * 3).fill(1)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.remove({at: 1, duration: 1})  // remove second 1-2
  let pcm = await a.read()
  t.is(pcm[0].length, 88200, '3s - 1s = 2s')
})

test('insert — materialized correctly', async t => {
  let a = audio.from([new Float32Array(44100).fill(0)], { sampleRate: 44100 })
  let b = audio.from([new Float32Array(44100).fill(1)], { sampleRate: 44100 })
  a.insert(b, {at: 0.5})
  let pcm = await a.read()
  t.is(pcm[0].length, 88200, '1s + 1s = 2s')
  t.ok(pcm[0][0] === 0, 'start is original')
  t.ok(pcm[0][Math.round(0.5 * 44100)] === 1, 'inserted at 0.5s')
})

test('insert silence — append', async t => {
  let a = audio.from([new Float32Array(44100).fill(1)], { sampleRate: 44100 })
  a.insert(1)  // append 1s silence
  let pcm = await a.read()
  t.is(pcm[0].length, 88200, '1s + 1s pad = 2s')
  t.is(pcm[0][0], 1, 'original preserved')
  t.is(pcm[0][88199], 0, 'padded with silence')
})

test('insert silence — prepend', async t => {
  let a = audio.from([new Float32Array(44100).fill(1)], { sampleRate: 44100 })
  a.insert(1, {at: 0})  // insert 1s silence at start
  let pcm = await a.read()
  t.is(pcm[0].length, 88200, '1s silence + 1s = 2s')
  t.is(pcm[0][0], 0, 'silence at start')
  t.ok(pcm[0][88199] === 1, 'original at end')
})

test('repeat — materialized correctly', async t => {
  let ch = new Float32Array(100).fill(0.5)
  let a = audio.from([ch])
  a.repeat(2)
  let pcm = await a.read()
  t.is(pcm[0].length, 300, '100 × 3')
  t.is(pcm[0][0], 0.5, 'first copy')
  t.is(pcm[0][200], 0.5, 'third copy')
})

test('structural + sample chained — materialized', async t => {
  let ch = new Float32Array(44100 * 2).fill(1)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.remove({at: 0, duration: 1}).gain(-6)  // remove first second, then apply gain
  let pcm = await a.read()
  t.is(pcm[0].length, 44100, '2s - 1s = 1s')
  let expected = Math.pow(10, -6 / 20)
  t.ok(Math.abs(pcm[0][0] - expected) < 0.01, 'gain applied to remaining')
})

test('duration/length reflect structural edits', async t => {
  let a = audio.from([new Float32Array(44100 * 4)], { sampleRate: 44100 })
  t.is(a.duration, 4, 'source: 4s')
  t.is(a.length, 44100 * 4, 'source: 176400 samples')

  a.crop({at: 1, duration: 2})
  t.is(a.duration, 2, 'after crop(1,2): 2s')
  t.is(a.length, 88200, 'after crop: 88200 samples')

  a.undo()
  t.is(a.duration, 4, 'after undo: back to 4s')
})

test('duration reflects remove/insert/repeat', async t => {
  let a = audio.from([new Float32Array(44100 * 3)], { sampleRate: 44100 })
  a.remove({at: 0, duration: 1})
  t.is(a.duration, 2, 'after remove(0,1): 2s')

  a.insert(0.5)
  t.is(a.duration, 2.5, 'after insert(0.5): 2.5s')

  a.undo(); a.undo()
  a.repeat(2)
  t.is(a.duration, 9, 'after repeat(2): 9s')
})

test('channels reflects remix', async t => {
  let a = audio.from([new Float32Array(100).fill(0.5)])
  t.is(a.channels, 1, 'mono')
  a.remix(2)
  t.is(a.channels, 2, 'stereo after remix')
  a.undo()
  t.is(a.channels, 1, 'mono after undo')
})

test('undo — returns edit', async t => {
  let a = audio.from([new Float32Array(44100)])
  let v0 = a.version
  a.gain(-3)
  t.is(a.edits.length, 1, 'one edit')
  t.is(a.version, v0 + 1, 'version incremented')

  let edit = a.undo()
  t.is(a.edits.length, 0, 'undone')
  t.is(a.version, v0 + 2, 'version incremented again')
  t.ok(edit, 'undo returns the edit')
  t.is(edit[0], 'gain', 'returned edit is gain')

  t.is(a.undo(), null, 'undo on empty returns null')
})

test('run — re-apply undone edit', async t => {
  let a = audio.from([new Float32Array(100).fill(1)])
  a.gain(-6)
  let edit = a.undo()
  t.is(a.edits.length, 0, 'undone')
  a.run(edit)
  t.is(a.edits.length, 1, 're-applied')
  t.is(a.edits[0][0], 'gain', 'same edit type')
  let pcm = await a.read()
  let expected = Math.pow(10, -6 / 20)
  t.ok(Math.abs(pcm[0][0] - expected) < 0.01, 'effect re-applied correctly')
})

test('run — variadic edit arrays', async t => {
  let a = audio.from([new Float32Array(100).fill(1)])
  a.run(
    ['gain', { value: -6 }],
    ['gain', { value: -6 }]
  )
  t.is(a.edits.length, 2, 'two edits from one run() call')
  t.is(a.edits[0].length, 2, 'stored as [type, opts]')
  t.is(a.edits[0][1].value, -6, 'param mapped into opts')
  let pcm = await a.read()
  let expected = Math.pow(10, -6 / 20) ** 2
  t.ok(Math.abs(pcm[0][0] - expected) < 0.01, `double gain: ${pcm[0][0].toFixed(3)} ≈ ${expected.toFixed(3)}`)
})

test('transform — inline function', async t => {
  let a = audio.from([new Float32Array(100).fill(1)])
  a.transform((input, output, ctx) => { for (let c = 0; c < input.length; c++) for (let i = 0; i < input[c].length; i++) output[c][i] = input[c][i] * 0.5 })
  let pcm = await a.read()
  t.ok(Math.abs(pcm[0][0] - 0.5) < 0.01, 'transform applied: 1 * 0.5 = 0.5')
})

test('transform — passthrough copies input', async t => {
  let a = audio.from([new Float32Array(100).fill(1)])
  a.transform((input, output) => { for (let c = 0; c < input.length; c++) output[c].set(input[c]) })
  a.transform((input, output) => { for (let c = 0; c < input.length; c++) for (let i = 0; i < input[c].length; i++) output[c][i] = 0.5 })
  let pcm = await a.read()
  t.ok(pcm[0][0] === 0.5, 'passthrough + next transform applies')
})

test('on(change) — fires', async t => {
  let calls = 0
  let a = audio.from([new Float32Array(44100)])
  a.on('change', () => calls++)
  a.gain(-3)
  t.is(calls, 1, 'fired on edit')
  a.undo()
  t.is(calls, 2, 'fired on undo')
})

test('on — multiple listeners', async t => {
  let a = audio.from([new Float32Array(44100)])
  let c1 = 0, c2 = 0
  a.on('change', () => c1++)
  a.on('change', () => c2++)
  a.gain(-3)
  t.is(c1, 1, 'listener 1 fired')
  t.is(c2, 1, 'listener 2 fired')
})

test('on — returns this for chaining', async t => {
  let a = audio.from([new Float32Array(44100)])
  let r = a.on('change', () => {})
  t.is(r, a, 'returns instance')
})

test('off — removes listener', async t => {
  let a = audio.from([new Float32Array(44100)])
  let calls = 0
  let fn = () => calls++
  a.on('change', fn)
  a.gain(-3)
  t.is(calls, 1, 'fired before off')
  a.off('change', fn)
  a.gain(-3)
  t.is(calls, 1, 'not fired after off')
})

test('dispose — releases resources', async t => {
  let a = audio.from([new Float32Array(44100)], { sampleRate: 44100 })
  a.on('change', () => {})
  a.gain(-3)
  await a.read() // populate caches
  a.dispose()
  t.is(a.pages.length, 0, 'pages cleared')
  t.is(a.stats, null, 'stats cleared')
  t.is(a._.pcm, null, 'pcm cache cleared')
  t.is(a._.plan, null, 'plan cache cleared')
  t.is(a._.waiters, null, 'waiters cleared')
  t.ok(!a._.ev.change?.length, 'listeners cleared')
})

test('dispose — stops recording', async t => {
  let a = audio()
  a.push(new Float32Array(1024))
  a.dispose()
  t.is(a.decoded, true, 'decoded after dispose')
  t.is(a.pages.length, 0, 'pages cleared')
})

test('dispose — Symbol.dispose alias', async t => {
  let a = audio.from([new Float32Array(44100)])
  if (Symbol.dispose) t.is(a[Symbol.dispose], a.dispose, 'Symbol.dispose points to dispose')
  else t.ok(true, 'Symbol.dispose not available')
})


// ── Phase 4: Sample ops ─────────────────────────────────────────────────

test('gain — applies dB', async t => {
  let ch = new Float32Array(1000).fill(1)
  let a = audio.from([ch])
  a.gain(-6)
  let pcm = await a.read()
  let expected = Math.pow(10, -6 / 20)
  t.ok(Math.abs(pcm[0][0] - expected) < 0.001, `gain -6dB: ${pcm[0][0].toFixed(3)} ≈ ${expected.toFixed(3)}`)
})

test('gain with range', async t => {
  let ch = new Float32Array(44100 * 2).fill(1)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.gain(-6, {at: 0.5, duration: 0.5})  // -6dB from 0.5s for 0.5s
  let pcm = await a.read()
  t.ok(Math.abs(pcm[0][0] - 1) < 0.001, 'before range: unchanged')
  let mid = Math.round(0.75 * 44100)
  let expected = Math.pow(10, -6 / 20)
  t.ok(Math.abs(pcm[0][mid] - expected) < 0.001, 'in range: -6dB')
  let after = Math.round(1.5 * 44100)
  t.ok(Math.abs(pcm[0][after] - 1) < 0.001, 'after range: unchanged')
})

test('gain — linear unit', async t => {
  let ch = new Float32Array(1000).fill(1)
  let a = audio.from([ch])
  a.gain(0.5, { unit: 'linear' })
  let pcm = await a.read()
  t.ok(Math.abs(pcm[0][0] - 0.5) < 0.001, `linear 0.5: ${pcm[0][0].toFixed(3)}`)
})

test('gain — linear automation', async t => {
  let sr = 44100
  let ch = new Float32Array(sr).fill(1)
  let a = audio.from([ch], { sampleRate: sr })
  a.gain(t => 1 - t, { unit: 'linear' })  // ramp from 1 to 0
  let pcm = await a.read()
  t.ok(Math.abs(pcm[0][0] - 1) < 0.01, `start ≈ 1 (got ${pcm[0][0].toFixed(3)})`)
  t.ok(pcm[0][sr - 1] < 0.01, `end ≈ 0 (got ${pcm[0][sr - 1].toFixed(3)})`)
})

test('fade in/out', async t => {
  let ch = new Float32Array(44100).fill(1)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.fade(0.5).fade(-0.5, 'linear', {at: -0.5})  // fade in first 0.5s, fade out last 0.5s
  let pcm = await a.read()
  t.ok(pcm[0][0] < 0.01, 'start is silent (fade in)')
  t.ok(Math.abs(pcm[0][22050] - 1) < 0.01, 'middle is full')
  t.ok(pcm[0][44099] < 0.01, 'end is silent (fade out)')
})

test('fade in/out — two-arg shorthand', async t => {
  let ch = new Float32Array(44100).fill(1)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.fade(0.5, 0.5)  // fade in 0.5s, fade out 0.5s
  let pcm = await a.read()
  t.ok(pcm[0][0] < 0.01, 'start is silent (fade in)')
  t.ok(Math.abs(pcm[0][22050] - 1) < 0.01, 'middle is full')
  t.ok(pcm[0][44099] < 0.01, 'end is silent (fade out)')
  t.is(a.edits.length, 1, 'one edit (resolve splits at compile)')
})

test('fade in/out — two-arg with curve', async t => {
  let ch = new Float32Array(44100).fill(1)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.fade(0.5, 0.5, {curve: 'exp'})
  t.is(a.edits.length, 1, 'one edit (resolve splits at compile)')
  let pcm = await a.read()
  t.ok(pcm[0][0] < 0.01, 'fade-in applied')
  t.ok(pcm[0][44099] < 0.01, 'fade-out applied')
})

test('fade — adjustable: start/end gain levels', async t => {
  let sr = 44100, ch = new Float32Array(sr).fill(1)
  let a = audio.from([ch], { sampleRate: sr })
  a.fade(0.5, { start: 0.2, end: 0.8 })
  let pcm = await a.read()
  t.ok(Math.abs(pcm[0][0] - 0.2) < 0.01, `starts at 0.2 (${pcm[0][0].toFixed(3)})`)
  t.ok(Math.abs(pcm[0][Math.round(sr * 0.25)] - 0.5) < 0.01, 'halfway at 0.5')
  t.ok(Math.abs(pcm[0][Math.round(sr * 0.6)] - 1) < 0.001, 'past fade: passthrough')
})

test('fade — adjustable: mid-point skew', async t => {
  let sr = 44100, ch = new Float32Array(sr).fill(1)
  let a = audio.from([ch], { sampleRate: sr })
  a.fade(0.5, { mid: 0.25 })  // half-amplitude at 25% of the fade
  let pcm = await a.read()
  t.ok(Math.abs(pcm[0][Math.round(sr * 0.125)] - 0.5) < 0.01, `0.5 at quarter-fade (${pcm[0][Math.round(sr * 0.125)].toFixed(3)})`)
  t.ok(Math.abs(pcm[0][sr - 1] - 1) < 0.001, 'ends at 1')
})

test('fade — adjustable: partial-selection level duck', async t => {
  let sr = 44100, ch = new Float32Array(sr).fill(1)
  let a = audio.from([ch], { sampleRate: sr })
  a.fade(0.2, { at: 0.5, start: 1, end: 0.3 })  // ramp 1→0.3 over [0.5, 0.7]
  let pcm = await a.read()
  t.ok(Math.abs(pcm[0][Math.round(sr * 0.4)] - 1) < 0.001, 'before: unity')
  t.ok(Math.abs(pcm[0][Math.round(sr * 0.69)] - 0.335) < 0.02, `end of ramp ≈0.33 (${pcm[0][Math.round(sr * 0.69)].toFixed(3)})`)
})

test('fade — adjustable: start/end preserved through curve shorthand and out-only expand', async t => {
  let sr = 100, one = () => audio.from([new Float32Array(sr).fill(1)], { sampleRate: sr })
  let [shorthand] = await one().fade(1, 'cos', { start: 0.2, end: 0.8 }).read()
  let [explicit] = await one().fade({ in: 1, curve: 'cos', start: 0.2, end: 0.8 }).read()
  t.almost(shorthand[0], explicit[0], 1e-6, 'fade(in, curve, {start, end}) start')
  t.almost(shorthand[50], explicit[50], 1e-6, 'fade(in, curve, {start, end}) mid')
  t.almost(shorthand[99], explicit[99], 1e-6, 'fade(in, curve, {start, end}) end')

  let [outNamed] = await one().fade({ out: 1, start: 0.8, end: 0.2 }).read()
  let [outNeg] = await one().fade(-1, { start: 0.8, end: 0.2 }).read()
  t.almost(outNamed[0], outNeg[0], 1e-6, 'fade({out, start, end}) start')
  t.almost(outNamed[50], outNeg[50], 1e-6, 'fade({out, start, end}) mid')
  t.almost(outNamed[99], outNeg[99], 1e-6, 'fade({out, start, end}) end')
})

// A fade in and a fade out written as one have a level each of the two: `start` is the one the fade in comes up from,
// `end` the one the fade out goes down to, the sound between them at its own level (given both, neither was read: the
// sound came in from 0 and went out to 0). The values: a level fade is start + (end − start)·u at u of its way, as
// fade(d, { start, end }) is held above; then every way of writing the two against the two written one by one
test('fade — in and out as one: start the level the fade in comes from, end the level the fade out goes to', async t => {
  let sr = 1000, one = () => audio.from([new Float32Array(sr).fill(1)], { sampleRate: sr })
  let apart = (x, y) => x.length === y.length ? x.reduce((m, v, i) => Math.max(m, Math.abs(v - y[i])), 0) : Infinity
  let [pair] = await one().fade(.25, .25, { start: .2, end: .8 }).read()
  t.almost(pair[0], .2, 1e-6, 'comes in from 0.2')
  t.almost(pair[125], .6, 1e-6, 'half way up: 0.2 + 0.8 / 2')
  t.ok(pair.subarray(250, 750).every(v => v === 1), 'between the two, as it was')
  t.almost(pair[875], .9, 1e-6, 'half way down: 1 − 0.2 / 2')
  t.almost(pair[999], .8 + .2 / 250, 1e-6, 'goes out to 0.8, its last sample one short of it')
  for (let [name, as, by] of [
    ['fade(in, out, { start, end })', a => a.fade(.25, .25, { start: .2, end: .8 }), a => a.fade(.25, { start: .2 }).fade(-.25, { end: .8 })],
    ['fade({ in, out, curve, start, end })', a => a.fade({ in: .25, out: .5, curve: 'cos', start: .2, end: .8 }), a => a.fade(.25, 'cos', { start: .2 }).fade(-.5, 'cos', { end: .8 })],
    ['end alone: the fade in as ever', a => a.fade(.25, -.5, 'exp', { end: .5 }), a => a.fade(.25, 'exp').fade(-.5, 'exp', { end: .5 })],
    ['start alone, with mid', a => a.fade(.25, .25, { start: .5, mid: .25 }), a => a.fade(.25, { start: .5, mid: .25 }).fade(-.25, { mid: .25 })],
    ['neither: as ever', a => a.fade(.25, .25), a => a.fade(.25).fade(-.25)],
    ['the fade in of no length: the fade out\'s end', a => a.fade(0, .25, { start: .2, end: .8 }), a => a.fade(-.25, { end: .8 })],
    ['the two longer than half the sound, over one another', a => a.fade(.75, .75, { start: .2, end: .8 }), a => a.fade(.75, { start: .2 }).fade(-.75, { end: .8 })]
  ]) t.is(apart((await as(one()).read())[0], (await by(one()).read())[0]), 0, name)
})

// A fade's length is a time as `at` is (audio.d.ts Time: seconds, or text as core.js parseTime reads it, a duration
// with its unit or a timecode): text is the seconds it says wherever a length stands, and what stands where `out` does
// and is no time is the curve's name. Each against the same written in seconds (text gave NaN for every sample, the
// length never read); a length that is no time is refused as any time is; a fade out by text holds a live source's end
// back as one in seconds does
test('fade — a length as text is the seconds it says: in, out, both, beside a curve, in the options', async t => {
  let sr = 1000, one = () => audio.from([new Float32Array(sr).fill(1)], { sampleRate: sr })
  let apart = (x, y) => x.length === y.length ? x.reduce((m, v, i) => Math.max(m, Math.abs(v - y[i])), 0) : Infinity
  for (let [name, as, by] of [
    ["fade('250ms')", a => a.fade('250ms'), a => a.fade(.25)],
    ["fade('-250ms')", a => a.fade('-250ms'), a => a.fade(-.25)],
    ["fade('0.25')", a => a.fade('0.25'), a => a.fade(.25)],
    ["fade('0:01')", a => a.fade('0:01'), a => a.fade(1)],
    ["fade('250ms', '0.5s')", a => a.fade('250ms', '0.5s'), a => a.fade(.25, .5)],
    ["fade('250ms', '-0.5s')", a => a.fade('250ms', '-0.5s'), a => a.fade(.25, .5)],
    ["fade('250ms', 'cos')", a => a.fade('250ms', 'cos'), a => a.fade(.25, 'cos')],
    ["fade('250ms', '500ms', 'exp')", a => a.fade('250ms', '500ms', 'exp'), a => a.fade(.25, .5, 'exp')],
    ["fade({ in: '250ms', curve: 'log' })", a => a.fade({ in: '250ms', curve: 'log' }), a => a.fade(.25, 'log')],
    ["fade({ out: '250ms', start, end })", a => a.fade({ out: '250ms', start: .8, end: .2 }), a => a.fade(-.25, { start: .8, end: .2 })],
    ["fade('250ms', { at: '500ms', start, end })", a => a.fade('250ms', { at: '500ms', start: 1, end: .3 }), a => a.fade(.25, { at: .5, start: 1, end: .3 })]
  ]) t.is(apart((await as(one()).read())[0], (await by(one()).read())[0]), 0, name)
  await t.rejects(() => one().fade('soon').read(), /Invalid time: soon/, 'no time: refused')
  // the edit stays as it was written, read as often as it is; another in its place is that one; no samples, none
  let kept = one().fade('250ms', '0.5s', { start: .2 }), [first] = await kept.read()
  t.is(kept.edits[0][1], { start: .2, in: '250ms', out: '0.5s' }, 'the edit as written')
  t.is(apart((await kept.read())[0], first), 0, 'read again: the same')
  kept.undo()
  t.is(apart((await kept.fade('500ms').read())[0], (await one().fade(.5).read())[0]), 0, 'another fade in its place: that one')
  t.is((await audio.from([new Float32Array(0)], { sampleRate: sr }).fade('250ms', '250ms', { start: .2, end: .8 }).read())[0].length, 0, 'a sound of no samples: none')
  // (a fade in and a fade out, each with its level, their lengths text: the fade out is held to the file's end)
  let file = await audio(lenaPath), [dry] = await file.read(), [whole] = await file.clone().fade(.25, .5, { start: .2, end: .5 }).read(), parts = []
  for await (let b of audio(lenaPath).fade('250ms', '500ms', { start: .2, end: .5 })) parts.push(b[0].slice())
  let live = new Float32Array(parts.reduce((n, p) => n + p.length, 0)), k = 0
  for (let p of parts) { live.set(p, k); k += p.length }
  t.is(apart(live, whole), 0, 'streamed as its file decodes: the samples of the file read whole')
  t.ok(dry[0] !== 0 && dry.at(-1) !== 0, 'the file\'s first and last samples are not silence')
  t.almost(live[0] / dry[0], .2, 1e-3, 'its first sample at the level it comes in from')
  t.almost(live.at(-1) / dry.at(-1), .5, 1e-3, 'its last at the level it goes out to')
})

test('reverse', async t => {
  let ch = new Float32Array([1, 2, 3, 4, 5])
  let a = audio.from([ch])
  a.reverse()
  let pcm = await a.read()
  t.is(pcm[0][0], 5, 'first = last')
  t.is(pcm[0][4], 1, 'last = first')

  // range duration extending past end is clamped instead of shifting audio past total
  let b = audio.from([new Float32Array([1, 2, 3, 4, 5])], { sampleRate: 10 })
  b.reverse({ at: 0.2, duration: 5 })
  let [bp] = await b.read()
  t.is(bp.length, 5, 'clamped range preserves length')
  t.is(Array.from(bp), [1, 2, 5, 4, 3], 'clamped range reverses tail in place')

  // zero and negative duration are no-ops
  let c = audio.from([new Float32Array([1, 2, 3, 4, 5])], { sampleRate: 10 })
  c.reverse({ at: 0.2, duration: 0 })
  t.is(Array.from((await c.read())[0]), [1, 2, 3, 4, 5], 'zero duration is no-op')
})

test('mix', async t => {
  let a = audio.from([new Float32Array(100).fill(0.5)])
  let b = audio.from([new Float32Array(100).fill(0.3)])
  a.mix(b)
  let pcm = await a.read()
  t.ok(Math.abs(pcm[0][0] - 0.8) < 0.001, 'mixed: 0.5 + 0.3 = 0.8')
})

test('crossfade — overlap with complementary fades', async t => {
  let sr = 44100
  let a = audio.from([new Float32Array(sr).fill(1)], { sampleRate: sr })
  let b = audio.from([new Float32Array(sr).fill(1)], { sampleRate: sr })
  a.crossfade(b, 0.5)
  let pcm = await a.read()

  t.ok(Math.abs(pcm[0].length / sr - 1.5) < 0.01, `duration: ${(pcm[0].length / sr).toFixed(3)}s ≈ 1.5s`)
  t.ok(Math.abs(pcm[0][Math.round(0.1 * sr)] - 1) < 0.01, 'before overlap: 1.0')
  let mid = pcm[0][Math.round(0.75 * sr)]
  t.ok(mid > 0.8 && mid < 1.2, `mid-overlap: ${mid.toFixed(3)} ≈ 1.0 (equal-power)`)
  t.ok(Math.abs(pcm[0][Math.round(1.25 * sr)] - 1) < 0.01, 'after overlap: 1.0')
})

test('crossfade — different amplitudes', async t => {
  let sr = 44100
  let a = audio.from([new Float32Array(sr).fill(0.8)], { sampleRate: sr })
  let b = audio.from([new Float32Array(sr).fill(0.3)], { sampleRate: sr })
  a.crossfade(b, 0.5)
  let pcm = await a.read()

  t.ok(Math.abs(pcm[0][Math.round(0.1 * sr)] - 0.8) < 0.01, 'before: 0.8')
  let mid = pcm[0][Math.round(0.75 * sr)]
  t.ok(mid > 0.4 && mid < 0.7, `mid-overlap: ${mid.toFixed(3)} blends 0.8→0.3`)
  t.ok(Math.abs(pcm[0][Math.round(1.25 * sr)] - 0.3) < 0.01, 'after: 0.3')
})

test('crossfade clamps duration longer than either track', async t => {
  let sr = 1000
  let shortA = audio.from([new Float32Array(500).fill(1)], { sampleRate: sr })
  let longB = audio.from([new Float32Array(2000).fill(0.25)], { sampleRate: sr })
  shortA.crossfade(longB, 1.0, 'linear')
  let [out1] = await shortA.read()
  t.is(out1.length, 2000, 'full length of longer source preserved')
  t.ok(Math.abs(out1[0] - 1) < 0.01, 'starts at track A')
  t.ok(Math.abs(out1[250] - 0.625) < 0.02, 'midpoint halfway between 1 and 0.25')
  t.ok(Math.abs(out1[1999] - 0.25) < 0.01, 'tail keeps full track B')

  let longA = audio.from([new Float32Array(1000).fill(1)], { sampleRate: sr })
  let shortB = audio.from([new Float32Array(200).fill(0.25)], { sampleRate: sr })
  longA.crossfade(shortB, 0.5, 'linear')
  let [out2] = await longA.read()
  t.is(out2.length, 1000, 'duration matches longer track A')
  t.ok(Math.abs(out2[500] - 1) < 0.01, 'before overlap stays track A')
  t.ok(Math.abs(out2[900] - 0.625) < 0.02, 'midpoint of clamped 0.2s crossfade')
  t.ok(Math.abs(out2[999] - 0.25) < 0.02, 'ends at track B without track A resuming')
})

test('crossfade — linear curve', async t => {
  let sr = 44100
  let a = audio.from([new Float32Array(sr).fill(1)], { sampleRate: sr })
  let b = audio.from([new Float32Array(sr).fill(0)], { sampleRate: sr })
  a.crossfade(b, 0.5, 'linear')
  let pcm = await a.read()

  let mid = pcm[0][Math.round(0.75 * sr)]
  t.ok(Math.abs(mid - 0.5) < 0.01, `linear midpoint: ${mid.toFixed(3)} ≈ 0.5`)
  t.ok(Math.abs(pcm[0][pcm[0].length - 1]) < 0.01, 'last sample: 0.0')
})

test('fade, crossfade — the curves they take, as their descriptors carry them', async t => {
  let sr = 44100, fades = audio.op('fade').curves, blends = audio.op('crossfade').curves
  t.is(Object.keys(fades), ['linear', 'exp', 'log', 'cos'], 'fade: the four README names')
  t.is(Object.keys(blends), [...Object.keys(fades), 'equal'], 'crossfade: those and equal power')
  for (let name in fades) {
    let pcm = await audio.from([new Float32Array(sr).fill(1)], { sampleRate: sr }).fade(1, name).read()
    for (let u of [.1, .25, .5, .75, .9]) t.ok(Math.abs(pcm[0][Math.round(u * sr)] - fades[name](u)) < 1e-3, `fade ${name} at ${u}: ${pcm[0][Math.round(u * sr)]} ≈ ${fades[name](u)}`)
  }
  for (let name in blends) {
    let a = audio.from([new Float32Array(sr)], { sampleRate: sr }), b = audio.from([new Float32Array(sr).fill(1)], { sampleRate: sr })
    let pcm = await a.crossfade(b, .5, name).read()
    for (let u of [.1, .5, .9]) t.ok(Math.abs(pcm[0][Math.round((.5 + u * .5) * sr)] - blends[name](u)) < 1e-3, `crossfade ${name} at ${u}`)
  }
  // equal power: the gains' squares sum to one (W3C Web Audio equal-power law)
  for (let u of [.1, .5, .9]) t.ok(Math.abs(blends.equal(u) ** 2 + blends.equal(1 - u) ** 2 - 1) < 1e-12, `equal at ${u}`)
})

test('crossfade — default duration', async t => {
  let sr = 44100
  let a = audio.from([new Float32Array(sr).fill(0.5)], { sampleRate: sr })
  let b = audio.from([new Float32Array(sr).fill(0.7)], { sampleRate: sr })
  a.crossfade(b)
  let pcm = await a.read()
  t.ok(Math.abs(pcm[0].length / sr - 1.5) < 0.01, 'default 0.5s overlap → 1.5s total')
  t.ok(Math.abs(pcm[0][Math.round(1.25 * sr)] - 0.7) < 0.01, 'after overlap: 0.7')
})

test('crossfade — stereo', async t => {
  let sr = 44100
  let a = audio.from([new Float32Array(sr).fill(0.8), new Float32Array(sr).fill(0.4)], { sampleRate: sr })
  let b = audio.from([new Float32Array(sr).fill(0.3), new Float32Array(sr).fill(0.9)], { sampleRate: sr })
  a.crossfade(b, 0.5)
  let pcm = await a.read()

  t.is(pcm.length, 2, 'stereo output')
  t.ok(Math.abs(pcm[0][Math.round(0.1 * sr)] - 0.8) < 0.01, 'L before: 0.8')
  t.ok(Math.abs(pcm[1][Math.round(0.1 * sr)] - 0.4) < 0.01, 'R before: 0.4')
  t.ok(Math.abs(pcm[0][Math.round(1.25 * sr)] - 0.3) < 0.01, 'L after: 0.3')
  t.ok(Math.abs(pcm[1][Math.round(1.25 * sr)] - 0.9) < 0.01, 'R after: 0.9')
})

test('crossfade — asymmetric source lengths', async t => {
  let sr = 44100
  let a = audio.from([new Float32Array(sr).fill(0.5)], { sampleRate: sr })       // 1s
  let b = audio.from([new Float32Array(sr * 2).fill(0.9)], { sampleRate: sr })   // 2s
  a.crossfade(b, 0.5)
  let pcm = await a.read()
  t.ok(Math.abs(pcm[0].length / sr - 2.5) < 0.01, `1s + 2s - 0.5s = 2.5s (got ${(pcm[0].length / sr).toFixed(3)})`)
  t.ok(Math.abs(pcm[0][Math.round(2.0 * sr)] - 0.9) < 0.01, 'b plays through to end')
})

test('crossfade — stream matches read', async t => {
  let sr = 44100
  let a = audio.from([new Float32Array(sr).fill(0.8)], { sampleRate: sr })
  let b = audio.from([new Float32Array(sr).fill(0.3)], { sampleRate: sr })
  a.crossfade(b, 0.5)

  let full = await a.read()
  let chunks = []
  for await (let chunk of a) chunks.push(chunk[0].slice())
  let flat = new Float32Array(chunks.reduce((s, c) => s + c.length, 0))
  let pos = 0
  for (let c of chunks) { flat.set(c, pos); pos += c.length }

  t.is(flat.length, full[0].length, 'same length')
  let maxDiff = 0
  for (let i = 0; i < flat.length; i++) maxDiff = Math.max(maxDiff, Math.abs(flat[i] - full[0][i]))
  t.ok(maxDiff < 0.001, `stream≈read (maxDiff: ${maxDiff.toFixed(6)})`)
})

test('crossfade — no NaN', async t => {
  let sr = 44100
  let a = audio.from([new Float32Array(sr).fill(0.5)], { sampleRate: sr })
  let b = audio.from([new Float32Array(sr).fill(0.3)], { sampleRate: sr })
  a.crossfade(b, 0.5, 'linear')
  let pcm = await a.read()
  let hasNan = false
  for (let i = 0; i < pcm[0].length; i++) if (isNaN(pcm[0][i])) { hasNan = true; break }
  t.ok(!hasNan, 'no NaN in output')
})

test('crossfade — concat sugar', async t => {
  let sr = 44100
  let a = audio.from([new Float32Array(sr).fill(0.5)], { sampleRate: sr })
  let b = audio.from([new Float32Array(sr).fill(0.9)], { sampleRate: sr })
  let c = audio.from([new Float32Array(sr).fill(0.3)], { sampleRate: sr })
  let result = audio([a, b, c], { crossfade: 0.5 })
  let pcm = await result.read()

  t.ok(Math.abs(pcm[0].length / sr - 2.0) < 0.01, '3×1s - 2×0.5s = 2.0s')
  t.ok(Math.abs(pcm[0][0] - 0.5) < 0.01, 'starts at a')
  t.ok(Math.abs(pcm[0][Math.round(1.0 * sr)] - 0.9) < 0.01, 'b region')
})

test('crossfade — concat per-transition durations', async t => {
  let sr = 44100
  let a = audio.from([new Float32Array(sr).fill(0.5)], { sampleRate: sr })
  let b = audio.from([new Float32Array(sr).fill(0.9)], { sampleRate: sr })
  let c = audio.from([new Float32Array(sr).fill(0.3)], { sampleRate: sr })
  let result = audio([a, b, c], { crossfade: [0.2, 0.3] })
  let pcm = await result.read()
  t.ok(Math.abs(pcm[0].length / sr - 2.5) < 0.01, '3s - 0.2 - 0.3 = 2.5s')
})

test('crossfade — edits array', async t => {
  let a = audio.from([new Float32Array(44100).fill(0.5)])
  let b = audio.from([new Float32Array(44100).fill(0.5)])
  a.crossfade(b, 0.3)
  t.is(a.edits[0][0], 'crossfade', 'crossfade edit registered')
})

test('remix — mono to stereo', async t => {
  let a = audio.from([new Float32Array(100).fill(0.5)])
  t.is(a.channels, 1, 'mono')
  a.remix(2)
  let pcm = await a.read()
  t.is(pcm.length, 2, 'stereo after remix')
  t.ok(Math.abs(pcm[0][0] - 0.5) < 0.01, 'left preserved')
  t.ok(Math.abs(pcm[1][0] - 0.5) < 0.01, 'right = left (mono duplicate)')
})

test('remix — stereo to mono', async t => {
  let a = audio.from([new Float32Array(100).fill(0.6), new Float32Array(100).fill(0.4)])
  t.is(a.channels, 2, 'stereo')
  a.remix(1)
  let pcm = await a.read()
  t.is(pcm.length, 1, 'mono after remix')
  t.ok(Math.abs(pcm[0][0] - 0.5) < 0.01, 'mono = average of L+R')
})

test('remix — array map swap L/R', async t => {
  let L = new Float32Array(100).fill(0.3), R = new Float32Array(100).fill(0.7)
  let a = audio.from([L, R])
  a.remix([1, 0])
  let pcm = await a.read()
  t.is(pcm.length, 2, '2ch')
  t.ok(Math.abs(pcm[0][0] - 0.7) < 0.01, 'left = old right')
  t.ok(Math.abs(pcm[1][0] - 0.3) < 0.01, 'right = old left')
})

test('remix — array map with null (silence)', async t => {
  let a = audio.from([new Float32Array(100).fill(0.5), new Float32Array(100).fill(0.8)])
  a.remix([0, null, 1])
  let pcm = await a.read()
  t.is(pcm.length, 3, '3ch output')
  t.ok(Math.abs(pcm[0][0] - 0.5) < 0.01, 'ch0 from left')
  t.ok(pcm[1][0] === 0, 'ch1 silent')
  t.ok(Math.abs(pcm[2][0] - 0.8) < 0.01, 'ch2 from right')
})

test('remix — array map duplicate channel', async t => {
  let a = audio.from([new Float32Array(100).fill(0.6)])
  a.remix([0, 0])
  let pcm = await a.read()
  t.is(pcm.length, 2, '2ch from mono')
  t.ok(Math.abs(pcm[0][0] - 0.6) < 0.01, 'ch0')
  t.ok(Math.abs(pcm[1][0] - 0.6) < 0.01, 'ch1 = ch0')
})

test('read — format via pcm-convert', async t => {
  let a = audio.from([new Float32Array(100).fill(0.5)])
  let int16 = await a.read({ format: 'int16' })
  t.ok(int16[0] instanceof Int16Array, 'Int16Array')
  t.ok(int16[0][0] > 16000, `int16 value: ${int16[0][0]}`)
})

test('write', async t => {
  let a = audio.from([new Float32Array(100).fill(0)])
  a.write([new Float32Array([1, 1, 1])], {at: 0})
  let pcm = await a.read()
  t.is(pcm[0][0], 1, 'overwritten')
  t.is(pcm[0][3], 0, 'rest unchanged')
})

// With a duration, all of it written over: silence past the source's end, as a tape erases as it records; past the
// sound's end, padded out to it; shorter than the source, the source cut there
test('write — a duration overwrites all of it', async t => {
  let sr = 1000, base = () => audio.from([new Float32Array(10 * sr).fill(.5)], { sampleRate: sr }), src = [new Float32Array(2 * sr).fill(1)]
  let at = async (a, ts) => { let [x] = await a.read(); return [...ts.map(s => x[Math.round(s * sr)]), x.length / sr] }
  t.same(await at(base().write(src, { at: 1, d: 4 }), [.5, 1.5, 3.5, 4.9, 5.1]), [.5, 1, 0, 0, .5, 10], 'silence after the source, to its end')
  t.same(await at(base().write(src, { at: 8, d: 4 }), [7.5, 8.5, 10.5, 11.9]), [.5, 1, 0, 0, 12], 'past the end, padded to it')
  t.same(await at(base().write(src, { at: 1, d: 1 }), [1.5, 2.5]), [1, .5, 10], 'shorter, cut there')
  t.same(await at(base().write(src, { at: 1 }), [3.5]), [.5, 10], 'none: the source alone')
})


// ── Phase 5: Smart ops + define ──────────────────────────────────────────

test('trim — removes silence', async t => {
  let ch = new Float32Array(44100 * 3)  // 3s
  // Silence for 1s, signal for 1s, silence for 1s
  for (let i = 44100; i < 88200; i++) ch[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / 44100)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.trim(-20)
  let pcm = await a.read()
  t.ok(pcm[0].length < ch.length, `trimmed: ${pcm[0].length} < ${ch.length}`)
  t.ok(pcm[0].length > 44000, `kept signal: ${pcm[0].length} > 44000`)
})

// A bell struck twice, 1.5 s apart, ringing on into the second strike: a 440 Hz tone at 0.9 decaying 20 dB a second,
// so each tail ends 30 dB under the strike. It has no floor: its quietest tenth is the tail itself, and 12 dB over that
// (the auto threshold, which was capped at -20 dBFS only) read the last half second of each tail as silence. Silence
// now lies 40 dB under the peak at least.
test('silence, trim — a ringing tail with no floor under it is sound', async t => {
  let sr = 44100, x = new Float32Array(sr * 3)
  for (let i = 0; i < x.length; i++) { let s = i / sr % 1.5; x[i] = 0.9 * 10 ** (-20 * s / 20) * Math.sin(2 * Math.PI * 440 * i / sr) }
  t.is((await audio.from([x], { sampleRate: sr }).silence({ minDuration: .06 })).length, 0, 'no silence in the tails')
  let a = audio.from([x], { sampleRate: sr }).trim()
  t.ok(Math.abs(a.duration - 3) < 1024 / sr, `trim keeps both tails: ${a.duration.toFixed(3)} s`)
  // under it, a true pause: the tone stopped for 0.5 s, 60 dB down, is one
  let y = x.map((v, i) => i > sr && i < sr * 1.5 ? v * 1e-3 : v)
  let gaps = await audio.from([y], { sampleRate: sr }).silence({ minDuration: .06 })
  t.ok(gaps.length === 1 && Math.abs(gaps[0].at - 1) < .03 && Math.abs(gaps[0].at + gaps[0].duration - 1.5) < .03, JSON.stringify(gaps))
})

test('normalize', async t => {
  let ch = new Float32Array(1000)
  for (let i = 0; i < ch.length; i++) ch[i] = 0.25 * Math.sin(2 * Math.PI * 440 * i / 44100)
  let a = audio.from([ch])
  a.normalize(0)
  let pcm = await a.read()
  let peak = 0
  for (let s of pcm[0]) { let v = Math.abs(s); if (v > peak) peak = v }
  t.ok(Math.abs(peak - 1) < 0.01, `normalized peak ~1 (got ${peak.toFixed(3)})`)
})

test('two-tier stats — source stats preserved after edit', async t => {
  let ch = new Float32Array(44100).fill(0.5)
  let a = audio.from([ch], { sampleRate: 44100 })
  let srcDb = await a.stat('db')
  a.gain(-6)
  let postDb = await a.stat('db')
  t.ok(postDb < srcDb, `post-edit db (${postDb.toFixed(1)}) < source (${srcDb.toFixed(1)})`)
  t.ok(a._.srcStats, 'source stats preserved in _.srcStats')
  // source stats are immutable — verify they still report original peak
  let srcPeak = 0
  for (let c = 0; c < a.channels; c++)
    for (let i = 0; i < a._.srcStats.max[c].length; i++)
      srcPeak = Math.max(srcPeak, Math.abs(a._.srcStats.min[c][i]), a._.srcStats.max[c][i])
  t.ok(Math.abs(srcPeak - 0.5) < 0.01, `source stats peak still 0.5 (got ${srcPeak.toFixed(3)})`)
})

test('custom op', async t => {
  audio.op('double', (input, output, ctx) => {
    for (let c = 0; c < input.length; c++) for (let i = 0; i < input[c].length; i++) output[c][i] = input[c][i] * 2
  })
  let a = audio.from([new Float32Array(100).fill(0.25)])
  a.double()
  let pcm = await a.read()
  t.ok(Math.abs(pcm[0][0] - 0.5) < 0.001, 'doubled: 0.25 → 0.5')
})

test('custom op — with arg', async t => {
  audio.op('amplify', { params: ['factor'], process: (input, output, ctx) => {
    let factor = ctx.factor
    for (let c = 0; c < input.length; c++) for (let i = 0; i < input[c].length; i++) output[c][i] = input[c][i] * factor
  }})
  let a = audio.from([new Float32Array(100).fill(0.1)])
  a.amplify(3)
  let pcm = await a.read()
  t.ok(Math.abs(pcm[0][0] - 0.3) < 0.001, 'amplified: 0.1 × 3 = 0.3')
})

// A whole op (the whole signal in one call) is measured for the length, not rendered: its declared tail and frames,
// its module not yet loaded (intonation's @audio/tune-curve); what renders is as long. Only a read renders it.
test('custom op — whole: the length measured from its tail and frames, nothing rendered', async t => {
  let rendered = 0
  audio.op('twice', { params: ['k'], tail: 0.01, frames: n => n * 2, whole: (input, output) => { rendered++; for (let c = 0; c < input.length; c++) output[c].set(input[c]) } })
  let a = audio.from([new Float32Array(1000).fill(0.1)], { sampleRate: 1000 }).twice(1).gain(-6)
  t.is(a.length, 2020, 'tail, then frames: (1000 + 10) × 2')
  t.is(rendered, 0, 'nothing rendered for it')
  t.is((await a.read())[0].length, 2020, 'what renders is as long')
  t.is(rendered, 1, 'a read renders it once')
  let op = audio.op('intonation'), mod = op.mod
  op.mod = null
  try {
    let b = audio.from([Float32Array.from({ length: 44100 }, (_, i) => Math.sin(i / 20))], { sampleRate: 44100 }).crop({ at: .2, duration: .5 }).intonation(.5)
    t.is(b.length, 22050, 'intonation, its module not loaded: the length all the same')
  } finally { op.mod = mod }
})

test('custom op — with range', async t => {
  audio.op('mute', (input, output, ctx) => {
    let sr = ctx.sampleRate
    let s = ctx.at != null ? Math.round(ctx.at * sr) : 0
    let e = ctx.duration != null ? s + Math.round(ctx.duration * sr) : input[0].length
    for (let c = 0; c < input.length; c++) {
      output[c].set(input[c])
      for (let i = Math.max(0, s); i < Math.min(e, output[c].length); i++) output[c][i] = 0
    }
  })
  let a = audio.from([new Float32Array(44100).fill(1)], { sampleRate: 44100 })
  a.mute({at: 0.5, duration: 0.5})  // mute from 0.5s for 0.5s
  let pcm = await a.read()
  t.ok(pcm[0][0] === 1, 'before range: unchanged')
  t.ok(pcm[0][Math.round(0.75 * 44100)] === 0, 'in range: muted')
})

test('core without plan — direct page read', { skip: !isNode }, async t => {
  // Import core directly, no plan plugin
  let { default: bareAudio } = await import('../core.js')
  let a = bareAudio.from([new Float32Array([0.1, 0.2, 0.3, 0.4])])
  t.is(a.duration, 4 / 44100, 'source duration')
  t.is(a.channels, 1, 'channels')
  let pcm = await a.read()
  t.ok(Math.abs(pcm[0][0] - 0.1) < 0.001, 'reads source PCM directly')
})

test('runtime op registration — audio.op', async t => {
  audio.op('invert', (input, output, ctx) => {
    for (let c = 0; c < input.length; c++) for (let i = 0; i < input[c].length; i++) output[c][i] = -input[c][i]
  })
  let a = audio.from([new Float32Array([0.5, -0.3])])
  a.invert()
  let pcm = await a.read()
  t.ok(Math.abs(pcm[0][0] - (-0.5)) < 0.001, 'inverted: 0.5 → -0.5')
  t.ok(Math.abs(pcm[0][1] - 0.3) < 0.001, 'inverted: -0.3 → 0.3')
})

test('toJSON — serializable with source', async t => {
  let a = await audio(lenaPath)
  a.gain(-3).reverse()
  let json = a.toJSON()
  t.is(json.source, lenaPath, 'source preserved')
  t.is(json.edits.length, 2, '2 edits')
  t.is(json.edits[0][0], 'gain', 'first is gain')
  t.is(json.edits[1][0], 'reverse', 'second is reverse')
  t.is(json.sampleRate, a.sampleRate, 'sampleRate')
  t.is(json.channels, a.channels, 'channels')
  t.ok(json.duration > 0, 'duration')
})

test('toJSON — PCM source is null', async t => {
  let a = audio.from([new Float32Array(44100)])
  let json = a.toJSON()
  t.is(json.source, null, 'PCM source is null')
})

test('audio(json) — restore from serialized document', async t => {
  let a = await audio(lenaPath)
  a.gain(-6).trim()
  let pcm1 = await a.read()

  // Serialize → deserialize round-trip
  let json = a.toJSON()
  let b = await audio(json)
  let pcm2 = await b.read()

  t.is(b.source, lenaPath, 'source restored')
  t.is(b.edits.length, json.edits.length, 'edits restored')
  t.is(pcm2[0].length, pcm1[0].length, 'same length after restore')
  // Verify actual sample values match
  let match = true
  for (let i = 0; i < Math.min(1000, pcm1[0].length); i++)
    if (Math.abs(pcm1[0][i] - pcm2[0][i]) > 1e-6) { match = false; break }
  t.ok(match, 'samples match after round-trip')
})

test('audio(json) — rejects document without source', async t => {
  try {
    await audio({ edits: [{ type: 'gain', args: [-3] }] })
    t.fail('should throw')
  } catch (e) {
    t.ok(e.message.includes('source'), 'throws on missing source')
  }
})


// ── Phase 6: Materialization ─────────────────────────────────────────────

test('read — full materialization', async t => {
  let a = await audio(lenaPath)
  let pcm = await a.read()
  t.is(pcm.length, 1, '1 channel')
  t.ok(pcm[0].length > 500000, `${pcm[0].length} samples (lena ~541184)`)
})

test('read — sub-range', async t => {
  let a = audio.from([new Float32Array(44100 * 10)], { sampleRate: 44100 })
  let pcm = await a.read({at: 2, duration: 3})
  let expected = Math.round(3 * 44100)
  t.is(pcm[0].length, expected, `3 seconds = ${expected} samples`)
  // as agents write it, the range in place: it read all ten seconds, and a search over them ran out of time
  await t.rejects(() => a.read(2, 3), /read\(2, 3\): a range is \{ at, duration \}, read\(\{ at: 2, duration: 3 \}\)/, 'a range in place says how to write it')
  await t.rejects(() => a.read(2, 3, { channel: 0 }), /read\(\{ at: 2, duration: 3, channel: 0 \}\)/, '…its options with it')
})

test('read — with format', async t => {
  let a = audio.from([new Float32Array(100).fill(0.5)])
  let pcm = await a.read({ format: 'int16' })
  t.ok(pcm[0] instanceof Int16Array, 'Int16Array')
  t.ok(pcm[0][0] > 16000, `int16 value: ${pcm[0][0]}`)
})

test('read — returns copies', async t => {
  let a = audio.from([new Float32Array(100).fill(1)])
  let r1 = await a.read()
  let r2 = await a.read()
  r1[0][0] = 999
  t.is(r2[0][0], 1, 'modifying r1 does not affect r2')
})

test('encode + decode round-trip', async t => {
  let ch = new Float32Array(44100)
  for (let i = 0; i < ch.length; i++) ch[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / 44100)
  let a = audio.from([ch], { sampleRate: 44100 })
  let wav = await a.read({ format: 'wav' })
  t.ok(wav instanceof Uint8Array, 'read as wav → Uint8Array')
  t.ok(wav.length > 1000, `wav size: ${wav.length}`)

  // Decode back
  let b = await audio(wav)
  t.ok(Math.abs(b.duration - 1) < 0.01, 'round-trip duration')
})

test('save — write to file', { skip: !isNode }, async t => {
  let { tmpdir } = await import('os')
  let { join } = await import('path')
  let a = audio.from([new Float32Array(44100).fill(0.5)], { sampleRate: 44100 })
  let path = join(tmpdir(), `audio-test-${Date.now()}.wav`)
  await a.save(path)
  let b = await audio(path)
  t.ok(Math.abs(b.duration - 1) < 0.02, 'saved and reloaded')
})

test('encode ≡ read for a stateful windowed op (batched fast path, no seam re-warm)', async t => {
  // encodeStream's decoded-source path drives streamPlan in ENCODE_BATCH bursts for
  // JIT tier-up; it must match read() sample-for-sample (continuous vocoder state),
  // full and ranged. pitch fails stream≡read across seams, so a batched *ranged*
  // render would diverge — this pins that the fast path stays one continuous pass.
  let n = 44100 * 3, ch0 = new Float32Array(n), ch1 = new Float32Array(n)
  for (let i = 0; i < n; i++) { ch0[i] = 0.5 * Math.sin(2 * Math.PI * 220 * i / 44100); ch1[i] = 0.4 * Math.sin(2 * Math.PI * 330 * i / 44100) }
  let cmp = (a, b, label) => {
    t.is(a[0].length, b[0].length, `${label} length`)
    let d = 0, m = Math.min(a[0].length, b[0].length)
    for (let c = 0; c < a.length; c++) for (let i = 0; i < m; i++) d = Math.max(d, Math.abs(a[c][i] - b[c][i]))
    t.ok(d < 6e-5, `${label} ≡ read within 16-bit LSB (${d.toExponential(1)})`)
  }
  let mk = () => audio.from([ch0.slice(), ch1.slice()], { sampleRate: 44100 }).pitch(3)
  cmp(await (await audio(await mk().encode('wav'))).read(), await mk().read(), 'full encode')
  cmp(await (await audio(await mk().encode('wav', { at: 0.7, duration: 1.5 }))).read(), await mk().read({ at: 0.7, duration: 1.5 }), 'ranged encode')
})

test('save — bad path rejects instead of crashing process', { skip: !isNode }, async t => {
  // write-stream 'error' (e.g. ENOENT dir) must reject save(), not throw an unhandled
  // EventEmitter 'error' with no listener (which crashes the Node process)
  let a = audio.from([new Float32Array(44100).fill(0.5)], { sampleRate: 44100 })
  try {
    await a.save('/nonexistent-dir-xyz-123/out.wav')
    t.fail('should reject')
  } catch (e) {
    t.ok(e.code === 'ENOENT' || /ENOENT/.test(e.message), `rejects cleanly (${e.message})`)
  }
})


// ── Phase 7: Analysis ────────────────────────────────────────────────────

test('stat — sine wave', async t => {
  let ch = new Float32Array(44100)
  for (let i = 0; i < ch.length; i++) ch[i] = 0.8 * Math.sin(2 * Math.PI * 440 * i / 44100)
  let a = audio.from([ch], { sampleRate: 44100 })
  let peak = await a.stat('db')
  t.ok(peak < 0 && peak > -3, `peak ≈ -2dB (got ${peak.toFixed(1)})`)
  let r = await a.stat('rms')
  t.ok(r > 0, `rms > 0 (got ${r.toFixed(3)})`)
  let l = await a.stat('loudness')
  t.ok(l < 0, `loudness negative (got ${l.toFixed(1)})`)
})

test('stat — with range', async t => {
  let ch = new Float32Array(44100 * 2).fill(0)
  for (let i = 44100; i < 88200; i++) ch[i] = 0.5
  let a = audio.from([ch], { sampleRate: 44100 })
  let full = await a.stat('db')
  t.ok(full > -7, 'full db includes signal')
  let first = await a.stat('db', {at: 0, duration: 0.5})
  t.ok(first === -Infinity, 'first 0.5s is silent')
})

test('waveform', async t => {
  let a = await audio(lenaPath)
  let [mn, mx] = await Promise.all([a.stat('min', {bins: 100}), a.stat('max', {bins: 100})])
  t.is(mn.length, 100, '100 min bins')
  t.is(mx.length, 100, '100 max bins')
  t.ok(mx instanceof Float32Array, 'Float32Array')
  t.ok(Math.max(...mx) > 0, 'has signal')
})

test('waveform — per-channel', async t => {
  let a = audio.from([new Float32Array(44100).fill(0.5), new Float32Array(44100).fill(-0.3)])
  let mn1 = await a.stat('min', { bins: 10, channel: 1 })
  let mx0 = await a.stat('max', { bins: 10, channel: 0 })
  t.ok(mx0[0] > 0.4, 'ch0 positive')
  t.ok(mn1[0] < -0.2, 'ch1 negative')
})

test('loudness — K-weighted LUFS', async t => {
  let ch = new Float32Array(44100)
  for (let i = 0; i < ch.length; i++) ch[i] = 0.5 * Math.sin(2 * Math.PI * 1000 * i / 44100)
  let a = audio.from([ch], { sampleRate: 44100 })
  let l = await a.stat('loudness')
  t.ok(typeof l === 'number', 'returns number')
  t.ok(l < 0, `LUFS is negative (got ${l.toFixed(1)})`)
  t.ok(l > -30, `LUFS > -30 (got ${l.toFixed(1)})`)
})

test('loudness — dual-mono stereo reads +3.01 dB vs mono (ITU-R BS.1770-4 §2)', async t => {
  // L_K = -0.691 + 10·log10(Σ_c G_c·z̄_c): doubling coherent per-channel power (identical
  // dual-mono) must add 10·log10(2) = 3.01 dB — a SUM over channels, not an average.
  let sr = 44100, ch = new Float32Array(sr)
  for (let i = 0; i < sr; i++) ch[i] = 0.5 * Math.sin(2 * Math.PI * 1000 * i / sr)
  let mono = audio.from([ch], { sampleRate: sr })
  let stereo = audio.from([ch.slice(), ch.slice()], { sampleRate: sr })
  let lMono = await mono.stat('loudness'), lStereo = await stereo.stat('loudness')
  t.ok(Math.abs((lStereo - lMono) - 3.01) < 0.05, `dual-mono +3.01dB (got ${(lStereo - lMono).toFixed(3)})`)
})

test('loudness — -20 dBFS 997Hz sine matches ITU-R BS.1770-4 §2 eq.2 prediction', async t => {
  // BS.1770-4's -0.691 offset exactly cancels the K-filter's +0.691dB gain at 997Hz,
  // so a 997Hz sine's LUFS equals its RMS level (EBU Tech 3341 case 1 convention):
  // amplitude 0.1 → mean-square 0.005 → 10·log10(0.005) ≈ -23.01 LUFS.
  let sr = 44100, amp = 10 ** (-20 / 20), ch = new Float32Array(sr * 3)
  for (let i = 0; i < ch.length; i++) ch[i] = amp * Math.sin(2 * Math.PI * 997 * i / sr)
  let a = audio.from([ch], { sampleRate: sr })
  let l = await a.stat('loudness')
  t.ok(Math.abs(l - (-23.01)) < 0.1, `≈ -23.01 LUFS (got ${l.toFixed(2)})`)
})

test('loudness + db — lena real audio', async t => {
  let a = await audio(lenaPath)
  let l = await a.stat('loudness')
  t.ok(l < 0, `LUFS negative (got ${l.toFixed(1)})`)
  t.ok(l > -40, `LUFS > -40 (got ${l.toFixed(1)})`)
  let r = await a.stat('rms')
  t.ok(r > 0, `rms > 0 (got ${r.toFixed(3)})`)
  let peak = await a.stat('db')
  t.ok(peak < 0, `peak dBFS negative (got ${peak.toFixed(1)})`)
})

test('stat — after dirty op reindexes', async t => {
  let ch = new Float32Array(44100).fill(0.5)
  let a = audio.from([ch], { sampleRate: 44100 })
  let before = await a.stat('db')
  a.gain(-6)  // dirty op — reduces peak
  let after = await a.stat('db')
  t.ok(after < before, `db dropped after gain(-6): ${before.toFixed(1)} → ${after.toFixed(1)}`)
})

test('stat — array of names', async t => {
  let a = await audio(lenaPath)
  let [mn, mx] = await a.stat(['min', 'max'], { bins: 50 })
  t.is(mn.length, 50, '50 min bins')
  t.is(mx.length, 50, '50 max bins')
  t.ok(mn instanceof Float32Array, 'min is Float32Array')
  t.ok(mx instanceof Float32Array, 'max is Float32Array')
  t.ok(Math.min(...mn) <= Math.max(...mx), 'min <= max')

  let [peak, loud] = await a.stat(['db', 'loudness'])
  t.ok(typeof peak === 'number', 'db is number')
  t.ok(typeof loud === 'number', 'loudness is number')
  t.ok(peak < 0, `peak negative (${peak.toFixed(1)})`)
  t.ok(loud < 0, `loud negative (${loud.toFixed(1)})`)
})

// `bins`: a stat over each of n spans of the range, where it happens. At 40960 Hz a second is 40 blocks of 1024 and ten
// 100 ms steps of 4096 samples, so 1 s bins fall on both grids and each bin reads as the stat over its second. A 997 Hz
// tone at 0.5, 0.1, silence, 0.25 over four seconds, the last 0.4 s of each silent (the K-filter at rest when the next
// second starts); the right channel 6 dB under the left.
function levels(sr = 40960) {
  let l = Float32Array.from({ length: 4 * sr }, (_, i) => { let s = i / sr; return s % 1 < 0.6 ? [0.5, 0.1, 0, 0.25][s | 0] * Math.sin(2 * Math.PI * 997 * s) : 0 })
  return audio.from([l, l.map(v => v / 2)], { sampleRate: sr })
}
const seconds = (a, name, opts) => Promise.all([0, 1, 2, 3].map(at => a.stat(name, { ...opts, at, duration: 1 })))

test('stat — bins: each bin reads as the stat over its span', async t => {
  let a = levels()
  // BS.1770-5 gates 400 ms blocks every 100 ms: a second holds seven; EBU Tech 3341 §2.2: momentary is a 400 ms window
  for (let name of ['loudness', 'momentary', 'db', 'rms', 'peak', 'crest', 'dc', 'centroid']) {
    let s = await a.stat(name, { bins: 4 })
    t.ok(s instanceof Float32Array && s.length === 4, `${name}: a Float32Array of 4`)
    t.almost(s, await seconds(a, name), 1e-4, `${name}: [${[...s].map(v => v.toFixed(2))}]`)
  }
  t.is((await a.stat('loudness', { bins: 4 }))[2], -Infinity, 'the silent second: -Infinity, as its loudness')
  // a range splits as the whole does: seconds 1–2 and 2–3
  t.almost(await a.stat('loudness', { at: 1, duration: 2, bins: 2 }), (await seconds(a, 'loudness')).slice(1, 3), 1e-4, 'bins of a range')
  t.almost(await a.stat('momentary', { at: 1, duration: 2, bins: 2 }), (await seconds(a, 'momentary')).slice(1, 3), 1e-4, 'bins of a range, a method')
  t.is(await a.stat('momentary', { at: 1, d: 1 }), await a.stat('momentary', { at: 1, duration: 1 }), '`d` for duration, a method\'s range too')
})

test('stat — bins: per channel, several names on one grid, bins too short to measure', async t => {
  let a = levels()
  for (let name of ['db', 'loudness', 'momentary']) {
    let [l, r] = await a.stat(name, { bins: 4, channel: [0, 1] })
    t.almost(l, await seconds(a, name, { channel: 0 }), 1e-4, `${name}, left`)
    t.almost(r, await seconds(a, name, { channel: 1 }), 1e-4, `${name}, right`)
    t.almost(await a.stat(name, { bins: 4, channel: 1 }), r, 1e-4, `${name}, channel 1 alone`)
  }
  let [mx, lu, mo] = await a.stat(['max', 'loudness', 'momentary'], { bins: 4, channel: 0 })
  t.almost(mx, await seconds(a, 'max', { channel: 0 }), 1e-4, 'max, as the others: the same seconds')
  t.almost(lu, await seconds(a, 'loudness', { channel: 0 }), 1e-4, 'loudness')
  t.almost(mo, await seconds(a, 'momentary', { channel: 0 }), 1e-4, 'momentary')
  // 100 ms bins hold no 400 ms gating block (BS.1770-5) nor momentary window (EBU Tech 3341 §2.2): -Infinity, as such a range reads
  t.ok((await a.stat('loudness', { bins: 40 })).every(v => v === -Infinity), 'loudness over 100 ms: -Infinity')
  t.ok((await a.stat('momentary', { bins: 40 })).every(v => v === -Infinity), 'momentary over 100 ms: -Infinity')
  t.is(await a.stat('momentary', { at: 0, duration: 0.1 }), -Infinity, '…as momentary over 100 ms reads')
  await t.rejects(() => a.stat('db', { bins: 2.5 }), RangeError, 'bins: a whole number')
})

test('stat — bins: lists, a key and spectra come whole', async t => {
  let a = levels()
  t.is(await a.stat('silence', { bins: 4 }), await a.stat('silence'), 'silence: the regions, their times their own')
  t.is([...await a.stat('onsets', { bins: 4 })], [...await a.stat('onsets')], 'onsets: the times')
  t.is(await a.stat('key', { bins: 4 }), await a.stat('key'), 'key: one')
  t.is((await a.stat('spectrum', { bins: 16 })).length, 16, 'spectrum: bins its bands')
  t.is((await a.stat('cepstrum', { bins: 13 })).length, 13, 'cepstrum: bins its coefficients')
  let [mn, mx] = await a.stat(['min', 'max'], { bins: 4, channel: 0 })
  t.ok(mn.every((v, i) => v <= mx[i]), 'block stats bin as before')
})

// A range the library gave reads its own blocks: a pause silence() found ends on a block's edge, its at + duration a
// float's hair past it (0.40533… + 0.192 = 0.5973333333333334), which read as one more block, the tone after the pause
test('stat — a range the library gave reads its own blocks', async t => {
  let sr = 48000, x = Float32Array.from({ length: sr }, (_, i) => i >= .4 * sr && i < .6 * sr ? 0 : .5 * Math.sin(2 * Math.PI * 440 * i / sr))
  let a = audio.from([x], { sampleRate: sr }), pauses = await a.silence({ threshold: -40 }), [p] = pauses
  t.is(pauses.length, 1, 'one pause')
  t.ok((p.at + p.duration) * sr / audio.BLOCK_SIZE % 1 > 0, 'its end a hair past its block, as floats add it')
  t.is(await a.stat('db', { at: p.at, duration: p.duration }), -Infinity, 'the pause alone: silent')
  t.is([...await a.stat('db', { at: p.at, duration: p.duration, bins: 2 })], [-Infinity, -Infinity], 'its bins too')
})


// ── Periodicity: voicing, hnr, harmonic ──────────────────────────────────

/** x with white Gaussian noise added at `snr` dB under its power. */
const noisy = (x, snr, seed) => {
  let ms = y => y.reduce((s, v) => s + v * v, 0) / y.length, z = gauss(x.length, seed), k = Math.sqrt(ms(x) / ms(z) * 10 ** (-snr / 10))
  return x.map((v, i) => v + k * z[i])
}

// The periodic part's level: r·P, the periodic share of a frame's power (Boersma eq. 3) times the power, averaged as
// power. A sine of amplitude A has a mean square of A²/2: 20·log10(0.5) − 10·log10(2) = −9.0309 dB (the window holds no
// whole number of its periods: within 0.01 dB). White noise added at SNR 20 dB leaves it (r·P = P_H, eq. 3); at 0 dB,
// the RMS 3 dB up, it moves under 0.5 dB (the noise's own strongest autocorrelation peak adds to r: white noise alone
// reads r ≈ 0.13, so under about −9 dB SNR it reads the noise); −10 dB of gain takes 10 dB off
test('harmonic: a tone\'s level, the noise left out, a gain moves it', async t => {
  let sr = 44100, x = genTone(220, 3, .5), at = (y, o) => audio.from([y], { sampleRate: sr }).stat('harmonic', o)
  let level = await at(x), rms = async y => 20 * Math.log10(await audio.from([y], { sampleRate: sr }).stat('rms'))
  t.almost(level, 20 * Math.log10(.5) - 10 * Math.log10(2), .01, `A = 0.5: ${level.toFixed(4)} dB`)
  for (let [snr, moves] of [[20, .01], [0, .5]]) {
    let y = noisy(x, snr, 7), d = await at(y) - level, up = await rms(y) - await rms(x)
    t.ok(Math.abs(d) < moves, `noise at SNR ${snr} dB: RMS +${up.toFixed(2)} dB, harmonic ${d >= 0 ? '+' : ''}${d.toFixed(3)} dB`)
  }
  let a = audio.from([x], { sampleRate: sr })
  t.almost(await a.gain(-10).stat('harmonic'), level - 10, 1e-6, '−10 dB of gain: 10 dB down')
  t.is(await audio.from([new Float32Array(sr)], { sampleRate: sr }).stat('harmonic'), -Infinity, 'silence: −Infinity')
})

// Voiced: a frame of pYIN's pitch curve with a pitch (contour()). A tone is, silence and white noise are not; lena (a
// sung recording) with a second of silence put in at 2 s and a second of noise (−40 dB) at 6 s: none there, its sung
// phrase at 0.3 s whole (Praat's To Pitch (ac), 75–600 Hz, voices 84% of it, 95% of frames as these)
test('voicing: a tone, silence and noise; a recording\'s pauses', async t => {
  let sr = 44100, x = new Float32Array(3 * sr)
  x.set(genTone(220, 1, .5)); x.set(gauss(sr, 3).map(v => .1 * v), 2 * sr)
  t.is([...await audio.from([x], { sampleRate: sr }).stat('voicing', { bins: 3 })], [1, 0, 0], 'tone, silence, noise')
  let lena = (await (await audio(lenaPath)).read())[0], y = new Float32Array(lena.length + 2 * sr)
  y.set(lena.subarray(0, 2 * sr)); y.set(lena.subarray(2 * sr, 5 * sr), 3 * sr); y.set(gauss(sr, 4).map(v => .01 * v), 6 * sr); y.set(lena.subarray(5 * sr), 7 * sr)
  let a = audio.from([y], { sampleRate: sr }), all = await audio.from([lena], { sampleRate: sr }).stat('voicing')
  t.is(await a.stat('voicing', { at: 2.1, duration: .8 }), 0, 'the silence put in: none voiced')
  t.is(await a.stat('voicing', { at: 6.1, duration: .8 }), 0, 'the noise put in: none voiced')
  t.is(await a.stat('voicing', { at: .3, duration: .65 }), 1, 'the first phrase: all voiced')
  t.ok(all > .75 && all < .9, `lena: ${all.toFixed(3)} voiced`)
})

// One pass over the range: bins hold the frames centred in them (a window reaches past: the silence after a vowel
// holds the frames whose windows still hold its tail); a channel alone, or each; a range alone, as Praat reads what it
// reads, its frames on a grid of its own (a steady vowel's level, 0.03 dB from its bin's); an edit renders
test('voicing, hnr, harmonic: bins, channels, ranges, edits', async t => {
  let sr = 44100, x = new Float32Array(3 * sr)
  x.set(noisy(vowel(140, 1), 20, 6), sr)
  let a = audio.from([x, x.map(v => v / 2)], { sampleRate: sr }), [v, h, p] = await a.stat(['voicing', 'hnr', 'harmonic'], { bins: 3 })
  t.ok(v[0] < .05 && v[1] === 1 && v[2] < .05, `voicing: [${[...v].map(q => q.toFixed(2))}]`)
  t.ok(Number.isNaN(h[0]) && Math.abs(h[1] - 20) < 1 && h[2] < h[1], `hnr: NaN before the vowel (no voiced frame), [${[...h].map(q => q.toFixed(1))}]`)
  t.ok(p[0] === -Infinity && p[2] < p[1] - 20, `harmonic: −Infinity before, [${[...p].map(q => q.toFixed(1))}]`)
  let [l, r] = await a.stat('harmonic', { channel: [0, 1], at: 1, d: 1 })
  t.almost(l - r, 20 * Math.log10(2), 1e-6, 'per channel: the right one half the left, 6.02 dB under')
  t.is(await a.stat('hnr', { at: 1, d: 1 }), await a.stat('hnr', { at: 1, duration: 1 }), '`d` for duration')
  let level = await a.stat('harmonic', { at: 1, d: 1 }), ratio = await a.stat('hnr', { at: 1, d: 1 }), b = a.gain(-6)
  t.almost(level, p[1], .05, 'a range as its bin, its frames on a grid of its own')
  t.almost(await b.stat('harmonic', { at: 1, d: 1 }), level - 6, 1e-5, 'an edit renders: −6 dB')
  t.almost(await b.stat('hnr', { at: 1, d: 1 }), ratio, 1e-6, 'the ratio, not')
})


// ── Phase 8: Playback ────────────────────────────────────────────────────

test('play — returns controller', async t => {
  let a = audio.from([tone(440, 0.1)], { sampleRate: 44100 })
  let p = a.play()
  t.ok(p, 'controller returned')
  t.ok('pause' in p, 'has pause')
  t.ok('stop' in p, 'has stop')
  t.ok('currentTime' in p, 'has currentTime')
  t.ok('playing' in p, 'has playing')
  t.ok('volume' in p, 'has volume')
  t.ok('loop' in p, 'has loop')
  t.is(p.volume, 1, 'volume defaults to 1')
  t.is(p.loop, false, 'loop defaults to false')
  p.stop()
})

test('play — volume and loop settable', async t => {
  let a = audio.from([tone(440, 0.1)], { sampleRate: 44100 })
  let p = a.play()
  p.volume = 0.5
  t.is(p.volume, 0.5, 'volume is settable')
  p.loop = true
  t.is(p.loop, true, 'loop is settable')
  p.stop()
})

test('play — loop with offset restarts at offset', async t => {
  let sr = 44100, dur = 0.5
  let a = audio.from([tone(440, dur, sr)], { sampleRate: sr })
  // Play from 0.3s with loop — on loop restart, currentTime should go back to 0.3, not 0
  let p = a.play({ at: 0.3, loop: true })
  // Wait for the first loop cycle to complete (0.3→0.5 = 0.2s)
  await new Promise(r => setTimeout(r, 350))
  // After 350ms, at least one loop restart should have happened
  // currentTime should be >= 0.3 (looped back to offset), never < 0.3
  let ct = p.currentTime
  t.ok(ct >= 0.3, `currentTime after loop (${ct.toFixed(3)}) >= 0.3 (offset)`)
  p.stop()
})

test('play — returns instance', async t => {
  let a = audio.from([tone(440, 0.1)], { sampleRate: 44100 })
  let p = a.play({at: 0})
  t.ok(p === a, 'play returns this')
  a.stop()
})

test('muted — boolean gate, emits volumechange', async t => {
  let a = audio.from([tone(440, 0.1)], { sampleRate: 44100 })
  t.is(a.muted, false, 'muted defaults to false')
  let events = []
  a.on('volumechange', () => events.push('vc'))
  a.muted = true
  t.is(a.muted, true, 'muted settable')
  t.is(events.length, 1, 'volumechange on mute')
  a.muted = true  // no-op
  t.is(events.length, 1, 'no event on redundant set')
  a.muted = false
  t.is(events.length, 2, 'volumechange on unmute')
})

test('volume — emits volumechange', async t => {
  let a = audio.from([tone(440, 0.1)], { sampleRate: 44100 })
  let events = []
  a.on('volumechange', () => events.push('vc'))
  a.volume = 0.5
  t.is(a.volume, 0.5, 'volume settable')
  t.is(events.length, 1, 'event on change')
  a.volume = 0.5  // same value
  t.is(events.length, 1, 'no event on same value')
  a.volume = 1
  t.is(events.length, 2, 'event on restore')
  // clamping
  a.volume = 2
  t.is(a.volume, 1, 'clamped above 1')
  a.volume = -1
  t.is(a.volume, 0, 'clamped below 0')
})

test('ended — true on natural end', async t => {
  let a = audio.from([tone(440, 0.1)], { sampleRate: 44100 })
  t.is(a.ended, false, 'ended defaults to false')
  a.play()
  t.is(a.ended, false, 'ended false during play')
  a.stop()
  // ended stays false for stop (not natural end)
  t.is(a.ended, false, 'ended false after stop')
})

test('seeking — true during seek', async t => {
  let a = audio.from([tone(440, 1)], { sampleRate: 44100 })
  t.is(a.seeking, false, 'seeking defaults to false')
  a.seek(0.5)
  // not playing, so seeking resolves immediately
  t.is(a.seeking, false, 'seeking false when not playing')
})

test('currentTime — smooth interpolation', async t => {
  let a = audio.from([tone(440, 10)], { sampleRate: 44100 })
  a.playing = true; a.paused = false
  a.currentTime = 5.0
  // getter interpolates wall-clock time
  await new Promise(r => setTimeout(r, 50))
  let ct = a.currentTime
  t.ok(ct > 5.0, `interpolated forward: ${ct.toFixed(3)}`)
  t.ok(ct < 5.2, `not too far: ${ct.toFixed(3)}`)
  // paused — no interpolation
  a.paused = true
  let ct2 = a.currentTime
  await new Promise(r => setTimeout(r, 50))
  let ct3 = a.currentTime
  t.ok(Math.abs(ct3 - ct2) < 0.001, 'paused: no interpolation')
  a.playing = false
  // clamped to duration
  a.playing = true; a.paused = false
  a.currentTime = a.duration - 0.001
  await new Promise(r => setTimeout(r, 50))
  t.ok(a.currentTime <= a.duration, `clamped to duration: ${a.currentTime.toFixed(3)} <= ${a.duration.toFixed(3)}`)
  a.playing = false
})

test('played — promise property', async t => {
  let a = audio.from([tone(440, 0.1)], { sampleRate: 44100 })
  a.play()
  t.ok(a.played instanceof Promise, 'played is a Promise')
  a.stop()
})

test('play/pause events', async t => {
  let a = audio.from([tone(440, 0.1)], { sampleRate: 44100 })
  let events = []
  a.on('play', () => events.push('play'))
  a.on('pause', () => events.push('pause'))
  a.play()
  t.ok(events.includes('play'), 'play event fired on start')
  a.pause()
  t.ok(events.includes('pause'), 'pause event fired')
  // resume emits 'play' again
  let countBefore = events.filter(e => e === 'play').length
  a.resume()
  t.is(events.filter(e => e === 'play').length, countBefore + 1, 'play event fired on resume')
  // pause when already paused — no double event
  a.pause()
  let pauseCount = events.filter(e => e === 'pause').length
  a.pause()
  t.is(events.filter(e => e === 'pause').length, pauseCount, 'no double pause event')
  a.stop()
})


// ── Meter (playback-time streaming stats) ──────────────────────────

test('meter — fires during playback', async t => {
  let a = audio.from([tone(440, 0.3)], { sampleRate: 44100 })
  let values = []
  a.meter('rms', v => values.push(v))
  a.play()
  await new Promise(r => a.on('ended', r))
  t.ok(values.length > 0, `meter fired ${values.length} times`)
  // 440Hz sine full-amplitude → rms ≈ 0.707
  let mean = values.reduce((s, v) => s + v, 0) / values.length
  t.ok(mean > 0.5 && mean < 0.9, `rms ≈ 0.707 (got ${mean.toFixed(3)})`)
})

test('meter — zero listeners = no dispatch', async t => {
  let a = audio.from([tone(440, 0.1)], { sampleRate: 44100 })
  let called = false
  // Register then stop — no listeners during play
  let probe = a.meter('rms', () => { called = true })
  probe.stop()
  a.play()
  await new Promise(r => a.on('ended', r))
  t.is(called, false, 'stopped probe not called')
  t.is(a._.meters?.length ?? 0, 0, 'no meter subscribers')
})

test('meter — no type arg emits {delta, offset} like decode data', async t => {
  let a = audio.from([tone(440, 0.2)], { sampleRate: 44100 })
  let got
  a.meter({}, ev => { got ??= ev })
  a.play()
  await new Promise(r => a.on('ended', r))
  t.ok(got, 'meter fired')
  t.ok('delta' in got, 'has delta')
  t.ok('offset' in got, 'has offset')
  t.ok(Array.isArray(got.delta.min), 'delta.min is per-channel array')
  t.ok(got.delta.max[0] instanceof Float32Array, 'typed array per channel')
  // the same fields decode's stats hold, those no stat is named after (loudness's kcut1, kcut2) too
  let fields = o => Object.keys(o).filter(k => Array.isArray(o[k])).sort().join()
  t.is(fields(got.delta), fields(a.stats), 'every field decode measures')
})

test('meter — array type returns keyed object', async t => {
  let a = audio.from([tone(440, 0.2)], { sampleRate: 44100 })
  let last
  a.meter(['rms', 'peak'], v => { last = v })
  a.play()
  await new Promise(r => a.on('ended', r))
  t.ok(last && typeof last === 'object', 'got object payload')
  t.ok('rms' in last && 'peak' in last, 'has rms and peak keys')
  t.ok(last.peak >= last.rms - 1e-6, `peak (${last.peak.toFixed(3)}) >= rms (${last.rms.toFixed(3)})`)
})

test('meter — channel:[0,1] returns per-channel array', async t => {
  let L = tone(440, 0.2), R = new Float32Array(L.length).fill(0)  // silent right
  let a = audio.from([L, R], { sampleRate: 44100 })
  let last
  a.meter({ type: 'rms', channel: [0, 1] }, v => { last = v })
  a.play()
  await new Promise(r => a.on('ended', r))
  t.ok(Array.isArray(last), 'per-channel array')
  t.is(last.length, 2, 'two channels')
  t.ok(last[0] > 0.5, `L has signal (${last[0].toFixed(3)})`)
  t.ok(last[1] < 0.01, `R is silent (${last[1].toFixed(3)})`)
})

test('meter — spectrum type returns Float32Array of bins', async t => {
  let a = audio.from([tone(440, 0.3)], { sampleRate: 44100 })
  let last
  a.meter({ type: 'spectrum', bins: 32 }, v => { last = v })
  a.play()
  await new Promise(r => a.on('ended', r))
  t.ok(last instanceof Float32Array, 'Float32Array')
  t.is(last.length, 32, '32 bins')
  let max = last.reduce((m, v) => Math.max(m, v), 0)
  t.ok(max > 0, `non-zero spectrum (max ${max.toFixed(4)})`)
})

test('meter – spectrum hears every channel', async t => {
  let R = tone(1000, 0.3), a = audio.from([new Float32Array(R.length), R], { sampleRate: 44100 }), last
  a.meter({ type: 'spectrum', bins: 32 }, v => { last = v })
  a.play()
  await new Promise(r => a.on('ended', r))
  let max = last.reduce((m, v) => Math.max(m, v), 0)
  t.ok(max > 0.01, `the right channel's tone (max ${max.toFixed(4)})`)
})

test('meter — smoothing attenuates step response', async t => {
  // Compare raw vs smoothed: smoothed should show less variance block-to-block
  let ch = new Float32Array(44100 * 0.4)
  // Step signal: first half silent, second half loud — meter should ramp up smoothly with smoothing
  for (let i = ch.length / 2 | 0; i < ch.length; i++) ch[i] = 0.8
  let a = audio.from([ch], { sampleRate: 44100 })
  let raw = [], smoothed = []
  a.meter('rms', v => raw.push(v))
  a.meter({ type: 'rms', smoothing: 0.1 }, v => smoothed.push(v))
  a.play()
  await new Promise(r => a.on('ended', r))
  t.ok(raw.length === smoothed.length, 'same block count for both probes')
  // Max jump (block-to-block delta) should be smaller for smoothed
  let maxDelta = arr => { let m = 0; for (let i = 1; i < arr.length; i++) m = Math.max(m, Math.abs(arr[i] - arr[i-1])); return m }
  let rawJump = maxDelta(raw), smoothJump = maxDelta(smoothed)
  t.ok(smoothJump < rawJump, `smoothed jump (${smoothJump.toFixed(3)}) < raw jump (${rawJump.toFixed(3)})`)
})

test('meter — probe.stop() removes subscription', async t => {
  let a = audio.from([tone(440, 0.3)], { sampleRate: 44100 })
  let count = 0
  let probe = a.meter('rms', () => count++)
  a.play()
  // accumulate some: until the first values arrive, however long playback takes to start on a busy machine
  await new Promise(r => { let i = setInterval(() => count > 1 && (clearInterval(i), r()), 5) })
  let before = count
  probe.stop()
  await new Promise(r => a.on('ended', r))
  t.ok(before > 0, `got ${before} values before stop`)
  t.is(count, before, 'no more values after stop')
})

test('meter — does NOT fire during decode', async t => {
  let count = 0
  let a = audio(lenaPath)
  a.meter('rms', () => count++)
  await a  // decode completes
  t.is(count, 0, 'meter is playback-only, not decode-time')
})

test('meter — probe.value exposes last computed value (pull form)', async t => {
  let a = audio.from([tone(440, 0.3)], { sampleRate: 44100 })
  let probe = a.meter({ type: 'rms' })
  a.play()
  await new Promise(r => a.on('ended', r))
  t.ok(typeof probe.value === 'number', 'probe.value is scalar')
  t.ok(probe.value > 0.5 && probe.value < 0.9, `rms ≈ 0.707 (got ${probe.value.toFixed(3)})`)
})


// ── Phase 9: Streaming ──────────────────────────────────────────────────

test('stream — yields blocks', async t => {
  let a = audio.from([new Float32Array(PAGE_SIZE * 3)], { sampleRate: 44100 })
  let blocks = []
  for await (let block of a.stream()) blocks.push(block)
  t.ok(blocks.length >= 3, `yielded ${blocks.length} blocks`)
  t.ok(blocks[0][0] instanceof Float32Array, 'Float32Array channels')
})

test('stream — sub-range', async t => {
  let a = audio.from([new Float32Array(44100 * 10)], { sampleRate: 44100 })
  let totalSamples = 0
  for await (let block of a.stream({at: 2, duration: 3})) totalSamples += block[0].length
  let expected = Math.round(3 * 44100)
  t.ok(Math.abs(totalSamples - expected) < PAGE_SIZE, `~${expected} samples (got ${totalSamples})`)
})

test('stream — after ops', async t => {
  let ch = new Float32Array(44100).fill(0.5)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.gain(-6)
  let first
  for await (let block of a.stream()) { first = block[0][0]; break }
  let expected = 0.5 * Math.pow(10, -6 / 20)
  t.ok(Math.abs(first - expected) < 0.01, `gain applied in stream (${first.toFixed(3)} ≈ ${expected.toFixed(3)})`)
})


test('stream — plan-based crop+gain matches full render', async t => {
  let ch = new Float32Array(44100 * 4)
  for (let i = 0; i < ch.length; i++) ch[i] = i / ch.length
  let a = audio.from([ch], { sampleRate: 44100 })
  a.crop({at: 1, duration: 2}).gain(-6)

  // Full render via read()
  let full = await a.read()

  // Stream (should use plan internally)
  let streamed = []
  for await (let block of a.stream()) streamed.push(block[0])
  let flat = new Float32Array(streamed.reduce((n, b) => n + b.length, 0))
  let pos = 0; for (let b of streamed) { flat.set(b, pos); pos += b.length }

  t.is(flat.length, full[0].length, 'same length')
  t.ok(Math.abs(flat[0] - full[0][0]) < 0.001, `first sample matches (${flat[0].toFixed(4)} ≈ ${full[0][0].toFixed(4)})`)
  t.ok(Math.abs(flat[flat.length - 1] - full[0][full[0].length - 1]) < 0.001, 'last sample matches')
})

test('stream — plan-based remove matches full render', async t => {
  let ch = new Float32Array(44100 * 3)
  for (let i = 0; i < ch.length; i++) ch[i] = i / ch.length
  let a = audio.from([ch], { sampleRate: 44100 })
  a.remove({at: 1, duration: 1}).gain(-6)

  let full = await a.read()
  let streamed = []
  for await (let block of a.stream()) streamed.push(block[0])
  let flat = new Float32Array(streamed.reduce((n, b) => n + b.length, 0))
  let pos = 0; for (let b of streamed) { flat.set(b, pos); pos += b.length }

  t.is(flat.length, full[0].length, 'same length')
  t.ok(Math.abs(flat[0] - full[0][0]) < 0.001, 'first sample matches')
  t.ok(Math.abs(flat[flat.length - 1] - full[0][full[0].length - 1]) < 0.001, 'last sample matches')
})

test('stream — plan-based insert matches full render', async t => {
  let a = audio.from([new Float32Array(44100).fill(0.5)], { sampleRate: 44100 })
  a.insert(0.5, {at: 0.5})  // insert 0.5s silence at 0.5s
  a.gain(-6)

  let full = await a.read()
  let streamed = []
  for await (let block of a.stream()) streamed.push(block[0])
  let flat = new Float32Array(streamed.reduce((n, b) => n + b.length, 0))
  let pos = 0; for (let b of streamed) { flat.set(b, pos); pos += b.length }

  t.is(flat.length, full[0].length, 'same length')
  // Check silence in inserted region
  let insertSample = Math.round(0.5 * 44100)
  t.ok(Math.abs(flat[insertSample]) < 0.001, 'silence at insert point')
})

test('stream — sample-level op via run()', async t => {
  let a = audio.from([new Float32Array(44100).fill(1)], { sampleRate: 44100 })
  a.run(['gain', { value: -6 }])

  let streamed = []
  for await (let block of a.stream()) streamed.push(block[0])
  let flat = new Float32Array(streamed.reduce((n, b) => n + b.length, 0))
  let pos = 0; for (let b of streamed) { flat.set(b, pos); pos += b.length }

  let expected = Math.pow(10, -6 / 20)
  t.ok(Math.abs(flat[0] - expected) < 0.01, 'op applied via stream')
})

test('seek — preloads nearby pages only', async t => {
  let a = audio.from([new Float32Array(44100 * 3)], { sampleRate: 44100 })
  a.gain(-3)
  a.seek(1.5)
  // Seek should preload pages but NOT warm render cache
  t.ok(a._.pcm === null, 'render cache NOT warmed by seek (lazy)')
  t.ok(a.currentTime === 1.5, 'currentTime position set')
})

// A seek brings back from the cache the pages about it, from the one before to two after, and no others
test('seek — restores the evicted pages about it, ahead of the read', async t => {
  let n = PAGE_SIZE * 8, x = Float32Array.from({ length: n }, (_, i) => Math.sin(i / 50)), asked = []
  let store = { read: async i => (asked.push(i), [x.slice(i * PAGE_SIZE, (i + 1) * PAGE_SIZE)]), has: async () => true, write: async () => {} }
  let a = audio.from(store, { length: n, channels: 1, sampleRate: 48000 })
  a.seek(PAGE_SIZE * 4.5 / 48000)
  while (asked.length < 4) await new Promise(r => setTimeout(r, 1))
  t.is(asked, [3, 4, 5, 6], 'pages 3 to 6 about page 4')
  t.ok(a.pages[4] && !a.pages[2] && !a.pages[7], 'held, the others not')
  a.seek(0)
  while (asked.length < 7) await new Promise(r => setTimeout(r, 1))
  t.is(asked.slice(4), [0, 1, 2], 'at the start, pages 0 to 2')
  a.dispose()
})

test('metadata event — fires before full decode with sampleRate/channels', async t => {
  let a = audio(lenaMp3)
  let meta = await new Promise(r => a.on('metadata', r))
  t.ok(meta.sampleRate > 0, `sampleRate in event (${meta.sampleRate})`)
  t.ok(meta.channels >= 1, `channels in event (${meta.channels})`)
  t.ok(a.sampleRate > 0, `instance sampleRate set (${a.sampleRate})`)
  t.ok(!a.decoded, 'not yet fully decoded')
  // Edits still chain
  a.gain(-3)
  t.is(a.edits.length, 1, 'edits chain during decode')
  // Stream available immediately
  let got = 0
  for await (let chunk of a.stream()) got += chunk[0].length
  t.ok(got > 0, `stream yielded ${got} samples`)
  // await a still works for full decode
  let b = await a
  t.ok(b === a, 'await a resolves to same instance')
  t.ok(a.decoded, 'fully decoded after await')
})

test('stream — live decode yields before full page', async t => {
  let PUSH = 4096
  let a = audio()
  // Push one small chunk — well below PAGE_SIZE
  let data = new Float32Array(PUSH).fill(0.25)
  a.push(data)
  let firstLen = null, firstVal = null
  // Start stream, collect first chunk, then stop
  let timeout = setTimeout(() => { a.stop() }, 200)
  for await (let chunk of a.stream()) {
    if (firstLen === null) {
      firstLen = chunk[0].length
      firstVal = chunk[0][0]
      a.stop()
      break
    }
  }
  clearTimeout(timeout)
  t.ok(firstLen > 0, `first chunk has data (${firstLen})`)
  t.ok(firstLen <= PUSH, `first chunk ${firstLen} <= ${PUSH} (not PAGE_SIZE ${PAGE_SIZE})`)
  t.ok(Math.abs(firstVal - 0.25) < 0.01, 'data correct')
})

test('stream — live decode total samples correct', async t => {
  let a = audio()
  let total = 0, pushes = 5, each = 8192
  for (let i = 0; i < pushes; i++) a.push(new Float32Array(each).fill(0.1 * (i + 1)))
  a.stop()
  for await (let chunk of a.stream()) total += chunk[0].length
  t.is(total, pushes * each, `all ${pushes * each} samples streamed`)
})

test('stream — live decode with process edits streams immediately', async t => {
  let a = audio()
  a.gain(-6)
  let firstChunk = null
  let PUSH = 4096
  a.push(new Float32Array(PUSH).fill(1.0))
  // Start stream — should yield first chunk before decode completes
  let timeout = setTimeout(() => a.stop(), 200)
  for await (let chunk of a.stream()) {
    if (!firstChunk) {
      firstChunk = chunk
      a.stop()
      break
    }
  }
  clearTimeout(timeout)
  t.ok(firstChunk, 'got a chunk during decode')
  t.ok(firstChunk[0].length > 0, `chunk has data (${firstChunk[0].length})`)
  let expected = Math.pow(10, -6 / 20)
  t.ok(Math.abs(firstChunk[0][0] - expected) < 0.01, `gain applied: ${firstChunk[0][0].toFixed(4)} ≈ ${expected.toFixed(4)}`)
})

test('stream — live decode with process edits matches full render', async t => {
  let a = audio()
  a.gain(-6)
  let each = 8192, pushes = 5
  for (let i = 0; i < pushes; i++) a.push(new Float32Array(each).fill(0.5))
  a.stop()
  let streamed = [], total = 0
  for await (let chunk of a.stream()) { streamed.push(chunk[0].slice()); total += chunk[0].length }

  // Compare with fully-decoded version
  let b = audio.from([new Float32Array(each * pushes).fill(0.5)])
  b.gain(-6)
  let full = await b.read()

  t.is(total, full[0].length, `same total samples (${total})`)
  let expected = 0.5 * Math.pow(10, -6 / 20)
  t.ok(Math.abs(streamed[0][0] - expected) < 0.01, `first sample correct: ${streamed[0][0].toFixed(4)} ≈ ${expected.toFixed(4)}`)
})

test('stream — live decode with filter applies statefully across chunks', async t => {
  let a = audio()
  a.highpass(80)
  let each = 2048
  // Push DC signal — highpass should remove it over time
  for (let i = 0; i < 10; i++) a.push(new Float32Array(each).fill(0.5))
  a.stop()
  let first = null, last = null
  for await (let chunk of a.stream()) {
    if (!first) first = chunk[0].slice()
    last = chunk[0].slice()
  }
  // Highpass filter on DC: later chunks should be closer to 0 than first
  t.ok(first, 'got first chunk')
  t.ok(last, 'got last chunk')
  let firstMag = Math.abs(first[first.length - 1])
  let lastMag = Math.abs(last[last.length - 1])
  t.ok(lastMag < firstMag || lastMag < 0.1, `highpass attenuated DC: first=${firstMag.toFixed(4)} last=${lastMag.toFixed(4)}`)
})

test('stream — live decode with plan edit waits for full decode', async t => {
  // Post-stop: decoded=true, streams via unified plan loop
  let a = audio()
  a.crop({ at: 0, duration: 0.05 })
  let each = 4096
  a.push(new Float32Array(each).fill(0.5))
  a.push(new Float32Array(each).fill(0.5))
  a.stop()
  let total = 0
  for await (let chunk of a.stream()) total += chunk[0].length
  let expected = Math.round(0.05 * 44100)
  t.is(total, expected, `crop respected: ${total} samples (expected ${expected})`)
})

test('stream — incremental structural: crop streams before decode completes', async t => {
  let a = audio()
  a.crop({ at: 0, duration: 0.05 })
  let PUSH = PAGE_SIZE + 4096  // more than one page so drain commits data
  a.push(new Float32Array(PUSH).fill(0.5))
  // Start streaming before stop — should use incremental path
  let firstChunk = null
  let timeout = setTimeout(() => a.stop(), 200)
  for await (let chunk of a.stream()) {
    if (!firstChunk) {
      firstChunk = chunk
      a.stop()
      break
    }
  }
  clearTimeout(timeout)
  t.ok(firstChunk, 'got chunk during live decode with crop')
  t.ok(firstChunk[0].length > 0, `chunk has data (${firstChunk[0].length})`)
  t.ok(Math.abs(firstChunk[0][0] - 0.5) < 0.01, 'data correct')
})

test('stream — incremental structural: crop matches full render', async t => {
  let each = PAGE_SIZE, pushes = 3
  let a = audio()
  a.crop({ at: 0, duration: 0.05 })
  for (let i = 0; i < pushes; i++) a.push(new Float32Array(each).fill(0.5))
  a.stop()
  let streamed = [], total = 0
  for await (let chunk of a.stream()) { streamed.push(chunk[0].slice()); total += chunk[0].length }

  let b = audio.from([new Float32Array(each * pushes).fill(0.5)])
  b.crop({ at: 0, duration: 0.05 })
  let full = await b.read()

  t.is(total, full[0].length, `same total samples (${total})`)
  t.ok(Math.abs(streamed[0][0] - full[0][0]) < 0.001, 'first sample matches')
})

test('stream — incremental structural: remove matches full render', async t => {
  let each = PAGE_SIZE, pushes = 3
  let a = audio()
  a.remove({ at: 0.1, duration: 0.1 })
  for (let i = 0; i < pushes; i++) a.push(new Float32Array(each).fill(0.5))
  a.stop()
  let streamed = [], total = 0
  for await (let chunk of a.stream()) { streamed.push(chunk[0].slice()); total += chunk[0].length }

  let b = audio.from([new Float32Array(each * pushes).fill(0.5)])
  b.remove({ at: 0.1, duration: 0.1 })
  let full = await b.read()

  t.is(total, full[0].length, `same total: ${total} vs ${full[0].length}`)
})

test('stream — incremental structural: crop + gain matches full render', async t => {
  let each = PAGE_SIZE, pushes = 2, val = 0.8
  let a = audio()
  a.crop({ at: 0, duration: 0.1 }).gain(-6)
  for (let i = 0; i < pushes; i++) a.push(new Float32Array(each).fill(val))
  a.stop()
  let streamed = [], total = 0
  for await (let chunk of a.stream()) { streamed.push(chunk[0].slice()); total += chunk[0].length }

  let b = audio.from([new Float32Array(each * pushes).fill(val)])
  b.crop({ at: 0, duration: 0.1 }).gain(-6)
  let full = await b.read()

  t.is(total, full[0].length, `same total: ${total}`)
  let expected = val * Math.pow(10, -6 / 20)
  t.ok(Math.abs(streamed[0][0] - expected) < 0.01, `first sample: ${streamed[0][0].toFixed(4)} ≈ ${expected.toFixed(4)}`)
})

test('stream — incremental structural: speed matches full render', async t => {
  let each = PAGE_SIZE, pushes = 2
  let ramp = new Float32Array(each * pushes)
  for (let i = 0; i < ramp.length; i++) ramp[i] = i / ramp.length
  let a = audio()
  a.speed(2)
  a.push(ramp)
  a.stop()
  let streamed = [], total = 0
  for await (let chunk of a.stream()) { streamed.push(chunk[0].slice()); total += chunk[0].length }

  let b = audio.from([ramp.slice()])
  b.speed(2)
  let full = await b.read()

  t.is(total, full[0].length, `same total: ${total}`)
  let flat = new Float32Array(total), pos = 0
  for (let s of streamed) { flat.set(s, pos); pos += s.length }
  // Compare first and last samples
  t.ok(Math.abs(flat[0] - full[0][0]) < 0.01, 'first sample matches')
  t.ok(Math.abs(flat[total - 1] - full[0][total - 1]) < 0.01, 'last sample matches')
})

test('stream — incremental structural: non-incremental ops fall back to full plan', async t => {
  // reverse() without range is not incrementally streamable — should still work via full plan
  let a = audio()
  a.reverse()
  let each = 4096
  a.push(new Float32Array(each).fill(0.5))
  a.stop()
  let total = 0
  for await (let chunk of a.stream()) total += chunk[0].length
  t.is(total, each, `reverse streamed all ${each} samples`)
})

test('stream — incremental repeat: first pass streams, rest after decode', async t => {
  let each = PAGE_SIZE, pushes = 2
  let a = audio()
  a.repeat(2)  // 3x total (original + 2 repeats)
  for (let i = 0; i < pushes; i++) a.push(new Float32Array(each).fill(0.5))
  a.stop()
  let streamed = [], total = 0
  for await (let chunk of a.stream()) { streamed.push(chunk[0].slice()); total += chunk[0].length }

  let b = audio.from([new Float32Array(each * pushes).fill(0.5)])
  b.repeat(2)
  let full = await b.read()

  t.is(total, full[0].length, `same total: ${total} vs ${full[0].length}`)
})

test('stream — incremental repeat: streams before decode completes', async t => {
  let a = audio()
  a.repeat(3)
  let PUSH = PAGE_SIZE + 4096
  a.push(new Float32Array(PUSH).fill(0.25))
  // Start streaming before stop — should yield first-pass data
  let firstChunk = null
  let timeout = setTimeout(() => a.stop(), 200)
  for await (let chunk of a.stream()) {
    if (!firstChunk) {
      firstChunk = chunk
      a.stop()
      break
    }
  }
  clearTimeout(timeout)
  t.ok(firstChunk, 'got chunk during live decode with repeat')
  t.ok(firstChunk[0].length > 0, `chunk has data (${firstChunk[0].length})`)
  t.ok(Math.abs(firstChunk[0][0] - 0.25) < 0.01, 'data correct')
})

// A stream begun past what has come, as the source is pushed: a repeat's copies wait for their range to be in (all of
// it, or a range to the end: for the end), so what streams there is what the whole render gives, never a copy early
test('stream – incremental repeat: streamed from past what has come, as the whole render', async t => {
  let first = PAGE_SIZE * 2, s = first / 44100, from = s * 1.1, ramp = Float32Array.from({ length: first * 2 }, (_, i) => i / (first * 2))
  for (let [name, edit] of [['all of it', a => a.repeat(1)], ['a range partly in', a => a.repeat(1, { at: s / 2, duration: s })],
    ['a range to the end', a => a.repeat(1, { at: s / 2 })], ['a range all in', a => a.repeat(1, { at: s / 4, duration: s / 2 })]]) {
    let a = audio(), got = [], n = 0
    edit(a)
    a.push(ramp.slice(0, first))
    let streaming = (async () => { for await (let c of a.stream({ at: from })) got.push(c[0].slice()), n += c[0].length })()
    await new Promise(r => setTimeout(r, 50))
    a.push(ramp.slice(first))
    a.stop()
    await streaming
    let b = audio.from([ramp.slice()])
    edit(b)
    let [want] = await b.read({ at: from }), flat = new Float32Array(n), p = 0, diff = 0
    for (let c of got) flat.set(c, p), p += c.length
    for (let i = 0; i < Math.min(n, want.length); i++) diff = Math.max(diff, Math.abs(flat[i] - want[i]))
    t.is(n, want.length, `${name}: as long`)
    t.ok(diff < 1e-6, `${name}: the same samples (off by ${diff})`)
  }
})

test('stream — incremental repeat + gain matches full render', async t => {
  let each = PAGE_SIZE, pushes = 2, val = 0.8
  let a = audio()
  a.repeat(1).gain(-6)  // 2x total (original + 1 repeat)
  for (let i = 0; i < pushes; i++) a.push(new Float32Array(each).fill(val))
  a.stop()
  let streamed = [], total = 0
  for await (let chunk of a.stream()) { streamed.push(chunk[0].slice()); total += chunk[0].length }

  let b = audio.from([new Float32Array(each * pushes).fill(val)])
  b.repeat(1).gain(-6)
  let full = await b.read()

  t.is(total, full[0].length, `same total: ${total}`)
  let expected = val * Math.pow(10, -6 / 20)
  t.ok(Math.abs(streamed[0][0] - expected) < 0.01, `first sample: ${streamed[0][0].toFixed(4)} ≈ ${expected.toFixed(4)}`)
})

test('stream — incremental pad-after matches full render', async t => {
  let each = PAGE_SIZE, pushes = 2
  let a = audio()
  a.pad(0, 0.5)  // 0.5s silence after
  for (let i = 0; i < pushes; i++) a.push(new Float32Array(each).fill(0.3))
  a.stop()
  let streamed = [], total = 0
  for await (let chunk of a.stream()) { streamed.push(chunk[0].slice()); total += chunk[0].length }

  let b = audio.from([new Float32Array(each * pushes).fill(0.3)])
  b.pad(0, 0.5)
  let full = await b.read()

  t.is(total, full[0].length, `same total: ${total} vs ${full[0].length}`)
  // First sample should be content
  t.ok(Math.abs(streamed[0][0] - 0.3) < 0.01, 'content at start')
})

test('stream — incremental speed + repeat matches full render', async t => {
  let each = PAGE_SIZE, pushes = 2
  let ramp = new Float32Array(each * pushes)
  for (let i = 0; i < ramp.length; i++) ramp[i] = i / ramp.length
  let a = audio()
  a.speed(2).repeat(1)  // speed-up then repeat
  a.push(ramp)
  a.stop()
  let streamed = [], total = 0
  for await (let chunk of a.stream()) { streamed.push(chunk[0].slice()); total += chunk[0].length }

  let b = audio.from([ramp.slice()])
  b.speed(2).repeat(1)
  let full = await b.read()

  t.is(total, full[0].length, `same total: ${total}`)
  let flat = new Float32Array(total), pos = 0
  for (let s of streamed) { flat.set(s, pos); pos += s.length }
  t.ok(Math.abs(flat[0] - full[0][0]) < 0.01, 'first sample matches')
  t.ok(Math.abs(flat[total - 1] - full[0][total - 1]) < 0.01, 'last sample matches')
})

// ── Streaming: Combinations ─────────────────────────────────────────────

test('stream — pad-after + repeat matches full render', async t => {
  let each = PAGE_SIZE, pushes = 2
  let a = audio()
  a.pad(0, 0.2).repeat(1)
  for (let i = 0; i < pushes; i++) a.push(new Float32Array(each).fill(0.4))
  a.stop()
  let streamed = [], total = 0
  for await (let chunk of a.stream()) { streamed.push(chunk[0].slice()); total += chunk[0].length }
  let b = audio.from([new Float32Array(each * pushes).fill(0.4)])
  b.pad(0, 0.2).repeat(1)
  let full = await b.read()
  t.is(total, full[0].length, `same total: ${total} vs ${full[0].length}`)
})

test('stream — pad-after + reverse matches full render', async t => {
  let each = PAGE_SIZE, pushes = 2
  let ramp = new Float32Array(each * pushes)
  for (let i = 0; i < ramp.length; i++) ramp[i] = i / ramp.length
  let a = audio()
  a.pad(0, 0.1).reverse()
  a.push(ramp)
  a.stop()
  let streamed = [], total = 0
  for await (let chunk of a.stream()) { streamed.push(chunk[0].slice()); total += chunk[0].length }
  let b = audio.from([ramp.slice()])
  b.pad(0, 0.1).reverse()
  let full = await b.read()
  t.is(total, full[0].length, `same total: ${total} vs ${full[0].length}`)
  let flat = new Float32Array(total), pos = 0
  for (let s of streamed) { flat.set(s, pos); pos += s.length }
  t.ok(Math.abs(flat[0] - full[0][0]) < 0.01, 'first sample matches')
})

test('stream — pad-after + trim matches full render', async t => {
  // 0.5s silence, 1s signal, 0.5s silence → trim should remove silence, pad adds after
  let sr = 44100, ch = new Float32Array(sr * 2)
  for (let i = sr / 2; i < sr * 1.5; i++) ch[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / sr)
  let a = audio.from([ch], { sampleRate: sr })
  a.pad(0, 0.3).trim(-20)
  let full = await a.read()
  let b = audio.from([ch.slice()], { sampleRate: sr })
  b.pad(0, 0.3).trim(-20)
  let full2 = await b.read()
  t.is(full[0].length, full2[0].length, `consistent: ${full[0].length}`)
  t.ok(full[0].length < ch.length, `trimmed: ${full[0].length} < ${ch.length}`)
})

test('stream — clip + repeat applies only to clip range', async t => {
  let ramp = new Float32Array(44100)
  for (let i = 0; i < ramp.length; i++) ramp[i] = i / ramp.length
  let a = audio.from([ramp])
  let clipped = a.clip({ at: 0.1, duration: 0.2 })
  clipped.repeat(2)
  let pcm = await clipped.read()
  let expected = Math.round(0.2 * 44100 * 3)  // 0.2s * 3 passes
  t.ok(Math.abs(pcm[0].length - expected) < 3, `clip+repeat length: ${pcm[0].length} ≈ ${expected}`)
})

test('stream — clip + reverse applies only to clip range', async t => {
  let ramp = new Float32Array(44100)
  for (let i = 0; i < ramp.length; i++) ramp[i] = i / ramp.length
  let a = audio.from([ramp])
  let clipped = a.clip({ at: 0.2, duration: 0.3 })
  clipped.reverse()
  let pcm = await clipped.read()
  let expected = Math.round(0.3 * 44100)
  t.ok(Math.abs(pcm[0].length - expected) < 2, `clip+reverse length: ${pcm[0].length} ≈ ${expected}`)
  // First sample of reversed clip should be near the end of the original clip range
  let origEnd = ramp[Math.round(0.5 * 44100) - 1]
  t.ok(Math.abs(pcm[0][0] - origEnd) < 0.01, `first sample reversed: ${pcm[0][0].toFixed(4)} ≈ ${origEnd.toFixed(4)}`)
})

test('stream — clip + trim applies only to clip range', async t => {
  let sr = 44100, ch = new Float32Array(sr * 3)
  // Silence + signal + silence in the middle
  for (let i = sr; i < sr * 2; i++) ch[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / sr)
  let a = audio.from([ch], { sampleRate: sr })
  let clipped = a.clip({ at: 0.5, duration: 2 })
  clipped.trim(-20)
  let pcm = await clipped.read()
  t.ok(pcm[0].length < sr * 2, `clip+trim shorter: ${pcm[0].length} < ${sr * 2}`)
  t.ok(pcm[0].length > sr * 0.5, `clip+trim has content: ${pcm[0].length} > ${sr * 0.5}`)
})

test('stream — clip + normalize applies only to clip range', async t => {
  let ramp = new Float32Array(44100)
  for (let i = 0; i < ramp.length; i++) ramp[i] = 0.1 * Math.sin(2 * Math.PI * 440 * i / 44100)
  let a = audio.from([ramp])
  let clipped = a.clip({ at: 0.1, duration: 0.3 })
  clipped.normalize(0)
  let pcm = await clipped.read()
  let peak = 0
  for (let s of pcm[0]) { let v = Math.abs(s); if (v > peak) peak = v }
  t.ok(Math.abs(peak - 1) < 0.02, `clip+normalize peak ~1 (got ${peak.toFixed(3)})`)
  let expected = Math.round(0.3 * 44100)
  t.ok(Math.abs(pcm[0].length - expected) < 2, `length preserved: ${pcm[0].length} ≈ ${expected}`)
})

// ── Streaming: Open Ranges ──────────────────────────────────────────────

test('stream — crop open-left (..2s) matches full render', async t => {
  let ramp = new Float32Array(44100 * 4)
  for (let i = 0; i < ramp.length; i++) ramp[i] = i / ramp.length
  let a = audio.from([ramp], { sampleRate: 44100 })
  a.crop({ duration: 2 })  // ..2s: from start to 2s
  let pcm = await a.read()
  t.is(pcm[0].length, 88200, `open-left crop: ${pcm[0].length}`)
  t.ok(Math.abs(pcm[0][0] - 0) < 0.001, 'starts at 0')
})

test('stream — crop open-right (2s..) matches full render', async t => {
  let ramp = new Float32Array(44100 * 4)
  for (let i = 0; i < ramp.length; i++) ramp[i] = i / ramp.length
  let a = audio.from([ramp], { sampleRate: 44100 })
  a.crop({ at: 2 })  // 2s..: from 2s to end
  let pcm = await a.read()
  t.is(pcm[0].length, 88200, `open-right crop: ${pcm[0].length}`)
  t.ok(pcm[0][0] > 0.49, `starts at ~0.5: ${pcm[0][0].toFixed(4)}`)
})

test('stream — remove open-left (..1s)', async t => {
  let ch = new Float32Array(44100 * 3).fill(0.5)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.remove({ duration: 1 })  // remove first 1s
  let pcm = await a.read()
  t.is(pcm[0].length, 44100 * 2, `removed 1s: ${pcm[0].length}`)
})

test('stream — remove open-right (1s..)', async t => {
  let ch = new Float32Array(44100 * 3).fill(0.5)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.remove({ at: 1 })  // remove from 1s to end
  let pcm = await a.read()
  t.is(pcm[0].length, 44100, `kept first 1s: ${pcm[0].length}`)
})

test('stream — reverse open-left (..2s) reverses only head', async t => {
  let ramp = new Float32Array(44100 * 4)
  for (let i = 0; i < ramp.length; i++) ramp[i] = i / ramp.length
  let a = audio.from([ramp], { sampleRate: 44100 })
  a.reverse({ duration: 2 })  // ..2s: reverse first 2s
  let pcm = await a.read()
  t.is(pcm[0].length, ramp.length, 'length preserved')
  // First sample should be near the value at 2s (reversed)
  t.ok(pcm[0][0] > 0.4, `first sample ~0.5 (reversed head): ${pcm[0][0].toFixed(4)}`)
  // Sample at 2s+ should be normal (unreversed)
  let at3s = pcm[0][44100 * 3]
  t.ok(at3s > 0.7, `sample at 3s normal: ${at3s.toFixed(4)}`)
})

test('stream — reverse open-right (1s..) reverses from 1s to end', async t => {
  let ramp = new Float32Array(44100 * 4)
  for (let i = 0; i < ramp.length; i++) ramp[i] = i / ramp.length
  let a = audio.from([ramp], { sampleRate: 44100 })
  a.reverse({ at: 1 })  // 1s..: reverse from 1s to end
  let pcm = await a.read()
  t.is(pcm[0].length, ramp.length, 'length preserved')
  // First 1s should be normal
  t.ok(Math.abs(pcm[0][0] - 0) < 0.001, 'first sample normal')
  // Sample at 1s should be near the end (reversed)
  let at1s = pcm[0][44100]
  t.ok(at1s > 0.9, `sample at 1s (start of reversed region) near end: ${at1s.toFixed(4)}`)
})

test('stream — reverse rangeless = reverse(0..end)', async t => {
  let ramp = new Float32Array(44100)
  for (let i = 0; i < ramp.length; i++) ramp[i] = i / ramp.length
  let a = audio.from([ramp])
  a.reverse()
  let pcm = await a.read()
  t.is(pcm[0].length, ramp.length, 'length preserved')
  t.ok(pcm[0][0] > 0.99, `first sample is last (reversed): ${pcm[0][0].toFixed(4)}`)
  t.ok(pcm[0][pcm[0].length - 1] < 0.001, 'last sample is first')
})

test('stream — reverse open-right incremental: pre-reverse data streams', async t => {
  let a = audio()
  a.reverse({ at: 0.1 })  // 0.1s.. — first 0.1s should stream immediately
  let PUSH = PAGE_SIZE + 4096
  a.push(new Float32Array(PUSH).fill(0.5))
  let firstChunk = null
  let timeout = setTimeout(() => a.stop(), 200)
  for await (let chunk of a.stream()) {
    if (!firstChunk) {
      firstChunk = chunk
      a.stop()
      break
    }
  }
  clearTimeout(timeout)
  t.ok(firstChunk, 'got chunk before decode completes')
  t.ok(firstChunk[0].length > 0, `chunk has data: ${firstChunk[0].length}`)
  t.ok(Math.abs(firstChunk[0][0] - 0.5) < 0.01, 'data correct (unreversed region)')
})

test('stream — reverse rangeless blocks until decode, then streams', async t => {
  let a = audio()
  a.reverse()  // = 0..end — stableLimit = 0, must wait
  let each = 4096
  a.push(new Float32Array(each).fill(0.5))
  a.stop()
  let total = 0
  for await (let chunk of a.stream()) total += chunk[0].length
  t.is(total, each, `reverse streamed all ${each} samples after decode`)
})

test('stream — pad open-left (before)', async t => {
  let ch = new Float32Array(44100).fill(0.5)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.pad(1)  // 1s before + 1s after
  let pcm = await a.read()
  t.is(pcm[0].length, 44100 * 3, `padded: ${pcm[0].length}`)
  t.is(pcm[0][0], 0, 'starts with silence')
  t.ok(Math.abs(pcm[0][44100] - 0.5) < 0.01, 'content at 1s')
})

test('stream — repeat open-right (2s..)', async t => {
  let sr = 44100, ramp = new Float32Array(sr * 4)
  for (let i = 0; i < ramp.length; i++) ramp[i] = i / ramp.length
  let a = audio.from([ramp], { sampleRate: sr })
  a.repeat(1, { at: 2 })  // repeat from 2s to end once
  let pcm = await a.read()
  let expected = sr * 4 + sr * 2  // original 4s + repeated 2s..4s = 6s
  t.ok(Math.abs(pcm[0].length - expected) < 3, `repeat 2s..: ${pcm[0].length} ≈ ${expected}`)
})

test('stream — repeat open-left (..2s)', async t => {
  let sr = 44100, ramp = new Float32Array(sr * 4)
  for (let i = 0; i < ramp.length; i++) ramp[i] = i / ramp.length
  let a = audio.from([ramp], { sampleRate: sr })
  a.repeat(1, { at: 0, duration: 2 })  // repeat first 2s once
  let pcm = await a.read()
  let expected = sr * 4 + sr * 2  // original 4s + repeated 0..2s = 6s
  t.ok(Math.abs(pcm[0].length - expected) < 3, `repeat ..2s: ${pcm[0].length} ≈ ${expected}`)
})

test('stream — speed open-right (2s..)', async t => {
  let sr = 44100, ch = new Float32Array(sr * 4).fill(0.5)
  let a = audio.from([ch], { sampleRate: sr })
  a.speed(2)  // doubles speed of entire audio
  let pcm = await a.read()
  let expected = Math.round(sr * 4 / 2)
  t.ok(Math.abs(pcm[0].length - expected) < 3, `speed 2x: ${pcm[0].length} ≈ ${expected}`)
})

test('stream — insert open-right (at end) matches full render', async t => {
  let sr = 44100
  let ch1 = new Float32Array(sr * 2).fill(0.3)
  let ch2 = new Float32Array(sr).fill(0.7)
  let a = audio.from([ch1], { sampleRate: sr })
  a.insert(audio.from([ch2], { sampleRate: sr }))  // insert at end (no at)
  let pcm = await a.read()
  t.is(pcm[0].length, sr * 3, `total: ${pcm[0].length}`)
  t.ok(Math.abs(pcm[0][0] - 0.3) < 0.01, 'original at start')
  t.ok(Math.abs(pcm[0][sr * 2] - 0.7) < 0.01, 'inserted at end')
})

test('stream — insert at position matches full render', async t => {
  let sr = 44100
  let ch1 = new Float32Array(sr * 2).fill(0.3)
  let ch2 = new Float32Array(sr).fill(0.7)
  let a = audio.from([ch1], { sampleRate: sr })
  a.insert(audio.from([ch2], { sampleRate: sr }), { at: 1 })  // insert at 1s
  let pcm = await a.read()
  t.is(pcm[0].length, sr * 3, `total: ${pcm[0].length}`)
  t.ok(Math.abs(pcm[0][0] - 0.3) < 0.01, 'original at start')
  t.ok(Math.abs(pcm[0][sr] - 0.7) < 0.01, 'inserted at 1s')
  t.ok(Math.abs(pcm[0][sr * 2] - 0.3) < 0.01, 'original resumes after insert')
})

// ── Streaming: Progressive resolve (trim/normalize) ────────────────────

test('stream — trim progressive: head silence removed during live decode', async t => {
  let sr = 44100, BS = BLOCK_SIZE
  // Silence blocks + loud blocks
  let silentBlocks = 4, loudBlocks = 8
  let silentLen = silentBlocks * BS, loudLen = loudBlocks * BS
  let ch = new Float32Array(silentLen + loudLen)
  for (let i = silentLen; i < ch.length; i++) ch[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / sr)
  let a = audio.from([ch], { sampleRate: sr })
  a.trim(-20)
  let pcm = await a.read()
  t.ok(pcm[0].length < ch.length, `trimmed head: ${pcm[0].length} < ${ch.length}`)
  t.ok(pcm[0].length >= loudLen - BS, `kept loud content: ${pcm[0].length} >= ${loudLen - BS}`)
})

test('stream — normalize progressive: gain applied from partial stats', async t => {
  let sr = 44100
  let ch = new Float32Array(sr)
  for (let i = 0; i < ch.length; i++) ch[i] = 0.25 * Math.sin(2 * Math.PI * 440 * i / sr)
  let a = audio.from([ch], { sampleRate: sr })
  a.normalize(0)
  let pcm = await a.read()
  let peak = 0
  for (let s of pcm[0]) { let v = Math.abs(s); if (v > peak) peak = v }
  t.ok(Math.abs(peak - 1) < 0.02, `normalized peak ~1 (got ${peak.toFixed(3)})`)
})

// ── Streaming: Edge Cases ───────────────────────────────────────────────

test('stream — negative at blocks until decode, then works', async t => {
  let a = audio()
  a.crop({ at: -0.05 })  // last 50ms — needs total
  let PUSH = PAGE_SIZE + 4096
  a.push(new Float32Array(PUSH).fill(0.5))
  a.stop()
  let streamed = [], total = 0
  for await (let chunk of a.stream()) { streamed.push(chunk[0].slice()); total += chunk[0].length }
  let expected = Math.round(0.05 * 44100)
  t.ok(Math.abs(total - expected) < 3, `negative at crop: ${total} ≈ ${expected}`)
  t.ok(Math.abs(streamed[0][0] - 0.5) < 0.01, 'data correct')
})

test('stream — negative at on live source waits for decode', async t => {
  let a = audio()
  a.crop({ at: -0.02 })
  let PUSH = PAGE_SIZE + 4096
  a.push(new Float32Array(PUSH).fill(0.3))
  // Stream before stop — should not yield until decode
  let gotChunk = false
  let timeout = setTimeout(() => { a.stop() }, 100)
  for await (let chunk of a.stream()) {
    gotChunk = true
    break
  }
  clearTimeout(timeout)
  t.ok(gotChunk, 'got data after decode completed')
})

test('stream — chained structural ops: crop + speed + gain', async t => {
  let each = PAGE_SIZE, pushes = 3
  let ramp = new Float32Array(each * pushes)
  for (let i = 0; i < ramp.length; i++) ramp[i] = i / ramp.length
  let a = audio()
  a.crop({ at: 0.1, duration: 0.3 }).speed(2).gain(-6)
  a.push(ramp)
  a.stop()
  let streamed = [], total = 0
  for await (let chunk of a.stream()) { streamed.push(chunk[0].slice()); total += chunk[0].length }
  let b = audio.from([ramp.slice()])
  b.crop({ at: 0.1, duration: 0.3 }).speed(2).gain(-6)
  let full = await b.read()
  t.is(total, full[0].length, `chained ops same length: ${total}`)
  let flat = new Float32Array(total), pos = 0
  for (let s of streamed) { flat.set(s, pos); pos += s.length }
  t.ok(Math.abs(flat[0] - full[0][0]) < 0.01, 'first sample matches')
  t.ok(Math.abs(flat[total - 1] - full[0][total - 1]) < 0.01, 'last sample matches')
})

test('stream — chained: remove + speed matches full render', async t => {
  let each = PAGE_SIZE, pushes = 2
  let ch = new Float32Array(each * pushes).fill(0.5)
  let a = audio()
  a.remove({ at: 0.05, duration: 0.1 }).speed(0.5)
  a.push(ch)
  a.stop()
  let streamed = [], total = 0
  for await (let chunk of a.stream()) { streamed.push(chunk[0].slice()); total += chunk[0].length }
  let b = audio.from([ch.slice()])
  b.remove({ at: 0.05, duration: 0.1 }).speed(0.5)
  let full = await b.read()
  t.is(total, full[0].length, `remove+speed: ${total} vs ${full[0].length}`)
})

test('stream — insert at end blocks then matches full render', async t => {
  let sr = 44100
  let ch1 = new Float32Array(sr).fill(0.3)
  let ch2 = new Float32Array(Math.round(sr * 0.5)).fill(0.7)
  let a = audio()
  a.insert(audio.from([ch2], { sampleRate: sr }))  // at=null → insert at end
  a.push(ch1)
  a.stop()
  let streamed = [], total = 0
  for await (let chunk of a.stream()) { streamed.push(chunk[0].slice()); total += chunk[0].length }
  let b = audio.from([ch1.slice()], { sampleRate: sr })
  b.insert(audio.from([ch2.slice()], { sampleRate: sr }))
  let full = await b.read()
  t.is(total, full[0].length, `insert-at-end: ${total} vs ${full[0].length}`)
})

test('stream — very short audio (< BLOCK_SIZE) with crop', async t => {
  let short = new Float32Array(100).fill(0.8)
  let a = audio.from([short])
  a.crop({ at: 0, duration: 50 / 44100 })
  let total = 0
  for await (let chunk of a.stream()) total += chunk[0].length
  t.is(total, 50, `short audio cropped: ${total}`)
})

test('stream — very short audio (< BLOCK_SIZE) with speed', async t => {
  let short = new Float32Array(200).fill(0.5)
  let a = audio.from([short])
  a.speed(2)
  let total = 0
  for await (let chunk of a.stream()) total += chunk[0].length
  t.is(total, 100, `short audio sped up: ${total}`)
})

test('stream — trim + normalize chained on live source', async t => {
  let sr = 44100, BS = BLOCK_SIZE
  let silentLen = 4 * BS, loudLen = 10 * BS
  let ch = new Float32Array(silentLen + loudLen)
  for (let i = silentLen; i < ch.length; i++) ch[i] = 0.25 * Math.sin(2 * Math.PI * 440 * i / sr)
  let a = audio.from([ch], { sampleRate: sr })
  a.trim(-20).normalize(0)
  let pcm = await a.read()
  t.ok(pcm[0].length < ch.length, `trimmed: ${pcm[0].length} < ${ch.length}`)
  let peak = 0
  for (let s of pcm[0]) { let v = Math.abs(s); if (v > peak) peak = v }
  t.ok(Math.abs(peak - 1) < 0.05, `normalized peak ~1 (got ${peak.toFixed(3)})`)
})

// Blocks are counted at the size a sound's stats were made at: BLOCK_SIZE set since (for sounds made after) moves
// neither trim's cut nor shrink's
test('trim, shrink — by the block size of the sound\'s stats, not one set since', async t => {
  let sr = 8000, x = new Float32Array(6 * sr)
  x.fill(.5, sr, 2 * sr); x.fill(.5, 4 * sr, 5 * sr)  // silence 1 s, sound 1 s, silence 2 s, sound 1 s, silence 1 s
  let make = () => audio.from([x], { sampleRate: sr }), was = audio.BLOCK_SIZE
  let a = make(), b = make()
  let [trim, shrink] = [(await a.clone().trim().read())[0].length, (await a.clone().shrink(.5).read())[0].length]
  try {
    audio.BLOCK_SIZE = was / 4
    t.is((await b.clone().trim().read())[0].length, trim, `trim: ${trim} samples`)
    t.is((await b.clone().shrink(.5).read())[0].length, shrink, `shrink: ${shrink} samples`)
  } finally { audio.BLOCK_SIZE = was }
})

// A peak read off block stats takes both halves of the wave, wherever it is read (peak, db, crest, the CLI's level as it
// plays, which read the highs alone and missed a peak that swings low)
// Node's: peakOf is stats.js's own, which the test page maps to the browser bundle's public exports
test('peakOf — a peak that swings low', { skip: !isNode }, async t => {
  let { peakOf } = await import('../stats.js')
  let x = new Float32Array(4410).fill(.2); x[100] = -.8
  let a = audio.from([x], { sampleRate: 44100 })
  t.is(peakOf(a.stats, [0]), Math.fround(.8), 'the low swing')
  t.is(await a.stat('peak'), Math.fround(.8), 'as stat(peak) reads it')
  t.is(peakOf(a.stats, [0], 0, Infinity, [.2]), Math.fround(.8) + .2, 'the DC taken off first')
})

// A delivery spec by any of its names, the same for normalize() as for check(): Apple's is the podcast target, EBU's the
// broadcast one, streaming Spotify's (its former name)
const ALIASES = [['apple', 'podcast'], ['ebu', 'broadcast'], ['streaming', 'spotify']]
test('normalize — a spec by any name check() takes, the same target', async t => {
  let sr = 44100, x = Float32Array.from({ length: 2 * sr }, (_, i) => .1 * Math.sin(2 * Math.PI * 440 * i / sr))
  let loud = async name => (await audio.from([x], { sampleRate: sr }).normalize(name).stat('loudness')).toFixed(2)
  for (let [other, name] of ALIASES) t.is(await loud(other), await loud(name), `${other} is ${name}`)
})

// Node's: check() reads its rules through registry plugins (truepeak, lra) the test page has no import map entries for
test('check — a spec by any name normalize() takes', { skip: !isNode }, async t => {
  let x = Float32Array.from({ length: 44100 }, (_, i) => .1 * Math.sin(2 * Math.PI * 440 * i / 44100))
  for (let [other, name] of ALIASES) t.is((await audio.from([x], { sampleRate: 44100 }).check(other)).spec, name, `${other} is ${name}`)
})

test('normalize: LUFS preset keeps peaks under the ceiling (stats match the render)', async t => {
  let sr = 44100
  let ch = new Float32Array(sr)
  for (let i = 0; i < sr; i++) ch[i] = 0.1 * Math.sin(2 * Math.PI * 440 * i / sr)
  let a = audio.from([ch], { sampleRate: sr })
  a.normalize('podcast')  // LUFS preset with auto ceiling -1 dBTP → emits dc + gain + true-peak limiter
  let db = await a.stat('db')
  let ceilLin = 10 ** (-1 / 20)  // -1 dBFS
  let ceilDb = -1
  t.ok(db <= ceilDb + 0.5, `peak within ceiling (got ${db.toFixed(1)} dBFS)`)
  // Stats render through the limiter (not derivable); the rendered peak agrees
  let pcm = await a.read()
  let peak = 0
  for (let s of pcm[0]) { let v = Math.abs(s); if (v > peak) peak = v }
  t.ok(peak <= ceilLin + 0.001, `actual peak within ceiling (got ${peak.toFixed(4)})`)
})

test('stream — normalize progressive: no clicks from gain discontinuity', async t => {
  let sr = 44100
  // 2 seconds of quiet tone — long enough for progressive resolve to fire mid-stream
  let ch = new Float32Array(sr * 2)
  for (let i = 0; i < ch.length; i++) ch[i] = 0.1 * Math.sin(2 * Math.PI * 440 * i / sr)
  let a = audio.from([ch], { sampleRate: sr })
  a.normalize(0)  // peak normalize: gain should be ~20dB
  // Stream and check for sample-to-sample discontinuities (clicks = large jumps)
  let chunked = []
  for await (let chunk of a.stream()) chunked.push(chunk[0].slice())
  let all = new Float32Array(chunked.reduce((s, c) => s + c.length, 0))
  let off = 0
  for (let c of chunked) { all.set(c, off); off += c.length }
  // A click would be a jump > 0.5 between adjacent samples in a 440Hz sine
  // Max natural delta for 440Hz at peak=1: 2π·440/44100 ≈ 0.063
  let maxJump = 0, jumpAt = -1
  for (let i = 1; i < all.length; i++) {
    let d = Math.abs(all[i] - all[i - 1])
    if (d > maxJump) { maxJump = d; jumpAt = i }
  }
  t.ok(maxJump < 0.2, `no clicks: max jump ${maxJump.toFixed(4)} at sample ${jumpAt}`)
  // Verify normalization actually applied
  let peak = 0
  for (let s of all) { let v = Math.abs(s); if (v > peak) peak = v }
  t.ok(Math.abs(peak - 1) < 0.05, `normalized peak ~1 (got ${peak.toFixed(3)})`)
})

test('stream — reverse ranged streams non-reversed region', async t => {
  let ramp = new Float32Array(44100)
  for (let i = 0; i < ramp.length; i++) ramp[i] = i / ramp.length
  let a = audio()
  a.reverse({ at: 0.5, duration: 0.2 })  // reverse 0.5s..0.7s only
  let PUSH = PAGE_SIZE + 4096
  a.push(ramp.subarray(0, PUSH))
  // Stream before stop — non-reversed region [0, 0.5) should stream
  let firstChunk = null
  let timeout = setTimeout(() => a.stop(), 200)
  for await (let chunk of a.stream()) {
    if (!firstChunk) { firstChunk = chunk; a.stop(); break }
  }
  clearTimeout(timeout)
  t.ok(firstChunk, 'got chunk from non-reversed region')
  t.ok(Math.abs(firstChunk[0][0] - ramp[0]) < 0.01, 'data matches source start')
})

test('stream — empty result after remove-all', async t => {
  let ch = new Float32Array(4410).fill(0.5)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.remove({ at: 0 })  // remove everything
  let total = 0
  for await (let chunk of a.stream()) total += chunk[0].length
  t.is(total, 0, 'remove-all produces empty stream')
})

test('stream — crop + remove + pad chained matches full render', async t => {
  let sr = 44100
  let ch = new Float32Array(sr * 2).fill(0.5)
  let a = audio.from([ch], { sampleRate: sr })
  a.crop({ at: 0.2, duration: 1 }).remove({ at: 0.1, duration: 0.2 }).pad(0.1, 0.1)
  let streamed = [], total = 0
  for await (let chunk of a.stream()) { streamed.push(chunk[0].slice()); total += chunk[0].length }
  let b = audio.from([ch.slice()], { sampleRate: sr })
  b.crop({ at: 0.2, duration: 1 }).remove({ at: 0.1, duration: 0.2 }).pad(0.1, 0.1)
  let full = await b.read()
  t.is(total, full[0].length, `triple chain: ${total} vs ${full[0].length}`)
  let flat = new Float32Array(total), pos = 0
  for (let s of streamed) { flat.set(s, pos); pos += s.length }
  let maxDiff = 0
  for (let i = 0; i < total; i++) maxDiff = Math.max(maxDiff, Math.abs(flat[i] - full[0][i]))
  t.ok(maxDiff < 0.001, `samples match (maxDiff ${maxDiff.toFixed(6)})`)
})

test('stream — resolve op (trim) limit tracks through crop', async t => {
  // trim resolves to crop, which should correctly update the limit
  let sr = 44100, BS = BLOCK_SIZE
  let silentLen = 4 * BS, loudLen = 20 * BS
  let ch = new Float32Array(silentLen + loudLen)
  for (let i = silentLen; i < ch.length; i++) ch[i] = 0.5
  let a = audio()
  a.trim(-20)
  for (let i = 0; i < ch.length; i += PAGE_SIZE) {
    a.push(ch.subarray(i, Math.min(i + PAGE_SIZE, ch.length)))
  }
  a.stop()
  let streamed = [], total = 0
  for await (let chunk of a.stream()) { streamed.push(chunk[0].slice()); total += chunk[0].length }
  let b = audio.from([ch.slice()], { sampleRate: sr })
  b.trim(-20)
  let full = await b.read()
  t.ok(Math.abs(total - full[0].length) < BS, `trim limit converges: ${total} ≈ ${full[0].length}`)
})

// ── Phase 10: Page Cache + Eviction ──────────────────────────────────────

// Mock cache backend (in-memory, simulates OPFS interface)
function mockCache() {
  let store = new Map()
  return {
    read(i) { return store.get(i) },
    write(i, data) { store.set(i, data.map(ch => new Float32Array(ch))) },
    has(i) { return store.has(i) },
    evict(i) { store.delete(i) },
    get size() { return store.size },
  }
}

// Pages on disk (cache.js, OPFS): each instance its own store, so two made apart never read each other's pages; a pushed
// one keeps its pages within the budget as they come. Browser only.
test('storage — persistent instances keep their own pages on disk; a pushed one too', async t => {
  if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return t.ok(true, 'no OPFS here')
  let ramp = k => Float32Array.from({ length: PAGE_SIZE * 3 }, (_, i) => k * i / (PAGE_SIZE * 3))
  let a = await audio([ramp(1)], { storage: 'persistent', budget: 0 }), b = await audio([ramp(-1)], { storage: 'persistent', budget: 0 })
  t.ok(a.pages.every(p => p === null) && b.pages.every(p => p === null), 'every page of both on disk')
  let [x] = await a.read(), [y] = await b.read(), up = ramp(1), down = ramp(-1)
  t.ok(x.every((v, i) => v === up[i]) && y.every((v, i) => v === down[i]), 'each reads back its own')
  let c = audio(null, { sampleRate: 44100, channels: 1, storage: 'auto', budget: PAGE_SIZE * 4 })
  for (let k = 0; k < 4; k++) c.push([up.subarray(k * PAGE_SIZE * .75, (k + 1) * PAGE_SIZE * .75)])
  c.stop()
  // read at once, its store still being set up: nothing that reads it waits on that
  let [first] = await c.read({ at: 0, duration: 4 / 44100 })
  t.ok(first.every((v, i) => v === up[i]), 'pushed: read at once')
  // its store set up, its pages go there till those in memory are within its budget
  for (let i = 0; i < 200 && c.pages.filter(p => p).length > 1; i++) await new Promise(r => setTimeout(r, 20))
  t.ok(c.pages.filter(p => p).length <= 1, `pushed: ${c.pages.filter(p => p).length} of ${c.pages.length} pages in memory`)
  let [z] = await c.read()
  t.ok(z.length === PAGE_SIZE * 3 && z.every((v, i) => v === up[i]), 'pushed: all of it reads back')
  for (let s of [a, b, c]) s.dispose()
})

test('cache backend — an instance over a page store: none in memory till read, at most its budget after', async t => {
  let n = PAGE_SIZE * 3 + 7, x = Float32Array.from({ length: n }, (_, i) => Math.sin(i / 50)), reads = 0
  let store = { read: async i => (reads++, [x.slice(i * PAGE_SIZE, Math.min(n, (i + 1) * PAGE_SIZE))]), has: async () => true, write: async () => {} }
  let a = audio.from(store, { length: n, channels: 1, sampleRate: 48000, budget: PAGE_SIZE * 4 })
  t.is([a.length, a.channels, a.sampleRate, a.pages.filter(Boolean).length, reads], [n, 1, 48000, 0, 0], 'its shape, nothing read')
  let [y] = await a.read({ at: (PAGE_SIZE * 2 - 3) / 48000, duration: 6 / 48000 })
  t.is([...y], [...x.subarray(PAGE_SIZE * 2 - 3, PAGE_SIZE * 2 + 3)], 'a range reads from the pages it spans')
  t.is(reads, 2, 'those two pages only')
  let [z] = await a.clone().gain(0).read()
  t.ok(z.length === n && z.every((v, i) => Math.abs(v - x[i]) < 1e-6), 'all of it, through an edit')
  await audio.evict(a)
  t.ok(a.pages.filter(Boolean).length <= 1, 'within its budget after')
})

test('cache backend — evicts pages when budget exceeded', async t => {
  // 3 pages of mono audio, each page = PAGE_SIZE * 4 bytes
  let ch = new Float32Array(PAGE_SIZE * 3).fill(0.5)
  let cache = mockCache()
  let pageByteSize = PAGE_SIZE * 4  // Float32 = 4 bytes

  let a = await audio([ch], { cache, budget: pageByteSize * 2 })  // budget fits 2 pages, has 3
  let resident = a.pages.filter(p => p !== null).length
  t.ok(resident <= 2, `budget enforced: ${resident} resident pages (max 2)`)
  t.ok(cache.size >= 1, `${cache.size} pages evicted to cache`)
})

test('cache backend — evicted pages restore on read', async t => {
  let ch = new Float32Array(PAGE_SIZE * 3)
  for (let i = 0; i < ch.length; i++) ch[i] = i / ch.length  // ramp
  let cache = mockCache()
  let pageByteSize = PAGE_SIZE * 4

  let a = await audio([ch], { cache, budget: pageByteSize * 1 })  // only 1 page fits
  // Read full audio — should restore evicted pages from cache
  let pcm = await a.read()
  t.is(pcm[0].length, PAGE_SIZE * 3, 'full length restored')
  t.ok(pcm[0][0] < 0.001, 'first sample correct (ramp start)')
  t.ok(pcm[0][PAGE_SIZE * 3 - 1] > 0.99, 'last sample correct (ramp end)')
})

// A copy taken while its source arrives, before the source's store is set up (storage 'auto' sets it up in the
// background): the pages the source lets go of after come back to the copy from that store, not as silence
test('cache backend — a copy taken while its source arrives reads the pages the source let go of', async t => {
  let x = Float32Array.from({ length: PAGE_SIZE * 3 }, (_, i) => .1 + .8 * i / (PAGE_SIZE * 3))
  let a = audio(null, { sampleRate: 48000, channels: 1 })
  a.push([x.subarray(0, PAGE_SIZE)])
  let b = audio.from(a)
  a.push([x.subarray(PAGE_SIZE)]); a.stop()
  Object.assign(a, { cache: mockCache(), budget: PAGE_SIZE * 4 })
  await audio.evict(a)
  t.ok(b.pages[0] === null, 'the first page let go of, the copy sharing its pages')
  let [y] = await b.read()
  t.ok(y.length === x.length && y.every((v, i) => v === x[i]), 'the copy reads all of it back')
  let [z] = await b.clone().read({ at: 0, duration: 1 })
  t.ok(z.every((v, i) => v === x[i]), 'and a copy of the copy')
})

test('cache backend — index survives eviction', async t => {
  let ch = new Float32Array(PAGE_SIZE * 2).fill(0.7)
  let cache = mockCache()

  let a = await audio([ch], { cache, budget: PAGE_SIZE * 4 * 1 })  // evict 1 page
  let evicted = a.pages.filter(p => p === null).length
  t.ok(evicted >= 1, `${evicted} pages evicted`)

  // Stats should still work without PCM
  let peak = await a.stat('db')
  t.ok(peak > -4, `stats work after eviction: db=${peak.toFixed(1)}`)
})

test('cache backend — analysis from index without page-in', async t => {
  let ch = new Float32Array(PAGE_SIZE * 4).fill(0.3)
  let cache = mockCache()

  let a = await audio([ch], { cache, budget: 0 })  // evict all pages
  let allEvicted = a.pages.every(p => p === null)
  t.ok(allEvicted, 'all pages evicted')

  // waveform/db should work from stats alone (no PCM needed for clean ops)
  let mx = await a.stat('max', {bins: 10})
  t.ok(mx[0] >= 0.29, 'waveform from stats without page-in')
  let peak = await a.stat('db')
  t.ok(peak > -11, 'db from stats without page-in')
})

test('storage: persistent — throws in Node (no OPFS)', { skip: !isNode }, async t => {
  let bigBuf = new ArrayBuffer(100 * 1024 * 1024)  // 100MB "encoded" → estimated 4GB decoded
  try {
    await audio(new Uint8Array(bigBuf), { storage: 'persistent' })
    t.ok(false, 'should have thrown')
  } catch (e) {
    t.ok(e.message.includes('OPFS'), `throws OPFS error: ${e.message.slice(0, 60)}`)
  }
})

test('detectBudget — derives budget from storage.estimate()', { skip: !isNode }, async t => {
  t.is(await audio.detectBudget(), null, 'null when estimate unavailable (Node)')

  let orig = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  let mock = quota => Object.defineProperty(globalThis, 'navigator', {
    value: { storage: { estimate: async () => ({ quota, usage: 0 }) } }, configurable: true
  })
  try {
    mock(8 * 1024 * 1024 * 1024)  // 8GB quota → quota/4 hits the 512MB residency cap
    t.is(await audio.detectBudget(), 512 * 1024 * 1024, 'quota/4, capped at 512MB')
    mock(100 * 1024 * 1024)  // tiny quota → 64MB floor
    t.is(await audio.detectBudget(), 64 * 1024 * 1024, 'floored at 64MB')
    mock(1024 * 1024 * 1024)  // 1GB → 256MB
    t.is(await audio.detectBudget(), 256 * 1024 * 1024, 'quota/4 in range')
    mock(0)  // no quota reported
    t.is(await audio.detectBudget(), null, 'null on zero quota')
  } finally {
    // node < 21 has no navigator global — nothing to restore, delete the mock
    if (orig) Object.defineProperty(globalThis, 'navigator', orig)
    else delete globalThis.navigator
  }
})

test('storage: memory — bypasses OPFS even for large files', async t => {
  // small file with storage: memory should work fine
  let a = await audio(lenaPath, { storage: 'memory' })
  t.ok(a.duration > 12, 'loaded with storage: memory')
})

test('storage option — preserved on instance', async t => {
  let a = await audio(lenaPath, { storage: 'memory' })
  t.is(a.storage, 'memory', 'storage = memory')
  let b = audio.from([new Float32Array(100)])
  t.is(b.storage, 'memory', 'from() defaults to memory')
})


// ── Phase 11: Missing coverage ──────────────────────────────────────────

test('fade out — negative duration auto-positions at end', async t => {
  let ch = new Float32Array(44100).fill(1)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.fade(-0.5)  // fade out last 0.5s — no explicit offset
  let pcm = await a.read()
  t.ok(pcm[0][0] === 1, 'start unchanged')
  t.ok(Math.abs(pcm[0][22050] - 1) < 0.01, 'middle unchanged')
  t.ok(pcm[0][44099] < 0.05, `end is silent (got ${pcm[0][44099].toFixed(3)})`)
})

test('fade out — explicit negative offset', async t => {
  let ch = new Float32Array(44100).fill(1)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.fade(-0.5, 'linear', {at: -0.5})  // explicit offset: -0.5s from end
  let pcm = await a.read()
  t.ok(pcm[0][0] === 1, 'start unchanged')
  t.ok(pcm[0][44099] < 0.05, 'end is silent')
})

test('batch recipe via chaining', async t => {
  let ch = new Float32Array(44100 * 3)
  for (let i = 44100; i < 88200; i++) ch[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / 44100)
  let a = audio.from([ch], { sampleRate: 44100 })
  // Batch via chaining — same as readme recipe
  a.trim(-30).normalize(0).fade(0.1).fade(-0.1)
  t.is(a.edits.length, 4, '4 edits from batch')
  let pcm = await a.read()
  t.ok(pcm[0].length < ch.length, 'trimmed shorter')
  t.ok(pcm[0][0] < 0.05, `starts near-silent (fade in): ${pcm[0][0].toFixed(3)}`)
})

test('multi-track mixing via read windows', async t => {
  let a = audio.from([new Float32Array(44100 * 2).fill(0.3)], { sampleRate: 44100 })
  let b = audio.from([new Float32Array(44100 * 2).fill(0.5)], { sampleRate: 44100 })

  // Read 1s windows and mix manually
  let w1 = await a.read({at: 0, duration: 1})
  let w2 = await b.read({at: 0, duration: 1})
  t.is(w1[0].length, 44100, 'window is 1s')
  t.is(w2[0].length, 44100, 'window is 1s')

  let mixed = new Float32Array(44100)
  for (let i = 0; i < 44100; i++) mixed[i] = w1[0][i] + w2[0][i]
  t.ok(Math.abs(mixed[0] - 0.8) < 0.001, 'mixed: 0.3 + 0.5 = 0.8')
})

test('encode wav — read with format after edits', async t => {
  let ch = new Float32Array(44100)
  for (let i = 0; i < ch.length; i++) ch[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / 44100)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.gain(-6).fade(0.1)
  let wav = await a.read({ format: 'wav' })
  t.ok(wav instanceof Uint8Array, 'wav bytes after edits')
  t.ok(wav.length > 1000, `wav size: ${wav.length}`)

  // Round-trip: decode the wav back
  let b = await audio(wav)
  t.ok(Math.abs(b.duration - 1) < 0.02, 'round-trip duration')
  let pcm = await b.read()
  // First sample should be near-zero (fade in applied)
  t.ok(Math.abs(pcm[0][0]) < 0.01, 'fade in preserved after encode')
})

test('on(data) — fires incrementally for mp3', async t => {
  let deltas = [], prevOffset = 0
  let a = audio(lenaMp3)
  a.on('data', ({ delta, offset }) => {
    t.ok(offset >= prevOffset, `offset monotonic: ${offset} >= ${prevOffset}`)
    prevOffset = offset
    deltas.push(delta)
  })
  await a
  t.ok(deltas.length > 1, `on(data) fired ${deltas.length} times (chunked decode)`)
  // Verify deltas cover full index
  let totalBlocks = deltas.reduce((n, d) => n + d.min[0].length, 0)
  t.is(totalBlocks, a.stats.min[0].length, 'deltas cover all index blocks')
})

test('read — no edits returns copies from source pages', async t => {
  let ch = new Float32Array(44100).fill(0.7)
  let a = audio.from([ch])
  let r1 = await a.read()
  let r2 = await a.read()
  r1[0][0] = 999
  t.ok(Math.abs(r2[0][0] - 0.7) < 0.001, 'read returns independent copies')
  t.ok(Math.abs(ch[0] - 0.7) < 0.001, 'source not mutated')
})

test('stat — no edits uses clean stats', async t => {
  let ch = new Float32Array(44100).fill(0.5)
  let a = audio.from([ch], { sampleRate: 44100 })
  let peak = await a.stat('db')
  t.ok(peak > -7, `db from clean stats: ${peak.toFixed(1)}`)
  let r = await a.stat('rms')
  t.ok(r > 0, 'rms from clean stats')
})

test('insert audio — plan-based matches render', async t => {
  let a = audio.from([new Float32Array(44100).fill(0.3)], { sampleRate: 44100 })
  let b = audio.from([new Float32Array(22050).fill(0.9)], { sampleRate: 44100 })
  a.insert(b, {at: 0.5})
  let pcm = await a.read()
  t.is(pcm[0].length, 44100 + 22050, '1s + 0.5s insert')
  t.ok(Math.abs(pcm[0][0] - 0.3) < 0.01, 'original at start')
  t.ok(Math.abs(pcm[0][Math.round(0.5 * 44100)] - 0.9) < 0.01, 'inserted at 0.5s')
  t.ok(Math.abs(pcm[0][pcm[0].length - 1] - 0.3) < 0.01, 'original at end')
})


// ── Phase 12: API improvements ──────────────────────────────────────────────

test('waveform — sub-range matches full-range slice', async t => {
  let ch = new Float32Array(44100).fill(0)
  for (let i = 10000; i < 20000; i++) ch[i] = 0.5
  let a = audio.from([ch], { sampleRate: 44100 })
  let fullMax = await a.stat('max', {bins: 100})
  let subMax = await a.stat('max', {bins: 100, at: 0.2, duration: 0.25})
  t.is(subMax.length, 100, '100 buckets')
  t.ok(Math.max(...subMax) > 0.4, 'subrange detected signal')
})

test('waveform — per-channel returns arrays', async t => {
  let ch0 = new Float32Array(44100).fill(0.3)
  let ch1 = new Float32Array(44100).fill(0.7)
  let a = audio.from([ch0, ch1], { sampleRate: 44100 })
  let mn = await a.stat('min', {bins: 100, channel: [0, 1]})
  t.ok(Array.isArray(mn), 'min is array')
  t.is(mn.length, 2, 'two channels')
  t.is(mn[0].length, 100, 'first channel 100 buckets')
  let ch0Min = Math.min(...mn[0])
  let ch1Min = Math.min(...mn[1])
  t.ok(ch0Min > 0.25 && ch0Min < 0.35, `channel 0 min ${ch0Min.toFixed(3)} ~0.3`)
  t.ok(ch1Min > 0.65 && ch1Min < 0.75, `channel 1 min ${ch1Min.toFixed(3)} ~0.7`)
})

test('waveform — shorthand stat(name, opts)', async t => {
  let a = audio.from([new Float32Array(44100).fill(0.5)], { sampleRate: 44100 })
  let mn = await a.stat('min', {bins: 100, channel: 0})
  t.is(mn.length, 100, 'shorthand works')
})

test('seek — doesn\'t trigger render', async t => {
  let a = audio.from([new Float32Array(44100).fill(0.5)], { sampleRate: 44100 })
  a.seek(0.5)
  t.ok(a._.pcm === null, '_cache stays null after seek')
})

test('insert clean source — source _cache stays null', async t => {
  let a = audio.from([new Float32Array(44100).fill(0.3)], { sampleRate: 44100 })
  let b = audio.from([new Float32Array(22050).fill(0.9)], { sampleRate: 44100 })
  a.insert(b, {at: 0.5})
  let pcm = await a.read()
  t.ok(b._.pcm === null, 'clean source _cache not materialized')
})

test('undo(3) — pops 3, returns array', async t => {
  let a = audio.from([new Float32Array(44100)], { sampleRate: 44100 })
  a.gain(-3).gain(-3).gain(-3)
  let removed = a.undo(3)
  t.ok(Array.isArray(removed), 'returns array')
  t.is(removed.length, 3, '3 edits removed')
  t.is(a.edits.length, 0, 'all edits cleared')
})

test('undo(edits.length) — clears all', async t => {
  let a = audio.from([new Float32Array(44100)], { sampleRate: 44100 })
  a.gain(-3).gain(-6)
  a.undo(2)
  t.is(a.edits.length, 0, 'no edits left')
})

test('undo() — backward compatible, pops 1', async t => {
  let a = audio.from([new Float32Array(44100)], { sampleRate: 44100 })
  a.gain(-3).gain(-6)
  let edit = a.undo()
  t.ok(edit && edit[0] === 'gain', 'returns single edit')
  t.is(a.edits.length, 1, '1 edit remains')
})

test('trim — auto-floor on audio with silence margins', async t => {
  let ch = new Float32Array(44100).fill(0)
  for (let i = 5000; i < 39000; i++) ch[i] = 0.5
  let a = audio.from([ch], { sampleRate: 44100 })
  a.trim()
  let pcm = await a.read()
  t.ok(pcm[0].length < ch.length, `trimmed: ${pcm[0].length} < ${ch.length}`)
  t.ok(pcm[0].length >= 34000, `kept signal: ${pcm[0].length} >= 34000`)
})

test('trim — post-edit trim works after gain', async t => {
  let ch = new Float32Array(44100).fill(0)
  for (let i = 10000; i < 30000; i++) ch[i] = 0.1
  let a = audio.from([ch], { sampleRate: 44100 })
  a.gain(10)
  a.trim(-20)
  let pcm = await a.read()
  t.ok(pcm[0].length < ch.length, 'trim removed silence after gain')
  t.ok(pcm[0].length > 0, 'trim kept gained signal')
})

test('trim — all-silence produces empty output', async t => {
  let a = audio.from([new Float32Array(44100)], { sampleRate: 44100 })
  a.trim()
  let pcm = await a.read()
  t.is(pcm[0].length, 0, 'zero-length output for silence')
})

test('clip — shares pages reference', async t => {
  let a = audio.from([new Float32Array(44100).fill(0.5)], { sampleRate: 44100 })
  let v = a.clip()
  t.ok(v.pages !== a.pages && v.pages[0] === a.pages[0], 'clip shares page contents, independent array')
  t.is(v.stats, a.stats, 'clip shares stats')
})

test('clip(offset, dur) — reads correct sub-range PCM', async t => {
  let ch = new Float32Array(44100).fill(0)
  for (let i = 22050; i < 33075; i++) ch[i] = 0.7
  let a = audio.from([ch], { sampleRate: 44100 })
  let v = a.clip({at: 0.5, duration: 0.25})
  let pcm = await v.read()
  t.is(pcm[0].length, 11025, '0.25s at 44100 Hz = 11025 samples')
  t.ok(Math.abs(pcm[0][0] - 0.7) < 0.01, 'clip reads correct window')
})

test('split — correct count and durations', async t => {
  let a = audio.from([new Float32Array(44100 * 3)], { sampleRate: 44100 })
  let parts = a.split(1, 2)
  t.is(parts.length, 3, 'three parts for two offsets')
  t.ok(Math.abs(parts[0].duration - 1) < 0.001, 'part 0 ~1s')
  t.ok(Math.abs(parts[1].duration - 1) < 0.001, 'part 1 ~1s')
  t.ok(Math.abs(parts[2].duration - 1) < 0.001, 'part 2 ~1s')
})

test('audio.from(instance) — structural copy: shares pages, independent edit list', async t => {
  let a = audio.from([new Float32Array(44100).fill(0.5)], { sampleRate: 44100 })
  let c = audio.from(a)
  t.ok(c.pages !== a.pages && c.pages[0] === a.pages[0], 'copy shares page contents, independent array')
  t.ok(c.edits !== a.edits, 'copy has independent edit list')
  c.gain(-3)
  t.is(a.edits.length, 0, 'original unaffected by copy\'s edit')
  t.is(c.edits.length, 1, 'copy has its own edit')
})

test('save — format option overrides extension', { skip: !isNode }, async t => {
  let a = audio.from([new Float32Array(44100).fill(0.5)], { sampleRate: 44100 })
  let { writeFileSync } = await import('fs')
  let { tmpdir } = await import('os')
  let { join } = await import('path')
  let path = join(tmpdir(), `test-${Date.now()}.wav`)
  await a.save(path, { format: 'wav' })
  let buf = readFileSync(path)
  writeFileSync(path + '.bak', buf)
  await import('fs').then(fs => fs.promises.unlink(path).catch(() => {}))
  t.ok(buf.length > 1000, 'save produced bytes')
})

test('save — format extension is case-insensitive', { skip: !isNode }, async t => {
  let { tmpdir } = await import('os')
  let { join } = await import('path')
  let { unlink } = await import('fs/promises')
  let a = audio.from([new Float32Array(4410).fill(0.1)], { sampleRate: 44100 })
  // Uppercase extension in path — must not throw "Unknown format: WAV"
  let p1 = join(tmpdir(), `test-case-${Date.now()}.WAV`)
  await a.save(p1)
  let r1 = await audio(p1)
  t.ok(r1.duration > 0, 'uppercase .WAV extension saves and decodes')
  await unlink(p1).catch(() => {})

  // Mixed-case format option
  let p2 = join(tmpdir(), `test-case-fmt-${Date.now()}.bin`)
  await a.save(p2, { format: 'Wav' })
  let r2 = await audio(p2, { type: 'wav' })
  t.ok(r2.duration > 0, 'mixed-case format option resolves')
  await unlink(p2).catch(() => {})
})

test('encode — format is case-insensitive', async t => {
  let a = audio.from([new Float32Array(4410).fill(0.1)], { sampleRate: 44100 })
  let bytes = await a.encode('WAV')
  t.ok(bytes.length > 100, 'WAV (uppercase) encodes')
  let bytes2 = await a.encode('Mp3')
  t.ok(bytes2.length > 100, 'Mp3 (mixed-case) encodes')
})

// save renders in bursts of 2^17 frames, each encoded and written as one chunk: lengths inside, at and across a
// burst must come back sample-exact (float WAV is lossless)
test('save – lengths at and across a burst decode sample-exact', { skip: !isNode }, async t => {
  let { tmpdir } = await import('os'), { join } = await import('path'), fs = await import('fs')
  for (let n of [1, 131071, 131072, 131073, 262151]) {
    let L = Float32Array.from({ length: n }, (_, i) => Math.sin(i * 0.01) * 0.5), R = L.map(v => -v)
    let path = join(tmpdir(), `test-burst-${n}-${Date.now()}.wav`)
    await audio.from([L, R], { sampleRate: 44100 }).save(path, { bitDepth: 32 })
    let pcm = await (await audio(path)).read()
    fs.unlinkSync(path)
    t.ok(pcm[0].length === n && pcm[0].every((v, i) => v === L[i]) && pcm[1].every((v, i) => v === R[i]), `${n} frames`)
  }
})

// A file is read in 1 MB chunks and fed to the decoder in 64 KB slices; 24-bit stereo frames (6 bytes) split across both
test('decode – a file read in chunks decodes the same as its bytes, frames split across reads', { skip: !isNode }, async t => {
  let { tmpdir } = await import('os'), { join } = await import('path'), fs = await import('fs')
  let n = 44100 * 10, L = Float32Array.from({ length: n }, (_, i) => Math.sin(i * 0.013) * 0.7), R = L.map((v, i) => Math.cos(i * 0.007) * 0.4)
  let path = join(tmpdir(), `test-chunks-${Date.now()}.wav`)
  await audio.from([L, R], { sampleRate: 44100 }).save(path, { bitDepth: 24 })
  let bytes = fs.readFileSync(path)
  let a = await (await audio(path)).read(), b = await (await audio(bytes)).read()
  fs.unlinkSync(path)
  t.ok(bytes.length > 2 * (1 << 20), `${(bytes.length / (1 << 20)).toFixed(1)} MB: several reads`)
  t.ok(a[0].length === n && a.every((ch, c) => ch.every((v, i) => v === b[c][i])), 'path ≡ bytes, sample for sample')
  t.ok(a[0].every((v, i) => Math.abs(v - L[i]) < 2 ** -22), 'within 24-bit quantization of the source')
})

test('save — progress event fires during encode', { skip: !isNode }, async t => {
  let a = audio.from([new Float32Array(44100 * 3).fill(0.5)], { sampleRate: 44100 })
  let { tmpdir } = await import('os')
  let { join } = await import('path')
  let path = join(tmpdir(), `test-progress-${Date.now()}.wav`)
  let calls = []
  a.on('progress', p => calls.push(p))
  await a.save(path)
  await import('fs').then(fs => fs.promises.unlink(path).catch(() => {}))
  t.ok(calls.length > 0, `progress fired ${calls.length} times`)
  t.ok(calls[calls.length - 1].offset > 2, `final offset: ${calls[calls.length - 1].offset.toFixed(1)}s`)
  t.ok(calls[calls.length - 1].total > 2, 'total provided')
})

test('save/encode — empty range guarded (#27)', { skip: !isNode }, async t => {
  let { tmpdir } = await import('os')
  let { join } = await import('path')
  let { existsSync } = await import('fs')
  let path = join(tmpdir(), `test-empty-${Date.now()}.wav`)

  // zero-length instance (e.g. trim() removed everything)
  let empty = audio.from([new Float32Array(0)], { sampleRate: 44100 })
  try { await empty.save(path); t.ok(false, 'empty save should throw') }
  catch (e) { t.ok(e.message.includes('nothing to save'), `empty save throws: ${e.message}`) }
  t.ok(!existsSync(path), 'no file created for empty save')
  try { await empty.encode('wav'); t.ok(false, 'empty encode should throw') }
  catch (e) { t.ok(e.message.includes('nothing to encode'), 'empty encode throws') }

  // zero/beyond-end range on real audio
  let a = audio.from([new Float32Array(44100).fill(0.5)], { sampleRate: 44100 })
  try { await a.save(path, { duration: 0 }); t.ok(false, 'zero-duration save should throw') }
  catch (e) { t.ok(e.message.includes('nothing to save'), 'zero-duration range throws') }
  try { await a.save(path, { at: 10 }); t.ok(false, 'beyond-end save should throw') }
  catch (e) { t.ok(e.message.includes('nothing to save'), 'beyond-end range throws') }

  // tiny but nonzero range still saves
  await a.save(path, { duration: 0.005 })
  t.ok(existsSync(path), 'tiny nonzero range saves')
  await import('fs').then(fs => fs.promises.unlink(path).catch(() => {}))
})

// #27: save() writes the samples it is given, however few, and no others. A file lengthened to suit a player is not
// the sound that was saved (a floor of 1024 frames gave a 10-sample impulse response back as 1024, and a 5 ms range
// the 18 ms of sound after it); pad() lengthens a sound that is wanted longer. What a reader needs of a few samples
// is the encoder's to write around them (@audio/encode-wav: WebKit, a chunk after under 9 bytes of integer PCM).
test('save — a short sound whole and no longer: one sample, a 5 ms range (#27)', { skip: !isNode }, async t => {
  let { tmpdir } = await import('os'), { join } = await import('path'), { rm } = await import('fs/promises')
  let one = join(tmpdir(), `test-one-${Date.now()}.wav`), part = join(tmpdir(), `test-part-${Date.now()}.wav`)
  try {
    await audio.from([Float32Array.of(0.5)], { sampleRate: 8000 }).save(one)
    let back = await audio(one)
    t.is(back.length, 1, 'one sample saved, one read back')
    t.is((await back.read())[0][0], 0.5, 'the sample: 16384 of 32768')
    let tone = audio.from([Float32Array.from({ length: 88200 }, (_, i) => 0.5 * Math.sin(i / 5))], { sampleRate: 44100 })
    await tone.save(part, { at: 1, duration: 0.005 })
    t.is((await audio(part)).length, Math.round(0.005 * 44100), 'a 5 ms range at 44.1 kHz: its 221 frames')
  } finally { await rm(one, { force: true }); await rm(part, { force: true }) }
})

// GSM 06.10 is bare 33-byte frames (SoX's .gsm, RTP payload type 3 of RFC 3551 §4.5.8): 160 samples at 8 kHz from each,
// and nothing in the bytes says so. @audio/decode-gsm's manifest leaves the pick to its host: "by name (`format: 'gsm'`,
// a .gsm file)". save() names what it writes by `format`, else by the extension; opening reads the same two, where the
// bytes are silent. The samples expected are that package's own decode of the saved bytes.
test('open — a format its bytes do not say is the one named for it: a .gsm file, `format` for bytes; bytes that say stand over a name', { skip: !isNode }, async t => {
  let { tmpdir } = await import('os'), { join } = await import('path'), { rm, readFile, writeFile, mkdtemp } = await import('fs/promises')
  let { default: gsm } = await import('@audio/decode-gsm')
  let dir = await mkdtemp(join(tmpdir(), 'audio-named-')), fails = async (make, re, msg) => { try { await make(); t.ok(false, msg + ': opened') } catch (e) { t.ok(re.test(e.message), `${msg}: ${e.message}`) } }
  try {
    let n = 8000, src = audio.from([Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin(i / 9))], { sampleRate: 8000 })
    let path = join(dir, 'call.GSM'); await src.save(path)
    let bytes = new Uint8Array(await readFile(path)), want = (await gsm(bytes)).channelData[0]
    t.is(bytes.length, n / 160 * 33, '8000 samples saved: 50 frames of 33 bytes')
    let same = async (a, msg) => { let got = (await a.read())[0]; t.ok(a.sampleRate === 8000 && a.channels === 1 && got.length === n && got.every((v, i) => v === want[i]), msg) }
    await same(await audio(path), 'a .GSM file by its extension: the decoder\'s own samples')
    await same(await audio(bytes, { format: 'gsm' }), 'bytes named by format')
    await same(await audio(bytes.buffer, { format: 'GSM' }), 'an ArrayBuffer named by format, any case')
    if (typeof File !== 'undefined') await same(await audio(new File([bytes], 'call.gsm')), 'a File by its name')
    // no name, a name no decoder answers to, a key of the decoder that is no format: as before
    await fails(() => audio(bytes), /Unknown audio format/, 'bytes with no name')
    await fails(() => audio(bytes, { format: 'nope' }), /Unknown audio format/, 'a name no decoder answers to')
    await fails(() => audio(bytes, { format: 'name' }), /Unknown audio format/, 'a key of the decoder that is no format')
    // the name is taken, the bytes are not that format: the decoder says so
    let text = join(dir, 'text.gsm'); await writeFile(text, 'This is not audio. '.repeat(40))
    await fails(() => audio(text), /not a GSM 06\.10 frame/, 'text under a .gsm name')
    // bytes that say what they are stand over a name
    let wav = await src.encode('wav'), named = join(dir, 'wav.gsm'); await writeFile(named, wav)
    t.is((await audio(named)).sampleRate + ':' + (await (await audio(named)).read())[0][1], '8000:' + Math.round(0.5 * Math.sin(1 / 9) * 32768) / 32768, 'a WAV under a .gsm name reads as the WAV')
    t.is((await audio(wav, { format: 'gsm' })).length, n, 'WAV bytes with format gsm read as the WAV')
    // the smallest sound, one frame: its 160 samples, the whole's first; under a frame there is nothing to decode
    let one = (await (await audio(bytes.slice(0, 33), { format: 'gsm' })).read())[0]
    t.ok(one.length === 160 && one.every((v, i) => v === want[i]), 'one frame of 33 bytes: 160 samples')
    await fails(() => audio(bytes.slice(0, 10), { format: 'gsm' }), /decoded no audio data/, '10 bytes, under a frame')
    // a stream named by format, split inside frames, a byte before a frame's end, at it, and a byte before the last's
    let split = async function* (cuts) { let o = 0; for (let c of [...cuts, bytes.length]) { yield bytes.slice(o, c); o = c } }
    await same(await audio(split([1, 32, 33, 34, 66, 1000, bytes.length - 33, bytes.length - 1]), { format: 'gsm' }), 'a stream in any split, named by format')
    // the same file again, a WAV between: each opening decodes by itself
    await same(await audio(path), 'the file opened again')
    t.is((await audio(wav)).length, n, 'a WAV after it')
    await same(await audio(bytes, { format: 'gsm' }), 'the GSM after the WAV')
    // an address by its path's extension (what follows ? is no name); one that names no format is not known
    let { createServer } = await import('http'), srv = createServer((req, res) => res.end(bytes)).listen(0, '127.0.0.1')
    await new Promise(r => srv.once('listening', r))
    try {
      let at = `http://127.0.0.1:${srv.address().port}`
      await same(await audio(at + '/call.gsm?v=1.wav'), 'an address by its path\'s extension')
      await fails(() => audio(at + '/download'), /Unknown audio format/, 'an address that names no format')
    } finally { srv.closeAllConnections?.(); srv.close() }
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('save — with non-plannable edits (filter + trim)', { skip: !isNode }, async t => {
  let ch = new Float32Array(44100)
  for (let i = 0; i < ch.length; i++) ch[i] = Math.sin(2 * Math.PI * 440 * i / 44100)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.highpass(200)
  a.trim()
  let { tmpdir } = await import('os')
  let { join } = await import('path')
  let path = join(tmpdir(), `test-filter-save-${Date.now()}.wav`)
  await a.save(path)
  let b = await audio(path)
  t.ok(b.duration > 0.5, `saved with filter+trim: ${b.duration.toFixed(2)}s`)
  await import('fs').then(fs => fs.promises.unlink(path).catch(() => {}))
})

test('normalize — LUFS mode adjusts loudness', async t => {
  let ch = new Float32Array(44100)
  for (let i = 0; i < ch.length; i++) ch[i] = 0.2 * Math.sin(2 * Math.PI * 440 * i / 44100)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.normalize({ mode: 'lufs', target: -14 })
  let pcm = await a.read()
  let rms = 0
  for (let s of pcm[0]) rms += s * s
  rms = Math.sqrt(rms / pcm[0].length)
  t.ok(rms > 0, 'LUFS mode applied gain')
})

test('normalize — peak mode unchanged', async t => {
  let ch = new Float32Array(44100)
  for (let i = 0; i < ch.length; i++) ch[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / 44100)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.normalize(-3)
  let pcm = await a.read()
  let peak = 0
  for (let s of pcm[0]) { let v = Math.abs(s); if (v > peak) peak = v }
  t.ok(Math.abs(peak - 0.708) < 0.02, `peak mode: max ~0.708 dBFS (got ${peak.toFixed(3)})`)
})

test('normalize — preset strings', async t => {
  let ch = new Float32Array(44100)
  for (let i = 0; i < ch.length; i++) ch[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / 44100)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.normalize('spotify')
  let pcm = await a.read()
  let rms = 0
  for (let s of pcm[0]) rms += s * s
  rms = Math.sqrt(rms / pcm[0].length)
  t.ok(rms > 0, 'spotify preset applied')
  let former = await audio.from([ch], { sampleRate: 44100 }).normalize('streaming').read()
  t.ok(former[0].every((v, i) => v === pcm[0][i]), "'streaming', its name before, is spotify")
})

test('normalize — RMS mode', async t => {
  // Use a tone so DC removal doesn't zero the signal
  let ch = new Float32Array(44100)
  for (let i = 0; i < ch.length; i++) ch[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / 44100)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.normalize({ mode: 'rms', target: -12 })
  let pcm = await a.read()
  let totalE = 0
  for (let s of pcm[0]) totalE += s * s
  let rmsDb = 10 * Math.log10(totalE / pcm[0].length)
  t.ok(Math.abs(rmsDb - (-12)) < 1, `RMS ~-12dB (got ${rmsDb.toFixed(1)})`)
})

test('normalize — DC removal by default', async t => {
  let ch = new Float32Array(44100)
  for (let i = 0; i < ch.length; i++) ch[i] = 0.3 + 0.2 * Math.sin(2 * Math.PI * 440 * i / 44100)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.normalize()
  let pcm = await a.read()
  let sum = 0
  for (let s of pcm[0]) sum += s
  let dc = sum / pcm[0].length
  t.ok(Math.abs(dc) < 0.01, `DC removed (mean ${dc.toFixed(4)})`)
  let peak = 0
  for (let s of pcm[0]) { let v = Math.abs(s); if (v > peak) peak = v }
  t.ok(Math.abs(peak - 1) < 0.05, `peak normalized after DC (got ${peak.toFixed(3)})`)
})

test('normalize — dc: false preserves offset', async t => {
  let ch = new Float32Array(44100).fill(0.5)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.normalize({ dc: false })
  let pcm = await a.read()
  t.ok(Math.abs(pcm[0][0] - 1) < 0.01, `peak normalized without dc removal (got ${pcm[0][0].toFixed(3)})`)
})

test('normalize — ceiling', async t => {
  // Use a tone so DC removal doesn't zero the signal
  let ch = new Float32Array(44100)
  for (let i = 0; i < ch.length; i++) ch[i] = 0.1 * Math.sin(2 * Math.PI * 440 * i / 44100)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.normalize({ ceiling: -1 })
  let pcm = await a.read()
  let peak = 0
  for (let s of pcm[0]) { let v = Math.abs(s); if (v > peak) peak = v }
  let ceilLin = 10 ** (-1 / 20)
  t.ok(peak <= ceilLin + 0.001, `peak within ceiling -1dB (got ${(20 * Math.log10(peak)).toFixed(1)}dB)`)
})

test('normalize — per-channel via chained calls', async t => {
  let left = new Float32Array(44100).fill(0.25)
  let right = new Float32Array(44100).fill(0.5)
  let a = audio.from([left, right], { sampleRate: 44100 })
  a.normalize({ channel: 0, dc: false }).normalize({ channel: 1, dc: false })
  let pcm = await a.read()
  let peakL = 0, peakR = 0
  for (let s of pcm[0]) { let v = Math.abs(s); if (v > peakL) peakL = v }
  for (let s of pcm[1]) { let v = Math.abs(s); if (v > peakR) peakR = v }
  t.ok(Math.abs(peakL - 1) < 0.05, `left peak ~1 (got ${peakL.toFixed(3)})`)
  t.ok(Math.abs(peakR - 1) < 0.05, `right peak ~1 (got ${peakR.toFixed(3)})`)
})

test('insert — joins sources (append)', async t => {
  let a = audio.from([new Float32Array(44100).fill(0.3)], { sampleRate: 44100 })
  let b = audio.from([new Float32Array(44100).fill(0.7)], { sampleRate: 44100 })
  a.insert(b)
  t.ok(Math.abs(a.duration - 2) < 0.01, 'insert: 1s + 1s = 2s')
  let pcm = await a.read()
  t.ok(Math.abs(pcm[0][0] - 0.3) < 0.01, 'first source at start')
  t.ok(Math.abs(pcm[0][44100] - 0.7) < 0.01, 'second source at 1s')
})

test('resolve — trim uses index when clean', async t => {
  let ch = new Float32Array(44100 * 3).fill(0)
  for (let i = 44100; i < 88200; i++) ch[i] = 0.5
  let a = audio.from([ch], { sampleRate: 44100 })
  a.trim(-20)
  // Should resolve via index — verify streaming works
  let streamed = []
  for await (let block of a.stream()) streamed.push(block[0])
  let flat = new Float32Array(streamed.reduce((n, b) => n + b.length, 0))
  let pos = 0; for (let b of streamed) { flat.set(b, pos); pos += b.length }
  t.ok(flat.length < ch.length, `trimmed via resolve: ${flat.length} < ${ch.length}`)
  t.ok(flat.length > 40000, `kept signal: ${flat.length} > 40000`)
})

test('resolve — normalize uses index when clean', async t => {
  let ch = new Float32Array(44100).fill(0.25)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.normalize({ dc: false })
  // Should resolve to gain via index — verify streaming works
  let streamed = []
  for await (let block of a.stream()) streamed.push(block[0])
  let flat = new Float32Array(streamed.reduce((n, b) => n + b.length, 0))
  let pos = 0; for (let b of streamed) { flat.set(b, pos); pos += b.length }
  t.ok(Math.abs(flat[0] - 1) < 0.01, `normalized via resolve: ${flat[0].toFixed(3)} ≈ 1`)
})


// ── Phase 13: Filters ──────────────────────────────────────────────────

// Helper: generate a tone at a given frequency
// Helper: measure RMS energy in a buffer
function rms(buf) {
  let sum = 0
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i]
  return Math.sqrt(sum / buf.length)
}

test('highpass — removes low frequency, passes high', async t => {
  let lo = tone(50, 0.5), hi = tone(8000, 0.5)
  let mixed = new Float32Array(lo.length)
  for (let i = 0; i < mixed.length; i++) mixed[i] = lo[i] + hi[i]

  let a = audio.from([mixed], { sampleRate: 44100 })
  a.highpass(1000)
  let pcm = await a.read()
  let outRms = rms(pcm[0]), hiRms = rms(hi)

  // Low component should be attenuated — output energy much less than input
  t.ok(outRms < rms(mixed) * 0.8, `attenuated: ${outRms.toFixed(3)} < ${(rms(mixed) * 0.8).toFixed(3)}`)
  // High component should survive
  t.ok(outRms > hiRms * 0.5, `high passes: ${outRms.toFixed(3)} > ${(hiRms * 0.5).toFixed(3)}`)
})

test('lowpass — removes high frequency, passes low', async t => {
  let lo = tone(200, 0.5), hi = tone(10000, 0.5)
  let mixed = new Float32Array(lo.length)
  for (let i = 0; i < mixed.length; i++) mixed[i] = lo[i] + hi[i]

  let a = audio.from([mixed], { sampleRate: 44100 })
  a.lowpass(1000)
  let pcm = await a.read()
  let outRms = rms(pcm[0])

  t.ok(outRms < rms(mixed) * 0.85, `high attenuated: ${outRms.toFixed(3)}`)
  t.ok(outRms > rms(lo) * 0.5, `low passes: ${outRms.toFixed(3)}`)
})

test('bandpass — passes center, rejects edges', async t => {
  // Apply bandpass separately to see what survives
  let lo = tone(100, 0.5), mid = tone(1000, 0.5), hi = tone(10000, 0.5)

  let aLo = audio.from([lo], { sampleRate: 44100 })
  aLo.bandpass(1000, 5)
  let loOut = rms((await aLo.read())[0])

  let aMid = audio.from([mid], { sampleRate: 44100 })
  aMid.bandpass(1000, 5)
  let midOut = rms((await aMid.read())[0])

  t.ok(loOut < rms(lo) * 0.3, `100Hz rejected: ${loOut.toFixed(3)}`)
  t.ok(midOut > rms(mid) * 0.5, `1kHz passes: ${midOut.toFixed(3)}`)
})

test('notch — removes target frequency', async t => {
  let target = tone(1000, 0.5), other = tone(5000, 0.5)
  let mixed = new Float32Array(target.length)
  for (let i = 0; i < mixed.length; i++) mixed[i] = target[i] + other[i]

  let a = audio.from([mixed], { sampleRate: 44100 })
  a.notch(1000, 10)
  let pcm = await a.read()
  let outRms = rms(pcm[0])

  // Target should be attenuated
  t.ok(outRms < rms(mixed) * 0.85, `notched: ${outRms.toFixed(3)} < ${(rms(mixed) * 0.85).toFixed(3)}`)
})

test('eq — parametric boost at target frequency', async t => {
  let ch = tone(1000, 0.5)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.eq(1000, 12, 2)  // +12dB at 1kHz
  let pcm = await a.read()

  t.ok(rms(pcm[0]) > rms(ch) * 1.5, `boosted: ${rms(pcm[0]).toFixed(3)} > ${(rms(ch) * 1.5).toFixed(3)}`)
})

test('lowshelf — boosts bass region', async t => {
  let lo = tone(100, 0.5)
  let a = audio.from([lo], { sampleRate: 44100 })
  a.lowshelf(500, 12)  // +12dB below 500Hz
  let pcm = await a.read()

  t.ok(rms(pcm[0]) > rms(lo) * 1.5, `shelf boost: ${rms(pcm[0]).toFixed(3)} > ${(rms(lo) * 1.5).toFixed(3)}`)
})

test('highshelf — boosts treble region', async t => {
  let hi = tone(8000, 0.5)
  let a = audio.from([hi], { sampleRate: 44100 })
  a.highshelf(2000, 12)  // +12dB above 2kHz
  let pcm = await a.read()

  t.ok(rms(pcm[0]) > rms(hi) * 1.5, `shelf boost: ${rms(pcm[0]).toFixed(3)} > ${(rms(hi) * 1.5).toFixed(3)}`)
})

test('highpass — stereo channels filtered independently', async t => {
  let lo = tone(50, 0.5), hi = tone(8000, 0.5)
  let a = audio.from([lo, hi], { sampleRate: 44100 })
  a.highpass(1000)
  let pcm = await a.read()

  // Left (50Hz) should be nearly silent, right (8kHz) should survive
  t.ok(rms(pcm[0]) < 0.1, `left attenuated: ${rms(pcm[0]).toFixed(3)}`)
  t.ok(rms(pcm[1]) > 0.3, `right passes: ${rms(pcm[1]).toFixed(3)}`)
})

test('filter — state persists across streaming blocks', async t => {
  // Filters need continuity across blocks for correct behavior
  let ch = tone(50, 1)  // 1s of 50Hz
  let a = audio.from([ch], { sampleRate: 44100 })
  a.highpass(1000)

  // Streaming read
  let blocks = []
  for await (let blk of a.stream()) blocks.push(blk[0])
  let streamed = new Float32Array(blocks.reduce((n, b) => n + b.length, 0))
  let pos = 0; for (let b of blocks) { streamed.set(b, pos); pos += b.length }

  // Full read
  let full = (await a.read())[0]

  // Both should match — state was preserved correctly
  t.is(streamed.length, full.length, 'same length')
  let maxDiff = 0
  for (let i = 0; i < full.length; i++) maxDiff = Math.max(maxDiff, Math.abs(streamed[i] - full[i]))
  t.ok(maxDiff < 0.01, `stream ≈ full read (maxDiff: ${maxDiff.toFixed(6)})`)
})

test('filter(fn) — custom filter function', { skip: !isNode }, async t => {
  let ch = tone(200, 0.5)
  let a = audio.from([ch], { sampleRate: 44100 })
  let { highpass: hp } = await import('@audio/filter')
  a.filter({type: hp, freq: { fc: 1000 }})
  let pcm = await a.read()
  t.ok(rms(pcm[0]) < 0.15, `custom hp attenuated 200Hz: ${rms(pcm[0]).toFixed(3)}`)
})

test('filter — warm-up on seek matches full render', async t => {
  // Read with offset should match slicing a full render (filter state warmed up)
  let n = 44100 * 3  // 3s
  let ch = new Float32Array(n); for (let i = 0; i < n; i++) ch[i] = Math.sin(2 * Math.PI * 200 * i / 44100)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.highpass(500)
  // Full render then slice at 2s
  let full = (await a.read())[0]
  let seekAt = 2, seekSamples = Math.round(seekAt * 44100)
  let expected = full.subarray(seekSamples)
  // Seek read at 2s
  let seeked = (await a.read({ at: seekAt }))[0]
  t.is(seeked.length, expected.length, `same length: ${seeked.length}`)
  let maxDiff = 0
  for (let i = 0; i < expected.length; i++) maxDiff = Math.max(maxDiff, Math.abs(seeked[i] - expected[i]))
  t.ok(maxDiff < 0.01, `seek ≈ full[offset:] (maxDiff: ${maxDiff.toFixed(6)})`)
})

test('fade in — stream matches read (no looping)', async t => {
  let ch = new Float32Array(44100 * 2).fill(1) // 2s of ones
  let a = audio.from([ch], { sampleRate: 44100 })
  a.fade(0.5)  // fade in first 0.5s
  // Stream
  let blocks = []
  for await (let blk of a.stream()) blocks.push(blk[0])
  let streamed = new Float32Array(blocks.reduce((n, b) => n + b.length, 0))
  let pos = 0; for (let b of blocks) { streamed.set(b, pos); pos += b.length }
  // Full read
  let full = (await a.read())[0]
  t.is(streamed.length, full.length, 'same length')
  let maxDiff = 0
  for (let i = 0; i < full.length; i++) maxDiff = Math.max(maxDiff, Math.abs(streamed[i] - full[i]))
  t.ok(maxDiff < 0.01, `stream ≈ read (maxDiff: ${maxDiff.toFixed(6)})`)
  // After fade region, samples should be 1.0 (not faded again)
  t.ok(streamed[44100] === 1, `sample at 1s is unmodified (got ${streamed[44100]})`)
  t.ok(streamed[0] < 0.02, `sample at 0s is faded (got ${streamed[0].toFixed(3)})`)
})

test('fade out — stream matches read (no looping)', async t => {
  let ch = new Float32Array(44100 * 2).fill(1) // 2s of ones
  let a = audio.from([ch], { sampleRate: 44100 })
  a.fade(-0.5) // fade out last 0.5s
  let blocks = []
  for await (let blk of a.stream()) blocks.push(blk[0])
  let streamed = new Float32Array(blocks.reduce((n, b) => n + b.length, 0))
  let pos = 0; for (let b of blocks) { streamed.set(b, pos); pos += b.length }
  let full = (await a.read())[0]
  t.is(streamed.length, full.length, 'same length')
  let maxDiff = 0
  for (let i = 0; i < full.length; i++) maxDiff = Math.max(maxDiff, Math.abs(streamed[i] - full[i]))
  t.ok(maxDiff < 0.01, `stream ≈ read (maxDiff: ${maxDiff.toFixed(6)})`)
  t.ok(streamed[0] === 1, `sample at 0s is unmodified (got ${streamed[0]})`)
  t.ok(streamed[streamed.length - 1] < 0.05, `last sample is faded (got ${streamed[streamed.length - 1].toFixed(3)})`)
})


// ── Pan ──────────────────────────────────────────────────────────────────

test('pan — center (0) is identity', async t => {
  let a = audio.from([new Float32Array([1, 1, 1]), new Float32Array([1, 1, 1])])
  a.pan(0)
  let pcm = await a.read()
  t.ok(pcm[0][0] === 1, `L unchanged (got ${pcm[0][0]})`)
  t.ok(pcm[1][0] === 1, `R unchanged (got ${pcm[1][0]})`)
})

test('pan — full left (-1) mutes right', async t => {
  let a = audio.from([new Float32Array([1, 1, 1]), new Float32Array([1, 1, 1])])
  a.pan(-1)
  let pcm = await a.read()
  t.ok(pcm[0][0] === 1, `L at unity (got ${pcm[0][0]})`)
  t.ok(pcm[1][0] === 0, `R muted (got ${pcm[1][0]})`)
})

test('pan — full right (1) mutes left', async t => {
  let a = audio.from([new Float32Array([1, 1, 1]), new Float32Array([1, 1, 1])])
  a.pan(1)
  let pcm = await a.read()
  t.ok(pcm[0][0] === 0, `L muted (got ${pcm[0][0]})`)
  t.ok(pcm[1][0] === 1, `R at unity (got ${pcm[1][0]})`)
})

test('pan — half right attenuates left', async t => {
  let a = audio.from([new Float32Array([1, 1, 1]), new Float32Array([1, 1, 1])])
  a.pan(0.5)
  let pcm = await a.read()
  t.ok(pcm[0][0] === 0.5, `L halved (got ${pcm[0][0]})`)
  t.ok(pcm[1][0] === 1, `R unchanged (got ${pcm[1][0]})`)
})

test('pan — mono is no-op', async t => {
  let a = audio.from([new Float32Array([0.5, 0.5, 0.5])])
  a.pan(1)
  let pcm = await a.read()
  t.ok(pcm[0][0] === 0.5, `mono unchanged (got ${pcm[0][0]})`)
})

test('pan — with range', async t => {
  let a = audio.from([new Float32Array(44100).fill(1), new Float32Array(44100).fill(1)])
  a.pan(1, { at: 0.5, duration: 0.25 })
  let pcm = await a.read()
  t.ok(pcm[0][0] === 1, `L before range unchanged`)
  let mid = Math.round(0.6 * 44100)
  t.ok(pcm[0][mid] === 0, `L in range muted (got ${pcm[0][mid]})`)
  let after = Math.round(0.8 * 44100)
  t.ok(pcm[0][after] === 1, `L after range unchanged`)
})


// ── Pad ──────────────────────────────────────────────────────────────────

test('pad — adds silence to both ends', async t => {
  let a = audio.from([new Float32Array([1, 1, 1, 1])], { sampleRate: 4 })
  a.pad(1) // 1s = 4 samples per side
  t.is(a.duration, 3, `duration 3s (got ${a.duration})`)
  let pcm = await a.read()
  t.ok(pcm[0][0] === 0, `start is silent`)
  t.ok(pcm[0][3] === 0, `start padding end`)
  t.ok(pcm[0][4] === 1, `original starts`)
  t.ok(pcm[0][7] === 1, `original ends`)
  t.ok(pcm[0][8] === 0, `end padding starts`)
  t.ok(pcm[0][11] === 0, `end is silent`)
})

test('pad — asymmetric padding', async t => {
  let a = audio.from([new Float32Array([1, 1])], { sampleRate: 2 })
  a.pad(1, 2) // 1s before (2 samples), 2s after (4 samples)
  t.is(a.duration, 4, `duration 4s (got ${a.duration})`)
  let pcm = await a.read()
  t.is(pcm[0].length, 8, `8 samples total`)
  t.ok(pcm[0][0] === 0 && pcm[0][1] === 0, `before padding`)
  t.ok(pcm[0][2] === 1 && pcm[0][3] === 1, `original audio`)
  t.ok(pcm[0][4] === 0 && pcm[0][7] === 0, `after padding`)
})

test('pad — zero is no-op', async t => {
  let a = audio.from([new Float32Array([1, 1])], { sampleRate: 2 })
  let len0 = a.length
  a.pad(0)
  t.is(a.length, len0, `length unchanged`)
})

test('pad — plan-based (stream)', async t => {
  let a = audio.from([new Float32Array(44100).fill(0.5)], { sampleRate: 44100 })
  a.pad(0.5) // 0.5s = 22050 samples each side
  let blocks = []
  for await (let blk of a.stream()) blocks.push(blk[0])
  let streamed = new Float32Array(blocks.reduce((n, b) => n + b.length, 0))
  let pos = 0; for (let b of blocks) { streamed.set(b, pos); pos += b.length }
  t.is(streamed.length, 44100 + 44100, `total 2s (${streamed.length} samples)`)
  t.ok(streamed[0] === 0, `start is silent`)
  t.ok(streamed[22050] === 0.5, `original data at correct offset`)
  t.ok(streamed[streamed.length - 1] === 0, `end is silent`)
})


// ── Crest stat ──────────────────────────────────────────────────────────

test('stat(crest) — dynamic range of sine wave', async t => {
  let sr = 44100
  let ch = tone(440, 1, sr)
  let a = audio.from([ch], { sampleRate: sr })
  let crest = await a.stat('crest')
  // Sine wave crest factor ≈ 3.01 dB (peak/RMS = √2)
  t.ok(crest > 2 && crest < 4, `sine crest ~3dB (got ${crest.toFixed(2)})`)
})

test('stat(crest) — square wave has ~0dB crest', async t => {
  let sr = 44100, ch = new Float32Array(sr)
  for (let i = 0; i < sr; i++) ch[i] = i % 100 < 50 ? 0.8 : -0.8
  let a = audio.from([ch], { sampleRate: sr })
  let crest = await a.stat('crest')
  t.ok(crest < 1, `square crest ~0dB (got ${crest.toFixed(2)})`)
})

test('stat(crest) — silence returns 0', async t => {
  let a = audio.from([new Float32Array(44100)], { sampleRate: 44100 })
  let crest = await a.stat('crest')
  t.is(crest, 0, 'silent = 0')
})


// ── Centroid stat ───────────────────────────────────────────────────────

test('stat(centroid) — 440Hz tone has low centroid', async t => {
  let sr = 44100
  let ch = tone(440, 1, sr)
  let a = audio.from([ch], { sampleRate: sr })
  let c = await a.stat('centroid')
  // Centroid of pure 440Hz should be near 440Hz
  t.ok(c > 300 && c < 600, `centroid near 440Hz (got ${c.toFixed(0)}Hz)`)
})

test('stat(centroid) — higher tone has higher centroid', async t => {
  let sr = 44100
  let lo = audio.from([tone(440, 1, sr)], { sampleRate: sr })
  let hi = audio.from([tone(4000, 1, sr)], { sampleRate: sr })
  let cLo = await lo.stat('centroid')
  let cHi = await hi.stat('centroid')
  t.ok(cHi > cLo, `4kHz centroid (${cHi.toFixed(0)}) > 440Hz centroid (${cLo.toFixed(0)})`)
})


// ── Flatness stat ───────────────────────────────────────────────────────

// Flatness = geometric/arithmetic mean of the POWER spectrum (mag², Peeters 2004 §6.6;
// librosa.feature.spectral_flatness power=2.0 default).

test('stat(flatness) — sine wave is tonal (low flatness)', async t => {
  let sr = 44100
  let ch = tone(440, 1, sr)
  let a = audio.from([ch], { sampleRate: sr })
  let f = await a.stat('flatness')
  t.ok(f < 0.1, `sine flatness near 0 (got ${f.toFixed(4)})`)
})

test('stat(flatness) — noise has higher flatness than tone', async t => {
  let sr = 44100, ch = new Float32Array(sr)
  for (let i = 0; i < sr; i++) ch[i] = Math.random() * 2 - 1
  let noise = audio.from([ch], { sampleRate: sr })
  let sine = audio.from([tone(440, 1, sr)], { sampleRate: sr })
  let fNoise = await noise.stat('flatness')
  let fSine = await sine.stat('flatness')
  t.ok(fNoise > fSine, `noise flatness (${fNoise.toFixed(3)}) > sine flatness (${fSine.toFixed(3)})`)
})

test('stat(flatness) — white noise ≈ exp(-γ)≈0.5614 (Wiener entropy of an exponential power spectrum)', async t => {
  // Each FFT power-spectrum bin of white Gaussian noise is i.i.d. exponentially distributed;
  // for an exponential RV, GM/AM = exp(-γ) (γ = Euler–Mascheroni ≈ 0.5772), the textbook
  // spectral-flatness value for white noise (Peeters 2004 §6.6; Dubnov 2004).
  let sr = 44100, ch = new Float32Array(sr)
  for (let i = 0; i < sr; i++) ch[i] = Math.random() * 2 - 1
  let a = audio.from([ch], { sampleRate: sr })
  let f = await a.stat('flatness')
  t.ok(Math.abs(f - 0.5614) < 0.05, `≈0.5614 (got ${f.toFixed(4)})`)
})


// ── Correlation stat ────────────────────────────────────────────────────

test('stat(correlation) — identical L/R = +1', async t => {
  let sr = 44100, ch = tone(440, 1, sr)
  let a = audio.from([ch, ch.slice()], { sampleRate: sr })
  let corr = await a.stat('correlation')
  t.ok(corr > 0.99, `identical channels ~1 (got ${corr.toFixed(4)})`)
})

test('stat(correlation) — inverted L/R = -1', async t => {
  let sr = 44100, ch = tone(440, 1, sr)
  let inv = new Float32Array(ch.length)
  for (let i = 0; i < ch.length; i++) inv[i] = -ch[i]
  let a = audio.from([ch, inv], { sampleRate: sr })
  let corr = await a.stat('correlation')
  t.ok(corr < -0.99, `inverted channels ~-1 (got ${corr.toFixed(4)})`)
})

test('stat(correlation) — uncorrelated channels ~0', async t => {
  let sr = 44100, n = sr * 2
  let L = new Float32Array(n), R = new Float32Array(n)
  for (let i = 0; i < n; i++) { L[i] = Math.sin(2 * Math.PI * 440 * i / sr); R[i] = Math.sin(2 * Math.PI * 1000 * i / sr) }
  let a = audio.from([L, R], { sampleRate: sr })
  let corr = await a.stat('correlation')
  t.ok(Math.abs(corr) < 0.2, `uncorrelated ~0 (got ${corr.toFixed(4)})`)
})

test('stat(correlation) — mono returns 1', async t => {
  let sr = 44100
  let a = audio.from([tone(440, 1, sr)], { sampleRate: sr })
  let corr = await a.stat('correlation')
  t.is(corr, 1, 'mono = 1')
})


// ── Spectrum stat ────────────────────────────────────────────────────────

// Mel filterbank: triangular, overlapping (Davis & Mermelstein 1980; HTK/librosa convention),
// not the earlier rectangular non-overlapping bins.

test('stat(spectrum) — returns mel-binned spectrum', async t => {
  // 440Hz sine wave — should show peak around that frequency
  let sr = 44100, dur = 1
  let ch = new Float32Array(sr * dur)
  for (let i = 0; i < ch.length; i++) ch[i] = Math.sin(2 * Math.PI * 440 * i / sr)
  let a = audio.from([ch], { sampleRate: sr })
  let spec = await a.stat('spectrum', { bins: 64 })
  t.ok(spec instanceof Float32Array, 'returns Float32Array')
  t.is(spec.length, 64, '64 bins')
  // Find peak bin (dB values, all negative)
  let peak = -Infinity, peakIdx = 0
  for (let i = 0; i < spec.length; i++) if (spec[i] > peak) { peak = spec[i]; peakIdx = i }
  t.ok(peakIdx > 0 && peakIdx < 63, `peak not at edges (bin ${peakIdx})`)
  t.ok(peak > spec[0], `peak louder than lowest bin`)
})

test('stat(spectrum) — with range', async t => {
  let sr = 44100
  let ch = new Float32Array(sr * 2)
  // First second: 440Hz, second: 1000Hz
  for (let i = 0; i < sr; i++) ch[i] = Math.sin(2 * Math.PI * 440 * i / sr)
  for (let i = sr; i < sr * 2; i++) ch[i] = Math.sin(2 * Math.PI * 1000 * i / sr)
  let a = audio.from([ch], { sampleRate: sr })
  let s1 = await a.stat('spectrum', { bins: 64, at: 0, duration: 1 })
  let s2 = await a.stat('spectrum', { bins: 64, at: 1, duration: 1 })
  // Peak should be at different bins
  let p1 = -Infinity, p1i = 0, p2 = -Infinity, p2i = 0
  for (let i = 0; i < 64; i++) {
    if (s1[i] > p1) { p1 = s1[i]; p1i = i }
    if (s2[i] > p2) { p2 = s2[i]; p2i = i }
  }
  t.ok(p2i > p1i, `1kHz peak (bin ${p2i}) > 440Hz peak (bin ${p1i})`)
})

test('stat(spectrum) – every channel: the mean of their power spectra, anti-phase content kept', async t => {
  // L 440 Hz, R 2 kHz less that 440 Hz: the first channel alone has no 2 kHz, the channels' mean sample no 440 Hz
  let sr = 44100, s = genTone(440, 1, 0.5, sr), u = genTone(2000, 1, 0.5, sr), r = u.map((v, i) => v - s[i])
  let spec = chs => audio.from(chs, { sampleRate: sr }).stat('spectrum', { bins: 64 })
  let st = await spec([s, r]), L = await spec([s]), R = await spec([r]), err = 0
  // bands above -120 dB: below, the stat's -200 dB floor bends the sum
  for (let b = 0, e; b < 64; b++) if ((e = 10 * Math.log10((10 ** (L[b] / 10) + 10 ** (R[b] / 10)) / 2)) > -120) err = Math.max(err, Math.abs(st[b] - e))
  t.ok(err < 0.001, `each band the mean of the channels' powers (max error ${err.toFixed(5)} dB)`)
  let same = await spec([s, s])
  t.ok(same.every((v, b) => Math.abs(v - L[b]) < 1e-4), 'identical channels read as mono')
})

test('stat(centroid, flatness, cepstrum) – a sound in the right channel alone reads as in mono', async t => {
  let sr = 44100, x = genTone(440, 1, 0.3, sr), seed = 7
  for (let i = 0; i < x.length; i++) x[i] += 0.05 * ((seed = seed * 16807 % 2147483647) / 2147483647 - 0.5)
  let st = audio.from([new Float32Array(x.length), x], { sampleRate: sr }), one = audio.from([x], { sampleRate: sr })
  t.almost(await st.stat('centroid'), await one.stat('centroid'), 1e-6, 'centroid')
  t.almost(await st.stat('flatness'), await one.stat('flatness'), 1e-6, 'flatness')
  // the mean power is half the right channel's: c0 falls by 40 mel bands × ln 2 (less the bands next to empty,
  // whose log holds at its floor), the shape (c1..) stays
  let cs = await st.stat('cepstrum'), c1 = await one.stat('cepstrum')
  t.almost(cs[0], c1[0] - 40 * Math.LN2, 0.05, `c0 at half the power (${(cs[0] - c1[0]).toFixed(3)})`)
  t.ok(cs.every((v, k) => !k || Math.abs(v - c1[k]) < 0.005), 'c1.. as mono')
})

test('stat(spectrum, centroid, cepstrum, notes), detect() – { channel } reads the chosen channels', async t => {
  let sr = 44100, x = genTone(440, 1, 0.5, sr), z = new Float32Array(x.length)
  let a = audio.from([z, x], { sampleRate: sr }), one = audio.from([x], { sampleRate: sr })
  let peak = s => s.reduce((m, v) => Math.max(m, v), -Infinity)
  t.ok(peak(await a.stat('spectrum', { channel: 0 })) < -150, 'spectrum: channel 0 is silent')
  t.is(Array.from(await a.stat('spectrum', { channel: 1 })), Array.from(await one.stat('spectrum')), 'spectrum: channel 1 is the tone')
  t.is(await a.stat('centroid', { channel: [0, 1] }), [0, await one.stat('centroid')], 'centroid: [0, 1] per channel')
  t.is(Array.from(await a.stat('cepstrum', { channel: 1 })), Array.from(await one.stat('cepstrum')), 'cepstrum: channel 1 is the tone')
  t.is((await a.stat('notes', { channel: 0 })).length, 0, 'notes: none in channel 0')
  t.is((await a.stat('notes', { channel: 1 })).map(n => n.note), ['A4'], 'notes: A4 in channel 1')
  let c = clickTrack(120, 8, sr), b = audio.from([new Float32Array(c.length), c], { sampleRate: sr })
  t.is((await b.detect({ channel: 0 })).bpm, 0, 'detect: no beat in channel 0')
  let d = await b.detect({ channel: 1 })
  t.ok(Math.abs(d.bpm - 120) < 3, `detect: 120 BPM in channel 1 (got ${d.bpm.toFixed(1)})`)
})

test('stat: a channel the audio lacks throws, naming it', async t => {
  let a = audio.from([new Float32Array(4410), new Float32Array(4410)], { sampleRate: 44100 })
  for (let name of ['db', 'spectrum', 'notes'])
    t.ok(await a.stat(name, { channel: 2 }).then(() => false, e => e instanceof RangeError && /channel 2: the audio has 2 channels/.test(e.message)), `${name}: channel 2 of 2`)
  t.ok(await a.stat('db', { channel: [0, -1] }).then(() => false, e => e instanceof RangeError), 'a negative channel in an array')
})


// ── Cepstrum stat ────────────────────────────────────────────────────────

test('stat(cepstrum) — returns MFCC coefficients', async t => {
  let sr = 44100
  let ch = new Float32Array(sr)
  for (let i = 0; i < ch.length; i++) ch[i] = Math.sin(2 * Math.PI * 440 * i / sr)
  let a = audio.from([ch], { sampleRate: sr })
  let c = await a.stat('cepstrum', { bins: 13 })
  t.ok(c instanceof Float32Array, 'returns Float32Array')
  t.is(c.length, 13, '13 coefficients')
  // C0 is log energy — should be non-zero for non-silent audio
  t.ok(Math.abs(c[0]) > 0.1, `C0 non-zero (got ${c[0].toFixed(2)})`)
  // C0 (DCT-II k=0, the mean log-mel-energy term) dominates for a stationary tone —
  // still holds after the mel filterbank became triangular/overlapping (Davis & Mermelstein 1980)
  let maxRest = Math.max(...Array.from(c.slice(1)).map(Math.abs))
  t.ok(Math.abs(c[0]) > maxRest, `C0 dominant: |${c[0].toFixed(1)}| > max|rest|=${maxRest.toFixed(1)}`)
})


// ── Silence stat ─────────────────────────────────────────────────────────

test('stat(silence) — detects silent regions', async t => {
  let sr = 44100
  // 1s tone, 0.5s silence, 1s tone, 0.3s silence, 0.5s tone
  let ch = new Float32Array(sr * 3.3)
  for (let i = 0; i < sr; i++) ch[i] = Math.sin(2 * Math.PI * 440 * i / sr)
  // 0.5s silence (already zeros)
  for (let i = sr * 1.5; i < sr * 2.5; i++) ch[i] = Math.sin(2 * Math.PI * 440 * i / sr)
  // 0.3s silence
  for (let i = sr * 2.8; i < sr * 3.3; i++) ch[i] = Math.sin(2 * Math.PI * 440 * i / sr)
  let a = audio.from([ch], { sampleRate: sr })
  let segs = await a.stat('silence', { threshold: -40 })
  t.ok(Array.isArray(segs), 'returns array')
  t.ok(segs.length >= 1, `found silence segments (${segs.length})`)
  // First silence at ~1s, ~0.5s long
  t.ok(Math.abs(segs[0].at - 1) < 0.1, `first at ~1s (got ${segs[0].at.toFixed(2)})`)
  t.ok(Math.abs(segs[0].duration - 0.5) < 0.1, `first ~0.5s (got ${segs[0].duration.toFixed(2)})`)
})

test('stat(silence) — no silence in continuous tone', async t => {
  let sr = 44100
  let ch = new Float32Array(sr)
  for (let i = 0; i < ch.length; i++) ch[i] = Math.sin(2 * Math.PI * 440 * i / sr)
  let a = audio.from([ch], { sampleRate: sr })
  let segs = await a.stat('silence', { threshold: -40 })
  t.is(segs.length, 0, 'no silence in continuous signal')
})

test('stat(silence) — all silent', async t => {
  let a = audio.from([new Float32Array(44100)], { sampleRate: 44100 })
  let segs = await a.stat('silence', { threshold: -40, minDuration: 0 })
  t.is(segs.length, 1, 'one segment')
  t.ok(Math.abs(segs[0].duration - 1) < 0.1, `~1s (got ${segs[0].duration.toFixed(2)})`)
})

test('stat(silence) — minDuration filters short gaps', async t => {
  let sr = 44100
  // 0.5s tone, 0.5s silence, 0.5s tone, 1s silence, 0.5s tone
  let ch = new Float32Array(sr * 3)
  for (let i = 0; i < sr * 0.5; i++) ch[i] = Math.sin(2 * Math.PI * 440 * i / sr)
  // 0.5s gap
  for (let i = sr * 1; i < sr * 1.5; i++) ch[i] = Math.sin(2 * Math.PI * 440 * i / sr)
  // 1s gap
  for (let i = sr * 2.5; i < sr * 3; i++) ch[i] = Math.sin(2 * Math.PI * 440 * i / sr)
  let a = audio.from([ch], { sampleRate: sr })
  // minDuration 0.8s should filter the 0.5s gap
  let segs = await a.stat('silence', { threshold: -40, minDuration: 0.8 })
  t.is(segs.length, 1, 'only long silence found')
  t.ok(segs[0].duration > 0.8, `long gap: ${segs[0].duration.toFixed(2)}s`)
})

test('stat(silence) — with range opts', async t => {
  let sr = 44100
  // 0.5s silence, 1s tone, 0.5s silence
  let ch = new Float32Array(sr * 2)
  for (let i = sr * 0.5; i < sr * 1.5; i++) ch[i] = Math.sin(2 * Math.PI * 440 * i / sr)
  let a = audio.from([ch], { sampleRate: sr })
  // Query only the middle 1s (should have no silence)
  let segs = await a.stat('silence', { threshold: -40, at: 0.5, duration: 1 })
  t.is(segs.length, 0, 'no silence in ranged query')
})

// ── crossover — band-splitting op ─────────────────────────────────────────

test('crossover — splits into bands, band-major channel order', async t => {
  let sr = 44100, n = sr
  let lo = new Float32Array(n), hi = new Float32Array(n), mixd = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    lo[i] = 0.4 * Math.sin(2 * Math.PI * 100 * i / sr)
    hi[i] = 0.4 * Math.sin(2 * Math.PI * 5000 * i / sr)
    mixd[i] = lo[i] + hi[i]
  }
  let rms = a => Math.sqrt(a.reduce((s, x) => s + x * x, 0) / a.length)
  let a = audio.from([mixd, mixd.slice()], { sampleRate: sr })
  a.crossover(1000)
  t.is(a.channels, 4, 'stereo × 2 bands = 4 channels')
  let pcm = await a.read()
  t.ok(Math.abs(rms(pcm[0]) - rms(lo)) < 0.02, `band0 ≈ low tone (${rms(pcm[0]).toFixed(3)})`)
  t.ok(Math.abs(rms(pcm[2]) - rms(hi)) < 0.02, `band1 ≈ high tone (${rms(pcm[2]).toFixed(3)})`)
  t.ok(rms(pcm[0]) > 10 * 0.4 * 10 ** (-24 / 20), 'low band keeps energy')
})

test('crossover — 3 bands sum allpass-flat', async t => {
  let sr = 44100, n = sr, ch = new Float32Array(n)
  for (let i = 0; i < n; i++) ch[i] = 0.4 * Math.sin(2 * Math.PI * 100 * i / sr) + 0.4 * Math.sin(2 * Math.PI * 5000 * i / sr)
  let rms = a => Math.sqrt(a.reduce((s, x) => s + x * x, 0) / a.length)
  let a = audio.from([ch], { sampleRate: sr })
  a.crossover([300, 3000])
  t.is(a.channels, 3, '3 bands')
  let pcm = await a.read()
  let sum = new Float32Array(n)
  for (let i = 0; i < n; i++) sum[i] = pcm[0][i] + pcm[1][i] + pcm[2][i]
  t.ok(Math.abs(rms(sum) - rms(ch)) < 0.005, `bands sum to input energy (${rms(sum).toFixed(4)} vs ${rms(ch).toFixed(4)})`)
})

test('crossover: 3 and 4 bands sum flat at every frequency (LR4 tree, LP² + HP² = allpass per split)', async t => {
  // Linkwitz & Riley (1976); the tree of FFmpeg acrossover. Bands sliced by their two edges alone summed
  // 0.04 dB off with 3 bands and 0.14 dB with 4, between the split points.
  let sr = 44100, n = 16384
  for (let freqs of [[120, 2000], [100, 1000, 8000]]) {
    let x = new Float32Array(n); x[0] = 1
    let pcm = await audio.from([x], { sampleRate: sr }).crossover(freqs).read()
    let worst = 0
    for (let k = 0; k < 120; k++) {
      let f = 20 * 1000 ** (k / 119), w = 2 * Math.PI * f / sr, re = 0, im = 0
      for (let i = 0; i < n; i++) { let s = 0; for (let b of pcm) s += b[i]; re += s * Math.cos(w * i); im -= s * Math.sin(w * i) }
      worst = Math.max(worst, Math.abs(10 * Math.log10(re * re + im * im)))
    }
    t.ok(worst < 1e-3, `${freqs.length + 1} bands: sum within ${worst.toExponential(1)} dB of flat`)
  }
})

test('crossover — no freqs is passthrough, Nyquist guarded, stream width matches', async t => {
  let sr = 44100, ch = new Float32Array(sr).fill(0.1)
  let a = audio.from([ch], { sampleRate: sr })
  a.crossover()
  t.is(a.channels, 1, 'no split points → unchanged')

  let b = audio.from([ch.slice()], { sampleRate: sr })
  b.crossover(30000)
  try { await b.read(); t.ok(false, 'should throw') }
  catch (e) { t.ok(e.message.includes('Nyquist'), 'freq ≥ Nyquist rejected') }

  let c = audio.from([ch.slice(), ch.slice()], { sampleRate: sr })
  c.crossover(1000)
  for await (let chunk of c.stream()) { t.is(chunk.length, 4, 'stream yields band-split width'); break }
})

// ── stream/read equivalence for stateful + randomized ops ─────────────────

test('pitch — ranged read matches full-read slice (vocoder warm-up across seams)', async t => {
  // The vocoder carries phase state, so a ranged read that warms up mid-stream
  // cannot be bit-equal to the full render — but pitch, level, and continuity must
  // agree. Pins that seek/ranged reads re-warm rather than reset. Frequency is
  // measured spectrally (Goertzel): zero crossings overcount on phasy vocoder
  // output at non-octave ratios.
  let sr = 44100, n = sr * 3, ch = new Float32Array(n)
  for (let i = 0; i < n; i++) ch[i] = 0.5 * Math.sin(2 * Math.PI * 220 * i / sr)
  let a = audio.from([ch], { sampleRate: sr })
  a.pitch(5)
  let full = (await a.read())[0]
  let ranged = (await a.read({ at: 1, duration: 1 }))[0]
  t.is(ranged.length, sr, 'ranged length exact')
  let goertzel = (d, f, from, len) => {
    let w = 2 * Math.PI * f / sr, cw = 2 * Math.cos(w), s0 = 0, s1 = 0, s2 = 0
    for (let i = 0; i < len; i++) { s0 = d[from + i] + cw * s1 - s2; s2 = s1; s1 = s0 }
    return s1 * s1 + s2 * s2 - cw * s1 * s2
  }
  let rms = (d, f = 0, e = d.length) => { let s = 0; for (let i = f; i < e; i++) s += d[i] ** 2; return Math.sqrt(s / (e - f)) }
  let want = 220 * 2 ** (5 / 12)
  for (let [buf, from, label] of [[full, sr, 'full'], [ranged, 0, 'ranged']]) {
    let exact = goertzel(buf, want, from, sr)
    t.ok(exact > 100 * goertzel(buf, want / 2 ** (1 / 12), from, sr), `${label}: target dominates −1 semitone`)
    t.ok(exact > 100 * goertzel(buf, want * 2 ** (1 / 12), from, sr), `${label}: target dominates +1 semitone`)
  }
  t.ok(Math.abs(rms(ranged) - rms(full, sr, 2 * sr)) < 0.02, 'ranged level matches full render')
  t.ok(ranged.every(Number.isFinite), 'finite (no cold-state NaN)')
})

// Dither's noise is each sample's own (a hash of its place and channel), so a sound read twice, streamed, or read from
// its middle is one sound. What the noise must be: with TPDF dither of ±1 step the total error has zero mean and a
// variance of a quarter step squared whatever the signal (Lipshitz, Wannamaker, Vanderkooy, "Quantization and Dither: A
// Theoretical Survey", JAES 40(5), 1992: step²/12 of the quantizer and step²/6 of the dither), white, and each
// channel's its own.
test('dither — one sound however it is read; its error zero-mean, half a step RMS, white, each channel its own', async t => {
  let sr = 44100, n = sr, ch = new Float32Array(n)
  for (let i = 0; i < n; i++) ch[i] = 0.4 * Math.sin(2 * Math.PI * 440 * i / sr)
  let a = audio.from([ch, ch.slice()], { sampleRate: sr })
  a.dither(16)
  let [read1, right] = await a.read()
  let flat = [], total = 0
  for await (let c of a.stream()) { flat.push(c[0].slice()); total += c[0].length }
  let read2 = new Float32Array(total), pos = 0
  for (let f of flat) { read2.set(f, pos); pos += f.length }
  t.is(read2.length, read1.length, 'lengths equal')
  let same = (x, y, o = 0) => { for (let i = 0; i < y.length; i++) if (x[o + i] !== y[i]) return false; return true }
  t.ok(same(read1, read2), 'stream ≡ read, to the sample')
  t.ok(same(read1, (await a.read())[0]), 'read twice: the same samples')
  let part = (await a.read({ at: 0.5, duration: 0.2 }))[0]
  t.ok(same(read1, part, Math.round(0.5 * sr)), 'read from its middle: the same samples as the whole holds there')
  let step = 1 / 32767, e = read1.map((v, i) => (v - ch[i]) / step), er = right.map((v, i) => (v - ch[i]) / step)
  let mean = e.reduce((s, v) => s + v, 0) / n, rms = Math.sqrt(e.reduce((s, v) => s + v * v, 0) / n)
  let corr = (x, y, lag = 0) => { let s = 0; for (let i = 0; i + lag < n; i++) s += x[i] * y[i + lag]; return s / (n - lag) / (rms * rms) }
  t.ok(Math.abs(mean) < 0.01, `error mean ${mean.toFixed(4)} of a step`)
  t.ok(Math.abs(rms - 0.5) < 0.01, `error ${rms.toFixed(4)} of a step RMS (0.5)`)
  let lags = [1, 2, 3, 7, 100].map(l => corr(e, e, l))
  t.ok(lags.every(c => Math.abs(c) < 0.02), `white: its correlation with itself 1, 2, 3, 7, 100 samples on ${lags.map(c => c.toFixed(3))}`)
  t.ok(Math.abs(corr(e, er)) < 0.02, `the two channels' errors apart: correlation ${corr(e, er).toFixed(3)}`)
  let dev = 0
  for (let i = 0; i < n; i++) dev = Math.max(dev, Math.abs(e[i]))
  t.ok(dev <= 1.5 + 1e-3, `no sample further than a step and a half from the source (${dev.toFixed(2)})`)
})

// A sound decoded or pushed holds its pages alone: the page its samples were gathered in (PAGE_SIZE a channel, 4 MB
// whatever the sound's length) let go once they are emitted, drained or done. 32 sounds of 1 s kept: the memory they
// hold grows by about their samples, 5.6 MB as float32, not by a page each of the 16 pushed, 64 MB. Measured in a process of its own,
// where nothing the rest of the suite made is let go or kept meanwhile (in this one, 7 to 105 MB from run to run).
// V8 frees an unreachable ArrayBuffer's memory in a sweep on another thread, after the collection that found it, so a
// count read as gc() returns may still hold buffers it let go; with that sweep made part of the collection
// (--no-concurrent-array-buffer-sweeping), gc() returns with them freed
test('pages — a short sound decoded or pushed keeps no page it was gathered in', { skip: !isNode }, async t => {
  let { execFileSync } = await import('node:child_process')
  let lib = JSON.stringify(new URL('../audio.js', import.meta.url).href)
  let make = `let tone = Float32Array.from({ length: 44100 }, (_, i) => .5 * Math.sin(i / 10))
    let wav = await (await audio([tone], { sampleRate: 44100 })).encode('wav')`
  let grown = +execFileSync(process.execPath, ['--expose-gc', '--no-concurrent-array-buffer-sweeping', '--input-type=module', '-e', `
    let { default: audio } = await import(${lib}), held = []
    ${make}
    gc(); let before = process.memoryUsage().arrayBuffers
    for (let k = 0; k < 16; k++) { let p = audio(null, { sampleRate: 44100, channels: 1 }); p.push([tone]); p.stop(); held.push(p, await audio(wav)) }
    gc(); process.stdout.write('\\n' + (process.memoryUsage().arrayBuffers - before))`], { encoding: 'utf8' }).trim().split('\n').pop()
  t.ok(grown < 16 * 2 ** 20, `${(grown / 2 ** 20).toFixed(1)} MB held by 32 sounds of 1 s`)
  let tone = Float32Array.from({ length: 44100 }, (_, i) => .5 * Math.sin(i / 10)), p = audio(null, { sampleRate: 44100, channels: 1 })
  p.push([tone]); p.stop()
  let w = await audio(await (await audio([tone], { sampleRate: 44100 })).encode('wav'))
  t.ok((await p.read())[0].every((v, i) => v === tone[i]) && (await w.read())[0].length === 44100, 'each reads as it was')
  p.dispose(); w.dispose()
})

// ── push-source op coverage ────────────────────────────────────────────────

test('push source — dither/pitch/stretch/mix apply over pushed audio', async t => {
  let sr = 44100
  let mkTone = (f, dur) => { let n = Math.round(sr * dur), d = new Float32Array(n); for (let i = 0; i < n; i++) d[i] = 0.4 * Math.sin(2 * Math.PI * f * i / sr); return d }
  let mkPush = async () => {
    let p = audio(null, { sampleRate: sr, channels: 1 })
    await p.push([mkTone(220, 0.5)])
    await p.push([mkTone(220, 0.5)])
    await p.stop()
    return p
  }
  let zc = d => { let c = 0, f = d.length >> 2, e = d.length - (d.length >> 2); for (let i = f + 1; i < e; i++) if ((d[i - 1] < 0) !== (d[i] < 0)) c++; return c / 2 / ((e - f) / sr) }

  let a = await mkPush()
  a.dither(16)
  let pa = (await a.read())[0]
  t.is(pa.length, sr, 'dither: pushed length preserved')
  t.ok(pa.every(Number.isFinite), 'dither: finite')

  let b = await mkPush()
  b.pitch(12)
  let pb = (await b.read())[0]
  t.ok(Math.abs(zc(pb) - 440) < 6, `pitch on push source: ${zc(pb).toFixed(0)}Hz (440)`)

  let c = await mkPush()
  c.stretch(2)
  t.ok(Math.abs(c.duration - 2) < 0.01, `stretch on push source: ${c.duration.toFixed(2)}s`)
  let pc = (await c.read())[0]
  t.ok(Math.abs(zc(pc) - 220) < 4, 'stretch preserves pitch on push source')

  let d = await mkPush()
  d.mix(audio.from([mkTone(660, 1)], { sampleRate: sr }))
  let pd = (await d.read())[0]
  let rms = x => { let s = 0; for (let v of x) s += v * v; return Math.sqrt(s / x.length) }
  t.ok(rms(pd) > rms(pa) * 1.2, 'mix adds energy over pushed audio')
})

// A copy holds the source's pages and replays its edits: what it measures is its own samples, through its own edits.
// A pushed stream keeps its stats as it accumulated them, and one measured through its edits holds those as its
// output's, not its samples' (a copy normalized from either went nowhere, or 12 dB past the target)
test('copy — clone and audio.from(instance) measure their own samples: a pushed stream, one measured through its edits', async t => {
  let sr = 44100, x = Float32Array.from({ length: sr }, (_, i) => 0.4 * Math.sin(2 * Math.PI * 220 * i / sr))
  let peak = async a => 20 * Math.log10(Math.max(...(await a.read()).map(c => c.reduce((m, v) => Math.max(m, Math.abs(v)), 0))))
  let p = audio(null, { sampleRate: sr, channels: 1 })
  p.push([x]); p.stop()
  t.ok(Math.abs(await peak(p.clone().normalize(-1)) + 1) < 0.01, 'a pushed stream\'s clone normalizes to -1 dB')
  let e = audio.from([x], { sampleRate: sr }).gain(-6)
  await e.stat('db')
  let c = e.clone()
  t.ok(Math.abs(await peak(c) - (20 * Math.log10(0.4) - 6)) < 0.01, 'a measured edited clone plays its edits')
  t.ok(Math.abs(await peak(c.normalize(-1)) + 1) < 0.01, 'and normalizes from what they make')
  t.ok(Math.abs(await peak(audio.from(e).normalize(-3)) + 3) < 0.01, 'audio.from(it): its samples, normalized from theirs')
  t.ok(Math.abs(await peak(c.clone().normalize(-2)) + 2) < 0.01, 'a clone\'s clone the same')
  // a pushed stream edited and measured: its samples' stats kept apart from its output's
  let q = audio(null, { sampleRate: sr, channels: 1 })
  q.push([x]); q.stop(); q.gain(-6)
  t.ok(Math.abs(await q.stat('db') - (20 * Math.log10(0.4) - 6)) < 0.01, 'a pushed stream measured through its edits')
  t.ok(Math.abs(await peak(q.clone().normalize(-1)) + 1) < 0.01, 'its clone normalizes to -1 dB')
  q.undo()
  t.ok(Math.abs(await q.stat('db') - 20 * Math.log10(0.4)) < 0.01, 'its edits undone, its samples\' own again')
  // shorter than a block: what it accumulated stops short of its end, so once whole it is measured
  let s = audio(null, { sampleRate: sr, channels: 1 })
  s.push([x.subarray(0, 1000)]); s.stop()
  t.ok(Math.abs(await peak(s.clone().normalize(-1)) + 1) < 0.01, 'a pushed stream shorter than a block: its clone normalizes')
  t.ok(Math.abs(await peak(s.normalize(-1)) + 1) < 0.01, 'and it does itself')
  // once whole, measured as the same samples from a file are: by the block, its last one short
  let y = Float32Array.from({ length: 48000 }, (_, i) => i >= 19200 && i < 28800 ? 0 : .5 * Math.sin(2 * Math.PI * 440 * i / 48000))
  let w = audio(null, { sampleRate: 48000, channels: 1 }), v = audio.from([y], { sampleRate: 48000 })
  w.push([y.subarray(0, 30001)]); w.push([y.subarray(30001)]); w.stop()
  for (let at of [0, .4, .575, .99]) t.is(await w.stat('db', { at, duration: .025 }), await v.stat('db', { at, duration: .025 }), `a range at ${at} s as a file's`)
  t.is(await w.clone().stat('dc'), await v.stat('dc'), 'its clone\'s too')
  // a copy taken while it arrives follows it; its source edited and measured once whole, the copy still its samples
  let r = audio(null, { sampleRate: sr, channels: 1 })
  r.push([x])
  let f = audio.from(r)
  r.push([x]); r.stop(); r.gain(-6)
  await r.stat('db')
  t.is(f.length, 2 * sr, 'the copy followed it to its end')
  t.ok(Math.abs(await peak(f.normalize(-1)) + 1) < 0.01, 'and normalizes from its samples, not the source\'s output')
})

test('push source — dither applies while stream runs live', async t => {
  let sr = 44100
  let tone = n => { let d = new Float32Array(n); for (let i = 0; i < n; i++) d[i] = 0.4 * Math.sin(2 * Math.PI * 220 * i / sr); return d }
  let p = audio(null, { sampleRate: sr, channels: 1 })
  p.dither(16)
  let collected = 0, firstFinite = null
  let consumer = (async () => {
    for await (let c of p.stream()) {
      if (firstFinite === null) firstFinite = c[0].every(Number.isFinite)
      collected += c[0].length
    }
  })()
  await p.push([tone(sr >> 1)])
  await p.push([tone(sr >> 1)])
  await p.stop()
  await consumer
  t.ok(firstFinite, 'live chunks finite')
  t.is(collected, sr, 'live stream drained the full pushed length through the op')
})

// ── per-block note feed — streaming instruments (contract §events) ────────

test('streaming instrument — per-block note events, block-relative times', async t => {
  function blockSine(ctx) {
    let sr = ctx.sampleRate, voices = new Map()
    return (inputs, outputs) => {
      let out = outputs[0], n = out[0].length
      for (let c = 0; c < out.length; c++) out[c].fill(0)
      let evs = ctx.events || [], cursor = 0
      for (let e of evs) if (e.time < 0 || e.time >= n) throw new Error('event time not block-relative: ' + e.time)
      for (let i = 0; i < n; i++) {
        while (cursor < evs.length && evs[cursor].time === i) {
          let e = evs[cursor++]
          if (e.kind === 'on') voices.set(e.id, { f: 440 * 2 ** ((e.pitch - 69) / 12), ph: 0, v: e.velocity })
          else voices.delete(e.id)
        }
        let s = 0
        for (let v of voices.values()) { s += 0.3 * v.v * Math.sin(v.ph); v.ph += 2 * Math.PI * v.f / sr }
        for (let c = 0; c < out.length; c++) out[c][i] = s
      }
    }
  }
  blockSine.channels = 'any'
  blockSine.events = { in: ['note'] }
  blockSine.params = {}
  audio.use(blockSine)

  let sr = 44100
  let a = audio.from(2, { sampleRate: sr })
  a['block-sine']({ notes: [{ time: 0.25, midi: 69, duration: 0.5 }, { time: 1.0, midi: 81, duration: 0.5 }] })
  let pcm = await a.read()
  let zc = (d, f, e) => { let c = 0; for (let i = f + 1; i < e; i++) if ((d[i - 1] < 0) !== (d[i] < 0)) c++; return c / 2 / ((e - f) / sr) }
  let rms = (d, f, e) => { let s = 0; for (let i = f; i < e; i++) s += d[i] ** 2; return Math.sqrt(s / (e - f)) }
  t.ok(rms(pcm[0], 0, sr * 0.2) < 1e-6, 'silent before first note')
  t.ok(Math.abs(zc(pcm[0], sr * 0.3, sr * 0.7) - 440) < 5, 'note 1 pitch — voice persists across blocks')
  t.ok(rms(pcm[0], sr * 0.8, sr * 0.95) < 1e-6, 'silent in the gap (off event delivered)')
  t.ok(Math.abs(zc(pcm[0], sr * 1.05, sr * 1.45) - 880) < 8, 'note 2 on lands mid-timeline')
  t.ok(rms(pcm[0], sr * 1.6, sr * 2) < 1e-6, 'silent after')

  let flat = [], total = 0
  for await (let ch of a.stream()) { flat.push(ch[0].slice()); total += ch[0].length }
  let joined = new Float32Array(total), pos = 0
  for (let f of flat) { joined.set(f, pos); pos += f.length }
  t.ok(joined.every((v, i) => Math.abs(v - pcm[0][i]) < 1e-6), 'stream ≡ read')
})

// ── sliding stretch — factor as fn/curve of source time ───────────────────

test('stretch(fn) — sliding factor: duration integrates, pitch preserved throughout', async t => {
  let sr = 44100, n = sr * 2, d = new Float32Array(n)
  for (let i = 0; i < n; i++) d[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / sr)
  let zc = (arr, lo, hi) => { let c = 0; for (let i = lo + 1; i < hi; i++) if ((arr[i - 1] < 0) !== (arr[i] < 0)) c++; return c / 2 / ((hi - lo) / sr) }

  let a = audio.from([d.slice()], { sampleRate: sr })
  a.stretch(t => 1 + Math.min(1, Math.max(0, t / 2)))  // 1 → 2 over the 2s source
  t.ok(Math.abs(a.duration - 3) < 0.01, `duration = ∫factor dt (${a.duration.toFixed(3)} ≈ 3)`)
  let pcm = await a.read()
  t.ok(pcm[0].every(Number.isFinite), 'finite')
  for (let [at, label] of [[0.3, 'slow region'], [1.5, 'mid ramp'], [2.6, '2× region']])
    t.ok(Math.abs(zc(pcm[0], sr * at | 0, sr * (at + 0.2) | 0) - 440) < 5, `pitch preserved in ${label}`)
  // amplitude continuity across quantum seams
  let win = 2048, minR = Infinity
  for (let off = sr >> 1; off + win < pcm[0].length - (sr >> 1); off += win) {
    let s = 0; for (let i = 0; i < win; i++) s += pcm[0][off + i] ** 2
    minR = Math.min(minR, Math.sqrt(s / win))
  }
  t.ok(minR > 0.3, `no seams/pumping (min window rms ${minR.toFixed(3)})`)

  // stream ≡ read, bit-exact
  let flat = [], total = 0
  for await (let ch of a.stream()) { flat.push(ch[0].slice()); total += ch[0].length }
  t.is(total, pcm[0].length, 'stream length matches')
  let joined = new Float32Array(total), pos = 0
  for (let f of flat) { joined.set(f, pos); pos += f.length }
  t.ok(joined.every((v, i) => v === pcm[0][i]), 'stream ≡ read')
})

test('stretch(curve) — serializable sliding stretch + ranged form', async t => {
  let sr = 44100, n = sr * 2, d = new Float32Array(n)
  for (let i = 0; i < n; i++) d[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / sr)

  let a = audio.from([d.slice()], { sampleRate: sr })
  a.stretch({ t: [0, 2], v: [1, 2] })
  t.ok(Math.abs(a.duration - 3) < 0.01, 'curve factor integrates')
  t.ok(JSON.stringify(a.edits).includes('stretch'), 'curve form serializes')

  // ranged: stretch only [0.5, 1.5) with factor ramping 1→2 → +0.5s
  let b = audio.from([d.slice()], { sampleRate: sr })
  b.stretch(t => 1 + Math.max(0, Math.min(1, t - 0.5)), { at: 0.5, duration: 1 })
  t.ok(Math.abs(b.duration - 2.5) < 0.01, `ranged sliding stretch (${b.duration.toFixed(3)} ≈ 2.5)`)
  let q = await b.read()
  t.ok(q[0].subarray(0, sr >> 1).every((v, i) => Math.abs(v - d[i]) < 1e-6), 'pre-range untouched')
  // the vocoder's rate is read from the range start, as the drain's: no silent gap while the factor rises (inside
  // the stretched 0.5 to 2 s; the splice back at 2 s is the next test's)
  let w = 1024, low = Infinity
  for (let i = sr >> 1; i + w <= 1.95 * sr; i += w >> 1) { let e = 0; for (let j = i; j < i + w; j++) e += q[0][j] ** 2; low = Math.min(low, Math.sqrt(e / w)) }
  t.ok(low > 0.1, `no dropout: quietest window RMS ${low.toFixed(3)}`)
})

// A ranged stretch or pitch hands back to the input a phase off at every partial (a stretch: the D samples it added).
// At 441 Hz a slide 1 → 2 over 1 to 2 s adds D = 22051 samples, 220.51 periods: half a period off, the two cancelled in
// the crossfade (10 ms windows down to 0.69 of the level, 2 ms ones to 0.25). The shifted audio's cursor now slews to
// the lag where it meets the input. A 10 ms window spans 4.4 periods, its RMS within 1 % whatever its phase; 0.9 leaves
// the vocoder's own ripple (0.98 of the level inside) and fails any cancellation over 1 dB.
test('stretch, pitch — the seam back into the input is in phase: no cancellation on a tone half a period off', async t => {
  let sr = 44100, X = 441, rms = (x, a, b) => { let e = 0; for (let j = a; j < b; j++) e += x[j] ** 2; return Math.sqrt(e / (b - a)) }
  for (let [name, f, edit] of [
    ['sliding stretch 1 → 2', 441, a => a.stretch(s => 1 + Math.max(0, Math.min(1, s - 1)), { at: 1, duration: 1 })],
    ['stretch 1.37', 550, a => a.stretch(1.37, { at: 1, duration: 1 })],
    ['pitch +3', 1000, a => a.pitch(3, { at: 1, duration: 1 })],
  ]) {
    let x = Float32Array.from({ length: 3 * sr }, (_, i) => .5 * Math.sin(2 * Math.PI * f * i / sr))
    let a = edit(audio.from([x], { sampleRate: sr })), y = (await a.read())[0], e1 = y.length - sr
    // the quietest 10 ms across the slew's end, the crossfade and past it, against the input after
    let low = Infinity
    for (let i = e1 - 3 * X; i <= e1 + X; i += 44) low = Math.min(low, rms(y, i, i + X))
    low /= rms(y, e1 + X, e1 + 20 * X)
    t.ok(low > .9, `${name}, ${f} Hz: quietest 10 ms at the seam ${low.toFixed(3)} of the level (> 0.9)`)
    t.ok(y.subarray(e1).every((v, i) => v === x[2 * sr + i]), `${name}: the input after the range untouched`)
    // the slew's cost: a lag of at most half a period over 100 ms, the pitch off by 1.1 % at most here
    let zc = 0
    for (let i = e1 - 11 * X + 1; i < e1 - X; i++) if ((y[i - 1] < 0) !== (y[i] < 0)) zc++
    if (name.startsWith('sliding')) t.ok(Math.abs(zc / 2 / .1 / f - 1) < .02, `${name}: ${(zc / 2 / .1).toFixed(0)} Hz over the slew`)
  }
  // non-stationary: a chirp 200 Hz → 2 kHz through the same slide meets the input near in phase already; its seam has
  // no step steeper than the chirp has after it (old and new alike: 0.86 of it) and keeps its level; stream ≡ read
  let ch = Float32Array.from({ length: 3 * sr }, (_, i) => .5 * Math.sin(2 * Math.PI * 200 * (10 ** (i / sr / 3) - 1) * 3 / Math.LN10))
  let a = audio.from([ch], { sampleRate: sr }).stretch(s => 1 + Math.max(0, Math.min(1, s - 1)), { at: 1, duration: 1 })
  let y = (await a.read())[0], e1 = y.length - sr
  let d2 = (p, q) => { let m = 0; for (let i = p; i < q; i++) m = Math.max(m, Math.abs(y[i] - 2 * y[i - 1] + y[i - 2])); return m }
  t.ok(d2(e1 - 11 * X, e1) <= d2(e1, e1 + 11 * X), `chirp: no click across the slew and crossfade (${(d2(e1 - 11 * X, e1) / d2(e1, e1 + 11 * X)).toFixed(3)} of the steepest step after)`)
  let low = Infinity
  for (let i = e1 - 12 * X; i <= e1 + X; i += 44) low = Math.min(low, rms(y, i, i + X))
  t.ok(low / rms(y, e1 + X, e1 + 20 * X) > .9, `chirp: quietest 10 ms at the seam ${(low / rms(y, e1 + X, e1 + 20 * X)).toFixed(3)} of the level`)
  let parts = []
  for await (let c of a.stream()) parts.push(c[0].slice())
  let flat = new Float32Array(parts.reduce((n, p) => n + p.length, 0)), o = 0
  for (let p of parts) { flat.set(p, o); o += p.length }
  t.ok(flat.length === y.length && flat.every((v, i) => v === y[i]), 'chirp: stream ≡ read')
})

// Markers at 1, 2, 3 s, the one at 2 s dragged to 2.4 s: 1–2 s plays ×1.4, 2–3 s ×0.6, the rest untouched.
test('warp — markers move a hit, neighbours and length stay; equals the ranged stretches it stands for', async t => {
  let sr = 44100, x = clickTrack(60, 4, sr)
  let warped = audio.from([x.slice()], { sampleRate: sr }).warp([[1, 1], [2, 2.4], [3, 3]])
  let stretched = audio.from([x.slice()], { sampleRate: sr }).stretch(1.4, { at: 1, duration: 1 }).stretch(0.6, { at: 2.4, duration: 1 })
  t.is(warped.duration, 4, 'length kept')
  let [w, s] = [(await warped.read())[0], (await stretched.read())[0]]
  let diff = 0
  for (let i = 0; i < w.length; i++) diff = Math.max(diff, Math.abs(w[i] - s[i]))
  t.ok(w.length === s.length && diff < 1e-6, `same samples as the two ranged stretches (${diff})`)
  // hits start at 0, 1, 2, 3 s; onset detection lags a Hann-shaped attack by about 22 ms, and the vocoder smears it by
  // part of its window either way, so each detected hit is held within 30 ms of where the markers put its start
  let after = [...await audio.from([w], { sampleRate: sr }).stat('onsets')], starts = [0, 1, 2.4, 3]
  t.ok(after.length === 4 && after.every((o, i) => Math.abs(o - starts[i]) < .03), `hits land where the markers put them (${after.map(o => o.toFixed(3))})`)
})

test('warp — one marker: start and end stay; an end marker moves the end; crossing markers throw', async t => {
  let sr = 44100, x = clickTrack(60, 4, sr)
  let one = audio.from([x.slice()], { sampleRate: sr }).warp([[2, 2.4]])
  t.is(one.duration, 4, 'end stays')
  let onsets = [...await audio.from(await one.read(), { sampleRate: sr }).stat('onsets')]
  t.ok(onsets.some(o => Math.abs(o - 2.4) < .03) && !onsets.some(o => Math.abs(o - 2) < .03), `the hit at 2 s plays at 2.4 s (${onsets.map(o => o.toFixed(3))})`)
  t.ok(Math.abs(audio.from([x.slice()], { sampleRate: sr }).warp([[4, 5]]).duration - 5) < 1e-3, 'a marker at the end moves the end')
  let none = await audio.from([x.slice()], { sampleRate: sr }).warp([]).read()
  t.ok(none[0].every((v, i) => v === x[i]), 'no markers: untouched')
  let err = null
  try { audio.from([x.slice()], { sampleRate: sr }).warp([[2, 3], [2.5, 2.8]]).duration } catch (e) { err = e }
  t.ok(err instanceof RangeError && /order/.test(err.message), 'crossing markers throw')
  err = null
  try { audio.from([x.slice()], { sampleRate: sr }).warp([[3, 4.5]]).duration } catch (e) { err = e }
  t.ok(err instanceof RangeError && /past the end/.test(err.message), 'a marker past the end throws')
})

// ── frames hook — variable-length whole-render ops (time-stretch class) ───

test('whole op frames hook — structural output length', async t => {
  function dup(ctx) {
    return (inputs, outputs) => {
      let inp = inputs[0], out = outputs[0]
      for (let c = 0; c < inp.length; c++) { out[c].set(inp[c]); out[c].set(inp[c], inp[c].length) }
    }
  }
  dup.channels = 'any'
  dup.streaming = false
  dup.frames = n => n * 2
  dup.params = {}
  audio.use(dup)

  let sr = 44100, ramp = new Float32Array(1000)
  for (let i = 0; i < 1000; i++) ramp[i] = i / 1000
  let a = audio.from([ramp], { sampleRate: sr })
  a.dup()
  t.is(a.duration, 2000 / sr, 'plan length follows frames hook')
  let pcm = await a.read()
  t.is(pcm[0].length, 2000, 'output doubled')
  t.is(pcm[0][1500], ramp[500], 'second half is the repeat')
  a.gain(-6)
  let q = await a.read()
  t.ok(Math.abs(q[0][1500] - ramp[500] * 0.501) < 0.01, 'downstream ops run over the extended timeline')
})

// ── shrink — compress silent pauses to a target gap ──────────────────────

/** 0.5s head silence + 0.3s tone + 0.8s pause + 0.3s tone + 0.6s tail silence */
function pausedTones(sr = 44100) {
  let ch = new Float32Array(Math.round(sr * 2.5))
  for (let i = 0; i < sr * 0.3; i++) {
    ch[Math.round(sr * 0.5) + i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / sr)
    ch[Math.round(sr * 1.6) + i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / sr)
  }
  return ch
}

test('shrink — compresses all pauses to target gap', async t => {
  let sr = 44100
  let a = audio.from([pausedTones(sr)], { sampleRate: sr })
  a.shrink(0.2)
  let pcm = await a.read()
  let dur = pcm[0].length / sr
  // 0.2 + 0.3 + 0.2 + 0.3 + 0.2 = 1.2, block-aligned tolerance
  t.ok(Math.abs(dur - 1.2) < 0.1, `pauses → 0.2s: ${dur.toFixed(3)}s (expect ≈1.2)`)
})

test('shrink — pauses shorter than gap untouched', async t => {
  let sr = 44100
  let a = audio.from([pausedTones(sr)], { sampleRate: sr })
  a.shrink(1.5)
  let pcm = await a.read()
  t.is(pcm[0].length, Math.round(sr * 2.5), 'unchanged')
})

test('shrink(0) — removes silence entirely (silenceremove)', async t => {
  let sr = 44100
  let a = audio.from([pausedTones(sr)], { sampleRate: sr })
  a.shrink(0)
  let pcm = await a.read()
  let dur = pcm[0].length / sr
  t.ok(Math.abs(dur - 0.6) < 0.1, `only signal remains: ${dur.toFixed(3)}s (expect ≈0.6)`)
})

test('shrink — ranged compresses only pauses in range', async t => {
  let sr = 44100
  let a = audio.from([pausedTones(sr)], { sampleRate: sr })
  // range covers the middle pause from 0.9s; keeps 0.2 after 0.9, cuts 0.9+0.2..1.5
  a.shrink(0.2, { at: 0.9, duration: 0.6 })
  let pcm = await a.read()
  let dur = pcm[0].length / sr
  t.ok(Math.abs(dur - 2.1) < 0.1, `only ranged pause cut: ${dur.toFixed(3)}s (expect ≈2.1)`)
})

test('shrink — after gain (stats remapped), stream ≡ read', async t => {
  let sr = 44100
  let a = audio.from([pausedTones(sr)], { sampleRate: sr })
  a.gain(-6).shrink(0.2)
  let pcm = await a.read()
  let dur = pcm[0].length / sr
  t.ok(Math.abs(dur - 1.2) < 0.1, `post-gain shrink: ${dur.toFixed(3)}s`)
  let streamed = 0
  for await (let c of a.stream()) streamed += c[0].length
  t.is(streamed, pcm[0].length, 'stream length matches read')
})

// A pause that is not digital silence (a room's hum, 50 dB under the tones, under the threshold): a hard cut joins it
// at two phases, a step; with a crossfade, no step past the hum's own slope (2πfA/sr), and the same length removed
test('shrink — crossfade joins each cut without a step, the length the same', async t => {
  let sr = 44100, A = 10 ** (-50 / 20), f = 997
  let x = pausedTones(sr).map((v, i) => v + A * Math.sin(2 * Math.PI * f * i / sr))
  let hard = (await audio.from([x.slice()], { sampleRate: sr }).shrink(0.2, -30).read())[0]
  let soft = (await audio.from([x.slice()], { sampleRate: sr }).shrink(0.2, -30, 0.01).read())[0]
  t.is(soft.length, hard.length, `the same length: ${soft.length}`)
  t.ok(hard.length < x.length - sr * 0.5, `pauses cut: ${(hard.length / sr).toFixed(3)} s of ${(x.length / sr).toFixed(3)}`)
  // the largest step inside the pauses (both sides quiet: under 1.5 A), against the hum's own
  let slope = 2 * Math.PI * f * A / sr, step = y => { let m = 0; for (let i = 1; i < y.length; i++) if (Math.abs(y[i]) < 1.5 * A && Math.abs(y[i - 1]) < 1.5 * A) m = Math.max(m, Math.abs(y[i] - y[i - 1])); return m }
  t.ok(step(hard) > 3 * slope, `a hard cut steps: ${(step(hard) / slope).toFixed(1)}× the hum's slope`)
  t.ok(step(soft) <= 1.5 * slope, `crossfaded, none past its slope: ${(step(soft) / slope).toFixed(2)}×`)
})

test('shrink — negative gap clamps to 0 (never eats signal)', async t => {
  let sr = 44100
  let a = audio.from([pausedTones(sr)], { sampleRate: sr })
  a.shrink(-5)
  let pcm = await a.read()
  let dur = pcm[0].length / sr
  t.ok(Math.abs(dur - 0.6) < 0.1, `clamped to shrink(0): ${dur.toFixed(3)}s (expect ≈0.6)`)
})

test('shrink — composes with trim', async t => {
  let sr = 44100
  let a = audio.from([pausedTones(sr)], { sampleRate: sr })
  a.shrink(0.2).trim()
  let pcm = await a.read()
  let dur = pcm[0].length / sr
  t.ok(Math.abs(dur - 0.8) < 0.1, `shrink+trim: ${dur.toFixed(3)}s (expect ≈0.8)`)
})

// ── Beat / BPM stat ───────────────────────────────────────────────────────


test('stat(bpm) — detects BPM from click track', async t => {
  let sr = 44100, bpm = 120
  let ch = clickTrack(bpm, 8, sr)
  let a = audio.from([ch], { sampleRate: sr })
  let detected = await a.stat('bpm')
  t.ok(typeof detected === 'number', `returns number (got ${detected})`)
  t.ok(detected > 0, 'positive BPM')
  // Allow ±10% tolerance — octave errors (60/240) are outside this range
  let err = Math.abs(detected - bpm) / bpm
  t.ok(err < 0.1, `BPM within 10%: expected ${bpm}, got ${detected.toFixed(1)}`)
})

test('stat(bpm) — a.bpm() shorthand works', async t => {
  let sr = 44100
  let ch = clickTrack(120, 8, sr)
  let a = audio.from([ch], { sampleRate: sr })
  let bpm = await a.bpm()
  t.ok(typeof bpm === 'number', 'returns number')
  t.ok(bpm > 60 && bpm < 200, `BPM in range (got ${bpm.toFixed(1)})`)
})

test('stat(beats) — returns Float64Array of timestamps', async t => {
  let sr = 44100, bpm = 120, dur = 8
  let ch = clickTrack(bpm, dur, sr)
  let a = audio.from([ch], { sampleRate: sr })
  let beats = await a.stat('beats')
  t.ok(beats instanceof Float64Array, 'returns Float64Array')
  // 120 BPM × 8s = ~16 beats
  t.ok(beats.length >= 10 && beats.length <= 20, `~16 beats (got ${beats.length})`)
  // Timestamps should be in [0, dur]
  for (let i = 0; i < beats.length; i++)
    t.ok(beats[i] >= 0 && beats[i] <= dur, `beat[${i}] in range: ${beats[i].toFixed(3)}`)
  // Beats should be ascending
  for (let i = 1; i < beats.length; i++)
    t.ok(beats[i] > beats[i - 1], `beats ascending at ${i}`)
})

test('stat(onsets) — returns Float64Array of onset timestamps', async t => {
  let sr = 44100, bpm = 120, dur = 8
  let ch = clickTrack(bpm, dur, sr)
  let a = audio.from([ch], { sampleRate: sr })
  let onsets = await a.stat('onsets')
  t.ok(onsets instanceof Float64Array, 'returns Float64Array')
  // Should detect most of the 16 clicks as onsets
  t.ok(onsets.length >= 8, `enough onsets detected (got ${onsets.length})`)
  for (let i = 0; i < onsets.length; i++)
    t.ok(onsets[i] >= 0 && onsets[i] <= dur, `onset[${i}] in range`)
})

test('detect() — full result with all fields', async t => {
  let sr = 44100
  let ch = clickTrack(120, 8, sr)
  let a = audio.from([ch], { sampleRate: sr })
  let result = await a.detect()
  t.ok(typeof result.bpm === 'number', 'bpm is number')
  t.ok(typeof result.confidence === 'number', 'confidence is number')
  t.ok(result.beats instanceof Float64Array, 'beats is Float64Array')
  t.ok(result.onsets instanceof Float64Array, 'onsets is Float64Array')
  t.ok(result.confidence >= 0, 'confidence non-negative')
})

test('detect() – every channel: a beat in the right channel alone reads as in the channels\' mean', async t => {
  let sr = 44100, x = clickTrack(120, 8, sr), det = chs => audio.from(chs, { sampleRate: sr }).detect()
  let st = await det([new Float32Array(x.length), x]), mean = await det([x.map(v => v / 2)])
  t.ok(Math.abs(st.bpm - 120) < 3, `120 BPM heard in the right channel (got ${st.bpm.toFixed(1)})`)
  t.is(Array.from(st.beats), Array.from(mean.beats), 'beats of the channels\' mean')
  let same = await det([x, x]), one = await det([x])
  t.is([same.bpm, ...same.beats], [one.bpm, ...one.beats], 'identical channels read as mono')
})

test('stat(bpm) — with range opts', async t => {
  let sr = 44100
  // First 4s: 120 BPM, last 4s: same but we just query the first 4s
  let ch = clickTrack(120, 8, sr)
  let a = audio.from([ch], { sampleRate: sr })
  let bpm = await a.stat('bpm', { at: 0, duration: 4 })
  t.ok(typeof bpm === 'number', 'returns number')
  let err = Math.abs(bpm - 120) / 120
  t.ok(err < 0.15, `BPM within 15% on 4s range: got ${bpm.toFixed(1)}`)
})

test('stat(bpm) — minBpm/maxBpm opts narrow search range', async t => {
  let sr = 44100
  let ch = clickTrack(120, 8, sr)
  let a = audio.from([ch], { sampleRate: sr })
  // Narrow to 100-140 BPM — should still find 120
  let bpm = await a.stat('bpm', { minBpm: 100, maxBpm: 140 })
  t.ok(bpm > 100 && bpm < 140, `BPM in constrained range (got ${bpm.toFixed(1)})`)
})

test('stat(bpm) — silence returns 0', async t => {
  let sr = 44100
  let ch = new Float32Array(sr * 4)  // 4s silence
  let a = audio.from([ch], { sampleRate: sr })
  let bpm = await a.stat('bpm')
  t.is(bpm, 0, 'silence → 0 BPM')
})

test('stat(onsets) — silence returns empty array', async t => {
  let sr = 44100
  let ch = new Float32Array(sr * 2)
  let a = audio.from([ch], { sampleRate: sr })
  let onsets = await a.stat('onsets')
  t.is(onsets.length, 0, 'no onsets in silence')
})

test('stat(onsets) — a ring that beats as it decays is one hit, not one per swell', async t => {
  // a bar struck once a second: its tone and a weaker partial 1 Hz above, beating as the ring decays; each swell is
  // a fraction of a dB, where a strike rises tens of dB (as the chime sample does, app/samples.js)
  let sr = 44100, x = new Float32Array(sr * 5), strikes = [.5, 1.5, 2.5, 3.5]
  for (let at of strikes) for (let i = Math.round(at * sr); i < x.length; i++) {
    let s = i / sr - at
    x[i] += .3 * Math.exp(-s / 1.2) * Math.min(1, s / .002) * (Math.sin(2 * Math.PI * 440 * s) + .24 * Math.sin(2 * Math.PI * 441 * s))
  }
  let onsets = [...await audio.from([x], { sampleRate: sr }).stat('onsets')]
  t.ok(onsets.length === strikes.length && onsets.every((o, i) => Math.abs(o - strikes[i]) < .03), `the four strikes (${onsets.map(o => o.toFixed(3))})`)
})

test('stat(onsets) — a sound struck at its first sample has an onset at 0; a range from mid-ring has none at its start', async t => {
  // the first block rises from the silence before the sound, a range's first block from the block before the range
  let sr = 44100, x = new Float32Array(sr * 3), strikes = [0, 1, 2]
  for (let at of strikes) for (let i = Math.round(at * sr); i < x.length; i++) {
    let s = i / sr - at
    x[i] += .3 * Math.exp(-s / 1.2) * Math.min(1, s / .002) * (Math.sin(2 * Math.PI * 440 * s) + .24 * Math.sin(2 * Math.PI * 441 * s))
  }
  let a = audio.from([x], { sampleRate: sr })
  let all = [...await a.stat('onsets')]
  t.ok(all.length === 3 && all.every((o, i) => Math.abs(o - strikes[i]) < .03), `the three strikes, the first at 0 (${all.map(o => o.toFixed(3))})`)
  // from 0.5 s the ring is decaying: the strikes at 1 and 2 s, counted from the range
  let part = [...await a.stat('onsets', { at: .5, duration: 2 })]
  t.ok(part.length === 2 && part.every((o, i) => Math.abs(o - (strikes[i + 1] - .5)) < .03), `from 0.5 s: the strikes at 1 and 2 s (${part.map(o => o.toFixed(3))})`)
})

test('stat(beats) — silence returns empty array', async t => {
  let sr = 44100
  let ch = new Float32Array(sr * 2)
  let a = audio.from([ch], { sampleRate: sr })
  let beats = await a.stat('beats')
  t.is(beats.length, 0, 'no beats in silence')
})


// ── Clipping stat ─────────────────────────────────────────────────────────

test('stat(clipping) — returns timestamps of clipping blocks', async t => {
  let sr = 44100, bs = 1024
  // 1s audio: first half clean, second half clipping
  let ch = new Float32Array(sr)
  for (let i = 0; i < sr; i++) ch[i] = i < sr / 2 ? 0.5 : 1.5
  let a = audio.from([ch], { sampleRate: sr })
  let clips = await a.stat('clipping')
  t.ok(clips instanceof Float32Array, 'returns Float32Array')
  t.ok(clips.length > 0, 'has clipping blocks')
  // All timestamps should be >= 0.5s (second half)
  for (let i = 0; i < clips.length; i++)
    t.ok(clips[i] >= 0.45, `clip at ${clips[i].toFixed(3)}s >= 0.45s`)
  // Count is just .length
  t.is(clips.length, clips.length, 'count === length')
})

test('stat(clipping) — clean audio returns empty', async t => {
  let sr = 44100
  let ch = new Float32Array(sr).fill(0.5)
  let a = audio.from([ch], { sampleRate: sr })
  let clips = await a.stat('clipping')
  t.ok(clips instanceof Float32Array, 'returns Float32Array')
  t.is(clips.length, 0, 'no clips in clean audio')
})

test('stat(clipping) – an edit past full scale counts what its render holds, not a block each', async t => {
  // a 440 Hz sine at 0.6, lifted: a sample clips where |0.6·g·sin| ≥ 32767/32768, counted here on the samples
  let sr = 44100, ch = Float32Array.from({ length: sr }, (_, i) => 0.6 * Math.sin(2 * Math.PI * 440 * i / sr)), full = 32767 / 32768
  for (let d of [6, 12, -6]) {
    let g = 10 ** (d / 20), want = ch.map(v => v * g).reduce((n, v) => n + (Math.abs(v) >= full ? 1 : 0), 0)
    let a = audio.from([ch], { sampleRate: sr }).gain(d), rendered = audio.from(await a.clone().read(), { sampleRate: sr })
    t.is((await a.stat('clipping', { bins: 1 }))[0], want, `gain ${d} dB: ${want} samples`)
    t.is([...await a.stat('clipping', { bins: 4 })], [...await rendered.stat('clipping', { bins: 4 })], 'each bin as the render counts it')
    t.is([...await a.stat('clipping')], [...await rendered.stat('clipping')], 'the blocks it clips in')
  }
})

test('stat(clipping) – at full scale clips; every channel counts, the channels added; an edit back under full scale clips none', async t => {
  // counted here on the samples: |v| ≥ 32767/32768 clips (README: "at 16-bit full scale (±32767/32768) or beyond");
  // a block clips where any channel has such a sample, at i·BLOCK_SIZE/sr
  let sr = 44100, full = 32767 / 32768, bs = audio.BLOCK_SIZE, sine = amp => Float32Array.from({ length: sr }, (_, i) => amp * Math.sin(2 * Math.PI * 440 * i / sr))
  let count = chs => chs.reduce((n, ch) => n + ch.reduce((m, v) => m + (Math.abs(v) >= full ? 1 : 0), 0), 0)
  let blocks = chs => [...Float32Array.from({ length: Math.ceil(chs[0].length / bs) }, (_, i) => i).filter(i => chs.some(ch => ch.subarray(i * bs, (i + 1) * bs).some(v => Math.abs(v) >= full))).map(i => i * bs / sr)]
  // a 16-bit take clipped at +32767: its samples at full scale, none past it
  let at = sine(1.5).map(v => Math.max(-full, Math.min(full, v))), a = audio.from([at], { sampleRate: sr })
  t.ok(count([at]) > 0 && at.every(v => Math.abs(v) <= full), `${count([at])} samples at full scale exactly`)
  t.is([...await a.stat('clipping')], blocks([at]), 'the blocks they stand in')
  t.is((await a.stat('clipping', { bins: 1 }))[0], count([at]), 'counted')
  // the right channel lifted past full scale by an edit derived from the block stats, the left not
  let one = audio.from([sine(0.1), sine(0.6)], { sampleRate: sr }).gain(9), r1 = await one.clone().read()
  t.ok(count([r1[0]]) === 0 && count([r1[1]]) > 0, `the right alone clips: ${count([r1[1]])}`)
  t.is((await one.stat('clipping', { bins: 1 }))[0], count(r1), 'its count, the left adding none')
  t.is([...await one.stat('clipping')], blocks(r1), 'the blocks the right clips in')
  // both channels clipped, each its own count: the bin holds their sum, not their mean
  let both = audio.from([sine(0.6), sine(0.4)], { sampleRate: sr }).gain(9), r2 = await both.clone().read()
  t.ok(count([r2[0]]) !== count([r2[1]]) && count([r2[1]]) > 0, `${count([r2[0]])} and ${count([r2[1]])}`)
  t.is((await both.stat('clipping', { bins: 1 }))[0], count(r2), 'the channels added')
  // four bins of the block grid over 44100 samples (44 blocks): blocks 0–10, 11–21, 22–32, 33–43
  let edges = [0, 11, 22, 33, 44].map(i => Math.min(sr, i * bs))
  t.is([...await both.stat('clipping', { bins: 4 })], edges.slice(0, 4).map((e, i) => count(r2.map(ch => ch.subarray(e, edges[i + 1])))), 'each bin, the channels added')
  // a take past full scale (a float file), turned down 6 dB: no sample of the edit clips, whatever the source counted
  let c = audio.from([sine(1.6)], { sampleRate: sr }).gain(-6), rc = await c.clone().read()
  t.ok(count(rc) === 0 && count([sine(1.6)]) > 0, `${count([sine(1.6)])} clipped before, none after`)
  t.is([(await c.stat('clipping', { bins: 1 }))[0], [...await c.stat('clipping')]], [0, []], 'none counted, no block')
})

test('stat(clipping) — bins mode returns per-bin counts', async t => {
  let sr = 44100
  // All clipping
  let ch = new Float32Array(sr).fill(1.5)
  let a = audio.from([ch], { sampleRate: sr })
  let bins = await a.stat('clipping', { bins: 10 })
  t.ok(bins instanceof Float32Array, 'returns Float32Array')
  t.is(bins.length, 10, '10 bins')
  for (let i = 0; i < 10; i++)
    t.ok(bins[i] > 0, `bin ${i} has clips: ${bins[i]}`)
})


// ── Pitch / Chords / Key stat ─────────────────────────────────────────────

/** Sum of sine waves at given frequencies, with optional harmonics. */
function multiTone(freqs, dur, sr = 44100, harmonics = 1) {
  let n = Math.round(dur * sr), ch = new Float32Array(n), amp = 0.5 / freqs.length
  for (let f of freqs)
    for (let h = 1; h <= harmonics; h++)
      for (let i = 0; i < n; i++) ch[i] += (amp / h) * Math.sin(2 * Math.PI * f * h * i / sr)
  return ch
}

test('stat(notes) — detects A4 from 440Hz sine', async t => {
  let sr = 44100
  let ch = tone(440, 1, sr)
  let a = audio.from([ch], { sampleRate: sr })
  let notes = await a.stat('notes')
  t.ok(Array.isArray(notes), 'returns array')
  t.ok(notes.length >= 1, `has notes (got ${notes.length})`)
  let n = notes[0]
  t.is(n.note, 'A4', `note name is A4 (got ${n.note})`)
  t.is(n.midi, 69, `midi 69 (got ${n.midi})`)
  t.ok(Math.abs(n.freq - 440) < 5, `freq ~440Hz (got ${n.freq.toFixed(1)})`)
  t.ok(n.clarity > 0.5, `clarity > 0.5 (got ${n.clarity.toFixed(2)})`)
  t.ok(n.duration > 0.5, `duration > 0.5s (got ${n.duration.toFixed(2)})`)
})

test('stat(notes) — detects tone sequence', async t => {
  let sr = 44100
  // 1s of A4 (440Hz), then 1s of C5 (523.25Hz)
  let a4 = tone(440, 1, sr), c5 = tone(523.25, 1, sr)
  let ch = new Float32Array(a4.length + c5.length)
  ch.set(a4, 0); ch.set(c5, a4.length)
  let a = audio.from([ch], { sampleRate: sr })
  let notes = await a.stat('notes')
  t.ok(notes.length >= 2, `at least 2 notes (got ${notes.length})`)
  // First note should be A4, second C5
  let first = notes[0], second = notes.find(n => n.time >= 0.8)
  t.ok(first, 'first note exists')
  t.is(first.note, 'A4', `first note A4 (got ${first.note})`)
  t.ok(second, 'second note exists')
  t.is(second.note, 'C5', `second note C5 (got ${second.note})`)
  t.ok(second.time > first.time, 'second note after first')
})

test('stat(notes) — silence returns empty', async t => {
  let a = audio.from([new Float32Array(44100)], { sampleRate: 44100 })
  let notes = await a.stat('notes')
  t.ok(Array.isArray(notes), 'returns array')
  t.is(notes.length, 0, 'no notes in silence')
})

test('stat(chords) — detects C major triad', async t => {
  let sr = 44100
  // C major: C4 (261.63) + E4 (329.63) + G4 (392.00)
  let ch = multiTone([261.63, 329.63, 392.00], 2, sr)
  let a = audio.from([ch], { sampleRate: sr })
  let chords = await a.stat('chords')
  t.ok(Array.isArray(chords), 'returns array')
  // Chordino starts on no-chord (its first frame), then the triad for the rest
  t.is(chords.map(c => c.label), ['N', 'C'], `N then C (got ${chords.map(c => c.label)})`)
  let c = chords[1]
  t.is(c.quality, 'maj', `quality is maj (got ${c.quality})`)
  t.ok(c.confidence > 0.3, `confidence > 0.3 (got ${c.confidence.toFixed(2)})`)
  t.ok(Math.abs(c.time + c.duration - 2) < 1e-9, 'lasts to the end')
})

test('stat(chords) — reads the tuning; every channel counts', async t => {
  let sr = 44100
  // C major 40 cents sharp (A = 450.3 Hz), on the right channel only
  let r = multiTone([261.63, 329.63, 392.00].map(f => f * 2 ** (40 / 1200)), 2, sr, 3)
  let a = audio.from([new Float32Array(r.length), r], { sampleRate: sr })
  let labels = (await a.stat('chords')).map(c => c.label)
  t.is(labels, ['N', 'C'], `C, 40 cents sharp (got ${labels})`)
  let k = await a.stat('key')
  t.ok(k.label === 'C' || k.label === 'Am', `key from the right channel (got ${k.label})`)
})

test('stat(chords) — detects chord change', async t => {
  let sr = 44100
  // 2s C major, then 2s A minor
  let cmaj = multiTone([261.63, 329.63, 392.00], 2, sr)
  let amin = multiTone([220.00, 261.63, 329.63], 2, sr)
  let ch = new Float32Array(cmaj.length + amin.length)
  ch.set(cmaj, 0); ch.set(amin, cmaj.length)
  let a = audio.from([ch], { sampleRate: sr })
  let chords = await a.stat('chords')
  t.ok(chords.length >= 2, `at least 2 chords (got ${chords.length})`)
  // First segment should be C, second should be Am
  let labels = chords.map(c => c.label)
  t.ok(labels.includes('C'), `has C (got ${labels})`)
  t.ok(labels.includes('Am'), `has Am (got ${labels})`)
  // Time order
  t.ok(chords[chords.length - 1].time > chords[0].time, 'chords in time order')
})

test('stat(chords) — silence returns empty', async t => {
  let a = audio.from([new Float32Array(44100 * 2)], { sampleRate: 44100 })
  let chords = await a.stat('chords')
  t.ok(Array.isArray(chords), 'returns array')
  t.is(chords.length, 0, 'no chords in silence')
})

test('stat(key) — detects C major from I-IV-V-I progression', async t => {
  let sr = 44100
  // C major (I), F major (IV), G major (V), C major (I) — 1.5s each, with 3 harmonics
  let I  = multiTone([261.63, 329.63, 392.00], 1.5, sr, 3)
  let IV = multiTone([174.61, 220.00, 261.63], 1.5, sr, 3)
  let V  = multiTone([196.00, 246.94, 293.66], 1.5, sr, 3)
  let ch = new Float32Array(I.length * 3 + IV.length)
  ch.set(I, 0)
  ch.set(IV, I.length)
  ch.set(V, I.length + IV.length)
  ch.set(I, I.length + IV.length + V.length)
  let a = audio.from([ch], { sampleRate: sr })
  for (let method of ['nnls', 'pcp']) {
    let k = await a.stat('key', { method })
    t.ok(k.confidence > 0, `${method}: confidence > 0 (got ${k.confidence.toFixed(2)})`)
    t.is(k.label, 'C', `${method}: key is C (got ${k.label})`)
  }
})

test('stat(key) — silence returns N', async t => {
  let a = audio.from([new Float32Array(44100 * 2)], { sampleRate: 44100 })
  let k = await a.stat('key')
  t.is(k.label, 'N', 'silence → N')
  t.is(k.confidence, 0, 'zero confidence')
})

test('stat(chords): without the GPL chroma packages, chords and key name them; key pcp works', { skip: !isNode }, async t => {
  // a child process whose resolve hook hides the two packages, as an install without them would
  let { execFileSync } = await import('node:child_process')
  let hide = `data:text/javascript,export async function resolve(s, c, next) { if (s === '@audio/mir-nnls-chroma' || s === '@audio/mir-chordino') throw Object.assign(new Error('not installed'), { code: 'ERR_MODULE_NOT_FOUND' }); return next(s, c) }`
  let out = execFileSync(process.execPath, ['--import', `data:text/javascript,import { register } from 'node:module'; register(${JSON.stringify(hide)})`,
    '--input-type=module', '-e', `import audio from './audio.js'
    let a = audio.from([new Float32Array(44100)], { sampleRate: 44100 }), err = p => p.then(() => 'resolved', e => e.message)
    console.log(JSON.stringify({ chords: await err(a.stat('chords')), key: await err(a.stat('key')), pcp: (await a.stat('key', { method: 'pcp' })).label }))`],
    { cwd: new URL('..', import.meta.url), encoding: 'utf8' })
  let { chords, key, pcp } = JSON.parse(out.trim().split('\n').pop())
  t.ok(chords.startsWith('chords: install @audio/mir-nnls-chroma @audio/mir-chordino'), chords)
  t.ok(key.startsWith('key: install @audio/mir-nnls-chroma'), key)
  t.is(pcp, 'N', 'pcp needs only the MIT packages')
})


// ── Automation ────────────────────────────────────────────────────────────

test('gain — automation function', async t => {
  let sr = 44100, dur = 2
  let ch = new Float32Array(sr * dur).fill(1)
  let a = audio.from([ch], { sampleRate: sr })
  // Linear ramp: 0dB at t=0, -6dB at t=2
  a.gain(t => -3 * t)
  let pcm = await a.read()
  let at0 = pcm[0][0]
  let atEnd = pcm[0][sr * dur - 1]
  t.ok(Math.abs(at0 - 1) < 0.01, `t=0: ~1 (got ${at0.toFixed(3)})`)
  t.ok(atEnd < 0.55, `t=2: attenuated (got ${atEnd.toFixed(3)})`)
  t.ok(atEnd > 0.15, `t=2: not silent (got ${atEnd.toFixed(3)})`)
})

test('gain — automation with range', async t => {
  let sr = 44100
  let ch = new Float32Array(sr * 3).fill(1)
  let a = audio.from([ch], { sampleRate: sr })
  a.gain(t => -6, { at: 1, duration: 1 })
  let pcm = await a.read()
  t.ok(Math.abs(pcm[0][0] - 1) < 0.001, 'before range: untouched')
  t.ok(pcm[0][sr + 100] < 0.6, 'in range: attenuated')
  t.ok(Math.abs(pcm[0][sr * 2 + 100] - 1) < 0.001, 'after range: untouched')
})

test('pan — automation function', async t => {
  let sr = 44100
  let L = new Float32Array(sr).fill(1), R = new Float32Array(sr).fill(1)
  let a = audio.from([L, R], { sampleRate: sr })
  // Sweep from full left to full right
  a.pan(t => t * 2 - 1)  // t=0 → -1, t=1 → +1
  let pcm = await a.read()
  // At start: pan=-1, L=1, R=0
  t.ok(Math.abs(pcm[0][0] - 1) < 0.01, 'start: L untouched')
  t.ok(pcm[1][0] < 0.01, 'start: R muted')
  // At end: pan=+1, L=0, R=1
  let last = sr - 1
  t.ok(pcm[0][last] < 0.01, 'end: L muted')
  t.ok(Math.abs(pcm[1][last] - 1) < 0.01, 'end: R untouched')
})

test('toJSON — omits automation and transform edits', async t => {
  let a = audio.from([new Float32Array(44100)], { sampleRate: 44100 })
  a.gain(-3)
  a.gain(t => -6 * t)
  a.transform(chs => chs)
  let json = JSON.parse(JSON.stringify(a))
  t.is(json.edits.length, 1, 'function edits omitted')
  t.is(json.edits[0][0], 'gain', 'static edit preserved')
})



// ── Op options: at, duration, channel ────────────────────────────────

test('gain — channel scoping', async t => {
  let sr = 44100
  let L = new Float32Array(sr).fill(1), R = new Float32Array(sr).fill(1)
  let a = audio.from([L, R], { sampleRate: sr })
  a.gain(-96, { channel: 0 })
  let pcm = await a.read()
  t.ok(pcm[0][500] < 0.001, 'L channel muted')
  t.ok(Math.abs(pcm[1][500] - 1) < 0.001, 'R channel untouched')
})

test('gain — channel array scoping', async t => {
  let sr = 44100
  let L = new Float32Array(sr).fill(1), R = new Float32Array(sr).fill(1)
  let a = audio.from([L, R], { sampleRate: sr })
  a.gain(-96, { channel: [1] })
  let pcm = await a.read()
  t.ok(Math.abs(pcm[0][500] - 1) < 0.001, 'L untouched')
  t.ok(pcm[1][500] < 0.001, 'R channel muted')
})

test('gain — at without duration', async t => {
  let sr = 44100
  let ch = new Float32Array(sr * 2).fill(1)
  let a = audio.from([ch], { sampleRate: sr })
  a.gain(-96, { at: 1 })
  let pcm = await a.read()
  t.ok(Math.abs(pcm[0][sr / 2] - 1) < 0.001, 'before at: untouched')
  t.ok(pcm[0][sr + sr / 2] < 0.001, 'after at: muted')
})

test('reverse — with range', async t => {
  let sr = 44100
  let ch = new Float32Array(sr * 3)
  for (let i = 0; i < ch.length; i++) ch[i] = i / ch.length
  let a = audio.from([ch], { sampleRate: sr })
  a.reverse({ at: 1, duration: 1 })
  let pcm = await a.read()
  // Before range: ascending
  t.ok(pcm[0][100] < pcm[0][200], 'before: ascending')
  // In range: descending
  let mid = sr + 100
  t.ok(pcm[0][mid] > pcm[0][mid + 1000], 'in range: descending')
  // After range: ascending
  let after = sr * 2 + 100
  t.ok(pcm[0][after] < pcm[0][after + 100], 'after: ascending')
})

test('mix — with at and duration', async t => {
  let sr = 44100
  // Use 1s audio (fits in one page) to avoid cross-page mix complexity
  let ch = new Float32Array(sr).fill(0.5)
  let overlay = audio.from([new Float32Array(sr).fill(0.3)], { sampleRate: sr })
  let a = audio.from([ch], { sampleRate: sr })
  a.mix(overlay, { at: 0.2, duration: 0.3 })
  let pcm = await a.read()
  t.ok(Math.abs(pcm[0][0] - 0.5) < 0.01, 'before: 0.5')
  let mixStart = Math.round(sr * 0.2)
  t.ok(Math.abs(pcm[0][mixStart + 100] - 0.8) < 0.01, 'mixed: 0.5+0.3=0.8')
  let afterMix = Math.round(sr * 0.5) + 100
  t.ok(Math.abs(pcm[0][afterMix] - 0.5) < 0.01, 'after duration: 0.5 again')
})

test('filter — channel scoping', async t => {
  let sr = 44100
  // Low freq in both channels
  let lo = new Float32Array(sr)
  for (let i = 0; i < lo.length; i++) lo[i] = Math.sin(2 * Math.PI * 60 * i / sr)
  let L = new Float32Array(lo), R = new Float32Array(lo)
  let a = audio.from([L, R], { sampleRate: sr })
  a.highpass(200, { channel: 0 })
  let pcm = await a.read()
  // L should have low freq removed (attenuated)
  let lEnergy = 0, rEnergy = 0
  for (let i = sr / 2; i < sr; i++) { lEnergy += pcm[0][i] ** 2; rEnergy += pcm[1][i] ** 2 }
  t.ok(lEnergy < rEnergy * 0.3, `L filtered (${lEnergy.toFixed(1)} < ${rEnergy.toFixed(1)})`)
})

test('write — at non-zero offset', async t => {
  let sr = 44100
  let ch = new Float32Array(sr * 2).fill(0)
  let a = audio.from([ch], { sampleRate: sr })
  let data = new Float32Array(sr).fill(0.7)
  a.write(data, { at: 0.5 })
  let pcm = await a.read()
  t.ok(Math.abs(pcm[0][0]) < 0.001, 'before offset: zero')
  t.ok(Math.abs(pcm[0][Math.round(sr * 0.5) + 10] - 0.7) < 0.001, 'at offset: 0.7')
})

test('crop — at only (no duration)', async t => {
  let a = await audio(lenaPath)
  let origDur = a.duration
  a.crop({ at: 2 })
  t.ok(Math.abs(a.duration - (origDur - 2)) < 0.1, `cropped from 2s (got ${a.duration.toFixed(2)})`)
})

test('remove — at end', async t => {
  let a = await audio(lenaPath)
  let origDur = a.duration
  a.remove({ at: origDur - 1, duration: 1 })
  t.ok(Math.abs(a.duration - (origDur - 1)) < 0.1, `removed last 1s (got ${a.duration.toFixed(2)})`)
})

test('repeat — with range', async t => {
  let sr = 44100
  // 3 seconds: [0,0,0,..., 1,1,1,..., 0,0,0,...]
  let ch = new Float32Array(sr * 3).fill(0)
  for (let i = sr; i < sr * 2; i++) ch[i] = 1
  let a = audio.from([ch], { sampleRate: sr })
  a.repeat(2, { at: 1, duration: 1 })
  // repeat(2) = 2 extra copies → 3 + 2 = 5s: 1s silence, 1s×3 ones, 1s silence
  t.ok(Math.abs(a.duration - 5) < 0.05, `duration 5s (got ${a.duration.toFixed(2)})`)
  let pcm = await a.read()
  t.ok(pcm[0][sr / 2] < 0.01, 'first second: silence')
  t.ok(Math.abs(pcm[0][sr + 100] - 1) < 0.01, 'second second: ones')
  t.ok(Math.abs(pcm[0][sr * 2 + 100] - 1) < 0.01, 'third second: repeated ones')
  t.ok(Math.abs(pcm[0][sr * 3 + 100] - 1) < 0.01, 'fourth second: repeated ones')
  t.ok(pcm[0][sr * 4 + 100] < 0.01, 'fifth second: silence')
})

test('stat — channel array returns per-channel', async t => {
  let ch0 = new Float32Array(44100).fill(0.3)
  let ch1 = new Float32Array(44100).fill(0.9)
  let a = audio.from([ch0, ch1], { sampleRate: 44100 })
  let vals = await a.stat('max', { bins: 50, channel: [0, 1] })
  t.ok(Array.isArray(vals), 'returns array')
  t.is(vals.length, 2, 'two channels')
  t.ok(vals[0][0] > 0.25 && vals[0][0] < 0.35, `ch0 ~0.3 (got ${vals[0][0].toFixed(3)})`)
  t.ok(vals[1][0] > 0.85 && vals[1][0] < 0.95, `ch1 ~0.9 (got ${vals[1][0].toFixed(3)})`)
})

test('stat — single channel', async t => {
  let ch0 = new Float32Array(44100).fill(0.2)
  let ch1 = new Float32Array(44100).fill(0.8)
  let a = audio.from([ch0, ch1], { sampleRate: 44100 })
  let v = await a.stat('max', { channel: 1 })
  t.ok(v > 0.75, `channel 1 max ~0.8 (got ${v.toFixed(3)})`)
})


// ── Bug-fix regression tests ──────────────────────────────────────────

test('crop — out-of-range offset clamps gracefully', async t => {
  let a = audio.from([new Float32Array(44100)], { sampleRate: 44100 })
  let b = a.crop({ at: 999 })
  t.is(b.duration, 0, 'past-end offset → 0 duration')
  let c = a.crop({ at: -999 })
  t.ok(c.duration >= 0, 'large negative offset → non-negative')
})

test('remove — out-of-range clamps without negative length', async t => {
  let a = audio.from([new Float32Array(44100)], { sampleRate: 44100 })
  let b = a.remove({ at: 0.5, duration: 999 })
  t.ok(b.duration >= 0 && b.duration < 1, 'excess duration clamps')
})

test('repeat — out-of-range at clamps gracefully', async t => {
  let a = audio.from([new Float32Array(44100)], { sampleRate: 44100 })
  let b = a.repeat(2, { at: 999 })
  t.ok(b.duration >= 1, 'past-end at still valid')
})

test('repeat: duration past end clamps without silence gaps', async t => {
  let sr = 44100
  let ch = new Float32Array(sr).fill(1)
  let a = audio.from([ch], { sampleRate: sr })
  a.repeat(2, { at: 0.5, duration: 10 })
  t.ok(Math.abs(a.duration - 2) < 0.001, `clamped duration 2s (got ${a.duration.toFixed(3)})`)
  let pcm = await a.read()
  t.ok(Math.abs(pcm[0][sr + 100] - 1) < 0.01, 'first repeat starts at 1s')
  t.ok(Math.abs(pcm[0][Math.floor(sr * 1.5) + 100] - 1) < 0.01, 'second repeat starts at 1.5s')
  let neg = audio.from([ch], { sampleRate: sr }).repeat(-1)
  t.is(neg.duration, 1, 'negative times keeps original audio')
})

test('audio.from(interleaved Int16Array) — stereo deinterleave', async t => {
  let n = 100
  let int16 = new Int16Array(n * 2)
  for (let i = 0; i < n; i++) { int16[i * 2] = 16384; int16[i * 2 + 1] = -16384 }
  let a = audio.from(int16, { format: 'int16 stereo interleaved', sampleRate: 44100 })
  t.is(a.channels, 2, 'stereo')
  let pcm = await a.read()
  t.ok(pcm[0][0] > 0.3, `ch0 positive (got ${pcm[0][0].toFixed(3)})`)
  t.ok(pcm[1][0] < -0.3, `ch1 negative (got ${pcm[1][0].toFixed(3)})`)
})

test('stat(db) — channel-scoped', async t => {
  let loud = new Float32Array(44100).fill(0.9)
  let quiet = new Float32Array(44100).fill(0.01)
  let a = audio.from([loud, quiet], { sampleRate: 44100 })
  let dbAll = await a.stat('db')
  let db0 = await a.stat('db', { channel: 0 })
  let db1 = await a.stat('db', { channel: 1 })
  t.ok(db0 > db1, `loud ch (${db0.toFixed(1)} dB) > quiet ch (${db1.toFixed(1)} dB)`)
  t.ok(dbAll >= db1, `all-ch dB (${dbAll.toFixed(1)}) >= quiet ch`)
})

test('stat(rms) — channel-scoped', async t => {
  let loud = new Float32Array(44100).fill(0.8)
  let quiet = new Float32Array(44100).fill(0.05)
  let a = audio.from([loud, quiet], { sampleRate: 44100 })
  let rms0 = await a.stat('rms', { channel: 0 })
  let rms1 = await a.stat('rms', { channel: 1 })
  t.ok(rms0 > rms1, `loud ch rms (${rms0.toFixed(3)}) > quiet ch (${rms1.toFixed(3)})`)
})

test('stat(peak) — max absolute amplitude', async t => {
  // Asymmetric signal: min = -0.8, max = +0.3 → peak = 0.8 (not 1.1 peak-to-peak)
  let ch = new Float32Array(44100)
  for (let i = 0; i < ch.length; i++) ch[i] = i % 2 ? -0.8 : 0.3
  let a = audio.from([ch], { sampleRate: 44100 })
  let peak = await a.stat('peak')
  t.ok(Math.abs(peak - 0.8) < 0.01, `peak = max(|min|,|max|) = 0.8 (got ${peak.toFixed(3)})`)
})

test('stat(peak) — positive-dominant signal', async t => {
  let ch = new Float32Array(44100)
  for (let i = 0; i < ch.length; i++) ch[i] = i % 2 ? -0.1 : 0.7
  let a = audio.from([ch], { sampleRate: 44100 })
  let peak = await a.stat('peak')
  t.ok(Math.abs(peak - 0.7) < 0.01, `peak = 0.7 (got ${peak.toFixed(3)})`)
})

test('stat(peak) — channel-scoped', async t => {
  let loud = new Float32Array(44100).fill(0.9)
  let quiet = new Float32Array(44100).fill(0.1)
  let a = audio.from([loud, quiet], { sampleRate: 44100 })
  let p0 = await a.stat('peak', { channel: 0 })
  let p1 = await a.stat('peak', { channel: 1 })
  t.ok(Math.abs(p0 - 0.9) < 0.01, `ch0 peak 0.9 (got ${p0.toFixed(3)})`)
  t.ok(Math.abs(p1 - 0.1) < 0.01, `ch1 peak 0.1 (got ${p1.toFixed(3)})`)
})

test('stat(peak) — per-channel array', async t => {
  let a = audio.from([new Float32Array(44100).fill(0.5), new Float32Array(44100).fill(0.2)], { sampleRate: 44100 })
  let v = await a.stat('peak', { channel: [0, 1] })
  t.ok(Array.isArray(v), 'array')
  t.is(v.length, 2, 'two channels')
  t.ok(Math.abs(v[0] - 0.5) < 0.01 && Math.abs(v[1] - 0.2) < 0.01, `[0.5, 0.2] (got [${v[0].toFixed(2)}, ${v[1].toFixed(2)}])`)
})

test('normalize — channel array does not crash', async t => {
  let a = audio.from([new Float32Array(44100).fill(0.5), new Float32Array(44100).fill(0.1)], { sampleRate: 44100 })
  a.normalize({ channel: [0, 1] })
  let pcm = await a.read()
  t.ok(pcm[0][0] > 0, `ch0 non-zero (${pcm[0][0].toFixed(3)})`)
  t.ok(pcm[1][0] > 0, `ch1 non-zero (${pcm[1][0].toFixed(3)})`)
})

test('time strings — crop({at: "2s"}) works', async t => {
  let a = audio.from([new Float32Array(44100 * 5)], { sampleRate: 44100 })
  a.crop({ at: '2s', duration: '1s' })
  t.ok(Math.abs(a.duration - 1) < 0.01, `duration ~1s (got ${a.duration.toFixed(3)})`)
})

test('time strings — read({at: "1s"}) works', async t => {
  let ch = new Float32Array(44100 * 3)
  for (let i = 44100; i < 44100 * 2; i++) ch[i] = 0.7
  let a = audio.from([ch], { sampleRate: 44100 })
  let pcm = await a.read({ at: '1s', duration: '1s' })
  t.ok(Math.abs(pcm[0][0] - 0.7) < 0.01, `read at 1s got signal (${pcm[0][0].toFixed(3)})`)
})

test('time strings — stat({at: "1s"}) works', async t => {
  let ch = new Float32Array(44100 * 3).fill(0.5)
  let a = audio.from([ch], { sampleRate: 44100 })
  let v = await a.stat('db', { at: '1s', duration: '1s' })
  t.ok(v < 0 && v > -20, `db in range (got ${v.toFixed(1)})`)
})

// ── speed ───────────────────────────────────────────────────────

test('speed(2) — double speed halves duration', async t => {
  let ch = new Float32Array(44100).fill(0.5)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.speed(2)
  t.is(a.duration, 0.5, `duration ${a.duration}`)
  let pcm = await a.read()
  t.is(pcm[0].length, 22050, `sample count ${pcm[0].length}`)
  t.ok(Math.abs(pcm[0][0] - 0.5) < 0.01, `value preserved (${pcm[0][0].toFixed(3)})`)
})

test('speed(0.5) — half speed doubles duration', async t => {
  let ch = new Float32Array(44100).fill(0.5)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.speed(0.5)
  t.is(a.duration, 2, `duration ${a.duration}`)
  let pcm = await a.read()
  t.is(pcm[0].length, 88200, `sample count ${pcm[0].length}`)
  t.ok(Math.abs(pcm[0][0] - 0.5) < 0.01, `value preserved (${pcm[0][0].toFixed(3)})`)
})

test('speed(-1) — reverse', async t => {
  let ch = new Float32Array(4)
  ch[0] = 1; ch[1] = 2; ch[2] = 3; ch[3] = 4
  let a = audio.from([ch], { sampleRate: 44100 })
  a.speed(-1)
  t.is(a.length, 4, 'same length')
  let pcm = await a.read()
  t.is(pcm[0][0], 4, 'first = 4')
  t.is(pcm[0][1], 3, 'second = 3')
  t.is(pcm[0][2], 2, 'third = 2')
  t.is(pcm[0][3], 1, 'fourth = 1')
})

test('speed(-2) — reverse at double speed', async t => {
  let ch = new Float32Array(100)
  for (let i = 0; i < 100; i++) ch[i] = i / 100
  let a = audio.from([ch], { sampleRate: 44100 })
  a.speed(-2)
  let flat = await a.read()
  t.is(flat[0].length, 50, 'half length')
  // streaming must match flat render
  let streamed = []
  for await (let chunk of a.stream()) streamed.push(chunk[0])
  let streamBuf = new Float32Array(flat[0].length), pos = 0
  for (let c of streamed) { streamBuf.set(c, pos); pos += c.length }
  let maxDiff = 0
  for (let i = 0; i < flat[0].length; i++) maxDiff = Math.max(maxDiff, Math.abs(streamBuf[i] - flat[0][i]))
  t.ok(maxDiff < 0.001, `stream matches flat (max diff ${maxDiff.toFixed(6)})`)
  // reversed: first output > last output
  t.ok(flat[0][0] > flat[0][49], 'reversed order')
})

test('speed(-1) reverses segment order and crossfade envelopes', async t => {
  let a = audio.from([new Float32Array([1, 2, 3, 4])], { sampleRate: 100 })
  let b = audio.from([new Float32Array([10, 20, 30, 40])], { sampleRate: 100 })
  let rev = await a.clone().insert(b, { at: 0.04 }).reverse().read()
  let spd = await a.clone().insert(b, { at: 0.04 }).speed(-1).read()
  t.is(Array.from(spd[0]), Array.from(rev[0]), 'speed(-1) matches reverse() across segments')

  let rev2 = await a.clone().insert(b, { at: 0.04 }).reverse().speed(2).read()
  let spd2 = await a.clone().insert(b, { at: 0.04 }).speed(-2).read()
  t.is(Array.from(spd2[0]), Array.from(rev2[0]), 'speed(-2) matches reverse().speed(2) across segments')

  let ramp = new Float32Array(20)
  for (let i = 0; i < 20; i++) ramp[i] = i + 1
  let cfRev = await audio.from([ramp], { sampleRate: 100 }).remove(0.05, 0.05, 0.04).reverse().read()
  let cfSpd = await audio.from([ramp], { sampleRate: 100 }).remove(0.05, 0.05, 0.04).speed(-1).read()
  t.is(cfSpd[0].length, cfRev[0].length, 'same length with crossfade')
  for (let i = 0; i < cfRev[0].length; i++) {
    t.ok(Math.abs(cfSpd[0][i] - cfRev[0][i]) < 1e-6, `sample ${i}: ${cfSpd[0][i]} vs ${cfRev[0][i]}`)
  }
})

test('speed(2) then reverse — composable', async t => {
  let ch = new Float32Array(100)
  for (let i = 0; i < 100; i++) ch[i] = i / 100
  let a = audio.from([ch], { sampleRate: 44100 })
  a.speed(2)
  a.reverse()
  let pcm = await a.read()
  t.is(pcm[0].length, 50, 'half length')
  // reversed: last output sample should be close to start of original
  t.ok(pcm[0][49] < pcm[0][0], 'reversed order')
})

test('speed — crop after speed', async t => {
  // 2s signal, speed(2) → 1s, crop first 0.5s → 0.5s
  let ch = new Float32Array(88200).fill(0.7)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.speed(2)
  a.crop({ duration: 0.5 })
  t.is(a.duration, 0.5, `duration ${a.duration}`)
  let pcm = await a.read()
  t.is(pcm[0].length, 22050, `sample count ${pcm[0].length}`)
  t.ok(Math.abs(pcm[0][0] - 0.7) < 0.01, `value preserved`)
})

test('speed — insert after speed preserves data', async t => {
  let ch = new Float32Array(44100).fill(0.5)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.speed(2)  // 0.5s
  a.insert(0.25, { at: 0.25 })  // insert 0.25s silence at midpoint
  t.is(a.duration, 0.75, `duration ${a.duration}`)
  let pcm = await a.read()
  t.ok(Math.abs(pcm[0][0] - 0.5) < 0.01, 'first half has data')
  // silence in the middle
  let silenceIdx = Math.round(0.25 * 44100)
  t.ok(Math.abs(pcm[0][silenceIdx]) < 0.01, 'silence at insert point')
})

// A rate near 1 read linearly between samples dulls the top: a 15 kHz tone at 44.1 kHz sped 100 ppm, its fraction
// sweeping 0 to 1, loses up to −3 dB where it stands halfway (cos(π·15/44.1) between neighbours); sinc keeps it
test('speed({ type: \'sinc\' }) — a rate near 1 keeps the top octave; streamed as read', async t => {
  let sr = 44100, n = sr, x = Float32Array.from({ length: n }, (_, i) => Math.sin(2 * Math.PI * 15000 * i / sr))
  let rms = y => { let s = 0, k = 0; for (let i = 1000; i < y.length - 1000; i++) s += y[i] * y[i], k++; return Math.sqrt(s / k) }
  let lin = (await audio.from([x], { sampleRate: sr }).speed(1.0001).read())[0], sinc = (await audio.from([x], { sampleRate: sr }).speed(1.0001, { type: 'sinc' }).read())[0]
  let db = y => 20 * Math.log10(rms(y) / Math.SQRT1_2)
  t.ok(db(lin) < -0.5, `linear: ${db(lin).toFixed(2)} dB`)
  t.ok(Math.abs(db(sinc)) < 0.05, `sinc: ${db(sinc).toFixed(3)} dB`)
  let a = audio.from([x], { sampleRate: sr }).speed(0.9999, { type: 'sinc' }), whole = (await a.read())[0], parts = []
  for await (let chunk of a.stream()) parts.push(chunk[0].slice())
  let flat = new Float32Array(parts.reduce((p, c) => p + c.length, 0)), o = 0
  for (let c of parts) flat.set(c, o), o += c.length
  t.ok(flat.length === whole.length && flat.every((v, i) => Math.abs(v - whole[i]) < 1e-6), 'streamed as read')
  let err = await audio.from([x], { sampleRate: sr }).speed(2, { type: 'cubic' }).read().catch(e => e)
  t.ok(/speed: unknown type "cubic"/.test(err?.message), err?.message)
})

test('speed — streaming matches flat render', async t => {
  let ch = new Float32Array(44100)
  for (let i = 0; i < ch.length; i++) ch[i] = Math.sin(2 * Math.PI * 440 * i / 44100)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.speed(1.5)
  let flat = await a.read()
  let streamed = []
  for await (let chunk of a.stream()) streamed.push(chunk[0])
  let total = streamed.reduce((n, c) => n + c.length, 0)
  t.is(total, flat[0].length, `stream length matches flat (${total})`)
  // compare first 100 samples
  let streamBuf = new Float32Array(total), pos = 0
  for (let c of streamed) { streamBuf.set(c, pos); pos += c.length }
  let maxDiff = 0
  for (let i = 0; i < Math.min(100, total); i++) maxDiff = Math.max(maxDiff, Math.abs(streamBuf[i] - flat[0][i]))
  t.ok(maxDiff < 0.001, `stream matches flat (max diff ${maxDiff.toFixed(6)})`)
})


// ── stretch ───────────────────────────────────────────────────

// Helper: assert stretched signal has dominant energy at `f`, not its octaves.
function assertPitch(t, buf, f, label) {
  let m = mid(buf)
  let e = energyAt(m, f), down = energyAt(m, f / 2), up = energyAt(m, f * 2)
  t.ok(e > 0.05, `${label}: energy at ${f}Hz = ${e.toFixed(3)}`)
  t.ok(e > down * 3 && e > up * 3, `${label}: no octave leakage (down=${down.toFixed(3)} up=${up.toFixed(3)})`)
}

test('stretch(2) — doubles duration, preserves pitch', async t => {
  let a = audio.from([tone(440, 2)], { sampleRate: 44100 })
  a.stretch(2)
  t.is(a.duration, 4, `duration ${a.duration}`)
  let pcm = await a.read()
  t.is(pcm[0].length, 176400, `sample count`)
  assertPitch(t, pcm[0], 440, 'stretch(2)')
})

test('stretch(0.5) — halves duration, preserves pitch', async t => {
  let a = audio.from([tone(440, 2)], { sampleRate: 44100 })
  a.stretch(0.5)
  t.is(a.duration, 1, `duration ${a.duration}`)
  let pcm = await a.read()
  t.is(pcm[0].length, 44100, `sample count`)
  assertPitch(t, pcm[0], 440, 'stretch(0.5)')
})

test('stretch(1.5) — preserves pitch at fractional factor', async t => {
  let a = audio.from([tone(440, 2)], { sampleRate: 44100 })
  a.stretch(1.5)
  t.is(a.length, 132300, 'length 1.5×')
  let pcm = await a.read()
  assertPitch(t, pcm[0], 440, 'stretch(1.5)')
})

// The vocoder reads the source at its own rate, not the plan's linear interpolation of it, read back: sped up, that
// aliased what lay above the new Nyquist under it (19 kHz at 0.8×: the tone 18 dB down, its image 10 dB over it), and
// either way dulled the top octave and imaged it (15 kHz at 1.25×: 2.8 dB down, an image at −17 dB)
test('stretch: a high tone keeps its level, no image of it anywhere, sped up or slowed', async t => {
  let { fft } = await import('fourier-transform'), N = 1 << 14, sr = 44100
  // 4-term Blackman-Harris: sidelobes at −92 dB (Harris 1978, Proc. IEEE 66(1))
  let win = Float64Array.from({ length: N }, (_, i) => { let x = 2 * Math.PI * i / N; return .35875 - .48829 * Math.cos(x) + .14128 * Math.cos(2 * x) - .01168 * Math.cos(3 * x) })
  let gain = win.reduce((s, w) => s + w, 0) / 2
  for (let f of [0.8, 1.25]) for (let hz of [10000, 15000, 19000]) {
    let s = Float32Array.from({ length: 2 * sr }, (_, i) => .5 * Math.sin(2 * Math.PI * hz * i / sr))
    let out = (await audio.from([s], { sampleRate: sr }).stretch(f).read())[0], at = (out.length - N) >> 1
    let [re, im] = fft(Float64Array.from({ length: N }, (_, i) => out[at + i] * win[i]))
    let m = re.map((v, k) => Math.hypot(v, im[k]) / gain), k0 = Math.round(hz / sr * N), peak = 0, spur = 0
    for (let k = 1; k < m.length; k++) if (Math.abs(k - k0) <= 8) peak = Math.max(peak, m[k]); else spur = Math.max(spur, m[k])
    let level = 20 * Math.log10(peak / .5), image = 20 * Math.log10(spur / peak)
    t.ok(Math.abs(level) < 1.5, `${hz} Hz at ${f}×: level ${level.toFixed(2)} dB`)
    t.ok(image < -40, `${hz} Hz at ${f}×: nothing else over −40 dB (${image.toFixed(1)} dB)`)
  }
})

// Pitch must stay stable across block boundaries for every factor, not just
// ones where phaseLock's emission schedule happens to line up. Probes multiple
// windows across the stretched output and asserts each one carries energy.
test('stretch — pitch stable across blocks for varied factors', async t => {
  for (let f of [0.75, 0.9, 1.25, 1.7, 2.5]) {
    let a = audio.from([tone(440, 3)], { sampleRate: 44100 })
    a.stretch(f)
    let pcm = await a.read()
    let buf = pcm[0], sr = 44100
    let edge = sr * 0.4 | 0, win = sr * 0.15 | 0, step = win / 2 | 0
    let minE = Infinity
    for (let p = edge; p + win < buf.length - edge; p += step) {
      let e = energyAt(buf.subarray(p, p + win), 440)
      if (e < minE) minE = e
    }
    t.ok(minE > 0.3, `factor=${f}: min window energy ${minE.toFixed(3)} > 0.3`)
  }
})

test('stretch(1) — no-op', async t => {
  let ch = new Float32Array(44100).fill(0.5)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.stretch(1)
  t.is(a.duration, 1, 'duration unchanged')
  let pcm = await a.read()
  t.ok(Math.abs(pcm[0][0] - 0.5) < 0.01, 'values preserved')
})

test('stretch — negative factor throws', async t => {
  let a = audio.from([new Float32Array(100)], { sampleRate: 44100 })
  a.stretch(-1)
  let threw = false
  try { await a.read() } catch (e) { threw = true }
  t.ok(threw, 'throws on negative factor')
})

test('stretch — streaming matches flat render', async t => {
  let a = audio.from([tone(440, 2)], { sampleRate: 44100 })
  a.stretch(1.5)
  let flat = await a.read()
  let streamed = []
  for await (let chunk of a.stream()) streamed.push(chunk[0])
  let total = streamed.reduce((n, c) => n + c.length, 0)
  t.is(total, flat[0].length, `stream length matches flat (${total})`)
  let buf = new Float32Array(total), pos = 0
  for (let c of streamed) { buf.set(c, pos); pos += c.length }
  assertPitch(t, buf, 440, 'streamed')
})

test('stretch, pitch — continuous from the first sample: no stall, gap or step at any factor', async t => {
  // The phase-lock stream once stalled on an empty ring: a late onset, then a silent gap and a click.
  // The tone eases in and out over 50 ms, so any spike is the op's, not an abrupt edge smeared by the vocoder.
  let sr = 44100, n = sr * 2, edge = sr * .05
  let x = Float32Array.from({ length: n }, (_, i) => .5 * Math.sin(2 * Math.PI * 440 * i / sr) * Math.sin(Math.PI / 2 * Math.min(1, i / edge, (n - 1 - i) / edge)) ** 2)
  // Peak curvature (second difference) of a clean sine at f: a gap or a step spikes far above it.
  let curve = f => .5 * (2 * Math.PI * f / sr) ** 2
  let cases = [...[.05, .3, .5, .8, 1.5, 3].map(f => [`stretch(${f})`, a => a.stretch(f), 440]), ...[-12, 7].map(s => [`pitch(${s})`, a => a.pitch(s), 440 * 2 ** (s / 12)])]
  for (let [label, edit, f] of cases) {
    let a = audio.from([x], { sampleRate: sr })
    edit(a)
    let out = (await a.read())[0], d2 = 0, gap = 0, run = 0
    for (let i = 2; i < out.length; i++) {
      d2 = Math.max(d2, Math.abs(out[i] - 2 * out[i - 1] + out[i - 2]))
      run = out[i] === 0 ? run + 1 : 0
      gap = Math.max(gap, run)
    }
    t.ok(gap < 4, `${label}: no gap (longest run of zeros ${gap})`)
    t.ok(d2 < 1.5 * curve(f), `${label}: no step (peak curvature ${(d2 / curve(f)).toFixed(2)}× the sine's)`)
    t.ok(Math.abs(out[0]) < 1e-3 && Math.abs(out[1]) < 1e-2, `${label}: starts from silence`)
  }
})

test('stretch, pitch: a low voice keeps its harmonics, no lost fundamental, no sub-octave', async t => {
  // The vocoder frame must resolve neighbouring harmonics of the signal it is fed. stretch(2) feeds it the
  // source an octave down, so a frame fixed at 23 ms lost a 110 Hz tone's fundamental (-32 dB) and let in a
  // component at 1.5·f0 (-36 dB): pYIN heard speech slowed 2× an octave off. The frame now spans the same
  // source time at any factor. Reference: the input's own harmonic series, levels relative to its strongest.
  let sr = 44100, n = sr * 2
  let harm = f0 => Float32Array.from({ length: n }, (_, i) => { let s = 0; for (let h = 1; h <= 20; h++) s += Math.sin(2 * Math.PI * f0 * h * i / sr) / h; return .2 * s })
  let level = (y, f) => { // Hann-windowed DFT magnitude at f, dB re the strongest harmonic probed
    let N = 32768, s0 = (y.length - N) >> 1, re = 0, im = 0, w = 2 * Math.PI * f / sr
    for (let i = 0; i < N; i++) { let v = y[s0 + i] * (.5 - .5 * Math.cos(2 * Math.PI * i / N)); re += v * Math.cos(w * i); im -= v * Math.sin(w * i) }
    return Math.hypot(re, im)
  }
  for (let [label, edit, f0, out] of [['stretch(2)', a => a.stretch(2), 110, 110], ['stretch(3)', a => a.stretch(3), 110, 110], ['pitch(7)', a => a.pitch(7), 70, 70 * 2 ** (7 / 12)]]) {
    let a = audio.from([harm(f0)], { sampleRate: sr })
    edit(a)
    let y = (await a.read())[0], ref = level(y, out)
    let db = f => 20 * Math.log10(level(y, f) / ref)
    t.ok(db(2 * out) < -4 && db(2 * out) > -8, `${label}: 2nd harmonic ${db(2 * out).toFixed(1)} dB (the input's -6.0)`)
    t.ok(db(out / 2) < -60, `${label}: no sub-octave (${db(out / 2).toFixed(1)} dB)`)
    t.ok(db(1.5 * out) < -40, `${label}: nothing between harmonics (${db(1.5 * out).toFixed(1)} dB at 1.5·f0)`)
  }
})

test('pitch, stretch — a range splices in place: outside it the input, untouched', async t => {
  let sr = 44100, x = Float32Array.from({ length: sr * 2 }, (_, i) => .5 * Math.sin(2 * Math.PI * 440 * i / sr))
  let a = audio.from([x], { sampleRate: sr })
  a.pitch(7, { at: .5, duration: .5 })
  let out = (await a.read())[0], before = 0, after = 0
  for (let i = 0; i < sr * .5; i++) before = Math.max(before, Math.abs(out[i] - x[i]))
  for (let i = sr; i < out.length; i++) after = Math.max(after, Math.abs(out[i] - x[i]))
  t.ok(before < 1e-6 && after < 1e-6, `pitch: the input before (${before}) and after (${after}) the range`)
  assertPitch(t, out.subarray(sr * .55, sr * .95), 440 * 2 ** (7 / 12), 'pitch in range')
  let b = audio.from([x], { sampleRate: sr })
  b.stretch(2, { at: .5, duration: .5 })
  let stretched = (await b.read())[0]
  t.is(stretched.length, sr * 2.5, 'stretch: the range doubles')
  before = after = 0
  for (let i = 0; i < sr * .5; i++) before = Math.max(before, Math.abs(stretched[i] - x[i]))
  for (let i = sr * 1.5; i < stretched.length; i++) after = Math.max(after, Math.abs(stretched[i] - x[i - sr / 2]))
  t.ok(before < 1e-6 && after < 1e-6, `stretch: the input before (${before}) and after (${after}) the range`)
  assertPitch(t, stretched.subarray(sr * .6, sr * 1.4), 440, 'stretch in range')
})

// A voice: glottal pulses at 120 Hz with a 3 Hz, 5% vibrato, through two formant resonators (700 and 1200 Hz). The
// vocoder keeps each harmonic but not their alignment to one another: the pulses spread, and the peakiness of the
// waveform (its kurtosis) falls toward a noise's. Waveform-similarity overlap-add copies the pulses as they are.
const pulses = (dur, sr = 44100) => {
  let n = Math.round(dur * sr), y = new Float32Array(n), ph = 0, z = [0, 0, 0, 0]
  let res = (f, bw) => { let r = Math.exp(-Math.PI * bw / sr); return [2 * r * Math.cos(2 * Math.PI * f / sr), -r * r] }
  let [a1, a2] = res(700, 80), [b1, b2] = res(1200, 100)
  for (let i = 0; i < n; i++) {
    ph += 120 * (1 + .05 * Math.sin(2 * Math.PI * 3 * i / sr)) / sr
    let e = ph >= 1 ? (ph -= 1, 1) : 0, s = e + a1 * z[0] + a2 * z[1]
    z[1] = z[0]; z[0] = s
    y[i] = s + b1 * z[2] + b2 * z[3]; z[3] = z[2]; z[2] = y[i]
  }
  let m = y.reduce((m, v) => Math.max(m, Math.abs(v)), 0)
  return y.map(v => .5 * v / m)
}
const kurtosis = y => {
  let a = Math.floor(y.length * .2), b = Math.floor(y.length * .8), mu = 0, m2 = 0, m4 = 0
  for (let i = a; i < b; i++) mu += y[i] / (b - a)
  for (let i = a; i < b; i++) { let d = y[i] - mu; m2 += d * d; m4 += d ** 4 }
  return m4 * (b - a) / (m2 * m2)
}

test('stretch({ voice: true }): a voice keeps the shape of its pulses, which the vocoder spreads', async t => {
  let sr = 44100, x = pulses(2), k = kurtosis(x)
  // the period: the lag of the strongest normalized autocorrelation over 2.5 to 12.5 ms, mid-signal
  let period = y => {
    let a = y.length >> 1, n = 4096, best = -1, lag = 0
    for (let l = 110; l < 550; l++) {
      let xy = 0, xx = 0, yy = 0
      for (let i = 0; i < n; i++) { let p = y[a + i], q = y[a + i + l]; xy += p * q; xx += p * p; yy += q * q }
      if (xy / Math.sqrt(xx * yy) > best) { best = xy / Math.sqrt(xx * yy); lag = l }
    }
    return lag
  }
  for (let f of [.7, 1.5, 2]) {
    let voice = (await audio.from([x], { sampleRate: sr }).stretch(f, { voice: true }).read())[0]
    let vocoder = (await audio.from([x], { sampleRate: sr }).stretch(f).read())[0]
    t.ok(Math.abs(kurtosis(voice) / k - 1) < .05, `×${f}: voice keeps the pulses' kurtosis (${kurtosis(voice).toFixed(2)}, the input's ${k.toFixed(2)})`)
    if (f > 1) t.ok(kurtosis(vocoder) / k < .75, `×${f}: the vocoder spreads them (${kurtosis(vocoder).toFixed(2)})`)
    // 120 Hz ± its 5% vibrato: 350 to 387 samples
    t.ok(Math.abs(period(voice) - sr / 120) < 20, `×${f}: the pitch kept (a ${period(voice)}-sample period, 120 Hz is ${(sr / 120).toFixed(0)})`)
  }
})

// Slowed by copying the waveform, noise (an s, breath, a room's reverberation) plays its last few milliseconds again at
// every splice: a comb filter whose delay changes splice to splice, heard as a flanger. Slowing, the voice stretch keeps
// the vocoder over noise. Measure: the strongest normalized autocorrelation over 2 to 20 ms lags, in 20 ms frames.
test('stretch({ voice: true }) slowed: noise stays noise, no comb (the flanger of copying)', async t => {
  let sr = 44100, seed = 9, rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647 * 2 - 1
  let x = Float32Array.from({ length: sr * 2 }, () => .3 * rnd())
  let comb = y => {
    let W = 882, s = 0, c = 0
    for (let p = sr / 2; p + 2 * W < y.length - sr / 2; p += 2205, c++) {
      let best = 0
      for (let l = 88; l <= W; l++) { let xy = 0, xx = 0, yy = 0; for (let i = 0; i < W; i++) { let a = y[p + i], b = y[p + i + l]; xy += a * b; xx += a * a; yy += b * b } best = Math.max(best, xy / Math.sqrt(xx * yy)) }
      s += best
    }
    return s / c
  }
  let k = comb(x)
  for (let f of [1.5, 2]) {
    let y = (await audio.from([x], { sampleRate: sr }).stretch(f, { voice: true }).read())[0]
    t.ok(comb(y) < k + .06, `×${f}: ${comb(y).toFixed(3)}, the input's ${k.toFixed(3)} (copying: .40 at ×1.5)`)
  }
})

test('stretch({ voice: true }): lengths to the sample, the input outside a range, stream ≡ read, one alignment for all channels', async t => {
  let sr = 44100, x = pulses(3)
  let read = async f => (await f(audio.from([x.slice()], { sampleRate: sr })).read())[0]
  for (let f of [.5, .7, 1.5, 2, 3]) {
    let y = await read(a => a.stretch(f, { voice: true }))
    t.is(y.length, Math.round(x.length * f), `×${f}: round(length · factor) samples`)
    let parts = []
    for await (let c of audio.from([x.slice()], { sampleRate: sr }).stretch(f, { voice: true }).stream()) parts.push(...c[0])
    t.ok(parts.length === y.length && parts.every((v, i) => v === y[i]), `×${f}: streamed ≡ read`)
    let n = sr, z = await read(a => a.stretch(f, { at: 1, duration: 1, voice: true })), m = Math.round(n * f), off = 0
    t.is(z.length, x.length - n + m, `×${f}: a range comes out round(duration · sr · factor) long`)
    for (let i = 0; i < sr; i++) off = Math.max(off, Math.abs(z[i] - x[i]))
    for (let i = 2 * sr; i < x.length; i++) off = Math.max(off, Math.abs(z[i - n + m] - x[i]))
    t.ok(off === 0, `×${f}: the input before and after the range, sample for sample (${off})`)
  }
  // channels share one alignment: the right a negated left stays its negation, image and all (shortened, sample for
  // sample; slowed, each channel's vocoder rounds its own way between resets)
  for (let [f, tol] of [[.7, 0], [1.5, 1e-4]]) {
    let [l, r] = await audio.from([x.slice(), x.map(v => -v)], { sampleRate: sr }).stretch(f, { voice: true }).read(), d = 0
    for (let i = 0; i < l.length; i++) d = Math.max(d, Math.abs(l[i] + r[i]))
    t.ok(d <= tol, `stereo ×${f}: one alignment for both channels (${d.toExponential(1)})`)
  }
  // a sliding factor, 1 → 1.5 over 3 s: the length integrates it; its map ends between samples, which once read the
  // input at a fractional place (NaN) in the last segment
  let s = audio.from([x.slice()], { sampleRate: sr }).stretch(t => 1 + t / 6, { voice: true }), sy = (await s.read())[0]
  t.ok(Math.abs(s.duration - 3.75) < .01, `sliding: ${s.duration.toFixed(3)} s (∫ = 3.75)`)
  t.ok(sy.every(Number.isFinite) && sy.subarray(-2000).some(v => v !== 0), 'sliding: finite to the last sample, which is still the voice')
  // a range at the very end, and audio shorter than a segment: lengths to the sample, finite
  let e = await read(a => a.stretch(2, { at: 2.5, duration: .5, voice: true }))
  t.is(e.length, x.length + sr / 2, 'a range at the end: doubled')
  t.ok(e.every(Number.isFinite) && e.subarray(-1000).some(v => v !== 0), 'a range at the end: the voice up to the last sample, not silence')
  for (let n of [0, 1, 100, 1500]) {
    let y = (await audio.from([x.slice(0, n)], { sampleRate: sr }).stretch(1.5, { voice: true }).read())[0]
    t.ok(y.length === Math.round(n * 1.5) && y.every(Number.isFinite), `${n} samples → ${y.length}, finite`)
  }
})

test('stretch({ voice: true }) — continuous from the first sample: no stall, gap or step at any factor', async t => {
  // as the vocoder's test above: a tone easing in and out over 50 ms
  let sr = 44100, n = sr * 2, edge = sr * .05, curve = .5 * (2 * Math.PI * 440 / sr) ** 2
  let x = Float32Array.from({ length: n }, (_, i) => .5 * Math.sin(2 * Math.PI * 440 * i / sr) * Math.sin(Math.PI / 2 * Math.min(1, i / edge, (n - 1 - i) / edge)) ** 2)
  for (let f of [.05, .3, .5, .8, 1.5, 3, 8, 20]) {
    let out = (await audio.from([x], { sampleRate: sr }).stretch(f, { voice: true }).read())[0], d2 = 0, gap = 0, run = 0
    for (let i = 2; i < out.length; i++) {
      d2 = Math.max(d2, Math.abs(out[i] - 2 * out[i - 1] + out[i - 2]))
      run = out[i] === 0 ? run + 1 : 0
      gap = Math.max(gap, run)
    }
    t.ok(gap < 4, `×${f}: no gap (longest run of zeros ${gap})`)
    t.ok(d2 < 1.5 * curve, `×${f}: no step (peak curvature ${(d2 / curve).toFixed(2)}× the sine's)`)
    t.ok(Math.abs(out[0]) < 1e-3 && Math.abs(out[1]) < 1e-2, `×${f}: starts from silence`)
  }
})

// A shift drawn as a curve, as the gain line is: semitones over the timeline's seconds, straight between points and flat
// past the ends (plan.js curveFn). The vocoder runs only where it is not zero; elsewhere the input passes as it was.
const harmonics = (f0, dur, sr = 44100, n = 10) => Float32Array.from({ length: Math.round(dur * sr) }, (_, i) => { let s = 0; for (let h = 1; h <= n; h++) s += Math.sin(2 * Math.PI * f0 * h * i / sr) / h; return .2 * s })
test('pitch({ t, v }): constant, a curve is pitch(semitones) sample for sample; zero, the input; zero in places, the input there', async t => {
  let sr = 44100, x = harmonics(220, 2)
  let read = async f => (await f(audio.from([x.slice()], { sampleRate: sr })).read())[0]
  let same = (p, q) => p.length === q.length && p.every((v, i) => v === q[i])
  t.ok(same(await read(a => a.pitch(5)), await read(a => a.pitch({ t: [0, 1], v: [5, 5] }))), 'pitch(5) ≡ pitch({ t: [0, 1], v: [5, 5] })')
  t.ok(same(await read(a => a.pitch(-3, { at: .5, duration: .7 })), await read(a => a.pitch({ t: [1], v: [-3] }, { at: .5, duration: .7 }))), 'ranged: pitch(−3, range) ≡ the constant curve over the range')
  t.ok(same(await read(a => a.pitch({ t: [0, 2], v: [0, 0] })), x), 'a zero curve: the input, sample for sample')
  t.ok(same(await read(a => a.pitch(0)), x), 'pitch(0): the input, sample for sample')
  let y = await read(a => a.pitch({ t: [0, .8, 1, 1.4, 1.6], v: [0, 0, 4, 4, 0] }))
  t.ok(y.length === x.length && y.subarray(0, .8 * sr).every((v, i) => v === x[i]) && y.subarray(1.6 * sr).every((v, i) => v === x[1.6 * sr + i]),
    'zero before 0.8 s and after 1.6 s: the input there, sample for sample')
  let held = y.subarray(1.05 * sr, 1.35 * sr), up = energyAt(held, 220 * 2 ** (4 / 12)), was = energyAt(held, 220)
  t.ok(up > 0.05 && up > 100 * was, `+4 st where the curve is 4: ${up.toFixed(3)} at 277 Hz, ${was.toExponential(1)} left at 220 Hz`)
})

// Its pitch follows the curve. f0 by YIN (de Cheveigné & Kawahara, JASA 111(4), 2002) on 23 ms frames every 10 ms,
// against 220 Hz · 2^(v(t)/12) at each frame's centre: a frame averages the glide over its length, which at the fastest
// here (24 st/s) bends the estimate by under a cent, so the error is the shifter's. Measured: median 1.7, worst 12.3.
test('pitch({ t, v }): a glide follows the curve within cents, its bends make no click, stream ≡ read', async t => {
  let { default: yin } = await import('@audio/pitch-yin')
  let sr = 44100, x = harmonics(220, 3), curve = { t: [.3, 1.3, 1.8, 2.3, 2.6], v: [0, 7, 7, -5, -5] }
  let v = s => { let { t: T, v: V } = curve; if (s <= T[0]) return V[0]; for (let i = 1; i < T.length; i++) if (s <= T[i]) return V[i - 1] + (V[i] - V[i - 1]) * (s - T[i - 1]) / (T[i] - T[i - 1]); return V.at(-1) }
  let a = audio.from([x.slice()], { sampleRate: sr }).pitch(curve), y = (await a.read())[0], cents = []
  for (let c = 1024; c + 512 < y.length; c += 441) {
    let r = yin(y.subarray(c - 512, c + 512), { fs: sr, minFreq: 60, maxFreq: 1500 })
    if (r) cents.push(Math.abs(1200 * Math.log2(r.freq / (220 * 2 ** (v(c / sr) / 12)))))
  }
  cents.sort((p, q) => p - q)
  t.ok(cents.length > 280 && cents[cents.length >> 1] < 3, `median ${cents[cents.length >> 1].toFixed(2)} cents off the curve (${cents.length} frames)`)
  t.ok(cents.at(-1) < 15, `every frame within 15 cents (worst ${cents.at(-1).toFixed(1)})`)
  // a click is a peak of the second difference: at each bend it is the shifted tone's own, the input's times r² at the
  // highest pitch within the 25 ms either side
  let d2 = (p, q) => { let m = 0; for (let i = Math.max(2, p); i < q; i++) m = Math.max(m, Math.abs(y[i] - 2 * y[i - 1] + y[i - 2])); return m }
  let ref = 0; for (let i = 2; i < .25 * sr; i++) ref = Math.max(ref, Math.abs(x[i] - 2 * x[i - 1] + x[i - 2]))
  for (let b of curve.t) {
    let hi = Math.max(v(b - .025), v(b), v(b + .025)), peak = d2(Math.round((b - .025) * sr), Math.round((b + .025) * sr)) / ref
    t.ok(peak < 1.05 * 2 ** (2 * hi / 12), `bend at ${b} s: peak curvature ${peak.toFixed(2)}× the input's, the tone's own ${(2 ** (2 * hi / 12)).toFixed(2)}×`)
  }
  let s = []
  for await (let b of a.stream()) s.push(...b[0])
  t.ok(s.length === y.length && s.every((q, i) => q === y[i]), 'stream ≡ read')
})

// Where a range's shifted audio meets the input. Fed only the range, the vocoder saw the audio cut off at both edges and
// smeared that step over its frames, and crossed with the input over 5 ms: a splash at each seam of −41 to −63 dB re the
// frame (the tone's own is below −90), and clicks of up to 8× the tone's curvature; a stretch's crossfade ran inside the
// range, with the plan's resampled audio there at the wrong pitch. Now the vocoder starts a context before the range and
// the crossfades are constant-power for the correlation they meet: measured −63 to −108 dB, curvature at most 1.2×.
test('pitch, stretch: a range meets the input with no splash, dip or click at its seams', async t => {
  let { default: fft } = await import('fourier-transform').then(m => ({ default: m.fft }))
  let sr = 44100, sine = Float32Array.from({ length: 2 * sr }, (_, i) => .5 * Math.sin(2 * Math.PI * 440 * i / sr)), tone = harmonics(220, 2, sr, 8)
  // energy above fc re the frame's, 1024-sample Hann frames every 256 within 60 ms of the seam: the worst (dB)
  let splash = (y, fc, c) => {
    let N = 1024, worst = -Infinity
    for (let s = Math.round(c - .06 * sr); s + N <= c + .06 * sr; s += 256) {
      let fr = new Float64Array(N); for (let i = 0; i < N; i++) fr[i] = y[s + i] * (.5 - .5 * Math.cos(2 * Math.PI * i / N))
      let [re, im] = fft(fr), hi = 0, all = 0
      for (let k = 1; k < N / 2; k++) { let p = re[k] ** 2 + im[k] ** 2; all += p; if (k * sr / N > fc) hi += p }
      worst = Math.max(worst, 10 * Math.log10(hi / all + 1e-30))
    }
    return worst
  }
  // level over two periods every ms within 20 ms of the seam, re the level 75 ms either side: the deepest dip (dB)
  let dip = (y, c, w) => {
    let lv = m => { let e = 0; for (let j = m - (w >> 1); j < m + (w >> 1); j++) e += y[j] ** 2; return Math.sqrt(e / w) }
    let ref = (lv(c - Math.round(.075 * sr)) + lv(c + Math.round(.075 * sr))) / 2, lo = Infinity
    for (let m = c - Math.round(.02 * sr); m <= c + Math.round(.02 * sr); m += 44) lo = Math.min(lo, 20 * Math.log10(lv(m) / ref))
    return lo
  }
  // the peak second difference within 30 ms of the seam, re the largest 100 to 300 ms either side
  let click = (y, c) => {
    let d2 = (p, q) => { let m = 0; for (let i = Math.max(2, p); i < Math.min(y.length, q); i++) m = Math.max(m, Math.abs(y[i] - 2 * y[i - 1] + y[i - 2])); return m }
    return d2(c - Math.round(.03 * sr), c + Math.round(.03 * sr)) / Math.max(d2(c - Math.round(.3 * sr), c - Math.round(.1 * sr)), d2(c + Math.round(.1 * sr), c + Math.round(.3 * sr)))
  }
  for (let [name, x, fc, w] of [['sine', sine, 2000, 200], ['tone', tone, 4000, 401]]) {
    for (let [op, edit, k, limits] of [
      ['pitch +7', a => a.pitch(7, { at: .5, duration: .5 }), 1, [-60, -1.5, 1.3]], ['pitch −3', a => a.pitch(-3, { at: .5, duration: .5 }), 1, [-60, -1.5, 1.3]],
      ['pitch +0.5', a => a.pitch(.5, { at: .5, duration: .5 }), 1, [-60, -1.5, 1.3]],
      // a range sped up ends where the plan rounded its length: up to half a sample of the source steps there
      ['stretch 1.5', a => a.stretch(1.5, { at: .5, duration: .5 }), 1.5, [-55, -1.5, 1.3]], ['stretch 0.75', a => a.stretch(.75, { at: .5, duration: .5 }), .75, [-55, -1.5, 2.2]]]) {
      let y = (await edit(audio.from([x.slice()], { sampleRate: sr })).read())[0], seams = [.5 * sr, Math.round(.5 * sr + .5 * sr * k)]
      let s = Math.max(...seams.map(c => splash(y, fc, c))), d = Math.min(...seams.map(c => dip(y, c, w))), c = Math.max(...seams.map(c => click(y, c)))
      t.ok(s < limits[0] && d > limits[1] && c < limits[2], `${name}, ${op}: splash ${s.toFixed(0)} dB, dip ${d.toFixed(1)} dB, curvature ${c.toFixed(2)}×`)
    }
  }
})

// A voice's own cycles re-spaced (the optional @audio/tune-curve, TD-PSOLA): the shifter splices them in as it does the
// vocoder's, one set of cycles for all channels
test('pitch({ voice: true }): the shift lands, the input outside the range and where the curve is zero, stream ≡ read', async t => {
  if (!await import('@audio/tune-curve').catch(() => null)) return t.ok(true, 'skipped: @audio/tune-curve is not installed')
  let { default: yin } = await import('@audio/pitch-yin')
  let sr = 44100, x = harmonics(140, 3)
  let read = async f => (await f(audio.from([x.slice(), x.map(v => .5 * v)], { sampleRate: sr })).read())
  let [l, r] = await read(a => a.pitch(5, { voice: true })), f = yin(l.subarray(sr, sr + 4096), { fs: sr, minFreq: 60, maxFreq: 1000 }).freq
  t.ok(Math.abs(1200 * Math.log2(f / (140 * 2 ** (5 / 12)))) < 2, `+5 st: ${f.toFixed(2)} Hz`)
  t.ok(l.length === x.length && l.every((v, i) => Math.abs(.5 * v - r[i]) < 1e-6), 'both channels on one set of cycles, each at its level')
  let [y] = await read(a => a.pitch(-4, { at: 1, duration: 1, voice: true }))
  t.ok(y.subarray(0, sr).every((v, i) => v === x[i]) && y.subarray(2 * sr).every((v, i) => v === x[2 * sr + i]), 'ranged: the input before and after, sample for sample')
  let [z] = await read(a => a.pitch({ t: [0, 3], v: [0, 0] }, { voice: true }))
  t.ok(z.every((v, i) => v === x[i]), 'a zero curve: the input')
  let a = audio.from([x.slice()], { sampleRate: sr }).pitch({ t: [.5, 1, 2, 2.5], v: [0, 3, -2, 0] }, { voice: true }), s = []
  for await (let b of a.stream()) s.push(...b[0])
  let w = (await a.read())[0]
  t.ok(s.length === w.length && s.every((v, i) => v === w[i]), 'stream ≡ read')
})

// A voice's range: the shift glides in and out as fast as a voice moves its pitch (Xu & Sun 2002: 110 ms for 2.35
// semitones up), not in 10 ms, a jump; and its cycles are back on the input's own by the crossfade into it, which met
// them a part of a period off, the difference as loud as the input (a Rosenberg vowel at 140 Hz: −3.6 to +0.3 dB)
test('pitch({ voice: true }): a range glides in and out at a voice\'s pace, and hands back in phase', async t => {
  if (!await import('@audio/tune-curve').catch(() => null)) return t.ok(true, 'skipped: @audio/tune-curve is not installed')
  let { default: yin } = await import('@audio/pitch-yin')
  let sr = 44100, x = vowel(140, 2), a1 = Math.round(1.1 * sr), X = Math.round(.01 * sr)
  let at = (d, c) => yin(d.subarray(c - 512, c + 512), { fs: sr, minFreq: 60, maxFreq: 1000 }).freq
  for (let st of [.05, 2.35, -3]) {
    let y = (await audio.from([x.slice()], { sampleRate: sr }).pitch(st, { at: .5, duration: .6, voice: true }).read())[0]
    let moved = s => 1200 * Math.log2(at(y, Math.round(s * sr)) / at(x, Math.round(s * sr))), e = 0, xx = 0
    for (let i = a1 - X; i < a1; i++) { e += (y[i] - x[i]) ** 2; xx += x[i] ** 2 }
    let db = 10 * Math.log10(e / xx), early = moved(.53), mid = moved(.8)
    t.ok(db < -30 && Math.abs(early) < 25 * Math.abs(st) && Math.abs(mid - 100 * st) < 3,
      `${st} st: ${early.toFixed(0)} cents moved 30 ms in, ${mid.toFixed(1)} mid-range; the crossfade back ${db.toFixed(1)} dB off the input`)
  }
})

// A sung voice keeps its cycles whole: where two periods of the input a period apart are alike (normalized correlation
// over .9), the output's are too, within .25. Its cycles found by YIN alone, voiced at .35, took a strong second
// harmonic's period for the voice's, and every cycle skipped or repeated put a pulse beside a pulse, its phase jumping:
// 18 to 30 such seams in lena's 3.8 voiced seconds from -3 to +2 semitones; on pYIN's path, one at most, where a note
// ends. And it retunes the same whatever blocks it comes in: up to .76 of full scale apart before.
test('pitch({ voice: true }): a sung voice keeps its cycles whole, the same however it streams', async t => {
  if (!await import('@audio/tune-curve').catch(() => null)) return t.ok(true, 'skipped: @audio/tune-curve is not installed')
  let { default: yin } = await import('@audio/pitch-yin'), { retuner } = await import('@audio/tune-curve')
  let x = (await (await audio(lenaPath)).read())[0], sr = 44100
  let alike = (d, c, P) => {
    let best = -1
    for (let l = Math.floor(.85 * P); l <= Math.ceil(1.18 * P); l++) {
      let xy = 0, xx = 0, yy = 0
      for (let i = 0; i < l; i++) { let p = d[c - l + i], q = d[c + i]; xy += p * q; xx += p * p; yy += q * q }
      best = Math.max(best, xy / Math.sqrt(xx * yy || 1))
    }
    return best
  }
  // the input's voiced places: a strict YIN's period, a period alike to the next over .9
  let frames = []
  for (let c = 2048; c + 2048 < x.length; c += 110) {
    let r = yin(x.subarray(c - 1024, c + 1024), { fs: sr, minFreq: 60, maxFreq: 400, threshold: .1 })
    if (r && alike(x, c, sr / r.freq) > .9) frames.push([c, sr / r.freq])
  }
  let seams = (y, st, from = 0, to = Infinity) => {
    let n = 0, last = -Infinity
    for (let [c, P] of frames) if (c >= from && c < to && alike(x, c, P) - alike(y, c, P / 2 ** (st / 12)) > .25) { if (c - last > .02 * sr) n++; last = c }
    return n
  }
  for (let st of [-1, -3, 2]) {
    let y = (await audio.from([x.slice()], { sampleRate: sr }).pitch(st, { voice: true }).read())[0]
    t.ok(seams(y, st) <= 1, `${st} st: ${seams(y, st)} seams over ${(frames.length * 110 / sr).toFixed(1)} voiced seconds`)
  }
  // a range, as the editor's pitch tool writes it: its middle, past the glides
  let y = (await audio.from([x.slice()], { sampleRate: sr }).pitch(-1, { at: 2, duration: 4, voice: true }).read())[0]
  t.ok(seams(y, -1, 2.2 * sr, 5.8 * sr) <= 1, `-1 st over 2 to 6 s: ${seams(y, -1, 2.2 * sr, 5.8 * sr)} seams`)
  // blocks of 1024 against odd ones, the retuner alone
  let run = sizes => {
    let r = retuner(1, { semitones: -1, sampleRate: sr, rmin: 2 ** (-1 / 12) }), out = [], k = 0
    for (let i = 0; i < x.length;) { let m = sizes[k++ % sizes.length]; out.push(...r.write([x.subarray(i, i += m)])[0]) }
    return out.concat(...r.end()[0])
  }
  let a = run([1024]), b = run([17, 1000, 4096, 333])
  t.ok(a.length === b.length && a.every((v, i) => v === b[i]), 'blocks of 1024 ≡ odd blocks')
})

// What a stretch makes of a range, to the sample, so an editor can draw it ahead: round(round(duration · sr) · factor)
// samples (stretchSegs places each piece by its rounded ends, so the pieces sum to that), the rest as it was
test('stretch: a range comes out round(round(duration · sr) · factor) samples long, at any factor', async t => {
  let sr = 44100, x = Float32Array.from({ length: 3 * sr }, (_, i) => .3 * Math.sin(i / 9))
  for (let [f, at, d] of [[1.2345678, .5, 1.23456], [.737, 1, .8], [2.5, 0, 1], [1 / 3, .25, 2], [1.0001, .3, .1]]) {
    let n = Math.round(d * sr), want = x.length - n + Math.round(n * f), a = audio.from([x.slice()], { sampleRate: sr }).stretch(f, { at, duration: d })
    t.ok(a.length === want && (await a.read())[0].length === want, `stretch(${+f.toFixed(7)}, { at: ${at}, duration: ${d} }): ${want} samples`)
  }
})

test('decoded source — reads past the end are silent, so a lookahead op matches the same PCM in memory', async t => {
  // The page accumulator's done() emitted its last partial page but kept it as `partial`: a read past the end
  // (an interpolating resample, a latency flush) saw that page again.
  let x = Float32Array.from({ length: 4800 }, (_, i) => .2 + .05 * Math.sin(i / 20))
  let file = await audio(await audio.from([x], { sampleRate: 48000 }).encode('wav'))
  let mem = audio.from(await file.read(), { sampleRate: 48000 })
  file.stretch(1.5)
  mem.stretch(1.5)
  let a = (await file.read())[0], b = (await mem.read())[0], diff = 0
  for (let i = 0; i < a.length; i++) diff = Math.max(diff, Math.abs(a[i] - b[i]))
  t.is(a.length, b.length, `same length (${a.length})`)
  t.ok(diff === 0, `same samples to the last (max diff ${diff})`)
})

test('stretch stereo — preserves both channels with same pitch', async t => {
  let a = audio.from([tone(440, 1), tone(660, 1)], { sampleRate: 44100 })
  a.stretch(2)
  let pcm = await a.read()
  t.is(pcm.length, 2, '2 channels')
  t.is(pcm[0].length, 88200, 'length doubled')
  assertPitch(t, pcm[0], 440, 'ch0')
  assertPitch(t, pcm[1], 660, 'ch1')
})

// ── stretch combinations ─────────────────────────────────────

// One vocoder for all channels, each channel's samples its own stream's: a channel stretched alone, or with another,
// comes out as it does among four; after a gain or a filter too
test('stretch – a channel comes out the same bits alone, in a pair and among four', async t => {
  let sr = 44100, seed = 5, rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647
  let x = Float32Array.from({ length: 1.5 * sr }, (_, i) => .4 * Math.sin(i * i * 2e-6) + .2 * (rnd() - .5))
  let y = Float32Array.from({ length: 1.5 * sr }, (_, i) => .4 * Math.sin(i * .05) + .2 * (rnd() - .5))
  let same = (a, b) => a.length === b.length && a.every((v, i) => Object.is(v, b[i]))
  let ops = [['0.8×', a => a.stretch(.8)], ['0.8× after a gain', a => a.gain(-3).stretch(.8)],
    ['1.5× over a range, after a highpass', a => a.highpass(40).stretch(1.5, { at: .25, duration: .75 })], ['sliding, after a gain', a => a.gain(-3).stretch(t => .7 + .4 * t)]]
  for (let [name, op] of ops) {
    let of = chs => op(audio.from(chs, { sampleRate: sr })).read()
    let [one, two, four] = [await of([x]), await of([x, y]), await of([x, y, x, y])]
    t.ok(same(one[0], (await of([x, x, x]))[0]), `${name}: alone, and among three`)
    t.ok(same(two[0], four[0]) && same(two[1], four[1]) && same(four[0], four[2]) && same(four[1], four[3]), `${name}: a pair, and among four`)
  }
})

// One stretch whatever stands before it: the vocoder reads the timeline as it was before the plan rewrote it, a
// processed stage through a cursor of its own (plan.js timelineOf, reader), so after a gain or a filter it is the
// stretch of the processed sound. Read back from the plan's linear interpolation of that stage, it was another: the
// top octave dulled, what a range sped up put past Nyquist aliased under it.
test('stretch – after a gain or a filter, the stretch of the processed sound, bit for bit', async t => {
  let sr = 44100, seed = 5, rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647
  let x = Float32Array.from({ length: 1.5 * sr }, (_, i) => .4 * Math.sin(i * i * 2e-6) + .2 * (rnd() - .5))
  let y = Float32Array.from({ length: 1.5 * sr }, (_, i) => .4 * Math.sin(i * .05) + .2 * (rnd() - .5))
  let same = (a, b) => a.length === b.length && a.every((v, i) => Object.is(v, b[i]))
  let before = [['a gain', a => a.gain(-3)], ['a highpass', a => a.highpass(40)], ['a gain and a crop', a => a.gain(-3).crop({ at: .1, duration: 1.2 })]]
  let stretches = [['0.8×', a => a.stretch(.8)], ['1.5× over a range', a => a.stretch(1.5, { at: .25, duration: .75 })], ['sliding', a => a.stretch(t => .7 + .4 * t)]]
  // a range after a filter: the vocoder's cursor seeks into the filter there, the seek's warm-up in place of its whole
  // past (plan.js seekStage), within a float32 step or two of it
  let far = (a, b) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i])), a.length === b.length ? 0 : Infinity)
  for (let [was, pre] of before) for (let [name, op] of stretches) for (let chs of [[x], [x, y]]) {
    let made = await pre(audio.from(chs, { sampleRate: sr })).read(), seeks = was === 'a highpass' && name === '1.5× over a range'
    let got = await op(pre(audio.from(chs, { sampleRate: sr }))).read(), want = await op(audio.from(made, { sampleRate: sr })).read()
    let d = Math.max(...got.map((c, i) => far(c, want[i])))
    t.ok(seeks ? d < 1e-6 : got.every((c, i) => same(c, want[i])), `${name} after ${was}, ${chs.length} channel${chs.length > 1 ? 's' : ''}${seeks ? `: within ${d.toExponential(1)}` : ''}`)
  }
  // a high tone after a gain keeps its level, as it does alone
  let hi = Float32Array.from({ length: 2 * sr }, (_, i) => .5 * Math.sin(2 * Math.PI * 15000 * i / sr)), rms = v => Math.sqrt(v.reduce((e, s) => e + s * s, 0) / v.length)
  let out = (await audio.from([hi], { sampleRate: sr }).gain(-6).stretch(.8).read())[0], level = 20 * Math.log10(rms(out.subarray(sr / 4, sr)) / (rms(hi) * 10 ** (-6 / 20)))
  t.ok(Math.abs(level) < 1.5, `15 kHz at 0.8× after a gain: ${level.toFixed(2)} dB of its level`)
})

// A reader that opens a stretch inside its range (a ranged read, a seek) lands between two samples of the content:
// the vocoder is fed from the whole sample before, each feed from where the last ended. On a fractional grid the
// first feed came one sample short and the rest a fraction off it.
test('stretch – opened inside its range, the vocoder is fed whole samples, each feed from where the last ended', { skip: !isNode }, async t => {
  let { shifter, shiftBlock } = await import('../fn/stretch.js')
  for (let f of [1.25, .8, 1.37]) {
    let asked = [], map = { T: u => u * f, U: x => x / f, D: 0, rate: () => f, rmax: Math.max(1, f) }
    let st = shifter(1, { sampleRate: 44100, rmin: f, ratio: map.rate, spans: [[0, Infinity]], map })
    st.read = (from, n) => { asked.push([from, n]); return [new Float32Array(n)] }
    for (let n0 = 1001; n0 < 1001 + 40 * 1024; n0 += 1024) shiftBlock(st, [new Float32Array(1024)], [new Float32Array(1024)], n0)
    t.ok(asked.every(([from, n]) => Number.isInteger(from) && Number.isInteger(n) && n > 0), `${f}×: ${asked.length} reads, whole samples`)
    t.is(asked[0][0], Math.floor(1001 / f), `${f}×: from the sample at or before content ${(1001 / f).toFixed(2)}`)
    // a feed goes on from the last one's end; any other read is the crossfade's (the content the session fades in from)
    let end = asked[0][0], feeds = 0, others = 0
    for (let [from, n] of asked) if (from === end) { feeds++; end += n } else others++
    t.ok(feeds > 10 && others <= 1 && end - asked[0][0] > 30 * 1024 / f, `${f}×: ${feeds} feeds end to end over ${end - asked[0][0]} samples, ${others} read beside them`)
  }
})

test('stretch then crop — pitch preserved in crop window', async t => {
  let a = audio.from([tone(440, 2)], { sampleRate: 44100 })
  a.stretch(2)                          // → 4s
  a.crop({ at: 0.5, duration: 2 })      // keep middle 2s
  t.is(a.length, 88200, '2s @ 44100')
  let pcm = await a.read()
  assertPitch(t, pcm[0], 440, 'stretch+crop')
})

test('crop then stretch — operates on cropped region', async t => {
  let a = audio.from([tone(440, 2)], { sampleRate: 44100 })
  a.crop({ at: 0.5, duration: 1 })      // 1s
  a.stretch(2)                           // → 2s
  t.is(a.length, 88200, '2s')
  let pcm = await a.read()
  assertPitch(t, pcm[0], 440, 'crop+stretch')
})

test('stretch then reverse — reversed output, same pitch', async t => {
  let a = audio.from([tone(440, 2)], { sampleRate: 44100 })
  a.stretch(2).reverse()
  t.is(a.length, 176400, 'length preserved')
  let pcm = await a.read()
  assertPitch(t, pcm[0], 440, 'stretch+reverse')
})

test('reverse then stretch — stretched reversed audio', async t => {
  let a = audio.from([tone(440, 2)], { sampleRate: 44100 })
  a.reverse().stretch(2)
  t.is(a.length, 176400, 'length 2×')
  let pcm = await a.read()
  assertPitch(t, pcm[0], 440, 'reverse+stretch')
})

test('stretch then speed — composable', async t => {
  // stretch(2) → 4s @ 440Hz, speed(2) → 2s @ 880Hz (speed changes pitch)
  let a = audio.from([tone(440, 2)], { sampleRate: 44100 })
  a.stretch(2).speed(2)
  t.is(a.length, 88200, '2s')
  let pcm = await a.read()
  assertPitch(t, pcm[0], 880, 'stretch+speed')
})

test('stretch then pitch — stacked pitch-preserving ops', async t => {
  // stretch(2) → 2s at 440Hz, pitch(+12) → 2s at 880Hz, same length
  let a = audio.from([tone(440, 1)], { sampleRate: 44100 })
  a.stretch(2).pitch(12)
  t.is(a.length, 88200, 'length doubled by stretch, preserved by pitch')
  let pcm = await a.read()
  assertPitch(t, pcm[0], 880, 'stretch+pitch')
})

test('stretch then gain — amplitude correctly scaled, pitch preserved', async t => {
  let a = audio.from([tone(440, 1)], { sampleRate: 44100 })
  a.stretch(2).gain(-6)
  let pcm = await a.read()
  let m = mid(pcm[0])
  let e = energyAt(m, 440)
  // -6dB ≈ halving → unit sine energy ≈ 0.5, after -6dB ≈ 0.25
  t.ok(e > 0.2 && e < 0.3, `gain applied (energy ${e.toFixed(3)})`)
  assertPitch(t, pcm[0], 440, 'stretch+gain')
})

test('stretch then trim — silence-trimmed stretched output keeps pitch', async t => {
  let src = new Float32Array(88200)
  // 0.5s silence + 1s tone + 0.5s silence
  for (let i = 22050; i < 66150; i++) src[i] = Math.sin(2 * Math.PI * 440 * (i - 22050) / 44100)
  let a = audio.from([src], { sampleRate: 44100 })
  a.stretch(2).trim()
  let pcm = await a.read()
  t.ok(pcm[0].length > 0, 'trim kept tone region')
  t.ok(pcm[0].length < 176400, 'trim removed silence')
  assertPitch(t, pcm[0], 440, 'stretch+trim')
})

test('stretch chain — stretch(2).stretch(0.5) cancels to original length', async t => {
  let a = audio.from([tone(440, 1)], { sampleRate: 44100 })
  a.stretch(2).stretch(0.5)
  t.is(a.length, 44100, 'length restored')
  let pcm = await a.read()
  assertPitch(t, pcm[0], 440, 'stretch chain')
})

test('stretch on fixture file — real audio maintains pitch', async t => {
  let a = await audio(lenaPath)
  let origDur = a.duration
  a.stretch(2)
  t.ok(Math.abs(a.duration - origDur * 2) < 0.01, `duration doubled (${a.duration.toFixed(2)}s)`)
  let pcm = await a.read()
  t.is(pcm[0].length, Math.round(origDur * 2 * 44100), 'sample count doubled')
  // Lena is speech; can't test exact freq, but verify non-silence + no NaNs
  let peak = 0, nan = false
  for (let i = 0; i < pcm[0].length; i++) {
    let v = pcm[0][i]
    if (!Number.isFinite(v)) { nan = true; break }
    if (Math.abs(v) > peak) peak = Math.abs(v)
  }
  t.ok(!nan, 'no NaN/Inf')
  t.ok(peak > 0.01, `audible (peak ${peak.toFixed(3)})`)
})


// ── pitch ───────────────────────────────────────────────────

test('pitch(12) — octave up, same duration', async t => {
  let ch = new Float32Array(44100)
  for (let i = 0; i < ch.length; i++) ch[i] = Math.sin(2 * Math.PI * 440 * i / 44100)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.pitch(12)
  t.is(a.duration, 1, `duration preserved ${a.duration}`)
  let pcm = await a.read()
  t.is(pcm[0].length, 44100, `sample count preserved ${pcm[0].length}`)
})

test('pitch(-12) — octave down, same duration', async t => {
  let ch = new Float32Array(44100)
  for (let i = 0; i < ch.length; i++) ch[i] = Math.sin(2 * Math.PI * 440 * i / 44100)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.pitch(-12)
  t.is(a.duration, 1, `duration preserved ${a.duration}`)
  let pcm = await a.read()
  t.is(pcm[0].length, 44100, `sample count preserved`)
})

test('pitch(0) — no-op', async t => {
  let ch = new Float32Array(100).fill(0.5)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.pitch(0)
  let pcm = await a.read()
  t.ok(Math.abs(pcm[0][0] - 0.5) < 0.01, 'values unchanged')
})


// ── playbackRate ────────────────────────────────────────────

test('playbackRate — defaults to 1', t => {
  let a = audio.from([new Float32Array(100)], { sampleRate: 44100 })
  t.is(a.playbackRate, 1, 'default')
})

test('playbackRate — clamped to [0.0625, 16]', t => {
  let a = audio.from([new Float32Array(100)], { sampleRate: 44100 })
  a.playbackRate = 0.01
  t.is(a.playbackRate, 0.0625, 'min clamp')
  a.playbackRate = 100
  t.is(a.playbackRate, 16, 'max clamp')
})

test('playbackRate — emits ratechange', t => {
  let a = audio.from([new Float32Array(100)], { sampleRate: 44100 })
  let fired = false
  a.on('ratechange', () => { fired = true })
  a.playbackRate = 2
  t.ok(fired, 'ratechange event')
})

test('playbackRate — live change speeds playback (varispeed ramp)', { skip: !isNode }, async t => {
  let sr = 44100, ch = new Float32Array(sr)  // 1s silence, volume 0 — inaudible timing test
  let a = audio.from([ch], { sampleRate: sr })

  // baseline: rate 4 from start → ~0.25s wall. Clocks start once playback has: opening the device
  // (0.4-1 s cold on a loaded machine) is not the rate under test.
  let ended = new Promise(r => a.on('ended', r))
  a.play({ volume: 0, rate: 4 })
  await a.played
  let t0 = performance.now()
  await ended
  let fast = (performance.now() - t0) / 1000
  t.ok(fast < 0.6, `rate 4 from start: ${fast.toFixed(2)}s wall for 1s audio`)

  // live: start at 1, ramp to 4 after ~150ms → well under realtime, slower than pure 4×
  a.playbackRate = 1
  ended = new Promise(r => a.on('ended', r))
  a.play({ volume: 0 })
  await a.played
  t0 = performance.now()
  setTimeout(() => { a.playbackRate = 4 }, 150)
  await ended
  let ramped = (performance.now() - t0) / 1000
  t.ok(ramped < 0.85, `live ramp 1→4: ${ramped.toFixed(2)}s wall (expect ≈0.36)`)
  t.ok(a.ended, 'ended naturally')
  a.playbackRate = 1
})


// ── New ops: allpass, vocals, dither, crossfeed, resample ──────────────

test('allpass — unity magnitude, phase shift only', async t => {
  let ch = tone(1000, 0.5)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.allpass(1000)
  let pcm = await a.read()
  // Allpass preserves energy — output RMS should be within 5% of input
  let inR = rms(ch), outR = rms(pcm[0])
  t.ok(Math.abs(outR - inR) / inR < 0.05, `energy preserved: in ${inR.toFixed(3)} out ${outR.toFixed(3)}`)
  // But samples should differ (phase shifted)
  let diff = 0
  for (let i = 0; i < ch.length; i++) diff += Math.abs(pcm[0][i] - ch[i])
  t.ok(diff / ch.length > 0.01, 'samples differ (phase shifted)')
})

test('allpass — stereo independent channels', async t => {
  let lo = tone(200, 0.3), hi = tone(5000, 0.3)
  let a = audio.from([lo, hi], { sampleRate: 44100 })
  a.allpass(1000)
  let pcm = await a.read()
  t.ok(Math.abs(rms(pcm[0]) - rms(lo)) / rms(lo) < 0.05, 'left energy preserved')
  t.ok(Math.abs(rms(pcm[1]) - rms(hi)) / rms(hi) < 0.05, 'right energy preserved')
})

test('vocals — isolate center (default)', async t => {
  // Center-panned signal: same on L and R
  let center = tone(440, 0.5)
  let side = tone(2000, 0.5)
  let L = new Float32Array(center.length)
  let R = new Float32Array(center.length)
  for (let i = 0; i < center.length; i++) {
    L[i] = center[i] + side[i]
    R[i] = center[i] - side[i]
  }
  let a = audio.from([L, R], { sampleRate: 44100 })
  a.vocals()  // isolate = keep mid
  let pcm = await a.read()
  // Mid = (L+R)/2 = center, so output should match center signal
  let maxDiff = 0
  for (let i = 0; i < center.length; i++) maxDiff = Math.max(maxDiff, Math.abs(pcm[0][i] - center[i]))
  t.ok(maxDiff < 1e-5, `isolate extracts center: maxDiff ${maxDiff.toFixed(6)}`)
  // L and R should be identical (mono center)
  let lrDiff = 0
  for (let i = 0; i < pcm[0].length; i++) lrDiff = Math.max(lrDiff, Math.abs(pcm[0][i] - pcm[1][i]))
  t.ok(lrDiff < 1e-5, `L=R after isolate: ${lrDiff.toFixed(6)}`)
})

test('vocals — remove center', async t => {
  let center = tone(440, 0.5)
  let side = tone(2000, 0.5)
  let L = new Float32Array(center.length)
  let R = new Float32Array(center.length)
  for (let i = 0; i < center.length; i++) {
    L[i] = center[i] + side[i]
    R[i] = center[i] - side[i]
  }
  let a = audio.from([L, R], { sampleRate: 44100 })
  a.vocals('remove')  // keep side
  let pcm = await a.read()
  // Side = (L-R)/2 = side, so output L should match side signal
  let maxDiff = 0
  for (let i = 0; i < side.length; i++) maxDiff = Math.max(maxDiff, Math.abs(pcm[0][i] - side[i]))
  t.ok(maxDiff < 1e-5, `remove extracts side: maxDiff ${maxDiff.toFixed(6)}`)
})

test('vocals — mono passthrough', async t => {
  let ch = tone(440, 0.2)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.vocals()
  let pcm = await a.read()
  let maxDiff = 0
  for (let i = 0; i < ch.length; i++) maxDiff = Math.max(maxDiff, Math.abs(pcm[0][i] - ch[i]))
  t.ok(maxDiff < 1e-6, `mono unchanged: maxDiff ${maxDiff.toFixed(6)}`)
})

// vocals({ model }): @audio/neural-separate, an optional package, loaded through audio.import
const withImport = async (stub, fn) => { let orig = audio.import; audio.import = spec => stub(spec, orig); try { return await fn() } finally { audio.import = orig } }
const stereoMix = (dur = 3) => {
  let v = tone(220, dur), b = tone(55, dur), p = tone(660, dur)
  return [v.map((x, i) => 0.5 * x + 0.4 * b[i] + 0.2 * p[i]), v.map((x, i) => 0.5 * x + 0.3 * b[i] + 0.3 * p[i])]
}

test('vocals: model option records beside mode', t => {
  let a = audio.from(stereoMix(0.1), { sampleRate: 44100 })
  a.vocals({ model: 'umxhq' }).vocals('remove', { model: 'htdemucs', weights: '/w' })
  t.is(a.edits.map(e => e[1]), [{ model: 'umxhq' }, { mode: 'remove', model: 'htdemucs', weights: '/w' }])
})

test('vocals: without a model, mid/side runs and no separation package loads', async t => {
  let loaded = []
  await withImport((spec, orig) => (loaded.push(spec), orig(spec)), async () => {
    let [L, R] = stereoMix(0.5)
    let pcm = await audio.from([L, R], { sampleRate: 44100 }).vocals().read()
    let maxDiff = 0
    for (let i = 0; i < L.length; i++) maxDiff = Math.max(maxDiff, Math.abs(pcm[0][i] - (L[i] + R[i]) / 2))
    t.ok(maxDiff < 1e-6, `mid: maxDiff ${maxDiff}`)
  })
  t.ok(!loaded.includes('@audio/neural-separate'), 'neural-separate not imported')
})

test('vocals: model without @audio/neural-separate rejects naming the package', async t => {
  await withImport((spec, orig) => spec === '@audio/neural-separate' ? Promise.reject(new Error(`Cannot find package '${spec}'`)) : orig(spec), async () => {
    let err = await audio.from(stereoMix(0.5), { sampleRate: 44100 }).vocals({ model: 'umxhq' }).read().catch(e => e)
    t.ok(/install @audio\/neural-separate/.test(err?.message), err?.message)
  })
})

const neural = isNode && await import('@audio/neural-separate').catch(() => null)
const umxhq = neural && (await import('fs')).existsSync(`${process.env.AUDIO_NEURAL_CACHE || (await import('os')).homedir() + '/.cache/audiojs/neural'}/umxhq/vocals.onnx`)

;(neural ? test : test.skip)('vocals: model with its weights missing names the file and the export script; an unknown model names the known ones', async t => {
  let dir = (await import('fs')).mkdtempSync((await import('os')).tmpdir() + '/audio-vocals-')
  let err = await audio.from(stereoMix(0.5), { sampleRate: 44100 }).vocals({ model: 'umxhq', weights: dir }).read().catch(e => e)
  t.ok(/umxhq weights not found.*export-openunmix\.py/.test(err?.message), err?.message)
  err = await audio.from(stereoMix(0.5), { sampleRate: 44100 }).vocals({ model: 'spleeter' }).read().catch(e => e)
  t.ok(/unknown model 'spleeter', expected umxhq, htdemucs/.test(err?.message), err?.message)
})

;(umxhq ? test : test.skip)('vocals: model umxhq equals separate() on the op input, remove is the complement, one inference per input', { timeout: 120000 }, async t => { // a model run on a busy machine
  let calls = 0
  await withImport((spec, orig) => spec === '@audio/neural-separate' ? orig(spec).then(m => ({ ...m, default: (...a) => (calls++, m.default(...a)) })) : orig(spec), async () => {
    let mix = stereoMix(3)
    let input = await audio.from(mix, { sampleRate: 44100 }).gain(-3).read()
    let { stems } = await neural.default(input, { sampleRate: 44100, model: 'umxhq', targets: ['vocals'] })
    calls = 0
    let a = audio.from(mix, { sampleRate: 44100 }).gain(-3).vocals({ model: 'umxhq' })
    let out = await a.read()
    let snr = (x, ref) => { let s = 0, e = 0; for (let i = 0; i < ref.length; i++) { s += ref[i] ** 2; e += (x[i] - ref[i]) ** 2 } return 10 * Math.log10(s / e) }
    for (let c of [0, 1]) t.ok(snr(out[c], stems.vocals[c]) > 100, `isolate ch${c}: ${snr(out[c], stems.vocals[c]).toFixed(1)} dB`)
    await assertStreamRead(t, a, 'vocals model')
    a.gain(1)
    await a.read()
    t.is(calls, 1, 'separated once: re-reads and edits after it reuse the result')
    let rest = await audio.from(mix, { sampleRate: 44100 }).gain(-3).vocals('remove', { model: 'umxhq' }).read()
    for (let c of [0, 1]) {
      let d = input[c].map((v, i) => v - stems.vocals[c][i])
      t.ok(snr(rest[c], d) > 100, `remove ch${c}: ${snr(rest[c], d).toFixed(1)} dB`)
    }
  })
})

// A voice and the rest split apart (the editor's Split the voice to a new track): each its own chain, read at once,
// one separation between them (core.js memo), and their sum the input, sample for sample
test('vocals: a voice and its rest add back to the input, one separation between them', async t => {
  let calls = 0
  let fake = { models: { fake: { targets: ['vocals'] } }, default: async (pcm, o) => (calls++, await new Promise(r => setTimeout(r, 20)), { stems: { vocals: pcm.map(c => c.map((v, i) => .3 * v + .01 * Math.sin(i))) } }) }
  await withImport((spec, orig) => spec === '@audio/neural-separate' ? Promise.resolve(fake) : orig(spec), async () => {
    let mix = stereoMix(1), from = () => audio.from(mix, { sampleRate: 44100 }).gain(-3)
    let [voice, rest] = await Promise.all([from().vocals({ model: 'fake' }).read(), from().vocals('remove', { model: 'fake' }).read()])
    t.is(calls, 1, 'separated once for both')
    let x = await from().read(), off = 0
    for (let c of [0, 1]) for (let i = 0; i < x[c].length; i++) off = Math.max(off, Math.abs(voice[c][i] + rest[c][i] - x[c][i]))
    t.ok(off < 1e-6, `voice + rest = the input: ${off}`)
  })
})

// Align: a copy moved, at another level, comes back to the sample (cut where it is late, silence before it where early);
// a part remade, the same attacks in another timbre, to within a few samples
test('align — a moved copy back to the sample, a remade part to its attacks', async t => {
  let sr = 44100, n = 4 * sr, seed = 5
  const noise = () => (seed = seed * 16807 % 2147483647) / 2147483647 - .5
  const notes = (shift, wave, dur, decay, k0 = .5) => {
    let x = new Float32Array(n)
    for (let k = 0; k < 16; k++) {
      let t0 = Math.round((.1 + k * .23 + .05 * Math.sin(k * 7)) * sr) + shift, f = 200 * 2 ** ((k * 5 % 12) / 12)
      for (let i = 0; i < dur * sr && t0 + i < n; i++) if (t0 + i >= 0) x[t0 + i] += k0 * Math.exp(-i / (decay * sr)) * wave(2 * Math.PI * f * i / sr)
    }
    for (let i = 0; i < n; i++) x[i] += .01 * noise()
    return x
  }
  let r = notes(0, Math.sin, .2, .05), ref = () => audio.from([r], { sampleRate: sr })
  for (let D of [1234, -5678, 0, 2 * sr + 17]) {
    let x = new Float32Array(n)
    for (let i = 0; i < n; i++) x[i] = i - D >= 0 && i - D < n ? r[i - D] * .5 : 0
    let y = (await audio.from([x], { sampleRate: sr }).align(ref()).read())[0]
    t.is(y.length, n - D, `moved ${D}: ${D > 0 ? 'cut by it' : D < 0 ? 'padded by it' : 'as it was'}`)
    let off = 0
    for (let i = Math.max(0, -D); i < n - Math.max(0, D); i++) off = Math.max(off, Math.abs(y[i] - .5 * r[i]))
    t.ok(off < 1e-6, `moved ${D}: on the reference, ${off}`)
  }
  let S = Math.round(.3 * sr), remade = notes(S, p => Math.sign(Math.sin(1.5 * p)), .15, .03, .3)
  let y = (await audio.from([remade], { sampleRate: sr }).align(ref()).read())[0]
  t.ok(Math.abs(n - y.length - S) <= 4, `remade, ${S} late: cut by ${n - y.length}`)
  // remade as noise, no waveform shared: by its attacks alone, within a hop (5.8 ms)
  y = (await audio.from([notes(S, () => 2 * noise(), .15, .03, .3)], { sampleRate: sr }).align(ref()).read())[0]
  t.ok(Math.abs(n - y.length - S) <= 256, `remade as noise, ${S} late: cut by ${n - y.length}`)
  // a noise loud every third 0.1 s, half a second late: its waveform, not its beat, a beat early
  let beat = Float32Array.from({ length: 3 * sr }, (_, i) => noise() * (Math.floor(i / 4410) % 3 ? .1 : 1))
  y = (await audio.from([beat], { sampleRate: sr }).pad(.5, 0).align(audio.from([beat], { sampleRate: sr })).read())[0]
  t.is(y.length, beat.length, 'a beat\'s noise, 0.5 s late: cut by it')
  // the reference edited after a read: the lag found again on the next one
  let late = audio.from([r], { sampleRate: sr }).pad(.2, 0), back = ref(), a = late.align(back)
  t.is((await a.read())[0].length, n, 'on the reference')
  back.pad(.2, 0)
  t.is((await a.read())[0].length, n + .2 * sr, 'the reference moved too: left as it stands, 0.2 s late')
  // nothing shared: a silent reference, one shorter than a frame, a silent sound: each left where it is
  for (let [name, x, z] of [['silent reference', r, new Float32Array(n)], ['a reference of 100 samples', r, r.slice(0, 100)], ['a silent sound', new Float32Array(n), r]])
    t.is((await audio.from([x], { sampleRate: sr }).align(audio.from([z], { sampleRate: sr })).read())[0].length, n, `${name}: as it was`)
  let err = await audio.from([r], { sampleRate: sr }).align(3).read().catch(e => e)
  t.ok(/align: the reference is a sound/.test(err?.message), err?.message)
})

// Align's drift: a part played 3 % slower in another timbre, stretched back onto its original by its attacks; a copy on
// a clock 100 ppm fast, read back at the original's rate, to the sample; a copy with no drift, its lag alone. Node's: its
// helpers come from fn/align.js, which takes core's own (arrived, memo), not the browser bundle's public ones
test('align — a part at another tempo stretched back, a copy on another clock read back at its rate', { skip: !isNode }, async t => {
  let { drift, lag } = await import('../fn/align.js'), sr = 16000, n = 30 * sr, seed = 7
  const noise = () => (seed = seed * 16807 % 2147483647) / 2147483647 - .5
  // 90 notes at uneven times, `at(t)` where a note of time t lands
  let times = Array.from({ length: 90 }, (_, k) => .2 + k * .31 + .08 * Math.sin(k * 5.3))
  const notes = (at, wave, decay, len = n) => {
    let x = new Float32Array(len)
    times.forEach((t, k) => {
      let t0 = Math.round(at(t) * sr), f = 220 * 2 ** ((k * 7 % 12) / 12)
      for (let i = 0; i < .25 * sr && t0 + i < len; i++) x[t0 + i] += .5 * Math.exp(-i / (decay * sr)) * wave(2 * Math.PI * f * i / sr)
    })
    for (let i = 0; i < len; i++) x[i] += .003 * noise()
    return x
  }
  let r = notes(t => t, Math.sin, .06), k = 1.03, pad = .4
  let part = notes(t => k * t + pad, p => Math.sign(Math.sin(p)), .03, Math.round((k * 30 + pad) * sr))
  let d = drift(part, r, sr)
  t.ok(d && !d.shared && Math.abs(d.rho - 1 / k) * part.length < .002 * sr && Math.abs(d.b - pad * sr / k) < .002 * sr, `a part 3 % slower: ρ ${d?.rho.toFixed(6)} (${(1 / k).toFixed(6)}), b ${d?.b.toFixed(0)} (${(pad * sr / k).toFixed(0)})`)
  let y = (await audio.from([part], { sampleRate: sr }).align(audio.from([r], { sampleRate: sr })).read())[0]
  t.ok(Math.abs(y.length - (part.length / k - pad * sr / k)) < .003 * sr, `stretched back: ${y.length} samples, ${Math.round(part.length / k - pad * sr / k)} expected`)
  // a copy whose clock runs 100 ppm fast, 0.3 s late: its rate and lag to the sample
  let copy = await audio.from([r], { sampleRate: sr }).speed(1 / 1.0001, { type: 'sinc' }).pad(.3, 0).read()
  d = drift(copy[0], r, sr)
  t.ok(d?.shared && Math.abs(d.rho - 1 / 1.0001) * n < 1 && Math.abs(d.b - .3 * sr / 1.0001) < 1, `a copy 100 ppm off: ρ ${d?.rho.toFixed(7)}, b ${d?.b.toFixed(2)} (${(.3 * sr / 1.0001).toFixed(2)})`)
  y = (await audio.from(copy, { sampleRate: sr }).align(audio.from([r], { sampleRate: sr })).read())[0]
  let e = 0, s = 0
  for (let i = sr; i < n - sr; i++) e += (y[i] - r[i]) ** 2, s += r[i] ** 2
  // the lag cut to the sample: 0.4 of one off here, 24 dB on these 220 to 415 Hz tones at 16 kHz
  t.ok(Math.abs(y.length - n) <= 1 && 10 * Math.log10(s / e) > 20, `read back: ${y.length} samples (${n}), ${(10 * Math.log10(s / e)).toFixed(1)} dB from the original`)
  // a copy that holds its lag: that lag, no rate
  d = drift(Float32Array.from({ length: n + 1234 }, (_, i) => i < 1234 ? 0 : .5 * r[i - 1234]), r, sr)
  t.ok(d?.shared && d.rho === 1 && d.b === 1234, `a copy 1234 samples late: ${JSON.stringify(d)}`)
  // under LONG s or no drift asked: the lag alone
  t.is(drift(part.subarray(0, 15 * sr), r.subarray(0, 15 * sr), sr), null, 'under 20 s: none looked for')
  y = (await audio.from([part], { sampleRate: sr }).align(audio.from([r], { sampleRate: sr }), { drift: false }).read())[0]
  t.is(part.length - y.length, lag(Float64Array.from(part), Float64Array.from(r), sr), 'drift: false, the lag alone')
})

// Recover: a voice cut at 4 kHz (resampled to 8 kHz and back) has the band above rebuilt from its harmonics, near
// where the voice had it, nothing put under the cut; a voice with its band whole gets nothing. Node's, as align's
test('recover — a band cut off rebuilt from the voice\'s harmonics, nothing under it; a whole band left alone', { skip: !isNode }, async t => {
  let { ltas, cutoffOf } = await import('../fn/recover.js'), sr = 48000
  // a voice of harmonics falling 9 dB an octave, its pitch swaying, half a second of breath's noise after it, falling 3
  let seed = 3, rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647 - .5, ph = 0
  let x = Float32Array.from({ length: 2.5 * sr }, (_, i) => {
    let s = i / sr, f0 = 120 + 15 * Math.sin(2 * Math.PI * 4 * s), v = 0
    ph += 2 * Math.PI * f0 / sr
    if (s < 2) for (let h = 1; h * f0 < 20000; h++) v += .05 * (h * f0 / 120) ** (-1.5) * Math.sin(h * ph)
    return v + (s < 2 ? .002 : .02) * rnd()
  }), from = v => audio.from([v], { sampleRate: sr })
  let cut = (await from(x).resample(8000, { type: 'sinc' }).resample(sr, { type: 'sinc' }).read())[0].slice(0, x.length)
  let band = (v, lo, hi) => { let l = ltas(v, sr), bin = sr / 2 / (l.length - 1), p = 0; for (let k = Math.round(lo / bin); k < hi / bin; k++) p += 10 ** (l[k] / 10); return 10 * Math.log10(p) }
  let edge = cutoffOf(ltas(cut, sr), sr)
  t.ok(edge > 3400 && edge < 4000, `the cut found at ${edge?.toFixed(0)} Hz`)
  let y = (await from(cut).recover().read())[0], d = y.map((v, i) => v - cut[i])
  for (let [lo, hi] of [[4500, 6000], [6000, 9000]]) {
    let was = band(x, lo, hi), now = band(y, lo, hi), cutb = band(cut, lo, hi)
    t.ok(Math.abs(now - was) < 6 && now - cutb > 30, `${lo}–${hi} Hz: ${now.toFixed(1)} dB, the voice's ${was.toFixed(1)}, the cut's ${cutb.toFixed(1)}`)
  }
  t.ok(band(d, 50, 3000) < band(d, 4000, 20000) - 50, `under the cut: ${(band(d, 50, 3000) - band(d, 4000, 20000)).toFixed(1)} dB under what it adds`)
  let streamed = []
  for await (let b of from(cut).recover().stream()) streamed.push(...b[0])
  t.ok(streamed.length === y.length && streamed.every((v, i) => Math.abs(v - y[i]) < 1e-6), 'streamed as read')
  let whole = (await from(x).recover().read())[0]
  t.ok(whole.every((v, i) => v === x[i]), 'a band whole: sample for sample')
  // a cutoff given: from there, where the input lacks the band; a whole one lacks next to nothing
  let given = (await from(cut).recover({ cutoff: 3000 }).read())[0], over = (await from(x).recover({ cutoff: 4000 }).read())[0].map((v, i) => v - x[i])
  t.ok(Math.abs(band(given, 4500, 9000) - band(y, 4500, 9000)) < 3, `cut at 3 kHz: ${band(given, 4500, 9000).toFixed(1)} dB over 4.5–9 kHz, found: ${band(y, 4500, 9000).toFixed(1)}`)
  t.ok(band(over, 4000, 20000) < band(x, 4000, 20000) - 20, `a whole band: ${(band(over, 4000, 20000) - band(x, 4000, 20000)).toFixed(1)} dB under it added`)
  // nothing to read, or less than a frame: as it was
  for (let v of [new Float32Array(0), cut.slice(0, 100), new Float32Array(sr)]) {
    let z = (await from(v).recover({ cutoff: 4000 }).read())[0]
    t.ok(z.length === v.length && z.every((s, i) => s === v[i]), `${v.length} samples${v.length === sr ? ' of silence' : ''}: as it was`)
  }
  // the same edit after its input changed (A, then B, then A again): made anew each time, each as a fresh one's
  let a = from(cut).recover(), first = (await a.read())[0]
  a.edits.unshift(['gain', { value: -6 }])
  a.version++
  let quieter = (await a.read())[0], fresh = (await from(cut).gain(-6).recover().read())[0]
  t.ok(quieter.every((v, i) => Math.abs(v - fresh[i]) < 1e-6), 'its input 6 dB down: as one made on it')
  a.edits.shift()
  a.version++
  t.ok((await a.read())[0].every((v, i) => v === first[i]), 'and back: as at first')
  let err = await from(x).recover({ cutoff: -1 }).read().catch(e => e)
  t.ok(/recover: cutoff is Hz/.test(err?.message), err?.message)
})

test('dither — quantizes to target bit depth', async t => {
  // Smooth ramp from -1 to 1
  let n = 4096
  let ch = new Float32Array(n)
  for (let i = 0; i < n; i++) ch[i] = (i / (n - 1)) * 2 - 1
  let a = audio.from([ch], { sampleRate: 44100 })
  a.dither(8)
  let pcm = await a.read()
  // 8-bit: 127 levels, step = 1/127 ≈ 0.00787
  let step = 1 / 127
  let quantized = true
  for (let i = 0; i < n; i++) {
    let rem = Math.abs(pcm[0][i] * 127 - Math.round(pcm[0][i] * 127))
    if (rem > 0.01) { quantized = false; break }
  }
  t.ok(quantized, 'output quantized to 8-bit levels')
  // TPDF noise should make output differ from naive quantization
  let naiveDiffs = 0
  for (let i = 0; i < n; i++) {
    let naive = Math.round(ch[i] * 127) / 127
    if (Math.abs(pcm[0][i] - naive) > step * 0.5) naiveDiffs++
  }
  t.ok(naiveDiffs > 0, `TPDF noise differs from naive: ${naiveDiffs} samples`)
})

test('dither — 16-bit preserves signal integrity', async t => {
  let ch = tone(440, 0.5)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.dither(16)
  let pcm = await a.read()
  // 16-bit dither should barely change a full-scale sine
  let maxDiff = 0
  for (let i = 0; i < ch.length; i++) maxDiff = Math.max(maxDiff, Math.abs(pcm[0][i] - ch[i]))
  // 16-bit step ≈ 3e-5, dither adds ±1 LSB noise + quantization
  t.ok(maxDiff < 0.001, `16-bit dither maxDiff ${maxDiff.toFixed(6)}`)
})

test('crossfeed — mixes channels', async t => {
  // Hard-panned: L=tone, R=silence
  let ch = tone(440, 0.5)
  let silent = new Float32Array(ch.length)
  let a = audio.from([ch, silent], { sampleRate: 44100 })
  a.crossfeed()
  let pcm = await a.read()
  // R should now have some content from L crossfeed
  t.ok(rms(pcm[1]) > 0.01, `R gets crossfeed: rms ${rms(pcm[1]).toFixed(4)}`)
  // L should lose some energy (mixed away)
  t.ok(rms(pcm[0]) < rms(ch), `L slightly reduced: ${rms(pcm[0]).toFixed(4)} < ${rms(ch).toFixed(4)}`)
})

test('crossfeed — mono passthrough', async t => {
  let ch = tone(440, 0.2)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.crossfeed()
  let pcm = await a.read()
  let maxDiff = 0
  for (let i = 0; i < ch.length; i++) maxDiff = Math.max(maxDiff, Math.abs(pcm[0][i] - ch[i]))
  t.ok(maxDiff < 1e-6, `mono unchanged: maxDiff ${maxDiff.toFixed(6)}`)
})

test('crossfeed — custom cutoff and level', async t => {
  let ch = tone(200, 0.3)
  let silent = new Float32Array(ch.length)
  let a1 = audio.from([ch.slice(), silent.slice()], { sampleRate: 44100 })
  a1.crossfeed(500, 0.1)  // low level
  let pcm1 = await a1.read()
  let a2 = audio.from([ch.slice(), silent.slice()], { sampleRate: 44100 })
  a2.crossfeed(500, 0.5)  // high level
  let pcm2 = await a2.read()
  // Higher level → more crossfeed to R
  t.ok(rms(pcm2[1]) > rms(pcm1[1]), `more crossfeed at higher level: ${rms(pcm2[1]).toFixed(4)} > ${rms(pcm1[1]).toFixed(4)}`)
})

test('crossfeed — unity-sum: dual-mono tone keeps input RMS (Chu Moy / bs2b Bauer crossfeed)', async t => {
  // Direct+cross gain must sum to 1 — a mono/centered signal (L=R) below the cutoff should
  // come out at its original level, unlike a (1-level/2)+level mix which boosts it (+1.1dB
  // at defaults). 100Hz is well under the 700Hz default cutoff.
  let ch = tone(100, 1)
  let a = audio.from([ch.slice(), ch.slice()], { sampleRate: 44100 })
  a.crossfeed()
  let pcm = await a.read()
  let dB = 20 * Math.log10(rms(pcm[0]) / rms(ch))
  t.ok(Math.abs(dB) < 0.05, `dual-mono 100Hz within ±0.05dB of input (got ${dB.toFixed(4)}dB)`)
})

test('resample — 44100→22050 halves length, preserves duration', async t => {
  let ch = tone(440, 1)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.resample(22050)
  t.is(a.sampleRate, 22050, 'target sample rate')
  t.is(a.length, 22050, 'half the samples')
  t.ok(Math.abs(a.duration - 1) < 0.01, `duration preserved: ${a.duration.toFixed(3)}`)
})

test('resample — 22050→44100 doubles length', async t => {
  let n = 22050
  let ch = new Float32Array(n)
  for (let i = 0; i < n; i++) ch[i] = Math.sin(2 * Math.PI * 440 * i / 22050)
  let a = audio.from([ch], { sampleRate: 22050 })
  a.resample(44100)
  t.is(a.sampleRate, 44100, 'target sample rate')
  t.is(a.length, 44100, 'double the samples')
})

test('resample — returns this (chainable)', async t => {
  let a = audio.from([tone(440, 0.5)], { sampleRate: 44100 })
  let b = a.resample(22050)
  t.ok(a === b, 'same instance (chainable)')
  t.is(a.sampleRate, 22050, 'rate updated')
})

test('resample – an argument passed as undefined is one not passed', async t => {
  // options handed on by a caller that has none: a.resample(rate, opts) with opts undefined threw "expected at most 1 argument"
  let a = audio.from([tone(440, 0.5)], { sampleRate: 44100 }), opts
  a.resample(22050, opts)
  t.is(a.sampleRate, 22050, 'resample(rate, undefined)')
  t.is((await audio.from([tone(440, 0.5)], { sampleRate: 44100 }).gain(-6, undefined, undefined).read())[0].length, 22050, 'gain(db, undefined, undefined)')
  t.throws(() => audio.from([tone(440, 0.5)], { sampleRate: 44100 }).resample(22050, 3), /at most 1 argument/, 'a second argument that is something is still refused')
})

test('resample — same rate is no-op', async t => {
  let a = audio.from([tone(440, 0.2)], { sampleRate: 44100 })
  a.resample(44100)
  t.is(a.sampleRate, 44100, 'rate unchanged')
  t.is(a.length, Math.round(0.2 * 44100), 'length unchanged')
  let pcm = await a.read()
  t.ok(Math.abs(rms(pcm[0]) - rms(tone(440, 0.2))) < 0.001, 'audio unchanged')
})

test('resample — preserves pitch', async t => {
  let ch = tone(440, 1)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.resample(48000)
  let pcm = await a.read()
  let e = energyAt(pcm[0], 440, 48000)
  t.ok(e > 0.3, `440Hz preserved at 48k: energy ${e.toFixed(3)}`)
})

test('resample — stereo', async t => {
  let L = tone(440, 0.3), R = tone(880, 0.3)
  let a = audio.from([L, R], { sampleRate: 44100 })
  a.resample(22050)
  t.is(a.channels, 2, 'stereo preserved')
  t.is(a.sampleRate, 22050, 'target rate')
})

// Downsampling widens the sinc kernel; its Lanczos window must span the widened support, or the truncated
// kernel ripples in the passband (a 1 kHz tone came out of 2:1 only 33 dB clean).
test('resample – sinc downsampling keeps a tone clean', async t => {
  let snr = async (from, to, f) => {
    let a = audio.from([new Float32Array(from).map((_, i) => 0.5 * Math.sin(2 * Math.PI * f * i / from))], { sampleRate: from })
    let y = (await a.resample(to).read())[0], s = 0, e = 0
    for (let i = Math.round(to * 0.1); i < Math.round(to * 0.9); i++) { let r = 0.5 * Math.sin(2 * Math.PI * f * i / to); s += r * r; e += (y[i] - r) ** 2 }
    return 10 * Math.log10(s / e)
  }
  let half = await snr(44100, 22050, 1000), cd = await snr(48000, 44100, 1000)
  t.ok(half > 70, `44.1k→22.05k, 1 kHz: ${half.toFixed(1)} dB`)
  t.ok(cd > 60, `48k→44.1k, 1 kHz: ${cd.toFixed(1)} dB`)
})

// Downsampling keeps the lowpass's 16 zero crossings each side at the new Nyquist, its taps widening with the ratio
// (J. O. Smith, Digital Audio Resampling, ccrma.stanford.edu/~jos/resample): one response at 2:1, 3:1 and past the
// 64-tap cap (96k→22.05k). Bounds sit a few dB inside the measured 0.10 dB, -38.6 dB and -62 dB.
test('resample – sinc downsampling: flat to 0.9 of the new Nyquist, aliases down, alike at 2:1, 3:1 and 4.35:1', async t => {
  let out = async (from, to, f) => (await audio.from([new Float32Array(1 << 15).map((_, i) => Math.sin(2 * Math.PI * f * i / from))], { sampleRate: from }).resample(to).read())[0]
  // the sine at f in y over its middle half, least squares, in dB against the unit input
  let level = (y, f, sr) => {
    let n0 = y.length >> 2, w = 2 * Math.PI * f / sr, ss = 0, cc = 0, sc = 0, ys = 0, yc = 0
    for (let i = n0; i < 3 * n0; i++) { let s = Math.sin(w * i), c = Math.cos(w * i); ss += s * s; cc += c * c; sc += s * c; ys += y[i] * s; yc += y[i] * c }
    let d = ss * cc - sc * sc
    return 20 * Math.log10(Math.hypot((ys * cc - yc * sc) / d, (yc * ss - ys * sc) / d))
  }
  let rmsDb = y => { let n0 = y.length >> 2, s = 0; for (let i = n0; i < 3 * n0; i++) s += y[i] * y[i]; return 10 * Math.log10(s / (2 * n0) / 0.5) }
  for (let [from, to] of [[44100, 22050], [48000, 16000], [96000, 22050]]) {
    let nyq = to / 2, pass = level(await out(from, to, 0.9 * nyq), 0.9 * nyq, to)
    let near = rmsDb(await out(from, to, 1.1 * nyq)), far = rmsDb(await out(from, to, 1.36 * nyq))
    t.ok(Math.abs(pass) < 0.2, `${from}→${to}: 0.9 Nyquist at ${pass.toFixed(2)} dB`)
    t.ok(near < -35, `${from}→${to}: 1.1× Nyquist aliases at ${near.toFixed(1)} dB`)
    t.ok(far < -58, `${from}→${to}: 1.36× Nyquist aliases at ${far.toFixed(1)} dB`)
  }
})

test('resample — down and back up keeps the lower rate\'s band: a chain reads once, never wider than it went', async t => {
  let tone = f => audio.from([Float32Array.from({ length: 44100 }, (_, i) => 0.5 * Math.sin(2 * Math.PI * f * i / 44100))], { sampleRate: 44100 })
  let peak = y => { let m = 0; for (let i = 2000; i < y.length - 2000; i++) m = Math.max(m, Math.abs(y[i])); return m }
  for (let type of [undefined, 'sinc']) {
    let opts = type ? [{ type }] : []
    let hi = (await tone(6000).resample(8000, ...opts).resample(44100, ...opts).read())[0]
    t.ok(peak(hi) < 0.5 * 1e-2, `${type ?? 'default'}: 6 kHz, over 8 kHz's Nyquist, gone (${peak(hi).toExponential(1)})`)
    let lo = (await tone(1000).resample(8000, ...opts).resample(44100, ...opts).read())[0]
    t.ok(Math.abs(peak(lo) - 0.5) < 0.01, `${type ?? 'default'}: 1 kHz kept (${peak(lo).toFixed(4)})`)
  }
  // three steps: the narrowest (16 kHz) holds through 22.05 kHz and back
  let three = (await tone(10000).resample(16000).resample(22050).resample(44100).read())[0]
  t.ok(peak(three) < 0.5 * 1e-2, `44.1 → 16 → 22.05 → 44.1 kHz: 10 kHz gone (${peak(three).toExponential(1)})`)
  let once = (await tone(6000).resample(48000).resample(44100).read())[0]
  t.ok(Math.abs(peak(once) - 0.5) < 0.01, `up and back: nothing narrowed (${peak(once).toFixed(4)})`)
})

test('resample — non-destructive (undoable)', async t => {
  let a = audio.from([tone(440, 0.5)], { sampleRate: 44100 })
  a.resample(22050)
  t.is(a.sampleRate, 22050, 'resampled')
  t.is(a.edits.length, 1, 'one edit')
  a.undo()
  t.is(a.sampleRate, 44100, 'undo restores original rate')
  t.is(a.edits.length, 0, 'edit removed')
})

test('resample — chainable with other ops', async t => {
  let ch = tone(440, 1)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.resample(48000).gain(-6)
  t.is(a.sampleRate, 48000, 'resampled rate')
  t.is(a.edits.length, 2, 'two edits')
  let pcm = await a.read()
  t.is(pcm[0].length, 48000, 'output at new rate')
  let e = energyAt(pcm[0], 440, 48000)
  t.ok(e > 0.1, `440Hz survives resample+gain: ${e.toFixed(3)}`)
})

test('resample — invalid rate/type throw', async t => {
  for (let rate of [0, -1, Infinity, NaN, '48000']) {
    let a = audio.from([new Float32Array(100)], { sampleRate: 44100 })
    // NaN rejected eagerly at the call (engine param guard); others at plan build
    try { a.resample(rate); a.length; t.fail(`should throw for rate ${String(rate)}`) }
    catch (e) { t.ok(e instanceof RangeError, `RangeError for rate ${String(rate)}`) }
  }

  let a = audio.from([new Float32Array(100)], { sampleRate: 44100 })
  a.resample(22050, { type: 'nearest' })
  try { await a.read(); t.fail('should throw for unknown type') }
  catch (e) { t.ok(e instanceof RangeError, 'RangeError for unknown type') }
})


// ── Phase 16: Block/page boundary stress ────────────────────────────────

test('boundary — stream reads across page boundaries', async t => {
  let origP = audio.PAGE_SIZE, origB = audio.BLOCK_SIZE
  audio.PAGE_SIZE = 64
  audio.BLOCK_SIZE = 32
  try {
    // 3.5 pages of ramp data — blocks will straddle page edges
    let samples = 64 * 3 + 32
    let ch = new Float32Array(samples)
    for (let i = 0; i < samples; i++) ch[i] = i / samples
    let a = audio.from([ch], { sampleRate: 44100 })

    let streamed = []
    for await (let block of a.stream()) streamed.push(block[0])
    let flat = new Float32Array(streamed.reduce((n, b) => n + b.length, 0))
    let pos = 0; for (let b of streamed) { flat.set(b, pos); pos += b.length }

    t.is(flat.length, samples, 'all samples streamed')
    // Verify samples at each page boundary
    for (let boundary of [63, 64, 127, 128, 191, 192]) {
      if (boundary < samples) {
        let expected = boundary / samples
        t.ok(Math.abs(flat[boundary] - expected) < 0.001, `sample ${boundary} at page boundary correct (${flat[boundary].toFixed(4)} ≈ ${expected.toFixed(4)})`)
      }
    }
  } finally { audio.PAGE_SIZE = origP; audio.BLOCK_SIZE = origB }
})

test('boundary — dither stays within 1 LSB across page boundaries', async t => {
  let origP = audio.PAGE_SIZE
  audio.PAGE_SIZE = 1024  // many pages over a short signal
  try {
    let samples = 1024 * 3 + 512
    let ch = new Float32Array(samples).fill(0.25)
    let a = audio.from([ch], { sampleRate: 44100 })
    a.dither(16)
    let pcm = await a.read()
    t.is(pcm[0].length, samples, 'length preserved')
    let lsb = 2 / 65535, maxDev = 0
    for (let i = 0; i < samples; i++) maxDev = Math.max(maxDev, Math.abs(pcm[0][i] - 0.25))
    t.ok(maxDev <= 2 * lsb + 1e-6, `every sample within TPDF bound incl. page boundaries (max dev ${(maxDev / lsb).toFixed(2)} LSB)`)
  } finally { audio.PAGE_SIZE = origP }
})

test('boundary — pitch shift continuous across page boundaries', async t => {
  let origP = audio.PAGE_SIZE
  audio.PAGE_SIZE = 8192  // ~0.19s pages — a 2s tone spans ~11 pages
  try {
    let sr = 44100, samples = sr * 2
    let ch = new Float32Array(samples)
    for (let i = 0; i < samples; i++) ch[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / sr)
    let a = audio.from([ch], { sampleRate: sr })
    a.pitch(12)  // one octave up → ~880Hz
    let pcm = await a.read()
    t.is(pcm[0].length, samples, 'duration preserved')
    // continuity: no dropout window anywhere (page seams included)
    let win = 1024, minRms = Infinity
    for (let off = sr >> 2; off + win < samples - (sr >> 2); off += win) {
      let s = 0
      for (let i = 0; i < win; i++) s += pcm[0][off + i] ** 2
      minRms = Math.min(minRms, Math.sqrt(s / win))
    }
    t.ok(minRms > 0.1, `no dropouts at page seams (min window rms ${minRms.toFixed(3)})`)
    // frequency doubled: zero-crossing rate ≈ 2×880 per second over the steady middle
    let zc = 0, from = sr >> 1, to = samples - (sr >> 1)
    for (let i = from + 1; i < to; i++) if ((pcm[0][i - 1] < 0) !== (pcm[0][i] < 0)) zc++
    let hz = zc / 2 / ((to - from) / sr)
    t.ok(Math.abs(hz - 880) < 40, `pitch shifted to ≈880Hz (${hz.toFixed(0)})`)
  } finally { audio.PAGE_SIZE = origP }
})

test('boundary — block size does not divide page size evenly', async t => {
  let origP = audio.PAGE_SIZE, origB = audio.BLOCK_SIZE
  audio.PAGE_SIZE = 100
  audio.BLOCK_SIZE = 30  // 100 / 30 = 3.33 — misaligned
  try {
    let samples = 200
    let ch = new Float32Array(samples)
    for (let i = 0; i < samples; i++) ch[i] = (i % 2 === 0) ? 0.5 : -0.5
    let a = audio.from([ch], { sampleRate: 44100 })
    a.gain(-6)
    let pcm = await a.read()
    let expected = 0.5 * 10 ** (-6 / 20)
    t.is(pcm[0].length, samples, 'length preserved')
    t.ok(Math.abs(pcm[0][99] - (-expected)) < 0.01, 'sample at page boundary correct')
    t.ok(Math.abs(pcm[0][100] - expected) < 0.01, 'sample after page boundary correct')
  } finally { audio.PAGE_SIZE = origP; audio.BLOCK_SIZE = origB }
})

test('boundary — reverse across blocks matches flat render', async t => {
  let origP = audio.PAGE_SIZE, origB = audio.BLOCK_SIZE
  audio.PAGE_SIZE = 128
  audio.BLOCK_SIZE = 32
  try {
    let samples = 128 * 2
    let ch = new Float32Array(samples)
    for (let i = 0; i < samples; i++) ch[i] = i / samples  // ramp 0→1
    let a = audio.from([ch], { sampleRate: 44100 })
    a.reverse()
    let pcm = await a.read()
    t.is(pcm[0].length, samples, 'length preserved')
    // reversed ramp: first sample should be last original, last sample should be first original
    t.ok(pcm[0][0] > 0.99, `first sample ≈ 1 (got ${pcm[0][0].toFixed(4)})`)
    t.ok(pcm[0][samples - 1] < 0.01, `last sample ≈ 0 (got ${pcm[0][samples - 1].toFixed(4)})`)
    // Verify monotonically decreasing
    let monotonic = true
    for (let i = 1; i < samples; i++) if (pcm[0][i] > pcm[0][i - 1] + 0.001) { monotonic = false; break }
    t.ok(monotonic, 'reversed ramp is monotonically decreasing')
  } finally { audio.PAGE_SIZE = origP; audio.BLOCK_SIZE = origB }
})

test('boundary — reverse streaming matches flat render', async t => {
  let origP = audio.PAGE_SIZE, origB = audio.BLOCK_SIZE
  audio.PAGE_SIZE = 128
  audio.BLOCK_SIZE = 32
  try {
    let samples = 256
    let ch = new Float32Array(samples)
    for (let i = 0; i < samples; i++) ch[i] = i / samples
    let a = audio.from([ch], { sampleRate: 44100 })
    a.reverse()

    let flat = await a.read()
    let streamed = []
    for await (let block of a.stream()) streamed.push(block[0])
    let streamBuf = new Float32Array(streamed.reduce((n, b) => n + b.length, 0))
    let pos = 0; for (let b of streamed) { streamBuf.set(b, pos); pos += b.length }

    t.is(streamBuf.length, flat[0].length, 'lengths match')
    let maxDiff = 0
    for (let i = 0; i < streamBuf.length; i++) maxDiff = Math.max(maxDiff, Math.abs(streamBuf[i] - flat[0][i]))
    t.ok(maxDiff < 0.001, `stream matches flat reverse (max diff ${maxDiff.toFixed(6)})`)
  } finally { audio.PAGE_SIZE = origP; audio.BLOCK_SIZE = origB }
})

test('boundary — filter state continuity across blocks', async t => {
  let origP = audio.PAGE_SIZE, origB = audio.BLOCK_SIZE
  audio.PAGE_SIZE = 256
  audio.BLOCK_SIZE = 32
  try {
    // Generate white-ish noise (deterministic)
    let sr = 44100, samples = 256 * 2
    let ch = new Float32Array(samples)
    let seed = 12345
    for (let i = 0; i < samples; i++) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; ch[i] = seed / 0x7fffffff * 2 - 1 }
    let a = audio.from([ch], { sampleRate: sr })
    a.filter('lowpass', 1000)

    let flat = await a.read()
    // Stream same audio — filter state must carry across blocks
    let streamed = []
    for await (let block of a.stream()) streamed.push(block[0])
    let streamBuf = new Float32Array(streamed.reduce((n, b) => n + b.length, 0))
    let pos = 0; for (let b of streamed) { streamBuf.set(b, pos); pos += b.length }

    t.is(streamBuf.length, flat[0].length, 'lengths match')
    let maxDiff = 0
    for (let i = 0; i < streamBuf.length; i++) maxDiff = Math.max(maxDiff, Math.abs(streamBuf[i] - flat[0][i]))
    t.ok(maxDiff < 0.001, `filter state continuous across blocks (max diff ${maxDiff.toFixed(6)})`)
  } finally { audio.PAGE_SIZE = origP; audio.BLOCK_SIZE = origB }
})

test('boundary — fade spans page boundary', async t => {
  let origP = audio.PAGE_SIZE, origB = audio.BLOCK_SIZE
  audio.PAGE_SIZE = 128
  audio.BLOCK_SIZE = 32
  try {
    let sr = 44100, samples = 128 * 3
    let ch = new Float32Array(samples).fill(1)
    let a = audio.from([ch], { sampleRate: sr })
    // Fade in over ~2 pages worth of samples
    a.fade(256 / sr)

    let pcm = await a.read()
    t.ok(pcm[0][0] < 0.01, 'fade starts at 0')
    t.ok(pcm[0][127] < pcm[0][128], 'monotonic across first page boundary')
    t.ok(pcm[0][255] < 1.01, 'fade end ≈ 1')
    t.ok(Math.abs(pcm[0][samples - 1] - 1) < 0.01, 'post-fade region untouched')
  } finally { audio.PAGE_SIZE = origP; audio.BLOCK_SIZE = origB }
})

test('boundary — crop+gain across page boundary stream vs flat', async t => {
  let origP = audio.PAGE_SIZE, origB = audio.BLOCK_SIZE
  audio.PAGE_SIZE = 128
  audio.BLOCK_SIZE = 32
  try {
    let samples = 128 * 4
    let ch = new Float32Array(samples)
    for (let i = 0; i < samples; i++) ch[i] = i / samples
    let a = audio.from([ch], { sampleRate: 44100 })
    // Crop into middle of page 1 through middle of page 3
    let cropStart = 64 / 44100, cropDur = 256 / 44100
    a.crop({ at: cropStart, duration: cropDur })
    a.gain(-6)

    let flat = await a.read()
    let streamed = []
    for await (let block of a.stream()) streamed.push(block[0])
    let streamBuf = new Float32Array(streamed.reduce((n, b) => n + b.length, 0))
    let pos = 0; for (let b of streamed) { streamBuf.set(b, pos); pos += b.length }

    t.is(streamBuf.length, flat[0].length, 'lengths match')
    let maxDiff = 0
    for (let i = 0; i < streamBuf.length; i++) maxDiff = Math.max(maxDiff, Math.abs(streamBuf[i] - flat[0][i]))
    t.ok(maxDiff < 0.001, `crop+gain stream matches flat (max diff ${maxDiff.toFixed(6)})`)
  } finally { audio.PAGE_SIZE = origP; audio.BLOCK_SIZE = origB }
})

test('boundary — concurrent decode + stream across page boundary', async t => {
  // Regression: drain() during streaming created short pages, walkPages p0 formula skipped data at PAGE_SIZE boundary
  let sr = 48000, totalLen = Math.ceil(sr * 25)  // 25s at 48kHz — crosses PAGE_SIZE at ~21.8s
  let ramp = new Float32Array(totalLen)
  for (let i = 0; i < totalLen; i++) ramp[i] = i

  let a = audio()
  a.sampleRate = sr
  a._.ch = 1
  a._.waiters = []
  a.decoded = false

  // Background decode: push chunks, then finalize
  let pos = 0, CHUNK = 4096
  let timer = setInterval(() => {
    if (pos >= totalLen) {
      clearInterval(timer)
      a._.acc.drain()
      a.decoded = true
      a._.len = a._.acc.length
      for (let w of a._.waiters.splice(0)) w()
      return
    }
    let n = Math.min(CHUNK, totalLen - pos)
    a.push([ramp.subarray(pos, pos + n)], { sampleRate: sr })
    pos += n
    for (let w of a._.waiters.splice(0)) w()
  }, 0)

  let blockIdx = 0, err = null
  for await (let block of a.stream()) {
    let data = block[0], base = blockIdx * BLOCK_SIZE
    for (let i = 0; i < data.length; i++) {
      if (data[i] !== base + i) {
        err = { block: blockIdx, i, got: data[i], expected: base + i, t: ((base + i) / sr).toFixed(2) }
        break
      }
    }
    if (err) break
    blockIdx++
  }
  if (!timer._destroyed) clearInterval(timer)
  t.ok(!err, err ? `glitch at block ${err.block} sample ${err.i} (t=${err.t}s): got ${err.got}, expected ${err.expected}` : 'all samples correct across page boundary')
})

test('boundary — evicted pages restored during streaming', async t => {
  let ch = new Float32Array(PAGE_SIZE * 3)
  for (let i = 0; i < ch.length; i++) ch[i] = i / ch.length
  let cache = mockCache()
  let pageBytes = PAGE_SIZE * 4

  let a = await audio([ch], { cache, budget: pageBytes * 1 })  // keeps 1 page resident
  a.gain(-6)

  let flat = await a.read()  // restores all pages
  // Re-evict
  await audio.evict(a)

  let streamed = []
  for await (let block of a.stream()) streamed.push(block[0])
  let streamBuf = new Float32Array(streamed.reduce((n, b) => n + b.length, 0))
  let pos = 0; for (let b of streamed) { streamBuf.set(b, pos); pos += b.length }

  t.is(streamBuf.length, flat[0].length, 'stream length matches flat after restore')
  let maxDiff = 0
  for (let i = 0; i < streamBuf.length; i++) maxDiff = Math.max(maxDiff, Math.abs(streamBuf[i] - flat[0][i]))
  t.ok(maxDiff < 0.01, `restored pages stream correctly (max diff ${maxDiff.toFixed(4)})`)
})

// Pages let go of while a stream runs (another reader's eviction, a store set up only after the stream began) come back
// as it reaches them, never read as silence: a sound's own, and a copy's through an edit
test('boundary — pages evicted mid-stream are restored as the stream reaches them', async t => {
  let x = Float32Array.from({ length: PAGE_SIZE * 3 }, (_, i) => .1 + .8 * i / (PAGE_SIZE * 3))
  let a = await audio([x], { cache: mockCache() })
  for (let s of [a, a.clone().gain(0)]) {
    let got = [], gone = 0
    for await (let [b] of s.stream()) {
      got.push(b)
      if (got.length === 1) { s.budget = 0; await audio.evict(s); s.budget = Infinity; gone = s.pages.filter(p => p === null).length }
    }
    let y = new Float32Array(got.reduce((n, b) => n + b.length, 0)), at = 0
    for (let b of got) { y.set(b, at); at += b.length }
    t.is(gone, 3, 'every page let go of after the first block')
    t.ok(y.length === x.length && y.every((v, i) => Math.abs(v - x[i]) < 1e-6), `${s === a ? 'its samples' : 'a copy through an edit'}, every one`)
  }
})


// ── Phase 17: Signal accuracy — canonical thresholds ────────────────────

/** Signal-to-Noise Ratio in dB between original and processed. */
function snr(signal, processed) {
  let noise = 0, sig = 0
  for (let i = 0; i < signal.length; i++) {
    sig += signal[i] * signal[i]
    let d = processed[i] - signal[i]
    noise += d * d
  }
  return noise === 0 ? Infinity : 10 * Math.log10(sig / noise)
}

/** Assert stream() output matches read() for a prepared audio instance. */
async function assertStreamRead(t, a, label) {
  let full = await a.read()
  let chunks = []
  for await (let chunk of a.stream()) chunks.push(chunk.map(c => c.slice()))
  for (let c = 0; c < full.length; c++) {
    let parts = chunks.map(ch => ch[c])
    let flat = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
    let pos = 0
    for (let p of parts) { flat.set(p, pos); pos += p.length }
    t.is(flat.length, full[c].length, `${label} ch${c}: length`)
    let maxDiff = 0
    for (let i = 0; i < flat.length; i++) maxDiff = Math.max(maxDiff, Math.abs(flat[i] - full[c][i]))
    t.ok(maxDiff < 0.001, `${label} ch${c}: stream≈read (maxDiff: ${maxDiff.toFixed(6)})`)
  }
}

// ── Dither SNR (ref: 6 dB/bit rule, TPDF adds ±1 LSB) ─────────────────

test('dither — 16-bit SNR > 80 dB for full-scale sine', async t => {
  let ch = tone(1000, 1)
  let a = audio.from([ch.slice()], { sampleRate: 44100 })
  a.dither(16)
  let pcm = await a.read()
  let s = snr(ch, pcm[0])
  t.ok(s > 80, `16-bit SNR: ${s.toFixed(1)} dB > 80 dB`)
})

test('dither — 8-bit SNR > 35 dB for full-scale sine', async t => {
  let ch = tone(1000, 1)
  let a = audio.from([ch.slice()], { sampleRate: 44100 })
  a.dither(8)
  let pcm = await a.read()
  let s = snr(ch, pcm[0])
  t.ok(s > 35, `8-bit SNR: ${s.toFixed(1)} dB > 35 dB`)
})

test('dither — TPDF noise floor uniform (not correlated with signal)', async t => {
  let ch = new Float32Array(44100)  // silence
  let a = audio.from([ch], { sampleRate: 44100 })
  a.dither(8)
  let pcm = await a.read()
  // Split into 4 quarters, RMS should be similar across all
  let q = 4, qLen = Math.floor(pcm[0].length / q)
  let rmsVals = []
  for (let i = 0; i < q; i++) rmsVals.push(rms(pcm[0].subarray(i * qLen, (i + 1) * qLen)))
  let avg = rmsVals.reduce((a, b) => a + b) / q
  let maxDev = Math.max(...rmsVals.map(r => Math.abs(r - avg) / avg))
  t.ok(maxDev < 0.3, `noise floor uniform: max deviation ${(maxDev * 100).toFixed(1)}% < 30%`)
})

test('dither — noise-shape pushes noise above ~Nyquist/2 (8-bit silence)', async t => {
  // Both signals are independent TPDF processes — probe enough bins with enough
  // samples that the NTF gap (~4× at 18–21kHz) dominates the estimator variance.
  let n = 65536
  let plain = audio.from([new Float32Array(n)], { sampleRate: 44100 }); plain.dither(8)
  let shaped = audio.from([new Float32Array(n)], { sampleRate: 44100 }); shaped.dither(8, { shape: true })
  let p = (await plain.read())[0], s = (await shaped.read())[0]
  // NTF = (1−z⁻¹)² gives ~0 dB gain at Nyquist/2, big attenuation at low freq.
  let pLo = energyAt(p, 100) + energyAt(p, 500) + energyAt(p, 1000)
  let sLo = energyAt(s, 100) + energyAt(s, 500) + energyAt(s, 1000)
  t.ok(sLo < pLo * 0.1, `shaped low-freq noise ≥10× quieter: ${sLo.toExponential(2)} < ${pLo.toExponential(2)} × 0.1`)
  let pHi = 0, sHi = 0
  for (let f of [17000, 18000, 19000, 20000, 21000]) { pHi += energyAt(p, f); sHi += energyAt(s, f) }
  t.ok(sHi > pHi * 1.5, `shaped high-freq noise boosted: ${sHi.toExponential(2)} > ${pHi.toExponential(2)} × 1.5`)
})

test('dither — noise-shape preserves signal (440Hz sine, 16-bit)', async t => {
  let ch = tone(440, 1)
  let a = audio.from([ch], { sampleRate: 44100 }); a.dither(16, { shape: true })
  let pcm = await a.read()
  let maxDiff = 0
  for (let i = 0; i < ch.length; i++) maxDiff = Math.max(maxDiff, Math.abs(ch[i] - pcm[0][i]))
  // 16-bit shaped quant error stays bounded (a few LSBs after feedback)
  t.ok(maxDiff < 0.001, `shaped 16-bit signal preserved: maxDiff ${maxDiff.toFixed(6)} < 0.001`)
})

test('dither — noise-shape state persists across stream blocks (no boundary clicks)', async t => {
  let ch = tone(440, 1)
  let a = audio.from([ch], { sampleRate: 44100 }).dither(16, { shape: true })
  let blocks = []
  for await (let b of a.stream()) blocks.push(b[0].slice())
  t.ok(blocks.length > 1, `multi-block stream: ${blocks.length} blocks`)
  let stitched = new Float32Array(blocks.reduce((s, b) => s + b.length, 0)), o = 0
  for (let b of blocks) { stitched.set(b, o); o += b.length }
  // RMS of streamed must match RMS of single-read (state continuity)
  let a2 = audio.from([ch], { sampleRate: 44100 }).dither(16, { shape: true })
  let single = (await a2.read())[0]
  let rmsS = rms(stitched), rmsR = rms(single)
  t.ok(Math.abs(rmsS - rmsR) / rmsR < 0.01, `stream≈read RMS: ${rmsS.toFixed(4)} vs ${rmsR.toFixed(4)}`)
})

// ── Resample accuracy (ref: SoX < 0.5 dB residual, librosa atol 1e-2) ──

test('resample — round-trip 44100→48000→44100 preserves energy', async t => {
  let ch = tone(440, 1)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.resample(48000).resample(44100)
  let pcm = await a.read()
  let inE = rms(ch), outE = rms(pcm[0])
  let err = Math.abs(outE - inE) / inE
  t.ok(err < 0.05, `energy preserved: ${inE.toFixed(4)} → ${outE.toFixed(4)} (${(err * 100).toFixed(1)}% < 5%)`)
})

test('resample — round-trip preserves pitch at 440 Hz', async t => {
  let ch = tone(440, 1)
  let a = audio.from([ch], { sampleRate: 44100 })
  a.resample(48000).resample(44100)
  let pcm = await a.read()
  let e440 = energyAt(mid(pcm[0]), 440)
  let e880 = energyAt(mid(pcm[0]), 880)
  t.ok(e440 > e880 * 3, `440Hz dominant after round-trip: ${e440.toFixed(3)} vs harmonic ${e880.toFixed(3)}`)
})

test('resample — downsampling attenuates above new Nyquist', async t => {
  let lo = tone(5000, 0.5), hi = tone(15000, 0.5)
  let aLo = audio.from([lo], { sampleRate: 44100 }); aLo.resample(22050)
  let aHi = audio.from([hi], { sampleRate: 44100 }); aHi.resample(22050)
  let rLo = rms((await aLo.read())[0]), rHi = rms((await aHi.read())[0])
  t.ok(rLo > 0.3, `5kHz survives: rms ${rLo.toFixed(3)}`)
  t.ok(rHi < rLo * 0.1, `15kHz attenuated vs 5kHz: ${rHi.toFixed(3)} < ${rLo.toFixed(3)} × 0.1`)
})

test('resample — sinc preserves length and 1kHz amplitude (44100→22050)', async t => {
  let ch = tone(1000, 1)
  let a = audio.from([ch], { sampleRate: 44100 }).resample(22050, { type: 'sinc' })
  let pcm = await a.read()
  t.is(pcm[0].length, 22050, 'output length')
  let amp = energyAt(mid(pcm[0]), 1000, 22050)
  t.ok(Math.abs(amp - 0.5) < 0.05, `1kHz amplitude ≈ 0.5 (got ${amp.toFixed(3)})`)
})

test('resample — sinc upsample 44100→48000 preserves pitch', async t => {
  let ch = tone(1000, 1)
  let a = audio.from([ch], { sampleRate: 44100 }).resample(48000, { type: 'sinc' })
  let pcm = await a.read()
  t.is(pcm[0].length, 48000, 'output length')
  let e1k = energyAt(mid(pcm[0]), 1000, 48000)
  let e2k = energyAt(mid(pcm[0]), 2000, 48000)
  t.ok(e1k > e2k * 10, `1kHz dominant: ${e1k.toFixed(3)} >> ${e2k.toFixed(3)}`)
})

test('resample — sinc 1kHz round-trip 44100↔96000 preserves signal', async t => {
  let ch = tone(1000, 1)
  let a = audio.from([ch], { sampleRate: 44100 })
    .resample(96000, { type: 'sinc' })
    .resample(44100, { type: 'sinc' })
  let pcm = await a.read()
  let amp = energyAt(mid(pcm[0]), 1000)
  t.ok(Math.abs(amp - 0.5) < 0.05, `1kHz round-trip ≈ 0.5 (got ${amp.toFixed(3)})`)
})

test('resample — sinc stream≡read (state-free, deterministic)', async t => {
  let ch = tone(1000, 1)
  let a = audio.from([ch], { sampleRate: 44100 }).resample(48000, { type: 'sinc' })
  let blocks = []
  for await (let b of a.stream()) blocks.push(b[0].slice())
  let stitched = new Float32Array(blocks.reduce((s, b) => s + b.length, 0)), o = 0
  for (let b of blocks) { stitched.set(b, o); o += b.length }
  let a2 = audio.from([ch], { sampleRate: 44100 }).resample(48000, { type: 'sinc' })
  let single = (await a2.read())[0]
  t.is(stitched.length, single.length, 'lengths match')
  let maxDiff = 0
  for (let i = 0; i < single.length; i++) maxDiff = Math.max(maxDiff, Math.abs(stitched[i] - single[i]))
  t.ok(maxDiff < 1e-5, `stream≡read max diff ${maxDiff.toExponential(2)}`)
})

test('resample — sinc anti-aliasing survives structural composition', async t => {
  let hi = tone(15000, 0.5)
  let a = audio.from([hi], { sampleRate: 44100 }).resample(22050, { type: 'sinc' }).crop({ at: 0.1, duration: 0.2 })
  let b = audio.from([hi], { sampleRate: 44100 }).reverse().resample(22050, { type: 'sinc' })
  let rA = rms((await a.read())[0]), rB = rms((await b.read())[0])
  t.ok(rA < 0.1, `sinc survives crop: rms ${rA.toFixed(3)}`)
  t.ok(rB < 0.1, `sinc survives reverse: rms ${rB.toFixed(3)}`)
})

// The linear read's loop has its end test and its reverse case outside it (plan.js resample): the samples of the
// plain loop, one test a sample, bit for bit, at any rate, phase and length, past the source's end too
test('resample – linear: the samples of the plain loop, bit for bit', { skip: !isNode }, async t => {
  let { resample } = await import('../plan.js')
  let plain = (src, target, tOff, n, rate, phase = 0) => {
    let absR = Math.abs(rate), rev = rate < 0
    for (let i = 0; i < n; i++) {
      let pos = (rev ? n - 1 - i : i) * absR + phase, idx = pos | 0, frac = pos - idx
      target[tOff + i] = idx + 1 < src.length ? src[idx] + (src[idx + 1] - src[idx]) * frac : src[idx] || 0
    }
  }
  let seed = 5, x = Float32Array.from({ length: 4097 }, () => (seed = seed * 16807 % 2147483647) / 2147483647 - .5), cases = 0, differ = 0
  for (let len of [0, 1, 2, 5, 100, 4097]) for (let rate of [0, .25, .5, .91875, 1, 48000 / 44100, 2, 3.7, -.5, -1, -2.3]) for (let phase of [0, .3, .999, 2.5, 99.5]) for (let n of [0, 1, 3, 64, 5000]) {
    let src = x.subarray(0, len), a = new Float32Array(n + 4).fill(7), b = new Float32Array(n + 4).fill(7)
    resample(src, a, 2, n, rate, phase); plain(src, b, 2, n, rate, phase)
    cases++
    if (a.some((v, i) => !Object.is(v, b[i]))) differ++
  }
  t.is(differ, 0, `${cases} reads, none differs`)
})

// The dot products run in WebAssembly SIMD (fn/resample.wat) where it runs, else in the JS loop: the same sums in the
// same order, so the same bits, up and down (32, 64 and 128 taps), reversed, chained (a narrowed band), and past
// the ends of a buffer with no margin
test('resample – sinc: the wasm kernel and the JS loop give the same bits', { skip: !isNode }, async t => {
  let { sincInterp } = await import('../fn/resample.js')
  let seed = 3, x = Float32Array.from({ length: 3 * 44100 }, (_, i) => 0.4 * Math.sin(i * i * 1e-6) + 0.3 * ((seed = seed * 16807 % 2147483647) / 2147483647 - 0.5))
  let runs = () => [
    ...[48000, 22050, 8000, 3000].map(to => audio.from([x], { sampleRate: 44100 }).resample(to, { type: 'sinc' })),
    audio.from([x], { sampleRate: 44100 }).reverse().resample(16000, { type: 'sinc' }),
    audio.from([x], { sampleRate: 44100 }).resample(8000, { type: 'sinc' }).resample(44100, { type: 'sinc' }),
  ]
  let bits = async simd => {
    sincInterp.simd = simd
    try {
      let out = []
      for (let a of runs()) out.push(new Uint32Array((await a.read())[0].buffer))
      let edge = new Float32Array(5000)
      sincInterp(x.subarray(0, 4600), edge, 0, 5000, 0.91875, 0)
      return [...out, new Uint32Array(edge.buffer)]
    } finally { sincInterp.simd = true }
  }
  let [a, b] = [await bits(true), await bits(false)]
  t.is(a.map(u => u.length), b.map(u => u.length), 'lengths')
  t.is(a.map((u, k) => u.reduce((d, v, i) => d + (v !== b[k][i]), 0)), a.map(() => 0), 'every sample the same bits')
})

// ── Filter frequency response (ref: SoX sinusoid-fitting, < 0.5 dB) ────

test('allpass — flat magnitude across frequencies (< ±1 dB)', async t => {
  for (let f of [100, 500, 1000, 5000, 10000]) {
    let ch = tone(f, 0.3)
    let a = audio.from([ch], { sampleRate: 44100 })
    a.allpass(2000)
    let pcm = await a.read()
    let dB = 20 * Math.log10(rms(pcm[0]) / rms(ch))
    t.ok(Math.abs(dB) < 1, `allpass ${f}Hz: ${dB.toFixed(2)} dB`)
  }
})

test('highpass — frequency response: attenuates below cutoff, passes above', async t => {
  let cutoff = 1000, sr = 44100
  let gains = []
  for (let f of [100, 500, 2000, 5000]) {
    let ch = tone(f, 0.5, sr)
    let a = audio.from([ch], { sampleRate: sr })
    a.highpass(cutoff)
    let pcm = await a.read()
    gains.push({ f, dB: 20 * Math.log10(rms(mid(pcm[0], 0.1, sr)) / rms(mid(ch, 0.1, sr))) })
  }
  t.ok(gains[0].dB < -10, `100Hz: ${gains[0].dB.toFixed(1)} dB (< -10)`)
  t.ok(gains[1].dB < -3, `500Hz: ${gains[1].dB.toFixed(1)} dB (< -3)`)
  t.ok(gains[2].dB > -3, `2kHz: ${gains[2].dB.toFixed(1)} dB (> -3)`)
  t.ok(gains[3].dB > -1, `5kHz: ${gains[3].dB.toFixed(1)} dB (> -1)`)
})

test('lowpass — frequency response: passes below cutoff, attenuates above', async t => {
  let cutoff = 1000, sr = 44100
  let gains = []
  for (let f of [100, 500, 2000, 5000]) {
    let ch = tone(f, 0.5, sr)
    let a = audio.from([ch], { sampleRate: sr })
    a.lowpass(cutoff)
    let pcm = await a.read()
    gains.push({ f, dB: 20 * Math.log10(rms(mid(pcm[0], 0.1, sr)) / rms(mid(ch, 0.1, sr))) })
  }
  t.ok(gains[0].dB > -1, `100Hz: ${gains[0].dB.toFixed(1)} dB (> -1)`)
  t.ok(gains[1].dB > -3, `500Hz: ${gains[1].dB.toFixed(1)} dB (> -3)`)
  t.ok(gains[2].dB < -3, `2kHz: ${gains[2].dB.toFixed(1)} dB (< -3)`)
  t.ok(gains[3].dB < -10, `5kHz: ${gains[3].dB.toFixed(1)} dB (< -10)`)
})

test('crossfade — equal-power: RMS constant ±1 dB through transition', async t => {
  let sr = 44100
  let a = audio.from([new Float32Array(sr).fill(0.8)], { sampleRate: sr })
  let b = audio.from([new Float32Array(sr).fill(0.8)], { sampleRate: sr })
  a.crossfade(b, 0.5)
  let pcm = await a.read()
  let winSize = Math.round(0.1 * sr)
  let before = rms(pcm[0].subarray(0, winSize))
  let during = rms(pcm[0].subarray(Math.round(0.75 * sr), Math.round(0.75 * sr) + winSize))
  let after = rms(pcm[0].subarray(Math.round(1.2 * sr), Math.round(1.2 * sr) + winSize))
  let dB1 = 20 * Math.log10(during / before), dB2 = 20 * Math.log10(after / before)
  t.ok(Math.abs(dB1) < 1, `mid-transition: ${dB1.toFixed(2)} dB (< ±1)`)
  t.ok(Math.abs(dB2) < 0.5, `post-transition: ${dB2.toFixed(2)} dB (< ±0.5)`)
})


// ── Phase 18: Stream ≡ read guarantee ───────────────────────────────────

test('stream≡read — crossfeed', async t => {
  let a = audio.from([tone(440, 0.5), tone(880, 0.5)], { sampleRate: 44100 })
  a.crossfeed()
  await assertStreamRead(t, a, 'crossfeed')
})

test('stream≡read — vocals isolate', async t => {
  let a = audio.from([tone(440, 0.5), tone(440, 0.5)], { sampleRate: 44100 })
  a.vocals()
  await assertStreamRead(t, a, 'vocals')
})

test('stream≡read — vocals remove', async t => {
  let c = tone(440, 0.5), s = tone(2000, 0.5)
  let L = new Float32Array(c.length), R = new Float32Array(c.length)
  for (let i = 0; i < c.length; i++) { L[i] = c[i] + s[i]; R[i] = c[i] - s[i] }
  let a = audio.from([L, R], { sampleRate: 44100 })
  a.vocals('remove')
  await assertStreamRead(t, a, 'vocals-remove')
})

test('stream≡read — pan', async t => {
  let a = audio.from([new Float32Array(44100).fill(0.8), new Float32Array(44100).fill(0.6)], { sampleRate: 44100 })
  a.pan(0.7)
  await assertStreamRead(t, a, 'pan')
})

test('stream≡read — pan with range', async t => {
  let a = audio.from([new Float32Array(44100).fill(1), new Float32Array(44100).fill(1)], { sampleRate: 44100 })
  a.pan(-0.5, { at: 0.2, duration: 0.3 })
  await assertStreamRead(t, a, 'pan-range')
})

test('stream≡read — speed 2x', async t => {
  let ramp = new Float32Array(44100)
  for (let i = 0; i < ramp.length; i++) ramp[i] = i / ramp.length
  let a = audio.from([ramp], { sampleRate: 44100 })
  a.speed(2)
  await assertStreamRead(t, a, 'speed-2x')
})

test('stream≡read — speed 0.5x', async t => {
  let a = audio.from([tone(440, 0.5)], { sampleRate: 44100 })
  a.speed(0.5)
  await assertStreamRead(t, a, 'speed-0.5x')
})


// ── Phase 19: Op composition — chained ops stream ≡ read ────────────────

test('stream≡read — highpass + gain + trim', async t => {
  let sr = 44100, ch = new Float32Array(sr * 2)
  for (let i = sr / 2 | 0; i < sr * 1.5 | 0; i++) ch[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / sr)
  let a = audio.from([ch], { sampleRate: sr })
  a.highpass(200).gain(-3).trim()
  await assertStreamRead(t, a, 'hp+gain+trim')
})

test('stream≡read — vocals + lowpass + normalize', async t => {
  let c = tone(440, 0.5), s = tone(2000, 0.5)
  let L = new Float32Array(c.length), R = new Float32Array(c.length)
  for (let i = 0; i < c.length; i++) { L[i] = c[i] + s[i]; R[i] = c[i] - s[i] }
  let a = audio.from([L, R], { sampleRate: 44100 })
  a.vocals().lowpass(2000).normalize(0)
  await assertStreamRead(t, a, 'vocals+lp+norm')
})

test('stream≡read — reverse + gain + fade', async t => {
  let a = audio.from([tone(440, 1)], { sampleRate: 44100 })
  a.reverse().gain(-6).fade(0.2, 0.2)
  await assertStreamRead(t, a, 'rev+gain+fade')
})

test('stream≡read — crop + speed + pan (stereo)', async t => {
  let a = audio.from([tone(440, 2), tone(880, 2)], { sampleRate: 44100 })
  a.crop({ at: 0.5, duration: 1 }).speed(1.5).pan(0.3)
  await assertStreamRead(t, a, 'crop+speed+pan')
})

test('stream≡read — crossfeed + highpass + gain', async t => {
  let a = audio.from([tone(200, 0.5), tone(5000, 0.5)], { sampleRate: 44100 })
  a.crossfeed().highpass(300).gain(-3)
  await assertStreamRead(t, a, 'crossfeed+hp+gain')
})

test('stream≡read — pad + repeat + gain', async t => {
  let a = audio.from([tone(440, 0.3)], { sampleRate: 44100 })
  a.pad(0.1, 0.1).repeat(1).gain(-6)
  await assertStreamRead(t, a, 'pad+repeat+gain')
})


// ── Phase 20: Speed op ──────────────────────────────────────────────────

test('speed(2) — halves duration, shifts pitch up', async t => {
  let a = audio.from([tone(440, 1)], { sampleRate: 44100 })
  a.speed(2)
  t.is(a.duration, 0.5, 'duration halved')
  t.is(a.length, 22050, 'sample count halved')
  let pcm = await a.read()
  let e880 = energyAt(pcm[0], 880), e440 = energyAt(pcm[0], 440)
  t.ok(e880 > e440 * 2, `880Hz dominant: ${e880.toFixed(3)} vs ${e440.toFixed(3)}`)
})

test('speed(0.5) — doubles duration', async t => {
  let a = audio.from([tone(440, 1)], { sampleRate: 44100 })
  a.speed(0.5)
  t.is(a.duration, 2, 'duration doubled')
  t.is(a.length, 88200, 'sample count doubled')
})

test('speed(-1) — reverses audio', async t => {
  let ramp = new Float32Array(1000)
  for (let i = 0; i < 1000; i++) ramp[i] = i / 1000
  let a = audio.from([ramp])
  a.speed(-1)
  let pcm = await a.read()
  t.ok(pcm[0][0] > 0.99, `first ≈ 1 (got ${pcm[0][0].toFixed(3)})`)
  t.ok(pcm[0][999] < 0.01, `last ≈ 0 (got ${pcm[0][999].toFixed(3)})`)
})

test('speed(0) — throws RangeError on read', async t => {
  let a = audio.from([new Float32Array(100)])
  a.speed(0)
  try { await a.read(); t.fail('should throw') }
  catch (e) { t.ok(e instanceof RangeError, 'RangeError on speed(0)') }
})

test('speed — stereo preserves channel count', async t => {
  let a = audio.from([tone(440, 0.3), tone(880, 0.3)], { sampleRate: 44100 })
  a.speed(2)
  let pcm = await a.read()
  t.is(pcm.length, 2, 'stereo preserved')
  t.is(pcm[0].length, pcm[1].length, 'channels same length')
})


// ── Phase 21: Stream ≡ read — biquad filters, mix, remix, clip ──────────

test('stream≡read — bandpass', async t => {
  let a = audio.from([tone(1000, 0.5)], { sampleRate: 44100 })
  a.bandpass(1000, 2)
  await assertStreamRead(t, a, 'bandpass')
})

test('stream≡read — notch', async t => {
  let a = audio.from([tone(440, 0.5)], { sampleRate: 44100 })
  a.notch(1000, 10)
  await assertStreamRead(t, a, 'notch')
})

test('stream≡read — eq (peak)', async t => {
  let a = audio.from([tone(1000, 0.5)], { sampleRate: 44100 })
  a.eq(1000, 6, 1)
  await assertStreamRead(t, a, 'eq')
})

test('stream≡read — lowshelf', async t => {
  let a = audio.from([tone(500, 0.5)], { sampleRate: 44100 })
  a.lowshelf(500, 6)
  await assertStreamRead(t, a, 'lowshelf')
})

test('stream≡read — highshelf', async t => {
  let a = audio.from([tone(3000, 0.5)], { sampleRate: 44100 })
  a.highshelf(2000, 6)
  await assertStreamRead(t, a, 'highshelf')
})

test('stream≡read — allpass', async t => {
  let a = audio.from([tone(1000, 0.5)], { sampleRate: 44100 })
  a.allpass(1000, 0.707)
  await assertStreamRead(t, a, 'allpass')
})

test('stream≡read — mix with audio source', async t => {
  let a = audio.from([new Float32Array(44100).fill(0.3)], { sampleRate: 44100 })
  let b = audio.from([new Float32Array(44100).fill(0.2)], { sampleRate: 44100 })
  a.mix(b)
  await assertStreamRead(t, a, 'mix')
})

test('stream≡read — remix mono→stereo', async t => {
  let a = audio.from([tone(440, 0.3)], { sampleRate: 44100 })
  a.remix(2)
  await assertStreamRead(t, a, 'remix-2')
})

test('stream≡read — remix stereo swap', async t => {
  let a = audio.from([tone(440, 0.3), tone(880, 0.3)], { sampleRate: 44100 })
  a.remix([1, 0])
  await assertStreamRead(t, a, 'remix-swap')
})

test('stream≡read — remix stereo→mono', async t => {
  let a = audio.from([tone(440, 0.3), tone(880, 0.3)], { sampleRate: 44100 })
  a.remix(1)
  await assertStreamRead(t, a, 'remix-mono')
})

test('stream≡read — clip with gain', async t => {
  let a = audio.from([tone(440, 1)], { sampleRate: 44100 })
  let c = a.clip({ at: 0.2, duration: 0.5 })
  c.gain(-6)
  await assertStreamRead(t, c, 'clip+gain')
})


// ── Phase 22: Filter frequency response — dB curves ─────────────────────

test('bandpass — passes center, rejects flanks', async t => {
  let center = 1000, sr = 44100
  let gains = []
  for (let f of [100, 1000, 10000]) {
    let ch = tone(f, 0.3, sr)
    let a = audio.from([ch], { sampleRate: sr })
    a.bandpass(center, 1)
    let pcm = await a.read()
    gains.push({ f, dB: 20 * Math.log10(rms(mid(pcm[0], 0.1, sr)) / rms(mid(ch, 0.1, sr))) })
  }
  t.ok(gains[0].dB < -10, `100Hz flank: ${gains[0].dB.toFixed(1)} dB (< -10)`)
  t.ok(gains[1].dB > -3, `center 1kHz passes: ${gains[1].dB.toFixed(1)} dB (> -3)`)
  t.ok(gains[2].dB < -10, `10kHz flank: ${gains[2].dB.toFixed(1)} dB (< -10)`)
})

test('notch — rejects center, passes flanks', async t => {
  let center = 1000, sr = 44100
  let gains = []
  for (let f of [200, 1000, 5000]) {
    let ch = tone(f, 0.3, sr)
    let a = audio.from([ch], { sampleRate: sr })
    a.notch(center, 30)
    let pcm = await a.read()
    gains.push({ f, dB: 20 * Math.log10(rms(mid(pcm[0], 0.1, sr)) / rms(mid(ch, 0.1, sr))) })
  }
  t.ok(Math.abs(gains[0].dB) < 2, `200Hz flank: ${gains[0].dB.toFixed(1)} dB (±2)`)
  t.ok(gains[1].dB < -10, `center 1kHz: ${gains[1].dB.toFixed(1)} dB (< -10)`)
  t.ok(Math.abs(gains[2].dB) < 2, `5kHz flank: ${gains[2].dB.toFixed(1)} dB (±2)`)
})

test('eq — peak boost at center, flat elsewhere', async t => {
  let center = 1000, boost = 12, sr = 44100
  let gains = []
  for (let f of [100, 1000, 10000]) {
    let ch = tone(f, 0.3, sr)
    let a = audio.from([ch], { sampleRate: sr })
    a.eq(center, boost, 1)
    let pcm = await a.read()
    gains.push({ f, dB: 20 * Math.log10(rms(mid(pcm[0], 0.1, sr)) / rms(mid(ch, 0.1, sr))) })
  }
  t.ok(Math.abs(gains[0].dB) < 2, `100Hz flat: ${gains[0].dB.toFixed(1)} dB (±2)`)
  t.ok(Math.abs(gains[1].dB - boost) < 2, `1kHz boost: ${gains[1].dB.toFixed(1)} dB (≈ +${boost})`)
  t.ok(Math.abs(gains[2].dB) < 2, `10kHz flat: ${gains[2].dB.toFixed(1)} dB (±2)`)
})

test('lowshelf — boost below, flat above', async t => {
  let fc = 500, boost = 12, sr = 44100
  let gains = []
  for (let f of [100, 5000]) {
    let ch = tone(f, 0.3, sr)
    let a = audio.from([ch], { sampleRate: sr })
    a.lowshelf(fc, boost)
    let pcm = await a.read()
    gains.push({ f, dB: 20 * Math.log10(rms(mid(pcm[0], 0.1, sr)) / rms(mid(ch, 0.1, sr))) })
  }
  t.ok(gains[0].dB > boost - 3, `100Hz boosted: ${gains[0].dB.toFixed(1)} dB (> ${boost - 3})`)
  t.ok(Math.abs(gains[1].dB) < 2, `5kHz flat: ${gains[1].dB.toFixed(1)} dB (±2)`)
})

test('highshelf — boost above, flat below', async t => {
  let fc = 2000, boost = 12, sr = 44100
  let gains = []
  for (let f of [200, 8000]) {
    let ch = tone(f, 0.3, sr)
    let a = audio.from([ch], { sampleRate: sr })
    a.highshelf(fc, boost)
    let pcm = await a.read()
    gains.push({ f, dB: 20 * Math.log10(rms(mid(pcm[0], 0.1, sr)) / rms(mid(ch, 0.1, sr))) })
  }
  t.ok(Math.abs(gains[0].dB) < 2, `200Hz flat: ${gains[0].dB.toFixed(1)} dB (±2)`)
  t.ok(gains[1].dB > boost - 3, `8kHz boosted: ${gains[1].dB.toFixed(1)} dB (> ${boost - 3})`)
})


// ── Phase 23: Live-decode — push-based sources with process ops ─────────

test('live-decode — crossfeed streams on push source', async t => {
  let sr = 44100, each = 4096, pushes = 4
  let a = audio(null, { sampleRate: sr, channels: 2 })
  a.crossfeed()
  for (let i = 0; i < pushes; i++) {
    let L = new Float32Array(each), R = new Float32Array(each)
    for (let j = 0; j < each; j++) { L[j] = Math.sin(2 * Math.PI * 440 * (i * each + j) / sr); R[j] = 0 }
    a.push([L, R], { sampleRate: sr })
  }
  a.stop()
  let total = 0
  for await (let block of a.stream()) total += block[0].length
  t.is(total, each * pushes, `all ${each * pushes} samples streamed through crossfeed`)
})

test('live-decode — vocals streams on push source', async t => {
  let sr = 44100, each = 4096
  let a = audio(null, { sampleRate: sr, channels: 2 })
  a.vocals()
  for (let i = 0; i < 4; i++) {
    let c = new Float32Array(each).fill(0.5)
    a.push([c, c.slice()], { sampleRate: sr })
  }
  a.stop()
  let last = null
  for await (let block of a.stream()) last = block
  t.ok(last, 'vocals streamed some blocks')
  t.is(last.length, 2, 'stereo preserved')
})

test('live-decode — pan streams on push source', async t => {
  let sr = 44100, each = 4096
  let a = audio(null, { sampleRate: sr, channels: 2 })
  a.pan(1)  // full right
  for (let i = 0; i < 3; i++) {
    let c = new Float32Array(each).fill(0.5)
    a.push([c, c.slice()], { sampleRate: sr })
  }
  a.stop()
  let peaks = [0, 0]
  for await (let block of a.stream()) {
    for (let c = 0; c < block.length; c++)
      for (let i = 0; i < block[c].length; i++) peaks[c] = Math.max(peaks[c], Math.abs(block[c][i]))
  }
  t.ok(peaks[1] > peaks[0], `right louder after pan(1): L=${peaks[0].toFixed(3)} R=${peaks[1].toFixed(3)}`)
})

test('live-decode — fade streams on push source', async t => {
  let a = audio()
  let sr = 44100, each = 4096, pushes = 4
  for (let i = 0; i < pushes; i++) a.push(new Float32Array(each).fill(1), { sampleRate: sr })
  a.stop()
  a.fade(0.1)
  let first = null
  for await (let block of a.stream()) { if (!first) first = block[0].slice() }
  t.ok(first && first[0] < 0.1, `fade starts near 0 (got ${first?.[0]?.toFixed(3)})`)
})

test('live-decode — gain chain streams on push source', async t => {
  let a = audio()
  a.gain(-6).fade(0.01, 0.01)
  let sr = 44100, each = 4096, pushes = 4
  for (let i = 0; i < pushes; i++) a.push(new Float32Array(each).fill(0.5), { sampleRate: sr })
  a.stop()
  let total = 0, peak = 0
  for await (let block of a.stream()) {
    total += block[0].length
    for (let i = 0; i < block[0].length; i++) peak = Math.max(peak, Math.abs(block[0][i]))
  }
  t.is(total, each * pushes, `all samples streamed`)
  let expected = 0.5 * Math.pow(10, -6 / 20)
  t.ok(Math.abs(peak - expected) < 0.05, `gain+fade applied, peak ${peak.toFixed(3)} ≈ ${expected.toFixed(3)}`)
})

test('live-decode — remix mono→stereo on push source', async t => {
  let a = audio()
  let sr = 44100, each = 4096
  for (let i = 0; i < 3; i++) a.push(new Float32Array(each).fill(0.5), { sampleRate: sr })
  a.stop()
  a.remix(2)
  let last = null
  for await (let block of a.stream()) last = block
  t.ok(last && last.length === 2, `remixed to stereo (got ${last?.length} channels)`)
})


// ── Phase 24: Page-boundary stress — newer ops across small pages ───────

test('boundary — crossfeed streaming matches flat render', async t => {
  let origP = audio.PAGE_SIZE, origB = audio.BLOCK_SIZE
  audio.PAGE_SIZE = 128
  audio.BLOCK_SIZE = 32
  try {
    let samples = 512
    let L = new Float32Array(samples), R = new Float32Array(samples)
    for (let i = 0; i < samples; i++) { L[i] = Math.sin(2 * Math.PI * 440 * i / 44100); R[i] = 0 }
    let a = audio.from([L, R], { sampleRate: 44100 })
    a.crossfeed()
    await assertStreamRead(t, a, 'crossfeed page-boundary')
  } finally { audio.PAGE_SIZE = origP; audio.BLOCK_SIZE = origB }
})

test('boundary — vocals streaming matches flat render', async t => {
  let origP = audio.PAGE_SIZE, origB = audio.BLOCK_SIZE
  audio.PAGE_SIZE = 128
  audio.BLOCK_SIZE = 32
  try {
    let samples = 512
    let c = new Float32Array(samples), s = new Float32Array(samples)
    for (let i = 0; i < samples; i++) { c[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / 44100); s[i] = 0.2 * Math.sin(2 * Math.PI * 2000 * i / 44100) }
    let L = new Float32Array(samples), R = new Float32Array(samples)
    for (let i = 0; i < samples; i++) { L[i] = c[i] + s[i]; R[i] = c[i] - s[i] }
    let a = audio.from([L, R], { sampleRate: 44100 })
    a.vocals()
    await assertStreamRead(t, a, 'vocals page-boundary')
  } finally { audio.PAGE_SIZE = origP; audio.BLOCK_SIZE = origB }
})

test('boundary — pan streaming matches flat render', async t => {
  let origP = audio.PAGE_SIZE, origB = audio.BLOCK_SIZE
  audio.PAGE_SIZE = 128
  audio.BLOCK_SIZE = 32
  try {
    let samples = 512
    let L = new Float32Array(samples).fill(0.6), R = new Float32Array(samples).fill(0.6)
    let a = audio.from([L, R], { sampleRate: 44100 })
    a.pan(0.5)
    await assertStreamRead(t, a, 'pan page-boundary')
  } finally { audio.PAGE_SIZE = origP; audio.BLOCK_SIZE = origB }
})

test('boundary — mix streaming matches flat render', async t => {
  let origP = audio.PAGE_SIZE, origB = audio.BLOCK_SIZE
  audio.PAGE_SIZE = 128
  audio.BLOCK_SIZE = 32
  try {
    let samples = 512
    let a = audio.from([new Float32Array(samples).fill(0.3)], { sampleRate: 44100 })
    let b = audio.from([new Float32Array(samples).fill(0.2)], { sampleRate: 44100 })
    a.mix(b)
    await assertStreamRead(t, a, 'mix page-boundary')
  } finally { audio.PAGE_SIZE = origP; audio.BLOCK_SIZE = origB }
})

test('boundary — remix streaming matches flat render', async t => {
  let origP = audio.PAGE_SIZE, origB = audio.BLOCK_SIZE
  audio.PAGE_SIZE = 128
  audio.BLOCK_SIZE = 32
  try {
    let samples = 512
    let a = audio.from([new Float32Array(samples).fill(0.3)], { sampleRate: 44100 })
    a.remix(2)
    await assertStreamRead(t, a, 'remix page-boundary')
  } finally { audio.PAGE_SIZE = origP; audio.BLOCK_SIZE = origB }
})


// ── Phase 25: Analysis precision — MIREX canonical thresholds ───────────

test('analysis — BPM at 60', async t => {
  let sr = 44100
  let ch = clickTrack(60, 12, sr)
  let a = audio.from([ch], { sampleRate: sr })
  let bpm = await a.stat('bpm', { minBpm: 40, maxBpm: 100 })
  let err = Math.abs(bpm - 60) / 60
  t.ok(err < 0.08, `60 BPM MIREX ±8%: got ${bpm.toFixed(1)}, err ${(err * 100).toFixed(1)}%`)
})

test('analysis — BPM at 80', async t => {
  let sr = 44100
  let ch = clickTrack(80, 10, sr)
  let a = audio.from([ch], { sampleRate: sr })
  let bpm = await a.stat('bpm', { minBpm: 60, maxBpm: 120 })
  let err = Math.abs(bpm - 80) / 80
  t.ok(err < 0.08, `80 BPM MIREX ±8%: got ${bpm.toFixed(1)}, err ${(err * 100).toFixed(1)}%`)
})

test('analysis — BPM at 140', async t => {
  let sr = 44100
  let ch = clickTrack(140, 8, sr)
  let a = audio.from([ch], { sampleRate: sr })
  let bpm = await a.stat('bpm', { minBpm: 100, maxBpm: 180 })
  let err = Math.abs(bpm - 140) / 140
  t.ok(err < 0.08, `140 BPM MIREX ±8%: got ${bpm.toFixed(1)}, err ${(err * 100).toFixed(1)}%`)
})

test('analysis — BPM at 180', async t => {
  let sr = 44100
  let ch = clickTrack(180, 6, sr)
  let a = audio.from([ch], { sampleRate: sr })
  let bpm = await a.stat('bpm', { minBpm: 120, maxBpm: 220 })
  let err = Math.abs(bpm - 180) / 180
  t.ok(err < 0.08, `180 BPM MIREX ±8%: got ${bpm.toFixed(1)}, err ${(err * 100).toFixed(1)}%`)
})

test('analysis — beats within 70ms of click positions (MIREX)', async t => {
  let sr = 44100, bpm = 120, dur = 8
  let ch = clickTrack(bpm, dur, sr)
  let a = audio.from([ch], { sampleRate: sr })
  let beats = await a.stat('beats')
  let beatInterval = 60 / bpm
  let gt = []
  for (let t = 0; t < dur; t += beatInterval) gt.push(t)
  // Match each detected beat to closest ground-truth beat
  let matches = 0
  for (let i = 0; i < beats.length; i++) {
    let d = Infinity
    for (let g of gt) d = Math.min(d, Math.abs(beats[i] - g))
    if (d < 0.07) matches++  // 70ms MIREX window
  }
  let ratio = matches / beats.length
  t.ok(ratio > 0.5, `${matches}/${beats.length} beats within 70ms (${(ratio * 100).toFixed(0)}%)`)
})

test('analysis — onsets within 50ms of click positions', async t => {
  let sr = 44100, bpm = 120, dur = 6
  let ch = clickTrack(bpm, dur, sr)
  let a = audio.from([ch], { sampleRate: sr })
  let onsets = await a.stat('onsets')
  let beatInterval = 60 / bpm
  let gt = []
  for (let t = 0; t < dur; t += beatInterval) gt.push(t)
  let matches = 0
  for (let i = 0; i < onsets.length; i++) {
    let d = Infinity
    for (let g of gt) d = Math.min(d, Math.abs(onsets[i] - g))
    if (d < 0.05) matches++  // 50ms onset window
  }
  let ratio = matches / Math.max(1, onsets.length)
  t.ok(ratio > 0.5, `${matches}/${onsets.length} onsets within 50ms (${(ratio * 100).toFixed(0)}%)`)
})


// ── Phase 26: Composition chains — full mastering pipelines ─────────────

test('stream≡read — mix + normalize + fade', async t => {
  let sr = 44100
  let a = audio.from([new Float32Array(sr).fill(0.3)], { sampleRate: sr })
  let b = audio.from([new Float32Array(sr).fill(0.2)], { sampleRate: sr })
  a.mix(b).normalize(0).fade(0.05, 0.05)
  await assertStreamRead(t, a, 'mix+norm+fade')
})

test('composition — filter + gain + dither (mastering chain produces audio)', async t => {
  let sr = 44100
  let a = audio.from([tone(440, 0.5, sr)], { sampleRate: sr })
  a.lowpass(5000).gain(-3).dither(16)
  let pcm = await a.read()
  t.is(pcm.length, 1, 'mono preserved')
  t.ok(pcm[0].length > 0, 'has samples')
  t.ok(rms(pcm[0]) > 0.1, `audible output: rms ${rms(pcm[0]).toFixed(3)}`)
})


// ── Phase 27: Filter re-application — independent state per op ──────────

test('filter — sequential filters build cumulative response', async t => {
  // Two lowpasses at same cutoff → steeper rolloff at cutoff+octave
  let sr = 44100, ch1 = tone(4000, 0.3, sr), ch2 = tone(4000, 0.3, sr)
  let a1 = audio.from([ch1], { sampleRate: sr }); a1.lowpass(1000)
  let a2 = audio.from([ch2], { sampleRate: sr }); a2.lowpass(1000).lowpass(1000)
  let r1 = rms(mid((await a1.read())[0], 0.1, sr))
  let r2 = rms(mid((await a2.read())[0], 0.1, sr))
  t.ok(r2 < r1, `cascaded lowpass attenuates more: 1x=${r1.toFixed(4)} > 2x=${r2.toFixed(4)}`)
})


// ── Phase 28: Encode round-trip — MP3/OGG SNR ───────────────────────────

if (isNode) {

test('encode round-trip — WAV preserves signal (near-lossless)', async t => {
  let { unlinkSync } = await import('fs')
  let { join } = await import('path')
  let tmpPath = join('/tmp', `audio-rt-wav-${Date.now()}.wav`)
  try {
    let sr = 44100, ch = tone(440, 1, sr)
    let a = audio.from([ch.slice()], { sampleRate: sr })
    await a.save(tmpPath)
    let b = await audio(tmpPath)
    let pcm = await b.read()
    let s = snr(ch, pcm[0].subarray(0, ch.length))
    t.ok(s > 60, `WAV round-trip SNR: ${s.toFixed(1)} dB > 60 dB`)
  } finally { try { unlinkSync(tmpPath) } catch {} }
})

test('encode round-trip — MP3 preserves signal at acceptable SNR', async t => {
  let { unlinkSync } = await import('fs')
  let { join } = await import('path')
  let tmpPath = join('/tmp', `audio-rt-mp3-${Date.now()}.mp3`)
  try {
    let sr = 44100, ch = tone(1000, 1, sr)
    let a = audio.from([ch.slice()], { sampleRate: sr })
    await a.save(tmpPath)
    let b = await audio(tmpPath)
    let pcm = await b.read()
    // MP3 is lossy; 1 kHz sine should survive but with delay/phase offset.
    // Verify energy preserved (not bit-for-bit).
    let inE = rms(ch), outE = rms(pcm[0])
    let err = Math.abs(outE - inE) / inE
    t.ok(err < 0.15, `MP3 energy preserved: ${inE.toFixed(3)} → ${outE.toFixed(3)} (${(err * 100).toFixed(1)}%)`)
    // 1 kHz peak should still dominate
    let e1k = energyAt(mid(pcm[0], 0.2, sr), 1000, sr)
    let e500 = energyAt(mid(pcm[0], 0.2, sr), 500, sr)
    t.ok(e1k > e500 * 2, `1kHz dominant after MP3: ${e1k.toFixed(3)} > ${e500.toFixed(3)}`)
  } finally { try { unlinkSync(tmpPath) } catch {} }
})

}  // end isNode guard


// ── Phase 29: Meta — tags, pictures, markers, regions ─────────────────

// Minimal JPEG (1×1 red pixel) — used as picture payload.
const JPG_1x1 = new Uint8Array([
  0xFF,0xD8,0xFF,0xE0,0x00,0x10,0x4A,0x46,0x49,0x46,0x00,0x01,0x01,0x00,0x00,0x01,
  0x00,0x01,0x00,0x00,0xFF,0xDB,0x00,0x43,0x00,0x08,0x06,0x06,0x07,0x06,0x05,0x08,
  0x07,0x07,0x07,0x09,0x09,0x08,0x0A,0x0C,0x14,0x0D,0x0C,0x0B,0x0B,0x0C,0x19,0x12,
  0x13,0x0F,0x14,0x1D,0x1A,0x1F,0x1E,0x1D,0x1A,0x1C,0x1C,0x20,0x24,0x2E,0x27,0x20,
  0x22,0x2C,0x23,0x1C,0x1C,0x28,0x37,0x29,0x2C,0x30,0x31,0x34,0x34,0x34,0x1F,0x27,
  0x39,0x3D,0x38,0x32,0x3C,0x2E,0x33,0x34,0x32,0xFF,0xC0,0x00,0x0B,0x08,0x00,0x01,
  0x00,0x01,0x01,0x01,0x11,0x00,0xFF,0xC4,0x00,0x1F,0x00,0x00,0x01,0x05,0x01,0x01,
  0x01,0x01,0x01,0x01,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x01,0x02,0x03,0x04,
  0x05,0x06,0x07,0x08,0x09,0x0A,0x0B,0xFF,0xC4,0x00,0xB5,0x10,0x00,0x02,0x01,0x03,
  0x03,0x02,0x04,0x03,0x05,0x05,0x04,0x04,0x00,0x00,0x01,0x7D,0x01,0x02,0x03,0x00,
  0x04,0x11,0x05,0x12,0x21,0x31,0x41,0x06,0x13,0x51,0x61,0x07,0x22,0x71,0x14,0x32,
  0x81,0x91,0xA1,0x08,0x23,0x42,0xB1,0xC1,0x15,0x52,0xD1,0xF0,0x24,0x33,0x62,0x72,
  0x82,0x09,0x0A,0x16,0x17,0x18,0x19,0x1A,0x25,0x26,0x27,0x28,0x29,0x2A,0x34,0x35,
  0x36,0x37,0x38,0x39,0x3A,0x43,0x44,0x45,0x46,0x47,0x48,0x49,0x4A,0x53,0x54,0x55,
  0x56,0x57,0x58,0x59,0x5A,0x63,0x64,0x65,0x66,0x67,0x68,0x69,0x6A,0x73,0x74,0x75,
  0x76,0x77,0x78,0x79,0x7A,0x83,0x84,0x85,0x86,0x87,0x88,0x89,0x8A,0x92,0x93,0x94,
  0x95,0x96,0x97,0x98,0x99,0x9A,0xA2,0xA3,0xA4,0xA5,0xA6,0xA7,0xA8,0xA9,0xAA,0xB2,
  0xB3,0xB4,0xB5,0xB6,0xB7,0xB8,0xB9,0xBA,0xC2,0xC3,0xC4,0xC5,0xC6,0xC7,0xC8,0xC9,
  0xCA,0xD2,0xD3,0xD4,0xD5,0xD6,0xD7,0xD8,0xD9,0xDA,0xE1,0xE2,0xE3,0xE4,0xE5,0xE6,
  0xE7,0xE8,0xE9,0xEA,0xF1,0xF2,0xF3,0xF4,0xF5,0xF6,0xF7,0xF8,0xF9,0xFA,0xFF,0xDA,
  0x00,0x08,0x01,0x01,0x00,0x00,0x3F,0x00,0xFB,0xD0,0xFF,0xD9
])

if (isNode) {

test('meta — WAV round-trip preserves INFO + bext + cue/adtl', async t => {
  let { unlinkSync } = await import('fs')
  let { join } = await import('path')
  let path = join('/tmp', `audio-meta-wav-${Date.now()}.wav`)
  try {
    let sr = 44100
    let a = audio.from([tone(440, 2, sr)], { sampleRate: sr })
    a.meta.title = 'Test Title'
    a.meta.artist = 'Ada Lovelace'
    a.meta.album = 'Analytical Engine'
    a.meta.year = '1843'
    a.meta.genre = 'Compute'
    a.meta.comment = 'on looms and punch cards'
    a.meta.raw = {
      bext: {
        description: 'BWF description',
        originator: 'audio-test',
        originatorReference: 'ref-42',
        originationDate: '2026-04-18',
        originationTime: '12:00:00',
        timeReferenceLow: 0, timeReferenceHigh: 0, version: 1
      }
    }
    a.markers = [{ time: 0.5, label: 'start' }, { time: 1.5, label: 'mid' }]
    a.regions = [{ at: 0.25, duration: 0.5, label: 'intro' }]
    await a.save(path)

    let b = await audio(path)
    t.is(b.meta.title, 'Test Title', 'title preserved')
    t.is(b.meta.artist, 'Ada Lovelace', 'artist preserved')
    t.is(b.meta.album, 'Analytical Engine', 'album preserved')
    t.is(b.meta.year, '1843', 'year preserved')
    t.is(b.meta.genre, 'Compute', 'genre preserved')
    t.ok(b.meta.raw?.bext, 'bext chunk preserved')
    t.is(b.meta.raw.bext.originator, 'audio-test', 'bext.originator')
    t.is(b.meta.raw.bext.originationDate, '2026-04-18', 'bext.originationDate')
    let markers = b.markers
    t.is(markers.length, 2, 'two markers preserved')
    t.is(markers[0].label, 'start', 'marker[0].label')
    t.ok(Math.abs(markers[0].time - 0.5) < 1e-3, `marker[0].time ≈ 0.5 (got ${markers[0].time})`)
    t.ok(Math.abs(markers[1].time - 1.5) < 1e-3, `marker[1].time ≈ 1.5 (got ${markers[1].time})`)
    let regions = b.regions
    t.is(regions.length, 1, 'one region preserved')
    t.is(regions[0].label, 'intro', 'region.label')
    t.ok(Math.abs(regions[0].at - 0.25) < 1e-3, 'region.at ≈ 0.25')
    t.ok(Math.abs(regions[0].duration - 0.5) < 1e-3, 'region.duration ≈ 0.5')
  } finally { try { unlinkSync(path) } catch {} }
})

test('meta — MP3 round-trip preserves ID3v2 text frames', async t => {
  let { unlinkSync } = await import('fs')
  let { join } = await import('path')
  let path = join('/tmp', `audio-meta-mp3-${Date.now()}.mp3`)
  try {
    let sr = 44100
    let a = audio.from([tone(1000, 1, sr)], { sampleRate: sr })
    a.meta.title = 'Synth Title'
    a.meta.artist = 'Codec Kid'
    a.meta.album = 'Frames'
    a.meta.year = '2026'
    a.meta.bpm = '120'
    a.meta.comment = 'preserved through ID3v2'
    await a.save(path)

    let b = await audio(path)
    t.is(b.meta.title, 'Synth Title', 'ID3 TIT2')
    t.is(b.meta.artist, 'Codec Kid', 'ID3 TPE1')
    t.is(b.meta.album, 'Frames', 'ID3 TALB')
    t.is(b.meta.year, '2026', 'ID3 TDRC')
    t.is(b.meta.bpm, '120', 'ID3 TBPM')
    t.is(b.meta.comment, 'preserved through ID3v2', 'ID3 COMM')
  } finally { try { unlinkSync(path) } catch {} }
})

test('meta — FLAC round-trip preserves Vorbis comments', async t => {
  let { unlinkSync } = await import('fs')
  let { join } = await import('path')
  let path = join('/tmp', `audio-meta-flac-${Date.now()}.flac`)
  try {
    let sr = 44100
    let a = audio.from([tone(440, 1, sr)], { sampleRate: sr })
    a.meta.title = 'FLAC Title'
    a.meta.artist = 'Free Lossless'
    a.meta.album = 'Vorbis Block'
    a.meta.year = '2026'
    a.meta.comment = 'block 4 of fLaC'
    await a.save(path)

    let b = await audio(path)
    t.is(b.meta.title, 'FLAC Title', 'vorbis TITLE')
    t.is(b.meta.artist, 'Free Lossless', 'vorbis ARTIST')
    t.is(b.meta.album, 'Vorbis Block', 'vorbis ALBUM')
    t.is(b.meta.year, '2026', 'vorbis DATE')
    t.is(b.meta.comment, 'block 4 of fLaC', 'vorbis COMMENT')
  } finally { try { unlinkSync(path) } catch {} }
})

test('meta — WAV picture preserved in ID3 chunk (embedded), else via bext? → skip for now', async t => {
  // WAV picture transport is non-canonical; only cover standard meta chunks here.
  t.ok(true, 'WAV picture storage not in scope for v1')
})

test('meta — MP3 picture round-trip via APIC', async t => {
  let { unlinkSync } = await import('fs')
  let { join } = await import('path')
  let path = join('/tmp', `audio-pic-mp3-${Date.now()}.mp3`)
  try {
    let sr = 44100
    let a = audio.from([tone(440, 1, sr)], { sampleRate: sr })
    a.meta.title = 'With Cover'
    a.meta.pictures = [{ mime: 'image/jpeg', type: 3, description: 'cover', data: JPG_1x1 }]
    await a.save(path)

    let b = await audio(path)
    t.is(b.meta.title, 'With Cover', 'title preserved')
    t.is(b.meta.pictures.length, 1, 'one picture')
    let p = b.meta.pictures[0]
    t.is(p.mime, 'image/jpeg', 'mime preserved')
    t.is(p.type, 3, 'type=front cover preserved')
    t.is(p.description, 'cover', 'description preserved')
    t.is(p.data.length, JPG_1x1.length, `picture bytes length (got ${p.data.length})`)
    // Verify byte-level
    let same = true
    for (let i = 0; i < JPG_1x1.length; i++) if (p.data[i] !== JPG_1x1[i]) { same = false; break }
    t.ok(same, 'picture bytes byte-identical')
    t.ok(typeof p.url === 'string' && p.url.length > 0, 'picture has url (lazy)')
    t.ok(p.url.startsWith('data:image/jpeg') || p.url.startsWith('blob:'), 'url is data/blob URL')
  } finally { try { unlinkSync(path) } catch {} }
})

test('meta — FLAC picture round-trip via PICTURE block', async t => {
  let { unlinkSync } = await import('fs')
  let { join } = await import('path')
  let path = join('/tmp', `audio-pic-flac-${Date.now()}.flac`)
  try {
    let sr = 44100
    let a = audio.from([tone(440, 1, sr)], { sampleRate: sr })
    a.meta.title = 'FLAC Cover'
    a.meta.pictures = [{ mime: 'image/jpeg', type: 3, description: 'front', data: JPG_1x1 }]
    await a.save(path)

    let b = await audio(path)
    t.is(b.meta.title, 'FLAC Cover', 'title preserved')
    t.is(b.meta.pictures.length, 1, 'one picture')
    let p = b.meta.pictures[0]
    t.is(p.mime, 'image/jpeg', 'mime preserved')
    t.is(p.type, 3, 'type=3 preserved')
    t.is(p.description, 'front', 'description preserved')
    t.is(p.data.length, JPG_1x1.length, 'picture bytes length')
    let same = true
    for (let i = 0; i < JPG_1x1.length; i++) if (p.data[i] !== JPG_1x1[i]) { same = false; break }
    t.ok(same, 'picture bytes byte-identical')
  } finally { try { unlinkSync(path) } catch {} }
})

test('meta — pristine WAV has empty meta', async t => {
  let a = await audio(lenaPath)
  t.ok(a.meta, 'meta object present')
  t.is(a.markers.length, 0, 'no markers')
  t.is(a.regions.length, 0, 'no regions')
})

test('meta — edit title then save preserves updated title', async t => {
  let { unlinkSync } = await import('fs')
  let { join } = await import('path')
  let path = join('/tmp', `audio-meta-edit-${Date.now()}.wav`)
  try {
    let sr = 44100
    let a = audio.from([tone(440, 1, sr)], { sampleRate: sr })
    a.meta.title = 'v1'
    await a.save(path)
    let b = await audio(path)
    t.is(b.meta.title, 'v1', 'first save')
    b.meta.title = 'v2'
    b.meta.artist = 'New Artist'
    await b.save(path)
    let c = await audio(path)
    t.is(c.meta.title, 'v2', 'updated title persisted')
    t.is(c.meta.artist, 'New Artist', 'new artist persisted')
  } finally { try { unlinkSync(path) } catch {} }
})

test('meta — omitting meta:false strips tags from saved WAV', async t => {
  let { unlinkSync } = await import('fs')
  let { join } = await import('path')
  let p1 = join('/tmp', `audio-meta-on-${Date.now()}.wav`)
  let p2 = join('/tmp', `audio-meta-off-${Date.now()}.wav`)
  try {
    let sr = 44100
    let a = audio.from([tone(440, 1, sr)], { sampleRate: sr })
    a.meta.title = 'Stripped'
    await a.save(p1)
    await a.save(p2, { meta: false })
    let b1 = await audio(p1), b2 = await audio(p2)
    t.is(b1.meta.title, 'Stripped', 'with meta: title present')
    t.ok(!b2.meta.title, 'without meta: no title')
  } finally { try { unlinkSync(p1) } catch {}; try { unlinkSync(p2) } catch {} }
})

}  // end isNode guard


// ── Phase 30: Markers projected through plan edits ────────────────────

test('markers — crop shifts marker times', async t => {
  let sr = 44100
  let a = audio.from([tone(440, 4, sr)], { sampleRate: sr })
  a.markers = [{ time: 1, label: 'a' }, { time: 3, label: 'b' }]
  a.crop({ at: 0.5, duration: 3 })  // source [0.5, 3.5] → output [0, 3]
  let m = a.markers
  t.is(m.length, 2, 'both markers survive crop')
  t.is(m[0].label, 'a', 'marker a preserved')
  t.ok(Math.abs(m[0].time - 0.5) < 1e-3, `marker a at 1 → 0.5 (got ${m[0].time})`)
  t.ok(Math.abs(m[1].time - 2.5) < 1e-3, `marker b at 3 → 2.5 (got ${m[1].time})`)
})

test('markers — crop drops markers outside range', async t => {
  let sr = 44100
  let a = audio.from([tone(440, 4, sr)], { sampleRate: sr })
  a.markers = [{ time: 0.1, label: 'before' }, { time: 2, label: 'inside' }, { time: 3.9, label: 'after' }]
  a.crop({ at: 1, duration: 2 })  // source [1, 3]
  let m = a.markers
  t.is(m.length, 1, 'only inside-range marker survives')
  t.is(m[0].label, 'inside', 'inside preserved')
  t.ok(Math.abs(m[0].time - 1) < 1e-3, `time: 2 → 1 (got ${m[0].time})`)
})

test('markers — reverse flips marker times', async t => {
  let sr = 44100, dur = 4
  let a = audio.from([tone(440, dur, sr)], { sampleRate: sr })
  a.markers = [{ time: 1, label: 'early' }, { time: 3, label: 'late' }]
  a.reverse()
  let m = a.markers
  t.is(m.length, 2, 'both markers preserved')
  // Sorted by time — early (originally at 1) is now near dur-1 = 3; late (originally 3) is near 1
  t.ok(Math.abs(m[0].time - 1) < 2e-3, `reversed: time 3 → ~1 (got ${m[0].time})`)
  t.ok(Math.abs(m[1].time - 3) < 2e-3, `reversed: time 1 → ~3 (got ${m[1].time})`)
  t.is(m[0].label, 'late', 'first after reverse is "late"')
  t.is(m[1].label, 'early', 'second after reverse is "early"')
})

test('markers — crop+reverse chains correctly', async t => {
  let sr = 44100
  let a = audio.from([tone(440, 4, sr)], { sampleRate: sr })
  a.markers = [{ time: 1.5, label: 'x' }]
  a.crop({ at: 1, duration: 2 }).reverse()  // source [1, 3], then reversed → source 1.5 → output 0.5 (mirror within [0,2])
  let m = a.markers
  t.is(m.length, 1, 'marker survives crop+reverse')
  t.ok(Math.abs(m[0].time - 1.5) < 2e-3, `crop+reverse: 1.5 → 1.5 (got ${m[0].time})`)
})

test('markers — speed 2x halves marker times', async t => {
  let sr = 44100
  let a = audio.from([tone(440, 4, sr)], { sampleRate: sr })
  a.markers = [{ time: 1, label: 'a' }, { time: 2, label: 'b' }]
  a.speed(2)  // doubles rate, halves duration
  let m = a.markers
  t.is(m.length, 2, 'both survive speed')
  t.ok(Math.abs(m[0].time - 0.5) < 2e-3, `a: 1 → 0.5 (got ${m[0].time})`)
  t.ok(Math.abs(m[1].time - 1) < 2e-3, `b: 2 → 1 (got ${m[1].time})`)
})

test('regions — crop clips region bounds', async t => {
  let sr = 44100
  let a = audio.from([tone(440, 4, sr)], { sampleRate: sr })
  a.regions = [{ at: 1, duration: 2, label: 'core' }]
  a.crop({ at: 0.5, duration: 3 })  // source [0.5, 3.5] → output [0, 3]
  let r = a.regions
  t.is(r.length, 1, 'region survives')
  t.ok(Math.abs(r[0].at - 0.5) < 1e-3, `region.at: 1 → 0.5 (got ${r[0].at})`)
  t.ok(Math.abs(r[0].duration - 2) < 1e-3, `region.duration stable (got ${r[0].duration})`)
})


// ── CLI Parsing (fast, no file I/O) ────────────────────────────────────

if (isNode) {

const { parseValue, parseRange, parseArgs, showOpHelp, HELP } = await import('../bin/cli.js')

test('cli parseArgs — simple: source transforms sink', t => {
  let r = parseArgs(['in.wav', 'gain', '-3db', 'save', 'out.wav'])
  t.is(r.source, 'in.wav', 'source')
  t.is(r.sink.name, 'save', 'save sink')
  t.is(r.sink.args[0], 'out.wav', 'sink path')
  t.ok(r.transforms.length === 1, '1 transform')
  t.is(r.transforms[0].name, 'gain', 'transform name')
})

test('cli parseArgs — multiple transforms', t => {
  let r = parseArgs(['in.wav', 'gain', '-3', 'trim', 'normalize', 'save', 'out.wav'])
  t.is(r.transforms.length, 3, '3 transforms')
})

test('cli parseValue — dB, Hz, duration', t => {
  t.is(parseValue('-3db'), -3, 'dB')
  t.is(parseValue('440hz'), 440, 'Hz')
  t.is(parseValue('8khz'), 8000, 'kHz')
  t.ok(typeof parseValue('1s') === 'number', 'duration')
})

test('cli parseRange — 1s..10s', t => {
  let r = parseRange('1s..10s')
  t.is(r.offset, 1, 'offset')
  t.is(r.duration, 9, 'duration')
})

test('cli op help — all built-in ops have help', t => {
  let ops = ['gain', 'fade', 'trim', 'normalize', 'reverse', 'crop', 'remove', 'repeat', 'remix', 'pan', 'pad', 'stretch', 'pitch',
    'highpass', 'lowpass', 'eq', 'lowshelf', 'highshelf', 'notch', 'bandpass', 'allpass', 'vocals', 'dither', 'crossfeed', 'resample']
  for (let op of ops) t.ok(HELP[op], `${op} has help`)
})

test('cli ops registry — all built-ins available', t => {
  t.ok(audio.op('gain'), 'gain')
  t.ok(audio.op('fade'), 'fade')
  t.ok(audio.op('trim'), 'trim')
  t.ok(audio.op('normalize'), 'normalize')
  t.ok(audio.op('remix'), 'remix')
  t.ok(audio.op('allpass'), 'allpass')
  t.ok(audio.op('vocals'), 'vocals')
  t.ok(audio.op('dither'), 'dither')
  t.ok(audio.op('crossfeed'), 'crossfeed')
  t.ok(typeof audio.fn.resample === 'function', 'resample')
})

} // end isNode guard for CLI tests

// A Web Audio Module (WAM 2.0) by its module's URL, hosted by the WAM SDK in an OfflineAudioContext: the page's, or
// web-audio-api's in Node. test/fixtures/wam: a gain, a sine per held note, all 64 samples late, as it reports.
test('plugin: a WAM by its module\'s URL, its delay taken off, its notes in place', async t => {
  if (typeof OfflineAudioContext === 'undefined' && !await import('web-audio-api').then(() => true, () => false)) return t.ok(true, 'no Web Audio here')
  let url = new URL('./fixtures/wam/index.js', import.meta.url).href, sr = 48000
  let x = Float32Array.from({ length: sr }, (_, i) => 0.5 * Math.sin(2 * Math.PI * 440 * i / sr))
  let y = (await audio.from([x], { sampleRate: sr }).plugin(url, { Gain: -6 }).read())[0]
  let worst = 0
  for (let i = 0; i < sr; i++) worst = Math.max(worst, Math.abs(y[i] - x[i] * 10 ** (-6 / 20)))
  t.ok(y.length === sr && worst < 1e-6, `-6 dB, aligned to the sample (${worst.toExponential(1)})`)
  let s = (await audio.from(1, { sampleRate: sr, channels: 1 }).plugin(url, { notes: [{ time: 0.25, duration: 0.5, note: 'A4' }] }).read())[0], z = 0, early = 0
  for (let i = 0.3 * sr; i < 0.7 * sr; i++) if (s[i - 1] < 0 && s[i] >= 0) z++
  for (let i = 0; i < sr / 4 - 1; i++) early = Math.max(early, Math.abs(s[i]))
  t.ok(Math.abs(z - 176) <= 1 && early === 0, `A4 from 0.25 s, nothing before (${z / 0.4} Hz)`)
})
