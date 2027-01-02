const test = require('node:test');
const assert = require('node:assert/strict');
const acquisition = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/act-two-combat-acquisition.js');
const bgi = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/bgi.js');
const native = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/act-two-native-combat.js');
const {req, poses} = require('./fixtures/east-road-shield.json');

// Recover the two views in which the alert touched the health bar. The view
// after tilting up is synthetic, so this test does not estimate mouse travel.
function scene(p) {
    const {frameId, capturedAt, timestamp, account, map, health, selected, raw} = structuredClone(p);
    const source = {session: req.session, frameId, capturedAt};
    const fieldCandidates = raw.map(bar => bar.width > 80 ? selected.bar : bar);
    return {session: req.session, frameId, timestamp, map, ocr: [account], hud: {
        health, world: true, groundControls: true, objectives: [], enemyBars: [selected.bar],
        captureStamp: {source: 'game-capture-start', ...source},
        enemyBarDiagnostic: {fieldCandidates, selectedTarget: selected},
        enemyBarObservation: {version: 1, kind: 'normal-ground-enemy-observation-v1', state: 'threat',
            candidateCount: fieldCandidates.length, acceptedCount: 1, ...source}
    }};
}

function fight() {
    const [first, before, after] = [poses[1], poses[2], poses[2]].map(scene);
    after.frameId++;
    after.timestamp += 450;
    for (const stamp of [after.hud.captureStamp, after.hud.enemyBarObservation]) {
        stamp.frameId = after.frameId;
        stamp.capturedAt += 450;
    }
    after.hud.enemyBars[0].y += 150;
    delete after.hud.enemyBarDiagnostic.selectedTarget;

    const request = {...req};
    let head = first;
    const frames = [before, after], inputs = [];
    const api = {
        original: () => true,
        now: () => head.timestamp,
        observe: async () => {
            assert.ok(frames.length);
            head = frames.shift();
            return head;
        },
        checkStop: () => {},
        raiseCamera: async o => inputs.push(o.frameId)
    };
    const run = () => native.centerEastRoadTarget(first, request, api);
    return {first, before, after, request, inputs, api, frames, run};
}

test('the enemy is too high to strike, then Kaeya sees it after one tilt', async () => {
    const {first, before, after, request, api, inputs, frames, run} = fight();
    assert.equal(native.worldEntry(first, request, api.now(), api.original), false);
    assert.equal(await run(), after);
    assert.deepEqual(inputs, [before.frameId]);
    assert.deepEqual(frames, []);
});

const uncertain = {
    'missing arrow': o => delete o.hud.enemyBarDiagnostic.selectedTarget,
    'arrow over another enemy': o => o.hud.enemyBarDiagnostic.selectedTarget.arrow.x += 60,
    'a second target': o => o.hud.enemyBars.push(o.hud.enemyBars[0]),
    'conflicting account': o => o.ocr.push({...o.ocr[0], text: '700000009'}),
    'different game session': o => o.session = 'other',
    'stale capture': o => o.hud.captureStamp.capturedAt -= 2010,
    'old position': o => o.mapPositionInherited = true,
    'outside the surveyed area': o => o.map.x += 30,
    'low health': o => o.hud.health.current = 2000,
    'interact prompt': o => o.hud.interact = true
};

for (const [what, change] of Object.entries(uncertain)) {
    test('no extra capture or input for ' + what, async () => {
        const {first, frames, run, inputs} = fight();
        change(first);
        assert.equal(await run(), null);
        assert.equal(frames.length, 2);
        assert.equal(inputs.length, 0);
    });
}

for (const [what, change] of Object.entries({
    ...uncertain,
    'player moved': o => o.map.y += 1.2,
    'camera turned': o => o.map.cameraAngle -= 10,
    'Kaeya took damage': o => o.hud.health.current--,
    'a repeated frame': o => o.frameId--
})) {
    test('halt before turning if the second view shows ' + what, async () => {
        const {before, run, inputs} = fight();
        change(before);
        await assert.rejects(run(), /moved while lining up/);
        assert.equal(inputs.length, 0);
    });
}

test('a tilt on its own does not prove that Kaeya can fight', async () => {
    const {after, run, inputs} = fight();
    after.hud.enemyBars[0].y = 159;
    await assert.rejects(run(), /after raising the camera/);
    assert.equal(inputs.length, 1);
});

test('stop and deadline each prevent the extra look', async () => {
    const {api, run, inputs, frames} = fight();
    api.checkStop = () => { throw Error('stop'); };
    await assert.rejects(run(), /stop/);
    assert.equal(frames.length, 2);
    assert.equal(inputs.length, 0);

    const next = fight();
    next.request.deadlineMs = next.api.now() - req.createdAt + 2400;
    assert.equal(await next.run(), null);
    assert.equal(next.frames.length, 2);
    assert.equal(next.inputs.length, 0);
});

// Feed the last recorded turn's pose and a following centered view through
// the real fight. The second image represents success, not a physics model.
async function aimAt(x, {east = true, stuck = false, count = 1} = {}) {
    const first = scene(poses[2]);
    if (!east) first.map.x += 20;
    const bar = {...first.hud.enemyBars[0], x, y: 354, width: 85, height: 8};
    first.hud.enemyBars = Array.from({length: count}, () => ({...bar}));
    const turns = [];
    let frameId = first.frameId;
    function approach() {
        return native.approachFieldTarget(first, {
            pack: true, encounterDeadline: 35000, now: () => first.timestamp,
            eligible: () => true, checkStop: () => {}, sleep: async () => {},
            cameraDelta: acquisition.cameraDelta,
            turn: async dx => turns.push(dx),
            forward: async () => assert.fail('An in-range target required a forward step'),
            observe: async () => ({...first, frameId: ++frameId,
                hud: {...first.hud, enemyBars: [{...bar, x: stuck ? x : 960}]}})
        });
    }
    if (stuck) await assert.rejects(approach(), /outside the central view/);
    else await approach();
    return turns;
}

test('turns far enough to center the close enemy on either side', async () => {
    assert.deepEqual(await aimAt(1211.5), [200]);
    assert.deepEqual(await aimAt(708.5), [-200]);
});

