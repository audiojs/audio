/**
 * audio core — paged audio container with plugin architecture.
 *
 * audio.fn       — instance prototype (like $.fn)
 * audio.stat     — stat descriptor registration/query (block, reduce, query)
 * audio.use      — plugin registration
 */

import decode from '@audio/decode'
import getType from 'audio-type'
import encode from '@audio/encode'
import convert, { parse as parseFmt } from 'pcm-convert'
import parseDuration from 'parse-duration'
import { resolveBuses, snap, hostCtx, fixed, idOf, paramState, setParam, valueAt, valuesAt, sourceAt, eachCall, noteEvents, notesIn, moveTransport, settingAt, buffersOf, channelsOf, widest, sideBuses, busIn, layoutChannels, what, accept } from './batch.js'

audio.version = '2.20.0'

/** Options as written short or long, the long kept: FFmpeg's `d` for duration (afade, acrossfade, atrim), and its
 *  crossfade filter's name, `xfade`, for crossfade. */
export function named(o) {
  if (o == null || typeof o !== 'object' || (o.d === undefined && o.xfade === undefined)) return o
  let { d, xfade, ...rest } = o
  if (d !== undefined) rest.duration ??= d
  if (xfade !== undefined) rest.crossfade ??= xfade
  return rest
}

/** A timecode: HH:MM:SS.mmm, MM:SS.mmm or MM:SS */
export const TIMECODE = /^(\d+):(\d{1,2})(?::(\d{1,2}))?(?:\.(\d+))?$/

/** Parse time value: number passthrough, string via parse-duration or timecode. */
export function parseTime(v) {
  if (v == null) return v
  if (typeof v === 'number') { if (!Number.isFinite(v)) throw new Error(`Invalid time: ${v}`); return v }
  let tc = v.match(TIMECODE)
  if (tc) {
    let [, a, b, c, frac] = tc
    let s = c != null ? +a * 3600 + +b * 60 + +c : +a * 60 + +b
    if (frac) s += +('0.' + frac)
    return s
  }
  let s = parseDuration(v, 's')
  if (s != null && isFinite(s)) return s
  throw new Error(`Invalid time: ${v}`)
}


// ── Entry Points ─────────────────────────────────────────────────────────

/** Create audio from any source. Sync — returns instance immediately.
 *  Thenable: `await audio('file.mp3')` waits for full decode.
 *  Edits can be chained before decode completes. */
export default function audio(source, opts = {}) {
  // Worker-hosted engine — same call shape, runs in a Worker (import 'audio/worker' enables it)
  if (opts.worker) {
    let aw = globalThis[Symbol.for('audio.worker')]
    if (!aw) throw new Error('audio: { worker } requires `import "audio/worker"` first — the worker facade stays out of the main bundle')
    return aw(source, opts)
  }
  // No source → pushable instance (tape recorder — push, record, stop)
  if (source == null) {
    let sr = opts.sampleRate || 44100, ch = opts.channels || 1
    let waiters = []
    let notify = () => { for (let w of waiters.splice(0)) w(); scheduleEvict(a) }
    let a = create([], sr, ch, 0, opts, null)
    a.decoded = false
    a.recording = false
    a._.push = true  // marks this instance as pushable — only these finalize on stop()
    a._.acc = pageAccumulator({ pages: a.pages, notify, ondata: (...args) => emit(a, 'data', ...args) })
    a._.waiters = waiters
    stored(a, opts)
    return a
  }
  // Restore from serialized document
  if (source && typeof source === 'object' && !Array.isArray(source) && source.edits) {
    if (!source.source) throw new TypeError('audio: cannot restore document without source reference')
    let edits = docEdits(source), a = audio(source.source, opts)
    if (a.run) for (let e of edits) a.run(e)
    return a
  }
  // Concat from array of sources
  if (Array.isArray(source) && source.length && !(source[0] instanceof Float32Array)) {
    let instances = source.map(s => s?.pages ? s : audio(s, opts))
    let first = instances[0].clip ? instances[0].clip() : audio.from(instances[0])
    if (!first.insert) throw new Error('audio([...]): concat requires insert plugin — import "audio" instead of "audio/core.js"')
    let xf = opts?.crossfade
    for (let i = 1; i < instances.length; i++) {
      let d = Array.isArray(xf) ? xf[i - 1] : xf
      if (d && first.crossfade) first.crossfade(instances[i], d, opts?.curve)
      else first.insert(instances[i])
    }
    let loading = instances.filter(s => !s.decoded)
    if (loading.length) {
      first.ready = Promise.all(loading.map(s => s.ready)).then(() => { unthen(first); return true })
      first.ready.catch(e => emit(first, 'error', e))
      makeThenable(first)
    }
    return first
  }
  // From AudioBuffer
  if (source?.getChannelData && source?.numberOfChannels) return audio.from(source, opts)
  // From PCM arrays or silence duration
  if (Array.isArray(source) && source[0] instanceof Float32Array || typeof source === 'number') {
    let a = audio.from(source, opts)
    // awaited, its pages are within the budget
    if (a._.storing) {
      a.ready = a._.storing.then(() => { unthen(a); return true })
      a.ready.catch(() => {})
      makeThenable(a)
    }
    return a
  }
  // From encoded source (file, URL, buffer)
  let ref = typeof source === 'string' ? source : source instanceof URL ? source.href : null
  let pages = [], waiters = []
  let notify = () => { for (let w of waiters.splice(0)) w(); scheduleEvict(a) }
  // 'data' must not be observable before 'metadata' — queue until metadata fires, then flush in order.
  let dataQueue = [], metaEmitted = false
  let emitData = (...args) => metaEmitted ? emit(a, 'data', ...args) : dataQueue.push(args)
  let a = create(pages, 0, 0, 0, { ...opts, source: ref }, null)
  a._.waiters = waiters
  a.decoded = false
  const abort = a._.abort = new AbortController()

  let readyResolve, readyReject
  a._.ready = new Promise((r, j) => { readyResolve = r; readyReject = j })
  a._.readyResolve = readyResolve
  a._.ready.catch(() => {})  // suppress unhandled rejection

  a.ready = (async () => {
    try {
      // persistent waits for its store, failing without one; auto decodes at once, its pages going to disk once it has one
      let store = storeOf(a, opts)
      if (store && opts.storage === 'persistent') { await store; if (a._.disposed) return true }
      else store?.then(() => scheduleEvict(a), () => {})
      let result = await decodeSource(source, { pages, notify, ondata: emitData, disposed: () => a._.disposed, signal: abort.signal, format: opts?.format })
      if (a._.disposed) return true
      a.sampleRate = result.sampleRate
      a._.ch = result.channels
      a._.fmtV = -1  // invalidate cached format
      if (result.acc) a._.acc = result.acc
      if (result.estDuration) a._.estDur = result.estDuration
      if (result.header) { a._.header = result.header; a._.format = result.format; a._.bits = headerBits(result.format, result.header) }
      emit(a, 'metadata', { sampleRate: result.sampleRate, channels: result.channels, estDuration: result.estDuration })
      metaEmitted = true
      for (let args of dataQueue.splice(0)) emit(a, 'data', ...args)
      readyResolve()
      a._.readyResolve = null

      let final = await result.decoding
      if (a._.disposed) return true
      a._.len = final.length
      a._.lenV = -1
      a.stats = final.stats
      if (final.header) { a._.header = final.header; a._.metaDone = false }
      a.decoded = true
      notify()
      audio.evict?.(a).catch(() => {})
      unthen(a)  // clear thenable before resolve to prevent unwrap loop
      return true
    } catch (e) {
      if (a._.disposed) return true
      // the source's own failure, no edit's, though an edit's preparation meets it (blame)
      a._.failed = e
      readyReject(e)
      a._.readyResolve = null
      emit(a, 'error', e)
      throw e
    } finally {
      if (a._.abort === abort) a._.abort = null
    }
  })()
  a.ready.catch(() => {})  // suppress unhandled rejection; errors surface through LOAD or await
  makeThenable(a)

  return a
}

/** Make instance thenable — await resolves after full decode. Self-removing to prevent infinite unwrap. */
function makeThenable(a) {
  a.then = function(resolve, reject) {
    return a.ready.then(() => { unthen(a); return a }).then(resolve, reject)
  }
  a.catch = function(reject) { return a.then(null, reject) }
}
/** An instance no longer thenable once what it was awaited for is done, unless a recipe of its edits still waits to land
 *  (plan.js: awaiting it lands it, and that `then` removes itself) */
function unthen(a) { if (!a.then?.lands) { delete a.then; delete a.catch } }

/** A copy `b` of a source `a` still arriving (a file decoding, a pushed stream) follows it (audio.from): it reads the
 *  pages as they land and has what `a` has, its length, stats, header and end, its rate and channels unless the copy
 *  asked for its own (`keep`), so it streams and edits live as `a` does. It shares `a`'s pages: disposing `b` drops
 *  its reference only; disposing `a` ends `b` too, as it ends `a`'s own streams. */
function follow(b, a, keep) {
  b.pages = a.pages
  let own = false
  for (let k of ['len', 'acc', 'waiters', 'ready', 'estDur', 'header', 'format', 'bits', ...(keep.sr ? ['sr'] : []), ...(keep.ch ? ['ch'] : [])])
    Object.defineProperty(b._, k, { get: () => a._[k], set() {}, enumerable: true, configurable: true })
  Object.defineProperty(b._, 'disposed', { get: () => own || a._.disposed, set(v) { own = v }, enumerable: true, configurable: true })
  Object.defineProperty(b, 'decoded', { get: () => a.decoded, set() {}, enumerable: true, configurable: true })
  // the pages' store is `a`'s, set up after the copy may be made (storeOf): a page `a` lets go of comes back from it
  Object.defineProperty(b, 'cache', { get: () => a.cache, set() {}, enumerable: true, configurable: true })
  // its samples' stats, not what `a`'s edits make of them
  Object.defineProperty(b, 'stats', { get: () => a.srcStats, set() {}, enumerable: true, configurable: true })
  // the rate and channels arrive with the header: what was worked out from none is worked out again
  if (!a._.sr) { let meta = () => { a.off('metadata', meta); b._.fmtV = b._.lenV = -1 }; a.on('metadata', meta) }
  b.ready = a.ready.then(() => true)
  b.ready.catch(() => {})
  makeThenable(b)
}

/** Sync creation from PCM data, AudioBuffer, audio instance, function, or seconds of silence. */
audio.from = function(source, opts = {}) {
  if (Array.isArray(source) && source[0] instanceof Float32Array) return fromChannels(source, opts)
  if (typeof source === 'number') return fromSilence(source, opts)
  if (typeof source === 'function') return fromFunction(source, opts)
  // a page store ({ read(i), has(i), write(i, page) }, as cache.js's: pages kept on disk, a file's): its shape given,
  // { length, channels, sampleRate, stats }, no page in memory till it is read, at most `budget` bytes of them after
  if (typeof source?.read === 'function' && typeof source.has === 'function' && !source.pages) {
    let { length = 0, channels = 1, sampleRate = 44100, stats = null } = opts
    return create(Array(Math.ceil(length / audio.PAGE_SIZE)).fill(null), sampleRate, channels, length, { ...opts, cache: source }, stats)
  }
  if (source?.pages) {
    // the copy holds the source's pages, not what its edits make of them: their stats, else one measured through its
    // edits would be taken for its samples'
    let b = create([...source.pages], opts.sampleRate ?? source._.sr,
      opts.channels ?? source._.ch, source._.len,
      { source: source.source, storage: source.storage, cache: source.cache, budget: opts.budget ?? source.budget, bitDepth: opts.bitDepth ?? source._.bits }, source.srcStats)
    // the sound whose samples it plays, at their rate and channels (checkpoint.js names a sound by it)
    if (b._.sr === source._.sr && b._.ch === source._.ch) b._.root = source._.root ?? source
    // a source still arriving: the copy follows it as it lands; a rate or channel count asked for stays the copy's
    if (source._.waiters && !source.decoded) follow(b, source, { sr: !opts.sampleRate || opts.sampleRate === source._.sr, ch: !opts.channels || opts.channels === source._.ch })
    // one arrived: its header, so the copy reads the file's own tags and markers as the source does
    else Object.assign(b._, { header: source._.header, format: source._.format })
    return b
  }
  if (source?.getChannelData) {
    let chs = Array.from({ length: source.numberOfChannels }, (_, i) => new Float32Array(source.getChannelData(i)))
    return fromChannels(chs, { sampleRate: source.sampleRate, ...opts })
  }
  // Typed array with format conversion
  if (ArrayBuffer.isView(source) && opts.format) {
    let fmt = parseFmt(opts.format)
    let ch = fmt.channels || opts.channels || 1
    let sr = fmt.sampleRate || opts.sampleRate || 44100
    let src = { ...fmt, channels: ch }
    if (ch > 1 && src.interleaved == null) src.interleaved = true
    let pcm = convert(source, src, { dtype: 'float32', interleaved: false, channels: ch })
    let perCh = pcm.length / ch
    let chs = Array.from({ length: ch }, (_, c) => pcm.subarray(c * perCh, (c + 1) * perCh))
    return fromChannels(chs, { sampleRate: sr })
  }
  throw new TypeError('audio.from: expected Float32Array[], AudioBuffer, audio instance, function, or number')
}



