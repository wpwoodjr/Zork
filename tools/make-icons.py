#!/usr/bin/env python3
"""Generate the app icons in web/ from one SVG design.

The icon echoes the player itself: a sheet of green-bar printer paper with
tractor-feed holes, the dark status band, and the ">" prompt with a cursor.

Writes icon.svg (rounded, for favicons and "any" purpose), then rasterises
the PNGs with headless Chromium. The maskable icons come from a full-bleed
variant (content inside the maskable safe zone) kept only in a temp folder. Run: python3 tools/make-icons.py
"""
import os
import shutil
import subprocess
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'web')

PAPER, BAR, BAND, BANDINK, INK, HOLE, EDGE = (
    '#fdfefb', '#e2f0df', '#1d3a29', '#e8f4ea', '#0d6236', '#cfd6cb', '#b9c4b5')


def design(rounded):
    holes = ''.join(
        f'<circle cx="{x}" cy="{y}" r="11" fill="{HOLE}"/>'
        for y in range(152, 512, 48) for x in (40, 472))
    art = f'''
  <rect width="512" height="512" fill="{PAPER}"/>
  <rect y="160" width="512" height="96" fill="{BAR}"/>
  <rect y="352" width="512" height="96" fill="{BAR}"/>
  <path d="M72 112V512M440 112V512" stroke="{EDGE}" stroke-width="3"/>
  {holes}
  <rect width="512" height="112" fill="{BAND}"/>
  <rect x="104" y="47" width="150" height="18" rx="4" fill="{BANDINK}" opacity=".9"/>
  <rect x="330" y="47" width="78" height="18" rx="4" fill="{BANDINK}" opacity=".55"/>
  <path d="M160 232L248 296L160 360" fill="none" stroke="{INK}" stroke-width="38" stroke-linecap="square" stroke-linejoin="miter"/>
  <rect x="300" y="340" width="84" height="26" rx="2" fill="{INK}"/>'''
    if rounded:
        return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">'
                f'<clipPath id="r"><rect width="512" height="512" rx="104"/></clipPath>'
                f'<g clip-path="url(#r)">{art}</g>'
                f'<rect x="1.5" y="1.5" width="509" height="509" rx="102.5" fill="none" stroke="{EDGE}" stroke-width="3"/></svg>\n')
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">{art}</svg>\n'


def render(svg_path, png_path, size, chrome):
    with tempfile.TemporaryDirectory() as tmp:
        html = os.path.join(tmp, 'i.html')
        with open(html, 'w') as f:
            f.write(f'<html><body style="margin:0;background:transparent">'
                    f'<img src="file://{svg_path}" width="{size}" height="{size}" style="display:block"></body></html>')
        subprocess.run([chrome, '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
                        '--allow-file-access-from-files', '--default-background-color=00000000',
                        f'--window-size={size},{size}', f'--screenshot={png_path}', f'file://{html}'],
                       check=True, capture_output=True)


def main():
    tmp = tempfile.mkdtemp()
    files = {os.path.join(OUT, 'icon.svg'): design(True), os.path.join(tmp, 'icon-maskable.svg'): design(False)}
    for path, svg in files.items():
        with open(path, 'w') as f:
            f.write(svg)
    chrome = shutil.which('chromium') or shutil.which('google-chrome') or shutil.which('chromium-browser')
    if not chrome:
        raise SystemExit('Chromium/Chrome not found; icon.svg written, PNGs not rendered.')
    icon, mask = list(files)
    for src, png, size in [(icon, 'icon-192.png', 192), (icon, 'icon-512.png', 512),
                           (mask, 'icon-maskable-512.png', 512), (mask, 'apple-touch-icon.png', 180)]:
        render(src, os.path.join(OUT, png), size, chrome)
        print('wrote', os.path.relpath(os.path.join(OUT, png), ROOT))
    shutil.rmtree(tmp, ignore_errors=True)


if __name__ == '__main__':
    main()
