const test=require('node:test'), assert=require('node:assert/strict');
const {tryRelease}=require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/gate-tower-combat.js');
const [charged,staggered,counter]=require('./fixtures/sight-before-release.json');

// Reproduce the stale grant. The enemy hit Amber between these two recorded sights.
async function fire(source,fresh,{duration=25,stop=()=>{},deadline=1000,sourceAt=0}={}){
 let now=375,down=false,check;
 const sent=await tryRelease({frameId:source.frame,hud:{captureStamp:{capturedAt:sourceAt}}},source.target,{
  now:()=>now,deadline,
  readSight:()=>{now+=duration;return fresh;},
  checkStop:stop,record:c=>check=c,
  pressMouse:async guard=>{now+=5;guard();down=true;}
 });
 assert.equal(sent,down);
 return check;
}

test('cancel the charged shot if the new frame shows Amber out of the sight',async()=>{
 const check=await fire(charged,staggered);
 assert.equal(check.reason,'lost_sight');
 assert.ok(!check.approvedAt);
});
test('send a shot when the final view agrees with the decision',async()=>{
 for(const shot of [charged,counter]){
  const check=await fire(shot,shot);
  assert.equal(check.approvedAt,405);
  assert.equal(check.reason,undefined);
 }
});
test('reject camera kick, an absent bar, or a second possible target',async()=>{
 const bar=counter.bars[0];
 for(const bars of [[],[{...bar,left:bar.left+50}],[bar,{...bar,left:bar.left-100}]]){
  const check=await fire(counter,{sight:true,bars});
  assert.equal(check.reason,'target_moved');
  assert.ok(!check.approvedAt);
 }
});
test('reacquire after a slow final capture or an expired grant',async()=>{
 for(const opts of [{duration:101},{sourceAt:-900}]){
  const check=await fire(counter,counter,opts);
  assert.equal(check.reason,'late_capture');
  assert.ok(!check.approvedAt);
 }
});
test('do not absorb STOP or start a press when the deadline is too close',async()=>{
 await assert.rejects(fire(counter,counter,{stop(){throw Error('STOP');}}),/STOP/);
 await assert.rejects(fire(counter,counter,{deadline:450}),/deadline/);
});
