// The menus, the context menu, the palette, the tooltips and the keys; the Mac's menu bar; the server, the page and the
// helpers in page.js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TOP, TRACK, page, origin, tipOf, wholeLevels, open, menuRow, tab, edits, menu, noCues, write, tall, axis, drag, lengthIs } from './page.js'

// A control pointed at says what it is on a tag pointing at it, after a moment, the next at once; the browser's own
// tooltip never, the title back once the pointer leaves
test('editor: a control pointed at says what it is and does, on a tag pointing at it', async () => {
  await open()
  const play = page.locator('button.play'), tip = page.locator('.popoff-tip')
  await play.hover()
  await tip.waitFor()
  assert.equal(await tip.locator('.popoff-tip-name').innerText(), 'Play')
  assert.equal(await tip.locator('.popoff-tip-keys').innerText(), 'Space')
  assert.equal(await tip.locator('.popoff-tip-body').innerText(), 'Hold and drag to rewind or skip')
  assert.equal(await tip.getAttribute('data-side'), 'top', 'over the bar at the window\'s foot')
  const [p, t] = await Promise.all([play.boundingBox(), tip.boundingBox()])
  assert.ok(Math.abs(t.x + parseFloat(await tip.evaluate(el => el.style.getPropertyValue('--popoff-arrow'))) - (p.x + p.width / 2)) < 1, 'its tip at the button\'s middle')
  assert.equal(await play.getAttribute('title'), null, 'no browser tooltip meanwhile')
  // across to the next: after the same moment, none on the way
  await page.locator('button.loop').hover()
  await tip.waitFor({ state: 'hidden' })
  // a moment, short of popoff's 500 ms
  await page.waitForTimeout(250)
  assert.ok(!await tip.isVisible(), 'not at once')
  await page.waitForFunction(() => document.querySelector('.popoff-tip:popover-open .popoff-tip-name')?.textContent === 'Loop')
  assert.equal(await tip.locator('.popoff-tip-keys').innerText(), 'L')
  // a control whose popover is open has none: no tip, no card
  const rate = page.locator('.facts .fact').first()
  await rate.click()
  await page.locator('#rate-menu:popover-open').waitFor()
  // left and pointed at again, the press forgotten: still none while its menu is open
  await page.mouse.move(4, 4)
  await rate.hover({ position: { x: 3, y: 3 } })
  // past popoff's 500 ms: a tip that would show has
  await page.waitForTimeout(700)
  assert.ok(!await tip.isVisible() && !await page.locator('#rate-facts:popover-open').count(), 'none over its open menu\'s control')
  await page.keyboard.press('Escape')
  await page.mouse.move(4, 4)
  await tip.waitFor({ state: 'hidden' })
  assert.match(await play.getAttribute('title'), /^Play \(Space\)/)
  // a menu's row: beside the menu
  await page.locator('.menubar-item', { hasText: /^Select$/ }).click()
  await page.locator('.menubar-list .menu-row', { hasText: 'The next one like it' }).hover()
  await tip.waitFor()
  assert.equal(await tip.getAttribute('data-side'), 'right')
  assert.equal(await tip.innerText(), 'The next pause, or stretch between cues\n\nAlt and drag adds any other range')
  await page.keyboard.press('Escape')
})

