# Schach online + als App

## Online stellen (kostenlos, z. B. Render.com)
1. Diesen Ordner in ein GitHub-Repository hochladen.
2. Render.com → New → Web Service → Repository wählen.
3. Build Command: `npm install` · Start Command: `npm start`
4. Fertig: Der Link (https://dein-name.onrender.com) ist dein Spiel. Schick ihn deinen Freunden.
   (Im Gratis-Tarif schläft der Server ein, der erste Aufruf dauert dann ca. 1 Minute.)

Lokal testen: `npm install` und `npm start`, dann http://localhost:3000 öffnen.

## Als App installieren
- Android (Chrome): Button „Als App installieren“ im Hauptmenü oder Menü ⋮ → „App installieren“
- iPhone (Safari): Teilen → „Zum Home-Bildschirm“
- Für den App Store / Play Store: Link bei pwabuilder.com eintragen.

## So funktioniert es
- Private Party: Einer erstellt einen Code, der andere gibt ihn ein.
- Gegnersuche: Zwei Spieler, die gleichzeitig suchen, werden nach Elo gepaart (Farbe wird gelost).
  Findet sich niemand, erscheint nach 15 Sekunden die Option „Gegen Bot spielen“.
- Das Aussehen ist standardmäßig „Klassisch“. Andere Farben (auch Blau) wählst du selbst unter „Aussehen“.

## Konten dauerhaft speichern (wichtig bei Render Gratis)
Auf dem Gratis-Tarif wird der Speicher bei jedem Neustart geleert, dann sind Konten, Münzen und Käufe weg.
Dauerhaft geht es kostenlos mit Upstash:
1. upstash.com → Konto → „Create Database“ (Redis, kostenlos).
2. Dort „REST API“ öffnen und die zwei Werte kopieren.
3. In Render beim Service → Environment → zwei Variablen anlegen: `UPSTASH_REDIS_REST_URL` und `UPSTASH_REDIS_REST_TOKEN`.
Danach „Manual Deploy“ drücken. Ab dann bleiben alle Konten erhalten.

## Münzen und Bots
Neue Konten starten mit 0 Münzen. Der erste Sieg gegen jede Bot-Stufe bringt eine Belohnung (20, 60, 120, 250 oder 500 Münzen). Jeder weitere Sieg gegen den Meister bringt 10 Münzen. Ein Online-Sieg bringt 50 Münzen. Preise stehen in `server.js` (SHOP).

Das reservierte Konto **Admin** wird vom Server angelegt. Es hat den Admin-Titel und unbegrenzte Münzen (im Spiel als ∞ angezeigt).

## Wenn die Anmeldung hängt
- „Server wacht gerade auf“: Der Gratis-Server schläft. Bis zu 1 Minute warten, deine Eingaben bleiben stehen.
- „Der Server kennt dein Konto nicht mehr“: Der Server wurde neu gestartet und hat die Konten vergessen. Nur mit Upstash (siehe oben) bleiben sie dauerhaft.
- Damit der Server nicht einschläft: uptimerobot.com (kostenlos) → neuer Monitor (HTTP) → `https://DEIN-LINK/health` alle 5 Minuten.

## Konto, Elo und Bestenliste
- Neue Spieler starten bei **300 Elo**. Die Wertung ändert sich nur bei Online-Spielen ab 8 Zügen und wird vom Server berechnet.
- **Bestenliste:** Top 100 nach Elo, mit Profilbild und Platz.
- **Konto sichern:** Dein Gerät behält Konto, Münzen, Käufe und Presets. Vergisst der Gratis-Server nach einem Neustart alles, stellt dein Gerät das Konto beim nächsten Start automatisch wieder her. Dauerhaft und für alle Geräte sicher ist es nur mit Upstash (siehe oben).
- Ob der Server dauerhaft speichert, siehst du unter `https://DEIN-LINK/health`.

## Konten bleiben nicht erhalten? Öffne /setup
Öffne `https://DEIN-LINK/setup`. Dort steht, ob der Server dauerhaft speichert, und die Schritte für Upstash (kostenlos) stehen gleich darunter. Nur mit dauerhaftem Speicher bleiben Konten und Namen erhalten, und niemand kann einen vergebenen Namen übernehmen.

## Gold, Freunde, Zeitmodi und Premove
- **Gold:** Du startest mit 0. Ein Sieg in einem Online-Spiel gibt +50. Gegen Bots gibt es Gold beim ersten Sieg je Stufe: 20, 60, 120, 250 und 500. Party, Freundes-Spiele und lokale Spiele geben weder Gold noch Elo.
- **Zeitmodi online:** 1, 3, 5 oder 10 Minuten pro Spieler. Die Suche paart nur gleiche Zeiten. Party und Herausforderungen nutzen die gewählte Zeit.
- **Freunde:** Eine Freundschaft entsteht erst, wenn die andere Person die Anfrage annimmt. In den Einstellungen kann man Anfragen ausschalten. Danach Online-Status sehen und Freunde herausfordern (die Spielanfrage gilt 60 Sekunden).
- **Party:** Der Leiter startet Partien manuell; es gibt keinen automatischen Spielstart. Änderungen werden direkt an alle Party-Mitglieder übertragen.
- **Lokales Spiel:** Nur die Figuren drehen sich nach jedem Zug um 180° zur aktiven Seite; Brett, Felder und Koordinaten bleiben fest. Die Option lässt sich in den Einstellungen ein- und ausschalten.
- **Premove:** Der Knopf mit Bolzen über der Figur unter dem Brett schaltet ihn ein. Du kannst mehrere Züge vorplanen, nach jedem Gegnerzug läuft nur der erste. Mit ↶ löschst du den letzten, mit ✕ alle.
- **Bestenliste nach Neustart:** Die Bestenliste und die Konten werden vom Server unterschrieben und auf den Geräten gesichert. Nach einem Neustart füllen sie sich wieder, sobald die Spieler zurückkommen. Das funktioniert automatisch bei Render (Variable RENDER_SERVICE_ID). Auf anderen Anbietern setze eine eigene Variable `SESSION_SECRET` mit einem langen Zufallstext. Vollständig und sofort dauerhaft ist es nur mit Upstash (siehe `/setup`).


## Update 1. Dezember 2026
- Online-Spiel: Figurenfarben und Brettdesign der beiden Seiten werden gegenseitig synchronisiert; Änderungen und gespeicherte Presets werden nachgeladen.
- Party-Modus „Alle gegen Alle“: 12×12-Kreuzbrett mit 8×8-Mitte und vier 2×8-Seitenarmen. Die Ecken bleiben leer. Jede Seite startet mit 8 Bauern und 8 Grundfiguren. Farben: Blau unten, Rot links, Gelb oben, Grün rechts. Es können 2 bis 4 Spieler teilnehmen.

- Alle gegen Alle (Update): Jeder sieht das Brett aus der eigenen Sicht, die eigenen Figuren stehen immer unten. Außerhalb des Kreuzes ist das Brett schwarz. Wer dran ist, sieht oben ein pulsierendes Banner in der eigenen Farbe, das Brett leuchtet, und das Handy vibriert kurz. Auch im normalen Spiel leuchtet die Statusleiste grün, wenn du am Zug bist. Der Party-Hub ist in übersichtliche Karten (Code, Spieler, Modus, Spielfeld) aufgeteilt.

- Alle gegen Alle (Update 2): Figuren gleiten beim Ziehen, Schlagen und Ausscheiden sind animiert. Premove: Wenn jemand anderes dran ist, Figur und Ziel antippen; dein Zug wird automatisch gespielt, sobald du dran bist und er noch möglich ist (↶ nimmt den letzten zurück, ✕ löscht alle, das ⚡-Symbol schaltet Premove an/aus). Stift (Symbol unter dem Brett): Pfeile ziehen, auf ein Feld tippen = Kreis, der Radierer löscht alles.

- Bots (Update 3): Sie antworten deutlich schneller und passen die Denkzeit an deinen Zug an: Patzer werden sofort bestraft, Wiederschlagen geht blitzschnell, nach einem starken Zug überlegen sie länger. Freunde-Menü: Die Zeitwahl ist weg, bei „Spielen“ wählst du den Spielmodus (Bullet, Blitz, Schnell, Klassisch). Party: In der Lobby auf „Freunde“ tippen und dann bei einem Online-Freund „Einladen“. Der Freund bekommt oben ein Popup und tritt mit „Beitreten“ bei. Wichtig: server.js muss neu hochgeladen werden.

- Uno-Schach (Update 4): Normales Schachbrett, aber vor jedem Zug wird eine Uno-Karte gezogen. Zahl 1–9 = so viele Züge am Stück (mit „Zug beenden“ früher abgeben), +2 holt bis zu zwei gefallene Figuren zurück (frei in den ersten zwei Reihen), −2 entfernt zwei gegnerische Figuren nach deiner Wahl, ⇄ tauscht eine eigene mit einer gegnerischen Figur (beide wechseln die Seite, nie der König). Auto-Dame bei Umwandlung. Gewonnen wird durch Schachmatt oder Königsschlag. Zu finden unter Lokal spielen („Uno-Schach (lokal)“), bei Freunden unter Spielen → Uno-Schach und in der Party als Modus „Uno“. Wichtig: server.js neu hochladen.

- Uno-Schach (Fixes): Tausch (⇄) lässt jetzt eine eigene und eine gegnerische Figur die Felder tauschen (Farben bleiben, ein Bauer auf der letzten Reihe wird zur Dame). Tausch und −2 sind nicht erlaubt, wenn sie den eigenen König neu in Schach setzen. Kann ein Spieler nicht ziehen und steht nicht im Schach, setzt er aus (Patt nur, wenn beide nicht ziehen können). „Zug beenden“ fragt nach, der Zähler zeigt „Zug 1 von 2“, Schach wird angezeigt (roter König), und Hinweise erklären, warum eine Figur gerade nicht zieht. Wichtig: server.js neu hochladen.

- Uno-Schach (Update 5): Flüssiger (Figur reagiert sofort, Züge erscheinen ohne Wartezeit, gedrückt halten und ziehen geht), Animationen (Gleiten, Schlagen, Tausch, Zurückholen, Entfernen, Kartenwurf, Schach, Konfetti), neues Menü (☰) mit Regeln, Aufgeben, Zur Party und Hauptmenü, nach dem Spiel Revanche / Zur Party / Hauptmenü. Karten 1–4, +2 und −2 häufiger. Wer Schach gibt, ist sofort fertig. Wichtig: server.js neu hochladen.

- Uno-Schach (Update 6): Tausch (⇄) lässt beide Figuren Platz UND Team wechseln: du bekommst die gegnerische Figur auf deinem Feld (in deiner Farbe), der Gegner deine auf seinem. Gleiche Figurenarten lassen sich nicht tauschen (es würde nichts ändern). Bei +2 erscheint eine Anzeige mit deinen verlorenen Figuren zum Auswählen. Wichtig: server.js neu hochladen.

- Zugucken (Update 7): Im Hauptmenü ganz unten „Zugucken“: Liste offener Spiele (Rangliste, Freunde, Party, Uno-Schach) oder einen Spielernamen eingeben. Beim Zuschauen siehst du die Figuren- und Brettfarben (Skins) der Spieler; mit „🎨 Skins“ lässt sich das ausschalten, dann sind die Figuren schwarz und weiß. Zuschauer können nichts bedienen. Wichtig: server.js neu hochladen.

- Sounds (Update 8): Zug (Holz-„Tock“), Schlagen (härter und lauter), Schach, Rochade, Umwandlung, Spielstart und Spielende, auch bei Uno-Schach (Kartenwurf, Tausch, +2, −2), Alle gegen Alle und beim Zuschauen. Die Klänge werden im Browser erzeugt (keine Audiodateien). Ein-/Ausschalten unter Einstellungen → Töne, im Spielmenü und im Uno-Menü.

- Zugucken (Fix): Das Namensfeld verlor sofort den Fokus, weil sich der Bildschirm nach jeder Antwort der Spielliste neu aufbaute (Endlosschleife). Jetzt wird nur noch die Liste aktualisiert, der getippte Name bleibt erhalten, und die Eingabetaste startet das Zuschauen.

- Farben (Update 9): Zwei Seiten sehen nie mehr gleich aus: Online, gegen Bots, lokal und beim Zuschauen wird eine zu ähnliche Figurenfarbe automatisch durch eine gut unterscheidbare ersetzt (die eigene Wahl bleibt erhalten). Im Team-Modus brauchen die Teams verschiedene Farben (Palette sperrt ähnliche Farben, der Server prüft es auch). „Online: Gegnerfarben“ gilt jetzt für Brett, Figurenfarbe und Effekte des Gegners; aus = Standardfarben. Premove: Du kannst auch auf eigene Figuren ziehen (Wiederschlagen) und Bauern schräg auf leere Felder; ist der Zug dann nicht möglich, wird der Premove abgebrochen. Gilt auch bei Alle gegen Alle. Wichtig: server.js neu hochladen.

## Automatische Updates
Neue Dateien auf GitHub hochladen, Render stellt sie (bei eingeschaltetem Auto-Deploy) selbst online. Offene Apps prüfen jede Minute und beim Zurückkehren auf eine neue Version und laden im Startmenü neu.
