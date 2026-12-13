# audio [![test](https://github.com/audiojs/audio/actions/workflows/test.yml/badge.svg)](https://github.com/audiojs/audio/actions/workflows/test.yml) [![npm](https://img.shields.io/npm/v/audio?color=white)](https://npmjs.org/package/audio)

_High-level audio manipulations: loading, playback, analysis and editing. 140+ plugins: denoise, dynamics, EQ, filters, effects, reverb, time and pitch, spatial, synthesis, music analysis._

<!-- <img src="docs/preview.svg?v=1" alt="Audiojs demo" width="540"> -->

* **Any Format** — fast [wasm codecs](https://github.com/audiojs/decode), no ffmpeg.
* **Non-destructive** — virtual edits, infinite undo, instant clone.
* **Stream-first** — playback/encode during decode, realtime editing.
* **Paged** — no 2Gb memory limit: a 2.4Gb render streams without being held whole, pages past a memory budget evict to OPFS.
* **Analysis** — loudness, spectrum, beats, pitch, chords, key.
* **Modular** – pluggable ops, tree-shakable.
* **CLI** — playback, batch processing, scripting, unix pipes, tab completion.
* **Cross-platform** — browsers, node, deno, bun.

<!--
* [Architecture](docs/architecture.md) – stream-first design, pages & blocks, non-destructive editing, plan compilation
* [Plugins](docs/plugins.md) – custom ops, stats, descriptors (process, plan, resolve, call), persistent ctx
-->
<div align=center>

<br>
<a href="https://www.npmjs.com/package/audio"><img src="https://raw.githubusercontent.com/audiojs/.github/main/profile/terminal.svg" alt="npm install audio"></a>

#### [Start](#start)&nbsp;&nbsp;&nbsp;[Recipes](#recipes)&nbsp;&nbsp;&nbsp;[API](#api)&nbsp;&nbsp;&nbsp;[CLI](#cli)&nbsp;&nbsp;&nbsp;[FAQ](#faq)&nbsp;&nbsp;&nbsp;[Plugins](docs/plugins.md)&nbsp;&nbsp;&nbsp;[Architecture](docs/architecture.md)&nbsp;&nbsp;&nbsp;[Comparison](docs/comparison.md)&nbsp;&nbsp;&nbsp;[RX 12](docs/rx.md)

</div>


## Start

### Node

`npm i audio`

```js
import audio from 'audio'

let song = audio('song.mp3')
song.play()                                  // the speakers, as a page plays it: no ffmpeg, no player to spawn
song.pause(); song.seek(60); song.resume()

let voice = audio('voice.wav').trim().normalize('podcast')
await voice.save('clean.mp3')
let { pass, rules } = await voice.check('podcast')  // each rule of Apple's spec, measured
```

### Browser

```html
<script type="module">
  import audio from 'https://esm.sh/audio'
  audio('./song.mp3').trim().normalize().fade(0.5, 2).clip({ at: 60, duration: 30 }).play()
</script>
```

### `Audio` anywhere

```js
import 'audio/polyfill'          // the page's HTMLAudioElement, in Node, Bun and Deno
let song = new Audio('song.mp3')
song.onended = () => console.log('done')
await song.play()
song.currentTime = 30; song.volume = 0.5; song.loop = true
```

Events, their order, promises and errors as Chromium's own element has them, compared observation by observation ([test/polyfill.js](test/polyfill.js)). `import { Audio } from 'audio/polyfill'` leaves the global alone.

### CLI

```sh
npm i -g audio # or: npx audio …
audio voice.wav trim normalize podcast save clean.mp3
audio clean.mp3 check podcast
#   Apple Podcasts  https://podcasters.apple.com/support/893-audio-requirements
#   ✓ Loudness     -16.44 LUFS  -17 to -15 recommended
#   ✓ True peak     -1.18 dBTP  ≤ -1 recommended
#   pass
```

A fail exits 1, so the same line guards a build: [Check in CI](#check-in-ci).

### Skill

```sh
npx skills add audiojs/audio
```

### MCP

```sh
npx add-mcp "npx -y audio --mcp"  # asks which of your agents: Claude Code, Codex, Cursor, Gemini CLI, Kimi Code, Pi, OpenCode, Zed…
```

`Prompt: make ~/Desktop/interview.m4a podcast-ready and tell me the loudness before and after`

One agent at a time: `claude mcp add audio -- npx -y audio --mcp`, `qwen mcp add audio npx -y audio --mcp`, `droid mcp add audio "npx -y audio --mcp"`.

### The editor and agents

```sh
npx audio --bridge
# audio bridge on http://127.0.0.1:7777
#
#   key     3e37b8c61acf5b50f010852168f4843d
#   agents  Claude Code, Codex, Pi, Kimi Code
#
#   In the editor opened with ?ui={"agent":true}, paste the key in the line under the code, then Connect. It stays the same next time.
```

Open the [editor with its agent line](https://audio.js.org/audio/app/?ui=%7B%22agent%22:true%7D), every edit of it a line of `audio` code, and connect it to the bridge with the key (once: the bridge keeps it), and the line under its code runs an agent of yours, which measures, looks at, edits and plays the sound open there, and finds which edit did what: it measures the sound before and after each, and what each took out; its conversations are kept, each with the agent, and its model, picked under the line. The bridge finds Claude Code, Codex, Pi, Gemini CLI, Qwen Code, Kimi Code, OpenCode, Kilo Code, Cline, Goose, Factory Droid, Cursor, Augment, Kiro and Mistral Vibe on PATH; any other that speaks [ACP](https://agentclientprotocol.com/get-started/registry) runs by its command line, `--agent "my-agent --acp"`.

Any MCP agent gets the editor's tools (`state`, `measure`, `look`, `edit`, `select`, `play`, `check`, …), the running bridge found by itself: `npx add-mcp "npx -y audio --mcp --editor"`.

An agent thinks with the model its own settings name: Pi takes local ones for good from `ollama launch pi --config`; Claude Code takes any Anthropic-compatible endpoint from the bridge's environment:

```sh
ANTHROPIC_BASE_URL=http://localhost:11434 ANTHROPIC_AUTH_TOKEN=ollama ANTHROPIC_API_KEY= ANTHROPIC_MODEL=qwen3-coder npx audio --bridge
```

| Models | `ANTHROPIC_BASE_URL`, with the provider's key as `ANTHROPIC_AUTH_TOKEN` |
|---|---|
| Ollama | `http://localhost:11434`, token `ollama` ([docs](https://docs.ollama.com/integrations/claude-code)) |
| Z.ai GLM | `https://api.z.ai/api/anthropic` ([docs](https://docs.z.ai/devpack/tool/claude)) |
| Kimi | `https://api.moonshot.ai/anthropic` ([docs](https://platform.kimi.ai/docs/guide/claude-code-kimi)) |
| Qwen | `https://coding-intl.dashscope.aliyuncs.com/apps/anthropic`, Coding Plan ([docs](https://www.alibabacloud.com/help/en/model-studio/claude-code)) |
| DeepSeek | `https://api.deepseek.com/anthropic` ([docs](https://api-docs.deepseek.com/quick_start/agent_integrations/claude_code)) |


### Embed

The editor in any page, its script the element's own text: it runs where the reader scrolls to it, plays, takes edits, and opens whole in the editor. Nothing of the reader's is kept.

```html
<script type="module" src="https://audio.js.org/audio/app/embed.js"></script>

<audio-app panel="code" display="wave" height="320">
<pre><code>audio('chime.wav')
  .trim()
  .normalize(-1)</code></pre>
</audio-app>
```

What it shows, the frame takes as one JSON: the element's `ui` attribute, with these attributes over it, each a key of it. `panel`: `code` (default), `edits` (its steps, each with its settings) or `none`; `display`: `wave` or `spec`; `controls`: the parts shown, each in its own place: over the picture `sound` (its name, a menu of its ways in: a file, a take, a sample), `link` and `name` (the way to the editor), `ruler` (the time row; left out, none: the big time says it), `look` (a band's dropdown of how it draws); in the bar `play` `record` `loop` `clock` `history` `message` `heard`, a level (`level`, or what it reads: `peak` `rms` `loudness`), `rate` `channels` `depth` `before`, `view` (a switch: the waveform, the spectrogram), `open` and `save` (a file of the reader's in; the result out, in the format picked from its menu) — without it, all but `sound`, `view`, `open` and `save`; `ops`: edits a press away, one button after the history, a menu of them with their values, as `trim normalize(-1) stretch(1.25) reverse` (a call's own arguments, or the defaults the menus write); `background`: the ground it sits on and fades into, a CSS colour, or `page`, the page's own under the element (the element reads it; a frame can't); `height` in px. A sound named by its path from the site's root (`audio('/sounds/take.mp3')`) is that site's file. The `<pre>` shows until the frame comes, and where scripts don't run. Every key, `zoom` and `overshoot` too: [app/README.md](app/README.md).

## Recipes

### Clean up

```js
// master a raw take
let a = audio('raw-take.wav')
a.trim(-30).normalize('podcast').fade(0.3, 0.5)
await a.save('clean.wav')

// full restoration chain via ecosystem plugins (see API › Plugins)
a.gate(-45).dehum().deesser().compressor({ threshold: -18 }).limiter({ ceiling: -1 })

// cut 2:00–2:15, smooth the splice
a.remove({ at: 120, duration: 15 }).fade(0.1, { at: 120 })

// find clipped blocks
let clips = await a.stat('clipping')

// does it pass? each rule of the spec, measured
let { pass, rules } = await a.check('podcast')         // acx, podcast, spotify, broadcast, netflix, atsc

// what the edits changed, measured
let { changes } = await a.compare(await audio('raw-take.wav'))  // ['lag 10.9 ms (480 samples), read from 0.00 s to 60.00 s', 'voice band of 2870 voiced frames: median change -1.20 dB, …', …]
```

### Master & deliver

```js
// master a song to a reference track: its tone (mid and side), width and loudness, under -1 dBTP
audio('mix.wav').master(await audio('reference.wav')).save('master.wav')

// audiobook chapter for ACX: RMS -23..-18 dB, peaks under -3 dB, floor under -60 dB, room tone at each end, 44.1 kHz
let ch = audio('chapter-01.wav')
  .highpass(80).omlsa({ gMin: -12 }).compressor({ threshold: -24, ratio: 2.5 })
  .normalize(-20, 'rms', { ceiling: -3.5 })
  .trim().pad(1.5, 2).roomtone()                      // room tone, not digital silence
  .resample(44100)
console.log(await ch.check('acx'))                    // passed 10 of 10 real narrations (.work/pro.md)
await ch.save('chapter-01.mp3', { bitrate: 192 })

// tighten pauses in a talking-head video, then hand the cuts to the video editor
let talk = audio('talk.mp4').shrink(0.3)
await talk.save('talk.m4a')                            // the sound, cut
await talk.save('talk.edl')                            // the same cuts for the picture (Premiere, Resolve)
```

### Compose

```js
// podcast montage
let ep = audio([intro, interview.trim().normalize('podcast'), outro], { crossfade: 0.5 })
await ep.save('episode.mp3')

// voiceover over music
music.gain(-12).mix(voice, { at: 2 })

// ringtone: the chorus + fades
audio('song.mp3').crop({ at: 45, duration: 30 }).fade(0.5, 2).normalize().save('ringtone.mp3')

// split an audiobook into chapters
let [ch1, ch2, ch3] = audio('audiobook.mp3').split(1800, 3600)

// glitch: stutter + reverse
let v = a.clip({ at: 1, duration: 0.25 })
audio([v, v, v, v]).reverse({ at: 0.25, duration: 0.25 })
```

### Analyze

```js
// waveform bars — and progressively, as it decodes
let [mins, peaks] = await a.stat(['min', 'max'], { bins: canvas.width })
a.on('data', ({ delta }) => appendBars(delta.max[0], delta.min[0]))

// features for ML
let mfcc = await a.stat('cepstrum', { bins: 13 })
let [loud, rms] = await a.stat(['loudness', 'rms'])

// notes, chords, key
let notes = await a.stat('notes')    // [{time, duration, freq, midi, note, clarity}]
let chords = await a.stat('chords')  // [{time, duration, label, root, quality, confidence}]
let key = await a.stat('key')        // {tonic, mode, label, confidence}
```

### Record & generate

```js
// mic take
let a = audio()
a.record()
// …later
a.stop()
a.trim().normalize()

// tone — any t => sample function
let tone = audio.from(t => Math.sin(440 * Math.PI * 2 * t), { duration: 2 })

// sonify data
let s = audio.from(t => Math.sin((200 + data[t / 0.2 | 0]) * Math.PI * 2 * t) * 0.5, { duration: data.length * 0.2 })
```

### Automate

```js
a.gain(t => -12 * (0.5 + 0.5 * Math.cos(t * Math.PI * 4)))  // 2Hz tremolo in dB
a.lowpass(t => 400 + 4000 * t)                              // filter sweep
a.pan({ t: [0, 2, 4], v: [-1, 1, -1] })                     // curve L→R→L over 4s, serializable
music.ducker({ key: voice })                                // sidechain (plugin)
```

### Stream & persist

```js
// stream to network — encode/playback during decode
for await (let chunk of audio('2hour-mix.flac').highpass(40)) socket.send(chunk[0].buffer)

// serialize edits, restore later
let json = JSON.stringify(a)     // { source, edits, ..., schemaVersion: 3 }; gain(-Infinity) kept as { $number: '-Infinity' }
let b = audio(JSON.parse(json))  // re-decode + replay edits
```


## API

A value no render can hold is refused, naming the op, the option and the value: ±Infinity or NaN in a built-in op's options at the call (in an array, a curve, a nested object, or as text that is a number); a length past 2<sup>53</sup> − 1 samples (`pad(1e300)`, `speed(1e-300)`) where the length is first known (its `length`, `duration` or read, before anything is written); what a function of the time returns, as the render reads it: each value the engine reads, and of an op that reads its function at every sample (`gain`, `pan`) the first of each block; text that is no number given to a filter (`lowpass('1khz')`), as it renders. Where an op gives such a value a meaning, its row says so (`gain(-Infinity)`: silence). A curve's points are finite: `gain(-Infinity)` silences, a fade ramps to it. Not read: samples (a typed array, a sound, an op's data), a native plugin's own parameters and a function's own options (NaN there is refused at the call). A registry processor's values follow its host: clamped to the param's range, NaN refused at the call.

### Create

| Method                         | Description                                                                                                                         |
|:--|:--|
| `audio(source, opts?)` | decode from file, URL, bytes, or a byte stream. Returns instantly — decodes in background; streams decode as they arrive. A format the bytes do not say (GSM 06.10's bare frames) is the one named: `{ format: 'gsm' }`, else the extension of the file or address. |
| `audio.from(source, opts?)` | wrap existing PCM, AudioBuffer, silence, or function. Sync, no I/O. |

```js
let a = audio('voice.mp3')                // file path
let b = audio('https://cdn.ex/track.mp3') // URL
let c = audio(inputEl.files[0])           // Blob, File, Response, ArrayBuffer
let d = audio()                           // empty, ready for .push() or .record()
let e = audio([intro, body, outro])       // concat (virtual, no copy)
let f = audio([a, b, c], { crossfade: 2 })  // concat with 2s crossfade
let g = audio(process.stdin)              // byte stream: pipe, socket, fetch body – decodes as it arrives
// opts: { sampleRate, channels, format, crossfade, curve, storage: 'memory' | 'persistent' | 'auto' }

await a    // await for decode — if you need .duration, full stats etc

let a = audio.from([left, right])                 // Float32Array[] channels
let b = audio.from(3, { channels: 2 })           // 3s silence
let c = audio.from(t => Math.sin(440*TAU*t), { duration: 2 })  // generator
let d = audio.from(audioBuffer)                   // Web Audio AudioBuffer
let e = audio.from(int16arr, { format: 'int16' }) // typed array + format
let f = audio.from(store, { length, channels, sampleRate }) // pages in a store ({ read(i), has(i), write(i, page) }), read as needed
```

### Properties

| Property                         | Description                                                                                                                         |
|:--|:--|
| `.duration` | total seconds, after edits. |
| `.channels` | channel count. |
| `.sampleRate` | sample rate. |
| `.length` | samples per channel. |
| `.currentTime` | what the speakers play now, in seconds: their latency compensated, smooth; at pause it holds where playback resumes. |
| `.playing` | true during playback. |
| `.paused` | true when paused. |
| `.volume` | 0..1 linear. Settable. |
| `.muted` | mute, independent of volume. Settable. |
| `.loop` | settable, mid-playback too: the span repeats, each seam a 10 ms equal-power crossfade. |
| `.playbackRate` | 0.0625..16, settable mid-playback, click-free. The pitch stays (WSOLA, as a browser's media element plays at a speed) unless `.preservesPitch` is false: then it glides over ~50 ms and the pitch follows, tape-style. `.speed()` bakes it. |
| `.preservesPitch` | true: at a rate other than 1, the pitch kept. false: varispeed, the pitch with the speed. Settable mid-playback. |
| `.ended` | true when playback reached the end, not after `stop()`. |
| `.seeking` | true during a seek. |
| `.played` | promise, resolves when playback sounds. |
| `.recording` | true during mic recording. |
| `.ready` | promise, resolves when fully decoded. |
| `.source` | original source. |
| `.bitDepth` | stored sample depth of the source: 16, 24, 32 (float); null for lossy or generated audio. Lossless `save` keeps it. |
| `.pages` | `Float32Array` page store. |
| `.stats` | per-block stats (peak, rms, etc.). |
| `.edits` | edit list. An error an edit raises as it loads, prepares or renders says which: `e.edit`, its index here, and `e.op`, its name. |
| `.version` | increments on each edit. |

### Structure

| Method                         | Description                                                                                                                         |
|:--|:--|
| `.trim(threshold?)` | strip leading/trailing silence (dB, default auto; −Infinity: digital silence alone). On a live stream a given threshold streams, holding a silent tail until sound resumes; the automatic one reads the whole input, so it waits for the end. |
| `.shrink(gap?, threshold?, crossfade?)` | shorten silent pauses to `gap` seconds (default 0.3); `0` removes them. A `threshold` of −Infinity takes digital silence alone for a pause. Each cut a hard join, or with `crossfade` (`'10ms'`) remove()'s equal-power crossfade over it, the length the same. Streams with a given threshold, like `trim`.<br><sub>≡ FFmpeg `silenceremove`, Audacity truncate-silence</sub> |
| `.crop({at, duration})` | keep range, discard rest. |
| `.remove(at, duration, crossfade?)` | delete range, close gap. `crossfade` (`'10ms'`) makes the splice an equal-power crossfade centered on the cut; the length stays the same. |
| `.insert(source, at?, crossfade?)` | insert audio (default: at end), or a number of seconds of silence; `crossfade` fades both seams. |
| `.copy({at?, duration?})` | copy range (default: all) to this instance's clipboard. |
| `.cut({at?, duration?, crossfade?})` | copy, then remove. |
| `.paste({at?, crossfade?})` | insert the clipboard (default: at end). |
| `.move({at, duration, to, crossfade?})` | slide a range to `to`, over what is there; silence where it was, the length kept (past the end, extended). `crossfade` crossfades each edge, centered.<br><sub>≡ a DAW's clip moved in slip mode</sub> |
| `.clip({at, duration})` | zero-copy excerpt as a new instance. |
| `.split(...offsets)` | zero-copy excerpts between timestamps. |
| `.pad(before, after?)` | silence at edges (seconds). |
| `.repeat(n)` | repeat n times; a count whose plan would pass 2<sup>24</sup> segments is refused. |
| `.reverse({at?, duration?})` | reverse audio or range. |
| `.speed(rate, {type?})` | changes pitch and duration together; `type: 'sinc'` reads between samples by a Lanczos sinc (16 zero crossings) instead of linearly, the top octave kept at a rate near 1. |
| `.stretch(factor, {voice?, method?, tail?})` | changes duration, keeps pitch (phase-locked vocoder). A `t => f` or `{t, v}` factor slides the tempo; duration becomes ∫factor dt. A range `{at, duration}` comes out `round(round(duration · sampleRate) · factor)` samples long, to the sample; the audio around it as it was. `{ voice: true }` keeps a voice's pulse shape and consonants, which the vocoder makes distant: shortened, its waveform copied a segment at a time (WSOLA, `@audio/stretch-wsola`); slowed, the vocoder's frames restarted from the waveform where it fits (PVSOLA, `@audio/stretch-pvsola`), so breath and reverberation are not repeated into a flanger. One voice, not chords. `{ method }` stretches another way, its module loaded only then: `'vocoder'`, `'pghi'`, `'wsola'`, `'psola'`, `'sms'`, `'transient'`, `'hybrid'`, `'paulstretch'` (`@audio/stretch-*`); `'phase-lock'`, the default, is the one that streams, slides and takes `voice`. The others render what they stretch at once, from a constant factor; a range, with a crossfade into the audio either side. Every method makes `round(n · factor)` samples; `tail: true` renders what a method smears past them (paulstretch's grains).<br><sub>≡ Logic Flex Time Monophonic, Ableton Tones</sub> |
| `.warp(markers)` | move moments in time: `[[from, to], …]` in seconds. Between markers the audio stretches to fit, pitch kept; start and end stay.<br><sub>≡ Logic Flex Time, Ableton warp markers</sub> |
| `.pitch(semitones, {voice?, method?, tail?})` | changes pitch, keeps duration. Semitones may be a curve `{t, v}` (seconds → semitones, straight between points, flat past the ends, as the gain line's) or `t => semitones`; where it is zero the audio is as it was. `{ voice: true }` re-spaces a voice's own glottal cycles, found on its pYIN pitch track (TD-PSOLA, the optional `@audio/tune-curve`): formants and consonants kept, one voice; a range's edges glide as fast as a voice moves its pitch, and its cycles land back on the input's. `{ method }` shifts another way, its module loaded only then (`@audio/shift-*`): `'vocoder'`, `'formant'` (the voice's tone kept), `'psola'`, `'wsola'`, `'lpc'`, `'transient'`, `'hybrid'`, `'hpss'`, `'sms'`, `'sample'`, `'delay'`, `'ola'`, `'granular'`, `'paulstretch'`, or `'auto'` (`@audio/shift` chooses by the sound, loading them all); `'phase-lock'`, the default, is the one that streams, follows a curve and takes `voice`. The others render what they shift at once, by a constant number of semitones; a range crossfades in and out of it over 10 ms. Every method keeps the sound's length; `tail: true` renders what a method's shifter rings past the end.<br><sub>≡ Melodyne pitch drawing</sub> |
| `.intonation(factor)` | a voice's rises and falls wider or flatter about its median pitch: `1` as it was, `0` a monotone, `2` twice as wide. Its own cycles re-spaced (as `pitch({ voice: true })`): timing, formants and consonants kept, one voice.<br><sub>≡ Praat's pitch range factor</sub> |
| `.modulation(factor)` | each note's vibrato and wobble about its own slow line: `1` as sung, `0` a smooth line, `2` twice as wide, `-1` inverted. The notes are Tony's (as `stat('notes')`); a note's line, its pitch smoothed over its own vibrato period twice. Its cycles re-spaced as `intonation`'s.<br><sub>≡ Melodyne pitch modulation tool</sub> |
| `.drift(factor)` | each note's slow line about its centre: `1` as sung, `0` held at its centre with its vibrato kept, `2` twice the wander.<br><sub>≡ Melodyne pitch drift tool</sub> |
| `.center(factor, {scale?, root?, a4?})` | each note's centre (the median of its middle half) about the nearest note of `scale` from `root`: `1` as sung, `0` on the note, `0.5` half way, all that moves inside it kept; chromatic by default, `@audio/note`'s scale names or degrees. A note is moved from its first frame where it starts after silence; where two meet, the move crosses over 100 ms.<br><sub>≡ Melodyne Correct Pitch, pitch center</sub> |
| `.formant(semitones)` | moves the formants (the spectral envelope: a voice's vowels, the size of its head), keeps the pitch. A number, a curve `{t, v}` or `t => semitones`. Any sound; with `pitch()`, a voice kept its own or made another's.<br><sub>≡ Melodyne formant tool, Praat's formant shift ratio</sub> |
| `.remix(channels)` | channel count (down per ITU-R BS.775: 7.1 → 5.1, stereo, mono), or a map: `[1, 0]` swaps L/R, `null` a silent channel. |

Every op takes a trailing `{at, duration, channel}` range, except channel-changing `remix` and `crossover`, and every op that keeps the timeline a `mix`: how much of its output is heard, the rest its input, 0 to 1 or a curve `{t, v}` over time (`{ mix: { t: [11.99, 12, 14, 14.01], v: [1, 0, 0, 1] } }` turns it off from 12 s to 14 s, as RX's Restore Selection; an effect's own `mix` is its own). Times are seconds or strings (`'1:30'`, `'2m'`); negative counts from the end. FFmpeg's short names work wherever the long ones do: `d` for `duration`, `xfade` for `crossfade` (`a.remove({ at: 1, d: 0.5, xfade: 0.01 })`).

```js
a.trim(-30)                               // strip silence below -30dB
a.remove({ at: '2m', duration: 15 })      // delete 2:00–2:15, close gap
a.remove(12.3, 0.4, '10ms')               // cut a breath, crossfaded: no click
a.insert(intro, { at: 0 })                // prepend; .insert(3) appends 3s silence
a.copy(60, 30).paste(120)                 // duplicate the chorus at 2:00
a.cut(2, 1).paste(5)                      // move 2s–3s to 5s of the shortened timeline
a.move({ at: 2, duration: 1, to: 5 })     // slide 2s–3s over 5s–6s, silence left at 2s–3s
let [pt1, pt2] = a.split('30m')           // zero-copy parts
let hook = a.clip({ at: 60, duration: 30 })  // zero-copy excerpt
a.stretch(1.1)                            // 10% longer, same pitch
a.warp([[1, 1], [2, 2.4], [3, 3]])        // the hit at 2s lands at 2.4s; 1s–3s keeps its length
a.pitch(-2)                               // 2 semitones down, same tempo
a.pitch({ t: [1, 1.2, 2, 2.2], v: [0, 3, 3, 0] }, { voice: true })  // a note drawn 3 semitones up, formants kept
a.intonation(1.5, { at: 2, d: 3 })        // 2s–5s: every rise and fall half as wide again
a.center(0).drift(.5).modulation(.7)      // each note on its semitone, half its drift and 70% of its vibrato left
a.formant(-2)                             // a larger, darker voice on the same notes
a.remix([0, 0])                           // L→both; .remix(1) for mono
```

### Process

| Method                         | Description                                                                                                                         |
|:--|:--|
| `.gain(dB, opts?)` | `{ unit: 'linear' }` takes a multiplier. −Infinity dB: silence. |
| `.fade(in, out?, curve?)` | curves `'linear'` `'exp'` `'log'` `'cos'`, as functions in `audio.op('fade').curves`. `{start, end}` levels 0..1 fade between any levels (a duck); with `in` and `out` both, `start` is the level the fade in comes up from and `end` the one the fade out goes down to. `{mid}` skews the half-amplitude point.<br><sub>≡ Audacity adjustable-fade</sub> |
| `.normalize(target?, mode?)` | remove DC, normalize. Loudness targets hold a true-peak ceiling, -1 dBTP by default: a lookahead limiter, then the loudness it took made back up. Presets per Apple Podcasts, Spotify, EBU R 128 (ITU-R BS.1770-4):<br>`'podcast'` -16 LUFS<br>`'spotify'` -14 LUFS (YouTube, Tidal, Amazon Music too)<br>`'broadcast'` -23 LUFS<br>`-18, 'lufs'` any loudness; `-3` peak dB; no arg: peak 0 dBFS; `'rms'` mode<br>an audio instance: its integrated loudness<br>`{ ceiling: -2 }` dBTP, `false` (or `Infinity`) off<br>`{ dc: false }` keep DC<br>`{ adaptive: true }` on a live stream, start at once: the gain follows what it has heard, the ceiling (the target itself in peak mode) guards what it hasn't. Without it, one gain for the whole selection: a live stream waits for its end.<br><sub>≡ FFmpeg `loudnorm`</sub> |
| `.roomtone(threshold?)` | fill digital silence (≥ 10 ms under -90 dBFS: edited-out pauses, `pad()`) with the recording's own room tone: its quiet stretches that hold still for 0.3 s, 20 dB under the program. `.trim().pad(1.5, 2).roomtone()` gives an audiobook chapter its room tone at each end (ACX rejects digital silence). Where every pause was gated or cut, there is no room to take, and nothing changes.<br><sub>≡ iZotope RX Ambience Match</sub> |
| `.mix(source, at?, gain?)` | overlay at `at` seconds, source level `gain` dB (−Infinity: not heard).<br><sub>≡ FFmpeg `amix` weights</sub> |
| `.crossfade(source, duration?, curve?)` | append with overlap, default 0.5s. `'cos'` (default) suits similar material; `'equal'` (equal-power) keeps loudness across unrelated tracks; each in `audio.op('crossfade').curves`. With no source, `.crossfade({ at, duration })` crossfades across the range, as an editor crossfades a selection: the audio before it fades into the audio after it, and the range goes.<br><sub>≡ FFmpeg `acrossfade`</sub> |
| `.pan(value, opts?)` | −1 left, 0 center, 1 right; a value past ±1 is ±1, ±Infinity too. |
| `.write(data, {at?, d?})` | overwrite from `at` with raw PCM or another sound, as a tape records over what is there; what runs past the end extends it. With `d`, all of `d` is overwritten, silence past the source's end. |
| `.transform(fn)` | inline `(input, output, ctx) => void`. Not serialized. |

```js
a.gain(-3)                                // reduce 3dB
a.gain(6, { at: 10, duration: 5 })        // boost range
a.gain(t => -12 * Math.cos(t * TAU))      // automate over time
a.fade(0.5, -2, 'exp')                    // 0.5s in, 2s exp fade-out
a.normalize('podcast')                    // -16 LUFS, -1 dBTP
a.normalize(-27, 'lufs', { ceiling: -2 }) // Netflix
a.mix(voice, { at: 2 })                   // overlay at 2s
a.mix(bed, 0, -18)                        // music bed, 18 dB under
a.crossfade(next, 2)                      // 2s crossfade into next
a.crossfade(song2, 4, 'equal')            // equal-power, for unrelated tracks
a.pan(-0.3, { at: 10, duration: 5 })      // pan left for range
```

### Filter

| Method                         | Description                                                                                                                         |
|:--|:--|
| `.highpass(freq, order?)`, `.lowpass(freq, order?)` | Butterworth pass filter; even integer order ≥ 2: 2 (12 dB/oct, default), 4 (24), 6, 8, … Other orders are rejected. |
| `.bandpass(freq, Q?)`, `.notch(freq, Q?)` | band-pass / notch. |
| `.allpass(freq, Q?)` | phase shift, unity magnitude. |
| `.phase(angle?)` | every frequency's phase turned by `angle` degrees (a Hilbert transform; a number, a curve `{t, v}` or `t => degrees`): magnitudes, RMS and loudness as they were, and `-angle` turns it back. `180` inverts polarity, sample for sample (`{ channel: 1 }`: one channel's). Unset, the angle over time that lowers the peaks most, the channels together, never raising one: a voice stands more evenly about zero: its peak 0.7 and 0.8 dB lower on average on VoiceBank's two test speakers (30 sentences each), up to 2.9; where two voices take turns, each its own angle. Streams 0.28 s behind.<br><sub>≡ iZotope RX Phase</sub> |
| `.lowshelf(freq, dB)`, `.highshelf(freq, dB)` | shelf EQ. |
| `.eq(freq, gain, Q?)` | parametric EQ. |
| `.filter(type, ...params)` | by type name, or a custom filter function. |

All biquads.

```js
a.highpass(80).lowshelf(200, -3)          // rumble + mud
a.eq(3000, 2, 1.5).highshelf(8000, 3)     // presence + air
a.notch(50)                               // remove hum
a.allpass(1000)                           // phase shift at 1kHz
a.phase()                                 // the peaks lowered, nothing heard
a.phase(180, { channel: 1 })              // the right channel's polarity
a.filter(customFn, { cutoff: 2000 })      // custom filter function
```

### Effect

| Method                         | Description                                                                                                                         |
|:--|:--|
| `.vocals(mode?, {model?})` | mid/side: `'isolate'` (default) keeps center, `'remove'` keeps sides. `model` separates with a trained model instead, `'mel-roformer'` (Kim's Mel-Band RoFormer, MIT weights, the vocals alone, on WebGPU where there is one: MUSDB18 previews' vocals 12.08 dB SDR, the highest here, 0.44 real-time on an M4 Max), `'scnet-large'` (SCNet, MIT weights), `'umxhq'` (Open-Unmix, MIT weights) or `'htdemucs'` (Hybrid Transformer Demucs, weights for research only), through the optional `@audio/neural-separate`; `'remove'` then subtracts the model's vocals, so the two add back to the input sample for sample: a voice and the rest, each repaired apart and mixed (in Node, `audio.memo = new Map()` runs the model once for both; the editor's Split the voice to a new track). `'scnet-large'` and `'scnet'` are hosted; other weights are exported locally ([how](https://github.com/audiojs/neural/tree/main/packages/neural-separate#weights)) or served from `weights`.<br><sub>≡ SoX `oops`; SCNet, Demucs, Open-Unmix</sub> |
| `.rebalance(vocals?, bass?, drums?, other?, {model?, residual?, step?})` | a song's vocals, bass, drums and the rest, each at its own level, dB (−Infinity mutes): a separation model splits the input into the four stems and adds each one's change to it, so 0 dB each leaves the input sample for sample and what the model gives no stem stays as it was, or at `residual` dB (−Infinity: the stems alone, so a stem alone and the input less it add back to it, sample for sample). `model` `'scnet-large'` (default: SCNet-large, MIT weights, 169 MB), `'scnet'` (43 MB, a third of the time), `'htdemucs'` (weights for research only) or `'umxhq'`, through the optional `@audio/neural-separate`, its weights exported locally ([how](https://github.com/audiojs/neural/tree/main/packages/neural-separate#weights)) or served from `weights`; the input is separated once, in 11 s segments every `step` of one (0.5; 0.25 hears each sample four times, twice the time for 0.07 to 0.17 dB more), gains moved read the stems back. MUSDB18 test previews, BSSEval v4 SDR of each stem soloed, vocals · bass · drums · other: 10.75 · 8.17 · 10.30 · 6.94, iZotope RX 12 Music Rebalance at Best 10.89 · 9.66 · 9.85 · 6.45, ahead on 33, 32, 38, 32 of the 50 songs; vocals 6 dB up 20.2 dB against 19.5, drums 6 dB down 21.9 against 20.9 (`bench/rx/separate.mjs`).<br><sub>≡ iZotope RX Music Rebalance</sub> |
| `.scene(dialogue?, music?, effects?, {model?, residual?})` | a soundtrack's dialogue, music and effects, each at its own level, dB (−Infinity mutes), and what the model gives no stem at `residual` dB (−Infinity: the stems alone): a separation model splits the input into the three stems and adds each one's change to it, so 0 dB each leaves the input sample for sample. `model` `'mrx'` (default: MRX, Petermann et al., ICASSP 2022, MERL's MIT weights, 122 MB, a fifth of real time) or `'tiger'` (TIGER, ICLR 2025, Apache-2.0 weights, 29 MB, about 50 times the time: on 30 of the test clips 12.7 · 10.2 · 8.1 dB against MRX's 10.9 · 5.2 · 5.7, the dialogue 6 dB up 21.0 against 18.7), through the optional `@audio/neural-separate`, its weights exported locally ([how](https://github.com/audiojs/neural/tree/main/packages/neural-separate#weights)) or served from `weights`; the input is separated once, gains moved read the stems back. Divide and Remaster v3's English test set, 150 clips of 60 s, SNR median, dialogue · music · effects: 11.8 · 5.3 · 6.0 dB (the dialogue as `deepfilter(Infinity)` takes it: 10.5; its authors' Bandit v2, weights CC BY-SA: 15.6 · 10.4 · 9.9); the dialogue 6 dB up 18.9 dB from the true remix, against 7.2 left as it is (`bench/rx/scene.mjs`). RX 12 Scene Rebalance runs only inside Pro Tools (AAX): not measured.<br><sub>≡ iZotope RX Scene Rebalance</sub> |
| `.dither(bits?, {shape?})` | TPDF, default 16-bit. `shape: true` adds 2nd-order noise shaping: quantization noise moves above ~Nyquist/2, audibly quieter. |
| `.crossfeed(freq?, level?)` | headphone crossfeed, default 700 Hz, 0.3.<br><sub>≡ SoX `earwax`, bs2b</sub> |
| `.convolve(ir, mix?, {normalize?, tail?})` | the sound through an impulse response: a room, a plate, a cabinet, a microphone as captured. `ir` a file or URL, an audio instance or channels of samples, resampled to the sound's rate; channel c through its channel c, wrapping. No latency (Gardner's partitioned convolution: a direct head, FFT partitions behind it), its decay rendered past the end (`tail: false`, none). `mix` 0 to 1 (1), `normalize: true` the IR at unit energy.<br><sub>≡ Pedalboard `Convolution`, FFmpeg `afir`</sub> |
| `.resample(rate, {type?})` | upsampling defaults to linear, downsampling to anti-aliased windowed sinc, its taps widening with the ratio. `type: 'sinc'` or `'linear'` forces one. |
| `.crossover(...freqs)` | N split frequencies → N+1 bands × channels, band-major. Linkwitz-Riley 4th order; bands sum back flat.<br><sub>≡ FFmpeg `acrossover`</sub> |
| `.match(ref, amount?)` | match EQ: up to 8 parametric bands fit to the reference/source spectrum ratio. Tone only; loudness stays with `normalize`. Streams `{lookahead}` s behind (10), refitting as it hears more. `{ midside: true }` matches a stereo pair's mid and side apart, and the side level to the reference's width.<br><sub>≡ iZotope Ozone Match EQ</sub> |
| `.align(ref, {within?, span?, drift?})` | moved in time onto a reference it plays with: a part remade elsewhere or recorded apart put back where the original stood, its head cut where it is late, silence before it where early. The lag to the sample where the two share a waveform (GCC-PHAT), else by their onsets (spectral flux); within ±`within` s (10), read from the first `span` s (60); `Infinity` for either: no bound. Where both last 20 s and the lag grows along it (`drift: false` skips this), a rate first: a copy on a clock running apart read back at the reference's, to the sample, its pitch with it; a part played at another tempo (±10 %) stretched onto it, its pitch kept, its ends within 2 ms on most of `bench/align.mjs`. |
| `.master(ref, opts?)` | a [recipe](#groups-and-recipes): master to a reference track, landing as a group of two edits, `match` in mid and side, then `normalize` to the reference's integrated loudness under -1 dBTP (`{ ceiling }`).<br><sub>≡ Matchering</sub> |
| `.enhance(type?, {intensity?, targetLufs?, ceiling?})` | a [recipe](#groups-and-recipes): the take repaired and finished by what it carries (`@audio/chain`), landing as a group of the edits it plans: measured, then each repair on its own evidence (declip, declick, deplosive, dehum, denoise, dereverb, deesser), and only where measured need calls for them an EQ (a voice past the spread clean voices keep about the speech target), glue (a loudness range over 12 LU), and loudness at the `type`'s target (`'speech'`, default, −16 LUFS; `'music'` −14; `'voice-music'`), its true peak under `ceiling` dB (−1) by up to 6 dB × `intensity` of true-peak limiting where the peaks need it: a take that needs nothing comes back as it was but for its level. A bed under speech goes to DeepFilterNet3 where `@audio/neural-denoise` is installed (`deepfilter()`'s model and mix: what the model took under the voice back 18 dB down at most, the noise in its pauses down to 60 dB × `intensity` under it; the recipe naming it), else to OM-LSA, and to OM-LSA too where the model does not load (not cached, no network: the recipe's `notes` say so); `a.plan('enhance')` is what it lands as, made by running it; chain's recipe alone, `a.stat('chain')`, loads and runs no model. Each stage lands as this library's op that runs it as chain does (`declip`, `declick`, `deplosive`, `highpass`, `dehum`, `omlsa` or `deepfilter`, `dereverb`'s WPE, `deesser`, `multiband`, `limiter`; `omlsa`, `deplosive` and `multiband` stream by blocks where chain runs them whole, within a float's rounding of it; in one chain of edits a filter's ring past the end reaches `omlsa`'s last frame, where chain, stage by stage, has silence), chain's gain as `gain(dB)` measured where it runs, and as `stage(name, settings)` where there is none: its FIR tone EQ to a curve and its two-band glue for speech. Under `'speech'` the voice is what is kept. `intensity` 0–2 (1) scales how hard; 0 stops the gain at the ceiling. On takes with several defects made on clean recordings (`bench/rx/assistant.mjs`, measured with `@audio/chain` 0.6, which took the bed 60 dB down under the voice too), its repairs against iZotope RX 12 Repair Assistant tuned: speech PESQ 2.99 against 2.56, SI-SDR 18.4 dB against 13.0, DNSMOS OVRL 3.12 against 3.12, music ODG −1.69 against −2.23; clean speech 4.46 against 3.81; steady beds level (PESQ 2.97 against 2.94), RX ahead on DEMAND's (2.53 against 2.90: four of nine read as no bed). Without the neural package speech 2.79, beds 2.39 and 2.07. `enhance()` whole: 89 % of speech and 98 % of music within 1 LU of the target, true peak at most −1.00 dBTP; the limiting costs a clean mix ODG 0.30 against the repairs (−0.22, input 0.21), a clean voice nothing (PESQ 4.45).<br><sub>≡ iZotope RX Repair Assistant, Dolby.io Media Enhance</sub> |
| `.deslop({intensity?, target?})` | a [recipe](#groups-and-recipes): a generated track (Suno, Udio and their kind) remastered by what it carries, landing as a group of the edits it plans, each one of the edits here, planned from a measurement of the sound reaching it: `declip` where samples pile at full scale in runs; the noise part of the top lowered (`deconstruct`'s `band`, over 4 kHz, up to 6 dB × `intensity`) where 5 to 10 kHz reads as noise in nearly every frame (its spectral flatness at its 10th percentile over 0.25, where 23 finished productions keep 0.22 or under at their 90th: 7 of 16 generated tracks measured, 2 of the 23); an `eq` cut of a band's excess over what those productions keep (4 dB at most); then `normalize` to `target` (`'spotify'`: −14 LUFS under −1 dBTP). `await a.plan('deslop')` is the plan, nothing changed: `{ evidence, stages: [{ op, args, call, why }], code }`, `code` the chain as calls to paste in its place (`a.stat('slop')`, its older name). It leaves the faint lines a generator's decoder writes at multiples of its frame rate (Afchar et al., ISMIR 2025): each stands 20 dB or more under the music in its own critical band, nothing heard, and a service reads the file by them. A first hand: the depths are not yet judged by ear, and a top lowered is not a top repaired ([fn/deslop.js](fn/deslop.js), the measurements in audiojs.github.io `.work/deslop/`).<br><sub>≡ Tembrica AI Music Cleaner, Brizm Fix AI Audio (on device), Sunofix</sub> |
| `.spectral(band?, gain?, {at, duration})` | gain on a time × frequency region, `band` = `[lo, hi]` Hz (an edge at `Infinity` or −Infinity: the spectrum's end); default (or −Infinity) removes it.<br><sub>≡ Audacity spectral edit, FFmpeg `afftfilt`</sub> |
| `.repair(band?, {at, duration, method?, window?})` | rebuild a damaged range (dropout, beep, click burst) from its surroundings (`band` as `spectral`'s). `method` `'auto'` (default) transplants the passage that joins seamlessly, searched in the `window` s (10) before the range; failing that, AR interpolation up to 70 ms, a sinusoidal bridge beyond. `'ar'`, `'sinusoidal'`, `'similarity'`, `'spectral'` force one.<br><sub>≡ iZotope RX Spectral Repair</sub> |
| `.declick(threshold?, longest?, {at?, duration?})` | remove clicks: a vinyl tick, a bad splice, a digital glitch, a mouth click on a voice. Each stands `threshold` times (8) out of the AR prediction error around it; how far it reaches and whether it rings on are what explains the sound best, and it is rebuilt as the sound's most likely value under it from 46 ms either side; a pulse with its like 2.5–15 ms away (a voice, a plucked string), the sound's own excitation (a plosive, an attack) or a burst over `longest` ms (6; `Infinity`: no limit) is sound, left alone. Given `{ at, duration }`, the clicks there: looked for only there, none passed over for its likes or its length. Nothing a click doesn't reach changes. Streams about 0.9 s behind. Clicks at 5× the sound around them: ticks 34 dB down, glitches 46, mouth clicks 28, more than iZotope RX 12 De-click and Mouth De-click take off in every kind and size measured (`@audio/denoise-declick`'s README).<br><sub>≡ iZotope RX De-click, Audacity Click Removal</sub> |
| `.denoise(reduction?, threshold?, {noise})` | remove a noise that holds still (hiss, hum and buzz, a fan, room tone, tape), learned where it plays alone: `noise` is that `{ at, duration }` of the op's input, or several, or a print saved from `stat('print')`. It goes `reduction` dB down (12; `Infinity`: the noise taken whole) everywhere, or in the op's own `{ at, duration }`, or only in a `band` `[low, high]` Hz, the rest as it was; what stays is the same noise, quieter, without musical tones. `threshold` (dB) raises the print: more of the quiet counts as noise. OM-LSA on the held noise (`@audio/denoise-omlsa`), each channel its own print; a live source renders once the range has arrived. VoiceBank+DEMAND PESQ, the noise learned from the half second before each speaker starts: noisy 1.97, `omlsa()` 2.40, `denoise()` 2.48. For noise that moves: `omlsa()`, `deepfilter()`.<br><sub>≡ iZotope RX Spectral De-noise (Learn), Adobe Audition Noise Reduction (noise print), Audacity Noise Reduction</sub> |
| `.recover(cutoff?)` | a voice's band lost above `cutoff` Hz (a phone line, a narrowband codec, a 16 kHz file) rebuilt from its own harmonics: its pitch by pYIN, each harmonic above the edge synthesized at the level the ones under it set, falling 12 dB an octave, the breath between them as noise, falling 2; added only where the input lacks the band, so it meets the input's roll-off and leaves what lies under the edge as it was. The cutoff, unless given, where the long-term spectrum falls 25 dB within a third of an octave and stays under (no voice rolls off so steeply); none, nothing changes. VoiceBank's test set cut to 8 and 16 kHz: log-spectral distance over the band rebuilt 13.9 and 12.3 dB, `sbr()` 20.0 and 16.7, the input 41.3 and 40.6 (`bench/recover.mjs`); PESQ falls with any band added (`bench/recover.py`), so a listening test is still to rank it.<br><sub>≡ iZotope RX Spectral Recovery</sub> |
| `.deepfilter(limit?, {floor?, everywhere?, music?, weights?, device?})`, `.rnnoise(limit?)` | neural speech denoising through the optional `@audio/neural-denoise` (0.8.1 or later): it also removes noise that moves (keys, traffic, a busy room). `deepfilter` runs DeepFilterNet3, its 8 MB model downloaded once, over the whole input before rendering; `rnnoise` streams RNNoise, weights in the package, 30 ms behind. `limit` is how far what the model took comes back down, in dB: `deepfilter`'s 18 is the most before the voice itself sounds filtered (DNSMOS SIG holds to 18 and falls past it), so room tone stays, and a voice the model takes for noise loses no more than that; in the voice's pauses, where the model's output stays 30 dB under its voice and 0.3 s from it, noise closer to it than `floor` dB (40) goes down to that floor. On noise the model leaves residue of, the residue reads as voice and much of a pause keeps the limit: `everywhere: true` takes the floor under the voice too, what the model took back at one gain, for the cleaner pauses, and the voice the model took goes with the noise. On the eval's voices under pink noise as loud as them (`test/eval.js`), the noise in their pauses ends 19.4 dB under the voice at the default and 32.9 with `everywhere`, and 11.4 % of the voiced frames lose 10 dB or more of their voice against 18.7 %. `rnnoise`'s 16 is the most before it cuts into the voice: RNNoise turns down word ends even with no noise at all (10 dB at 16, 31 unlimited). `0` takes nothing off (`deepfilter`: nothing under the voice, its pauses still floored, and with `floor: 0` the take as it came), `Infinity` all of it (`rnnoise`: its top, 100, all but 100 dB of it); a limit in text with its unit is read (`'16db'`). `deepfilter` keeps held sung notes, which the model alone takes for noise (VocalSet: 1.9 dB down, not 39), and hears a 16 kHz file's or a codec's empty top band as the noise floor the model trained with (16 kHz VoiceBank+DEMAND PESQ 2.83, not 2.72, measured before 0.8, with neural-denoise 0.3 at an 18 dB limit). VoiceBank+DEMAND's 824 test files, PESQ: noisy 1.97, `wiener()` 2.19, `rnnoise()` 2.49, `deepfilter()` 2.90, `deepfilter({ everywhere: true })` 3.04, `deepfilter(Infinity)` 3.15, iZotope RX 12 Dialogue Isolate 2.72; in noise, babble and music beds 5 to −5 dB under the voice and in rooms, `deepfilter({ everywhere: true })` 1.99 against RX's 1.86 (`bench/rx/isolate.mjs`; the default not measured there). Music alone passes untouched (`music: 'enhance'` enhances it too).<br><sub>≡ DeepFilterNet, RNNoise, iZotope RX Dialogue Isolate</sub> |
| `.dereverb(reduction?, {music?, method?, weights?, device?})` | the room off a voice, early reflections and tail alike, by a trained model through the optional `@audio/neural-separate`: anvuew's room de-reverb, a mono Band-Split RoFormer trained on voices in rooms simulated with pyroomacoustics (GPL-3.0 weights, 60 MB, downloaded once), over the whole input before rendering, each channel apart. The room goes `reduction` dB down (60: gone; `Infinity`: the model's whole output; 12 leaves a hint of it), mixed back from what the model took, so moving it runs no model again. To the model all that is not a voice is room, so music passes untouched (`music: 'pass'`, `@audio/neural-denoise`'s speech/music guard, as `deepfilter`'s, heard on the take and on the model's voice: a long room makes a voice ring like a held note); a voice over a music bed counts as speech, and the bed goes with the room. Voices in 19 MIT IR Survey rooms the model never heard (`bench/rx/dereverb.mjs`, test; T60 0.38–1.85 s): PESQ 1.39 → 2.65, STOI 0.77 → 0.94, the tail 15.6 dB down (long takes 1.37 → 2.58, 17.5 dB), against iZotope RX 12 De-reverb tuned 1.45 and Dialogue Isolate with its reverb off 1.79; with noise 10 dB under the voice 1.26 → 1.70 (RX Dialogue Isolate 1.33); dry voices 4.64 → 4.55, their 125 Hz octave 2.1 dB down. Music through the guard comes back within 0.9 dB in every octave (MUSDB18 previews, GuitarSet, four pieces: as they are, cut into phrases, in a room); sung tones, a voice to the model and to the guard, lose up to 6 dB in an octave in a room. `method: 'wpe'` needs no model: weighted prediction error and a late-reverb gain (`@audio/denoise-dereverb`; `strength`), about 6 dB of the late tail (PESQ 1.53), a dry take, a take without pauses or music untouched.<br><sub>≡ iZotope RX De-reverb, Dialogue Isolate's reverb</sub> |
| `.vocos({crossover?, weights?, device?})` | a voice made again by Vocos, a neural vocoder (Siuzdak, ICLR 2024; charactr's MIT weights), through the optional `@audio/neural-vocode`: its mel spectrogram, each STFT frame's magnitude and phase predicted afresh, so what another vocoder left (a TTS's frames ringing on, faint copies 10, 20, 30 ms later) gives way to Vocos's own. Vocos makes nothing above 12 kHz: the input is kept above `crossover` Hz (11000), Linkwitz-Riley split; 0 takes Vocos's alone. Its 27 MB model downloads once. A speech vocoder: music comes back altered |
| `.restore(strength?, {weights?, device?})` | a voice back to a studio take by one network through the optional `@audio/neural-restore` (trained on English, French and Russian speech and on singing, with rooms, noise, microphones, codecs and band limits made on the fly): each STFT bin's level changed, unbounded, so a band can come back from nothing, and its phase turned; the room, the noise, the codec and a missing top band gone, 48 kHz full band. `strength` (1) mixes the input back: `0.7` is 70 % the model's. 17.9M parameters, 35 MB, over the whole input before rendering, each channel apart. On 24 degraded VoiceBank takes: log-spectral distance 0.79 against `deepfilter(Infinity)`'s 2.71, PESQ 2.40 against 2.07. The package is not on npm yet and its weights are not hosted: in Node the neural cache's copy, in a page `weights`. |
| `.derustle(reduction?, {ambience?})` | a clip-on mic's clothing rustle taken off the voice, the room's steady tone kept: `deepfilter`'s model (the two share its run on the same input), what it took mixed back as `deepfilter({ everywhere: true })` mixes it, under the voice as in its pauses: rustle down to `reduction` dB under the voice (45), the room's tone 12 dB down (`ambience: false` takes it all, as a `reduction` of `Infinity` does). Settings chosen on clothing rustle under 10 to 37 s talkers (Freesound's CC0 and CC BY clothing foley and mic handling: no lavalier rustle is openly licensed). Test, 55 talkers, rustle as loud as the voice: PESQ 1.21 → 2.13, SI-SDR −0.3 → 13.5 dB; the room alone 4.37, a clean take 4.61 (`deepfilter({ everywhere: true })` 2.12, 4.31, 4.59; iZotope RX 12 Dialogue Isolate, RX's hostable dialogue separator, 2.06, 2.96, 3.96) (`bench/rx/derustle.mjs`). RX 12 De-rustle runs only inside Pro Tools (AAX): not measured.<br><sub>≡ iZotope RX De-rustle</sub> |
| `.deconstruct(tonal?, noise?, transient?, {separation?, band?})` | the tonal, noisy and transient parts, each at its own level, dB (−Infinity takes it out): median filters over time and over frequency (Fitzgerald 2010), the noise what is neither by `separation` (2; Driedger, Müller & Disch 2014), soft masks the channels share. The parts add back to the input; 0 dB each leaves it sample for sample. A chord lands 100 % in the tonal part, clicks in the transient, a hiss 68 % in the noise (1 % in each other). `band` [lo, hi] Hz: the gains hold inside it and fade to 0 dB over a third of an octave either side of each edge, so a part moves in the top of a mix and its body stays as it came.<br><sub>≡ iZotope RX Deconstruct</sub> |
| `.azimuth(delay?)` | a stereo pair lined up in time and polarity, the second channel moved onto the first. Unset, the delay is measured every second (generalized cross-correlation with Knapp & Carter's 1976 weighting, refined between samples: an exact fractional shift comes back to 0.0001 samples) and followed as it wanders; a channel wired backwards turned back; a pair already in line, as a mix's stereo image is, left sample for sample. `delay` ms sets it by hand.<br><sub>≡ iZotope RX Azimuth</sub> |
| `.dewow(mode?)` | wow and flutter: the speed of the disc or tape measured over time and the sound read back at its inverse; from the music's own notes (a disc's once-a-turn wow, `'partial'`), a pilot or calibration tone (`'reference'`, `refFreq`), or one voice's pitch (`'pitch'`). Nothing proven, nothing changed: a recording without wow comes back sample for sample (`@audio/denoise-dewow`).<br><sub>≡ iZotope RX Wow & Flutter</sub> |
| `.desqueak(squeak?, {pick?, amp?})` | a guitar's string squeaks taken down, where a finger slides along a wound string: told from the notes by what a note is not (partials that hold their bins, read on 93 ms frames; a pluck's low partials or click), held 45 ms or more, each bin down to what it holds around the squeak, `squeak` dB at most (30); the notes ringing under it keep their partials, and the take outside the squeaks stays sample for sample. `pick` dB softens each pluck's click to the level its note rings at 15 ms on (-9 restores attacks made 6–12 dB harsher); `amp` dB takes a steady hiss and buzz down (OM-LSA on a print from the quietest frames, a note's peaks kept). GuitarSet test takes against iZotope RX 12 Guitar De-noise: squeaks added, 3.3 dB of their error gone against 2.7, SNR 23.2 dB against 20.5, 2.4 % of a clean take's samples moved against 12.9 %; harsh picks 8.9 dB against 3.3 tuned; squeaks as recorded 12.8 dB median against 13.5, half the plucks and clicks RX touches (`@audio/denoise-desqueak`, `bench/rx/guitar.mjs`).<br><sub>≡ iZotope RX Guitar De-noise</sub> |
| `.codec(format?, bitrate?, {quality?})` | the sound as a lossy codec gives it back: `'mp3'` (default), `'aac'`, `'opus'` or `'vorbis'` at `bitrate` kbps (128), `'mp3'` VBR at `quality` (LAME's -V: 0 best, under 10), `'gsm'` (GSM 06.10 full rate, 13 kbps at 8 kHz: a 1990s phone line), encoded and decoded in place. Each codec's delay undone (its own gapless information, then checked by correlation), so it lines up with the input within 0.03 of a sample (at 44.1 and 48 kHz): A/B it, or hear what it takes out. A codec moves the peaks: masters normalized to -14 LUFS under -1 dBTP came back up to 0.5 dB over it through Opus at 160 kbps, 0.3 through Vorbis, under 0.1 through MP3 320 and AAC 256 (7 s excerpts of 8 MUSDB18 mixes); `.codec('opus', 160).stat('truepeak')` measures it.<br><sub>≡ iZotope RX Streaming Preview, Pedalboard `MP3Compressor`, `GSMFullRateCompressor`</sub> |

```js
a.vocals()                                // isolate center-panned vocals
a.vocals('remove')                        // remove vocals (karaoke)
a.vocals({ model: 'umxhq' })              // vocals by a separation model
a.rebalance({ vocals: 6, drums: -3 })     // the vocals up, the drums down
a.rebalance(-Infinity)                    // a karaoke track
a.scene(6)                                // a film's dialogue 6 dB up over its music and effects
a.scene(-Infinity)                        // a music and effects track
a.dither(16)                              // TPDF dither to 16-bit
a.dither(16, { shape: true })             // noise-shaped
a.crossfeed()                             // headphone crossfeed
a.convolve('hall.wav', 0.3)               // 30 % of a captured hall
a.resample(48000)                         // resample to 48kHz (linear)
a.resample(96000, { type: 'sinc' })       // high-quality windowed-sinc
a.match(reference, 0.7)                   // 70% of the way to its tone
a.align(original)                         // a part remade elsewhere, put back where the original stood
a.spectral([1000, 4000], -30, { at: 2.1, duration: 0.3 })  // a cough
a.repair({ at: 1.2, duration: 0.05 })     // a dropout
a.repair({ at: 42, duration: 1 })         // a lost second of music: the passage that fits
a.declick()                               // every click
a.declick({ at: 12.31, duration: 0.02 })  // the clicks seen there
a.denoise({ noise: { at: 1.2, duration: 0.5 } })  // hiss learned from a pause, 12 dB down everywhere
a.deepfilter()                            // speech out of noise: room tone 18 dB down and kept, in the voice's pauses loud noise to 40 under it
a.rnnoise()                               // the same, streaming
a.dereverb()                              // the room off a voice
a.dereverb(12)                            // the room 12 dB down
a.derustle()                              // a clip-on mic's clothing rustle, the room kept
a.vocos()                                 // a TTS voice made again by a neural vocoder, its frame echo gone
a.deconstruct(0, -12)                     // the hiss 12 dB down, tones and attacks as they were
a.deslop()                                // a generated track: the edits its own measurements ask for, then -14 LUFS
a.azimuth()                               // a tape's two tracks back in line
a.dewow({ mode: 'reference', refFreq: 1000 })  // a transfer's wow, read from its calibration tone
a.desqueak()                              // a guitar's string squeaks
a.desqueak({ pick: -9, amp: -20 })        // and its harsh picks, and the amp's hiss and buzz
a.codec('aac', 256)                       // what a 256 kbps AAC stream does to it
a.codec('gsm')                            // a phone call
```

### Groups and recipes

A group is edits that go together under a name. In the edit list it is two markers round them, `['group', { name }]` and `['end']`, which change nothing of the sound: a saved document, the CLI and the editor's chain hold a group as they hold its edits, each edit to look at, change or take out.

```js
a.group('tone', a => a.highpass(80).gain(-3))   // a callback: the markers round what it calls
a.group('tone').highpass(80).gain(-3).end()     // no callback: group() opens one, end() closes it
a.edits                                         // group, highpass, gain, end
```

An op does one named thing. A recipe decides for you: it measures the sound, plans ordinary ops for it, and lands as a group of those ops, named for it, in its place among the edits. Three are built in: `enhance`, `deslop` and `master`. (`enhance` was `auto` before 2.20, and `--edits` was `--macro`: the old names still run, each with a deprecation notice, and go with 3.0.)

A plan is data: `{ stages: [{ op, args, call, why }], code }`, with what the recipe measured beside it (`evidence`). `a.plan(name, ...args)` gives it for the sound as its edits leave it, changing nothing; `code` is the group as a script writes it, to paste where the recipe was.

```js
let a = await audio('take.wav')
let p = await a.plan('deslop')            // nothing changed
p.code                                    // ".group('deslop', a => a.deconstruct(0, -6, 0, { band: [4000, 24000] }).normalize('spotify'))"
p.stages[0].why                           // '5 to 10 kHz reads as noise in nearly every frame: flatness 0.40 …'

await a.deslop()                          // landed: a.edits holds group, deconstruct, normalize, end; no deslop
await a.master(await audio('ref.wav'))    // measures nothing itself: lands at the call, as a group of match and normalize
```

A recipe that measures lands once the sound is there: where the instance is awaited, or before anything of it renders (read, stream, save, a stat). Until then the edit list holds the call, `['deslop', { … }]`, and a document saved then replays it as a recipe, planned again on the sound it opens; one saved after holds the group, which replays as it is. Each stage carries the recipe's `at`, `duration` and `channel`, and its plan measures what they pick. A plan is made by running it: each stage measured on the sound the ones before it leave, so a recipe that measures renders its input twice, once to plan and once as its edits. On landing the instance says `'plan'` with the plan.

A group's callback can be a recipe of its own. Given the sound as the edits before it leave it, an async one measures there and calls what it finds wanted; it lands as a registered recipe does, once the sound is there, as the group of what it called.

```js
await a.group('level', async a => {
  let peak = await a.stat('db')           // of the sound reaching the group
  if (peak > -1) a.gain(-1 - peak)
  a.normalize('podcast')
})
```

Registered by name, a recipe is `plan(pcm, sampleRate, opts, say)` returning the stages, `pcm` the sound as the edits before it leave it; each stage may say `why`.

```js
audio.recipe('level', (pcm, sampleRate, { target = -16 }) => ({
  stages: [{ op: 'highpass', args: [80], why: 'rumble out first' }, { op: 'normalize', args: [target, 'lufs'], why: `${target} LUFS` }]
}), { params: ['target'] })
await a.level(-18)                        // a.edits: group, highpass, normalize, end
```

`{ measures: false }` makes `plan(opts)` alone, landing at the call (`master` is one). A recipe in the editor's list is a plan written by hand; a measuring one pressed in its Edit list is written into the script as the calls it plans, one step of its history.

### I/O

| Method                         | Description                                                                                                                         |
|:--|:--|
| `await .read(opts?)` | rendered PCM. `{ format, channel }` to convert. A source still arriving is waited for: a range until it has arrived, all of it until the end (an endless stream: read ranges, or `stream()`). |
| `await .save(path, opts?)` | encode + write, format from extension. Lossless keeps the source depth; `{ bitDepth, bitrate, quality, codec }` set the encoder; m4a and mp3 write markers as chapters. Output streams as it encodes, headers patched with their totals at the end (a pipe keeps them "unknown"); m4a from a live source is fragmented. A video source saved to `.mp4`/`.mov` keeps its picture: only the audio track changes. `.edl`, `.otio`, `.fcpxml` write the cuts. |
| `await .encode(format?, opts?)` | encode to `Uint8Array`; `'edl'`, `'otio'`, `'fcpxml'`: the cuts, as UTF-8. |
| `await .cuts(format?, opts?)` | the edits as a cut list for a video editor: `'edl'` (CMX 3600: Premiere, Resolve, Avid), `'fcpxml'` (Final Cut Pro, Resolve), `'otio'` (OpenTimelineIO); none gives `{ fps, clips: [{ at, duration, from, rate, source }] }`. Cuts, moves, gaps and inserted files place the clips; speed, stretch and warp set their rate; markers go along. Processing is not in the list: lay the processed audio under the picture. Cuts land on the video track's frames (MP4/MOV), else `{ fps }` (30), each within half a frame of the sound; its timecode track starts the source times, drop-frame as it counts (`{ dropFrame }`). The CLI's `save cuts.edl` writes one. |
| `.clone()` | independent edits, shared pages. |
| `.push(data, format?)` | feed PCM into a pushable instance; `.stop()` finalizes. |

```js
let pcm = await a.read()                              // Float32Array[]
let raw = await a.read({ format: 'int16', channel: 0 })
for await (let block of a) send(block)                 // async-iterable over blocks
await a.save('out.mp3')                                // format from extension
await a.save('book.mp3', { bitrate: 192 })             // ACX: 192 kbps CBR
await a.save('master.wav', { bitDepth: 24 })           // 24-bit
await a.save('talk.mp4')                               // video in, video out
let bytes = await a.encode('flac')                     // Uint8Array
let b = a.clone()                                      // independent copy, shared pages

let src = audio()                                      // pushable source
src.push(buf, 'int16')                                 // feed PCM
src.stop()                                             // finalize
```

### Playback / Recording

| Method                         | Description                                                                                                                         |
|:--|:--|
| `.play(opts?)` | `{ at, duration, loop, volume, rate, paused, device }`. `at` defaults to `currentTime` (the start once ended); playing already, it jumps there without a gap. `device`: an output by id or name (a page plays it on a context of its own, sunk there). |
| `.play({ from: b })` | take over `b`'s playback where it is (its span, loop, volume, rate, pause), crossfaded, no gap; `b` stops. |
| `.pause()`, `.resume()`, `.seek(t)`, `.stop()` | each ramps over 5 ms, none clicks; `seek` crossfades, and in a loop stays in its span. `stop()` also ends recording. |
| `.record(opts?)` | mic. `{ device, sampleRate, channels, monitor }`. `device`: an input by id or name. `monitor`: the take through its edits as it comes in, to the default output (`true`) or one by id or name, about 50 ms behind (the input's read, one block, the output's ring; and the edits' own lookahead): input monitoring, as a DAW's through a track's inserts.<br><sub>≡ Pedalboard `AudioStream`</sub> |
| `audio.devices()` | the inputs and outputs: `{ input: [{ id, name, default }], output: [...] }`. Node: the platform's own ids (CoreAudio's UID, WASAPI's endpoint id, ALSA's name); a page: `enumerateDevices()`, names once the microphone is allowed. |
| `audio.context` | the page's one AudioContext, which playback uses: made on first use, resumed by the first gesture; set your own before playing. |

Playback renders up to 2 s ahead into an AudioWorklet on `audio.context` (Node: @audio/speaker), so a busy main thread doesn't stop it, and sounds within milliseconds of `play()` (the device's own latency aside). An edit to the playing instance is heard ~50 ms later where it happens: the audio rendered ahead gives way, crossfaded. A source still arriving (decoding, pushed) plays what has come and goes on as more comes. Any channel count plays as it is; the device downmixes.

```js
a.play({ at: 30, duration: 10 })          // play 30s–40s
await a.played                            // wait for sound
a.volume = 0.5; a.loop = true             // live adjustments
a.muted = true                            // mute without changing volume
a.playbackRate = 1.5                      // faster, the pitch kept
a.preservesPitch = false                  // the pitch follows the speed, as a tape's
a.pause(); a.seek(60); a.resume()         // jump to 1:00
a.highpass(80)                            // an edit while playing: heard where it happens
b.play({ from: a })                       // b takes over at the same place, crossfaded
b.stop()                                  // end playback or recording

await audio.context.audioWorklet.addModule('./scrub.js')  // your own nodes, on the same context
let scrub = new AudioWorkletNode(audio.context, 'scrub')

let mic = audio()
mic.record({ sampleRate: 16000, channels: 1 })
mic.stop()

await audio.devices()                     // { input: [{ id, name, default }, …], output: […] }
let take = audio()
take.compressor().plate(0.2)              // edits, heard as they come in
take.record({ device: 'USB', monitor: 'Headphones' })   // by id, name, or part of a name
```

### Metering

| Method                         | Description                                                                                                                         |
|:--|:--|
| `.meter(what, cb?)` | live per-block stats of what plays, delivered as it is heard: `rms`, `peak`, `ms`, `min`, `max`, `dc`, `clipping`, `spectrum`, or your own. Without `cb`, read `.value`. Returns `{ value, stop() }`. The same on a worker facade: measured in the worker, delivered on the page. |

| Option                         | Description                                                                                                                         |
|:--|:--|
| `type` | stat name, array of names, or omit for all block stats. |
| `channel` | `n` for one channel, `[n, m]` per-channel, or omit for scalar avg (mirrors `a.stat()`). |
| `smoothing` | one-pole EMA time constant τ, in seconds. |
| `hold` | peak-hold decay τ, in seconds. |
| `bins`, `fMin`, `fMax` | spectrum resolution and range (when `type: 'spectrum'`). |

```js
a.meter('rms', v => draw(v))                                       // scalar avg across channels
a.meter(['rms', 'peak'], v => draw(v))                             // { rms, peak }
a.meter({ type: 'rms', channel: [0, 1] }, v => draw(v))            // [L, R]
a.meter({ type: 'spectrum', bins: 64, smoothing: 0.15 }, drawFFT)  // Float32Array of mel bins
a.meter({}, ({ delta, offset }) => draw(delta))                    // no type → all block stats

let m = a.meter({ type: 'rms' })                                   // pull form
requestAnimationFrame(function tick() { draw(m.value); requestAnimationFrame(tick) })
m.stop()                                                           // release
```

### Analysis

| Method                         | Description                                                                                                                         |
|:--|:--|
| `await .stat(name, opts?)` | one value; with `{ bins: n }` a `Float32Array`, the value over each of n spans of the range: where, not only how much (lists, a key and spectra come whole; `bins` sizes spectrum and cepstrum); an array of names gives an array. `{ channel: n }` one channel, `[n, m]` per channel; `{at, duration}` sub-range. |
| `await .detect(opts?)` | `{ bpm, confidence, beats, onsets }` in one pass; `{ channel }` as in `stat`. |
| `await .check(spec)` | pass or fail against a delivery spec: `{ pass, rules: [{ name, value, unit, min, max, pass, required, hint }] }`. `'acx'` (RMS, peak, noise floor, room tone, 44.1 kHz), `'podcast'` (Apple: -16 LUFS ±1, ≤ -1 dBTP), `'spotify'` (plays at -14 LUFS, ≤ -1 dBTP), `'broadcast'` (EBU R 128: -23 ±0.2 LUFS, ≤ -1 dBTP), `'netflix'` (dialog -27 ±2 LUFS, ≤ -2 dBTP), `'atsc'` (A/85: dialog -24 ±2 LUFS, under 3 minutes the full mix; ≤ -2 dBTP). A rule its source recommends rather than requires is `required: false` (Apple's, Spotify's, ATSC's, ACX's room tone at each end); missed, it fails as any rule does. A failed rule's `hint` names what would fix it: `normalize('podcast')`. Each limit cites its source in [fn/check.js](fn/check.js). |
| `await .check(limits)` | limits of your own, by stat name (`rms`, `peak` in dB) or `duration`, `sampleRate`, `channels`, each `'min..max'`, `'..max'`, `'min..'`, `'value±tolerance'`, a number or `[min, max]`: `.check({ loudness: '-17..-15', truepeak: '..-1', sampleRate: 44100 })` → `{ pass, rules }`. |
| `await .compare(before)` | what changed from `before` (the sound before an edit, or any reference), measured; it names no cause: `{ lag, why, period, readings, gain, polarity, swapped, difference, voice, measures: [{ name, unit, before, after, delta }], changes }`. `measures`, each sound alone: duration, channels, rate, loudness, LRA, true peak, noise floor, clipped samples, samples past full scale, DC, L/R correlation and width, each octave band 31.5 Hz to 16 kHz (IEC 61260-1). `lag`: s, the lag its readings agree on over the stretches they name (this sound later there: positive), to 0.01 of a sample: both 2 s or longer, two of four spans sharing a waveform (one, where only one holds sound in both), every span and channel that shares one reading within 0.25 ms of the others, no correlation peaking again within 1 % of its top past a dip under half of it; else `null`, and `why` the first that fails: `'short'`, `'unrelated'`, `'varies'`, `'repeats'` (`period`: s to that peak); `readings`: each span's `{ at, duration, channel, lag }`, `lag` `null` where it shares no waveform. A span's reading is the lag its correlation peaks at, which a part of the span need not share (a cut inside it); the lag line, at 0 too, names the stretches read and those that shared no waveform. At the lag (`null` without one): `gain` and `difference`, dB, the level from `before` and what is left once aligned and level-matched; `polarity`, each channel's 1 or -1; `voice`, over `before`'s voiced frames (@audio/vad), each frame's change in the voice band (300 to 3400 Hz), dB: `{ frames, change: { p10, p50, p90 }, under, over, silenced }`, its percentiles, the shares 10 dB or more under and over the median change, and those that stood 10 dB over `before`'s noise floor and fell under it (the floor moved by the loudness change) or to zero; on a take with no pause that floor (its quietest 0.4 s) is quiet speech, and `silenced` undercounts: read `under` with it. `under` or `silenced` past 1 %, or `p90 - p10` of 10 dB or more with the median under the loudness change: part of the voice fell 10 dB or more against another part, or under the noise floor, and the edit took voice from it or lifted the rest; `over` past 1 %: part of it rose 10 dB or more over the median. The figures cannot tell a part lifted from the rest lowered, as the output is the same. `swapped`: left and right read crossed. `changes`: the lag line, or why there is none, then a line for each measure past its resolution (1 LU of loudness, 1 dB of true peak or passing -1 dBTP, 3 dB of an octave against the rest, 1 % of the voiced frames…), each resolution's reason in [fn/compare.js](fn/compare.js). It loads on first use, out of a page's bundle. An hour of stereo takes about a minute of CPU and up to 4.4 GB of memory, the memory mostly the `lra` and `truepeak` stats', each of which reads the sound whole. |

| Stat                         | Description                                                                                                                         |
|:--|:--|
| `'db'` | peak amplitude in dBFS. |
| `'rms'` | RMS amplitude, linear (the CLI prints dBFS). |
| `'noisefloor'` | RMS of the quietest 0.4 s, dB: the room between words (ACX Check's measure, sample-exact). |
| `'print'` | the noise print of a range, as `denoise({ noise })` takes it: dB in 1025 bands 23.4375 Hz apart, 0 to 24 kHz (white noise of RMS 0.01 prints −40). |
| `'peak'` | `max(\|min\|, \|max\|)`, linear. |
| `'loudness'` | integrated LUFS (ITU-R BS.1770-4; surround channels weighted, LFE excluded). |
| `'momentary'`, `'shortterm'` | maximum 400 ms / 3 s loudness, LUFS (EBU Tech 3341). |
| `'dialog'` | loudness of the speech only, LUFS: speech found automatically (AES TD1008 dialog loudness). `{ relative: false }`: its gating windows without BS.1770's relative gate, the measure Netflix and ATSC A/85 call BS.1770-1. |
| `'dc'` | DC offset. |
| `'clipping'` | clipped samples, at 16-bit full scale (±32767/32768) or beyond (scalar: timestamps, binned: counts). |
| `'silence'` | silent ranges as `{at, duration}`. |
| `'crest'` | peak/RMS in dB. Sine ≈ 3dB, square ≈ 0dB. |
| `'centroid'` | spectral centroid in Hz (brightness). |
| `'flatness'` | spectral flatness: 0 tonal, 1 noise. |
| `'correlation'` | L/R phase correlation, −1 to +1. Mono returns 1. |
| `'max'`, `'min'` | peak envelope per bin, for waveforms. |
| `'spectrum'` | mel spectrum in dB (A-weighted); of several channels, their mean power. |
| `'cepstrum'` | MFCCs. |
| `'bpm'` | tempo. |
| `'beats'`, `'onsets'` | timestamps as `Float64Array` (seconds). |
| `'hits'` | where the level jumps, up (a strike, a swell out of the ground) or down (a stop), over 10 ms and over 50 ms, as `Float64Array` (seconds): each at its attack's zero crossing, the sample to cut at, where `'onsets'` reads 23 ms blocks. |
| `'notes'` | `[{time, duration, freq, midi, note, clarity}]` (pYIN + Tony note HMM); with `robust: true`, the same through noise and rooms (a neural pYIN stage 1); with `poly: true`, polyphonic `[{time, duration, freq, midi, note, velocity, bends}]` (Basic Pitch). |
| `'chords'` | `[{time, duration, label, root, quality, bass, confidence}]`: Chordino on NNLS chroma (Mauch & Dixon 2010), matched to the reference plugin; labels like `'Am'`, `'G7'`, `'C/E'`, `'N'`. |
| `'key'` | `{tonic, mode, label, confidence}` (Krumhansl-Schmuckler). |
| `'voicing'` | share of the range voiced, 0 to 1: frames of pYIN's pitch curve with a pitch, every 10 ms. |
| `'hnr'` | harmonics-to-noise ratio, dB, over the voiced frames (Boersma 1993; matches Praat's To Harmonicity (ac) frame by frame); null where none is voiced. |
| `'dnsmos'` | speech quality as listeners rate it, with no reference: `{ sig, bak, ovrl, segments }`, the speech, the background and the whole, each 1 to 5 (DNSMOS P.835, Microsoft's network), `segments` each 9 s window's. For speech in noise alone (music and other sound read as bad speech), at the level it will be heard at (the same speech 50 dB down: `ovrl` 2.03 against 3.45); it ranks edits over many clips better than it rates one clip. The optional `@audio/neural-quality` with `onnxruntime-node` (`onnxruntime-web` in a browser); its model, 1.1 MB, is fetched on first use. |
| `'harmonic'` | level of the periodic part, dB: the periodic share of each frame's power (Boersma's r) times the power. Unlike RMS, unmoved by noise taken away: what an edit left of a voice. |
| `'similar'` | where else it sounds like `{ at, duration }` (a cough, a click, a beep): `[{ at, duration, score }]`, the range's log-mel patch, each band over its median, slid along the whole by Pearson's correlation, from `threshold` (0.7); `band` `[low, high]` Hz compares those frequencies alone. Also `a.similar(range, opts)`.<br><sub>≡ iZotope RX Find Similar</sub> |

Opts: `bpm`, `beats`, `onsets` take `{ minBpm, maxBpm, delta, frameSize, hopSize }`; `notes` takes `{ minFreq, maxFreq, frameSize, hopSize, minDuration }`; `chords`, `key` take `{ frameSize, hopSize, tuning }` (frames of 16384 samples at 44.1 kHz, 0.34 to 0.51 s at other rates, every eighth of a frame; concert A read from the audio unless `tuning` in Hz is given); `chords` also `boostN` (no-chord bias, 0.1); `key` also `method: 'nnls' | 'pcp'`. `chords` needs `@audio/mir-nnls-chroma` and `@audio/mir-chordino`, `key` needs `@audio/mir-nnls-chroma`: GPL-2.0-or-later translations of the reference plugins, installed by choice (`npm i @audio/mir-nnls-chroma @audio/mir-chordino`); `key` with `method: 'pcp'` needs only the MIT `@audio/mir-chroma` and `@audio/mir-key`, installed with `audio` unless optional dependencies are skipped. `notes` with `robust: true` needs `@audio/neural-pitch` (weights inside): a network's pitch candidates in place of YIN's keep the notes where YIN loses them (Vocadito onsets F 0.76 against 0.53 at 0 dB SNR) and trail it slightly on clean audio, so YIN stays the default. `notes` with `poly: true` takes `{ minFreq, maxFreq, minDuration, onsetThreshold, frameThreshold }` and needs `@audio/neural-transcribe`, whose model downloads on first use; `bends` are cents from the note's pitch per 11.6 ms frame, in 33.3-cent steps (in-tune notes read 0).

```js
let loud = await a.stat('loudness')                       // LUFS
let [db, clips] = await a.stat(['db', 'clipping'])        // multiple at once
let spec = await a.stat('spectrum', { bins: 128 })        // frequency bins
let [min, max] = await a.stat(['min', 'max'], { bins: 800 }) // peak envelope for canvas rendering
await a.stat('rms', { channel: 0 })                       // left only → number
await a.stat('rms', { channel: [0, 1] })                  // per-channel → [n, n]
let gaps = await a.stat('silence', { threshold: -40 })    // [{at, duration}, ...]
let bpm = await a.stat('bpm')                             // 120.5
let beats = await a.stat('beats')                         // Float64Array [0, 0.5, 1, ...]
let { bpm, confidence, beats, onsets } = await a.detect() // full pipeline, one pass
let notes = await a.stat('notes')                         // [{time, duration, freq, midi, note: 'A4', clarity}]
let chords = await a.stat('chords')                       // [{time, duration, label: 'Am', confidence}]
let k = await a.stat('key')                               // {label: 'C', mode: 'major', confidence}
let coughs = await a.similar({ at: 12.3, duration: 0.4 })  // [{ at, duration, score }]: the other coughs
```

### Meta

| Property                         | Description                                                                                                                         |
|:--|:--|
| `.meta` | tags: `{title, artist, album, year, bpm, key, comment, pictures, raw, ...}`. Writable. `meta.raw` holds format-specific blocks untouched (WAV bext/iXML, ID3v2 frames, FLAC blocks). |
| `.meta.pictures` | cover art `[{mime, type, description, data, url}]`. `.url` is a lazy Blob URL (browser) or data URL (Node). |
| `.markers` | `[{time, label}]` in output seconds; edits shift or drop them. |
| `.mark(time, label?)` | a marker at `time`, seconds of the audio as edited so far; `{at, duration}`, a region. Later edits carry it; in silence, at its distance from the sound nearest it; past the end, the end until a later edit makes the audio reach it. Chainable. |
| `.regions` | `[{at, duration, label}]`; edits shift or drop them. |

Parsed on decode, written on save; round-trips WAV, MP3, FLAC.

```js
let a = await audio('song.mp3')
a.meta.title                     // 'Track Name'
a.meta.artist = 'Me'             // mutate
img.src = a.meta.pictures[0].url // lazy Blob URL

a.crop({ at: 10, duration: 30 })
a.markers                         // re-projected — outside markers dropped, inside shifted

await a.save('edited.mp3')        // tags + pictures preserved
await a.save('stripped.wav', { meta: false })   // opt out
```

### Utility

| Method                         | Description                                                                                                                         |
|:--|:--|
| `.on(event, fn)`, `.off(event?, fn?)` | subscribe / unsubscribe. |
| `.undo(n?)` | returns the undone edit, for redo via `.run()`. |
| `.run(...edits)` | apply `['type', opts]` edits: op params (`value`, `freq`, …) plus range keys. |
| `.dispose()` | release resources. Supports `using`. |

| Event                         | Description                                                                                                                         |
|:--|:--|
| `'data'` | pages decoded/pushed. Payload: `{ delta, offset, sampleRate, channels }`. |
| `'change'` | any edit or undo. |
| `'metadata'` | stream header decoded. Payload: `{ sampleRate, channels, estDuration }`: seconds it lasts, from the header where it says (WAV, AIFF, FLAC, an MP3's Xing or VBRI frame, a constant bitrate), else from its size; null when neither is known. |
| `'timeupdate'` | playback position, as heard (~50 times a second). Payload: `currentTime`. |
| `'play'` | playback started or resumed. |
| `'pause'` | playback paused. |
| `'volumechange'` | volume or muted changed. |
| `'ended'` | playback ended: at its end, by `stop()`, or taken over by `play({ from })`; not in a loop. |
| `'progress'` | during save/encode. Payload: `{ offset, total }` in seconds. |

```js
a.on('data', ({ delta }) => draw(delta))  // decode progress
a.on('timeupdate', t => ui.update(t))     // playback position

a.run(
  ['gain', { value: -3, at: 10, duration: 5 }],
  ['crop', { at: 1, duration: 2 }],
  ['fade', { in: 1, curve: 'exp' }],
  ['insert', { source: ref, at: 2 }],
)
a.undo()                                  // undo last edit
b.run(...a.edits)                         // replay onto another file
JSON.stringify(a); audio(json)            // serialize / restore
```

### Plugins

| Method                         | Description                                                                                                                         |
|:--|:--|
| `audio.use(...plugins)` | register an [@audio contract](https://github.com/audiojs/plugin/blob/main/CONTRACT.md) factory, a stat `{ stat, compute }`, a codec `{ codec, test?, decode?, encode? }`, a function receiving `audio`, or a [registry](docs/plugins.md#registry) name. Registry plugins need no `use`: `a.compressor()` and `a.stat('truepeak')` load them on first use, with their family (`@audio/dynamics/audio`). |
| `audio.op(name, descriptor)` | register an op: a `process` function or `{ params, process, plan, resolve }`. |
| `audio.op(name?)` | one descriptor, or all ops. |
| `audio.stat(name, descriptor)` | register a stat: `(chs, ctx) => [...]` or `{ block, reduce, query }`. |
| `.plugin(ref, opts?)` | a native plugin as an edit: VST3, CLAP, Audio Unit or LV2, by file, name or id, through the optional [`@audio/host`](https://github.com/audiojs/host) (Node). Its parameters by key in its own units, functions or `{ t, v }` to automate them; its latency taken off, its tail rendered (`tail` seconds, `Infinity` endless: `audio.TAIL` seconds of it, `false` none); `notes`, `midi`, `bpm`, `timeSignature` for what it hears; `key` a sidechain; `preset`, `state`; `plugin` one of a file holding several; `params` for a parameter named like an option (`mix`, `at`); `isolate` in a process of its own. `audio --plugins` lists them, `audio --plugins NAME` one's parameters. A Web Audio Module (WAM 2.0) by its module's URL or its class, in a page too: hosted by the WAM SDK in an OfflineAudioContext (Node: `web-audio-api`), the input rendered through it before playing, its compensation delay taken off, its decay until silence; parameters by id or label, automation, `notes`, `midi` and `bpm` as WAM events.<br><sub>≡ Pedalboard `load_plugin`, a DAW's insert, a WAM host</sub> |

Plugins also run without the engine: `audio/batch` over a whole signal, `audio/stream` over live chunks. [Plugin tutorial](docs/plugins.md).

```js
import { compressor } from '@audio/dynamics-compressor/audio'
audio.use(compressor)                       // bring-your-own factory

a.freeverb({ room: 0.8 })                   // registry plugin: loads on first render; tail composes
a.wiener(); a.vocoder({ semitones: 5 })     // a repair, a pitch shift: the take keeps its length
a.vocoder({ semitones: 5, tail: true })     // what the shifter rings past the end too; a.freeverb({ tail: false }): none of its tail
music.ducker({ key: voice })                // sidechain via the key option
await a.stat('truepeak')                    // stat plugins land on a.stat()

audio.op('crush', { params: ['bits'], process: (input, output, ctx) => {
  let steps = 2 ** (ctx.bits ?? 8)
  for (let c = 0; c < input.length; c++)
    for (let i = 0; i < input[c].length; i++)
      output[c][i] = Math.round(input[c][i] * steps) / steps
}})
a.crush(4)                                  // custom op, chainable like built-ins

a.plugin('RX 12 De-click', { sensitivity: 6 })                  // native plugins: npm i @audio/host
a.plugin('AUDelay', { delayTime: 0.25, feedback: t => 20 * t })  // automated, on the timeline
audio(4).plugin('Surge XT', { notes: [{ time: 0, duration: 1, note: 'C4' }], bpm: 96 })
```

### Worker

| Call                         | Description                                                                                                                         |
|:--|:--|
| `audioWorker(source, opts?)` | same API, engine in a Worker; the main thread keeps a few-KB facade. |
| `audio(source, { worker: true })` | same, once `audio/worker` is imported. |
| `{ worker: new Worker(url) }` | your own worker entry: codecs, plugins, your own code and messages, then `audio/worker`, which talks on a port of its own. |
| `expose(a)` → id, `audioWorker.adopt(id, { worker })` | hand an instance your worker made to the page as a facade. |
| `audioWorker.context` | the page's AudioContext, the same as `audio.context`. |

Across the boundary `clip()`, `split()`, `clone()` return promises; op errors emit `'error'`; functions don't cross, use `{t, v}` curves. `play()` renders in the worker straight into the page's AudioWorklet: the main thread can stall for seconds without a dropout. [Architecture](docs/architecture.md#worker-engine).

```js
import audioWorker from 'audio/worker'
let a = audioWorker('track.mp3')            // decode/edits/stats/encode in a Worker
a.gain(-3).fade(0.5)
let [mins, maxs] = await a.stat(['min','max'], { bins: 640 })  // transferred, zero-copy
a.play()                                    // rendered in the worker, played by an AudioWorklet (Node: @audio/speaker)

// your own worker: its messages stay its own, and what it makes plays on the page
import audio from 'audio'                   // worker.js
import { expose } from 'audio/worker'
self.onmessage = ({ data }) => self.postMessage({ out: expose(audio(data.file).gain(-3)) })

let worker = new Worker('./worker.js', { type: 'module' })   // page
worker.onmessage = ({ data }) => audioWorker.adopt(data.out, { worker }).play()
```


## CLI

**`npm i -g audio`**, or without installing: `npx audio …`

```sh
audio [source] [transforms...] [sink] [options]
```

A pipeline: a **source** produces audio, **transforms** reshape it, a **sink** consumes it. With no sink, a file opened at a terminal opens the player, paused: space plays it. Piped, redirected or `--json`, the default sink is `stat`, printing an overview. `audio record` with no sink saves `recording.wav`.

```sh
# sources
FILE         path, URL, or glob  ('*.wav' for batch)
-            stdin (or omit when piping)
record       capture from microphone

# transforms (chained left-to-right)
gain         fade        trim        normalize   crop
clip         remove      reverse     repeat      pad
speed        stretch     pitch       insert      mix
crossfade    remix       pan         split       resample
highpass     lowpass     eq          lowshelf    highshelf
notch        bandpass    allpass     vocals      dither
crossfeed    shrink      crossover   match       spectral
repair       copy        cut         paste       plugin

# sinks (terminate the chain — at most one)
stat [NAMES...]    print analysis (default)
play [loop]        open player UI
save PATH          encode and write (or `-` for stdout); `192k` bitrate, `24bit` depth
check SPEC         pass or fail each rule of a delivery spec, or NAME:LIMIT of your own (exit 1 on a fail)
compare BEFORE     what changed from BEFORE, measured: a line for each measure past its resolution
plan RECIPE [ARGS] what a recipe (enhance, deslop, master) would land as, nothing changed: each edit as a call, why under it

# options
-f --force         overwrite existing output
--format FMT       override output format
--edits FILE       apply the edits a JSON file holds
--cue FILE         split at cue-sheet tracks (with split)
--verbose          show progress
--help, -h         help (or per-op: `audio gain --help`)
--mcp              serve the CLI to AI agents as an MCP tool (stdio)
--plugins [NAME]   the native plugins @audio/host finds, or one's parameters

# a native plugin (npm i @audio/host): by name, its parameters as name:value
audio voice.wav plugin "RX 12 De-click" sensitivity:6 save clean.wav

# named options, after an op or sink: name:value
normalize -27 lufs ceiling:-2     ducker key:voice.wav     save out.m4a codec:alac

# compatibility shortcuts
-p ⇔ play     -l ⇔ play loop     -o PATH ⇔ save PATH
```

### Playback


<img src="docs/player.gif" alt="Audiojs demo" width="624">

<!-- ```sh
audio kirtan.mp3
▶ 0:06:37 ━━━━━━━━────────────────────────────────────────── -0:36:30   ▁▂▃▄▅__
          ▂▅▇▇██▇▆▇▇▇██▆▇▇▇▆▆▅▅▆▅▆▆▅▅▆▅▅▅▃▂▂▂▂▁_____________
          50    500  1k     2k         5k       10k      20k

          48k   2ch   43:07   -0.8dBFS   -30.8LUFS
``` -->

<kbd>␣</kbd> pause · <kbd>←</kbd>/<kbd>→</kbd> seek ±10s · <kbd>⇧←</kbd>/<kbd>⇧→</kbd> seek ±60s · <kbd>↑</kbd>/<kbd>↓</kbd> volume · <kbd>l</kbd> loop · <kbd>s</kbd> save as · <kbd>q</kbd> quit

```sh
# play full song
audio song.mp3 play

# play fragment
audio song.mp3 10s..15s play

# play and loop a hook
audio song.mp3 30s..45s play loop

# play with effects applied live (streamable ops)
audio song.mp3 normalize broadcast highpass 80hz play
```

### Edit

```sh
# clean up
audio raw-take.wav trim -30db normalize podcast fade 0.3s -0.5s save clean.wav

# scope a range (applies to whole chain)
audio in.wav 1s..10s gain -3db save out.wav

# range on a single op
audio in.wav gain -3db 1s..10s save out.wav

# filter chain
audio in.mp3 highpass 80hz lowshelf 200hz -3db save out.wav

# concat
audio intro.mp3 + content.wav + outro.mp3 trim normalize fade 0.5s -2s save ep.mp3

# crossfade into next
audio track1.mp3 crossfade track2.mp3 2s save mixed.wav

# voiceover
audio bg.mp3 gain -12db mix narration.wav 2s save mixed.wav

# music bed ducked under the voice (sidechain)
audio bed.mp3 ducker key:voice.wav mix voice.wav save episode.wav

# loudness to any target, true peak held; delivery settings
audio book.wav normalize -20 lufs save book.mp3 192k

# fix a video's sound, keep the picture
audio talk.mp4 highpass 80hz 4 normalize podcast save talk.clean.mp4

# master to a reference track (tone, width, loudness)
audio mix.wav master reference.wav save master.wav

# what a recipe lands as, nothing changed; --json: the plan, its edits as --edits reads them back
audio take.wav plan enhance
audio track.mp3 plan deslop --json > deslop.json
audio track.mp3 --edits deslop.json save remaster.wav

# shorten pauses; the same cuts as an EDL for the video editor (.fcpxml, .otio too)
audio talk.mp4 shrink 0.3 save talk.edl

# split
audio audiobook.mp3 split 30m 60m save 'chapter-{i}.mp3'
audio album.wav split --cue album.cue save '{i} - {title}.mp3'   # cue-sheet tracks, tagged

# record
audio record 30s save voice.wav
```

### Analysis

```sh
# overview (the default sink when piped or redirected)
audio speech.wav stat

# range overview
audio speech.wav 0..10s stat

# specific stats
audio speech.wav stat loudness rms

# tempo / beat grid / onsets
audio track.mp3 stat bpm
audio track.mp3 stat beats onsets

# loudness to spec: integrated, max momentary / short-term, speech only, true peak
audio mix.wav stat loudness momentary shortterm dialog truepeak

# pass or fail against a delivery spec (exit 1 on a fail); --json for scripts
audio episode.wav normalize podcast check podcast
audio chapter.wav check acx --json
audio spot.wav check loudness:-26..-22 truepeak:..-2    # limits of your own, by stat name

# what an edit changed, measured: a line for each measure past its resolution; --json: every measure, before and after
audio take.wav omlsa normalize podcast compare take.wav

# pitch / chords / key
audio song.mp3 stat notes
audio song.mp3 stat chords
audio song.mp3 stat key

# spectrum / cepstrum with bin count
audio speech.wav stat spectrum 128
audio speech.wav stat cepstrum 13

# stat after transforms (transforms apply, then stat)
audio speech.wav gain -3db stat db
```

### Batch

```sh
audio '*.wav' trim normalize podcast save '{name}.clean.{ext}'
audio '*.wav' gain -3db save '{name}.out.{ext}'
audio 'chapters/*.mp3' check acx                      # a whole audiobook: one line per chapter
```

### Check in CI

A file that misses its spec fails the build: one line per file, ✓ or the rule it broke, exit 1 on any fail.

```yaml
# .github/workflows/audio.yml
on: [push, pull_request]
jobs:
  audio:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - uses: audiojs/audio@master   # or any CI: npx -y audio 'episodes/*.mp3' check podcast
        with:
          files: episodes/*.mp3
          spec: podcast              # spotify, broadcast, netflix, acx
```

### Stdin/stdout

```sh
cat in.wav | audio gain -3db save -      > out.wav
curl -s https://ex.com/speech.mp3 | audio normalize save clean.wav
```

### Tab completion

```sh
eval "$(audio --completions zsh)"       # add to ~/.zshrc
eval "$(audio --completions bash)"      # add to ~/.bashrc
audio --completions fish | source       # fish
```

## FAQ

<dl>
<dt>What formats are supported?</dt>
<dd>Decode: WAV, MP3, FLAC, OGG Vorbis, Opus, AAC, AIFF, CAF, WebM, AMR, WMA, QOA via <a href="https://github.com/audiojs/decode">decode</a>. Encode: WAV, MP3, FLAC, Opus, OGG, AIFF via <a href="https://github.com/audiojs/encode">encode</a>. Codecs are WASM-based, lazy-loaded on first use.</dd>

<dt>Does it need ffmpeg or native addons?</dt>
<dd>No ffmpeg: codecs and processing are JS and WASM. Playing and recording in Node go through a small native addon, prebuilt for macOS, Linux (x64, arm64) and Windows (x64), so nothing compiles at install; elsewhere playback falls back to <code>ffplay</code>, SoX or <code>aplay</code>. For the CLI, install globally: <code>npm i -g audio</code>.</dd>

<dt>How big is it?</dt>
<dd>In a page: 157.5 KB gzipped, the whole library minified (<code>dist/audio.min.js</code>); codecs, plugins and <code>compare</code> load on first use via <code>import()</code>, so unused formats aren't fetched. In Node: <code>npm i audio</code> installs 16.6 MB in 328 packages (every codec and plugin; measured on 2.15.1), nothing compiled; <code>npm i audio --omit=optional</code> 12.1 MB in 116 (the codecs and the core: filters, EQ, loudness, pitch, stretch; measured on 2.15.1), each plugin family then installed by name when used (<code>npm i @audio/dynamics</code>).</dd>

<dt>How does it handle large files?</dt>
<dd>Audio is stored in fixed-size pages. In the browser, with <code>{ storage: 'persistent' }</code> (or <code>'auto'</code>, where OPFS exists), cold pages evict to OPFS when memory exceeds budget — auto-sized from <code>navigator.storage.estimate()</code> (quota/4, 64MB..512MB), overridable via <code>{budget}</code>; each instance keeps its own store, its copies share it. Works for decoded files, <code>audio.from(pcm)</code> and pushed streams. Stats stay resident (~7 MB for 2h stereo).</dd>

<dt>Are edits destructive?</dt>
<dd>No. <code>a.gain(-3).trim()</code> pushes entries to an edit list — source pages aren't touched. Edits replay on <code>read()</code> / <code>save()</code> / <code>for await</code>.</dd>

<dt>Can I use it in the browser?</dt>
<dd>Yes, same API. See <a href="#browser">Browser</a> for bundle options and import maps.</dd>

<dt>Does it need the full file before I can work with it?</dt>
<dd>No. Playback, edits, and structural ops (crop, repeat, pad, insert, etc.) all stream incrementally during decode — output begins before the file finishes loading. The edit plan recompiles as data arrives, tracking a safe output boundary per op. Only ops that depend on total length (open-end reverse, negative <code>at</code>) wait for full decode.</dd>

<dt>TypeScript?</dt>
<dd>Yes, ships with <code>audio.d.ts</code>.</dd>

<dt>Does it have feature parity with FFmpeg / SoX / librosa?</dt>
<dd>Yes — the <a href="https://github.com/audiojs">audiojs</a> ecosystem covers the practical baseline of FFmpeg filters, SoX effects, librosa analysis, Pedalboard and MIREX, all as <code>@audio/*</code> plugins <code>audio</code> wires through one API (the few uncovered items are esoteric or deliberately skipped). Every effect, filter, generator and analyzer lives in the <a href="docs/plugins.md#registry">registry</a> — call one by name and it loads on first use. Coverage matrix: <a href="docs/comparison.md">docs/comparison.md</a>.</dd>

<dt>How is this different from SoX / FFmpeg / Audacity / librosa / Web Audio / Tone.js?</dt>
<dd>In one line: <code>audio</code> runs the same API in Node and the browser, with non-destructive lazy edits that stream during decode. The native tools (SoX, FFmpeg) have no JS API, browser, or undo. On raw throughput the picture is mixed: of the 23 task-and-tool pairs in <code>bench/results.json</code> (a 10-minute file, 2026-11-14), <code>audio</code> is faster in 13 and slower in 10, from 7.3× slower decoding WAV (246 ms, Pedalboard 34 ms) to 7.8× faster resampling (450 ms, Pedalboard 3510 ms), each row in the performance matrix; the browser libs (Web Audio, Tone.js, Howler) are real-time graphs, not file editors. Full feature and <a href="docs/comparison.md#performance">performance</a> matrices vs pydub, librosa, aubio, essentia, Pedalboard, SoX, FFmpeg, Audacity and MATLAB are in <a href="docs/comparison.md">docs/comparison.md</a>.</dd>
</dl>

## Built with

* [decode](https://github.com/audiojs/decode) – codec decoding (13+ formats)
* [encode](https://github.com/audiojs/encode) – codec encoding
* [filter](https://github.com/audiojs/filter) – filters (weighting, EQ, auditory)
* [speaker](https://github.com/audiojs/speaker) – audio output
* [mic](https://github.com/audiojs/mic) – audio input
* [pitch](https://github.com/audiojs/pitch) – pitch, chord, key analysis
* [audio-type](https://github.com/audiojs/audio-type) – format detection
* [pcm-convert](https://github.com/audiojs/pcm-convert) – PCM format conversion

<p align="center"><a href="./license.md">MIT</a> · <a href="https://github.com/krishnized/license">ॐ</a></p>
