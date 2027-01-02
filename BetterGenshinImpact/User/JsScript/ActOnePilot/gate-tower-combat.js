(function(root){
 'use strict';
 // Only the surveyed Mondstadt platform has a verified elevated target and clear firing lane.
 // Both ends of the firing lane were measured in live captures of the same elevated platform.
 function firingLane(p,radius=3.5){
  if(!p||p.map!=='Teyvat')return false;
  const dx=-1186.1875+1181.3418,dy=2206.2676-2194.7031;
  const t=Math.max(0,Math.min(1,((p.x+1181.3418)*dx+(p.y-2194.7031)*dy)/(dx*dx+dy*dy)));
  return Math.hypot(p.x+1181.3418-t*dx,p.y-2194.7031-t*dy)<=radius;
 }
 // After melee the camera may face away from the surveyed platform. Both
 // frames must already have passed the caller's same-side arrow checks.
 function searchTurn(previous,current,side){
  // On the approach rock the arrow is nearly horizontal and the camp is to Kaeya's left.
  // Inside the firing lane the elevated arrow remains necessary for a larger turn.
  const approach=frame=>frame.map&&frame.map.map==='Teyvat'&&
    Math.hypot(frame.map.x+1180,frame.map.y-2189)<=4.5;
  const fromRock=approach(previous)&&approach(current);
  for(const frame of [previous,current]){
   const h=frame.hud,p=frame.map,a=h.hostileDirectionArrow;
   // The gate teleport preserves the active party member after an interrupted switch.
   // Both sightings must still identify the same avatar before expanding the search.
   if(!p||!Number.isFinite(p.cameraAngle)||!h.health||h.health.max!==previous.hud.health.max||
      !party(frame,'Kaeya')&&!(h.health.max===1809&&party(frame,'Amber',true))||
      h.interact||h.aerialBossVisible||!a||a.side!==side||!Number.isFinite(a.y))return null;
   if(fromRock ? side!=='left'||a.y>600 : !firingLane(p)||a.y>=500)return null;
  }
  const before=previous.map,now=current.map;
  if(Math.hypot(before.x-now.x,before.y-now.y)>1||
     Math.abs((now.cameraAngle-before.cameraAngle+540)%360-180)>4)return null;
  const degrees=(292.5-now.cameraAngle+540)%360-180;
  if(Math.abs(degrees)<25||Math.abs(degrees)>(fromRock?100:80)||side!==(degrees>0?'right':'left'))return null;
  // Observed ground turns of 84 and 200 pixels moved 8.5 and 18.5 degrees.
  // This reacquires the platform only. The bow still needs a fresh target.
  return Math.max(-700,Math.min(700,Math.round(10*degrees)));
 }
 function pose(o,radius=3.5){
  const p=o&&o.map;
  return !!(p&&p.map==='Teyvat'&&(firingLane(p,radius)||Math.hypot(p.x+1186.1875,p.y-2206.267578125)<=5.5)&&
   Number.isFinite(p.cameraAngle));
 }
 // After melee the still-hostile archer can shoot Kaeya while he's standing
 // on a drop. Bow and party controls do not press F. Require a lone ground
 // pickup in the interaction strip before allowing those controls here.
 function facingCampDrop(o){
  const strip=(o.ocr||[]).filter(r=>r&&r.x>=1030&&r.x<=1590&&r.y>=380&&r.y<=710);
  if(strip.length!==2)return false;
  const [key,label]=strip[0].x<strip[1].x?strip:[strip[1],strip[0]];
  if(key.text!=='F'||!['Damaged Mask','Firm Arrowhead'].includes(label.text))return false;
  return strip.every(r=>[r.x,r.y,r.width,r.height].every(Number.isFinite)&&
   r.y>=500&&r.y<=545&&r.height>=16&&r.height<=48)&&
   key.x>=1080&&key.x<=1130&&key.width>=18&&key.width<=70&&
   label.x>=1190&&label.x<=1240&&label.width>=170&&label.x+label.width<=1580&&
   Math.abs(key.y+key.height/2-label.y-label.height/2)<=8;
 }
 function base(o,api,minimum=api.aimed ? .70 : .9,radius=api.aimed ? 9 : 3.5){
  const h=o&&o.hud,p=h&&h.health,s=h&&h.captureStamp,now=api.now();
  return !!(pose(o,radius)&&!o.fastSample&&!o.mapPositionInherited&&o.session===api.session&&api.original(o)&&
   Number.isInteger(o.frameId)&&Number.isFinite(o.timestamp)&&now>=o.timestamp&&now-o.timestamp<=1000&&
   s&&s.session===o.session&&s.frameId===o.frameId&&s.source==='game-capture-start'&&Number.isInteger(s.capturedAt)&&
   s.capturedAt<=o.timestamp&&now-s.capturedAt<=2000&&h.world===true&&h.groundControls===true&&h.climbing===false&&
   !h.auto&&!h.loading&&!h.swimming&&(!h.interact||h.interact===true&&facingCampDrop(o))&&!h.choice&&!h.journal&&!h.bigMap&&!h.lowHealth&&!h.unknownHud&&
   !h.dialogueReady&&!h.tutorialStep&&Array.isArray(h.objectives)&&h.objectives.every(t=>typeof t==='string'&&!t.trim())&&
   p&&Number.isInteger(p.current)&&Number.isInteger(p.max)&&p.max>0&&p.current>=p.max*minimum&&p.current<=p.max);
 }
 function row(o,text,x1,x2,y1,y2){
  return (o.ocr||[]).filter(r=>String(r.text).trim()===text&&r.x>=x1&&r.x<=x2&&r.y>=y1&&r.y<=y2).length;
 }
 // Grass can sit directly behind Kaeya's name after melee. Read only
 // the missing active label on this same ground image and keep its bounds.
 function campPartyRows(o,scaledRows){
  const rows=o.ocr,h=o.hud;
  if(!firingLane(o.map,9)||!h.groundControls||!h.enemyBars.length||!h.health||
     h.health.max!==4015||row(o,'Kaeya',1640,1810,420,480)||
     row(o,'Amber',1640,1810,330,410)!==1||row(o,'2',1840,1900,330,410)!==1)return rows;
  const crop=scaledRows(1652,436,83,42);
  if(crop.length!==1||crop[0].text!=='Kaeya')return rows;
  const r=crop[0];
  // When grass brightens, OCR can put the top of this exact word on the crop boundary.
  if(![r.x,r.y,r.width,r.height].every(Number.isFinite)||r.width<=0||r.height<=0||
     r.x<18||r.x>78||r.y< -1||r.y>60||r.x+r.width>270||r.y+r.height>147)return rows;
  return rows.concat({text:r.text,x:1652+r.x/3,y:436+r.y/3,width:r.width/3,height:r.height/3,
   source:'party-name-crop'});
 }
 // The active slot's key is dim. If full OCR misses a benched key as well, the two named
 // rows must independently match the measured active/benched layout of this English party.
 function party(o,active,allowBowHud=false){
  const k2=row(o,'2',1840,1900,330,410),k3=row(o,'3',1840,1900,420,480);
  const amber=row(o,'Amber',1640,1810,330,410),kaeya=row(o,'Kaeya',1640,1810,420,480);
  // Her row sometimes rises two pixels after she lowers the bow.
  const withBow = allowBowHud && row(o,'R',1550,1625,995,1055) === 1;
  const activeAmber = row(o,'Amber',1656,1674,withBow ? 348 : 350,363) === 1;
  if(amber!==1||kaeya!==1){
   // After the switch back on the ledge, Amber's benched row
   // washed out. Kaeya's active name, HP and Q were clear.
   if (allowBowHud && active === 'Kaeya' && kaeya === 1 && amber === 0)
       return k3 === 0 && k2 === 1 && o.hud.health.max === 4015 &&
           row(o,'Kaeya',1658,1678,439,456) === 1 &&
           row(o,'Q',1790,1880,970,1055) === 1 && row(o,'R',1550,1625,995,1055) === 0;

   // After selecting slot 2, the new 1809-HP bow user exposes R and a live benched slot 3.
   // Daylight combat can hide both name glyphs; contradicting visible rows still veto this identity.
   // A bright sky also makes the dim 2 legible. Require the independently
   // benched Kaeya row when Amber's name alone is lost in that lighting.
   const litSlot=k2===1&&amber===0&&kaeya===1&&row(o,'Kaeya',1686,1705,428,442)===1;
   // On Windrise's white rocks Kaeya's name disappears and the dim
   // 2 is readable. Amber's shifted name identifies the active row.
   const namedSlot = kaeya === 0 && k2 === 1 && amber === 1 &&
       activeAmber;
   return allowBowHud&&active==='Amber'&&o.hud.health.max===1809&&amber<=1&&kaeya<=1&&
    (k2===0||litSlot||namedSlot)&&k3===1&&row(o,'R',1550,1625,995,1055)===1&&
    (amber===0||row(o,'Amber',1648,1678,339,367)===1)&&(kaeya===0||row(o,'Kaeya',1680,1710,423,448)===1);
  }
  if(active==='Kaeya'){
   if(o.hud.health.max!==4015)return false;
   // The dim 3 was readable after melee. When both keys show, require
   // Kaeya's shifted active row, benched Amber and no bow control.
   const layout=row(o,'Amber',1683,1700,340,352)===1&&row(o,'Kaeya',1658,1678,439,456)===1;
   return k3===0&&(k2===1||k2===0&&layout)||
    k2===1&&k3===1&&layout&&row(o,'R',1550,1625,995,1055)===0;
  }
  const amberLayout=o.hud.health.max===1809&&activeAmber&&row(o,'Kaeya',1686,1705,428,442)===1;
  // After a defeat even the dim active key can become legible. The active name's
  // left shift, the benched name's right shift and Amber's actual HP distinguish her.
  return o.hud.health.max!==4015&&(k2===0&&k3===1||amberLayout&&(k2===0&&k3===0||k2===1&&k3===1));
 }
 // Ground view after melee, 5.2 units right of the lane and 4.6 back
 // (1920x1080, left edge x=660–671 at +42.5°). Use this calibration
 // locally to recenter the camera before selecting Amber.
 function wideSideView(o,b){
  if(!firingLane(o.map,5.5))return false;
  const yaw=(o.map.cameraAngle-292.5+540)%360-180;
  if(!(yaw>38&&yaw<=44&&b.width>=55&&b.width<=69&&b.height<=6&&b.y>=160&&b.y<=230))return false;

  // Kaeya's lunge left him facing away at the same angle as in the
  // grass, but much nearer the center of the road.
  if(firingLane(o.map,2))return inViewFromRoad(yaw,b);

  const x=o.map.x+1186.2,y=o.map.y-2206.3;
  const across=x*.924+y*.383,along=-x*.383+y*.924;
  const left=666-11*(yaw-42.5)+32*(across-5.2);
  return Math.hypot(across-5.2,along+4.6)<=1&&Math.abs(b.x-b.width/2-left)<=24;
 }
 // Our camera pans within the lane measured 11 pixels per degree.
 function inViewFromRoad(yaw,b){
  return Math.abs(b.x-b.width/2-(1004-11*yaw))<=65;
 }
 // At the end of Kaeya's sword combo the archer can sit farther left
 // than the firing-lane projection predicts (seen from this spot across
 // the nine ground images before and after the switch). Recentering here
 // gives Amber a fresh view of him before she raises the bow.
 function archerAfterMelee(o,b){
  const p=o.map;
  return !!(b&&p&&p.map==='Teyvat'&&Math.hypot(p.x+1183.67,p.y-2201.92)<=1&&
   Math.abs(p.cameraAngle-311.5)<=2&&b.width>=62&&b.width<=68&&
   b.height>=3&&b.height<=5&&b.rectangularity>=.94&&b.y>=217&&b.y<=248&&
   Math.abs(b.x-b.width/2-(716-11*(p.cameraAngle-311.5)))<=29);
 }
 function onPlatformPan(o,b){
  if(wideSideView(o,b)||archerAfterMelee(o,b))return true;
  if(!firingLane(o.map,5.5)||!Number.isFinite(o.map.cameraAngle))return false;
  const yaw=(o.map.cameraAngle-292.5+540)%360-180;
  if(Math.abs(yaw)>38)return false;
  const left=b.x-b.width/2;
  if(firingLane(o.map))return inViewFromRoad(yaw,b);

  // Melee can leave Kaeya beside the lane. Fit from ground frames at this tower
  // (1920x1080). Moving sideways changes the platform's screen position even
  // with the same yaw. This finds the bar. Firing still needs a separate sight.
  const across=(o.map.x+1186.2)*.924+(o.map.y-2206.3)*.383;
  return across>3 && Math.abs(left-(990-13*yaw+32*across))<=50;
 }
 function bar(o){
  const bars=o&&o.hud&&o.hud.enemyBars,visible=Array.isArray(bars)&&bars.length===1&&bars[0];
  if(!visible||visible.damageTrail)return null;
  // A nearly defeated archer can expose only a red tip. Use the native detector's independently
  // located level/rail, or the same ground capture's level, and always measure the actual red fill.
  const rail=visible.depletedRail,b=rail?rail.remainingRed:visible;
  if(!b||![b.x,b.y,b.width,b.height,b.rectangularity].every(Number.isFinite)||(b.x<780||b.x>1280)&&!onPlatformPan(o,b)||
     b.y<120||b.y>270||b.width<2||b.width>110||b.height<3||b.height>9||b.rectangularity<.8||b.rectangularity>1.05)return null;
  if(!rail&&b.width>=16&&b.width/b.height>=3.5)return b;
  const labels=rail?[rail.level]:(o.ocr||[]);
  return labels.filter(r=>r&&/^Lv[.,]?\s*1$/i.test(String(r.text).trim())&&
   Math.abs(r.x+r.width/2-b.x)<=100&&b.y-(r.y+r.height/2)>=6&&b.y-(r.y+r.height/2)<=50).length===1?b:null;
 }
 function scan(o,state,count,candidates=count){
  const h=o.hud,s=h.enemyBarObservation,d=h.enemyBarDiagnostic;
  return !!(s&&d&&!d.overloaded&&s.version===1&&s.kind==='normal-ground-enemy-observation-v1'&&s.state===state&&
   s.session===o.session&&s.frameId===o.frameId&&s.capturedAt===h.captureStamp.capturedAt&&
   s.candidateCount===candidates&&s.acceptedCount===count&&Array.isArray(d.fieldCandidates)&&d.fieldCandidates.length===candidates&&
   Array.isArray(h.enemyBars)&&h.enemyBars.length===count);
 }
 // To leave camp, Kaeya needs both the navigation check and the tower check
 // on the same capture. Inspect the roster and bars we already read.
 function canLeave(o,at,walkable,context){
  return walkable(o,at)&&base(o,{...context,now:()=>at},.85,9)&&!o.hud.interact&&
   scan(o,'clear',0)&&party(o,'Kaeya')&&!row(o,'R',1550,1625,995,1055);
 }
 // A club hilichurl in melee range has a much taller/larger rail than the archer on this platform.
 // Only a measured field scan at the surveyed camp can authorize the defensive party switch.
 function bowGround(o,api){
  return base(o,api,.6,9)&&o.hud.health.max===1809&&row(o,'R',1550,1625,995,1055)===1&&
   (row(o,'3',1840,1900,420,480)===1||row(o,'Kaeya',1680,1710,423,448)===1||party(o,'Amber'));
 }
 // A nearby enemy and its bar can vanish behind Amber between accepting the route request
 // and the engine's first capture. The defensive key needs the actual original sighting
 // and the same live bow user. A subsequent attack still needs Kaeya and a new target.
 function defensiveEntry(prior,current,request,api){
  const priorApi={...api,now:()=>request.createdAt};
  return !!(prior&&prior.session===request.session&&prior.frameId===request.expectedFrameId&&
   current.frameId>prior.frameId&&current.frameId<=prior.frameId+5&&current.hud.captureStamp.capturedAt>=request.createdAt&&
   (closeTargets(prior,priorApi,'Amber').length||bowGround(prior,priorApi)&&prior.hud.health.current<prior.hud.health.max*.9&&
    !candidate(prior,priorApi)&&!candidate(current,api))&&bowGround(current,api)&&
   Math.hypot(current.map.x-prior.map.x,current.map.y-prior.map.y)<=3);
 }
 // A ground guard can come into view during the switch. Keep the tower
 // association and yield the shot before drawing the bow. This observation
 // can cancel a shot, but does not itself authorize a sword attack.
 function guardJoined(anchor,o,api){
  if(!api.aimed||!base(o,api)||!party(o,'Amber',true)||!samePose(anchor,o))return false;
  const bars=o.hud.enemyBars;
  if(!Array.isArray(bars)||bars.length<2||bars.length>4)return false;
  if(scan(anchor,'threat',1)&&intact(bar(anchor))&&readGuards(o,api,true))return true;
  if(!scan(o,'threat',bars.length))return false;
  const platform=bars.filter(b=>platformGuard(o,b));
  return platform.length===1&&associated(bar(anchor),platform[0],40)&&bars.every(b=>b===platform[0]||
   intact(b)&&b.y>=360&&b.y<=640&&b.x>=320&&b.x<=1500&&b.width>=50&&b.width<=120&&b.height>=3&&b.height<=12);
 }
 function intact(b){
  return !!(b&&!b.damageTrail&&!b.depletedRail&&[b.x,b.y,b.width,b.height,b.rectangularity].every(Number.isFinite)&&
   b.rectangularity>=.8&&b.rectangularity<=1.05&&b.width>=4*b.height);
 }
 // In the surveyed lane this bar must sit on the projected platform.
 function platformGuard(o,b){
  return intact(b)&&b.y>=160&&b.y<=265&&b.width>=45&&b.width<=70&&b.height>=3&&b.height<=6&&onPlatformPan(o,b);
 }
 function ordinaryMeleeBar(b){
  return b&&b.x>=100&&b.x<=1810&&b.y>=25&&b.y<=875&&b.width>=85&&b.width<=300&&
   b.height>=7&&b.height<=22&&b.width/b.height>=4&&b.rectangularity>=.8&&b.rectangularity<=1.05;
 }
 // The rushing guards still have five-pixel bars as they reach Kaeya. Require
 // exactly one guard on the platform and another beside the character.
 // From this spot Kaeya can see three guards converging while the archer
 // attacks from above. While the last guard rushes, the archer's bar sways
 // farther to the right (ground images 404–407). Identify the platform
 // only to separate the targets. This view never authorizes a bow shot.
 function archerAboveFight(o,b){
  const yaw=o.map.cameraAngle-292.5;
  const left=b.x-b.width/2;
  return platformGuard(o,b)||
   Math.hypot(o.map.x+1182,o.map.y-2202.7)<=1&&yaw>=21&&yaw<=32.5&&
   b.y>=185&&b.y<=212&&b.width>=62&&b.width<=68&&b.height>=3&&b.height<=6&&
   Math.abs(left-(1016-8.5*yaw))<=16;
 }
 // The image reader sometimes trims a translucent row from a bar.
 // Its solidCores record identifies the exact contour it came from.
 function sameBar(a,b){
  return a&&b&&a.x===b.x&&a.y===b.y&&a.width===b.width&&a.height===b.height&&a.rectangularity===b.rectangularity;
 }
 // As two guards crossed, a horn left a gap in the nearer guard's
 // health bar. Match both pieces to one guard so he counts in the rush.
 function splitBar(bar,piece){
  if(!piece||piece===bar||piece.height!==bar.height||piece.y!==bar.y||
     !Number.isFinite(piece.x)||!Number.isFinite(piece.width)||
     !Number.isFinite(piece.rectangularity)||piece.rectangularity<.8||piece.rectangularity>1.05)return false;

  const sides=piece.width+bar.width;
  const gap=Math.abs(piece.x-bar.x)-sides/2;
  return piece.width>=6&&piece.width<=16&&gap>=1&&gap<=3&&sides+gap>=62;
 }
 // Which guard is rushing Kaeya? Keep the possible attacker at the
 // fence in the count and hold all inputs while his warning is visible.
 function guardsAtFence(o,api){
  return readGuards(o,api,false);
 }
 // Amber only needs to know when to give up her shot. As the club
 // wielders close in, Genshin can stop drawing the archer's bar.
 function readGuards(o,api,amber){
  if(!api.aimed||!o||!o.hud)return null;
  const {enemyBars:bars,enemyBarDiagnostic:d}=o.hud;
  const raw=d&&d.fieldCandidates;
  if(!Array.isArray(bars)||bars.length<2||bars.length>4||
     !Array.isArray(raw)||raw.length<bars.length||raw.length>8||
     !scan(o,'threat',bars.length,raw.length)||!firingLane(o.map,5.5)||
     o.hud.interact||o.hud.hostileDirectionArrow||o.hud.aerialBossVisible||
     !base(o,api,.85,5.5)||!party(o,amber?'Amber':'Kaeya',amber))return null;

  // Unambiguous native detections, each backed by its own contour.
  const used=new Set(),guards=[];
  let archer=null,crossing=false;
  for(const bar of bars){
   if(!intact(bar))return null;
   const cut=Array.isArray(d.solidCores)&&d.solidCores.find(r=>r&&sameBar(r.core,bar));
   const contour=raw.find(c=>sameBar(c,cut?cut.raw:bar));
   if(!contour||used.has(contour))return null;
   used.add(contour);
   if(archerAboveFight(o,bar)){
    if(archer)return null;
    archer=bar;
   }else if(bar.x>=350&&bar.x<=1600&&bar.y>=360&&bar.y<=600&&
            bar.width>=50&&bar.width<=110&&bar.height>=3&&bar.height<=10){
    if(bar.width>=62)guards.push(bar);
    else{
     const pieces=raw.filter(c=>!used.has(c)&&splitBar(bar,c));
     if(crossing||pieces.length!==1)return null;
     crossing=true;
     used.add(pieces[0]);
    }
   }else return null;
  }
  if(amber){
   if(archer||guards.length<2)return null;
  }else if(!archer)return null;

  // A third guard can appear over the fence before his whole bar is on
  // screen. Count him as a possible attacker, but let Kaeya face one of
  // the guards he can clearly see. Stop for any other unexplained bar.
  if(!guards.length)return null;
  const onRoad=guards.length+Number(crossing);
  let attackers=onRoad,warning=false;
  for(const b of raw){
   if(used.has(b))continue;
   if(!b||![b.x,b.y,b.width,b.height,b.rectangularity].every(Number.isFinite)||
      b.x<0||b.x>1920||b.y<0||b.y>1080||b.width<=0||b.height<=0||
      b.rectangularity<0||b.rectangularity>1.05)return null;
   if(b.x<350&&b.y>=360&&b.y<=420&&b.width>=62&&b.width<=78&&
      b.height>=3&&b.height<=6&&b.rectangularity>=.6){
    if(++attackers>3)return null;
   }else{
    if(warning||b.width<10||b.width>22||b.height<7||b.height>18||
       b.x>570||Math.abs(b.y-540)>230||Math.abs(Math.hypot(b.x-960,b.y-540)-495)>42)return null;
    warning=true;
   }
  }
  if(warning&&attackers===onRoad)return null;
  if(amber&&(warning||attackers>3))return null;
  return {guards,attackers,warning};
 }
 function roadMelee(o){
  const bars=o.hud.enemyBars;
  if(bars.length<2||bars.length>4||!scan(o,'threat',bars.length)||!firingLane(o.map,5.5)||
   Math.abs((o.map.cameraAngle-292.5+540)%360-180)>38)return [];
  const platform=bars.filter(b=>platformGuard(o,b));
  if(platform.length!==1||bars.some(b=>!b||b!==platform[0]&&!(b.y>=360)))return [];
  return bars.filter(b=>intact(b)&&b.width>=70&&b.width<=84&&b.height>=5&&b.height<=7&&
   Math.hypot((b.x-960)/320,(b.y-540)/100)<=1);
 }
 // The ordinary larger melee bars retain their existing single-frame contract.
 function needsRepeat(targets){
  return targets.length>0&&!targets.some(ordinaryMeleeBar);
 }
 // Within a stationary pair, require both the platform and one foreground
 // bar to repeat. In this interval a rushing guard can shift several pixels.
 function repeatedMelee(first,second,api){
  if(!samePose(first,second))return [];
  const prior=closeTargets(first,api,'Kaeya'),next=closeTargets(second,api,'Kaeya');
  if(!prior.length||!next.length||second.frameId<=first.frameId)return [];
  const interval=second.hud.captureStamp.capturedAt-first.hud.captureStamp.capturedAt;
  if(interval<=0||interval>1200)return [];
  if(!needsRepeat(next))return next;
  const was=first.hud.enemyBars.find(b=>platformGuard(first,b));
  const now=second.hud.enemyBars.find(b=>platformGuard(second,b));
  if(!associated(was,now,24))return [];
  return next.filter(b=>prior.some(a=>Math.hypot((b.x-a.x)/80,(b.y-a.y)/40)<=1&&Math.abs(b.width-a.width)<=8));
 }
 function closeTargets(o,api,avatar){
  if(!base(o,api,avatar==='Amber' ? .6 : .8,9))return [];
  const hp=o.hud.health, bowControl=row(o,'R',1550,1625,995,1055)===1;
  // A club can cover one roster name. The bow HUD with Amber's numeric HP and
  // visible slot 3 still identifies the safe switch; Kaeya has his own HP and roster layout.
  const defensiveBow=avatar==='Amber'&&bowGround(o,api);
  const activeSword=avatar==='Kaeya'&&hp.max===4015&&!bowControl;
  if(!party(o,avatar)&&!defensiveBow&&!activeSword)return [];
  const h=o.hud,scan=h.enemyBarObservation,diag=h.enemyBarDiagnostic,bars=h.enemyBars;
  if(!scan||!diag||diag.overloaded||scan.state!=='threat'||scan.frameId!==o.frameId||scan.session!==o.session||
     scan.capturedAt!==h.captureStamp.capturedAt||!Array.isArray(bars)||scan.acceptedCount!==bars.length||bars.length>4)return [];
  const ordinary=bars.filter(ordinaryMeleeBar);
  if(ordinary.length||avatar!=='Kaeya'||!api.aimed)return ordinary;
  return roadMelee(o);
 }
 function candidate(o,api){
  if(!base(o,api)||!party(o,'Kaeya')&&!party(o,'Amber',api.aimed))return false;
  const b=bar(o),yaw=(o.map.cameraAngle-292.5+540)%360-180;
  if(api.aimed&&b&&firingLane(o.map,9)&&(Math.abs(yaw)<=38||wideSideView(o,b))&&b.y<=265)return true;
  if(!b||Math.hypot(o.map.x+1186.1875,o.map.y-2206.267578125)>3||yaw< -19||yaw>12)return false;
  // The post-hit 278-degree view still presents the same high platform to the right.
  return yaw>=-12&&b.x<=1150||Math.abs(b.x-(1036-7*yaw))<=90;
 }
 // The verified 64-to-41 hit started at 292.5 degrees with red left edge x=1004.
 // A damaged bar gets shorter from the right; its left edge remains the projection reference.
 function firingError(o){
  const b=bar(o);
  return b?{yaw:(o.map.cameraAngle-292.5+540)%360-180,x:b.x-b.width/2-1004}:null;
 }
 function aligned(o){
  const e=firingError(o);return !!(e&&Math.abs(e.yaw)<=5&&Math.abs(e.x)<=60);
 }
 function sameTurningTarget(before,after){
  const a=bar(before),b=bar(after);
  if(!a||!b||!recoilPose(before,after)||Math.abs(a.width-b.width)>6||Math.abs(a.y-b.y)>28)return false;
  const yaw=(after.map.cameraAngle-before.map.cameraAngle+540)%360-180;
  const travel=-Math.sign(yaw)*((b.x-b.width/2)-(a.x-a.width/2));
  return Math.abs(a.height-b.height)<=3&&travel>=-22&&travel<=Math.abs(yaw)*25+28;
 }
 function samePose(a,b){
  return pose(a,9)&&pose(b,9)&&Math.hypot(a.map.x-b.map.x,a.map.y-b.map.y)<=1.25&&
   Math.abs((a.map.cameraAngle-b.map.cameraAngle+540)%360-180)<=4;
 }
 function sameEdge(a,b,limit){
  return !!(a&&b&&Math.abs((a.x-a.width/2)-(b.x-b.width/2))<=limit&&Math.abs(a.y-b.y)<=limit);
 }
 function associated(a,b,limit){
  return sameEdge(a,b,limit)&&Math.abs(a.height-b.height)<=2;
 }
 // A normal shot visibly rotated the camera 11–14.5 degrees without moving Amber.
 // Credit moving-screen damage only when its red edge follows that turn AND the gold fill
 // touches it and reconstructs the former bar length on the very same native shot.
 function recoilPose(before,after){
  return pose(before,9)&&pose(after,9)&&Math.hypot(before.map.x-after.map.x,before.map.y-after.map.y)<=1.25&&
   Math.abs((after.map.cameraAngle-before.map.cameraAngle+540)%360-180)<=18;
 }
 function recoilDamage(before,after,id){
  const a=bar(before),b=bar(after),g=b&&b.towerDamageTail;
  if(!a||!b||!g||typeof id!=='string'||g.actionId!==id||!recoilPose(before,after)||
     ![g.x,g.y,g.width,g.height,g.rectangularity].every(Number.isFinite))return false;
  const dyaw=(after.map.cameraAngle-before.map.cameraAngle+540)%360-180;
  const x0=a.x-a.width/2,x1=b.x-b.width/2,gap=g.x-g.width/2-(x1+b.width);
  return Math.abs(x1-x0+7*dyaw)<=24&&Math.abs(a.y-b.y)<=12&&Math.abs(a.height-b.height)<=2&&
   a.width-b.width>=Math.max(8,a.width*.12)&&g.width>=16&&g.rectangularity>=.85&&g.rectangularity<=1.05&&
   gap>=0&&gap<=3&&Math.abs(g.y-b.y)<=2&&Math.abs(g.height-b.height)<=2&&
   Math.abs(a.width-(b.width+gap+g.width))<=Math.max(8,a.width*.14);
 }
 // Different character models can shift the camera slightly on a switch. Impact uses the same Amber pose.
 function feedback(before,after,api,id){
  if(!base(after,api)||!party(after,'Amber',api.aimed)||Math.hypot(before.map.x-after.map.x,before.map.y-after.map.y)>1.25||before.hud.health.max!==after.hud.health.max)return 'unconfirmed';
  if(scan(after,'clear',0)&&api.rewards(before,after).some(r=>/^(?:Obtained\s+)?Character EXP\s*(?:[×x+·]\s*)?[1-9][0-9]{0,4}$/i.test(r.text.trim())))return 'defeat';
  if(!recoilPose(before,after))return 'unconfirmed';
  if(scan(after,'threat',1)&&recoilDamage(before,after,id))return 'damage';
  if(!samePose(before,after))return 'unconfirmed';
  const a=bar(before),b=bar(after);
  if(scan(after,'threat',1)&&associated(a,b,12)&&a.height===b.height&&a.width-b.width>=Math.max(8,a.width*.12))return 'damage';
  return 'unconfirmed';
 }
 // Bow aiming uses the center reticle. Follow the level label or the left edge of the full rail,
 // since the center of the remaining red fill moves sideways as the archer takes damage.
 function aimTarget(frame, priorWidth=66){
  const regions=frame.hud.bowAimBars||[], labels=(frame.ocr||[]).filter(r=>/^Lv[.,]?\s*1$/i.test(r.text.trim()));
  // Match the bounds of the native sight crop. A malformed rail must never
  // produce NaN errors that look aligned or get discarded in favor of another enemy.
  if(!Number.isFinite(priorWidth)||priorWidth<3||priorWidth>165||!Array.isArray(regions)||
     !regions.every(b=>b&&[b.left,b.y,b.width,b.height].every(Number.isFinite)&&
       b.width>=3&&b.width<=165&&b.height>=3&&b.height<=11&&b.width/b.height>=1.2&&
       b.left>=180&&b.left+b.width<=1740&&b.y-b.height/2>=8&&b.y+b.height/2<=858))return null;
  const choices=regions.map(b=>{
   const nearby=labels.filter(r=>[r.x,r.y,r.width,r.height].every(Number.isFinite)&&Math.abs(r.x+r.width/2-b.left-32)<48&&b.y-r.y-r.height/2>4&&b.y-r.y-r.height/2<55);
   const full=Math.max(priorWidth,b.width);
   return {x:nearby.length===1?nearby[0].x+nearby[0].width/2:b.left+full/2,
    y:b.y+55,barY:b.y,width:b.width,full:full,label:nearby.length===1};
  });
  const named=choices.filter(c=>c.label);
  return named.length===1?named[0]:choices.length===1?choices[0]:null;
 }
 // Both the normal camera correction and the last look before releasing
 // an arrow use the same screen-space tolerance.
 function underReticle(target){
  return !!target&&Math.abs(target.x-960)<=12&&Math.abs(target.y-540)<=14;
 }
 // Compare a single new bar to the charge target. This local capture can
 // veto a release. It cannot replace the full party, health and aim checks.
 function confirmAim(target,bars){
  if(!underReticle(target)||!Number.isFinite(target.full)||!Array.isArray(bars)||bars.length!==1)return null;
  const seen=aimTarget({hud:{bowAimBars:bars}},target.full);
  return underReticle(seen)&&Math.abs(seen.width-target.width)<=4?seen:null;
 }
 // Make the final check between clearing any held keys and pressing
 // the mouse. Failures outside this check (STOP, lost focus, or native
 // input errors) must still propagate to the encounter.
 async function tryRelease(frame,target,api){
  const veto=Error('Bow sight changed before release');
  const check={type:'bowReleaseCheck',frameId:frame.frameId,sourceAt:frame.hud.captureStamp.capturedAt};
  api.record(check);
  function guard(){
   check.startedAt=api.now();
   const {sight,bars}=api.readSight();
   check.sight=sight;check.bars=bars;check.centeredBar=confirmAim(target,bars);
   api.checkStop();
   const now=api.now(),age=now-check.startedAt;
   if(!Number.isFinite(api.deadline)||now+60>=api.deadline)throw Error('Tower deadline reached before bow release');
   if(!Number.isInteger(check.sourceAt)||check.sourceAt>=check.startedAt||!(age>=0&&age<=100&&now-check.sourceAt<=1200))
    check.reason='late_capture';
   else if(sight!==true)check.reason='lost_sight';
   else if(!check.centeredBar)check.reason='target_moved';
   if(check.reason){check.vetoedAt=now;throw veto;}
   check.approvedAt=now;
  }
  try{await api.pressMouse(guard);return true;}
  catch(e){if(e!==veto)throw e;return false;}
 }
 function aimMode(frame){
  const h=frame.hud,rows=frame.ocr||[];
  return !h.bigMap&&!h.journal&&!h.choice&&!h.auto&&!h.groundControls&&
   rows.some(r=>r.text.trim()==='R'&&r.x>1640&&r.x<1810&&r.y>975&&r.y<1060);
 }
 // Toggle the bow sight, correct both screen axes and release only when the target is under the reticle.
 // Keep the returned observations and real control timings together for the combat receipt.
 // Account for mouse sensitivity using feedback from the last turn.
 function bowAim(maxX=175,maxY=155,initial={x:1.6, y:.6}) {
     const gain = {...initial};
     let last, delta;
     const clip = (n,max) => Math.max(-max, Math.min(max, Math.round(n)));

     return target => {
         if (!target) { delta = null; return; }
         if (delta) {
             for (const axis of ['x','y']) {
                 const rate = (last[axis] - target[axis]) / delta[axis];
                 if (Math.abs(delta[axis]) >= 12 && rate > .15 && rate < 5) gain[axis] = rate;
             }
         }
         last = target;
         delta = {x:clip((target.x-960)/gain.x,maxX), y:clip((target.y-540)/gain.y,maxY)};
         return delta;
     };
 }

 async function aimedVolley(initial,api){
  let frame=initial,entered=false,attempted=false,since=0,full=Math.max(66,bar(initial).width);
  const trace={samples:[],shots:[]},aim=bowAim();
  const start=api.now(),end=api.deadline-3200;
  // The publication time can be fresh while the image predates the last camera
  // movement. Reacquire once without input if a slow capture misses the window.
  let currentSight=false;
  async function sample(delay){
   currentSight=false;
   const earliest=api.now();
   api.checkStop();await api.sleep(delay);
   for(let retry=0;retry<2;retry++){
    api.checkStop();
    const next=await api.observe(),s=next&&next.hud&&next.hud.captureStamp,now=api.now();
    if(!s||s.source!=='game-capture-start'||s.session!==initial.session||s.frameId!==next.frameId||
       next.session!==initial.session||!Number.isInteger(next.frameId)||next.frameId<=frame.frameId||
       !Number.isInteger(s.capturedAt)||s.capturedAt<=frame.hud.captureStamp.capturedAt||
       !Number.isInteger(next.timestamp)||s.capturedAt>next.timestamp||next.timestamp>now||
       next.fastSample||!api.original(next))throw Error('Lost current bow capture');
    frame=next;
    if(s.capturedAt>=earliest&&now-s.capturedAt<=1200){currentSight=true;return;}
    if(now>=end)break;
   }
   throw Error('Bow capture expired');
  }
  try{
   await api.key('VK_R',frame);entered=true;since=api.now();await sample(350);
   let missing=0,groundRetries=0,emptyAfterShot=0;
   while(api.now()<end&&trace.samples.length<22){
    const hp=frame.hud.health;
    if(!hp||hp.max!==initial.hud.health.max||!Number.isInteger(hp.current)||hp.current>hp.max||hp.current<hp.max*.65)throw Error('Amber health unavailable in bow sight');
    const sight=aimMode(frame),target=aimTarget(frame,full);
    const entry={frameId:frame.frameId,sight:sight,hp:hp.current,target:target};trace.samples.push(entry);
    if(!sight){
     if(base(frame,api,.7,9)&&party(frame,'Amber',true)&&target&&groundRetries++<2){
      // Enemy attacks can knock Amber out of aiming. Re-enter only from her actual ground HUD.
      await api.key('VK_R',frame);since=api.now();aim(null);await sample(300);continue;
     }
     if(trace.shots.length)break;
     throw Error('Amber bow sight not confirmed');
    }
    if(!target){
     // Multiple or invalid candidates are not a missing bar. Keep the camera
     // still until a unique rail returns instead of searching above the archer.
     if(frame.hud.bowAimBars&&frame.hud.bowAimBars.length){
      if(++missing>3)throw Error('Ambiguous bow target');
      await sample(150);continue;
     }
     if(trace.shots.length){if(++emptyAfterShot>=2)break;await sample(160);continue;}
     if(++missing>3)throw Error('Elevated target unavailable in bow sight');
     api.look(0,-110,frame);entry.searchDy=-110;await sample(150);continue;
    }
    emptyAfterShot=0;missing=0;full=Math.max(full,target.width);
    const delta = aim(target);
    if(!underReticle(target)){
     api.look(delta.x,delta.y,frame);entry.delta=delta;
     await sample(145);continue;
    }
    aim(null);
    if(api.now()-since<1500){await sample(Math.min(450,1500-(api.now()-since)));continue;}
    if(trace.shots.length===3)break;
    const shot={frameId:frame.frameId,width:target.width,startedAt:api.now()};
    // A stagger during recognition can cancel the bow stance. Re-read
    // the full HUD before deciding whether to re-enter or try another shot.
    if(await api.shoot(frame,target)===false){
     entry.releaseVetoed=true;await sample(100);continue;
    }
    shot.finishedAt=api.now();attempted=true;trace.shots.push(shot);since=shot.finishedAt;
    await sample(300);
   }
  }catch(e){trace.error=String(e&&e.message||e);}
  finally{
   if(entered){
    // R is a toggle. An enemy stagger may already have closed the sight.
    if(currentSight&&api.now()-frame.hud.captureStamp.capturedAt<=1200&&aimMode(frame)){await api.key('VK_R',frame);await api.sleep(200);}
   }
  }
  return {nativeReturned:attempted,nativeMs:api.now()-start,aim:trace};
 }
 // Select Amber and bind the shot to the same stationary hostile; the live adapter uses the bow sight.
 async function run(initial,index,api){
  const result={assessment:'unconfirmed',restored:false,switched:false},turns=[];
  let current=initial,restoreActiveAmber=false;
  function selected(o,avatar){return party(o,avatar,api.aimed===true);}
  async function fresh(delay){
   api.checkStop();const earliest=api.now();await api.sleep(delay);const next=await api.observe(),s=next&&next.hud&&next.hud.captureStamp;
   if(!s||s.source!=='game-capture-start'||s.session!==initial.session||s.frameId!==next.frameId||next.session!==initial.session||
      !Number.isInteger(next.frameId)||next.frameId<=current.frameId||!Number.isInteger(s.capturedAt)||s.capturedAt<earliest||
      s.capturedAt<=current.hud.captureStamp.capturedAt)
    throw Error('New tower observation required');
   current=next;return current;
  }
  // A rush can also start before Amber draws her bow. Kaeya is
  // already out and can face the nearest of the guards he's seen.
  function kaeyaSeesRush(from){
   if(!guardsAtFence(current,api))return false;
   result.guardJoined={towerFrameId:from.frameId,rushFrameId:current.frameId};
   result.restored=true;
   return true;
  }
  function budget(ms){api.checkStop();if(api.deadline-api.now()<ms)throw Error('Tower shot deadline reached');}
  async function engage(){
   budget(7000);
   if(!candidate(current,api))throw Error('Healthy recognized party member and one surveyed tower target required');
   const startAvatar=selected(current,'Kaeya')?'Kaeya':'Amber';result.startedAs=startAvatar;
   async function confirmAt(anchor){
    // The red rail vanishes briefly during the enemy's attack. Reacquire the same
    // hostile at the same pose before switching; an empty capture never permits a shot.
    let repeated=false;
    for(let probe=0;probe<(api.aimed?4:1);probe++){
     await fresh(probe?150:100);
     if(!base(current,api)||anchor.hud.health.max!==current.hud.health.max||!samePose(anchor,current))break;
     if(!selected(current,startAvatar))continue;
     if(startAvatar==='Kaeya'&&kaeyaSeesRush(anchor))break;
     repeated=candidate(current,api)&&scan(current,'threat',1)&&associated(bar(anchor),bar(current),40);
     // At the same position the rail can be three pixels high, then six, then three again.
     // Stop on a different position. If only its thickness changed, let the
     // existing probe loop seek a strict match before sending any input.
     if(repeated||bar(current)&&!sameEdge(bar(anchor),bar(current),40))break;
    }
    return repeated;
   }
   let repeated=await confirmAt(initial);
   function canFollow(o){
    return base(o,api)&&selected(o,'Kaeya')&&initial.hud.health.max===o.hud.health.max&&scan(o,'clear',0);
   }
   // Far from the platform the red bar can disappear while the archer's
   // level stays visible. Its label permits approach only. Confirm the
   // reacquired tower normally on two frames before switching or shooting.
   if(!repeated&&!result.guardJoined&&api.aimed&&api.followLabel&&startAvatar==='Kaeya'&&scan(initial,'threat',1)&&
      canFollow(current)&&samePose(initial,current)){
    budget(9000);
    const target=bar(initial),missing=current;
    await api.followLabel(initial,missing,target,canFollow,()=>fresh(0),(o,x,y)=>{
     const b=bar(o);
     return b&&Math.abs(b.x-x)<=80&&Math.abs(b.y-y-20)<=40;
    });
    result.labelApproach={targetFrameId:initial.frameId,missingFrameId:missing.frameId,afterFrameId:current.frameId};
    if(current!==missing&&candidate(current,api)&&scan(current,'threat',1)&&selected(current,'Kaeya')&&
       initial.hud.health.max===current.hud.health.max){
     repeated=await confirmAt(current);
    }
   }
   if(result.guardJoined)return;
   if(!repeated)throw Error('Tower hostile did not repeat on the independent ground scan');
   if(wideSideView(current,bar(current))||api.aimed&&archerAfterMelee(current,bar(current))){
    const before=current;
    budget(7000);
    const dx=await api.turn(14,before);
    await fresh(260);
    result.platformTurn={beforeFrameId:before.frameId,dx,afterFrameId:current.frameId};
    if(!candidate(current,api)||!scan(current,'threat',1)||!selected(current,startAvatar)||
       current.hud.health.max!==before.hud.health.max||!sameTurningTarget(before,current))
     throw Error('Lost the elevated hostile during the camera turn');
    const a=firingError(before),b=firingError(current);
    if(Math.abs(b.yaw)>38||b.yaw>a.yaw-3||Math.abs(b.x)>Math.abs(a.x)-40)
     throw Error('The platform did not move toward the center');
    budget(6200);
   }
   const anchor=current;
   // Once a shot is yielded, finally below still has to confirm the restore.
   function yieldToGuards(){
    if(!guardJoined(anchor,current,api))return false;
    result.guardJoined={towerFrameId:anchor.frameId,rushFrameId:current.frameId};
    return true;
   }
   if(startAvatar==='Kaeya'){
    await api.key('VK_2',current);result.switched=true;
    for(let probe=0;probe<3;probe++){await fresh(probe?150:400);if(base(current,api)&&selected(current,'Amber'))break;}
    if(yieldToGuards())return;
    if(base(current,api)&&selected(current,'Amber')&&row(current,'3',1840,1900,420,480)===0){
     // Repeat the geometric fallback after the switch animation on a second real capture.
     const selected=current;await fresh(120);
     if(yieldToGuards())return;
     if(!samePose(selected,current)||!scan(selected,'threat',1)||!associated(bar(selected),bar(current),18))
      throw Error('Selected Amber and tower target did not repeat');
    }
   }else{restoreActiveAmber=true;}
   budget(5200);
   if(api.aimed){
    for(let probe=0;probe<3&&base(current,api)&&selected(current,'Amber')&&samePose(anchor,current);probe++){
     if(yieldToGuards())return;
     const seen=bar(current),target=bar(anchor);
     if(seen&&(associated(target,seen,60)||!sameEdge(target,seen,60)))break;
     await fresh(140);
    }
   }
   if(yieldToGuards())return;
   if(!base(current,api)||!selected(current,'Amber')||!samePose(anchor,current)||!scan(current,'threat',1)||!associated(bar(anchor),bar(current),60))
    throw Error('Healthy active Amber and the same elevated hostile required');
   if(!api.aimed&&!aligned(current)){
    result.alignment=[];
    for(let attempt=0;attempt<2&&!aligned(current);attempt++){
     budget(6200);
     const before=current,e=firingError(before),coarse=Math.abs(e.yaw)>3;
     // Use the shared navigation heading convention for the coarse return and a small
     // visual trim confined to four degrees around the observed successful direction.
     const error=coarse?e.yaw:e.yaw-Math.max(-4,Math.min(4,e.yaw+e.x/12));
     if(Math.abs(error)<1.5||Math.abs(error)>19)throw Error('Tower target outside the verified firing projection');
     const command=Math.max(-16,Math.min(16,error)),trace={beforeFrameId:before.frameId,yawError:e.yaw,leftError:e.x,requestedDegrees:-command};
     result.alignment.push(trace);trace.dx=await api.turn(command,before);
     await fresh(260);trace.afterFrameId=current.frameId;
     if(!candidate(current,api)||!selected(current,'Amber')||current.hud.health.max!==before.hud.health.max||
        !scan(current,'threat',1)||!sameTurningTarget(before,current))
      throw Error('Fresh healthy Amber and continuous tower target required after camera turn');
     const seen=firingError(current);trace.observedYawError=seen.yaw;trace.observedLeftError=seen.x;
     if(!aligned(current)&&(coarse?Math.abs(seen.yaw)>Math.abs(e.yaw)-2:Math.abs(seen.x)>Math.abs(e.x)-8))
      throw Error('Tower camera turn did not improve the measured alignment');
    }
    if(!aligned(current))throw Error('Tower target stayed outside the verified firing projection');
    const alignedFrame=current;await fresh(120);
    if(!candidate(current,api)||!selected(current,'Amber')||!scan(current,'threat',1)||!samePose(alignedFrame,current)||
       !associated(bar(alignedFrame),bar(current),25)||!aligned(current)||current.hud.health.max!==alignedFrame.hud.health.max)
     throw Error('Calibrated tower firing alignment did not repeat on a new capture');
    budget(5200);
   }
   // Let the melee EXP fade while we line up the shot. If it is still visible,
   // hold aim and track the target. Never credit the guards' EXP to the archer.
   const hasXp=o=>o.ocr.some(r=>r.x>=0&&r.x<650&&r.y>300&&r.y<850&&/character exp/i.test(r.text));
   if((index>0||api.requireClearBaseline) && api.aimed && hasXp(current)){
    const aimed=current, until=api.now()+3000;
    while(hasXp(current)){
     budget(9000);
     if(api.now()>=until)throw Error('Previous EXP still visible before tower shot');
     await fresh(250);
     if(!candidate(current,api)||!selected(current,'Amber')||!scan(current,'threat',1)||
        !samePose(aimed,current)||current.hud.health.max!==aimed.hud.health.max||
        current.hud.health.current<aimed.hud.health.current||
        !associated(bar(aimed),bar(current),18))
       throw Error('Lost a safe shot while waiting for melee EXP to fade');
    }
   }
   const before=current,turn={actionId:api.actionId(index),beforeFrameId:before.frameId,beforeHealth:before.hud.health,
    beforeBars:[bar(before)],nativeAttempted:true,nativeReturned:false,startedAt:api.now()};turns.push(turn);
   try{Object.assign(turn,await api.fire(before,index));}finally{turn.finishedAt=api.now();}
   if(turn.nativeReturned!==true)throw Error(turn.aim&&turn.aim.error||'Native Amber shot did not return');
   for(let probe=0;probe<3;probe++){
    await fresh(probe?180:350);result.assessment=feedback(before,current,api,turn.actionId);
    if(result.assessment!=='unconfirmed'||!base(current,api)||!recoilPose(before,current)||before.hud.health.max!==current.hud.health.max)break;
   }
   turn.afterFrameId=current.frameId;turn.afterHealth=current.hud.health;turn.afterBars=bar(current)?[bar(current)]:[];
   turn.assessment={status:result.assessment,evidence:result.assessment==='damage'?
    (recoilDamage(before,current,turn.actionId)?'tracked_red_fill_and_adjacent_gold_tail':'same_target_red_fill_loss'):
    result.assessment==='defeat'?'new_character_exp_and_clear_ground':null};
   result.impactFrameId=current.frameId;
  }
  try{await engage();}catch(e){result.error=String(e&&e.message||e);}
  finally{
   if(result.switched||restoreActiveAmber){try{
    // An impact animation can hide the active name in one capture. Only observe until a
    // healthy named party member is visible again; never send a roster key on an ambiguous frame.
    for(let probe=0;probe<3;probe++){
     await fresh(probe?150:100);
     if(!base(current,api)||selected(current,'Amber')||selected(current,'Kaeya'))break;
    }
    if(base(current,api)&&selected(current,'Amber')){
     await api.key('VK_3',current);
     for(let probe=0;probe<3;probe++){await fresh(probe?150:400);if(base(current,api)&&selected(current,'Kaeya'))break;}
    }
    result.restored=base(current,api)&&selected(current,'Kaeya');
    // The platform label can be absent just after the party switch. Wait
    // in place for a close guard only in a positively interrupted shot.
    if(result.guardJoined&&result.restored){
     result.guardJoined.restoredFrameId=current.frameId;
     for(let probe=0;probe<3&&api.deadline-api.now()>=6000&&samePose(initial,current)&&!closeTargets(current,api,'Kaeya').length;probe++){
      await fresh(140);
      if(!base(current,api,.8)||!selected(current,'Kaeya'))break;
     }
    }
   }catch(e){result.error=result.error||String(e&&e.message||e);}}
  }
  return {current,turns,result};
 }
 root.GateTowerCombat={guardsAtFence,campPartyRows,candidate,firingLane,searchTurn,bowGround,defensiveEntry,closeTargets,needsRepeat,repeatedMelee,base,party,bar,scan,samePose,canLeave,aligned,aimMode,aimTarget,tryRelease,bowAim,aimedVolley,feedback,run};
 if(typeof module!=='undefined'&&module.exports)module.exports=root.GateTowerCombat;
})(typeof globalThis!=='undefined'?globalThis:this);
