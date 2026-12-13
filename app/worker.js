// The editor's engine, in a worker: it runs scripts against the audio library, so a long render or a runaway
// script never freezes the page. Built with the library into app/dist/ (node .site-build.js).
// A file starts decoding when a script first names it, and the script runs at once, on a copy that follows the file
// as it arrives (clone). The output streams to the page as it renders; while a file arrives and the output has
// nothing yet (it needs the whole file, as trim and normalize do), the file itself streams, as it decodes. What a chain
// made is kept by what made it, its steps too, so what was made before comes at once (renders kept, below).
import audio, { keysOf, onto, prefix, rootOf, idOf, wholeOf } from '../audio.js'
import { LOAD, pacer } from '../core.js'
import plugins from 'editor:plugins'
import { attacks, rises, plainness } from '../fn/hits.js'
import { steadyTempo } from '../fn/beat.js'
import { contour, harmony } from '../fn/pitch-detect.js'
import { notes as noted } from '@audio/pitch-pyin'
import { heard } from './heard.js'
import { kindOf, spans } from './kind.js'
import { resolveThreshold } from '../stats.js'
import { fft } from 'fourier-transform'
import aWeighting from '@audio/weighting-a'
import kWeighting from '@audio/weighting-k'
// What plays from here (audio/worker's host, which speaks to the page once it adopts a voice), loaded with the first
// voice asked of this worker, not with it
const host = () => import('../worker.js')

// Registry plugins load from their chunks: the build writes one literal import per plugin.
audio.import = spec => plugins[spec]?.() ?? import(spec)
// Jobs that go out to threads (parallel.js: declip's blocks) on workers of their own, beside this one (jobs.js)
audio.worker = () => new Worker(new URL('./jobs.js', import.meta.url), { type: 'module' })

// What a model made of its input (core.js memo: deepfilter's enhancement, vocals' separation), by its key, in the browser's
// own files (store.js): a reload, another tab, a setting applied after the model read it back, the model not run again
audio.memo = audio.store('audio-editor-memo', { max: 2 ** 30 })

// Sounds as the editor keeps them (the files it opens, its outputs, their steps, the stages a measure reads): instances
// of their samples in pages, past KEEP.budget bytes each in the browser's own files (storage 'auto', cache.js), so how
// long a sound may run is the disk's matter, not memory's. `tape`: one filled as it renders
const KEEP = { storage: 'auto', budget: 2 ** 26 }
const tape = (sampleRate, channels) => audio(null, { sampleRate, channels, ...KEEP })

// ── Its picture ──
// What the page draws of a sound longer than it holds as samples (a run's `peaks`: how many channel samples it holds, 0
// where it draws none), each channel's, with windows of its samples where it is zoomed in (samples):
//   leaves   gl-waveform's peaks: each LEAF samples as [min, max, Σx², count]
//   spectra  gl-spectrogram's: per column of `hop` samples (a power of two, COLS columns or so for the whole), each bin's
//            mean power over the column's Hann frames of `size` (the 40 ms the spectrogram's own frames take; its columns
//            join their frames by their mean, combine's default, so the two read alike where they meet), every
//            size / 2 samples centered on multiples of size / 2, |X|² over (size / 4)² (0 dB a full-scale sine on its bin),
//            a byte per bin to Nyquist, (dB + 150) · 1.6, 0 silence
// Counted as the samples come (pictured), kept with the sound.
const LEAF = 256, COLS = 16384
const sizeOf = rate => Math.min(4096, Math.max(256, 2 ** Math.ceil(Math.log2(rate * .04))))
const hopOf = (total, size) => Math.max(size, 2 ** Math.ceil(Math.log2(Math.max(1, total / COLS))))
// Arrays that double as they fill, each channel's
const grower = (k, Type) => {
  let all = Array.from({ length: k }, () => new Type(4096)), n = 0
  return {
    get length() { return n },
    add(c, values) { if (n + values.length > all[c].length) all = all.map(a => { const b = new Type(Math.max(2 * a.length, n + values.length)); b.set(a.subarray(0, n)); return b }); all[c].set(values, n) },
    grow(m) { n += m },
    from: i => all.map(a => a.slice(i, n))
  }
}
// Leaves as the samples come, each channel's
function leafed(k) {
  const leaves = grower(k, Float32Array), cur = Array.from({ length: k }, () => [Infinity, -Infinity, 0, 0])
  let fill = 0
  const leaf = () => {
    for (let c = 0; c < k; c++) { leaves.add(c, cur[c]); cur[c][0] = Infinity; cur[c][1] = -Infinity; cur[c][2] = cur[c][3] = 0 }
    leaves.grow(4); fill = 0
  }
  return {
    push(channels) {
      const m = channels[0].length
      for (let i = 0; i < m;) {
        const r = Math.min(m - i, LEAF - fill)
        for (let c = 0; c < k; c++) {
          const x = channels[c], v = cur[c]
          let lo = v[0], hi = v[1], q = v[2], cnt = v[3]
          for (let j = i; j < i + r; j++) { const y = x[j]; if (y !== y) continue; if (y < lo) lo = y; if (y > hi) hi = y; q += y * y; cnt++ }
          v[0] = lo; v[1] = hi; v[2] = q; v[3] = cnt
        }
        i += r; fill += r
        if (fill === LEAF) leaf()
      }
    },
    // all of it come: the last leaf short
    end() { if (fill) leaf() },
    // each channel's from leaf `i`, and how many there are
    from: i => leaves.from(4 * i),
    get count() { return leaves.length / 4 }
  }
}
function pictured(k, rate, total) {
  const size = sizeOf(rate), half = size / 2, bins = half + 1, hop = hopOf(total, size), norm = 1 / (size / 4) ** 2
  const win = Float64Array.from({ length: size }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / size))
  const leaves = leafed(k), levels = grower(k, Uint8Array)
  // samples from `base` on, for the frames still to come; the next frame's center `t`; the column `o`, the sum of its
  // frames' powers so far and how many
  let tail = Array.from({ length: k }, () => new Float32Array(2 * size)), base = 0, have = 0, t = half, o = 0, n = 0, frames = 0
  const sum = Array.from({ length: k }, () => new Float64Array(bins)), frame = new Float64Array(size)
  const column = () => {
    const q = new Uint8Array(bins)
    for (let c = 0; c < k; c++) {
      for (let b = 0; b < bins; b++) { const p = sum[c][b] / (frames || 1); q[b] = p > 0 ? Math.max(1, Math.min(255, Math.round((10 * Math.log10(p) + 150) * 1.6))) : 0 }
      levels.add(c, q)
      sum[c].fill(0)
    }
    levels.grow(bins); o++; frames = 0
  }
  // the frame centered on t, from the samples held (zeros past the end), into its column's sum
  const transform = () => {
    while (Math.floor(t / hop) > o) column()
    for (let c = 0; c < k; c++) {
      const x = tail[c]
      for (let i = 0; i < size; i++) { const j = t - half + i - base; frame[i] = j >= 0 && j < have ? x[j] * win[i] : 0 }
      const [re, im] = fft(frame), m = sum[c]
      for (let b = 0; b < bins; b++) m[b] += (re[b] * re[b] + im[b] * im[b]) * norm
    }
    frames++
    t += half
  }
  return {
    size, hop,
    push(channels) {
      const m = channels[0].length
      leaves.push(channels)
      // spectra: the samples kept from the next frame's start, then each frame they now reach
      const keep = Math.max(0, Math.min(t - half - base, have))
      if (have - keep + m > tail[0].length) tail = tail.map(x => { const y = new Float32Array(2 * (have - keep + m)); y.set(x.subarray(keep, have)); return y })
      else if (keep) tail.forEach(x => x.copyWithin(0, keep, have))
      base += keep; have -= keep
      tail.forEach((x, c) => x.set(channels[c], have))
      have += m; n += m
      while (t + half <= n) transform()
    },
    // all of it come: the last leaf short; the frames over its end, the last column
    end() {
      leaves.end()
      while (t - half < n && Math.floor(t / hop) < Math.ceil(n / hop)) transform()
      if (n) column()
    },
    // what has come since `from` ({ leaves, columns } counted as count() gives them): each channel's
    since: (from = { leaves: 0, columns: 0 }) => ({ leaves: leaves.from(from.leaves), spectra: { size, hop, at: from.columns, levels: levels.from(from.columns * bins) } }),
    count: () => ({ leaves: leaves.count, columns: levels.length / bins })
  }
}
// A loop over a stream's blocks giving way to whatever the page asks (a newer run, Stop) every 20 ms of work: the blocks
// come as promises already settled, and without a task between them the worker hears nothing till the loop ends
const turns = () => pacer(20)
// A sound's picture, read through
async function pictureOf(sound) {
  const p = pictured(sound.channels, sound.sampleRate, sound.length), turn = turns()
  for await (const block of sound.stream()) { p.push(block); await turn() }
  p.end()
  return p.since()
}
// What the page gets of a sound as it comes, `event` its pieces: its samples; or, where it draws peaks and the sound grows
// past the `peaks` channel samples it holds (by `total()`, where known, or what has come), its picture: all of it so
// far, then each piece's, `long` with each. `fields()`: what goes with each piece
function feed(id, event, peaks, total, fields = () => ({})) {
  let p = null, long = false, sent = { leaves: 0, columns: 0 }, posted = 0, later = 0
  // a picture's new part every 50 ms at most, the rest after: a file decoding hundreds of times faster than it plays
  // made thousands a second, each a redraw for the page
  const soon = () => { if (performance.now() - posted >= 50) return picture(); later ||= setTimeout(() => { later = 0; picture() }, 50) }
  const picture = () => {
    clearTimeout(later); later = 0; posted = performance.now()
    const got = p.since(sent), at = sent.leaves * LEAF
    sent = p.count()
    if (!got.leaves[0].length && !got.spectra.levels[0].length) return
    post({ id, event, at, peaks: got.leaves, spectra: got.spectra, long, ...fields() }, [...got.leaves, ...got.spectra.levels].map(c => c.buffer))
  }
  return {
    get long() { return long },
    get picture() { return p?.since() ?? null },
    send(at, channels) {
      if (peaks) (p ??= pictured(channels.length, fields().sampleRate || 48000, Math.max(total() ?? 0, at + channels[0].length))).push(channels)
      if (!long && peaks && Math.max(total() ?? 0, at + channels[0].length) * channels.length > peaks) long = true
      if (!long) return post({ id, event, at, channels, ...fields() }, channels.map(c => c.buffer))
      soon()
    },
    end() {
      if (!p) return
      p.end()
      if (long) picture()
    }
  }
}

const AsyncFunction = (async () => {}).constructor
const LOOP_LIMIT = 5000
// The longest output the page holds as samples (it keeps a few copies): 30 channel-minutes at 48 kHz.
const PREVIEW_LIMIT = 30 * 60 * 48000

const files = new Map()        // virtual file name → Blob, or { channels, sampleRate } for generated audio
const sources = new Map()      // name → its instance, arriving or arrived; never edited: every run edits a clone
const outputs = new Map()      // run id → its output as it streams: { tab, instance, tape, sound, length, sampleRate, done, … }; each tab's last kept
let run = null                 // the script running now: { created, saves }
const newest = new Map()       // tab → the run whose output streams there: its older streams stop, other tabs' go on
const stopped = new Map()      // tab → the page's Stop there: the runs it asked for before it make no output (stop)
// whether run `r`'s output is its tab's newest, streaming; whether none streams but those whole
const live = r => newest.get(r.tab) === r.id
const quiet = () => ![...outputs.values()].some(o => !o.done)

// Script calls that reach outside the page become editor actions: save() marks an export for the Export button,
// play() is the page's transport, record() is the page's Record button.
audio.fn.save = function (target, opts) { run?.saves.push({ instance: this, name: String(target ?? ''), opts }); return Promise.resolve(this) }
audio.fn.play = function () { return this }
audio.fn.record = function () { throw new Error('Record with the Record button; a script cannot open the microphone.') }

const isAudio = value => value != null && typeof value === 'object' && typeof value.read === 'function' && Array.isArray(value.edits)
// a source by its address: a URL, or a path from the site's root, as a page names its own files (a page on that site
// embedding the editor, its sound beside it)
const address = name => /^(https?|data|blob):/.test(name) ? name : /^\/(?!\/)/.test(name) ? new URL(name, location.origin).href : null
const load = name => {
  const file = files.get(name)
  if (file && !(file instanceof Blob)) return audio.from(file.channels, { sampleRate: file.sampleRate, ...KEEP })
  if (file || address(name)) return audio(file || address(name), KEEP)
  // a file the page never had, or lost with a reload: the page asks for it by name
  throw Object.assign(new Error(`${name} is not open here: open it, or drop it on the page`), { missing: name })
}
// A source opens once, the first time a script names it, and decodes while scripts run on it. One that won't decode
// is let go, so the next run tries again.
function open(name) {
  if (sources.has(name)) return sources.get(name)
  const a = load(name)
  sources.set(name, a)
  known.add(a)
  a.ready.catch(() => { if (sources.get(name) === a) sources.delete(name) })
  return a
}
const forget = name => { sources.get(name)?.dispose(); sources.delete(name) }
// What a failed source says: which file, and why
const opening = (name, error) => error.missing ? error : new Error(`Could not open ${name}: ${error.message}`)

