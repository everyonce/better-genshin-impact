const test = require('node:test');
const assert = require('node:assert/strict');
const mission = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/mission.js');
const engine = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/engine.js');
const sensor={};
require('node:vm').runInNewContext(require('node:fs').readFileSync(
    require.resolve('../../BetterGenshinImpact/User/JsScript/ActOnePilot/bgi.js'),'utf8'),sensor);

test('when approaching an NPC, locate the field key on the same row as their name',()=>{
    const label={text:'Katheryne',x:1209,y:518,width:167,height:44};
    const raw={text:'F',x:290,y:20,width:70,height:78};
    const scene={world:true},q={mission:'dialogue',talkTo:'Katheryne'};
    const key=sensor.namedInteractionKey;
    const found=key([label],q,scene,(...rect)=>{
        assert.deepEqual(rect,[1010,518,150,40]);
        return [raw];
    });
    assert.equal(found.text,'F');assert.equal(found.y,518+20/3);
    const skip=()=>assert.fail('No crop needed');
    const look={mission:'questStep',step:'explorationWaypointRelook'};
    assert.equal(key([label],look,scene,()=>[raw]).text,'F');
    assert.equal(key([label,{...label,text:'Alfry'}],look,scene,skip),null);
    assert.equal(key([label],{...look,step:'worldInventory'},scene,skip),null);
    for(const rows of [[],[label,found],[label,label],[{...label,y:850}]])
        assert.equal(key(rows,q,scene,skip),null);
    assert.equal(key([label],q,{world:false},skip),null);
    assert.equal(key([label],{...q,talkTo:'Cyrus'},scene,skip),null);
    for(const rows of [[raw,raw],[{...raw,x:150}],[{...raw,text:'P'}],[]])
        assert.equal(key([label],q,scene,()=>rows),null);
});

test('recognize Miles from the full frame when the tracker crop clips his name',()=>{
    const walk={mission:'navigation',requireMeasuredGround:true,objective:'Explore for Adventure Rank'};
    const name={text:'Miles',x:346,y:206,width:87,height:37};
    const title={text:'<Knight of Favonius>',x:273,y:244,width:232,height:27};
    const labels=[name,title];
    const crop=[{text:'ITLTECS',x:350,y:231,width:79,height:10},
        {...title,x:274,width:233,height:28}];
    const quest={text:'Prologue',x:88,y:240,width:145,height:23};
    function check(rows,screen,request=walk,path={map:'Teyvat',x:-918.32,y:2217.25}){
        return sensor.actOneTrackerRows(rows,request,false,screen,path);
    }
    assert.equal(check(crop,labels).length,0);
    assert.equal(check(crop,labels,{mission:'observe'}).length,0);
    assert.equal(check(crop,labels,{...walk,objective:'Talk to Miles'}),crop);
    assert.equal(check(crop,labels,walk,null),crop);
    for(const screen of [undefined,[name],[title],[...labels,quest],[...labels,title],
            [name,{...title,text:'Knight of Favonius'}],[{...name,y:185},title]]){
        assert.equal(check(crop,screen),crop);
    }
    for(const rows of [[...crop,quest],[{...quest,y:258,x:312},title],
            [{...crop[0],height:25},title],[crop[0],{...crop[1],text:'<Knight>'}]]){
        assert.equal(check(rows,labels),rows);
    }
});

test('keep the overhead shop name out of the quest tracker',()=>{
    const labels=[{text:'Marjorie',x:470,y:246,width:106,height:33},
        {text:'With Wind Comes Glory>',x:450,y:274,width:217,height:24}];
    const quest=[{text:'Talk to Amber',x:93,y:245,width:166,height:29},...labels];
    const objective='Explore for Adventure Rank';
    const walk={mission:'navigation',objective,requireMeasuredGround:true};
    for(const request of [{mission:'observe'},walk,{mission:'questStep',step:'explorationWaypointRelook',objective}]) {
        assert.equal(sensor.actOneTrackerRows(labels,request).length,0);
        assert.equal(sensor.actOneTrackerRows(quest,request),quest);
        assert.equal(sensor.actOneTrackerRows([...labels,{x:349,y:250,width:320}],request).length,3);
    }
    assert.equal(sensor.actOneTrackerRows(labels,{...walk,objective:'Talk to Amber'}),labels);
    assert.equal(sensor.actOneTrackerRows(labels,null,true).length,0);
});

test('at the guild pillar, enlarge Auto only when Katheryne is identified',()=>{
    const rows=[{text:'Katheryne',x:867,y:850},{text:"Receptionist,Adventurers' Guild",x:777,y:893}];
    const word={text:'Auto',x:17,y:21,width:196,height:77};
    const result=sensor.actOneGuildAuto(rows,(...roi)=>{
        assert.deepEqual(roi,[95,28,85,40]);
        return [word];
    }).at(-1);
    assert.equal(result.text,'Auto');
    assert.equal(result.x,95+word.x/3);
    assert.equal(sensor.actOneGuildAuto(rows,()=>[{...word,width:405}]),rows);
    assert.equal(sensor.actOneGuildAuto(rows,()=>[]),rows);
    assert.equal(sensor.actOneGuildAuto(rows,()=>[{...word,x:-1,width:257}]).length,rows.length+1);
    assert.equal(sensor.actOneGuildAuto(rows,()=>[word,word]),rows);
    sensor.actOneGuildAuto(rows.slice(1),()=>assert.fail('Different speaker'));
});

const prompt = require('./act-two-amber-prompt-9052.fixture.json');
const greeting = require('./act-two-amber-final-11121.fixture.json');

