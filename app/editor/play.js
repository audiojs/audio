import { HOLD, SLOP } from '../view.js'
import player from '../player.js'
import { mark as drawMark, sways, PACE } from '../../logo/mark.js'
import { levels, cycle, trace } from '../meters.js'
import { chain, steps, rollback, prepare } from '../code.js'
import { root, EMBED, PLAY_STOPS, SPEEDS, SHUTTLE } from './config.js'
import { state, eng, v, ed, pl, output, assign } from './context.js'
import { stamp, note } from './format.js'
import { meter, live, chordAt } from './readouts.js'
import { recorder, stopRecording } from './recording.js'
import { working, schedule } from './run.js'
import { docs, docOf, badges } from './tabs.js'
import { laneIndex } from './tracks.js'

// Playing: each tab's player, Play and its shuttle, the playhead followed, the speed, the loop, before and after,
// the caret scrubbed, and the mark in the bar that moves with what sounds

// Each tab plays on its own, as a browser's tabs do: one left as it plays plays on, heard with the one shown, its speaker
// on its tab muting it (toggleTabMute). `pl`, the shown tab's player (switchTab), each tab's made as it is first shown
export const playerOf = doc => doc.player ??= player({ onend: () => ended(doc) })
// the frame that draws the playhead (chase)
export let ticker = 0
// the caret is where playback ends, as it is where it pauses; a tab not shown, its speaker goes
function ended(doc) {
  if (doc.player !== pl) return sway()
  state.playing = false; state.speed = pl.rate = 1; v.playhead = null; v.setCursor(pl.time); state.time = stamp(v.cursor); sway()
}
// The mark in the bar, drawn live (logo/mark.js): at rest it holds the logo's pose. Playing or recording, the logo's own
// wave runs through its window 2.5 times a second, a loop the compositor steps through (motion.js loop), so the page's
// thread is the playhead's and the take's alone; scrubbing, one cycle of the moment under the caret, turned by the
// caret's travel (2.5 turns for a second of it). The tab's icon shows the same, in a hidden tab too. Plain: nothing
// fades or blends, and what it shows next it shows at once.
let logoMark
const heard = trace()
// Its cycles across the window follow the pitch it draws, smoothly: one at 100 Hz and below, a cycle and three quarters
// more for each octave up, at most three and a half
const cyclesOf = hz => hz ? Math.min(3.5, Math.max(1, 1 + .75 * Math.log2(hz / 100))) : 1
// Heard RMS to the wave's height: half of it at −48 dBFS and below, all of it at full scale. The mark only says that
// something sounds, so it is never flat; a silence is the faint axis alone, its wave nothing.
const swell = rms => { const loud = 1 + 20 * Math.log10(rms + 1e-9) / 48; return .5 + .5 * (loud > 0 ? Math.min(1, loud) : 0) }
const still = matchMedia('(prefers-reduced-motion: reduce)')
// The caret under a scrub, and the RMS of what it hears there (the 50 ms around it): the output, or a track's lane
let scrubbed = null
const beneath = () => { const w = output && pl.heard(scrubbed), i = w && Math.round(scrubbed * output.sampleRate) - w.from; return w ? Math.max(0, ...levels(w.x, i - 1200, i + 1200).map(l => l.rms)) : 0 }
// while the engine works it turns gently, the same whether a file arrives or an output renders, no smaller or paler
// (the moves themselves, ../logo/mark.js sways; scrubbing, the moment under the caret, as only this page hears it).
// Embedded, the page around it told each, and each turn of a scrub, for a mark of its own to move with it (embed.js)
const tell = EMBED && parent !== window ? message => parent.postMessage({ audio: 'mark', ...message }, '*') : () => {}
let swaying = ''
export function sway() {
  const mode = still.matches ? 'rest' : scrubbed != null && output?.duration ? 'scrub' : recorder && !state.recording?.pending ? 'record' : docs.some(d => d.player?.playing) ? 'play' : working() ? 'work' : 'rest'
  badges()
  if (mode === swaying) return
  swaying = mode
  heard.hz = 0
  logoMark?.set(mode !== 'scrub' ? sways[mode] : { ...sways.scrub, signal: () => { const w = output && pl.heard(scrubbed); if (w) cycle(w.x, scrubbed * output.sampleRate - w.from, output.sampleRate, heard, .5); return heard.wave }, cycles: () => cyclesOf(heard.hz), amplitude: () => swell(beneath()) })
  tell({ mode })
}
// Before and after, one comparison wherever it is asked (B; Transport › Hear it before the edits; Before, in the bar or,
// with the edits laid as the chain, at the row's right end; the agent's play): pressed, the sound before the edits, the
// chain rolled back to its source (run.js evaluate, saying nothing), in the picture and in what plays, played at the
// edits' loudness (BS.1770, through gain: matched), so what is heard is what the edits did, not that one is louder; the
// script and the history untouched; playing, on from where it was, the other taking over as it comes (run.js settle).
// Pressed again, after; the script changed meanwhile (an edit made, bypassed or set, another sound, another tab), after
// again (editor.js onchange). None for a sound with no edit on, nor with tracks. Its source: the chain's calls before its
// first edit (a generated sound's own maker, audio.from(…), kept)
let was = null
export const comparable = (out = output) => !!out?.duration && !out.tracks && steps(ed.code).some(s => s.on)
const backOf = code => (chain(code)?.calls.length ?? 0) - steps(code).filter(s => s.on).length
export function toggleAB() {
  beforeGhost(false)
  if (state.ab) return after()
  if (!comparable()) return state.hasOutput && note('No edits to hear it before.')
  was = { code: ed.code, back: backOf(ed.code), loudness: output.stats?.loudness }
  state.ab = true
  assign({ viewing: viewed() })
  schedule(0)
}
export function after(code) {
  if (!state.ab || code === was.code) return
  was = null
  state.ab = false
  state.abGain = 0
  assign({ viewing: viewed() })
  schedule(0)
  if (code == null) note('Hearing the output, after the edits')
}
// What the picture shows of the chain, a step's view let go (menus.js stepHint): before the edits while compared, else
// all of it
export const viewed = () => state.ab ? { delta: null, back: was.back, quiet: true } : { delta: null, back: null }
// The gain the sound before the edits plays at, dB (the edits' loudness less its own, 0 where either is silence); null
// for any other output. Said once it is heard
export function matched(out) {
  if (!state.ab || !out || out.code !== rollback(was.code, was.back)) return null
  const a = was.loudness, b = out.stats?.loudness, gain = Number.isFinite(a) && Number.isFinite(b) ? a - b : 0
  if (state.abGain !== gain || !state.notice.startsWith('Hearing before')) note(`Hearing before the edits, level-matched (${gain >= 0 ? '+' : '−'}${Math.abs(gain).toFixed(1)}dB). B for after`)
  state.abGain = gain
  return gain
}
// The sound before the edits as a ghost over the picture while Before is pointed at or focused, there being edits and
// it not pressed: the outline of its waveform, a line along each column's peaks over and under, nothing filled, in the
// guides' ink (the accent, as an edit lit in the list draws what it would do), each channel in its lane at the
// picture's scale, over the present one; a trial, all of it off by GHOST (false: none, nothing asked). Asked of the
// engine the first time it is pointed at for that script (the chain rolled back, baked: worker.js bake) and kept for it;
// drawn on a canvas of its own over the picture that takes no press, so it never holds the picture up; gone as the
// pointer leaves. Where it could not be drawn true, none: a spectrogram or notes, levels in dB, a long sound held as its
// peaks, tracks, and edits that change the length (a stretch, a cut), the sound before having another timeline
const GHOST = true
let baked = null, hover = false
export async function beforeGhost(on) {
  hover = on
  const canvas = root.querySelector('.before-ghost'), code = ed.code
  if (!GHOST || !canvas) return
  if (!on || state.ab || !comparable() || state.display !== 'wave' || state.levels !== 'linear' || output?.long) return void (canvas.hidden = true)
  const run = rollback(code, backOf(code))
  if (baked?.run !== run) baked = { run, sound: eng.bake(prepare(run)) }
  const sound = await baked.sound
  if (!hover || ed.code !== code || state.ab || !sound?.channels?.length || Math.abs(sound.channels[0].length / sound.sampleRate - output.duration) > .001) return
  outline(canvas, sound)
}
function outline(canvas, { channels, sampleRate }) {
  const f = v.frame, row = state.layout?.rows?.[0], plot = root.querySelector('.plot')
  if (!f || !row || !plot) return
  const dpr = devicePixelRatio || 1, W = plot.clientWidth, H = plot.clientHeight, gutter = parseFloat(getComputedStyle(root.querySelector('.panes')).getPropertyValue('--axis')) || 0
  const w = W - gutter, [a, b] = f.range, [lo, hi] = f.levels, one = state.wave.lanes === 'one', n = one ? 1 : channels.length, GAP = 2, lh = (row.h - GAP * (n - 1)) / n
  canvas.width = Math.round(W * dpr), canvas.height = Math.round(H * dpr)
  const c = canvas.getContext('2d'), ink = getComputedStyle(root).getPropertyValue('--color-screen-accent').trim()
  c.scale(dpr, dpr)
  c.strokeStyle = ink, c.lineWidth = 1, c.globalAlpha = .85
  for (let k = 0; k < n; k++) {
    const top = row.y + k * (lh + GAP), y = s => top + (hi - Math.max(lo, Math.min(hi, s))) / (hi - lo) * lh, ups = [], downs = []
    for (let x = 0; x < w; x++) {
      const i0 = Math.floor((a + (b - a) * x / w) * sampleRate), i1 = Math.max(i0 + 1, Math.floor((a + (b - a) * (x + 1) / w) * sampleRate))
      let peak = -Infinity, dip = Infinity
      for (const ch of one ? channels : [channels[k]]) for (let i = Math.max(0, i0), e = Math.min(ch.length, i1); i < e; i++) { if (ch[i] > peak) peak = ch[i]; if (ch[i] < dip) dip = ch[i] }
      if (peak >= dip) ups.push([x + .5, y(peak)]), downs.push([x + .5, y(dip)])
    }
    for (const line of [ups, downs]) {
      if (!line.length) continue
      c.beginPath()
      line.forEach(([x, y], i) => i ? c.lineTo(x, y) : c.moveTo(x, y))
      c.stroke()
    }
  }
  canvas.hidden = false
}
export function toggleLoop() { state.loop = !state.loop; pl.loop = state.loop }
// Transport
// What plays: the selection, looped or not, a band of it alone; else all of it, looped or not, from the caret (from the
// start once the caret is at the end)
// what Play plays: several boxes, each its band over its time, from the first to the last; a selection (a band of it),
// from the caret if it is inside it, as where playback paused there; else from the caret on
export const plays = (at = v.cursor) => v.boxes.length > 1 ? { from: v.boxes[0][0], to: Math.max(...v.boxes.map(b => b[1])), loop: state.loop, boxes: v.boxes }
  : v.selection ? { from: v.selection[0], to: v.selection[1], loop: state.loop, band: v.band, start: at > v.selection[0] && at < v.selection[1] ? at : v.selection[0] }
  : { from: 0, loop: state.loop, start: at >= v.duration ? 0 : at }
