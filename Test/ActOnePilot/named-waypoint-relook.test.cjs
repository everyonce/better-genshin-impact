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
function gridRun(before,stationary,after,req=grid,driverDelay=0){
    let t=before.timestamp,updates=Array.isArray(stationary)?stationary:[stationary,after],inputs=[];
    const api={now:()=>t,rotate:async(dx,guard)=>{t+=driverDelay;guard();inputs.push(dx);},
        resetCamera:async(o,guard,street)=>{t+=driverDelay;guard();inputs.push(street==='gate'?'reset':'center');},
        lowerCityView:async(o,guard)=>{t+=driverDelay;guard();inputs.push('lower');},sleep:async ms=>{t+=ms;}};
    return {inputs,result:mission.runQuestStep(req.step,before,api,async()=>{
        const next=updates.shift();t=Math.max(t,next.timestamp);return next;},req)};
}
// Measured after saying goodbye. Pitching down exposed red roof tiles
// around the edge of the screen, where combat markers can also appear.
function guildRoof(id, time, angle=158.5, state='ambiguous'){
    const o=gridFrame(id,time,angle,state);
    Object.assign(o.map,{x:-914.16,y:2233.36});
    o.hud.interact=true;
    o.ocr.push({text:'F',x:1094,y:518,height:42},{text:'Katheryne',x:1211,y:519,height:43});
    if(state==='ambiguous'){
        o.hud.enemyBarDiagnostic.fieldCandidates=[
            {x:488,y:600.5,width:8,height:7,rectangularity:0},
            {x:465.5,y:626,width:7,height:6,rectangularity:.48}
        ];
        o.hud.enemyBarObservation.candidateCount=2;
    }
    return o;
}
const guildExit={...grid,waypoints:[{map:'Teyvat',x:-920,y:2237}],lookTowardGuildExit:true};

test('use the second Guild look to face the street',async()=>{
    const valid=r=>!engine.validate(r,'street',57,{},1000);
    assert(valid(guildExit));
    assert(!valid({...guildExit,lookTowardGuildExit:'yes'}));
    assert(!valid({...guildExit,lowerReturnView:true}));
    assert(!valid({...request,lookTowardGuildExit:true}));

    for(const state of ['clear','threat','ambiguous']){
        const post=guildRoof(60,1650,230,state);
        const run=gridRun(guildRoof(58,1000),guildRoof(59,1180),post,guildExit);
        const result=await run.result;
        assert.deepEqual(run.inputs,[750]);
        assert.equal(result.turnedTowardGuildExit,true);
        assert.equal(result.measuredClear,state==='clear');
        assert.equal(!!result.awaitSettledView,state==='ambiguous');
    }
    // An unchanged bearing on an otherwise clear image proves no turn.
    const still=guildRoof(60,1650,158.5,'clear');
    const {result}=gridRun(guildRoof(58,1000),guildRoof(59,1180),still,guildExit);
    assert.equal((await result).measuredClear,false);
    assert.equal((await result).turnedTowardGuildExit,false);

    // At sunset the request was sent for an obscured view. Both native
    // checks were clear, then the same roof returned on the very next frame.
    // Finish the requested look whether or not the fleck flickers.
    for (const first of ['clear','ambiguous']) {
        for (const second of ['clear','ambiguous']) {
            const run=gridRun(guildRoof(58,1000,87,first),guildRoof(59,1180,87,second),
                guildRoof(60,1650,14,'ambiguous'),guildExit);
            const result=await run.result;
            assert.equal(run.inputs.length,1);
            assert(run.inputs[0]<0);
            assert.equal(result.turnedTowardGuildExit,true);
            assert.equal(result.measuredClear,false);
        }
    }
    for (const changedView of [0,1]) {
        for (const change of [
            f=>f.hud.hostileDirectionArrow={},
            f=>f.map.y+=5,
            f=>f.ocr.pop(),
            f=>f.hud.health.current--,
            f=>f.hud.enemyBarObservation.state='threat'
        ]) {
            const pair=[guildRoof(58,1000,87,'clear'),guildRoof(59,1180,87,'clear')];
            change(pair[changedView]);
            const refused=gridRun(...pair,null,guildExit);
            await assert.rejects(refused.result);
            assert.deepEqual(refused.inputs,[]);
        }
    }
});

test('look across the street when looking down at the exit still shows the canopy',async()=>{
    const across={...grid,waypoints:guildExit.waypoints,lookAcrossGuildStreet:true};
    const valid=r=>!engine.validate(r,'street',57,{},1000);
    assert(valid(across));
    for(const other of ['lowerReturnView','lookTowardGuildExit'])assert(!valid({...across,[other]:true}));
    assert(!valid({...across,lookAcrossGuildStreet:'yes'}));

    for(const state of ['clear','threat','ambiguous']){
        for(const heading of [260,326]){
            const post=guildRoof(60,1650,heading,state);
            const run=gridRun(guildRoof(58,1000,326),guildRoof(59,1180,326),post,across);
            const result=await run.result,turned=heading===260;
            assert.equal(run.inputs.length,1);
            assert(run.inputs[0]<-650&&run.inputs[0]>=-750);
            assert.equal(result.turnedAcrossGuildStreet,turned);
            assert.equal(result.measuredClear,turned&&state==='clear');
            assert.equal(Boolean(result.awaitSettledView),turned&&state==='ambiguous');
        }
    }
    const wrongWay=gridRun(guildRoof(58,1000),guildRoof(59,1180),null,across);
    await assert.rejects(wrongWay.result);
    assert.deepEqual(wrongWay.inputs,[]);
});


