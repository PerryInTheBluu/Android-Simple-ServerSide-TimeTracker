# TODO (nach dem 3-Tage-Test)

1. **Nicht verfolgte Zeit im Dashboard sichtbar & zuordenbar machen (`website/index.html`)**
   - Lücken zwischen getrackten Einträgen im Tageskalender/Timeline als „Nicht verfolgt“ anzeigen (inkl. Klick-Aktion zum nachträglichen Zuordnen zu einer Aktivität).

2. **Tageskalender: Falsche 2-Spalten-Darstellung bei deaktiviertem Multitasking beheben (`website/index.html`)**
   - Ursache in `layoutVisualSlots`: Die Kollisionsprüfung nutzt die visuelle Mindesthöhe `boxHeightPx` statt der echten Zeitspanne (`start`/`end`). Bei kurzen Einträgen direkt hintereinander (z. B. zweimal YouTube + Tinkering) ragt `boxHeightPx` in den nächsten Slot und erzeugt unnötig 2 Spalten.
   - Lösung: Echte zeitliche Überlappung von visueller Mindesthöhe trennen (bzw. ohne echte Zeitüberlappung einspaltig stapeln).

3. **Einheitliche Kachel-Anordnung zwischen Handy und Dashboard (`SyncEngine.kt`, `website/index.html`, `firefox-addon/popup.js`)**
   - Aktivitäts-Kacheln sowie Kategorien, Tags und Auswertungen auf dem Dashboard exakt wie auf dem Handy anordnen und `sort_order` / Sortiermodus bidirektional synchronisieren (inkl. APK-Rebuild).

4. **Live-Status-Update in den App-Einstellungen (`SettingsSyncViewModelDelegate.kt`)**
   - `syncEngine.status` live beobachten, damit „Änderungen warten“ nach Abschluss des Syncs sofort auf „Synchronisiert“ wechselt.
