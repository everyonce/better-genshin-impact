const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'), vm=require('node:vm');
const path='../../BetterGenshinImpact/User/JsScript/ActOnePilot/bgi.js';
const bridge=vm.createContext({});
vm.runInContext(fs.readFileSync(require.resolve(path),'utf8'),bridge);
function setup({epoch='A',at=7600,ocrEnd=7780,ready=7800}={}){
    const stream={sourceEpoch:'A',earlyRead:{keyDownAt:7000,keyUpAt:7800,requestId:'guarded-step'},
        frame:{session:'test',frameId:12}};
    let time=7800;
    const hud={readAt:ocrEnd,full:{rows:[]},tracker:{rows:[]}};
    const native={disposed:false,capturedAt:at,epoch,source:91,hud:JSON.stringify(hud),dispose(){this.disposed=true;}};
    const observer={checkStop(){},now:()=>time,sleep:ms=>{time+=ms;},take(s,r,n){
        assert.deepEqual([s,r,n],['test','guarded-step',12]);
        return time>=ready?native:null;
    }};
    return {native,stream,observer,read:()=>bridge.actOneTakeWalkingFrame(stream,observer)};
}

test('borrow an in-motion image after key-up, keeping its actual capture time',async()=>{
    const {native,stream,read}=setup({ready:7840});
    const taken=await read();
    assert.equal(taken.sample,native);
    assert.equal(stream.earlyRead.capturedAt,7600);
    assert.equal(native.disposed,false);
});

test('discard the wrong render, late image, or invalid word-read time',async()=>{
    for(const options of [{epoch:'B'},{at:7549},{at:7801},{ocrEnd:7599},{ocrEnd:7801}]){
        const {read,native,stream}=setup(options);
        assert.equal(await read(),null);
        assert.equal(native.disposed,true);
        assert.equal(stream.earlyRead.capturedAt,undefined);
    }
});

test('stop polling after 60 ms and respect cancellation during that wait',async()=>{
    assert.equal(await setup({ready:7900}).read(),null);
    const {read,observer}=setup({ready:7840});
    observer.checkStop=()=>{if(observer.now()>7800)throw Error('STOP');};
    await assert.rejects(read(),/STOP/);
});

test('record why the native sample was rejected and its actual age at key-up',async()=>{
    for(const [options,reason,lead] of [
        [{epoch:'B'},'capture restarted',200],
        [{at:7549},'early render',251],
        [{at:7801},'late render',-1],
        [{ocrEnd:7801},'incomplete HUD',200],
        [{ready:7900},'no sample by deadline',undefined]
    ]){
        const {read,stream}=setup(options);
        assert.equal(await read(),null);
        assert.equal(stream.earlyRead.rejected,reason);
        assert.equal(stream.earlyRead.renderBeforeReleaseMs,lead);
    }
    const {read,stream}=setup({at:7550,ready:7860});
    assert.ok(await read());
    assert.equal(stream.earlyRead.rejected,undefined);
    assert.equal(stream.earlyRead.renderBeforeReleaseMs,250);
    assert.equal(stream.earlyRead.readyAfterReleaseMs,60);
});