test('verify the roof seam in both views of Katheryne',()=>verifyGuildWindow({orangePixels:2793}));
test('look past the awning after the walk to Katheryne is complete',async()=>{
    const counter={map:'Teyvat',x:-913.51,y:2232.67};
    const req={...grid,waypoints:[counter],talkTo:'Katheryne'};
    assert.equal(engine.validate(req,'street',57,{},1000),null);
    assert.notEqual(engine.validate({...req,talkTo:'Flora'},'street',57,{},1000),null);

    function views(){
        return [58,59,60].map((id,i)=>{
            const o=guildRoof(id,[1100,1400,2100][i],164.5,i<2?'ambiguous':'clear');
            Object.assign(o.map,{x:-914.79,y:2232.99});
            if(i<2){
                // Red embroidery on the banner to the left of the F prompt.
                o.hud.enemyBarDiagnostic.fieldCandidates=[
                    {x:480.5,y:462,width:5,height:4,rectangularity:1/24}
                ];
                o.hud.enemyBarObservation.candidateCount=1;
            }
            return o;
        });
    }
    const good=gridRun(...views(),req);
    assert.equal((await good.result).measuredClear,true);
    assert.deepEqual(good.inputs,['lower']);

    for(const view of [0,1]){
        const images=views();
        images[view].ocr.find(r=>r.text==='Katheryne').y+=30;
        const bad=gridRun(...images,req);
        await assert.rejects(bad.result,/no longer selected/);
        assert.deepEqual(bad.inputs,[]);
    }
});

test('verify the tent fringe in both views of Katheryne',()=>verifyGuildWindow({
    orangePixels:2258,fringe:{orangeCenterPixels:225,redPixels:739,unmatchedPixels:0}
}));

test('center the camera on arrival when Katheryne is under the canopy',async()=>{
    const target={x:-913.51,y:2232.67,map:'Teyvat'};
    const request={...grid,talkTo:'Katheryne',waypoints:[target]};
    function arrive(id,now){
        const v=guildRoof(id,now,160.5);
        // The roof seam in frame 595 at Katheryne's counter.
        v.hud.enemyBarDiagnostic.fieldCandidates[0]={
            x:474,y:660.5,width:16,height:11,rectangularity:.3,
            guildRoof:{session:v.session,frameId:id,capturedAt:v.hud.captureStamp.capturedAt,
                left:446,top:637,width:57,height:49,orangePixels:2704,
                fringe:{orangeCenterPixels:221,redPixels:1512,unmatchedPixels:0}}
        };
        return v;
    }
    const clear=guildRoof(60,1650,160.5,'clear');
    const pass=gridRun(arrive(58,1000),arrive(59,1180),clear,request);
    const result=await pass.result;
    assert.equal(result.measuredClear,true,result.reason);
    assert.equal(result.centeredGuildCamera,true);
    assert.deepEqual(pass.inputs,['center']); // No walking or F press.

    for(const change of [
        v=>{v.ocr.find(r=>r.text==='Katheryne').text='Margaret';},
        v=>{v.hud.interact=false;},
        v=>{v.map.y+=3;},
        v=>{v.hud.hostileDirectionArrow=true;},
        v=>{v.hud.enemyBarDiagnostic.fieldCandidates[0].guildRoof.capturedAt--;}
    ]) for(const index of [0,1]) {
        const pair=[arrive(58,1000),arrive(59,1180)];
        change(pair[index]);
        const no=gridRun(...pair,clear,request);
        await assert.rejects(no.result);
        assert.deepEqual(no.inputs,[]);
    }
});

async function verifyGuildWindow(material){
    const across={...grid,waypoints:guildExit.waypoints,lookAcrossGuildStreet:true};
    function frame(id,t,yaw=326){
        const f=guildRoof(id,t,yaw);
        f.hud.enemyBarDiagnostic.fieldCandidates[0]={
            x:1452,y:476,width:14,height:14,rectangularity:.1,
            guildRoof:{session:f.session,frameId:id,capturedAt:f.hud.captureStamp.capturedAt,
                left:1424,top:452,width:57,height:49,...structuredClone(material)}
        };
        return f;
    }
    const pass=gridRun(frame(58,1000),frame(59,1180),frame(60,1650,260),across);
    const look=await pass.result;
    assert.equal(look.turnedAcrossGuildStreet,true);
    assert.equal(look.measuredClear,false);
    assert.equal(look.awaitSettledView,true);
    assert.equal(pass.inputs.length,1);
    const changes=[
        f=>f.hud.hostileDirectionArrow={},
        f=>f.ocr.pop(),
        f=>f.map.x-=20,
        (_,c)=>Object.assign(c,{width:40,height:5,rectangularity:.9}),
        (_,c)=>delete c.guildRoof,
        (_,c)=>c.guildRoof.orangePixels=material.fringe?1390:2792,
        (_,c)=>c.guildRoof.session+=1,
        (_,c)=>c.guildRoof.frameId--,
        (_,c)=>c.guildRoof.capturedAt--,
        (_,c)=>c.guildRoof.width--,
        (_,c)=>c.guildRoof.left--
    ];
    if(material.fringe)changes.push(
        (_,c)=>c.guildRoof.fringe.redPixels=2500,
        (_,c)=>c.guildRoof.fringe.redPixels=0,
        (_,c)=>c.guildRoof.fringe.unmatchedPixels++,
        (_,c)=>c.guildRoof.fringe.orangeCenterPixels--
    );
    for(const change of changes){
        for(const index of [0,1]){
            const pair=[frame(58,1000),frame(59,1180)],f=pair[index];
            change(f,f.hud.enemyBarDiagnostic.fieldCandidates[0]);
            const denied=gridRun(...pair,null,across);
            await assert.rejects(denied.result);
            assert.deepEqual(denied.inputs,[]);
        }
    }
}

