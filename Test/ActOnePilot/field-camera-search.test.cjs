const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const script = fs.readFileSync(path.join(__dirname, '../../BetterGenshinImpact/User/JsScript/ActOnePilot/bgi.js'), 'utf8');
const session = 'test-field';
const id = 'mission-' + '9'.repeat(32);
const uid = { text: 'UID: 693306810', x: 1710, y: 1050 };
function rect(x, y, width, height, area) { return {x, y, width, height, area}; }

// OpenCvSharp external contours from the warning-color mask in 57x49 field captures.
const cases = [
    {frame:25, c:{x:1391.5,y:513.5,width:42,height:8}, shapes:[rect(7,20,42,8,280.5)], side:null},
    {frame:33, c:{x:1431.5,y:659.5,width:15,height:11}, shapes:[rect(20,19,15,9,64.5),rect(22,10,27,27,168)], side:'right'},
    {frame:34, c:{x:1440.5,y:637,width:15,height:10}, shapes:[rect(20,19,15,10,67),rect(23,11,27,27,169.5)], side:'right'},
    {frame:76, c:{x:1451,y:428.5,width:14,height:9}, shapes:[rect(21,19,14,9,58.5),rect(25,10,26,27,153)], side:'right'},
    {frame:35, c:{x:1767,y:479.5,width:16,height:3}, shapes:[rect(20,22,16,3,24)], side:null},
];
test('sunlit camp and shadow warning pixels both pass the native mask', () => {
    const ctx=vm.createContext({});
    vm.runInContext(script,ctx);
    class Scalar extends Array {}
    function matches(pixel) {
        const mat={inRange:(low,high)=>pixel.every((v,i)=>low[i]<=v && v<=high[i])};
        return ctx.actOneWarningPinkMask(mat,{Scalar});
    }
    // BGR samples from the red warning ring in the saved camp/courtyard captures.
    assert.equal(matches([104,103,255]),true);
    assert.equal(matches([99,88,255]),true);
    assert.equal(matches([94,158,126]),false);
    assert.equal(matches([20,18,235]),false);
});
function mirror(value) {
    return {...value, c:{...value.c,x:1920-value.c.x},shapes:value.shapes.map(s=>({...s,x:57-s.x-s.width}))};
}
test('single warning-ring chevron and separate diamond select only the indicated side', () => {
    const ctx = vm.createContext({});
    vm.runInContext(script,ctx);
    for (const sample of cases) assert.equal(ctx.actOneWarningArrow(sample.c,sample.shapes)?.side ?? null,sample.side);
    const left=mirror(cases[1]);
    assert.equal(ctx.actOneWarningArrow(left.c,left.shapes).side,'left');
    assert.equal(ctx.actOneWarningArrow(cases[1].c,left.shapes),null);
    assert.equal(ctx.actOneWarningArrow(cases[1].c,[...cases[1].shapes,rect(3,3,10,10,70)]),null);
    assert.equal(ctx.actOneWarningArrow({...cases[1].c,x:1250},cases[1].shapes),null);
});

// Native OpenCV measurements at the third waypoint. The brighter mask reconstructs the
// warning that the red scan split into three pieces on the sunlit grass.
test('rejoin only fragments contained by one verified warning on the ring',()=>{
    const ctx=vm.createContext({});vm.runInContext(script,ctx);
    const parts=[{x:448.5,y:555,width:25,height:16},{x:457.5,y:551,width:11,height:6},
        {x:457.5,y:538.5,width:3,height:5}];
    const c=ctx.actOneWarningCluster(parts);
    assert.equal(c.x,450);assert.equal(c.y,550);
    const shapes=[rect(30,18,16,10,65),rect(14,9,26,28,162.5)];
    const result=ctx.actOneJoinedWarning(parts,c,shapes);
    assert.equal(result.arrow.side,'left');assert.equal(result.diamond.x,460);assert.equal(result.diamond.y,549);
    assert.equal(ctx.actOneWarningCluster([...parts,{...parts[1],x:470,width:19}]),null);
    assert.equal(ctx.actOneWarningCluster([...parts,{...parts[1],x:1410}]),null);
    assert.equal(ctx.actOneJoinedWarning([...parts,{...parts[1],x:426}],c,shapes),null);
    assert.equal(ctx.actOneJoinedWarning(parts,c,[...shapes,rect(3,3,3,4,6)]),null);
    assert.equal(ctx.actOneJoinedWarning(parts,c,shapes.slice(1)),null);
});

function harness(left=false,entry=false) {
    let now=10000;
    const tower=fs.readFileSync(path.join(__dirname,'../../BetterGenshinImpact/User/JsScript/ActOnePilot/gate-tower-combat.js'),'utf8');
    const nativeCombat=fs.readFileSync(path.join(__dirname,'../../BetterGenshinImpact/User/JsScript/ActOnePilot/act-two-native-combat.js'),'utf8');
    const files={'gate-tower-combat.js':tower,'act-two-native-combat.js':nativeCombat}, moves=[], captures=[];
    const ctx=vm.createContext({
        Date: {now:()=>now},
        genshin:{isRemoteDesktopSession:true, windowsSessionId:7,isGameForeground:true},
        file:{isExists:p=>Object.hasOwn(files,p),readTextSync:p=>files[p]??'',writeTextSync:(p,v)=>{files[p]=v;return true;}},
        moveMouseBy:(x,y)=>moves.push([x,y]), sleep:async ms=>{assert.ok(ms>=60);now+=ms;},
    });
    vm.runInContext(script,ctx);
    const request={mission:'questStep',step:'actTwoFaceRemainingEnemy',session,id:'new-request',
        expectedFrameId:33,combatRequestId:id,rewardFrameId:20,createdAt:9700};
    if(entry){request.step='actTwoFaceFieldEnemy';request.expectedUid='693306810';delete request.rewardFrameId;delete request.combatRequestId;}
    const frame=(n,sample) => {
        sample=left?mirror(sample):sample;
        const timestamp=n===33?9500:9850;
        const stamp={frameId:n,session,capturedAt:timestamp-300};
        return {session,frameId:n,timestamp,map:{map:'Teyvat',x:12,y:40,cameraAngle:223.5},ocr:[uid],
            hud:{world:true,groundControls:true,health:{current:3888,max:4015},objectives:[],enemyBars:[],
                captureStamp:{...stamp,source:'game-capture-start'},
                enemyBarObservation:{...stamp,version:1,kind:'normal-ground-enemy-observation-v1',
                    state:'ambiguous',reason:'unanchored_bar_shaped_components',candidateCount:1,acceptedCount:0},
                enemyBarDiagnostic:{fieldCandidates:[sample.c]},
                hostileDirectionArrow:ctx.actOneWarningArrow(sample.c,sample.shapes)}};
    };
    const source=frame(33,entry?cases[3]:cases[1]), fresh=frame(34,entry?cases[3]:cases[2]);
    const post=frame(35,cases[3]);post.map.cameraAngle=left?204:243;
    const before={frameId:18,session,timestamp:1000,ocr:[uid],hud:{world:true,enemyBars:[{x:880}]}};
    const award={frameId:20,session,timestamp:5200,ocr:[uid,{text:'Character EXP  10',x:160,y:485}],
        hud:{world:true,captureStamp:{source:'game-capture-start',capturedAt:4800,frameId:20,session}}};
    const receipt={id,session,mission:'questStep',status:'stopped',frameId:28,timestamp:7800,details:{
        inputEvents:[{type:'actTwoNativeCombat',actionId:id+':rotation:0',frameId:18,startedAt:1300,finishedAt:3110}],
        result:{nativeGroup:false,nativeReturned:true,pauseVerified:true,
            chunks:[{actionId:id+':rotation:0',nativeReturned:true,beforeFrameId:18,afterFrameId:19}],
            pauseProof:{verified:true,kind:'inventory',session,sourceFrameId:25,pauseFrameId:27}}}};
    async function run(recheck) {
        for(const o of (entry?[source]:[source,before,award]))
            files['observations/'+session+'/frame-'+String(o.frameId).padStart(4,'0')+'.json']=JSON.stringify(o);
        if(!entry)files['receipts/'+session+'/'+id+'.json']=JSON.stringify(receipt);
        const api=ctx.createActOneAdapter(7);
        api.beginMission(request);
        if(entry)return api.faceFieldEnemy(fresh,async()=>{
            const sample=recheck&&!captures.length?recheck:post;
            captures.push(sample.frameId);sample.timestamp=now;sample.hud.captureStamp.capturedAt=now-15;
            sample.hud.enemyBarObservation.capturedAt=now-15;return sample;
        });
        return api.faceRemainingEnemy(fresh,async()=>{captures.push(35);return {frameId:35};});
    }
    return {ctx,moves,captures,source,fresh,post,before,award,receipt,request,run};
}

test('two fresh matching observations and an earned reward admit one camera-only turn, including after adapter refresh', async()=>{
    for(const left of [false,true]){
        const h=harness(left);
        assert.equal((await h.run()).turnSent,true);
        assert.equal((await h.run()).turnSent,false);
        assert.deepEqual(h.moves,[[left?-200:200,0]]);
        assert.deepEqual(h.captures,[35]);
    }
});

// R78 frames 99/100 and 103/104 after Kaeya's ground rotation at the tower.
test('an offscreen warning between legs requests reacquisition at waypoint zero', () => {
    const h=harness(true,true), o=h.fresh;
    const detect=h.ctx.actOneExplorationEntryThreat;
    const request={...h.request,mission:'navigation',objective:'Explore for Adventure Rank',requireMeasuredGround:true};
    const stop=detect(request,o);
    assert.equal(stop.reason,'Ground enemy scan did not establish clear ground');
    assert.equal(stop.nextWaypointIndex,0);
    for(const edit of [v=>v.ocr=[],v=>v.session='other',v=>delete v.hud.hostileDirectionArrow,
                       v=>v.hud.captureStamp.capturedAt-=1200,v=>v.hud.objectives=['Talk to Katheryne']]){
        const next=structuredClone(o);
        edit(next);
        assert.equal(detect(request,next),null);
    }
    assert.deepEqual(h.moves,[]);
});

function atWatchtower(h,yaw){
    for(const o of [h.source,h.fresh]){
        o.map={map:'Teyvat',x:-1180.4,y:2196.26,cameraAngle:yaw};
        o.ocr.push({text:'Amber',x:1690,y:347},{text:'Kaeya',x:1664,y:441},{text:'2',x:1854,y:349});
        const c={x:1457,y:459.5,width:16,height:11,rectangularity:0.45};
        o.hud.enemyBarDiagnostic.fieldCandidates=[c];
        o.hud.hostileDirectionArrow={kind:'single-hostile-direction-arrow',side:'right',x:c.x,y:c.y};
    }
}

test('the last ground enemy and first contact both reacquire the actual watchtower in one turn',async()=>{
    for(const [entry,yaw,dx] of [[false,227.5,650],[true,246,465]]){
        const h=harness(false,entry);
        atWatchtower(h,yaw);
        h.post.map={...h.fresh.map,cameraAngle:289};
        const turn=await h.run();
        assert.equal(turn.turnSent,true);
        if(entry)assert.equal(turn.viewChanged,true);
        assert.deepEqual(h.moves,[[dx,0]]);
        assert.equal((await h.run()).turnSent,false);
    }
});

test('the horizontal left warning at the approach rock turns Kaeya toward the camp',async()=>{
    const h=harness(true,true);
    atWatchtower(h,18.5);
    for(const o of [h.source,h.fresh]){
        o.map.x=-1178.69;o.map.y=2189.59;
        const c={x:460,y:549,width:16,height:10,rectangularity:.48};
        o.hud.enemyBarDiagnostic.fieldCandidates=[c];
        o.hud.hostileDirectionArrow={kind:'single-hostile-direction-arrow',side:'left',x:c.x,y:c.y};
    }
    h.post.map={...h.fresh.map,cameraAngle:310.5};
    assert.equal((await h.run()).viewChanged,true);
    assert.deepEqual(h.moves,[[-700,0]]);
    assert.equal((await h.run()).turnSent,false);
});

