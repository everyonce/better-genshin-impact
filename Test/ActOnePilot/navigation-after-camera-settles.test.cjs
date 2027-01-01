const assert = require('node:assert/strict');
const test = require('node:test');
const mission = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/mission.js');
const recording = require('./fixtures/katheryne-departure-road.json');

// The first five field images belong to the navigation command that refused to walk.
// Image six is the real pause-check image. The times, frames and account ID have been rebased.
async function depart(confirmation = view => view, before = () => {}) {
    const { request, views } = structuredClone(recording);
    before(views[4]);
    const seen = [], turns = [], steps = [];
    let now = views[0].timestamp;
    const api = {
        // Match the mouse calibration of the live hybrid route without running a model.
        gpuAdviserUid: request.expectedUid,
        cameraPixelsPerDegree: 10,
        setGpuAdviserWaypoint(target) { if (target) assert.deepEqual(target, request.waypoints[0]); },
        gpuAdviserStopped(image, reason) { assert.ok(image && reason); },
        gpuAdvisedForwardMs: (_image, _target, ms) => ms,
        now: () => now, checkStop() {},
        sleep: async ms => { now += ms; },
        runActTwoNavigationWithPause: (_source, _observe, run) => run(views[0]),
        rotate: async (dx, guard) => { guard(); turns.push(dx); },
        stepSideways: () => assert.fail('There is no verified need to strafe'),
        forward: async (ms, _stream, guard) => { guard(); steps.push(ms); now += ms; },
    };
    request.waypoints.length = 1;
    const result = await mission.runNavigation(request, views[0], api, async () => {
        const index = seen.length + 1;
        let image = views[index];
        if (index === 5) image = confirmation(image);
        if (index > 5) {
            // Simulated progress is available only after the controller walks.
            assert.ok(steps.length > 0);
            assert.ok(index <= 8);
            image = moveStamp(views[4], index + 1, now, now + 250);
            Object.assign(image.map, request.waypoints[0]);
        }
        now = Math.max(now, image.timestamp);
        seen.push(image.frameId);
        return image;
    });
    return { result, seen, steps, turns };
}

function moveStamp(source, frameId, capturedAt, timestamp) {
    const image = structuredClone(source);
    Object.assign(image, { frameId, timestamp });
    for (const stamp of [image.hud.captureStamp, image.hud.enemyBarObservation]) {
        Object.assign(stamp, { frameId, capturedAt });
    }
    return image;
}

// The real sixth image has no health reading. Only these test cases supply a synthetic
// clear view at the same time to test what the controller should do when the HUD is readable.
function confirmed(view) {
    return moveStamp(recording.views[4], view.frameId, view.hud.captureStamp.capturedAt, view.timestamp);
}

test('without health on the next image the controller must still refuse to walk', async () => {
    const { result, seen, steps } = await depart();
    assert.equal(result.status, 'stopped');
    assert.deepEqual(seen, [2, 3, 4, 5, 6]);
    assert.deepEqual(steps, []);
});

test('two clear views after the final 7 degrees of camera motion permit normal walking', async () => {
    const { result, seen, steps, turns } = await depart(confirmed);
    assert.equal(result.status, 'arrived', result.reason);
    assert.ok(steps.length > 0);
    assert.deepEqual(turns, [750, 750, 620]);
    const proof = result.sideSteps[0];
    assert.equal(proof.settlingFrameId, 5);
    assert.equal(proof.pairedFrameId, 6);
    assert.equal(proof.clearedWhileStill, true);
});

test('a turn towards clear ground cannot override new movement, danger or an unexplained UI change', async () => {
    for (const change of [
        o => { o.hud.enemyBars = [{ x: 820, y: 400 }]; },
        o => { o.hud.health.current--; },
        o => { o.hud.dialogueReady = true; },
        o => { o.map.cameraAngle += 5; },
        o => { o.map.x -= 2; },
        o => { o.session = 'other'; },
        o => { o.hud.captureStamp.capturedAt -= 4000; },
        o => { o.frameId--; },
        o => {
            const fragments = recording.views[3].hud;
            o.hud.enemyBarDiagnostic = structuredClone(fragments.enemyBarDiagnostic);
            for (const key of ['state', 'reason', 'candidateCount']) {
                o.hud.enemyBarObservation[key] = fragments.enemyBarObservation[key];
            }
        },
    ]) {
        const { result, steps } = await depart(view => {
            const image = confirmed(view);
            change(image);
            return image;
        });
        assert.equal(result.status, 'stopped', String(change));
        assert.deepEqual(steps, []);
    }
});
