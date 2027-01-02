const test = require('node:test');
const assert = require('node:assert/strict');
const mission = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/mission.js');
const engine = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/engine.js');

const target = {map: 'Teyvat', x: -1325, y: 2552};
const request = {id: 'route-test', mission: 'navigation', objective: 'Explore for Adventure Rank',
    session: 'route-session', expectedFrameId: 1, createdAt: 8000, deadlineMs: 20000,
    waypoints: [target], requireMeasuredGround: true};

// Build the ordinary native data shape. Successive frames can change independently of the first one.
function frame(id, now, y, state) {
    const map = {map: 'Teyvat', x: -1325, y};
    map.cameraAngle = mission.bearing(map, target);
    const stamp = {session: request.session, frameId: id, capturedAt: now};
    return {session: request.session, frameId: id, timestamp: now, map, ocr: [],
        hud: {world: true, groundControls: true, health: {current: 4015, max: 4015}, objectives: [],
            enemyBars: state === 'threat' ? [{x: 960, y: 320, width: 88, height: 5}] : [],
            captureStamp: {...stamp, source: 'game-capture-start'},
            enemyBarObservation: {...stamp, version: 1, kind: 'normal-ground-enemy-observation-v1', state,
                candidateCount: state === 'clear' ? 0 : 1, acceptedCount: state === 'threat' ? 1 : 0}}};
}

async function run(first, next, extensions = {}, plan = request) {
    let now = 8000;
    const moves = [];
    const api = {now: () => now, checkStop() {}, sleep: async ms => { now += ms; },
        runActTwoNavigationWithPause: (_source, _observe, runField) => runField(first),
        forward: async ms => { moves.push(ms); now += ms; }, rotate: () => assert.fail('unexpected turn'), ...extensions};
    const result = await mission.runNavigation(plan, first, api, async () => next(now));
    return {result, moves};
}

test('finish the stride on a straight road', async () => {
    const uid = '000000001';
    const point = {map:'Teyvat', x:-1197.5, y:2067.5};
    const farther = {...point, x:-1238};
    const corner = {...point, y:2052};
    const end = Error('measured first step');

    async function stride(waypoints, shorten=false) {
        let advised, pressed;
        const o = frame(1, 8000, 2067.5, 'clear');
        Object.assign(o.map, {x: point.x + 2.5, cameraAngle:0});
        o.ocr.push({text:uid, x:1710, y:1050});
        const plan = {...request, expectedUid:uid, groundHandoff:'world', waypoints};
        await assert.rejects(run(o, () => o, {
            gpuAdviserUid:uid, gpuAdviserStopped(){}, setGpuAdviserWaypoint(){},
            gpuAdvisedForwardMs(_,__,ms) { advised = ms; return shorten ? 100 : ms; },
            forward(ms) { pressed = ms; throw end; }
        }, plan), e => e === end);
        return [advised, pressed];
    }

    assert.deepEqual(await stride([point]), [125,125]);
    assert.deepEqual(await stride([point,corner]), [100,100]);
    assert.deepEqual(await stride([point,farther]), [250,250]);
    assert.deepEqual(await stride([point,farther],true), [250,100]);
});

test('measured walking sensitivity avoids a second turn on a slow camera', async () => {
    const uid = '000000001';
    const plan = {...request, expectedUid:uid, groundHandoff:'world'};
    async function firstAlignment(calibration, hostile=false) {
        let error = 40, id = 2;
        const events = [];
        function capture(now) {
            events.push('observe');
            const next = frame(id++, now, target.y-20, 'clear');
            next.ocr = [{text:uid, x:1700, y:1050}];
            next.map.cameraAngle = (next.map.cameraAngle+error+360)%360;
            if (hostile && events.length>1) {
                next.hud.enemyBars = [{x:800}];
                Object.assign(next.hud.enemyBarObservation, {state:'threat', candidateCount:1, acceptedCount:1});
            }
            return next;
        }
        const done = Error('end test at first forward');
        try {
            await run(capture(8000), capture, {
                gpuAdviserUid:uid, gpuAdviserStopped(){}, setGpuAdviserWaypoint(){},
                gpuAdvisedForwardMs:(_,__,ms)=>ms, cameraPixelsPerDegree:calibration,
                // SIREN's median stationary camera turn was 9 degrees per 100 px.
                rotate(dx){events.push(dx); error += dx*.09;},
                forward(){events.push('walk'); throw done;}
            }, plan);
        } catch (e) { if (e!==done) throw e; }
        return events;
    }
    const normal = await firstAlignment();
    assert.deepEqual(normal, ['observe', -320, 'observe', -90, 'observe', 'walk']);
    assert.deepEqual(await firstAlignment('10'), normal);
    assert.deepEqual(await firstAlignment(10), ['observe', -400, 'observe', 'walk']);
    assert.deepEqual(await firstAlignment(10, true), ['observe', -400, 'observe']);
    assert.equal(mission.navigationTurnPixels(130, 10), -750);
});

test('a fresh moving frame may continue straight on the bridge, then needs a settled view',async()=>{
    const mid={map:'Teyvat',x:-1025.95,y:2185.35};
    const end={map:'Teyvat',x:-999.8,y:2198.8};
    const uid='000000001', plan={...request,expectedUid:uid,waypoints:[end],groundHandoff:'world'};
    const length=Math.hypot(end.x-mid.x,end.y-mid.y);
    for(const scene of ['clear','off center','late','enemy','changed heading','disabled']){
        let now=8000,id=2,up,along=0;
        const walked=[],views=[];
        function pose(time,meters){
            const o=frame(id++,time,0,'clear');
            for(const k of ['x','y'])o.map[k]=mid[k]+(end[k]-mid[k])*meters/length;
            if(scene==='off center')o.map.y+=3;
            o.map.cameraAngle=mission.bearing(o.map,end);
            o.ocr=[{text:uid,x:1700,y:1050}];
            return o;
        }
        const stop=Error('Stop after third step');
        const api={now:()=>now,sleep:ms=>{now+=ms;},checkStop(){},setGpuAdviserWaypoint(){},gpuAdviserUid:uid,
            gpuAdviserStopped(){},gpuAdvisedForwardMs:(_,__,ms)=>ms,overlapBridgeReads:scene!=='disabled',
            rotate(){assert.fail('Turn without settling');},
            forward(ms,stream,guard){
                guard();
                walked.push(stream.onOpenBridge);
                if(walked.length===3)throw stop;
                along+=3.6;up=now+=ms;
                if(stream.onOpenBridge)stream.earlyRead={keyUpAt:up,duringMovement:true};
                return ms;
            }};
        async function observe(stream){
            views.push(stream?'moving':'settled');
            if(!stream){
                assert.ok(now-up>=150);
                return pose(now,along);
            }
            const o=pose(up-200,along-.9);
            o.timings={duringMovement:{capturedAt:up-200}};
            now+=scene==='late'?250:50;
            if(scene==='enemy')o.hud.enemyBars=[{x:800}];
            if(scene==='changed heading')o.map.cameraAngle+=15;
            return o;
        }
        const initial=pose(now,along);
        api.runActTwoNavigationWithPause=(_,__,runField)=>runField(initial);
        try{await mission.runNavigation(plan,initial,api,observe);}
        catch(e){if(e!==stop)throw e;}

        if(scene==='clear'){
            assert.deepEqual(walked,[true,false,true]);
            assert.deepEqual(views,['moving','settled']);
        }else if(scene==='enemy'){
            assert.deepEqual(walked,[true]);
            assert.deepEqual(views,['moving']);
        }else if(scene==='disabled'||scene==='off center'){
            assert.deepEqual(views,['settled','settled']);
        }else{
            assert.deepEqual(views.slice(0,2),['moving','settled']);
        }
    }
});

test('only a clear straight advance can spend less time between steps',async()=>{
    const uid='1'.repeat(9);
    const plan={...request,expectedUid:uid,groundHandoff:'world',waypoints:[target]};
    for(const scene of ['straight','turn','blocked','displaced','climb','missing UID','near',
            'interaction','threat','damage','stopped',...Array(10).fill('compare'),'regular','combat request']){
        let time=8000,id=2,step,firstUp,secondDown,waiting=false;
        const looks=[];
        function field(y,state='clear'){
            const image=frame(id++,time,y,state);
            image.ocr=[{text:uid,x:1700,y:1050}];
            return image;
        }
        const initial=field(target.y-20);
        const end=Error('second input');
        const stopped=Error('interrupted');
        const api={
            now:()=>time,sleep:async ms=>{time+=ms;},checkStop(){
                if(waiting&&scene==='stopped')throw stopped;
            },
            gpuAdviserUid:uid,gpuAdviserStopped(){},setGpuAdviserWaypoint(){},gpuAdvisedForwardMs:(_,__,ms)=>ms,
            rotate:()=>assert.fail('turned before checking stationary position'),
            forward(ms,stream){
                if(firstUp){
                    secondDown=time;
                    throw end;
                }
                firstUp=time+=ms;
                if(scene!=='regular')step=stream.earlyRead={compare:scene==='compare',keyUpAt:firstUp};
                return ms;
            },
        };
        async function observe(stream){
            assert.ok(looks.length<2);
            looks.push(stream?'early':'settled');
            if(!stream){
                assert.ok(time-firstUp>=150);
                return field(initial.map.y+4);
            }
            time+=65;
            waiting=true;
            const o=field(initial.map.y+4,scene==='threat'?'threat':'clear');
            o.timings={afterRelease:{capturedAt:time}};
            switch(scene){
                case 'turn':o.map.cameraAngle+=12;break;
                case 'blocked':o.map.y=initial.map.y;break;
                case 'displaced':o.map.x+=10;break;
                case 'climb':o.hud.climbing=true;break;
                case 'missing UID':o.ocr=[];break;
                case 'near':o.map.y=target.y;break;
                case 'interaction':o.hud.interact=true;break;
                case 'damage':o.hud.health.current-=10;break;
            }
            return o;
        }
        const route=scene==='combat request'?{...plan,fightOnContact:true}:plan;
        const trip=mission.runNavigation(route,initial,api,observe,true);
        if(['threat','damage'].includes(scene)){
            assert.equal((await trip).status,'stopped');
            assert.deepEqual(looks,['early']);
        }else if(scene==='stopped'){
            await assert.rejects(trip,e=>e===stopped);
        }else{
            await assert.rejects(trip,e=>e===end);
            const fast=scene==='straight'||step?.assigned==='early';
            if(scene==='compare')assert.ok(['regular','early'].includes(step.assigned));
            assert.equal(secondDown-firstUp,fast?65:150);
            const regular=['regular','combat request'].includes(scene)||step?.assigned==='regular';
            assert.deepEqual(looks,regular?['settled']:fast?['early']:['early','settled']);
        }
    }
});

// The bridge road meets the city wall at an angle. The measured collision with
// the left post was at (-946.9,2225.6), 2.55 units left of center.
async function crossGate(intoTown,bias,hostile=false){
    const town={map:'Teyvat',x:-937.3,y:2227.9},road={map:'Teyvat',x:-962.6,y:2216.7};
    const goal=intoTown?town:road,plan={...request,groundHandoff:true,waypoints:[goal]};
    let {x,y}=intoTown?road:{x:-936.2,y:2229.4};
    let yaw=intoTown?206:19.5,id=1,hit=false,fighting=false;
    function place(){
        const dx=x+944.74,dy=y-2223.81;
        return {inGate:Math.abs(-.9*dx-.43*dy+1)<6,left:-.43*dx+.9*dy};
    }
    const atArch=[];
    function see(now){
        const f=frame(++id,now,y,fighting?'threat':'clear');
        Object.assign(f.map,{x,y,cameraAngle:(yaw+bias+360)%360});
        return f;
    }
    const {result}=await run(see(8000),see,{
        rotate(dx){assert(!fighting);yaw+=dx/8;},
        forward(ms){
            assert(!fighting);
            x-=5.5*ms/1000*Math.cos(yaw*Math.PI/180);
            y-=5.5*ms/1000*Math.sin(yaw*Math.PI/180);
            const p=place();
            if(p.inGate){
                atArch.push(ms);if(Math.abs(p.left)>=2.5)hit=true;
                if(hostile)fighting=true;
            }
        }
    },plan);
    return {result,hit,atArch};
}

for(const [direction,enter] of [['enter',true],['leave',false]])test(direction+' the city between the posts',async()=>{
    for(const bias of [-5,0,5]){
        const {result,hit,atArch}=await crossGate(enter,bias);
        assert.equal(result.status,'arrived',result.reason);
        assert(!hit);
        assert(atArch.length>=3&&atArch.every(ms=>ms<=400));
        assert(result.archTrack.some(p=>Math.abs(p.along)<2&&Math.abs(p.left)<1));
    }
    const {result,atArch}=await crossGate(enter,0,true);
    assert.equal(result.reason,'Enemy observed during exploration');
    assert.equal(atArch.length,1);
});

// Native contours from two inventory pauses on the return road. One is the
// lit rim of Amber's burst. The other is ten glints on the windmill sails.
const rim = {
    x: -1145.50, y: 2192.55, yaw: 170,
    first: [[1587, 380.5, 6, 5]], second: [[1587.5, 379.5, 5, 3]]
};
const sails = {
    x: -1123.31, y: 2190.32, yaw: 188.5,
    first: [
        [1330.5, 159, 5, 8], [1415, 150, 6, 6], [1333.5, 154.5, 3, 5],
        [1264, 144.5, 4, 5], [1356.5, 169, 3, 4], [1406.5, 150, 5, 4],
        [1347, 147, 2, 4], [1419.5, 166.5, 3, 3], [1342.5, 148.5, 3, 3],
        [1264, 148.5, 4, 3]
    ]
};

// Windmill and cathedral spires just short of the waypoint, January 1 on SIREN.
const spires = {
    x: -1150.977, y: 2192.539, yaw: 181.5,
    target: {map: 'Teyvat', x: -1148, y: 2193},
    first: [
        [1395, 172, 6, 12, 0.24545454545454545],
        [1512, 191.5, 10, 9, 0.5486111111111112],
        [1519.5, 199, 7, 8, 0.38095238095238093]
    ],
    second: [
        [1504.5, 193, 9, 6, 0.3375],
        [1432, 209, 2, 4, 0],
        [1439, 190, 2, 4, 0.8333333333333334],
        [1386.5, 178, 3, 4, 0.16666666666666666],
        [1384, 170, 4, 4, 0.8888888888888888],
        [1429.5, 194.5, 3, 3, 0.625]
    ]
};

// The edge of the ridge behind the first party slot, seen a few steps after leaving the tower.
const ridgeCrops = require('./fixtures/tower-exit-sunset.json').slopes;
const [firstSlope, secondSlope] = ridgeCrops.map(({parts}) =>
    parts.map(({x, y, width, height, rectangularity}) => [x, y, width, height, rectangularity]));
const slope = {
    x: -1184.93, y: 2206.08, yaw: 140.5,
    beforeStep: {x: -1185.27, y: 2207.07},
    target: {map: 'Teyvat', x: -1174, y: 2196.8},
    first: firstSlope, second: secondSlope
};

// Two sets of detections on the sails before Kaeya steps onto the bridge.
const windmillTop = {
    x: -1073.10, y: 2179.99, yaw: 161.5,
    beforeStep: {x: -1077.23, y: 2181.43},
    target: {map: 'Teyvat', x: -1052.1, y: 2171.9},
    first: [
        [1339.5, 100.5, 5, 3, 0.4375],
        [1358.5, 98.5, 15, 3, 0.48214285714285715],
        [1348.5, 98.5, 3, 3, 0.5]
    ],
    second: [
        [1352.5, 98, 9, 4, 0.2708333333333333],
        [1322, 155.5, 2, 3, 0],
        [1339, 100.5, 8, 3, 0.17857142857142858],
        [1363.5, 98.5, 11, 3, 0.3]
    ]
};

// Sunset over the windmills, coming home from the hut.
const fieldJunction = {
    x: -1069.001953125, y: 2161.388671875, yaw: 212,
    beforeStep: {x: -1072, y: 2159},
    target: {"map":"Teyvat","x":-1052.1,"y":2171.9},
    first: [
        [418.5,77,3,4,0.4166666666666667]
    ],
    second: [
        [485.5,64,5,6,0]
    ]
};

const sunlitSails = {
    x: -1069.001953125, y: 2161.388671875, yaw: 212,
    beforeStep: {x: -1072, y: 2159},
    target: {"map":"Teyvat","x":-1052.1,"y":2171.9},
    first: [
        [482,78.5,10,19,0.09876543209876543],
        [555,39.5,8,11,0.1357142857142857],
        [560,46,2,4,0],
        [471.5,34,3,4,0.4166666666666667]
    ],
    second: [
        [417.5,82.5,7,15,0.30952380952380953],
        [501.5,31.5,3,3,0.5]
    ]
};