test('a minor gate hit needs two new stationary warnings at the lower HP before turning',async()=>{
    for(const mode of ['steady','second-hit','wrong-side','drift','large-hit']){
        const h=harness(true,true);atWatchtower(h,25.5);
        for(const o of [h.source,h.fresh]){
            o.map.x=-1179.12;o.map.y=2189.62;
            const c={x:461,y:555,width:16,height:10,rectangularity:.48};
            o.hud.enemyBarDiagnostic.fieldCandidates=[c];
            o.hud.hostileDirectionArrow={kind:'single-hostile-direction-arrow',side:'left',x:c.x,y:c.y};
        }
        h.fresh.hud.health.current-=mode==='large-hit'?150:14;
        const settled=structuredClone(h.fresh);
        settled.frameId=settled.hud.captureStamp.frameId=settled.hud.enemyBarObservation.frameId=35;
        if(mode==='second-hit')settled.hud.health.current-=14;
        if(mode==='wrong-side')settled.hud.hostileDirectionArrow.side='right';
        if(mode==='drift')settled.map.x+=2;
        h.post.map={...h.fresh.map,cameraAngle:315};
        h.post.frameId=h.post.hud.captureStamp.frameId=h.post.hud.enemyBarObservation.frameId=36;
        const turn=await h.run(settled);
        if(mode==='steady'){
            assert.equal(turn.viewChanged,true);assert.equal(turn.sourceFrameId,35);
            assert.deepEqual(h.moves,[[-700,0]]);assert.deepEqual(h.captures,[35,36]);
        }else{assert.equal(turn.turnSent,false);assert.deepEqual(h.moves,[]);}
    }
});

test('the archer warning after a ground kill is still in the approach zone',async()=>{
    const h=harness(true);
    atWatchtower(h,346);
    for(const o of [h.source,h.fresh]){
        o.map.x=-1178.785;o.map.y=2192.646;
        // At the first warning both slot numbers were visible on the bright background.
        if(o===h.source)o.ocr.push({text:'3',x:1856,y:445});
        const c={x:474.5,y:411,width:15,height:10,rectangularity:.47};
        o.hud.enemyBarDiagnostic.fieldCandidates=[c];
        o.hud.hostileDirectionArrow={kind:'single-hostile-direction-arrow',side:'left',x:c.x,y:c.y};
    }
    assert.equal((await h.run()).turnSent,true);
    assert.deepEqual(h.moves,[[-535,0]]);
});

test('a conflicting bearing, drift or another party retains the small first-contact turn',async()=>{
    for(const edit of [h=>{h.fresh.map.cameraAngle=h.source.map.cameraAngle=335;},
        h=>{h.fresh.map.x+=1.5;},h=>{h.fresh.ocr=[uid];},h=>{h.source.map.cameraAngle-=7;}]){
        const h=harness(false,true);
        atWatchtower(h,246);
        edit(h);
        assert.equal((await h.run()).turnSent,true);
        assert.deepEqual(h.moves,[[200,0]]);
    }
});

test('stale or mismatched observations and unconfirmed awards grant zero input',async()=>{
    for(const change of [
        h=>{delete h.fresh.hud.hostileDirectionArrow;}, h=>{h.source.hud.hostileDirectionArrow.side='left';},
        h=>{h.fresh.hud.enemyBarObservation.candidateCount=2;}, h=>{h.fresh.hud.enemyBars=[{x:500}];},
        h=>{h.fresh.hud.health.current=1200;}, h=>{h.fresh.frameId++;},
        h=>{h.fresh.timestamp=10001;}, h=>{h.source.timestamp=2000;},
        h=>{h.fresh.ocr=[];}, h=>{h.receipt.session='another';}, h=>{h.award.ocr=[uid];},
        h=>{h.before.ocr.push(h.award.ocr[1]);}, h=>{h.receipt.details.inputEvents[0].finishedAt=5100;},
        h=>{h.receipt.timestamp=-40000;}, h=>{h.receipt.details.result.nativeReturned=false;}
    ]){
        const h=harness();change(h);
        assert.equal((await h.run()).turnSent,false,String(change));
        assert.deepEqual(h.moves,[]);assert.deepEqual(h.captures,[]);
    }
});

test('first contact turns once from two sunlit field arrows without a reward; new view is required',async()=>{
    for(const left of [false,true]){
        const h=harness(left,true),turn=await h.run();
        assert.equal(turn.turnSent,true);assert.equal(turn.viewChanged,true);assert.equal(turn.sourceFrameId,34);
        assert.equal(turn.frameId,35);assert.deepEqual(h.moves,[[left?-200:200,0]]);assert.deepEqual(h.captures,[35]);
        h.request.id='another-request';
        assert.equal((await h.run()).turnSent,false);assert.equal(h.moves.length,1);
    }
    for(const change of [h=>{h.post.map.cameraAngle=223.5;},h=>{h.post.hud.climbing=true;},
            h=>{h.post.hud.captureStamp.frameId=34;},h=>{h.post.map.x+=10;},h=>{h.post.ocr=[];}]){
        const h=harness(false,true);change(h);const turn=await h.run();
        assert.equal(turn.turnSent,true);assert.equal(turn.viewChanged,false);assert.equal(h.moves.length,1);
    }
});

test('first-contact arrow cannot authorize a turn on ambiguous, unhealthy, foreign or stale scenes',async()=>{
    for(const change of [
        h=>{h.source.hud.hostileDirectionArrow.side='left';},h=>{h.fresh.hud.interact=true;},
        h=>{h.source.hud.aerialBossVisible=true;},h=>{h.fresh.hud.health.current--;},h=>{h.source.ocr=[];},
        h=>{h.fresh.hud.groundControls=false;},h=>{h.fresh.hud.enemyBars=[{}];},h=>{h.fresh.session='foreign';},
        h=>{h.source.timestamp=8000;},h=>{h.source.map.x+=12;},h=>{h.fresh.hud.enemyBarObservation.candidateCount=2;},
        h=>{h.fresh.hud.health.current=800;},h=>{h.request.expectedUid='123456789';},h=>{h.fresh.mapPositionInherited=true;}
    ]){
        const h=harness(false,true);change(h);
        assert.equal((await h.run()).turnSent,false,String(change));assert.deepEqual(h.moves,[]);
    }
});

test('use the separate warning to aim when the overlapping pair agrees', () => {
    const ctx = vm.createContext({});
    vm.runInContext(script, ctx);
    const fragments = [{"x":1447.5,"y":636.5,"width":17,"height":9,"rectangularity":0.41015625},{"x":1466,"y":545.5,"width":14,"height":9,"rectangularity":0.028846153846153848},{"x":1445.5,"y":627,"width":11,"height":8,"rectangularity":0.38571428571428573},{"x":1462.5,"y":529,"width":5,"height":8,"rectangularity":0.19642857142857142},{"x":1466.5,"y":540,"width":5,"height":4,"rectangularity":0.3333333333333333},{"x":1462,"y":552.5,"width":2,"height":3,"rectangularity":0.5},{"x":1460,"y":542.5,"width":6,"height":3,"rectangularity":0.3}];
    const pink = new Map([[540,[{"width":16,"height":11,"x":16,"y":18,"area":75.5},{"width":26,"height":29,"x":22,"y":9,"area":202}]],[632,[{"width":34,"height":37,"x":13,"y":6,"area":554}]]]);
    const silhouette = [[29,6],[24,12],[26,11],[26,14],[15,18],[19,22],[13,26],[20,34],[18,36],[16,34],[17,42],[25,37],[43,33],[38,28],[46,25],[33,13]];

    function read(points, change = x => x) {
        return ctx.actOneWarningsAgree(fragments, (origin, parts) => {
            const shapes = pink.get(origin.y);
            return ctx.actOneJoinedWarning(parts, origin, shapes) ||
                change(ctx.actOneOverlappingWarning(parts, origin, shapes, () => points));
        });
    }

    const agreed = read(silhouette);
    assert.equal(agreed.arrow.side, 'right');
    assert.equal(agreed.readings.length, 2);
    assert.equal(read(silhouette.map(([x,y]) => [57-x,y])), null);
    assert.equal(read(silhouette, warning => ({...warning, side:'left'})), null);
    assert.equal(read([]), null);
});

test('turn left toward both warnings when one is brighter than the other', () => {
    const ctx = vm.createContext({});
    vm.runInContext(script, ctx);
    const parts = [{"x":530,"y":731,"width":12,"height":8,"rectangularity":0.42207792207792205},{"x":466,"y":597.5,"width":4,"height":7,"rectangularity":0.6388888888888888},{"x":460,"y":579,"width":14,"height":6,"rectangularity":0.33076923076923076}];
    const outlines = {
        589: {wide:[[8,6,33,30,329]], narrow:[[25,16,15,10,64],[9,7,26,29,165]]},
        731: {wide:[[21,20,14,9,70],[8,12,28,26,215.5]], narrow:[[22,20,12,8,32],[9,13,26,23,123]]}
    };
    const retries = [];
    const result = ctx.actOneWarningsAgree(parts, (origin, fragments, wide) => {
        if (!wide) retries.push(origin.y);
        const shapes = outlines[origin.y][wide ? 'wide' : 'narrow'];
        return ctx.actOneJoinedWarning(fragments, origin, shapes.map(
            ([x,y,width,height,area]) => ({x,y,width,height,area})
        ));
    });
    assert.equal(result.arrow.side, 'left');
    assert.deepEqual(retries, [589]);
});

test('distinguish a sliver of the chevron from a health bar', () => {
    const ctx = vm.createContext({});
    vm.runInContext(script, ctx);
    // The frame that would have confirmed the left turn by the crates.
    const parts = [[520.5,729.5,13,19,0.336],[530,731,12,8,0.37],[465.5,597.5,5,7,0.604],[460,579.5,14,7,0.288],[528.5,740.5,17,5,0.289],[452.5,584.5,9,3,0.031]]
        .map(([x,y,width,height,rectangularity]) => ({x,y,width,height,rectangularity}));
    const crops = [[589,[[11,6,33,30,337]],[[28,16,15,10,66],[12,7,26,29,164.5]]],[732,[[25,19,14,9,71],[12,11,28,26,222.5]],[[22,30,17,5,18.5],[26,19,12,8,28],[16,12,12,19,73.5]]]];
    const read = (origin, pieces, wide) => {
        const shapes = crops.find(([y]) => y === origin.y)[wide ? 1 : 2];
        return ctx.actOneJoinedWarning(pieces, origin, shapes.map(
            ([x,y,width,height,area]) => ({x,y,width,height,area})
        ));
    };

    for (const order of [parts, parts.slice().reverse()]) {
        const arrow = ctx.actOneWarningsAgree(order, read).arrow;
        assert.equal(arrow.side, 'left');
        assert.equal(arrow.y, 586, 'track the same arrow between views');
    }
    assert.equal(ctx.actOneWarningsAgree(parts, () => null), null);

    for (const rectangularity of [.65, .95, NaN]) {
        parts[4].rectangularity = rectangularity;
        assert.equal(ctx.actOneWarningsAgree(parts, read), null);
    }
});

