/**
 * audio — paged audio instance with declarative ops.
 */

/** Time value: seconds as number, or parseable string ('1.5s', '500ms', '1:30') */
type Time = number | string
type PluginValue = number | string | boolean
interface PluginOptions {
  /** which plugin of a file holding several, by name or id */
  plugin?: string
  format?: 'vst3' | 'clap' | 'au' | 'lv2'
  /** parameters whose names an option has (mix, at, duration, …) */
  params?: Record<string, PluginValue>
  /** bytes from its `state`, or base64 */
  state?: Uint8Array | string
  /** a preset file (.vstpreset, .aupreset, CLAP, LV2) or the name of one it ships */
  preset?: string
  /** its sidechain: another sound */
  key?: unknown
  notes?: { time?: number, duration?: number, midi?: number, note?: string, freq?: number, velocity?: number, channel?: number }[]
  midi?: ({ time?: number, data: ArrayLike<number> } | [ArrayLike<number>, number])[]
  bpm?: number
  timeSignature?: [number, number]
  /** false: no transport at all */
  transport?: false | { bpm?: number, timeSignature?: [number, number], playing?: boolean }
  /** seconds of tail past the end; false: none; default: the plugin's own */
  tail?: number | boolean
  /** in a process of its own: a crash or hang an error */
  isolate?: boolean
  blockSize?: number
  offline?: boolean
  at?: Time
  duration?: Time
  channel?: number | number[]
  mix?: number | { t: number[], v: number[] } | ((t: number) => number)
}
// Wherever an option is `duration` it may be `d`, and `crossfade` `xfade` (FFmpeg's names); the long one wins
/** A result, or one per channel when `channel` is an array */
type PerChannel<C, R> = C extends number[] ? R[] : R

type AudioSource = AudioInstance | AudioBuffer | Float32Array[] | number
type FilterType = 'highpass' | 'lowpass' | 'bandpass' | 'notch' | 'eq' | 'lowshelf' | 'highshelf' | 'allpass'
/** A delivery spec with a loudness target (fn/specs.js): Apple's is podcast, EBU's broadcast; 'streaming', Spotify's former name, still read */
type Delivery = 'podcast' | 'spotify' | 'broadcast' | 'apple' | 'ebu'
/** A recipe's plan (plan()): the edits it lands as, each a stage with its op, its arguments, its call as a script writes it
 *  and why it is there; `code`, the group they make as a script writes it, to paste in the recipe's place; what it
 *  measured, as the recipe gives it */
type Plan = { stages: { op: string, args: unknown[], call: string, why?: string }[], code: string, evidence?: unknown, notes?: string[] }
/** deslop()'s plan, slop(): what was measured (each band's level over the 0.5 to 2 kHz band's, dB; the flatness of 5 to
 *  10 kHz at its 10th percentile and its median; the 0.5 to 2 kHz band over the whole sound; runs of samples at full
 *  scale and their share) and the stages it asks for, each an edit with its arguments, its call as written and why */
type SlopPlan = Plan & { evidence: { body: number, pres: number, high: number, air: number, flat: number, flatMid: number, runs: number, railed: number } }
type EnhanceType = 'speech' | 'music' | 'voice-music'
type EnhanceOpts = { type?: EnhanceType, intensity?: number, targetLufs?: number, ceiling?: number, at?: Time, duration?: Time, d?: Time, channel?: number | number[] }
type RepairOpts = { at: Time, duration: Time, method?: 'auto' | 'ar' | 'sinusoidal' | 'similarity' | 'spectral', window?: number }
/** Where the noise plays alone (a range of the op's input, or several), or its print (dB per band, one or per channel) */
/** `band` [low, high] Hz: only those frequencies gained, the rest as they were */
/** How much of an edit's output is heard, the rest its input: 0 to 1 (1, all of it, by default), a curve over the input's
 *  time, or a function of it. Any edit that keeps the timeline and the channels takes it; an effect's own mix is its own. */
type Mix = number | { t: number[], v: number[] } | ((t: number) => number)
/** The sound to look for: a range, and optionally its band (Hz) and how alike a match must be */
type SimilarOpts = { at: Time, duration?: Time, d?: Time, band?: [number, number], threshold?: number }
/** required: false where the source recommends the rule rather than requires it (missed, it fails as any rule does);
 *  hint, on a failed rule: what would fix it ("normalize('podcast')") */
type CheckRule = { name: string, value: number, unit: string, min?: number | null, max?: number | null, pass: boolean | null, required?: boolean, note?: string, hint?: string }
type DenoiseOpts = { noise: { at?: Time, duration: Time } | { at?: Time, duration: Time }[] | number[] | number[][], band?: [number, number], at?: Time, duration?: Time, d?: Time, mix?: Mix, channel?: number | number[] }

export interface AudioInstance {
  /** Decoded PCM pages */
  pages: Float32Array[][]
  /** Per-channel, per-block stats (min/max/energy + registered fields) */
  stats: AudioStats
  /** Sample rate in Hz */
  sampleRate: number
  /** Effective channel count (reflects remix edits). Where a registry op still to load changes it, the count that op
   *  makes (surround: six; widener or panner on a mono sound: two); an error naming the op only where a `layouts` option
   *  picks the count (the ambisonic ops: await audio.use(...names) first) */
  readonly channels: number
  /** Effective sample count (reflects structural edits) */
  readonly length: number
  /** Effective duration in seconds */
  readonly duration: number
  /** Stored sample depth of the source (16, 24, 32 = float); null for lossy or generated audio. Lossless save() keeps it. */
  readonly bitDepth: number | null
  /** Original source reference (URL/path string, or null for PCM-backed) */
  source: string | null
  /** Storage mode */
  storage: string
  /** Promise — resolves to true when ready (decoded, mic active, etc.) */
  ready: Promise<true>
  /** Edit list (inspectable) */
  edits: EditOp[]
  /** Monotonic counter, increments on edit/undo */
  version: number
  /** What the speakers play now, in seconds (their latency compensated); at pause it holds where playback resumes.
   *  Set it, or seek(), while stopped; playing, seek(). */
  currentTime: number
  /** True when playing */
  playing: boolean
  /** True when paused */
  paused: boolean
  /** Playback volume, 0 (silent) to 1 (full). Clamped. */
  volume: number
  /** Whether playback is muted (independent of volume) */
  muted: boolean
  /** Playback speed ratio: 1 = normal, 2 = double speed, 0.5 = half. Clamped 0.0625–16. */
  playbackRate: number
  /** At a rate other than 1, the pitch kept (WSOLA), as a media element's; false: it follows the speed, as a tape's. Default true. */
  preservesPitch: boolean
  /** Whether playback loops its span; settable while playing (each seam a 10 ms equal-power crossfade) */
  loop: boolean
  /** True when playback ended naturally (not via stop) */
  ended: boolean
  /** True during a seek operation */
  seeking: boolean
  /** Promise — resolves when playback sounds, rejects on failure */
  played: Promise<void>
  /** The block the speakers play now (its first channel), for visualization */
  block: Float32Array | null
  /** Container tags: title/artist/album/year/pictures/... + raw format-specific blocks. Writable; persists through save. */
  meta: Meta
  /** Structural markers in output seconds, projected through the edit plan. Writable: set, they are marked as mark() does. */
  markers: Marker[]
  /** A marker at `time`, seconds of the audio as edited so far, or a region over `{ at, duration }`; the edits after it carry it along. */
  mark(time: number | { at: number, duration?: number, d?: number }, label?: string): this
  /** Structural regions in output seconds, projected through the edit plan. Writable: set, they are marked as mark() does. */
  regions: Region[]

  // ── Events ──────────────────────────────────────────────────────
  /** Subscribe to instance event */
  on(event: 'change', fn: () => void): this
  on(event: 'metadata', fn: (event: { sampleRate: number, channels: number, estDuration: number | null }) => void): this
  on(event: 'data', fn: (event: { delta: ProgressDelta, offset: number, sampleRate: number, channels: number }) => void): this
  on(event: 'progress', fn: (event: { offset: number, total: number }) => void): this
  /** A step reading its input whole first (a recipe planning, a model's run) says the part of it starting: enhance's
   *  'analysis', then each stage it measures through */
  on(event: 'doing', fn: (event: { op: string, stages: string[] }) => void): this
  /** A recipe landed, or a group's callback run: its plan, the group of edits now in its place */
  on(event: 'plan', fn: (plan: Plan & { op: string }) => void): this
  on(event: 'timeupdate', fn: (time: number) => void): this
  on(event: 'ended', fn: () => void): this
  on(event: 'play', fn: () => void): this
  on(event: 'pause', fn: () => void): this
  on(event: 'volumechange', fn: () => void): this
  on(event: 'ratechange', fn: () => void): this
  on(event: 'error', fn: (err: Error) => void): this
  on(event: string, fn: (...args: any[]) => void): this
  /** Unsubscribe from instance event */
  off(event: string, fn: (...args: any[]) => void): this
  /** Dispose — stop playback/recording, clear listeners, release caches */
  dispose(): void