// `audio` as scripts see it: a named source opens from the page's files, and each run edits its own copy, which knows
// the source it was copied from (rootOf); every instance made goes to `track`, to be let go with what made it
function scoped(track) {
  const api = new Proxy(function audio_(source, opts) {
    if (typeof source === 'string' && !opts) return track(open(source).clone())
    if (Array.isArray(source) && source.some(s => typeof s === 'string')) return track(audio(source.map(s => typeof s === 'string' ? api(s) : s), opts))
    return track(audio(source, opts))
  }, {
    get: (target, key) => key === 'from' ? (...args) => track(typeof args[0] === 'number' ? silent(...args) : audio.from(...args)) : audio[key]
  })
  return api
}
// Silence, audio.from(seconds): a source of its own, the same each run, as a file is, so what is made from it is kept by
// its edits (keysOf): a track made empty and recorded into is not made again each time another is edited
const silences = new Map()
function silent(seconds, opts) {
  const key = JSON.stringify([seconds, opts ?? {}])
  if (!silences.has(key)) { silences.set(key, audio.from(seconds, opts)); known.add(silences.get(key)) }
  return silences.get(key).clone()
}
const api = scoped(a => (run?.created.push(a), a))
// A copy a script makes of a sound (`take.clone()`, the sound tracks copy, their shared steps in it) knows the source
// that sound was copied from (rootOf), so it is kept by its edits as that sound is (keysOf): a track split from another
// starts from what is kept of the one it was. One made while its sound's run runs goes with that run; its edits made by
// the calls that made those it copies (sites)
const cloning = audio.fn.clone
audio.fn.clone = function () {
  const b = cloning.call(this)
  if (run?.created.includes(this)) run.created.push(b)
  this.edits.forEach((e, i) => { if (sites.has(e)) sites.set(b.edits[i], sites.get(e)) })
  return b
}

// A value as the console prints it.
function inspect(value, depth = 0) {
  if (typeof value === 'string') return depth ? JSON.stringify(value) : value
  if (typeof value === 'number') return Object.is(value, -0) ? '0' : String(+value.toPrecision(12))
  if (value == null || typeof value !== 'object') return typeof value === 'function' ? `ƒ ${value.name || '(anonymous)'}` : String(value)
  if (isAudio(value)) return `audio ${value.duration.toFixed(3)} s, ${value.channels} ch, ${value.sampleRate} Hz`
  if (ArrayBuffer.isView(value)) return `${value.constructor.name}(${value.length}) [${[...value.slice(0, 8)].map(v => inspect(v, 1)).join(', ')}${value.length > 8 ? ', …' : ''}]`
  if (depth > 2) return Array.isArray(value) ? '[…]' : '{…}'
  if (Array.isArray(value)) return `[${value.slice(0, 20).map(v => inspect(v, depth + 1)).join(', ')}${value.length > 20 ? `, … ${value.length - 20} more` : ''}]`
  if (value instanceof Map) return `Map(${value.size}) {${[...value].slice(0, 10).map(([k, v]) => `${inspect(k, depth + 1)} => ${inspect(v, depth + 1)}`).join(', ')}}`
  if (value instanceof Error) return `${value.name}: ${value.message}`
  return `{ ${Object.entries(value).slice(0, 20).map(([k, v]) => `${k}: ${inspect(v, depth + 1)}`).join(', ')} }`
}

// Where in the script something happened: the line and column of the first frame in the script's own source a stack
// names, or null
let lineOffset = 0
try { new AsyncFunction('throw new Error()\n//# sourceURL=script-probe.js')().catch(e => { lineOffset = +(e.stack?.match(/script-probe\.js:(\d+)/)?.[1] ?? 1) - 1 }) } catch {}
const placeIn = stack => { const at = stack?.match(/(?<![\w\/.-])script\.js:(\d+):(\d+)/); return at && { line: +at[1] - lineOffset, column: +at[2] } }
// What the page gets of an error: its words; where in the script it happened, its own first frame there, or `at`, the
// call that made the step that raised it as the chain rendered (rendering); the op that raised it (core.js blame); a
// file the page never had
const failure = (error, at = placeIn(error?.stack)) => ({ message: error?.message ?? String(error), name: error?.name, ...(error?.missing ? { missing: error.missing } : typeof error?.op === 'string' && { op: error.op }), ...at })
// Each edit a script makes, by where in it the call that made it is (placeIn, of the stack the edit is pushed on), a
// copy's by its original's (clone): an error the edit raises as the chain renders, after the script has run (core.js
// blame), is said at that call, as one it throws as it is called is
const sites = new WeakMap()    // an edit → { line, column }
const pushing = audio.fn.run
audio.fn.run = function (...edits) {
  const from = this.edits.length, at = run && placeIn(new Error().stack), out = pushing.apply(this, edits)
  if (at) for (const e of this.edits.slice(from)) sites.set(e, at)
  return out
}
const sitesOf = a => a.edits.map(e => sites.get(e) ?? null)

// The script's last expression comes back boxed (code.js prepare), so a sound still arriving, which is thenable,
// is not waited out: its output streams instead. A script with tracks returns them by name (`tracks`), and its master
// ({ name, value }: the tracks' sum through steps of its own) where it has one
class Out { constructor(value, tracks = false, master = null) { this.value = value; this.tracks = tracks; this.master = master } }
const out = (value, tracks, master) => new Out(value, tracks, master)

// Runs a script, the page's tab `tab`'s: the reply says what it printed and whether it made a sound; the sound then
// streams (render). Each tab's last output stays, for the page to show again as it was, measure and export, nothing run
// again; each tab's newest run streams, those of the others going on beside it, a tab left while it renders still
// rendering.
async function execute({ id, code, names = [], tab = null, peaks = 0, preview = false, muted = [] }) {
  const logs = [], log = level => (...args) => logs.push({ level, text: args.map(a => inspect(a)).join(' ') })
  const console = { log: log('log'), info: log('log'), debug: log('log'), warn: log('warn'), error: log('error'), table: log('log') }
  run = { created: [], saves: [] }
  try {
    for (const name of names) open(name)
    const started = performance.now()
    const guard = () => { if (performance.now() - started > LOOP_LIMIT) throw new RangeError(`A loop ran for ${LOOP_LIMIT / 1000} s; stopped it.`) }
    // Scripts see `audio`, `console` (to the page's console) and `files`, the names of the open files.
    let value = await new AsyncFunction('audio', 'console', 'files', '__loop', '__out', code + '\n//# sourceURL=script.js')(api, console, [...files.keys()], guard, out), layers = null
    // tracks, each a sound by its name; one alone is the output as any value is
    if (value instanceof Out) {
      const sounds = value.tracks ? Object.entries(value.value).filter(([, a]) => isAudio(a)) : []
      if (sounds.length > 1) layers = sounds.map(([name, instance]) => ({ name, instance, sites: sitesOf(instance) }))
      if (layers && isAudio(value.master?.value)) layers.push({ name: value.master.name, instance: value.master.value, master: true, sites: sitesOf(value.master.value) })
      value = layers ? undefined : value.tracks ? sounds[0]?.[1] : value.value
    }
    if (value && typeof value.then === 'function' && !isAudio(value)) value = await value
    // The output is the script's value, or else the last audio it made (an analysis shows what it measured); with
    // tracks, their mix (mixTracks)
    const output = layers ? layers[0].instance : isAudio(value) ? value : run.created.findLast(a => !a._?.disposed) ?? null
    const result = { logs, saves: run.saves.map(s => s.name), output: !!output, ...layers && { tracks: layers.map(t => t.name) } }
    if (!isAudio(value) && value !== undefined) result.value = inspect(value)
    if (id < (stopped.get(tab) ?? 0)) throw new Error('Stopped.')
    // this run's output is the one that streams now in its tab; an older one of its tab still streaming stops, paused
    // where it was (pause)
    newest.set(tab, id)
    for (const r of outputs.values()) if (!r.done && r.tab === tab) pause(r)
    // a model's pass still running for what its tab no longer takes (a step turned off, taken away, set otherwise): the
    // worker replaced (orphaned)
    if (orphaned(layers ? layers.map(t => t.instance) : output ? [output] : [], tab)) post({ id, event: 'held' })
    if (!output) { for (const r of outputs.values()) if (r.tab === tab) drop(r); dispose(run.created); return result }
    // (`sites`: where in this script the call that made each of its output's edits is, read now: a paused run taken up
    // in its place, adopt, brings the same edits, made by an older script whose lines may stand elsewhere)
    const record = { id, tab, peaks, preview, instance: output, written: output.edits.slice(), tracks: layers, muted: new Set(muted), created: run.created, saves: run.saves, names, sites: layers ? null : sitesOf(output), tape: null, sound: null, length: 0, sampleRate: 0, done: false }
    record.finished = new Promise(resolve => { record.finish = resolve })
    // a mix is kept as its tracks are, each by its own edits
    record.keys = layers ? Object.assign([], { marked: true }) : keysOf(output, sourceId)
    // the same chain paused before it had all of its output (a step turned off and on again as it renders): it goes on
    if (keyed(record) && paused.has(record.keys.at(-1))) adopt(record, paused.get(record.keys.at(-1)))
    record.based = layers || record.blocks ? null : await based(record)
    if (record.based?.instance) record.created.push(record.based.instance)
    record.content = layers ? null : contentOf(code, names)
    outputs.set(id, record)
    render(record)
    return result
  } catch (error) {
    dispose(run.created)
    return { logs, error: failure(error) }
  } finally { run = null }
}
// Instances a run made, but for those in `keep`
function dispose(created, keep) {
  for (const a of created || []) if (a !== keep && !a._?.disposed) a.dispose?.()
}
// An output the page no longer needs: its instances go, and whoever waits for it hears it is gone
function drop(r) {
  outputs.delete(r.id)
  dispose(r.created)
  if (!r.done) r.tape?.dispose()
  r.finish(null)
}

// ── Runs paused ───────────────────────────────────────────────
// A run another takes the place of before it has all its output (an edit added, a step turned off, while it renders) is
// paused, not let go: its stream held where it was, what it made kept (its tape stopped once its stream gives no more:
// a tape still filling reads back only once it is). Asked for again (the step turned back on), it goes on from there,
// what it made shown at once: the same samples as had it never paused. Not asked, it does nothing: what is turned off
// costs nothing. The newest PAUSED kept
const PAUSED = 2
const paused = new Map()       // key → run
function pause(r) {
  if (!r.blocks || !keyed(r)) return drop(r)
  outputs.delete(r.id)
  r.finish(null)
  r.paused = true
  // its stream all given already, its figures still being read: what it made is all of it
  if (r.sound) { r.made = r.sound; r.tape = null }
  const key = r.keys.at(-1)
  unpause(key)
  paused.set(key, r)
  for (const k of [...paused.keys()].slice(0, -PAUSED)) unpause(k)
}
function unpause(key) {
  const r = paused.get(key)
  if (!r) return
  paused.delete(key)
  r.paused = false
  r.blocks.return?.()
  dispose(r.created)
  r.tape?.dispose()
  r.made?.dispose()
}
// what a paused run made, its tape stopped; and taken up again: a tape anew, what it made on it first, sent on as it goes
// (`send`, where it is shown); only for a run that made something (a run paused before its first block has no tape, and
// makes one at that block, keep()), so its rate and width are what it made's, a rendered sound's, never asked of the
// chain, whose width is not known before its ops have loaded
function stopTape(r) { if (r.tape) { r.made = r.tape.stop(); r.tape = null } }
async function retape(r, send = () => {}) {
  const made = r.made
  r.made = null
  r.tape = tape(made.sampleRate, made.channels)
  await relay(made.stream(), () => true, (at, channels) => { r.tape.push(channels); send(at, channels) }, () => made.sampleRate)
  made.dispose()
}
// a new run of a paused one's chain takes its place: its stream and what made it, its tape once it lets go of the stream
// (render); its own instances go
function adopt(record, r) {
  paused.delete(record.keys.at(-1))
  dispose(record.created)
  Object.assign(record, { instance: r.instance, created: r.created, blocks: r.blocks, from: r })
}
// ── Renders kept ──────────────────────────────────────────────
// What a chain made, kept by what made it (checkpoint.js keysOf): the source it opens, the marks its script put, its edits
// up to a step. A run that starts as one kept renders only what follows it, on its samples (based, the library's
// recall): an edit added at the end, a step turned off or on, a card chosen, a tab shown again; what that leaves as it
// was passes through block by block, only what it changes is processed (a ranged op copies the rest). The steps of each
// output are kept too, once it has come and nothing else runs (checkpoints), so a step changed renders from the one
// before it. Kept here up to KEPT bytes (128 MB of float32: the sound edited and a few of its steps, a 5 minute stereo
// song's output whole), the least lately used let go first, the one just kept never (audio.store, in memory); each output
// also in the browser's own file system by its script and the files it opens (renders), so a reload, or a tab shown for
// the first time since, shows it at once. Anything the edits can't say is the same (a function, samples made in the
// script) is kept no further than the step before it.
const KEPT = 2 ** 27
const kept = audio.store({ max: KEPT })    // key → its sound, and as its meta the entry: { sound, sampleRate, markers, regions, figures, … }
const renders = audio.store('audio-editor-renders', { max: navigator.storage.estimate().then(({ quota }) => Math.max(2 ** 31, (quota || 0) / 4)).catch(() => 2 ** 31) })
const size = e => e.sound.length * e.sound.channels
const store = (key, e) => kept.set(key, e.sound, e)
const entry = async key => (await kept.open(key))?.meta ?? null
// The sounds a run's output is kept by: the files the scripts open, and the silences they make (silent); a sound the
// script made from nothing is none of them
const known = new WeakSet()
const sourceId = root => known.has(root) ? idOf(root) : null
// A run's start: its whole output kept ({ hit }), else the longest of its starts kept with the steps after it on its
// samples ({ at, instance }); null, none
async function based(r) {
  const n = r.written.length, hit = keyed(r) && await entry(r.keys[n])
  if (hit) return { hit }
  return recalled(r.instance)
}
// The library's recall (checkpoint.js), its sound not given by the promise itself: one with an edit still to land (a
// recipe after the start kept) is thenable, and given so it would land then and there, planned before its run is the
// page's to hear of and before what lands in it is watched (watch). { at: how many of `a`'s edits the start holds,
// instance: the sound, those after it on it }, or null
async function recalled(a) {
  const keys = keysOf(a, sourceId), n = a.edits.length
  for (let k = Math.min(keys.length - 1, n); k >= 0 && !(keys.marked && k < n); k--) {
    const got = await kept.open(keys[k])
    if (!got) continue
    try { return { at: k, instance: onto(got, a.edits.slice(k)) } } catch {}
  }
  return null
}
// A sound kept, with `edits` after it
const from = (e, edits) => onto({ sound: e.sound, meta: e }, edits)
// An output's name in the browser's files: the build, the script, the files it opens, each by its name and size (a
// sound made here as the WAV it is kept as, 32-bit float); one it reads from elsewhere (a web address), which may change
// there, nothing kept
const build = fetch(import.meta.url).then(r => r.text()).then(digest).catch(() => null)
const sizeOfFile = n => { const f = files.get(n); return f instanceof Blob ? f.size : f?.channels ? 44 + f.channels.length * f.channels[0].length * 4 : null }
async function contentOf(code, names) {
  const sizes = names.map(sizeOfFile)
  const b = await build
  return b && !sizes.includes(null) ? digest(JSON.stringify([b, code, names, sizes])) : null
}
// A source as the browser's files know it, by its name and size; null for one opened from no file of the page's
const fileOf = root => { const name = [...sources].find(([, s]) => s === root)?.[0], size = name == null ? null : sizeOfFile(name); return size == null ? null : `${name}:${size}` }
// A sound's name in the browser's files, as an output's (contentOf), by what makes it alone: the build, the files it
// reads by their names and sizes, its marks and its edits (keysOf); null where one of them can't be said. A track's: what
// another track changes, or the script around it, leaves it found
async function soundContent(a) {
  const keys = keysOf(a, fileOf), b = await build
  return b && keys.length === a.edits.length + 1 ? digest(JSON.stringify([b, keys.at(-1)])) : null
}
async function digest(text) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map(x => x.toString(16).padStart(2, '0')).join('')
}

