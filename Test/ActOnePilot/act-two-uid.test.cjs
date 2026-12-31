const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const bgi=require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/bgi.js');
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
 // On leaving the guild, the full-screen read kept the colon while the crop kept the entire label.
 const digits='000000001',tail={text:':'+digits,x:1722,y:1052,width:139,height:23};
 const label={text:'UID:'+digits,x:5,y:37,width:537,height:38};
 const read=row=>ctx.actOneMergeControlCropRows([row],[label],1680,1040);
 assert.deepEqual(Array.from(read(tail),r=>r.text),[label.text]);
 for(const change of [{x:1712},{width:123},{text:':000000002'},{text:'::'+digits}])
    assert.equal(read({...tail,...change}).length,2);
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
