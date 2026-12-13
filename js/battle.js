'use strict';
// Stamina-first battle prototype. Tune CFG to rebalance.
const $ = s => document.querySelector(s);
const clamp = (n,a,b) => Math.max(a,Math.min(b,n));
const pick = a => a[Math.floor(Math.random()*a.length)];
const CFG = {
  maxSt:100, cost:{attack:8,strong:17,guard:0,evade:9,grab:12,escape:5,stand:4},
  drain:{attack:12,strong:25,guard:5,grab:9,hold:13},
  recover:{guard:9,stand:4,wait:6}, failLimit:3,
  base:{attack:.88,strong:.73,guard:.90,evade:.78,grab:.66,escape:.72,stand:.85}
};
const ACTIONS={
 attack:['通常攻撃','軽い消耗・主導権を狙う'],
 strong:['強攻撃','大きな消耗・スタミナを削る'],
 guard:['ガード','防御しながら息を整える'],
 evade:['回避','成功すると主導権を奪う'],
 grab:['組み技','成功すれば相手の動きを制限'],
 escape:['脱出','組み技から抜け出す'],
 stand:['立ち上がる','ダウンから復帰する'],
 wait:['身を守る','スタミナを少し回復']
};
const Voice={
 enabled:true,last:{},audio:new Audio(),queue:[],playing:false,token:0,
 stop(){this.token++;this.queue=[];this.playing=false;this.audio.pause();this.audio.onended=null;this.audio.onerror=null;},
 next(){const f=this.queue.shift();if(!f){this.playing=false;return;}this.playing=true;const token=++this.token;const done=()=>{if(token===this.token)this.next();};this.audio.src=VOICE_DIR+encodeURIComponent(f);this.audio.onended=done;this.audio.onerror=done;this.audio.play().catch(done);},
 say(tag){const p=VOICES[tag]||[];if(!p.length)return '';const c=p.filter(x=>x!==this.last[tag]);const f=pick(c.length?c:p);this.last[tag]=f;if(this.enabled){if(this.queue.length>=5)this.queue.shift();this.queue.push(f);if(!this.playing)this.next();}return f.replace(/\\.mp3$/,'').split('_').slice(2).join('_');}
};
let G;
const fighter=(name)=>({name,st:CFG.maxSt,state:'normal',fails:0});
function reset(){G={turn:1,h:fighter('ビーデル'),e:fighter('仮面の格闘家'),lead:'h',busy:false,over:false,hint:'',plan:null};}
function available(f){return f.state==='held'?['escape','wait']:f.state==='down'?['stand','wait']:['attack','strong','guard','evade','grab'];}
function chance(f,a,lead=false){return clamp((CFG.base[a]||1)*(0.23+0.77*f.st/CFG.maxSt)+(lead?.08:0),.12,.96);}
function spend(f,n){f.st=clamp(f.st-n,0,CFG.maxSt);}
function recover(f,n){f.st=clamp(f.st+n,0,CFG.maxSt);}
function phase(f){return f.state==='down'?'down':f.state==='held'?'held':f.st<=20?'exhausted':f.st<=50?'struggle':'calm';}
const PHASE={calm:['余裕','videl_calm'],struggle:['苦戦','videl_struggle'],exhausted:['疲労困憊','videl_pinch'],held:['組み技を受けている','videl_held'],down:['ダウン','videl_down']};
function log(t,cls='nar'){const p=document.createElement('p');p.className=cls;p.textContent=t;$('#log').append(p);$('#log').scrollTop=$('#log').scrollHeight;}
function say(tag){let t=Voice.say(tag);if(t)log('ビーデル「'+t+'」','line');}
function enemyPlan(){let e=G.e,h=G.h,keys=available(e);if(e.state!=='normal')return e.st>10?keys[0]:(Math.random()<.6?keys[0]:'wait');if(h.state==='held')return pick(['attack','attack','strong','guard']);if(h.state==='down')return pick(['attack','guard','strong']);if(e.st<35)return pick(['guard','guard','attack','evade']);return pick(G.lead==='e'?['attack','attack','strong','grab','guard']:['attack','guard','evade','strong','grab']);}
const HINT={attack:'相手が間合いを詰める。',strong:'相手が力を込めて構えた。',guard:'相手が守りを固める。',evade:'相手が距離を取る。',grab:'相手が組み付く機会をうかがう。',escape:'相手が組み技から抜けようとする。',stand:'相手が立ち上がろうとする。',wait:'相手が身を守っている。'};
function plan(){G.plan=enemyPlan();G.hint=HINT[G.plan];}
function result(winner,reason){G.over=true;G.busy=false;G.result=winner==='h'?'勝利':winner==='e'?'敗北':'引き分け';log(reason);if(winner==='h')say('victory');else if(winner==='e')say('defeat');render();$('#result-title').textContent=G.result;$('#result-body').textContent=reason+' ／ '+G.turn+'ターン';$('#result').hidden=false;}
function failRecovery(f,side){if(f.st===0){f.fails++;if(f.fails>=CFG.failLimit)return side==='h'?'e':'h';}else f.fails=0;return null;}
function resolve(side,a,otherAction){
 const f=G[side],o=G[side==='h'?'e':'h'],other=side==='h'?'e':'h';
 if(!available(f).includes(a))return null;
 const rate=chance(f,a,G.lead===side);
 spend(f,CFG.cost[a]||0);
 if(side==='h'&&['attack','strong','evade'].includes(a))say(a==='attack'?'atk':a==='strong'?'strong':'evade');
 if(a==='wait'){recover(f,CFG.recover.wait);log(f.name+'は身を守り、呼吸を整えた。');return null;}
 if(a==='guard'){recover(f,CFG.recover.guard);log(f.name+'は守りを固めた。');return null;}
 if(a==='stand'||a==='escape'){
   if(Math.random()<rate){f.state='normal';f.fails=0;G.lead=side;log(f.name+(a==='stand'?'は立ち上がった！':'は組み技から抜け出した！'));return null;}
   log(f.name+(a==='stand'?'は立ち上がれなかった。':'は脱出できなかった。'));
   return failRecovery(f,side);
 }
 if(a==='evade'){log(f.name+'は回避を試みた。');return null;}
 if(Math.random()>rate){log(f.name+'の'+ACTIONS[a][0]+'は失敗した。');G.lead=other;return null;}
 if(otherAction==='evade'&&o.state==='normal'&&Math.random()<chance(o,'evade',false)){log(o.name+'は攻撃をかわした！');G.lead=other;return null;}
 if(otherAction==='guard'&&o.state==='normal'&&a!=='grab'&&Math.random()<chance(o,'guard',false)){
   spend(o,a==='strong'?10:CFG.drain.guard);log(o.name+'は攻撃を防いだ。');G.lead=a==='strong'?side:other;return null;
 }
 if(a==='grab'){
   if(o.state!=='normal'){log(f.name+'は体勢を維持した。');return null;}
   spend(o,CFG.drain.grab);o.state='held';o.fails=0;G.lead=side;log(f.name+'が組み技を決めた！');return null;
 }
 let d=CFG.drain[a];if(o.state==='held'||o.state==='down')d=Math.round(d*1.1);
 spend(o,d);log(f.name+'の'+ACTIONS[a][0]+'が決まった！ '+o.name+' スタミナ −'+d);
 if(other==='h')say(a==='strong'?'hurt_heavy':'hurt_light');
 if(o.state==='normal'&&a==='strong'&&(o.st<=25||Math.random()<.15)){o.state='down';o.fails=0;log(o.name+'は体勢を崩してダウンした。');}
 G.lead=side;return null;
}
function take(a){
 if(!G||G.busy||G.over||!available(G.h).includes(a))return;
 G.busy=true;const eAct=G.plan, before=phase(G.h), first=G.lead,second=first==='h'?'e':'h',actions={h:a,e:eAct};
 log('― ターン '+G.turn+' ―','turn');
 let winner=resolve(first,actions[first],actions[second]);
 if(!winner)winner=resolve(second,actions[second],actions[first]);
 if(winner){result(winner,(winner==='h'?G.e.name:G.h.name)+'は戦闘を続けられなくなった。');return;}
 for(const side of ['h','e']){
   const f=G[side];if(f.state==='held'&&actions[side]!=='escape'){spend(f,CFG.drain.hold);log(f.name+'は組み技から抜けられず消耗した。');}
   if(f.state==='normal')f.fails=0;
 }
 if(G.e.st<=8&&Math.random()<.22){result('h',G.e.name+'が降参した。');return;}
 if(before!==phase(G.h)&&G.h.st<=50&&G.h.st>0)say('breath');
 else if(G.h.st<=25&&G.turn%3===0)say('breath');
 G.turn++;G.busy=false;plan();render();
}
function render(){
 if(!G)return;
 for(const [id,f] of [['h',G.h],['e',G.e]]){
   const b=$('#'+id+'-st');b.querySelector('i').style.width=f.st+'%';b.querySelector('b').textContent=f.st+'/'+CFG.maxSt;
   $('#'+id+'-status').textContent=PHASE[phase(f)][0];
 }
 $('#turn').textContent='ターン '+G.turn;$('#initiative').textContent=G.lead==='h'?'主導権：ビーデル':'主導権：相手';
 $('#hint').textContent=G.hint;
 const ph=phase(G.h);$('#phase').textContent=PHASE[ph][0];
 const portrait=$('#portrait');if(portrait.dataset.phase!==ph){portrait.dataset.phase=ph;const img=$('#portrait img');img.hidden=false;img.src='assets/images/'+PHASE[ph][1]+'.png';}
 const box=$('#actions');box.replaceChildren();
 for(const a of available(G.h)){const b=document.createElement('button');b.disabled=G.over||G.busy;const n=document.createElement('span');n.textContent=ACTIONS[a][0]+' · '+(CFG.cost[a]?'消費 '+CFG.cost[a]:'消費なし');const sub=document.createElement('small');sub.textContent=ACTIONS[a][1]+(CFG.base[a]?' ／ 成功目安 '+Math.round(chance(G.h,a,G.lead==='h')*100)+'%':'');b.append(n,sub);b.onclick=()=>take(a);box.append(b);}
 $('#surrender').disabled=G.over||G.busy;
}
function start(){Voice.stop();reset();$('#title').hidden=true;$('#result').hidden=true;$('#log').replaceChildren();$('#portrait').dataset.phase='';log('闘技場で、二人の格闘家が向かい合う。');say('start');plan();render();}
window.addEventListener('DOMContentLoaded',()=>{
 $('#start').onclick=start;$('#retry').onclick=start;
 $('#surrender').onclick=()=>{if(!G||G.over||G.busy)return;if(confirm('降参して戦闘を終了しますか？'))result('e','ビーデルは自ら降参した。');};
 $('#voice-toggle').onclick=()=>{Voice.enabled=!Voice.enabled;if(!Voice.enabled)Voice.stop();$('#voice-toggle').textContent=Voice.enabled?'🔊 ボイスON':'🔇 ボイスOFF';};
 $('#portrait img').onerror=e=>{e.target.hidden=true;};
});