// Every tooltip says what it is in two lines at the most, at the tooltip's own width (popoff's tag, its words parsed as
// it parses them: a name, then what it says): the page's titles, laid as the editor or as the chain; the commands'
// tips; every setting's words (help.js) as its row says them; every edit's words as the chain's edit, the palette's row
// and the list's row say them; every row of the list, for each kind of sound, each kind of edit open, a fragment
// selected; and the kind word's (readouts.js kindTip), what the listeners heard under a sound's own words, for a
// recording of the catalogue (its line and its credit, the site's own as written: the heard line gives way), each
// generated sound (samples.js) and a dropped file (what it is most like alone)
const CATALOGUE = [{ file: 'speech/gettysburg-address.mp3', name: 'Gettysburg Address', category: 'speech', kind: 'speech', about: 'The Gettysburg Address, 1863, read aloud\nJohn Greenman, LibriVox, public domain', by: 'John Greenman, LibriVox', license: 'Public domain', page: 'https://archive.org/details/gettysburg_johng_librivox' }]
test('editor: every tooltip says what it is in two lines at the most', async () => {
  await page.route('**/samples/index.json', route => route.fulfill({ json: CATALOGUE }))
  const sweep = () => page.evaluate(async () => {
    await document.fonts.ready
    const { parse } = await import('/assets/popoff.js'), { texts } = await import('/app/help.js'), { ops, GROUPS } = await import('/app/ops.js')
    const { commands } = await import('/app/editor/commands.js'), { findable, fragment } = await import('/app/editor/menus.js'), { state } = await import('/app/editor/context.js')
    const { kindTip } = await import('/app/editor/readouts.js'), { builtins } = await import('/app/sources.js'), { library } = await import('/app/library.js')
    await library('/samples/index.json')
    const tip = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'popoff-tip', popover: 'manual' }))
    tip.style.visibility = 'hidden'
    tip.innerHTML = '<p class="popoff-tip-head"><span class="popoff-tip-name"></span><kbd class="popoff-tip-keys"></kbd></p><p class="popoff-tip-body"></p>'
    tip.showPopover()
    const [name, keys] = tip.firstChild.children, body = tip.lastChild, line = parseFloat(getComputedStyle(tip).lineHeight)
    const lines = text => {
      const p = parse(text)
      Object.assign(name, { textContent: p.name }), Object.assign(keys, { textContent: p.keys, hidden: !p.keys }), Object.assign(body, { textContent: p.body, hidden: !p.body })
      return Math.round((tip.firstChild.offsetHeight + (p.body ? body.offsetHeight : 0)) / line)
    }
    // And as a build that sets small text at whole-pixel advances lays it (Chromium on Linux with full hinting, CI's
    // own): each glyph's advance rounded, no kerning, broken greedily at the tip's inner width. On 23 Nov CI counted 32
    // tooltips past two lines that a Mac, at fractional advances, had at two, the widest of them 6 % wider there; this
    // count names every one of those and four more, on the safe side, so the words are held here before CI sees them
    const ctx = document.createElement('canvas').getContext('2d'), box = getComputedStyle(tip), inner = parseFloat(box.maxWidth) - parseFloat(box.paddingLeft) - parseFloat(box.paddingRight)
    const whole = font => { const seen = new Map(); return s => { ctx.font = font; let n = 0; for (const ch of s) n += seen.get(ch) ?? (seen.set(ch, Math.round(ctx.measureText(ch).width)), seen.get(ch)); return n } }
    const head = whole(getComputedStyle(name).font), words = whole(getComputedStyle(body).font)
    const laid = (measure, s) => s.split('\n').reduce((n, par) => { let rows = 1, x = 0; for (const word of par.split(' ')) { const w = measure(word), gap = x ? measure(' ') : 0; if (x && x + gap + w > inner) rows++, x = w; else x += gap + w } return n + rows }, 0)
    const linesWhole = text => { const p = parse(text); return laid(head, p.name + (p.keys ? `  ${p.keys}` : '')) + (p.body ? laid(words, p.body) : 0) }
    const all = new Map(), add = (where, text) => typeof text === 'string' && text.trim() && !all.has(text) && all.set(text, where)
    for (const el of document.querySelectorAll('[title], [data-popoff-title], [data-tip]')) add(`the page's ${el.className || el.localName}`, el.getAttribute('title') ?? el.dataset.popoffTitle ?? el.dataset.tip)
    for (const c of commands) if (typeof c.tip === 'string') add(`command ${c.id}`, c.tip)
    for (const [op, t] of Object.entries(texts)) for (const [s, text] of Object.entries(t)) add(`setting ${op}.${s}`, text)
    for (const op of Object.values(ops)) if (op.text) add(`edit ${op.name}, the chain's`, `${op.text}\nAlt-click or B bypasses it`), add(`edit ${op.name}, the palette's`, `.${op.name}(): ${op.text}`)
    for (const kind of ['', 'speech', 'music', 'speech and music']) for (const channels of [1, 2]) for (const open of ['', ...GROUPS, 'Recipes'])
      for (const sel of [{}, { any: true, rows: fragment([1, 2], null, 1, kind) ?? [] }]) for (const g of findable('', state.restList ?? [], open, kind, {}, channels, sel)) for (const r of g.items) add(`the list's ${g.group}`, r.about)
    // (heard as the listeners say it at its longest: five classes it is most like, and its shares)
    const heard = { shares: { speech: .62, music: .3, noise: .08 }, like: [['speech', .91], ['narration, monologue', .88], ['male speech, man speaking', .8], ['conversation', .71], ['inside, small room', .6]] }
    for (const name of ['gettysburg-address.mp3', ...Object.keys(builtins), 'take.wav']) add(`the kind word's, ${name}`, kindTip(name, 'speech', { [name]: heard }))
    const long = [...all].map(([text, where]) => [where, Math.max(lines(text), linesWhole(text)), text]).filter(([, n]) => n > 2)
    tip.remove()
    return long
  })
  await open()
  assert.deepEqual(await sweep(), [], 'past two lines: where, how many, what it says')
  await open({ edits: 'chain' })
  assert.deepEqual(await sweep(), [], 'past two lines, the chain laid: where, how many, what it says')
  // the catalogue's sound keeps its line and its credit, the heard line gone; a generated one and a dropped file say
  // what they are most like
  const tips = await page.evaluate(async () => {
    const { kindTip } = await import('/app/editor/readouts.js'), like = { like: [['speech', .91], ['narration', .88], ['male speech, man speaking', .8]] }
    return ['gettysburg-address.mp3', 'chime.wav', 'take.wav'].map(n => kindTip(n, 'speech', { [n]: like }))
  })
  assert.deepEqual(tips, ['The Gettysburg Address, 1863, read aloud\nJohn Greenman, LibriVox, public domain', 'Airport chime, rising and falling\nMost like speech 0.91, narration 0.88', 'Most like speech 0.91, narration 0.88, male speech, man speaking 0.80'], 'under a line of its own, what stands in one line; alone, in two')
  await page.unroute('**/samples/index.json')
})

