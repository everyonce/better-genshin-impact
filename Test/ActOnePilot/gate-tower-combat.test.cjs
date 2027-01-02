const test=require('node:test');
const assert=require('node:assert/strict');
const tower=require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/gate-tower-combat.js');
const native=require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/act-two-native-combat.js');
const [distant,approach,first,measured]=require('./fixtures/r77-gate-watchtower.json');
const [kaeyaAtGate,switching,amber1,amber2,amber3]=require('./fixtures/r77-gate-amber-switch.json');
const [atGate,shotBefore,flash,damaged,settling]=require('./fixtures/r77-gate-ranged-impact.json');
const [missStart,missBefore,missAfter]=require('./fixtures/r77-gate-missed-shot.json');
const mission=require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/mission.js');
const original=o=>o.ocr.some(r=>r.x>1600&&r.y>1020&&r.text.includes('693306810'));
const ctx=o=>({now:()=>o.timestamp,session:o.session,original});

const guards=require('./fixtures/gate-guards-joining.json');
const campAccount=o=>o.ocr.some(r=>r.text.includes('600000000'));
const camp=o=>({...ctx(o),original:campAccount,aimed:true});

test('guards approaching from the camp have to reach Kaeya before he can fight them',()=>{
 const ready=guards.filter(o=>tower.closeTargets(o,camp(o),'Kaeya').length);
 assert.deepEqual(ready.map(o=>o.frameId),[52,53]);
 const [first,next]=ready;
 assert.equal(tower.repeatedMelee(first,next,camp(next)).length,2);
 const reject=edit=>{
  const frame=JSON.parse(JSON.stringify(next));edit(frame);
  assert.deepEqual(tower.repeatedMelee(first,frame,camp(next)),[]);
 };
 reject(f=>f.session='other');
 reject(f=>f.hud.health.current=1000);
 reject(f=>f.map.cameraAngle=270);
 reject(f=>f.map.x+=10);
 reject(f=>f.hud.captureStamp=first.hud.captureStamp);
 reject(f=>f.hud.enemyBarDiagnostic.overloaded=true);
 reject(f=>f.hud.enemyBars.find(b=>b.y<360).x+=100);
 reject(f=>f.hud.enemyBars.filter(b=>b.y>=360).forEach(b=>b.x=200));
});

// Replay through the first proposed sword input. After a switch to Kaeya,
// use only frames captured after the real switch (frame 50 onwards).
async function approachGuards(firstFrame,frames=guards,meleeFirst=false){
 let cursor=frames.findIndex(f=>f.frameId===firstFrame);
 const initial=frames[cursor],inputs=[];
 let time=initial.timestamp;
 const api={...camp(initial),now:()=>time,sleep:ms=>time+=ms,checkStop(){},
  deadline:time+35000,encounterDeadline:time+35000,actionId:i=>'rotation:'+i,
  observe(){
   const next=frames[++cursor];
   if(!next)throw Error('End of recording');
   time=Math.max(time,next.timestamp);
   return next;
  },
  key(key,o){
   inputs.push([key,o.frameId]);
   if(key==='VK_3')cursor=Math.max(cursor,frames.findIndex(f=>f.frameId===49));
  },
  run(o,index){
   inputs.push(['sword',o.frameId,index]);
   if(meleeFirst&&index===0)return {nativeReturned:true};
   throw Error('End of recording');
  }
 };
 const close=o=>tower.closeTargets(o,api,'Kaeya'),candidate=o=>tower.candidate(o,api);
 Object.assign(api,{
  shootAfterMelee:meleeFirst,fieldReady:o=>candidate(o)||close(o).length,
  eligible:o=>candidate(o)||close(o).length||native.encounter(o,time,api.session,api.original,false,true),
  closeTargets:close,needsRepeat:tower.needsRepeat,repeatedMelee:(a,b)=>tower.repeatedMelee(a,b,api),
  emptyField:o=>native.emptyField(o,time,api.session,api.original),
  towerCandidate:candidate,runTower:(o,i)=>tower.run(o,i,api)
 });
 return {receipt:await native.fieldSequence(initial,api),inputs};
}

test('a guard joins while Amber is being selected',async()=>{
 const {receipt,inputs}=await approachGuards(43);
 assert.deepEqual(inputs,[['VK_2',44],['VK_3',46],['sword',53,0]]);
 assert.deepEqual(receipt.guardHandoff,{towerFrameId:44,rushFrameId:45,restoredFrameId:52});
 assert.equal(receipt.towerResult,null);
 assert.equal(receipt.turns[0].closeWitnessFrameId,52);
});

test('three guards rush Amber and the game stops drawing the archer’s bar',async()=>{
 // Positions and bar sizes from the first fight after the reboot. The
 // third club wielder is still at the left edge of the view.
 const bars=[
  {x:684,y:464,width:64,height:5,rectangularity:.98},
  {x:835,y:492,width:78,height:6,rectangularity:.89}
 ];
 const third={x:321,y:419,width:72,height:4,rectangularity:.98};
 async function rush(extra){
  const frames=structuredClone(guards);
  for(const f of frames){
   if(f.frameId<45||f.frameId>49)continue;
   const h=f.hud,raw=[...bars,third,...extra];
   h.enemyBars=bars;
   Object.assign(h.enemyBarDiagnostic,{fieldCandidates:raw,solidCores:[]});
   Object.assign(h.enemyBarObservation,{candidateCount:raw.length,acceptedCount:2});
  }
  return approachGuards(43,frames);
 }

 const {receipt,inputs}=await rush([]);
 assert.deepEqual(inputs,[['VK_2',44],['VK_3',46],['sword',53,0]]);
 assert.equal(receipt.guardHandoff.rushFrameId,45);

 // Still put the bow away if there could be a fourth attacker. Don't
 // let Kaeya start melee until the scene is understood.
 const fourth=await rush([{...third,x:110}]);
 assert(!fourth.receipt.guardHandoff);
 assert(!fourth.inputs.some(([key])=>key==='sword'));
});

test('when another guard rushes in after melee, Kaeya takes the unused bow turn',async()=>{
 // Add one close guard immediately before the recorded rush.
 const initial=structuredClone(guards.find(f=>f.frameId===43));
 initial.frameId=42;initial.timestamp-=650;
 for(const stamp of [initial.hud.captureStamp,initial.hud.enemyBarObservation]){
  stamp.frameId=42;stamp.capturedAt-=650;
 }
 const bar={x:550,y:480,width:100,height:10,rectangularity:1};
 initial.hud.enemyBars=[bar];initial.hud.enemyBarDiagnostic.fieldCandidates=[bar];
 Object.assign(initial.hud.enemyBarObservation,{state:'threat',acceptedCount:1,candidateCount:1});
 const {receipt,inputs}=await approachGuards(42,[initial,...guards.filter(f=>f.frameId>=43)],true);

 assert.deepEqual(inputs,[['sword',42,0],['VK_2',44],['VK_3',46],['sword',53,1]]);
 assert.equal(receipt.towerResult,null);
 assert.equal(receipt.turns[1].closeWitnessFrameId,52);
});

