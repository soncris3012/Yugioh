export const MONSTERS=[89631139,46986414,70781052,6368038,15025844,91152256,5053103,97590747,13039848,48305365,23771716,14898066];
export const SPELLS={
  84257639:'heal',11868825:'heal',20871001:'heal',38199696:'heal',47852924:'heal',58074572:'heal',
  19523799:'burn',46130346:'burn',46918794:'burn',76103675:'burn',
  66788016:'fissure',97169186:'fissure',26412047:'fissure',79759861:'fissure',
  53129443:'darkhole',
  12580477:'raigeki',69162969:'raigeki',
  18144506:'backrow',19613556:'backrow',5318639:'backrow',
  55144522:'draw2',79571449:'draw2',70368879:'draw1',
  83764718:'reborn',70828912:'reborn'
};
export const STARTER=[...MONSTERS.flatMap((id,i)=>Array(i<4?2:3).fill(id)),...[84257639,19523799,66788016,53129443].flatMap(id=>[id,id])];
const UR_IDS=new Set([89631139,46986414,74677422,6368038,53129443,12580477,83764718,55144522,10000000,10000010,10000020]);
const SR_IDS=new Set([70781052,66788016,14898066,97590747,23771716,18144506,5318639]);
const R_IDS=new Set([84257639,19523799,15025844,5053103,91152256,48305365,13039848]);
export const isExtraMonster=c=>Boolean(c?.type&&/Fusion|Synchro|XYZ|Xyz|Link/i.test(c.type));
export const isMainMonster=c=>Boolean(c?.type&&(c.type.includes('Monster')||c.type==='Normal Monster')&&!isExtraMonster(c));
export const isSpellOrTrap=c=>Boolean(c?.type&&(c.type.includes('Spell')||c.type.includes('Trap')));

export function resolveSpellEffect(c){
  if(!c)return null;
  if(SPELLS[c.id])return SPELLS[c.id];
  if(!isSpellOrTrap(c))return null;
  if(c.type.includes('Field'))return 'field';
  const d=(c.desc||'').toLowerCase();
  if(/destroy all monsters your opponent controls/.test(d))return 'raigeki';
  if(/destroy all monsters on the field/.test(d))return 'darkhole';
  if(/destroy .*spell|trap/.test(d))return 'backrow';
  if(/destroy .*monster/.test(d))return 'fissure';
  if(/special summon .*graveyard/.test(d))return 'reborn';
  if(/draw 2 cards/.test(d))return 'draw2';
  if(/draw 1 card|add 1 .* from your deck to your hand/.test(d))return 'draw1';
  if(/inflict \d+ damage/.test(d))return 'burn';
  if(/gain \d+ lp/.test(d))return 'heal';
  return 'tactical';
}

export function cardRarity(c){
  if(!c)return 'N';
  if(c.rarity&&['UR','SR','R','N'].includes(c.rarity))return c.rarity;
  if(UR_IDS.has(c.id))return 'UR';
  if(SR_IDS.has(c.id))return 'SR';
  if(R_IDS.has(c.id))return 'R';
  if(c.type&&c.type!=='Normal Monster'&&c.type!=='Monster / Normal'){
    if(isExtraMonster(c)||/Ritual/.test(c.type))return 'UR';
    if(/Effect/.test(c.type)&&((c.level??0)>=7||(c.atk??0)>=2500))return 'UR';
    if(/Spell|Trap/.test(c.type))return 'R';
    if((c.level??0)>=5||(c.atk??0)>=1800)return 'SR';
    return 'R';
  }
  if((c.level??0)>=7||(c.atk??0)>=2500||(c.def??0)>=2500)return 'UR';
  if((c.level??0)>=5||(c.atk??0)>=1800)return 'SR';
  if((c.level??0)===4||(c.atk??0)>=1400||(c.def??0)>=1500)return 'R';
  return 'N';
}
const need=(ok,msg)=>{if(!ok)throw Error(msg)};

export function validateDeck(deck,cards){
  const errors=[];
  if(!Array.isArray(deck)||deck.length<40||deck.length>60)return ['Main Deck phải có từ 40 đến 60 lá.'];
  const counts={};
  for(const id of deck){
    counts[id]=(counts[id]||0)+1;
    const c=cards[id];
    if(!c)errors.push(`Không tìm thấy lá #${id}.`);
    else if(isExtraMonster(c))errors.push(`${c.name} thuộc Extra Deck, không thể đặt trong Main Deck.`);
    else if(!isMainMonster(c)&&!isSpellOrTrap(c))errors.push(`${c.name}: loại bài chưa được hỗ trợ.`);
  }
  if(Object.values(counts).some(n=>n>3))errors.push('Mỗi lá tối đa 3 bản.');
  return [...new Set(errors)];
}

