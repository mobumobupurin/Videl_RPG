'use strict';
// ===== Videl RPG 戦闘（スタミナ制・ターン交互） =====
// 1ラウンド ＝「ビーデルのターン（攻撃を選ぶ）」→「相手のターン（防御を選ぶ）」
// ・表示されるのはビーデルのスタミナだけ。相手のスタミナは見えない（描写でにおわせる）
// ・スタミナが減るほど技が失敗しやすくなる。スタミナは回復しない
// ・スタミナが0でも負けにはならない。プレイヤーが「降参」を押すまで戦闘は続く
// ・スタミナ0の状態で受けたダメージは隠しパラメータ「体力」を削る。体力が0になると強制敗北
// 数値は CFG でまとめて調整できる。URLに ?debug を付けると隠しパラメータが見える。

const $ = s => document.querySelector(s);
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
const pick = a => a[Math.floor(Math.random() * a.length)];
const DEBUG = new URLSearchParams(location.search).has('debug');

const CFG = {
  hero:  { name: 'ビーデル',     st: 100, vit: 60 },
  enemy: { name: '仮面の格闘家', st: 110, vit: 28 },
  // 行動ごとのスタミナ消費（ビーデル・相手共通）
  cost: { attack: 3, strong: 7, look: 0, escape: 5, brace: 0, stand: 4, lie: 0,
          guard: 1, evade: 3, counter: 3, endure: 0, struggle: 5, cover: 0, roll: 5,
          grab: 10, hold: 2, throw: 6, none: 0 },
  // 当たったときに削る量（スタミナ → 0を超えた分は体力へ）
  hit: { attack: 7, strong: 18, grab: 7, hold: 7, throw: 16, chip: 1, parry: 3, whiff: 5, counter: 10 },
  vitCap: 12,           // スタミナ0のとき、1回の被弾で体力が減る量の上限
  // 基本成功率（スタミナ満タン時）
  base: { attack: .92, strong: .78, guard: .90, evade: .85, counter: .60, escape: .60, struggle: .45,
          stand: .80, roll: .50, grab: .75, throw: .90 },
  floor: { hero: .12, enemy: .70 },   // スタミナ0のときに成功率に掛かる倍率
  downMul: 1.3, coverMul: .5, endureMul: .5, openingMul: 1.3, guardBreakMul: .6,
  hintTruth: .75,
  lineDelay: 480,       // 文章を1行ずつ出す間隔（ミリ秒）
};

const ACTIONS = {
  // ビーデルのターン
  attack:   ['通常攻撃', 'すばやい一撃。ガードされやすい'],
  strong:   ['強攻撃',   'ガードを崩す。回避されると隙ができる'],
  look:     ['見切る',   '攻撃しない。相手の次の攻撃を確実に読む'],
  escape:   ['振りほどく', '組み技から抜け出す'],
  brace:    ['こらえる', '何もせず力を温存する'],
  stand:    ['立ち上がる', 'ダウンから起き上がる'],
  lie:      ['うずくまる', '倒れたまま様子をうかがう'],
  // 相手のターン
  guard:    ['ガード',   '通常攻撃を受け流す。組み技には無力'],
  evade:    ['回避',     '強攻撃・組み技をかわしてチャンスを作る'],
  counter:  ['カウンター', '通常攻撃・組み技を返す。強攻撃には弱い'],
  endure:   ['耐える',   '締め付けのダメージを半分にする'],
  struggle: ['もがく',   '締め付けから抜け出そうとする'],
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
  G = { round: 1, phase: 'hero', h: makeFighter(CFG.hero), e: makeFighter(CFG.enemy),
        plan: null, hint: '', saw: false, busy: false, over: false, surrenderArmed: false };
}

function heroOptions() {
  const s = G.h.state;
  if (G.phase === 'hero') return s === 'held' ? ['escape', 'brace'] : s === 'down' ? ['stand', 'lie'] : ['attack', 'strong', 'look'];
  return s === 'held' ? ['endure', 'struggle'] : s === 'down' ? ['cover', 'roll'] : ['guard', 'evade', 'counter'];
}