test('resuming beside the guards requires a new observation',async()=>{
 const {inputs}=await approachGuards(52);
 assert.deepEqual(inputs,[['sword',53,0]]);
 const stale=JSON.parse(JSON.stringify(guards));
 stale.at(-1).hud.captureStamp.capturedAt=stale.at(-2).hud.captureStamp.capturedAt;
 const rejected=await approachGuards(52,stale);
 assert.deepEqual(rejected.inputs,[]);
});

test('a level-one label crossing the quest crop requires an isolated camp threat',()=>{
 const {campLevelLabel}=require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/bgi.js');
 const row={text:'Lv.1',x:186,y:248,width:40,height:20};
 const position={map:'Teyvat',x:-1179.07,y:2192.74},scan={state:'threat',acceptedCount:1};
 assert.equal(campLevelLabel([row],position,scan),true);
 const flash={version:1,kind:'normal-ground-enemy-observation-v1',state:'ambiguous',
  reason:'unanchored_bar_shaped_components',candidateCount:1,acceptedCount:0};
 const raw={x:462,y:464.5},arrow={...raw,kind:'single-hostile-direction-arrow',side:'left'};
 assert.equal(campLevelLabel([row],position,flash,arrow,[raw]),true);
 for(const candidates of [[],[raw,raw],[{...raw,x:461}]])
  assert.equal(campLevelLabel([row],position,flash,arrow,candidates),false);
 assert.equal(campLevelLabel([row],position,flash,null,[raw]),false);
 for(const rows of [[],[row,row],[{...row,text:'Talk to Katheryne'}],[{...row,text:'Lv.10'}],[{...row,height:60}]])
  assert.equal(campLevelLabel(rows,position,scan),false);
 assert.equal(campLevelLabel([row],position,{state:'unavailable'}),false);
 assert.equal(campLevelLabel([row],{...position,x:-1300},scan),false);
});
test('a camera turn that reveals a nearby club ends the approach before another input',async()=>{
 const next={...approach,frameId:approach.frameId+1};
 let turns=0;
 const api={now:()=>0,eligible:()=>true,checkStop(){},sleep:async()=>{},pack:true,
  cameraDelta:()=>-138,turn:async()=>assert.equal(++turns,1),observe:async()=>next,
  closeTargets:o=>o===next?[{x:745.5,y:324.5,width:85,height:7}]:[]};
 assert.equal(await native.approachFieldTarget(approach,api),next);
 assert.equal(turns,1);
});

test('real gate frames retain one high tower bar; the ordinary melee filter stays unchanged',()=>{
 assert.equal(tower.candidate(distant,ctx(distant)),false);
 assert.equal(tower.candidate(approach,ctx(approach)),false);assert.ok(native.targets(approach).length);
 for(const o of [first,measured])assert.equal(tower.candidate(o,ctx(o)),true);
 assert.equal(native.targets(measured).length,0);assert.equal(tower.scan(measured,'threat',1),true);
 const req={step:'actTwoFieldCombat',entryScene:'world',session:measured.session,expectedFrameId:103,
  expectedUid:'693306810',createdAt:measured.hud.captureStamp.capturedAt-1};
 assert.equal(native.worldEntry(measured,req,measured.timestamp,original),false);
 assert.equal(native.worldEntry(measured,req,measured.timestamp,original,o=>tower.candidate(o,ctx(o))),true);
});
test('stale, unidentified, ungrounded, weak or wrongly faced parties cannot enter',()=>{
 for(const edit of [o=>o.hud.health.current=2700,o=>o.hud.groundControls=false,o=>o.hud.climbing=true,
  o=>o.ocr=o.ocr.filter(r=>r.text!=='Amber'),o=>o.ocr=o.ocr.filter(r=>!r.text.includes('693306810')),
  o=>o.hud.enemyBars.push({...o.hud.enemyBars[0]}),o=>o.map.cameraAngle=110,o=>o.map.x+=10,
  o=>o.hud.captureStamp.capturedAt-=3000]){
  const o=structuredClone(measured);edit(o);assert.equal(tower.candidate(o,ctx(o)),false);
 }
});
// Only the pre-switch Kaeya frames are recorded game data. Simulate post-switch state transitions
// to test the software contract without invoking BetterGI, the game or any actual keyboard/device.
test('locate the archer after Kaeya finishes melee beside the firing lane',()=>{
 const v=structuredClone(measured),api={...ctx(v),aimed:true};
 Object.assign(v.map,{x:-1179.98,y:2202.65,cameraAngle:327});
 const b={x:717,y:169,width:66,height:4,rectangularity:.982};
 v.hud.enemyBars=[b];
 assert(tower.candidate(v,api));
 b.x-=75;assert(!tower.candidate(v,api));
 b.x+=75;b.y=490;assert(!tower.candidate(v,api));
 b.y=169;v.map.x+=2;assert(!tower.candidate(v,api));
});