const uid = '693306810';
const session = 'arrival-amber';
function replay(frames, name = 'Amber', budget = 6000, fields = {}) {
    let now = 1000, count = 0;
    const keys = [], anchors = [];
    const request = {id:'talk-test', mission:'dialogue', session, expectedFrameId:0, createdAt:now,
        talkTo:name, expectedUid:uid, deadlineMs:budget, ...fields};
    const api = {now:()=>now, checkStop(){}, sleep:async ms=>{ now += ms; },
        keyPress:async (key, source)=>keys.push([key, source && source.frameId]), chooseChoice:async label=>keys.push(['choice', label])};
    async function observe(hints) {
        anchors.push(hints?.counter?.frameId ?? null);
        const frame = structuredClone(frames[Math.min(count, frames.length - 1)]);
        frame.frameId = ++count; frame.session = session; frame.timestamp = now;
        if(!frame.hud.world&&!frame.hud.captureStamp)
            frame.hud.captureStamp={session,frameId:frame.frameId,capturedAt:now,source:'game-capture-start'};
        // These archived images predate per-frame ground scans. Reproduce the current scanner's envelope.
        if (frame.hud.world) {
            const count = frame.hud.enemyBars.length;
            const stamp = {session,frameId:frame.frameId,capturedAt:now};
            frame.hud.captureStamp = {...stamp,source:'game-capture-start'};
            frame.hud.enemyBarObservation = {...stamp,version:1,kind:'normal-ground-enemy-observation-v1',
                state:count?'threat':'clear',candidateCount:count,acceptedCount:count,...frame.scan};
            if (frame.hud.groundControls === false) {
                Object.assign(frame.hud.enemyBarObservation, {state:'unavailable',
                    reason:'not_recognized_overworld_ground',candidateCount:null,acceptedCount:null});
            }
        }
        now += frame.processingMs || 0;
        frame.timestamp = now;
        return frame;
    }
    return mission.runDialogue(api,observe,request).then(result=>({result,keys,anchors}));
}

test('a recorded selected Amber prompt and a recorded Amber greeting lead back to the world',async()=>{
    const {result,keys} = await replay([prompt, prompt, greeting, prompt]);
    assert.deepEqual(keys.map(call=>call[0]), ['VK_F','VK_SPACE']);
    assert.equal(keys[0][1], 1);
    assert.deepEqual([result.status,result.talkTo,result.interactionFrameId,result.greetingFrameId,result.worldFrameId],
        ['completed','Amber',1,3,4]);
});

test('wait for a clear view at Katheryne when the awning glows red', async () => {
    const clear = structuredClone(prompt);
    clear.ocr.find(r=>r.text==='Amber' && r.y>=450 && r.y<=620).text='Katheryne';
    clear.map = {"x":-913.671875,"y":2233.109375,"map":"Teyvat","cameraAngle":159};
    function uncertain(shape) {
        const field = structuredClone(clear);
        field.hud.enemyBarDiagnostic = {fieldCandidates:[shape]};
        field.scan = {state:'ambiguous',reason:'unanchored_bar_shaped_components',candidateCount:1};
        return field;
    }

    const menu = guildMenu(['Claim Daily Commission Rewards','Dispatch Character on Expedition','Goodbye.']);
    const cloth = {"x":281,"y":728.5,"width":12,"height":3,"rectangularity":0.13636363636363635}, awning = uncertain(cloth);
    const {keys, result} = await replay([awning,clear,menu,menu,prompt],'Katheryne');
    assert.equal(result.status,'completed', result.reason);
    assert.deepEqual(keys,[['VK_F',2],['choice','Goodbye.']]);

    const bar = uncertain({...cloth, width:66, rectangularity:.93});
    for (const sequence of [[bar], [awning,awning,awning]]) {
        const attempt = await replay([...sequence,clear,menu,menu,prompt],'Katheryne');
        assert.deepEqual(attempt.keys,[]);
        assert.equal(attempt.result.status,'stopped');
    }
});

test('recorded Amber frames 9051 and 9052 let the F prompt settle without extra input',async()=>{
    const early = require('./act-two-amber-prompt-9051.fixture.json');
    const {result,keys} = await replay([early,prompt,greeting,prompt]);
    assert.equal(result.reason,'world_returned');
    assert.deepEqual(keys[0],['VK_F',2]);
    assert.deepEqual(keys.map(call=>call[0]),['VK_F','VK_SPACE']);
});

test('Katheryne stays selected while the first image expires during a slow save',async()=>{
    const field=structuredClone(prompt);
    field.ocr.find(r=>r.text==='Amber' && r.y>=450 && r.y<=620).text='Katheryne';
    const menu=guildMenu(['Claim Daily Commission Rewards','Dispatch Character on Expedition','Goodbye.']);
    const {result,keys}=await replay([{...field,processingMs:1143},field,menu,menu,prompt],'Katheryne');
    assert.equal(result.status,'completed');
    assert.deepEqual(keys,[['VK_F',2],['choice','Goodbye.']]);
    assert.deepEqual([result.interactionFrameId,result.worldFrameId],[2,5]);
});

test('send no input if images stay late or the scene changes between them',async()=>{
    const late={...prompt,processingMs:1143};
    const timeout=await replay([late]);
    assert.deepEqual(timeout.keys,[]);
    assert.equal(timeout.result.reason,'NPC image expired before interaction');
    const changes=[
        f=>{ f.mapPositionInherited=true; },
        f=>{ f.map.x+=5; }, f=>{ f.hud.health.current--; },
        f=>{ f.hud.hostileDirectionArrow=true; },
        f=>{ f.ocr=f.ocr.filter(r=>!r.text.startsWith('UID')); },
        f=>{ f.ocr=f.ocr.filter(r=>r.text!=='Amber'); }
    ];
    for(const change of changes){
        const next=structuredClone(prompt);change(next);
        const {result,keys}=await replay([late,next,prompt,greeting,prompt]);
        assert.equal(result.status,'stopped');
        assert.deepEqual(keys,[]);
    }
});

test('an automatic conversation at the waypoint uses the same speaker and never sends F',async()=>{
    const {result,keys} = await replay([greeting,prompt]);
    assert.deepEqual(keys.map(call=>call[0]), ['VK_SPACE']);
    assert.equal(result.interactionFrameId, null);
    assert.equal(result.reason, 'world_returned');
});

test('wrong selected name, adjacent prompt or measured enemy produces no input',async()=>{
    const offset = structuredClone(prompt);
    offset.ocr.find(row=>row.text==='F' && row.x>1080).y -= 52;
    const enemy = structuredClone(prompt);
    enemy.hud.enemyBars = [{x:800,y:400,width:40}];
    for (const [field,name] of [[prompt,'Cyrus'],[offset,'Amber'],[enemy,'Amber']]) {
        const {result,keys} = await replay([field],name);
        assert.equal(result.status,'stopped');
        assert.deepEqual(keys,[]);
    }
});

test('a missed interaction, a different speaker or a changed account cannot count as a conversation',async()=>{
    const other = structuredClone(greeting);
    other.ocr.find(row=>row.text==='Amber').text = 'Cyrus';
    const foreign = structuredClone(greeting);
    foreign.ocr.find(row=>row.text.startsWith('UID')).text = 'UID: 123456789';
    for (const next of [prompt,other,foreign]) {
        const {result,keys} = await replay([prompt,next]);
        assert.equal(result.status,'stopped');
        assert.deepEqual(keys.map(call=>call[0]),['VK_F']);
        assert.equal(result.worldFrameId,undefined);
    }
});