test('keeps Kaeya’s centering tolerance and turn limit', async () => {
    assert.deepEqual(await aimAt(1140), []);
    assert.deepEqual(await aimAt(1274, {stuck: true}), [200, 200, 200, 200]);
});

test('keeps the usual turn for more distant locations or extra enemies', async () => {
    assert.deepEqual(await aimAt(1211.5, {east: false}), [113]);
    assert.deepEqual(await aimAt(1211.5, {count: 2}), [113]);
});

// After the shield kill, Kaeya faced 145 degrees and the indicator was at
// (508, 697.5). The original 18-degree turn left it at (472, 612).
// Simulate a warning from a specified bearing so both pan directions and
// north wraparound exercise the same camera search.
function search({facing = 145, heading = 23, change = () => {}} = {}) {
    const initial = scene(poses[1]);
    initial.hud.health.current = 3981;
    const turns = [], before = initial.timestamp;
    const request = {...req, createdAt: before - 100};
    let view = initial, time = before;
    const wrap = a => (a + 540) % 360 - 180;
    function reproject(o, yaw) {
        o.map.cameraAngle = (yaw + 360) % 360;
        const relative = wrap(heading - yaw);
        if (Math.abs(relative) < 25) {
            delete o.hud.hostileDirectionArrow;
            o.hud.enemyBars = [{x: 960, y: 490}];
        } else {
            const radians = relative * Math.PI / 180;
            o.hud.enemyBars = [];
            o.hud.hostileDirectionArrow = {side: relative < 0 ? 'left' : 'right',
                x: 960 + 512 * Math.sin(radians), y: 540 - 288 * Math.cos(radians)};
        }
    }
    reproject(initial, facing);
    const source = structuredClone(initial);
    source.frameId--;
    source.timestamp -= 200;
    source.hud.captureStamp.frameId--;
    source.hud.captureStamp.capturedAt -= 200;
    const api = {
        inSurveyedCamp: native.inSurveyedCamp,
        checkStop: () => {}, ready: () => {}, now: () => time,
        direction: o => o.hud.hostileDirectionArrow?.side,
        original: rows => rows[0].text === poses[1].account.text,
        isCurrent: o => bgi.sameLiveCapture(o, view, request.session),
        turn: async (o, dx) => {
            assert.deepEqual(o, view);
            assert.notEqual(o, view);
            turns.push(dx);
            view = structuredClone(o);
            reproject(view, view.map.cameraAngle + dx / 10);
            time += 620;
            view.frameId++;
            view.timestamp = time;
            view.hud.captureStamp.frameId = view.frameId;
            view.hud.captureStamp.capturedAt = time - 200;
            change(view, turns);
        },
        observe: async () => structuredClone(view)
    };
    const run = () => bgi.faceCampEnemy(source, structuredClone(initial), request, api);
    return {source, initial, api, request, turns, run};
}

for (const [facing, heading, pans] of [
    [145, 23, [-600, -600]],
    [0, 110, [600, 500]],
    [359, 26, [270]],
    [0, 179, [600, 600, 590]]
]) {
    test(`finds the enemy at ${heading} degrees from ${facing} degrees`, async () => {
        const {run, turns} = search({facing, heading});
        assert.equal((await run()).viewChanged, true);
        assert.deepEqual(turns, pans);
    });
}

for (const [what, change] of Object.entries({
    'health loss': o => o.hud.health.current--,
    'a different avatar': o => o.hud.health.max++,
    'player movement': o => o.map.x += 2,
    'a lost pan': o => o.map.cameraAngle += 40,
    'wrong account': o => o.ocr[0].text = 'UID 700000005',
    'an old image': o => o.hud.captureStamp.capturedAt -= 2000,
    'an interact prompt': o => o.hud.interact = true,
    'a visible enemy': o => o.hud.enemyBars.push({x: 1540}),
    'a lost marker': o => delete o.hud.hostileDirectionArrow,
    'a reversed marker': o => o.hud.hostileDirectionArrow.side = 'right'
})) {
    test('ends this search after ' + what, async () => {
        const {run, turns} = search({change});
        await run();
        assert.deepEqual(turns, [-600]);
    });
}

test('won’t start another pan on a stop, a replaced view, or an expired request', async () => {
    const {api, run, request, turns} = search();
    api.checkStop = () => { throw Error('stop'); };
    await assert.rejects(run(), /stop/);
    api.checkStop = () => {};
    api.isCurrent = () => false;
    await run();
    api.isCurrent = () => true;
    request.deadlineMs = 100;
    await run();
    assert.deepEqual(turns, []);
});

test('other locations keep their existing search', async () => {
    const {source, run, turns} = search();
    source.map.y -= 18;
    assert.equal(await run(), null);
    assert.deepEqual(turns, []);
});

test('the live and mission copies must describe one camera capture', () => {
    const live = scene(poses[2]);
    for (const change of [
        o => o.timestamp++,
        o => o.frameId++,
        o => o.session = 'another session',
        o => o.hud.captureStamp.capturedAt++,
        o => o.hud.captureStamp.frameId--,
        o => o.hud.captureStamp.session = 'other',
        o => o.hud.captureStamp.source = 'file',
        o => delete o.hud.captureStamp
    ]) {
        const copy = structuredClone(live);
        assert.equal(bgi.sameLiveCapture(copy, live, req.session), true);
        change(copy);
        assert.equal(bgi.sameLiveCapture(copy, live, req.session), false);
    }
});

test('Kaeya can fight along the verge to the torch', () => {
    for (const [x, y] of [[-1286, 2099.6], [-1299.4, 2105.7], [-1307, 2097.3], [-1313, 2096]]) {
        assert.ok(native.inEastRoadCamp({x, y}), `on the path at ${x}, ${y}`);
    }
    for (const p of [{x: -1307, y: 2103}, {x: -1319.1, y: 2096},
        {x: -1278.9, y: 2098}, {x: NaN, y: 2098}, {x: '-1313', y: 2096}, null]) {
        assert.equal(native.inEastRoadCamp(p), false, JSON.stringify(p));
    }
});

