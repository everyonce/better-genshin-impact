const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

test('field combat uses a full-width scan on direct entry and final protection', () => {
  const context = {};
  const adapter = path.resolve(__dirname, '../../BetterGenshinImpact/User/JsScript/ActOnePilot/bgi.js');
  vm.runInNewContext(fs.readFileSync(adapter, 'utf8'), context);
  const scan = context.actOneRequestsGroundObservation;
  const combat = {mission:'questStep', step:'actTwoFieldCombat'};
  assert.equal(scan(combat, false, false), false);
  assert.equal(scan(combat, false, true), true);
  const direct={...combat,entryScene:'world',expectedFrameId:7};
  assert.equal(scan(direct,false,false,8),true);
  assert.equal(scan(direct,false,false,9),false);
  assert.equal(scan(direct,true,false,8),false);
  assert.equal(scan(combat, true, true), false);
  assert.equal(scan({mission:'questStep', step:'actTwoNativeCombat'}, false, true), false);
  assert.equal(scan({mission:'navigation',objective:'Talk to Amber',talkTo:'Amber'},false,false),true);
  assert.equal(scan({mission:'observe'}, false, false), true);
  assert.equal(scan({mission:'navigation', objective:'Explore for Adventure Rank', requireMeasuredGround:true}, false, false), true);
  assert.equal(scan({mission:'navigation', objective:'Explore for Adventure Rank'}, false, false), false);
});

test('heartbeat reports this session’s direct world entry and walking limit', () => {
  const pilot=path.resolve(__dirname,'../../BetterGenshinImpact/User/JsScript/ActOnePilot');
  const script=fs.readFileSync(path.join(pilot,'main.js'),'utf8');
  const engine=require(path.join(pilot,'engine.js'));
  // Run the real optional adviser discovery and the heartbeat together, as main.js does.
  const start=script.indexOf('    var gpuAdviserIdentity='),end=script.indexOf('    function checkStartupStop(',start);
  assert.ok(start>=0&&end>start);
  const source=script.slice(start,end);
  let status;
  const context={ActOnePilot:engine,session:'current-session',lastHeartbeat:0,runner:{getState:()=>({state:'idle',frameId:7,activeRequestId:null})},
      genshin:{betterGiProcessId:123,windowsSessionId:3,isRemoteDesktopSession:true},safetyFault:null,failure:null,
      file:{isExists:p=>{assert.equal(p,'gpu-adviser-config.json');return false;},
            writeTextSync:(_path,content)=>{status=JSON.parse(content);return true;}}};
  vm.runInNewContext(source+';heartbeat(true)',context);
  assert.equal(status.session,'current-session');assert.equal(status.frameId,7);assert.equal(status.fieldCombatWorldEntry,true);
  assert.equal(status.continuousGroundNavigation,true);assert.equal(status.continuousWalkLimitMs,65000);
  assert.equal(status.gpuAdviserFrameStream,false);assert.equal(status.gpuAdviserError,undefined);
});