test('look back toward the hut after a hit turns Kaeya away', async () => {
    const engine = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/engine.js');
    const hut = {map:'Teyvat', x:-1478.27, y:2195.04};
    const h = harness(true, true);
    const {ctx, source, fresh} = h;
    const request = {
        mission:'questStep', step:'actTwoFaceFieldEnemy', id:'look-back',
        session:source.session, expectedFrameId:source.frameId, createdAt:source.timestamp,
        expectedUid:h.request.expectedUid, lookAt:hut
    };
    const validate = r => engine.validate(r, source.session, source.frameId, {}, source.timestamp);
    assert.ok(!validate(request), validate(request));
    for (const lookAt of [null, {...hut,x:0}, {...hut,move:true}]) {
        assert.ok(validate({...request, lookAt}));
    }

    [source.map,fresh.map] = [{"x":-1494.1,"y":2194.38,"map":"Teyvat","cameraAngle":302},{"x":-1496.89,"y":2195.48,"map":"Teyvat","cameraAngle":308.5}];
    for (const v of [source,fresh]) {
        delete v.hud.hostileDirectionArrow;
        v.hud.enemyBarObservation.candidateCount = 4;
    }
    const side = (view, t) => ctx.actOneHutLookSide(view, request, t);
    assert.equal(side(source, source.timestamp), 'left');
    assert.equal(side(fresh, fresh.timestamp), 'left');
    assert.equal(side(fresh, fresh.timestamp+2000), null);
    for (const change of [{interact:true}, {enemyBars:[{}]}, {world:false}, {lowHealth:true}]) {
        assert.equal(side({...fresh, hud:{...fresh.hud,...change}}, fresh.timestamp), null);
    }

    const turns = [];
    const result = await ctx.actOneFaceCampEnemy(source, fresh, request, {
        checkStop(){}, ready(){}, now:() => fresh.timestamp,
        isCurrent:v => v === fresh, direction:side,
        turn:(_,dx) => turns.push(dx), observe:() => fresh
    });
    assert.deepEqual(turns, [-600]);
    assert.equal(result.viewChanged, false);
});

test('look downhill after defeating the archer on the steps', () => {
    const ctx = vm.createContext({});
    vm.runInContext(script, ctx);

    // Two arrows and a fleck beside the torch, frame 436.
    const parts = [
        [471.5, 621.5, 7, 7, 0.1111111111111111],
        [473, 630, 10, 6, 0.2111111111111111],
        [387, 452.5, 6, 5, 0.125],
        [611.5, 817.5, 11, 9, 0.1],
        [616.5, 814, 3, 4, 0.4166666666666667],
        [598.5, 829.5, 5, 3, 0.25]
    ].map(([x,y,width,height,rectangularity]) => ({x,y,width,height,rectangularity}));
    const contours = [
        [822, [27, 14, 12, 10, 71], [16, 10, 29, 24, 189.5, [[19, 10], [20, 18], [16, 33], [32, 29], [44, 29], [40, 23], [39, 25], [24, 27], [25, 12]]]],
        [626, [22, 15, 16, 11, 82.5], [7, 6, 27, 29, 197.5]]
    ];

    function look(parts, vertices = p => p) {
        return ctx.actOneWarningsAgree(parts, (origin, fragments, wide) => {
            const chip = wide && contours.find(([y]) => y === origin.y);
            if (!chip) return null;
            const shapes = chip.slice(1).map(([x,y,width,height,area,polygon]) =>
                ({x,y,width,height,area,polygon}));
            return ctx.actOneJoinedWarning(fragments, origin, shapes) ||
                ctx.actOneDiagonalWarning(origin, shapes, s => vertices(s.polygon));
        });
    }

    // Keep the upper warning as the reference for the turn.
    assert.equal(look(parts).arrow.y, 622.5);
    assert.equal(look(parts).arrow.side, 'left');

    assert.equal(look(parts.filter(p => p.y > 700)), null);
    assert.equal(look(parts, p => p.map(([x,y]) => [56-x,48-y])), null);
    assert.equal(look([...parts, {...parts[0], x:1500, width:54, rectangularity:.95}]), null);
    assert.equal(look(parts.map(p => p.y > 700 ? p : {...p, rectangularity:.9})), null);
});

test('turn back toward the clearing from the steps', () => {
    const ctx = vm.createContext({});
    vm.runInContext(script, ctx);
    const hut = {map:'Teyvat', x:-1478.27, y:2195.04};
    const view = {map:{...hut, x:-1478.71, y:2201.26, cameraAngle:138}};
    const bearing = ctx.actOneHutBearing(view, hut);
    assert.equal(bearing.side, 'left');
    assert.equal(Math.round(bearing.heading), 71);

    view.map.y = hut.y - 4;
    assert.equal(ctx.actOneHutBearing(view, hut), null);
});

test('see the single warning against the tree on the approach to the fire', () => {
    const ctx = vm.createContext({});
    vm.runInContext(script, ctx);

    const pos = {map:'Teyvat', x:-1490, y:2170};
    const parts = [
        [1469.5, 563, 23, 16],
        [1465, 549, 10, 12],
        [1459, 555.5, 12, 5]
    ].map(([x,y,width,height]) => ({x,y,width,height}));
    const bright = [
        [12, 19, 16, 10, 69],
        [18, 10, 26, 29, 183]
    ].map(([x,y,width,height,area]) => ({x,y,width,height,area}));

    let masks = [];
    function look() {
        return ctx.actOneReadCampWarnings(pos, parts, (origin, pieces, wide) => {
            masks.push(wide);
            return ctx.actOneJoinedWarning(pieces, origin, wide ? bright : []);
        });
    }

    assert.equal(look().arrow.side, 'right');
    assert.deepEqual(masks, [true]);

    masks = [];
    pos.y += 100;
    assert.equal(look(), null);
    assert.deepEqual(masks, [false]);

    masks = [];
    pos.y -= 100;
    parts[0].width = 64;
    assert.equal(look(), null);
    assert.deepEqual(masks, []);
});

test('follow a shot at the hut when the archer has no health bar', async () => {
    const engine = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/engine.js');
    const combat = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/act-two-native-combat.js');
    const {ctx, fresh} = harness(true, true);
    const request = {
        mission:'questStep', step:'actTwoFaceFieldEnemy', id:'follow-shot',
        session, expectedFrameId:6, createdAt:1000, expectedUid:'693306810', approachShooter:true
    };
    const validate = r => engine.validate(r, session, 6, {}, 1000);
    assert.ok(!validate(request), validate(request));
    assert.ok(validate({...request, approachShooter:1}));
    assert.ok(validate({...request, lookAt:{map:'Teyvat', x:-1478.27, y:2195.04}}));

    // He came into view after a right turn from the top of the fence.
    const mark = {"kind":"single-hostile-direction-arrow","side":"right","x":1459,"y":557};
    function frame(n, now, walked = 0) {
        const o = JSON.parse(JSON.stringify(fresh));
        o.frameId = n;
        o.timestamp = now;
        o.map = {
            x:-1490 - walked * .59, y:2170 + walked * .81,
            map:'Teyvat', cameraAngle:n < 8 ? 248.5 : 305.5
        };
        Object.assign(o.hud, {
            health:{current:3963, max:4015},
            hostileDirectionArrow:mark, shooterLevel:n >= 8 ? {x:1032,y:432,score:.85} : null
        });
        Object.assign(o.hud.captureStamp, {frameId:n, capturedAt:now - 80});
        return o;
    }

    async function face({stride = 2, offCenter = false, reversePan = false, searchOnly = false, change = () => {}} = {}) {
        let n = 7, now = 1100, steps = 0, centered = false, pans = 0;
        await ctx.actOneFaceCampEnemy(frame(6, 1000), frame(7, now), {
            ...request, approachShooter:!searchOnly
        }, {
            ...combat,
            checkStop(){}, ready(){},
            direction:() => 'right', isCurrent:() => true, now:() => now,
            turn(_, dx) {
                if (++pans === 1) assert.equal(dx, 600);
                else {
                    // At x1227 the badge was 17 degrees off center.
                    assert.ok(offCenter && !centered && dx >= 170 && dx <= 180);
                    centered = true;
                }
                now += 250;
            },
            observe(hints) {
                now += 240;
                const view = frame(++n, now, stride * steps);
                assert.equal(Boolean(hints?.shooterLevel), !searchOnly);
                if (offCenter) {
                    view.hud.shooterLevel.x = centered ? 941 : 1227;
                    if (centered) {
                        const facing = 305.5 + (reversePan ? -17 : 17);
                        view.map.cameraAngle = facing;
                        view.map.x = -1490 - stride * steps * Math.cos(facing * Math.PI / 180);
                        view.map.y = 2170 - stride * steps * Math.sin(facing * Math.PI / 180);
                    }
                }
                change(view);
                return view;
            },
            advance(_, allowed) {
                assert.ok(allowed());
                steps++;
                now += 520;
            }
        });
        return steps;
    }

    assert.equal(await face(), 4);
    assert.equal(await face({offCenter:true}), 4);
    assert.equal(await face({offCenter:true, reversePan:true}), 0);
    assert.equal(await face({searchOnly:true}), 0);
    assert.equal(await face({stride:0}), 1);
    assert.equal(await face({stride:-2}), 1);
    for (const loseTarget of [
        o => o.hud.shooterLevel.score = .76,
        o => o.hud.shooterLevel.x -= 72,
        o => o.hud.health.current -= 51,
        o => o.hud.enemyBars = [{}],
        o => o.hud.climbing = true,
        o => o.hud.captureStamp.source = 'desktop'
    ]) {
        assert.equal(await face({change:o => o.frameId === 9 && loseTarget(o)}), 0);
    }
});

test('look down the hut path for another attacker after earning EXP', () => {
    const engine = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/engine.js');
    const {ctx, source, fresh, before, award, receipt, request} = harness(true);
    request.lookAt = {map:'Teyvat', x:-1478.27, y:2195.04};
    const validate = r => engine.validate(r, session, source.frameId, {}, request.createdAt);
    assert.ok(!validate(request), validate(request));
    assert.ok(validate({...request, lookAt:{...request.lookAt, y:2000}}));
    for (const view of [source, fresh]) {
        delete view.hud.hostileDirectionArrow;
        view.hud.enemyBarObservation.candidateCount = 4;
        view.map = {map:'Teyvat', x:-1494.1, y:2194.38, cameraAngle:302};
    }

    const side = () => ctx.actOneCombatSearchSide(fresh, request, receipt, before, award, fresh.timestamp);
    assert.equal(side(), 'left');

    award.ocr[1].text = 'Character EXP × 10';
    assert.equal(side(), 'left');
    fresh.hud.enemyBars = [{}];
    assert.equal(side(), null);
    fresh.hud.enemyBars = [];
    // This fight can also take place on the way to the hut.
    receipt.mission = 'navigation';
    assert.equal(side(), null);
    Object.assign(receipt.details.result, {
        interruptedWalk:{
            status:'stopped', reason:'Enemy observed during exploration', fieldFrameId:before.frameId - 2
        },
        entryFrameId:before.frameId - 1
    });
    assert.equal(side(), 'left');

    before.ocr.push(award.ocr[1]);
    assert.equal(side(), null);
});