const post = (message, transfer = []) => self.postMessage(message, transfer)

// A run's output to the page as it renders, in pieces of about a tenth of a second, then its figures; one kept, at once,
// a few seconds a piece. While the files it opens are still arriving and it has nothing of its own yet, the first of them
// streams as it decodes. What it does is said as it does it: the steps it applies, and a step reading its input whole
// first (a model's run over it) by its own name while it does (announce)
async function render(r) {
  // the run's reply goes first
  await new Promise(resolve => setTimeout(resolve))
  const alive = () => live(r)
  if (r.tracks) return mixTracks(r, alive)
  let hit = r.based?.hit ?? null
  const content = await r.content
  if (!hit && content && alive()) {
    hit = await unshelve(content)
    if (hit && keyed(r)) store(r.keys.at(-1), hit)
  }
  if (!alive()) return
  if (hit) return replay(r, hit)
  // a run paused, taken up again: what it made so far, once its stream has given what it had when it paused; the sound
  // its stream renders (streamed, below)
  if (r.from) { await r.from.going?.catch(() => {}); Object.assign(r, { made: r.from.made, length: r.from.length, sampleRate: r.from.sampleRate, streamed: r.from.streamed }); r.from = null }
  const patched = r.blocks ? null : await fragment(r)
  if (!alive()) return
  if (patched) {
    if (keyed(r)) store(r.keys.at(-1), patched)
    shelve(content, patched)
    return replay(r, patched)
  }
  // the file it opens, to the page as it decodes; one decoded already, where the page has nothing of it to show
  // (`preview`) and the output waits for a step reading its input whole (prepare), at once, before that step holds the
  // worker: the page shows it, dim, while the output is made
  const a = r.based?.instance ?? r.instance
  // (one taken up again is watched already, what landed in it then counted)
  if (!inputs.has(a)) watch(a, r.keys.slice(r.based?.at ?? 0))
  owners.set(a, r)
  // the sound its stream renders, holding the output's edits from the `at`-th on
  r.streamed ??= { a, at: r.based?.at ?? 0 }
  // a registry plugin's op first loaded, as rendering would load it: what it is (its prepare) known before
  for (const [type] of a.edits) if (!audio.op(type) && audio.plugins?.[type]) await audio.use(type).catch(() => {})
  if (!alive()) return
  const whole = a.edits.some(reads)
  const name = !r.length && r.names.find(n => sources.has(n) && (!sources.get(n).decoded || r.preview && whole))
  let first = false
  if (name) { const shown = arriving(r.id, name, () => alive() && !first, r.peaks); if (sources.get(name).decoded) await shown; if (!alive()) return }
  post({ id: r.id, event: 'doing', steps: stepsOf(a.edits) })
  announce(a)
  const out = feed(r.id, 'chunk', r.peaks, () => expect(r).total, () => ({ sampleRate: r.sampleRate, ...expect(r) }))
  try {
    // a run paused and taken up again: what it made, at once
    if (r.made) await retape(r, (at, channels) => { first = true; if (alive()) out.send(at, channels) })
    // its stream held on it, so another run taking its place pauses it where it is (pause): what it made then kept
    r.blocks ??= a.stream()[Symbol.asyncIterator]()
    await (r.going = relay(r.blocks, alive, (at, channels) => {
      first = true
      keep(r, at, channels)
      if (alive()) out.send(at, channels)
    }, () => r.instance.sampleRate, true).finally(() => { if (r.paused) stopTape(r) }))
    if (!alive()) return
    out.end()
    r.sampleRate ||= r.instance.sampleRate
    // no block came: as wide as the sound that streamed, its ops loaded above (the run's whole chain, r.instance, may
    // hold one from a recalled start that never loaded in this worker, its width not known)
    r.sound = (r.tape ??= tape(r.sampleRate, a.channels)).stop()
    const figures = await figuresOf(r.sound), end = r.length / r.sampleRate
    if (!alive()) return
    // its markers and its ranges (mark()), where its edits put them
    const markers = a.markers.filter(m => m.time <= end).map(({ time, label }) => ({ time, label }))
    const regions = a.regions.filter(g => g.at < end).map(({ at, duration, label }) => ({ at, duration: Math.min(duration, end - at), label }))
    const e = { sound: r.sound, picture: out.picture, sampleRate: r.sampleRate, markers, regions, figures, bitDepth: r.instance.bitDepth ?? null }
    if (keyed(r)) store(r.keys.at(-1), e)
    shelve(content, e)
    finish(r, e)
  } catch (error) {
    if (!alive()) return
    post({ id: r.id, event: 'error', error: rendering(r, error, r.sites[culprit(error, r.streamed)]) })
    drop(r)
  }
}
// The step of a sound the script made (its output, a track), as written, an error raised as `s.a` rendered is. The
// engine says which edit raised it as it loaded, planned, prepared or rendered (core.js blame: `edit`, its index in
// s.a's edits, `op` its name), and s.a holds the script's edits from the `s.at`-th on (recall: what comes before them
// kept), so it is the s.at-th and the one written that this edit stands for (writtenAt); taken only where that edit has
// that name in s.a, and is the one written or landed from it (a recipe's own edit: the recipe), never on the index
// alone, as an error two sounds share carries the last one's index and an inner sound's may stay on it. -1 for none
function culprit(e, s) {
  if (!Number.isInteger(e?.edit) || s?.a.edits[e.edit]?.[0] !== e.op) return -1
  const read = inputs.get(s.a), j = writtenAt(s.a, e.edit)
  return j >= 0 && (read.written[j][0] === e.op || read.spans[j] !== 1) ? s.at + j : -1
}
// What the page gets of an error rendering run `r`'s output: a file that did not open said as that (opening), never as
// a step; else said at `site`, the call that made the step that raised it (culprit), where there is one, so the page
// skips that step as it skips one that throws as it is called (editor/run.js skip)
function rendering(r, error, site) {
  const failed = r.names.find(n => !sources.has(n))
  if (failed || error?.missing) return failure(failed ? opening(failed, error) : error)
  return site ? failure(error, site) : failure(error)
}
// An error raised as made() rendered a sound the script made (a track, a stage): where it rendered, { a, at } as
// streamed has it, and `of`, that sound
const raised = new WeakMap()
// Tracks (code.js tracks): each made as an output is, from what is kept of it (made: a track edited renders alone, the
// others are kept, here and in the browser's files, so a reload makes none of them again), then summed from their
// starts into the output, but those the page mutes (`muted`, by name): as long
// as the longest, at the first's rate (another resampled to it), as many channels as the widest has (a narrower one's in
// turn across them, as mix() spreads a mono sound), muted or not; with a master, the output is the master's (a lane of its own, the last), made as the script says. The page gets each track's own picture first (`tracks`: its channels averaged, its length, its pauses), then
// the mix as any output comes, the tracks' markers on it, each with its track's name; past the channel samples the page holds, the mix's and the
// tracks' pictures (long), their samples where it zooms in (samples)
async function mixTracks(r, alive) {
  try {
    for (const t of r.tracks) {
      if (!alive()) return
      post({ id: r.id, event: 'doing', steps: stepsOf(t.instance.edits) })
      // its file whole first: a track is made whole, its rate and channels known
      await t.instance.ready
      if (!alive()) return
      // (whether it is kept by its key, by its edits as written: said before what lands in it as it is made)
      const keys = keysOf(t.instance, sourceId), key = keys.length === t.instance.edits.length + 1 ? keys.at(-1) : null, e = await made(t.instance, keys, alive, r, true)
      if (!e) return
      Object.assign(t, e, { made: e, key })
      // one not kept (a sound made in the script) goes with the run
      if (!t.key) r.created.push(e.sound)
    }
    // a track at another rate resampled to the first's, once for what is kept of it (a take recorded at the device's
    // rate under a file's: each edit of another track once resampled it all again)
    const rate = r.tracks[0].sampleRate
    for (const t of r.tracks) if (t.sampleRate !== rate) {
      const rates = t.made.rates ??= new Map()
      let sound = rates.get(rate)
      if (!sound) {
        const a = t.sound.clone().resample(rate)
        try { sound = await collect(a, alive) } finally { a.dispose?.() }
        if (!sound) return
        if (t.key && await kept.has(t.key)) rates.set(rate, sound)
        else r.created.push(sound)
      }
      t.sound = sound
      t.sampleRate = rate
    }
    // the mix: the master's, or the tracks' but those muted (mixOf), rendered a block at a time onto a tape: nothing held
    // whole
    const n = Math.max(...r.tracks.map(t => t.sound.length)), mastered = r.tracks.find(t => t.master)
    const k = (mastered ?? r.tracks.reduce((p, q) => q.sound.channels > p.sound.channels ? q : p)).sound.channels
    let sound = mastered?.sound
    if (!mastered) {
      const m = mixOf(r.tracks, t => !r.muted?.has(t.name))
      sound = await collect(m, alive)
      m.dispose?.()
      if (!sound) return
      r.created.push(sound)
    }
    // each track's own picture (laneOf), its pauses: where the page holds the mix's and the tracks' pictures alone
    // (`long`: more channel samples than it holds), made once for what is kept, so a track not edited costs nothing
    // again (sent as a copy); its samples each time, as they cost little to make and much to keep
    r.long = !!r.peaks && n * (k + r.tracks.length) > r.peaks
    const lanes = []
    for (const t of r.tracks) {
      const pictures = t.made.pictures ??= new Map(), key = `${rate} ${n}`
      let lane = r.long ? pictures.get(key) : null
      if (!lane) { lane = await laneOf(t.sound, rate, r.long && n, alive); if (!lane) return; if (r.long) pictures.set(key, lane) }
      t.made.silences ??= await gaps(t.sound, PAUSE)
      const own = { name: t.name, length: t.sound.length, channels: t.sound.channels, silences: t.made.silences }
      lanes.push(lane.mono ? { ...own, mono: lane.mono } : { ...own, leaves: lane.leaves.slice(), spectra: { ...lane.spectra, levels: lane.spectra.levels.slice() } })
    }
    if (!alive()) return
    post({ id: r.id, event: 'tracks', sampleRate: rate, tracks: lanes }, lanes.flatMap(l => l.mono ? [l.mono.buffer] : [l.leaves.buffer, l.spectra.levels.buffer]))
    const at = (p, q) => p.time - q.time
    r.instance = sound
    const depths = r.tracks.map(t => t.instance.bitDepth).filter(Boolean)
    // a master's markers but those it copies from the track it starts from
    const own = t => !t.master ? t.markers : t.markers.filter(m => !r.tracks.some(u => !u.master && u.markers.some(v => v.time === m.time && v.label === m.label)))
    replay(r, { sound, sampleRate: rate, markers: r.tracks.flatMap(t => own(t).map(m => ({ ...m, track: t.name }))).sort(at), regions: r.tracks.filter(t => !t.master).flatMap(t => t.regions.map(g => ({ ...g, track: t.name }))).sort((p, q) => p.at - q.at), bitDepth: depths.length ? Math.max(...depths) : null })
  } catch (error) {
    if (!alive()) return
    // one a track's own steps raised: which track, and the call that made the step
    const s = raised.get(error), t = s && r.tracks.find(t => t.instance === s.of)
    post({ id: r.id, event: 'error', error: { ...rendering(r, error, t?.sites[culprit(error, s)]), ...t && { track: t.name } } })
    drop(r)
  }
}
// Tracks' sum (made, at one rate), as an instance made as it is read: the widest, silenced where it is not `heard`,
// padded with silence to the longest's end, the others heard mixed in (the library's mix(), a narrower one's channels in
// turn across the wider's)
function mixOf(tracks, heard) {
  const n = Math.max(...tracks.map(t => t.sound.length)), wide = tracks.reduce((p, q) => q.sound.channels > p.sound.channels ? q : p), m = wide.sound.clone()
  if (!heard(wide)) m.gain(-Infinity)
  if (n > m.length) m.pad(0, (n - m.length) / wide.sampleRate)
  for (const t of tracks) if (t !== wide && heard(t)) m.mix(t.sound)
  return m
}
// A track's lane as the page draws it, its channels averaged: its samples ({ mono }); or, `n` given (the page holds
// pictures alone), its leaves and spectra as long as the mix, silence after its end. Null once `alive()` says to stop
async function laneOf(sound, rate, n, alive) {
  const len = sound.length, p = n ? pictured(1, rate, n) : null, mono = p ? null : new Float32Array(len)
  let at = 0
  const turn = turns()
  for await (const block of sound.stream()) {
    await turn()
    if (!alive()) return null
    const x = new Float32Array(Math.min(block[0].length, len - at))
    for (const c of block) for (let i = 0; i < x.length; i++) x[i] += c[i] / block.length
    p ? p.push([x]) : mono.set(x, at)
    at += x.length
  }
  if (!p) return { mono }
  for (let i = at; i < n; i += 65536) p.push([new Float32Array(Math.min(65536, n - i))])
  p.end()
  const { leaves, spectra } = p.since()
  return { leaves: leaves[0], spectra: { size: spectra.size, hop: spectra.hop, levels: spectra.levels[0] } }
}
// Whether a run's every edit has a key: its whole output can be kept. Its edits as the script wrote them (`written`):
// its keys, the script's lines (sites) and its steps are counted by those, whatever lands in its sound as it renders
const keyed = r => r.keys.length === r.written.length + 1
// An output kept past a reload, by what made it (contentOf), once nothing else is being made: its sound, the rest of its
// entry as its meta (its picture's arrays as bytes); and found again, a sound over the file's pages
function shelve(content, e) {
  if (!content) return
  const { sound, ...meta } = e
  renders.set(content, sound, meta).catch(() => {})
}
async function unshelve(content) {
  const got = await renders.open(content, { budget: KEEP.budget })
  return got?.meta?.sampleRate ? { ...got.meta, sound: got.sound } : null
}
// A kept output to the page at once: ten seconds a piece, or its picture where it is longer than the page holds
async function replay(r, e) {
  const n = e.sound.length, rate = e.sampleRate, piece = 10 * rate
  Object.assign(r, { sound: e.sound, length: n, sampleRate: rate })
  if (r.peaks && (r.long || n * e.sound.channels > r.peaks)) {
    const p = await (e.picture ??= pictureOf(e.sound))
    if (!live(r)) return
    post({ id: r.id, event: 'chunk', at: 0, peaks: p.leaves.map(c => c.slice()), spectra: { ...p.spectra, levels: p.spectra.levels.map(c => c.slice()) }, long: true, sampleRate: rate, total: n })
  }
  else for (let at = 0; at < n; at += piece) {
    const channels = await e.sound.read({ at: at / rate, duration: Math.min(piece, n - at) / rate })
    if (!live(r)) return
    post({ id: r.id, event: 'chunk', at, channels, sampleRate: rate, total: n }, channels.map(c => c.buffer))
  }
  // a step kept has no figures yet: read now, kept with it
  e.figures ??= await figuresOf(e.sound)
  if (live(r)) finish(r, e)
}
// An output whole: the tab's, its others let go, its figures and markers to the page in one list in time order (a range
// with its duration); then, nothing else running, its steps kept
function finish(r, e) {
  r.done = true
  r.stats = e.figures.stats
  r.markers = e.markers
  r.regions = e.regions
  for (const o of outputs.values()) if (o !== r && o.tab === r.tab) drop(o)
  const markers = [...e.markers, ...e.regions.map(({ at, ...g }) => ({ time: at, ...g }))].sort((p, q) => p.time - q.time)
  post({ id: r.id, event: 'done', long: !!r.peaks && (!!r.long || r.length * r.sound.channels > r.peaks), duration: r.length / r.sampleRate, sampleRate: r.sampleRate, channels: r.sound.channels, stats: e.figures.stats, segments: e.figures.segments, markers, clips: e.figures.clips, bitDepth: e.bitDepth ?? r.instance.bitDepth ?? null })
  r.finish(r)
  // nothing else running: the steps of this one are kept
  checkpoint(r)
}
// An output's figures: its peak, RMS and loudness; where it clips, the blocks with a sample at full scale or past it
// (stat('clipping')), runs of them as [from, to] s; its pauses
async function figuresOf(sound) {
  const [peak, rms, loudness, clipped] = sound.length ? await sound.stat(['db', 'rms', 'loudness', 'clipping']) : [-Infinity, 0, -Infinity, []]
  const block = audio.BLOCK_SIZE / sound.sampleRate, clips = []
  for (const t of clipped) clips.at(-1)?.[1] >= t - 1e-9 ? clips.at(-1)[1] = t + block : clips.push([t, t + block])
  return { stats: { peak, rms, loudness }, segments: { silences: await gaps(sound, PAUSE) }, clips }
}
// The steps of an output kept while nothing else runs, each rendered from the one before it: those that took long (CHEAP
// ms and more since the last one kept) and the one before the last edit, so a step changed, turned off or chosen renders
// from just before it. A step rendering its input whole (a stretch, a plugin over all of it) runs at once, the worker
// held till it ends, nothing heard meanwhile, not even a newer run: it is not made again here, but taken from what the
// output's render made of it (rendered), or the steps from it on are not kept. None for a script with marks of its own
// (a mark after a step would be lost on what came before it). Another tab's output rendering, it waits for it, and a
// step it was making when that began it makes again after; a newer run of its own tab ends it
const CHEAP = 50
async function checkpoint(r) {
  const keys = r.keys, edits = r.written, n = Math.min(keys.length, edits.length)
  const own = () => live(r) && outputs.has(r.id), idle = () => own() && quiet()
  if (keys.marked) return
  let last = null, at = 0, cost = 0
  for (let k = 1; k < n; k++) {
    do await new Promise(resolve => setTimeout(resolve, quiet() ? 0 : 50)); while (own() && !quiet())
    if (!own()) return
    const known = await entry(keys[k])
    if (known) { last = known; at = k; cost = 0; continue }
    if (audio.op(edits[k - 1][0])?.whole) {
      const e = rendered(r, k)
      if (!e) return
      store(keys[k], e); last = e; at = k; cost = 0
      continue
    }
    // from the last step made, else (a paste whose copy came before it) from the source: the edits as the output's
    // render landed them (a recipe the group it planned), so nothing is planned again here; a step whose edits are
    // still to land where nothing rendered them (before a start kept) is passed by
    const steps = between(r, at, k)
    let a = null, base = at
    try { a = last && steps ? from(last, steps) : null } catch {}
    if (!a) { a = upTo(r, k); base = 0 }
    if (!a) continue
    watch(a, keysAlong(r, base, k))
    owners.set(a, r)
    const started = performance.now()
    try {
      announce(a)
      const sound = await collect(a, idle)
      if (!sound) { if (!own()) return; k--; continue }
      const e = { sound, sampleRate: a.sampleRate, ...marksAt(a) }
      cost += performance.now() - started
      if (cost >= CHEAP || k === edits.length - 1) { store(keys[k], e); cost = 0 }
      last = e; at = k
    } catch { return }
    finally { a.dispose?.() }
  }
}
// What a step rendering its input whole made of it in the output's render (plan.js wholeOf, by the step's place in the
// sound that rendered): the output's first `k` edits, as kept; null where there is none
function rendered(r, k) {
  const s = r.streamed, i = k - 1 - (s?.at ?? 0), sound = s && i >= 0 ? wholeOf(s.a, landedTo(s.a, i)) : null
  if (!sound) return null
  // its marks as the steps up to it leave them: none where the file it opens has none
  const p = upTo(r, k), src = rootOf(r.instance)
  if (!p) return null
  try { return { sound, sampleRate: sound.sampleRate, ...marksAt(p) } }
  catch { return src?._.markers?.length || src?._.regions?.length ? null : { sound, sampleRate: sound.sampleRate, markers: [], regions: [] } }
  finally { p.dispose?.() }
}
// A run's steps as written, in the sound that rendered them (`s.a`, its edits from the `s.at`-th on; none, an output
// kept whole shown again). Its steps `i` to `j` as edits: as they landed there; those before it (`cut`) as written,
// null where one of them is still to land
function between(r, i, j) {
  const s = r.streamed, cut = Math.max(i, Math.min(j, s?.at ?? j)), head = r.written.slice(i, cut)
  if (head.some(lands)) return null
  return cut < j ? [...head, ...s.a.edits.slice(landedTo(s.a, cut - s.at), landedTo(s.a, j - s.at))] : head
}
// The run's sound cut back to its first `k` steps, from its source: its own sound where that is the one that rendered,
// what landed in it standing there; else as written, null where one of them is still to land
function upTo(r, k) {
  const s = r.streamed
  if (s?.a === r.instance) return prefix(r.instance, landedTo(s.a, k))
  return r.written.slice(0, k).some(lands) ? null : prefix(r.instance, k)
}
// The keys of steps `i` to `j` along the edits standing for them (between), as a sound made of those is read by
// (watch): the key of step `i`'s start, then each step's at the last of its edits, none at an edit inside one landed
function keysAlong(r, i, j) {
  const s = r.streamed, spans = s && inputs.get(s.a)?.spans, keys = [r.keys[i]]
  for (let k = i; k < j; k++) { const m = spans && k >= s.at ? spans[k - s.at] ?? 1 : 1; if (m) { keys.length += m - 1; keys.push(r.keys[k + 1]) } }
  return keys
}
// An instance's sound, rendered a block at a time onto a tape, giving way to whatever the page asks (turns); null once
// `going()` says to stop, at the end too: an instance let go as its run gave way (a model still reading it) streams
// nothing, which kept would be the sound for the run taking its place. The tape is as wide as the blocks that come, as
// an output's is (keep), not as the instance says before it is read: asked before its ops have loaded, a sound says its
// input's width (plan.js deriveFormat passes an op not yet loaded), and a tape made to that refused the first block
// of one an op widens (a bed ducked under a key: "push: expected 1 channels, got 2"); with no block, as wide as it says
async function collect(a, going, blocks = a.stream()) {
  const turn = turns()
  let t = null
  for await (const block of blocks) {
    ;(t ??= tape(a.sampleRate, block.length)).push(block)
    await turn()
    if (!going()) { t.dispose(); return null }
  }
  t ??= tape(a.sampleRate, a.channels)
  if (!going()) { t.dispose(); return null }
  return t.stop()
}
// An instance's sound, as kept: whole if it is, else rendered from the longest of its starts kept, then kept; null once
// `going()` says to stop; for run `owner`'s output, where it is one's. `shelved`: kept in the browser's files too, by
// what makes it (soundContent), and found there before anything renders: a track, whose model ran once, never again
async function made(a, keys = keysOf(a, sourceId), going = () => true, owner = null, shelved = false) {
  const n = a.edits.length, whole = keys.length === n + 1, hit = whole && await entry(keys[n])
  if (hit) return hit
  const b = (await recalled(a))?.instance ?? a
  const content = shelved && whole ? await soundContent(a) : null, got = content && await unshelve(content)
  if (got) {
    if (b !== a) b.dispose?.()
    store(keys[n], got)
    return got
  }
  // (its edits as written counted before anything lands in it)
  const at = n - b.edits.length
  watch(b, keys.slice(at))
  if (owner) owners.set(b, owner)
  try {
    announce(b)
    const sound = await collect(b, going)
    if (!sound) return null
    const e = { sound, sampleRate: b.sampleRate, ...marksAt(b) }
    if (whole) store(keys[n], e)
    shelve(content, e)
    return e
  } catch (e) {
    if (Object(e) === e) raised.set(e, { a: b, at, of: a })
    throw e
  } finally { if (b !== a) b.dispose?.() }
}
// Its markers and ranges, read, as the page has them
const marksAt = a => ({ markers: a.markers.map(({ time, label }) => ({ time, label })), regions: a.regions.map(({ at, duration, label }) => ({ at, duration, label })) })
// An edit over a range of the sound (a band taken out, a range made quieter) set again, turned off or on, put in or taken
// away, the steps after it working sample by sample or frame by frame (none reading the sound whole first, measuring it,
// moving time or changing its rate or channels): only around the range renders again, over the tab's last output. A
// lead of LEAD s renders first and goes (what the steps hold settles), then from MARGIN s before the range: there, and
// past its end, EDGE s at a time, it must come out as the last output had it. Not so at the start (a step that learns
// from all it has heard, a noise reduction's estimate), all of it renders as before, at the cost of a second at most;
// past the end, it renders on till it is (a tail, an echo), then stops. The same samples, in a fraction of the time
// where the steps after it are slow.
const LEAD = .5, MARGIN = .25, EDGE = .02
const local = ([type, opts]) => { const d = audio.op(type); return !!d && !['copy', 'cut', 'paste'].includes(type) && !(d.plan || d.whole || d.resolve || d.expand || d.prepare || d.recipe || d.sr || d.ch || d.frames) && !(opts?.at < 0) }
async function fragment(r) {
  const o = [...outputs.values()].findLast(x => x.done && x !== r && x.tab === r.tab && x.keys)
  if (!o || r.keys.marked || o.keys[0] !== r.keys[0] || !keyed(r) || !keyed(o)) return null
  // each edit as its key says it: what it adds to the key before it
  const said = keys => keys.slice(1).map((k, i) => k.slice(keys[i].length)), was = said(o.keys), now = said(r.keys)
  let p = 0, q = 0
  while (p < was.length && p < now.length && was[p] === now[p]) p++
  while (q < was.length - p && q < now.length - p && was[was.length - 1 - q] === now[now.length - 1 - q]) q++
  const changed = [...o.written.slice(p, was.length - q), ...r.written.slice(p, now.length - q)]
  const spans = changed.map(([, opts]) => opts?.at >= 0 && opts.duration > 0 ? [+opts.at, +opts.at + +opts.duration] : null)
  if (!changed.length || spans.includes(null)) return null
  // the start it renders from: the longest kept up to the change, every step from there working on its own
  let k = p
  while (k > 0 && !await kept.has(r.keys[k])) k--
  const edits = r.written.slice(k)
  if (!edits.every(local) || !o.written.slice(k).every(local)) return null
  const base = await entry(r.keys[k]), rate = o.sampleRate, n = o.length, e = Math.round(EDGE * rate)
  let a
  try { a = base ? from(base, edits) : prefix(r.instance, r.instance.edits.length) } catch { return null }
  try {
    if (a.sampleRate !== rate || a.channels !== o.sound.channels || a.length !== n) return null
    const at = t => Math.max(0, Math.min(n, Math.round(t * rate)))
    const s0 = at(Math.min(...spans.map(x => x[0])) - MARGIN), s1 = at(Math.max(...spans.map(x => x[1])) + MARGIN), lead = at(s0 / rate - LEAD)
    if (s0 === 0 && s1 === n) return null
    post({ id: r.id, event: 'doing', steps: stepsOf(edits) })
    // what renders from the lead on, in arrays that double as they fill; a window of it against the last output's
    let got = Array.from({ length: o.sound.channels }, () => new Float32Array(Math.max(1, s1 - lead + 2 * e))), pos = lead
    const same = async (from, to) => {
      const was = await o.sound.read({ at: from / rate, duration: (to - from) / rate })
      return got.every((c, ch) => { for (let i = from; i < to; i++) if (Math.abs(c[i - lead] - was[ch][i - from]) > 1e-6) return false; return true })
    }
    let checked = false, end = n, w = s1
    const turn = turns()
    for await (const block of a.stream({ at: lead / rate })) {
      const len = Math.min(block[0].length, n - pos)
      if (pos + len - lead > got[0].length) got = got.map(c => { const x = new Float32Array(2 * c.length); x.set(c); return x })
      block.forEach((c, ch) => got[ch].set(c.subarray(0, len), pos - lead))
      pos += len
      if (!checked && pos >= s0 + e) { if (s0 > 0 && !await same(s0, s0 + e)) return null; checked = true }
      // past the range, the first window as it was is where it ends
      while (checked && w + e <= pos && w < n && !await same(w, w + e)) w += e
      if (checked && w + e <= pos && w < n) { end = w; break }
      await turn()
      if (!live(r)) return null
    }
    // the last output with what changed written over it: its pages shared, the range the edit's
    const sound = o.sound.clone().write(got.map(c => c.slice(s0 - lead, end - lead)), { at: s0 / rate })
    return { sound, sampleRate: rate, markers: o.markers, regions: o.regions, bitDepth: r.instance.bitDepth ?? null }
  }
  // a step that fails here: the output renders whole, which says which (render)
  catch { return null }
  finally { a.dispose?.() }
}
// The steps a run applies, by name, as the page says them ('doing'): a group by its name, once for all its edits (a
// recipe landed is its group, said as it was called); one with no name by its edits. Its markers are no steps (plan.js
// group, end); one whose callback is still to run is one step, its edits not there yet
function stepsOf(edits) {
  const names = []
  let within = 0
  for (const [type, o] of edits) {
    if (type === 'end') { if (within) within--; continue }
    const group = type === 'group', named = group && o?.name != null
    if (!within && (named || !group || o?.plan)) names.push(named ? o.name : type)
    if (group && !o?.plan && (within || named)) within++
  }
  return names
}
// A step reading its input whole first (its op's prepare: deepfilter's model over it, vocals' separation; a recipe that
// measures, till it lands: enhance) is said by its name to the run whose sound it reads (owners), while it does; with the
// part of it running, where it says (enhance's 'doing': analysis, then the stages it applies)
const reads = ([type]) => { const d = audio.op(type); return !!(d?.prepare || d?.recipe && d.measures) }
const announced = new WeakSet()
const named = stages => stages.length > 2 ? `${stages.slice(0, 2).join(', ')} and ${stages.length - 2} more` : stages.join(' and ')
function announce(a) {
  for (const [type] of a.edits) {
    const d = audio.op(type)
    if (!d?.prepare || announced.has(d)) continue
    const prepare = d.prepare
    d.prepare = async (a, i) => {
      const owner = owners.get(a), id = owner?.id ?? 0, tab = owner?.tab, doing = ({ op, stages }) => op === type && post({ id, event: 'doing', step: `${type}: ${named(stages)}`, tab })
      // the same step over the same input already in flight: this one after it, so the two never run at once (an op that
      // keeps what it made by memo() then has it at once)
      const key = keyAt(a, i)
      for (let p; key && (p = [...passes].find(q => q.key === key));) await p.done
      let settle
      const pass = { type, key, tab, done: new Promise(resolve => { settle = resolve }) }
      passes.add(pass)
      post({ id, event: 'doing', step: type, tab })
      a.on('doing', doing)
      try { return await prepare(a, i) } finally {
        a.off('doing', doing); post({ id, event: 'doing', step: null })
        passes.delete(pass)
        settle()
      }
    }
    announced.add(d)
  }
  // a recipe has no prepare to say it by: the sound says each part of it as it lands, and that it has (plan.js land:
  // 'doing', then 'plan'), heard here once
  if (announced.has(a) || !a.edits.some(([type]) => audio.recipe(type)?.measures)) return
  announced.add(a)
  const say = step => { const owner = owners.get(a); post({ id: owner?.id ?? 0, event: 'doing', step, tab: owner?.tab }) }
  a.on('doing', ({ op, stages }) => say(`${op}: ${named(stages)}`))
  a.on('plan', () => say(null))
}
// The passes in flight (a step reading its input whole, as announced: any op's or plugin's prepare), each by its step's
// key (keysOf: the step, its settings and all before it), or none where it can't be told (a function or samples in its
// edits, a sound a step reads from inside its own pass): that one is no one's to judge, and runs on. A step turned off
// or taken away, a setting of it changed, an edit before it changed while it runs over the sound leaves it running, as
// nothing stops it but the worker's end: one the newest run of its tab does not take again (the very same step over the
// same input: an edit added or changed after it) is orphaned, the worker says so (`held`) and the page replaces it, as
// it does one held; another tab's pass, or one no run's output reads (a measure's), is not its to judge. One taken
// again, the newest's own waits for it (above)
const inputs = new WeakMap()   // a sound rendered → { keys: of its start and of each of its edits as written (keysOf), written: those edits, spans }
// An edit still to land as its sound renders (plan.js land): a recipe, a group whose callback is to run on the sound
const lands = ([type, o]) => !!audio.recipe(type) || type === 'group' && typeof o?.plan === 'function'
// A sound about to render, watched, `keys` its own: its edits as they are written now, a key each. What lands in it as it renders
// puts several edits, or none, where one was written (the instance says each, 'plan'): `spans`, how many of its edits
// stand for each written, so a place among its edits is a step of the script still, and a step a run of its edits
function watch(a, keys) {
  const written = a.edits.slice(), spans = written.map(() => 1)
  let n = written.length
  // the edit that landed: the one written, not landed before, that is no longer among them
  a.on('plan', () => {
    const j = written.findIndex((e, j) => spans[j] === 1 && !a.edits.includes(e))
    if (j >= 0) spans[j] = a.edits.length - n + 1
    n = a.edits.length
  })
  inputs.set(a, { keys, written, spans })
}
// The edit written that the `i`-th of a sound's edits stands for, by its place among those (-1, none); how many of its
// edits stand for the first `k` written; the key of what it makes up to its `i`-th edit, where that ends a step
const writtenAt = (a, i) => { const spans = inputs.get(a)?.spans ?? []; for (let j = 0; j < spans.length; j++) { if (i < spans[j]) return j; i -= spans[j] } return -1 }
const landedTo = (a, k) => { const spans = inputs.get(a)?.spans; return spans ? spans.slice(0, k).reduce((n, m) => n + m, 0) : k }
const keyAt = (a, i) => { const read = inputs.get(a), j = writtenAt(a, i); return j >= 0 && landedTo(a, j + 1) === i + 1 ? read.keys[j + 1] ?? null : null }
const owners = new WeakMap()   // a sound rendered → the run whose output it makes
const passes = new Set()       // { type, key, tab, done }
function orphaned(sounds, tab) {
  if (!passes.size) return false
  const needs = new Set(sounds.flatMap(a => { const keys = keysOf(a, sourceId); return a.edits.map(([type], i) => keys[i + 1] ?? `${type}@?`) }))
  return [...passes].some(p => p.tab === tab && p.key && !needs.has(p.key) && !needs.has(`${p.type}@?`))
}
// How long the output will be: known once its files have all arrived; until then what the first still arriving says
// it lasts, with how much of it has come
function expect(r) {
  if (r.based) return { total: r.based.instance.length }
  if (r.instance.decoded) return { total: r.instance.length }
  const src = r.names.map(n => sources.get(n)).find(s => s && !s.decoded), estimate = src?._.estDur ?? null
  return { total: estimate && Math.round(estimate * r.sampleRate), loaded: src?._.acc ? src._.acc.length / src.sampleRate : null, estimate }
}
// A file as it decodes (or as it is, decoded already: render), to the page, while the output has nothing yet; all of it
// come, and the output still nothing (a model running over it, a level read from all of it), `arrived`: what is left is
// the rendering
async function arriving(id, name, alive, peaks) {
  // its length: as its header says it, all of it come as it is
  const src = sources.get(name), seconds = () => src.decoded ? src.length / src.sampleRate : src._.estDur ?? null
  const file = feed(id, 'loading', peaks, () => seconds() && Math.round(seconds() * src.sampleRate), () => ({ name, sampleRate: src.sampleRate, estimate: seconds() }))
  try {
    await relay(src.stream(), alive, (at, channels) => file.send(at, channels), () => src.sampleRate)
    if (!alive()) return
    file.end()
    post({ id, event: 'arrived', name })
  } catch {}   // the output's own stream says what went wrong
}
// A stream's blocks, joined into pieces of a tenth of a second or what came in 50 ms, handed to `send(at, channels)`,
// giving way to whatever the page asks (turns). `hold`: stopped, the stream is left where it is, to go on from (a run
// paused), every block it gave handed on, from where the last left off (`blocks.at`)
async function relay(blocks, alive, send, rate, hold = false) {
  let parts = [], n = 0, at = hold ? blocks.at ?? 0 : 0, sent = performance.now()
  const turn = turns(), it = blocks[Symbol.asyncIterator]()
  const flush = () => {
    if (!n) return
    const channels = parts[0].map((_, c) => { const x = new Float32Array(n); let o = 0; for (const p of parts) { x.set(p[c], o); o += p[c].length } return x })
    send(at, channels)
    at += n; parts = []; n = 0; sent = performance.now()
    if (hold) blocks.at = at
  }
  try {
    for (;;) {
      if (!alive()) { if (hold) flush(); else it.return?.(); return }
      const { value: block, done } = await it.next()
      if (done) break
      parts.push(block)
      n += block[0].length
      if (hold && !alive() || n >= (rate() || 48000) / 10 || performance.now() - sent > 50) flush()
      await turn()
    }
  } catch (e) { if (!hold) it.return?.(); throw e }
  if (alive() || hold) flush()
}
// An output's samples as they come, onto its tape
function keep(r, at, channels) {
  r.sampleRate ||= r.instance.sampleRate
  const end = at + channels[0].length
  if (!r.peaks && end * channels.length > PREVIEW_LIMIT)
    throw new RangeError(`The output is over ${(end / r.sampleRate / 60).toFixed(1)} minutes of ${channels.length} channels, longer than the page previews (30 channel-minutes at 48 kHz). Crop it here, or run the script with Node or the CLI.`)
  ;(r.tape ??= tape(r.sampleRate, channels.length)).push(channels)
  r.length = end
}
// The output the page shows in tab `tab` once its newest has rendered: its newest that finished
async function settled(tab = null) {
  for (;;) {
    const r = [...outputs.values()].findLast(o => o.tab === tab)
    if (!r || r.done) return r ?? null
    await r.finished
  }
}

