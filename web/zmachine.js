/*
 * zmachine.js — a small Z-machine (version 3) interpreter core.
 *
 * Platform-agnostic: works as a browser <script> (window.ZMachine) or a
 * Node module (require('./zmachine.js')). The VM never blocks; it runs
 * until it needs something from the host and returns a status object:
 *
 *   { type: 'input' }    – waiting for a line of text  → vm.input(line)
 *   { type: 'save',  state } – game wants to save      → vm.finishSave(ok)
 *   { type: 'restore' }  – game wants to restore       → vm.finishRestore(stateOrNull)
 *   { type: 'busy' }     – step budget used up, call vm.run() again soon
 *   { type: 'quit' }     – game ended
 *
 * Host callbacks (all optional), passed in opts:
 *   print(text, window)     – window 0 = main, 1 = upper
 *   status({location, score, moves, time})
 *   splitWindow(lines)      – upper window resized (and cleared)
 *   setWindow(window)
 *   restarted()             – game executed `restart`; clear the screen
 *
 * Reference: The Z-Machine Standards Document 1.1.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ZMachine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---- Text alphabets (v2+) -------------------------------------------------
  const A0 = 'abcdefghijklmnopqrstuvwxyz';
  const A1 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  // Index 0 (z-char 6) is the 10-bit ZSCII escape, index 1 (z-char 7) is newline.
  const A2 = '\0\n0123456789.,!?_#\'"/\\-:()';

  // Default ZSCII 155..223 → Unicode (Standard §3.8.5.3)
  const EXTRA = 'äöüÄÖÜß»«ëïÿËÏáéíóúýÁÉÍÓÚÝàèìòùÀÈÌÒÙâêîôûÂÊÎÔÛåÅøØãñõÃÑÕæÆçÇþðÞÐ£œŒ¡¿';

  const s16 = (x) => (x << 16) >> 16;

  function zsciiToChar(c) {
    if (c === 13 || c === 10) return '\n';
    if (c >= 32 && c <= 126) return String.fromCharCode(c);
    if (c >= 155 && c < 155 + EXTRA.length) return EXTRA[c - 155];
    if (c === 9) return ' ';
    return '';
  }

  function charToZscii(ch) {
    const c = ch.charCodeAt(0);
    if (c >= 32 && c <= 126) return c;
    const i = EXTRA.indexOf(ch);
    if (i >= 0) return 155 + i;
    return 63; // '?'
  }

  // ---- base64 helpers (browser + node) --------------------------------------
  function toBase64(bytes) {
    if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function fromBase64(str) {
    if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(str, 'base64'));
    const s = atob(str);
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }

  // Small seedable PRNG (mulberry32)
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  class ZMachineError extends Error {}

  class ZMachine {
    constructor(storyBytes, opts = {}) {
      this.original = new Uint8Array(storyBytes);
      this.version = this.original[0];
      if (!(this.version >= 1 && this.version <= 8) || this.original.length < 64) {
        throw new ZMachineError('This is not a Z-machine story file.');
      }
      if (this.version !== 3) {
        throw new ZMachineError(
          `This story file is Z-machine version ${this.version}; this interpreter supports version 3 games only.`
        );
      }
      const noop = () => {};
      this.host = {
        print: opts.print || noop,
        status: opts.status || noop,
        splitWindow: opts.splitWindow || noop,
        setWindow: opts.setWindow || noop,
        restarted: opts.restarted || noop,
      };
      this.stepBudget = opts.stepBudget || 500000;
      this.seedRandom(opts.seed);
      this.ops = [];

      const o = this.original;
      const rw = (a) => (o[a] << 8) | o[a + 1];
      this.release = rw(0x02);
      this.serial = String.fromCharCode(...o.subarray(0x12, 0x18));
      this.checksum = rw(0x1c);
      this.staticBase = rw(0x0e);
      this.fileLength = rw(0x1a) * 2 || o.length;
      this.buildDictionary();
      this.reset();
    }

    // ---- lifecycle ----------------------------------------------------------
    reset(keepFlags2) {
      const keep = keepFlags2 && this.mem ? this.mem[0x11] & 0x03 : 0;
      this.mem = this.original.slice();
      const m = this.mem;
      m[0x01] = (m[0x01] & ~0x10) | 0x20; // status line available, split screen available
      m[0x11] = (m[0x11] & ~0x03) | keep;
      m[0x32] = 1; m[0x33] = 1;            // Standard 1.1
      this.globals = this.rw(0x0c);
      this.objTable = this.rw(0x0a);
      this.abbrevTable = this.rw(0x18);
      this.stack = [];
      this.frames = [{ locals: [], retPC: 0, store: -1, base: 0 }];
      this.frame = this.frames[0];
      this.pc = this.rw(0x06);
      this.stream3 = [];
      this.screenOn = true;
      this.pendingRead = null;
      this.pendingSave = false;
      this.pendingRestore = false;
      this.finished = false;
    }

    seedRandom(seed) {
      this.seqMode = 0;
      this.rng = mulberry32(seed === undefined ? (Math.random() * 2 ** 32) >>> 0 : seed);
    }

    // ---- memory -------------------------------------------------------------
    rw(a) { return (this.mem[a] << 8) | this.mem[a + 1]; }
    ww(a, v) {
      this.checkWrite(a + 1);
      this.mem[a] = (v >> 8) & 0xff;
      this.mem[a + 1] = v & 0xff;
    }
    wb(a, v) { this.checkWrite(a); this.mem[a] = v & 0xff; }
    checkWrite(a) {
      if (a >= this.staticBase) this.fail(`write to static memory at ${a.toString(16)}`);
    }
    fail(msg) { throw new ZMachineError(`${msg} (pc=${this.pc.toString(16)})`); }

    // ---- variables ----------------------------------------------------------
    readVar(v) {
      if (v === 0) {
        if (this.stack.length <= this.frame.base) this.fail('stack underflow');
        return this.stack.pop();
      }
      if (v < 16) return this.frame.locals[v - 1];
      return this.rw(this.globals + 2 * (v - 16));
    }
    writeVar(v, x) {
      x &= 0xffff;
      if (v === 0) this.stack.push(x);
      else if (v < 16) this.frame.locals[v - 1] = x;
      else this.ww(this.globals + 2 * (v - 16), x);
    }
    // "Indirect" references (inc, dec, store, load, pull…) act on the stack top in place.
    peekVar(v) {
      if (v === 0) {
        if (this.stack.length <= this.frame.base) this.fail('stack underflow');
        return this.stack[this.stack.length - 1];
      }
      return this.readVar(v);
    }
    pokeVar(v, x) {
      if (v === 0) {
        if (this.stack.length <= this.frame.base) this.fail('stack underflow');
        this.stack[this.stack.length - 1] = x & 0xffff;
      } else this.writeVar(v, x);
    }

    // ---- control flow -------------------------------------------------------
    store(v) { this.writeVar(this.mem[this.pc++], v); }

    branch(cond) {
      const b = this.mem[this.pc++];
      let off;
      if (b & 0x40) off = b & 0x3f;
      else {
        off = ((b & 0x3f) << 8) | this.mem[this.pc++];
        if (off & 0x2000) off -= 0x4000;
      }
      if (!!(b & 0x80) === !!cond) {
        if (off === 0) this.ret(0);
        else if (off === 1) this.ret(1);
        else this.pc += off - 2;
      }
    }

    call(paddr, args, storeVar) {
      if (paddr === 0) {
        if (storeVar >= 0) this.writeVar(storeVar, 0);
        return;
      }
      let a = paddr * 2;
      const n = this.mem[a++];
      if (n > 15) this.fail(`bad routine at ${a.toString(16)}`);
      const locals = new Array(n);
      for (let i = 0; i < n; i++, a += 2) locals[i] = this.rw(a);
      for (let i = 0; i < n && i < args.length; i++) locals[i] = args[i];
      const f = { locals, retPC: this.pc, store: storeVar, base: this.stack.length };
      this.frames.push(f);
      this.frame = f;
      this.pc = a;
    }

    ret(v) {
      if (this.frames.length < 2) this.fail('return from main routine');
      const f = this.frames.pop();
      this.frame = this.frames[this.frames.length - 1];
      this.stack.length = f.base;
      this.pc = f.retPC;
      if (f.store >= 0) this.writeVar(f.store, v);
    }

    // ---- text ---------------------------------------------------------------
    // Decode a Z-string at byte address `addr`. Returns { text, end }.
    decode(addr, noAbbrev) {
      const m = this.mem;
      const z = [];
      for (;;) {
        const w = (m[addr] << 8) | m[addr + 1];
        addr += 2;
        z.push((w >> 10) & 31, (w >> 5) & 31, w & 31);
        if (w & 0x8000 || addr >= m.length) break;
      }
      let out = '';
      let shift = 0;
      for (let i = 0; i < z.length; i++) {
        const c = z[i];
        if (c === 0) { out += ' '; shift = 0; }
        else if (c >= 1 && c <= 3) {
          if (noAbbrev || i + 1 >= z.length) break;
          const idx = 32 * (c - 1) + z[++i];
          const wa = this.rw(this.abbrevTable + 2 * idx) * 2;
          out += this.decode(wa, true).text;
          shift = 0;
        } else if (c === 4) shift = 1;
        else if (c === 5) shift = 2;
        else if (shift === 2 && c === 6) {
          if (i + 2 >= z.length) break;
          out += zsciiToChar((z[i + 1] << 5) | z[i + 2]);
          i += 2;
          shift = 0;
        } else {
          out += (shift === 0 ? A0 : shift === 1 ? A1 : A2)[c - 6];
          shift = 0;
        }
      }
      return { text: out, end: addr };
    }

    // Encode (lowercase) text into the 4-byte v3 dictionary form; returns a key string.
    encodeWord(word) {
      const z = [];
      for (const ch of word) {
        if (z.length >= 6) break;
        let i = A0.indexOf(ch);
        if (i >= 0) { z.push(i + 6); continue; }
        i = A2.indexOf(ch, 2);
        if (i >= 2) { z.push(5, i + 6); continue; }
        const c = charToZscii(ch);
        z.push(5, 6, c >> 5, c & 31);
      }
      while (z.length < 6) z.push(5);
      const w1 = (z[0] << 10) | (z[1] << 5) | z[2];
      const w2 = 0x8000 | (z[3] << 10) | (z[4] << 5) | z[5];
      return String.fromCharCode(w1 >> 8, w1 & 0xff, w2 >> 8, w2 & 0xff);
    }

    print(text) {
      if (!text) return;
      if (this.stream3.length) {
        const t = this.stream3[this.stream3.length - 1];
        for (const ch of text) {
          this.wb(t.addr + 2 + t.len, ch === '\n' ? 13 : charToZscii(ch));
          t.len++;
        }
        return;
      }
      if (this.screenOn) this.host.print(text, this.window || 0);
    }

    // ---- dictionary & parsing -----------------------------------------------
    buildDictionary() {
      const o = this.original;
      let a = (o[0x08] << 8) | o[0x09];
      const nsep = o[a++];
      this.separators = [];
      for (let i = 0; i < nsep; i++) this.separators.push(zsciiToChar(o[a++]));
      const entryLen = o[a++];
      const count = Math.abs(s16((o[a] << 8) | o[a + 1]));
      a += 2;
      this.dict = new Map();
      for (let i = 0; i < count; i++, a += entryLen) {
        this.dict.set(String.fromCharCode(o[a], o[a + 1], o[a + 2], o[a + 3]), a);
      }
    }

    tokenise(textAddr, parseAddr) {
      const m = this.mem;
      const chars = [];
      for (let i = textAddr + 1; m[i] !== 0; i++) chars.push(zsciiToChar(m[i]));
      const words = [];
      let cur = null;
      chars.forEach((ch, i) => {
        if (ch === ' ') { cur = null; return; }
        if (this.separators.includes(ch)) {
          cur = null;
          words.push({ text: ch, pos: i });
          return;
        }
        if (!cur) { cur = { text: '', pos: i }; words.push(cur); }
        cur.text += ch;
      });
      const max = m[parseAddr];
      const n = Math.min(words.length, max);
      this.wb(parseAddr + 1, n);
      for (let i = 0; i < n; i++) {
        const w = words[i];
        const e = parseAddr + 2 + 4 * i;
        this.ww(e, this.dict.get(this.encodeWord(w.text)) || 0);
        this.wb(e + 2, w.text.length);
        this.wb(e + 3, w.pos + 1);
      }
    }

    // ---- objects ------------------------------------------------------------
    objAddr(n) {
      if (n < 1 || n > 255) this.fail(`bad object number ${n}`);
      return this.objTable + 62 + (n - 1) * 9;
    }
    parent(n) { return n ? this.mem[this.objAddr(n) + 4] : 0; }
    sibling(n) { return n ? this.mem[this.objAddr(n) + 5] : 0; }
    child(n) { return n ? this.mem[this.objAddr(n) + 6] : 0; }
    propTable(n) { return this.rw(this.objAddr(n) + 7); }
    objName(n) {
      if (!n) return '';
      const pt = this.propTable(n);
      return this.mem[pt] ? this.decode(pt + 1).text : '';
    }

    testAttr(n, a) { return n ? !!(this.mem[this.objAddr(n) + (a >> 3)] & (0x80 >> (a & 7))) : false; }
    setAttr(n, a, on) {
      if (!n) return;
      const addr = this.objAddr(n) + (a >> 3);
      const bit = 0x80 >> (a & 7);
      this.wb(addr, on ? this.mem[addr] | bit : this.mem[addr] & ~bit);
    }

    removeObj(o) {
      if (!o) return;
      const m = this.mem;
      const oa = this.objAddr(o);
      const p = m[oa + 4];
      if (!p) return;
      const pa = this.objAddr(p);
      if (m[pa + 6] === o) m[pa + 6] = m[oa + 5];
      else {
        for (let c = m[pa + 6]; c; ) {
          const ca = this.objAddr(c);
          if (m[ca + 5] === o) { m[ca + 5] = m[oa + 5]; break; }
          c = m[ca + 5];
        }
      }
      m[oa + 4] = 0;
      m[oa + 5] = 0;
    }

    insertObj(o, d) {
      if (!o || !d) return;
      this.removeObj(o);
      const oa = this.objAddr(o), da = this.objAddr(d);
      this.mem[oa + 4] = d;
      this.mem[oa + 5] = this.mem[da + 6];
      this.mem[da + 6] = o;
    }

    firstProp(n) { const pt = this.propTable(n); return pt + 1 + 2 * this.mem[pt]; }
    findProp(n, p) {
      if (!n) return 0;
      for (let a = this.firstProp(n); ; ) {
        const sb = this.mem[a];
        const num = sb & 31;
        if (!sb || num < p) return 0;
        if (num === p) return a;
        a += 2 + (sb >> 5);
      }
    }
    getProp(n, p) {
      const a = this.findProp(n, p);
      if (!a) return this.rw(this.objTable + 2 * (p - 1));
      return (this.mem[a] >> 5) === 0 ? this.mem[a + 1] : this.rw(a + 1);
    }
    putProp(n, p, v) {
      const a = this.findProp(n, p);
      if (!a) this.fail(`put_prop: object ${n} has no property ${p}`);
      if ((this.mem[a] >> 5) === 0) this.wb(a + 1, v);
      else this.ww(a + 1, v);
    }
    nextProp(n, p) {
      if (!n) return 0;
      let a;
      if (p === 0) a = this.firstProp(n);
      else {
        a = this.findProp(n, p);
        if (!a) this.fail(`get_next_prop: object ${n} has no property ${p}`);
        a += 2 + (this.mem[a] >> 5);
      }
      return this.mem[a] & 31;
    }

    // ---- status line --------------------------------------------------------
    updateStatus() {
      const loc = this.readGlobal(0);
      const a = s16(this.readGlobal(1)), b = this.readGlobal(2);
      const isTime = !!(this.mem[1] & 0x02);
      this.host.status({
        location: this.objName(loc),
        score: isTime ? null : a,
        moves: isTime ? null : b,
        time: isTime ? { hours: a, minutes: b } : null,
      });
    }
    readGlobal(i) { return this.rw(this.globals + 2 * i); }

    random(n) {
      n = s16(n);
      if (n > 0) {
        if (this.seqMode) {
          this.seqCount = (this.seqCount % this.seqMode) + 1;
          return ((this.seqCount - 1) % n) + 1;
        }
        return Math.floor(this.rng() * n) + 1;
      }
      if (n === 0) this.seedRandom();
      else if (-n < 1000) { this.seqMode = -n; this.seqCount = 0; }
      else this.seedRandom(-n);
      return 0;
    }

    verify() {
      let sum = 0;
      for (let i = 0x40; i < this.fileLength && i < this.original.length; i++) sum += this.original[i];
      return (sum & 0xffff) === this.checksum;
    }

    // ---- save / restore / undo state ----------------------------------------
    snapshot() {
      return {
        pc: this.pc,
        stack: this.stack.slice(),
        frames: this.frames.map((f) => ({ locals: f.locals.slice(), retPC: f.retPC, store: f.store, base: f.base })),
        dyn: this.mem.slice(0, this.staticBase),
        pendingRead: this.pendingRead ? { ...this.pendingRead } : null,
      };
    }

    loadSnapshot(s) {
      const flags2 = this.mem[0x11] & 0x03;
      this.mem.set(s.dyn, 0);
      this.mem[0x11] = (this.mem[0x11] & ~0x03) | flags2;
      this.mem[0x01] = (this.mem[0x01] & ~0x10) | 0x20;
      this.pc = s.pc;
      this.stack = s.stack.slice();
      this.frames = s.frames.map((f) => ({ locals: f.locals.slice(), retPC: f.retPC, store: f.store, base: f.base }));
      this.frame = this.frames[this.frames.length - 1];
      this.pendingRead = s.pendingRead ? { ...s.pendingRead } : null;
      this.stream3 = [];
      this.finished = false;
    }

    // Portable save format (JSON-safe).
    serialize(s) {
      return {
        format: 'zweb-save-1',
        release: this.release,
        serial: this.serial,
        checksum: this.checksum,
        pc: s.pc,
        stack: s.stack,
        frames: s.frames,
        dyn: toBase64(s.dyn),
        pendingRead: s.pendingRead || null,
      };
    }
    deserialize(obj) {
      if (!obj || obj.format !== 'zweb-save-1') throw new ZMachineError('Not a save file for this interpreter.');
      if (obj.release !== this.release || obj.serial !== this.serial || obj.checksum !== this.checksum) {
        throw new ZMachineError('That save file belongs to a different game or release.');
      }
      const dyn = fromBase64(obj.dyn);
      if (dyn.length !== this.staticBase) throw new ZMachineError('Corrupt save file.');
      return { pc: obj.pc, stack: obj.stack, frames: obj.frames, dyn, pendingRead: obj.pendingRead || null };
    }

    // ---- host-facing resume points ------------------------------------------
    input(line) {
      if (!this.pendingRead) throw new ZMachineError('The game is not waiting for input.');
      const { text, parse } = this.pendingRead;
      this.pendingRead = null;
      const max = Math.max(0, this.mem[text] - 1);
      const zs = [];
      for (const ch of line.toLowerCase()) {
        if (zs.length >= max) break;
        zs.push(charToZscii(ch));
      }
      zs.forEach((c, i) => this.wb(text + 1 + i, c));
      this.wb(text + 1 + zs.length, 0);
      if (parse) this.tokenise(text, parse);
      return this.run();
    }

    finishSave(ok) {
      if (!this.pendingSave) throw new ZMachineError('No save in progress.');
      this.pendingSave = false;
      this.branch(ok);
      return this.run();
    }

    finishRestore(state) {
      if (!this.pendingRestore) throw new ZMachineError('No restore in progress.');
      this.pendingRestore = false;
      if (state) {
        this.loadSnapshot(state);
        this.branch(true); // resume as if the original `save` succeeded
      } else {
        this.branch(false);
      }
      return this.run();
    }

    readOperand(t) {
      const m = this.mem;
      if (t === 0) { const v = (m[this.pc] << 8) | m[this.pc + 1]; this.pc += 2; return v; }
      if (t === 1) return m[this.pc++];
      return this.readVar(m[this.pc++]);
    }

    // ---- main loop ----------------------------------------------------------
    run() {
      if (this.finished) return { type: 'quit' };
      if (this.pendingRead) return { type: 'input' };
      for (let n = 0; n < this.stepBudget; n++) {
        const r = this.step();
        if (r) return r;
      }
      return { type: 'busy' };
    }

    step() {
      const m = this.mem;
      const ops = this.ops;
      ops.length = 0;
      const b = m[this.pc++];
      let kind, num;
      if (b < 0x80) {
        kind = 2;
        num = b & 0x1f;
        ops.push(b & 0x40 ? this.readVar(m[this.pc++]) : m[this.pc++]);
        ops.push(b & 0x20 ? this.readVar(m[this.pc++]) : m[this.pc++]);
      } else if (b < 0xc0) {
        const t = (b >> 4) & 3;
        num = b & 0x0f;
        if (t === 3) kind = 0;
        else { kind = 1; ops.push(this.readOperand(t)); }
      } else {
        kind = b & 0x20 ? 3 : 2;
        num = b & 0x1f;
        const types = m[this.pc++];
        for (let sh = 6; sh >= 0; sh -= 2) {
          const t = (types >> sh) & 3;
          if (t === 3) break;
          ops.push(this.readOperand(t));
        }
      }
      const [a, c] = ops; // (c = second operand)

      if (kind === 2) {
        switch (num) {
          case 1: this.branch(ops.slice(1).includes(a)); return;            // je
          case 2: this.branch(s16(a) < s16(c)); return;                     // jl
          case 3: this.branch(s16(a) > s16(c)); return;                     // jg
          case 4: { const v = s16(this.peekVar(a)) - 1; this.pokeVar(a, v); this.branch(v < s16(c)); return; } // dec_chk
          case 5: { const v = s16(this.peekVar(a)) + 1; this.pokeVar(a, v); this.branch(v > s16(c)); return; } // inc_chk
          case 6: this.branch(this.parent(a) === c); return;                // jin
          case 7: this.branch((a & c) === c); return;                       // test
          case 8: this.store(a | c); return;                                // or
          case 9: this.store(a & c); return;                                // and
          case 10: this.branch(this.testAttr(a, c)); return;                // test_attr
          case 11: this.setAttr(a, c, true); return;                        // set_attr
          case 12: this.setAttr(a, c, false); return;                       // clear_attr
          case 13: this.pokeVar(a, c); return;                              // store
          case 14: this.insertObj(a, c); return;                            // insert_obj
          case 15: this.store(this.rw((a + 2 * c) & 0xffff)); return;       // loadw
          case 16: this.store(m[(a + c) & 0xffff]); return;                 // loadb
          case 17: this.store(this.getProp(a, c)); return;                  // get_prop
          case 18: { const p = this.findProp(a, c); this.store(p ? p + 1 : 0); return; } // get_prop_addr
          case 19: this.store(this.nextProp(a, c)); return;                 // get_next_prop
          case 20: this.store(s16(a) + s16(c)); return;                     // add
          case 21: this.store(s16(a) - s16(c)); return;                     // sub
          case 22: this.store(Math.imul(s16(a), s16(c))); return;           // mul
          case 23: if (!c) this.fail('division by zero'); this.store(Math.trunc(s16(a) / s16(c))); return; // div
          case 24: if (!c) this.fail('modulo by zero'); this.store(s16(a) % s16(c)); return;               // mod
        }
      } else if (kind === 1) {
        switch (num) {
          case 0: this.branch(a === 0); return;                             // jz
          case 1: { const v = this.sibling(a); this.store(v); this.branch(v !== 0); return; } // get_sibling
          case 2: { const v = this.child(a); this.store(v); this.branch(v !== 0); return; }   // get_child
          case 3: this.store(this.parent(a)); return;                       // get_parent
          case 4: this.store(a ? (m[a - 1] >> 5) + 1 : 0); return;          // get_prop_len
          case 5: this.pokeVar(a, s16(this.peekVar(a)) + 1); return;        // inc
          case 6: this.pokeVar(a, s16(this.peekVar(a)) - 1); return;        // dec
          case 7: this.print(this.decode(a).text); return;                  // print_addr
          case 9: this.removeObj(a); return;                                // remove_obj
          case 10: this.print(this.objName(a)); return;                     // print_obj
          case 11: this.ret(a); return;                                     // ret
          case 12: this.pc += s16(a) - 2; return;                           // jump
          case 13: this.print(this.decode(a * 2).text); return;             // print_paddr
          case 14: this.store(this.peekVar(a)); return;                     // load
          case 15: this.store(~a); return;                                  // not
        }
      } else if (kind === 0) {
        switch (num) {
          case 0: this.ret(1); return;                                      // rtrue
          case 1: this.ret(0); return;                                      // rfalse
          case 2: { const d = this.decode(this.pc); this.pc = d.end; this.print(d.text); return; }   // print
          case 3: { const d = this.decode(this.pc); this.pc = d.end; this.print(d.text + '\n'); this.ret(1); return; } // print_ret
          case 4: return;                                                   // nop
          case 5: this.pendingSave = true; return { type: 'save', state: this.snapshot() }; // save
          case 6: this.pendingRestore = true; return { type: 'restore' };   // restore
          case 7: this.reset(true); this.host.restarted(); return;          // restart
          case 8: this.ret(this.readVar(0)); return;                        // ret_popped
          case 9: this.readVar(0); return;                                  // pop
          case 10: this.finished = true; return { type: 'quit' };           // quit
          case 11: this.print('\n'); return;                                // new_line
          case 12: this.updateStatus(); return;                             // show_status
          case 13: this.branch(this.verify()); return;                      // verify
          case 15: this.branch(true); return;                               // piracy
        }
      } else {
        switch (num) {
          case 0: { const sv = m[this.pc++]; this.call(a, ops.slice(1), sv); return; } // call
          case 1: this.ww((a + 2 * c) & 0xffff, ops[2]); return;            // storew
          case 2: this.wb((a + c) & 0xffff, ops[2]); return;                // storeb
          case 3: this.putProp(a, c, ops[2]); return;                       // put_prop
          case 4: this.updateStatus(); this.pendingRead = { text: a, parse: c }; return { type: 'input' }; // sread
          case 5: this.print(zsciiToChar(a)); return;                       // print_char
          case 6: this.print(String(s16(a))); return;                       // print_num
          case 7: this.store(this.random(a)); return;                       // random
          case 8: this.writeVar(0, a); return;                              // push
          case 9: { const v = this.readVar(0); this.pokeVar(a, v); return; } // pull
          case 10: this.host.splitWindow(a); return;                        // split_window
          case 11: this.window = a; this.host.setWindow(a); return;         // set_window
          case 19: {                                                        // output_stream
            const n = s16(a);
            if (n === 1) this.screenOn = true;
            else if (n === -1) this.screenOn = false;
            else if (n === 2) this.mem[0x11] |= 1;
            else if (n === -2) this.mem[0x11] &= ~1;
            else if (n === 3) this.stream3.push({ addr: c, len: 0 });
            else if (n === -3) {
              const t = this.stream3.pop();
              if (t) this.ww(t.addr, t.len);
            }
            return;
          }
          case 20: return;                                                  // input_stream
          case 21: return;                                                  // sound_effect
        }
      }
      this.pc -= 1;
      this.fail(`unknown opcode ${['0OP', '1OP', '2OP', 'VAR'][kind]}:${num} (byte ${b.toString(16)})`);
    }
  }

  ZMachine.Error = ZMachineError;
  ZMachine.toBase64 = toBase64;
  ZMachine.fromBase64 = fromBase64;
  return ZMachine;
});