// The palette (⌘K), a notch over the picture: the edits for what is selected, then every method by kind; the words
// typed find one, the arrows go through them, Enter adds it, on the selection, and the panel turns to the edits with
// its card open. One the library can't run without a value gets its default written. Escape closes it.
test('editor: an edit from the palette goes on the selection, its card open among the edits', async () => {
  await open({ edits: true })
  const { box, x } = await axis(6.525), y = box.y + TOP + TRACK * .3
  await drag([x(1.01), y], [x(2.01) - x(1.01), 0])
  await page.keyboard.press('ControlOrMeta+K')
  const groups = await page.locator('.palette-group').allInnerTexts()
  assert.ok(groups[0] === 'For the selection' && groups.includes('Filter'), groups.join())
  assert.match(await page.locator('.tool-target').innerText(), /^For the selection, 0:01\.\d+–0:02\.\d+$/)
  await page.keyboard.press('Escape')
  await page.locator('#palette:popover-open').waitFor({ state: 'detached' })
  await page.keyboard.press('ControlOrMeta+K')
  await page.keyboard.type('cut lows')
  assert.deepEqual(await page.locator('.palette-list .tool strong').allInnerTexts(), ['Highpass'])
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => /\.highpass\(80, \{ at: [\d.]+, d: [\d.]+ \}\)$/.test(scriptText()))
  assert.ok(await edits(), 'the edits open on it')
  assert.equal(await page.locator('.step.open .step-name').innerText(), 'Highpass')
  await page.locator('.plot').focus()
  await page.keyboard.press('Escape')
  await wholeLevels().waitFor()
  assert.equal(await page.locator('.message.problem').count(), 0)
})