// The output's channels averaged to one, read once
const mixdown = r => r.mix ??= r.sound.read().then(pcm => pcm.length === 1 ? pcm[0] : pcm[0].map((_, i) => pcm.reduce((s, c) => s + c[i], 0) / pcm.length))

// The output named by the run that made it, once whole; null once a newer output has replaced it
async function whole(output) {
  const r = outputs.get(output)
  if (r && !r.done) await r.finished
  return r?.done ? r : null
}

// Its pauses, as a text's spaces: where every sample is within GROUND of zero (0.02, a waveform's ground drawn flat at
// any scale but zoomed far in), or of a tenth of its loudest if that is lower (a quiet recording's), 60 ms at least
// between sounds. A sound's tail fading into them ends there, its end a cue, so nothing selected hangs on into a pause.
const PAUSE = .06, GROUND = .02
const gaps = async (a, min) => a.duration ? (await a.silence({ minDuration: min, threshold: Math.min(20 * Math.log10(GROUND), await a.stat('db') - 20) })).map(g => [g.at, g.at + g.duration]) : []

// The output's cues, in seconds: points to snap to, slice at and warp by. `edges` (a voice's, a solo instrument's): where
// each sound starts and ends, the edges of the pauses between them, as words are found; each start where its attack
// starts (fn/hits.js), each end where the quiet begins, at most a block (23 ms) after the sound falls under the level.
// `hits` (drums, struck notes, words struck): where the level jumps up, where an attack starts (fn/hits.js rises), not
// where it falls to a dip, which a pause's edge marks where it goes quiet. Each ranked by how far the level steps
// across it, dB (fn/hits.js plainness), the page showing the larger first where they crowd, a pause's edge over every
// hit (a sound's start or end before a strike by it); none of a sound whose samples stay within its pauses' level, the
// ground's flicker. After a closing warp() they are the cues of the audio before it, where its markers take them: stretching
// makes none, though its smear can read as hits. { times, ranks }; times null for an output a newer one has replaced:
// the page reads cues against the code that made them.
// Each with its kind, for the page to say what a time went onto: 'start' or 'end' of a sound, or 'hit'.
// Each pass a task of its own, the worker between them free for what else is asked of it (a scrub's samples, a long
// sound's cues taking a second or so)
const FIND = {
  hits: async (pcm, rate, sound) => {
    const times = rises(pcm, rate).map(h => h.t)
    await yielded()
    return ranked(times, pcm, rate, times.map(() => 'hit'), await sound.stat('db'))
  },
  edges: (pcm, rate, sound) => reading(pcm, rate, async a => {
    const quiet = await gaps(a, PAUSE), end = pcm[0].length / rate
    const starts = attacks(quiet.map(g => g[1]).filter(t => t < end), pcm, rate)
    const all = [...quiet.map(g => [g[0], 'end']).filter(([t]) => t > 0), ...starts.map(t => [t, 'start'])].sort((p, q) => p[0] - q[0])
    await yielded()
    const edges = ranked(all.map(e => e[0]), pcm, rate, all.map(e => e[1]), await sound.stat('db'))
    return { ...edges, ranks: edges.ranks.map(() => Infinity) }
  })
}
const yielded = () => new Promise(r => setTimeout(r))
// `times` of a sound past its pauses' level (its peak `db`), with how plain each is, and their `kinds`
function ranked(times, pcm, rate, kinds, db) {
  const quiet = Math.min(GROUND, 10 ** (db / 20) / 10), plain = plainness(times, pcm, rate), kept = times.flatMap((t, i) => plain[i].peak > quiet ? [i] : [])
  return { times: kept.map(i => times[i]), ranks: kept.map(i => plain[i].rank), kinds: kept.map(i => kinds[i]) }
}
// `pcm` read as audio for `read`, let go after
const reading = (pcm, rate, read) => hearing(audio.from(pcm, { sampleRate: rate }), read)
// a copy of `sound` for `read`, let go after
async function hearing(sound, read) {
  const a = sound.clone()
  try { return await read(a) } finally { a.dispose?.() }
}
async function cues({ output, kind = 'edges', track }) {
  const p = part(await whole(output), track)
  if (!p) return { times: null }
  if (!p.sound.length) return { times: [] }
  p.cues ??= {}
  p.cues[kind] ??= await found(p, FIND[kind])
  return p.cues[kind]
}
// An output, or one of its tracks (`track`, its index, mixTracks): what the page reads of either alike, its instance, its
// sound and its rate; null for one there is not
const part = (r, track) => track == null ? r : r?.tracks?.[track] ?? null
async function found(r, find) {
  const warp = r.instance.edits?.at(-1)
  if (warp?.[0] !== 'warp') return find(await r.sound.read(), r.sampleRate, r.sound)
  const before = r.instance.clone()
  before.undo()
  try {
    const pcm = await before.read(), f = await find(pcm, r.sampleRate, before)
    return { ...f, times: carry(f.times, warp[1].markers, pcm[0].length / r.sampleRate) }
  } finally { before.dispose?.() }
}
// Times before a warp() to where its markers put them: straight between markers; the start and the end stay, but a
// marker at the end moves it (fn/warp.js).
function carry(times, markers, end) {
  const points = [[0, 0], ...[...markers].map(m => [+m[0], +m[1]]).filter(([s]) => s > 0).sort((a, b) => a[0] - b[0])]
  if (points.at(-1)[0] < end) points.push([end, end])
  return times.map(t => {
    let i = 1
    while (i < points.length - 1 && points[i][0] < t) i++
    const [s0, d0] = points[i - 1], [s1, d1] = points[i]
    return d0 + (t - s0) * (d1 - d0) / (s1 - s0 || 1)
  })
}

