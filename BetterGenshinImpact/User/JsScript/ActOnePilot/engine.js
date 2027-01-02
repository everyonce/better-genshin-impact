var ActOnePilot = (function () {
    // Advertise the same walk limit that we enforce on each request.
    const continuousWalkLimitMs = 65000;
    var keys = ['VK_J', 'VK_ESCAPE', 'VK_F', 'VK_SPACE', 'VK_M', 'VK_F1'];
    function combatObjective(value) { return ['Defeat the nearby hilichurls','Clear out the nearby hilichurl camp'].indexOf(value)>=0; }
    function integer(n, lo, hi) { return typeof n === 'number' && Number.isInteger(n) && n >= lo && n <= hi; }
    // Opening the handbook is limited to a fresh, healthy ground scene without visible enemy bars.
    function handbookOpenReady(o, now, session) {
        var h=o&&o.hud, hp=h&&h.health;
        return !!(o&&o.session===session&&Number.isFinite(o.timestamp)&&Number.isFinite(now)&&
            now>=o.timestamp&&now-o.timestamp<=1000&&o.map!==null&&h&&h.world===true&&
            h.groundControls===true&&h.journal===false&&h.bigMap===false&&h.choice===false&&
            h.dialogueReady===false&&h.climbing===false&&h.auto===false&&h.lowHealth===false&&
            Array.isArray(h.enemyBars)&&h.enemyBars.length===0&&hp&&
            Number.isFinite(hp.current)&&Number.isFinite(hp.max)&&hp.max>0&&
            hp.current<=hp.max&&hp.current/hp.max>=0.6);
    }
    function wolfContinueSeed(o,now) {
        var h=o&&o.hud,rows=o&&o.ocr||[];
        if(!o||!Number.isFinite(o.timestamp)||!Number.isFinite(now)||now<o.timestamp||now-o.timestamp>1000||o.map!==null||!h||h.world!==false||
           h.auto!==false||h.dialogueReady||h.choice||h.climbing||h.loading||h.unknownHud||h.objectiveChanged) return false;
        var continues=rows.filter(function(r){return r&&String(r.text||'').trim()==='Continue Challenge'&&r.x>750&&r.x<1000&&r.y>380&&r.y<460;}),
            leaves=rows.filter(function(r){return r&&String(r.text||'').trim()==='Leave Domain?'&&r.x>750&&r.x<1000&&r.y>620&&r.y<700;});
        return continues.length===1&&leaves.length===1;
    }
    // The on-foot patrol finishes the tower approach at this spot.
    function towerDestination(p) {
        return !!p && p.map==='Teyvat' && Number.isFinite(p.x) && Number.isFinite(p.y) &&
            Math.hypot(p.x+1178.748,p.y-2208.9365)<=.1 &&
            Object.keys(p).every(k=>['x','y','map'].includes(k));
    }
    // A walk can hand control directly to combat at the hut above the road.
    function hillCampDestination(p) {
        return p?.map === 'Teyvat' && p.x === -1478.27 && p.y === 2195.04 &&
            Object.keys(p).length === 3;
    }

    function validate(r, session, frame, seen, now) {
        if (!r || typeof r !== 'object' || Array.isArray(r)) return 'Request must be an object';
        if (typeof r.id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(r.id)) return 'Invalid id';
        if (seen[r.id]) return 'Duplicate id';
        if (r.session !== session) return 'Wrong session';
        if (r.expectedFrameId !== frame) return 'Stale frame';
        if (!integer(r.createdAt, now - 30000, now)) return 'Expired or future request';
        if (typeof r.mission !== 'string' || ['observe', 'stop', 'keyPress', 'look', 'navigation', 'dialogue', 'combat', 'recover', 'questStep'].indexOf(r.mission) < 0) return 'Unknown mission';
        var allowed = ['id', 'session', 'expectedFrameId', 'createdAt', 'mission'];
        // This explicit recovery scope cannot silently become a general recovery request.
        if (Object.prototype.hasOwnProperty.call(r, 'statuePanelOnly')) {
            if (r.mission !== 'recover' || r.statuePanelOnly !== true) return 'statuePanelOnly requires true on recover';
            allowed.push('statuePanelOnly');
        }
        if (r.mission === 'keyPress') { allowed.push('key'); if (keys.indexOf(r.key) < 0) return 'Key is not allowed'; }
        if (r.mission === 'look') { allowed.push('dx'); if (!integer(r.dx, -250, 250) || r.dx === 0) return 'Invalid look delta'; }
        if (r.mission === 'questStep') {
            allowed.push('step');
            if (typeof r.step !== 'string' || !/^[a-z][A-Za-z0-9]{0,39}$/.test(r.step)) return 'Invalid quest step';
            // Catalogue coordinates and enemy names belong only to their explicit bounded commands.
            if (r.step === 'handbookCatalogueSelect') {
                allowed.push('x', 'y');
                if (!integer(r.x, 421, 939) || !integer(r.y, 266, 869)) return 'Invalid catalogue icon coordinates';
            }
            if (r.step === 'handbookCatalogueTrack') {
                allowed.push('enemyName');
                if (typeof r.enemyName !== 'string' || !/^[A-Za-z][A-Za-z0-9 '():-]{1,95}$/.test(r.enemyName) ||
                    r.enemyName !== r.enemyName.trim() || / {2}/.test(r.enemyName)) return 'Invalid catalogue enemy name';
            }
            if (Object.prototype.hasOwnProperty.call(r,'lookAmount')) {
                if (['wolfLookRight','wolfLookLeft','wolfLookDown','wolfLookUp'].indexOf(r.step)<0) return 'lookAmount is allowed only for Wolf look steps';
                allowed.push('lookAmount');
                if (!integer(r.lookAmount,16,250)) return 'Invalid lookAmount';
            }
        }
        if (r.mission === 'questStep' && r.step === 'receiveStarfellBlessing') {
            if (typeof r.expectedUid !== 'string' || !/^[0-9]{9,10}$/.test(r.expectedUid))
                return 'Statue visit requires the expected account';
            allowed.push('expectedUid');
        }
        if (r.mission === 'questStep' && r.step === 'clearFieldCamera') {
            if (r.expectedUid !== '693306810' || r.deadlineMs !== 5000) return 'Invalid field camera request';
            allowed.push('expectedUid','deadlineMs');
        }
        if(r.mission==='questStep'&&r.step==='actTwoFaceFieldEnemy'){
            if(r.expectedUid!=='693306810')return 'Invalid first-contact field account';
            allowed.push('expectedUid');
        }
        if (r.mission === 'questStep' &&
            (r.step === 'actTwoFaceFieldEnemy' || r.step === 'actTwoFaceRemainingEnemy')) {
            if (r.deadlineMs !== undefined) {
                if (r.approachShooter !== true || r.deadlineMs !== 9000)
                    return 'Invalid pursuit time';
                allowed.push('deadlineMs');
            }
            // Only an incoming attack can justify following the shooter.
            if (r.approachShooter !== undefined) {
                if (r.lookAt !== undefined || r.approachShooter !== true)
                    return 'Expected a search for the shooter';
                allowed.push('approachShooter');
            }
            if (r.lookAt !== undefined) {
                if (!hillCampDestination(r.lookAt)) return 'Expected the surveyed hill waypoint';
                allowed.push('lookAt');
            }
        }
        if(r.mission==='questStep'&&r.step==='actTwoFaceRemainingEnemy'){
            if(!/^mission-[0-9a-f]{32}$/.test(r.combatRequestId)||!integer(r.rewardFrameId,1,r.expectedFrameId-1))return 'Invalid prior combat reward';
            allowed.push('combatRequestId','rewardFrameId');
        }
        // A route may spend its remaining encounter time in the field before parking.
        if (r.mission === 'questStep' && r.step === 'actTwoFieldCombat' && r.deadlineMs !== undefined) {
            if (!integer(r.deadlineMs, 6000, 35000)) return 'Invalid field combat deadline';
            allowed.push('deadlineMs');
        }
        // Only a timed field encounter can request a handoff from an observed world scene.
        if (r.entryScene !== undefined) {
            if (r.mission !== 'questStep' || r.step !== 'actTwoFieldCombat' || r.entryScene !== 'world' ||
                !integer(r.deadlineMs, 6000, 35000) || typeof r.expectedUid !== 'string' || !/^[0-9]{9,10}$/.test(r.expectedUid))
                return 'Invalid direct field combat entry';
            allowed.push('entryScene', 'expectedUid');
            // This fight doesn't move the route cursor. It can leave Kaeya
            // in the world if there's still a walk to the tower waypoint.
            if (r.resumeAfterTower !== undefined) {
                if (r.resumeAfterTower!==true || r.talkTo!==undefined || r.fightOnContact!==undefined ||
                    r.expectedFrameId<1 || r.groundHandoff!=='world' || r.deadlineMs<31000 ||
                    r.objective!=='Explore for Adventure Rank' || !Array.isArray(r.waypoints) ||
                    r.waypoints.length!==1 || !towerDestination(r.waypoints[0]))
                    return 'Continuous field combat requires a walk to the tower afterward';
                allowed.push('resumeAfterTower','groundHandoff','waypoints','objective');
            }
        }
        var namedRelook = r.mission === 'questStep' && r.step === 'namedWaypointRelook';
        var gridRelook = r.mission === 'questStep' && r.step === 'explorationWaypointRelook';
        if (gridRelook) {
            if (r.objective !== 'Explore for Adventure Rank' || !integer(r.deadlineMs,1000,5000) || typeof r.expectedUid !== 'string' ||
                !/^[0-9]{9,10}$/.test(r.expectedUid)) return 'Invalid exploration waypoint relook';
            allowed.push('objective', 'expectedUid', 'deadlineMs');
            var looks=['lowerReturnView','lookTowardGuildExit','lookAcrossGuildStreet','lookTowardTowerRoad'].filter(k=>r[k]!==undefined);
            if(looks.length>1)return 'Only one camera view may be requested';
            if(looks.length===1){
                var option=looks[0];
                if(r[option]!==true)
                    return option==='lowerReturnView'?'Invalid return camera option':
                        option==='lookTowardTowerRoad'?'Invalid tower road camera option':'Invalid Guild exit camera option';
                allowed.push(option);
            }
        }
        if (namedRelook || gridRelook) {
            var target = Array.isArray(r.waypoints) && r.waypoints.length === 1 && r.waypoints[0];
            if (!target || target.map !== 'Teyvat' || !Number.isFinite(target.x) || !Number.isFinite(target.y) ||
                Object.keys(target).some(function(k){return ['x','y','map'].indexOf(k)<0;})) return 'Invalid named relook waypoint';
            allowed.push('waypoints');
        }
        var counterLook = gridRelook && r.talkTo === 'Katheryne';
        if (namedRelook || counterLook || (r.mission === 'dialogue' || r.mission === 'navigation') && r.talkTo !== undefined) {
            allowed.push('talkTo', 'expectedUid');
            if (r.mission === 'dialogue') allowed.push('deadlineMs');
            if (typeof r.talkTo !== 'string' || !/^[A-Za-z][A-Za-z '.-]{0,47}$/.test(r.talkTo) || r.talkTo !== r.talkTo.trim() ||
                typeof r.expectedUid !== 'string' || !/^[0-9]{9,10}$/.test(r.expectedUid) ||
                (r.mission === 'dialogue' && !integer(r.deadlineMs, 1000, 60000))) return 'Invalid named NPC request';
        }
        if (r.resumeGuildLine !== undefined) {
            if (r.mission !== 'dialogue' || r.talkTo !== 'Katheryne' || !['greeting','farewell'].includes(r.resumeGuildLine) || r.resumeMenuOnly !== undefined)
                return 'Guild line resume requires a conversation with Katheryne';
            allowed.push('resumeGuildLine');
        }
        if (r.resumeMenuOnly !== undefined) {
            if (r.mission !== 'dialogue' || typeof r.talkTo !== 'string' || r.resumeMenuOnly !== true)
                return 'Menu-only resume requires a named dialogue';
            allowed.push('resumeMenuOnly');
        }
        if (r.mission === 'combat') {
            allowed.push('objective','deadlineMs');
            if (!combatObjective(r.objective) && r.objective !== 'Stormterror aerial encounter') return 'Unsupported combat objective';
            if (!integer(r.deadlineMs,1000,60000)) return 'Invalid combat deadline';
        }
        if (r.mission === 'navigation') {
            allowed.push('waypoints', 'deadlineMs', 'objective');
            if (r.groundHandoff !== undefined) {
                if (!['world','park'].includes(r.groundHandoff) || r.requireMeasuredGround!==true ||
                    r.objective!=='Explore for Adventure Rank' || r.talkTo!==undefined && (r.talkTo!=='Katheryne' || r.groundHandoff!=='world') ||
                    typeof r.expectedUid!=='string' ||
                    !/^[0-9]{9,10}$/.test(r.expectedUid) || !Array.isArray(r.waypoints) || r.waypoints.length>4 ||
                    !integer(r.deadlineMs,1000,continuousWalkLimitMs)) return 'Invalid continuous ground navigation';
                allowed.push('groundHandoff','expectedUid');
                if (r.fightOnContact !== undefined) {
                    if (r.fightOnContact!==true || r.talkTo!==undefined)
                        return 'Combat on contact requires a continuous walk without an NPC destination';
                    const destination = r.waypoints[r.waypoints.length-1];
                    const tower = towerDestination(destination);
                    if (!tower && !hillCampDestination(destination))
                        return 'Combat on contact requires the watchtower or the hill camp as the destination';
                    allowed.push('fightOnContact');
                    if(r.resumeAfterTower!==undefined){
                        if(!tower||r.resumeAfterTower!==true||r.groundHandoff!=='world')
                            return 'Can only resume walking on a continuous tower approach';
                        allowed.push('resumeAfterTower');
                    }
                }
            }
            if (r.requireMeasuredGround !== undefined) {
                if (r.requireMeasuredGround !== true || r.objective !== 'Explore for Adventure Rank')
                    return 'Measured ground is available only for explicit exploration';
                allowed.push('requireMeasuredGround');
            }
            if (r.collectLoot !== undefined) {
                if (r.collectLoot !== true || r.talkTo !== undefined ||
                    r.requireMeasuredGround !== true || typeof r.expectedUid !== 'string' ||
                    !/^[0-9]{9,10}$/.test(r.expectedUid)) return 'Expected an exploration walk for this account';
                allowed.push('collectLoot','expectedUid');
                if (r.burnThorns !== undefined) {
                    if (r.burnThorns !== true) return 'Expected an instruction to burn thorns';
                    allowed.push('burnThorns');
                }
            }
            if (typeof r.objective !== 'string' || !r.objective.trim() || r.objective.length > 160) return 'Expected objective required';
            if (!Array.isArray(r.waypoints) || r.waypoints.length < 1 || r.waypoints.length > 10) return 'Invalid waypoints';
            if (!integer(r.deadlineMs, 1000, 90000)) return 'Invalid navigation deadline';
            for (var i = 0; i < r.waypoints.length; i++) {
                var p = r.waypoints[i];
                if (!p || typeof p !== 'object' || !Number.isFinite(p.x) || !Number.isFinite(p.y) || p.map !== 'Teyvat' || Object.keys(p).some(function (k) { return ['x', 'y', 'map'].indexOf(k) < 0; })) return 'Invalid waypoint';
            }
        }
        if (Object.keys(r).some(function (k) { return allowed.indexOf(k) < 0; })) return 'Unknown request field';
        return null;
    }
    // A UI-only listener cannot be repurposed for travel, combat or recovery.
    function inventoryUiRequestAllowed(request) {
        return !!(request&&(request.mission==='observe'||request.mission==='stop'||
            request.mission==='questStep'&&['worldInventory','worldInventoryClose'].indexOf(request.step)>=0));
    }
    function create(api, options) {
        var inventoryUiOnly=options.inventoryUiOnlyV1===true;
        function requireUiMode() {
            if(inventoryUiOnly&&(typeof api.inventoryUiOnlyV1!=='function'||api.inventoryUiOnlyV1()!==true))
                throw new Error('Inventory UI-only adapter mode changed');
        }
        var session = options.session, enabled = options.enableInput === true, frame = 0, lastObservedFrame = 0, lastObservedAt = null, seen = Object.create(null), seenOrder = [], stopped = false, busy = false, reports = [], milestones = Object.create(null), activeRequestId = null;
        // The listener has no elapsed-time or idle shutdown. Only an explicit
        // stop or the host cancellation ends it; each input mission stays bounded.
        var published=null; // Tied to this runner's frame counter across adapter refreshes.
        var previousScene=null;
        // Main refreshes the adapter per request. Retain only this mode's completed
        // publication privately so refresh cannot discard or fabricate the B before-frame.
        var inventoryUiLastObservation=null;
        function state() { return {state:stopped?'stopped':busy?'running':'idle',frameId:frame,activeRequestId:activeRequestId}; }
        function pulse(force) { if(typeof api.heartbeat==='function')api.heartbeat(state(),force===true); }
        function report(req, state, details) {
            if(state==='failed' && frame>0 && typeof api.pinObservation==='function') {
                try { api.pinObservation(session,frame); }
                catch(error) {
                    // A failed catalogue evidence pin must not leave its consumed request marked started.
                    if(!req || req.mission!=='questStep' ||
                        ['handbookCatalogueScroll','handbookCatalogueSelect','handbookCatalogueTrack'].indexOf(req.step)<0) throw error;
                    details=Object.assign({},details,{capturePinError:String(error && error.message || error)});
                }
            }
            var row = { session: session, id: req && req.id || null, mission: req && req.mission || null, status: state, timestamp: api.now(), frameId: frame, details: details || null };
            if(typeof api.append==='function')api.append('reports/'+session+'.jsonl',JSON.stringify(row)+'\n');
            reports.push(row);if(reports.length>200)reports.shift();
            var step=details&&details.result&&details.result.step;
            if(state==='completed'&&['falconStart','falconPartyStart','falconResume','falconFireAim','falconPause','wolfStart','wolfPartyStart','wolfResume','lionStart','lionPartyStart','lionResume'].indexOf(step)>=0)milestones[step]=row;
            var snapshot=Object.keys(milestones).map(function(k){return milestones[k];}).filter(function(r){return reports.indexOf(r)<0;}).concat(reports);
            api.write('reports/' + session + '.json', JSON.stringify(snapshot, null, 2));
            // Safety wrappers can reject a request before process() sees it.
            // Persist that terminal result too, but only for a path-safe ID
            // belonging to this session, and never replace an existing receipt.
            var receiptId=req&&typeof req.id==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(req.id),
                scoped=req&&req.session===session&&receiptId,
                alreadySeen=scoped&&(!!seen[req.id]||(typeof api.wasSeen==='function'&&api.wasSeen(session,req.id)));
            if(state==='rejected'&&scoped&&!alreadySeen) {
                seen[req.id]=true;seenOrder.push(req.id);if(seenOrder.length>4096)delete seen[seenOrder.shift()];
                api.write('receipts/'+session+'/'+req.id+'.json',JSON.stringify(row));
            } else if(state!=='rejected'&&scoped&&seen[req.id])api.write('receipts/'+session+'/'+req.id+'.json',JSON.stringify(row));
            api.write('receipt.json', JSON.stringify(row, null, 2));pulse();return row;
        }
        async function observe(afterWalk) {
            requireUiMode();
            var data = await api.observe(session, frame + 1, published, afterWalk); frame++;
            lastObservedFrame=frame;lastObservedAt=Number(data.timestamp);
            var snapshot = { session: session, frameId: frame, timestamp: data.timestamp, screenshotPath: data.screenshotPath, ocr: data.ocr || [], map: data.map || null, hud: data.hud || null, timings: data.timings || {} };
            if(inventoryUiOnly) {
                requireUiMode();
                if(data.map!==null||!data.uiObservation||data.uiObservation.version!==1||
                   data.uiObservation.kind!=='inventory-ui-only-v1'||data.uiObservation.mapOmitted!==true||
                   data.uiObservation.orientationOmitted!==true)throw new Error('Inventory UI observation provenance changed');
                snapshot.uiObservation=data.uiObservation;
            }
            var immutable = JSON.parse(JSON.stringify(snapshot));
            var serialized=JSON.stringify(immutable, null, 2);
            if(serialized.length>32768) throw new Error('Observation metadata exceeds the 128 KiB UTF-8 storage reserve');
            api.write('observations/' + session + '/frame-' + String(frame).padStart(4, '0') + '.json', serialized);
            api.write('observation.json', serialized);
            var h=immutable.hud||{},scene=JSON.stringify([h.world,h.journal,h.bigMap,h.dialogueReady,h.choice,h.loading,
                immutable.ocr.filter(function(r){return r&&r.x>=60&&r.x<700&&r.y>=230&&r.y<270;}).map(function(r){return String(r.text);})]);
            if(scene!==previousScene && typeof api.pinObservation==='function') {
                if(frame>1)api.pinObservation(session,frame-1);
                api.pinObservation(session,frame);
            }
            previousScene=scene;
            pulse();
            if(inventoryUiOnly)inventoryUiLastObservation=JSON.parse(serialized);
            published=immutable;
            return immutable;
        }
        async function process(req, missionFactory, seedObservation) {
            if (busy) return 'busy';
            if (stopped) return 'stopped';
            var reason = validate(req, session, frame, seen, api.now());
            if(!reason&&inventoryUiOnly&&!inventoryUiRequestAllowed(req))reason='Inventory UI-only mode rejects unrelated commands';
            if(!reason&&seedObservation!==undefined) {
                var seededHealth=seedObservation&&seedObservation.hud&&seedObservation.hud.health;
                var continueSeed=req&&req.mission==='questStep'&&req.step==='wolfContinue';
                if(!req||req.mission!=='questStep'||typeof req.step!=='string'||req.step.indexOf('wolf')!==0||
                   !seedObservation||seedObservation.session!==session||seedObservation.frameId!==frame||req.expectedFrameId!==frame||
                   !Number.isFinite(seedObservation.timestamp)||api.now()<seedObservation.timestamp||api.now()-seedObservation.timestamp>1000||
                   (continueSeed?!wolfContinueSeed(seedObservation,api.now()):!seededHealth||!Number.isFinite(seededHealth.current)||
                     !Number.isFinite(seededHealth.max)||seededHealth.max<=0||seededHealth.current<=0||seededHealth.current>seededHealth.max))
                    reason='Invalid or stale seeded Wolf observation';
            }
            if(!reason&&typeof api.wasSeen==='function'&&api.wasSeen(session,req.id))reason='Duplicate id';
            if (reason) { report(req, 'rejected', { reason: reason }); return 'rejected'; }
            seen[req.id] = true;seenOrder.push(req.id);if(seenOrder.length>4096)delete seen[seenOrder.shift()];
            busy = true;activeRequestId=req.id;var inputStarted = 0, routeResult = null, verifyReceiptImage = null, missionStarted = api.now();
            var towerPolicy=null;
            try {
                pulse(true);
                if(inventoryUiOnly)api.beginMission(req,inventoryUiLastObservation&&JSON.parse(JSON.stringify(inventoryUiLastObservation)));
                else api.beginMission(req);
                if(seedObservation!==undefined) {
                    if(typeof api.seedObservation!=='function') throw new Error('Adapter cannot bind a seeded Wolf observation');
                    api.seedObservation(seedObservation);
                }
                report(req, 'started');
                if (req.mission === 'stop') { stopped = true; }
                else if (req.mission === 'keyPress') {
                    if (!enabled) throw new Error('Input is disabled');
                    var before = await observe();
                    var h = before.hud;
                    var handbookClose = req.key === 'VK_ESCAPE' && typeof api.handbookCloseReady === 'function' &&
                        api.handbookCloseReady(before) === true;
                    var permitted = (req.key === 'VK_ESCAPE' && (h.journal || h.bigMap || handbookClose)) ||
                        ((req.key === 'VK_J' || req.key === 'VK_M') && h.world) ||
                        (req.key === 'VK_F1' && handbookOpenReady(before, api.now(), session)) ||
                        (req.key === 'VK_SPACE' && h.dialogueReady) || (req.key === 'VK_F' && h.world && h.interact);
                    if (!permitted) throw new Error('Key not valid in the recognized screen');
                    api.requireInputReady(); inputStarted = api.now(); await api.keyPress(req.key);
                    await api.sleep(900);
                } else if (req.mission === 'look') {
                    if (!enabled) throw new Error('Input is disabled');
                    function safeLookState(observation) {
                        var h=observation&&observation.hud, hp=h&&h.health;
                        return !!(h&&h.world===true&&!h.journal&&!h.bigMap&&!h.tutorialStep&&!h.climbing&&
                            !h.dialogueReady&&!h.choice&&!h.lowHealth&&hp&&Number.isFinite(hp.current)&&Number.isFinite(hp.max)&&
                            hp.max>0&&hp.current>=0&&hp.current<=hp.max&&hp.current/hp.max>=0.6);
                    }
                    var lookFresh=await observe();
                    if (!safeLookState(lookFresh)) throw new Error('Look requires fresh safe world HUD and numeric HP >= 60%');
                    api.requireInputReady(); inputStarted=api.now(); await api.rotate(req.dx);
                    await api.sleep(180);
                    routeResult=await observe();
                    if (!safeLookState(routeResult)) throw new Error('Look ended without safe world HUD and numeric HP >= 60%');
                } else if (req.mission === 'recover') {
                    if (!enabled) throw new Error('Input is disabled');
                    var recoveryFresh = await observe();
                    if (req.statuePanelOnly === true) {
                        if (typeof api.statuePanelRecoveryReady !== 'function' || !api.statuePanelRecoveryReady(recoveryFresh))
                            throw new Error('Fresh original-account Kaeya Statue healing panel required');
                        var panelRecovery = missionFactory().recoverStatuePanel;
                        if (typeof panelRecovery !== 'function') throw new Error('Panel-only Statue recovery is unavailable');
                        routeResult = await panelRecovery(recoveryFresh, api, observe);
                    } else routeResult = await missionFactory().recover(recoveryFresh, api, observe);
                    if (routeResult.status === 'stopped' && routeResult.characterMenuAction !== undefined) {
                        var characterActions=['selectAmber','openLevel','close','addXpOne','confirmXpOne','closeLevel'], events=api.events()||[], matches=events.filter(function(event){return event&&event.type==='wolfCharacterRecoveryAction';});
                        var actionEvent=matches.length===1?matches[0]:null;
                        var witnessedCharacterStop=characterActions.indexOf(routeResult.characterMenuAction)>=0&&
                            routeResult.characterMenuAttempts===1&&routeResult.levelUpAttempts===(routeResult.characterMenuAction==='confirmXpOne'?1:0)&&routeResult.foodUseAttempts===0&&
                            routeResult.questComplete===false&&typeof routeResult.selectedBefore==='string'&&routeResult.selectedBefore.length>0&&
                            actionEvent&&actionEvent.action===routeResult.characterMenuAction&&actionEvent.selectedBefore===routeResult.selectedBefore&&
                            recoveryFresh.session===session&&Number.isInteger(actionEvent.frameId)&&actionEvent.frameId===recoveryFresh.frameId&&actionEvent.frameId<frame&&
                            Number.isFinite(actionEvent.startedAt)&&actionEvent.startedAt>=recoveryFresh.timestamp&&
                            Number.isFinite(actionEvent.finishedAt)&&actionEvent.finishedAt>=actionEvent.startedAt&&
                            Number.isInteger(routeResult.frameId)&&routeResult.frameId===frame&&
                            lastObservedFrame===frame&&Number.isFinite(lastObservedAt)&&lastObservedAt>actionEvent.finishedAt;
                        if(!witnessedCharacterStop) throw new Error(routeResult.reason||'Character recovery stop lacks a matching witnessed action and fresh resulting frame');
                    } else if (routeResult.status !== 'completed') throw new Error(routeResult.reason);
                } else if (req.mission === 'questStep') {
                    if (!enabled) throw new Error('Input is disabled');
                    var questFresh=seedObservation===undefined?await observe():JSON.parse(JSON.stringify(seedObservation));
                    if(seedObservation!==undefined){lastObservedFrame=frame;lastObservedAt=Number(seedObservation.timestamp);}
                    api.requireInputReady();
                    var questPolicy=missionFactory();
                    // Only this turn can defer verification to the receipt image. Nothing crosses requests.
                    var registerCheck=req.step==='explorationWaypointRelook'&&req.lookTowardGuildExit===true?
                        check=>{verifyReceiptImage=check;}:undefined;
                    routeResult=typeof questPolicy.runQuestStep==='function'?
                        await questPolicy.runQuestStep(req.step,questFresh,api,observe,req,registerCheck):
                        {status:'stopped',reason:'Unsupported quest step: '+req.step};
                    if(req.resumeAfterTower&&routeResult.towerReturn)towerPolicy=questPolicy;
                } else if (req.mission === 'navigation') {
                    if (!enabled) throw new Error('Input is disabled');
                    var fresh = await resumeCombatJournal(req, await observe());
                    var walkPolicy=missionFactory();
                    routeResult = await walkPolicy.runNavigation(req, fresh, api, observe);
                    if (combatObjective(req.objective) && routeResult.reason === 'Enemy acquired') {
                        var navigationResult = routeResult;
                        var handoff = await observe();
                        routeResult = await missionFactory().run({ objective: req.objective, deadlineMs: 20000 }, handoff, api, observe);
                        routeResult.navigation = navigationResult;
                        routeResult.localHandoff = true;
                        if (routeResult.status !== 'completed') throw new Error(routeResult.reason);
                    } else if (combatObjective(req.objective) && api.pauseCombat) {
                        await observe(); await api.pauseCombat(); await observe();
                    }
                    if (req.fightOnContact && routeResult.interruptedWalk) {
                        if(req.resumeAfterTower&&routeResult.towerReturn)towerPolicy=walkPolicy;
                        if (routeResult.status!=='stopped' || !towerPolicy&&!routeResult.pauseVerified)
                            throw new Error('Could not verify parking after the encounter');
                    } else if (routeResult.status !== 'arrived' && routeResult.status !== 'completed') throw new Error(routeResult.reason || 'Navigation policy stopped');
                } else if (req.mission === 'combat') {
                    if (!enabled) throw new Error('Input is disabled');
                    var combatFresh = await resumeCombatJournal(req, await observe());
                    routeResult = await missionFactory().run(req, combatFresh, api, observe);
                    if (req.objective !== 'Stormterror aerial encounter' && routeResult.status !== 'completed') throw new Error(routeResult.reason);
                } else if (req.mission === 'dialogue') {
                    if (!enabled) throw new Error('Input is disabled');
                    routeResult = await missionFactory().runDialogue(api, observe, req.talkTo ? req : undefined);
                    if (routeResult.status !== 'completed') throw new Error(routeResult.reason);
                }
                if (req.mission !== 'stop') {
                    var observedFrame=routeResult&&Number.isInteger(routeResult.frameId)&&routeResult.frameId===frame;
                    var latestInputAt=-Infinity;
                    (api.events()||[]).forEach(function(event){if(event){var at=Number.isFinite(event.finishedAt)?event.finishedAt:event.startedAt;if(Number.isFinite(at)&&at>latestInputAt)latestInputAt=at;}});
                    var observedAfterInput=observedFrame&&lastObservedFrame===frame&&Number.isFinite(lastObservedAt)&&lastObservedAt>latestInputAt;
                    if(towerPolicy){
                        // Give the adapter both the last image and the terminal capture so
                        // it can still park if capture itself fails after the fight.
                        routeResult=await api.finishTowerWalk(routeResult,published,latestInputAt,observe,towerPolicy);
                        if(!routeResult.clearAfterTower&&!routeResult.pauseVerified)
                            throw new Error('Neither clear ground nor a pause after the tower fight');
                    }else if(!(req.mission==='questStep'&&req.step&&req.step.indexOf('wolf')===0&&observedAfterInput)) {
                        var terminalObservation=await observe();
                        if(verifyReceiptImage)routeResult=verifyReceiptImage(terminalObservation);
                        // A field handoff never grants permission to walk on the next leg.
                        // Retain a confirmed arrival through a change in the terminal scene.
                        if(req.mission==='navigation' && routeResult && routeResult.worldArrival && typeof api.parkArrival==='function'){
                            var navigation=missionFactory();
                            while(typeof navigation.needsArrivalImage==='function'&&navigation.needsArrivalImage(
                                req,routeResult,terminalObservation,api.now())&&api.now()+150<req.createdAt+req.deadlineMs) {
                                var checks=routeResult.arrivalHealthRechecks||[];
                                if(checks.length>=2)break;
                                routeResult.arrivalHealthRechecks=checks.concat(terminalObservation.frameId);
                                api.checkStop();
                                await api.sleep(150);
                                terminalObservation=await observe();
                            }
                            if(typeof navigation.pauseAtArrival==='function' && navigation.pauseAtArrival(req,routeResult,terminalObservation,api.now()))
                                routeResult=await api.parkArrival(terminalObservation,observe,routeResult);
                        }
                        if(req.mission==='questStep'&&req.step==='wolfContinue'&&routeResult)routeResult.frameId=terminalObservation.frameId;
                    }
                }
                var details = { elapsedMs: api.now() - missionStarted, result: routeResult, inputEvents: api.events() };
                var terminalState=req.mission==='stop'||routeResult&&routeResult.status==='stopped'?'stopped':'completed';
                report(req, terminalState, details);
                return terminalState;
            } catch (e) { report(req, 'failed', { reason: String(e && e.message || e), elapsedMs: api.now() - missionStarted, result: routeResult, inputEvents: api.events() }); throw e; }
            finally { try {api.release();} finally {busy=false;activeRequestId=null;pulse(true);} }
        }
        async function resumeCombatJournal(req, current) {
            if (combatObjective(req.objective) && current.hud.journal &&
                current.ocr.some(function(r){return r.text.trim()==='Going Upon the Breeze';})) {
                api.checkStop(); await api.keyPress('VK_ESCAPE'); await api.sleep(350);
                return await observe();
            }
            return current;
        }
        return { observe: observe, process: process, stopped: function () { return stopped; }, report: report, getFrame: function () { return frame; },getState:state };
    }
    return { create: create, validate: validate, hillCampDestination: hillCampDestination, inventoryUiRequestAllowed: inventoryUiRequestAllowed,
        continuousWalkLimitMs: continuousWalkLimitMs };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = ActOnePilot;