/** Stored sample depth of encoded audio bytes (their header): what `a.bitDepth` reports for a
 *  file source; for hosts that decode elsewhere (e.g. decodeAudioData) and build with audio.from. */
export const bitDepth = bytes => { let h = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes); return headerBits(detectType(h), h) }

/** Stored sample depth from a PCM container header: WAV `fmt ` bitsPerSample, AIFF `COMM`
 *  sampleSize (AIFC fl32/fl64 → 32/64), FLAC STREAMINFO bits-per-sample. Null otherwise. */
function headerBits(format, h) {
  if (!h?.length) return null
  let dv = new DataView(h.buffer, h.byteOffset, h.byteLength), id = o => String.fromCharCode(h[o], h[o + 1], h[o + 2], h[o + 3])
  try {
    if (format === 'flac') return id(0) === 'fLaC' ? ((h[20] & 1) << 4 | h[21] >> 4) + 1 : null
    let le = format === 'wav', want = le ? 'fmt ' : format === 'aiff' ? 'COMM' : null
    if (!want) return null
    for (let o = 12; o + 8 <= h.length;) {
      let size = dv.getUint32(o + 4, le)
      if (id(o) === want) {
        if (le) return dv.getUint16(o + 22, true)
        let fl = size >= 22 ? id(o + 26).toLowerCase() : ''
        return fl === 'fl32' ? 32 : fl === 'fl64' ? 64 : dv.getUint16(o + 14)
      }
      o += 8 + size + (size & 1)
    }
  } catch {}
  return null
}


// ── Plugin Architecture ─────────────────────────────────────────────────

const fn = {}

audio.fn = fn                    // instance prototype (like $.fn)

audio.BLOCK_SIZE = 1024
audio.PAGE_SIZE = 1024 * audio.BLOCK_SIZE
/** Seconds of an endless decay a render takes. A ring with no last sample (a reverb held open, a ladder at full
 *  resonance, an integrator: a processor's `tail` of Infinity) cannot be rendered whole; a `pad` before the edit gives
 *  another length */
audio.TAIL = 10

/** The block of `bs` samples a time is in, `round` the way (floor: where a range starts; ceil: past where it ends), by its
 *  nearest sample: a time the library gave (a pause's end, k·bs/sr) lands on its block's edge, not a float's hair past
 *  it, which ceil reads as one more block. */
export const blockAt = (t, sr, bs, round = Math.floor) => round(Math.round(t * sr) / bs)

/** Full scale as PCM decodes (v/2^(bits-1)): 16-bit +32767 reads 32767/32768, so a sample this loud counts as clipped. */
export const FULL = 32767 / 32768

// ── Documents ───────────────────────────────────────────────────────────

/** The form of a document (toJSON), its `schemaVersion`. JSON holds no ±Infinity or NaN: JSON.stringify writes null, read
 *  back as no value (a saved gain(-Infinity), silence, would come back at unity gain). Form 2 writes such a number
 *  { $number: 'Infinity' | '-Infinity' | 'NaN' }, as store.js writes a typed array { $bytes }; a document with no
 *  schemaVersion is the form audio 2.16 and earlier wrote, null in their place. Form 3's deepfilter and rnnoise take a
 *  limit of 0 as nothing taken and Infinity as none, where an earlier form's 0 was none (unlimited). A reader refuses a
 *  later form than its own: what it holds may mean what this reader cannot say. */
export const FORM = 3

const plain = v => v !== null && typeof v === 'object' && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null)
const TAGS = ['Infinity', '-Infinity', 'NaN']

/** A number as a document writes it, and back (a JSON replacer's step and a reviver's, store.js): ±Infinity and NaN
 *  tagged, anything else as it is */
export const toNumber = v => typeof v === 'number' && !Number.isFinite(v) ? { $number: String(v) } : v
export const fromNumber = v => plain(v) && TAGS.includes(v.$number) && Object.keys(v).length === 1 ? Number(v.$number) : v

/** `v` with `f` applied to each value in its arrays and plain objects, `f` first (a sound, samples, a function are
 *  values, not walked): `v` itself where nothing changes, so nothing is made for an edit without such a value; a copy
 *  only along what does */
function remap(v, f) {
  let x = f(v)
  if (x !== v || v === null || typeof v !== 'object') return x
  let w = null
  // a finite number is as it is, in either direction: an array of them (a write's samples) is read, not called on
  if (Array.isArray(v)) for (let i = 0; i < v.length; i++) {
    let a = v[i], y = typeof a === 'number' && a - a === 0 ? a : remap(a, f)
    if (!w && y !== a && !Object.is(y, a)) w = v.slice()
    if (w) w[i] = y
  }
  else if (plain(v)) for (let k in v) {
    let a = v[k], y = typeof a === 'number' && a - a === 0 ? a : remap(a, f)
    if (!w && y !== a && !Object.is(y, a)) w = { ...v }
    if (w) w[k] = y
  }
  return w ?? v
}

/** Edits as a document holds them: ±Infinity and NaN tagged (toJSON) */
export const jsonable = edits => remap(edits, toNumber)

/** What a document's edits run as (audio(doc), the CLI's --macro): its numbers read back (form 2: an earlier form wrote
 *  none, so an object so shaped there is the edit's own), a sound it holds (a mix's source, written as a document of
 *  its own, its sampleRate with it) a sound again, an earlier form's limit of none as form 3 says it (unlimited). A
 *  later form than FORM is refused, naming both. */
export function docEdits(doc) {
  let n = doc.schemaVersion
  if (n != null && !(Number.isInteger(n) && n >= 1 && n <= FORM)) throw new TypeError(`audio: the document is schemaVersion ${JSON.stringify(n)}; audio ${audio.version} reads schemaVersion ${FORM} and earlier`)
  if (!Array.isArray(doc.edits)) return doc.edits
  let number = n >= 2 ? fromNumber : v => v
  return doc.edits.map(e => {
    let name = Array.isArray(e) ? e[0] : e?.type ?? e?.name ?? e?.op
    e = remap(e, v => {
      if (!plain(v) || !Array.isArray(v.edits) || !('source' in v) || typeof v.sampleRate !== 'number') return number(v)
      if (!v.source) throw new TypeError(`audio: ${name}: a sound made from samples, with no source to restore it from, is not in its document (a document holds a sound by its file)`)
      return audio(v)
    })
    return n == null || n < 3 ? unlimited(e) : e
  })
}

/** A limit an earlier form than 3 holds that meant none, as @audio/neural-denoise before 0.8 read it: deepfilter's 0,
 *  and rnnoise's 0 or under (its host clamped one under 0 to 0), by the number or as text in dB */
const NONE = {
  deepfilter: v => v === 0,
  rnnoise: v => { let d = typeof v === 'string' && v.trim() !== '' ? Number(v.replace(/\s*db$/i, '')) : v; return typeof d === 'number' && d <= 0 }
}
/** The edit `e` of an earlier form, its limit of none Infinity, which says none in form 3 (a value by place too, as an
 *  edit of an op not yet loaded holds it: { args }); an edit as [name, options] or, as the CLI's --macro reads one too,
 *  { type | name | op, ...options } */
function unlimited(e) {
  let pair = Array.isArray(e), o = pair ? e[1] : e, name = pair ? e[0] : plain(e) ? e.type ?? e.name ?? e.op : null
  let none = typeof name === 'string' && Object.hasOwn(NONE, name) && NONE[name], as = v => pair ? [e[0], v] : v
  if (!none || !plain(o)) return e
  if (o.limit !== undefined) return none(o.limit) ? as({ ...o, limit: Infinity }) : e
  return Array.isArray(o.args) && none(o.args[0]) ? as({ ...o, args: [Infinity, ...o.args.slice(1)] }) : e
}

/** Internal protocol symbols for plugin overrides. */
export const LOAD = Symbol('load')
export const READ = Symbol('read')

/** Give the event loop a turn (I/O, timers, rendering, the messages waiting) between bursts of work. setTimeout(0)
 *  waits ≥1 ms in Node and ≥4 ms once nested in a browser; these return as soon as the loop has turned. Not
 *  scheduler.yield(): its continuation is queued ahead of the tasks already waiting, so a loop that yields with it
 *  keeps them waiting till it ends (a long file decoding in a worker answered nothing for the 11 s it took). */
export const yieldTask =
  typeof setImmediate === 'function' ? () => new Promise(r => setImmediate(r)) :
  typeof MessageChannel === 'function' ? () => new Promise(r => {
    let mc = new MessageChannel()  // one per turn, closed after: no open port holds a runtime alive
    mc.port1.onmessage = () => { mc.port1.close(); r() }
    mc.port2.postMessage(0)
  }) :
  () => new Promise(r => setTimeout(r, 0))

/** A long loop's turns: once `ms` of its work have passed, a task (yieldTask) to wait on, where what waits on the thread
 *  runs (a page's message, a newer run, Stop); before that, nothing. Blocks that come as settled promises give way to
 *  nothing without it. */
export const pacer = (ms = 8) => {
  let t = performance.now()
  return () => { if (performance.now() - t > ms) return yieldTask().then(() => { t = performance.now() }) }
}

/** Resolve a channel option to concrete indices: null → all, n → [n], [..] → per-channel. */
export function resolveChannels(channel, total) {
  let perCh = Array.isArray(channel)
  let chs = channel != null ? (perCh ? channel : [channel]) : Array.from({ length: total }, (_, i) => i)
  for (let c of chs) if (!Number.isInteger(c) || c < 0 || c >= total) throw new RangeError(`channel ${c}: the audio has ${total} channel${total === 1 ? '' : 's'}`)
  return { chs, perCh }
}

/** The channels `channel` picks from a block, as resolveChannels reads it: all by default. */
export const pickChannels = (pcm, channel) => resolveChannels(channel, pcm.length).chs.map(c => pcm[c])

/** A streaming stat method that reads `{ channel }` as the block stats do: an array of channels answers per channel. */
export const perChannel = f => function (opts) {
  return Array.isArray(opts?.channel) ? Promise.all(opts.channel.map(channel => f.call(this, { ...opts, channel }))) : f.call(this, opts)
}

/** Stream a range as the chosen channels' mean: what beats, notes, chords and key read. */
export async function* mono(inst, opts) {
  opts = named(opts)
  for await (let all of inst.stream({ at: opts?.at, duration: opts?.duration })) {
    let pcm = pickChannels(all, opts?.channel), n = pcm[0]?.length
    if (!n) continue
    if (pcm.length === 1) { yield pcm[0]; continue }
    let m = new Float32Array(n)
    for (let ch of pcm) for (let i = 0; i < n; i++) m[i] += ch[i] / pcm.length
    yield m
  }
}

/** Emit event on instance. Snapshots listeners so a handler that (un)subscribes mid-emit
 *  cannot skip/duplicate others in this dispatch. */
export function emit(a, event, ...args) {
  let arr = a._.ev[event]
  if (arr) for (let cb of arr.slice()) cb(...args)
}
fn.on = function(event, cb) {
  (this._.ev[event] ??= []).push(cb)
  return this
}
fn.off = function(event, cb) {
  if (!event) { this._.ev = {}; return this }
  if (!cb) { delete this._.ev[event]; return this }
  let arr = this._.ev[event]
  if (arr) { let i = arr.indexOf(cb); if (i >= 0) arr.splice(i, 1) }
  return this
}
fn.dispose = function() {
  this._.disposed = true  // checked by in-flight decode/seek continuations to abort without mutating this instance
  this.stop()
  this._.abort?.abort()
  this._.abort = null
  this._.readyResolve?.()
  this._.readyResolve = null
  for (const url of this._.urls || []) URL.revokeObjectURL(url)
  this._.urls = null
  this._.ev = {}
  this._.meters = null
  this._.pcm = null
  this._.plan = null
  this._.wrc = null
  this._.rsc = null
  this._.srcStats = null
  this._.header = null
  this._.meta = null
  this._.markers = null
  this._.regions = null
  this._.marks = null
  this._.lru.clear()
  this.edits.length = 0
  this.block = null
  // dropped, not emptied: a copy that follows this source (follow) may still read them
  this.pages = []
  this.stats = null
  if (this._.waiters) for (let w of this._.waiters.splice(0)) w()
  this._.waiters = null
  this._.acc = null
  this.cache = null
}
if (Symbol.dispose) fn[Symbol.dispose] = fn.dispose