test('read a missing active name from this camp image alone',()=>{
 const f=structuredClone(measured),crop={text:'Kaeya',x:41,y:21,width:215,height:104};
 f.ocr=f.ocr.filter(r=>r.text!=='Kaeya');
 assert(!tower.party(f,'Kaeya'));
 const rows=tower.campPartyRows(f,(...rect)=>{
  assert.deepEqual(rect,[1652,436,83,42]);return [crop];
 });
 assert.equal(rows.at(-1).source,'party-name-crop');
 assert(tower.party({...f,ocr:rows},'Kaeya'));
 for(const y of [1,4,6]){
  const clipped=tower.campPartyRows(f,()=>[{text:'Kaeya',x:37,y,width:212,height:126-y}]);
  assert(tower.party({...f,ocr:clipped},'Kaeya'));
 }
 for(const read of [[],[{...crop,y:-5}],[crop,crop],[{...crop,text:'Kaeys'}],[{...crop,x:200}]])
  assert.equal(tower.campPartyRows(f,()=>read),f.ocr);
 for(const v of [{...f,ocr:rows},{...f,map:{...f.map,x:-915}},
                 {...f,hud:{...f.hud,enemyBars:[]}},{...f,hud:{...f.hud,health:{max:1809}}}])
  assert.equal(tower.campPartyRows(v,()=>assert.fail('Unexpected OCR')),v.ocr);
});
test('recenter the wide post-melee view before selecting Amber',async()=>{
 for(const view of [
  // The first two sightings in each pair are from the game. The third
  // position assumes a successful turn. Stop when she takes out her bow.
  {p:[-1179.69,2204,335], width:66,height:4, x:[700,703.5,856]},
  {p:[-1183.48,2203.52,334.5], width:69,height:5, x:[528.5,528.5,683]}
 ])await tryTurn(view);
});
async function tryTurn({p:[px,py,cameraAngle],width,height,x}){
 function side(n,barX){
  const f=next(n,'Kaeya');
  Object.assign(f.map,{x:px,y:py,cameraAngle});
  Object.assign(f.hud.enemyBars[0],{x:barX,y:189,width,height,rectangularity:.97});
  return f;
 }
 for(const issue of [null,'angle','health','motion','sidestep','other target']){
  const [start,repeat,centered]=x.map((bar,i)=>side(83+i,bar));
  centered.map.cameraAngle-=14;
  if(issue==='angle')centered.map.cameraAngle+=12;
  if(issue==='health')centered.hud.health.current=1;
  if(issue==='motion')centered.hud.enemyBars[0].x=x[0]-35;
  if(issue==='sidestep')centered.map.x-=2;
  if(issue==='other target')centered.hud.enemyBars[0].y+=50;
  let events=[],current=start,frames=[repeat,centered];
  await tower.run(start,0,{...ctx(start),aimed:true,now:()=>current.timestamp,deadline:current.timestamp+30000,
   checkStop(){},sleep:async()=>{},observe:async()=>current=frames.shift(),
   turn:async(error,frame)=>events.push([frame.frameId,mission.navigationTurnPixels(error)]),
   key:k=>{events.push(k);throw Error('Reached selection');},fire:()=>events.push('shot')});
  const camera=[[84,mission.navigationTurnPixels(14)]];
  assert.deepEqual(events,issue?camera:[...camera,'VK_2']);
 }
}
test('confirm a nearby enemy twice as the camera settles after a swing',async()=>{
 // Real poses and bars from frames 48–50. Kaeya stayed still while the camera turned.
 function ground(n,x,angle){
  const o=next(n,'Kaeya');
  Object.assign(o.map,{x:-1175.9,y:2200.1,cameraAngle:angle});
  Object.assign(o.hud.enemyBars[0],{x,y:431,width:175,height:11,rectangularity:.97});
  return o;
 }
 for(const issue of [null,'no swing','other target','movement','no time','new session','health']){
  let anchor=ground(48,0,12),a=ground(49,378.5,19.5),b=ground(50,398,19.5);
  anchor.hud.enemyBars=[];anchor.hud.enemyBarObservation.state='ambiguous';
  if(issue==='other target')b.hud.enemyBars[0].x=520;
  if(issue==='movement')a.map.y+=.7;
  if(issue==='new session')b.session='foreign';
  if(issue==='health')a.hud.health.current=1;
  let frames=[a,b],current=anchor,deadline=a.timestamp+(issue==='no time'?149:10000);
  const api={pack:true,now:()=>current.timestamp,deadline,encounterDeadline:deadline,
   checkStop(){},sleep:async()=>{},reacquisition:{remaining:2,frames:[]},
   emptyField:o=>native.emptyField(o,api.now(),o.session,original),
   eligible:o=>api.closeTargets(o).length>0,observe:async()=>current=frames.shift(),
   closeTargets:o=>tower.closeTargets(o,{session:anchor.session,now:api.now,original},'Kaeya')};
  const result=native.reacquireFieldTarget(anchor,api,issue!=='no swing');
  if(issue)await assert.rejects(result,/Stationary|stable melee|No time/);
  else{
   assert.equal(await result,b);
   assert.equal(api.reacquisition.frames.at(-1).confirmedAfterSwing,true);
  }
 }
});
function next(n,avatar){
 const o=structuredClone(measured),delta=(n-measured.frameId)*650;
 o.frameId=n;o.timestamp+=delta;o.hud.captureStamp.frameId=n;o.hud.captureStamp.capturedAt+=delta;
 o.hud.enemyBarObservation.frameId=n;o.hud.enemyBarObservation.capturedAt+=delta;
 if(avatar==='Amber'){
  o.ocr=o.ocr.filter(r=>r.text!=='2');o.ocr.push({text:'3',x:1855,y:447});o.hud.health={current:1675,max:1733};
 }
 return o;
}
function harness(mutateImpact,mutateAmber){
 const start=next(110,'Kaeya'),inputs=[],snapshots=[next(111,'Kaeya'),next(112,'Amber'),
  next(113,'Amber'),next(114,'Amber'),next(115,'Amber'),next(116,'Amber'),next(117,'Kaeya')];
 if(mutateAmber)for(const o of snapshots.slice(1,-1))mutateAmber(o);
 for(const o of snapshots.slice(2,-1))mutateImpact(o);
 let now=start.timestamp,active='Kaeya';
 return {start,inputs,api:{session:start.session,original,now:()=>now,deadline:now+30000,checkStop(){},sleep:async()=>{},
  observe:async()=>{let o=snapshots.shift();if(active==='Kaeya'&&o.frameId>111)o=next(o.frameId,'Kaeya');now=o.timestamp;return o;},
  actionId:i=>'a:'+i,rewards:native.rewardFeedback,key:async k=>{inputs.push(k);active=k==='VK_2'?'Amber':'Kaeya';},
  fire:async o=>{assert.equal(tower.party(o,'Amber'),true);inputs.push('native-arrow');return {nativeReturned:true};}}};
}
test('a single native bow command requires a fresh matching Amber frame and true red-fill loss',async()=>{
 const h=harness(o=>{o.hud.enemyBars[0].width-=14;o.hud.enemyBars[0].x-=7;});
 const r=await tower.run(h.start,0,h.api);assert.deepEqual(h.inputs,['VK_2','native-arrow','VK_3']);
 assert.equal(r.result.assessment,'damage');assert.equal(r.result.restored,true);assert.equal(r.turns.length,1);
});
test('incoming player damage, observed jitter, moving targets and disappearance alone never credit a shot',async()=>{
 for(const edit of [o=>{o.hud.health.current-=13;o.hud.enemyBars[0].width-=2;},
  o=>{o.hud.enemyBars[0].width-=13;o.hud.enemyBars[0].x+=35;},
  o=>{o.hud.enemyBars=[];o.hud.enemyBarDiagnostic.fieldCandidates=[];Object.assign(o.hud.enemyBarObservation,{state:'clear',candidateCount:0,acceptedCount:0});}]){
  const h=harness(edit),r=await tower.run(h.start,0,h.api);
  assert.equal(r.result.assessment,'unconfirmed');assert.equal(r.turns.length,1);assert.equal(r.result.restored,true);
 }
});
test('shoot past a lone Damaged Mask after melee; never pick it up',async()=>{
 for(const variant of ['mask','npc','stacked','missing F','dialogue']){
  const h=harness(o=>{o.hud.enemyBars[0].width-=14;o.hud.enemyBars[0].x-=7;});
  const read=h.api.observe;
  h.api.observe=async()=>{
   const o=await read();
   o.hud.interact=true;
   if(variant!=='missing F')o.ocr.push({text:'F',x:1098,y:522,width:45,height:33});
   o.ocr.push({text:variant==='npc'?'Katheryne':'Damaged Mask',x:1211,y:521,width:232,height:36});
   if(variant==='stacked')o.ocr.push({text:'Open',x:1210,y:601});
   if(variant==='dialogue')o.hud.dialogueReady=true;
   return o;
  };
  const r=await tower.run(h.start,0,h.api);
  assert.deepEqual(h.inputs,variant==='mask'?['VK_2','native-arrow','VK_3']:[],variant);
  if(variant==='mask')assert.equal(r.result.restored,true);
 }
});

