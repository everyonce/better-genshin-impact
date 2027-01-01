const test=require('node:test');
const assert=require('node:assert/strict');
const guard=require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/act-two-journal-recovery.js');

// What Kaeya saw when he parked in the quest journal at the gate.
const labels=[
 ["In Progress",135,27],
 ["Archon Quests",150,117],
 ["Unexpected Encounter",876,123],
 ["Prologue: Act II",188,206],
 ["Talk to Paimon",924,252],
 ["Unexpected Encounter",188,268]
];

function page(){
 const session='gate',frameId=355,timestamp=1200;
 return {session,frameId,timestamp,map:null,ocr:labels.map(([text,x,y])=>({text,x,y})),
  hud:{journal:true,world:false,captureStamp:{session,frameId,source:'game-capture-start',capturedAt:1000}}};
}

test('recognize the selected Archon Quest at the start of a new lap',()=>{
 assert.ok(guard.ready(page(),1300,'gate',true,true));
 assert.equal(guard.ready(page(),1300,'gate',true),false); // Unrelated recovery.
 assert.equal(guard.ready(page(),1300,'gate',false,true),false); // Wrong account.
 assert.equal(guard.ready(page(),2001,'gate',true,true),false);
 assert.equal(guard.ready(page(),1300,'other',true,true),false);
});

test('keep the menu open if either column of the quest page is missing',()=>{
 for(let i=0;i<labels.length;i++){
  const image=page();
  image.ocr.splice(i,1);
  assert.equal(guard.ready(image,1300,'gate',true,true),false,labels[i][0]);
 }
});
