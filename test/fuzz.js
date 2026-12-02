const fs = require('fs');
const ZMachine = require('../web/zmachine.js');
const story = fs.readFileSync(require('path').join(__dirname, '../web/zork1.z3'));
const words = 'n s e w ne nw se sw u d in out look take drop open close read eat drink kill attack get put inventory score again wait climb tree egg lamp sword rug trap door window mailbox leaflet all bottle water sack garlic rope knife troll thief diagnose turn on off light move push pull tie give throw examine search pray jump yell xyzzy echo ulysses odysseus wind boat inflate pump dig sand coffin, and . then it with to from under behind 1 42 -7 " é'.split(' ');
let total = 0;
for (let seed = 1; seed <= 40; seed++) {
  let rnd = seed * 7919; const R = n => (rnd = (rnd * 1103515245 + 12345) & 0x7fffffff) % n;
  const vm = new ZMachine(story, { seed, print(){}, status(){} });
  let r = vm.run(), saved = null;
  try {
    for (let i = 0; i < 600 && r.type !== 'quit'; i++) {
      if (r.type === 'busy') { r = vm.run(); continue; }
      if (r.type === 'save') { saved = vm.serialize(r.state); r = vm.finishSave(true); continue; }
      if (r.type === 'restore') { r = vm.finishRestore(saved ? vm.deserialize(saved) : null); continue; }
      const n = 1 + R(5); const cmd = Array.from({length:n}, () => words[R(words.length)]).join(' ');
      const c = R(100) === 0 ? 'save' : R(150) === 0 ? 'restore' : R(300) === 0 ? 'restart' : cmd;
      r = vm.input(c); total++;
      if (r.type === 'input' && R(3) === 0) r = vm.input('y');
    }
  } catch (e) { console.log(`seed ${seed}: ${e.message}`); process.exitCode = 1; }
}
console.log('commands executed:', total);