// The red pennants above the arch as Kaeya enters Mondstadt by daylight.
const highBanner = {
    x: -980.498046875, y: 2206.556640625, yaw: 209.5,
    beforeStep: {x: -984.431640625, y: 2204.541015625},
    target: {map: 'Teyvat', x: -962.6, y: 2216.7},
    first: [
        [562, 52.5, 2, 13, 0.25],
        [572, 44.5, 2, 3, 0.5]
    ],
    second: [
        [558, 53, 2, 8, 0.5714285714285714],
        [556.5, 39.5, 3, 7, 0.3333333333333333],
        [558, 46, 2, 4, 0]
    ]
};

// Reach the recorded pose with one step. Changing pitch puts grass behind
// the party icons and takes the skyline out of view.
async function walkAtSunset(scene, {change, outbound, clear, delay} = {}) {
    const goal = !outbound && scene.target || {map: 'Teyvat', x: outbound ? -1162 : -1120.64, y: outbound ? 2195 : 2190.83};
    const route = {...request, groundHandoff: true, waypoints: [goal], expectedUid: '000000001'};
    const keys = [], pitches = [];
    const p = {map: 'Teyvat', x: scene.x + (outbound ? 4 : -4), y: scene.y, ...scene.beforeStep};
    let yaw = mission.bearing(p, goal), id = 0;

    function see(now) {
        const glimmer = !clear && keys.length === 1 && !pitches.length;
        const f = frame(++id, now, p.y, glimmer ? 'ambiguous' : 'clear');
        f.map = {...p, cameraAngle: yaw};
        f.ocr.push({text: route.expectedUid, x: 1710, y: 1050});
        if (glimmer) {
            const rows = id === keys[0] + 1 ? scene.first : scene.second || scene.first;
            const fieldCandidates = rows.map(([x, y, width, height, rectangularity = .3]) =>
                ({x, y, width, height, rectangularity}));
            if (scene === slope) {
                const {x, y, w, h} = ridgeCrops[rows === scene.first ? 0 : 1].tile;
                fieldCandidates[0].sunlitEdge = {...f.hud.captureStamp, left:x, top:y, width:w, height:h};
            }
            f.hud.enemyBarDiagnostic = {fieldCandidates};
            Object.assign(f.hud.enemyBarObservation, {
                candidateCount: rows.length, reason: 'unanchored_bar_shaped_components'
            });
        }
        change?.(f, id - keys[0]);
        return f;
    }

    const {result} = await run(see(8000), see, {
        rotate(dx, guard) {
            guard();
            yaw = (yaw + dx / 8 + 360) % 360;
        },
        stepSideways() { assert.fail('No sidestep on this road'); },
        async lowerRoadView(source, guard) {
            if (delay) await this.sleep(delay);
            guard();
            assert.equal(source.frameId, id);
            pitches.push(id);
        },
        async forward(ms, _stream, guard) {
            guard();
            keys.push(id);
            if (keys.length === 1) {
                p.x = scene.x;
                p.y = scene.y;
                if (!outbound) yaw = scene.yaw;
            } else {
                const distance = Math.hypot(goal.x - p.x, goal.y - p.y);
                const step = Math.min(ms * .006, distance);
                p.x -= step * Math.cos(yaw * Math.PI / 180);
                p.y -= step * Math.sin(yaw * Math.PI / 180);
            }
            await this.sleep(ms);
        }
    }, route);
    return {result, keys, pitches};
}

const torchBend = {
    target: {map: 'Teyvat', x: -1299.41, y: 2105.71},
    beforeStep: {x: -1311, y: 2096}, x: -1307.53, y: 2098.47, yaw: 214,
    first: [[1579, 415, 12, 6, .24]],
    second: [[1578, 415.5, 14, 7, .22], [1592.5, 418.5, 3, 3, 0]]
};

test('keep walking past the torch once the lower view clears', async () => {
    const {result, keys, pitches} = await walkAtSunset(torchBend);
    assert.equal(pitches.length, 1);
    assert.equal(result.status, 'arrived', result.reason);
    assert.ok(keys[1] > pitches[0]);
});

test('stop if a warning appears in either view at the torch', async () => {
    for (const reading of [1, 2]) {
        const {keys, pitches} = await walkAtSunset(torchBend, {
            change(f, i) {
                if (i === reading) f.hud.hostileDirectionArrow = true;
            }
        });
        assert.deepEqual(pitches, []);
        assert.equal(keys.length, 1);
    }
});

test('keep still if a red shape looks less like the distant spires', async () => {
    for (const shape of [
        {x: 1240},            // Closer to the warning ring.
        {y: 280},             // Extends into the warning band.
        {rectangularity: .65},
        {width: 11},
        {height: 13}
    ]) {
        for (const reading of [1, 2]) {
            const {keys, pitches} = await walkAtSunset(spires, {
                change(f, i) {
                    if (i !== reading) return;
                    const larger = f.hud.enemyBarDiagnostic.fieldCandidates.find(c => c.width >= 9);
                    Object.assign(larger, shape);
                }
            });
            assert.equal(keys.length, 1);
            assert.equal(pitches.length, 0);
        }
    }
});

test('look down in place when sunlight catches the skyline ahead', async () => {
    for (const scene of [rim, sails, spires, slope, windmillTop, highBanner, fieldJunction, sunlitSails]) {
        const {result, keys, pitches} = await walkAtSunset(scene);
        assert.equal(result.status, 'arrived', result.reason);
        const [view] = result.sideSteps;
        assert.deepEqual(view.steps, []);
        assert.equal(view.lowerFromFrameId, keys[0] + 2);
        assert.deepEqual(pitches, [view.lowerFromFrameId]);
        assert.equal(view.clearViewId, pitches[0] + 1);
        assert.equal(view.confirmedFrameId, pitches[0] + 2);
        assert.ok(keys[1] >= view.confirmedFrameId);
    }
});

test('hold still on the bridge approach if either view could show an attacker', async () => {
    for (const reading of [1, 2]) {
        for (const shape of [
            {width: 21},              // Too wide for the red flecks in the sails.
            {rectangularity: .8},     // Looks more like a health bar.
            {x: 1455, y: 540},        // Right warning arrow.
            {height: 8}
        ]) {
            const {pitches, keys} = await walkAtSunset(windmillTop, {
                change(f, i) {
                    if (i !== reading) return;
                    const bars = f.hud.enemyBarDiagnostic.fieldCandidates;
                    Object.assign(bars.find(b => b.width >= 9), shape);
                }
            });
            assert.equal(pitches.length, 0);
            assert.equal(keys.length, 1);
        }
    }
});

test('leave the camera up if only the first image explains the ridge', async () => {
    const walk = await walkAtSunset(slope, {change(f, i) {
        if (i !== 2) return;
        f.hud.enemyBarDiagnostic.fieldCandidates[0].sunlitEdge.frameId--;
    }});
    assert.deepEqual(walk.pitches, []);
    assert.equal(walk.result.status, 'stopped');
});

test('keep the camera level for the archer on the way out and on a clear return', async () => {
    const outbound = await walkAtSunset(rim, {outbound: true});
    assert.deepEqual(outbound.pitches, []);
    assert.equal(outbound.result.status, 'stopped');

    const clear = await walkAtSunset(rim, {clear: true});
    assert.equal(clear.result.status, 'arrived', clear.result.reason);
    assert.deepEqual(clear.pitches, []);
    assert.equal(clear.keys[1], clear.keys[0] + 1, 'No extra image between steps');
});

test('keep even incomplete warning shapes and wide red bars in view', async () => {
    for (const first of [[[1453, 380, 5, 3]], [[1587, 380, 70, 5]]]) {
        const {result, keys, pitches} = await walkAtSunset({...rim, first});
        assert.equal(result.status, 'stopped');
        assert.equal(keys.length, 1);
        assert.deepEqual(pitches, []);
    }
});

test('recheck the road capture at the time of camera input', async () => {
    await assert.rejects(walkAtSunset(rim, {delay: 1100}), /current ground scan/);
});

// Disturb the view just before input or on either confirmation image.
for (const [name, fault] of Object.entries({
    warning: f => { f.hud.hostileDirectionArrow = {}; },
    enemy: f => { f.hud.enemyBars = [{x: 960, y: 400, width: 88, height: 5}]; },
    moved: f => { f.map.y -= 2; },
    account: f => { f.ocr = []; },
    damage: f => { f.hud.health.current -= 20; },
    objective: f => { f.hud.objectives = ['Back to Mondstadt']; },
    stale: f => { f.hud.captureStamp.capturedAt -= 1001; }
})) {
    test(`${name} stops the walk at the sunset road camera check`, async () => {
        for (const at of [2, 3, 4]) {
            const {result, keys, pitches} = await walkAtSunset(sails, {
                change(f, look) { if (look === at) fault(f); }
            });
            assert.equal(result.status, 'stopped');
            assert.equal(keys.length, 1);
            assert.equal(pitches.length, at === 2 ? 0 : 1);
        }
    });
}

// Recreate the blocked approach to the market tent. The world updates from the
// actual camera and key commands, including a reversed or blocked step.
async function byTent(scene, tent='right', road='tent', afterStep, readArrow){
    let source,readings;
    const banner=road==='banner';
    const goal=banner?{map:'Teyvat',x:-902.8,y:2206.3}:{map:'Teyvat',x:-908.2,y:2208};
    if(scene==='across block')Object.assign(goal,{x:-902,y:2244});
    const plan={...request,groundHandoff:true,waypoints:[goal],expectedUid:'000000001'};
    let [x,y]=banner?[-887.5,2212.1]:[-894.7,2209.5];
    if(road==='tower'){
        Object.assign(goal,{x:-1178.748,y:2208.937});
        x=-1188.8;y=2205.6;
    }
    if(road==='guard'){
        Object.assign(goal,{x:-922.5,y:2225.7});
        x=-915;y=2213.5;
    }
    let yaw=mission.bearing({x,y},goal),id=1,turned=false,raises=0;
    // Values from the last eight metres of the tower approach on SIREN.
    const sunset=scene.startsWith('sunset');
    const recorded=[
        [-1185.8,2205.6],[-1185.1,2206.2,287.5],[-1183.1,2206.7,277],
        [-1181.2,2207.3,283.5],[-1180.2,2207.9,292.5]
    ];
    const settling=scene.startsWith('sunset settle');
    let whileTurning=0;
    if(settling)recorded[0]=[-1186.3,2206.14];
    if(scene==='sunset short stride'){
        recorded.splice(0,2,[-1186.17,2206.26],[-1186.18,2206.25,288.5]);
    }
    const canopy=scene.startsWith('canopy');
    const sideKeys=[],turns=[];
    function see(now){
        const crossed=id>1;
        if(settling&&crossed&&!turned){
            yaw=++whileTurning===1?212:206.5;
            if(whileTurning===3&&scene.endsWith('drift'))yaw-=6;
            if(whileTurning===3&&scene.endsWith('moved'))x-=1.5;
        }
        const facesRidge=sunset && crossed && Math.abs(yaw-210)<20;
        const clearsNext = scene.startsWith('sunset flicker') && (scene.endsWith('continues') ? id%2===1 : id===3);
        const f=frame(++id,now,y,clearsNext?'clear':facesRidge||crossed&&(!turned||canopy&&(!raises||scene==='canopy remains'))?'ambiguous':'clear');
        f.ocr.push({text:plan.expectedUid,x:1710,y:1050});
        Object.assign(f.map,{x,y,cameraAngle:yaw});
        if(f.hud.enemyBarObservation.state==='ambiguous'){
            f.hud.enemyBarObservation.reason='unanchored_bar_shaped_components';
            const c={x:tent==='right'?1560:360,y:41,width:15,height:10,rectangularity:.18};
            if(scene==='sunset short stride')
                Object.assign(c,{x:1003.5,y:228.5,width:3,height:3,rectangularity:.375});
            f.hud.enemyBarDiagnostic={fieldCandidates:[c]};
            if(scene==='warning')Object.assign(c,{x:1454,y:540});
            if(scene==='bar')Object.assign(c,{width:30,rectangularity:.8});
            if(canopy&&turned&&scene!=='canopy high')Object.assign(c,{x:955,y:760,width:10,height:7});
            if(scene==='off road')f.map.y-=20;
        }
        if(turned&&scene==='account')f.ocr=[];
        if(sideKeys.length&&turns.length>1){
            if(scene==='drift fog')f.hud.enemyBarObservation.state='ambiguous';
            if(scene==='drift enemy')f.hud.enemyBars=[{x:800}];
        }
        if(turned&&(scene==='archer'||raises&&scene==='canopy enemy')){
            f.hud.enemyBars=[{x:800}];
            Object.assign(f.hud.enemyBarObservation,{state:'threat',acceptedCount:1,candidateCount:1});
        }
        if(turned&&sideKeys.length&&scene==='enemy')f.hud.enemyBars=[{x:800}];
        if(scene==='sunset enemy'&&sideKeys.length===4)f.hud.enemyBars=[{x:800}];
        if(scene.startsWith('guard')&&sideKeys.length===2){
            f.hud.interact=true;
            f.ocr.push({text:scene==='guard wrong'?'Wagner':'Miles',x:1209,y:515,height:43});
            if(scene!=='guard overhead')f.ocr.push({text:'F',x:1096,y:522,height:35});
            if(scene==='guard fight')f.hud.enemyBars=[{x:800}];
        }
        if(source&&afterStep&&readings<2)afterStep(f,source,++readings,sideKeys.length);
        return f;
    }
    function walk(angle,units){
        const r=angle*Math.PI/180;
        x-=units*Math.cos(r);y-=units*Math.sin(r);
    }
    const {result}=await run(see(8000),see,{
        forward(){
            if(sunset){[x,y]=recorded[0];yaw=scene==='sunset short stride'?200:215.5;}
            else if(road==='guard'&&!turned) {x=-917.17;y=2215.76;}
            else walk(yaw,scene==='across block' ? .5:6);
        },
        rotate(dx,guard){
            guard();turns.push(dx);
            if(sideKeys.length){
                if(scene==='drift reverse')dx=-dx;
                if(scene==='drift moved')y+=2;
            }
            if(scene!=='turn lost')yaw=(yaw+dx/8+360)%360;
            turned=true;
        },
        raiseMarketView(f,guard){
            guard(); assert.equal(f.frameId,id);
            raises++;
            if(scene==='canopy yaw')yaw+=16;
            if(scene==='canopy moved')x-=2;
        },
        towerSidestepDirection:readArrow,
        stepSideways(f,side,ms,guard){
            guard();assert.equal(f.frameId,id);
            source=f;readings=0;sideKeys.push(side);
            if(scene==='sunset short stride'&&sideKeys.length===2)assert.equal(ms,250);
            if(sunset){
                if(sideKeys.length<recorded.length)[x,y,yaw]=recorded[sideKeys.length];
                else if(scene!=='sunset blocked'){
                    assert(ms<=250);
                    walk(yaw+(side==='right'?90:-90),ms*.004);
                }
                return;
            }
            if(scene!=='blocked')walk(yaw+(side==='right'?90:-90),ms/125);
            if(scene.startsWith('drift')) yaw+=side==='left'?-11:11;
        }
    },plan);
    return {result,sideKeys,turns,raises,reads:id-1};
}

// Pose and fragment measured at the foot of Katheryne's counter. Looking at
// the waypoint points the camera straight at the red roof. Keep generating
// images from the *new* pose after each issued step.
async function leaveCounter({label='Katheryne',interactOnApproach=true,hazard=false,waypoint,turnFault,seam}={}){
    const goal=waypoint||{map:'Teyvat',x:-920,y:2237};
    const plan={...request,groundHandoff:'world',waypoints:[goal],expectedUid:'000000001'};
    let x=-914.08,y=2233.35,id=1,yaw=264.5;
    const steps=[];
    function see(now){
        const roof=turnFault&&id>1||!steps.length&&(yaw>=305||yaw<30);
        const f=frame(++id,now,y,roof?'ambiguous':'clear');
        Object.assign(f.map,{x,y,cameraAngle:yaw});
        f.ocr.push({text:plan.expectedUid,x:1710,y:1050});
        if(!steps.length&&(interactOnApproach||!roof)){
            f.hud.interact=true;
            f.ocr.push({text:'F',x:1094,y:518,height:42},{text:label,x:1211,y:519,height:43});
        }
        if(roof){
            f.hud.enemyBarObservation.reason='unanchored_bar_shaped_components';
            f.hud.enemyBarDiagnostic={fieldCandidates:[
                {x:1583.5,y:546.5,width:9,height:17,rectangularity:.3828125}
            ]};
        }
        if(roof&&seam){
            f.hud.enemyBarDiagnostic.fieldCandidates[0]={
                x:1452,y:476,width:14,height:14,rectangularity:.1,
                guildRoof:{session:f.session,frameId:f.frameId,capturedAt:f.hud.captureStamp.capturedAt,
                    left:1424,top:452,width:57,height:49,orangePixels:seam==='pink'?2792:2793}
            };
        }
        if(hazard&&steps.length)f.hud.enemyBars=[{x:800}];
        return f;
    }
    const {result}=await run(see(8000),see,{
        rotate(dx,guard){
            guard();
            if(turnFault==='slide')x-=2;
            if(turnFault==='reversed')dx=-dx;
            if(turnFault!=='no turn')yaw=(yaw+dx/10+360)%360;
        },
        forward(){assert.fail('no unmeasured forward step at the roof');},
        stepSideways(f,side,ms,guard){
            guard();assert.equal(f.frameId,id);assert.equal(side,'right');
            steps.push(ms);
            const angle=(yaw+90)*Math.PI/180;
            x-=ms*.005*Math.cos(angle);
            y-=ms*.005*Math.sin(angle);
        }
    },plan);
    return {result,steps};
}

