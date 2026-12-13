#!/usr/bin/env node
/**
 * audio CLI — sox-style positional ops interface
 *
 * audio [input] [ops...] [--options]
 *
 * Examples:
 *   audio in.mp3 gain -3db trim normalize -o out.wav
 *   audio in.wav gain -3db 1s..10s -o out.wav
 *   cat in.wav | audio gain -3db > out.wav
 */

import audio from '../audio.js'
import { toMel, melEdges } from '../fn/spectrum.js'
import { steadyTempo } from '../fn/beat.js'
import { lufsFromEnergy } from '../fn/loudness.js'
import { peakOf } from '../stats.js'
import { specs } from '../fn/check.js'
import { LOUDNESS } from '../fn/specs.js'
import { formats as cutFormats } from '../fn/cuts.js'
import { parseTime, TIMECODE, docEdits, FORM, jsonable } from '../core.js'
import { inUnit } from '../batch.js'
import { RENAMED, renamed } from '../plan.js'
import fft from 'fourier-transform'

// FIXME: why do we have so many dynamic imports here? They can be static, no?

// ── Unit Parsing ─────────────────────────────────────────────────────────

// Strict numeric literal: digits, or digits.digits, or .digits — never "1.2.3" (rejects extra dots).
const NUM = '(?:\\d+(?:\\.\\d+)?|\\.\\d+)'
// Infinity as a value: inf, -inf, Infinity, -Infinity, in any case (a stem muted, no limit); a word that only starts so
// (info, infinite) stays a word
const INF = /^-?inf(inity)?$/i
// the params a sound is given in (mix's, insert's source, convolve's ir, a sidechain's key)
const SOUNDS = new Set(['source', 'ir', 'key'])

// A time token: bare number, number with time units (1.5s, 500ms, 1m30s), or timecode
const TIME_TOK = new RegExp(`^-?${NUM}(ms|[smhdwy])?(${NUM}(ms|[smhdwy]))*$|^\\d+:\\d{1,2}(:\\d{1,2})?(\\.\\d+)?$`, 'i')
const FREQ_TOK = new RegExp(`^${NUM}k?hz$`, 'i')

/** Split `A..B` at its first `..` → [A, B], either side may be empty; null without one. */
function ends(s) {
  let i = typeof s === 'string' ? s.indexOf('..') : -1
  return i < 0 ? null : [s.slice(0, i), s.slice(i + 2)]
}

/** Time range `1s..5s`, `-5s..`, `..10s`; never a path such as ../in.wav. */
function isRange(s) {
  let e = ends(s)
  return !!e && (e[0] || e[1]) !== '' && e.every(t => t === '' || TIME_TOK.test(t))
}

/** Frequency band `1khz..4khz` (units required on at least one end, like any Hz value). */
function isBand(s) {
  let e = ends(s)
  return !!e && e[1] !== '' && e.some(t => FREQ_TOK.test(t)) && e.every(t => t === '' || FREQ_TOK.test(t) || /^\d+(\.\d+)?$/.test(t))
}

/** `name:value`: a named op/sink option (ceiling:-2, key:voice.wav, crossfade:10ms, deesser Q:3); a time range gives
 *  `{ at, duration }` (noise:0.5s..1s). A one-letter name followed by \ or / is a drive's path (C:\take.wav,
 *  C:/take.wav), and URLs (http://…) stay positional. `read(value, name)` reads the value (parseValue, or an op's own
 *  reader). */
function namedOpt(tok, read = parseValue) {
  let m = typeof tok === 'string' && tok.match(/^([a-zA-Z][\w-]*):(.+)$/)
  if (!m || m[2].startsWith('//') || m[1].length === 1 && /^[\\/]/.test(m[2])) return null
  let v = m[2]
  if (isRange(v)) { let { offset, duration } = parseRange(v); return [m[1], { at: offset, duration }] }
  return [m[1], v === 'true' ? true : v === 'false' ? false : read(v, m[1])]
}

// A number written with a unit (10ms, 0.25s, 1khz, -3db, 1m30s)
const QUANTITY = new RegExp(`^-?${NUM}[a-z]+(${NUM}[a-z]+)*$`, 'i')

/** Token `tok` for parameter `p` of op `name`: to a contract plugin's parameter that declares a unit, a value written
 *  with a unit in that unit (attack:10ms to an attack in ms: 10, delay 250ms to a time in s: 0.25, attack:3db an error),
 *  as every host reads one (batch.js inUnit); to a bool, true or false as the word says, by its place as by name (its
 *  help reads `limiter [CEILING LOOKAHEAD RELEASE TRUEPEAK]`: the word false, passed on as text, was a truthy string,
 *  and is a value of no kind the processor takes); to any other parameter, and to every built-in, as parseValue reads
 *  it: a time in s, a frequency in Hz, a level in dB. */
function paramValue(name, p, tok) {
  // where a sound goes, a file: one named inf is that file (no op takes Infinity for a sound)
  if (SOUNDS.has(p) && INF.test(tok)) return tok
  let specs = audio.op(name)?.plugin?.params, s = p == null ? null : specs?.[p] ?? Object.values(specs ?? {}).find(s => s.alias === p)
  if (s?.type === 'bool' && (tok === 'true' || tok === 'false')) return tok === 'true'
  return s?.unit && s.type === 'number' && QUANTITY.test(tok) ? inUnit(s, tok, name, p) : parseValue(tok)
}

function parseValue(str) {
  if (isBand(str)) { let [a, b] = ends(str); return [a ? parseValue(a) : 0, parseValue(b)] }
  if (str.includes('..')) return str  // range syntax — handled separately
  // dB
  let m = str.match(new RegExp(`^(-?${NUM})(db)$`, 'i'))
  if (m) return Number(m[1])
  // Hz / kHz
  m = str.match(new RegExp(`^(-?${NUM})(khz)$`, 'i'))
  if (m) return Number(m[1]) * 1000
  m = str.match(new RegExp(`^(-?${NUM})(hz)$`, 'i'))
  if (m) return Number(m[1])
  // bare number
  if (new RegExp(`^-?${NUM}$`).test(str)) return Number(str)
  if (INF.test(str)) return str[0] === '-' ? -Infinity : Infinity
  // comma-separated channel map: 0,1 or 1,0,null
  if (/^[\d,_]+$/.test(str) && str.includes(',')) {
    return str.split(',').map(s => s === '_' ? null : Number(s))
  }
  // timecode (MM:SS, HH:MM:SS[.mmm]): core's, read as core reads it
  if (TIMECODE.test(str)) return parseTime(str)
  // duration — only parse if string is purely time tokens (digits + time units),
  // never on path-like input (e.g. tmp-1.wav must not become 1). Leading `-?` supports
  // the fade-out shorthand (`fade .2s -1s cos`).
  if (new RegExp(`^-?${NUM}(ms|[smhdwy])(${NUM}(ms|[smhdwy]))*$`, 'i').test(str)) return parseTime(str)
  // Malformed numeric/unit value (e.g. extra decimal points, "1.2.3db") — reject rather
  // than silently NaN-poisoning downstream math or passing it through as a bogus string.
  if (/^-?[\d.]+(db|khz|hz)$/i.test(str) || /^-?[\d.]+(ms|[smhdwy])([\d.]+(ms|[smhdwy]))*$/i.test(str) || /^-?[\d.]+$/.test(str))
    throw new Error(`invalid value '${str}'`)
  return str  // pass as-is (e.g. filename, op name)
}

function parseRange(str) {
  let [start, end] = str.split('..')
  let s = start ? parseValue(start) : 0
  let e = end ? parseValue(end) : undefined
  let dur = e != null ? Math.max(0, e - s) : undefined
  return { offset: s, duration: dur }
}

/** Resolve a range offset against a known total duration — negative means "from the end"
 *  (sox-style: `-1s..` = last second), mirroring plan.js's own `planOffset` convention for
 *  per-op range params. The top-level save/stat/play `at` option is a plain absolute time and
 *  doesn't do this resolution itself, so the CLI (owner of the human-friendly range syntax)
 *  does it once here before handing off an absolute position. */
function resolveOffset(offset, total) {
  return offset < 0 ? Math.max(0, (total || 0) + offset) : offset
}

/** Check if a string is a bare time value (e.g. "1s", "500ms", "1:30", "0..10s") — not an op name or path. */
function isTime(s) {
  if (typeof s !== 'string') return false
  if (s.includes('..')) return isRange(s)
  if (/^-?[\d.]+$/.test(s)) return false  // bare number — ambiguous, don't treat as time
  if (TIMECODE.test(s)) return true
  return /^-?[\d.]+(ms|[smhdwy])([\d.]+(ms|[smhdwy]))*$/i.test(s)  // strict: digits + time units, no path-like input
}

// ── Argument Parsing ─────────────────────────────────────────────────────

function isFlag(s) {
  if (s === '-') return false  // stdin/stdout marker
  if (s.startsWith('--')) return true
  if (!s.startsWith('-')) return false
  if (INF.test(s)) return false  // -inf: a value
  // negative number/duration, optionally a range: -3db, -1s, -1s.., -5s..-1s
  let match = s.match(/^-[\d.]+(db|hz|khz|s|ms)?(\.\.(-?[\d.]+(db|hz|khz|s|ms)?)?)?$/i)
  return !match
}

// A flag's name before, said once on stderr as the run goes on with the one it has now: to go with audio 3
const outmoded = new Set()
const outdated = (was, now) => { if (!outmoded.has(was)) { outmoded.add(was); console.error(`audio: ${was} is ${now} now; ${was} goes with audio 3`) } }

// Methods the CLI runs like ops: they make sounds of their own (a clip, the parts of a split)
const METHOD_OPS = new Set(['split', 'clip'])
function isOpName(s) {
  // (a name an op had before is its op still, till the major it leaves with: plan.js RENAMED)
  let op = audio.op(RENAMED[s] ?? s)
  return (op && !op.hidden) || METHOD_OPS.has(s)
}

// Verb taxonomy — sources produce audio, sinks terminate the chain
const SOURCE_VERBS = new Set(['record'])
const SINK_VERBS = new Set(['play', 'stat', 'save', 'check', 'compare', 'plan'])
const STAT_AGG = new Set(['key', 'notes', 'chords'])  // stat names handled via dedicated methods
function isVerb(s) { return SOURCE_VERBS.has(s) || SINK_VERBS.has(s) }
function isStatName(s) { return audio.stat(s) != null || STAT_AGG.has(s) }

// ── Per-op Help (injected into op descriptors for registry-driven CLI) ───

