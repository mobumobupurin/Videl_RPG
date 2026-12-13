'use strict';
// ===== Videl RPG 戦闘プロトタイプ =====
// ステータス：HP / スタミナ / 体勢（表示）＋ 気力（内部）
// 行動はお互い同時に選択。敵は行動前に「予兆」を見せる（ときどきフェイント）。

const $ = s => document.querySelector(s);
const pick = a => a[Math.floor(Math.random() * a.length)];
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const DEBUG = new URLSearchParams(location.search).has('debug');

// ---------- 調整用パラメータ ----------
const CFG = {
  hero:  { name: 'ビーデル',     hp: 100, st: 100, pos: 100 },
  enemy: { name: '仮面の格闘家', hp: 120, st: 100, pos: 100 },
  cost:  { attack: 12, strong: 28, guard: 0, evade: 18, standup: 0, endure: 0 },
  dmg:   { attack: 15, strong: 30, guardBreak: 16, chip: 2 },
  posDmg:{ attack: 12, strong: 28, guardBreak: 45, blocked: 12, interrupt: 20, whiff: 25 },
  evade: { vsAttack: 0.55, vsStrong: 0.8 },
  regen: { base: 3, guard: 18, guardHit: 5, down: 10, pos: 8 },
  staminaHit: { blocked: 5, grazed: 3, hit: 7, interrupt: 9, heavy: 13, guardbreak: 18 },
  fatigue: { tired: 50, exhausted: 25 },
  hintTruth: 0.75,
};

const ACTIONS = {
  attack:  { name: '通常攻撃', sub: '速い・強攻撃を潰せる' },
  strong:  { name: '強攻撃',   sub: 'ガードを崩す・回避に弱い' },
  guard:   { name: 'ガード',   sub: '通常攻撃を防ぐ・スタミナ回復' },
  evade:   { name: '回避',     sub: '強攻撃をかわして反撃のチャンス' },
  standup: { name: '立ち上がる', sub: '体勢40で復帰・ただし無防備' },
  endure:  { name: '身を固める', sub: 'ダメージ半減・体勢を回復' },
};

const PHASE = {
  calm:     { label: '余裕', face: '強気な笑みを浮かべている' },
  struggle: { label: '苦戦', face: '歯を食いしばっている' },
  pinch:    { label: '劣勢', face: '苦痛に顔をゆがめている' },
  down:     { label: 'ダウン', face: '地面に倒れ込んでいる' },
};

const HINTS = {
  attack: '敵が素早く間合いを詰めてくる……',
  strong: '敵が大きく拳を振りかぶった！',
  guard:  '敵は腰を落として構えている。',
  evade:  '敵は軽いステップで様子をうかがっている。',
  standup:'敵がよろめきながら立ち上がろうとしている。',
  endure: '敵は倒れたまま身を固めている。',
};

// ---------- ボイス ----------
const Voice = {
  enabled: true, last: {}, queue: [], playing: false, audio: new Audio(),
  // 場面タグからボイスを1つ選んで再生し、セリフ文字列を返す（同じものが連続しない）
  say(tag) {
    const pool = VOICES[tag];
    if (!pool || !pool.length) return '';
    let c = pool.filter(f => f !== this.last[tag]);
    if (!c.length) c = pool;
    const f = pick(c);
    this.last[tag] = f;
    if (this.enabled) {
      if (this.queue.length >= 3) this.queue.shift();
      this.queue.push(f);
      if (!this.playing) this._next();
    }
    return f.replace(/\.mp3$/, '').split('_').slice(2).join('_');
  },
  _next() {
    const f = this.queue.shift();
    if (!f) { this.playing = false; return; }
    this.playing = true;
    this.audio.src = VOICE_DIR + encodeURIComponent(f);
    this.audio.onended = () => setTimeout(() => this._next(), 100);
    this.audio.onerror = () => this._next();
    this.audio.play().catch(() => this._next());
  },
  stop() { this.queue = []; this.audio.pause(); this.playing = false; },
};