test('reobserve the seam on the way out, still requiring clear ground for every step',async()=>{
    const trip=await leaveCounter({seam:'orange'});
    assert.equal(trip.result.status,'arrived',trip.result.reason);
    assert.equal(trip.steps.length,4);
    for(const options of [{seam:'pink'},{interactOnApproach:false},{label:'Cyrus'}]){
        const refused=await leaveCounter({seam:'orange',...options});
        assert.notEqual(refused.result.status,'arrived');
        assert.equal(refused.steps.length,0);
    }
});

test('leave the counter when turning sideways brings Katheryne back into view',async()=>{
    for(const interactOnApproach of [true,false]){
        const {result,steps}=await leaveCounter({interactOnApproach});
        assert.equal(result.status,'arrived',result.reason);
        assert.equal(steps.length,4);
        const changed=await leaveCounter({label:'Alfry',interactOnApproach});
        assert.notEqual(changed.result.status,'arrived');
        assert.deepEqual(changed.steps,[]);
    }
    const fight=await leaveCounter({hazard:true});
    assert.notEqual(fight.result.status,'arrived');
    assert.equal(fight.steps.length,1);
    for(const turnFault of ['no turn','slide','reversed']){
        const lost=await leaveCounter({turnFault,interactOnApproach:false});
        assert.notEqual(lost.result.status,'arrived');
        assert.deepEqual(lost.steps,[]);
    }
    const other=await leaveCounter({waypoint:{map:'Teyvat',x:-919,y:2236}});
    assert.deepEqual(other.steps,[]);
});

test('at the flower bed, one turn and two clear views are enough',async()=>{
    const goal={map:'Teyvat',x:-920,y:2237};
    const plan={...request,waypoints:[goal],expectedUid:'123456789',groundHandoff:'world'};
    async function visit(secondView){
        // The first camera turn cleared the sunset glints with Kaeya
        // already 1.48 units from the waypoint. Turning again hid the road.
        let id=1,turns=0,views=0;
        function read(now){
            const state=id===1?'clear':!turns?'ambiguous':views++===0?'clear':secondView;
            id++;
            const o=frame(id,now,id===2?2235.62:2236,state);
            Object.assign(o.map,{x:id===2?-918.36:-918.91,cameraAngle:turns?21:321});
            o.ocr.push({text:plan.expectedUid,x:1710,y:1050});
            if(state==='ambiguous'){
                o.hud.enemyBarObservation.reason='unanchored_bar_shaped_components';
                o.hud.enemyBarDiagnostic={fieldCandidates:[{x:414.5,y:139.5,width:3,height:3,rectangularity:.375}]};
            }
            return o;
        }
        const {result}=await run(read(8000),read,{
            rotate:(_dx,guard)=>{guard();assert.equal(++turns,1,'extra turn at the waypoint')},
            stepSideways:()=>assert.fail('already at the waypoint')
        },plan);
        assert.equal(turns,1);
        assert.ok(views>=2);
        return result.status;
    }
    assert.equal(await visit('clear'),'arrived');
    assert.equal(await visit('threat'),'stopped');
});

test('look up once if the canopy is at the bottom of the sideways view',async()=>{
    const pass=await byTent('canopy','right');
    assert.equal(pass.result.status,'arrived');assert(pass.sideKeys.length>0);
    assert.equal(pass.raises,1);
    for(const change of ['high','remains','moved','yaw','enemy','tower']){
        const check=await byTent('canopy '+change,'right',change==='tower'?'tower':undefined);
        assert.equal(check.raises,change==='high'||change==='tower'?0:1);
        assert.deepEqual(check.sideKeys,[]);
    }
});

test('stay on the road while Genshin swings the camera behind the character',async()=>{
    // At the tower the camera followed a side step by eleven degrees.
    for(const [side,road] of [['left','tower'],['left','market'],['right','market']]){
        const walk=await byTent('drift',side,road);
        assert.equal(walk.result.status,'arrived',JSON.stringify(walk.result.sideSteps));
        const steps=walk.result.sideSteps[0].steps;
        assert(steps.some(s=>s.realignedFrameId>s.to));
        assert(steps.every(s=>s.progress>=.5));
        for(const fault of ['reverse','moved','fog','enemy']){
            const stopped=await byTent('drift '+fault,side,road);
            assert.equal(stopped.result.status,'stopped');
            assert.equal(stopped.sideKeys.length,1);
        }
    }
});

test('resume a tower side step when the fleck beside Amber disappears', async () => {
    function showFleck(f) {
        // Fragment and name measured on frame 56 of the interrupted tower visit.
        f.ocr.push({ text: 'Amber', x: 1690, y: 347, height: 23 });
        f.hud.enemyBarDiagnostic = { fieldCandidates: [
            { x: 1593, y: 351, width: 4, height: 4, rectangularity: 1 / 18 }
        ] };
        Object.assign(f.hud.enemyBarObservation, { state: 'ambiguous', candidateCount: 1,
            reason: 'unanchored_bar_shaped_components' });
    }
    async function afterSecondStep({ alter = () => {}, onRecheck = () => {}, repeat = false } = {}) {
        let rechecks = 0;
        const walk = await byTent('sunset', 'left', 'tower', (f, _source, reading, steps) => {
            if (steps !== 2 && !(repeat && steps === 3)) return;
            if (reading === 1) {
                showFleck(f);
                alter(f);
            } else {
                rechecks++;
                onRecheck(f);
            }
        });
        return { ...walk, rechecks };
    }

    const baseline = await byTent('sunset', 'left', 'tower');
    const walk = await afterSecondStep();
    assert.equal(walk.result.status, 'arrived', walk.result.reason);
    assert.deepEqual(walk.sideKeys, baseline.sideKeys);
    const detour = walk.result.sideSteps[0];
    assert.equal(detour.burstClearedAt, detour.steps[1].to + 1);
    assert.ok(detour.steps[2].from >= detour.burstClearedAt);
    assert.equal(walk.reads, baseline.reads + 1);

    const movedFleck = f => { f.hud.enemyBarDiagnostic.fieldCandidates[0].x -= 10; };
    const enemy = f => { f.hud.enemyBars.push({ x: 950, y: 383, width: 66, height: 4 }); };
    for (const [label, options] of [
        ['outside Amber icon', { alter: movedFleck }],
        ['missing name', { alter: f => f.ocr.pop() }],
        ['enemy present', { alter: enemy }],
        ['still ambiguous', { onRecheck: showFleck }],
        ['enemy appeared', { onRecheck: enemy }],
        ['reused frame', { onRecheck: f => f.frameId-- }],
        ['lost UID', { onRecheck: f => { f.ocr = []; } }],
        ['lost health', { onRecheck: f => f.hud.health.current-- }],
        ['drifted', { onRecheck: f => { f.map.x += 1.1; } }],
        ['turned', { onRecheck: f => { f.map.cameraAngle += 8; } }],
        ['second flicker', { repeat: true }]
    ]) {
        const stopped = await afterSecondStep(options);
        assert.equal(stopped.result.status, 'stopped', label);
        assert.equal(stopped.sideKeys.length, options.repeat ? 3 : 2, label);
        assert.equal(stopped.rechecks, options.alter ? 0 : 1, label);
    }
});

test('pair two still views after the camera finishes its turn at the tower',async()=>{
    const {result}=await byTent('sunset settle','left','tower');
    assert.equal(result.status,'arrived',result.reason);
    const proof=result.sideSteps[0];
    assert(proof.sourceFrameId<proof.settlingFrameId&&proof.settlingFrameId<proof.pairedFrameId);
    for(const change of ['drift','moved']){
        const stopped=await byTent('sunset settle '+change,'left','tower');
        assert.equal(stopped.result.status,'stopped');
        assert.deepEqual(stopped.sideKeys,[]);
    }
});

test('still have a detour available if an earlier ambiguity cleared without input',async()=>{
    const {result,sideKeys}=await byTent('sunset flicker','left','tower');
    assert.equal(result.status,'arrived',result.reason);
    assert.equal(result.sideSteps.length,2);
    const [look,detour]=result.sideSteps;
    assert.equal(look.clearedWhileStill,true);
    assert.equal(look.turns,0);
    assert.equal(look.inputMs,0);
    assert.ok(look.pairedFrameId<detour.sourceFrameId);
    assert.ok(look.steps.length===0&&detour.steps.length===sideKeys.length&&sideKeys.length>0);
});

test('persistent flicker gets only two still checks',async()=>{
    const {result,sideKeys}=await byTent('sunset flicker continues','left','tower');
    assert.equal(result.status,'stopped');
    assert.equal(result.reason,'Ground enemy scan did not establish clear ground');
    assert.equal(result.sideSteps.length,2);
    assert.ok(result.sideSteps.every(p=>p.clearedWhileStill&&p.turns===0));
    assert.deepEqual(sideKeys,[]);
});

// Measured poses, capture times, red fragments and controller inputs from
// the tower stop. Use a synthetic identity in place of the recorded UID.
const strafe = require('./fixtures/tower-strafe.json');

async function delayedStep(change = () => {}) {
    const uid = '000000001';
    const plan = {...request, waypoints: strafe.waypoints, deadlineMs: 45000, createdAt: strafe.createdAt,
        expectedFrameId: 39, expectedUid: uid, groundHandoff: 'world', fightOnContact: true};
    let now = plan.createdAt, i = 0, current;
    const inputs = [];
    function observe() {
        assert.ok(i < strafe.poses.length, 'read beyond the recording');
        const [id, captured, published, x, y, cameraAngle] = strafe.poses[i++];
        now = Math.max(now, published);
        const fragments = strafe.fragments[id] ?? [];
        current = frame(id, captured, y, fragments.length ? 'ambiguous' : 'clear');
        current.timestamp = published;
        Object.assign(current.map, {x, y, cameraAngle});
        current.ocr = [{text: uid, x: 1700, y: 1050}];
        Object.assign(current.hud.enemyBarObservation, {candidateCount: fragments.length,
            reason: fragments.length ? 'unanchored_bar_shaped_components' : 'no_bar_shaped_components'});
        current.hud.enemyBarDiagnostic = {fieldCandidates: fragments};
        change(current);
        now = Math.max(now, current.timestamp);
        return current;
    }
    const endOfRecording = new Error('Next input after the recorded camera turn');
    function record(action, value, guard) {
        guard?.();
        inputs.push([current.frameId, action, value]);
        if (current.frameId >= 60) throw endOfRecording;
    }
    const api = {
        now: () => now, checkStop() {}, sleep: ms => { now += ms; },
        runActTwoNavigationWithPause: (_first, _observe, run) => run(observe()),
        cameraPixelsPerDegree: 10, gpuAdviserUid: uid, setGpuAdviserWaypoint() {}, gpuAdviserStopped() {},
        gpuAdvisedForwardMs: (_source, _target, nativeMs) => nativeMs,
        rotate(dx, guard) { record('turn', dx, guard); },
        forward(ms, _stream, guard) { record('VK_W', ms, guard); now += ms; return ms; },
        stepSideways(_source, side, ms, guard) { record(side === 'left' ? 'VK_A' : 'VK_D', ms, guard); now += ms; }
    };
    let result;
    try {
        result = await mission.runNavigation(plan, observe(), api, observe);
    } catch (error) {
        if (error !== endOfRecording) throw error;
    }
    assert.deepEqual(inputs.slice(0, strafe.inputs.length), strafe.inputs);
    return {result, frame: current.frameId, more: inputs.slice(strafe.inputs.length)};
}

test('wait for the last part of a tower strafe to settle before moving again', async () => {
    const {result, more} = await delayedStep();
    assert.deepEqual(more, [[61, 'VK_A', 250]], result?.reason);
});

test('ordinary tower realignment continues on its first clear frame', async () => {
    const {result, frame, more} = await delayedStep(f => {
        if (f.frameId === 60) {
            const [, , , x, y] = strafe.poses.find(([id]) => id === 59);
            Object.assign(f.map, {x, y});
        }
    });
    assert.equal(frame, 60, result?.reason);
    assert.equal(more[0]?.[1], 'VK_A');
});

test('a late tower strafe reading cannot override an unsafe frame', async () => {
    // Fail on the bad frame, even with a clear next frame available.
    async function stopOn(id, cases) {
        for (const [label, mutate] of Object.entries(cases)) {
            const {result, frame, more} = await delayedStep(f => { if (f.frameId === id) mutate(f); });
            assert.deepEqual(more, [], label);
            assert.equal(frame, id, label);
            assert.equal(result?.status, 'stopped', label);
        }
    }
    const hazards = {
        enemy: f => { f.hud.enemyBars = [{x: 960}]; },
        ambiguous: f => { f.hud.enemyBarObservation.state = 'ambiguous'; },
        damage: f => { f.hud.health.current--; },
        airborne: f => { f.hud.groundControls = false; },
        menu: f => { f.hud.world = false; },
        session: f => { f.session = 'another'; },
        uid: f => { f.ocr = []; },
        dialogue: f => { f.hud.interact = true; },
        inherited: f => { f.mapPositionInherited = true; }
    };
    await stopOn(60, {...hazards,
        overshoot: f => { f.map.x += 2.2; }, // Less than four from key-up, more than four from key-down.
        backwards: f => { f.map.x -= 2.5; },
        acrossRoad: f => { f.map.y -= 1; },
        unseenTurn: f => { f.map.cameraAngle = 268; }
    });
    await stopOn(61, {...hazards,
        stillMoving: f => { f.map.x += .4; },
        stillTurning: f => { f.map.cameraAngle += 5; },
        wrongHeading: f => { f.map.cameraAngle -= 2; },
        tooSoon: f => {
            f.hud.captureStamp.capturedAt -= 60;
            f.hud.enemyBarObservation.capturedAt -= 60;
        },
        stalledController: f => { f.timestamp += 1100; }
    });
});

test('Kaeya turned toward the road but the first stride went nowhere',async()=>{
    async function stroll(afterStep,readArrow){
        return byTent('sunset short stride','left','tower',afterStep,readArrow);
    }
    function correct(){return {turnedLeft:true,stillFacingLeft:true};}
    const views=[];
    const {result,sideKeys}=await stroll(null,(a,b)=>{
        views.push([a.frameId,b.frameId]);
        return views.length===1?{turnedLeft:true}:{stillFacingLeft:true};
    });
    assert.equal(result.status,'arrived',result.reason);
    assert.ok(sideKeys.length<=5);
    const [probe,next]=result.sideSteps[0].steps;
    assert.equal(probe.shortFollowUp,true);
    assert.ok(Math.abs(probe.progress)<.1 && next.progress>=.5);
    assert.deepEqual(views,[[probe.from,probe.firstReading],[probe.firstReading,next.from]]);

    for(const reading of [undefined,null,{turnedLeft:true},{stillFacingLeft:true}]){
        const hold=await stroll(null,()=>reading);
        assert.equal(hold.sideKeys.length,1);
        assert.match(hold.result.reason,/No progress/);
    }
    for(const change of [
        f=>{f.hud.enemyBars=[{x:800}];},  // The tower archer respawned.
        f=>{f.hud.health.current--;},
        f=>{f.map.y-=.5;},
        f=>{f.map.cameraAngle-=2;},
        f=>{f.session='gone';}
    ]){
        const stop=await stroll((f,prev,reading)=>{if(reading===2)change(f);},correct);
        assert.equal(stop.sideKeys.length,1,String(change));
    }
    const stuck=await stroll((f,origin)=>Object.assign(f.map,origin.map,{cameraAngle:288.5}),correct);
    assert.equal(stuck.sideKeys.length,2,stuck.result.reason);
    assert.match(stuck.result.reason,/No progress/);

    // A clean walk shouldn't pay for the extra check.
    const pass=await byTent('sunset','left','tower',null,()=>assert.fail('unnecessary check'));
    assert.equal(pass.result.status,'arrived',pass.result.reason);
});

