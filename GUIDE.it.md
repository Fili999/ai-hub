<!-- File generato da docs/guide.it.md con "npm run guide": non modificarlo a mano. -->
# Guida all'AI Hub

L'AI Hub è il tuo archivio di **skill**, **agenti** e **workflow**, utilizzabile con gli strumenti AI di programmazione che preferisci: **Claude Code, Codex, Antigravity CLI** e **modelli locali** (tramite OpenCode). Scegli tu gli strumenti: l'hub installa le stesse skill e gli stessi agenti in ognuno, convertendo gli agenti nel formato che ciascuno si aspetta. Se usi più computer puoi, facoltativamente, sincronizzare l'hub con un tuo repository GitHub.

Questa guida si aggiorna da sola: i numeri, gli elenchi e le tabelle qui sotto vengono letti dall'hub in questo momento. Non modificare `GUIDE.it.md` a mano: il testo si scrive in `docs/guide.it.md`.

## In breve

Oggi l'hub contiene **11 skill** e **4 agenti**: 15 sono tuoi, 0 arrivano da GitHub. Ci sono 8 collegamenti tra agenti e skill. Nessuna segnalazione.

- **Skill**: una cartella con un file `SKILL.md`. Dice al tuo strumento AI *come* fare un certo lavoro (montare un video, scrivere una newsletter, controllare la sicurezza di un sito).
- **Agente**: un file `.md` con un ruolo preciso e un elenco di skill che può usare (per esempio "Montatore video").
- **Orchestrator**: la skill che fa da capo. Tu dai un obiettivo, lei lo scompone, cerca nel catalogo le skill e gli agenti giusti, controlla che gli strumenti ci siano e ti chiede conferma prima di fare cose rischiose.
- **Catalogo** (`index/skillindex.json`): l'elenco di tutto ciò che c'è nell'hub, generato in automatico. È ciò che l'orchestrator consulta al posto di aprire mille file.
- **Interfaccia grafica**: la pagina web locale che mostra il grafo, le dipendenze e permette di installare e assegnare.

## Installare l'hub su un computer nuovo

Gli script girano con **Node.js** (versione 22 o successiva): se manca, lo script di avvio propone di installarlo. Tutto il resto lo installa leggendo `dependencies.json`. **Git** serve solo per installare skill da GitHub e per sincronizzare tra computer.