// Recorded yaw and warning positions across a real -600 count pan at
// the torch. The projected bearing of the same Hilichurl shifted by
// almost 15 degrees as Kaeya turned the 3-D camera in place.
test('the warning should move toward the front as Kaeya turns to face it', async () => {
    for (const [marker, expected] of [
        [{side: 'left', x: 481, y: 391}, 2],
        [{side: 'left', x: 470, y: 605}, 1],
        [{side: 'right', x: 1459, y: 446}, 1],
    ]) {
        const kind = 'single-hostile-direction-arrow';
        const {source, initial, turns, run} = search({facing: 125, heading: 21,
            change(view, pans) {
                if (!pans.length) return;
                view.map.cameraAngle = pans.length === 1 ? 67 : 9;
                view.hud.hostileDirectionArrow = pans.length === 1 ? {kind, ...marker} : null;
            }
        });
        for (const o of [source, initial]) {
            o.hud.hostileDirectionArrow = {kind, side: 'left', x: 471.5, y: 610};
        }
        await run();
        assert.equal(turns.length, expected, JSON.stringify(marker));
    }
});

test('Kaeya reaches the archer when his last step registers', async () => {
    const first = scene(poses[2]);
    first.frameId = 34;
    Object.assign(first.map, {x: -1314.25, y: 2093.96, cameraAngle: 32.5});
    first.hud.enemyBars = [{x: 859.5, y: 449.5, width: 97, height: 7, rectangularity: 0.9809}];
    const last = structuredClone(first);
    last.frameId = 35;
    last.timestamp += 228;
    last.hud.captureStamp.capturedAt += 228;
    last.hud.enemyBars = [{x: 861.5, y: 454, width: 99, height: 8, rectangularity: 0.95627}];

    async function finish(after, start = first, expectReads = 1) {
        let reads = 0;
        try {
            return await native.approachFieldTarget(start, {
                approachBudget: {turns: 2, steps: 8},
                pack: true, encounterDeadline: 35000, now: () => last.timestamp,
                eligible: () => true, checkStop: () => {},
                cameraDelta: acquisition.cameraDelta,
                forward: () => assert.fail('ninth step'),
                turn: () => assert.fail('already centered'),
                observe: async () => {
                    assert.ok(++reads <= expectReads, 'asked for more observations');
                    return after;
                }
            });
        } finally {
            assert.equal(reads, expectReads);
        }
    }

    assert.equal(await finish(last), last);
    const stillShort = structuredClone(last);
    stillShort.hud.enemyBars[0].height = 7;
    await assert.rejects(finish(stillShort), /outside measured attack range/);
    const fartherBack = structuredClone(first);
    fartherBack.hud.enemyBars[0].width = 70;
    await assert.rejects(finish(last, fartherBack, 0), /outside measured attack range/);

    for (const change of [
        o => o.session = 'other',
        o => o.frameId = first.frameId,
        o => o.hud.captureStamp.capturedAt -= 228,
        o => o.hud.enemyBars[0].x += 30,
        o => o.hud.enemyBars.push(first.hud.enemyBars[0]),
        o => o.hud.enemyBars.pop(),
        o => o.map.y += 4,
        o => o.map.cameraAngle += 12
    ]) {
        const changed = structuredClone(last);
        change(changed);
        await assert.rejects(finish(changed), /Lost sight of the nearby enemy/);
    }
});

test('Kaeya uses the last pan to line up his next one', async () => {
    // Fire archer behind the palisade, before and after Kaeya turned left.
    function archer(n, pose, bar) {
        const view = scene(poses[2]);
        view.frameId = view.hud.captureStamp.frameId = n;
        view.timestamp += 476 * (n - 89);
        view.hud.captureStamp.capturedAt += 476 * (n - 89);
        Object.assign(view.map, pose);
        view.hud.enemyBars = [bar];
        return view;
    }
    const before = archer(89, {x: -1359.715, y: 1996.376, cameraAngle: 60.5},
        {x: 619.5, y: 431, width: 65, height: 4, rectangularity: 0.98958});
    const after = archer(90, {x: -1359.719, y: 1996.374, cameraAngle: 48},
        {x: 772.5, y: 424, width: 63, height: 4, rectangularity: 0.98387});

    async function turn(change, mirror = false) {
        const left = structuredClone(before), right = structuredClone(after), pans = [];
        if (mirror) {
            for (const view of [left, right]) {
                view.map.cameraAngle = 360 - view.map.cameraAngle;
                view.hud.enemyBars[0].x = 1920 - view.hud.enemyBars[0].x;
            }
        }
        if (change) change(right);
        await assert.rejects(native.approachFieldTarget(left, {
            eligible: () => true, pack: true, encounterDeadline: 35000,
            cameraDelta: acquisition.cameraDelta, checkStop: () => {},
            now: () => after.timestamp, sleep: async () => {},
            forward: () => assert.fail('archer is still to one side'),
            observe: async () => {
                assert.equal(pans.length, 1, 'unexpected extra view');
                return right;
            },
            turn: dx => {
                pans.push(dx);
                if (pans.length === 2) throw new Error('second pan');
            }
        }), /second pan/);
        return pans;
    }

    assert.deepEqual(await turn(), [-153, -187]);
    assert.deepEqual(await turn(null, true), [153, 188]);

    for (const change of [
        o => o.map.x += 1,
        o => o.map.cameraAngle += 5,
        o => o.hud.enemyBars[0].width += 16,
        o => o.hud.enemyBars[0].y += 40,
        o => o.hud.captureStamp.session = 'different',
        o => o.hud.captureStamp.capturedAt -= 476,
        o => o.frameId++
    ]) {
        assert.deepEqual(await turn(change), [-153, -84]);
    }
});

