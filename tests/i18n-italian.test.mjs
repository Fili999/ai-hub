// Tests for Italian secondary language support (English remains default).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_LANGUAGE, LANGUAGES, messages, translator } from '../scripts/lib/i18n.mjs';
import { SCHEMA, SECTIONS, checkPatch, settingsView, writeSettings } from '../scripts/lib/settings.mjs';
import { GUIDE_FILE_IT, renderGuide } from '../scripts/lib/guide.mjs';
import { loadDependencies } from '../scripts/lib/deps.mjs';
import { startServer } from '../ui/server.mjs';
import { cleanupAfter, makeHub, mktmp, REPO, run } from './helpers.mjs';

cleanupAfter();

const placeholders = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

test('i18n: English is default, Italian is secondary with 100% key and placeholder parity', () => {
  assert.equal(DEFAULT_LANGUAGE, 'en');
  assert.deepEqual(LANGUAGES, { en: 'English', it: 'Italiano' });

  const en = messages('en');
  const it = messages('it');
  const enKeys = Object.keys(en).sort();
  const itKeys = Object.keys(it).sort();

  assert.deepEqual(itKeys, enKeys, 'it.json must have the exact same keys as en.json');
  for (const key of enKeys) {
    assert.equal(typeof it[key], 'string', `it[${key}] must be a string`);
    assert.ok(it[key].length > 0, `it[${key}] must not be empty`);
    assert.deepEqual(placeholders(it[key]), placeholders(en[key]), `placeholder mismatch for key "${key}"`);
  }

  // Every Settings section, label, help, and enum valueLabel must resolve in both en and it
  for (const lang of ['en', 'it']) {
    const t = translator(lang);
    const dict = messages(lang);
    for (const sec of SECTIONS) {
      const k = `settings.section.${sec.id}.label`;
      assert.ok(k in dict, `missing ${k} in ${lang}.json`);
      assert.notEqual(t(k), k);
    }
    for (const [key, spec] of Object.entries(SCHEMA)) {
      for (const field of ['label', 'help']) {
        const k = `settings.${key}.${field}`;
        assert.ok(k in dict, `missing ${k} in ${lang}.json`);
      }
      if (spec.valueLabels) {
        for (const vk of Object.keys(spec.valueLabels)) {
          const k = `settings.${key}.valueLabel.${vk}`;
          assert.ok(k in dict, `missing ${k} in ${lang}.json`);
        }
      }
    }
  }
});

test('i18n: CLI output in Italian when AI_HUB_LANG=it', () => {
  const root = makeHub();
  const env = { AI_HUB_LANG: 'it' };

  const badMode = run('sync.mjs', ['--mode', 'invalid'], { root, env });
  assert.equal(badMode.code, 2);
  assert.match(badMode.err, /--mode deve essere auto, link o copy/);

  const badProv = run('sync.mjs', ['--provider', 'nope'], { root, env });
  assert.equal(badProv.code, 2);
  assert.match(badProv.err, /Sistema AI sconosciuto/);

  const setup = run('setup.mjs', ['--check'], { root, env });
  assert.match(setup.out, /AI Hub — preparazione di questo computer/);
  assert.match(setup.out, /Strumenti di sistema \(dependencies\.json\)/);

  const doc = run('doctor.mjs', [], { root, env });
  assert.match(doc.out, /Controllati \d+ elementi/);
});

test('i18n: settingsView in Italian and interface.language allows en (default) and it', () => {
  const root = makeHub();
  const v = settingsView(root, { lang: 'it' });
  assert.equal(v.schema['interface.language'].default, 'en');
  assert.deepEqual(v.schema['interface.language'].values, ['en', 'it']);
  assert.deepEqual(v.schema['interface.language'].valueLabels, { en: 'English', it: 'Italiano' });
  assert.equal(v.schema['interface.language'].label, 'Lingua');
  assert.equal(v.sections[0].label, 'Strumenti AI');

  assert.doesNotThrow(() => checkPatch({ 'interface.language': 'it' }, root));
  assert.doesNotThrow(() => checkPatch({ 'interface.language': 'en' }, root));
  assert.throws(() => checkPatch({ 'interface.language': 'fr' }, root));
});