// ---------- 状態 ----------
let G;
function makeFighter(c) {
  return { name: c.name, maxHp: c.hp, hp: c.hp, maxSt: c.st, st: c.st, maxPos: c.pos, pos: c.pos,
           down: false, chance: false, spirit: 100, history: [] };
}
function newGame() {
  G = { turn: 1, hero: makeFighter(CFG.hero), enemy: makeFighter(CFG.enemy),
        plan: null, busy: false, over: false, phase: 'calm' };
}

function phaseOf(h) {
  if (h.down) return 'down';
  const s = h.spirit * 0.5 + (h.hp / h.maxHp * 100) * 0.5;
  return s >= 80 ? 'calm' : s >= 50 ? 'struggle' : 'pinch';
}

function fatigueOf(f) {
  const pct = f.st / f.maxSt * 100;
  return pct <= CFG.fatigue.exhausted ? 'exhausted' : pct <= CFG.fatigue.tired ? 'tired' : 'fresh';
}

function availability(f) {
  if (f.down) return { standup: true, endure: true };
  return {
    attack: f.st >= CFG.cost.attack ? true : 'スタミナ不足',
    strong: f.st < CFG.cost.strong ? 'スタミナ不足' : f.pos <= 25 ? '体勢が崩れている' : true,
    guard: true,
    evade: f.st >= CFG.cost.evade ? true : 'スタミナ不足',
  };
}

// ---------- 敵AI ----------
function planEnemy() {
  const e = G.enemy, h = G.hero;
  let act;
  if (e.down) act = Math.random() < 0.7 ? 'standup' : 'endure';
  else {
    const w = { attack: 4, strong: 2, guard: 2, evade: 1 };
    if (h.down) { w.attack = 3; w.strong = 6; w.guard = 0; w.evade = 0; }
    if (phaseOf(h) === 'pinch') w.strong += 2;
    if (h.st < CFG.cost.evade) w.strong += 3;                       // 回避できない相手には強攻撃
    if (h.history.slice(-2).every(a => a === 'guard') && h.history.length >= 2) w.strong += 4; // ガード読み
    if (h.history.slice(-2).every(a => a === 'strong') && h.history.length >= 2) w.attack += 3;
    if (e.st < 30) w.guard += 3;
    if (e.pos < 40) w.guard += 2;
    const ok = availability(e);
    for (const k in w) if (ok[k] !== true) w[k] = 0;
    const total = Object.values(w).reduce((a, b) => a + b, 0);
    let r = Math.random() * total;
    act = 'guard';
    for (const k in w) { if ((r -= w[k]) < 0) { act = k; break; } }
  }
  // 予兆テキスト
  let hint;
  if (!e.down && phaseOf(h) === 'pinch' && Math.random() < 0.35) hint = '（敵の動きが読めない……！）';
  else if (e.down || Math.random() < CFG.hintTruth) hint = HINTS[act];
  else hint = HINTS[pick(['attack', 'strong', 'guard', 'evade'].filter(a => a !== act))];
  G.plan = { act, hint };
}