// The output's pitch, the pitch curve the page draws: f0 in Hz every 10 ms, 0 where unvoiced or silent, the library's
// The pitches the curve and the notes are read over, one range for both, so a note's blob and the curve through it are
// one reading: 60 Hz to a piano's top (C8, 4186 Hz), as birdsong and whistles go; the library's own (contour() to 1 kHz,
// a voice's; notes() to 2 kHz) read a whistle at 2.3 kHz a fifth and an octave under it, each its own way. A low rate's
// top, a quarter of it
const pitches = fs => ({ minFreq: 60, maxFreq: Math.min(4200, fs / 4) })
const pitchOf = (x, fs) => contour(x, fs, pitches(fs))
// contour() (pYIN, as intonation() reads it) on the mono mix; or a track's
async function curve({ output, track }) {
  const p = part(await whole(output), track)
  if (!p?.sound.length) return { times: [], f0: [] }
  return p.contour ??= pitchOf(await mixdown(p), p.sampleRate)
}

// A voice's notes, as the notes view shows them (Melodyne's): Tony's note HMM over pYIN, as stat('notes') finds them, on
// the mono mix or a track's; each with its pitch and its level as they go, a frame of the pitch curve's every 10 ms
// (contour): { time, duration, freq, midi, t0, hop, f0 (Hz, 0 unvoiced), level (RMS over two frames, full scale 1) }
async function notes({ output, track }) {
  const p = part(await whole(output), track)
  if (!p?.sound.length) return { notes: [] }
  const x = await mixdown(p), fs = p.sampleRate, { times, f0 } = p.contour ??= pitchOf(x, fs), hop = times[1] - times[0] || .01, w = Math.round(hop * fs)
  p.notes ??= noted(x, { fs, ...pitches(fs) }).map(({ time, duration, freq, midi }) => {
    const k0 = Math.max(0, Math.ceil(time / hop)), k1 = Math.min(times.length, Math.floor((time + duration) / hop) + 1), pitch = [], level = []
    for (let k = k0; k < k1; k++) {
      const at = Math.round(times[k] * fs), a = Math.max(0, at - w), b = Math.min(x.length, at + w)
      let sum = 0
      for (let j = a; j < b; j++) sum += x[j] * x[j]
      pitch.push(f0[k])
      level.push(b > a ? Math.sqrt(sum / (b - a)) : 0)
    }
    return { time, duration, freq, midi, t0: k0 * hop, hop, f0: pitch, level }
  })
  return { notes: p.notes }
}

