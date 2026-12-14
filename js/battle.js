'use strict';
// ===== Videl RPG 戦闘（スタミナ制・素早さ順） =====
// 1ラウンドの流れ（ドラクエ風）
//   ① コマンド入力：「行動（通常攻撃／強攻撃／守りに徹する）」と「受け方（ガード／回避／カウンター）」を選ぶ
//   ② 素早さで行動順を決める（通常攻撃は速い・強攻撃は遅い・ビーデルは疲れるほど遅くなる）
//   ③ 速いほうから行動。相手の攻撃は②で選んだ受け方で受ける
//   ・先に組み付かれる／ダウンさせられると、自分の攻撃はキャンセル
//   ・先に一撃を入れると、相手の強攻撃を怯ませて止めることがある
// ・表示されるのはビーデルのスタミナだけ。スタミナは回復しない
// ・スタミナが0でも負けにはならない。プレイヤーが「降参」を押すまで戦闘は続く
// ・スタミナ0の状態で受けたダメージは隠しパラメータ「体力」を削る。体力が0になると強制敗北
// 数値は CFG でまとめて調整できる。URLに ?debug を付けると隠しパラメータが見える。

const $ = s => document.querySelector(s);
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
const pick = a => a[Math.floor(Math.random() * a.length)];
const DEBUG = new URLSearchParams(location.search).has('debug');
// 画像も更新が反映されるように、index.html の ?v=… を画像URLにも付ける
const ASSET_V = ((document.currentScript && document.currentScript.src) || '').match(/\?v=\w+/)?.[0] || '';

const CFG = {
  hero:  { name: 'ビーデル',     st: 100, vit: 60 },
  enemy: { name: '仮面の格闘家', st: 110, vit: 24 },
  // スタミナ消費（行動）
  cost: { attack: 3, strong: 7, focus: 0, struggle: 5, endure: 0, stand: 4, cover: 0, roll: 5,
          grab: 10, hold: 2, throw: 6, none: 0 },
  // スタミナ消費（受け方：実際に攻撃を受けたときだけ）
  defCost: { guard: 1, evade: 3, counter: 3, none: 0 },
  // 当たったときに削る量（スタミナ → 0を超えた分は体力へ）
  hit: { attack: 7, strong: 18, grab: 7, hold: 7, throw: 16, chip: 1, parry: 5, whiff: 7, counter: 10 },
  vitCap: 12,           // スタミナ0のとき、1回の被弾で体力が減る量の上限
  // 基本成功率（スタミナ満タン時）
  base: { attack: .92, strong: .78, guard: .90, evade: .85, counter: .60, struggle: .45,
          stand: .80, roll: .50, grab: .75, throw: .90 },
  floor: { hero: .12, enemy: .70 },   // スタミナ0のときに成功率に掛かる倍率
  focusBonus: .2,                     // 守りに徹したときの受け方成功率アップ
  // 素早さ
  speed: { hero: 50, enemy: 48, rand: 25,
           mod: { attack: 1.15, strong: .8, focus: 1, grab: .9, hold: 1, throw: .8, struggle: .9, stand: .85 } },
  flinch: .35,          // 先に攻撃を受けたとき、強攻撃が怯んで止まる確率
  downMul: 1.3, coverMul: .5, endureMul: .5, openingMul: 1.3, guardBreakMul: .6,
  hintTruth: .75,
  lineDelay: 480,       // 文章を1行ずつ出す間隔（ミリ秒）
};

const ACTIONS = {
  // ① 行動
  attack:   ['通常攻撃', '素早い一撃。ガードされやすい'],
  strong:   ['強攻撃',   'ガードを崩す。遅く、回避されると隙ができる'],
  focus:    ['守りに徹する', '攻撃しない。受け方の成功率が上がる'],
  // ② 受け方
  guard:    ['ガード',   '通常攻撃を受け流す。組み技には無力'],
  evade:    ['回避',     '強攻撃・組み技をかわして隙を作る'],
  counter:  ['カウンター', '通常攻撃・組み技を返す。強攻撃には弱い'],
  // 組み付かれているとき
  struggle: ['もがく',   '締め付けから抜け出そうとする'],
  endure:   ['耐える',   '締め付けのダメージを半分にする'],
  // ダウンしているとき
  stand:    ['立ち上がる', '起き上がる（追撃は無防備で受ける）'],
  cover:    ['身を守る', '追撃のダメージを半分にする'],
  roll:     ['転がってかわす', '追撃をかわして起き上がる'],
};

const DEF_HINT = {
  guard: '相手は腰を落とし、守りを固めている。',
  evade: '相手は軽いステップで間合いを測っている。',
  none:  '相手は構えを解き、こちらを挑発している。',
};
const ATK_HINT = {
  attack: '相手が素早く間合いを詰めてくる……',
  strong: '相手が大きく拳を振りかぶった！',
  grab:   '相手が両腕を広げ、組み付く隙をうかがっている……',
  hold:   '相手の腕に、さらに力がこもる……',
  throw:  '相手がビーデルの体を持ち上げようとしている！',
};

