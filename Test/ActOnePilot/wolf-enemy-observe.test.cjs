const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const packageDir=path.resolve(__dirname,'../../BetterGenshinImpact/User/JsScript/ActOnePilot');
const source=fs.readFileSync(path.join(packageDir,'bgi.js'),'utf8');
const row=(text,x,y,width=50,height=20)=>({text,x,y,width,height});

// Compute 8-connected component bounds from the exact threshold pixels in a replay tile.
function tileComponents(pixels,w,h){
  const remaining=new Set(pixels),components=[];
  while(remaining.size){
    const first=remaining.values().next().value,stack=[first];
    remaining.delete(first);
    let left=w,top=h,right=0,bottom=0;
    while(stack.length){
      const at=stack.pop(),x=at%w,y=Math.floor(at/w);
      left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
      for(let yy=Math.max(0,y-1);yy<=Math.min(h-1,y+1);yy++){
        for(let xx=Math.max(0,x-1);xx<=Math.min(w-1,x+1);xx++){
          const i=yy*w+xx;if(remaining.delete(i))stack.push(i);
        }
      }
    }
    components.push({x:left,y:top,width:right-left+1,height:bottom-top+1});
  }
  return components;
}

async function observeStep(step, missionName='questStep', options={}) {
  // Frame 66 bar bounds are x=651..812, y=364..377. A bar pixel is RGB(255,90,90),
  // or BGR(90,90,255), which must survive the detector color threshold.
  const fullRows=options.rows||[row('Lv. 5',690,330,82,25),row('626/1427',910,1000,100,25),row('E',1700,1015,30,20)];
  const bar={x:301,y:264,width:161,height:14};
  let enemyScans=0,now=2000000,groundScans=0;
  const context={
    host:{toSingle:v=>v},
    Date:class extends Date{static now(){return now;}},
    genshin:{isRemoteDesktopSession:true,windowsSessionId:7,isGameForeground:true,getPositionFromMap:options.locate||(()=>options.map||null),getCameraOrientation:()=>options.bearing??0},
    file:{readImageMatSync:name=>{
      assert.equal(name,'assets/amber-burst-ready-field.png');
      return {resize:size=>size};
    },isExists:()=>false,readTextSync:p=>fs.readFileSync(path.join(packageDir,p),'utf8'),writeTextSync:()=>true,writeImageSync:()=>true},
    RecognitionObject:{TemplateMatch:(mat,x,y,w,h)=>({mat,x,y,w,h}),Ocr:(x=0,y=0,w=1920,h=1080)=>({x,y,w,h})},
    ImageRegion:class{
      constructor(mat){this.mat=mat;this.width=1920;this.height=1080;}
      findMulti(){const rows=this.mat&&this.mat.levelCrop?(options.railSample?.labels||[]).map(r=>({...r})):this.mat&&this.mat.healthCrop?[row(options.health||'626/1427',30,25,150,30)]:(options.readStrip?.(this.mat)||[]);rows.count=rows.length;return rows;}
      dispose(){}
    },
    OpenCvSharp:{OpenCvSharp:{
      Size:class{constructor(w,h){this.width=w;this.height=h;}},
      Scalar:class{constructor(a,b,c){this.values=[a,b,c];}},
      ColorConversionCodes:{BGR2GRAY:6},
      Mat:class{inRange(lo,hi){assert.equal(lo.values[0],20);assert.equal(hi.values[0],255);return this;}
        findContoursAsArray(){assert.equal(this.combined,true);return options.railSample?.contours||[];}
        dispose(){}},
      RetrievalModes:{External:0},ContourApproximationModes:{ApproxSimple:0},
      Cv2:{subtract:options.railSample?(outside,center,out)=>{
          const r=options.railSample.red,cx=r.x+r.width,cy=Math.round(r.y+r.height/2),gap=Math.ceil(r.height/2)+3;
          assert.deepEqual([center.x,center.y,center.w,center.h],[cx,cy-1,155,3]);
          assert.equal(outside.x,cx);assert.equal(Math.abs(outside.y-center.y),gap);out.offset=outside.y-center.y;
        }:undefined,bitwiseAnd:options.railSample?(up,down,out)=>{assert(up.offset<0&&down.offset>0);out.combined=true;}:undefined,
        boundingRect:c=>c,contourArea:c=>options.area===undefined?c.area===undefined?Math.max(0,((c.width||c.Width)-1)*((c.height||c.Height)-1)):c.area:options.area,
        countNonZero:mask=>mask.pixelCount!==undefined?mask.pixelCount:mask.flameCount===undefined?(options.redPixels??100):mask.flameCount}
    }},
    captureGameRegion:()=>({width:1920,height:1080,srcMat:{},
      findMulti:roi=>{
        if(roi?.mat){
          const matches=options.hits||[];return Object.assign({},matches,{count:matches.length});
        }
        const rows=fullRows.filter(r=>!roi||r.x>=roi.x&&r.y>=roi.y&&r.x<roi.x+roi.w&&r.y<roi.y+roi.h).map(r=>({...r}));rows.count=rows.length;return rows;},
      deriveCrop:(x,y,w,h)=>({srcMat:{
        inRange:(low,high)=>{
          const tile=(options.terrainTiles||[]).find(t=>x>=t.x&&y>=t.y&&x+w<=t.x+t.w&&y+h<=t.y+t.h);
          if(tile){
            const pixels=[];
            for(let j=y;j<y+h;j++)for(let i=x;i<x+w;i++){
              const k=3*((j-tile.y)*tile.w+i-tile.x);
              if([tile.rgb[k+2],tile.rgb[k+1],tile.rgb[k]].every((v,c)=>v>=low.values[c]&&v<=high.values[c]))pixels.push((j-y)*w+i-x);
            }
            return {pixelCount:pixels.length,findContoursAsArray:()=>tileComponents(pixels,w,h),dispose(){}};
          }
          if(x===350&&y===100) enemyScans++;
          const bgr=[90,90,255];
          const pixelPass=bgr.every((v,i)=>v>=low.values[i]&&v<=high.values[i]);
          if(x===0&&y===30)groundScans++;
          // Replay retained threshold pixels for the solid-core boundary; OCR and inputs stay inert.
          const sample=options.solidPixels;
          let pixelCount;
          if(sample&&x>=sample.x&&y>=sample.y&&x+w<=sample.x+sample.width&&y+h<=sample.y+sample.height){
            pixelCount=0;
            for(let py=y;py<y+h;py++)for(let px=x;px<x+w;px++)pixelCount+=sample.rows[py-sample.y][px-sample.x]==='1'?1:0;
          }
          return {pixelCount,flameCount:w===25&&h===10?(options.flameCounts?.[y]??0):undefined,findContoursAsArray:()=>{
            if(sample&&x===sample.x&&y===sample.y+sample.coreStartRow&&w===sample.width&&h===sample.coreRows)
              return options.coreContours??[{x:0,y:0,width:w,height:h,area:sample.coreArea}];
            if(options.trailSample||options.railSample){
              const {red,gold}=options.trailSample||options.railSample;
              if(pixelPass&&(x===350&&y===100||x===0&&y===30))return [{...red,x:red.x-x,y:red.y-y}];
              const rgb=[255,209,126],bgr=[rgb[2],rgb[1],rgb[0]];
              if(bgr.every((v,i)=>v>=low.values[i]&&v<=high.values[i])&&gold&&
                 gold.x>=x&&gold.y>=y&&gold.x+gold.width<=x+w&&gold.y+gold.height<=y+h)
                return [{...gold,x:gold.x-x,y:gold.y-y}];
            }
            if(x===0&&y===30){if(options.detectorError)throw Error('inert detector failure');
              return Object.hasOwn(options,'contours')?options.contours:[];}
            return x===350&&y===100&&pixelPass?(sample?[{x:sample.x-x,y:sample.y-y,width:sample.width,height:sample.height,area:sample.outerArea}]:[bar]):[];
          },dispose(){}};
        },
        cvtColor:()=>({x,y,w,h,dispose(){}}),
        resize:()=>({origin:[x,y],healthCrop:x===900&&y===990,levelCrop:w===130&&h===24})
      },dispose(){}}),dispose(){}}),
    sleep:async()=>{},click:()=>{},log:{info(){}}
  };
  if(options.adviser){
    // In-memory same-user mailboxes for the real adapter. Normal script reads use the existing fixture boundary.
    const read=context.file.readTextSync,write=context.file.writeTextSync,files=options.adviser.files;
    if(options.adviser.clock){
      const clock=options.adviser.clock;
      context.keyDown=k=>clock.inputs.push([k,'down',now]);
      context.keyUp=k=>clock.inputs.push([k,'up',now]);
      context.sleep=async ms=>{now+=ms;clock.tick(now,files,context);};
    }
    context.file.readTextSync=p=>p.endsWith('quest-adviser-latest.json')?(files.latest||'null'):read(p);
    context.file.writeTextSync=(p,data)=>{
      if(p.endsWith('quest-adviser-context.json'))files.context=JSON.parse(data);
      return write(p,data);
    };
  }
  if(options.pngDelay)context.file.writeImageAsync=async()=>{now+=options.pngDelay;return true;};
  if(options.measuredWrite)context.file.writeImageWithTimingAsync=async()=>options.measuredWrite;
  if(options.locateImage){
    context.genshin.supportsCapturedMiniMap=true;
    context.genshin.getPositionFromImage=options.locateImage;
    context.genshin.getCameraOrientationFromImage=()=>0;
    context.ActOneMission=require(path.join(packageDir,'mission.js'));
  }
  vm.runInNewContext(source,context);
  const adapter=context.createActOneAdapter(7,options.adviser?{gpuAdviserIdentity:options.adviser.identity}:
    options.inventoryUiOnly?{inventoryUiOnlyV1:true}:undefined);
  if(!options.idle)adapter.beginMission({mission:missionName,step,session:'test',createdAt:2000000,...options.request});
  if(options.rotationEvent)adapter.events().push(options.rotationEvent);
  const observation=await adapter.observe('test',66,options.published,options.hints);
  if(options.adviser)return options.adviser.inspect(adapter,observation);
  return {bars:JSON.parse(JSON.stringify(observation.hud.enemyBars)),enemyScans,groundScans,
    observation:JSON.parse(JSON.stringify(observation))};
}

test('all Wolf trial movement, look, info, pause, and continue observations retain the saved-frame Lv.5 bar', async()=>{
  // Frame 66 is WolfLookRight. Bounds are x=651..812, y=364..377; a bar pixel is RGB(255,90,90), BGR(90,90,255).
  const expected=[{x:731.5,y:371,width:161,height:14}];
  for(const step of ['wolfAdvance','wolfLookRight','wolfLookLeft','wolfLookDown','wolfLookUp','wolfInfo','wolfPause','wolfContinue','wolfForwardFine','wolfCombat','wolfOpeningDialogue']) {
    const result=await observeStep(step);
    assert.deepEqual(result.bars,expected,step);
    assert.equal(result.enemyScans,1,step);
  }
});

test('level-five enemy scan stays scoped away from Wolf entrance and unrelated quest requests',async()=>{
  for(const step of ['wolfEntryApproach','falconForward']) {
    const result=await observeStep(step);
    assert.deepEqual(result.bars,[]);
    assert.equal(result.enemyScans,0,step);
  }
  const unrelated=await observeStep('wolfLookRight','navigation');
  assert.deepEqual(unrelated.bars,[]);
  assert.equal(unrelated.enemyScans,0);
});

