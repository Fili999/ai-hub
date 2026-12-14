// RAM / ROM / SSD memory architecture: isolation, retention/cleanup, ROM protection, SSD write policies, and CLI.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REPO, cleanupAfter, linkDir, makeHub, mktmp, run, write } from './helpers.mjs';
import { RamError, appendRamEntry, cleanupRam, createRamSession, listRamSessions, readRamEntry, writeRamEntry } from '../scripts/lib/ram.mjs';
import { inspectMemoryArchitecture, lockRomFiles, memoryArchitectureProblems, recordRomBaseline, unlockRomFiles, verifyRomIntegrity } from '../scripts/lib/memory-manager.mjs';
import { PermissionError } from '../scripts/lib/permissions.mjs';
import { append as vfsAppend, cat as vfsCat, write as vfsWrite } from '../scripts/lib/vfs.mjs';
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

  // Clear all removes remaining sessions
  const cleared = cleanupRam(root, { all: true });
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

test('ROM hardening: SHA-256 baseline detects out-of-band tampering, OS read-only lock blocks direct writes, and unlock requires confirm', () => {
  const root = makeHub();
  write(root, 'AGENTS.md', '# Original ROM Policy\nDo not modify.\n');
  write(root, 'docs/security.md', '# Security Policy\nStrict.\n');

  try {
    // 1. Record SHA-256 baseline -> clean verification
    const base = recordRomBaseline(root);
    assert.ok(base.count >= 2);
    const okCheck = verifyRomIntegrity(root);
    assert.equal(okCheck.baselineRecorded, true);
    assert.equal(okCheck.ok, true);
    assert.equal(okCheck.tampered.length, 0);

    // 2. Simulate an AI tool bypassing VFS and directly modifying AGENTS.md on disk
    fs.writeFileSync(path.join(root, 'AGENTS.md'), '# Tampered outside VFS!\n');
    const tampered = verifyRomIntegrity(root);
    assert.equal(tampered.ok, false);
    assert.equal(tampered.tampered.length, 1);
    assert.equal(tampered.tampered[0].relPath, 'AGENTS.md');
    const probs = memoryArchitectureProblems(root);
    assert.ok(probs.some((p) => p.level === 'error' && /AGENTS\.md/.test(p.message)), 'doctor catches out-of-band ROM edit');

    // 3. Opt-in OS read-only lock (0o444) re-records baseline and blocks direct writes on non-root accounts
    const locked = lockRomFiles(root);
    assert.ok(locked.locked.includes('AGENTS.md'));
    const lockedStatus = verifyRomIntegrity(root);
    assert.equal(lockedStatus.ok, true);
    assert.equal(lockedStatus.osLocked, true);
    assert.equal(lockedStatus.osLockedCount, lockedStatus.osTotalCount);
    if (typeof process.getuid !== 'function' || process.getuid() !== 0) {
      assert.throws(() => fs.writeFileSync(path.join(root, 'AGENTS.md'), 'bypass attempt'), /EACCES|EPERM/);
    }

    // 4. Unlocking requires explicit confirmation
    assert.throws(() => unlockRomFiles(root, { confirm: false }), /confirm/i);
    assert.equal(run('memory.mjs', ['rom', 'verify', '--json'], { root }).code, 0);
    assert.notEqual(run('memory.mjs', ['rom', 'unlock'], { root }).code, 0);
    assert.equal(run('memory.mjs', ['rom', 'unlock', '--confirm', '--json'], { root }).code, 0);

    const unlockedStatus = verifyRomIntegrity(root);
    assert.equal(unlockedStatus.osLocked, false);
  } finally {
    // Always restore writable mode so Windows/POSIX temp cleanup never hits EPERM
    try {
      unlockRomFiles(root, { confirm: true });
    } catch {
      /* ignore */
    }
  }
});