// The menus by what they act on: the file, the selection, what is selected, the view, the tracks, the methods, what
// plays and records. Each row does something: no row that only says what to do elsewhere (a disabled sentence), the
// methods once (Process, not Edit too), the takes under Transport, as Record is
test('editor: the menus, each by what it acts on, every row an action', async () => {
  await open()
  assert.deepEqual(await page.locator('.menubar-item').allInnerTexts(), ['File', 'Edit', 'Select', 'View', 'Track', 'Process', 'Transport', 'Help'])
  const rows = async name => {
    await page.locator('.menubar-item', { hasText: new RegExp(`^${name}$`) }).click()
    const list = await page.locator('.menubar-list:popover-open > .menu-row').evaluateAll(r => r.map(x => ({ label: x.querySelector('.menu-label').textContent, sub: x.classList.contains('has-sub') })))
    await page.keyboard.press('Escape')
    return list
  }
  const all = {}
  for (const name of ['File', 'Edit', 'Select', 'View', 'Track', 'Process', 'Transport']) all[name] = await rows(name)
  const labels = Object.values(all).flat().map(r => r.label)
  assert.ok(labels.every(l => !/^(A click|Another range|Shift with)/.test(l)), 'no sentence for a row')
  assert.deepEqual(labels.filter((l, i) => labels.indexOf(l) !== i), [], 'each row once')
  assert.ok(all.Edit.length <= 12 && all.Select.length <= 7, `Edit ${all.Edit.length}, Select ${all.Select.length}`)
  assert.ok(all.Transport.some(r => r.label === 'Takes') && all.Transport.some(r => /^Record/.test(r.label)))
})

// A tooltip only where the control doesn't say it: every button of no words (an icon) has one, a button that names
// itself none needed; the levels say their next fact pointed at
test('editor: every button of no words says what it is when pointed at', async () => {
  await open()
  const untitled = await page.evaluate(() => [...document.querySelectorAll('button, output')]
    .filter(el => !el.textContent.trim() && !el.closest('[title], [data-popoff-title], .cm-editor')).map(el => el.outerHTML.slice(0, 100)))
  assert.deepEqual(untitled, [])
  assert.equal(await page.locator('.readout').getAttribute('data-of'), 'all')
})

// Crop is clicked, never dragged, so it is no handle: the context menu has it, and K
test('editor: the context menu, or K, keeps only the selection', async () => {
  await open()
  await noCues()
  await write(`audio('chime.wav')`)
  await lengthIs('0:08.000')
  const { box, x } = await axis(8), y = box.y + TOP + TRACK * .3
  await drag([x(2), y], [x(4) - x(2), 0])
  await page.mouse.click(x(3), y, { button: 'right' })
  await page.locator('.menubar-menu .menu-row', { has: page.locator('.menu-label', { hasText: /^Crop$/ }) }).click()
  await page.waitForFunction(() => /\.crop\(\{ at: 2(\.0\d*)?, d: 2(\.0\d*)? \}\)$/.test(scriptText().trim()))
  await lengthIs('0:02.000')
  await page.keyboard.press('ControlOrMeta+Z')
  await lengthIs('0:08.000')
  await page.mouse.click(x(7.5), y)
  await drag([x(5), y], [x(6) - x(5), 0])
  await page.keyboard.press('k')
  await page.waitForFunction(() => /\.crop\(\{ at: 5(\.0\d*)?, d: 1(\.0\d*)? \}\)$/.test(scriptText().trim()))
  await lengthIs('0:01.000')
})

// A click seen on the picture: selected, the context menu takes the clicks out there alone (declick over the range), or
// rebuilds all of it from around it (repair), each a row of its own, no submenu to go through; the length kept. Every
// method is in Process by its kind, what it does said in its row
test('editor: the context menu takes the clicks out of the selection, or rebuilds it', async () => {
  await open()
  await noCues()
  await write(`audio('chime.wav')`)
  await lengthIs('0:08.000')
  const { box, x } = await axis(8), y = box.y + TOP + TRACK * .3
  await drag([x(2), y], [x(4) - x(2), 0])
  await page.mouse.click(x(3), y, { button: 'right' })
  await menuRow('Remove the clicks here').click()
  await page.waitForFunction(() => /\.declick\(\{ at: 2(\.0\d*)?, d: 2(\.0\d*)? \}\)$/.test(scriptText().trim()))
  await page.mouse.click(x(3), y, { button: 'right' })
  await menuRow('Rebuild from around it').click()
  await page.waitForFunction(() => /\.repair\(\{ at: 2(\.0\d*)?, d: 2(\.0\d*)? \}\)$/.test(scriptText().trim()))
  await lengthIs('0:08.000')
  // any method, by its kind: a filter over the selection
  await page.locator('.menubar-item', { hasText: /^Process$/ }).click()
  await menuRow('Filter').hover()
  // what each does, said in its row (the menus' words once took the tooltip's place, all at the window's corner)
  const row = await menuRow('Highpass').boundingBox(), said = await menuRow('Highpass').locator('.menu-keys').boundingBox()
  assert.ok(said.y >= row.y && said.y + said.height <= row.y + row.height + 1 && said.x > row.x, 'its words in its row')
  assert.equal(await menuRow('Highpass').locator('.menu-keys').innerText(), 'Cut lows')
  await menuRow('Highpass').click()
  await page.waitForFunction(() => /\.highpass\(80, \{ at: 2(\.0\d*)?, d: 2(\.0\d*)? \}\)$/.test(scriptText().trim()))
})

