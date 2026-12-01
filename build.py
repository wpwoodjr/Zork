#!/usr/bin/env python3
"""Build the web player into dist/: the installable site (GitHub Pages).

A full HTML document with the interpreter inlined, PWA manifest, service
worker, icons, the story file as base64 JSON, and its license.
"""
import base64
import hashlib
import json
import os
import shutil

ROOT = os.path.dirname(os.path.abspath(__file__))
P = lambda *a: os.path.join(ROOT, *a)  # noqa: E731

HEAD_EXTRAS = '''<meta name="theme-color" content="#1d3a29">
<link rel="manifest" href="manifest.webmanifest">
<link rel="icon" href="icon.svg" type="image/svg+xml">
<link rel="icon" href="icon-192.png" sizes="192x192" type="image/png">
<link rel="apple-touch-icon" href="apple-touch-icon.png">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Zork">
<meta name="description" content="Play the original Zork I in your browser, on a Z-machine interpreter written for the web.">'''


def read(*a):
    with open(P(*a), encoding='utf-8') as f:
        return f.read()


def write(path, text):
    with open(path, 'w', encoding='utf-8') as f:
        f.write(text)


def main():
    src = read('web', 'index.src.html')
    js = read('zmachine.js')
    assert '</script' not in js
    src = src.replace('/*@@ZMACHINE@@*/', js)
    head, body = src.split('<!--@@BODY@@-->')

    shutil.rmtree(P('dist'), ignore_errors=True)
    os.makedirs(P('dist'))

    page = ('<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n'
            '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-content">\n'
            + head.replace('<!--@@HEAD-EXTRAS@@-->', HEAD_EXTRAS)
            + '</head>\n<body>' + body + '</body>\n</html>\n')
    write(P('dist', 'index.html'), page)

    story = open(P('story', 'zork1.z3'), 'rb').read()
    story_json = json.dumps({'name': 'zork1.z3', 'title': 'Zork I', 'release': 119, 'serial': '880429',
                             'base64': base64.b64encode(story).decode()})
    write(P('dist', 'zork1.json'), story_json)
    shutil.copy(P('story', 'LICENSE-zork1.txt'), P('dist', 'LICENSE-zork1.txt'))

    for name in sorted(os.listdir(P('web', 'static'))):
        if name != 'icon-maskable.svg':  # source for the PNG only
            shutil.copy(P('web', 'static', name), P('dist', name))

    # Stamp the service worker with a hash of everything it caches.
    h = hashlib.sha256()
    for name in sorted(os.listdir(P('dist'))):
        h.update(name.encode())
        h.update(open(P('dist', name), 'rb').read())
    write(P('dist', 'sw.js'), read('web', 'sw.js').replace('@@VERSION@@', h.hexdigest()[:12]))

    print('built dist/')
    print('serve with: cd dist && python3 -m http.server 8000')


if __name__ == '__main__':
    main()