test('give the minimap time to update after a step at the tower',async()=>{
    function lag(f,from){Object.assign(f.map,{x:from.map.x,y:from.map.y});}

    // The first image still looked stationary, 164 ms after key-up.
    const pass=await byTent('sunset','left','tower',(f,source,reading)=>{
        if(reading===1)lag(f,source);
    });
    assert.equal(pass.result.status,'arrived',pass.result.reason);
    assert.equal(pass.sideKeys.length,5);
    for(const step of pass.result.sideSteps[0].steps){
        assert.equal(step.firstReading,step.from+1);
        assert.equal(step.to,step.firstReading+1);
        assert.ok(step.progress>=.5);
    }

    for(const change of [
        lag, // still stuck, even on the second reading
        f=>{f.hud.enemyBars=[{x:800}];},
        f=>{f.hud.health.current--;},
        f=>{f.map.cameraAngle+=30;},
        f=>{f.map.x+=15;},
        f=>{f.session='another';},
        f=>{f.hud.world=false;},
        (f,source)=>{f.hud.captureStamp.capturedAt=source.hud.captureStamp.capturedAt;}
    ]){
        const unsafe=await byTent('sunset','left','tower',(f,source,reading)=>{
            (reading===1?lag:change)(f,source);
        });
        assert.notEqual(unsafe.result.status,'arrived');
        assert.deepEqual(unsafe.sideKeys,['left']);
    }
});

test('finish the last metre with the platform still in view',async()=>{
    const pass=await byTent('sunset','left','tower');
    assert.equal(pass.result.status,'arrived',pass.result.reason);
    assert.equal(pass.sideKeys.length,5);
    const blocked=await byTent('sunset blocked','left','tower');
    assert.equal(blocked.sideKeys.length,5);
    assert.equal(blocked.result.status,'stopped');
    const enemy=await byTent('sunset enemy','left','tower');
    assert.equal(enemy.sideKeys.length,4);
    assert.equal(enemy.result.status,'stopped');
});

test('pass Miles without talking to him on the way to Katheryne',async()=>{
    const pass=await byTent('guard','left','guard');
    assert.equal(pass.result.status,'arrived',pass.result.reason);
    assert(pass.sideKeys.length>2);
    for(const [scene,road] of [['wrong','guard'],['overhead','guard'],['fight','guard'],['far away','tent']]){
        const stopped=await byTent('guard '+scene,'left',road);
        assert.equal(stopped.result.status,'stopped',scene);
        assert.equal(stopped.sideKeys.length,2);
    }
});

test('look toward the tower platform, even with red fragments to the right',async()=>{
    const clear=await byTent('clear','right','tower');
    assert.equal(clear.result.status,'arrived');
    assert(clear.sideKeys.length&&clear.sideKeys.every(s=>s==='left'));
    const archer=await byTent('archer','right','tower');
    assert.equal(archer.result.reason,'Enemy observed during exploration');
    assert.deepEqual(archer.sideKeys,[]);
});

test('pass the banner from ten units back while on the same street',async()=>{
    const {result,sideKeys}=await byTent('clear','left','banner');
    assert.equal(result.status,'arrived',JSON.stringify(result.sideSteps));
    assert(sideKeys.length>=3&&sideKeys.length<=4&&sideKeys.every(s=>s==='left'));
});

for(const side of ['left','right'])test('walk past a tent on the '+side+' without discarding the suspect pixels',async()=>{
    const {result,sideKeys,turns}=await byTent('clear',side);
    assert.equal(result.status,'arrived',JSON.stringify(result.sideSteps));
    assert.equal(turns.length,1);
    assert(sideKeys.length && sideKeys.length<=4 && sideKeys.every(key=>key===side));
    for(const step of result.sideSteps[0].steps)assert(step.to>step.from && step.progress>.5);
});

for(const [scene,turnCount,steps] of [
    ['warning',0,0],['bar',0,0],['off road',0,0],['across block',0,0],['turn lost',1,0],['account',1,0],['blocked',1,1],['enemy',1,1]
])test('hold by the tent when navigation changes ('+scene+')',async()=>{
    const {result,sideKeys,turns}=await byTent(scene);
    assert.equal(result.status,'stopped');
    assert.equal(turns.length,turnCount);
    assert.equal(sideKeys.length,steps);
});

// Run through the real listener and its handler table. Only game images and the
// native inventory pause are simulated. Never substitute a test mission factory.
async function lanternAtHandoff(scene='flame') {
    const fs=require('node:fs'),vm=require('node:vm'),sources=new Map(),files=new Map();
    for (const name of ['main.js','engine.js','bgi.js','mission.js','combat.js','recovery.js'])
        sources.set(name,fs.readFileSync('BetterGenshinImpact/User/JsScript/ActOnePilot/'+name,'utf8'));
    sources.set('bgi.js',sources.get('bgi.js')+'\nfunction createActOneAdapter(){return game;}');

    let now=8000,flame=0,sent=false,parked=false;
    const uid='314159265', step=async ms=>{now+=ms;};
    const game={
        now:()=>now,sleep:step,events:()=>[],write:(path,text)=>files.set(path,text),
        release(){},beginMission(){},checkStop(){},focusGame(){},setHeartbeat(){},
        observe(session,id) {
            const image=frame(id,++now,target.y,id===flame?'ambiguous':'clear');
            image.ocr=[{text:uid,x:1690,y:1049}];
            image.session=image.hud.captureStamp.session=image.hud.enemyBarObservation.session=session;
            const missing=scene!=='flame'&&flame&&(id===flame||scene==='persistent'&&id>flame);
            if(missing){
                Object.assign(image.hud,{health:null,world:false,groundControls:true,
                    healthDiagnostic:{decision:'conflict-halves-disagree-or-missing'}});
                Object.assign(image.hud.enemyBarObservation,{state:'unavailable',reason:'not_recognized_overworld_ground'});
                if(scene==='warning')image.hud.hostileDirectionArrow={};
            } else if(id===flame){
                image.hud.enemyBarDiagnostic={fieldCandidates:[{x:662,y:306.5,width:2,height:3,rectangularity:0}]};
                image.hud.enemyBarObservation.reason='unanchored_bar_shaped_components';
            }
            return image;
        },
        async runActTwoNavigationWithPause(initial,observe) {
            const confirmed=await observe();
            flame=confirmed.frameId+1;
            return {status:'arrived',nextWaypointIndex:1,worldArrival:{waypoint:target,
                session:initial.session,arrivalFrameId:initial.frameId,confirmedFrameId:confirmed.frameId}};
        },
        async parkArrival(image,observe,{worldArrival,...result}) {
            assert.equal(image.frameId,flame);
            parked=true;
            await observe();
            return {...result,pauseVerified:true};
        }
    };
    const read=name=>JSON.parse(files.get(name)||'null');
    await vm.runInNewContext(sources.get('main.js'),{
        game,log:{info(){},error(){}},Date:{now:()=>now},settings:{enableInput:true},
        genshin:{isRemoteDesktopSession:true,windowsSessionId:2,betterGiProcessId:3,width:1920,height:1080},
        dispatcher:{clearAllTriggers(){}},getGameMetrics:()=>[1920,1080,1],setGameMetrics(){},
        file:{captureStorageVersion:1,createDirectory:()=>true,writeTextSync:game.write,
            isExists:p=>files.has(p),readTextSync:p=>sources.get(p)??files.get(p)},
        async sleep(ms){
            if((now+=ms)>30000)throw Error('Listener did not finish');
            if(!['idle','faulted'].includes(read('controller-status.json')?.state))return;
            const {session,frameId}=read('observation.json');
            const req=sent?{id:'done',mission:'stop'}:{...request,groundHandoff:'world',expectedUid:uid};
            files.set('request.json',JSON.stringify({...req,session,createdAt:now,expectedFrameId:frameId}));
            sent=true;
        }
    });
    const receipt=read('receipts/'+read('observation.json').session+'/'+request.id+'.json');
    assert.equal(receipt?.status,'completed',receipt?.details?.reason);
    return {...receipt.details.result, parked, flame, lastFrameId:receipt.frameId};
}
test('real listener parks on a flame in the last image at the fountain',async()=>{
    const r=await lanternAtHandoff();
    assert(r.parked&&r.pauseVerified&&!r.worldArrival);
});
test('re-read terminal health without moving or repeating the arrival',async()=>{
    for(const [scene,count] of [['missing',1],['persistent',2],['warning',0]]) {
        const r=await lanternAtHandoff(scene);
        assert(!r.parked);
        assert.equal(r.worldArrival.confirmedFrameId,r.flame-1);
        assert.deepEqual(r.arrivalHealthRechecks||[],[r.flame,r.flame+1].slice(0,count));
        assert.equal(r.lastFrameId,r.flame+count);
    }
});

test('the controller keeps arrival through inventory when a flame appears in the terminal image', async () => {
    for (const scene of ['flame','bar','warning','stale','moved','foreign','clear','bad proof']) {
        let receipt, now = 8000;
        const r = {...request, groundHandoff:'world', expectedUid:'314159265'};
        const parked = [];
        const api = {now:()=>now, events:()=>[], beginMission(){}, release(){},
            write(name,data){ if (name==='receipt.json') receipt=JSON.parse(data); },
            async observe(session, id) {
                const light = id===5 && scene!=='clear';
                const image = frame(id,++now,target.y,light?'ambiguous':'clear');
                if (light) {
                    image.hud.enemyBarObservation.reason = 'unanchored_bar_shaped_components';
                    image.hud.enemyBarDiagnostic = {fieldCandidates:[scene==='bar'?
                        {x:1234,y:468,width:82,height:6,rectangularity:1}:
                        {x:1234,y:468,width:2,height:4,rectangularity:.33}]};
                    if (scene==='moved') image.map.y+=3;
                    if (scene==='warning') image.hud.hostileDirectionArrow=true;
                    if (scene==='stale') now+=1500;
                }
                image.ocr=[{x:1690,y:1052,text:light&&scene==='foreign'?'':r.expectedUid}];
                return image;
            },
            async parkArrival(image,observe,result) {
                parked.push(image.frameId);
                return {...result,worldArrival:undefined,pauseVerified:true,frameId:(await observe()).frameId};
            }
        };
        const runner=engine.create(api,{session:r.session,enableInput:true});
        const navigation={...mission,async runNavigation(_r,_image,_api,observe){
            const arrival = await observe(), confirmed = await observe();
            return {status:'arrived',nextWaypointIndex:1,worldArrival:{
                session:r.session,waypoint:target,arrivalFrameId:arrival.frameId,
                confirmedFrameId:scene==='bad proof'?arrival.frameId:confirmed.frameId}};
        }};
        await runner.observe();
        await runner.process(r,()=>navigation);
        assert.deepEqual(parked,scene==='flame'?[5]:[],scene);
        assert.equal(receipt.frameId,scene==='flame'?6:5);
    }
});

test('the same ground checks apply when a flame appears before the first input',async()=>{
    const r={...request,expectedUid:'314159265',groundHandoff:'world'};
    const f=frame(9,8000,target.y,'ambiguous');
    f.ocr=[{text:r.expectedUid,x:1690,y:1049}];
    f.hud.enemyBarObservation.reason='unanchored_bar_shaped_components';
    f.hud.enemyBarDiagnostic={fieldCandidates:[{x:1220,y:470,width:3,height:5,rectangularity:.2}]};
    await mission.runNavigation(r,f,{now:()=>8000,runActTwoNavigationWithPause(_o,_see,_walk,canWalk,canRecheck){
        assert(!canWalk(f,8000));
        assert(canRecheck(r,f,8000));
        assert(!canRecheck(r,f,9001));
        f.hud.hostileDirectionArrow=true;
        assert(!canRecheck(r,f,8000));
        return {status:'stopped'};
    }});
});

test('the last walking step lands inside the handoff radius despite map rounding', async () => {
    for (const groundHandoff of ['world', 'park', undefined]) {
        const first = frame(1,8000,target.y-1.995,'clear');
        const {result,moves} = await run(first, now => frame(2,now,target.y-1.6,'clear'), {},
                                         {...request, groundHandoff, expectedUid:'314159265'});
        assert.equal(result.status,'arrived');
        assert.equal(moves.length,groundHandoff?1:0);
    }
});

test('position can also disappear after a camera turn at the gate', async () => {
    let id=0, turns=0, clock=8000;
    function next() {
        clock+=350;
        const f=frame(++id,clock,target.y-(id<5?6:1),'clear');
        f.ocr=[{text:'314159265',x:1730,y:1050}];
        if(id===1) f.map.cameraAngle+=12;
        if(id===2){f.map=null; f.hud.enemyBarObservation.state='unavailable';}
        return f;
    }
    const {result,moves}=await run(next(),next,{now:()=>clock, rotate:()=>++turns},
                                  {...request,groundHandoff:'world',expectedUid:'314159265'});
    assert.equal(result.status,'arrived');
    assert.deepEqual(result.mapFixes,[{lost:2,located:3,confirmed:4}]);
    assert.equal(turns,1);
    assert.equal(moves.length,1);
});

test('when skill OCR and the minimap both disappear, E and Q only permit another look', async () => {
    // Lose both readings after turning the camera. Record exactly when walking resumes.
    async function replay(onLoss=()=>{},onReturn=()=>{}) {
        let id=0,clock=8000;
        const steps=[];
        function next() {
            clock+=350;
            const f=frame(++id,clock,target.y-(id<5?6:1),'clear');
            f.ocr=[{text:'314159265',x:1730,y:1050}];
            if(id===1)f.map.cameraAngle+=12;
            if(id===2) {
                f.map=null;
                f.hud.world=false;
                f.hud.groundControls=false;
                f.hud.enemyBarObservation.state='unavailable';
                f.hud.skillLabelStamp={...f.hud.captureStamp};
                onLoss(f);
            } else if(id>2)onReturn(f);
            return f;
        }
        const {result}=await run(next(),next,{now:()=>clock,rotate:()=>{},forward:()=>steps.push(id)},
                                 {...request,groundHandoff:'world',expectedUid:'314159265'});
        return {result,steps};
    }

    const resumed=await replay();
    assert.equal(resumed.result.status,'arrived');
    assert.deepEqual(resumed.result.mapFixes,[{lost:2,located:3,confirmed:4}]);
    assert.deepEqual(resumed.steps,[4]);

    async function mustStop(label,onLoss,onReturn) {
        const {steps,result}=await replay(onLoss,onReturn);
        assert.deepEqual(steps,[],label);
        assert.equal(result.status,'stopped',label);
        assert.equal(result.mapFixes,undefined,label);
    }

    await mustStop('missing labels',f=>delete f.hud.skillLabelStamp);
    for(const key of ['source','session','frameId','capturedAt']) {
        await mustStop('stale skill '+key,f=>f.hud.skillLabelStamp[key]='old');
    }
    await mustStop('one point of damage',f=>--f.hud.health.current);
    await mustStop('climbing',f=>f.hud.climbing=true);
    await mustStop('enemy in original view',f=>f.hud.enemyBars=[{x:900,y:450}]);
    await mustStop('new enemy on second fix',undefined,f=>{
        if(f.frameId===4)f.hud.enemyBars=[{x:900,y:450}];
    });
    await mustStop('too far from last position',undefined,f=>f.map.x+=20);
    await mustStop('only skill labels on return',undefined,f=>{
        f.hud.groundControls=false;
        f.hud.skillLabelStamp={...f.hud.captureStamp};
    });
});

test('a lost minimap requires two nearby fixes before walking resumes', async () => {
    for (const fault of ['none','guard prompt','conversation','foreign','threat','far','no map','frozen image']) {
        let id = 0;
        const walking = fault==='none' || fault==='guard prompt';
        const uid = '314159265';
        const capture = now => {
            const f = frame(++id,now,target.y-(id===1?6:1),fault==='threat' && id===5?'threat':'clear');
            f.ocr.push({text:id===5 && fault==='foreign'?'112358132':uid,x:1730,y:1050});
            if (id>=2 && (id<=3 || fault==='no map')) {
                f.map = null;
                f.hud.world = false;
                f.hud.enemyBarObservation.state = 'unavailable';
            }
            if (id===5 && fault==='far') f.map.x += 30;
            if (id===5 && fault==='frozen image') f.hud.captureStamp.capturedAt -= 500;
            assert.ok(id<=6);
            if (id>=2 && fault==='guard prompt') f.hud.interact = true;
            if (id===3 && fault==='conversation') f.hud.dialogueReady = true;
            return f;
        };
        const {result,moves} = await run(capture(8000),capture,{}, {...request,groundHandoff:'world',expectedUid:uid});
        assert.equal(moves.length,1);
        assert.equal(result.status,walking?'arrived':'stopped',fault);
        if (walking) assert.deepEqual(result.mapFixes,[{lost:2,located:4,confirmed:5}]);
    }
});

