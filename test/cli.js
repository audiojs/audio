import test from 'tst'
import { parseValue, parseRange, parseArgs, parseCue, showOpHelp, HELP, progressBar, fmtTime, isOpName, isVerb, isStatName, SOURCE_VERBS, SINK_VERBS, prompt, playerSave, defaultSavePath, opsLabel } from '../bin/cli.js'
import { tone, clickTrack } from './gen.js'
import { EventEmitter } from 'events'
import audio from '../audio.js'
import { spawn } from 'child_process'
import { fileURLToPath } from 'url'
import { writeFileSync, unlinkSync, readFileSync, existsSync, mkdtempSync, rmSync } from 'fs'
import { dirname, join } from 'path'
import { tmpdir } from 'os'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const projectRoot = join(__dirname, '..')
const binPath = join(projectRoot, 'bin', 'cli.js')

let lenaPath, lenaMp3
try {
  let lena = (await import('audio-lena')).default
  lenaPath = fileURLToPath(lena.url('wav'))
  lenaMp3 = fileURLToPath(lena.url('mp3'))
} catch (e) {
  console.warn('audio-lena not available for CLI tests')
}

// ── Argument Parsing ─────────────────────────────────────────────────────

test('parseArgs — chain: source transform sink', t => {
  let r = parseArgs(['in.wav', 'gain', '-3db', 'save', 'out.wav'])
  t.is(r.source, 'in.wav', 'source')
  t.is(r.transforms.length, 1, '1 transform')
  t.is(r.transforms[0].name, 'gain', 'gain transform')
  t.is(r.sink.name, 'save', 'save sink')
  t.is(r.sink.args[0], 'out.wav', 'sink path')
})

test('parseArgs — multiple transforms', t => {
  let r = parseArgs(['in.wav', 'gain', '-3', 'trim', 'normalize', 'save', 'out.wav'])
  t.is(r.transforms.length, 3, '3 transforms')
  t.is(r.transforms[0].name, 'gain')
  t.is(r.transforms[1].name, 'trim')
  t.is(r.transforms[2].name, 'normalize')
})

test('parseArgs: a word among an op\'s enumerated values is its argument, though it names an op', async t => {
  let ops = a => parseArgs(['in.wav', ...a, 'save', 'o.wav']).transforms.map(o => [o.name, o.args, o.opts ?? {}])
  t.is(ops(['vocals', 'remove']), [['vocals', ['remove'], {}]], 'vocals remove: the mode, not the remove op (was: an empty file)')
  t.is(ops(['vocals', 'isolate', 'normalize']), [['vocals', ['isolate'], {}], ['normalize', [], {}]], 'isolate, a plugin too')
  t.is(ops(['filter', 'highpass', '80hz']), [['filter', ['highpass', 80], {}]], 'filter TYPE')
  t.is(ops(['filter', 'lowpass', '8khz', 'highpass', '80hz']), [['filter', ['lowpass', 8000], {}], ['highpass', [80], {}]], 'once per parameter: a second starts the next op')
  t.is(ops(['vocals', 'remove', 'remove', '1s..2s'])[1][0], 'remove')
  let loaded = new Set(Object.keys(audio.op()))
  await audio.use('korg35', 'modal')
  try {
    t.is(ops(['korg35', '1khz', 'highpass']), [['korg35', [1000], { type: 'highpass' }]], 'a plugin\'s enum from its manifest, out of turn: by name')
    t.is(ops(['modal', 'plate']), [['modal', [], { model: 'plate' }]])
  } finally { for (let n in audio.op()) if (!loaded.has(n)) delete audio.op()[n] }  // unloaded again: the docs coverage test counts built-ins
})

// A param of one letter by name (deesser, autowah, wah, variable, dyneq and defeedback's Q, dcblocker's R): the help
// lists them and documents name:value, but a name needed two letters, so `deesser Q:3` went by place to the first param
// (deesser's mode). A one-letter name followed by \ or / stays a drive's path
test('parseArgs: a one-letter param by name (deesser Q:3); a drive\'s path stays a path', async t => {
  let op = a => parseArgs(['in.wav', ...a, 'save', 'o.wav']).transforms[0]
  t.is([op(['deesser', 'Q:3']).args, op(['deesser', 'Q:3']).opts], [[], { Q: 3 }], 'deesser Q:3: its Q, nothing by place')
  t.is(op(['dcblocker', 'R:0.995']).opts, { R: 0.995 }, 'dcblocker R:0.995')
  t.is(op(['deesser', '-30', 'Q:2.5', 'frequency:6khz']), { name: 'deesser', args: [-30], offset: null, duration: null, opts: { Q: 2.5, frequency: 6000 } }, 'among values by place and other names')
  for (let path of ['C:\\take.wav', 'C:/take.wav', 'd:\\a\\b.wav']) {
    t.is([op(['mix', path]).args, op(['mix', path]).opts], [[path], undefined], `mix ${path}: a path, by place`)
    t.is(parseArgs(['in.wav', 'save', path]).sink, { name: 'save', args: [path], opts: {} }, `save ${path}: the path`)
  }
  t.is(parseArgs(['C:\\in.wav', 'gain', '-3db']).source, 'C:\\in.wav', 'a source on a drive')
})

test('parseArgs — transform with multiple args', t => {
  let r = parseArgs(['in.wav', 'fade', '1.5s', 'linear'])
  t.is(r.transforms[0].name, 'fade')
  t.is(r.transforms[0].args.length, 1, 'duration in args')
  t.is(r.transforms[0].curve, 'linear', 'curve as option')
})

test('parseArgs — range syntax on transform', t => {
  let r = parseArgs(['in.wav', 'gain', '-3db', '1s..10s'])
  t.is(r.transforms[0].name, 'gain')
  t.is(r.transforms[0].offset, 1, 'offset 1s')
  t.is(r.transforms[0].duration, 9, 'duration 9s')
})

test('parseArgs — split with time args', t => {
  let r = parseArgs(['in.wav', 'split', '30s', '60s', 'save', 'ch-{i}.wav'])
  t.is(r.transforms[0].name, 'split', 'op name')
  t.is(r.transforms[0].args.length, 2, '2 split points')
  t.is(r.transforms[0].args[0], 30, 'first split at 30s')
  t.is(r.transforms[0].args[1], 60, 'second split at 60s')
  t.is(r.sink.args[0], 'ch-{i}.wav', 'template sink')
})

test('parseArgs — split --cue flag', t => {
  let r = parseArgs(['album.wav', 'split', '--cue', 'album.cue', 'save', '{i} - {title}.mp3'])
  t.is(r.transforms[0].name, 'split', 'op name')
  t.is(r.transforms[0].args.length, 0, 'no positional split points')
  t.is(r.cue, 'album.cue', 'cue file captured')
  t.is(r.sink.args[0], '{i} - {title}.mp3', 'template sink')
})

test('parseCue — tracks, titles, INDEX 01 frame math', t => {
  let cue = parseCue(`REM GENRE Rock
PERFORMER "The Band"
TITLE "The Album"
FILE "album.wav" WAVE
  TRACK 01 AUDIO
    TITLE "First Song"
    INDEX 00 00:00:00
    INDEX 01 00:00:00
  TRACK 02 AUDIO
    TITLE "Second/Song"
    PERFORMER "Guest"
    INDEX 01 04:30:45
  TRACK 03 AUDIO
    TITLE "Third Song"
    INDEX 01 102:02:30
`)
  t.is(cue.title, 'The Album', 'disc title')
  t.is(cue.performer, 'The Band', 'disc performer')
  t.is(cue.tracks.length, 3, '3 tracks')
  t.is(cue.tracks[0].at, 0, 'track 1 at 0')
  t.is(cue.tracks[1].at, 4 * 60 + 30 + 45 / 75, 'mm:ss:ff → seconds (75 fps)')
  t.is(cue.tracks[1].performer, 'Guest', 'track performer overrides disc')
  t.is(cue.tracks[2].at, 102 * 60 + 2 + 30 / 75, 'mm > 99 supported')
})