const isOp = p => typeof p === 'function' && Object.hasOwn(p, 'params') && typeof p.params === 'object'
/** A sound, as an option that feeds a processor's further input bus takes one (a key: plan.js render reads it): an audio
 *  instance, an AudioBuffer or planar channels, Float32Array[] */
const isSound = v => v != null && (!!v.pages || !!v.getChannelData || Array.isArray(v) && v[0] instanceof Float32Array)
/** The options every edit takes, read by the engine (plan.js: its range and its choice of channels), never a param's */
const EDIT_KEYS = ['at', 'duration', 'channel']
const isStat = p => p != null && typeof p === 'object' && typeof p.stat === 'string' && typeof p.compute === 'function'
const isCodec = p => p != null && typeof p === 'object' && typeof p.codec === 'string' && (typeof p.decode === 'function' || typeof p.encode === 'function')
/** Whether a name is taken: an op's, a stat's or a codec's, or an instance method's (an op's own method, which a
 *  registry op has before it loads, is not one: plan.js opMethods) */
const held = id => !!(audio.op?.(id) || audio.stat?.(id) || audio.codecs?.[id] || typeof audio.fn[id] === 'function' && audio.fn[id].op == null)

/** Register plugins. Each receives audio. A contract plugin (a factory function
 *  with an own `params` object — see audiojs/plugin CONTRACT.md) is hosted natively as
 *  an op; its declared `tail` composes a trailing pad so decays are not truncated.
 *  A stat plugin ({ stat: name, compute(channels, opts) }) registers as a.stat(name).
 *  A codec plugin ({ codec: fmt, test?, decode?, encode? }) extends what audio() can
 *  open and what save()/encode() can write. A string resolves through the
 *  audio.plugins registry (dynamic import — returns a promise) to its family's entry:
 *  the export that string names registers, and the family's others where nothing holds
 *  their names yet. */
audio.use = function(...plugins) {
  let loads = null
  for (let p of plugins) {
    if (typeof p === 'string') {
      let spec = audio.plugins?.[p] ?? audio.atoms?.[p]  // .atoms — deprecated ≤2.5 name
      if (!spec) throw new Error(`audio.use: unknown plugin '${p}' — not in audio.plugins registry`)
      ;(loads ??= []).push(audio.import(spec).then(ns => {
        // a family's entry (@audio/<family>/audio) holds its members' manifests together: the one asked for registers,
        // replacing what was under its name, as a module of one manifest did; a sibling only where nothing holds its
        // name yet (an op, a stat, a codec, an instance method: a built-in's, or what a caller registered), so another
        // member's load replaces nothing
        for (let m of Object.values(ns)) {
          let id = isOp(m) ? idOf(m) : isStat(m) ? m.stat : isCodec(m) ? m.codec : null
          if (id == null || id !== p && held(id)) continue
          if (isOp(m)) useOp(m); else if (isStat(m)) useStat(m); else useCodec(m)
        }
      }, e => { throw new Error(`audio.use('${p}'): install ${spec.split('/').slice(0, 2).join('/')} — ${e.message}`) }))
    }
    else if (isOp(p)) useOp(p)
    else if (isStat(p)) useStat(p)
    else if (isCodec(p)) useCodec(p)
    else p(audio)
  }
  return loads ? Promise.all(loads).then(() => audio) : audio
}

/** Constant-power crossfade gains out of one signal into another that correlates ρ with it over the crossfade (Fink,
 *  Holters & Zölzer, "Signal-matched power-complementary cross-fading and dynamic processing", EURASIP JASP 2016):
 *  cos and sin over √(1 + 2ρ·cos·sin) at progress u ∈ [0, 1]: linear for one signal (ρ = 1), equal-power for unrelated
 *  ones (ρ = 0). */
export const xfade = (u, rho) => {
  let a = u * Math.PI / 2, c = Math.cos(a), s = Math.sin(a), k = 1 / Math.sqrt(1 + 2 * rho * c * s)
  return [c * k, s * k]
}
/** How alike two signals are over their first `n` samples, 0 to 1: their normalized correlation, out of phase as unrelated */
export function correlation(p, q, n) {
  let pq = 0, pp = 0, qq = 0
  for (let i = 0; i < n; i++) { let u = p[i] ?? 0, v = q[i] ?? 0; pq += u * v; pp += u * u; qq += v * v }
  return pp && qq ? Math.max(0, Math.min(1, pq / Math.sqrt(pp * qq))) : 0
}

/** A decay in seconds as a render takes it: an endless one audio.TAIL, none or a negative one 0 */
const decay = t => t === Infinity ? audio.TAIL : t > 0 ? t : 0

/** The registry's names whose processors keep a take's length: a package whose keywords say
 *  `restoration` or `pitch-shift`, the finer category the contract has a host read there. What rings past the end of a
 *  take a repair or a pitch shift renders is its own processing spread there (an STFT frame's gain over its samples, a
 *  grain's window), not sound the take had, and a take that comes back longer no longer lines up with what it was cut
 *  from, nor loops. audio.js names them; test/plugin-ops.js holds the list to the packages installed. The rule is the
 *  op's, by its name: the processor keeps the length whether the registry loads it or its manifest is handed in
 *  (audio.use(manifest), audio.op(name, manifest): hostOp) */
export const keeping = new Set()

/** The seconds of a processor's declared decay `t` an edit renders past its input, as its `tail` option says (`said`):
 *  true, all of it; false, none; a number, that many seconds. Unsaid: none for a processor that keeps a take's length
 *  (`keeps`), the whole decay for any other */
const ring = (t, said, keeps) => said === true ? decay(t) : said === false ? 0 : typeof said === 'number' ? decay(said)
  : keeps ? 0 : decay(t)

/** An op's expand into the hidden op `name` that renders it, `o` its options, and its decay, `t` s, as a pad after it:
 *  the user's edit stays one (undo, serialize whole), the decay renders into the pad (a contract plugin's tail, convolve,
 *  a native plugin's or a WAM's). An endless decay (Infinity) renders audio.TAIL seconds */
export const tailed = (name, o, t) => (t = decay(t)) > 0 ? [['pad', { before: 0, after: t }], [name, o]] : [[name, o]]

/** A whole-render op over a range: it reads all of its input, its output kept in the range alone, the input as it was
 *  outside it (one that renders in place, channel for channel; a time-stretch's range is its frames hook's). Each edge
 *  crossfades over 10 ms inside the range, from the input into what the op made and back, at the power their
 *  correlation there asks: a hard switch between the two clicks wherever they differ */
export function ranged(input, output, ctx) {
  if ((ctx.at == null && ctx.duration == null) || output.length !== input.length) return
  let n = input[0].length, at = ctx.at ?? 0, a = Math.max(0, Math.min(n, Math.round((at < 0 ? ctx.totalDuration + at : at) * ctx.sampleRate)))
  let b = ctx.duration == null ? n : Math.min(n, a + Math.round(ctx.duration * ctx.sampleRate))
  let x = Math.min(Math.round(0.01 * ctx.sampleRate), (b - a) >> 1)
  for (let c = 0; c < output.length; c++) {
    let i0 = input[c], o = output[c]
    o.set(i0.subarray(0, a)); o.set(i0.subarray(b), b)
    let ri = a > 0 ? correlation(i0.subarray(a), o.subarray(a), x) : 1, ro = b < n ? correlation(o.subarray(b - x), i0.subarray(b - x), x) : 1
    for (let i = 0; i < x; i++) {
      let u = (i + .5) / x
      if (a > 0) { let [d, w] = xfade(u, ri); o[a + i] = d * i0[a + i] + w * o[a + i] }
      if (b < n) { let [w, d] = xfade(u, ro), j = b - x + i; o[j] = w * o[j] + d * i0[j] }
    }
  }
}

/** What audio adds to a plugin it hosts, by the name the plugin registers: the op (or stat) as the plugin makes it →
 *  the one audio registers. A host can do what a plugin's contract can't: fn/enhance.js renders @audio/chain's auto ahead
 *  of time, its denoise stage neural where @audio/neural-denoise is installed. */
audio.hosted = {}

/** How a registry plugin's module loads, and a package's package.json (JSON, imported as JSON: an op that needs a version
 *  of its package reads it so). A bundled page whose bundler cannot see `import(spec)` (a worker has no import map)
 *  supplies literal imports: audio.import = spec => loaders[spec]() */
audio.import = spec => spec.endsWith('.json') ? import(spec, { with: { type: 'json' } }) : import(spec)

/** Register a codec plugin: { codec: fmt, test?(bytes) → bool, decode?(bytes) →
 *  { channelData, sampleRate } | Promise, encode?(opts) → enc } (enc(chunk) →
 *  bytes, enc() → flush). test() sniffs headers where magic-byte detection draws
 *  a blank. A package may carry one half (decode-X / encode-X manifests) —
 *  registrations merge by format name. Codec atoms *extend*: bundled umbrella
 *  codecs win for formats they already serve (streaming decode stays streaming). */
function useCodec(m) {
  let reg = (audio.codecs ??= {})
  reg[m.codec] = { ...reg[m.codec], ...m }
}


/** Register a stat plugin: whole-signal analysis `compute(channels, { sampleRate, ...opts })`.
 *  The host reads the (ranged) PCM and hands it over — the batch shape every analysis
 *  kernel already is. Option values that are audio instances (e.g. similarity's `ref`)
 *  are pre-rendered to channel data. One stat to a name: a stat plugin under a name another holds replaces it (a script
 *  run again defines it again); a built-in stat's, an op's or an instance method's name is not its to take. */
function useStat(m) {
  if (!audio.stat) throw new Error('audio.use(stat): stat registry required — import "audio", not "audio/core.js"')
  let name = m.stat, had = audio.stat(name), plugin = m
  let taken = had && !had.plugin ? 'a built-in stat' : audio.op?.(name) ? 'an op' : !had && typeof audio.fn[name] === 'function' ? `an instance method (a.${name}())` : null
  if (taken) throw new Error(`audio.use: '${name}' is ${taken}; register this stat under another name: audio.use({ ...stat, stat: 'my-${name}' })`)
  m = audio.hosted[name]?.(m) ?? m
  audio.stat(name, { plugin })  // name registered; fn.stat dispatches to the instance method below
  audio.fn[name] = async function(opts) {
    let { at, duration, ...rest } = opts || {}
    for (let k in rest) if (rest[k]?.pages && rest[k].read) rest[k] = await rest[k].read()
    let pcm = await this.read(at != null || duration != null ? { at, duration } : undefined)
    return m.compute(pcm, { sampleRate: this.sampleRate, ...rest })
  }
}

/** Register a contract plugin (an audio.js manifest's factory) as the op its id names (hostOp: one that keeps a take's
 *  length by that name, keeping, as the registry would host it, however it came). One op to a name: the
 *  same processor again is there already; a processor registered before under that id gives way to this one (a script
 *  run again in the editor defines its processor again); a built-in op's name is not its to take, and
 *  audio.op(name, processor) registers it under another. */
function useOp(m) {
  if (!audio.op) throw new Error('audio.use(module): op registry required — import "audio", not "audio/core.js"')
  // its op's name: its id, else its function's name; one with neither would take a name no call can mean
  if (!m.id && !m.name) throw new Error('audio.use: a processor needs an id or a function name to register as an op (fn.id = \'my-op\')')
  let id = idOf(m), had = audio.op(id)
  if (had?.plugin === m) return
  if (had && !had.plugin) throw new Error(`audio.use: '${id}' is a built-in op; register this processor under another name: audio.op('my-${id}', processor)`)
  hostOp(m, id)
}

/** The options a processor's further input buses are fed by (contract § Channels): each bus's `name`, `key` where it has
 *  none */
const furtherOf = m => sideBuses(m.channels?.inputs).slice(1).map(b => b.name ?? 'key')

/** The params a call's positional arguments `a` map onto, in order (plan.js opMethod, audio.js autowire): op `d`'s, and
 *  where `d` hosts a processor with a further input bus and the first argument is a sound (isSound), that bus first:
 *  a.ducker(voice, -30) is key and threshold. Any other first argument is the first param: a.compressor(-30, 8) is
 *  threshold and ratio, its key given by option or none */
export function positional(d, a) {
  let p = d?.params || [], bus = d?.plugin && isSound(a[0]) && furtherOf(d.plugin)[0]
  return bus ? [bus, ...p] : p
}

/** Host a contract processor as op `name`: audio's own host of the contract (CONTRACT.md § What a host owes), its
 *  params read off the factory. The op resolves its values in time itself, not the engine (auto: 'own'): a call split
 *  where one jumps, at most 32 frames while one moves (batch.js eachCall, as toBatch and toStream do). Notes, the
 *  transport (`bpm`, `timeSignature`), buffers and further input buses come from the edit's options, emissions go to
 *  its `emitted(name, value, time)`. audio.use registers a processor under its id, audio.op(name, processor) under the
 *  caller's name; one hosted under the name of a registry op that keeps a take's length (keeping) keeps it: a.vocoder()
 *  is one op, a pitch shift, however its processor came. */
