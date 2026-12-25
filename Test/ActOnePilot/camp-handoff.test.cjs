const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {approach}=require('./camp-replay.cjs');
const root=path.resolve(__dirname,'../../BetterGenshinImpact/User/JsScript/ActOnePilot');
const row=(text,x,y,width=200,height=32)=>({text,x,y,width,height});

// Kaeya faces a close melee target until the fake game receives an attack.
// Only an inventory input changes the scene to the verified Weapons screen.
function camp(i,inputs){
    const inventory=inputs.includes('VK_B'), alive=!inventory&&!inputs.includes('attack');
    const enemyBars=alive?[{x:890,y:495,width:106,height:8,rectangularity:.97}]:[];
    const screen=inventory?[
        row('Weapons',140,30,98),row('Weapons 10/2000',1600,30),row('Dull Blade',1400,120)
    ]:[row('Kaeya',1675,445)];
    if(!alive&&!inventory)screen.push(row('Character EXP × 10',300,500));
    return {
        frameId:i,map:inventory?null:{map:'Teyvat',x:-1177,y:2200,cameraAngle:0},
        ocr:[...screen,row('UID: '+'1'.repeat(9),1770,1060)],
        hud:{
            world:!inventory,health:inventory?null:{current:4015,max:4015},
            dialogueReady:false,choice:false,journal:false,bigMap:false,climbing:false,auto:false,
            groundControls:!inventory,objectives:[],captureStamp:{source:'game-capture-start'},
            enemyBars,enemyBarDiagnostic:{fieldCandidates:enemyBars},
            enemyBarObservation:{version:1,kind:'normal-ground-enemy-observation-v1',
                state:alive?'threat':'clear',acceptedCount:enemyBars.length,candidateCount:enemyBars.length}
        }
    };
}

test('watchtower approach attacks before opening inventory and returns one parked encounter',async()=>{
    const {inputs,status,receipt,held}=await approach(root,camp,{stream:true});
    assert.equal(status,'stopped',receipt.details.reason);
    assert.deepEqual(inputs,['attack','VK_B']);
    assert.deepEqual(held,[]);
    const result=receipt.details.result;
    assert.equal(result.interruptedWalk.fieldFrameId+1,result.entryFrameId);
    assert.equal(result.nativeReturned,true);
    assert.equal(result.pauseVerified,true);
    const {files,startedAt,preparation}=receipt.details.inputEvents[0];
    assert.ok(preparation.beginAt<=startedAt);
    assert.deepEqual(Object.keys(preparation.files),Object.keys(files));
    for(const times of Object.values(preparation.files))assert.ok(Object.values(times).every(t=>t>=0));
    for(const name of ['mission.js','world-inventory.js','act-two-native-combat.js','gate-tower-combat.js'])
        assert.ok(files[name],name);
});

for(const [scene,edit,options] of [
    ['Stop after contact',null,{stopAt:2}],
    ['no approved plan',null,{approval:'absent'}],
    ['used plan',null,{approval:'used'}],
    ['no request flag',null,{request:{fightOnContact:undefined}}],
    ['walk short of time',null,{request:{deadlineMs:25000}}],
    ['sighting off the firing lane',o=>{if(o.map)o.map.x+=30}],
    ['moved on contact',o=>{if(o.frameId===2)o.map.y+=5}],
    ['lost HP',o=>{if(o.frameId===2)o.hud.health.current=2000}],
    ['enemy count mismatch',o=>{if(o.frameId===2)o.hud.enemyBarObservation.acceptedCount++}],
    ['interaction in a melee fight',o=>{if(o.frameId===2)o.hud.interact=true}],
    ['combat entry capture failed',o=>{if(o.frameId===2)throw Error('Capture lost')}]
]){
    test(scene+' parks without attacking',async()=>{
        const changed=(i,inputs,request)=>{
            const o=camp(i,inputs);
            // Simulate just the loss of the combat entry capture.
            if(edit&&(i!==2||request.step==='actTwoFieldCombat'))edit(o);
            return o;
        };
        const {inputs,held,receipt}=await approach(root,changed,options);
        assert.deepEqual(inputs,['VK_B']);
        assert.deepEqual(held,[]);
        assert.equal(receipt.details.result.pauseVerified,true);
    });
}

test('fights and parks at the tower before a teleport',async()=>{
    const {status,inputs,receipt,held}=await approach(root,camp,{request:{groundHandoff:'park'}});
    const r=receipt.details.result;
    assert.equal(status,'stopped');
    assert.deepEqual(inputs,['attack','VK_B']);
    assert.deepEqual(held,[]);
    assert.ok(r.nativeReturned&&r.pauseVerified&&r.interruptedWalk);
    assert.equal(r.worldArrival,undefined);
});

for(const request of [
    {fightOnContact:false}, {groundHandoff:'other'}, {talkTo:'Katheryne'},
    {waypoints:[{map:'Teyvat',x:-1120,y:2190}]}
]){
    test('rejects out-of-scope combat request '+JSON.stringify(request),async()=>{
        const r=await approach(root,camp,{request});
        assert.equal(r.status,'rejected');
        assert.deepEqual(r.inputs,[]);
    });
}