test('turn toward the hut archer as his arrow passes through the warning', async () => {
    const {ctx, request, source, fresh} = harness(true, true);
    source.map = fresh.map = {map:'Teyvat', x:-1487.9, y:2176, cameraAngle:237};
    // The warning was clear in the first view.
    const arrow = {kind:'single-hostile-direction-arrow', side:'right', x:1461.5, y:513.5};
    source.hud.hostileDirectionArrow = arrow;
    source.hud.enemyBarDiagnostic.fieldCandidates = [{x:arrow.x, y:arrow.y, width:17, height:11}];
    source.hud.enemyBarObservation.candidateCount = 1;

    // Measured in the frame with the flaming arrow. All eleven
    // components stay in the threat scan for the next action.
    const parts = [
        [1489.5,549.5,105,29],
        [1674,526,84,18],
        [1565.5,543.5,45,17],
        [1475.5,514,5,10],
        [1345,562.5,8,9],
        [1324,555,46,8],
        [1286.5,575,31,6],
        [1453.5,544.5,9,5],
        [1679,524.5,26,5],
        [1266,577.5,2,3],
        [1668.5,545.5,41,3]
    ].map(([x,y,width,height]) => rect(x,y,width,height));
    const shapes = [
        {"area":77,"height":5,"vertices":[[56,44],[21,48],[56,48]]},
        {"area":73,"height":11,"vertices":[[19,23],[27,28],[35,23],[27,18]]},
        {"area":229.5,"height":31,"vertices":[[28,9],[26,16],[28,15],[40,23],[28,32],[25,30],[28,36],[27,39],[32,39],[30,37],[37,30],[39,31],[52,23],[38,17]]}
    ];
    const center = ctx.actOneArrowTipAtHill(fresh.map, parts);
    const outline = shape => shape.vertices;
    const mark = ctx.actOneWarningThroughFire(center, shapes, outline);
    assert.equal(mark.side, 'right');

    // A bright rectangle would have the right area and bounds.
    const flare = p => p.area < 160 ? outline(p) : [[25,9],[52,9],[52,37],[25,37]];
    assert.equal(ctx.actOneWarningThroughFire(center, shapes, flare), null);
    assert.equal(ctx.actOneArrowTipAtHill({...fresh.map,x:-1300}, parts), null);
    assert.equal(ctx.actOneArrowTipAtHill(fresh.map, parts.concat(center.tip)), null);

    delete fresh.hud.hostileDirectionArrow;
    fresh.hud.enemyBarDiagnostic.fieldCandidates = parts;
    fresh.hud.enemyBarObservation.candidateCount = parts.length;
    assert.equal(fresh.hud.captureStamp.source, 'game-capture-start');
    fresh.hud.hillCameraWarning = {
        ...mark, session:fresh.session, frameId:fresh.frameId, capturedAt:fresh.hud.captureStamp.capturedAt
    };

    const side = (o, at) => ctx.actOneFirstContactSide(o, request, at);
    assert.equal(side(source, source.timestamp), 'right');
    assert.equal(side(fresh, fresh.timestamp), 'right');
    assert.equal(side(fresh, fresh.timestamp+2000), null);
    assert.equal(ctx.actOneFieldArrowSide(fresh, request, fresh.timestamp), null);
    const turns = [];
    await ctx.actOneFaceCampEnemy(source, fresh, {...request,createdAt:source.timestamp}, {
        checkStop(){}, ready(){}, now:() => fresh.timestamp,
        inSurveyedCamp:() => true, isCurrent:o => o === fresh, direction:side,
        turn:(_,dx) => turns.push(dx), observe:() => fresh
    });
    assert.equal(turns.length, 1);
    assert.ok(turns[0] > 0);

    fresh.hud.hillCameraWarning.frameId--;
    assert.equal(side(fresh, fresh.timestamp), null);
});

test('start a measured turn through a small burn tick in the hut clearing', async () => {
    async function begin(x, damage) {
        const {ctx, source, fresh, run} = harness(false, true);
        source.map = fresh.map = {map:'Teyvat', x, y:2176, cameraAngle:237};
        for (const [o, hp] of [[source,3834], [fresh,3834 - damage]]) {
            Object.assign(o.hud.health, {current:hp, max:4015});
        }

        // Stop at the point where the adapter delegates the measured turn.
        let delegated = false;
        ctx.actOneFaceCampEnemy = async () => {
            delegated = true;
            return {status:'completed', turnSent:false};
        };
        await run();
        return delegated;
    }
    assert.equal(await begin(-1487.9, 10), true);
    assert.equal(await begin(-1487.9, 101), false);
    assert.equal(await begin(-1300, 10), false);
});

test('center a nameplate that overlaps the party list', async () => {
    const {ctx, request, source, fresh} = harness(false, true);
    const here = {map:'Teyvat', x:-1487.9, y:2176, cameraAngle:293.5};
    source.map = {...here, cameraAngle:292};
    fresh.map = here;
    const bar = {x:1696.5, y:312, width:73, height:4, rectangularity:.958};
    const clipped = {x:1663, y:313.5, width:62, height:5, rectangularity:.943};
    function show(o, ...parts) {
        delete o.hud.hostileDirectionArrow;
        o.hud.enemyBarDiagnostic.fieldCandidates = parts;
        o.hud.enemyBarObservation.candidateCount = parts.length;
    }
    show(source, bar);
    show(fresh, clipped);
    const side = (o, now) => ctx.actOneFirstContactSide(o, request, now);
    assert.equal(side(fresh, fresh.timestamp), 'right');
    assert.equal(side(fresh, fresh.timestamp+2000), null);
    assert.equal(ctx.actOneFieldArrowSide(fresh, request, fresh.timestamp), null);

    const turns = [];
    await ctx.actOneFaceCampEnemy(source, fresh, {...request, createdAt:source.timestamp}, {
        checkStop(){}, ready(){}, now:() => fresh.timestamp,
        inSurveyedCamp:() => true, isCurrent:o => o === fresh, direction:side,
        turn:(_,dx) => turns.push(dx), observe:() => fresh
    });
    assert.equal(turns.length, 1);
    assert.ok(370 <= turns[0] && turns[0] <= 390);

    // Preserve ambiguity if there might be two enemies or a flame.
    show(fresh, bar, clipped);
    assert.equal(side(fresh, fresh.timestamp), null);
    show(fresh, {x:1625, y:327, width:72, height:6, rectangularity:.804});
    assert.equal(side(fresh, fresh.timestamp), 'right');
    show(fresh, {...bar,rectangularity:.799});
    assert.equal(side(fresh, fresh.timestamp), null);
    show(fresh, {...bar,x:1920-bar.x});
    assert.equal(side(fresh, fresh.timestamp), 'left');
    fresh.map = {...here,x:-1300};
    assert.equal(side(fresh, fresh.timestamp), null);
});

test('stay on the slope archer as his gold damage animation fades', () => {
    const native = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/act-two-native-combat.js');
    const {ctx} = harness(false, true);
    const map = {map:'Teyvat', x:-1503.9921875, y:2181.87890625};
    const red = {x:1049, y:426, width:14, height:4, rectangularity:.987};
    const stamp = {session, frameId:22, capturedAt:7200, source:'game-capture-start'};

    // White pixels in the game's targeting triangle, measured in the
    // frame where the controller lost sight of the wounded archer.
    const bounds = {x:22, y:31, width:17, height:11};
    let pixels = [
        "#################",
        ".###############.",
        "..#############..",
        "...###########...",
        "....#########....",
        ".....#######.....",
        ".....#######.....",
        ".....######......",
        "......####.......",
        ".......###.......",
        "........##......."
    ];
    class Rect {
        constructor(x,y,w,h) { Object.assign(this,{x,y,w,h}); }
    }
    const cv = {
        Rect, Scalar:Rect, RetrievalModes:{}, ContourApproximationModes:{},
        Cv2:{
            boundingRect:() => bounds,
            countNonZero({x,y,w,h}) {
                return pixels.slice(y-bounds.y, y-bounds.y+h).reduce((n, row) =>
                    n + row.slice(x-bounds.x, x-bounds.x+w).split('#').length - 1, 0);
            }
        }
    };
    const mask = {findContoursAsArray:() => [bounds], subMat:r => r};
    const crop = {srcMat:{inRange:() => mask}};
    const img = {deriveCrop(...args) {
        assert.deepEqual(args,[1043,366,60,54]);
        return crop;
    }};
    const read = center => ctx.actOneReadTargetArrow(img, center, cv, () => {}, 'distant');
    const mustNotRead = () => assert.fail('Only check a single short bar in the clearing');
    for (const tips of [[],[red,red],[{...red,rectangularity:.6}]]) {
        assert.equal(ctx.actOneSelectedHillBar(map, stamp, tips, mustNotRead), null);
    }
    assert.equal(ctx.actOneSelectedHillBar({...map,x:-1300}, stamp, [red], mustNotRead), null);

    const {bar} = ctx.actOneSelectedHillBar(map, stamp, [red], read);
    const source = {session, frameId:22, map, hud:{captureStamp:stamp,enemyBars:[bar]}};
    assert.equal(native.targets(source)[0].width, 14);
    assert.equal(native.targets({...source,frameId:23}).length, 0);
    assert.equal(native.targets({...source,map:{...map,x:-1300}}).length, 0);
    delete bar.selection;
    assert.equal(native.targets(source).length, 0);

    pixels = pixels.map(r => '#'.repeat(r.length));
    assert.equal(ctx.actOneSelectedHillBar(map, stamp, [red], read), null);
});

test('turn once to see the bar behind the quest icon on the return from the hill', async () => {
    const {ctx, request, source, fresh} = harness(false, true);
    const here = {"map":"Teyvat","x":-1303,"y":2107,"cameraAngle":146};
    const parts = [
        {"x":89,"y":224,"width":26,"height":4,"rectangularity":0.94},
        {"x":59,"y":224,"width":26,"height":4,"rectangularity":0.667},
        {"x":1701.5,"y":75.5,"width":15,"height":3,"rectangularity":0.929}
    ];
    for (const view of [source, fresh]) {
        view.map = {...here};
        delete view.hud.hostileDirectionArrow;
        view.hud.enemyBarDiagnostic.fieldCandidates = parts;
        view.hud.enemyBarObservation.candidateCount = parts.length;
    }
    const side = (o,t) => ctx.actOneFirstContactSide(o, request, t);
    assert.equal(side(fresh, fresh.timestamp), 'left');
    const turns = [];
    await ctx.actOneFaceCampEnemy(source, fresh, {...request, createdAt:source.timestamp}, {
        checkStop(){}, ready(){}, now:() => fresh.timestamp,
        inSurveyedCamp:() => false, isCurrent:o => o === fresh, direction:side,
        turn:(_,dx) => turns.push(dx), observe:() => fresh, advance:assert.fail
    });
    assert.equal(turns.length, 1);
    assert.ok(turns[0] >= -450 && turns[0] <= -400);

    assert.equal(side(fresh, fresh.timestamp + 1001), null);
    fresh.map.x += 50;
    assert.equal(side(fresh, fresh.timestamp), null);
    fresh.map.x -= 50;
    const [a,b,c] = parts;
    for (const contradict of [[a,c], [a,{...b, y:b.y+6},c], [a,b,{...c, width:66}]]) {
        fresh.hud.enemyBarDiagnostic.fieldCandidates = contradict;
        fresh.hud.enemyBarObservation.candidateCount = contradict.length;
        assert.equal(side(fresh, fresh.timestamp), null);
    }

    fresh.hud.enemyBarObservation.candidateCount = 1;
    for (const [x,expected] of [[821.5,'left'], [1284,'right'], [1920,null]]) {
        fresh.hud.enemyBarDiagnostic.fieldCandidates = [{x, y:133, width:45, height:2, rectangularity:1}];
        assert.equal(side(fresh, fresh.timestamp), expected);
    }
});

// Red and white masks from the retreating archer's health bar.
// The second view was farther away as he retreated towards the fence.
// In the third he sidestepped to the edge of the screen by the pot.
const lastRedPixels = [
    {
        "red": {
            "x": 678,
            "y": 375.5,
            "width": 6,
            "height": 7,
            "rectangularity": 0.85
        },
        "pixels": [
            "..####",
            "..####",
            ".#####",
            "######",
            "######",
            "######",
            ".#####"
        ],
        "box": {
            "x": 25,
            "y": 19,
            "width": 25,
            "height": 19
        },
        "arrow": [
            ".#####...#####.....#####.",
            "#########################",
            ".#######################.",
            "..#####################..",
            "..####################...",
            "...##################....",
            "....#################....",
            ".....###############.....",
            "......#############......",
            ".......###########.......",
            ".......###########.......",
            ".......##########........",
            "........#########........",
            ".........#######.........",
            "..........#####..........",
            "..........#####..........",
            "...........###...........",
            "............#............",
            "............#............"
        ]
    },
    {
        "red": {
            "x": 638.5,
            "y": 397.5,
            "width": 5,
            "height": 7,
            "rectangularity": 0.625
        },
        "pixels": [
            "...##",
            "..###",
            ".####",
            "#####",
            ".####",
            "..###",
            "...##"
        ],
        "box": {
            "x": 20,
            "y": 24,
            "width": 21,
            "height": 15
        },
        "arrow": [
            "#####################",
            "####################.",
            ".##################..",
            "..#################..",
            "...###############...",
            "....#############....",
            ".....############....",
            "......##########.....",
            "......#########......",
            "......########.......",
            ".......#######.......",
            "........#####........",
            ".........###.........",
            ".........###.........",
            ".........###........."
        ]
    },
    {
        "red": {
            "x": 130,
            "y": 510,
            "width": 6,
            "height": 6,
            "rectangularity": 0.84
        },
        "pixels": [
            "..####",
            ".#####",
            "######",
            "######",
            ".#####",
            "..####"
        ],
        "box": {
            "x": 18,
            "y": 31,
            "width": 21,
            "height": 16
        },
        "arrow": [
            "#####################",
            ".####################",
            "..##################.",
            "..#################..",
            "...###############...",
            "....#############....",
            "....#############....",
            ".....############....",
            "......##########.....",
            ".......########......",
            ".......#######.......",
            "........######.......",
            "........#####........",
            ".........####........",
            "..#.......##.........",
            "..##...#..##........."
        ]
    }
];

