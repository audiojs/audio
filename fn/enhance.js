/**
 * Enhance: the take repaired and finished by what it carries (auto till 27 Nov 2026: a word that said nothing of
 * what it does; the product class it is modelled on calls it this), @audio/chain's analyze → plan, as a recipe (plan.js): it lands
 * as chain's stages, each its own edit with its arguments and why, what chain.apply() would run, sample for sample.
 *
 * a.enhance()                            → speech: repaired, −16 LUFS, true peak under −1 dBTP
 * a.enhance('music', { intensity: 0.5 })
 * await a.plan('enhance')                → the stages it lands as, each a call with why: the take run through them to plan them
 * await a.stat('chain')               → chain's recipe alone, planned before anything runs: no model loaded, no gain known
 *
 * Each stage lands as this library's own op where one runs it as chain runs it (CALLS: declip, declick, deplosive,
 * highpass, dehum, omlsa or deepfilter, dereverb's WPE, deesser, a three-band multiband, limiter: the same samples, or,
 * for omlsa, deplosive and multiband, which stream by blocks where chain runs them whole, within a float's rounding:
 * 5e-7 at most on the takes measured; in one chain of edits a filter's ring past the end reaches omlsa's last frame,
 * where chain's stage-by-stage run has silence: render()), as `stage(name, settings)` where it has none (chain's FIR tone EQ to its curve,
 * its two-band glue for speech, its width to a reference: stage() runs that one stage of chain's), and chain's gain
 * stage, measured where it runs, as the gain it comes to, gain(dB), chain.apply()'s last pass after its limiter (the
 * loudness the limiter took made back, at most 2 dB, limited again) as a gain and a limiter more. So the plan is made by
 * running it: each stage on the take as the ones before it leave it.
 *
 * Where @audio/neural-denoise is installed, a bed under speech goes to DeepFilterNet3 (deepfilter()'s model), not OM-LSA:
 * the plan names it (its `neural` option), the stages before it run, the model's whole removal of what they leave is
 * made (kept as deepfilter() keeps it: core.js memo) and mixed back by the package's mixback() at the stage's limit and
 * floor (@audio/chain 0.6: 60 dB × intensity down everywhere; after it, what the model took of the voice back 18 dB down
 * at most, the noise in its pauses 60 dB × intensity under it): deepfilter({ limit, floor }), then the stages after it.
 * On the tuning takes of bench/rx/assistant.mjs that carry a bed, repairs alone, at chain 0.6's: PESQ 1.99 → 2.74,
 * DNSMOS OVRL 2.87 → 3.20 (chain.js NEURAL). Under 'speech' the voice is what is kept: a music bed goes with the noise.
 * Music and voice-music keep chain's own denoiser (the model takes a music bed under a voice for noise), and so does a
 * take the model passes as music in its larger part, its guard leaving it as it came (the plan made again on that
 * share, saying so): lena, a film's voice over its score, under white noise 10 dB down, all of it (SI-SDR 10.0 dB, as
 * in; OM-LSA 17.5). A model that won't load (not in the neural cache, no network) gives way to OM-LSA, the plan's notes
 * saying so, as without the package: enhance() renders offline. Asking for chain's recipe alone (the chain stat) loads
 * and runs no model.
 */
import audio, { ranged } from '../core.js'
import { removal, denoiser, NEURAL, Unloaded } from './deepfilter.js'
import { declipped } from './declip.js'

export { NEURAL }
// the package where it is installed, null where not; one older than the stage needs, its refusal (deepfilter.js
// denoiser), thrown where the plan puts the stage: a take that needs no denoiser renders as without it
const neural = () => denoiser('enhance', true).catch(refused => ({ refused }))
// chain's module, its stat registered (a.chain(), a.stat('chain')), as the registry's enhance registered it beside it
const chainOf = () => audio.use('chain').then(() => audio.import(audio.plugins.chain))

