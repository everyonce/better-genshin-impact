// Drive the real pilot, including its stop checks and parking protector,
// against recorded observations. Intercept every simulated game input.
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

async function approach(directory, frames, options={}) {
    const files=new Map(), ids=[], inputs=[], held=new Set();
    const {session='camp-walk',expectedUid:uid='1'.repeat(9)}=options.request||{};
    const goal={map:'Teyvat',x:-1178.748,y:2208.9365};
    let now=options.request?.createdAt??Date.now();
    const walkOptions=options.request?.step==='actTwoFieldCombat' ? {} : {
        mission:'navigation',requireMeasuredGround:true,fightOnContact:true
    };
    const req=Object.assign({id:'mission-'+'c'.repeat(32),session,objective:'Explore for Adventure Rank',
        waypoints:[goal],groundHandoff:'world',expectedFrameId:0,expectedUid:uid,deadlineMs:45000,
        createdAt:now},walkOptions,options.request);
    if(req.fightOnContact===undefined)delete req.fightOnContact;
    const read=n=>files.has(n)?files.get(n):fs.readFileSync(path.join(directory,n),'utf8');
    // Run the original account checks against a synthetic account in memory.
    files.set('navigation-safety.js',read('navigation-safety.js').replace(/\d{9,10}(?=\$\/)/g,uid));
    if(options.approval!=='absent'){
        const reviewed={reviewed:true,requestId:req.id,session,frameId:req.expectedFrameId,witnessFrameId:req.expectedFrameId,
            createdAt:now-1,route:{waypoints:req.waypoints,objective:req.objective}};
        if(options.approval==='used')reviewed.usedAt=now;
        files.set('navigation-safety-request.json',JSON.stringify(reviewed));
        const source={session,frameId:0,timestamp:now-300,map:{map:'Teyvat',x:-1176,y:2198},
            hud:{world:true,groundControls:true,enemyBars:[]},ocr:[{text:uid,x:1700,y:1060}]};
        files.set('observations/'+session+'/frame-0000.json',JSON.stringify(source));
    }
    const down=k=>{held.add(k);inputs.push(k)};
    const up=k=>held.delete(k);
    const file={readTextSync:read,writeTextSync:(n,v)=>{files.set(n,v);return true},
        isExists:n=>files.has(n)||fs.existsSync(path.join(directory,n))};
    const runtime=vm.createContext({
        Date:class extends Date {static now(){return now}},
        genshin:{windowsSessionId:2,isRemoteDesktopSession:true,isGameForeground:true},
        sleep:async ms=>{now+=ms},
        keyUp:up,keyDown:down,keyPress:k=>{down(k);up(k)},moveMouseBy:(x,y)=>inputs.push([x,y]),
        leftButtonDown:()=>down('left'),leftButtonUp:()=>up('left'),rightButtonUp:()=>up('right'),
        file,
        dispatcher:{
            GetLinkedCancellationTokenSource:()=>({Token:{},Dispose(){},Cancel(){},CancelAfter(){}}),
            RunCombatScript:async()=>{inputs.push('attack');now+=700;}
        }
    });
    for(const source of ['engine.js','bgi.js','mission.js'])vm.runInContext(read(source),runtime,{filename:source});
    // Substitute the game's capture device inside the adapter so its last
    // observation and the engine's immutable copy reflect the same frame.
    const body=vm.runInContext('createActOneAdapter.toString()',runtime);
    const start=body.lastIndexOf('        observe: async function');
    if(start<0)throw Error('Missing capture method');
    const recorded=body.slice(0,start)+
        'observe:async (s,i)=>(lastObservation=takeFrame(s,i,request))};}';
    runtime.actTwoOriginalAccount=ocr=>ocr.some(r=>r.x>1600&&r.y>1020&&String(r.text).includes(uid));
    runtime.takeFrame=(s,i,active)=>{
        if(i>100)throw Error('Capture budget exceeded');
        if(options.stopAt===i)file.writeTextSync('stop.json',JSON.stringify({session,createdAt:req.createdAt+5}));
        const replay=JSON.parse(JSON.stringify(frames(i,inputs,active)));
        ids.push(replay.frameId);
        // Simulate a 300 ms capture and recognition pass.
        const capturedAt=now+5;
        now+=300;
        for(const row of replay.ocr)row.text=row.text.replace(/\d{9,10}/g,uid);
        const h=replay.hud, identity={session:s,frameId:i,capturedAt};
        for(const k of ['captureStamp','enemyBarObservation']){
            if(h[k])Object.assign(h[k],identity);
        }
        return {...replay,...identity,timestamp:now,
            screenshotPath:'observations/'+s+'/frame-'+String(i).padStart(4,'0')+'.png'};
    };
    const api=vm.runInContext('('+recorded+')',runtime)(2,options.stream && {gpuAdviserIdentity:{session,expectedUid:uid}});
    api.pinObservation=()=>{};
    api.write=file.writeTextSync;
    const runner=runtime.ActOnePilot.create(api,{session,enableInput:true});
    // The Python route test pipes its actual request through this runner.
    // The first combat sighting precedes the request that responds to it.
    const direct=req.step==='actTwoFieldCombat';
    if(direct)now-=req.expectedFrameId*300+1;
    while(runner.getFrame()<req.expectedFrameId)await runner.observe();
    if(direct)now=Math.max(now,req.createdAt+1);
    const status=await runner.process(req,()=>runtime.ActOneMission).catch(error=>{
        // A protected interruption reports a failed walk with its pause proof.
        // Only the caller can decide whether that is an expected outcome.
        const reported=JSON.parse(files.get('receipt.json')||'{}');
        if(reported.status==='failed'&&reported.details.reason===error.message)return 'failed';
        throw error;
    });
    const observations=ids.map((_,i)=>JSON.parse(files.get(
        'observations/'+session+'/frame-'+String(i+1).padStart(4,'0')+'.json')));
    return {status,request:req,receipt:JSON.parse(files.get('receipt.json')),inputs,ids,held:[...held],observations};
}