// A head drawn as it runs, from a clock that comes in steps: the device's as it plays, the samples come as it records.
// Read at the frame's own time, not when its callback runs, which a busy page makes later by a few ms now and then.
// The steps: Chrome's device clock a fraction of a ms off where the last ran on to, Firefox's and Safari's moved by the
// audio callbacks, the microphone's blocks by theirs, standing between. Drawn toward the clock by a time constant, the
// head took each step for a change of speed, a tenth and more faster, then slower, several times a second. So it runs
// on by the frames' own time at the speed, as a video's frames follow its sound, the speed trimmed by its lead on the
// clock over LOCK, never by more than TRIM: a step's few ms trim it by a hundredth, nothing the eye takes for a change
// of speed, and a lead that stays is caught up in about a second. A clock ahead by more than JUMP (a seek, a loop come
// round) is taken at once, as is one gone back (the caret put back); one standing behind by as much (starved) is waited
// for, never run further past, as one not yet moved (the device starting) is.
// follow(clock, frame time, speed) → where the head is drawn; follow.speed, how fast it goes from there (0 standing)
const LOCK = .5, TRIM = .1, JUMP = .05
export function follower() {
  let clock = null, shown = null, then = 0, moved = false
  const follow = (c, now, r) => {
    const heard = c - (performance.now() - now) / 1000 * r
    let t = heard, k = 1
    if (clock != null && c >= clock) {
      const dt = (now - then) / 1000, run = shown + dt * r, lead = heard - run
      k = !moved || lead < -JUMP ? 0 : lead >= JUMP ? 1 : 1 + Math.max(-TRIM, Math.min(TRIM, lead / LOCK))
      t = !moved ? Math.max(shown, heard) : lead >= JUMP ? heard : lead < -JUMP ? shown : run + dt * r * (k - 1)
    }
    moved ||= clock != null && c > clock
    clock = c; shown = t; then = now
    follow.speed = moved ? r * k : 0
    return t
  }
  return follow
}
// Play answers the press, as a transport key does, not the release; a key or a script clicking it (detail 0) still works.
// Held and dragged across, it searches (SHUTTLE): a line over it, the pointer hidden, a tenth of 1× each 4 px from the
// speed it plays at, a step taken only three quarters of the way to the next, so a hand resting between two holds one;
// let go forward, it plays on at that speed, at 0 or back it stops there. Held still for HOLD (within SLOP), as the
// picture's caret is, the line shows, to be seen or dragged. So a press while it plays pauses at its release, unless it
// was dragged or held, the caret where the playhead got to, as a key's pause leaves it.
export function playPress(event) {
  if (event.button !== 0) return
  // (a take recording, where the bar names no Record, Play its stop: config.js PLAY_STOPS)
  if (state.recording) return PLAY_STOPS && stopRecording()
  const button = event.currentTarget, x0 = event.clientX, was = rolling(), step = SHUTTLE.px / 10
  let moved = false, shown = false, at = state.speed * 10, back = null
  if (!was) togglePlay()
  button.setPointerCapture?.(event.pointerId)
  // the line where it starts, the speed there over Play, within the window
  const show = () => {
    if (shown) return
    shown = true
    const r = button.getBoundingClientRect()
    state.speedAxis = { left: Math.max(8, Math.min(innerWidth - SHUTTLE.span - 36, r.left + r.width / 2 - 14 - SHUTTLE.at(state.speed) * SHUTTLE.span)), top: r.top, span: SHUTTLE.span }
    root.classList.add('shuttling')
  }
  const held = setTimeout(show, HOLD)
  // at 0 and back, the deck stops and the scrub voice hears the moments the line passes, the playhead with them, each
  // frame as far as the speed goes in it; forward again, or let go, the deck plays on from there
  const rewind = () => {
    let then = performance.now(), t = v.playhead ?? pl.time
    const frame = now => {
      t = Math.max(0, Math.min(v.duration, t + state.shuttle * (now - then) / 1000))
      then = now
      onscrub(t)
      v.speed = t > 0 && t < v.duration ? state.shuttle : 0
      v.playhead = t; state.time = stamp(t); state.played = t / (v.duration || 1)
      back.id = requestAnimationFrame(frame)
    }
    back = { id: requestAnimationFrame(frame), at: () => t }
  }
  // the search back stopped: the playhead, its line run back, goes, the caret where it stood (forward again, playing
  // brings the playhead back from there)
  const halt = () => {
    cancelAnimationFrame(back.id)
    const t = back.at()
    back = null
    resume = false
    onscrub(null)
    v.playhead = null
    v.setCursor(t)
  }
  const forward = () => { halt(); togglePlay() }
  const move = e => {
    const dx = e.clientX - x0
    if (!moved && !shown && Math.abs(dx) < SLOP) return
    moved = true
    show()
    const to = Math.max(SHUTTLE.min * 10, Math.min(SHUTTLE.max * 10, state.speed * 10 + dx / step))
    if (Math.abs(to - at) < .75) return
    at = Math.round(to)
    const r = state.shuttle = at / 10
    if (r > 0) { pl.rate = r; if (back) forward() }
    else if (!back) rewind()
  }
  const up = () => {
    for (const [type, f] of on) button.removeEventListener(type, f)
    clearTimeout(held)
    state.speedAxis = null
    root.classList.remove('shuttling')
    if (back) { halt(); state.speed = pl.rate = 1 }
    else if (moved) state.speed = pl.rate
    state.shuttle = null
    if (!shown && was) togglePlay()
  }
  const on = [['pointermove', move], ['pointerup', up], ['pointercancel', up]]
  for (const [type, f] of on) button.addEventListener(type, f)
}
// The clock's time held and dragged across moves the caret from where it stands (the playhead, playing), as Play held
// and dragged moves the speed (playPress): past SCRUB px (the scrub's arrows under the pointer till then: editor.css; a
// press let go short of it scrubs nothing), a quarter of the picture's own pace (what a pixel of it spans,
// over four), so finer than a drag on the picture, the pointer locked meanwhile as a level dragged on the picture locks
// it (view/pointer.js), its moves added up, so the drag goes on past the window's edge as far as the sound does, the
// pointer back where it was pressed once let go; the moment under the caret sounds as a scrub does (onscrub), playback
// paused for it and on again from the caret once let go, the caret brought into sight. The caret stays the one the keys
// act on, active: the press takes no keys from the picture (its mousedown's own), and the drag gives them to it. A press
// that does not move is a click (the caret brought into sight, bringTime)
const SCRUB = 10
export function timePress(event) {
  if (event.button !== 0 || !event.isPrimary || !v?.duration || state.recording) return
  const el = event.currentTarget, x0 = event.clientX, id = event.pointerId, t0 = pl.playing ? v.playhead ?? pl.time : v.cursor
  const [a, b] = v.frame?.range ?? [0, v.duration], k = (b - a) / (root.querySelector('.plot')?.clientWidth || 1) / 4
  let moved = false, locked = false, dx = 0
  el.addEventListener('mousedown', e => e.preventDefault(), { once: true })
  el.setPointerCapture?.(id)
  // held, the scrub's arrows (editor.css .clock .time[data-held]); pointed at, a hand
  el.toggleAttribute('data-held', true)
  const move = e => {
    if (e.pointerId !== id) return
    dx = locked && document.pointerLockElement === el ? dx + e.movementX : e.clientX - x0
    if (!moved && Math.abs(dx) < SCRUB) return
    if (!moved) {
      moved = true
      root.classList.add('timing')
      root.querySelector('.plot')?.focus({ preventScroll: true })
      locked = !!el.requestPointerLock
      if (locked) Promise.resolve(el.requestPointerLock()).catch(() => { locked = false })
    }
    const t = Math.max(0, Math.min(v.duration, t0 + dx * k))
    onscrub(t)
    v.setCursor(t)
  }
  const up = e => {
    if (e.pointerId !== id) return
    el.removeAttribute('data-held')
    for (const [type, f] of on) el.removeEventListener(type, f)
    if (locked && document.pointerLockElement === el) document.exitPointerLock()
    if (!moved) return
    root.classList.remove('timing')
    // (the click the drag ends with is the drag's)
    const stop = c => { c.preventDefault(); c.stopImmediatePropagation() }
    addEventListener('click', stop, { capture: true, once: true })
    setTimeout(() => removeEventListener('click', stop, true))
    onscrub(null)
    v.bring()
  }
  const on = [['pointermove', move], ['pointerup', up], ['pointercancel', up]]
  for (const [type, f] of on) el.addEventListener(type, f)
}
// The speed of this playback, 0.5× to 3×, the pitch kept
export function setSpeed(r) { state.speed = pl.rate = SPEEDS.range(r) }
export function playClick(event) { if (!event.detail) state.recording ? PLAY_STOPS && stopRecording() : togglePlay() }
// A start under way, the shown tab's: the device opening, the output made ready, till the first sound. Play says Pause
// from the press, so a press meanwhile pauses, as one once it sounds does (it took the press for another start, and played)
let starting = null
// playing, or starting to: what Play pressed now pauses
export const rolling = () => pl.playing || starting?.p === pl
// Playing and recording are one or the other: while it records, Play is off (Space stops the recording)
export async function togglePlay() {
  if (!(state.whole || state.arriving) || state.recording) return
  // paused, the caret where the playhead line is, what was last heard: the line becomes it, nothing jumps
  if (rolling()) {
    starting = null
    const t = v.playhead ?? pl.time
    pl.pause()
    cancelAnimationFrame(ticker)
    state.playing = false
    state.speed = pl.rate = 1
    v.playhead = null
    v.setCursor(t)
    sway()
    return
  }
  state.playing = true
  // The clock follows once the device has started. A band selection plays only its frequencies.
  const p = pl, go = starting = { p }
  await p.play(plays())
  // paused meanwhile, or paused and started again: the state is that press's
  if (starting !== go) return
  starting = null
  if (p !== pl) return
  if (!pl.playing) { state.playing = false; return }
  sway()
  chase()
}
// The playhead where the speakers are at the frame's own time, drawn as it runs (follow): the shown tab's, till it stops
// or another tab shows
export function chase() {
  cancelAnimationFrame(ticker)
  const follow = follower(), p = pl
  live.text = undefined
  const tick = frame => {
    if (!p.playing || p !== pl) return
    const t = follow(p.time, frame ?? performance.now(), p.rate)
    v.speed = follow.speed
    v.playhead = t; state.time = stamp(t); state.played = t / (v.duration || 1); meter(t); chordAt(t)
    ticker = requestAnimationFrame(tick)
  }
  tick()
}
// A tab's speaker pressed: its playback muted, or heard again, as it plays on
export function toggleTabMute(id) {
  const p = docOf(id)?.player
  if (!p) return
  p.muted = !p.muted
  badges()
}
// Scrubbing: the moment under a held or dragged caret, or an edge, sounds; playback pauses for it and plays on from the
// caret, or the selection, when the pointer lets go.
let resume = false
export function onscrub(t, band) {
  if (t != null) {
    if (pl.playing) { resume = true; cancelAnimationFrame(ticker); state.playing = false; v.playhead = null }
    // the mark turns with the caret's travel
    if (scrubbed != null) logoMark?.turn(PACE * (t - scrubbed)), tell({ turn: PACE * (t - scrubbed) })
    scrubbed = t
    sway()
    // with tracks, the one edited alone, as its lane shows it
    return pl.scrub(t, band, laneIndex())
  }
  scrubbed = null
  pl.scrub(null)
  if (resume) { resume = false; togglePlay() }
  sway()
}

export function wire() {
  logoMark = drawMark(root.querySelector('.bar .wordmark'))
}