/**
 * @audio/chain's recipe for the take as enhance() plans it → { analysis, recipe, at, x, y }. Where @audio/neural-denoise
 * loads (`nn`, its exports) and the plan puts the neural stage at `at`, the take is run there by `run` (stages, channels)
 * → channels (the stages before it: their output x) and DeepFilterNet3's whole removal y of x is made (deepfilter()'s,
 * kept as it keeps it); where its guard passed most of x as music (y is x there, sample for sample) the plan is made
 * again with that share, and puts chain's own denoiser there; where the model does not load (not in the neural cache,
 * no network), chain's own denoiser is there too, the recipe's `notes` saying why. With no `run` (the plan asked for
 * alone: the chain stat) nothing runs and no model loads: the plan names the stage, its notes what the render decides.
 * `chain`: its exports. `say(names)`: each part as it starts, by the stages it runs ('analysis' first).
 */
export async function planned(chain, nn, channels, fs, opts, run, say = () => {}) {
  say(['analysis'])
  let analysis = chain.analyze(channels, { fs, type: opts.type }), recipe = chain.plan(analysis, { ...opts, neural: !!nn })
  let at = recipe.stages.findIndex(s => s.atom === NEURAL), x = null, y = null
  if (at >= 0 && nn.refused) throw nn.refused
  if (at < 0) return { analysis, recipe, at, x, y }
  if (!run) return { analysis, recipe: noted(recipe, UNHEARD), at, x, y }
  if (at) say(names(recipe.stages.slice(0, at)))
  x = await run(recipe.stages.slice(0, at), channels)
  say(['denoise'])
  y = await removal(nn, x, fs).catch(e => { if (e instanceof Unloaded) return e; throw new Error(`enhance: ${e.message}`) })
  if (y instanceof Unloaded) return { analysis, recipe: noted(chain.plan(analysis, { ...opts, neural: false }), unloaded(y)), at, x, y: null }
  let same = 0, n = 0
  for (let c = 0; c < x.length; c++) for (let i = 0; i < x[c].length; i++, n++) if (x[c][i] === y[c][i]) same++
  if (same > n / 2) recipe = chain.plan(analysis, { ...opts, neural: { music: same / n } })
  return { analysis, recipe, at, x, y }
}

// what a plan made without the model says of its neural stage, and what the render's says where the model would not load
const UNHEARD = "DeepFilterNet3 and its music guard hear the take as enhance() renders it: where the guard passes most of it as music, or the model does not load, chain's own denoiser takes the bed"
const unloaded = e => `DeepFilterNet3 did not load (${(e.cause ?? e).message}): chain's own denoiser takes the bed, until the model is in the neural cache or a network is there to fetch it`
// a recipe with a note of enhance()'s after those its plan carries
const noted = (recipe, note) => ({ ...recipe, notes: [...recipe.notes ?? [], note] })

/** The neural denoise stage on x, the model's whole removal y of it mixed back by the package's mixback() at the stage's
 *  limit and floor. */
export const denoise = (nn, x, y, { limit, floor }, sampleRate) => x.map((v, c) => nn.mixback(v, y[c], { limit, floor, sampleRate }))

// the stages' names, a step's each once (chain's denoise is one stage, its own and the model's)
const names = stages => [...new Set(stages.map(s => s.name))]

/** `recipe`'s stages on `channels` as chain.apply() runs them, its declip stages on every core (declipped(), the same
 *  samples): the stages between them through apply(), its last call the recipe's own (its gain's loudness, its
 *  limiter's trim after). planned()'s `run` for bench/rx/assistant.mjs. */
export async function applied(chain, channels, recipe, fs) {
  let out = channels, from = 0, stages = recipe.stages
  for (let i = 0; i < stages.length; i++) {
    if (stages[i].name !== 'declip') continue
    if (i > from) out = chain.apply(out, { stages: stages.slice(from, i) }, { fs })
    out = await declipped(out.map(ch => Float32Array.from(ch)), { ...stages[i].params, fs })
    from = i + 1
  }
  return chain.apply(out, { ...recipe, stages: stages.slice(from) }, { fs })
}

/** The edit's options as its manifest takes them (a number into its range, an unknown choice its default) */
const params = (specs, o) => Object.fromEntries(Object.entries(specs).map(([k, sp]) => {
  let v = o[k] ?? sp.default
  return [k, sp.type === 'enum' ? (sp.values.includes(v) ? v : sp.default) : typeof v === 'number' ? Math.min(sp.max, Math.max(sp.min, v)) : sp.default]
}))