// Exercise the complete observer with inert native image/OCR boundaries, never an input actor.
const groundRows=()=>[row('4015/4015',910,1000,100,25),row('E',1700,1015,30,20),row('UID: 693306810',1690,1050,180,25)];
const groundOptions=()=>({rows:groundRows(),health:'4015/4015',map:{x:-1325.4,y:2565.19}});
const measure=options=>observeStep(undefined,'observe',{...groundOptions(),...options});


test('after talking to Katheryne, match the returning minimap near the verified counter', async () => {
  const point={map:'Teyvat',x:-914.5,y:2233.24};
  const counter={map:point,session:'test',frameId:50,timestamp:1998000,hud:{health:{current:4015,max:4015}}};
  const scene={...groundOptions(),map:{...point,x:-914.22}};
  const expectedUid = scene.rows.find(r=>r.text.startsWith('UID')).text.match(/\d+/)[0];

  for (const [label, {change={}, anchor=counter, local=scene.map, searched=false}] of Object.entries({
    success: {searched:true},
    missed: {searched:true, local:null},
    distant: {searched:true, local:{...point,x:-905}},
    invalid: {searched:true, local:{x:NaN}},
    exception: {searched:true, local:new Error('Map hidden')},
    player: {change:{expectedUid:'000000001'}},
    npc: {change:{talkTo:'Timaeus'}},
    expired: {change:{deadlineMs:1000}},
    prior: {change:{expectedFrameId:51}},
    session: {anchor:{...counter,session:'another'}},
    damaged: {anchor:{...counter,hud:{health:{current:4016,max:4016}}}},
    ordinary: {anchor:null}
  })) {
    const calls=[];
    const obs=await observeStep(undefined,'dialogue',{
      ...scene,hints:{counter:anchor},
      request:{talkTo:'Katheryne',expectedFrameId:49,createdAt:1980000,deadlineMs:60000,expectedUid,...change},
      locateImage(image,map,...xy) {
        assert.equal(image.width,1920);
        assert.equal(map,'Teyvat');
        calls.push(xy);
        if(!xy.length)return scene.map;
        if(local instanceof Error)throw local;
        return local;
      },
      adviser:{identity:{expectedUid},files:{},inspect:(_adapter,frame)=>frame}
    });
    assert.deepEqual(calls,[...(searched?[[point.x,point.y]]:[]),...(label==='success'?[]:[[]])],label);
    assert.equal(obs.map?.x,scene.map.x,label);
    assert.equal(obs.timings.mapDiagnostic?.mode==='local-counter-match',label==='success',label);
  }
});

test('check an account label first seen in the enlarged control strip',async()=>{
  for(const digits of ['000000001','000000002']){
    const found=await measure({rows:groundRows().slice(0,1),
      adviser:{files:{},identity:{expectedUid:'000000001'},inspect:(_,v)=>v.ocr.filter(r=>r.text==='000000001')},
      readStrip({origin}){
        switch(String(origin)){
          case '1520,985': return [row('UD:000000001',484,202,538,38)];
          case '1734,1040': return [row(digits,5,37,378,38)];
        }
      }
    });
    assert.equal(found.length,digits==='000000001'?1:0);
  }
});

test('search near the last ground fix while standing between patrol legs',async()=>{
  const now=2000000, anchor={x:-906.8,y:2208.13,map:'Teyvat'};
  const session='test',frameId=65;
  async function run(edit,nearby){
    const captureStamp={session,frameId,source:'game-capture-start',capturedAt:now-2000};
    const published={session,frameId,timestamp:now-1200,ocr:groundRows(),map:anchor,
      hud:{health:{current:4015,max:4015},world:true,groundControls:true,captureStamp}};
    if(edit)edit(published);
    const searches=[];
    const who=groundRows().find(r=>r.text.startsWith('UID: ')).text.slice(5);
    const o=await measure({published,adviser:{files:{},inspect:(_,v)=>v,identity:{expectedUid:who}},
      request:{expectedFrameId:frameId},
      locate(...args){
        searches.push(args);
        return args.length===3?nearby:{...anchor,x:-905};
      }});
    return {searches,x:o.map.x,from:o.timings.mapDiagnostic?.anchorFrameId};
  }
  const local=['Teyvat',anchor.x,anchor.y], global=['Teyvat',0], measured={...anchor,x:-906.77};
  assert.deepEqual(await run(null,measured),{searches:[local],x:measured.x,from:65});
  for(const distant of [null,{...anchor,y:anchor.y+3}]){
    const result=await run(null,distant);
    assert.deepEqual(result,{searches:[local,global],x:-905,from:undefined});
  }
  for(const change of [
    f=>f.session='old', f=>f.hud.world=false, f=>f.frameId--, f=>f.hud.health.current--,
    f=>f.ocr=[], f=>f.hud.captureStamp.capturedAt-=6000
  ])assert.deepEqual((await run(change,measured)).searches,[global]);
});

test('the measured writer must confirm the image was saved before observing',async()=>{
  const elapsedMs={dispatch:3,encode:130};
  const opts={redPixels:0,pngDelay:37};
  const ok=await measure({...opts,measuredWrite:JSON.stringify({saved:true,elapsedMs})});
  assert.deepEqual(ok.observation.timings.screenshotMs,elapsedMs);
  for(const measuredWrite of ['truncated','null','{"saved":"false"}','{"elapsedMs":{}}']){
    await assert.rejects(measure({...opts,measuredWrite}),/PNG write failed/);
  }
});

test('normal explicit ground observe distinguishes measured clear and preserves the capture-start source join',async()=>{
  const x=await measure({redPixels:0,pngDelay:37});
  assert.equal(x.groundScans,1);assert.deepEqual(x.bars,[]);
  assert.deepEqual(x.observation.hud.enemyBarObservation,{version:1,kind:'normal-ground-enemy-observation-v1',state:'clear',
    session:'test',frameId:66,capturedAt:2000000,reason:'no_bar_shaped_components',candidateCount:0,acceptedCount:0});
  assert.equal(x.observation.hud.captureStamp.capturedAt,2000000);
  assert.equal(x.observation.timestamp,2000037);
});

test('normal observe retains a visible rectangular bar even without any tracked objective or level OCR',async()=>{
  const x=await measure({contours:[{x:900,y:152,width:75,height:6}]});
  assert.equal(x.observation.hud.enemyBarObservation.state,'threat');
  assert.equal(x.observation.hud.enemyBarObservation.acceptedCount,1);
  assert.equal(x.bars[0].x,937.5);assert.equal(x.bars[0].y,185);
  assert.deepEqual(x.observation.hud.objectives,[]);
});

test('edge and depleted bar-shaped candidates rejected by level OCR remain ambiguous rather than clear',async()=>{
  for(const contour of [{x:140,y:369,width:76,height:6},{x:920,y:152,width:12,height:6}]){
    const x=await measure({contours:[contour]});
    assert.equal(x.observation.hud.enemyBarObservation.state,'ambiguous');assert.deepEqual(x.bars,[]);
    assert.equal(x.observation.hud.enemyBarObservation.candidateCount,1);
    assert.equal(x.observation.hud.enemyBarDiagnostic.rawCandidates.length,1);
  }
});

test('sparse camp torch outline is diagnostic only; dense or anchored fragments still stop exploration',async()=>{
  // Gate-to-camp frame 76: a flame at (1375.5,180.5) produced 4.5 pixels of contour area in an 11Ã—9 box.
  const torch={x:1370,y:146,width:11,height:9,area:4.5};
  const clear=await measure({contours:[torch],redPixels:38,flameCounts:{185:144,166:0}});
  assert.equal(clear.observation.hud.enemyBarObservation.state,'clear');
  assert.equal(clear.observation.hud.enemyBarDiagnostic.rawCandidates[0].rectangularity,.05625);
  assert.equal(clear.observation.hud.enemyBarObservation.candidateCount,0);
  const flicker={x:1370,y:151,width:9,height:6,area:10};
  const clearFlicker=await measure({contours:[flicker],flameCounts:{188:151,169:0}});
  assert.equal(clearFlicker.observation.hud.enemyBarObservation.state,'clear');
  assert.equal(clearFlicker.observation.hud.enemyBarDiagnostic.flameTips[0].orangePixelsBelow,151);
  // Next camp capture showed two tips simultaneously, including a taller 12-by-14 outline.
  const twoTips=await measure({contours:[{x:1346,y:151,width:12,height:14,area:4.5},{x:1371,y:151,width:12,height:12,area:16.5}],flameCounts:{192:145,173:2,191:123,172:0}});
  assert.equal(twoTips.observation.hud.enemyBarObservation.state,'clear');
  assert.equal(twoTips.observation.hud.enemyBarDiagnostic.flameTips.length,2);
  for(const flameCounts of [{},{185:95,166:0},{185:144,166:100}]){
    const fragment=await measure({contours:[torch],flameCounts});
    assert.equal(fragment.observation.hud.enemyBarObservation.state,'ambiguous');
  }
  const dense=await measure({contours:[{...torch,area:60}],flameCounts:{185:144}});
  assert.equal(dense.observation.hud.enemyBarObservation.state,'ambiguous');
  const tiny=await measure({contours:[{...torch,width:3,height:3,area:0.1}]});
  assert.equal(tiny.observation.hud.enemyBarObservation.state,'ambiguous');
  const horizontal=await measure({contours:[{...torch,width:26,height:5}]});
  assert.equal(horizontal.observation.hud.enemyBarObservation.state,'ambiguous');
  const anchored=await measure({contours:[torch],flameCounts:{185:144},rows:[...groundRows(),row('Lv.6',1355,153,36,16)]});
  assert.equal(anchored.observation.hud.enemyBarObservation.state,'threat');
});

test('native indexed array and Pascal-case rectangle shapes are measured without Array.isArray assumptions',async()=>{
  for(const contours of [{0:{X:900,Y:152,Width:75,Height:6},Length:1},{0:{x:900,y:152,width:75,height:6},length:1}]){
    const x=await measure({contours});assert.equal(x.observation.hud.enemyBarObservation.state,'threat');
  }
});

test('detector exceptions and malformed native shapes never produce measured clear',async()=>{
  for(const options of [{detectorError:true},{contours:null},{contours:{}},{contours:{length:1}},
    {contours:[{x:0,y:0,width:NaN,height:5}]},{contours:[{x:1910,y:10,width:50,height:5}]},
    {contours:[{x:900,y:152,width:75,height:6}],area:NaN},{redPixels:NaN}]){
    const x=await measure(options);assert.equal(x.observation.hud.enemyBarObservation.state,'unavailable');
    assert.equal(x.observation.hud.enemyBarObservation.reason,'detector_result_unavailable_or_rejected');
  }
});

test('color, component and candidate overloads explicitly refuse clear evidence',async()=>{
  for(const options of [{redPixels:100000},{contours:{length:4097}},
    {contours:Array.from({length:65},(_,i)=>({x:400+i*10,y:200,width:5,height:4}))}]){
    const x=await measure(options);assert.equal(x.observation.hud.enemyBarObservation.state,'overloaded');
    assert.deepEqual(x.bars,[]);
  }
});

test('only positively recognized ground receives the new scan; UI, climbing, missing pose and dead HP remain unavailable',async()=>{
  for(const options of [{map:null},{rows:[...groundRows(),row('Space',1700,1015)]},
    {rows:[...groundRows(),row('Auto',100,30)]},{rows:[...groundRows(),row('In Progress',200,40)]},
    {health:'0/4015',rows:groundRows().map(r=>r.text==='4015/4015'?{...r,text:'0/4015'}:r)}]){
    const x=await measure(options);assert.equal(x.groundScans,0);
    assert.equal(x.observation.hud.enemyBarObservation.state,'unavailable');
  }
});