export function hostOp(m, name) {
  let keeps = keeping.has(name)
  // its op's method is how a call names it: an instance's own method under that name (read, save, clone) would answer;
  // an op's method (another op's camelCase, plan.js opMethods) gives way to it
  let method = audio.fn[name]
  if (typeof method === 'function' && method.op == null && !audio.op(name)) throw new Error(`audio: '${name}' is an instance method (a.${name}()), so a processor under that name could not be called; register it under another: audio.op('my-${name}', processor)`)
  let specs = m.params || {}, names = Object.keys(specs), id = idOf(m)
  // Further input buses (contract § Channels): each fed a sound through the option its `name` gives, `key` where it has
  // none; the first, too, by a call's first argument where that is a sound (positional)
  let further = furtherOf(m)
  // An edit's options as this op reads them, settled as the edit is made (plan.js normalizeEdit) or as the op loads
  // after it (audio.js autowire): a value written with a unit in the unit its param declares ('10ms' to an attack in
  // ms: 10); a value of another kind than its param's is an error (a.ducker(oneChannel, -30) would have rendered with
  // the array for a threshold), and so is automation of a param read once, as the processor is built (restart), where
  // the render would keep its first value throughout; a buffer of a channel count its declaration does not take, too,
  // and a bus fed what is not a sound, which the render could not read
  let settle = o => {
    for (let name of names) {
      let sp = specs[name], k = o[name] !== undefined ? name : sp.alias != null && o[sp.alias] !== undefined ? sp.alias : null
      // an option every edit takes is the engine's, whatever a processor names so (haas's `channel`, left or right, is
      // shadowed by the choice of channels, which `chosen` checks)
      if (k == null || EDIT_KEYS.includes(name)) continue
      o[k] = accept(sp, o[k], id, name)
    }
    for (let k of further) {
      let v = o[k]
      if (v != null && !isSound(v)) throw new TypeError(`${name}: ${k} is a sound its input bus reads (an audio instance, an AudioBuffer or Float32Array[]), not ${what(v)}`)
    }
    buffersOf(m, o)
    chosen(o)
    return o
  }
  let reg = d => (d.settle = settle, keeps && (d.keeps = true), audio.op(name, audio.hosted[name]?.(d) ?? d))

  // a param's `alias` is its former name: hosts still accept it (contract §Parameter metadata)
  let given = (get, name) => get(name) ?? (specs[name].alias != null ? get(specs[name].alias) : undefined)
  // a buffer that has a rate (an audio instance) rendered whole at the op's rate, again only once it changed
  let made = new WeakMap()
  let readAt = sr => b => {
    let k = made.get(b)
    if (k?.sr !== sr || k.v !== b.version) {
      let pcm = audio.render(b)
      made.set(b, k = { sr, v: b.version, data: b.sampleRate === sr ? pcm : audio.renderAt((_, at, n) => pcm.map(c => c.subarray(at, at + n)), b, 0, Math.round(pcm[0].length * sr / b.sampleRate), sr) })
    }
    return k.data
  }
  // what a latency, tail or frames function reads (contract § Latency, tail): the values an edit gives, automation as
  // it is at frame f (the start; for a tail, where the input ends and it begins), the buffers, and the transport of the
  // edit's tempo (`bpm`, `timeSignature`, one for the render) at frame `end`: where the input ends for a tail, even a
  // whole-signal processor's, whose values are its start's
  let setting = (o, sr, f = 0, end = f) => settingAt(specs, name => sourceAt(given(n => o?.[n], name) ?? specs[name].default, f, sr), buffersOf(m, o, readAt(sr)), { bpm: o?.bpm, timeSig: o?.timeSignature }, end, sr)
  // Declared latency → plan-level plugin delay compensation (fn form: once per instance)
  let latency = typeof m.latency === 'function' ? (o, sr) => m.latency(setting(o, sr)) | 0 : m.latency | 0
  // tail: seconds, or a function of the values in force (mirrors latency's fn form): a feedback delay's decay depends on
  // its feedback setting, not the declared maximum. An endless one (Infinity) renders audio.TAIL seconds (decay). What
  // of it an edit renders (ring, `t` its decay) its `tail` option says, unless a param of the processor's takes that
  // name, as an op's own `mix` param takes the engine's mix
  let tail = m.tail || 0, own = names.some(k => k === 'tail' || specs[k].alias === 'tail')
  let rung = (o, t) => ring(t, own ? undefined : o?.tail, keeps)

  // An instance, built where its block loop starts (frame f) or for the one call of a whole render: its values from
  // the edit, its widest bus from those it reads and writes, declared layouts resolved against the input width (a
  // `layouts` option picks), its buffers read
  let init = (ctx, f, maxBlock, input, output) => {
    let sr = ctx.sampleRate, state = paramState(specs, ctx, id)
    // what each input bus carries (batch.js busIn): bus 0 and a further one fed, their count; one fed by nothing, none
    let keys = further.map(k => ctx[k] == null ? undefined : channelsOf(ctx[k])), res = resolveBuses(m.channels, [input.length, ...keys], ctx.layouts, id)
    let carry = res.inputs.map((b, i) => i && keys[i - 1] == null ? 0 : b.channels)
    let mctx = hostCtx(m, {
      sampleRate: sr, maxBlockSize: maxBlock, maxChannels: widest(carry[0] ?? input.length, output.length, carry.slice(1)), duration: ctx.totalDuration,
      params: snap(specs, name => valueAt(state[name], f, sr)), buffers: buffersOf(m, ctx, readAt(sr)),
      layouts: res.layouts,
    }, (name, args, time) => ctx.emitted?.(name, args[0], time))
    return { mctx, state, live: {}, process: m(mctx), pool: [], view: [], evs: null, notes: undefined, carry, keep: [] }
  }
  // the edit's notes as note events, compiled once for each notes option
  let noteIn = m.events?.in?.includes('note')
  let notesOf = (st, ctx) => {
    if (st.evs == null || st.notes !== ctx.notes) st.notes = ctx.notes, st.evs = ctx.notes ? noteEvents(ctx.notes, ctx.sampleRate) : []
    return st.evs
  }
  // the input buses of a block of n frames from frame f, each with the channels it carries and its samples finite
  // (batch.js busIn: one channel copied to a bus of more, a NaN or Infinity made 0 in the instance's scratch): bus 0,
  // and each further one its option feeds (rendered, the rate reconciled), none where nothing does
  let bus = (x, st, i) => busIn(x, st.carry[i], id, i, st.keep[i] ??= [])
  let buses = (input, ctx, f, n, st) => [bus(input, st, 0), ...further.map((k, i) => ctx[k] != null && audio.renderAt ? bus(audio.renderAt(ctx.render, ctx[k], f, n, ctx.sampleRate), st, i + 1) : [])]

  // Declared fixed output count ≠ input (contract §channels, e.g. 2→5.1 upmix) →
  // op-level `ch` hook; the plan pipeline sizes that stage's buffers to it. The same fixed count on both sides (a
  // stereo processor) widens a mono sound to it, one channel feeding it copied (busIn): a width that changes only there
  // (chKeeps), a range or a mix refused there alone. Any other width stays: a choice of its count (`channel`) runs in
  // place, another count is refused at the render
  let busN = side => typeof side === 'number' ? side
    : Array.isArray(side) && typeof side[0] === 'number' ? side[0] : null
  let decl = typeof m.channels === 'object' && !Array.isArray(m.channels) ? m.channels : { inputs: m.channels, outputs: m.channels }
  let outN = busN(decl.outputs), inN = busN(decl.inputs), chKeeps = outN != null && outN === inN
  let ch = outN == null ? undefined : chKeeps ? n => n === 1 ? outN : n : () => outN
  // Declared layouts (contract §Buses, e.g. mono → 'ambisonic-1'): the output width is the resolved layout's,
  // unless both sides declare the same layouts (the width carries through)
  let { inputs: li, outputs: lo } = m.channels ?? {}
  if (resolveBuses(m.channels).layouts && JSON.stringify(li) !== JSON.stringify(lo))
    ch = (n, o) => resolveBuses(m.channels, [n], o?.layouts, id).outputs[0]?.channels

  // An edit on chosen channels (`channel`: their numbers) hands its op those alone, in and out, a stage as a whole
  // render (plan.js applyProcs, compilePlan), the sound's width kept (widthOf), so
  // a processor that takes or makes a fixed count on bus 0 runs there only on a choice of that many: another is an error
  // at the call (settle), naming the op, both counts and what to do instead
  let [in0] = sideBuses(decl.inputs), [out0] = sideBuses(decl.outputs)
  let count = b => b?.layouts ? b.layouts.map(layoutChannels).join(' or ') : b?.count === 'any' ? null : b?.count
  let fits = (k, layouts) => {
    try { let r = resolveBuses(m.channels, [k], layouts); return (r.inputs[0]?.channels ?? k) === k && (r.outputs[0]?.channels ?? k) === k }
    catch { return false }   // none of its layouts has k channels
  }
  let chosen = o => {
    let picked = [o.channel ?? []].flat(), k = picked.length
    if (!k || picked.some(c => typeof c !== 'number') || fits(k, o.layouts)) return
    // a generator (no input bus 0) takes none: a choice holds what it makes
    let i = in0 ? count(in0) ?? k : null, u = count(out0) ?? i ?? k, n = c => `${c} channel${c === 1 ? '' : 's'}`, fit = (i ?? u) === u && typeof u === 'number' ? u : 0
    throw new RangeError(`${name}: it ${i == null ? `makes ${n(u)}` : i === u ? `takes ${n(i)}` : `takes ${n(i)} and makes ${u}`}, and channel: ${JSON.stringify(o.channel)} chooses ${k}; an op on chosen channels reads and writes those alone: ${fit ? `choose ${fit} (channel: [${Array.from({ length: fit }, (_, c) => c).join(', ')}]) or leave channel out` : 'leave channel out'}`)
  }

  // A block of the timeline from frame f: the values patched into the edit since the last one (a live edit) are new
  // sources, a restart param's excepted (it is the instance's: a change of it rebuilds it, plan.js pipelineSig); then
  // one call for each stretch its values hold, ctx's time, transport and notes set for it
  let process = (input, output, ctx) => {
    let n = input[0].length, sr = ctx.sampleRate, f = Math.round((ctx.blockOffset || 0) * sr)
    let st = ctx._am ??= init(ctx, f, audio.BLOCK_SIZE, input, output)
    for (let name of names) {
      let p = st.state[name], v = given(k => ctx[k], name) ?? specs[name].default
      if (v !== p.src && !fixed(p.spec)) setParam(p, v, id, name)
    }
    let ins = buses(input, ctx, f, n, st), outs = [output], evs = noteIn && notesOf(st, ctx)
    eachCall(st.state, st.live, f, n, sr, (i0, i1) => {
      st.mctx.currentTime = (f + i0) / sr
      moveTransport(st.mctx.transport, ctx.bpm, ctx.timeSignature, f + i0, sr)
      if (evs) st.mctx.events = notesIn(evs, f + i0, i1 - i0, st.pool, st.view)
      if (i0 === 0 && i1 === n) st.process(ins, outs, st.live)
      else st.process(ins.map(b => b.map(c => c.subarray(i0, i1))), [output.map(c => c.subarray(i0, i1))], st.live)
    })
  }

  // streaming: false — the module needs the entire signal in one call; the plan
  // engine materializes the timeline and hosts it as a whole-render op
  if (m.streaming === false) {
    // Declared tail on a whole-render plugin → plan pads the materialized input with
    // that many seconds of silence so the decay renders instead of truncating (the
    // plugin still sees equal frames in/out — both sides extended).
    // A tail function is handed the transport where the input ends, its `n` frames (plan.js tailN); what of it the
    // edit renders is read at the render (rung: an endless one audio.TAIL then)
    let wholeTail = tail ? (o, sr, n) => rung(o, typeof tail === 'function' ? tail(setting(o, sr, 0, n)) : tail) : 0
    // Declared frames hook → structural output length (time-stretch class): the plan
    // sizes the output buffers by it and continues from the result's actual length.
    let frames = m.frames ? (n, o, sr) => m.frames(n, setting(o, sr)) : undefined
    return reg({
      params: names, plugin: m, atom: m, ch, chKeeps, tail: wholeTail, frames,
      // one call of the whole signal (none of 0 frames), its values as they are at its start
      whole(input, output, ctx) {
        let n = input[0].length, sr = ctx.sampleRate
        if (!n) return
        let st = init(ctx, 0, Math.max(n, output[0]?.length ?? 0), input, output)
        valuesAt(st.state, st.live, 0, sr)
        moveTransport(st.mctx.transport, ctx.bpm, ctx.timeSignature, 0, sr)
        if (noteIn) st.mctx.events = notesIn(notesOf(st, ctx), 0, n, st.pool, st.view)
        // a keyed module reads its key bus whole too, rendered over the same length
        st.process(buses(input, ctx, 0, n, st), [output], st.live)
        if (!frames) ranged(input, output, ctx)
      }
    })
  }

  if (!tail) return reg({ params: names, plugin: m, atom: m, latency, process, ch, chKeeps, auto: 'own' })

  // Declared tail: expand into pad + hidden proc at compile time (tailed), the options the host reads handed on, a
  // param's former name (alias) among them
  let aliases = names.map(n => specs[n].alias).filter(k => k != null)
  let taken = [...new Set([...names, ...aliases, ...further, ...Object.keys(m.buffers || {}), 'layouts', 'notes', 'bpm', 'timeSignature', 'emitted'])]
  audio.op('_' + name, { params: names, hidden: true, plugin: m, atom: m, latency, process, ch, chKeeps, auto: 'own' })
  // its latency said as the hidden op's, for what reads it off the op (the plan compensates the hidden op it renders)
  reg({
    params: names, tail, plugin: m, atom: m, ch, chKeeps, latency,
    expand: (ctx) => {
      let o = {}, sr = ctx.sampleRate
      for (let k of taken) if (ctx[k] !== undefined) o[k] = ctx[k]
      return tailed('_' + name, o, rung(ctx, typeof tail === 'function' ? tail(setting(o, sr, Math.round(ctx.totalDuration * sr))) : tail))
    }
  })
}