// What the output holds, as a musician says it (the status bar): the note over `note` [from, to] s, or, where chords
// sound (chordsOf), the chords there; the tempo and key over `span`, each only where it is clear, else null.
// The note: the pitch curve's frames over the range (contour(), every 10 ms; the whole one if it was asked for), at most
// 2,000 (a median needs no more): past 20 s, a second at each of 20 places spread over it; where at least half are
// voiced: their median [f], or, if their middle half spans more than a semitone, a melody's
// compass, its 10th to 90th percentile [low, high]. Tempo (steadyTempo, the CLI's too: detect()'s spectral flux, within
// 1 BPM where stat('bpm') is 2 off, where the range and its halves agree within 4%, Gouyon et al. 2006) and key
// (stat('key') 'pcp': Krumhansl-Schmuckler over its chroma, one key over the range and its halves) only over 6 s at
// least, and over 3 minutes at most, the middle 3 of a longer range, so the reading (about 2 ms of work a second of
// sound, three times over) never holds up a run for long. With tracks, of the one `track` (its index) where asked, as the page edits it, not their mix: a
// bass under a chord would be the note. A note, chords and a key only where the sound is tonal (tonality): claps, a
// drum, noise have none, whatever a frame of them reads as; a tempo whatever it is
const STEADY = 6, MOST = 180, HEARD = 20
const lengthOf = r => r.length ?? r.sound.length
// How much of [a, b] s has a pitch: the pitch curve's voiced frames among those that sound (their RMS a thirtieth of
// the loudest frame's at least, −30 dB), read once a span; past HEARD s, over a second at each of HEARD places spread
// over it, as the note is, so a long sound's reading never holds the worker up (a scrub waiting on it). The built-in
// sounds: chime 98%, handpan 97%, birdsong 77%, a Rhodes' chords 65%; claps, dry or in a room, 0%. A note, chords and a
// key are said past TONAL
const TONAL = .35
async function tonality(r, a, b) {
  const key = `${a},${b}`
  r.tonal ??= new Map()
  if (r.tonal.has(key)) return r.tonal.get(key)
  const rate = r.sampleRate, all = await mixdown(r), hop = Math.round(.01 * rate), f0 = [], rms = []
  for (const [p, q] of b - a <= HEARD ? [[a, b]] : Array.from({ length: HEARD }, (_, k) => { const p = a + (b - a - 1) * k / (HEARD - 1); return [p, p + 1] })) {
    const x = all.subarray(Math.round(p * rate), Math.round(q * rate)), f = pitchOf(x, rate).f0
    f.forEach((v, i) => { let s = 0, n = 0; for (let k = Math.max(0, (i - 1) * hop); k < Math.min(x.length, (i + 1) * hop); k++, n++) s += x[k] * x[k]; f0.push(v); rms.push(Math.sqrt(s / (n || 1))) })
  }
  const top = rms.reduce((m, v) => Math.max(m, v), 0), loud = rms.map(v => v > top / 30), n = loud.filter(Boolean).length
  const share = n ? f0.filter((f, i) => f && loud[i]).length / n : 0
  r.tonal.set(key, share)
  return share
}
async function listen({ output, note, span, track }) {
  const r = part(await whole(output), track)
  if (!r || !lengthOf(r)) return {}
  const rate = r.sampleRate, end = lengthOf(r) / rate
  const [n0, n1] = [Math.max(0, note[0]), Math.min(end, note[1])], f0 = []
  if (r.contour) r.contour.times.forEach((t, i) => { if (t >= n0 && t <= n1) f0.push(r.contour.f0[i]) })
  else for (const [p, q] of n1 - n0 <= HEARD ? [[n0, n1]] : Array.from({ length: HEARD }, (_, k) => { const p = n0 + (n1 - n0 - 1) * k / (HEARD - 1); return [p, p + 1] }))
    f0.push(...pitchOf((await mixdown(r)).subarray(Math.round(p * rate), Math.round(q * rate)), rate).f0)
  const voiced = f0.filter(Boolean).sort((p, q) => p - q), at = q => voiced[Math.min(voiced.length - 1, Math.floor(q * voiced.length))]
  const sung = voiced.length * 2 < f0.length || !voiced.length ? null : 1200 * Math.log2(at(.75) / at(.25)) > 100 ? [at(.1), at(.9)] : [at(.5)]
  // a span past MOST, its middle MOST s: a song's key and tempo hold through it (`span`, what was read), its tonality too
  const [a0, b0] = [Math.max(0, span[0]), Math.min(end, span[1])], [a, b] = b0 - a0 > MOST ? [(a0 + b0 - MOST) / 2, (a0 + b0 + MOST) / 2] : [a0, b0], key = `${a},${b}`
  const tonal = await tonality(r, a, b), tonic = tonal >= TONAL
  // the chords, where they sound (chordsOf), in place of the note: Chordino's labels in order, each once; none to read
  // where it is not installed. A melody's compass stands: a pitch moving over a chroma frame
  // (0.37 s) lights several pitch classes, as a chord does
  const chords = !tonic || sung?.length > 1 || n1 - n0 > MOST ? [] : (await chordsOf(r, n0, n1).catch(() => [])).map(c => c.label).filter((l, i, all) => l !== all[i - 1])
  const pitch = !tonic || chords.length ? null : sung
  r.heard ??= new Map()
  if (!r.heard.has(key)) r.heard.set(key, b - a < STEADY ? {} : await hearing(r.sound, async x => {
    const half = (b - a) / 2, parts = [[a, b - a], [a, half], [a + half, half]].map(([at, duration]) => ({ at, duration }))
    const [bpm, keys] = await Promise.all([steadyTempo(x, parts[0]), Promise.all(parts.map(o => x.stat('key', { ...o, method: 'pcp' }).catch(() => null)))])
    return {
      bpm,
      key: keys[0] && keys[0].label !== 'N' && keys.every(k => k?.label === keys[0].label) ? { tonic: keys[0].tonic, mode: keys[0].mode } : null
    }
  }))
  const { bpm = null, key: k = null } = r.heard.get(key)
  return { pitch, chords, span: [a, b], tonal, bpm, key: tonic ? k : null }
}
// What the rate and the channels come to, as the bar says them pointed at, read over all of it, or past HEARD s over a
// second at each of HEARD places spread over it. The rate: the highest frequency the sound holds within 60 dB of its
// loudest band (Hann frames of 4096, their power averaged), which the rate alone never says (an MP3's 16 kHz, a 48 kHz
// file made from a 22.05 kHz one). Two channels: how alike they are (their correlation over all of it: +1 one sound
// twice, 0 apart, −1 one inverted), which side is louder and by how much, how much quieter they are summed to mono
// (0 dB alike, −3 dB apart, far below with one inverted). More: each one's level. { top, correlation, balance, summed,
// levels: [dBFS] }
const BAND = 4096
async function facts({ output, track }) {
  const r = part(await whole(output), track)
  if (!r || !lengthOf(r)) return {}
  const rate = r.sampleRate, end = lengthOf(r) / rate, k = r.sound.channels, win = Float64Array.from({ length: BAND }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / BAND))
  const power = new Float64Array(BAND / 2), energy = new Float64Array(k), frame = new Float64Array(BAND)
  let lr = 0, sum = 0, count = 0
  for (const [p, q] of end <= HEARD ? [[0, end]] : Array.from({ length: HEARD }, (_, i) => { const p = (end - 1) * i / (HEARD - 1); return [p, p + 1] })) {
    const pcm = await r.sound.read({ at: p, duration: q - p }), n = pcm[0].length
    count += n
    for (let c = 0; c < k; c++) for (let i = 0; i < n; i++) energy[c] += pcm[c][i] * pcm[c][i]
    if (k === 2) for (let i = 0; i < n; i++) { const m = pcm[0][i] + pcm[1][i]; lr += pcm[0][i] * pcm[1][i]; sum += m * m }
    for (let at = 0; at + BAND <= n; at += BAND / 2) {
      for (let i = 0; i < BAND; i++) { let v = 0; for (let c = 0; c < k; c++) v += pcm[c][at + i]; frame[i] = v / k * win[i] }
      const [re, im] = fft(frame)
      for (let b = 0; b < BAND / 2; b++) power[b] += re[b] * re[b] + im[b] * im[b]
    }
  }
  const loudest = power.reduce((m, v) => Math.max(m, v), 0)
  let top = 0
  for (let b = BAND / 2 - 1; b > 0; b--) if (power[b] >= loudest * 1e-6) { top = b * rate / BAND; break }
  const db = v => v > 0 ? 10 * Math.log10(v) : -Infinity
  return {
    top: loudest ? top : null,
    ...k === 2 && energy[0] && energy[1] && { correlation: lr / Math.sqrt(energy[0] * energy[1]), balance: db(energy[0] / energy[1]), summed: db(sum / (2 * (energy[0] + energy[1]))) },
    levels: Array.from(energy, e => db(e / Math.max(1, count)))
  }
}
// The threshold trim and shrink find for themselves where none is given (stats.js resolveThreshold: 12 dB over the
// quietest tenth of the blocks, 40 dB under their peak at most), dB, read off the output's own block stats as the
// library reads the sound it is given: what the page draws their cuts by (ops.js hints). { db }, null where it has none
async function threshold({ output, track }) {
  const s = part(await whole(output), track)?.sound?.stats
  return { db: s?.energy?.[0]?.length ? 20 * Math.log10(resolveThreshold(s, s.min.length, 0, s.energy[0].length)) : null }
}