test('post-switch Amber identity, actual measured health, and repeated full scan all gate the shot',async()=>{
 for(const edit of [o=>{o.hud.health.current=900;},o=>{o.ocr=o.ocr.filter(r=>r.text!=='3');},
  o=>{o.hud.enemyBarObservation.state='ambiguous';},o=>{o.hud.enemyBars[0].x+=145;}]){
  const h=harness(()=>{},edit);await tower.run(h.start,0,h.api);assert.equal(h.inputs.includes('native-arrow'),false);
 }
});
test('a new Character EXP row plus independently clear ground can confirm the isolated defeat',async()=>{
 const h=harness(o=>{o.ocr.push({text:'Character EXP × 12',x:100,y:526});o.hud.enemyBars=[];o.hud.enemyBarDiagnostic.fieldCandidates=[];
  Object.assign(o.hud.enemyBarObservation,{state:'clear',candidateCount:0,acceptedCount:0});});
 const r=await tower.run(h.start,0,h.api);assert.equal(r.result.assessment,'defeat');assert.equal(r.result.restored,true);
});
test('ordinary field sequence hands off on the recorded elevated frame without another melee approach',async()=>{
 const h=harness(()=>{});let handoffs=0;
 const result=await native.fieldSequence(h.start,{now:h.api.now,checkStop(){},encounterDeadline:h.api.deadline,
  eligible:o=>tower.candidate(o,h.api),towerCandidate:o=>tower.candidate(o,h.api),
  runTower:(o,i)=>{handoffs++;return tower.run(o,i,h.api);}});
 assert.equal(handoffs,1);assert.equal(result.towerResult.assessment,'unconfirmed');
 assert.equal(result.approachBudget.steps,0);assert.equal(result.turns.length,1);
});

test('switch to Amber after melee and wait for the guards’ EXP to fade before shooting',async()=>{
 // The same XP row appears for the melee kills and for the archer.
 const xp={text:'Character EXP × 12',x:100,y:526};
 async function visit({limit=30000,damage=false}={}){
  const h=harness(()=>{},o=>{
   if(o.frameId===112 || o.frameId===114)o.ocr.push(xp);
   if(o.frameId===113 && damage)o.hud.health.current--;
   if(o.frameId===114){
    o.hud.enemyBars=[];o.hud.enemyBarDiagnostic.fieldCandidates=[];
    Object.assign(o.hud.enemyBarObservation,{state:'clear',candidateCount:0,acceptedCount:0});
   }
  });
  h.api.aimed=true;
  const melee=next(109,'Kaeya');
  const result=await native.fieldSequence(melee,{
   ...h.api,shootAfterMelee:true,encounterDeadline:h.api.now()+limit,
   closeTargets:o=>o===melee?o.hud.enemyBars:[],fieldReady:()=>true,
   eligible:o=>tower.candidate(o,h.api),towerCandidate:o=>tower.candidate(o,h.api),
   run:async()=>({nativeReturned:true}),observe:async()=>h.start,
   runTower:(o,i,deadline)=>tower.run(o,i,{...h.api,deadline})
  });
  return {result,inputs:h.inputs};
 }
 const full=await visit();
 assert.equal(full.result.reason,'Gate tower shot: defeat');
 assert.deepEqual(full.result.turns.map(x=>x.actionId),['a:0','a:1']);
 assert.equal(full.result.turns[1].beforeFrameId,113);
 assert.equal(full.result.towerResult.impactFrameId,114);
 assert.equal(full.result.towerResult.restored,true);

 const hurt=await visit({damage:true});
 assert.match(hurt.result.error,/Lost a safe shot/);
 assert.ok(!hurt.inputs.includes('native-arrow'));

 const late=await visit({limit:15000});
 assert.equal(late.result.reason,'tower_ready_after_melee');
 assert.deepEqual(late.inputs,[]);
});