test('resolve repeated turns on the west stairs using two stationary minimaps', async () => {
    const end={map:'Teyvat',x:-852,y:2225}, uid='123456789';
    for (const scene of ['stairs', 'enemy', 'weak', 'expired']) {
        let n=0,now=8000,moved=false,expired=false;
        const turns=[];
        const api={now:()=>now, checkStop(){},sleep:async ms=>{now+=ms;},
            runActTwoNavigationWithPause:(o,_observe,play)=>play(o),
            rotate:async px=>{turns.push(px);}, forward:async()=>{moved=true;},
            headingAfterTurn(a,b,dx){
                assert.equal(b.frameId,a.frameId+1);
                assert.equal(dx,turns.at(-1));
                if(scene==='expired'){now+=1100;expired=true;}
                return scene==='weak'?null:{yaw:[357,324,349][(n-1)%3]};
            }};
        async function capture(){
            const angle=[43.5,321.5,350][n%3],state=scene==='enemy'&&n>=2||expired?'threat':'clear';
            const f=frame(++n,++now,moved?end.y:2224.78,state);
            Object.assign(f.map,{x:moved?end.x:-844.99,cameraAngle:angle});
            f.ocr=[{text:uid,x:1720,y:1050}];
            return f;
        }
        const plan={...request,groundHandoff:'world',expectedUid:uid,waypoints:[end]};
        const out=await mission.runNavigation(plan,await capture(),api,capture);
        assert.equal(moved,scene==='stairs',out.reason);
        if(scene==='stairs'){
            assert.equal(turns.length,3);
            assert.equal(out.status,'arrived');
        }else assert.equal(out.status,'stopped');
    }
});

test('street steering measures its walk when the minimap cone jumps between shop icons', async () => {
    const streets = [
        // A good view-cone reading every third turn still did not steady the heading.
        [-920.6,2219.54,-922.5,2225.7,[278,278.5,305],[null,null,{yaw:305}]],
        [-920.73,2220.7,-922.5,2225.7,[278.5,301.5,279,278,309,278.5,303]],
        [-895.8,2249.4,-911.3,2240.56,[43.5,4.5]],
        [-881.6,2264.2,-893,2257.1,[49,4,47.5,47.5,1.5,46.5]],
        [-935.59,2229.61,-937.3,2227.9,[23.5,57.5,34.5,56.5,35.5,57]],
        [-924.55,2234.40,-937.3,2227.9,[40,10,40,40,2,39]],
        [-923.63,2234.28,-925.9,2233.1,[38.5,12,38,36.5,38.5,358.5,39,36.5,3.5]]
    ];
    for (const [startX,startY,endX,endY,angles,cones] of streets)
    for (const scene of ['street','blocked','enemy','elsewhere']) {
        let now=8000, id=0, x=startX, y=scene==='elsewhere'?startY+200:startY, moves=0;
        const finalStep=Math.hypot(endX-startX,endY-startY)<=4;
        const goal={map:'Teyvat',x:endX,y:y+endY-startY};
        const observe=async()=>{
            now+=350;
            const state=scene==='enemy'&&id>=2?'threat':'clear';
            const o=frame(++id,now,y,state);
            Object.assign(o.map,{x,cameraAngle:angles[(id-1)%angles.length]});
            return o;
        };
        const api={now:()=>now,checkStop(){},sleep:async ms=>{now+=ms;},rotate:async()=>{},
            runActTwoNavigationWithPause:(o,_observe,play)=>play(o),
            forward:async ms=>{
                assert.ok(ms<=400);
                moves++;
                now+=ms;
                if(scene==='street'){
                    const fraction=Math.min(1,(finalStep ? ms*.00356 : 2)/Math.hypot(endX-x,endY-y));
                    x+=(endX-x)*fraction;
                    y+=(endY-y)*fraction;
                }
            }};
        const plan={...request,deadlineMs:30000,waypoints:[goal]};
        if(cones){
            plan.groundHandoff='world';
            api.headingAfterTurn=()=>cones[(id-1)%cones.length];
        }
        const r=await mission.runNavigation(plan,await observe(),api,observe);
        if(scene==='street'){
            assert.equal(r.status,'arrived');
            assert.ok(r.walkedHeadings.length>=(finalStep ? 1 : 2) && r.walkedHeadings.every(s=>s.used));
        }else{
            assert.equal(r.status,'stopped');
            assert.equal(moves,scene==='blocked'?1:0);
            if(moves)assert.equal(r.walkedHeadings[0].used,false);
        }
    }
});

test('a lost short tap gets a longer bounded retry only on clear ground', async () => {
    const y = target.y - 2.6;
    for (const scene of ['open', 'blocked', 'threat']) {
        const holds = [];
        const first = frame(1, 8000, y, 'clear');
        const {result} = await run(first, now => {
            const here = scene === 'open' && holds.at(-1) >= 180 ? target.y - 1.5 : y;
            return frame(holds.length + 1, now, here, scene === 'threat' ? 'threat' : 'clear');
        }, {forward: async ms => { holds.push(ms); }});
        assert.deepEqual(holds, scene === 'threat' ? [100] : scene === 'blocked' ? [100, 180, 250] : [100, 180]);
        if (scene === 'open') assert.equal(result.status, 'arrived');
        if (scene === 'blocked') assert.equal(result.reason, 'Map coordinates stalled');
        if (scene === 'threat') assert.equal(result.reason, 'Enemy observed during exploration');
    }
});

test('request validation limits measured ground to free exploration', () => {
    const validate = value => engine.validate(value, request.session, 1, {}, 8000);
    assert.equal(validate(request), null);
    for (const value of [{...request, requireMeasuredGround: false}, {...request, objective: 'Talk to Amber'},
                         {...request, mission: 'observe'}]) assert.ok(validate(value));
});

test('accept a walk at the advertised time limit and reject anything longer', () => {
    const deadlineMs = engine.continuousWalkLimitMs;
    assert.equal(deadlineMs, 65000);
    const plan = {...request, deadlineMs, expectedUid: '000000001', groundHandoff: 'world'};
    const check = p => engine.validate(p, p.session, 1, {}, 8000);
    assert.equal(check(plan), null);
    assert.ok(check({...plan, deadlineMs: deadlineMs + 1}));
});

test('continuous ground entry skips Escape; only an independently confirmed intermediate arrival skips Inventory',async()=>{
    const fs=require('node:fs'), vm=require('node:vm'), path=require('node:path');
    const root=path.dirname(require.resolve('../../BetterGenshinImpact/User/JsScript/ActOnePilot/bgi.js'));
    const disk=fs.readFileSync(path.join(root,'bgi.js'),'utf8').replace(/\r\n/g,'\n');
    const start=disk.indexOf('runActTwoNavigationWithPause: async function')+'runActTwoNavigationWithPause: '.length;
    const end=disk.indexOf(',\n        actTwoSouvenirReady:',start);
    assert.ok(start>0&&end>start);
    for(const situation of ['world','park','changed-arrival','contact-on-entry','foreign-entry','wrong-sidecar','ambiguous-then-clear',
        'slow','slow-then-threat','slow-then-drift','stays-slow']) {
        let now=8000,id=2;
        const r={...request,groundHandoff:situation==='park'?'park':'world',expectedUid:'693306810'};
        assert.equal(engine.validate(r,r.session,1,{},now),null);
        const guild = {...r, talkTo:'Katheryne', groundHandoff:'world'};
        assert.equal(engine.validate(guild,r.session,1,{},now),null);
        for (const change of [{expectedUid:''},{requireMeasuredGround:false},{groundHandoff:'park'}])
            assert.ok(engine.validate({...guild,...change},r.session,1,{},now));
        for(const invalid of [{...r,requireMeasuredGround:false},{...r,groundHandoff:'always'},{...r,talkTo:'Cyrus'}])
            assert.ok(engine.validate(invalid,r.session,1,{},now));
        function field(i,y,state='clear') {
            const o=frame(i,now,y,state);
            o.ocr=[{text:'UID: 693306810',x:1720,y:1050}];
            return o;
        }
        const events=[], witness=field(1,2560), first=field(2,2560,situation==='contact-on-entry'?'threat':situation==='ambiguous-then-clear'?'ambiguous':'clear');
        if(situation==='foreign-entry')first.ocr[0].text='UID: 123456789';
        const plan={reviewed:true,requestId:r.id,session:r.session,frameId:1,witnessFrameId:1,createdAt:now,
            route:{objective:r.objective,waypoints:r.waypoints}};
        const slow=situation.includes('slow');
        const retry=slow||situation==='ambiguous-then-clear';
        if(slow){now+=1091;first.timestamp=now;}
        if(situation==='wrong-sidecar') { plan.witnessFrameId=0;witness.frameId=0; }
        const ctx={Date:{now:()=>now},sleep:async ms=>{now+=ms;},request:r,lastObservation:first,loadLocalPause:()=>({}),checkStop(){},
            file:{readTextSync(n){
                if(n==='navigation-safety-request.json') return JSON.stringify(plan);
                if(n.endsWith('frame-0001.json')||n.endsWith('frame-0000.json'))return JSON.stringify(witness);
                return fs.readFileSync(path.join(root,n),'utf8');
            },writeTextSync:()=>true},
            boundedKey:async key=>events.push(key),
            finishWithLocalPause:async(_p,_api,_field,_see,_id,result,error)=>{
                events.push('protected inventory');return {...result,pauseVerified:true,error};
            }};
        vm.createContext(ctx);vm.runInContext(disk,ctx);
        const wrapper=vm.runInContext('('+disk.slice(start,end)+')',ctx);
        const api={now:()=>now,checkStop(){},runActTwoNavigationWithPause:wrapper,
            sleep:async ms=>{now+=ms;},rotate:()=>assert.fail('unexpected turn'),forward:async ms=>{events.push('W');now+=ms;}};
        async function see(){
            now+=95;
            id++;
            const standStill=situation==='stays-slow'||retry&&id===3&&situation!=='slow-then-drift';
            const threat=situation==='slow-then-threat'||situation==='changed-arrival'&&id>=4;
            const o=field(id,standStill?2560:2552,threat?'threat':'clear');
            if(situation==='stays-slow'){now+=1091;o.timestamp=now;}
            return ctx.lastObservation=o;
        }
        const out=await mission.runNavigation(r,first,api,see);
        if(situation==='world'||situation==='slow'||situation==='ambiguous-then-clear') {
            assert.deepEqual(events,['W']);assert.equal(out.worldArrival.arrivalFrameId,retry?4:3);
            assert.equal(out.worldArrival.confirmedFrameId,retry?5:4);assert.equal(out.nextWaypointIndex,1);
        } else if(['contact-on-entry','foreign-entry','wrong-sidecar','slow-then-threat','slow-then-drift','stays-slow'].includes(situation)) {
            assert.deepEqual(events,['protected inventory']);assert.equal(out.status,'stopped');
            if(situation==='contact-on-entry')assert.equal(out.reason,'Enemy observed during exploration');
        } else {
            assert.deepEqual(events,['W','protected inventory']);assert.ok(out.pauseVerified);assert.equal(out.worldArrival,undefined);
        }
    }
});

test('only a measured same-account native forward uses a smaller model hold; every exit revokes its waypoint', async () => {
    function sample(state, shownUid) {
        const f = frame(2, 8000, 2536, state);
        f.ocr = [{text:'UID: '+shownUid, x:1702, y:1046}];
        return f;
    }
    for (const [state, shownUid, expected] of [['clear','693306810',[50]], ['clear','123456789',[800]], ['threat','693306810',[]]]) {
        const armed = [], veto = [];
        const model = {gpuAdviserUid:'693306810', setGpuAdviserWaypoint:w=>armed.push(w),
            gpuAdviserStopped:(_f,reason)=>veto.push(reason), gpuAdvisedForwardMs:()=>50};
        const {moves} = await run(sample(state,shownUid), now=>frame(3,now,2552,'clear'),model);
        assert.deepEqual(moves,expected);
        assert.deepEqual(armed,[target,null]);
        assert.equal(veto.length,state==='threat'?1:0);
    }
});

test('a native heading probe or camera turn that expires during focus checks is withheld', async () => {
    for (const which of ['walk', 'turn']) {
        for (const scene of ['clear', 'threat', 'send failed']) {
            let time = 8000, id = 1, attempts = 0, sent = 0;
            function image() {
                const f = frame(++id, time, sent ? target.y : 2564, id > 2 && scene === 'threat' ? 'threat' : 'clear');
                if (which === 'turn') f.map.cameraAngle += 60;
                f.timestamp = time += 959;
                return f;
            }
            function dispatch(kind, guard) {
                assert.equal(kind, which);
                if (++attempts === 1 && scene !== 'send failed') time += 57;
                guard();
                sent++;
                if (scene === 'send failed') throw Error('Navigation image expired before input');
            }
            const walk = () => run(image(), image, {
                now: () => time,
                forward(ms, stream, guard) { assert.equal(stream, null); dispatch('walk', guard); },
                rotate(dx, guard) { dispatch('turn', guard); }
            });
            if (scene === 'send failed') {
                await assert.rejects(walk, /expired/);
                assert.equal(attempts, 1);
                assert.equal(id, 2);
            } else {
                const {result} = await walk();
                assert.deepEqual(result.passiveGroundRefreshFrames, [3]);
                assert.equal(result.status, scene === 'clear' ? 'arrived' : 'stopped');
            }
            assert.equal(sent, scene === 'threat' ? 0 : 1);
        }
    }
});

test('expiration during key release can refresh the field only before W is pressed',async()=>{
    for (const scene of ['clear','threat','send failed']) {
        let time=8000,id=1,y=2536,attempts=0,pressed=0;
        const expectedUid='314159265',decisions=[];
        function image() {
            const f=frame(++id,time,y,scene==='threat' && attempts?'threat':'clear');
            f.ocr=[{text:expectedUid,x:1690,y:1053}];
            f.timestamp=time+=790;
            return f;
        }
        const initial=image();
        const api={now:()=>time, checkStop(){}, sleep(ms){time+=ms;}, gpuAdviserUid:expectedUid,
            setGpuAdviserWaypoint(){}, gpuAdviserStopped(){},
            gpuAdvisedForwardMs(_field,_target,ms,stream) {
                stream.entryDecision={status:'accepted',holdMs:ms};
                decisions.push(stream.entryDecision);
                return ms;
            },
            async forward(ms,stream,guard) {
                if (++attempts===1 && scene!=='send failed') time+=218;
                guard();
                pressed++;
                if(scene==='send failed')throw Error('Measured navigation frame expired before forward');
                y=target.y;
                time+=ms;
                return ms;
            },
            runActTwoNavigationWithPause:(_o,_see,walk)=>walk(initial)};
        const run=()=>mission.runNavigation(request,initial,api,image);
        if(scene==='send failed') {
            await assert.rejects(run,/expired before forward/);
            assert.equal(pressed,1);
            assert.equal(attempts,1);
        } else {
            const result=await run();
            assert.equal(result.status,scene==='clear'?'arrived':'stopped');
            assert.deepEqual(result.passiveGroundRefreshFrames,[3]);
            assert.equal(pressed,scene==='clear'?1:0);
            assert.equal(result.movements,pressed);
            assert.deepEqual(decisions[0],{status:'rejected',holdMs:0,reason:'ground_guard_withheld'});
        }
    }
});

test('after a streamed W, navigation measures actual hold progress and rechecks the next ground image',async()=>{
    for(const threat of [false,true]){
        let id=2,now=8000,y=2536,moves=0,admissions=0;
        function current(state){
            const f=frame(id,now,y,state);
            f.ocr=[{text:'UID: 693306810',x:1702,y:1046}];
            return f;
        }
        const api={now:()=>now,checkStop(){},sleep:async ms=>{now+=ms;},
            gpuAdviserUid:'693306810',setGpuAdviserWaypoint(){},gpuAdviserStopped(){},
            gpuAdvisedForwardMs:(f,point,ms,stream)=>{assert.equal(stream.frame,f);assert.equal(stream.target,point);
                assert.equal(ms,800);admissions++;return ms;},
            forward:async(ms,stream,guard)=>{assert.equal(ms,800);guard();moves++;now+=77;return 75;},
            rotate:()=>assert.fail('unnecessary turn'),jumpRecovery:()=>assert.fail('false stall after short pulse'),
            runActTwoNavigationWithPause:(_o,_see,body)=>body(current('clear'))};
        const result=await mission.runNavigation(request,current('clear'),api,async()=>{
            id++;
            y=moves<4?y+.1:2552;
            return current(threat?'threat':'clear');
        });
        assert.equal(result.status,threat?'stopped':'arrived');
        assert.equal(moves,threat?1:4);assert.equal(admissions,moves);
        assert.equal(result.inputMs,moves*75);
        if(threat)assert.match(result.reason,/Enemy observed/);
    }
});