// Use real English dialogue HUD geometry; the service rows represent the shipped guild interaction.
function guildMenu(labels, choice=true, speaker='Katheryne') {
    const scene=structuredClone(greeting);
    scene.hud.choice=choice;scene.hud.dialogueReady=!choice;
    scene.ocr=scene.ocr.filter(row=>!(row.x>1000 && row.x<1800 && row.y>430 && row.y<820));
    scene.ocr.find(row=>row.text==='Amber' && row.y>=820 && row.y<900).text=speaker;
    labels.forEach((text,i)=>scene.ocr.push({text,x:1280,y:475+55*i,width:250,height:36}));
    return scene;
}
// Recorded as her greeting was being typed. The "DL" row was on Kaeya's boot.
function incompleteGuildMenu(text='DL', choice=false) {
    const o=guildMenu([],choice);
    o.ocr.push({text,x:1148,y:708}, {text:'Ad astra ab',x:788,y:927});
    return o;
}

test('wait for Katheryne\'s actual options without pressing through her greeting',async()=>{
    const menu=guildMenu(['Claim Daily Commission Rewards','Dispatch Character on Expedition','Goodbye.']);
    const {result,keys}=await replay([incompleteGuildMenu(),menu,menu,prompt],'Katheryne');
    assert.equal(result.status,'completed');
    assert.equal(result.farewell.frameId,2);
    assert.deepEqual(keys,[['choice','Goodbye.']]);
});

// Live OCR while the options were fading in over Kaeya. The prompt was
// legible before the beginnings of the three labels became visible.
function fadingGuildMenu(){
    const frame=incompleteGuildMenu();
    frame.hud.choice=true;
    frame.hud.dialogueReady=false;
    frame.ocr=[
        ...frame.ocr.filter(row=>row.text.includes(uid)),
        {x:801,y:181,width:449,height:36,text:"Use the scroll wheel or W S keys to"},
        {x:930,y:214,width:189,height:29,text:"switch options"},
        {x:1357,y:633,width:437,height:44,text:"laim'Adventure Rank Rewards"},
        {x:1380,y:711,width:147,height:36,text:"o are you?"},
        {x:1352,y:786,width:115,height:35,text:"oodbye."},
        {x:865,y:846,width:190,height:52,text:"Katheryne"},
        {x:781,y:923,width:351,height:44,text:"Ad astra abyssosque!"}
    ];
    return frame;
}
test('choose the farewell only after the option labels finish appearing',async()=>{
    const menu=guildMenu(['Claim Daily Commission Rewards','Dispatch Character on Expedition','Goodbye.']);
    const {result,keys}=await replay([fadingGuildMenu(),menu,menu,prompt],'Katheryne');
    assert.equal(result.status,'completed');
    assert.equal(result.farewell.frameId,2);
    assert.deepEqual(keys,[['choice','Goodbye.']]);
});

// Minimal text boxes from the closing page after the switch prompt faded.
function guildFarewell() {
    return {map:null,hud:{world:false,auto:true,dialogueReady:true},ocr:[
        {text:uid,x:1690,y:1052},
        {x:865,y:849,width:189,height:47,text:"Katheryne"},
        {x:772,y:895,width:421,height:29,text:"Receptionist, Adventurers' Guild"},
        {x:352,y:923,width:1211,height:47,text:"Farewell, Adventurer, and thank you for supporting the Adventurers' Guild."}
    ]};
}

test('reread both damaged UID labels after walking away from Katheryne',async()=>{
    // Preserve the two readings and their positions, with a synthetic account.
    const id='000000001';
    function corner(scene, words=[[1686,1054,'UID: '+id]]){
        return {...scene,ocr:[
            ...scene.ocr.filter(r=>r.x<=1600||r.y<=1020),
            ...words.map(([x,y,text])=>({x,y,text,width:118,height:19}))
        ]};
    }
    const damaged=corner(prompt,[
        [1686,1054,'UID:'],[1717,1045,'0:'+id],[1683,1052,'UD:'+id]
    ]);
    const menu=corner(guildMenu(['Claim Daily Commission Rewards','Dispatch Character on Expedition','Goodbye.']));
    const exit=[menu,menu,menu,corner(fadingGuildMenu()),corner(guildFarewell()),damaged];
    const options={expectedUid:id};
    const {result,keys}=await replay([...exit,corner(prompt)],'Katheryne',6000,options);
    assert.equal(result.status,'completed');
    assert.deepEqual(keys.map(e=>e[0]),['choice','VK_SPACE']);

    const conflict=corner(prompt);
    conflict.ocr.push({x:1683,y:1052,text:'UD:000000002'});
    for(const last of [conflict,{...damaged,hud:{...damaged.hud,hostileDirectionArrow:true}}]){
        const stop=await replay([damaged,last,corner(menu)],'Katheryne',6000,options);
        assert.equal(stop.result.status,'stopped');
        assert.deepEqual(stop.keys,[]);
    }

    const timeout=await replay(exit,'Katheryne',6000,options);
    assert.equal(timeout.result.status,'stopped');
    assert.deepEqual(timeout.keys,keys);
});

test('a repeated capture cannot confirm the player, even if its number becomes readable',async()=>{
    const menu=guildMenu(['Goodbye.']);
    const faded={...menu,ocr:[]};
    const cached={...menu,hud:{...menu.hud,captureStamp:{
        session,frameId:2,capturedAt:1000,source:'game-capture-start'
    }}};
    const {result,keys}=await replay([faded,cached,menu],'Katheryne');
    assert.equal(result.status,'stopped');
    assert.match(result.reason,/fresh image/);
    assert.deepEqual(keys,[]);
});