test('CLI — split --cue end-to-end', async t => {
  let dir = mkdtempSync(join(tmpdir(), 'audio-cue-'))
  try {
    // 3s of tone at 8kHz — tracks at 0s, 1s, 2s
    let sr = 8000, n = sr * 3, ch = new Float32Array(n)
    for (let i = 0; i < n; i++) ch[i] = 0.3 * Math.sin(2 * Math.PI * 440 * i / sr)
    let src = join(dir, 'album.wav')
    await audio.from([ch], { sampleRate: sr }).save(src)
    let cuePath = join(dir, 'album.cue')
    writeFileSync(cuePath, `TITLE "Album"
PERFORMER "Artist"
FILE "album.wav" WAVE
  TRACK 01 AUDIO
    TITLE "One"
    INDEX 01 00:00:00
  TRACK 02 AUDIO
    TITLE "Two"
    INDEX 01 00:01:00
  TRACK 03 AUDIO
    TITLE "Three"
    INDEX 01 00:02:00
`)
    let { stderr } = await runCli([src, 'split', '--cue', cuePath, '--force', 'save', join(dir, '{i} - {title}.wav')])
    for (let f of ['1 - One.wav', '2 - Two.wav', '3 - Three.wav']) {
      t.ok(existsSync(join(dir, f)), `${f} written`)
      let part = await audio(join(dir, f))
      t.ok(Math.abs(part.duration - 1) < 0.01, `${f} ≈ 1s (${part.duration.toFixed(3)})`)
    }
    let two = await audio(join(dir, '2 - Two.wav'))
    t.is(two.meta.title, 'Two', 'track title tagged')
    t.is(two.meta.artist, 'Artist', 'performer tagged')
    t.is(two.meta.album, 'Album', 'album tagged')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('CLI — split --cue hidden pregap cropped', async t => {
  let dir = mkdtempSync(join(tmpdir(), 'audio-pregap-'))
  try {
    let sr = 8000, n = sr * 4, ch = new Float32Array(n)
    for (let i = 0; i < n; i++) ch[i] = 0.3 * Math.sin(2 * Math.PI * 440 * i / sr)
    let src = join(dir, 'album.wav')
    await audio.from([ch], { sampleRate: sr }).save(src)
    writeFileSync(join(dir, 'album.cue'), `TITLE "Album"
FILE "album.wav" WAVE
  TRACK 01 AUDIO
    TITLE "One"
    INDEX 01 00:01:00
  TRACK 02 AUDIO
    TITLE "Two"
    INDEX 01 00:02:37
`)
    await runCli([src, 'split', '--cue', join(dir, 'album.cue'), '--force', 'save', join(dir, 't{i}.wav')])
    let t1 = await audio(join(dir, 't1.wav')), t2 = await audio(join(dir, 't2.wav'))
    let idx1 = 1, idx2 = 2 + 37 / 75  // INDEX 01 mm:ss:ff, 75 frames/s
    t.ok(Math.abs(t1.duration - (idx2 - idx1)) < 0.01, `pregap dropped, t1 from INDEX 01: ${t1.duration.toFixed(3)}s`)
    t.ok(Math.abs(t2.duration - (4 - idx2)) < 0.01, `t2 to end: ${t2.duration.toFixed(3)}s`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('CLI — --cue without split errors', async t => {
  let out = await runCliCapture(['nonexistent.wav', 'gain', '-3', '--cue', 'x.cue', 'save', 'out.wav'])
  t.ok(out.includes('--cue requires the split op'), 'clear error')
})

test('parseArgs — verbose flag', t => {
  let r = parseArgs(['in.wav', '--verbose', 'gain', '-3'])
  t.ok(r.verbose, 'verbose true')
})

test('parseArgs — no source (stdin)', t => {
  let r = parseArgs(['gain', '-3'])
  t.is(r.source, null, 'no source')
  t.is(r.transforms[0].name, 'gain')
})

test('parseArgs — help flag', t => {
  let r = parseArgs(['--help'])
  t.ok(r.showHelp, 'showHelp true')
})

test('parseArgs — default sink is stat', t => {
  let r = parseArgs(['in.wav'])
  t.is(r.source, 'in.wav', 'source')
  t.is(r.sink.name, 'stat', 'default sink is stat')
  t.is(r.sink.args.length, 0, 'no stat names → overview')
  t.ok(r.sink.implied, 'implied, so a terminal opens the player instead')
  t.ok(!parseArgs(['in.wav', 'stat']).sink.implied, 'explicit stat is not implied')
  t.ok(parseArgs(['record', '30s']).sink.implied, 'record with no sink: implied, so runRecord saves recording.wav')
})

test('parseArgs — explicit play sink', t => {
  let r = parseArgs(['in.wav', 'play'])
  t.is(r.sink.name, 'play')
  t.is(r.transforms.length, 0)
})

test('parseArgs — transform then play sink', t => {
  let r = parseArgs(['in.wav', 'gain', '-3', 'play'])
  t.is(r.sink.name, 'play')
  t.is(r.transforms.length, 1)
  t.is(r.transforms[0].name, 'gain')
})

// ── Unit Parsing ─────────────────────────────────────────────────────────

test('parseValue — dB value', t => {
  t.is(parseValue('-3db'), -3, '-3db')
  t.is(parseValue('6db'), 6, '6db')
  t.is(parseValue('-3dB'), -3, '-3dB case-insensitive')
})

test('parseValue — seconds', t => {
  t.is(parseValue('1.5s'), 1.5, '1.5s')
  t.is(parseValue('500ms'), 0.5, '500ms')
  t.is(parseValue('1'), 1, 'bare number')
})

test('parseValue — compound durations', t => {
  t.is(parseValue('1m30s'), 90, '1m30s = 90s')
  t.is(parseValue('2h'), 7200, '2h = 7200s')
  t.is(parseValue('1m'), 60, '1m = 60s')
})

test('parseValue — Hz', t => {
  t.is(parseValue('440hz'), 440)
  t.is(parseValue('2khz'), 2000)
})

test('parseValue — filename passthrough', t => {
  t.is(parseValue('out.wav'), 'out.wav')
})

test('parseValue — timecode MM:SS', t => {
  t.is(parseValue('1:30'), 90, '1:30 = 90s')
  t.is(parseValue('15:30'), 930, '15:30 = 930s')
  t.is(parseValue('0:45'), 45, '0:45 = 45s')
})

test('parseValue — timecode HH:MM:SS', t => {
  t.is(parseValue('1:30:00'), 5400, '1:30:00 = 5400s')
  t.is(parseValue('0:01:30'), 90, '0:01:30 = 90s')
})

test('parseValue — timecode with fractional seconds', t => {
  t.is(parseValue('1:30.5'), 90.5, '1:30.5 = 90.5s')
})

// rebalance and scene mute a stem at −Infinity, normalize's ceiling is none at Infinity: digits alone cannot say it
test('parseValue: inf, -inf, Infinity, -Infinity in any case are numbers; a word that starts so stays a word', t => {
  for (let s of ['inf', 'Infinity', 'INF', 'iNfInItY']) {
    t.is(parseValue(s), Infinity, s)
    t.is(parseValue('-' + s), -Infinity, '-' + s)
  }
  for (let s of ['info', 'infinite', 'infs', '-info', 'inf.wav']) t.is(parseValue(s), s, `${s}: a word`)
  // a plus sign is no spelling here, as +3 is none: +inf a word the op reads (gain refuses it as it renders, as before);
  // +Infinity text JavaScript reads as Infinity, refused at the call
  for (let s of ['+inf', '+Infinity', '+3']) t.is(parseValue(s), s, `${s}: a word`)
  t.throws(() => audio.from([new Float32Array(441)], { sampleRate: 44100 }).pad(parseValue('+Infinity')), /^RangeError: pad: before is a finite number, not '\+Infinity'$|pad: before is a finite number, not '\+Infinity'/, '+Infinity to pad: refused, the text quoted')
})

test('parseArgs: rebalance -inf mutes the vocals, a value by place and by name, not a flag; a sink\'s inf a word', t => {
  let op = a => parseArgs(['in.wav', ...a, 'save', 'o.wav']).transforms[0]
  t.is(op(['rebalance', '-inf']).args, [-Infinity], 'rebalance -inf: the vocals at −Infinity')
  t.is(op(['rebalance', '0', '-Infinity', '-inf', '-INF']).args, [0, -Infinity, -Infinity, -Infinity], 'the vocals alone')
  t.is(op(['scene', '-inf']).args, [-Infinity], 'scene -inf: the dialogue')
  t.is(op(['rebalance', '-6', 'residual:-inf']).opts, { residual: -Infinity }, 'by name')
  t.is(op(['normalize', '-3', 'ceiling:inf']).opts, { ceiling: Infinity }, 'normalize ceiling:inf')
  // the edit the CLI makes is the one test/rx.js renders with the vocals gone
  let a = audio.from([new Float32Array(441)], { sampleRate: 44100 }).rebalance(...op(['rebalance', '-inf']).args)
  t.is(a.edits[0], ['rebalance', { vocals: -Infinity }], 'the edit: the vocals at −Infinity')
  t.throws(() => parseArgs(['in.wav', 'gain', '-3', '-info']), /Unknown flag: -info/, '-info: still a flag')
  t.is(parseArgs(['in.wav', 'save', 'inf']).sink.args, ['inf'], 'save inf: a file named inf')
  t.is(parseArgs(['in.wav', 'stat', 'inf']).sink.args, ['inf'], 'stat inf: a stat named inf')
  t.is(parseArgs(['in.wav', 'mix', 'inf', '0', '-inf', 'save', 'o.wav']).transforms[0].args, ['inf', 0, -Infinity], 'mix inf 0 -inf: the file named inf, its gain -Infinity')
  t.is(parseArgs(['in.wav', 'convolve', 'Infinity', 'save', 'o.wav']).transforms[0].args, ['Infinity'], 'convolve Infinity: a file')
  t.is(parseArgs(['in.wav', 'ducker', 'key:inf', 'save', 'o.wav']).transforms[0].opts, { key: 'inf' }, 'key:inf: a file')
})

// OP --help says what ±Infinity means where it means something, as the command line writes it
test('CLI: OP --help says a declared meaning of Infinity, as written there', async t => {
  let help = async name => { let lines = [], log = console.log; console.log = (...m) => lines.push(m.join(' ')); try { showOpHelp(name) } finally { console.log = log } return lines.join('\n') }
  t.ok((await help('gain')).includes('Infinity:\n    value:-inf  silence'), 'gain: value:-inf, silence')
  t.ok((await help('normalize')).includes('ceiling:inf  none, as false'), 'normalize: ceiling:inf')
  t.ok((await help('rebalance')).includes('residual:-inf  muted'), 'rebalance: its residual too')
  t.ok((await help('plugin')).includes('tail:inf'), 'plugin: its tail, an option of its own')
  t.ok((await help('pan')).includes('value:inf  hard right, as 1') && (await help('pan')).includes('value:-inf  hard left, as -1'), 'pan: both')
  t.ok((await help('declick')).includes('longest:inf  no limit'), 'declick: its longest')
  t.ok((await help('spectral')).includes('band:inf  to the top of the spectrum'), "spectral: a band's edge")
  t.ok(!(await help('pad')).includes('Infinity:'), 'pad: none')
})

// inf is a number wherever the CLI reads one, so a file of that name is reached by a path: ./inf, as the help says.
// A number no op can render is refused before anything is written, the op named once; -inf where it means something
// renders it
test('CLI: a file named inf by ./inf; pad, repeat, gain inf refused, nothing written, the op named once; gain -inf silence', { timeout: 60000 }, async t => {
  let dir = mkdtempSync(join(tmpdir(), 'audio-inf-')), cli = (...args) => new Promise(r => {
    let p = spawn(process.execPath, [binPath, ...args], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] }), err = ''
    p.stderr.on('data', d => err += d); p.stdout.resume(); p.on('close', code => r({ code, err }))
  })
  try {
    t.is(parseArgs(['in.wav', 'mix', './inf']).transforms[0].args, ['./inf'], './inf: the path')
    writeFileSync(join(dir, 'in.wav'), await audio.from([new Float32Array(4410)], { sampleRate: 44100 }).encode('wav'))
    writeFileSync(join(dir, 'inf'), await audio.from([tone(440, 0.1, 0.5, 44100)], { sampleRate: 44100 }).encode('wav'))
    let r = await cli('in.wav', 'mix', './inf', 'save', 'mixed.wav')
    t.is(r.code, 0, r.err)
    t.ok((await (await audio(join(dir, 'mixed.wav'))).read())[0].some(v => Math.abs(v) > 0.1), 'mix ./inf: the file named inf mixed in')
    for (let op of [['pad', 'inf'], ['repeat', 'inf'], ['gain', 'inf'], ['pad', '1e300'], ['speed', '1e-300']]) {
      r = await cli('in.wav', ...op, 'save', 'out.wav')
      let said = r.err.trim().split('\n').pop()
      // a length is refused where it is first known: at the save, before it writes
      t.ok(r.code !== 0 && new RegExp(`^audio: (save out\\.wav: )?${op[0]}: `).test(said) && !said.includes(`${op[0]}: ${op[0]}: `) && / is a (finite number|value that keeps)/.test(said) && !existsSync(join(dir, 'out.wav')), `${op.join(' ')}: refused, the op named once, nothing written (${said})`)
    }
    r = await cli('inf', 'gain', '-inf', 'save', 'muted.wav')
    t.is(r.code, 0, r.err)
    t.ok((await (await audio(join(dir, 'muted.wav'))).read())[0].every(v => v === 0), 'gain -inf: silence')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('parseRange — timecode in range', t => {
  let range = parseRange('0..15:30')
  t.is(range.offset, 0)
  t.is(range.duration, 930, '15:30 = 930s')
})

test('parseRange — timecode both ends', t => {
  let range = parseRange('1:00..2:30')
  t.is(range.offset, 60)
  t.is(range.duration, 90)
})

test('parseArgs — clip transform', t => {
  let r = parseArgs(['in.wav', 'clip', '0..10s', 'save', 'out.wav'])
  t.is(r.transforms.length, 1, '1 transform')
  t.is(r.transforms[0].name, 'clip', 'clip is a transform')
  t.is(r.transforms[0].offset, 0, 'offset = 0')
  t.is(r.transforms[0].duration, 10, 'duration = 10s')
})

test('parseArgs — clip with timecode range', t => {
  let r = parseArgs(['in.wav', 'clip', '0..15:30'])
  t.is(r.transforms[0].name, 'clip')
  t.is(r.transforms[0].offset, 0, 'offset = 0')
  t.is(r.transforms[0].duration, 930, '15:30 = 930s')
})

test('parseArgs — bare range scopes the chain', t => {
  let r = parseArgs(['in.wav', '0..10s', 'save', 'out.wav'])
  t.ok(r.range, 'range set')
  t.is(r.range.offset, 0)
  t.is(r.range.duration, 10)
  t.is(r.transforms.length, 0, 'no transforms — bare range scopes chain')
})

test('parseRange — 1s..10s', t => {
  let range = parseRange('1s..10s')
  t.is(range.offset, 1)
  t.is(range.duration, 9)
})

test('parseRange — 0..0.5s', t => {
  let range = parseRange('0..0.5s')
  t.is(range.offset, 0)
  t.is(range.duration, 0.5)
})

test('parseRange — open-ended ..10s', t => {
  let range = parseRange('..10s')
  t.is(range.offset, 0)
  t.is(range.duration, 10)
})

test('parseRange — open-ended 5s..', t => {
  let range = parseRange('5s..')
  t.is(range.offset, 5)
  t.is(range.duration, undefined)
})

test('parseRange — with ms', t => {
  let range = parseRange('500ms..1500ms')
  t.is(range.offset, 0.5)
  t.is(range.duration, 1)
})

test('parseRange — compound durations', t => {
  let range = parseRange('1m30s..3m')
  t.is(range.offset, 90, '1m30s = 90s')
  t.is(range.duration, 90, '3m - 1m30s = 90s')
})

test('parseRange — minutes', t => {
  let range = parseRange('5m..10m')
  t.is(range.offset, 300, '5m = 300s')
  t.is(range.duration, 300, '10m - 5m = 300s')
})

test('parseRange — inverted range clamps to 0', t => {
  let range = parseRange('10s..2s')
  t.is(range.offset, 10, 'offset preserved')
  t.is(range.duration, 0, 'negative duration clamped to 0')
})

test('parseArgs — bare time as range', t => {
  let r = parseArgs(['song.mp3', '1s', 'play'])
  t.ok(r.range, 'range parsed')
  t.is(r.range.offset, 1, 'offset = 1s')
  t.is(r.range.duration, undefined, 'open-ended')
  t.is(r.transforms.length, 0, 'no transforms')
})

test('parseArgs — bare time 500ms', t => {
  let r = parseArgs(['song.mp3', '500ms', 'play'])
  t.ok(r.range, 'range parsed')
  t.is(r.range.offset, 0.5, 'offset = 500ms')
})

test('parseArgs — bare range with loop', t => {
  let r = parseArgs(['song.mp3', '1s..3s', 'play', 'loop'])
  t.ok(r.range, 'range parsed')
  t.is(r.range.offset, 1, 'offset')
  t.is(r.range.duration, 2, 'duration')
  t.is(r.sink.name, 'play')
  t.ok(r.sink.args.includes('loop'), 'loop arg on play sink')
})

test('parseArgs — -l shortcut adds loop to play', t => {
  let r = parseArgs(['song.mp3', '1s..3s', 'play', '-l'])
  t.is(r.sink.name, 'play')
  t.ok(r.sink.args.includes('loop'), '-l mapped to play loop arg')
})

test('parseArgs — -p shortcut maps to play sink', t => {
  let r = parseArgs(['song.mp3', '-p'])
  t.is(r.sink.name, 'play')
})

test('parseArgs — -o PATH shortcut maps to save', t => {
  let r = parseArgs(['song.mp3', '-o', 'out.wav'])
  t.is(r.sink.name, 'save')
  t.is(r.sink.args[0], 'out.wav', 'output path captured')
})

test('parseArgs — bare range with transforms', t => {
  let r = parseArgs(['song.mp3', '1s..5s', 'fade', '0.5', '-0.5', 'play'])
  t.ok(r.range, 'range parsed')
  t.is(r.range.offset, 1)
  t.is(r.range.duration, 4)
  t.is(r.transforms.length, 2, 'two fade ops (in + out)')
  t.is(r.sink.name, 'play')
})

test('parseArgs — fade shorthand keeps its own range on both expanded ops', t => {
  for (let args of [['fade', '0.2', '-0.3', '1s..3s'], ['fade', '0.2', '1s..3s'], ['fade', '1s..3s']]) {
    let r = parseArgs(['in.wav', ...args, 'save', 'out.wav'])
    t.is(r.transforms.length, 2, args.join(' '))
    for (let op of r.transforms) {
      t.is(op.offset, 1, args.join(' ') + ': offset')
      t.is(op.duration, 2, args.join(' ') + ': duration')
    }
  }
})

// ── Player View ─────────────────────────────────────────────────────────

/** Strip ANSI escape sequences, return visible chars only. */
function stripAnsi(s) { return s.replace(/\x1b\[[0-9;]*m/g, '') }

test('progressBar — empty player (0/0/0)', t => {
  let bar = progressBar(0, 0, 0, 40)
  let vis = stripAnsi(bar)
  t.is(vis.length, 40, `visible width = 40 (got ${vis.length})`)
  t.is((vis.match(/─/g) || []).length, 40, 'all track chars')
})

test('progressBar — during decode (played < decoded, total unknown)', t => {
  let bar = progressBar(5, 10, 0, 40)
  let vis = stripAnsi(bar)
  t.is(vis.length, 40, `visible width = 40 (got ${vis.length})`)
  let solid = (vis.match(/━/g) || []).length
  t.ok(solid > 0, `has played region (${solid} chars)`)
  t.ok(bar.includes('\x1b[2m'), 'has dim track for unknown remaining')
})

test('progressBar — fully decoded (total known)', t => {
  let bar = progressBar(30, 120, 120, 40)
  let vis = stripAnsi(bar)
  t.is(vis.length, 40, `visible width = 40 (got ${vis.length})`)
  let solid = (vis.match(/━/g) || []).length
  let track = (vis.match(/─/g) || []).length
  t.is(solid, 10, 'played = 30/120 * 40 = 10')
  t.is(track, 30, 'rest is decoded-ahead')
  t.ok(!bar.includes('\x1b[2m'), 'no dim track when fully decoded')
})

test('progressBar — full-width in all states', t => {
  let w = 50
  t.is(stripAnsi(progressBar(0, 0, 0, w)).length, w, 'empty')
  t.is(stripAnsi(progressBar(5, 10, 0, w)).length, w, 'during decode')
  t.is(stripAnsi(progressBar(5, 60, 60, w)).length, w, 'after decode')
  t.is(stripAnsi(progressBar(60, 60, 60, w)).length, w, 'at end')
})

test('fmtTime — formats correctly', t => {
  t.is(fmtTime(0), '0:00')
  t.is(fmtTime(65), '1:05')
  t.is(fmtTime(3661, true), '1:01:01')
  t.is(fmtTime(0, true), '0:00:00')
})

// ── Verb Taxonomy ────────────────────────────────────────────────────────

test('verbs — sources and sinks classified', t => {
  t.ok(SOURCE_VERBS.has('record'), 'record is source')
  t.ok(SINK_VERBS.has('play'), 'play is sink')
  t.ok(SINK_VERBS.has('stat'), 'stat is sink')
  t.ok(SINK_VERBS.has('save'), 'save is sink')
  t.ok(isVerb('record'))
  t.ok(isVerb('play'))
  t.ok(!isVerb('gain'))
})

test('isOpName — registry-aware', t => {
  t.ok(isOpName('gain'))
  t.ok(isOpName('split'))
  t.ok(isOpName('clip'))
  t.ok(!isOpName('xyz'))
  t.ok(!isOpName('stat'), 'stat is sink, not op')
  t.ok(!isOpName('play'), 'play is sink, not op')
})

test('isStatName — registered stats and aggregates', t => {
  t.ok(isStatName('loudness'))
  t.ok(isStatName('rms'))
  t.ok(isStatName('key'))
  t.ok(isStatName('notes'))
  t.ok(isStatName('chords'))
  t.ok(!isStatName('xyz'))
})

// ── Stat Sink ────────────────────────────────────────────────────────────

test('parseArgs — stat sink with names', t => {
  let r = parseArgs(['in.wav', 'stat', 'loudness', 'rms'])
  t.is(r.source, 'in.wav', 'source parsed')
  t.is(r.sink.name, 'stat', 'stat sink')
  t.is(r.sink.args[0], 'loudness', 'first stat name')
  t.is(r.sink.args[1], 'rms', 'second stat name')
})

test('parseArgs — stat sink with bins', t => {
  let r = parseArgs(['in.wav', 'stat', 'spectrum', '128'])
  t.is(r.sink.name, 'stat')
  t.is(r.sink.args[0], 'spectrum')
  t.is(r.sink.args[1], 128, 'bins parsed as number')
})

test('parseArgs — stat sink bare defaults', t => {
  let r = parseArgs(['in.wav', 'stat'])
  t.is(r.sink.name, 'stat')
  t.is(r.sink.args.length, 0, 'no args = default overview')
})

test('parseArgs — stat sink consumes overlapping names', t => {
  let r = parseArgs(['in.wav', 'stat', 'dc', 'clipping', 'rms'])
  t.is(r.transforms.length, 0, 'no transforms')
  t.is(r.sink.name, 'stat')
  t.same(r.sink.args, ['dc', 'clipping', 'rms'], 'all names go to sink')
})

test('parseArgs — transform then stat sink preserves boundary', t => {
  let r = parseArgs(['in.wav', 'gain', '-3', 'stat', 'dc'])
  t.is(r.transforms.length, 1, 'one transform')
  t.is(r.transforms[0].name, 'gain')
  t.is(r.sink.name, 'stat', 'stat sink')
  t.same(r.sink.args, ['dc'], 'dc is stat arg')
})

// ── Save Sink ────────────────────────────────────────────────────────────

test('parseArgs — save sink path', t => {
  let r = parseArgs(['in.wav', 'save', 'out.wav'])
  t.is(r.sink.name, 'save')
  t.is(r.sink.args[0], 'out.wav')
})

test('parseArgs — save sink with stdout marker', t => {
  let r = parseArgs(['in.wav', 'save', '-'])
  t.is(r.sink.name, 'save')
  t.is(r.sink.args[0], '-')
})

// ── Source: record ───────────────────────────────────────────────────────

test('parseArgs — record source', t => {
  let r = parseArgs(['record', 'save', 'out.wav'])
  t.is(r.source, 'record', 'record source verb')
  t.is(r.sink.name, 'save', 'save sink')
})

test('parseArgs — record with duration then save', t => {
  let r = parseArgs(['record', '30s', 'save', 'out.wav'])
  t.is(r.source, 'record')
  // the bare time parses as a start, which runRecord takes as how long: a recording has no start
  t.is(r.range, { offset: 30, duration: undefined })
  t.is(r.sink.name, 'save')
})

test('parseArgs — record from a device, heard live through the ops on another', t => {
  let r = parseArgs(['record', '--device', 'USB Mic', 'plate', '0.3', 'play', 'device:Headphones'])
  t.is(r.device, 'USB Mic', '--device: the input')
  t.is(r.transforms.map(o => o.name), ['plate'])
  t.is([r.sink.name, r.sink.opts.device], ['play', 'Headphones'], 'play device:NAME: the output')
})

// ── Op Discovery ─────────────────────────────────────────────────────────

test('ops registry — all built-ins available', async t => {
  let audio = (await import('../audio.js')).default
  t.ok(audio.op('gain'), 'gain op exists')
  t.ok(audio.op('fade'), 'fade op exists')
  t.ok(audio.op('trim'), 'trim op exists')
  t.ok(audio.op('normalize'), 'normalize op exists')
  t.ok(audio.op('remix'), 'remix op exists')
  t.ok(typeof audio.fn.trim === 'function', 'trim is function')
  t.ok(typeof audio.fn.normalize === 'function', 'normalize is function')
})

// ── CLI Execution ────────────────────────────────────────────────────────

test('CLI — basic: source gain normalize save', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let outPath = join(__dirname, 'tmp-cli-1.wav')
  try {
    await runCli([lenaPath, 'gain', '-3', 'normalize', 'save', outPath])
    let result = await audio(outPath)
    t.ok(result.duration > 12, 'file exists and has correct duration')
  } finally { cleanup(outPath) }
})

test('CLI — multiple ops save', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let outPath = join(__dirname, 'tmp-cli-2.wav')
  try {
    await runCli([lenaPath, 'trim', 'gain', '-6', 'normalize', 'save', outPath])
    let result = await audio(outPath)
    t.ok(result.duration > 10, 'trimmed and gained')
  } finally { cleanup(outPath) }
})

test('CLI — format override', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let outPath = join(__dirname, 'tmp-cli-4.wav')
  try {
    await runCli([lenaPath, 'normalize', '--format', 'wav', 'save', outPath])
    let result = await audio(outPath)
    t.ok(result.duration > 12, 'wav saved with explicit format')
  } finally { cleanup(outPath) }
})

test('CLI — help flag', async t => {
  let output = await runCliCapture(['--help'])
  t.ok(output.includes('Usage:'), 'shows usage')
  t.ok(output.includes('gain'), 'documents gain op')
  t.ok(output.includes('trim'), 'documents trim op')
  t.ok(output.includes('Sinks'), 'documents sinks')
  t.ok(output.includes('save'), 'documents save sink')
})

test('CLI — version flag', async t => {
  let { version } = JSON.parse(await import('fs').then(f => f.promises.readFile(new URL('../package.json', import.meta.url), 'utf8')))
  let output = await runCliCapture(['--version'])
  t.ok(output.includes('audio'), 'shows version')
  t.ok(output.includes(version), `shows ${version}`)
})

test('CLI — chain 5 ops', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let outPath = join(__dirname, 'tmp-cli-5.wav')
  try {
    await runCli([lenaPath, 'trim', 'gain', '-6', 'normalize', 'reverse', 'save', outPath])
    let result = await audio(outPath)
    t.ok(result.duration > 10, 'all 5 ops applied')
  } finally { cleanup(outPath) }
})

test('CLI — normalize to different target', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let outPath = join(__dirname, 'tmp-cli-6.wav')
  try {
    await runCli([lenaPath, 'normalize', '-6', 'save', outPath])
    let result = await audio(outPath)
    let peak = await result.stat('db')
    t.ok(Math.abs(peak - (-6)) < 1, 'normalized to -6dB')
  } finally { cleanup(outPath) }
})

test('CLI — remix stereo to mono', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let outPath = join(__dirname, 'tmp-cli-7.wav')
  try {
    await runCli([lenaPath, 'remix', '1', 'save', outPath])
    let result = await audio(outPath)
    t.is(result.channels, 1, 'remixed to mono')
  } finally { cleanup(outPath) }
})

test('CLI — default sink prints overview', { timeout: 15000 }, async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let { stdout } = await runCli([lenaPath])
  t.ok(stdout.includes('Duration'), 'overview shows duration')
  t.ok(stdout.includes('Channels'), 'overview shows channels')
  t.ok(stdout.includes('Loudness'), 'overview shows loudness')
})

test('CLI — explicit stat sink prints specific stats', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let { stdout } = await runCli([lenaPath, 'stat', 'loudness', 'rms'])
  t.ok(stdout.includes('loudness'), 'shows loudness')
  t.ok(stdout.includes('rms'), 'shows rms')
})

test('CLI — stat sink with range', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let { stdout } = await runCli([lenaPath, '1s..3s', 'stat', 'loudness'])
  t.ok(stdout.includes('loudness'), 'loudness over range')
})

