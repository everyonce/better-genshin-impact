const test=require('node:test'), assert=require('node:assert/strict');
const path='../../BetterGenshinImpact/User/JsScript/ActOnePilot/';
const {fieldSequence,emptyField,localLevel}=require(path+'act-two-native-combat.js');
const tower=require(path+'gate-tower-combat.js');
const {captures,crops}=require('./fixtures/archer-hidden-after-melee.json');

const session='post-melee';
// After the three ground defeats, the archer lost its bar and hit Kaeya.
// Keep the measured poses, health, bar scan, party rows, and capture intervals.
function frame([capturedAt,[x,y,cameraAngle],current,bars,ocr],i){
 const frameId=i+66, stamp={capturedAt,session,frameId};
 return {frameId,session,timestamp:capturedAt,map:{map:'Teyvat',x,y,cameraAngle},ocr,
  hud:{captureStamp:{...stamp,source:'game-capture-start'},world:true,groundControls:true,climbing:false,
   objectives:[],health:{current,max:4015},enemyBars:bars,enemyBarDiagnostic:{fieldCandidates:bars},
   enemyBarObservation:{...stamp,version:1,kind:'normal-ground-enemy-observation-v1',
    state:bars.length?'threat':'clear',acceptedCount:bars.length,candidateCount:bars.length}}};
}

// The recording ends in an inventory pause. Simulate what could come
// back after a recovery turn. Stop exactly when slot 2 would be pressed.
async function replay({afterX=903,lostLabel=false,repeats=true}={}){
 const frames=captures.map(frame),events=[];
 for(let i=5;i<10;i++){
  const bars=i===5||repeats?[{...captures[0][3][0],x:afterX}]:[];
  const [, [x,y,yaw],hp,,ocr]=captures[4];
  frames.push(frame([i*500,[x,y,yaw-10],hp,bars,ocr],i));
 }
 let index=0,t=0;
 const io={now:()=>t,checkStop:()=>{},original:()=>true,session,aimed:true,
  sleep:async ms=>{t+=ms;},
  observe:async()=>{const o=frames[++index];assert.ok(o&&o.timestamp>=t);t=o.timestamp;return o;},
  key:(key,o)=>{events.push([key,o.frameId]);throw Error('End replay at slot selection');},
  levelAt:(o,x,y,level)=>{
   if(lostLabel&&o.frameId>66)return null;
   const crop=crops[o.frameId];
   if(!crop)return null;
   const {left,top,rows}=crop;
   assert.deepEqual([Math.round(x-80),Math.round(y-27)],[left,top]);
   return localLevel(rows,left,top,level);
  },
  turn:(dx,o)=>events.push([dx,o.frameId]),
  eligible:o=>tower.candidate(o,io),towerCandidate:o=>tower.candidate(o,io),
  emptyField:o=>emptyField(o,t,session,io.original),
  runTower:(o,i,deadline,followLabel)=>tower.run(o,i,{...io,deadline,followLabel})
 };
 const result=await fieldSequence(frames[0],{...io,encounterDeadline:35000});
 return {events,...result};
}

const recoveryTurn=[-105,70];
test('lost archer bar after melee turns toward Lv. 1, confirms twice and selects Amber',async()=>{
 const result=await replay();
 assert.equal(result.error,'End replay at slot selection');
 assert.deepEqual(result.events,[recoveryTurn,['VK_2',72]]);
 assert.equal(result.approachBudget.turns,1);
});
test('without the same level in the last ground frame there is no turn',async()=>{
 const result=await replay({lostLabel:true});
 assert.deepEqual(result.events,[]);
 assert.match(result.error,/did not repeat/);
});
test('another bar appearing away from the tracked label cannot authorize a shot',async()=>{
 const result=await replay({afterX:1090});
 assert.deepEqual(result.events,[recoveryTurn]);
 assert.match(result.error,/did not follow/);
});
test('one bar after tracking is insufficient to select Amber',async()=>{
 const result=await replay({repeats:false});
 assert.deepEqual(result.events,[recoveryTurn]);
 assert.match(result.error,/did not repeat/);
});