// ---------- 判定 ----------
function atkMod(f) {
  let m = 1;
  if (fatigueOf(f) === 'exhausted') m *= 0.7;
  else if (fatigueOf(f) === 'tired') m *= 0.9;
  if (f.chance) m *= 1.5;
  if (f === G.hero && phaseOf(f) === 'pinch') m *= 0.9;
  return m;
}
function evadeRate(f, base) {
  let r = base;
  if (fatigueOf(f) === 'exhausted') r *= 0.55;
  else if (fatigueOf(f) === 'tired') r *= 0.8;
  if (f === G.hero) { const p = phaseOf(f); if (p === 'struggle') r *= 0.9; if (p === 'pinch') r *= 0.7; }
  return r;
}
// AがBにどう当たったか（同時行動）
function strike(A, D, a, d) {
  const D_ = CFG.dmg, P = CFG.posDmg;
  if (a === 'attack') {
    if (d === 'guard') return { t: 'blocked', hp: D_.chip, pos: P.blocked };
    if (d === 'evade') return Math.random() < evadeRate(D, CFG.evade.vsAttack)
      ? { t: 'evaded' } : { t: 'grazed', hp: D_.attack * 0.5 * atkMod(A), pos: P.attack / 2 };
    if (d === 'strong') return { t: 'interrupt', hp: D_.attack * atkMod(A), pos: P.interrupt };
    return { t: 'hit', hp: D_.attack * atkMod(A), pos: P.attack };
  }
  if (a === 'strong') {
    if (d === 'attack') return { t: 'interrupted' };
    if (d === 'guard') return { t: 'guardbreak', hp: D_.guardBreak * atkMod(A), pos: P.guardBreak };
    if (d === 'evade' && Math.random() < evadeRate(D, CFG.evade.vsStrong)) return { t: 'whiff' };
    return { t: 'heavy', hp: D_.strong * atkMod(A), pos: P.strong };
  }
  return { t: 'none' };
}
function finalize(res, d) {
  if (!res.hp) return res;
  let hp = res.hp * (0.85 + Math.random() * 0.3), pos = res.pos || 0;
  if (d === 'endure') { hp *= 0.5; pos *= 0.3; }
  if (d === 'standup') hp *= 1.2;
  res.hp = Math.max(1, Math.round(hp)); res.pos = Math.round(pos);
  return res;
}

// ---------- テキスト ----------
const H = 'ビーデル', E = () => G.enemy.name;
const TXT = {
  hero: { // ビーデルの攻撃結果
    hit:        () => `${H}の拳が${E()}の顔面をとらえた！`,
    grazed:     () => `${E()}は身をひねったが、${H}の拳がかすめた。`,
    evaded:     () => `${E()}は${H}の攻撃をひらりとかわした。`,
    blocked:    () => `${H}の攻撃は${E()}のガードに阻まれた。`,
    interrupt:  () => `振りかぶった${E()}の懐に、${H}の拳が先に突き刺さる！`,
    heavy:      () => `${H}の渾身の一撃が${E()}に叩き込まれた！`,
    guardbreak: () => `${H}の強烈な一撃が、${E()}のガードを弾き飛ばした！`,
    whiff:      () => `${H}の大振りは空を切った！ 大きな隙ができてしまう……！`,
  },
  enemy: { // 敵の攻撃結果（ビーデルが受ける側）
    hit:        { calm: () => `${E()}の拳がビーデルの頬をかすめ、彼女は小さくよろめいた。`,
                  struggle: () => `${E()}の拳がビーデルの腹部をとらえた！`,
                  pinch: () => `${E()}の拳が容赦なくビーデルの体に打ち込まれる……！`,
                  down: () => `倒れたビーデルに、${E()}が追撃を浴びせる！` },
    grazed:     () => `ビーデルはとっさに身をかわしたが、かわしきれずに肩を打たれた。`,
    evaded:     () => `ビーデルは軽やかなステップで${E()}の攻撃をかわした！`,
    blocked:    () => `ビーデルは両腕で${E()}の拳を受け止めた。腕がじんとしびれる。`,
    interrupt:  () => `力をためたビーデルの懐に、${E()}の拳が先に突き刺さった！`,
    heavy:      { calm: () => `${E()}の重い一撃をまともに受け、ビーデルの体が大きくのけぞった！`,
                  struggle: () => `${E()}の重い一撃がビーデルの腹部に深々とめり込む！`,
                  pinch: () => `${E()}の渾身の一撃が、もう力の残っていないビーデルを打ち据えた……！`,
                  down: () => `${E()}は倒れたビーデルに、容赦なく重い一撃を振り下ろした！` },
    guardbreak: () => `${E()}の強烈な一撃が、ビーデルのガードをこじ開けた！`,
    whiff:      () => `${E()}の大振りが空を切った！ 今がチャンスだ！`,
  },
};
const txt = (side, t, phase) => {
  const v = TXT[side][t];
  if (!v) return '';
  return typeof v === 'function' ? v() : (v[phase] || v.calm)();
};