// a stage's settings as its op takes them: none, or the stage's own
const own = p => Object.keys(p).length ? [p] : []
/** chain's stages that this library has an op for, each as the call that runs it as chain.apply() does: its kernel at
 *  the settings chain gives it (a voice's hpf is highpass(40, 2): Butterworth, Q 0.707). One missing, or a
 *  multiband of other than three bands (multiband's op splits at `low` and `high`), lands as stage() */
const CALLS = {
  declip: p => ['declip', own(p)],
  declick: p => ['declick', own(p)],
  deplosive: p => ['deplosive', own(p)],
  hpf: p => p.Q === Math.SQRT1_2 || p.Q === 0.707 ? ['highpass', [p.fc, p.order]] : null,
  dehum: p => ['dehum', own(p)],
  denoise: (p, s) => s.atom === NEURAL ? ['deepfilter', [{ limit: p.limit, floor: p.floor }]] : ['omlsa', [{ gMin: p.gMin }]],
  dereverb: p => ['dereverb', [{ method: 'wpe', ...p }]],
  deesser: p => ['deesser', [p]],
  multiband: ({ freqs, ...p }) => freqs.length === 2 ? ['multiband', [{ low: freqs[0], high: freqs[1], ...p }]] : null,
  limiter: p => ['limiter', [p]],
}
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
const through = async (x, sr, op, args) => audio.from(x, { sampleRate: sr })[op](...args).read()

/** chain's gain stage on the sound reaching it, dB, as chain.apply() measures it there, by its own meters (@audio/loudness,
 *  optional as chain is: `lufs`, `truepeak`): toward `target` LUFS, its true peak under `ceiling` + `limit` (a recipe of
 *  chain 0.3 carries a fixed `db`) */
function gainDb(x, p, fs, { lufs, truepeak }) {
  if (p.db != null) return p.db
  let m = lufs(x, { fs }), tp = truepeak(x, { fs })
  return Number.isFinite(m) ? clamp(Math.min(p.target - m, p.ceiling - (Number.isFinite(tp) ? tp : -Infinity) + p.limit), -20, 20) : 0
}

/**
 * The recipe's plan: chain's own recipe for the take, run stage by stage as its edits run it → { evidence: chain's
 * measurements (its analyze()), recipe, stages, notes }.
 * `o`: the recipe's options (type, intensity, targetLufs, ceiling: its manifest's); `say(parts)`: each part as it
 * starts ('analysis', then each stage's name). The neural stage as planned() decides it: the model's guard heard,
 * chain's own denoiser where it passes the take as music or the model does not load.
 */