test('finish the archer with only the pointed end of his health bar left', () => {
    const native = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/act-two-native-combat.js');
    const {ctx} = harness(false, true);
    const map = {map:'Teyvat', x:-1475.9375, y:2199.6279296875};
    const stamp = {session, source:'game-capture-start', frameId:57, capturedAt:3000};

    function match({red, pixels, box, arrow}, tips=[red]) {
        // The red shape and the white triangle must come from the same image.
        const tile = (rows, {x,y}) => ({
            findContoursAsArray:() => [box],
            subMat(r) {
                let count = 0;
                for (let j=r.y; j<r.y+r.h; ++j)
                    for (let i=r.x; i<r.x+r.w; ++i)
                        if (rows[j-y]?.[i-x] === '#') ++count;
                return {count};
            }
        });
        function Rect(x,y,w,h) { Object.assign(this,{x,y,w,h}); }
        const cv = {Rect, Scalar:Rect, RetrievalModes:{}, ContourApproximationModes:{},
            Cv2:{boundingRect:b => b, countNonZero:v => v.count}};
        const pos = {x:red.x-red.width/2, y:red.y-red.height/2};
        const img = {deriveCrop(...args) {
            assert.deepEqual(args,[pos.x+10,pos.y-58,60,54]);
            return {srcMat:{inRange:() => tile(arrow,box)}};
        }};
        return ctx.actOneSelectedGuard(map,stamp,tips,
            r => ctx.actOneRedBarEnd(tile(pixels,pos),pos.x,pos.y,r.width,r.height,cv,() => {}),
            b => ctx.actOneReadTargetArrow(img,b,cv,() => {},'pointedEnd'));
    }

    const square = rows => rows.map(r => '#'.repeat(r.length));
    for (const view of lastRedPixels) {
        const {bar} = match(view);
        const f = {session, frameId:57, map, hud:{captureStamp:stamp, enemyBars:[bar]}};
        assert.equal(native.targets(f)[0],bar);
        assert.equal(native.targets({...f,frameId:58}).length,0);
        assert.equal(native.targets({...f,map:{...map,x:-1200}}).length,0);
        assert.equal(match(view,[view.red,view.red]),null);
        assert.equal(match({...view,pixels:square(view.pixels)}),null);
        assert.equal(match({...view,arrow:square(view.arrow)}),null);
        assert.equal(match({...view,box:{...view.box,x:view.box.x-7}}),null);
    }
});

test('see the four-pixel bar that steps down one row by the hut', () => {
    const {ctx} = harness(false, true);
    // In this image the detector found two full rows and dropped the guard.
    const candidate = {"x":1324.5,"y":557.5,"width":67,"height":7,"rectangularity":0.4734848484848485};
    const pixels = [
        '.############################......................................',
        '##################################...................#.............',
        '#################################################################..',
        '###################################################################',
        '..............#####################################################',
        '...........................................................#######.',
        '................................................................#..'
    ];
    function Rect(x,y,w,h) { Object.assign(this,{x,y,w,h}); }
    const cv = {Rect, Cv2:{countNonZero:m => m.count}};
    function measure(tile=pixels, map={"x":-1488.171875,"y":2174.0107421875,"map":"Teyvat","cameraAngle":251.5}, bar=candidate) {
        const mask = {
            subMat({x,y,w,h}) {
                const parts = tile.slice(y, y+h).map(row => row.slice(x, x+w));
                return {count:parts.join('').replaceAll('.','').length};
            }
        };
        return ctx.actOneMeasureThinHillBar(map,bar,mask,1291,554,cv,() => {});
    }
    const bar = measure();
    assert.equal(bar.width,51);
    assert.equal(bar.height,3);
    assert.equal(bar.partialFill.width,63);

    // Two-pixel lines, holes, other locations, wrong scale.
    assert.equal(measure(pixels.map((r,i) => (i < 2 ? '#' : '.').repeat(r.length))),null);
    assert.equal(measure(pixels.map(r => r.slice(0,30) + '.' + r.slice(31))),null);
    assert.equal(measure(pixels,{map:'Teyvat',x:-1200,y:2100}),null);
    assert.equal(measure(pixels,undefined,{...candidate,height:12}),null);
});

test('keep looking left when the warning fades against the sand', async () => {
    const {ctx} = harness(true, true);
    // Just six red pixels in the warning. Both pink parts are
    // visible in a small region around them on the same image.
    const flecks = [{"x":470.5,"y":613.5,"width":1,"height":1,"rectangularity":0},{"x":472.5,"y":618.5,"width":1,"height":1,"rectangularity":0},{"x":474.5,"y":618.5,"width":1,"height":1,"rectangularity":0},{"x":479,"y":635,"width":2,"height":2,"rectangularity":0},{"x":479.5,"y":640.5,"width":1,"height":1,"rectangularity":0}];
    const contours = [rect(21,18,16,11,75.5), rect(6,10,28,29,204.5)];
    const center = ctx.actOneWarningCluster(flecks,false,1);
    assert.equal(ctx.actOneWarningCluster(flecks),null);
    assert.equal(ctx.actOneJoinedWarning(flecks,center,[contours[1]]),null);
    assert.equal(ctx.actOneWarningCluster(flecks.concat(flecks),false,1),null);

    const {arrow} = ctx.actOneJoinedWarning(flecks,center,contours);
    assert.deepEqual([arrow.side,arrow.x,arrow.y],['left',476,626.5]);

    const poses = [
        {"frameId":6,"capturedAt":1000,"timestamp":1236,"map":{"x":-1479.45703125,"y":2202.544921875,"map":"Teyvat","cameraAngle":150.5}},
        {"frameId":7,"capturedAt":1719,"timestamp":1956,"map":{"x":-1479.45703125,"y":2202.544921875,"map":"Teyvat","cameraAngle":150.5}},
        {"frameId":8,"capturedAt":2276,"timestamp":2521,"map":{"x":-1479.458984375,"y":2202.544921875,"map":"Teyvat","cameraAngle":93}}
    ];
    const previous = {kind:arrow.kind, side:'left', x:495, y:673.5};
    function frame({frameId,capturedAt,timestamp,map}, mark) {
        const stamp = {session,frameId,capturedAt,source:'game-capture-start'};
        return {session,frameId,timestamp,map,ocr:[uid],hud:{
            world:true, groundControls:true, objectives:[], enemyBars:[],
            health:{current:3928, max:4015}, captureStamp:stamp, hostileDirectionArrow:mark,
            enemyBarDiagnostic:{fieldCandidates:[mark]},
            enemyBarObservation:{...stamp, version:1, state:'ambiguous', candidateCount:1, acceptedCount:0,
                kind:'normal-ground-enemy-observation-v1', reason:'unanchored_bar_shaped_components'}
        }};
    }

    async function look(mark=arrow, approachShooter=true) {
        const turns = [];
        let current = frame(poses[1],previous);
        const req = {session,expectedFrameId:6,createdAt:1500,approachShooter};
        await ctx.actOneFaceCampEnemy(frame(poses[0],previous),current,req,{
            now:() => current.timestamp, checkStop(){}, ready(){},
            inSurveyedCamp:ctx.actOneInHillClearing, atHillCamp:ctx.actOneInHillClearing,
            isCurrent:o => o === current, direction:(o,t) => ctx.actOneFieldArrowSide(o,req,t),
            turn:(o,dx) => turns.push([o.frameId,dx]),
            observe:() => current = frame(poses[2],mark)
        });
        return turns;
    }
    assert.deepEqual(await look(),[[7,-600],[8,-600]]);
    assert.deepEqual(await look(previous),[[7,-600]]);
    assert.deepEqual(await look(arrow,false),[[7,-600]]);
});

test('reuse a blank tracker reading during a fight at the hut', () => {
    const {ctx} = harness(false,true);
    const previous = {frameId:13,session,map:{"x":-1481.296875,"y":2201.478515625,"map":"Teyvat","cameraAngle":39}};
    const req = {mission:'questStep', step:'actTwoFieldCombat', session};
    const rows = [{...uid,width:182,height:17}];
    const quest = {x:80,y:242,width:290,height:18,text:'Go to the Guild'};
    const tryWith = (screen, frame=14, p=previous) => ctx.actOneMayReuseBlankTracker(req,p,frame,screen);
    assert.ok(tryWith(rows));
    assert.equal(tryWith(rows.concat(quest)),false);
    assert.equal(tryWith([]),false);
    assert.equal(tryWith(rows,15),false);
    assert.equal(tryWith(rows,14,{...previous,session:'old'}),false);

    class Scalar extends Array {}
    ctx.OpenCvSharp = {OpenCvSharp:{Scalar,Cv2:{countNonZero:n => n}}};
    let pixel, disposed;
    const srcMat = {
        inRange(low,high) {
            return Number(pixel.every((v,i) => low[i] <= v && v <= high[i]));
        }
    };
    const img = {deriveCrop:(x,y,w,h) => {
        assert.deepEqual([x,y,w,h],[65,230,630,85]);
        return {srcMat};
    }};

    const blank = bgr => {
        pixel = bgr;
        disposed = [];
        return ctx.noTrackerInk(img,obj => disposed.push(obj),65,630,85,true);
    };
    assert.ok(blank([31,60,51]));
    assert.deepEqual(disposed,[0,0,{srcMat}]);
    for (const color of [[175,175,175],[0,135,190],[255,255,255],[110,205,255]])
        assert.equal(blank(color),false);
    assert.equal(blank(null),false); // Failed mask requires the ordinary OCR pass.

    const cv = ctx.OpenCvSharp.OpenCvSharp;
    cv.ColorConversionCodes = {BGR2HSV:1};
    let hue;
    srcMat.cvtColor = () => ({
        inRange(low,high) { return {count:Number(hue >= low[0] && hue <= high[0])}; }
    });
    cv.Cv2.bitwiseAnd = (a,b,dest) => dest.count = a.count & b;
    cv.Cv2.countNonZero = n => n.count ?? n;

    hue = 42;
    assert.ok(blank([125,244,197])); // Grass at the very bottom of the tracker
    assert.equal(disposed.length,5);
    for (hue of [22,27,30,35]) assert.equal(blank([0,205,255]),false);
});

test('keep sight of a nearly defeated guard after his targeting arrow vanishes', () => {
    const {ctx} = harness(false, true);
    const native = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/act-two-native-combat.js');
    const map = {"x":-1488.490234375,"y":2191.99609375,"map":"Teyvat","cameraAngle":195};
    const stamp = {session, source:'game-capture-start', frameId:30, capturedAt:4300};
    const tip = {"x":649,"y":471.5,"width":4,"height":5,"rectangularity":0.7083333333333334};
    const seesBadge = (x,y) => x === 641 && y === 442;
    const measure = (known=[], read=seesBadge, parts=[tip]) =>
        ctx.actOneLabeledHutGuard(map,stamp,parts,known,read);

    const bar = measure();
    assert.ok(bar.levelBadge);
    assert.ok(measure([tip]).levelBadge); // Full OCR may have picked up the Lv. too.
    assert.equal(measure([],() => false),null);

    const skip = () => assert.fail('busy views and full bars do not need this check');
    assert.equal(measure([tip], skip, [tip,tip]),null);
    assert.equal(measure([], skip, [{...tip,width:65}]),null);

    const view = {session,frameId:30,map,hud:{
        health:{current:3904,max:4015}, enemyBars:[bar], captureStamp:stamp
    }};
    assert.deepEqual(native.targets(view),[bar]);
    bar.levelBadge.frameId = 29;
    assert.equal(native.targets(view).length,0);
    bar.levelBadge.frameId = 30;
    bar.levelBadge.left += 6;
    assert.equal(native.targets(view).length,0);
});

