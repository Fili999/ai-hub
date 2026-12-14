// Context Engine & Token Efficiency integration: progressive disclosure, budget enforcement,
// deduplication, mandatory quality/security retention, memory effectiveness, and CLI.
import test from 'node:test';
import assert from 'node:assert/strict';
import { REPO, cleanupAfter, makeHub, run, write } from './helpers.mjs';
import { contextBudgetPolicy } from '../scripts/lib/budget.mjs';
import { buildContextPlan, extractRelevantExcerpt } from '../scripts/lib/context.mjs';
import { addNote } from '../scripts/lib/memory.mjs';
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
