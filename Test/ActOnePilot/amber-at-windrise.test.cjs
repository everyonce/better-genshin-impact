const test = require('node:test');
const assert = require('node:assert/strict');
const party = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/gate-tower-combat.js');
const amber = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/amber-at-windrise.js');

// Kaeya's first clear view from the ledge.
const ledge = {map:'Teyvat', x:-1125.86, y:2047.59};
const briars = {x:1152, y:609, quality:.91, scale:.7};

async function aim({change, atRelease, beforeInput, keys=[], stock='charged', budget=25000, active='Kaeya'}={}) {
    let name = active, sight = false, time = 1000, id = 0;
    let b = {...briars}, raised;
    const session = 'on-the-ledge';

    function see() {
        id++;
        time += 200;
        const max = name === 'Kaeya' ? 4015 : 1809;
        const view = {
            session, frameId:id, map:{...ledge}, timestamp:time,
            ocr:[
                {text:'Amber', x:1690, y:345}, {text:'Kaeya', x:1664, y:443},
                name === 'Kaeya' ? {text:'2', x:1850, y:355} : {text:'3', x:1850, y:445}
            ],
            hud:{
                groundControls:!sight, sight, bowAimBars:[], amberFit:true,
                health:{current:max, max}, briars:{...b},
                captureStamp:{session, frameId:id, capturedAt:time-180, source:'game-capture-start'}
            }
        };
        if (sight) view.ocr.push({text:'R', x:1700, y:1000});
        change?.(view);
        return view;
    }

    const moves = [], result = await amber.burn(see(),party,time+budget,{
        session, checkStop() {}, now:() => time,
        rightAccount:o => !o.wrongAccount, roadClear:o => o.hud.groundControls && !o.threat,

        sleep(ms) { time += ms; },
        observe:see,
        press(key, source, guard) {
            beforeInput?.(key,source);
            guard();
            keys.push(key);
            if (key === 'VK_2') name = 'Amber';
            if (key === 'VK_3') name = 'Kaeya';
            if (key === 'VK_R') { sight = !sight; raised = time; }
            if (key === 'VK_LBUTTON') {
                assert.ok(time - raised >= 1650, 'charge the arrow');
                if (stock === 'burned') b = {};
            }
        },
        look(delta, view, guard) {
            guard();
            moves.push(delta);
            // The game is less sensitive than Amber initially expects.
            b.x -= delta.x * .19;
            b.y -= delta.y * .16;
        },
        sight() {
            return {sight, bars:[], spot:b, ...atRelease};
        }
    });
    return {...result, keys, moves, name, point:b};
}

test('Amber watches how far the camera moved, aims and charges her arrow', async () => {
    const attempt = await aim();
    assert.ok(attempt.moves.length >= 2);
    assert.deepEqual(attempt.keys,['VK_2','VK_R','VK_LBUTTON','VK_R','VK_3']);
    // The point under the crosshair is on the vine.
    const {x,y,scale} = attempt.point;
    assert.ok(Math.abs(x-960) < (70+22)*scale);
    assert.ok(Math.abs(y+(x-960)*22/70-540) < 23*scale);
    assert.equal(attempt.name,'Kaeya');

    const fire = await aim({stock:'burned'});
    assert.ok(fire.shot.restored > fire.shot.released);
});

test('Amber can pick up where she left off on the ledge', async () => {
    // White rocks made Kaeya's name unreadable in this party layout.
    function morning(o) {
        if (o.hud.groundControls && o.hud.health.max === 1809)
            o.ocr = [{"text":"Amber","x":1662,"y":355,"width":69,"height":23},{"text":"2","x":1858,"y":353,"width":29,"height":27},{"text":"3","x":1856,"y":443,"width":33,"height":29},{"text":"R","x":1588,"y":1024,"width":29,"height":29}];
    }
    const view = {hud:{groundControls:true,health:{max:1809}}};
    morning(view);
    for (const label of ['3','R','Amber'])
        assert.ok(!party.party({...view,ocr:view.ocr.filter(r=>r.text!==label)},'Amber',true));

    const shot = await aim({active:'Amber', change:morning});
    assert.deepEqual(shot.keys,['VK_R','VK_LBUTTON','VK_R','VK_3']);
});

test('keep walking when the briars are gone', async () => {
    const attempt = await aim({change(o){o.hud.briars.quality = .5;}});
    assert.deepEqual(attempt.keys, []);
    assert.ok(!attempt.problem);
});