test('wait for ground controls when Katheryne’s prompt returns first', async () => {
    const counter = structuredClone(prompt);
    counter.map = {map:'Teyvat', x:-914.5, y:2233.24, cameraAngle:159};
    counter.ocr.find(r => r.text === 'Amber' && r.y >= 450 && r.y <= 620).text = 'Katheryne';
    counter.hud.health = {current:4015, max:4015};
    const menu = guildMenu(['Claim Daily Commission Rewards','Dispatch Character on Expedition','Goodbye.']);

    // Pose and capture cost of the first world view after her farewell.
    const fading = structuredClone(counter);
    fading.map = {map:'Teyvat', x:-914.23, y:2233.15, cameraAngle:29.5};
    fading.hud.groundControls = false;
    fading.processingMs = 1801;
    const ready = structuredClone(fading);
    ready.hud.groundControls = true;
    ready.hud.interact = false;
    ready.processingMs = 230;
    const talk = exit => replay([counter,menu,menu,guildFarewell(),...exit], 'Katheryne', 10000);
    const normal = await talk([ready]);
    assert.equal(normal.result.worldFrameId, 5, normal.result.reason);

    // On lap twelve even the F prompt was still translucent.
    const faint = structuredClone(fading);
    faint.map = {map:'Teyvat', x:-914.55, y:2232.97, cameraAngle:28};
    faint.hud.interact = false;
    faint.ocr = faint.ocr.filter(r=>r.y>990); // Health and UID
    faint.processingMs = 2151;

    const atGuild = structuredClone(ready);
    atGuild.hud.interact = true;
    const back = await talk([faint,atGuild]);
    assert.equal(back.result.worldFrameId, 6, back.result.reason);
    assert.deepEqual(back.keys, normal.keys);

    // If Katheryne isn't there or somebody else has a prompt, stop.
    const blank = await talk([faint,ready]);
    assert.equal(blank.result.status, 'stopped');
    assert.deepEqual(blank.keys, normal.keys);
    const anotherNpc = {...faint, ocr:faint.ocr.concat({text:'Marjorie',x:1220,y:536})};
    assert.equal((await talk([anotherNpc,atGuild])).result.status, 'stopped');

    const settled = await talk([fading,ready]);
    assert.equal(settled.result.worldFrameId, 6, settled.result.reason);
    assert.deepEqual(settled.keys, normal.keys);
    assert.deepEqual(settled.anchors, [null, null, 1, 1, 1, 1]);

    const changes = {
        controls: f => { f.hud.groundControls = false; },
        stale: f => { f.processingMs = 1801; },
        enemy: f => f.hud.enemyBars.push({x:960,y:430,width:60}),
        drift: f => { f.map.x += 3; },
        account: f => { f.ocr = []; },
        damage: f => { f.hud.health.current--; },
        tutorial: f => { f.hud.tutorialStep = 'jump'; }
    };
    for (const [early, clear] of [[fading,ready], [faint,atGuild]]) {
        for (const [label, change] of Object.entries(changes)) {
            const unsafe = structuredClone(clear);
            change(unsafe);
            const stopped = await talk([early,unsafe,clear]);
            assert.equal(stopped.result.status, 'stopped', label);
            assert.deepEqual(stopped.keys, normal.keys, label);
        }
    }
});

test('check the health bar once more when its maximum changes during the Guild farewell',async()=>{
    const counter=structuredClone(prompt);
    counter.ocr.find(r=>r.text==='Amber' && r.y>=450 && r.y<=620).text='Katheryne';
    counter.hud.health={current:4015,max:4015};
    const menu=guildMenu(['Claim Daily Commission Rewards','Dispatch Character on Expedition','Goodbye.']);

    // The late frame after Katheryne said farewell showed 4015/40115 while the HUD faded in.
    const fading=structuredClone(counter);
    fading.hud.lowHealth=true;
    fading.hud.health.max=40115;
    fading.processingMs=1922;
    const talk=(exit,next)=>replay([counter,menu,menu,guildFarewell(),exit,next],'Katheryne',10000);

    const {result,keys}=await talk(fading,counter);
    assert.equal(result.status,'completed',result.reason);
    assert.equal(result.worldFrameId,6);
    assert.deepEqual(keys.map(([command])=>command),['VK_F','choice','VK_SPACE']);
    assert.deepEqual(keys[0],['VK_F',1]);
    assert.deepEqual(keys[1],['choice','Goodbye.']);
    assert.equal(fading.hud.health.max,40115);

    // Either view can veto completion. No retry can repeat the choice or advance another line.
    for(const [reason,change] of Object.entries({
        damage:f=>--f.hud.health.current,
        threat:f=>f.hud.hostileDirectionArrow=true,
        drift:f=>f.map.x+=3,
        account:f=>f.ocr=f.ocr.filter(r=>!r.text.includes(uid)),
        reward:f=>f.hud.characterAcquired=true
    })) {
        for(const index of [0,1]) {
            const exit=structuredClone([fading,counter]);
            change(exit[index]);
            const refusal=await talk(...exit);
            assert.equal(refusal.result.status,'stopped',reason);
            assert.deepEqual(refusal.keys,keys,reason);
        }
    }
    for(const next of [fading,{...counter,processingMs:1001}]) {
        const refusal=await talk(fading,next);
        assert.equal(refusal.result.status,'stopped');
        assert.deepEqual(refusal.keys,keys);
    }
});

test('close the verified farewell after the menu fades and return to the world',async()=>{
    const menu=guildMenu(['Claim Daily Commission Rewards','Dispatch Character on Expedition','Goodbye.']);
    const fading=guildFarewell();
    fading.ocr=fading.ocr.filter(r=>!r.text.startsWith('Farewell'));
    const frames=[fadingGuildMenu(),menu,menu,menu,fadingGuildMenu(),fading,guildFarewell(),prompt];
    const {result,keys}=await replay(frames,'Katheryne');
    assert.equal(result.status,'completed');
    assert.deepEqual(keys.map(e=>e[0]),['choice','VK_SPACE']);
    assert.equal(keys[0][1],'Goodbye.');
});

test('finish her closing line when the role below Katheryne is too faint to read',async()=>{
    const menu=guildMenu(['Claim Daily Commission Rewards','Dispatch Character on Expedition','Goodbye.']);
    const sunny=guildFarewell();
    sunny.ocr=sunny.ocr.filter(r=>!r.text.startsWith('Receptionist'));
    const {result,keys}=await replay([fadingGuildMenu(),menu,menu,sunny,prompt],'Katheryne');
    assert.equal(result.status,'completed');
    assert.deepEqual(keys.map(e=>e[0]),['choice','VK_SPACE']);
    const partial=structuredClone(sunny);
    partial.ocr.find(r=>r.text.startsWith('Farewell')).text='Farewell, Adventurer,';
    const hold=await replay([fadingGuildMenu(),menu,menu,partial],'Katheryne');
    assert.equal(hold.result.status,'stopped');
    assert.deepEqual(hold.keys,[['choice','Goodbye.']]);
});

