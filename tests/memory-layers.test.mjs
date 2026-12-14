// RAM / ROM / SSD memory architecture: isolation, retention/cleanup, ROM protection, SSD write policies, and CLI.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { REPO, cleanupAfter, linkDir, linkFile, makeHub, mktmp, run, write } from './helpers.mjs';
import {
  RamError,
  answerRamQuestion,
  appendRamEntry,
  askRamQuestion,
  cleanupRam,
  createRamSession,
  listRamQuestions,
  listRamSessions,
  readRamEntry,
  updateRamStatus,
  writeRamEntry,
} from '../scripts/lib/ram.mjs';
import {
  ROM_BASELINE_PARTS,
  ROM_MAX_ENTRIES,
  ROM_MAX_HASH_BYTES,
  formatRomPartialError,
  inspectMemoryArchitecture,
  lockRomFiles,
  memoryArchitectureProblems,
  recordRomBaseline,
  unlockRomFiles,
  verifyRomIntegrity,
} from '../scripts/lib/memory-manager.mjs';
import { PermissionError } from '../scripts/lib/permissions.mjs';
import { append as vfsAppend, cat as vfsCat, grep as vfsGrep, ls as vfsLs, tree as vfsTree, write as vfsWrite } from '../scripts/lib/vfs.mjs';
import { writeSettings } from '../scripts/lib/settings.mjs';
import { addNote, readNotes } from '../scripts/lib/memory.mjs';

cleanupAfter();

const T0 = new Date('2026-12-01T10:00:00Z');
const T_EXPIRED = new Date('2026-12-03T12:00:00Z');

test('RAM: session isolation, large-output excerpts, secret rejection, and retention cleanup', () => {
  const root = makeHub();
  createRamSession(root, 'task-alpha', { task: 'Analyze auth', agent: 'researcher', now: T0 });
  writeRamEntry(root, 'task-alpha', 'plan.md', 'Line 1: intro\nLine 2: auth token validation\nLine 3: outro\n', { now: T0 });
  writeRamEntry(root, 'task-beta', 'notes.md', 'Completely separate session beta content.\n', { now: T_EXPIRED });

  const sessions = listRamSessions(root, { retentionHours: 24, now: T_EXPIRED });
  assert.equal(sessions.length, 2);
  const alpha = sessions.find((s) => s.sessionId === 'task-alpha');
  const beta = sessions.find((s) => s.sessionId === 'task-beta');
  assert.equal(alpha.expired, true, 'older than 24h retention');
  assert.equal(beta.expired, false, 'fresh session is active');

  // Targeted excerpt reading avoids loading full large output
  const big = Array.from({ length: 120 }, (_, i) => `Row ${i + 1}: ${i === 75 ? 'critical latency spike metric' : 'filler output line'}`).join('\n');
  writeRamEntry(root, 'task-beta', 'big.log', big, { now: T_EXPIRED });
  const excerpt = readRamEntry(root, 'task-beta', 'big.log', { query: 'latency spike', maxChars: 240 });
  assert.equal(excerpt.excerpted, true);
  assert.match(excerpt.content, /latency spike/);
  assert.ok(excerpt.estimatedTokens < excerpt.fullEstimatedTokens);

  // Append works safely and rejects secrets
  appendRamEntry(root, 'task-beta', 'notes.md', 'Second observation.', { now: T_EXPIRED });
  assert.match(readRamEntry(root, 'task-beta', 'notes.md').content, /Second observation/);
  assert.throws(() => writeRamEntry(root, 'task-beta', 'leak.md', `token: ghp_${'a'.repeat(36)}`), RamError);
  assert.throws(() => appendRamEntry(root, 'task-beta', 'notes.md', 'password: SuperSecret99'), RamError);

  // Cleanup removes only expired session by default
  const cleaned = cleanupRam(root, { retentionHours: 24, now: T_EXPIRED });
  assert.deepEqual(cleaned.removed, ['task-alpha']);
  assert.deepEqual(cleaned.kept, ['task-beta']);
  assert.equal(fs.existsSync(path.join(root, '.tmp', 'ram', 'task-alpha')), false);
  assert.equal(fs.existsSync(path.join(root, '.tmp', 'ram', 'task-beta', 'notes.md')), true);

  // Clear all requires explicit confirm: true and removes remaining sessions
  assert.throws(() => cleanupRam(root, { all: true }), RamError);
  const cleared = cleanupRam(root, { all: true, confirm: true });
  assert.deepEqual(cleared.removed, ['task-beta']);
  assert.equal(listRamSessions(root).length, 0);
});

test('RAM: disabled in settings blocks writes/appends and .gitignore excludes .tmp/', () => {
  const root = makeHub();
  writeSettings(root, { 'memory.ramEnabled': false });
  assert.throws(() => writeRamEntry(root, 'sess-1', 'a.md', 'hello'), PermissionError);
  assert.throws(() => vfsWrite(root, '/memory/ram/sess-1/a.md', 'hello'), PermissionError);

  const gi = fs.readFileSync(path.join(REPO, '.gitignore'), 'utf8');
  assert.match(gi, /^\.tmp\/$/m, '.tmp/ (including .tmp/ram/) is excluded from Git');
});