const HELP = {
  gain:      { usage: 'gain DB [RANGE]', desc: 'Amplify in dB', examples: ['gain -3db', 'gain 6 1s..5s'], label: 'Applying gain' },
  fade:      { usage: 'fade [IN] [-OUT] [CURVE]', desc: 'Fade in/out (bare = 0.5s both)', examples: ['fade', 'fade 1s', 'fade .2s -1s cos'], label: 'Fading' },
  trim:      { usage: 'trim [THR]', desc: 'Auto-trim silence (threshold in dB)', examples: ['trim', 'trim -40'], label: 'Trimming' },
  shrink:    { usage: 'shrink [GAP] [THR]', desc: 'Compress silent pauses to a target gap (default 0.3s)', examples: ['shrink', 'shrink 0.5s', 'shrink 0.2s -40'], label: 'Shrinking silence' },
  normalize: { usage: 'normalize [TARGET] [MODE]', desc: 'Normalize peak (dBFS), loudness (lufs) or rms; loudness holds a -1 dBTP ceiling', examples: ['normalize', 'normalize -3', 'normalize spotify', 'normalize -18 lufs', 'normalize -27 lufs ceiling:-2'], label: 'Normalizing' },
  crop:      { usage: 'crop OFF DUR', desc: 'Crop to time range', examples: ['crop 1s..10s', 'crop 0 5s'], label: 'Cropping' },
  clip:      { usage: 'clip OFF DUR', desc: 'Create a shared-page clip', examples: ['clip 1s..10s', 'clip 0 5s'], label: 'Clipping' },
  copy:      { usage: 'copy [OFF DUR | RANGE]', desc: 'Copy a range to the audio clipboard', examples: ['copy 1s..3s', 'copy'], label: 'Copying' },
  cut:       { usage: 'cut [OFF DUR | RANGE] [XFADE]', desc: 'Copy a range to the clipboard and delete it; XFADE crossfades the splice', examples: ['cut 1s..3s', 'cut 1s..3s 10ms', 'cut'], label: 'Cutting' },
  paste:     { usage: 'paste [OFF] [XFADE]', desc: 'Insert copied audio (default: append); XFADE crossfades both seams', examples: ['paste 5s', 'paste 5s 10ms', 'paste'], label: 'Pasting' },
  move:      { usage: 'move OFF DUR TO | RANGE TO [XFADE]', desc: 'Slide a range to TO, over what is there, silence where it was; XFADE crossfades each edge', examples: ['move 2s..3s 5s', 'move 2s..3s 5s 10ms'], label: 'Moving' },
  remove:    { usage: 'remove OFF DUR | RANGE [XFADE]', desc: 'Delete time range; XFADE is an equal-power crossfade centered on the splice', examples: ['remove 2s..4s', 'remove 2s..4s 10ms', 'remove 2s 2s'], label: 'Removing' },
  reverse:   { usage: 'reverse [RANGE]', desc: 'Reverse audio', examples: ['reverse', 'reverse 1s..5s'], label: 'Reversing' },
  repeat:    { usage: 'repeat N', desc: 'Repeat N times', examples: ['repeat 3'], label: 'Repeating' },
  pad:       { usage: 'pad [BEFORE] [AFTER]', desc: 'Add silence to start/end (single arg = both)', examples: ['pad 1s', 'pad 0.5s 2s'], label: 'Padding' },
  speed:     { usage: 'speed RATE [type:sinc]', desc: 'Change speed — 2 = double, 0.5 = half, -1 = reverse; type:sinc reads between samples through a sinc', examples: ['speed 2', 'speed 0.5', 'speed -1', 'speed 0.9 type:sinc'], label: 'Changing speed' },
  stretch:   { usage: 'stretch FACTOR', desc: 'Time-stretch (same pitch) — 2 = 2× slower, 0.5 = 2× faster', examples: ['stretch 2', 'stretch 0.5', 'stretch 1.25'], label: 'Stretching' },
  warp:      { usage: 'warp MARKERS', desc: 'Move moments in time, [from, to] seconds pairs; the audio between them stretches to fit, pitch kept (via --edits)', examples: ['warp [[1,1],[2,2.4],[3,3]]'], label: 'Warping' },
  pitch:     { usage: 'pitch SEMI', desc: 'Pitch-shift in semitones (same duration)', examples: ['pitch 7', 'pitch -12', 'pitch 5'], label: 'Pitch shifting' },
  intonation: { usage: 'intonation FACTOR [RANGE]', desc: "A voice's rises and falls about its median pitch: 0 monotone, 1 as it was, 2 twice as wide (optional @audio/tune-curve)", examples: ['intonation 1.5', 'intonation 0 2s..5s'], label: 'Changing intonation' },
  modulation: { usage: 'modulation FACTOR [RANGE]', desc: "Each note's vibrato about its own line: 0 a smooth line, 1 as sung, 2 twice as wide (optional @audio/tune-curve)", examples: ['modulation 0.5', 'modulation 0 2s..5s'], label: 'Changing vibrato' },
  drift:     { usage: 'drift FACTOR [RANGE]', desc: "Each note's slow wander about its centre: 0 held at its centre, vibrato kept; 1 as sung (optional @audio/tune-curve)", examples: ['drift 0', 'drift 0.5 2s..5s'], label: 'Changing drift' },
  center:    { usage: 'center FACTOR [RANGE]', desc: "Each note's centre about its semitone: 0 on it, 1 as sung, its vibrato and drift kept (optional @audio/tune-curve)", examples: ['center 0', 'center 0.5 2s..5s'], label: 'Centring notes' },
  formant:   { usage: 'formant SEMI [RANGE]', desc: 'Move the formants in semitones, pitch kept: up a smaller, brighter voice, down a larger, darker one', examples: ['formant 3', 'formant -2 1s..3s'], label: 'Moving formants' },
  insert:    { usage: 'insert SRC [OFF] [XFADE]', desc: 'Insert audio at position (default: append); XFADE crossfades both seams', examples: ['insert other.wav 3s', 'insert other.wav 3s 10ms'], label: 'Inserting' },
  mix:       { usage: 'mix SRC [OFF] [GAIN]', desc: 'Mix in another audio file, at an offset and level', examples: ['mix bg.wav 0s', 'mix bed.mp3 0s -18db'], label: 'Mixing' },
  remix:     { usage: 'remix CH|MAP', desc: 'Change channel count or remap', examples: ['remix 1', 'remix 2', 'remix 1,0'], label: 'Remixing' },
  pan:       { usage: 'pan VALUE [RANGE]', desc: 'Stereo balance: -1 left, 0 center, 1 right', examples: ['pan -0.5', 'pan 1 2s..5s'], label: 'Panning' },
  filter:    { usage: 'filter TYPE ...ARGS', desc: 'Generic filter dispatch', examples: ['filter highpass 80hz'], label: 'Filtering', kind: 'filter', values: { type: ['highpass', 'lowpass', 'eq', 'lowshelf', 'highshelf', 'notch', 'bandpass', 'allpass'] } },
  highpass:  { usage: 'highpass FC [ORDER]', desc: 'High-pass filter', examples: ['highpass 80hz', 'highpass 120hz 4'], label: 'Filtering', kind: 'filter' },
  lowpass:   { usage: 'lowpass FC [ORDER]', desc: 'Low-pass filter', examples: ['lowpass 8khz', 'lowpass 4khz 4'], label: 'Filtering', kind: 'filter' },
  eq:        { usage: 'eq FC GAIN [Q]', desc: 'Parametric EQ', examples: ['eq 1khz -3db', 'eq 300hz 2 0.5'], label: 'Filtering', kind: 'filter' },
  lowshelf:  { usage: 'lowshelf FC GAIN [Q]', desc: 'Low shelf filter', examples: ['lowshelf 200hz -3db'], label: 'Filtering', kind: 'filter' },
  highshelf: { usage: 'highshelf FC GAIN [Q]', desc: 'High shelf filter', examples: ['highshelf 8khz 2db'], label: 'Filtering', kind: 'filter' },
  notch:     { usage: 'notch FC [Q]', desc: 'Notch (band-reject) filter', examples: ['notch 60hz', 'notch 50hz 50'], label: 'Filtering', kind: 'filter' },
  bandpass:  { usage: 'bandpass FC [Q]', desc: 'Band-pass filter', examples: ['bandpass 1khz', 'bandpass 440hz 10'], label: 'Filtering', kind: 'filter' },
  allpass:   { usage: 'allpass FC [Q]', desc: 'All-pass filter (phase shift)', examples: ['allpass 1khz', 'allpass 440hz 10'], label: 'Filtering', kind: 'filter' },
  vocals:    { usage: 'vocals [MODE]', desc: 'Vocal isolation (default) or removal', examples: ['vocals', 'vocals remove'], label: 'Processing vocals', values: { mode: ['isolate', 'remove'] } },
  dither:    { usage: 'dither [BITS] [shape:true]', desc: 'TPDF dither to target bit depth (default: 16). shape:true enables 2nd-order noise shaping.', examples: ['dither', 'dither 8', 'dither 16 shape:true'], label: 'Dithering' },
  crossfeed: { usage: 'crossfeed [FC] [LEVEL]', desc: 'Headphone crossfeed for improved imaging', examples: ['crossfeed', 'crossfeed 500hz 0.4'], label: 'Applying crossfeed' },
  convolve:  { usage: 'convolve IR [MIX] [normalize:true] [tail:false]', desc: 'Through an impulse response (a room, a plate, a cabinet): no latency, its decay rendered past the end', examples: ['convolve hall.wav', 'convolve cab.wav 1 normalize:true save amped.wav'], label: 'Convolving' },
  plugin:    { usage: 'plugin NAME [key:value…]', desc: 'A native plugin (VST3, CLAP, AU, LV2) through @audio/host: its parameters by key (audio --plugins NAME)', examples: ['plugin AUDelay delayTime:0.25 feedback:40', "plugin 'RX 12 De-click' sensitivity:6 save clean.wav"], label: 'Running the plugin' },
  resample:  { usage: 'resample RATE [type:sinc]', desc: 'Change sample rate: down through an anti-aliasing sinc, up by linear interpolation; type:sinc reads up through a sinc too (flat to the top, about twice the time)', examples: ['resample 48000', 'resample 22050', 'resample 96000 type:sinc'], label: 'Resampling' },
  crossfade: { usage: 'crossfade SRC [DUR] [CURVE]', desc: 'Crossfade into another audio file', examples: ['crossfade next.wav 2s', 'crossfade next.wav 0.5s cos'], label: 'Crossfading' },
  align:     { usage: 'align REF', desc: 'Move in time onto a reference it plays with (a part remade or recorded apart): head cut, or silence before it; a lag that grows along it (another clock, another tempo) read back or stretched to the reference first (drift:false: the lag alone)', examples: ['align original-voice.wav', 'align mix.wav save aligned.wav'], label: 'Aligning' },
  match:     { usage: 'match REF [AMOUNT]', desc: 'Match EQ: fit parametric bands so the tone follows a reference (amount 0..1)', examples: ['match reference.wav', 'match reference.wav 0.7'], label: 'Matching' },
  spectral:  { usage: 'spectral [BAND] [DB] [RANGE]', desc: 'Gain on a time × frequency region; default removes it', examples: ['spectral 1khz..4khz -30db 2.1s..2.4s', 'spectral 6khz..9khz 5s..5.2s'], label: 'Editing spectrum' },
  repair:    { usage: 'repair [BAND] RANGE', desc: 'Rebuild a damaged range from its surroundings', examples: ['repair 1.2s..1.25s', 'repair 0..3khz 1.2s..1.25s'], label: 'Repairing' },
  declick:   { usage: 'declick [THRESHOLD] [RANGE]', desc: 'Remove clicks, each rebuilt from around it: THRESHOLD (8) is how far one stands out of the sound around it, lower finds fainter; in RANGE, the clicks there', examples: ['declick', 'declick 5', 'declick 12.31s..12.33s'], label: 'Removing clicks' },
  denoise:   { usage: 'denoise [DB] [THRESHOLD] noise:RANGE [RANGE]', desc: 'Remove a steady noise (hiss, hum, fan, room tone) learned where it plays alone: noise:RANGE; it goes DB down (12) everywhere, or in RANGE', examples: ['denoise noise:0..0.5s', 'denoise 20 noise:3.1s..3.6s save clean.wav'], label: 'Denoising' },
  recover:  { usage: 'recover [CUTOFF]', desc: 'A voice\'s band lost above CUTOFF Hz (a phone line, a codec, a 16 kHz file; found where the spectrum falls off a cliff if not given) rebuilt from its own harmonics and breath', examples: ['recover', 'recover 4000', 'recover normalize podcast'], label: 'Recovering bandwidth' },
  deepfilter: { usage: 'deepfilter [LIMIT]', desc: 'Speech out of noise by DeepFilterNet3 (optional @audio/neural-denoise 0.8.1 or later; 8 MB model, downloaded once): what the model took comes back LIMIT dB down (18; 0: nothing taken under the voice; inf: no limit), and in the voice\'s pauses noise near it goes down to floor:DB under the voice (40; 0: none); everywhere:true takes the floor under the voice too; held sung notes kept', examples: ['deepfilter', 'deepfilter 12', 'deepfilter inf', 'deepfilter everywhere:true', 'deepfilter normalize podcast'], label: 'Enhancing speech' },
  dereverb: { usage: 'dereverb [REDUCTION]', desc: 'The room off a voice by a trained model (optional @audio/neural-separate, and @audio/neural-denoise to tell music; 60 MB model, downloaded once): the room down REDUCTION dB (60: gone), early reflections and tail alike; music passes untouched (music:enhance takes it too); method:wpe needs no model and takes about 6 dB of the late tail', examples: ['dereverb', 'dereverb 12', 'dereverb method:wpe'], label: 'Removing room echo' },
  vocos:    { usage: 'vocos', desc: 'A voice made again by Vocos, a neural vocoder (optional @audio/neural-vocode; 27 MB model, downloaded once): what another vocoder left (a TTS voice ringing, its frames echoing 10 to 30 ms later) gives way to Vocos\'s own; Vocos makes nothing above 12 kHz, so the input is kept above crossover:HZ (11000; 0 for Vocos\'s alone)', examples: ['vocos', 'vocos crossover:0', 'vocos normalize podcast'], label: 'Revocoding' },
  restore:  { usage: 'restore [STRENGTH]', desc: 'A voice back to a studio take by a neural model (optional @audio/neural-restore, its weights in the neural cache until they are hosted): the room, the noise, the codec and the missing top band gone, 48 kHz full band; STRENGTH (1) mixes the input back, 0.7 being 70 % the model\'s', examples: ['restore', 'restore 0.7', 'restore normalize podcast'], label: 'Restoring' },
  derustle: { usage: 'derustle [REDUCTION]', desc: 'A clip-on mic\'s clothing rustle off the voice by DeepFilterNet3 (optional @audio/neural-denoise; 8 MB model, downloaded once): rustle down to REDUCTION dB under the voice (45), the room\'s steady tone kept 12 dB down; ambience:false takes it all', examples: ['derustle', 'derustle 30', 'derustle ambience:false'], label: 'Removing rustle' },
  crossover: { usage: 'crossover FREQS...', desc: 'Split into frequency bands — N freqs → N+1 bands × channels (LR4)', examples: ['crossover 200hz', 'crossover 300hz 3khz save bands.wav'], label: 'Splitting bands' },
  phase:     { usage: 'phase [DEG] [RANGE]', desc: 'Turn every frequency\'s phase by DEG degrees, magnitudes kept; 180 inverts polarity; none: the angle over time that lowers the peaks most', examples: ['phase', 'phase 180', 'phase 180 channel:1', 'phase 90 2s..5s'], label: 'Turning phase' },
  azimuth:   { usage: 'azimuth [MS]', desc: 'Line up a stereo pair: the second channel moved MS earlier onto the first; none: its delay and polarity measured over time, a pair in line left as it is', examples: ['azimuth', 'azimuth 0.12'], label: 'Aligning channels' },
  rebalance: { usage: 'rebalance [VOCALS] [BASS] [DRUMS] [OTHER]', desc: 'A song\'s vocals, bass, drums and the rest, each at its own level in dB (-60 all but removes one), by a separation model (optional @audio/neural-separate; model:NAME, scnet-large by default, its weights exported once)', examples: ['rebalance 6', 'rebalance -60', 'rebalance 0 0 -6', 'rebalance 0 -60 -60 -60'], label: 'Rebalancing' },
  scene:     { usage: 'scene [DIALOGUE] [MUSIC] [EFFECTS]', desc: 'A soundtrack\'s dialogue, music and effects, each at its own level in dB (-60 all but removes one), by a separation model (optional @audio/neural-separate; model:NAME, mrx by default, tiger better and thirty times slower, its weights exported once)', examples: ['scene 6', 'scene 0 -6', 'scene -60', 'scene 6 model:tiger'], label: 'Rebalancing the scene' },
  deconstruct: { usage: 'deconstruct [TONAL] [NOISE] [TRANSIENT] [RANGE]', desc: 'The tonal, noisy and transient parts, each at its own level in dB (-60 all but removes one); separation:N (2) tells them apart more strictly', examples: ['deconstruct 0 -12', 'deconstruct 0 0 -6', 'deconstruct -60 0 0 separation:3'], label: 'Deconstructing' },
  codec:     { usage: 'codec [FORMAT] [KBPS] [RANGE]', desc: 'The sound as a lossy codec gives it back, lined up with the input: mp3 (default), aac, opus, vorbis, at KBPS (128); mp3 quality:V (VBR); gsm (13 kbps, 8 kHz)', examples: ['codec', 'codec aac 256', 'codec mp3 quality:2', 'codec gsm', 'codec opus 96 save heard.wav'], label: 'Encoding and decoding', values: { format: ['mp3', 'aac', 'opus', 'vorbis', 'gsm'] } },
  roomtone:  { usage: 'roomtone [THRESHOLD]', desc: "Fill digital silence (edited pauses, pad) with the recording's own room tone", examples: ['roomtone', 'trim pad 1.5s 2s roomtone check acx'], label: 'Filling room tone' },
  master:    { usage: 'master REF', desc: 'A recipe: master to a reference track, as a group of two edits, match (its tone in mid and side) and normalize (its loudness, under -1 dBTP; ceiling:N)', examples: ['master ref.wav save out.wav', 'master ref.wav ceiling:-2 check spotify', 'plan master ref.wav'], label: 'Mastering' },
  deslop:    { usage: 'deslop [INTENSITY]', desc: 'A recipe: a generated track (Suno, Udio and their kind) remastered by what it carries, a first hand, as a group of the edits it measures the need for: declip, deconstruct (the hiss that fills its top lowered), eq (a band standing over what finished music keeps cut), then normalize to streaming loudness (target:NAME, spotify); INTENSITY 0..2 (1) scales what shapes the sound', examples: ['deslop save remaster.wav', 'deslop 0.5 target:podcast save out.mp3', 'plan deslop'], label: 'Deslopping' },
  enhance:   { usage: 'enhance [TYPE] [INTENSITY]', desc: "A recipe: the take repaired and finished by what @audio/chain measures in it, as a group of the edits it plans: repairs (declip, declick, deplosive, dehum, omlsa or deepfilter, dereverb, deesser) where found, highpass, tone (stage eq) and glue (multiband) where past what clean takes keep, then gain and limiter to loudness under ceiling:N (-1) dBTP; TYPE speech (-16 LUFS), music or voice-music (-14); INTENSITY 0..2 (1); targetLufs:N", examples: ['enhance save fixed.wav', 'enhance music save out.wav', 'enhance speech 0.5 check podcast', 'plan enhance'], label: 'Repairing' },
  group:     { usage: 'group [NAME] … end', desc: 'A group of edits under a name: what stands between it and end goes together (a recipe applied lands as one); nothing of the sound changes by it', examples: ['group tone highpass 80 gain -3 end save out.wav'], label: 'Grouping' },
  end:       { usage: 'end', desc: 'The group open closed', examples: ['group tone highpass 80 end'], label: 'Grouping' },
  stage:     { usage: 'stage NAME [key:value…]', desc: "One of @audio/chain's stages as chain runs it, where enhance plans one this library has no op of its own for: eq (its FIR tone EQ: correction, dB a bin, and taps), multiband (its glue: freqs, threshold, ratio…), width (to a reference's)", examples: ['plan enhance'], label: "Running chain's stage" },
  write:     { usage: 'write DATA [RANGE]', desc: 'Write raw sample values at a position (via --edits)', examples: ['write [0,0] 1s..1.1s'], label: 'Writing' },
  split:     { usage: 'split TIMES... | split --cue FILE', desc: 'Split into parts at times or cue-sheet tracks ({i}/{title}/{name} in output)', examples: ['split 30s 60s save part-{i}.wav', 'split --cue album.cue save "{i} - {title}.mp3"'], label: 'Splitting' },
  transform: { usage: 'transform FN', desc: 'Apply a custom per-block function (plugin/library API)', examples: ['transform myFn'], label: 'Transforming' },
  // ── sinks (terminate chain) ─────────────────────────────────────────────
  play:   { usage: 'play [loop]', desc: 'Open player UI (autoplay)', examples: ['play', 'play loop', '1s..10s play loop', 'normalize play'], kind: 'sink' },
  stat:   { usage: 'stat [NAMES...]', desc: 'Print analysis (default: overview)', examples: ['stat', 'stat loudness rms', 'stat spectrum 128'], kind: 'sink', params: () => wrapWords(Object.keys(audio.stat())) },
  check:  { usage: 'check SPEC | NAME:LIMIT…', desc: 'Pass or fail each rule of a delivery spec (a rule its source only recommends marked so), or limits of your own on stats by name (MIN..MAX, ..MAX, MIN.., VALUE±TOL), a fix named for each fail; exits 1 on a fail', examples: ['check podcast', 'normalize podcast check podcast', 'check acx --json', 'check loudness:-17..-15 truepeak:..-1'], kind: 'sink', params: () => specs.join(', ') },
  plan:   { usage: 'plan RECIPE [ARGS…]', desc: 'What a recipe (enhance, deslop, master) would land as on the sound as the chain before it leaves it, nothing changed: each edit of its group as a call, why under it (a long array shortened); --json: the plan whole, its edits as --edits reads them', examples: ['plan enhance', 'plan auto music', 'highpass 80 plan deslop 0.5', 'plan master ref.wav', 'plan deslop --json > deslop.json'], kind: 'sink', params: () => wrapWords(audio.recipe()) },
  compare: { usage: 'compare BEFORE', desc: 'What changed from BEFORE, measured: each measure before and after (loudness LUFS, true peak dBTP, noise floor and each octave dB, stereo, clipping samples), the lag its readings agree on, the stretches they were read over and those that shared no waveform, or why there is none (short, unrelated, varies, repeats), and at the lag the gain, polarity, what is left (dB) and the voice band of its voiced frames (the median change and 10th, 90th in dB; the shares 10 dB under and over the median, silenced); a line for each measure past its resolution. --json: every measure with its unit; lag and period in s, why, readings, gain and difference in dB, voice', examples: ['compare before.wav', 'omlsa normalize podcast compare in.wav', 'compare golden.wav --json'], kind: 'sink' },
  save:   { usage: 'save PATH [BITRATE] [DEPTH]', desc: 'Encode and write to file (or - for stdout); lossless keeps the source depth; .edl/.fcpxml/.otio write the cuts for a video editor (fps:N)', examples: ['save out.wav', 'save out.mp3 192k', 'save out.wav 24bit', 'save out.m4a codec:alac', 'shrink save cuts.edl', 'save -'], kind: 'sink' },
  // ── sources (provide input) ─────────────────────────────────────────────
  record: { usage: 'record [DUR]', desc: 'Capture from microphone (to recording.wav when no sink follows)', examples: ['record save out.wav', 'record 30s normalize save out.wav'], kind: 'source' },
}