// ── Overview tempo, spectrum bands: what the numbers are ─────────────────

// The tempo as the editor reads it (fn/beat.js steadyTempo): detect()'s over the whole and each half within 4% (Gouyon et
// al. 2006, "Accuracy 1"), judged over 6 s to 3 minutes, the middle 3 of a longer sound
test('CLI overview: a tempo only where the sound holds one', { timeout: 60000 }, async t => {
  let dir = mkdtempSync(join(tmpdir(), 'audio-cli-'))
  let wav = async (name, x) => { let p = join(dir, name); await audio.from([x], { sampleRate: 44100 }).save(p); return p }
  let cat = (x, y) => { let o = new Float32Array(x.length + y.length); o.set(x); o.set(y, x.length); return o }
  let overview = async (...args) => (await runCli(args)).stdout
  let bpm = async (...args) => (await overview(...args)).match(/BPM: +(.*)/)[1]
  try {
    let click = await wav('click.wav', clickTrack(120, 20))
    t.is(await bpm(click), '120 BPM', 'a click track at 120 BPM')
    t.is(JSON.parse(await overview(click, '--json')).bpm, 120, '--json: a number')
    t.is(await bpm(await wav('long.wav', clickTrack(100, 200))), '100 BPM', 'over 3 minutes: its middle 3')
    t.is(await bpm(await wav('change.wav', cat(clickTrack(90, 10), clickTrack(120, 10)))), 'n/a', '90 then 120 BPM: the halves disagree')
    t.is(await bpm(await wav('short.wav', clickTrack(120, 5))), 'n/a', 'under 6 s: too short to judge')
    t.ok((await overview(click, '15s..')).includes('Duration:   0:05'), 'an open range lasts to the end (was the whole 0:20)')
    if (!lenaPath) return
    t.is(await bpm(lenaPath), 'n/a', 'speech: none (was 79 BPM)')
    t.is(JSON.parse(await overview(lenaPath, '--json')).bpm, null, '--json: null')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

// Mel bands' centres from HTK's mel scale, Mel(f) = 1127 ln(1 + f/700) (The HTK Book 3.4, §5.4, eq. 5.13; the constant
// cancels in evenly spaced bands): bins + 2 edges from 30 Hz to 20 kHz (fn/spectrum.js), band i peaking at edge i + 1
test('CLI stat spectrum: each band at its centre, under what its levels are', { timeout: 30000 }, async t => {
  let mel = f => 1127 * Math.log(1 + f / 700), hz = m => 700 * (Math.exp(m / 1127) - 1)
  let want = Array.from({ length: 32 }, (_, i) => hz(mel(30) + (mel(20000) - mel(30)) * (i + 1) / 33))
  let dir = mkdtempSync(join(tmpdir(), 'audio-cli-')), sine = join(dir, 'sine.wav')
  try {
    await audio.from([tone(1000, 2)], { sampleRate: 44100 }).save(sine)
    let [head, ...rows] = (await runCli([sine, 'stat', 'spectrum', '32'])).stdout.trimEnd().split('\n')
    t.is(head.trim(), 'spectrum: dB, A-weighted, 32 mel bands from 30Hz to 20kHz, each at its centre', 'says what the levels are')
    let bands = rows.map(r => { let [, f, k, db] = r.match(/^ +([\d.]+)(k?)Hz +(-?[\d.]+)$/); return [f * (k ? 1000 : 1), +db] })
    t.is(bands.length, 32, 'a row a band')
    t.ok(bands.every(([f], i) => Math.abs(f - want[i]) <= (want[i] < 1000 ? .5 : 5)), 'each labelled by its centre')
    let nearest = want.reduce((p, q) => Math.abs(q - 1000) < Math.abs(p - 1000) ? q : p), loudest = bands.reduce((p, q) => q[1] > p[1] ? q : p)
    t.ok(Math.abs(loudest[0] - nearest) <= 5, `a 1 kHz tone peaks in the band centred nearest 1 kHz (${loudest[0]} Hz)`)

    let json = JSON.parse((await runCli([sine, 'stat', 'spectrum', '32', '--json'])).stdout)
    t.is(json.spectrum, Array.from(await (await audio(sine)).stat('spectrum', { bins: 32 })), '--json: the levels as they were')
    t.ok(json.spectrumHz.length === 32 && json.spectrumHz.every((f, i) => Math.abs(f / want[i] - 1) < 1e-9), '--json: spectrumHz, the centres')

    let [other] = (await runCli([sine, 'stat', 'spectrum', '8', 'weight:false', 'fMin:100', 'fMax:8000'])).stdout.split('\n')
    t.is(other.trim(), 'spectrum: dB, 8 mel bands from 100Hz to 8kHz, each at its centre', 'its options: their range, unweighted')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

// ── Range-from-stdin equivalence: `audio 0..Xs` ⇔ `audio stat 0..Xs` ─────

test('parseArgs — bare range alone equals stat with range', t => {
  let a = parseArgs(['song.mp3', '0..5s'])
  let b = parseArgs(['song.mp3', 'stat', '0..5s'])
  t.is(a.sink.name, 'stat', 'bare range defaults to stat sink')
  t.is(b.sink.name, 'stat', 'explicit stat sink')
  t.is(a.range.offset, b.range.offset, 'same offset')
  t.is(a.range.duration, b.range.duration, 'same duration')
  t.is(a.range.offset, 0)
  t.is(a.range.duration, 5)
})

test('parseArgs — sink-args range hoists to top-level range', t => {
  // `audio stat 0..5s` — range string inside stat's args is hoisted out
  let r = parseArgs(['in.wav', 'stat', '0..5s'])
  t.ok(r.range, 'range hoisted from sink args')
  t.is(r.range.offset, 0)
  t.is(r.range.duration, 5)
  t.is(r.sink.args.length, 0, 'sink args cleared (range hoisted out)')
})

test('CLI — bare range and explicit stat with range produce same overview', { timeout: 15000 }, async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let [{ stdout: a }, { stdout: b }] = await Promise.all([
    runCli([lenaPath, '0..5s']),
    runCli([lenaPath, 'stat', '0..5s']),
  ])
  // Strip the variable "Loaded in: Xs" line — both runs decode independently
  let strip = s => s.replace(/Loaded in:.*$/m, '').trim()
  t.is(strip(a), strip(b), 'overview is identical')
  t.ok(a.includes('Duration:'), 'has duration')
  t.ok(a.includes('Peak:'), 'has peak')
  t.ok(a.includes('Loudness:'), 'has loudness')
})

// ── Piped I/O: stdin input, plain stderr ─────────────────────────────────

test('CLI — stdin: piped WAV measures like the file; zero bytes and garbage error without hanging', { timeout: 30000 }, async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let file = (await runCli([lenaPath, 'stat', 'loudness'])).stdout
  let piped = await runPiped(['stat', 'loudness'], readFileSync(lenaPath))
  t.is(piped.code, 0, 'piped WAV decodes')
  t.is(piped.stdout, file, 'same loudness as reading the file')
  for (let [label, bytes] of [['zero bytes', Buffer.alloc(0)], ['garbage', Buffer.from('not audio')]]) {
    let r = await runPiped(['stat', 'loudness'], bytes)
    t.is(r.code, 1, `${label}: exits 1`)
    t.ok(r.stderr.startsWith('audio: '), `${label}: formatted error (${r.stderr.trim()})`)
    if (!bytes.length) t.ok(r.stderr.includes('no input'), 'zero bytes names the problem')
  }
})

test('CLI — piped stderr carries messages only, no terminal animation', { timeout: 30000 }, async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let dir = mkdtempSync(join(tmpdir(), 'audio-cli-')), out = join(dir, 'out.wav')
  try {
    let { stderr } = await runCli([lenaPath, 'gain', '-3db', 'save', out])
    t.ok(/^Saved .*out\.wav in [\d.]+s\n$/.test(stderr), `one plain line: ${JSON.stringify(stderr)}`)
    let v = await runCli([lenaPath, 'save', out, '--force', '--verbose'])
    t.ok(!/[\x1b\r]/.test(v.stderr), `--verbose: no escapes or carriage returns: ${JSON.stringify(v.stderr)}`)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

// ── Crop + normalize broadcast end-to-end (regression: must not hang) ────

test('CLI — crop + normalize broadcast prints overview without hanging', { timeout: 60000 }, async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let t0 = Date.now()
  // Lena is ~12s — crop a 5s window so the chain is non-trivial
  let { stdout } = await runCli([lenaPath, 'crop', '0..5s', 'normalize', 'broadcast'])
  let elapsed = Date.now() - t0
  t.ok(stdout.includes('Duration:'), 'overview printed')
  t.ok(stdout.includes('Peak:'), 'has Peak')
  t.ok(stdout.includes('Loudness:'), 'has Loudness')
  t.ok(stdout.includes('BPM:'), 'has BPM')
  t.ok(!stdout.includes('Key:'), 'no Key: chroma analysis is optional, `stat key` asks for it')
  // Block-stat algebra path should be fast — assert under 30s for the 12s fixture.
  // (The original bug had this hanging > 1 min on a 16-min file.)
  t.ok(elapsed < 30000, `completes fast (${elapsed}ms < 30s)`)
})

// ── Player prompt — preserves stdin 'data' listeners ─────────────────────

test('prompt — preserves stdin data listeners', async t => {
  // Mock stdin/stderr emulating raw-mode TTY
  let stdin = new EventEmitter()
  Object.assign(stdin, {
    isTTY: true, isRaw: true,
    setRawMode(v) { this.isRaw = v },
    setEncoding() {},
    resume() {},
  })
  let stderr = { write() {} }

  // Player attaches its own 'data' listener
  let playerKeys = []
  let playerHandler = chunk => playerKeys.push(chunk.toString())
  stdin.on('data', playerHandler)
  t.is(stdin.listenerCount('data'), 1, 'player listener attached')

  // Call prompt; while it's awaiting input the player listener should be detached
  let p = prompt('Save as: ', 'out.wav', { stdin, stderr })
  await new Promise(r => setImmediate(r))
  t.is(stdin.listenerCount('data'), 1, 'one listener (prompt only) during prompt')
  // Verify the player handler is NOT receiving data while prompt is active
  stdin.emit('data', 'x')
  t.is(playerKeys.length, 0, 'player handler did not receive prompt input')

  // Submit the prompt
  stdin.emit('data', '\n')
  let result = await p
  t.is(result, 'x', 'prompt returned typed value')

  // After prompt: player listener restored, raw mode restored
  t.is(stdin.listenerCount('data'), 1, 'player listener restored')
  t.is(stdin.listeners('data')[0], playerHandler, 'same handler restored')
  t.ok(stdin.isRaw, 'raw mode restored')

  // Subsequent keypresses now flow back to the player
  stdin.emit('data', 'q')
  t.is(playerKeys.length, 1, 'player resumes receiving keys')
  t.is(playerKeys[0], 'q', 'received q after prompt')
})

test('prompt — returns null on non-TTY without touching listeners', async t => {
  let stdin = new EventEmitter()
  Object.assign(stdin, { isTTY: false })
  let onData = () => {}
  stdin.on('data', onData)
  let r = await prompt('?', '', { stdin, stderr: { write() {} } })
  t.is(r, null, 'returns null when not a TTY')
  t.is(stdin.listenerCount('data'), 1, 'listener untouched')
})

// Regression: pressing 's' during playback used to leave the prompt invisible
// because the 40ms render tick kept overwriting stderr. The fix gates render
// behind a `prompting` flag while the prompt is active. This test exercises
// that exact pattern with a synthetic tick + prompt.
test('player prompt — render tick is gated while prompt is active', async t => {
  let writes = []
  let stderr = { write: s => writes.push(s) }
  let prompting = false
  let render = () => { if (prompting) return; stderr.write('TICK') }
  let tick = setInterval(render, 5)

  let stdin = new EventEmitter()
  Object.assign(stdin, {
    isTTY: true, isRaw: true,
    setRawMode(v) { this.isRaw = v }, setEncoding() {}, resume() {}
  })
  // Player attaches a key listener
  let playerHandler = () => {}
  stdin.on('data', playerHandler)

  // Let some ticks fire pre-prompt
  await new Promise(r => setTimeout(r, 30))
  let baseTickCount = writes.filter(w => w === 'TICK').length
  t.ok(baseTickCount > 0, 'tick is firing before prompt')

  // Enter prompt
  prompting = true
  let writesAtPromptStart = writes.length
  let p = prompt('Save as: ', 'out.wav', { stdin, stderr })

  // Let the tick try to fire while prompting — it should NOT write 'TICK'
  await new Promise(r => setTimeout(r, 30))
  let writesDuringPrompt = writes.slice(writesAtPromptStart)
  let ticksDuringPrompt = writesDuringPrompt.filter(w => w === 'TICK').length
  t.is(ticksDuringPrompt, 0, 'no render ticks while prompting')
  // The prompt label IS in the output (visible to the user)
  t.ok(writesDuringPrompt.some(w => w.includes('Save as: ')), 'prompt label written to stderr')

  // Submit and resume
  stdin.emit('data', 'song.out.wav\n')
  let result = await p
  t.is(result, 'song.out.wav', 'prompt captured input')

  prompting = false
  await new Promise(r => setTimeout(r, 30))
  clearInterval(tick)
  let postTickCount = writes.filter(w => w === 'TICK').length
  t.ok(postTickCount > baseTickCount, 'tick resumes writing after prompt')
})

// ── playerSave — save lands next to source ───────────────────────────────

test('defaultSavePath — places .out next to source preserving folder + ext', t => {
  t.is(defaultSavePath('/Users/foo/song.mp3'), '/Users/foo/song.out.mp3', 'absolute path preserved')
  t.is(defaultSavePath('a/b/c.wav'), 'a/b/c.out.wav', 'relative path preserved')
  t.is(defaultSavePath('song.flac'), 'song.out.flac', 'bare filename')
  t.is(defaultSavePath('noext'), 'noext.out', 'no extension')
  t.is(defaultSavePath(''), 'out.wav', 'empty falls back to out.wav')
  t.is(defaultSavePath(null), 'out.wav', 'null falls back to out.wav')
})

// Regression: when invoked from the player UI, "Save as:" defaulted to the right
// folder but the file may not have actually been written there. This test runs
// the real save flow via playerSave with a mocked stdin (Enter accepts the
// default path) and asserts the file lands literally next to the source.
test('playerSave — accepts default and writes file next to source', { timeout: 15000 }, async t => {
  let dir = mkdtempSync(join(tmpdir(), 'audio-cli-save-'))
  let srcPath = join(dir, 'song.wav')
  let expectedOut = join(dir, 'song.out.wav')
  try {
    let sr = 22050, n = sr  // 1s mono
    let ch = new Float32Array(n)
    for (let i = 0; i < n; i++) ch[i] = 0.2 * Math.sin(2 * Math.PI * 440 * i / sr)
    await audio.from([ch], { sampleRate: sr }).save(srcPath)
    t.ok(existsSync(srcPath), 'source written')

    let a = await audio(srcPath)

    // Mock TTY stdin — emit '\n' on next tick to accept the default path
    let stdin = new EventEmitter()
    Object.assign(stdin, {
      isTTY: true, isRaw: false,
      setRawMode(v) { this.isRaw = v },
      setEncoding() {}, resume() {}
    })
    let stderr = { write() {} }
    setImmediate(() => stdin.emit('data', '\n'))

    let result = await playerSave(a, srcPath, { force: true }, { stdin, stderr })

    t.is(result.path, expectedOut, 'returned path is next to source')
    t.ok(existsSync(expectedOut), 'file actually written next to source')
    t.ok(!result.cancelled, 'not cancelled')
    t.ok(!result.failed, 'not failed')

    // Verify the written file is actually decodable audio
    let saved = await audio(expectedOut)
    t.ok(saved.duration > 0.5, `saved file decodes (duration=${saved.duration.toFixed(2)}s)`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// Regression: there used to be a perceived hang between confirming the save
// path and seeing progress, because the spinner only started AFTER
// `await a.ready` and encoder warm-up. The fix fires `onStart` before any
// awaits so the user sees feedback immediately.
test('playerSave — onStart fires before await a.ready (no hang)', async t => {
  let order = []
  let resolveReady
  let a = {
    decoded: false,
    ready: new Promise(r => { resolveReady = r }),
    save: async () => { order.push('save') },
    on() {}, off() {}
  }
  let stdin = new EventEmitter()
  Object.assign(stdin, {
    isTTY: true, isRaw: false,
    setRawMode(v) { this.isRaw = v }, setEncoding() {}, resume() {}
  })
  setImmediate(() => stdin.emit('data', '\n'))
  let p = playerSave(a, '/tmp/x.wav', {
    force: true,
    onStart: () => order.push('onStart')
  }, { stdin, stderr: { write() {} } })

  // Give prompt + microtasks time to settle. ready is still pending.
  await new Promise(r => setTimeout(r, 30))
  t.is(order[0], 'onStart', 'onStart fired before save')
  t.is(order.length, 1, 'save NOT yet called — still waiting on a.ready')

  // Now release ready — save should proceed
  resolveReady()
  await p
  t.is(order[1], 'save', 'save fires after ready resolves')
})

test('playerSave — empty path returns cancelled', async t => {
  let stdin = new EventEmitter()
  Object.assign(stdin, {
    isTTY: true, isRaw: false,
    setRawMode(v) { this.isRaw = v }, setEncoding() {}, resume() {}
  })
  let stderr = { write() {} }
  // User clears the default ("\b" * many) then submits empty — easier: pass src=null so default is 'out.wav'
  // and emit an empty line. But empty submission falls back to the default. To force cancel we need
  // prompt to return null, which happens on non-TTY. So test the non-TTY path.
  Object.assign(stdin, { isTTY: false })
  let a = { decoded: true, save: async () => { throw new Error('should not be called') }, on() {}, off() {} }
  let result = await playerSave(a, '/tmp/x.wav', {}, { stdin, stderr })
  t.ok(result.cancelled, 'non-TTY → cancelled (prompt returns null)')
})

// ── Error Handling ───────────────────────────────────────────────────────

test('CLI — unknown op produces clear error', async t => {
  try {
    await runCli([lenaPath || 'test/fixture.wav', 'foobar', 'save', '/dev/null'])
    t.fail('should have thrown')
  } catch (e) {
    t.ok(e.message.includes('foobar'), 'error mentions op name')
  }
})

test('CLI — missing source produces error', async t => {
  try {
    await runCli(['nonexistent.wav', 'save', '/dev/null'])
    t.fail('should have thrown')
  } catch (e) {
    t.ok(e.message.includes('stderr'), 'exits with error')
  }
})

test('CLI — mono trim normalize save mp3', async t => {
  let fixture = join(__dirname, 'fixture.wav')
  let { existsSync } = await import('fs')
  if (!existsSync(fixture)) { t.skip('fixture.wav not available'); return }
  let outPath = join(__dirname, 'tmp-cli-mono.mp3')
  try {
    await runCli([fixture, 'trim', 'normalize', 'save', outPath])
    let result = await audio(outPath)
    t.ok(result.duration > 0, 'mp3 has audio')
    t.ok(result.channels >= 1, 'has channels')
  } finally { cleanup(outPath) }
})

// ── Filters ──────────────────────────────────────────────────────────────

test('ops registry — filter ops available', t => {
  t.ok(audio.op('highpass'), 'highpass op')
  t.ok(audio.op('lowpass'), 'lowpass op')
  t.ok(audio.op('eq'), 'eq op')
  t.ok(audio.op('lowshelf'), 'lowshelf op')
  t.ok(audio.op('highshelf'), 'highshelf op')
  t.ok(audio.op('notch'), 'notch op')
  t.ok(audio.op('bandpass'), 'bandpass op')
})

test('API — highpass filter applies correctly', async t => {
  let sr = 44100, dur = 10, n = sr * dur
  let ch = new Float32Array(n)
  for (let i = 0; i < n; i++) ch[i] = 0.5 * Math.sin(2 * Math.PI * 50 * i / sr) + 0.5 * Math.sin(2 * Math.PI * 1000 * i / sr)
  let a = audio.from([ch, new Float32Array(ch)], { sampleRate: sr })
  a.highpass(200)
  let pcm = await a.read()
  let sum = 0
  for (let i = sr; i < 2 * sr; i++) sum += pcm[0][i] * pcm[0][i]
  let rms = Math.sqrt(sum / sr)
  t.ok(rms < 0.6, `50Hz attenuated, rms=${rms.toFixed(3)} < 0.6`)
  t.ok(rms > 0.2, `1kHz preserved, rms=${rms.toFixed(3)} > 0.2`)
})

test('CLI — filter highpass works', { timeout: 15000 }, async t => {
  let srcPath = join(__dirname, 'tmp-filter-alias.wav')
  let outPath = join(__dirname, 'tmp-filter-alias-out.wav')
  try {
    let sr = 44100, n = sr * 2
    let ch = new Float32Array(n)
    for (let i = 0; i < n; i++) ch[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / sr)
    await audio.from([ch], { sampleRate: sr }).save(srcPath)
    await runCli([srcPath, 'highpass', '80hz', 'save', outPath])
    let result = await audio(outPath)
    t.ok(result.duration > 1, 'highpass processed audio')
  } finally {
    cleanup(srcPath); cleanup(outPath)
  }
})

test('CLI — filter + mp3 encode (short)', { timeout: 30000 }, async t => {
  let srcPath = join(__dirname, 'tmp-filter-src.wav')
  let outPath = join(__dirname, 'tmp-filter-out.mp3')
  try {
    let sr = 44100, dur = 10, n = sr * dur
    let ch = new Float32Array(n)
    for (let i = 0; i < n; i++) ch[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / sr)
    await audio.from([ch, new Float32Array(ch)], { sampleRate: sr }).save(srcPath)
    await runCli([srcPath, 'highpass', '80hz', 'trim', 'fade', '1', 'fade', '-1', 'save', outPath])
    let result = await audio(outPath)
    t.ok(result.duration > 5, `mp3 has audio: ${result.duration.toFixed(1)}s`)
  } finally {
    cleanup(srcPath); cleanup(outPath)
  }
})

// ── Per-op Help ──────────────────────────────────────────────────────────

test('parseArgs — per-op help: gain --help', t => {
  let r = parseArgs(['in.wav', 'gain', '--help'])
  t.is(r.helpOp, 'gain', 'helpOp set to gain')
  t.is(r.transforms.length, 0, 'no transforms parsed after help')
})

test('parseArgs — per-op help: highpass -h', t => {
  let r = parseArgs(['in.wav', 'highpass', '-h'])
  t.is(r.helpOp, 'highpass', 'helpOp for highpass')
})

test('parseArgs — per-sink help: save --help', t => {
  let r = parseArgs(['in.wav', 'save', '--help'])
  t.is(r.helpOp, 'save', 'helpOp for save sink')
})

test('op help — every op the library registers has help, and help names nothing else', t => {
  let ops = Object.keys(audio.op()).filter(k => !audio.op(k).hidden)
  t.is(ops.filter(k => !audio.op(k).help && !audio.op(k).plugin), [], 'a built-in op without help')
  t.is(Object.keys(HELP).filter(k => !ops.includes(k) && !isOpName(k) && !isVerb(k)), [], 'help for no op')
})

test('CLI — completions offer every op and stat the registry holds', async t => {
  let ops = (await runCliCapture(['--completions-list', '', ''])).split('\n')
  t.ok(ops.includes('compressor'), 'a plugin op')
  t.ok(['gain', 'split', 'master', 'save', 'record'].every(k => ops.includes(k)), 'built-in ops, methods, sinks and sources')
  t.ok(!ops.some(k => audio.op(k)?.hidden), 'no hidden op')
  let stats = (await runCliCapture(['--completions-list', 'stat', ''])).split('\n')
  t.is(Object.keys(audio.stat()).filter(k => !stats.includes(k)), [], 'every stat after stat')
})

test('CLI — per-op help output', async t => {
  let output = await runCliCapture(['gain', '--help'])
  t.ok(output.includes('gain'), 'shows gain in help')
  t.ok(output.includes('dB'), 'shows description')
})

test('CLI — plugin op help synthesized from param metadata', async t => {
  // regression: showOpHelp gated pluginHelp on stale `desc.module` (rename) —
  // every registry plugin printed "No help". Pin the `desc.plugin` path.
  let output = await runCliCapture(['compressor', '--help'])
  t.ok(output.includes('Plugin'), 'plugin help synthesized')
  t.ok(output.includes('threshold'), 'param table lists threshold')
  t.ok(output.includes('-60..0 dB'), 'param range + unit from metadata')
})

test('CLI — showUsage mentions every op with help', async t => {
  let output = await runCliCapture(['--help'])
  for (let [name, h] of Object.entries(HELP)) {
    if (name === 'filter') continue
    t.ok(output.includes(name), `help text includes ${name}`)
  }
})

// ── Macro System ─────────────────────────────────────────────────────────

test('CLI — copy range, paste at a position, then append the same clipboard', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'audio-clipboard-cli-'))
  const input = join(dir, 'in.wav'), output = join(dir, 'out.wav')
  try {
    const sr = 8000, pcm = Float32Array.from({ length: sr }, (_, i) => (i % 11 - 5) / 16)
    await audio.from([pcm], { sampleRate: sr }).save(input)
    await runCli([input, 'copy', '0.125s..0.375s', 'paste', '0.5s', 'paste', 'save', output])
    const original = (await (await audio(input)).read())[0], pasted = original.slice(1000, 3000)
    const expected = [...original.slice(0, 4000), ...pasted, ...original.slice(4000), ...pasted]
    const actual = (await (await audio(output)).read())[0]
    t.is(actual.length, expected.length)
    t.ok(actual.every((v, i) => Math.abs(v - expected[i]) < 1 / 32767), 'saved samples match both paste positions')
    const cutOutput = join(dir, 'cut.wav')
    await runCli([input, 'cut', '0.125s..0.375s', 'paste', '0s', 'save', cutOutput])
    const moved = (await (await audio(cutOutput)).read())[0]
    const cut = [...pasted, ...original.slice(0, 1000), ...original.slice(3000)]
    t.is(moved.length, cut.length)
    t.ok(moved.every((v, i) => Math.abs(v - cut[i]) < 1 / 32767), 'Cut and Paste move the range without losing samples')
    await t.rejects(() => runCli([input, 'paste', 'save', join(dir, 'invalid.wav')]), /clipboard/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('parseArgs — auto, enhance\'s name before, is the enhance op', t => {
  let r = parseArgs(['in.wav', 'auto', 'speech', 'save', 'out.wav'])
  t.is(r.transforms.map(x => x.name), ['enhance'], 'the op named as it is now')
  t.is(r.transforms[0].args, ['speech'], 'its arguments its own')
  t.ok(isOpName('auto'), 'still an op\'s name to the command line')
})

test('parseArgs — the edits file, --edits; --macro, its name before, still read', t => {
  let r = parseArgs(['in.wav', '--edits', 'recipe.json', 'save', 'out.wav'])
  t.is(r.edits, 'recipe.json', 'the edits file parsed')
  let said = [], error = console.error
  console.error = (...a) => said.push(a.join(' '))
  try {
    t.is(parseArgs(['in.wav', '--macro', 'old.json', 'save', 'out.wav']).edits, 'old.json', '--macro reads the same')
    parseArgs(['in.wav', '--macro', 'old.json', 'save', 'out.wav'])
  } finally { console.error = error }
  t.is(said, ['audio: --macro is --edits now; --macro goes with audio 3'], 'saying so once, on stderr')
})

test('CLI — --edits applies edits from JSON', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let macroPath = join(__dirname, 'tmp-macro.json')
  let outPath = join(__dirname, 'tmp-macro-out.wav')
  try {
    writeFileSync(macroPath, JSON.stringify([['gain', { value: -6 }]]))
    await runCli([lenaPath, '--edits', macroPath, 'save', outPath])
    let result = await audio(outPath)
    let orig = await (await audio(lenaPath)).stat('db')
    let peak = await result.stat('db')
    t.ok(Math.abs(peak - (orig - 6)) < 1, `macro gain applied (got ${peak.toFixed(1)}, expected ~${(orig - 6).toFixed(1)})`)
  } finally {
    cleanup(macroPath); cleanup(outPath)
  }
})

// An --edits file is a document as toJSON writes it (or its edits): read as audio(doc) reads one, -Infinity back from its
// { $number }, a later form refused before anything is written
test('CLI – an edits file as toJSON writes it: -Infinity read back; a later form refused', { timeout: 60000 }, async t => {
  let dir = mkdtempSync(join(tmpdir(), 'audio-macro-'))
  try {
    let input = join(dir, 'in.wav'), m = join(dir, 'm.json'), out = join(dir, 'out.wav')
    writeFileSync(input, await audio.from([tone(440, 0.1, 0.5, 44100)], { sampleRate: 44100 }).encode('wav'))
    let doc = JSON.parse(JSON.stringify((await audio(input)).gain(-Infinity)))
    writeFileSync(m, JSON.stringify(doc))
    await runCli([input, '--edits', m, 'save', out])
    t.ok((await (await audio(out)).read())[0].every(v => v === 0), 'gain(-Infinity) from the document: silence')
    writeFileSync(m, JSON.stringify(doc.edits))
    await runCli([input, '--edits', m, 'save', out, '--force'])
    t.ok((await (await audio(out)).read())[0].every(v => v === 0), 'its edits alone: the same')
    rmSync(out)
    writeFileSync(m, JSON.stringify({ ...doc, schemaVersion: 4 }))
    await t.rejects(() => runCli([input, '--edits', m, 'save', out]), /schemaVersion 4; audio \S+ reads schemaVersion 3 and earlier/)
    t.ok(!existsSync(out), 'nothing written')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('CLI — --edits combined with inline ops', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let macroPath = join(__dirname, 'tmp-macro2.json')
  let outPath = join(__dirname, 'tmp-macro2-out.wav')
  try {
    writeFileSync(macroPath, JSON.stringify([{ type: 'gain', args: [-3] }]))
    await runCli([lenaPath, 'gain', '-6', '--edits', macroPath, 'save', outPath])
    let result = await audio(outPath)
    let orig = await (await audio(lenaPath)).stat('db')
    let peak = await result.stat('db')
    t.ok(Math.abs(peak - (orig - 9)) < 1, `inline + macro: peak ≈ ${(orig - 9).toFixed(0)}dB (got ${peak.toFixed(1)})`)
  } finally {
    cleanup(macroPath); cleanup(outPath)
  }
})

// ── Pan / Pad CLI ────────────────────────────────────────────────────────

test('parseArgs — pan op', t => {
  let r = parseArgs(['in.wav', 'pan', '-0.5', 'save', 'out.wav'])
  t.is(r.transforms[0].name, 'pan', 'pan op parsed')
  t.is(r.transforms[0].args[0], -0.5, 'pan value')
})

test('parseArgs — pad op', t => {
  let r = parseArgs(['in.wav', 'pad', '1s', '2s', 'save', 'out.wav'])
  t.is(r.transforms[0].name, 'pad', 'pad op parsed')
  t.is(r.transforms[0].args[0], 1, 'before')
  t.is(r.transforms[0].args[1], 2, 'after')
})

test('op help — pan and pad have help', t => {
  t.ok(HELP.pan, 'pan help exists')
  t.ok(HELP.pad, 'pad help exists')
  t.ok(HELP.pan.desc, 'pan has description')
  t.ok(HELP.pad.desc, 'pad has description')
})

test('CLI — pad adds silence', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let outPath = join(__dirname, 'tmp-pad-out.wav')
  try {
    let orig = await audio(lenaPath)
    let origDur = orig.duration
    await runCli([lenaPath, 'pad', '1s', '0', 'save', outPath, '--force'])
    let result = await audio(outPath)
    t.ok(Math.abs(result.duration - (origDur + 1)) < 0.1, `duration increased by ~1s (got ${result.duration.toFixed(2)} from ${origDur.toFixed(2)})`)
  } finally { cleanup(outPath) }
})

test('CLI — insert/mix/crossfade/resample execute end-to-end', { timeout: 60000 }, async t => {
  let dir = mkdtempSync(join(tmpdir(), 'audio-cli-ops-'))
  let sr = 44100
  let rms = a => Math.sqrt(a.reduce((s, x) => s + x * x, 0) / a.length)
  try {
    let aPath = join(dir, 'a.wav'), bPath = join(dir, 'b.wav')
    await audio.from([tone(440, 1, 0.4)], { sampleRate: sr }).save(aPath)
    await audio.from([tone(880, 0.5, 0.4)], { sampleRate: sr }).save(bPath)

    // insert — b spliced into a at 0.5s, length grows
    let insOut = join(dir, 'ins.wav')
    await runCli([aPath, 'insert', bPath, '0.5s', '--force', 'save', insOut])
    let ins = await audio(insOut)
    t.ok(Math.abs(ins.duration - 1.5) < 0.01, `insert: 1s + 0.5s = ${ins.duration.toFixed(3)}s`)

    // mix — overlay, length stays max(a, b)
    let mixOut = join(dir, 'mix.wav')
    await runCli([aPath, 'mix', bPath, '--force', 'save', mixOut])
    let mixed = await audio(mixOut)
    t.ok(Math.abs(mixed.duration - 1) < 0.01, `mix: duration stays 1s (${mixed.duration.toFixed(3)})`)
    let pcm = await mixed.read()
    let firstHalf = rms(pcm[0].subarray(0, Math.round(sr * 0.45)))
    let secondHalf = rms(pcm[0].subarray(Math.round(sr * 0.55)))
    t.ok(firstHalf > secondHalf * 1.2, `overlap region louder (${firstHalf.toFixed(3)} vs ${secondHalf.toFixed(3)})`)

    // crossfade — a into b with 0.2s overlap
    let xfOut = join(dir, 'xf.wav')
    await runCli([aPath, 'crossfade', bPath, '0.2s', '--force', 'save', xfOut])
    let xf = await audio(xfOut)
    t.ok(Math.abs(xf.duration - 1.3) < 0.02, `crossfade: 1 + 0.5 − 0.2 = ${xf.duration.toFixed(3)}s`)

    // resample — sample rate conversion, duration preserved
    let rsOut = join(dir, 'rs.wav')
    await runCli([aPath, 'resample', '22050', '--force', 'save', rsOut])
    let rs = await audio(rsOut)
    t.is(rs.sampleRate, 22050, 'resampled rate')
    t.ok(Math.abs(rs.duration - 1) < 0.01, `duration preserved (${rs.duration.toFixed(3)}s)`)

    // resample up: linear unless asked for the sinc by name (type:sinc), which is another file; a type it does not know fails
    let up = join(dir, 'up.wav'), upSinc = join(dir, 'up-sinc.wav')
    await runCli([aPath, 'resample', '96000', '--force', 'save', up])
    await runCli([aPath, 'resample', '96000', 'type:sinc', '--force', 'save', upSinc])
    let [lin] = await (await audio(up)).read(), sn = await audio(upSinc), [sinc] = await sn.read()
    t.is(sn.sampleRate, 96000, 'type:sinc: the rate asked')
    t.is(sinc.length, lin.length, 'type:sinc: as long as the linear one')
    t.ok(sinc.some((v, i) => Math.abs(v - lin[i]) > 1e-4), 'type:sinc: other samples than the linear read gives')
    let bad = await runCli([aPath, 'resample', '96000', 'type:nope', '--force', 'save', join(dir, 'no.wav')]).then(() => null, e => e)
    t.ok(/unknown type/.test(String(bad?.message ?? bad)), 'an unknown type is refused')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ── Glob / Batch ─────────────────────────────────────────────────────────

test('parseArgs — glob source preserved', t => {
  let r = parseArgs(['*.wav', 'gain', '-3', 'save', '{name}.out.wav'])
  t.is(r.source, '*.wav', 'glob preserved as source')
  t.is(r.sink.args[0], '{name}.out.wav', 'template sink')
})

test('CLI — batch glob processes multiple files', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let { copyFileSync } = await import('fs')
  let src1 = join(__dirname, 'tmp-batch-a.wav')
  let src2 = join(__dirname, 'tmp-batch-b.wav')
  let out1 = join(__dirname, 'tmp-batch-a.done.wav')
  let out2 = join(__dirname, 'tmp-batch-b.done.wav')
  try {
    copyFileSync(lenaPath, src1)
    copyFileSync(lenaPath, src2)
    await runCli(['test/tmp-batch-?.wav', 'gain', '-3', 'save', 'test/{name}.done.wav'])
    let a = await audio(out1), b = await audio(out2)
    t.ok(a.duration > 0, 'first output has audio')
    t.ok(b.duration > 0, 'second output has audio')
  } finally {
    cleanup(src1); cleanup(src2); cleanup(out1); cleanup(out2)
  }
})

test('CLI — batch template {name} and {ext}', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let { copyFileSync } = await import('fs')
  let src1 = join(__dirname, 'tmp-btpl-a.wav')
  let src2 = join(__dirname, 'tmp-btpl-b.wav')
  let out1 = join(__dirname, 'tmp-btpl-a.clean.wav')
  let out2 = join(__dirname, 'tmp-btpl-b.clean.wav')
  try {
    copyFileSync(lenaPath, src1)
    copyFileSync(lenaPath, src2)
    await runCli(['test/tmp-btpl-?.wav', 'normalize', 'save', 'test/{name}.clean.{ext}'])
    let a = await audio(out1), b = await audio(out2)
    t.ok(a.duration > 0, 'template output 1 created')
    t.ok(b.duration > 0, 'template output 2 created')
  } finally {
    cleanup(src1); cleanup(src2); cleanup(out1); cleanup(out2)
  }
})

test('CLI — batch errors on existing output without --force (non-TTY)', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let { copyFileSync } = await import('fs')
  let src1 = join(__dirname, 'tmp-bforce-a.wav')
  let src2 = join(__dirname, 'tmp-bforce-b.wav')
  let out1 = join(__dirname, 'tmp-bforce-a.done.wav')
  let out2 = join(__dirname, 'tmp-bforce-b.done.wav')
  try {
    copyFileSync(lenaPath, src1)
    copyFileSync(lenaPath, src2)
    await runCli(['test/tmp-bforce-?.wav', 'gain', '-3', 'save', 'test/{name}.done.wav', '--force'])
    try {
      await runCli(['test/tmp-bforce-?.wav', 'gain', '-3', 'save', 'test/{name}.done.wav'])
      t.fail('should have thrown — output already exists and stdin is non-TTY')
    } catch (e) {
      t.ok(e.message.includes('--force'), 'error tells the user to use --force')
    }
  } finally {
    cleanup(src1); cleanup(src2); cleanup(out1); cleanup(out2)
  }
})

test('CLI — batch --force overwrites', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let { copyFileSync } = await import('fs')
  let src1 = join(__dirname, 'tmp-bf2-a.wav')
  let src2 = join(__dirname, 'tmp-bf2-b.wav')
  let out1 = join(__dirname, 'tmp-bf2-a.done.wav')
  let out2 = join(__dirname, 'tmp-bf2-b.done.wav')
  try {
    copyFileSync(lenaPath, src1)
    copyFileSync(lenaPath, src2)
    await runCli(['test/tmp-bf2-?.wav', 'gain', '-3', 'save', 'test/{name}.done.wav'])
    await runCli(['test/tmp-bf2-?.wav', 'gain', '-6', 'save', 'test/{name}.done.wav', '--force'])
    let a = await audio(out1), b = await audio(out2)
    t.ok(a.duration > 0, 'overwritten output 1 valid')
    t.ok(b.duration > 0, 'overwritten output 2 valid')
  } finally {
    cleanup(src1); cleanup(src2); cleanup(out1); cleanup(out2)
  }
})

test('CLI — overwrite: non-TTY stdin errors without --force', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let { copyFileSync } = await import('fs')
  let outPath = join(__dirname, 'tmp-ow-silent.wav')
  try {
    copyFileSync(lenaPath, outPath)
    try {
      await runCli([lenaPath, 'gain', '-3', 'save', outPath])
      t.fail('should have thrown — output already exists and stdin is non-TTY')
    } catch (e) {
      t.ok(e.message.includes('--force'), 'error tells the user to use --force')
    }
  } finally { cleanup(outPath) }
})

test('CLI — overwrite: --force skips prompt entirely', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let { copyFileSync } = await import('fs')
  let outPath = join(__dirname, 'tmp-ow-force.wav')
  try {
    copyFileSync(lenaPath, outPath)
    await runCli([lenaPath, 'gain', '-3', 'save', outPath, '--force'])
    let a = await audio(outPath)
    t.ok(a.duration > 0, '--force overwrote without prompt')
  } finally { cleanup(outPath) }
})

test('CLI — split saves multiple files', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let out1 = join(__dirname, 'tmp-split-1.wav')
  let out2 = join(__dirname, 'tmp-split-2.wav')
  try {
    await runCli([lenaPath, 'split', '6', 'save', join(__dirname, 'tmp-split-{i}.wav'), '--force'])
    let a1 = await audio(out1)
    let a2 = await audio(out2)
    t.ok(a1.duration > 5 && a1.duration < 7, `part 1 ≈ 6s (${a1.duration.toFixed(1)})`)
    t.ok(a2.duration > 5 && a2.duration < 7, `part 2 ≈ 6s (${a2.duration.toFixed(1)})`)
  } finally {
    cleanup(out1); cleanup(out2)
  }
})

test('CLI — glob no matches throws', async t => {
  try {
    await runCli(['test/nonexistent-glob-*.wav', 'gain', '-3', 'save', 'out.wav'])
    t.fail('should have thrown')
  } catch (e) {
    t.ok(e.message.includes('No files matching') || e.stderr?.includes('No files matching'), 'error mentions no matches')
  }
})

// ── CLI Execution — Remaining Ops (actual file processing) ──────────────

test('CLI — stretch 0.75x shortens duration', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let outPath = join(__dirname, 'tmp-cli-stretch.wav')
  try {
    let orig = await audio(lenaPath)
    await runCli([lenaPath, 'stretch', '0.75', 'save', outPath, '--force'])
    let result = await audio(outPath)
    let ratio = result.duration / orig.duration
    t.ok(Math.abs(ratio - 0.75) < 0.1, `stretch 0.75: dur ratio ${ratio.toFixed(2)} ≈ 0.75`)
  } finally { cleanup(outPath) }
})

test('CLI — pitch shift +5 semitones', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let outPath = join(__dirname, 'tmp-cli-pitch.wav')
  try {
    await runCli([lenaPath, 'pitch', '5', 'save', outPath, '--force'])
    let result = await audio(outPath)
    t.ok(result.duration > 0, 'pitch-shifted file produced')
  } finally { cleanup(outPath) }
})

test('CLI — dither to 16-bit', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let outPath = join(__dirname, 'tmp-cli-dither.wav')
  try {
    await runCli([lenaPath, 'dither', '16', 'save', outPath, '--force'])
    let result = await audio(outPath)
    t.ok(result.duration > 0, 'dithered file produced')
  } finally { cleanup(outPath) }
})

test('CLI — crossfeed', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let srcPath = join(__dirname, 'tmp-cli-crossfeed-src.wav')
  let outPath = join(__dirname, 'tmp-cli-crossfeed.wav')
  try {
    let sr = 44100, n = sr * 2
    let L = new Float32Array(n), R = new Float32Array(n)
    for (let i = 0; i < n; i++) { L[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / sr); R[i] = 0 }
    await audio.from([L, R], { sampleRate: sr }).save(srcPath)
    await runCli([srcPath, 'crossfeed', 'save', outPath, '--force'])
    let result = await audio(outPath)
    t.ok(result.duration > 0, 'crossfeed processed')
    t.is(result.channels, 2, 'stereo preserved')
  } finally { cleanup(srcPath); cleanup(outPath) }
})

test('CLI: vocals remove keeps the sides, not an empty file', async t => {
  let srcPath = join(__dirname, 'tmp-cli-vocals-remove-src.wav')
  let outPath = join(__dirname, 'tmp-cli-vocals-remove.wav')
  try {
    let c = tone(440, 1, 0.4), s = tone(2000, 1, 0.2)
    await audio.from([c.map((v, i) => v + s[i]), c.map((v, i) => v - s[i])], { sampleRate: 44100 }).save(srcPath)
    await runCli([srcPath, 'vocals', 'remove', 'save', outPath, '--force'])
    let [l] = await (await audio(outPath)).read()
    t.is(l.length, s.length, 'all of it')
    let d = 0
    for (let i = 0; i < s.length; i++) d = Math.max(d, Math.abs(l[i] - s[i]))
    t.ok(d < 1e-3, `the side signal, to 16-bit rounding: max |d| ${d.toExponential(1)}`)
  } finally { cleanup(srcPath); cleanup(outPath) }
})

test('CLI — vocals isolate', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let srcPath = join(__dirname, 'tmp-cli-vocals-src.wav')
  let outPath = join(__dirname, 'tmp-cli-vocals.wav')
  try {
    let sr = 44100, n = sr * 2
    let c = new Float32Array(n), s = new Float32Array(n)
    for (let i = 0; i < n; i++) { c[i] = 0.4 * Math.sin(2 * Math.PI * 440 * i / sr); s[i] = 0.2 * Math.sin(2 * Math.PI * 2000 * i / sr) }
    let L = new Float32Array(n), R = new Float32Array(n)
    for (let i = 0; i < n; i++) { L[i] = c[i] + s[i]; R[i] = c[i] - s[i] }
    await audio.from([L, R], { sampleRate: sr }).save(srcPath)
    await runCli([srcPath, 'vocals', 'save', outPath, '--force'])
    let result = await audio(outPath)
    t.ok(result.duration > 0, 'vocals isolate processed')
  } finally { cleanup(srcPath); cleanup(outPath) }
})

test('CLI — allpass filter', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let outPath = join(__dirname, 'tmp-cli-allpass.wav')
  try {
    await runCli([lenaPath, 'allpass', '1khz', 'save', outPath, '--force'])
    let result = await audio(outPath)
    t.ok(result.duration > 0, 'allpass processed')
  } finally { cleanup(outPath) }
})