test('pipe and public frame sequences are separate; wrong identity, stale or replayed frames leave the native owner in control', () => {
    const fs = require('node:fs'), vm = require('node:vm');
    const filename = require.resolve('../../BetterGenshinImpact/User/JsScript/ActOnePilot/bgi.js');
    const decide = vm.runInNewContext(fs.readFileSync(filename,'utf8')+'\nactOneGpuSteeringDecision;');
    const identity = {session:'route-session',processId:11,windowsSessionId:3,gameProcessId:22};
    const c = {session:identity.session,frameId:9,observedAtUnixMs:1000,expectedUid:'693306810',
        objective:request.objective,waypoint:target,requestId:'live-request'};
    // engine.observe publishes the capture-start identity in hud, not on the top-level snapshot.
    const f = {session:c.session,frameId:9,hud:{captureStamp:{capturedAt:1000}}};
    const s = {...identity,protocolVersion:1,type:'steeringSuggestion',sourceEpoch:'d'.repeat(32),frameId:119,capturedAtUnixMs:1080,publishedAtUnixMs:1104,
        validUntilUnixMs:1330,context:c,steering:{forward:true,holdMs:50}};
    const decision = (sample=s, current=f, now=1120, consumed=0) => decide(sample,c,identity,current,now,800,consumed);
    assert.equal(decision(),50);
    assert.equal(decide(s,c,identity,f,1120,45,0),45);
    for (const key of ['session','processId','windowsSessionId','gameProcessId']) assert.equal(decision({...s,[key]:0}),'context_mismatch');
    for (const key of ['session','requestId','expectedUid','objective','frameId','observedAtUnixMs','waypoint'])
        assert.equal(decision({...s,context:{...c,[key]:null}}),'context_mismatch');
    assert.equal(decision(s,{...f,frameId:10}),'context_mismatch');
    assert.equal(decision(s,{...f,hud:{captureStamp:{capturedAt:999}}}),'context_mismatch');
    assert.equal(decision({...s,sourceEpoch:null}),'context_mismatch');
    assert.equal(decision(s,f,1330),'expired_or_replayed');
    assert.equal(decision(s,f,1120,119),'expired_or_replayed');
    assert.equal(decision({...s,capturedAtUnixMs:999}),'expired_or_replayed');
    assert.equal(decision({...s,validUntilUnixMs:99999}),'expired_or_replayed');
    assert.equal(decision({...s,steering:{forward:false,holdMs:50}}),'no_forward_agreement');
    assert.equal(decision({...s,steering:{forward:true,holdMs:500}}),'no_forward_agreement');
});

test('frame-pipe opt-in is polled once per second and opens only for the exact pilot', () => {
    const fs = require('node:fs'), vm = require('node:vm');
    const main = fs.readFileSync(require.resolve('../../BetterGenshinImpact/User/JsScript/ActOnePilot/main.js'),'utf8');
    const code = main.slice(main.indexOf('    var gpuAdviserIdentity='), main.indexOf('    function heartbeat('));
    let config=null, checks=0;
    const calls=[];
    const ctx={session:'rdp-run',runner:{},genshin:{betterGiProcessId:31,windowsSessionId:4},
        file:{isExists:()=>{checks++;return config!==null;},readTextSync:()=>JSON.stringify(config)},
        questFrames:{start:(...args)=>calls.push(args)}};
    vm.runInNewContext(code,ctx);ctx.openGpuAdviser(1000);ctx.openGpuAdviser(1100);
    assert.equal(checks,1);assert.equal(calls.length,0);
    config={version:1,session:'old',processId:31,windowsSessionId:4,gameProcessId:88,expectedUid:'693306810'};
    ctx.openGpuAdviser(2000);assert.equal(calls.length,0);
    config.session=ctx.session;ctx.openGpuAdviser(3000);ctx.openGpuAdviser(4000);
    assert.deepEqual(calls,[[ctx.session,31,4,88]]);assert.equal(checks,3);
});

test('unmeasured, stale, or mismatched ground stops before a movement', async () => {
    for (const change of [o => { delete o.hud.enemyBarObservation; },
        o => { o.hud.enemyBarObservation.frameId = 99; }, o => {
            o.hud.captureStamp.capturedAt = o.hud.enemyBarObservation.capturedAt = 6500;
        }, o => { o.hud.enemyBarObservation.state = 'ambiguous'; }]) {
        const first = frame(2, 8000, 2564, 'clear');
        change(first);
        const {result, moves} = await run(first, () => assert.fail('unexpected movement capture'));
        assert.equal(result.status, 'stopped');
        assert.deepEqual(moves, []);
    }
});

// Recorded oven flicker near the fountain. No movement may follow an ambiguous capture.
for(const burst of [null,
    {x:1591.5,y:347.5,width:3,height:3,rectangularity:0},
    {x:1594,y:375,width:2,height:4,rectangularity:.83},
    {x:1593,y:368.5,width:2,height:3,rectangularity:1},
    {x:1596.5,y:355.5,width:3,height:5,rectangularity:.5625},
    {x:1621,y:584.5,width:12,height:3,rectangularity:4/11,
        name:{text:'Lisa',x:1716,y:530,width:49,height:25}}
])test((burst?(burst.name?.text||'Amber')+' burst at y='+burst.y:'fountain flicker')+' still requires a fresh clear scan after a stationary recheck',async()=>{
    const goal={map:'Teyvat',x:-882.15,y:2262.4},req={...request,expectedUid:'123456789',waypoints:[goal]};
    if(burst)Object.assign(goal,{x:-853.3,y:2199.1});
    const modes=['clear','threat','warning','persistent','damage'];
    if(burst)modes.push('wrong place','big','no name');
    for(const mode of modes){
        let t=8000,n=2,moves=0;
        function street(state,start=false){
            const o=frame(n,t,0,state);
            o.ocr=[{text:'UID: 123456789',x:1700,y:1050}];
            o.map={...goal,y:goal.y+(start?5:1),cameraAngle:90};
            if(state==='ambiguous'){
                o.hud.enemyBarObservation.reason='unanchored_bar_shaped_components';
                o.hud.enemyBarDiagnostic={fieldCandidates:[{x:1188.5,y:467,width:11,height:6,rectangularity:.07}]};
                if(burst){
                    if(mode!=='no name')o.ocr.push(burst.name??{text:'Amber',x:1690,y:347,width:71,height:23});
                    const {name,...fleck}=burst;
                    if(mode==='wrong place')fleck.x-=15;
                    if(mode==='big')fleck.width=18;
                    o.hud.enemyBarDiagnostic.fieldCandidates=[fleck];
                }
                if(mode==='warning')o.hud.hostileDirectionArrow={side:'right'};
            }
            if(n===4&&mode==='damage')o.hud.health.current--;
            return o;
        }
        const initial=street('clear',true);
        const api={now:()=>t,checkStop(){},sleep:async ms=>{t+=ms;},
            runActTwoNavigationWithPause:(_o,_see,walk)=>walk(initial),
            forward:async(ms)=>{moves++;t+=ms;},rotate:()=>assert.fail('unexpected turn')};
        const r=await mission.runNavigation(req,initial,api,async()=>{
            assert.ok(n<6);n++;t+=350;
            return street(n===3||mode==='persistent'?'ambiguous':mode==='threat'?'threat':'clear');
        });
        assert.equal(moves,1);
        assert.equal(r.status,mode==='clear'?'arrived':'stopped');
        const rechecks=burst?r.burstRecheckFrames:r.fountainRecheckFrames;
        if(mode==='clear')assert.deepEqual(rechecks,[4]);
        if(mode==='threat')assert.equal(r.reason,'Enemy observed during exploration');
        if(mode==='warning')assert.equal(n,3);
        if(mode==='persistent')assert.deepEqual(rechecks,[4,5,6]);
    }
});

// The first normal hold finishes. Each subsequent image is stationary; durations mirror live frames 98 and 99.
async function slowStreet(sequence) {
    let now=8000, frameId=2, index=0;
    const inputs=[];
    const first=frame(frameId,now,2564,'clear');
    const api={now:()=>now, checkStop(){}, sleep:async ms=>{now+=ms;},
        runActTwoNavigationWithPause:(_o,_see,walk)=>walk(first),
        forward:async ms=>{inputs.push(ms);now+=ms;}, rotate:()=>assert.fail('unexpected rotation')};
    const result=await mission.runNavigation(request,first,api,async()=>{
        assert.ok(index<sequence.length,'unexpected passive capture');
        const {delay=390,state='clear',mutate}=sequence[index++];
        const start=now;now+=delay;
        const next=frame(++frameId,start,2552,state);
        next.timestamp=now;
        if(mutate)mutate(next);
        return next;
    });
    return {result,inputs,index};
}

// The wrapper admitted the field 950 ms after capture. Dispatch to navigation
// took another 100 ms. There is no previous waypoint measurement in this leg.
async function startFromBridge(change = () => {}, delay = 300, entry = () => {}, options = {}) {
    const plan = {...request, groundHandoff: true, expectedUid: '000000001', ...options};
    let id = 2, now = 8000;
    const inputs = [];
    function road(start) {
        const f = frame(id, start, inputs.length ? 2552 : 2564, 'clear');
        f.timestamp = now;
        f.ocr.push({text: 'UID: 000000001', x: 1700, y: 1040});
        return f;
    }
    const first = road(now - 950);
    entry(first);
    now += 100;
    const {result} = await run(first, () => {
        assert(++id <= 5, 'passive retry limit exceeded');
        const start = now;
        now += delay;
        const f = road(start);
        change(f);
        return f;
    }, {now: () => now, sleep(ms) { now += ms; }, forward(ms) { inputs.push(id); now += ms; }}, plan);
    return {result, inputs, id};
}

test('at a new leg, only the replacement for an expired entry scan can start walking', async () => {
    const {result, inputs} = await startFromBridge();
    assert.equal(result.status, 'arrived');
    assert.deepEqual(result.passiveGroundRefreshFrames, [3]);
    assert.deepEqual(inputs, [3]);
});

test('an overloaded bridge entry rechecks twice and preserves the cursor without pressing W', async () => {
    const {result, inputs} = await startFromBridge(undefined, 1040);
    assert.equal(result.reason, 'Clear ground capture expired after passive refresh');
    assert.deepEqual(result.passiveGroundRefreshFrames, [3, 4]);
    assert.equal(result.nextWaypointIndex, 0);
    assert.deepEqual(inputs, []);
});

test('a changed scene after the bridge recapture leaves controls released', async () => {
    for (const change of [
        f => f.ocr[0].text = 'UID: 000000002',
        f => f.hud.health.current--,
        f => f.map.x += 3,
        f => f.hud.hostileDirectionArrow = true,
        f => f.hud.enemyBarObservation.state = 'threat',
        f => f.session = 'different',
        f => f.hud.enemyBarObservation.state = 'ambiguous',
        f => f.mapPositionInherited = true
    ]) {
        const {result, inputs, id} = await startFromBridge(change);
        assert.equal(result.status, 'stopped');
        assert.deepEqual(inputs, []);
        assert.equal(id, 3);
        assert.equal(result.expiredGroundCapture, undefined);
    }
});

test('a delayed file write after a step only permits another look at the same field', async () => {
    for (const sample of ['same', 'foreign', 'warning', 'moved', 'hurt', 'after deadline']) {
        const plan = {...request, groundHandoff: 'world', expectedUid: '000000001'};
        let id = 1, now = plan.createdAt;
        const presses = [];
        function see() {
            assert(++id <= 4, 'unexpected extra request');
            const f = frame(id, now, presses.length ? target.y : 2564, 'clear');
            f.timestamp = now += 309;
            f.ocr.push({text: plan.expectedUid, x: 1700, y: 1040});
            if (id === 3) now += 1250;
            if (id === 4) {
                if (sample === 'foreign') f.ocr[0].text = '000000002';
                if (sample === 'moved') f.map.x += 5;
                if (sample === 'hurt') f.hud.health.current--;
                if (sample === 'warning') f.hud.hostileDirectionArrow = true;
                if (sample === 'after deadline') now += plan.deadlineMs;
            }
            return f;
        }
        const {result} = await run(see(), see, {
            now: () => now, forward(ms, _stream, guard) { guard(); presses.push(id); now += ms; }
        }, plan);
        assert.equal(result.status, sample === 'same' ? 'arrived' : 'stopped');
        assert.equal(id, 4);
        assert.deepEqual(presses, [2]);
    }
});

test('a delayed first image belongs to this request only if captured during its original budget', async () => {
    const delay = f => { f.timestamp -= 950; };
    for (const [createdAt, deadlineMs, canLook] of [[7000, 20000, true], [8000, 20000, false], [6000, 2000, false]]) {
        const {result, inputs} = await startFromBridge(undefined, undefined, delay, {createdAt, deadlineMs});
        assert.equal(result.status, canLook ? 'arrived' : 'stopped');
        assert.deepEqual(inputs, canLook ? [3] : []);
    }
});

test('an old request, unidentified player or missing handoff cannot start the bridge recheck', async () => {
    for (const [change, plan] of [
        [f => f.timestamp -= 950],
        [f => f.ocr = []],
        [undefined, {groundHandoff: false}]
    ]) {
        const {result, inputs, id} = await startFromBridge(undefined, undefined, change, plan);
        assert.equal(result.status, 'stopped');
        assert.deepEqual(inputs, []);
        assert.equal(id, 2);
    }
});

test('two passive slow-street refreshes can establish arrival without repeating the native W hold', async()=>{
    const {result,inputs,index}=await slowStreet([{delay:1038},{delay:1113},{delay:390}]);
    assert.equal(result.status,'arrived');assert.deepEqual(result.passiveGroundRefreshFrames,[4,5]);
    assert.deepEqual(inputs,[800]);assert.equal(index,3);
});

test('a newly hostile, unknown, foreign, or repeated refresh never authorizes the next action', async()=>{
    for(const sample of [{state:'threat'}, {state:'ambiguous'}, {mutate:o=>{o.hud.loading=true;}},
        {mutate:o=>{o.session=o.hud.captureStamp.session=o.hud.enemyBarObservation.session='another';}},
        {mutate:o=>{o.frameId=o.hud.captureStamp.frameId=o.hud.enemyBarObservation.frameId=3;}},
        {mutate:o=>{delete o.hud.enemyBarObservation;}}]) {
        const {result,inputs}=await slowStreet([{delay:1038},sample]);
        assert.equal(result.status,'stopped');assert.deepEqual(inputs,[800]);
        assert.notEqual(result.reason,'Clear ground capture expired after passive refresh');
        if(sample.state==='threat') assert.equal(result.reason,'Enemy observed during exploration');
    }
});

test('persistently expired but correctly identified clear scans stop at the original cursor after two passive captures', async()=>{
    const {result,inputs,index}=await slowStreet([{delay:1038},{delay:1113},{delay:1095}]);
    assert.equal(result.reason,'Clear ground capture expired after passive refresh');
    assert.deepEqual(result.passiveGroundRefreshFrames,[4,5]);assert.equal(result.nextWaypointIndex,0);
    assert.deepEqual(inputs,[800]);assert.equal(index,3);
});

test('a new hostile stops the next movement even after a clear initial frame', async () => {
    const {result, moves} = await run(frame(2, 8000, 2564, 'clear'), now => frame(3, now, 2560, 'threat'));
    assert.equal(moves.length, 1);
    assert.equal(result.status, 'stopped');
    assert.equal(result.reason, 'Enemy observed during exploration');
});

test('a completed guild greeting does not block free exploration away from the counter', async () => {
    const initial = frame(2, 8000, 2564, 'clear');
    initial.hud.interact = true;
    initial.ocr.push({text: 'F', x: 1121, y: 534}, {text: 'Katheryne', x: 1220, y: 535});
    const {result, moves} = await run(initial, now => frame(3, now, 2552, 'clear'));
    assert.equal(result.status, 'arrived');
    assert.equal(moves.length, 1);
});

test('measured clear frames allow the normal route to arrive', async () => {
    const {result, moves} = await run(frame(2, 8000, 2564, 'clear'), now => frame(3, now, 2552, 'clear'));
    assert.equal(moves.length, 1);
    assert.equal(result.status, 'arrived');
});


const climbEvidence = require('./navigation-ground-climb.fixture.json');