test('approach the archer at the pot as his badge grows', async () => {
    const native = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/act-two-native-combat.js');
    const acquisition = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/act-two-combat-acquisition.js');
    const {ctx} = harness(false,true);
    const stamp = {session, source:'game-capture-start', frameId:12, capturedAt:1000};
    const map = {"x":-1482.24609375,"y":2193.59765625,"map":"Teyvat","cameraAngle":195};

    async function approach(tip, ...expectedCrops) {
        const reads = [];
        const guard = ctx.actOneLabeledHutGuard(map,stamp,[tip],[],(...region) => {
            reads.push(region);
            return reads.length === expectedCrops.length;
        });
        assert.deepEqual(reads,expectedCrops);
        const view = {session,frameId:12,map,timestamp:1200,hud:{
            health:{current:3846,max:4015}, enemyBars:[guard], captureStamp:stamp,
            objectives:[], world:true, groundControls:true
        }};

        const batch = await native.fieldSequence(view,{
            now:() => view.timestamp, checkStop(){}, sleep(){}, encounterDeadline:34000,
            eligible:v => native.encounter(v,view.timestamp,v.session,() => true,false,true),
            canStrafe:true, cameraDelta:acquisition.cameraDelta,
            turn(dx) { throw Error('turn ' + dx); },
            forward(o, sprint, strafe) { throw Error('forward ' + strafe); }
        });
        return batch.error;
    }

    const distant = {x:649, y:478.5, width:4, height:5, rectangularity:.8};
    const close = {"x":462,"y":498,"width":6,"height":6,"rectangularity":0.78};
    assert.equal(await approach(distant,[641,449,1]),'turn -126');
    assert.equal(await approach(close,[451,458,4/3]),'forward VK_A');
    const edge = {"x":156,"y":497,"width":4,"height":6,"rectangularity":0.8666666666666667};
    assert.equal(await approach(edge,[146,457,4/3],[148,467,1],[147,462,7/6]),'turn -200');
});

test('shoot a sidestepping archer across the cooking pot', async () => {
    const native = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/act-two-native-combat.js');
    const {ctx} = harness(false,true);
    const view = {
        "session": "live",
        "frameId": 13,
        "timestamp": 1500,
        "map": {
            "x": -1480.142578125,
            "y": 2191.015625,
            "map": "Teyvat",
            "cameraAngle": 163.5
        },
        "ocr": [
            {
                "text": "Amber",
                "x": 1690,
                "y": 347,
                "width": 71,
                "height": 23
            },
            {
                "text": "2",
                "x": 1856,
                "y": 353,
                "width": 33,
                "height": 29
            }
        ],
        "hud": {
            "health": {
                "current": 3788,
                "max": 4015
            },
            "captureStamp": {
                "session": "live",
                "frameId": 13,
                "capturedAt": 1200,
                "source": "game-capture-start"
            },
            "enemyBars": [
                {
                    "x": 641,
                    "y": 448.5,
                    "width": 4,
                    "height": 5,
                    "rectangularity": 0.8333333333333334,
                    "levelBadge": {
                        "session": "live",
                        "frameId": 13,
                        "capturedAt": 1200,
                        "source": "game-capture-start",
                        "left": 633,
                        "top": 419,
                        "scale": 1
                    }
                }
            ],
            "world": true,
            "groundControls": true,
            "objectives": []
        }
    };

    assert.equal(native.canUseBow(view),true);
    for (const change of [{frameId:1},{session:'other'},{map:{...view.map,x:-1300}},{ocr:view.ocr.slice(1)}])
        assert.equal(native.canUseBow({...view,...change}),false);

    async function fight(greenLength) {
        const cv = {Scalar:Array, Cv2:{countNonZero:() => 3*greenLength}};
        const img = {deriveCrop(...args) {
            assert.deepEqual(args,[1693,380,64,3]);
            return {srcMat:{inRange(){}}};
        }};
        view.hud.amberFit = ctx.actOneAmberCanFight(img,cv,() => {});

        const batch = await native.fieldSequence(view,{
            now:() => 1500, checkStop(){}, sleep(){}, encounterDeadline:34000,
            eligible:v => native.encounter(v,1500,v.session,() => true,false,true),
            turn() { throw Error('face him for melee'); },
            actionId:i => 'rotation-' + i,
            run(o,index,tower,bow) {
                assert.equal(tower,false);
                assert.equal(bow,true);
                throw Error(native.fieldStrategy(o,index,bow));
            }
        });
        return batch.error;
    }
    assert.equal(await fight(64),'安柏 attack(1); 凯亚 wait(0.16)');
    assert.equal(await fight(32),'face him for melee');
});

test('follow the warning to the shooter as his health bar fades', async () => {
    const combat = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/act-two-native-combat.js');
    const {ctx, fresh} = harness(true, true);

    async function follow(change = () => {}, x=-1487.1, y=2176.7) {
        let n = 7, now = 1200, steps = 0;
        const pans = [];

        function scene(i) {
            const o = JSON.parse(JSON.stringify(fresh)), h = o.hud;
            const yaw = i < 8 ? 247.5 : i === 8 ? 303.5 : i === 9 ? 305 : 334.5;
            const d = steps * 1.55, r = yaw * Math.PI / 180;
            Object.assign(o, {session, frameId:i, timestamp:now,
                map:{map:'Teyvat', cameraAngle:yaw,
                    x:x - d*Math.cos(r), y:y - d*Math.sin(r)}});
            Object.assign(h, {
                health:{current:3700,max:4015}, enemyBars:i === 8 ? [{"x":1520,"y":299,"width":56,"height":4,"rectangularity":0.9878787878787879}]: [],
                hostileDirectionArrow:i < 8 ? {x:1462,y:493,side:'right',kind:'single-hostile-direction-arrow'} : null,
                shooterLevel:i < 9 ? null : {x:i === 9 ? 1445 : 941, y:296, score:.836}
            });
            const stamp = {session,frameId:i,capturedAt:now-80};
            Object.assign(h.captureStamp, stamp);
            Object.assign(h.enemyBarObservation, stamp, {
                state:i === 8 ? 'threat' : 'clear', acceptedCount:h.enemyBars.length,
                reason:i === 8 ? 'outdoor_bar_candidates' : 'no_bar_shaped_components'
            });
            change(i, h);
            return o;
        }

        const request = {session, expectedFrameId:6, createdAt:1000, approachShooter:true};
        await ctx.actOneFaceCampEnemy(scene(6), scene(7), request, {
            ...combat, now:() => now, ready(){}, checkStop(){},
            direction:() => 'right', isCurrent:() => true,
            turn(_, dx) { pans.push(dx); now += 250; },
            observe(hints) {
                now += 240;
                return scene(++n);
            },
            advance(_, allowed) {
                assert.ok(allowed());
                steps++;
                now += 520;
            }
        });
        return {pans, steps};
    }

    const followed = await follow();
    assert.deepEqual(followed, {pans:[600, 290], steps:4});
    assert.deepEqual(await follow(undefined,-1295.35,2101.97), followed);
    const heading = 305 + Math.atan((1486.5 - 960) / 910) * 180 / Math.PI;
    for (const [yaw, x] of [[305,1445], [334.5,941]]) {
        const crop = ctx.actOneShooterLabelRegion({heading, y:310-14}, yaw);
        assert.equal(crop.width * crop.height, 160*96);
        // Entire "Lv." glyph from the next image falls inside the crop.
        assert.ok(x >= crop.left && x + 26 <= crop.left + crop.width);
        assert.ok(296 >= crop.top && 296 + 18 <= crop.top + crop.height);
    }
    for (const loseHim of [
        (i, h) => { if (i === 8) h.enemyBarObservation.frameId--; },
        (i, h) => { if (i === 8) h.enemyBars[0].x = 684; },
        (i, h) => { if (i === 9) h.shooterLevel.x -= 100; }
    ]) {
        assert.deepEqual(await follow(loseHim), {pans:[600], steps:0});
    }

    const hurt = await follow((i,h) => { if (i >= 9) h.health.current -= 5; });
    assert.deepEqual(hurt, {pans:[600, 290], steps:0});
});

test('attack the wounded archer as he fires from the rocks', () => {
    const native = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/act-two-native-combat.js');
    const {ctx} = harness(false,true);
    const stamp = {session, source:'game-capture-start', frameId:340, capturedAt:1000};
    const map = {"x":-1505.16015625,"y":2182.609375,"map":"Teyvat","cameraAngle":354};
    const parts = [
        {"x":1143,"y":394,"width":10,"height":8,"rectangularity":0.42857142857142855},
        {"x":1144.5,"y":288.5,"width":17,"height":5,"rectangularity":0.921875},
        {"x":1169,"y":366.5,"width":4,"height":3,"rectangularity":0.16666666666666666},
        {"x":1153.5,"y":360.5,"width":3,"height":3,"rectangularity":0.125}
    ];

    let reads = 0;
    function label(...crop) {
        ++reads;
        assert.deepEqual(crop, [1129,254,7/6]);
        return true;
    }

    const bar = ctx.actOneLabeledHutGuard(map,stamp,parts,[],label);
    assert.equal(bar.x, parts[1].x);
    assert.equal(reads, 1);
    const view = {map, session, frameId:340, timestamp:1200,
        ocr:[{text:'Amber',x:1688,y:348},{text:'2',x:1853,y:350}],
        hud:{objectives:[], world:true, groundControls:true, enemyBars:[bar], health:{current:3902,max:4015}, captureStamp:stamp}};
    const eligible = v => native.encounter(v, view.timestamp, session, () => true, false, true);
    assert.equal(Boolean(eligible(view)), true);
    assert.equal(Boolean(eligible({...view,frameId:341})), false);
    assert.equal(native.canUseBow(view), false);

    for (const scene of [parts.filter((_,i) => i !== 1), [...parts,{...parts[1],x:720}]]) {
        assert.equal(ctx.actOneLabeledHutGuard(map,stamp,scene,[],label), null);
        assert.equal(reads, 1);
    }
});

test('look up at the wounded archer when he shoots from the rock', async () => {
    const native = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/act-two-native-combat.js');
    const {ctx, fresh} = harness(false,true);
    const parts = [{"x":1040,"y":739,"width":4,"height":4,"rectangularity":0.5555555555555556},{"x":1321.5,"y":153,"width":15,"height":4,"rectangularity":0.9404761904761905},{"x":1109,"y":633.5,"width":2,"height":3,"rectangularity":0.25}];
    const map = {"x":-1505.947265625,"y":2181.9384765625,"map":"Teyvat","cameraAngle":353};
    const uid = '123456789';
    const request = {session, step:'actTwoFieldCombat', entryScene:'world',
        expectedFrameId:5, createdAt:1000, deadlineMs:30000, expectedUid:uid};

    async function face(change = () => {}) {
        let now = 1200, pitch = 0;
        function scene(n) {
            const {hud:h} = JSON.parse(JSON.stringify(fresh));
            const stamp = {session, frameId:n, capturedAt:now};
            const dy = Math.round(pitch * 70/240);
            h.captureStamp = {...stamp, source:'game-capture-start'};
            h.enemyBarObservation = {...h.enemyBarObservation, ...stamp, state:'threat',
                candidateCount:1, acceptedCount:1};
            Object.assign(h,{objectives:[], interact:false, hostileDirectionArrow:null});
            h.health = {current:3858-(n-6)*10, max:4015};
            const seen = ctx.actOneLabeledHutGuard(map,stamp,
                parts.map(b => ({...b, y:b.y + dy})), [],
                (left,top,scale) => left === 1307 && top === 120+dy && scale === 13/12);
            assert.ok(seen);
            h.enemyBars = [seen];
            h.enemyBarDiagnostic = {fieldCandidates:[seen]};
            const o = {session, frameId:n, map, hud:h, timestamp:now,
                ocr:[{text:uid,x:1800,y:1040}]};
            if (n === 7) change(h);
            return o;
        }

        return native.frameHutGuards(scene(6), request, {
            now:() => now, original:() => true, checkStop(){},
            raiseCamera(_, amount){ pitch = amount; now += 220; },
            observe(){ now += 250; return scene(pitch ? 8 : 7); }
        });
    }

    const bow = await face();
    assert.equal(bow.frameId, 8);
    assert.ok(Math.abs(bow.hud.enemyBars[0].y - 430) <= 10);
    for (const lost of [
        h => h.enemyBars[0].levelBadge.frameId--,
        h => h.health.current = 3400,
        h => h.climbing = true
    ]) {
        await assert.rejects(() => face(lost), /before Kaeya could look up/);
    }
});

