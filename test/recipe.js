// Groups and recipes (plan.js). A group is edits under a name, two markers round them in the edit list, which change
// nothing of the sound: written with a callback or opened and closed by hand; undone as one step. A recipe (audio.recipe)
// measures a sound and lands as a group of the ordinary ops it plans, each its own edit. Held here: a plan is data and
// changes nothing; a recipe waits in its place and lands as its group once the sound is there (awaited, read, saved), the
// edits around it kept; master lands at the call; what each of the three renders is what its stages render by hand, and
// enhance what @audio/chain renders; undo, documents, ranges and channels, the 'plan' event; a recipe of one's own, by
// name or as a group's own callback, which may measure; the CLI's plan, its --json read back by --edits, its group
// and end words.
import test, { ok, is } from 'tst'
import audio from '../audio.js'
import raw from 'audio-lena/raw'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const sr = 48000, n = sr * 3
const rng = (seed = 7) => () => (seed = seed * 16807 % 2147483647) / 2147483647 * 2 - 1
const tones = (freqs, amp, len = n) => Float32Array.from({ length: len }, (_, i) => freqs.reduce((s, f) => s + amp * Math.sin(2 * Math.PI * f * i / sr), 0))
// a body through 0.5 to 2 kHz and a steady hiss over 4 kHz: deslop() plans the hiss down and the level (test/deslop.js)
async function track(seed = 11) {
  let r = rng(seed), [h] = await audio.from([Float32Array.from({ length: n }, r)], { sampleRate: sr }).highpass(4000, 8).read()
  let body = tones([110, 220, 330, 440, 660, 880, 1100, 1320, 1760], 0.05)
  return body.map((v, i) => v + 0.01 * h[i] / 0.57)
}
const same = (x, y) => x.length === y.length && x.every((c, k) => c.length === y[k].length && c.every((v, i) => v === y[k][i]))
const most = (x, y) => Math.max(...x.map((c, k) => c.reduce((m, v, i) => Math.max(m, Math.abs(v - y[k][i])), 0)))
const names = a => a.edits.map(e => e[0])
// a recipe's stages as its group holds them: between its two markers
const group = ops => ['group', ...ops, 'end']
// the stages of a plan run by hand, each call on the sound the one before it leaves
async function byHand(x, rate, stages) {
  for (let s of stages) x = await audio.from(x, { sampleRate: rate })[s.op](...s.args).read()
  return x
}