// Run the real route body with the two unchanged recorded sources. Only the
// input boundary and later landing captures are synthetic; no live recovery is claimed.
async function runRecordedClimb({ground = climbEvidence.ground, climb = climbEvidence.climb,
    waypoint = {map: 'Teyvat', x: -1329.832, y: 2564.187},
    landingStates = ['clear', 'clear'], landingChange = () => {}} = {}) {
    ground = structuredClone(ground); climb = structuredClone(climb);
    let now = ground.timestamp, observations = 0;
    const inputs = [];
    const route = {...request, session: ground.session, expectedFrameId: ground.frameId,
        createdAt: now, waypoints: [waypoint]};
    const api = {now: () => now, checkStop() {}, sleep: async ms => {now += ms;},
        runActTwoNavigationWithPause: (_source, _observe, runField) => runField(ground),
        forward: async ms => {inputs.push(['forward', ms]); now += ms;},
        releaseClimb: async () => {inputs.push(['release']); now += 60;},
        rotate: () => assert.fail('Recorded heading must not require a turn')};
    const observe = async () => {
        if (observations++ === 0) {now = Math.max(now, climb.timestamp); return climb;}
        // Model 350 ms capture/OCR cost on each new landed source. The first
        // capture is legitimately older than 1000 ms when the second returns.
        const capturedAt = now; now += 350;
        const landed = structuredClone(ground), state = landingStates[observations - 2];
        assert.notEqual(state, undefined, 'Recovery must stop after two landing captures');
        landed.frameId = climb.frameId + observations - 1; landed.timestamp = now;
        landed.map = {...climb.map};
        landed.hud.captureStamp = {session: landed.session, frameId: landed.frameId, capturedAt,
            source: 'game-capture-start'};
        landed.hud.enemyBarObservation = {version: 1, kind: 'normal-ground-enemy-observation-v1',
            session: landed.session, frameId: landed.frameId, capturedAt, state,
            reason: state === 'clear' ? 'no_bar_shaped_components' : 'inert_uncertain_landing',
            candidateCount: state === 'clear' ? 0 : null, acceptedCount: state === 'clear' ? 0 : null};
        landingChange(landed, observations - 2);
        return landed;
    };
    const result = await mission.runNavigation(route, ground, api, observe);
    return {result, inputs};
}

test('recorded route-04 measured ground permits exactly one incidental release and stops for replan', async () => {
    const {ground, climb} = climbEvidence;
    assert.equal(climb.hud.enemyBarObservation.state, 'unavailable');
    assert(mission.reviewedClimbRelease(climb, ground, climb.timestamp, 5000, ground.timestamp));
    const {result, inputs} = await runRecordedClimb();
    assert.deepEqual(inputs.map(x => x[0]), ['forward', 'release']);
    assert.equal(result.status, 'stopped');
    assert.equal(result.reason, 'Incidental climb recovered; inspect alternate path');
    assert.equal(result.groundRecovered, true);
    assert.equal(result.climbReleases, 1);
    assert.equal(result.nextWaypointIndex, 0);
});

test('measured release rejects foreign, stale, damaged, unmeasured or threatening witnesses', () => {
    const {ground, climb} = climbEvidence;
    const eligible = (c, g = ground, at = ground.timestamp, remaining = 5000) =>
        mission.reviewedClimbRelease(c, g, c.timestamp, remaining, at);
    assert.equal(eligible(climb, null, null), false);
    assert.equal(eligible(climb, ground, climb.timestamp), false); // old capture cannot be renewed
    assert.equal(eligible(climb, ground, ground.timestamp, 3999), false);
    for (const change of [o => {o.session = 'foreign';}, o => {o.frameId = ground.frameId;},
        o => {o.hud.health.current--;}, o => {o.hud.groundControls = true;},
        o => {o.hud.enemyBarObservation.state = 'threat';}, o => {o.hud.enemyBarObservation.state = 'ambiguous';},
        o => {o.hud.enemyBarObservation.reason = 'unknown';}, o => {o.hud.enemyBarObservation.frameId--;},
        o => {o.hud.captureStamp.capturedAt = o.hud.enemyBarObservation.capturedAt = o.timestamp - 1001;}]) {
        const bad = structuredClone(climb); change(bad); assert.equal(eligible(bad), false);
    }
    for (const change of [o => {o.hud.health.current--;}, o => {o.hud.groundControls = false;},
        o => {o.hud.climbing = true;}, o => {o.hud.enemyBarObservation.state = 'ambiguous';},
        o => {o.map.x += 3;}]) {
        const bad = structuredClone(ground); change(bad); assert.equal(eligible(climb, bad), false);
    }
});

const cityMount = require('./city-low-mount.fixture.json');
const cityWaypoint = {map: 'Teyvat', x: -834, y: 2188};

test('city frames 154–156 allow one in-run low-mount detach after stable 3649/4015 HP', async () => {
    const {ground,climb,parked}=cityMount;
    const eligible=(c,g=ground,at=g.timestamp)=>mission.reviewedClimbRelease(c,g,c.timestamp,6000,at);
    assert(eligible(climb));
    assert(!eligible(parked)); // the same ground frame cannot justify a second detach.
    assert(!mission.reviewedClimbRelease(climb,ground,climb.timestamp,6000)); // legacy path
    const {inputs,result}=await runRecordedClimb({ground,climb,waypoint:cityWaypoint});
    assert.deepEqual(inputs.map(i=>i[0]),['forward','release']);
    assert.equal(result.status,'stopped');assert.equal(result.groundRecovered,true);
    assert.deepEqual(result.recoveryFrames,[156,157]);assert.equal(result.nextWaypointIndex,0);
    for(const change of [g=>{g.hud.health.current--;},g=>{g.hud.health.current++;},
        g=>{g.map.x+=1;},g=>{g.mapPositionInherited=true;},g=>{g.hud.world=false;},
        g=>{g.hud.groundControls=false;},g=>{g.hud.enemyBarObservation.state='ambiguous';},
        g=>{g.session='elsewhere';},g=>{g.frameId--;},g=>{g.timestamp-=2010;
            g.hud.captureStamp.capturedAt-=2010;g.hud.enemyBarObservation.capturedAt-=2010;}]){
        const bad=structuredClone(ground);change(bad);assert(!eligible(climb,bad),String(change));
    }
    for(const change of [o=>{o.hud.health.current--;},o=>{o.ocr=o.ocr.filter(r=>r.text!=='Space');},
        o=>{o.ocr.find(r=>r.text==='X').y=800;},o=>{o.fastSample=true;},o=>{o.hud.enemyBars=[{}];}]){
        const bad=structuredClone(climb);change(bad);assert(!eligible(bad),String(change));
    }
    const lower=structuredClone(climb),earlier=structuredClone(ground);
    lower.hud.health.current=earlier.hud.health.current=3600;assert(!eligible(lower,earlier));
});

test('partial-HP city landing requires two new clear unchanged nearby ground captures', async () => {
    for (const change of [(o,i)=>{if(!i)o.hud.health.current++;},(o,i)=>{if(i)o.hud.health.current--;},
        o=>{o.map.x+=3;},(o,i)=>{if(i)o.mapPositionInherited=true;},
        (o,i)=>{if(i===0){o.frameId=cityMount.climb.frameId;
            o.hud.captureStamp.frameId=o.hud.enemyBarObservation.frameId=o.frameId;}}]){
        const {result,inputs}=await runRecordedClimb({...cityMount,waypoint:cityWaypoint,landingChange:change});
        assert.deepEqual(inputs.map(i=>i[0]),['forward','release']);
        assert.equal(result.groundRecovered,false);assert.equal(result.status,'stopped');
    }
});

test('unknown or threatening current climb never reaches the release even after one valid move', async () => {
    for (const state of ['threat', 'ambiguous', 'overloaded']) {
        const climb = structuredClone(climbEvidence.climb);
        climb.hud.enemyBarObservation.state = state;
        const {result, inputs} = await runRecordedClimb({climb});
        assert.deepEqual(inputs.map(x => x[0]), ['forward']);
        assert.equal(result.status, 'stopped');
        assert.equal(result.climbReleases, 0);
    }
});

test('both landed frames must independently prove fresh measured clear ground; no forward resumes', async () => {
    for (const landingStates of [['unavailable', 'clear'], ['clear', 'ambiguous'], ['clear', 'threat']]) {
        const {result, inputs} = await runRecordedClimb({landingStates});
        assert.deepEqual(inputs.map(x => x[0]), ['forward', 'release']);
        assert.equal(result.status, 'stopped');
        assert.equal(result.groundRecovered, false);
    }
    for (const change of [o => {o.hud.enemyBarObservation.frameId--;},
        o => {o.hud.captureStamp.capturedAt = o.hud.enemyBarObservation.capturedAt = o.timestamp - 1001;},
        o => {o.hud.health.current--;}, o => {o.hud.climbing = true;}]) {
        const {result, inputs} = await runRecordedClimb({landingChange: change});
        assert.deepEqual(inputs.map(x => x[0]), ['forward', 'release']);
        assert.equal(result.groundRecovered, false);
    }
});

test('a hostile during inventory exit reports a protected zero-waypoint interruption',()=>{
    const fs=require('node:fs'),vm=require('node:vm'),context={};
    vm.createContext(context);
    vm.runInContext(fs.readFileSync('BetterGenshinImpact/User/JsScript/ActOnePilot/bgi.js','utf8'),context);
    const o={session:'s',frameId:15,hud:{enemyBars:[{width:37}],enemyBarObservation:{session:'s',frameId:15,state:'threat'}}};
    const entry=context.actOneExplorationEntryThreat(request,o);
    assert.equal(entry.reason,'Enemy observed during exploration');
    assert.equal(entry.nextWaypointIndex,0);
    assert.equal(entry.movements,0);
    o.hud.enemyBarObservation.frameId=14;
    assert.equal(context.actOneExplorationEntryThreat(request,o).reason,'Ground enemy scan did not establish clear ground');
    assert.equal(context.actOneExplorationEntryThreat({...request,requireMeasuredGround:false},o),null);
});

const katheryne = {map:'Teyvat',x:-913.51,y:2232.67};
const shortOfBooth = {map:'Teyvat',x:-913.171875,y:2234.4805}; // Last measured position in city-katheryne-01.
async function boothApproach({named=true,waypoints=[katheryne],start=shortOfBooth,reread,change=()=>{}}={}) {
    let now=8000, frameId=2;
    const moves=[];
    const plan={...request,waypoints,...(named?{talkTo:'Katheryne',expectedUid:'693306810'}:{})};
    function readWorld(point) {
        const o=frame(frameId++,now,point.y,'clear');
        o.map={...point,cameraAngle:mission.bearing(point,katheryne)};
        o.ocr=[{text:'UID: 693306810',x:1680,y:1050}];
        return o;
    }
    const first=readWorld(start);change(first);
    const api={now:()=>now,checkStop(){},sleep:async ms=>{now+=ms;},
        runActTwoNavigationWithPause:(_inventory,_observe,walk)=>walk(first),
        forward:async ms=>{moves.push(ms);now+=ms;},
        rotate:()=>assert.fail('unexpected turn'),keyPress:()=>assert.fail('navigation attempted interaction')};
    const result=await mission.runNavigation(plan,{hud:{}},api,async()=>{
        if(reread){
            assert.deepEqual(moves,[]);
            assert.equal(frameId,3);
            const fresh=readWorld(start);
            reread(fresh);
            return fresh;
        }
        assert.ok(moves.length===1,'extra movement after the close approach');
        return readWorld({...katheryne,y:katheryne.y+.54});
    });
    return {result,moves};
}
test('the 1.84-unit Katheryne shortfall still advances once, with a bounded final hold',async()=>{
    const {result,moves}=await boothApproach();
    assert.equal(result.status,'arrived');assert.equal(result.nextWaypointIndex,1);
    assert.equal(moves.length,1);assert.ok(moves[0]>=175&&moves[0]<=190);
    for(const setup of [{start:{...katheryne,y:katheryne.y+.74}},{named:false},{waypoints:[katheryne,shortOfBooth]}]){
        const arrival=await boothApproach(setup);
        assert.equal(arrival.result.status,'arrived');assert.deepEqual(arrival.moves,[]);
    }
});
test('only the exact selected name ends the final approach early; navigation never presses F',async()=>{
    function prompt(o,name,dy=0){
        o.hud.interact=true;
        o.ocr.push({text:'F',x:1110,y:505,height:30},{text:name,x:1270,y:505+dy,height:30});
    }
    const aligned=await boothApproach({change:o=>prompt(o,'Katheryne')});
    assert.equal(aligned.result.status,'arrived');assert.deepEqual(aligned.moves,[]);
    for(const change of [o=>prompt(o,'Cyrus'),o=>prompt(o,'Katheryne',51)]){
        const {moves}=await boothApproach({change});assert.equal(moves.length,1);
    }
    for(const change of [o=>{prompt(o,'Katheryne');o.ocr[0].text='UID: 123456789';},
        o=>{prompt(o,'Katheryne');o.hud.enemyBarObservation.state='threat';}]){
        const {result,moves}=await boothApproach({change});assert.equal(result.status,'stopped');assert.deepEqual(moves,[]);
    }
});
test('at the named NPC, reread an ambiguous double OCR result while stationary',async()=>{
    function scene(atGuild){
        atGuild.hud.interact=true;
        atGuild.ocr.push({text:'F',x:1096,y:520,height:30},{text:'Katheryne',x:1211,y:517,height:30});
    }
    function duplicate(o){
        scene(o);
        const digits=o.ocr[0].text.match(/\d+/)[0];
        Object.assign(o.ocr[0],{x:1681+1/3,y:1053,width:179,height:12});
        o.ocr.push({text:digits,x:1728,y:1046,width:138,height:34});
    }

    const arrival=await boothApproach({change:duplicate,reread:scene});
    assert.equal(arrival.result.status,'arrived');
    assert.deepEqual(arrival.result.namedAccountRefresh,[2,3]);
    assert.deepEqual(arrival.moves,[]);
    for(const unresolved of [duplicate,
        o=>{scene(o);o.session='other';},o=>{scene(o);o.map.x+=1;},
        o=>{scene(o);o.hud.enemyBarObservation.state='threat';},
        o=>{scene(o);o.ocr[0].text+='0';},o=>{scene(o);o.hud.captureStamp.capturedAt-=200;},()=>{}]){
        const {result,moves}=await boothApproach({change:duplicate,reread:unresolved});
        assert.equal(result.status,'stopped');
        assert.deepEqual(result.namedAccountRefresh,[2,3]);
        assert.deepEqual(moves,[]);
    }

    // Disagreeing reads cannot start this recovery.
    const bad=await boothApproach({change:o=>{duplicate(o);o.ocr[0].text+='0';}});
    assert.equal(bad.result.status,'stopped');
    assert.deepEqual(bad.moves,[]);
});
test('named navigation requires an exact NPC and UID, and ordinary navigation keeps its existing schema',()=>{
    const validate=r=>engine.validate(r,request.session,request.expectedFrameId,{},request.createdAt);
    const named={...request,talkTo:'Katheryne',expectedUid:'693306810'};
    assert.equal(validate(named),null);assert.equal(validate(request),null);
    for(const change of [{expectedUid:null},{talkTo:' '},{mission:'observe'}])assert.ok(validate({...named,...change}));
});

// The prompts Kaeya passed on the way to the hut and at the bottom of its stairs.
const maskPrompt = [{"text":"F","x":1096,"y":520,"width":45,"height":37},{"text":"Damaged Mask","x":1212,"y":522,"width":229,"height":35}];
const cookPrompt = [{"text":"F","x":1094,"y":518,"width":61,"height":41},{"text":"Cook","x":1214,"y":520,"width":85,"height":37}];
const lootUid = '000000001';
const lootWalk = {...request, collectLoot: true, expectedUid: lootUid};

async function visitLoot({plan = lootWalk, prompts = maskPrompt, reward, prior, state = 'clear'} = {}) {
    let id = 1;
    const feed = item => item ? [{text: item, x: 140, y: 510, width: 200, height: 35}] : [];
    function view(now, obtained) {
        const o = frame(++id, now, target.y, state);
        o.hud.interact = true;
        o.ocr = [{text: lootUid, x: 1700, y: 1050}, ...prompts, ...feed(obtained)];
        return o;
    }
    const presses = [];
    const {result} = await run(view(8000, prior), now => view(now, reward), {
        keyPress(key, source, guard) {
            guard();
            presses.push([key, source.frameId]);
            assert.equal(presses.length, 1);
        },
    }, plan);
    return {result, presses};
}

test('continues the walk after Genshin confirms a pickup', async () => {
    const reward = 'Damaged Mask × 1';
    const {result, presses} = await visitLoot({reward});
    assert.equal(result.status, 'arrived');
    assert.deepEqual(presses, [['VK_F', 2]]);
    assert.deepEqual(result.pickups, [{name:'Damaged Mask', x:target.x, y:target.y, selected:2, reward, received:3}]);
});

test('leaves an unconfirmed pickup in the record without repeating it', async () => {
    const {result, presses} = await visitLoot({reward:'Mora × 16'});
    assert.equal(presses.length, 1);
    assert.equal(result.pickups[0].received, undefined);
});

test('skips the pot, ambiguous prompts, existing rewards and unsafe pickups', async () => {
    for (const options of [
        {plan:request}, {prompts:cookPrompt}, {prompts:[...maskPrompt, cookPrompt[1]]},
        {prior:'Damaged Mask × 1'}, {state:'threat'}, {plan:{...lootWalk, expectedUid:'000000002'}},
    ]) assert.deepEqual((await visitLoot(options)).presses, []);
});

