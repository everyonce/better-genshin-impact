const test = require('node:test');
const assert = require('node:assert/strict');
const {fit,reliable} = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/turn-compass.js');

function delta(after,turn){
    const light=d=>(d+45+720)%360<90?0.8:0;
    return Array.from({length:360},(_,i)=>light(i-after)-light(i-after+turn));
}

test('both directions and wraparound at the minimap’s zero heading',()=>{
    for(let yaw=0;yaw<360;yaw+=3){
        for(const turn of [-65,-24,-8,5,11,71]){
            const r=fit(delta(yaw,turn));
            assert.ok(reliable(r,turn*10));
            assert.equal(r.yaw,yaw);
            assert.equal(r.turn,turn);
        }
    }
});

test('require a strong gain and loss consistent with the observed turn',()=>{
    const sectors=delta(357,9);
    for(const sample of [sectors.slice(1), sectors.map(()=>0), sectors.map(x=>Math.max(0,x)),
            sectors.map(x=>Math.min(0,x)), sectors.map(x=>x*.3), sectors.map(()=>NaN)])
        assert.equal(reliable(fit(sample),90),false);
    for(const pixels of [NaN,0,749,-90])
        assert.equal(reliable(fit(sectors),pixels),false);
});