// enhance was auto till 2.20: the old name is the new one wherever an op is named (its method, an edit, a plan), and
// says so once a process, as a deprecation; it is no op and no recipe of its own. To go with audio 3
test('recipe: auto, enhance\'s name before, is enhance still: its method, its edit, its plan; a deprecation said once', async () => {
  let said = [], hear = w => said.push(`${w.name}: ${w.message}`)
  process.on('warning', hear)
  try {
    let x = [new Float32Array(sr).map((_, i) => Math.sin(i / 9) * .2)], now = audio.from(x, { sampleRate: sr }).enhance('music', 0.5)
    let was = audio.from(x, { sampleRate: sr }).auto('music', 0.5), run = audio.from(x, { sampleRate: sr }).run(['auto', { type: 'music', intensity: 0.5 }])
    is(was.edits, now.edits, 'a.auto() records what a.enhance() records')
    is(run.edits, now.edits, "an edit named auto, a document's or run()'s, is enhance's")
    ok(!audio.op('auto') && !audio.recipe().includes('auto'), 'no op and no recipe of that name')
    let p = await audio.from(x, { sampleRate: sr }).plan('auto', 'music'), q = await audio.from(x, { sampleRate: sr }).plan('enhance', 'music')
    is(p.code, q.code, "plan('auto') is plan('enhance')")
    ok(/^\.group\('enhance', /.test(p.code), `it lands as a group named enhance: ${p.code.slice(0, 40)}`)
    await new Promise(r => setTimeout(r, 20))
    is(said, ['DeprecationWarning: audio: auto() is enhance() now; auto() goes with audio 3'], 'said once, as a deprecation')
  } finally { process.off('warning', hear) }
})

test('recipe: the three are registered as recipes, and a plan is data that changes nothing', async () => {
  is(audio.recipe().sort(), ['deslop', 'enhance', 'master'], 'audio.recipe() names them')
  ok(audio.recipe('deslop')?.recipe && !audio.recipe('gain'), 'audio.recipe(name): a recipe, not an op')
  let a = audio.from([await track()], { sampleRate: sr }), v = a.version, p = await a.plan('deslop')
  is(Object.keys(p).sort(), ['code', 'evidence', 'stages'], 'its evidence, its stages and their code')
  is(p.stages.map(s => s.op), ['deconstruct', 'normalize'], 'the hiss down, then the level')
  for (let s of p.stages) ok(Array.isArray(s.args) && typeof s.call === 'string' && typeof s.why === 'string', `${s.call}: ${s.why}`)
  is(p.code, `.group('deslop', a => a${p.stages.map(s => s.call).join('')})`, 'code: the group of its calls, in order, as a script writes it')
  is(JSON.parse(JSON.stringify(p.stages)), p.stages, 'plain data: as JSON writes it')
  is([a.edits.length, a.version], [0, v], 'nothing changed')
  is((await a.stat('slop')).code, p.code, "stat('slop'): the same plan")
  let err = await a.plan('gain').then(() => null, e => e.message)
  ok(/^plan: 'gain' is not a recipe \(/.test(err), err)
})

test('recipe: deslop waits in its place, then lands as a group of its stages; awaited, read or saved; the edits around it kept', async () => {
  let x = await track(), a = audio.from([x], { sampleRate: sr }).gain(-3).deslop().fade(0.1), landed = []
  a.on('plan', p => landed.push(p))
  is(names(a), ['gain', 'deslop', 'fade'], 'before: the call in its place')
  ok(typeof a.then === 'function', 'awaitable while it waits')
  let want = await audio.from([x], { sampleRate: sr }).gain(-3).plan('deslop')
  await a
  is(names(a), ['gain', ...group(want.stages.map(s => s.op)), 'fade'], 'after: its stages, a group, where it was, gain before and fade after')
  is(a.edits[1], ['group', { name: 'deslop' }], 'the group named for the recipe')
  ok(a.then === undefined, 'no longer thenable')
  is(landed.map(p => [p.op, p.code]), [['deslop', want.code]], "'plan' said once, with the plan")
  let b = audio.from([x], { sampleRate: sr }).deslop()
  await b.read()
  is(names(b), group(want.stages.map(s => s.op)), 'a read lands it too')
  let c = audio.from([x], { sampleRate: sr }).deslop(), dir = mkdtempSync(join(tmpdir(), 'recipe-'))
  try { await c.save(join(dir, 'c.wav')) } finally { rmSync(dir, { recursive: true, force: true }) }
  is(names(c), group(want.stages.map(s => s.op)), 'and a save')
})

test('recipe: deslop renders what its stages render by hand, and what it rendered as one op: the same samples', async () => {
  let x = [await track(13)], p = await audio.from(x, { sampleRate: sr }).plan('deslop')
  let made = await audio.from(x, { sampleRate: sr }).deslop().read(), hand = await byHand(x, sr, p.stages)
  ok(same(made, hand), 'the recipe and its stages by hand')
  // what the op rendered before it was a recipe: fn/deslop.js render(), the stages each on what the one before left
  let { render } = await import('../fn/deslop.js'), { channels } = await render(x, { sampleRate: sr })
  ok(same(made, channels), 'render(), as the op made it')
})

test('recipe: master lands at the call, as a group of match in mid and side and normalize to the reference', async () => {
  let r = rng(3), ref = audio.from([tones([200, 900], 0.2), Float32Array.from({ length: n }, () => 0.02 * r())], { sampleRate: sr })
  let x = [tones([300, 2500], 0.1), tones([310, 2400], 0.08)]
  let a = audio.from(x, { sampleRate: sr }).master(ref, { ceiling: -2 })
  is(names(a), group(['match', 'normalize']), 'its two edits at once, a group')
  ok(a.then === undefined, 'nothing to wait for')
  ok(a.edits[1][1].midside === true && a.edits[1][1].source === ref && a.edits[2][1].target === ref && a.edits[2][1].ceiling === -2, 'their options: the reference, mid and side, the ceiling')
  let p = await audio.from(x, { sampleRate: sr }).plan('master', ref, { ceiling: -2 })
  is(p.code, ".group('master', a => a.match(ref, { midside: true }).normalize(ref, { ceiling: -2 }))", 'its plan, a sound with no file written ref')
  let hand = await audio.from(x, { sampleRate: sr }).match(ref, { midside: true }).normalize(ref, { ceiling: -2 }).read()
  ok(same(await a.read(), hand), 'the two calls by hand: the same samples')
})

test('group: a callback\'s edits between two markers that change nothing; opened and closed by hand, the same', async () => {
  let x = [tones([300, 2500], 0.1)], a = audio.from(x, { sampleRate: sr }).gain(-1).group('tone', a => a.highpass(80).gain(-3)).fade(0.1)
  is(a.edits, [['gain', { value: -1 }], ['group', { name: 'tone' }], ['highpass', { freq: 80 }], ['gain', { value: -3 }], ['end', {}], ['fade', a.edits[5][1]]], 'the edit list: its markers round what the callback called')
  ok(a.then === undefined, 'nothing to wait for: its callback ran at the call')
  let b = audio.from(x, { sampleRate: sr }).gain(-1).group('tone').highpass(80).gain(-3).end().fade(0.1)
  is(JSON.parse(JSON.stringify(b.edits)), JSON.parse(JSON.stringify(a.edits)), 'group(name) … end(): the same edits')
  let flat = await audio.from(x, { sampleRate: sr }).gain(-1).highpass(80).gain(-3).fade(0.1).read()
  ok(same(await a.read(), flat) && same(await b.read(), flat), 'the same samples as the edits alone')
  is(names(audio.from(x, { sampleRate: sr }).group(a => a.gain(1))), ['group', 'gain', 'end'], 'a group with no name')
  is(audio.from(x, { sampleRate: sr }).group(a => a.gain(1)).edits[0], ['group', {}], 'its marker bare')
  let err = (() => { try { audio.from(x, { sampleRate: sr }).gain(1).end() } catch (e) { return e.message } })()
  ok(/^end: no group is open/.test(err), err)
  // a document holds it as it holds its edits; replayed, the same
  let doc = JSON.parse(JSON.stringify(a)), c = audio.from(x, { sampleRate: sr })
  for (let e of doc.edits) c.run(e)
  ok(same(await c.read(), flat), 'its document replayed: the same samples')
})

test('group: undone as one step, a group within a group with it', async () => {
  let x = [tones([440], 0.1)], a = audio.from(x, { sampleRate: sr }).gain(-1).group('outer', a => a.gain(-2).group('inner', a => a.gain(-3))).gain(-4)
  is(names(a), ['gain', 'group', 'gain', 'group', 'gain', 'end', 'end', 'gain'], 'nested: each its own markers')
  is(a.undo(), ['gain', { value: -4 }], 'an edit: itself')
  is(a.undo().map(e => e[0]), ['group', 'gain', 'group', 'gain', 'end', 'end'], 'a group: all of it, what is in it too')
  is(names(a), ['gain'], 'the edits before it left')
  let b = audio.from(x, { sampleRate: sr }).group('open').gain(1)
  is([b.undo(), b.undo()], [['gain', { value: 1 }], ['group', { name: 'open' }]], 'one not closed: edit by edit')
})

test('group: a callback that measures lands once the sound is there, on the sound the edits before it leave', async () => {
  let x = [tones([440], 0.25)], seen = []
  let a = audio.from(x, { sampleRate: sr }).gain(-6).group('level', async a => { let peak = await a.stat('db'); seen.push(peak); a.gain(-20 - peak) }).gain(1)
  is(names(a), ['gain', 'group', 'gain'], 'before: the group alone in its place, its callback still to run')
  ok(typeof a.then === 'function', 'awaitable while it waits')
  let said = []
  a.on('plan', p => said.push(p))
  await a
  is(names(a), ['gain', 'group', 'gain', 'end', 'gain'], 'after: what it called, between its markers')
  ok(a.then === undefined, 'no longer thenable')
  ok(Math.abs(seen[0] - (20 * Math.log10(0.25) - 6)) < 0.01, `it measured the sound after gain(-6): ${seen[0].toFixed(2)} dBFS`)
  is(seen.length, 1, 'its callback ran once')
  ok(Math.abs(await a.stat('db') - (-20 + 1)) < 0.01, `${(await a.stat('db')).toFixed(2)} dBFS: -20 by its gain, then the 1 dB after it`)
  is(said.map(p => [p.op, p.stages.map(s => s.op), p.code]), [['group', ['gain'], `.group('level', a => a${said[0].stages[0].call})`]], "'plan' said once: its stages, its code")
  // read, not awaited: it lands the same; an edit made before it meanwhile, planned again on the sound as it is
  let b = audio.from(x, { sampleRate: sr }).group('level', async a => { a.gain(-20 - await a.stat('db')) })
  ok(Math.abs((await b.read())[0].reduce((m, v) => Math.max(m, Math.abs(v)), 0) - 0.1) < 1e-3, 'read: landed first, the peak at -20 dBFS')
  let c = audio.from(x, { sampleRate: sr }).group('level', async a => { a.gain(-20 - await a.stat('db')) })
  c.edits.unshift(['gain', { value: -6 }]); c.version++
  ok(Math.abs(await c.stat('db') + 20) < 0.01, `an edit put before it meanwhile: planned again, ${(await c.stat('db')).toFixed(2)} dBFS`)
  // a failure in it is its edit's
  let d = audio.from(x, { sampleRate: sr }).gain(-1).group('bad', async () => { throw new Error('no plan') })
  let e = await d.read().then(() => null, e => e)
  is([e?.message, e?.edit], ['no plan', 1], 'a callback that fails: said of its edit')
})

test('group: a recipe called in a callback lands in the group; a copy of a sound whose group waits lands it too', async () => {
  let x = [await track(29)], a = audio.from(x, { sampleRate: sr }).group('finish', a => a.highpass(30).deslop())
  is(names(a), ['group', 'highpass', 'deslop', 'end'], 'before: the recipe waits in the group')
  let p = await audio.from(x, { sampleRate: sr }).highpass(30).plan('deslop')
  await a
  is(names(a), ['group', 'highpass', ...group(p.stages.map(s => s.op)), 'end'], 'after: its own group within the group')
  let b = audio.from(x, { sampleRate: sr }).group('level', async a => { a.gain(-20 - await a.stat('db')) }), c = b.clone()
  ok(typeof c.then === 'function', 'the copy waits as the sound does')
  await c
  is([names(c), names(b)], [['group', 'gain', 'end'], ['group']], 'the copy landed, the sound it was copied from as it was')
  // a document made before it lands cannot hold a callback: left out, said (toJSON's warning)
  let warned = [], warn = console.warn
  console.warn = m => warned.push(m)
  try { is(JSON.parse(JSON.stringify(b)).edits, [], 'its document before it lands: the callback left out') } finally { console.warn = warn }
  ok(/toJSON leaves out 1 edit holding a function/.test(warned[0]), warned[0])
})

// as test/plugin-denoise.js hides @audio/neural-denoise: chain's own denoiser takes a bed
const classical = async fn => {
  let orig = audio.import
  audio.import = spec => spec.startsWith('@audio/neural-denoise') ? Promise.reject(new Error(`Cannot find package '${spec}'`)) : orig(spec)
  try { return await fn() } finally { audio.import = orig }
}

test('recipe: enhance lands as a group of chain\'s stages, this library\'s ops where it has them, and renders what chain renders', { timeout: 120000 }, async () => {
  // lena, a voice with a bed under it, 4 s: chain.apply() renders its recipe as enhance() did before it was a recipe here
  let x = [new Float32Array(raw).subarray(0, 4 * 44100)], fs = 44100, chain = await audio.import(audio.plugins.chain)
  let a = audio.from(x, { sampleRate: fs }).enhance('music'), p = await audio.from(x, { sampleRate: fs }).plan('enhance', 'music')
  await a
  ok(!names(a).includes('enhance'), `no enhance among its edits: ${names(a).join(' ')}`)
  is(names(a), group(p.stages.map(s => s.op)), 'its plan\'s stages, a group')
  ok(names(a).includes('highpass') && names(a).includes('gain'), 'chain\'s hpf and gain as highpass and gain')
  for (let s of p.stages) ok(s.why, `${s.call.slice(0, 60)}: ${s.why.slice(0, 60)}`)
  ok(p.evidence && Number.isFinite(p.evidence.lufs), `its evidence, chain's measurements: ${p.evidence.lufs.toFixed(1)} LUFS`)
  // as music every stage is one whose op runs as chain runs it: the same samples
  let want = chain.apply(x, p.recipe, { fs }), got = await a.read()
  ok(same(got, want), `music: chain.apply() of its recipe, ${most(got, want)} at most apart`)
  // as speech without the neural package the bed goes to OM-LSA: omlsa() streams by blocks where chain runs it whole,
  // its sums in another order: within a float's rounding, but in its last frame (1024 samples at 44.1 kHz), where in one
  // chain of edits the highpass's ring past the end reaches its lookahead, and chain's stage-by-stage run has silence
  await classical(async () => {
    let q = await audio.from(x, { sampleRate: fs }).plan('enhance')
    ok(q.stages.some(s => s.op === 'omlsa') && q.stages.some(s => s.op === 'stage'), `speech: ${q.stages.map(s => s.op).join(' ')}`)
    let y = await audio.from(x, { sampleRate: fs }).enhance().read(), z = chain.apply(x, q.recipe, { fs }), N = 1024
    let head = most(y.map(c => c.subarray(0, -N)), z.map(c => c.subarray(0, -N))), last = most(y.map(c => c.subarray(-N)), z.map(c => c.subarray(-N)))
    ok(head < 1e-6 && last < 0.01, `speech: chain.apply() of its recipe, ${head.toExponential(1)} apart but in its last frame, ${last.toExponential(1)} there`)
    let { render } = await import('../fn/enhance.js')
    ok(same((await render(x, { sampleRate: fs })).channels, y), 'render(): what the op renders, the same samples')
  })
})

test('recipe: stage() runs one of chain\'s stages as chain does; a name it has no stage for is refused at the call', async () => {
  let x = [tones([100, 1000, 6000], 0.1)], chain = await audio.import(audio.plugins.chain)
  let correction = Array.from({ length: 1025 }, (_, k) => k > 100 && k < 400 ? -3 : 0)
  let got = await audio.from(x, { sampleRate: sr }).stage('eq', { correction, taps: 511 }).read()
  ok(same(got, chain.apply(x, { stages: [{ name: 'eq', params: { correction, taps: 511 } }] }, { fs: sr })), 'eq: chain\'s FIR, the same samples')
  let err = (() => { try { audio.from(x, { sampleRate: sr }).stage('hpf', { fc: 40 }) } catch (e) { return e.message } })()
  ok(/^stage: name is eq, multiband, width/.test(err), err)
})

test('recipe: undo takes back its group whole; a document before it lands replays the recipe, after it its group', async () => {
  let x = [await track(17)], a = audio.from(x, { sampleRate: sr }).gain(-1).deslop()
  let doc = JSON.parse(JSON.stringify(a))
  is(doc.edits.map(e => e[0]), ['gain', 'deslop'], 'before: the call')
  await a
  let held = names(a), later = JSON.parse(JSON.stringify(a))
  is(later.edits.map(e => e[0]), held, 'after: the group, its markers and its stages')
  let whole = await a.read()
  is(a.undo().map(e => e[0]), held.slice(1), 'undo: the group whole, one step; what it took back, its edits')
  is(names(a), ['gain'], 'back to the edits before it')
  // a document holds a sound by its file: the samples' own sound restored with the same edits instead
  const restore = d => { let b = audio.from(x, { sampleRate: sr }); for (let e of d.edits) b.run(e); return b }
  ok(same(await restore(doc).read(), whole), 'the call replayed: planned again, the same samples')
  ok(same(await restore(later).read(), whole), 'the group replayed: the same samples')
  let b = audio.from(x, { sampleRate: sr }).deslop()
  b.undo()
  await b
  is(names(b), [], 'taken back before it landed: nothing lands')
})

test('recipe: its range and channels are each stage\'s, and its plan measures what they pick', async () => {
  let t = await track(19), quiet = t.map(v => v * 0.5), a = audio.from([t, quiet], { sampleRate: sr }).deslop({ channel: 1 })
  await a
  ok(a.edits.slice(1, -1).every(([, o]) => o.channel === 1), `every stage on channel 1: ${JSON.stringify(a.edits.map(([k, o]) => [k, o.channel]))}`)
  let [l, r] = await a.read(), p = await audio.from([quiet], { sampleRate: sr }).plan('deslop')
  ok(l.every((v, i) => v === t[i]), 'channel 0 as it came')
  ok(same([r], await byHand([quiet], sr, p.stages)), 'channel 1: planned and run on it alone')
  let q = await audio.from([t], { sampleRate: sr }).plan('deslop', { at: 1, duration: 1 })
  ok(q.stages.every(s => s.args.at(-1).at === 1 && s.args.at(-1).duration === 1), `a range on each: ${q.code}`)
})

test('recipe: a plan that fails is the recipe\'s edit\'s; an empty sound lands nothing', async () => {
  let a = audio.from([await track()], { sampleRate: sr }).gain(-1).deslop({ intensity: 3 })
  let e = await a.read().then(() => null, e => e)
  ok(/^deslop: intensity is 0 to 2, not 3/.test(e?.message), e?.message)
  is([e?.op, e?.edit], ['deslop', 1], 'said of its edit')
  let b = audio.from([new Float32Array(0)], { sampleRate: sr }).deslop()
  await b
  is([names(b), b.length], [[], 0], 'empty: nothing to plan')
})

// match() fits its EQ under the sound's own Nyquist: a take at a lower rate than its reference (22.05 kHz to 44.1 kHz)
// came out NaN over half its samples, its peak infinite, a band fitted over 11 kHz being no filter at that rate
test('master: a sound at a lower rate than its reference renders finite', async () => {
  let lo = 22050, len = lo * 3, r = rng(3), r2 = rng(5)
  let take = audio.from([Float32Array.from({ length: len }, (_, i) => 0.2 * Math.sin(2 * Math.PI * 220 * i / lo) + 0.05 * r())], { sampleRate: lo })
  let ref = audio.from([Float32Array.from({ length: 44100 * 3 }, () => 0.3 * r2())], { sampleRate: 44100 })
  let [out] = await take.master(ref).read()
  ok(out.every(Number.isFinite), 'every sample finite')
  ok(Math.max(...out.map(Math.abs)) <= 1.001, 'under full scale')
})

test('recipe: one of your own, by name: its values by position, measured or not', async () => {
  let seen = null
  audio.recipe('level-test', (pcm, rate, { target = -16 }) => (seen = [pcm.length, pcm[0].length, rate], {
    stages: [{ op: 'highpass', args: [80], why: 'rumble out first' }, { op: 'normalize', args: [target, 'lufs'], why: `${target} LUFS` }]
  }), { params: ['target'] })
  audio.recipe('pair-test', ({ value = 1 }) => ({ stages: [{ op: 'gain', args: [value] }, { op: 'gain', args: [-value] }] }), { params: ['value'], measures: false })
  try {
    let x = [tones([440], 0.1)], a = audio.from(x, { sampleRate: sr }).levelTest(-18)
    await a
    is(a.edits, [['group', { name: 'level-test' }], ['highpass', { freq: 80 }], ['normalize', { target: -18, mode: 'lufs' }], ['end', {}]], 'its stages, as their calls make them, in its group')
    is(seen, [1, n, sr], 'planned on the sound before it')
    ok(Math.abs(await a.stat('loudness') + 18) < 0.05, `${(await a.stat('loudness')).toFixed(2)} LUFS`)
    let b = audio.from(x, { sampleRate: sr }).pairTest(6)
    is(b.edits, [['group', { name: 'pair-test' }], ['gain', { value: 6 }], ['gain', { value: -6 }], ['end', {}]], 'measures nothing: landed at the call')
  } finally { delete audio.op()['level-test']; delete audio.op()['pair-test'] }
})

test('recipe: the CLI prints a plan as calls, nothing saved; its --json edits, read back by --edits, render as the recipe', { timeout: 120000 }, async () => {
  let dir = mkdtempSync(join(tmpdir(), 'recipe-cli-')), cli = new URL('../bin/cli.js', import.meta.url).pathname
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', cwd: dir })
  try {
    let x = [await track(23)], file = join(dir, 'track.wav')
    await audio.from(x, { sampleRate: sr }).save(file)
    let p = await (await audio(file)).plan('deslop'), out = run('track.wav', 'plan', 'deslop')
    is(out.status, 0, out.stderr)
    for (let s of p.stages) ok(out.stdout.includes(s.call) && out.stdout.includes(s.why), `prints ${s.call}`)
    let json = run('track.wav', 'plan', 'deslop', '--json')
    let plan = JSON.parse(json.stdout)
    is(plan.code, p.code, '--json: the plan')
    writeFileSync(join(dir, 'plan.json'), json.stdout)
    let viaMacro = run('track.wav', '--edits', 'plan.json', 'save', 'a.wav'), viaOp = run('track.wav', 'deslop', 'save', 'b.wav')
    is([viaMacro.status, viaOp.status], [0, 0], viaMacro.stderr + viaOp.stderr)
    ok(same(await (await audio(join(dir, 'a.wav'))).read(), await (await audio(join(dir, 'b.wav'))).read()), '--edits plan.json and deslop: the same file')
    let bad = run('track.wav', 'plan', 'gain')
    ok(bad.status === 1 && /plan: which recipe\? (enhance|deslop|master)/.test(bad.stderr), bad.stderr.trim())
    is(plan.edits.map(e => e.op), group(p.stages.map(s => s.op)), '--json: its edits the group, its markers with them')
    // the group's own words: group NAME … end, the same file as the edits without them
    let grouped = run('track.wav', 'group', 'tone', 'highpass', '80', 'gain', '-3', 'end', 'save', 'g.wav'), flat = run('track.wav', 'highpass', '80', 'gain', '-3', 'save', 'f.wav')
    is([grouped.status, flat.status], [0, 0], grouped.stderr + flat.stderr)
    ok(same(await (await audio(join(dir, 'g.wav'))).read(), await (await audio(join(dir, 'f.wav'))).read()), 'group tone … end: the same file as the edits alone')
    let stray = run('track.wav', 'gain', '-3', 'end', 'save', 's.wav')
    ok(stray.status === 1 && /end: no group is open/.test(stray.stderr), stray.stderr.trim())
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
