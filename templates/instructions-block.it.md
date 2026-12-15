## Hub di skill e agenti (ai-hub)

L'hub è in `{{HUB_ROOT}}` (gli script sono in `{{HUB_ROOT}}/scripts`).
Per ogni obiettivo non banale usa per prima la skill `orchestrator`: cerca da sola nel catalogo le skill e gli agenti giusti, verifica strumenti e rischi, poi esegue. Non aspettare che l'utente indichi quale skill o agente usare.
Per installare, assegnare, aggiornare o sincronizzare skill e agenti (link GitHub inclusi) usa la skill `hub-manager`.
Se a una skill o a un agente manca un programma, esegui `node "{{HUB_ROOT}}/scripts/needs.mjs" <nomi> --install`: installa solo se l'utente lo ha permesso nelle Impostazioni dell'hub; se esce con codice 3 il permesso è spento e devi chiedere all'utente.
