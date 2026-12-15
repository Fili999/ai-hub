// Live guide: docs/guide.md (English) and docs/guide.it.md (Italian) are the templates;
// {{live:name}} sections are populated with the actual hub state.
//   renderGuide(root)                    → GUIDE.md text (identical on every machine, no local host data)
//   renderGuide(root, { machine: true }) → as above, but with THIS computer's state (for the UI)
//   refreshGuide(root)                   → rewrites GUIDE.md and GUIDE.it.md if changed
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson } from './util.mjs';
import { ensureIndex } from './scan.mjs';
import { catsOf } from './search.mjs';
import { checkAll, loadDependencies } from './deps.mjs';
import { machineInfo } from './machine.mjs';
import { hubLanguage } from './i18n.mjs';

export const GUIDE_TEMPLATE_EN = 'docs/guide.md';
export const GUIDE_TEMPLATE_IT = 'docs/guide.it.md';
export const GUIDE_FILE_EN = 'GUIDE.md';
export const GUIDE_FILE_IT = 'GUIDE.it.md';

// Backwards compatibility aliases
export const GUIDE_TEMPLATE = GUIDE_TEMPLATE_EN;
export const GUIDE_FILE = GUIDE_FILE_EN;

const SELF_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ').trim();
const table = (head, rows) => (rows.length ? [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`)].join('\n') : '');
const firstSentence = (s, max = 140) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  const m = /^(.+?[.!?])(\s|$)/.exec(t);
  const out = m ? m[1] : t;
  return out.length > max ? out.slice(0, max - 1) + '…' : out;
};
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

const NPM_NOTES_IT = {
  'setup-hooks': 'Attiva gli hook git: dopo ogni "git pull" il collegamento a Claude si rinnova da solo.',
  test: 'Esegue i test automatici (prima di ogni commit).',
};

const NPM_NOTES_EN = {
  'setup-hooks': 'Enable git hooks: after every "git pull" the link to Claude refreshes automatically.',
  test: 'Run automated tests (before every commit).',
};

function scriptNote(root, name, cmd, lang = 'en') {
  const notes = lang === 'it' ? NPM_NOTES_IT : NPM_NOTES_EN;
  if (notes[name]) return notes[name];
  const m = /node\s+(\S+\.mjs)/.exec(cmd);
  if (!m) return '';
  for (const r of [root, SELF_ROOT]) {
    try {
      const lines = fs.readFileSync(path.join(r, m[1]), 'utf8').split(/\r?\n/);
      const c = lines.find((l, i) => i > 0 && l.startsWith('//'));
      if (c) return c.replace(/^\/\/\s*/, '');
    } catch {
      /* try next root */
    }
  }
  return '';
}

const STRUCTURE_NOTES_IT = {
  'skills/own': 'le tue skill',
  'skills/external': 'skill da GitHub (gestite dall\'installer)',
  'agents/own': 'i tuoi agenti',
  'agents/external': 'agenti da GitHub (gestiti dall\'installer)',
  'registry.json': 'le tue scelte: collegamenti agente→skill, categorie',
  'manifest.lock.json': 'da dove e a quale versione arriva ogni elemento esterno',
  'hub.config.json': 'categorie e sinonimi per la ricerca',
  'dependencies.json': 'programmi da installare su ogni computer',
  'index/skillindex.json': 'catalogo generato (non versionato)',
  scripts: 'i comandi (Node, nessuna dipendenza)',
  ui: 'interfaccia grafica locale',
  templates: 'modelli per nuove skill e agenti',
  docs: 'modello di questa guida',
  tests: 'test automatici',
  'bootstrap.sh': 'avvio su Mac/Linux',
  'bootstrap.cmd': 'avvio su Windows',
  'GUIDE.md': 'questa guida (generata)',
  'GUIDE.it.md': 'questa guida in italiano (generata)',
  'CLAUDE.md': 'regole per Claude Code quando lavora sul repo',
  'README.md': 'panoramica rapida',
};

const STRUCTURE_NOTES_EN = {
  'skills/own': 'your skills',
  'skills/external': 'skills from GitHub (managed by the installer)',
  'agents/own': 'your agents',
  'agents/external': 'agents from GitHub (managed by the installer)',
  'registry.json': 'your choices: agent→skill links, categories',
  'manifest.lock.json': 'where each external item comes from and its version',
  'hub.config.json': 'categories and synonyms for search',
  'dependencies.json': 'programs to install on each computer',
  'index/skillindex.json': 'generated catalog (not versioned)',
  scripts: 'commands (Node, zero dependencies)',
  ui: 'local web interface',
  templates: 'templates for new skills and agents',
  docs: 'source templates of the guide',
  tests: 'automated tests',
  'bootstrap.sh': 'startup on Mac/Linux',
  'bootstrap.cmd': 'startup on Windows',
  'GUIDE.md': 'this guide (generated)',
  'GUIDE.it.md': 'this guide in Italian (generated)',
  'CLAUDE.md': 'rules for Claude Code when working on the repo',
  'README.md': 'quick overview',
};

function structureBlock(root, index, lang = 'en') {
  const count = (dir, kind) => index[kind === 'skill' ? 'skills' : 'agents'].filter((e) => e.path.startsWith(dir + '/')).length;
  const lines = ['```text', 'ai-hub/'];
  const entries = [
    'skills/own', 'skills/external', 'agents/own', 'agents/external', 'registry.json', 'manifest.lock.json', 'hub.config.json', 'dependencies.json',
    'index/skillindex.json', 'scripts', 'ui', 'templates', 'docs', 'tests', 'bootstrap.sh', 'bootstrap.cmd', 'GUIDE.md', 'GUIDE.it.md', 'CLAUDE.md', 'README.md',
  ].filter((p) => fs.existsSync(path.join(root, p)) || p === 'index/skillindex.json' || p === 'GUIDE.md' || p === 'GUIDE.it.md' || p === GUIDE_FILE);
  const w = Math.max(...entries.map((e) => e.length)) + 2;
  const notes = lang === 'it' ? STRUCTURE_NOTES_IT : STRUCTURE_NOTES_EN;
  for (const p of entries) {
    const isDir = fs.existsSync(path.join(root, p)) && fs.statSync(path.join(root, p)).isDirectory();
    let extra = '';
    if (p.startsWith('skills/')) extra = lang === 'it' ? ` — ora ${count(p, 'skill')}` : ` — now ${count(p, 'skill')}`;
    if (p.startsWith('agents/')) extra = lang === 'it' ? ` — ora ${count(p, 'agent')}` : ` — now ${count(p, 'agent')}`;
    lines.push(`  ${(p + (isDir ? '/' : '')).padEnd(w)}${notes[p] ?? ''}${extra}`);
  }
  lines.push('```');
  return lines.join('\n');
}

export const BLOCKS = {
  stats(root, ctx) {
    const isIt = ctx.lang === 'it';
    const s = ctx.index.stats;
    const links = ctx.index.edges.filter((e) => e.type !== 'depends').length;
    if (isIt) {
      const issue = s.errors || s.warnings ? ` Segnalazioni: ${plural(s.errors, 'errore', 'errori')} e ${plural(s.warnings, 'avviso', 'avvisi')}.` : ' Nessuna segnalazione.';
      return `Oggi l'hub contiene **${plural(s.skills, 'skill', 'skill')}** e **${plural(s.agents, 'agente', 'agenti')}**: ${s.own} ${s.own === 1 ? 'è tuo' : 'sono tuoi'}, ${s.external} ${s.external === 1 ? 'arriva' : 'arrivano'} da GitHub. Ci sono ${plural(links, 'collegamento', 'collegamenti')} tra agenti e skill.${issue}`;
    }
    const issue = s.errors || s.warnings ? ` Issues: ${plural(s.errors, 'error', 'errors')} and ${plural(s.warnings, 'warning', 'warnings')}.` : ' No issues reported.';
    return `Today the hub contains **${plural(s.skills, 'skill', 'skills')}** and **${plural(s.agents, 'agent', 'agents')}**: ${s.own} ${s.own === 1 ? 'is yours' : 'are yours'}, ${s.external} ${s.external === 1 ? 'comes' : 'come'} from GitHub. There are ${plural(links, 'link', 'links')} between agents and skills.${issue}`;
  },

  dependencies(root, ctx) {
    const isIt = ctx.lang === 'it';
    const deps = loadDependencies(root, ctx.lang);
    const LV = isIt
      ? { required: 'obbligatorio', recommended: 'consigliato', optional: 'facoltativo' }
      : { required: 'required', recommended: 'recommended', optional: 'optional' };
    const how = (t, p) => (t.install?.[p] ? `${t.install[p].manager} ${t.install[p].package}` : '—');
    const headers = isIt
      ? ['Strumento', 'Livello', 'A cosa serve', 'Windows', 'Mac']
      : ['Tool', 'Level', 'Purpose', 'Windows', 'Mac'];
    const fallback = isIt ? '_Nessuna dipendenza dichiarata._' : '_No dependencies declared._';
    return table(
      headers,
      deps.tools.map((t) => [t.name ?? t.id, LV[t.level] ?? t.level, t.why ?? '', how(t, 'win32'), how(t, 'darwin')]),
    ) || fallback;
  },

  status(root, ctx) {
    const isIt = ctx.lang === 'it';
    if (!ctx.machine) {
      return isIt
        ? '_Lo stato di questo computer dipende dalla macchina, quindi non sta in questo file. Lo vedi nella scheda **Sistema** dell\'interfaccia, oppure con `npm run setup -- --check`._'
        : '_The status of this computer depends on the machine, so it is not stored in this file. You can see it in the **System** tab of the interface, or with `npm run setup -- --check`._';
    }
    const m = machineInfo(root);
    const tools = checkAll(loadDependencies(root, ctx.lang));
    const rows = tools.map((t) => [
      t.name,
      t.ok ? `✔ ${t.version ?? 'ok'}` : `✖ ${t.reason}`,
      isIt ? (t.level === 'required' ? 'obbligatorio' : t.level === 'recommended' ? 'consigliato' : 'facoltativo') : t.level,
    ]);
    const sync = isIt
      ? (m.sync.active ? `attivo (${m.sync.items} elementi${m.sync.syncedAt ? `, ultimo sync ${m.sync.syncedAt.slice(0, 16).replace('T', ' ')}` : ''})` : m.sync.root ? `collegato a un'altra cartella (${m.sync.root})` : 'non ancora eseguito: lancia `npm run sync`')
      : (m.sync.active ? `active (${m.sync.items} items${m.sync.syncedAt ? `, last sync ${m.sync.syncedAt.slice(0, 16).replace('T', ' ')}` : ''})` : m.sync.root ? `linked to another folder (${m.sync.root})` : 'not yet run: run `npm run sync`');
    const headers = isIt ? ['Strumento', 'Stato', 'Livello'] : ['Tool', 'Status', 'Level'];
    const thisComputer = isIt ? `Questo computer: **${m.platformLabel} ${m.arch}**, Node ${m.node}.` : `This computer: **${m.platformLabel} ${m.arch}**, Node ${m.node}.`;
    const linkLabel = isIt ? `Collegamento a Claude Code (\`${m.claudeDir}\`)` : `Link to Claude Code (\`${m.claudeDir}\`)`;
    const instrLabel = isIt
      ? `Istruzione dell'orchestrator in CLAUDE.md: ${m.claudeMdBlock ? 'presente' : 'non presente (`npm run sync -- --claude-md`)'}`
      : `Orchestrator instruction in CLAUDE.md: ${m.claudeMdBlock ? 'present' : 'not present (`npm run sync -- --claude-md`)'}`;
    const pkgManagers = isIt ? 'Gestori di pacchetti' : 'Package managers';
    return [
      thisComputer,
      '',
      table(headers, rows),
      '',
      `- ${linkLabel}: ${sync}`,
      `- ${instrLabel}`,
      `- ${pkgManagers}: ${Object.entries(m.managers).map(([k, v]) => `${k} ${v ? '✔' : '✖'}`).join(', ')}`,
    ].join('\n');
  },

  structure: (root, ctx) => structureBlock(root, ctx.index, ctx.lang),

  commands(root, ctx) {
    const isIt = ctx.lang === 'it';
    const pkg = readJson(path.join(root, 'package.json'), { scripts: {} });
    const rows = Object.entries(pkg.scripts ?? {}).map(([name, cmd]) => [`\`npm run ${name}\``, scriptNote(root, name, cmd, ctx.lang)]);
    const headers = isIt ? ['Comando', 'Cosa fa'] : ['Command', 'What it does'];
    const fallback = isIt ? '_Nessun comando._' : '_No commands._';
    return table(headers, rows) || fallback;
  },

  categories(root, ctx) {
    const isIt = ctx.lang === 'it';
    const cfg = readJson(path.join(root, 'hub.config.json'), { categories: {} });
    const all = [...ctx.index.skills, ...ctx.index.agents];
    const rows = Object.entries(cfg.categories ?? {}).map(([id, c]) => [`\`${id}\``, c.label ?? id, String(all.filter((e) => catsOf(e).includes(id)).length)]);
    const headers = isIt ? ['Id', 'Nome', 'Elementi'] : ['Id', 'Name', 'Items'];
    const fallback = isIt ? '_Nessuna categoria._' : '_No categories._';
    return table(headers, rows) || fallback;
  },

  own(root, ctx) {
    const isIt = ctx.lang === 'it';
    const own = [...ctx.index.skills, ...ctx.index.agents].filter((e) => e.origin === 'own');
    if (!own.length) return isIt ? '_Ancora nessuna: parti da `templates/`._' : '_None yet: start from `templates/`._';
    return own.map((e) => {
      const kind = isIt ? (e.kind === 'agent' ? 'Agente' : 'Skill') : (e.kind === 'agent' ? 'Agent' : 'Skill');
      return `- **${kind} \`${e.name}\`** — ${firstSentence(e.description)}`;
    }).join('\n');
  },

  external(root, ctx) {
    const isIt = ctx.lang === 'it';
    const ext = [...ctx.index.skills, ...ctx.index.agents].filter((e) => e.origin === 'external');
    if (!ext.length) return isIt ? '_Nessuno ancora. Incolla un link GitHub nella scheda **Installa** o usa `npm run add -- <link>`._' : '_None yet. Paste a GitHub link in the **Install** tab or use `npm run add -- <link>`._';
    const headers = isIt ? ['Elemento', 'Da dove', 'Versione', 'Rischio', 'Assegnato a'] : ['Item', 'Source', 'Version', 'Risk', 'Assigned to'];
    return table(
      headers,
      ext.map((e) => [
        `${isIt ? (e.kind === 'agent' ? 'agente' : 'skill') : (e.kind === 'agent' ? 'agent' : 'skill')} \`${e.name}\``,
        e.source?.repo ?? e.source?.url ?? '—',
        e.source?.commit ? String(e.source.commit).slice(0, 7) : e.source?.ref ?? '—',
        e.risk,
        e.assignedTo.length ? e.assignedTo.join(', ') : (isIt ? 'generica' : 'global'),
      ]),
    );
  },

  links(root, ctx) {
    const isIt = ctx.lang === 'it';
    const rows = ctx.index.edges.filter((e) => e.type !== 'depends');
    if (!rows.length) return isIt ? '_Nessun collegamento: nessun agente usa ancora skill dell\'hub._' : '_No links: no agent uses hub skills yet._';
    return rows.map((e) => {
      const reason = isIt
        ? (e.type === 'declared' ? 'scritto nel file dell\'agente' : 'scelto in registry.json')
        : (e.type === 'declared' ? 'written in agent file' : 'selected in registry.json');
      return `- \`${e.from}\` → \`${e.to}\` (${reason})`;
    }).join('\n');
  },

  warnings(root, ctx) {
    const isIt = ctx.lang === 'it';
    const w = ctx.index.warnings.filter((x) => x.level !== 'info');
    if (!w.length) return isIt ? '✔ Nessuna segnalazione.' : '✔ No issues reported.';
    return w.map((x) => `- ${x.level === 'error' ? '✖' : '⚠'} ${x.message}`).join('\n');
  },
};

export const BLOCK_NAMES = Object.keys(BLOCKS);

export function guideTemplatePath(root, lang = 'en') {
  const primary = lang === 'it' ? GUIDE_TEMPLATE_IT : GUIDE_TEMPLATE_EN;
  const fallbacks = lang === 'it' ? [GUIDE_TEMPLATE_IT, 'docs/it/guide.md', GUIDE_TEMPLATE_EN] : [GUIDE_TEMPLATE_EN];
  for (const rel of fallbacks) {
    const found = [root, SELF_ROOT].map((r) => path.join(r, rel)).find((f) => fs.existsSync(f));
    if (found) return found;
  }
  return null;
}

export function guideFilePath(root, lang = 'en') {
  return path.join(root, lang === 'it' ? GUIDE_FILE_IT : GUIDE_FILE_EN);
}

export function renderGuide(root, { machine = false, lang = undefined } = {}) {
  const l = lang ?? hubLanguage(root);
  const tplPath = guideTemplatePath(root, l);
  if (!tplPath) return l === 'it' ? `# Guida\n\nManca il modello della guida.\n` : `# Guide\n\nMissing guide template.\n`;
  const ctx = { index: ensureIndex(root), machine, lang: l };
  const body = fs
    .readFileSync(tplPath, 'utf8')
    .replace(/<!--[\s\S]*?-->\s*/, '') // template preamble comment
    .replace(/\{\{live:([a-z-]+)\}\}/g, (_, name) => {
      const fn = BLOCKS[name];
      if (!fn) return l === 'it' ? `_(sezione sconosciuta: ${name})_` : `_(unknown section: ${name})_`;
      try {
        return fn(root, ctx);
      } catch (e) {
        return l === 'it' ? `_(non riesco a leggere questa sezione: ${e.message})_` : `_(cannot read this section: ${e.message})_`;
      }
    });
  const tplRel = l === 'it' ? GUIDE_TEMPLATE_IT : GUIDE_TEMPLATE_EN;
  const header = machine
    ? ''
    : (l === 'it'
      ? `<!-- File generato da ${tplRel} con "npm run guide": non modificarlo a mano. -->\n`
      : `<!-- File generated from ${tplRel} with "npm run guide": do not edit by hand. -->\n`);
  return header + body.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

export function refreshGuide(root, { lang = null } = {}) {
  const langs = lang ? [lang] : ['en', 'it'];
  let anyChanged = false;
  const files = [];
  for (const l of langs) {
    const file = guideFilePath(root, l);
    const text = renderGuide(root, { lang: l });
    let prev = null;
    try {
      prev = fs.readFileSync(file, 'utf8');
    } catch {
      /* first run */
    }
    if (prev !== text) {
      fs.writeFileSync(file, text);
      anyChanged = true;
    }
    files.push(file);
  }
  return { changed: anyChanged, files, file: files[0] };
}

/** Like refreshGuide, but never throws (guide generation is non-blocking). */
export function refreshGuideSafe(root, opts = {}) {
  try {
    return refreshGuide(root, opts);
  } catch (e) {
    return { changed: false, error: e.message };
  }
}