test('ROM: write protection blocks agents and locked policies; explicit policy vs config distinction', () => {
  const root = makeHub();
  write(root, 'AGENTS.md', '# Core Hub Rules\n');
  write(root, 'docs/security.md', '# Security Policy\n');
  write(root, 'skills/external/third-party/SKILL.md', '---\nname: third-party\ndescription: External test.\n---\n# Ext\n');

  // Agents cannot write or append to ROM policies, configs, or external managed copies
  for (const target of [
    '/memory/rom/policies/AGENTS.md',
    '/memory/rom/policies/security.md',
    '/context/system/policies/AGENTS.md',
    '/memory/rom/config/settings.json',
    '/memory/rom/config/providers.json',
    '/context/skills/external/third-party/SKILL.md',
  ]) {
    assert.throws(() => vfsWrite(root, target, 'tampered', { actor: 'agent' }), (e) => e instanceof PermissionError && e.code === 'ROM_PROTECTED', `agent write refused: ${target}`);
    assert.throws(() => vfsAppend(root, target, 'tampered', { actor: 'agent' }), (e) => e instanceof PermissionError && e.code === 'ROM_PROTECTED', `agent append refused: ${target}`);
  }

  // Even user actor cannot overwrite locked core policy files via raw VFS
  assert.throws(() => vfsWrite(root, '/memory/rom/policies/AGENTS.md', 'tampered', { actor: 'user' }), PermissionError);
  assert.equal(vfsCat(root, '/memory/rom/policies/AGENTS.md').content, '# Core Hub Rules\n');

  // Architecture inspection explicitly separates locked policies from user-editable configs
  const arch = inspectMemoryArchitecture(root);
  assert.ok(arch.layers.ROM.policyFiles.some((f) => f.relPath === 'AGENTS.md' && f.protection === 'locked'));
  assert.ok(arch.layers.ROM.configFiles.some((f) => f.relPath === 'settings.json' && f.protection === 'config'));
  assert.equal(arch.permissions.ROM.agentAccess, 'ro');
});

test('SSD: persistence, write policies (allow, append-only, read-only), and backwards-compatible memory CLI', () => {
  const root = makeHub();
  const noteFile = addNote(root, { type: 'decision', title: 'Use zero runtime deps', body: 'Keep Node built-ins only.', tags: ['arch'] }, T0);
  assert.equal(readNotes(root).notes.length, 1);

  // VFS write creates structured note in SSD and append updates it
  const written = vfsWrite(root, '/memory/ssd/lessons/custom.md', 'Reusable architecture insight.', {
    type: 'lesson',
    title: 'Keep single registry',
    tags: ['design'],
    now: T0,
  });
  assert.match(written.relPath, /^memory\/lessons\/2026-12-01-keep-single-registry\.md$/);
  vfsAppend(root, written.vpath, 'Verified in review.', { now: T0 });
  assert.match(vfsCat(root, written.vpath).content, /Verified in review/);

  // append-only policy refuses creating new SSD files while still allowing append
  writeSettings(root, { 'memory.ssdWritePolicy': 'append-only' });
  assert.throws(
    () => vfsWrite(root, '/memory/ssd/lessons/new.md', 'body', { type: 'lesson', title: 'Blocked', now: T0 }),
    (e) => e instanceof PermissionError && e.code === 'SSD_APPEND_ONLY',
  );
  vfsAppend(root, `/memory/ssd/${noteFile.replace(/^memory\//, '')}`, 'Still allowed in append-only mode.', { now: T0 });

  // read-only policy refuses both write and append
  writeSettings(root, { 'memory.ssdWritePolicy': 'read-only' });
  assert.throws(() => vfsAppend(root, `/memory/ssd/${noteFile.replace(/^memory\//, '')}`, 'Blocked append', { now: T0 }), PermissionError);

  // CLI: memory.mjs layers and ram subcommands work alongside existing search/list
  const layers = run('memory.mjs', ['layers', '--json'], { root });
  assert.equal(layers.code, 0, layers.err);
  const parsed = JSON.parse(layers.out);
  assert.equal(parsed.layers.SSD.notesCount, 2);

  const ramW = run('memory.mjs', ['ram', 'write', '--session', 'cli-s1', '--file', 'note.md', '--body', 'CLI RAM entry', '--json'], { root });
  assert.equal(ramW.code, 0, ramW.err);
  const ramL = run('memory.mjs', ['ram', 'list', '--json'], { root });
  assert.equal(JSON.parse(ramL.out)[0].sessionId, 'cli-s1');
  const ramC = run('memory.mjs', ['ram', 'cleanup', '--session', 'cli-s1', '--json'], { root });
  assert.deepEqual(JSON.parse(ramC.out).removed, ['cli-s1']);
});

test('memoryArchitectureProblems: flags symlinked RAM directory', () => {
  const root = makeHub();
  const outside = mktmp();
  fs.mkdirSync(path.join(root, '.tmp'), { recursive: true });
  linkDir(outside, path.join(root, '.tmp', 'ram'));
  const probs = memoryArchitectureProblems(root);
  assert.ok(probs.some((p) => p.level === 'error' && /RAM/i.test(p.message)));
});

