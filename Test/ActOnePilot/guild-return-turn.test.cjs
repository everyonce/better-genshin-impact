// Recorded after Katheryne's Goodbye. The first post-turn crop reported two
// objectives. Full OCR and both reads on the receipt image found none.
// Frame numbers and timestamps are relative. The account and session are synthetic.
const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/engine.js');
const mission = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/mission.js');
const recording = require('./fixtures/katheryne-return-turn.json');

async function replay(change = () => {}, delayReceiptMs = 0, expectedTurn = [750, 3, true]) {
    const { views, turn } = structuredClone(recording);
    change(views[3], views[4], turn, views);
    let now = views[0].timestamp, releases = 0, receipt;
    const captured = [], turns = [], waits = [];
    const runner = engine.create({
        now: () => now,
        sleep: async ms => { waits.push(ms); now += ms; },
        async observe(session, number) {
            assert.equal(session, turn.session);
            const view = views[number - 1];
            assert.ok(view, 'the turn can use only the five original images');
            captured.push(number);
            now = Math.max(now, view.timestamp);
            if (number === 5) now += delayReceiptMs;
            return view;
        },
        write(path, data) {
            if (path.startsWith('receipts/')) receipt = JSON.parse(data);
        },
        async rotate(dx, guard, source, showPaving) {
            guard();
            turns.push([dx, source.frameId, showPaving]);
        },
        beginMission() {},
        requireInputReady() {},
        events: () => [],
        release: () => { releases++; },
    }, { session: turn.session, enableInput: true });

    await runner.observe();
    now = turn.createdAt;
    await runner.process(turn, () => mission);
    assert.equal(receipt?.status, 'completed', receipt?.details?.reason ?? receipt?.details?.result?.reason);
    assert.deepEqual(captured, [1, 2, 3, 4, 5]);
    assert.deepEqual(turns, [expectedTurn]);
    assert.ok(releases > 0);
    return { result: receipt.details.result, waits };
}

test('a small correction at the guild leaves camera pitch alone', async () => {
    const { result } = await replay((_first, _last, _turn, views) => {
        for (const view of views.slice(0, 3)) view.map.cameraAngle = 8;
        for (const view of views.slice(3)) view.map.cameraAngle = 328;
    }, 0, [-322, 3, false]);
    assert.equal(result.turnedTowardGuildExit, true);
});

test('the receipt image confirms the turn with the same captures, input and waits as a clear tracker', async () => {
    const ordinary = await replay(first => { first.hud.objectives = []; });
    assert.equal(ordinary.result.turnedTowardGuildExit, true);
    assert.equal(ordinary.result.trackerConfirmedFromFrame, undefined);

    const { result, waits } = await replay();
    assert.equal(result.turnedTowardGuildExit, true);
    assert.equal(result.measuredClear, true);
    assert.equal(result.viewChanged, true);
    assert.equal(result.trackerConfirmedFromFrame, 4);
    assert.equal(result.frameId, 5);
    assert.equal(result.capturedAt, recording.views[4].hud.captureStamp.capturedAt);
    assert.deepEqual(waits, ordinary.waits);
});

function addTrackerText(view) {
    view.ocr.push({ text: 'Reach the waypoint', x: 60, y: 262, width: 300, height: 25 });
}

const unsafeScenes = {
    'a different account': view => {
        for (const row of view.ocr) row.text = row.text.replace('600000001', '600000002');
    },
    'a different NPC': view => {
        for (const row of view.ocr) row.text = row.text.replace(/Katheryne/gi, 'Marjorie');
    },
    'a return to dialogue': view => { view.hud.dialogueReady = true; },
    'a threat': view => { view.hud.hostileDirectionArrow = true; },
    'full-frame OCR skipped': view => { view.timings.fullOcrMs = 0; },
    'tracker not read from the crop': view => { view.timings.objectiveSource = 'unavailable'; },
    'quest text on the full image': addTrackerText,
    'an unavailable enemy detector': view => { view.hud.enemyBarObservation.state = 'unavailable'; },
    'damage': view => { view.hud.health.current--; },
    'lost prompt': view => { view.hud.interact = false; },
    'tracker data missing': view => { view.hud.objectives = null; },
    'different game session': view => { view.hud.captureStamp.session = 'old'; },
    'changed heading': view => { view.map.cameraAngle -= 20; },
    'movement away from the booth': view => { view.map.y += 4; },
};

function unverified(result) {
    assert.equal(result.turnedTowardGuildExit, false);
    assert.equal(result.measuredClear, false);
    assert.equal(result.viewChanged, false);
    assert.equal(result.trackerConfirmedFromFrame, undefined);
}

for (const [name, change] of Object.entries(unsafeScenes)) {
    test('verification refuses ' + name + ' on either image', async () => {
        unverified((await replay(first => change(first))).result);
        unverified((await replay((_, last) => change(last))).result);
    });
}

test('tracker text on both images still prevents departure', async () => {
    const { result } = await replay((first, last) => { last.hud.objectives = first.hud.objectives; });
    unverified(result);
});

test('late receipt cannot confirm departure', async () => {
    unverified((await replay(undefined, 4000)).result);
});