test('swing when a hilichurl is already beside Kaeya at the hut', async()=>{
    const map = {"x":-1486.509765625,"y":2176.5087890625,"map":"Teyvat","cameraAngle":268};
    const close = {"x":710.5,"y":578.5,"width":47,"height":9,"rectangularity":0.9633152173913043};

    const approach = (bar=close, pos=map) => native.approachFieldTarget({
        map:pos, timestamp:1, frameId:1, hud:{enemyBars:[bar], health:{current:3965, max:4015}}
    }, {
        pack:true, origin:pos, encounterDeadline:30000, now:()=>1,
        checkStop(){}, eligible:()=>true, approachBudget:{steps:0,turns:0},
        cameraDelta:()=>-110, turn:()=>{ throw new Error('turn'); }
    });

    assert.equal((await approach()).frameId, 1);
    await assert.rejects(approach({...close, height:7}), /turn/);
    await assert.rejects(approach({...close, y:400}), /turn/);
    await assert.rejects(approach(close, {...map, y:2100}), /turn/);
});

test('finish turning when a camp enemy starts beside Kaeya', async () => {
    const {source, initial, run, turns} = search({facing:194, heading:284});
    for (const view of [source, initial]) Object.assign(view.map, {x:-1490, y:2182});
    const result = await run();
    assert.equal(result.viewChanged, true);
    assert.equal(turns.length, 2);
});

test('keep walking toward the same hilichurl as Kaeya turns', async () => {
    // Measurements during the caster's tornado. One pixel of bar height
    // swapped the left and right enemies' ranks after every pan.
    const recorded = [
        [7,191.5,[-1489.89,2181.81],[1401.5,514,65,4,0.99]],
        [8,210,[-1489.89,2181.81],[1129.5,503,17,4,0.896]],
        [9,227,[-1489.82,2182.8],[1429.5,448.5,67,5,0.983],[824,494,62,4,0.984]],
        [10,246,[-1489.83,2182.8],[571.5,501.5,65,5,0.969],[1133,451,62,4,0.986]],
        [11,232,[-1489.81,2182.8],[1370,446.5,66,5,0.973],[778,496,62,4,0.986]],
        [12,247,[-1489.83,2182.8],[542,505,66,6,0.968],[1146,447.5,64,3,0.964]],
        [477,251.5,[-1488.48,2173.61],[853,581,16,4,0.933]],
        [478,251.5,[-1487.82,2175.58],[870,567.5,42,3,0.982],[1341,541,66,4,0.979]]
    ];

    function view([frameId, cameraAngle, [x, y], ...bars]) {
        const session = 'wind';
        return {
            session, frameId, map:{map:'Teyvat', x, y, cameraAngle},
            hud:{
                captureStamp:{session, frameId, capturedAt:450*frameId, source:'game-capture-start'},
                enemyBars:bars.map(([x,y,width,height,rectangularity]) => ({x,y,width,height,rectangularity}))
            }
        };
    }

    async function approach(first, change = () => {}) {
        const [before, after] = recorded.filter(row => row[0] >= first).map(view);
        change(after);
        const end = new Error('second action'), actions = [];
        function send(action) {
            actions.push(action);
            if (actions.length === 2) throw end;
        }
        await assert.rejects(native.approachFieldTarget(before, {
            eligible:() => true, pack:true, encounterDeadline:30000, checkStop(){},
            now:() => 1, sleep:async()=>{}, cameraDelta:acquisition.cameraDelta,
            observe:async() => after, turn:send, forward:() => send('approach')
        }), e => e === end);
        return actions;
    }

    // Through the tornado the centered bar was only four pixels high.
    assert.deepEqual(await approach(7), [199, 'approach']);
    assert.deepEqual(await approach(9), [200, 'approach']);
    assert.deepEqual(await approach(10), [-175, -82]);
    assert.deepEqual(await approach(11), [185, 84]);

    assert.deepEqual(await approach(477), ['approach', 'approach']);
    const [, , [x,y]] = recorded.find(row => row[0] === 477);
    for (const [dx,dy] of [[-2,.6], [1,3]]) {
        // A shove sideways or movement well beyond one step.
        const moved = o => Object.assign(o.map, {x:x+dx, y:y+dy});
        assert.deepEqual(await approach(477, moved), ['approach', 171]);
    }

    for (const change of [
        v => v.hud.captureStamp.capturedAt += 1200,
        v => v.hud.captureStamp.session = 'older',
        v => v.map.cameraAngle -= 25,
        v => v.map.x += 2,
        v => v.hud.enemyBars.push({...v.hud.enemyBars[1], x:1120}),
        v => v.hud.enemyBars[0].height = 9
    ]) {
        assert.deepEqual(await approach(9, change), [200, -175]);
    }
});