test('only an explicit, account-bound exploration walk can collect', () => {
    const validate = value => engine.validate(value, request.session, 1, {}, 8000);
    assert.equal(validate(lootWalk), null);
    assert.equal(validate({...lootWalk, groundHandoff:'world'}), null);
    for (const change of [
        {collectLoot:'yes'}, {expectedUid:undefined}, {requireMeasuredGround:undefined},
        {talkTo:'Katheryne'}, {objective:'Talk to Amber'}, {mission:'questStep'},
    ]) assert.notEqual(validate({...lootWalk, ...change}), null);
});

test('records the Adventure EXP from the chest', async () => {
    const prompts = [maskPrompt[0], {...maskPrompt[1], text:'Exquisite Chest'}];
    const {result} = await visitLoot({prompts, reward:'Adventure EXP +20'});
    assert.equal(result.pickups[0].reward, 'Adventure EXP +20');
});

test('recognizes a late Adventure EXP banner on the last step to the chest', async () => {
    const banner = {"text":"Adventure EXP +275","x":834,"y":155,"width":257,"height":29};
    const label = {...maskPrompt[1], text:'Exquisite Chest'};
    function see(id,now,distance,prompt,reward) {
        const o = frame(id, now, target.y - distance, 'clear');
        o.ocr.push({text:lootUid, x:1700, y:1050});
        if (prompt) {
            o.hud.interact = true;
            o.ocr.push(maskPrompt[0], label);
        }
        if (reward) o.ocr.push(reward);
        return o;
    }

    // Kaeya is still a few steps short of the waypoint. The prompt
    // appears first, then the lid opens, then the reward arrives.
    for (const row of [banner, {...banner, x:620}, {...banner, text:'Adventure EXP +0'}]) {
        const images = [[3,true], [3,false], [1,false,row]];
        let presses = 0, id = 2;
        const {result,moves} = await run(see(2,8000,4),
            now => see(++id, now, ...images.shift()), {
                keyPress(key,source,guard) {
                    guard();
                    assert.equal(key,'VK_F');
                    assert.equal(source.frameId,3);
                    presses++;
                }
            }, lootWalk);
        assert.equal(result.status,'arrived');
        assert.equal(presses,1);
        assert.equal(moves.length,2);
        assert.equal(images.length,0);
        assert.equal(result.pickups[0].received,row === banner ? 5 : undefined);
    }
});

test('restore the horizon as Kaeya steps off the bridge', async () => {
    const end = {"map":"Teyvat","x":-1052.1,"y":2171.9};
    const road = {"map":"Teyvat","x":-1069,"y":2161.5};
    for (const mode of ['outbound','inbound','nextLeg','displaced','hurt']) {
        const waypoints = mode === 'inbound' ? [road,end] : [end,road];
        const plan = {...request, groundHandoff:'world', waypoints:mode === 'nextLeg' ? [road] : waypoints, expectedUid:lootUid};
        let steps = 0, resets = 0, id = 1;
        function view(now) {
            const o = frame(++id,now,0,'clear');
            o.map = {...waypoints[steps >= 2 ? 1 : 0], cameraAngle:mission.bearing(...waypoints)};
            if (steps === 1) {
                o.map.x += (waypoints[1].x - o.map.x) * .2;
                o.map.y += (waypoints[1].y - o.map.y) * .2;
            }
            o.ocr.push({text:lootUid, x:1700, y:1050});
            if (resets && mode === 'displaced') o.map.y += 8;
            if (resets && mode === 'hurt') o.hud.health.current -= 100;
            return o;
        }

        const {result} = await run(view(8000),view,{
            resetCamera(o,guard,where) {
                assert.ok(o.map.x < end.x);
                assert.equal(where,'bridge');
                assert.equal(steps,1);
                guard();
                resets++;
            },
            forward() { steps++; },
        },plan);

        assert.equal(resets,mode === 'inbound' ? 0 : 1);
        const ok = !['hurt','displaced'].includes(mode);
        assert.equal(steps,ok ? 2 : 1);
        assert.equal(result.status,ok ? 'arrived' : 'stopped');
    }
});

test('take the first step on a walk as long as the pilot supports', async () => {
    const plan = {...request, groundHandoff:'world', expectedUid:'000000001',
        deadlineMs:engine.continuousWalkLimitMs};
    function see(id,now,distance) {
        const o = frame(id,now,target.y-distance,'clear');
        o.ocr.push({text:plan.expectedUid, x:1700, y:1050});
        return o;
    }
    const submit = r => run(see(2,8000,10), now => see(3,now,0), {}, r);
    assert.equal(engine.validate(plan,plan.session,1,{},8000),null);
    const {result,moves} = await submit(plan);
    assert.equal(result.status,'arrived');
    assert.equal(moves.length,1);

    for (const invalid of [{...plan, deadlineMs:plan.deadlineMs+1}, {...plan, groundHandoff:undefined}]) {
        const refused = await submit(invalid);
        assert.equal(refused.result.status,'stopped');
        assert.deepEqual(refused.moves,[]);
    }
});

test('read the selected item from the stack that fell out of the hut chest', async () => {
    const stack = [
        {"text":"F","x":1093,"y":445,"width":50,"height":42},
        {"text":"Teachings of","x":1221,"y":439,"width":168,"height":29},
        {"text":"5","x":1192,"y":463,"width":11,"height":12},
        {"text":"Freedom","x":1215,"y":462,"width":125,"height":36},
        {"text":"Adventurer's Tail","x":1220,"y":508,"width":227,"height":29},
        {"text":"Feather","x":1217,"y":536,"width":107,"height":35},
        {"text":"Adventurer's","x":1217,"y":580,"width":177,"height":31},
        {"text":"Experience","x":1220,"y":615,"width":147,"height":23},
    ];

    for (const [y,name] of [
        [445, 'Teachings of Freedom'],
        [520, "Adventurer's Tail Feather"],
        [590, "Adventurer's Experience"]
    ]) {
        stack[0].y = y;
        const reward = name + ' × 1';
        const {result, presses} = await visitLoot({prompts:stack, reward});
        assert.equal(presses.length,1);
        assert.equal(result.pickups[0].name, name);
        assert.equal(result.pickups[0].reward, reward);
    }

    // Don't guess when the key appears between items, or when
    // part of the selected label is illegible.
    stack[0].y = 482;
    assert.deepEqual((await visitLoot({prompts:stack})).presses,[]);
    stack[0].y = 445;
    stack[1].text = 'Teaching';
    assert.deepEqual((await visitLoot({prompts:stack})).presses,[]);
});

test('recognizes the EXP books when the stack count touches the name', async () => {
    const prompts = [
        {"text":"Adventurer's","x":1217,"y":472,"width":175,"height":32},
        {"text":"F","x":1096,"y":484,"width":45,"height":37},
        {"text":"2Experience","x":1189,"y":500,"width":181,"height":38},
        {"text":"Teachings of","x":1215,"y":540,"width":173,"height":41},
        {"text":"Freedom","x":1217,"y":572,"width":123,"height":35},
    ];
    for (const text of ['2 Experience','2Experience']) {
        prompts[2].text = text;
        const reward = "Adventurer's Experience × 2";
        const {result} = await visitLoot({prompts, reward});
        assert.equal(result.pickups[0].reward, reward);
    }
    prompts[2].text = '20 Mora';
    assert.deepEqual((await visitLoot({prompts})).presses,[]);
    Object.assign(prompts[2], {text:'2Experience', x:1220});
    assert.deepEqual((await visitLoot({prompts})).presses,[]);
});

test('walk out from under the guild awning if the camera stays still after a turn', async () => {
    const uid = '000000001';
    const road = {"map":"Teyvat","x":-920,"y":2237};
    const plan = {...request, expectedUid:uid, groundHandoff:'world', waypoints:[road]};
    const counter = {"x":-914.3046875,"y":2232.767578125,"map":"Teyvat","cameraAngle":204.99998474121094};
    const prompts = [{"text":"Katheryne","x":1211,"y":518,"width":165,"height":43},{"text":"F","x":1107.3333333333333,"y":525,"width":22,"height":25.666666666666668}];
    let id, pos, state, atDesk;
    function see(now) {
        const f = frame(++id,now,pos.y,state);
        Object.assign(f.map,pos);
        f.ocr.push({text:uid,x:1700,y:1050});
        if (atDesk) f.ocr.push(...prompts);
        f.hud.interact = atDesk;
        return f;
    }
    async function walk({move, scan='clear', after='clear'} = {}) {
        id = 1; pos = counter; state = scan; atDesk = true;
        let steps = [], turns = 0;
        const {result} = await run(see(8000), see, {
            stepSideways(view,side,ms,guard) {
                guard();
                assert.deepEqual([steps.length,side,ms],[0,'right',400]);
                steps.push(view.frameId);
                if (move) {
                    atDesk = false;
                    pos = {x:-915,y:2234.25,cameraAngle:223};
                }
                state = after;
            },
            rotate(dx,guard) {
                guard();
                if (++turns === 1) return; // Camera pressed against the booth.
                assert.deepEqual(steps,[3]);
                pos.cameraAngle = mission.bearing(pos,road);
            },
            forward() { Object.assign(pos,road); }
        }, plan);
        return [result.status,...steps];
    }
    assert.deepEqual(await walk({move:true}), ['arrived',3]);
    assert.deepEqual(await walk(), ['stopped',3]);
    assert.deepEqual(await walk({scan:'threat'}), ['stopped']);
    assert.deepEqual(await walk({move:true,after:'threat'}), ['stopped',3]);
});


test('Amber can try to burn thorns when the route reaches her vantage point', async () => {
    const ledge = {map:'Teyvat', x:-1121.26, y:2047.11};
    let id = 2;
    function see(place, now) {
        const o = frame(++id, now, place.y, 'clear');
        Object.assign(o.map, place);
        o.ocr.push({text:lootUid, x:1700, y:1050});
        return o;
    }

    // Kaeya made it up this rock with one long step (then kept going
    // with another). When he slowed to 142 ms taps he couldn't get up it.
    const foot = {map:'Teyvat', x:-1128.42, y:2048};
    foot.cameraAngle = mission.bearing(foot,ledge);
    const top = {...foot, x:-1125.86, y:2047.59};
    let pos = top, from;
    const climb = await run(see(foot,8000),now => see(pos,now),{
        gpuAdviserUid:lootUid, setGpuAdviserWaypoint(){}, gpuAdviserStopped(){},
        gpuAdvisedForwardMs:()=>291,
        async burnThorns(view, observe) {
            from = view.map.x;
            pos = ledge;
            return {shot:{}, view:await observe(), inputMs:0};
        }
    }, {...lootWalk,burnThorns:true,deadlineMs:45000,waypoints:[ledge]});
    assert.equal(climb.result.status,'arrived',climb.result.reason);
    assert.equal(climb.moves[0],800);
    assert.equal(from,top.x);

    for (const [place, burnThorns, expected] of [
        [ledge, undefined, 0], [target, true, 0], [ledge, true, 1]
    ]) {
        let shots = 0;
        const plan = {...lootWalk, waypoints:[place], deadlineMs:45000};
        if (burnThorns) plan.burnThorns = true;
        assert.equal(engine.validate(plan, request.session, 1, {}, 8000),null);

        const {result} = await run(see(place,8000),now => see(place,now),{
            async burnThorns(start, observe, deadline, rightAccount, roadClear) {
                shots++;
                assert.equal(rightAccount(start), true);
                assert.equal(roadClear(start), true);
                assert.ok(deadline < 8000 + plan.deadlineMs);
                return {shot:{released:start.frameId}, view:await observe(), inputMs:60};
            },
        }, plan);

        assert.equal(result.status,'arrived',result.reason);
        assert.equal(shots,expected);
    }
});

test('walk toward the chest once the mountain is out of view', async () => {
    const sunset = {
        target: {map: 'Teyvat', x: -1163.5, y: 2055.1},
        x: -1170.535, y: 2055.854, yaw: 172.5,
        first: [[1421, 125.5, 26, 15, .023], [1460.5, 134.5, 37, 3, .347]],
        second: [[1420.5, 127.5, 33, 17, .063], [1463, 135, 42, 4, .398], [1395, 117, 10, 4, .556]]
    };
    const pass = await walkAtSunset(sunset);
    assert.equal(pass.pitches.length, 1);
    assert.ok(pass.keys[1] > pass.pitches[0]);
    assert.equal(pass.result.status, 'arrived');

    // Through the same walk at dusk the ridge glowed red across ~200 px.
    const dusk = await walkAtSunset({
        ...sunset,
        second: [[1436, 126, 96, 22, .10], [1356, 124, 25, 8, .29],
                 [1315, 133, 22, 4, .18], [1514, 124, 9, 4, .17]]
    });
    assert.equal(dusk.result.status, 'arrived');
    assert.equal(dusk.pitches.length, 1);

    const clear = await walkAtSunset(sunset, {clear: true});
    assert.equal(clear.result.status, 'arrived');
    assert.deepEqual(clear.pitches, []);

    for (const view of [2, 3, 4]) {
        const warning = await walkAtSunset(sunset, {
            change(f, i) {
                if (i === view) f.hud.hostileDirectionArrow = true;
            }
        });
        assert.equal(warning.pitches.length, Number(view > 2));
        assert.equal(warning.keys.length, 1);
    }
});

test('use the sunset to choose a better camera angle', async () => {
    const meadow = {
        target: {map: 'Teyvat', x: -1220.5, y: 2065.5},
        x: -1223.463, y: 2065.441, yaw: 181,
        first: [[1032, 263.5, 4, 3, .5]],
        second: [[1018.5, 264, 7, 4, .36], [1006, 261, 16, 4, .1]]
    };

    function seeSunset(f) {
        if (f.hud.enemyBarObservation.state === 'ambiguous')
            f.hud.enemyBarDiagnostic.sunset = {...f.hud.captureStamp, horizon: 266};
    }

    const walk = await walkAtSunset(meadow, {change: seeSunset});
    assert.equal(walk.result.status, 'arrived');
    assert.equal(walk.pitches.length, 1);
    assert.ok(walk.keys[1] > walk.pitches[0]);

    for (const fault of [
        h => delete h.enemyBarDiagnostic.sunset,
        h => h.enemyBarDiagnostic.sunset.capturedAt--,
        h => h.hostileDirectionArrow = true,
        h => h.hillCameraWarning = true
    ]) {
        const stop = await walkAtSunset(meadow, {
            change(f, i) {
                seeSunset(f);
                if (i === 2) fault(f.hud);
            }
        });
        assert.deepEqual(stop.pitches, []);
        assert.equal(stop.keys.length, 1);
    }

    const threat = await walkAtSunset(meadow, {
        change(f, i) {
            seeSunset(f);
            if (i === 4) f.hud.hostileDirectionArrow = true;
        }
    });
    assert.equal(threat.pitches.length, 1);
    assert.equal(threat.keys.length, 1);
});


test('Katheryne’s embroidered banner accounts for every red fragment', () => {
    const fs = require('node:fs'), vm = require('node:vm'), game = {};
    const path = require.resolve('../../BetterGenshinImpact/User/JsScript/ActOnePilot/bgi.js');
    vm.runInNewContext(fs.readFileSync(path,'utf8'),game);
    const rows = [{text:'Katheryne',x:1212,y:517}];
    const pose = {x:-914.26,y:2232.97,map:'Teyvat'};
    const parts = [
        [422,506,14,8,0.19],
        [395.5,510,7,6,0.25],
        [376,524,4,4,0.11],
        [373,533.5,4,3,0.58],
        [415.5,518.5,5,3,0],
        [409.5,515.5,5,3,0],
        [416.5,508.5,3,3,0]
    ].map(([x,y,width,height,rectangularity]) => ({x,y,width,height,rectangularity}));
    const hem = {x:432,y:542,slope:-.10,count:5308}, stitch = {x:409,y:508,slope:-.23,count:634};
    const reads = [];
    const scan = (...roi) => {
        reads.push(roi);
        return {hem, stitch};
    };
    const check = (read = scan, extra = []) =>
        game.actOneIdentifyGuildBanner(pose,rows,parts.concat(extra),read);

    assert.equal(check()?.hem,hem);
    assert.equal(check(() => null),null);
    for (const change of [{count:11}, {slope:.17}, {y:544}])
        assert.equal(check(() => ({hem, stitch:{...stitch,...change}})),null);

    // Don't misidentify a bar over the banner, or throw
    // away a little red warning elsewhere on the screen.
    for (const edit of [{rectangularity:.92},{x:1400}])
        assert.equal(check(scan,{...parts[0],...edit}),null);

    rows.push(rows[0]);
    assert.equal(check(),null);
    rows.pop();
    pose.x += 60;
    assert.equal(check(),null);
    // Just one crop in the ambiguous view. Nothing on the road.
    assert.deepEqual(reads,[[371,502,58,33]]);
});
