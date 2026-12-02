// Headless runner: node test/play.js story.z3 "cmd1" "cmd2" ...   (or commands on stdin, one per line)
const fs = require('fs');
const ZMachine = require('../web/zmachine.js');
const [story, ...cmds] = process.argv.slice(2);
const commands = cmds.length ? cmds : fs.readFileSync(0, 'utf8').split('\n').filter(Boolean);
let out = '', status = null, saves = {};
const vm = new ZMachine(fs.readFileSync(story), {
  seed: 12345,
  print: (t, w) => { if (!w) out += t; },
  status: (s) => { status = s; },
});
let r = vm.run();
const settle = () => { for (;;) {
  if (r.type === 'busy') r = vm.run();
  else if (r.type === 'save') { saves.slot = JSON.stringify(vm.serialize(r.state)); r = vm.finishSave(true); }
  else if (r.type === 'restore') { r = vm.finishRestore(saves.slot ? vm.deserialize(JSON.parse(saves.slot)) : null); }
  else return; } };
for (const cmd of commands) {
  settle();
  if (r.type === 'quit') break;
  out += cmd + '\n';
  r = vm.input(cmd);
}
settle();
process.stdout.write(out);
console.log(`\n--- status: ${JSON.stringify(status)} | final: ${r.type}`);
