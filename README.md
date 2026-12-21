# Git Branch Viewer

Desktop-App (Electron), die lokale Git-Repositories liest und die Branch-Struktur als Graph darstellt.

![Screenshot](screenshot.png)

## Installation

```
git clone https://github.com/The-DPhantom/Git-Visualizer.git
cd Git-Visualizer
npm install
npm start
```

## Starten

- Doppelklick auf **`Git Branch Viewer.vbs`** (ohne Konsolenfenster), oder
- `npm start` im Projektordner.
- Desktop-Verknüpfung: `powershell -ExecutionPolicy Bypass -File Desktop-Verknuepfung-erstellen.ps1`

Voraussetzung: Git ist installiert und im `PATH`. Nach dem Kopieren auf einen anderen Rechner einmal `npm install` ausführen.

## Funktionen

- **Repositories**: einzeln hinzufügen (＋) oder einen ganzen Ordner nach Repos durchsuchen (⌕). Die Liste wird gespeichert.
- **Commit-Graph** über alle Branches: farbige Spuren, Merge-Knoten (hohl), aktueller HEAD (weißer Ring), Labels für lokale Branches, Remote-Branches (☁) und Tags (🏷). Kommt ein Branch neu dazu (erstellt oder eingeblendet), bekommt er eine Farbe, die im Graphen noch nicht vorkommt; die übrigen Branches behalten ihre.
- **Nur Graph** (Taste `G`): blendet Commit-Texte, Autor, Datum und Hash aus und zeigt nur den Graphen mit Branch-Namen und Abzweigungen. Fährst du mit der Maus über eine Zeile, erscheint die Commit-Nachricht.
- **Diagramm** (Taste `D`): der Graph als frei zoom- und verschiebbare Fläche. Jeder Commit ist ein Punkt, alle Abzweigungen und Merges sind Linien. Ziehen verschiebt, das Mausrad scrollt, `Strg`+Mausrad (oder Pinch) zoomt, ein Doppelklick zoomt hinein. „Einpassen“ (`0`) zeigt alles, „Spuren einpassen“ (`B`) füllt die Breite mit allen Abzweigungen. Unter „Anpassen“ lassen sich Richtung (vertikal/horizontal), Abstände, Punktgröße, Beschriftungen und die Minikarte einstellen. Ein Klick auf einen Punkt öffnet die Details, ein Klick auf einen Branch-Namen fokussiert ihn.
- **Nur Struktur** (Menü „Anzeige“): zeigt nur Branch-Spitzen, Tags, Abzweigpunkte und Merges. Wie viele Commits dazwischen ausgeblendet sind, steht als `⋯ n` daneben. Zusammen mit „Nur Graph“ ist das die kompakteste Übersicht.
- **Wo wurde abgezweigt?** Abzweigpunkte sind im Graphen mit einem gestrichelten Ring und einem getönten Label mit Branch-Name und Anzahl der Commits seitdem markiert. In der Branch-Liste steht bei jedem Branch, von welchem Branch er an welchem Commit abgezweigt ist und wie viele Commits seitdem dazukamen. Ein Klick darauf springt zum Abzweigpunkt.
- **Branch-Liste** mit einer Zeile je Branch: lokaler und gleichnamiger Remote-Branch sind zusammengefasst („lokal + origin“), reine Remote-Branches stehen darunter mit hohlem Punkt. Steht der Remote auf einem anderen Commit, zeigt die Zeile „origin steht bei …“ (Klick fokussiert ihn). Dazu ↑/↓ (ahead/behind gegenüber Upstream) und „gelöscht“, wenn der Upstream weg ist. Beim Löschen wählst du, ob lokal, auf dem Server oder beides.
- **Branch-Fokus**: Klick auf einen Branch in der Liste oder auf sein Label im Graphen. Alle Commits, die zum Branch gehören, werden kräftig gezeigt. An seiner Spitze erscheint eine gestrichelte Trennlinie mit „Ende von main · Datum des letzten Commits“. Neuere Commits, die auf dem Branch aufbauen (**Fortsetzung**, z. B. ein Branch, der von seiner Spitze aus weitergeführt wurde), werden pink-violett markiert; das Label zeigt „↗ weiter in &lt;branch&gt; +n“ (Klick springt zu dessen Spitze), und in der Branch-Liste steht bei diesen Branches „↗ führt fort“. Alles andere darüber, was nicht im Branch enthalten ist, wird abgedunkelt und schraffiert („▲ n nicht enthalten“). Erneut klicken, ✕ oder Esc hebt den Fokus auf.
- **Commit-Details**: für jeden Commit gleich aufgebaut. Der Kopf zeigt immer Art, Hash (Klick kopiert), Betreff, Autor, Datum und Branch. Darunter beantwortet jeder Tab eine Frage:
  - **Übersicht**: Nachricht und Umfeld. „Danach“ zeigt, welcher Branch fortführt, abzweigt oder den Commit hineingemergt hat; „Davor“ zeigt den Vorgänger bzw. Ziel und Quelle eines Merges.
  - **Dateien**: geänderte Dateien mit +/−, ein Klick klappt den Diff auf. Bei Merges gegenüber dem Ziel-Branch.
  - **Branches**: eine Zeile je Branch (lokal und Remote zusammengefasst), gruppiert nach „Spitze auf diesem Commit“, „Zweigt hier ab“ und „Enthält diesen Commit“.
  - **Vergleich** mit einem anderen Branch und **Historie** aller Commits davor.
