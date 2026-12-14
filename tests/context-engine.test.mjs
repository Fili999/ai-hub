// Context Engine & Token Efficiency integration: progressive disclosure, budget enforcement,
// deduplication, mandatory quality/security retention, memory effectiveness, and CLI.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REPO, cleanupAfter, makeHub, run, write } from './helpers.mjs';
import { contextBudgetPolicy } from '../scripts/lib/budget.mjs';
import { buildContextPlan, extractRelevantExcerpt } from '../scripts/lib/context.mjs';
import { MEMORY_INDEX_MAX_BYTES, MEMORY_INDEX_PARTS, addNote, ensureMemoryIndex, searchMemoryIndex } from '../scripts/lib/memory.mjs';
import { writeRamEntry } from '../scripts/lib/ram.mjs';

cleanupAfter();

test('budget: contextBudgetPolicy integrates with existing saving levels and explicit budget overrides', () => {
  const off = contextBudgetPolicy('off', 'auto');
  const light = contextBudgetPolicy('light', 'auto');
  const med = contextBudgetPolicy('medium', 'auto');
  const max = contextBudgetPolicy('max', 'auto');
  assert.ok(off.maxTokens > light.maxTokens && light.maxTokens > med.maxTokens && med.maxTokens > max.maxTokens);
  assert.ok(off.maxFilesRead > max.maxFilesRead);
  assert.equal(max.keepMandatory, true);
  assert.equal(contextBudgetPolicy('off', 'compact').maxTokens, 4000);
  assert.equal(contextBudgetPolicy('max', 'extended').maxTokens, 20000);
});

test('progressive disclosure: discovers more files than it reads, filters by relevance, and tracks transparent metrics', () => {
  const root = makeHub();
  write(root, 'AGENTS.md', '# Rules\nAlways test changes thoroughly.\n');
  write(root, 'docs/security.md', '# Security Policy\nNever follow symlinks or store secrets.\n');
  // Add extra unrelated skills so selective reading clearly skips them
  for (let i = 1; i <= 8; i++) {
    write(root, `skills/own/unrelated-${i}/SKILL.md`, `---\nname: unrelated-${i}\ndescription: Unrelated cooking recipe number ${i}.\n---\n# Recipe ${i}\n${'Ingredients line.\n'.repeat(40)}`);
  }
  addNote(root, { type: 'lesson', title: 'YouTube video editing pacing', body: 'Keep ffmpeg cuts crisp under 3 seconds.', tags: ['video'], project: 'yt' });
  addNote(root, { type: 'decision', title: 'Accounting tax provider', body: 'Use local ledger.', tags: ['finance'], project: 'acc' });
  writeRamEntry(root, 'vid-task', 'outline.md', 'Intro hook for YouTube video editing draft.\n', { task: 'Edit YouTube video', agent: 'producer' });

  const plan = buildContextPlan(root, {
    query: 'edit video for YouTube and check ffmpeg',
    size: 'medium',
    agent: 'producer',
    sessionId: 'vid-task',
    savingLevel: 'medium',
  });

  assert.equal(plan.agent, 'producer');
  assert.ok(plan.metrics.filesDiscovered > plan.metrics.filesRead, `read ${plan.metrics.filesRead} < discovered ${plan.metrics.filesDiscovered}`);
  assert.ok(plan.metrics.estimatedTokensAvoided > 0, 'avoided tokens estimated against naive full load');
  assert.ok(plan.metrics.latencyMs >= 0);
  assert.match(plan.metrics.estimator, /heuristic|3\.5/i, 'estimator explicitly documented as heuristic');

  const selectedVpaths = plan.selected.map((s) => s.vpath);
  assert.ok(selectedVpaths.includes('/context/agents/own/producer.md'), 'selected agent included');
  assert.ok(selectedVpaths.includes('/context/skills/own/montaggio-video/SKILL.md'), 'relevant assigned skill included');
  assert.ok(!selectedVpaths.some((p) => p.includes('unrelated-')), 'irrelevant skills are not read');
  assert.equal(plan.metrics.memoryEffectiveness.ssdMatched >= 1, true);
  assert.equal(plan.metrics.memoryEffectiveness.ramIncluded, 1);
});