test('sprint out of the wind or across a clear gap to the archer', async () => {
    const session = 'camp-in-the-wind';
    function view([frameId,capturedAt,hp,x,y,cameraAngle,...bars]) {
        return {
            frameId, session, map:{map:'Teyvat', x, y, cameraAngle},
            hud:{
                world:true, health:{current:hp,max:4015},
                captureStamp:{frameId, session, capturedAt, source:'game-capture-start'},
                enemyBars:bars.map(([x,y,width,height,rectangularity]) => ({x,y,width,height,rectangularity}))
            }
        };
    }
    const clear = [[496,0,4015,-1487.92,2174.73,267,[621,576.5,64,5,0.976],[1049,533.5,44,5,0.849]],[497,857,4015,-1487.64,2176.79,268,[584,559,62,4,0.981],[1033.5,519,63,4,0.976]]];
    const stride = [[7,0,3829,-1491.39,2182.65,265,[806.5,461,63,4,0.97]],[8,918,3796,-1490.62,2185.78,263,[850,424,64,4,0.979]]];
    const stuck = [[12,3571,3700,-1488.93,2185.43,223,[818,474,30,4,0.948],[1448.5,434,67,4,0.985]],[13,4420,3671,-1488.92,2185.44,222,[811.5,475,23,6,0.923],[1490,434,68,4,0.98]]];

    async function steps(samples, change = () => {}) {
        const budget = {turns:0, steps:0}, [a,b] = samples.map(view);
        const dodges = [], end = Error('second step');
        change(a,b,budget);
        await assert.rejects(native.approachFieldTarget(a, {
            eligible:()=>true, pack:true, encounterDeadline:30000, approachBudget:budget,
            checkStop(){}, now:()=>b.hud.captureStamp.capturedAt+250, sleep:async()=>{},
            cameraDelta:acquisition.cameraDelta, observe:async()=>b, turn:()=>assert.fail(),
            forward(_, dodge) {
                dodges.push(dodge ? (dodge.reason === 'dodge' ? dodge.hitFrameId : dodge.reason) : null);
                if (dodges.length === 2) throw end;
            }
        }), e => e === end);
        return dodges;
    }

    assert.deepEqual(await steps(clear), [null,'approach']);
    const used = (a,b,budget) => budget.dashUsed = true;
    const stalled = (a,b) => Object.assign(b.map, {x:a.map.x,y:a.map.y});
    assert.deepEqual(await steps(clear, used), [null,null]);
    assert.deepEqual(await steps(clear, stalled), [null,null]);

    // He walked eight short steps toward this archer and was
    // still too far away to swing. After the first pan Kaeya
    // had an unobstructed run past the torch.
    const torch = [
        [295,0,4015,-1305.57,2099.26,32.5,[885.5,456,63,4,0.978]],
        [296,973,4015,-1307.43,2098.05,32.5,[867.5,410,63,6,0.976]]
    ];
    assert.deepEqual(await steps(torch), [null,'approach']);
    assert.deepEqual(await steps(torch, used), [null,null]);
    assert.deepEqual(await steps(torch, stalled), [null,null]);
    const another = (a,b) => b.hud.enemyBars.push({...a.hud.enemyBars[0],x:990});
    const offPath = (a,b) => { a.map.y += 80; b.map.y += 80; };
    for (const change of [another,offPath])
        assert.deepEqual(await steps(torch, change), [null,null]);

    assert.deepEqual(await steps(stuck), [null,13]);
    assert.deepEqual(await steps(stride), [null,null]);
    for (const change of [
        (a,b) => delete b.hud.health,
        (a,b) => a.hud.health.current = String(a.hud.health.current),
        (a,b) => b.hud.health.max++,
        (a,b) => b.hud.health.current = a.hud.health.current,
        (a,b) => b.hud.captureStamp.capturedAt += 2000,
        (a,b) => b.hud.captureStamp.session = 'other',
        (a,b,limit) => limit.dashUsed = true
    ]) assert.deepEqual(await steps(stuck, change), [null,null]);
});

test('use Frostgnaw as the nearby archer retreats to one side', async()=>{
    const map = {"x":-1487.15234375,"y":2193.8525390625,"map":"Teyvat","cameraAngle":250.5};
    const near = {"x":1243,"y":500.5,"width":90,"height":7,"rectangularity":0.9794007490636704};

    function approach(bar=near, ready=0, location=map) {
        const scene = {map:location, frameId:13, hud:{enemyBars:[bar]}};
        return native.approachFieldTarget(scene, {
            pack:true, encounterDeadline:30000, eligible:()=>true, checkStop(){},
            approachBudget:{turns:2, steps:4, frostgnawReadyAt:ready},
            cameraDelta:acquisition.cameraDelta, now:()=>1000,
            turn:()=>{throw Error('face the archer');}
        });
    }
    assert.equal((await approach()).frameId, 13);
    assert.equal((await approach({...near, x:1920-near.x})).frameId, 13);
    await assert.rejects(approach(near, 2000), /face the archer/);
    await assert.rejects(approach({...near, width:65}), /face the archer/);
    await assert.rejects(approach({...near, y:300}), /face the archer/);
    await assert.rejects(approach(near, 0, {...map, x:-1250}), /face the archer/);
});

test('fight the caster in the clearing before going up the steps', async () => {
    // Last bend before the hut. Both bars were five pixels tall.
    const view = {
        map: {x:-1487.921875, y:2174.73046875, map:'Teyvat', cameraAngle:267},
        hud: {enemyBars: [
            {x:621, y:576.5, width:64, height:5, rectangularity:0.9761904761904762},
            {x:1049, y:533.5, width:44, height:5, rectangularity:0.8488372093023255}
        ]}
    };
    async function firstTarget(onPath) {
        let x;
        const turn = new Error('chose enemy');
        const result = await native.fieldSequence(view, {
            eligible:() => true, pack:true, checkStop(){}, now:() => 0,
            ...(onPath ? {encounterDeadline:30000} : {}),
            cameraDelta([bar]) { x = bar.x; throw turn; }
        });
        assert.equal(result.error, turn.message);
        return x;
    }

    const [caster, archer] = view.hud.enemyBars;
    assert.equal(await firstTarget(false), archer.x);
    assert.equal(await firstTarget(true), caster.x);
    assert.equal(native.fieldStrategy(view, 0), native.strategy);

    Object.assign(archer, {height:8, y:606});
    assert.equal(await firstTarget(true), archer.x);
    const opening = '凯亚 q, e(fast), attack(0.5)';
    assert.equal(native.fieldStrategy(view, 0), opening);

    // Kaeya dealt 128 damage from here before the tornado picked him up.
    view.hud.enemyBars = [caster];
    Object.assign(caster, {x: 808.5, y: 520, width: 85, height: 6});
    assert.equal(native.fieldStrategy(view, 0), opening);
    assert.equal(native.fieldStrategy(view, 1), native.strategy);

    view.map.x -= 100;
    assert.equal(native.fieldStrategy(view, 0), native.strategy);

    // The archer retreats from Kaeya here too.
    Object.assign(view.map,{x:-1313.24,y:2094.32});
    assert.equal(native.fieldStrategy(view, 0), opening);
    caster.y = 418;
    assert.equal(native.fieldStrategy(view, 0), native.strategy);
});