// Inject help into op descriptors so registry is the source of truth.
// Plugin-declared descriptor help wins over the CLI's built-in table.
for (let [name, h] of Object.entries(HELP)) {
  let op = audio.op(name)
  if (op) op.help ??= h
}

/** Synthesize help from a contract plugin's param metadata (introspectable params). */
function pluginHelp(name, desc) {
  let m = desc.plugin, specs = m.params || {}
  let args = Object.keys(specs).map(k => k.toUpperCase()).join(' ')
  let params = Object.entries(specs).map(([k, sp]) => {
    if (sp.type === 'enum') return `    ${k}  ${sp.values.join('|')} (default ${sp.default})`
    if (sp.type === 'bool') return `    ${k}  true|false (default ${sp.default})`
    return `    ${k}  ${sp.min}..${sp.max}${sp.unit ? ' ' + sp.unit : ''} (default ${sp.default})`
  }).join('\n')
  // a second input bus reads its signal from key:FILE (sidechain)
  if (Array.isArray(m.channels?.inputs) && m.channels.inputs.length > 1) params += `\n    key  FILE, sidechain input (${name} key:voice.wav)`
  // the tail it declares; a repair's or a pitch shift's (keeps) renders only with tail:true
  let t = m.tail, tail = typeof t === 'number' && t ? `tail ${t}s` : t ? 'tail: param-dependent' : ''
  return { usage: `${name} [${args}]`, desc: `Plugin${tail ? ` (${tail}${desc.keeps ? ', rendered with tail:true' : ''})` : ''}`, examples: [], params }
}

/** Op `name`'s enumerated params, { param: values } (vocals: mode isolate|remove): a plugin's from its manifest, a
 *  built-in's from its help's `values`. */
function enums(name) {
  let d = audio.op(name), specs = d?.plugin?.params
  return specs ? Object.fromEntries(Object.entries(specs).filter(([, sp]) => sp.type === 'enum').map(([k, sp]) => [k, sp.values])) : (d?.help ?? HELP[name])?.values
}

/** The parameter of op `name` whose enumerated values include `word` */
function enumParam(name, word) {
  let values = enums(name)
  for (let k in values) if (values[k].includes(word)) return k
}

/** What ±Infinity means to op `desc`'s options, where it means something (its `nonfinite`, plan.js): one line each, as
 *  written on the command line (rebalance vocals:-inf  muted); none where it means nothing, refused at the call */
function infinities(desc) {
  let nf = desc?.nonfinite, names = [...new Set([...desc?.params ?? [], ...typeof nf === 'object' && nf ? Object.keys(nf) : nf?.options ?? []])]
  let lines = []
  for (let k of names.map(p => p.replace(/^\.\.\./, ''))) {
    let ok = typeof nf === 'function' ? nf(k, {}) : nf?.[k]
    if (ok && ok !== true) for (let [v, m] of Object.entries(ok)) lines.push(`    ${k}:${v === 'Infinity' ? 'inf' : '-inf'}  ${m}`)
  }
  return lines.join('\n')
}

/** Word-wrap names into indented help lines. */
function wrapWords(words, width = 78) {
  let lines = [], line = '  '
  for (let w of words) {
    if (line.length > 2 && line.length + w.length + 1 > width) { lines.push(line); line = '  ' }
    line += (line.length > 2 ? ' ' : '') + w
  }
  return [...lines, line].join('\n')
}

function showOpHelp(name) {
  name = RENAMED[name] ?? name
  let desc = audio.op(name)
  let h = desc?.help || HELP[name] || (desc?.plugin && pluginHelp(name, desc))
  if (!h) { console.error(`No help for: ${name}`); return }
  console.log(`\n  ${h.usage}\n\n  ${h.desc}\n`)
  let params = typeof h.params === 'function' ? h.params() : h.params
  if (params) console.log('  Params:\n' + params + '\n')
  let inf = infinities(desc)
  if (inf) console.log('  Infinity:\n' + inf + '\n')
  if (h.examples.length) console.log('  Examples:')
  let sinkless = ex => !/(^|\s)(save|play|stat|check|compare)(\s|$)/.test(ex)
  for (let ex of h.examples) console.log(`    ${h.kind === 'source' ? `audio ${ex}` : h.kind === 'sink' ? `audio in.wav ${ex}` : `audio in.wav ${ex}${sinkless(ex) ? ' save out.wav' : ''}`}`)
  console.log()
}

/**
 * Parse audio CLI args as a pipeline:
 *   audio [source] [transforms...] [sink] [options]
 *
 * Source: file path | 'record' | null (stdin)
 * Transforms: positional ops from audio.op() registry (gain, eq, fade, …)
 * Sink: 'play' | 'stat [NAMES...]' | 'save PATH'  (default: 'stat')
 */
function parseArgs(args) {
  let source = null, transforms = [], sink = null, range = null
  let format = null, verbose = false, showHelp = false, force = false, json = false, device = null
  let edits = null, helpOp = null, concatFiles = [], cue = null
  let i = 0

  // First positional: source — `record` verb or file path (skip ranges/times/ops/sinks → those keep source = stdin)
  if (args.length && !isFlag(args[0])) {
    let a0 = args[0]
    if (SOURCE_VERBS.has(a0)) source = args[i++]
    else if (!isOpName(a0) && !SINK_VERBS.has(a0) && !isRange(a0) && !isTime(a0)) source = args[i++]
  }

  while (i < args.length) {
    let arg = args[i]

    if (arg === '--help' || arg === '-h') { showHelp = true; i++; continue }
    if (arg === '--verbose') { verbose = true; i++; continue }
    if (arg === '--json') { json = true; i++; continue }
    if (arg === '--format') { format = args[++i]; i++; continue }
    if (arg === '--force' || arg === '-f') { force = true; i++; continue }
    // (--macro, its name till 2.20: a macro is a script, and this is a list of edits read from a file)
    if (arg === '--edits' || arg === '--macro') { if (arg === '--macro') outdated('--macro', '--edits'); edits = args[++i]; i++; continue }
    if (arg === '--cue') { cue = args[++i]; i++; continue }
    if (arg === '--device') { device = args[++i]; i++; continue }
    // Compat shortcuts: -p ⇔ play, -o PATH ⇔ save PATH, -l ⇔ play loop
    if (arg === '--play' || arg === '-p') { sink = sink || { name: 'play', args: [] }; i++; continue }
    if (arg === '--output' || arg === '-o') { sink = { name: 'save', args: [args[++i]] }; i++; continue }
    if (arg === '--loop' || arg === '-l') { sink = sink || { name: 'play', args: [] }; if (!sink.args.includes('loop')) sink.args.push('loop'); i++; continue }

    if (arg === '+') {
      i++
      if (i < args.length && !isFlag(args[i]) && !isOpName(args[i]) && !isVerb(args[i])) {
        concatFiles.push(args[i++])
      } else throw new Error('Expected file after +')
      continue
    }

    if (isFlag(arg)) throw new Error(`Unknown flag: ${arg}`)

    // Bare range: `song.mp3 10s..20s play` — scopes the entire chain
    if (isRange(arg) && !isOpName(arg)) {
      range = parseRange(arg); i++; continue
    }
    // Bare time: `audio 1s play` / `audio song.mp3 1s play` — start offset, open-ended
    if (!isOpName(arg) && !SINK_VERBS.has(arg) && isTime(arg)) {
      range = { offset: parseValue(arg), duration: undefined }
      i++; continue
    }

    // Sink — terminates the chain; collect remaining positional args (ranges hoisted to top-level)
    if (SINK_VERBS.has(arg)) {
      let name = arg; i++
      let sinkArgs = [], sinkOpts = {}, kv, m
      while (i < args.length && !isFlag(args[i])) {
        let a = args[i++]
        if (isRange(a)) range = parseRange(a)
        // a check's limit as written (loudness:-17..-15): check() reads its grammar, not a time range
        else if (name === 'check' && (m = a.match(/^([a-zA-Z]\w*):(.+)$/))) sinkOpts[m[1]] = m[2]
        else if (kv = namedOpt(a)) sinkOpts[kv[0]] = kv[1]
        // encoder shorthands after the path: 192k = bitrate (kbps), 24bit = sample depth
        else if (name === 'save' && sinkArgs.length && (m = a.match(/^(\d+)k(?:bps)?$/i))) sinkOpts.bitrate = +m[1]
        else if (name === 'save' && sinkArgs.length && (m = a.match(/^(\d+)-?bits?$/i))) sinkOpts.bitDepth = +m[1]
        // a sink takes a path or a name, never Infinity: a file or a stat called inf stays one
        else sinkArgs.push(INF.test(a) ? a : parseValue(a))
      }
      if (sinkArgs.length === 0 && i < args.length && (args[i] === '--help' || args[i] === '-h')) {
        helpOp = name; i++; continue
      }
      sink = { name, args: sinkArgs, opts: sinkOpts }
      continue
    }

    // Transform op: positional args, `name:value` options, and one time range anywhere
    // (an op by a name it had before runs as the one it is now, the library saying so: plan.js renamed)
    let name = renamed(arg), opArgs = [], opOpts = null, kv
    let offset = null, duration = null, params = audio.op(name)?.params ?? []
    i++
    while (i < args.length && !isFlag(args[i])) {
      // One of the op's enumerated values binds to its parameter, though it names an op too (vocals remove,
      // filter highpass): in place when it comes in its turn, by name otherwise; once, so a second starts an op
      let p = enumParam(name, args[i]), at = params.indexOf(p)
      if (p && (opOpts?.[p] !== undefined || at >= 0 && at < opArgs.length)) p = null
      if (!p && (isOpName(args[i]) || isVerb(args[i]))) break
      let tok = args[i++]
      if (p) { if (at === opArgs.length) opArgs.push(tok); else (opOpts ??= {})[p] = tok }
      else if (kv = namedOpt(tok, (v, k) => paramValue(name, k, v))) (opOpts ??= {})[kv[0]] = kv[1]
      else if (isRange(tok)) ({ offset, duration } = parseRange(tok))
      else opArgs.push(paramValue(name, params[opArgs.length], tok))
    }
    if (opArgs.length === 0 && !opOpts && offset == null && i < args.length && (args[i] === '--help' || args[i] === '-h')) {
      helpOp = name; i++; continue
    }
    transforms.push({ name, args: opArgs, offset, duration, ...(opOpts && { opts: opOpts }) })
  }

  // Expand fade shorthand: bare `fade` or `fade IN -OUT` → two fade ops, both keeping the op's range
  transforms = transforms.flatMap(op => {
    if (op.name !== 'fade') return [op]
    let nums = op.args.filter(a => typeof a === 'number')
    let curve = op.args.find(a => typeof a === 'string')
    if (nums.length === 0)
      return [{ name: 'fade', args: [0.5], curve, offset: op.offset, duration: op.duration, opts: op.opts },
              { name: 'fade', args: [-0.5], curve, offset: op.offset, duration: op.duration, opts: op.opts }]
    if (nums.length === 1 && nums[0] > 0)
      return [{ name: 'fade', args: [nums[0]], curve, offset: op.offset, duration: op.duration, opts: op.opts },
              { name: 'fade', args: [-nums[0]], curve, offset: op.offset, duration: op.duration, opts: op.opts }]
    if (nums.length === 2 && nums[0] > 0 && nums[1] < 0)
      return [{ name: 'fade', args: [nums[0]], curve, offset: op.offset, duration: op.duration, opts: op.opts },
              { name: 'fade', args: [nums[1]], curve, offset: op.offset, duration: op.duration, opts: op.opts }]
    return [op]
  })

  // Default sink: `stat` (overview); run() opens the player instead for a file at a terminal
  if (!sink && !showHelp && !helpOp) sink = { name: 'stat', args: [], implied: true }

  return { source, transforms, sink, range, format, verbose, showHelp, force, edits, helpOp, concatFiles, cue, json, device }
}

