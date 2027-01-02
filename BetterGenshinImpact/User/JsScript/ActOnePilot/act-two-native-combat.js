(function(root){
 'use strict';
 function ambushObjective(rows){
  const expected='defeattheattackingmonsters';
  return (rows||[]).some(t=>{
   const text=String(t).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z]/g,'');
   if(text.length!==expected.length||!text.startsWith('defeatthe'))return false;
   let differences=0;for(let i=9;i<expected.length;i++)if(text[i]!==expected[i]&&++differences>2)return false;
   return true;
  });
 }
 // A short native rotation owns combat inputs. Quest code owns entry and pause.
 const strategy='凯亚 e(fast), attack(1)';
 const ambushStrategy='e,attack(1)';
 const groupStrategy='凯亚 e(fast), q, attack(1)';
 // Let the icicles keep hitting even if the wind knocks Kaeya over.
 const burstOpening='凯亚 q, e(fast), attack(0.5)';
 function entrySettled(o,now,session,original,ordinary,pack){
  const h=o&&o.hud,hp=h&&h.health;
  const settled=!!(h&&h.world===true&&hp&&Number.isFinite(hp.current)&&Number.isFinite(hp.max)&&hp.max>0);
  // Inventory fade can expose numeric health before the ground glyphs return.
  // Only ordinary entry with every other existing guard satisfied may use the
  // remaining passive polls. This never grants combat without ground evidence.
  if(settled&&ordinary===true&&h.groundControls===false&&fieldContext(o,now,session,original,true)&&(pack===true?fieldPack(o):targets(o).length===1))return false;
  return settled;
 }
 function pauseSeed(o,last,now,session){
  // Engine observations are serialized copies of the adapter's capture. Bind
  // the handoff to its capture identity, not JavaScript object identity.
  return o&&last&&o.session===session&&last.session===session&&
   Number.isInteger(o.frameId)&&o.frameId===last.frameId&&
   Number.isFinite(o.timestamp)&&o.timestamp===last.timestamp&&
   Number.isFinite(now)&&now>=o.timestamp&&now-o.timestamp<=1000?o:null;
 }
 function targetingParam(p,localCamera){
  // Use stock camera targeting, but no pickup, party changes, or unbounded seek.
  p.Timeout=2;p.EnableCombatTargeting=localCamera!==true;p.TargetingDetectionInterval=50;
  p.DrawRecognitionResults=false;p.LockLostWaitTime=0.5;
  p.FightFinishDetectEnabled=false;p.PickDropsAfterFightEnabled=false;
  p.KazuhaPickupEnabled=false;p.ExpBasedPickupEnabled=false;
  p.ActionSchedulerByCd='';p.GuardianAvatar='';p.GuardianCombatSkip=false;
  p.BurstEnabled=false;p.IsFirstCheck=false;p.CheckBeforeBurst=false;
  p.FinishDetectConfig.RotateFindEnemyEnabled=false;
  return p;
 }
 // Only ordinary single-target entry admits the verified 4015-HP Kaeya baseline.
 // Group, deadline-probe and receipt-bound finishing paths keep their existing profiles.
 function field(o,now,session,original,ordinary){
  return fieldContext(o,now,session,original,ordinary)&&o.hud.groundControls===true;
 }
 // Shared non-ground checks distinguish a fading HUD from an unsafe field.
 function fieldContext(o,now,session,original,ordinary){
  const h=o&&o.hud,p=o&&o.map,hp=h&&h.health;
  return !!(o&&o.session===session&&Number.isFinite(o.timestamp)&&now>=o.timestamp&&now-o.timestamp<=1000&&original(o)&&h&&h.world===true&&!h.climbing&&!h.auto&&!h.dialogueReady&&!h.choice&&!h.bigMap&&!h.journal&&!h.tutorialStep&&hp&&Number.isFinite(hp.current)&&Number.isFinite(hp.max)&&([2313,2635].includes(hp.max)||(ordinary===true&&hp.max===4015))&&hp.current>0&&hp.current>=hp.max*0.85&&hp.current<=hp.max&&p&&p.map==='Teyvat'&&p.x>=-1600&&p.x<=-700&&p.y>=1450&&p.y<=2700);
 }
 function deadlineProbe(o,now,session,original){return field(o,now,session,original)&&o.hud.health.current===o.hud.health.max&&(o.hud.enemyBars||[]).length===0&&Math.hypot(o.map.x+1265.917,o.map.y-1928.381)<=8;}
 // A targeting arrow or a level badge directly above even a short
 // red segment can identify a guard. Require the same capture.
 function markedShortBar(o,b) {
  const mark=b?.selection ?? b?.levelBadge, stamp=o?.hud?.captureStamp;
  if (!mark || stamp?.source !== 'game-capture-start' || !o.session ||
      stamp.session !== o.session || stamp.frameId !== o.frameId || !Number.isInteger(o.frameId) ||
      mark.session !== o.session || mark.frameId !== o.frameId ||
      !Number.isInteger(stamp.capturedAt) || stamp.capturedAt !== mark.capturedAt ||
      o.map?.map !== 'Teyvat') return false;

  // On the torch road he recoiled several units past his barrels
  // on a hit. As at the hut, his level label stayed above him.
  if (!atHillCamp(o.map) && !(b.levelBadge === mark && byTorchRoad(o.map))) return false;

  if (b.levelBadge === mark) {
   // Most distant enemies have five-pixel bars or smaller.
   return o.hud.health?.max === 4015 && o.hud.enemyBars.length === 1 &&
     b.width >= 3 && b.width < 32 && b.rectangularity >= .6 &&
     (mark.scale === 1 && b.height <= 6 ||
      mark.scale === 13/12 && b.height <= 6 && b.width >= Math.max(12, 2*b.height) ||
      mark.scale === 7/6 && (b.height === 5 || b.height === 6) ||
      mark.scale === 4/3 && b.height >= 5 && b.height <= 8) &&
     mark.left === b.x - b.width/2 - Math.round(6*mark.scale) &&
     mark.top === Math.round(b.y) - Math.round(30*mark.scale);
  }

  const a = mark.arrow;
  if (!a || ![a.x,a.y,a.width,a.height].every(Number.isFinite)) return false;

  if (mark.pointedEnd === true) {
   const gap = b.y - a.y, offset = a.x - (b.x - b.width/2);
   return b.width >= 4 && b.width <= 10 && b.height >= 5 && b.height <= 10 &&
     b.rectangularity >= .60 &&
     a.width >= 20 && a.width <= 28 && a.height >= .60*a.width && a.height <= .85*a.width &&
     gap >= a.width && gap <= 1.6*a.width && Math.abs(offset - 1.9*a.width) <= 3;
  }

  if (a.width < 15 || a.width > 19 || a.height < 10 || a.height > 13) return false;
  return b.width >= 8 && b.width < 16 && b.height >= 4 && b.height <= 5 &&
      b.rectangularity >= .90 && Math.abs(a.x - (b.x - b.width/2 + 31)) <= 3 &&
      b.y - a.y >= 22 && b.y - a.y <= 28;
 }
 // A slime jumping right in front of Kaeya puts its bar above
 // the usual field of view. He may still see it through his avatar.
 function barThroughKaeya(view, b) {
  const d = b.dither;
  return !!d && d.source === 'game-capture-start' && d.session === view.session &&
   d.frameId === view.frameId && Number.isInteger(d.capturedAt) &&
   d.capturedAt === view.hud.captureStamp?.capturedAt &&
   d.solid >= .99 && d.repeat >= 0 && d.repeat < .015 && d.opposite > .28 &&
   d.painted >= .14 && d.painted <= .27 && b.width >= 100 && b.height >= 8;
 }

 function targets(o){
  // Exact level OCR is deliberately unnecessary. Require a substantial,
  // rectangular enemy health segment in the central combat view instead.
  // Keep a smaller segment when we have also verified the marker above it.
  const ambush=o&&thirdCamp(o.map)&&ambushObjective(o.hud&&o.hud.objectives);
  return (o?.hud?.enemyBars || []).filter(b => {
   if (![b.x,b.y,b.width,b.height,b.rectangularity].every(Number.isFinite) ||
       b.x - b.width/2 < 0 || b.x + b.width/2 > 1920 || b.y < (ambush ? 30 : barThroughKaeya(o,b) ? 50 : 200) || b.y > (ambush ? 900 : 850) ||
       b.height < 3 || b.height > 20 || b.rectangularity > 1.05) return false;

   const central = b.x >= 350 && b.x <= 1600;
   // The archer by the pot sidesteps as he fires. Follow him
   // to the edge only if we have his nameplate or target arrow.
   return (central && b.rectangularity >= .8 && b.width >= 16 && b.width <= 300 && b.width/b.height >= 3.5) ||
     markedShortBar(o,b) || loneDendroTarget(o,b);
  });
 }
 // Explicit untracked field combat requires every measured bar to qualify.
 // At Thousand Winds, the hilichurls by the cooking pot can join
 // the ones on the hut steps. Kaeya can fight all five here.
 const hillClearing = { x: -1478.27, y: 2195.04 };
 function atHillCamp(p) {
  return p?.map === 'Teyvat' && Number.isFinite(p.x) && Number.isFinite(p.y) &&
    Math.hypot(p.x - hillClearing.x, p.y - hillClearing.y) <= 35;
 }

 // The leftmost red pixels only tell us how much HP remains.
 // Steer toward the enemy under the nameplate.
 // Search the low meadow where Kaeya lost the enemy among the
 // leaves, including the road where he first saw "Immune".
 function inDendroMeadow(p) {
  return p?.map === 'Teyvat' && Math.abs(p.x + 1176) <= 40 && Math.abs(p.y - 2053) <= 25;
 }

 // An enemy in the foliage, with just its left cap exposed.
 function barSizeInGrass(b) {
  return b.x >= 350 && b.x <= 1550 && b.y >= 380 && b.y <= 750 &&
    b.width >= 8 && b.width <= 40 && b.height >= 3 && b.height <= 6 &&
    b.width >= 2*b.height && b.rectangularity >= 0 && b.rectangularity <= 1.05;
 }

 function barInGrass(b) { return barSizeInGrass(b) && b.rectangularity >= .70; }

 function loneDendroTarget(o, b) {
  const scan = b?.dendro, stamp = o.hud.captureStamp;
  return scan && stamp?.source === 'game-capture-start' &&
    stamp.session === o.session && stamp.frameId === o.frameId &&
    scan.session === stamp.session && scan.frameId === stamp.frameId &&
    Number.isInteger(stamp.capturedAt) && scan.capturedAt === stamp.capturedAt &&
    scan.x === b.x - b.width/2 + 32 && scan.y === Math.round(b.y) - 42 &&
    barInGrass(b) && inDendroMeadow(o.map) && o.hud.enemyBars.length === 1;
 }

 function aimX(bar) {
  if (bar.dendro) return bar.dendro.x;
  if (bar.selection?.arrow) return bar.selection.arrow.x;
  if (bar.levelBadge) return bar.x - bar.width/2 + 32.5 * bar.levelBadge.scale;
  return bar.x;
 }

 function markedTargetTurn(bar) {
  const offset = aimX(bar) - 960;
  return Math.abs(offset) <= (bar.dendro ? 140 : 180) ? 0 : Math.max(-200,Math.min(200,Math.round(offset*.45)));
 }

 function bearing(view, bar) {
  return view.map.cameraAngle + Math.atan2(aimX(bar) - 960, 730) * 180 / Math.PI;
 }
 function angleDiff(a, b) {
  return ((a - b) % 360 + 540) % 360 - 180;
 }

 function enemyOnPath(view, bars) {
  // Approaching the hut, fight the enemy out in the clearing first.
  // Going straight to the steps leaves him free to cast from behind us.
  if (bars.length < 2 || !atHillCamp(view.map) ||
      bars.some(b => b.height >= 7 || b.y >= 620 || b.damageTrail)) return null;

  const dx = view.map.x - hillClearing.x, dy = view.map.y - hillClearing.y;
  if (Math.hypot(dx, dy) < 8) return null;
  const heading = Math.atan2(dy, dx) * 180 / Math.PI;
  const ahead = bars.filter(b => Math.abs(angleDiff(bearing(view, b), heading)) <= 15);
  return ahead.length === 1 ? ahead[0] : null;
 }

 // Keep the 4-second rotation deadline. BetterGI checks Q readiness
 // inside this opening rotation. Subsequent turns skip that check.
 // Kaeya knocked this archer to the far side of the cooking pot.
 // If he's still in normal-attack targeting range, let Amber finish
 // him there. The game aims for us, even as he sidesteps.

 // While Kaeya closes the distance by the tree, it can obscure
 // the camera even though nothing stands between the characters.
 // Take this shot while the archer is visible off to one side.
 function bowRangeByTorch(view) {
  // Range matters for normal attacks. At the end of a combo
  // Amber also steps back several units. She missed from the
  // road and his bar got farther away with each volley.
  // Walk up to the barrels at the foot of his hill.
  if (!nearTorchSlope(view?.map)) return false;
  const bars = view?.hud?.enemyBars;
  if (bars?.length !== 1 || view.hud.health?.max !== 4015 || !byTorchRoad(view.map)) return false;

  const b = bars[0];
  return b?.height >= 3 && b.height <= 7 && b.width >= 32 && b.width <= 104 &&
   b.rectangularity >= .8 && b.rectangularity <= 1.05 &&
   Math.hypot((b.x-960)/620, (b.y-500)/220) <= 1 && amberInSecondSlot(view);
 }

 // Amber's first damaging attack here was fired at
 // (-1316.2, 2092.1), within four units of the barrels. Bearings from the road
 // and the hill converged around (-1318.6, 2092.9).
 function nearTorchSlope(p) {
  return byTorchRoad(p) && Math.hypot(p.x+1318.6,p.y-2092.9) <= 7;
 }

 function amberInSecondSlot(view) {
  const rows = (view.ocr ?? []).filter(r => r.y >= 340 && r.y <= 380 && r.x > 1640);
  return rows.filter(r => r.text === 'Amber' && r.x >= 1683 && r.x <= 1700).length === 1 &&
    rows.filter(r => r.text === '2' && r.x >= 1840 && r.x <= 1880).length === 1;
 }

 // The level template must have matched above this very bar.
 function labeledTorchTarget(view, b) {
  const mark = b.nameplate || b.depletedRail;
  if (!mark || !mark.session || mark.session !== view.session ||
      !Number.isSafeInteger(view.frameId) || mark.frameId !== view.frameId ||
      fieldTime(view) !== mark.capturedAt || !Number.isFinite(mark.capturedAt) ||
      mark.source !== 'game-capture-start') return false;

  const {scale, left, top} = mark.level ?? {};
  const tip = mark.remainingRed ?? b;
  return [1,13/12,7/6,4/3,3/2].includes(scale) &&
   top === Math.round(b.y) - Math.round(30*scale) &&
   left === Math.floor(tip.x-tip.width/2) - Math.round(6*scale);
 }

 function canUseBow(view) {
  const [bar, another] = view?.hud?.enemyBars ?? [];
  if (!bar || another || view.hud.health?.max !== 4015) return false;
  if (byTorchRoad(view.map) && !nearTorchSlope(view.map)) return false;
  if (labeledTorchTarget(view,bar) && bowRangeByTorch(view)) return true;
  if (loneDendroTarget(view, bar)) {
   // With an empty Burst, let Kaeya approach and fight in melee.
   if (bar.dendro.fieryRainReady !== true || Math.abs(aimX(bar) - 960) > 140) return false;
  } else if (!(bar.selection || bar.levelBadge) || !markedShortBar(view, bar) ||
             Math.hypot((aimX(bar)-960)/620, (bar.y-500)/220) > 1) return false;

  return amberInSecondSlot(view);
 }

 function takeBowShot(view, used) {
  return !used && view?.hud?.amberFit === true && canUseBow(view);
 }

 const archerVolley = '安柏 attack(3); 凯亚 wait(0.16)';
 const fieryRain = '安柏 q; 凯亚 wait(0.16)';

 // Under the ledge, Fiery Rain and the switch back to Kaeya took 4259 ms.
 // Use the same time limit in the fight planner and the native executor.
 function rotationBudget(strategy) {
  if (strategy === archerVolley) return 6500;
  return strategy === fieryRain ? 5500 : 4000;
 }

 function fieldStrategy(view, index, bowShot = false) {
  // BetterGI recognizes the party and checks the active member
  // on both switches. Wait a beat at the end for the HUD to settle.
  if (bowShot && loneDendroTarget(view, view.hud.enemyBars[0]))
   return fieryRain;
  // Several normal shots before paying the cost of switching back.
  if (bowShot && byTorchRoad(view.map)) return archerVolley;
  if (bowShot) return '安柏 attack(1); 凯亚 wait(0.16)';

  const inReach = (b, centerY) => (b.height >= 7 || (b.height >= 6 && b.width >= 80)) &&
    Math.hypot((b.x - 960) / 360, (b.y - centerY) / 120) <= 1;

  // He also fights uphill at the cooking fire by the cliff.
  // From directly below them the guards are higher in view.
  const p = view.map;
  if (index !== 0) return strategy;
  if (atCookingFire(p) && view.hud.health?.max === 4015)
   return targets(view).some(b => inReach(b,510)) ? burstOpening : strategy;
  return inSurveyedCamp(p) && targets(view).some(b => inReach(b,610)) ? burstOpening : strategy;
 }
 // Frostgnaw can hit a guard who's a little off to the side.
 function skillInReach(b) {
  // Account for the empty part of an injured enemy's bar.
  const nearBadge = b.levelBadge?.scale === 4/3 || b.selection?.arrow?.width >= 22;
  return b.height >= 6 && (nearBadge || b.width >= 80) &&
    Math.hypot((aimX(b) - 960) / 425, (b.y - 550) / 180) <= 1;
 }

 // At the hut, a hilichurl charged while the others were still
 // near the top of the screen. Keep that group in the threat count,
 // but pick a target from the center where we know Kaeya can fight.
 function fieldPack(o) {
  const h = o?.hud, bars = h?.enemyBars;
  if (!Array.isArray(bars) || !Array.isArray(h.objectives) ||
      !h.objectives.every(t => typeof t === 'string' && !t.trim())) return false;
  const hut = h.health?.max === 4015 && atHillCamp(o.map);
  if (bars.length > (hut ? 5 : 3)) return false;

  const visible = targets(o);
  if (!visible.length) return false;
  if (visible.length === bars.length) return true;
  return hut && visible.some(skillInReach) &&
    bars.every(b => visible.includes(b) || canFrameGuard(b));
 }
 // The route's threat observation can only request a new independently measured engine capture.
 function worldEntry(o,request,now,original,towerCandidate,first){
  if(request.step!=='actTwoFieldCombat'||request.entryScene!=='world'||!Number.isInteger(request.expectedFrameId)||!o)return false;
  const exact=o.frameId===request.expectedFrameId+1;
  const reacquired=!exact&&first&&first.session===request.session&&first.frameId===request.expectedFrameId+1&&
   o.frameId>first.frameId&&o.frameId<=first.frameId+4&&o.hud.captureStamp.capturedAt>first.hud.captureStamp.capturedAt&&
   towerCandidate&&towerCandidate(o)&&first.map&&o.map&&Math.hypot(first.map.x-o.map.x,first.map.y-o.map.y)<=1.25;
  if(!exact&&!reacquired||!(encounter(o,now,request.session,original,false,true)||towerCandidate&&towerCandidate(o)))return false;
  return verifiedWorldEnemyScan(o,request,now);
 }

 function verifiedWorldEnemyScan(o,request,now,state='threat'){
  if (!verifiedFieldImage(o,request,now)) return false;
  const h=o.hud,stamp=h.captureStamp,scan=h.enemyBarObservation,d=h.enemyBarDiagnostic||{},bars=h.enemyBars;
  const candidates=d.fieldCandidates===undefined?bars:d.fieldCandidates;
  if(h.loading||h.unknownHud||h.lowHealth||d.overloaded||!Array.isArray(candidates)||candidates.length<bars.length||candidates.length>64||
     !scan||scan.version!==1||scan.kind!=='normal-ground-enemy-observation-v1'||scan.state!==state||scan.session!==o.session||
     scan.frameId!==o.frameId||scan.capturedAt!==stamp.capturedAt||scan.candidateCount!==candidates.length||scan.acceptedCount!==bars.length)return false;
  return true;
 }

 // Even if we cannot count the enemies in this scene, we can still
 // recognize Kaeya, his HP and his cape.
 function verifiedFieldImage(o,request,now) {
  const t = fieldTime(o);
  if (!(Number.isInteger(t) && t >= request.createdAt && t <= o.timestamp && now - t <= 2000)) return false;
  const ids=(o.ocr||[]).filter(r=>r.x>1600&&r.y>1020).map(r=>String(r.text||'').match(/[0-9]{9,10}/)).filter(Boolean);
  return ids.length===1&&ids[0][0]===request.expectedUid;
 }

 const eastRoadContact = {x: -1291, y: 2098};
 const eastRoadTorch = {x: -1313, y: 2096};

 // Kaeya walked through the shield bearer's clearing. Six views from
 // there also place a second enemy beside the torch. Allow the same
 // camera correction along the grass verge between them.
 function inEastRoadCamp(p) {
  if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
  const x = p.x - eastRoadContact.x, y = p.y - eastRoadContact.y;
  if (Math.hypot(x, y) <= 12) return true;
  const dx = eastRoadTorch.x - eastRoadContact.x;
  const dy = eastRoadTorch.y - eastRoadContact.y;
  const t = Math.max(0, Math.min(1, (x * dx + y * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - t * dx, y - t * dy) <= 6;
 }

 // Return a single enemy with the game's target arrow above its health bar.
 // The low bend survey is the first place we've measured this camera problem.
 function eastRoadTarget(o, request, now, original, requireHigh) {
  const h = o?.hud, p = o?.map;
  if (!inEastRoadCamp(p) ||
      !Number.isFinite(p.cameraAngle) || o.mapPositionInherited || o.fastSample ||
      !field(o, now, request.session, original, true) ||
      h.swimming || h.interact || h.aerialBossVisible ||
      !Array.isArray(h.objectives) || !h.objectives.every(t => typeof t === 'string' && !t.trim()) ||
      !Array.isArray(h.enemyBars) || h.enemyBars.length !== 1 || !verifiedWorldEnemyScan(o, request, now)) return null;

  const bar = h.enemyBars[0];
  if (!(bar.x >= 350 && bar.x <= 1600 && bar.y >= 58 && bar.y <= 850 &&
        bar.width >= 75 && bar.width <= 100 && bar.height >= 3 && bar.height <= 8 &&
        bar.rectangularity >= .9 && bar.rectangularity <= 1.05)) return null;
  if (!requireHigh) return fieldPack(o) ? bar : null;

  const selected = h.enemyBarDiagnostic?.selectedTarget, mark = selected?.bar, arrow = selected?.arrow;
  if (!mark || !arrow || bar.y >= 200 ||
      !['x', 'y', 'width', 'height', 'rectangularity'].every(k => mark[k] === bar[k])) return null;

  const gap = bar.y - bar.height / 2 - arrow.y;
  return arrow.width >= 22 && arrow.width <= 28 && arrow.height >= 14 && arrow.height <= 20 &&
    Math.abs(arrow.x - bar.x) <= 3.5 && gap >= 24 && gap <= 35 ? bar : null;
 }

 // A shield can block an attack while its health bar stays motionless. Until
 // the view is centered, don't infer that the player is in striking range.
 // Raising the camera is the only input permitted by this check.
 async function centerEastRoadTarget(first, request, api) {
  const end = request.createdAt + request.deadlineMs;
  if (request.step !== 'actTwoFieldCombat' || request.entryScene !== 'world' ||
      !Number.isInteger(request.expectedFrameId) || first?.frameId !== request.expectedFrameId + 1 ||
      !(api.now() + 2500 < end) || !eastRoadTarget(first, request, api.now(), api.original, true)) return null;

  const matches = (previous, view) => {
   const before = previous.hud.enemyBars[0], after = view.hud.enemyBars[0];
   return view.frameId === previous.frameId + 1 &&
     view.hud.captureStamp.capturedAt > previous.hud.captureStamp.capturedAt &&
     view.hud.health.max === previous.hud.health.max && view.hud.health.current === previous.hud.health.current &&
     Math.hypot(view.map.x - first.map.x, view.map.y - first.map.y) <= 1 &&
     Math.abs((view.map.cameraAngle - first.map.cameraAngle + 540) % 360 - 180) <= 4 &&
     Math.abs(after.width - before.width) <= 4 && Math.abs(after.x - before.x) <= 120;
  };

  api.checkStop();
  const before = await api.observe();
  if (!eastRoadTarget(before, request, api.now(), api.original, true) || !matches(first, before) ||
      Math.abs(before.hud.enemyBars[0].y - first.hud.enemyBars[0].y) > 100 || api.now() + 2000 >= end)
   throw Error('The enemy or the player moved while lining up the view');

  api.checkStop();
  await api.raiseCamera(before);
  api.checkStop();
  const after = await api.observe();
  if (!eastRoadTarget(after, request, api.now(), api.original, false) || !matches(before, after) ||
      after.hud.enemyBars[0].y < before.hud.enemyBars[0].y + 30 || api.now() + 1000 >= end)
   throw Error('Could not confirm the enemy after raising the camera');
  return after;
 }


 // Coming from the market, Kaeya can still be looking at the ground.
 // The caster's bar slid out of the combat view during his first step.
 // Use it to frame the group. Attacks still require ordinary targets.
 function canFrameGuard(b) {
  return b && [b.x,b.y,b.width,b.height,b.rectangularity].every(Number.isFinite) &&
    b.x >= 350 && b.x <= 1600 && b.y >= 58 && b.y < 260 && !b.depletedRail &&
    b.width >= 60 && b.width <= 80 && b.height >= 3 && b.height <= 8 &&
    b.rectangularity >= .94 && b.rectangularity <= 1.05;
 }

 // Kaeya knocked the archer up onto a rock. His nameplate is above
 // our usual combat view. Use the measured badge to look up at him.
 function highInView(o, b) {
  return canFrameGuard(b) || b?.levelBadge && b.y >= 126 && b.y < 260 && markedShortBar(o,b);
 }

 function highHutGuard(o) {
  if (!atHillCamp(o?.map) || o.hud?.health?.max !== 4015) return null;
  const bars = o.hud.enemyBars;
  if (!Array.isArray(bars) || bars.length > 5) return null;

  const high = bars.filter(b => highInView(o,b));
  if (!high.length) return null;
  const visible = targets(o);
  if (!bars.every(b => high.includes(b) || visible.includes(b))) return null;
  return high.reduce((a,b) => Math.abs(a.x - 960) < Math.abs(b.x - 960) ? a : b);
 }

 // Follow the same bar through a pitch change. Two plausible matches
 // leave the view ambiguous, even when both enemies are near the center.
 function matchAfterPitch(mark, scene, min, max) {
  const possible = scene.hud.enemyBars.filter(b =>
    Math.abs(b.x - mark.x) <= 130 && Math.abs(b.width - mark.width) <= 6 &&
    b.y >= mark.y + min && b.y <= mark.y + max);
  return possible.length === 1 ? possible[0] : null;
 }

 function hutFightView(o, request, api) {
  const now = api.now();
  const h = o?.hud;
  return !o?.fastSample && !o?.mapPositionInherited && atHillCamp(o?.map) &&
    field(o,now,request.session,api.original,true) &&
    h.health.max === 4015 && !h.swimming && !h.interact && !h.aerialBossVisible &&
    Array.isArray(h.objectives) && h.objectives.every(t => typeof t === 'string' && !t.trim()) &&
    Array.isArray(h.enemyBars) && verifiedWorldEnemyScan(o,request,now);
 }

 function byWindriseLedge(p) {
  return p?.map === 'Teyvat' && Math.hypot(p.x+1125.77, p.y-2048.77) <= 22;
 }

 // An intact bar may still be visible through Kaeya while the enemy
 // itself drops below the screen. Check before the camera swings into
 // his head on the first attack.
 function underTheCamera(view) {
  if (insideCharacter(view)) return true;
  const {enemyBars:bars, enemyBarDiagnostic:d} = view.hud;
  const hits = d?.fieldCandidates;
  if (!Array.isArray(hits) || bars.length > 1 || hits.length > bars.length + 1) return false;
  if (bars.length && (!barThroughKaeya(view,bars[0]) || bars[0].y < 700)) return false;
  if (hits.length === bars.length) return bars.length === 1;

  const mark = hits.find(hit => hit?.warning === 'enemy-below');
  return !!mark && Math.abs(mark.x-960) <= 96 && mark.y >= 920 && mark.y <= 940 &&
    mark.source === 'game-capture-start' && mark.session === view.session &&
    mark.frameId === view.frameId && mark.capturedAt === fieldTime(view);
 }

 // As Kaeya starts down the ledge, the slime can land at his feet
 // between seeing it and taking a swing. Look down once. If it jumps
 // back into the picture before then, use that view.

 function uphillAtHut(p) {
  return p?.map === 'Teyvat' && [p.x,p.y,p.cameraAngle].every(Number.isFinite) &&
   Math.hypot(p.x + 1498, p.y - 2176.75) <= 8 && Math.abs(angleDiff(p.cameraAngle,292)) <= 30;
 }

 // Scout with the camera only. At the last bend before the hut, a bar
 // 63 px wide split into three pieces as its owner passed through the
 // grass. By the boulder, only the last red square was still visible.
 function clippedByRidge(view) {
  if (!uphillAtHut(view?.map)) return false;
  const parts = view.hud?.enemyBarDiagnostic?.fieldCandidates;
  if (!Array.isArray(parts) || parts.length < 1 || parts.length > 4) return false;
  if (!parts.every(b => b && !b.warning &&
    [b.x,b.y,b.width,b.height,b.rectangularity].every(Number.isFinite) &&
    b.x >= 700 && b.x <= 1220 && b.y >= 300 && b.y < 480 &&
    b.width >= 2 && b.width <= 40 && b.height >= 3 && b.height <= 4 &&
    b.rectangularity >= .65 && b.rectangularity <= 1)) return false;

  if (parts.length === 1) return view.hud.enemyBars.length === 0;
  return parts.slice().sort((a,b) => a.x-b.x).every((b,i,row) => {
   if (i === 0) return true;
   const left = row[i-1];
   const gap = b.x - left.x - (left.width + b.width)/2;
   return gap > 0 && gap <= 8 && Math.abs(b.y - left.y) <= .5;
  });
 }

 function obstructionAt(p) {
  if (byWindriseLedge(p)) return underTheCamera;
  return uphillAtHut(p) ? clippedByRidge : null;
 }

 async function lookBelow(first, request, api) {
  if (request.step !== 'actTwoFieldCombat' || request.entryScene !== 'world' ||
      first?.frameId !== request.expectedFrameId + 1) return null;
  const obstruction = obstructionAt(first.map);
  if (!obstruction) return null;

  const view = await betterAngle(first,request,api,obstruction);
  if (view && !fieldPack(view)) throw Error('Still cannot see the enemy');
  return view;
 }

 function insideCharacter(o) {
  const cape = o.hud.cameraInsideCharacter;
  return cape?.session === o.session && cape.frameId === o.frameId &&
    cape.source === 'game-capture-start' && cape.capturedAt === fieldTime(o);
 }

 async function clearCamera(first,request,api) {
  const walk = request.mission === 'navigation' && request.objective === 'Explore for Adventure Rank' &&
    request.groundHandoff;
  const look = request.mission === 'questStep' && request.step === 'clearFieldCamera' &&
    first?.frameId === request.expectedFrameId + 1 && request.deadlineMs === 5000;
  if (look && uphillAtHut(first.map))
   return betterAngle(first,request,api,clippedByRidge);
  if (!byWindriseLedge(first?.map) || !(walk || look)) return null;
  return betterAngle(first,request,api,insideCharacter,true);
 }

 async function betterAngle(first,request,api,obstructed,cameraOnly=false) {
  const end = request.createdAt + request.deadlineMs;
  function stillHere(view, before, scanRequest=request) {
   const now = api.now(), h = view?.hud;
   return now + 2000 < end && field(view,now,request.session,api.original,true) &&
     h.health.max === 4015 && !h.swimming && !h.interact && !h.aerialBossVisible &&
     !h.loading && !h.unknownHud && !h.lowHealth && Array.isArray(h.objectives) && h.objectives.every(t => typeof t === 'string' && !t.trim()) &&
     Array.isArray(h.enemyBars) && !view.mapPositionInherited && !view.fastSample &&
     sameFieldPose(view,first) && (!before || view.frameId === before.frameId + 1 &&
       fieldTime(view) > fieldTime(before)) &&
     (cameraOnly ? verifiedFieldImage(view,scanRequest,now) :
       verifiedWorldEnemyScan(view,scanRequest,now,h.enemyBars.length ? 'threat' :
         h.enemyBarObservation?.candidateCount ? 'ambiguous' : 'clear'));
  }

  if (!stillHere(first) || !obstructed(first)) return null;
  api.checkStop();
  let next = first;
  // The sighting that prompted this request may still be fresh.
  // We can confirm it in the first live image and tilt right away.
  const last = first.frameId === request.expectedFrameId + 1 && api.acceptedView?.();
  if (!(last?.frameId === request.expectedFrameId && last.timestamp <= request.createdAt &&
      last.timestamp < fieldTime(first) &&
      stillHere(last,null,{...request,createdAt:api.now()-2000}) && obstructed(last))) {
   next = await api.observe();
   if (!stillHere(next,first)) throw Error('Lost Kaeya before he could look down');
   if (!obstructed(next)) return next;
  }
  api.checkStop();
  await api.lowerCamera(next,1100);
  const released = api.now();
  api.checkStop();
  const after = await api.observe();
  if (!stillHere(after,next) || fieldTime(after) < released || insideCharacter(after))
   throw Error('Kaeya still needs a clear view');
  return after;
 }

 async function frameHutGuards(first, request, api) {
  if (request.step !== 'actTwoFieldCombat' || request.entryScene !== 'world' ||
      first?.frameId !== request.expectedFrameId + 1) return null;

  const end = request.createdAt + request.deadlineMs;
  const mark = highHutGuard(first);
  if (!mark || !(api.now() + 2500 < end) || !hutFightView(first,request,api)) return null;

  // Don't pause to aim at a distant guard while one is charging us.
  if (targets(first).some(skillInReach)) return null;

  function stillHere(view, previous) {
   return hutFightView(view,request,api) && view.frameId === previous.frameId + 1 &&
     fieldTime(view) > fieldTime(previous) && sameFieldPose(view,first) &&
     // Under fire we can still raise the camera when the lone
     // archer's badge stays in view. hutFightView enforces the
     // same health limit as ordinary combat on every image.
     (view.hud.health.current === first.hud.health.current ||
      mark.levelBadge && view.hud.enemyBars.length === 1 &&
      markedShortBar(view,view.hud.enemyBars[0]));
  }

  api.checkStop();
  const second = await api.observe();
  if (!stillHere(second,first) || !highHutGuard(second))
   throw Error('The group changed before Kaeya could look up');

  const same = matchAfterPitch(mark,second,-75,75);
  if (!highInView(second,same) || api.now() + 2000 >= end)
   throw Error('Lost sight of the guard before looking up');

  api.checkStop();
  // With a 240-count pan, the nearby rocks moved about 70 px.
  // Bring his measured nameplate just above center in one pan.
  const pitch = same.levelBadge ? Math.round((430 - same.y) * 3.5) : 240;
  await api.raiseCamera(second, pitch);
  const released = api.now();
  api.checkStop();
  const next = await api.observe();
  if (!stillHere(next,second) || fieldTime(next) < released || !fieldPack(next) ||
      !matchAfterPitch(same,next,30,350) || api.now() + 1000 >= end)
   throw Error('Could not follow the guard into the combat view');
  return next;
 }

 // These two areas have recorded camera calibration at this zoom.
 // Estimate where Kaeya first expects to see the guard.
 // Further tracking is by his actual bar and badge.
 function bearingToRoadTorch(p) {
  if (p?.map !== 'Teyvat' || !inEastRoadCamp(p)) return null;
  const x = p.x - eastRoadTorch.x, y = p.y - eastRoadTorch.y;
  const distance = Math.hypot(x,y);
  return distance >= 10 && distance <= 25 ? Math.atan2(y,x)*180/Math.PI : null;
 }

 // The level-nine hilichurls on the narrow trail beyond the hut.
 function atCookingFire(p) {
  return p?.map === 'Teyvat' && Number.isFinite(p.x) && Number.isFinite(p.y) &&
    Math.hypot(p.x + 1521, p.y - 2216) <= 16;
 }
 function inSurveyedCamp(p) {
  return p?.map === 'Teyvat' && (inEastRoadCamp(p) || atHillCamp(p));
 }
 // Use the start of the actual game capture to measure progress.
 function fieldTime(o) {
  const s = o.hud.captureStamp;
  return s?.source === 'game-capture-start' && s.frameId === o.frameId &&
    s.session === o.session && Number.isFinite(s.capturedAt) ? s.capturedAt : NaN;
 }
 // Progress along the direction of the keys held during the step.
 function forwardProgress(before, view, strafe) {
  const direction = strafe === 'VK_A' ? -45 : strafe === 'VK_D' ? 45 : 0;
  const facing = (before.map.cameraAngle + direction) * Math.PI / 180;
  return -Math.cos(facing) * (view.map.x - before.map.x) -
    Math.sin(facing) * (view.map.y - before.map.y);
 }
 // Sprint through the caster's wind if an ordinary step left us hurt
 // without making headway. Keep both source frames in the combat log.
 function interruptedStride(before, view) {
  if (!atHillCamp(before.map) || !atHillCamp(view.map) || before.session !== view.session ||
      before.frameId + 1 !== view.frameId ||
      !Number.isInteger(view.hud.health?.current) || !Number.isInteger(before.hud.health?.current) ||
      view.hud.health.max !== before.hud.health.max || view.hud.health.current >= before.hud.health.current) return null;

  const elapsed = fieldTime(view) - fieldTime(before);
  const distance = Math.hypot(view.map.x - before.map.x, view.map.y - before.map.y);
  if (elapsed >= 400 && elapsed <= 1200 && distance <= 4 && forwardProgress(before, view) < .6)
   return {stepFrameId: before.frameId, hitFrameId: view.frameId, expires: fieldTime(view) + 2500};
  return null;
 }

 // At the hut, the enemy's health bar vanished during a short
 // approach. We could still see his level above exactly that spot.
 function walkedIntoCamp(before, view) {
  return atHillCamp(before.map) && atHillCamp(view.map) &&
   measuredStride(before, view, false) > .5 &&
   Math.abs((view.map.cameraAngle - before.map.cameraAngle + 540) % 360 - 180) <= 4 &&
   before.hud.health.max === view.hud.health.max && before.hud.health.current === view.hud.health.current;
 }

 // How far did Kaeya walk? Only associate targets across consecutive
 // captures with movement consistent with the command we sent.
 function measuredStride(before, view, turning, strafe) {
  const elapsed = fieldTime(view) - fieldTime(before);
  const walked = Math.hypot(view.map.x - before.map.x, view.map.y - before.map.y);
  if (view.session !== before.session || view.frameId !== before.frameId + 1 ||
      !(elapsed > 0 && elapsed <= 1200 && walked <= (turning ? .5 : 2.5))) return null;

  if (!turning && walked > .5) {
   // A 400 ms step here covered up to 2.2 map units. Only associate
   // targets over that distance when we actually moved forward.
   if (!(forwardProgress(before, view, strafe) >= .94 * walked)) return null;
  }
  return walked;
 }


 // A one-pixel change can swap which of two enemies has the tallest
 // bar. After turning or moving, look for the one we were approaching.
 function approachedEnemy(last, view, bars, nearest) {
  if (!last || !inSurveyedCamp(view.map)) return null;
  const before = last.view;
  if (!atHillCamp(view.map) && (!inSurveyedCamp(before.map) ||
      before.hud.enemyBars.length !== 1 || view.hud.enemyBars.length !== 1)) return null;

  const turning = last.dx !== 0;
  if (measuredStride(before, view, turning, last.strafe) === null) return null;


  // At this camera zoom, a target about 30 degrees to the side was
  // 420 pixels from center. Its bearing held to within two degrees
  // through the four recorded pans, even as the bar changed size.
  const yaw = angleDiff(view.map.cameraAngle, before.map.cameraAngle);
  if (turning ? !(yaw / last.dx >= .06 && yaw / last.dx <= .14) : !(Math.abs(yaw) <= 5)) return null;

  const aim = bearing(before, last.bar);
  let found = null;
  for (const bar of bars) {
   if (Math.abs(angleDiff(bearing(view, bar), aim)) > 6 ||
       Math.abs(bar.y - last.bar.y) > (turning ? 24 : 60)) continue;
   if (found) return null;
   found = bar;
  }
  // Give way to a much closer attacker.
  return found && (nearest.height < 8 || nearest.height <= found.height + 2) ? found : null;
 }
 // Taller rendered bars are the existing proximity cue; center breaks ties.
 // Red segment width is health, so it never decides approach priority.
 function fieldTarget(o,pack,guards){
  const bars=guards||targets(o);
  if(pack===true)bars.sort((a,b)=>b.height-a.height||Math.abs(a.x-960)-Math.abs(b.x-960)||b.y-a.y||a.x-b.x);
  return bars[0];
 }
 // Empty-bar recovery is stationary and requires the same measured field pose.
 function sameFieldPose(o,anchor){
  const a=anchor&&anchor.map,b=o&&o.map;
  return !!(a&&b&&a.map==='Teyvat'&&b.map===a.map&&[a.x,a.y,a.cameraAngle,b.x,b.y,b.cameraAngle].every(Number.isFinite)&&Math.hypot(a.x-b.x,a.y-b.y)<=.35&&Math.abs((a.cameraAngle-b.cameraAngle+540)%360-180)<=3);
 }
 function emptyField(o,now,session,original){
  const h=o&&o.hud;
  return !!(field(o,now,session,original,true)&&Array.isArray(h.enemyBars)&&h.enemyBars.length===0&&Array.isArray(h.objectives)&&h.objectives.every(t=>typeof t==='string'&&!t.trim()));
 }
 // A swing may leave the camera moving briefly even after native input returns.
 // A nearby club wielder permits a stationary recheck at that new view.
 function contactAfterSwing(api,first,now){
  if(!api.closeTargets||!api.eligible(now)||!Number.isFinite(api.encounterDeadline)||
     !first.map||!now.map||first.hud.health.max!==4015||now.hud.health.max!==4015)return null;
  const a=first.map,b=now.map,targets=api.closeTargets(now);
  return targets.length===1&&Math.hypot(a.x-b.x,a.y-b.y)<=.35&&
   Math.abs((a.cameraAngle-b.cameraAngle+540)%360-180)<=10?targets[0]:null;
 }
 // The request shares two passive captures across all approach/rotation phases.

 // Include the slope the shooter retreats up when injured.
 function byTorchRoad(p) {
  return p?.map === 'Teyvat' && Number.isFinite(p.x) && Number.isFinite(p.y) &&
   Math.hypot(p.x + 1305, p.y - 2109) <= 24;
 }

 // On the torch road the cliff showed up as two Chinese
 // characters in the objective crop. There was no text in
 // the full image. Give it the same keys-up relook as a
 // missing enemy. Never attack on that disputed image.
 function enemyByDisputedTracker(view, api) {
  const h = view?.hud;
  if (h?.objectiveChanged !== false || h.objectives?.length !== 1 ||
      typeof h.objectives[0] !== 'string' || !/^\p{Script=Han}{1,2}$/u.test(h.objectives[0].trim()) ||
      !(atHillCamp(view.map) || byTorchRoad(view.map)) || !view.ocr?.length || h.enemyBars?.length !== 1 ||
      !Number.isFinite(fieldTime(view)) || !api.fieldReady?.(view)) return null;

  return blankTrackerInFullImage(view.ocr) ? targets(view)[0] : null;
 }

 // Check the same area as the objective crop in bgi.js.
 function blankTrackerInFullImage(rows) {
  return Array.isArray(rows) && rows.length > 0 && rows.every(r =>
   Number.isFinite(r?.x) && Number.isFinite(r.y) && r.height > 0 && Number.isFinite(r.height) &&
   (r.x >= 700 || r.y >= 315 || r.y + r.height < 230));
 }

 async function reacquireFieldTarget(current,api,afterSwing=false){
  if(!api.pack||!api.reacquisition)return current;
  // At the fence a warning can appear just before the last club wielder
  // enters the frame. Give him time to come into view with all keys up.
  const fence=api.guardsAtFence?.(current);
  const warning=fence?.warning;
  if(!warning && api.eligible(current)) return current;
  const disputed = !warning && enemyByDisputedTracker(current, api);
  if(!warning && !disputed && !api.emptyField(current)) return current;
  const anchor=current,failed='Stationary field reacquisition changed source, pose or deadline';
  let pending=null;
  while(api.reacquisition.remaining>0){
   api.checkStop();
   if(api.now()+150>=api.deadline){
    if(warning||pending||disputed)throw Error('No time to confirm the nearby melee target');
    return current;
   }
   const before=current,startedAt=api.now();api.reacquisition.remaining--;
   await api.sleep(150);api.checkStop();current=await api.observe();
   api.reacquisition.frames.push({beforeFrameId:before.frameId,afterFrameId:current&&current.frameId,startedAt,finishedAt:api.now()});
   api.checkStop();
   if(api.now()>=api.deadline||!current||current.session!==anchor.session||
      !Number.isInteger(current.frameId)||current.frameId<=before.frameId||
      !Number.isFinite(current.timestamp)||current.timestamp<=before.timestamp)throw Error(failed);
   const nowAtFence=api.guardsAtFence?.(current);
   // Don't resume until we can still account for every attacker.
   if(warning&&(!nowAtFence||nowAtFence.attackers<fence.attackers||
      !sameFieldPose(current,anchor)||!api.eligible(current)||
      !(current.hud.captureStamp.capturedAt>before.hud.captureStamp.capturedAt)||
      !(current.hud.captureStamp.capturedAt>=startedAt)))throw Error(failed);
   if (disputed) {
    const [enemy] = targets(current);
    const h = current.hud;
    if (!enemy || h.enemyBars.length !== 1 || nowAtFence?.warning || !api.eligible(current) ||
        !api.fieldReady(current) || current.frameId !== before.frameId + 1 ||
        !(fieldTime(current) > fieldTime(before) && fieldTime(current) >= startedAt) ||
        h.objectiveChanged !== false || !Array.isArray(h.objectives) || h.objectives.length !== 0 ||
        !blankTrackerInFullImage(current.ocr) || !sameFieldPose(current,anchor) ||
        h.health.max !== anchor.hud.health.max || h.health.current !== anchor.hud.health.current ||
        Math.abs(angleDiff(bearing(anchor,disputed),bearing(current,enemy))) > 4 ||
        Math.abs(enemy.y - disputed.y) > 16 || Math.abs(enemy.width - disputed.width) > 20)
     throw Error('Could not confirm the same enemy and a blank quest tracker');
    api.reacquisition.frames[api.reacquisition.frames.length-1].confirmedBlankTracker = true;
    return current;
   }
   const melee=afterSwing&&contactAfterSwing(api,anchor,current);
   if(pending){
    if(!melee||!sameFieldPose(current,before)||Math.hypot(melee.x-pending.x,melee.y-pending.y)>38||
       Math.abs(melee.width-pending.width)>6)throw Error('No stable melee target after the camera settled');
    api.reacquisition.frames[api.reacquisition.frames.length-1].confirmedAfterSwing=true;
   }else if(!sameFieldPose(current,anchor)){
    if(!melee||api.reacquisition.remaining<1)throw Error(failed);
    pending=melee;
    continue;
   }
   if(!nowAtFence?.warning&&(api.eligible(current)||!api.emptyField(current)))return current;
  }
  if(api.guardsAtFence?.(current)?.warning)throw Error('A guard is still out of view at the tower');
  return current;
 }
 // Retain newly visible, independently located reward text without a kill claim.
 function rewardFeedback(before,after){
  const rows=o=>(o&&o.ocr||[]).filter(r=>/Character EXP|Mora/.test(r.text)&&r.x<650&&r.y>300&&r.y<850);
  const prior=new Set(rows(before).map(r=>r.text));
  return rows(after).filter(r=>!prior.has(r.text)).map(r=>({...r}));
 }
 // Legacy callers use three rotations. Route callers may stay in combat within their original request clock.
 async function fieldSequence(initial,api){
  const started=api.now(),timed=Number.isFinite(api.encounterDeadline);
  const deadline=timed?Math.min(started+35000,api.encounterDeadline):started+15000,turns=[];
  const limit=timed?6:3;
  let current=initial,reason='rotation_limit',error=null,towerResult=null,guardHandoff=null;
  const scope={...api,pack:true,deadline,origin:initial.map,approachBudget:{turns:0,steps:0},reacquisition:{remaining:2,frames:[]},
   checkStop(){api.checkStop();if(api.now()>=deadline)throw new Error('Field sequence deadline reached');}};
  try{
   while(turns.length<limit){
    const index=turns.length;
    scope.checkStop();current=await reacquireFieldTarget(current,scope,turns.length>0);
    if(!api.eligible(current)){reason='encounter_or_health_guard';break;}
    if(deadline-api.now()<4500){reason='native_drain_headroom';break;}
    let close=api.closeTargets?api.closeTargets(current):[];
    if(!close.length){
     current=await approachFieldTarget(current,scope,index === 0);
     close=api.closeTargets?api.closeTargets(current):[];
    }
    scope.checkStop();
    if(!api.eligible(current)){reason='encounter_or_health_guard';break;}
    if(deadline-api.now()<4500){reason='native_drain_headroom';break;}
    if(!close.length&&api.towerCandidate&&api.towerCandidate(current)){
     // After melee, keep the archer in view. The volley gets its own numbered
     // attack and fresh EXP check. With less time, keep the separate encounter.
     if(turns.length && (!api.shootAfterMelee || deadline-api.now()<20000)){
      reason='tower_ready_after_melee';break;
     }
     // Reuse this encounter's approach budget and leave time for a confirmed volley.
     const followLabel=(before,missing,bar,canFollow,observe,verifyTarget)=>followEnemyLabel(before,missing,bar,{
      ...scope,observe,verifyTarget,deadline:deadline-7000,emptyField:o=>api.emptyField(o)&&canFollow(o)
     });
     const ranged=await api.runTower(current,index,deadline,followLabel);
     turns.push(...ranged.turns);current=ranged.current;
     // If the guards arrive before Amber shoots, Kaeya can still
     // take this turn. He may need to close the distance first.
     const joined=ranged.result.guardJoined;
     if(joined&&!guardHandoff&&!ranged.result.error&&ranged.result.restored&&!ranged.turns.length&&
      (api.closeTargets?.(current).length||api.guardsAtFence?.(current))){
      guardHandoff=joined;
      continue;
     }
     towerResult=ranged.result;error=towerResult.error||null;reason=error||'Gate tower shot: '+towerResult.assessment;break;
    }
    let closeWitness;
    if(close.length&&api.needsRepeat&&api.needsRepeat(close)){
     const first=current,started=api.now();
     await api.sleep(120);current=await api.observe();scope.checkStop();
     if(!api.eligible(current)||current.hud.captureStamp.capturedAt<started){reason='encounter_or_health_guard';break;}
     close=api.repeatedMelee(first,current);
     if(!close.length){reason='Near ground target did not repeat';break;}
     if(deadline-api.now()<4500){reason='native_drain_headroom';break;}
     closeWitness=first.frameId;
    }
    const bowShot = timed && takeBowShot(current, scope.approachBudget.bowUsed);
    if (bowShot && deadline - api.now() < rotationBudget(fieldStrategy(current,index,true)) + 500) {
     reason = 'native_drain_headroom';
     break;
    }
    const before=current,turn={actionId:api.actionId(index),beforeFrameId:before.frameId,beforeHealth:before.hud.health,beforeBars:close.length?close:targets(before),startedAt:api.now(),nativeAttempted:true,nativeReturned:false};turns.push(turn);
    if(closeWitness!==undefined)turn.closeWitnessFrameId=closeWitness;
    if (bowShot) scope.approachBudget.bowUsed = true;
    try{Object.assign(turn,await api.run(before,index,false,bowShot));}catch(e){turn.error=String(e&&e.message||e);throw e;}finally{turn.finishedAt=api.now();}
    if (!bowShot && atHillCamp(before.map)) scope.approachBudget.frostgnawReadyAt = turn.finishedAt + 6000;
    await api.sleep(150);current=await api.observe();
    if(!current||current.session!==before.session||!Number.isInteger(current.frameId)||current.frameId<=before.frameId)throw new Error('Field rotation needs a new observation');
    turn.afterFrameId=current.frameId;turn.afterHealth=current.hud&&current.hud.health;turn.afterBars=targets(current);
    turn.visibleRewardRows=api.fieldReady(current)?rewardFeedback(before,current):[];
    turn.assessment=assessProgress(before,current);

    // Keep shooting a retreating archer if it worked. One more
    // volley, on the same limits and only if Kaeya took no damage.
    // The next iteration checks range, target, HP and time as usual.
    if (bowShot && !scope.approachBudget.secondVolley && byTorchRoad(before.map) &&
        current.session === before.session && fieldTime(current) > fieldTime(before) &&
        sameFieldPose(before,current) && current.hud?.health?.current === before.hud.health.current &&
        ['bar_reduced','post_hit_damage_trail'].includes(turn.assessment.evidence)) {
     scope.approachBudget.bowUsed = false;
     scope.approachBudget.secondVolley = true;
    }
    // A returned rotation remains evidence even if this next guard or STOP fails.
    scope.checkStop();
    if(!api.fieldReady(current)){reason='encounter_or_health_guard';break;}
   }
  }catch(e){error=String(e&&e.message||e);reason=error;}
  return {current,turns,reason,error,towerResult,guardHandoff,startedAt:started,finishedAt:api.now(),deadline,reacquisition:scope.reacquisition,approachBudget:scope.approachBudget,
   nativeReturned:turns.length>0&&turns.every(t=>t.nativeReturned===true)};
 }
 // Convert the one exact level label in a scaled local crop back to game coordinates.
 function localLevel(rows,left,top,expected){
  const found=[];
  for(const r of rows){
   const match=/^lv\s*\.\s*([1-9][0-9]{0,2})$/i.exec(String(r.text).trim());
   if(!match||expected!==undefined&&Number(match[1])!==expected)continue;
   if(![r.x,r.y,r.width,r.height].every(Number.isFinite)||r.width<40||r.width>260||r.height<14||r.height>95)continue;
   found.push({level:Number(match[1]),x:left+(r.x+r.width/2)/3,y:top+(r.y+r.height/2)/3});
  }
  return found.length===1?found[0]:null;
 }
 // An idle enemy can hide its red bar while leaving its world level visible. Use that
 // label for bounded approach only. The native attack still needs a fresh accepted bar.
 async function followEnemyLabel(before,current,bar,api){
  // Return no projection if the two captures are too far apart to track the same label.
  function projectedX(prior,current,mark){
   const yaw=(current.map.cameraAngle-prior.map.cameraAngle+540)%360-180;
   if(!Number.isFinite(yaw)||Math.abs(yaw)>35||Math.hypot(current.map.x-prior.map.x,current.map.y-prior.map.y)>4||
      Math.hypot(current.map.x-api.origin.x,current.map.y-api.origin.y)>12)return null;
   // A positive camera yaw shifts the world left. Center a local OCR crop on that projection.
   return mark.x-yaw*19;
  }
  const budget=api.approachBudget;
  let mark=api.levelAt(before,bar.x,bar.y-20),prior=before;
  for(let poll=0;mark&&poll<4;poll++){
   api.checkStop();
   if(api.eligible(current)||!api.emptyField(current)||api.now()+650>=api.deadline)break;
   const x=projectedX(prior,current,mark);
   if(x===null)break;
   mark=api.levelAt(current,x,mark.y,mark.level);
   if(!mark||!api.emptyField(current)||api.now()+650>=api.deadline)break;
   const offset=mark.x-960;
   if(Math.abs(offset)>180){
    if(budget.turns>=4)break;
    await api.turn(Math.max(-200,Math.min(200,Math.round(offset*.45))),current);budget.turns++;
   }else{
    if(budget.steps>=4)break;
    await api.forward(current);budget.steps++;
   }
   prior=current;await api.sleep(200);current=await api.observe();
   if(!current||current.session!==before.session||!Number.isInteger(current.frameId)||current.frameId<=prior.frameId)
    throw new Error('Tracked level approach needs a new field capture');
   if(api.verifyTarget&&api.towerCandidate(current)){
    const x=projectedX(prior,current,mark);
    if(x===null||!api.verifyTarget(current,x,mark.y))
     throw new Error('Tower bar did not follow the tracked level');
   }
  }
  return current;
 }
 // Face the measured field target and approach in short steps. Rendered bar height and screen
 // position set the walking budget; the remaining red width measures health, never range.
 // The usual aiming gain barely pans across a nearby moving enemy in a
 // steep overhead view. At the east bend the last two turns moved the bar
 // about one screen pixel per three mouse counts. Use one count per pixel
 // for these close targets, keeping the usual deadband and maximum turn.
 function eastRoadMeleeTurn(view, bar, dx) {
  if (dx && bar.width >= 75 && bar.width <= 100 && bar.height >= 5 && bar.height <= 8 &&
      view.hud.enemyBars.length === 1 && view.map.map === 'Teyvat' &&
      inEastRoadCamp(view.map))
   return Math.max(-200, Math.min(200, Math.round(bar.x - 960)));
  return dx;
 }

 // Only wait at the end of an approach when the enemy is visibly
 // close and another frame could resolve melee range.
 function almostWithinReach(view, bar) {
  return inEastRoadCamp(view.map) && view.hud?.enemyBars?.length === 1 &&
    bar.height === 7 && bar.width >= 90 && bar.y >= 430;
 }

 // Recheck that same bar with the camera and character still in place.
 // The approach loop checks eligibility and range on the new frame.
 function sameTargetAfterStep(before, after, bar) {
  const now = after?.hud?.captureStamp?.capturedAt;
  const next = after?.hud?.enemyBars?.[0];
  if (!next || !after.map || after.hud.enemyBars.length !== 1) return false;
  return after.session === before.session && Number.isInteger(after.frameId) &&
    after.frameId > before.frameId && now > before.hud.captureStamp?.capturedAt &&
    Math.hypot(after.map.x - before.map.x, after.map.y - before.map.y) <= 1 &&
    Math.abs((after.map.cameraAngle - before.map.cameraAngle + 540) % 360 - 180) <= 3 &&
    Math.hypot(next.x - bar.x, next.y - bar.y) <= 25 && Math.abs(next.width - bar.width) <= 12;
 }

 // Two close archers can need different camera turns for the same
 // screen offset. Measure how far this enemy moved across the image
 // in response to the previous turn. Use it only for the next pan.
 function adjustFromLastTurn(last, view, bar, dx) {
  if (!last?.dx || !dx) return dx;
  const before = last.view;
  if (before.hud?.enemyBars?.length !== 1 || view.hud?.enemyBars?.length !== 1 ||
      before.map.map !== 'Teyvat' || view.map.map !== 'Teyvat' ||
      view.frameId !== before.frameId + 1 || view.session !== before.session) return dx;

  // Walking, a second enemy, or a change in the bar would confound
  // the measurement even if this is still a valid combat scene.
  const first = before.hud.captureStamp, second = view.hud.captureStamp;
  const captured = (stamp, frame) => stamp?.session === frame.session && stamp?.frameId === frame.frameId &&
    stamp?.source === 'game-capture-start' && Number.isFinite(stamp?.capturedAt);
  if (!captured(first, before) || !captured(second, view)) return dx;
  const elapsed = second.capturedAt - first.capturedAt;
  const walked = Math.hypot(view.map.x - before.map.x, view.map.y - before.map.y);
  if (!(elapsed > 0 && elapsed < 1000 && walked <= .35 &&
        Math.abs(bar.y - last.bar.y) <= 20 && bar.width >= 60 &&
        Math.abs(bar.width - last.bar.width) <= 8)) return dx;

  const yaw = (view.map.cameraAngle - before.map.cameraAngle + 540) % 360 - 180;
  const shifted = last.bar.x - bar.x;
  const degreesPerCount = yaw / last.dx, pixelsPerDegree = shifted / yaw;
  const error = bar.x - 960;
  if (!(Math.abs(yaw) >= 5 && degreesPerCount >= .07 && degreesPerCount <= .13 &&
        pixelsPerDegree >= 7 && pixelsPerDegree <= 16 &&
        Math.abs(error) < Math.abs(last.bar.x - 960) && Math.sign(error) === Math.sign(last.dx) &&
        Math.sign(error) === Math.sign(dx))) return dx;

  const counts = Math.round(error * last.dx / shifted);
  const pan = Math.max(-200, Math.min(200, counts));
  return Math.abs(pan) > Math.abs(dx) ? pan : dx;
 }


 // The second pan toward the archer hid both characters
 // behind a tree. Undo that pan once, using up one of the
 // remaining turns. Movement and attacks still require
 // the enemy in the ensuing image.
 function lostAfterPan(before, after, budget, api, dx) {
  if (!dx || !api.pack || !budget || budget.panUndone || !(budget.turns < 4) ||
      !(api.now() + 1000 < api.deadline) ||
      !byTorchRoad(before?.map) || !byTorchRoad(after?.map) ||
      before.hud.enemyBars.length !== 1 || !api.emptyField?.(after) ||
      before.hud.health.max !== 4015 || after.hud.health.max !== 4015 ||
      before.hud.health.current !== after.hud.health.current ||
      after.mapPositionInherited || after.fastSample ||
      after.hud.enemyBarDiagnostic?.overloaded || after.hud.unknownHud || after.hud.objectiveChanged !== false) return false;

  const yaw = angleDiff(after.map.cameraAngle, before.map.cameraAngle);
  return measuredStride(before,after,true) !== null &&
   Math.abs(yaw) >= 4 && yaw/dx >= .06 && yaw/dx <= .14;
 }

 async function restoreArcher(before,blocked,bar,api,dx) {
  api.approachBudget.panUndone = true;
  api.approachBudget.turns++;
  api.checkStop();
  await api.turn(-dx,blocked,true);
  const turnedAt = api.now();

  await api.sleep(200);
  const restored = await api.observe();
  api.checkStop();
  if (!api.eligible(restored) || !(api.now() < api.deadline) ||
      !(fieldTime(restored) >= turnedAt) || !sameFieldPose(restored,before) ||
      measuredStride(blocked,restored,true) === null ||
      restored.hud.health.current !== before.hud.health.current ||
      restored.hud.enemyBars.length !== 1)
   throw Error('Lost the view of the archer');
  const [seen] = restored.hud.enemyBars;
  if (!(Math.abs(angleDiff(bearing(restored,seen),bearing(before,bar))) <= 8 &&
        Math.abs(seen.y-bar.y) <= 28))
   throw Error('Could not confirm the same archer');
  return restored;
 }
 async function approachFieldTarget(initial,api,firstApproach=false){
  let canSettle = true;
  let lastMove = null, hit = null;
  let current=initial,turns=api.approachBudget?api.approachBudget.turns:0,steps=api.approachBudget?api.approachBudget.steps:0;
  const started=api.now(),origin=api.origin||initial.map;
  const routeApproach=api.pack&&Number.isFinite(api.encounterDeadline);
  const approachMs=routeApproach?14000:8500;
  if(api.pack)api={...api,deadline:Math.min(api.deadline||Infinity,started+approachMs)};
  for(;;){
   api.checkStop();
   if(api.pack)current=await reacquireFieldTarget(current,api);
   if(!api.eligible(current))throw new Error('Field target or grounded health changed during approach');
   if(Math.hypot(current.map.x-origin.x,current.map.y-origin.y)>(routeApproach?22:12))throw new Error('Field combat approach exceeded its travel budget');
   if (routeApproach && takeBowShot(current, api.approachBudget?.bowUsed)) return current;
   // A club wielder can move into melee range while the camera turns toward the platform.
   if(api.closeTargets&&api.closeTargets(current).length)return current;
   if(api.towerCandidate&&api.towerCandidate(current))return current;
   const bars = api.guardsAtFence?.(current)?.guards || targets(current);
   const nearest = fieldTarget(current, api.pack, bars);
   const previous = lastMove;
   const tracked = routeApproach && approachedEnemy(previous, current, bars, nearest);
   // If a long stride broke tracking, choose again from the current view.
   // A nearer guard can charge between steps. Take the available
   // hit before following the previous target to the platform.
   const charging = routeApproach && atHillCamp(current.map) &&
    api.now() >= (api.approachBudget?.frostgnawReadyAt ?? 0) && bars.find(skillInReach);
   const bar = charging || tracked ||
    (firstApproach && routeApproach && api.pack && enemyOnPath(current, bars)) ||
    nearest;
   // The general camera helper returns zero (walk straight)
   // for bars under 16 pixels wide. This target is confirmed.
   const marked = routeApproach &&
    ((bar.selection || bar.levelBadge) && markedShortBar(current,bar) || loneDendroTarget(current,bar));
   let dx = marked ? markedTargetTurn(bar) : api.cameraDelta([bar]);
   if (routeApproach) {
    dx = adjustFromLastTurn(lastMove, current, bar, eastRoadMeleeTurn(current, bar, dx));
    if (lastMove?.dx === 0 && !api.approachBudget?.dashUsed)
     hit = interruptedStride(lastMove.view, current) || hit;
    lastMove = {view: current, bar, dx};
   }
   // In the Temple capture a centered four-pixel bar at y=498 was within Kaeya's lunge;
   // the four-step approach ended at y=418 in a later capture and both swings missed.
   // Through the caster's tornado, only 17 pixels of his bar were
   // visible at y=503. He was still several strides away. At this
   // camp the melee kills had bars 7–10 pixels high.
   const minHeight = atHillCamp(current.map) ? 7 : 4;
   const inReach=(api.pack&&bar.damageTrail)||bar.height>=8||bar.y>=620||
    (routeApproach&&bar.y>=490&&bar.height>=minHeight);
   if(dx===0&&(inReach||!routeApproach&&steps>=4))return current;
   // Turning to center the charging slime pushed the camera into
   // Kaeya's head. At this size it was already right beside him.
   if (routeApproach && bar.height >= 10 && bar.width >= 125 &&
       bar.y >= 570 && bar.y <= 800 && Math.abs(bar.x-960) <= 555 &&
       byWindriseLedge(current.map)) return current;
   // He can swing at an enemy beside him even while the camera is
   // turning. Require a substantial nearby bar at his height.
   if (api.pack && atHillCamp(current.map) && bar.height >= 8 &&
       Math.hypot((bar.x - 960) / 360, (bar.y - 610) / 120) <= 1) return current;
   // Try Frostgnaw before the archer can retreat any farther to
   // the side. Limit this wider reach to one attempt per cooldown
   // during this exchange. Check damage as for every other rotation.
   if (routeApproach && atHillCamp(current.map) && skillInReach(bar) &&
       api.now() >= (api.approachBudget?.frostgnawReadyAt ?? 0)) return current;
   // Facing this guard put his bar behind Kaeya's back. The
   // controller then turned left toward a second guard it could
   // still see. Walk toward him beside Kaeya's shoulder instead.
   let strafe;
   // On this slope, centering the shooter can put the
   // camera behind a tree. Keep him in view beside Kaeya.
   if (routeApproach && api.canStrafe && dx && !inReach &&
       current.hud.enemyBars.length === 1 && current.hud.health?.max === 4015 &&
       inEastRoadCamp(current.map) && byTorchRoad(current.map) &&
       bar.y >= 280 && bar.y < 500) {
    const angle = Math.atan2(aimX(bar) - 960,730) * 180 / Math.PI;
    if (Math.abs(angle) <= 45 && angle * dx > 0) {
     // After undoing a blocked pan, favor a diagonal step
     // to pass the trunk. Otherwise take the shortest path.
     dx = 0;
     if (Math.abs(angle) >= 22.5 || api.approachBudget?.panUndone)
      strafe = angle < 0 ? 'VK_A' : 'VK_D';
     lastMove = {view: current, bar, dx, strafe};
    }
   } else if (routeApproach && api.canStrafe && dx && !inReach && atHillCamp(current.map) &&
       current.hud.health?.max === 4015 && (marked || bar.width >= 45 && bar.width <= 90) &&
       bar.y >= 350 && bar.y < 620) {
    const angle = bearing(current, bar) - current.map.cameraAngle;
    if (Math.abs(angle) >= 22.5 && Math.abs(angle) <= 45 && angle * dx > 0) {
     dx = 0;
     strafe = angle < 0 ? 'VK_A' : 'VK_D';
     lastMove = {view: current, bar, dx, strafe};
    }
   }
   if (routeApproach && dx === 0 && steps >= 8) {
    if (!canSettle || steps !== 8 || !almostWithinReach(current, bar))
     throw new Error('Field target stayed outside measured attack range');
    canSettle = false;
    // At the torch the archer's bar grew from seven pixels high to
    // eight in 228 ms after Kaeya stopped walking.
    const stopped = await api.observe();
    if (!sameTargetAfterStep(current, stopped, bar))
     throw new Error('Lost sight of the nearby enemy after the last step');
    current = stopped;
    continue;
   }
   if(api.now()-started>=approachMs)throw new Error('Field combat approach time expired');
   if(api.pack&&api.now()+600>=api.deadline)throw new Error('Field combat approach lacks input headroom');
   if(dx!==0){
    if(turns>=4)throw new Error('Field combat target stayed outside the central view');
    await api.turn(dx,current);turns++;if(api.approachBudget)api.approachBudget.turns=turns;
   }else{
    let sprint = null;
    if (inSurveyedCamp(current.map) && api.approachBudget && !api.approachBudget.dashUsed &&
        Math.abs(bar.x - 960) <= 180) {
     if (hit && api.now() < hit.expires) {
      sprint = {...hit, reason:'dodge'};
     } else if (tracked && previous.dx === 0 && bar.height <= 6 &&
         (!strafe || atHillCamp(current.map)) && Math.abs(bar.x - 960) <= 110 &&
         forwardProgress(previous.view, current) >= 1.5 &&
         Math.hypot(current.map.x-origin.x, current.map.y-origin.y) <= 14) {
      // Two views of the same distant enemy and room for a longer
      // stride. Close the gap before the archer can retreat.
      sprint = {reason:'approach', stepFrameId:previous.view.frameId, expires:fieldTime(current)+1000};
     }
    }
    if (sprint) api.approachBudget.dashUsed = true;
    await api.forward(current, sprint, strafe);
    hit = null;
    steps++;if(api.approachBudget)api.approachBudget.steps=steps;
   }
   await api.sleep(200);
   const next=await api.observe();
   if(!next||next.session!==initial.session||!Number.isInteger(next.frameId)||next.frameId<=current.frameId)
    throw new Error('Field combat approach needs a new observation');
   if (lostAfterPan(current,next,api.approachBudget,api,dx)) {
    current = await restoreArcher(current,next,bar,api,dx);
    turns = api.approachBudget.turns;
    lastMove = null;
    continue;
   }
   if (api.pack && api.levelAt && api.approachBudget && api.origin && api.emptyField(next) &&
       (dx !== 0 || walkedIntoCamp(current, next))) {
    current=await followEnemyLabel(current,next,bar,api);
    turns=api.approachBudget.turns;steps=api.approachBudget.steps;
   }else current=next;
  }
 }
 function thirdCamp(m){return !!m&&Math.hypot(m.x+1220,m.y-2315)<=35;}
 function cyrusArea(m){return !!m&&(Math.hypot(m.x+1125,m.y-2230)<=50||Math.hypot(m.x+1415,m.y-2395)<=40||thirdCamp(m));}
 function encounter(o,now,session,original,group,pack){
  if(!field(o,now,session,original,!group))return false;
  const n=targets(o).length,h=o.hud;
  if(!group)return pack===true?fieldPack(o):n===1;
  const ambush=thirdCamp(o.map)&&ambushObjective(h.objectives);
  const maxTargets=thirdCamp(o.map)&&((h.objectives||[]).includes('(2/3)')||ambush)?5:3;
  return h.health.current>=h.health.max*0.9&&n>=1&&n<=maxTargets&&(h.enemyBars||[]).length<=maxTargets&&cyrusArea(o.map)&&(ambush||(h.objectives||[]).some(t=>/^\([0-2]\/3\)$/.test(t))&&(h.objectives||[]).some(t=>String(t).replace(/[^A-Za-z]/g,'')==='Questareareached'));
 }
 function finish(o,w,receipt,p,r,now,original){
  const v=receipt&&receipt.details&&receipt.details.result;
  return !!(p&&p.reviewed===true&&!p.usedAt&&p.session===r.session&&p.frameId===r.expectedFrameId&&now>=p.createdAt&&now-p.createdAt<=120000&&receipt.id===p.priorId&&receipt.session===r.session&&receipt.frameId===p.frameId&&receipt.status==='stopped'&&v&&v.nativeGroup===true&&v.nativeReturned===true&&v.pauseVerified===true&&v.beforeBars&&v.beforeBars.length>0&&v.afterBars&&v.afterBars.length===0&&w&&w.frameId===v.afterFrameId&&w.session===r.session&&now>=w.timestamp&&now-w.timestamp<=600000&&original(w)&&field(o,now,r.session,original)&&o.hud.health.current>=o.hud.health.max*.9&&w.map&&Math.hypot(o.map.x-w.map.x,o.map.y-w.map.y)<=6&&cyrusArea(o.map)&&(o.hud.objectives||[]).some(t=>/^\([0-2]\/3\)$/.test(t)));
 }
 async function chunk(native,checkStop,options){
  const {now,sleep}=options,timeoutMs=options.timeoutMs||4000;
  checkStop();
  const cts=native.createCancellation();
  let done=false,fight,monitor,cancelled=false,sampled=false;
  const cancel=()=>{if(!cancelled){cancelled=true;cts.Cancel();}};
  try{
   // The native executor can synchronously occupy the JS engine. Arm its .NET
   // timer as well, so a character-switch retry cannot starve the JS monitor.
   if(native.armDeadline)native.armDeadline(cts,timeoutMs);
   else if(typeof cts.CancelAfter==='function')cts.CancelAfter(timeoutMs);
   const start=now();
   fight=Promise.resolve().then(()=>{checkStop();return native.run(options.strategy||strategy,cts.Token);});
   monitor=(async()=>{while(!done){await sleep(50);if(done)return;checkStop();if(now()-start>=timeoutMs)throw new Error('Native rotation cooperative deadline reached');if(options.sample&&!sampled&&now()-start>=(options.sampleAfterMs||900)){sampled=true;await options.sample();}}})();
   await Promise.race([fight,monitor]);
   done=true;
   // A sample already in flight must finish (and may reject) even if native
   // combat returned first. Do not swallow a late sampled-health failure.
   await monitor;
   if(cts.IsCancellationRequested===true)throw new Error('Native rotation cooperative deadline reached');
   checkStop();
   return {nativeReturned:true,nativeMs:now()-start,damageConfirmed:false,defeatConfirmed:false};
  }finally{
   done=true;
   try{cancel();}finally{
    try{if(fight)await fight.catch(()=>{});if(monitor)await monitor.catch(()=>{});}
    finally{try{native.release();}finally{cts.Dispose();}}
   }
  }
 }
 function assessProgress(before,after){
  const count=o=>{const t=(o.hud.objectives||[]).find(t=>/^\([0-3]\/3\)$/.test(t));return t?Number(t[1]):-1;};
  if(count(after)>count(before))return {status:'quest_progress',evidence:'quest_increment'};
  const rewards=o=>(o.ocr||[]).filter(r=>/Character EXP|Mora/.test(r.text)&&r.x<650&&r.y>300&&r.y<850).map(r=>r.text).join('|');
  if(rewards(after)&&rewards(after)!==rewards(before))return {status:'reward_progress',evidence:'new_reward'};
  const a=targets(before),b=targets(after);
  const unknown=reason=>({status:'target_association_unknown',reason,evidence:null});
  if(b.some(bar=>bar.damageTrail))return {status:'visible_enemy_damage',evidence:'post_hit_damage_trail'};
  if(a.some(bar=>bar.damageTrail))return unknown('A gold damage trail cannot establish prior red health width');
  if(a.concat(b).some(bar=>bar.depletedRail))return unknown('A depleted target rail measures the track, not the red health fill');
  if ((atHillCamp(before.map) || atHillCamp(after.map)) &&
      (a.length !== before.hud.enemyBars?.length || b.length !== after.hud.enemyBars?.length))
   return unknown('Some enemies are outside the melee view');
  if(a.length!==1||b.length!==1)return unknown('Target count changed or is ambiguous');
  const am=before.map,bm=after.map;
  if(!am||!bm||am.map!==bm.map||![am.x,am.y,am.cameraAngle,bm.x,bm.y,bm.cameraAngle].every(Number.isFinite)||Math.hypot(am.x-bm.x,am.y-bm.y)>1||Math.abs((am.cameraAngle-bm.cameraAngle+540)%360-180)>3)return unknown('Camera or player position changed');
  // Compare the stable left edge rather than the shrinking segment centre.
  if(Math.abs(a[0].x-a[0].width/2-b[0].x+b[0].width/2)>12||Math.abs(a[0].y-b[0].y)>12||Math.abs(a[0].height-b[0].height)>1)return unknown('Target geometry is not associated');
  if (a[0].partialFill || b[0].partialFill || a[0].levelBadge || b[0].levelBadge) return unknown('Only part of the bar was measured');
  if(b[0].width/b[0].height<a[0].width/a[0].height*.85)return {status:'comparable_bar_reduction',evidence:'bar_reduced'};
  return {status:'no_visible_bar_reduction',evidence:null,reason:'Comparable bar has no measured reduction; this does not prove zero damage'};
 }
 function progress(before,after){return assessProgress(before,after).evidence;}
 async function sequence(initial,api){
  let current=initial;const started=api.now(),turns=[];
  for(let i=0;i<4;i++){
   if(api.now()-started>=15000)return {current,turns,reason:'sequence_deadline'};
   if(!api.eligible(current))return {current,turns,reason:'encounter_or_health_guard'};
   const before=current,result=await api.run(current,i);await api.sleep(150);current=await api.observe();
   const assessment=assessProgress(before,current),evidence=assessment.evidence;turns.push({beforeFrameId:before.frameId,afterFrameId:current.frameId,beforeHealth:before.hud.health,afterHealth:current.hud.health,evidence,assessment,...result});
   if(evidence==='quest_increment')return {current,turns,reason:evidence};
   if(!api.eligible(current))return {current,turns,reason:'encounter_or_health_guard'};
   if(!evidence)return {current,turns,reason:assessment.status};
  }
  return {current,turns,reason:'chunk_limit'};
 }
 function leyLineProfile(p){
  if(p.shieldProbe===true){if(p.shieldReviewed!==true||p.nativeAvatar!=='Kaeya'||p.enemyLevel!==13)throw new Error('Reviewed Kaeya shield probe required');return {strategy:'English Whopperflower Shield Probe',seconds:2,deadlineMs:3000,sampleAfterMs:750,minimumHealth:.85};}
  return {strategy:p.nativeAvatar==='Lumina'?'English Ley Line Anemo':'English Ley Line Defense',seconds:6,deadlineMs:8000,sampleAfterMs:2500,minimumHealth:.5};
 }
 root.ActTwoNativeCombat={inDendroMeadow,barSizeInGrass,bowRangeByTorch,canUseBow,rewardFeedback,localLevel,leyLineProfile,strategy,fieldStrategy,groupStrategy,ambushStrategy,entrySettled,worldEntry,frameHutGuards,lookBelow,clearCamera,atHillCamp,bearingToRoadTorch,inSurveyedCamp,inEastRoadCamp,centerEastRoadTarget,pauseSeed,targetingParam,deadlineProbe,field,targets,fieldTarget,sameFieldPose,emptyField,reacquireFieldTarget,fieldSequence,rotationBudget,approachFieldTarget,forwardProgress,encounter,finish,chunk,assessProgress,progress,sequence};
 if(typeof module!=='undefined'&&module.exports)module.exports=root.ActTwoNativeCombat;
})(typeof globalThis!=='undefined'?globalThis:this);
