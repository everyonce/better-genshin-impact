const test=require('node:test');
const assert=require('node:assert/strict');
const tower=require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/gate-tower-combat.js');
const native=require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/act-two-native-combat.js');
const view=require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/act-two-combat-acquisition.js');
const fence=require('./fixtures/three-guards-at-the-fence.json');

const session='at-the-fence', expectedUid='000000001';
const bar=([x,y,width,height,rectangularity])=>({x,y,width,height,rectangularity});

// The observations from this ambush, with just the measurements used by
// combat. Times are relative to Kaeya's last image on the road. Where
// OpenCV trimmed a translucent edge, keep its raw rectangle as well.
function scene(frameId,encounter){
 const f=fence.find(r=>r.frameId===frameId&&r.encounter===encounter);
 const stamp={session,frameId,capturedAt:f.rendered};
 const raw=f.contours.map(bar);
 const core=new Map(f.trimmed.map(([i,rect])=>[i,bar(rect)]));
 const [x,y,cameraAngle]=f.position;
 return {
  session,frameId,timestamp:f.read,map:{x,y,cameraAngle,map:'Teyvat'},
  ocr:f.roster.map(([text,x,y])=>({text,x,y})).concat({text:expectedUid,x:1700,y:1050}),
  hud:{
   world:true,climbing:false,groundControls:true,objectives:[],
   health:{current:f.kaeyaHp,max:4015},
   captureStamp:{...stamp,source:'game-capture-start'},
   enemyBars:f.hostile.map(i=>core.get(i)||raw[i]),
   enemyBarDiagnostic:{
    fieldCandidates:raw,
    solidCores:Array.from(core,([i,trimmed])=>({raw:raw[i],core:trimmed}))
   },
   enemyBarObservation:{...stamp,version:1,kind:'normal-ground-enemy-observation-v1',
    state:'threat',candidateCount:raw.length,acceptedCount:f.hostile.length}
  }
 };
}

function prepare(images, stopAfter){
 const frames=images.map(f=>typeof f==='number'?scene(f):f);
 const entry=frames.shift(), inputs=[];
 let time=entry.timestamp, current=entry;
 const context={aimed:true,session,original:o=>o.ocr.some(r=>r.text===expectedUid),now:()=>time};
 const towerCandidate=o=>tower.candidate(o,context);
 const closeTargets=o=>tower.closeTargets(o,context,'Kaeya');
 const guardsAtFence=o=>tower.guardsAtFence(o,context);
 const camp=o=>towerCandidate(o)||!!(closeTargets(o).length||guardsAtFence(o));
 function record(o,...command){
  assert.equal(o,current);
  inputs.push([o.frameId,...command]);
  if(o.frameId===stopAfter)throw Error('End of comparable footage');
 }
 const request={step:'actTwoFieldCombat',entryScene:'world',session,createdAt:1,
  expectedFrameId:entry.frameId-1,expectedUid};
 const args=()=>[time,session,context.original];
 const api={
  ...context,
  actionId:i=>'attack:'+i,
  checkStop(){},
  encounterDeadline:time+35000,
  sleep(ms){time+=ms;},
  observe(){
   current=frames.shift();
   assert.ok(current,'No more recorded images');
   time=Math.max(time,current.timestamp);
   return current;
  },
  run(o){record(o,'sword');return {nativeReturned:true};},
  runTower(o){record(o,'Amber');assert.fail('Guards still in the camp');},
  cameraDelta:view.cameraDelta,
  turn:(dx,o)=>record(o,'turn',dx),
  forward:o=>record(o,'forward'),
  towerCandidate,closeTargets,guardsAtFence,
  needsRepeat:tower.needsRepeat,
  repeatedMelee:(a,b)=>tower.repeatedMelee(a,b,context),
  eligible:o=>camp(o)||native.encounter(o,...args(),false,true),
  fieldReady:o=>native.field(o,...args(),true),
  emptyField:o=>native.emptyField(o,...args())
 };
 return {inputs,entry,api,fight:()=>{
  assert.ok(native.worldEntry(entry,request,time,context.original,camp));
  return native.fieldSequence(entry,api);
 }};
}

test('stay still while the third guard is off-screen to the left', async()=>{
 const {inputs,entry,api,fight}=prepare([394,395],395);
 assert.equal(api.guardsAtFence(entry).warning,true);
 const result=await fight();
 assert.deepEqual(inputs,[[395,'turn',-112]]);
 assert.deepEqual(result.turns,[]);
 assert.equal(result.reacquisition.frames[0].afterFrameId,395);
});