  // ── Core I/O ────────────────────────────────────────────────────
  /** Move playhead — preloads nearby pages, triggers seek if playing */
  seek(t: number): this
  /** Read audio data. Channel option returns single Float32Array. A source still arriving is waited
   *  for: a range until it has arrived, all of it (or a range from the end) until the end. */
  read(opts?: { at?: Time, duration?: Time, d?: Time, channel?: number, format?: string, meta?: Record<string, any> }): Promise<Float32Array[] | Float32Array | Int16Array[] | Uint8Array[] | Uint8Array>
  /** Async-iterable over materialized blocks. `for await (let block of a)` uses default range. */
  [Symbol.asyncIterator](): AsyncGenerator<Float32Array[], void, unknown>
  /** Ensure stats are fresh, return stats + block range */
  /** loudness: integrated LUFS (BS.1770-4, surround weighted) · momentary/shortterm: max 400 ms / 3 s LUFS (EBU Tech 3341) · dialog: speech-gated LUFS (AES TD1008) · noisefloor: dB RMS of the quietest 0.4 s (ACX Check) */
  /** relative: false: its gating windows without BS.1770's relative gate (what Netflix and ATSC A/85 call BS.1770-1) */
  stat(name: 'dialog', opts: { relative: boolean, at?: Time, duration?: Time, d?: Time }): Promise<number>
  stat(name: 'db' | 'rms' | 'noisefloor' | 'loudness' | 'momentary' | 'shortterm' | 'dialog' | 'peak' | 'crest', opts?: { at?: Time, duration?: Time, d?: Time, channel?: number | number[] }): Promise<number | number[]>
  /** bins: the value over each of n spans of the range, on the block grid (as waveform bins); NaN where the stat has none */
  stat<C extends number | number[] = number>(name: 'db' | 'rms' | 'noisefloor' | 'loudness' | 'momentary' | 'shortterm' | 'dialog' | 'peak' | 'crest' | 'dc' | 'correlation' | 'centroid' | 'flatness' | 'bpm', opts: { bins: number, at?: Time, duration?: Time, d?: Time, channel?: C }): Promise<PerChannel<C, Float32Array>>
  /** Each rule of a delivery spec, measured: pass is null for rules the spec describes without bounding */
  check(spec: Delivery | 'acx' | 'netflix' | 'atsc'): Promise<{ spec: string, name: string, url: string, note?: string, pass: boolean, rules: CheckRule[] }>
  /** Limits of your own, by stat name (rms and peak in dB) or duration, sampleRate, channels: a number (exactly it),
   *  [min, max] (null: open), or 'min..max', '..max', 'min..', 'value±tolerance', a unit allowed ('-1db', '120m') */
  check(limits: Record<string, number | string | [number | string | null, number | string | null]>): Promise<{ pass: boolean, rules: CheckRule[] }>
  /** What changed from `before` (the reference) to this sound, measured; it names no cause. lag: s, the lag its
   *  readings agree on over the stretches they name (this sound later there: positive), where both are 2 s or longer,
   *  two of four spans share a waveform (one, where only one holds sound in both), every span and channel that shares one
   *  reads within 0.25 ms of the others, and no correlation peaks again within 1 % of its top past a dip under half of
   *  it; else null, and why the first that fails, period (s) where it repeats; readings: each span's, lag null where it
   *  shares no waveform. A span's reading is the lag its correlation peaks at, which a part of the span need not share (a
   *  cut inside it). At the lag (null without one): the least-squares gain (dB), each channel's polarity (1 or -1), what
   *  is left once aligned and level-matched (dB: -Infinity nothing, +Infinity none of before), and the voice: over
   *  before's voiced frames (@audio/vad), each frame's change in the voice band (300 to 3400 Hz, dB), its 10th, 50th and
   *  90th percentiles; under and over, the shares 10 dB or more under and over the median change; silenced, those that
   *  stood 10 dB over before's noise floor and fell under it (the floor moved by the loudness change) or to zero (null
   *  under 1 s of voicing). On a take with no pause that floor (its quietest 0.4 s) is quiet speech, and silenced
   *  undercounts: read under with it. under or silenced past 1 %, or p90 - p10 of 10 dB or more with the median under
   *  the loudness change: part of the voice fell 10 dB or more against another part, or under the noise floor, and the
   *  edit took voice from it or lifted the rest; over past 1 %: part of it rose 10 dB or more over the median. The
   *  figures cannot tell a part lifted from the rest lowered, as the output is the same. Each measure before and after;
   *  changes: the lag line (the stretches read, at 0 too, and those that shared no waveform) or why there is none, then
   *  a line for each measure past its resolution */
  compare(before: AudioInstance): Promise<{ lag: number | null, why: 'short' | 'unrelated' | 'varies' | 'repeats' | null, period: number | null, readings: { at: number, duration: number, channel: number | null, lag: number | null }[], gain: number | null, polarity: number[] | null, swapped: boolean | null, difference: number | null, voice: { frames: number, change: { p10: number, p50: number, p90: number }, under: number, over: number, silenced: number } | null, measures: { name: string, unit: string, before: number | null, after: number | null, delta: number | null }[], changes: string[] }>
  stat(name: 'slop', opts?: { intensity?: number, target?: Delivery, at?: Time, duration?: Time }): Promise<SlopPlan>
  stat(name: 'clipping', opts?: { at?: Time, duration?: Time, d?: Time }): Promise<Float32Array>
  stat(name: 'clipping', opts: { bins: number, at?: Time, duration?: Time, d?: Time }): Promise<Float32Array>
  stat(name: 'dc', opts?: { at?: Time, duration?: Time, d?: Time }): Promise<number>
  stat(name: 'correlation', opts?: { at?: Time, duration?: Time, d?: Time }): Promise<number>
  stat(name: 'min' | 'max', opts?: { at?: Time, duration?: Time, d?: Time }): Promise<number>
  stat(name: 'min' | 'max', opts: { bins: number, at?: Time, duration?: Time, d?: Time, channel?: number }): Promise<Float32Array>
  stat(name: 'min' | 'max', opts: { bins: number, at?: Time, duration?: Time, d?: Time, channel: number[] }): Promise<Float32Array[]>
  /** Of the chosen channels' mean power (all by default) */
  stat<C extends number | number[] = number>(name: 'spectrum', opts?: { bins?: number, at?: Time, duration?: Time, d?: Time, fMin?: number, fMax?: number, weight?: boolean, channel?: C }): Promise<PerChannel<C, Float32Array>>
  stat<C extends number | number[] = number>(name: 'cepstrum', opts?: { bins?: number, at?: Time, duration?: Time, d?: Time, channel?: C }): Promise<PerChannel<C, Float32Array>>
  /** The noise print of a range, as `denoise({ noise })` takes it: dB in 1025 bands 23.4375 Hz apart, 0 to 24 kHz (white
   *  noise of RMS 0.01 prints −40 throughout). The channels' power averaged; `channel: [..]` a print each */
  stat(name: 'print', opts?: { at?: Time, duration?: Time, d?: Time, channel?: number }): Promise<number[]>
  stat(name: 'print', opts: { at?: Time, duration?: Time, d?: Time, channel: number[] }): Promise<number[][]>
  stat(name: 'silence', opts?: { threshold?: number, minDuration?: number, at?: Time, duration?: Time, d?: Time }): Promise<{ at: number, duration: number }[]>
  stat<C extends number | number[] = number>(name: 'voicing' | 'hnr' | 'harmonic', opts?: { at?: Time, duration?: Time, d?: Time, channel?: C }): Promise<PerChannel<C, number | null>>
  stat<C extends number | number[] = number>(name: 'voicing' | 'hnr' | 'harmonic', opts: { bins: number, at?: Time, duration?: Time, d?: Time, channel?: C }): Promise<PerChannel<C, Float32Array>>
  stat<C extends number | number[] = number>(name: 'centroid' | 'flatness', opts?: { at?: Time, duration?: Time, d?: Time, channel?: C }): Promise<PerChannel<C, number>>
  stat(name: 'bpm', opts?: { at?: Time, duration?: Time, d?: Time, minBpm?: number, maxBpm?: number, delta?: number, minConfidence?: number, channel?: number | number[] }): Promise<number>
  /** Where the level jumps, up (a strike) or down (a stop), each at the zero crossing a cut there keeps all of the sound from */
  stat(name: 'hits', opts?: { at?: Time, duration?: Time, d?: Time }): Promise<Float64Array>
  /** Where else it sounds like { at, duration }: the range's log-mel patch slid along the whole (Pearson's r), from `threshold` (0.7); `band` [low, high] Hz compares those alone */
  stat(name: 'similar', opts: SimilarOpts): Promise<{ at: number, duration: number, score: number }[]>
  stat(name: 'beats' | 'onsets', opts?: { at?: Time, duration?: Time, d?: Time, minBpm?: number, maxBpm?: number, delta?: number, channel?: number | number[] }): Promise<Float64Array>
  stat<C extends number | number[] = number>(name: 'notes', opts: { poly: true, at?: Time, duration?: Time, d?: Time, minFreq?: number, maxFreq?: number, minDuration?: number, onsetThreshold?: number, frameThreshold?: number, channel?: C }): Promise<PerChannel<C, { time: number, duration: number, freq: number, midi: number, note: string, velocity: number, bends: number[] }[]>>
  /** robust: pYIN's stage 1 from @audio/neural-pitch (optional package), for noise and rooms; YIN otherwise */
  stat<C extends number | number[] = number>(name: 'notes', opts?: { poly?: false, robust?: boolean, at?: Time, duration?: Time, d?: Time, minFreq?: number, maxFreq?: number, frameSize?: number, hopSize?: number, minDuration?: number, channel?: C }): Promise<PerChannel<C, { time: number, duration: number, freq: number, midi: number, note: string, clarity: number }[]>>
  /** Chordino on NNLS chroma (Mauch & Dixon 2010), as the reference plugin; tuning: concert A in Hz, read from the audio unless given */
  stat<C extends number | number[] = number>(name: 'chords', opts?: { at?: Time, duration?: Time, d?: Time, frameSize?: number, hopSize?: number, tuning?: number, boostN?: number, channel?: C }): Promise<PerChannel<C, { time: number, duration: number, root: number, quality: 'maj' | 'min' | '7' | 'maj7' | 'min7' | 'maj6' | 'min6' | 'dim' | 'aug' | 'hdim7' | 'N', bass: number, label: string, confidence: number }[]>>
  stat<C extends number | number[] = number>(name: 'key', opts?: { at?: Time, duration?: Time, d?: Time, frameSize?: number, hopSize?: number, tuning?: number, method?: 'nnls' | 'pcp', channel?: C }): Promise<PerChannel<C, { tonic: number, mode: 'major' | 'minor', label: string, confidence: number, scores?: { label: string, score: number }[] }>>
  stat<T extends string[]>(name: T, opts?: { at?: Time, duration?: Time, d?: Time, bins?: number, channel?: number | number[] }): Promise<{ [K in keyof T]: number | Float32Array | Float32Array[] }>
  stat(name: string, opts?: { at?: Time, duration?: Time, d?: Time, bins?: number, channel?: number | number[] }): Promise<number | Float32Array | Float32Array[]>
  spectrum<C extends number | number[] = number>(opts?: { bins?: number, at?: Time, duration?: Time, d?: Time, fMin?: number, fMax?: number, weight?: boolean, channel?: C }): Promise<PerChannel<C, Float32Array>>
  cepstrum<C extends number | number[] = number>(opts?: { bins?: number, at?: Time, duration?: Time, d?: Time, channel?: C }): Promise<PerChannel<C, Float32Array>>
  silence(opts?: { threshold?: number, minDuration?: number, at?: Time, duration?: Time, d?: Time }): Promise<{ at: number, duration: number }[]>
  /** stat('slop'): what a generated track carries and the stages deslop() plans from it, nothing changed; `code`, the
   *  chain as calls to paste in deslop()'s place and change */
  slop(opts?: { intensity?: number, target?: Delivery, at?: Time, duration?: Time }): Promise<SlopPlan>
  /** stat('hits'): where the level jumps, each at the sample to cut at */
  hits(opts?: { at?: Time, duration?: Time, d?: Time }): Promise<Float64Array>
  /** stat('similar'): the other places that sound like a range (iZotope RX Find Similar) */
  similar(range: SimilarOpts, opts?: { threshold?: number, band?: [number, number] }): Promise<{ at: number, duration: number, score: number }[]>
  /** stat('print'): the noise print of a range, for denoise({ noise }) */
  print(opts?: { at?: Time, duration?: Time, d?: Time, channel?: number }): Promise<number[]>
  print(opts: { at?: Time, duration?: Time, d?: Time, channel: number[] }): Promise<number[][]>
  centroid<C extends number | number[] = number>(opts?: { at?: Time, duration?: Time, d?: Time, channel?: C }): Promise<PerChannel<C, number>>
  flatness<C extends number | number[] = number>(opts?: { at?: Time, duration?: Time, d?: Time, channel?: C }): Promise<PerChannel<C, number>>
  /** High-fidelity beat/tempo detection via spectral flux of the chosen channels' mean (single streaming pass). More precise than stat('bpm'). */
  detect<C extends number | number[] = number>(opts?: { at?: Time, duration?: Time, d?: Time, frameSize?: number, hopSize?: number, minBpm?: number, maxBpm?: number, delta?: number, channel?: C }): Promise<PerChannel<C, { bpm: number, confidence: number, beats: Float64Array, onsets: Float64Array }>>
  /** Serialize to JSON: an AudioDocument */
  toJSON(): AudioDocument