test('frames acquired before switch/shot completion cannot attest to a later action',async()=>{
 const h=harness(()=>{},o=>{o.hud.captureStamp.capturedAt-=350;});
 const r=await tower.run(h.start,0,h.api);assert.equal(h.inputs.includes('native-arrow'),false);assert.match(r.result.error,/New tower observation/);
});
test('a depleted survivor requires the native level-one rail or the same capture’s local level glyph',()=>{
 const o=structuredClone(measured),tip={...o.hud.enemyBars[0],width:7};o.hud.enemyBars=[tip];
 assert.equal(tower.bar(o),null);
 const level={text:'Lv.1',x:tip.x-5,y:tip.y-28,width:21,height:14};o.ocr.push(level);assert.equal(tower.bar(o).width,7);
 o.ocr.pop();o.hud.enemyBars=[{...measured.hud.enemyBars[0],depletedRail:{remainingRed:tip,level}}];
 assert.equal(tower.bar(o).width,7);level.text='Lv.6';assert.equal(tower.bar(o),null);
});
test('recorded pre-switch, transitional and selected rows distinguish the actual Amber with 1809 HP',()=>{
 assert.equal(tower.party(kaeyaAtGate,'Kaeya'),true);assert.equal(tower.party(kaeyaAtGate,'Amber'),false);
 assert.equal(tower.candidate(switching,ctx(switching)),false);
 for(const o of [amber1,amber2,amber3]){
  assert.equal(tower.candidate(o,ctx(o)),true);assert.equal(tower.party(o,'Amber'),true);assert.equal(tower.party(o,'Kaeya'),false);
 }
 for(const edit of [o=>o.ocr.find(r=>r.text==='Kaeya').x-=25,o=>o.ocr.find(r=>r.text==='Amber').y-=8,
  o=>o.ocr.push({text:'2',x:1856,y:351}),o=>o.hud.health.max=1733]){
  const o=structuredClone(amber1);edit(o);assert.equal(tower.party(o,'Amber'),false);
 }
});
test('starting as verified Amber takes a second independent threat frame, never switches to slot 2, and verifies Kaeya afterward',async()=>{
 const o=structuredClone(amber1),inputs=[];let now=o.timestamp,sequence=[amber2,amber3];
 // The start, repeat and no-impact samples above are actual captures. The successful return
 // to Kaeya below is synthetic and tests the routing contract only.
 function from(record,id){
  const v=structuredClone(record),delta=amber3.timestamp+900*(id-13)-v.timestamp;v.timestamp+=delta;v.frameId=id;
  v.hud.captureStamp.frameId=id;v.hud.captureStamp.capturedAt+=delta;
  v.hud.enemyBarObservation.frameId=id;v.hud.enemyBarObservation.capturedAt+=delta;return v;
 }
 sequence.push(from(amber3,14),from(amber3,15),from(amber3,16),from(amber3,17),from(kaeyaAtGate,18));
 const api={...ctx(o),now:()=>now,deadline:now+30000,checkStop(){},sleep:async()=>{},
  observe:async()=>{const v=sequence.shift();now=v.timestamp;return v;},rewards:native.rewardFeedback,
  key:async k=>{inputs.push(k);},actionId:()=> 'arrow',fire:async()=>{inputs.push('native-arrow');return {nativeReturned:true};}};
 const res=await tower.run(o,0,api);assert.deepEqual(inputs,['native-arrow','VK_3']);
 assert.equal(res.result.startedAs,'Amber');assert.equal(res.result.switched,false);assert.equal(res.result.restored,true);
 assert.equal(res.result.assessment,'unconfirmed');
});
test('ambiguous named rows in the second captured Amber scene never shoot or change character',async()=>{
 const o=structuredClone(amber2);o.ocr.find(r=>r.text==='Amber').x+=28;
 let now=amber1.timestamp;const api={...ctx(amber1),now:()=>now,deadline:now+30000,checkStop(){},sleep:async()=>{},
   observe:async()=>{now=o.timestamp;return o;},key:async()=>assert.fail(),fire:async()=>assert.fail()};
 const res=await tower.run(amber1,0,api);assert.equal(res.turns.length,0);assert.equal(res.result.restored,false);
});
// Replay the same narrow gold mask against lossless native RGB pixels immediately to the
// right of the red bar. The real frame 10 contains an uninterrupted rectangle, 17 by 4.
function measuredTail(o,id){
 const c=o.rawRailCrop,buf=Buffer.from(c.rgb24,'base64');let x0=c.width,x1=-1,y0=c.height,y1=-1,n=0;
 for(let y=0;y<c.height;y++)for(let x=0;x<c.width;x++){
  const k=(y*c.width+x)*3;
  if(buf[k]<249||buf[k+1]<204||buf[k+1]>214||buf[k+2]<120||buf[k+2]>132)continue;
  x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);n++;
 }
 const width=x1-x0+1,height=y1-y0+1;
 if(width<16||height<3||n!==width*height)return null;
 return {actionId:id,x:c.x+x0+width/2,y:c.y+y0+height/2,width,height,rectangularity:1};
}
test('real native shot follows the turning camera and proves a red-to-gold fill transition; the earlier body flash alone cannot',()=>{
 const o=structuredClone(damaged),id='one:rotation:0',api={...ctx(o),rewards:native.rewardFeedback};
 assert.equal(measuredTail(shotBefore,id),null);assert.equal(measuredTail(flash,id),null);assert.equal(measuredTail(settling,id),null);
 const g=measuredTail(o,id);assert.deepEqual([g.width,g.height],[17,4]);o.hud.enemyBars[0].towerDamageTail=g;
 assert.equal(tower.feedback(shotBefore,flash,{...ctx(flash),rewards:native.rewardFeedback},id),'unconfirmed');
 assert.equal(tower.feedback(shotBefore,o,api,id),'damage');assert.equal(tower.candidate(o,ctx(o)),true);
 for(const edit of [v=>{delete v.hud.enemyBars[0].towerDamageTail;},v=>v.hud.enemyBars[0].towerDamageTail.actionId='old-shot',
  v=>v.hud.enemyBars[0].towerDamageTail.x+=6,v=>v.hud.enemyBars[0].x-=45,v=>v.hud.enemyBars[0].towerDamageTail.y+=6,
  v=>v.map.x+=3,v=>v.map.cameraAngle=250,v=>v.hud.enemyBarObservation.acceptedCount=2]){
  const v=structuredClone(o);edit(v);assert.equal(tower.feedback(shotBefore,v,api,id),'unconfirmed');
 }
});
test('re-entry refuses another bearing even with the same coordinates, health and red pixels',()=>{
 for(const edit of [v=>v.map.cameraAngle=260,v=>v.hud.enemyBars[0].x=850]){
  const v=structuredClone(damaged);edit(v);assert.equal(tower.candidate(v,ctx(v)),false);
 }
});
test('the native shot waits through the verified moving-camera impact, then re-observes ambiguous roster without pressing a key',async()=>{
 const id='one:rotation:0',hit=structuredClone(damaged);hit.hud.enemyBars[0].towerDamageTail=measuredTail(hit,id);
 function later(record,n){
  const v=structuredClone(record),delta=settling.timestamp+900*(n-11)-v.timestamp;v.frameId=n;v.timestamp+=delta;
  v.session=atGate.session;v.hud.captureStamp.session=v.session;v.hud.enemyBarObservation.session=v.session;
  v.hud.captureStamp.frameId=n;v.hud.captureStamp.capturedAt+=delta;v.hud.enemyBarObservation.frameId=n;
  v.hud.enemyBarObservation.capturedAt+=delta;return v;
 }
 const kaeya=later(kaeyaAtGate,13);kaeya.map=structuredClone(hit.map);
 const sequence=[shotBefore,flash,hit,settling,later(hit,12),kaeya],inputs=[];let now=atGate.timestamp;
 const api={...ctx(atGate),now:()=>now,deadline:now+30000,checkStop(){},sleep:async()=>{},
  observe:async()=>{const v=sequence.shift();now=v.timestamp;return v;},rewards:native.rewardFeedback,
  key:async(k,v)=>{inputs.push([k,v.frameId]);},actionId:()=>id,fire:async v=>{inputs.push(['shot',v.frameId]);return {nativeReturned:true};}};
 const res=await tower.run(atGate,0,api);
 assert.deepEqual(inputs,[['shot',8],['VK_3',12]]);assert.equal(res.result.assessment,'damage');assert.equal(res.result.restored,true);
 assert.equal(res.turns[0].assessment.evidence,'tracked_red_fill_and_adjacent_gold_tail');assert.equal(res.result.impactFrameId,10);
});
test('the recorded successful shot is inside the accepted firing projection; the recorded miss needs a camera turn',()=>{
 assert.equal(tower.aligned(shotBefore),true);assert.equal(tower.aligned(missBefore),false);
 assert.equal(tower.candidate(missBefore,ctx(missBefore)),true);
 assert.equal(mission.navigationTurnPixels(missBefore.map.cameraAngle-292.5),120);
 assert.equal(tower.feedback(missBefore,missAfter,{...ctx(missAfter),rewards:native.rewardFeedback},'one'),'unconfirmed');
});
function alignReplay(bad){
 const id='r:0',events=[],later=(n,kaeya=false)=>{
  const v=structuredClone(kaeya?kaeyaAtGate:missBefore),delta=missBefore.timestamp+1000*(n-8)-v.timestamp;
  v.frameId=n;v.timestamp+=delta;v.session=missBefore.session;v.map=structuredClone(missBefore.map);v.map.cameraAngle=292.5;
  v.hud.captureStamp.frameId=n;v.hud.captureStamp.capturedAt+=delta;v.hud.captureStamp.session=v.session;
  v.hud.enemyBarObservation.frameId=n;v.hud.enemyBarObservation.capturedAt+=delta;v.hud.enemyBarObservation.session=v.session;
  v.hud.enemyBars[0].x=1004+v.hud.enemyBars[0].width/2;return v;
 };
 const observations=[missBefore,later(9),later(10),later(11),later(12),later(13),later(14),later(15,true)];
 if(bad)bad(observations);
 let now=missStart.timestamp;
 return {events,api:{...ctx(missStart),now:()=>now,deadline:now+30000,checkStop(){},sleep:async()=>{},
  observe:async()=>{const v=observations.shift();now=v.timestamp;return v;},rewards:native.rewardFeedback,
  key:async(k,v)=>events.push([k,v.frameId]),actionId:()=>id,
  turn:async(error,v)=>{const dx=mission.navigationTurnPixels(error);events.push(['camera',v.frameId,dx]);return dx;},
  fire:async v=>{events.push(['shot',v.frameId]);return {nativeReturned:true};}}};
}
test('a camera-only native heading correction and two independently aligned threat frames precede the next arrow',async()=>{
 const h=alignReplay(),r=await tower.run(missStart,0,h.api);
 assert.deepEqual(h.events,[['camera',8,120],['shot',10],['VK_3',14]]);
 assert.equal(r.result.alignment.length,1);assert.equal(r.result.alignment[0].afterFrameId,9);
 assert.equal(r.result.assessment,'unconfirmed');assert.equal(r.result.restored,true);
});
test('unhelpful turn, changed target, conflicting identity or a lost second sight generates no shot',async()=>{
 for(const edit of [s=>{s[1]=structuredClone(s[1]);s[1].map.cameraAngle=277.5;s[1].hud.enemyBars[0].x=1203;},
  s=>s[1].map.x+=4,s=>s[1].hud.enemyBars[0].width+=15,s=>s[2].ocr=s[2].ocr.filter(r=>r.text!=='Amber'),
  s=>s[2].hud.enemyBarObservation.state='ambiguous']){
  const h=alignReplay(edit),r=await tower.run(missStart,0,h.api);
  assert.equal(h.events.filter(e=>e[0]==='camera').length,1);assert.equal(h.events.some(e=>e[0]==='shot'),false);
  assert.ok(r.result.error);
 }
});