export function validateFullDeck(full,cards){
  const main=full?.main||[],extra=full?.extra||[],side=full?.side||[];
  const errors=[...validateDeck(main,cards)];
  if(extra.length>15)errors.push('Extra Deck tối đa 15 lá.');
  if(side.length>15)errors.push('Side Deck tối đa 15 lá.');
  const counts={};
  for(const id of [...main,...extra,...side])counts[id]=(counts[id]||0)+1;
  if(Object.values(counts).some(n=>n>3))errors.push('Mỗi lá tối đa 3 bản trên toàn bộ Main + Extra + Side Deck.');
  return [...new Set(errors)];
}

/** Normalize and validate an incoming deck payload, falling back to the 40-card starter deck. */
export function sanitizeDeckPayload(deckPayload, cards) {
  const fallback = { name: 'Khởi đầu', main: [...STARTER], extra: [], side: [] };
  if (!deckPayload || !Array.isArray(deckPayload.main)) return fallback;
  const candidate = {
    name: String(deckPayload.name || deckPayload.deck_name || 'Bộ bài').trim().slice(0, 45) || 'Bộ bài',
    main: deckPayload.main.map(Number).filter(Boolean),
    extra: Array.isArray(deckPayload.extra) ? deckPayload.extra.map(Number).filter(Boolean) : [],
    side: Array.isArray(deckPayload.side) ? deckPayload.side.map(Number).filter(Boolean) : []
  };
  if (!cards) return candidate.main.length >= 40 ? candidate : fallback;
  return validateFullDeck(candidate, cards).length === 0 ? candidate : fallback;
}

export function createDuel(cards,decks=[STARTER,STARTER],random=Math.random,extraDecks=[[],[]],firstPlayer=0){
  let uid=0;
  const shuffled=d=>{
    const a=d.map(id=>({id,uid:++uid}));
    for(let i=a.length-1;i>0;i--){
      const j=Math.floor(random()*(i+1));
      [a[i],a[j]]=[a[j],a[i]];
    }
    return a;
  };
  for(const d of decks)need(!validateDeck(d,cards).length,validateDeck(d,cards).join(' '));
  const starter=firstPlayer===1?1:0;
  const s={
    cards,
    turn:1,
    active:starter,
    phase:'main1',
    winner:null,
    emz:[null,null],
    log:[],
    players:decks.map((d,idx)=>({
      lp:8000,
      deck:shuffled(d),
      extra:(extraDecks[idx]||[]).map(id=>({id,uid:++uid})),
      hand:[],
      field:Array(5).fill(null),
      stz:Array(5).fill(null),
      fieldSpell:null,
      grave:[],
      banish:[],
      normalUsed:false
    }))
  };
  draw(s,0,5);
  draw(s,1,5);
  note(s,starter===0?'Trận đấu bắt đầu · Bạn đi trước.':'Trận đấu bắt đầu · Đối thủ đi trước.');
  return s;
}

const note=(s,t)=>s.log.push(t);
const label=p=>p===0?'Bạn':'CPU';

function draw(s,p,n=1){
  for(let i=0;i<n;i++){
    if(!s.players[p].deck.length){
      s.winner=1-p;
      note(s,`${label(p)} hết bài để rút.`);
      return;
    }
    s.players[p].hand.push(s.players[p].deck.pop());
  }
}

function grave(s,p,index){
  const c=s.players[p].field[index];
  if(c){
    s.players[p].grave.push({id:c.id,uid:c.uid});
    s.players[p].field[index]=null;
  }
}

function finish(s){
  const a=s.players[0].lp<=0,b=s.players[1].lp<=0;
  if(a&&b)s.winner='draw';
  else if(a)s.winner=1;
  else if(b)s.winner=0;
}

function startTurn(s){
  s.active=1-s.active;
  s.turn++;
  s.phase='draw';
  const p=s.players[s.active];
  p.normalUsed=false;
  p.field.forEach(c=>{if(c)c.attacked=false});
  draw(s,s.active);
  note(s,`Lượt ${s.turn} · ${label(s.active)}`);
  s.phase='main1';
}