test('inventory-only and passive idle observers retain their existing lightweight contracts',async()=>{
  for(const options of [{inventoryUiOnly:true},{idle:true}]){
    const x=await measure(options);assert.equal(x.groundScans,0);
    assert.equal(x.observation.hud.enemyBarObservation,undefined);
  }
});

test('only explicitly opted-in free exploration requests receive the same per-capture measurement',async()=>{
  const waypoints=[{map:'Teyvat',x:-1325.4,y:2565.19}];
  const x=await observeStep(undefined,'navigation',{...groundOptions(),request:{waypoints,objective:'Explore for Adventure Rank',requireMeasuredGround:true}});
  assert.equal(x.groundScans,1);assert.equal(x.enemyScans,0);
  assert.equal(x.observation.hud.enemyBarObservation.state,'clear');
  for(const request of [{objective:'Explore for Adventure Rank'},{objective:'Explore for Adventure Rank',requireMeasuredGround:'true'},
    {objective:'Go to the exam point',requireMeasuredGround:true}]){
    const old=await observeStep(undefined,'navigation',{...groundOptions(),request:{waypoints,...request}});
    assert.equal(old.groundScans,0);assert.equal(old.observation.hud.enemyBarObservation,undefined);
  }
});

test('the three Gate07 saved-image red components cannot become a clear untracked observation',async()=>{
  // PNG SHA ee643e569596e31af482582b5c412afcdb3f3bb8df4bf19571bdc17f7d93688b.
  // Exact 8-connected BGR-threshold bounds, measured from the original 1920x1080 PNG.
  // Native contour/OCR calls remain inert here; this is not a live recognition qualification.
  const contours=[{x:141,y:369,width:75,height:6},{x:922,y:154,width:64,height:4},{x:437,y:389,width:49,height:5}];
  const x=await measure({contours,redPixels:862});
  assert.equal(x.observation.hud.enemyBarObservation.state,'threat');
  assert.equal(x.observation.hud.enemyBarObservation.candidateCount,3);
  assert.equal(x.observation.hud.enemyBarDiagnostic.rawCandidates[0].x,178.5);
  assert.equal(x.observation.hud.enemyBarDiagnostic.localReads.length,0);
});

test('R63 saved clear scene excludes its small side-HUD fragment but retains the raw detector evidence',async()=>{
  // Shipped OpenCvSharp replay: original top-left (1647,569), 8x7, contour area 17.
  const x=await measure({contours:[{x:1647,y:539,width:8,height:7,area:17}]});
  assert.equal(x.observation.hud.enemyBarObservation.state,'clear');
  assert.equal(x.observation.hud.enemyBarObservation.candidateCount,0);
  assert.equal(x.observation.hud.enemyBarDiagnostic.rawCandidates.length,1);
  assert.equal(x.observation.hud.enemyBarDiagnostic.rawCandidates[0].x,1651);
});

test('travel03 actual native contour geometry preserves all three close hostile bars',async()=>{
  // Original PNG SHA 64a3b5152cc6d87f779b2962cbe6da4b2c1bf22633cb28b15b786f29f3d6aa52.
  // Exact shipped OpenCvSharp contour bounds/areas; y is relative to the new 30px crop origin.
  const contours=[[1167,895,8,5,17],[1154,894,10,6,28],[1408,685,15,10,66.5],
    [1266,567,158,13,1697],[1405,514,109,9,844.5],[772,369,156,12,1654]]
    .map(([x,y,width,height,area])=>({x,y:y-30,width,height,area}));
  const x=await measure({contours,redPixels:5000});
  assert.equal(x.observation.hud.enemyBarObservation.state,'threat');
  assert.equal(x.observation.hud.enemyBarObservation.acceptedCount,3);
  assert.equal(x.observation.hud.enemyBarDiagnostic.rawCandidates.length,6);
  assert.equal(x.observation.hud.enemyBarDiagnostic.localReads.length,0);
});

const solidFixture=require('./enemy-bar-solid-core.fixture.json');
// Public06 frame13: the 67x5 outer component has area176.5; its three solid rows have area128.
const solidOptions=(extra={})=>({solidPixels:structuredClone(solidFixture),contours:[{x:solidFixture.x,y:solidFixture.y-30,width:67,height:5,area:176.5}],...extra});
test('actual anti-aliased Lv6 bar reconstructs measured solid core and preserves original diagnostics',async()=>{
 const x=await measure(solidOptions());const d=x.observation.hud.enemyBarDiagnostic;
 assert.equal(x.observation.hud.enemyBarObservation.state,'threat');assert.equal(x.bars.length,1);
 assert.deepEqual(x.bars[0],{x:1419.5,y:457.5,width:67,height:3,rectangularity:128/132});
 assert.equal(d.rawCandidates[0].height,5);assert.equal(d.rawCandidates[0].rectangularity,176.5/264);
 assert.deepEqual(d.solidCores[0].rowCounts,[19,64,67,64,30]);assert.deepEqual(d.solidCores[0].centralCounts,[19,61,61,61,29]);
 assert.equal(d.solidCores[0].contourArea,128);assert.equal(d.localReads.length,0);
});
test('explicit pack receives measured core while old ordinary combat retains its original result',async()=>{
 const opts={...groundOptions(),...solidOptions()};
 const pack=await observeStep('actTwoFieldCombat','questStep',opts);
 assert.equal(pack.bars[0].rectangularity,128/132);assert.equal(pack.observation.hud.enemyBarDiagnostic.solidCores.length,1);
 const old=await observeStep('actTwoNativeCombat','questStep',opts);
 assert.deepEqual(old.bars,[]);assert.equal(old.observation.hud.enemyBarDiagnostic.solidCores,undefined);
});
test('two solid rows, central holes and separated red rows cannot reconstruct a bar',async()=>{
 for(const mutate of [s=>{s.rows[3]='0'.repeat(67);},s=>{s.rows[2]=s.rows[2].slice(0,30)+'0'+s.rows[2].slice(31);},
  s=>{s.rows=[s.rows[1],'0'.repeat(67),s.rows[1],'0'.repeat(67),s.rows[1]];}]){
  const opts=solidOptions();mutate(opts.solidPixels);const x=await measure(opts);
  assert.equal(x.observation.hud.enemyBarObservation.state,'ambiguous');assert.deepEqual(x.bars,[]);
  assert.deepEqual(x.observation.hud.enemyBarDiagnostic.solidCores,[]);
 }
});
test('short flames, invalid inner contour quality and foreign geometry gain no reconstructed authority',async()=>{
 const short=await measure({contours:[{x:1000,y:300,width:25,height:5,area:30}],solidPixels:solidFixture});
 assert.deepEqual(short.bars,[]);assert.deepEqual(short.observation.hud.enemyBarDiagnostic.solidCores,[]);
 for(const coreContours of [[{x:0,y:0,width:67,height:3,area:20}],[{x:0,y:0,width:20,height:3,area:38}],
  [{x:0,y:0,width:67,height:3,area:128},{x:0,y:0,width:67,height:3,area:128}]]){
  const x=await measure(solidOptions({coreContours}));assert.deepEqual(x.bars,[]);assert.equal(x.observation.hud.enemyBarObservation.state,'ambiguous');
 }
 const malformed=await measure(solidOptions({coreContours:[{x:1,y:0,width:67,height:3,area:128}]}));
 assert.equal(malformed.observation.hud.enemyBarObservation.state,'unavailable');
});

// Same-image OpenCV red contours and gold RGB(255,209,126) spans from Temple public09.
const hitFrames=[
 {frame:22,red:{x:989,y:565,width:4,height:8,area:8},gold:{x:994,y:566,width:62,height:5}},
 {frame:23,red:{x:980,y:577,width:4,height:7,area:10},gold:{x:986,y:577,width:50,height:7}},
 {frame:24,red:{x:968,y:438,width:3,height:6,area:6},gold:{x:972,y:437,width:44,height:7}}
];
const returnedHit={type:'actTwoNativeCombat',chunkIndex:1,actionId:'field-test:rotation:1',finishedAt:1999900,nativeReturned:true};
function damageRead(trailSample,rotationEvent=returnedHit,step='actTwoFieldCombat'){
 return observeStep(step,'questStep',{...groundOptions(),trailSample,rotationEvent,request:{id:'field-test'}});
}
test('post-hit Temple frames retain the depleted target using its adjoining gold contour',async()=>{
 for(const sample of hitFrames){
  const {bars}=await damageRead(sample);
  assert.equal(bars.length,1);const bar=bars[0];
  assert.equal(bar.damageTrail.actionId,returnedHit.actionId);
  assert.equal(bar.damageTrail.remainingRed.width,sample.red.width);
  assert.deepEqual([bar.x,bar.y,bar.width,bar.height],[sample.gold.x+sample.gold.width/2,sample.gold.y+sample.gold.height/2,sample.gold.width,sample.gold.height]);
 }
});
test('a distant or missing trail and a stale, failed, foreign or absent rotation grant no field target',async()=>{
 const sample=hitFrames[0];
 for(const update of [{gold:null},{gold:{...sample.gold,x:1005}},{gold:{...sample.gold,width:8}},
                       {gold:{...sample.gold,area:40}},{gold:{...sample.gold,y:572}}]){
  assert.deepEqual((await damageRead({...sample,...update})).bars,[]);
 }
 for(const event of [null,{...returnedHit,actionId:'other:rotation:1'},{...returnedHit,nativeReturned:false},
                     {...returnedHit,finishedAt:1997400},{...returnedHit,finishedAt:2000001}]){
  assert.deepEqual((await damageRead(sample,event)).bars,[]);
 }
 assert.deepEqual((await damageRead(sample,returnedHit,'actTwoNativeCombat')).bars,[]);
});

test('Kaeya nearly finishes the level-nine guard beside the pot', async () => {
 // Frame 19. A wide and still visibly red segment directly adjoins
 // a 74 by 9 rectangle of solid gold. Neither color alone suffices.
 const gold = {x:1247, y:299, width:74, height:9, area:584};
 const red = {x:1217, y:297, width:29, height:12, area:278.5};
 const [enemy] = (await damageRead({red, gold})).bars;
 assert.equal(enemy.damageTrail.actionId, returnedHit.actionId);
 assert.equal(enemy.damageTrail.remainingRed.width, 29);

 for (const smaller of [null, {...gold, y:292}, {...gold, area:150}])
    assert.ok(!(await damageRead({red, gold:smaller})).bars.length);
 assert.ok(!(await damageRead({red, gold}, {...returnedHit, avatar:'Amber'})).bars.length);
});

// Temple frame 65 replay. Red and rail geometry come from the original capture;
// the local label is the installed V6 model's result on the exact 3x OpenCV crop.
const rail65={red:{x:1428,y:536,width:3,height:6,area:5},
 contours:[{x:1,y:0,width:90,height:3,area:164.5}],
 labels:[row('Lv.6',58,-0,174,72)]};