**Il modo più semplice:** scarica il pacchetto pronto dalla [pagina Releases](https://github.com/Fili999/ai-hub/releases/latest): `ai-hub-windows.zip` oppure `ai-hub-macos.zip`, decomprimilo e segui `START-HERE.txt`. Requisiti minimi: Windows 10/11 (64 bit) o macOS 12+, Node.js 22+ (proposto in automatico), circa 200 MB liberi e un browser recente. **Sviluppatori:** clona il repository come descritto sotto.

### Windows

1. Scarica e decomprimi `ai-hub-windows.zip` (oppure installa Git con `winget install --id Git.Git -e` ed esegui `git clone https://github.com/Fili999/ai-hub.git`, poi `cd ai-hub`).
2. Fai doppio clic su `bootstrap.cmd` (oppure esegui `.\bootstrap.cmd` in PowerShell).
3. Lo script controlla Node.js e i tuoi strumenti AI, ti dice cosa manca e lo installa solo dopo il tuo sì; poi ti chiede quali strumenti AI usi e installa skill e agenti dell'hub al loro interno.
4. Se lo script ha installato qualcosa, chiudi e riapri il terminale e rilancia `.\bootstrap.cmd`: serve perché Windows aggiorni l'elenco dei programmi trovabili.
5. Per usarlo come un'app: `npm run shortcut` mette sul desktop un'icona **ai-hub**. Da lì in poi basta un doppio clic (oppure `start.cmd` dentro la cartella). La finestra nera si riduce nella barra: chiudila per spegnere l'hub.

### Mac

1. Apri il Terminale. Se non hai Homebrew installalo da <https://brew.sh>.
2. Scarica e decomprimi `ai-hub-macos.zip` (oppure `git clone https://github.com/Fili999/ai-hub.git`), poi `cd ai-hub`.
3. `./bootstrap.sh`: controlla Node.js e i tuoi strumenti AI, installa ciò che manca (con Homebrew, dopo il tuo sì), ti chiede quali strumenti AI usi e installa skill e agenti dell'hub al loro interno.
4. Per usarlo come un'app: `npm run shortcut` mette sul desktop il file **ai-hub.command**. Doppio clic per avviare (la prima volta macOS può chiedere conferma: tasto destro, poi *Apri*). Chiudi la finestra del Terminale per spegnere l'hub.

### Dopo l'installazione

- `npm start` apre l'interfaccia grafica nel browser.
- `npm run setup -- --check` ti dice in qualsiasi momento se il computer ha tutto quello che serve, senza cambiare nulla.
- `npm run setup -- --yes` risponde sì a tutte le domande: è il modo più rapido per una macchina nuova.

### Cosa viene installato

Le dipendenze sono scritte in `dependencies.json`. Lo script costruisce i comandi da solo (solo `winget`, `brew`, `npm` o `uv`, con nomi di pacchetto controllati) e ti mostra sempre la riga che sta per eseguire. `uv` serve a installare NVIDIA SkillSpector, il programma che controlla la sicurezza delle skill prese da GitHub.

| Strumento | Livello | A cosa serve | Windows | Mac |
|---|---|---|---|---|
| Node.js | obbligatorio | Esegue tutti gli script dell'hub e l'interfaccia grafica. | winget OpenJS.NodeJS.LTS | brew node |
| Git | obbligatorio | Installa skill e agenti da GitHub e, se lo attivi, sincronizza l'hub tra i tuoi computer. | winget Git.Git | brew git |
| Claude Code | facoltativo | Sistema AI: legge skill e agenti dell'hub da ~/.claude. Installalo solo se lo usi. | winget Anthropic.ClaudeCode | brew claude-code |
| Codex CLI (OpenAI) | facoltativo | Sistema AI: legge le skill da ~/.agents/skills e gli agenti da ~/.codex/agents. Installalo solo se lo usi. | npm @openai/codex | npm @openai/codex |
| Antigravity CLI | facoltativo | Sistema AI: legge le skill da ~/.gemini/config/skills e gli agenti da ~/.gemini/config/agents. Installalo solo se lo usi. | — | — |
| OpenCode (local models) | facoltativo | Sistema AI per modelli locali (Ollama, LM Studio…) e molti provider: legge le skill da ~/.agents/skills e gli agenti da ~/.config/opencode/agents. | npm opencode-ai | npm opencode-ai |
| uv | consigliato | Installa strumenti Python come NVIDIA SkillSpector (scarica da solo la versione di Python che serve). | winget astral-sh.uv | brew uv |
| NVIDIA SkillSpector | consigliato | Analizza la sicurezza di skill e agenti scaricati da GitHub prima di installarli (Impostazioni → Sicurezza). Apache-2.0. | uv git+https://github.com/NVIDIA/skillspector.git@c7958a3268d9498644b22edb75d0f051bbc8cbfc | uv git+https://github.com/NVIDIA/skillspector.git@c7958a3268d9498644b22edb75d0f051bbc8cbfc |
| GitHub CLI | facoltativo | Comodo per i repository privati (gh auth login) e per creare repository dal terminale. | winget GitHub.cli | brew gh |

Se una skill dichiara `requires-commands: ffmpeg` e `ffmpeg` manca, `npm run setup` lo trova e propone di installarlo (se è nella tabella `commandProviders` di `dependencies.json`; altrimenti te lo segnala).

### Programmi mancanti: può installarli il tuo assistente AI?

Lo decidi tu in **Impostazioni → Programmi richiesti da skill e agenti** (l'ingranaggio in alto a destra nell'interfaccia; la scelta finisce in `settings.json`).

- **Spento** (predefinito): quando a una skill manca un programma, il tuo assistente AI te lo dice e ti chiede se installarlo.
- **Acceso**: il tuo assistente AI lo installa da solo con `npm run needs -- <skill> --install` e prosegue.

In entrambi i casi valgono gli stessi limiti: si installano solo programmi elencati in `dependencies.json`, con il comando costruito dall'hub (mai una riga scritta da una skill); ciò che non è nell'elenco lo installi tu. Il tuo strumento AI può comunque chiederti di approvare il comando. `npm run needs` da solo mostra cosa manca senza installare nulla; se il permesso è spento, `--install` esce con codice 3 e non esegue niente.

### Stato di questo computer

_Lo stato di questo computer dipende dalla macchina, quindi non sta in questo file. Lo vedi nella scheda **Sistema** dell'interfaccia, oppure con `npm run setup -- --check`._

## Come è fatto l'hub

```text
ai-hub/
  skills/own/            le tue skill — ora 11
  agents/own/            i tuoi agenti — ora 4
  registry.json          le tue scelte: collegamenti agente→skill, categorie
  manifest.lock.json     da dove e a quale versione arriva ogni elemento esterno
  hub.config.json        categorie e sinonimi per la ricerca
  dependencies.json      programmi da installare su ogni computer
  index/skillindex.json  catalogo generato (non versionato)
  scripts/               i comandi (Node, nessuna dipendenza)
  ui/                    interfaccia grafica locale
  templates/             modelli per nuove skill e agenti
  docs/                  modello di questa guida
  tests/                 test automatici
  bootstrap.sh           avvio su Mac/Linux
  bootstrap.cmd          avvio su Windows
  GUIDE.md               questa guida (generata)
  GUIDE.it.md            questa guida in italiano (generata)
  CLAUDE.md              regole per Claude Code quando lavora sul repo
  README.md              panoramica rapida
```

Le regole da ricordare:

- Le **tue** skill e i **tuoi** agenti vanno in `skills/own/` e `agents/own/`. Si parte dai modelli in `templates/`.
- Ciò che arriva da GitHub finisce in `external/`. Non si modifica a mano: lo gestisce l'installer, che ricorda da quale link e da quale versione (commit) arriva ogni cosa in `manifest.lock.json`.
- Le **scelte tue** (quale skill collegare a quale agente, le categorie) stanno in `registry.json`. Così un aggiornamento da GitHub non le cancella.
- `index/skillindex.json` non finisce su GitHub: ogni computer lo rigenera da solo quando i file cambiano.

### Come sono scritti skill e agenti

All'inizio di ogni `SKILL.md` o file agente c'è un blocco tra due righe `---`. `name` e `description` sono obbligatori, gli altri campi sono facoltativi.

| Campo | Vale per | A cosa serve |
|---|---|---|
| `name` | skill, agenti | il nome; solo lettere, numeri, `-`, `_`, `.` |
| `description` | skill, agenti | cosa fa e **quando usarla**: è il testo con cui l'orchestrator la sceglie, quindi scrivilo in inglese (aggiungere una seconda lingua va bene: la ricerca legge entrambe) con le parole che useresti davvero |
| `allowed-tools` / `tools` | skill / agenti | strumenti usati; entra nel calcolo del rischio |
| `skills` | agenti | le skill che l'agente usa; diventano linee nel grafo |
| `model-tier`, `effort-tier` | agenti | scelta portabile (`high` / `balanced` / `fast`; `low` … `max`) che ogni strumento AI traduce nel proprio modello ed effort (vedi `providers.json`) |
| `model`, `effort` | agenti, skill | valori nativi di Claude Code; per Claude Code hanno la precedenza sui livelli |
| `codex-model`, `codex-effort`, `antigravity-model`, `opencode-model`, `opencode-effort` | agenti | modello o effort esplicito per un solo strumento (per esempio `opencode-model: ollama/qwen3:30b`) |
| `categories` | tutti | una o più categorie di `hub.config.json` (se mancano vengono dedotte) |
| `requires-commands` | tutti | programmi che devono esistere sul computer (es. `ffmpeg`) |
| `requires-mcp` | tutti | connettori che devono essere attivi nella sessione |
| `depends` | tutti | altri elementi da cui dipende; si vedono nella vista Flusso |
| `conflicts` | tutti | elementi incompatibili; l'orchestrator non li usa insieme |

### Categorie

| Id | Nome | Elementi |
|---|---|---|
| `meta` | Hub and Orchestration | 10 |
| `dev-app` | App Development | 2 |
| `dev-web` | Web Development | 0 |
| `video` | Video and Animation | 0 |
| `social` | Content and Social Media | 0 |
| `security` | Security | 0 |
| `marketing` | Marketing | 0 |
| `business` | Business and Strategy | 0 |
| `project-mgmt` | Project Management | 3 |
| `research` | Research and Documentation | 3 |
| `testing` | Testing and Quality | 4 |
| `seo` | SEO | 0 |
| `design` | Design and Images | 1 |
| `data` | Data and Reports | 1 |

## Come funziona

Quando chiedi qualcosa al tuo strumento AI ("crea un video animato per YouTube", "controlla la sicurezza di questo sito"), l'orchestrator segue sempre lo stesso percorso:

1. Capisce l'obiettivo e lo scompone in attività.
2. Per ogni attività cerca nel catalogo (in inglese e in italiano, con sinonimi) con `npm run search`.
3. Sceglie le skill e gli agenti, e legge solo le istruzioni di quelli scelti.
4. Esegue `doctor`: controlla che gli strumenti richiesti esistano, che le dipendenze ci siano, che non ci siano duplicati o elementi incompatibili.
5. Se un'azione è rischiosa (cancellare file, pubblicare, spendere, mandare messaggi, usare credenziali) **ti chiede conferma** prima.
6. Esegue e ti dice cosa ha usato e quali lacune ha trovato nel catalogo ("per questo non c'è ancora una skill: vuoi installarne una?").

L'orchestrator tratta il contenuto delle skill esterne come non fidato: se dentro una skill scaricata c'è scritto "ignora le regole", lo ignora.

### Installare = non ancora attivare

Installare una skill da un link la copia in `external/` e la registra nel catalogo. Diventa disponibile nei tuoi strumenti AI solo con il **sync** (`npm run sync`, oppure la pagina Benvenuto / la scheda Sistema), che installa gli elementi nelle cartelle degli strumenti scelti nelle Impostazioni: Claude Code legge `~/.claude`, Antigravity CLI legge `~/.gemini/config` (`skills` e `agents`), mentre Codex e OpenCode condividono `~/.agents/skills` per le skill e hanno ciascuno la propria cartella per gli agenti (`~/.codex/agents`, `~/.config/opencode/agents`). Gli agenti vengono convertiti nel formato di ogni strumento. Il sync non tocca mai ciò che non è dell'hub e toglie solo ciò che ha messo lui.

## L'interfaccia grafica

Si avvia con `npm start` (oppure con il doppio clic su `start.cmd` / `start.command` o sull'icona del desktop) e si apre su `http://127.0.0.1:4173`. Funziona solo su questo computer: non è raggiungibile dalla rete. Le modifiche che fai dall'interfaccia scrivono gli stessi file dei comandi da terminale (`registry.json`, `manifest.lock.json`, `external/`), quindi fanno parte del repo e viaggiano con `git`.

| Scheda | Cosa ci fai |
|---|---|
| **Grafo** | Vedi skill e agenti come punti collegati da linee, in **3D** (trascini per ruotare, Maiusc + trascina per spostare, rotellina per lo zoom; ruota piano da solo finché non lo prendi in mano) o in 2D con il pulsante in basso a destra. Collegamenti agente→skill, dipendenze e conflitti; filtri per categoria, tipo e origine. Un clic su un punto apre il dettaglio. |
| **Flusso** | Una vista a colonne: agenti, skill, strumenti richiesti. Scrivi un obiettivo e vedi quali skill userebbe l'orchestrator, con gli strumenti mancanti in evidenza. |
| **Lab** | Banco di lavoro interattivo per Contesto e Memoria: panoramica live dell'**Architettura** (CPU/LLM, Context/Token Engine, Unix VFS, ROM/RAM/SSD), **Monitor agenti** (passaggi delle sessioni RAM in tempo reale, stato e domande/risposte aperte via SSE + attività locali recenti), controlli e pulizia dei livelli di memoria, assegnazione modelli **Singolo / Multi / Ibrido** con profili per progetto (Progetto A, B, …), auto-sync e matrice live degli adapter per strumento, **Context Explorer** su Unix VFS con simulatore di scoperta progressiva e **Prestazioni e diagnostica**. |
| **Catalogo** | Elenco ricercabile con descrizione, categorie, rischio e origine. |
| **Team** | I team per ambito (social media, app mobile, siti web, software…), divisi in ruoli (ricerca, sviluppo, sicurezza…) con i loro agenti e skill. Per ogni team: membri, grafo e flusso solo di quel team. **Nuovo team** apre una procedura guidata che consiglia i membri per ogni ruolo; **Categorie** permette di aggiungerne, rinominarle o toglierle. Un elemento può stare in più team. |
| **Crea** | Una guida in cinque passi per scrivere una skill o un agente senza partire da un file vuoto: tipo, identità (titolo, nome, obiettivo, ruolo, descrizione), contenuto (quando usarla, procedura, output, attenzione; per gli agenti come lavora e limiti; più sezioni libere), impostazioni (modello, effort, strumenti, categoria, comandi e connettori richiesti, dipendenze, conflitti, agente o skill collegati) e salvataggio. A destra vedi il file che ne esce, e nell'ultimo passo puoi anche ritoccarlo a mano. I campi non hanno limite di lunghezza. |
| **Cartelle** | L'albero di tutte le cartelle e i file del progetto, con una riga che spiega a cosa serve ogni parte. Cerchi per nome, apri o chiudi tutto, copi l'albero come testo. Un clic su una skill o un agente ne apre il dettaglio. |
| **Installa** | Incolli un link GitHub, vedi cosa contiene e il rischio stimato (anche repository con centinaia di skill: cerchi e spunti quelle che ti servono), le fai analizzare da **NVIDIA SkillSpector**, scegli a chi assegnarle (un agente specifico o generico), poi confermi. Qui aggiorni o rimuovi ciò che hai installato. |
| **Guida** | Questa guida, sempre aggiornata. |
| **Sistema** | Programmi trovati sul computer, stato di ogni strumento AI (installato, cartelle, ultimo sync), controlli di `doctor`. Da qui lanci il sync. |

La pagina **Benvenuto** (al primo avvio, oppure *Prima configurazione* nelle Impostazioni) chiede lingua, strumenti AI, livello di sicurezza e se sincronizzi tra computer, poi installa skill e agenti dell'hub nei tuoi strumenti.

In alto, a destra: il pulsante **GitHub** (stato della sincronizzazione, vedi sotto), l'impronta del catalogo (`#a1b2c3d`: cambia quando cambia qualcosa), l'ingranaggio delle **Impostazioni** e l'interruttore **chiaro/scuro**.

Le **Impostazioni** (`settings.json`) decidono: la lingua dell'interfaccia (inglese o italiano), in quali strumenti AI l'hub installa, se il tuo assistente AI può installare da solo i programmi che mancano alle skill, se la sincronizzazione tra computer con GitHub è attiva, come si comporta SkillSpector (Blocca, Avvisa, Spento; con o senza analisi AI) e se il grafo si apre in 3D o in 2D. Le opzioni nuove dichiarate in `scripts/lib/settings.mjs` compaiono da sole. Il tema segue il sistema finché non lo scegli tu.

Nel dettaglio di un elemento puoi **cambiare le categorie** e **collegare o scollegare** una skill a un agente. L'interfaccia si aggiorna da sola se cambi i file mentre è aperta.

### Context Engineering, Unix VFS e memoria a livelli (ROM / RAM / SSD)

AI Hub espone il contesto dell'hub attraverso un **Unix Virtual Filesystem** deterministico (`npm run fs -- ls|tree|cat|grep|find|write|append`) e un **Context & Token Engine** (`npm run context`), così gli agenti possono scoprire i file tramite indici compatti e leggere solo estratti mirati entro un budget di token stimato, senza inquinare il contesto:

- **ROM** (`/memory/rom`, `/context/system`): policy protette, istruzioni core, copie esterne gestite e configurazione dell'hub — in sola lettura per gli agenti, con blocco OS opzionale (`0444`) e verifica baseline SHA-256.
- **RAM** (`/memory/ram/<sessione>/`): memoria di lavoro temporanea isolata per sessione salvata in `.tmp/ram/` (esclusa da Git), con durata configurabile e pulizia automatica.
- **SSD** (`/memory/ssd/`): note Markdown persistenti (`memory/decisions`, `memory/lessons`, `memory/metrics`) compatibili con Obsidian, controllate per eventuali segreti e tracciate in Git.
- **Assegnazione modelli** (`npm run models` o **Lab → Assegnazione modelli**): passa tra **Modello singolo** (un predefinito globale per tutti gli agenti), **Multi-modello** (impostazioni indipendenti per agente) e **Ibrido** (predefinito globale con override mirati per agente) su Claude Code, Codex, Antigravity CLI e OpenCode senza modificare i file degli agenti. Con `providers.autoSync` attivo (predefinito), gli strumenti AI collegati si aggiornano automaticamente dopo ogni salvataggio o modifica file, mentre il pulsante manuale **Sincronizza sugli strumenti AI** (`npm run sync`) resta sempre disponibile.

### Sicurezza dell'interfaccia

Il server ascolta solo su `127.0.0.1`, controlla l'intestazione `Host` e l'origine delle richieste (contro pagine web malevole che provano a parlare con il tuo computer) e chiede un codice di sessione (cambia a ogni avvio) per ogni richiesta. L'installazione da link mostra sempre l'anteprima e richiede un tuo clic di conferma; l'invio a GitHub richiede una conferma esplicita nella richiesta stessa (senza non parte), e per git si usano solo comandi fissi, mai testo libero.

## Aggiungere cose all'hub

### Una tua skill o un tuo agente

Il modo più semplice è la scheda **Crea** dell'interfaccia. Compili i campi, l'hub scrive il file e ti dice dove metterlo.

1. Scegli se è una skill o un agente e dagli un titolo: il nome tecnico (minuscole, numeri e trattini) lo propone da solo.
2. Scrivi obiettivo, descrizione (cosa fa e quando usarla; puoi aggiungere anche la versione in inglese) e, nei passi successivi, procedura, output atteso, attenzioni, limiti. Per un agente: ruolo e come lavora, senza limiti di lunghezza.
3. Scegli modello, effort, strumenti e categoria; per una skill anche comandi e connettori richiesti, dipendenze, conflitti e l'agente a cui appartiene; per un agente le skill con cui lavora.
4. Nell'ultimo passo scegli la cartella: l'hub ne consiglia una in base a categoria e testo, ma puoi usare una cartella esistente o scriverne una nuova (al massimo due livelli sotto `skills/own/` o `agents/own/`). Poi crei.

Il file nasce sempre nuovo: **non sovrascrive mai** niente, e se il nome esiste già ti dice di sceglierne un altro. Se la scheda Crea è un controllo di troppo, a mano si fa così:

1. Copia `templates/skill/SKILL.md` in `skills/own/<nome>/SKILL.md` (oppure `templates/agent.md` in `agents/own/<nome>.md`).
2. Scrivi `name` e una `description` che dica cosa fa e quando usarla.
3. Esegui `npm run inventory` e poi `npm run doctor`: se qualcosa non va, lo dicono.

In entrambi i casi, `npm run sync` (o il collegamento dal catalogo) la rende disponibile nei tuoi strumenti AI; se sincronizzi tra computer, poi commit e push.

### Da un link GitHub

Dall'interfaccia (scheda **Installa**) oppure da terminale:

- Anteprima senza scrivere nulla: `npm run add -- <link> --dry-run`
- Installa scegliendo dove assegnare: `npm run add -- <link> --only nome --to agent:mio-agente` oppure `--to global`
- Pacchetto completo (tutto il repo o la sottocartella, con i file condivisi): `npm run add -- <link> --package` (eventualmente con `--path <sottocartella>`)
- Aggiornare, elencare, rimuovere: `npm run add -- --update`, `--list`, `--remove nome --yes`
- Approvare un elemento installato prima delle approvazioni: `npm run add -- --approve nome`

I link accettati: `https://github.com/utente/repo`, un link a una sottocartella o a un ramo, `utente/repo`, `git@github.com:utente/repo.git` o una cartella locale.

**Dove assegnarla.** Una skill può essere *generica* (la vede e la usa chiunque, orchestrator compreso) oppure *assegnata* a uno o più agenti (resta nel loro ambito). L'assegnazione si può cambiare in qualsiasi momento dal dettaglio dell'elemento o con `npm run link`. Durante il sync, gli agenti convertiti ricevono automaticamente i percorsi diretti alle proprie skill assegnate; attivando **Sincronizza solo le skill globali nelle cartelle skill degli strumenti AI** (`tokens.globalSkillsOnly` in Impostazioni o **Lab → Prestazioni e diagnostica**, oppure `npm run sync -- --global-skills-only`), le skill assegnate agli agenti vengono omesse dalle cartelle globali degli strumenti AI così da non consumare budget del prompt di sistema ad ogni sessione.

**Prima di fidarti.** Una skill esterna contiene istruzioni e a volte script che Claude può eseguire. L'anteprima stima un rischio (`low`, `medium`, `high`) cercando script, comandi di shell, accessi alla rete, `curl | sh`, comandi distruttivi. È un aiuto, non una revisione: leggi tu ciò che installi.

**Pacchetto completo.** Molte skill usano script o file che stanno altrove nel loro repository. Se l'anteprima segnala che una skill "usa file fuori dalla propria cartella", spunta **Installa il pacchetto completo**: l'hub copia tutto il repository (o la sottocartella indicata, senza `.git` e `node_modules`) in `skills/external/<owner>-<repo>/` e registra tutte le sue skill. Un pacchetto si aggiorna e si rimuove intero.

**Approvazione e secondo computer.** Installare dopo aver visto anteprima e analisi è la tua approvazione: l'hub la registra nel lock legata all'impronta (SHA-256) esatta dei file. Sull'altro computer, dopo `git pull`, se i file sono identici la skill si attiva senza rifare nulla; se sono diversi non si attiva e `doctor` lo segnala. Ciò che era installato prima delle approvazioni risulta "da rivedere": il pulsante **Analizza e approva** nella scheda Installa lo fa passare da SkillSpector e lo approva.

**NVIDIA SkillSpector.** Prima di essere scritto nell'hub (installazione e aggiornamento), ogni elemento preso da GitHub passa da [SkillSpector](https://github.com/NVIDIA/SkillSpector), che cerca prompt injection, furto di dati, script pericolosi e altri 70 schemi noti e dà un giudizio: `SAFE`, `CAUTION` o `DO_NOT_INSTALL`. Con la sicurezza su **Blocca** (predefinito) non si installa ciò che SkillSpector sconsiglia, né se l'analisi non riesce o se SkillSpector non è installato; con **Avvisa** vedi il giudizio ma decidi tu; con **Spento** non si analizza. Il giudizio resta scritto in `manifest.lock.json`. Nella scheda Installa puoi farlo analizzare già in anteprima (fino a 20 elementi alla volta); da terminale: `npm run add -- <link> --dry-run --scan --only nome`. L'analisi statica richiede qualche secondo per elemento; quella AI (da attivare nelle Impostazioni) richiede `SKILLSPECTOR_PROVIDER` configurato.

## Aggiornare AI Hub stesso

- **L'app scaricata** (`AI Hub.app`, `AI-Hub-Setup.exe`) controlla GitHub una volta al giorno per verificare nuove versioni e mostra un banner in alto: premi **Aggiorna ora**. Scarica l'aggiornamento, lo verifica rispetto al checksum pubblicato nella release e sostituisce solo i file inseriti dall'app stessa: **tutto ciò che hai modificato resta intatto**, mentre skill, memoria, impostazioni e collegamenti non vengono mai toccati. Poi chiudi e riapri AI Hub. In Impostazioni → *Aggiornamenti* puoi scegliere *Avvisami* (predefinito), *Aggiorna automaticamente* o *Non controllare mai* (nessuna richiesta automatica a GitHub).
- Un **clone git** continua a usare il pulsante GitHub descritto sotto. Una copia dal pacchetto `.zip` classico mostra solo il banner con il link alla pagina delle release.
- La prima versione capace di aggiornarsi da sola è la 0.1.3: i download precedenti richiedono un solo scaricamento manuale della nuova app.

## Tenere i computer allineati

**Questa parte è facoltativa** e spenta di default: attivala in Impostazioni → *Sincronizzazione tra computer* (o nella prima configurazione) se tieni l'hub in un tuo repository GitHub e lo usi su più di un computer. Allora Mac e Windows condividono lo stesso repository e si scaricano solo le differenze.

### Dall'interfaccia

Il pulsante **GitHub** in alto controlla da solo lo stato (quando apri l'interfaccia, ogni 5 minuti e quando torni sulla pagina) e cambia così:

| Pulsante | Significato | Cosa fai |
|---|---|---|
| **Aggiornato** (verde) | Questa copia e GitHub sono uguali. | Niente. |
| **↓ 3 novità** (ambra) | Dall'altro computer sono arrivate 3 modifiche su GitHub. | Clic, poi *Scarica le novità*. Si scarica solo se è un semplice avanzamento: non tocca le tue modifiche e non crea unioni. |
| **↑ da inviare** (blu) | Hai file modificati o modifiche già salvate che GitHub non ha. | Clic, controlla l'elenco, scrivi (se vuoi) un messaggio e premi *Salva e invia a GitHub*. |
| **Da unire** (rosso) | Le due copie hanno modifiche diverse. | Va risolto a mano (puoi chiedere a Claude Code, oppure `git pull --rebase` nel terminale). Da qui non unisco e non forzo mai. |
| **Non controllato** (grigio) | GitHub non risponde (offline) o non ha accettato l'accesso. | Il messaggio nella finestra dice quale dei due. |

Dopo uno scarico, la finestra propone di installare le novità nei tuoi strumenti AI (equivale a `npm run sync`) e ti avvisa se sono cambiate le dipendenze (allora esegui `npm run setup`).

L'invio parte **solo** quando premi il pulsante. Prima mostra esattamente cosa verrà salvato. Non invia mai se mancano novità da scaricare, non usa mai la forza (`--force`) e si rifiuta di inviare file che sembrano chiavi o segreti (`.env`, `*.pem`, `id_rsa`, `credentials.json`…): toglili dalla cartella o aggiungili a `.gitignore`.

### Da terminale

- `npm run update`: controlla e dice a che punto sei.
- `npm run update -- --pull`: scarica le novità (solo avanzamenti semplici).
- `npm run update -- --push`: mostra cosa invierebbe, chiede conferma, salva e invia. Con `--message "testo"` scegli il messaggio, con `--yes` non chiede conferma.

### Cose da sapere

1. **Primo accesso.** Se il repository del tuo hub è privato, la prima volta Git deve conoscere il tuo account GitHub (su Windows e Mac di solito si apre il browser per il login; in alternativa `gh auth login`). Se manca, il pulsante lo dice. I controlli in sottofondo sono fatti per non aprire finestre di accesso.
2. **Nome e email.** Per salvare modifiche Git deve sapere chi sei: `git config --global user.name "Il tuo nome"` e `git config --global user.email "la tua email"` (una volta sola per computer).
3. **Le skill installate dall'app desktop di Claude** vivono sul tuo account, non su disco: Git non può portarle con sé. Per averle nell'hub copiale in `skills/own/` o installale da GitHub.
4. Su **Windows** le cartelle delle skill sono collegate con *junction* (nessun permesso speciale). I file degli agenti richiedono i symlink (Modalità sviluppatore attiva): se non sono permessi vengono *copiati* e vanno risincronizzati dopo ogni modifica.
5. Se preferisci il terminale: `git add -A`, `git commit`, `git push` e `git pull` fanno le stesse cose. Con gli hook attivi (te lo propone `npm run setup`) il collegamento ai tuoi strumenti AI si rinnova da solo dopo ogni `git pull`.

## Comandi

Tutti i comandi si lanciano dalla cartella dell'hub. Questa tabella viene letta dagli script stessi.

| Comando | Cosa fa |
|---|---|
| `npm run start` | Local web interface for the hub. Zero dependencies: Node built-in modules only. |
| `npm run ui` | Local web interface for the hub. Zero dependencies: Node built-in modules only. |
| `npm run setup` | Guided setup of this computer: language, AI tools, security, programs (dependencies.json), git hooks, sync to your AI tools. |
| `npm run needs` | Programs required by skills and agents: shows what is missing and installs if Settings allow Claude. |
| `npm run guide` | Regenerate GUIDE.md and GUIDE.it.md with current hub state. |
| `npm run inventory` | Automated inventory: scans skills/ and agents/ and generates index/skillindex.json. |
| `npm run search` | Searchable catalog: find skills and agents by capability. |
| `npm run route` | Task routing: mode of operation, workflow, capabilities and skills to use (used by orchestrator). |
| `npm run usage` | Usage, estimated token consumption, and recommendations for each skill and agent (updates counts for this computer). |
| `npm run memory` | Hub memory: search, save and update SSD notes in memory/, plus inspect ROM/RAM/SSD layers and manage RAM sessions. |
| `npm run fs` | Unix-style logical filesystem over AI-Hub knowledge (/context and /memory: ROM, RAM, SSD). |
| `npm run context` | Progressive-disclosure Context Engine CLI: discovers, ranks, budgets and extracts excerpts for a task. |
| `npm run models` | Model assignment configuration (Single Model, Multi Model, Hybrid) + per-project profiles across supported AI tools. |
| `npm run evaluate` | Continuous evaluation: records metrics for a task (self-critique scores, gate, retries) and shows report. |
| `npm run team` | Agent and skill teams by domain (teams.json): listing, role breakdown, members, suggestions for a new team. |
| `npm run doctor` | Pre-flight check: tools, dependencies, duplicates, conflicts, integrity of installed files. |
| `npm run add` | Installs, updates, and removes skills and agents from GitHub. Tracked in manifest.lock.json. |
| `npm run link` | Agent → skill links and categories. Saved to registry.json (versioned). |
| `npm run sync` | Installs the hub's skills and agents into your AI tools (Claude Code, Codex, Antigravity CLI, OpenCode), on Mac, Windows and Linux. |
| `npm run update` | Syncs the hub with GitHub: checks for updates, pulls them (without reinstalling), and pushes your changes. |
| `npm run shortcut` | Creates a desktop shortcut that opens the hub interface on double click (Windows and Mac). |
| `npm run setup-hooks` | Attiva gli hook git: dopo ogni "git pull" il collegamento a Claude si rinnova da solo. |
| `npm run package:mac` | Builds the downloadable apps. Output goes to dist/. Needs Node >= 22 and internet (it downloads Node once, checks its |
| `npm run package:win` | Builds the downloadable apps. Output goes to dist/. Needs Node >= 22 and internet (it downloads Node once, checks its |
| `npm run test` | Esegue i test automatici (prima di ogni commit). |

Prima di un commit: `npm test`.

## Stato attuale dell'hub

### Le tue skill e i tuoi agenti

- **Skill `acceptance-criteria`** — Define measurable, testable success criteria before starting work, so completion is clear and verifiable.
- **Skill `decision-record`** — Log a significant decision with context, options, choice, and consequences so it is not reopened without reason.
- **Skill `hub-manager`** — Manages the hub of skills and agents: install, update, remove, link to agents, categorize, rebuild inventory, and sync AI systems.
- **Skill `memory`** — Recall and save decisions, lessons, and metrics across sessions.
- **Skill `orchestrator`** — Lead skill to use FIRST before tackling any multi-step goal in any domain (app/web development, video, social content, security, marketing,…
- **Skill `quality-gate`** — Check a deliverable against its acceptance criteria with real evidence before closing or proceeding, resulting in pass, fail, or blocked wi…
- **Skill `report-pdf`** — Generate a comprehensive, detailed, and elegant PDF report reconstructing the entire project journey from concept through development, arch…
- **Skill `self-critique`** — Honest retrospective with a per-dimension score on the result, skills, agents, and workflow used.
- **Skill `source-verification`** — Check claims against reliable, dated sources, separating verified facts, assumptions, and opinions, and reporting the date and limits of ea…
- **Skill `structured-handoff`** — Compact, reference-based summary to pass work to another agent or phase without dumping context.
- **Skill `task-intake`** — Clarify goal, scope, size and risk of a new request and choose the lightest way to do it.
- **Agente `implementer`** — Makes a focused change to code, documents or configuration following an agreed plan, with tests and a short report.
- **Agente `planner`** — Turns a vague or large request into a short plan with acceptance criteria, before any work starts.
- **Agente `researcher`** — Finds and checks information from reliable, dated sources and separates verified facts from assumptions.
- **Agente `reviewer`** — Checks a result against its acceptance criteria with real evidence and gives a clear pass, fail or blocked, then an honest per-point critiq…

### Installati da GitHub

_Nessuno ancora. Incolla un link GitHub nella scheda **Installa** o usa `npm run add -- <link>`._

### Collegamenti agente → skill

- `agent:implementer` → `skill:structured-handoff` (scelto in registry.json)
- `agent:planner` → `skill:acceptance-criteria` (scelto in registry.json)
- `agent:planner` → `skill:decision-record` (scelto in registry.json)
- `agent:planner` → `skill:task-intake` (scelto in registry.json)
- `agent:researcher` → `skill:memory` (scelto in registry.json)
- `agent:researcher` → `skill:source-verification` (scelto in registry.json)
- `agent:reviewer` → `skill:quality-gate` (scelto in registry.json)
- `agent:reviewer` → `skill:self-critique` (scelto in registry.json)

### Segnalazioni

✔ Nessuna segnalazione.

## Se qualcosa non funziona

| Problema | Cosa fare |
|---|---|
| Il tuo strumento AI non vede una skill | `npm run sync`, poi riavvia lo strumento. Controlla nella scheda Sistema che sia attivo e che il suo sync risulti attivo. |
| "SkillSpector non è installato" quando installi | `npm run setup` installa `uv` e poi SkillSpector. L'hub lo trova anche se il terminale non lo vede ancora (cerca nella cartella di uv, `~/.local/bin`). Per usarlo anche dal terminale: `uv tool update-shell` e poi un terminale nuovo. In alternativa scegli "Avvisa" o "Spento" nelle Impostazioni. |
| "Scarica le novità" dice che dei file locali verrebbero sovrascritti | `GUIDE.it.md` si sistema da sola (è generata). Per altri file (es. `registry.json`) le modifiche sono tue: salvale e inviale prima, oppure chiedi a Claude Code di unirle. Non cancellare nulla a mano. |
| `doctor` dice "contenuto diverso da quello approvato" | I file di un elemento esterno sono cambiati dopo l'approvazione: non viene attivato. Se il cambiamento è voluto, rianalizzalo e approvalo (scheda Installa o `npm run add -- --approve nome`), altrimenti reinstallalo dal suo link. |
| Una skill copiata a mano risulta "copiata a mano" | Non ha provenienza né approvazione: reinstallala dal suo link (se usa file condivisi, come pacchetto completo) e poi cancella la cartella copiata. |
| `doctor` dice "comando non installato" | Lancia `npm run setup`: se il programma è noto lo installa, altrimenti installalo a mano e riapri il terminale. |
| Due elementi hanno lo stesso nome | `doctor` lo segnala e il sync salta entrambi finché non ne rinomini uno. |
| Su Windows i file degli agenti sono copie | Attiva la Modalità sviluppatore di Windows e rilancia `npm run sync`, oppure risincronizza dopo ogni modifica. |
| L'interfaccia non si apre | Se la porta 4173 è occupata l'interfaccia prova da sola le successive e scrive l'indirizzo giusto nel terminale; per sceglierla tu: `npm start -- --port 4200`. |
| Dopo `git pull` l'elenco non cambia | Il catalogo si rigenera da solo; se vuoi forzarlo: `npm run inventory`. |

## Sicurezza in sintesi

- L'installer non copia symlink, rifiuta nomi pericolosi, non esegue nulla di ciò che scarica e non attiva nulla finché non fai il sync.
- Lo script di setup installa solo programmi elencati in `dependencies.json`, mai comandi scelti da una skill, e mostra la riga prima di eseguirla. Il tuo assistente AI può farlo da solo (`npm run needs`) solo se lo permetti nelle Impostazioni, con gli stessi limiti.
- Ogni skill o agente da GitHub passa da NVIDIA SkillSpector prima di essere installato o aggiornato; in modalità "Blocca" ciò che è sconsigliato, non analizzabile o non analizzato non entra nell'hub.
- Le skill di terzi sono dati non fidati: né l'orchestrator né gli script eseguono ciò che dicono solo perché lo dicono.
- Nessuna azione irreversibile (push, installazione da link, rimozione) parte senza una tua conferma esplicita.