test('CLI — speed 2x', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let outPath = join(__dirname, 'tmp-cli-speed.wav')
  try {
    let orig = await audio(lenaPath)
    await runCli([lenaPath, 'speed', '2', 'save', outPath, '--force'])
    let result = await audio(outPath)
    t.ok(Math.abs(result.duration - orig.duration / 2) < 0.1, `speed 2x halves duration: ${result.duration.toFixed(2)} ≈ ${(orig.duration / 2).toFixed(2)}`)
  } finally { cleanup(outPath) }
})

test('CLI — pan full-left', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let srcPath = join(__dirname, 'tmp-cli-pan-src.wav')
  let outPath = join(__dirname, 'tmp-cli-pan.wav')
  try {
    let sr = 44100, n = sr * 2, L = new Float32Array(n), R = new Float32Array(n)
    for (let i = 0; i < n; i++) { L[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / sr); R[i] = 0.5 * Math.sin(2 * Math.PI * 660 * i / sr) }
    await audio.from([L, R], { sampleRate: sr }).save(srcPath)
    await runCli([srcPath, 'pan', '-1', 'save', outPath, '--force'])
    let result = await audio(outPath)
    t.is(result.channels, 2, 'stereo')
    let pcm = await result.read()
    let rPeak = 0
    for (let i = 0; i < pcm[1].length; i++) rPeak = Math.max(rPeak, Math.abs(pcm[1][i]))
    t.ok(rPeak < 0.1, `right silenced: peak ${rPeak.toFixed(3)}`)
  } finally { cleanup(srcPath); cleanup(outPath) }
})

