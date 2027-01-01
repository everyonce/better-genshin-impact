const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const bgi=require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/bgi.js');

test('a camera command can recover its own missing ID from the same field image',()=>{
    const request={mission:'questStep',step:'explorationWaypointRelook'};
    const pos={map:'Teyvat',x:-938.2,y:2226.7};
    const field=[{text:'Leave city',x:80,y:210,width:122,height:30}];
    let calls=0;
    // Dimensions from the enlarged crop on the image where the patrol stopped.
    const id={text:'UID:314159265',x:6,y:37,width:532,height:63};
    const read=(...area)=>{
        assert.deepEqual(area,[1680,1040,240,40]);
        calls++;
        return [id,{text:'Q',x:371,y:0,width:75,height:24}];
    };
    const result=bgi.observeAccount(request,field,false,pos,true,read);
    assert.equal(calls,1);
    assert.deepEqual(result,[...field,{
        text:id.text,x:1682,y:1040+37/3,width:532/3,height:21
    }]);
    assert.equal(field.length,1);

    const other={...result[1],text:'UID:112223334'};
    const fail=()=>assert.fail('unexpected OCR call');
    const existing=[other];
    assert.equal(bgi.observeAccount(request,existing,false,pos,true,fail),existing);
    assert.equal(bgi.observeAccount(request,field,true,null,false,fail),field);
    assert.equal(bgi.observeAccount(request,field,false,pos,false,fail),field);
    assert.equal(bgi.observeAccount(null,field,false,pos,true,fail),field);

    const numbers=bgi.observeAccount(request,field,false,pos,true,()=>[
        id,{...id,text:other.text},{...id,text:'12345678'}
    ]);
    assert.deepEqual(numbers.map(r=>r.text),[field[0].text,id.text,other.text]);
});
test('keep the complete UID from the crop if the full view loses the U', () => {
    const vm = require('node:vm');
    const source = require.resolve('../../BetterGenshinImpact/User/JsScript/ActOnePilot/bgi.js');
    const ctx = vm.createContext({});
    vm.runInContext(fs.readFileSync(source, 'utf8'), ctx);

    // Both original boxes, including the 3x crop coordinates, at the tower.
    const full = {text: 'ID: 000000001', x: 1696, y: 1047, width: 167, height: 30};
    const crop = {text: 'UID:000000001', x: 9, y: 37, width: 530, height: 65};
    const join = (...rows) => ctx.actOneMergeControlCropRows(rows, [crop], 1680, 1040);
    const [complete] = join();
    assert.equal(complete.text, crop.text);
    assert.deepEqual(Array.from(join(full)), [complete]);

    // Distinct account, distinct location, and no independent crop.
    const different = {...full, text: 'ID: 000000002'};
    for (const other of [different, {...full, width: 155}, {...full, y: 1040, height: 12}]) {
        assert.equal(join(other).length, 2);
    }
    assert.equal(ctx.actOneCanonicalUidRows([full, complete]).length, 2);
    assert.equal(join(full, different).length, 3);
});

test('only the crop loses the I in the UID label while fighting the tower guards',()=>{
 const vm=require('node:vm'),ctx=vm.createContext({});
 vm.runInContext(fs.readFileSync(require.resolve('../../BetterGenshinImpact/User/JsScript/ActOnePilot/bgi.js'),'utf8'),ctx);
    const pairs=[
        [{"x":1722,"y":1048,"width":147,"height":29,"text":":600000000"},{"text":"UD:600000000","x":5,"y":37,"width":537,"height":38}],
        [{"x":1732,"y":1052,"width":129,"height":23,"text":"600000000"},{"text":"UD:600000000","x":5,"y":37,"width":537,"height":38}],
        [{"x":1730,"y":1048,"width":133,"height":29,"text":"600000000"},{"text":"UD:600000000","x":5,"y":37,"width":537,"height":38}],
        [{"x":1730,"y":1048,"width":133,"height":29,"text":"600000000"},{"text":"UD:600000000","x":5,"y":37,"width":536,"height":38}]
    ];
    const merge=(full,crop)=>Array.from(ctx.actOneMergeControlCropRows(full,crop,1680,1040));
    for(const [digits,crop] of pairs){
        assert.deepEqual(merge([digits],[crop]),[digits]);

        const conflicting={...crop,text:crop.text.replace('600','601')};
        assert.equal(merge([digits],[conflicting]).length,2);
        assert.equal(merge([digits],[{...crop,width:crop.width-30}]).length,2);
        const alone=merge([],[crop]);
        assert.equal(alone[0].text,crop.text);
        const onFullScreen=[digits,...alone];
        assert.equal(ctx.actOneCanonicalUidRows(onFullScreen,onFullScreen).length,2);
        assert.equal(ctx.actOneCanonicalUidRows(onFullScreen).length,2);
    }
});