test('let Amber fight the Dendro enemy in the grass', async () => {
    const native = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/act-two-native-combat.js');
    const stamp = {session, frameId:195, capturedAt:1500};
    const fieryRain = '安柏 q; 凯亚 wait(0.16)';

    function scene(bar) {
        const aura = {...stamp, fieryRainReady:true, x:bar.x - bar.width/2 + 32, y:Math.round(bar.y)-42};
        return {...stamp, timestamp:1520, map:{"x":-1152.546875,"y":2053.4384765625,"map":"Teyvat","cameraAngle":154},
            ocr:[{text:'Amber',x:1685,y:342},{text:'2',x:1856,y:353}], hud:{
                health:{current:3580,max:4015}, objectives:[], world:true, groundControls:true, amberFit:true,
                captureStamp:{...stamp, source:'game-capture-start'},
                enemyBars:[{...bar,dendro:aura}]
            }
        };
    }

    const toTheLeft = scene({"x":520,"y":518.5,"width":30,"height":5,"rectangularity":0.8405172413793104});
    assert.equal(native.canUseBow(toTheLeft),false);
    const view = scene({"x":833,"y":511,"width":12,"height":4,"rectangularity":0.8636363636363636});
    assert.equal(native.canUseBow(view),true);
    for (const change of [{frameId:196},{session:'other'},{map:{...view.map,y:2218}}])
        assert.equal(native.canUseBow({...view,...change}),false);


    async function fight(encounterDeadline=34000) {
        return native.fieldSequence(view, {
            now:() => 1530, checkStop(){}, sleep(){}, encounterDeadline,
            eligible:o => native.encounter(o,1530,session,() => true,false,true),
            actionId:() => 'fiery-rain',
            run(o,index,_,amber) { throw Error(native.fieldStrategy(o,index,amber)); },
            forward() { throw Error('walk'); }
        });
    }
    assert.equal((await fight()).error,fieryRain);

    assert.equal(native.rotationBudget(fieryRain), 5500);
    assert.equal(native.rotationBudget('安柏 attack(1); 凯亚 wait(0.16)'), 4000);
    const tooLate = await fight(1530 + 5800);
    assert.notEqual(tooLate.error, fieryRain);
    assert.ok(!tooLate.turns?.length);
    view.hud.amberFit = false;
    assert.notEqual((await fight()).error,fieryRain);

    view.hud.amberFit = true;
    view.hud.enemyBars[0].dendro.fieryRainReady = false;
    assert.equal(native.canUseBow(view),false);
    assert.notEqual((await fight()).error,fieryRain);

    delete view.hud.enemyBars[0].dendro.fieryRainReady;
    assert.equal(native.canUseBow(view),false);
});


test('wait for the fire to go out when Kaeya is standing away from it', () => {
    const camera = vm.createContext({});
    vm.runInContext(script,camera);

    // Beside the bush after Amber used Fiery Rain.
    const flecks = [{"x":663.5,"y":559,"width":9,"height":16,"rectangularity":0.39166666666666666},{"x":705.5,"y":552,"width":17,"height":16,"rectangularity":0.2375},{"x":590.5,"y":554,"width":7,"height":12,"rectangularity":0.38636363636363635},{"x":695,"y":557.5,"width":8,"height":11,"rectangularity":0.32857142857142857},{"x":718,"y":547.5,"width":12,"height":11,"rectangularity":0.09090909090909091},{"x":511.5,"y":581,"width":13,"height":10,"rectangularity":0.032407407407407406}];
    function canWait(parts, flame=true) {
        const counts = [95,11,110,66,61,69];
        return camera.actOneFireBesidePlayer(parts, () => flame ? counts.shift() : 0);
    }
    assert.equal(canWait(flecks),true);
    assert.equal(canWait(flecks,false),false);
    for (const change of [
        {x:960}, {y:770}, {width:20,height:4,rectangularity:.97}
    ]) assert.equal(canWait([{...flecks[0], ...change}, ...flecks.slice(1)]),false);
});


test('follow a vine that was visible when Amber raised her bow', () => {
    const camera = vm.createContext({});
    vm.runInContext(script,camera);

    const before = {x:960,y:646,quality:.94};
    const weak = {x:936,y:550,quality:.76};
    const after = {x:936,y:562,quality:.93};

    const pixels = new Set();
    camera.actOneVineView = () => {
        const chip = {};
        pixels.add(chip);
        return chip;
    };
    camera.actOneFindBriars = image => image;
    camera.actOneFollowVine = () => after;

    for (const [delay,track,inSight,expected] of [
        [400, before, true, after], [1400, before, true, weak],
        [400, null, true, weak], [400, before, false, weak],
        [0, before, true, weak]
    ]) {
        const watcher = camera.actOneWatchVines(null, mat => assert.ok(pixels.delete(mat)));
        assert.equal(watcher.read(before,null,true,2000),before);
        assert.equal(watcher.read(weak,track,inSight,2000+delay),expected);
        watcher.close();
        assert.equal(pixels.size,0);
    }
});

test('measure how far to look down on the way back from the hut', () => {
    const ctx = vm.createContext({});
    vm.runInContext(script, ctx);
    const seen = [];
    let freed = 0;
    const img = {srcMat: {
        subMat([x, y]) {
            seen.push([x, y]);
            // Mean BGR in Kaeya's view over the Windrise meadow.
            const [val0, val1, val2] = y === 216 ? [137, 204, 255] : [99, 106, 200];
            return {mean: () => ({val0, val1, val2})};
        }
    }};
    const sunset = parts => ctx.actOneLookForSunset(img, parts, [], {Rect: Array}, () => freed++);
    const mark = {x: 1032, y: 263.5, width: 4, height: 3, rectangularity: .5};

    assert.equal(sunset([]), null);
    assert.equal(sunset([{...mark, y: 540}]), null);
    assert.equal(sunset([mark, {...mark, width: 40, rectangularity: .9}]), null);
    assert.deepEqual(seen, []);

    const sky = sunset([mark]);
    assert.equal(sky.horizon, 266);
    assert.deepEqual(seen, [[1012, 216], [1012, 289]]);
    assert.equal(freed, 2);

    const view = {hud: {enemyBarDiagnostic: {sunset: sky}}};
    assert.equal(ctx.actOneRoadPitch(view, true), 1062);
    assert.equal(ctx.actOneRoadPitch(view, false), 2000);
    assert.equal(sunset([{...mark, y: 286}]), null);
});

test('track the Dendro enemy when foliage obscures the end of his bar', () => {
    const ctx = vm.createContext({});
    vm.runInContext(script, ctx);
    const part = {x:859.5, y:482.5, width:29, height:5, rectangularity:.60};
    const cv = {Rect:Array, Scalar:Array, Cv2:{countNonZero:n => n}};
    let red = 69, reads = 0;
    const img = {srcMat:{subMat(r) {
        reads++;
        assert.deepEqual(r, [847,481,23,3]);
        return {inRange(low,high) {
            assert.deepEqual(low, [75,75,230]);
            assert.deepEqual(high, [110,110,255,255]);
            return red;
        }};
    }}};
    const visible = bar => ctx.actOneVisibleBarInLeaves(img, cv, () => {}, bar);

    const intact = {...part, rectangularity:.96};
    assert.equal(visible(intact), intact);
    assert.equal(reads, 0);

    assert.deepEqual({...visible(part)}, {
        x:858.5, y:482.5, width:23, height:3, rectangularity:1
    });
    red--;
    assert.equal(visible(part), null);
});

test('follow a jumping slime through Kaeya', () => {
    const native = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/act-two-native-combat.js');
    const bar = {
        x:999.5, y:137.5, width:217, height:17, rectangularity:.922,
        dither:{repeat:.0049, opposite:.343, painted:.189, solid:1}
    };
    const captureStamp = {session, frameId:48, capturedAt:1500, source:'game-capture-start'};
    Object.assign(bar.dither, captureStamp);
    const scene = {session, frameId:48, hud:{captureStamp, enemyBars:[bar]}};
    assert.deepEqual(native.targets(scene), [bar]);
    for (const changed of [{repeat:.12}, {solid:.75}, {frameId:45}]) {
        scene.hud.enemyBars = [{...bar, dither:{...bar.dither, ...changed}}];
        assert.deepEqual(native.targets(scene), []);
    }
});

test('see over the rise when the grass breaks up a guard’s health bar', async () => {
    const native = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/act-two-native-combat.js');
    const {fresh} = harness();
    const request = {step:'actTwoFieldCombat', entryScene:'world', session,
        expectedUid:uid.text.split(' ')[1], expectedFrameId:6, createdAt:10000, deadlineMs:35000};
    const pieces = [
        {x:1023,y:332.5,width:22,height:3,rectangularity:1},
        {x:1001,y:332.5,width:18,height:3,rectangularity:0.9558823529411765},
        {x:987,y:332.5,width:6,height:3,rectangularity:0.85}];
    const whole = [{x:1025,y:334,width:62,height:4,rectangularity:0.9562841530054644}];
    let pending, now;
    const tilts = [];

    function scene(n,parts) {
        const o = structuredClone(fresh);
        const stamp = {frameId:n, capturedAt:10000 + (n-6)*350};
        Object.assign(o,{frameId:n,timestamp:stamp.capturedAt+200,
            map:{map:'Teyvat',x:-1497.63,y:2175.38,cameraAngle:292}});
        const h = o.hud;
        delete h.hostileDirectionArrow;
        h.enemyBars = parts.filter(b => b.width >= 16);
        h.enemyBarDiagnostic.fieldCandidates = parts;
        Object.assign(h.captureStamp,stamp);
        Object.assign(h.enemyBarObservation,stamp,{
            state:h.enemyBars.length?'threat':'ambiguous',
            acceptedCount:h.enemyBars.length,candidateCount:parts.length
        });
        return o;
    }

    const api = {
        original:() => true, checkStop() {}, now:() => now,
        observe() {
            const o = pending.shift();
            now = o.timestamp;
            return o;
        },
        lowerCamera(view,dy) { tilts.push([view.frameId,dy]); }
    };

    function start() {
        const first = scene(7,pieces);
        now = first.timestamp;
        tilts.length = 0;
        pending = [scene(8,[pieces[2]]),scene(9,whole)];
        return first;
    }

    assert.equal((await native.lookBelow(start(),request,api)).frameId,9);
    assert.deepEqual(tilts,[[8,1100]]);

    // When he still can't see, the fight must stop.
    const first = start();
    pending[1] = scene(9,[pieces[2]]);
    await assert.rejects(native.lookBelow(first,request,api), /Still cannot see/);
    assert.deepEqual(tilts,[[8,1100]]);

    start();
    assert.equal(await native.lookBelow(scene(7,whole),request,api),null);
    for (const change of [v => v.map.cameraAngle += 90, v => v.map.x -= 12,
            v => v.hud.enemyBarObservation.capturedAt--, v => v.hud.health.current = 1,
            v => v.hud.enemyBarDiagnostic.fieldCandidates[1].y += 12]) {
        const view = structuredClone(first);
        change(view);
        assert.equal(await native.lookBelow(view,request,api),null);
    }
    assert.equal(pending.length,2);
    assert.equal(tilts.length,0);

    const scout = {...request, mission:'questStep', step:'clearFieldCamera', deadlineMs:5000};
    assert.equal((await native.clearCamera(scene(7,[pieces[2]]),scout,api)).frameId,9);
    assert.deepEqual(tilts,[[8,1100]]);
});