test('take the next step toward the caster after losing track over a long stride', async () => {
    function view(frameId, elapsed, map, enemyBars) {
        const session = 'campfire', capturedAt = 10000 + elapsed;
        return {session, frameId, map, hud:{
            health:{current:4015, max:4015}, enemyBars,
            captureStamp:{session, frameId, capturedAt, source:'game-capture-start'}
        }};
    }
    // He just walked 3.1 map units straight uphill.
    const before = view(383, 0, {x: -1486.794921875, y: 2185.224609375, map: 'Teyvat', cameraAngle: 231}, [
        {x: 842.5, y: 506, width: 61, height: 4, rectangularity: 0.9888888888888889}
    ]);
    const after = view(384, 867, {x: -1484.876953125, y: 2187.689453125, map: 'Teyvat', cameraAngle: 230}, [
        {x: 1253.5, y: 378.5, width: 65, height: 5, rectangularity: 0.982421875},
        {x: 826.5, y: 514, width: 67, height: 4, rectangularity: 0.9848484848484849}
    ]);

    const stop = new Error('second step');
    const actions = [], budget = {turns:4, steps:3};
    await assert.rejects(native.approachFieldTarget(before, {
        eligible:() => true, pack:true, approachBudget:budget, encounterDeadline:30000,
        now:() => 11000, checkStop(){}, sleep:async()=>{}, cameraDelta:acquisition.cameraDelta,
        observe:async() => after, turn:() => assert.fail('Already used all four turns'),
        forward(view) {
            actions.push(view.frameId);
            if (actions.length === 2) throw stop;
        }
    }, true), e => e === stop);
    assert.deepEqual(actions, [383,384]);
});

test('keep the hilichurl in sight when its bar fades by the hut', async () => {
    // Kaeya walked two units and the camera turned 1.5 degrees.
    // The hilichurl's level was still visible near x1040.
    const before = {
        session:'hut', frameId:18, timestamp:2243,
        map:{"map":"Teyvat","x":-1488.223,"y":2174.3,"cameraAngle":265.5},
        hud:{
            captureStamp:{frameId:18, source:'game-capture-start', session:'hut', capturedAt:2000},
            health:{current:3808,max:4015},
            enemyBars:[{"x":1053,"y":538.5,"width":54,"height":3,"rectangularity":0.9716981132075472}]
        }
    };
    const after = {
        ...before, frameId:19, timestamp:3106,
        map:{"map":"Teyvat","x":-1487.826,"y":2176.238,"cameraAngle":267},
        hud:{
            ...before.hud,
            captureStamp:{frameId:19, source:'game-capture-start', session:'hut', capturedAt:2923},
            enemyBars:[]
        }
    };

    async function advance(lastView = after, sameLevel = true) {
        const actions = [];
        await assert.rejects(native.approachFieldTarget(before, {
            eligible:v => v === before, emptyField:v => v === lastView,
            pack:true, approachBudget:{turns:0, steps:0}, origin:before.map,
            encounterDeadline:15000,
            now:() => 3000, checkStop(){}, sleep(){}, cameraDelta:acquisition.cameraDelta,
            observe:() => lastView,
            forward(v) {
                actions.push(v.frameId);
                if (v.frameId === 19) throw new Error('Kaeya followed the level');
            },
            levelAt(v, x, y, previous) {
                if (v === before) return {level:7, x, y};
                assert.equal(previous, 7);
                assert.ok(Math.abs(x - 1040) < 32);
                return sameLevel && {level:7, x:1040, y:506};
            }
        }), /followed the level|Field target/);
        return actions;
    }

    assert.deepEqual(await advance(), [18, 19]);
    assert.deepEqual(await advance(after, false), [18]);
    for (const change of [
        {map:before.map},
        {map:{...after.map, cameraAngle:288}},
        {hud:{...after.hud, captureStamp:{...after.hud.captureStamp, source:'screen'}}},
        {hud:{...after.hud, health:{current:3580,max:4015}}}
    ]) {
        assert.deepEqual(await advance({...after, ...change}), [18]);
    }
});

// The group respawned around the cooking pot. These are the bars on
// entry, after stepping toward the caster and just before the pause.
const guardsByThePot = [
    [[660,253.5,66,5,0.97308],[880,212.5,66,3,0.96538]],
    [[629,244,66,4,0.98718],[884.5,199,65,4,0.97656]],
    [[626.5,246.5,65,5,0.98633],[1356,161,68,4,0.99005],[885,202.5,66,3,0.95385]]
];

function walkUpToTheGuards(boxes) {
    const session = req.session;
    const account = scene(poses[1]).ocr;
    const ticket = {session, createdAt:1000, expectedUid:req.expectedUid, expectedFrameId:318,
        step:'actTwoFieldCombat', entryScene:'world', deadlineMs:35000};
    function view(frameId, bars, pitch=0) {
        const source = {session, frameId, capturedAt:1000 + (frameId - 318)*500};
        return {session, frameId, timestamp:source.capturedAt+150, ocr:account,
            map:{x:-1488.246, y:2174.818, cameraAngle:250.5, map:'Teyvat'},
            hud:{world:true, objectives:[], groundControls:true, health:{current:3828, max:4015},
                captureStamp:{...source, source:'game-capture-start'},
                enemyBars:bars.map(([x,y,width,height,rectangularity]) => ({x,y:y+pitch,width,height,rectangularity})),
                enemyBarObservation:{...source, version:1, kind:'normal-ground-enemy-observation-v1',
                    state:'threat', candidateCount:bars.length, acceptedCount:bars.length}}};
    }

    const first = view(319,boxes), second = view(320,boxes);
    const reframed = view(321,boxes,139); // Synthetic until the first live turn.
    const queue = [second, reframed];
    const turns = [];
    let now = first.timestamp;
    const camera = {
        now:() => now, checkStop(){}, original:() => true,
        observe() {
            const v = queue.shift();
            now = v.timestamp;
            return v;
        },
        raiseCamera(v) {
            assert.equal(v,second);
            turns.push(v.frameId);
        }
    };
    return {first, second, reframed, turns, look:() => native.frameHutGuards(first, ticket, camera)};
}

test('look up before approaching enemies at the top of the hut view', async () => {
    for (const bars of guardsByThePot) {
        const walk = walkUpToTheGuards(bars);
        const view = await walk.look();
        assert.equal(view, walk.reframed);
        assert.equal(native.targets(view).length, bars.length);
        assert.deepEqual(walk.turns,[320]);
    }
});