// A right-click, as in a text: inside the selection, the edits for it; then the methods it is most often given, always
// in the same places, and the search for any other; then those used last that are not among them, under Recent; in
// sections, no submenu. What the picture has a handle for (the fades, the level), how it draws, what the menus have for
// the sound as a whole (Select all, the voice split) are not its. Elsewhere the caret goes there first, the selection
// gone, and the menu has what a caret takes
test('editor: a right-click gives the edits for the selection, or puts the caret there and gives the caret\'s', async () => {
  await open()
  await noCues()
  await write(`audio('chime.wav')`)
  await lengthIs('0:08.000')
  const { box, x } = await axis(8), y = box.y + TOP + TRACK * .3
  const item = name => page.locator('.menubar-menu .menu-row', { has: page.locator('.menu-label', { hasText: new RegExp(`^${name}$`) }) })
  await drag([x(1), y], [x(3) - x(1), 0])
  await page.mouse.click(x(2), y, { button: 'right' })
  const own = () => page.locator('.menubar-menu > .menu-row .menu-label').allInnerTexts()
  const leads = ['Normalize', 'Remove the clicks here', 'Rebuild from around it', 'Find an edit…']
  assert.deepEqual(await own(), ['Cut', 'Copy', 'Paste', 'Delete', 'Crop', 'Mark it', ...leads])
  assert.equal(await page.locator('.menubar-menu .menu-row.has-sub').count(), 0, 'no submenu')
  await page.keyboard.press('Escape')
  // a method from Process, over the selection: offered again at once under Recent, kept with the page
  await menu('Process', 'Time & pitch', 'Reverse')
  await page.waitForFunction(() => /\.reverse\(\{ at: 1, d: 2 \}\)$/.test(scriptText()))
  // an edit in place: no panel opens over the picture
  assert.equal(await page.locator('.side-slab').isVisible(), false, 'the panel stays closed')
  await page.mouse.click(x(2), y, { button: 'right' })
  assert.deepEqual(await page.locator('.menubar-menu > .menu-group').allInnerTexts(), ['Recent'])
  assert.deepEqual(await own(), ['Cut', 'Copy', 'Paste', 'Delete', 'Crop', 'Mark it', ...leads, 'Reverse'])
  await item('Reverse').click()
  await page.waitForFunction(() => (scriptText().match(/\.reverse\(\{ at: 1, d: 2 \}\)/g) || []).length === 2)
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('audio-repl') || '{}').recent?.[0] === 'reverse')
  await page.mouse.click(x(6), y, { button: 'right' })
  assert.equal(await page.locator('.time').innerText(), '0:06.000')
  assert.deepEqual(await own(), ['Paste', 'Add a marker', 'Find an edit…', 'Reverse'], 'the caret\'s own, no Cut')
  // Esc closes it, the caret staying
  await page.keyboard.press('Escape')
  await page.locator('.menubar-menu').waitFor({ state: 'detached' })
  await page.mouse.click(x(6), y, { button: 'right' })
  await item('Add a marker').click()
  await page.waitForFunction(() => /\.mark\(6\)$/.test(scriptText()))
})