test('a cropped reread confirms guild glare only when both boxes and all digits agree', () => {
    const digits = '314159265';
    const rows = [{text:'JID: '+digits, x:1690, y:1048, width:173, height:27}];
    const crop = {text:digits, x:6, y:36, width:378, height:39};
    const result = bgi.checkDamagedUidLabel(rows, (...box) => {
        assert.deepEqual(box, [1734,1040,150,40]);
        return [crop];
    });
    assert.deepEqual(result, [...rows,{text:digits,x:1736,y:1052,width:126,height:13}]);
    assert.equal(bgi.originalAccount(result), false);
    // The detach prompt above the UID reaches the left edge of the old crop.
    const onRock = [{text:'ID:'+digits,x:1696,y:1049,width:167,height:28}];
    const clippedBox = {...crop,x:-1,y:37,width:382,height:68};
    const confirmed = bgi.checkDamagedUidLabel(onRock,()=>[clippedBox]);
    assert.deepEqual(confirmed.map(r=>r.text),['ID:'+digits,digits]);

    // A dusk frame under the windmill. The enlarged digit box fits
    // completely inside the label but ends nine pixels earlier.
    const street=[{text:'JID: '+digits,x:1694,y:1046,width:175,height:29}];
    const dusk={...crop,x:8,y:38,width:369,height:63};
    const check=box=>bgi.checkDamagedUidLabel(street,()=>[box]);
    assert.equal(check(dusk).length,2);
    for (const patch of [{text:'314159266'},{height:75},{width:357}])
        assert.equal(check({...dusk,...patch}),street);

    for (const reading of [[],[crop,crop],[{...crop,text:digits+'0'}],[{...crop,x:60}],[{...crop,y:0}]])
        assert.equal(bgi.checkDamagedUidLabel(rows, () => reading), rows);
    for (const changed of [{text:'UID: '+digits}, {text:'ID: 987654321'}, {height:null}, {width:90}]) {
        const multiple = rows.concat({...rows[0],...changed});
        assert.equal(bgi.checkDamagedUidLabel(multiple, () => assert.fail('Unexpected crop')), multiple);
    }
});
test('matching full and cropped UID reads remain valid; conflicting or absent identities fail',()=>{
 const o=JSON.parse(fs.readFileSync(__dirname+'/act-two-duplicate-uid.fixture.json','utf8'));
 assert.equal(bgi.originalAccount(o.ocr),true);
 assert.equal(bgi.originalAccount(o.ocr.concat({text:'UID: 665976391',x:1680,y:1052})),false);
 assert.equal(bgi.originalAccount([{text:'693306810',x:1500,y:1052}]),false);
 assert.equal(bgi.originalAccount([]),false);
});

