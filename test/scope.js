// The browser suites a change can reach: node test/scope.js [base [head]] prints them as JSON, each with its command, for CI's
// matrix (.github/workflows/browser.yml). Without a base, the working tree against HEAD; a base git doesn't know
// (a new branch's all-zero one) or a change to this file or the workflow runs them all.
import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'

// the library as the pages load it: its modules, the bundle they become, what that bundle pulls in
const LIB = ['audio.js', 'core.js', 'plan.js', 'cache.js', 'store.js', 'checkpoint.js', 'stats.js', 'batch.js', 'worker.js', 'deck.js', 'fn/', '.esbuild.js', 'package-lock.json']
// the website as served: its pages, their scripts and the bundles .site-build.js makes
const SITE = ['index.html', 'logo/', 'assets/', '.site-build.js', 'package-lock.json']

// The editor's suites, a test file each (test/app/), and the modules it is about: a change to one of those
// runs the suites it is of alone; to any other file of the editor (the boot, its context, the view's model, code.js,
// the engine, and what the tests' helpers drive: the menus, the commands, the keys, the looks, the script editor, the
// edits' panel), every one
const FEATURES = {
  engine: ['app/meters.js', 'app/scrub.js', 'app/scrub-voice.js', 'app/sources.js', 'app/heard.js', 'app/jobs.js', 'app/voices.js'],
  code: ['app/help.js', 'app/icons.js', 'app/time.js', 'app/doing.js', 'app/markdown.js', 'app/recipes.js', 'bin/'],
  run: ['app/editor/run.js', 'app/view/data.js', 'app/sw.js'],
  look: ['app/theme.js', 'app/tint.js', 'app/themes/', 'app/themes.html', 'app/skin.css', 'app/scale.js'],
  menus: ['app/hint.js', 'desktop/app.js'],
  edits: ['app/editor/edits.js', 'app/recipes.js', 'app/settings.js', 'app/help.js'],
  settings: ['app/settings.js', 'app/editor/run.js'],
  writers: ['app/editor/writers.js', 'app/view/gestures.js'],
  pitch: ['app/view/notes.js', 'app/editor/writers.js'],
  markers: ['app/view/strips.js', 'app/editor/writers.js'],
  select: ['app/view/select.js', 'app/view/pointer.js', 'app/view/gestures.js', 'app/view/overlay.js'],
  drag: ['app/view/pointer.js', 'app/view/gestures.js', 'app/view/scales.js', 'app/view/overlay.js', 'app/view/strips.js', 'app/view/render.js', 'app/editor/edits.js'],
  level: ['app/view/strips.js', 'app/view/overlay.js'],
  ruler: ['app/view/ruler.js'],
  zoom: ['app/view/scales.js'],
  render: ['app/view/render.js', 'app/view/overlay.js'],
  readouts: ['app/editor/readouts.js', 'app/meters.js', 'app/heard.js'],
  play: ['app/editor/play.js', 'app/player.js', 'app/scrub.js', 'app/scrub-voice.js'],
  recording: ['app/editor/recording.js', 'app/sources.js', 'app/keep.js'],
  tracks: ['app/editor/tracks.js', 'app/view/geometry.js'],
  files: ['app/editor/files.js', 'app/keep.js', 'app/kept.js', 'app/samples.js', 'app/jobs.js'],
  tabs: ['app/editor/tabs.js', 'app/editor/persist.js'],
  clipboard: ['app/editor/clipboard.js'],
  agent: ['app/editor/tools.js', 'app/editor/chat.js', 'app/agent.js', 'app/doing.js', 'app/markdown.js', 'bin/'],
  layout: ['app/editor.css'],
  embed: ['app/embed.js'],
  'embed-edits': ['app/embed.js', 'app/settings.js', 'app/samples.js', 'app/editor/chain.js'],
  kind: ['app/kind.js'],
  library: ['app/library.js'],
  // the elements (elements/): the editor in parts, in a page of its own
  'audio-code': ['elements/'],
  'audio-clip': ['elements/'],
  'audio-picture': ['elements/'],
  'embed-sound': ['elements/', 'app/embed.js', 'app/editor/host.js']
}
// what every app suite loads: the site, the editor, the library's worker and deck, the tests' page and fixtures
const APP = [...SITE, 'app/', 'worker.js', 'deck.js', 'fn/curves.js', 'test/app/page.js', 'test/gen.js', 'test/fixture.wav']
const OWNED = [...new Set(Object.values(FEATURES).flat())]
// a test file of the editor's with no suite here would run nowhere in CI: said, not left out
const lost = readdirSync(new URL('app/', import.meta.url)).filter(f => f.endsWith('.test.js') && !(f.slice(0, -8) in FEATURES))
if (lost.length) throw new Error(`no suite for ${lost.map(f => 'test/app/' + f).join(', ')}: name it in FEATURES (test/scope.js)`)

// advice: on a shared runner the audio thread misses deadlines now and then, so these report and don't fail the run
// `off`: files under `on` that don't reach it
const SUITES = [
  // the library's own suite on a page, against dist/audio.js
  { name: 'library', run: 'TEST_PAGES=library node test/browser.js', on: [...LIB, 'test/index.js', 'test/test.html', 'test/browser.js'] },
  // its resources released and its heap bounded, on a bare page and on the demo
  { name: 'memory', run: 'npm run test:memory', on: [...LIB, ...SITE, 'test/memory.test.js', 'test/memory-core.test.js'] },
  // the editor, a feature a suite: its engine against the library in Node, its code against the CLI
  ...Object.entries(FEATURES).map(([name, own]) => ({ name: `app ${name}`, run: `node --test test/app/${name}.test.js`, on: [...APP, ...own, `test/app/${name}.test.js`], off: OWNED.filter(p => !own.includes(p)) })),
  // what a visitor sees first, as test/live.js checks the deployed site after each deploy: here, before one, on the site
  // as Pages gets it (the editor's page minified), the home's hero held to its first-load budget
  { name: 'live', run: 'node test/live.js --local', on: [...SITE, 'app/', '.site-serve.js', 'test/live.js'] },
  { name: 'recording', run: 'CI= node --test --test-name-pattern="recording with the spectrogram shown|a take recorded as the others play" test/app/recording.test.js', advice: true, on: ['app/', 'test/app/page.js', 'test/app/recording.test.js'] },
  // real-time playback, clicks and gaps measured as heard
  { name: 'playback', run: 'TEST_PAGES=playback node test/browser.js', advice: true, on: [...LIB, 'test/play.html', 'test/play.js', 'test/browser.js'] },
]
const ALL = ['test/scope.js', '.github/workflows/browser.yml']

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean)
const known = sha => { try { return git('cat-file', '-e', `${sha}^{commit}`), true } catch { return false } }

const [base, head = 'HEAD'] = process.argv.slice(2)
const changed = base === undefined ? [...git('diff', '--name-only', 'HEAD'), ...git('ls-files', '--others', '--exclude-standard')]
  : known(base) ? git('diff', '--name-only', base, head) : null
const under = (file, paths) => paths.some(p => p.endsWith('/') ? file.startsWith(p) : file === p)
const hit = (on, off = []) => changed.some(file => under(file, on) && !under(file, off))
const picked = !changed || hit(ALL) ? SUITES : SUITES.filter(s => hit(s.on, s.off))

console.log(JSON.stringify(picked.map(({ name, run, advice = false }) => ({ name, run, advice }))))