test('fresh depleted rail and centered exact level identify a live target for route observation and combat entry',async()=>{
 for(const mission of ['observe','questStep']){
  const x=await observeStep(mission==='questStep'?'actTwoFieldCombat':undefined,mission,{...groundOptions(),railSample:rail65});
  assert.equal(x.bars.length,1);const b=x.bars[0];assert.equal(b.width,90);assert.equal(b.x,1477);
  assert.equal(b.rectangularity,164.5/178);assert.equal(b.depletedRail.remainingRed.width,3);assert.equal(b.depletedRail.level.text,'Lv.6');
  if(mission==='observe')assert.equal(x.observation.hud.enemyBarObservation.state,'threat');
 }
});
test('depleted rail needs three contrast rows and an exact same-image centered level',async()=>{
 for(const sample of [{...rail65,labels:[]},{...rail65,labels:[row('Ly.6',58,0,174,72)]},
    {...rail65,labels:[row('Lv.6',155,0,174,72)]},{...rail65,labels:[...rail65.labels,...rail65.labels]},
    {...rail65,contours:[]},{...rail65,contours:[{x:1,y:0,width:90,height:3,area:22.5}]},
    {...rail65,contours:[{x:10,y:0,width:90,height:3,area:170}]},
    {...rail65,contours:[{x:1,y:1,width:90,height:2,area:86}]}]){
  const x=await measure({railSample:sample});assert.equal(x.bars.length,0);
  assert.equal(x.observation.hud.enemyBarObservation.state,'ambiguous');
 }
});

// Return a small crop including the two-pixel rim; no account or screenshot is needed.
function warmStreetCase(x=900){
  const contour={x,y:368,width:5,height:7,area:6},w=9,h=11,rgb=[];
  for(let j=0;j<h;j++)for(let i=0;i<w;i++){
    const inner=i>=2&&i<7&&j>=2&&j<9;
    rgb.push(...(inner&&(i+j)%3===0?[233,108,77]:[222,109,76]));
  }
  return {contour,tile:{x:x-2,y:396,w,h,rgb}};
}
test('sparse warm street texture requires all fringe pixels and a warm surrounding rim',async()=>{
  async function sample(change,rows=groundRows()){
    const {contour,tile}=warmStreetCase();if(change)change(contour,tile);
    return (await measure({contours:[contour],terrainTiles:[tile],rows})).observation.hud;
  }
  const hud=await sample();assert.equal(hud.enemyBarObservation.state,'clear');
  assert.equal(hud.enemyBarDiagnostic.rawCandidates.length,1);assert.equal(hud.enemyBarDiagnostic.candidates,1);
  assert.equal(hud.enemyBarDiagnostic.fieldCandidates.length,0);
  assert.equal(hud.enemyBarDiagnostic.warmTerrain[0].redPixels,hud.enemyBarDiagnostic.warmTerrain[0].warmRedPixels);
  for(const change of [
    (c,t)=>t.rgb.splice(3*(2*t.w+2),3,255,90,90), // A single enemy-health core pixel.
    (c,t)=>{for(let x=0;x<t.w;x++)for(const y of [0,1,t.h-2,t.h-1])t.rgb.splice(3*(y*t.w+x),3,80,80,80);},
    (c,t)=>{c.area=22;}, // Near-solid compact contours remain ambiguous even in a warm environment.
    (c,t)=>{c.width=9;}
  ])assert.equal((await sample(change)).enemyBarObservation.state,'ambiguous');
  const anchored=await sample(null,[...groundRows(),row('Lv. 5',881,359,40,18)]);
  assert.equal(anchored.enemyBarObservation.state,'threat');assert.equal(anchored.enemyBars.length,1);
});
test('the market shelf needs all three rows and no health core or nearby level',async()=>{
  async function scan(change){
    // Three rows of fruit on grey paving. Include a clipped crate at
    // the left of the view and a distant one beside the paving.
    const near=change==='near';
    const x=near?8:change==='warning'?465:620;
    const y=change==='warning'?540:300;
    const tile={x:Math.max(x-28,0),y:y-10,w:340,h:150,rgb:[]};
    const paint=(dx,dy)=>{
      if(dx===0&&dy===0&&change==='core')return [255,90,90];
      if(Math.abs(dx)<8&&Math.abs(dy)<8&&change!=='grey')return [233,104,95];
      if(dx<50&&dy>=15&&dy<60&&change!=='no yellow')return [246,195,40];
      if(dx>120&&dy>10&&dy<45&&change!=='no green')return [90,202,45];
      return [213,208,203];
    };
    for(let j=0;j<tile.h;j++)for(let i=0;i<tile.w;i++)
      tile.rgb.push(...paint(tile.x+i-x,tile.y+j-y));
    const c={x:x-(near?7:5),y:y-34,width:near?14:10,height:8,area:40};
    const rows=groundRows();
    if(change==='anchored')rows.push(row('Lv.5',x,y-26));
    const map={x:change==='elsewhere'?-1105:-917,y:2215.5};
    const h=(await measure({contours:[c],terrainTiles:[tile],rows,map})).observation.hud;
    return h;
  }
  for(const ok of [undefined,'near']){
    const h=await scan(ok);
    assert.equal(h.enemyBarObservation.state,'clear');
    assert.equal(h.enemyBarDiagnostic.marketShelf.length,1);
  }
  for(const bad of ['grey','no yellow','no green','core','anchored','warning','elsewhere'])
    assert.notEqual((await scan(bad)).enemyBarObservation.state,'clear',bad);
});

test('short horizontal arc of the burst icon on the city stairs at sunset',async()=>{
  async function clear(change){
    // RGB rows and the boundary of the actual 12x3 patch below the glyph.
    const rgb=Buffer.from(
        'e6684ce6694de6694ee86a4ee96b4feb6b51eb6c51ea6c51ea6d51e96b4fe86a4ee6694c'+
        'e5684de5694ee6694ee76a4fe86b4fe96b50ea6b50ea6c51e96c50e76b4fe6694ee5694e'+
        'd4634add674de2694ee66a4fe86b50e96b50e86d51e86d51e46b4fe0694ed66549ce6249','hex');
    const points=[[0,0],[1,0],[3,2],[7,2],[8,1],[10,1],[11,0]].map(([x,y])=>({X:1612+x,Y:360+y}));
    const scene={
      terrainTiles:[{x:1612,y:390,w:12,h:3,rgb}],
      hits:[{x:1600,y:354,width:34,height:30,matchScore:.92}],
      contours:[Object.assign(points,{x:1612,y:360,width:12,height:3,area:14})],
      rows:[...groundRows(),row('Amber',1690,347,75,29)]
    };
    if(change)change(scene);
    return (await measure(scene)).observation.hud.enemyBarObservation.state==='clear';
  }
  assert.equal(await clear(),true);
  for(const change of [
    s=>s.hits.length=0, s=>s.rows.pop(),
    s=>s.contours[0][0].Y-=3,
    s=>s.rows.push(row('Lv. 4',1590,350,46,16)),
    s=>s.terrainTiles[0].rgb.set([255,90,90],3)
  ])assert.equal(await clear(change),false);
});

test('trace the contours of the Pyro rim and glow at the tower',async()=>{
  // Measured in OpenCV's ground crop from two sunset patrol images.
  const rim=[[1592,335],[1592,340],[1593,341],[1593,345],[1595,347],[1595,349],[1596,350],
      [1596,351],[1597,352],[1598,352],[1598,351],[1596,349],[1596,348],[1594,346],
      [1594,342],[1593,341],[1593,335]];
  const glow=[[1598,304],[1593,309],[1592,309],[1590,311],[1588,311],[1587,312],[1587,313],
      [1589,313],[1590,312],[1592,314],[1592,317],[1593,317],[1594,316],[1594,315],
      [1595,314],[1596,314],[1598,312],[1598,311],[1602,307],[1602,305],[1601,304]];
  const glyph={x:1600,y:354,width:34,height:30,matchScore:.90};
  async function clear(change){
    function shape(points,bounds){
      return Object.assign(points.map(([X,Y])=>({X,Y})),bounds);
    }
    const scene={hits:[glyph],rows:[...groundRows(),row('Amber',1688,345,75,29)],contours:[
      shape(rim,{x:1592,y:335,width:7,height:18,area:15}),
      shape(glow,{x:1587,y:304,width:16,height:14,area:77})]};
    if(change)change(scene);
    return (await measure(scene)).observation.hud.enemyBarObservation.state==='clear';
  }
  assert.equal(await clear(),true);
  for(const change of [
    o=>o.hits.length=0,o=>o.contours[0][1].X+=6,
    o=>o.contours.push({x:1595,y:336,width:18,height:4}),
    o=>o.rows.push(row('Lv.4',1580,315,46,16))
  ])assert.equal(await clear(change),false);
});

test('sunset can light up a short arc inside Amber’s burst button',async()=>{
  const glyph={x:1600,y:354,width:34,height:30,matchScore:.90};
  async function scan(edit){
    // Contour coordinates are relative to the ground detector’s crop at y=30.
    const contours=[
      {x:1593,y:344,width:6,height:9,area:10},
      {x:1608,y:359,width:14,height:4,area:13.5}
    ];
    const scene={hits:[glyph],rows:[...groundRows(),row('Amber',1690,347,75,29)],contours};
    if(edit)edit(scene);
    return (await measure(scene)).observation.hud;
  }
  const h=await scan();
  assert.equal(h.enemyBarObservation.state,'clear');
  assert.equal(h.enemyBarDiagnostic.partyButton.fragments.length,2);
  for(const change of [
    o=>o.hits=[],o=>o.hits.push(glyph),o=>o.hits=[{...glyph,x:1608}],o=>o.rows.pop(),
    o=>o.contours[1].y+=12,o=>o.contours[0].x-=12,
    o=>Object.assign(o.contours[1],{x:1588,y:340}), // A health bar can run across the rim.
    o=>o.rows.push(row('Lv.1',1570,345,60,20))
  ])assert.notEqual((await scan(change)).enemyBarObservation.state,'clear');
});

// Replay the little arc alongside the glyph, including every red pixel in its crop.
async function scanSunsetFragments(samples, change) {
  const contours = samples.map(({x,y,w,h,area,contour}) => {
    const top = y - 30; // The native search starts 30 pixels below the top of the screen.
    const rim = contour.map(([dx,dy]) => ({x:x+dx, y:top+dy}));
    return Object.assign(rim,{x,y:top,width:w,height:h,area});
  });
  const terrainTiles = samples.map(({x,y,w,h,rgbRows}) =>
    ({x,y,w,h,rgb:Buffer.from(rgbRows.join(''),'hex')}));
  const options={
    hits:[{x:1600,y:354,width:34,height:30,matchScore:.93}],
    contours, terrainTiles,
    rows:[...groundRows(),row('Amber',1690,347,71,23)]
  };
  if (change) change(options);
  return (await measure(options)).observation.hud;
}

function scanSunsetBurst(sample, change) {
  return scanSunsetFragments([sample], change);
}

const roadsideGlow = require('./fixtures/amber-at-the-roadside.json');

function readRoadsideGlow(frame, change) {
  return scanSunsetFragments(frame.fragments, o => {
    const a = frame.anchor;
    o.hits = a ? [{x:a.x-17,y:a.y-15,width:34,height:30,matchScore:a.score}] : [];
    if (change) change(o);
  });
}

for (const frame of roadsideGlow.cases.slice(0,3)) {
  test('Kaeya can walk to the waypoint past Amber’s glowing icon (frame '+frame.frame+')', async()=>{
    const first = await readRoadsideGlow(frame);
    assert.equal(first.enemyBarObservation.state,'clear');
    assert.equal(first.enemyBarDiagnostic.partyButton.fragments.length,frame.fragments.length);
    const reversed = await readRoadsideGlow(frame,o=>o.contours.reverse());
    assert.equal(reversed.enemyBarObservation.state,'clear');
  });
}

