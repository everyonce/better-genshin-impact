const test=require('node:test'), assert=require('node:assert/strict');
const mission=require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/mission.js');
const engine=require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/engine.js');
const request={id:'mission-'+ 'c'.repeat(32),session:'street',mission:'questStep',step:'namedWaypointRelook',
    expectedFrameId:57,createdAt:1000,talkTo:'Katheryne',expectedUid:'693306810',waypoints:[{map:'Teyvat',x:-913.51,y:2232.67}]};
function frame(id,time,angle,state='ambiguous') {
    const stamp={session:'street',frameId:id,capturedAt:time};
    return {session:'street',frameId:id,timestamp:time,map:{map:'Teyvat',x:-908.1582,y:2242.0254,cameraAngle:angle},
        ocr:[{text:'UID: 693306810',x:1700,y:1050}],hud:{world:true,groundControls:true,enemyBars:[],
            health:{current:3809,max:4015},captureStamp:{...stamp,source:'game-capture-start'},enemyBarObservation:{...stamp,
                kind:'normal-ground-enemy-observation-v1',version:1,state,reason:'unanchored_bar_shaped_components',
                acceptedCount:0,candidateCount:state==='clear'?0:1}}};
}
function run(source,after,req=request) {
    let t=1000;
    const inputs=[];
    const api={now:()=>t,rotate:async(dx,guard)=>{guard();inputs.push(dx);},sleep:async(ms)=>{t+=ms;}};
    return {inputs,result:mission.runQuestStep(req.step,source,api,async()=>after,req)};
}
test('the recorded street pose turns once toward the named booth and verifies a new measured view',async()=>{
    const p=run(frame(58,1000,27),frame(59,1180,59,'clear'));
    const result=await p.result;
    assert.equal(result.measuredClear,true);assert.equal(result.waypoint,request.waypoints[0]);
    assert.equal(p.inputs.length,1);assert(p.inputs[0]>250&&p.inputs[0]<280);
    for(const after of [frame(59,1180,27,'clear'),frame(59,1180,59),frame(59,1180,59,'threat'),
            frame(58,1000,59,'clear')]){
        const a=run(frame(58,1000,27),after);
        assert.equal((await a.result).measuredClear,false);assert.equal(a.inputs.length,1);
    }
});
test('only the fresh ambiguous original field may turn; aligned cameras hold',async()=>{
    for(const change of [s=>s.hud.enemyBarObservation.state='threat',s=>s.hud.enemyBarObservation.acceptedCount=1,
            s=>s.hud.choice=true,s=>s.hud.world=false,s=>s.hud.hostileDirectionArrow={side:'right'},
            s=>s.ocr=[],s=>s.hud.captureStamp.frameId=1,s=>s.hud.health.current=100,s=>s.map.cameraAngle=NaN]){
        const s=frame(58,1000,27);change(s);const a=run(s,null);
        await assert.rejects(a.result);assert.deepEqual(a.inputs,[]);
    }
    const a=run(frame(58,1000,59),null);assert.equal((await a.result).turnSent,false);assert.deepEqual(a.inputs,[]);
});
test('native request validation joins one finite Teyvat target, named NPC and expected UID',()=>{
    const check=r=>engine.validate(r,'street',57,{},1000);
    assert.equal(check(request),null);
    for(const change of [{waypoints:[]},{waypoints:[...request.waypoints,...request.waypoints]},{waypoints:[{x:Infinity,y:0,map:'Teyvat'}]},
            {waypoints:[{...request.waypoints[0],attack:true}]},{talkTo:''},{expectedUid:'wrong'},{step:'worldInventory'}])
        assert(check({...request,...change}));
});

