# Coordinator-Hinweis — Auto-Close: ABGESCHLOSSEN

Stand: 2026-12-18 — **verifiziert und gemerged**

## Ergebnis
- Auto-Close funktioniert als komplette Wunsch-Funktion: Öffnen per Overlay UND Add-on, Schließen bei Aktivitätswechsel innerhalb Grace-Period, Multi-Window (alle `stt_autoclose=1`-Tabs).
- Ursache des ursprünglichen Problems: Timer-Poll ohne API-Token. Fix: Token per URL an Dashboard übergeben (inzwischen auf URL-Fragment `#token=` umgestellt).

## Erledigt
- Branch `feat/autoclose-token-fix` in `dev` gemerged (Commit `d69d829de`).
- Website redeployt: Debug-Buttons entfernt, Token-Fix aktiv (Commit `12c8d4f46` + Deploy).
- Close-Mechanik verifiziert (Message-Kette intakt).

## Noch zu tun (Release)
- Add-on final bauen/veröffentlichen (`manifest.json` auf `2.0.8` ist in Commit `978df4149` committet; Release nur nach ausdrücklicher Freigabe).
- Worktree `/tmp/wt-autoclose-fix` und Branch `feat/autoclose-token-fix` können entfernt werden (gemerged).
