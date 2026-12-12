# Simple Time Tracker – Firefox Add-on

Kompaktes Firefox-Add-on für:
- **Live-Status** in der Toolbar-Badge (`12m`) und im Popup (was läuft gerade + Live-Uhr + 1-Klick-Stopp)
- **Schnellstart** per 1-Klick-Kacheln (inkl. optionaler Notiz und Start-Offset `Sofort`, `-5m`, `-15m`, `-30m`), sortiert nach der Server-Reihenfolge (`sort_order`)
- **Dashboard-Button** (`Dashboard ↗`): öffnet `https://time.ts.piusdischinger.com` mit einem Klick in einem **neuen Tab**

## In Firefox laden (sofort nutzbar)

1. In Firefox `about:debugging#/runtime/this-firefox` öffnen.
2. Auf **Temporäres Add-on laden…** klicken.
3. Die Datei `firefox-addon/manifest.json` auswählen.
4. Auf das neue Time-Tracker-Symbol in der Toolbar klicken, unter **⚙** mit Benutzername + Passwort anmelden (oder vorhandenes Bearer-Token einfügen).

*(Optional für dauerhafte Installation: Den Inhalt von `firefox-addon/` als `.zip` packen und über `about:addons` oder Mozilla AMO signiert installieren.)*