test('CLI — lowpass filter', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let outPath = join(__dirname, 'tmp-cli-lp.wav')
  try {
    await runCli([lenaPath, 'lowpass', '1khz', 'save', outPath, '--force'])
    let result = await audio(outPath)
    t.ok(result.duration > 0, 'lowpass processed')
  } finally { cleanup(outPath) }
})

test('CLI — eq peak boost', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let outPath = join(__dirname, 'tmp-cli-eq.wav')
  try {
    await runCli([lenaPath, 'eq', '1khz', '6', 'save', outPath, '--force'])
    let result = await audio(outPath)
    t.ok(result.duration > 0, 'eq processed')
  } finally { cleanup(outPath) }
})

test('CLI — crop subrange', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let outPath = join(__dirname, 'tmp-cli-crop.wav')
  try {
    await runCli([lenaPath, 'crop', '2s..5s', 'save', outPath, '--force'])
    let result = await audio(outPath)
    t.ok(Math.abs(result.duration - 3) < 0.1, `cropped to 3s (got ${result.duration.toFixed(2)})`)
  } finally { cleanup(outPath) }
})

test('CLI — remove subrange', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let outPath = join(__dirname, 'tmp-cli-remove.wav')
  try {
    let orig = await audio(lenaPath)
    await runCli([lenaPath, 'remove', '2s..5s', 'save', outPath, '--force'])
    let result = await audio(outPath)
    t.ok(Math.abs(result.duration - (orig.duration - 3)) < 0.1, `removed 3s: ${result.duration.toFixed(2)} ≈ ${(orig.duration - 3).toFixed(2)}`)
  } finally { cleanup(outPath) }
})