test('guild frame 6 full-screen digits and scaled UID form one native OCR row',()=>{
 const vm=require('node:vm'),ctx=vm.createContext({});
 vm.runInContext(fs.readFileSync(require.resolve('../../BetterGenshinImpact/User/JsScript/ActOnePilot/bgi.js'),'utf8'),ctx);
 const {rows}=require('./guild-uid-frame-6.fixture.json'),[bare,named]=rows;
 const raw={...named,x:(named.x-1680)*3,y:(named.y-1040)*3,width:named.width*3,height:named.height*3};
 const merged=ctx.actOneMergeControlCropRows([bare],[raw],1680,1040);
 assert.equal(merged.length,1);assert.equal(merged[0].text,named.text);assert.equal(merged[0].x,named.x);
 const historical=require('./act-two-duplicate-uid.fixture.json').ocr.find(r=>/^[0-9]{9}$/.test(r.text)).text;
 const original=pair=>pair.map(r=>({...r,text:r.text.replace('123456789',historical)}));
 assert.equal(bgi.originalAccount(original(merged)),true);
 assert.deepEqual(Array.from(ctx.actOneCanonicalUidRows([named,bare])),[named]);
 // On two departures from Katheryne the full-screen label lost "UID".
 // Reproduce both bounding boxes and the original 3× crop measurements.
 const digits='000000001';
 for(const [tail,crop] of [
    [{text:':'+digits,x:1722,y:1052,width:139,height:23},{x:5,width:537}],
    [{text:': '+digits,x:1724,y:1048,width:139,height:29},{x:3,width:541}],
 ]) {
    const label={text:'UID:'+digits,y:37,height:38,...crop};
    const read=(...rows)=>Array.from(ctx.actOneMergeControlCropRows(rows,[label],1680,1040));
    assert.deepEqual(read(tail).map(r=>r.text),[label.text]);
    assert.equal(read(tail,{...tail}).length,3);
    for(const change of [{x:1712},{width:123},{y:1039},
        ...[':000000002',': 000000002','::'+digits,':  '+digits,': 0'+digits,'A: '+digits].map(text=>({text}))]){
        assert.equal(read({...tail,...change}).length,2,JSON.stringify(change));
    }
 }
 const alt=rows.map(r=>({...r,text:r.text.replace('123456789','1234567890')}));
 assert.deepEqual(Array.from(ctx.actOneCanonicalUidRows(alt)),[alt[1]]);
 for(const pair of [[bare,{...named,text:'UID:123456780'}],[bare,{...named,x:named.x+12}],
         [bare,{...named,y:1066}],[bare,{...named,width:undefined}],[bare,{...named,x:1679}],
         [bare,{...named,text:bare.text}],[named,{...named}],[bare,named,{...bare,x:1610}]]){
     assert.deepEqual(Array.from(ctx.actOneCanonicalUidRows(pair)),pair);
     assert.equal(bgi.originalAccount(original(pair)),false);
 }
 assert.equal(bgi.originalAccount(original([bare,{text:'UID:1123456789',x:1680,y:1024}])),false);
});

test('an unclipped account crop can be almost as tall as the full-screen read',()=>{
 const vm=require('node:vm'),ctx=vm.createContext({});
 vm.runInContext(fs.readFileSync(require.resolve('../../BetterGenshinImpact/User/JsScript/ActOnePilot/bgi.js'),'utf8'),ctx);
 const full={text:'UID: 123456789',x:1682,y:1050,width:181,height:27};
 for(const [x,y,width,height] of [[6,38,533,63],[4,36,535,68]]){
   const crop={text:'UID:123456789',x,y,width,height};
   const merge=row=>Array.from(ctx.actOneMergeControlCropRows([full],[row],1680,1040));
   assert.deepEqual(merge(crop),[full]);

   // These two boxes establish one printed label when both sources are known.
   const scaled={...crop,x:1680+x/3,y:1040+y/3,width:width/3,height:height/3};
   assert.equal(ctx.actOneCanonicalUidRows([full,scaled]).length,2);
   assert.equal(ctx.actOneCanonicalUidRows([full,scaled],[full,scaled]).length,2);

   for(const other of [{...crop,text:'UID:123456780'},{...crop,text:'UID:1234567890'},
                       {...crop,x:x+36,width:width-36},{...crop,y:60}])
     assert.equal(merge(other).length,2);
 }
});