test('ROM hardening: workflows/templates in SHA-256 baseline, untracked files mark incomplete, protected baseline, OS lock & unlock confirm', () => {
  const root = makeHub();
  write(root, 'AGENTS.md', '# Original ROM Policy\nDo not modify.\n');
  write(root, 'docs/security.md', '# Security Policy\nStrict.\n');
  write(root, 'workflows/release-flow.md', '# Release Workflow\nStep 1.\n');
  write(root, 'templates/skill/SKILL.md', '---\nname: tpl\ndescription: Template\n---\n');

  try {
    // 0. Before baseline -> no-baseline (verified=false) AND CLI verify exits 1 (unverified != pass)
    const pre = verifyRomIntegrity(root);
    assert.equal(pre.status, 'no-baseline');
    assert.equal(pre.verified, false);
    assert.equal(pre.baselinePath, '.cache/rom-baseline.json');
    assert.equal(run('memory.mjs', ['rom', 'verify', '--json'], { root }).code, 1, 'no-baseline must exit 1');

    // 1. Record SHA-256 baseline -> includes policies, workflows/ and templates/
    const base = recordRomBaseline(root);
    assert.ok(base.files['AGENTS.md'], 'tracks AGENTS.md');
    assert.ok(base.files['workflows/release-flow.md'], 'tracks workflows/');
    assert.ok(base.files['templates/skill/SKILL.md'], 'tracks templates/');
    assert.equal(fs.existsSync(path.join(root, ...ROM_BASELINE_PARTS)), true, 'baseline stored in .cache/, not .tmp/');
    const okCheck = verifyRomIntegrity(root);
    assert.equal(okCheck.status, 'verified');
    assert.equal(okCheck.verified, true);
    assert.equal(okCheck.ok, true);

    // 2. Adding an untracked ROM file makes integrity INCOMPLETE (never verified / ok=false)
    write(root, 'workflows/new-untracked.md', '# Unverified workflow\n');
    const inc = verifyRomIntegrity(root);
    assert.equal(inc.status, 'incomplete');
    assert.equal(inc.verified, false);
    assert.equal(inc.ok, false);
    assert.deepEqual(inc.untracked, ['workflows/new-untracked.md']);
    assert.ok(memoryArchitectureProblems(root).some((p) => p.level === 'warn' && /new-untracked\.md/.test(p.message)));
    assert.equal(run('memory.mjs', ['rom', 'verify', '--json'], { root }).code, 1, 'CLI verify exits 1 on incomplete baseline');
    fs.rmSync(path.join(root, 'workflows/new-untracked.md'));

    // 3. Direct out-of-band edit to workflows/ OR AGENTS.md is caught as tampered
    fs.writeFileSync(path.join(root, 'workflows/release-flow.md'), '# Tampered workflow!\n');
    const tampered = verifyRomIntegrity(root);
    assert.equal(tampered.status, 'tampered');
    assert.equal(tampered.verified, false);
    assert.equal(tampered.ok, false);
    assert.equal(tampered.tampered[0].relPath, 'workflows/release-flow.md');
    assert.ok(memoryArchitectureProblems(root).some((p) => p.level === 'error' && /release-flow\.md/.test(p.message)));

    // 4. Opt-in OS read-only lock (0o444) locks policies, workflows, templates AND baseline itself
    const locked = lockRomFiles(root);
    assert.ok(locked.locked.includes('AGENTS.md'));
    assert.ok(locked.locked.includes('workflows/release-flow.md'));
    assert.ok(locked.locked.includes('templates/skill/SKILL.md'));
    const lockedStatus = verifyRomIntegrity(root);
    assert.equal(lockedStatus.status, 'verified');
    assert.equal(lockedStatus.osLocked, true);
    assert.equal(lockedStatus.baselineOsReadOnly, true, 'baseline file itself is OS read-only when locked');
    if (typeof process.getuid !== 'function' || process.getuid() !== 0) {
      assert.throws(() => fs.writeFileSync(path.join(root, 'workflows/release-flow.md'), 'bypass'), /EACCES|EPERM/);
      assert.throws(() => fs.writeFileSync(path.join(root, ...ROM_BASELINE_PARTS), '{}'), /EACCES|EPERM/);
    }

    // 5. Unlock requires explicit confirmation
    assert.throws(() => unlockRomFiles(root, { confirm: false }), /confirm/i);
    assert.equal(run('memory.mjs', ['rom', 'verify', '--json'], { root }).code, 0);
    assert.notEqual(run('memory.mjs', ['rom', 'unlock'], { root }).code, 0);
    assert.equal(run('memory.mjs', ['rom', 'unlock', '--confirm', '--json'], { root }).code, 0);
    assert.equal(verifyRomIntegrity(root).osLocked, false);

    // 6. Tampering directly with baseline JSON breaks self-checksum -> baselineCorrupt & status=tampered
    const baseAbs = path.join(root, ...ROM_BASELINE_PARTS);
    const parsedBase = JSON.parse(fs.readFileSync(baseAbs, 'utf8'));
    parsedBase.files['AGENTS.md'].sha256 = '0'.repeat(64);
    fs.writeFileSync(baseAbs, JSON.stringify(parsedBase, null, 2));
    const corruptCheck = verifyRomIntegrity(root);
    assert.equal(corruptCheck.baselineCorrupt, true);
    assert.equal(corruptCheck.status, 'tampered');
    assert.equal(corruptCheck.verified, false);
    assert.ok(memoryArchitectureProblems(root).some((p) => p.level === 'error' && /rom-baseline\.json/.test(p.message)));
  } finally {
    try {
      unlockRomFiles(root, { confirm: true });
    } catch {
      /* ignore */
    }
  }
});