// ---------- ターン処理 ----------
async function takeTurn(heroAct) {
  if (!G.plan || G.busy || G.over || availability(G.hero)[heroAct] !== true) return;
  G.busy = true; render();
  const h = G.hero, e = G.enemy, eAct = G.plan.act;
  const phaseBefore = phaseOf(h);
  const fatigueBefore = fatigueOf(h);
  const stBefore = h.st;
  const lines = [];
  const say = (tag, who = 'ビーデル') => { const l = Voice.say(tag); if (l) lines.push({ cls: 'line', text: `${who}「${l}」` }); };
  const nar = t => t && lines.push({ cls: 'nar', text: t });

  lines.push({ cls: 'turn', text: `― ターン ${G.turn} ―` });
  h.history.push(heroAct); e.history.push(eAct);

  // 立ち上がり処理
  for (const [f, a] of [[h, heroAct], [e, eAct]]) {
    if (a === 'standup') {
      f.down = false; f.pos = 40;
      nar(f === h ? 'ビーデルはふらつきながらも、なんとか立ち上がった！' : `${e.name}がゆっくりと立ち上がる。`);
    }
    if (a === 'endure') nar(f === h ? 'ビーデルは倒れたまま、必死に身を固めた……。' : `${e.name}は倒れたまま身を守っている。`);
    if (CFG.cost[a]) f.st -= CFG.cost[a];
  }

  // ビーデルの行動ボイス
  if (heroAct === 'attack') say('atk');
  if (heroAct === 'evade') say('evade');
  if (heroAct === 'strong') say(phaseBefore === 'calm' && Math.random() < 0.3 ? 'rally' : 'strong');

  const rH = finalize(strike(h, e, heroAct, eAct), eAct); // ビーデル→敵
  const rE = finalize(strike(e, h, eAct, heroAct), heroAct); // 敵→ビーデル
  const hpE0 = e.hp, hpH0 = h.hp;

  // ビーデルの攻撃結果
  if (rH.t !== 'none') nar(txt('hero', rH.t));
  if (rH.hp) { e.hp -= rH.hp; e.pos -= rH.pos; h.spirit += rH.t === 'heavy' || rH.t === 'guardbreak' ? 4 : 1; }
  if (rH.t === 'blocked') h.st -= 5;
  if (rH.t === 'whiff') { h.pos -= CFG.posDmg.whiff; e.chance = true; h.spirit -= 6; }
  if (rH.t === 'interrupted') h.spirit -= 5;
  if (rH.t === 'evaded') h.spirit -= 2;

  // 敵の攻撃結果
  if (rE.t !== 'none') nar(txt('enemy', rE.t, phaseBefore));
  if (rE.hp) {
    h.hp -= rE.hp; h.pos -= rE.pos;
    const big = rE.t === 'heavy' || rE.t === 'guardbreak';
    h.spirit -= big ? 14 : rE.t === 'blocked' ? 1 : 6;
    if (rE.t === 'guardbreak') h.spirit -= 4;
    if (rE.t !== 'blocked') say(big ? 'hurt_heavy' : 'hurt_light');
  }
  if (rE.t === 'blocked') { e.st -= 5; h.spirit += 1; }
  if (rE.t === 'whiff') { e.pos -= CFG.posDmg.whiff; h.chance = true; h.spirit += 5; if (phaseBefore === 'calm') say('taunt'); }
  if (rE.t === 'evaded') h.spirit += 2;

  // 被弾によるスタミナ減少（攻撃とは別の消耗）
  e.st -= CFG.staminaHit[rH.t] || 0;
  h.st -= CFG.staminaHit[rE.t] || 0;
  if (rH.t === 'whiff') h.st -= 5;
  if (rE.t === 'whiff') e.st -= 5;

  // チャンス消費
  if (['attack', 'strong'].includes(heroAct)) h.chance = false;
  if (['attack', 'strong'].includes(eAct)) e.chance = false;
  if (h.chance && rE.t === 'whiff') nar('▶ 次のターン、ビーデルの攻撃力が上がる！');

  // 回復
  for (const [f, a, hit] of [[h, heroAct, h.hp < hpH0], [e, eAct, e.hp < hpE0]]) {
    f.st = Math.max(0, f.st);
    f.st += f.down ? CFG.regen.down : a === 'guard' ? (hit ? CFG.regen.guardHit : CFG.regen.guard) : CFG.regen.base;
    if (a === 'endure') f.pos += 30;
    else if (!hit && !f.down) f.pos += CFG.regen.pos;
  }

  // ダウン判定
  for (const f of [h, e]) {
    f.hp = clamp(f.hp, 0, f.maxHp); f.st = clamp(f.st, 0, f.maxSt); f.pos = clamp(f.pos, 0, f.maxPos);
    if (f.hp > 0 && f.pos <= 0 && !f.down) {
      f.down = true; f.pos = 0;
      if (f === h) { h.spirit -= 15; nar('体勢を崩されたビーデルは、そのまま地面に倒れ込んだ！'); say('hurt_big'); }
      else { h.spirit += 10; nar(`${e.name}が大きく体勢を崩し、膝をついた！`); }
    }
    if (f.down && f.pos >= 60) { f.down = false; nar(f === h ? 'ビーデルはなんとか体を起こした。' : `${e.name}が体勢を立て直した。`); }
  }
  const fatigueAfter = fatigueOf(h);
  const deltaSt = h.st - stBefore;
  if (deltaSt) nar(`スタミナ ${deltaSt > 0 ? '+' : ''}${deltaSt}（${h.st}/${h.maxSt}）`);
  if (h.hp > 0 && fatigueAfter !== fatigueBefore && fatigueAfter !== 'fresh' && h.st < stBefore) {
    nar(fatigueAfter === 'exhausted' ? '疲労が限界に近づき、攻撃と回避の精度が落ちた。' : 'ビーデルの呼吸が荒くなってきた。');
    say('breath');
  } else if (h.hp > 0 && fatigueAfter !== 'fresh' && G.turn % 3 === 0) say('breath');
  if (fatigueAfter === 'exhausted') h.spirit -= 2; // 疲れてくると気持ちも削られる
  h.spirit = clamp(h.spirit, 0, 100);

  // 戦況フェーズの変化
  const phaseAfter = phaseOf(h);
  const order = ['calm', 'struggle', 'pinch'];
  if (order.includes(phaseBefore) && order.includes(phaseAfter) && phaseAfter !== phaseBefore && h.hp > 0) {
    if (order.indexOf(phaseAfter) > order.indexOf(phaseBefore)) {
      if (phaseAfter === 'struggle') { nar('ビーデルの顔から、余裕の笑みが消えた。'); say('rally'); }
      if (phaseAfter === 'pinch') nar('ビーデルの息が荒い。足元もおぼつかなくなってきた……。');
    } else nar('ビーデルの目に、再び闘志が宿る！');
  }

  // 終了判定
  if (h.hp <= 0 || e.hp <= 0) {
    G.over = true;
    let result;
    if (h.hp <= 0 && e.hp <= 0) { result = '相打ち'; nar('二人は同時に崩れ落ちた……。'); }
    else if (h.hp <= 0) {
      result = '敗北';
      say('hurt_big');
      say('defeat');
      nar('ビーデルの体から力が抜け、その場に崩れ落ちた……。');
      nar(`${e.name}は、動かなくなったビーデルを静かに見下ろしている。`);
    } else {
      result = '勝利';
      nar(`${e.name}はその場に倒れ、動かなくなった。`);
      say('victory');
    }
    G.result = result;
  }

  await showLines(lines);
  G.turn++;
  G.busy = false;
  if (G.over) showResult(); else { planEnemy(); render(); }
}