// ── Instance ─────────────────────────────────────────────────────────────

function create(pages, sampleRate, ch, length, opts = {}, stats) {
  let a = Object.create(fn)
  a.pages = pages
  a.source = opts.source ?? null
  a.storage = opts.storage || 'memory'
  a.cache = opts.cache || null
  a.budget = opts.budget ?? Infinity
  a.stats = stats
  a.decoded = true
  a.ready = Promise.resolve(true)

  Object.defineProperty(a, '_', {
    value: {
      sr: sampleRate, // source sample rate
      ch,            // source channel count
      len: length,   // source sample length
      waiters: null, // decode notify queue (null when not streaming)
      ev: {},        // instance event listeners
      ct: 0, ctStamp: 0,    // currentTime wall-clock interpolation
      vol: 1, muted: false, // volume 0..1 linear with change events
      rate: 1, // playbackRate
      keep: true, // preservesPitch
      loop: false,
      push: false,     // true only for pushable (audio(null)) instances — gates fn.stop()'s finalize branch
      disposed: false, // set by fn.dispose() — in-flight async continuations check this to abort
      evicting: false, // non-reentrant guard for scheduleEvict
      bits: opts.bitDepth ?? null, // stored sample depth of a PCM source (header), null when lossy/unknown
    },
    writable: false, enumerable: false, configurable: false
  })

  // History (edit pipeline)
  a.edits = []
  a.version = 0
  a._.pcm = null; a._.pcmV = -1
  a._.plan = null; a._.planV = -1
  a._.statsV = -1
  a._.lenC = a._.len; a._.lenV = 0
  a._.fmt = null; a._.fmtV = -1  // effective sr/ch after edits (plan.js deriveFormat)

  // Playback (getter/setter for interpolation & events)
  Object.defineProperties(a, {
    currentTime: {
      get() {
        // playing: what the speakers play now (deck.js playback)
        let heard = this._.play?.clock()
        if (heard != null) return heard
        if (this.playing && !this.paused) {
          let t = this._.ct + (performance.now() - this._.ctStamp) / 1000 * (this._.rate || 1)
          let d = this.duration
          return d > 0 ? Math.min(t, d) : t
        }
        return this._.ct
      },
      set(v) { this._.ct = v; this._.ctStamp = performance.now() },
      enumerable: true, configurable: true
    },
    volume: {
      get() { return this._.vol },
      set(v) { v = Math.max(0, Math.min(1, +v || 0)); if (this._.vol !== v) { this._.vol = v; emit(this, 'volumechange') } },
      enumerable: true, configurable: true
    },
    muted: {
      get() { return this._.muted },
      set(v) { v = !!v; if (this._.muted !== v) { this._.muted = v; emit(this, 'volumechange') } },
      enumerable: true, configurable: true
    },
    playbackRate: {
      get() { return this._.rate },
      set(v) { v = Math.max(0.0625, Math.min(16, +v || 1)); if (this._.rate !== v) { this._.rate = v; emit(this, 'ratechange') } },
      enumerable: true, configurable: true
    },
    // at a rate other than 1, the pitch kept (true, as a media element's) or following the speed, as a tape's
    preservesPitch: {
      get() { return this._.keep },
      set(v) { v = !!v; if (this._.keep !== v) { this._.keep = v; emit(this, 'ratechange') } },
      enumerable: true, configurable: true
    },
    loop: {
      get() { return this._.loop },
      set(v) { v = !!v; if (this._.loop !== v) { this._.loop = v; this._.play?.loop(v) } },
      enumerable: true, configurable: true
    },
  })
  a.playing = false; a.paused = false
  a.ended = false; a.seeking = false
  a.block = null

  // Cache
  a._.lru = new Set()

  return a
}

function fromChannels(channelData, opts = {}) {
  let sr = opts.sampleRate || 44100
  let a = create(paginate(channelData), sr, channelData.length, channelData[0].length, opts, audio.statSession?.(sr).page(channelData).done())
  stored(a, opts)
  return a
}

/** Where pages go once the instance holds more than its `budget` of them (cache.js: the browser's own file system,
 *  OPFS): `storage: 'persistent'` asks for it, failing where there is none; 'auto' takes it where there is one, else
 *  keeps them in memory; a `cache` given is used as it is. Persistent or auto, the budget is the platform's
 *  (detectBudget) unless given. Null when there is nothing to set up. */
function storeOf(a, opts) {
  let { storage } = opts
  if (opts.cache || storage !== 'persistent' && storage !== 'auto') return null
  return (async () => {
    if (!audio.opfsCache && storage === 'persistent') throw new Error('Persistent storage requires cache module (import "./cache.js")')
    let cache = await audio.opfsCache?.().catch(() => null)
    if (!cache) {
      if (storage === 'persistent') throw new Error('OPFS not available (required by storage: "persistent")')
      return
    }
    let budget = opts.budget ?? await audio.detectBudget?.() ?? audio.DEFAULT_BUDGET ?? Infinity
    if (a._.disposed) return
    a.cache = cache
    a.budget = budget
  })()
}
/** An instance made from samples or pushed, storing as asked (storeOf): its store set up and its pages put within the
 *  budget in the background (`_.storing`), nothing that reads it waiting for that; failing, an 'error' */
function stored(a, opts) {
  if (!opts.cache && opts.storage !== 'persistent' && opts.storage !== 'auto') return
  a._.storing = Promise.resolve(storeOf(a, opts)).then(() => audio.evict?.(a))
  a._.storing.catch(e => { a._.failed = e; emit(a, 'error', e) })
}

function fromSilence(seconds, opts = {}) {
  let sr = opts.sampleRate || 44100, ch = opts.channels || 1
  return fromChannels(Array.from({ length: ch }, () => new Float32Array(Math.round(seconds * sr))), { ...opts, sampleRate: sr })
}

function fromFunction(fn, opts = {}) {
  let sr = opts.sampleRate || 44100, ch = opts.channels || 1
  let dur = named(opts).duration
  if (dur == null) throw new TypeError('audio.from(fn): duration required')
  let len = Math.round(dur * sr)
  let chs = Array.from({ length: ch }, () => new Float32Array(len))
  for (let i = 0; i < len; i++) {
    let v = fn(i / sr, i)
    if (typeof v === 'number') for (let c = 0; c < ch; c++) chs[c][i] = v
    else for (let c = 0; c < ch; c++) chs[c][i] = v[c] ?? 0
  }
  return fromChannels(chs, { sampleRate: sr })
}

Object.defineProperties(fn, {
  sampleRate: { get() { return this._.sr }, set(v) { this._.sr = v }, enumerable: true, configurable: true },
  length: { get() { return this._.len }, configurable: true },
  duration: { get() { return this.length / this.sampleRate }, configurable: true },
  channels: { get() { return this._.ch }, configurable: true },
  /** Stored sample depth of the source (16, 24, 32 = float); null for lossy or generated audio. */
  bitDepth: { get() { return this._.bits }, configurable: true },
  /** Source stats (pre-edit snapshot) — used by resolve-stage ops like normalize/trim. */
  // false where they were not known when its edits were measured (a stream still arriving): `stats` are the edits' then;
  // a pushed stream's those it accumulated, so far while it arrives, whole once it is
  srcStats: { get() { let acc = this._.acc; return (this._.srcStats ?? this.stats) || (acc && (this.decoded ? acc.whole : acc.stats)) || null }, configurable: true },
})

/** An error edit `i` of `a` raised as it loaded, prepared or rendered, said so on it as it goes on up: `edit`, that index
 *  (a.edits[e.edit] is the edit), and `op`, the edit's name; its message, class and stack as they are. Said once for
 *  `a`: the innermost edit of its own is kept (one failing as a later one reads its input is the earlier); one said of
 *  another sound's edits, a sound an edit of `a` takes (a mix's source, an insert's, a key), is that edit's, since the
 *  caller holds `a`. A value that is not an object or takes no property, and what the sound's own source failed with
 *  (its decode, its store), which no edit made, pass as they are. */
const blamed = new WeakMap()
export function blame(e, a, i) {
  if (Object(e) !== e || !Object.isExtensible(e) || e === (a._.root ?? a)._.failed) return e
  let ed = blamed.get(e), k = ed ? a.edits.indexOf(ed) : -1
  if (k < 0) ed = a.edits[k = i]
  if (!ed) return e
  blamed.set(e, ed)
  // set as assigned, not thrown over: a property its class holds as a getter (an error's own `op`) stays its own
  Reflect.set(e, 'edit', k); Reflect.set(e, 'op', ed[0])
  return e
}

/** Resolve lazily loaded op modules (a descriptor's `load: () => import(...)` hook) for
 *  the ops an instance's edits name, so sync plan compilation finds them on `desc.mod`,
 *  then run each edit's asynchronous preparation (`prepare(a, index)`, e.g. model inference
 *  over the edit's input) before anything renders.
 *  Keeps atoms out of the bundle until an edit uses them. */
export async function loadOps(a) {
  // an op planned before its module loaded (a plugin's tail and latency) plans again once it has; so does one whose
  // preparation changes what the plan makes of it (how long an impulse response rings: prepare returns true)
  let changed = false
  for (let [i, [type]] of (a.edits ?? []).entries()) try {
    let d = audio.op?.(type)
    if (d?.load && !d.mod && (d.mod = await (d.loading ??= d.load()))) changed = true
  } catch (e) { throw blame(e, a, i) }
  for (let i = 0; i < (a.edits?.length ?? 0); i++) try {
    if (await audio.op?.(a.edits[i][0])?.prepare?.(a, i) === true) changed = true
  } catch (e) { throw blame(e, a, i) }
  if (changed) a._.planV = a._.lenV = -1
  // its edits as they are now prepared: what plans them synchronously may render through them (a mark placed, meta.js)
  a._.prepared = a.version
}

/** What an edit takes long to make of its input (a model's run over it, in its preparation), by `key`: what names the
 *  model and its input's samples (fingerprint), never a setting applied after it. Read from `audio.memo`, the
 *  store a host gives ({ get(key) → channels or null, set(key, channels) }: the editor keeps them in the browser), else
 *  made by make() and kept there. No store, made each time. Asked again while it is being made, or before the store
 *  holds it, the one making is shared: two tracks split from one sound run the model once. */
/** What a model's input is, as memo keys it: FNV-1a over its samples' bits, with its channels and length */
export function fingerprint(chs) {
  let h = 0x811c9dc5
  for (let ch of chs) { let u = new Uint32Array(ch.buffer, ch.byteOffset, ch.length); for (let i = 0; i < u.length; i++) h = Math.imul(h ^ u[i], 0x01000193) }
  return `${chs.length}:${chs[0]?.length ?? 0}:${h >>> 0}`
}
const making = new Map()
export function memo(key, make) {
  if (making.has(key)) return making.get(key)
  let store = audio.memo, storing = false
  let made = (async () => {
    try {
      let kept = store && await Promise.resolve().then(() => store.get(key)).catch(() => null)
      if (kept) return kept
      let v = await make()
      if (store) storing = Promise.resolve().then(() => store.set(key, v)).catch(() => {}).finally(() => making.delete(key))
      return v
    } finally { if (!storing) making.delete(key) }
  })()
  making.set(key, made)
  return made
}

