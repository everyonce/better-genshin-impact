const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {approach,camp,towerFight}=require('./camp-replay.cjs');
const root=path.resolve(__dirname,'../../BetterGenshinImpact/User/JsScript/ActOnePilot');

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

for (const charging of [true,false]){
    test(charging ? 'a warning followed by a rush' : 'a warning with nobody in sight', async()=>{
        function onTheRoad(n,inputs){
            const o=camp(n,inputs);
            if(!o.map)return o;
            Object.assign(o.map,{x:-1180,y:2201,cameraAngle:327});
            o.ocr.push({text:'2',x:1854,y:349},{text:'Amber',x:1684,y:342});
            if(n===1||!charging&&!inputs.length){
                const x=461.5,y=487.5;
                const h=o.hud;
                h.enemyBars=[];
                Object.assign(h.enemyBarObservation,{
                    state:'ambiguous',reason:'unanchored_bar_shaped_components',acceptedCount:0
                });
                h.hostileDirectionArrow={kind:'single-hostile-direction-arrow',side:'left',x,y};
                h.enemyBarDiagnostic.fieldCandidates=[{x,y,width:13,height:11,rectangularity:.475}];
            }
            return o;
        }
        const {inputs,receipt,held}=await approach(root,onTheRoad);
        assert.deepEqual(inputs,charging?['attack','VK_B']:['VK_B']);
        if(charging){
            const {entryFrameId,interruptedWalk}=receipt.details.result;
            assert.equal(interruptedWalk.warningFrameId,1);
            assert.equal(interruptedWalk.fieldFrameId,2);
            assert.equal(entryFrameId,3);
        }
        assert.deepEqual(held,[]);
    });
}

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

const resume={stream:true,request:{resumeAfterTower:true}};
test('leave the tower on foot as soon as Kaeya can see clear ground',async()=>{
    const resumed=await approach(root,towerFight(),resume);
    assert.equal(resumed.status,'stopped',resumed.receipt.details.reason);
    assert.deepEqual(resumed.inputs,['attack','VK_2','VK_R','VK_LBUTTON','VK_R','VK_3']);
    assert.deepEqual(resumed.held,[]);
    const result=resumed.receipt.details.result;
    assert.equal(result.gateTower.assessment,'defeat');
    assert.equal(result.pauseVerified,undefined);
    assert.equal(result.clearAfterTower.frameId,result.afterFrameId+1);
    assert.equal(result.clearAfterTower.frameId,resumed.receipt.frameId);

    const parked=await approach(root,towerFight());
    assert.ok(parked.receipt.details.result.pauseVerified);
    // The restored Kaeya view and one receipt image suffice.
    assert.ok(parked.observations.length>resumed.observations.length);
    const stopped=await approach(root,towerFight(),{...resume,stopAt:result.clearAfterTower.frameId});
    assert.ok(stopped.receipt.details.result.pauseVerified);
    assert.equal(stopped.inputs.at(-1),'VK_B');
});

for(const [reason,edit] of [
    ['incoming attack',o=>{o.hud.hostileDirectionArrow=true}],
    ['injury',o=>{o.hud.health.current--}],
    ['lost roster',o=>{o.ocr=o.ocr.filter(r=>r.text!=='Kaeya')}],
    ['motion',o=>{o.map.x-=2}],
    ['capture failed',()=>{throw Error('No terminal image')}]
])test(reason+' on the way out of combat opens inventory',async()=>{
    const camp=towerFight();
    let checked=false;
    function scene(i,inputs,request){
        const o=camp(i,inputs);
        if(!checked&&request.mission==='navigation'&&inputs.includes('VK_3')){
            checked=true;
            edit(o);
        }
        return o;
    }
    const {held,receipt,inputs}=await approach(root,scene,resume);
    assert.ok(checked);
    assert.equal(receipt.details.result.clearAfterTower,undefined);
    assert.equal(receipt.details.result.pauseVerified,true);
    assert.equal(inputs.at(-1),'VK_B');
    assert.deepEqual(held,[]);
});

for(const request of [
    {resumeAfterTower:true,groundHandoff:'park'},
    {resumeAfterTower:true,fightOnContact:undefined}, {resumeAfterTower:false},
    {fightOnContact:false}, {groundHandoff:'other'}, {talkTo:'Katheryne'},
    {waypoints:[{map:'Teyvat',x:-1120,y:2190}]}
]){
    test('rejects out-of-scope combat request '+JSON.stringify(request),async()=>{
        const r=await approach(root,camp,{request});
        assert.equal(r.status,'rejected');
        assert.deepEqual(r.inputs,[]);
    });
}

// The first enemy is visible before Kaeya can walk. His first action is combat.
test('continue past the archer even when the first step starts in combat',async()=>{
    const opening={...resume.request,mission:'questStep',step:'actTwoFieldCombat',entryScene:'world',
        expectedFrameId:1,deadlineMs:35000};
    const fought=await approach(root,towerFight(),{stream:true,request:opening});
    const result=fought.receipt.details.result;
    assert.equal(fought.status,'stopped',fought.receipt.details.reason);
    assert.equal(result.entryFrameId,fought.request.expectedFrameId+1);
    assert.equal(result.interruptedWalk,undefined);
    assert.equal(result.defeatConfirmed,true);
    assert.deepEqual(fought.inputs,['attack','VK_2','VK_R','VK_LBUTTON','VK_R','VK_3']);
    assert.equal(result.clearAfterTower.frameId,fought.receipt.frameId);
    assert.deepEqual(fought.held,[]);

    // Invalid destinations and competing goals must be rejected before any input.
    for(const change of [{waypoints:[]},{deadlineMs:30000},{groundHandoff:'park'},
        {entryScene:'inventory'},{objective:'Something else'},{talkTo:'Katheryne'},{fightOnContact:true}]){
        const refused=await approach(root,towerFight(),{stream:true,request:{...opening,...change}});
        assert.equal(refused.status,'rejected',JSON.stringify(change));
        assert.deepEqual(refused.inputs,[]);
    }
});

const hut = {map:'Teyvat', x:-1478.27, y:2195.04};
const byHut = (i, inputs) => {
    const frame = camp(i, inputs);
    if (frame.map) Object.assign(frame.map, {x:hut.x + 4, y:hut.y - 7});
    return frame;
};

test('begin defending the hill camp in the same walk that saw the enemy', async () => {
    const {inputs, held, receipt, status} = await approach(root, byHut, {
        stream:true, request:{waypoints:[hut]}
    });
    assert.equal(status, 'stopped', receipt.details.reason);
    assert.deepEqual(inputs, ['attack', 'VK_B']);
    assert.deepEqual(held, []);
    const result = receipt.details.result;
    assert.equal(result.entryFrameId, result.interruptedWalk.fieldFrameId + 1);

});

test('a second sighting outside the hill camp leaves Kaeya parked', async () => {
    const {inputs, held} = await approach(root, (i, inputs, request) => {
        const frame = byHut(i, inputs);
        if (request.step === 'actTwoFieldCombat' && frame.map) frame.map.x = hut.x + 35.1;
        return frame;
    }, {stream:true, request:{waypoints:[hut]}});
    assert.deepEqual(inputs, ['VK_B']);
    assert.deepEqual(held, []);
});