export function act(s,p,action){
  need(s.winner===null,'Trận đấu đã kết thúc.');
  if(action.type==='surrender'){
    s.winner=1-p;
    note(s,`${label(p)} đã đầu hàng.`);
    return s;
  }
  need(s.active===p,'Chưa đến lượt của bạn.');
  const me=s.players[p],foe=s.players[1-p],main=['main1','main2'].includes(s.phase);

  switch(action.type){
    case 'summon':{
      need(main,'Chỉ triệu hồi trong Main Phase.');
      need(!me.normalUsed,'Đã dùng lượt triệu hồi thường / đặt quái.');
      const index=me.hand.findIndex(c=>c.uid===action.uid),unit=me.hand[index],c=s.cards[unit?.id];
      need(isMainMonster(c),'Hãy chọn một quái thú Main Deck.');
      const lv=c.level||4,tributes=[...new Set(action.tributes||[])],cost=lv>=7?2:lv>=5?1:0;
      need(tributes.length===cost&&tributes.every(i=>Number.isInteger(i)&&me.field[i]),`Cần chọn đúng ${cost} quái thú làm vật hiến tế.`);
      need(me.field.includes(null)||tributes.length>0,'Sân quái thú đã đầy.');
      tributes.forEach(i=>grave(s,p,i));
      const slot=me.field.indexOf(null);
      me.hand.splice(index,1);
      me.field[slot]={...unit,position:action.set?'set':'attack',placedTurn:s.turn,changedTurn:s.turn,attacked:false};
      me.normalUsed=true;
      note(s,action.set?`${label(p)} đặt úp một quái thú.`:`${label(p)} triệu hồi ${c.name}${cost?` (${cost} hiến tế)`:''}.`);
      break;
    }

    case 'position':{
      need(main,'Chỉ đổi thế trong Main Phase.');
      const u=me.field[action.slot];
      need(u,'Ô này không có quái thú.');
      need(u.placedTurn!==s.turn&&u.changedTurn!==s.turn&&!u.attacked,'Không thể đổi thế trong lượt triệu hồi, sau tấn công hoặc sau khi đã đổi thế.');
      u.position=u.position==='attack'?'defense':'attack';
      u.changedTurn=s.turn;
      note(s,`${label(p)} đổi ${s.cards[u.id].name} sang ${u.position==='attack'?'tấn công':'phòng thủ'}.`);
      break;
    }

    case 'set_spell':{
      need(main,'Chỉ đặt úp Phép / Bẫy trong Main Phase.');
      const i=me.hand.findIndex(c=>c.uid===action.uid),u=me.hand[i];
      need(u&&resolveSpellEffect(s.cards[u.id]),'Lá bài này không phải Phép / Bẫy.');
      const slot=action.slot!=null?action.slot:me.stz.indexOf(null);
      need(slot>=0&&slot<5&&!me.stz[slot],'Hàng Phép & Bẫy (STZ) đã đầy.');
      me.hand.splice(i,1);
      me.stz[slot]={...u,faceDown:true,setTurn:s.turn};
      note(s,`${label(p)} úp 1 lá bài vào STZ ${slot+1}.`);
      break;
    }

    case 'spell':{
      need(main,'Phép / Bẫy chỉ kích hoạt trong Main Phase.');
      let u=null,fromStz=false,stzSlot=-1,handIdx=-1;
      if(Number.isInteger(action.stzSlot)){
        stzSlot=action.stzSlot;
        u=me.stz[stzSlot];
        fromStz=true;
      }else{
        handIdx=me.hand.findIndex(c=>c.uid===action.uid);
        u=me.hand[handIdx];
      }
      const effect=resolveSpellEffect(s.cards[u?.id]);
      need(effect,'Lá bài này không phải Phép / Bẫy hỗ trợ.');
      if(!fromStz&&effect!=='field')need(me.stz.includes(null),'Hàng Phép & Bẫy (STZ) đã đầy.');
      if(effect==='fissure')need(foe.field.some(c=>c&&c.position!=='set'),'Cần đối thủ có quái thú ngửa.');
      if(effect==='darkhole')need(me.field.some(Boolean)||foe.field.some(Boolean),'Cần ít nhất một quái thú trên sân.');
      if(effect==='raigeki')need(foe.field.some(Boolean),'Đối thủ không có quái thú để tiêu diệt.');
      if(effect==='backrow')need(foe.stz.some(Boolean),'Đối thủ không có bài ở hàng Phép & Bẫy.');
      if(effect==='reborn'){
        need(me.field.includes(null),'Sân quái thú đã đầy.');
        need(me.grave.some(g=>isMainMonster(s.cards[g.id])),'Mộ chưa có quái thú Main Deck để hồi sinh.');
      }
      if(fromStz)me.stz[stzSlot]=null;
      else me.hand.splice(handIdx,1);
      if(effect==='field'){
        if(me.fieldSpell)me.grave.push(me.fieldSpell);
        me.fieldSpell={id:u.id,uid:u.uid};
        me.lp+=400;
      }else{
        me.grave.push({id:u.id,uid:u.uid});
      }
      if(effect==='heal')me.lp+=1000;
      if(effect==='burn')foe.lp=Math.max(0,foe.lp-800);
      if(effect==='tactical'){me.lp+=400;foe.lp=Math.max(0,foe.lp-400);}
      if(effect==='draw1')draw(s,p,1);
      if(effect==='draw2')draw(s,p,2);
      if(effect==='raigeki'){for(let j=0;j<5;j++)grave(s,1-p,j);}
      if(effect==='backrow'){for(let j=0;j<5;j++)if(foe.stz[j]){foe.grave.push({id:foe.stz[j].id,uid:foe.stz[j].uid});foe.stz[j]=null;}}
      if(effect==='reborn'){
        const idx=me.grave.reduce((best,g,idx2)=>isMainMonster(s.cards[g.id])&&(best<0||(s.cards[g.id].atk??0)>(s.cards[me.grave[best].id].atk??0))?idx2:best,-1);
        const [revived]=me.grave.splice(idx,1);
        const slot=me.field.indexOf(null);
        me.field[slot]={...revived,position:'attack',placedTurn:s.turn,changedTurn:s.turn,attacked:false};
      }
      if(effect==='darkhole'){for(let j=0;j<5;j++){grave(s,p,j);grave(s,1-p,j);}}
      if(effect==='fissure'){
        const list=foe.field.map((c,j)=>c&&c.position!=='set'?{j,atk:s.cards[c.id].atk??0}:null).filter(Boolean).sort((a,b)=>a.atk-b.atk);
        const tied=list.filter(c=>c.atk===list[0].atk);
        need(tied.length>0,'Không có mục tiêu.');
        const chosen=tied.find(c=>c.j===action.target)||tied[0];
        grave(s,1-p,chosen.j);
      }
      note(s,`${label(p)} kích hoạt ${s.cards[u.id].name}.`);
      finish(s);
      break;
    }

    case 'phase':{
      const target=action.phase;
      if(target==='battle'){
        need(s.phase==='main1'&&s.turn!==1,'Không thể vào Battle Phase lúc này.');
        s.phase='battle';
      }else if(target==='main2'){
        need(s.phase==='battle','Main Phase 2 diễn ra sau Battle Phase.');
        s.phase='main2';
      }else if(target==='end'){
        need(['main1','main2','battle'].includes(s.phase),'Không thể kết thúc lúc này.');
        s.phase='end';
        if(me.hand.length>6)note(s,`Bỏ ${me.hand.length-6} lá xuống mộ.`);
        else startTurn(s);
      }else need(false,'Phase không hợp lệ.');
      break;
    }

    case 'discard':{
      need(s.phase==='end'&&me.hand.length>6,'Không cần bỏ bài.');
      const i=me.hand.findIndex(c=>c.uid===action.uid);
      need(i>=0,'Lá không còn trên tay.');
      const [u]=me.hand.splice(i,1);
      me.grave.push(u);
      note(s,`${label(p)} bỏ ${s.cards[u.id].name} ở End Phase.`);
      if(me.hand.length<=6)startTurn(s);
      break;
    }

    case 'attack':{
      need(s.phase==='battle'&&s.turn!==1,'Chỉ tấn công trong Battle Phase.');
      const a=me.field[action.from];
      need(a&&a.position==='attack'&&!a.attacked,'Quái thú này không thể tấn công.');
      const atk=s.cards[a.id].atk??0;
      if(action.to==null){
        need(!foe.field.some(Boolean),'Đối thủ còn quái thú.');
        a.attacked=true;
        foe.lp=Math.max(0,foe.lp-atk);
        note(s,`${s.cards[a.id].name} tấn công trực tiếp: -${atk} LP.`);
      }else{
        const d=foe.field[action.to];
        need(d,'Mục tiêu không còn trên sân.');
        a.attacked=true;
        if(d.position==='set')d.position='defense';
        const attacking=d.position==='attack',power=attacking?(s.cards[d.id].atk??0):(s.cards[d.id].def??0),diff=atk-power;
        note(s,`${s.cards[a.id].name} (${atk}) đấu ${s.cards[d.id].name} (${power}, ${attacking?'ATK':'DEF'}).`);
        if(diff>0){
          grave(s,1-p,action.to);
          if(attacking)foe.lp=Math.max(0,foe.lp-diff);
        }else if(diff<0){
          me.lp=Math.max(0,me.lp+diff);
          if(attacking)grave(s,p,action.from);
        }else if(attacking){
          if(atk!==0){grave(s,p,action.from);grave(s,1-p,action.to);}
        }
      }
      finish(s);
      break;
    }

    default:
      need(false,'Hành động không hợp lệ.');
  }
  return s;
}

