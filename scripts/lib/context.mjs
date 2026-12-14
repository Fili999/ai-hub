// Context Engine: progressive disclosure retrieval integrated with existing catalog, routing, memory, and token budget.
// Sequence:
//   1. Discover resources through compact indexes (skillindex.json, memory metadata, RAM sessions, ROM manifest).
//   2. Rank relevant skills, agents, workflows, ROM policies, SSD memories, and RAM entries using metadata only.
//   3. Deduplicate against alreadyLoaded context and enforce configurable token/file budgets (scripts/lib/budget.mjs).
//   4. Read only selected files via safe VFS (`cat`), returning targeted excerpts + deferred pointers for on-demand reads.
//   5. Emit transparent, documented heuristic metrics (~3.5 chars/token, ±30% via scripts/lib/usage.mjs).
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { ensureIndex } from './scan.mjs';
import { readSettings } from './settings.mjs';
import { route } from './route.mjs';
import { contextBudgetPolicy } from './budget.mjs';
import { loadTeams } from './teams.mjs';
import { readEvaluations } from './evaluation.mjs';
import { MEMORY_DIR, readNotes, searchMemory } from './memory.mjs';
import { RAM_REL_DIR, listRamSessions, recordRetrievalMetric } from './ram.mjs';
import { inspectRom } from './memory-manager.mjs';
import { cat, normalizeVPath } from './vfs.mjs';
import { LAYERS } from './permissions.mjs';
import { estimateTokens } from './usage.mjs';
import { stems } from './text.mjs';
import { readJson } from './util.mjs';
import { tFor } from './i18n.mjs';

const MANDATORY_CAPABILITIES = new Set(['quality-gate', 'acceptance-criteria']);

const ROM_TRIGGERS = [
  { file: 'docs/security.md', vpath: '/memory/rom/policies/security.md', keywords: ['security', 'audit', 'secret', 'symlink', 'permission', 'install', 'spector', 'vuln', 'auth', 'csrf', 'token'] },
  { file: 'docs/contracts.md', vpath: '/memory/rom/policies/contracts.md', keywords: ['contract', 'frontmatter', 'schema', 'skill', 'agent', 'workflow', 'handoff', 'field'] },
  { file: 'docs/architecture.md', vpath: '/memory/rom/policies/architecture.md', keywords: ['architecture', 'module', 'design', 'memory', 'context', 'router', 'routing', 'provider', 'sync'] },
  { file: 'AGENTS.md', vpath: '/memory/rom/policies/AGENTS.md', keywords: ['repo', 'code', 'test', 'commit', 'rule', 'convention', 'script', 'ui'] },
];

