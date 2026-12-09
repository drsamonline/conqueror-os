'use strict';
/**
 * Conqueror OS — localisation suite.
 *
 * The app's interface strings live in the markup and the nav table; the runtime
 * catalogue is generated from them by tools/extract-strings.py. This suite drives
 * the REAL app in a headless DOM and asserts that the catalogue is complete in
 * both directions, that switching language actually changes what is rendered and
 * what assistive technology announces, that the choice survives a reload, and
 * that a missing translation degrades to English rather than to a raw key.
 *
 *   node tests/i18n.test.js [path-to-html]     (defaults to src/index.html)
 *
 * The structural half (catalogue == markup, no orphan keys, no English copied into
 * a translation, inline block not stale) is tools/extract-strings.py --check, run
 * as its own CI step: a Python tool reading the same source is a second opinion,
 * not a duplicate assertion.
 */
const fs = require('fs');
const path = require('path');
const { Window } = require('happy-dom');

const file = process.argv[2] || path.join(__dirname, '..', 'src', 'index.html');
const html = fs.readFileSync(file, 'utf8');

const results = [];
function ok(name, cond, detail) {
  results.push({ name, pass: !!cond, detail: cond ? '' : (detail || '') });
}
function eq(name, actual, expected) {
  ok(name, actual === expected, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

/* The JSON catalogue block is a <script>, so the usual "strip every <script>" trick
   would delete the very thing under test. Strip only the executable ones. */
const htmlNoScripts = html.replace(/<script(?![^>]*type="application\/json")[\s\S]*?<\/script>/g, '');
const appjs = html
  .match(/<script>[\s\S]*?<\/script>/g)
  .map(x => x.replace(/^<script>/, '').replace(/<\/script>$/, ''))
  .reduce((a, b) => (a.length >= b.length ? a : b));

function boot(storageSeed) {
  const window = new Window({ url: 'https://local.test/#/dashboard' });
  window.print = () => {};
  window.confirm = () => true;
  if (storageSeed) window.localStorage.setItem('conquerorOS.v1', storageSeed);
  const { document } = window;
  document.write(htmlNoScripts);
  window.eval(appjs);
  return window;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  /* ---------------------------------------------------------------- catalogue */
  const w = boot();
  const I18n = w.I18n;
  ok('runtime: window.I18n is exposed', !!I18n);
  ok('runtime: the inline catalogue block is read', !!I18n && Object.keys(I18n.data).length >= 3,
    I18n ? Object.keys(I18n.data).join(',') : 'no I18n');

  const en = I18n.data.en || {};
  const langs = I18n.langs;
  eq('catalogue: English is one of the languages', langs.indexOf('en') >= 0, true);
  eq('catalogue: Hindi and Gujarati ship', langs.indexOf('hi') >= 0 && langs.indexOf('gu') >= 0, true);
  ok('catalogue: it is not empty', Object.keys(en).length >= 20, Object.keys(en).length + ' keys');

  const enKeys = Object.keys(en).sort();
  for (const lang of langs) {
    if (lang === 'en') continue;
    const table = I18n.data[lang];
    eq(`catalogue: ${lang} has exactly the English key set`, Object.keys(table).sort().join('|'), enKeys.join('|'));
    const empty = Object.keys(table).filter(k => !String(table[k]).trim());
    ok(`catalogue: ${lang} has no empty translation`, empty.length === 0, empty.join(','));
    const copied = Object.keys(table).filter(k => table[k] === en[k]);
    ok(`catalogue: ${lang} is actually translated (no English copied in)`, copied.length === 0, copied.join(','));
  }

  /* -------------------------------------------- markup ↔ catalogue, both ways */
  const { document } = w;
  const declared = [];
  document.querySelectorAll('[data-i18n]').forEach(el => declared.push(el.getAttribute('data-i18n')));
  document.querySelectorAll('[data-i18n-attr]').forEach(el => {
    el.getAttribute('data-i18n-attr').split(';').forEach(pair => {
      const key = pair.split(':')[1];
      if (key && key.trim()) declared.push(key.trim());
    });
  });
  ok('markup: the shell declares translatable strings', declared.length >= 10, declared.length + ' declared');
  const missing = declared.filter(k => !(k in en));
  ok('markup: every declared key has an English string', missing.length === 0, missing.join(','));
  const used = new Set(declared);
  document.querySelectorAll('#primary-nav a').forEach(a => {
    // nav labels are rendered from the nav table, whose keys are nav.<id>
    const href = a.getAttribute('href') || '';
    const id = href.replace('#/', '');
    if (id) used.add('nav.' + id);
  });
  ['shell.recent.empty', 'shell.skip'].forEach(k => used.add(k));

  /* The other two declaring sites: t() call sites in the render functions, and the
     tracker type table. Both are read by tools/extract-strings.py, so both have to
     be counted here or a key they declare would look orphaned the moment it is
     added — and a key they stop declaring would look fine. */
  const callKeys = [...appjs.matchAll(/\bt\("([a-z0-9][a-z0-9.\-]*)"\s*,\s*"/g)].map(m => m[1]);
  ok('source: the render functions declare translatable strings', callKeys.length >= 20, callKeys.length + ' call sites');
  callKeys.forEach(k => used.add(k));
  const typeKeys = [...html.matchAll(/i18nKey:"([^"]+)"/g)].map(m => m[1]);
  eq('source: every tracker type declares a catalogue key', typeKeys.length, 5);
  typeKeys.forEach(k => used.add(k));
  const undeclared = [...callKeys, ...typeKeys].filter(k => !(k in en));
  ok('catalogue: every call site and type key has an English string', undeclared.length === 0, undeclared.join(','));
  const orphans = enKeys.filter(k => !used.has(k));
  ok('catalogue: no orphaned key that nothing renders', orphans.length === 0, orphans.join(','));

  /* ----------------------------------------------------------- default state */
  eq('default: the app opens in English', I18n.current(), 'en');
  const nav = () => [...document.querySelectorAll('#primary-nav .nav-text, #primary-nav a')]
    .map(a => (a.querySelector('.nav-text') || a).textContent.trim());
  ok('default: the navigation is English', nav().indexOf('Library') >= 0, nav().join('|'));
  eq('default: <html lang> is en', document.documentElement.lang, 'en');
  const brand = document.querySelector('.brand small').textContent.trim();
  eq('default: the brand subtitle is English', brand, 'Resilience Operating System');
  eq('default: the search hint is English',
    document.getElementById('search-box-label').textContent.trim(), 'Search everything…');
  eq('default: the search placeholder is English',
    document.getElementById('search-input').getAttribute('placeholder'),
    'Search titles, chapters, quotes, exercises, journal…');

  /* --------------------------------------------------------- switch to Hindi */
  eq('switch: set("hi") reports success', I18n.set('hi'), true);
  eq('switch: the language is Hindi', I18n.current(), 'hi');
  eq('switch: <html lang> follows the interface', document.documentElement.lang, 'hi');
  const hiNav = nav();
  ok('switch: the navigation is Hindi', hiNav.indexOf('पुस्तकालय') >= 0, hiNav.join('|'));
  eq('switch: the brand subtitle is Hindi',
    document.querySelector('.brand small').textContent.trim(), I18n.data.hi['shell.brand.sub']);
  eq('switch: the sidebar heading is Hindi',
    document.querySelector('.recent-box h3').textContent.trim(), I18n.data.hi['shell.recent']);
  eq('switch: the search hint is Hindi',
    document.getElementById('search-box-label').textContent.trim(), I18n.data.hi['shell.search.hint']);
  eq('switch: the search placeholder is Hindi',
    document.getElementById('search-input').getAttribute('placeholder'), I18n.data.hi['shell.search.placeholder']);
  eq('switch: a translated ARIA label reaches assistive technology',
    document.getElementById('menu-toggle').getAttribute('aria-label'), I18n.data.hi['aria.toggle-nav']);
  eq('switch: the breadcrumb trail is Hindi',
    document.querySelector('#breadcrumb span:last-child').textContent.trim(), I18n.data.hi['nav.dashboard']);
  ok('switch: the language selector reflects the choice',
    document.getElementById('lang-select').value === 'hi',
    document.getElementById('lang-select').value);

  /* ------------------------------------------------------- switch to Gujarati */
  eq('switch: set("gu") reports success', I18n.set('gu'), true);
  eq('switch: the language is Gujarati', I18n.current(), 'gu');
  ok('switch: the navigation is Gujarati', nav().indexOf('પુસ્તકાલય') >= 0, nav().join('|'));

  /* ------------------------------------------------------ the Trackers view */
  const w4 = boot();
  w4.location.hash = '#/trackers';
  w4.dispatchEvent(new w4.Event('hashchange'));
  const tv = w4.document;
  eq('trackers: the heading is English', tv.querySelector('#main h1').textContent.trim(), 'Trackers');
  eq('trackers: the save button is English', tv.getElementById('t-save').textContent.trim(), 'Save entry');
  const enTabs = [...tv.querySelectorAll('#tracker-tabs button')].map(b => b.textContent.trim());
  ok('trackers: the type tabs are English', enTabs[1] === 'Sleep (hrs)', enTabs.join('|'));
  eq('trackers: the bars say what they are', tv.querySelector('.bar-chart').getAttribute('aria-label'),
    'Bars: the daily value, last 14 days');
  eq('trackers: the trend line names the tracker it belongs to',
    tv.querySelector('.spark').getAttribute('aria-label'), 'Trend of Mood');
  eq('trackers: the heatmap names the tracker it belongs to',
    tv.querySelector('.heatmap').getAttribute('aria-label'), 'Calendar heatmap of Mood');
  eq('trackers: the legend is in the catalogue', tv.querySelector('.hint').textContent.indexOf('7-day average') >= 0, true);
  ok('trackers: the empty state is English',
    tv.querySelector('#tracker-list .empty-state').textContent.trim().indexOf('No entries yet') >= 0);

  eq('trackers: the language switch reaches the view', w4.I18n.set('hi'), true);
  eq('trackers: the heading is Hindi', tv.querySelector('#main h1').textContent.trim(), w4.I18n.data.hi['trackers.title']);
  eq('trackers: the save button is Hindi', tv.getElementById('t-save').textContent.trim(), w4.I18n.data.hi['trackers.save']);
  const hiTabs = [...tv.querySelectorAll('#tracker-tabs button')].map(b => b.textContent.trim());
  eq('trackers: the type tabs are Hindi', hiTabs[1], w4.I18n.data.hi['trackers.type.sleep']);
  ok('trackers: the log heading names the type in Hindi',
    tv.querySelector('#main h4').textContent.trim().indexOf(w4.I18n.data.hi['trackers.type.mood']) >= 0,
    tv.querySelector('#main h4').textContent.trim());
  ok('trackers: the empty state is Hindi',
    tv.querySelector('#tracker-list .empty-state').textContent.trim().indexOf(w4.I18n.data.hi['trackers.empty']) >= 0,
    tv.querySelector('#tracker-list .empty-state').textContent.trim());
  eq('trackers: the bars are Hindi', tv.querySelector('.bar-chart').getAttribute('aria-label'),
    w4.I18n.data.hi['trackers.chart.bars']);
  eq('trackers: the trend label is Hindi and names the tracker',
    tv.querySelector('.spark').getAttribute('aria-label'),
    w4.I18n.data.hi['trackers.chart.trend'] + ' ' + w4.I18n.data.hi['trackers.type.mood']);
  eq('trackers: the heatmap label is Hindi and names the tracker',
    tv.querySelector('.heatmap').getAttribute('aria-label'),
    w4.I18n.data.hi['trackers.heatmap'] + ' ' + w4.I18n.data.hi['trackers.type.mood']);
  ok('trackers: the legend is Hindi', tv.querySelector('.hint').textContent.indexOf(w4.I18n.data.hi['trackers.chart.average']) >= 0,
    tv.querySelector('.hint').textContent.trim());
  eq('trackers: the delete action is Hindi', w4.I18n.data.hi['trackers.delete'] === 'Delete', false);
  eq('trackers: the language switch reaches Gujarati too', w4.I18n.set('gu'), true);
  eq('trackers: the type tabs are Gujarati', tv.querySelectorAll('#tracker-tabs button')[0].textContent.trim(),
    w4.I18n.data.gu['trackers.type.mood']);

  /* ------------------------------------ the Trackers tail: the correlation result,
     the New-tracker prompts and the edit modal. These were the last English in the
     view, and each was English for a different reason: the sentence was assembled
     from English fragments inline, the two prompts were literals, and editTracker's
     entry was a local named `t` that shadowed the translate function - so that modal
     could not be translated at all, however complete the catalogue was. */
  eq('tail: back to Hindi', w4.I18n.set('hi'), true);
  const ph = s => (String(s).match(/\{[a-z]+\}/g) || []).sort().join(',');
  eq('placeholders: the correlation sentence has four, in English',
    ph(w4.I18n.data.en['trackers.corr.result']), '{direction},{n},{r},{strength}');
  for (const lang of w4.I18n.langs) {
    eq(`placeholders: ${lang} keeps all four in the correlation sentence`,
      ph(w4.I18n.data[lang]['trackers.corr.result']), '{direction},{n},{r},{strength}');
  }

  // the correlation with nothing to correlate
  tv.getElementById('corr-go').click();
  eq('correlation: "not enough days" is Hindi',
    tv.getElementById('corr-out').textContent.trim(), w4.I18n.data.hi['trackers.corr.few']);

  // ...and with four overlapping days of two trackers
  const dayKey = i => { const d = new Date(); d.setDate(d.getDate() - i);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  const seed = { settings: { lang: 'hi' }, trackers: [] };
  for (let i = 0; i < 4; i++) {
    seed.trackers.push({ id: 'm' + i, trackerType: 'mood', date: dayKey(i), value: 1 + i, notes: '', createdAt: 1 });
    seed.trackers.push({ id: 's' + i, trackerType: 'sleep', date: dayKey(i), value: 8 - i, notes: '', createdAt: 1 });
  }
  const w5 = boot(JSON.stringify(seed));
  w5.location.hash = '#/trackers';
  w5.dispatchEvent(new w5.Event('hashchange'));
  const tv5 = w5.document;
  tv5.getElementById('corr-a').value = 'mood';
  tv5.getElementById('corr-b').value = 'sleep';
  tv5.getElementById('corr-go').click();
  const res = tv5.getElementById('corr-out').textContent.trim();
  ok('correlation: the result sentence is Hindi', res.indexOf('\u092a\u093f\u092f\u0930\u094d\u0938\u0928') === 0, res);
  ok('correlation: it reports the real r and the real day count', /-?\d\.\d\d/.test(res) && res.indexOf('4') >= 0, res);
  ok('correlation: no placeholder survives into the page', res.indexOf('{') === -1, res);
  const words = ['trackers.corr.strong', 'trackers.corr.moderate', 'trackers.corr.weak'];
  ok('correlation: the strength word comes from the catalogue',
    words.some(k => res.indexOf(w5.I18n.data.hi[k]) >= 0), res);

  // the edit modal
  const editBtn = tv5.querySelector('[data-edit-tracker]');
  ok('edit: the entries list offers an Edit action', !!editBtn);
  editBtn.click();
  await sleep(30);
  /* the NEWEST overlay: a first run already carries the welcome dialog, so a
     querySelector on the first one would test that dialog instead */
  const topModal = () => { const all = [...tv5.querySelectorAll('.x-overlay')]; return all.length ? all[all.length - 1].querySelector('.x-modal') : null; };
  const box = topModal();
  ok('edit: the modal opened', !!box);
  eq('edit: the heading is Hindi', box.querySelector('h3').textContent.trim(), w5.I18n.data.hi['trackers.edit.title']);
  eq('edit: the Save button is Hindi', box.querySelector('[data-save]').textContent.trim(), w5.I18n.data.hi['trackers.modal.save']);
  eq('edit: the Cancel button is Hindi', box.querySelector('[data-no]').textContent.trim(), w5.I18n.data.hi['trackers.modal.cancel']);
  ok('edit: no English label survives in the modal',
    ['Edit entry', 'Cancel', 'Save', 'Date', 'Value', 'Notes'].every(w => box.textContent.indexOf(w) === -1),
    box.textContent.trim().slice(0, 120));
  box.querySelector('[data-no]').click();

  // the New-tracker prompts
  tv5.querySelector('[data-new]').click();
  await sleep(30);
  const p1 = topModal();
  ok('new tracker: the first prompt opened', !!p1);
  eq('new tracker: the first title is Hindi', p1.querySelector('h3').textContent.trim(), w5.I18n.data.hi['trackers.new.title']);
  eq('new tracker: the first prompt text is Hindi', p1.querySelector('p').textContent.trim(), w5.I18n.data.hi['trackers.new.name']);
  p1.querySelector('[data-in]').value = '\u092a\u093e\u0928\u0940';
  p1.querySelector('[data-yes]').click();
  await sleep(30);
  const p2 = topModal();
  ok('new tracker: the second prompt opened', !!p2);
  eq('new tracker: the second title is Hindi', p2.querySelector('h3').textContent.trim(), w5.I18n.data.hi['trackers.new.type']);
  eq('new tracker: the second prompt text is Hindi', p2.querySelector('p').textContent.trim(), w5.I18n.data.hi['trackers.new.type.hint']);
  p2.querySelector('[data-no]').click();
  await sleep(30);

  /* --------------------------------------------------------------- refusals */
  eq('refuse: an unknown language is rejected', I18n.set('fr'), false);
  eq('refuse: the previous language survives the refusal', I18n.current(), 'gu');

  /* ------------------------------------------------------------- persistence */
  await sleep(350);                       // persist() debounces for 250 ms
  const saved = JSON.parse(w.localStorage.getItem('conquerorOS.v1') || '{}');
  eq('persistence: the choice is written to storage', saved.settings && saved.settings.lang, 'gu');

  const w2 = boot(w.localStorage.getItem('conquerorOS.v1'));
  eq('persistence: a reload opens in Gujarati', w2.I18n.current(), 'gu');
  eq('persistence: a reload renders the Gujarati navigation',
    [...w2.document.querySelectorAll('#primary-nav .nav-text')].map(x => x.textContent.trim()).indexOf('પુસ્તકાલય') >= 0, true);
  eq('persistence: a reload keeps <html lang> in step', w2.document.documentElement.lang, 'gu');

  /* ------------------------------------------- the Today view speaks too (v3.5) */
  const wT = boot();
  const d4 = wT.document;
  const H = () => d4.querySelector('#main h1').textContent.trim();
  const sections = () => [...d4.querySelectorAll('#main .section-title')].map(e => e.textContent.trim());
  const widgetHeads = () => [...d4.querySelectorAll('#main .widget h3')].map(e => e.textContent.trim());
  /* A reference, not a node: render() replaces #main's children, so a captured
     element goes stale the moment the language changes — which is exactly the
     failure this test caught on its first run. */
  const lede = () => d4.querySelector('#main .lede');

  eq('view: the Today view opens in English', H(), 'Today');
  eq('view: its lede is English', lede().textContent.trim(),
    'Where you are, and the next meaningful action to take.');
  ok('view: the mission widget is English', widgetHeads().indexOf("Today's Mission") >= 0, widgetHeads().join('|'));
  eq('view: the section titles are English', sections().join('|'),
    "Today's prompt|On this day|Favorite quotes|Shortcuts");
  eq('view: the streak counts in English', d4.querySelector('#main .streak-num').textContent.trim(), '0 days');

  const hashBefore = d4.location.hash;
  eq('view: switching to Hindi succeeds', wT.I18n.set('hi'), true);
  eq('view: switching re-renders the view in place, without a navigation', d4.location.hash, hashBefore);
  eq('view: the Today heading is Hindi', H(), wT.I18n.data.hi['view.today.title']);
  eq('view: the lede is Hindi', lede().textContent.trim(), wT.I18n.data.hi['view.today.lede']);
  ok('view: the mission widget is Hindi',
    widgetHeads().indexOf(wT.I18n.data.hi['view.today.mission.title']) >= 0, widgetHeads().join('|'));
  eq('view: the section titles are Hindi', sections().join('|'),
    ['view.today.prompt.title', 'view.today.onthisday', 'view.today.quotes', 'view.today.shortcuts']
      .map(k => wT.I18n.data.hi[k]).join('|'));
  ok('view: the streak counts in Hindi',
    d4.querySelector('#main .streak-num').textContent.trim().endsWith(wT.I18n.data.hi['view.today.day.other']),
    d4.querySelector('#main .streak-num').textContent);
  ok('view: a translated line keeps its markup instead of escaping it',
    d4.querySelector('#main p.muted kbd') !== null, 'no <kbd> survived translation');
  ok('view: no English leaks into the Hindi Today view',
    !/Today|Reading Progress|Review Queue|On this day|Favorite quotes|Shortcuts|Continue reading/.test(d4.querySelector('#main').textContent),
    d4.querySelector('#main').textContent.slice(0, 160));

  eq('view: switching to Gujarati succeeds', wT.I18n.set('gu'), true);
  eq('view: the Today heading is Gujarati', H(), wT.I18n.data.gu['view.today.title']);
  eq('view: switching back to English succeeds', wT.I18n.set('en'), true);
  eq('view: switching back restores the English view', H(), 'Today');

  /* ------------------------------------------------------------ fallback path */
  const w3 = boot();
  const fallback = w3.I18n.t('nav.library', 'Library');
  eq('fallback: a known key resolves', fallback, 'Library');
  w3.I18n.data.hi['test.only-in-english'] = undefined;   // never shipped, but proves the order
  delete w3.I18n.data.hi['test.only-in-english'];
  const enOnly = Object.assign({}, w3.I18n.data.en, { 'test.english-only': 'English only' });
  const hiSparse = Object.assign({}, w3.I18n.data.hi);
  delete hiSparse['test.english-only'];
  w3.I18n.data.en = enOnly;
  w3.I18n.data.hi = hiSparse;
  w3.I18n.set('hi');
  eq('fallback: a key missing from Hindi falls back to English', w3.I18n.t('test.english-only', 'x'), 'English only');
  eq('fallback: a key in no catalogue falls back to the caller literal', w3.I18n.t('no.such.key', 'literal'), 'literal');
  eq('fallback: a key in no catalogue and no literal falls back to the key', w3.I18n.t('no.such.key'), 'no.such.key');

  /* ---------------------------------------------------------------- report */
  const passed = results.filter(r => r.pass).length;
  results.forEach(r => {
    if (!r.pass) console.log('FAIL  ' + r.name + (r.detail ? '  [' + r.detail + ']' : ''));
    else console.log('PASS  ' + r.name);
  });
  console.log(`\n${passed}/${results.length} passed`);
  if (passed !== results.length) process.exitCode = 1;
})().catch(err => {
  console.error('i18n suite crashed:', err);
  process.exitCode = 1;
});