test('RAM private access control: updateRamStatus, askRamQuestion, answerRamQuestion, listRamQuestions, cleanupRam, and CLI enforce permissions consistently', () => {
  const root = makeHub();
  createRamSession(root, 'priv-ops', { agent: 'planner', visibility: 'private', allowedAgents: ['reviewer'], task: 'Private work' });
  const asked = askRamQuestion(root, 'priv-ops', { agent: 'planner', actor: 'agent', callerAgent: 'planner', text: 'Keep private?' });
  const qid = asked.question.id;

  // Foreign agent ('tester') is blocked across EVERY RAM operation
  assert.throws(
    () => updateRamStatus(root, 'priv-ops', { actor: 'agent', callerAgent: 'tester', agent: 'planner', status: 'done' }),
    (e) => e instanceof PermissionError && e.code === 'RAM_PRIVATE',
  );
  assert.throws(
    () => askRamQuestion(root, 'priv-ops', { actor: 'agent', callerAgent: 'tester', text: 'Unauthorized question?' }),
    (e) => e instanceof PermissionError && e.code === 'RAM_PRIVATE',
  );
  assert.throws(
    () => answerRamQuestion(root, 'priv-ops', qid, 'Spoofed answer', { actor: 'agent', agent: 'tester' }),
    (e) => e instanceof PermissionError && e.code === 'RAM_PRIVATE',
  );
  assert.equal(listRamQuestions(root, { actor: 'agent', agent: 'tester' }).length, 0, 'listRamQuestions filters private sessions');
  assert.throws(
    () => listRamQuestions(root, { sessionId: 'priv-ops', actor: 'agent', agent: 'tester' }),
    (e) => e instanceof PermissionError && e.code === 'RAM_PRIVATE',
  );
  assert.throws(
    () => cleanupRam(root, { sessionId: 'priv-ops', actor: 'agent', agent: 'tester' }),
    (e) => e instanceof PermissionError && e.code === 'RAM_PRIVATE',
  );
  assert.throws(
    () => cleanupRam(root, { all: true, confirm: true, actor: 'agent', agent: 'tester' }),
    (e) => e instanceof PermissionError && e.code === 'RAM_PRIVATE',
  );

  // Allowlisted peer ('reviewer') can read questions & update status, but CANNOT delete session or change visibility
  assert.equal(listRamQuestions(root, { actor: 'agent', agent: 'reviewer' }).length, 1);
  assert.throws(
    () => updateRamStatus(root, 'priv-ops', { actor: 'agent', callerAgent: 'reviewer', visibility: 'shared' }),
    (e) => e instanceof PermissionError && e.code === 'RAM_PRIVATE',
  );
  assert.throws(
    () => cleanupRam(root, { sessionId: 'priv-ops', actor: 'agent', agent: 'reviewer' }),
    (e) => e instanceof PermissionError && e.code === 'RAM_PRIVATE',
  );

  // CLI memory.mjs propagates --as-agent and requires --confirm on cleanup --all
  assert.equal(run('memory.mjs', ['ram', 'cleanup', '--all'], { root }).code, 2, 'CLI cleanup --all requires --confirm');
  assert.equal(run('memory.mjs', ['ram', 'status', '--session', 'priv-ops', '--as-agent', 'tester', '--agent', 'planner', '--status', 'done'], { root }).code, 3);
  assert.equal(run('memory.mjs', ['ram', 'ask', '--session', 'priv-ops', '--as-agent', 'tester', '--question', 'Injected?'], { root }).code, 3);
  assert.equal(run('memory.mjs', ['ram', 'answer', '--session', 'priv-ops', '--id', qid, '--as-agent', 'tester', '--answer', 'No'], { root }).code, 3);
  assert.deepEqual(JSON.parse(run('memory.mjs', ['ram', 'questions', '--as-agent', 'tester', '--json'], { root }).out), []);
  assert.equal(run('memory.mjs', ['ram', 'cleanup', '--session', 'priv-ops', '--as-agent', 'tester'], { root }).code, 3);

  // Owner ('planner') can answer and delete own session via CLI
  assert.equal(run('memory.mjs', ['ram', 'answer', '--session', 'priv-ops', '--id', qid, '--as-agent', 'planner', '--answer', 'Yes'], { root }).code, 0);
  assert.equal(run('memory.mjs', ['ram', 'cleanup', '--session', 'priv-ops', '--as-agent', 'planner', '--json'], { root }).code, 0);
  assert.equal(listRamSessions(root).length, 0);
});

test('RAM fail-closed metadata (P1): deleted, malformed, or incomplete _meta.json blocks agents while preserving user recovery', () => {
  const root = makeHub();
  writeRamEntry(root, 'priv-fc', 'secret-plan.md', 'Sensitive marker FAILCLOSED_7741.\n', {
    agent: 'planner',
    visibility: 'private',
    actor: 'user',
  });
  const metaAbs = path.join(root, '.tmp', 'ram', 'priv-fc', '_meta.json');
  assert.equal(fs.existsSync(metaAbs), true);

  const assertAgentBlockedFailClosed = (label) => {
    for (const caller of ['tester', 'planner', null]) {
      assert.throws(
        () => readRamEntry(root, 'priv-fc', 'secret-plan.md', { actor: 'agent', agent: caller }),
        (e) => e instanceof PermissionError && e.code === 'RAM_META_UNVERIFIABLE',
        `${label}: readRamEntry denied for ${caller}`,
      );
      assert.throws(
        () => vfsCat(root, '/memory/ram/priv-fc/secret-plan.md', { actor: 'agent', agent: caller }),
        (e) => e instanceof PermissionError && e.code === 'RAM_META_UNVERIFIABLE',
        `${label}: vfsCat denied for ${caller}`,
      );
      assert.throws(
        () => vfsLs(root, '/memory/ram/priv-fc', { actor: 'agent', agent: caller }),
        (e) => e instanceof PermissionError && e.code === 'RAM_META_UNVERIFIABLE',
        `${label}: vfsLs denied for ${caller}`,
      );
      assert.throws(
        () => vfsTree(root, '/memory/ram/priv-fc', { actor: 'agent', agent: caller }),
        (e) => e instanceof PermissionError && e.code === 'RAM_META_UNVERIFIABLE',
        `${label}: vfsTree denied for ${caller}`,
      );
      assert.throws(
        () => updateRamStatus(root, 'priv-fc', { actor: 'agent', callerAgent: caller, status: 'done' }),
        (e) => e instanceof PermissionError && e.code === 'RAM_META_UNVERIFIABLE',
        `${label}: updateRamStatus denied for ${caller}`,
      );
      assert.throws(
        () => askRamQuestion(root, 'priv-fc', { actor: 'agent', callerAgent: caller, text: 'Probe?' }),
        (e) => e instanceof PermissionError && e.code === 'RAM_META_UNVERIFIABLE',
        `${label}: askRamQuestion denied for ${caller}`,
      );
      assert.throws(
        () => cleanupRam(root, { sessionId: 'priv-fc', actor: 'agent', agent: caller }),
        (e) => e instanceof PermissionError && e.code === 'RAM_META_UNVERIFIABLE',
        `${label}: cleanupRam denied for ${caller}`,
      );
    }
    assert.equal(listRamSessions(root, { actor: 'agent', agent: 'tester' }).length, 0, `${label}: hidden from agent listRamSessions`);
    assert.equal(vfsGrep(root, 'FAILCLOSED_7741', '/', { actor: 'agent', agent: 'tester' }).matches.length, 0, `${label}: zero grep leakage`);
    assert.equal(run('fs.mjs', ['cat', '/memory/ram/priv-fc/secret-plan.md', '--as-agent', 'tester'], { root }).code, 3);
    assert.equal(run('memory.mjs', ['ram', 'read', '--session', 'priv-fc', '--file', 'secret-plan.md', '--as-agent', 'tester'], { root }).code, 3);

    // User can ALWAYS still inspect and list the session for recovery
    assert.match(readRamEntry(root, 'priv-fc', 'secret-plan.md', { actor: 'user' }).content, /FAILCLOSED_7741/);
    const userList = listRamSessions(root, { actor: 'user' });
    assert.equal(userList.length, 1);
    assert.equal(userList[0].metaValid, false);
    assert.equal(userList[0].visibility, 'unverified');
  };

  // Case 1: _meta.json deleted
  fs.rmSync(metaAbs);
  assertAgentBlockedFailClosed('deleted _meta.json');
  assert.equal(listRamSessions(root, { actor: 'user' })[0].metaError, 'missing');

  // Case 2: _meta.json malformed JSON
  fs.writeFileSync(metaAbs, '{malformed json!!!', 'utf8');
  assertAgentBlockedFailClosed('malformed _meta.json');
  assert.equal(listRamSessions(root, { actor: 'user' })[0].metaError, 'malformed');

  // Case 3: _meta.json incomplete (missing visibility)
  fs.writeFileSync(metaAbs, JSON.stringify({ version: 1, sessionId: 'priv-fc', agent: 'planner' }), 'utf8');
  assertAgentBlockedFailClosed('incomplete _meta.json (missing visibility)');
  assert.equal(listRamSessions(root, { actor: 'user' })[0].metaError, 'incomplete');

  // Case 4: User recovers session metadata -> owner regains access while foreign agent stays blocked
  updateRamStatus(root, 'priv-fc', { actor: 'user', agent: 'planner', visibility: 'private', status: 'running' });
  assert.match(vfsCat(root, '/memory/ram/priv-fc/secret-plan.md', { actor: 'agent', agent: 'planner' }).content, /FAILCLOSED_7741/);
  assert.throws(
    () => vfsCat(root, '/memory/ram/priv-fc/secret-plan.md', { actor: 'agent', agent: 'tester' }),
    (e) => e instanceof PermissionError && e.code === 'RAM_PRIVATE',
  );
});

