const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),context={};
vm.runInNewContext(fs.readFileSync('BetterGenshinImpact/User/JsScript/ActOnePilot/bgi.js','utf8'),context);
const o=require('./exploration-climb-map.fixture.json');
const r={step:'actTwoWorldMap',session:o.session},clock={now:()=>o.timestamp};
const check=(source,request,time)=>context.explorationClimbMapReady(source,request,time.now());
test('recorded exploration climb permits only a map escape with no coordinate exception',()=>{assert(check(o,r,clock));assert(check({...o,map:{...o.map,x:-1300,y:2600}},r,clock));for(const step of ['actTwoField','actTwoCharacter','actTwoJournalOpen'])assert(!check(o,{...r,step},clock));});
test('climb-map recovery fails closed on stale state, identity, non-climb controls, objectives or threats',()=>{for(const p of [{session:'wrong'},{timestamp:o.timestamp-1001},{timestamp:o.timestamp+1},{ocr:[]},{map:{...o.map,x:-1601}},{hud:{...o.hud,world:false}},{hud:{...o.hud,groundControls:true}},{hud:{...o.hud,climbing:false}},{hud:{...o.hud,choice:true}},{hud:{...o.hud,health:{current:4014,max:4015}}},{hud:{...o.hud,enemyBars:[{}]}},{hud:{...o.hud,objectives:['unrelated quest']}}])assert(!check({...o,...p},r,clock));});
