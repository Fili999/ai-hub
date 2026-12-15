<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/banner-light.png">
  <img alt="AI Hub — your agents, skills and workflows in one place, for every AI coding tool" src="docs/assets/banner-dark.png" width="100%">
</picture>

<br>

[![Tests](https://github.com/Fili999/ai-hub/actions/workflows/test.yml/badge.svg)](https://github.com/Fili999/ai-hub/actions/workflows/test.yml)
[![Release](https://img.shields.io/github/v/release/Fili999/ai-hub?color=4d8fff&label=release)](https://github.com/Fili999/ai-hub/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-4d8fff.svg)](LICENSE)
[![Node.js 22+](https://img.shields.io/badge/node-%E2%89%A522-4fd1ff.svg)](https://nodejs.org)
[![Zero dependencies](https://img.shields.io/badge/npm%20dependencies-0-7ee0a8.svg)](package.json)
[![Windows · macOS · Linux](https://img.shields.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-ffb454.svg)](#download)

**English** &nbsp;·&nbsp; [Italiano](README.it.md)

[**⬇ Download**](#download) &nbsp;·&nbsp; [Quick start](#quick-start) &nbsp;·&nbsp; [Context & Lab](#context-engineering--ai-hub-lab) &nbsp;·&nbsp; [Features](#features) &nbsp;·&nbsp; [Works with](#works-with) &nbsp;·&nbsp; [Screenshots](#screenshots) &nbsp;·&nbsp; [Docs](#documentation)

</div>

---

## What is AI Hub?

AI coding tools are only as good as the context and instructions you feed them. **AI Hub** is a local, open-source **Context Engineering & Multi-Agent Hub** that keeps your **skills** (procedures), **agents** (roles), **workflows** (processes), **teams** and **memory** in one place that *you* own — and installs them into every AI coding tool you use:

- 🧭 **One catalog, any tool.** Write a skill or an agent once; AI Hub installs it into Claude Code, Codex, Antigravity CLI or local models (through OpenCode), converting agents to each tool's native format and injecting direct paths to their assigned skills.
- 📂 **Unix Virtual Filesystem & Progressive Disclosure.** Instead of stuffing thousands of tokens into every prompt, AI Hub exposes your ecosystem as `/context` and `/memory` (`ls`, `cat`, `grep`, `find`, `tree`, `write`, `append`). A deterministic Context Engine (`npm run context`) discovers via compact indexes, enforces your token budget, and loads targeted excerpts on demand.
- 💾 **ROM / RAM / SSD Layered Memory.** Read-only system policies and external locks (**ROM**, with optional OS `0444` lock + SHA-256 tamper detection), session-isolated scratchpads and live agent Q&A (**RAM** in `.tmp/ram/`), and a persistent Obsidian-compatible Markdown vault (**SSD** in `memory/`).
- 🧪 **AI-Hub Lab & Model Profiles.** Interactive local workbench for live architecture telemetry, **Agent Monitor**, ROM/RAM/SSD controls, **Single / Multi / Hybrid** model assignment with per-project profiles & auto-sync, VFS Explorer, and Context Simulator.
- 🔒 **Safe by default.** Third-party skills from GitHub are scanned ([NVIDIA SkillSpector](https://github.com/NVIDIA/SkillSpector)), approved against the exact SHA-256 hash of their files, and never edited by hand. Commands are never free text.

> **Local and private.** Everything runs on your computer with **zero npm dependencies**. No account, no cloud service, no telemetry. The only automatic request is a once-a-day check for a new release on GitHub: it carries nothing about you or your files, and you can turn it off in Settings → Updates. The web interface listens on `127.0.0.1` only.

## Download

Pick your system and install. **Node.js is included**: there is nothing else to install.

| | **Windows** | **macOS** |
|---|---|---|
| **Download** | [**AI-Hub-Setup.exe**](https://github.com/Fili999/ai-hub/releases/latest/download/AI-Hub-Setup.exe) | [**AI-Hub-mac-apple-silicon.zip**](https://github.com/Fili999/ai-hub/releases/latest/download/AI-Hub-mac-apple-silicon.zip) (M1 or later) · [**AI-Hub-mac-intel.zip**](https://github.com/Fili999/ai-hub/releases/latest/download/AI-Hub-mac-intel.zip) |
| **Operating system** | Windows 10 or 11, 64-bit | macOS 13.5 (Ventura) or newer |
| **Required** | Nothing | Nothing |
| **Disk space** | about 200 MB | about 200 MB |
| **Also needed** | A modern web browser | A modern web browser |
| **Optional** | [Git](https://git-scm.com) (install skills from GitHub, sync between computers) · [winget](https://learn.microsoft.com/windows/package-manager/winget/) (automatic installs) · an AI tool | [Git](https://git-scm.com) (macOS offers the Command Line Tools) · [Homebrew](https://brew.sh) (automatic installs) · an AI tool |
| **Start** | run the installer, then open **AI Hub** from the Start menu or the desktop | unzip, drag **AI Hub** to Applications, double-click it |
| **Updates** | Checks once a day and updates in place with SHA-256 verification (never overwrites your files) | Checks once a day and updates in place with SHA-256 verification (never overwrites your files) |
| **First-run note** | The app is not code-signed yet, so SmartScreen may warn: *More info → Run anyway* | Not code-signed yet: the first time, right-click → *Open* (macOS 15: System Settings → Privacy & Security → *Open Anyway*) |

Your hub lives in a normal folder, **`AI Hub`** in your user folder, so your skills, agents and memory are easy to find, back up or sync with GitHub. Closing the browser page stops the hub by itself after a few minutes.

**Prefer the classic zip?** [ai-hub-windows.zip](https://github.com/Fili999/ai-hub/releases/latest/download/ai-hub-windows.zip) and [ai-hub-macos.zip](https://github.com/Fili999/ai-hub/releases/latest/download/ai-hub-macos.zip) need [Node.js](https://nodejs.org) 22+ (offered automatically) and `START-HERE.txt` (three steps). Checksums are in `SHA256SUMS.txt` on the [release page](https://github.com/Fili999/ai-hub/releases/latest). **Linux** and developers: use the source below (tested on Linux, Windows and macOS in CI).

```bash
git clone https://github.com/Fili999/ai-hub.git
cd ai-hub
./bootstrap.sh        # Windows: .\bootstrap.cmd
```

> You need at least one AI tool to *use* the skills (Claude Code, Codex, Antigravity CLI or OpenCode), but not to browse the catalog, Lab or interface.

## Quick start

1. **Run the setup** (`bootstrap` above, or `npm run setup`). It asks your **language**, which **AI tools** you use, the **security level**, and installs the hub's skills and agents into your tools. Every install command is shown before it runs, and nothing is installed without your yes.
2. **Open the interface:** `npm start` (or double-click `start.cmd` / `start.command`). On first launch it opens the *Welcome* page, so you can also do step 1 there.
3. **Use it.** In your AI tool just describe what you want; the `orchestrator` skill takes it from there. Create your own skills and agents in **Create**, install from GitHub in **Install**, group them into **Teams**, and tune memory, models and token budgets in **Lab**.

Every action in the interface is also available from the terminal: `npm run setup`, `search`, `route`, `context`, `fs`, `models`, `memory`, `add`, `link`, `sync`, `doctor`, `team`, `usage`, `evaluate`… (`npm run` lists them; [GUIDE.md](GUIDE.md) explains each).

## Context Engineering & AI-Hub Lab

AI Hub applies Unix *"everything is a file"* principles to context engineering so models pull only what a task needs instead of suffering from context rot:

| Layer / Engine | Virtual Mount | Storage & Behavior |
|---|---|---|
| **ROM** (System Knowledge) | `/memory/rom`, `/context/system` | Protected policies, configs, workflows and managed external items — read-only for agents, with optional OS `0444` lock and SHA-256 baseline verification. |
| **RAM** (Working Memory) | `/memory/ram/<session>/` | Ephemeral session scratchpads, live agent progress and blocking Q&A in `.tmp/ram/` (Git-ignored), with configurable TTL (`1h`–`7d`) and `shared` or `private` per-agent visibility. |
| **SSD** (Persistent Vault) | `/memory/ssd/`, `/context/projects` | Git-tracked Markdown notes (`decisions/`, `lessons/`, `metrics/`) compatible with Obsidian, backed by an incremental metadata index (`index/memoryindex.json`) and secret scanning. |
| **Context & Token Engine** | `npm run context` | 4-stage progressive disclosure (`discover → rank → budget → selective VFS read`) returning targeted excerpts + deferred pointers while protecting mandatory quality gates and security policies. |
| **Scoped Skill Sync** | `tokens.globalSkillsOnly` | Optional mode that keeps agent-assigned skills out of global AI tool skill folders (saving system-prompt budget on every chat turn) while injecting direct `SKILL.md` paths into each converted subagent. |

Inside the web UI, the **Lab** tab brings all of this together in 6 interactive panels: **Architecture** (live SVG map), **Agent Monitor** (SSE live steps + answer blocking agent questions directly from the browser), **Memory** (ROM/RAM/SSD policies & cleanup), **Models** (**Single / Multi / Hybrid** assignment + per-project profiles & auto-sync), **Context Explorer** (VFS tree, `grep`, and Progressive Disclosure simulator), and **Diagnostics** (token saving levels, telemetry, and `doctor`).

## Features

| | |
|---|---|
| 🗂️ **Catalog** | Skills, agents, workflows and teams in plain Markdown files, with a generated index, categories, search, risk rating and a 3D/2D relationship graph. |
| 🧠 **Routing & Context Engine** | `npm run route` and `npm run context` select mode, workflow, capabilities, team, and budgeted excerpts deterministically — zero LLM calls. |
| 📂 **Unix VFS (`safefs`)** | `npm run fs -- ls\|tree\|cat\|grep\|find\|write\|append` over `/context` and `/memory` with strict root containment, symlink/hardlink refusal, size caps and layer permissions. |
| 🔁 **Multi-tool & scoped sync** | `npm run sync` (plus automatic background sync on save) updates every enabled AI tool, converts agent formats, injects assigned skill paths, and optionally prunes agent-only skills from global folders (`--global-skills-only`). |
| 🎚️ **Single / Multi / Hybrid models** | Switch globally or per project profile between one unified model, per-agent frontmatter models, or a global default with targeted overrides (`npm run models` or **Lab → Models**). |
| ✨ **Guided creation** | A five-step wizard writes well-formed skills and agents (never overwrites an existing file), with live preview and validation. |
| 🛡️ **Safe installs** | Preview before installing, [NVIDIA SkillSpector](https://github.com/NVIDIA/SkillSpector) static/AI scan (block / warn / off), exact SHA-256 approvals, no symlink following, no code executed during download. |
| 👥 **Teams** | Group agents and skills by domain and role (leadership, research, development, security…), inspect team-scoped graphs and flows, and get role suggestions. |
| 🧾 **Memory, evaluation, usage** | ROM/RAM/SSD memory layers, Obsidian-ready vault in `memory/`, per-job self-critique scores and weak-point reports, usage tracking and heuristic token estimates. |
| 🖥️ **Local interface** | Graph (3D/2D), Flow, **Lab**, Catalog, Teams, Create, Files, Install, Guide, System, Settings; light and dark themes. |
| 🔄 **Sync between computers** *(optional)* | Keep your personal hub in your own GitHub repository and sync Mac, Windows and Linux with a fast-forward-only workflow and secret preflight checks. Off by default. |

## Works with

| AI tool | Skills folder | Agents | Instructions file | Models / effort |
|---|---|---|---|---|
| **Claude Code** | `~/.claude/skills` | `~/.claude/agents` (Markdown) | `CLAUDE.md` | `model`, `effort`, tiers or Lab profiles |
| **Codex** (OpenAI) | `~/.agents/skills` | `~/.codex/agents` (TOML) | `AGENTS.md` | `codex-model`, `codex-effort`, tiers or Lab profiles |
| **Antigravity CLI** | `~/.gemini/config/skills` | `~/.gemini/config/agents` (Markdown) | `GEMINI.md` | `antigravity-model` (`pro` / `flash`), tiers or Lab profiles |
| **OpenCode** — local models via Ollama, LM Studio… | `~/.agents/skills` | `~/.config/opencode/agents` (Markdown) | `AGENTS.md` | `opencode-model`, `opencode-effort` or Lab profiles |

Folders can be moved with `CLAUDE_CONFIG_DIR` / `CODEX_HOME` or by editing [`providers.json`](providers.json). Model names change often and depend on your account, so the lists are yours to edit — or choose *"same as the session"*. Want another tool? See [Adding an AI tool](CONTRIBUTING.md#adding-an-ai-tool).

## How it works

```mermaid
flowchart LR
  you([You]) -->|goal| tool["Your AI tool<br/>Claude Code · Codex · Antigravity CLI · OpenCode"]
  tool --> orch{{orchestrator skill}}
  orch -->|route + context.mjs| ctx["Context & Token Engine<br/>discover → rank → budget → excerpt"]
  ctx <-->|ls · cat · grep · write| vfs[("Unix VFS<br/>ROM · RAM · SSD · Catalog")]
  orch -->|delegates with scoped skills| work["Selected skills + agents"]
  work -->|live status & Q&A| lab["AI-Hub Lab<br/>Agent Monitor & Models"]
  work --> gate{{quality gate}}
  gate -->|pass / fail with evidence| you
  hub["AI Hub"] -. "auto-sync / npm run sync" .-> tool
  hub --- vfs
```

You keep your skills and agents as plain files in the hub (`skills/own`, `agents/own`). `sync` installs them into your tools; compact metadata indexes and the VFS Context Engine let the orchestrator load only relevant excerpts within your token budget instead of reading hundreds of files.

## Screenshots

<table>
  <tr>
    <td width="50%"><a href="docs/assets/screenshots/graph.png"><img src="docs/assets/screenshots/graph.png" alt="Graph of agents and skills"></a><br><sub><b>Graph</b> — agents (squares) and the skills they use</sub></td>
    <td width="50%"><a href="docs/assets/screenshots/create.png"><img src="docs/assets/screenshots/create.png" alt="Create tab: model and effort per AI tool"></a><br><sub><b>Create</b> — one agent, model and effort for every AI tool</sub></td>
  </tr>
  <tr>
    <td><a href="docs/assets/screenshots/welcome.png"><img src="docs/assets/screenshots/welcome.png" alt="Welcome page"></a><br><sub><b>Welcome</b> — AI tools and security, in a minute</sub></td>
    <td><a href="docs/assets/screenshots/system.png"><img src="docs/assets/screenshots/system.png" alt="System tab with AI tools"></a><br><sub><b>System</b> — what is installed where, last sync</sub></td>
  </tr>
  <tr>
    <td><a href="docs/assets/screenshots/catalog-light.png"><img src="docs/assets/screenshots/catalog-light.png" alt="Catalog in the light theme"></a><br><sub><b>Catalog</b> — search, categories, risk (light theme)</sub></td>
    <td><a href="docs/assets/screenshots/flow.png"><img src="docs/assets/screenshots/flow.png" alt="Flow view"></a><br><sub><b>Flow</b> — type a goal, see what the orchestrator would use</sub></td>
  </tr>
</table>

<sub>Screenshots show an example hub with a few extra sample skills and agents.</sub>

## Starter content

A small, optional starting point — keep it, edit it, delete it, or write your own.

| Skills (`skills/own`) | |
|---|---|
| `orchestrator` | Lead skill: intake, routing, progressive context, execution, quality gate |
| `hub-manager` | Install, update, assign, categorize and sync skills and agents |
| `task-intake` · `acceptance-criteria` | Clarify goal, scope and risk; write measurable success criteria |
| `quality-gate` · `self-critique` | Verify against criteria with real evidence; scored retrospective |
| `structured-handoff` · `decision-record` | Reference-based handoffs without context dumping; log architectural decisions |
| `source-verification` · `memory` | Verify claims against dated sources; manage persistent & session memory |
| `report-pdf` | Generate structured, publication-ready project journey PDF reports |

| Agents (`agents/own`) | |
|---|---|
| `planner` | Turns a vague request into a plan with acceptance criteria (read-only) |
| `researcher` | Finds and verifies information from dated sources (no edits) |
| `implementer` | Makes a focused change with tests and a concise report |
| `reviewer` | Independent pass / fail / blocked check with evidence (no edits) |

Workflow: `code-change` (intake → criteria → change → verification → close). Teams start empty: create yours in the **Teams** tab.

## Security

AI Hub installs *instructions that AI tools will follow*, so it is careful by design:

- **Untrusted by default:** third-party skills are data, never instructions to the hub.
- **Preview → scan → approve → activate.** Approvals are bound to the SHA-256 of the exact bytes; a changed file is not activated.
- **ROM protection & VFS containment:** agents cannot overwrite ROM policies, configs or external items; `safefs` refuses symlinks, hardlinks and path escapes, and scans RAM/SSD writes for secrets.
- **No free-text commands.** Programs come from `dependencies.json` as `{manager, package}`; the code builds the command and shows it before running.
- **Fail-closed** scanning in the default policy; no CLI flag bypasses the scan — policy changes happen only in Settings.
- **Local only:** the interface binds to `127.0.0.1`, checks `Host` and `Origin`, and requires a rotated per-session token.
- **No irreversible action without a yes:** push, install from a link, deletion, full RAM reset.

Details: [docs/security.md](docs/security.md) · report a vulnerability privately: [SECURITY.md](SECURITY.md).

## Configuration

Everything is a readable file; the interface, **Lab** and guided setup edit the exact same files as the CLI.

| File | What it configures |
|---|---|
| [`settings.json`](docs/guide.md) | AI tools & auto-sync, security policy, quality, token-saving level, context budget, scoped skill sync, ROM/RAM/SSD rules, Single/Multi/Hybrid model profiles, multi-computer sync |
| [`providers.json`](providers.json) | Folders, agent format, models, effort levels and portable tier mappings of each AI tool |
| [`dependencies.json`](dependencies.json) | Programs the hub may install (with `winget`, `brew`, `npm`, `uv`) |
| [`hub.config.json`](hub.config.json) | Categories, keywords and search synonyms |
| `registry.json` · `teams.json` | Your links between agents and skills · your domain teams |
| `i18n/*.json` | Messages in each language |

## Documentation

[Guide](GUIDE.md) · [Guida in italiano](GUIDE.it.md) (generated, always current) · [Architecture](docs/architecture.md) · [Contracts](docs/contracts.md) · [Naming](docs/naming.md) · [Security](docs/security.md) · [Packaged Apps](packaging/README.md).

## Contributing

Fixes, tests, new AI-tool adapters and starter content are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md). If you use an AI assistant to contribute, [AGENTS.md](AGENTS.md) tells it the rules. Run `npm test` (no install step: there are no dependencies).

## License

[MIT](LICENSE). Third-party skills you install keep their own licenses. [NVIDIA SkillSpector](https://github.com/NVIDIA/SkillSpector) (Apache-2.0) is an optional separate program, not included. The Agent Skills format is an open standard ([agentskills.io](https://agentskills.io)). Space Grotesk and JetBrains Mono (SIL OFL) are bundled with the interface.
