'use strict';
// ===== Videl RPG 戦闘（スタミナ制） =====
// ・表示されるのはビーデルのスタミナだけ。相手のスタミナは見えない（ときどき描写でにおわせる）
// ・スタミナが減るほど技が失敗しやすくなる。スタミナは基本的に回復しない
// ・スタミナが0でも負けにはならない。プレイヤーが「降参」を押すまで戦闘は続く
// ・スタミナ0の状態で受けたダメージは、隠しパラメータ「体力」を削る。体力が0になると強制敗北
// 数値は下の CFG でまとめて調整できる。URLに ?debug を付けると隠しパラメータが見える。

const $ = s => document.querySelector(s);
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
const pick = a => a[Math.floor(Math.random() * a.length)];
const DEBUG = new URLSearchParams(location.search).has('debug');

const CFG = {
  hero:  { name: 'ビーデル',     st: 100, vit: 100 },
  enemy: { name: '仮面の格闘家', st: 110, vit: 35 },
  // 行動ごとのスタミナ消費
  cost:  { attack: 4, strong: 11, guard: 1, evade: 5, grab: 10, escape: 6, endure: 0, stand: 5, cover: 0, hold: 2, throw: 6 },
  // 攻撃が当たったときに相手から削る量（スタミナ → 0を超えた分は体力へ）
  hit:   { attack: 9, strong: 24, grab: 9, hold: 9, throw: 20, chip: 1, parry: 5, whiff: 6 },
  // スタミナ0のとき、1回の被弾で体力が減る量の上限（これで「やられ続ける時間」が決まる）
  vitCap: 12,
  // 基本成功率（スタミナ満タン時）
  base:  { attack: .92, strong: .78, guard: .90, evade: .85, grab: .72, escape: .60, stand: .80, throw: .9 },
  // スタミナ0のときに成功率に掛かる倍率（ビーデルは大きく落ちる、相手はタフ）
  floor: { hero: .12, enemy: .70 },
  downMul: 1.3, coverMul: .5, endureMul: .5, openingMul: 1.3,
  hintTruth: .75,
  recover: 0, // 1ターンごとのスタミナ回復量（基本なし）
};

const ACTIONS = {
  attack: ['通常攻撃', '速い。強攻撃と組み技を潰せる'],
  strong: ['強攻撃',   'ガードを崩す。回避されると隙だらけ'],
  guard:  ['ガード',   '通常攻撃を防ぐ。組み技には弱い'],
  evade:  ['回避',     '強攻撃・組み技をかわして隙を作る'],
  escape: ['振りほどく', '組み技から抜け出す'],
  endure: ['耐える',   '締め付けのダメージを減らす'],
  stand:  ['立ち上がる', 'ダウンから起き上がる'],
  cover:  ['身を守る', '倒れたままダメージを減らす'],
};

const HINT = {
  attack: '相手が素早く間合いを詰めてくる……',
  strong: '相手が大きく拳を振りかぶった！',
  guard:  '相手は腰を落として構えている。',
  evade:  '相手は軽いステップで様子をうかがっている。',
  grab:   '相手が両腕を広げ、組み付く隙をうかがっている……',
  hold:   '相手の腕に、さらに力がこもる……',
  throw:  '相手がビーデルの体を持ち上げようとしている！',
  stand:  '相手がよろめきながら起き上がろうとしている。',
};

// ---------- ボイス ----------
const Voice = {
  enabled: true, last: {}, queue: [], playing: false, audio: new Audio(), token: 0,
  // 場面タグからボイスを1つ選んで再生し、セリフ文字列を返す（同じものが連続しない）
  say(tag) {
    const pool = (typeof VOICES !== 'undefined' && VOICES[tag]) || [];
    if (!pool.length) return '';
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
    const token = ++this.token;
    const done = () => { if (token === this.token) setTimeout(() => this._next(), 80); };
    this.audio.src = VOICE_DIR + encodeURIComponent(f);
    this.audio.onended = done; this.audio.onerror = done;
    this.audio.play().catch(done);
  },
  stop() { this.token++; this.queue = []; this.playing = false; this.audio.pause(); },
};

