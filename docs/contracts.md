# Contracts for Skills, Agents, Workflows, and Handoffs

This document describes fields **actually read by code** (`scripts/lib/scan.mjs`) and, separately, those that are **planned**. A planned field is currently ignored: do not rely on it as if it were functional.

## Skills — `SKILL.md` (Implemented)

YAML frontmatter (flat-key subset parsed by `scripts/lib/frontmatter.mjs`):

| Field | Required | Meaning |
|---|---|---|
| `name` | Recommended (default: directory name) | Technical identifier; must match directory |
| `description` | **Yes** | What it does and when to use it. Without it, the skill is never auto-selected |
| `categories` | No | Categories from `hub.config.json`; inferred if missing |
| `capabilities` | No | General capabilities provided, kebab-case id (e.g., `codebase-navigation`). Indexed and weighted like name in search |
| `allowed-tools` | No | Allowed tools while skill is active |
| `requires-commands` | No | Required command-line binaries (checked in PATH, never executed) |
| `requires-mcp` | No | Required MCP connectors |
| `depends` | No | Other skills or agents it depends on |
| `conflicts` | No | Incompatible elements |
| `model`, `effort` | No | Model and effort hints (parsed and displayed; not strictly enforced) |

Template: `templates/skill/SKILL.md`. The body describes when to use it, procedure, expected output, and user confirmation checkpoints.

## Agents — `agents/**/<name>.md` (Implemented)

| Field | Required | Meaning |
|---|---|---|
| `name` | **Yes** | Technical identifier |
| `description` | **Yes** | When to delegate to this agent |
| `tools` | No | Allowed tools (fewer tools = safer) |
| `model`, `effort` | No | Model and effort guidance |
| `skills` | No | Skills declared by agent (others linked in `registry.json`) |
| `categories`, `capabilities`, `requires-*`, `depends`, `conflicts` | No | Same as for skills |

Template: `templates/agent.md`. The body describes the role, operating procedure, and constraints.

## Claude Code Native Fields

The hub passes these through without parsing (sync links the files as they are). Defined in `scripts/lib/schema.mjs`:
- Skills: `allowed-tools`, `license`, `metadata`, `version`, `argument-hint`, `disable-model-invocation`, `user-invocable`, `context`, `agent`, `hooks`, `paths`, `when_to_use`;
- Agents: `tools`, `disallowedTools`, `skills`, `permissionMode`, `hooks`, `color`, `mcpServers`, `memory`, `maxTurns`, `background`, `isolation`, `initialPrompt`.

If Claude Code introduces a new native field, simply append it to that list.

## Validation (`npm run inventory`, `npm run doctor`)

| Check | Level | Target Items |
|---|---|---|
| Unreadable frontmatter | error | all |
| Duplicate names | error | all |
| Missing description (skills and agents) or formatted as list | warn | all |
| Name differs from directory name | warn | skills |
| Typo in known field (e.g. `requires-comands` → `requires-commands`) | warn | `own` only |
| Unknown field (neither hub nor Claude Code) | info | `own` only |
| Name not in kebab-case | info | `own` only |
| Capability not in kebab-case | warn | all |
| Non-existent skill, dependency, or link; conflicting elements; cyclic dependencies | warn | all |
| Missing system commands, risk flags, external integrity issues, `settings.json` | various | all |

New validation rules never produce breaking errors: working files continue working. Third-party items are not penalized for fields and naming choices made by upstream authors.

## Workflows — `workflows/<name>.md` (Implemented)

Read strictly by the hub (`scan.mjs`, `route.mjs`), not by Claude Code:

| Field | Required | Meaning |
|---|---|---|
| `name`, `description` | **Yes** | Name and when to use it: text used by `route.mjs` for discovery |
| `capabilities` | No | Required capabilities; for each, `route.mjs` selects the skill (own, then approved external, then review-pending; never hash-mismatched) |
| `optional-capabilities` | No | Helpful but non-essential capabilities (e.g., `codebase-navigation`) |
| `sizes` | No | Applicable sizes: `small`, `medium`, `large` (a small task never triggers a workflow) |
| `categories` | No | Same as for skills |

The body details when to use it and when not to, phases with **exit artifacts**, permitted delegations, and failure recovery. `doctor` reports missing required capabilities (warning), missing optional capabilities (info), invalid size values, and misspelled fields.

## Handoff Between Agents (`structured-handoff` skill; format not enforced by code)

Every handover between agents or phases contains:

1. Task or workflow and overall goal;
2. Files and sources read;
3. Actions executed;
4. Produced artifacts (file paths, not full dumps);
5. Verification checks and outcomes;
6. Open issues and unverified assumptions (separated from facts);
7. Next proposed action.

Prefer artifact paths over dumping file contents or histories: saves tokens and minimizes errors.

## Logical Filesystem (Unix VFS), Memory Layers & Model Policy (Implemented)

### Virtual Namespaces (`scripts/lib/vfs.mjs`, `npm run fs`)