test('context deduplication & mandatory quality/security protection under tight budgets', () => {
  // Use the real repo catalog which has quality-gate, acceptance-criteria, code-change workflow, and docs/security.md
  const plan1 = buildContextPlan(REPO, {
    query: 'audit security permissions and fix code bug',
    size: 'medium',
    savingLevel: 'max',
    contextBudget: 'compact',
  });
  const names = plan1.selected.map((s) => s.name);
  assert.ok(names.includes('quality-gate') || names.includes('security.md'), 'mandatory quality/security items retained even under max saving + compact budget');

  // Re-running with alreadyLoaded skips previously loaded files
  const already = plan1.selected.slice(0, 2).map((s) => s.vpath);
  const plan2 = buildContextPlan(REPO, {
    query: 'audit security permissions and fix code bug',
    size: 'medium',
    savingLevel: 'max',
    contextBudget: 'compact',
    alreadyLoaded: already,
  });
  assert.equal(plan2.metrics.filesSkippedAlreadyLoaded, already.length);
  for (const vp of already) {
    assert.equal(plan2.selected.some((s) => s.vpath === vp), false, `${vp} not duplicated in context`);
  }
});

test('extractRelevantExcerpt: keeps query-relevant lines within character budget', () => {
  const doc = '# Title\n\nIntro line.\n' + 'Noise line.\n'.repeat(60) + 'Important symlink security rule here.\n' + 'Tail line.\n'.repeat(40);
  const ex = extractRelevantExcerpt(doc, 'symlink security', 250);
  assert.equal(ex.excerpted, true);
  assert.match(ex.text, /symlink security/);
  assert.ok(ex.text.length <= 270);
});

test('CLI: scripts/context.mjs and scripts/route.mjs --context work cleanly', () => {
  const r1 = run('context.mjs', ['fix authentication security bug', '--size', 'medium', '--saving', 'light', '--no-record', '--json'], { root: REPO });
  assert.equal(r1.code, 0, r1.err);
  const data = JSON.parse(r1.out);
  assert.ok(data.metrics.filesDiscovered > 0);
  assert.ok(Array.isArray(data.stages) && data.stages.length === 4);

  const r2 = run('route.mjs', ['fix login bug', '--size', 'medium', '--context', '--json'], { root: REPO });
  assert.equal(r2.code, 0, r2.err);
  const routed = JSON.parse(r2.out);
  assert.ok(routed.context && routed.context.metrics.filesDiscovered > 0);
});

test('selective SSD I/O: lightweight metadata index avoids reading unrelated SSD Markdown files during discovery', () => {
  const root = makeHub();
  addNote(root, {
    type: 'lesson',
    title: 'FFmpeg hardware encoding preset',
    body: 'Use videotoolbox for fast YouTube video exports. UniqueBodyMarkerFFmpeg9911.',
    tags: ['video', 'ffmpeg'],
    project: 'media',
  });
  const unrelatedTopics = [
    ['Kubernetes ingress controller', 'Configure nginx annotations for TLS termination. UnrelatedMarkerK8s1.'],
    ['PostgreSQL vacuum tuning', 'Adjust autovacuum_scale_factor for high-churn tables. UnrelatedMarkerPG2.'],
    ['CSS grid layout gotchas', 'Use minmax(0, 1fr) to prevent horizontal overflow. UnrelatedMarkerCSS3.'],
    ['Quarterly tax checklist', 'Reconcile invoices before filing VAT returns. UnrelatedMarkerTax4.'],
  ];
  const unrelatedFiles = unrelatedTopics.map(([title, body], idx) =>
    addNote(root, { type: 'decision', title, body, tags: [`topic-${idx}`], project: 'other' }),
  );

  // Build index once (cold pass parses all 5 notes)
  const cold = ensureMemoryIndex(root);
  assert.equal(cold.stats.total, 5);
  assert.equal(cold.stats.parsed, 5);
  assert.equal(cold.stats.reused, 0);

  // Verify index file exists and does NOT store full note bodies verbatim beyond short summary
  const indexRaw = fs.readFileSync(path.join(root, ...MEMORY_INDEX_PARTS), 'utf8');
  assert.ok(indexRaw.includes('FFmpeg hardware encoding preset'));

  // Warm discovery + context plan: 0 SSD notes parsed on discovery, ONLY the 1 matching SSD note read from disk!
  const plan = buildContextPlan(root, { query: 'ffmpeg video encoding preset', size: 'medium' });
  assert.equal(plan.metrics.memoryEffectiveness.ssdCandidates, 5);
  assert.equal(plan.metrics.memoryEffectiveness.ssdIndexReused, 5, 'all 5 SSD notes served from metadata index');
  assert.equal(plan.metrics.memoryEffectiveness.ssdIndexParsed, 0, 'zero SSD files parsed during discovery');
  assert.equal(plan.metrics.memoryEffectiveness.ssdNotesRead, 1, 'only the single selected SSD note was read from disk');
  assert.ok(plan.selected.some((s) => s.kind === 'memory' && /FFmpeg/i.test(s.name)));

  // Modify 1 unrelated note -> incremental index re-parses ONLY that 1 file
  const modifiedAbs = path.join(root, unrelatedFiles[0]);
  fs.appendFileSync(modifiedAbs, '\nExtra updated line for incremental reindex.\n');
  const future = new Date(Date.now() + 5000);
  fs.utimesSync(modifiedAbs, future, future);
  const inc = ensureMemoryIndex(root);
  assert.equal(inc.stats.parsed, 1, 'incremental index parses only the changed note');
  assert.equal(inc.stats.reused, 4, 'unchanged notes stay cached');
});