// ---------- 表示 ----------
function showLines(lines) {
  return new Promise(res => {
    const log = $('#log');
    let i = 0;
    const step = () => {
      if (i >= lines.length) return res();
      const p = document.createElement('p');
      p.className = lines[i].cls; p.textContent = lines[i].text;
      log.appendChild(p); log.scrollTop = log.scrollHeight;
      i++; render();
      setTimeout(step, lines[i - 1].cls === 'turn' ? 150 : 450);
    };
    step();
  });
}

function bar(id, v, max) {
  const el = $(id);
  el.querySelector('i').style.width = (v / max * 100) + '%';
  el.querySelector('b').textContent = `${Math.round(v)}/${max}`;
}

function render() {
  const h = G.hero, e = G.enemy, ph = phaseOf(h);
  bar('#e-hp', e.hp, e.maxHp); bar('#e-pos', e.pos, e.maxPos);
  bar('#e-st', e.st, e.maxSt);
  bar('#h-hp', h.hp, h.maxHp); bar('#h-st', h.st, h.maxSt); bar('#h-pos', h.pos, h.maxPos);
  $('#e-name').textContent = e.name + (e.down ? '（ダウン）' : '');
  $('#turn').textContent = `ターン ${G.turn}`;
  const pt = $('#portrait');
  if (pt.dataset.phase !== ph) {
    pt.dataset.phase = ph;
    $('#phase').textContent = PHASE[ph].label;
    $('#face').textContent = PHASE[ph].face;
    const img = $('#portrait img');
    img.style.display = '';
    img.src = `assets/images/videl_${ph}.png`;
  }
  $('#hint').textContent = G.plan ? G.plan.hint : '';
  $('#chance').style.display = h.chance ? '' : 'none';
  const fatigue = fatigueOf(h);
  $('#fatigue').textContent = ({fresh:'疲労：なし', tired:'疲労：中（攻撃・回避低下）', exhausted:'疲労：大（攻撃・回避大幅低下）'})[fatigue];
  $('#fatigue').dataset.level = fatigue;
  if (DEBUG) $('#debug').textContent = `気力 ${h.spirit} / フェーズ ${ph} / 敵の予定 ${G.plan?.act} / 敵スタミナ ${e.st}`;

  const ok = availability(h);
  const box = $('#actions');
  box.innerHTML = '';
  const keys = h.down ? ['standup', 'endure'] : ['attack', 'strong', 'guard', 'evade'];
  for (const k of keys) {
    const b = document.createElement('button');
    const usable = ok[k] === true && !G.busy && !G.over;
    const costLabel = k === 'guard' ? '回復 5〜18' : `消費 ${CFG.cost[k] || 0}`;
    b.disabled = !usable;
    b.innerHTML = `<span>${ACTIONS[k].name} · ${costLabel}</span><small>${ok[k] === true ? ACTIONS[k].sub : ok[k]}</small>`;
    b.onclick = () => takeTurn(k);
    box.appendChild(b);
  }
}