/** Extracts the most query-relevant lines from a document within `maxChars` without dumping irrelevant sections. */
export function extractRelevantExcerpt(content, query, maxChars = 800) {
  const text = String(content ?? '').replace(/\r\n/g, '\n').trim();
  if (!text) return { text: '', excerpted: false };
  if (text.length <= maxChars) return { text, excerpted: false };

  const lines = text.split('\n');
  const qStems = new Set(stems(query));
  const picked = [];
  const used = new Set();

  // Always keep top heading or first non-frontmatter summary line for orientation
  let bodyStart = 0;
  if (lines[0] === '---') {
    const closeIdx = lines.indexOf('---', 1);
    if (closeIdx > 0) bodyStart = closeIdx + 1;
  }
  for (let i = bodyStart; i < Math.min(lines.length, bodyStart + 6); i++) {
    if (lines[i].trim()) {
      picked.push(i);
      used.add(i);
      if (picked.length >= 2) break;
    }
  }

  // Score remaining lines by query stem overlap and headings
  const scored = [];
  for (let i = bodyStart; i < lines.length; i++) {
    if (used.has(i)) continue;
    const line = lines[i].trim();
    if (!line) continue;
    let score = 0;
    if (qStems.size) {
      for (const s of stems(line)) if (qStems.has(s)) score += 2;
    }
    if (/^#{1,3}\s+/.test(line)) score += 0.5;
    if (score > 0) scored.push({ i, score });
  }
  scored.sort((a, b) => b.score - a.score || a.i - b.i);

  let chars = picked.reduce((s, idx) => s + lines[idx].length + 1, 0);
  for (const hit of scored) {
    const line = lines[hit.i];
    if (chars + line.length + 1 > maxChars) continue;
    picked.push(hit.i);
    used.add(hit.i);
    chars += line.length + 1;
    if (chars >= maxChars - 60) break;
  }

  // Fill remaining space sequentially from bodyStart if query had few direct line matches
  for (let i = bodyStart; i < lines.length && chars < maxChars - 80; i++) {
    if (used.has(i) || !lines[i].trim()) continue;
    if (chars + lines[i].length + 1 > maxChars) break;
    picked.push(i);
    used.add(i);
    chars += lines[i].length + 1;
  }

  picked.sort((a, b) => a - b);
  const joined = picked.map((i) => lines[i]).join('\n');
  const finalText = joined.length > maxChars ? `${joined.slice(0, maxChars)}\n…(excerpt)` : `${joined}\n…(excerpt)`;
  return { text: finalText, excerpted: true };
}

function normalizeLoadedSet(list = []) {
  const set = new Set();
  for (const item of list ?? []) {
    const s = String(item ?? '').trim();
    if (!s) continue;
    set.add(s);
    if (s.startsWith('/')) {
      try {
        set.add(normalizeVPath(s));
      } catch {
        /* ignore malformed entry */
      }
    }
  }
  return set;
}

/**
 * Builds a progressive-disclosure context plan for a task using existing index, router, memory, and token budget.
 */
export function buildContextPlan(
  root,
  {
    query = '',
    size,
    agent = null,
    team = null,
    project = null,
    sessionId = null,
    alreadyLoaded = [],
    savingLevel = null,
    contextBudget = null,
    actor = 'agent',
    recordMetric = false,
  } = {},
) {
  const t0 = performance.now();
  const t = tFor(root);
  const settings = readSettings(root);
  const effectiveSaving = savingLevel ?? settings['tokens.savingLevel'] ?? 'off';
  const effectiveBudgetMode = contextBudget ?? settings['tokens.contextBudget'] ?? 'auto';
  const policy = contextBudgetPolicy(effectiveSaving, effectiveBudgetMode);

  // ---------------- Stage 1: Compact index discovery (zero full-file reads) ----------------
  const index = ensureIndex(root);
  const config = readJson(path.join(root, 'hub.config.json'), { categories: {}, synonymGroups: [] });
  const teams = loadTeams(root).teams;
  const history = settings['quality.recordEvaluations'] ? readEvaluations(root).list : [];
  const rom = inspectRom(root, settings);
  const { notes: ssdNotes } = readNotes(root);
  const ramSessions = settings['memory.ramEnabled'] !== false ? listRamSessions(root).filter((s) => !s.expired) : [];

  const qText = String(query ?? '').trim();
  const routing = qText
    ? route(index, config, qText, {
        size,
        saving: effectiveSaving,
        critique: settings['quality.selfCritique'],
        improvements: settings['quality.improvements'],
        memory: settings['memory.mode'],
        history,
        teams,
        team,
        t,
      })
    : {
        request: '',
        size: size ?? null,
        mode: 'general',
        workflow: null,
        alternatives: [],
        capabilities: [],
        related: [],
        notes: [],
        team: null,
        memory: settings['memory.mode'],
        budget: { level: effectiveSaving, rules: [] },
      };

  const catalogFilesCount = index.skills.length + index.agents.length + (index.workflows?.length ?? 0);
  const ramEntriesCount = ramSessions.reduce((sum, s) => sum + s.entryCount, 0);
  const filesDiscovered = catalogFilesCount + rom.policyFiles.length + rom.configFiles.length + ssdNotes.length + ramEntriesCount;

  // Baseline naive tokens: what loading all catalog bodies + ROM policies + SSD notes + active RAM would cost
  const catalogBaseline = [...index.skills, ...index.agents].reduce((s, e) => s + (e.tokens?.body ?? 0) + (e.tokens?.description ?? 0), 0);
  const ssdBaseline = ssdNotes.reduce((s, n) => s + estimateTokens(n.body.length + n.title.length), 0);
  const ramBaseline = ramSessions.reduce((s, x) => s + x.estimatedTokens, 0);
  const romBaseline = rom.policyFiles.reduce((s, f) => s + f.estimatedTokens, 0);
  const estimatedBaselineTokens = catalogBaseline + ssdBaseline + ramBaseline + romBaseline;

  // ---------------- Stage 2: Metadata ranking & deduplication ----------------
  const loadedSet = normalizeLoadedSet(alreadyLoaded);
  const candidates = new Map(); // vpath -> candidate
  const byId = new Map([...index.skills, ...index.agents].map((e) => [e.id, e]));

  const addCandidate = (cand) => {
    const prev = candidates.get(cand.vpath);
    if (!prev || cand.mandatory || cand.priority > prev.priority || (cand.priority === prev.priority && cand.score > prev.score)) {
      candidates.set(cand.vpath, {
        ...prev,
        ...cand,
        mandatory: Boolean(prev?.mandatory || cand.mandatory),
        reasons: [...new Set([...(prev?.reasons ?? []), ...(cand.reasons ?? (cand.reason ? [cand.reason] : []))])],
      });
    }
  };

  // Selected agent & its assigned skills
  let selectedAgent = null;
  if (agent) {
    const cleanAgent = String(agent).replace(/^agent:/, '').trim();
    selectedAgent = index.agents.find((a) => a.name === cleanAgent || a.id === agent) ?? null;
    if (selectedAgent) {
      addCandidate({
        id: selectedAgent.id,
        name: selectedAgent.name,
        kind: 'agent',
        vpath: `/context/agents/${selectedAgent.file.replace(/^agents\//, '')}`,
        relPath: selectedAgent.file,
        layer: selectedAgent.origin === 'external' ? LAYERS.ROM : LAYERS.SSD,
        access: 'ro',
        priority: 100,
        score: 10,
        mandatory: true,
        reason: 'selected agent role',
        fullTokensEstimate: selectedAgent.tokens?.body ?? 200,
      });
      for (const skName of selectedAgent.skills ?? []) {
        const sk = byId.get(`skill:${skName}`);
        if (!sk) continue;
        addCandidate({
          id: sk.id,
          name: sk.name,
          kind: 'skill',
          vpath: `/context/skills/${sk.file.replace(/^skills\//, '')}`,
          relPath: sk.file,
          layer: sk.origin === 'external' ? LAYERS.ROM : LAYERS.SSD,
          access: 'ro',
          priority: 85,
          score: 7,
          mandatory: MANDATORY_CAPABILITIES.has(sk.name),
          reason: `assigned to agent:${selectedAgent.name}`,
          fullTokensEstimate: sk.tokens?.body ?? 300,
        });
      }
    }
  }

  // Routed workflow
  if (routing.workflow) {
    addCandidate({
      id: routing.workflow.id,
      name: routing.workflow.name,
      kind: 'workflow',
      vpath: `/context/workflows/${routing.workflow.file.replace(/^workflows\//, '')}`,
      relPath: routing.workflow.file,
      layer: LAYERS.ROM,
      access: 'ro',
      priority: 95,
      score: routing.workflow.score ?? 8,
      mandatory: true,
      reason: `matched workflow (${routing.workflow.name})`,
      fullTokensEstimate: 500,
    });
  }

  // Routed capability providers (mandatory quality/criteria skills stay protected from budget eviction)
  for (const cap of routing.capabilities ?? []) {
    if (!cap.chosen) continue;
    const e = byId.get(cap.chosen.id);
    if (!e) continue;
    const isMandatory = MANDATORY_CAPABILITIES.has(cap.id) && !cap.optional;
    const prefix = e.kind === 'agent' ? '/context/agents/' : '/context/skills/';
    const relTrim = e.file.replace(/^(skills|agents)\//, '');
    addCandidate({
      id: e.id,
      name: e.name,
      kind: e.kind,
      vpath: `${prefix}${relTrim}`,
      relPath: e.file,
      layer: e.origin === 'external' ? LAYERS.ROM : LAYERS.SSD,
      access: 'ro',
      priority: isMandatory ? 92 : cap.optional ? 60 : 82,
      score: isMandatory ? 9 : cap.optional ? 4 : 7,
      mandatory: isMandatory,
      reason: `capability:${cap.id}`,
      fullTokensEstimate: e.tokens?.body ?? 300,
    });
  }

  // Related skills from catalog search
  for (const rel of (routing.related ?? []).slice(0, policy.maxSkills)) {
    const e = byId.get(rel.id);
    if (!e) continue;
    const prefix = e.kind === 'agent' ? '/context/agents/' : '/context/skills/';
    const relTrim = e.file.replace(/^(skills|agents)\//, '');
    addCandidate({
      id: e.id,
      name: e.name,
      kind: e.kind,
      vpath: `${prefix}${relTrim}`,
      relPath: e.file,
      layer: e.origin === 'external' ? LAYERS.ROM : LAYERS.SSD,
      access: 'ro',
      priority: 65,
      score: rel.score ?? 3,
      mandatory: false,
      reason: 'catalog search match',
      fullTokensEstimate: e.tokens?.body ?? 300,
    });
  }

  // Relevant ROM policies (only those triggered by task stems, avoiding blanket ROM loading)
  const qStems = new Set(stems(qText));
  const romByRel = new Map(rom.policyFiles.map((f) => [f.relPath, f]));
  for (const trig of ROM_TRIGGERS) {
    const f = romByRel.get(trig.file);
    if (!f) continue;
    const hits = trig.keywords.filter((kw) => qStems.has(stems(kw)[0] ?? kw)).length;
    if (hits === 0) continue;
    const isSecurity = trig.file === 'docs/security.md';
    addCandidate({
      id: `rom:${trig.file}`,
      name: path.basename(trig.file),
      kind: 'policy',
      vpath: trig.vpath,
      relPath: trig.file,
      layer: LAYERS.ROM,
      access: 'ro',
      priority: isSecurity ? 90 : 70,
      score: hits * 2,
      mandatory: isSecurity && hits >= 1,
      reason: `ROM policy (${hits} keyword match${hits === 1 ? '' : 'es'})`,
      fullTokensEstimate: f.estimatedTokens,
    });
  }

  // SSD persistent memory hits (skipped when memory is off or small tasks)
  let ssdMatched = [];
  if (routing.memory !== 'off' && ssdNotes.length) {
    ssdMatched = searchMemory(ssdNotes, qText, { project: project || undefined, limit: policy.maxMemories });
    for (const hit of ssdMatched) {
      const vp = `/memory/ssd/${hit.file.replace(new RegExp(`^${MEMORY_DIR}/`), '')}`;
      addCandidate({
        id: `memory:${hit.file}`,
        name: hit.title,
        kind: 'memory',
        noteType: hit.type,
        vpath: vp,
        relPath: hit.file,
        layer: LAYERS.SSD,
        access: 'rw',
        priority: 78,
        score: hit.score || 1,
        mandatory: false,
        reason: `SSD ${hit.type} note`,
        precomputedExcerpt: hit.excerpt,
        fullTokensEstimate: estimateTokens((hit.excerpt?.length ?? 0) * 3),
      });
    }
  }

  // RAM working memory hits (scoped to sessionId, selected agent, or query stems)
  let ramCandidates = 0;
  let ramMatchedCount = 0;
  for (const sess of ramSessions) {
    for (const ent of sess.entries) {
      ramCandidates++;
      const sameSession = Boolean(sessionId && sess.sessionId === sessionId);
      const sameAgent = Boolean(selectedAgent && sess.agent && sess.agent === selectedAgent.name);
      const nameMatch = qStems.size > 0 && stems(`${sess.sessionId} ${sess.task} ${ent.name}`).some((s) => qStems.has(s));
      if (!sameSession && !sameAgent && !nameMatch) continue;
      ramMatchedCount++;
      addCandidate({
        id: `ram:${sess.sessionId}/${ent.name}`,
        name: `${sess.sessionId}/${ent.name}`,
        kind: 'scratchpad',
        sessionId: sess.sessionId,
        vpath: `/memory/ram/${sess.sessionId}/${ent.name}`,
        relPath: `${RAM_REL_DIR}/${sess.sessionId}/${ent.name}`,
        layer: LAYERS.RAM,
        access: 'rw',
        priority: sameSession ? 88 : 68,
        score: sameSession ? 8 : sameAgent ? 5 : 3,
        mandatory: false,
        reason: sameSession ? `active RAM session (${sess.sessionId})` : 'related RAM scratchpad',
        fullTokensEstimate: ent.tokensEstimate,
      });
    }
  }

  // Deduplicate against alreadyLoaded
  const ranked = [];
  const skippedAlreadyLoaded = [];
  for (const c of candidates.values()) {
    if (loadedSet.has(c.vpath) || loadedSet.has(c.relPath) || (c.id && loadedSet.has(c.id))) {
      skippedAlreadyLoaded.push({ vpath: c.vpath, id: c.id, name: c.name, layer: c.layer, reason: 'already in context' });
      continue;
    }
    ranked.push(c);
  }

  ranked.sort((a, b) => (b.mandatory ? 1 : 0) - (a.mandatory ? 1 : 0) || b.priority - a.priority || b.score - a.score || a.fullTokensEstimate - b.fullTokensEstimate);

  // ---------------- Stage 3: Budgeted selective reads (progressive disclosure) ----------------
  const selected = [];
  const deferred = [];
  let usedTokens = 0;
  let filesRead = 0;
  let skillCount = 0;
  let ssdIncluded = 0;
  let ramIncluded = 0;

  for (const c of ranked) {
    const overFileLimit = !c.mandatory && filesRead >= policy.maxFilesRead;
    const overSkillLimit = !c.mandatory && c.kind === 'skill' && skillCount >= policy.maxSkills;
    const overRamLimit = !c.mandatory && c.kind === 'scratchpad' && ramIncluded >= policy.maxRamExcerpts;
    const overBudget = !c.mandatory && usedTokens >= policy.maxTokens;

    if (overFileLimit || overSkillLimit || overRamLimit || overBudget) {
      deferred.push({
        id: c.id,
        name: c.name,
        kind: c.kind,
        vpath: c.vpath,
        relPath: c.relPath,
        layer: c.layer,
        access: c.access,
        reasons: c.reasons,
        score: c.score,
        fullTokensEstimate: c.fullTokensEstimate,
        deferredReason: overBudget ? 'context budget reached' : overFileLimit ? 'max files read reached' : 'category cap reached',
      });
      continue;
    }

    // SSD notes already have targeted excerpts from searchMemory — avoid extra disk read when full body isn't needed
    if (c.kind === 'memory' && c.precomputedExcerpt && !policy.includeFullBody) {
      const tk = estimateTokens(c.precomputedExcerpt.length);
      if (!c.mandatory && usedTokens + tk > policy.maxTokens && selected.length > 0) {
        deferred.push({ id: c.id, name: c.name, kind: c.kind, vpath: c.vpath, relPath: c.relPath, layer: c.layer, access: c.access, reasons: c.reasons, score: c.score, fullTokensEstimate: c.fullTokensEstimate, deferredReason: 'context budget reached' });
        continue;
      }
      usedTokens += tk;
      ssdIncluded++;
      selected.push({
        id: c.id,
        name: c.name,
        kind: c.kind,
        vpath: c.vpath,
        relPath: c.relPath,
        layer: c.layer,
        access: c.access,
        mandatory: c.mandatory,
        reasons: c.reasons,
        score: c.score,
        readFromDisk: false,
        excerpted: true,
        tokensEstimate: tk,
        fullTokensEstimate: c.fullTokensEstimate,
        excerpt: c.precomputedExcerpt,
      });
      continue;
    }

    // Perform safe read via VFS `cat`
    let doc;
    try {
      doc = cat(root, c.vpath, { actor });
    } catch {
      continue;
    }
    filesRead++;

    const remainingChars = Math.max(200, Math.floor((policy.maxTokens - usedTokens) * 3.5));
    const useFull = policy.includeFullBody && doc.fullTokensEstimate <= Math.max(0, policy.maxTokens - usedTokens);
    const extracted = useFull
      ? { text: doc.content, excerpted: doc.truncated }
      : extractRelevantExcerpt(doc.content, qText, Math.min(policy.excerptChars, c.mandatory ? policy.excerptChars : remainingChars));
    const tk = estimateTokens(extracted.text.length);

    if (!c.mandatory && usedTokens + tk > policy.maxTokens && selected.length > 0) {
      deferred.push({
        id: c.id,
        name: c.name,
        kind: c.kind,
        vpath: c.vpath,
        relPath: c.relPath,
        layer: c.layer,
        access: c.access,
        reasons: c.reasons,
        score: c.score,
        fullTokensEstimate: doc.fullTokensEstimate,
        deferredReason: 'context budget reached',
      });
      continue;
    }

    usedTokens += tk;
    if (c.kind === 'skill') skillCount++;
    if (c.kind === 'memory') ssdIncluded++;
    if (c.kind === 'scratchpad') ramIncluded++;

    selected.push({
      id: c.id,
      name: c.name,
      kind: c.kind,
      vpath: c.vpath,
      relPath: c.relPath,
      layer: doc.layer,
      access: doc.access,
      mandatory: c.mandatory,
      reasons: c.reasons,
      score: c.score,
      readFromDisk: true,
      excerpted: extracted.excerpted,
      tokensEstimate: tk,
      fullTokensEstimate: doc.fullTokensEstimate,
      excerpt: extracted.text,
    });
  }

  // ---------------- Stage 4: Metrics & transparent reporting ----------------
  const latencyMs = Math.round((performance.now() - t0) * 100) / 100;
  const estimatedTokensAvoided = Math.max(0, estimatedBaselineTokens - usedTokens);
  const totalMemoryCandidates = ssdNotes.length + ramCandidates;
  const totalMemoryMatched = ssdMatched.length + ramMatchedCount;

  const metrics = {
    filesDiscovered,
    candidatesRanked: ranked.length,
    filesRead,
    filesSelected: selected.length,
    filesDeferred: deferred.length,
    filesSkippedAlreadyLoaded: skippedAlreadyLoaded.length,
    estimatedContextTokens: usedTokens,
    estimatedBaselineTokens,
    estimatedTokensAvoided,
    budgetTokens: policy.maxTokens,
    budgetUtilizationPct: policy.maxTokens ? Math.min(100, Math.round((usedTokens / policy.maxTokens) * 1000) / 10) : 0,
    latencyMs,
    memoryEffectiveness: {
      ssdCandidates: ssdNotes.length,
      ssdMatched: ssdMatched.length,
      ssdIncluded,
      ramCandidates,
      ramMatched: ramMatchedCount,
      ramIncluded,
      hitRate: totalMemoryCandidates ? Math.round((totalMemoryMatched / totalMemoryCandidates) * 1000) / 10 : 0,
    },
    estimator: policy.estimator,
  };

  if (recordMetric) {
    recordRetrievalMetric(root, {
      savingLevel: policy.savingLevel,
      filesDiscovered,
      filesRead,
      estimatedContextTokens: usedTokens,
      estimatedBaselineTokens,
      estimatedTokensAvoided,
      latencyMs,
      ssdMatched: ssdMatched.length,
      ramMatched: ramMatchedCount,
    });
  }

  return {
    query: qText,
    size: routing.size,
    agent: selectedAgent ? selectedAgent.name : null,
    sessionId: sessionId ?? null,
    policy,
    routing: {
      mode: routing.mode,
      workflow: routing.workflow,
      team: routing.team ? { id: routing.team.id, name: routing.team.name } : null,
      memoryMode: routing.memory,
      budget: routing.budget,
      notes: routing.notes,
    },
    stages: [
      { stage: 'discover', count: filesDiscovered, description: 'Indexed skills, agents, workflows, ROM policies, SSD notes, and active RAM sessions' },
      { stage: 'rank', count: ranked.length, skipped: skippedAlreadyLoaded.length, description: 'Metadata relevance ranking and deduplication against already loaded context' },
      { stage: 'read', count: filesRead, selected: selected.length, description: 'Selective budgeted VFS reads returning targeted excerpts' },
      { stage: 'defer', count: deferred.length, description: 'Metadata-only pointers available for on-demand cat if needed' },
    ],
    selected,
    deferred,
    skippedAlreadyLoaded,
    metrics,
  };
}
