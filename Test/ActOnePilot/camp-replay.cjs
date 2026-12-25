// Drive the real pilot, including its stop checks and parking protector,
// against recorded observations. Intercept every simulated game input.
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

async function approach(directory, frames, options={}) {
    const files=new Map(), ids=[], inputs=[], held=new Set(), session='camp-walk', uid='1'.repeat(9);
    const goal={map:'Teyvat',x:-1178.748,y:2208.9365};
    let now=Date.now();
    const req=Object.assign({id:'mission-'+'c'.repeat(32),mission:'navigation',session,
        objective:'Explore for Adventure Rank',requireMeasuredGround:true,waypoints:[goal],groundHandoff:'world',
        expectedFrameId:0,expectedUid:uid,deadlineMs:45000,createdAt:now,fightOnContact:true},options.request);
    if(req.fightOnContact===undefined)delete req.fightOnContact;
    const read=n=>files.has(n)?files.get(n):fs.readFileSync(path.join(directory,n),'utf8');
    // Run the original account checks against a synthetic account in memory.
    files.set('navigation-safety.js',read('navigation-safety.js').replace(/\d{9,10}(?=\$\/)/g,uid));
    if(options.approval!=='absent'){
        const reviewed={reviewed:true,requestId:req.id,session,frameId:0,witnessFrameId:0,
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

module.exports={approach};