test('CLI — repeat doubles duration', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let outPath = join(__dirname, 'tmp-cli-repeat.wav')
  try {
    let orig = await audio(lenaPath)
    await runCli([lenaPath, 'repeat', '1', 'save', outPath, '--force'])
    let result = await audio(outPath)
    t.ok(Math.abs(result.duration - orig.duration * 2) < 0.1, `repeat 1 doubles: ${result.duration.toFixed(2)} ≈ ${(orig.duration * 2).toFixed(2)}`)
  } finally { cleanup(outPath) }
})

test('CLI — bare range scopes save (crops on save)', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let outPath = join(__dirname, 'tmp-cli-range-save.wav')
  try {
    await runCli([lenaPath, '1s..3s', 'save', outPath, '--force'])
    let result = await audio(outPath)
    t.ok(Math.abs(result.duration - 2) < 0.1, `range scopes save to 2s (got ${result.duration.toFixed(2)})`)
  } finally { cleanup(outPath) }
})

test('CLI — save - writes to stdout', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let { stdout } = await runCli([lenaPath, 'save', '-'])
  // wav header begins with 'RIFF'
  t.ok(stdout.startsWith('RIFF'), 'stdout has WAV RIFF header')
})


// ── Bug-fix regression tests (audit: strict value parsing, negative durations/ranges, ──
// ── play-sink error handling, batch pattern guard) ──────────────────────────────────