test('stop before turning at the Guild if the scene changes',async()=>{
    for(const change of [
        o=>o.map.y+=50,
        o=>o.ocr.pop(),
        o=>o.hud.enemyBarDiagnostic.fieldCandidates[0]={x:466,y:540,width:14,height:9,rectangularity:.3},
        o=>o.hud.enemyBarDiagnostic.fieldCandidates[0]={x:960,y:400,width:36,height:6,rectangularity:.91}
    ]){
        for(const secondFrame of [true,false]){
            const first=guildRoof(58,1000),second=guildRoof(59,1180);
            change(secondFrame?second:first);
            const run=gridRun(first,second,null,guildExit);
            await assert.rejects(run.result);
            assert.deepEqual(run.inputs,[]);
        }
    }
});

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
test('look down if the torch obscures the path after a fight', async () => {
    const next = {map: 'Teyvat', x: -1299.41, y: 2105.71};
    function view(i, t, state = 'ambiguous') {
        const f = gridFrame(i, t, 214, state);
        Object.assign(f.map, {x: -1307.53, y: 2098.47});
        f.hud.enemyBarDiagnostic = {fieldCandidates: state === 'clear' ? [] :
            [{x: 1579, y: 415, width: 16, height: 7, rectangularity: .25}]};
        return f;
    }
    const from = view(58, 1000), pair = view(59, 1160), end = view(60, 1530, 'clear');
    const req = {...grid, waypoints: [next]};
    const look = gridRun(from, pair, end, req);
    assert.equal((await look.result).measuredClear, true);
    assert.deepEqual(look.inputs, ['lower']);
    pair.hud.hostileDirectionArrow = true;
    const warning = gridRun(from, pair, end, req);
    await assert.rejects(warning.result);
    assert.deepEqual(warning.inputs, []);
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
test('look down the camp road when the sun catches Mondstadt’s spires',async()=>{
    const req={...grid,deadlineMs:5000,lowerReturnView:true,
        waypoints:[{map:'Teyvat',x:-1148,y:2193}]};

    // The two field candidates, after discarding non-field HUD regions,
    // from each of two stationary views in the evening light.
    const onSpires=[
        [{"x":1565,"y":163.5,"width":2,"height":9,"rectangularity":0.25},{"x":1597.5,"y":220,"width":3,"height":4,"rectangularity":0.25}],
        [{"x":1565,"y":163.5,"width":2,"height":9,"rectangularity":0.25},{"x":1656.5,"y":165,"width":17,"height":4,"rectangularity":0.125}]
    ];
    function road(id,time,sky){
        const f=gridFrame(id,time,176,sky?'ambiguous':'clear');
        Object.assign(f.map,{x:-1150.349609375,y:2194.0107421875});
        f.hud.enemyBarDiagnostic.fieldCandidates=structuredClone(sky||[]);
        f.hud.enemyBarObservation.candidateCount=sky?2:0;
        return f;
    }
    const skyline=()=>road(58,1168,onSpires[0]);
    const next=()=>road(59,1442,onSpires[1]);
    const after=()=>road(60,2060,null);

    // One fragment blinked into view after planning. All combinations
    // still authorize just a stationary look at the road.
    for(const a of [skyline(),road(58,1168,null)]){
        for(const b of [next(),road(59,1442,null)]){
            const pass=gridRun(a,b,after(),req);
            assert.equal((await pass.result).measuredClear,true);
            assert.deepEqual(pass.inputs,['lower']);
        }
    }

    for(const veto of [
        f=>{f.hud.enemyBars=[{x:580}];},
        f=>{f.hud.hostileDirectionArrow={};},
        f=>{Object.assign(f.hud.enemyBarDiagnostic.fieldCandidates[0],
            {width:50,height:3,rectangularity:.85});},
        f=>{Object.assign(f.hud.enemyBarDiagnostic.fieldCandidates[0],{x:960,y:51});},
        f=>{f.hud.health.current--;},
        f=>{f.map.y+=2;},
        f=>{f.timestamp+=5000;}
    ]){
        for(const i of [0,1]){
            const pair=[skyline(),next()];
            veto(pair[i]);
            const refused=gridRun(...pair,after(),req);
            await assert.rejects(refused.result);
            assert.deepEqual(refused.inputs,[]);
        }
    }
});


// Views 230 and 231 are from the stop. The later exposures simulate the
// stationary confirmation and the view after a camera turn, still at the desk.
function storedDeparture(){
    const {request,late,next}=structuredClone(require('./fixtures/leaving-katheryne.json'));
    function later(frame,id,time,yaw=frame.map.cameraAngle){
        const o=structuredClone(frame), delay=o.timestamp-o.hud.captureStamp.capturedAt;
        o.frameId=o.hud.captureStamp.frameId=o.hud.enemyBarObservation.frameId=id;
        o.hud.captureStamp.capturedAt=o.hud.enemyBarObservation.capturedAt=time;
        o.timestamp=time+delay;
        o.map.cameraAngle=yaw;
        return o;
    }
    return {request,views:[late,next,later(next,232,3210),later(next,233,3800,230)]};
}
test('a slow first image at Katheryne never authorizes the turn',async()=>{
    for(const delayed of [true,false]){
        const {request,views}=storedDeparture();
        const [first,next]=views;
        if(!delayed){
            // The normal path still takes only two exposures before turning.
            first.hud.captureStamp.capturedAt=first.hud.enemyBarObservation.capturedAt=2590;
            first.timestamp=2800;
            views.splice(2,1);
        }
        const run=gridRun(first,views.slice(1),null,request);
        const turn=await run.result;
        assert.equal(turn.turnedTowardGuildExit,true);
        assert.equal(turn.sourceFrameId,delayed?232:next.frameId);
        assert.equal(turn.frameId,233);
        assert.deepEqual(run.inputs,[turn.dx]);
    }
});


// A timely pair is necessary even after seeing the booth on a delayed
// screenshot. Check each of the three sources independently.
test('stop before turning if any view of the Guild exit is unsafe',async()=>{
    async function refuse(reason,edit,driverDelay=0){
        const {request,views}=storedDeparture();
        edit(views,request);
        let n=0;
        const more=views.slice(1);
        // If the controller asks for too many images, fail the test too.
        const take=more.shift.bind(more);
        more.shift=()=>{n++;return take();};
        const run=gridRun(views[0],more,null,request,driverDelay);
        await assert.rejects(run.result,{name:'Error'},reason);
        assert.deepEqual(run.inputs,[],reason);
        assert.ok(n<=2,reason);
    }
    for(const [reason,edit] of Object.entries({
        session:o=>o.session='other',
        copiedScan:o=>o.hud.enemyBarObservation.frameId--,
        unknownAccount:o=>o.ocr=o.ocr.filter(t=>!t.text.includes('123450678')),
        loading:o=>o.hud.loading=true,
        damage:o=>o.hud.health.current--,
        otherPrompt:o=>{o.hud.interact=true;o.ocr=o.ocr.filter(t=>t.text!=='Katheryne');},
        attacker:o=>o.hud.hostileDirectionArrow={},
        enemy:o=>o.hud.enemyBarObservation.state='threat',
        inheritedPosition:o=>o.mapPositionInherited=true,
        motion:o=>o.map.x+=3,
        yaw:o=>o.map.cameraAngle+=12
    })){
        for(const i of [0,1,2])await refuse(reason+' in view '+(230+i),v=>edit(v[i]));
    }
    for(const i of [1,2])await refuse('second delay in view '+(230+i),v=>v[i].timestamp+=1100);
    await refuse('image from before request',([o],r)=>r.createdAt=o.hud.captureStamp.capturedAt+1);
    await refuse('mid-stride',([o])=>o.timings.duringMovement=true);
    await refuse('deadline',(_,r)=>r.deadlineMs=3000);
    await refuse('different route',(_,r)=>r.waypoints[0].x+=12);
    await refuse('delay at the input driver',()=>{},1001);
});

test('two fresh views after a screenshot write delays the city camera',async()=>{
    const req={...grid,deadlineMs:5000,waypoints:[{map:'Teyvat',x:-925.9,y:2233.1}]};

    function camera(id,captured,write=207){
        const f=gridFrame(id,captured,207,'clear');
        f.timestamp+=write;
        Object.assign(f.map,{x:-938.51171875,y:2226.65234375});
        return f;
    }
    const start=camera(58,1188);

    // Offset each timestamp by request creation time. In the live run
    // the second screenshot took 1,743 ms from capture to publication.
    const late=()=>camera(59,1431,1743);
    const one=()=>camera(60,3182),two=()=>camera(61,3399),post=()=>camera(62,3965);

    const run=gridRun(start,[late(),one(),two(),post()],null,req);
    const turn=await run.result;
    assert.deepEqual(run.inputs,['lower']);
    assert.equal(turn.sourceFrameId,61);
    assert.equal(turn.frameId,62);
    assert.equal(turn.measuredClear,true);

    // Even though the delayed image cannot authorize a turn, evidence of
    // an interruption on that image must still prevent one.
    for(const which of [0,1,2]){
        for(const edit of [
            f=>f.timestamp+=2200,
            f=>f.map.y+=2,
            f=>f.hud.health.current--,
            f=>f.hud.hostileDirectionArrow={},
            f=>f.session='another',
            f=>f.hud.captureStamp.capturedAt--,
            f=>f.ocr=[],
            f=>f.hud.objectives=['Defeat the remaining enemies'],
            f=>f.hud.interact=true
        ]){
            const pair=[late(),one(),two(),post()];
            edit(pair[which]);
            const refused=gridRun(start,pair,null,req);
            await assert.rejects(refused.result);
            assert.deepEqual(refused.inputs,[]);
        }
    }

    // A delayed second replacement can leave the first one stale even
    // if the second arrived promptly.
    const tooFarApart=gridRun(start,[late(),one(),camera(61,4300),post()],null,req);
    await assert.rejects(tooFarApart.result,/too far apart/);
    assert.deepEqual(tooFarApart.inputs,[]);
});

test('a slow second read preserves the stationary pair while its own image is still fresh',async()=>{
    const req={...grid,expectedFrameId:182,deadlineMs:5000,waypoints:[{map:'Teyvat',x:-925.9,y:2233.1}]};

    function camera(id,captured,write=207){
        const f=gridFrame(id,captured,207,'clear');
        f.timestamp+=write;
        Object.assign(f.map,{x:-938.51171875,y:2226.65234375});
        return f;
    }

    // On Guild street the images were 473 ms apart. Publishing the second
    // pushed the age of the first past a second, with no change in the scene.
    const one=()=>camera(183,1120,381),two=()=>camera(184,1593,560),after=()=>camera(185,2520);
    const run=gridRun(one(),two(),after(),req);
    const turn=await run.result;
    assert.equal(turn.sourceFrameId,184);
    assert.deepEqual(run.inputs,['lower']);

    // At the button, the latest image is 560 ms old. The driver can add
    // at most 440 ms and still press. Test both sides of this boundary.
    const atLimit=gridRun(one(),two(),camera(185,3000),req,440);
    await atLimit.result;
    assert.deepEqual(atLimit.inputs,['lower']);
    const beyond=gridRun(one(),two(),null,req,441);
    await assert.rejects(beyond.result);
    assert.deepEqual(beyond.inputs,[]);
});

test('face the road when a reset frames the red sunset skyline',async()=>{
    const req={...grid,lookTowardTowerRoad:true,waypoints:[{map:'Teyvat',x:-1148,y:2193}]};
    function gate(id,t,scan){
        const f=gridFrame(id,t,178.5,scan);
        Object.assign(f.map,{x:-1120.64453125,y:2190.833984375});
        if(scan==='ambiguous'){
            f.hud.enemyBarObservation.candidateCount=1;
            f.hud.enemyBarDiagnostic.fieldCandidates=[{x:937,y:213.5,width:4,height:3,rectangularity:1/12}];
        }
        return f;
    }
    for(const first of ['clear','ambiguous']){
        for(const second of ['clear','ambiguous']){
            for(const moved of [true,false]){
                const after=gate(60,2010,'clear');
                if(moved)after.map.cameraAngle+=64;
                const run=gridRun(gate(58,1000,first),gate(59,1300,second),after,req);
                const proof=await run.result;
                assert.deepEqual(run.inputs,[750]);
                assert.equal(proof.turnedTowardTowerRoad,moved);
                assert.equal(proof.measuredClear,moved);
                assert.equal(proof.gateVerifiedAfterReset,undefined);
            }
        }
    }
    for(const edit of [
        f=>f.map.x+=6,
        f=>f.hud.enemyBarDiagnostic.fieldCandidates[0].width=0,
        f=>f.hud.enemyBarDiagnostic.fieldCandidates[0]={x:465,y:540,width:14,height:10,rectangularity:.2},
        f=>f.hud.hostileDirectionArrow={},
        f=>f.hud.enemyBars=[{}],
    ]){
        const second=gate(59,1300,'ambiguous');
        edit(second);
        const run=gridRun(gate(58,1000,'clear'),second,null,req);
        await assert.rejects(run.result);
        assert.deepEqual(run.inputs,[]);
    }
});

// Frame 534 at the Guild stairs read “4” on the emblem above the
// counter. Test either half of the pair, keeping the recorded position,
// camera bearing and order of OCR results.
test('a “4” at the Guild stairs costs two observations before the turn',async()=>{
    const req={...grid,waypoints:[{"map":"Teyvat","x":-925.9,"y":2233.1}]};
    function stairs(index,change){
        const frames=Array.from({length:index+4},(_,i)=>{
            const o=gridFrame(58+i,1000+240*i,225,'clear');
            Object.assign(o.map,{x:-938.27734375,y:2226.87109375});
            o.hud.objectives=i===index?['4']:[];
            o.ocr.push({x:36,y:178,height:32,text:'B'});
            return o;
        });
        if(change)change(frames[index],frames[index+1],frames[index+2]);
        return gridRun(frames[0],frames.slice(1),null,req);
    }

    for(const index of [0,1]){
        const run=stairs(index);
        const result=await run.result;
        assert.deepEqual(run.inputs,['lower']);
        assert.equal(result.sourceFrameId,60+index);

        for(const [why,change] of Object.entries({
            'a quest counter':o=>o.hud.objectives=['0/4'],
            'a different number':o=>o.hud.objectives=['44'],
            'a visible title':o=>o.ocr.push({x:143,y:260,height:35,text:'Talk to Katheryne'}),
            'a low clipped title':o=>o.ocr.push({x:143,y:215,height:19,text:'Talk to Katheryne'}),
            'another street':o=>o.map.x-=20,
            'missing full OCR':o=>o.ocr=[],
            'an interaction prompt':o=>o.hud.interact=true,
            'an enemy':o=>o.hud.hostileDirectionArrow={},
            'a repeated frame':(_,first)=>first.hud.captureStamp.frameId--,
            'tracker still unclear':(_,first)=>first.hud.objectives=['4'],
            'quest on the last frame':(_,first,last)=>last.hud.objectives=['Talk to Katheryne'],
            'camera moved':(_,first)=>first.map.cameraAngle+=30
        })){
            const attempt=stairs(index,change);
            await assert.rejects(attempt.result,why);
            assert.deepEqual(attempt.inputs,[],why);
        }
    }
});

// On the twelfth lap the gate reset saw metal trim below the journal.
// Only the full-screen box around the icon had a native template match.
function resetWithSunlitTrim(change = () => {}) {
    const plan = {...grid, expectedFrameId: 726, waypoints: [{map:'Teyvat', x:-1148, y:2193}]};
    const views = [1000, 1230, 2380, 2610, 2840, 3070].map((t,i) => {
        const f = gridFrame(727+i, t, 3, 'clear');
        Object.assign(f.map, {x:-1119.87, y:2190.89});
        if (i<2) f.hud.objectives = ['7'];
        return f;
    });
    const row = {text:'B', x:24, y:160, width:72, height:75};
    const second = views[1];
    second.ocr.push({...row});
    const match = {row, score:.9604, ...second.hud.captureStamp};
    second.hud.trackerMarginButton = match;
    change(match, second, views.slice(2));
    return gridRun(views[0], views.slice(1), null, plan);
}

test('use both stationary images without rereading the icon at the gate', async () => {
    const {result, inputs} = resetWithSunlitTrim();
    const measured = await result;
    assert.deepEqual(inputs, ['reset']);
    assert.equal(measured.sourceFrameId, 728);
    assert.equal(measured.frameId, 729);
    assert.equal(measured.gateVerifiedAfterReset, true);
});

test('keep the camera still without evidence for the full-image box', async () => {
    for (const invalidate of [
        b => b.frameId--,
        b => b.session += '-old',
        b => b.capturedAt--,
        b => b.score = .959,
        b => b.row.y++,
        (_, f) => f.ocr.push(f.ocr.at(-1)),
        (_, f) => f.hud.objectives = ['Meet']
    ]) {
        const {result, inputs} = resetWithSunlitTrim((match, current, next) => {
            invalidate(match, current);
            // Neither of the ordinary rechecks resolves the tracker.
            for (const view of next) view.hud.objectives = ['7'];
        });
        await assert.rejects(result, /tracker|clear street/);
        assert.deepEqual(inputs, []);
    }
});

test('still require the metal to leave the tracker after resetting', async () => {
    const {result, inputs} = resetWithSunlitTrim((_, f, next) => {
        for (const view of next) view.hud.objectives = f.hud.objectives;
    });
    assert.equal((await result).gateVerifiedAfterReset, false);
    assert.deepEqual(inputs, ['reset']);
});

test('discard a journal icon overlapping the tracker and recapture the pair',async()=>{
    const req={...grid,waypoints:[{map:'Teyvat',x:-1148,y:2193}]};
    function replay(change=()=>{}){
        const [before,icon,first,second,after]=[1000,1180,1400,1610,2720].map((t,i)=>{
            const f=gridFrame(58+i,t,355,'clear');
            Object.assign(f.map,{x:-1119.68,y:2190.92});
            return f;
        });
        // On SIREN the icon's bounding box extended four pixels into the tracker crop.
        icon.hud.objectives=['2'];
        icon.ocr.push({text:'B',x:26,y:162,width:72,height:72});
        change(icon,first,second);
        return gridRun(before,[icon,first,second,after],null,req);
    }
    const run=replay();
    const result=await run.result;
    assert.deepEqual(run.inputs,['reset']);
    assert.equal(result.sourceFrameId,61);
    assert.equal(result.gateVerifiedAfterReset,true);

    // A real quest, a changing scene, or an unsteady pair must still prevent the reset.
    for(const [why,change] of Object.entries({
        'objective in the full frame':o=>o.ocr.push({text:'Defeat all enemies',x:121,y:246,height:19}),
        'objective in the crop':o=>o.hud.objectives=['Defeat all enemies'],
        'text starts below the icon':o=>o.ocr.at(-1).y=233,
        'longer text':o=>o.ocr.at(-1).text='Quest',
        'geometry missing':o=>delete o.ocr.at(-1).width,
        'camera moved':o=>o.map.cameraAngle+=6,
        'player moved':o=>o.map.x+=2,
        'damage':o=>--o.hud.health.current,
        'a threat':o=>o.hud.hostileDirectionArrow=true,
        'first new view ambiguous':(_,first)=>first.hud.objectives=['2'],
        'second new view ambiguous':(_,first,last)=>last.hud.objectives=['FE'],
        'mixed sessions':(_,first,last)=>last.session='another session'
    })){
        const refused=replay(change);
        await assert.rejects(refused.result,why);
        assert.deepEqual(refused.inputs,[],why);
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
        const still=[scene(61,2520),scene(62,2730),scene(63,2940)];
        for(const f of still)f.hud.objectives=tracker;
        const run=gridRun(start,[fragment,after,...still],null,req);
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
            o=>o.session='unrelated',o=>o.hud.captureStamp.capturedAt-=500,o=>o.hud.objectives=['Rescue Jack']]){
        const again=scene(61,2540);
        change?.(again);
        const reread=gridRun(start,[fragment,level,again],null,req);
        const result=await reread.result;
        assert.deepEqual(reread.inputs,['reset']);
        assert.equal(result.gateVerifiedAfterReset,!change);
        assert.equal(result.trackerRecheckFrame,60);
        assert.equal(result.frameId,61);
    }
    // After a reset at the teleporter the crop read C, C, e, then
    // nothing. Permit only reads until both the street and tracker are clear.
    async function waitForEmptyTracker(words,through,change,editAt=through){
        const frames=words.map((word,i)=>{
            const f=scene(60+i,2300+230*i);
            f.hud.objectives=word?[word]:[];
            return f;
        });
        change?.(frames[editAt]);
        const run=gridRun(start,[fragment,...frames],null,req);
        const result=await run.result;
        assert.deepEqual(run.inputs,['reset']);
        assert.equal(result.frameId,60+through);
        return result.gateVerifiedAfterReset;
    }
    // After the camera reset, the full-frame journal icon overlapped the tracker by six pixels.
    const button={text:'Bi',x:28,y:165,width:61,height:71};
    assert.equal(await waitForEmptyTracker(['C',''],1,f=>f.ocr.push(button),0),true);
    for(const extra of [
        {...button,y:180},
        {...button,x:143},
        {...button,text:'Quest'},
        {text:'Talk to Amber',x:106,y:256,width:230,height:29},
    ]){
        assert.equal(await waitForEmptyTracker(['C',''],0,f=>f.ocr.push(button,extra)),false);
    }

    const cleared=['C','C','e',''];
    assert.equal(await waitForEmptyTracker(cleared,3),true);
    // If the fourth view still has that fragment there is no fifth read.
    assert.equal(await waitForEmptyTracker(['C','C','e','D',''],3),false);
    for(let i=0;i<4;i++){
        for(const change of [
            f=>f.hud.interact=true, f=>f.hud.health.current--, f=>f.map.x+=i===0?1.6:1.1,
            f=>f.hud.hostileDirectionArrow={}, f=>f.hud.objectives=['Rescue Jack'],
            f=>f.hud.captureStamp.frameId--
        ])assert.equal(await waitForEmptyTracker(cleared,i,change),false);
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
        assert.equal(!!r.awaitSettledView,scan==='ambiguous');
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
    ['a step into the street',-915.3,2233.7,341.5,-920,2237,null,
        {x:1563.5,y:315,width:3,height:4,rectangularity:.14}],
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
    const centers=tx===-920&&ty===2237;
    if(name==='leaving the guild'){
        // The camera faced Katheryne at 228 degrees after saying goodbye.
        function counter(id,t){
            const f=desk(id,t,'clear');
            f.map.cameraAngle=228;
            return f;
        }
        const fresh=gridRun(counter(58,1000),counter(59,1160),counter(60,1500),req);
        assert.equal((await fresh.result).measuredClear,true);
        assert.deepEqual(fresh.inputs,['center']);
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
            assert.deepEqual(check.inputs,[centers?'center':'lower']);
            assert.equal(result.centeredGuildCamera===true,centers);
            assert.equal(result.measuredClear,scene==='clear'||centers&&scene==='turned');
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

test('look at the hut steps when the red eaves are in view', async()=>{
    const request={...grid,waypoints:[{map:'Teyvat',x:-1478.27,y:2195.04}]};
    const tiles=[
        {x:1135,y:211,width:35,height:18,rectangularity:.14},
        {x:1132,y:220,width:7,height:4,rectangularity:.25}
    ];
    function hut(n,t,state='ambiguous'){
        const f=gridFrame(n,t,279.5,state);
        Object.assign(f.map,{x:-1472.37,y:2187.23});
        if(state==='ambiguous'){
            f.hud.enemyBarDiagnostic.fieldCandidates=tiles;
            f.hud.enemyBarObservation.candidateCount=tiles.length;
        }
        return f;
    }

    for(const after of ['clear','threat']){
        const look=gridRun(hut(58,1168),hut(59,1442),hut(60,2060,after),request);
        assert.equal((await look.result).measuredClear,after==='clear');
        assert.deepEqual(look.inputs,['lower']);
    }
});

test('lower the camera at the first tower bend only with current evidence for both stationary views',async()=>{
    const {views}=require('./fixtures/tower-exit-sunset.json');
    const req={...grid,lowerReturnView:true,waypoints:[{map:'Teyvat',x:-1174,y:2196.8}]};
    function bend(n,t,view){
        const f=gridFrame(n,t,157,view?'ambiguous':'clear');
        Object.assign(f.map,{x:-1186.5,y:2206.9});
        const parts=f.hud.enemyBarDiagnostic.fieldCandidates=view?structuredClone(view.parts):[];
        if(view)parts[0].sunlitEdge={...f.hud.captureStamp,left:view.tile.x,top:view.tile.y,width:48,height:32};
        f.hud.enemyBarObservation.candidateCount=parts.length;
        return f;
    }
    const pair=()=>[bend(58,1168,views[0]),bend(59,1442,views[1]),bend(60,2060)];
    const run=gridRun(...pair(),req);
    assert.equal((await run.result).measuredClear,true);
    assert.deepEqual(run.inputs,['lower']);

    for(const veto of [
        c=>delete c.sunlitEdge, c=>c.sunlitEdge.frameId--, c=>c.sunlitEdge.capturedAt--,
        c=>c.sunlitEdge.session='older', c=>c.sunlitEdge.left++, c=>c.sunlitEdge.height++,
        c=>c.rectangularity=.8, (_,f)=>f.map.cameraAngle=195, (_,f)=>f.hud.health.current--,
        (_,f)=>f.hud.hostileDirectionArrow={}, (_,f)=>f.hud.enemyBars=[{x:800}],
    ]){
        for(const i of [0,1]){
            const images=pair(),f=images[i];
            veto(f.hud.enemyBarDiagnostic.fieldCandidates[0],f);
            const rejected=gridRun(...images,req);
            await assert.rejects(rejected.result);
            assert.deepEqual(rejected.inputs,[]);
        }
    }
    const images=pair();
    images[0].map.y+=100;
    const offRoad=gridRun(...images,req);
    await assert.rejects(offRoad.result,/Not on the measured road/);
    assert.deepEqual(offRoad.inputs,[]);

    const missing=pair();
    delete missing[0].hud.enemyBarDiagnostic.fieldCandidates[0].sunlitEdge;
    const uncertain=gridRun(...missing,req);
    await assert.rejects(uncertain.result,/Cannot rule out an enemy/);
    assert.deepEqual(uncertain.inputs,[]);

    const stillAmbiguous=gridRun(...pair().slice(0,2),bend(60,2060,views[1]),req);
    const outcome=await stillAmbiguous.result.catch(()=>({}));
    assert.notEqual(outcome.measuredClear,true);
    assert.deepEqual(stillAmbiguous.inputs,['lower']);
});

test('look past the sunset spires when returning from Windrise', async () => {
    const {cameraAngle,x,y} = {"x":-1147.65625,"y":2122.466796875,"map":"Teyvat","cameraAngle":223};
    const to = {map:'Teyvat', x:-1131, y:2137};
    const request = {...grid,deadlineMs:5000,waypoints:[to]};
    const spires = [{"x":417,"y":146.5,"width":2,"height":7,"rectangularity":0},{"x":417,"y":153.5,"width":4,"height":5,"rectangularity":0.20833333333333334}];

    function scene(n, t, parts = spires) {
        const o = gridFrame(n,t,cameraAngle,parts.length ? 'ambiguous' : 'clear');
        Object.assign(o.map,{x,y});
        o.hud.enemyBarDiagnostic.fieldCandidates = parts;
        o.hud.enemyBarObservation.candidateCount = parts.length;
        return o;
    }
    const start = scene(58,1168), second = scene(59,1442), after = scene(60,2060,[]);
    const clear = gridRun(start,second,after,request);
    assert.equal((await clear.result).measuredClear,true);
    assert.deepEqual(clear.inputs,['lower']);

    // At the same spot a few minutes later more of the skyline glowed red.
    const sunset = [{"x":510,"y":229.5,"width":16,"height":17,"rectangularity":0.21041666666666667},{"x":473.5,"y":239.5,"width":11,"height":11,"rectangularity":0.23},{"x":471.5,"y":229.5,"width":3,"height":7,"rectangularity":0.16666666666666666},{"x":429,"y":190.5,"width":4,"height":7,"rectangularity":0.16666666666666666},{"x":449,"y":212.5,"width":4,"height":5,"rectangularity":0.08333333333333333},{"x":873,"y":248,"width":2,"height":4,"rectangularity":0},{"x":529.5,"y":221.5,"width":11,"height":3,"rectangularity":0.1}];
    const later = gridRun(scene(58,1268,sunset),scene(59,1442,sunset),after,request);
    assert.equal((await later.result).measuredClear,true);
    assert.deepEqual(later.inputs,['lower']);

    const redBar = {...spires[0],width:50,height:4,rectangularity:.96};
    const threat = gridRun(start,scene(59,1442,[redBar]),after,request);
    await assert.rejects(threat.result, /zero-accepted scan/);
    assert.deepEqual(threat.inputs,[]);
});