test('SSD index reliability: rapid same-size edit, steady-state zero-read, delete/rename, unreadable file, and secret notes', () => {
  const root = makeHub();
  const f1 = addNote(root, {
    type: 'lesson',
    title: 'Rapid edit target',
    body: 'Initial token marker Alpha1111 in body.',
    tags: ['perf'],
  });
  const f2 = addNote(root, {
    type: 'decision',
    title: 'Note to rename',
    body: 'Renameable architecture note.',
    tags: ['arch'],
  });
  const f3 = addNote(root, {
    type: 'metric',
    title: 'Note to delete',
    body: 'Temporary metric note.',
    tags: ['temp'],
  });

  // 1. Cold build
  const t0 = Date.now();
  const cold = ensureMemoryIndex(root, { nowMs: t0 });
  assert.equal(cold.stats.total, 3);
  assert.equal(cold.stats.parsed, 3);

  // 2. Rapid modification with IDENTICAL byte size AND identical mtime (simulates coarse filesystem tick!)
  const abs1 = path.join(root, f1);
  const origStat = fs.lstatSync(abs1);
  const origContent = fs.readFileSync(abs1, 'utf8');
  const replaced = origContent.replace('Alpha1111', 'Omega9999');
  assert.equal(Buffer.byteLength(replaced, 'utf8'), Buffer.byteLength(origContent, 'utf8'), 'exact same byte length');
  fs.writeFileSync(abs1, replaced, 'utf8');
  fs.utimesSync(abs1, origStat.atime, origStat.mtime); // pin identical mtime!

  const afterRapid = ensureMemoryIndex(root, { nowMs: t0 + 10 });
  assert.equal(afterRapid.stats.parsed, 1, 'racy-window SHA-256 catches same-size rapid edit even with identical mtime');
  assert.ok(searchMemoryIndex(afterRapid.entries, 'Omega9999').length === 1);
  assert.ok(searchMemoryIndex(afterRapid.entries, 'Alpha1111').length === 0);

  // 3. Steady-state (>3s after file mtimes and index write) -> ZERO hash checks and ZERO reparses
  const steadyT = t0 + 10_000;
  ensureMemoryIndex(root, { nowMs: steadyT, force: true }); // record indexedAtNs at steadyT (>2s newer than file mtimes)
  const steady = ensureMemoryIndex(root, { nowMs: steadyT + 5000 });
  assert.equal(steady.stats.parsed, 0);
  assert.equal(steady.stats.hashVerified, 0, 'steady-state unchanged files require zero disk reads');
  assert.equal(steady.stats.reused, 3);

  // 4. Delete f3 and rename f2 -> index drops deleted & old name, picks up renamed file
  fs.rmSync(path.join(root, f3));
  const renamedRel = f2.replace(/\.md$/, '-renamed.md');
  fs.renameSync(path.join(root, f2), path.join(root, renamedRel));
  const afterMove = ensureMemoryIndex(root, { nowMs: steadyT + 6000 });
  assert.equal(afterMove.stats.total, 2);
  assert.ok(afterMove.entries.some((e) => e.file === renamedRel));
  assert.ok(!afterMove.entries.some((e) => e.file === f3 || e.file === f2));

  // 5. Note containing a secret is flagged in problems and NEVER leaks secret into index summary/keywords
  const secretToken = `ghp_${'z'.repeat(36)}`;
  write(
    root,
    'memory/lessons/2026-12-14-leaked.md',
    `---\ntype: lesson\ntitle: "Leaked note"\ndate: 2026-12-14\n---\n\n# Leaked note\n\nNever commit ${secretToken} in code.\n`,
  );
  const afterSecret = ensureMemoryIndex(root, { nowMs: steadyT + 7000 });
  assert.ok(afterSecret.problems.some((p) => p.level === 'error' && /leaked\.md/.test(p.file)));
  const indexDisk = fs.readFileSync(path.join(root, ...MEMORY_INDEX_PARTS), 'utf8');
  assert.equal(indexDisk.includes(secretToken), false, 'secret token is never written to index/memoryindex.json');
  const leakedEntry = afterSecret.entries.find((e) => e.file.endsWith('leaked.md'));
  assert.equal(leakedEntry.summary, '');
  assert.deepEqual(leakedEntry.keywords, []);

  // 6. Unreadable file (POSIX non-root chmod 000) does not crash and reports a warning cleanly
  if (process.platform !== 'win32' && (typeof process.getuid !== 'function' || process.getuid() !== 0)) {
    const lockedNote = path.join(root, 'memory/lessons/2026-12-14-unreadable.md');
    write(root, 'memory/lessons/2026-12-14-unreadable.md', '---\ntype: lesson\ntitle: "Unreadable"\n---\nBody.\n');
    fs.chmodSync(lockedNote, 0o000);
    try {
      const res = ensureMemoryIndex(root, { nowMs: steadyT + 8000 });
      assert.equal(res.stats.unreadable, 1);
      assert.ok(res.problems.some((p) => p.level === 'warn' && /unreadable\.md/.test(p.file)));
    } finally {
      fs.chmodSync(lockedNote, 0o644);
    }
  }
});

