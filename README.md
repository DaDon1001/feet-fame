# 🦶 Feet Fame – Social-Media-Dashboard

Ein Dashboard für alle Social-Media-Kanäle an einem Ort:

- **Übersicht:** Aufrufe, Abonnenten/Follower, Likes, Kommentare, Shares und Interaktionsrate, mit Filter **1 Tag / 7 Tage / 28 Tage** und Vergleich zum Zeitraum davor. Dazu ein Diagramm nach Kanal und eine Tabelle je Kanal.
- **Veröffentlichen:** Ein Bild oder Video plus Text auf allen gewählten Kanälen gleichzeitig, mit Zeichenlimit je Plattform und Status je Kanal.
- **Kanäle:** Mehrere Konten verbinden oder trennen.
- **Verlauf:** Die letzten veröffentlichten Beiträge.

Kanäle: YouTube, Instagram, TikTok, Facebook, X, LinkedIn.

## Zwei Betriebsarten

| | Demo (Standard) | Mit Backend |
|---|---|---|
| Wo | `index.html` allein, z. B. GitHub Pages | `backend/` auf einem Server, der auch die Seite ausliefert |
| Zahlen | Beispieldaten | echte Zahlen der Plattformen |
| Posten | simuliert, es wird nichts gesendet | echt |

Im Demo-Modus zeigt die Seite oben einen gelben Hinweis. GitHub Pages kann nur den Demo-Modus, weil es keinen Server ausführt. Das Backend ist ein eigenes Programm, das du bei einem Hoster laufen lässt (siehe unten).

## Backend

Node.js ab Version 22.9, ein einziges Paket (`busboy`). Das Backend

- schützt das Dashboard mit einem Passwort (Cookie, 7 Tage gültig),
- führt den OAuth-Login bei jeder Plattform durch und speichert die Zugangstokens **verschlüsselt** (AES-256-GCM),
- holt täglich (Standard alle 6 Stunden) die Statistiken und speichert sie,
- veröffentlicht Beiträge parallel auf allen gewählten Kanälen,
- liefert `index.html` selbst aus, damit Seite und Schnittstelle dieselbe Adresse haben (kein CORS, keine Cookies von Drittseiten).

### Starten

```bash
cd backend
npm install
cp .env.example .env      # SECRET, ADMIN_PASSWORD und PUBLIC_URL ausfüllen
npm start
```

Danach `PUBLIC_URL` im Browser öffnen und mit `ADMIN_PASSWORD` anmelden. Tests: `npm test` (alle laufen ohne Netzwerk und ohne Zugangsdaten).

### Auf einem Server betreiben

- Ein Hoster, der dauerhaft Node-Programme laufen lässt (z. B. Render, Fly.io, Railway oder ein eigener Server).
- `DATA_DIR` muss auf einem **dauerhaften Speicher** liegen, sonst gehen Verbindungen und Statistik bei jedem Neustart verloren.
- `PUBLIC_URL` muss die echte, öffentliche **https**-Adresse sein. Instagram und Facebook laden die Dateien von dort herunter.
- Das Passwort ist die einzige Zugangssperre. Nimm ein langes, einmaliges Passwort. Wer es kennt, kann auf all deinen Kanälen posten.

### Die Plattformen einrichten

Jede Plattform verlangt, dass du selbst eine App registrierst und die Zugangsdaten in `.env` einträgst. Als Redirect-Adresse trägst du dort `PUBLIC_URL/api/auth/<plattform>/callback` ein, z. B. `https://dashboard.example.com/api/auth/youtube/callback`. Nicht eingerichtete Plattformen zeigt das Dashboard als „nicht eingerichtet“ an.

| Plattform | Entwicklerportal | Posten | Statistik | Einschränkungen |
|---|---|---|---|---|
| YouTube | Google Cloud Console (YouTube Data API + Analytics API) | nur Video | Aufrufe, Likes, Kommentare, Shares, Abos je Tag | Uploads sind privat, bis Google die App geprüft hat |
| Instagram | Meta for Developers | Bild oder Video (als Reel) | Aufrufe, Likes, Kommentare, Shares je Tag | Geschäftskonto, mit Facebook-Seite verbunden; Meta-App-Prüfung für fremde Konten |
| Facebook | Meta for Developers (gleiche App) | Text, Bild, Video | nur Aufrufe und Follower | Seite (keine privaten Profile) |
| TikTok | TikTok for Developers | nur Video | Gesamtzahlen, Tageswerte aus Differenzen | Posts sind „nur für mich“, bis TikTok die App geprüft hat |
| X | developer.x.com | Text, Bild | Gesamtzahlen der letzten 100 Beiträge | kostenpflichtige API-Stufe nötig; kein Video |
| LinkedIn | LinkedIn Developers (Produkt „Share on LinkedIn“) | Text, Bild | keine | persönliches Profil, kein Video |

Wo eine Plattform keine Zahlen liefert, zeigt das Dashboard „–“ und nennt den Grund unter der Tabelle. Tageswerte für Plattformen ohne Tagesverlauf entstehen aus täglichen Schnappschüssen. Sie sind also erst nach einigen Tagen aussagekräftig, und der Vergleich mit dem Zeitraum davor braucht entsprechend lange.

### Wichtig zum Stand

Die Anbindungen sind nach der Dokumentation der Plattformen geschrieben, aber **noch nicht gegen die echten Dienste getestet**, weil dafür deine App-Zugangsdaten nötig sind. Getestet ist alles andere: Anmeldung, verschlüsselte Ablage, Statistikberechnung, Upload, parallele Veröffentlichung, Fehlerbehandlung je Kanal sowie die Anfragen an jede Plattform gegen einen lokalen Mock-Server (Datei-Streaming, Upload in Teilen, Header, Textmaskierung). Die Plattformen ändern ihre Schnittstellen häufig, vor allem Meta (Statistik-Kennzahlen, Versionsnummer) und LinkedIn (Versionsnummer). Wenn ein Kanal nach der Verbindung Fehler meldet, steht die Meldung der Plattform im Status beim Posten bzw. im Server-Log. Der erste Test sollte immer ein unwichtiger Beitrag sein.

### Schnittstelle

Alle Aufrufe außer `login` und `health` brauchen das Anmelde-Cookie.

| Aufruf | Zweck |
|---|---|
| `POST /api/login` `{password}` / `POST /api/logout` | Anmelden und Abmelden |
| `GET /api/channels` | `{connected, configured, handles, missing, unavailable}` |
| `GET /api/auth/{plattform}` | startet den OAuth-Login (Weiterleitung) |
| `DELETE /api/channels/{plattform}` | Kanal trennen, Zugang und Statistik löschen |
| `GET /api/stats?range=1\|7\|28&platforms=a,b` | `{rows, series, windowDays}`; „1 Tag“ ist gestern, die Serie zeigt dann 7 Tage |
| `POST /api/posts` (multipart: `caption`, `platforms`, `media`) | Veröffentlichen, Antwort `{results: [{platform, ok, url?, note?, error?}]}` |
| `GET /api/health` | Lebenszeichen (ohne Anmeldung) |