// What the output is, in a word (kind.js): speech, music, both, silence, a thing by its name, or '' where nothing
// here can say. Listened to in the stretches kind.js names (spans: whole in parts of 10 s at most, or past a minute six
// stretches of 10 s spread over it), their channels averaged; by the classifier in @audio/neural-denoise (its
// segments(), from 0.7: an older one, or none installed, says nothing), and, where that has no word, by
// @audio/neural-tag where it is installed (its model fetched on first use; `weights`, a URL of it, while it is not
// hosted). { kind, shares, tags }
// Never in the way: each stretch read and heard as a task of its own, and only while no output renders (quiet), so a
// run, a voice playing from here (a long sound's, the others under a take), a scrub's samples wait one stretch's
// hearing at most
// a task's turn once no output renders; `gone`, the one it is for no longer there to wait for
const calm = async gone => { do await new Promise(r => setTimeout(r, quiet() ? 0 : 50)); while (!quiet() && !gone()) }
async function kind({ output, track, weights }) {
  const gone = () => !outputs.has(output)
  await calm(gone)
  const r = part(await whole(output), track)
  if (!r || !lengthOf(r)) return {}
  const stretches = []
  for (const [p, q] of spans(lengthOf(r) / r.sampleRate)) {
    await calm(gone)
    const pcm = await r.sound.read({ at: p, duration: q - p })
    stretches.push(pcm.length === 1 ? pcm[0] : pcm[0].map((_, i) => pcm.reduce((s, c) => s + c[i], 0) / pcm.length))
  }
  const [first, second] = await Promise.all(['@audio/neural-denoise', '@audio/neural-tag'].map(spec => audio.import(spec).catch(() => null)))
  // each listener's pass its own turn
  const turn = f => f && (async (x, rate) => { await calm(gone); return f(x, rate) })
  return kindOf(stretches, r.sampleRate, { segments: turn(first?.segments), tag: turn(second?.tag && ((x, rate) => second.tag(x, rate, { top: Infinity, ...weights && { weights } }))) })
}

// The chords of an output over [a, b] s, in order: those of the blocks there (chordsIn), a chord only touching the range's
// edge (a quarter second of it, or half of a shorter range) not counted
async function chordsOf(r, a, b) {
  const out = []
  for (let k = Math.max(0, Math.floor(a / CHORDS)); k * CHORDS < Math.min(b, lengthOf(r) / r.sampleRate); k++)
    for (const c of (await chordsIn(r, k)).chords) if (Math.min(c.end, b) - Math.max(c.time, a) >= Math.min(.25, (b - a) / 2)) out.push(c)
  return out
}
// The chords of an output's block k, CHORDS s from k·CHORDS (fn/pitch-detect.js harmony: Chordino on NNLS chroma), where
// they sound: where most of a chord's chroma frames that are not silent (a tenth of the block's loudest at least) hold
// three pitch classes or more, each a third of the frame's strongest at least; one note's NNLS chroma holds one (a
// harmonic tone, a vowel), two notes two, a triad three. { from, to, chords: [{ label, time, end }] }, read once, with
// PAD s either side, so the chord path has what comes before and after the block's edges as it would over all of it
const CHORDS = 20, PAD = 4
function chordsIn(r, k) {
  r.chords ??= new Map()
  if (!r.chords.has(k)) r.chords.set(k, hearing(r.sound, async x => {
    const end = lengthOf(r) / r.sampleRate, lo = k * CHORDS, hi = Math.min(end, lo + CHORDS), from = Math.max(0, lo - PAD)
    const h = await harmony(x, { at: from, duration: Math.min(end, hi + PAD) - from })
    const frames = h.treble.map((c, i) => ({ t: from + h.times[i], c, top: Math.max(...c) })).filter(f => f.t >= lo && f.t < hi)
    const loud = Math.max(0, ...frames.map(f => f.top)) / 10
    const sounds = (p, q) => {
      const heard = frames.filter(f => f.t >= p && f.t < q && f.top > loud)
      return heard.filter(f => f.c.filter(v => v >= f.top / 3).length >= 3).length * 2 > heard.length
    }
    const chords = h.chords.map(c => ({ label: c.label, time: Math.max(lo, from + c.time), end: Math.min(hi, from + c.time + c.duration) }))
    return { from: lo, to: hi, chords: chords.filter(c => c.end > c.time && c.label !== 'N' && sounds(c.time, c.end)) }
  }))
  return r.chords.get(k)
}
// The chords of the output's block at `at` s (chordsIn), or its track's, for the page to say as it plays
async function chords({ output, at, track }) {
  const r = part(await whole(output), track)
  return r && lengthOf(r) ? await chordsIn(r, Math.max(0, Math.floor(at / CHORDS))).catch(() => null) : null
}

// A range of an output, [at, at + duration] s, as a WAV at `bitDepth`, for the system clipboard (editor.js clip): its
// samples as rendered, encoded here, off the page's thread, as the page goes on
async function wav({ output, at, duration, bitDepth }) {
  const r = await whole(output)
  return { bytes: r?.length ? await hearing(r.sound, a => a.encode('wav', { at, duration, bitDepth })) : null }
}

const CUTS = ['edl', 'otio', 'fcpxml']
// Encoded files: each save() the script made, as it says, or the output in one format, with the page's `options` for it
// (the library's encode options: a depth, a bitrate, a quality, no markers); or, with `parts`, each part of the output
// between its markers, named after the marker it starts at; with `track` (its index, mixTracks), that track alone, named
// after it: a stem to take elsewhere (a part regenerated) and bring back. `saves` false: the output alone, whatever the script saves.
async function exporting({ format, name, parts, options = {}, tab, track, saves = true }) {
  const r = await settled(tab)
  if (!r) throw new Error('Nothing to export yet.')
  if (track != null) {
    const t = r.tracks?.[track]
    if (!t?.sound) throw new Error('No such track to export.')
    const type = (format || 'wav').toLowerCase()
    return { files: [{ name: `${name}-${t.name}.${type}`, type, bytes: await t.sound.encode(type, options) }] }
  }
  // an edit list: the cuts, as text (the library's cuts())
  if (CUTS.includes(format)) return { files: [{ name: `${name}.${format}`, type: format, bytes: new TextEncoder().encode(await r.instance.cuts(format, options)) }] }
  if (parts) {
    // its markers planned, its edits wired first (wired): an output kept was never rendered here
    await r.instance[LOAD]()
    const marks = r.instance.markers.filter(m => m.time > 0 && m.time < r.length / r.sampleRate), pieces = await r.instance.split(...marks.map(m => m.time))
    const label = (i, m) => (m?.label || `${String(i + 1).padStart(2, '0')}`).replace(/[^\w .-]+/g, '-')
    return { files: await Promise.all(pieces.map(async (p, i) => ({ name: `${name}-${label(i, marks[i - 1])}.${format}`, type: format, bytes: await p.encode(format, options) }))) }
  }
  const targets = saves && r.saves.length ? r.saves : [{ instance: r.instance, name, opts: options }]
  const out = []
  for (const { instance, name, opts } of targets) {
    const type = (name.match(/\.(\w+)$/)?.[1] || format || 'wav').toLowerCase()
    out.push({ name: /\.\w+$/.test(name) ? name : `${name}.${type}`, type, bytes: await instance.encode(type, { ...opts, meta: opts?.meta }) })
  }
  return { files: out }
}

// Delivery checks (fn/check.js), the proof a chain meets a spec: the output, checked once per spec.
async function checking({ spec, tab }) {
  const r = await settled(tab)
  if (!r?.length) return { output: null }
  const flat = () => hearing(r.sound, a => a.check(spec))
  const checks = r.checks ??= {}
  try { return { output: await (checks[spec] ??= flat()) } }
  catch (error) { delete checks[spec]; throw error }
}

// Samples [from, to) of an output, for the page to draw where it is zoomed in on one it holds only the peaks of, or to
// hear there (`mix`: with tracks, their mix)
async function samples({ output, from, to, mix = false }) {
  const r = await whole(output)
  if (!r) return { channels: null }
  const n = r.length, rate = r.sampleRate
  from = Math.max(0, Math.min(n, Math.floor(from))); to = Math.max(from, Math.min(n, Math.ceil(to)))
  // with tracks, their lanes': each track's channels averaged, silence past its end
  if (r.tracks && !mix) return { channels: await Promise.all(r.tracks.map(t => monoOf(t.sound, from, to, rate))) }
  return { channels: to > from ? await r.sound.read({ at: from / rate, duration: (to - from) / rate }) : Array.from({ length: r.sound.channels }, () => new Float32Array(0)) }
}
async function monoOf(sound, from, to, rate) {
  const x = new Float32Array(to - from), end = Math.min(to, sound.length)
  if (end > from) for (const c of await sound.read({ at: from / rate, duration: (end - from) / rate })) for (let i = 0; i < c.length && i < x.length; i++) x[i] += c[i] / sound.channels
  return x
}

// An output's levels as heard, for the page to draw zoomed out (view.js weigh): its samples weighted, 'a' by IEC
// 61672-1's A, as a sound level meter weighs them, or 'k' by ITU-R BS.1770's K, as loud as they sound (@audio/weighting),
// as leaves (pictured), each channel's, or with tracks each track's channels averaged, as its lane draws them (samples).
// Read block by block, each filter's state carried from one to the next; made once an output and a weighting, the page
// sent a copy
const WEIGHTS = { a: aWeighting, k: kWeighting }
async function levelsHeard({ output, weighting }) {
  const r = await whole(output), weigh = WEIGHTS[weighting]
  if (!r || !weigh) return { leaves: null }
  r.weighed ??= {}
  r.weighed[weighting] ??= Promise.all(r.tracks ? r.tracks.map(t => weighed(t.sound, weigh, r.sampleRate, true)) : [weighed(r.sound, weigh, r.sampleRate)]).then(all => all.flat())
  return { leaves: (await r.weighed[weighting]).map(l => l.slice()) }
}
async function weighed(sound, weigh, rate, mono = false) {
  const k = mono ? 1 : sound.channels, filters = Array.from({ length: k }, () => ({ fs: rate })), p = leafed(k), turn = turns()
  for await (const block of sound.stream()) {
    const x = mono ? [new Float32Array(block[0].length)] : block.map(c => c.slice())
    if (mono) for (const c of block) for (let i = 0; i < c.length; i++) x[0][i] += c[i] / block.length
    x.forEach((c, i) => weigh(c, filters[i]))
    p.push(x)
    await turn()
  }
  p.end()
  return p.from(0)
}

// What plays (player.js) of a sound the page holds none of, or whose deck failed (a sound it holds plays from the deck's
// worker, voices.js): an output (`output`, the run that made it), as the page asks to hear it (heard.js): a band of it,
// its boxes, or a moment of it [from, to], through an edit, [type, ...args] (a pitch dragged; the sound before the edits
// at their loudness, a gain). The page adopts it (audio/worker) and plays it, rendered here into the page's deck as it
// plays; it lets it go when done. Each a copy of one kept, sharing its samples
async function voice({ output, muted, ...as }) {
  const r = await whole(output)
  if (!r) return { inst: null }
  // with tracks, their sum but those `muted` (by name), made as it plays: a mute heard at once, the mix made again
  // without them coming after
  const a = muted && r.tracks && !r.tracks.some(t => t.master) ? mixOf(r.tracks, t => !muted.includes(t.name)) : r.sound.clone()
  if (as.edit && !audio.op(as.edit[0])) await audio.use(as.edit[0])
  const { expose } = await host()
  return { inst: expose(heard(a, as)) }
}

