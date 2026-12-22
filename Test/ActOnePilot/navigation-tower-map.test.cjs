const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const c={};
vm.runInNewContext(fs.readFileSync('BetterGenshinImpact/User/JsScript/ActOnePilot/bgi.js','utf8'),c);
const account=require('./act-two-hideout-low-rock.fixture.json').ocr.filter(r=>r.x>1600&&r.y>1020&&/\d{9}/.test(r.text));
const o={
    session:'rock',frameId:26,map:{map:'Teyvat',x:-1172.53,y:2187.38},
    hud:{world:true,climbing:true,groundControls:false,health:{current:3959,max:4015},enemyBars:[],objectives:[],
        captureStamp:{source:'game-capture-start',session:'rock',frameId:26,capturedAt:1000}},
    ocr:[...account,{text:'X',x:1594,y:1022},{text:'Space',x:1680,y:1024}]
};
const opens=(source,now=1250)=>c.towerRoadClimbMap(source,now,'rock');

test('the map escape also allows opening inventory, its first step',()=>{
    assert(c.actOneWorldInventoryPauseReady(o,1030,'rock'));
    assert(!c.actOneWorldInventoryPauseReady(o,1030));
    assert(!c.actOneWorldInventoryPauseReady(o,1030,'other'));
    assert(!c.actOneWorldInventoryPauseReady({...o,hud:{...o.hud,tutorialStep:true}},1030,'rock'));
});
test('the tower road permits opening the map from a fresh healthy climb at partial HP',()=>assert(opens(o)));
test('another wall, account, capture or scene does not authorize the shortcut',()=>{
    for(const edit of [{session:'old'},{mapPositionInherited:true},{map:{...o.map,x:-1181}},
        {ocr:o.ocr.slice(1)},{ocr:o.ocr.slice(0,-1)}])assert(!opens({...o,...edit}));
    for(const edit of [{climbing:false},{health:{current:3500,max:4015}},{enemyBars:[{}]},{auto:true},
        {captureStamp:{...o.hud.captureStamp,frameId:25}}])assert(!opens({...o,hud:{...o.hud,...edit}}));
    assert(!opens(null));
    assert(!opens(o,999));
    assert(!opens(o,2001));
});
