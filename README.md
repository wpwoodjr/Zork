# Zork

A Z-machine interpreter written from scratch in JavaScript. It plays the original **Zork I** story file in a web browser.

**Play it: https://wpwoodjr.github.io/Zork/**. It's an installable app (PWA). Use your browser's "Install" or "Add to Home Screen" and it works offline.

In 2025, Microsoft released Zork I's source and compiled story file under the MIT License ([historicalsource/zork1](https://github.com/historicalsource/zork1)). This repo bundles that story file (release 119, serial 880429) with a new interpreter and a one-page web player.

## Quick start

```sh
python3 build.py          # or ./build.sh
cd dist && python3 -m http.server 8000
# open http://localhost:8000
```

To publish, run `./deploy.sh`. It runs the fuzz test, builds the site, and pushes `dist/` to the `gh-pages` branch, which GitHub Pages serves.

Build and play need Python 3 and a browser. The tests need Node.js 18 or later.

## Features

- Built for **version 3** story files, the format of most classic Infocom games (Zork I–III, Hitchhiker's Guide, Planetfall, Deadline…). It has been tested with Zork I. Load another game with **Open story…** or drop the file onto the page.
- The original game, unmodified, with its own parser and responses.
- Status line showing your location, score and move count.
- **Undo** (up to 100 moves). Type `undo` or use the button.
- **Save / Restore** to named slots kept in the browser's localStorage.
- Your current game is saved automatically, so closing the page loses nothing.
- Command history with ↑ / ↓, plus buttons for directions and common commands.
- **Touch-friendly**: the on-screen keyboard stays closed while you play with the buttons and stays open while you type. A **history** row lets you tap to rerun recent commands, or copy one into the line to edit while typing. The layout shrinks to fit above the keyboard, and while you type, the header and shortcut buttons fold away to leave more room for the game. With a hardware (e.g. Bluetooth) keyboard, typing anywhere goes straight to the command line.
- A built-in **Help** page (type `help`) based on the original manual's playing instructions.
- **Installable and offline-capable**: web app manifest, icons and a service worker that caches the game after the first visit.

## How it works

`zmachine.js` is the virtual machine. It knows nothing about screens or keyboards, so the same file runs in the browser and in Node. It runs the game's bytecode until it needs something from the host program, then returns a status:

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
| `zmachine.js` | The interpreter core (browser `<script>` or Node `require`) |
| `web/index.src.html` | The web player page; the interpreter is inlined at build time |
| `build.py` | Builds `dist/`, the installable site: the page with the interpreter inlined, the story file (as base64 JSON), manifest, icons and service worker |
| `web/sw.js` | Service worker for offline play; the build stamps it with a content hash |
| `web/static/` | Web app manifest and icons |
| `tools/make-icons.py` | Regenerates the icons from their SVG design (needs Chromium) |
| `deploy.sh` | Test, build and publish `dist/` to the `gh-pages` branch (GitHub Pages) |
| `story/zork1.z3` | Original Zork I story file, release 119 / serial 880429 |
| `story/LICENSE-zork1.txt` | Microsoft's MIT license for Zork I |
| `test/play.js` | Plays a list of commands headlessly and prints the transcript |
| `test/fuzz.js` | Runs ~23,000 random commands across 40 random seeds to catch interpreter errors |

## Testing

```sh
node test/play.js story/zork1.z3 "open mailbox" "read leaflet" "south" "east"
node test/fuzz.js
```

## Limitations

- Version 3 games only. Version 4–8 games (e.g. *A Mind Forever Voyaging*, *Trinity*, *Beyond Zork*) need additional opcodes and screen handling.
- Saves live in one browser's localStorage. There's no save-file import or export yet.
- `script` (transcript to printer) is accepted but prints nothing.

## License

- Interpreter, web player, build script and tests: MIT License, Copyright (c) 2026 Bill Wood. See [LICENSE](LICENSE).
- Zork I story file: MIT License, Copyright (c) 2025 Microsoft. See [story/LICENSE-zork1.txt](story/LICENSE-zork1.txt).

Zork I was written by Tim Anderson, Marc Blank, Bruce Daniels and Dave Lebling and published by Infocom in 1980. ZORK is a registered trademark of Infocom, Inc. This project is not affiliated with Infocom, Activision or Microsoft.
