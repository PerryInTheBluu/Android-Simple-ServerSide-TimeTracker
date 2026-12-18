## To-dos & director

- Offene Aufgaben liegen zentral in `/home/piusd/Projekte/director` (Branch `vibe`), nicht in diesem Repo. Uebersicht: `PROJECTS.md` Sektion 4.
- Vor Arbeiten am Projekt: Trigger `ptd` (Skill `projekt-todos`) scannt die offenen Punkte dieses Projekts; Gesamt-Sweep Inbox/Alle: `sweep`.
- Aenderungen an To-dos: `git -C /home/piusd/Projekte/director pull --rebase origin vibe`, dann `/home/piusd/Projekte/director/scripts/director-sync.sh "<msg>"`.
- Token-effizient: nie alle `to-do_*.md` voll lesen, nur `grep -n '^- \[ \]' <datei>`.
