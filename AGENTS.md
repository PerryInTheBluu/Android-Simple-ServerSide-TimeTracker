## To-dos & director

- Offene Aufgaben liegen zentral in `/home/piusd/Projekte/director` (Branch `vibe`), nicht in diesem Repo. Uebersicht: `PROJECTS.md` Sektion 4.
- Vor Arbeiten am Projekt: Trigger `ptd` (Skill `projekt-todos`) scannt die offenen Punkte dieses Projekts; Gesamt-Sweep Inbox/Alle: `sweep`.
- Aenderungen an To-dos: `git -C /home/piusd/Projekte/director pull --rebase origin vibe`, dann `/home/piusd/Projekte/director/scripts/director-sync.sh "<msg>"`.
- Token-effizient: nie alle `to-do_*.md` voll lesen, nur `grep -n '^- \[ \]' <datei>`.

## Agent-Workflow (Worktrees für parallele Agents)

Wenn mehrere Agents parallel arbeiten (z. B. Cleanup, Features), **jeder Agent in eigenem Git-Worktree**:

```
Haupt-Worktree (bleibt auf dev)     /tmp/wt-<agent> (eigener Branch)
     │                                      │
  Coordinator                           Agent X
  merged am Ende                        pusht feinen Branch
```

### Setup pro Agent

```bash
# 1. Feature-Branch von dev erstellen
cd /home/piusd/Projekte/Android-Simple-ServerSide-TimeTracker
git checkout dev && git pull
git branch feat/<thema>

# 2. Worktree anlegen (eigenes Verzeichnis, kein Branch-Switch im Haupt-Worktree)
git worktree add /tmp/wt-<thema> feat/<thema>

# 3. Agent oeffnet /tmp/wt-<thema> im Editor und arbeitet dort
#    → kein Branch-Wechsel im Haupt-Fenster noetig
```

### Regeln

1. **Haupt-Worktree bleibt auf `dev`** — keine Branch-Switches im Haupt-Fenster
2. **Jeder Agent owns einen Worktree** unter `/tmp/wt-<thema>` mit eigenem Branch
3. **Agents mergen NICHT selbst in `dev`** — sie pushen nur ihren Branch
4. **Coordinator merged am Ende** — via Pull Request auf GitHub (`dev` ist durch Repository-Rule vor direktem Push geschuetzt; Merge-Commits sind erlaubt)
5. **Klare Ownership** — jeder Agent owns genau ein Thema/Verzeichnis

### Branch-Zustandsprüfung vor Arbeitsbeginn (Subagents)

Vor jeder Arbeitsaufnahme prüft der Agent Branch **und** Worktree:

- **Fehlt Branch/Worktree:** Feature-Branch von aktuellem `dev` anlegen und Worktree nach obigem Setup anlegen, dann arbeiten.
- **Branch + Worktree vorhanden und aktuell** (keine neuen Commits in `dev` seit Branch-Erstellung): ausschließlich in diesem Worktree arbeiten, committen und Branch pushen. Nicht selbst in `dev` mergen.
- **Branch veraltet** (`dev` hat seit Branch-Erstellung neue Commits): nicht eigenmächtig rebasen — kurz beim Coordinator/User nachfragen, was zu tun ist. Ausnahme: offensichtliche, triviale Fälle (z. B. reine Doku-/Config-Updates ohne fachlichen Konflikt).

### Aufräumen nach Merge (Coordinator-Pflicht)

Der Coordinator (Haupt-Agent) integriert nach Abschluss **via Pull Request**: PR `feat/<thema>` → `dev` auf GitHub oeffnen und mergen, dann Branch und Worktree entfernen, damit der naechste Agent sauber anfangen kann:

```bash
git worktree remove /tmp/wt-<thema>
git branch -d feat/<thema>
git push origin --delete feat/<thema>   # remote nur nach Freigabe
```

### Mehrere Maschinen (Laptop/PC)

- Vor der Arbeit auf **jeder** Maschine: `git pull` (dev aktuell) und `git status` — Working Tree sauber halten, nichts Uncommitted liegen lassen.
- `/tmp`-Worktrees sind **maschinenlokal und fluechtig** (Reboot loescht sie haeufig). Gemeinsame Basis sind die Branches auf GitHub.
- Branches wandern per Push/Pull mit; Worktrees werden pro Maschine neu angelegt: `git fetch` + `git worktree add /tmp/wt-<thema> feat/<thema>`.

Beispiel-Themen:
- `feat/cleanup-test-fix` — Test-Anpassungen
- `feat/cleanup-gitignore` — `.vscode/` und aehnliches ignorieren
- `feat/cleanup-upstream` — Branch-Tracking korrigieren

## Coordinator-Notizen

Vor jedem Merge: `COORDINATOR-HINWEIS.md` lesen (falls vorhanden) und offene Punkte pruefen.

### Aktiv

- Keine offenen Coordinator-Punkte (Stand 2026-12-19). Auto-Close ist verifiziert und gemerged (siehe `COORDINATOR-HINWEIS.md`).
- `COORDINATOR-HINWEIS.md` und die Agent-Auftrag-Dateien unter `website/todo-flow/` sind committet.
