#!/usr/bin/env node
// Progressive-disclosure Context Engine CLI: discovers, ranks, budgets and extracts excerpts for a task.
//   node scripts/context.mjs "fix auth bug" [--size small|medium|large] [--agent planner] [--session task-1] [--project shop] [--saving off|light|medium|max] [--budget auto|compact|standard|extended] [--loaded /a,/b] [--json]
import { HUB_ROOT, csv, parseArgs } from './lib/util.mjs';
import { buildContextPlan } from './lib/context.mjs';
import { tFor } from './lib/i18n.mjs';

const t = tFor(HUB_ROOT);
const { flags, positional } = parseArgs(process.argv.slice(2), { boolean: ['json', 'no-record'] });
const query = positional.join(' ').trim();
const str = (v) => (v !== undefined && v !== true ? String(v) : undefined);

if (!query && !str(flags.agent)) {
  console.error(t('context.cliUsage'));
  process.exit(2);
}

try {
  const plan = buildContextPlan(HUB_ROOT, {
    query,
    size: str(flags.size),
    agent: str(flags.agent) ?? null,
    team: str(flags.team) ?? null,
    project: str(flags.project) ?? null,
    sessionId: str(flags.session) ?? null,
    alreadyLoaded: csv(flags.loaded),
    savingLevel: str(flags.saving) ?? null,
    contextBudget: str(flags.budget) ?? null,
    recordMetric: !flags['no-record'],
  });

  if (flags.json) {
    console.log(JSON.stringify(plan, null, 2));
    process.exit(0);
  }

  console.log(t('context.cliHeader', { query: plan.query || `(agent: ${plan.agent})`, level: plan.policy.savingLevel, budget: plan.policy.maxTokens }));
  console.log(
    t('context.cliMetrics', {
      discovered: plan.metrics.filesDiscovered,
      read: plan.metrics.filesRead,
      selected: plan.metrics.filesSelected,
      tokens: plan.metrics.estimatedContextTokens,
      avoided: plan.metrics.estimatedTokensAvoided,
      latency: plan.metrics.latencyMs,
    }),
  );
  if (plan.selected.length) {
    console.log(t('context.cliSelected'));
    for (const s of plan.selected) {
      console.log(`  - [${s.layer}:${s.access}] ${s.vpath} (~${s.tokensEstimate} est. tok · ${s.reasons.join(', ')})`);
    }
  }
  if (plan.deferred.length) {
    console.log(t('context.cliDeferred', { count: plan.deferred.length }));
    for (const d of plan.deferred.slice(0, 6)) {
      console.log(`  · [${d.layer}] ${d.vpath} (${d.deferredReason})`);
    }
  }
} catch (e) {
  console.error(`✖ ${e.message}`);
  process.exit(2);
}