/** Parse a cue sheet into { title, performer, tracks: [{ n, title, performer, at }] }.
 *  INDEX 01 marks track starts as mm:ss:ff (75 frames per second). */
export function parseCue(text) {
  let disc = { title: null, performer: null, tracks: [] }, cur = null, m
  for (let line of text.split(/\r?\n/)) {
    if (m = line.match(/^\s*TRACK\s+(\d+)/i)) disc.tracks.push(cur = { n: +m[1], title: null, performer: null, at: null })
    else if (m = line.match(/^\s*TITLE\s+"?([^"]*)"?/i)) (cur || disc).title = m[1]
    else if (m = line.match(/^\s*PERFORMER\s+"?([^"]*)"?/i)) (cur || disc).performer = m[1]
    else if (m = line.match(/^\s*INDEX\s+01\s+(\d+):(\d{2}):(\d{2})/i)) { if (cur) cur.at = +m[1] * 60 + +m[2] + +m[3] / 75 }
  }
  disc.tracks = disc.tracks.filter(t => t.at != null)
  return disc
}

const SOURCE_OPS = new Set(['mix', 'insert', 'crossfade', 'match', 'master', 'align'])

async function resolveSourceArgs(op) {
  // key:FILE: sidechain / reference input of keyed ops (ducker, match, …)
  if (typeof op.opts?.key === 'string') op.opts.key = await audio(op.opts.key)
  if (!SOURCE_OPS.has(op.name)) return
  for (let i = 0; i < op.args.length; i++) {
    if (typeof op.args[i] === 'string' && !op.args[i].startsWith('-')) {
      op.args[i] = await audio(op.args[i])
    }
  }
}

function opCallArgs(op) {
  let args = (op.args || []).slice()
  let callOpts = op.opts ? { ...op.opts } : {}
  // A range fills leading at/duration params (remove 2s..4s 10ms → at, duration, crossfade)
  let p = audio.op(op.name)?.params
  if (op.offset != null && p?.[0] === 'at' && p[1] === 'duration') args.unshift(op.offset, op.duration)
  else {
    if (op.offset != null) callOpts.at = op.offset
    if (op.duration != null) callOpts.duration = op.duration
  }
  if (op.curve) callOpts.curve = op.curve
  if (Object.keys(callOpts).length) args.push(callOpts)
  return args
}

// ── I/O ──────────────────────────────────────────────────────────────────

/** stdin as a byte stream: decoding starts with the first chunk, so a live pipe never waits for EOF. */
async function stdinStream() {
  let it = process.stdin[Symbol.asyncIterator](), first = await it.next()
  if (first.done) throw new Error('no input: pass a file, or pipe audio in')
  return (async function* () { yield first.value; for (let r; !(r = await it.next()).done;) yield r.value })()
}

/** Single-line prompt with optional default. Returns trimmed input, or null if cancelled.
 *  Preserves any existing 'data' listeners so callers (like the player UI) keep working after.
 *  io params are injectable for tests (default: process.stdin/stderr). */
async function prompt(label, defVal = '', { stdin = process.stdin, stderr = process.stderr } = {}) {
  if (!stdin.isTTY) return null
  let wasRaw = stdin.isRaw
  let saved = stdin.listeners('data')
  for (let l of saved) stdin.removeListener('data', l)
  stdin.setRawMode(false)
  stderr.write(`\r\x1b[K${label}${defVal ? `[${defVal}] ` : ''}`)
  stdin.resume()
  stdin.setEncoding('utf8')
  let line = await new Promise(resolve => {
    let buf = ''
    let onData = chunk => {
      for (let ch of chunk.toString()) {
        if (ch === '\r' || ch === '\n') { stdin.removeListener('data', onData); stderr.write('\n'); return resolve(buf) }
        if (ch === '\x03') { stdin.removeListener('data', onData); return resolve(null) }
        if (ch === '\x7f' || ch === '\b') buf = buf.slice(0, -1)
        else buf += ch
      }
    }
    stdin.on('data', onData)
  })
  if (wasRaw) stdin.setRawMode(true)
  for (let l of saved) stdin.on('data', l)
  return (line ?? '').trim() || defVal || null
}

/** Default save path for an audio source — writes next to it (e.g. "a/b.mp3" → "a/b.out.mp3"). */
function defaultSavePath(src) {
  if (typeof src !== 'string' || !src) return 'out.wav'
  return src.replace(/(\.[^.]+)?$/, '.out$1')
}

/** Player 'save as' flow — prompt for path, confirm overwrite, encode + write.
 *  Returns { path, msg, cancelled, failed }. Pure-ish: I/O is injectable for tests. */
async function playerSave(a, src, opts = {}, io = {}) {
  let path = await prompt('Save as: ', defaultSavePath(src), io)
  if (!path) return { cancelled: true, msg: '' }
  if (!opts.force) {
    let { existsSync } = await import('fs')
    if (existsSync(path)) {
      let yn = await prompt(`${path} exists. Overwrite? [y/N] `, '', io)
      if (yn?.toLowerCase() !== 'y') return { cancelled: true, msg: 'Save cancelled.' }
    }
  }
  // Start the spinner BEFORE awaits — `await a.ready` and the encoder warm-up
  // can take seconds for big/streaming sources, and progress events only fire
  // once chunks start encoding. Without this, the UI looks frozen.
  let { onProgress, onStart } = opts
  if (onStart) onStart(path)
  if (!a.decoded) await a.ready
  let fmt = opts.format || path.split('.').pop()
  if (onProgress) a.on('progress', onProgress)
  try {
    await a.save(path, { format: fmt })
    return { path, msg: `Saved → ${path}` }
  } catch (e) {
    return { failed: true, path, msg: `Save failed: ${formatError(e)}` }
  } finally {
    if (onProgress) a.off?.('progress', onProgress)
  }
}

/** Prompt to overwrite if stdin is interactive; otherwise fail clearly rather than
 *  silently clobbering the file or crashing on setRawMode (stdin.isTTY, not stderr's —
 *  raw-mode reading needs stdin itself to be a TTY). */
async function confirmOverwrite(path) {
  let { existsSync } = await import('fs')
  if (!existsSync(path)) return
  if (!process.stdin.isTTY) throw new Error(`${path} already exists, use --force to overwrite`)
  process.stderr.write(`audio: ${path} already exists. Overwrite? [Y/n] `)
  await new Promise(resolve => {
    process.stdin.setRawMode(true)
    process.stdin.setEncoding('utf8')
    process.stdin.once('data', d => {
      process.stdin.setRawMode(false)
      process.stdin.pause()
      process.stderr.write('\n')
      if (d.toLowerCase() === 'n') { process.stderr.write('Aborted.\n'); process.exit(1) }
      resolve()
    })
    process.stdin.resume()
  })
}

function formatError(err) {
  return typeof err === 'string' ? err : err.message || String(err)
}