function rate(f, act) {
  if (!CFG.base[act]) return 1;
  if (f.opening && ['attack', 'strong', 'grab'].includes(act)) return 1;
  const fl = f === G.h ? CFG.floor.hero : CFG.floor.enemy;
  return clamp(CFG.base[act] * (fl + (1 - fl) * f.st / f.maxSt), .05, .98);
}
const roll = (f, act) => Math.random() < rate(f, act);
const pay = (f, act) => { f.st = Math.max(0, f.st - (CFG.cost[act] || 0)); };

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
// 予兆：ビーデルが疲れるほど読みにくくなる。「見切る」を使った直後は必ず当たる
function makeHint(real, table, others) {
  const h = G.h;
  if (G.saw) return '（見切った！）' + table[real];
  if (Math.random() < CFG.hintTruth * (.35 + .65 * h.st / h.maxSt)) return table[real];
  if (Math.random() < .5) return '（相手の動きを目で追えない……！）';
  return table[pick(others.filter(a => a !== real))];
}

// ---------- 敵AI ----------
function planEnemyDefense() {
  const e = G.e, h = G.h;
  if (e.state === 'down') { G.plan = 'none'; G.hint = '相手は倒れている！ 今がチャンスだ！'; return; }
  if (h.state === 'held') { G.plan = 'none'; G.hint = '相手の腕が、がっちりとビーデルを締め付けている……。'; return; }
  if (h.state === 'down') { G.plan = 'none'; G.hint = '相手は倒れたビーデルを見下ろしている。'; return; }
  const w = { guard: 3, evade: 2, none: 1.5 };
  if (e.st / e.maxSt <= .3) w.guard += 2;
  if (h.st <= 0) w.none += 3;   // 疲れ切ったビーデルの攻撃は、受けて立つ
  const last2 = h.history.filter(a => a === 'attack' || a === 'strong').slice(-2);
  if (last2.length === 2 && last2.every(a => a === 'strong')) w.evade += 2;
  if (last2.length === 2 && last2.every(a => a === 'attack')) w.guard += 2;
  G.plan = weighted(w);
  G.hint = makeHint(G.plan, DEF_HINT, ['guard', 'evade', 'none']);
}