test('never press Space over unknown content after choosing the farewell',async()=>{
    const menu=guildMenu(['Claim Daily Commission Rewards','Dispatch Character on Expedition','Goodbye.']);
    const unreadable=guildFarewell();
    unreadable.ocr=unreadable.ocr.filter(r=>!r.text.startsWith('Farewell'));
    const wrongSpeaker=guildFarewell();
    wrongSpeaker.ocr=wrongSpeaker.ocr.filter(r=>r.text!=='Katheryne');
    const picker=guildFarewell();
    picker.ocr.push(...fadingGuildMenu().ocr.slice(1));
    for(const hold of [unreadable,wrongSpeaker,picker]) {
        const {result,keys}=await replay([fadingGuildMenu(),menu,menu,hold],'Katheryne');
        assert.equal(result.status,'stopped');
        assert.deepEqual(keys,[['choice','Goodbye.']]);
    }
});

test('losing sight of the menu never advances the dialogue',async()=>{
    const lost=fadingGuildMenu();
    lost.ocr=lost.ocr.filter(row=>row.text==='Katheryne'||row.text.includes(uid));
    lost.hud.choice=false;
    lost.hud.dialogueReady=true;
    for(const later of [lost, fadingGuildMenu(), guildMenu(['Claim Daily Commission Rewards'])]){
        const {result,keys}=await replay([fadingGuildMenu(),later],'Katheryne');
        assert.notEqual(result.status,'completed');
        assert.deepEqual(keys,[]);
    }
});

test('stop if the menu never becomes legible or might contain a real option',async()=>{
    const menu=guildMenu(['Goodbye.']);
    for(const candidates of [
        Array.from({length:9},()=>incompleteGuildMenu()),
        [incompleteGuildMenu('Claim Daily Commission Rewards')],
        [incompleteGuildMenu('DL',true)]
    ]){
        const {result,keys}=await replay([...candidates,menu,menu,prompt],'Katheryne');
        assert.equal(result.reason,'named_dialogue_no_farewell');
        assert.deepEqual(keys,[]);
    }
});

test('Katheryne chooses the exact farewell after Daily and Expedition and waits through a slow closing menu',async()=>{
    const menu=guildMenu(['Claim Daily Commission Rewards','Dispatch Character on Expedition','Goodbye.']);
    const {result,keys}=await replay([menu,menu,prompt],'Katheryne');
    assert.equal(result.status,'completed');assert.deepEqual(result.farewell,{label:'Goodbye.',frameId:1});
    assert.deepEqual([result.greetingFrameId,result.worldFrameId],[1,3]);
    assert.deepEqual(keys,[['choice','Goodbye.']]);
});
test('named arrival records a greeting and leaves unknown, ambiguous and unconfirmed menus untouched',async()=>{
    const greetingOnly=guildMenu([],false);
    for(const menu of [guildMenu(['Daily Commission Rewards','Expeditions']),
                       guildMenu(['Bye.','Farewell!']),guildMenu(['Goodbye for now, tell me more']),
                       guildMenu(['Bye.'],false),guildMenu(['Goodbye.'],true,'Amber')]){
        const {result,keys}=await replay([greetingOnly,menu],'Katheryne');
        assert.equal(result.status,'stopped');assert.equal(result.reason,'named_dialogue_no_farewell');
        assert.deepEqual([result.greetingFrameId,result.menuFrameId],[1,2]);
        assert.deepEqual(keys.map(row=>row[0]),['VK_SPACE']);
    }
});