function fmtTime(s, full) {
  s = Math.max(0, s)
  let h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), sec = Math.floor(s % 60)
  return full || h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`
}

const STAT_UNITS = { db: 'dBFS', rms: 'dBFS', noisefloor: 'dBFS', loudness: 'LUFS', dialog: 'LUFS', momentary: 'LUFS', shortterm: 'LUFS', truepeak: 'dBTP', lra: 'LU', bpm: 'BPM', hnr: 'dB', harmonic: 'dBFS' }

function fmtStat(name, result) {
  if (result instanceof Float32Array || result instanceof Float64Array || Array.isArray(result)) {
    if (!result.length) { console.log(`  ${name.padEnd(12)} none`); return }
    // Object array (silence regions)
    if (result[0]?.at != null) {
      console.log(`  ${name}:`)
      for (let r of result) console.log(`    ${r.at.toFixed(3)}s  ${r.duration.toFixed(3)}s`)
    } else if (result instanceof Float64Array) {
      // Timestamp array (beats, onsets) — display as seconds
      console.log(`  ${name.padEnd(12)} ${result.length} events`)
      for (let i = 0; i < result.length; i++) console.log(`    ${result[i].toFixed(3)}s`)
    } else {
      // Indexed array (spectrum, cepstrum, binned stats)
      console.log(`  ${name}:`)
      let pad = String(result.length - 1).length
      for (let i = 0; i < result.length; i++) console.log(`    ${String(i).padStart(pad)}  ${Number(result[i]).toFixed(4)}`)
    }
  } else if (result != null && typeof result === 'object') {
    // Object-shaped stat (replaygain {gain,lufs}, melody {times,freqs}, structure
    // {boundaries,novelty}, similarity {score,…}) — one line per scalar field,
    // arrays summarized as counts
    console.log(`  ${name}:`)
    for (let [k, v] of Object.entries(result)) {
      if (typeof v === 'number') console.log(`    ${k.padEnd(12)} ${Number.isFinite(v) ? v.toFixed(4) : String(v)}`)
      else if (v?.length != null) console.log(`    ${k.padEnd(12)} ${v.length} values`)
      else console.log(`    ${k.padEnd(12)} ${String(v)}`)
    }
  } else {
    let unit = STAT_UNITS[name] || ''
    let val = typeof result === 'number' ? (Number.isFinite(result) ? result.toFixed(4) : '-Inf') : String(result)
    console.log(`  ${name.padEnd(12)} ${val}${unit ? ' ' + unit : ''}`)
  }
}

/** Hz as the editor writes it (app/ops.js): 113Hz, 1.04kHz. */
const fmtHz = f => f >= 1000 ? `${+(f / 1000).toFixed(2)}kHz` : `${Math.round(f)}Hz`

/** The spectrum band by band, each at its centre, under what its levels are (fn/spectrum.js): `edges` as melEdges()
 *  lays them out, `weighted` where A-weighting applies. */
function fmtSpectrum(db, edges, weighted) {
  let hz = edges.slice(1, -1).map(fmtHz), w = Math.max(...hz.map(s => s.length))
  console.log(`  spectrum: dB${weighted ? ', A-weighted' : ''}, ${db.length} mel bands from ${fmtHz(edges[0])} to ${fmtHz(edges.at(-1))}, each at its centre`)
  for (let i = 0; i < db.length; i++) console.log(`    ${hz[i].padStart(w)}  ${db[i].toFixed(1).padStart(6)}`)
}

/** Animated UI (spinner, player, meter) paints only on a terminal; piped stderr keeps plain messages. */
const paint = s => process.stderr.isTTY && process.stderr.write(s)

function spinnerBar(lbl) {
  let i = 0, pct = 0, speed = 0, info = '', t0 = Date.now(), spin = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'
  let cols = () => process.stderr.columns || 80
  let draw = () => {
    let spd = speed > 0 ? `  · ${speed.toFixed(1)}×` : ''
    let w = Math.max(8, Math.min(16, cols() - lbl.length - info.length - spd.length - 15))
    let fill = Math.round(pct / 100 * w)
    let bar = '━'.repeat(fill) + DIM + '─'.repeat(w - fill) + RST
    paint(`\r\x1b[K${spin[i++ % 10]} ${lbl} ${bar} ${pct}%${spd}${info}`)
  }
  // the first frame at once: the work after it may hold the thread past the first tick
  let id = setInterval(draw, 80)
  draw()
  return {
    label(l) { lbl = l },
    set(s) { info = s },
    progress(p, audioSec) {
      pct = Math.max(0, Math.min(100, Math.round(p * 100)))
      if (audioSec) {
        let dt = (Date.now() - t0) / 1000
        if (dt > 0.1) speed = audioSec / dt
      }
    },
    stop() { clearInterval(id); paint('\r\x1b[K'); return ((Date.now() - t0) / 1000).toFixed(1) }
  }
}

const DIM = '\x1b[2m', RST = '\x1b[0m'

function progressBar(played, decoded, total, width) {
  // When total unknown, add headroom so decoded doesn't fill to the end
  let ref = total > 0 ? total : decoded > 0 ? decoded + Math.max(decoded * 0.2, 2) : 1
  let pFill = Math.round(played / ref * width)
  let dFill = Math.round(decoded / ref * width)
  pFill = Math.max(0, Math.min(width, pFill))
  dFill = Math.max(pFill, Math.min(width, dFill))
  let empty = width - dFill
  // Dim track for unknown remaining — keeps bar visually full-width
  return '━'.repeat(pFill) + '─'.repeat(dFill - pFill) + (empty > 0 ? DIM + '─'.repeat(empty) + RST : '')
}

/** Progress label for an op — the descriptor/HELP label, or derived present-participle
 *  (dropping a silent trailing "e": write → Writing). */
function gerund(name) {
  let l = audio.op(name)?.help?.label ?? HELP[name]?.label
  if (l) return l
  let cap = name[0].toUpperCase() + name.slice(1)
  return /[^e]e$/.test(cap) ? cap.slice(0, -1) + 'ing' : cap + 'ing'
}
function opsLabel(ops) {
  return [...new Set(ops.map(o => gerund(o.name)))]
}

async function playback(p, totalSec, decodedSec, a, src, opts) {
  let hasEdits = opts?.hasEdits ?? false
  let editLabel = opts?.editLabel || ''

  let cols = () => process.stderr.columns || 80
  let nLines = 1
  const SPIN = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'
  let spinIdx = 0, smoothLufs = null

  // Waveform peak cache (one peak per page, computed incrementally)
  // Braille centered bars: expand from middle of 2×4 dot grid
  const WAVE = '\u2800\u2824\u2836\u28B6\u28FE\u28FF' // ⠀ ⠤ ⠶ ⢶ ⣾ ⣿
  let pagePeaks = [], peakMax = 0
  let updatePagePeaks = () => {
    if (!a) return
    for (let i = pagePeaks.length; i < a.pages.length; i++) {
      let pg = a.pages[i]
      if (!pg) break
      let ch0 = pg[0], max = 0
      for (let j = 0; j < ch0.length; j++) { let v = Math.abs(ch0[j]); if (v > max) max = v }
      pagePeaks.push(max)
      if (max > peakMax) peakMax = max
    }
  }

  let waveBar = (played, decoded, total, w) => {
    updatePagePeaks()
    if (!pagePeaks.length) return progressBar(played, decoded, total, w)
    let ref = total > 0 ? total : decoded > 0 ? decoded : 1
    let pCol = Math.round(played / ref * w), dCol = Math.round(decoded / ref * w)
    pCol = Math.max(0, Math.min(w, pCol)); dCol = Math.max(pCol, Math.min(w, dCol))
    let norm = peakMax > 1e-6 ? peakMax : 1
    let pStr = '', dStr = '', eStr = ''
    for (let i = 0; i < w; i++) {
      let pi = Math.min(Math.floor(i / w * pagePeaks.length), pagePeaks.length - 1)
      let level = pi < pagePeaks.length ? Math.round(pagePeaks[pi] / norm * 8) : 0
      let ch = '\u2581\u2582\u2583\u2584\u2585\u2586\u2587\u2588'[Math.max(0, Math.min(7, level - 1))] || ' '
      if (i < pCol) pStr += ch
      else if (i < dCol) dStr += ch
      else eStr += ' '
    }
    return pStr + DIM + dStr + RST + eStr
  }

  // FFT spectrum — via meter probe (listener-gated, peak-hold via meter opts)
  const SBARS = ' ▁▂▃▄▅▆▇█', SPEC_BINS = 128
  let liveSpec = null  // latest per-frame mel magnitudes, length SPEC_BINS
  if (fft) a?.meter({ type: 'spectrum', bins: SPEC_BINS, hold: 0.5 }, bins => { liveSpec = bins })

  // Auto-scaling: track running peak dB for spectrum
  let specMax = -60

  let spec = (sr, w, paused) => {
    if (!fft || !liveSpec) return DIM + '▁'.repeat(w) + RST
    // Downsample/upsample SPEC_BINS → w using area-weighted averaging
    let src = liveSpec, sn = src.length
    let resized = new Float32Array(w)
    for (let i = 0; i < w; i++) {
      let a0 = i / w * sn, a1 = (i + 1) / w * sn
      let lo = Math.floor(a0), hi = Math.min(sn - 1, Math.ceil(a1) - 1), n = 0, s = 0
      for (let k = lo; k <= hi; k++) { s += src[k]; n++ }
      resized[i] = n ? s / n : 0
    }
    // Auto-scale: find current max dB, decay peak slowly
    let curMax = -100, specDb = new Float32Array(w)
    for (let b = 0; b < w; b++) {
      specDb[b] = 20 * Math.log10(resized[b] + 1e-10)
      if (specDb[b] > curMax) curMax = specDb[b]
    }
    specMax = paused ? curMax : Math.max(curMax, specMax - 0.3)
    let floor = specMax - 48  // 48dB dynamic range, 6dB per level
    let levels = new Int8Array(w)
    for (let b = 0; b < w; b++) levels[b] = Math.round((specDb[b] - floor) / 6)
    let lo = 0, hi = w - 1
    while (lo < w && levels[lo] <= 0) lo++
    while (hi > lo && levels[hi] <= 0) hi--
    let out = lo > 0 ? DIM + '▁'.repeat(lo) + RST : ''
    for (let b = lo; b <= hi; b++) out += SBARS[Math.max(1, Math.min(8, levels[b]))]
    let tail = w - 1 - hi
    if (tail > 0) out += DIM + '▁'.repeat(tail) + RST
    return out
  }

  let freqLabels = (sr, w) => {
    if (!fft || w < 20) return ''
    let fMax = Math.min(sr / 2, 20000), mMin = toMel(30), mMax = toMel(fMax)
    let marks = [[50,'50'],[100,'100'],[200,'200'],[500,'500'],[1000,'1k'],[2000,'2k'],[5000,'5k'],[10000,'10k']]
    let srLbl = fMax >= 1000 ? Math.round(fMax / 1000) + 'k' : Math.round(fMax) + ''
    let arr = new Array(w).fill(' ')
    // Max freq at right
    let srStart = w - srLbl.length
    if (srStart > 0) for (let i = 0; i < srLbl.length; i++) arr[srStart + i] = srLbl[i]
    // Freq marks
    for (let [f, lbl] of marks) {
      if (f > fMax) continue
      let pos = Math.round((toMel(f) - mMin) / (mMax - mMin) * (w - 1))
      let start = pos - Math.floor(lbl.length / 2)
      if (start < 0) start = 0
      if (start + lbl.length > srStart - 1) continue
      let ok = true
      for (let c = Math.max(0, start - 1); c < start + lbl.length + 1 && ok; c++) if (c < w && arr[c] !== ' ') ok = false
      if (!ok) continue
      for (let c = 0; c < lbl.length; c++) arr[start + c] = lbl[c]
    }
    return arr.join('')
  }

  const VOL = '▁▂▃▄▅▆▇'
  let volBar = v => {
    let n = Math.max(1, Math.min(7, Math.round(v * 7)))
    let tail = 7 - n
    return VOL.slice(0, n) + (tail ? DIM + '▁'.repeat(tail) + RST : '')
  }

  // File info (computed eagerly after decode, refreshed after ops)
  let fileInfo = null, msg = '', msgTimer = null
  // For edited audio that's already decoded, show basic info immediately
  if (hasEdits && a?.decoded) fileInfo = `${a.sampleRate >= 1000 ? Math.round(a.sampleRate / 1000) + 'k' : a.sampleRate}   ${a.channels}ch   ${fmtTime(a.duration)}`
  let flash = m => { msg = m; clearTimeout(msgTimer); msgTimer = setTimeout(() => { msg = ''; render(p.currentTime) }, 1500) }
  let fmtRate = sr => { let k = sr / 1000; return (k % 1 ? k.toFixed(1) : k) + 'k' }
  let refreshing = false
  let refreshInfo = async () => {
    if (!a?.decoded) return
    refreshing = true
    render(p.currentTime)
    try {
      let [clips, dcOff] = await a.stat(['clipping', 'dc'])
      let warn = ''
      if (clips.length) warn += `   ${clips.length} clip${clips.length > 1 ? 's' : ''}`
      if (Math.abs(dcOff) > 0.001) warn += `   dc:${dcOff.toFixed(4)}`
      fileInfo = `${fmtRate(a.sampleRate)}   ${a.channels}ch   ${fmtTime(a.duration)}${warn}`
    } catch { fileInfo = '(info unavailable)' }
    refreshing = false
    render(p.currentTime)
  }

  // Live BPM — 8s sliding window around current position, updated every 2s.
  // Cheap: reads from energy blocks already in memory, no second stream.
  let liveBpmStr = '   … BPM'  // placeholder until first detection completes
  let bpmHistory = [], lastBpmVal = 0
  let updateLiveBpm = async () => {
    if (!a?.decoded) return
    let t = p.currentTime, dur = a.duration, win = Math.min(8, dur)
    let at = Math.max(0, Math.min(t - win / 2, dur - win))
    // Energy ODF from cached blocks — instant, no streaming, no event-loop blocking.
    let reading = await a.stat('bpm', { at, duration: win, minConfidence: 0.04 })
    reading = reading > 0 ? Math.round(reading) : 0
    bpmHistory = [...bpmHistory.slice(-3), reading]
    let valid = bpmHistory.filter(b => b > 0)
    if (valid.length >= 1) {
      let sorted = [...valid].sort((a, b) => a - b)
      let median = sorted[Math.floor(sorted.length / 2)]
      let relSpread = (sorted[sorted.length - 1] - sorted[0]) / median
      lastBpmVal = median
      // Too variable (>25% spread): rhythm real but tempo unclear — show marker only
      // Somewhat variable (10-25%): show approximate value with ~
      // Stable (<10%): show clean value
      liveBpmStr = relSpread > 0.25 ? `   ~ BPM` : relSpread > 0.10 ? `   ~${median} BPM` : `   ${median} BPM`
    } else if (lastBpmVal > 0) {
      liveBpmStr = `   ~ BPM`
    } else {
      liveBpmStr = ''
    }
    render(p.currentTime)
  }

  ;(async () => {
    if (!a) return
    try {
      if (!a.decoded) await new Promise(r => { let id = setInterval(() => { if (a.decoded) { clearInterval(id); r() } }, 200) })
      await refreshInfo()
      await updateLiveBpm()
    } catch (e) { fail(e) }
  })()

  let prompting = false
  // Clear all player UI lines so a prompt has unobstructed space.
  let clearUI = () => {
    let out = '\r\x1b[K'
    for (let i = 1; i < nLines; i++) out += '\n\x1b[K'
    if (nLines > 1) out += `\x1b[${nLines - 1}A`
    paint(out)
    nLines = 1
  }

  let render = t => {
    if (prompting) return  // suspend during 'Save as:' / overwrite prompts
    let w = cols()
    let ts = totalSec?.() || 0, ds = decodedSec?.() ?? ts
    let icon = p.paused ? '▶' : '⏸'
    let ct = fmtTime(t, true), tt = ts > 0 ? '-' + fmtTime(ts - t, true) : '-0:00:00'
    let loop = p.loop ? '↻' : ' '
    let vb = volBar(p.volume)
    let rate = p.playbackRate !== 1 ? ` ${p.playbackRate}×` : ''
    let barStart = ct.length + 3  // icon + space + time + space
    let lpad = ' '.repeat(barStart)
    let pad = barStart + tt.length + 7 + 5 + rate.length  // 7 = vol visual width, +1 loop +1 space
    let barW = Math.max(10, w - pad)
    let bar = progressBar(t, ds, ts, barW)

    // Cursor at playback position in progress bar
    // Cursor position — same ref as progressBar so cursor stays within the bar's played region
    let cRef = ts > 0 ? ts : ds > 0 ? ds + Math.max(ds * 0.2, 2) : 1
    let pFill = Math.round(Math.min(t / cRef, 1) * barW)
    let cursorCol = barStart + pFill

    let out = `\r\x1b[K${icon} ${ct} ${bar} ${tt} ${loop} ${vb}${rate}`
    let newLines = 1

    if (fft) {
      let sw = barW
      let sr = p.sampleRate || 44100
      let s = spec(sr, sw, p.paused)
      out += `\n\x1b[K${lpad}${s}`
      newLines++
      let fl = freqLabels(sr, sw)
      if (fl.trim()) {
        out += `\n\x1b[K${lpad}${DIM}${fl.trimEnd()}${RST}`; newLines++
      }
    }

    // Info line
    let decoding = ''
    if (a && !a.decoded) {
      updatePagePeaks()
      decoding = `   ${SPIN[spinIdx++ % 10]} decoding`
    } else if (refreshing || (hasEdits && !p.block && !p.ended)) {
      decoding = `   ${SPIN[spinIdx++ % 10]} ${editLabel || 'processing'}`
    }

    // Rolling dBFS — the peak of the blocks' min and max over the last 3s; real-time, seek-safe
    let localDbStr = ''
    if (a?.stats?.min?.[0]?.length && a.stats.max?.[0]?.length) {
      let bs = a.stats.blockSize, sr = a.sampleRate
      let toB = Math.min(Math.floor(t * sr / bs) + 1, a.stats.max[0].length)
      let fromB = Math.max(0, toB - Math.ceil(3 * sr / bs))
      if (toB > fromB) {
        // both halves of the wave: a level read off the highs alone missed a peak that swings low
        let peak = peakOf(a.stats, Array.from({ length: a.channels }, (_, c) => c), fromB, toB)
        if (peak > 1e-6) localDbStr = `   ${(20 * Math.log10(peak)).toFixed(1)} dBFS`
      }
    }

    // Rolling LUFS — K-weighted energy over last 3s; real-time, seek-safe
    let localLufsStr = ''
    if (a?.stats?.energy?.[0]?.length) {
      let bs = a.stats.blockSize, sr = a.sampleRate
      let toB = Math.min(Math.floor(t * sr / bs) + 1, a.stats.energy[0].length)
      let fromB = Math.max(0, toB - Math.ceil(3 * sr / bs))
      if (toB > fromB) {
        let chs = Array.from({ length: a.channels }, (_, i) => i)
        let lufs = lufsFromEnergy(a.stats.energy, chs, sr, bs, fromB, toB)
        if (lufs !== null) {
          smoothLufs = smoothLufs == null ? lufs : 0.05 * lufs + 0.95 * smoothLufs
          localLufsStr = `   ${smoothLufs.toFixed(1)} LUFS`
        }
      }
    }

    let infoStr = msg || (fileInfo ? fileInfo + localDbStr + localLufsStr + liveBpmStr + decoding : (a ? `${fmtRate(a.sampleRate)}   ${a.channels}ch${decoding}` : ''))
    out += '\n\x1b[K'; newLines++
    if (infoStr) { out += `\n\x1b[K  ${DIM}${infoStr}${RST}`; newLines++ }

    for (let i = newLines; i < nLines; i++) out += '\n\x1b[K'
    let up = Math.max(newLines, nLines) - 1
    if (up > 0) out += `\x1b[${up}A`
    out += `\x1b[${cursorCol + 1}G`

    nLines = newLines
    paint(out)
  }

  render(0)
  let tick = setInterval(() => render(p.currentTime), 40)
  let bpmTick = setInterval(() => { updateLiveBpm().catch(fail) }, 2000)

  // Shared failure path for the async bits above (info/BPM bootstrap, live-BPM tick) and for
  // op-application errors signalled in from main() via opts.onError — formats+propagates the
  // error instead of an unhandled rejection/raw stack trace, and always restores the terminal.
  let fail = err => {
    clearInterval(tick); clearInterval(bpmTick)
    if (process.stdin.isTTY) { process.stdin.setRawMode(false); process.stdin.removeAllListeners('data') }
    clearUI()
    opts?.onError?.(err)
  }

  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true)
    process.stdin.resume()
    process.stdin.on('data', async key => {
      let k = key.toString()
      if (k === ' ') { p.paused ? p.resume() : p.pause(); render(p.currentTime) }
      else if (k === '\x1b[1;2C' || k === '\x1b[1;5C' || k === '\x1bf') { let t = Math.max(0, p.currentTime + 60); p.seek(t); render(t) }
      else if (k === '\x1b[1;2D' || k === '\x1b[1;5D' || k === '\x1bb') { let t = Math.max(0, p.currentTime - 60); p.seek(t); render(t) }
      else if (k === '\x1b[C') { let t = Math.max(0, p.currentTime + 10); p.seek(t); render(t) }
      else if (k === '\x1b[D') { let t = Math.max(0, p.currentTime - 10); p.seek(t); render(t) }
      else if (k === '\x1b[A') { p.volume = Math.min(p.volume + 0.1, 1); render(p.currentTime) }
      else if (k === '\x1b[B') { p.volume = Math.max(p.volume - 0.1, 0); render(p.currentTime) }
      else if (k === 'l') { p.loop = !p.loop; render(p.currentTime) }
      else if (k === '[') { p.playbackRate = Math.max(0.25, Math.round((p.playbackRate - 0.25) * 4) / 4); render(p.currentTime) }
      else if (k === ']') { p.playbackRate = Math.min(4, Math.round((p.playbackRate + 0.25) * 4) / 4); render(p.currentTime) }
      else if (k === '=') { p.playbackRate = 1; render(p.currentTime) }
      else if (k === 's' && a) {
        let wasPaused = p.paused
        if (!wasPaused) p.pause()
        prompting = true
        clearUI()  // wipe player UI so prompt isn't overwritten by tick renders
        let sp = null
        let result
        try {
          result = await playerSave(a, src, {
            force: opts.force,
            format: opts.format,
            onStart: path => { sp = spinnerBar(`Saving → ${path}`) },
            onProgress: ({ offset, total }) => { if (sp && total) sp.progress(offset / total, offset) }
          })
        } finally {
          let elapsed = sp ? sp.stop() : null
          prompting = false
          if (!wasPaused) p.resume()
          let msg = result?.cancelled ? result.msg
            : result?.failed ? result.msg
            : result?.path ? `Saved → ${result.path}${elapsed ? ` (${elapsed}s)` : ''}`
            : ''
          if (msg) flash(msg)
          else render(p.currentTime)
        }
      }
      else if (k === 'q' || k === '\x03') p.stop()
    })
  }

  await new Promise(r => { p.on('ended', r) })
  clearInterval(tick)
  clearInterval(bpmTick)

  if (process.stdin.isTTY) {
    process.stdin.setRawMode(false)
    process.stdin.removeAllListeners('data')
  }

  clearUI()
}

// ── Plugin Auto-Discovery ────────────────────────────────────────────────

async function discoverPlugins() {
  try {
    let { readdir } = await import('fs/promises')
    let { join } = await import('path')
    let { createRequire } = await import('module')
    let require = createRequire(import.meta.url)
    let nmDir = join(require.resolve('../package.json'), '..', 'node_modules')
    let entries
    try { entries = await readdir(nmDir) } catch { return }
    let plugins = entries.filter(n => n.startsWith('audio-') && !n.startsWith('audio-decode') && !n.startsWith('audio-type')
      && !n.startsWith('audio-lena') && !n.startsWith('audio-speaker') && !n.startsWith('audio-filter') && !n.startsWith('audio-encode'))
    for (let name of plugins) {
      try {
        let mod = await import(join(nmDir, name, 'index.js'))
        let plugin = mod.default || mod
        if (typeof plugin === 'function') audio.use(plugin)
      } catch {}
    }
  } catch {}
}

// ── Main ─────────────────────────────────────────────────────────────────

async function main() {
  let args = process.argv.slice(2)

  // Auto-resolve registry modules named in args (dynamic import registers the op)
  for (let t of args) if (!audio.op(t) && audio.plugins?.[t]) {
    try { await audio.use(t) }
    catch (e) { throw new Error(`op '${t}' needs its plugin installed: npm i ${audio.plugins[t].split('/').slice(0, 2).join('/')}`) }
  }

  if (!args.length || args[0] === '--help' || args[0] === '-h') {
    showUsage()
    process.exit(args.length ? 0 : 1)
  }

  if (args[0] === '--version' || args[0] === '-v' || args[0] === '-V') {
    console.log(`audio ${audio.version}`)
    process.exit(0)
  }

  if (args[0] === '--mcp') return (await import('./mcp.js')).default(args.slice(1))
  if (args[0] === '--bridge') return (await import('./bridge.js')).default(args.slice(1))
  if (args[0] === '--plugins') return (await import('./plugins.js')).default(args.slice(1))
  if (args[0] === '--devices') {
    let { input, output } = await audio.devices()
    if (args.includes('--json')) return console.log(JSON.stringify({ input, output }, null, 2))
    for (let [kind, list] of [['in ', input], ['out', output]]) for (let d of list) console.log(`${kind}  ${d.name}${d.default ? '  (default)' : ''}  ${d.id}`)
    return
  }

  // ── Shell Completions ──────────────────────────────────────────────────
  if (args[0] === '--completions') {
    let shell = args[1]
    if (shell === 'zsh') {
      console.log(`#compdef audio
_audio() {
  local -a reply
  if (( CURRENT == 2 )); then
    _files
    return
  fi
  reply=(\${(f)"$(audio --completions-list "\${words[CURRENT-1]}" "\${words[CURRENT]}" 2>/dev/null)"})
  if (( \${#reply} )); then
    compadd -Q -- \${reply}
  else
    _files
  fi
}
compdef _audio audio`)
    } else if (shell === 'bash') {
      console.log(`_audio() {
  local cur prev
  cur="\${COMP_WORDS[COMP_CWORD]}"
  prev="\${COMP_WORDS[COMP_CWORD-1]}"
  if [[ \$COMP_CWORD -eq 1 ]]; then
    COMPREPLY=($(compgen -f -- "$cur"))
    return
  fi
  local IFS=$'\\n'
  COMPREPLY=($(compgen -W "$(audio --completions-list "$prev" "$cur" 2>/dev/null)" -- "$cur"))
  [[ \${#COMPREPLY[@]} -eq 0 ]] && COMPREPLY=($(compgen -f -- "$cur"))
}
complete -o default -F _audio audio`)
    } else if (shell === 'fish') {
      console.log(`function __audio_needs_command
  test (count (commandline -cop)) -gt 1
end
complete -c audio -n __audio_needs_command -f -a '(audio --completions-list (commandline -cop)[-1] (commandline -ct) 2>/dev/null)'`)
    } else {
      console.error('Usage: audio --completions <zsh|bash|fish>')
      console.error('  eval "$(audio --completions zsh)"')
      process.exit(1)
    }
    process.exit(0)
  }

  if (args[0] === '--completions-list') {
    await discoverPlugins()
    let prev = args[1] || '', cur = args[2] || ''
    // the ops registered, the plugins that register more when named (as main() loads them), methods and verbs
    let ops = [...new Set([...Object.keys(audio.op()).filter(isOpName), ...Object.keys(audio.plugins ?? {}), ...METHOD_OPS, ...SOURCE_VERBS, ...SINK_VERBS])]
    let flags = ['--force', '--verbose', '--format', '--edits', '--cue', '--device', '--devices', '--help', '--version', '-f']

    // Context-aware completions
    let out = []
    if (prev === 'save' || prev === 'compare') {
      // Need filename — return empty, shell falls back to file completion
      process.exit(0)
    } else if (prev === 'check') {
      out = specs
    } else if (prev === 'plan') {
      out = audio.recipe()
    } else if (prev === 'stat') {
      out = [...Object.keys(audio.stat()), ...STAT_AGG]
    } else if (prev === 'normalize') {
      out = [...Object.keys(LOUDNESS), '-1', '-3', '-6']
    } else if (prev === 'fade') {
      out = ['linear', 'exp', 'log', 'cos']
    } else if (prev === 'speed') {
      out = ['0.5', '2', '-1', '0.25', '1.5']
    } else if (prev === 'stretch') {
      out = ['0.5', '0.75', '1.25', '1.5', '2']
    } else if (prev === 'pitch') {
      out = ['-12', '-7', '-5', '5', '7', '12']
    } else if (prev === 'remix') {
      out = ['1', '2']
    } else if (prev === 'gain') {
      out = ['-3db', '-6db', '-12db', '3db', '6db']
    } else if (prev === 'highpass') {
      out = ['80hz', '120hz', '200hz', '400hz']
    } else if (prev === 'lowpass') {
      out = ['4khz', '8khz', '12khz', '16khz']
    } else if (prev === 'notch') {
      out = ['50hz', '60hz']
    } else if (prev === 'eq') {
      out = ['100hz', '300hz', '1khz', '3khz', '8khz']
    } else if (prev === 'lowshelf') {
      out = ['100hz', '200hz', '300hz']
    } else if (prev === 'highshelf') {
      out = ['4khz', '8khz', '12khz']
    } else if (prev === 'pan') {
      out = ['-1', '-0.5', '0', '0.5', '1']
    } else if (prev === 'trim') {
      out = ['-20db', '-30db', '-40db', '-50db']
    } else if (prev === 'shrink') {
      out = ['0.2s', '0.3s', '0.5s', '1s']
    } else if (prev === 'allpass') {
      out = ['100hz', '440hz', '1khz', '4khz']
    } else if (prev === 'dither') {
      out = ['8', '16', '24']
    } else if (prev === 'crossfeed') {
      out = ['500hz', '700hz', '1khz']
    } else if (prev === '--format') {
      out = ['wav', 'mp3', 'flac', 'ogg', 'opus', 'aiff']
    } else if (enums(prev)) {
      out = Object.values(enums(prev)).flat()
    } else if (cur.startsWith('-')) {
      out = flags
    } else {
      out = ops
    }
    console.log(out.join('\n'))
    process.exit(0)
  }

  try {
    await discoverPlugins()
    let opts = parseArgs(args)

    if (opts.showHelp) {
      showUsage()
      process.exit(0)
    }

    // Per-op help
    if (opts.helpOp) {
      showOpHelp(opts.helpOp)
      process.exit(0)
    }

    // --edits FILE: its edits, folded into the transform list
    let fileOps = []
    if (opts.edits) {
      let { readFileSync } = await import('fs')
      let raw = JSON.parse(readFileSync(opts.edits, 'utf-8'))
      if (!Array.isArray(raw) && !Array.isArray(raw?.edits || raw?.ops)) throw new Error('--edits: the file holds an array of edits, or a document with one')
      // a document as toJSON writes it, or its edits (no form said: this one's): read as audio(doc) reads one (core.js docEdits)
      let edits = docEdits(Array.isArray(raw) ? { edits: raw, schemaVersion: FORM } : { ...raw, edits: raw.edits || raw.ops })
      fileOps = edits.map(e => {
        if (!Array.isArray(e)) {
          let name = e.type || e.name || e.op
          let args = Array.isArray(e.args) ? [...e.args] : []
          let o = { ...e }
          delete o.type; delete o.name; delete o.op; delete o.args
          return { name, args, opts: o, offset: o.at ?? o.offset ?? null, duration: o.duration ?? null }
        }
        let hasOpts = e.length > 1 && typeof e.at(-1) === 'object' && !Array.isArray(e.at(-1))
        let o = hasOpts ? { ...e.at(-1) } : {}
        let args = hasOpts ? e.slice(1, -1) : e.slice(1)
        return { name: e[0], args, opts: o, offset: o.at ?? null, duration: o.duration ?? null }
      })
    }
    let transforms = [...opts.transforms, ...fileOps]
    let { source, sink, range } = opts
    // No sink named, a file opened at a terminal: the player, paused, space plays it. Piped, redirected or --json: the overview
    if (sink.implied && source && source !== 'record' && !/[*?]/.test(source) && !opts.json && process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY)
      sink = { name: 'play', args: [], paused: true }
    // No sink named, a file opened at a terminal: the player, paused, space plays it. Piped, redirected or --json: the overview
    if (sink.implied && source && source !== 'record' && !/[*?]/.test(source) && !opts.json && process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY)
      sink = { name: 'play', args: [], paused: true }
    // No sink named, a file opened at a terminal: the player, paused, space plays it. Piped, redirected or --json: the overview
    if (sink.implied && source && source !== 'record' && !/[*?]/.test(source) && !opts.json && process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY)
      sink = { name: 'play', args: [], paused: true }

    // Validate transform names
    for (let op of transforms) {
      if (!METHOD_OPS.has(op.name) && !audio.op(op.name))
        throw new Error(`Unknown operation: ${op.name}`)
    }
    if (opts.cue && !transforms.some(o => o.name === 'split'))
      throw new Error('--cue requires the split op (audio album.wav split --cue album.cue save "{i} - {title}.mp3")')

    // ── source: record ──────────────────────────────────────────────────
    if (source === 'record') return runRecord(transforms, sink, range, opts)

    // ── source: glob → batch ────────────────────────────────────────────
    if (typeof source === 'string' && (source.includes('*') || source.includes('?')))
      return runBatch(source, transforms, sink, range, opts)

    // ── source: file/stdin ──────────────────────────────────────────────
    let actualSource = source
    if (!actualSource) {
      if (process.stdin.isTTY) throw new Error('no input: pass a file, or pipe audio in')
      actualSource = await stdinStream()
    } else if (opts.concatFiles.length) {
      actualSource = [actualSource, ...opts.concatFiles]
    }

    // ── sink: play ──────────────────────────────────────────────────────
    if (sink.name === 'play') {
      // The engine holds back what must wait (a fade-out, a range from the end, a whole-input
      // decision), so playback starts as the source arrives; clip and split need the whole input
      let wait = transforms.some(op => op.name === 'clip' || op.name === 'split')
      let a = audio(actualSource)
      // Race metadata against decode failure — a bad source must error, not hang/exit silently.
      await new Promise((resolve, reject) => {
        a.on('metadata', resolve)
        a.ready.catch(reject)
      })

      let loop = sink.args.includes('loop')
      let playOpts = { paused: wait || sink.paused, loop, ...sink.opts?.device && { device: sink.opts.device } }
      if (range) { playOpts.at = resolveOffset(range.offset, a.decoded ? a.duration : a._.estDur); playOpts.duration = range.duration }

      // Any op-application failure (sync or during the async post-decode path) routes through
      // `failPlay`: it stops playback so playback()'s own terminal/interval cleanup runs, and
      // records the error so we can exit(1) with a formatted message after playback() returns.
      let playErr = null, p
      let failPlay = err => { if (!playErr) playErr = err; p?.stop() }

      if (!wait) {
        ;[a] = await applyTransforms(a, transforms)
      } else {
        ;(async () => {
          try {
            await a
            ;[a] = await applyTransforms(a, transforms)
            if (!sink.paused) p.resume()
          } catch (e) { failPlay(e) }
        })()
      }
      p = a.play(playOpts)
      await playback(p,
        () => a.decoded ? a.duration : a._.estDur || 0,
        () => a.pages.length * audio.PAGE_SIZE / a.sampleRate,
        a, actualSource, { hasEdits: !!transforms.length, editLabel: opsLabel(transforms).join(', ').toLowerCase(), range, transforms, format: opts.format, force: opts.force, onError: failPlay }
      )
      if (playErr) throw playErr
      process.exit(0)
    }

    // ── sink: save, as the source arrives ───────────────────────────────
    // A pipe or URL arrives at its own pace: output follows it as the engine settles it (a pipe
    // in is a pipe out). A local file decodes faster than it renders, so it decodes first and
    // renders in one batched pass. A range counted from the end, clip and split need it whole.
    let arriving = typeof actualSource !== 'string' && !Array.isArray(actualSource) || /^https?:\/\//.test(actualSource)
    if (sink.name === 'save' && arriving && !transforms.some(o => o.name === 'split' || o.name === 'clip') && !(range?.offset < 0)) {
      let a = audio(actualSource)
      await new Promise((resolve, reject) => { a.on('metadata', resolve); a.ready.catch(reject) })
      return runSave(a, transforms, sink.args, range, opts, actualSource)
    }

    // ── sink: stat / save  (full decode) ────────────────────────────────
    if (opts.verbose) console.error(`Loading: ${typeof actualSource === 'string' ? actualSource : '(stdin)'}`)
    let spin = !opts.verbose ? spinnerBar('Decoding') : null
    let a = audio(actualSource)
    if (spin) a.on('data', ({ offset }) => { if (a._.estDur) spin.progress(offset / a._.estDur, offset) })
    if (opts.verbose) a.on('data', ({ offset }) => paint(`\rDecoding... ${fmtTime(offset)}`))
    await a
    let loadTime = spin?.stop()
    if (opts.verbose) console.error('\n')

    // ── sink: save ──────────────────────────────────────────────────────
    if (sink.name === 'save') return runSave(a, transforms, sink.args, range, opts, actualSource, loadTime)

    // ── sink: stat ──────────────────────────────────────────────────────
    ;[a] = await applyTransforms(a, transforms)  // clip rebinds a

    if (sink.name === 'check') return printCheck(a, specArg(sink), opts.json)
    if (sink.name === 'compare') return printCompare(a, sink.args[0], opts.json)
    if (sink.name === 'plan') return printPlan(a, sink, opts.json)
    let statNames = sink.args.filter(v => typeof v === 'string')
    if (!statNames.length) return printOverview(a, range, loadTime, opts.json)
    return printStats(a, sink.args, statNames, range, sink.opts, opts.json)
  } catch (err) {
    console.error(`audio: ${formatError(err)}`)
    process.exit(1)
  }
}

const FILTERS = new Set(Object.keys(HELP).filter(k => HELP[k].kind === 'filter'))

function showUsage() {
  let sources = [], sinks = [], ops = [], filters = [], seen = new Set()
  for (let [name, desc] of Object.entries(audio.op())) {
    let h = desc.help
    if (!h || desc.hidden) continue
    seen.add(name)
    let line = `  ${h.usage.padEnd(28)} ${h.desc}`
    if (h.kind === 'source') sources.push(line)
    else if (h.kind === 'sink') sinks.push(line)
    else if (FILTERS.has(name)) filters.push(line)
    else ops.push(line)
  }
  for (let [name, h] of Object.entries(HELP)) {
    if (seen.has(name)) continue
    let line = `  ${h.usage.padEnd(28)} ${h.desc}`
    if (h.kind === 'source') sources.push(line)
    else if (h.kind === 'sink') sinks.push(line)
    else if (FILTERS.has(name)) filters.push(line)
    else ops.push(line)
  }
  console.log(`
audio ${audio.version} — load, edit, save, play, analyze

Usage:
  audio [source] [transforms...] [sink] [options]

A pipeline: a source produces audio, transforms reshape it, a sink consumes it.
With no sink, a file opened at a terminal opens the player, paused (space plays); piped or redirected, 'stat' prints an overview.

Source:
  FILE          Path, URL, or glob ('*.wav' for batch)
  -             Read from stdin (or omit when piping in)
${sources.join('\n')}

Transforms (chained left-to-right):
${ops.join('\n')}

Filters (ORDER = steepness: 2 = -12dB/oct, 4 = -24dB/oct, default: 2):
${filters.join('\n')}

Sinks (terminate the chain — at most one):
${sinks.join('\n')}

Stats (stat NAMES; spectrum and cepstrum take a bin count):
${wrapWords(Object.keys(audio.stat()))}

Plugins (if one is missing, the error names the package to npm i):
${wrapWords(Object.keys(audio.plugins))}

Range syntax (scopes the chain — applies to sink):
  1s..10s       From 1s to 10s
  0..0.5s       First half second
  -1s..         Last second to end
  5s            Just offset (no duration)

Units:
  Seconds: 1.5s, 500ms, 1.5, 1:30 (default seconds)
  dB: -3db, 0, 6db
  Hz: 440hz, 2khz, band 1khz..4khz
  Infinity: inf, -inf, Infinity, -Infinity, any case (rebalance -inf mutes the vocals; OP --help says where one means something); a file so named: ./inf
  save: 192k (bitrate kbps), 24bit (sample depth)

Named options (after an op or sink): name:value
  normalize -27 lufs ceiling:-2    ducker key:voice.wav    save out.mp3 quality:2

Options:
  --force, -f   Overwrite output file if it exists
  --edits FILE  Apply the edits a JSON file holds (a document, or plan --json's)
  --cue FILE    Split at cue-sheet tracks (with the split op)
  --verbose     Show progress and debug info
  --format FMT  Override output format (default: from extension)
  --help, -h    Show this help (or after an op: audio gain --help)
  --version, -v Show version
  --completions SHELL  Print tab-completion script (zsh, bash, fish)
  --mcp         Serve this CLI to AI agents as an MCP tool (stdio); --editor adds the editor's tools, through the bridge
  --bridge      Let AI agents edit the sound open in the editor, and its chat talk to yours: Claude Code, Codex, Pi, any ACP agent (127.0.0.1:7777)
  --plugins     The native plugins @audio/host finds (VST3, CLAP, AU, LV2); --plugins NAME, one's parameters for \`plugin NAME key:value\`
  --devices     The inputs and outputs (--json); record from one with --device NAME, play to one with play device:NAME

Batch:
  audio '*.wav' gain -3db save '{name}.out.{ext}'

Examples:
  audio in.mp3                              Open player, paused (overview when piped)
  audio in.mp3 play                         Open player, playing
  audio in.mp3 stat                         Show overview
  audio 10s..20s stat                       Range from stdin
  audio in.mp3 10s..20s play loop           Play range, loop
  audio in.mp3 10s..20s fade 1s 1s play     Play range with effects
  audio in.mp3 stat loudness rms            Specific stats
  audio in.mp3 gain -3db trim save out.wav  Edit and save
  audio in.mp3 normalize save out.wav
  audio in.mp3 highpass 80hz eq 300hz -2db save out.wav
  audio record 30s save voice.wav           Capture mic
  audio record --device USB plate 0.3 play  Hear the mic through a plate, live (play device:NAME: an output)
  audio in.mp3 + b.mp3 + c.mp3 save out.wav Concat sources
  cat in.wav | audio gain -3db save -       Pipe mode (stdin → stdout)

Player controls:
  space     Pause / resume
  ←/→       Seek ±10s
  ⇧←/⇧→    Seek ±60s
  ↑/↓       Volume ±10%
  l         Toggle loop
  [/]       Playback speed ∓0.25× (= resets)
  s         Save as…
  q         Quit

For more info: https://github.com/audiojs/audio
`)
}

// ── Sink/Source Implementations ─────────────────────────────────────────

/** Apply the transforms; resolves to `[a]` (clip rebinds it). Wrapped: an instance is thenable
 *  (awaiting it waits for the whole decode), and a promise resolved with a thenable adopts it. */
async function applyTransforms(a, transforms) {
  for (let op of transforms) {
    await resolveSourceArgs(op)
    let args = opCallArgs(op)
    if (op.name === 'clip') a = a.clip(...args)
    // the op named once: a message that names it already (a value refused at the call) is passed as it is
    else { try { a[op.name](...args) } catch (e) { let m = formatError(e); throw new Error(m.startsWith(`${op.name}: `) ? m : `${op.name}: ${m}`) } }
  }
  return [a]
}

async function runSave(a, transforms, sinkArgs, range, opts, source, loadTime) {
  let output = sinkArgs.find(v => typeof v === 'string')
  if (!output) throw new Error('save: missing output path (use - for stdout)')

  // Split: pre-ops apply to whole, split fans out, post-ops apply per-part, save per-part
  let splitIdx = transforms.findIndex(o => o.name === 'split')
  if (splitIdx >= 0) {
    let pre = transforms.slice(0, splitIdx), splitOp = transforms[splitIdx], post = transforms.slice(splitIdx + 1)
    ;[a] = await applyTransforms(a, pre)
    let cue = null
    if (opts.cue) {
      let { readFileSync } = await import('fs')
      cue = parseCue(readFileSync(opts.cue, 'utf8'))
      if (!cue.tracks.length) throw new Error(`split: no tracks in cue sheet ${opts.cue}`)
      let t0 = cue.tracks[0].at
      if (t0 > 0) a.crop({ at: t0 })  // drop hidden pregap before track 1
      splitOp = { ...splitOp, args: cue.tracks.slice(1).map(t => t.at - t0) }
    }
    let parts = a.split(...splitOp.args)
    for (let op of post) for (let part of parts) part[op.name](...opCallArgs(op))
    let { basename, extname } = await import('path')
    let srcExt = typeof source === 'string' ? extname(source) : '.wav'
    let srcName = typeof source === 'string' ? basename(source, srcExt) : 'audio'
    let safe = s => s?.replace(/[/\\:*?"<>|]/g, '_').trim()
    for (let [i, part] of parts.entries()) {
      let track = cue?.tracks[i]
      if (track) part.meta = {
        ...part.meta,
        ...(track.title && { title: track.title }),
        ...((track.performer ?? cue.performer) && { artist: track.performer ?? cue.performer }),
        ...(cue.title && { album: cue.title }),
      }
      let outFile = output
        .replace('{i}', () => String(i + 1))
        .replace('{name}', () => srcName)
        .replace('{ext}', () => srcExt.slice(1))
        .replace('{title}', () => safe(track?.title) || String(i + 1))
      let fmt = opts.format || outFile.split('.').pop()
      await part.save(outFile, { ...opts.sink?.opts, format: fmt })
      process.stderr.write(`  → ${outFile}\n`)
    }
    process.exit(0)
  }

  if (output !== '-' && !opts.force) await confirmOverwrite(output)

  ;[a] = await applyTransforms(a, transforms)

  let fmt = opts.format || (output === '-' ? 'wav' : output.split('.').pop())
  // A cut list: the edits as clips of the source, for a video editor (fn/cuts.js)
  if (cutFormats.includes(fmt)) {
    let text = await a.cuts(fmt, { fps: opts.sink?.opts?.fps })
    if (output === '-') process.stdout.write(text)
    else { (await import('fs')).writeFileSync(output, text); console.error(`Saved ${output}: ${(await a.cuts()).clips.length} clips`) }
    process.exit(0)
  }
  let saveOpts = { ...opts.sink?.opts, format: fmt }
  if (range) { saveOpts.at = resolveOffset(range.offset, a.duration); saveOpts.duration = range.duration }

  try {
    if (output === '-') {
      let out = process.stdout
      await a.save({ write: buf => out.write(Buffer.from(buf)) ? undefined : new Promise(r => out.once('drain', r)) }, saveOpts)
    } else {
      let lbl = transforms.length
        ? (() => { let n = opsLabel(transforms); return n.length === 1 ? `${n[0]} + saving` : 'Applying edits + saving' })()
        : 'Saving'
      let sp = !opts.verbose ? spinnerBar(lbl) : null
      if (sp) a.on('progress', ({ offset, total }) => sp.progress(offset / total, offset))
      await a.save(output, saveOpts)
      let elapsed = sp?.stop()
      if (opts.verbose) console.error(`Saved: ${output}`)
      else if (elapsed) console.error(`Saved ${output} in ${elapsed}s`)
    }
  } catch (e) { throw new Error(`save ${output}: ${formatError(e)}`) }
  process.exit(0)
}

async function printOverview(a, range, loadTime, json) {
  let off0 = range ? resolveOffset(range.offset, a.duration) : 0
  let statOpts = range ? { at: off0, duration: range.duration } : undefined
  let [peak, rms, l, clips, dcOff] = await a.stat(['db', 'rms', 'loudness', 'clipping', 'dc'], statOpts)
  let dur = Math.min(range?.duration ?? Infinity, a.duration - off0)
  // a tempo only where the sound holds one: none for speech
  let bpm = await steadyTempo(a, { at: off0, duration: dur })
  let dc = Math.abs(dcOff) > 0.0001 ? dcOff : 0
  if (json) {
    console.log(JSON.stringify({ duration: dur, channels: a.channels, sampleRate: a.sampleRate, samples: a.length, peak, rms: dbfs(rms), loudness: l, bpm, clipping: clips.length, dc }))
    process.exit(0)
  }
  console.log(`  Duration:   ${fmtTime(dur)}`)
  console.log(`  Channels:   ${a.channels}`)
  console.log(`  SampleRate: ${a.sampleRate} Hz`)
  console.log(`  Samples:    ${a.length}`)
  console.log(`  Peak:       ${peak.toFixed(1)} dBFS`)
  console.log(`  RMS:        ${dbfs(rms).toFixed(1)} dBFS`)
  console.log(`  Loudness:   ${l.toFixed(1)} LUFS`)
  console.log(`  BPM:        ${bpm == null ? 'n/a' : `${Math.round(bpm)} BPM`}`)
  console.log(`  Clipping:   ${clips.length || 'none'}`)
  console.log(`  DC offset:  ${dc ? dc.toFixed(4) : 'none'}`)
  if (loadTime) console.log(`  Loaded in:  ${loadTime}s`)
  process.exit(0)
}

/** The CLI speaks decibels: `rms` prints in dBFS (the library returns the linear value). */
const dbfs = v => v > 0 ? 20 * Math.log10(v) : -Infinity

async function printStats(a, sinkArgs, names, range, extra, json) {
  let out = {}
  for (let name of names) {
    let idx = sinkArgs.indexOf(name)
    let bins = idx >= 0 && idx + 1 < sinkArgs.length && typeof sinkArgs[idx + 1] === 'number' ? sinkArgs[idx + 1] : undefined
    let statOpts = { ...extra }
    if (bins != null) statOpts.bins = bins
    if (range) { statOpts.at = resolveOffset(range.offset, a.duration); statOpts.duration = range.duration }
    let o = Object.keys(statOpts).length ? statOpts : undefined, result
    if (name === 'key') result = (await a.key(o))?.label || 'N'
    else if (name === 'notes') result = await a.notes(o)
    else if (name === 'chords') result = await a.chords(o)
    else result = await a.stat(name, o)
    if (name === 'rms') result = Array.isArray(result) ? result.map(dbfs) : dbfs(result)
    // the spectrum's bands, as fn/spectrum.js lays them out for these options
    let edges = name === 'spectrum' && ArrayBuffer.isView(result) ? melEdges(result.length, a.sampleRate, statOpts.fMin, statOpts.fMax) : null
    if (json) { out[name] = ArrayBuffer.isView(result) ? Array.from(result) : result; if (edges) out.spectrumHz = edges.slice(1, -1); continue }
    if (name === 'notes') for (let n of result) console.log(`  ${n.time.toFixed(3)}s  ${n.note.padEnd(4)} ${n.freq.toFixed(1)}Hz  ${n.duration.toFixed(3)}s  clarity:${n.clarity.toFixed(2)}`)
    else if (name === 'chords') for (let c of result) console.log(`  ${c.time.toFixed(3)}s  ${c.label.padEnd(6)} ${c.duration.toFixed(3)}s  conf:${c.confidence.toFixed(2)}`)
    else if (edges) fmtSpectrum(result, edges, statOpts.weight !== false)
    else fmtStat(name, result)
  }
  if (json) console.log(JSON.stringify(out))
  process.exit(0)
}

/** A spec's limits as words: `-23 to -18`, `≤ -3`, `= 44100`. */
function fmtLimit({ min, max }) {
  if (min != null && max != null) return min === max ? `= ${min}` : `${min} to ${max}`
  return max != null ? `≤ ${max}` : min != null ? `≥ ${min}` : ''
}

const fmtVal = v => Number.isInteger(v) || !Number.isFinite(v) ? String(v) : v.toFixed(2)

// A rule its source only recommends says so after its limits, met or missed: missed, it fails as any rule does
const fmtLimits = x => fmtLimit(x) + (x.required === false ? ' recommended' : '')

function fmtCheck(r) {
  let lines = r.name ? [`  ${r.name}  ${r.url}`] : [], w = Math.max(...r.rules.map(x => x.name.length))
  for (let x of r.rules) {
    let mark = x.pass == null ? '·' : x.pass ? '✓' : '✗'
    let val = fmtVal(x.value)
    let lim = fmtLimits(x)
    lines.push(`  ${mark} ${x.name.padEnd(w)}  ${val.padStart(8)} ${x.unit.padEnd(4)}  ${lim}${x.note ? `${lim ? '  ' : ''}(${x.note})` : ''}${x.hint ? `  → ${x.hint}` : ''}`)
  }
  let failed = r.rules.filter(x => x.pass === false).length
  if (r.note) lines.push(`  ${r.note}`)
  lines.push(failed ? `  ${failed} of ${r.rules.filter(x => x.pass != null).length} failed` : '  pass')
  return lines.join('\n')
}

/** What a check sink holds the sound to: a spec by name, or its limits by name:value */
function specArg({ args, opts }) {
  let own = Object.keys(opts ?? {}).length ? opts : null
  if (args[0] != null && own) throw new Error(`check: a spec by name, or limits (loudness:-17..-15), not both`)
  if (args[0] == null && !own) throw new Error(`check: which spec? ${specs.join(', ')}, or limits: loudness:-17..-15 truepeak:..-1`)
  return args[0] ?? own
}

async function printCheck(a, spec, json) {
  let r = await a.check(spec)
  console.log(json ? JSON.stringify(r) : fmtCheck(r))
  process.exit(r.pass ? 0 : 1)
}

/** The changes, a line each, under what the sound was compared to, its gain and what is left; the first line is always
 *  the lag's or why there is none, so a lag of 0 alone is no change */
function fmtCompare(r, before) {
  let db = v => v == null ? null : Number.isFinite(v) ? `${v.toFixed(2)} dB` : `${v < 0 ? '-' : '+'}∞ dB`
  let head = [r.gain != null && `gain ${db(r.gain)}`, r.difference != null && `difference ${db(r.difference)}`].filter(Boolean).join(', ')
  return [`  against ${before}${head ? `: ${head}` : ''}`, ...r.changes.map(c => `  · ${c}`), ...r.lag === 0 && r.changes.length === 1 ? ['  no change past its threshold'] : []].join('\n')
}

// JSON has no ±Infinity (stringify writes null, which compare's fields use for "not read"): the strings, as Number() reads them
const infinite = (k, v) => v === Infinity ? 'Infinity' : v === -Infinity ? '-Infinity' : v

/** A recipe's plan for the sound as the chain before it leaves it, nothing changed: each stage as a call, why under it, an
 *  array of more than 16 numbers shortened; JSON, the plan whole and its edits as --edits reads them */
async function printPlan(a, { args, opts }, json) {
  let [name, ...rest] = args
  if (typeof name !== 'string' || !audio.recipe(name)) throw new Error(`plan: which recipe? ${audio.recipe().join(', ')}`)
  // a reference by its path (master's)
  if (SOURCE_OPS.has(name) && typeof rest[0] === 'string') rest[0] = await audio(rest[0])
  let o = Object.keys(opts ?? {}).length ? opts : null, p = await a.plan(name, ...rest, ...o ? [o] : [])
  if (json) {
    // (its edits as they land: the group, its two markers round its stages; none, where there is no stage)
    let edits = p.stages.length ? [{ op: 'group', args: [name] }, ...p.stages.map(({ op, args }) => ({ op, args })), { op: 'end', args: [] }] : []
    console.log(JSON.stringify(jsonable({ ...p, edits, schemaVersion: FORM })))
    process.exit(0)
  }
  let cut = false, short = c => c.replace(/\[(?:-?[\d.e+-]+, ){16,}-?[\d.e+-]+\]/g, m => (cut = true, `[…${m.split(',').length} numbers]`))
  if (!p.stages.length) console.log(`  ${name}: nothing to do`)
  for (let s of p.stages) console.log(`  ${short(s.call)}${s.why ? `\n      ${s.why}` : ''}`)
  for (let n of p.notes ?? []) console.log(`  note: ${n}`)
  if (cut) console.log('  (arrays shortened: --json holds them whole)')
  process.exit(0)
}

async function printCompare(a, before, json) {
  if (typeof before !== 'string') throw new Error('compare: against what? compare BEFORE.wav')
  let r = await a.compare(await audio(before))
  console.log(json ? JSON.stringify(r, infinite) : fmtCompare(r, before))
  process.exit(0)
}

async function runBatch(globPattern, transforms, sink, range, opts) {
  let { readdirSync } = await import('fs')
  let { dirname, basename, extname, join } = await import('path')
  let dir = dirname(globPattern), pat = basename(globPattern)
  let re = new RegExp('^' + pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$')
  let files = readdirSync(dir).filter(f => re.test(f)).map(f => join(dir, f)).sort()
  if (!files.length) throw new Error(`No files matching: ${globPattern}`)

  if (sink.name === 'check') return batchCheck(files, transforms, specArg(sink), opts)
  if (sink.name !== 'save') throw new Error(`batch mode requires 'save' or 'check' sink, got '${sink.name}'`)
  let pattern = sink.args.find(v => typeof v === 'string')
  // A literal pattern with no {name}/{ext} placeholder resolves to the same path for every
  // matched file — each iteration would silently overwrite the previous one's output.
  if (pattern && files.length > 1 && !pattern.includes('{name}') && !pattern.includes('{ext}'))
    throw new Error('batch output pattern needs {name}')

  for (let file of files) {
    let ext = extname(file), name = basename(file, ext)
    let outFile = pattern
      ? pattern.replace('{name}', name).replace('{ext}', ext.slice(1))
      : join(dirname(file), name + '.out' + ext)
    if (!opts.force) await confirmOverwrite(outFile)
    process.stderr.write(`Processing: ${file}\n`)
    let a = await audio(file)
    ;[a] = await applyTransforms(a, transforms)
    let saveOpts = { ...sink.opts }
    if (range) { saveOpts.at = resolveOffset(range.offset, a.duration); saveOpts.duration = range.duration }
    if (opts.format) saveOpts.format = opts.format
    await a.save(outFile, saveOpts)
    process.stderr.write(`  → ${outFile}\n`)
  }
  process.exit(0)
}

/** One line per file (✓, or ✗ with the failed rules), then the count. ACX wants a whole book
 *  mono or stereo: the one rule only a batch can check. */
async function batchCheck(files, transforms, spec, opts) {
  let reports = [], channels = new Set()
  for (let file of files) {
    let a = await audio(file)
    ;[a] = await applyTransforms(a, transforms)
    let r = { file, ...await a.check(spec) }
    reports.push(r); channels.add(a.channels)
    if (!opts.json) console.log(`  ${r.pass ? '✓' : '✗'} ${file}${r.pass ? '' : '  ' + r.rules.filter(x => x.pass === false).map(x => `${x.name} ${fmtVal(x.value)} ${x.unit} (${fmtLimits(x)})`).join(' · ')}`)
  }
  let mixed = reports[0].spec === 'acx' && channels.size > 1, failed = reports.filter(r => !r.pass).length
  if (opts.json) console.log(JSON.stringify(mixed ? { reports, pass: false, note: 'mixed mono and stereo files' } : reports))
  else {
    if (mixed) console.log('  ✗ mixed mono and stereo files: ACX wants all mono or all stereo')
    console.log(`  ${reports[0].name ? `${reports[0].name}: ` : ''}${failed ? `${failed} of ${files.length} files failed` : `all ${files.length} files pass`}`)
  }
  process.exit(failed || mixed ? 1 : 0)
}

function makeLevelBar(level, w) {
  let n = Math.max(0, Math.min(w, Math.round(level * w)))
  let red = Math.round(0.85 * w)
  let bar = ''
  for (let i = 0; i < w; i++) {
    if (i < n) bar += i >= red ? '\x1b[31m█\x1b[0m' : '\x1b[32m█\x1b[0m'
    else bar += DIM + '─' + RST
  }
  return bar
}

async function recordingUI(a, durationSec) {
  let cols = () => process.stderr.columns || 80
  let t0 = Date.now()
  let stopped = false, stop = () => { if (!stopped) { stopped = true; a.stop() } }
  let curLevel = 0
  a.on('data', () => {
    let last = a.pages[a.pages.length - 1]
    if (!last) return
    let max = 0
    for (let ch of last) for (let i = 0; i < ch.length; i++) { let v = Math.abs(ch[i]); if (v > max) max = v }
    curLevel = max
  })

  let SPIN = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏', sp = 0
  let render = () => {
    let elapsed = (Date.now() - t0) / 1000
    let icon = SPIN[sp++ % 10]
    let timeStr = fmtTime(elapsed, true)
    let durStr = durationSec ? ' / ' + fmtTime(durationSec, true) : ''
    let prefix = `\x1b[31m●\x1b[0m REC ${icon}  ${timeStr}${durStr}  `
    let suffix = `  ${(20 * Math.log10(curLevel + 1e-9)).toFixed(1)} dBFS`
    let w = Math.max(10, cols() - prefix.length - suffix.length - 2 + 18)  // +18 for ANSI codes
    paint(`\r\x1b[K${prefix}${makeLevelBar(curLevel, Math.max(8, cols() - 50))}${suffix}`)
  }
  render()
  let tick = setInterval(render, 80)

  let durTimer = durationSec ? setTimeout(stop, durationSec * 1000) : null

  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true)
    process.stdin.resume()
    process.stdin.on('data', key => {
      let k = key.toString()
      if (k === ' ' || k === 'q' || k === '\r' || k === '\x03') stop()
    })
  } else {
    process.on('SIGINT', stop)
  }

  await new Promise(r => {
    let id = setInterval(() => { if (stopped) { clearInterval(id); r() } }, 50)
  })
  clearInterval(tick)
  if (durTimer) clearTimeout(durTimer)
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(false)
    process.stdin.removeAllListeners('data')
    process.stdin.pause()
  }
  paint('\r\x1b[K')
  // Drain pending mic data — push() is async via dynamic import
  await new Promise(r => setTimeout(r, 100))
}

async function runRecord(transforms, sink, range, opts) {
  let durationSec = null
  // record can take an optional duration arg as parsed from sink-walk; but sink is mandatory here
  // record [DUR] sink [...] — duration was consumed by parseArgs as transform? No — record is just source verb.
  // We rely on the user putting `record 30s save x.wav` — '30s' parses as a transform op which doesn't exist.
  // Simpler: support --duration flag, or accept first transform arg as time if it's a bare time and op is not registered.
  // Heuristic: if first transform looks like a bare time (no args, name is parseable as duration), use it.
  if (transforms.length && !audio.op(transforms[0].name) && transforms[0].name !== 'split' && transforms[0].name !== 'clip') {
    let t = parseValue(transforms[0].name)
    if (typeof t === 'number' && transforms[0].args.length === 0) {
      durationSec = t
      transforms = transforms.slice(1)
    }
  }
  // `record 30s`: the bare time parses as a start; a recording has none, so it is how long
  if (durationSec == null && range?.offset != null && range.duration == null) { durationSec = range.offset; range = null }
  if (sink.implied) sink = { name: 'save', args: ['recording.wav'] }

  let a = audio(null, { sampleRate: 44100, channels: 1 })
  // record … play: heard live through the ops, as it comes in (input monitoring); nothing kept
  if (sink.name === 'play') {
    ;[a] = await applyTransforms(a, transforms)
    process.stderr.write(`Monitoring — press space/q to stop${durationSec ? ` (max ${fmtTime(durationSec)})` : ''}\n`)
    a.record({ ...opts.device && { device: opts.device }, monitor: sink.opts?.device ?? true })
    await recordingUI(a, durationSec)
    return
  }
  process.stderr.write(`Recording — press space/q to stop${durationSec ? ` (max ${fmtTime(durationSec)})` : ''}\n`)
  a.record(opts.device ? { device: opts.device } : {})
  await recordingUI(a, durationSec)

  // Wait for recording to finalize
  await a

  if (sink.name === 'save') return runSave(a, transforms, sink.args, range, opts, '(mic)', null)
  // stat
  ;[a] = await applyTransforms(a, transforms)
  let names = sink.args.filter(v => typeof v === 'string')
  if (!names.length) return printOverview(a, range, null)
  return printStats(a, sink.args, names, range)
}

// Exports for testing
export { parseValue, parseRange, parseArgs, showOpHelp, HELP, progressBar, fmtTime, isOpName, isVerb, isStatName, SOURCE_VERBS, SINK_VERBS, prompt, playerSave, defaultSavePath, opsLabel }

// Run CLI if invoked directly (not imported)
let argv1 = process.argv[1]
try { argv1 = (await import('fs')).realpathSync(argv1) } catch {}
if (import.meta.url === `file://${argv1}`) {
  // On macOS a pipe takes stdout and stderr asynchronously: blocking writes keep process.exit() from cutting output short
  for (let s of [process.stdout, process.stderr]) s._handle?.setBlocking?.(true)
  main().catch(err => {
    console.error(`audio: ${formatError(err)}`)
    process.exit(1)
  })
}