  // ── Structural ops ───────────────────────────────────────────
  crop(opts?: { at?: Time, duration?: Time, d?: Time }): this
  /** crossfade: seconds or '10ms', equal-power fades at both seams */
  insert(other: AudioSource, at?: Time | { at?: Time, crossfade?: Time, xfade?: Time }, crossfade?: Time): this
  /** Copy a range to this instance's clipboard without changing its audio. Undoable. */
  copy(opts?: { at?: Time, duration?: Time, d?: Time }): this
  copy(at: Time, duration?: Time, d?: Time): this
  /** Copy a range to the clipboard and remove it in one undoable edit. */
  cut(opts?: { at?: Time, duration?: Time, d?: Time }): this
  cut(at: Time, duration?: Time, d?: Time): this
  /** Insert the latest copied or cut range; defaults to append. Keeps the clipboard. */
  paste(opts?: { at?: Time }): this
  paste(at: Time): this
  /** Slide a range to `to`, over what is there, silence where it was (a DAW's slip mode); the length kept, or extended
   *  past the end. crossfade: seconds or '10ms', an equal-power crossfade centered on each edge */
  move(opts: { at?: Time, duration?: Time, d?: Time, to: Time, crossfade?: Time, xfade?: Time }): this
  move(at: Time, duration: Time, to: Time, crossfade?: Time): this
  /** crossfade: seconds or '10ms', an equal-power crossfade centered on the splice; length unchanged */
  remove(opts?: { at?: Time, duration?: Time, d?: Time, crossfade?: Time, xfade?: Time }): this
  remove(at: Time, duration?: Time, d?: Time, crossfade?: Time): this
  repeat(times: number, opts?: { at?: Time, duration?: Time, d?: Time }): this
  pad(before: number, after?: number): this
  speed(rate: number, opts?: { type?: 'linear' | 'sinc' }): this
  /** Time-stretch preserving pitch. Factor may be a fn or curve of source-time seconds — sliding stretch (continuous tempo envelope), duration = ∫factor dt. `voice`: for one voice, its pulse shape kept: WSOLA shortening, the vocoder reset to the waveform (PVSOLA) slowing. `method`: another algorithm (@audio/stretch-*, loaded only then), whole-render, a constant factor; 'phase-lock' is the default */
  stretch(factor: number | ((t: number) => number) | { t: number[], v: number[] }, opts?: { at?: Time, duration?: Time, d?: Time, voice?: boolean, method?: 'phase-lock' | 'vocoder' | 'pghi' | 'wsola' | 'psola' | 'sms' | 'transient' | 'hybrid' | 'paulstretch', frame?: number, tail?: boolean | number }): this
  /** Move moments in time: [from, to] pairs in seconds. Between neighbouring markers the audio stretches to fit, pitch kept; start and end stay (a marker at the end moves it). */
  warp(markers: [number, number][]): this
  /** Shift pitch, keep duration. Semitones: a number, a curve { t, v } (seconds → semitones, straight between points,
   *  flat past the ends) or t => semitones; where it is zero the audio stays as it was. voice: a voice's own glottal
   *  cycles re-spaced (TD-PSOLA, optional @audio/tune-curve): formants and consonants kept, one voice; a range's
   *  edges glide as fast as a voice moves its pitch, and its cycles land back on the input's. `method`: another of
   *  @audio/shift's algorithms (@audio/shift-*, loaded only then), whole-render, constant semitones; 'phase-lock' is the default.
   *  The sound keeps its length: `tail: true` renders what a method's shifter rings past the end, a number that many seconds past the end */
  pitch(semitones: number | ((t: number) => number) | { t: number[], v: number[] }, opts?: { at?: Time, duration?: Time, d?: Time, channel?: number | number[], voice?: boolean, method?: 'phase-lock' | 'vocoder' | 'formant' | 'psola' | 'wsola' | 'lpc' | 'transient' | 'hybrid' | 'hpss' | 'sms' | 'sample' | 'delay' | 'ola' | 'granular' | 'paulstretch' | 'auto', tail?: boolean | number }): this
  /** A voice's rises and falls made wider or flatter about its median pitch: 1 as it was, 0 a monotone, 2 twice as
   *  wide, below 0 rises turned to falls. Its own glottal cycles re-spaced (optional @audio/tune-curve): timing,
   *  formants and consonants kept, one voice. */
  intonation(factor: number, opts?: { at?: Time, duration?: Time, d?: Time, mix?: Mix, channel?: number | number[] }): this
  /** Each note's vibrato and wobble about its own slow line (Melodyne's pitch modulation): 1 as sung, 0 a smooth line,
   *  2 twice as wide, below 0 inverted. The notes Tony's; their cycles re-spaced as intonation's. */
  modulation(factor: number, opts?: { at?: Time, duration?: Time, d?: Time, mix?: Mix, channel?: number | number[] }): this
  /** Each note's slow line about its centre (Melodyne's pitch drift): 1 as sung, 0 held at its centre, its vibrato
   *  kept, 2 twice the wander. */
  drift(factor: number, opts?: { at?: Time, duration?: Time, d?: Time, mix?: Mix, channel?: number | number[] }): this
  /** Each note's centre about the nearest note of `scale` up from `root` (semitones above C), A4 at `a4` Hz: 1 as sung,
   *  0 on the note, all that moves inside it kept. Chromatic by default; @audio/note's scale names, or degrees. */
  center(factor: number, opts?: { scale?: string | number[], root?: number, a4?: number, at?: Time, duration?: Time, d?: Time, mix?: Mix, channel?: number | number[] }): this
  /** Move the formants (the spectral envelope: a voice's vowels, the size of its head), keep the pitch. Semitones: a
   *  number, a curve { t, v } (seconds → semitones) or t => semitones; where it is zero the audio stays as it was. */
  formant(semitones: number | ((t: number) => number) | { t: number[], v: number[] }, opts?: { at?: Time, duration?: Time, d?: Time, mix?: Mix, channel?: number | number[] }): this