function planEnemyAttack() {
  const e = G.e, h = G.h;
  let act;
  if (h.state === 'held') act = Math.random() < (h.st <= 0 ? .3 : .22) ? 'throw' : 'hold';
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
  G.plan = act;
  if (h.state === 'held') G.hint = ATK_HINT[act];
  else if (h.state === 'down') G.hint = act === 'strong' ? '相手が拳を高く振り上げた！' : '相手が倒れたビーデルに迫る……';
  else G.hint = makeHint(act, ATK_HINT, ['attack', 'strong', 'grab']);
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

// ---------- 1フェーズ分の文章・音をためる ----------
function Script() {
  const lines = [];
  return {
    lines,
    nar(t, sfx) { if (t) lines.push({ cls: 'nar', text: t, sfx }); },
    head(t, cls, sfx) { lines.push({ cls, text: t, sfx }); },
    say(tag, sfx) {
      const v = Voice.pickLine(tag);
      if (v) lines.push({ cls: 'line', text: `ビーデル「${v.text}」`, voice: v.file, sfx, portrait: ['start','encounter','provoke','taunt','rally'].includes(tag) ? 'speech' : tag.startsWith('hurt_') && ['bodyhit','bodyhit_heavy'].includes(lines.at(-1)?.portrait) ? lines.at(-1).portrait : null });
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
  if (last) last.portrait = big ? 'bodyhit_heavy' : 'bodyhit';
  if (r.over > 0 && h.vit / h.maxVit <= .5) S.say('hurt_big');
  else S.say(big ? 'hurt_heavy' : 'hurt_light');
  if (r.emptied) { S.nar('ビーデルのスタミナが尽きた……。体が思うように動かない！'); S.say('breath'); }
}

// ---------- ビーデルのターン ----------
function heroTurn(act) {
  const h = G.h, e = G.e, S = Script();
  S.head('▶ ビーデルのターン', 'phase-h');
  h.history.push(act);
  const ok = roll(h, act), hOpen = h.opening;
  h.opening = false;
  pay(h, act);

  if (act === 'attack' || act === 'strong') {
    if (!ok) {
      S.nar(h.st <= 0 ? `ビーデルの${ACTIONS[act][0]}は、力なく空を切った……。` : `ビーデルの${ACTIONS[act][0]}は体勢が崩れて不発に終わった！`, 'fail');
      if (h.st / h.maxSt <= .3) S.say('breath');
    } else {
      S.say(act === 'attack' ? 'atk' : 'strong');
      const def = G.plan;
      const dOk = def !== 'none' && e.state === 'normal' && roll(e, def);
      pay(e, def);
      const mul = (hOpen ? CFG.openingMul : 1) * (e.state === 'down' ? CFG.downMul : 1);
      if (act === 'attack') {
        if (dOk && def === 'guard') { damage(e, CFG.hit.chip); damage(h, CFG.hit.parry); S.nar(`ビーデルの拳は${E()}に受け流された！`, 'block'); }
        else if (dOk && def === 'evade' && Math.random() < .5) S.nar(`${E()}はビーデルの拳をひらりとかわした。`, 'whiff');
        else { damage(e, CFG.hit.attack * mul); S.nar(pick([`ビーデルの拳が${E()}をとらえた！`, 'ビーデルの素早い一撃が決まった！']), 'hit'); }
      } else {
        if (dOk && def === 'evade') { e.opening = true; damage(h, CFG.hit.whiff); S.nar('ビーデルの大振りは空を切った！ 大きな隙ができてしまう……！', 'whiff'); }
        else if (dOk && def === 'guard') { damage(e, CFG.hit.strong * CFG.guardBreakMul * mul); S.nar(`ビーデルの強烈な一撃が、${E()}のガードを弾き飛ばした！`, 'heavy'); }
        else {
          damage(e, CFG.hit.strong * mul);
          S.nar(`ビーデルの渾身の一撃が${E()}に叩き込まれた！`, 'heavy');
          if (e.state === 'normal' && e.st / e.maxSt <= .3 && Math.random() < .5) { e.state = 'down'; S.nar(`${E()}が大きく体勢を崩し、膝をついた！`, 'down'); }
        }
      }
    }
  } else if (act === 'look') {
    G.saw = true;
    S.nar('ビーデルは攻撃せず、相手の動きをじっと見据えた……。');
  } else if (act === 'escape') {
    if (ok) { h.state = 'normal'; S.nar('ビーデルは力を振りしぼり、組み技を振りほどいた！', 'whiff'); }
    else S.nar(h.st <= 0 ? 'ビーデルはもがいたが、腕に力が入らない……。' : 'ビーデルはもがいたが、抜け出せない！', 'squeeze');
  } else if (act === 'brace') {
    S.nar('ビーデルは締め付けに耐えながら、じっと力を温存する……。');
  } else if (act === 'stand') {
    if (ok) { h.state = 'normal'; S.nar('ビーデルはふらつきながらも、なんとか立ち上がった！'); }
    else S.nar(h.st <= 0 ? '立ち上がろうとしたが、膝に力が入らない……。' : 'ビーデルは起き上がろうとしたが、体がついてこない！', 'fail');
  } else if (act === 'lie') {
    S.nar('ビーデルは倒れたまま、荒い息をついている……。');
  }
  if (e.opening) S.nar(`▶ ${E()}に大きな隙を見せてしまった……！`);
  return S;
}

// ---------- 相手のターン ----------
function enemyTurn(def) {
  const h = G.h, e = G.e, S = Script(), act = G.plan;
  S.head(`▶ ${E()}のターン`, 'phase-e');
  h.history.push(def); e.history.push(act);
  const eOk = roll(e, act), hOk = roll(h, def), eOpen = e.opening;
  e.opening = false; G.saw = false;
  pay(e, act); pay(h, def);
  const mul = eOpen ? CFG.openingMul : 1;

  if (h.state === 'held') {
    if (def === 'struggle' && hOk) { h.state = 'normal'; S.nar('ビーデルは必死にもがき、腕の中から抜け出した！', 'whiff'); }
    else if (act === 'throw') {
      if (eOk) { const r = damage(h, CFG.hit.throw * mul); h.state = 'down'; S.nar(hitText('throw'), 'down'); heroHurt(S, r, true); }
      else { h.state = 'normal'; S.nar(`${E()}が投げようとした瞬間、ビーデルは腕の中から抜け出した！`, 'whiff'); }
    } else {
      if (def === 'struggle') S.nar('ビーデルはもがいたが、腕はびくともしない……！');
      const r = damage(h, CFG.hit.hold * (def === 'endure' ? CFG.endureMul : 1)); S.nar(hitText('hold'), 'squeeze'); heroHurt(S, r, false);
    }
  } else if (h.state === 'down') {
    if (!eOk) S.nar(`${E()}の追撃は空を切った。`, 'whiff');
    else if (def === 'roll' && hOk) { h.state = 'normal'; S.nar('ビーデルは床を転がって追撃をかわし、そのまま起き上がった！', 'whiff'); }
    else {
      const r = damage(h, CFG.hit[act] * CFG.downMul * (def === 'cover' ? CFG.coverMul : 1) * mul);
      if (def === 'roll') S.nar('転がってかわそうとしたが、間に合わない！');
      S.nar(hitText('down'), act === 'strong' ? 'heavy' : 'hit'); heroHurt(S, r, act === 'strong');
    }
  } else if (!eOk) {
    S.nar(act === 'grab' ? `${E()}が組み付こうとして、空を掴んだ。` : `${E()}の攻撃は空を切った。`, 'whiff');
  } else if (act === 'attack') {
    if (def === 'guard' && hOk) { damage(h, CFG.hit.chip); damage(e, CFG.hit.parry); S.nar(`ビーデルは${E()}の拳を受け流した！ 相手の体勢がわずかに崩れる。`, 'block'); }
    else if (def === 'evade' && hOk && Math.random() < .5) { S.nar(`ビーデルは軽やかなステップで${E()}の拳をかわした！`, 'whiff'); S.say('evade'); }
    else if (def === 'counter' && hOk) { damage(e, CFG.hit.counter); S.say('atk'); S.nar(`ビーデルは${E()}の拳をかいくぐり、カウンターを叩き込んだ！`, 'hit'); }
    else {
      if (def === 'counter') S.nar('カウンターを狙ったが、タイミングが合わない！');
      const r = damage(h, CFG.hit.attack * mul); S.nar(hitText('attack'), 'hit'); heroHurt(S, r, false);
    }
  } else if (act === 'strong') {
    if (def === 'evade' && hOk) { h.opening = true; damage(e, CFG.hit.whiff); S.nar(`${E()}の大振りをかわした！ 今がチャンスだ！`, 'whiff'); S.say('evade'); }
    else if (def === 'guard' && hOk) { const r = damage(h, CFG.hit.strong * CFG.guardBreakMul * mul); S.nar(hitText('guardbreak'), 'heavy'); S.sfx('block'); heroHurt(S, r, true); }
    else {
      if (def === 'counter') S.nar('カウンターを狙ったが、重い一撃に押し切られた！');
      const r = damage(h, CFG.hit.strong * mul * (def === 'counter' ? 1.15 : 1)); S.nar(hitText('strong'), 'heavy'); heroHurt(S, r, true);
      if (h.st <= 0 ? Math.random() < .5 : h.st / h.maxSt <= .3 && Math.random() < .35) { h.state = 'down'; S.nar('ビーデルはそのまま床に倒れ込んだ！', 'down'); }
    }
  } else if (act === 'grab') {
    if (def === 'evade' && hOk) { h.opening = true; damage(e, CFG.hit.whiff); S.nar(`ビーデルは${E()}の腕をすり抜けた！ 今がチャンスだ！`, 'whiff'); S.say('evade'); }
    else if (def === 'counter' && hOk) { damage(e, CFG.hit.counter); S.say('atk'); S.nar(`組み付こうとした${E()}の顔面に、ビーデルのカウンターが決まった！`, 'hit'); }
    else {
      if (def === 'guard') S.nar('ガードを固めたが、そのまま腕ごと抱え込まれた！');
      const r = damage(h, CFG.hit.grab * mul); h.state = 'held'; S.nar(hitText('grab'), 'grab'); heroHurt(S, r, false);
    }
  }
  if (h.opening) S.nar('▶ 次のビーデルの攻撃は必ず当たる！');
  return S;
}

// 相手が倒れているとき：相手のターンは起き上がるだけ（入力なし）
function enemyStandTurn() {
  const e = G.e, S = Script();
  S.head(`▶ ${E()}のターン`, 'phase-e');
  pay(e, 'stand');
  if (roll(e, 'stand')) { e.state = 'normal'; S.nar(`${E()}がゆっくりと立ち上がった。`); }
  else S.nar(`${E()}は立ち上がろうとして、膝をついた。`);
  return S;
}

// 疲れ具合のにおわせと決着のチェック
function afterPhase(S) {
  const h = G.h, e = G.e;
  const er = e.st / e.maxSt;
  if (er <= .6 && !e.cues.has(60)) { e.cues.add(60); S.nar(`${E()}の呼吸が、わずかに乱れてきた。`); }
  if (er <= .3 && !e.cues.has(30)) { e.cues.add(30); S.nar(`${E()}の動きが、目に見えて鈍ってきている！`); S.say('rally'); }
  if (e.st <= 0 && !e.cues.has(0)) { e.cues.add(0); S.nar(`${E()}は肩で息をしている。もう余力はなさそうだ！`); }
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
async function choose(act) {
  if (!G || G.busy || G.over || !heroOptions().includes(act)) return;
  disarmSurrender();
  G.busy = true; render();
  if (G.phase === 'hero') {
    const S = heroTurn(act);
    if (afterPhase(S)) return;
    await showLines(S.lines);
    await beginEnemyPhase();
  } else {
    const S = enemyTurn(act);
    if (afterPhase(S)) return;
    await showLines(S.lines);
    G.round++;
    beginHeroPhase();
  }
}

function beginHeroPhase() {
  G.phase = 'hero';
  planEnemyDefense();
  G.busy = false;
  Sfx.play('hturn');
  render();
}

async function beginEnemyPhase() {
  G.phase = 'enemy';
  if (G.e.state === 'down') {
    const S = enemyStandTurn();
    if (afterPhase(S)) return;
    await showLines(S.lines);
    G.round++;
    return beginHeroPhase();
  }
  planEnemyAttack();
  G.busy = false;
  Sfx.play('eturn');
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

// ---------- 表示 ----------
function showLines(lines) {
  return new Promise(res => {
    const log = $('#log');
    let i = 0;
    const step = () => {
      if (i >= lines.length) { G.speechPose = false; G.hitPose = false; render(); return res(); }
      const L = lines[i++];
      G.speechPose = L.portrait === 'speech';
      G.hitPose = ['bodyhit','bodyhit_heavy'].includes(L.portrait) ? L.portrait : false;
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
      setTimeout(step, L.cls.startsWith('phase') ? 250 : L.text ? CFG.lineDelay : 0);
    };
    step();
  });
}

const STATE_LABEL = { held: '組み付かれている', down: 'ダウン' };
// 立ち絵（白背景を透明にした版。元画像は assets/images/V000x.jpg）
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

  const key = G.hitPose && h.state !== 'down' ? G.hitPose : h.state !== 'normal' ? h.state : G.speechPose && h.st > 0 ? 'speech' : h.st <= 0 ? 'empty' : h.st / h.maxSt <= .3 ? 'tired' : 'normal';
  const pt = $('#portrait');
  if (pt.dataset.state !== key) {
    pt.dataset.state = key;
    const img = $('#portrait img'); img.hidden = false;
    img.src = PORTRAIT[key] || `assets/images/videl_${key}.png`;
  }
  $('#state').textContent = STATE_LABEL[h.state] || fatigueLabel(h) || '構えている';
  $('#opening').hidden = !h.opening;

  const waiting = !G.busy && !G.over;
  const banner = $('#phase-banner');
  banner.className = G.phase === 'hero' ? 'hero' : 'enemy';
  banner.querySelector('b').textContent = G.phase === 'hero' ? 'ビーデルのターン' : `${e.name}のターン`;
  banner.querySelector('span').textContent = !waiting ? '' : G.phase === 'hero'
    ? (h.state === 'normal' ? '攻撃を選んでください' : '行動を選んでください')
    : (h.state === 'normal' ? '防御を選んでください' : 'どう耐えるか選んでください');
  $('#hint').textContent = waiting ? G.hint : '';
  if (DEBUG) $('#debug').textContent = `体力 ${h.vit}/${h.maxVit} ／ 敵スタミナ ${e.st}/${e.maxSt} 敵体力 ${e.vit}/${e.maxVit} ／ 敵の予定 ${G.plan}`;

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
    const cost = CFG.cost[a] ? `消費 ${CFG.cost[a]}` : '消費なし';
    sub.textContent = `${[pct, cost].filter(Boolean).join(' ・ ')}\n${ACTIONS[a][1]}`;
    b.append(n, sub);
    b.onclick = () => choose(a);
    box.appendChild(b);
  }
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
  beginHeroPhase();
}

window.addEventListener('DOMContentLoaded', () => {
  $('#start').onclick = startBattle;
  $('#retry').onclick = startBattle;
  $('#surrender').onclick = surrender;
  const vb = $('#voice-toggle'), sb = $('#sfx-toggle');
  vb.onclick = () => { Voice.enabled = !Voice.enabled; if (!Voice.enabled) Voice.stop(); vb.textContent = Voice.enabled ? '🔊 ボイス' : '🔇 ボイス'; };
  sb.onclick = () => { Sfx.enabled = !Sfx.enabled; sb.textContent = Sfx.enabled ? '🔔 効果音' : '🔕 効果音'; };
  $('#portrait img').onerror = e => {
    const img = e.target;
    const key = $('#portrait').dataset.state;
    if (['tired', 'empty', 'speech', 'bodyhit', 'bodyhit_heavy'].includes(key) && !img.src.endsWith(PORTRAIT.normal)) {
      img.src = PORTRAIT.normal;
    } else img.hidden = true;
  };
  if (DEBUG) $('#debug').hidden = false;
});