test('the post-defeat roster can expose both slot keys while Amber remains selected',()=>{
 const o=structuredClone(amber1);
 o.hud.health={current:1793,max:1809};o.ocr.push({text:'2',x:1858,y:353},{text:'3',x:1854,y:445});
 assert.equal(tower.party(o,'Amber'),true);assert.equal(tower.party(o,'Kaeya'),false);
 o.ocr.find(r=>r.text==='Amber').x+=25;assert.equal(tower.party(o,'Amber'),false);
});


test('close level-one club enemies at the tower take priority over the elevated bow target',()=>{
 const o=structuredClone(missBefore);o.map={map:'Teyvat',x:-1180.0566,y:2192.5068,cameraAngle:295.5};
 o.hud.health={current:1776,max:1809};
 o.hud.enemyBars=[{x:1599,y:209,width:188,height:14,rectangularity:.970},{x:1568.5,y:264,width:111,height:10,rectangularity:.963}];
 o.hud.enemyBarObservation.acceptedCount=2;o.hud.enemyBarObservation.candidateCount=11;
 assert.equal(tower.closeTargets(o,ctx(o),'Amber').length,2);assert.equal(tower.candidate(o,{...ctx(o),aimed:true}),false);
 const occluded=structuredClone(o);occluded.hud.health.current=1500;
 occluded.ocr=occluded.ocr.filter(r=>!['Amber','Kaeya','2','3','R'].includes(r.text)).concat(
  [{text:'Kaeya',x:1688,y:433},{text:'3',x:1856,y:445},{text:'R',x:1584,y:1020}]);
 assert.equal(tower.party(occluded,'Amber',true),true);assert.equal(tower.closeTargets(occluded,ctx(occluded),'Amber').length,2);
 occluded.ocr=occluded.ocr.filter(r=>r.text!=='R');assert.equal(tower.closeTargets(occluded,ctx(occluded),'Amber').length,0);
 assert.equal(tower.closeTargets(missBefore,ctx(missBefore),'Amber').length,0);
 o.hud.enemyBarObservation.state='ambiguous';assert.equal(tower.closeTargets(o,ctx(o),'Amber').length,0);
});

test('Kaeya with both slots readable needs the two named shifts and no R bow prompt',()=>{
 const o=structuredClone(kaeyaAtGate);
 o.ocr=[{text:'2',x:1856,y:353},{text:'Amber',x:1690,y:347},{text:'Kaeya',x:1664,y:441},{text:'3',x:1856,y:445}];
 assert.equal(tower.party(o,'Kaeya'),true);assert.equal(tower.party(o,'Amber',true),false);
 for(const change of [q=>q.ocr[2].x=1694,q=>q.ocr.shift(),q=>q.ocr.splice(1,1),
  q=>q.ocr.push({text:'R',x:1588,y:1024}),q=>q.hud.health.max=1809]){
  const q=structuredClone(o);change(q);assert.equal(tower.party(q,'Kaeya'),false);
 }
});

test('daylight can reveal both keys while only the shifted benched name remains readable',()=>{
 // Measured rows after the gate switch, frames 86 to 88. Missing evidence must fail closed.
 const o=structuredClone(amber1);
 o.ocr=[{text:'2',x:1860,y:357},{text:'Kaeya',x:1689,y:433},{text:'3',x:1858,y:445},{text:'R',x:1588,y:1024}];
 assert.equal(tower.party(o,'Amber',true),true);
 assert.equal(tower.party(o,'Amber'),false);
 assert.equal(tower.party(o,'Kaeya'),false);
 for(const edit of [f=>f.ocr.splice(1,1),f=>f.ocr[1].x-=25,f=>f.ocr.pop(),f=>f.ocr.splice(2,1),
  f=>f.ocr.push({...f.ocr[1]}),f=>f.hud.health.max=4015]){
  const other=structuredClone(o);edit(other);assert.equal(tower.party(other,'Amber',true),false);
 }
 o.map={map:'Teyvat',x:-1179,y:2189,cameraAngle:19};
 o.hud.hostileDirectionArrow={side:'left',y:531};
 const next=structuredClone(o);
 assert.equal(tower.searchTurn(o,next,'left'),-700);
 next.hud.health.max=4015;assert.equal(tower.searchTurn(o,next,'left'),null);
});

test('the actual post-switch bow HUD identifies Amber when daylight obscures both names',()=>{
 const o=structuredClone(missBefore);
 o.hud.health={current:1415,max:1809};o.ocr=[{text:'3',x:1856,y:445},{text:'R',x:1588,y:1024}];
 assert.equal(tower.party(o,'Amber',true),true);assert.equal(tower.party(o,'Kaeya'),false);
 o.ocr.push({text:'Kaeya',x:1660,y:450});assert.equal(tower.party(o,'Amber',true),false);
 o.ocr.pop();o.hud.health.max=4015;assert.equal(tower.party(o,'Amber',true),false);
});