test('ROM baseline strict validation (P2): missing manifestSha256, unsupported version, or bad files schema fail closed', () => {
  const root = makeHub();
  write(root, 'AGENTS.md', '# Policy\n');
  recordRomBaseline(root);
  const baseAbs = path.join(root, ...ROM_BASELINE_PARTS);
  const original = JSON.parse(fs.readFileSync(baseAbs, 'utf8'));

  // 1. Removing manifestSha256 MUST fail closed as tampered / missing-checksum
  const noSum = { version: original.version, recordedAt: original.recordedAt, files: original.files };
  fs.writeFileSync(baseAbs, JSON.stringify(noSum, null, 2));
  const r1 = verifyRomIntegrity(root);
  assert.equal(r1.baselineCorrupt, true);
  assert.equal(r1.baselineCorruptReason, 'missing-checksum');
  assert.equal(r1.status, 'tampered');
  assert.equal(r1.verified, false);
  assert.equal(run('memory.mjs', ['rom', 'verify', '--json'], { root }).code, 1);

  // 2. Unsupported version MUST fail closed
  const badVer = { ...original, version: 1 };
  fs.writeFileSync(baseAbs, JSON.stringify(badVer, null, 2));
  const r2 = verifyRomIntegrity(root);
  assert.equal(r2.baselineCorrupt, true);
  assert.equal(r2.baselineCorruptReason, 'unsupported-version');
  assert.equal(r2.status, 'tampered');

  // 3. Invalid `files` entry schema (malformed sha256) MUST fail closed
  const badFiles = { ...original, files: { 'AGENTS.md': { sha256: 'not-a-sha', size: 9 } } };
  fs.writeFileSync(baseAbs, JSON.stringify(badFiles, null, 2));
  const r3 = verifyRomIntegrity(root);
  assert.equal(r3.baselineCorrupt, true);
  assert.equal(r3.status, 'tampered');
});

test('ROM unverifiable files (P3): oversized, unreadable, or symlinked ROM files mark integrity incomplete and never silently vanish', () => {
  const root = makeHub();
  write(root, 'AGENTS.md', '# Policy\n');
  write(root, 'workflows/normal.md', '# Normal workflow\n');
  recordRomBaseline(root);
  assert.equal(verifyRomIntegrity(root).status, 'verified');

  // 1. Oversized ROM file (> 1 MB) -> status=incomplete, listed in unverifiable, CLI exits 1, recordRomBaseline refuses
  const bigPath = path.join(root, 'workflows', 'oversized.md');
  fs.writeFileSync(bigPath, 'A'.repeat(ROM_MAX_HASH_BYTES + 1024), 'utf8');
  const rBig = verifyRomIntegrity(root);
  assert.equal(rBig.status, 'incomplete');
  assert.equal(rBig.verified, false);
  assert.equal(rBig.ok, false);
  assert.ok(rBig.unverifiable.some((u) => u.relPath === 'workflows/oversized.md' && u.reason === 'oversized'));
  assert.ok(memoryArchitectureProblems(root).some((p) => p.level === 'error' && /oversized\.md/.test(p.message)));
  assert.throws(() => recordRomBaseline(root), /unverifiable/i);
  assert.equal(run('memory.mjs', ['rom', 'verify', '--json'], { root }).code, 1);
  fs.rmSync(bigPath);

  // 2. Symlink planted inside workflows/ -> status=incomplete, listed in unverifiable (unsafe-path)
  const outside = mktmp();
  write(outside, 'ext.md', '# Outside\n');
  const symPath = path.join(root, 'workflows', 'linked.md');
  if (linkFile(path.join(outside, 'ext.md'), symPath)) {
    const rSym = verifyRomIntegrity(root);
    assert.equal(rSym.status, 'incomplete');
    assert.equal(rSym.verified, false);
    assert.ok(rSym.unverifiable.some((u) => u.relPath === 'workflows/linked.md' && u.reason === 'unsafe-path'));
    fs.rmSync(symPath);
  }

  // 3. Unreadable ROM file (chmod 000 on POSIX non-root) -> status=incomplete, listed in unverifiable (unreadable)
  if (process.platform !== 'win32' && (typeof process.getuid !== 'function' || process.getuid() !== 0)) {
    const unreadPath = path.join(root, 'workflows', 'normal.md');
    fs.chmodSync(unreadPath, 0o000);
    try {
      const rUn = verifyRomIntegrity(root);
      assert.equal(rUn.status, 'incomplete');
      assert.equal(rUn.verified, false);
      assert.ok(rUn.unverifiable.some((u) => u.relPath === 'workflows/normal.md' && u.reason === 'unreadable'));
      assert.equal(rUn.missingFromDisk.length, 0, 'unreadable file on disk is reported as unverifiable, not missing');
      assert.equal(run('memory.mjs', ['rom', 'verify', '--json'], { root }).code, 1);
    } finally {
      fs.chmodSync(unreadPath, 0o644);
    }
  }

  // 4. Directory exceeding ROM_MAX_DIR_DEPTH -> status=incomplete, listed in unverifiable (max-depth), never silently skipped
  const deepRel = 'workflows/d1/d2/d3/d4/d5/d6/d7/deep.md';
  write(root, deepRel, '# Too deep\n');
  try {
    const rDeep = verifyRomIntegrity(root);
    assert.equal(rDeep.status, 'incomplete');
    assert.equal(rDeep.verified, false);
    assert.ok(rDeep.unverifiable.some((u) => u.reason === 'max-depth' && u.relPath.startsWith('workflows/d1/')));
    assert.equal(run('memory.mjs', ['rom', 'verify', '--json'], { root }).code, 1);
  } finally {
    fs.rmSync(path.join(root, 'workflows', 'd1'), { recursive: true, force: true });
  }
});

