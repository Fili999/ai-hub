// AI-Hub Lab API and UI view tests: overview, ROM/RAM/SSD endpoints, model config persistence,
// VFS endpoints with traversal protection, progressive disclosure simulation, and Lab view rendering.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer } from '../ui/server.mjs';
import { inspectAgentMonitor, readRecentTranscriptActivity } from '../scripts/lib/monitor.mjs';
import { cleanupAfter, makeHub, mktmp, run, write } from './helpers.mjs';

cleanupAfter();

const origin = (app) => `http://127.0.0.1:${app.port}`;
const client = (app) => ({
  get: async (p) => {
    const r = await fetch(origin(app) + p, { headers: { 'X-Hub-Token': app.token } });
    return { status: r.status, body: await r.json().catch(() => null) };
  },
  post: async (p, body) => {
    const r = await fetch(origin(app) + p, {
      method: 'POST',
      headers: { 'X-Hub-Token': app.token, Origin: origin(app), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: r.status, body: await r.json().catch(() => null) };
  },
});

const isoEnv = () => {
  const home = mktmp();
  return { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CODEX_HOME: path.join(home, '.codex') };
};

test('Lab server APIs: overview, ROM/RAM/SSD operations, model assignment, VFS explorer, and context preview', async () => {
  const root = makeHub();
  write(root, 'AGENTS.md', '# Hub Core Policy\n');
  const app = await startServer({ root, port: 0, quiet: true, syncEnv: isoEnv() });
  const api = client(app);

  try {
    // 1. Overview
    const ov = await api.get('/api/lab/overview');
    assert.equal(ov.status, 200);
    assert.equal(ov.body.architecture.modelMode, 'multi');
    assert.ok(ov.body.memory.layers.ROM.files >= 1);

    // 2. RAM write, inspect, cleanup (clear-all requires confirm: true)
    const rw = await api.post('/api/lab/memory/ram/write', { sessionId: 'lab-1', file: 'notes.md', content: 'Intermediate result.', task: 'Test task' });
    assert.equal(rw.status, 200);
    assert.equal(rw.body.result.vpath, '/memory/ram/lab-1/notes.md');

    const rwSecret = await api.post('/api/lab/memory/ram/write', { sessionId: 'lab-1', file: 'bad.md', content: 'password: MySecretPassword123' });
    assert.equal(rwSecret.status, 400);

    const noConfirm = await api.post('/api/lab/memory/ram/cleanup', { all: true });
    assert.equal(noConfirm.status, 400, 'destructive clear-all requires confirm: true');

    // 3. SSD note add + secret rejection
    const ssdOk = await api.post('/api/lab/memory/ssd/add', { type: 'lesson', title: 'Lab SSD note', body: 'Saved from Lab.', tags: ['lab'] });
    assert.equal(ssdOk.status, 200);
    assert.match(ssdOk.body.file, /^memory\/lessons\//);

    const ssdSecret = await api.post('/api/lab/memory/ssd/add', { type: 'lesson', title: 'Leak', body: `ghp_${'z'.repeat(36)}` });
    assert.equal(ssdSecret.status, 400);

    // 4. Models GET & POST (Single / Multi / Hybrid)
    const mGet = await api.get('/api/lab/models');
    assert.equal(mGet.status, 200);
    assert.equal(mGet.body.mode, 'multi');

    const mSave = await api.post('/api/lab/models', {
      mode: 'hybrid',
      default: { 'model-tier': 'high', 'effort-tier': 'high' },
      agents: { producer: { 'model-tier': 'fast', 'effort-tier': 'low' } },
    });
    assert.equal(mSave.status, 200);
    assert.equal(mSave.body.matrix.mode, 'hybrid');
    assert.equal(mSave.body.matrix.rows.find((r) => r.name === 'producer').resolved.claude.model, 'haiku');

    const mBad = await api.post('/api/lab/models', { mode: 'bogus', default: {}, agents: {} });
    assert.equal(mBad.status, 400);

    // 5. VFS explorer endpoints & traversal refusal
    const tr = await api.get('/api/lab/fs/tree?path=/&depth=3');
    assert.equal(tr.status, 200);
    assert.ok(tr.body.tree.children.length === 2);

    const catOk = await api.get('/api/lab/fs/cat?path=%2Fmemory%2Fram%2Flab-1%2Fnotes.md');
    assert.equal(catOk.status, 200);
    assert.match(catOk.body.content, /Intermediate result/);

    const catEsc = await api.get('/api/lab/fs/cat?path=%2Fmemory%2F..%2Fpackage.json');
    assert.equal(catEsc.status, 403);

    const gr = await api.get('/api/lab/fs/grep?q=Intermediate');
    assert.equal(gr.status, 200);
    assert.ok(gr.body.matches.some((m) => m.vpath === '/memory/ram/lab-1/notes.md'));

    const fn = await api.get('/api/lab/fs/find?layer=SSD&tag=lab');
    assert.equal(fn.status, 200);
    assert.equal(fn.body.results.length, 1);

    // 6. Progressive disclosure context preview
    const sim = await api.post('/api/lab/context/preview', { query: 'edit video for YouTube', agent: 'producer', size: 'medium', sessionId: 'lab-1' });
    assert.equal(sim.status, 200);
    assert.ok(sim.body.metrics.filesDiscovered > 0);
    assert.ok(sim.body.selected.some((s) => s.vpath === '/context/agents/own/producer.md'));

    // 7. Confirmed RAM cleanup removes lab-1
    const wiped = await api.post('/api/lab/memory/ram/cleanup', { all: true, confirm: true });
    assert.equal(wiped.status, 200);
    assert.deepEqual(wiped.body.removed, ['lab-1']);
  } finally {
    await app.close();
  }
});

test('Lab UI view: initializes and renders all 6 sub-tabs without runtime errors', async () => {
  const buttons = [];
  class FakeNode {
    constructor(tag = '', text = '') {
      this.tag = tag;
      this.text = text;
      this.dataset = {};
      this.style = {};
      this.attrs = {};
      this.listeners = {};
      this.children = [];
      this.value = '';
      this.classList = { toggle() {}, add() {}, remove() {} };
    }
    get firstChild() {
      return this.children[0] ?? null;
    }
    setAttribute(k, v) {
      this.attrs[k] = v;
    }
    addEventListener(ev, fn) {
      this.listeners[ev] = fn;
    }
    append(...nodes) {
      this.children.push(...nodes);
    }
    removeChild(c) {
      const i = this.children.indexOf(c);
      if (i >= 0) this.children.splice(i, 1);
    }
  }

  const prevNode = globalThis.Node;
  const prevDoc = globalThis.document;
  const prevFetch = globalThis.fetch;
  try {
    globalThis.Node = FakeNode;
    globalThis.document = {
      createElement: (tag) => {
        const n = new FakeNode(tag);
        if (tag === 'button') buttons.push(n);
        return n;
      },
      createElementNS: (_ns, tag) => new FakeNode(tag),
      createTextNode: (text) => new FakeNode('#text', String(text)),
      getElementById: () => new FakeNode('div'),
      querySelector: () => null,
    };
    const root = makeHub();
    const app = await startServer({ root, port: 0, quiet: true, syncEnv: isoEnv() });
    try {
      globalThis.fetch = (url, init = {}) => {
        const full = String(url).startsWith('http') ? url : `${origin(app)}${url}`;
        return prevFetch(full, { ...init, headers: { ...(init.headers ?? {}), 'X-Hub-Token': app.token, Origin: origin(app) } });
      };
      const { default: createLab } = await import('../ui/public/js/views/lab.js');
      const { store } = await import('../ui/public/js/store.js');
      store.state = { watch: 'v1', agents: [{ id: 'agent:producer', name: 'producer' }], skills: [] };
      const view = createLab({ refresh: async () => {} });
      const bodyNode = view.el.children[2];
      // Wait for initial loadAll() to complete (body replaces loading placeholder with real content)
      for (let i = 0; i < 40; i++) {
        if (bodyNode?.children?.[0]?.tag === 'div') break;
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.equal(bodyNode?.children?.[0]?.tag, 'div', 'initial Lab state loaded');
      // Click every active sub-tab rendered in the current tablist (Architecture, Monitor, Memory, Model Assignment, Context Explorer, Diagnostics)
      const tablist = view.el.children.find((c) => c.attrs?.role === 'tablist');
      const tabButtons = (tablist?.children ?? []).filter((b) => b.attrs?.role === 'tab');
      assert.equal(tabButtons.length, 6, 'renders all 6 Lab sub-tabs');
      for (const tb of tabButtons) {
        tb.listeners.click?.();
        assert.ok(bodyNode.children.length > 0, 'sub-tab rendered content');
      }
      view.destroy();
    } finally {
      await app.close();
    }
  } finally {
    globalThis.Node = prevNode;
    globalThis.document = prevDoc;
    globalThis.fetch = prevFetch;
  }
});

test('Auto-sync: skips unlinked hubs, auto-syncs on Lab model save and file edits once linked, respects toggle and keeps manual sync', async () => {
  const root = makeHub();
  write(root, 'agents/own/planner.md', '---\nname: planner\ndescription: Plans work.\ntools: Read\nmodel-tier: balanced\neffort-tier: medium\n---\nPlan.\n');
  write(root, 'settings.json', JSON.stringify({ version: 1, security: { skillspector: 'off' }, providers: { claude: true, codex: true, antigravity: true, opencode: false, autoSync: true } }));

  const home = mktmp();
  const syncEnv = { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CODEX_HOME: path.join(home, '.codex'), AI_HUB_LANG: 'en' };
  const app = await startServer({ root, port: 0, quiet: true, watchMs: 120, syncEnv });
  const api = client(app);

  try {
    // 1. Before first manual sync, auto-sync safely skips (never writes to unlinked tool dirs)
    const pre = await api.post('/api/lab/models', { mode: 'single', default: { 'model-tier': 'high', 'effort-tier': 'high' }, agents: {} });
    assert.equal(pre.status, 200);
    assert.equal(pre.body.autoSync.ran, false);
    assert.equal(pre.body.autoSync.reason, 'not-linked-yet');
    assert.equal(fs.existsSync(path.join(home, '.claude', 'agents', 'planner.md')), false);

    // 2. Manual sync links the hub once (button POST /api/sync still works)
    const manual = await api.post('/api/sync', {});
    assert.equal(manual.status, 200);
    assert.equal(manual.body.ok, true);
    assert.match(fs.readFileSync(path.join(home, '.claude', 'agents', 'planner.md'), 'utf8'), /^model: opus$/m);
    assert.match(fs.readFileSync(path.join(home, '.gemini', 'config', 'agents', 'planner.md'), 'utf8'), /^model: "pro"$/m);

    // 3. Now saving in Lab AUTOMATICALLY syncs to Claude, Codex, and Antigravity without manual /api/sync
    const auto = await api.post('/api/lab/models', {
      mode: 'hybrid',
      default: { 'model-tier': 'fast', 'effort-tier': 'low' },
      agents: {},
    });
    assert.equal(auto.status, 200);
    assert.equal(auto.body.autoSync.ran, true);
    assert.equal(auto.body.autoSync.ok, true);
    assert.match(fs.readFileSync(path.join(home, '.claude', 'agents', 'planner.md'), 'utf8'), /^model: haiku$/m);
    assert.match(fs.readFileSync(path.join(home, '.codex', 'agents', 'planner.toml'), 'utf8'), /^model_reasoning_effort = "low"$/m);
    assert.match(fs.readFileSync(path.join(home, '.gemini', 'config', 'agents', 'planner.md'), 'utf8'), /^model: "flash"$/m);

    // 4. Direct file edit on disk triggers background watcher auto-sync automatically
    write(root, 'agents/own/planner.md', '---\nname: planner\ndescription: Plans work thoroughly.\ntools: Read\nmodel-tier: balanced\neffort-tier: medium\n---\nUpdated body via editor.\n');
    let synced = false;
    for (let i = 0; i < 25; i++) {
      await new Promise((r) => setTimeout(r, 120));
      const toml = fs.readFileSync(path.join(home, '.codex', 'agents', 'planner.toml'), 'utf8');
      if (toml.includes('Updated body via editor.')) {
        synced = true;
        break;
      }
    }
    assert.equal(synced, true, 'watcher auto-synced edited agent file to Codex TOML');

    // 5. Disabling providers.autoSync stops automatic sync while manual POST /api/sync still works
    await api.post('/api/settings', { values: { 'providers.autoSync': false } });
    const offSave = await api.post('/api/lab/models', { mode: 'single', default: { 'model-tier': 'high', 'effort-tier': 'high' }, agents: {} });
    assert.equal(offSave.body.autoSync.ran, false);
    assert.equal(offSave.body.autoSync.reason, 'disabled');
    assert.match(fs.readFileSync(path.join(home, '.claude', 'agents', 'planner.md'), 'utf8'), /^model: haiku$/m, 'not yet synced while autoSync is off');

    const manualAgain = await api.post('/api/sync', {});
    assert.equal(manualAgain.body.ok, true);
    assert.match(fs.readFileSync(path.join(home, '.claude', 'agents', 'planner.md'), 'utf8'), /^model: opus$/m, 'manual sync still updates tools');

    // 6. CLI models.mjs auto-syncs when re-enabled and respects --no-sync
    await api.post('/api/settings', { values: { 'providers.autoSync': true } });
    const cliNoSync = run('models.mjs', ['set-default', '--model-tier', 'fast', '--no-sync', '--json'], { root, env: syncEnv });
    assert.equal(cliNoSync.code, 0, cliNoSync.err);
    assert.equal(JSON.parse(cliNoSync.out).autoSync.skipped, true);
    assert.match(fs.readFileSync(path.join(home, '.claude', 'agents', 'planner.md'), 'utf8'), /^model: opus$/m);

    const cliAuto = run('models.mjs', ['set-default', '--model-tier', 'fast', '--json'], { root, env: syncEnv });
    assert.equal(cliAuto.code, 0, cliAuto.err);
    assert.equal(JSON.parse(cliAuto.out).autoSync.ran, true);
    assert.match(fs.readFileSync(path.join(home, '.claude', 'agents', 'planner.md'), 'utf8'), /^model: haiku$/m);
  } finally {
    await app.close();
  }
});

test('Lab Agent Monitor, Questions/Answers, Project Profiles API, CLI ram status/ask/answer, and passive transcripts', async () => {
  const root = makeHub();
  const app = await startServer({ root, port: 0, quiet: true, syncEnv: isoEnv() });
  const api = client(app);

  try {
    // 1. Project profile creation, activation and confirmed delete via Lab API
    const pCreate = await api.post('/api/lab/models', {
      project: 'proj-alpha',
      label: 'Project Alpha',
      mode: 'single',
      default: { 'model-tier': 'fast', 'effort-tier': 'low' },
      agents: {},
      activate: true,
    });
    assert.equal(pCreate.status, 200);
    assert.equal(pCreate.body.matrix.activeProfile, 'proj-alpha');
    assert.equal(pCreate.body.matrix.profiles.length, 2);

    const pDelNoConfirm = await api.post('/api/lab/models/profile', { action: 'delete', id: 'proj-alpha' });
    assert.equal(pDelNoConfirm.status, 400);

    // 2. Agent Monitor status & open question flow
    const st = await api.post('/api/lab/monitor/status', {
      sessionId: 'work-auth',
      agent: 'producer',
      project: 'proj-alpha',
      task: 'Build login',
      status: 'running',
      currentStep: 'Drafting schema',
      progress: 40,
    });
    assert.equal(st.status, 200);
    assert.equal(st.body.meta.status, 'running');

    const ask = await api.post('/api/lab/monitor/ask', {
      sessionId: 'work-auth',
      agent: 'producer',
      project: 'proj-alpha',
      text: 'Should we keep sessions in SQLite or JSON?',
      options: ['SQLite', 'JSON'],
    });
    assert.equal(ask.status, 200);
    const qid = ask.body.question.id;
    assert.equal(ask.body.meta.status, 'waiting_question');

    // Secret in question is rejected
    const askSecret = await api.post('/api/lab/monitor/ask', {
      sessionId: 'work-auth',
      text: `Use key ghp_${'x'.repeat(36)}?`,
    });
    assert.equal(askSecret.status, 400);

    const mon1 = await api.get('/api/lab/monitor');
    assert.equal(mon1.status, 200);
    assert.equal(mon1.body.summary.openQuestionsCount, 1);
    assert.equal(mon1.body.summary.activeProfile, 'proj-alpha');
    assert.equal(mon1.body.agents.find((a) => a.name === 'producer').status, 'waiting_question');

    // Answer the open question -> recorded in qa.md and session returns to running
    const ans = await api.post('/api/lab/monitor/answer', {
      sessionId: 'work-auth',
      questionId: qid,
      answer: 'Use JSON to keep zero dependencies.',
    });
    assert.equal(ans.status, 200);
    assert.equal(ans.body.remainingOpen, 0);
    assert.equal(ans.body.meta.status, 'running');

    const qaDoc = await api.get('/api/lab/fs/cat?path=%2Fmemory%2Fram%2Fwork-auth%2Fqa.md');
    assert.equal(qaDoc.status, 200);
    assert.match(qaDoc.body.content, /Use JSON to keep zero dependencies/);

    // 3. CLI ram status / ask / questions / answer
    assert.equal(run('memory.mjs', ['ram', 'status', '--session', 'cli-mon', '--agent', 'producer', '--status', 'running', '--step', 'Testing CLI', '--json'], { root }).code, 0);
    const cliAsk = JSON.parse(run('memory.mjs', ['ram', 'ask', '--session', 'cli-mon', '--agent', 'producer', '--question', 'Proceed with build?', '--json'], { root }).out);
    const cliQs = JSON.parse(run('memory.mjs', ['ram', 'questions', '--session', 'cli-mon', '--json'], { root }).out);
    assert.equal(cliQs.length, 1);
    const cliAns = JSON.parse(run('memory.mjs', ['ram', 'answer', '--session', 'cli-mon', '--id', cliAsk.question.id, '--answer', 'Yes', '--json'], { root }).out);
    assert.equal(cliAns.remainingOpen, 0);

    // 4. Passive local transcript activity (metadata only, never conversation text)
    const txDir = mktmp();
    write(
      txDir,
      'proj/session.jsonl',
      JSON.stringify({
        uuid: 'u1',
        timestamp: '2026-12-14T10:00:00Z',
        message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'Agent', input: { subagent_type: 'producer', prompt: 'SECRET CONVERSATION TEXT' } }] },
      }) + '\n',
    );
    const recent = readRecentTranscriptActivity(new Set(['agent:producer']), { dir: txDir });
    assert.equal(recent.length, 1);
    assert.equal(recent[0].name, 'producer');
    assert.equal(JSON.stringify(recent).includes('SECRET CONVERSATION TEXT'), false, 'never exposes conversation text');

    // 5. Multi-tool passive detection (Claude + Codex + OpenCode + Antigravity) & transparent coverage matrix
    const codexDir = mktmp();
    write(
      codexDir,
      '2026/12/14/rollout-1.jsonl',
      JSON.stringify({
        timestamp: '2026-12-14T11:00:00Z',
        type: 'tool_call',
        agent: 'producer',
        prompt: 'DO NOT LEAK CODEX PROMPT',
      }) + '\n',
    );
    const opencodeDir = mktmp();
    write(
      opencodeDir,
      'session-1.json',
      JSON.stringify({
        updatedAt: '2026-12-14T12:00:00Z',
        agent_name: 'producer',
        content: 'DO NOT LEAK OPENCODE CONTENT',
      }),
    );
    const agyDir = mktmp();
    write(
      agyDir,
      'conv-1/.system_generated/logs/transcript.jsonl',
      JSON.stringify({
        timestamp: '2026-12-14T13:00:00Z',
        call: { subagent_type: 'producer' },
        text: 'DO NOT LEAK AGY TEXT',
      }) + '\n',
    );
    const multi = inspectAgentMonitor(root, {
      dirs: { claude: txDir, codex: codexDir, opencode: opencodeDir, antigravity: agyDir },
    });
    const sources = new Set(multi.recentActivity.map((e) => e.source));
    assert.ok(sources.has('claude-transcript'), 'detects Claude Code');
    assert.ok(sources.has('codex-session'), 'detects Codex');
    assert.ok(sources.has('opencode-session'), 'detects OpenCode');
    assert.ok(sources.has('antigravity-transcript'), 'detects Antigravity');
    const serialized = JSON.stringify(multi);
    assert.equal(serialized.includes('DO NOT LEAK'), false, 'never leaks prompt/content text from any provider');
    assert.equal(multi.coverage.universal, false, 'honestly reports non-universal passive scope');
    assert.equal(multi.coverage.activePush, true);
    assert.equal(multi.coverage.providers.length, 4);

    // 6. Lab API: ROM baseline/lock + private RAM session enforcement via ?agent=
    write(root, 'AGENTS.md', '# Policy\n');
    try {
      const bRes = await api.post('/api/lab/memory/rom/baseline', {});
      assert.equal(bRes.status, 200);
      const lRes = await api.post('/api/lab/memory/rom/lock', { locked: true });
      assert.equal(lRes.status, 200);
      const uNoConfirm = await api.post('/api/lab/memory/rom/lock', { locked: false });
      assert.equal(uNoConfirm.status, 400);
      const uOk = await api.post('/api/lab/memory/rom/lock', { locked: false, confirm: true });
      assert.equal(uOk.status, 200);
    } finally {
      await api.post('/api/lab/memory/rom/lock', { locked: false, confirm: true });
    }
    const privW = await api.post('/api/lab/memory/ram/write', {
      sessionId: 'lab-priv',
      file: 'secret.md',
      content: 'Owner only.',
      agent: 'producer',
      visibility: 'private',
    });
    assert.equal(privW.status, 200);
    assert.equal((await api.get('/api/lab/fs/cat?path=%2Fmemory%2Fram%2Flab-priv%2Fsecret.md&agent=other')).status, 403);
    assert.equal((await api.get('/api/lab/fs/cat?path=%2Fmemory%2Fram%2Flab-priv%2Fsecret.md&agent=producer')).status, 200);
    assert.equal((await api.get('/api/lab/fs/cat?path=%2Fmemory%2Fram%2Flab-priv%2Fsecret.md')).status, 200);

    // Delete project profile with confirm: true
    const pDel = await api.post('/api/lab/models/profile', { action: 'delete', id: 'proj-alpha', confirm: true });
    assert.equal(pDel.status, 200);
    assert.equal(pDel.body.activeProfile, 'default');
  } finally {
    await app.close();
  }
});