test('recorded tower defeat takes three two-axis sight corrections and one charged release',async()=>{
 // R77 native captures 12–17. Times are milliseconds from the selected Amber ground frame.
 // Each row keeps the measured red rail and sight HUD, including the actual post-defeat transition.
 const captures=[
  [12,1060,508,971,229,64,1710,1026], [13,1836,1277,926,324,63,1712,1028],
  [14,2549,2033,936,414,63,1712,1028], [15,3224,2753,919,489,63,1712,1028],
  [16,4092,3659,918,479,62,1712,1028], [17,5073,4585,null,null,0,1584,1022]
 ];
 const source=structuredClone(missBefore),origin=source.timestamp,events=[];let now=origin;
 source.frameId=11;source.hud.captureStamp={...source.hud.captureStamp,frameId:11,capturedAt:origin-373};
 const result=await tower.aimedVolley(source,{...ctx(source),now:()=>now,deadline:now+35000,
  checkStop(){},sleep:async ms=>{now+=ms;},original:()=>true,
  key:async(k,f)=>events.push([k,f.frameId]),look:(x,y,f)=>events.push(['look',f.frameId,x,y]),
  shoot:async f=>events.push(['release',f.frameId]),observe:async()=>{
   const [id,time,captured,left,y,width,rx,ry]=captures.shift(),f=structuredClone(source);
   now=origin+time;f.timestamp=now;f.frameId=id;f.hud.captureStamp={...f.hud.captureStamp,frameId:id,capturedAt:origin+captured};
   f.hud.health={current:width?1743:1793,max:1809};f.hud.groundControls=!width;
   f.hud.bowAimBars=width?[{left,y,width,height:4}]:[];
   f.ocr=[{text:'R',x:rx,y:ry,width:19,height:20}];return f;
  }});
 assert.equal(result.nativeReturned,true);assert.equal(result.aim.shots.length,1);
 assert.deepEqual(events,[['VK_R',11],['look',12,28,-155],['look',13,-1,-155],['look',14,6,-122],['release',15]]);
});

// Reproduce the R78 hit that closed the sight in frame 30. Times and rail positions
// come from the captures relative to frame 25. No screenshots or account ID are needed.
test('a hit interrupts the charge, then Amber sights again before her one centered shot',async()=>{
 const source=structuredClone(missBefore),origin=source.timestamp,events=[];
 source.frameId=25;source.hud.captureStamp={...source.hud.captureStamp,frameId:25,capturedAt:origin-393};
 const captures=[
  [963,497,911,160,65,6],[1617,1152],[2287,1817,921,334,63,4],[2910,2474,929,402.5,64,3],
  [3479,3096,866,463.5,62,5],[4347,3914,924,473.5,62,5],[5282,4828,936,466,63,4],
  [5918,5466,924,488.5,61,5],[6798,6359,918,494,62,4],[7794,7291],[8545,7988]
 ];
 let now=origin,n=25;
 const result=await tower.aimedVolley(source,{...ctx(source),now:()=>now,deadline:now+35000,
  checkStop(){},sleep:async ms=>{now+=ms;},original:()=>true,
  key:async(k,f)=>events.push([k,f.frameId]),look:(x,y,f)=>events.push(['look',f.frameId,x,y]),
  shoot:async f=>events.push(['release',f.frameId]),observe:async()=>{
   const [time,captured,left,y,width,height]=captures.shift(),f=structuredClone(source);
   f.frameId=++n;now=origin+time;f.timestamp=now;
   f.hud.captureStamp={...f.hud.captureStamp,frameId:n,capturedAt:origin+captured};
   f.hud.health={current:n>=30&&n<=34?1793:1809,max:1809};f.hud.groundControls=n===30;
   f.hud.bowAimBars=width?[{left,y,width,height}]:[];
   f.ocr=[{text:'R',x:n===30?1584:1712,y:1028}];
   if(n===30)f.ocr.push({text:'Amber',x:1664,y:355},{text:'Kaeya',x:1690,y:433},
    {text:'2',x:1858,y:355},{text:'3',x:1852,y:441});
   return f;
  }});
 assert.equal(result.aim.error,undefined);
 assert.deepEqual(events,[['VK_R',25],['look',26,-10,-155],['look',27,0,-110],['look',28,-4,-135],
  ['look',29,1,-155],['VK_R',30],['look',32,6,-37],['release',33],['VK_R',36]]);
 assert.equal(result.aim.shots.length,1);
 assert.ok(result.aim.shots[0].startedAt-origin-3479>=1500);
});

test('aimed bow tracks the head below a wounded HP rail independent of the remaining fill',()=>{
 const frame=structuredClone(missBefore);
 frame.hud.bowAimBars=[{left:927,y:485,width:13,height:4}];
 frame.ocr=[{text:'Lv. 1',x:938,y:455,width:44,height:25}];
 const target=tower.aimTarget(frame,66);
 assert.equal(target.x,960);assert.equal(target.y,540);assert.equal(target.width,13);
 frame.ocr=[];assert.equal(tower.aimTarget(frame,66).x,960);
 frame.hud.bowAimBars.push({left:992,y:487,width:20,height:4});
 assert.equal(tower.aimTarget(frame,66),null);
});


test('invalid or out-of-crop sight rails never authorize a shot at another target',()=>{
 const valid={left:927,y:485,width:66,height:6};
 for(const invalid of [{left:NaN},{y:undefined},{width:'64'},{height:0},{left:1720},{y:858}]){
  const frame={hud:{bowAimBars:[valid,{...valid,...invalid}]},ocr:[]};
  assert.equal(tower.aimTarget(frame,66),null);
 }
});

// Reproduce the second recorded defeat. Intermediate centers and widths are
// the native receipt measurements. The controller receives only rail geometry.
test('tower bar thickness can flicker for a capture before repeating',async()=>{
 for(const variation of ['repeated','thick','other position']){
  let id=85;
  const observed=[],switches=[];
  function capture(){
   const f=next(id++,'Kaeya');
   Object.assign(f.map,{x:-1182.924,y:2203.567,cameraAngle:313.5});
   const start=f.frameId===85,thick=f.frameId===86||!start&&variation==='thick';
   f.hud.enemyBars=[{x:start?808.5:variation==='other position'?930:800,
    y:thick?210:202.5,width:start?65:66,height:thick?6:3,rectangularity:.96}];
   observed.push(f);return f;
  }
  const a=capture(),api={...harness(()=>{}).api,aimed:true,now:()=>observed.at(-1).timestamp,
   observe:async()=>capture(),
   key:async(k,f)=>{switches.push([k,f.frameId]);throw Error('End of recorded Kaeya frames');}};
  assert.ok(tower.candidate(a,api));
  await tower.run(a,0,api);
  assert.deepEqual(switches,variation==='repeated'?[['VK_2',87]]:[]);
 }
});