test('ROM special non-regular file (socket) is flagged unverifiable and marks integrity incomplete', async () => {
  if (process.platform === 'win32') return; // UNIX domain sockets as filesystem nodes are POSIX-only
  const root = makeHub();
  write(root, 'AGENTS.md', '# Policy\n');
  write(root, 'workflows/ok.md', '# Workflow\n');
  recordRomBaseline(root);
  assert.equal(verifyRomIntegrity(root).status, 'verified');

  const sockPath = path.join(root, 'workflows', 's.sock');
  if (Buffer.byteLength(sockPath, 'utf8') >= 100) return; // POSIX sun_path limit guard

  const srv = net.createServer();
  await new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(sockPath, resolve);
  });
  try {
    const rSock = verifyRomIntegrity(root);
    assert.equal(rSock.status, 'incomplete');
    assert.equal(rSock.verified, false);
    assert.ok(rSock.unverifiable.some((u) => u.relPath === 'workflows/s.sock' && u.reason === 'special-file'));
    assert.equal(run('memory.mjs', ['rom', 'verify', '--json'], { root }).code, 1);
  } finally {
    await new Promise((r) => srv.close(r));
    fs.rmSync(sockPath, { force: true });
  }
});

test('ROM max-entries limit: directory exceeding ROM_MAX_ENTRIES stops streaming, clamps Infinity, and prevents partial lock/unlock', () => {
  const root = makeHub();
  write(root, 'AGENTS.md', '# Policy\n');
  const wfDir = path.join(root, 'workflows');
  fs.mkdirSync(wfDir, { recursive: true });
  for (let i = 0; i < 12; i++) fs.writeFileSync(path.join(wfDir, `w-${i}.md`), `# W${i}\n`);

  const isReadOnly = (p) => (fs.lstatSync(p).mode & 0o222) === 0;
  const agentsAbs = path.join(root, 'AGENTS.md');
  const firstWfAbs = path.join(wfDir, 'w-0.md');

  // 1. Tight custom cap stops immediately at maxEntries and refuses partial baseline / lock
  const rSmall = verifyRomIntegrity(root, { maxEntries: 5 });
  assert.equal(rSmall.status, 'incomplete');
  assert.equal(rSmall.verified, false);
  assert.equal(rSmall.ok, false);
  assert.ok(rSmall.unverifiable.some((u) => u.reason === 'max-entries'));
  assert.ok(rSmall.checkedCount <= 5, 'bounded number of hashed files');
  assert.throws(() => recordRomBaseline(root, { maxEntries: 5 }), /unverifiable/i);
  assert.throws(() => lockRomFiles(root, { recordBaseline: false, maxEntries: 5 }), /no files were modified/i);
  assert.equal(isReadOnly(agentsAbs), false, 'preflight refusal left AGENTS.md untouched');

  // 2. Real directory exceeding default ROM_MAX_ENTRIES (2000)
  for (let i = 12; i < ROM_MAX_ENTRIES + 5; i++) {
    fs.writeFileSync(path.join(wfDir, `w-${i}.md`), 'x');
  }
  const rDefault = verifyRomIntegrity(root);
  assert.equal(rDefault.status, 'incomplete');
  assert.equal(rDefault.verified, false);
  assert.ok(rDefault.unverifiable.some((u) => u.reason === 'max-entries'));
  assert.ok(memoryArchitectureProblems(root).some((p) => p.level === 'error' && /max-entries/i.test(p.message)));

  // 3. Passing maxEntries: Infinity or > ROM_MAX_ENTRIES CANNOT bypass the global cap
  for (const bypassVal of [Infinity, 100_000, -1, Number.NaN]) {
    const rBypass = verifyRomIntegrity(root, { maxEntries: bypassVal });
    assert.equal(rBypass.status, 'incomplete', `maxEntries=${bypassVal} cannot bypass ROM_MAX_ENTRIES`);
    assert.ok(rBypass.unverifiable.some((u) => u.reason === 'max-entries'));
    assert.ok(rBypass.checkedCount <= ROM_MAX_ENTRIES);
  }

  // 4. lockRomFiles (both with and without recordBaseline) refuses BEFORE locking ANY file (no partial lock!)
  assert.throws(() => lockRomFiles(root, { recordBaseline: true }), /no files were modified/i);
  assert.throws(() => lockRomFiles(root, { recordBaseline: false }), /no files were modified/i);
  assert.equal(isReadOnly(agentsAbs), false, 'AGENTS.md was NOT partially locked');
  assert.equal(isReadOnly(firstWfAbs), false, 'workflows/w-0.md was NOT partially locked');
  assert.equal(run('memory.mjs', ['rom', 'lock'], { root }).code, 2);
  assert.equal(isReadOnly(agentsAbs), false);

  // 5. unlockRomFiles also refuses partial unlock when ROM exceeds ROM_MAX_ENTRIES
  //    Simulate AGENTS.md already locked, then attempt unlock while >2000 files exist -> AGENTS.md stays locked
  fs.chmodSync(agentsAbs, 0o444);
  try {
    assert.throws(() => unlockRomFiles(root, { confirm: true }), /no files were modified/i);
    assert.equal(isReadOnly(agentsAbs), true, 'AGENTS.md was NOT partially unlocked while scan incomplete');
    assert.equal(run('memory.mjs', ['rom', 'unlock', '--confirm'], { root }).code, 2);
    assert.equal(isReadOnly(agentsAbs), true);
  } finally {
    fs.chmodSync(agentsAbs, 0o644);
  }

  // 6. CLI verify exits 1 with complete JSON output
  const cli = run('memory.mjs', ['rom', 'verify', '--json'], { root });
  assert.equal(cli.code, 1);
  assert.equal(JSON.parse(cli.out).status, 'incomplete');
});