const guildKeyboard=require('./katheryne-keyboard-menu-35.fixture.json');
function highlighted(index){
    const scene=structuredClone(guildKeyboard);
    scene.ocr.find(r=>r.text==='F').y=[639,711,782][index];
    return scene;
}
test('recorded Auto-off frame 35 clicks only the confirmed Goodbye row and verifies the world',async()=>{
    const {result,keys}=await replay([guildKeyboard,guildKeyboard,prompt],'Katheryne',8000,{resumeMenuOnly:true});
    assert.deepEqual(keys,[['choice','Goodbye.']]);assert.equal(result.status,'completed');
    assert.deepEqual([result.interactionFrameId,result.greetingFrameId,result.farewell.frameId,result.worldFrameId],[null,1,2,3]);
});
test('spaces in the printed guide can vary but changed controls never authorize a key',async()=>{
    for(const [text,matches] of [['Use the scroll wheel or WS keysto',true],['Use the scroll wheel or AD keys to',false]]){
        const scene=structuredClone(guildKeyboard);
        scene.ocr.find(r=>r.text.includes('Use the scroll wheel')).text=text;
        scene.ocr.find(r=>r.text==='switch options').text='switchoptions';
        const {result,keys}=await replay([scene,scene,prompt],'Katheryne',8000,{resumeMenuOnly:true});
        assert.equal(result.status,matches?'completed':'stopped');
        assert.deepEqual(keys,matches?[['choice','Goodbye.']]:[]);
    }
});
test('the full guide and aligned marker identify the exit when a separate keycap is unreadable',async()=>{
    const scene=structuredClone(guildKeyboard);
    scene.ocr=scene.ocr.filter(row=>row.text.trim()!=='S');
    const guide=scene.ocr.find(row=>row.text.includes('Use the scroll wheel'));
    guide.text='Use the scroll wheel or W S keys to';
    const {result,keys}=await replay([scene,scene,prompt],'Katheryne',8000,{resumeMenuOnly:true});
    assert.deepEqual(keys,[['choice','Goodbye.']]);assert.equal(result.status,'completed');
});
test('Katheryne’s unchanged menu survives a lost space in her question',async()=>{
    // The same question in SIREN frames 268/269 was read differently over the pavement.
    const merged = structuredClone(guildKeyboard);
    merged.ocr.find(r=>r.text==='Who are you?').text='Who areyou?';
    for(const pair of [[guildKeyboard,merged],[merged,guildKeyboard]]){
        const {result,keys}=await replay([...pair,prompt],'Katheryne',8000,{resumeMenuOnly:true});
        assert.equal(result.status,'completed');
        assert.deepEqual(keys,[['choice','Goodbye.']]);
    }
    for(const [original,changed] of [['Who are you?','Who are they?'],['Goodbye.','Goodbye!']]){
        const next=structuredClone(guildKeyboard);
        next.ocr.find(r=>r.text===original).text=changed;
        const {keys}=await replay([merged,next,prompt],'Katheryne',8000,{resumeMenuOnly:true});
        assert.deepEqual(keys,[]);
    }
});
test('guild reward casing may vary while the actual Goodbye target must stay identical', async () => {
    const menu = structuredClone(guildKeyboard);
    menu.ocr.find(r => r.text === 'Claim Adventure Rank Rewards').text = 'Claim AdventureRank ReWards';
    for (const frames of [[guildKeyboard,menu],[menu,guildKeyboard]]) {
        const {result,keys} = await replay([...frames,prompt],'Katheryne',8000,{resumeMenuOnly:true});
        assert.equal(result.status,'completed');
        assert.deepEqual(keys,[['choice','Goodbye.']]);
    }
});
test('the Guild reward label can lose a space without changing the verified farewell',async()=>{
    const first=structuredClone(guildKeyboard), next=structuredClone(guildKeyboard);
    // Temple frames 159/160 lost the space; city frames 4/5 restored it. The selected row stayed put.
    const reward=next.ocr.find(r=>r.text==='Claim Adventure Rank Rewards');
    reward.text='Claim AdventureRank Rewards';
    for(const frames of [[first,next],[next,first]]){
        const {result,keys}=await replay([...frames,prompt],'Katheryne',8000,{resumeMenuOnly:true});
        assert.equal(result.status,'completed');assert.equal(result.farewell.frameId,2);
        assert.deepEqual(keys,[['choice','Goodbye.']]);
    }
    for(const change of [
        f=>f.ocr.find(r=>r.text===reward.text).text='Claim AdventureRank Reports',
        f=>f.ocr.find(r=>r.text==='Goodbye.').text='Good bye.',
        f=>f.ocr.find(r=>r.text==='Who are you?').text='Claim Adventure Rank Rewards',
        f=>f.ocr.find(r=>r.text==='F').y=711]){
        const altered=structuredClone(next);change(altered);
        const {result,keys}=await replay([first,altered],'Katheryne',8000,{resumeMenuOnly:true});
        assert.equal(result.reason,'named_menu_changed_before_exit');assert.deepEqual(keys,[]);
    }
});
test('read the hint and F on the second menu image before clicking Goodbye',async()=>{
    const ctx=npcImageHelpers(), q={mission:'dialogue',talkTo:'Katheryne'}, image={};
    // On the second look OCR read G and missed the last line of the guide.
    const rows=guildKeyboard.ocr.filter(r=>r.text.replace(/\s+/g,'')!=='switchoptions')
        .map(r=>r.text==='F'?{...r,text:'G'}:r);
    function read(input,req=q) {
        const hint=ctx.actOneGuildHint(input,req,image);
        return ctx.actOneNamedMenuMarker(hint,req,()=>assert.fail('Needless OCR'),image);
    }
    ctx.actOneMatchesGuildLabel=()=>assert.fail('No Guild sample needed');
    assert.equal(read(guildKeyboard.ocr),guildKeyboard.ocr);
    assert.equal(read(rows,{mission:'navigation'}),rows);
    const missingSpeaker=rows.filter(r=>r.text!=='Katheryne');
    assert.equal(read(missingSpeaker),missingSpeaker);

    ctx.actOneMatchesGuildLabel=()=>false;
    assert.equal(read(rows),rows);

    const checked=[];
    ctx.actOneMatchesGuildLabel=(frame,asset)=>{assert.equal(frame,image); checked.push(asset); return true;};
    const next={...guildKeyboard,ocr:read(rows)};
    assert.deepEqual(checked,['guild-switch-options','guild-first-option-f']);
    assert.equal(next.ocr.some(r=>r.text==='G'),true);
    const {result,keys}=await replay([guildKeyboard,next,prompt],'Katheryne',8000,{resumeMenuOnly:true});
    assert.equal(result.status,'completed');
    assert.equal(result.farewell.frameId,2);
    assert.deepEqual(keys,[['choice','Goodbye.']]);
});
test('wait out a missing F marker only while the same farewell menu remains visible',async()=>{
    const missing={...guildKeyboard,ocr:guildKeyboard.ocr.filter(r=>r.text!=='F')};
    const resume=frames=>replay(frames,'Katheryne',10000,{resumeMenuOnly:true});
    const scenes=[0,0,0,0,1,1,2,2].map(highlighted);
    scenes.splice(6,0,missing); // While waiting for the highlight to reach Goodbye.
    scenes.splice(1,0,missing); // Before the initial targeted click.
    const {result,keys}=await resume([...scenes,prompt]);
    assert.equal(result.status,'completed');
    assert.deepEqual(keys,[['choice','Goodbye.'],['VK_S',5],['VK_S',7],['VK_F',10]]);

    const other=structuredClone(missing);
    other.ocr.find(r=>r.text==='Katheryne').text='Cyrus';
    for(const gap of [Array(4).fill(missing),[missing,other],[missing,highlighted(1)]]){
        const failed=await resume([guildKeyboard,...gap,...scenes,prompt]);
        assert.equal(failed.result.reason,'named_menu_changed_before_exit');
        assert.deepEqual(failed.keys,[]);
    }
});
test('a late menu highlight preserves the conversation and selects Goodbye once',async()=>{
    const start=structuredClone(prompt);
    // Place the opening F by Katheryne's label, with no other NPC selected.
    start.ocr.filter(r=>r.text==='Amber'&&r.x>1100).forEach(r=>{r.text='Katheryne';});
    const missing={...guildKeyboard,ocr:guildKeyboard.ocr.filter(r=>r.text!=='F')};
    const stale=structuredClone(guildKeyboard);
    stale.ocr.find(r=>r.text==='Katheryne').text='Cyrus';
    for(const [middle,ok] of [[[missing,guildKeyboard,guildKeyboard],true],
                              [[missing,stale,guildKeyboard],false],[Array(4).fill(missing),false]]){
        const {result,keys}=await replay([start,guildMenu([],false),missing,...middle,prompt],'Katheryne');
        assert.equal(result.status,ok?'completed':'stopped');
        assert.equal(result.interactionFrameId,1);
        assert.equal(result.greetingFrameId,2);
        assert.deepEqual(keys.map(k=>k[0]),['VK_F','VK_SPACE',...(ok?['choice']:[])]);
        if(ok)assert.equal(result.farewell.label,'Goodbye.');
    }
});
test('a guild greeting resume witnesses both lines before advancing to the farewell menu',async()=>{
    const labels=['Katheryne',"Receptionist, Adventurers' Guild",'Ad astra abyssosque!',
        "Welcome to the Adventurers' Guild."];
    const frame={map:null,hud:{world:false,auto:true,dialogueReady:true},
        ocr:[{text:uid,x:1690,y:1052},...labels.map((text,i)=>({
            text,x:800,width:320,height:34,y:[850,893,929,965][i]}))]};
    const resume=pair=>replay([...pair,frame,frame,guildKeyboard,guildKeyboard,prompt],
        'Katheryne',10000,{resumeGuildLine:'greeting'});
    const spoken={...frame,ocr:frame.ocr.slice(0,3).concat({x:354,y:925,width:1207,height:41,
        text:"Farewell, Adventurer, and thank you for supporting the Adventurers' Guild."})};
    const close=frames=>replay(frames,'Katheryne',10000,{resumeGuildLine:'farewell'});
    const closed=await close([spoken,spoken,prompt]);
    const sunny={...spoken,ocr:spoken.ocr.filter(r=>!r.text.startsWith('Receptionist'))};
    const persisted=await close([sunny,sunny,prompt]);
    assert.equal(persisted.result.status,'completed');
    assert.deepEqual(persisted.keys,closed.keys);
    const picker={...sunny,ocr:sunny.ocr.concat(fadingGuildMenu().ocr.slice(1))};
    assert.deepEqual((await close([sunny,picker])).keys,[]);
    assert.equal(closed.result.status,'completed');
    assert.equal(closed.result.farewell,null);
    assert.deepEqual(closed.result.spokenFarewellFrames,[1,2]);
    assert.deepEqual(closed.keys,[['VK_SPACE',2]]);
    const held=await close([spoken]);
    assert.deepEqual(held.keys,closed.keys);
    assert.equal(held.result.status,'stopped');
    assert.deepEqual((await close([spoken,frame])).keys,[]);
    const compact=structuredClone(frame);
    compact.ocr[2].text=compact.ocr[2].text.replace(', ', ',');
    compact.ocr.at(-1).text=compact.ocr.at(-1).text.slice(0,-1);
    const partial=structuredClone(compact);
    partial.ocr.at(-1).text=partial.ocr.at(-1).text.slice(0,-1);
    assert.deepEqual((await resume([frame,partial])).keys,[]);
    const {result,keys}=await resume([frame,compact]);
    assert.equal(result.status,'completed');
    assert.equal(result.interactionFrameId,null);
    assert.equal(result.farewell.label,'Goodbye.');
    assert.equal(keys[0][0],'VK_SPACE');
    for(const changed of [guildKeyboard,prompt,{...frame,ocr:frame.ocr.slice(1)},
        {...frame,ocr:frame.ocr.slice(0,-1)},{...frame,hud:{...frame.hud,captureStamp:{}}}]){
        const mismatch=await resume([frame,changed]);
        assert.equal(mismatch.result.status,'stopped');
        assert.deepEqual(mismatch.keys,[]);
    }
});
test('a persistent keyboard guide moves the highlight one observed step at a time before F',async()=>{
    const scenes=[0,0,0,0,1,1,2,2].map(highlighted);
    const {result,keys}=await replay([...scenes,prompt],'Katheryne',10000,{resumeMenuOnly:true});
    assert.equal(result.status,'completed');assert.deepEqual(keys,[['choice','Goodbye.'],['VK_S',4],['VK_S',6],['VK_F',8]]);
    assert.equal(result.farewell.confirmFrameId,8);
});
test('a stuck reward highlight, changed speaker, missing marker, and an already closed menu cannot confirm',async()=>{
    const {result,keys}=await replay(Array(9).fill(guildKeyboard),'Katheryne',10000,{resumeMenuOnly:true});
    assert.equal(result.reason,'named_menu_highlight_did_not_advance');
    assert.deepEqual(keys,[['choice','Goodbye.'],['VK_S',4]]);
    for(const change of [f=>f.ocr.find(r=>r.text==='Katheryne').text='Cyrus',
        f=>f.ocr.find(r=>r.text==='F').y=590,f=>f.ocr.find(r=>r.text==='Goodbye.').text='Claim Rewards',
        f=>f.ocr.push({...f.ocr.find(r=>r.text==='F')})]){
        const altered=structuredClone(guildKeyboard);change(altered);
        const {result,keys}=await replay([guildKeyboard,altered],'Katheryne',8000,{resumeMenuOnly:true});
        assert.equal(result.status,'stopped');assert.deepEqual(keys,[]);
    }
    const closed=await replay([prompt],'Katheryne',8000,{resumeMenuOnly:true});
    assert.deepEqual(closed.keys,[]);assert.equal(closed.result.status,'stopped');
});
test('the native Auto-off text click uses the exact last frame and never clicks its selected reward',()=>{
    const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
    const dir=path.resolve(__dirname,'../../BetterGenshinImpact/User/JsScript/ActOnePilot');
    const source=fs.readFileSync(path.join(dir,'bgi.js'),'utf8');
    const start=source.indexOf('        chooseChoice: function');
    const end=source.indexOf('\n        },',start);
    assert.ok(start>=0 && end>start);
    const member=source.slice(start,end)+'\n        }';
    const frame=structuredClone(guildKeyboard),clicks=[];
    const runtime={checkStop(){},lastObservation:frame,Date:{now:()=>frame.timestamp},request:{mission:'dialogue',session:frame.session,talkTo:'Katheryne',expectedUid:uid},
        file:{readTextSync:n=>fs.readFileSync(path.join(dir,n),'utf8')},events:[],click:(x,y)=>clicks.push([x,y])};
    const adapter=vm.runInNewContext('({'+member+'})',runtime);
    assert.throws(()=>adapter.chooseChoice('Claim Adventure Rank Rewards',frame));assert.throws(()=>adapter.chooseChoice('Goodbye.',{...frame,frameId:34}));
    adapter.chooseChoice('Goodbye.',frame);assert.deepEqual(clicks,[[1389,802]]);
});