test('an ordinary view of the group needs no extra observation', async () => {
    const {first} = walkUpToTheGuards(guardsByThePot[0]);
    for (const b of first.hud.enemyBars) b.y += 150;
    const ticket = {step:'actTwoFieldCombat', entryScene:'world', expectedFrameId:318};
    assert.equal(await native.frameHutGuards(first,ticket,{}), null);
});

test('cancel the turn if the second view cannot confirm the same guard', async () => {
    for (const change of [
        v => v.hud.enemyBars[1].x -= 200,
        v => v.hud.health.current -= 80,
        v => v.map.x -= 1.5,
        v => v.hud.enemyBarObservation.frameId--,
        v => v.timestamp += 3000,
        v => v.ocr = []
    ]) {
        const walk = walkUpToTheGuards(guardsByThePot[0]);
        change(walk.second);
        await assert.rejects(walk.look(), /before/);
        assert.deepEqual(walk.turns,[]);
    }
});

test('looking up must bring the same enemy into the ordinary combat view', async () => {
    for (const change of [
        v => v.hud.enemyBars[1].y = 199,
        v => v.hud.enemyBars[1].x += 200,
        v => v.hud.health.current -= 70
    ]) {
        const walk = walkUpToTheGuards(guardsByThePot[0]);
        change(walk.reframed);
        await assert.rejects(walk.look(), /after|combat view/);
        assert.deepEqual(walk.turns,[320]);
    }
});


// After the first step a hilichurl charged into skill range. One
// guard was still up by the stairs. Both should count as threats.
const chargingGuard = [
    [[792.5,394,63,4,0.9946]],
    [[788,472,88,6,0.977],[934,210,64,6,0.8524],[1336,146,68,4,0.9751]],
    [[776.5,478,89,6,0.9784],[1345.5,153.5,67,5,0.983],[875,229,64,4,0.9788],[931.5,247.5,65,3,0.9844]]
];

test('strike the hilichurl who charged during the first approach step', async () => {
    const {first} = walkUpToTheGuards(chargingGuard[0]);
    const {second} = walkUpToTheGuards(chargingGuard[1]);
    Object.assign(first.map, {"x":-1487.630859375,"y":2176.638671875,"map":"Teyvat","cameraAngle":250.5});
    Object.assign(second.map, {"x":-1487.263671875,"y":2177.6865234375,"map":"Teyvat","cameraAngle":250.5});
    first.hud.health.current = 3799;
    second.hud.health.current = 3770;
    // This was an ordinary combat image between steps.
    delete second.hud.enemyBarObservation;

    let latest = first;
    const actions = [];
    const batch = await native.fieldSequence(first, {
        now:() => latest.timestamp, checkStop(){}, sleep(){},
        encounterDeadline:35000, actionId:() => 'fight',
        cameraDelta:acquisition.cameraDelta,
        eligible:v => native.encounter(v,latest.timestamp,v.session,() => true,false,true),
        fieldReady:() => false,
        forward(v) {
            actions.push(v.frameId);
            latest = second;
        },
        observe:() => latest,
        run(view,index) {
            actions.push(native.fieldStrategy(view,index));
            throw Error('Kaeya used his skill');
        }
    });
    assert.equal(batch.error,'Kaeya used his skill');
    assert.deepEqual(actions,[319,native.strategy]);
});

test('engage the nearby guard without a second look', async () => {
    for (const group of chargingGuard.slice(1)) {
        const {first, look, turns} = walkUpToTheGuards(group);
        assert.ok(native.encounter(first,first.timestamp,first.session,() => true,false,true));
        assert.equal(await look(),null);
        assert.deepEqual(turns,[]);
    }
});

test('a high bar still stops an uncertain approach', () => {
    for (const change of [
        v => v.hud.enemyBars[0].width = 65,
        v => v.hud.enemyBars[2].height = 2,
        v => v.hud.health.current = 3300,
        v => v.map.y += 100
    ]) {
        const {first} = walkUpToTheGuards(chargingGuard[1]);
        change(first);
        assert.equal(native.encounter(first,first.timestamp,first.session,() => true,false,true),false);
    }
});

test('keep the guard in view beside Kaeya as he walks', async () => {
    // Turning toward this bar hid it behind Kaeya. A second guard
    // appeared on the left and the next action undid the turn.
    const recorded = {"session":"mydyb4vr-vbu4w5uah8i","frameId":446,"map":{"x":-1488.171875,"y":2174.0107421875,"map":"Teyvat","cameraAngle":251.5},"hud":{"captureStamp":{"session":"mydyb4vr-vbu4w5uah8i","frameId":446,"capturedAt":1798866276733,"source":"game-capture-start"},"health":{"current":4015,"max":4015},"enemyBars":[{"x":1326.5,"y":557,"width":65,"height":4,"rectangularity":0.9765625}]}};
    Object.assign(recorded.hud,{groundControls:true, world:true, objectives:[]});
    recorded.timestamp = recorded.hud.captureStamp.capturedAt + 300;
    async function firstStep({mirror=false, onHill=true, canStrafe=true, atTree=false}={}) {
        const frame = structuredClone(recorded);
        const [guard] = frame.hud.enemyBars;
        if (mirror) guard.x = 1920 - guard.x;
        if (atTree) {
            Object.assign(frame.map,{x:-1310.31,y:2093.22,cameraAngle:36.5});
            Object.assign(guard,{x:330,y:311.5,width:18,height:5});
            guard.levelBadge = {...frame.hud.captureStamp,left:314,top:277,scale:7/6};
        }
        if (!onHill) frame.map.y += 150;
        const act = action => { throw Error(action); };
        const sequence = await native.fieldSequence(frame,{
            now:() => frame.timestamp, encounterDeadline:frame.timestamp + 30000,
            checkStop(){}, sleep(){}, cameraDelta:acquisition.cameraDelta,
            eligible:v => native.encounter(v,frame.timestamp,v.session,() => true,false,true),
            canStrafe,
            turn:dx => act('turn ' + dx),
            forward:(view,sprint,key) => act(key || 'W')
        });
        return sequence.error;
    }
    assert.equal(await firstStep(),'VK_D');
    assert.equal(await firstStep({mirror:true}),'VK_A');
    assert.equal(await firstStep({onHill:false}),'turn 165');
    assert.equal(await firstStep({canStrafe:false}),'turn 165');
    assert.equal(await firstStep({atTree:true}),'VK_A');
    assert.equal(await firstStep({atTree:true, canStrafe:false}),'turn -200');
});


