# Notifierr

Lokale Web-App für den Weg von der Seerr-Anfrage bis zur abspielbaren Datei. Telegram und beliebig viele ausgehende JSON-Webhooks haben eigene Ereignisfilter. Die Anwendung läuft unabhängig vom Fernseher. Es gibt keine Änderungen an Moonbest oder dem bereits belegten Seerr-Webhook.

## Lokal starten

Du brauchst Node.js ab 24.4 mit npm. Es gibt keine zusätzlichen Pakete. Node.js kann beim Start einen Hinweis zum experimentellen SQLite-Modul ausgeben.

| Befehl im Projektordner | Wirkung |
| --- | --- |
| `npm run demo` | [Demo auf Port 4863](http://127.0.0.1:4863) mit flüchtigen Beispieldaten, ohne externe Aufrufe |
| `npm start` | [Lokale App auf Port 4862](http://127.0.0.1:4862) mit `data/notifierr.sqlite` |
| `npm test` | Tests mit Fixtures und lokalem HTTP-Empfänger |

In PowerShell geht bei gesperrten Skripten auch `npm.cmd`. Der Prozess muss laufen, der Browser darf geschlossen werden. `Strg+C` beendet einen im Terminal gestarteten Prozess.

In der Demo bringt **Schritt simulieren** die erste offene Anfrage eine Stufe weiter. Öffne eine andere Anfrage und benutze dort denselben Knopf, um gezielt diese Anfrage fortzusetzen. Ein Klick auf eine Meldung öffnet Zustellstatus, Telegram-Vorschau und JSON. Beim Neustart der Demo gehen ihre Änderungen verloren. Verwende dort nur Testwerte.

## Einrichten

1. Öffne die lokale App. Unter **Quellen** gib für jeden Dienst die Basis-URL inklusive eines eventuellen Pfadpräfixes und den jeweiligen API-Schlüssel ein. Den API-Pfad ergänzt Notifierr. Die URL muss vom Notifierr-Prozess erreichbar sein. Prüfe jede gespeicherte Quelle über **Verbindung testen**.
2. **Seerr** ist erforderlich. Der API-Schlüssel bestimmt die sichtbaren Anfragen. **Radarr** liefert Filmstatus, **Sonarr** Serienstatus. Für genauere Zeitangaben kannst du **SABnzbd** zusätzlich zu Radarr oder Sonarr anbinden. Pro Dienst wird eine Instanz unterstützt. Bestehende Benachrichtigungseinstellungen der Dienste bleiben erhalten.
3. Nach dem Speichern einer Quelle startet automatisch ein Abruf, sobald Seerr aktiviert ist. Die letzten 50 Anfragen bilden den Ausgangsstand. Für diesen ersten Abruf werden keine Nachrichten gesendet. Vor der ersten neuen Anfrage den erfolgreichen Abgleich in der Übersicht abwarten.
4. Unter **Telegram** einen eigenen Bot über [@BotFather](https://t.me/BotFather) erstellen und dem Bot im gewünschten Chat eine Nachricht schicken. Für private Chats die numerische Chat-ID eintragen. Du findest sie beim Empfang eines Updates unter `message.chat.id`. Für einen Kanal kann auch `@Kanalname` verwendet werden, wenn der Bot dort senden darf. Wähle die Ereignisse aus und speichere. [Telegram Bot API](https://core.telegram.org/bots/api#sendmessage)
5. Unter **Webhooks** über **Webhook hinzufügen** einen Namen, eine Ziel-URL und bei Bedarf ein Bearer-Token eintragen. Wähle die Ereignisse für jedes Ziel separat. **Test senden** sendet in der lokalen App eine echte Testnachricht an das gespeicherte Ziel, auch wenn es für reguläre Meldungen deaktiviert ist.
6. Im **Verlauf** findest du die letzten 300 Ereignisse. Wähle ein Ereignis für Zustellung und Vorschau. Die lokale Datenbank bewahrt die letzten 5.000 Ereignisse und offene Zustellungen auf. Wenn du Seerr entfernst, werden lokale Anfragen und der Verlauf gelöscht. Das Bearbeiten oder Entfernen eines Empfängers bricht seine ausstehenden Zustellungen ab.

**Zugriff und Daten.** Standardmäßig bindet die lokale App nur an `127.0.0.1`. Ohne Passwort kann jeder mit lokalem Zugriff Einstellungen ändern, Testnachrichten senden und den Verlauf lesen. Setze `ADMIN_PASSWORD` vor dem Start für die Anmeldung als `admin`. Für einen anderen `HOST` ist das Passwort Pflicht. Mit `PORT` kannst du den Port ändern. Zugangsdaten stehen in der SQLite-Datei im Klartext. Schütze Datenverzeichnis und Sicherungen entsprechend. Die App liefert gespeicherte API-Schlüssel, Tokens und vollständige Webhook-URLs nicht an den Browser zurück. Verwende nur vertrauenswürdige Ziele. Alle aktivierten Empfänger erhalten die ausgewählten Ereignisse aller erfassten Nutzer. Es gibt keine Zuordnung zu einzelnen Profilen.

## Übersicht und automatische Abfragen

Gelb steht für alle laufenden Schritte einschließlich **Importiert**, Grün ausschließlich für **Abspielbereit** und Rot für Fehler oder abgelehnte Anfragen. Die Filter zeigen die Anzahl je Status. Neu abgeschlossene Anfragen bleiben 24 Stunden in der Übersicht und anschließend im Verlauf, solange die Ereignisse vorliegen. Telegram verwendet farbige Punkte vor dem Titel. Das JSON-Format bleibt davon unberührt.

Der Server fragt alle 15 Sekunden ab und prüft die Versandwarteschlange alle 1,2 Sekunden. Er benötigt dafür kein geöffnetes Browserfenster. Je Ziel wird pro Durchlauf eine Meldung abgearbeitet. Langsame Antworten und ausstehende Wiederholungen können den Versand verzögern. Nach einer Änderung während eines Abrufs folgt sofort ein neuer Abruf mit der aktualisierten Konfiguration.

Die sichtbare Webseite lädt alle 5 Sekunden sowie bei Rückkehr zum Tab den lokalen Stand. **Aktualisieren** stößt einen zusätzlichen Serverabruf an. Eine laufende Abfrage wird dabei weiterverwendet. Der Zeitstempel in der Übersicht zeigt den letzten erfolgreichen Seerr-Abgleich. Bleibt er länger als 45 Sekunden unverändert, zeigt die Übersicht eine Verzögerung an. Bei einer fehlenden Meldung im Verlauf das Ereignis öffnen und die Zustellung sowie die Ereignisfilter des Ziels prüfen.

## Status und Grenzen

| Ereignis | Signal |
| --- | --- |
| `requested`, `approved`, `declined` | Anfrage und Freigabe in Seerr |
| `searching` | Sichtbarer Suchauftrag mit passender Medien-ID in Radarr oder Sonarr |
| `found` | Release in der Warteschlange oder als Grab im Verlauf erkannt |
| `downloading` | Aktiver Download, mit Prozentwert und Restzeit falls verfügbar |
| `progress` | Neu erreichte Stufe bei 25, 50 oder 75 Prozent. Bei Sprüngen wird nur der neueste Stand gemeldet |
| `downloaded` | Download abgeschlossen oder in Nachbearbeitung |
| `importing`, `imported` | Importstatus oder bestätigter Import in Radarr oder Sonarr |
| `ready` | Seerr erkennt das Medium oder alle angefragten Staffeln in der gewählten Qualität als verfügbar |
| `failed` | Anfrage, Download oder Import fehlgeschlagen bzw. zu prüfen |
| `test` | Manuell gesendeter Verbindungstest |

Kurze Zwischenzustände können zwischen zwei Abfragen liegen. Eine Freigabe allein belegt keine Suche. Pro Abruf werden bis zu 200 Warteschlangeneinträge und 250 Verlaufszeilen je *arr-Dienst sowie bis zu 200 Einträge pro SABnzbd-Abfrage ausgewertet. Für SABnzbd muss die Download-ID übereinstimmen. Fehlen eindeutige IDs oder Staffelzuordnungen, können Zwischenmeldungen ausbleiben. Bei mehreren Downloads einer Staffel werden die Jobs separat verfolgt. Der angezeigte Fortschritt und die Restzeit beziehen sich auf den angezeigten Job, nicht auf die komplette Staffel.

**Abspielbereit** hängt vom Bibliotheksabgleich zwischen Jellyfin und Seerr ab. Eine Verzögerung nach dem Import ist möglich. Es gibt keinen direkten Abspieltest. Die Anwendung löst keine Suchen, Scans, Anfragen oder Imports aus.

Bei Filmen mit mehreren Downloadversuchen bleibt ein erfolgreicher Import bis zur Bestätigung durch Seerr sichtbar. Der Verlauf ordnet die Meldungen den einzelnen Versuchen zu. Für Serien können andere Folgen währenddessen weiterlaufen.

## Webhook-Format

Jedes Ereignis geht als eigener HTTP-POST mit `Content-Type: application/json` an das Ziel. `X-Notifierr-Event-Id` entspricht `id`. Das optionale Token wird als `Authorization: Bearer …` gesendet. Beispiel mit fiktiven Daten

```json
{
  "id": "260d177f-8119-48ba-8d94-a681c43d2d5a",
  "at": "2026-04-04T20:15:00.000Z",
  "type": "downloading",
  "label": "Download gestartet",
  "source": "SABnzbd",
  "requestId": 42,
  "media": {
    "title": "Orbit 7",
    "tmdbId": 123,
    "type": "movie",
    "is4k": false,
    "seasons": []
  },
  "download": {
    "id": "demo-42",
    "percent": 34,
    "etaSeconds": 420
  }
}
```

`at` ist der Zeitpunkt der Beobachtung in UTC, bei einer neuen Anfrage deren Erstellzeit. Bei Meldungen aus dem Radarr- oder Sonarr-Verlauf enthält `occurredAt` zusätzlich die ursprüngliche Ereigniszeit, sofern bekannt. Beim ersten Abruf können daher mehrere ältere Meldungen dieselbe Erfassungszeit haben. Neu erfasste Zeitangaben werden in den Ereignisdetails angezeigt. Bereits gespeicherte Ereignisse bleiben unverändert.

`download` und `detail` sind optional. Unbekannte Prozentwerte und Restzeiten sind `null`. Für Serien kann `download.episodes` die Folgen enthalten. Eine Testnachricht hat keine Anfrage-ID.

Die Zustellung akzeptiert 2xx-Antworten und folgt keinen Weiterleitungen. Bei Netzwerkfehlern, HTTP 408, 429 oder 5xx gibt es bis zu vier Wiederholungen nach 5, 30, 120 und 600 Sekunden. Eine längere vom Ziel genannte Wartezeit in Sekunden geht vor. Die Zustellreihenfolge bleibt pro Ziel erhalten. Doppelte Zustellungen nach einem Timeout sind möglich. Empfänger sollten bekannte Ereignis-IDs überspringen.

## Docker Compose

Lege `ADMIN_PASSWORD` in der lokalen Umgebung fest und starte bei laufender Docker-Engine `docker compose up -d --build`. Die Compose-Datei veröffentlicht Port 4862 nur auf der Loopback-Adresse des Hosts. Für die Anmeldung nutze `admin` und das gesetzte Passwort. Die Daten bleiben im Volume `notifierr-data`. Mit `docker compose down` wird der Dienst gestoppt. Innerhalb des Containers zeigt `localhost` auf den Container selbst. Verwende für die Quellen Adressen, die aus dem Container erreichbar sind. Stelle die Oberfläche nur vertrauenswürdigen Administratoren und bei Netzwerkzugriff über einen abgesicherten Zugang mit TLS bereit.