const temple={map:'Teyvat',x:-1390.082,y:1647.763};
const grid={...request,step:'explorationWaypointRelook',objective:'Explore for Adventure Rank',waypoints:[temple],deadlineMs:5000};
delete grid.talkTo;
function gridFrame(id,time,angle,state='ambiguous'){
    const o=frame(id,time,angle,state);
    o.map={map:'Teyvat',x:-1427.4238,y:1661.8262,cameraAngle:angle};
    o.hud.objectives=[];o.hud.enemyBarDiagnostic={fieldCandidates:[{x:945.5,y:277,width:11,height:6,rectangularity:.16}]};
    if(state==='threat'){o.hud.enemyBars=[{x:900,y:400,width:65,height:5}];
        Object.assign(o.hud.enemyBarObservation,{acceptedCount:1,candidateCount:1,reason:'outdoor_bar_candidates'});}
    return o;
}
function gridRun(before,stationary,after,req=grid){
    let t=before.timestamp,updates=Array.isArray(stationary)?stationary:[stationary,after],inputs=[];
    const api={now:()=>t,rotate:async(dx,guard)=>{guard();inputs.push(dx);},
        resetGateView:async(o,guard)=>{guard();inputs.push('reset');},
        lowerCityView:async(o,guard)=>{guard();inputs.push('lower');},sleep:async ms=>{t+=ms;}};
    return {inputs,result:mission.runQuestStep(req.step,before,api,async()=>{
        const next=updates.shift();t=Math.max(t,next.timestamp);return next;},req)};
}
test('coming off the bridge, wait for an empty tracker after a letter flickers',async()=>{
    const req={...grid,waypoints:[{map:'Teyvat',x:-925.9,y:2233.1}]};
    function crossing(change){
        const [start,...frames]=[1000,1240,1480,1850].map((t,i)=>{
            const o=gridFrame(58+i,t,220.5,'clear');
            Object.assign(o.map,{x:-938.3,y:2226.8});
            return o;
        });
        start.hud.objectives=['A'];
        if(change)change(start,...frames);
        return gridRun(start,frames,null,req);
    }

    const run=crossing();
    assert.equal((await run.result).sourceFrameId,60);
    assert.deepEqual(run.inputs,['lower']);
    for(const change of [
        start=>start.hud.objectives=['Talk to Katheryne'],
        (_,reread)=>reread.hud.objectives=['A'],
        (_,reread)=>reread.map.x+=1.5,
        (_,reread)=>reread.hud.captureStamp.capturedAt=1000,
        (_,reread,second)=>second.hud.objectives=['A'],
        (_,reread,second)=>second.hud.hostileDirectionArrow={}
    ]){
        const attempt=crossing(change);
        await assert.rejects(attempt.result);
        assert.deepEqual(attempt.inputs,[]);
    }
});
test('take a lower view on the way out of camp even if the skyline flickers clear',async()=>{
    const req={...grid,lowerReturnView:true,waypoints:[{map:'Teyvat',x:-1162,y:2195}]};
    const validate=r=>engine.validate(r,'street',57,{},1000);
    assert.equal(validate(req),null);
    assert(validate({...req,lowerReturnView:false}));
    assert(validate({...request,lowerReturnView:true}));
    function still(i,t,state='clear'){
        const f=gridFrame(i,t,171.5,state);
        Object.assign(f.map,{x:-1167,y:2195});
        return f;
    }
    const start=still(58,1000),pair=still(59,1160),end=still(60,1530);
    const run=gridRun(start,pair,end,req);
    assert.equal((await run.result).measuredClear,true);
    assert.deepEqual(run.inputs,['lower']);
    const towardCamp={...req,waypoints:[{map:'Teyvat',x:-1174,y:2196.8}]};
    for(const refuse of [gridRun(start,pair,end,towardCamp),gridRun(start,still(59,1160,'threat'),end,req)]){
        await assert.rejects(refuse.result);
        assert.deepEqual(refuse.inputs,[]);
    }
});
test('recenter before approaching the camp from the gate',async()=>{
    const req={...grid,waypoints:[{map:'Teyvat',x:-1148,y:2193}]};
    function scene(i,t,scan='clear'){
        const f=gridFrame(i,t,355,scan);
        Object.assign(f.map,{x:-1120.63,y:2190.83});
        return f;
    }
    const gate=()=>scene(59,1160);
    const start=scene(58,1000);

    // The gate's gold trim read as FE and then F in the tracker crop.
    start.hud.objectives=['FE'];
    const fragment=gate();
    fragment.hud.objectives=['F'];
    for(const tracker of [[],['F'],['Talk to Kaeya'],undefined]){
        const after=scene(60,2300);
        after.hud.objectives=tracker;
        const still=scene(61,2520);
        still.hud.objectives=tracker;
        const run=gridRun(start,[fragment,after,still],null,req);
        assert.equal((await run.result).gateVerifiedAfterReset,tracker?.length===0);
        assert.deepEqual(run.inputs,['reset']);
    }
    for(const tracker of [['Talk to Kaeya'],['Defeat all opponents 0/3'],['F','E'],[5]]){
        fragment.hud.objectives=tracker;
        const run=gridRun(start,fragment,null,req);
        await assert.rejects(run.result);
        assert.deepEqual(run.inputs,[]);
    }
    // After recentering, the first level view still printed a small "2".
    fragment.hud.objectives=['D'];
    const level=scene(60,2300);
    level.hud.objectives=['2'];
    for(const change of [null,
            o=>o.map.x+=1.1, o=>o.map.cameraAngle+=6, o=>o.hud.health.current--,
            o=>o.session='unrelated',o=>o.hud.captureStamp.capturedAt-=500,o=>o.hud.objectives=['D']]){
        const again=scene(61,2540);
        change?.(again);
        const reread=gridRun(start,[fragment,level,again],null,req);
        const result=await reread.result;
        assert.deepEqual(reread.inputs,['reset']);
        assert.equal(result.gateVerifiedAfterReset,!change);
        assert.equal(result.trackerRecheckFrame,60);
        assert.equal(result.frameId,61);
    }
    level.ocr.push({text:'2',x:100,y:245,height:12});
    const realCounter=await gridRun(start,[fragment,level],null,req).result;
    assert.equal(realCounter.gateVerifiedAfterReset,false);
    assert.equal(realCounter.trackerRecheckFrame,undefined);

    // In a low view of the same platform it read "2", then "27".
    start.hud.objectives=['2'];
    fragment.hud.objectives=['27'];
    const reset=gridRun(start,fragment,scene(60,2300),req);
    assert.equal((await reset.result).gateVerifiedAfterReset,true);
    assert.deepEqual(reset.inputs,['reset']);
    fragment.ocr.push({text:'27',x:100,y:224,height:10});
    const counter=gridRun(start,fragment,null,req);
    await assert.rejects(counter.result);
    assert.deepEqual(counter.inputs,[]);
    start.hud.objectives=[];
    for(const scan of ['clear','threat','ambiguous']){
        const after=scene(60,2300,scan);
        after.map.cameraAngle=30; // The reset can turn to face along the character's heading.
        const run=gridRun(start,gate(),after,req);
        const r=await run.result;
        assert.deepEqual(run.inputs,['reset']);
        assert.equal(r.gateVerifiedAfterReset,scan!=='ambiguous');
        assert.equal(r.measuredClear,scan==='clear');
        assert.equal(r.viewChanged,undefined);
    }
    const moved=gate(),turned=gate(),prompt=gate(),warned=gate();
    moved.map.x+=5;
    turned.map.cameraAngle+=25;
    prompt.hud.interact=true;
    warned.hud.hostileDirectionArrow={};
    for(const pair of [moved,turned,prompt,warned,scene(59,1160,'ambiguous'),scene(59,1160,'threat')]){
        const run=gridRun(start,pair,null,req);
        await assert.rejects(run.result);
        assert.deepEqual(run.inputs,[]);
    }
});
for(const [name,x,y,angle,tx,ty,selected,fragment] of [
    ['Katheryne under the canopy',-913.6,2233.7,64,-913.51,2232.67,'Katheryne'],
    ['leaving the guild',-914.1875,2233.36,328,-920,2237,'Katheryne'],
    ['a second look under the canopy',-914.6,2232.8,154,-920,2237,'Katheryne',
        {x:495.5,y:424,width:5,height:6,rectangularity:0}],
    ['arriving from the bridge',-937.7,2227.4,228.5,-925.9,2233.1],
    ['NPC by the oven',-872.8,2275.2,54,-882.15,2262.4,'Mikhail'],
    ['Alfry',-844.9,2224.4,48.5,-852,2225,'Alfry'],
    ['the banner by the windmill',-832.1,2215.7,105,-830.4,2207.31],
    ['the rail above the fountain',-875.4,2272,52,-882.15,2262.4],
    ['guild stairs',-918,2235,326,-920,2237],
    ['sunset over the city walls',-1121.9,2190.8,176,-1120.64,2190.83],
    ['skyline on returning from the tower',-1126,2190.5,180.5,-1120.64,2190.83],
    ['the ridge beside the camp',-1180.1,2201.4,137,-1174,2196.8,null,
        {x:1883.5,y:221.5,width:33,height:5,rectangularity:.57421875}],
    ['standing on the waypoint',-1120.64,2190.83,176,-1120.64,2190.83]
])test('get a clear view of the ground at '+name,async()=>{
    const req = {...grid,waypoints:[{map:'Teyvat',x:tx,y:ty}]};
    function desk(id,time,state){
        const f = gridFrame(id,time,angle,state);
        Object.assign(f.map,{x,y});
        if(fragment) f.hud.enemyBarDiagnostic.fieldCandidates=[{...fragment}];
        if(selected) {
            f.hud.interact=true;
            f.ocr.push({text:'F',x:1094,y:518,height:42},{text:selected,x:1211,y:519,height:43});
        }
        return f;
    }
    if(name==='arriving from the bridge'){
        const sun=(i,t)=>desk(i,t,'clear');
        const approach=gridRun(sun(58,1000),sun(59,1160),sun(60,1500),req);
        assert.equal((await approach.result).measuredClear,true);
        assert.deepEqual(approach.inputs,['lower']);
    }
    if(name==='leaving the guild'){
        // The camera faced Katheryne at 228 degrees after saying goodbye.
        function counter(id,t){
            const f=desk(id,t,'clear');
            f.map.cameraAngle=228;
            return f;
        }
        const fresh=gridRun(counter(58,1000),counter(59,1160),counter(60,1500),req);
        assert.equal((await fresh.result).measuredClear,true);
        assert.deepEqual(fresh.inputs,['lower']);
        for(const change of [
            f=>{f.ocr.at(-1).text='Cyrus';},
            f=>{f.hud.hostileDirectionArrow={};},
            f=>{f.map.x-=3;}
        ]){
            const pair=counter(59,1160);
            change(pair);
            const refused=gridRun(counter(58,1000),pair,counter(60,1500),req);
            await assert.rejects(refused.result);
            assert.deepEqual(refused.inputs,[]);
        }
    }
    for (const scene of ['clear','ambiguous','turned','bar',...(selected?['different npc']:[])]) {
        const pair = desk(59,1160), after = desk(60,1500,scene==='ambiguous'?'ambiguous':'clear');
        if (scene==='different npc') pair.ocr.at(-1).text='Cyrus';
        if (scene==='turned') after.map.cameraAngle += 15;
        if (scene==='bar') Object.assign(pair.hud.enemyBarDiagnostic.fieldCandidates[0],
            {width:50,height:5,rectangularity:.9});
        const check = gridRun(desk(58,1000),pair,after,req);
        if (scene==='bar'||scene==='different npc') {
            await assert.rejects(check.result);
            assert.deepEqual(check.inputs,[]);
        } else {
            const result = await check.result;
            assert.deepEqual(check.inputs,['lower']);
            assert.equal(result.measuredClear,scene==='clear');
            assert.equal(result.awaitSettledView===true,scene==='ambiguous');
        }
    }
});
for(const [name,x,y] of [['fountain',-882.15,2262.4],['curb',-869,2278]])
test('get a clear view after the city teleport before walking toward the '+name,async()=>{
    const req={...grid,waypoints:[{map:'Teyvat',x,y}]};
    function city(id,time,state){
        const f=gridFrame(id,time,53,state);
        Object.assign(f.map,{x:-867.68,y:2281.37});
        // Red roof above the two Fatui at sunset.
        f.hud.enemyBarDiagnostic.fieldCandidates=[{x:1121,y:232,width:6,height:4,rectangularity:.75}];
        return f;
    }
    for(const state of ['clear','threat','ambiguous']){
        const x=gridRun(city(58,1000),city(59,1160),city(60,1400,state),req);
        const result=await x.result;
        assert.deepEqual(x.inputs,['lower']);assert.equal(result.loweredCityView,true);
        assert.equal(result.measuredClear,state==='clear');assert.equal(result.viewChanged,state!=='ambiguous');
    }
    const departure=(pair,end=city(60,1500,'clear'))=>gridRun(city(58,1000,'clear'),pair,end,req);
    const clear=departure(city(59,1160,'clear'));
    assert.equal((await clear.result).measuredClear,true);
    assert.deepEqual(clear.inputs,['lower']);
    const warned=city(59,1160,'clear');
    warned.hud.hostileDirectionArrow={};
    const turned=city(59,1160,'clear');
    turned.map.cameraAngle+=20;
    for(const newer of [city(59,1160,'threat'),warned,turned]){
        const attempt=departure(newer);
        await assert.rejects(attempt.result);
        assert.deepEqual(attempt.inputs,[]);
    }
    const start=city(58,1000),diagonal={x:1335,y:465,width:24,height:18,rectangularity:.36};
    start.hud.enemyBarDiagnostic.fieldCandidates=[diagonal];
    const moved=gridRun(start,city(59,1160),city(60,1400,'clear'),req);
    assert.equal((await moved.result).measuredClear,true);
    diagonal.x=1448; // A possible warning on the HUD ring still vetoes the look.
    const pair=city(59,1160);
    if(name==='curb')start.map.cameraAngle=pair.map.cameraAngle=69;
    const stopped=gridRun(start,pair,null,req);
    assert.equal((await stopped.result).turnSent,false);assert.deepEqual(stopped.inputs,[]);
});
test('wait for the idle heading to settle beside the fruit stand',async()=>{
    const req={...grid,waypoints:[{map:'Teyvat',x:-912.3,y:2212.8}]};
    function play(edit){
        const readings=[295,300,295,295.5,295].map((angle,i)=>{
            const f=gridFrame(58+i,1000+500*i,angle,i===4?'clear':'ambiguous');
            Object.assign(f.map,{x:-911.1,y:2211.2});
            return f;
        });
        if(edit)edit(readings[2]);
        return gridRun(readings.shift(),readings,null,req);
    }
    const good=play(), result=await good.result;
    assert.equal(result.measuredClear,true);
    assert.equal(result.sourceFrameId,61);
    assert.deepEqual(good.inputs,['lower']);
    for(const edit of [
        o=>o.map.x+=1.5,o=>o.hud.health.current-=1,o=>o.map.cameraAngle+=5,
        o=>o.hud.hostileDirectionArrow={},o=>o.frameId--
    ]){
        const bad=play(edit);
        await assert.rejects(bad.result);
        assert.deepEqual(bad.inputs,[]);
    }
});
test('a clear second capture completes the look without input',async()=>{
    for(const first of ['clear','ambiguous']){
        const a=gridFrame(58,1000,19,first), b=gridFrame(59,1150,19,'clear');
        const trip=gridRun(a,b,null), result=await trip.result;
        assert.deepEqual(trip.inputs,[]);
        assert.equal(result.measuredClear,true);
        assert.equal(result.turnSent,false);
        assert.equal(result.sourceFrameId,a.frameId);
        assert.equal(result.frameId,b.frameId);
    }
    const first=gridFrame(58,1000,19,'clear');
    for(const next of [gridFrame(59,1150,19),gridFrame(59,1150,19,'threat'),gridFrame(59,1150,25,'clear')]){
        const trip=gridRun(first,next,null);
        await assert.rejects(trip.result);
        assert.deepEqual(trip.inputs,[]);
    }
});
test('Temple waypoint behind stationary character admits one bounded camera turn and can reveal a hostile',async()=>{
    for(const state of ['clear','threat','ambiguous']){
        const x=gridRun(gridFrame(58,1000,18.5),gridFrame(59,1150,18.5),gridFrame(60,1400,112,state));
        const r=await x.result;assert.deepEqual(x.inputs,[750]);assert.equal(r.viewChanged,true);
        assert.equal(r.measuredClear,state==='clear');assert.equal(r.postScan,state);
        assert.equal(r.sourceFrameId,59);assert.equal(r.frameId,60);
    }
    const x=gridRun(gridFrame(58,1000,18.5),gridFrame(59,1150,18.5),gridFrame(60,1400,18.5,'clear'));
    assert.equal((await x.result).viewChanged,false);assert.deepEqual(x.inputs,[750]);
});
test('grid look refuses drifting, damaged, threatened or unmeasured source pairs and incomplete ownership',async()=>{
    for(const change of [
        o=>o.map.x+=1.7,o=>o.map.cameraAngle+=5,o=>o.hud.health.current-=20,o=>o.ocr=[],
        o=>o.hud.enemyBarDiagnostic.fieldCandidates=[],o=>o.hud.hostileDirectionArrow={side:'right'},
        o=>o.hud.enemyBarDiagnostic.fieldCandidates[0]={x:1451,y:428.5,width:14,height:9,rectangularity:.57},
        o=>o.hud.enemyBarDiagnostic.fieldCandidates[0]={x:1250,y:445,width:43,height:8,rectangularity:.75},
        o=>o.hud.interact=true,o=>o.hud.objectives=['Defeat all opponents'],o=>o.hud.health.current=2000]){
        const next=gridFrame(59,1150,18.5);change(next);
        const x=gridRun(gridFrame(58,1000,18.5),next,null);await assert.rejects(x.result);assert.deepEqual(x.inputs,[]);
    }
    const expired=gridRun(gridFrame(58,1000,18.5),gridFrame(59,1850,18.5),null,{...grid,deadlineMs:1000});
    await assert.rejects(expired.result);assert.deepEqual(expired.inputs,[]);
    const check=r=>engine.validate(r,'street',57,{},1000);assert.equal(check(grid),null);
    for(const patch of [{talkTo:'Bob'},{deadlineMs:5001},{objective:'Something else'},{expectedUid:''},{waypoints:[]},
        {waypoints:[temple,temple]},{waypoints:[{...temple,map:'Elsewhere'}]}])assert(check({...grid,...patch}));
});