fn[LOAD] = async function() {
  await loadOps(this)
  if (this._.ready) await this._.ready
  // Whole-render ops (streaming: false atoms) need the entire timeline — rendering
  // mid-decode processes a partial (or empty) signal: read() returned 0 samples and
  // save() crashed on a file source that hadn't finished decoding. Wait decode out.
  if (!this.decoded && this.ready && this.edits?.some(e => audio.op?.(e[0])?.whole)) await this.ready
  this._.acc?.drain()
}
/** Resolve once the whole source has arrived: decode done, or a pushed stream stopped. */
export async function arrived(a) {
  if (a.ready) await a.ready
  while (!a.decoded && a._.waiters && !a._.disposed) await new Promise(r => a._.waiters.push(r))
}

/** A time counted from the end (negative), resolved against the output's duration: known only once
 *  the source has arrived. Other times pass through. */
export async function fromEnd(a, at) {
  if (!(at < 0)) return at
  await arrived(a)
  return Math.max(0, a.duration + at)
}

/** Concatenate a block stream into channel arrays. */
async function collect(blocks, nch) {
  let parts = [], n = 0
  for await (let b of blocks) { parts.push(b); n += b[0].length }
  let out = Array.from({ length: parts[0]?.length ?? nch }, () => new Float32Array(n))
  for (let i = 0, o = 0; i < parts.length; o += parts[i++][0].length) parts[i].forEach((c, k) => out[k].set(c, o))
  return out
}

/** Default read — restores any evicted pages first (no-op if cache.js isn't loaded or a has no cache). */
fn[READ] = async function(offset, duration) {
  if (audio.ensurePages) await audio.ensurePages(this, offset, duration)
  return readPages(this, offset, duration)
}

/** Push PCM data into a pushable instance. Accepts Float32Array[], Float32Array, or typed array with format. */
fn.push = function(data, fmt) {
  let acc = this._.acc
  if (!acc) throw new Error('push: instance is not pushable — create with audio()')
  let ch = this._.ch, sr = this.sampleRate
  let chData
  if (Array.isArray(data) && data[0] instanceof Float32Array) chData = data
  else if (data instanceof Float32Array) chData = [data]
  else if (ArrayBuffer.isView(data)) {
    let f = fmt || {}
    let srcFmt = typeof f === 'string' ? f : f.format || 'int16'
    let nch = f.channels || ch
    let src = { dtype: srcFmt, channels: nch }
    if (nch > 1) src.interleaved = true
    let pcm = convert(data, src, { dtype: 'float32', interleaved: false, channels: nch })
    let perCh = pcm.length / nch
    chData = Array.from({ length: nch }, (_, c) => pcm.subarray(c * perCh, (c + 1) * perCh))
  }
  else throw new TypeError('push: expected Float32Array[], Float32Array, or typed array')
  // Sync channel count on first push, validate on subsequent
  if (!this._.ch) { this._.ch = chData.length; this._.fmtV = -1 }
  else if (chData.length !== this._.ch) throw new TypeError(`push: expected ${this._.ch} channels, got ${chData.length}`)
  acc.push(chData, (fmt && fmt.sampleRate) || sr)
  this._.len = acc.length
  this._.lenV = -1
  scheduleEvict(this)
  return this
}

/** Stop recording and/or finalize pushable stream. Drain partial page, signal EOF to waiting streams.
 *  No-op on non-pushable — an ordinary file/URL decode also populates `_.acc` (streaming codec buffer)
 *  while mid-decode, and must not be finalized by a transport-level stop(). */
fn.stop = function() {
  this.playing = false; this.paused = false; this.seeking = false
  this._.play?.end(false)
  if (this.recording) {
    this.recording = false
    this._.recording = null
    if (this._._mic) { this._._mic(null); this._._mic = null }
  }
  if (this._.push && this._.acc && !this.decoded) {
    this._.acc.drain()
    this.decoded = true
    if (this._.waiters) for (let w of this._.waiters.splice(0)) w()
  }
  return this
}

/** Start recording from mic. Pushes PCM chunks until .stop(). Requires @audio/mic (npm i @audio/mic).
 *  `device`: an input by id or name (audio.devices()); `monitor`: the take through its edits as it comes in, to the
 *  default output (`true`) or one by id or name: input monitoring, as a DAW's through a track's inserts. */
fn.record = function(opts = {}) {
  if (this._.disposed) throw new Error('audio: instance disposed')
  if (!this._.acc) throw new Error('record: instance is not pushable — create with audio()')
  if (this.recording) return this
  this.recording = true
  this.decoded = false
  let self = this, sr = this.sampleRate, ch = this._.ch, { monitor, ...rest } = opts
  const request = this._.recording = {}
  let _rec = (async () => {
    let { default: mic } = await import('@audio/mic')
    if (self._.recording !== request) return
    // small reads while monitoring: each is heard once it has come
    let read = await mic({ sampleRate: sr, channels: ch, bitDepth: 16, ...monitor && { bufferSize: 10 }, ...rest })
    if (self._.recording !== request) { read(null); return }
    self._._mic = read
    // a read hands over one block; the next is asked for as each comes, so none is missed
    const take = (err, buf) => {
      if (self._.recording !== request) return
      // the take ended under it (EOVERFLOW, EDEVICELOST): stopped where it ended, and said
      if (err) { self.stop(); emit(self, 'error', err); return }
      if (!buf) return
      self.push(new Int16Array(buf.buffer, buf.byteOffset, buf.byteLength / 2), 'int16')
      read(take)
    }
    read(take)
    if (monitor) await monitorOut(self, request, monitor)
  })()
  _rec.catch(error => {
    if (self._.recording !== request) return
    self.stop()
    emit(self, 'error', error)
  })
  return this
}

/** The take's live edge through its edits to an output, block by block as it comes (its latency: the input's read,
 *  one engine block, the output's ring; and the edits' own lookahead), until recording stops. */
async function monitorOut(a, request, device) {
  let { default: Speaker } = await import('@audio/speaker')
  let ch = a.channels, write = await Speaker({ sampleRate: a.sampleRate, channels: ch, bitDepth: 32, bufferSize: 20, ...typeof device === 'string' && { device } })
  try {
    for await (let block of a.stream({ at: a.duration })) {
      if (a._.recording !== request) break
      let n = block[0].length, buf = new Float32Array(n * ch)
      for (let c = 0; c < ch; c++) { let x = block[c % block.length]; for (let i = 0; i < n; i++) buf[i * ch + c] = x[i] }
      await new Promise(r => write(new Uint8Array(buf.buffer), r))
    }
  } finally { write.close() }
}

/** The inputs and outputs to record from and play to: { input: [{ id, name, default }], output: [...] } (Node:
 *  @audio/mic's and @audio/speaker's; a page: enumerateDevices(), names once the microphone is allowed) */
audio.devices = async function() {
  let list = async pkg => { try { return await (await import(pkg)).devices?.() ?? [] } catch { return [] } }
  let [input, output] = await Promise.all([list('@audio/mic'), list('@audio/speaker')])
  return { input, output }
}

fn.seek = function(t) {
  t = Math.max(0, t)
  this.seeking = true
  this.currentTime = t
  // the pages about it back from the cache ahead of the read (cache.js), from the one before to two after
  if (this.cache && audio.ensurePages) {
    let PS = audio.PAGE_SIZE, page = Math.floor(t * this.sampleRate / PS), from = Math.max(0, page - 1) * PS
    audio.ensurePages(this, from / this.sampleRate, ((page + 3) * PS - from) / this.sampleRate).catch(() => {})
  }
  if (this.playing && this._.play) this._.play.seek(t)
  else this.seeking = false
  return this
}

fn.read = async function(opts, ...rest) {
  // a range is an object, as every call's: read(0.5, 1) read all of it, quietly. Said as it would be written
  if (opts != null && typeof opts !== 'object') {
    let [duration, more] = rest[0] != null && typeof rest[0] === 'object' ? [null, rest[0]] : rest
    let js = v => v && typeof v === 'object' ? `{ ${Object.entries(v).map(([k, x]) => `${k}: ${js(x)}`).join(', ')} }` : typeof v === 'string' ? `'${v}'` : String(v)
    throw new TypeError(`read(${[opts, ...rest].map(js).join(', ')}): a range is { at, duration }, read(${js({ at: opts, ...duration != null && { duration }, ...more })})`)
  }
  opts = named(opts ?? {})
  let { at, duration, format, channel, meta } = opts
  at = parseTime(at); duration = parseTime(duration)
  await this[LOAD]()
  // A source still arriving: wait for what is asked. A range reads as the stream settles it;
  // all of it (or a range counted from the end) waits for the end, which an endless stream never
  // reaches: stream() it, or read a range.
  at = await fromEnd(this, at)
  let pcm = !this.decoded && this._.waiters && duration != null ? await collect(this.stream({ at, duration }), this._.ch)
    : (await arrived(this), await this[READ](at, duration))
  if (channel != null) pcm = [pcm[channel]]
  if (!format) return channel != null ? pcm[0] : pcm
  let converted = encode[format] ? await encode[format](pcm, { sampleRate: this.sampleRate, ...meta }) : pcm.map(ch => convert(ch, 'float32', format))
  return channel != null ? (Array.isArray(converted) ? converted[0] : converted) : converted
}


// ── Pages ────────────────────────────────────────────────────────────────

/** Split channels into pages of PAGE_SIZE samples. */
function paginate(channelData) {
  let len = channelData[0].length, pages = []
  for (let off = 0; off < len; off += audio.PAGE_SIZE)
    pages.push(channelData.map(ch => ch.subarray(off, Math.min(off + audio.PAGE_SIZE, len))))
  return pages
}

/** Mark page i as most-recently-used (LRU eviction order = insertion order of this Set). */
export function touchLru(a, i) {
  let lru = a._.lru
  if (lru && lru._last !== i) { lru.delete(i); lru.add(i); lru._last = i }
}

/** Non-reentrant, budget-guarded eviction trigger — called from progressive decode/push
 *  page-emit paths so a growing instance never holds more than `budget` resident regardless
 *  of whether/when its full decode (or push stream) ever completes. No-op without cache.js. */
function scheduleEvict(a) {
  if (!a.cache || !audio.evict || a._.evicting) return
  a._.evicting = true
  audio.evict(a).catch(() => {}).then(() => { a._.evicting = false })
}

/** How many reads met a page let go of to its store (cache.js), not there: one that renders as it goes (stream) and
 *  meets one restores it and reads again, as its pages can go between its reads */
export let missed = 0

/** Walk pages of instance a, calling visitor(page, channel, start, end) for each overlapping page. */
export function walkPages(a, c, srcOff, len, visitor) {
  let pages = a.pages, PS = audio.PAGE_SIZE
  let p0 = Math.floor(srcOff / PS), pos = p0 * PS
  for (let p = p0; p < pages.length && pos < srcOff + len; p++) {
    let pg = pages[p], pLen = pg ? pg[0].length : PS
    if (!pg && a.cache) missed++
    if (pos + pLen > srcOff && pg) {
      let s = Math.max(srcOff - pos, 0), e = Math.min(srcOff + len - pos, pLen)
      touchLru(a, p)
      visitor(pg, c, s, e, Math.max(pos - srcOff, 0))
    }
    pos += pLen
  }
  // Read from accumulator partial buffer if it extends beyond emitted pages
  let acc = a._.acc
  if (acc && pos < srcOff + len) {
    let partial = acc.partial
    if (partial) {
      let s = Math.max(srcOff - pos, 0), e = Math.min(srcOff + len - pos, partial[0].length)
      if (e > s) visitor(partial, c, s, e, Math.max(pos - srcOff, 0))
    }
  }
}

/** Copy channel c from a's pages into target buffer. */
export function copyPages(a, c, srcOff, len, target, tOff) {
  walkPages(a, c, srcOff, len, (pg, ch, s, e, off) => target.set(pg[ch].subarray(s, e), tOff + off))
}

/** Read range from source pages (no edits). */
export function readPages(a, offset, duration) {
  let sr = a.sampleRate, ch = a._.ch
  let s = offset != null ? Math.min(Math.max(Math.round(offset * sr), 0), a._.len) : 0
  let len = duration != null ? Math.round(duration * sr) : a._.len - s
  len = Math.min(Math.max(len, 0), a._.len - s)
  let out = Array.from({ length: ch }, () => new Float32Array(len))
  for (let c = 0; c < ch; c++) copyPages(a, c, s, len, out[c], 0)
  return out
}


// ── Decode ───────────────────────────────────────────────────────────────

/** Convert a file: URL string to a filesystem path; other strings pass through. */
async function toPath(source) {
  if (!source.startsWith('file:')) return source
  let { fileURLToPath } = await import('url')
  return fileURLToPath(source)
}

/** Resolve source to ArrayBuffer. */
async function resolveSource(source, signal) {
  if (source instanceof ArrayBuffer) return source
  if (source instanceof Uint8Array) return source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength)
  if (source instanceof URL) return resolveSource(source.href, signal)
  if (typeof Blob !== 'undefined' && source instanceof Blob) return source.arrayBuffer()
  if (typeof Response !== 'undefined' && source instanceof Response) return source.arrayBuffer()
  if (typeof source === 'string') {
    if (/^(https?|data|blob):/.test(source) || typeof window !== 'undefined')
      return (await fetch(source, { signal })).arrayBuffer()
    source = await toPath(source)
    let { readFile } = await import('fs/promises')
    let buf = await readFile(source, { signal })
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
  }
  throw new TypeError('audio: unsupported source type')
}