const pointerMenu=require('./katheryne-pointer-menu-4.fixture.json');
test('recorded Auto-on pointer menu resumes using two matching frames without a selection marker',async()=>{
    assert.equal(pointerMenu.hud.choice,true);
    assert.equal(pointerMenu.ocr.some(r=>r.text.trim()==='F'),false);
    const {result,keys}=await replay([pointerMenu,pointerMenu,prompt],'Katheryne',8000,{resumeMenuOnly:true});
    assert.deepEqual(keys,[['choice','Goodbye.']]);assert.equal(result.status,'completed');
    assert.deepEqual([result.interactionFrameId,result.greetingFrameId,result.farewell.frameId,result.worldFrameId],[null,1,2,3]);
});
test('resumed pointer menu rejects changed account, speaker, options and ordinary unrelated screens',async()=>{
    for(const mutate of [
        f=>f.ocr.find(r=>r.text.includes('693306810')).text='UID:123456789',
        f=>f.ocr.find(r=>r.text==='Katheryne').text='Cyrus',
        f=>f.ocr.find(r=>r.text==='Goodbye.').text='Claim Reward',
        f=>f.ocr.find(r=>r.text==='Who are you?').text='Expeditions',
        f=>{f.hud.auto=false;f.hud.choice=false;},
        f=>f.ocr.push({...f.ocr.find(r=>r.text==='Goodbye.'),y:701})
    ]){
        const other=structuredClone(pointerMenu);mutate(other);
        const {result,keys}=await replay([pointerMenu,other],'Katheryne',6000,{resumeMenuOnly:true});
        assert.equal(result.status,'stopped');assert.deepEqual(keys,[]);
    }
});
// Use the real image adapter without initializing capture or sending input.
function npcImageHelpers() {
    const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path'),context={};
    vm.runInNewContext(fs.readFileSync(path.resolve(__dirname,'../../BetterGenshinImpact/User/JsScript/ActOnePilot/bgi.js'),'utf8'),context);
    return context;
}

