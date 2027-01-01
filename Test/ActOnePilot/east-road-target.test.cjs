const test = require('node:test');
const assert = require('node:assert/strict');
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
