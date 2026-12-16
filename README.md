# 🦶 Feet Fame – Social-Media-Dashboard

Ein Dashboard für alle Social-Media-Kanäle an einem Ort:

- **Übersicht:** Aufrufe, Abonnenten/Follower, Likes, Kommentare, Shares und Interaktionsrate, mit Filter **1 Tag / 7 Tage / 28 Tage** und Vergleich zum Zeitraum davor. Dazu ein Diagramm nach Kanal und eine Tabelle je Kanal.
- **Veröffentlichen:** Ein Bild oder Video plus Text auf allen gewählten Kanälen gleichzeitig, mit Zeichenlimit je Plattform und Status je Kanal.
- **Kanäle:** Mehrere Konten verbinden oder trennen.
- **Verlauf:** Die letzten veröffentlichten Beiträge.

Kanäle: YouTube, Instagram, TikTok, Facebook, X, LinkedIn.

## Wichtig: Demo-Modus

Die Seite ist eine einzelne statische Datei (`index.html`) und läuft auf GitHub Pages. **Im Demo-Modus (Standard) sind alle Zahlen Beispieldaten, und es wird nichts wirklich gepostet.**

Echte Kanäle lassen sich nicht allein im Browser verbinden. Jede Plattform verlangt eine registrierte App mit geheimem Schlüssel, einen OAuth-Login über einen Server und serverseitig gespeicherte Tokens. Dafür braucht es ein kleines Backend. Die Seite ist dafür vorbereitet: Setze oben im Skript `API_BASE` auf die Adresse deines Backends, dann spricht sie statt der Demo-Daten diese Schnittstelle an (der echte Modus ist noch ungetestet):

| Aufruf | Zweck | Antwort |
|---|---|---|
| `GET /channels` | Verbundene Kanäle | `{"connected": ["youtube", "tiktok"]}` |
| `GET /auth/{plattform}?return=URL` | Startet den OAuth-Login, leitet danach zu `return` zurück | Weiterleitung |
| `DELETE /channels/{plattform}` | Kanal trennen | `{}` |
| `GET /stats?range=1\|7\|28&platforms=a,b` | Kennzahlen | siehe unten |
| `POST /posts` (multipart: `caption`, `platforms`, `media`) | Auf allen Kanälen posten | `{"results": [{"platform": "x", "ok": true, "url": "…"}]}` |

`/stats` liefert `{"rows": {"<id>": {"cur": T, "prev": T, "followers": n}}, "series": [{"label": "10.12.", "vals": {"<id>": views}}]}`. `T` ist `{views, likes, comments, shares, gain}` für den gewählten Zeitraum (`cur`) und den Zeitraum davor (`prev`). Bei `range=1` besteht `series` aus 24 Stunden, sonst aus einem Eintrag pro Tag.

Das Backend muss CORS mit Cookies für die Seiten-Adresse erlauben und die Plattform-Tokens selbst speichern, nie im Browser.