- **Branch-Labels** sehen in Graph-Liste und Details gleich aus: gefüllt = lokal, umrandet = Remote-Branch, gestrichelt = gelöscht, Wolke = liegt (auch) auf dem Remote, weißer Rahmen = ausgecheckt.
- **Anzeige**: Abzweigungen, Remotes, Sortierung nach Inhalt, „Nur Struktur“, „Kompakt“ und das Commit-Limit liegen gesammelt in diesem Menü.
- **Suche** (Strg+F, Enter = nächster Treffer), **F5** zum Neuladen der Anzeige; beim Zurückkehren ins Fenster und jede Minute im Hintergrund wird automatisch aktualisiert (nur lokal, ohne Pull).
- **Pull**-Knopf: holt alle Remotes (`git fetch --all --prune`) und zieht alle lokalen Branches mit Upstream per Fast-Forward nach, auch die nicht ausgecheckten. Branches mit eigenen und neuen Remote-Commits sowie Konflikte mit uncommitteten Änderungen bleiben unverändert und werden gemeldet.
- **KI-Assistent** (Knopf **✦ KI** oder `Strg+K`): Chat, in dem du Befehle oder Aufgaben eingibst („lege Branch feature/x an“, „committe alles mit passender Nachricht“, „welche Branches sind schon gemergt?“). Claude Code führt sie im gewählten Repository aus, der Graph aktualisiert sich danach automatisch.
  - Lesende Git-Befehle (`status`, `log`, `diff`, `show`, `branch -a` …) und das Lesen von Dateien laufen sofort.
  - Alles andere (commit, push, checkout, reset, Dateiänderungen …) erscheint als Karte mit **Ausführen**/**Ablehnen**. Bei Dateiänderungen siehst du vorher den Diff.
  - **Erklärungen nach ASD-STE100** (Simplified Technical English) in einem Kasten unter jedem Befehl: zuerst die Kurzbeschreibung der KI, wartet ein Befehl auf Bestätigung, wird sie automatisch durch eine ausführliche Erklärung ersetzt (Parts / Result / Undo). Bei allen anderen Befehlen über „Ausführlich erklären“.
  - **Rückfrage / Ändern**: Statt nur Ausführen oder Ablehnen kannst du bei einem wartenden Befehl eine Frage stellen oder eine Änderung wünschen. Der Befehl wird dann nicht ausgeführt; die KI antwortet und schlägt ihn bei Bedarf angepasst erneut vor.
  - Rückfragen der KI erscheinen als Auswahlknöpfe.
  - „ohne Rückfrage“ im Chatkopf führt alles direkt aus (pro Repo, mit Sicherheitsabfrage). ⟲ startet einen neuen Chat, „■ Stopp“ bricht ab.
  - **Anmeldung in der App**: Der Konto-Knopf 👤 im Chat-Kopf zeigt, ob du bei Claude angemeldet bist (grüner/roter Punkt), mit welchem Konto, Plan und bis wann. Darüber meldest du dich an (Claude-Abo oder API-Konto/Console), wechselst das Konto oder meldest dich ab. Beim Anmelden öffnet sich der Browser; falls nicht, gibt es einen Link und ein Feld für den Code. Bei einem Anmeldefehler im Chat erscheint direkt „Jetzt anmelden“.
  - Voraussetzung: [Claude Code](https://claude.com/claude-code) ist installiert (`claude` im `PATH` oder unter `%USERPROFILE%\.local\bin`). Anmelden geht in der App oder im Terminal mit `claude auth login`.
- **KI-Beschreibung für Pull Requests**: Im Dialog „Pull Request erstellen“ vergleicht **Mit KI beschreiben** Quelle und Ziel (Commits und Diff, Ziel nach dem zuletzt geholten Remote-Stand) und trägt eine Beschreibung ein, die du vor dem Erstellen bearbeiten kannst. Die Sprache folgt der Einstellung „Sprache der KI“. Commits und Diff gehen dafür an Claude; uncommittete Änderungen sind nicht enthalten.
- Ohne den KI-Assistenten ändert die App nichts an deinen Repos – sie liest nur (Ausnahmen: der Pull-Knopf und Branch-Aktionen, die du selbst auslöst).

## Starten mit Pfad

`electron.exe <Projektordner> C:\pfad\zum\repo` fügt das Repo hinzu und öffnet es direkt.