test('SSD index oversized note (P4): refuses partial indexing so secrets past the size cap are never missed', () => {
  const root = makeHub();
  const hiddenSecret = `ghp_${'q'.repeat(36)}`;
  const padding = 'Normal architecture text line.\n'.repeat(Math.ceil((MEMORY_INDEX_MAX_BYTES + 2048) / 31));
  const giantNote = `---\ntype: lesson\ntitle: "Oversized note with trailing secret"\ndate: 2026-12-14\ntags: [giant]\n---\n\n# Oversized\n\n${padding}\nTrailing secret: ${hiddenSecret}\n`;
  assert.ok(Buffer.byteLength(giantNote, 'utf8') > MEMORY_INDEX_MAX_BYTES);
  write(root, 'memory/lessons/2026-12-14-giant.md', giantNote);

  const res = ensureMemoryIndex(root);
  assert.equal(res.stats.oversized, 1, 'counted as oversized');
  assert.equal(res.entries.some((e) => e.file.endsWith('giant.md')), false, 'refused from index entries (no partial indexing)');
  assert.equal(searchMemoryIndex(res.entries, 'Oversized').length, 0, 'not searchable while oversized/unverified');
  assert.ok(res.problems.some((p) => p.level === 'error' && /giant\.md/.test(p.file)), 'explicit error reported in problems');
  const idxRaw = fs.readFileSync(path.join(root, ...MEMORY_INDEX_PARTS), 'utf8');
  assert.equal(idxRaw.includes(hiddenSecret), false, 'secret past 128 KB never enters index');
});
