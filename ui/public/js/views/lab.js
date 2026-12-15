// AI-Hub Lab: Architecture Overview, Memory (ROM/RAM/SSD), Model Assignment (Single/Multi/Hybrid),
// Unix VFS Context Explorer + Progressive Disclosure Simulator, and Performance & Diagnostics.
// Uses DOM builders (h, s) without innerHTML; every control drives real hub APIs and configuration files.
import { h, s, clear, icon, copyText } from '../dom.js';
import { api } from '../api.js';
import { store } from '../store.js';
import { toast, confirmDialog } from '../ui.js';
import { t } from '../i18n.js';

const SUBTABS = [
  { id: 'architecture', labelKey: 'ui.lab.sub.architecture' },
  { id: 'monitor', labelKey: 'ui.lab.sub.monitor' },
  { id: 'memory', labelKey: 'ui.lab.sub.memory' },
  { id: 'models', labelKey: 'ui.lab.sub.models' },
  { id: 'explorer', labelKey: 'ui.lab.sub.explorer' },
  { id: 'diagnostics', labelKey: 'ui.lab.sub.diagnostics' },
];

const fmtBytes = (n) => (n == null ? '0 B' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`);
const layerBadge = (layer) => h('span', { class: `badge lab-badge-${layer}` }, layer);
const accessBadge = (acc) => h('span', { class: `badge ${acc === 'rw' ? 'ok' : acc === 'append-only' ? 'medium' : ''}` }, acc);
const statusBadge = (st) => h('span', { class: `badge lab-status-${st}` }, String(st ?? 'idle').replace('_', ' '));

export default function create(ctx) {
  let subtab = 'architecture';
  let overview = null;
  let memoryData = null;
  let monitorData = null;
  let modelsData = null;
  let selectedProfileId = null;
  let modelDraft = null; // { mode, default, agents, label }
  let treeData = null;
  let selectedVpath = '';
  let inspectedFile = null;
  let grepQuery = '';
  let grepResults = null;
  let findFilter = '';
  let findLayer = '';
  let expandedVfs = new Set(['/', '/context', '/memory', '/memory/rom', '/memory/ram', '/memory/ssd']);
  let simQuery = '';
  let simAgent = '';
  let simSize = '';
  let simSession = '';
  let simResult = null;
  let simBusy = false;
  let doctorResult = null;
  let doctorBusy = false;
  let archFocus = 'context';
  let busy = false;
  let lastWatch = '';
  let destroyed = false;

  const tabsEl = h('div', { class: 'lab-tabs', role: 'tablist' });
  const body = h('div', { class: 'stack' });
  const el = h(
    'div',
    { class: 'page wide' },
    h(
      'div',
      { class: 'page-head' },
      h('div', null, h('h1', null, t('ui.lab.title')), h('p', null, t('ui.lab.intro'))),
      h(
        'div',
        { class: 'actions-row' },
        h(
          'button',
          {
            type: 'button',
            class: 'btn',
            onclick: () => loadAll(true),
          },
          icon('refresh', 16),
          t('ui.lab.refresh'),
        ),
      ),
    ),
    tabsEl,
    body,
  );

  function cloneModelDraft(m) {
    const prof = m.profiles?.find((p) => p.id === m.selectedProfile);
    return JSON.parse(
      JSON.stringify({
        mode: m.mode,
        default: m.config.default ?? {},
        agents: m.config.agents ?? {},
        label: prof?.label ?? m.selectedProfile ?? 'default',
      }),
    );
  }

  async function loadAll(forceToast = false) {
    if (destroyed) return;
    busy = true;
    render();
    try {
      const [ov, mem, mon, mod, tr] = await Promise.all([
        api.labOverview(),
        api.labMemory(),
        api.labMonitor(),
        api.labModels(selectedProfileId),
        api.labFsTree('/', 4),
      ]);
      if (destroyed) return;
      overview = ov;
      memoryData = mem;
      monitorData = mon;
      modelsData = mod;
      selectedProfileId = mod.selectedProfile ?? mod.activeProfile ?? 'default';
      modelDraft = cloneModelDraft(mod);
      treeData = tr;
      if (forceToast) toast('Lab state refreshed.');
    } catch (e) {
      if (destroyed) return;
      toast(e.message, 'error');
    }
    if (destroyed) return;
    busy = false;
    render();
  }

  async function saveSetting(key, value) {
    try {
      await api.saveSettings({ [key]: value });
      toast(t('ui.settings.saved'));
      await Promise.all([ctx.refresh(), loadAll()]);
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  function renderSubtabs() {
    clear(tabsEl);
    const openQ = monitorData?.summary?.openQuestionsCount ?? overview?.monitorSummary?.openQuestionsCount ?? 0;
    for (const st of SUBTABS) {
      tabsEl.append(
        h(
          'button',
          {
            type: 'button',
            role: 'tab',
            class: 'chip',
            'aria-selected': String(subtab === st.id),
            'aria-pressed': String(subtab === st.id),
            onclick: () => {
              subtab = st.id;
              render();
            },
          },
          t(st.labelKey),
          st.id === 'monitor' && openQ > 0 ? h('span', { class: 'badge medium' }, `${openQ} Q`) : null,
        ),
      );
    }
  }

  // =========================================================================
  // A. ARCHITECTURE OVERVIEW
  // =========================================================================
  function renderArchitecture() {
    const a = overview.architecture;
    const m = overview.memory.layers;
    const tel = overview.telemetry;

    const box = (id, x, y, w, hgt, title, sub, cls = '') => {
      const g = s(
        'g',
        {
          class: `lab-node ${cls} ${archFocus === id ? 'active' : ''}`,
          tabindex: '0',
          role: 'button',
          onclick: () => {
            archFocus = id;
            render();
          },
          onkeydown: (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              archFocus = id;
              render();
            }
          },
        },
        s('rect', { x, y, width: w, height: hgt, rx: 12 }),
        s('text', { class: 't', x: x + 14, y: y + 25 }, title),
        s('text', { class: 's', x: x + 14, y: y + 45 }, sub),
      );
      return g;
    };

    const svg = s(
      'svg',
      { class: 'lab-arch-svg', viewBox: '0 0 940 340', role: 'img', 'aria-label': t('ui.lab.arch.heading') },
      // Wires
      s('path', { class: 'lab-wire', d: 'M240 60 L320 60' }),
      s('path', { class: 'lab-wire', d: 'M590 60 L670 60' }),
      s('path', { class: 'lab-wire', d: 'M455 96 L455 138' }),
      s('path', { class: 'lab-wire', d: 'M805 96 L805 170 L610 170' }),
      s('path', { class: 'lab-wire mem', d: 'M455 204 L455 246' }),
      s('path', { class: 'lab-wire rom', d: 'M340 204 L160 246' }),
      s('path', { class: 'lab-wire mem', d: 'M570 204 L760 246' }),
      // Row 1: CPU / LLM → Context Engine + Token Engine → Orchestrator & Agents
      box('cpu', 20, 24, 220, 72, 'CPU / LLM Reasoning', `Mode: ${a.modelMode.toUpperCase()} · ${a.enabledProviders.length} tool(s)`, 'cpu'),
      box('context', 320, 24, 270, 72, 'Context + Token Engine', `Saving: ${a.savingLevel} · Budget ~${a.budgetPolicy.maxTokens} tok`),
      box('catalog', 670, 24, 250, 72, 'Orchestrator · Agents · Skills', `${a.agentsCount} agents · ${a.skillsCount} skills · ${a.workflowsCount} wf`),
      // Row 2: Unix Virtual File System & Memory Manager
      box('vfs', 300, 138, 310, 66, 'Unix VFS (/context · /memory)', 'ls · cat · grep · find · write · append · safefs'),
      // Row 3: ROM / RAM / SSD
      box('rom', 30, 246, 260, 74, 'ROM · System Knowledge', `${m.ROM.files} files · ~${m.ROM.estimatedTokens} tok · ${m.ROM.strict ? 'strict ro' : 'ro'}`, 'rom'),
      box('ram', 330, 246, 260, 74, 'RAM · Working Memory', `${m.RAM.sessionsCount} sessions · ${m.RAM.entriesCount} files · git-ignored`, 'ram'),
      box('ssd', 630, 246, 280, 74, 'SSD · Persistent Memory', `${m.SSD.notesCount} notes · ~${m.SSD.estimatedTokens} tok · ${m.SSD.mode}`, 'ssd'),
    );

    const focusMap = {
      cpu: {
        title: 'CPU / LLM — Model-Independent Assignment',
        desc: `Active mode: "${a.modelMode}". Enabled tools: ${a.enabledProviders.join(', ') || 'none'}. Models are resolved per AI tool via providers.json without hardcoding vendor IDs.`,
        jump: 'models',
        jumpLabel: 'Configure Models →',
      },
      context: {
        title: 'Context Engine & Token Efficiency',
        desc: `Saving level "${a.savingLevel}" with budget mode "${a.contextBudget}" (~${a.budgetPolicy.maxTokens} estimated tokens, max ${a.budgetPolicy.maxFilesRead} selective reads). Mandatory quality gates and security policies are never evicted.`,
        jump: 'explorer',
        jumpLabel: 'Open Context Explorer →',
      },
      catalog: {
        title: 'Authoritative Catalog (Agents, Skills, Workflows)',
        desc: `${a.agentsCount} agents, ${a.skillsCount} skills, and ${a.workflowsCount} workflows indexed in skillindex.json. Discovery reads compact metadata first before loading any file body.`,
        jump: 'explorer',
        jumpLabel: 'Explore /context →',
      },
      vfs: {
        title: 'Unix Virtual File System (safefs-protected)',
        desc: 'Exposes /context and /memory through ls, cat, grep, find, write, append, and tree with strict root containment, symlink/junction/hardlink refusal, secret scanning, and size caps.',
        jump: 'explorer',
        jumpLabel: 'Browse VFS →',
      },
      rom: {
        title: 'ROM — Protected Policies & Configuration',
        desc: `${m.ROM.policyFiles.length} locked policy files, ${m.ROM.configFiles.length} hub configs, and ${m.ROM.externalManagedCount} managed external files. Read-only for agents.`,
        jump: 'memory',
        jumpLabel: 'Inspect ROM →',
      },
      ram: {
        title: 'RAM — Ephemeral Session Working Memory',
        desc: `${m.RAM.sessionsCount} session(s), ${fmtBytes(m.RAM.bytes)} in .tmp/ram/ (retention: ${m.RAM.retention}, excluded from Git). Large artifacts stay on disk and are read in excerpts.`,
        jump: 'memory',
        jumpLabel: 'Manage RAM →',
      },
      ssd: {
        title: 'SSD — Persistent Markdown Vault',
        desc: `${m.SSD.notesCount} note(s) in memory/ (decisions: ${m.SSD.byType.decision ?? 0}, lessons: ${m.SSD.byType.lesson ?? 0}, metrics: ${m.SSD.byType.metric ?? 0}). Mode: ${m.SSD.mode}, write policy: ${m.SSD.writePolicy}.`,
        jump: 'memory',
        jumpLabel: 'Inspect SSD →',
      },
    };
    const info = focusMap[archFocus] ?? focusMap.context;

    return h(
      'div',
      { class: 'stack' },
      h(
        'div',
        { class: 'lab-stat-grid' },
        h('div', { class: 'lab-stat' }, h('span', { class: 'k' }, 'Model Mode'), h('span', { class: 'v' }, a.modelMode.toUpperCase()), h('span', { class: 'sub' }, `${overview.models.overridesCount} agent override(s)`)),
        h('div', { class: 'lab-stat' }, h('span', { class: 'k' }, 'Memory Footprint'), h('span', { class: 'v' }, fmtBytes(overview.memory.totals.bytes)), h('span', { class: 'sub' }, `~${overview.memory.totals.estimatedTokens} est. tokens`)),
        h('div', { class: 'lab-stat' }, h('span', { class: 'k' }, 'Context Budget'), h('span', { class: 'v' }, `~${a.budgetPolicy.maxTokens}`), h('span', { class: 'sub' }, `saving: ${a.savingLevel} · ${a.contextBudget}`)),
        h('div', { class: 'lab-stat' }, h('span', { class: 'k' }, 'Retrieval Runs'), h('span', { class: 'v' }, String(tel.runs)), h('span', { class: 'sub' }, tel.runs ? `read ratio ${tel.readRatio}% · ${tel.avgLatencyMs} ms` : 'run simulator to measure')),
      ),
      h(
        'section',
        { class: 'panel stack' },
        h('div', null, h('h2', null, t('ui.lab.arch.heading')), h('p', { class: 'hint' }, t('ui.lab.arch.hint'))),
        h('div', { class: 'lab-arch-wrap' }, svg),
        h(
          'div',
          { class: 'banner' },
          icon('info'),
          h(
            'div',
            { class: 'grow' },
            h('strong', null, info.title),
            h('p', { style: { margin: '4px 0 0' } }, info.desc),
          ),
          h(
            'button',
            {
              type: 'button',
              class: 'btn small primary',
              onclick: () => {
                subtab = info.jump;
                render();
              },
            },
            info.jumpLabel,
          ),
        ),
      ),
      h(
        'section',
        { class: 'panel stack' },
        h('h3', null, t('ui.lab.arch.flowTitle')),
        h(
          'div',
          { class: 'lab-stage-bar' },
          h('div', { class: 'lab-stage' }, h('strong', null, 'Discovery'), h('p', { class: 'hint', style: { margin: '4px 0 0' } }, t('ui.lab.arch.step1'))),
          h('div', { class: 'lab-stage' }, h('strong', null, 'Metadata Filter'), h('p', { class: 'hint', style: { margin: '4px 0 0' } }, t('ui.lab.arch.step2'))),
          h('div', { class: 'lab-stage' }, h('strong', null, 'Budgeting'), h('p', { class: 'hint', style: { margin: '4px 0 0' } }, t('ui.lab.arch.step3'))),
          h('div', { class: 'lab-stage' }, h('strong', null, 'Selective Read'), h('p', { class: 'hint', style: { margin: '4px 0 0' } }, t('ui.lab.arch.step4'))),
        ),
      ),
    );
  }

  // =========================================================================
  // B. MEMORY CONFIGURATION (ROM / RAM / SSD)
  // =========================================================================
  function renderMemory() {
    const rom = memoryData.layers.ROM;
    const ram = memoryData.layers.RAM;
    const ssd = memoryData.layers.SSD;
    const perms = memoryData.permissions;

    // RAM write form
    const ramSessionIn = h('input', { type: 'text', placeholder: t('ui.lab.mem.sessionPlaceholder'), value: 'lab-session' });
    const ramFileIn = h('input', { type: 'text', placeholder: t('ui.lab.mem.filePlaceholder'), value: 'scratchpad.md' });
    const ramVisSel = h(
      'select',
      { 'aria-label': 'RAM visibility' },
      h('option', { value: 'shared', selected: (ram.defaultVisibility ?? 'shared') === 'shared' }, 'shared'),
      h('option', { value: 'private', selected: ram.defaultVisibility === 'private' }, 'private'),
    );
    const ramAgentIn = h('input', { type: 'text', placeholder: t('ui.lab.mem.ramOwnerPlaceholder') });
    const ramAllowIn = h('input', { type: 'text', placeholder: t('ui.lab.mem.ramAllowPlaceholder') });
    const ramTaskIn = h('input', { type: 'text', placeholder: t('ui.lab.mem.taskPlaceholder') });
    const ramBodyIn = h('textarea', { rows: 3, placeholder: t('ui.lab.mem.contentPlaceholder') });

    const submitRam = async (appendMode) => {
      try {
        const r = await api.labRamWrite({
          sessionId: ramSessionIn.value.trim(),
          file: ramFileIn.value.trim(),
          task: ramTaskIn.value.trim() || undefined,
          agent: ramAgentIn.value.trim() || undefined,
          visibility: ramVisSel.value,
          allowedAgents: ramAllowIn.value.trim() || undefined,
          content: ramBodyIn.value,
          append: appendMode,
          overwrite: !appendMode,
        });
        toast(`Saved ${r.result.vpath}`);
        ramBodyIn.value = '';
        await loadAll();
      } catch (e) {
        toast(e.message, 'error');
      }
    };

    // SSD note form
    const ssdTypeSel = h(
      'select',
      { 'aria-label': 'Note type' },
      h('option', { value: 'lesson' }, 'Lesson'),
      h('option', { value: 'decision' }, 'Decision'),
      h('option', { value: 'metric' }, 'Metric'),
    );
    const ssdTitleIn = h('input', { type: 'text', placeholder: t('ui.lab.mem.ssdTitlePlaceholder') });
    const ssdTagsIn = h('input', { type: 'text', placeholder: t('ui.lab.mem.ssdTagsPlaceholder') });
    const ssdProjIn = h('input', { type: 'text', placeholder: t('ui.lab.mem.ssdProjectPlaceholder') });
    const ssdBodyIn = h('textarea', { rows: 3, placeholder: t('ui.lab.mem.ssdBodyPlaceholder') });

    const submitSsd = async (ev) => {
      ev.preventDefault();
      try {
        const r = await api.labSsdAdd({
          type: ssdTypeSel.value,
          title: ssdTitleIn.value.trim(),
          tags: ssdTagsIn.value.trim(),
          project: ssdProjIn.value.trim(),
          body: ssdBodyIn.value.trim(),
        });
        toast(`Saved SSD note: ${r.file}`);
        ssdTitleIn.value = '';
        ssdBodyIn.value = '';
        await loadAll();
      } catch (e) {
        toast(e.message, 'error');
      }
    };

    const romCard = h(
      'section',
      { class: 'panel stack' },
      h('div', { class: 'lab-mini-head' }, h('h3', null, t('ui.lab.mem.romTitle')), layerBadge('ROM'), accessBadge(perms.ROM.agentAccess)),
      h('p', { class: 'hint' }, t('ui.lab.mem.romDesc')),
      h(
        'label',
        { class: 'check' },
        h('input', {
          type: 'checkbox',
          checked: rom.strict,
          onchange: (e) => saveSetting('memory.romStrict', e.target.checked),
        }),
        h('span', null, t('ui.lab.mem.strictRom')),
      ),
      h(
        'dl',
        { class: 'kv' },
        h('dt', null, t('ui.lab.mem.policyFiles')),
        h('dd', null, `${rom.policyFiles.length} (${fmtBytes(rom.policyFiles.reduce((s0, f) => s0 + f.size, 0))})`),
        h('dt', null, t('ui.lab.mem.configFiles')),
        h('dd', null, `${rom.configFiles.length} (validated APIs only)`),
        h('dt', null, t('ui.lab.mem.romIntegrity')),
        h(
          'dd',
          null,
          `OS lock ${rom.integrity?.osLockedCount ?? 0}/${rom.integrity?.osTotalCount ?? 0} · ${
            rom.integrity?.status === 'verified'
              ? `SHA-256 verified (${rom.integrity.checkedCount} files)`
              : rom.integrity?.status === 'incomplete'
                ? `Incomplete (${rom.integrity.untracked.length} unverified, ${rom.integrity.unverifiable?.length ?? 0} unverifiable)`
                : rom.integrity?.status === 'tampered'
                  ? `Tampered (${rom.integrity.baselineCorrupt ? 'corrupt baseline' : `${rom.integrity.tampered.length} changed, ${rom.integrity.missingFromDisk.length} missing`})`
                  : 'Baseline not recorded'
          }`,
        ),
        h('dt', null, 'External managed'),
        h('dd', null, `${rom.externalManagedCount} read-only files`),
        h('dt', null, 'Total estimate'),
        h('dd', null, `${fmtBytes(rom.bytes)} · ~${rom.estimatedTokens} est. tok`),
      ),
      h(
        'div',
        { class: 'actions-row' },
        h(
          'button',
          {
            type: 'button',
            class: 'btn small',
            onclick: async () => {
              try {
                const r = await api.labRomBaseline();
                toast(`Recorded SHA-256 baseline for ${r.count} ROM policy file(s).`);
                await loadAll();
              } catch (e) {
                toast(e.message, 'error');
              }
            },
          },
          t('ui.lab.mem.romBaselineBtn'),
        ),
        rom.integrity?.osLocked
          ? h(
              'button',
              {
                type: 'button',
                class: 'btn small',
                onclick: async () => {
                  const ok = await confirmDialog({
                    title: t('ui.lab.mem.romUnlockTitle'),
                    body: t('ui.lab.mem.romUnlockBody'),
                    confirmLabel: t('ui.lab.mem.romUnlockBtn'),
                  });
                  if (!ok) return;
                  try {
                    const r = await api.labRomLock(false, true);
                    toast(`Unlocked ${r.unlocked.length} ROM policy file(s).`);
                    await loadAll();
                  } catch (e) {
                    toast(e.message, 'error');
                  }
                },
              },
              t('ui.lab.mem.romUnlockBtn'),
            )
          : h(
              'button',
              {
                type: 'button',
                class: 'btn small primary',
                onclick: async () => {
                  try {
                    const r = await api.labRomLock(true);
                    toast(`Locked ${r.locked.length} ROM policy file(s) at OS read-only (0444).`);
                    await loadAll();
                  } catch (e) {
                    toast(e.message, 'error');
                  }
                },
              },
              t('ui.lab.mem.romLockBtn'),
            ),
      ),
      rom.integrity?.limitation ? h('p', { class: 'hint' }, rom.integrity.limitation) : null,
      h(
        'div',
        { class: 'lab-list-scroll' },
        [...rom.policyFiles, ...rom.configFiles].map((f) =>
          h(
            'div',
            { class: 'lab-mini-card' },
            h(
              'div',
              { class: 'lab-mini-head' },
              h('code', null, f.vpath),
              h(
                'div',
                { class: 'actions-row' },
                f.osReadOnly ? h('span', { class: 'badge ok' }, 'OS 0444') : null,
                f.integrityStatus === 'tampered' ? h('span', { class: 'badge high' }, 'tampered') : null,
                f.integrityStatus === 'unverifiable' ? h('span', { class: 'badge high' }, 'unverifiable') : null,
                f.integrityStatus === 'untracked' ? h('span', { class: 'badge medium' }, 'unverified') : null,
                h('span', { class: `badge ${f.protection === 'locked' ? 'medium' : ''}` }, f.protection),
              ),
            ),
            h('span', { class: 'hint' }, `${f.relPath} · ${fmtBytes(f.size)} · ~${f.estimatedTokens} est. tok`),
          ),
        ),
      ),
    );

    const ramCard = h(
      'section',
      { class: 'panel stack' },
      h('div', { class: 'lab-mini-head' }, h('h3', null, t('ui.lab.mem.ramTitle')), layerBadge('RAM'), accessBadge(perms.RAM.agentAccess)),
      h('p', { class: 'hint' }, t('ui.lab.mem.ramDesc')),
      h(
        'label',
        { class: 'check' },
        h('input', {
          type: 'checkbox',
          checked: ram.enabled,
          onchange: (e) => saveSetting('memory.ramEnabled', e.target.checked),
        }),
        h('span', null, t('ui.lab.mem.ramEnabled')),
      ),
      h(
        'div',
        { class: 'field' },
        h('label', null, t('ui.lab.mem.ramRetention')),
        h(
          'div',
          { class: 'chips' },
          ['1h', '6h', '24h', '72h', '7d'].map((val) =>
            h(
              'button',
              {
                type: 'button',
                class: 'chip',
                'aria-pressed': String(ram.retention === val),
                onclick: () => ram.retention !== val && saveSetting('memory.ramRetention', val),
              },
              val,
            ),
          ),
        ),
      ),
      h(
        'div',
        { class: 'field' },
        h('label', null, t('ui.lab.mem.ramVisibility')),
        h(
          'div',
          { class: 'chips' },
          ['shared', 'private'].map((val) =>
            h(
              'button',
              {
                type: 'button',
                class: 'chip',
                'aria-pressed': String((ram.defaultVisibility ?? 'shared') === val),
                onclick: () => (ram.defaultVisibility ?? 'shared') !== val && saveSetting('memory.ramDefaultVisibility', val),
              },
              val,
            ),
          ),
        ),
      ),
      h(
        'div',
        { class: 'actions-row' },
        h(
          'button',
          {
            type: 'button',
            class: 'btn small',
            onclick: async () => {
              try {
                const r = await api.labRamCleanup({});
                toast(`Removed ${r.removed.length} expired session(s).`);
                await loadAll();
              } catch (e) {
                toast(e.message, 'error');
              }
            },
          },
          t('ui.lab.mem.pruneExpired'),
          ram.expiredCount ? ` (${ram.expiredCount})` : '',
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'btn small danger',
            disabled: ram.sessionsCount === 0,
            onclick: async () => {
              const ok = await confirmDialog({
                title: t('ui.lab.mem.clearAllTitle'),
                body: t('ui.lab.mem.clearAllBody'),
                confirmLabel: t('ui.lab.mem.clearAllConfirm'),
                danger: true,
              });
              if (!ok) return;
              try {
                const r = await api.labRamCleanup({ all: true, confirm: true });
                toast(`Cleared ${r.removed.length} RAM session(s).`);
                await loadAll();
              } catch (e) {
                toast(e.message, 'error');
              }
            },
          },
          t('ui.lab.mem.clearAllRam'),
        ),
      ),
      h(
        'div',
        { class: 'lab-list-scroll' },
        ram.sessions.length
          ? ram.sessions.map((sess) =>
              h(
                'div',
                { class: 'lab-mini-card' },
                h(
                  'div',
                  { class: 'lab-mini-head' },
                  h('strong', null, sess.sessionId),
                  h(
                    'div',
                    { class: 'actions-row' },
                    sess.visibility === 'private' ? h('span', { class: 'badge medium' }, `private${sess.ownerAgent ? `:${sess.ownerAgent}` : ''}`) : h('span', { class: 'badge' }, 'shared'),
                    sess.expired ? h('span', { class: 'badge medium' }, 'expired') : h('span', { class: 'badge ok' }, 'active'),
                    h(
                      'button',
                      {
                        type: 'button',
                        class: 'btn small ghost',
                        title: t('ui.lab.mem.deleteSession'),
                        onclick: async () => {
                          try {
                            await api.labRamCleanup({ sessionId: sess.sessionId });
                            toast(`Deleted RAM session ${sess.sessionId}`);
                            await loadAll();
                          } catch (e) {
                            toast(e.message, 'error');
                          }
                        },
                      },
                      icon('trash', 14),
                    ),
                  ),
                ),
                h('span', { class: 'hint' }, `${sess.entryCount} file(s) · ${fmtBytes(sess.bytes)} · ~${sess.estimatedTokens} est. tok${sess.task ? ` · ${sess.task}` : ''}`),
                sess.entries.length
                  ? h(
                      'div',
                      { class: 'chips' },
                      sess.entries.map((ent) =>
                        h(
                          'button',
                          {
                            type: 'button',
                            class: 'chip',
                            onclick: () => openInExplorer(`/memory/ram/${sess.sessionId}/${ent.name}`),
                          },
                          ent.name,
                        ),
                      ),
                    )
                  : null,
              ),
            )
          : h('p', { class: 'hint' }, t('ui.lab.mem.noSessions')),
      ),
      h(
        'div',
        { class: 'lab-inline-form' },
        h('strong', null, t('ui.lab.mem.newRamTitle')),
        h('div', { class: 'lab-inline-row' }, ramSessionIn, ramFileIn, ramVisSel),
        h('div', { class: 'lab-inline-row' }, ramAgentIn, ramAllowIn),
        ramTaskIn,
        ramBodyIn,
        h(
          'div',
          { class: 'actions-row' },
          h('button', { type: 'button', class: 'btn small primary', disabled: !ram.enabled, onclick: () => submitRam(false) }, t('ui.lab.mem.writeRam')),
          h('button', { type: 'button', class: 'btn small', disabled: !ram.enabled, onclick: () => submitRam(true) }, t('ui.lab.mem.appendRam')),
        ),
      ),
    );

    const ssdCard = h(
      'section',
      { class: 'panel stack' },
      h('div', { class: 'lab-mini-head' }, h('h3', null, t('ui.lab.mem.ssdTitle')), layerBadge('SSD'), accessBadge(perms.SSD.agentAccess)),
      h('p', { class: 'hint' }, t('ui.lab.mem.ssdDesc')),
      h(
        'div',
        { class: 'field' },
        h('label', null, t('ui.lab.mem.ssdMode')),
        h(
          'div',
          { class: 'chips' },
          ['propose', 'auto', 'off'].map((val) =>
            h(
              'button',
              {
                type: 'button',
                class: 'chip',
                'aria-pressed': String(ssd.mode === val),
                onclick: () => ssd.mode !== val && saveSetting('memory.mode', val),
              },
              val,
            ),
          ),
        ),
      ),
      h(
        'div',
        { class: 'field' },
        h('label', null, t('ui.lab.mem.ssdPolicy')),
        h(
          'div',
          { class: 'chips' },
          ['allow', 'append-only', 'read-only'].map((val) =>
            h(
              'button',
              {
                type: 'button',
                class: 'chip',
                'aria-pressed': String(ssd.writePolicy === val),
                onclick: () => ssd.writePolicy !== val && saveSetting('memory.ssdWritePolicy', val),
              },
              val,
            ),
          ),
        ),
      ),
      h(
        'dl',
        { class: 'kv' },
        h('dt', null, 'Notes'),
        h('dd', null, `${ssd.notesCount} (decisions: ${ssd.byType.decision ?? 0}, lessons: ${ssd.byType.lesson ?? 0}, metrics: ${ssd.byType.metric ?? 0})`),
        h('dt', null, 'Size'),
        h('dd', null, `${fmtBytes(ssd.bytes)} · ~${ssd.estimatedTokens} est. tok`),
      ),
      h(
        'div',
        { class: 'lab-list-scroll' },
        ssd.notes.length
          ? ssd.notes.slice(0, 20).map((n) =>
              h(
                'div',
                { class: 'lab-mini-card' },
                h(
                  'div',
                  { class: 'lab-mini-head' },
                  h(
                    'button',
                    {
                      type: 'button',
                      class: 'btn small ghost',
                      style: { padding: '0 4px' },
                      onclick: () => openInExplorer(n.vpath),
                    },
                    n.title,
                  ),
                  h('span', { class: 'badge' }, n.type),
                ),
                h('span', { class: 'hint' }, `${n.file}${n.project ? ` · project:${n.project}` : ''}${n.tags.length ? ` · [${n.tags.join(', ')}]` : ''}`),
              ),
            )
          : h('p', { class: 'hint' }, t('ui.lab.mem.noNotes')),
      ),
      h(
        'form',
        { class: 'lab-inline-form', onsubmit: submitSsd },
        h('strong', null, t('ui.lab.mem.newSsdTitle')),
        h('div', { class: 'lab-inline-row' }, ssdTypeSel, ssdTitleIn),
        h('div', { class: 'lab-inline-row' }, ssdTagsIn, ssdProjIn),
        ssdBodyIn,
        h(
          'div',
          { class: 'actions-row' },
          h(
            'button',
            {
              type: 'submit',
              class: 'btn small primary',
              disabled: ssd.mode === 'off' || ssd.writePolicy !== 'allow',
            },
            t('ui.lab.mem.saveSsd'),
          ),
        ),
      ),
    );

    return h('div', { class: 'lab-grid-3' }, romCard, ramCard, ssdCard);
  }

  // =========================================================================
  // C. MODEL CONFIGURATION (SINGLE / MULTI / HYBRID)
  // =========================================================================
  function renderModels() {
    const provList = Object.values(modelsData.providers);
    const mode = modelDraft.mode;

    const modeCards = [
      { id: 'single', title: t('ui.lab.models.modeSingle'), desc: t('ui.lab.models.modeSingleDesc') },
      { id: 'multi', title: t('ui.lab.models.modeMulti'), desc: t('ui.lab.models.modeMultiDesc') },
      { id: 'hybrid', title: t('ui.lab.models.modeHybrid'), desc: t('ui.lab.models.modeHybridDesc') },
    ];

    const setDefField = (key, val) => {
      modelDraft.default = modelDraft.default ?? {};
      if (!val || val === 'inherit') delete modelDraft.default[key];
      else modelDraft.default[key] = val;
      render();
    };

    const setDefToolField = (pid, field, val) => {
      modelDraft.default = modelDraft.default ?? {};
      modelDraft.default.tools = modelDraft.default.tools ?? {};
      const cur = { ...(modelDraft.default.tools[pid] ?? {}) };
      const cleaned = String(val ?? '').trim();
      if (!cleaned || cleaned === 'inherit') delete cur[field];
      else cur[field] = cleaned;
      if (Object.keys(cur).length) modelDraft.default.tools[pid] = cur;
      else delete modelDraft.default.tools[pid];
      if (!Object.keys(modelDraft.default.tools).length) delete modelDraft.default.tools;
      render();
    };

    const setAgentOverride = (name, updater) => {
      const cur = modelDraft.agents[name] ? JSON.parse(JSON.stringify(modelDraft.agents[name])) : {};
      const next = updater(cur);
      if (!next || !Object.keys(next).length) delete modelDraft.agents[name];
      else modelDraft.agents[name] = next;
      render();
    };

    const saveModels = async () => {
      try {
        const isProject = selectedProfileId && selectedProfileId !== 'default';
        const r = await api.labSaveModels({
          ...modelDraft,
          ...(isProject ? { project: selectedProfileId, label: modelDraft.label } : {}),
        });
        modelsData = r.matrix;
        selectedProfileId = r.matrix.selectedProfile ?? selectedProfileId;
        modelDraft = cloneModelDraft(r.matrix);
        toast(r.autoSync?.ran && r.autoSync?.ok ? t('ui.lab.models.savedAndSynced') : t('ui.lab.models.saved'));
        await Promise.all([ctx.refresh(), loadAll()]);
      } catch (e) {
        toast(e.message, 'error');
      }
    };

    const selectProfile = async (pid) => {
      selectedProfileId = pid;
      try {
        modelsData = await api.labModels(pid);
        modelDraft = cloneModelDraft(modelsData);
      } catch (e) {
        toast(e.message, 'error');
      }
      render();
    };

    const activateProfile = async (pid) => {
      try {
        const r = await api.labModelProfile({ action: 'activate', id: pid });
        modelsData = r.matrix;
        selectedProfileId = r.activeProfile;
        modelDraft = cloneModelDraft(r.matrix);
        toast(r.autoSync?.ran && r.autoSync?.ok ? `${t('ui.lab.models.profileActivated')} (auto-synced)` : t('ui.lab.models.profileActivated'));
        await Promise.all([ctx.refresh(), loadAll()]);
      } catch (e) {
        toast(e.message, 'error');
      }
    };

    const deleteProfile = async (pid) => {
      const ok = await confirmDialog({
        title: t('ui.lab.models.deleteProfileTitle'),
        body: t('ui.lab.models.deleteProfileBody'),
        confirmLabel: t('ui.lab.models.deleteProfile'),
        danger: true,
      });
      if (!ok) return;
      try {
        const r = await api.labModelProfile({ action: 'delete', id: pid, confirm: true });
        modelsData = r.matrix;
        selectedProfileId = r.activeProfile;
        modelDraft = cloneModelDraft(r.matrix);
        toast(t('ui.lab.models.profileDeleted'));
        await Promise.all([ctx.refresh(), loadAll()]);
      } catch (e) {
        toast(e.message, 'error');
      }
    };

    const newProjIdIn = h('input', { type: 'text', placeholder: t('ui.lab.models.newProfileId') });
    const newProjLabelIn = h('input', { type: 'text', placeholder: t('ui.lab.models.newProfileLabel') });
    const createProfileForm = h(
      'form',
      {
        class: 'lab-inline-row',
        onsubmit: async (ev) => {
          ev.preventDefault();
          const pid = newProjIdIn.value.trim();
          const label = newProjLabelIn.value.trim() || pid;
          if (!pid) return;
          try {
            const r = await api.labSaveModels({
              project: pid,
              label,
              mode: modelDraft.mode,
              default: modelDraft.default,
              agents: modelDraft.agents,
              activate: true,
            });
            modelsData = r.matrix;
            selectedProfileId = pid;
            modelDraft = cloneModelDraft(r.matrix);
            newProjIdIn.value = '';
            newProjLabelIn.value = '';
            toast(r.autoSync?.ran && r.autoSync?.ok ? `${t('ui.lab.models.savedAndSynced')} (${label})` : `${t('ui.lab.models.saved')} (${label})`);
            await Promise.all([ctx.refresh(), loadAll()]);
          } catch (e) {
            toast(e.message, 'error');
          }
        },
      },
      newProjIdIn,
      newProjLabelIn,
      h('button', { type: 'submit', class: 'btn small' }, icon('plus', 14), t('ui.lab.models.createProfile')),
    );

    const profileBar = h(
      'section',
      { class: 'panel stack' },
      h(
        'div',
        { class: 'lab-mini-head' },
        h('div', null, h('h3', null, t('ui.lab.models.profilesTitle')), h('p', { class: 'hint', style: { margin: '2px 0 0' } }, t('ui.lab.models.profilesHint'))),
        h('span', { class: 'badge ok' }, `active: ${modelsData.activeProfile}`),
      ),
      h(
        'div',
        { class: 'chips' },
        (modelsData.profiles ?? []).map((pr) =>
          h(
            'button',
            {
              type: 'button',
              class: 'chip',
              'aria-pressed': String(pr.id === selectedProfileId),
              onclick: () => selectProfile(pr.id),
            },
            pr.label,
            ' ',
            h('span', { class: `badge ${pr.isActive ? 'ok' : ''}` }, pr.isActive ? `${pr.mode} · active` : pr.mode),
          ),
        ),
      ),
      selectedProfileId !== modelsData.activeProfile || (selectedProfileId && selectedProfileId !== 'default')
        ? h(
            'div',
            { class: 'actions-row' },
            selectedProfileId !== modelsData.activeProfile
              ? h('button', { type: 'button', class: 'btn small primary', onclick: () => activateProfile(selectedProfileId) }, icon('check', 14), `${t('ui.lab.models.activateProfile')} (${selectedProfileId})`)
              : null,
            selectedProfileId && selectedProfileId !== 'default'
              ? h('button', { type: 'button', class: 'btn small danger', onclick: () => deleteProfile(selectedProfileId) }, icon('trash', 14), t('ui.lab.models.deleteProfile'))
              : null,
          )
        : null,
      createProfileForm,
    );

    const syncNow = async () => {
      try {
        const r = await api.sync(false);
        if (r.ok) {
          toast(t('ui.lab.models.synced'));
          await loadAll();
        } else toast(r.output || 'Sync finished with warnings', 'error');
      } catch (e) {
        toast(e.message, 'error');
      }
    };

    // Global default section (visible & active for single and hybrid)
    const def = modelDraft.default ?? {};
    const defaultSection = h(
      'section',
      { class: 'panel stack', style: mode === 'multi' ? { opacity: '0.6' } : undefined },
      h(
        'div',
        { class: 'lab-mini-head' },
        h('h3', null, t('ui.lab.models.globalDefault')),
        h('span', { class: 'badge' }, mode === 'multi' ? 'inactive in Multi mode' : `active in ${mode} mode`),
      ),
      h(
        'div',
        { class: 'cols' },
        h(
          'div',
          { class: 'field' },
          h('label', null, t('ui.lab.models.modelTier')),
          h(
            'select',
            {
              value: def['model-tier'] ?? 'inherit',
              onchange: (e) => setDefField('model-tier', e.target.value),
            },
            h('option', { value: 'inherit', selected: !def['model-tier'] }, t('ui.lab.models.sessionDefault')),
            modelsData.tiers.model.map((trId) => h('option', { value: trId, selected: def['model-tier'] === trId }, trId)),
          ),
        ),
        h(
          'div',
          { class: 'field' },
          h('label', null, t('ui.lab.models.effortTier')),
          h(
            'select',
            {
              value: def['effort-tier'] ?? 'inherit',
              onchange: (e) => setDefField('effort-tier', e.target.value),
            },
            h('option', { value: 'inherit', selected: !def['effort-tier'] }, t('ui.lab.models.sessionDefault')),
            modelsData.tiers.effort.map((trId) => h('option', { value: trId, selected: def['effort-tier'] === trId }, trId)),
          ),
        ),
      ),
      h('strong', null, t('ui.lab.models.toolOverrides')),
      h(
        'div',
        { class: 'lab-tool-grid' },
        provList.map((p) => {
          const curModel = p.id === 'claude' ? (def.tools?.claude?.model ?? def.model ?? '') : (def.tools?.[p.id]?.model ?? '');
          const curEffort = p.id === 'claude' ? (def.tools?.claude?.effort ?? def.effort ?? '') : (def.tools?.[p.id]?.effort ?? '');
          const hasList = p.models?.length > 0;
          const modelControl = hasList
            ? h(
                'select',
                {
                  'aria-label': `${p.name} model`,
                  onchange: (e) => setDefToolField(p.id, 'model', e.target.value),
                },
                h('option', { value: '', selected: !curModel }, '(use portable tier / session)'),
                p.models.map((mId) => h('option', { value: mId, selected: curModel === mId }, mId)),
                curModel && !p.models.includes(curModel) ? h('option', { value: curModel, selected: true }, curModel) : null,
              )
            : h('input', {
                type: 'text',
                value: curModel,
                placeholder: t('ui.lab.models.customModel'),
                'aria-label': `${p.name} model`,
                onchange: (e) => setDefToolField(p.id, 'model', e.target.value),
              });
          const effortControl =
            p.efforts?.length > 0
              ? h(
                  'select',
                  {
                    'aria-label': `${p.name} effort`,
                    onchange: (e) => setDefToolField(p.id, 'effort', e.target.value),
                  },
                  h('option', { value: '', selected: !curEffort }, '(use effort tier / default)'),
                  p.efforts.map((ef) => h('option', { value: ef, selected: curEffort === ef }, ef)),
                )
              : h('span', { class: 'hint' }, 'No effort parameter');
          return h(
            'div',
            { class: 'lab-tool-box' },
            h('h4', null, p.name, modelsData.enabledProviders.includes(p.id) ? h('span', { class: 'badge ok' }, 'enabled') : h('span', { class: 'badge' }, 'off')),
            h('div', { class: 'field' }, h('label', null, 'Model'), modelControl),
            h('div', { class: 'field' }, h('label', null, 'Effort'), effortControl),
          );
        }),
      ),
    );

    // Per-agent table + effective adapter matrix
    const agentRows = modelsData.rows.map((row) => {
      const ov = modelDraft.agents[row.name] ?? null;
      const isCustom = Boolean(ov && !ov.inherit && (ov['model-tier'] || ov['effort-tier'] || ov.model || ov.effort || ov.tools));
      const strategyVal = ov?.inherit ? 'inherit' : isCustom ? 'custom' : 'default';

      const strategySel = h(
        'select',
        {
          disabled: mode === 'single',
          onchange: (e) => {
            const v = e.target.value;
            if (v === 'default') setAgentOverride(row.name, () => null);
            else if (v === 'inherit') setAgentOverride(row.name, () => ({ inherit: true }));
            else setAgentOverride(row.name, () => ({ 'model-tier': row.frontmatter.modelTier ?? 'balanced', 'effort-tier': row.frontmatter.effortTier ?? 'medium' }));
          },
        },
        h('option', { value: 'default', selected: strategyVal === 'default' }, mode === 'hybrid' ? 'Use global default' : 'Use frontmatter'),
        h('option', { value: 'inherit', selected: strategyVal === 'inherit' }, t('ui.lab.models.strategyInherit')),
        h('option', { value: 'custom', selected: strategyVal === 'custom' }, t('ui.lab.models.strategyCustom')),
      );

      const tierControls =
        mode !== 'single' && strategyVal === 'custom'
          ? h(
              'div',
              { class: 'lab-inline-row' },
              h(
                'select',
                {
                  'aria-label': `${row.name} model tier`,
                  onchange: (e) =>
                    setAgentOverride(row.name, (c) => {
                      delete c.inherit;
                      if (!e.target.value) delete c['model-tier'];
                      else c['model-tier'] = e.target.value;
                      return c;
                    }),
                },
                h('option', { value: '', selected: !ov?.['model-tier'] }, 'tier: inherit'),
                modelsData.tiers.model.map((trId) => h('option', { value: trId, selected: ov?.['model-tier'] === trId }, `model: ${trId}`)),
              ),
              h(
                'select',
                {
                  'aria-label': `${row.name} effort tier`,
                  onchange: (e) =>
                    setAgentOverride(row.name, (c) => {
                      delete c.inherit;
                      if (!e.target.value) delete c['effort-tier'];
                      else c['effort-tier'] = e.target.value;
                      return c;
                    }),
                },
                h('option', { value: '', selected: !ov?.['effort-tier'] }, 'effort: inherit'),
                modelsData.tiers.effort.map((trId) => h('option', { value: trId, selected: ov?.['effort-tier'] === trId }, `effort: ${trId}`)),
              ),
              h('input', {
                type: 'text',
                placeholder: 'Claude/exact model…',
                value: ov?.model ?? '',
                onchange: (e) =>
                  setAgentOverride(row.name, (c) => {
                    delete c.inherit;
                    const v = e.target.value.trim();
                    if (!v) delete c.model;
                    else c.model = v;
                    return c;
                  }),
              }),
            )
          : h(
              'span',
              { class: 'hint' },
              mode === 'single'
                ? 'Controlled by global default (Single Model)'
                : row.frontmatter.modelTier || row.frontmatter.model
                  ? `frontmatter: ${row.frontmatter.model ?? row.frontmatter.modelTier}${row.frontmatter.effort || row.frontmatter.effortTier ? ` / ${row.frontmatter.effort ?? row.frontmatter.effortTier}` : ''}`
                  : 'inherits session',
            );

      const effChips = h(
        'div',
        { class: 'chips' },
        provList.map((p) => {
          const r = row.resolved[p.id];
          const label = `${p.id}: ${r?.model ?? 'inherit'}${r?.effort ? `/${r.effort}` : ''}`;
          return h('span', { class: `badge ${r?.modelSource === 'agent-override' ? 'ok' : r?.modelSource === 'global-default' ? 'lab-badge-MODELS' : ''}`, title: `source: ${r?.modelSource ?? 'session'}` }, label);
        }),
      );

      return h(
        'tr',
        null,
        h('td', null, h('strong', null, row.name), h('div', { class: 'hint' }, row.origin)),
        h('td', null, strategySel),
        h('td', null, tierControls),
        h('td', null, effChips),
      );
    });

    const validationBanners = modelsData.validation.issues.length
      ? h(
          'div',
          { class: 'stack' },
          modelsData.validation.issues.map((iss) =>
            h('div', { class: `banner ${iss.level === 'error' ? 'warn' : 'caution'}` }, icon('warn'), h('div', null, h('code', null, iss.path), ' — ', iss.message)),
          ),
        )
      : null;

    return h(
      'div',
      { class: 'stack' },
      profileBar,
      h(
        'section',
        { class: 'panel stack' },
        h(
          'div',
          { class: 'lab-mini-head' },
          h('div', null, h('h2', null, t('ui.lab.models.heading')), h('p', { class: 'hint' }, t('ui.lab.models.intro'))),
          h('span', { class: 'badge lab-badge-MODELS' }, `editing: ${selectedProfileId}`),
        ),
        h(
          'div',
          { class: 'lab-mode-cards' },
          modeCards.map((mc) =>
            h(
              'button',
              {
                type: 'button',
                class: `lab-mode-card ${mode === mc.id ? 'on' : ''}`,
                'aria-pressed': String(mode === mc.id),
                onclick: () => {
                  modelDraft.mode = mc.id;
                  render();
                },
              },
              h('strong', null, mc.title),
              h('span', { class: 'hint' }, mc.desc),
            ),
          ),
        ),
        h(
          'div',
          { class: 'actions-row' },
          h('button', { type: 'button', class: 'btn primary', onclick: saveModels }, icon('check', 16), t('ui.lab.models.save')),
          h('button', { type: 'button', class: 'btn', onclick: syncNow }, icon('sync', 16), t('ui.lab.models.syncNow')),
          h(
            'label',
            { class: 'check', style: { marginLeft: '6px' } },
            h('input', {
              type: 'checkbox',
              checked: modelsData.autoSync?.autoSyncEnabled !== false,
              onchange: (e) => saveSetting('providers.autoSync', e.target.checked),
            }),
            h('span', null, t('ui.lab.models.autoSyncToggle')),
          ),
          modelsData.autoSync?.last?.ran
            ? h('span', { class: `badge ${modelsData.autoSync.last.ok ? 'ok' : 'warn'}` }, `auto-synced ${modelsData.autoSync.last.at.slice(11, 19)}`)
            : null,
        ),
        modelsData.autoSync?.autoSyncEnabled && !modelsData.autoSync?.linked?.length
          ? h('p', { class: 'hint' }, t('ui.lab.models.autoSyncNotLinked'))
          : null,
      ),
      validationBanners,
      defaultSection,
      h(
        'section',
        { class: 'panel stack' },
        h('h3', null, t('ui.lab.models.perAgent')),
        modelsData.rows.length
          ? h(
              'div',
              { class: 'table-wrap' },
              h(
                'table',
                { class: 'data' },
                h(
                  'thead',
                  null,
                  h(
                    'tr',
                    null,
                    h('th', null, t('ui.lab.models.agent')),
                    h('th', null, t('ui.lab.models.strategy')),
                    h('th', null, 'Override / Frontmatter'),
                    h('th', null, t('ui.lab.models.effective')),
                  ),
                ),
                h('tbody', null, agentRows),
              ),
            )
          : h('p', { class: 'hint' }, t('ui.lab.models.noAgents')),
      ),
    );
  }

  // =========================================================================
  // D. CONTEXT EXPLORER (UNIX VFS + PROGRESSIVE DISCLOSURE SIMULATOR)
  // =========================================================================
  async function openInExplorer(vpath) {
    subtab = 'explorer';
    selectedVpath = vpath;
    inspectedFile = null;
    render();
    try {
      inspectedFile = await api.labFsCat(vpath, 24000);
    } catch (e) {
      toast(e.message, 'error');
    }
    render();
  }

  function renderExplorer() {
    const filterIn = h('input', {
      type: 'search',
      placeholder: t('ui.lab.explorer.findPlaceholder'),
      value: findFilter,
      oninput: (e) => {
        findFilter = e.target.value;
        render();
      },
    });
    const layerSel = h(
      'select',
      {
        'aria-label': 'Filter by layer',
        onchange: (e) => {
          findLayer = e.target.value;
          render();
        },
      },
      h('option', { value: '', selected: !findLayer }, t('ui.lab.explorer.allLayers')),
      ['ROM', 'RAM', 'SSD'].map((l) => h('option', { value: l, selected: findLayer === l }, l)),
    );
    const grepIn = h('input', { type: 'search', placeholder: t('ui.lab.explorer.grepPlaceholder'), value: grepQuery });
    const runGrep = async (ev) => {
      ev.preventDefault();
      grepQuery = grepIn.value.trim();
      if (!grepQuery) {
        grepResults = null;
        render();
        return;
      }
      try {
        grepResults = await api.labFsGrep(grepQuery, findLayer ? { layer: findLayer } : {});
      } catch (e) {
        toast(e.message, 'error');
      }
      render();
    };

    const matchesFilter = (n, q) => {
      if (findLayer && n.type !== 'dir' && n.layer !== findLayer) return false;
      if (!q) return true;
      return n.name.toLowerCase().includes(q) || n.vpath.toLowerCase().includes(q);
    };

    function pruneVfs(node, q) {
      if (node.type !== 'dir') return matchesFilter(node, q) ? node : null;
      const kids = (node.children ?? []).map((c) => pruneVfs(c, q)).filter(Boolean);
      if (!q && !findLayer) return { ...node, children: kids };
      return kids.length || matchesFilter(node, q) ? { ...node, children: kids } : null;
    }

    function renderVfsNode(node, depth, q) {
      const isDir = node.type === 'dir';
      const open = isDir && (q || findLayer ? true : expandedVfs.has(node.vpath));
      const btn = h(
        'button',
        {
          type: 'button',
          class: 'lab-vfs-item',
          style: { paddingLeft: `${depth * 14 + 6}px` },
          'aria-selected': String(selectedVpath === node.vpath),
          onclick: () => {
            if (isDir) {
              if (expandedVfs.has(node.vpath)) expandedVfs.delete(node.vpath);
              else expandedVfs.add(node.vpath);
              render();
            } else {
              openInExplorer(node.vpath);
            }
          },
        },
        icon(isDir ? 'folder' : 'file', 14),
        h('span', { class: 'grow' }, isDir ? `${node.name}/` : node.name),
        layerBadge(node.layer),
        accessBadge(node.access),
      );
      const children = open && node.children?.length ? node.children.map((c) => renderVfsNode(c, depth + 1, q)) : [];
      return [btn, ...children];
    }

    const q = findFilter.trim().toLowerCase();
    const pruned = treeData ? pruneVfs(treeData.tree, q) : null;

    const leftPane = h(
      'section',
      { class: 'panel stack' },
      h('h3', null, 'Unix VFS (/context · /memory)'),
      h('div', { class: 'lab-inline-row' }, filterIn, layerSel),
      h(
        'form',
        { class: 'lab-inline-row', onsubmit: runGrep },
        grepIn,
        h('button', { type: 'submit', class: 'btn small' }, t('ui.lab.explorer.grepBtn')),
        grepResults ? h('button', { type: 'button', class: 'btn small ghost', onclick: () => ((grepResults = null), (grepQuery = ''), render()) }, t('ui.lab.explorer.clearGrep')) : null,
      ),
      grepResults
        ? h(
            'div',
            { class: 'lab-vfs-tree stack' },
            h('span', { class: 'hint' }, `${grepResults.matches.length} match(es) across ${grepResults.filesMatched} file(s) in ${grepResults.durationMs} ms`),
            grepResults.matches.length
              ? grepResults.matches.map((m) =>
                  h(
                    'button',
                    {
                      type: 'button',
                      class: 'lab-mini-card',
                      style: { textAlign: 'left', cursor: 'pointer', font: 'inherit', color: 'inherit' },
                      onclick: () => openInExplorer(m.vpath),
                    },
                    h('div', { class: 'lab-mini-head' }, h('code', null, `${m.vpath}:${m.line}`), layerBadge(m.layer)),
                    h('span', { class: 'hint' }, m.text),
                  ),
                )
              : h('p', { class: 'hint' }, 'No matches.'),
          )
        : h(
            'div',
            { class: 'lab-vfs-tree' },
            pruned?.children?.length ? pruned.children.flatMap((c) => renderVfsNode(c, 0, q)) : h('p', { class: 'hint' }, 'No matching entries.'),
          ),
      inspectedFile
        ? h(
            'div',
            { class: 'stack' },
            h(
              'div',
              { class: 'lab-mini-head' },
              h('code', null, inspectedFile.vpath),
              h('div', { class: 'actions-row' }, layerBadge(inspectedFile.layer), accessBadge(inspectedFile.access)),
            ),
            h(
              'dl',
              { class: 'kv' },
              h('dt', null, 'Hub path'),
              h('dd', null, inspectedFile.relPath ?? '(virtual)'),
              h('dt', null, 'Protection'),
              h('dd', null, inspectedFile.protection),
              h('dt', null, 'Size'),
              h('dd', null, `${fmtBytes(inspectedFile.size)} · ${inspectedFile.lines} lines · ~${inspectedFile.fullTokensEstimate} est. tok`),
            ),
            h('pre', { class: 'lab-excerpt' }, inspectedFile.content || '(empty)'),
          )
        : h('p', { class: 'hint' }, t('ui.lab.explorer.selectFile')),
    );

    // Right pane: Progressive Disclosure Context Simulator
    const taskIn = h('input', { type: 'text', placeholder: t('ui.lab.explorer.taskPlaceholder'), value: simQuery });
    const agentSel = h(
      'select',
      { 'aria-label': 'Agent' },
      h('option', { value: '', selected: !simAgent }, t('ui.lab.explorer.allAgents')),
      (store.state?.agents ?? []).map((ag) => h('option', { value: ag.name, selected: simAgent === ag.name }, ag.name)),
    );
    const sizeSel = h(
      'select',
      { 'aria-label': 'Task size' },
      h('option', { value: '', selected: !simSize }, t('ui.lab.explorer.sizeAuto')),
      ['small', 'medium', 'large'].map((sz) => h('option', { value: sz, selected: simSize === sz }, sz)),
    );
    const sessSel = h(
      'select',
      { 'aria-label': 'RAM session' },
      h('option', { value: '', selected: !simSession }, 'No RAM session pinned'),
      (memoryData?.layers?.RAM?.sessions ?? []).map((ss) => h('option', { value: ss.sessionId, selected: simSession === ss.sessionId }, `RAM: ${ss.sessionId}`)),
    );

    const runSim = async (ev) => {
      ev.preventDefault();
      simQuery = taskIn.value.trim();
      simAgent = agentSel.value;
      simSize = sizeSel.value;
      simSession = sessSel.value;
      if (!simQuery && !simAgent) {
        toast('Enter a task description or select an agent.', 'error');
        return;
      }
      simBusy = true;
      render();
      try {
        simResult = await api.labContextPreview({
          query: simQuery || undefined,
          agent: simAgent || undefined,
          size: simSize || undefined,
          sessionId: simSession || undefined,
        });
        overview = await api.labOverview();
      } catch (e) {
        toast(e.message, 'error');
      }
      simBusy = false;
      render();
    };

    const simOutput = simResult
      ? h(
          'div',
          { class: 'stack' },
          h(
            'div',
            { class: 'lab-stage-bar' },
            simResult.stages.map((st) => h('div', { class: 'lab-stage' }, h('strong', null, st.stage), h('span', { class: 'n' }, String(st.count)), h('div', { class: 'hint' }, st.description))),
          ),
          h(
            'div',
            { class: 'lab-stat-grid' },
            h('div', { class: 'lab-stat' }, h('span', { class: 'k' }, 'Files read / discovered'), h('span', { class: 'v' }, `${simResult.metrics.filesRead} / ${simResult.metrics.filesDiscovered}`)),
            h('div', { class: 'lab-stat' }, h('span', { class: 'k' }, 'Context est. tokens'), h('span', { class: 'v' }, `~${simResult.metrics.estimatedContextTokens}`), h('span', { class: 'sub' }, `budget ~${simResult.metrics.budgetTokens} (${simResult.metrics.budgetUtilizationPct}%)`)),
            h('div', { class: 'lab-stat' }, h('span', { class: 'k' }, 'Est. tokens avoided'), h('span', { class: 'v' }, `~${simResult.metrics.estimatedTokensAvoided}`), h('span', { class: 'sub' }, `${simResult.metrics.latencyMs} ms`)),
          ),
          h('strong', null, `${t('ui.lab.explorer.selectedFiles')} (${simResult.selected.length})`),
          h(
            'div',
            { class: 'stack' },
            simResult.selected.map((sItem) =>
              h(
                'div',
                { class: 'lab-mini-card' },
                h(
                  'div',
                  { class: 'lab-mini-head' },
                  h(
                    'button',
                    {
                      type: 'button',
                      class: 'btn small ghost',
                      style: { padding: '0 4px' },
                      onclick: () => openInExplorer(sItem.vpath),
                    },
                    sItem.vpath,
                  ),
                  h(
                    'div',
                    { class: 'actions-row' },
                    layerBadge(sItem.layer),
                    accessBadge(sItem.access),
                    sItem.mandatory ? h('span', { class: 'badge ok' }, 'mandatory') : null,
                    h('span', { class: 'badge' }, `~${sItem.tokensEstimate} tok`),
                  ),
                ),
                h('span', { class: 'hint' }, `${sItem.reasons.join(' · ')}${sItem.excerpted ? ' · excerpted' : ' · full'}`),
                sItem.excerpt ? h('pre', { class: 'lab-excerpt' }, sItem.excerpt) : null,
              ),
            ),
          ),
          simResult.deferred.length
            ? h(
                'div',
                { class: 'stack' },
                h('strong', null, `${t('ui.lab.explorer.deferredFiles')} (${simResult.deferred.length})`),
                h(
                  'div',
                  { class: 'chips' },
                  simResult.deferred.map((d) =>
                    h(
                      'button',
                      {
                        type: 'button',
                        class: 'chip',
                        title: `${d.deferredReason} (~${d.fullTokensEstimate} est. tok)`,
                        onclick: () => openInExplorer(d.vpath),
                      },
                      `${d.vpath} (${d.deferredReason})`,
                    ),
                  ),
                ),
              )
            : null,
        )
      : h('p', { class: 'hint' }, t('ui.lab.explorer.noSimYet'));

    const rightPane = h(
      'section',
      { class: 'panel stack' },
      h('h3', null, t('ui.lab.explorer.simHeading')),
      h(
        'form',
        { class: 'lab-inline-form', onsubmit: runSim },
        taskIn,
        h('div', { class: 'lab-inline-row' }, agentSel, sizeSel, sessSel),
        h('div', { class: 'actions-row' }, h('button', { type: 'submit', class: 'btn primary', disabled: simBusy }, icon('search', 16), t('ui.lab.explorer.runSim'))),
      ),
      simOutput,
    );

    return h(
      'div',
      { class: 'stack' },
      h('div', null, h('h2', null, t('ui.lab.explorer.heading')), h('p', { class: 'hint' }, t('ui.lab.explorer.intro'))),
      h('div', { class: 'lab-explorer' }, leftPane, rightPane),
    );
  }

  // =========================================================================
  // E. PERFORMANCE & DIAGNOSTICS
  // =========================================================================
  function renderDiagnostics() {
    const a = overview.architecture;
    const tel = overview.telemetry;
    const m = overview.memory.layers;
    const warnings = overview.diagnostics.warnings;

    const runDoctor = async () => {
      doctorBusy = true;
      render();
      try {
        doctorResult = await api.doctor();
      } catch (e) {
        toast(e.message, 'error');
      }
      doctorBusy = false;
      render();
    };

    return h(
      'div',
      { class: 'stack' },
      h(
        'section',
        { class: 'panel stack' },
        h('h2', null, t('ui.lab.diag.tokenTitle')),
        h(
          'div',
          { class: 'cols' },
          h(
            'div',
            { class: 'field' },
            h('label', null, t('ui.lab.diag.savingLevel')),
            h(
              'div',
              { class: 'chips' },
              ['off', 'light', 'medium', 'max'].map((lvl) =>
                h(
                  'button',
                  {
                    type: 'button',
                    class: 'chip',
                    'aria-pressed': String(a.savingLevel === lvl),
                    onclick: () => a.savingLevel !== lvl && saveSetting('tokens.savingLevel', lvl),
                  },
                  lvl,
                ),
              ),
            ),
          ),
          h(
            'div',
            { class: 'field' },
            h('label', null, t('ui.lab.diag.contextBudget')),
            h(
              'div',
              { class: 'chips' },
              ['auto', 'compact', 'standard', 'extended'].map((b) =>
                h(
                  'button',
                  {
                    type: 'button',
                    class: 'chip',
                    'aria-pressed': String(a.contextBudget === b),
                    onclick: () => a.contextBudget !== b && saveSetting('tokens.contextBudget', b),
                  },
                  b,
                ),
              ),
            ),
          ),
        ),
        h(
          'label',
          { class: 'check' },
          h('input', {
            type: 'checkbox',
            checked: Boolean(a.globalSkillsOnly),
            onchange: (e) => saveSetting('tokens.globalSkillsOnly', e.target.checked),
          }),
          h('span', null, t('ui.lab.diag.globalSkillsOnly')),
          a.scopedSkillsCount ? h('span', { class: 'badge' }, `${a.scopedSkillsCount} assigned`) : null,
        ),
        h(
          'div',
          { class: 'lab-stat-grid' },
          h('div', { class: 'lab-stat' }, h('span', { class: 'k' }, 'ROM estimate'), h('span', { class: 'v' }, `~${m.ROM.estimatedTokens}`), h('span', { class: 'sub' }, `${m.ROM.files} files · ${fmtBytes(m.ROM.bytes)}`)),
          h('div', { class: 'lab-stat' }, h('span', { class: 'k' }, 'RAM estimate'), h('span', { class: 'v' }, `~${m.RAM.estimatedTokens}`), h('span', { class: 'sub' }, `${m.RAM.sessionsCount} sessions · ${fmtBytes(m.RAM.bytes)}`)),
          h('div', { class: 'lab-stat' }, h('span', { class: 'k' }, 'SSD estimate'), h('span', { class: 'v' }, `~${m.SSD.estimatedTokens}`), h('span', { class: 'sub' }, `${m.SSD.notesCount} notes · ${fmtBytes(m.SSD.bytes)}`)),
          h('div', { class: 'lab-stat' }, h('span', { class: 'k' }, 'Active budget'), h('span', { class: 'v' }, `~${a.budgetPolicy.maxTokens}`), h('span', { class: 'sub' }, `max ${a.budgetPolicy.maxFilesRead} file reads`)),
        ),
        h('p', { class: 'hint' }, t('ui.lab.diag.estimatorNote')),
      ),
      h(
        'section',
        { class: 'panel stack' },
        h('h3', null, t('ui.lab.diag.telemetryTitle')),
        tel.runs
          ? h(
              'div',
              { class: 'stack' },
              h(
                'div',
                { class: 'lab-stat-grid' },
                h('div', { class: 'lab-stat' }, h('span', { class: 'k' }, 'Runs recorded'), h('span', { class: 'v' }, String(tel.runs))),
                h('div', { class: 'lab-stat' }, h('span', { class: 'k' }, 'Avg read ratio'), h('span', { class: 'v' }, `${tel.readRatio}%`), h('span', { class: 'sub' }, `${tel.avgFilesRead} / ${tel.avgFilesDiscovered} files`)),
                h('div', { class: 'lab-stat' }, h('span', { class: 'k' }, 'Est. tokens avoided'), h('span', { class: 'v' }, `~${tel.totalEstimatedTokensAvoided}`)),
                h('div', { class: 'lab-stat' }, h('span', { class: 'k' }, 'Avg latency'), h('span', { class: 'v' }, `${tel.avgLatencyMs} ms`), h('span', { class: 'sub' }, `${tel.memoryHitsTotal} memory hit(s)`)),
              ),
              h(
                'div',
                { class: 'table-wrap' },
                h(
                  'table',
                  { class: 'data' },
                  h('thead', null, h('tr', null, h('th', null, 'Timestamp'), h('th', null, 'Saving'), h('th', null, 'Read / Discovered'), h('th', null, 'Context est. tok'), h('th', null, 'Avoided est. tok'), h('th', null, 'Latency'))),
                  h(
                    'tbody',
                    null,
                    [...tel.history].reverse().map((r) =>
                      h(
                        'tr',
                        null,
                        h('td', null, h('code', null, r.at.slice(0, 19).replace('T', ' '))),
                        h('td', null, r.savingLevel),
                        h('td', null, `${r.filesRead} / ${r.filesDiscovered}`),
                        h('td', null, `~${r.estimatedContextTokens}`),
                        h('td', null, `~${r.estimatedTokensAvoided}`),
                        h('td', null, `${r.latencyMs} ms`),
                      ),
                    ),
                  ),
                ),
              ),
            )
          : h('p', { class: 'hint' }, t('ui.lab.diag.noTelemetry')),
      ),
      h(
        'section',
        { class: 'panel stack' },
        h(
          'div',
          { class: 'lab-mini-head' },
          h('h3', null, t('ui.lab.diag.issuesTitle')),
          h('button', { type: 'button', class: 'btn small', disabled: doctorBusy, onclick: runDoctor }, icon('shield', 15), t('ui.lab.diag.runDoctor')),
        ),
        warnings.length
          ? h(
              'div',
              { class: 'stack' },
              warnings.map((w) =>
                h(
                  'div',
                  { class: `banner ${w.level === 'error' ? 'warn' : w.level === 'warn' ? 'caution' : ''}` },
                  icon(w.level === 'info' ? 'info' : 'warn'),
                  h('div', null, layerBadge(w.layer), ' ', h('code', null, w.file), ' — ', w.message),
                ),
              ),
            )
          : h('div', { class: 'banner ok' }, icon('check'), h('div', null, t('ui.lab.diag.allHealthy'))),
        doctorResult
          ? h(
              'div',
              { class: 'stack' },
              h(
                'div',
                { class: `banner ${doctorResult.ok ? 'ok' : 'warn'}` },
                icon(doctorResult.ok ? 'check' : 'warn'),
                h('div', null, `Doctor checked ${doctorResult.checked.length} catalog item(s) — ${doctorResult.problems.length} finding(s).`),
              ),
              doctorResult.problems.length
                ? h(
                    'div',
                    { class: 'lab-list-scroll' },
                    doctorResult.problems.map((p) => h('div', { class: 'lab-mini-card' }, h('span', { class: `badge ${p.level === 'error' ? 'high' : p.level === 'warn' ? 'medium' : ''}` }, p.level), ' ', p.message)),
                  )
                : null,
            )
          : null,
      ),
    );
  }

  // =========================================================================
  // F. LIVE AGENT MONITOR & QUESTIONS (RAM + SSE + PASSIVE TRANSCRIPTS)
  // =========================================================================
  function renderMonitor() {
    const mon = monitorData ?? { summary: {}, openQuestions: [], sessions: [], agents: [], recentActivity: [] };
    const sum = mon.summary ?? {};

    // Quick status / question composer for testing or manual tracking
    const postSessIn = h('input', { type: 'text', placeholder: 'Session ID (e.g. feat-auth)', value: 'agent-run-1' });
    const postAgentSel = h(
      'select',
      { 'aria-label': 'Agent' },
      h('option', { value: '' }, 'Select agent…'),
      (store.state?.agents ?? []).map((ag) => h('option', { value: ag.name }, ag.name)),
    );
    const postProjIn = h('input', { type: 'text', placeholder: 'Project (e.g. project-a)', value: sum.activeProfile && sum.activeProfile !== 'default' ? sum.activeProfile : '' });
    const postStatusSel = h(
      'select',
      { 'aria-label': 'Status' },
      ['running', 'waiting_question', 'blocked', 'done', 'idle'].map((st) => h('option', { value: st }, st)),
    );
    const postStepIn = h('input', { type: 'text', placeholder: 'Current step or question text…' });
    const postOptsIn = h('input', { type: 'text', placeholder: 'Question options (comma-separated, optional)' });

    const sendStatus = async () => {
      try {
        await api.labMonitorStatus({
          sessionId: postSessIn.value.trim(),
          agent: postAgentSel.value || undefined,
          project: postProjIn.value.trim() || undefined,
          status: postStatusSel.value,
          currentStep: postStepIn.value.trim() || undefined,
        });
        toast('Agent status updated in RAM.');
        postStepIn.value = '';
        await loadAll();
      } catch (e) {
        toast(e.message, 'error');
      }
    };

    const sendQuestion = async () => {
      try {
        await api.labMonitorAsk({
          sessionId: postSessIn.value.trim(),
          agent: postAgentSel.value || undefined,
          project: postProjIn.value.trim() || undefined,
          text: postStepIn.value.trim(),
          options: postOptsIn.value.trim() || undefined,
        });
        toast('Question posted to Agent Monitor.');
        postStepIn.value = '';
        postOptsIn.value = '';
        await loadAll();
      } catch (e) {
        toast(e.message, 'error');
      }
    };

    const openQuestionsSec = h(
      'section',
      { class: 'panel stack' },
      h(
        'div',
        { class: 'lab-mini-head' },
        h('h3', null, t('ui.lab.monitor.questionsTitle')),
        h('span', { class: `badge ${mon.openQuestions.length ? 'medium' : 'ok'}` }, `${mon.openQuestions.length} open`),
      ),
      mon.openQuestions.length
        ? h(
            'div',
            { class: 'stack' },
            mon.openQuestions.map((q) => {
              const ansIn = h('input', { type: 'text', placeholder: t('ui.lab.monitor.answerPlaceholder') });
              const submitAns = async (val) => {
                const text = (val ?? ansIn.value).trim();
                if (!text) return;
                try {
                  await api.labMonitorAnswer({ sessionId: q.sessionId, questionId: q.id, answer: text });
                  toast(`Answer saved to /memory/ram/${q.sessionId}/qa.md`);
                  await loadAll();
                } catch (e) {
                  toast(e.message, 'error');
                }
              };
              return h(
                'div',
                { class: 'lab-question-card' },
                h(
                  'div',
                  { class: 'lab-mini-head' },
                  h(
                    'div',
                    { class: 'actions-row' },
                    q.agent ? h('span', { class: 'badge lab-badge-MODELS' }, `agent:${q.agent}`) : null,
                    q.project ? h('span', { class: 'badge' }, `project:${q.project}`) : null,
                    h('code', null, `${q.sessionId}/${q.id}`),
                  ),
                  h('span', { class: 'hint' }, q.at.slice(0, 19).replace('T', ' ')),
                ),
                h('strong', null, q.text),
                q.options?.length
                  ? h(
                      'div',
                      { class: 'chips' },
                      q.options.map((opt) =>
                        h(
                          'button',
                          {
                            type: 'button',
                            class: 'chip',
                            onclick: () => submitAns(opt),
                          },
                          opt,
                        ),
                      ),
                    )
                  : null,
                h(
                  'form',
                  {
                    class: 'lab-inline-row',
                    onsubmit: (ev) => {
                      ev.preventDefault();
                      submitAns();
                    },
                  },
                  ansIn,
                  h('button', { type: 'submit', class: 'btn small primary' }, icon('check', 14), t('ui.lab.monitor.sendAnswer')),
                  h(
                    'button',
                    {
                      type: 'button',
                      class: 'btn small',
                      onclick: () => copyText(ansIn.value || q.text).then(() => toast('Copied to clipboard.')),
                    },
                    icon('copy', 14),
                    t('ui.lab.monitor.copyAnswer'),
                  ),
                ),
              );
            }),
          )
        : h('p', { class: 'hint' }, t('ui.lab.monitor.noQuestions')),
    );

    const sessionsSec = h(
      'section',
      { class: 'panel stack' },
      h('h3', null, t('ui.lab.monitor.sessionsTitle')),
      mon.sessions.length
        ? h(
            'div',
            { class: 'lab-grid-2' },
            mon.sessions.map((sess) =>
              h(
                'div',
                { class: 'lab-mini-card' },
                h(
                  'div',
                  { class: 'lab-mini-head' },
                  h('strong', null, sess.sessionId),
                  h(
                    'div',
                    { class: 'actions-row' },
                    statusBadge(sess.status),
                    sess.agent ? h('span', { class: 'badge lab-badge-MODELS' }, sess.agent) : null,
                    sess.project ? h('span', { class: 'badge' }, sess.project) : null,
                    sess.model ? h('span', { class: 'badge' }, sess.model) : null,
                  ),
                ),
                sess.task ? h('span', { class: 'hint' }, `Task: ${sess.task}`) : null,
                sess.currentStep ? h('div', null, sess.currentStep) : null,
                sess.progress != null ? h('div', { class: 'lab-progress', title: `${sess.progress}%` }, h('span', { style: { width: `${sess.progress}%` } })) : null,
                sess.events?.length
                  ? h(
                      'ul',
                      { class: 'lab-timeline' },
                      sess.events.slice(-6).reverse().map((ev) => h('li', null, h('code', null, ev.at.slice(11, 19)), h('span', null, `[${ev.kind}] ${ev.text}`))),
                    )
                  : null,
                h(
                  'div',
                  { class: 'actions-row', style: { marginTop: '4px' } },
                  sess.entries?.length
                    ? h('button', { type: 'button', class: 'btn small ghost', onclick: () => openInExplorer(`/memory/ram/${sess.sessionId}/${sess.entries[0].name}`) }, 'Inspect RAM')
                    : null,
                  sess.status !== 'done'
                    ? h(
                        'button',
                        {
                          type: 'button',
                          class: 'btn small ghost',
                          onclick: async () => {
                            await api.labMonitorStatus({ sessionId: sess.sessionId, status: 'done', currentStep: 'Marked done from Lab' });
                            await loadAll();
                          },
                        },
                        'Mark done',
                      )
                    : null,
                ),
              ),
            ),
          )
        : h('p', { class: 'hint' }, t('ui.lab.monitor.noSessions')),
    );

    const rosterSec = h(
      'section',
      { class: 'panel stack' },
      h('div', { class: 'lab-mini-head' }, h('h3', null, t('ui.lab.monitor.rosterTitle')), h('span', { class: 'badge ok' }, `profile: ${sum.activeProfile ?? 'default'} (${sum.modelMode ?? 'multi'})`)),
      h(
        'div',
        { class: 'table-wrap' },
        h(
          'table',
          { class: 'data' },
          h('thead', null, h('tr', null, h('th', null, 'Agent'), h('th', null, 'Status'), h('th', null, 'Current Step'), h('th', null, 'Open Q'), h('th', null, 'Active Models'))),
          h(
            'tbody',
            null,
            mon.agents.map((ag) =>
              h(
                'tr',
                null,
                h('td', null, h('strong', null, ag.name), ag.currentProject ? h('div', { class: 'hint' }, ag.currentProject) : null),
                h('td', null, statusBadge(ag.status)),
                h('td', null, ag.currentStep || h('span', { class: 'hint' }, '—')),
                h('td', null, ag.openQuestions ? h('span', { class: 'badge medium' }, String(ag.openQuestions)) : '0'),
                h(
                  'td',
                  null,
                  h(
                    'div',
                    { class: 'chips' },
                    Object.entries(ag.resolvedModels ?? {}).map(([pid, r]) => h('span', { class: 'badge' }, `${pid}:${r.model ?? 'inherit'}${r.effort ? `/${r.effort}` : ''}`)),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );

    const recentSec = h(
      'section',
      { class: 'panel stack' },
      h('h3', null, t('ui.lab.monitor.recentTitle')),
      mon.recentActivity.length
        ? h(
            'ul',
            { class: 'lab-timeline' },
            mon.recentActivity.slice(0, 12).map((ev) => h('li', null, h('code', null, ev.timestamp.slice(0, 19).replace('T', ' ')), h('span', { class: 'badge' }, ev.kind), h('strong', null, ev.name), h('span', { class: 'hint' }, ev.source))),
          )
        : h('p', { class: 'hint' }, t('ui.lab.monitor.noRecent')),
    );

    const postSec = h(
      'section',
      { class: 'panel stack' },
      h('h3', null, t('ui.lab.monitor.postTitle')),
      h('div', { class: 'lab-inline-row' }, postSessIn, postAgentSel, postProjIn, postStatusSel),
      h('div', { class: 'lab-inline-row' }, postStepIn, postOptsIn),
      h(
        'div',
        { class: 'actions-row' },
        h('button', { type: 'button', class: 'btn small primary', onclick: sendStatus }, t('ui.lab.monitor.postStatusBtn')),
        h('button', { type: 'button', class: 'btn small', onclick: sendQuestion }, t('ui.lab.monitor.postQuestionBtn')),
      ),
      h('div', { class: 'cmd' }, h('code', null, 'npm run memory -- ram status --session my-task --agent implementer --status running --step "Running tests"')),
      h('div', { class: 'cmd' }, h('code', null, 'npm run memory -- ram ask --session my-task --agent planner --question "Use SQLite or JSON?" --options "SQLite,JSON"')),
    );

    const coverageSec = h(
      'section',
      { class: 'panel stack' },
      h('div', { class: 'lab-mini-head' }, h('h3', null, t('ui.lab.monitor.coverageTitle')), h('span', { class: 'badge' }, mon.coverage?.passiveEnabled ? 'Passive logs: ON' : 'Passive logs: OFF')),
      h('p', { class: 'hint' }, t('ui.lab.monitor.coverageNote')),
      h(
        'div',
        { class: 'chips' },
        (mon.coverage?.providers ?? []).map((p) =>
          h(
            'span',
            { class: `badge ${p.passiveActive ? 'ok' : p.enabled ? 'medium' : ''}` },
            `${p.id}: push✓ · passive:${p.passiveActive ? `${p.passiveSource} (${p.eventsFound})` : p.dirExists ? 'off' : 'no logs'}`,
          ),
        ),
      ),
    );

    return h(
      'div',
      { class: 'stack' },
      h('div', null, h('h2', null, t('ui.lab.monitor.heading')), h('p', { class: 'hint' }, t('ui.lab.monitor.intro'))),
      h(
        'div',
        { class: 'lab-stat-grid' },
        h('div', { class: 'lab-stat' }, h('span', { class: 'k' }, 'Active Sessions'), h('span', { class: 'v' }, String(sum.activeSessions ?? 0))),
        h('div', { class: 'lab-stat' }, h('span', { class: 'k' }, 'Running'), h('span', { class: 'v' }, String(sum.runningCount ?? 0))),
        h('div', { class: 'lab-stat' }, h('span', { class: 'k' }, 'Open Questions'), h('span', { class: 'v', style: sum.openQuestionsCount ? { color: 'var(--amber)' } : undefined }, String(sum.openQuestionsCount ?? 0))),
        h('div', { class: 'lab-stat' }, h('span', { class: 'k' }, 'Private / Blocked'), h('span', { class: 'v' }, `${sum.privateSessions ?? 0} / ${sum.blockedCount ?? 0}`)),
      ),
      openQuestionsSec,
      sessionsSec,
      rosterSec,
      coverageSec,
      h('div', { class: 'lab-grid-2' }, recentSec, postSec),
    );
  }

  function render() {
    if (destroyed) return;
    renderSubtabs();
    clear(body);
    if (!overview || !memoryData || !modelsData) {
      body.append(h('p', { class: 'hint' }, busy ? t('ui.lab.loading') : 'Unable to load Lab state.'));
      return;
    }
    if (subtab === 'architecture') body.append(renderArchitecture());
    else if (subtab === 'monitor') body.append(renderMonitor());
    else if (subtab === 'memory') body.append(renderMemory());
    else if (subtab === 'models') body.append(renderModels());
    else if (subtab === 'explorer') body.append(renderExplorer());
    else if (subtab === 'diagnostics') body.append(renderDiagnostics());
  }

  loadAll();
  return {
    el,
    update(st) {
      if (destroyed) return;
      const w = st.state?.watch ?? '';
      if (lastWatch && w !== lastWatch) loadAll();
      lastWatch = w;
    },
    destroy() {
      destroyed = true;
    },
  };
}