  // ── Sample ops ──────────────────────────────────────────────
  gain(value: number | ((t: number) => number), opts?: { at?: Time, duration?: Time, d?: Time, mix?: Mix, channel?: number | number[], unit?: 'db' | 'linear' }): this
  /** Fade in (positive) / out (negative). Adjustable: start/end gain levels (0..1) and mid — position of the half-amplitude point within the fade */
  fade(duration: Time, curve?: 'linear' | 'exp' | 'log' | 'cos', opts?: { at?: Time, start?: number, end?: number, mid?: number }): this
  fade(duration: Time, opts: { at?: Time, curve?: 'linear' | 'exp' | 'log' | 'cos', start?: number, end?: number, mid?: number }): this
  /** A fade in, then a fade out ending where the sound does: `start` the level the first comes up from, `end` the one the second goes down to */
  fade(fadeIn: Time, fadeOut: Time, curve?: 'linear' | 'exp' | 'log' | 'cos', opts?: { start?: number, end?: number, mid?: number }): this
  fade(fadeIn: Time, fadeOut: Time, opts: { curve?: 'linear' | 'exp' | 'log' | 'cos', start?: number, end?: number, mid?: number }): this
  fade(opts: { in?: Time, out?: Time, at?: Time, curve?: 'linear' | 'exp' | 'log' | 'cos', start?: number, end?: number, mid?: number }): this
  reverse(opts?: { at?: Time, duration?: Time, d?: Time }): this
  /** Mix another source in at `at`, `gain` dB (FFmpeg amix weights) */
  mix(other: AudioSource, opts?: { at?: Time, duration?: Time, d?: Time, gain?: number }): this
  mix(other: AudioSource, at?: Time, gain?: number, opts?: { duration?: Time, d?: Time }): this
  crossfade(other: AudioSource, duration?: Time, d?: Time, curve?: 'linear' | 'exp' | 'log' | 'cos' | 'equal'): this
  /** No source: crossfade across the range, the audio before it fading into the audio after it; the range goes */
  crossfade(range: { at: Time, duration?: Time, d?: Time }): this
  /** Overwrite from `at` with samples or another sound; what runs past the end extends it; with a duration, all of it, silence past the source's end */
  write(data: Float32Array[] | Float32Array | AudioInstance | AudioBuffer, opts?: { at?: Time, duration?: Time, d?: Time }): this
  remix(channels: number | (number | null)[]): this
  pan(value: number | ((t: number) => number), opts?: { at?: Time, duration?: Time, d?: Time, mix?: Mix, channel?: number | number[] }): this

  // ── Filters ──────────────────────────────────────────────────
  filter(type: FilterType, ...params: number[]): this
  filter(fn: (data: Float32Array, params: Record<string, unknown>) => void, opts?: Record<string, unknown>): this
  /** Even integer Butterworth order >= 2: 2 (12 dB/oct, default), 4 (24), 6, 8, … Other orders are rejected. */
  highpass(freq: number, order?: number): this
  lowpass(freq: number, order?: number): this
  bandpass(freq: number, Q?: number): this
  notch(freq: number, Q?: number): this
  eq(freq: number, gain?: number, Q?: number): this
  lowshelf(freq: number, gain?: number, Q?: number): this
  highshelf(freq: number, gain?: number, Q?: number): this
  allpass(freq: number, Q?: number): this