test('approach from the road locates the elevated bar across different headings',()=>{
 const o=next(63,'Kaeya');
 Object.assign(o.map,{x:-1182.18,y:2202.86,cameraAngle:320.5});
 o.hud.enemyBars=[{x:709.5,y:199,width:65,height:4,rectangularity:.96}];
 const api={...ctx(o),aimed:true};
 assert.ok(tower.candidate(o,api));
 Object.assign(o.hud.enemyBars[0],{x:698.5,y:198.5,height:5});
 assert.ok(tower.candidate(o,api));
 for(const edit of [
  f=>f.map.cameraAngle=277, f=>f.hud.enemyBars[0].x=610, f=>f.map.x+=15,
  f=>f.hud.enemyBars[0].y=400, f=>f.hud.enemyBars.push(f.hud.enemyBars[0])
 ]){
  const other=structuredClone(o); edit(other);
  assert.equal(tower.candidate(other,api),false);
 }
});

function watchtowerReplay(edit=()=>{},changed=()=>false){
 const source=structuredClone(missBefore),events=[];
 const rails=[[838,148,66,6],[920,249,64,4],[929,341,64,4],[937,427.5,63,5],
  [920,487.5,64,5],[917,491,63,4],null];
 let now=source.timestamp,frame=8;
 source.frameId=frame;source.hud.captureStamp.frameId=frame;
 const api={now:()=>now,deadline:now+35000,session:source.session,original:()=>true,
  checkStop(){},sleep:async ms=>{now+=ms;},key:async key=>events.push(key),
  look:(x,y)=>events.push([x,y]),shoot:async(f,target)=>{
   if(changed(f,target))return false;
   events.push('shot-'+f.frameId);
  },
  observe:async()=>{
   const rail=rails.shift(),f=structuredClone(source);
   f.frameId=++frame;
   f.hud.captureStamp={...f.hud.captureStamp,frameId:frame,capturedAt:now};
   now+=400;f.timestamp=now;f.hud.groundControls=!rail;
   f.hud.bowAimBars=rail?[{left:rail[0],y:rail[1],width:rail[2],height:rail[3]}]:[];
   f.ocr=[{text:'R',x:rail?1712:1584,y:1026,width:18,height:20}];
   edit(f,rails);
   return f;
  }};
 return tower.aimedVolley(source,api).then(out=>({out,events}));
}

test('a veto takes a new full observation before the next charged arrow',async()=>{
 const {out,events}=await watchtowerReplay(undefined,f=>f.frameId===13);
 assert.deepEqual(events.filter(x=>String(x).startsWith('shot-')),['shot-14']);
 assert.deepEqual(out.aim.shots.map(s=>s.frameId),[14]);
 assert.equal(out.aim.samples.find(s=>s.frameId===13).releaseVetoed,true);
});

test('the returning archer requires four corrections before the single charged shot',async()=>{
 const {out,events}=await watchtowerReplay();
 assert.equal(out.nativeReturned,true);
 assert.deepEqual(events,['VK_R',[-56,-155],[-5,-155],[1,-155],[7,-103],'shot-13']);
});

test('a late image from before the turn is replaced without adding a turn or a shot',async()=>{
 const {out,events}=await watchtowerReplay((f,rails)=>{
  if(f.frameId===13){
   f.hud.captureStamp.capturedAt-=180;
   rails.unshift([920,487.5,64,5]);
  }
 });
 assert.equal(out.nativeReturned,true);
 assert.deepEqual(events,['VK_R',[-56,-155],[-5,-155],[1,-155],[7,-103],'shot-14']);
});

test('foreign, future or mismatched sight frames stop before firing or toggling aim again',async()=>{
 for(const change of [f=>f.hud.captureStamp.frameId++,f=>f.hud.captureStamp.session='elsewhere',
     f=>f.hud.captureStamp.source='cached',f=>f.timestamp++,f=>f.hud.captureStamp.capturedAt=NaN]){
  const {out,events}=await watchtowerReplay(f=>{if(f.frameId===13)change(f);});
  assert.equal(out.nativeReturned,false);
  assert.equal(out.aim.error,'Lost current bow capture');
  assert.deepEqual(events,['VK_R',[-56,-155],[-5,-155],[1,-155],[7,-103]]);
 }
});

test('the aimed volley corrects pitch and yaw before firing, then releases aim on a verified empty sight',async()=>{
 const source=structuredClone(missBefore);
 let now=source.timestamp,frameId=source.frameId,shots=0,dx=110,dy=-150;const keys=[],looks=[];
 const out=await tower.aimedVolley(source,{now:()=>now,deadline:now+20000,session:source.session,original:()=>true,
  checkStop(){},sleep:async(ms)=>{now+=ms;},key:async(k)=>keys.push(k),
  look:(x,y)=>{looks.push([x,y]);dx-=x*1.6;dy-=y*.6;},shoot:async()=>{assert.ok(Math.abs(dx)<=12&&Math.abs(dy)<=14);shots++;},
  observe:async()=>{
   const f=structuredClone(source);f.frameId=++frameId;f.timestamp=++now;f.hud.groundControls=false;
   f.hud.captureStamp={...f.hud.captureStamp,frameId,capturedAt:now};
   f.ocr=[{text:'R',x:1720,y:1020,width:18,height:20}];
   f.hud.bowAimBars=shots?[]:[{left:927+dx,y:485+dy,width:41,height:4}];return f;
  }});
 assert.equal(out.nativeReturned,true);assert.equal(shots,1);assert.ok(looks.some(([x,y])=>x>0&&y<0));assert.deepEqual(keys,['VK_R','VK_R']);
});

// Original views from the second all-foot lap, from the last defeated guard
// through the unsuccessful switch. The archer stayed above the same post.
const afterMeleeRows = require('./fixtures/archer-after-melee.json');

const measuredHere=v=>({...ctx(v),aimed:true,original:o=>o.session==='tower-after-melee'});

test('keep sight of the same elevated archer through the switch',()=>{
  for(const image of afterMeleeRows)assert(tower.candidate(image,measuredHere(image)));
  const unseen = afterMeleeRows.find(o=>o.frameId===424);
  for(const change of [
    o=>o.map.x-=8,
    o=>o.hud.enemyBars[0].y=438,
    o=>o.hud.enemyBars[0].rectangularity=.82,
    o=>o.hud.enemyBars.push({...o.hud.enemyBars[0]}),
    o=>o.hud.enemyBars[0].x-=60
  ]){
    const f=structuredClone(unseen);
    change(f);
    assert(!tower.candidate(f,measuredHere(f)));
  }
});

test('Kaeya recenters the archer and waits for a new view before switching',async()=>{
  let now=afterMeleeRows[0].timestamp;
  const views=afterMeleeRows.slice(1),inputs=[];
  const {result}=await tower.run(afterMeleeRows[0],0,{
    ...measuredHere(afterMeleeRows[0]),now:()=>now,deadline:now+22000,
    checkStop(){},async sleep(){},
    async observe(){const seen=views.shift();now=seen.timestamp;return seen;},
    async turn(angle,view){inputs.push([angle,view.frameId]);return -8*angle;},
    async key(k){inputs.push(k);}
  });
  assert.deepEqual(inputs,[[14,419]]);
  // There was no turn in this recording. Don't fire from that view.
  assert.match(result.error,/camera turn|move toward the center/);
});
