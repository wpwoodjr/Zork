# Zork

A Z-machine interpreter written from scratch in JavaScript. It plays the original **Zork I** story file in a web browser.

**Play it: https://wpwoodjr.github.io/Zork/**. It's an installable app (PWA). Use your browser's "Install" or "Add to Home Screen" and it works offline.

In 2025, Microsoft released Zork I's source and compiled story file under the MIT License ([historicalsource/zork1](https://github.com/historicalsource/zork1)). This repo bundles that story file (release 119, serial 880429) with a new interpreter and a one-page web player.

## Quick start

There's no build step: `web/` is the site. Serve it and open it in a browser:

```sh
cd web && python3 -m http.server 8000
# open http://localhost:8000
```

To publish, run `./deploy.sh`. It runs the fuzz test, stamps the service worker with a version, and pushes `web/` to the `gh-pages` branch, which GitHub Pages serves.

Any static web server works for playing. The tests need Node.js 18 or later.

## Features

- Built for **version 3** story files, the format of most classic Infocom games (Zork I–III, Hitchhiker's Guide, Planetfall, Deadline…). It has been tested with Zork I. Load another game with **Open story…** or drop the file onto the page. The browser keeps the game you opened, so the app starts with it next time; **Play Zork I** switches back.
- The original game, unmodified, with its own parser and responses.
- Status line showing your location, score and move count.
- **Undo and Redo** (up to 100 moves), which also take back or put back the move's text on screen. The history is kept with your game, so it survives closing the app. Use the buttons, type `undo` / `redo`, or press Ctrl+Z / Ctrl+Y (or Ctrl+Shift+Z) while the command line is empty.
- **Save / Restore** to named slots kept in the browser's localStorage.
- Your current game is saved automatically, so closing the page loses nothing.
- Command history with ↑ / ↓, plus buttons for directions and common commands.
- **Touch-friendly**: the on-screen keyboard stays closed while you play with the buttons and stays open while you type. A **history** row lets you tap to rerun recent commands, or copy one into the line to edit while typing. The layout shrinks to fit above the keyboard, and while you type, the header and shortcut buttons fold away to leave more room for the game. With a hardware (e.g. Bluetooth) keyboard, typing anywhere goes straight to the command line.
- A built-in **Help** page (type `help`) based on the original manual's playing instructions.
- **Installable and offline-capable**: web app manifest, icons and a service worker that caches the game after the first visit. A new version shows on the next load when online; offline, or on a connection that stalls for 3 seconds, the cached copy opens.

## How it works

`web/zmachine.js` is the virtual machine. It knows nothing about screens or keyboards, so the same file runs in the browser and in Node. It runs the game's bytecode until it needs something from the host program, then returns a status:

```js
const vm = new ZMachine(storyBytes, {
  print: (text, window) => { /* show text */ },
  status: ({ location, score, moves }) => { /* update status line */ },
});

let r = vm.run();            // → { type: 'input' }
r = vm.input('open mailbox'); // runs until the next prompt
```

Other statuses are `save` (answer with `vm.finishSave(ok)`), `restore` (`vm.finishRestore(state)`), `busy` (call `run()` again) and `quit`. `vm.snapshot()` and `vm.loadSnapshot()` capture and restore the full machine state. They're what undo and autosave use.

The interpreter follows the [Z-Machine Standards Document 1.1](https://inform-fiction.org/zmachine/standards/z1point1/). It covers every version 3 opcode, Z-string text encoding including abbreviations, the object tree and properties, dictionary lookup, tokenising, output streams, upper-window splitting and random-number seeding. It also verifies the story file's checksum.

## Project layout

| Path | What it is |
|---|---|
| `web/` | The site, served as-is |
| `web/zmachine.js` | The interpreter core (browser `<script>` or Node `require`) |
| `web/index.html` | The web player page |
| `web/sw.js` | Service worker for offline play; `deploy.sh` stamps it with a content hash |
| `web/manifest.webmanifest`, `web/icon*` | Web app manifest and icons |
| `web/zork1.z3` | Original Zork I story file, release 119 / serial 880429 |
| `web/LICENSE-zork1.txt` | Microsoft's MIT license for Zork I |
| `tools/make-icons.py` | Regenerates the icons from their SVG design (needs Chromium) |
| `deploy.sh` | Test and publish `web/` to the `gh-pages` branch (GitHub Pages) |
| `test/play.js` | Plays a list of commands headlessly and prints the transcript |
| `test/fuzz.js` | Runs ~23,000 random commands across 40 random seeds to catch interpreter errors |
| `test/pwa.mjs` | Tests offline use, updates and installability in headless Chromium |

## Testing

```sh
node test/play.js web/zork1.z3 "open mailbox" "read leaflet" "south" "east"
node test/fuzz.js
node --experimental-websocket test/pwa.mjs   # needs Chromium; Node 22+ can drop the flag
```

`test/pwa.mjs` checks the service worker and manifest in headless Chromium, against a server that caches like GitHub Pages: a deploy shows on the very next load (same tab, reload or new tab) with the page and interpreter from the same version, the game opens offline at once, and on a connection that stops answering it opens from the cache after one 3-second wait.

## Limitations

- Version 3 games only. Version 4–8 games (e.g. *A Mind Forever Voyaging*, *Trinity*, *Beyond Zork*) need additional opcodes and screen handling.
- Saves live in one browser's localStorage. There's no save-file import or export yet.
- `script` (transcript to printer) is accepted but prints nothing.

## License

- Interpreter, web player, scripts and tests: MIT License, Copyright (c) 2026 Bill Wood. See [LICENSE](LICENSE).
- Zork I story file: MIT License, Copyright (c) 2025 Microsoft. See [web/LICENSE-zork1.txt](web/LICENSE-zork1.txt).

Zork I was written by Tim Anderson, Marc Blank, Bruce Daniels and Dave Lebling and published by Infocom in 1980. ZORK is a registered trademark of Infocom, Inc. This project is not affiliated with Infocom, Activision or Microsoft.