export function cpuStep(s){
  if(s.winner!==null||s.active!==1)return false;
  const p=s.players[1],e=s.players[0];
  if(s.phase==='main1'){
    const spell=p.hand.find(u=>{
      const ef=resolveSpellEffect(s.cards[u.id]);
      if(!ef)return false;
      if(ef==='burn'||ef==='tactical')return true;
      if(ef==='heal')return p.lp<8000;
      if(ef==='fissure')return e.field.some(c=>c&&c.position!=='set');
      if(ef==='raigeki')return e.field.some(Boolean);
      if(ef==='backrow')return e.stz.some(Boolean);
      if(ef==='reborn')return p.field.includes(null)&&p.grave.some(g=>isMainMonster(s.cards[g.id]));
      if(ef==='draw1'||ef==='draw2')return p.deck.length>=2&&p.hand.length<=5;
      if(ef==='field')return !p.fieldSpell;
      if(ef==='darkhole')return e.field.filter(Boolean).length>p.field.filter(Boolean).length+1;
      return false;
    });
    if(spell&&(resolveSpellEffect(s.cards[spell.id])==='field'||p.stz.includes(null))){act(s,1,{type:'spell',uid:spell.uid});return true;}
    if(!p.normalUsed){
      const options=p.hand.filter(u=>isMainMonster(s.cards[u.id])).sort((a,b)=>(s.cards[b.id].atk??0)-(s.cards[a.id].atk??0));
      for(const u of options){
        const c=s.cards[u.id],lv=c.level||4,atk=c.atk??0,def=c.def??0,cost=lv>=7?2:lv>=5?1:0,tributes=p.field.map((v,i)=>v?i:null).filter(i=>i!==null).sort((a,b)=>(s.cards[p.field[a].id].atk??0)-(s.cards[p.field[b].id].atk??0)).slice(0,cost);
        if(tributes.length!==cost||(!cost&&!p.field.includes(null)))continue;
        if(cost&&tributes.reduce((sum,i)=>sum+(s.cards[p.field[i].id].atk??0),0)>atk)continue;
        const strongest=Math.max(0,...e.field.filter(Boolean).map(c=>s.cards[c.id].atk??0));
        act(s,1,{type:'summon',uid:u.uid,tributes,set:def>atk&&atk<strongest});
        return true;
      }
    }
    for(let i=0;i<5;i++){
      const u=p.field[i];
      if(u&&u.position!=='attack'&&u.placedTurn!==s.turn&&u.changedTurn!==s.turn&&(s.cards[u.id].atk??0)>=Math.max(0,...e.field.filter(Boolean).map(c=>c.position==='attack'?(s.cards[c.id].atk??0):(s.cards[c.id].def??0)))){
        act(s,1,{type:'position',slot:i});
        return true;
      }
    }
    act(s,1,{type:'phase',phase:'battle'});
    return true;
  }
  if(s.phase==='battle'){
    for(let i=0;i<5;i++){
      const u=p.field[i];
      if(!u||u.position!=='attack'||u.attacked)continue;
      const targets=e.field.map((v,j)=>v?j:null).filter(j=>j!==null);
      if(!targets.length){act(s,1,{type:'attack',from:i,to:null});return true;}
      const viable=targets.filter(j=>e.field[j].position==='set'||(s.cards[u.id].atk??0)>=(e.field[j].position==='attack'?(s.cards[e.field[j].id].atk??0):(s.cards[e.field[j].id].def??0)));
      if(viable.length){act(s,1,{type:'attack',from:i,to:viable[0]});return true;}
    }
    act(s,1,{type:'phase',phase:'end'});
    return true;
  }
  if(s.phase==='end'){
    act(s,1,{type:'discard',uid:p.hand[0].uid});
    return true;
  }
  return false;
}