All operations (`ls`, `cat`, `grep`, `find`, `write`, `append`, `tree`) operate on normalized POSIX virtual paths rooted at `/`, mapped directly onto existing hub files without duplication:

| Virtual Path | Backing Store | Layer | Default Agent Access |
|---|---|---|---|
| `/memory/rom/policies/*` | `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `SECURITY.md`, `docs/{architecture,contracts,security,naming}.md` | `ROM` (`locked`) | `ro` |
| `/memory/rom/config/*` | `providers.json`, `dependencies.json`, `hub.config.json`, `registry.json`, `manifest.lock.json`, `settings.json`, `teams.json` | `ROM` (`config`) | `ro` |
| `/memory/rom/{workflows,templates}` | `workflows/`, `templates/` | `ROM` (`locked`) | `ro` |
| `/memory/ram/<session>/<file>` | `.tmp/ram/<session>/<file>` (Git-ignored) | `RAM` | `rw` (when `memory.ramEnabled`) |
| `/memory/ssd/<folder>/<note>.md` | `memory/{decisions,lessons,metrics}/*.md` | `SSD` | `rw` / `append-only` / `ro` (per `memory.mode` & `memory.ssdWritePolicy`) |
| `/context/system` | Alias to `/memory/rom` | `ROM` | `ro` |
| `/context/{skills,agents,workflows}` | `skills/`, `agents/`, `workflows/` (`external/` classified as `ROM` managed-external) | `SSD` / `ROM` | `ro` |
| `/context/memory` | Alias to `/memory` | `ROM`/`RAM`/`SSD` | per layer |
| `/context/projects/<project>` | Virtual grouping of SSD notes by `project` | `SSD` | `ro` |
| `/context/tools` | `providers.json`, `dependencies.json`, virtual `runtime-summary.json` | `ROM` | `ro` |

### Model Assignment Configuration (`settings.json` → `models`)

Stored additively inside `settings.json` (backwards-compatible: missing `models` defaults to `mode: "multi"` with no overrides):

- `models.mode`: `"single"` | `"multi"` | `"hybrid"`
- `models.activeProfile`: `"default"` or a project profile id in `models.projects`
- `models.default`: optional global default (`model`, `effort`, `model-tier`, `effort-tier`, `tools.<provider>.{model,effort}`)
- `models.agents.<name>`: optional per-agent override (same fields, or `{ "inherit": true }`)
- `models.projects.<projectId>`: optional per-project profile (`{ label?, mode, default, agents }`) enabling distinct model policies per project (Project A, Project B, …) with instant switching and auto-sync (`providers.autoSync`)

Resolution happens through `providers.json` adapters during `npm run sync` (or automatic sync when `providers.autoSync` is enabled) via `scripts/lib/model-config.mjs` + `scripts/lib/providers.mjs` without editing agent `.md` definitions.

### Live Agent Monitor & Questions (RAM `_meta.json` & `qa.md`)

RAM session metadata (`.tmp/ram/<sessionId>/_meta.json`, Git-ignored) records `{ project, agent, ownerAgent, visibility: "shared"|"private", allowedAgents[], status: "idle"|"running"|"waiting_question"|"blocked"|"done", currentStep, progress, model, events[], questions[] }`. Private sessions are accessible only to `user`, `ownerAgent`, and `allowedAgents` across RAM and VFS operations (`ls`, `cat`, `grep`, `find`, `write`, `append`, `tree`). Open questions and user answers are mirrored to `/memory/ram/<sessionId>/qa.md` and streamed to the Lab **Agent Monitor** via SSE (`scripts/lib/monitor.mjs`), alongside metadata-only passive local session readers for supported tools (Claude Code, Codex, OpenCode, Antigravity) and an explicit per-tool `coverage` matrix. All fields are secret-scanned before writing.

### Context Engine Metrics & Incremental SSD Index (`scripts/lib/context.mjs`, `index/memoryindex.json`)

SSD note discovery uses the lightweight Git-ignored metadata index `index/memoryindex.json` (`ensureMemoryIndex`, `searchMemoryIndex`): unchanged notes are ranked without reading their Markdown body from disk, and full reads happen strictly for selected notes within budget. Every context plan returns `{ stages, selected, deferred, skippedAlreadyLoaded, metrics }`, including `ssdNotesRead`, `ssdIndexReused`, and `ssdIndexParsed`, with documented heuristic token estimates (`~3.5 chars/token, ±30%` via `scripts/lib/usage.mjs`).

## Planned (Not Yet Read by Code)

| Element | Purpose | Phase |
|---|---|---|
| Comparison between skills sharing a capability | Currently selected by origin and approval; empirical comparison lands with continuous evaluation | J |
| Quality gates in workflows | `acceptance-criteria` and `quality-gate` skills exist; mandatory phase-end gates land with workflow engine | E |

Exact schema for planned fields will be finalized during their respective phases, accompanied by tests without breaking existing files (see `decisions.md`).