test('ROM rollback & strict baseline checks (P1, P2, P3): restores baseline mode/content/absence, rejects symlink/dir baseline, and formats err.partial', () => {
  const isReadOnly = (p) => (fs.lstatSync(p).mode & 0o222) === 0;

  // P1a: Existing locked (0444) baseline must be restored (both content AND 0444 mode) if lockRomFiles fails mid-chmod
  const root1 = makeHub();
  write(root1, 'AGENTS.md', '# Policy v1\n');
  write(root1, 'workflows/a.md', '# Workflow A\n');
  const agents1 = path.join(root1, 'AGENTS.md');
  const base1 = path.join(root1, ...ROM_BASELINE_PARTS);
  try {
    lockRomFiles(root1);
    assert.equal(isReadOnly(base1), true, 'baseline starts locked 0444');
    const origBaseContent = fs.readFileSync(base1, 'utf8');

    // Make AGENTS.md writable and edit it while baseline stays locked 0444
    fs.chmodSync(agents1, 0o644);
    fs.writeFileSync(agents1, '# Policy v2\n');

    // Fail mid-lock when attempting to chmod workflows/a.md
    assert.throws(
      () =>
        lockRomFiles(root1, {
          recordBaseline: true,
          hooks: {
            chmod(p, mode, rel) {
              if (rel === 'workflows/a.md' && mode === 0o444) throw new Error('Simulated mid-lock chmod EPERM');
              fs.chmodSync(p, mode);
            },
          },
        }),
      /Simulated mid-lock chmod EPERM/,
    );
    assert.equal(isReadOnly(agents1), false, 'AGENTS.md rolled back to writable');
    assert.equal(fs.readFileSync(base1, 'utf8'), origBaseContent, 'baseline content rolled back to original');
    assert.equal(isReadOnly(base1), true, 'baseline mode rolled back to 0444');
  } finally {
    try {
      unlockRomFiles(root1, { confirm: true });
    } catch {
      /* ignore */
    }
  }

  // P1b: When no baseline existed beforehand, rollback removes the newly written baseline too
  const root2 = makeHub();
  write(root2, 'AGENTS.md', '# Fresh\n');
  write(root2, 'workflows/b.md', '# B\n');
  const base2 = path.join(root2, ...ROM_BASELINE_PARTS);
  assert.equal(fs.existsSync(base2), false);
  assert.throws(
    () =>
      lockRomFiles(root2, {
        recordBaseline: true,
        hooks: {
          chmod(p, mode, rel) {
            if (rel === 'workflows/b.md' && mode === 0o444) throw new Error('Simulated fail');
            fs.chmodSync(p, mode);
          },
        },
      }),
    /Simulated fail/,
  );
  assert.equal(fs.existsSync(base2), false, 'newly created baseline removed on rollback');
  assert.equal(isReadOnly(path.join(root2, 'AGENTS.md')), false);

  // P3: If rollback itself fails, err.partial captures applied + rollbackFailed and formatRomPartialError reports both clearly
  let partialErr = null;
  try {
    lockRomFiles(root2, {
      recordBaseline: false,
      hooks: {
        chmod(p, mode, rel) {
          if (rel === 'workflows/b.md' && mode === 0o444) throw new Error('Mid-lock boom');
          if (rel === 'AGENTS.md' && mode !== 0o444) throw new Error('Rollback EPERM');
          fs.chmodSync(p, mode);
        },
      },
    });
  } catch (e) {
    partialErr = e;
  } finally {
    fs.chmodSync(path.join(root2, 'AGENTS.md'), 0o644);
  }
  assert.ok(partialErr?.partial, 'err.partial attached when rollback fails');
  assert.deepEqual(partialErr.partial.applied, ['AGENTS.md']);
  assert.ok(partialErr.partial.rollbackFailed.some((x) => x.relPath === 'AGENTS.md'));
  const formatted = formatRomPartialError(partialErr).join('\n');
  assert.match(formatted, /manual recovery/i);
  assert.match(formatted, /AGENTS\.md/);
  assert.match(formatted, /Rollback EPERM/);

  // P2: Non-ENOENT baseline errors (symlink OR directory at .cache/rom-baseline.json) MUST abort lock/unlock/baseline without modifying files
  const root3 = makeHub();
  write(root3, 'AGENTS.md', '# Policy\n');
  const agents3 = path.join(root3, 'AGENTS.md');
  const base3 = path.join(root3, ...ROM_BASELINE_PARTS);
  fs.mkdirSync(base3, { recursive: true }); // directory where baseline file should be!
  assert.throws(() => recordRomBaseline(root3));
  assert.throws(() => lockRomFiles(root3, { recordBaseline: false }));
  assert.throws(() => lockRomFiles(root3, { recordBaseline: true }));
  assert.throws(() => unlockRomFiles(root3, { confirm: true }));
  assert.equal(isReadOnly(agents3), false, 'AGENTS.md untouched when baseline path is a directory');
  fs.rmSync(base3, { recursive: true, force: true });

  const outside = mktmp();
  write(outside, 'fake-baseline.json', '{}');
  if (linkFile(path.join(outside, 'fake-baseline.json'), base3)) {
    assert.throws(() => recordRomBaseline(root3));
    assert.throws(() => lockRomFiles(root3, { recordBaseline: false }));
    assert.throws(() => lockRomFiles(root3, { recordBaseline: true }));
    assert.throws(() => unlockRomFiles(root3, { confirm: true }));
    assert.equal(isReadOnly(agents3), false, 'AGENTS.md untouched when baseline is a symlink');
    assert.equal(run('memory.mjs', ['rom', 'lock'], { root: root3 }).code, 2);
    assert.equal(run('memory.mjs', ['rom', 'unlock', '--confirm'], { root: root3 }).code, 2);
    assert.equal(isReadOnly(agents3), false);
  }
});

