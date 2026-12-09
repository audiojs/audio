/**
 * Plan — non-destructive edit pipeline.
 * Intercepts create/run/read/stream to track and materialize edits.
 */

import audio, { readPages, copyPages, walkPages, missed, parseTime, named, fromEnd, LOAD, READ, emit, resolveChannels, pickChannels, xfade, correlation, arrived, fingerprint, hostOp, positional, blame, jsonable, FORM } from './core.js'
import { isCurve, fixed, what } from './batch.js'

let fn = audio.fn
let ops = {}

// ── Segments: [from, count, to, rate?, ref?, interp?, env?] ──────
// interp: optional `(src, target, tOff, n, rate, phase) => void` for custom
//   interpolation. May expose `.margin` (samples of context needed each side).
//   Falls back to built-in linear when omitted.
// env: fade envelope, flat pairs [p0, p1, …] of fade phase at the segment's start and
//   end, linear in between; gain Π sin(p·π/2). An envelope segment is summed into the
//   output instead of written: a fade-out and a fade-in over the same span are an
//   equal-power crossfade (cos² + sin² = 1), the DAW clip-fade model.
export function seg(from, count, to, rate, ref, interp, env) {
  let s = [from, count, to]
  if (rate != null && rate !== 1) s[3] = rate
  if (ref !== undefined) s[4] = ref
  if (interp) s[5] = interp
  if (env) s[6] = env
  return s
}

/** The sub-range [at, at + n) (output coords) of segment s, written at `to`: same source,
 *  ref and interpolation, envelope cut to the sub-range. Time-scaling ops pass the new
 *  `count` and `rate`; `flip` reverses the read (rate sign and envelope direction). */
export function subSeg(s, at, n, to, count = n, rate = s[3], flip = false) {
  let e = s[6], env
  if (e) {
    let u = (at - s[2]) / s[1], v = (at + n - s[2]) / s[1]
    env = []
    for (let k = 0; k < e.length; k += 2) {
      let a = e[k] + (e[k + 1] - e[k]) * u, b = e[k] + (e[k + 1] - e[k]) * v
      env.push(flip ? b : a, flip ? a : b)
    }
  }
  return seg(segSrcStart(s, at, n), count, to, flip ? -(rate || 1) : rate, s[4], s[5], env)
}

/** An envelope segment cut to where it dominates (gain ≥ √½, the equal-power midpoint),
 *  as a plain segment (null if never): the span where its source, not its crossfade
 *  partner's, is what's heard. Marker/region projection maps through this. */
export function dominant(s) {
  let e = s[6], N = 64, i0 = -1, i1 = -1
  if (!e) return s
  for (let i = 0; i < N; i++) {
    let u = (i + 0.5) / N, g = 1
    for (let k = 0; k < e.length; k += 2) g *= Math.sin((e[k] + (e[k + 1] - e[k]) * u) * Math.PI / 2)
    if (g >= Math.SQRT1_2 - 1e-9) { if (i0 < 0) i0 = i; i1 = i + 1 }
  }
  if (i0 < 0) return null
  let a = s[2] + Math.round(i0 / N * s[1]), b = s[2] + Math.round(i1 / N * s[1])
  return b > a ? subSeg(s, a, b - a, a).slice(0, 6) : null
}

/** Fade a rebased span of segments (output [0, len)) from phase p0 to p1: 1 → 0 fades
 *  out, 0 → 1 fades in; composes with any envelope already there. */
export function fadeSegs(segs, len, p0, p1) {
  return segs.map(s => {
    let n = s.slice(), u = s[2] / len, v = (s[2] + s[1]) / len
    n[6] = [...(s[6] || []), p0 + (p1 - p0) * u, p0 + (p1 - p0) * v]
    return n
  })
}

/** Source start sample for the sub-range [iStart, iStart+n) of segment sg (output coords).
 *  Reversed segments (rate < 0) read tail-first, so the sub-range anchors at the far end. */
export function segSrcStart(sg, iStart, n) {
  let rate = sg[3] || 1, absR = Math.abs(rate)
  return rate < 0
    ? sg[0] + (sg[1] - (iStart - sg[2]) - n) * absR
    : sg[0] + (iStart - sg[2]) * absR
}

/** Slice segments to the output range [off, off+len), rebased to 0. Rate-sign correct. */
export function sliceSegs(segs, off, len) {
  let r = [], end = off + len
  for (let s of segs) {
    let a = Math.max(s[2], off), b = Math.min(s[2] + s[1], end)
    if (a < b) r.push(subSeg(s, a, b - a, a - off))
  }
  return r
}

/** Rewrite the [at, at+len) output range of segs through fn(subSegs), shifting the tail. */
export function spliceSegs(segs, at, len, fn) {
  let total = planLen(segs)
  at = Math.max(0, Math.min(at, total))
  len = Math.max(0, Math.min(len ?? total - at, total - at))
  if (!len) return segs
  let mid = fn(sliceSegs(segs, at, len))
  let midLen = planLen(mid)
  let r = sliceSegs(segs, 0, at)
  for (let s of mid) { let n = s.slice(); n[2] += at; r.push(n) }
  for (let s of sliceSegs(segs, at + len, total - at - len)) { let n = s.slice(); n[2] += at + midLen; r.push(n) }
  return r
}

// ── Edit array: ['type', opts] ─────────────────────────────────────
// Normalized shape: compact tuple with options object only.
// e[0] = type, e[1] = opts (named params + range opts + extras)

// ── Range Helpers ────────────────────────────────────────────────

/** Normalize an offset in samples: negative = from-end, clamp to [0, total]. dflt used when offset is null. */
export function planOffset(offset, total, dflt = 0) {
  let s = offset ?? dflt
  if (s < 0) s = total + s
  return Math.min(Math.max(0, s), total)
}

/** An edit's own dry/wet where its op has none: `mix`, how much of its output is heard, 1 (all of it, the default) to 0
 *  (its input as it came), a number, a curve {t, v} or t => share over its input's time. Null where it is all of it, or
 *  the op's own param (an effect's dry/wet). */
function ownMix(desc, o) {
  let m = o?.mix
  return m == null || m === 1 || desc?.params?.includes('mix') ? null : m
}

/** A mix the engine can take: a share 0..1, a curve or a function, on an op that keeps the timeline and the channels
 *  (the output and the input line up sample for sample; an op whose width depends on what it hosts, chKeeps, is
 *  checked where it compiles), on chosen channels as widthOf has it. Throws what is wrong. */
function mixable(name, m, desc, channel) {
  if (!(typeof m === 'function' || isCurve(m) || m >= 0 && m <= 1)) throw new RangeError(`${name}: mix is a share, 0 to 1, a curve { t, v } or t => share, not ${JSON.stringify(m)}`)
  if (m !== 1 && (desc?.plan || reshapes(desc, channel) || desc?.frames)) throw new TypeError(`${name}: mix blends an edit's output with its input, so it is for edits that keep the timeline and the channels`)
}

/** Whether an edit of op `desc` on `channel` runs in place: on chosen channels a processor audio hosts that keeps the
 *  timeline reads and writes those alone (core.js hostOp refuses a choice of a count it does not take and make) */
const inPlace = (desc, channel) => channel != null && !!desc?.plugin && !desc.frames

/** Whether an edit of op `desc` on `channel` changes the channel count whatever it is fed (an op whose width depends on
 *  what it hosts, chKeeps, changes it only on some: renderWidth): what a call refuses a range or a mix for */
const reshapes = (desc, channel) => !!desc?.ch && !desc.chKeeps && !inPlace(desc, channel)

/** The channels an edit of op `desc` leaves of `n`, `ctx` what its width hook reads: the hook's, but one in place
 *  (inPlace) leaves them as they are */
function widthOf(desc, n, channel, ctx) {
  return desc?.ch && !inPlace(desc, channel) ? desc.ch(n, ctx) || n : n
}

/** The channels edit `[type, o]` leaves of `n` where it renders, as a stage (initProcs) or whole: an op whose width
 *  depends on what it hosts (chKeeps: a plugin) takes a range or a mix only where it keeps the width; refused, it is
 *  named as written (a hidden op renders the edit of the op it is named after: _haas, a tailed processor's, haas's),
 *  with the way through: the sound made as wide first */
function renderWidth(type, desc, n, o, ctx) {
  let w = widthOf(desc, n, o.channel, ctx)
  if (w !== n && desc.chKeeps && (o.at != null || o.duration != null || ownMix(desc, o) != null)) {
    let as = desc.hidden ? type.replace(/^_/, '') : type, why = o.at != null || o.duration != null ? 'a range keeps the channel count, and this changes it' : 'mix blends the output with the input, and this changes the channel count'
    throw new TypeError(`${as}: ${why} (${n} → ${w}); make the sound ${w === 2 ? 'stereo' : `${w} channels`} first: a.remix(${w})`)
  }
  return w
}

/** Compute [start, end] sample range from a process ctx (at/duration) over a buffer of given len. */
export function opRange(ctx, len) {
  let sr = ctx.sampleRate
  // ctx.at is block-relative (the engine passes at − blockOffset). When unset, the op
  // anchors at absolute 0 — i.e. blockOffset samples before this block — otherwise a
  // position-dependent op (mix/write/crossfade source offset) restarts every block.
  let s = ctx.at != null ? Math.round(ctx.at * sr) : -Math.round((ctx.blockOffset || 0) * sr)
  return [s, ctx.duration != null ? s + Math.round(ctx.duration * sr) : len]
}

/** An op's range on the timeline, in samples: [a0, a1), as the engine hands it over (`at` relative to this block), for
 *  an op that keeps state across blocks; a duration alone from 0, as opRange reads it; unranged, the whole timeline. */
export function rangeOf(ctx) {
  let sr = ctx.sampleRate
  if (ctx.at == null && ctx.duration == null) return [-Infinity, Infinity]
  let a0 = ctx.at != null ? Math.round((ctx.at + (ctx.blockOffset || 0)) * sr) : 0
  return [a0, ctx.duration != null ? Math.max(a0, 0) + Math.round(ctx.duration * sr) : Infinity]
}

// ── Op Registration ─────────────────────────────────────────────

function isOpts(v) {
  // a breakpoint curve {t, v} is a positional param value, not an options bag
  return v != null && typeof v === 'object' && !Array.isArray(v) && !ArrayBuffer.isView(v) && !v.pages && !v.getChannelData && !isCurve(v)
}

/** Map positional args to named params on ctx. */
function mapParams(params, args, ctx) {
  if (params) for (let i = 0; i < params.length && i < args.length; i++) {
    if (params[i].startsWith('...')) { ctx[params[i].slice(3)] = args.slice(i); break }  // rest: the remaining args
    ctx[params[i]] = args[i]
  }
}

/** Normalize edit options: parse time fields and sample aliases. A time no render can hold (±Infinity, NaN, as a number
 *  or as text) refused naming op `type` (finite) */
function normalizeOpts(opts, sr, type) {
  let o = isOpts(opts) ? { ...named(opts) } : {}
  if (o.at != null) o.at = time(type, 'at', o.at)
  if (o.duration != null) o.duration = time(type, 'duration', o.duration)
  if (o.offset != null) { o.at = finite(type, 'offset', o.offset) / sr; delete o.offset }
  if (o.length != null) { o.duration = finite(type, 'length', o.length) / sr; delete o.length }
  return o
}
const time = (type, k, v) => typeof v === 'number' || numeric(v) ? (finite(type, k, v), parseTime(v)) : parseTime(v)

// ── Values a render can hold ─────────────────────────────────────

/** The ops this package registers, marked by audio.js once its modules have run: their edits' values are judged at the
 *  call (judge); an op the user registers, or one in place of a built-in, takes what it is given */
export const builtin = new WeakSet()

/** The longest a sound can be, in samples: its positions are whole sample counts in doubles, exact to 2^53 − 1, which
 *  is also the longest a typed array can be (ECMA-262 ToIndex) */
export const LONGEST = Number.MAX_SAFE_INTEGER

/** Text a number is written in (' -Infinity', '1e999', '0.5'); a word ('linear', 'inf', '300hz') is not */
const numeric = v => typeof v === 'string' && v.trim() !== '' && !Number.isNaN(+v)

/** What option `k` of op `d` takes beyond finite numbers, as the op declares it (`nonfinite`: option → { value: what it
 *  means }, or true for an option it does not read as a number, samples or a function's own; a function of the option
 *  and the options giving either; true for the whole op) */
const means = (d, k, o) => { let nf = d?.nonfinite; return typeof nf === 'function' ? nf(k, o) : nf === true || nf?.[k] }

/** What an option takes, as a refusal says it: of a value itself, or of one an array or an object of it holds */
const takes = (ok, held) => `${held ? 'holds finite numbers' : 'is a finite number'}${ok && ok !== true ? Object.entries(ok).map(([v, m]) => ` or ${v} (${m})`).join('') : ''}`

/** The one form every value no render can hold is refused in: `op: option is what it takes, not the value` (a value it
 *  holds: `op: option holds finite numbers, not the value`), text quoted, `why` after it (where, in a function) */
export const refuse = (type, k, what, v, why = '') => new RangeError(`${type}: ${k} ${what}, not ${typeof v === 'string' ? `'${v}'` : String(v)}${why}`)

/** `v` as option `k` of op `type` reads it: a number, text as the number it is (Number), finite or a value the op declares
 *  (`ok`, from means), else refused. An op that reads text later than the call (a filter's freq) refuses it where it
 *  reads it, by this */
export function finite(type, k, v, ok, why = '', held = false) {
  let n = typeof v === 'number' ? v : Number(v)
  if (Number.isFinite(n) || ok && ok !== true && String(n) in ok) return n
  throw refuse(type, k, takes(ok, held), v, why)
}

/** An edit's values judged at the call, after its options are normalized (its times parsed, values by position placed):
 *  every number in them, text that is one, a curve's points, through arrays and plain objects; a sound, samples (a
 *  typed array), a function and a word are not read here (a function's values are, as the render reads them:
 *  applyProcs). Nothing is made: a value is read once, in place */
function judge(type, o) {
  let d = ops[type]
  if (!builtin.has(d) || d.nonfinite === true) return
  for (let k in o) if (k !== 'args') { let ok = means(d, k, o); if (ok !== true) read(type, k, o[k], ok) }
  // values by position (a.run(['pad', { args: [1] }])), read as the params they are placed in once the edit runs
  if (Array.isArray(o.args)) {
    let p = positional(d, o.args)
    for (let i = 0; i < o.args.length; i++) {
      let k = p[Math.min(i, p.length - 1)]?.replace(/^\.\.\./, '') ?? 'args', ok = means(d, k, o)
      if (ok !== true) read(type, k, o.args[i], ok)
    }
  }
}
// a value nested deeper than DEEP is not read: an object that holds itself (an app's own among an op's options) stops
// there, nothing made to tell it
const DEEP = 32
function read(type, k, v, ok, depth = 0) {
  if (typeof v === 'number') return finite(type, k, v, ok, '', depth > 0)
  if (typeof v === 'string') return numeric(v) && finite(type, k, v, ok, '', depth > 0)
  if (v === null || typeof v !== 'object' || ArrayBuffer.isView(v) || v.pages || v.getChannelData || depth > DEEP) return
  if (isCurve(v)) return points(type, k, v.t, ok) || points(type, k, v.v, ok)
  if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) read(type, k, v[i], ok, depth + 1); return }
  let p = Object.getPrototypeOf(v)
  if (p === Object.prototype || p === null) for (let j in v) read(type, k, v[j], ok, depth + 1)
}
// A curve's points, plain or typed: each a finite number. A curve is interpolated in its values' own unit, so a point at
// -Infinity dB holds the segment to it at -Infinity from its start: no fade, and no meaning of the op's
function points(type, k, xs, ok) {
  for (let i = 0; i < xs.length; i++) {
    let x = xs[i], n = typeof x === 'number' ? x : Number(x)
    if (Number.isFinite(n)) continue
    let m = ok && ok !== true && ok[String(n)]
    throw refuse(type, k, 'is a curve of finite numbers', x, m ? ` (${m}: ${n} as the value itself, a fade to ramp to it)` : '')
  }
}

