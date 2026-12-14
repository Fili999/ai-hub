// Model assignment modes (Single Model, Multi Model, Hybrid), inheritance, overrides, validation,
// provider-specific conversion across all 4 adapters, sync end-to-end, and backwards-compatible migration.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REPO, cleanupAfter, makeHub, mktmp, run, write } from './helpers.mjs';
import { loadProviders, convertAgent } from '../scripts/lib/providers.mjs';
import {
  deleteModelProfile,
  loadModelConfig,
  resolveAgentModelPolicy,
  resolveModelMatrix,
  saveModelConfig,
  setActiveModelProfile,
  validateModelConfig,
} from '../scripts/lib/model-config.mjs';
import { readSettings, settingsProblems } from '../scripts/lib/settings.mjs';

cleanupAfter();

const providers = loadProviders(REPO);
const devData = { name: 'developer', description: 'Builds code.', tools: 'Read, Edit', 'model-tier': 'balanced', 'effort-tier': 'medium', model: 'sonnet', effort: 'medium' };
const devAgent = {
  name: 'developer',
  data: devData,
  body: 'Write clean code.\n',
  text: '---\nname: developer\ndescription: Builds code.\ntools: Read, Edit\nmodel: sonnet\neffort: medium\nmodel-tier: balanced\neffort-tier: medium\n---\nWrite clean code.\n',
};

test('SINGLE MODEL: all agents inherit the same global default, overriding frontmatter and per-agent overrides', () => {
  const cfg = {
    mode: 'single',
    default: { model: 'opus', effort: 'high', 'model-tier': 'high', 'effort-tier': 'high', tools: { codex: { model: 'gpt-5-codex', effort: 'high' } } },
    agents: { developer: { 'model-tier': 'fast', 'effort-tier': 'low' } },
  };
  const cl = resolveAgentModelPolicy(providers.claude, 'developer', devData, cfg);
  assert.equal(cl.model, 'opus');
  assert.equal(cl.effort, 'high');
  assert.equal(cl.modelSource, 'global-default');

  const cx = resolveAgentModelPolicy(providers.codex, 'developer', devData, cfg);
  assert.equal(cx.model, 'gpt-5-codex');
  assert.equal(cx.effort, 'high');

  const ag = resolveAgentModelPolicy(providers.antigravity, 'developer', devData, cfg);
  assert.equal(ag.model, 'pro');
  assert.equal(ag.effort, null);

  // convertAgent replaces Claude frontmatter sonnet/medium with opus/high
  const clConv = convertAgent(providers.claude, devAgent, { resolved: cl });
  assert.equal(clConv.generated, true);
  assert.match(clConv.content, /^model: opus$/m);
  assert.match(clConv.content, /^effort: high$/m);

  // Single mode with inherit strips explicit model/effort so all agents inherit the session model
  const inheritCfg = { mode: 'single', default: { inherit: true }, agents: {} };
  const clInh = resolveAgentModelPolicy(providers.claude, 'developer', devData, inheritCfg);
  assert.equal(clInh.model, null);
  assert.equal(clInh.effort, null);
  const clInhConv = convertAgent(providers.claude, devAgent, { resolved: clInh });
  assert.equal(clInhConv.generated, true);
  assert.doesNotMatch(clInhConv.content, /^model:/m);
  assert.doesNotMatch(clInhConv.content, /^effort:/m);
});

test('MULTI MODEL: independent per-agent configuration via frontmatter and per-agent overrides', () => {
  const cfg = {
    mode: 'multi',
    default: { 'model-tier': 'high', 'effort-tier': 'high' }, // ignored in multi mode
    agents: {
      tester: { 'model-tier': 'fast', 'effort-tier': 'low' },
      researcher: { inherit: true },
    },
  };
  // developer has no override → uses its own frontmatter (sonnet/medium)
  const dev = resolveAgentModelPolicy(providers.claude, 'developer', devData, cfg);
  assert.equal(dev.model, 'sonnet');
  assert.equal(dev.effort, 'medium');
  assert.equal(dev.modelSource, 'frontmatter');

  // tester uses per-agent override (fast/low → haiku/low on Claude, flash on Antigravity)
  const testerCl = resolveAgentModelPolicy(providers.claude, 'tester', {}, cfg);
  assert.equal(testerCl.model, 'haiku');
  assert.equal(testerCl.effort, 'low');
  assert.equal(testerCl.modelSource, 'agent-override');
  assert.equal(resolveAgentModelPolicy(providers.antigravity, 'tester', {}, cfg).model, 'flash');

  // researcher explicitly set to inherit → session model (null) even if frontmatter had model-tier
  const res = resolveAgentModelPolicy(providers.claude, 'researcher', { 'model-tier': 'high' }, cfg);
  assert.equal(res.model, null);
  assert.equal(res.modelSource, 'session-inherit');
});

