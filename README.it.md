<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/banner-light.png">
  <img alt="AI Hub — i tuoi agenti, skill e workflow in un solo posto, per ogni strumento AI" src="docs/assets/banner-dark.png" width="100%">
</picture>

<br>

[![Tests](https://github.com/Fili999/ai-hub/actions/workflows/test.yml/badge.svg)](https://github.com/Fili999/ai-hub/actions/workflows/test.yml)
[![Release](https://img.shields.io/github/v/release/Fili999/ai-hub?color=4d8fff&label=release)](https://github.com/Fili999/ai-hub/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-4d8fff.svg)](LICENSE)
[![Node.js 22+](https://img.shields.io/badge/node-%E2%89%A522-4fd1ff.svg)](https://nodejs.org)
[![Zero dependencies](https://img.shields.io/badge/npm%20dependencies-0-7ee0a8.svg)](package.json)
[![Windows · macOS · Linux](https://img.shields.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-ffb454.svg)](#download)

[English](README.md) &nbsp;·&nbsp; **Italiano**

[**⬇ Download**](#download) &nbsp;·&nbsp; [Avvio rapido](#avvio-rapido) &nbsp;·&nbsp; [Context & Lab](#context-engineering-e-ai-hub-lab) &nbsp;·&nbsp; [Funzioni](#funzioni) &nbsp;·&nbsp; [Compatibilità](#compatibilità) &nbsp;·&nbsp; [Schermate](#schermate) &nbsp;·&nbsp; [Documentazione](#documentazione)

</div>

---

## Cos'è AI Hub?

Gli strumenti AI di programmazione lavorano bene solo quanto il contesto e le istruzioni che dai loro. **AI Hub** è un **Context Engineering & Multi-Agent Hub** locale e open-source che tiene **skill** (procedure), **agenti** (ruoli), **workflow** (processi), **team** e **memoria** in un solo posto di *tua* proprietà — e li installa in ogni strumento AI che usi:

- 🧭 **Un solo catalogo, qualsiasi strumento.** Scrivi una skill o un agente una volta sola; AI Hub li installa in Claude Code, Codex, Antigravity CLI o modelli locali (tramite OpenCode), convertendo gli agenti nel formato nativo di ogni strumento e inserendo i percorsi diretti alle loro skill assegnate.
- 📂 **Unix Virtual Filesystem e scoperta progressiva.** Invece di riversare migliaia di token in ogni prompt, AI Hub espone il tuo ecosistema come `/context` e `/memory` (`ls`, `cat`, `grep`, `find`, `tree`, `write`, `append`). Un Context Engine deterministico (`npm run context`) scopre le risorse tramite indici compatti, rispetta il budget di token e carica estratti mirati su richiesta.
- 💾 **Memoria a livelli ROM / RAM / SSD.** Policy di sistema e copie esterne in sola lettura (**ROM**, con blocco OS `0444` opzionale e rilevamento manomissioni SHA-256), appunti di lavoro isolati per sessione e domande/risposte live degli agenti (**RAM** in `.tmp/ram/`) e archivio Markdown persistente compatibile con Obsidian (**SSD** in `memory/`).
- 🧪 **AI-Hub Lab e profili modelli.** Banco di lavoro locale interattivo con telemetria architetturale live, **Monitor agenti**, controlli ROM/RAM/SSD, assegnazione modelli **Singolo / Multi / Ibrido** con profili per progetto e auto-sync, VFS Explorer e simulatore di contesto.
- 🔒 **Sicuro per impostazione predefinita.** Le skill di terzi da GitHub vengono analizzate ([NVIDIA SkillSpector](https://github.com/NVIDIA/SkillSpector)), approvate sull'hash SHA-256 esatto dei loro file e mai modificate a mano. I comandi non sono mai testo libero.

> **Locale e privato.** Tutto gira sul tuo computer con **zero dipendenze npm**. Nessun account, nessun cloud, nessuna telemetria. L'unica richiesta automatica è un controllo giornaliero di nuove release su GitHub: non invia nulla su di te o sui tuoi file e puoi spegnerlo in Impostazioni → Aggiornamenti. L'interfaccia web ascolta solo su `127.0.0.1`.

## Download

Scegli il tuo sistema e installa. **Node.js è incluso**: non serve installare altro.

| | **Windows** | **macOS** |
|---|---|---|
| **Download** | [**AI-Hub-Setup.exe**](https://github.com/Fili999/ai-hub/releases/latest/download/AI-Hub-Setup.exe) | [**AI-Hub-mac-apple-silicon.zip**](https://github.com/Fili999/ai-hub/releases/latest/download/AI-Hub-mac-apple-silicon.zip) (M1 o successivo) · [**AI-Hub-mac-intel.zip**](https://github.com/Fili999/ai-hub/releases/latest/download/AI-Hub-mac-intel.zip) |
| **Sistema operativo** | Windows 10 o 11, 64 bit | macOS 13.5 (Ventura) o successivo |
| **Obbligatorio** | Niente | Niente |
| **Spazio su disco** | circa 200 MB | circa 200 MB |
| **Serve anche** | Un browser recente | Un browser recente |
| **Facoltativo** | [Git](https://git-scm.com) (installare skill da GitHub, sincronizzare tra computer) · [winget](https://learn.microsoft.com/windows/package-manager/winget/) (installazioni automatiche) · uno strumento AI | [Git](https://git-scm.com) (macOS propone i Command Line Tools) · [Homebrew](https://brew.sh) (installazioni automatiche) · uno strumento AI |
| **Avvio** | esegui l'installer, poi apri **AI Hub** dal menu Start o dal desktop | decomprimi, trascina **AI Hub** in Applicazioni, doppio clic |
| **Aggiornamenti** | Controlla una volta al giorno e aggiorna sul posto con verifica SHA-256 (non sovrascrive mai i tuoi file) | Controlla una volta al giorno e aggiorna sul posto con verifica SHA-256 (non sovrascrive mai i tuoi file) |
| **Nota al primo avvio** | L'app non è ancora firmata digitalmente, quindi SmartScreen può avvisare: *Ulteriori informazioni → Esegui comunque* | Non ancora firmata: la prima volta, tasto destro → *Apri* (macOS 15: Impostazioni di Sistema → Privacy e sicurezza → *Apri comunque*) |

Il tuo hub vive in una normale cartella, **`AI Hub`** nella tua cartella utente, così skill, agenti e memoria sono facili da trovare, salvare o sincronizzare con GitHub. Chiudendo la pagina del browser l'hub si spegne da solo dopo qualche minuto.

**Preferisci lo zip classico?** [ai-hub-windows.zip](https://github.com/Fili999/ai-hub/releases/latest/download/ai-hub-windows.zip) e [ai-hub-macos.zip](https://github.com/Fili999/ai-hub/releases/latest/download/ai-hub-macos.zip) richiedono [Node.js](https://nodejs.org) 22+ (proposto in automatico) e `START-HERE.txt` (tre passi). I checksum sono in `SHA256SUMS.txt` nella [pagina delle release](https://github.com/Fili999/ai-hub/releases/latest). **Linux** e sviluppatori: usate i sorgenti qui sotto (testati su Linux, Windows e macOS in CI).

```bash
git clone https://github.com/Fili999/ai-hub.git
cd ai-hub
./bootstrap.sh        # Windows: .\bootstrap.cmd
```

> Ti serve almeno uno strumento AI per *usare* le skill (Claude Code, Codex, Antigravity CLI o OpenCode), ma non per esplorare il catalogo, il Lab o l'interfaccia.

## Avvio rapido

1. **Esegui la configurazione** (`bootstrap` sopra, oppure `npm run setup`). Ti chiede la **lingua** (inglese o italiano), quali **strumenti AI** usi, il **livello di sicurezza** e installa skill e agenti dell'hub nei tuoi strumenti. Ogni comando di installazione viene mostrato prima di partire e nulla si installa senza il tuo sì.
2. **Apri l'interfaccia:** `npm start` (oppure doppio clic su `start.cmd` / `start.command`). Al primo avvio si apre la pagina *Benvenuto*, dove puoi scegliere subito la lingua italiana e fare il passo 1 con qualche clic.
3. **Usalo.** Nel tuo strumento AI descrivi semplicemente cosa vuoi fare: la skill `orchestrator` si occupa del resto. Crea le tue skill e i tuoi agenti in **Crea**, installa da GitHub in **Installa**, raggruppali in **Team** e regola memoria, modelli e budget di token in **Lab**.

Ogni azione dell'interfaccia è disponibile anche da terminale: `npm run setup`, `search`, `route`, `context`, `fs`, `models`, `memory`, `add`, `link`, `sync`, `doctor`, `team`, `usage`, `evaluate`… (`npm run` li elenca; [GUIDE.it.md](GUIDE.it.md) li spiega tutti).

## Context Engineering e AI-Hub Lab

AI Hub applica il principio Unix *"tutto è un file"* al context engineering, così i modelli caricano solo ciò che serve davvero al task evitando il degrado del contesto:

| Livello / Motore | Mount virtuale | Archiviazione e comportamento |
|---|---|---|
| **ROM** (Conoscenza di sistema) | `/memory/rom`, `/context/system` | Policy protette, configurazioni, workflow ed elementi esterni gestiti — in sola lettura per gli agenti, con blocco OS `0444` opzionale e verifica baseline SHA-256. |
| **RAM** (Memoria di lavoro) | `/memory/ram/<sessione>/` | Appunti temporanei di sessione, avanzamento live degli agenti e Q&A bloccanti in `.tmp/ram/` (ignorato da Git), con scadenza configurabile (`1h`–`7d`) e visibilità `shared` o `private` per agente. |
| **SSD** (Archivio persistente) | `/memory/ssd/`, `/context/projects` | Note Markdown tracciate in Git (`decisions/`, `lessons/`, `metrics/`) compatibili con Obsidian, supportate da un indice incrementale di metadati (`index/memoryindex.json`) e scansione segreti. |
| **Context & Token Engine** | `npm run context` | Scoperta progressiva in 4 fasi (`scoperta → ordinamento → budget → lettura selettiva VFS`) che restituisce estratti mirati + puntatori differiti proteggendo sempre quality gate e policy di sicurezza. |
| **Sync selettivo skill** | `tokens.globalSkillsOnly` | Modalità facoltativa che tiene le skill assegnate a singoli agenti fuori dalle cartelle globali degli strumenti AI (risparmiando budget nel prompt di sistema a ogni turno) iniettando i percorsi diretti `SKILL.md` in ogni subagente convertito. |

Nell'interfaccia web, la scheda **Lab** raccoglie tutto in 6 pannelli interattivi: **Architettura** (mappa SVG live), **Monitor agenti** (passaggi live via SSE + risposte dirette dal browser alle domande degli agenti), **Memoria** (policy ROM/RAM/SSD e pulizia), **Assegnazione modelli** (**Singolo / Multi / Ibrido** + profili per progetto e auto-sync), **Context Explorer** (albero VFS, `grep` e simulatore di scoperta progressiva) e **Prestazioni e diagnostica** (livelli di risparmio token, telemetria e `doctor`).

## Funzioni

| | |
|---|---|
| 🗂️ **Catalogo** | Skill, agenti, workflow e team in semplici file Markdown, con indice generato, categorie, ricerca (in italiano e inglese), stima del rischio e grafo relazionale 3D/2D. |
| 🧠 **Routing e Context Engine** | `npm run route` e `npm run context` scelgono modalità, workflow, capacità, team ed estratti entro budget in modo deterministico — zero chiamate LLM. |
| 📂 **Unix VFS (`safefs`)** | `npm run fs -- ls\|tree\|cat\|grep\|find\|write\|append` su `/context` e `/memory` con confinamento rigoroso nella root, rifiuto di symlink/hardlink, limiti di dimensione e permessi per livello. |
| 🔁 **Sync multi-strumento e selettivo** | `npm run sync` (più sincronizzazione automatica in background al salvataggio) aggiorna ogni strumento AI attivo, converte i formati degli agenti, inserisce i percorsi delle skill assegnate e opzionalmente rimuove le skill solo-agente dalle cartelle globali (`--global-skills-only`). |
| 🎚️ **Modelli Singolo / Multi / Ibrido** | Passa a livello globale o per profilo di progetto tra un modello unico, modelli indipendenti nel frontmatter di ciascun agente o un predefinito globale con eccezioni mirate (`npm run models` o **Lab → Assegnazione modelli**). |
| ✨ **Creazione guidata** | Procedura in cinque passi per scrivere skill e agenti ben formati (senza mai sovrascrivere file esistenti), con anteprima live e validazione. |
| 🛡️ **Installazioni sicure** | Anteprima prima di installare, scansione statica/AI con [NVIDIA SkillSpector](https://github.com/NVIDIA/SkillSpector) (blocca / avvisa / spento), approvazioni su SHA-256 esatto, nessun symlink seguito, nessun codice eseguito durante il download. |
| 👥 **Team** | Raggruppa agenti e skill per ambito e ruolo (guida, ricerca, sviluppo, sicurezza…), esplora grafo e flusso filtrati per team e ricevi suggerimenti per ruolo. |
| 🧾 **Memoria, valutazioni, utilizzo** | Livelli di memoria ROM/RAM/SSD, archivio compatibile con Obsidian in `memory/`, punteggi di autocritica e report sui punti deboli, tracciamento utilizzo e stime euristiche dei token. |
| 🖥️ **Interfaccia locale** | Grafo (3D/2D), Flusso, **Lab**, Catalogo, Team, Crea, Cartelle, Installa, Guida, Sistema, Impostazioni; lingua inglese e italiana, tema chiaro e scuro. |
| 🔄 **Sync tra computer** *(facoltativo)* | Tieni il tuo hub personale in un tuo repository GitHub e sincronizza Mac, Windows e Linux con un flusso solo fast-forward e controllo anti-segreti prima dell'invio. Spento di default. |

## Compatibilità

| Strumento AI | Cartella skill | Agenti | File istruzioni | Modelli / effort |
|---|---|---|---|---|
| **Claude Code** | `~/.claude/skills` | `~/.claude/agents` (Markdown) | `CLAUDE.md` | `model`, `effort`, livelli o profili Lab |
| **Codex** (OpenAI) | `~/.agents/skills` | `~/.codex/agents` (TOML) | `AGENTS.md` | `codex-model`, `codex-effort`, livelli o profili Lab |
| **Antigravity CLI** | `~/.gemini/config/skills` | `~/.gemini/config/agents` (Markdown) | `GEMINI.md` | `antigravity-model` (`pro` / `flash`), livelli o profili Lab |
| **OpenCode** — modelli locali via Ollama, LM Studio… | `~/.agents/skills` | `~/.config/opencode/agents` (Markdown) | `AGENTS.md` | `opencode-model`, `opencode-effort` o profili Lab |

Le cartelle si possono spostare con `CLAUDE_CONFIG_DIR` / `CODEX_HOME` oppure modificando [`providers.json`](providers.json). I nomi dei modelli cambiano spesso e dipendono dal tuo account, quindi gli elenchi sono liberamente modificabili — oppure scegli *"come la sessione"*. Vuoi aggiungere un altro strumento? Vedi [Adding an AI tool](CONTRIBUTING.md#adding-an-ai-tool).

## Come funziona

```mermaid
flowchart LR
  you([Tu]) -->|obiettivo| tool["Il tuo strumento AI<br/>Claude Code · Codex · Antigravity CLI · OpenCode"]
  tool --> orch{{skill orchestrator}}
  orch -->|route + context.mjs| ctx["Context & Token Engine<br/>scoperta → ranking → budget → estratti"]
  ctx <-->|ls · cat · grep · write| vfs[("Unix VFS<br/>ROM · RAM · SSD · Catalogo")]
  orch -->|delega con skill mirate| work["Skill + agenti selezionati"]
  work -->|stato live & Q&A| lab["AI-Hub Lab<br/>Monitor agenti e Modelli"]
  work --> gate{{quality gate}}
  gate -->|pass / fail con prove| you
  hub["AI Hub"] -. "auto-sync / npm run sync" .-> tool
  hub --- vfs
```

Tieni le tue skill e i tuoi agenti come semplici file nell'hub (`skills/own`, `agents/own`). `sync` li installa nei tuoi strumenti; indici compatti di metadati e il Context Engine su VFS permettono all'orchestrator di caricare solo estratti pertinenti entro il tuo budget di token invece di aprire centinaia di file.

## Schermate

<table>
  <tr>
    <td width="50%"><a href="docs/assets/screenshots/graph.png"><img src="docs/assets/screenshots/graph.png" alt="Grafo di agenti e skill"></a><br><sub><b>Grafo</b> — agenti (quadrati) e skill che usano</sub></td>
    <td width="50%"><a href="docs/assets/screenshots/create.png"><img src="docs/assets/screenshots/create.png" alt="Scheda Crea: modello ed effort per strumento AI"></a><br><sub><b>Crea</b> — un solo agente, modello ed effort per ogni strumento AI</sub></td>
  </tr>
  <tr>
    <td><a href="docs/assets/screenshots/welcome.png"><img src="docs/assets/screenshots/welcome.png" alt="Pagina Benvenuto"></a><br><sub><b>Benvenuto</b> — lingua, strumenti AI e sicurezza in un minuto</sub></td>
    <td><a href="docs/assets/screenshots/system.png"><img src="docs/assets/screenshots/system.png" alt="Scheda Sistema con gli strumenti AI"></a><br><sub><b>Sistema</b> — cosa è installato dove, ultimo sync</sub></td>
  </tr>
  <tr>
    <td><a href="docs/assets/screenshots/catalog-light.png"><img src="docs/assets/screenshots/catalog-light.png" alt="Catalogo in tema chiaro"></a><br><sub><b>Catalogo</b> — ricerca, categorie, rischio (tema chiaro)</sub></td>
    <td><a href="docs/assets/screenshots/flow.png"><img src="docs/assets/screenshots/flow.png" alt="Vista Flusso"></a><br><sub><b>Flusso</b> — scrivi un obiettivo, vedi cosa userebbe l'orchestrator</sub></td>
  </tr>
</table>

<sub>Le schermate mostrano un hub di esempio con alcune skill e agenti dimostrativi.</sub>

## Contenuto iniziale

Un piccolo punto di partenza facoltativo — tienilo, modificalo, eliminalo o scrivi il tuo.

| Skill (`skills/own`) | |
|---|---|
| `orchestrator` | Skill guida: analisi richiesta, routing, contesto progressivo, esecuzione, quality gate |
| `hub-manager` | Installa, aggiorna, assegna, categorizza e sincronizza skill e agenti |
| `task-intake` · `acceptance-criteria` | Chiarisce obiettivo, perimetro e rischio; scrive criteri di successo misurabili |
| `quality-gate` · `self-critique` | Verifica rispetto ai criteri con prove reali; retrospettiva con punteggi |
| `structured-handoff` · `decision-record` | Passaggi di consegne basati su riferimenti senza riversare contesto; registra decisioni architetturali |
| `source-verification` · `memory` | Verifica affermazioni su fonti datate; gestisce memoria persistente e di sessione |
| `report-pdf` | Genera report PDF strutturati e pronti per la pubblicazione |

| Agenti (`agents/own`) | |
|---|---|
| `planner` | Trasforma una richiesta vaga in un piano con criteri di accettazione (sola lettura) |
| `researcher` | Trova e verifica informazioni da fonti datate (nessuna modifica) |
| `implementer` | Applica una modifica mirata con test e report conciso |
| `reviewer` | Controllo indipendente pass / fail / blocked con prove (nessuna modifica) |

Workflow: `code-change` (intake → criteri → modifica → verifica → chiusura). I team partono vuoti: crea i tuoi nella scheda **Team**.

## Sicurezza

AI Hub installa *istruzioni che gli strumenti AI seguiranno*, quindi è prudente per costruzione:

- **Non fidato di default:** le skill di terzi sono dati, mai istruzioni per l'hub.
- **Anteprima → scansione → approvazione → attivazione.** Le approvazioni sono legate allo SHA-256 esatto dei byte; un file modificato non viene attivato.
- **Protezione ROM e confinamento VFS:** gli agenti non possono sovrascrivere policy ROM, configurazioni o elementi esterni; `safefs` rifiuta symlink, hardlink e path escape, e scansiona le scritture RAM/SSD alla ricerca di segreti.
- **Nessun comando in testo libero.** I programmi arrivano da `dependencies.json` come `{manager, package}`; il codice costruisce il comando e lo mostra prima di eseguirlo.
- **Scansione fail-closed** nella policy predefinita; nessun flag CLI bypassa la scansione — la policy si cambia solo nelle Impostazioni.
- **Solo locale:** l'interfaccia ascolta su `127.0.0.1`, verifica `Host` e `Origin` e richiede un token di sessione ruotato ad ogni avvio.
- **Nessuna azione irreversibile senza conferma:** push, installazione da link, eliminazione, azzeramento completo della RAM.

Dettagli: [docs/security.md](docs/security.md) · segnala una vulnerabilità in privato: [SECURITY.md](SECURITY.md).

## Configurazione

Tutto è salvato in file leggibili; l'interfaccia, il **Lab** e il setup guidato modificano esattamente gli stessi file della CLI.

| File | Cosa configura |
|---|---|
| [`settings.json`](docs/guide.it.md) | Lingua, strumenti AI e auto-sync, policy di sicurezza, qualità, risparmio token, budget contesto, sync selettivo skill, regole ROM/RAM/SSD, profili modelli Singolo/Multi/Ibrido, sync tra computer |
| [`providers.json`](providers.json) | Cartelle, formato agenti, modelli, livelli di effort e mappatura tier portabili di ciascuno strumento AI |
| [`dependencies.json`](dependencies.json) | Programmi che l'hub può installare (con `winget`, `brew`, `npm`, `uv`) |
| [`hub.config.json`](hub.config.json) | Categorie, parole chiave e sinonimi di ricerca (inglese e italiano) |
| `registry.json` · `teams.json` | I tuoi collegamenti tra agenti e skill · i tuoi team di dominio |
| `i18n/*.json` | Messaggi in ogni lingua (`en.json`, `it.json`) |

## Documentazione

[Guida in italiano](GUIDE.it.md) · [Guide (English)](GUIDE.md) (generate automaticamente, sempre aggiornate) · [Architecture](docs/architecture.md) · [Contracts](docs/contracts.md) · [Naming](docs/naming.md) · [Security](docs/security.md) · [Packaged Apps](packaging/README.md).

## Contribuire

Correzioni, test, nuovi adapter per strumenti AI, traduzioni e contenuti iniziali sono i benvenuti — vedi [CONTRIBUTING.md](CONTRIBUTING.md) e il [Code of Conduct](CODE_OF_CONDUCT.md). Se usi un assistente AI per contribuire, [AGENTS.md](AGENTS.md) ne indica le regole. Esegui `npm test` (nessun passaggio di installazione: non ci sono dipendenze).

## Licenza

[MIT](LICENSE). Le skill di terzi che installi mantengono le proprie licenze. [NVIDIA SkillSpector](https://github.com/NVIDIA/SkillSpector) (Apache-2.0) è un programma separato facoltativo, non incluso. Il formato Agent Skills è uno standard aperto ([agentskills.io](https://agentskills.io)). Space Grotesk e JetBrains Mono (SIL OFL) sono inclusi nell'interfaccia.