  // ── Effects ─────────────────────────────────────────────────
  /** Mid/side by default. `model` separates with @audio/neural-separate (optional package): the whole input once,
   *  before rendering; weights from the package's export scripts (~/.cache/audiojs/neural) or `weights` (URL or directory) */
  vocals(mode?: 'isolate' | 'remove', opts?: VocalsModel): this
  vocals(opts: VocalsModel & { mode?: 'isolate' | 'remove' }): this
  dither(bits?: number, opts?: { shape?: boolean }): this
  crossfeed(freq?: number, level?: number): this
  /** Through an impulse response (a file or URL, an instance, channels of samples), with no latency, its decay rendered
   *  past the end; channel c through its channel c, wrapping */
  convolve(ir: string | AudioInstance | Float32Array | Float32Array[], mix?: Mix, opts?: { normalize?: boolean, tail?: boolean | number, at?: Time, duration?: Time, d?: Time, channel?: number | number[] }): this
  convolve(ir: string | AudioInstance | Float32Array | Float32Array[], opts?: { mix?: Mix, normalize?: boolean, tail?: boolean | number, at?: Time, duration?: Time, d?: Time, channel?: number | number[] }): this
  /** A native plugin (VST3, CLAP, Audio Unit, LV2) through @audio/host (optional package, Node): by file, name or id;
   *  its parameters by key, in its units, numbers, labels, booleans, or automated ({ t, v }, t => v). A Web Audio
   *  Module (WAM 2.0) by its module's URL or its WebAudioModule class: in a page, or Node with web-audio-api */
  plugin(ref: string | (abstract new (...args: any[]) => unknown), opts?: PluginOptions & Record<string, PluginValue | { t: number[], v: PluginValue[] } | ((t: number) => PluginValue) | unknown>): this
  /** Band-splitting crossover (LR4, allpass-aligned flat sum) — N split freqs → N+1 bands × channels, band-major */
  crossover(...freqs: (number | number[])[]): this
  /** Match EQ: fit up to `bands` (8) parametric bands so this source's tonal balance follows `reference`; `amount` 0..1.
   *  Streams `lookahead` seconds (10) behind the input, refitting as the analyzed length doubles. */
  /** Match EQ toward a reference; `midside`: a stereo pair's mid and side apart, the side to the reference's width */
  match(reference: AudioSource, amount?: number, opts?: { bands?: number, lookahead?: number, midside?: boolean }): this
  /** A recipe: master to a reference track, landing at the call as a group of two edits, match in mid and side, then normalize to
   *  its integrated loudness under a true-peak ceiling (-1 dBTP) */
  master(reference: AudioSource, opts?: { ceiling?: number, amount?: number, bands?: number, lookahead?: number }): this
  /** A recipe: a generated track (Suno, Udio and their kind) remastered by what it carries, a first hand, landing as a
   *  group of the edits it plans, each planned from a measurement of the sound reaching it (declip, deconstruct: the top's noise part
   *  lowered, eq: a band standing over what finished music keeps cut), then normalize to `target`'s loudness ('spotify')
   *  under -1 dBTP. `intensity` 0..2 scales the stages that shape the sound. It lands once the sound is there (await it,
   *  or as it is read); the plan with its evidence, nothing changed: plan('deslop') */
  deslop(intensity?: number, opts?: { target?: Delivery, at?: Time, duration?: Time, channel?: number | number[] }): this
  deslop(opts: { intensity?: number, target?: Delivery, at?: Time, duration?: Time, channel?: number | number[] }): this
  /** A recipe: the take repaired and finished by what @audio/chain measures in it, landing as a group of the edits it plans, each this
   *  library's own op where one runs the stage as chain does (declip, declick, deplosive, highpass, dehum, omlsa or
   *  deepfilter, dereverb, deesser, multiband, limiter), stage() where none does, chain's gain as gain(dB). 'speech' to
   *  -16 LUFS, 'music' and 'voice-music' to -14, true peak under `ceiling` (-1 dBTP). It lands once the sound is there
   *  (await it, or as it is read); the plan, nothing changed: plan('enhance'); chain's recipe alone, no model run: stat('chain') */
  enhance(type?: EnhanceType, intensity?: number, opts?: EnhanceOpts): this
  enhance(opts: EnhanceOpts): this
  /** @deprecated enhance(): the same recipe under its name till 2.20, removed in audio 3 */
  auto(type?: EnhanceType, intensity?: number, opts?: EnhanceOpts): this
  /** @deprecated enhance() */
  auto(opts: EnhanceOpts): this
  /** One of @audio/chain's stages as chain runs it, where enhance() plans one this library has no op of its own for: 'eq'
   *  (its linear-phase FIR to a correction curve, dB a bin from 0 Hz to Nyquist), 'multiband' (its glue at `freqs`),
   *  'width' (side gain toward a reference's width). Whole-render */
  stage(name: 'eq' | 'multiband' | 'width', settings?: { correction?: number[], taps?: number, freqs?: number[], threshold?: number, ratio?: number, upThreshold?: number, upRatio?: number, depth?: number, attack?: number, release?: number, makeup?: number, width?: number, at?: Time, duration?: Time, d?: Time, channel?: number | number[] }): this
  /** A group: edits that go together under a name, two markers round them in the edit list ('group', 'end'), which
   *  change nothing of the sound. With a callback, the markers stand round what it calls on the sound it is given, the
   *  sound as the edits so far leave it; an async callback may measure there first (await a.stat(…)) and lands once the
   *  sound is there, as a recipe does. With none, group(name) opens a group and end() closes it */
  group(name: string, edits: (a: this) => unknown): this
  group(edits: (a: this) => unknown): this
  group(name?: string): this
  /** The group open closed: a.group('tone').highpass(80).end() */
  end(): this
  /** What a recipe would land as on the sound as its edits leave it, nothing changed: its stages, each with its call and
   *  why, and `code`, their group as a script writes it, to paste in its place */
  plan(name: 'deslop', intensity?: number, opts?: { target?: Delivery, at?: Time, duration?: Time, channel?: number | number[] }): Promise<SlopPlan>
  plan(name: 'deslop', opts: { intensity?: number, target?: Delivery, at?: Time, duration?: Time, channel?: number | number[] }): Promise<SlopPlan>
  plan(name: 'enhance', type?: EnhanceType, intensity?: number, opts?: EnhanceOpts): Promise<Plan & { evidence: Record<string, unknown>, recipe: { stages: { name: string, atom: string, params: Record<string, unknown>, why: string }[] } }>
  plan(name: 'enhance', opts: EnhanceOpts): Promise<Plan & { evidence: Record<string, unknown>, recipe: { stages: { name: string, atom: string, params: Record<string, unknown>, why: string }[] } }>
  plan(name: 'master', reference: AudioSource, opts?: { ceiling?: number, amount?: number, bands?: number, lookahead?: number }): Promise<Plan>
  plan(name: string, ...args: unknown[]): Promise<Plan>
  /** Moved in time onto a reference it plays with (a part remade or recorded apart): its head cut where it is late, silence
   *  before it where early. The lag by the waveforms' GCC-PHAT where they share one, else by their onsets; within ±`within` s
   *  (10), read from the first `span` s (60). Found before rendering, its input and the reference read whole */
  align(reference: AudioInstance | Float32Array[], opts?: { within?: number, span?: number, drift?: boolean }): this
  /** Fill digital silence (≥ 10 ms under `threshold` dBFS, default -90) with the recording's own room tone */
  roomtone(threshold?: number): this
  /** Every frequency's phase turned by `angle` degrees (a Hilbert transform), magnitudes kept; 180 inverts polarity. Unset
   *  or 'auto', the angle over time that lowers the peaks most, never raising one (iZotope RX Phase). Streams 0.28 s behind */
  phase(angle?: number | 'auto' | ((t: number) => number) | { t: number[], v: number[] }, opts?: { at?: Time, duration?: Time, d?: Time, mix?: Mix, channel?: number | number[] }): this
  /** The second channel (each after the first) moved onto the first: `delay` ms by hand, or measured over time with its
   *  polarity (GCC, Knapp & Carter 1976); a pair already in line is left sample for sample (iZotope RX Azimuth) */
  azimuth(delay?: number | 'auto' | ((t: number) => number) | { t: number[], v: number[] }, opts?: { at?: Time, duration?: Time, d?: Time, mix?: Mix, channel?: number | number[] }): this
  /** Clicks found and rebuilt from the sound around them: a click stands out `threshold` (8) times its local level, none longer than `longest` ms */
  declick(threshold?: number, longest?: number, order?: number, opts?: { at?: Time, duration?: Time, d?: Time, mix?: Mix, channel?: number | number[] }): this
  /** A song's vocals, bass, drums and the rest, each at its own level in dB (−Infinity mutes), by a separation model (optional @audio/neural-separate) */
  rebalance(vocals?: number, bass?: number, drums?: number, other?: number, opts?: { residual?: number, model?: string, step?: number, weights?: string, device?: 'auto' | 'node' | 'wasm' | 'webgpu', at?: Time, duration?: Time, d?: Time, channel?: number | number[] }): this
  /** A soundtrack's dialogue, music and effects, each at its own level in dB (−Infinity mutes), by a separation model (optional @audio/neural-separate) */
  scene(dialogue?: number, music?: number, effects?: number, opts?: { residual?: number, model?: string, step?: number, weights?: string, device?: 'auto' | 'node' | 'wasm' | 'webgpu', at?: Time, duration?: Time, d?: Time, channel?: number | number[] }): this
  /** The tonal, noisy and transient parts at their own levels, dB (−Infinity removes one): median-filter HPSS with
   *  Driedger's residual; the parts add back to the input (iZotope RX Deconstruct). `band` [lo, hi] Hz: the levels
   *  apply between the two, a raised cosine a third of an octave either side of each edge, the rest as it came */
  deconstruct(tonal?: number, noise?: number, transient?: number, opts?: { separation?: number, band?: [lo: number, hi: number], at?: Time, duration?: Time, d?: Time, mix?: Mix, channel?: number | number[] }): this
  /** Encoded and decoded in place, lined up with the input: hear what the codec does (iZotope RX Streaming Preview).
   *  `quality`: MP3 VBR, LAME's -V (0 best, under 10); 'gsm': GSM 06.10 full rate, 13 kbps at 8 kHz */
  codec(format?: 'mp3' | 'aac' | 'opus' | 'vorbis' | 'gsm', bitrate?: number, opts?: { quality?: number, at?: Time, duration?: Time, d?: Time, mix?: Mix, channel?: number | number[] }): this
  codec(format: 'mp3' | 'aac' | 'opus' | 'vorbis' | 'gsm', opts?: { bitrate?: number, quality?: number, at?: Time, duration?: Time, d?: Time, mix?: Mix, channel?: number | number[] }): this
  /** Spectral edit: gain (dB, default: remove) on `band` [low, high] Hz over the time range */
  spectral(band?: [number, number], gain?: number, opts?: { at?: Time, duration?: Time, d?: Time, mix?: Mix }): this
  /** Spectral repair: rebuild a damaged time range (optionally one band) from its surroundings. `method` 'auto' routes by
   *  length and content: a transplant of the passage that joins seamlessly, searched in the `window` s (10) before the
   *  range; failing that, AR interpolation up to 70 ms and a sinusoidal bridge over a matched noise floor beyond */
  repair(band?: [number, number] | RepairOpts, opts?: RepairOpts): this
  /** Remove a steady noise learned where it plays alone (hiss, hum, a fan, room tone, tape): `noise` is that range of
   *  the op's input (or several, or a print from stat('print')); the noise goes `reduction` dB down (default 12; 0: none)
   *  everywhere, or in the op's own `at`/`duration`. `threshold` raises the print by that many dB (default 0). OM-LSA
   *  on the held noise (@audio/denoise-omlsa); each channel learns its own; streams once the range has arrived */
  denoise(reduction: number, threshold: number, opts: DenoiseOpts): this
  denoise(reduction: number, opts: DenoiseOpts): this
  denoise(opts: DenoiseOpts & { reduction?: number, threshold?: number }): this
  /** Speech enhancement by DeepFilterNet3 through @audio/neural-denoise 0.8.1 or later (optional package; its 8 MB model
   *  downloads once, cached): the whole input, once, before rendering; a live stream waits for its end. `limit`: dB, how
   *  far what the model took comes back down (default 18: room tone stays, a voice the model takes for noise loses no
   *  more; 0: nothing taken under the voice; Infinity: no limit), a number or text in dB ('16db'). `floor`: dB under the
   *  voice to which noise nearer it drops in the voice's pauses, where the model's output there stays 30 dB under it
   *  (default 40; 0: none). `everywhere`: the floor under the voice too, what the model took back at one gain (cleaner
   *  pauses; the voice it took goes with the noise). Held sung notes, which the model alone takes for noise, are kept.
   *  `weights`: URL of an upstream ONNX export */
  /** A voice's band lost above `cutoff` Hz (found where the spectrum falls off a cliff, if not given) rebuilt from its own harmonics and breath. */
  recover(cutoff?: number): this
  recover(opts: { cutoff?: number }): this
  deepfilter(limit?: number | string, opts?: { floor?: number, everywhere?: boolean, music?: 'pass' | 'enhance', weights?: string, device?: 'auto' | 'node' | 'wasm' | 'webgpu', at?: Time, duration?: Time, d?: Time, channel?: number | number[] }): this
  deepfilter(opts: { limit?: number | string, floor?: number, everywhere?: boolean, music?: 'pass' | 'enhance', weights?: string, device?: 'auto' | 'node' | 'wasm' | 'webgpu', at?: Time, duration?: Time, d?: Time, channel?: number | number[] }): this
  /** The room off a voice: a trained model (optional @audio/neural-separate; @audio/neural-denoise to pass music), the room `reduction` dB down (60); method 'wpe': no model, @audio/denoise-dereverb's kernel */
  dereverb(reduction?: number, opts?: { music?: 'pass' | 'enhance', method?: 'roformer' | 'wpe', strength?: number, weights?: string, device?: 'auto' | 'node' | 'wasm' | 'webgpu', at?: Time, duration?: Time, d?: Time, channel?: number | number[] }): this
  dereverb(opts: { reduction?: number, music?: 'pass' | 'enhance', method?: 'roformer' | 'wpe', strength?: number, weights?: string, device?: 'auto' | 'node' | 'wasm' | 'webgpu', at?: Time, duration?: Time, d?: Time, channel?: number | number[] }): this
  /** A voice made again by Vocos, a neural vocoder (optional @audio/neural-vocode): another vocoder's artifacts (a TTS's frames ringing on) give way to Vocos's own; Vocos makes nothing above 12 kHz, so the input is kept above `crossover` Hz (11000; 0: Vocos's alone) */
  /** A clip-on mic's clothing rustle off the voice, down to `reduction` dB under it (45) under the voice as in its pauses, the room's tone 12 dB down (`ambience: false` takes it all); deepfilter()'s model, mixed back as deepfilter({ everywhere: true }) mixes it */
  derustle(reduction?: number, opts?: { ambience?: boolean, music?: 'pass' | 'enhance', weights?: string, device?: 'auto' | 'node' | 'wasm' | 'webgpu', at?: Time, duration?: Time, d?: Time, channel?: number | number[] }): this
  vocos(opts?: { crossover?: number, weights?: string, device?: 'auto' | 'node' | 'wasm' | 'webgpu', at?: Time, duration?: Time, d?: Time, channel?: number | number[] }): this
  restore(strength?: number, opts?: { weights?: string, device?: 'auto' | 'node' | 'wasm' | 'webgpu', at?: Time, duration?: Time, d?: Time, channel?: number | number[] }): this
  restore(opts: { strength?: number, weights?: string, device?: 'auto' | 'node' | 'wasm' | 'webgpu', at?: Time, duration?: Time, d?: Time, channel?: number | number[] }): this
  /** RNNoise speech denoising, streaming, through @audio/neural-denoise (optional package, weights inside): 1439
   *  samples of latency at 48 kHz, compensated; other rates resampled in and out. `limit`: dB, 0 to 100 (default 16;
   *  0: nothing taken off; 100, or more: all the model takes but 100 dB of it). The take keeps its length: `tail: true`
   *  renders the ring it declares past the end (77.3 ms at the default limit) */
  rnnoise(limit?: number | string, opts?: { tail?: boolean | number, at?: Time, duration?: Time, d?: Time, mix?: Mix, channel?: number | number[] }): this
  rnnoise(opts: { limit?: number | string, tail?: boolean | number, at?: Time, duration?: Time, d?: Time, mix?: Mix, channel?: number | number[] }): this
  resample(targetRate: number, opts?: { type?: 'linear' | 'sinc' }): this

