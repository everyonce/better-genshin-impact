const test = require('node:test');
const assert = require('node:assert/strict');
const mission = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/mission.js');

function climb() {
    return {session:'city',frameId:163,timestamp:1000,map:{map:'Teyvat',x:-836.08,y:2198.67},
        hud:{world:true,groundControls:false,climbing:true,enemyBars:[],health:{current:3649,max:4015}},
        ocr:[{text:'UID: 693306810',x:1680,y:1048},{text:'X',x:1594,y:1022},{text:'Space',x:1680,y:1024}]};
}

function run(entry, scene, template=true, expectedLandmark=null) {
    let clock=1000, frame=163;
    const calls=[];
    const api={now:()=>clock, sleep:async ms=>{clock+=ms;}, releaseCityStair:async(o,check,landmark)=>{
        assert.equal(landmark,expectedLandmark);
        assert.equal(o,entry);check();
        if(!template)throw Error('Stair tread template missing');
        calls.push('X');
    }};
    return {calls,result:mission.runQuestStep('cityStairRelease',entry,api,async()=>{
        return {...scene,frameId:++frame,timestamp:clock};
    })};
}

test('the guild railing needs the visible shopkeeper, local pose and a confirmed landing',async()=>{
    const input=climb();
    Object.assign(input.map,{x:-902.56,y:2250.83});
    input.ocr.push({text:'Marjorie',x:1034,y:675});
    const ground={...input,hud:{...input.hud,climbing:false,groundControls:true}};
    const ok=run(input,ground,true,'Marjorie');
    assert.equal((await ok.result).status,'completed');
    assert.deepEqual(ok.calls,['X']);
    for(const edit of [v=>v.ocr.pop(),v=>v.map.x-=5,v=>v.hud.interact=true]){
        const v=structuredClone(input);
        edit(v);
        const denied=run(v,ground,true,'Marjorie');
        await assert.rejects(denied.result);
        assert.deepEqual(denied.calls,[]);
    }
});

test('a single release requires two distinct local grounded frames',async()=>{
    const input=climb(),ground={...input,hud:{...input.hud,climbing:false,groundControls:true}};
    const run1=run(input,ground);
    assert.deepEqual((await run1.result).groundedFrames,[164,165]);
    assert.deepEqual(run1.calls,['X']);
    for(const terminal of [input,{...ground,map:{...ground.map,x:-830}},
            {...ground,hud:{...ground.hud,health:{current:3500,max:4015}}}]) {
        const testCase=run(input,terminal);
        assert.equal((await testCase.result).status,'stopped');
        assert.deepEqual(testCase.calls,['X']);
    }
});

test('stale, misplaced, contradictory, or visually unsupported sources consume no key',async()=>{
    const sample=climb();
    for(const changed of [{timestamp:-1},{map:{...sample.map,y:2210}},{ocr:sample.ocr.slice(0,2)},
            {ocr:[...sample.ocr,{text:'UID: 123456789',x:1690,y:1055}]},
            {hud:{...sample.hud,choice:true}},{hud:{...sample.hud,enemyBars:[{}]}}]) {
        const a=run({...sample,...changed},sample);
        await assert.rejects(a.result);assert.deepEqual(a.calls,[]);
    }
    const reject=run(sample,sample,false);
    await assert.rejects(reject.result);assert.deepEqual(reject.calls,[]);
});

test('confirm the landing at the notch in either light', () => {
    const loaded = [];
    const dispose = x => x.live = false;
    const ctx = {
        file:{
            readImageMatSync(path) {
                assert.ok(!loaded.some(mat => mat.live));
                const mat = {path,live:true};
                loaded.push(mat);
                return mat;
            }
        },
        RecognitionObject:{
            TemplateMatch:mat => ({mat, templateImageGreyMat:{}})
        }
    };
    const path = require.resolve('../../BetterGenshinImpact/User/JsScript/ActOnePilot/bgi.js');
    require('node:vm').runInNewContext(require('node:fs').readFileSync(path,'utf8'),ctx);

    function sees(match) {
        const img = {
            findMulti(ro) {
                assert.ok(ro.threshold >= .9 && ro.use3Channels === false);
                return ro.mat.path === match ? {0:{}, count:1} : {count:0};
            }
        };
        const result = ctx.actOneSeesLedge(img,'hutNotch',dispose);
        assert.ok(!loaded.some(mat => mat.live));
        return result;
    }

    assert.ok(sees('assets/grass-at-the-notch-in-sun.png'));
    assert.equal(loaded.length,1);
    assert.ok(sees('assets/grass-below-the-notch.png'));
    assert.equal(loaded.length,3);
    assert.ok(!sees('assets/hill-ledge.png'));
});

for (const [name, x, y, cameraAngle] of [
    ['hillLedge', -1484.09, 2114.08, 19],
    ['hutNotch', -1493.32, 2161.59, 90.5]
]) {
    test('confirm the ' + name + ' before dismounting', async () => {
        const onWall = climb();
        Object.assign(onWall.map, {x, y, cameraAngle});
        const landed = {...onWall, hud: {...onWall.hud, climbing: false, groundControls: true}};
        const attempt = (visible = true) => run(onWall, landed, visible, name);

        const ok = attempt();
        assert.deepEqual((await ok.result).groundedFrames, [164, 165]);
        assert.deepEqual(ok.calls, ['X']);

        const missing = attempt(false);
        await assert.rejects(missing.result);
        assert.deepEqual(missing.calls, []);

        onWall.map.cameraAngle += 15;
        const turned = attempt();
        await assert.rejects(turned.result);
        assert.deepEqual(turned.calls, []);
    });
}