test('overlapping printed UID labels at full and crop scales can differ in colon padding',()=>{
 const vm=require('node:vm'),ctx=vm.createContext({});
 vm.runInContext(fs.readFileSync(require.resolve('../../BetterGenshinImpact/User/JsScript/ActOnePilot/bgi.js'),'utf8'),ctx);
 check({x:1682,y:1050,width:181,height:27},{x:1680+1/3,width:180+1/3});
 // On the bright stairs, left edges are 5 pixels apart after converting from the enlarged crop.
 check({x:1688,y:1048,width:175,height:29},{x:1682+2/3,width:178});
 // At the guild desk the full-screen box starts one pixel left of the crop.
 check({x:1679,y:1044,width:185,height:33},{x:1681+1/3,width:179+1/3});
 function check(screen,footer){
   const uid='123456780';
   const full={text:'UID: '+uid,...screen};
   const crop={text:'UID:'+uid,...footer,y:1052+1/3,height:12+2/3};
   const raw={...crop,x:(crop.x-1680)*3,y:(crop.y-1040)*3,width:crop.width*3,height:crop.height*3};
   assert.deepEqual(Array.from(ctx.actOneMergeControlCropRows([full],[raw],1680,1040)),[full]);
   assert.deepEqual(Array.from(ctx.actOneCanonicalUidRows([crop,full])),[full]);
   assert.deepEqual(Array.from(ctx.actOneMergeControlCropRows([full],[{...raw,text:full.text}],1680,1040)),[full]);
   assert.deepEqual(Array.from(ctx.actOneCanonicalUidRows([full,{...crop,text:full.text}])),[full]);
   for(const other of [{...crop,text:'UID:123456781'},{...crop,x:full.x+6,width:full.width-6},
           {...crop,y:1067},{...crop,height:25},{...crop,x:1679},full]){
     assert.deepEqual(Array.from(ctx.actOneCanonicalUidRows([full,other])),[full,other]);
   }
   assert.equal(ctx.actOneCanonicalUidRows([full,crop,{...full}]).length,3);
 }
});

test('confirm that differently padded boxes enclose the same label at the city gate',()=>{
 const vm=require('node:vm'),ctx=vm.createContext({});
 vm.runInContext(fs.readFileSync(require.resolve('../../BetterGenshinImpact/User/JsScript/ActOnePilot/bgi.js'),'utf8'),ctx);
 // Two crop coordinates land between pixels when scaled back to the full image.
 const full={text:'UID: 111222333',x:1684,y:1048,width:181,height:27};
 const crop={text:'UID:111222333',x:5047/3,y:3158/3,width:177,height:21};
 const img={srcMat:{width:1920,height:1080}};
 // White letter and digit bounds in the original frame's lower-right corner.
 let shapes=[
  [5,3,13,16], [22,3,4,15], [30,3,13,15], [46,8,3,2], [46,15,3,3],
  [59,3,11,16], [72,3,11,16], [85,3,11,16], [99,3,11,16], [114,3,12,16],
  [130,3,11,16], [143,3,12,16], [157,3,5,16], [166,3,12,16]
 ];
 let checks=0,disposed=0;
 const dispose=()=>disposed++;
 ctx.OpenCvSharp={OpenCvSharp:{
  Mat:function(){return {dispose,inRange(){checks++;return {dispose,findContoursAsArray:()=>shapes}}}},
  Scalar:function(){},Rect:function(){},
  Cv2:{boundingRect:([x,y,width,height])=>({x,y,width,height})},
  RetrievalModes:{},ContourApproximationModes:{}
 }};
 const rows=[crop,full];
 const merge=ctx.actOneCanonicalUidRows;
 assert.equal(merge(rows,[full]),rows);
 assert.equal(merge(rows,null,img),rows);
 assert.equal(merge([full],[full],img).length,1);
 assert.equal(checks,0);

 const zoom={text:crop.text,x:7,y:38,width:531,height:63};
 const merged=ctx.actOneMergeControlCropRows([full],[zoom],1680,1040,img);
 assert.deepEqual(Array.from(merged),[full]);
 assert.equal(checks,1);
 assert.equal(disposed,2);

 // On the following walk the account label had extra padding at the top.
 const bridge={...full,x:1683,y:1044,height:33};
 const bridgeZoom={...zoom,x:5,width:535,height:64};
 assert.deepEqual(Array.from(ctx.actOneMergeControlCropRows([bridge],[bridgeZoom],1680,1040,img)),[bridge]);

 // Require the account prefix too, even if every digit is still inside.
 const cut={...full,x:full.x+4,width:full.width-4};
 assert.equal(merge([cut,crop],[cut],img).length,2);
 assert.equal(merge([full,{...crop,text:'UID:111222334'}],[full],img).length,2);
 shapes.pop();
 assert.equal(merge(rows,[full],img),rows);
});