  // ── Smart ops ───────────────────────────────────────────────
  /** Strip leading/trailing silence. The automatic threshold reads the whole input: on a live stream it waits for the end; a given one streams. */
  trim(threshold?: number): this
  /** Compress silent pauses to a target gap (seconds, default 0.3) throughout, or within {at, duration} */
  shrink(gap?: number, threshold?: number): this
  shrink(opts: { gap?: number, threshold?: number, at?: Time, duration?: Time, d?: Time }): this
  /** Loudness targets (presets, mode 'lufs') hold a true-peak ceiling, -1 dBTP by default: a lookahead
   *  limiter, then loudness made up to the target. `ceiling`: dBTP, or false for none. */
  normalize(): this
  normalize(preset: Delivery, opts?: NormalizeOpts): this
  normalize(target: number, mode?: 'peak' | 'lufs' | 'rms', opts?: NormalizeOpts): this
  /** To a reference's integrated loudness (BS.1770) */
  normalize(reference: AudioSource, opts?: NormalizeOpts): this
  normalize(target: number, opts?: NormalizeOpts): this
  normalize(opts: NormalizeOpts & { target?: number | Delivery }): this

  // ── Fns (registered via audio.fn) ───────────────────────────
  clip(opts?: { at?: Time, duration?: Time, d?: Time }): AudioInstance
  split(...offsets: Time[]): AudioInstance[]
  undo(n?: number): EditOp | EditOp[] | null
  run(...edits: EditOp[]): this
  transform(fn: (input: Float32Array[], output: Float32Array[], ctx: any) => void): this
  /** Play [at, at + duration) (to the end without a duration); `at` defaults to currentTime (the start once ended).
   *  Playing already, it goes to `at` or the new span without a gap. `from`: take over that instance's playback where it
   *  is (span, loop, volume, rate, pause), crossfaded, no gap; it stops. Renders ahead into an AudioWorklet on
   *  audio.context (Node: @audio/speaker); an edit while playing is heard ~50 ms later where it happens. */
  play(opts?: PlayOpts): this
  /** Each ramps over 5 ms. */
  pause(): this
  resume(): this
  stop(): this
  /** Live stats of what plays, delivered as it is heard. Listener-gated (zero cost when nothing subscribes). Omit cb for pull-style via probe.value. */
  meter(what: string | string[] | MeterOpts, cb?: (value: any) => void): MeterProbe
  /** Encode and write. An MP4/MOV source saved to .mp4/.mov/.m4v keeps its video (audio track swapped). */
  save(target: string | FileSystemWritableFileStream, opts?: EncodeOpts & { format?: string, video?: boolean }): Promise<void>
  encode(format?: string, opts?: EncodeOpts): Promise<Uint8Array>
  /** The edits as clips of the source files (seconds; `rate`: source seconds per output second, negative reversed), or a cut list for a video editor: CMX 3600 EDL, FCPXML 1.9, OpenTimelineIO. encode() and save('cuts.edl') take them too. */
  cuts(opts?: CutOpts): Promise<{ fps: number, clips: { at: number, duration: number, from: number, rate: number, source: string }[] }>
  cuts(format: 'edl' | 'fcpxml' | 'otio', opts?: CutOpts): Promise<string>
  encode(opts?: EncodeOpts): Promise<Uint8Array>
  clone(): AudioInstance
}

export interface AudioStats {
  blockSize: number
  /** samples the blocks cover: the last block can be short */
  length?: number
  min: Float32Array[]
  max: Float32Array[]
  ms: Float32Array[]
  energy: Float32Array[]
  [field: string]: number | Float32Array[] | undefined
}

export type EditOp = [type: string, opts?: Record<string, any>]
/** An error an edit raised as it loaded, prepared or rendered (read, stream, save, encode, play): `edit`, its index in the `edits` of the instance read (`a.edits[e.edit]`: a failure inside a sound an edit takes, a mix's source, is that edit's), and `op`, its name. Its message and class are the error's own; a value thrown that is not an object carries neither. */
export type EditError = Error & { edit?: number, op?: string }

/** Normalized container tags. Unknown fields kept under `.raw`. Pass `meta: false` to save() to strip. */
export interface Meta {
  title?: string
  artist?: string
  album?: string
  albumartist?: string
  composer?: string
  genre?: string
  year?: string
  track?: string
  disc?: string
  bpm?: string
  key?: string
  comment?: string
  copyright?: string
  isrc?: string
  publisher?: string
  software?: string
  lyrics?: string
  pictures?: Picture[]
  /** Format-specific untouched blocks (WAV bext/iXML, ID3v2 frames, FLAC blocks) */
  raw?: Record<string, any>
  [key: string]: any
}

/** Cover art / picture. `data` is raw image bytes; `.url` lazy-creates a Blob URL (browser) or data URL (Node). */
export interface Picture {
  mime: string
  /** ID3 picture type (3 = cover, 4 = back, ...). Default 3. */
  type?: number
  description?: string
  data: Uint8Array
  /** Lazy getter — Blob URL in browser, data URL in Node. */
  readonly url: string
}

/** Point marker, in output seconds. */
export interface Marker {
  time: number
  label?: string
}

/** Time-span region, in output seconds. */
export interface Region {
  at: number
  duration: number
  label?: string
}

export interface NormalizeOpts {
  mode?: 'peak' | 'lufs' | 'rms'
  /** True-peak ceiling, dBTP (loudness targets default to -1); false disables it */
  ceiling?: number | false
  /** Remove DC offset first (default true) */
  dc?: boolean
  /** Live stream: start at once, the gain following what it has heard, the ceiling guarding what it
   *  hasn't (the target in peak mode). Default: one gain for the whole selection, waiting for its end. */
  adaptive?: boolean
  at?: Time
  duration?: Time, d?: Time
  channel?: number | number[]
}

export interface VocalsModel {
  /** Separation model preset of @audio/neural-separate: 'mel-roformer' (Mel-Band RoFormer, vocals, on WebGPU where there is one),
   *  'scnet-large', 'scnet' (SCNet, MIT weights, hosted), 'umxhq' (Open-Unmix), 'htdemucs', 'htdemucs_ft' (Hybrid Transformer Demucs) */
  model?: 'mel-roformer' | 'scnet-large' | 'scnet' | 'umxhq' | 'htdemucs' | 'htdemucs_ft' | (string & {})
  /** ONNX Runtime backend: 'node' (CPU), 'webgpu' (in Node too), 'coreml', 'wasm'; unset, a GPU-written model takes WebGPU */
  /** Where the model's files are: a URL, or a directory in Node (default ~/.cache/audiojs/neural) */
  weights?: string
  device?: string
}

/** Cut lists (cuts(), encode/save to edl, otio, fcpxml) */
export interface CutOpts {
  /** Frame rate; default: the video track's (MP4/MOV), else 30 */
  fps?: number
  /** Drop-frame timecode (29.97, 59.94); default: as the file's timecode track counts */
  dropFrame?: boolean
  /** List title; default: '<file name> cuts' */
  title?: string
  /** URL written for the source file; names it when the audio came from bytes */
  url?: string
  markers?: Marker[]
  regions?: Region[]
}

export interface EncodeOpts extends CutOpts {
  at?: Time
  duration?: Time, d?: Time
  meta?: Meta | false
  markers?: Marker[]
  regions?: Region[]
  /** Sample depth for lossless formats; default: the source's (16 when unknown) */
  bitDepth?: 16 | 24 | 32
  /** kbps: mp3 (CBR), opus, aac, m4a */
  bitrate?: number
  /** VBR quality: mp3 0–9 (LAME -V), ogg 0–10 */
  quality?: number
  /** m4a/mp4 track codec: 'aac' (browser), 'alac', 'flac' (Node default), 'opus', 'mp3', 'pcm' */
  codec?: string
  /** FLAC compression level 0–8 */
  compression?: number
}


export interface AudioOpts {
  sampleRate?: number
  channels?: number
  /** The format of encoded bytes that do not say it themselves (GSM 06.10's bare frames: 'gsm'), as save()'s `format`;
   *  without it a file or an address is named by its extension. Bytes that say their format stand over it. */
  format?: string
  /** Where pages go past `budget`: 'persistent' to OPFS (failing without it), 'auto' to OPFS where there is one */
  storage?: 'memory' | 'persistent' | 'auto'
  /** Bytes of pages kept in memory before cold ones go to storage */
  budget?: number
  decode?: 'worker' | 'main'
  /** Host the engine in a Worker (requires `import 'audio/worker'`); pass a Worker instance for a custom entry */
  worker?: boolean | Worker
}