// What an agent asks of the sound (the `measure` tool): `code`, prepared as a script is (code.js), runs on copies of the output
// shown (`out`, its markers) and of the file it opened (`src`), with the library, and changes nothing. What it measures on
// them is a value however the code reads it, awaited or not, in a callback, a sum or a loop (measuring): a run that read a
// measure before it was made, or never awaited one, runs again once all it asked for is made, each then answering at once.
// `step(i)` reads the edits (`steps`, as the page lists them, staged). Its value, awaited through, as JSON carries it;
// `measured`, what the last run measured, stat by stat ({ of: 'out' | 'src' | what step(i) read, name, opts, value }), for
// the page to say whatever shape the value takes
const RUNS = 1000
async function evaluate({ code, steps = [], tab, track }) {
  const r = await settled(tab), made = [], keep = a => (made.push(a), a), memo = []
  const run = new AsyncFunction('audio', 'out', 'src', 'step', '__loop', '__out', code + '\n//# sourceURL=script.js')
  const base = r?.length ? keep(r.sound.clone()) : null, src = r && sources.get(r.names[0])
  try {
    // each run on copies of its own, which its edits change alone
    for (let n = 1; ; n++) {
      const out = base && keep(base.clone())
      if (out && r.markers?.length) out.markers = r.markers
      if (out && r.regions?.length) out.regions = r.regions
      const asked = { memo, at: 0, made: [], calls: [], short: false, waits: [] }, started = performance.now()
      const guard = () => { if (performance.now() - started > LOOP_LIMIT) throw new RangeError(`A loop ran for ${LOOP_LIMIT / 1000} s; stopped it.`) }
      let value, error = null
      try { value = await run(scoped(keep), measuring(out, 'out', asked), src ? measuring(keep(src.clone()), 'src', asked) : null, i => stepOf(steps, i, part(r, track), keep, asked), guard, x => new Out(x)) }
      catch (e) { error = e }
      if ((asked.short || asked.made.some(m => !m.awaited)) && n < RUNS) { await Promise.allSettled([...memo.map(m => m.promise), ...asked.waits]); continue }
      if (error) throw error
      if (value instanceof Out) value = value.value
      value = await settle(value)
      await Promise.allSettled(asked.calls.map(c => c.m.promise))
      const measured = asked.calls.filter(c => c.m.done && !c.m.error).map(({ m, j, ...c }) => ({ ...c, value: plain(j == null ? m.value : m.value?.[j]) }))
      return { value: plain(value), measured }
    }
  } finally { dispose(made) }
}
// An edit of the chain, as a measure reads it, `step(i)`, i its index in the page's steps (state's): its call, whether it
// is on; `before` and `after`, the sound as it enters it and as it leaves it, the chain rolled back to it as the Edits
// panel rolls back; `takes`, what it takes out, before less after, as its card's Δ (null where it changes the timing:
// before and after then don't line up); `where(t | { at, d })`, where a time or a range of the output was as the sound
// entered it, edits after it undone (null where it was not yet, or no longer, there). Times on before, after and takes
// are theirs. A stage not made yet (or the output's edits not yet wired, for where) stops the run, as a measure not made
// yet does, and the run goes again once it is.
function stepOf(steps, i, r, keep, asked) {
  const s = steps[i]
  if (!s) throw new RangeError(`No edit ${i}: the script has ${steps.length}${steps.length ? `, 0 to ${steps.length - 1}` : ''} (state's steps)`)
  const ready = script => {
    const got = script.promise ? script : staged(script)
    if (got.error) throw got.error
    if (got.value) return got.value
    asked.short = true; asked.waits.push(got.promise)
    throw new TypeError(`step(${i}) is still being made`)
  }
  const sound = (got, of) => {
    const a = keep(got.sound.clone())
    if (got.markers?.length) a.markers = got.markers
    if (got.regions?.length) a.regions = got.regions
    return measuring(a, of, asked)
  }
  // both made at once: the one read first is seldom read alone
  const after = s.after ?? s.before
  staged(s.before), staged(after)
  return {
    call: s.call, on: s.on,
    get before() { return sound(ready(s.before), `before ${s.call}`) },
    get after() { return sound(ready(after), `after ${s.call}`) },
    get takes() {
      if (!s.keeps) return null
      const a = ready(s.before), b = ready(after), key = `${s.before.code}\0${after.code}`
      if (a.sound.length !== b.sound.length || a.sound.channels !== b.sound.channels) return null
      if (!stages.has(key)) {
        const d = { promise: null }
        d.promise = Promise.all([a.sound.read(), b.sound.read()]).then(([x, y]) => { d.value = { sound: audio.from(x.map((c, ch) => c.map((v, k) => v - y[ch][k])), { sampleRate: a.sampleRate, ...KEEP }), sampleRate: a.sampleRate } }, error => { d.error = error })
        stages.set(key, d)
      }
      return sound(ready(stages.get(key)), `what ${s.call} takes out`)
    },
    where(at) {
      const got = ready(s.before), key = `${got.edits}:${JSON.stringify(at)}`
      if (!r?.instance) return null
      ready(wired(r))
      const places = r.places ??= new Map()
      if (!places.has(key)) places.set(key, placed(r.instance, at, got.edits))
      return places.get(key)
    }
  }
}
// An output's edits wired as a render wires them (audio.js autowire: its plugins loaded, their arguments named, its
// edits prepared), where() planning them at once: one kept (renders kept, past a reload too) was never rendered here,
// and a plugin it names may not have loaded. Made once, as a stage is: { value } once wired, { error }, else { promise }
const wired = r => {
  if (r.wired) return r.wired
  const w = r.wired = { promise: null }
  w.promise = r.instance[LOAD]().then(() => { w.value = true }, error => { w.error = error })
  return w
}
// `at`, a time or a range { at, d } of `full`'s output, where it was after its first `n` edits: marked on a copy, the
// edits after them undone, the mark kept to what it marked (fn/meta.js); a range's pieces as one span
function placed(full, at, n) {
  const range = at && typeof at === 'object', copy = full.clone(), label = '\u0000where'
  try {
    copy.mark(range ? { at: +at.at, duration: +(at.d ?? at.duration) } : +at, label)
    copy.undo(Math.max(0, copy.edits.length - n))
    if (!range) return copy.markers.find(m => m.label === label)?.time ?? null
    const pieces = copy.regions.filter(g => g.label === label)
    if (!pieces.length) return null
    const from = Math.min(...pieces.map(g => g.at)), to = Math.max(...pieces.map(g => g.at + g.duration))
    return { at: from, d: to - from }
  } finally { copy.dispose?.() }
}

// The stages step(i) reads, by their script: each made once as a run makes its output (made: from the longest of its starts
// kept, then kept with them), its samples kept with
// its markers and how many edits it has (and what a step takes out, by the pair it is the difference of); the oldest let go
// once they hold more than STAGED samples, all of them when a file changes. { value } once made, { error } if it failed,
// else { promise }
const STAGED = PREVIEW_LIMIT / 2
const stages = new Map()
function staged(script) {
  let s = stages.get(script.code)
  if (s) { stages.delete(script.code); stages.set(script.code, s); return s }
  s = { promise: null }
  s.promise = render(script).then(value => { s.value = value }, error => { s.error = error })
  stages.set(script.code, s)
  return s
  async function render({ code, names = [] }) {
    const created = [], track = a => (created.push(a), a), started = performance.now()
    const guard = () => { if (performance.now() - started > LOOP_LIMIT) throw new RangeError(`A loop ran for ${LOOP_LIMIT / 1000} s; stopped it.`) }
    try {
      for (const name of names) open(name)
      let a = await new AsyncFunction('audio', 'console', 'files', '__loop', '__out', code + '\n//# sourceURL=script.js')(scoped(track), QUIET, [...files.keys()], guard, out)
      if (a instanceof Out) a = a.master?.value ?? a.value
      if (!isAudio(a)) a = created.findLast(x => !x._?.disposed)
      if (!isAudio(a)) throw new Error('No sound at this edit')
      const { sound, sampleRate, markers, regions } = await made(a)
      let total = size({ sound })
      for (const [k, v] of [...stages].reverse()) if (v.value && (total += size(v.value)) > STAGED) stages.delete(k)
      return { sound, sampleRate, markers, regions, edits: a.edits.length }
    } finally { dispose(created) }
  }
}
const QUIET = Object.fromEntries(['log', 'info', 'debug', 'warn', 'error', 'table'].map(k => [k, () => {}]))

// A sound whose calls that answer later (a stat, silence(), detect(), read()…) are kept in `asked.memo` by their place in
// the run and what they asked: made once, such a call answers its value at once on the runs after, or a promise of it
// where the code took it as one (awaited, or .then). First made, it answers a promise, which read before it settles
// (`out.stat('melody').f0`, a sum, a loop over it) stops the run; one that failed throws its error where it is read. A
// measure's arrays are plain, as its answer shows them (a typed one maps to numbers alone), and stat([…]) answers each
// value by its name too, `.rms`, as a RegExp match carries `.index`. Each stat by its name (a list of them, each),
// silence() and detect() are noted in `asked.calls`.
const MEASURES = new Set(['stat', 'silence', 'detect']), THEN = new Set(['then', 'catch', 'finally'])
function measuring(a, of, asked) {
  if (!a) return a
  return new Proxy(a, {
    get(t, k) {
      const v = Reflect.get(t, k, t)
      if (typeof v !== 'function') return v
      if (THEN.has(k)) return v.bind(t)
      return (...args) => {
        const said = `${of}.${String(k)}(${args.filter(x => x !== undefined).map(shown).join(', ')})`, i = asked.at++
        let m = asked.memo[i]?.said === said ? asked.memo[i] : null
        if (!m) {
          const x = v.apply(t, args)
          if (!(x instanceof Promise)) return x
          const p = MEASURES.has(k) ? x.then(y => k === 'stat' && Array.isArray(args[0]) ? byName(arrays(y), args[0]) : arrays(y)) : x
          m = asked.memo[i] = { said, promise: p }
          m.promise.then(value => Object.assign(m, { done: true, value }), error => Object.assign(m, { done: true, error }))
          asked.made.push(m)
        }
        if (MEASURES.has(k)) note(asked.calls, of, k, args, m)
        return m.done && !m.error && !m.awaited ? m.value : later(m, asked)
      }
    }
  })
}
// A call not answered yet: a promise to await, which read before it settles stops the run (evaluate runs it again), and
// once failed throws its error. Its words, should the runs run out: what to write instead
const later = (m, asked) => new Proxy(m.promise, {
  get(t, k) {
    if (THEN.has(k)) return m.awaited = true, t[k].bind(t)
    if (m.error) throw m.error
    m.awaited = false, asked.short = true
    throw new TypeError(`${m.said} is a promise: await it first, (await ${m.said})${typeof k === 'symbol' ? '' : /^\d+$/.test(k) ? `[${k}]` : `.${k}`}`)
  }
})
const note = (calls, of, k, args, m) => {
  const [name, opts] = k === 'stat' ? args : [k, args[0]]
  if (Array.isArray(name)) name.forEach((n, j) => calls.push({ of, name: n, opts: where(opts), m, j }))
  else calls.push({ of, name, opts: where(opts), m })
}
// an argument as the call's words say it: a sound by what it is, samples by how many
const shown = x => { try { return JSON.stringify(x, (k, v) => v instanceof Promise ? 'a promise' : isAudio(v) ? 'audio' : ArrayBuffer.isView(v) ? `${v.length} samples` : v)?.replace(/"/g, "'") ?? String(x) } catch { return '…' } }
// stat([names]) answers by position; its values by name too, where a name is no array's own (`length`)
const byName = (list, names) => Object.assign(list, Object.fromEntries(names.map((n, i) => [n, list[i]]).filter(([n]) => typeof n === 'string' && !(n in list))))
// A value with its typed arrays plain, through arrays and plain objects
function arrays(v, depth = 0) {
  if (ArrayBuffer.isView(v) && !(v instanceof DataView)) return Array.from(v)
  if (depth > 12 || v == null || typeof v !== 'object') return v
  if (Array.isArray(v)) return v.map(x => arrays(x, depth + 1))
  return Object.getPrototypeOf(v) === Object.prototype ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, arrays(x, depth + 1)])) : v
}
// where a stat was taken: its range, its bins, its channel
const where = (o = {}) => o && typeof o === 'object' ? Object.fromEntries(['at', 'd', 'duration', 'bins', 'channel'].filter(k => o[k] != null).map(k => [k, o[k]])) : {}
// A value with every promise in it awaited, through arrays and plain objects
async function settle(v, depth = 0) {
  if (v instanceof Promise || v && typeof v.then === 'function' && !isAudio(v)) v = await v
  if (depth > 12 || v == null || typeof v !== 'object' || isAudio(v) || ArrayBuffer.isView(v)) return v
  if (Array.isArray(v)) return Promise.all(v.map(x => settle(x, depth + 1)))
  if (Object.getPrototypeOf(v) !== Object.prototype) return v
  return Object.fromEntries(await Promise.all(Object.entries(v).map(async ([k, x]) => [k, await settle(x, depth + 1)])))
}
// A value as JSON carries it: arrays whole, typed or not, numbers to 7 digits, those JSON has no word for as text (an
// output's silence is -Infinity dB); a sound, what it is
function plain(v, depth = 0) {
  if (typeof v === 'number') return Number.isInteger(v) ? v : Number.isFinite(v) ? +v.toPrecision(7) : String(v)
  if (typeof v === 'bigint') return String(v)
  if (v == null || typeof v !== 'object') return typeof v === 'function' ? undefined : v
  if (depth > 12) return null
  if (isAudio(v)) return { duration: v.duration, channels: v.channels, sampleRate: v.sampleRate }
  if (ArrayBuffer.isView(v) || Array.isArray(v)) return Array.from(v, x => plain(x, depth + 1) ?? null)
  if (v instanceof Map) v = Object.fromEntries(v)
  if (v instanceof Error) return { error: v.message }
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x, depth + 1)]))
}

// A plugin's parameters, from its manifest; null for built-in ops and unknown names.
async function describe({ name }) {
  if (!audio.plugins[name]) return { params: null }
  if (!audio.op(name)) await audio.use(name)
  const op = audio.op(name)
  const spec = op?.plugin?.params || op?.atom?.params || null
  return { params: spec && JSON.parse(JSON.stringify(spec)) }
}

const handlers = {
  // files' lengths, s, each opened as a script opens it; null where one won't open: where a take ends (editor.js places)
  lengths: ({ names }) => Promise.all(names.map(async name => { try { const a = open(name); await a.ready; return a.duration } catch { return null } })).then(lengths => ({ lengths })),
  // a file changed: what was made of it goes
  file: async ({ name, data }) => {
    const was = sources.get(name)
    if (was) for (const k of await kept.keys()) if (k.startsWith(`${idOf(was)}|`)) kept.delete(k)
    data ? files.set(name, data) : files.delete(name); forget(name); stages.clear(); return {}
  },
  // Stop, in tab `tab`: its output streaming stops, and the script running for it makes none; those whole stay, and the
  // other tabs' go on. Held: a pass of its own runs, which nothing but the worker's end stops
  stop: ({ id, tab = null }) => {
    stopped.set(tab, id); newest.delete(tab)
    for (const r of outputs.values()) if (!r.done && r.tab === tab) drop(r)
    for (const [k, r] of [...paused]) if (r.tab === tab) unpause(k)
    return { held: [...passes].some(p => p.tab === tab) }
  },
  run: execute, cues, contour: curve, notes, listen, facts, threshold, kind, chords, wav, export: exporting, describe, check: checking, voice, samples, heard: levelsHeard, eval: evaluate,
  // a tab closed: its output goes
  close: ({ tab }) => { newest.delete(tab); stopped.delete(tab); for (const r of outputs.values()) if (r.tab === tab) drop(r); for (const [k, r] of [...paused]) if (r.tab === tab) unpause(k); return {} },
  // a script's sound whole, as the edits make it there (the chain flattened up to a step): from the renders kept, as a
  // step(i) is made, its markers with it
  bake: async script => {
    const s = staged(script)
    await s.promise
    if (s.error) throw s.error
    const { sound, sampleRate, markers, regions } = s.value
    return { channels: await sound.read(), sampleRate, markers, regions }
  }
}
self.onmessage = async ({ data }) => {
  // a page adopting a voice hands audio/worker's host a port: the host's (loaded after this listener, it hears it after)
  if (data?.['@audio']) return
  // a run taken: the worker is not held (engine.js HELD)
  if (data.type === 'run') post({ id: data.id, event: 'taken' })
  let reply
  try { reply = await handlers[data.type](data) }
  catch (error) { reply = { error: failure(error) } }
  const transfer = data.type === 'bake' || data.type === 'samples' ? reply.channels?.map(c => c.buffer) : data.type === 'heard' ? reply.leaves?.map(l => l.buffer) : data.type === 'export' ? reply.files?.map(f => f.bytes.buffer) : data.type === 'wav' && reply.bytes ? [reply.bytes.buffer] : []
  post({ id: data.id, ...reply }, transfer || [])
}