test('recordRomBaseline is autonomously transactional on write failure and re-lock failure', () => {
  const isReadOnly = (p) => (fs.lstatSync(p).mode & 0o222) === 0;

  // 1. Existing locked (0444) baseline: writeFile fails -> baseline stays 0444 with original content
  const root = makeHub();
  write(root, 'AGENTS.md', '# Policy v1\n');
  write(root, 'workflows/w.md', '# Workflow v1\n');
  const agentsAbs = path.join(root, 'AGENTS.md');
  const baseAbs = path.join(root, ...ROM_BASELINE_PARTS);

  try {
    lockRomFiles(root);
    assert.equal(isReadOnly(baseAbs), true, 'baseline starts locked 0444');
    const origContent = fs.readFileSync(baseAbs, 'utf8');

    // Direct recordRomBaseline() write failure after unlocking baseline to 0644
    let writeErr = null;
    try {
      recordRomBaseline(root, {
        hooks: {
          writeFile() {
            throw new Error('Simulated disk full ENOSPC');
          },
        },
      });
    } catch (e) {
      writeErr = e;
    }
    assert.ok(writeErr && /Simulated disk full ENOSPC/.test(writeErr.message));
    assert.equal(writeErr.partial, undefined, 'rollback succeeded so err.partial is unset');
    assert.equal(fs.readFileSync(baseAbs, 'utf8'), origContent, 'original baseline content preserved');
    assert.equal(isReadOnly(baseAbs), true, 'baseline mode restored to 0444 after writeFile failure');

    // 2. Same scenario through lockRomFiles(): baseline write fails before any policy chmod
    fs.chmodSync(agentsAbs, 0o644);
    fs.writeFileSync(agentsAbs, '# Policy v2\n');
    assert.throws(
      () =>
        lockRomFiles(root, {
          recordBaseline: true,
          hooks: {
            writeFile() {
              throw new Error('Simulated lockRomFiles write failure');
            },
          },
        }),
      /Simulated lockRomFiles write failure/,
    );
    assert.equal(isReadOnly(agentsAbs), false, 'AGENTS.md remains writable');
    assert.equal(fs.readFileSync(baseAbs, 'utf8'), origContent, 'original baseline content intact');
    assert.equal(isReadOnly(baseAbs), true, 'baseline mode restored to 0444 when recordRomBaseline fails inside lockRomFiles');

    // 3. Write succeeds (changing on-disk content), then final re-lock chmod(0444) fails -> content AND 0444 restored
    let failFirstRelock = true;
    assert.throws(
      () =>
        recordRomBaseline(root, {
          hooks: {
            chmod(p, mode) {
              if (mode === 0o444 && failFirstRelock) {
                failFirstRelock = false;
                throw new Error('Simulated relock EPERM');
              }
              fs.chmodSync(p, mode);
            },
          },
        }),
      /Simulated relock EPERM/,
    );
    assert.equal(fs.readFileSync(baseAbs, 'utf8'), origContent, 'new baseline content rolled back after relock failure');
    assert.equal(isReadOnly(baseAbs), true, 'baseline mode restored to 0444 after relock failure');

    // 4. Write fails AND rollback chmod also fails -> err.partial reports applied + rollbackFailed
    let partialErr = null;
    try {
      recordRomBaseline(root, {
        hooks: {
          writeFile() {
            throw new Error('Simulated write boom');
          },
          chmod(p, mode) {
            if (mode === 0o444) throw new Error('Simulated rollback chmod EPERM');
            fs.chmodSync(p, mode);
          },
        },
      });
    } catch (e) {
      partialErr = e;
    } finally {
      fs.chmodSync(baseAbs, 0o444);
    }
    assert.ok(partialErr?.partial, 'err.partial set when baseline rollback fails');
    assert.deepEqual(partialErr.partial.applied, [ROM_BASELINE_PARTS.join('/')]);
    assert.ok(partialErr.partial.rollbackFailed.some((x) => x.relPath === ROM_BASELINE_PARTS.join('/')));
    assert.match(formatRomPartialError(partialErr).join('\n'), /Simulated rollback chmod EPERM/);
  } finally {
    try {
      unlockRomFiles(root, { confirm: true });
    } catch {
      /* ignore */
    }
  }

  // 5. No pre-existing baseline: write succeeds with lockBaseline=true, final chmod(0444) fails -> orphan file removed
  const rootFresh = makeHub();
  write(rootFresh, 'AGENTS.md', '# Fresh\n');
  const freshBase = path.join(rootFresh, ...ROM_BASELINE_PARTS);
  assert.equal(fs.existsSync(freshBase), false);
  assert.throws(
    () =>
      recordRomBaseline(rootFresh, {
        lockBaseline: true,
        hooks: {
          chmod(_p, mode) {
            if (mode === 0o444) throw new Error('Simulated fresh lock EPERM');
          },
        },
      }),
    /Simulated fresh lock EPERM/,
  );
  assert.equal(fs.existsSync(freshBase), false, 'newly created baseline removed when initial lock fails');
});