test('parseValue — rejects malformed numeric value instead of silently NaN-ing', t => {
  t.throws(() => parseValue('1.2.3db'), /invalid value '1\.2\.3db'/, `1.2.3db rejected`)
  t.throws(() => parseValue('1.2.3hz'), /invalid value/, `1.2.3hz rejected`)
  t.throws(() => parseValue('1.2.3khz'), /invalid value/, `1.2.3khz rejected`)
  t.throws(() => parseValue('1.2.3s'), /invalid value/, `1.2.3s rejected`)
  t.throws(() => parseValue('1.2.3'), /invalid value/, `bare 1.2.3 rejected`)
})

test('parseValue — negative durations parse (fade-out shorthand)', t => {
  t.is(parseValue('-1s'), -1, '-1s')
  t.is(parseValue('-0.5s'), -0.5, '-0.5s')
  t.is(parseValue('-500ms'), -0.5, '-500ms')
  t.is(parseValue('-1.5s'), -1.5, '-1.5s')
})

test('parseValue — leading-dot decimals still parse (unaffected by strict-number fix)', t => {
  t.is(parseValue('.2s'), 0.2, '.2s')
  t.is(parseValue('.5'), 0.5, 'bare .5')
})

test('parseArgs — "fade .2s -1s cos" (documented HELP.fade example) parses correctly', t => {
  let r = parseArgs(['in.wav', 'fade', '.2s', '-1s', 'cos', 'save', 'out.wav'])
  t.is(r.transforms.length, 2, 'expands to fade-in + fade-out')
  t.is(r.transforms[0].name, 'fade')
  t.is(r.transforms[0].args[0], 0.2, 'fade-in duration 0.2s')
  t.is(r.transforms[0].curve, 'cos', 'fade-in curve cos (not swallowed by the -1s bug)')
  t.is(r.transforms[1].args[0], -1, 'fade-out duration -1s (not left as the string "-1s")')
  t.is(r.transforms[1].curve, 'cos', 'fade-out curve cos')
})