export async function plan(pcm, fs, o, say = () => {}) {
  let [chain, nn, meters] = await Promise.all([chainOf(), neural(), audio.import('@audio/loudness')]), { lufs } = meters
  let opts = chain.options(params(chain.auto.params, o))
  say(['analysis'])
  let analysis = chain.analyze(pcm, { fs, type: opts.type }), recipe = chain.plan(analysis, { ...opts, neural: !!nn })
  let x = pcm, stages = [], aimed = recipe.targetLufs
  const run = async (op, args, why) => { x = await through(x, fs, op, args); stages.push({ op, args, why }) }
  for (let i = 0; i < recipe.stages.length; i++) {
    let s = recipe.stages[i]
    if (s.atom === NEURAL) {
      if (nn.refused) throw nn.refused
      say(['denoise'])
      let y = await removal(nn, x, fs).catch(e => { if (e instanceof Unloaded) return e; throw new Error(`enhance: ${e.message}`) })
      if (y instanceof Unloaded) recipe = noted(chain.plan(analysis, { ...opts, neural: false }), unloaded(y))
      else {
        let same = 0, n = 0
        for (let c = 0; c < x.length; c++) for (let j = 0; j < x[c].length; j++, n++) if (x[c][j] === y[c][j]) same++
        if (same > n / 2) recipe = chain.plan(analysis, { ...opts, neural: { music: same / n } })
      }
      // the stages before the denoiser are the same in the plan made again; it and those after it, as now planned
      s = recipe.stages[i]
    } else say([s.name])
    if (s.name === 'gain') {
      let db = gainDb(x, s.params, fs, meters)
      if (db) await run('gain', [db], s.why)
      let m = lufs(x, { fs })
      if (Number.isFinite(m)) aimed = Math.min(recipe.targetLufs, m)
      continue
    }
    let call = CALLS[s.name]?.(s.params, s)
    if (call) await run(...call, s.why)
    else if (Object.hasOwn(STAGES, s.name)) await run('stage', [s.name, s.params], `${s.why} (chain's own stage: this library has no op for it)`)
    else throw new Error(`enhance: @audio/chain planned its ${s.name} stage with settings this library has no op for (${JSON.stringify(s.params)})`)
  }
  // chain.apply()'s last pass: the loudness its limiter took made back, at most 2 dB, and limited again
  let limiter = recipe.stages.find(s => s.name === 'limiter')
  if (limiter) {
    let m = lufs(x, { fs }), trim = clamp(aimed - m, -2, 2)
    if (Number.isFinite(m) && Math.abs(trim) > 0.01) {
      await run('gain', [trim], `chain's last pass: back to the ${aimed.toFixed(1)} LUFS the gain gave, which the limiter moved (at most 2 dB)`)
      await run('limiter', [limiter.params], `chain's last pass: true peak under ${limiter.params.ceiling.toFixed(1)} dBTP again`)
    }
  }
  return { evidence: analysis, recipe, stages, ...recipe.notes?.length && { notes: recipe.notes } }
}

/** The take through its plan's stages, as enhance() lands and renders them: the edits in one chain → { channels, evidence,
 *  recipe, stages }. In one chain a filter's ring past the take's end reaches the lookahead of an op after it (omlsa's
 *  frame), where chain.apply(), stage by stage on the take's samples, has silence: the two differ in that last frame
 *  alone (1.6e-3 at most on the takes measured), and to a float's rounding before it */
export async function render(channels, { sampleRate, ...o }, say) {
  let p = await plan(channels, sampleRate, o, say), a = audio.from(channels, { sampleRate })
  for (let s of p.stages) a[s.op](...s.args)
  return { channels: await a.read(), ...p }
}

audio.recipe('enhance', (...a) => plan(...a), { params: ['type', 'intensity', 'targetLufs', 'ceiling'] })

// chain's stages this library has no op of its own for, each by its name with the settings it reads (chain.plan's)
const STAGES = {
  eq: ['correction', 'taps'],
  multiband: ['freqs', 'threshold', 'ratio', 'upThreshold', 'upRatio', 'depth', 'attack', 'release', 'makeup'],
  width: ['width'],
}
/** One of @audio/chain's stages, as chain.apply() runs it, by its name and settings: what enhance() plans that this library
 *  has no op of its own for (its FIR tone EQ to a curve, its two-band glue, its width to a reference's). A whole op:
 *  chain runs its stages on the whole take */
audio.op('stage', {
  params: ['name'],
  load: chainOf,
  settle: o => { if (!Object.hasOwn(STAGES, o.name)) throw new TypeError(`stage: name is ${Object.keys(STAGES).join(', ')} (@audio/chain's stages this library has no op for), not ${o.name}`) },
  whole(input, output, ctx) {
    let params = Object.fromEntries(STAGES[ctx.name].filter(k => ctx[k] !== undefined).map(k => [k, ctx[k]]))
    let y = audio.op('stage').mod.apply(input, { stages: [{ name: ctx.name, params }] }, { fs: ctx.sampleRate })
    for (let c = 0; c < output.length; c++) output[c].set(y[c])
    ranged(input, output, ctx)
  },
})

// chain's recipe alone (the chain stat), planned before anything runs: no model loaded, the guard's verdict and the
// model's loading the render's to hear (its notes say so)
audio.hosted.chain = stat => ({ ...stat, compute: async (channels, { sampleRate: fs, ...o }) => {
  let [chain, nn] = await Promise.all([chainOf(), neural()])
  return (await planned(chain, nn, channels, fs, o)).recipe
} })