/** Detect format + prepare source. Ogg names its codec after the first page header, at byte 28 (Opus, FLAC):
 *  the sniff reads 64 bytes, or all there is. */
const SNIFF = 64
const detectType = bytes => getType(bytes) || sniffCodecLocal(bytes)
const sniffCodecLocal = bytes => { for (let k in audio.codecs || {}) if (audio.codecs[k].test?.(bytes)) return k }
/** A format its bytes do not say (GSM 06.10: bare 33-byte frames, no signature) is the one named for it, as save()
 *  names what it writes: `format`, else the extension of its file or address. A name counts where a decoder answers
 *  to it, and only where the bytes are silent: what they say stands over any name. */
const byName = f => (f = String(f ?? '').toLowerCase(), Object.hasOwn(decode, f) && typeof decode[f] === 'function' || audio.codecs?.[f]?.decode ? f : undefined)
const ext = name => /\.(\w+)$/.exec(name ?? '')?.[1]

async function detectSource(source, signal, hint) {
  const type = (bytes, file) => detectType(bytes) || byName(hint) || byName(ext(file))
  if (source instanceof ArrayBuffer || source instanceof Uint8Array) {
    let bytes = source instanceof ArrayBuffer
      ? new Uint8Array(source)
      : source.byteOffset || source.byteLength !== source.buffer.byteLength
        ? new Uint8Array(source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength))
        : new Uint8Array(source.buffer)
    return { format: type(bytes), bytes }
  }
  if (typeof source === 'string' && !/^(https?|data|blob):/.test(source) && typeof window === 'undefined') {
    let path = await toPath(source)
    let { open, stat } = await import('fs/promises')
    let fh = await open(path, 'r')
    let hdr = new Uint8Array(SNIFF)
    let { bytesRead } = await fh.read(hdr, 0, SNIFF, 0)
    await fh.close()
    let format = type(hdr.subarray(0, bytesRead), path)
    let fileSize = (await stat(path)).size
    let { createReadStream } = await import('fs')
    // Start the stream with its consumer attached, even if decoder startup was cancelled.
    // Large reads: each is a thread-pool round trip, and waiting on 64 KB ones idled a busy machine for seconds.
    const reader = (async function* () { yield* createReadStream(path, { signal, highWaterMark: 1 << 20 }) })()
    return { format, reader, fileSize, path }
  }
  // Blob/File — sniff format from a header slice, stream the body (file input path)
  if (typeof Blob !== 'undefined' && source instanceof Blob) {
    let hdr = new Uint8Array(await source.slice(0, SNIFF).arrayBuffer())
    return { format: type(hdr, source.name), reader: iterateStream(source.stream(), signal), fileSize: source.size }
  }
  // Byte streams: an http(s) response, a web ReadableStream, a Node stream or any async
  // iterable of bytes decode as they arrive, so a live or endless source never waits for its end
  const stream = async (chunks, file) => { let s = await streamed(chunks, signal); s.format ||= byName(hint) || byName(ext(file)); return s }
  if (source instanceof URL) source = source.href
  if (typeof source === 'string' && /^https?:/.test(source)) {
    let res = await fetch(source, { signal })
    if (!res.ok) throw new Error(`audio: ${source}: HTTP ${res.status}`)
    source = res
  }
  if (typeof Response !== 'undefined' && source instanceof Response && source.body)
    return { ...await stream(iterateStream(source.body, signal), source.url && new URL(source.url).pathname), fileSize: +source.headers.get('content-length') || undefined }
  if (typeof source?.getReader === 'function') return stream(iterateStream(source, signal))
  if (source?.[Symbol.asyncIterator] && !source.pages) return stream(source)
  let buf = await resolveSource(source, signal)
  let bytes = new Uint8Array(buf)
  return { format: type(bytes), bytes }
}

/** A byte stream as { format, reader }: the format sniffed from its first bytes, which the
 *  reader yields again before the rest. */
async function streamed(chunks, signal) {
  let it = chunks[Symbol.asyncIterator](), head = [], n = 0
  // disposing the instance ends a stream still waiting for bytes: a Node stream is destroyed, the
  // iterator returned, and a read in flight no longer holds the decoder
  let ended = new Promise(r => signal?.aborted ? r() : signal?.addEventListener('abort', r, { once: true }))
  signal?.addEventListener('abort', () => { chunks.destroy?.(); it.return?.()?.catch?.(() => {}) }, { once: true })
  const next = () => signal ? Promise.race([it.next(), ended.then(() => ({ done: true }))]) : it.next()
  const bytes = v => v instanceof Uint8Array ? v : new Uint8Array(v.buffer ?? v, v.byteOffset ?? 0, v.byteLength)
  while (n < SNIFF) { let { done, value } = await next(); if (done) break; value = bytes(value); head.push(value); n += value.length }
  let hdr = new Uint8Array(Math.min(n, SNIFF)), o = 0
  for (let h of head) { if (o >= hdr.length) break; let k = Math.min(h.length, hdr.length - o); hdr.set(h.subarray(0, k), o); o += k }
  const reader = (async function* () { yield* head; for (let r; !(r = await next()).done;) yield bytes(r.value) })()
  return { format: detectType(hdr), reader }
}

/** Async-iterate a web ReadableStream (Safari has no native async iteration). */
async function* iterateStream(stream, signal) {
  let reader = stream.getReader()
  const cancel = () => reader.cancel().catch(() => {})
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    if (signal?.aborted) return
    while (true) {
      let { done, value } = await reader.read()
      if (done) return
      yield value
    }
  } finally {
    signal?.removeEventListener('abort', cancel)
    await cancel()
    reader.releaseLock()
  }
}

/** Universal page accumulator — push(chData, sampleRate) interface.
 *  Used by decodeSource and audio() push instances. This IS the universal source adapter. */
function pageAccumulator(opts = {}) {
  let { pages = [], notify, ondata } = opts
  let sr = 0, ch = 0, totalLen = 0, pagePos = 0, open = false
  // the page being filled, made as samples come and let go once it is emitted, drained or done: none held at rest, so
  // a sound decoded or pushed keeps its pages alone (a page is PAGE_SIZE samples a channel, 4 MB, whatever its length)
  let pageBuf = null, session, whole = null, wholeAt = -1

  function emit(page) {
    pages.push(page)
    totalLen += page[0].length
    notify?.()
  }
  // the rate and channels the first samples come at, and the stats' session
  function begin(chData, sampleRate) {
    if (open) return
    open = true
    sr = sampleRate; ch = chData.length
    session = audio.statSession?.(sr)
  }

  return {
    pages,
    get sampleRate() { return sr },
    get channels() { return ch },
    get length() { return totalLen + pagePos },
    get partial() { return pagePos > 0 ? pageBuf.map(c => c.subarray(0, pagePos)) : null },
    get partialLen() { return pagePos },
    get stats() { return session?.snapshot?.() ?? null },
    // all of them, the last block short: worked out once for each length
    get whole() { let n = totalLen + pagePos; if (wholeAt !== n) { wholeAt = n; whole = session?.whole?.() ?? null } return whole },
    push(chData, sampleRate) {
      begin(chData, sampleRate)
      session?.page(chData)
      let srcPos = 0, chunkLen = chData[0].length
      while (srcPos < chunkLen) {
        let n = Math.min(chunkLen - srcPos, audio.PAGE_SIZE - pagePos)
        pageBuf ??= Array.from({ length: ch }, () => new Float32Array(audio.PAGE_SIZE))
        for (let c = 0; c < ch; c++) pageBuf[c].set(chData[c].subarray(srcPos, srcPos + n), pagePos)
        srcPos += n; pagePos += n
        if (pagePos === audio.PAGE_SIZE) {
          emit(pageBuf)
          pageBuf = null
          pagePos = 0
        }
      }
      if (ondata) {
        let delta = session?.delta()
        if (delta) ondata({ delta, offset: (totalLen + pagePos) / sr, sampleRate: sr, channels: ch })
      }
      notify?.()
    },
    /** A page of fresh arrays, the page's own (PAGE_SIZE samples a channel, the last page fewer): taken as it is where
     *  a page begins, else copied in as push() does */
    adopt(chData, sampleRate) {
      begin(chData, sampleRate)
      if (pagePos > 0 || chData.length !== ch || chData[0].length > audio.PAGE_SIZE) return this.push(chData, sampleRate)
      session?.page(chData)
      emit(chData)
      if (ondata) {
        let delta = session?.delta()
        if (delta) ondata({ delta, offset: totalLen / sr, sampleRate: sr, channels: ch })
      }
      notify?.()
    },
    /** Flush partial page into pages array. Non-destructive — accumulator stays open. */
    drain() {
      if (pagePos > 0) {
        emit(pageBuf.map(c => c.slice(0, pagePos)))
        pageBuf = null
        pagePos = 0
      }
    },
    done() {
      // Emitted pages leave the partial buffer: past-the-end reads and `length` must not see them twice
      if (pagePos > 0) { emit(pageBuf.map(c => c.slice(0, pagePos))); pagePos = 0 }
      pageBuf = null
      session?.flush()
      if (ondata && session) {
        let delta = session.delta()
        if (delta) ondata({ delta, offset: totalLen / sr, sampleRate: sr, channels: ch })
      }
      return { stats: session?.done(), length: totalLen }
    }
  }
}

/** How long encoded audio lasts, before it has all arrived: from its header where that says (a WAV or AIFF data size,
 *  FLAC's sample count, an MP3's Xing, Info or VBRI frame count, or a constant-bitrate MP3's first frame), else from
 *  its size at a typical bitrate. For progress and a picture's width while a stream arrives; never decode or render. */
function estimateDuration(fileSize, format, sampleRate, channels, header) {
  let known = header?.length ? headerDuration(format, header, fileSize) : null
  if (known > 0) return known
  if (!fileSize || !sampleRate || !channels) return null
  if (format === 'wav') return Math.max(0, (fileSize - 44) / (sampleRate * channels * 2))  // 16-bit PCM
  if (format === 'flac') return fileSize / (sampleRate * channels * 0.7)  // ~56% compression typical
  if (format === 'mp3') return fileSize / (128000 / 8)  // assume 128kbps
  if (format === 'ogg' || format === 'opus') return fileSize / (96000 / 8)  // assume 96kbps
  return null
}

// MPEG audio frame headers (ISO/IEC 11172-3 §2.4.2.3, 13818-3): kbps by [MPEG-1?][layer 1..3][index]; Hz by version
const MPEG_KBPS = [
  [[0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256], [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160], [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]],
  [[0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448], [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384], [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]]
]
const MPEG_HZ = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] }