test('a piece of the ring must still match independently', async()=>{
  const frame=roadsideGlow.cases[0];
  for(const change of [
    o=>o.contours.splice(0,frame.alreadyRecognized),
    o=>o.hits.length=0,
    o=>{o.rows=o.rows.filter(r=>r.text!=='Amber')}
  ]){
    const hud=await readRoadsideGlow(frame,change);
    assert.equal(hud.enemyBarObservation.state,'ambiguous');
  }
});

test('keep a warning if even one pink health pixel overlays the orange rim', async()=>{
  const frame=roadsideGlow.cases[0];
  const firstUnresolved=frame.alreadyRecognized;
  const sample=frame.fragments[firstUnresolved];
  const hud=await readRoadsideGlow(frame,o=>{
    const [x,y]=sample.contour[0];
    o.terrainTiles[firstUnresolved].rgb.set([255,87,94],3*(y*sample.w+x));
  });
  assert.equal(hud.enemyBarObservation.state,'ambiguous');
  assert.ok(hud.enemyBarDiagnostic.fieldCandidates.some(bar=>
    bar.x===sample.x+sample.w/2&&bar.y===sample.y+sample.h/2));
});

test('keep reading the field beyond the burst button', async()=>{
  // A windmill tip after closing inventory, and a reed crossing Lisa’s button.
  for(const frame of roadsideGlow.cases.slice(3)){
    const hud=await readRoadsideGlow(frame);
    const shape=frame.fragments.at(-1);
    assert.equal(hud.enemyBarObservation.state,'ambiguous');
    assert.equal(hud.enemyBarDiagnostic.fieldCandidates.length,1);
    const [remaining]=hud.enemyBarDiagnostic.fieldCandidates;
    assert.equal(remaining.x,shape.x+shape.w/2);
    assert.equal(remaining.y,shape.y+shape.h/2);
  }
});

test('a level-five enemy is visible even with only a sliver of health at the rim', async()=>{
  const frame=roadsideGlow.cases[0];
  const sample=frame.fragments[frame.alreadyRecognized];
  const hud=await readRoadsideGlow(frame,o=>o.rows.push(row('Lv. 5',1565,337,40,18)));
  assert.equal(hud.enemyBarObservation.state,'threat');
  assert.ok(hud.enemyBarDiagnostic.fieldCandidates.some(bar=>
    bar.x===sample.x+sample.w/2&&bar.y===sample.y+sample.h/2));
});

test('keep an unlabelled enemy bar in view when it crosses the glowing button', async()=>{
  const hud=await readRoadsideGlow(roadsideGlow.cases[0],o=>
    o.contours.push({x:1570,y:333,width:78,height:6}));
  // Without a level label, this edge bar needs a fresh view before walking.
  assert.equal(hud.enemyBarObservation.state,'ambiguous');
  assert.ok(hud.enemyBarDiagnostic.fieldCandidates.some(bar=>bar.width===78&&bar.height===6));
});

const bridgeSparks = require('./fixtures/amber-spark-by-the-bridge.json');
for (const sample of bridgeSparks) {
  test('the spark is on Amber’s button as she faces the sunset (frame '+sample.frame+')', async()=>{
    const read = change => scanSunsetBurst(sample,change);
    const original = await read();
    assert.equal(original.enemyBarObservation.state,'clear');
    assert.equal(original.enemyBarDiagnostic.partyButton.fragments.length,1);
    const pink = o=>{
      const [dx,dy]=sample.contour[0];
      o.terrainTiles[0].rgb.set([255,87,94],3*(dy*sample.w+dx));
    };
    for(const mutation of [pink, o=>o.hits=[], o=>o.rows.pop(), o=>o.contours[0][0].x-=18]){
      assert.equal((await read(mutation)).enemyBarObservation.state,'ambiguous');
    }
    const enemy=await read(o=>{
      o.rows.push(row('Lv. 5',1570,383,40,18));
      o.contours.push({x:1552,y:386,width:78,height:6});
    });
    assert.equal(enemy.enemyBarObservation.state,'threat');
  });
}

test('classify the two filmed Pyro button slivers only with a positive glyph match',async()=>{
  const box={x:1600,y:354,width:34,height:30,matchScore:.885};
  const extra={x:1589,y:362,width:2,height:3,area:0};
  async function scan(change){
    const options={hits:[box],contours:[
      {x:1594,y:341,width:4,height:10,area:10},
      {x:1594,y:326,width:2,height:4,area:1}
    ],rows:[...groundRows(),row('Amber',1688,345,75,29)]};
    if(change)change(options);
    return (await measure(options)).observation.hud;
  }
  const h=await scan();
  assert.equal(h.enemyBarObservation.state,'clear');
  assert.equal(h.enemyBarDiagnostic.partyButton.fragments.length,2);
  for(const change of [
    o=>o.rows.pop(),o=>o.hits.push(box),o=>o.hits=[{...box,matchScore:.8}],
    o=>o.hits=[{...box,x:1620}], o=>o.contours.push(extra)
  ]) assert.equal((await scan(change)).enemyBarObservation.state,'ambiguous');

  const rail=await scan(o=>{
    o.rows.push(row('Lv. 5',1570,383,40,18));
    o.contours.push({x:1552,y:386,width:78,height:6});
  });
  assert.equal(rail.enemyBarObservation.state,'threat');
  const edge=await scan(o=>o.contours.push({x:1572,y:386,width:78,height:6}));
  assert.equal(edge.enemyBarObservation.state,'ambiguous');
  const labelled=await scan(o=>o.rows.push(row('Lv. 5',1576,347,40,18)));
  assert(labelled.enemyBarDiagnostic.fieldCandidates.length>=1);
});

test('sunset roof streaks require a city fix, orange pixels and a warm rim outside the warning ring',async()=>{
  // Shape and colors from the city waypoint after the archer fight. The synthetic tile has no HUD.
  async function sample(change){
    const contour={x:1113,y:196,width:16,height:6,area:26};
    const tile={x:1111,y:224,w:20,h:10,rgb:[]};
    for(let y=0;y<tile.h;y++)for(let x=0;x<tile.w;x++)
      tile.rgb.push(...(x>=2&&x<18&&y>=2&&y<8&&(x+y)%2===0?[235,105,78]:[222,111,81]));
    const options={contours:[contour],terrainTiles:[tile],rows:groundRows(),map:{x:-867.68,y:2281.37}};
    if(change)change(options,contour,tile);
    return (await measure(options)).observation.hud;
  }
  const h=await sample();
  assert.equal(h.enemyBarObservation.state,'clear');assert.equal(h.enemyBarDiagnostic.warmTerrain[0].cityRoof,true);
  // Direct sunlight makes half the inner fragment too bright for the material test.
  // Measure its rim independently. A single real pink core must still survive.
  function sunlit(o,c,t){
    for(let y=2;y<t.h-2;y++)for(let x=2;x<t.w-2;x++)
      if((x+y)%2===0)t.rgb.splice(3*(t.w*y+x),3,251,105,78);
  }
  const bright=await sample(sunlit);
  assert.equal(bright.enemyBarObservation.state,'clear');
  assert.equal(bright.enemyBarDiagnostic.warmTerrain[0].measuredInnerMaterial,true);
  assert.equal((await sample((o,c,t)=>{
    sunlit(o,c,t);
    t.rgb.splice(3*(t.w*2+2),3,250,90,90);
  })).enemyBarObservation.state,'ambiguous');
  for(const change of [
    o=>{o.map.x=-1183;o.map.y=2200;},
    (o,c,t)=>{c.x+=226;t.x+=226;},
    (o,c,t)=>t.rgb.splice(3*(t.w*2+2),3,255,90,90),
    (o,c,t)=>t.rgb.fill(60,0,6*t.w),
    (o,c)=>{c.area=52;}
  ])assert.equal((await sample(change)).enemyBarObservation.state,'ambiguous');
  assert.equal((await sample(o=>o.rows.push(row('Lv.1',1100,195,38,16)))).enemyBarObservation.state,'threat');
});
test('a three-pixel orange tile below the skyline needs the same measured city colors',async()=>{
  // Direct colors and coordinates of the diagonal below the diplomats at the teleport.
  const tile={x:1376,y:422,w:7,h:7,rgb:[]};
  for(let y=0;y<7;y++)for(let x=0;x<7;x++)tile.rgb.push(...(x===y&&x>=2&&x<=4?[232,99,75]:[223,95,75]));
  const options={contours:[{x:1378,y:394,width:3,height:3,area:0}],terrainTiles:[tile],map:{x:-867.68,y:2281.37}};
  assert.equal((await measure(options)).observation.hud.enemyBarObservation.state,'clear');
  // Brighter orange still has more green than blue. Neutral red vetoes the whole patch.
  tile.rgb.splice(3*24,3,252,95,78);
  assert.equal((await measure(options)).observation.hud.enemyBarObservation.state,'clear');
  tile.rgb.splice(3*24,3,255,87,93);
  assert.equal((await measure(options)).observation.hud.enemyBarObservation.state,'ambiguous');
});
const cookingSource=require('./cooking-glow.fixture.json');
function cookingFrame(sample,change){
  const contours=sample.raw.map(b=>({x:b.x-b.width/2,y:b.y-b.height/2-30,width:b.width,height:b.height,
    area:b.rectangularity*(b.width-1)*(b.height-1)}));
  const tile=sample.rgbZlib?{...sample.tile,rgb:require('node:zlib').inflateSync(Buffer.from(sample.rgbZlib,'base64'))}:null;
  const rows=[...sample.rows];
  if(change)change(tile,rows,contours);
  return measure({terrainTiles:tile?[tile]:[],contours,rows,health:sample.health,map:sample.map});
}
// Only the original 33x33 stove pixels, map coordinates and nearby NPC labels are retained.
const fountainNight=require('./fixtures/fountain-night.json').map(s=>({...s,health:cookingSource.city[0].health,
  rows:[...cookingSource.city[0].rows,...s.rows]}));
test('six fountain captures retain the dim orange core even when the yellow flame goes out',async()=>{
  for(const sample of fountainNight){
    const h=(await cookingFrame(sample)).observation.hud;
    assert.equal(h.enemyBarObservation.state,'clear','frame '+sample.frame);
    assert.equal(h.enemyBarDiagnostic.cookingGlows[0].landmark,'Mikhail');
    assert.equal(h.enemyBarDiagnostic.rawCandidates.length,1);
  }
});
test('an unrelated location, missing label, enemy level, pink warning or dark core prevents the oven exclusion',async()=>{
  const s=fountainNight[2];
  const unknown=async(sample,edit)=>assert.notEqual((await cookingFrame(sample,edit)).observation.hud.enemyBarObservation.state,'clear');
  await unknown({...s,map:{...s.map,x:-1180,y:2189}});
  for(const label of ['Mikhail','Diplomat'])await unknown({...s,rows:s.rows.filter(r=>!r.text.includes(label))});
  await unknown(s,(_,rows)=>rows.push(row('Lv.6',1386,588)));
  await unknown(s,t=>t.rgb.set([255,90,90],0));
  await unknown(s,t=>{for(let i=0;i<12;i++)t.rgb.set([248,98,93],i*3);});
  await unknown(s,t=>t.rgb.fill(0));
});
test('all five original stationary fountain frames resolve only the dim oven fringe',async()=>{
  for(const sample of cookingSource.city){
    const h=(await cookingFrame(sample)).observation.hud;
    assert.equal(h.enemyBarObservation.state,'clear','frame '+sample.frame);
    assert.equal(h.groundControls,true);assert.deepEqual(h.health,{current:3988,max:4015});
    assert.equal(h.enemyBarDiagnostic.cookingGlows.length,sample.raw.length);
    assert.equal(h.enemyBarDiagnostic.rawCandidates.length,sample.raw.length);
    assert.equal(h.enemyBarObservation.candidateCount,0);
  }
});
test('brightness, diagonal shape, compact core, surrounding material and absent enemy labels are all necessary',async()=>{
  const sample=cookingSource.city[0];
  const set=(t,x,y,r,g,b)=>{const i=3*((y-t.y)*t.w+x-t.x);t.rgb.set([r,g,b],i);};
  for(const change of [
    t=>set(t,1163,468,255,90,90), // A single UI-red pixel in the shared tile.
    t=>set(t,1163,468,225,90,90), // Remove the upper-left end of just one red fragment.
    t=>{for(let x=t.x;x<t.x+t.w;x++)for(let y=461;y<466;y++)set(t,x,y,255,209,126);}, // A long horizontal damage trail.
    t=>{for(let i=0;i<t.rgb.length;i+=3)if(t.rgb[i]<=245&&t.rgb[i+1]<=120)t.rgb[i]=120;}, // The orange halo disappeared.
    (_t,rows)=>rows.push(row('Lv.5',1141,433,44,16))
  ]){
    const h=(await cookingFrame(sample,change)).observation.hud;
    assert.notEqual(h.enemyBarObservation.state,'clear');
    assert.ok(h.enemyBarObservation.candidateCount>0||h.enemyBars.length>0);
  }
});

