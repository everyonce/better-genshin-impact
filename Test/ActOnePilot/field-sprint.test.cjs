const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const script = fs.readFileSync(require.resolve(
    '../../BetterGenshinImpact/User/JsScript/ActOnePilot/bgi.js'
), 'utf8');

test('a sprint fits inside one step and releases both inputs on failure', async () => {
    // Exercise the adapter's actual key timer and release handler.
    const fn = name => {
        const start = script.indexOf(name);
        return script.slice(start, script.indexOf('\n    }', start) + 6);
    };
    async function step({tapFails=false, stale=false, stop=false, ordinary=false}={}) {
        let clock=0, mouse=false, presses=0, w=false;
        const ctx = vm.createContext({
            events:[], held:null, compass:null, heldSteeringReceipt:null, sprintHeld:false,
            Date:{now:()=>clock}, sleep:async ms=>{clock += ms;},
            checkStop(){if(stop && clock >= 60) throw Error('STOP');},
            keyDown:()=>{w=true;}, keyUp:()=>{w=false;},
            rightButtonClick(){
                assert.ok(w);
                mouse=true;
                presses++;
                if(tapFails) throw Error('Interrupted tap');
                clock+=60;
                mouse=false;
            },
            rightButtonUp(){mouse=false;}
        });
        vm.runInContext(fn('function release()') + '\n' + fn('async function boundedKey('), ctx);
        function verify(){if(stale && clock >= 60) throw Error('stale');}
        try {
            await ctx.boundedKey('VK_W', 400, 12, verify, null, ordinary ? null : {expires:2000});
            return {clock, presses};
        } finally {
            assert.equal(w || mouse || ctx.sprintHeld, false);
        }
    }
    assert.deepEqual(await step(), {clock:400, presses:1});
    assert.deepEqual(await step({ordinary:true}), {clock:400, presses:0});
    await assert.rejects(step({tapFails:true}), /Interrupted tap/);
    await assert.rejects(step({stale:true}), /stale/);
    await assert.rejects(step({stop:true}), /STOP/);
});
