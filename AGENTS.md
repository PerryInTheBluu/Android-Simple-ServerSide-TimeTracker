## To-dos & director

- Offene Aufgaben liegen zentral in `/home/piusd/Projekte/director` (Branch `vibe`), nicht in diesem Repo. Uebersicht: `PROJECTS.md` Sektion 4.
- Vor Arbeiten am Projekt: Trigger `ptd` (Skill `projekt-todos`) scannt die offenen Punkte dieses Projekts; Gesamt-Sweep Inbox/Alle: `sweep`.
- Aenderungen an To-dos: `git -C /home/piusd/Projekte/director pull --rebase origin vibe`, dann `/home/piusd/Projekte/director/scripts/director-sync.sh "<msg>"`.
- Token-effizient: nie alle `to-do_*.md` voll lesen, nur `grep -n '^- \[ \]' <datei>`.

## Agent-Workflow (Cleanup & Feature-Branches)

Beim Arbeiten mit mehreren Agents (z. B. Cleanup, parallele Features):

1. **Ein Feature-Branch pro Thema** — jeder Agent arbeitet auf einem eigenen Branch von `dev`:
   ```bash
   git checkout dev && git pull
   git checkout -b feat/<thema>
   ```
2. **Agents mergen NICHT selbst in `dev`** — sie pushen nur ihren Branch:
   ```bash
   git push origin feat/<thema>
   ```
3. **Coordinator merged am Ende** — ein einzelner Durchgang merged alle Branches in `dev` in kontrollierter Reihenfolge.
4. **Klare Ownership** — jeder Agent owns genau ein Thema/Verzeichnis, keine Ueberschneidungen.

Beispiel-Themen fuer Cleanup:
- `feat/cleanup-test-fix` — Test-Anpassungen committen
- `feat/cleanup-gitignore` — `.vscode/` und aehliches ignorieren
- `feat/cleanup-upstream` — Branch-Tracking korrigieren
