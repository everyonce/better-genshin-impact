const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),vm=require('vm'),c={},source=fs.readFileSync('BetterGenshinImpact/User/JsScript/ActOnePilot/bgi.js','utf8');vm.runInNewContext(source,c);const o=require('./act-two-hideout-leyline-probe-rejection.fixture.json'),g=require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/act-two-field.js');
test('actual probe rejection names missing same-frame level anchor and preserves field guards',()=>{assert.equal(g.failureReason(o,o,o.timestamp,o.session),'field_level_label_missing_same_frame_bar_anchor');const rows=o.hud.enemyBarDiagnostic.localReads[0].rows,merged=c.actTwoMergeLeyLineLevelRows(o.ocr,rows,o.hud),w={...o,ocr:merged};assert.equal(merged.length,o.ocr.length+1);assert.equal(g.ready(w,w,w.timestamp,w.session,false,true,false,false,{frameId:1},false,true),true);});
test('observation transfers crop labels only after regional enemy bar scan supplies anchors', () => {
    const scan = source.search(/hud\.enemyBars\s*=\s*readEnemyBars\(img,\s*rows,\s*request\.step==='actTwoInformantCombat'\s*\?\s*5\s*:\s*fieldLevel\b[^)]*\)/);
    const merge = source.indexOf('if(regionalObservation)rows=actTwoMergeLeyLineLevelRows(rows,objectiveRows,hud);');
    assert(scan > 0 && merge > scan && merge - scan < 1500);
    const rows = c.actTwoMergeLeyLineLevelRows(o.ocr, o.hud.enemyBarDiagnostic.localReads[0].rows, {...o.hud,enemyBars:[]});
    assert.equal(rows.length, o.ocr.length);
});
