const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const bgi = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/bgi.js');
const packageDir = path.resolve(__dirname, '../../BetterGenshinImpact/User/JsScript/ActOnePilot');
const row=(text,x,y,width=101,height=20)=>({text,x,y,width,height});
async function adapterHealth({full='369/1055',primary='369/1053',left='369',right='1055',narrowLeft=left,fillEdge,prompt,noRow,readDigits}) {
  const cropRows={health: [row(primary,5,5,280,50)],left:[row(left,5,5,80,45)],narrowLeft:[row(narrowLeft,5,5,80,45)],right:[row(right,5,5,80,45)]};
  const fullRows=[row(full,906,1001,101,20),row('E',1700,1015,30,20),row('Q',1760,1015,30,20)];
  if(noRow)fullRows.shift();
  if(prompt)fullRows.push(prompt);
  const context={Date:class extends Date{static now(){return 2000000;}},
    genshin:{isRemoteDesktopSession:true,windowsSessionId:7,isGameForeground:true,getPositionFromMap:()=>({x:-1640,y:2159}),getCameraOrientation:()=>0},
    file:{isExists:()=>false,readTextSync:p=>fs.readFileSync(path.join(packageDir,p),'utf8'),writeTextSync:()=>true,writeImageSync:()=>true},
    RecognitionObject:{Ocr:()=>({})},
    ImageRegion:class{constructor(mat){this.mat=mat;this.width=1920;this.height=1080;}findMulti(){const found=(this.mat&&this.mat.cropKey?cropRows[this.mat.cropKey]:fullRows).map(r=>({...r}));found.count=found.length;return found;}dispose(){}},
    OpenCvSharp:{OpenCvSharp:{Scalar:class{},Cv2:{countNonZero:mask=>mask.pixels},Size:class{constructor(w,h){this.width=w;this.height=h;}}}},
    captureGameRegion:()=>({width:1920,height:1080,srcMat:{},findMulti:()=>{const found=fullRows.map(r=>({...r}));found.count=found.length;return found;},deriveCrop:(x,y,w,h)=>({srcMat:{
      inRange:()=>{
        if(fillEdge===undefined)throw new Error('No color available');
        assert.deepEqual([y,h],[1009,3]);
        return {pixels:h*Math.max(0,Math.min(x+w,fillEdge)-Math.max(x,807)),dispose(){}};
      },
      resize:()=>({cropKey:x===900?'health':x===905?'narrowLeft':x===893?'left':'right'})},dispose(){}}),dispose(){}}),
    sleep:async()=>{},click:()=>{},log:{info(){}}};
  vm.runInNewContext(fs.readFileSync(path.join(packageDir,'bgi.js'),'utf8'),context);
  if(readDigits)context.actOneWalkingHp=readDigits;
  const adapter=context.createActOneAdapter(7);adapter.beginMission({mission:'observe',session:'hp',createdAt:2000000});
  return adapter.observe('hp',1);
}
test('keep party portraits out of the interaction menu',async()=>{
  const portrait=row('F',1754,415,68,80);
  for(const [r,visible] of [[portrait,false],[row('F',1094,518),true],
      [row('F',1214,650),true],[row('Teleport Waypoint',1453,510),true]]) {
    assert.equal((await adapterHealth({prompt:r})).hud.interact,visible);
  }
});
test('the two missing digits at the guild must agree with this frame’s health bar',async()=>{
    const image={full:'15/4015',primary:'4015/4015',left:'4015',right:'4015',fillEdge:1111};
    const {hud}=await adapterHealth(image);
    assert.equal(hud.health?.current,4015);
    assert.equal(hud.healthDiagnostic.decision,'scaled-and-fill-agree');
    for(const change of [
        {fillEdge:1080},{fillEdge:880},{fillEdge:1200},{fillEdge:undefined},
        {full:'5/4015'},{full:'16/4015'},{left:'3015'},{right:'4016'}
    ]) {
        assert.equal((await adapterHealth({...image,...change})).hud.health,null,JSON.stringify(change));
    }
    const injured=await adapterHealth({...image,left:'15',primary:'15/4015',fillEdge:808});
    assert.equal(injured.hud.health.current,15);
    assert.equal(injured.hud.lowHealth,true);
});