// Retain the actual rail-sized RGB crops from two independent dusk stalls,
// a hit through sparks and an off-screen warning. The rest of the HUD is omitted.
const dusk=require('./fixtures/mondstadt-sunset.json');

async function duskScan(crops,change){
    const options={
        rows:groundRows(),map:{x:-1186.6,y:2206.6},bearing:195.5,
        contours:crops.map(c=>({x:c.x,y:c.y-30,width:c.width,height:c.height,area:c.area})),
        terrainTiles:crops.map(c=>({x:c.x-16,y:c.y-6,w:c.width+32,h:c.height+12,
            rgb:require('node:zlib').inflateSync(Buffer.from(c.rgb,'base64'))}))
    };
    if(change)change(options);
    const result=(await measure(options)).observation.hud;
    assert.ok(result.enemyBarDiagnostic?.rawCandidates,JSON.stringify(result.enemyBarDiagnostic));
    return result.enemyBarDiagnostic;
}

test('the same view of Mondstadt clears after the sunset colors change',async()=>{
    for(const frame of [dusk.first,dusk.second]){
        const scan=await duskScan(frame);
        assert.equal(scan.rawCandidates.length,frame.length);
        assert.equal(scan.sunsetScenery?.length,frame.length);
        assert.equal(scan.fieldCandidates.length,0);
    }
});

test('an uncertain silhouette, hit through sparks or off-screen warning still vetoes clear ground',async()=>{
    for(const crop of [dusk.unresolved,dusk.hit,dusk.warning]){
        const scan=await duskScan([...dusk.first,crop]);
        assert.equal(scan.fieldCandidates.length,1);
        assert.equal(scan.fieldCandidates[0].x,crop.x+crop.width/2);
    }
});

test('one potential HP pixel or outline on the captured roof keeps the candidate',async()=>{
    for(const pixel of [[255,90,90],[255,90,145],[150,84,64],[255,254,250]]){
        const scan=await duskScan([dusk.first[0]],options=>{
            const t=options.terrainTiles[0];
            t.rgb.set(pixel,3*(6*t.w+16));
        });
        assert.equal(scan.fieldCandidates.length,1);
    }
});

test('a nearby level label wins over scenery',async()=>{
    const c=dusk.first[0];
    const scan=await duskScan([c],options=>options.rows.push(
        {text:'Lv.11',x:c.x-16,y:c.y-33,width:42,height:26}));
    assert.equal(scan.fieldCandidates.length,1);
});

test('without this pose or usable pixels the scanner keeps the original result',async()=>{
    for(const change of [
        o=>{o.map.x+=20;},o=>{o.bearing=20;},o=>{o.terrainTiles=[];},
        // Even if its icon is heavily tinted, leave the warning sector alone.
        o=>{
            o.contours[0].x=1430;o.contours[0].y=510;
            o.terrainTiles[0].x=1414;o.terrainTiles[0].y=534;
        }
    ])assert.equal((await duskScan([dusk.first[0]],change)).fieldCandidates.length,1);
});

test('retained Gate hilichurl, post-hit target, warning-ring and Temple enemy stay in the field scan',async()=>{
  for(const sample of cookingSource.combat){
    const h=(await cookingFrame(sample)).observation.hud;
    assert.equal(h.enemyBarObservation.state,sample.expectedThreat?'threat':'ambiguous',sample.run+' '+sample.frame);
    assert.equal(h.enemyBarDiagnostic.cookingGlows,undefined);
  }
});

test('extra tiny components stay unresolved when their pixel-probe budget is exhausted',async()=>{
  const cases=Array.from({length:9},(_,i)=>warmStreetCase(900+i*16));
  const hud=(await measure({contours:cases.map(c=>c.contour),terrainTiles:cases.map(c=>c.tile)})).observation.hud;
  assert.equal(hud.enemyBarDiagnostic.rawCandidates.length,9);assert.equal(hud.enemyBarDiagnostic.warmTerrain.length,8);
  assert.equal(hud.enemyBarObservation.state,'ambiguous');assert.equal(hud.enemyBarObservation.candidateCount,1);
});

test('measured navigation prearms its first capture and preserves it only for the same request and target',async()=>{
  const a={map:'Teyvat',x:25,y:10},b={map:'Teyvat',x:45,y:10},identity={session:'test',processId:1234,
    windowsSessionId:7,gameProcessId:5432,expectedUid:'123456789'};
  const req={id:'request-a',objective:'Explore for Adventure Rank',requireMeasuredGround:true,waypoints:[a,b]};
  const files={};
  const offer=(frameId)=>{
    const c=files.context,now=c.observedAtUnixMs;
    files.latest=JSON.stringify({...identity,type:'steeringSuggestion',protocolVersion:1,sourceEpoch:'b'.repeat(32),
      frameId,capturedAtUnixMs:now,publishedAtUnixMs:now,validUntilUnixMs:now+250,context:c,steering:{forward:true,holdMs:90}});
  };
  await observeStep(undefined,'navigation',{...groundOptions(),request:req,adviser:{identity,files,inspect:async(api,first)=>{
    assert.equal(files.context.requestId,req.id);assert.equal(files.context.frameId,first.frameId);
    assert.deepEqual(files.context.waypoint,a);offer(71);
    api.setGpuAdviserWaypoint({...a});
    assert.equal(api.gpuAdvisedForwardMs(first,a,800),90); // No second capture or blocking wait.
    api.setGpuAdviserWaypoint(b);
    assert.equal(api.gpuAdvisedForwardMs(first,b,800),800);
    const next=await api.observe('test',67);assert.deepEqual(files.context.waypoint,b);
    assert.equal(api.gpuAdvisedForwardMs(next,b,800),800); // A's latest prediction cannot follow B's new frame.
    offer(72);assert.equal(api.gpuAdvisedForwardMs(next,b,800),90);
    api.beginMission({...req,id:'request-b',mission:'navigation',session:'test',waypoints:[b]});
    assert.equal(api.gpuAdvisedForwardMs(next,b,800),800);
    const again=await api.observe('test',68);
    assert.equal(files.context.requestId,'request-b');offer(73);
    assert.equal(api.gpuAdvisedForwardMs(again,b,800),90);
    api.setGpuAdviserWaypoint(null);assert.equal(files.context,null);
  }}});
  for(const change of [{requireMeasuredGround:false},{objective:'Talk to Amber'},{expectedUid:'999999999'},
                        {session:'foreign'},{waypoints:[]},{waypoints:[{...a,map:'Elsewhere'}]}]){
    const mailbox={};
    await observeStep(undefined,'navigation',{...groundOptions(),request:{...req,...change},
      adviser:{identity,files:mailbox,inspect:()=>assert.equal(mailbox.context,undefined)}});
  }
});

test('use the verified post-release image for all observation checks',async()=>{
  for(const sample of ['stale','ready','missing','error','stop','recognition failure','curved','no map']){
    const scene=groundOptions(),files={},inputs=[],target={...scene.map,x:scene.map.x+25,map:'Teyvat'};
    const expectedUid=scene.rows.find(r=>r.text.startsWith('UID')).text.match(/\d+/)[0];
    const identity={session:'test',processId:1234,windowsSessionId:7,gameProcessId:5432,
      expectedUid,readAfterRelease:true};
    const epoch='a'.repeat(32),deadline=2000800;
    const request={id:'measure',objective:'Explore for Adventure Rank',requireMeasuredGround:true,waypoints:[target]};
    let reads=0,checks=0,localizations=0,releases=0;

    function tick(now,_,game){
      files.latest=JSON.stringify({...identity,protocolVersion:1,type:'steeringSuggestion',sourceEpoch:epoch,
        frameId:now,capturedAtUnixMs:now-8,publishedAtUnixMs:now-1,validUntilUnixMs:now+150,context:files.context,
        steering:{forward:true,holdMs:50}});
      Object.assign(game.genshin,{
        supportsCapturedMiniMap:true,
        getCameraOrientationFromImage:()=>22,
        getPositionFromImage(){
          assert.notEqual(sample,'ready','should reuse the pose from this image');
          return scene.map;
        },
        measureNearbyPosition(){
          localizations++;
          return sample==='no map'?null:scene.map;
        }
      });
      game.questFrames={walking:{captureAfter(session,source,earliest){
        assert.equal(session,'test');assert.equal(source,epoch);assert.equal(earliest,deadline+60);
        assert.deepEqual(inputs[1],['VK_W','up',deadline]);
        assert.ok(now>=earliest);
        if(++reads===1||sample==='missing')return null;
        if(sample==='error')throw Error('camera stopped');
        return {epoch,source:'3',image:sample==='recognition failure'?{width:0}:game.captureGameRegion(),capturedAt:sample==='stale'?deadline:now,dispose(){releases++;}};
      }}};
      if(sample==='stop'&&now>deadline){
        game.file.isExists=p=>p==='stop.json';
        game.file.readTextSync=()=>JSON.stringify({session:'test',createdAt:now});
      }
    }

    async function inspect(api,frame){
      const stream={frame,target, acceptEarlyPosition(p){
        checks++;
        assert.equal(p.cameraAngle,22);
        return sample!=='curved';
      },nativeMs:800,routeDeadline:deadline};
      await api.forward(api.gpuAdvisedForwardMs(frame,target,800,stream),stream);
      assert.equal(stream.earlyRead.keyUpAt,deadline);

      const look=api.observe('test',frame.frameId+1,frame,stream);
      if(sample==='stop'||sample==='recognition failure'){
        await assert.rejects(look,/Stop requested|1920x1080 capture required/);
      }else{
        const o=await look;
        const expected=deadline+(sample==='ready'?68:150);
        assert.equal(o.hud.captureStamp.capturedAt,expected);
        assert.equal(o.hud.enemyBarObservation.capturedAt,expected);
        assert.deepEqual(o.hud.health,frame.hud.health);
        if(sample==='ready'){
          assert.equal(o.timings.afterRelease.capturedAt,expected);
          assert.equal(o.timings.afterRelease.source,'3');
          assert.equal(o.map.cameraAngle,22);
        }else{
          assert.equal(stream.earlyRead.fallback,'stationary');
          assert.equal(o.timings.afterRelease,undefined);
        }
      }
      assert.equal(checks,Number(['ready','recognition failure','curved'].includes(sample)));
      assert.equal(localizations,Number(['ready','recognition failure','curved','no map'].includes(sample)));
      assert.equal(releases,Number(['ready','stale','recognition failure','curved','no map'].includes(sample)));
      assert.equal(inputs.filter(e=>e[1]==='down').length,1);
    }
    await observeStep(undefined,'navigation',{...scene,request,adviser:{identity,files,clock:{inputs,tick},inspect}});
  }
});