// ---------- 状態 ----------
let G;
const makeFighter = c => ({ name: c.name, maxSt: c.st, st: c.st, maxVit: c.vit, vit: c.vit,
  state: 'normal', opening: false, history: [], cues: new Set() });

function newGame() {
  G = { turn: 1, h: makeFighter(CFG.hero), e: makeFighter(CFG.enemy),
        plan: null, hint: '', busy: false, over: false, surrenderArmed: false };
}

function heroActions() {
  const s = G.h.state;
  return s === 'held' ? ['escape', 'endure'] : s === 'down' ? ['stand', 'cover'] : ['attack', 'strong', 'guard', 'evade'];
}

function rate(f, act) {
  if (!CFG.base[act]) return 1;
  if (f.opening && (act === 'attack' || act === 'strong')) return 1;
  const fl = f === G.h ? CFG.floor.hero : CFG.floor.enemy;
  return clamp(CFG.base[act] * (fl + (1 - fl) * f.st / f.maxSt), .05, .98);
}

function fatigueLabel(f) {
  const r = f.st / f.maxSt;
  return f.st <= 0 ? 'スタミナ切れ' : r <= .25 ? '息が上がっている' : r <= .5 ? '疲れが見える' : '';
}

// ---------- 敵AI ----------
function planEnemy() {
  const e = G.e, h = G.h;
  let act;
  if (e.state === 'down') act = 'stand';
  else if (h.state === 'held') act = Math.random() < (h.st <= 0 ? .3 : .22) ? 'throw' : 'hold';
  else {
    const w = { attack: 4, strong: 2, guard: 1.5, evade: 1, grab: 1.5 };
    const hr = h.st / h.maxSt, er = e.st / e.maxSt;
    if (h.state === 'down') { w.attack = 4; w.strong = 3; w.guard = 0; w.evade = 0; w.grab = 0; }
    else {
      if (hr <= .3) { w.strong += 1; w.grab += 1.5; }
      if (h.st <= 0) { w.strong += 1; w.grab += 1.5; w.guard = 0; w.evade = 0; }
      const last2 = h.history.slice(-2);
      if (last2.length === 2 && last2.every(a => a === 'guard')) w.grab += 3;   // ガード読み
      if (last2.length === 2 && last2.every(a => a === 'strong')) w.attack += 2;
      if (er <= .3) { w.guard += 1.5; w.evade += 1; }
    }
    if (e.opening) { w.attack += 3; w.strong += 3; }
    const total = Object.values(w).reduce((a, b) => a + b, 0);
    let r = Math.random() * total; act = 'attack';
    for (const k in w) { if ((r -= w[k]) < 0) { act = k; break; } }
  }
  // 予兆：ビーデルが疲れるほど読みにくくなる
  const sharp = CFG.hintTruth * (.35 + .65 * h.st / h.maxSt);
  let hint;
  if (e.state === 'down' || h.state === 'held') hint = HINT[act];
  else if (Math.random() < sharp) hint = HINT[act];
  else if (Math.random() < .5) hint = '（相手の動きを目で追えない……！）';
  else hint = HINT[pick(['attack', 'strong', 'guard', 'evade', 'grab'].filter(a => a !== act))];
  G.plan = act; G.hint = hint;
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

// ---------- テキスト ----------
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

// ---------- ターン処理 ----------
function takeTurn(heroAct) {
  if (!G || G.busy || G.over || !heroActions().includes(heroAct)) return;
  disarmSurrender();
  G.busy = true;
  const h = G.h, e = G.e, eAct = G.plan;
  const lines = [];
  const nar = t => t && lines.push(['nar', t]);
  const say = tag => { const l = Voice.say(tag); if (l) lines.push(['line', `ビーデル「${l}」`]); };
  lines.push(['turn', `― ターン ${G.turn} ―`]);
  h.history.push(heroAct); e.history.push(eAct);

  // 成功判定（スタミナを払う前の状態で判定）
  const ok = { h: Math.random() < rate(h, heroAct), e: Math.random() < rate(e, eAct) };
  const hOpen = h.opening, eOpen = e.opening;
  h.opening = false; e.opening = false;
  // スタミナ消費（0未満にはならない）
  h.st = Math.max(0, h.st - (CFG.cost[heroAct] || 0));
  e.st = Math.max(0, e.st - (CFG.cost[eAct] || 0));

  // ビーデルの行動ボイス
  if (ok.h && heroAct === 'attack') say('atk');
  if (ok.h && heroAct === 'strong') say('strong');
  if (!ok.h && ['attack', 'strong', 'evade', 'guard'].includes(heroAct) && h.st / h.maxSt <= .3) say('breath');

  // ----- 状態から抜ける行動 -----
  if (heroAct === 'escape') {
    if (ok.h) { h.state = 'normal'; nar('ビーデルは力を振りしぼり、組み技を振りほどいた！'); }
    else nar(h.st <= 0 ? 'ビーデルはもがいたが、腕に力が入らない……。' : 'ビーデルはもがいたが、抜け出せない！');
  }
  if (heroAct === 'stand') {
    if (ok.h) { h.state = 'normal'; nar('ビーデルはふらつきながらも、なんとか立ち上がった！'); }
    else nar(h.st <= 0 ? '立ち上がろうとしたが、膝に力が入らない……。' : 'ビーデルは起き上がろうとしたが、体がついてこない！');
  }
  if (heroAct === 'cover') nar('ビーデルは倒れたまま、必死に身を固めた……。');
  if (heroAct === 'endure') nar('ビーデルは歯を食いしばって耐える……！');
  if (eAct === 'stand') {
    if (ok.e) { e.state = 'normal'; nar(`${E()}がゆっくりと立ち上がった。`); }
    else nar(`${E()}は立ち上がろうとして、膝をついた。`);
  }

  // ----- 相打ちの優先関係（通常攻撃は強攻撃・組み技を潰す） -----
  const cancelled = { h: false, e: false };
  if (ok.e && eAct === 'attack' && ok.h && heroAct === 'strong') cancelled.h = true;
  if (ok.h && heroAct === 'attack' && ok.e && (eAct === 'strong' || eAct === 'grab')) cancelled.e = true;

  // ----- ビーデルの攻撃 -----
  if (h.state === 'normal' && (heroAct === 'attack' || heroAct === 'strong')) {
    if (!ok.h) nar(h.st <= 0 ? `ビーデルの${ACTIONS[heroAct][0]}は、力なく空を切った……。` : `ビーデルの${ACTIONS[heroAct][0]}は体勢が崩れて不発に終わった！`);
    else if (cancelled.h) nar(`力をためたビーデルの懐に、${E()}の拳が先に突き刺さった！`);
    else {
      const eGuard = ok.e && eAct === 'guard' && e.state === 'normal';
      const eEvade = ok.e && eAct === 'evade' && e.state === 'normal';
      const mul = (hOpen ? CFG.openingMul : 1) * (e.state === 'down' ? CFG.downMul : 1);
      if (heroAct === 'attack') {
        if (eGuard) { damage(e, CFG.hit.chip); damage(h, CFG.hit.parry); nar(`ビーデルの拳は${E()}に受け流された！`); }
        else if (eEvade && Math.random() < .5) nar(`${E()}はビーデルの拳をひらりとかわした。`);
        else { damage(e, CFG.hit.attack * mul); nar(pick([`ビーデルの拳が${E()}をとらえた！`, `ビーデルの素早い一撃が決まった！`])); }
      } else {
        if (eEvade) { e.opening = true; damage(h, CFG.hit.whiff); nar(`ビーデルの大振りは空を切った！ 大きな隙ができてしまう……！`); }
        else if (eGuard) { damage(e, CFG.hit.strong * .6 * mul); nar(`ビーデルの強烈な一撃が、${E()}のガードを弾き飛ばした！`); }
        else {
          damage(e, CFG.hit.strong * mul);
          nar(`ビーデルの渾身の一撃が${E()}に叩き込まれた！`);
          if (e.state === 'normal' && e.st / e.maxSt <= .3 && Math.random() < .5) { e.state = 'down'; nar(`${E()}が大きく体勢を崩し、膝をついた！`); }
        }
      }
    }
  }
  if (h.state === 'normal' && heroAct === 'guard' && !ok.h) nar('ビーデルは構えようとしたが、腕が上がりきらない……！');
  if (h.state === 'normal' && heroAct === 'evade' && !ok.h) nar('ビーデルは身をかわそうとしたが、足がもつれた！');

  // ----- 相手の攻撃 -----
  const hGuard = ok.h && heroAct === 'guard' && h.state === 'normal';
  const hEvade = ok.h && heroAct === 'evade' && h.state === 'normal';
  const hurt = (r, big) => {
    if (r.over > 0 && h.vit / h.maxVit <= .5) say('hurt_big');
    else say(big ? 'hurt_heavy' : 'hurt_light');
    if (r.emptied) { nar('ビーデルのスタミナが尽きた……。体が思うように動かない！'); say('breath'); }
  };
  if (e.state === 'normal' && ['attack', 'strong', 'grab', 'hold', 'throw'].includes(eAct)) {
    const mul = (eOpen ? CFG.openingMul : 1);
    if (eAct === 'hold') {
      if (h.state === 'held') { const r = damage(h, CFG.hit.hold * (heroAct === 'endure' ? CFG.endureMul : 1)); nar(hitText('hold')); hurt(r, false); }
      else nar(`${E()}は組み直そうとしたが、ビーデルはすでに離れていた。`);
    } else if (eAct === 'throw') {
      if (h.state === 'held') {
        if (ok.e) { const r = damage(h, CFG.hit.throw); h.state = 'down'; nar(hitText('throw')); hurt(r, true); }
        else { h.state = 'normal'; nar(`${E()}が投げようとした瞬間、ビーデルは腕の中から抜け出した！`); }
      } else nar(`${E()}は空を掴んだ。`);
    } else if (!ok.e) {
      nar(eAct === 'grab' ? `${E()}が組み付こうとして、空を掴んだ。` : `${E()}の攻撃は空を切った。`);
    } else if (cancelled.e) {
      nar(eAct === 'grab' ? `組み付こうとした${E()}の顔面に、ビーデルの拳が先に届いた！` : `${E()}が振りかぶった隙に、ビーデルの拳が先に届いた！`);
    } else if (h.state === 'down') {
      if (eAct === 'grab') nar(`${E()}は倒れたビーデルを見下ろしている。`);
      else { const r = damage(h, CFG.hit[eAct] * CFG.downMul * (heroAct === 'cover' ? CFG.coverMul : 1) * mul); nar(hitText('down')); hurt(r, eAct === 'strong'); }
    } else if (h.state === 'held') {
      // 組まれている最中に通常攻撃系は来ない（hold/throwのみ）
    } else if (eAct === 'grab') {
      if (hEvade) { h.opening = true; damage(e, CFG.hit.whiff); nar(`ビーデルは${E()}の腕をすり抜けた！ 今がチャンスだ！`); say('evade'); }
      else { const r = damage(h, CFG.hit.grab); h.state = 'held'; nar(hitText('grab')); hurt(r, false); }
    } else if (eAct === 'attack') {
      if (hGuard) { damage(h, CFG.hit.chip); damage(e, CFG.hit.parry); nar(`ビーデルは${E()}の拳を受け流した！ 相手の体勢がわずかに崩れる。`); }
      else if (hEvade && Math.random() < .5) { nar(`ビーデルは軽やかなステップで${E()}の拳をかわした！`); say('evade'); }
      else { const r = damage(h, CFG.hit.attack * mul); nar(hitText('attack')); hurt(r, false); }
    } else if (eAct === 'strong') {
      if (hEvade) { h.opening = true; damage(e, CFG.hit.whiff); nar(`${E()}の大振りをかわした！ 今がチャンスだ！`); say('evade'); }
      else if (hGuard) { const r = damage(h, CFG.hit.strong * .6 * mul); nar(hitText('guardbreak')); hurt(r, true); }
      else {
        const r = damage(h, CFG.hit.strong * mul); nar(hitText('strong')); hurt(r, true);
        if (h.state === 'normal' && (h.st <= 0 ? Math.random() < .5 : h.st / h.maxSt <= .3 && Math.random() < .35)) {
          h.state = 'down'; nar('ビーデルはそのまま床に倒れ込んだ！');
        }
      }
    }
  } else if (e.state === 'normal' && (eAct === 'guard' || eAct === 'evade') && !['attack', 'strong'].includes(heroAct)) {
    nar(eAct === 'guard' ? `${E()}は構えを崩さず、こちらの出方をうかがっている。` : `${E()}は距離をとって様子を見ている。`);
  }

  // 隙の表示
  if (h.opening) nar('▶ 次のビーデルの攻撃は必ず当たる！');
  if (e.opening) nar(`▶ ${E()}に大きな隙を見せてしまった……！`);

  // 回復（基本0）
  for (const f of [h, e]) f.st = Math.min(f.maxSt, f.st + CFG.recover);

  // ----- 相手の疲れ具合をにおわせる -----
  const er = e.st / e.maxSt;
  if (er <= .6 && !e.cues.has(60)) { e.cues.add(60); nar(`${E()}の呼吸が、わずかに乱れてきた。`); }
  if (er <= .3 && !e.cues.has(30)) { e.cues.add(30); nar(`${E()}の動きが、目に見えて鈍ってきている！`); say('rally'); }
  if (e.st <= 0 && !e.cues.has(0)) { e.cues.add(0); nar(`${E()}は肩で息をしている。もう余力はなさそうだ！`); }
  // ----- ビーデルの隠し体力をにおわせる -----
  const vr = h.vit / h.maxVit;
  if (vr <= .66 && !h.cues.has(66)) { h.cues.add(66); nar('ビーデルの視界が、ぐらりと揺れた……。'); }
  if (vr <= .33 && !h.cues.has(33)) { h.cues.add(33); nar('ビーデルの意識が、少しずつ遠のいていく……。'); }
  if (vr <= .15 && !h.cues.has(15)) { h.cues.add(15); nar('（これ以上は危ない……！）'); }

  // ----- 決着 -----
  if (e.vit <= 0) {
    nar(`${E()}はその場に崩れ落ち、動かなくなった。`);
    say('victory');
    return finish(lines, '勝利', `${E()}を倒した！`);
  }
  if (h.vit <= 0) {
    say('hurt_big');
    nar('ビーデルの体から力が抜け、その場に崩れ落ちた……。');
    nar(`${E()}は、動かなくなったビーデルを静かに見下ろしている。`);
    return finish(lines, '敗北', '力尽きて倒れた（強制敗北）');
  }

  showLines(lines).then(() => { G.turn++; G.busy = false; planEnemy(); render(); });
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
  G.busy = true;
  const lines = [['turn', '― 降参 ―']];
  const l = Voice.say('defeat');
  lines.push(['nar', 'ビーデルは、震える手を上げた。']);
  if (l) lines.push(['line', `ビーデル「${l}」`]);
  finish(lines, '敗北', 'ビーデルは降参した');
}
function disarmSurrender() {
  if (!G) return;
  G.surrenderArmed = false;
  clearTimeout(G.surrenderTimer);
  const b = $('#surrender'); b.textContent = '降参する'; b.classList.remove('armed');
}

function finish(lines, title, reason) {
  G.over = true;
  showLines(lines).then(() => {
    G.busy = false; render();
    $('#result-title').textContent = title;
    $('#result-title').className = title === '勝利' ? 'win' : 'lose';
    $('#result-body').textContent = `${reason} ／ ${G.turn}ターン`;
    setTimeout(() => { $('#result').hidden = false; }, 700);
  });
}

// ---------- 表示 ----------
function showLines(lines) {
  return new Promise(res => {
    const log = $('#log');
    let i = 0;
    const step = () => {
      if (i >= lines.length) return res();
      const [cls, text] = lines[i++];
      const p = document.createElement('p');
      p.className = cls; p.textContent = text;
      log.appendChild(p); log.scrollTop = log.scrollHeight;
      render();
      setTimeout(step, cls === 'turn' ? 120 : 420);
    };
    step();
  });
}

const STATE_LABEL = { held: '組み付かれている', down: 'ダウン' };
function render() {
  if (!G) return;
  const h = G.h, e = G.e;
  const bar = $('#h-st');
  bar.querySelector('i').style.width = (h.st / h.maxSt * 100) + '%';
  bar.querySelector('b').textContent = `${h.st}/${h.maxSt}`;
  bar.classList.toggle('empty', h.st <= 0);
  $('#turn').textContent = `ターン ${G.turn}`;
  $('#h-status').textContent = STATE_LABEL[h.state] || fatigueLabel(h);
  $('#e-status').textContent = e.state === 'down' ? 'ダウン' : '';

  const key = h.state !== 'normal' ? h.state : h.st <= 0 ? 'empty' : h.st / h.maxSt <= .3 ? 'tired' : 'normal';
  const pt = $('#portrait');
  if (pt.dataset.state !== key) {
    pt.dataset.state = key;
    const img = $('#portrait img'); img.hidden = false; img.src = `assets/images/videl_${key}.png`;
  }
  $('#state').textContent = STATE_LABEL[h.state] || fatigueLabel(h) || '構えている';
  $('#opening').hidden = !h.opening;
  $('#hint').textContent = G.over ? '' : G.hint;
  if (DEBUG) $('#debug').textContent = `体力 ${h.vit}/${h.maxVit} ／ 敵スタミナ ${e.st}/${e.maxSt} 敵体力 ${e.vit}/${e.maxVit} ／ 敵の予定 ${G.plan}`;

  const box = $('#actions');
  box.replaceChildren();
  for (const a of heroActions()) {
    const b = document.createElement('button');
    b.disabled = G.busy || G.over;
    const n = document.createElement('span');
    n.textContent = ACTIONS[a][0];
    const sub = document.createElement('small');
    const pct = CFG.base[a] ? `成功 ${Math.round(rate(h, a) * 100)}%` : '';
    const cost = CFG.cost[a] ? `消費 ${CFG.cost[a]}` : '消費なし';
    sub.textContent = `${[pct, cost].filter(Boolean).join(' ・ ')}\n${ACTIONS[a][1]}`;
    b.append(n, sub);
    b.onclick = () => takeTurn(a);
    box.appendChild(b);
  }
  $('#surrender').disabled = G.busy || G.over;
}

async function startBattle() {
  Voice.stop();
  newGame();
  $('#title').hidden = true; $('#result').hidden = true;
  $('#log').replaceChildren();
  $('#portrait').dataset.state = '';
  disarmSurrender();
  G.busy = true; render();
  const lines = [['nar', `闘技場。ざわめく観客の中、ビーデルの前に${CFG.enemy.name}が立ちはだかった。`]];
  const l = Voice.say('start');
  if (l) lines.push(['line', `ビーデル「${l}」`]);
  lines.push(['nar', `${CFG.enemy.name}は答えず、静かに構えをとる。`]);
  await showLines(lines);
  G.busy = false; planEnemy(); render();
}

window.addEventListener('DOMContentLoaded', () => {
  $('#start').onclick = startBattle;
  $('#retry').onclick = startBattle;
  $('#surrender').onclick = surrender;
  const vb = $('#voice-toggle');
  vb.onclick = () => { Voice.enabled = !Voice.enabled; if (!Voice.enabled) Voice.stop(); vb.textContent = Voice.enabled ? '🔊 ボイスON' : '🔇 ボイスOFF'; };
  $('#portrait img').onerror = e => { e.target.hidden = true; };
  if (DEBUG) $('#debug').hidden = false;
});