/** The length the timeline holds after edit `type` (its options `o`), `n` samples: past LONGEST, or not a number, an error
 *  naming the op and the options that made it, where the length is derived (its first length, duration or read) */
function long(n, type, o) {
  if (n <= LONGEST) return
  let ks = Object.keys(o).filter(k => !['at', 'duration', 'channel'].includes(k) && (typeof o[k] === 'number' || typeof o[k] === 'string' || ArrayBuffer.isView(o[k])))
  throw new RangeError(`${type}: ${ks.join(', ') || 'its options'} ${ks.length > 1 ? 'are values' : 'is a value'} that keep${ks.length > 1 ? '' : 's'} the sound within ${LONGEST} samples, not ${ks.map(k => shown(o[k])).join(', ')}`)
}

// An edit as its refusal shows it: an array's items in turn, options as { … }, any other value as batch.js `what` names
// it (a number as written, a string quoted, a sound by its kind, not its samples)
const shown = v => Array.isArray(v) ? `[${v.map(shown).join(', ')}]` : isOpts(v) ? '{ … }' : what(v)

/** A name an op had before, each to the one it has now, kept till the major it leaves with. The old name is the new
 *  one everywhere an op is named: its method (a.auto()), an edit of that name (run()'s, a document's, the command
 *  line's), a plan asked by it; said once a process, as a deprecation (Node's own warning, --no-deprecation silences
 *  it; a page's console).
 *    auto → enhance (2.20; the word said nothing of what it does): to go with 3.0 */
export const RENAMED = { auto: 'enhance' }
const told = new Set()
export function renamed(name) {
  if (!Object.hasOwn(RENAMED, name)) return name
  let now = RENAMED[name], said = `audio: ${name}() is ${now}() now; ${name}() goes with audio 3`
  if (!told.has(name)) { told.add(name); if (typeof globalThis.process?.emitWarning === 'function') globalThis.process.emitWarning(said, 'DeprecationWarning'); else console.warn(said) }
  return now
}
for (let was in RENAMED) fn[was] = function(...a) { return this[renamed(was)](...a) }

/** Normalize an edit to compact ['type', opts] storage form. Accepts ['type'] or ['type', opts], anything else an
 *  error showing that form. An op whose options name another op to do it (`via`: a stretch's method, its algorithm's
 *  own op) gives that op's edit in its place: the edit is that op's from then on, its module the only one loaded for
 *  it (audio.js autowire). An op that settles its options (`settle`: a contract plugin's units and fixed params) does
 *  so here, so a wrong one throws at the call. */
function normalizeEdit(edit, sr, call = false) {
  // a trailing undefined is one not passed, as a method's argument is: ['gain', { value: -6 }, undefined] is the edit
  // without it
  if (Array.isArray(edit)) {
    let n = edit.length
    while (n > 1 && edit[n - 1] === undefined) n--
    if (n < edit.length) edit = edit.slice(0, n)
  }
  let [type, opts] = Array.isArray(edit) ? edit : []
  if (typeof type === 'string' && Object.hasOwn(RENAMED, type)) edit = [type = renamed(type), ...edit.slice(1)]
  // after the name, one object of options: values past it or in its place would be dropped and the op render its
  // defaults (a.run(['compressor', -30, 8])); values by position go in it as `args`, mapped as a call's arguments are,
  // and the error shows that form only for an op that takes them (one with params, or a registry op not loaded yet):
  // autowire maps `args` onto params alone, so ['reverse', { args: [5] }] would drop the 5 as silently
  if (typeof type !== 'string' || edit.length > 2 || opts != null && !isOpts(opts)) {
    let vals = typeof type === 'string' ? edit.slice(1) : [], takes = !ops[type] || ops[type].params?.length > 0
    throw new TypeError(`audio.run: an edit is [name] or [name, options]${takes && vals.length && !vals.some(isOpts) ? `, values by position in options.args: ['${type}', { args: ${shown(vals)} }]` : ''}, not ${shown(edit)}`)
  }
  let o = normalizeOpts(opts || {}, sr, type)
  // the edit a call makes, judged as it is called (an edit an op emits is the op's own)
  if (call) judge(type, o)
  ops[type]?.settle?.(o)
  return ops[type]?.via?.(o) ?? [type, o]
}

// A whole op's range rendered: read with 100 ms either side, set back with 10 ms crossfades
const SEAM_CONTEXT = 0.1, SEAM = 0.01

/** Channel `c` with its range [s0, s1) in place of `m`, the range as an op made it (`n` samples long): each seam
 *  crossfaded from the audio as it was, which goes on past the range's start and comes in before its end, at the
 *  constant power the two signals' correlation there asks (out of phase, as unrelated), so neither clicks nor swells */
function seamed(c, m, n, s0, s1, sr) {
  let y = new Float32Array(c.length - (s1 - s0) + n), x = Math.min(Math.round(SEAM * sr), n >> 1, s1 - s0)
  y.set(c.subarray(0, s0)); y.set(m, s0); y.set(c.subarray(s1), s0 + n)
  let ri = correlation(c.subarray(s0), m, x), ro = correlation(m.subarray(n - x), c.subarray(s1 - x), x)
  for (let i = 0; i < x; i++) {
    let [di, mi] = xfade((i + .5) / x, ri), [mo, dout] = xfade((i + .5) / x, ro)
    y[s0 + i] = di * c[s0 + i] + mi * (m[i] ?? 0)
    y[s0 + n - x + i] = mo * (m[n - x + i] ?? 0) + dout * c[s1 - x + i]
  }
  return y
}

/** A range of a whole signal `n` samples long, [a, b) in samples, as `at` (negative: from the end) and `duration` say */
export function spanOf(n, at, duration, sr) {
  let a = at == null ? 0 : Math.max(0, Math.min(n, Math.round((at < 0 ? n / sr + at : at) * sr)))
  return [a, duration == null ? n : Math.min(n, a + Math.round(duration * sr))]
}

/** Detect functions deeply so non-serializable edits can be omitted from JSON.
 *  Own keys only; audio-instance refs serialize via their own toJSON, typed arrays as data. */
function hasFunction(v, seen = new Set()) {
  if (typeof v === 'function') return true
  if (!v || typeof v !== 'object') return false
  if (v.pages || ArrayBuffer.isView(v)) return false
  if (seen.has(v)) return false
  seen.add(v)
  if (Array.isArray(v)) return v.some(x => hasFunction(x, seen))
  for (let k of Object.keys(v)) if (hasFunction(v[k], seen)) return true
  return false
}

/** Register/query op: audio.op(name, descriptor|process|processor). A contract processor (a function with its own
 *  `params`) is hosted under the name given (core.js hostOp), replacing what had it, as any op given a name does */
audio.op = function(name, arg1, arg2, arg3) {
  if (!arguments.length) return ops
  if (arguments.length === 1) return ops[name]
  if (arguments.length === 2 && typeof arg1 === 'function' && Object.hasOwn(arg1, 'params') && typeof arg1.params === 'object') return hostOp(arg1, name)

  // Normalize to descriptor object
  let desc
  if (typeof arg1 !== 'function') {
    desc = arg1
  } else {
    let plan, opts
    if (typeof arg2 === 'function') { plan = arg2; opts = arg3 }
    else opts = arg2
    desc = { process: arg1 }
    if (plan) desc.plan = plan
    if (opts) Object.assign(desc, opts)
  }

  if (!desc.hidden) opMethods(name)
  ops[name] = desc
}

/** Op `name` as an instance method, made once: a[name](), unless the instance has a method of its own by that name;
 *  another op's camelCase there (below) gives way to the op of the name. A name a script cannot write after a dot (a
 *  dashed id: a['transient-shaper']()) is the same method under its camelCase too (a.transientShaper(), the edit
 *  recorded under the name), unless that is a method already (an instance's own, another op's) */
export function opMethods(name) {
  if (!fn[name] || fn[name].op != null && fn[name].op !== name) fn[name] = opMethod(name)
  let alias = name.replace(/-+(.)/g, (_, c) => c.toUpperCase())
  if (alias !== name && /^[A-Za-z_$][\w$]*$/.test(alias) && !fn[alias]) fn[alias] = fn[name]
}

/** Instance method for op `name`: the edit its call makes (callEdit), run */
export function opMethod(name) {
  let method = function(...a) { return this.run(callEdit(name, a)) }
  method.op = name  // an op's method, not an instance's own (read, save): a processor may take the name of the one only
  return method
}

/** The edit a call `name(...a)` makes, [name, options], as its method makes it and a recipe's stage lands. Positional
 *  args map to the op's params at call time (a `...rest` param takes the remaining ones; a sound first, a keyed
 *  processor's key: core.js positional); an op not registered yet (a registry plugin still to load) keeps them as
 *  `args`, mapped once it loads. More positional args than params is an error, not a silent drop: an op without params
 *  takes options only. */
export function callEdit(name, a) {
  a = [...a]
  // an argument passed as undefined is one not passed (options handed on by a caller that has none)
  while (a.length && a.at(-1) === undefined) a.pop()
  let hasOpts = a.length && isOpts(a.at(-1))
  let o = hasOpts ? { ...named(a.pop()) } : {}
  let d = ops[name]
  if (d) {
    let p = positional(d, a)
    if (!p.at(-1)?.startsWith('...') && a.length > p.length)
      throw new TypeError(p.length ? `${name}: expected at most ${p.length} argument${p.length === 1 ? '' : 's'} (${p.join(', ')}), got ${a.length}` : `${name}: takes options ({ at, duration, … }), not positional arguments`)
    mapParams(p, a, o)
  }
  else if (a.length) o.args = a
  // NaN refused at the call: a built-in's values by the shared check (judge) where it reads them; an option it does not
  // read (a native plugin's own parameter, a function's own option) and another op's (a registry processor, the
  // user's) as given
  for (let k in o) if (typeof o[k] === 'number' && Number.isNaN(o[k]) && (!builtin.has(d) || means(d, k, o) === true)) throw new RangeError(`${name}: ${k} is NaN`)
  if (reshapes(d, o.channel) && (o.at != null || o.duration != null)) throw new TypeError(`${name}: range options not supported for channel-changing ops`)
  if (o.mix != null && !d?.params?.includes('mix')) mixable(name, o.mix, d, o.channel)
  return [name, o]
}


// ── Groups and recipes ──────────────────────────────────────────

// A group is edits that go together under a name: a recipe applied, a preset, a hand's own. In the edit list it is two
// markers round them, ['group', { name }] and ['end'], which change nothing of the sound: a document, the command line
// (`group NAME … end`) and the editor's chain hold a group as they hold its edits, each edit to look at, change or take
// out. Written with a callback, a.group('name', a => a.highpass(40).limiter(-1)), the markers stand round what the
// callback calls; with none, a.group('name') opens one and a.end() closes it, and one never closed runs to the last edit.
// A recipe decides the edits: it measures a sound and plans ordinary ops for it (an op does one named thing; what
// decides for you is a plan). Called, it lands as a group of those ops, named for it, in its place among the edits. A
// plan is data, { stages: [{ op, args, call, why }], code, … }: what lands, each stage's call as a script writes it and
// why it is there, `code` the group to paste in the recipe's place. A group's callback may be a recipe of its own: an
// async one measures the sound that reaches it (await a.stat(…)) and calls what it finds wanted, and lands as a
// registered recipe does, once the sound is there.

/** An edit still to land: a recipe's, or a group whose callback is still to run (plan: its callback) */
const lands = e => !!ops[e[0]]?.recipe || e[0] === 'group' && typeof e[1]?.plan === 'function'
const pending = a => !!a.edits?.some(lands)
// a group's markers, round `edits`
const grouped = (name, edits) => [['group', name == null ? {} : { name: String(name) }], ...edits, ['end', {}]]
// a callback's first run, made where the group was called: its view and what it returned, for the landing to take up
// where the edits before it are the same still
const FIRST = new WeakMap()

/** A group: a.group('name', a => a.highpass(40).limiter(-1)), the edits the callback calls between its two markers.
 *  The callback is given the sound as the edits so far leave it (a view of it: what it measures there is that sound's,
 *  what it calls there the group's edits). One that returns a promise (an async callback, measuring: await
 *  a.stat('loudness')) lands once the sound is there, before anything of it renders or where the instance is awaited,
 *  as a recipe does. With no callback, a.group('name') opens a group and a.end() closes it. */
fn.group = function(name, plan) {
  if (typeof name === 'function') [name, plan] = [undefined, name]
  if (typeof plan !== 'function') return this.run(grouped(name, [])[0])
  let n = this.edits.length, view = inputOf(this, n), out = plan(view)
  if (out instanceof Promise) {
    // (a rejection is the landing's to throw, where it is awaited)
    out.catch(() => {})
    let e = ['group', { ...name != null && { name: String(name) }, plan }]
    FIRST.set(e, { view, out, n })
    pushEdit(this, e)
    waits(this)
    return this
  }
  for (let e of grouped(name, view.edits.slice(n))) { pushEdit(this, e); if (lands(e)) waits(this) }
  return this
}
/** The group open closed: a.group('name').highpass(40).end() */
fn.end = function() {
  if (this.edits.reduce((n, [t]) => t === 'group' ? n + 1 : t === 'end' ? Math.max(0, n - 1) : n, 0) < 1) throw new TypeError('end: no group is open: a.group(name) opens one')
  return this.run(['end', {}])
}

// the markers as ops: they change nothing (each rewritten into no edit at all); their methods are the two above
audio.op('group', { params: ['name'], expand: () => false })
audio.op('end', { expand: () => false })

/** Register a recipe, or ask for one: audio.recipe(name, plan, { params, measures }). `plan(pcm, sampleRate, opts, say)`
 *  → { stages: [{ op, args, why }], … } or its promise: `pcm` the sound as the edits before the recipe leave it, over
 *  its `at` and `duration`, the channels its `channel` picks; `say(parts)` tells the instance's 'doing' listeners what
 *  it is working on. Each stage carries the recipe's `at`, `duration` and `channel`. One that measures nothing
 *  (`measures: false`) is `plan(opts)`, and lands at the call; one that measures lands once the sound is there, before
 *  anything of it renders (read, stream, save, a stat) or where the instance is awaited. `params`: the options its
 *  values by position name, as an op's do. audio.recipe() names them all; audio.recipe(name) gives one. */