// A stretch is one method, its algorithm a choice on its card (fn/stretch.js, { method }), and so is a pitch shift
// (fn/pitch.js): the menus list Stretch once and Pitch once, as they name every method, in capitals; a method chosen is written into its call, the output as long as the factor says
test('editor: one Stretch, its algorithm a choice; the menus name each method in capitals', async () => {
  await open({ edits: true })
  await noCues()
  await write(`audio('chime.wav')`)
  await lengthIs('0:08.000')
  await page.locator('.menubar-item', { hasText: /^Process$/ }).click()
  await menuRow('Time & pitch').hover()
  const names = await page.locator('.menubar-sub:popover-open .menu-label').allInnerTexts()
  assert.deepEqual(names.filter(n => /^stretch/i.test(n)), ['Stretch'], names.join(', '))
  assert.deepEqual(names.filter(n => /^(pitch|formant shift|vocoder|paulstretch)/i.test(n)), ['Pitch'], 'the pitch shifts one Pitch, its method a choice')
  assert.ok(names.every(n => n[0] === n[0].toUpperCase()), names.join(', '))
  await page.keyboard.press('Escape')
  await write(`audio('chime.wav').stretch(1.5)`)
  await lengthIs('0:12.000')
  await tab('Edits')
  await page.locator('.step-name', { hasText: /^Stretch$/ }).click()
  // its settings built (what each says comes with the first card opened, help.js), Advanced among them
  await page.locator('.step.open .param').first().waitFor()
  const more = page.locator('.step.open .step-more')
  if (await more.count() && await more.getAttribute('aria-expanded') === 'false') await more.click()
  const method = page.locator('.step.open .param', { hasText: 'method' })
  // (its words as help.js has them now, two lines at the most: which method for which sound)
  assert.match(await method.evaluate(tipOf), /^phase-lock plays as it works; wsola for a voice/)
  await method.getByRole('button', { name: 'wsola', exact: true }).click()
  await page.waitForFunction(() => /stretch\(1\.5, \{ method: 'wsola' \}\)/.test(scriptText()))
  await lengthIs('0:12.000')
})

// The menu from the keys: F10 reaches it, the arrows go across and down and into a submenu, Enter runs, and the keys
// go back where they were
test('editor: the menu works from the keys, and gives them back', async () => {
  await open()
  await page.locator('.plot').focus()
  await page.keyboard.press('F10')
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'File')
  for (const key of ['ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowDown', 'ArrowDown', 'Enter']) await page.keyboard.press(key)
  // View, its second item: the spectrogram, in place of the waveform
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('audio-repl') || '{}').display === 'spec')
  assert.ok(await page.locator('.plot').evaluate(el => el === document.activeElement), 'the keys are back on the picture')
})

// A submenu and the pointer on its way to it (menu.js aims): crossing the rows under its own, heading into it, they let
// it pass, the submenu staying; resting on one, that one takes it; moved straight up or down, the next row takes it at once
test('editor: the pointer on its way to a submenu crosses the rows between, which take it only once it rests', async () => {
  await open()
  const lit = () => page.evaluate(() => document.activeElement.querySelector?.('.menu-label')?.textContent ?? '')
  const subs = () => page.locator('.menubar-sub:popover-open').count()
  const frame = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
  await page.locator('.menubar-item', { hasText: /^View$/ }).click()
  const show = await menuRow('Spectrogram options').boundingBox(), far = await menuRow('Snap').boundingBox(), zoom = await menuRow('Zoom').boundingBox()
  await page.mouse.move(show.x + 30, show.y + show.height / 2)
  await page.locator('.menubar-sub:popover-open').waitFor()
  const sub = await page.locator('.menubar-sub:popover-open').boundingBox()
  assert.ok(sub.y + sub.height > far.y + far.height, 'the submenu reaches past Snap, rows down')
  // down and right over the rows between and onto Snap's far end, by the submenu's edge
  await page.mouse.move(far.x + far.width - 4, far.y + far.height / 2, { steps: 12 })
  await frame()
  assert.equal(await lit(), 'Spectrogram options', 'the row crossed lets it pass')
  assert.equal(await subs(), 1, 'its submenu still open')
  // gone out of the menus from there and resting: nothing, the row it last crossed taking nothing
  await page.mouse.move(far.x + far.width - 4, far.y + far.height + 400)
  // resting past the 300 ms a row takes the pointer in (menu.js REST)
  await page.waitForTimeout(500)
  assert.equal(await lit(), 'Spectrogram options', 'out of the menus, nothing changes')
  assert.equal(await subs(), 1)
  await page.mouse.move(show.x + 30, show.y + show.height / 2)
  await page.mouse.move(zoom.x + zoom.width - 4, zoom.y + zoom.height / 2, { steps: 12 })
  // rested there: Zoom's, its own submenu opening a moment on
  await page.waitForFunction(() => document.activeElement.querySelector?.('.menu-label')?.textContent === 'Zoom')
  await page.locator('.menubar-sub:popover-open .menu-row', { hasText: /^In/ }).waitFor()
  // straight up a row: that row's at once, Zoom's submenu gone
  await page.mouse.move(zoom.x + zoom.width - 4, zoom.y - zoom.height / 2, { steps: 4 })
  await frame()
  assert.equal(await lit(), 'Pitch curve')
  assert.equal(await subs(), 0)
  await page.keyboard.press('Escape')
})

