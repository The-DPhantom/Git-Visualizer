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
- **Commit-Graph** über alle Branches: farbige Spuren, Merge-Knoten (hohl), aktueller HEAD (weißer Ring), Labels für lokale Branches, Remote-Branches (☁) und Tags (🏷).
- **Nur Struktur**: blendet „langweilige“ Commits aus und zeigt nur Branch-Spitzen, Tags, Verzweigungen und Merges – ideal für den Überblick.
- **Branch-Liste** mit ↑/↓ (ahead/behind gegenüber Upstream) und „gelöscht“, wenn der Upstream weg ist. Klick = zum Commit springen, Doppelklick = Branch hervorheben.
- **Commit-Details**: Nachricht, Autor, Eltern, „Enthalten in Branches“, geänderte Dateien.
- **Suche** (Strg+F, Enter = nächster Treffer), **Fetch**-Knopf, **F5** zum Neuladen; beim Zurückkehren ins Fenster wird automatisch aktualisiert.
- Die App ändert nichts an deinen Repos – sie liest nur (einzige Ausnahme: der Fetch-Knopf).

## Starten mit Pfad

`electron.exe <Projektordner> C:\pfad\zum\repo` fügt das Repo hinzu und öffnet es direkt.