audio.recipe = function(name, plan, { params = [], measures = true, ...rest } = {}) {
  if (!arguments.length) return Object.keys(ops).filter(k => ops[k].recipe)
  if (arguments.length === 1) return ops[name]?.recipe ? ops[name] : undefined
  audio.op(name, { ...rest, params, recipe: plan, measures, process: unlanded(name) })
}
// a recipe's edit never renders: it lands first. Until it has, a sound counts it as keeping its length and channels
const unlanded = name => () => { throw new Error(`${name}: a recipe lands as its group of edits before anything renders, and this one has not: read(), stream() or save() the sound, or await it`) }

/** A value as a call writes it: text quoted, a sound by the file it opened (`audio('ref.wav')`, else `ref`), arrays and
 *  plain objects of those, a number as JavaScript prints it (−0 as 0) */
export function literal(v) {
  if (typeof v === 'string') return `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
  if (typeof v === 'number') return Object.is(v, -0) ? '0' : String(v)
  if (v?.pages) return typeof v.source === 'string' ? `audio(${literal(v.source)})` : 'ref'
  if (Array.isArray(v) || ArrayBuffer.isView(v)) return `[${Array.from(v, literal).join(', ')}]`
  if (v && typeof v === 'object') {
    let kv = Object.entries(v).filter(([, x]) => x !== undefined)
    return kv.length ? `{ ${kv.map(([k, x]) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : literal(k)}: ${literal(x)}`).join(', ')} }` : '{}'
  }
  return String(v)
}
/** A stage as a script calls it, `.op(args)`: a dashed name by its camelCase, its method's */
export const callOf = (op, args) => `.${op.replace(/-+(.)/g, (_, c) => c.toUpperCase())}(${args.map(literal).join(', ')})`
/** A group as a script writes it, its edits' calls in its callback: .group('name', a => a.highpass(40).limiter(-1)) */
export const groupOf = (name, calls) => `.group(${name == null ? '' : `${literal(String(name))}, `}a => a${calls.join('')})`

// what a recipe's stages carry of its own options: where it acts
const CARRIED = ['at', 'duration', 'channel']

/** A plan as it lands: each stage with the recipe's range and channels, its call as written; `code` the group they
 *  make, named `name`, as a script writes it (nothing, where there is no stage) */
function complete(p, o, name) {
  let carry = Object.fromEntries(CARRIED.filter(k => o[k] != null).map(k => [k, o[k]])), own = Object.keys(carry).length
  let stages = (p.stages ?? []).map(({ op, args = [], why }) => {
    if (own) args = isOpts(args.at(-1)) ? [...args.slice(0, -1), { ...args.at(-1), ...carry }] : [...args, carry]
    return { op, args, call: callOf(op, args), why }
  })
  return { ...p, stages, code: stages.length ? groupOf(name, stages.map(s => s.call)) : '' }
}

/** A plan's stages as edits, each as its call makes it, in the group named `name`; no stage, no group */
const landed = (p, sr, name) => p.stages.length ? grouped(name, p.stages.map(s => callEdit(s.op, s.args))).map(e => normalizeEdit(e, sr, true)) : []

/** Edit `i` of `a`, recipe `d`, planned on the sound the edits before it make (arrived whole, its range and channels) */
async function measured(a, i, d, [name, o]) {
  await arrived(a)
  let input = inputOf(a, i), { at, duration } = o
  let pcm = await input.read(at != null || duration != null ? { at, duration } : undefined)
  if (o.channel != null) pcm = pickChannels(pcm, o.channel)
  // nothing to measure, nothing planned: an empty sound passes as it is
  if (!pcm[0]?.length) return { stages: [] }
  return d.recipe(pcm, input.sampleRate, o, stages => emit(a, 'doing', { op: name, stages }))
}

/** Edit `i` of `a`, a group whose callback is still to run: run on the sound the edits before it make, a view of it,
 *  → the edits the callback called there. Its first run, made where the group was called, is taken up where those
 *  edits are the same still; else the callback runs again on the sound as it is now */
async function called(a, i, e) {
  let first = FIRST.get(e), view
  FIRST.delete(e)
  if (first && first.n === i && first.view.edits.slice(0, i).every((x, k) => x === a.edits[k])) { view = first.view; await first.out }
  else { view = inputOf(a, i); await e[1].plan(view) }
  // what the callback called there still to land (a recipe within it), landed there: the group holds what runs
  await land(view)
  return view.edits.slice(i)
}

/** What of `a`'s edits is still to land, landed, the first first: a recipe planned on the sound the edits before it
 *  make, its stages a group in its place, each an edit; a group's callback run on that sound, what it called between
 *  the group's markers; the instance told ('change', then 'plan' with { op, ...plan }). Asked again while it lands, the
 *  one landing is shared; nothing to land, nothing done. One whose input changed while it was planned (an edit before
 *  it made or taken back) is planned again; one taken away meanwhile, not at all. */
export function land(a) {
  if (!pending(a)) return
  return a._.landing ??= (async () => {
    try {
      for (let i; (i = a.edits.findIndex(lands)) >= 0;) {
        let e = a.edits[i], d = ops[e[0]], before = a.edits.slice(0, i), p, edits
        try {
          if (d?.recipe) {
            // one that measures nothing lands at its call (run); pushed by other means, it lands here as it would there
            p = complete(d.measures ? await measured(a, i, d, e) : d.recipe(e[1]), e[1], e[0])
            for (let s of p.stages) if (!ops[s.op] && audio.plugins?.[s.op]) await audio.use(s.op)
            edits = landed(p, a.sampleRate, e[0])
          } else {
            let made = await called(a, i, e), calls = made.map(([op, o]) => callOf(op, Object.keys(o).length ? [o] : []))
            edits = grouped(e[1].name, made)
            p = { stages: made.map(([op, o], k) => ({ op, args: Object.keys(o).length ? [o] : [], call: calls[k] })), code: groupOf(e[1].name, calls) }
          }
        } catch (err) { throw blame(err, a, a.edits.indexOf(e)) }
        if (a.edits.indexOf(e) !== i || before.some((x, k) => a.edits[k] !== x)) continue
        a.edits.splice(i, 1, ...edits)
        a.version++
        emit(a, 'change')
        emit(a, 'plan', { op: e[0], ...p })
      }
    } finally {
      a._.landing = null
      if (a.then?.lands && !pending(a)) { delete a.then; delete a.catch }
    }
  })()
}

/** `a` thenable while an edit of its still waits to land: awaited, its source arrives and what waits lands */
function waits(a) {
  if (a.then?.lands) return
  let then = (resolve, reject) => Promise.resolve(a.ready).then(() => land(a)).then(() => {
    if (a.then === then) { delete a.then; delete a.catch }
    return a
  }).then(resolve, reject)
  then.lands = true
  a.then = then
  a.catch = reject => then(null, reject)
}

/** What recipe `name` called with `args` plans for the sound as its edits leave it, nothing changed: { stages: [{ op,
 *  args, call, why }], code, … }, what a.name(...args) would land there, `code` its group as a script writes it */
fn.plan = async function(name, ...args) {
  name = renamed(name)
  let d = ops[name]
  if (!d?.recipe) throw new TypeError(`plan: '${name}' is not a recipe (${audio.recipe().join(', ')})`)
  let [, o] = normalizeEdit(callEdit(name, args), this.sampleRate, true)
  return complete(d.measures ? await measured(this, this.edits.length, d, [name, o]) : d.recipe(o), o, name)
}


// ── Edit Tracking ───────────────────────────────────────────────

/** Push an edit, bump version, notify. */
export function pushEdit(a, edit) {
  a.edits.push(edit)
  a.version++
  emit(a, 'change')
}

/** Pop an edit, bump version, notify. */
export function popEdit(a) {
  let e = a.edits.pop()
  if (e) { a.version++; emit(a, 'change') }
  return e
}


// ── Virtual Length/Channels ─────────────────────────────────────

/** The registry ops whose processors can change a sound's width, each with the width it makes: a function of the width
 *  given, a count of its own, or 0 where none is known before it loads (audio.js names them). Asked before one has
 *  loaded, the sound's `channels` is the width the op will make, and an error, as its length is, only where that is
 *  not known */
export const widening = new Map()

/** Effective output format after all edits — the single home for folding the
 *  edit list through op `.sr`/`.ch` hooks (lightweight: no segments, no resolve). */
function deriveFormat(a) {
  if (a._.fmtV === a.version) return a._.fmt
  let sr = a._.sr, ch = a._.ch, known = true, unknown = []
  for (let [i, [type, o = {}]] of a.edits.entries()) try {
    let desc = ops[type]
    // an op not loaded yet (a registry plugin before the first read) is passed as keeping the format, the width too
    // unless it changes it (on chosen channels it runs in place): then the width it makes of this one, and where that
    // is not known before it loads, the op named
    if (!desc) {
      known = false
      let w = o.channel == null ? widening.get(type) : undefined
      // a count of its own is the width whatever came before it
      if (typeof w === 'function') ch = w(ch); else if (w) ch = w, unknown = []; else if (w === 0 && !unknown.includes(type)) unknown.push(type)
      continue
    }
    if (desc.sr) sr = desc.sr(sr, o) || sr
    if (desc.ch) { let { at, duration, channel, ...extra } = o; ch = widthOf(desc, ch, channel, extra) }
    // an edit that sets the width outright (a remix to a count or a list of channels) makes it known again
    if (desc.sets?.(o)) unknown = []
  } catch (e) { throw blame(e, a, i) }
  // loading changes no version, so an answer before it is not kept
  a._.fmt = { sr, ch, unknown }; a._.fmtV = known ? a.version : -1
  return a._.fmt
}

Object.defineProperties(fn, {
  sampleRate: {
    get() { return this.edits?.length ? deriveFormat(this).sr : this._.sr },
    set(v) { this._.sr = v; this._.fmtV = -1 },
    enumerable: true, configurable: true
  },
  // kept by the edits, the length and the sounds the edits read: one inserted and cropped later shortens this one too
  length: { get() {
    let rv = refVersion(this)
    if (this._.lenV === this.version && this._.lenL === this._.len && this._.lenR === rv) return this._.lenC
    let len = this.edits.length ? lengthOf(this) : this._.len
    this._.lenC = len; this._.lenV = this.version; this._.lenL = this._.len; this._.lenR = rv
    return len
  }, configurable: true },
  channels: {
    get() {
      if (!this.edits?.length) return this._.ch
      let { ch, unknown } = deriveFormat(this)
      if (unknown.length) throw new Error(`${unknown.join(', ')}: can change the channel count, and ${unknown.length > 1 ? 'are' : 'is'} not loaded until the first read (await audio.use(${unknown.map(n => `'${n}'`).join(', ')}) to know it before)`)
      return ch
    },
    configurable: true
  },
})


// ── Read ───────────────────────────────────────────────────────────────

/** Ensure cache pages for the source ranges a plan will access. */
export async function ensurePlan(a, plan, offset, duration, visiting = new Set()) {
  if (!audio.ensurePages || duration === 0) return
  if (visiting.has(a)) throw new Error('audio: circular source reference')
  visiting.add(a)
  // a sound an edit takes failing as its pages come (its plan, a page from its store): that edit's
  const restore = async (ref, at, duration) => {
    try { await (ref.edits.length ? ensurePlan(ref, buildPlan(ref), at, duration, visiting) : audio.ensurePages(ref, at, duration)) }
    catch (e) { throw blame(e, a, holderOf(a, ref)) }
  }
  // A stage (baked prefix) is a plan over the same instance — recurse without re-entering a
  const prime = async (plan, offset, duration) => {
    let { segs, sr, latency = 0 } = plan
    let s = Math.round((offset || 0) * sr)
    let e = duration != null ? s + Math.round(duration * sr) : plan.totalLen
    e = Math.min(e + latency, plan.totalLen)  // latency cursors read ahead
    // Match streamPlan's warm-up, including pages before the requested range.
    if (plan.pipeline.length) s = warmStart(s, s + latency, plan.warmup)
    // Pull sources (mix/crossfade) use seconds; segment refs use source samples.
    if (plan.pulls) for (let p of plan.pulls) {
      let S = s / sr, E = e / sr
      let o1 = Math.max(S, p.at), o2 = Math.min(E, p.at + p.ref.duration)
      if (o2 > o1) await restore(p.ref, o1 - p.at, o2 - o1)
    }
    for (let sg of segs) {
      let iStart = Math.max(s, sg[2]), iEnd = Math.min(e, sg[2] + sg[1])
      if (iStart >= iEnd) continue
      let rate = sg[3] || 1, absR = Math.abs(rate), n = iEnd - iStart
      let margin = (sg[5] && sg[5].margin) || 0
      let srcStart = segSrcStart(sg, iStart, n)
      let srcLen = n * absR + 1 + 2 * margin
      let target = sg[4] === null ? null : sg[4] || a
      if (target?.segs) await prime(target, Math.max(0, srcStart - margin) / target.sr, srcLen / target.sr)
      else if (target) {
        let rate = target.sampleRate
        let at = Math.max(0, srcStart - margin) / rate, duration = srcLen / rate
        if (target === a) await audio.ensurePages(target, at, duration)
        else await restore(target, at, duration)
      }
    }
  }
  try { await prime(plan, offset, duration) } finally { visiting.delete(a) }
}

/** Visit every audio instance referenced by edit opts (insert/mix/crossfade sources). */
function eachRef(a, cb) {
  for (let edit of a.edits) {
    let o = edit[1]
    if (!o) continue
    for (let k in o) if (o[k]?.pages) cb(o[k])
  }
}

/** The edit of `a` whose options hold the sound `ref` (a mix's source, an insert's, a key), -1 where none does (the
 *  clipboard a paste reads): a failure of that sound is that edit's (core.js blame) */
const holderOf = (a, ref) => a.edits.findIndex(([, o]) => o && Object.values(o).includes(ref))

/** The index in a.edits of the edit a pipeline entry renders: the entry itself, or the edit whose expand or resolve
 *  emitted it (`origin`: a tailed processor's hidden op, a normalize's gain); -1 for none, which blame leaves be */
const origin = new WeakMap()
const editOf = (a, ed) => a.edits.indexOf(origin.get(ed) ?? ed)

/** Await full decode of every referenced source — a ref's length/PCM must be
 *  settled before its plan segment or ctx.render pull reads from it. */
export async function loadRefs(a) {
  let refs = []
  eachRef(a, r => refs.push(r))
  for (let r of refs) try { if (r.ready) await r.ready; await r[LOAD]() } catch (e) { throw blame(e, a, holderOf(a, r)) }
}

// a recipe, or a group's callback still to run, lands before anything of the sound renders, wherever its edits are
// prepared (audio.js's autowire lands it first, then wires the registry ops its stages name)
let load = fn[LOAD]
fn[LOAD] = async function() { await land(this); return load.call(this) }

fn[READ] = async function(offset, duration) {
  if (!this.edits.length) {
    if (audio.ensurePages) await audio.ensurePages(this, offset, duration)
    return readPages(this, offset, duration)
  }
  await this[LOAD]()
  // A clipboard snapshot must include the complete input, even before decode settles.
  if (!this.decoded && this.edits.some(e => e[0] === 'copy' || e[0] === 'cut')) await this.ready
  await loadRefs(this)

  let plan = buildPlan(this)
  let s = Math.round((offset || 0) * plan.sr)
  let e = duration != null ? s + Math.round(duration * plan.sr) : plan.totalLen
  if (e - s > MAX_FLAT_SIZE) throw new Error(`Audio too large for flat read (${((e - s) / 1e6).toFixed(0)}M samples). Use streaming.`)
  await ensurePlan(this, plan, offset, duration)
  return readPlan(this, plan, offset, duration)
}


// ── Stream ─────────────────────────────────────────────────────

fn[Symbol.asyncIterator] = fn.stream = async function*(opts) {
  opts = named(opts)
  let offset = parseTime(opts?.at), duration = parseTime(opts?.duration)

  if (this._.disposed) return
  if (this._.ready) await this._.ready
  offset = await fromEnd(this, offset)
  if (this._.disposed) return
  // a recipe planned on what it measures: a live source's stream waits for its end to land it
  await land(this)
  await loadRefs(this)

  let a = this, sr = a.sampleRate, BS = audio.BLOCK_SIZE
  let live = !!a._.waiters && !a.decoded
  if (!live) await a[LOAD]()

  let startSample = offset ? Math.round(offset * sr) : 0
  let endSample = duration != null ? startSample + Math.round(duration * sr) : Infinity
  let durExplicit = duration != null
  let builtLen = 0, plan = null, procs = null, outPos = startSample, ensured = false
  let lastVer = a.version
  let T = 0  // pipeline latency — outPos runs in cursor space, T ahead of the timeline
  let nch = a._.ch
  let bufA = Array.from({ length: nch }, () => new Float32Array(BS))
  let xf = null, sigP = '', yielded = false  // an edit's crossfade (the old render going out), pipeline signature

  while (!a._.disposed && outPos < endSample + T) {
    let acc = a._.acc
    let avail = a.decoded ? a._.len : acc ? acc.length : a._.len

    // Rebuild the plan when new source data arrives, on the one-time post-decode pass,
    // or when edits were pushed mid-stream (live parameter/op changes during playback)
    // (an edit during a crossfade waits for it to finish: ~20 ms)
    if (avail > builtLen || (a.decoded && !ensured) || (a.version !== lastVer && !xf)) {
      // a recipe added as it plays lands first (its plan measures the sound whole)
      if (a.version !== lastVer) await land(a)
      let verChanged = plan != null && a.version !== lastVer, old = plan, warm = null
      lastVer = a.version
      builtLen = Math.max(builtLen, avail)
      // whole, the plan its length was read by, if it was (a resolve that measured the signal is not measured twice)
      plan = a.decoded && builtLen === a._.len ? buildPlan(a) : compilePlan(a, builtLen, a.decoded)
      let sig = pipelineSig(plan.pipeline), width = plan.ch ?? nch
      // procs for this plan from timeline sample t (warmed up below, once its pages are there)
      const fresh = t => {
        nch = width; T = plan.latency; sigP = sig
        bufA = Array.from({ length: nch }, () => new Float32Array(BS))
        procs = initProcs(a, plan.pipeline, plan.totalLen / sr, sr, nch)
        outPos = t + T
        warm = t
      }
      if (procs && yielded && verChanged && (plan.latency !== T || width !== nch || sig !== sigP || !sameTimeline(old.segs, plan.segs))) {
        // An edit that changes what renders here (a cut, an insert, an op added or removed, a new latency or width):
        // the old render goes on for ~20 ms beside the new one, warmed up at the same place, and crossfades into it
        // (linear: the same sound, changed)
        let n = Math.min(2048, Math.round(sr * 0.02))
        xf = { plan: old, procs, pos: outPos, buf: bufA, n, left: n }
        fresh(outPos - T)
      } else if (procs && yielded && (width !== nch || sig !== sigP)) fresh(outPos - T)
      else if (!procs || width !== nch || sig !== sigP) {
        // First compile, or a pipeline settled before anything streamed. Warm up before the latency-delayed start,
        // never after the requested one: a stage delayed by T must see input from startSample, or a latency past
        // the warm-up loses the first T − warm-up samples
        nch = width; T = plan.latency; sigP = sig
        bufA = Array.from({ length: nch }, () => new Float32Array(BS))
        procs = initProcs(a, plan.pipeline, plan.totalLen / sr, sr, nch)
        outPos = (startSample > 0 || T > 0) && procs.length ? warmStart(startSample, startSample + T, plan.warmup) : startSample
      } else {
        // Latency refined as the source arrives — keep content continuity: cursor c ↦ c + ΔT
        if (plan.latency !== T) { outPos += plan.latency - T; T = plan.latency }
        // Same structure, values refined — patch ctx in place (ramped in applyProcs)
        if (procs.length) patchProcs(procs, plan.pipeline)
      }
      if (verChanged) await loadRefs(a)
      // A live source's end moves: ops placed from it follow (their output is held back until final)
      if (!a.decoded) {
        let td = plan.totalLen / sr
        for (let p of procs) { p.ctx.totalDuration = td; if (p.origAt != null && p.origAt < 0) p.at = td + p.origAt }
      }
      if (a.decoded && (!ensured || verChanged)) {
        ensured = true
        if (endSample === Infinity || (verChanged && !durExplicit)) endSample = plan.totalLen
        let td = plan.totalLen / sr
        for (let p of procs) {
          p.ctx.totalDuration = td
          if (p.origAt != null && p.origAt < 0) p.at = td + p.origAt
        }
        await ensurePlan(a, plan, offset, duration)
        let seen = new Set()
        for (let s of plan.segs) if (s[4]?.pages && !seen.has(s[4])) try { seen.add(s[4]); await s[4][LOAD]() } catch (e) { throw blame(e, a, holderOf(a, s[4])) }
      }
      // new procs mid-stream: warmed up over what precedes the timeline position, which has rendered already
      if (warm != null && procs.length) for (let p = warmStart(warm, outPos, plan.warmup); p < outPos;) {
        let len = Math.min(BS, outPos - p)
        for (let b of bufA) b.fill(0, 0, len)
        renderBlock(a, plan.segs, p, len, bufA)
        applyProcs(a, len < BS ? bufA.map(b => b.subarray(0, len)) : bufA, procs, p, sr, plan.totalLen)
        p += len
      }
    }

    if (a._.disposed) return
    if (!plan || outPos >= plan.totalLen + T) {
      if (a.decoded) break
      await new Promise(r => a._.waiters.push(r))
      continue
    }

    // Cursor bounds: pre-decode the limit gates determinism; post-decode cursors may
    // run T past totalLen to flush lookahead delay lines (renders as silence)
    let bound = a.decoded ? plan.totalLen + T : Math.min(plan.limit, plan.totalLen)
    // the latency pre-roll too: nothing is processed past what is settled, or a stateful op
    // builds on a placement the rest of the input still moves
    let blockEnd = Math.min(outPos < startSample + T ? startSample + T : endSample + T, bound)
    let len = Math.min(BS, blockEnd - outPos)
    if (len <= 0) { if (a.decoded) break; await new Promise(r => a._.waiters.push(r)); continue }

    let needed = maxSrcSample(plan.segs, outPos, outPos + len)
    if (needed > builtLen && !a.decoded) {
      await new Promise(r => a._.waiters.push(r))
      continue
    }

    if (!rendered(a, plan, outPos, len, bufA)) { await ensurePlan(a, plan, outPos / sr, len / sr); rendered(a, plan, outPos, len, bufA) }
    let src = len < BS ? bufA.map(b => b.subarray(0, len)) : bufA
    let out = procs.length ? applyProcs(a, src, procs, outPos, sr, plan.totalLen) : src
    if (xf) {
      // the old render over the same stretch of the timeline, fading out as the new one fades in
      let ob = xf.buf
      if (!rendered(a, xf.plan, xf.pos, len, ob)) { await ensurePlan(a, xf.plan, xf.pos / sr, len / sr); rendered(a, xf.plan, xf.pos, len, ob) }
      let os = len < BS ? ob.map(b => b.subarray(0, len)) : ob
      let oo = xf.procs.length ? applyProcs(a, os, xf.procs, xf.pos, sr, xf.plan.totalLen) : os, k = xf.n - xf.left
      for (let c = 0; c < out.length; c++) {
        let o = oo[c % oo.length], y = out[c]
        for (let i = 0; i < len; i++) { let t = Math.min(1, (k + i + 1) / xf.n); y[i] = o[i] * (1 - t) + y[i] * t }
      }
      xf.pos += len
      if ((xf.left -= len) <= 0) xf = null
    }

    if (outPos >= startSample + T) { yielded = true; yield out.map(b => b.slice(0, len)) }
    outPos += len
  }
}


// A block of a stream rendered into `buf`: false where it met a page let go of since its pages were ensured (another
// reader's eviction, a store set up only now), read as silence, for the stream to restore it and render it again
function rendered(a, plan, pos, len, buf) {
  let m = missed
  for (let b of buf) b.fill(0, 0, len)
  renderBlock(a, plan.segs, pos, len, buf)
  return missed === m
}


// ── API ────────────────────────────────────────────────────────

/** The last step taken back: an edit, or a group whole, from its 'group' to its 'end' (a recipe landed is one step);
 *  → the edit, or the group's edits. undo(n): the last n steps, → each */
fn.undo = function(n = 1) {
  if (!this.edits.length) return n === 1 ? null : []
  let removed = []
  for (let i = 0; i < n && this.edits.length; i++) {
    if (this.edits.at(-1)[0] !== 'end') { removed.push(popEdit(this)); continue }
    // the group this 'end' closes: back to the 'group' at its depth (one left unopened, a stray 'end': itself alone)
    let from = this.edits.length - 1
    for (let depth = 0; from >= 0; from--) { let t = this.edits[from][0]; if (t === 'end') depth++; else if (t === 'group' && !--depth) break }
    if (from < 0) { removed.push(popEdit(this)); continue }
    let group = []
    while (this.edits.length > from) group.unshift(popEdit(this))
    removed.push(group)
  }
  return n === 1 ? removed[0] : removed
}

fn.run = function(...edits) {
  let sr = this.sampleRate
  for (let e of edits) {
    // its values judged before its place is asked: a paste's before its clipboard
    let ed = normalizeEdit(e, sr, true), d = ops[ed[0]]
    if (ed[0] === 'paste' && !this.edits.some(e => e[0] === 'copy' || e[0] === 'cut')) throw new Error('paste: clipboard is empty; call copy() or cut() first')
    // a recipe lands as its group of stages: at once where it measures nothing, else in its place once the sound is
    // there (land); so does a group whose callback is still to run (a document's, a clone's)
    if (d?.recipe && !d.measures) { for (let s of landed(complete(d.recipe(ed[1]), ed[1], ed[0]), sr, ed[0])) pushEdit(this, s); continue }
    pushEdit(this, ed)
    if (lands(ed)) waits(this)
  }
  return this
}

fn.toJSON = function() {
  let left = [], edits = this.edits.filter(e => hasFunction(e[1]) ? (left.push(e[0]), false) : true)
  // a function does not serialize: the edits that hold one are left out, said once a call (a curve { t, v } is kept)
  if (left.length) console.warn(`audio: toJSON leaves out ${left.length} edit${left.length > 1 ? 's' : ''} holding a function, which does not serialize: ${[...new Set(left)].join(', ')} (automation written as a curve { t, v } is kept)`)
  return { source: this.source, edits: jsonable(edits), sampleRate: this.sampleRate, channels: known(this, 'channels'), duration: known(this, 'duration'), schemaVersion: FORM }
}

/** What the edits make of a sound's width or length, as the document says it: null where it cannot be said before a read
 *  (a length that a trim decides from a render through spectral, whose module loads at the first read; a width a
 *  registry op picks; an align, whose lag is found as it prepares): the edits are the document, these its summary */
function known(a, key) {
  try { return a[key] } catch { return null }
}

fn.clone = function() {
  let b = audio.from(this, { sampleRate: this._.sr }), _ = this._
  for (let [type, opts] of this.edits) pushEdit(b, [type, opts ? { ...opts } : {}])
  // what is still to land lands in the copy as in this, awaited or read
  if (pending(b)) waits(b)
  // its tags and marks too: the copy plays the same samples through the same edits, so they keep to them as they are
  if (_.metaDone) Object.assign(b._, { metaDone: true, meta: _.meta && { ..._.meta }, markers: _.markers?.map(m => ({ ...m })), regions: _.regions?.map(r => ({ ...r })) })
  if (_.marks?.length) b._.marks = _.marks.map(m => ({ ...m }))
  return b
}


// ── Render Engine ──────────────────────────────────────────────

const MAX_FLAT_SIZE = 2 ** 29
// Blocks rendered before a seek point to warm up stateful ops (filters, vocoders)
const WARMUP = 8

/** Get sample length from any source type. */
export function srcLen(s) {
  return Array.isArray(s) ? s[0].length : s?.getChannelData ? s.length : s._.len
}

/** Source length expressed in target-rate samples. */
export function refLen(source, sr) {
  let len = Array.isArray(source) ? source[0].length : source.length
  let ssr = source?.sampleRate
  return ssr && ssr !== sr ? Math.round(len * sr / ssr) : len
}

/** Render n target-rate samples at srcOff (target coords) from a source,
 *  resampling when the source's sample rate differs. */
audio.renderAt = renderAt  // sidechain bus reads in core's useOp (no core→plan import)
audio.render = render  // a buffer (an audio instance) read whole there too

export function renderAt(render, source, srcOff, n, sr) {
  let ssr = source?.sampleRate
  let ratio = ssr && ssr !== sr ? ssr / sr : 1
  if (ratio === 1) return render(source, srcOff, n)
  let src = render(source, Math.floor(srcOff * ratio), Math.ceil(n * ratio) + 1)
  return src.map(ch => { let o = new Float32Array(n); resample(ch, o, 0, n, ratio, srcOff * ratio % 1); return o })
}

/** Render all edits into flat PCM, or read a slice. For ctx.render in PCM ops. */
export function render(a, offset, count) {
  // Raw Float32Array[]
  if (Array.isArray(a) && a[0] instanceof Float32Array) {
    return offset != null ? a.map(ch => ch.subarray(offset, offset + count)) : a
  }
  // AudioBuffer: a slice as views of its channels, as Float32Array[] gives one (the readers of a block, a key's, a mix's
  // source's, never write it; a copy of every channel whole for each block made a key's read grow with the square of
  // its length); the whole as copies
  if (a?.getChannelData && !a.pages) {
    if (offset != null) return Array.from({ length: a.numberOfChannels }, (_, i) => a.getChannelData(i).subarray(offset, offset + count))
    return Array.from({ length: a.numberOfChannels }, (_, i) => new Float32Array(a.getChannelData(i)))
  }
  if (offset != null) return readRange(a, offset, count)
  if (a._.pcm && a._.pcmV === a.version) return a._.pcm
  if (!a.edits.length) { let r = readPages(a); a._.pcm = r; a._.pcmV = a.version; return r }
  let plan = buildPlan(a)
  let virtualLen = planLen(plan.segs)
  if (virtualLen > MAX_FLAT_SIZE) throw new Error(`Audio too large for flat render (${(virtualLen / 1e6).toFixed(0)}M samples). Use streaming.`)
  let r = readPlan(a, plan)
  a._.pcm = r; a._.pcmV = a.version
  return r
}

export function planLen(segs) { let m = 0; for (let s of segs) m = Math.max(m, s[2] + s[1]); return m }

/** How a plan op transforms the safe output boundary during incremental decode: of `limit` input samples, the output
 *  that is final, as the op's `limit` hook says; one without keeps it */
function adjustLimit(limit, type, ctx) {
  if (limit <= 0) return 0
  return audio.op(type)?.limit?.(limit, ctx) ?? limit
}

/** Build plan ctx for a plan hook or adjustLimit. */
function mkPlanCtx(total, sr, offset, length, extra) {
  return { total, sampleRate: sr, offset, length, ...extra }
}

/** Declared latency of a pipeline op in samples — number, or fn(opts, sr) for
 *  param-dependent lookahead. The render loop runs cursors this far ahead of the
 *  requested timeline so delayed output lands aligned (plugin delay compensation). */
function procLatency(desc, o, sr) {
  let l = desc?.latency
  return (typeof l === 'function' ? Math.round(l(o || {}, sr)) : l) || 0
}

/** Declared warm-up of a pipeline op in samples: input it needs before an output position to
 *  get that position right (context before a repaired range, a frame's left half). A render
 *  that starts mid-timeline begins this far earlier; number, or fn(opts, sr). */
function procWarmup(desc, o, sr) {
  let w = desc?.warmup
  return (typeof w === 'function' ? Math.round(w(o || {}, sr)) : w) || 0
}

/** Declared holdback of a pipeline op in samples: output before the plan's current end it can't
 *  finalize until the end is known (a fade-out's length); number, or fn(opts, sr, total). */
function procHoldback(desc, o, sr, total) {
  let h = desc?.holdback
  return (typeof h === 'function' ? Math.round(h(o || {}, sr, total)) : h) || 0
}

/** First input sample for output from s, with the latency-shifted cursor sc: the fixed warm-up
 *  blocks before the cursor, the plan's declared warm-up before s, never past s. */
const warmStart = (s, sc, warmup = 0) => Math.max(0, Math.min(s, s - warmup, sc - audio.BLOCK_SIZE * WARMUP))

/** Stats a resolve-stage op (edit `index`) sees: source stats remapped through the
 *  structural segs + pipeline accumulated so far, so trim/normalize measure output space,
 *  not source space. Algebraic remap when possible; otherwise the prefix renders into stats
 *  as a stage. Its output below the limit is settled, so each compile renders only what
 *  newly settled: a live stream accumulates them as it goes (partial until final), and the
 *  timeline is never rendered twice for them. */
function resolveCtxStats(a, index, st) {
  let src = a.srcStats, { segs, pipeline, sr } = st
  if (src) {
    // the source itself, whole: a crop from 0 keeps the first segment's start but not its length
    if (!pipeline.length && segs.length === 1 && segs[0][0] === 0 && segs[0][2] === 0 && segs[0][1] === a._.len && !segs[0][3] && segs[0][4] === undefined) return src
    let adapted = audio.adaptStats?.(src, st, sr)
    if (adapted) return adapted
  }
  // none known (a copy of a stream measured through its edits): the prefix renders into stats, as one that can't adapt
  if (!audio.statSession) return null
  let edit = a.edits[index], all = a._.rstats ??= new WeakMap(), c = all.get(edit), rv = refVersion(a)
  if (!c || c.rv !== rv || c.prefix.length !== index || c.prefix.some((e, i) => e !== a.edits[i]))
    all.set(edit, c = { prefix: a.edits.slice(0, index), rv, pos: 0, hl: 0 })
  // what was rendered holds while the timeline only grows and the stage keeps its shape
  if (!c.st || c.st.sr !== sr || c.st.ch !== st.ch || c.st.latency !== st.latency ||
      pipelineSig(c.st.pipeline) !== pipelineSig(pipeline) || !sameTimeline(c.st.segs, segs)) {
    c.procs = null; c.st = null
    c.session = audio.statSession(sr); c.done = 0; c.stats = null
  }
  if (c.stats) return c.stats
  st.outCh = stageWidth(a, pipeline, st.ch, st.totalLen / sr, sr)
  st.cur = c
  let settled = st.final ? st.totalLen : Math.max(0, Math.min(st.limit, st.totalLen) - st.latency)
  for (let n; (n = Math.min(1 << 16, settled - c.done)) > 0; c.done += n) c.session.page(readStage(a, st, c.done, n))
  return st.final ? (c.stats = c.session.done()) : c.session.snapshot()
}

/** Compile edit list into plan segments + pipeline for a given source length.
 *  final=true when source is fully decoded — all positions are determined. */
function compilePlan(a, len, final, measure = false) {
  let sr = a._.sr, ch = a._.ch
  let segs = [[0, len, 0]], pipeline = [], limit = len, pulls = [], latency = 0, warmup = 0, clipboard

  // Share pages, never a full PCM copy; the edit prefix replays the processed audio
  // and preserves format derivation and ordinary ref/cache behavior.
  const snapshot = index => {
    let ref = inputOf(a, index)
    return ref
  }

  // Pipeline push that also registers ctx.render pull sources (mix/crossfade)
  // so ensurePlan can prime their pages alongside segment refs.
  let pushProc = ed => {
    pipeline.push(ed)
    latency += procLatency(ops[ed[0]], ed[1], sr)
    warmup = Math.max(warmup, procWarmup(ops[ed[0]], ed[1], sr))
    let o = ed[1]
    if (o) for (let k in o) if (o[k]?.pages) pulls.push({ ref: o[k], at: o.at ?? 0 })
    // While the end is unknown, output that depends on it waits, and only that much: a range
    // counted from the end, or the op's declared holdback (a fade-out's length)
    if (!final) {
      let t = planLen(segs), hb = procHoldback(ops[ed[0]], o, sr, t)
      // a range from the end is placed only at the end: until then the op must not reach it,
      // nor the context it reads before it (warm-up)
      if (o?.at < 0) hb = Math.max(hb, Math.round(-o.at * sr) + procWarmup(ops[ed[0]], o, sr))
      if (hb) limit = Math.min(limit, Math.max(0, t - hb))
    }
  }

  // A structural op works on the audio as processed so far: pending pipeline ops bake
  // into a stage — a nested plan the timeline reads as its source — so later splices
  // neither pass through them nor shift their ranges, fades and automation time.
  let index = 0, bakes = 0
  let bake = () => {
    if (!pipeline.length) return
    let st = { segs, pipeline, totalLen: planLen(segs), sr, ch, latency, warmup, pulls, limit }
    st.outCh = stageWidth(a, pipeline, ch, st.totalLen / sr, sr)
    st.cur = stageCursor(a, index, bakes++)
    segs = [seg(0, st.totalLen, 0, undefined, st)]
    ch = st.outCh
    clear()
  }
  // a fresh pipeline, after a stage baked or a whole op rendered
  let clear = () => { pipeline = []; pulls = []; latency = 0; warmup = 0 }
  // a structural op: the pipeline so far baked, the segments rewritten, the safe boundary moved as the op says (limit)
  let restructure = (op, type, at, duration, extra) => {
    bake()
    let pctx = mkPlanCtx(planLen(segs), sr, at != null ? Math.round(at * sr) : null, duration != null ? Math.round(duration * sr) : null, extra)
    // the timeline it rewrites, for what reads it as it was (a stretch's vocoder, at its own rate)
    pctx.input = timelineOf(a, segs, ch)
    segs = op.plan(segs, pctx)
    // where the length is derived: one the timeline cannot hold refused, naming the edit that made it
    long(planLen(segs), ...a.edits[index])
    if (!final) limit = adjustLimit(limit, type, pctx)
  }
  // an op that sets the rate from here on (resample)
  let rerate = (op, o) => { let ns = op?.sr?.(sr, o); if (ns) sr = ns }
  // a whole op's declared decay, in samples: rendered past the end of its input, `n` samples (a hosted processor's tail
  // function is handed the transport there)
  let tailN = (op, o, n) => Math.round((typeof op.tail === 'function' ? op.tail(o, sr, n) : op.tail || 0) * sr)

  // Apply edits emitted by an expand/resolve hook: structural → segment rewrite,
  // otherwise pipeline. Inherits the parent edit's range and mix unless overridden.
  let applyEmitted = (emitted, at, duration, channel, mix) => {
    let edits = Array.isArray(emitted) && typeof emitted[0] !== 'string' ? emitted : [emitted]
    for (let re of edits) {
      re = normalizeEdit(re, sr)
      let [rType, rOpts = {}] = re, rOp = ops[rType]
      let o = { ...rOpts }
      o.at ??= at; o.duration ??= duration; o.channel ??= channel
      // the mix is the processor's: a structural edit it emits (a tail's pad) changes the timeline, not the sound
      if (mix != null && !rOp?.plan) o.mix ??= mix
      re = [rType, o]
      origin.set(re, a.edits[index])
      if (rOp?.whole) throw new Error(`audio: whole-render op '${rType}' cannot be emitted by expand/resolve`)
      if (o.mix != null && !rOp?.params?.includes('mix')) mixable(rType, o.mix, rOp, o.channel)
      if (typeof rOp?.plan === 'function') {
        let { at: rAt, duration: rDur, channel: rCh, ...rExtra } = o
        restructure(rOp, rType, rAt, rDur, rExtra)
      } else {
        pushProc(re)
      }
      rerate(rOp, o)
    }
  }

  for (let [i, edit] of a.edits.entries()) try {
    index = i; bakes = 0
    let [type, o = {}] = edit
    let { at, duration, channel, ...extra } = o
    let op = ops[type]
    // a registry plugin's is known, its module loading at the first read (audio.js autowire)
    if (!op) throw new Error(audio.plugins?.[type] ? `${type}: not loaded until the first read (or await audio.use('${type}') before calling it)` : `Unknown op: ${type}`)
    // a mix of the engine's, not the op's own: blended after it, never handed to it
    let mix = op.params?.includes('mix') ? undefined : extra.mix
    if (mix !== undefined) { delete extra.mix; mixable(type, mix, op, channel) }

    if (type === 'copy' || type === 'cut') {
      if (!final) { limit = 0; continue }
      // The crop bakes the processed prefix, so fades/filters keep their time coordinates
      clipboard = snapshot(index).crop(o)
      if (type === 'copy') continue
    }
    if (type === 'paste' || type === 'cut') {
      if (!final) { limit = 0; continue }
      if (!clipboard) throw new Error('paste: clipboard is empty; call copy() or cut() first')
      if (type === 'paste') extra.source = clipboard
    }

    // a structural or stat-resolved op counted from the end moves the whole output with it
    if (!final && at != null && at < 0 && (op.plan || op.whole || op.resolve)) limit = 0

    // Macro expansion — pure rewrite into simpler edits, never needs stats
    if (op.expand) {
      let ctx = { sampleRate: sr, channelCount: ch, channel, at, duration, totalDuration: planLen(segs) / sr, final, ...extra }
      let expanded = op.expand(ctx)
      if (expanded !== null && expanded !== undefined) {
        if (expanded !== false) applyEmitted(expanded, at, duration, channel, mix)
        rerate(op, extra)
        continue
      }
    }

    // Stat-conditioned resolve — decides from (remapped) stats, may defer until final
    if (op.resolve) {
      let stats = resolveCtxStats(a, i, { segs, pipeline, totalLen: planLen(segs), sr, ch, latency, warmup, pulls, limit, final })
      // a decision from partial stats holds only for what they have seen: output waits at their
      // edge, and what the rest of the input can still change waits for it (declared holdback)
      if (!final) {
        let t = planLen(segs), hb = procHoldback(op, o, sr, t)
        if (stats?.min) limit = Math.min(limit, stats.min[0].length * (stats.blockSize || audio.BLOCK_SIZE))
        if (hb) limit = Math.min(limit, Math.max(0, t - hb))
      }
      let ctx = { stats, sampleRate: sr, channelCount: ch, channel, at, duration, totalDuration: planLen(segs) / sr, final, ...extra }
      // What-if render: the plan so far + candidate pipeline edits, block by block (stream) or as
      // their stats (measure: those `names`, or all), for decisions a model of the stats can't make exactly (loudness
      // through a limiter, whether it limits at all). Only once the whole signal is known: the
      // candidate must hold for the full output.
      if (final) ctx.stream = emitted => {
        let pl = pipeline.slice(), lat = latency, wu = warmup
        for (let re of Array.isArray(emitted[0]) ? emitted : [emitted]) {
          let [t, o] = normalizeEdit(re, sr)
          if (ops[t]?.plan || ops[t]?.whole) throw new Error(`measure: '${t}' is structural; pipeline ops only`)
          o.at ??= at; o.duration ??= duration; o.channel ??= channel
          if (mix != null) o.mix ??= mix
          let ed = [t, o]
          origin.set(ed, edit)
          pl.push(ed); lat += procLatency(ops[t], o, sr); wu = Math.max(wu, procWarmup(ops[t], o, sr))
        }
        return streamPlan(a, { segs, pipeline: pl, totalLen: planLen(segs), sr, ch, latency: lat, warmup: wu, pulls })
      }
      if (final && audio.statSession) ctx.measure = (emitted, names) => {
        let s = audio.statSession(sr, names)
        for (let chunk of ctx.stream(emitted)) s.page(chunk)
        return s.done()
      }
      let resolved = op.resolve(ctx)
      if (resolved === false) { rerate(op, extra); continue }
      if (resolved) {
        applyEmitted(resolved, at, duration, channel, mix)
        rerate(op, extra)
        continue
      }
    }

    // Whole-render op (streaming: false modules) — needs the entire signal in one call.
    // At final: materialize the plan so far, process once, continue from the result as
    // a ref segment. During decode the output is indeterminate — limit stays 0.
    if (op.whole) {
      if (!final) { limit = 0; continue }
      let t = planLen(segs)
      // measured, not heard (length): its length as it declares it, its tail and frames, nothing rendered, unless an
      // edit after it decides from what it made (a resolve, as trim's)
      // A structural one over a range (a stretch of the selection) makes the range alone, the audio either side as it was
      let ranged = op.frames && (at != null || duration != null), framesOf = n => Math.max(0, Math.round(op.frames(n, extra, sr)))
      if (measure && !a.edits.slice(i + 1).some(([n]) => ops[n]?.resolve)) {
        let [s0, s1] = ranged ? spanOf(t, at, duration, sr) : [0, 0]
        let n = t + tailN(op, extra, t)
        segs = [seg(0, ranged ? t - (s1 - s0) + framesOf(s1 - s0) : op.frames ? framesOf(n) : n, 0, undefined, null)]
        long(planLen(segs), ...a.edits[index])
        clear()
        rerate(op, extra)
        continue
      }
      if (t > MAX_FLAT_SIZE) throw new Error(`Audio too large for whole-render op '${type}' (${(t / 1e6).toFixed(0)}M samples)`)
      if (a._.wrc?.v !== a.version) a._.wrc = { v: a.version, m: new Map() }
      let key = a.edits.indexOf(edit) + ':' + a._.len + ':' + t
      let ref = a._.wrc.m.get(key)
      if (!ref) {
        let input = readPlan(a, { segs, pipeline, totalLen: t, sr, ch, latency, pulls })
        // mid-decode the materialized timeline can be empty — keep channel shape, zero frames
        if (!input.length) input = Array.from({ length: ch || 1 }, () => new Float32Array(0))
        // channel-changing whole op (e.g. 2→5.1 upmix) — output owns its declared width
        // (a range or a mix refused where it changes it, as a stage's is)
        let outCh = renderWidth(type, op, input.length, o, extra)
        // a range: read with what is either side of it, so the op is under way at its edges (time-linear, as a
        // stretch is: input sample p comes out at frames(p))
        let [s0, s1] = ranged ? spanOf(input[0].length, at, duration, sr) : [0, 0], whole = input, cl = 0
        if (ranged) { let c = Math.round(SEAM_CONTEXT * sr); cl = Math.min(c, s0); input = input.map(x => x.subarray(s0 - cl, Math.min(x.length, s1 + c))) }
        // declared tail → extend input with silence so the decay renders (equal frames in/out)
        let tail = ranged ? 0 : tailN(op, extra, input[0].length)
        if (tail > 0) input = input.map(chn => { let e = new Float32Array(chn.length + tail); e.set(chn); return e })
        // an edit on chosen channels hands the op those alone, in and out, the others kept as they came (applyProcs);
        // a structural one (frames) changes the timeline of every channel, so it is handed all of them
        let all = input, chs = channel != null && !op.frames ? resolveChannels(channel, input.length).chs : null
        if (chs) input = chs.map(c => all[c]), outCh = chs.length
        // structural whole op (e.g. time-stretch) — declared frames hook sets output length
        let outLen = op.frames ? framesOf(input[0].length) : input[0].length
        if (outLen > MAX_FLAT_SIZE) throw new Error(`Audio too large for whole-render op '${type}' (${(outLen / 1e6).toFixed(0)}M samples out)`)
        let output = Array.from({ length: outCh }, () => new Float32Array(outLen))
        let wctx = { sampleRate: sr, channelCount: input.length, totalDuration: input[0].length / sr, at: ranged ? undefined : at, duration: ranged ? undefined : duration, channel: chs ? undefined : channel, render, ...extra }
        op.whole(input, output, wctx)
        let share = ownMix(op, o)
        if (share != null) blend(share, input, output, 0, sr, builtin.has(op) && type)
        if (chs) output = all.map((x, c) => chs.includes(c) ? output[chs.indexOf(c)] : x)
        if (ranged) { let from = framesOf(cl), n = framesOf(s1 - s0); output = whole.map((c, k) => seamed(c, output[k].subarray(from, from + n), n, s0, s1, sr)) }
        a._.wrc.m.set(key, ref = audio.from(output, { sampleRate: sr }))
        // without a frames hook it renders in place: the timeline it read stays the time map under it (fn/cuts.js)
        if (!op.frames) ref._.timeline = { segs, sr }
      }
      segs = [seg(0, ref._.len, 0, undefined, ref)]
      ch = ref._.ch
      clear()
      rerate(op, extra)
      continue
    }

    if (op.plan) restructure(op, type, at, duration, extra)
    else pushProc(edit)
    rerate(op, extra)
  } catch (e) { throw blame(e, a, i) }
  let totalLen = planLen(segs)
  if (final) limit = totalLen
  // ch = pipeline input width — a._.ch unless a whole op rewrote the timeline to a
  // wider/narrower ref (pipeline stages fold their own widths via desc.ch in initProcs)
  return { segs, pipeline, totalLen, sr, ch, limit: Math.max(0, limit), pulls, latency, warmup }
}

/** Sum ref versions + lengths to detect external mutations (edits or decode growth). */
function refVersion(a) {
  let v = 0
  eachRef(a, r => v += r.version + r._.len)
  return v
}

/** What an edit's input is now, the key a prepared edit keeps its result by: the instance's edits and length, and those
 *  of every sound its edits read (one inserted, then edited, changes the input though the instance's own edits don't) */
export const stampOf = a => `${a.version}:${a._.len}:${refVersion(a)}`

/** process() of an op whose whole output its preparation made, kept on the edit at `key`: its samples at the block's
 *  offset (deepfilter, derustle, enhance). */
export const playback = (name, key) => (input, output, ctx) => {
  let done = ctx[key]
  if (!done) throw new Error(`${name}: runs ahead of rendering, through read(), stream() or save()`)
  let len = input[0].length, off = Math.round((ctx.blockOffset || 0) * ctx.sampleRate)
  for (let c = 0; c < output.length; c++) {
    let v = done.pcm[c], y = output[c]
    for (let i = 0, j = off; i < len; i++, j++) y[i] = j >= 0 && j < v.length ? v[j] : 0
  }
}

/** prepare() of an op made once over its whole input (the audio as the edits before it leave it), ahead of rendering, at
 *  `key` on the edit: `own(o)` checks the edit's options and keys what they make of one input; `make(pcm, sampleRate, o,
 *  a)` makes the output of the channels its `channel` picks, an empty input passing as it is. Made again only when the
 *  input is: the instance as stamped last time skips the read (read() and stream() both prepare), the same samples
 *  (their fingerprint) skip the run. playback(name, key) plays it. */
export const prepared = (key, own, make) => async (a, index) => {
  let o = a.edits[index][1], chs = o.channel == null ? null : [o.channel].flat(), mine = `${await own(o)}:${chs ?? ''}`
  await arrived(a)
  let stamp = `${stampOf(a)}:${mine}`, done = o[key]
  if (done?.stamp === stamp) return
  let input = inputOf(a, index), pcm = await input.read()
  // a channel the sound lacks is an error that says so (resolveChannels), as every other op's
  if (chs) pcm = pickChannels(pcm, o.channel)
  let fp = `${mine}:${fingerprint(pcm)}`
  if (done?.key === fp) { done.stamp = stamp; return }
  o[key] = { key: fp, stamp, pcm: pcm[0]?.length ? await make(pcm, input.sampleRate, o, a) : pcm }
}

/** A splice's crossfade, in samples: its `crossfade` (s) at the op's rate (remove, insert, move) */
export const xfadeLen = (ctx) => Math.max(0, Math.round((parseTime(ctx.crossfade) || 0) * ctx.sampleRate))

/** What a whole-render op (edit `index`) made when `a` last rendered it (compilePlan's cache, `_.wrc`): the output after
 *  that edit, a sound of its own; null where `a` hasn't since its last edit. Checkpoints take it from there, never
 *  running the op again */
export function wholeOf(a, index) {
  let c = a._.wrc
  return c?.v === a.version ? [...c.m].findLast(([key]) => key.startsWith(`${index}:`))?.[1] ?? null : null
}

/** The sound an edit at `index` reads: the instance with the edits before it, a sound of its own over the same source */
export function inputOf(a, index) {
  let input = audio.from(a, { sampleRate: a._.sr })
  input.edits = a.edits.slice(0, index)
  input.version = index
  return input
}

// Instances mid-compile — a self-ref (a.insert(a)) re-enters via the length getter
const compileStack = new Set()

/** The length the edits make, in samples: the plan's when there is one, else measured without rendering what renders
 *  whole (compilePlan's measure): reading the length neither runs a whole op nor needs its module loaded */
function lengthOf(a) {
  if (a._.plan && a._.planV === a.version && a._.planL === a._.len && a._.planR === refVersion(a)) return a._.plan.totalLen
  if (!a.edits.some(([n]) => ops[n]?.whole)) return buildPlan(a).totalLen
  if (compileStack.has(a)) throw new Error('audio: circular source reference')
  compileStack.add(a)
  try { return compilePlan(a, a._.len, true, true).totalLen }
  finally { compileStack.delete(a) }
}

/** Build a read plan from edit list. Always succeeds — every op is plannable. */
export function buildPlan(a) {
  let rv = refVersion(a)
  if (a._.plan && a._.planV === a.version && a._.planL === a._.len && a._.planR === rv) return a._.plan
  if (compileStack.has(a)) throw new Error('audio: circular source reference')
  compileStack.add(a)
  try {
    let plan = compilePlan(a, a._.len, true)
    a._.plan = plan; a._.planV = a.version; a._.planL = a._.len; a._.planR = rv
    return plan
  } finally { compileStack.delete(a) }
}


// ── Plan Execution ─────────────────────────────────────────────

// Reusable resample buffer — avoids GC pressure during playback at non-unit rates
let _rsBuf = null, _rsLen = 0

/** Read channel samples from pages, resampled by rate. Optional `interp` function plugs in custom interpolation. */
function readSource(a, c, srcOff, n, target, tOff, rate, interp) {
  let r = rate || 1, absR = Math.abs(r)
  // read as stored, unless a resample chain narrowed its band on the way (interp.band)
  if (absR === 1 && !interp?.band) {
    let base = Math.floor(srcOff)
    if (r > 0) return copyPages(a, c, base, n, target, tOff)
    return walkPages(a, c, base, n, (pg, ch, s, e, off) => {
      for (let i = s; i < e; i++) target[tOff + (n - 1 - (off + i - s))] = pg[ch][i]
    })
  }
  let margin = (interp && interp.margin) || 0
  let base = Math.floor(srcOff), frac = srcOff - base
  let srcN = Math.ceil(frac + n * absR) + 1 + 2 * margin
  if (srcN > _rsLen) { _rsLen = srcN; _rsBuf = new Float32Array(srcN) }
  let buf = _rsBuf.subarray(0, srcN)
  buf.fill(0)
  let bufStart = base - margin
  let copyOff = bufStart < 0 ? -bufStart : 0
  let copyStart = Math.max(0, bufStart)
  let copyLen = srcN - copyOff
  if (copyLen > 0) copyPages(a, c, copyStart, copyLen, buf, copyOff)
  ;(interp || resample)(buf, target, tOff, n, r, margin + frac)
}

/** Linear interpolation resample: src buffer → n output samples at given rate. */
export function resample(src, target, tOff, n, rate, phase = 0) {
  let absR = Math.abs(rate), len = src.length
  if (rate < 0) {
    for (let i = 0; i < n; i++) {
      let pos = (n - 1 - i) * absR + phase, idx = pos | 0, frac = pos - idx
      target[tOff + i] = idx + 1 < len ? src[idx] + (src[idx + 1] - src[idx]) * frac : src[idx] || 0
    }
    return
  }
  // positions grow with i: the outputs with both their samples in src come first, i < m; after them, the last one
  let m = n
  while (m > 0 && ((m - 1) * absR + phase | 0) + 1 >= len) m--
  for (let i = 0; i < m; i++) {
    let pos = i * absR + phase, idx = pos | 0, a = src[idx]
    target[tOff + i] = a + (src[idx + 1] - a) * (pos - idx)
  }
  for (let i = m; i < n; i++) target[tOff + i] = src[i * absR + phase | 0] || 0
}

// Instances currently being rendered as refs — a self/mutual ref would recurse forever
const refStack = new Set()

/** Read a sample range from an audio instance (handles edits via plan). */
function readRange(a, srcStart, n, sg, at) {
  if (!a.edits.length) {
    return Array.from({ length: a._.ch }, (_, c) => {
      let out = new Float32Array(n)
      copyPages(a, c, srcStart, n, out, 0)
      return out
    })
  }
  if (refStack.has(a)) throw new Error('audio: circular source reference')
  refStack.add(a)
  try {
    // An edited source (insert/paste/mix) is read block by block — stream it like a
    // stage, so its processor state carries across blocks instead of re-warming each one
    let plan = buildPlan(a)
    plan.cur ??= a._.cursor ??= { pos: 0, hl: 0 }
    plan.outCh ??= stageWidth(a, plan.pipeline, plan.ch, plan.totalLen / plan.sr, plan.sr)
    return readStage(a, plan, srcStart, n, sg, at)
  } finally { refStack.delete(a) }
}

/** Iterate segments overlapping output range [from, to). Sorted tilings (the
 *  common case — verified once per array) binary-search the window instead of
 *  scanning: piecewise plans (sliding stretch) produce thousands of segments. */
function eachSeg(segs, from, to, cb) {
  let n = segs.length, lo = 0
  if (n > 64) {
    if (segs._sorted === undefined) {
      let ok = true
      for (let i = 1; i < n; i++) if (segs[i][2] < segs[i - 1][2]) { ok = false; break }
      Object.defineProperty(segs, '_sorted', { value: ok })
    }
    if (segs._sorted) {
      let a0 = 0, b0 = n
      while (a0 < b0) { let m = (a0 + b0) >> 1; if (segs[m][2] <= from) a0 = m + 1; else b0 = m }
      lo = a0
      while (lo > 0 && segs[lo - 1][2] + segs[lo - 1][1] > from) lo--
      for (let i = lo; i < n && segs[i][2] < to; i++) cb(segs[i])
      return
    }
  }
  for (let i = 0; i < n; i++) cb(segs[i])
}

/** A reader of a timeline as its segments are now, beside the timeline's own reads: n samples of every channel from
 *  `from`, silence where none plays. `by`: whose reads these are (a stretch's vocoder): a stage it reads keeps a cursor
 *  for them apart from the timeline's (reader), so neither moves the other's, at the cost of the stage rendered for
 *  each. */
const timelineOf = (a, segs, ch) => (from, n, by) => {
  let chunk = Array.from({ length: ch }, () => new Float32Array(n)), was = apart
  apart = by ?? null
  try { renderBlock(a, segs, from, n, chunk) } finally { apart = was }
  return chunk
}

/** Render one output block from plan segments into pre-allocated chunk.
 *  chunk width = plan width (may differ from a._.ch after a channel-changing
 *  whole op) — ref channels wrap, self segs can't exceed the source width. */
function renderBlock(a, segs, outOff, len, chunk) {
  eachSeg(segs, outOff, outOff + len, sg => {
    let iStart = Math.max(outOff, sg[2]), iEnd = Math.min(outOff + len, sg[2] + sg[1])
    if (iStart >= iEnd) return
    if (sg[6]) renderEnvSeg(a, sg, chunk, iStart - outOff, iEnd - iStart, iStart)
    else renderSeg(a, sg, chunk, iStart - outOff, iEnd - iStart, iStart)
  })
}

// Scratch for envelope segments, one set per nesting depth (a stage read inside an
// envelope segment can render envelope segments of its own)
let _envPool = [], _envDepth = 0

/** Render an envelope segment into scratch and add it to chunk: gain Π sin(p·π/2), p linear
 *  along the segment at sample centers, so a crossfade pair sums to constant power. */
function renderEnvSeg(a, sg, chunk, dstOff, n, at) {
  let pool = _envPool[_envDepth] ??= []
  let tmp = Array.from({ length: chunk.length }, (_, c) => {
    if (!(pool[c]?.length >= n)) pool[c] = new Float32Array(Math.max(n, audio.BLOCK_SIZE))
    return pool[c].fill(0, 0, n)
  })
  _envDepth++
  try { renderSeg(a, sg, tmp, 0, n, at) } finally { _envDepth-- }
  let e = sg[6], L = sg[1], h = Math.PI / 2
  for (let i = 0; i < n; i++) {
    let u = (at + i - sg[2] + 0.5) / L, g = 1
    for (let k = 0; k < e.length; k += 2) g *= Math.sin((e[k] + (e[k + 1] - e[k]) * u) * h)
    for (let c = 0; c < chunk.length; c++) chunk[c][dstOff + i] += tmp[c][i] * g
  }
}

/** Render n output samples of one segment, starting at output position `at`, into
 *  chunk at dstOff. Sources: silence (null), a's pages (undefined), an instance, or a
 *  stage — the processed prefix a structural op baked (read through its cursor). */
function renderSeg(a, sg, chunk, dstOff, n, at) {
  let rate = sg[3] || 1, ref = sg[4], interp = sg[5], absR = Math.abs(rate)
  let srcStart = segSrcStart(sg, at, n)
  if (ref === null) return  // zero-filled by default
  if (ref === undefined) {
    for (let c = 0, N = Math.min(chunk.length, a._.ch); c < N; c++) readSource(a, c, srcStart, n, chunk[c], dstOff, rate, interp)
    return
  }
  if (!ref.segs && !ref.edits.length) {
    for (let c = 0; c < chunk.length; c++) readSource(ref, c % ref._.ch, srcStart, n, chunk[c], dstOff, rate, interp)
    return
  }
  let margin = (interp && interp.margin) || 0
  let base = Math.floor(srcStart), frac = srcStart - base
  let srcN = Math.ceil(frac + n * absR) + 1 + 2 * margin
  let bufStart = base - margin
  let copyOff = bufStart < 0 ? -bufStart : 0
  let copyStart = Math.max(0, bufStart)
  let srcPcm
  try { srcPcm = ref.segs ? readStage(a, ref, copyStart, srcN - copyOff, sg, at) : readRange(ref, copyStart, srcN - copyOff, sg, at) }
  // a sound an edit takes (an insert's) failing as it renders: that edit's; a stage's edits are this instance's own
  catch (e) { throw ref.segs ? e : blame(e, a, holderOf(a, ref)) }
  for (let c = 0; c < chunk.length; c++) {
    let src = srcPcm[c % srcPcm.length]
    if (copyOff || src.length < srcN) {
      let buf = new Float32Array(srcN)
      buf.set(src.subarray(0, srcN - copyOff), copyOff)
      src = buf
    }
    if (absR === 1 && !interp?.band) {
      if (rate < 0) { for (let i = 0; i < n; i++) chunk[c][dstOff + i] = src[n - 1 - i] }
      else chunk[c].set(src.subarray(0, n), dstOff)
    } else (interp || resample)(src, chunk[c], dstOff, n, rate, margin + frac)
  }
}

// ── Stages ─────────────────────────────────────────────────────

/** Output width of a pipeline — channel-changing stages fold like initProcs. */
function stageWidth(a, pipeline, ch, totalDur, sr) {
  for (let ed of pipeline) try {
    let [type, o = {}] = ed, desc = ops[type]
    if (!desc?.ch) continue
    let { at, duration, channel, ...extra } = o
    ch = widthOf(desc, ch, channel, { duration, sampleRate: sr, totalDuration: totalDur, render, ...extra })
  } catch (e) { throw blame(e, a, editOf(a, ed)) }
  return ch
}

/** Cursor for the stage baked at edit `index` (the n-th bake there). It outlives
 *  recompiles — decode growth, edits appended later — while the edits before it stay
 *  the same objects and no referenced source changed, so live playback continues the
 *  stage's processor state instead of re-warming each recompile. */
function stageCursor(a, index, n) {
  let edit = a.edits[index], stages = a._.stages ??= new WeakMap()
  let list = stages.get(edit)
  if (!list) stages.set(edit, list = [])
  let c = list[n], rv = refVersion(a)
  if (!c || c.rv !== rv || c.prefix.length !== index || c.prefix.some((e, i) => e !== a.edits[i]))
    list[n] = c = { prefix: a.edits.slice(0, index), rv, pos: 0, hl: 0 }
  return c
}

/** Same timeline, up to decode growth of the last segment — produced output stays valid. */
function sameTimeline(x, y) {
  if (x.length !== y.length) return false
  for (let i = 0; i < x.length; i++) {
    let s = x[i], t = y[i]
    if (s[0] !== t[0] || s[2] !== t[2] || s[3] !== t[3] || s[5] !== t[5]) return false
    if (s[6] !== t[6] && String(s[6]) !== String(t[6])) return false  // envelope values, not identity
    if (s[4] !== t[4] && !(s[4]?.cur && s[4].cur === t[4]?.cur)) return false
    if (s[1] !== t[1] && !(i === x.length - 1 && t[1] > s[1])) return false
  }
  return true
}

/** Move a cursor onto a recompiled stage: keep processor state when the timeline and
 *  pipeline structure hold (values patch in place, ramped), else drop it. */
function carryStage(c, st) {
  let old = c.st
  c.st = st
  if (!c.procs) return
  if (!old || old.sr !== st.sr || old.ch !== st.ch || old.latency !== st.latency ||
      pipelineSig(st.pipeline) !== c.sig || !sameTimeline(old.segs, st.segs)) { c.procs = null; return }
  let td = st.totalLen / st.sr
  for (let p of c.procs) p.ctx.totalDuration = td
  patchProcs(c.procs, st.pipeline)
}

/** The cursor that reads a stage on from s, for segment sg at output position `at`. A stage read at two places in
 *  turn, block by block (a crossfade's two sides over one processed source, a copy pasted from it), keeps a cursor for
 *  each, READERS at most: one cursor would re-seek at every block, the seek's warm-up approximation at each block's edge,
 *  a click there after a stretch or a pitch. A cursor is its reader's while that reads on: its segment's (known by where
 *  it reads from and where it goes, which a recompile keeps), through the cursor of the stage it renders for (`reading`:
 *  two cursors of an outer stage read an inner one at two places too). Another skips ahead on it only once that segment
 *  is done. A reader apart from the timeline (timelineOf's `by`, `apart` while it reads) never takes the timeline's
 *  cursor, nor the timeline its: they read the same stage in other coordinates. The stage's own cursor (st.cur) holds
 *  the others; none reading on from s, an unused one seeks there, else the one read longest ago. */
const READERS = 4
let readTick = 0, reading = null, apart = null
function reader(a, st, s, sg, at) {
  let main = st.cur, all = [main, ...(main.more ??= [])], BS = audio.BLOCK_SIZE, best = null, gap = Infinity
  let mine = r => (r.apart ?? null) === apart && (!sg || r.till == null || at >= r.till || r.from === sg[0] && r.to === sg[2] && r.by === reading)
  // the nearest that reads on from s, the one read last among as near: a cursor left further on by an earlier read
  // (another seek's history) never stands in for the one just reading
  for (let r of all) {
    if (r.st !== st) carryStage(r, st)
    let d = Math.abs(s - r.pos)
    if (!r.procs || s < r.pos - r.hl || s > r.pos + BS * WARMUP || !mine(r) || d > gap || d === gap && r.used < best.used) continue
    best = r; gap = d
  }
  if (!best) {
    best = all.find(r => !r.procs) ?? (all.length < READERS ? main.more[main.more.push({ pos: 0, hl: 0, st }) - 1] : all.reduce((p, q) => p.used <= q.used ? p : q))
    seekStage(a, st, best, s)
  }
  Object.assign(best, { used: ++readTick, from: sg?.[0], to: sg?.[2], till: sg ? sg[2] + sg[1] : null, by: reading, apart })
  return best
}

/** Start a stage cursor at timeline sample s, warmed up like streamPlan: up to WARMUP
 *  blocks before the latency-shifted cursor, never past s. */
function seekStage(a, st, c, s) {
  let BS = audio.BLOCK_SIZE, T = st.latency, sc = s + T
  c.procs = initProcs(a, st.pipeline, st.totalLen / st.sr, st.sr, st.ch)
  c.sig = pipelineSig(st.pipeline)
  c.buf = Array.from({ length: st.ch }, () => new Float32Array(BS))
  c.hist = Array.from({ length: st.outCh }, () => new Float32Array(BS))
  c.hl = 0
  c.pos = (sc > 0 ? warmStart(s, sc, st.warmup) : sc) - T
}

/** Read timeline samples [s, s + n) of a stage. Contiguous reads continue its cursor, so
 *  processor state stays exact; overlaps come from a one-block history; a jump back or
 *  far ahead re-seeks with warm-up — the approximation seeking already makes. */
function readStage(a, st, s, n, sg, at) {
  let c = reader(a, st, s, sg, at), BS = audio.BLOCK_SIZE, T = st.latency
  let out = Array.from({ length: st.outCh }, () => new Float32Array(n))
  let k = Math.min(c.pos, s + n) - s
  if (k > 0) for (let ch = 0; ch < out.length; ch++) out[ch].set(c.hist[ch].subarray(BS - (c.pos - s), BS - (c.pos - s) + k))
  // a read that fails leaves its cursor to seek again: its processors half run (an edit read before its preparation,
  // deepfilter's before read()) would fail the next read, prepared, too
  try {
    while (c.pos < s + n) {
      let len = Math.min(BS, (c.pos < s ? s : s + n) - c.pos)
      for (let b of c.buf) b.fill(0, 0, len)
      let was = reading
      reading = c
      try { renderBlock(a, st.segs, c.pos + T, len, c.buf) } finally { reading = was }
      let src = len < BS ? c.buf.map(b => b.subarray(0, len)) : c.buf
      let blk = applyProcs(a, src, c.procs, c.pos + T, st.sr, st.totalLen)
      for (let ch = 0; ch < out.length; ch++) {
        let b = blk[ch % blk.length].subarray(0, len), h = c.hist[ch]
        if (c.pos >= s) out[ch].set(b, c.pos - s)
        if (len >= BS) h.set(b.subarray(len - BS))
        else { h.copyWithin(0, len); h.set(b, BS - len) }
      }
      c.hl = Math.min(BS, c.hl + len)
      c.pos += len
    }
  } catch (e) { c.procs = null; throw e }
  return out
}

// Sub-block size for engine-resolved param changes (automation fns, patch ramps) —
// ~3ms at 44.1kHz: fine enough to avoid zipper noise without per-sample dispatch.
const SUB = 128

/** Breakpoint curve {t, v} (seconds → value) — the serializable stand-in for `t => v`
 *  automation; survives toJSON and the worker boundary. */
export { isCurve }

/** Curve → sampled function. Linear interpolation, clamped ends, t ascending. */
export function curveFn(c) {
  let { t, v } = c
  return time => {
    let n = t.length
    if (time <= t[0]) return v[0]
    if (time >= t[n - 1]) return v[n - 1]
    let i = 1
    while (t[i] < time) i++
    let f = (time - t[i - 1]) / (t[i] - t[i - 1])
    return v[i - 1] + (v[i] - v[i - 1]) * f
  }
}

/** A value a function of the time returned to option `k` of op `type`, at `t` s: a number a render can hold, or one the
 *  op declares (`ok`), else refused as the option would be (finite), naming the time. An op that reads its function at
 *  each sample (gain, pan) hands the first it reads in a block to ctx[RETURNED](option, value, time) */
export const RETURNED = Symbol('returned')
function returned(type, k, v, ok, t) {
  if (typeof v !== 'number' || !Number.isFinite(v)) finite(type, k, v, ok, ` (its function at ${+t.toFixed(6)} s)`)
}

/** Apply process pipeline to a block. Each proc owns output buffers sized to its
 *  stage's channel width (set in initProcs) — channel-count changes are a per-stage
 *  property, not a special case, and the hot path stays allocation-free. `end`: the
 *  timeline's length in samples. */
function applyProcs(a, bufA, procs, outOff, sr, end = Infinity) {
  let cur = bufA
  for (let proc of procs) try {
    let { op, at, dur, channel, ctx } = proc
    if (!op) continue
    let BS = cur[0].length
    // Stage buffers are BLOCK_SIZE; short blocks (boundaries, latency flush) narrow the view
    let out = proc.out[0].length === BS ? proc.out : proc.out.map(ch => ch.subarray(0, BS)), whole = out
    // This stage's input content sits preLat cursor samples later than its timeline —
    // all time semantics (blockOffset, ranges, automation) shift back accordingly
    let tOff = outOff - proc.preLat
    // A stage's sound is what the stages before it make of the timeline, its first sample to its last. What they
    // give before it (their delay lines still filling: `skip`, the latency before this stage, from where the stream
    // began) is passed by, silence in its place, unprocessed; what they give past its end as the delay lines flush
    // (a filter ringing on) is silence to it. So a stage runs as on that sound read first, its frames laid from its
    // start and its last ones closing on silence: a chain is the samples of its steps made one by one (checkpoint.js)
    if (proc.skip) {
      let k = Math.min(proc.skip, BS)
      proc.skip -= k
      for (let o of out) o.fill(0, 0, k)
      if (k === BS) { cur = whole; continue }
      cur = cur.map(ch => ch.subarray(k)); out = out.map(ch => ch.subarray(k)); tOff += k; BS -= k
    }
    if (tOff + BS > end) for (let x of cur) x.fill(0, Math.max(0, end - tOff))
    // the channels it is on: a channel the audio hasn't is an error that says so, not a crash further in
    let chs = channel != null ? resolveChannels(channel, cur.length).chs : null

    let run = (i0, i1) => {
      ctx.blockOffset = (tOff + i0) / sr
      ctx.at = at != null ? at - ctx.blockOffset : undefined
      let full = i0 === 0 && i1 === BS
      let inV = full ? cur : cur.map(ch => ch.subarray(i0, i1))
      let outV = full ? out : out.map(ch => ch.subarray(i0, i1))
      if (chs) {
        // Channels outside the scope pass through, delayed by the stage's latency, so they
        // stay aligned with the processed ones once the engine compensates the whole stage
        for (let c = 0; c < inV.length; c++) if (!chs.includes(c)) {
          if (!proc.lat) { outV[c].set(inV[c]); continue }
          let d = (proc.dl ??= [])[c] ??= new Float32Array(proc.lat), x = inV[c], y = outV[c]
          let j = (proc.di ??= [])[c] ?? 0
          for (let i = 0; i < x.length; i++) { y[i] = d[j]; d[j] = x[i]; if (++j === d.length) j = 0 }
          proc.di[c] = j
        }
        op(chs.map(c => inV[c]), chs.map(c => outV[c]), ctx)
      } else op(inV, outV, ctx)
    }

    // Engine-level range scoping for ops without native {at, duration} handling. An op with latency runs throughout
    // (its output comes out late: what it played at a moment is lined up with that moment only past its delay), and
    // outside the range its input, as late, stands in for it: the range holds on the timeline, not L samples early.
    // Either way its output comes in over the range's first 10 ms and goes over its last (seams)
    let s = 0, e = BS, late = null, span = null
    if (!proc.ranged && (at != null || dur != null)) {
      let a0 = at != null ? Math.round(at * sr) : 0
      let a1 = dur != null ? a0 + Math.round(dur * sr) : Infinity
      span = [a0 - tOff + (proc.lat || 0), a1 - tOff + (proc.lat || 0), Math.min(Math.round(SEAM * sr), (a1 - a0) >> 1)]
      if (proc.lat) late = [a0, a1]
      else {
        s = Math.max(0, Math.min(a0 - tOff, BS))
        e = Math.max(s, Math.min(a1 - tOff, BS))
        if (s > 0 || e < BS) for (let c = 0; c < out.length; c++) out[c].set(cur[c % cur.length])
        if (e <= s) { cur = whole; continue }
      }
    }

    let { autos, ramp } = proc
    if (autos || ramp) {
      // Sub-block param resolution: automation fns sampled at sub-block midpoints,
      // patched values ramped linearly across this block (click-free updates)
      for (let i = s; i < e; i += SUB) {
        let j = Math.min(i + SUB, e)
        if (autos) for (let k of autos) {
          let t = (tOff + (i + j) / 2) / sr
          ctx[k] = proc.fns[k](t)
          if (proc.said && k in proc.said) returned(proc.ed[0], k, ctx[k], proc.said[k], t)
        }
        if (ramp) { let p = (j - s) / (e - s); for (let k in ramp) ctx[k] = ramp[k][0] + (ramp[k][1] - ramp[k][0]) * p }
        run(i, j)
      }
      proc.ramp = ramp = null
    } else run(s, e)
    // what came in, lined up with what it played: the dry of a mix, what stands outside a range
    let dry = proc.lat && (late || proc.mix != null) ? delayed(proc, cur) : cur
    if (late) {
      let i0 = Math.max(0, Math.min(BS, late[0] - tOff + proc.lat)), i1 = Math.max(i0, Math.min(BS, late[1] - tOff + proc.lat))
      for (let c = 0; c < out.length; c++) {
        let d = dry[c % dry.length], o = out[c]
        for (let i = 0; i < i0; i++) o[i] = d[i]
        for (let i = i1; i < BS; i++) o[i] = d[i]
      }
    }
    if (span) seams(out, dry, span, chs)
    // a mix under 1: what it played lined up with what came in, in that share; a number changed, ramped once
    if (proc.mix != null) {
      blend(proc.mix, dry, out, tOff - proc.lat, sr, builtin.has(proc.desc) && proc.ed[0])
      if (Array.isArray(proc.mix)) proc.mix = proc.mix[1] === 1 ? null : proc.mix[1]
    }
    cur = whole
  } catch (err) { throw blame(err, a, editOf(a, proc.ed)) }
  return cur
}

/** A range's edges in a block of an op's output (`span`: its start and end in the block's samples, which may lie outside
 *  it, and the crossfade's length): what the op made comes in from its input `dry` over the first samples and goes back
 *  over the last, at constant power for signals half alike (Fink et al.'s ρ = ½: within 1.5 dB whether the op keeps its
 *  input's shape, an EQ, or makes another, a pitch shift; a stream can't measure which before it plays). On the channels
 *  `chs` alone where it chose some: the others are their input, which a crossfade into itself at that power would swell */
function seams(out, dry, [b0, b1, x], chs) {
  if (x <= 0) return
  let n = out[0].length
  for (let c = 0; c < out.length; c++) {
    if (chs && !chs.includes(c)) continue
    let o = out[c], d = dry[c % dry.length]
    for (let i = Math.max(0, b0), end = Math.min(n, b0 + x); i < end; i++) { let [g, w] = xfade((i - b0 + .5) / x, .5); o[i] = g * d[i] + w * o[i] }
    for (let i = Math.max(0, b1 - x), end = Math.min(n, b1); i < end; i++) { let [w, g] = xfade((i - b1 + x + .5) / x, .5); o[i] = w * o[i] + g * d[i] }
  }
}

/** `wet`, an op's output, in place as the share `m` of itself and the rest `dry`, its input lined up with it; a block at
 *  a time, so a whole render's blend needs no more than one block of shares */
function blend(m, dry, wet, t0, sr, who) {
  let n = wet[0].length
  for (let i = 0; i < n; i += audio.BLOCK_SIZE) {
    let e = Math.min(n, i + audio.BLOCK_SIZE), w = shares(m, i, e, n, t0, sr, who)
    for (let c = 0; c < wet.length; c++) {
      let x = dry[c % dry.length], y = wet[c]
      for (let k = i; k < e; k++) y[k] = x[k] + w[k - i] * (y[k] - x[k])
    }
  }
}

/** A mix's share at samples [i, e) of n, sample 0 playing the input's sample t0: a number; a ramp [from, to] across the n;
 *  a curve {t, v} to the sample, straight between its points, flat past its ends; a function of the time in seconds,
 *  sampled every SUB samples, straight between */
let _shares = new Float32Array(0)
function shares(m, i, e, n, t0, sr, who) {
  let w = _shares.length >= e - i ? _shares.subarray(0, e - i) : (_shares = new Float32Array(e - i))
  if (typeof m === 'number') return w.fill(m)
  if (Array.isArray(m)) { for (let k = i; k < e; k++) w[k - i] = m[0] + (m[1] - m[0]) * k / n; return w }
  if (isCurve(m)) {
    let { t, v } = m, last = t.length - 1, j = 0
    for (let k = i; k < e; k++) {
      let s = (t0 + k) / sr
      while (j <= last && t[j] <= s) j++
      w[k - i] = j === 0 ? v[0] : j > last ? v[last] : v[j - 1] + (v[j] - v[j - 1]) * (s - t[j - 1]) / (t[j] - t[j - 1])
    }
    return w
  }
  for (let k = i; k < e; k += SUB) {
    let q = Math.min(e, k + SUB), a = m((t0 + k) / sr), b = m((t0 + q) / sr)
    if (who) { returned(who, 'mix', a, null, (t0 + k) / sr); returned(who, 'mix', b, null, (t0 + q) / sr) }
    for (let u = k; u < q; u++) w[u - i] = a + (b - a) * (u - k) / (q - k)
  }
  return w
}

/** `x` as late as a proc's output: through a delay line of its latency, one per channel */
function delayed(proc, x) {
  let L = proc.lat, n = x[0].length, BS = audio.BLOCK_SIZE, j = proc.rj ?? 0
  let ring = proc.ring ??= x.map(() => new Float32Array(L)), y = proc.late ??= x.map(() => new Float32Array(BS))
  for (let c = 0; c < x.length; c++) {
    let r = ring[c], u = x[c], v = y[c], k = j
    for (let i = 0; i < n; i++) { v[i] = r[k]; r[k] = u[i]; if (++k === L) k = 0 }
    if (c === x.length - 1) j = k
  }
  proc.rj = j
  return n === BS ? y : y.map(v => v.subarray(0, n))
}

/** Structural signature: op types, and what only a new instance of a hosted processor takes (contract § Lifecycle): the
 *  values of its restart params, its buffers and the layouts it is given. Other value changes are patched in place. */
function pipelineSig(pipeline) {
  return pipeline.map(([type, o]) => {
    let m = ops[type]?.plugin, keys = m ? Object.keys(m.params || {}).filter(k => fixed(m.params[k])).concat(Object.keys(m.buffers || {})) : []
    let sig = keys.map(k => instanceSig(o?.[k] ?? o?.[m.params?.[k]?.alias]))
    if (m && o?.layouts != null) sig.push(JSON.stringify(o.layouts))
    return sig.length ? `${type}(${sig.join()})` : type
  }).join('|')
}
// a value as the signature holds it: a number or a name as written; an object (a buffer: samples, a sound) by which it
// is and, a sound, its version
let sigIds = new WeakMap(), sigN = 0
const instanceSig = v => v !== null && typeof v === 'object' ? `#${sigIds.get(v) ?? (sigIds.set(v, ++sigN), sigN)}.${v.version ?? ''}` : JSON.stringify(v)

/** Patch proc contexts with updated parameter values (no reinit). Numeric changes
 *  ramp across the next block (applyProcs sub-block loop); function values re-captured. */
function patchProcs(procs, pipeline) {
  for (let i = 0; i < procs.length && i < pipeline.length; i++) {
    let p = procs[i], o = pipeline[i][1] || {}
    p.ed = pipeline[i]
    let { at, duration, channel, ...extra } = o
    if (!p.desc.params?.includes('mix')) {
      let was = p.mix ?? 1, now = ownMix(p.desc, o) ?? 1
      p.mix = typeof was === 'number' && typeof now === 'number' && was !== now ? [was, now] : now === 1 ? null : now
      delete extra.mix
    }
    p.origAt = at
    p.at = at != null && at < 0 ? p.ctx.totalDuration + at : at
    p.dur = p.ctx.duration = duration
    p.channel = channel
    let ramp = null
    for (let k in extra) {
      let v = extra[k]
      // an op that resolves its values in time (a hosted processor: core.js hostOp) takes them as they are
      if (p.desc.auto === 'own') { p.ctx[k] = v; continue }
      if (isCurve(v)) v = curveFn(v)
      if (typeof v === 'function') {
        if (p.fns?.[k]) p.fns[k] = v
        else if (p.desc.auto === 'sample') p.ctx[k] = v
        continue
      }
      if (typeof v === 'number' && typeof p.ctx[k] === 'number' && p.ctx[k] !== v) (ramp ??= {})[k] = [p.ctx[k], v]
      p.ctx[k] = v
    }
    if (ramp) p.ramp = ramp
  }
}

/** Initialize process pipeline contexts from plan. Each proc gets its own output
 *  buffers sized to its stage's channel width — zero allocation in the block loop. */
function initProcs(a, pipeline, totalDur, sr, nch) {
  let curCh = nch, BS = audio.BLOCK_SIZE, preLat = 0, procs = []
  for (let ed of pipeline) try {
    let desc = ops[ed[0]]
    let o = ed[1] || {}
    let { at, duration: dur, channel, ...extra } = o
    // a mix of the engine's (the op has none of its own): blended after it, never handed to it
    let mix = ownMix(desc, o)
    if (!desc.params?.includes('mix')) delete extra.mix
    let ctx = { duration: dur, sampleRate: sr, totalDuration: totalDur, render, ...extra }
    let outCh = renderWidth(ed[0], desc, curCh, o, ctx)
    if (outCh === curCh) outCh = 0
    let w = outCh || curCh
    if (outCh) curCh = outCh
    // Cumulative latency of prior stages — this stage's input content sits preLat
    // cursor samples later than its timeline position
    let myPre = preLat, lat = procLatency(desc, o, sr)
    preLat += lat
    // Function-valued (or breakpoint-curve) params become engine automation unless the
    // op samples them itself (auto: 'sample') or declares genuine function args (fnArgs)
    let fns = null, autos = null, said = null
    if (desc.auto !== 'own') for (let k in extra) {
      let val = extra[k], f = typeof val === 'function'
      if (isCurve(val)) val = curveFn(val)
      if (typeof val !== 'function' || desc.fnArgs?.includes(k)) continue
      // what a built-in's function of the time returns is judged as its option would be, once a value read: the
      // engine's every 128 samples; an op that reads it at each sample (auto: 'sample') hands over the first it reads in
      // each block (ctx[RETURNED]), so the function is called as often as the op calls it
      let ok = f && builtin.has(desc) ? means(desc, k, o) : true
      if (ok !== true) (said ??= {})[k] = ok ?? null
      if (desc.auto === 'sample') { ctx[k] = val; if (ok !== true) ctx[RETURNED] ??= (k, v, t) => k in said && returned(ed[0], k, v, said[k], t); continue }
      ;(fns ??= {})[k] = val; (autos ??= []).push(k)
      ctx[k] = val(0)
      if (ok !== true) returned(ed[0], k, ctx[k], ok, 0)
    }
    procs.push({
      op: desc.process,
      desc,
      ed,
      origAt: at,
      at: at != null && at < 0 ? totalDur + at : at,
      dur,
      channel,
      outCh,
      ranged: !!desc.ranged,
      preLat: myPre, lat, skip: myPre,
      out: Array.from({ length: w }, () => new Float32Array(BS)),
      fns, autos, ramp: null, mix, said,
      ctx
    })
  } catch (e) { throw blame(e, a, editOf(a, ed)) }
  return procs
}

/** Maximum source sample needed by self-referencing segments for output range [start, end). */
function maxSrcSample(segs, start, end) {
  let max = 0
  eachSeg(segs, start, end, sg => {
    let iStart = Math.max(start, sg[2]), iEnd = Math.min(end, sg[2] + sg[1])
    if (iStart >= iEnd) return
    let ref = sg[4]
    if (ref === null || ref?.pages) return  // silence or external ref
    let rate = sg[3] || 1, absR = Math.abs(rate), margin = (sg[5] && sg[5].margin) || 0
    let n = iEnd - iStart, top = Math.ceil(segSrcStart(sg, iStart, n) + n * absR) + 1 + margin
    // a stage reads its own segments, its cursor running latency ahead
    max = Math.max(max, ref ? maxSrcSample(ref.segs, 0, top + ref.latency) : top)
  })
  return max
}

/** Stream chunks from a read plan. Cursors run plan.latency ahead of the requested
 *  timeline (plugin delay compensation) — past-the-end cursors render silence, which
 *  flushes lookahead delay lines so the tail lands aligned. */
export function* streamPlan(a, plan, offset, duration) {
  let { segs, pipeline, totalLen, sr, ch = a._.ch, latency: T = 0 } = plan
  let s = Math.round((offset || 0) * sr), e = duration != null ? s + Math.round(duration * sr) : totalLen
  let procs = initProcs(a, pipeline, totalLen / sr, sr, ch)

  let sc = s + T, ec = e + T
  // Same warm-up bound as the async reader: never past the requested start s
  let ws = (sc > 0 && procs.length) ? warmStart(s, sc, plan.warmup) : sc
  let BS = audio.BLOCK_SIZE, nch = ch
  let bufA = Array.from({ length: nch }, () => new Float32Array(BS))

  for (let outOff = ws; outOff < ec;) {
    let blockEnd = outOff < sc ? sc : ec
    let len = Math.min(BS, blockEnd - outOff)
    for (let b of bufA) b.fill(0, 0, len)
    renderBlock(a, segs, outOff, len, bufA)
    let src = len < BS ? bufA.map(b => b.subarray(0, len)) : bufA
    let out = procs.length ? applyProcs(a, src, procs, outOff, sr, totalLen) : src
    if (outOff >= sc) yield out.map(b => b.subarray(0, len))
    outOff += len
  }
}

function readPlan(a, plan, offset, duration) {
  let { sr } = plan, out = null, nch = 0, pos = 0
  for (let chunk of streamPlan(a, plan, offset, duration)) {
    if (!out) {
      nch = chunk.length
      let s = Math.round((offset || 0) * sr), e = duration != null ? s + Math.round(duration * sr) : plan.totalLen
      out = Array.from({ length: nch }, () => new Float32Array(e - s))
    }
    let n = chunk[0].length
    for (let c = 0; c < nch; c++) out[c].set(chunk[c], pos)
    pos += n
  }
  if (!out) return Array.from({ length: a.channels }, () => new Float32Array(0))
  return pos < out[0].length ? out.map(ch => ch.subarray(0, pos)) : out
}