test('check for enemies, stale images and low HP', async () => {
    for (const change of [
        o => o.hud.captureStamp.capturedAt -= 2000,
        o => o.threat = true,
        o => o.wrongAccount = true,
        o => o.session = 'old trip',
        o => o.map.x -= 20,
        o => o.hud.amberFit = false,
    ]) {
        assert.deepEqual((await aim({change})).keys, []);
    }
    for (const change of [
        h => h.health.current = 600,
        h => h.bowAimBars.push({left:675,y:300,width:78}),
        h => h.hostileDirectionArrow = true,
    ]) {
        const attempt = await aim({change(o) { if (o.hud.sight) change(o.hud); }});
        assert.ok(!attempt.keys.includes('VK_LBUTTON'));
    }
});

test('check again at the instant Amber releases the mouse', async () => {
    for (const atRelease of [{spot:null},{spot:briars},{sight:false},{bars:[{}]}]) {
        const keys = [];
        await assert.rejects(aim({keys,atRelease}),/fresh view/);
        assert.deepEqual(keys,['VK_2','VK_R','VK_R','VK_3']);
    }

    const keys = [];
    await assert.rejects(aim({keys,beforeInput(key,view) {
        if (key === 'VK_LBUTTON') view.hud.captureStamp.capturedAt -= 2000;
    }}),/fresh view/);
    assert.deepEqual(keys,['VK_2','VK_R','VK_R','VK_3']);
    assert.deepEqual((await aim({budget:5000})).keys,[]);
});


test('recognizes that Kaeya is back even when the benched Amber fades out', () => {
    const rows = [{"text":"2","x":1856,"y":353,"width":33,"height":29},{"text":"Kaeya","x":1667,"y":444,"width":83,"height":31},{"text":"Q","x":1807.3333333333333,"y":1040,"width":21.333333333333332,"height":11.333333333333334}];
    const kaeya = ocr => party.party({hud:{health:{max:4015}},ocr},'Kaeya',true);
    assert.ok(!party.party({hud:{health:{max:4015}},ocr:rows},'Kaeya'));
    assert.equal(kaeya(rows),true);
    for (const label of rows)
        assert.equal(kaeya(rows.filter(r=>r!==label)),false);
});


test('recognize Amber when she lowers her bow on the ledge', () => {
    for (const rows of [[{"text":"Amber","x":1657,"y":349,"width":85,"height":34},{"text":"2","x":1858,"y":353,"width":29,"height":27},{"text":"Kaeya","x":1688,"y":434,"width":79,"height":37},{"text":"3","x":1856,"y":445,"width":33,"height":27},{"text":"R","x":1588,"y":1024,"width":29,"height":29}],[{"text":"Amber","x":1659,"y":348,"width":83,"height":36},{"text":"2","x":1858,"y":353,"width":29,"height":27},{"text":"Kaeya","x":1690,"y":435,"width":72,"height":34},{"text":"3","x":1856,"y":445,"width":33,"height":27},{"text":"R","x":1588,"y":1024,"width":29,"height":29}]]) {
        const active = ocr => party.party({hud:{health:{max:1809}},ocr},'Amber',true);
        assert.equal(active(rows),true);
        for (const label of ['R','3'])
            assert.equal(active(rows.filter(r=>r.text!==label)),false);
    }
});

test('wait when the party name is moving after a switch', async () => {
    const moving = [{"text":"Amber","x":1657,"y":346,"width":84,"height":35},{"text":"2","x":1860,"y":357,"width":23,"height":21},{"text":"Kaeya","x":1689,"y":433,"width":76,"height":36},{"text":"3","x":1856,"y":445,"width":33,"height":27},{"text":"R","x":1588,"y":1024,"width":29,"height":29}];
    const still = [{"text":"Amber","x":1662,"y":355,"width":75,"height":23},{"text":"Kaeya","x":1688,"y":434,"width":79,"height":37},{"text":"2","x":1806,"y":451,"width":11,"height":13},{"text":"3","x":1856,"y":445,"width":33,"height":27},{"text":"R","x":1588,"y":1026,"width":29,"height":25}];
    let frames = 0;
    const shot = await aim({change(o) {
        if (!o.hud.sight && o.hud.health.max === 1809)
            o.ocr = frames++ ? still : moving;
    }});
    assert.deepEqual(shot.keys,['VK_2','VK_R','VK_LBUTTON','VK_R','VK_3']);
    assert.ok(frames >= 2);
});