test('an early minimap measurement leaves the key release and ordinary observation times unchanged',async()=>{
  for(const sample of ['disabled','stale','ready','missing','error','stop']){
    const scene=groundOptions(),files={},inputs=[],target={...scene.map,x:scene.map.x+25,map:'Teyvat'};
    const expectedUid=scene.rows.find(r=>r.text.startsWith('UID')).text.match(/\d+/)[0];
    const identity={session:'test',processId:1234,windowsSessionId:7,gameProcessId:5432,
      expectedUid,measureReleaseFrames:sample!=='disabled'};
    const epoch='a'.repeat(32),deadline=2000800;
    const request={id:'measure',objective:'Explore for Adventure Rank',requireMeasuredGround:true,waypoints:[target]};
    let reads=0,positions=0,releases=0;

    function tick(now,_,game){
      files.latest=JSON.stringify({...identity,protocolVersion:1,type:'steeringSuggestion',sourceEpoch:epoch,
        frameId:now,capturedAtUnixMs:now-8,publishedAtUnixMs:now-1,validUntilUnixMs:now+150,context:files.context,
        steering:{forward:true,holdMs:50}});
      game.questFrames={walking:{captureAfter(session,source,earliest){
        assert.equal(session,'test');assert.equal(source,epoch);assert.equal(earliest,deadline+40);
        assert.deepEqual(inputs[1],['VK_W','up',deadline]);
        assert.ok(now>=earliest);
        if(++reads===1||sample==='missing')return null;
        if(sample==='error')throw Error('camera stopped');
        return {epoch,source:'3',image:4,capturedAt:sample==='stale'?deadline:now,dispose(){releases++;}};
      }}};
      game.genshin.measureNearbyPosition=image=>{assert.equal(image,4);positions++;return {x:42,y:16};};
      game.genshin.getCameraOrientationFromImage=()=>180;
      if(sample==='stop'&&now>deadline){
        game.file.isExists=p=>p==='stop.json';
        game.file.readTextSync=()=>JSON.stringify({session:'test',createdAt:now});
      }
    }

    async function inspect(api,frame){
      const stream={frame,target,nativeMs:800,routeDeadline:deadline};
      await api.forward(api.gpuAdvisedForwardMs(frame,target,800,stream),stream);
      if(sample==='stop'){
        await assert.rejects(api.settleAfterForward(stream,150),/Stop requested/);
        assert.ok(api.now()<deadline+150);
      }else{
        await api.settleAfterForward(stream,150);
        assert.equal(api.now(),deadline+150);
      }
      const result=api.events().find(e=>e.type==='key').gpuSteering;
      assert.equal(result.keyUpAtUnixMs,deadline);
      assert.equal(positions,Number(sample==='ready'));
      assert.equal(releases,Number(['stale','ready'].includes(sample)));
      if(sample==='ready')assert.equal(result.releaseFrame.position.cameraAngle,180);
      if(sample==='error')assert.match(result.releaseFrame.unavailable,/camera stopped/);
      if(sample==='disabled')assert.equal(result.releaseFrame,undefined);
      if(['disabled','stop'].includes(sample))assert.equal(reads,0);
      assert.equal(inputs.filter(x=>x[1]==='down').length,1);
    }
    await observeStep(undefined,'navigation',{...scene,request,adviser:{identity,files,clock:{inputs,tick},inspect}});
  }
});

test('the in-flight GPU pulse releases or renews only the existing native W',async()=>{
  const identity={session:'test',processId:1234,windowsSessionId:7,gameProcessId:5432,expectedUid:'123456789'};
  for(const observeForwardAdvice of [false,true]) for(const scenario of ['takeover','renew','abstain','duplicate','epoch','invalid','continuous','bridge-brake','bridge-full','bridge-unlocated','stop','focus','preselected','preexpiry','preempted','expired-ground']){
    const files={},inputs=[],base=2000000,epoch='a'.repeat(32),clock={inputs,tick};
    function offer(now,fields={}){
      const dt=now-base;
      files.latest=JSON.stringify({...identity,protocolVersion:1,type:'steeringSuggestion',sourceEpoch:epoch,frameId:100+dt,
        capturedAtUnixMs:now-8,publishedAtUnixMs:now-1,validUntilUnixMs:now+150,context:files.context,
        steering:{forward:true,holdMs:50},...fields});
    }
    const bridge=scenario.startsWith('bridge-');
    // A measured position from lap six, 28 units from the bridge midpoint.
    const target=bridge?{map:'Teyvat',x:-999.8,y:2198.8}:{map:'Teyvat',x:25,y:10};
    const req={id:'pulse-test',objective:'Explore for Adventure Rank',requireMeasuredGround:true,waypoints:[target]};
    const unlocated=scenario==='bridge-unlocated';
    const scene=groundOptions();
    if(bridge)scene.map=unlocated?null:{x:-1025.26,y:2186.05};
    let discarded=0,queuedAt;
    function tick(now,mail,host){
      if(bridge)host.questFrames={walking:{
        begin(){queuedAt=now;return true},
        discard(){discarded++}
      }};
      const dt=now-base;
      if(scenario==='abstain'){offer(now,{steering:{forward:false,holdMs:0}});return;}
      if(scenario==='invalid'){
        if(dt===25)offer(now,{capturedAtUnixMs:base});
        if(dt===50)offer(now,{session:'foreign'});
        if(dt===75)offer(now,{context:{...mail.context,requestId:'previous'}});
        if(dt===100)offer(now,{validUntilUnixMs:now});
        return;
      }
      if(['preempted','preexpiry','expired-ground'].includes(scenario))return;
      if(dt===25||unlocated||scenario==='continuous'||scenario==='bridge-full'||
          scenario==='bridge-brake'&&dt<=650||scenario==='renew'&&dt===50)offer(now);
      if(scenario==='duplicate'&&dt===50)offer(now,{frameId:125});
      if(scenario==='epoch'&&dt===50)offer(now,{sourceEpoch:'b'.repeat(32)});
      if(dt===50&&scenario==='stop'){
        host.file.isExists=p=>p==='stop.json';
        host.file.readTextSync=p=>JSON.stringify({session:'test',createdAt:base+50});
      }
      if(dt===50&&scenario==='focus')host.genshin.isGameForeground=false;
    }
    await observeStep(undefined,'navigation',{...scene,request:req,adviser:{identity:{...identity,observeForwardAdvice},files,clock,inspect:async(api,o)=>{
      const stream={frame:o,target,nativeMs:800,routeDeadline:base+800,onOpenBridge:bridge};
      const first=['preselected','preexpiry'].includes(scenario);
      if(first)offer(base,{capturedAtUnixMs:base,publishedAtUnixMs:base});
      const ms=api.gpuAdvisedForwardMs(o,target,800,stream);
      if(scenario==='preexpiry')await api.sleep(150);
      if(scenario==='preempted')stream.routeDeadline=base+85;
      if(scenario==='expired-ground'){
        const expired=()=>{throw Error('expired');};
        await assert.rejects(api.forward(ms,stream,expired),/expired/);
        await assert.rejects(api.forward(250,null,expired),/expired/);
        assert.throws(()=>api.rotate(100,expired),/expired/);
        assert.equal(inputs.length,0);return;
      }
      const interrupt=['stop','focus'].includes(scenario);
      if(interrupt)await assert.rejects(api.forward(ms,stream),/Stop requested|focus/);
      else await api.forward(ms,stream);
      const key=api.events().find(e=>e.type==='key'),r=key.gpuSteering;
      const elapsed=inputs[1][2]-inputs[0][2];
      assert.deepEqual(inputs.map(a=>a.slice(0,2)),[['VK_W','down'],['VK_W','up']],scenario);
      assert.equal(r.keyUpAtUnixMs-r.keyDownAtUnixMs,elapsed);
      assert.equal(r.nativeDeadlineUnixMs,stream.routeDeadline);assert.equal(r.requestId,req.id);assert.equal(r.frameId,o.frameId);
      assert.equal(key.finishedAt,r.keyUpAtUnixMs);assert.equal(r.actualHoldMs,elapsed);
      assert.equal(key.durationMs,r.appliedDeadlineUnixMs-r.keyDownAtUnixMs);
      const expected={takeover:75,renew:100,abstain:800,duplicate:75,epoch:75,invalid:800,continuous:800,'bridge-full':800,'bridge-unlocated':800,'bridge-brake':700,stop:50,focus:50,preselected:75,preexpiry:650,preempted:85};
      if(unlocated){
        assert.equal(o.map,null);
        assert.equal(queuedAt,undefined);
        assert.equal(discarded,0);
        assert.equal(r.movingFrame,undefined);
        assert.equal(r.duringMovement,undefined);
      }else if(bridge){
        // Both steps requested the image while still receiving GPU updates.
        assert.ok(queuedAt>=base+600&&queuedAt<base+700);
        const stopped=scenario==='bridge-brake'&&!observeForwardAdvice;
        assert.equal(discarded,stopped?1:0);
        assert.equal(!!r.duringMovement,!stopped);
      }
      if(observeForwardAdvice){
        // Identical key eligibility and STOP/focus behavior. Only the accepted
        // model deadline changes from a physical control to a logged proposal.
        assert.equal(ms,800);
        assert.equal(elapsed,interrupt?expected[scenario]:r.nativeDeadlineUnixMs-r.keyDownAtUnixMs,scenario);
        assert.equal(r.pulses.length,0);
        const ids=r.observedPulses.map(p=>p.pipeFrameId);
        assert.equal(new Set(ids).size,ids.length);
        if(scenario==='renew'||scenario==='takeover')assert.ok(ids.length>0);
        assert.equal(r.reason,interrupt?'interrupted':'native_deadline');
        return;
      }
      assert.equal(Object.hasOwn(r,'observedPulses'),false);
      assert.equal(elapsed,expected[scenario],scenario);
      const count={takeover:1,renew:2,abstain:0,duplicate:1,epoch:1,invalid:0,continuous:30,'bridge-full':30,'bridge-unlocated':30,'bridge-brake':26,stop:1,focus:1,preselected:2,preexpiry:0,preempted:0};
      assert.equal(r.pulses.length,count[scenario],scenario);
      assert.equal(new Set(r.pulses.map(p=>p.pipeFrameId)).size,r.pulses.length);
      for(const p of r.pulses){
        assert.equal(p.sourceEpoch,epoch);assert.ok(p.capturedAtUnixMs<=p.publishedAtUnixMs&&p.publishedAtUnixMs<=p.decidedAtUnixMs);
        assert.ok(p.horizonUnixMs<=r.nativeDeadlineUnixMs);
      }
      if(scenario==='epoch')assert.equal(r.withheldPolls.source_changed,1);
      if(scenario==='abstain')assert.ok(r.withheldPolls.no_forward_agreement>1);
      if(interrupt)assert.equal(r.reason,'interrupted');
      if(scenario==='preexpiry')assert.equal(api.events().find(e=>e.type==='gpuSteeringDecision').reason,'expired_before_key_down');
      if(!interrupt)assert.equal(r.reason,r.keyUpAtUnixMs===stream.routeDeadline?'native_deadline':'model_pulse_expired');
    }}});
  }
});