export interface ProgressDelta {
  fromBlock: number
  min: Float32Array[]
  max: Float32Array[]
  energy: Float32Array[]
}

export interface PlayOpts {
  /** Where to start, and the span's start (default currentTime; the start once ended) */
  at?: Time
  /** The span's length (default: to the end) */
  duration?: Time, d?: Time
  /** Repeat the span */
  loop?: boolean
  volume?: number
  rate?: number
  /** At a rate other than 1, the pitch kept (default) or following the speed, as a tape's */
  preservesPitch?: boolean
  /** An output by id or name (audio.devices()), else the one whose name holds it; default the system's */
  device?: string
  /** Open without sounding; resume() plays */
  paused?: boolean
  /** Another instance (or worker facade) whose playback this one takes over where it is */
  from?: { currentTime: number }
}

export interface MeterProbe {
  /** Last computed value; undefined until first playback block fires. */
  value: any
  /** Unsubscribe. Safe to call multiple times. */
  stop(): void
}

export interface MeterOpts {
  /** Stat name(s) — any registered stat, or 'spectrum' for FFT bins. Omit for all block stats. */
  type?: string | string[]
  /** Channel selector — omit = avg, number = that channel, array = per-channel. */
  channel?: number | number[]
  /** One-pole EMA time constant τ in seconds (per-listener smoothing state). */
  smoothing?: number
  /** Peak-hold decay time constant τ in seconds (classic analyzer look). */
  hold?: number
  /** Spectrum: mel bin count. */
  bins?: number
  /** Spectrum: min frequency (Hz). */
  fMin?: number
  /** Spectrum: max frequency (Hz). */
  fMax?: number
  /** Spectrum: apply A-weighting. */
  weight?: boolean
  /** Spectrum: return dB instead of linear magnitude. */
  db?: boolean
  /** Spectrum: FFT size (power of 2, default 1024). */
  N?: number
}

export interface OpDescriptor {
  params?: string[]
  /** The shapes its `curve` param names, each the level over 0..1 (fade, crossfade) */
  curves?: Record<string, (x: number) => number>
  process?: (input: Float32Array[], output: Float32Array[], ctx: Record<string, any>) => void
  plan?: (segs: any[], ctx: Record<string, any>) => any[]
  /** With `plan`, while the source still decodes: of `limit` input samples, how many output samples are final (crop, remove, insert…); none, the same */
  limit?: (limit: number, ctx: Record<string, any>) => number
  resolve?: (ctx: Record<string, any>) => EditOp | EditOp[] | false | null
  /** Its output width from `channels` in (falsy: the same). An edit on chosen channels of a hosted processor that keeps the timeline keeps the sound's width: it writes them in place */
  ch?: (channels: number, ctx: Record<string, any>) => number
  /** With `ch`: a width that changes only for some inputs (a native plugin's, a processor's fixed count fed one channel), so a range or a mix is refused only where it changes */
  chKeeps?: boolean
  /** Sample-rate transform (e.g. resample). Return the new rate, or falsy to leave it unchanged. */
  sr?: (sampleRate: number, ctx: Record<string, any>) => number | undefined
  /** Structural output length for whole-render ops (time-stretch class): input frames → output frames */
  frames?: (frames: number, ctx: Record<string, any>, sampleRate: number) => number
  /** Hosted contract plugin (audio.js manifest factory), when this op wraps one */
  plugin?: Function
  /** A hosted processor the registry loaded for a repair or a pitch shift (audio.js's list, held to its packages' keywords `restoration` and `pitch-shift`): the take keeps its length, its declared tail rendered only where an edit says `tail: true` */
  keeps?: boolean
  /** An edit's options checked and settled as the edit is made, in place (a contract plugin's values with units into its params' units); throws what is wrong */
  settle?: (opts: Record<string, any>) => Record<string, any>
  /** What an option means beyond finite numbers, by value ({ value: { '-Infinity': 'silence' } }), or true for one the op does not read as a number (samples, a function's own); a function of the option and the options giving either; true for every option. A built-in op's other ±Infinity and NaN are refused at the call */
  nonfinite?: true | Record<string, true | Record<string, string>> | ((option: string, opts: Record<string, any>) => true | Record<string, string> | undefined) & { options?: string[] }
  /** 'sample': the op samples its function params itself (default: the engine, every 128 samples); 'own': it takes functions, curves and patched values as they are and resolves them in time itself (a hosted contract processor) */
  auto?: 'sample' | 'own'
  /** Pure, monotonic per-sample transform: the engine derives min/max/clipping by probing `process` with block extremes; energy/ms/dc queries re-render. */
  pointwise?: boolean
  /** Lazy module for the op (e.g. `() => import('@audio/x')`), resolved at LOAD onto `mod` before plans compile */
  load?: () => Promise<any>
  mod?: any
  /** Asynchronous work an edit needs before any render (e.g. model inference over its input), awaited per edit at LOAD after `load` */
  prepare?: (a: AudioInstance, index: number) => Promise<void>
  /** Whole-render processing, once over the entire signal (materialized plan so far). An edit on chosen channels hands it those alone, in and out, the others kept as they came; one with `frames` gets every channel and `ctx.channel` */
  whole?: (input: Float32Array[], output: Float32Array[], ctx: Record<string, any>) => void
  /** Algebraic stats update for advanced cases pointwise can't cover (e.g. rms/dc/energy) — mutate `stats` in place, or return `false` to bail to a full recompute. Clipping is recounted from the new min/max after it. */
  deriveStats?: (stats: AudioStats, opts: Record<string, any>) => void | false
  /** Output delay in samples (delay compensation), or per options */
  latency?: number | ((opts: Record<string, any>, sampleRate: number) => number)
  /** Input needed before an output position: seeks and ranged reads start this much earlier */
  warmup?: number | ((opts: Record<string, any>, sampleRate: number) => number)
  /** Output that depends on a live stream's unknown end: held back this far before the current end */
  holdback?: (opts: Record<string, any>, sampleRate: number, total: number) => number
  hidden?: boolean
}

/** Serialized audio instance (from toJSON), read back by audio(doc) */
export interface AudioDocument {
  source: string | null
  /** As the instance holds them; a number JSON cannot hold (Infinity, -Infinity, NaN) is { $number: 'Infinity' | '-Infinity' | 'NaN' } (so an object of the user's shaped exactly so reads back as that number), a sound an edit takes the document of that sound */
  edits: EditOp[]
  sampleRate: number
  /** null where it cannot be said before a read (an op still to load decides it) */
  channels: number | null
  /** null where it cannot be said before a read (an op still to load, an align still to find its lag) */
  duration: number | null
  /** The document's form: 3 holds deepfilter's and rnnoise's limit as @audio/neural-denoise 0.8 reads it (0 nothing taken, Infinity none), where in 2 and earlier a limit of 0 was none, and is read back as Infinity; 2 writes { $number }; absent, the form audio 2.16 and earlier wrote (null for such a number). A later form than the reader's is refused at the load */
  schemaVersion?: number
}

/** No source — returns pushable instance. Use .push() to feed PCM, .record() for mic, .stop() to finalize. */
declare function audio(source?: null, opts?: AudioOpts): AudioInstance & {
  push(data: Float32Array[] | Float32Array | ArrayBufferView, format?: string | { format?: string, channels?: number, sampleRate?: number }): AudioInstance
  record(opts?: RecordOpts): AudioInstance
  recording: boolean
}

export interface RecordOpts {
  /** An input by id or name (audio.devices()), else the one whose name holds it; default the system's */
  device?: string
  sampleRate?: number
  channels?: number
  /** The take through its edits as it comes in: to the default output (true) or one by id or name */
  monitor?: boolean | string
  [key: string]: unknown
}

export interface Device {
  /** Node: the platform's own (CoreAudio's UID, WASAPI's endpoint id, ALSA's name); a page: enumerateDevices()'s */
  id: string
  name: string
  default: boolean
}
/** Async entry — decode from file/URL/bytes (a byte stream, response or pipe decodes as it arrives), wrap PCM/silence, concat from array, or restore from JSON */
/** Sync entry — returns instance immediately. Thenable: `await audio(src)` waits for full decode. */
declare function audio(source: string | URL | ArrayBuffer | Uint8Array | Response | ReadableStream<Uint8Array> | AsyncIterable<Uint8Array> | AudioBuffer | Float32Array[] | number | AudioDocument | (AudioInstance | string | URL | ArrayBuffer)[], opts?: AudioOpts): AudioInstance & PromiseLike<AudioInstance>