test('Kaeya looks down when he sees the down arrow and takes the fight', async () => {
    const native = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/act-two-native-combat.js');
    const request = {step:'actTwoFieldCombat', entryScene:'world', session,
        expectedUid:'693306810', expectedFrameId:6, createdAt:10000, deadlineMs:35000};
    const {fresh} = harness();
    const bar = {x:999.5, y:603, width:158, height:12, rectangularity:.96};
    let views, now = 10300, tilted = false, tiltFrame = 8;

    function atHisFeet(frameId,bars=[]) {
        const t = 10100 + (frameId-7)*400;
        const view = JSON.parse(JSON.stringify(fresh));
        Object.assign(view,{frameId,timestamp:t+200,map:{map:'Teyvat',x:-1128.65,y:2049.06,cameraAngle:4}});
        const stamp = {frameId,capturedAt:t,session};
        const h = view.hud;
        delete h.hostileDirectionArrow;
        Object.assign(h.captureStamp,stamp);
        Object.assign(h.enemyBarObservation,stamp,{state:bars.length?'threat':'ambiguous', acceptedCount:bars.length});
        h.enemyBars = bars;
        h.enemyBarDiagnostic.fieldCandidates = bars.length ? bars
            : [{...h.captureStamp,warning:'enemy-below',x:991.5,y:933}];
        return view;
    }
    const api = {
        original:() => true, checkStop() {}, now:() => now,
        observe() {
            const next = views.shift();
            now = next.timestamp;
            return next;
        },
        lowerCamera(view,pitch) {
            assert.equal(view.frameId,tiltFrame);
            assert.equal(pitch,1100);
            tilted = true;
        }
    };
    const first = atHisFeet(7);
    views = [atHisFeet(8),atHisFeet(9,[bar])];
    assert.equal((await native.lookBelow(first,request,api)).frameId,9);
    assert.equal(tilted,true);

    now = first.timestamp;
    tilted = false;
    views = [atHisFeet(8,[bar])];
    assert.equal((await native.lookBelow(first,request,api)).frameId,8);
    assert.equal(tilted,false);

    // If Kaeya's two most recent views show the slime at his feet,
    // waiting for a third before looking down loses him another swing.
    now = first.timestamp;
    api.acceptedView = () => atHisFeet(6);
    views = [atHisFeet(8,[bar])];
    tiltFrame = 7;
    assert.equal((await native.lookBelow(first,request,api)).frameId,8);
    assert.equal(tilted,true);

    now = first.timestamp;
    const low = {
        ...bar, y:771, dither:{...first.hud.captureStamp,repeat:.003,opposite:.37,painted:.2,solid:1}
    };
    views = [atHisFeet(8,[bar])];
    assert.equal((await native.lookBelow(atHisFeet(7,[low]),request,api)).frameId,8);

    // Even when he doesn't see the arrow or bar, he can see that his
    // cape fills the picture. Get a better view before walking again.
    now = first.timestamp;
    const walk = {...request,mission:'navigation',objective:'Explore for Adventure Rank',groundHandoff:'world'};
    function onLedge(n,obstructed=true) {
        const o = atHisFeet(n);
        o.hud.enemyBarDiagnostic.fieldCandidates = [];
        Object.assign(o.hud.enemyBarObservation,{state:'clear',candidateCount:0});
        if (obstructed) o.hud.cameraInsideCharacter = {...o.hud.captureStamp};
        return o;
    }
    api.acceptedView = () => onLedge(6);
    views = [onLedge(8,false)];
    assert.equal((await native.clearCamera(onLedge(7),walk,api)).frameId,8);
    // If the scout can't even count the bars, he can still see
    // Kaeya well enough to look down with all keys up.
    now = first.timestamp;
    const look = {...request,mission:'questStep',step:'clearFieldCamera',deadlineMs:5000};
    const busy = onLedge(7);
    busy.hud.enemyBarDiagnostic.overloaded = true;
    busy.hud.enemyBarObservation.state = 'overloaded';
    assert.equal(native.worldEntry(busy,request,now,api.original),false);
    views = [onLedge(8,false)];
    assert.equal((await native.clearCamera(busy,look,api)).frameId,8);
    now = first.timestamp;
    views = [onLedge(8)];
    await assert.rejects(native.clearCamera(onLedge(7),walk,api),/clear view/);

    // If that earlier image is too old, don't count it.
    now = first.timestamp;
    api.acceptedView = () => ({...atHisFeet(6),timestamp:first.timestamp-1001});
    views = [atHisFeet(8),atHisFeet(9,[bar])];
    tiltFrame = 8;
    assert.equal((await native.lookBelow(first,request,api)).frameId,9);

    now = first.timestamp;
    first.hud.enemyBarDiagnostic.fieldCandidates[0].frameId--;
    assert.equal(await native.lookBelow(first,request,api),null);
});

test('an arrow hit Kaeya just as he centered the torch-road archer', async () => {
    const {ctx,fresh} = harness();
    const before = {i:8, angle:16.5, hp:3877, mark:{x:1095,y:424,score:.78086}};
    const hit = {i:10, angle:25.5, hp:3843, mark:{x:950,y:422,score:.921}};
    const request = {session, expectedFrameId:6, createdAt:1000};

    async function follow(baseline, override={}, fromBar=false, heading=42.92) {
        let time = 1200;
        const queue = [
            fromBar ? {i:9, angle:5.5, hp:3877, mark:{x:1282,y:429,score:.899}} :
                {i:9, angle:18, hp:3877, mark:{x:1069,y:429,score:.893}},
            {...hit,...override}, {...hit,i:11,...baseline}
        ];
        let tookStep = false, centered = false;
        function frame({i,angle,hp,mark}) {
            const o = JSON.parse(JSON.stringify(fresh)), h = o.hud;
            Object.assign(o,{frameId:i,timestamp:time,
                map:{map:'Teyvat',x:-1297.3,y:2103.6,cameraAngle:angle}});
            const s = {frameId:i,capturedAt:time};
            h.shooterLevel = mark;
            h.health.current = hp;
            delete h.hostileDirectionArrow;
            Object.assign(h.captureStamp,s);
            h.enemyBarDiagnostic.fieldCandidates = [];
            Object.assign(h.enemyBarObservation,s,{state:'clear',candidateCount:0});
            return o;
        }
        const source = frame(before);
        const native = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/act-two-native-combat.js');
        if (fromBar) {
            source.map.cameraAngle = 5;
            source.hud.enemyBars = [{x:1319.5,y:451.5,width:65,height:5,rectangularity:.97}];
            Object.assign(source.hud.enemyBarObservation,{
                acceptedCount:1,candidateCount:1,state:'threat',reason:'outdoor_bar_candidates'
            });
        }
        await ctx.actOneApproachShooter(source,request,7000,true,{
            ...native,
            now:() => time, isCurrent:() => true, ready(){}, checkStop(){},
            turn(view) {
                assert.equal(view.frameId,9);
                centered = true;
            },
            observe() {
                time += 220;
                const next = queue.shift();
                if (next) return frame(next);
            },
            advance(view,mayWalk) {
                assert.ok(centered && mayWalk());
                assert.equal(view.frameId,11);
                tookStep = true;
                time = 7001;
            }
        },{heading});
        return tookStep;
    }

    assert.equal(await follow({}, {}, true),true);
    assert.equal(await follow({}, {}, true, -12),false);
    assert.equal(await follow(),true);
    // Still good enough to confirm the archer's label on the next
    // stationary frame after he hit Kaeya (match score dropped to .82).
    for (const score of [.8198,.778])
        assert.equal(await follow({mark:{x:954,y:416,score}}),score >= .78);
    assert.equal(await follow({hp:3809}),false);
    assert.equal(await follow({mark:null}),false);
    assert.equal(await follow({hp:3700},{hp:3700}),false);
});

test('the wounded torch-road archer still shows his level', () => {
    const native = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/act-two-native-combat.js');
    const {ctx,fresh} = harness();
    const endOfTheBar = {x:849,y:500,width:14,height:6,rectangularity:.915};
    const here = {map:'Teyvat',x:-1316.31,y:2092,cameraAngle:68.5};
    fresh.map = here;

    const bars = fresh.hud.enemyBars = [endOfTheBar];
    assert.equal(native.targets(fresh).length,0);
    bars[0] = ctx.actOneLabeledHutGuard(here,fresh.hud.captureStamp,bars,[],
        (left,top,scale) => left === 835 && top === 467 && scale === 13/12);
    assert.deepEqual(native.targets(fresh),bars);
    bars[0].levelBadge.capturedAt--;
    assert.equal(native.targets(fresh).length,0);
});


test('follow the archer only while there is fresh evidence of him', () => {
    const native = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/act-two-native-combat.js');
    const {ctx,fresh} = harness();
    const pos = fresh.map = {map:'Teyvat',x:-1316.2,y:2092.1,cameraAngle:86.5};
    const before = fresh.hud.enemyBars = [{x:533.5,y:464.5,width:15,height:5}];
    const stamp = {...fresh.hud.captureStamp};
    stamp.frameId++;
    stamp.capturedAt += 3500;
    const box = (mark = {}, move = {}) => ctx.actOneWindowAfterHit(fresh,{...stamp,...mark},{...pos,...move});

    assert.equal(box().top,355);
    assert.ok(box({},{cameraAngle:65}).left > box().left);
    assert.equal(box({},{cameraAngle:230}),null);
    assert.equal(box({},{x:-1100}),null);
    assert.equal(box({capturedAt:stamp.capturedAt+3500}),null);
    assert.equal(box({session:'other'}),null);
    assert.equal(box({frameId:stamp.frameId+1}),null);

    before.push({...before[0],x:870});
    assert.equal(box(),null);
    before.length = 0;
    assert.equal(box(),null);

    // Measure the track and the two-pixel red dot after Amber's shot.
    const track = {x:550.5,y:453.5,width:69,height:7,rectangularity:.965};
    const dot = {x:516,y:452.5,width:2,height:1};
    const label = ctx.actOneMatchRailLevel(track,dot,(x,y,scale) =>
        x === 508 && y === 421 && scale === 13/12);
    assert.ok(label);
    let checks = 0;
    assert.equal(ctx.actOneMatchRailLevel(track,dot,() => { checks++; return false; }),null);
    assert.ok(checks <= 2);
    track.depletedRail = {...stamp,remainingRed:dot,level:label};

    fresh.hud.enemyBars = [track];
    assert.deepEqual(native.targets(fresh),[track]);
    assert.equal(native.assessProgress(fresh,fresh).evidence,null);
});


test('distinguish the torch guard’s level from a quest', () => {
    const {ctx,fresh} = harness(), hud = fresh.hud;
    const pos = {map:'Teyvat',x:-1310.31,y:2093.22};
    const levelBadge = {...hud.captureStamp,left:301,top:286,scale:13/12};
    const bars = hud.enemyBars = [{x:317,y:319,width:18,height:4,levelBadge}];
    const level = {text:'Lv, 9',x:322,y:293,width:45,height:21};
    const shows = (...rows) => ctx.actOneTrackerShowsGuard(rows,pos,hud);
    assert.equal(shows(level),true);
    // Same enemy, letters clipped at the bottom of
    // the tracker region. "Ly." in the game's OCR.
    const next = {...levelBadge,left:315,top:288};
    const enemy = {...bars[0],x:331.5,y:321,levelBadge:next};
    const screenshot = {...hud,enemyBars:[enemy]};
    const line = {text:'ly. 9',x:336,y:297,width:43,height:18};
    assert.equal(ctx.actOneTrackerShowsGuard([line],pos,screenshot), true);
    for (const edit of [{x:223},{y:239},{text:'Lv. 1'},{text:'Go to the guild'}]) {
        assert.equal(shows({...level,...edit}),false);
        assert.equal(shows({...level,...edit},level),false);
    }
    bars.push({...bars[0],x:815});
    assert.equal(shows(level),false);
    bars.pop();
    levelBadge.capturedAt--;
    assert.equal(shows(level),false);
});