const towerSunset=require('./fixtures/tower-exit-sunset.json');
function towerRead(view,change) {
    const rgb=require('node:zlib').inflateSync(Buffer.from(view.tile.rgb,'base64'));
    const options={bearing:157,map:{x:-1186.5,y:2206.9},
        request:{mission:'questStep',step:'explorationWaypointRelook',objective:'Explore for Adventure Rank',
            lowerReturnView:true,waypoints:[{map:'Teyvat',x:-1174,y:2196.8}]},
        contours:view.parts.map(c=>({x:c.x-c.width/2,y:c.y-c.height/2-30,width:c.width,height:c.height,
            area:c.rectangularity*(c.width-1)*(c.height-1)})),
        terrainTiles:[{...view.tile,rgb}]};
    if(change)change(options,rgb);
    return measure(options);
}

test('at the tower bend, the sky above the rock explains a sparse vertical contour without clearing ground',async()=>{
    for(const view of towerSunset.views) {
        const {observation,groundScans}=await towerRead(view);
        const {hud,session,frameId}=observation;
        assert.equal(groundScans,1);
        assert.equal(hud.enemyBarObservation.state,'ambiguous');
        assert.equal(hud.enemyBarObservation.candidateCount,view.parts.length);
        const {x,y}=view.tile;
        assert.deepEqual(hud.enemyBarDiagnostic.fieldCandidates[0].sunlitEdge,{
            session,frameId,capturedAt:hud.captureStamp.capturedAt,left:x,top:y,width:48,height:32});
    }
});

test('a similar contour without the surrounding rock, or with even one warning-colored pixel, stays unexplained',async()=>{
    for(const change of [
        s=>s.map.x+=12,
        s=>s.bearing=195,
        s=>s.request.waypoints[0].y+=10,
        s=>s.request.lowerReturnView=false,
        s=>s.request.mission='observe',
        (_,rgb)=>rgb.set([245,85,100],0),      // Warning
        (_,rgb)=>rgb.set([230,102,95],0),      // Muted red in the HP range
        (_,rgb)=>rgb.set([160,95,75],0),       // Dark outline
        (_,rgb)=>rgb.set([255,225,120],rgb.length-3), // Sky where the rock should continue
    ]) {
        const {observation}=await towerRead(towerSunset.views[0],change);
        assert.equal(observation.hud.enemyBarObservation.state,'ambiguous');
        assert.ok(!observation.hud.enemyBarDiagnostic.fieldCandidates.some(c=>c.sunlitEdge),String(change));
    }
});

test('on the walk back, identify the sloping ridge but keep the scan ambiguous',async()=>{
    for(const view of towerSunset.slopes){
        const read=edit=>towerRead(view,(scene,rgb)=>{
            scene.map={x:-1184.93,y:2206.08};
            scene.bearing=140.5;
            scene.request={mission:'navigation',objective:'Explore for Adventure Rank',
                groundHandoff:'world',requireMeasuredGround:true,waypoints:scene.request.waypoints};
            edit?.(scene,rgb);
        });
        const {groundScans,observation}=await read();
        assert.equal(groundScans,1);
        const {hud,session,frameId}=observation;
        assert.equal(hud.enemyBarObservation.state,'ambiguous');
        assert.deepEqual(hud.enemyBarDiagnostic.fieldCandidates[0].sunlitEdge,{
            session,frameId,capturedAt:hud.captureStamp.capturedAt,
            left:view.tile.x,top:view.tile.y,width:48,height:32});

        for(const edit of [
            // RGB of the bar over the ranged enemy. One pixel at the candidate center is enough.
            (scene,rgb)=>rgb.set([255,90,90],(16*48+24)*3),
            (scene,rgb)=>rgb.set(rgb.subarray(3*8*48,3*(8*48+6)),3*(8*48+42)),
            scene=>scene.bearing=157,
            scene=>scene.request.waypoints[0].x+=24
        ]){
            const {observation:obs}=await read(edit);
            assert.equal(obs.hud.enemyBarObservation.state,'ambiguous');
            assert.ok(!obs.hud.enemyBarDiagnostic.fieldCandidates.some(c=>c.sunlitEdge),String(edit));
        }
    }
});

// Kaeya stopped on the way back from the archer's camp. BetterGI saw
// a possible health bar on the tip of this tower. Keep the original
// 37 by 19 pixels, including the six rows of sky above and below it.
test('Kaeya recognizes Mondstadt’s spires from the east road', async () => {
    const tower = {
        x: 1559, y: 149, width: 5, height: 7, area: 6,
        rgb: 'eNqFlQlT20YUgP9rB2klr3bXOoxtSNMySZpprgHihBtMOMptfOH0x7QcNrbB5iinL2n7diU5EHrMfLOzluz36R0r81KC' +
        '74UU44JCSH7wCbHemn39htymaK9gesUYL8IPk4JSuCkmv20EQw+uDElLghcSMn5IblCQBWKCnM+gl3E66ehFInL1C+5m' +
        'om7e9vYGg0ctxWXMoUcWf7MX6uCub8nFg+CBKMZ3Aech3m6st27dTdFmUjt/qbeWWXfX8koxqUv+D/3coUQ5mYIfNuvw' +
        'nCOT8i02zwKOJ4HUbt4ZDQedPdNuU6S9YbpfY56oz9P4/6ITVYKwlgAi5yyJlOZsnncEBdsr2G7eaaXY1TBuEPXMQtcj' +
        'uLUU7f3uBLqiX9KEqBi4viYCYzH56GFyfYUkD9iCAuDIFbDcvNXNWtfvyZmjNZjaZOqZje5maa/keIVB0Y6CHLNiIhie' +
        'p9n5MyksJs9LxMaC4IKixfdssUrcrNXejF6+xg2GGkw5JUpdU65TpJuDW44HJepPrz/VfrKBTrpglmDNy4wK5j8gRGL1' +
        'Sk5327qfY5cjkSZDJ0yp6Ur1B+XybaS1zroZ04UWZ8LW+93PxzhkHRwTWOPBAP+XLth4Jbu9Zt58IOfD+glFNapUI0pt' +
        'QLl4od/NGZ3tqLtr8m2L71g8I/EnAaSFWCjq6x4r/Kr2P+ZML2+6JfN+kV0+x6eOXqXomCg1rJzoyvkwuhmNtDeZm43y' +
        'rZCdkF3ZmuLgN5fonWxZ1hR3M9EQ1sfLsF6G3U4azbheN8GlVohahd4ZA42YevlKb60Qd5vxjT5UrOuMb/tGWxpDXcYU' +
        'wK3NqPiOgPbxNqi7RjtL5OoDrptalaGK1B1TpUYH6lG1+Uy7nzN6a4T/RkMIX6V81TcykQhMeFDPuLDAw6wxvkL5F8oX' +
        'CU8TvhDgLZDuDLkbNS5GIrUoOqZqmahlqlSgfWygaqinjnb7EXcXDO+LwZcIX5asEBFtVT4z1ArOWjEezCc8xrIUgWWO' +
        '8FnCZwifDnCnSSdlXL2KNJJ6haIyVY8kYCwzpWKodUu7fhtpT2IXjGmDLxpceEP1KuFbTLw9+ro05fNUiMAyRfik8QDi' +
        'ThitUXz+XK856IiACAGHVJXAFXRsadC+u3HcnSXunMEXME9jvigBLxihpBlbuuTZhyymwvgTks/BxvtsdMfxza+R06RW' +
        'MdEhAYTogCIfMFYsrfmTDgl2JrA7jbkwGryfJug2ouI8lvzTl4CY3ifMPxkCEIm9+AgX3RRuvYv89UKvxtAhQwcEUAV9' +
        'HUNlSztJ6pcv9fZYpDeB+YzB56VxUQK6LVMc/L3wnxSCpwK8Bxv3I+6N49vXOrz8KzY6YOo+QftE/ROgSAB2ho4sdBzX' +
        'mj/rt+9xB34FhZoFo5y3tOwgnMQsnD75ZoY3QOp7Xd/VHcOQWj2Ojkx1n0qRof7xQAfrQRSVHXT6o379BrfGMCToTRti' +
        'EhZEK3uzRnuedleYu8O8LXE0/gbuv5mB'
    };
    function see(change) {
        return duskScan([tower], o => {
            o.map = {x: -1229.52, y: 2065.50};
            o.bearing = 178.5;
            if (change) change(o);
        });
    }

    const clear = await see();
    assert.equal(clear.rawCandidates.length, 1);
    assert.equal(clear.sunsetScenery.length, 1);
    assert.equal(clear.fieldCandidates.length, 0);

    for (const change of [
        o => o.map.y += 7,
        o => o.bearing -= 6,
        o => o.terrainTiles[0].rgb = Buffer.alloc(703 * 3).fill(Buffer.from([255, 80, 80]))
    ]) {
        const unknown = await see(change);
        assert.equal(unknown.sunsetScenery?.length || 0, 0);
        assert.equal(unknown.fieldCandidates.length, 1);
    }
});

test('a near-empty bar over a fire must still stop a walk', async () => {
    async function scan({health, label, x = 773, dark} = {}) {
        const rgb = Buffer.alloc(80 * 80 * 3).fill(Buffer.from(dark ? [170, 70, 50] : [255, 218, 18]));
        // The red ember beside Kaeya at the brazier.
        for (let y = 40; y < 44; y++) {
            for (let x = 40; x < 46; x++) rgb.set([240, 109, 79], 3 * (80 * y + x));
        }
        if (health) rgb.set([255, 90, 90], 3 * (80 * 41 + 41));
        const rows = groundRows();
        if (label) rows.push({text: 'Lv. 4', x, y: 480, width: 20, height: 10});

        const {observation} = await measure({
            rows, map: {x: -1358.27, y: 2002.03}, bearing: 203,
            contours: [{x, y: 507 - 30, width: 6, height: 4, area: 14}],
            terrainTiles: [{x: x - 40, y: 467, w: 80, h: 80, rgb}]
        });
        return observation.hud.enemyBarDiagnostic;
    }

    const clear = await scan();
    assert.equal(clear.embers.length, 1);
    assert.equal(clear.fieldCandidates.length, 0);

    for (const scene of [{health: true}, {label: true}, {x: 1448}, {dark: true}]) {
        const uncertain = await scan(scene);
        assert.ok(!uncertain.embers);
        assert.equal(uncertain.fieldCandidates.length, 1);
    }
});

test('keep a distant bar in the roadside danger check', async () => {
    const line = {x:799, y:132 - 30, width:45, height:2, area:44};
    const roadside = {x:-1303, y:2107};
    async function see(shape, map=roadside) {
        return duskScan([], options => {
            options.map = map;
            options.contours = [shape];
        });
    }
    const diagnostic = await see(line);
    assert.equal(diagnostic.rawCandidates.length, 0);
    assert.equal(diagnostic.fieldCandidates.length, 1);
    const [distant] = diagnostic.fieldCandidates;
    assert.deepEqual([distant.x, distant.y, distant.width, distant.height], [821.5, 133, 45, 2]);

    for (const result of [
        await see({...line, area:13}),
        await see({...line, y:388}),
        await see(line, {...roadside, y:2188})
    ]) assert.equal(result.fieldCandidates.length, 0);
});