test('parseArgs — negative-anchored range "-1s.." is not misclassified as a flag', t => {
  let r = parseArgs(['in.wav', '-1s..', 'save', 'out.wav'])
  t.ok(r.range, 'range parsed (not "Unknown flag: -1s..")')
  t.is(r.range.offset, -1, 'offset -1 (resolved from-end later, against known duration)')
  t.is(r.range.duration, undefined, 'open-ended')
})

test('parseArgs — negative-anchored range "-5s..-1s"', t => {
  let r = parseArgs(['in.wav', '-5s..-1s', 'save', 'out.wav'])
  t.ok(r.range, 'range parsed')
  t.is(r.range.offset, -5)
  t.is(r.range.duration, 4)
})

test('opsLabel — silent-e verbs gerund correctly (write → Writing, not Writeing)', t => {
  t.same(opsLabel([{ name: 'write' }]), ['Writing'])
  t.same(opsLabel([{ name: 'transform' }]), ['Transforming'])
  t.same(opsLabel([{ name: 'gain' }]), ['Applying gain'], 'explicit GERUNDS entry still wins')
})

test('CLI — end-to-end: -1s.. saves the last second (resolves from-end against real duration)', async t => {
  let fixture = join(__dirname, 'fixture.wav')
  let { existsSync } = await import('fs')
  if (!existsSync(fixture)) { t.skip('fixture.wav not available'); return }
  let outPath = join(__dirname, 'tmp-cli-neg-range.wav')
  try {
    await runCli([fixture, '-1s..', 'save', outPath, '--force'])
    let result = await audio(outPath)
    t.ok(Math.abs(result.duration - 1) < 0.1, `~1s saved from a 2s fixture (got ${result.duration.toFixed(2)}s)`)
  } finally { cleanup(outPath) }
})

test('CLI — gain with a malformed value errors instead of writing a zeroed file', async t => {
  let fixture = join(__dirname, 'fixture.wav')
  let { existsSync } = await import('fs')
  if (!existsSync(fixture)) { t.skip('fixture.wav not available'); return }
  let outPath = join(__dirname, 'tmp-cli-gain-garbage.wav')
  cleanup(outPath)
  try {
    await runCli([fixture, 'gain', '1.2.3db', 'save', outPath, '--force'])
    t.fail('should have thrown')
  } catch (e) {
    t.ok(e.message.includes("invalid value"), 'error mentions the invalid value, not a silent NaN')
  }
  t.ok(!existsSync(outPath), 'output file was never written (no zeroed-out corruption)')
})

test('CLI — play with a missing source exits nonzero with a formatted error (not silent exit 0)', async t => {
  try {
    await runCli(['/nonexistent-play-source-xyz.wav', 'play'])
    t.fail('should have thrown')
  } catch (e) {
    t.ok(e.message.includes('audio:'), 'stderr carries the formatted "audio: <message>" error')
    t.ok(e.message.includes('ENOENT'), 'error mentions the underlying decode failure')
  }
})

test('CLI — play: op-application failure during playback errors instead of crashing', async t => {
  let fixture = join(__dirname, 'fixture.wav')
  let { existsSync } = await import('fs')
  if (!existsSync(fixture)) { t.skip('fixture.wav not available'); return }
  try {
    await runCli([fixture, 'mix', '/nonexistent-mix-source.wav', 'play'])
    t.fail('should have thrown')
  } catch (e) {
    t.ok(e.message.includes('audio:'), 'formatted error, not a raw uncaught stack trace')
    t.ok(!e.message.includes('\n    at '), 'no Node stack trace lines in the child\'s stderr')
  }
})

test('CLI — batch without {name}/{ext} in the save pattern errors (would otherwise clobber)', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let { copyFileSync, existsSync } = await import('fs')
  let src1 = join(__dirname, 'tmp-bnoname-a.wav')
  let src2 = join(__dirname, 'tmp-bnoname-b.wav')
  let out = join(__dirname, 'tmp-bnoname-out.wav')
  try {
    copyFileSync(lenaPath, src1)
    copyFileSync(lenaPath, src2)
    try {
      await runCli(['test/tmp-bnoname-?.wav', 'gain', '-3', 'save', 'test/tmp-bnoname-out.wav', '--force'])
      t.fail('should have thrown — literal pattern with 2 matched files')
    } catch (e) {
      t.ok(e.message.includes('{name}'), 'error names the missing {name} placeholder')
    }
  } finally { cleanup(src1); cleanup(src2); cleanup(out) }
})

test('CLI – a plugin\'s value with a unit reaches its parameter in the unit the parameter declares', { timeout: 60000 }, async t => {
  // the compressor's attack and release are in ms (unit: 'ms'), the delay's time in s (unit: 's'); the built-ins take s, Hz, dB
  const dir = mkdtempSync(join(tmpdir(), 'audio-units-cli-'))
  const input = join(dir, 'in.wav')
  try {
    const sr = 16000, pcm = Float32Array.from({ length: sr / 2 }, (_, i) => (i < sr / 4 ? 0.01 : 0.6) * Math.sin(2 * Math.PI * 440 * i / sr))
    await audio.from([pcm], { sampleRate: sr }).save(input)
    // every render through the CLI, the plain numbers (in the parameter's own unit) the reference: the plugins stay
    // unloaded here, where the docs coverage test counts the built-ins
    const cli = async (...args) => {
      let out = join(dir, `${args.join('-').replace(/[^\w-]/g, '_')}.wav`)
      await runCli([input, ...args, 'save', out])
      return (await (await audio(out)).read())[0]
    }
    const near = (a, b) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= 1 / 32767)   // the 16-bit file's step
    const ms = await cli('compressor', 'attack:10', 'release:200')
    for (let args of [['attack:10ms', 'release:200ms'], ['attack:0.01s', 'release:0.2s']])
      t.ok(near(await cli('compressor', ...args), ms), `compressor ${args.join(' ')}: attack 10 ms, release 200 ms`)
    t.ok(!near(ms, await cli('compressor', 'attack:0.1', 'release:1')), 'not the 0.1 ms and 1 ms the seconds were held to')
    const s = await cli('delay', 'time:0.25')
    t.ok(near(await cli('delay', 'time:250ms'), s), 'delay time:250ms: 0.25 s')
    t.ok(near(await cli('delay', '250ms'), s), 'delay 250ms, positional: 0.25 s')
    await t.rejects(() => runCli([input, 'compressor', 'attack:3db', 'save', join(dir, 'no.wav')]), /compressor: attack takes ms, not '3db'/, 'a level to a time: an error naming the op, the parameter and its unit')
    t.ok(!existsSync(join(dir, 'no.wav')), 'and nothing written')
    let ops = parseArgs([input, 'fade', '500ms', 'crop', '1s..10s', 'highpass', '80hz']).transforms
    t.is(ops.map(o => [o.name, o.args, o.offset ?? null, o.duration ?? null]), [['fade', [0.5], null, null], ['fade', [-0.5], null, null], ['crop', [], 1, 9], ['highpass', [80], null, null]], 'the built-ins as before: s, Hz')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('CLI — batch with a literal pattern is fine for a single matched file', async t => {
  if (!lenaPath) { t.skip('audio-lena not available'); return }
  let { copyFileSync, existsSync } = await import('fs')
  let src1 = join(__dirname, 'tmp-bsingle-a.wav')
  let out = join(__dirname, 'tmp-bsingle-out.wav')
  try {
    copyFileSync(lenaPath, src1)
    await runCli(['test/tmp-bsingle-a.wav', 'gain', '-3', 'save', 'test/tmp-bsingle-out.wav', '--force'])
    t.ok(existsSync(out), 'single-file batch with a literal pattern still writes its output')
  } finally { cleanup(src1); cleanup(out) }
})


// ── Helper Functions ─────────────────────────────────────────────────────

// stdin is never the runner's: from a terminal the CLI would see a TTY there and ask (Overwrite? [Y/n]), and wait
function runCli(args) {
  return new Promise((resolve, reject) => {
    let proc = spawn('node', [binPath, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd: projectRoot
    })
    let stdout = '', stderr = ''
    proc.stdout?.on('data', d => stdout += d)
    proc.stderr?.on('data', d => stderr += d)
    proc.on('close', code => {
      if (code === 0) resolve({ stdout, stderr })
      else reject(new Error(`CLI exited with code ${code}\nstderr: ${stderr}`))
    })
    proc.on('error', reject)
  })
}

/** Run the CLI with `input` piped into stdin; resolves regardless of exit code. */
function runPiped(args, input) {
  return new Promise((resolve, reject) => {
    let proc = spawn('node', [binPath, ...args], { stdio: ['pipe', 'pipe', 'pipe'], cwd: projectRoot })
    let stdout = '', stderr = ''
    proc.stdout.on('data', d => stdout += d)
    proc.stderr.on('data', d => stderr += d)
    proc.on('close', code => resolve({ code, stdout, stderr }))
    proc.on('error', reject)
    proc.stdin.end(input)
  })
}

function runCliCapture(args) {
  return new Promise((resolve, reject) => {
    let proc = spawn('node', [binPath, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd: projectRoot
    })
    let output = ''
    proc.stdout?.on('data', d => output += d)
    proc.stderr?.on('data', d => output += d)
    proc.on('close', () => resolve(output))
    proc.on('error', reject)
  })
}

function cleanup(path) {
  try { unlinkSync(path) } catch {}
}


// ── Heavy (forked — runs in worker, last so parallel output streams first) ──

test('API — filter + mp3 encode (large, >28min stereo 48kHz)', { fork: true, timeout: 300000, skip: !process.env.CI }, async t => {
  let { default: audio } = await import('./audio.js')
  let { join } = await import('path')
  let { unlinkSync } = await import('fs')
  let outPath = join(process.cwd(), 'test', 'tmp-filter-large.mp3')
  try {
    let sr = 48000, dur = 1800, n = sr * dur
    let ch = new Float32Array(n)
    for (let i = 0; i < n; i++) ch[i] = 0.3 * Math.sin(2 * Math.PI * 440 * i / sr)
    let a = audio.from([ch, new Float32Array(ch)], { sampleRate: sr })
    a.highpass(50)
    a.trim()
    a.fade(2)
    a.fade(-2)
    await a.save(outPath)
    let result = await audio(outPath)
    t.ok(result.duration > 1700, `mp3 duration: ${result.duration.toFixed(0)}s`)
  } finally {
    try { unlinkSync(outPath) } catch {}
  }
})

test('docs coverage — every public op has help, a gerund label, and a README mention', t => {
  let readme = readFileSync(join(projectRoot, 'README.md'), 'utf8')
  for (let [name, desc] of Object.entries(audio.op())) {
    if (desc.hidden) continue
    let h = desc.help || HELP[name]
    t.ok(h, `${name}: CLI help present`)
    if (h && h.kind !== 'sink' && h.kind !== 'source') t.ok(h.label, `${name}: gerund label`)
    t.ok(readme.includes('.' + name + '(') || readme.includes('`' + name), `${name}: README documents it`)
  }
})