test('require the measured green fill if full-screen OCR drops a leading HP digit',async()=>{
  const image={full:'959/4015',primary:'3959/4015',left:'3959',right:'4015',fillEdge:1109};
  const {hud}=await adapterHealth(image);
  assert.equal(hud.health?.current,3959);
  assert.equal(hud.health?.max,4015);
  assert.equal(hud.healthDiagnostic.decision,'scaled-and-fill-agree');
  for(const change of [{fillEdge:880},{fillEdge:1080},{fillEdge:1200},{fillEdge:undefined},
                        {primary:'3759/4015'},{right:'4016'},{full:'959/4016'},{full:'1959/4015'}]){
    assert.equal((await adapterHealth({...image,...change})).hud.health,null);
  }
});
test('numeric halves may rescue a low full-frame HP row only when both readings agree exactly',()=>{
 const full=[row('369/1055',906,1001)];
 assert.deepEqual(bgi.corroboratedFullHealth(full,[row('369',0,0)],[row('1055',0,0)]),full[0]);
 assert.equal(bgi.corroboratedFullHealth(full,[row('368',0,0)],[row('1055',0,0)]),null);
 assert.equal(bgi.corroboratedFullHealth(full,[row('369',0,0),row('369',0,0)],[row('1055',0,0)]),null);
});
test('adapter falls through conflicting scaled HP OCR when independent halves agree with the full row',async()=>{
 const o=await adapterHealth({});
 assert.deepEqual(JSON.parse(JSON.stringify(o.hud.health)),{current:369,max:1055});assert.equal(o.hud.world,true);
 assert.deepEqual(JSON.parse(JSON.stringify(o.hud.healthDiagnostic)),{fullRow:['369/1055'],primary:['369/1053'],left:['369'],right:['1055'],decision:'halves-agree-after-primary-conflict'});
});
test('adapter fails closed when either independent HP half disagrees with full-frame OCR',async()=>{
 const o=await adapterHealth({right:'1054'});
 assert.equal(o.hud.health,null);assert.equal(o.hud.world,false);
 assert.deepEqual(JSON.parse(JSON.stringify(o.hud.healthDiagnostic)),{fullRow:['369/1055'],primary:['369/1053'],left:['369'],right:['1054'],decision:'conflict-halves-disagree-or-missing'});
});

test('slash-contaminated HP needs an independently read narrower crop and matching maximum',async()=>{
 for(const [narrowLeft,right,accepted] of [['477','1363',true],['476','1363',false],['4771','1363',false],['477','1362',false]]){
  const o=await adapterHealth({full:'477/1363',primary:'1477/1363',left:'4771',right,narrowLeft});
  assert.deepEqual(o.hud.health?JSON.parse(JSON.stringify(o.hud.health)):null,accepted?{current:477,max:1363}:null);
 }
});

test('missing full HP row can use two valid independent halves without copying or trimming failed OCR',async()=>{
 const o=await adapterHealth({full:'',primary:'1477/1363',left:'4771',right:'1363',narrowLeft:'477'});
 assert.deepEqual(JSON.parse(JSON.stringify(o.hud.health)),{current:477,max:1363});
 const bad=await adapterHealth({full:'',primary:'1477/1363',left:'4771',right:'1363',narrowLeft:'4771'});assert.equal(bad.hud.health,null);
});

test('only an absent HP row needs the new read',async()=>{
  const full={full:'4015/4015',primary:'4015/4015'};
  const skip=()=>assert.fail('Unexpected second read');
  const capture=await adapterHealth({...full,readDigits:skip});
  await adapterHealth({full:'15/4015',readDigits:skip});
  await adapterHealth({full:'illegible',readDigits:skip});

  const digits=row(full.primary,900,1000,120,21);
  const first=await adapterHealth({...full,noRow:true,readDigits:()=>digits});
  assert.equal(first.hud.health.current,4015);
  assert.equal(first.hud.health.max,4015);
  assert.equal(first.hud.healthDiagnostic.decision,'digits-and-fill');
  assert.equal(first.timings.ocrReadCount,capture.timings.ocrReadCount);

  // Recover an actual damage value via OCR after a miss.
  const second=await adapterHealth({noRow:true,primary:'4002/4015',readDigits:()=>null});
  assert.equal(second.hud.health.current,4002);
  assert.equal(second.timings.ocrReadCount,first.timings.ocrReadCount+1);
});