test('only an actual single F glyph from the enlarged same-image crop can recover the prompt highlight',()=>{
    const context=npcImageHelpers();
    const req={mission:'dialogue',talkTo:'Katheryne',expectedUid:uid,session:pointerMenu.session};
    const rows=pointerMenu.ocr, glyph={text:'F',x:(1214-1175)*3,y:(639-600)*3,width:31*3,height:29*3};
    assert.equal(mission.keyboardFarewell(pointerMenu,req),null);
    const merged=context.actOneNamedMenuMarker(rows,req,()=>[glyph]);
    const proof=mission.keyboardFarewell({...pointerMenu,ocr:merged},req);
    assert.equal(proof.labels[proof.active],'Claim Adventure Rank Rewards');assert.equal(proof.labels[proof.exit],'Goodbye.');
    assert.equal(context.actOneNamedMenuMarker(rows,req,()=>[glyph,glyph]),rows);
    assert.equal(context.actOneNamedMenuMarker(rows,{mission:'observe'},()=>assert.fail('unrelated crop')),rows);
});

test('confirm the exit label independently when OCR joins the door icon to the word',()=>{
    const cropLabel=npcImageHelpers().actOneGuildExitLabel;
    const glyph={text:'\u65e5Goodbye.',x:1281,y:775,width:183,height:53};
    const read=()=>[{text:'Goodbye.',x:3,y:52,width:423,height:119}];
    const rows=pointerMenu.ocr.map(o=>o.text==='Goodbye.'?glyph:o);
    assert.equal(rows.includes(glyph),true);
    const updated=cropLabel(rows,(...roi)=>{
        assert.deepEqual(roi,[1320,767,500,72]);
        return read();
    });
    const word=updated.find(o=>o.text==='Goodbye.');
    assert.deepEqual({...word},{text:'Goodbye.',x:1321,y:784,width:141,height:40});

    // Don't re-read normal menus or repair an unanchored piece of text.
    const unexpected=()=>{throw new Error('unnecessary crop');};
    assert.equal(cropLabel(pointerMenu.ocr,unexpected),pointerMenu.ocr);
    const alone=[glyph],duplicate=rows.concat(glyph);
    for(const sample of [alone,duplicate])assert.equal(cropLabel(sample,unexpected),sample);

    const line=read()[0];
    for(const crop of [[],[{...line,text:'Claim rewards'}],[line,line],
        [{...line,x:line.x+60}],[{...line,y:line.y+60}]]){
        assert.equal(cropLabel(rows,()=>crop),rows);
    }
});

test('a tutorial reached during a named conversation does not start the tutorial or claim a world return',async()=>{
    const tutorial = structuredClone(greeting);
    tutorial.hud.tutorialStep = 'glideOpen';
    const {result,keys} = await replay([prompt,greeting,tutorial,prompt]);
    assert.equal(result.status,'stopped');
    assert.deepEqual(keys.map(call=>call[0]),['VK_F','VK_SPACE']);
});

test('legacy dialogue and bounded named dialogue validate independently',()=>{
    const base={id:'dialogue-test',session,expectedFrameId:1,createdAt:1000,mission:'dialogue'};
    const named={...base,talkTo:'Amber',expectedUid:uid,deadlineMs:5000};
    const verify=request=>engine.validate(request,session,1,{},1000);
    assert.equal(verify(base),null);
    assert.equal(verify(named),null);
    for (const rejected of [{...named,deadlineMs:60001},{...named,expectedUid:''},{...named,talkTo:'   '},
        {...base,deadlineMs:5000},{...named,mission:'observe'}]) assert.notEqual(verify(rejected),null);
});

test('native guild quest routing and its launcher share the same inventory entry predicate',()=>{
    const base={objective:"Go to the Adventurers' Guild and listen to their report",
        waypoints:[{map:'Teyvat',x:-834,y:2188}]};
    assert.equal(mission.guildNavigationFromInventory(base),true);
    assert.equal(mission.guildNavigationFromInventory({...base,objective:'Go to Mondstadt'}),false);
    const amber={objective:'Talk to Amber',waypoints:[{map:'Teyvat',x:-1309.119,y:1722.077}]};
    assert.equal(mission.guildNavigationFromInventory(amber),true);
    assert.equal(mission.guildNavigationFromInventory({...amber,waypoints:[{map:'Teyvat',x:0,y:0}]}),false);
});

test("can turn away from the guild when the tracker cuts off Katheryne's name", () => {
    const pos = {"x":-914.3046875,"y":2232.767578125,"map":"Teyvat","cameraAngle":204.99998474121094};
    const crop = {"text":"ne","x":64,"y":273,"width":42,"height":39};
    const full = [
        {"text":"eryne","x":0,"y":270,"width":107,"height":43},
        {"text":"venture","x":0,"y":324,"width":119,"height":22},
        {"text":"F","x":1096,"y":522,"width":47,"height":35},
        {"text":"Katheryne","x":1211,"y":518,"width":165,"height":43},
    ];
    const request = {mission:'questStep', step:'explorationWaypointRelook', objective:'Explore for Adventure Rank'};
    function read(rows, screen=full, at=pos) {
        return sensor.actOneTrackerRows(rows, request, false, screen, at);
    }
    assert.equal(read([crop]).length, 0);

    const quest = {text:'Talk to Jean',x:103,y:237,width:216,height:30};
    for (const rows of [[quest,crop], [{...crop,text:'go'}], [{...crop,y:266}], [{...crop,width:47}]])
        assert.deepEqual(read(rows), rows);
    for (const detail of full)
        assert.deepEqual(read([crop], full.filter(r => r !== detail)), [crop]);
    assert.deepEqual(read([crop], [...full,quest]), [crop]);
    assert.deepEqual(read([crop], full, {...pos,x:-931}), [crop]);
});