const row=(text,x,y,width=200,height=32)=>({text,x,y,width,height});

// Kaeya faces a close melee target until the fake game receives an attack.
// Only an inventory input changes the scene to the verified Weapons screen.
function camp(i,inputs){
    const inventory=inputs.includes('VK_B'), alive=!inventory&&!inputs.includes('attack');
    const enemyBars=alive?[{x:890,y:495,width:106,height:8,rectangularity:.97}]:[];
    const screen=inventory?[
        row('Weapons',140,30,98),row('Weapons 10/2000',1600,30),row('Dull Blade',1400,120)
    ]:[row('Kaeya',1675,445)];
    if(!alive&&!inventory)screen.push(row('Character EXP × 10',300,500));
    return {
        frameId:i,map:inventory?null:{map:'Teyvat',x:-1177,y:2200,cameraAngle:0},
        ocr:[...screen,row('UID: '+'1'.repeat(9),1770,1060)],
        hud:{
            world:!inventory,health:inventory?null:{current:4015,max:4015},
            dialogueReady:false,choice:false,journal:false,bigMap:false,climbing:false,auto:false,
            groundControls:!inventory,objectives:[],captureStamp:{source:'game-capture-start'},
            enemyBars,enemyBarDiagnostic:{fieldCandidates:enemyBars},
            enemyBarObservation:{version:1,kind:'normal-ground-enemy-observation-v1',
                state:alive?'threat':'clear',acceptedCount:enemyBars.length,candidateCount:enemyBars.length}
        }
    };
}

// Use the surveyed firing position, party rows and centered bow sight.
// Apply each input to the scene so the real pilot can play the encounter
// from contact with the guard through the walk's terminal capture.
function towerFight(){
    let lastGuardXp;
    return function(i,inputs){
        const o=camp(i,inputs);
        if(!o.hud.world)return o;
        const h=o.hud, guard=!inputs.includes('attack'), archer=!inputs.includes('VK_LBUTTON');
        if(!guard && lastGuardXp===undefined)lastGuardXp=i+3;
        const amber=inputs.lastIndexOf('VK_2')>inputs.lastIndexOf('VK_3');
        const aiming=amber&&inputs.filter(k=>k==='VK_R').length%2===1;
        Object.assign(o.map,{x:-1181.26,y:2204.8,cameraAngle:aiming?313:316.5});

        o.ocr=o.ocr.filter(r=>r.text.startsWith('UID'));
        if(amber){
            h.health={current:1809,max:1809};
            o.ocr.push(row('Amber',1662,355),row('Kaeya',1692,437),row('3',1854,445),
                row('R',aiming?1712:1588,1024));
        }else o.ocr.push(row('Amber',1690,349),row('Kaeya',1664,441),row('2',1852,349));
        if(i<=lastGuardXp || !archer)o.ocr.push(row('Character EXP × 10',300,500));

        const elevated={x:955,y:amber?174:191,width:66,height:4,rectangularity:.977};
        if(archer&&!aiming)h.enemyBars.push(elevated);
        h.enemyBarDiagnostic.fieldCandidates=h.enemyBars;
        const count=h.enemyBars.length;
        h.groundControls=!aiming;
        h.bowAimBars=aiming&&archer?[{left:924,y:479,width:62,height:4}]:[];
        Object.assign(h.enemyBarObservation,{state:count?'threat':'clear',acceptedCount:count,candidateCount:count});
        return o;
    };
}

module.exports={approach,camp,towerFight};