test('i18n: dependencies.json resolves Italian descriptions when lang=it', () => {
  const depsEn = loadDependencies(REPO, 'en');
  const depsIt = loadDependencies(REPO, 'it');
  const nodeEn = depsEn.tools.find((t) => t.id === 'node');
  const nodeIt = depsIt.tools.find((t) => t.id === 'node');
  assert.match(nodeEn.why, /Runs every hub script/);
  assert.match(nodeIt.why, /Esegue tutti gli script/);
});

test('i18n: Italian live guide renders cleanly and repo GUIDE.it.md is up to date', () => {
  const root = makeHub();
  for (const machine of [false, true]) {
    const text = renderGuide(root, { lang: 'it', machine });
    assert.match(text, /# Guida all'AI Hub/);
    assert.match(text, /## In breve/);
    assert.match(text, /Oggi l'hub contiene/);
    assert.ok(!text.includes('{{live:'), 'no live placeholder left in Italian guide');
    assert.ok(!/sezione sconosciuta|non riesco a leggere/i.test(text), text);
  }

  const cli = run('guide.mjs', ['--stdout', '--lang', 'it'], { root, env: { AI_HUB_LANG: 'it' } });
  assert.equal(cli.code, 0, cli.err);
  assert.match(cli.out, /# Guida all'AI Hub/);

  const check = run('guide.mjs', ['--check', '--lang', 'it'], { root: REPO, env: { AI_HUB_LANG: 'it' } });
  assert.equal(check.code, 0, check.out + check.err);
  assert.ok(fs.existsSync(path.join(REPO, GUIDE_FILE_IT)), 'GUIDE.it.md must exist in repo');
});

test('i18n: sync writes Italian instructions block when language is it', () => {
  const root = makeHub();
  writeSettings(root, { 'interface.language': 'it', 'providers.claude': true, 'providers.codex': false, 'providers.antigravity': false, 'providers.opencode': false });
  const claudeDir = mktmp();
  const r = run('sync.mjs', ['--provider', 'claude', '--claude-md'], {
    root,
    env: { AI_HUB_LANG: '', CLAUDE_CONFIG_DIR: claudeDir },
  });
  assert.equal(r.code, 0, r.err);
  const claudeMd = fs.readFileSync(path.join(claudeDir, 'CLAUDE.md'), 'utf8');
  assert.match(claudeMd, /## Hub di skill e agenti \(ai-hub\)/);
});

test('i18n: web server serves Italian UI messages and guide when interface.language is it', async () => {
  const root = makeHub();
  writeSettings(root, { 'interface.language': 'it' });
  const prevLang = process.env.AI_HUB_LANG;
  delete process.env.AI_HUB_LANG;
  const srv = await startServer({ root, port: 0 });
  try {
    const base = srv.url.replace(/\/$/, '');
    const pageRes = await fetch(`${base}/`);
    assert.equal(pageRes.status, 200);
    const html = await pageRes.text();
    assert.match(html, /lang="it"/);
    const m = /<script type="application\/json" id="i18n">([\s\S]*?)<\/script>/.exec(html);
    assert.ok(m, 'i18n script tag present');
    const i18nPayload = JSON.parse(m[1]);
    assert.equal(i18nPayload.lang, 'it');
    assert.equal(i18nPayload.messages['ui.welcome.language'], 'Lingua');
    assert.equal(i18nPayload.messages['ui.tab.lab'], 'Lab');

    const headers = { 'X-Hub-Token': srv.token };
    const guideItRes = await fetch(`${base}/api/guide`, { headers });
    assert.equal(guideItRes.status, 200);
    const guideIt = await guideItRes.json();
    assert.match(guideIt.markdown, /# Guida all'AI Hub/);

    const guideEnRes = await fetch(`${base}/api/guide?lang=en`, { headers });
    assert.equal(guideEnRes.status, 200);
    const guideEn = await guideEnRes.json();
    assert.match(guideEn.markdown, /# AI Hub Guide/);
  } finally {
    await srv.close();
    if (prevLang !== undefined) process.env.AI_HUB_LANG = prevLang;
  }
});