declare namespace audio {
  /** Package version */
  const version: string
  /** The page's AudioContext, which playback uses: made on first use, resumed by the first gesture. Set your own
   *  before playing; connect your own nodes to it. Null in Node. */
  let context: AudioContext | null
  /** The inputs to record from and the outputs to play to */
  function devices(): Promise<{ input: Device[], output: Device[] }>
  /** Samples per PCM page chunk (default 1024 * BLOCK_SIZE). Set before creating instances. */
  let PAGE_SIZE: number
  /** Samples per stat block (default 1024). Set before creating instances. */
  let BLOCK_SIZE: number
  /** Seconds a render takes of an endless tail, a processor's `tail` of Infinity (a reverb held open, a ladder at full
   *  resonance, an integrator): default 10, read at the render. A tail that ends is rendered whole, except a registry
   *  repair's or pitch shift's (its package's keywords say `restoration` or `pitch-shift`; `audio.op(name).keeps`), which
   *  renders only where an edit says `tail: true`. */
  let TAIL: number
  /** Page budget from navigator.storage.estimate() — quota/4 clamped 64MB..512MB; null when unavailable */
  function detectBudget(): Promise<number | null>
  /** OPFS-backed cache backend for large files (browser only) */
  function opfsCache(dirName?: string): Promise<{
    read(i: number): Promise<Float32Array[]>
    write(i: number, data: Float32Array[]): Promise<void>
    has(i: number): Promise<boolean>
    evict(i: number): Promise<void>
    clear(): Promise<void>
  }>
  /** Sounds kept by a key: in the browser's files under `name` where there are any (OPFS), else in memory (no name, Node).
   *  Up to `max` bytes, the oldest let go first, never one in use. Its get/set are those audio.memo takes */
  function store(name?: string | null, opts?: { max?: number | Promise<number> }): Store
  function store(opts: { max?: number }): Store
  interface Store {
    has(key: string): Promise<boolean>
    /** Its channels, read whole; null where none are kept */
    get(key: string): Promise<Float32Array[] | null>
    /** A sound over its pages (none read till asked), its block stats with it, and the meta kept with it */
    open(key: string, opts?: { budget?: number }): Promise<{ sound: AudioInstance, meta: any } | null>
    /** A sound (streamed in) or channels, and a meta (JSON; typed arrays in it kept as bytes). A key in use is let be */
    set(key: string, value: AudioInstance | Float32Array[], meta?: any): Promise<void>
    delete(key: string): Promise<void>
    keys(): Promise<string[]>
  }
  /** Sync entry — from PCM data, AudioBuffer, audio instance (structural copy), silence, function source, or typed array with format */
  function from(source: Float32Array[] | AudioBuffer | AudioInstance | number, opts?: AudioOpts): AudioInstance
  function from(fn: (t: number, i: number) => number | number[], opts: AudioOpts & { duration: number }): AudioInstance
  function from(source: Int16Array | Int8Array | Uint8Array | Uint16Array, opts: AudioOpts & { format: string }): AudioInstance
  /** Over a page store (opfsCache's, or a file's pages): its shape given, no page in memory till read */
  function from(store: { read(i: number): Promise<Float32Array[]>, has(i: number): Promise<boolean>, write(i: number, data: Float32Array[]): Promise<void> }, opts: AudioOpts & { length: number, budget?: number, stats?: object }): AudioInstance
  /** Op registration and query. A contract processor (a function with its own `params`) is hosted under the name given, as `use` hosts one under its id; any op given a name replaces the one that had it */
  function op(): Record<string, OpDescriptor>
  function op(name: string): OpDescriptor | undefined
  function op(name: string, descriptor: OpDescriptor | Function): void
  /** Recipe registration and query: a recipe measures a sound and plans ordinary ops for it; called, it lands as a group
   *  of those ops, named for it, each its own edit. `plan(pcm, sampleRate, opts, say)` gets the sound as the edits before it leave it (over its `at`
   *  and `duration`, the channels its `channel` picks, each stage carrying those too); `measures: false`, `plan(opts)`,
   *  landing at the call. `params`: the options its values by position name. With no arguments, the recipes' names */
  function recipe(): string[]
  function recipe(name: string): OpDescriptor | undefined
  function recipe(name: string, plan: ((pcm: Float32Array[], sampleRate: number, opts: Record<string, unknown>, say: (parts: string[]) => void) => { stages: { op: string, args?: unknown[], why?: string }[], [k: string]: unknown } | Promise<{ stages: { op: string, args?: unknown[], why?: string }[], [k: string]: unknown }>) | ((opts: Record<string, unknown>) => { stages: { op: string, args?: unknown[], why?: string }[], [k: string]: unknown }), opts?: { params?: string[], measures?: boolean }): void
  /** Stat registration and query */
  interface StatDescriptor {
    /** Per-block computation during decode */
    block?: (chs: Float32Array[], ctx: { sampleRate: number, [k: string]: unknown }) => number | number[]
    /** Reducer for scalar/binned queries; stats includes blockSize and sample length for weighting. */
    reduce?: (blockValues: Float32Array, from: number, to: number, stats: AudioStats) => number
    /** Derived aggregation from block stats */
    query?: (stats: AudioStats, chs: number[], from: number, to: number, sr: number) => any
    /** Block fields the query reads; derived stats lacking one re-render instead */
    fields?: string[]
  }
  function stat(): Record<string, StatDescriptor>
  function stat(name: string): StatDescriptor | undefined
  function stat(name: string, descriptor: StatDescriptor | ((chs: Float32Array[], ctx: { sampleRate: number, [k: string]: unknown }) => number | number[])): void
  /** Plugin registry — name → package specifier, a family's processors by its umbrella's entry (e.g. 'freeverb' → '@audio/reverb/audio',
   *  the reverb family's manifests), resolved by use(name) via dynamic import: the manifest the name asks for registers, the family's
   *  others with it where their names are free */
  const plugins: Record<string, string>
  /** @deprecated ≤2.5 name — alias of `plugins` (same object) */
  const atoms: Record<string, string>
  /** Where what an edit's preparation takes long to make (a model's run over its input: deepfilter(), vocals({ model })) is kept between runs,
   *  by a key naming the model and the input's samples. Unset by default (made each time, shared only while it is made); the editor
   *  keeps them in the browser; `audio.memo = new Map()` keeps them in memory, so a voice and its rest split apart run the model once. */
  let memo: { get(key: string): Promise<Float32Array[] | null>, set(key: string, channels: Float32Array[]): Promise<void> } | null | undefined
  /** Where jobs that go out to threads (parallel.js: declip()'s and enhance()'s rebuild) run in a page or a worker: a () → Worker whose entry
   *  calls parallel.js's serve(). Node uses worker threads of its own; unset elsewhere, the jobs run in turn, the same samples either way. */
  let worker: (() => Worker) | null | undefined
  /** Stat plugin — whole-signal analyzer registered as a.stat(name) */
  interface StatPlugin { stat: string, compute(channels: Float32Array[], opts: { sampleRate: number, [k: string]: unknown }): unknown }
  /** @deprecated ≤2.5 name — alias of StatPlugin */
  type StatAtom = StatPlugin
  /** Codec plugin — extends audio()'s openable formats and save()/encode() targets */
  interface CodecPlugin { codec: string, test?(bytes: Uint8Array): boolean, decode?(bytes: Uint8Array): { channelData: Float32Array[], sampleRate: number } | Promise<{ channelData: Float32Array[], sampleRate: number }>, encode?(opts: { sampleRate: number, channels: number }): ((chunk?: Float32Array[]) => Uint8Array) | Promise<(chunk?: Float32Array[]) => Uint8Array> }
  /** @deprecated ≤2.5 name — alias of CodecPlugin */
  type CodecAtom = CodecPlugin
  /** Registered codec plugins by format name: undefined until one registers */
  const codecs: Record<string, CodecPlugin> | undefined
  /** Register plugins: contract factories (audio.js manifests with own `params`), `(audio) => {}` plugin functions, or registry names. String names dynamic-import — returns a promise; direct values register synchronously.
   *  A processor registers under its id: under a built-in op's name or an instance method's it throws (audio.op(name, processor) registers it under another), under another processor's it replaces it, the same one again is a no-op. A stat plugin under a built-in stat's, an op's or a method's name throws, under another stat plugin's it replaces it. */
  function use(...plugins: (string | Function | StatPlugin | CodecPlugin)[]): typeof audio & Promise<typeof audio>
  /** Audio instance prototype — extensible (like $.fn) */
  const fn: Record<string, any>
}
// `import` is a reserved word, so it is exported by alias; a block with an export statement exports nothing else
declare namespace audio {
  /** How a registry package loads: `import(spec)` by default. A bundle whose bundler cannot follow a computed
   *  `import()` sets literal ones: `audio.import = spec => loaders[spec]()`. */
  let _import: (spec: string) => Promise<any>
  export { _import as import }
}

/** Checkpoints (checkpoint.js): the keys of an instance's start and of its output after each edit, as far as they can be
 *  said; `id` names the sound it plays (this process's name for it, by default), none for one it gives none */
export function keysOf(a: AudioInstance, id?: (root: AudioInstance) => string | null): string[] & { marked: boolean }
/** `a` as it renders from the longest of its starts kept in `store`: the output kept, its marks, the edits after it; null where none is */
export function recall(a: AudioInstance, store: audio.Store, id?: (root: AudioInstance) => string | null): Promise<AudioInstance | null>
/** Keep `a`'s output after `step` edits (all, by default): `sound`, or rendered from what is kept. Null where it can't be said or still arrives */
export function keep(a: AudioInstance, store: audio.Store, opts?: { sound?: AudioInstance, meta?: object, step?: number, id?: (root: AudioInstance) => string | null }): Promise<AudioInstance | null>
/** A kept output with `edits` after it: a sound of its own */
export function onto(kept: { sound: AudioInstance, meta?: { markers?: Marker[], regions?: Region[] } }, edits: EditOp[]): AudioInstance
/** The instance with its first `k` edits, its marks with it */
export function prefix(a: AudioInstance, k: number): AudioInstance
/** The sound an instance plays: the one it was copied from at its rate and channels, or itself */
export function rootOf(a: AudioInstance): AudioInstance
/** This process's name for a sound */
export function idOf(root: AudioInstance): string
/** What a whole-render op (edit `index`) made when `a` last rendered; null where it hasn't since its last edit */
export function wholeOf(a: AudioInstance, index: number): AudioInstance | null

export default audio