test('desktop: the app is told the panels and the menus with the page\'s own icons; an item picked there runs here', async () => {
  await page.addInitScript(() => {
    globalThis.__told = []
    globalThis.webkit = { messageHandlers: { app: { postMessage: m => __told.push(JSON.parse(JSON.stringify(m))) } } }
  })
  // the page as the app opens it (?desktop): laid out for it from the first paint, its bar and its panels' buttons the
  // app's own; the bridge to the app (desktop/app.js) the page's to load
  await page.goto(origin + '/app/?desktop')
  await wholeLevels().waitFor({ state: 'attached' })
  assert.deepEqual(await page.evaluate(() => [document.documentElement.classList.contains('desktop'), ...['.app > .bar', '.panes > .side-head'].map(s => getComputedStyle(document.querySelector(s)).display)]), [true, 'none', 'none'])
  await page.waitForFunction(() => __told.some(m => m.menus && m.toolbar?.length))
  const { told, panels, drawn } = await page.evaluate(async () => {
    const { glyph } = await import('/app/icons.js')
    const walk = items => items.filter(it => it !== '-' && !it.group).map(it => ({ label: it.label, icon: it.icon ? glyph(it.icon) : '', ...it.items && { items: walk(it.items) } }))
    const shape = items => items.filter(it => !it.separator && !it.group).map(it => ({ label: it.label, icon: it.icon, ...it.items && { items: shape(it.items) } }))
    const told = __told.findLast(m => m.menus)
    return {
      told: { toolbar: told.toolbar.map(({ label, icon }) => ({ label, icon })), menus: told.menus.map(m => shape(m.items)) },
      panels: [...document.querySelectorAll('.side-head .panels button[role="tab"]')].map(b => ({ label: b.getAttribute('aria-label'), icon: b.querySelector('svg').outerHTML })),
      drawn: document.querySelector('.menubar').menus().map(m => walk(m.items))
    }
  })
  assert.deepEqual(told.toolbar, panels, 'each panel, its button\'s icon')
  assert.ok(panels.length >= 1 && panels.every(p => /<path d="[^"]+"/.test(p.icon)))
  assert.deepEqual(told.menus, drawn, 'each item\'s icon as the page\'s menus draw it, none where it has none')
  const icons = told.menus.flat(Infinity).flatMap(function all(it) { return [it, ...(it.items ?? []).flatMap(all)] }).filter(it => it.icon)
  assert.ok(icons.length >= 11, 'the Process menu\'s kinds at least, an icon each')
  // View › Waveform options › Colormap › Magma, picked in the app's menu
  const id = await page.evaluate(() => {
    const menus = __told.findLast(m => m.menus).menus, find = (items, label) => items.find(it => it.label === label)
    return find(find(find(menus.find(m => m.name === 'View').items, 'Waveform options').items, 'Colormap').items, 'Magma').id
  })
  await page.evaluate(id => audioHost.run(id), id)
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('audio-repl') || '{}').wave?.map === 'magma')
  // the window's title: the sound's name alone, as the page's title begins (whatever the page's own name after it)
  await page.waitForFunction(() => document.title.includes(' · '))
  await page.evaluate(() => { __told.length = 0; dispatchEvent(new Event('pointerup')) })
  await page.waitForFunction(() => __told.some(m => m.menus))
  const [named, title] = await page.evaluate(() => [document.title, __told.findLast(m => m.menus).title])
  assert.equal(title, named.slice(0, named.lastIndexOf(' · ')), named)
})
