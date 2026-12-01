#!/bin/sh
# Builds dist/: a self-contained index.html (interpreter inlined) + the story file + license.
set -e
cd "$(dirname "$0")"
mkdir -p dist
python3 - <<'PY'
src = open('web/index.src.html').read()
js = open('zmachine.js').read()
assert '</script' not in js
open('dist/index.html', 'w').write(src.replace('/*@@ZMACHINE@@*/', js))
PY
python3 -c "import base64,json; d=open('story/zork1.z3','rb').read(); json.dump({'name':'zork1.z3','release':119,'serial':'880429','base64':base64.b64encode(d).decode()}, open('dist/zork1.json','w'))"
cp story/LICENSE-zork1.txt dist/LICENSE-zork1.txt
echo "built dist/ — serve with: cd dist && python3 -m http.server 8000"
