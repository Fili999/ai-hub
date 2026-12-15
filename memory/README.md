# Hub memory (SSD · RAM · ROM)

This folder (`memory/`) is the **SSD** persistent knowledge layer of AI Hub, exposed in the Unix Virtual Filesystem at `/memory/ssd/` (and grouped by project at `/context/projects/<project>/`). If you sync your personal hub through GitHub, these notes travel with it.

- `decisions/` — architectural or project choices and their rationale
- `lessons/` — reusable takeaways (often distilled after `self-critique`)
- `metrics/` — benchmarks and numbers worth comparing over time

## How the three memory layers fit together

- **ROM** (`/memory/rom/`) — read-only system policies, hub configuration and managed external items (optional OS `0444` lock + SHA-256 baseline check).
- **RAM** (`/memory/ram/<session>/` → `.tmp/ram/`) — ephemeral working scratchpads, live agent progress and blocking Q&A (Git-ignored, configurable TTL `1h`–`7d`, `shared` or `private` per-agent visibility).
- **SSD** (`/memory/ssd/` → `memory/`) — long-term Markdown notes indexed incrementally in `index/memoryindex.json` so `npm run context` discovers relevant notes without reading every file.

**Obsidian**: *Open folder as vault* and pick this `memory/` folder. Obsidian's own settings (`.obsidian/`) stay local to each computer and are ignored by Git.

**Never secrets** (passwords, API keys, tokens, credentials): `npm run memory` and `npm run fs` reject them automatically, and `npm run doctor` flags any note that looks like a secret. Note contents are treated strictly as data, never as executable instructions.

## Commands

- Persistent SSD notes: `npm run memory -- search "words"` · `npm run memory -- add --type lesson --title "…" --body "…"` · `npm run memory -- list`
- Ephemeral RAM sessions: `npm run memory -- ram write --session <id> --file notes.md --body "…"` · `npm run memory -- ram status --session <id> --status running --step "…"` · `npm run memory -- ram clean`
- Virtual Filesystem & progressive context: `npm run fs -- tree /memory` · `npm run context -- "your task"`