test('HYBRID: global default applies to all agents unless overridden; partial overrides inherit remaining fields', () => {
  const cfg = {
    mode: 'hybrid',
    default: { 'model-tier': 'high', 'effort-tier': 'high' },
    agents: {
      developer: { model: 'sonnet' }, // overrides Claude model, inherits effort-tier: high from global default
      researcher: { model: 'inherit' }, // explicitly inherits global default
      tester: { 'model-tier': 'fast' }, // overrides portable tier, inherits effort-tier: high
    },
  };
  const dev = resolveAgentModelPolicy(providers.claude, 'developer', { 'model-tier': 'fast', 'effort-tier': 'low' }, cfg);
  assert.equal(dev.model, 'sonnet');
  assert.equal(dev.effort, 'high', 'effort inherited from global default');
  assert.equal(dev.modelSource, 'agent-override');
  assert.equal(dev.effortSource, 'global-default');

  const res = resolveAgentModelPolicy(providers.claude, 'researcher', { 'model-tier': 'fast' }, cfg);
  assert.equal(res.model, 'opus', 'model: inherit resolves to global default (high -> opus)');
  assert.equal(res.effort, 'high');
  assert.equal(res.modelSource, 'global-default');

  const tstCl = resolveAgentModelPolicy(providers.claude, 'tester', {}, cfg);
  assert.equal(tstCl.model, 'haiku');
  assert.equal(tstCl.effort, 'high');
  assert.equal(resolveAgentModelPolicy(providers.antigravity, 'tester', {}, cfg).model, 'flash');

  // Unlisted agent (security) automatically inherits global default without editing its agent file
  const sec = resolveAgentModelPolicy(providers.claude, 'security', { 'model-tier': 'fast' }, cfg);
  assert.equal(sec.model, 'opus');
  assert.equal(sec.effort, 'high');
  assert.equal(sec.modelSource, 'global-default');
});

test('validation: rejects invalid modes, unsupported efforts, malformed IDs; warns on unmapped tiers', () => {
  const bad = validateModelConfig(
    {
      mode: 'invalid-mode',
      default: { effort: 'turbo', tools: { antigravity: { effort: 'high' }, unknownTool: { model: 'x' } } },
      agents: { 'bad agent name': { model: 'has space' } },
    },
    providers,
  );
  assert.equal(bad.ok, false);
  const msgs = bad.errors.map((e) => e.message).join('\n');
  assert.match(msgs, /Invalid model assignment mode/i);
  assert.match(msgs, /not supported by Claude Code/i);
  assert.match(msgs, /does not support an effort parameter/i);
  assert.match(msgs, /unknown AI tool/i);
  assert.match(msgs, /Invalid agent name/i);

  // Unmapped portable tier on Codex produces a warning, not an error
  const warnCheck = validateModelConfig(
    { mode: 'single', default: { 'model-tier': 'high' }, agents: {} },
    providers,
    { enabledProviders: ['claude', 'codex'] },
  );
  assert.equal(warnCheck.ok, true);
  assert.ok(warnCheck.warnings.some((w) => /Codex/i.test(w.message)));
});

test('persistence, migration, sync end-to-end, and models CLI across all 4 tools', () => {
  const root = makeHub();
  write(root, 'agents/own/planner.md', '---\nname: planner\ndescription: Plans work.\ntools: Read\nmodel-tier: high\neffort-tier: high\n---\nPlan.\n');
  write(root, 'agents/own/tester.md', '---\nname: tester\ndescription: Tests work.\ntools: Read\nmodel-tier: balanced\neffort-tier: medium\n---\nTest.\n');

  // Backwards compatibility: existing settings.json without models section loads cleanly with zero problems
  assert.deepEqual(settingsProblems(root), []);
  assert.equal(loadModelConfig(root).mode, 'multi');
  assert.equal(readSettings(root)['models.mode'], 'multi');

  // Save Hybrid configuration into settings.json
  saveModelConfig(
    root,
    {
      mode: 'hybrid',
      default: { 'model-tier': 'high', 'effort-tier': 'high', tools: { opencode: { model: 'ollama/qwen3:30b', effort: 'high' } } },
      agents: { tester: { 'model-tier': 'fast', 'effort-tier': 'low' } },
    },
    { knownAgents: ['producer', 'planner', 'tester'] },
  );
  assert.equal(readSettings(root)['models.mode'], 'hybrid');
  assert.equal(readSettings(root)['models.defaultModelTier'], 'high');
  assert.equal(settingsProblems(root).filter((p) => /error/i.test(p)).length, 0);

  // Sync to all 4 providers and verify converted agent files reflect Hybrid mode
  const home = mktmp();
  const env = { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), AI_HUB_LANG: 'en' };
  const s = run('sync.mjs', ['--provider', 'claude,codex,antigravity,opencode', '--mode', 'copy'], { root, env });
  assert.equal(s.code, 0, s.err + s.out);

  assert.match(fs.readFileSync(path.join(home, '.claude/agents/planner.md'), 'utf8'), /^model: opus$/m);
  assert.match(fs.readFileSync(path.join(home, '.claude/agents/tester.md'), 'utf8'), /^model: haiku$/m);
  assert.match(fs.readFileSync(path.join(home, '.claude/agents/tester.md'), 'utf8'), /^effort: low$/m);
  assert.match(fs.readFileSync(path.join(home, '.gemini/config/agents/planner.md'), 'utf8'), /^model: "pro"$/m);
  assert.match(fs.readFileSync(path.join(home, '.gemini/config/agents/tester.md'), 'utf8'), /^model: "flash"$/m);
  assert.match(fs.readFileSync(path.join(home, '.codex/agents/tester.toml'), 'utf8'), /^model_reasoning_effort = "low"$/m);
  assert.match(fs.readFileSync(path.join(home, '.config/opencode/agents/planner.md'), 'utf8'), /^model: "ollama\/qwen3:30b"$/m);

  // Verify models CLI
  const rMode = run('models.mjs', ['set-mode', 'single', '--json'], { root });
  assert.equal(rMode.code, 0, rMode.err);
  assert.equal(JSON.parse(rMode.out).config.mode, 'single');

  const rMat = run('models.mjs', ['matrix', '--json'], { root });
  assert.equal(rMat.code, 0, rMat.err);
  assert.equal(JSON.parse(rMat.out).mode, 'single');
  const mat = resolveModelMatrix(root, [{ id: 'agent:tester', name: 'tester', origin: 'own', modelTier: 'balanced' }], readSettings(root));
  assert.equal(mat.rows[0].resolved.claude.model, 'opus', 'single mode overrides tester to global default high -> opus');
});