test('different OCR padding on the same label at the guild desk',()=>{
 const vm=require('node:vm'),ctx=vm.createContext({});
 vm.runInContext(fs.readFileSync(require.resolve('../../BetterGenshinImpact/User/JsScript/ActOnePilot/bgi.js'),'utf8'),ctx);

  // Full-frame and 3x crop boxes from a live city departure. Use a dummy ID.
  const full={text:'UID: 123456789',x:1686,y:1048,width:177,height:29};
  const roi={text:'UID:123456789',x:1,y:37,width:543,height:38};
  const join=tile=>ctx.actOneMergeControlCropRows([full],tile,1680,1040);
  const merged=join([roi]);
  assert.equal(merged.length,1);
  assert.equal(merged[0],full);

  // The extra tolerance requires independent sources. Preserve conflicts.
  const overlay={...roi,x:1680+roi.x/3,y:1040+roi.y/3,width:roi.width/3,height:roi.height/3};
  assert.equal(ctx.actOneCanonicalUidRows([full,overlay]).length,2);
  assert.equal(ctx.actOneMergeControlCropRows([],[
      {...full,x:18,y:24,width:531,height:87}, roi],1680,1040).length,2);
  for(const change of [{text:'UID:123456788'},{y:93},{x:-36,width:579}]){
    assert.equal(join([{...roi,...change}]).length,2);
  }
});

test('read the UID when a colored name shows through its last digits',()=>{
    const mission=require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/mission.js');
    const uid='123456780';
    // Full-frame, enlarged, and white-text boxes in the same SIREN image.
    const label={text:'UID:',x:1680,y:1050};
    const mixed={text:'UID: '+uid+'n',x:4,y:21,width:592,height:92};
    const white={text:'UID: '+uid,x:10,y:37,width:529,height:64};
    const request={mission:'observe'};
    function read(crop=[mixed],filtered=[white],full=[label]){
        return bgi.observeAccount(request,full,false,{map:'Teyvat'},true,()=>crop,
            ()=>{assert(filtered,'unnecessary extra OCR');return filtered;});
    }
    function sees(rows,id=uid){return mission.namedDialogueAccount({ocr:rows},id);}

    const good=read();
    assert(sees(good));
    assert(!sees(good,uid+'1'));
    assert(good.some(v=>v.text===mixed.text)); // Preserve both readings.
    for(const instead of [
        {text:'UID: 123456781'}, {text:'UID: 1123456780'}, {text:'UID: 123456780n'},
        {x:120}, {y:99}, {width:3}, {height:0}
    ]) assert(!sees(read([mixed],[{...white,...instead}])));

    // Conflicting or missing identities, and a clear number at either size.
    const other={...white,text:'UID: 1123456780'};
    assert(!sees(read([mixed],[white,other])));
    assert(!sees(read([mixed],null,[label,{...label,text:other.text+'?'}])));
    assert(!sees(read([],null)));
    assert(sees(read([white],null)));
    assert(sees(read([],null,[{...label,text:white.text}])));
    assert(sees(read([{...mixed,text:other.text+'n'}],[other]),'1123456780'));
});