test('wait for both views of the rock face to agree on a blank quest tracker', async () => {
    const session = 'torch-on-the-slope';
    const view = (n,x,width) => ({
        session, frameId:n, timestamp:n*700,
        map:{map:'Teyvat',x:-1318.42,y:2092.83,cameraAngle:16},
        ocr:[{x:1212,y:507,height:44,text:'Radish'}],
        hud:{
            objectiveChanged:false, objectives:n === 11 ? ['一烟'] : [],
            world:true, groundControls:true, health:{current:3946,max:4015},
            enemyBars:[{x,y:371.5,width,height:5,rectangularity:.96}],
            captureStamp:{source:'game-capture-start',session,frameId:n,capturedAt:n*700-275}
        }
    });

    async function check(edit = () => {}) {
        const a = view(11,812.5,81), b = view(12,782,66);
        const reacquisition = {remaining:2,frames:[]};
        let t = a.timestamp, looks = 0;
        const api = {
            reacquisition, pack:true, deadline:t + 3000, now:() => t,
            checkStop(){}, sleep:async() => {}, emptyField:() => false,
            fieldReady:o => native.field(o,t,session,() => true,true),
            eligible:o => native.encounter(o,t,session,() => true,false,true),
            async observe() {
                assert.equal(++looks,1);
                t = b.timestamp;
                return b;
            }
        };
        edit(a,b,api);
        const result = await native.reacquireFieldTarget(a, api);
        if (result === a) return false;
        assert.equal(result,b);
        assert.equal(reacquisition.frames[0].confirmedBlankTracker,true);
        return true;
    }

    assert.equal(await check(),true);
    const quest = {x:218,y:242,height:40,text:'Talk to Amber'};
    assert.equal(await check(a => a.ocr.push(quest)),false);
    assert.equal(await check(a => a.hud.objectives = ['Talk to Amber']),false);
    assert.equal(await check(a => a.hud.objectiveChanged = true),false);
    assert.equal(await check((a,b,api) => api.reacquisition.remaining = 0),false);

    for (const change of [
        b => b.hud.objectives = ['一烟'],
        b => b.ocr.push(quest),
        b => b.hud.enemyBars[0].x = 960,
        b => b.hud.health.current--,
        b => b.map.y++,
        b => b.hud.captureStamp.capturedAt = 0
    ]) await assert.rejects(check((a,b) => change(b)), /confirm/);
});


test('Amber takes the clear shot uphill at the torch-road archer', async () => {
    const session = 'by-the-tree';
    function view(frameId, cameraAngle, bar) {
        return {
            session, frameId, timestamp:frameId*600,
            map:{x:-1319.2,y:2092.6,map:'Teyvat',cameraAngle},
            hud:{
                captureStamp:{session,frameId,capturedAt:frameId*600-270,source:'game-capture-start'},
                world:true,groundControls:true,objectives:[],objectiveChanged:false,
                amberFit:true,health:{current:3912,max:4015},enemyBars:bar?[{...bar}]:[]
            },
            ocr:[{text:'Amber',x:1685,y:356},{text:'2',x:1852,y:356}]
        };
    }
    const target = {x:748.5,y:341.5,width:69,height:5,rectangularity:.96};
    function labeled(frame) {
        frame.hud.enemyBars[0].nameplate = {
            ...frame.hud.captureStamp, level:{left:707,top:309,scale:13/12}
        };
        return frame;
    }

    async function pursue(edit = () => {}) {
        const a = view(8,3.5,target);
        const b = view(9,343); // Tree trunk between camera and the archer
        const c = labeled(view(10,3.5,target));
        let t = a.timestamp, pans = [];
        const remaining = [b,c], budget = {steps:2,turns:1};
        edit(a,b,c);
        const found = await native.approachFieldTarget(a, {
            pack:true, encounterDeadline:30000, approachBudget:budget,
            checkStop(){}, sleep:async() => {}, now:() => t, cameraDelta:() => -200,
            eligible:v => native.encounter(v,t,session,() => true,false,true),
            emptyField:v => native.emptyField(v,t,session,() => true),
            turn:(dx,o) => pans.push(dx),
            async observe() {
                const frame = remaining.shift();
                t = frame?.timestamp;
                return frame;
            }
        });
        assert.ok(native.canUseBow(found));
        return {found,pans,budget};
    }

    const {pans,found,budget} = await pursue();
    assert.deepEqual(pans,[-200,200]);
    assert.equal(budget.panUndone,true);
    assert.equal(budget.turns,3);
    assert.match(native.fieldStrategy(found,0,true),/attack\(3\)/);
    assert.deepEqual((await pursue(a => labeled(a))).pans,[]);
    assert.equal((await pursue(a => {
        labeled(a);
        a.hud.amberFit = false;
    })).pans.length,2);

    // This was a clear view of him with no lock at this
    // range. After three volleys his health was still full.
    const onRoad = labeled(view(8,48,target));
    Object.assign(onRoad.map,{x:-1300.18,y:2102.93});
    assert.equal(native.bowRangeByTorch(onRoad),false);
    assert.equal(native.canUseBow(onRoad),false);
    Object.assign(onRoad.map,{x:-1313.2,y:2094.32});
    assert.equal(native.canUseBow(onRoad),true);

    found.hud.enemyBars[0].nameplate.frameId++;
    assert.equal(native.canUseBow(found),false);
    await assert.rejects(pursue((a,b) => b.map.y += 2),/changed during approach/);
    await assert.rejects(pursue((a,b,c) => c.map.y += 2),/Lost the view/);
    await assert.rejects(pursue((a,b,c) => c.hud.health.current--),/Lost the view/);
});