test('meet the rush just before Kaeya would have switched to Amber',async()=>{
 const {api,inputs,fight}=prepare([60,61,62],62);
 api.runTower=(o,i,deadline)=>tower.run(o,i,{...api,deadline});
 const result=await fight();
 assert.deepEqual(result.guardHandoff,{towerFrameId:60,rushFrameId:62});
 assert.deepEqual(inputs,[[62,'turn',-200]]);
});

test('follow the last guard as the archer moves across the platform', async()=>{
 const {inputs,fight}=prepare([403,404,405,406],406);
 const result=await fight();

 // The first three actions happened in-game. On the fourth the pilot
 // used to open the inventory, losing sight of both enemies.
 assert.deepEqual(inputs,[
  [403,'sword'],[404,'turn',-93],[405,'forward'],[406,'forward']
 ]);
 assert.equal(result.turns[0].nativeReturned,true);
 assert.equal(result.reason,'End of comparable footage');
});

test('stop if the guard is still out of view after two more looks', async()=>{
 const warning=scene(394);
 const repeated=scene(395);
 const last={...repeated,frameId:396,timestamp:repeated.timestamp+300};
 function stillWarning(o){
  const stamp={frameId:o.frameId,capturedAt:o.timestamp-100};
  return {...warning,...o,hud:{
   ...warning.hud,
   captureStamp:{...warning.hud.captureStamp,...stamp},
   enemyBarObservation:{...warning.hud.enemyBarObservation,...stamp}
  }};
 }
 const {inputs,fight}=prepare([warning,stillWarning(repeated),stillWarning(last)]);
 const {reason,reacquisition}=await fight();
 assert.deepEqual(inputs,[]);
 assert.equal(reacquisition.frames.length,2);
 assert.match(reason,/guard is still out of view/);
});

test('count three guards even when there are four hostile bars', async()=>{
 const {entry,api,inputs,fight}=prepare([402],402);
 assert.equal(api.guardsAtFence(entry).guards.length,3);
 await fight();
 assert.deepEqual(inputs,[[402,'sword']]);
});

test('one guard runs in front of another',async()=>{
 const photo=scene(60,'crossing');
 const {api,inputs,fight}=prepare([photo],60);
 const rush=api.guardsAtFence(photo);
 assert.equal(rush.attackers,3);
 // Only one guard has his whole bar visible. Face him.
 assert.equal(rush.guards.length,1);
 await fight();
 assert.deepEqual(inputs,[[60,'turn',-200]]);

 const fleck=photo.hud.enemyBarDiagnostic.fieldCandidates.find(c=>c.width===12);
 fleck.y++;
 assert.equal(api.guardsAtFence(photo),null);
});

test('do not move if the new image fails to account for the guard', async()=>{
 for(const change of [
  (o,h)=>{o.session='other';},
  (o,h)=>{o.ocr.pop();},                     // Another player.
  (o,h)=>{                              // No sign of the third guard.
   h.enemyBarDiagnostic.fieldCandidates=h.enemyBarDiagnostic.fieldCandidates.filter(c=>c.x>=350);
   h.enemyBarObservation.candidateCount=h.enemyBarDiagnostic.fieldCandidates.length;
  },
  (o,h)=>{h.health.current=210;},
  (o,h)=>{h.captureStamp.capturedAt-=200;},  // Scan from a newer view.
  (o,h)=>{h.enemyBarDiagnostic.overloaded=true;},
  (o,h)=>{h.enemyBars[1].x+=200;},           // Not on the tower.
  (o,h)=>{
   h.enemyBarDiagnostic.fieldCandidates.push(bar([1250,400,80,7,.9]));
   h.enemyBarObservation.candidateCount++;
  },
  (o,h)=>{h.enemyBars.push(h.enemyBars[0]);h.enemyBarObservation.acceptedCount++;},
  (o,h)=>{h.hostileDirectionArrow={side:'right'};},
  o=>{o.map.cameraAngle+=15;},
  o=>{o.map.y+=.5;}
 ]){
  const next=scene(395);
  change(next,next.hud);
  const {inputs,fight}=prepare([394,next],395);
  await fight();
  assert.deepEqual(inputs,[],String(change));
 }
});

test('do not match a pack of hilichurls at a different camp',()=>{
 const elsewhere=scene(406);
 elsewhere.map.x+=20;
 assert.equal(prepare([elsewhere]).api.guardsAtFence(elsewhere),null);
});