test('per-project model profiles: create Project A/B/C, switch active profile, sync --project, validate, and delete', () => {
  const root = makeHub();
  write(root, 'agents/own/planner.md', '---\nname: planner\ndescription: Plans work.\ntools: Read\nmodel-tier: high\neffort-tier: high\n---\nPlan.\n');
  write(root, 'agents/own/tester.md', '---\nname: tester\ndescription: Tests work.\ntools: Read\nmodel-tier: balanced\neffort-tier: medium\n---\nTest.\n');

  // Project A: Single Model fast
  saveModelConfig(root, { mode: 'single', default: { 'model-tier': 'fast', 'effort-tier': 'low' }, agents: {} }, { project: 'project-a', label: 'Project A', activate: true });
  // Project B: Hybrid (global high, tester fast)
  saveModelConfig(root, { mode: 'hybrid', default: { 'model-tier': 'high', 'effort-tier': 'high' }, agents: { tester: { 'model-tier': 'fast', 'effort-tier': 'low' } } }, { project: 'project-b', label: 'Project B' });

  assert.equal(loadModelConfig(root).activeProfile, 'project-a');
  assert.equal(loadModelConfig(root).mode, 'single');
  assert.deepEqual(settingsProblems(root), []);

  // Sync uses active project-a (both planner & tester become haiku)
  const home = mktmp();
  const env = { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), AI_HUB_LANG: 'en' };
  assert.equal(run('sync.mjs', ['--provider', 'claude', '--mode', 'copy'], { root, env }).code, 0);
  assert.match(fs.readFileSync(path.join(home, '.claude/agents/planner.md'), 'utf8'), /^model: haiku$/m);
  assert.match(fs.readFileSync(path.join(home, '.claude/agents/tester.md'), 'utf8'), /^model: haiku$/m);

  // Sync with --project project-b overrides to Project B (planner=opus, tester=haiku)
  assert.equal(run('sync.mjs', ['--provider', 'claude', '--project', 'project-b', '--mode', 'copy'], { root, env }).code, 0);
  assert.match(fs.readFileSync(path.join(home, '.claude/agents/planner.md'), 'utf8'), /^model: opus$/m);
  assert.match(fs.readFileSync(path.join(home, '.claude/agents/tester.md'), 'utf8'), /^model: haiku$/m);

  // Switch active profile to project-b via CLI and verify project-list + delete
  const useB = run('models.mjs', ['project-use', 'project-b', '--no-sync', '--json'], { root });
  assert.equal(useB.code, 0, useB.err);
  assert.equal(JSON.parse(useB.out).activeProfile, 'project-b');

  const list = JSON.parse(run('models.mjs', ['project-list', '--json'], { root }).out);
  assert.equal(list.profiles.length, 3, 'default + project-a + project-b');

  assert.throws(() => deleteModelProfile(root, 'default'), /default/i);
  deleteModelProfile(root, 'project-b');
  assert.equal(loadModelConfig(root).activeProfile, 'default', 'deleting active profile falls back to default');
  setActiveModelProfile(root, 'project-a');
  assert.equal(loadModelConfig(root).activeProfile, 'project-a');
});