function showResult() {
  const h = G.hero;
  $('#result-title').textContent = G.result;
  $('#result-title').className = G.result === '勝利' ? 'win' : 'lose';
  $('#result-body').textContent = `${G.turn - 1}ターン ／ 残りHP ${h.hp} ／ 最終フェーズ：${PHASE[phaseOf(h)].label}`;
  $('#result').hidden = false;
}

async function startBattle() {
  $('#title').hidden = true; $('#result').hidden = true;
  Voice.stop();
  newGame();
  $('#log').innerHTML = '';
  $('#portrait').dataset.phase = '';
  render();
  G.busy = true;
  const lines = [];
  const add = (cls, text) => lines.push({ cls, text });
  add('nar', 'とある闘技場。ざわめく観客の中、ビーデルの前に仮面をつけた男が立ちはだかった。');
  add('line', `ビーデル「${Voice.say('encounter')}」`);
  add('nar', `${G.enemy.name}は答えず、静かに構えをとる。`);
  add('line', `ビーデル「${Voice.say('start')}」`);
  await showLines(lines);
  G.busy = false;
  planEnemy();
  render();
}

window.addEventListener('DOMContentLoaded', () => {
  $('#start').onclick = startBattle;
  $('#retry').onclick = startBattle;
  const vb = $('#voice-toggle');
  vb.onclick = () => { Voice.enabled = !Voice.enabled; vb.textContent = Voice.enabled ? '🔊 ボイスON' : '🔇 ボイスOFF'; if (!Voice.enabled) Voice.stop(); };
  $('#portrait img').onerror = e => { e.target.style.display = 'none'; };
  if (DEBUG) $('#debug').hidden = false;
});