// ---------- 効果音（ブラウザ内で合成） ----------
const Sfx = {
  enabled: true, ctx: null, master: null,
  init() {
    if (!this.ctx) {
      const C = window.AudioContext || window.webkitAudioContext;
      if (!C) return;
      this.ctx = new C();
      this.master = this.ctx.createGain(); this.master.gain.value = .55; this.master.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
  },
  env(node, t, peak, dur) {
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + .006);
    g.gain.exponentialRampToValueAtTime(.0001, t + dur);
    node.connect(g); g.connect(this.master);
  },
  tone(type, f0, f1, dur, peak, t) {
    const o = this.ctx.createOscillator();
    o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    this.env(o, t, peak, dur); o.start(t); o.stop(t + dur + .05);
  },
  burst(dur, type, freq, q, peak, t, freq2) {
    const c = this.ctx, buf = c.createBuffer(1, Math.ceil(c.sampleRate * dur), c.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const s = c.createBufferSource(); s.buffer = buf;
    const f = c.createBiquadFilter(); f.type = type; f.Q.value = q;
    f.frequency.setValueAtTime(freq, t); if (freq2) f.frequency.exponentialRampToValueAtTime(freq2, t + dur);
    s.connect(f); this.env(f, t, peak, dur); s.start(t); s.stop(t + dur + .05);
  },
  play(name) {
    if (!this.enabled || !name) return;
    this.init(); if (!this.ctx) return;
    const t = this.ctx.currentTime + .01, P = this.sounds[name];
    if (P) P.call(this, t);
  },
  sounds: {
    hit(t)    { this.tone('sine', 170, 55, .16, .9, t); this.burst(.07, 'lowpass', 2600, .7, .6, t); },
    heavy(t)  { this.tone('sine', 120, 36, .38, 1, t); this.tone('triangle', 95, 40, .25, .45, t); this.burst(.2, 'lowpass', 1300, .8, .85, t); },
    block(t)  { this.burst(.06, 'bandpass', 1900, 4, .75, t); this.tone('square', 430, 300, .08, .12, t); this.tone('sine', 210, 120, .1, .4, t); },
    whiff(t)  { this.burst(.24, 'bandpass', 500, 3, .55, t, 3400); },
    grab(t)   { this.burst(.25, 'lowpass', 520, 1, .5, t); this.tone('sine', 95, 70, .3, .45, t); },
    squeeze(t){ this.burst(.45, 'bandpass', 320, 6, .4, t, 180); this.tone('sine', 80, 60, .4, .3, t); },
    down(t)   { this.tone('sine', 95, 30, .55, 1, t); this.burst(.32, 'lowpass', 760, .7, .75, t); },
    fail(t)   { this.tone('sine', 230, 140, .13, .25, t); },
    hturn(t)  { this.tone('triangle', 880, 880, .1, .16, t); this.tone('triangle', 1175, 1175, .14, .14, t + .08); },
    eturn(t)  { this.tone('triangle', 330, 330, .12, .2, t); this.tone('triangle', 247, 247, .16, .18, t + .09); },
    select(t) { this.tone('triangle', 990, 990, .06, .12, t); },
    bell(t)   { [1, 2.76, 5.4].forEach((m, i) => this.tone('sine', 640 * m, 640 * m * .995, 1.5 / (i + 1), .35 / (i + 1), t)); },
    win(t)    { [523, 659, 784, 1047].forEach((f, i) => this.tone('triangle', f, f, .28, .3, t + i * .12)); },
    lose(t)   { [392, 330, 262].forEach((f, i) => this.tone('triangle', f, f * .97, .45, .3, t + i * .24)); },
  },
};

// ---------- ボイス ----------
const Voice = {
  enabled: true, last: {}, audio: new Audio(),
  // 場面タグからボイスを1つ選ぶ（同じものが連続しない）。再生は文章が出るタイミングで行う
  pickLine(tag) {
    const pool = (typeof VOICES !== 'undefined' && VOICES[tag]) || [];
    if (!pool.length) return null;
    let c = pool.filter(f => f !== this.last[tag]);
    if (!c.length) c = pool;
    const f = pick(c);
    this.last[tag] = f;
    return { file: f, text: f.replace(/\.mp3$/, '').split('_').slice(2).join('_') };
  },
  play(file) {
    if (!this.enabled || !file) return;
    this.audio.pause();
    this.audio.src = VOICE_DIR + encodeURIComponent(file);
    this.audio.play().catch(() => {});
  },
  stop() { this.audio.pause(); },
};

// ---------- 状態 ----------
let G;
const makeFighter = c => ({ name: c.name, maxSt: c.st, st: c.st, maxVit: c.vit, vit: c.vit,
  state: 'normal', opening: false, history: [], cues: new Set() });

function newGame() {
  G = { round: 1, step: 1, cmd: {}, h: makeFighter(CFG.hero), e: makeFighter(CFG.enemy),
        eAct: null, eDef: null, hintAtk: '', hintDef: '', actor: null,
        busy: false, over: false, surrenderArmed: false };
}

// 今選べるコマンド
function heroOptions() {
  const s = G.h.state;
  if (s === 'held') return ['struggle', 'endure'];
  if (s === 'down') return ['stand', 'cover', 'roll'];
  return G.step === 1 ? ['attack', 'strong', 'focus'] : ['guard', 'evade', 'counter'];
}

function rate(f, act) {
  if (!CFG.base[act]) return 1;
  if (f.opening && ['attack', 'strong', 'grab'].includes(act)) return 1;
  const fl = f === G.h ? CFG.floor.hero : CFG.floor.enemy;
  let r = CFG.base[act] * (fl + (1 - fl) * f.st / f.maxSt);
  if (f === G.h && G.cmd.act === 'focus' && ['guard', 'evade', 'counter'].includes(act)) r += CFG.focusBonus;
  return clamp(r, .05, .98);
}
const roll = (f, act) => Math.random() < rate(f, act);
const pay = (f, n) => { f.st = Math.max(0, f.st - (n || 0)); };

function speedOf(f, act) {
  const S = CFG.speed, isH = f === G.h;
  const fatigue = isH ? .5 + .5 * f.st / f.maxSt : .75 + .25 * f.st / f.maxSt;
  return (isH ? S.hero : S.enemy) * (S.mod[act] || 1) * fatigue + Math.random() * S.rand;
}

function fatigueLabel(f) {
  const r = f.st / f.maxSt;
  return f.st <= 0 ? 'スタミナ切れ' : r <= .25 ? '息が上がっている' : r <= .5 ? '疲れが見える' : '';
}
function weighted(w) {
  const total = Object.values(w).reduce((a, b) => a + b, 0);
  let r = Math.random() * total;
  for (const k in w) { if ((r -= w[k]) < 0) return k; }
  return Object.keys(w)[0];
}
// 予兆：ビーデルが疲れるほど読みにくくなる
function makeHint(real, table, others) {
  const h = G.h;
  if (Math.random() < CFG.hintTruth * (.35 + .65 * h.st / h.maxSt)) return table[real];
  if (Math.random() < .5) return '（相手の動きが読めない……）';
  return table[pick(others.filter(a => a !== real))];
}

// ---------- 敵AI（ラウンドの最初に、攻め方と受け方を決める） ----------
function planEnemy() {
  const e = G.e, h = G.h;
  // 攻め方
  let act;
  if (e.state === 'down') act = 'stand';
  else if (h.state === 'held') act = Math.random() < (h.st <= 0 ? .3 : .22) ? 'throw' : 'hold';
  else if (h.state === 'down') act = Math.random() < .55 ? 'attack' : 'strong';
  else {
    const w = { attack: 4, strong: 2.5, grab: 1.5 };
    if (h.st / h.maxSt <= .3) { w.strong += 1; w.grab += 1.5; }
    if (h.st <= 0) { w.strong += 1; w.grab += 1.5; }
    const d2 = h.history.filter(a => ['guard', 'evade', 'counter'].includes(a)).slice(-2);
    if (d2.length === 2 && d2.every(a => a === 'guard')) w.grab += 3;    // ガード読み
    if (d2.length === 2 && d2.every(a => a === 'evade')) w.attack += 2;
    if (d2.length === 2 && d2.every(a => a === 'counter')) w.strong += 3;
    if (e.opening) w.strong += 3;
    act = weighted(w);
  }
  // 受け方
  let def = 'none';
  if (e.state === 'normal' && h.state === 'normal') {
    const w = { guard: 3, evade: 2, none: 1.5 };
    if (e.st / e.maxSt <= .3) w.guard += 2;
    if (h.st <= 0) w.none += 3;
    const a2 = h.history.filter(a => a === 'attack' || a === 'strong').slice(-2);
    if (a2.length === 2 && a2.every(a => a === 'strong')) w.evade += 2;
    if (a2.length === 2 && a2.every(a => a === 'attack')) w.guard += 2;
    def = weighted(w);
  }
  G.eAct = act; G.eDef = def;
  // 予兆
  if (e.state === 'down') { G.hintAtk = '相手は倒れている！ 今がチャンスだ！'; G.hintDef = ''; }
  else if (h.state === 'held') { G.hintAtk = ATK_HINT[act]; G.hintDef = ''; }
  else if (h.state === 'down') { G.hintAtk = act === 'strong' ? '相手が拳を高く振り上げた！' : '相手が倒れたビーデルに迫る……'; G.hintDef = ''; }
  else {
    G.hintAtk = makeHint(act, ATK_HINT, ['attack', 'strong', 'grab']);
    G.hintDef = makeHint(def, DEF_HINT, ['guard', 'evade', 'none']);
  }
}

// ---------- ダメージ ----------
// スタミナから削り、足りない分は体力（隠し）から削る
function damage(f, amount) {
  amount = Math.max(1, Math.round(amount * (0.85 + Math.random() * 0.3)));
  const before = f.st;
  f.st -= amount;
  let over = 0;
  if (f.st < 0) { over = Math.min(-f.st, CFG.vitCap); f.st = 0; f.vit = Math.max(0, f.vit - over); }
  return { amount, over, emptied: before > 0 && f.st === 0 };
}

// ---------- 文章 ----------
const E = () => G.e.name;
function hitText(type) {
  const h = G.h, empty = h.st <= 0, low = h.st / h.maxSt <= .3;
  const T = {
    attack: empty ? [`${E()}の拳が、無防備なビーデルの体に打ち込まれる……！`, `よけることもできず、ビーデルは${E()}の拳をまともに受けた。`]
          : low ? [`${E()}の拳がビーデルの腹部をとらえた！`, `反応が遅れたビーデルに、${E()}の拳が突き刺さる！`]
                : [`${E()}の拳がビーデルの頬をかすめ、彼女は小さくよろめいた。`, `${E()}の拳がビーデルの肩を打った。`],
    strong: empty ? [`${E()}の重い一撃が、もう力の残っていないビーデルを打ち据えた……！`]
          : [`${E()}の重い一撃をまともに受け、ビーデルの体が大きくのけぞった！`, `${E()}の渾身の一撃がビーデルの腹部に深々とめり込む！`],
    down:   [`倒れたビーデルに、${E()}が容赦なく追撃を浴びせる！`, `起き上がれないビーデルを、${E()}が見下ろしながら打ち据える。`],
    hold:   empty ? [`${E()}の腕がビーデルを締め上げる。もう振りほどく力も残っていない……。`]
          : [`${E()}の腕がぎりぎりとビーデルを締め上げる！`, `組み付かれたまま、ビーデルの体力がじわじわと奪われていく……。`],
    throw:  [`${E()}はビーデルを持ち上げ、そのまま床へ叩きつけた！`],
    grab:   [`${E()}の腕がビーデルの体をがっちりと捕らえた！`],
    guardbreak: [`${E()}の強烈な一撃が、ビーデルのガードをこじ開けた！`],
  };
  return pick(T[type]);
}

// ---------- 文章・音・立ち絵の切り替えをためる ----------
function Script() {
  const lines = [];
  return {
    lines,
    nar(t, sfx) { if (t) lines.push({ cls: 'nar', text: t, sfx }); },
    head(t, cls, sfx) { lines.push({ cls, text: t, sfx }); },
    say(tag, sfx) {
      const v = Voice.pickLine(tag);
      if (v) lines.push({ cls: 'line', text: `ビーデル「${v.text}」`, voice: v.file, sfx,
        portrait: ['start', 'taunt', 'rally', 'tough', 'victory'].includes(tag) ? 'speech'
          : ['hurt_light', 'hurt_heavy', 'hurt_big', 'grabbed', 'held'].includes(tag) && ['bodyhit', 'bodyhit_heavy'].includes(lines.at(-1)?.portrait) ? lines.at(-1).portrait : null });
      else if (sfx) lines.push({ cls: 'nar', text: '', sfx });
    },
    sfx(s) { if (lines.length) lines[lines.length - 1].sfx2 = s; },
  };
}

// ビーデルが攻撃を受けたときの共通処理
function heroHurt(S, r, big) {
  const h = G.h;
  // 直前の被弾描写のあいだ、被弾の立ち絵（軽い：V0005／重い：V0006）を出す
  const last = S.lines[S.lines.length - 1];
  if (last) {
    last.portrait = big ? 'bodyhit_heavy' : 'bodyhit';
    // やられた瞬間のアップ（カットイン）
    last.cutin = last.sfx === 'squeeze' ? 'hold' : last.sfx === 'down' ? 'down' : big ? 'heavy' : 'light';
  }
  let tag = big ? 'hurt_heavy' : 'hurt_light';
  if (last?.sfx === 'grab') tag = 'grabbed';
  else if (last?.sfx === 'squeeze') tag = 'held';
  if (r.over > 0 && h.vit / h.maxVit <= .5) tag = 'hurt_big';
  else if (tag === 'hurt_light' && h.st / h.maxSt > .6 && Math.random() < .3) tag = 'tough';
  S.say(tag);
  if (r.emptied) { S.nar('ビーデルのスタミナが尽きた……。体が思うように動かない！'); S.say('breath'); }
}

// ---------- ビーデルの行動 ----------
function heroAct(S, R) {
  const h = G.h, e = G.e, act = G.cmd.act;
  S.head('▶ ビーデルの行動', 'phase-h', 'hturn');

  // 組み付かれ中・ダウン中の行動
  if (act === 'struggle') {
    if (h.state !== 'held') return S.nar('ビーデルはすでに組み技から抜け出している。');
    pay(h, CFG.cost.struggle);
    S.say('struggle');
    if (roll(h, 'struggle')) { h.state = 'normal'; S.nar('ビーデルは必死にもがき、腕の中から抜け出した！', 'whiff'); }
    else S.nar(h.st <= 0 ? 'ビーデルはもがいたが、腕に力が入らない……。' : 'ビーデルはもがいたが、腕はびくともしない……！');
    return;
  }
  if (act === 'endure') return S.nar('ビーデルは歯を食いしばり、締め付けに耐えている……。');
  if (act === 'stand') {
    if (h.state !== 'down') return S.nar('ビーデルはすでに起き上がっている。');
    pay(h, CFG.cost.stand);
    if (roll(h, 'stand')) { h.state = 'normal'; S.nar('ビーデルはふらつきながらも、なんとか立ち上がった！'); S.say('stand'); }
    else S.nar(h.st <= 0 ? '立ち上がろうとしたが、膝に力が入らない……。' : 'ビーデルは起き上がろうとしたが、体がついてこない！', 'fail');
    return;
  }
  if (act === 'cover' || act === 'roll') {
    return S.nar(h.state === 'down' ? 'ビーデルは倒れたまま、荒い息をついている……。' : 'ビーデルは息を整えている。');
  }
  if (act === 'focus') return S.nar('ビーデルは攻撃せず、相手の動きに神経を集中させている……。');

  // 攻撃（先に相手から組み付き・ダウンを受けていたらキャンセル）
  if (h.state === 'held') return S.nar('組み付かれていて、攻撃できない……！');
  if (h.state === 'down') return S.nar('倒れていて、攻撃できない……！');
  if (R.heroFlinch) return S.nar('ビーデルは怯んでしまい、攻撃が止まった……！', 'fail');

  pay(h, CFG.cost[act]);
  const ok = roll(h, act), hOpen = h.opening;
  h.opening = false;
  h.history.push(act);
  if (!ok) {
    S.nar(h.st <= 0 ? `ビーデルの${ACTIONS[act][0]}は、力なく空を切った……。` : `ビーデルの${ACTIONS[act][0]}は体勢が崩れて不発に終わった！`, 'fail');
    if (h.st / h.maxSt <= .3) S.say('breath');
    return;
  }
  const weak = e.state === 'down' || e.st / e.maxSt <= .3;
  S.say(hOpen ? 'opening' : act === 'attack' ? 'atk' : weak && Math.random() < .5 ? 'finisher' : 'strong');
  const def = e.state === 'normal' ? G.eDef : 'none';
  const dOk = def !== 'none' && roll(e, def);
  if (def !== 'none') pay(e, CFG.defCost[def]);
  const mul = (hOpen ? CFG.openingMul : 1) * (e.state === 'down' ? CFG.downMul : 1);
  if (act === 'attack') {
    if (dOk && def === 'guard') { damage(e, CFG.hit.chip); damage(h, CFG.hit.parry); S.nar(`ビーデルの拳は${E()}に受け流された！`, 'block'); }
    else if (dOk && def === 'evade' && Math.random() < .5) S.nar(`${E()}はビーデルの拳をひらりとかわした。`, 'whiff');
    else { damage(e, CFG.hit.attack * mul); R.enemyHit = true; S.nar(pick([`ビーデルの拳が${E()}をとらえた！`, 'ビーデルの素早い一撃が決まった！']), 'hit'); }
  } else {
    if (dOk && def === 'evade') { e.opening = true; damage(h, CFG.hit.whiff); S.nar('ビーデルの大振りは空を切った！ 大きな隙ができてしまう……！', 'whiff'); }
    else if (dOk && def === 'guard') { damage(e, CFG.hit.strong * CFG.guardBreakMul * mul); R.enemyHit = true; S.nar(`ビーデルの強烈な一撃が、${E()}のガードを弾き飛ばした！`, 'heavy'); }
    else {
      damage(e, CFG.hit.strong * mul); R.enemyHit = true;
      S.nar(`ビーデルの渾身の一撃が${E()}に叩き込まれた！`, 'heavy');
      if (e.state === 'normal' && e.st / e.maxSt <= .3 && Math.random() < .5) { e.state = 'down'; S.nar(`${E()}が大きく体勢を崩し、膝をついた！`, 'down'); }
    }
  }
  if (e.opening) S.nar(`▶ ${E()}に隙を見せてしまった……！`);
}

// ---------- 相手の行動 ----------
function enemyAct(S, R) {
  const h = G.h, e = G.e, act = G.eAct, cmd = G.cmd;
  S.head(`▶ ${E()}の行動`, 'phase-e', 'eturn');

  if (act === 'stand') {
    pay(e, CFG.cost.stand);
    if (roll(e, 'stand')) { e.state = 'normal'; S.nar(`${E()}がゆっくりと立ち上がった。`); }
    else S.nar(`${E()}は立ち上がろうとして、膝をついた。`);
    return;
  }
  if (e.state === 'down') return S.nar(`${E()}は体勢を崩していて、動けない！`);
  if (R.enemyFlinch) return S.nar(`${E()}はビーデルの一撃に怯み、攻撃が止まった！`, 'fail');

  pay(e, CFG.cost[act]);
  e.history.push(act);
  const eOk = roll(e, act), eOpen = e.opening;
  e.opening = false;
  const mul = eOpen ? CFG.openingMul : 1;

  // 組み付き中
  if (act === 'hold' || act === 'throw') {
    if (h.state !== 'held') return S.nar(`${E()}は組み直そうとしたが、ビーデルはすでに離れていた。`, 'whiff');
    if (act === 'throw') {
      if (eOk) { const r = damage(h, CFG.hit.throw * mul); h.state = 'down'; S.nar(hitText('throw'), 'down'); heroHurt(S, r, true); }
      else { h.state = 'normal'; S.nar(`${E()}が投げようとした瞬間、ビーデルは腕の中から抜け出した！`, 'whiff'); }
    } else {
      const r = damage(h, CFG.hit.hold * (cmd.act === 'endure' ? CFG.endureMul : 1)); S.nar(hitText('hold'), 'squeeze'); heroHurt(S, r, false);
    }
    return;
  }

  // ダウン中への追撃
  if (h.state === 'down') {
    if (!eOk) return S.nar(`${E()}の追撃は空を切った。`, 'whiff');
    if (cmd.act === 'roll') {
      pay(h, CFG.cost.roll);
      if (roll(h, 'roll')) { h.state = 'normal'; return S.nar('ビーデルは床を転がって追撃をかわし、そのまま起き上がった！', 'whiff'); }
      S.nar('転がってかわそうとしたが、間に合わない！');
    }
    const r = damage(h, CFG.hit[act] * CFG.downMul * (cmd.act === 'cover' ? CFG.coverMul : 1) * mul);
    S.nar(hitText('down'), act === 'strong' ? 'heavy' : 'hit'); heroHurt(S, r, act === 'strong');
    return;
  }

  // 立っているビーデルへの攻撃（②で選んだ受け方で受ける。起き上がった直後などは無防備）
  const def = cmd.def || 'none';
  if (def !== 'none') pay(h, CFG.defCost[def]);
  const hOk = def !== 'none' && roll(h, def);
  if (def !== 'none') h.history.push(def);

  if (!eOk) return S.nar(act === 'grab' ? `${E()}が組み付こうとして、空を掴んだ。` : `${E()}の攻撃は空を切った。`, 'whiff');
  if (act === 'attack') {
    if (def === 'guard' && hOk) { damage(h, CFG.hit.chip); damage(e, CFG.hit.parry); S.nar(`ビーデルは${E()}の拳を受け流した！ 相手の体勢がわずかに崩れる。`, 'block'); if (h.st / h.maxSt > .5 && Math.random() < .35) S.say('taunt'); }
    else if (def === 'evade' && hOk && Math.random() < .5) { S.nar(`ビーデルは軽やかなステップで${E()}の拳をかわした！`, 'whiff'); S.say('evade'); }
    else if (def === 'counter' && hOk) { damage(e, CFG.hit.counter); S.say('counter'); S.nar(`ビーデルは${E()}の拳をかいくぐり、カウンターを叩き込んだ！`, 'hit'); }
    else {
      if (def === 'counter') S.nar('カウンターを狙ったが、タイミングが合わない！');
      const r = damage(h, CFG.hit.attack * mul); R.heroHit = true; S.nar(hitText('attack'), 'hit'); heroHurt(S, r, false);
    }
  } else if (act === 'strong') {
    if (def === 'evade' && hOk) { h.opening = true; damage(e, CFG.hit.whiff); S.nar(`${E()}の大振りをかわした！ 今がチャンスだ！`, 'whiff'); S.say('evade'); }
    else if (def === 'guard' && hOk) { const r = damage(h, CFG.hit.strong * CFG.guardBreakMul * mul); R.heroHit = true; S.nar(hitText('guardbreak'), 'heavy'); S.sfx('block'); heroHurt(S, r, true); }
    else {
      if (def === 'counter') S.nar('カウンターを狙ったが、重い一撃に押し切られた！');
      const r = damage(h, CFG.hit.strong * mul * (def === 'counter' ? 1.15 : 1)); R.heroHit = true; S.nar(hitText('strong'), 'heavy'); heroHurt(S, r, true);
      if (h.st <= 0 ? Math.random() < .5 : h.st / h.maxSt <= .3 && Math.random() < .35) { h.state = 'down'; S.nar('ビーデルはそのまま床に倒れ込んだ！', 'down'); }
    }
  } else if (act === 'grab') {
    if (def === 'evade' && hOk) { h.opening = true; damage(e, CFG.hit.whiff); S.nar(`ビーデルは${E()}の腕をすり抜けた！ 今がチャンスだ！`, 'whiff'); S.say('evade'); }
    else if (def === 'counter' && hOk) { damage(e, CFG.hit.counter); S.say('counter'); S.nar(`組み付こうとした${E()}の顔面に、ビーデルのカウンターが決まった！`, 'hit'); }
    else {
      if (def === 'guard') S.nar('ガードを固めたが、そのまま腕ごと抱え込まれた！');
      const r = damage(h, CFG.hit.grab * mul); h.state = 'held'; S.nar(hitText('grab'), 'grab'); heroHurt(S, r, false);
    }
  }
  if (h.opening) S.nar('▶ ビーデルの次の攻撃は必ず当たる！');
}

// ---------- 1ラウンドの処理 ----------
function resolveRound() {
  const h = G.h, e = G.e, S = Script(), R = {};
  S.head(`― ラウンド ${G.round} ―`, 'turn');
  const hAct = G.cmd.act, eAct = G.eAct;
  // 受け身の行動（耐える・身を守る・転がる・守りに徹する）は素早さに関係なく、相手の行動に合わせて働く
  const passive = ['endure', 'cover', 'roll', 'focus'].includes(hAct);
  // （受け身の行動は、ラウンドの最初に構えを描写する）
  const heroFirst = passive || speedOf(h, hAct) >= speedOf(e, eAct);
  if (!passive && eAct !== 'stand') {
    S.nar(heroFirst ? '素早さで上回った！ ビーデルが先に動く！' : `${E()}のほうが速い！`);
    if (!heroFirst && Math.random() < .3) S.say('surprised');
  }

  const order = heroFirst ? ['h', 'e'] : ['e', 'h'];
  order.forEach((who, i) => {
    if (e.vit <= 0 || h.vit <= 0) return;
    const later = i === 0;   // まだ相手が動いていないか
    if (who === 'h') {
      heroAct(S, R);
      // 先に一撃を入れたら、相手の強攻撃を怯ませることがある
      if (later && R.enemyHit && eAct === 'strong' && Math.random() < CFG.flinch) R.enemyFlinch = true;
    } else {
      enemyAct(S, R);
      if (later && R.heroHit && hAct === 'strong' && Math.random() < CFG.flinch) R.heroFlinch = true;
    }
  });
  return S;
}

// 疲れ具合のにおわせと決着のチェック
function afterRound(S) {
  const h = G.h, e = G.e;
  const er = e.st / e.maxSt;
  if (er <= .6 && !e.cues.has(60)) { e.cues.add(60); S.nar(`${E()}の呼吸が、わずかに乱れてきた。`); }
  if (er <= .3 && !e.cues.has(30)) { e.cues.add(30); S.nar(`${E()}の動きが、目に見えて鈍ってきている！`); S.say('rally'); }
  if (e.st <= 0 && !e.cues.has(0)) { e.cues.add(0); S.nar(`${E()}は肩で息をしている。もう余力はなさそうだ！`); }
  if (h.st / h.maxSt <= .3 && h.st > 0 && !h.cues.has('pinch')) { h.cues.add('pinch'); S.say('pinch'); }
  const vr = h.vit / h.maxVit;
  if (vr <= .66 && !h.cues.has(66)) { h.cues.add(66); S.nar('ビーデルの視界が、ぐらりと揺れた……。'); }
  if (vr <= .33 && !h.cues.has(33)) { h.cues.add(33); S.nar('ビーデルの意識が、少しずつ遠のいていく……。'); }
  if (vr <= .15 && !h.cues.has(15)) { h.cues.add(15); S.nar('（これ以上は危ない……！）'); }

  if (e.vit <= 0) {
    S.nar(`${E()}はその場に崩れ落ち、動かなくなった。`, 'down');
    S.say('victory');
    finish(S.lines, '勝利', `${E()}を倒した！`, 'win');
    return true;
  }
  if (h.vit <= 0) {
    S.say('hurt_big');
    S.nar('ビーデルの体から力が抜け、その場に崩れ落ちた……。', 'down');
    S.nar(`${E()}は、動かなくなったビーデルを静かに見下ろしている。`);
    finish(S.lines, '敗北', '力尽きて倒れた（強制敗北）', 'lose');
    return true;
  }
  return false;
}

// ---------- 進行 ----------
async function choose(a) {
  if (!G || G.busy || G.over || !heroOptions().includes(a)) return;
  disarmSurrender();
  Sfx.play('select');
  const s = G.h.state;
  if (s === 'normal' && G.step === 1) { G.cmd = { act: a }; G.step = 2; render(); return; }
  if (s === 'normal') G.cmd.def = a;
  else G.cmd = { act: a, def: 'none' };
  G.busy = true; render();
  const S = resolveRound();
  if (afterRound(S)) return;
  await showLines(S.lines);
  G.round++;
  beginRound();
}

function back() {
  if (!G || G.busy || G.over || G.step !== 2) return;
  G.step = 1; G.cmd = {}; render();
}

function beginRound() {
  G.step = 1; G.cmd = {}; G.actor = null;
  planEnemy();
  G.busy = false;
  render();
}

function surrender() {
  if (!G || G.busy || G.over) return;
  if (!G.surrenderArmed) {
    G.surrenderArmed = true;
    $('#surrender').textContent = 'もう一度押すと降参します';
    $('#surrender').classList.add('armed');
    clearTimeout(G.surrenderTimer);
    G.surrenderTimer = setTimeout(disarmSurrender, 3000);
    // 疲れているときは、ビーデルが降参をこばむ
    if (G.h.st / G.h.maxSt <= .3) {
      const v = Voice.pickLine('refuse');
      if (v) {
        Voice.play(v.file);
        const p = document.createElement('p'); p.className = 'line'; p.textContent = `ビーデル「${v.text}」`;
        $('#log').appendChild(p); $('#log').scrollTop = $('#log').scrollHeight;
      }
    }
    return;
  }
  disarmSurrender();
  const S = Script();
  S.head('― 降参 ―', 'turn');
  S.nar('ビーデルは、震える手を上げた。');
  S.say('defeat');
  finish(S.lines, '敗北', 'ビーデルは降参した', 'lose');
}
function disarmSurrender() {
  if (!G) return;
  G.surrenderArmed = false;
  clearTimeout(G.surrenderTimer);
  const b = $('#surrender'); b.textContent = '降参する'; b.classList.remove('armed');
}

function finish(lines, title, reason, sfx) {
  G.over = true; G.busy = true;
  showLines(lines).then(() => {
    G.busy = false; render();
    Sfx.play(sfx);
    $('#result-title').textContent = title;
    $('#result-title').className = title === '勝利' ? 'win' : 'lose';
    $('#result-body').textContent = `${reason} ／ ${G.round}ラウンド`;
    setTimeout(() => { $('#result').hidden = false; }, 900);
  });
}

// ---------- カットイン（やられた瞬間のアップ） ----------
const CUTIN = {
  light: { img: 'assets/images/cutout/V0005.png', text: ['バシッ！', 'ドッ！', 'ガッ！'],         dur: 900,  cls: 'light' },
  heavy: { img: 'assets/images/cutout/V0006.png', text: ['ドゴォッ！', 'ズドン！', 'ドスッ！'],  dur: 1300, cls: 'heavy' },
  hold:  { img: 'assets/images/cutout/V0005.png', text: ['ギリギリ……', 'ミシッ……'],          dur: 1100, cls: 'hold' },
  down:  { img: 'assets/images/cutout/V0006.png', text: ['ズシャァッ！', 'ドサッ！'],          dur: 1300, cls: 'heavy' },
};
let cutinOn = true;
function showCutin(kind) {
  const C = CUTIN[kind];
  if (!C || !cutinOn) return 0;
  const box = $('#cutin');
  box.className = C.cls;
  box.querySelector('.cut-img').style.backgroundImage = `url("${C.img}${ASSET_V}")`;
  box.querySelector('.cut-text').textContent = pick(C.text);
  box.hidden = false;
  void box.offsetWidth;
  box.classList.add('show');
  clearTimeout(showCutin.t);
  showCutin.t = setTimeout(() => { box.classList.remove('show'); box.classList.add('hide'); }, C.dur - 200);
  setTimeout(() => { if (!box.classList.contains('show')) box.hidden = true; }, C.dur);
  return C.dur;
}

// ---------- 表示 ----------
function showLines(lines) {
  return new Promise(res => {
    const log = $('#log');
    let i = 0;
    const step = () => {
      if (i >= lines.length) { G.speechPose = false; G.hitPose = false; render(); return res(); }
      const L = lines[i++];
      G.speechPose = L.portrait === 'speech';
      G.hitPose = ['bodyhit', 'bodyhit_heavy'].includes(L.portrait) ? L.portrait : false;
      if (L.cls === 'phase-h') G.actor = 'hero';
      if (L.cls === 'phase-e') G.actor = 'enemy';
      Sfx.play(L.sfx);
      if (L.sfx2) setTimeout(() => Sfx.play(L.sfx2), 90);
      if (L.voice) Voice.play(L.voice);
      if (L.text) {
        const p = document.createElement('p');
        p.className = L.cls; p.textContent = L.text;
        log.appendChild(p); log.scrollTop = log.scrollHeight;
        if (L.sfx === 'heavy' || L.sfx === 'down') {
          const pt = $('#portrait'); pt.classList.remove('shake'); void pt.offsetWidth; pt.classList.add('shake');
        }
      }
      render();
      const cut = L.cutin ? showCutin(L.cutin) : 0;
      setTimeout(step, Math.max(cut, L.cls.startsWith('phase') ? 250 : L.text ? CFG.lineDelay : 0));
    };
    step();
  });
}

const STATE_LABEL = { held: '組み付かれている', down: 'ダウン' };
// 立ち絵（透過PNG。元画像は assets/images/original/）
const PORTRAIT = {
  normal:        'assets/images/cutout/V0001.png', // 戦闘時の立ち姿
  speech:        'assets/images/cutout/V0002.png', // セリフ・挑発
  bodyhit:       'assets/images/cutout/V0005.png', // 攻撃を受けたとき
  bodyhit_heavy: 'assets/images/cutout/V0006.png', // 重い攻撃を受けたとき
};

function render() {
  if (!G) return;
  const h = G.h, e = G.e;
  const bar = $('#h-st');
  bar.querySelector('i').style.width = (h.st / h.maxSt * 100) + '%';
  bar.querySelector('b').textContent = `${h.st}/${h.maxSt}`;
  bar.classList.toggle('empty', h.st <= 0);
  $('#turn').textContent = `ラウンド ${G.round}`;
  $('#h-status').textContent = STATE_LABEL[h.state] || fatigueLabel(h);
  $('#e-status').textContent = e.state === 'down' ? 'ダウン' : '';

  const key = G.hitPose && h.state !== 'down' ? G.hitPose : h.state !== 'normal' ? h.state
    : G.speechPose && h.st > 0 ? 'speech' : h.st <= 0 ? 'empty' : h.st / h.maxSt <= .3 ? 'tired' : 'normal';
  const pt = $('#portrait');
  if (pt.dataset.state !== key) {
    pt.dataset.state = key;
    const img = $('#portrait img'); img.hidden = false;
    img.src = (PORTRAIT[key] || `assets/images/videl_${key}.png`) + ASSET_V;
  }
  $('#state').textContent = STATE_LABEL[h.state] || fatigueLabel(h) || '構えている';
  $('#opening').hidden = !h.opening;

  const waiting = !G.busy && !G.over;
  const banner = $('#phase-banner');
  if (waiting) {
    banner.className = 'hero';
    banner.querySelector('b').textContent = 'コマンド';
    banner.querySelector('span').textContent = h.state !== 'normal' ? '行動を選んでください'
      : G.step === 1 ? '① 行動を選んでください' : `② 受け方を選んでください（行動：${ACTIONS[G.cmd.act][0]}）`;
  } else {
    banner.className = G.actor === 'enemy' ? 'enemy' : 'hero';
    banner.querySelector('b').textContent = G.actor === 'enemy' ? `${e.name}の行動` : G.actor === 'hero' ? 'ビーデルの行動' : '';
    banner.querySelector('span').textContent = '';
  }
  // 予兆：①では相手の構え、②では相手の攻め方を強調
  const hint = $('#hint');
  hint.replaceChildren();
  if (waiting) {
    const lines = h.state !== 'normal' ? [G.hintAtk] : G.step === 1 ? [G.hintDef, G.hintAtk] : [G.hintAtk, G.hintDef];
    lines.filter(Boolean).forEach((t, i) => { const d = document.createElement('div'); d.textContent = t; if (i) d.className = 'sub'; hint.appendChild(d); });
  }
  if (DEBUG) $('#debug').textContent = `体力 ${h.vit}/${h.maxVit} ／ 敵スタミナ ${e.st}/${e.maxSt} 敵体力 ${e.vit}/${e.maxVit} ／ 敵 ${G.eAct}・${G.eDef}`;

  const box = $('#actions');
  box.replaceChildren();
  const opts = heroOptions();
  box.dataset.count = opts.length;
  for (const a of opts) {
    const b = document.createElement('button');
    b.disabled = !waiting;
    const n = document.createElement('span');
    n.textContent = ACTIONS[a][0];
    const sub = document.createElement('small');
    const pct = CFG.base[a] ? `成功 ${Math.round(rate(h, a) * 100)}%` : '';
    const c = CFG.cost[a] ?? CFG.defCost[a];
    const cost = c ? `消費 ${c}` : '消費なし';
    sub.textContent = `${[pct, cost].filter(Boolean).join(' ・ ')}\n${ACTIONS[a][1]}`;
    b.append(n, sub);
    b.onclick = () => choose(a);
    box.appendChild(b);
  }
  $('#back').hidden = !(waiting && h.state === 'normal' && G.step === 2);
  $('#surrender').disabled = !waiting;
}

async function startBattle() {
  Sfx.init();
  Voice.stop();
  newGame();
  $('#title').hidden = true; $('#result').hidden = true;
  $('#log').replaceChildren();
  $('#portrait').dataset.state = '';
  disarmSurrender();
  G.busy = true; render();
  const S = Script();
  S.nar(`闘技場。ざわめく観客の中、ビーデルの前に${CFG.enemy.name}が立ちはだかった。`);
  S.say('start');
  S.nar(`${CFG.enemy.name}は答えず、静かに構えをとる。`);
  S.head('― 試合開始！ ―', 'turn', 'bell');
  await showLines(S.lines);
  beginRound();
}

window.addEventListener('DOMContentLoaded', () => {
  $('#start').onclick = startBattle;
  $('#retry').onclick = startBattle;
  $('#surrender').onclick = surrender;
  $('#back').onclick = back;
  const vb = $('#voice-toggle'), sb = $('#sfx-toggle');
  vb.onclick = () => { Voice.enabled = !Voice.enabled; if (!Voice.enabled) Voice.stop(); vb.textContent = Voice.enabled ? '🔊 ボイス' : '🔇 ボイス'; };
  sb.onclick = () => { Sfx.enabled = !Sfx.enabled; sb.textContent = Sfx.enabled ? '🔔 効果音' : '🔕 効果音'; };
  const cb = $('#cutin-toggle');
  cb.onclick = () => { cutinOn = !cutinOn; cb.textContent = cutinOn ? '🎬 カットイン' : '🚫 カットイン'; };
  $('#portrait img').onerror = e => {
    const img = e.target;
    const key = $('#portrait').dataset.state;
    if (['tired', 'empty', 'speech', 'bodyhit', 'bodyhit_heavy'].includes(key) && !img.src.includes(PORTRAIT.normal)) {
      img.src = PORTRAIT.normal + ASSET_V;
    } else img.hidden = true;
  };
  if (DEBUG) $('#debug').hidden = false;
});