/** Seconds a header states, or null; a WAV written as it streamed and a constant-bitrate MP3 need the file's size. */
function headerDuration(format, h, fileSize) {
  let dv = new DataView(h.buffer, h.byteOffset, h.byteLength), id = o => String.fromCharCode(h[o], h[o + 1], h[o + 2], h[o + 3])
  try {
    if (format === 'wav' || format === 'aiff') {
      let le = format === 'wav', rate = 0, frames = 0, bytes = 0, data = 0
      for (let o = 12; o + 8 <= h.length;) {
        let size = dv.getUint32(o + 4, le)
        if (le && id(o) === 'fmt ') rate = dv.getUint32(o + 16, true)               // bytes a second
        if (le && id(o) === 'data') { data = o + 8; bytes = size; break }
        if (!le && id(o) === 'COMM') {
          frames = dv.getUint32(o + 10)
          // an 80-bit extended float: exponent, then a 64-bit mantissa with its integer bit
          let e = dv.getUint16(o + 16) & 0x7fff, m = dv.getUint32(o + 18) * 2 ** 32 + dv.getUint32(o + 22)
          return frames / (m * 2 ** (e - 16383 - 63))
        }
        o += 8 + size + (size & 1)
      }
      // a data size of 0 or all ones: written as it streamed; the rest of the file is the data
      if (bytes === 0 || bytes === 0xffffffff) bytes = fileSize ? fileSize - data : 0
      return rate && data ? bytes / rate : null
    }
    if (format === 'flac') {
      if (id(0) !== 'fLaC') return null
      let rate = (h[18] << 12 | h[19] << 4 | h[20] >> 4), total = (h[21] & 15) * 2 ** 32 + dv.getUint32(22)
      return rate && total ? total / rate : null
    }
    if (format === 'mp3') {
      let o = 0
      // ID3v2: its size is syncsafe, seven bits a byte; a footer adds 10
      if (h[0] === 0x49 && h[1] === 0x44 && h[2] === 0x33) o = 10 + (h[6] << 21 | h[7] << 14 | h[8] << 7 | h[9]) + (h[5] & 16 ? 10 : 0)
      for (let end = Math.min(h.length - 4, o + 65536); o < end; o++) if (h[o] === 0xff && (h[o + 1] & 0xe0) === 0xe0) {
        let version = h[o + 1] >> 3 & 3, layer = 4 - (h[o + 1] >> 1 & 3), kbps = MPEG_KBPS[+(version === 3)][layer - 1]?.[h[o + 2] >> 4], hz = MPEG_HZ[version]?.[h[o + 2] >> 2 & 3]
        if (version === 1 || layer > 3 || !kbps || !hz) continue
        let mono = (h[o + 3] >> 6) === 3, spf = layer === 1 ? 384 : layer === 2 || version === 3 ? 1152 : 576
        // a VBR tag in the first frame counts the frames: Xing or Info after the side information, VBRI at 32
        let x = o + 4 + (version === 3 ? (mono ? 17 : 32) : (mono ? 9 : 17))
        if (x + 12 <= h.length && (id(x) === 'Xing' || id(x) === 'Info') && h[x + 7] & 1) {
          // LAME's tag after the Xing fields (bytes, TOC, quality) holds the encoder delay and padding, 12 bits each,
          // which decoders trim: the stream is that much shorter than its frames. FFmpeg writes the same tag under
          // its own name (Lavc, Lavf), and mpg123 reads all three
          let f = h[x + 7], l = x + 12 + (f & 2 ? 4 : 0) + (f & 4 ? 100 : 0) + (f & 8 ? 4 : 0)
          let trim = l + 24 <= h.length && /^(LAME|Lavc|Lavf)$/.test(id(l)) ? (h[l + 21] << 4 | h[l + 22] >> 4) + ((h[l + 22] & 15) << 8 | h[l + 23]) : 0
          return (dv.getUint32(x + 8) * spf - trim) / hz
        }
        if (o + 54 <= h.length && id(o + 36) === 'VBRI') return dv.getUint32(o + 50) * spf / hz
        return fileSize ? (fileSize - o) * 8 / (kbps * 1000) : null
      }
    }
  } catch {}
  return null
}

/** Decode any source into pages + stats. Pages fill progressively. */
/** Browser fallback — decode via WebAudio (OfflineAudioContext) for codecs beyond
 *  the bundled set (platform-provided aac/m4a/…). Null when unavailable/undecodable. */
async function waDecode(bytes) {
  let OAC = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext
  if (!OAC) return null
  try {
    // decodeAudioData detaches the buffer — hand it a copy
    let ab = await new OAC(1, 1, 44100).decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
    let channelData = []
    for (let c = 0; c < ab.numberOfChannels; c++) channelData.push(ab.getChannelData(c))
    return { channelData, sampleRate: ab.sampleRate }
  } catch { return null }
}

/** A file in Node decoded in pages (fn/parts.js), the samples the stream of its bytes gives, bit for bit: a WAV of PCM,
 *  float or G.711 a page's bytes at a time, MPEG audio of three pages or more on threads but its first page. True once
 *  all its samples are in; false where it does not go so, nothing fed; null once disposed. Else a number: so many
 *  samples are in, the rest to be decoded again from the start. */
async function inPages(path, format, size, io) {
  if (format === 'wav') return wavPages(path, size, io)
  // three pages at least: a quarter page's bytes, so many at 32 kbps and 48 kHz, MPEG-1's least
  if (format === 'mp3' && size >= audio.PAGE_SIZE / 4) return mpegParts(path, size, io)
  return false
}

/** A WAV a page's bytes at a time, read ahead, each page the decoder's own arrays (acc.adopt: indexed, not copied).
 *  The bytes go into two buffers in turn, the next page read into one while the decoder reads the other, which keeps
 *  none of them: a fresh buffer a page was as much garbage as the file, and the collections that called for. */
async function wavPages(path, size, { acc, dec, addHeader, disposed }) {
  let PS = audio.PAGE_SIZE, [{ wav }, { open }] = await Promise.all([import('./fn/parts.js'), import('fs/promises')])
  let fh = await open(path, 'r'), yieldLoop = pacer(), next = null
  let read = async ([from, to], b = new Uint8Array(to - from)) => {
    b = b.subarray(0, to - from)
    for (let o = 0, r; o < b.length; o += r) if (!(r = (await fh.read(b, o, b.length - o, from + o)).bytesRead)) return b.subarray(0, o)
    return b
  }
  try {
    let head = await read([0, Math.min(size, 256 * 1024)]), plan = wav(head, size, PS)
    if (!plan || disposed()) return disposed() ? null : false
    addHeader(head)
    // the first page the largest: the header's bytes with its samples
    let n = plan.pages[0][1], bufs = [new Uint8Array(n), plan.pages.length > 1 ? new Uint8Array(n) : null]
    next = read(plan.pages[0], bufs[0])
    for (let i = 0; i < plan.pages.length; i++) {
      let bytes = await next
      if (i + 1 < plan.pages.length) next = read(plan.pages[i + 1], bufs[(i + 1) & 1])
      let r = await dec(bytes)
      if (disposed()) return null
      if (r.channelData.length) acc.adopt(r.channelData, r.sampleRate)
      await yieldLoop()
    }
    return true
  } finally {
    // the page read ahead settles before the file closes: its failure was the loop's to throw, if it got to it
    await next?.catch(() => {})
    await fh.close()
  }
}

/** MPEG audio of three pages or more: its first page decoded here as any file, by the decoder `feed` feeds, while
 *  threads (parallel.js) decode the rest a page each, from the bytes for it; each page taken in its turn as a decoder's
 *  own (acc.adopt). A part comes in only where its first samples are those already made before it: the frame decoded
 *  here past the first page, then the one each part decodes past its own. The decoder here not where the plan has it
 *  once it has the first page (mpg123 trims gapless edges otherwise), it decodes the rest, the parts dropped. A part
 *  that does not come in, or that a thread could not decode, ends them: the samples taken so far are returned. */
async function mpegParts(path, size, { acc, feed, dec, addHeader, disposed }) {
  let PS = audio.PAGE_SIZE, [parts, { readFile }] = await Promise.all([import('./fn/parts.js'), import('fs/promises')])
  let bytes = new Uint8Array(await readFile(path)), plan = parts.mpeg(bytes, PS)
  if (disposed()) return null
  if (!(plan?.parts.length >= 2)) return false
  let { default: parallel } = await import('./parallel.js'), off = false
  let got = plan.parts.map(() => { let resolve, promise = new Promise(r => { resolve = r }); return { promise, resolve } })
  parallel(new URL('./fn/parts.js', import.meta.url).href, { path, format: 'mp3' }, plan.parts, parts.solve, (r, i) => { got[i].resolve(r); return !off })
    .catch(() => got.forEach(g => g.resolve(null)))
  try {
    addHeader(bytes)
    let { end, count } = plan.first
    if (!await feed(bytes.subarray(0, end))) return null
    let x = acc.length - PS, seam = x > 0 && acc.partialLen === x && acc.partial.map(c => c.slice())
    if (acc.length !== count || !seam) {
      if (!await feed(bytes.subarray(end))) return null
      let flushed = await dec()
      if (flushed.channelData.length) acc.push(flushed.channelData, flushed.sampleRate)
      return true
    }
    for (let [i, part] of plan.parts.entries()) {
      let r = await got[i].promise, ch = acc.channels
      if (disposed()) return null
      let k = r && r.length / (part.tail ? 2 : 1), page = r?.slice(0, ch), skip = acc.length - (i + 1) * PS
      if (!r || ch > k || !seam.every((c, j) => same(c, page[j].subarray(0, c.length)))) return acc.length
      seam = r.slice(k, k + ch)
      if (skip > 0) acc.push(page.map(c => c.subarray(skip)), acc.sampleRate)
      else acc.adopt(page, acc.sampleRate)
    }
    return true
  } finally { off = true }
}

/** Two arrays of the same bits */
const same = (a, b) => a.length === b.length && a.every((v, i) => Object.is(v, b[i]))

async function decodeSource(source, opts = {}) {
  let { format, bytes, reader, fileSize, path } = await detectSource(source, opts.signal, opts.format)

  // Non-streaming fallback — registered codec atoms decode whole-buffer here too
  if (!format || !decode[format]) {
    if (!bytes) bytes = new Uint8Array(await resolveSource(source, opts.signal))
    let dec = format && audio.codecs?.[format]?.decode
    let decoded
    if (dec) decoded = await dec(bytes)
    else try { decoded = await decode(bytes.buffer || bytes) }
    catch (e) { decoded = await waDecode(bytes); if (!decoded) throw e }
    let { channelData, sampleRate } = decoded
    let pages = opts.pages || []
    if (!opts.disposed?.()) for (let p of paginate(channelData)) { pages.push(p); opts.notify?.() }
    let stats = audio.statSession?.(sampleRate)?.page(channelData)?.done() ?? null
    let header = bytes.slice(0, Math.min(bytes.length, 256 * 1024))
    return { pages, sampleRate, channels: channelData.length, header, format, decoding: Promise.resolve({ stats, length: channelData[0].length }) }
  }

  // Streaming decode
  let dec = await decode[format]()
  let yieldLoop = pacer()
  let firstResolve
  let origNotify = opts.notify
  let disposed = opts.disposed || (() => false)
  let firstReady = new Promise(r => { firstResolve = r })
  let resolveFirst = () => { if (firstResolve) { let f = firstResolve; firstResolve = null; f() } }
  let acc = pageAccumulator({
    pages: opts.pages,
    ondata: opts.ondata,
    notify: () => { origNotify?.(); resolveFirst() }
  })

  // Accumulate first ~256KB for meta parsing (ID3v2, FLAC blocks, WAV chunks before `data`).
  let HEADER_CAP = 256 * 1024, headerChunks = [], headerLen = 0, headerDone = false, headerBytes = null
  let addHeader = buf => {
    if (headerDone || !headerChunks) return
    buf = buf.subarray(0, HEADER_CAP - headerLen)
    headerChunks.push(buf)
    headerLen += buf.length
    if (headerLen >= HEADER_CAP) headerDone = true
  }
  let flushHeader = () => {
    if (headerBytes) return headerBytes
    if (!headerChunks) return new Uint8Array(0)
    headerBytes = new Uint8Array(headerLen)
    let pos = 0
    for (let c of headerChunks) { headerBytes.set(c, pos); pos += c.length }
    headerChunks = null
    return headerBytes
  }

  // Bytes reach the decoder in FEED slices, however large the chunks they arrive in: each decode call
  // stays short enough to yield after (playback, UI), while file reads stay large and few.
  const FEED = 64 * 1024
  let feed = async buf => {
    for (let off = 0; off < buf.length; off += FEED) {
      if (disposed()) return false
      let r = await dec(buf.subarray(off, Math.min(off + FEED, buf.length)))
      if (disposed()) return false
      if (r.channelData.length) take(r)
      await yieldLoop()
    }
    return true
  }
  // what the decoder makes, to the pages; when decoding again from the start (inPages), past the `skip` samples taken
  let skip = 0
  let take = ({ channelData: c, sampleRate }) => {
    if (skip >= c[0].length) { skip -= c[0].length; return }
    acc.push(skip ? c.map(x => x.subarray(skip)) : c, sampleRate)
    skip = 0
  }

  let decoding = (async () => {
    try {
      let parted = path ? await inPages(path, format, fileSize, { acc, feed, dec, addHeader, disposed }) : false
      if (parted === null) return { stats: null, length: acc.length }
      if (typeof parted === 'number') { dec.free(); dec = await decode[format](); skip = parted }
      if (parted === true) await reader.return()
      else if (reader) {
        for await (let chunk of reader) {
          let buf = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk)
          addHeader(buf)
          if (!await feed(buf)) return { stats: null, length: acc.length }
        }
      } else {
        addHeader(bytes)
        if (!await feed(bytes)) return { stats: null, length: acc.length }
      }
      if (disposed()) return { stats: null, length: acc.length }
      let flushed = parted === true ? null : await dec()
      if (disposed()) return { stats: null, length: acc.length }
      if (flushed?.channelData.length) take(flushed)
      let final = acc.done()
      final.header = flushHeader()
      return final
    } finally {
      dec.free()
      // Guarantees firstReady settles even on a clean decode that pushed zero samples (empty/truncated
      // input) — otherwise `await firstReady` below hangs forever with no reject/error either.
      resolveFirst()
    }
  })()
  decoding.catch(() => {})  // disposal can leave before the final result is awaited

  await firstReady
  if (!acc.sampleRate) { await decoding; throw new Error('audio: decoded no audio data') }

  let header = flushHeader(), estDuration = estimateDuration(fileSize || bytes?.length, format, acc.sampleRate, acc.channels, header)
  return { pages: acc.pages, sampleRate: acc.sampleRate, channels: acc.channels, header: flushHeader(), format, decoding, acc, estDuration }
}
