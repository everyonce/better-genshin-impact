function actTwoAmberFinalChoice(rows) {
    if (!Array.isArray(rows)) return false;
    function one(text,x1,x2,y1,y2) { return rows.filter(function(r){return r.text.trim()===text&&r.x>=x1&&r.x<=x2&&r.y>=y1&&r.y<=y2;}).length===1; }
    return one('Auto',80,180,20,70)&&one('Amber',850,1050,830,900)&&
        one('Just keep thinking about that license. Ready...',500,800,900,950)&&
        one('...Go!',1250,1450,750,815)&&one('F',1180,1250,750,820)&&
        one('UID: 693306810',1600,1800,1030,1080);
}
var ActOneMission = (function () {
    // The engine advertises the longest walk this pilot supports.
    // Standalone missions without a loaded engine keep the shorter limit.
    var pilot = typeof ActOnePilot !== 'undefined' ? ActOnePilot :
        typeof require === 'function' && typeof module !== 'undefined' ? require('./engine.js') : null;

    // Autonomous exploration must see the result of a detector run on the current game capture.
    function matchingGroundScanIdentity(observation, now) {
        var hud = observation && observation.hud, stamp = hud && hud.captureStamp, scan = hud && hud.enemyBarObservation;
        return !!(stamp && scan && stamp.source === 'game-capture-start' &&
            scan.kind === 'normal-ground-enemy-observation-v1' && scan.version === 1 &&
            stamp.session === observation.session && scan.session === observation.session &&
            Number.isInteger(observation.frameId) && stamp.frameId === observation.frameId && scan.frameId === observation.frameId &&
            Number.isInteger(stamp.capturedAt) && scan.capturedAt === stamp.capturedAt &&
            Number.isInteger(observation.timestamp) && stamp.capturedAt <= observation.timestamp && observation.timestamp <= now);
    }
    function freshGroundScanIdentity(observation, now) {
        // On a moving frame the last part of the step isn't visible yet.
        var maxAge=observation&&observation.timings&&observation.timings.duringMovement ? 400 : 1000;
        return matchingGroundScanIdentity(observation,now) && now-observation.hud.captureStamp.capturedAt<=maxAge;
    }
    function groundScanStopReason(observation, now) {
        if (!freshGroundScanIdentity(observation, now)) return 'Fresh ground enemy scan required';
        return measuredGroundIssue(observation.hud);
    }
    // Keep ambiguous or hostile detector output separate from the age of a correctly identified capture.
    function measuredGroundIssue(hud) {
        var scan = hud.enemyBarObservation;
        if (scan.state === 'threat') return 'Enemy observed during exploration';
        if (scan.state !== 'clear' || scan.candidateCount !== 0 || scan.acceptedCount !== 0 ||
            !Array.isArray(hud.enemyBars) || hud.enemyBars.length) return 'Ground enemy scan did not establish clear ground';
        return null;
    }
    function normalize(degrees) { return (degrees % 360 + 360) % 360; }
    function bearing(from, to) { return normalize(Math.atan2(-(to.y - from.y), -(to.x - from.x)) * 180 / Math.PI); }
    // Use the same heading convention and mouse sensitivity for navigation and a camera-only observation.
    function signedHeading(angle){return (angle+540)%360-180;}
    function waypointHeadingError(from,to){return signedHeading(from.cameraAngle-bearing(from,to));}
    function navigationTurnPixels(error,calibration){
        var pixelsPerDegree=calibration===9||calibration===10?calibration:8;
        return Math.max(-750,Math.min(750,Math.round(-pixelsPerDegree*error)));
    }

    // The first render after key-up can precede the last bit of forward motion.
    // Use it only for continuing on the same heading with room for another full
    // step. Anything that could call for different input gets a settled look.
    function stillStraight(o,stream,request,now){
        if(!relookField(o,request,now,false)||groundScanStopReason(o,now)||
            o.hud.interact||o.hud.objectiveChanged||!safeTransientFrame(o))return false;
        var health=o.hud.health,before=stream.frame.hud.health;
        if(health.current!==before.current||health.max!==before.max)return false;
        return straightAdvance(o.map,stream);
    }

    // The bridge centerline is surveyed in both directions. Stay away
    // from its edges and finish using settled captures near each waypoint.
    function onBridge(p){
        if(!p||p.map!=='Teyvat')return false;
        var x=p.x+1025.95,y=p.y-2185.35,dx=26.15,dy=13.45;
        var span=Math.hypot(dx,dy);
        return Math.abs(x*dy-y*dx)<=1.75*span && Math.abs(x*dx+y*dy)<=(span+.01)*span;
    }

    // Leaving the market we can still be looking almost straight at
    // the paving. Before the walk out to the camps, restore the
    // horizon at the open end of the bridge.
    function towardEastRoad(request, target) {
        return request.objective === 'Explore for Adventure Rank' && request.groundHandoff === 'world' &&
            !request.talkTo && target.x === -1069 && target.y === 2161.5;
    }

    function straightAdvance(m,stream){
        var p=stream.frame.map,target=stream.target;
        var remaining=Math.hypot(target.x-m.x,target.y-m.y);
        var moved=Math.hypot(m.x-p.x,m.y-p.y);
        var progress=Math.hypot(target.x-p.x,target.y-p.y)-remaining;
        return remaining>=12&&moved>=1&&moved<=7&&progress/moved>=.97&&
            Math.abs(waypointHeadingError(m,target))<=6&&!archCenterAhead(m,target);
    }

    function relookField(o,r,now,allowBars){
        return freshGroundScanIdentity(o,now) && healthyGroundScene(o,r,allowBars);
    }
    // Keep scene recognition independent of capture age so we can decide whether to look again.
    function recognizedGroundScene(o,r,allowBars){
        var h=o&&o.hud,m=o&&o.map;
        return !!(h&&o.session===r.session&&!o.fastSample&&!o.mapPositionInherited&&
            namedDialogueAccount(o,r.expectedUid)&&m&&m.map==='Teyvat'&&Number.isFinite(m.x)&&Number.isFinite(m.y)&&
            Number.isFinite(m.cameraAngle)&&h.world===true&&
            !h.auto&&!h.climbing&&!h.swimming&&!h.bigMap&&!h.journal&&!h.choice&&!h.dialogueReady&&!h.tutorialStep&&
            !h.loading&&!h.unknownHud&&!h.aerialBossVisible&&!h.hostileDirectionArrow&&
            Array.isArray(h.enemyBars)&&(allowBars||h.enemyBars.length===0));
    }
    function measuredGroundScene(o,r,allowBars){
        return !!(o&&o.hud&&o.hud.groundControls===true&&recognizedGroundScene(o,r,allowBars));
    }

    // Walking and interaction also require a healthy player on that spot.
    function healthyGroundScene(o,r,allowBars){
        var h=o&&o.hud,p=h&&h.health;
        return measuredGroundScene(o,r,allowBars) && !h.lowHealth && validHealth(p) && p.current>=p.max*.6;
    }

    // A second component can mask a directional arrow in the normal one-arrow classifier.
    // Keep possible warning-ring icons and near-horizontal health rails outside a travel look.
    // Use this evidence only for a camera look on departure. The reported scan
    // remains ambiguous, and moving still requires new clear observations.
    function roofOrFringe(r,c){
        var area=r.width*r.height,count=r.orangePixels;
        if(!('fringe' in r))return count===area;
        var f=r.fringe,center=(2*Math.ceil(c.width/2)+1)*(2*Math.ceil(c.height/2)+1);
        return Number.isInteger(count)&&count>area/2&&count<area&&!!f&&
            f.orangeCenterPixels===center&&Number.isInteger(f.redPixels)&&
            f.redPixels>0&&f.redPixels<=count&&f.unmatchedPixels===0;
    }

    function edgeOnThisImage(frame,c) {
        // An explanation from the previous view cannot authorize this camera turn.
        var edge=c.sunlitEdge,stamp=frame.hud.captureStamp;
        return edge&&stamp&&edge.session===frame.session&&edge.frameId===frame.frameId&&
            edge.capturedAt===stamp.capturedAt&&edge.width===48&&edge.height===32&&
            edge.left===Math.round(c.x)-24&&edge.top===Math.round(c.y)-16;
    }
    function sunlitEdgeVerified(frame,target,c) {
        return edgeOnThisImage(frame,c)&&
            c.height<=20&&c.width<c.height&&c.rectangularity<.25&&
            Math.hypot(frame.map.x+1187,frame.map.y-2207)<=2&&Math.abs(frame.map.cameraAngle-157)<=8&&
            Math.hypot(target.x+1174,target.y-2196.8)<1;
    }
    // A sloping ridge seen at the bend permits only a tilt in place.
    function slopingRidgeVerified(frame,target,c) {
        return edgeOnThisImage(frame,c)&&
            c.x>=1720&&c.x<=1790&&c.y>=197&&c.y<=240&&c.width>10&&c.width<=40&&
            c.height>0&&c.height<=8&&c.rectangularity>=0&&c.rectangularity<.2&&
            Math.hypot(frame.map.x+1185,frame.map.y-2206)<=2&&Math.abs(frame.map.cameraAngle-141)<=6&&
            Math.hypot(target.x+1174,target.y-2196.8)<1;
    }
    function roofVerified(frame,target,c){
        var r=c.guildRoof,stamp=frame.hud.captureStamp;
        return r&&stamp&&r.session===frame.session&&r.frameId===frame.frameId&&r.capturedAt===stamp.capturedAt&&
            r.left===Math.round(c.x)-28&&r.top===Math.round(c.y)-24&&r.width===57&&r.height===49&&
            roofOrFringe(r,c)&&!frame.hud.hostileDirectionArrow&&
            (atCityDeparture(frame,target,'guild')||atGuildDestination(frame,target))&&atKatheryneCounter(frame);
    }
    function gridRelookFragments(h,frame,target){
        var items=h.enemyBarDiagnostic&&h.enemyBarDiagnostic.fieldCandidates;
        return Array.isArray(items)&&items.length===h.enemyBarObservation.candidateCount&&items.every(function(c){
            if(!c||![c.x,c.y,c.width,c.height,c.rectangularity].every(Number.isFinite)||c.width<=0||c.height<=0||
               c.width>=16&&c.width/c.height>=3&&c.rectangularity>=.65)return false;
            var warning=c.width>=10&&c.width<=20&&c.height>=7&&c.height<=18&&Math.abs(c.x-960)>=390&&
                Math.abs(c.y-540)<=230&&Math.abs(Math.hypot(c.x-960,c.y-540)-495)<=42;
            return !warning||!!(frame&&target&&roofVerified(frame,target,c));
        });
    }
    function isolatedGroundFragments(h) {
        var scan=h.enemyBarObservation;
        return scan.state==='ambiguous'&&scan.reason==='unanchored_bar_shaped_components'&&
            scan.acceptedCount===0&&scan.candidateCount>=1&&scan.candidateCount<=3&&gridRelookFragments(h);
    }
    function besideAmberBurst(current,fragments) {
        if(!Array.isArray(current.ocr))return false;
        var names=current.ocr.filter(r=>r&&r.text==='Amber'&&r.x>=1665&&r.x<=1710&&
            r.y>=220&&r.y<=560&&r.height>=15&&r.height<=40);
        if(names.length!==1)return false;

        // Captures on the guild walk each had a fleck at the left
        // rim of her button. This only requests a stationary recheck.
        var nameCenter=names[0].y+names[0].height/2;
        return fragments.every(c=>c.width<=4&&c.height<=5&&
            Math.abs(c.x-1593)<=4&&Math.abs(c.y-nameCenter)<=25);
    }
    // The red flower under Lisa's Electro icon covered just its bottom
    // edge. Look again without moving. The new scan still decides.
    function belowLisaBurst(current,fragments) {
        if(fragments.length!==1||!Array.isArray(current.ocr))return false;
        var c=fragments[0];
        if(c.width>12||c.height>3||c.rectangularity>.4||Math.abs(c.x-1620)>4)return false;
        var names=current.ocr.filter(r=>r&&r.text==='Lisa'&&r.x>=1710&&r.x<=1730&&
            r.y>=220&&r.y<=560&&r.height>=18&&r.height<=32);
        if(names.length!==1)return false;
        var below=c.y-(names[0].y+names[0].height/2);
        return below>=39&&below<=44;
    }
    // Use the walking bearing only on the streets and bridge where the minimap cone
    // is unreliable. Clip to the measured centerline outside the open guild street.
    var marketAndBridge=[
        [-881.6,2264.2],[-893,2257.1],[-902,2244],[-911.31,2240.56],[-913.51,2232.67],[-920,2237],
        [-925.9,2233.1],[-937.3,2227.9],[-962.6,2216.7],[-999.8,2198.8],[-1052.1,2171.9],[-1100,2190],[-1120.64,2190.83]
    ];
    // The hut route joins the bridge from the meadow.
    var meadowApproach = [[-1092,2141],[-1080,2149.5],[-1069,2161.5],[-1052.1,2171.9]];

    // Kaeya first sees the red spires from the grass, before he
    // reaches the bridge. He can look down the road here too.
    var lowBendRoad = [[-1169,2088.5],[-1155,2105.5],[-1147.5,2123.5],[-1131,2137],[-1112.5,2140.5],[-1092,2141]];

    function distantSpireLook(view, target) {
        const p = view.map;
        const flecks = view.hud.enemyBarDiagnostic?.fieldCandidates;
        return Array.isArray(flecks) && flecks.length > 0 &&
            flecks.every(c => c && c.y >= 30 && c.y + c.height/2 < 270 &&
                c.width > 0 && c.width <= 20 && c.height > 0 && c.height <= 24 &&
                c.rectangularity >= 0 && c.rectangularity < .35) &&
            target.x >= p.x &&
            (Math.hypot(p.x-target.x, p.y-target.y) <= 2 ||
                Math.abs(waypointHeadingError(p, target)) <= 12) &&
            nearPath(p, lowBendRoad) && nearPath(target, lowBendRoad);
    }

    function onBridgeApproach(p) {
        return nearPath(p,marketAndBridge) || nearPath(p,meadowApproach);
    }

    function nearPath(p, points, tolerance=3) {
        if(p.map!=='Teyvat')return false;
        for(var i=1;i<points.length;i++) {
            var a=points[i-1],b=points[i];
            var x=p.x-a[0],y=p.y-a[1],dx=b[0]-a[0],dy=b[1]-a[1];
            var t=Math.max(0,Math.min(1,(x*dx+y*dy)/(dx*dx+dy*dy)));
            if(Math.hypot(x-t*dx,y-t*dy)<tolerance)return true;
        }
        return false;
    }
    // Street-level path through the windmill arch to the guild steps.
    // The measured-step heading check is also valid along this centerline.
    var guildLowerStreet=[
        [-830.4,2207.31],[-835.07,2203.09],[-836.26,2198.39],[-843.68,2197.63],
        [-849.25,2197.87],[-855.3,2200],[-864.2,2201.8],[-874.7,2204.7],
        [-877.8,2209],[-886.2,2210.3],[-894.7,2209.5],[-902.8,2209],
        [-908.2,2210.5],[-912.3,2212.8],[-919,2216.5],[-922.5,2225.7],
        [-925.9,2233.1]];
    function onSurveyedStreet(p) {
        return withinMarketWalk(p)||nearPath(p,guildLowerStreet);
    }
    function withinMarketWalk(p) {
        return p.map==='Teyvat'&&(Math.hypot(p.x+902,p.y-2246)<16||onBridgeApproach(p));
    }
    // Check the sunset skyline while walking back to the waypoint. Leave the
    // camera height alone on the way to the tower so the archer stays in view.
    var returnRoad=[[-1187,2207],[-1174,2196.8],[-1162,2195],[-1148,2193],[-1120.64,2190.83]];
    function returningToGate(p,target){
        return target.x>p.x-2 && nearPath(p,returnRoad) && nearPath(target,returnRoad);
    }
    // Heading over the rail is unreliable. Use this centerline for a camera look only.
    // The next tower approach needs a view of the horizon. A low street view
    // can persist even through inventory and the start of a new lap.
    function atGateDeparture(o,target){
        return !!(o&&o.map&&o.map.map==='Teyvat'&&target.map==='Teyvat'&&
            Math.hypot(o.map.x+1120.63,o.map.y-2190.83)<=2&&Math.hypot(target.x+1148,target.y-2193)<1);
    }
    var fountainDescent=[[-867.68,2281.37],[-882.15,2262.4]];
    // Measured standing position at Katheryne's window, shared by both approaches.
    var guildCounter=[-913.51,2232.67];

    // Set the pitch before the first turn on these streets. Looking at the
    // paving keeps red roofs and awnings out of the HUD warning area.
    var cityLegs=[
        {start:[-867.68,2281.37], next:[-869,2278]},      // Teleport stairs.
        {name:'cityEntrance',start:[-937.3,2227.9], next:[-925.9,2233.1]},    // City gate to Guild.
        {name:'guild', start:guildCounter, next:[-920,2237]}        // Guild back to the gate.
    ];
    function atCityDeparture(o,target,name) {
        if(!o||!o.map||o.map.map!=='Teyvat'||target.map!=='Teyvat')return false;
        function distance(p,point){return Math.hypot(p.x-point[0],p.y-point[1]);}
        var onStreet=cityLegs.some(leg=>(!name||leg.name===name)&&distance(o.map,leg.start)<=2&&distance(target,leg.next)<1);
        // Older itineraries walk directly from the teleport toward the fountain.
        return onStreet||!name&&distance(o.map,fountainDescent[0])<2&&distance(target,fountainDescent[1])<1&&
            Math.abs(waypointHeadingError(o.map,target))<=8;
    }
    // The camera can swing back over the awning after the first stride. Use
    // the same re-observation strategy while still on the measured departure.
    function onGuildStreet(image,target){
        if(atCityDeparture(image,target,'guild'))return true;
        if(!image||!image.map||image.map.map!=='Teyvat'||target.map!=='Teyvat')return false;
        var street=cityLegs.find(leg=>leg.name==='guild');
        return Math.hypot(target.x-street.next[0],target.y-street.next[1])<1&&
            nearPath(image.map,[street.start,street.next],1);
    }
    // Inner district measured on City_102. These bounds permit a stationary
    // camera look only. A new ground scan still has to authorize movement.
    var cityCenter=[[-817,2313],[-920,2313],[-931,2238],[-911,2211],[-832,2190],[-808,2200]];
    function insideCity(p){
        return p.map==='Teyvat'&&cityCenter.every(function(a,i){
            var b=cityCenter[(i+1)%cityCenter.length];
            return (b[0]-a[0])*(p.y-a[1]) >= (b[1]-a[1])*(p.x-a[0]);
        });
    }

    // A view of the sun going down behind the hills can tell us
    // both where to look and how far to tilt. Use this view only
    // when already facing our next waypoint.
    function sunsetAlongTravel(view, target) {
        const h = view.hud, sunset = h.enemyBarDiagnostic?.sunset;
        return !!sunset && sunset.session === view.session && sunset.frameId === view.frameId &&
            sunset.source === 'game-capture-start' && sunset.capturedAt === h.captureStamp?.capturedAt &&
            Number.isInteger(sunset.horizon) && sunset.horizon >= 55 && sunset.horizon <= 290 &&
            !h.hillCameraWarning && view.map.map === 'Teyvat' && target.map === 'Teyvat' &&
            Math.hypot(view.map.x - target.x, view.map.y - target.y) <= 150 &&
            Math.abs(waypointHeadingError(view.map, target)) <= 12;
    }

    // At the torch below the lookout, even facing down the path can
    // leave small red flecks in view. Two such views can justify a
    // camera tilt. They cannot establish clear ground for walking.
    const lookoutBend = [[-1299.41, 2105.71], [-1314.25, 2093.96]];
    // The hills behind the Windrise chest also glow red. Looking down
    // puts the meadow behind the HUD and the distant skyline out of view.
    const windriseChestPath = [[-1190, 2060.5], [-1121.26, 2047.11]];

    const hutSteps = [[-1471.5, 2187.5], [-1478.27, 2195.04], [-1485, 2204.5]];

    function trailNeedingLowerView(view, target) {
        const flecks = view.hud.enemyBarDiagnostic?.fieldCandidates;
        if (!Array.isArray(flecks) || !flecks.length) return null;

        function on(trail) { return nearPath(view.map, trail) && nearPath(target, trail); }

        // At the bend, turning toward the steps just centers the red eaves
        // in the view. Try looking down at the steps themselves.
        if (on(hutSteps) &&
            view.map.cameraAngle >= 270 && view.map.cameraAngle <= 330 &&
            flecks.every(c => c && c.y >= 30 && c.y + c.height / 2 < 250 &&
                c.width <= 40 && c.height <= 24 && c.rectangularity < .5)) return hutSteps;

        if (Math.abs(waypointHeadingError(view.map, target)) > 12) return null;

        if (on(lookoutBend) && flecks.every(c =>
            c && c.width <= 24 && c.height <= 10 && c.rectangularity < .5 &&
            c.y >= 30 && c.y <= 540 &&
            Math.abs(Math.hypot(c.x - 960, c.y - 540) - 495) > 55)) return lookoutBend;

        // At dusk the red outline merges into long, mostly empty boxes.
        // As on the bridge, keep every box above the warning band.
        if (target.x >= view.map.x && on(windriseChestPath) && flecks.every(c =>
            c && c.y >= 30 && c.y + c.height / 2 < 250 && c.height <= 32 &&
            c.rectangularity < (c.width <= 48 ? .6 : .3))) return windriseChestPath;

        return null;
    }

    function cityRoofLook(o,target){
        if(o.hud.enemyBarObservation.state==='clear'&&atCityDeparture(o,target))return true;
        var p=o.map,items=o.hud.enemyBarDiagnostic&&o.hud.enemyBarDiagnostic.fieldCandidates;
        // A low sun can tint the distant skyline red along the entire bridge approach.
        // When already at a waypoint, yaw toward that point is undefined.
        if((insideCity(p)&&insideCity(target)&&!nearPath(p,fountainDescent)&&Array.isArray(items)&&
            items.every(c=>c&&Math.abs(Math.hypot(c.x-960,c.y-540)-495)>55)||
            (withinMarketWalk(p)&&withinMarketWalk(target)||returningToGate(p,target))&&
            (Math.hypot(p.x-target.x,p.y-target.y)<=2||Math.abs(waypointHeadingError(p,target))<=12))&&
            Array.isArray(items)&&items.length>0&&items.every(c=>c&&Number.isFinite(c.y)&&c.y>=30&&c.y<=540))return true;
        if (distantSpireLook(o, target)) return true;
        // At the guild stairs, two turns can leave the sunset stalls centered.
        // The same stationary-pair and threat checks also apply to this downward look.
        if(Math.hypot(p.x+918,p.y-2235)<=7 && Math.hypot(target.x+920,target.y-2237)<=1 &&
                p.map==='Teyvat' && target.map==='Teyvat' && Math.abs(waypointHeadingError(p,target))<=12 &&
                Array.isArray(items) && items.length>0 && items.every(c=>c&&c.y>=30 && c.y<=540))return true;
        var facingFountain=p.map==='Teyvat'&&(Math.hypot(p.x+867.68,p.y-2281.37)<=5||nearPath(p,fountainDescent))&&
            target.map==='Teyvat'&&Math.hypot(target.x+882.15,target.y-2262.4)<=1&&Math.abs(waypointHeadingError(p,target))<=8;
        return (atCityDeparture(o,target)||facingFountain)&&Array.isArray(items)&&items.length>0&&
            items.every(c=>c.y>=30&&c.y<900&&(c.y<400&&c.width<=24&&c.height<=10||
                c.width<=8&&c.height<=7||c.width<=40&&c.height<=20&&c.rectangularity<=.5&&
                Math.abs(Math.hypot(c.x-960,c.y-540)-495)>55));
    }
    // These fragments justify pausing or looking for a clear view, never walking.
    function fieldNeedsRelook(request,image,now,lookTarget) {
        if(!relookField(image,request,now,false))return false;
        var h=image.hud,scan=h.enemyBarObservation;
        return scan.state==='ambiguous'&&scan.reason==='unanchored_bar_shaped_components'&&scan.acceptedCount===0&&
            Number.isInteger(scan.candidateCount)&&scan.candidateCount>=1&&scan.candidateCount<=64&&gridRelookFragments(h,image,lookTarget)&&
            h.health.current>=h.health.max*.85;
    }
    // City_102 gives the axis between the two posts. Aiming at the far end of the
    // road corrected drift too slowly and Kaeya climbed the left post on the way out.
    function archCenterAhead(position,waypoint){
        if(position.map!=='Teyvat'||waypoint.map!=='Teyvat')return null;
        var centerX=-944.74,centerY=2223.81;
        var scale=Math.hypot(1,.48),ux=-1/scale,uy=-.48/scale;
        function project(p){
            var x=p.x-centerX,y=p.y-centerY;
            return {along:x*ux+y*uy,left:x*uy-y*ux};
        }
        var here=project(position),goal=project(waypoint);
        if(here.along< -14||here.along>14||Math.abs(here.left)>4||
           Math.abs(goal.left)>2||Math.abs(goal.along)>32)return null;
        var out=goal.along>=4 && here.along<6 && goal.along-here.along>=2;
        var intoTown=goal.along<=-6 && here.along> -8 && here.along-goal.along>=2;
        if(!out&&!intoTown)return null;

        // Look a few steps ahead down the middle. Keep checking until we're past the posts.
        var lead=out?Math.min(here.along+4,goal.along):Math.max(here.along-4,goal.along);
        return {map:'Teyvat',x:centerX+ux*lead,y:centerY+uy*lead,
                offset:here.left,distanceAlong:here.along};
    }

    // On this level section of the market, a red stall can stay in view even when the
    // camera looks straight down. Change the view. Never discard the possible enemy.
    function onOpenMarket(p) {
        return p && p.x>=-930 && p.x<=-880 && (nearPath(p,guildLowerStreet)||nearPath(p,marketAndBridge));
    }
    // Trace the proposed walking line in one-unit sections. A section is fully
    // on the street when both ends fit in the same straight segment's corridor.
    function marketPathClear(from,to){
        function covered(a,b,street){
            for(var i=1;i<street.length;i++){
                var segment=[street[i-1],street[i]];
                if(nearPath(a,segment)&&nearPath(b,segment))return true;
            }
            return false;
        }
        var dx=to.x-from.x,dy=to.y-from.y,count=Math.ceil(Math.hypot(dx,dy)),previous=from;
        for(var n=1;n<=count;n++){
            var next={map:to.map,x:from.x+dx*n/count,y:from.y+dy*n/count};
            if(!covered(previous,next,guildLowerStreet)&&!covered(previous,next,marketAndBridge)&&
                !covered(previous,next,meadowApproach)&&!covered(previous,next,lowBendRoad))return false;
            previous=next;
        }
        return true;
    }

    // Both city look paths require the selected name as well as a position at the desk.
    // We're already at the final waypoint, with Katheryne selected.
    function atGuildDestination(image,target){
        return image?.map?.map==='Teyvat'&&target.map==='Teyvat'&&
            Math.hypot(target.x-guildCounter[0],target.y-guildCounter[1])<1&&
            Math.hypot(target.x-image.map.x,target.y-image.map.y)<=2&&atKatheryneCounter(image);
    }

    function atKatheryneCounter(o) {
        return Math.hypot(o.map.x-guildCounter[0],o.map.y-guildCounter[1])<=2 &&
            namedNpcPrompt(o,'Katheryne').selected;
    }
    // At the end of the firing lane, walking forward faces the sunset. Looking to
    // the right faces the tower instead (measured bearing 292.5 degrees).
    var towerRoadEnd=[[-1187,2207],[-1178.748,2208.937]];
    async function recoverRoadView(api,observe,request,image,lastClear,target,deadline,justTurned) {
        if(!api.stepSideways || !request.groundHandoff || !request.requireMeasuredGround || !lastClear ||
           !fieldNeedsRelook(request,image,api.now(),target))return null;

        var atTower=nearPath(target,towerRoadEnd) &&
            Math.hypot(target.x-towerRoadEnd[1][0],target.y-towerRoadEnd[1][1])<1;
        var returning=!atTower&&returningToGate(image.map,target);
        // On the way into Mondstadt Kaeya sees the windmill tops and
        // gate banners above the bridge. Both can set off the red warning.
        function onBridgeRoad(p){
            return p.x>=-1100&&p.x<=-962&&onBridgeApproach(p) || nearPath(p,lowBendRoad);
        }
        var enteringCity=target.x>image.map.x&&onBridgeRoad(target)&&onBridgeRoad(image.map);
        const sunset = sunsetAlongTravel(image, target);
        const trail = sunset ? [[lastClear.map.x, lastClear.map.y], [target.x, target.y]]
                             : trailNeedingLowerView(image, target);
        const lookDown = returning || enteringCity || !!trail;

        function needsPitch(view) {
            if (sunset) return sunsetAlongTravel(view, target);
            if (trail) return trailNeedingLowerView(view, target) === trail;
            return onlySkylineFlecks(view);
        }
        // On these roads, first try looking down if the only red shapes
        // could be part of the skyline. Always require clear ground afterward.
        function onlySkylineFlecks(view){
            return cityRoofLook(view,target)&&view.hud.enemyBarDiagnostic.fieldCandidates.every(c=>{
                var radius=Math.hypot(c.x-960,c.y-540);
                var high=c.y+c.height/2<270; // Above the warning band.
                if(enteringCity&&!high)return false;
                if(c.width<=6&&c.height<=10&&c.y<400)
                    return high||Math.abs(radius-495)>55;
                if(enteringCity){
                    // Vertical streaks on the gold trim, or thin horizontal
                    // glints on the sails. Neither extends into the warning ring.
                    if (radius > 550 && high && c.width <= 10 && c.height <= 20 &&
                        c.rectangularity < .6 && nearPath(view.map,meadowApproach)) return true;
                    return radius>550&&(
                        c.width<=3&&c.height<=14 ||
                        c.width<=15&&c.height<=4&&c.rectangularity<.5);
                }
                // The larger glints on the windmills were all well beyond
                // the warning ring, high up, and irregularly shaped.
                return high&&radius>550&&(
                    c.width<=10&&c.height<=12&&c.rectangularity<.6 ||
                    view.hud.enemyBarDiagnostic.fieldCandidates.length===1&&slopingRidgeVerified(view,target,c));
            });
        }
        // Only the exploration walk can vary its view of this road. Keep the
        // command's original expiration time if startup took a while.
        if(lookDown){
            if(!api.lowerRoadView||request.objective!=='Explore for Adventure Rank'||
               !Number.isFinite(request.createdAt)||!needsPitch(image,target))return null;
            deadline=Math.min(deadline,request.createdAt+request.deadlineMs);
        }
        function onRoad(p){
            if (trail) return nearPath(p, trail);
            if(enteringCity)return p.x<=target.x&&onBridgeRoad(p);
            if(returning)return target.x>=p.x&&returningToGate(p,target);
            return atTower ? nearPath(p,towerRoadEnd) : onOpenMarket(p);
        }
        function pathToGoal(p){return atTower || returning || trail ? onRoad(p) : marketPathClear(p,target);}
        if(!onRoad(lastClear.map)||!onRoad(target))return null;
        var current=image, proof={waypoint:target,sourceFrameId:image.frameId,turns:0,steps:[],inputMs:0};
        function gap(a,b){return Math.hypot(a.x-b.x,a.y-b.y);}
        function expectedNpc() {
            if(atTower||lookDown)return false;
            // Facing along the street puts the red canopy above the next waypoint.
            // Looking across the street brings the same counter back into view.
            if(atCityDeparture(current,target,'guild')&&atKatheryneCounter(current))return true;
            // Miles patrols across the guild approach. In range of his exact talk
            // prompt we can still check movement and keep walking without pressing F.
            return Math.hypot(current.map.x+918.58,current.map.y-2218.57)<=4 &&
                namedNpcPrompt(current,'Miles').selected;
        }
        // Include the pose, clock and player on the actual frame used for input.
        function agrees(previous) {
            return relookField(current,request,api.now(),false) && onRoad(current.map) &&
                current.frameId>previous.frameId && current.hud.captureStamp.capturedAt>previous.hud.captureStamp.capturedAt &&
                current.hud.health.max===previous.hud.health.max && current.hud.health.current===previous.hud.health.current &&
                !current.hud.objectiveChanged && (!current.hud.interact || expectedNpc()) &&
                Array.isArray(current.hud.objectives) && current.hud.objectives.every(x=>typeof x==='string'&&!x.trim());
        }
        function difference(a,b){return (a-b+540)%360-180;}
        function clear(){return !groundScanStopReason(current,api.now());}
        async function read(maxMove,captureAfter) {
            var previous=current;
            api.checkStop();
            var wait=captureAfter?captureAfter-api.now():150;
            if(wait>0)await api.sleep(wait);
            current=await observe();
            return agrees(previous)&&gap(previous.map,current.map)<=maxMove;
        }

        // At the guild desk the roof can obscure the waypoint *during* the
        // turn to face it. Verify that turn before requesting another look.
        // Before stepping we still need two clear views across the road.
        function canLookFrom(view) {
            var error=waypointHeadingError(view.map,target);
            if(Math.abs(error)<=12)return true;
            if(!justTurned||!atCityDeparture(lastClear,target,'guild')||
               !atCityDeparture(view,target,'guild')||gap(view.map,lastClear.map)>1)return false;
            var before=waypointHeadingError(lastClear.map,target);
            var turned=difference(view.map.cameraAngle,lastClear.map.cameraAngle);
            return Math.abs(error)<=Math.abs(before)-5&&turned*before<0;
        }

        // Start only during normal travel toward the next waypoint. Require two
        // stationary views with no anchor, solid bar, or warning shape in either image.
        if(!agrees(lastClear)||gap(lastClear.map,image.map)>8||!pathToGoal(image.map)||
           !canLookFrom(image)||api.now()+10000>=deadline)return null;
        function finish(error){return {error:error,field:current,proof:proof};}
        if(!await read(1))return finish('Road view changed');

        // After a turn the camera may still be moving while Kaeya is stationary.
        // Give it one more image to settle before deciding which way to look.
        if(Math.abs(difference(current.map.cameraAngle,image.map.cameraAngle))>4){
            // If the ambiguity clears as the camera settles, require a second clear view.
            // The side-step path below still needs two ambiguous views and its original fragments.
            var clearedDuringTurn=clear();
            if((!clearedDuringTurn && !fieldNeedsRelook(request,current,api.now(),target)) ||
               gap(current.map,lastClear.map)>8 || !pathToGoal(current.map) ||
               !canLookFrom(current))
                return finish('Road view changed');
            var first=image;
            image=current;
            proof.settlingFrameId=image.frameId;
            if(!await read(1) || gap(first.map,current.map)>1 ||
               Math.abs(difference(current.map.cameraAngle,image.map.cameraAngle))>4 ||
               clearedDuringTurn&&(!clear()||!pathToGoal(current.map)||!canLookFrom(current)))
                return finish('Road view changed');
        }
        proof.pairedFrameId=current.frameId;
        if(clear()){
            proof.clearedWhileStill=true;
            return finish();
        }

        // Recheck immediately before pressing the key, including time to park.
        function requireInput(walking) {
            if(api.now()+7000>=deadline || !relookField(current,request,api.now(),false) ||
               !(clear()||!walking&&fieldNeedsRelook(request,current,api.now(),target)))
                throw new Error('Road input needs a current ground scan');
        }

        // Along the road, lowering the camera puts grass behind the HUD
        // and the red sails above the screen. Keep the keys up throughout.
        if(lookDown){
            function stillNeedsPitch(){
                return needsPitch(image,target)&&needsPitch(current,target)&&
                    freshGroundScanIdentity(image,current.hud.captureStamp.capturedAt)&&canLookFrom(current);
            }
            if(!stillNeedsPitch())return finish('No stationary view along the road');
            var from=current, began=api.now();
            await api.lowerRoadView(from,()=>{
                requireInput(false);
                if(!stillNeedsPitch())throw new Error('Road view changed before camera input');
            }, sunset);
            proof.inputMs+=api.now()-began;
            proof.turns++;
            proof.lowerFromFrameId=from.frameId;

            // Require two clear images after pitching, like the standalone
            // camera mission and its independent receipt observation.
            var waitUntil=api.now()+350;
            for(var look=0;look<2;++look){
                if(!await read(1,waitUntil)||gap(image.map,current.map)>1||gap(from.map,current.map)>1||
                   Math.abs(difference(from.map.cameraAngle,current.map.cameraAngle))>4||!clear())
                    return finish('No clear view after lowering the camera');
                if(!look)proof.clearViewId=current.frameId;
                waitUntil=0;
            }
            proof.confirmedFrameId=current.frameId;
            return finish();
        }

        // Face away from the market stall or toward the platform.
        var flecks=image.hud.enemyBarDiagnostic.fieldCandidates;
        // At the guild counter the pavement is to our left. Roof and HUD
        // highlights on either side can flicker as we turn toward it.
        var lookLeft=!atTower&&(atCityDeparture(image,target,'guild')||flecks.reduce((n,c)=>n+c.x-960,0)>=0);
        proof.side=lookLeft?'right':'left';
        var nextYaw=normalize(bearing(image.map,target)+(lookLeft?-90:90));
        if(atTower&&Math.abs(difference(nextYaw,292.5))>25)return finish('Sideways view would miss the tower');
        // The first minimap after key-up can show only part of the step.
        // Accept the rest only along the commanded direction, within the
        // original four-unit limit, followed by a stationary view.
        var lastStepOrigin;
        async function confirmStepEnded(stepEnd,oldError,yaw){
            if(!atTower || !lastStepOrigin || api.now()+7000>=deadline)return false;
            var step=proof.steps[proof.steps.length-1];
            if(step.to!==stepEnd.frameId)return false; // Only the first realignment after this step.
            function alongStep(){
                var direction=lastStepOrigin.cameraAngle+(proof.side==='left'?-90:90);
                return gap(lastStepOrigin,current.map)<=4 &&
                    gap(current.map,target)<gap(stepEnd.map,target) &&
                    Math.abs(difference(bearing(stepEnd.map,current.map),direction))<=20;
            }
            var turned=current;
            if(!alongStep() || Math.abs(difference(turned.map.cameraAngle,yaw))>=Math.abs(oldError))return false;
            var earliest=turned.hud.captureStamp.capturedAt+150;
            if(!await read(.25,earliest) || current.hud.captureStamp.capturedAt<earliest ||
                !clear() || !pathToGoal(current.map) || !alongStep() ||
                Math.abs(difference(current.map.cameraAngle,turned.map.cameraAngle))>5 ||
                Math.abs(waypointHeadingError(current.map,target)-90)>8)return false;
            step.turnReading=turned.frameId;
            return true;
        }

        // Face perpendicular to the road. Once walking, Genshin can turn
        // the camera with the character. Correct that drift on clear ground.
        async function align(yaw,station,midStride){
            var err=difference(current.map.cameraAngle,yaw);
            var tolerance=midStride?8:12;
            while(Math.abs(err)>tolerance){
                if(proof.turns>=(midStride?6:3))return 'Could not stay aligned with the road';
                var t=api.now();
                await api.rotate(navigationTurnPixels(err),()=>requireInput(midStride));
                proof.inputMs+=api.now()-t;
                proof.turns++;
                var beforeTurn=current;
                if(!await read(midStride&&atTower?4:1))return 'Field changed during camera turn';
                if(midStride&&(!clear()||!pathToGoal(current.map)))return 'Lost clear path during camera turn';
                if(gap(station,current.map)>1||gap(beforeTurn.map,current.map)>1){
                    if(midStride&&await confirmStepEnded(beforeTurn,err,yaw))return;
                    return 'Field changed during camera turn';
                }
                var angle=difference(current.map.cameraAngle,yaw);
                if(Math.abs(angle)>=Math.abs(err))return 'Road turn was not visible';
                // Already at the market waypoint. Keep the two clear views
                // before handing back to navigation, but don't turn again
                // to line up a sidestep we won't take.
                if(!midStride&&!atTower&&!request.talkTo&&gap(current.map,target)<=1.7&&clear())break;
                err=angle;
            }
        }
        var turnError=await align(nextYaw,image.map,false);
        if(turnError)return finish(turnError);
        // The canopy at the guild can stay below Kaeya's feet after a sideways
        // turn. Raise the camera once to get it out of view before trying D or A.
        if(!clear()&&!atTower&&api.raiseMarketView&&fieldNeedsRelook(request,current,api.now(),target)&&
           current.hud.enemyBarDiagnostic.fieldCandidates.every(c=>c.y>=720)){
            var from=current;
            var began=api.now();
            await api.raiseMarketView(from,()=>requireInput(false));
            proof.inputMs+=api.now()-began;
            proof.raiseFromFrameId=from.frameId;
            if(!await read(1)||gap(image.map,current.map)>1||
               Math.abs(difference(from.map.cameraAngle,current.map.cameraAngle))>4)
                return finish('Field changed while raising the camera');
        }
        if(!clear())return finish('No clear view after turning');
        proof.clearViewId=current.frameId;
        if(!await read(1)||gap(image.map,current.map)>1)return finish('Field changed before side step');

        // The first step tests the actual walking direction. Measure each subsequent
        // step too, and return control to ordinary navigation for the arrival check.
        // At this spot Kaeya turned into the sidestep but the minimap didn't
        // scroll. Check that the attempted stride left us steady and on course.
        function steady(from){
            return gap(from.map,current.map)<.1 &&
                   Math.abs(difference(current.map.cameraAngle,290))<=3 &&
                   Math.abs(waypointHeadingError(current.map,target)-90)<6;
        }

        while(true){
            if (!clear()) {
                // A four-pixel speck on Amber's icon disappeared 174 ms after the
                // second step at the tower. The key is up. Verify a stationary view once.
                var h = current.hud, yaw = current.map.cameraAngle;
                if (!atTower || !proof.steps.length || proof.burstClearedAt || api.now()+7000>=deadline ||
                    !freshGroundScanIdentity(current,api.now()) || h.interact || h.health.current/h.health.max<.85 ||
                    !isolatedGroundFragments(h) || !besideAmberBurst(current,h.enemyBarDiagnostic.fieldCandidates))
                    return finish('Lost clear path after turning');
                if (!await read(1) || Math.abs(difference(yaw,current.map.cameraAngle))>5 || !clear())
                    return finish('Could not confirm clear ground after side step');
                proof.burstClearedAt = current.frameId;
            }
            if (!pathToGoal(current.map)) return finish('Lost clear path after turning');
            var start=current, distance=gap(start.map,target);
            if(distance<=1.7)return finish();
            // Kaeya covered six of the eight remaining metres in four steps.
            // Finish a short tower approach from the clear view of the platform.
            if(proof.steps.length>=5||proof.steps.length===4&&(!atTower||distance>2.5))return finish();
            if(proof.steps.length){
                var from=current;
                nextYaw=normalize(bearing(from.map,target)+(lookLeft?-90:90));
                if(atTower&&Math.abs(difference(nextYaw,292.5))>25)return finish('Sideways view would miss the tower');
                turnError=await align(nextYaw,from.map,true);
                if(turnError)return finish(turnError);
                if(from!==current){
                    proof.steps[proof.steps.length-1].realignedFrameId=current.frameId;
                    start=current;
                    distance=gap(start.map,target);
                    if(distance<=1.7)return finish();
                }
            }
            if(Math.abs(waypointHeadingError(start.map,target)+(lookLeft?90:-90))>20)
                return finish('Side step is no longer aligned with the road');
            if(atTower&&Math.abs(difference(start.map.cameraAngle,292.5))>25)
                return finish('Lost sight of the tower');
            var began=api.now();
            var previous=proof.steps[proof.steps.length-1];
            await api.stepSideways(start,proof.side,previous&&!previous.shortFollowUp&&distance>4?400:250,()=>requireInput(true));
            proof.inputMs+=api.now()-began;
            lastStepOrigin=start.map;
            var step={from:start.frameId};proof.steps.push(step);
            if(!await read(4))return finish('Could not measure side step');
            var progress=distance-gap(current.map,target);
            // The minimap can still show the pre-step position while
            // Kaeya is visibly moving. Measure once more with keys up.
            if(progress<.5&&clear()&&api.now()+7000<deadline){
                step.firstReading=current.frameId;
                var first=current;
                var turned=atTower&&proof.steps.length===1&&proof.side==='left'&&
                    Math.hypot(start.map.x+1186.17,start.map.y-2206.26)<1&&steady(start)&&
                    api.towerSidestepDirection?.(start,current)?.turnedLeft===true;
                var heading=current.map.cameraAngle;
                var sampleAt=current.hud.captureStamp.capturedAt+150;
                if(!await read(4,sampleAt)||current.hud.captureStamp.capturedAt<sampleAt||!clear()||gap(start.map,current.map)>4||
                    Math.abs(difference(heading,current.map.cameraAngle))>5)
                    return finish('Lost the road while measuring a side step');
                progress=distance-gap(current.map,target);
                // Allow one more short press inside the existing step and time limits.
                // It must show progress. Hold if either clear view disagrees.
                if(turned&&steady(start)&&api.towerSidestepDirection(first,current)?.stillFacingLeft===true)
                    step.shortFollowUp=true;
            }
            step.to=current.frameId;
            step.progress=progress;
            if(progress<.5&&!step.shortFollowUp)return finish('No progress along road');
        }
    }

    function atProvenWaypoint(request, result, image) {
        var target=request.waypoints[request.waypoints.length-1], proof=result.worldArrival;
        if(request.objective!=='Explore for Adventure Rank'||request.talkTo||request.groundHandoff!=='world'||
            !request.requireMeasuredGround||result.status!=='arrived'||result.nextWaypointIndex!==request.waypoints.length||
            !target||target.map!=='Teyvat'||!proof||!proof.waypoint||
            proof.session!==request.session||proof.waypoint.map!==target.map||proof.waypoint.x!==target.x||
            proof.waypoint.y!==target.y||!Number.isInteger(proof.arrivalFrameId)||!Number.isInteger(proof.confirmedFrameId)||
            proof.arrivalFrameId<=request.expectedFrameId||proof.confirmedFrameId<=proof.arrivalFrameId||
            !image||image.session!==request.session||!image.map||image.map.map!==target.map||
            !Number.isFinite(image.map.x)||!Number.isFinite(image.map.y)||image.frameId<=proof.confirmedFrameId) return false;
        return Math.hypot(image.map.x-target.x,image.map.y-target.y)<=2;
    }
    // A text conflict on the pale bridge can obscure HP for one terminal image.
    // It permits another observation only, never movement or an arrival claim.
    function needsArrivalImage(request,result,image,now) {
        if(!atProvenWaypoint(request,result,image)||!freshGroundScanIdentity(image,now)||
            !namedDialogueAccount(image,request.expectedUid))return false;
        var h=image.hud;
        return image.fastSample!==true&&!image.mapPositionInherited&&h.world===false&&h.groundControls===true&&
            !h.auto&&!h.climbing&&!h.swimming&&!h.bigMap&&!h.journal&&!h.choice&&!h.dialogueReady&&
            !h.loading&&!h.unknownHud&&!h.tutorialStep&&!h.aerialBossVisible&&!h.hostileDirectionArrow&&
            h.health===null&&!!h.healthDiagnostic&&h.healthDiagnostic.decision==='conflict-halves-disagree-or-missing'&&
            Array.isArray(h.enemyBars)&&!h.enemyBars.length&&h.enemyBarObservation.state==='unavailable'&&
            h.enemyBarObservation.reason==='not_recognized_overworld_ground';
    }

    // The gold trim of the teleport platform can read as a fragment
    // of a quest. At the gate a camera reset can disambiguate it.
    // Both readings afterward still have to show an empty tracker.
    // The journal button is centered near (60, 200) at 1080p. Its OCR
    // box sometimes clips the top of the quest tracker. Discard that view
    // and read twice more before deciding whether to move the camera.
    function isJournalButton(row) {
        if(!Number.isFinite(row.width)||!Number.isFinite(row.height))return false;
        var x=row.x+row.width/2,y=row.y+row.height/2;
        return row.text.trim().length<=2 && Math.abs(x-60)<=8 && Math.abs(y-200)<=12 &&
            row.width>=36 && row.width<=80 && row.height>=36 && row.height<=80 &&
            row.y+row.height<=244;
    }
    // The gate's metal rim can resemble a digit or two letters in the crop.
    function shortGateLabel(text) {
        return typeof text==='string' && /^(?:[A-Z]{1,2}|[0-9]{1,2})$/.test(text.trim());
    }

    // Require the button match and the overlapping box to come from this image.
    function matchedJournalButton(frame,row) {
        var match=frame.hud.trackerMarginButton;
        if(!match||!match.row||!Number.isFinite(match.score)||!(match.score>=.96&&match.score<=1)||!isJournalButton(row)||
            !freshGroundScanIdentity(frame,frame.timestamp))return false;
        return ['session','source','frameId','capturedAt'].every(k=>match[k]===frame.hud.captureStamp[k]) &&
            ['text','x','y','width','height'].every(k=>row[k]===match.row[k]);
    }
    // A flame can enter the last image after both native arrivals. Keep the waypoint,
    // release all controls and hand off through inventory as for a failed second scan.
    function pauseAtArrival(request,result,image,now) {
        return atProvenWaypoint(request,result,image)&&fieldNeedsRelook(request,image,now);
    }
    async function waypointRelook(r,o,api,observe,verifyWithReceipt){
        var grid=r.step==='explorationWaypointRelook',target=r.waypoints[0],lastError,dx;
        var pairStart,settleMs=180;
        // A skyline fragment can disappear while we are stopped. When the
        // interrupted return walk asks for a better view, still take that look.
        var lowerReturn=grid&&r.lowerReturnView===true;
        // After centering the camera at Katheryne, her awning can still obscure
        // the street. Use the remaining look to turn toward our exit.
        // If we're already facing our exit, look 90 degrees left. This is
        // the camera view used to strafe right down the same street.
        var across=grid&&r.lookAcrossGuildStreet===true;
        // A gate reset can frame the red skyline. Once the camera is
        // level, the next useful view is along the road to the archer.
        var tower=grid&&r.lookTowardTowerRoad===true;
        var atTurnLocation=tower?atGateDeparture:onGuildStreet;
        var headingTurn=grid&&(tower||across||r.lookTowardGuildExit===true);
        function lookError(map){
            var error=waypointHeadingError(map,target);
            return across?signedHeading(error+90):error;
        }
        // A camera reset also helps when we have just arrived at the booth
        // and its canopy is all we can see. Keep street turns separate.
        function canResetAtGuild(image){
            return onGuildStreet(image,target)||r.talkTo==='Katheryne'&&atGuildDestination(image,target);
        }
        function needsPaving(image){
            if(lowerReturn){
                if(!returningToGate(image.map,target))return false;
                if(image.hud.enemyBarObservation.state==='clear')return true;
                // Mondstadt’s spires catch the sun even from the camp road.
                // Only look down in place. Keep the entire warning ring
                // clear, in addition to the normal source-image checks.
                var edges=image.hud.enemyBarDiagnostic?.fieldCandidates;
                if(Array.isArray(edges)&&edges.length&&edges.every(c=>c.y<400&&c.width<=24&&
                    (c.height<=10||sunlitEdgeVerified(image,target,c))&&
                    Math.abs(Math.hypot(c.x-960,c.y-540)-495)>55))return true;
            }
            // Looking back into the booth puts tiles anywhere on screen.
            // checkSource still requires every fragment to pass the
            // enemy arrow and bar checks before any camera input.
            if(grid&&canResetAtGuild(image))return true;

            if (grid && sunsetAlongTravel(image, target)) return true;
            return cityRoofLook(image,target) || grid && !!trailNeedingLowerView(image, target);
        }
        function trackerPermitsLook(frame,allowFragment,atGate,purpose) {
            var rows=frame.hud.objectives;
            if(!Array.isArray(rows)||rows.some(v=>typeof v!=='string'))return false;
            if(rows.every(v=>!v.trim()))return true;
            if(!allowFragment||rows.length!==1)return false;
            if(!atGate)return /^[A-Z]{1,2}$/.test(rows[0].trim());
            // The close view of the gate teleport's metal trim can read as
            // "FE" or "27" on the cropped OCR pass. Recenter the camera only
            // when the full-screen pass found no text under the minimap.
            // After the reset both the native and independent observations
            // must still have an empty tracker before the route continues.
            // A lone lowercase letter can come from the cropped pass on foliage.
            // It allows another observation after a reset, never a camera input.
            return (shortGateLabel(rows[0])||
                purpose==='confirmGate'&&/^[a-z]$/.test(rows[0].trim()))&&
                // The journal button can overhang the crop when the horizon returns.
                // Both exceptions permit only an observation while standing still.
                noTrackerTextInFullImage(frame,purpose==='recheckTracker'||purpose==='confirmGate',true);
        }

        // The cropped and full-image OCR passes can disagree on scenery.
        // Malformed or missing OCR never counts as an empty tracker region.
        function noTrackerTextInFullImage(frame,allowJournal,atGate){
            var buttonSeen=false;
            return Array.isArray(frame.ocr)&&frame.ocr.length>0&&frame.ocr.every(row=>{
                if(!row||typeof row.text!=='string'||!Number.isFinite(row.x)||!Number.isFinite(row.y)||
                   row.height!==undefined&&!Number.isFinite(row.height))return false;
                if(!row.text.trim()||row.x>=700||row.y>=315||row.y+(row.height||0)<230)return true;
                if(buttonSeen)return false;
                buttonSeen=true;
                return allowJournal&&isJournalButton(row) || atGate&&matchedJournalButton(frame,row);
            });
        }

        // At the Guild stairs the emblem above Katheryne can read as “4”.
        // This permits a new observation. Two genuinely empty tracker reads
        // in a row are still required before any camera input.
        function uncertainGuildTracker(){
            if(!grid||!atCityDeparture(o,target,'cityEntrance')||!o.hud||o.hud.interact)return false;
            const rows=o.hud.objectives;
            return Array.isArray(rows)&&rows.length===1&&typeof rows[0]==='string'&&
                rows[0].trim()==='4'&&noTrackerTextInFullImage(o,false);
        }
        var resetGate=grid&&!headingTurn&&atGateDeparture(o,target)&&!groundScanStopReason(o,api.now());
        // At the counter Katheryne's red canopy can obscure the street even while
        // her prompt is selected. The pair also protects the second look toward the exit.
        // Talking to her still requires the later independent clear scan.
        function canLookWithPrompt() {
            if(!grid||lowerReturn||!needsPaving(o))return false;
            if(insideCity(o.map)&&insideCity(target)){
                var alfry=Math.hypot(o.map.x+844.9,o.map.y-2224.4)<=4;
                var mikhail=Math.hypot(o.map.x+872.8,o.map.y-2275.2)<=4;
                return alfry&&namedNpcPrompt(o,'Alfry').selected||
                    mikhail&&namedNpcPrompt(o,'Mikhail').selected||
                    atKatheryneCounter(o);
            }
            return false;
        }
        // Use the earlier image to establish that the scene stayed still up to the
        // second exposure. OCR and archiving the second image can take time. At the
        // actual input boundary checkSource still checks the latest image against now.
        function closeInTime(previous){
            return freshGroundScanIdentity(previous,o.hud.captureStamp.capturedAt);
        }
        function checkSource(){
            // After a completed walk to the Guild, keep the selected NPC
            // in both pre-turn images. This look has no movement authority.
            if(grid&&r.talkTo==='Katheryne'&&
                    (!o.map||!atKatheryneCounter(o)||Math.hypot(target.x-guildCounter[0],target.y-guildCounter[1])>=1))
                throw new Error('Katheryne is no longer selected');
            // If the camera driver was delayed, recheck the pair and apply
            // the ordinary field age limit to the latest image at input time.
            if(grid&&pairStart&&!closeInTime(pairStart))
                throw new Error('The stationary camera images no longer form a pair');
            if(grid&&api.now()+(pairStart?settleMs+180:180)>=r.createdAt+r.deadlineMs)throw new Error('Exploration waypoint look deadline reached');
            if(!relookField(o,r,api.now(),false)||(o.hud.interact&&!canLookWithPrompt())||(Math.hypot(o.map.x-target.x,o.map.y-target.y)<.75&&!(grid&&needsPaving(o))))
                throw new Error('Waypoint relook requires the current healthy field and no selected interaction');
            if(resetGate&&(!atGateDeparture(o,target)||groundScanStopReason(o,api.now())))
                throw new Error('The gate must still be clear to reset the camera');
            var scan=o.hud.enemyBarObservation;
            var fragments=scan.state==='ambiguous'&&scan.reason==='unanchored_bar_shaped_components'&&
                scan.acceptedCount===0&&Number.isInteger(scan.candidateCount)&&scan.candidateCount>=1&&
                scan.candidateCount<=64&&(!grid||gridRelookFragments(o.hud,o,target));
            if(headingTurn){
                var angle=Math.abs(waypointHeadingError(o.map,target));
                if(!atTurnLocation(o,target)||(across?angle>12:angle<=8))
                    throw new Error(tower?'The gate or camera bearing changed':'The Guild street or camera bearing changed');
            }
            if(lowerReturn&&!needsPaving(o)){
                if(!returningToGate(o.map,target))throw new Error('Not on the measured road back to the gate');
                throw new Error('Cannot rule out an enemy above the return road');
            }
            var departing=grid&&(atCityDeparture(o,target)||canResetAtGuild(o)||resetGate||tower||lowerReturn)&&!groundScanStopReason(o,api.now());
            if(!(fragments||departing) || grid&&(o.hud.health.current<o.hud.health.max*.85||
                !trackerPermitsLook(o,resetGate,resetGate)))
                throw new Error('Waypoint relook requires an unanchored zero-accepted scan or a clear street');
        }
        function clearOnCapture(){
            // A torch can flicker out in transit, allowing an input-free read.
            // Still take a requested turn when this happens, so we don't
            // spend the last look facing the same booth or skyline.
            var t=api.now();
            return !!(grid&&t+180<r.createdAt+r.deadlineMs&&relookField(o,r,t,false)&&
                !groundScanStopReason(o,t)&&!resetGate&&!lowerReturn&&
                !headingTurn&&!atCityDeparture(o,target)&&o.hud.health.current>=o.hud.health.max*.85&&
                trackerPermitsLook(o,false));
        }
        function sameYaw(a,b){
            return Math.abs((a.map.cameraAngle-b.map.cameraAngle+540)%360-180)<=4;
        }
        function requireStationary(start,previous){
            if(o.frameId<=previous.frameId||o.hud.captureStamp.capturedAt<=previous.hud.captureStamp.capturedAt||
                o.hud.health.current!==start.hud.health.current||o.hud.health.max!==start.hud.health.max||
                Math.hypot(o.map.x-start.map.x,o.map.y-start.map.y)>1||
                Math.hypot(o.map.x-previous.map.x,o.map.y-previous.map.y)>1)
                throw new Error('Exploration waypoint relook requires a stationary pair');
        }

        if(o.frameId!==r.expectedFrameId+1)throw new Error('Waypoint relook frame changed');
        // A floating NPC symbol on the guild street can briefly read as a letter.
        // Wait once. We still need two consecutive empty tracker readings
        // before we move the camera.
        if(grid&&atCityDeparture(o,target)&&relookField(o,r,api.now(),false)&&!groundScanStopReason(o,api.now())&&
            api.now()+1200<r.createdAt+r.deadlineMs&&
            ((!trackerPermitsLook(o,false)&&trackerPermitsLook(o,true))||uncertainGuildTracker())){
            var unclear=o;
            o=await observe();
            checkSource();
            requireStationary(unclear,unclear);
            if(!atCityDeparture(o,target)||groundScanStopReason(o,api.now())||!sameYaw(o,unclear))
                throw new Error('The street changed while rechecking quest text');
        }
        var wasClear=clearOnCapture();
        if(grid){
            var start=o, nowClear;
            // A changing minimap icon can disturb the heading while the scene
            // itself is still. Before pitching the camera, the heading must
            // settle back to the original view for two consecutive captures.
            // A published screenshot can already be stale if the disk was busy.
            // It can disqualify a turn, but cannot authorize one.
            function mayRetakePair(unclearTracker){
                const now=api.now();
                return now+2000<r.createdAt+r.deadlineMs&&matchingGroundScanIdentity(o,now)&&
                    healthyGroundScene(o,r,false)&&!measuredGroundIssue(o.hud)&&
                    o.hud.health.current>=o.hud.health.max*.85&&
                    (trackerPermitsLook(o,false)||unclearTracker)&&(!o.hud.interact||canLookWithPrompt());
            }
            async function takeStationaryView(){
                if(typeof api.checkStop==='function')api.checkStop();
                const previous=o;
                o=await observe();
                return previous;
            }
            function verifyView(previous){
                nowClear=clearOnCapture();
                if(!nowClear)checkSource();
                requireStationary(start,previous);
            }

            var retookPair=false;
            // Saving the first view of the Guild exit can take over a second.
            // That image can tell us where we started. The mouse guard below
            // must see two newer, stationary exposures before it can turn.
            // Both delay cases share the same single retake and deadline.
            if(r.lookTowardGuildExit===true&&start.timestamp-start.hud?.captureStamp?.capturedAt>1000&&
                !start.timings?.duringMovement&&start.hud.captureStamp.capturedAt>=r.createdAt&&
                mayRetakePair(false)&&atCityDeparture(start,target,'guild')&&Math.abs(lookError(start.map))>8){
                retookPair=true;
                verifyView(await takeStationaryView());
                if(!sameYaw(o,start))throw new Error('The camera moved while refreshing the Guild view');
            }else if(!wasClear){
                checkSource();
            }
            var waitForYaw=!retookPair&&!wasClear&&needsPaving(start);
            for(var sample=1;;sample++){
                var previous=await takeStationaryView();
                const clippedJournal=resetGate&&atGateDeparture(o,target)&&
                    !trackerPermitsLook(o,true,true)&&trackerPermitsLook(o,true,true,'recheckTracker');
                const unclearTracker=clippedJournal||uncertainGuildTracker();
                if(unclearTracker||!freshGroundScanIdentity(o,api.now())||!closeInTime(previous)){
                    if(retookPair||!mayRetakePair(unclearTracker))
                        throw new Error('Could not get two recent views before turning');
                    requireStationary(start,previous);
                    if(unclearTracker&&(!sameYaw(o,start)||!sameYaw(o,previous)))
                        throw new Error('The camera moved while checking the quest tracker');
                    retookPair=true;
                    verifyView(await takeStationaryView());
                    previous=await takeStationaryView();
                    // A tracker retry belongs to this stationary pose. Don’t
                    // reuse it after waiting out a camera movement.
                    if(unclearTracker&&(!sameYaw(previous,start)||!sameYaw(o,start)||!sameYaw(o,previous)))
                        throw new Error('The camera moved while checking the quest tracker');
                    if(unclearTracker&&(!trackerPermitsLook(previous,false)||!trackerPermitsLook(o,false)))
                        throw new Error('Quest text is still visible after checking the quest tracker');
                    if(!closeInTime(previous))
                        throw new Error('The new camera views are too far apart');
                }
                verifyView(previous);
                if(sameYaw(previous,start)&&sameYaw(o,start)&&sameYaw(o,previous))break;
                if(!waitForYaw||!needsPaving(o)||sample>=3||api.now()+1200>=r.createdAt+r.deadlineMs)
                    throw new Error('Exploration waypoint relook requires a stationary pair');
            }
            if(nowClear){
                return {status:'completed',step:r.step,waypoint:target,turnSent:false,measuredClear:true,
                    viewChanged:false,sourceFrameId:start.frameId,frameId:o.frameId,
                    capturedAt:o.hud.captureStamp.capturedAt,postScan:'clear',reason:'Ground cleared before the look'};
            }
            if(wasClear)throw new Error('The clear view did not persist through the waypoint look');
        }else{
            checkSource();
        }
        lastError=lookError(o.map);
        var adjustPitch=grid&&!headingTurn&&needsPaving(start)&&needsPaving(o);
        var centerGuild=adjustPitch&&canResetAtGuild(start)&&canResetAtGuild(o)&&
            (onGuildStreet(o,target)||!cityRoofLook(o,target));
        if(Math.abs(lastError)<=8&&!adjustPitch&&!resetGate)return {status:'completed',step:r.step,talkTo:r.talkTo,waypoint:target,turnSent:false,
            measuredClear:false,reason:'Camera already faces the waypoint',frameId:o.frameId};
        if(!adjustPitch&&!headingTurn&&(o.hud.interact||grid&&start.hud.interact))
            throw new Error('Selected interaction needs a verified stationary look');
        if(grid)pairStart=previous;
        settleMs=resetGate||centerGuild?900:adjustPitch||headingTurn?350:180;
        dx=adjustPitch||resetGate?0:navigationTurnPixels(lastError);
        if(resetGate||centerGuild)await api.resetCamera(o,checkSource,centerGuild?'guild':'gate');
        else if (adjustPitch) {
            const sunset = sunsetAlongTravel(start, target) && sunsetAlongTravel(o, target);
            await api.lowerCityView(o, checkSource, sunset);
        }
        else if(headingTurn){
            // A large turn here can leave the noticeboard behind the tracker. Aim at the paving in the same mouse move.
            const showPaving=!across&&!tower&&Math.abs(lastError)>90&&clearAtBooth(o);
            await api.rotate(dx,checkSource,o,showPaving);
        }
        else await api.rotate(dx,checkSource);
        await api.sleep(settleMs);
        var after=await observe(),fresh=after.frameId>o.frameId&&relookField(after,r,api.now(),grid)&&
            after.hud.captureStamp.capturedAt>o.hud.captureStamp.capturedAt&&
            Math.hypot(after.map.x-o.map.x,after.map.y-o.map.y)<=1.5;
        // At the gate Genshin recenters behind the character, which can
        // change yaw or leave a centered view unchanged. We can verify
        // the scene and stationary pose here. There is no pitch sensor.
        var stationary=fresh&&after.hud.health.current===o.hud.health.current&&after.hud.health.max===o.hud.health.max;

        // Under the Guild awning a horizontal turn can push the camera
        // against the avatar and barely change its heading. Offer the planner
        // another observation from this spot. The failed turn remains
        // unverified and has no authority to walk.
        function clearAtBooth(image){
            return atCityDeparture(image,target,'guild')&&atKatheryneCounter(image)&&
                image.hud.enemyBarObservation.state==='clear'&&trackerPermitsLook(image,false);
        }
        // A skipped or unavailable full-frame OCR read cannot contradict the crop.
        function emptyFullTracker(image){
            return image.timings&&image.timings.objectiveSource==='crop'&&
                Number.isFinite(image.timings.fullOcrMs)&&image.timings.fullOcrMs>0&&
                noTrackerTextInFullImage(image,false);
        }
        var blockedAtBooth=false,pendingTrackerView;
        if(headingTurn&&stationary){
            // Hold the origin fixed so minimap position jitter cannot
            // make a failed mouse move appear to change the view.
            const turned={...o.map,cameraAngle:after.map.cameraAngle};
            const progress=Math.abs(lastError)-Math.abs(lookError(turned));
            blockedAtBooth=!across&&!tower&&sameYaw(o,after)&&progress>=0&&progress<5&&
                Math.abs(lookError(turned))>8&&clearAtBooth(o)&&clearAtBooth(after)&&
                !groundScanStopReason(after,api.now());
            stationary=atTurnLocation(after,target)&&Math.abs(lookError(turned))<=Math.abs(lastError)-5;
            if(stationary&&!trackerPermitsLook(after,false)){
                // After turning past the counter, the cropped tracker can read the noticeboard as text.
                // Defer judgment only when the full image disagrees and every non-tracker check passed.
                stationary=false;
                if(verifyWithReceipt&&!across&&!tower&&clearAtBooth(o)&&
                   atCityDeparture(after,target,'guild')&&atKatheryneCounter(after)&&
                   after.hud.enemyBarObservation.state==='clear'&&!groundScanStopReason(after,api.now())&&
                   Array.isArray(after.hud.objectives)&&after.hud.objectives.every(row=>typeof row==='string')&&
                   emptyFullTracker(after)){
                    pendingTrackerView=after;
                }
            }
        }
        if(centerGuild)stationary=stationary&&canResetAtGuild(after)&&trackerPermitsLook(after,false);
        else if(adjustPitch)stationary=stationary&&Math.abs((after.map.cameraAngle-o.map.cameraAngle+540)%360-180)<=4&&
            (Math.hypot(o.map.x-target.x,o.map.y-target.y)<=2||
                Math.abs(waypointHeadingError(after.map,target))<=Math.max(8,Math.abs(lastError)+4));
        var trackerRecheckFrame;
        if(resetGate){
            // A label on the platform may still overlap the first level view.
            // Don't reset the camera twice. Wait at most three more images for
            // an empty tracker. A fragment in the full view still stops a retry.
            var level=after;
            stationary=stationary&&!after.hud.interact;
            for(var tries=0;tries<3&&stationary&&!trackerPermitsLook(after,false)&&trackerPermitsLook(after,true,true,'confirmGate')&&
                    !groundScanStopReason(after,api.now())&&api.now()+1200<r.createdAt+r.deadlineMs;tries++){
                let first=after;
                trackerRecheckFrame=level.frameId;
                if(typeof api.checkStop==='function')api.checkStop();
                after=await observe();
                fresh=relookField(after,r,api.now(),false)&&after.frameId>first.frameId&&
                    after.hud.captureStamp.capturedAt>first.hud.captureStamp.capturedAt;
                stationary=fresh&&!after.hud.interact&&sameYaw(after,first)&&sameYaw(after,level)&&atGateDeparture(after,target)&&
                    after.hud.health.current===first.hud.health.current&&after.hud.health.max===first.hud.health.max&&
                    [first,level,o].every(f=>Math.hypot(f.map.x-after.map.x,f.map.y-after.map.y)<=1);
            }
            stationary=stationary&&trackerPermitsLook(after,false);
        }
        var verified=adjustPitch||resetGate||headingTurn?stationary&&['clear','threat'].includes(after.hud.enemyBarObservation.state):
            fresh&&Math.abs(waypointHeadingError(after.map,target))<=Math.abs(lastError)-3;
        var result={status:'completed',step:r.step,talkTo:r.talkTo,waypoint:target,turnSent:true,dx:dx,
            sourceFrameId:o.frameId,frameId:after.frameId,measuredClear:!!(verified&&!groundScanStopReason(after,api.now()))};
        if(grid){
            if(centerGuild)result.centeredGuildCamera=!!stationary;
            else if(adjustPitch)result.loweredCityView=true;
            if(headingTurn){
                const verifiedHeading=stationary&&api.now()<=r.createdAt+r.deadlineMs;
                if(across)result.turnedAcrossGuildStreet=verifiedHeading;
                else if(tower)result.turnedTowardTowerRoad=verifiedHeading;
                else result.turnedTowardGuildExit=verifiedHeading;
            }
            // A stationary player with only unanchored fragments can wait for
            // the controller's independent observation of the settled view.
            if((adjustPitch||headingTurn||resetGate)&&stationary&&fieldNeedsRelook(r,after,api.now(),target)&&api.now()<=r.createdAt+r.deadlineMs)
                result.awaitSettledView=true;
            if(blockedAtBooth&&api.now()<=r.createdAt+r.deadlineMs)result.blockedAtGuildBooth=true;
            if(trackerRecheckFrame)result.trackerRecheckFrame=trackerRecheckFrame;
            if(resetGate)result.gateVerifiedAfterReset=!!verified&&api.now()<=r.createdAt+r.deadlineMs;
            else result.viewChanged=!!verified&&api.now()<=r.createdAt+r.deadlineMs;
            result.capturedAt=fresh?after.hud.captureStamp.capturedAt:null;
            result.postScan=fresh?after.hud.enemyBarObservation.state:null;
            if(pendingTrackerView){
                // The engine already takes this final picture. No retry, OCR call or input is issued.
                verifyWithReceipt(image=>{
                    const first=pendingTrackerView, now=api.now();
                    if(now<=r.createdAt+r.deadlineMs&&relookField(image,r,now,true)&&
                       image.session===first.session&&image.frameId===first.frameId+1&&
                       image.hud.captureStamp.capturedAt>first.hud.captureStamp.capturedAt&&
                       freshGroundScanIdentity(first,image.hud.captureStamp.capturedAt)&&
                       image.hud.health.current===first.hud.health.current&&image.hud.health.max===first.hud.health.max&&
                       clearAtBooth(image)&&!groundScanStopReason(image,now)&&emptyFullTracker(image)&&sameYaw(image,first)&&
                       [o,first].every(previous=>Math.hypot(previous.map.x-image.map.x,previous.map.y-image.map.y)<=1.5)&&
                       Math.abs(lookError({...o.map,cameraAngle:image.map.cameraAngle}))<=Math.abs(lastError)-5){
                        return {...result,trackerConfirmedFromFrame:first.frameId,frameId:image.frameId,
                            capturedAt:image.hud.captureStamp.capturedAt,measuredClear:true,turnedTowardGuildExit:true,viewChanged:true};
                    }
                    return result;
                });
            }
        }
        return result;
    }

    // On a straight walk we often stopped a fraction of a unit short
    // of the circle. Aim one unit inside it. Keep the original arrival
    // check, walk speed estimate and 800 ms cap.
    function roomForStride(position, target, next) {
        return next && Math.hypot(next.x-target.x,next.y-target.y) >= 12 &&
            Math.abs(waypointHeadingError(position,target)) <= 6 &&
            Math.abs(signedHeading(position.cameraAngle-bearing(target,next))) <= 25;
    }

    function travelHoldMs(objective, distance, arrivalRadius, remaining) {
        if (!['Go to the exam point', 'Explore for Adventure Rank'].includes(objective)) return null;
        if (![distance, arrivalRadius, remaining].every(Number.isFinite) || distance <= arrivalRadius || remaining <= 0) return 0;
        // Conservative 6 units/s estimate; keep the existing 800 ms ceiling.
        // Reobserve after every hold. Interaction and marker approaches retain their precise timing.
        return Math.floor(Math.min(800, remaining, Math.max(100, (distance - arrivalRadius) / 6 * 1000)));
    }
    function reviewedClimbRelease(current,recentGround,now,remaining,measuredGroundAt) {
        var h=current&&current.hud,m=current&&current.map,p=h&&h.health;
        if(!current||!current.session||!Number.isFinite(current.timestamp)||now<current.timestamp||now-current.timestamp>1000||remaining<4000||!m||m.map!=='Teyvat'||!h||!h.world||!h.climbing||h.auto||h.dialogueReady||h.choice||h.bigMap||h.journal||!p||p.max!==4015||p.current<p.max*.9||!Array.isArray(h.enemyBars)||h.enemyBars.length||(current.ocr||[]).filter(function(r){return r.x>1600&&r.y>1020&&/^(?:UID)?[: ]*693306810$/.test(String(r.text||'').trim());}).length!==1)return false;
        var localGround=recentGround&&recentGround.session===current.session&&recentGround.map&&recentGround.map.map==='Teyvat'&&current.timestamp>=recentGround.timestamp&&current.timestamp-recentGround.timestamp<=5000&&Math.hypot(m.x-recentGround.map.x,m.y-recentGround.map.y)<=2;
        // Measured routes use their own last qualified ground capture; a known wall location cannot replace it.
        if(measuredGroundAt!==undefined) {
            var gh=recentGround&&recentGround.hud,gp=gh&&gh.health,scan=h.enemyBarObservation;
            if(!(localGround&&Number.isFinite(measuredGroundAt)&&gh&&gh.groundControls===true&&gh.climbing===false&&
                gp&&gp.max===4015&&Number.isInteger(p.current)&&p.current<=p.max&&gp.current===p.current&&
                Number.isInteger(recentGround.frameId)&&current.frameId>recentGround.frameId&&
                groundScanStopReason(recentGround,measuredGroundAt)===null&&
                h.climbing===true&&h.groundControls===false&&freshGroundScanIdentity(current,now)&&
                scan.state==='unavailable'&&scan.reason==='not_recognized_overworld_ground'&&
                scan.candidateCount===null&&scan.acceptedCount===null))return false;
            if(p.current===p.max)return true;
            // At partial HP require the immediately preceding ground frame and the actual detach/jump controls.
            var direct=function(o){return !o.fastSample&&!o.mapPositionInherited&&!o.hud.lowHealth&&!o.hud.loading&&!o.hud.unknownHud;};
            var controls=current.ocr||[];
            return direct(current)&&direct(recentGround)&&gh.world===true&&!gh.auto&&!gh.dialogueReady&&!gh.choice&&!gh.bigMap&&!gh.journal&&
                current.frameId===recentGround.frameId+1&&scan.capturedAt>=measuredGroundAt&&
                scan.capturedAt-gh.captureStamp.capturedAt<=2000&&Math.hypot(m.x-recentGround.map.x,m.y-recentGround.map.y)<=.75&&
                controls.some(function(r){return r.text==='X'&&r.x>=1530&&r.x<=1650&&r.y>=975&&r.y<=1050;})&&
                controls.some(function(r){return r.text==='Space'&&r.x>=1630&&r.x<=1740&&r.y>=975&&r.y<=1050;});
        }
        var lionBase=Math.hypot(m.x+1435.70,m.y-1652.47)<=.75&&p.current===p.max;
        // Frame1681: low east-waypoint wall, broad grass directly below and beside the climber.
        var eastGrass=Math.hypot(m.x+1529.55,m.y-1972.69)<=.75&&Number.isFinite(m.cameraAngle)&&Math.abs((m.cameraAngle-15+540)%360-180)<=20;
        return !!(localGround&&p.current===p.max||lionBase||eastGrass);
    }
    function settledClimbLanding(o,session,entryHealth,now) {
        var h=o&&o.hud,p=h&&h.health;
        return !!(o&&o.session===session&&Number.isFinite(o.timestamp)&&now>=o.timestamp&&now-o.timestamp<=3000&&o.map&&o.map.map==='Teyvat'&&h&&h.world&&h.groundControls&&!h.climbing&&!h.auto&&!h.dialogueReady&&!h.choice&&!h.bigMap&&!h.journal&&p&&p.max===4015&&p.current>=entryHealth&&p.current<=p.max&&Array.isArray(h.enemyBars)&&!h.enemyBars.length);
    }
    // The low masonry wall beside the Cyrus stairs was inspected in city-cyrus-01 frame 163.
    // At the low guild railing the named shopkeeper serves as the landing landmark.
    function guildRailLandmark(o) {
        return !!(o&&o.map&&o.map.map==='Teyvat'&&Math.hypot(o.map.x+902.56,o.map.y-2250.83)<=1&&
            Array.isArray(o.ocr)&&o.ocr.filter(r=>r.text==='Marjorie'&&r.x>=780&&r.x<=1320&&r.y>=550&&r.y<=780).length===1);
    }
    // Kaeya can catch this rock on the way back from the hut. The driver
    // must match it in a fresh capture before letting go here.
    // Kaeya can catch his feet on this notch on the way down from the hut.
    function atHutNotch(o) {
        const p = o?.map;
        return p?.map === 'Teyvat' && Math.hypot(p.x + 1493.32, p.y - 2161.59) <= 1 &&
            Number.isFinite(p.cameraAngle) && Math.abs(p.cameraAngle - 93) <= 6;
    }

    function atHillLedge(o) {
        const p = o?.map;
        return p?.map === 'Teyvat' && Math.hypot(p.x + 1484.09, p.y - 2114.08) <= 1 &&
            Number.isFinite(p.cameraAngle) && Math.abs(p.cameraAngle - 19) <= 5;
    }

    function lowWallClimbSource(o, session, now) {
        var h=o&&o.hud,m=o&&o.map,hp=h&&h.health;
        if(!o||o.session!==session||!Number.isInteger(o.frameId)||!Number.isFinite(o.timestamp)||
            now<o.timestamp||now-o.timestamp>1000||o.fastSample||o.mapPositionInherited||
            !m||m.map!=='Teyvat'||!(atHillLedge(o)||atHutNotch(o)||guildRailLandmark(o)||Math.hypot(m.x+836.08,m.y-2198.67)<=1.5)||
            !h||h.world!==true||h.climbing!==true||h.groundControls!==false||
            h.auto||h.journal||h.bigMap||h.dialogueReady||h.choice||h.tutorialStep||h.interact||
            h.loading||h.unknownHud||h.swimming||h.lowHealth||!hp||hp.max!==4015||
            !(hp.current>=hp.max*.9&&hp.current<=hp.max)||!Array.isArray(h.enemyBars)||h.enemyBars.length||
            !Array.isArray(o.ocr))return false;
        var hasControl=function(text,left,right){return o.ocr.some(function(r){
            return r.text===text&&r.x>=left&&r.x<=right&&r.y>=1007&&r.y<=1038;
        });};
        var uids=o.ocr.filter(function(r){return r.x>1600&&r.y>1020&&/^(?:UID)?[: ]*[0-9]{9,10}$/.test(String(r.text).trim());});
        return uids.length===1&&/^(?:UID)?[: ]*693306810$/.test(String(uids[0].text).trim())&&
            hasControl('X',1572,1615)&&hasControl('Space',1655,1710);
    }
    function clean(s) { return String(s).toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, '').trim(); }
    function objectiveMatches(value, expected) {
        var a = clean(value), b = clean(expected);
        if (a === b) return true;
        if (b.length < 12 || Math.abs(a.length - b.length) > 1) return false;
        var i = 0, j = 0, errors = 0;
        while (i < a.length && j < b.length) {
            if (a[i] === b[j]) { i++; j++; continue; }
            if (++errors > 1) return false;
            if (a.length >= b.length) i++;
            if (b.length >= a.length) j++;
        }
        return errors + (a.length - i) + (b.length - j) <= 1;
    }
    function hasObjective(current, expected) {
        if(expected==='Check the suspicious location and eliminate any threats'&&current&&current.hud&&Array.isArray(current.hud.objectives)&&clean(current.hud.objectives.join(' ')).indexOf(clean(expected))===0)return true;
        if(expected==='Solve the mystery (Go to Kaeya at the Knights of Favonius HQ for a hint)'&&current&&current.hud&&Array.isArray(current.hud.objectives)&&objectiveMatches(current.hud.objectives.slice(0,2).join(' '),expected))return true;
        return !!(current && current.hud && Array.isArray(current.hud.objectives) &&
            current.hud.objectives.some(function (s) { return objectiveMatches(s, expected); }));
    }
    function validHealth(health) {
        return !!(health && Number.isFinite(health.current) && Number.isFinite(health.max) &&
            health.max > 0 && health.current >= 0 && health.current <= health.max);
    }
    function hasObjectiveText(current) {
        return !!(current && current.hud && Array.isArray(current.hud.objectives) &&
            current.hud.objectives.some(function (s) { return clean(s).length > 0; }));
    }
    function safeTransientFrame(current) {
        var h=current&&current.hud, hp=h&&h.health;
        return !!(current&&current.map&&h&&!h.dialogueReady&&!h.choice&&!h.journal&&!h.bigMap&&!h.objectiveChanged&&
            (!validHealth(hp)||(!h.lowHealth&&hp.current/hp.max>=0.6)));
    }
    function hasNewQuestToast(current) {
        var objectives = current && current.hud && current.hud.objectives;
        if (Array.isArray(objectives) && objectives.some(function (s) { return clean(s) === clean('New Quest'); })) return true;
        return !!((current && current.ocr || []).some(function (r) {
            return clean(r.text) === clean('New Quest') && Number(r.x) >= 0 && Number(r.x) <= 750 && Number(r.y) >= 0 && Number(r.y) <= 400;
        }));
    }
    function safeToastWorld(current) {
        var h = current && current.hud, hp = h && h.health;
        return !!(current && current.map && h && h.world && !h.objectiveChanged && !h.lowHealth &&
            validHealth(hp) && hp.current / hp.max >= 0.6);
    }
    function isDressingRoomUnlock(current) {
        var h=current&&current.hud,rows=current&&current.ocr||[];
        if(!h||current.map!==null||h.world===true||h.journal||h.bigMap||h.dialogueReady||h.choice) return false;
        var dressingTitle=rows.filter(function(r){return String(r.text||'').trim()==='Dressing Room'&&r.x>=740&&r.x<1200&&r.y>=480&&r.y<570;});
        var dressingFirst=rows.filter(function(r){return String(r.text||'').trim()==='Dressing Room unlocked. Collect unique wind'&&r.x>=620&&r.x<1300&&r.y>=555&&r.y<625;});
        var dressingSecond=rows.filter(function(r){return String(r.text||'').trim()==='gliders and outfits to alter the appearance of'&&r.x>=620&&r.x<1300&&r.y>=590&&r.y<655;});
        var dressingThird=rows.filter(function(r){return String(r.text||'').trim()==='your characters.'&&r.x>=780&&r.x<1150&&r.y>=625&&r.y<690;});
        var miliastraTitle=rows.filter(function(r){return String(r.text||'').trim()==='Miliastra Wonderland - Unlock'&&r.x>=620&&r.x<1300&&r.y>=480&&r.y<570;});
        var miliastraFirst=rows.filter(function(r){return String(r.text||'').trim()==='Enter the Miliastra Wonderland and dive into a'&&r.x>=620&&r.x<1300&&r.y>=555&&r.y<625;});
        var miliastraSecond=rows.filter(function(r){return String(r.text||'').trim()==='world of creativity and discovery!'&&r.x>=700&&r.x<1250&&r.y>=590&&r.y<655;});
        return dressingTitle.length===1&&dressingFirst.length===1&&dressingSecond.length===1&&dressingThird.length===1||
            miliastraTitle.length===1&&miliastraFirst.length===1&&miliastraSecond.length===1;
    }
    async function receiveStarfellBlessing(request, current, api, observe) {
        const end = request.createdAt + 30000;
        const result = {status: 'stopped', step: request.step, healed: false};
        const identity = o => {
            const stamp = o.hud?.captureStamp;
            return Number.isInteger(o.frameId) && stamp?.source === 'game-capture-start' &&
                stamp.session === request.session && stamp.frameId === o.frameId;
        };
        function check(test) {
            api.checkStop();
            const o = current, now = api.now();
            if (!(o.session === request.session && identity(o) && o.hud.captureStamp.capturedAt >= request.createdAt &&
                o.timestamp >= o.hud.captureStamp.capturedAt && now - o.hud.captureStamp.capturedAt <= 1000 &&
                now >= o.timestamp && now + 250 < end && api.isCurrent(o) && namedDialogueAccount(o, request.expectedUid) && api.original(o) && test(o))) {
                throw new Error('Statue visit no longer matches the current screen');
            }
        }
        async function press(key, test) {
            await api.press(key, current.frameId, () => check(test));
        }
        async function select(target) {
            check(target);
            const point = target(current);
            await api.select(point, () => check(o => {
                const p = target(o);
                return p && p.x === point.x && p.y === point.y;
            }));
        }
        async function expect(test, description) {
            for (let i = 0; i < 5 && api.now() + 500 < end; i++) {
                api.checkStop();
                await api.sleep(i === 0 ? 500 : 250);
                const next = await observe();
                if (next.frameId <= current.frameId) break;
                current = next;
                if (test(current)) return;
            }
            throw new Error('Could not see ' + description);
        }

        function atStatue(o) {
            const now = api.now();
            if (!relookField(o, request, now, false) || groundScanStopReason(o, now) ||
                Math.hypot(o.map.x + 1323.47, o.map.y - 2566.12) > 3 ||
                o.hud.health.max !== 4015 || !api.statueSelected(o)) return false;

            // Kaeya's portrait will be third in the healing panel.
            return o.ocr.filter(r => r.text?.trim() === 'Kaeya' &&
                r.x >= 1630 && r.x <= 1740 && r.y >= 420 && r.y <= 470).length === 1;
        }
        const inventory = o => api.inventory(o) && !o.map && !o.hud.health;

        // When revisiting a statue the named choice may appear without its intro.
        try {
            if (current.frameId !== request.expectedFrameId + 1) return result;

            // An interrupted conversation hides the position and party.
            // Leave the panel without healing, then verify both in the field.
            if (api.intro(current) || api.blessing(current)) {
                check(o => api.intro(o) || api.blessing(o));
                current = await api.openPanel(current, observe);
            }
            if (api.kaeya(current) || api.empty(current)) {
                await press('VK_ESCAPE', o => api.kaeya(o) || api.empty(o));
                await expect(atStatue, 'Kaeya beside the lake statue after closing the panel');
            }
            if (inventory(current)) {
                await press('VK_ESCAPE', inventory);
                await expect(atStatue, 'the statue beside Kaeya');
            }
            check(atStatue);
            result.before = current.frameId;
            const maxHp = current.hud.health.max, missing = maxHp - current.hud.health.current;
            if (missing > 0) {
                await press('VK_F', atStatue);
                await expect(o => api.intro(o) || api.blessing(o), 'the statue dialogue');
                check(o => api.intro(o) || api.blessing(o));
                current = await api.openPanel(current, observe);

                // Spend only the statue's own restorative power on Kaeya.
                check(o => api.kaeya(o) || api.empty(o));
                // The statue heals in increments of 10% of max HP. Stop
                // as soon as he's topped up, or if a click had no effect.
                let power = api.power(current);
                const available = power;
                for (let i = 0; i < Math.ceil(missing / (maxHp * .1)) && power > 0; i++) {
                    await select(api.kaeya);
                    await expect(o => api.kaeya(o) || api.empty(o), 'the panel after healing');
                    const remaining = api.power(current);
                    if (remaining === null || remaining >= power) break;
                    power = remaining;
                    if (available - power >= missing) break;
                }
                if (power === 0) result.reason = 'The statue has no restorative power left';
                await press('VK_ESCAPE', o => api.kaeya(o) || api.empty(o));
                await expect(atStatue, 'Kaeya again beside the statue');
            }
            check(atStatue);
            result.after = current.frameId;
            if (current.hud.health.current === current.hud.health.max) {
                result.status = 'completed';
                result.healed = true;
            } else if (!result.reason) result.reason = 'Kaeya did not reach full health';
        } catch (error) {
            result.reason = error.message;
        }
        return result;
    }

    // Set aside enough time to let go if a walking character grabs a ledge.
    const climbRecoveryMs = 6500;
    function statueHealingApproach(request,o) {
        const points = request?.waypoints, m = o?.map;
        if (request?.objective !== 'Explore for Adventure Rank' || !(request.deadlineMs > 0 && request.deadlineMs <= 10000 + climbRecoveryMs) ||
            !Array.isArray(points) || points.length !== 1 || points[0]?.map !== 'Teyvat' || m?.map !== 'Teyvat') return false;

        const {x, y} = points[0];
        const windrise = x === -1265.917 && y === 1928.381;
        const starfell = x === -1323.47 && y === 2566.12;
        if (!windrise && !starfell || !Number.isFinite(m.x) || !Number.isFinite(m.y)) return false;

        const h = o.hud;
        if (!h?.world || !h.groundControls || h.climbing || !Array.isArray(h.enemyBars) || h.enemyBars.length ||
            !(h.health?.current > 0 && h.health.current <= h.health.max)) return false;

        if (windrise) return request.deadlineMs <= 10000 && [2635, 4015].includes(h.health.max) && Math.hypot(m.x - x, m.y - y) <= 8;
        if (h.health.max !== 4015 || h.health.current < 0.6 * h.health.max || !safeTransientFrame(o)) return false;

        // Starfell's statue stands on an island. Stay on the short path
        // between the verified teleport landing and the statue.
        const alongX = x + 1329.83, alongY = y - 2564.20;
        const dx = m.x + 1329.83, dy = m.y - 2564.20;
        const projection = (alongX * dx + alongY * dy) / (alongX * alongX + alongY * alongY);
        const t = Math.max(0, Math.min(1, projection));
        return Math.hypot(dx - alongX * t, dy - alongY * t) <= 1.5;
    }
    // Route launchers can use this same predicate to prepare the native quest's starting screen.
    function guildNavigationFromInventory(request) {
        var amberCity=request&&request.objective==='Talk to Amber'&&Array.isArray(request.waypoints)&&request.waypoints.length>0&&request.waypoints.every(p=>p.map==='Teyvat'&&(p.x>=-900&&p.x<=-700&&p.y>=2200&&p.y<=2450||p.x>=-720&&p.x<=-670&&p.y>=2320&&p.y<=2370));
        var amberExam=request&&request.objective==='Talk to Amber'&&Array.isArray(request.waypoints)&&request.waypoints.length>0&&request.waypoints.every(p=>p.map==='Teyvat'&&p.x>=-1340&&p.x<=-1280&&p.y>=1690&&p.y<=1750);
        return !!(amberCity||amberExam||request&&["Go to the exam point","Check the suspicious location and eliminate any threats","Explore for Adventure Rank","Purchase Fisherman's Toast",'Offer the Anemoculus to the Statue','Give the Chicken-Mushroom Skewer to Lynn','Speak to Lynn','Talk to Katheryne for more details','Talk to Wagner the blacksmith','Collect three Iron Chunks and give them to Wagner','Talk to Kaeya','Talk to Kaeya at the meeting spot','Report to Kaeya','Meet with the informant at the designated location','Talk to the informant','Solve the mystery (Go to Kaeya at the Knights of Favonius HQ for a hint)',"Go to the Adventurers' Guild and listen to their report"].indexOf(request.objective)>=0);
    }
    // This predicate is called only by the native adapter on independently captured field frames.
    function measuredField(request,frame,now) {
        var h=frame&&frame.hud, hp=h&&h.health, p=frame&&frame.map;
        return !!(frame && frame.session===request.session && frame.frameId>request.expectedFrameId && p &&
            p.map==='Teyvat' && Number.isFinite(p.x) && Number.isFinite(p.y) && !frame.mapPositionInherited &&
            h && h.world===true && h.groundControls===true && !h.climbing && !h.swimming && !h.auto &&
            !h.loading && !h.unknownHud && !h.lowHealth && !h.journal && !h.bigMap && !h.dialogueReady &&
            !h.choice && !h.tutorialStep && validHealth(hp) && hp.current/hp.max>=.85 &&
            !h.aerialBossVisible && !h.hostileDirectionArrow && namedDialogueAccount(frame,request.expectedUid) &&
            matchingGroundScanIdentity(frame,now) && !measuredGroundIssue(h));
    }
    function continuousGround(request,frame,now) {
        return measuredField(request,frame,now) && now-frame.hud.captureStamp.capturedAt<=1000;
    }
    async function runNavigation(request, observation, api, observe, protectedLisa) {
        var exploring=request&&request.objective==='Explore for Adventure Rank';
        // The field can be correctly measured but already old when the
        // detector returns. This can only request a new stationary capture.
        function lateEntry(frame,now) {
            if (!measuredField(request,frame,now)) return false;
            if (now-frame.timestamp<=1000) return true;
            // A slow write of the immutable observation can delay its delivery.
            // If this capture belongs to the pending request, use the remaining
            // request time to look again. This never extends the movement deadline.
            return !!(exploring && request.groundHandoff && Number.isFinite(request.createdAt) &&
                frame.hud.captureStamp.capturedAt>=request.createdAt && now<request.createdAt+request.deadlineMs);
        }
        // Exploration is an explicitly requested, bounded errand. Ambient NPC
        // labels (or an independently tracked quest) are not its objective.
        function navigationObjective(o){return exploring||hasObjective(o,request.objective);}
        if(exploring&&(!Array.isArray(request.waypoints)||request.waypoints.some(function(p){return !p||p.map!=='Teyvat'||!Number.isFinite(p.x)||!Number.isFinite(p.y)||(p.x< -1600&&!(p.x>=-1660&&p.y>=2600&&p.y<=2700))||p.x> -700||(p.y<1700&&!(p.x>=-1500&&p.x<=-1300&&p.y>=1400))||p.y>2700;})))return {status:'stopped',reason:'Exploration limited to bounded starter Mondstadt region'};
        var guildObjective = guildNavigationFromInventory(request);
        if(guildObjective&&!protectedLisa){
            var continuous = exploring && request.requireMeasuredGround === true &&
                (request.groundHandoff === 'world' || request.groundHandoff === 'park');
            var limit = continuous ? pilot?.continuousWalkLimitMs ?? 45000 : 45000;
            if(!Number.isInteger(request.deadlineMs)||request.deadlineMs<1000||request.deadlineMs>limit||
                !Array.isArray(request.waypoints)||request.waypoints.length<1||request.waypoints.length>4||
                typeof api.runActTwoNavigationWithPause!=='function')
                return {status:'stopped',reason:'Finite Act II navigation and pause wrapper required'};
            return api.runActTwoNavigationWithPause(observation,observe,function(field){return runNavigation(request,field,api,observe,true);},
                request.groundHandoff ? continuousGround.bind(null,request) : null, fieldNeedsRelook, lateEntry);
        }
        var lisaObjective=request&&request.objective==='Meet Lisa at the temple';
        if(lisaObjective&&!protectedLisa) {
            if(!Number.isInteger(request.deadlineMs)||request.deadlineMs<1000||request.deadlineMs>90000||
               !Array.isArray(request.waypoints)||request.waypoints.length<1||request.waypoints.length>10)
                return {status:'stopped',reason:'Lisa navigation requires one finite route batch within 90 seconds'};
            if(typeof api.runLisaNavigationWithPause!=='function')
                return {status:'stopped',reason:'Verified Lisa navigation pause wrapper unavailable'};
            return api.runLisaNavigationWithPause(observation,observe,function(fieldObservation){
                return runNavigation(request,fieldObservation,api,observe,true);
            });
        }
        var began = api.now(), initialHealth = observation.hud.health, totalInputMs = 0, turns = 0, movements = 0;
        var current = observation, afterForward = null, stalled = 0, turnAttempts = 0, jumpRecoveries = 0, climbReleases=0, climbSteps=0, climbEpisodeSteps=0, climbLimit=null, climbIsVerified=false, waypointIndex=0;
        var lastMeasured=null, refreshFrames=[], fountainFrames=[], burstFrames=[];
        var namedAccountRefresh=null;
        var archTrack=[];
        var pickups = request.collectLoot ? [] : null;
        var waitingForLoot, lootKeyReleased, thorns, tiltedAtChest;


        // Under the awning, a turn can pin the camera between Kaeya
        // and the counter. Step out toward the street if we have
        // two safe views and the heading barely changed.
        let leftCounter;
        async function stepOutOfBooth(target) {
            if (!turnSource || !atCityDeparture(current,target,'guild') ||
                !atKatheryneCounter(current) || !atKatheryneCounter(turnSource) ||
                Math.abs(lastTurnPixels) < 500) return null;

            const from = current;
            const t = from.hud.captureStamp?.capturedAt;
            if (!(t > turnSource.hud.captureStamp?.capturedAt && turnSource.frameId < from.frameId &&
                  measuredField(request,turnSource,t) &&
                  turnSource.hud.health.max === from.hud.health?.max &&
                  turnSource.hud.health.current === from.hud.health?.current &&
                  Math.hypot(from.map.x-turnSource.map.x,from.map.y-turnSource.map.y) <= .5 &&
                  Math.abs(signedHeading(from.map.cameraAngle - turnSource.map.cameraAngle)) <= 2))
                return null;

            const angle = waypointHeadingError(from.map,target);
            // Keep the quicker turn when the street is still in front.
            if (!(Math.abs(angle) >= 90 && Math.abs(angle) <= 120)) return null;
            const side = angle < 0 ? 'right' : 'left';

            function stillBesideCounter() {
                api.checkStop();
                roadGuard();
                if (api.now()+7000 >= began+request.deadlineMs || !measuredField(request,current,api.now()) ||
                    !current.hud.objectives?.every(t => typeof t === 'string' && !t.trim()))
                    throw Error('Need a safe street before stepping away from the counter');
            }

            const start = api.now();
            await api.stepSideways(from,side,400,stillBesideCounter);
            const released = api.now();
            totalInputMs += released-start;
            await api.sleep(180);
            current = await observe();
            api.checkStop();
            const next = current?.map;
            const gap = p => Math.hypot(p.x-target.x,p.y-target.y);

            leftCounter = {from:from.frameId, to:current?.frameId, side};
            if (measuredField(request,current,api.now()) && current.frameId > from.frameId &&
                current.hud.captureStamp.capturedAt >= released &&
                current.hud.health.max === from.hud.health.max && current.hud.health.current === from.hud.health.current &&
                Math.hypot(next.x-from.map.x,next.y-from.map.y) <= 4 && gap(from.map)-gap(next) >= .5) return null;
            return 'Could not confirm the step away from Katheryne';
        }

        // Resetting can turn Kaeya around to face the camera. Get
        // the new heading before choosing the next movement.
        async function lookOutFromBridge() {
            var from = current;
            await api.resetCamera(from,roadGuard,'bridge');
            var done = api.now();
            await api.sleep(900);
            current = await observe();
            api.checkStop();
            if (current?.frameId > from.frameId && measuredField(request,current,api.now()) &&
                current.hud.captureStamp.capturedAt >= done &&
                current.hud.health.max === from.hud.health.max &&
                current.hud.health.current === from.hud.health.current &&
                Math.hypot(current.map.x - from.map.x, current.map.y - from.map.y) <= 2) return null;
            return 'Could not confirm the view after resetting the camera on the bridge';
        }

        // A reward can appear a few frames after the F press.
        // Look for it in the next images the walk already needs.
        function confirmLoot() {
            var now = api.now();
            if (now - lootKeyReleased <= 2000 &&
                    Math.hypot(waitingForLoot.x - current.map.x, waitingForLoot.y - current.map.y) <= 3) {
                if (current.frameId <= waitingForLoot.selected ||
                        !measuredField(request,current,now) ||
                        current.hud.captureStamp.capturedAt < lootKeyReleased) return;
                var reward = lootReward(current,waitingForLoot.name);
                if (!reward) return;
                waitingForLoot.reward = reward;
                waitingForLoot.received = current.frameId;
            }
            waitingForLoot = null;
        }

        async function collectIfSelected() {
            var started = api.now();
            if (pickups.length >= 6 || started + 1800 >= began + request.deadlineMs) return false;
            var name = selectedLoot(current);
            if (!name || lootReward(current,name)) return false;

            // Don't keep pressing F on a prompt that stays on the screen.
            if (pickups.some(p => p.name === name && !p.reward &&
                    Math.hypot(p.x - current.map.x, p.y - current.map.y) <= 3)) return false;

            if (!measuredField(request,current,started) || groundScanStopReason(current,started)) return false;
            api.checkStop();
            await api.keyPress('VK_F',current,roadGuard);
            lootKeyReleased = api.now();
            totalInputMs += lootKeyReleased - started;

            waitingForLoot = {name, x: current.map.x, y: current.map.y, selected: current.frameId};
            pickups.push(waitingForLoot);

            // Give the lid time to open.
            await api.sleep(campChests.has(name) ? 650 : 220);
            current = await observe();
            // Re-enter the walking loop so the new image passes
            // all the usual checks before we send another input.
            return true;
        }
        var roadViews=[];
        var mapFixes=[];
        // Wait on foot when the minimap briefly loses position, as it can under the city gate.
        // Resume only after two new scans agree on a nearby location and clear ground.
        async function regainPosition(target) {
            if(!exploring || !request.groundHandoff || !lastMeasured ||
                !refreshableField(lastMeasured,target) || mapFixes.length>=2)return false;
            // These labels establish only that we can wait here. The two fixes
            // below still require ordinary ground, position and threat evidence.
            function canWaitForMinimap(o) {
                var h=o.hud,s=h.skillLabelStamp;
                if(h.groundControls===true)return true;
                return !!(s && h.groundControls===false && o.map===null &&
                    s.source==='game-capture-start' && s.session===o.session && s.frameId===o.frameId &&
                    s.capturedAt===h.captureStamp.capturedAt);
            }
            function sameWalker(o,previous) {
                var h=o&&o.hud,hp=h&&h.health,was=lastMeasured.hud.health;
                return !!(o && o.session===request.session && !o.fastSample && !o.mapPositionInherited &&
                    freshGroundScanIdentity(o,api.now()) && o.frameId>previous.frameId &&
                    h.captureStamp.capturedAt>previous.hud.captureStamp.capturedAt &&
                    namedDialogueAccount(o,request.expectedUid) && validHealth(hp) &&
                    hp.current===was.current && hp.max===was.max && !h.lowHealth && canWaitForMinimap(o) &&
                    !h.auto && !h.dialogueReady && !h.choice && !h.climbing && !h.swimming &&
                    !h.bigMap && !h.journal && !h.objectiveChanged && !h.loading && !h.unknownHud &&
                    !h.tutorialStep && !(h.enemyBars||[]).length);
            }
            var lost=current.frameId,fix=null,previous=lastMeasured;
            for(var n=0;n<=4;n++){
                if(!sameWalker(current,previous))return false;
                if(current.map===null) {
                    if(current.hud.enemyBarObservation.state!=='unavailable')return false;
                    fix=null;
                } else {
                    if(!refreshableField(current,target) || groundScanStopReason(current,api.now()) ||
                        Math.hypot(current.map.x-lastMeasured.map.x,current.map.y-lastMeasured.map.y)>10)return false;
                    if(fix && Math.hypot(current.map.x-fix.map.x,current.map.y-fix.map.y)<=.5) {
                        mapFixes.push({lost:lost,located:fix.frameId,confirmed:current.frameId});
                        return true;
                    }
                    fix=current;
                }
                if(n===4 || api.now()+1200>=began+request.deadlineMs)return false;
                api.checkStop();await api.sleep(100);api.checkStop();
                previous=current;current=await observe();
            }
        }
        function refreshableField(frame,target) {
            var h=frame.hud;
            return safeTransientFrame(frame) && validHealth(h.health) && h.health.current/h.health.max>=.85 &&
                h.world===true && h.groundControls===true && !h.climbing && !h.auto && !h.loading && !h.unknownHud &&
                !h.swimming && !h.tutorialStep && !frame.mapPositionInherited && plausibleMap(frame,target);
        }
        // The oven flickers between the waypoint and the fountain. A short stationary
        // recheck avoids closing and reopening inventory. It never changes the scan result.
        async function refreshFlickeringScene(reason,target) {
            var h=current.hud;
            if(!exploring||!lastMeasured||fountainFrames.length+burstFrames.length>=3||
                !relookField(current,request,api.now(),false)||h.interact||!refreshableField(current,target)||
                current.frameId<=lastMeasured.frameId||h.captureStamp.capturedAt<=lastMeasured.hud.captureStamp.capturedAt||
                h.health.max!==lastMeasured.hud.health.max||h.health.current!==lastMeasured.hud.health.current||
                !isolatedGroundFragments(h)||
                api.now()+1200>=began+request.deadlineMs)return reason;

            var fragments=h.enemyBarDiagnostic.fieldCandidates;
            var atFountain=Math.hypot(target.x+882.15,target.y-2262.4)<=1&&
                Math.hypot(current.map.x+879,current.map.y-2268)<=7&&
                fragments.every(c=>c.width<=14&&c.height<=10&&c.rectangularity<=.35&&
                    Math.abs(Math.hypot(c.x-960,c.y-540)-495)>55);
            if(!atFountain&&!besideAmberBurst(current,fragments)&&!belowLisaBurst(current,fragments))return reason;

            var previous=current;
            api.checkStop();await api.sleep(100);api.checkStop();
            current=await observe();
            if(!relookField(current,request,api.now(),true)||current.frameId<=previous.frameId||
                current.hud.captureStamp.capturedAt<=previous.hud.captureStamp.capturedAt||
                current.hud.health.current!==previous.hud.health.current||current.hud.health.max!==previous.hud.health.max||
                Math.hypot(current.map.x-previous.map.x,current.map.y-previous.map.y)>1)return reason;
            (atFountain?fountainFrames:burstFrames).push(current.frameId);
            return null; // Recheck the new scan, objective and deadline at the top of the loop.
        }
        // A field accepted at the start of a leg can expire before its first input.
        // It can serve as a reference for a stationary recapture, never as permission to move.
        function stillAtEntry(frame,now) {
            return exploring && request.groundHandoff &&
                lateEntry(observation,began) && lateEntry(frame,now) &&
                frame.hud.health.max===initialHealth.max && frame.hud.health.current===initialHealth.current &&
                Math.hypot(frame.map.x-observation.map.x,frame.map.y-observation.map.y)<=1;
        }
        // Reacquire a slow, otherwise clear capture only while still on verified ground.
        async function refreshExpiredGround(reason,target) {
            if (reason!=='Fresh ground enemy scan required') return reason;
            var now=api.now(), reference=lastMeasured || (stillAtEntry(current,now) ? observation : null);
            var delayed=now-current.timestamp>1000;
            if (!reference || current.session!==request.session ||
                !matchingGroundScanIdentity(current,now) || measuredGroundIssue(current.hud) ||
                delayed && !lateEntry(current,now) ||
                !refreshableField(current,target) || current!==reference && (current.frameId<=reference.frameId ||
                    current.hud.captureStamp.capturedAt<=reference.hud.captureStamp.capturedAt))
                return reason;
            if (refreshFrames.length>=2) return 'Clear ground capture expired after passive refresh';
            if (now-began>=request.deadlineMs) return 'Navigation deadline reached before ground refresh';
            api.checkStop();
            var previous=current;
            current=await observe();
            now=api.now();
            if (!current || current.session!==request.session || !matchingGroundScanIdentity(current,now) ||
                current.frameId<=previous.frameId || current.hud.captureStamp.capturedAt<=previous.hud.captureStamp.capturedAt)
                return 'Fresh ground enemy scan required';
            refreshFrames.push(current.frameId);
            var issue=measuredGroundIssue(current.hud);
            if (issue) return issue;
            if (!refreshableField(current,target) || (!lastMeasured && !stillAtEntry(current,now)))
                return 'Ground refresh left the verified navigation scene';
            if (delayed && (!measuredField(request,current,now) ||
                    current.hud.health.max!==previous.hud.health.max || current.hud.health.current!==previous.hud.health.current ||
                    Math.hypot(current.map.x-previous.map.x,current.map.y-previous.map.y)>1))
                return 'Ground refresh left the verified navigation scene';
            return null;  // Restart the outer loop; heading, health, deadline and ground are checked on the replacement.
        }
        // The native adapter calls this after checking focus and releasing prior keys.
        // Only this exact error proves that an input was never dispatched.
        var withheld=null;
        var roadGuard=request.requireMeasuredGround ? function() {
            var now=api.now();
            if (now>=began+request.deadlineMs || groundScanStopReason(current,now)) {
                withheld=new Error('Navigation image expired before input');
                throw withheld;
            }
        } : null;
        async function recheckWithheld(error,target,decision) {
            // An OS error after starting a press must never cause an automatic replay.
            if (!withheld || error!==withheld) throw error;
            withheld=null;
            if (decision) {
                decision.status='rejected';
                decision.reason='ground_guard_withheld';
                decision.holdMs=0;
            }
            var now=api.now();
            if (now>=began+request.deadlineMs)return 'Navigation deadline reached';
            var expired=groundScanStopReason(current,now);
            if (!expired)throw error;
            return refreshExpiredGround(expired,target);
        }
        function lisaGrounded(current) {
            return !lisaObjective || !!(current&&current.hud&&current.hud.groundControls===true&&current.hud.climbing!==true);
        }
        function lisaUnsafe(current) {
            return lisaObjective && (!lisaGrounded(current)||((current.hud.enemyBars||[]).length>0&&
                !(typeof api.lisaNavigationEnemyAllowed==='function'&&api.lisaNavigationEnemyAllowed())));
        }
        function lisaUnsafeReason(current) {
            return lisaObjective && (current&&current.hud&&current.hud.climbing===true?'Lisa navigation refuses climbing':
                current&&current.hud&&current.hud.groundControls!==true?'Lisa navigation requires confirmed ground controls':
                'Enemy bar present during Lisa navigation');
        }
        var headingSamples=[];
        async function stop(reason) {
            if (useAdviser) api.gpuAdviserStopped(current,reason);
            var result={ status: 'stopped', reason: reason, nextWaypointIndex: waypointIndex, inputMs: totalInputMs, turns: turns, movements: movements, jumpRecoveries: jumpRecoveries, climbSteps:climbSteps, climbReleases:climbReleases };
            if (archTrack.length) result.archTrack=archTrack;
            if (roadViews.length) result.sideSteps=roadViews;
            if (thorns) result.thorns = thorns;
            if (pickups?.length) result.pickups=pickups;
            if (leftCounter) result.leftCounter=leftCounter;
            if (headingSamples.length) result.walkedHeadings=headingSamples;
            if (refreshFrames.length) result.passiveGroundRefreshFrames=refreshFrames.slice();
            if (fountainFrames.length) result.fountainRecheckFrames=fountainFrames.slice();
            if (burstFrames.length) result.burstRecheckFrames=burstFrames.slice();
            if (namedAccountRefresh) result.namedAccountRefresh=namedAccountRefresh;
            if (mapFixes.length) result.mapFixes=mapFixes;
            if (reason==='Clear ground capture expired after passive refresh')
                result.expiredGroundCapture={frameId:current.frameId,capturedAt:current.hud.captureStamp.capturedAt,checkedAt:api.now()};
            if(/health|stalled|deadline/i.test(reason)&&typeof api.pauseWorldInventory==='function') {
                current=await observe();
                if(await api.pauseWorldInventory()) {for(var pausePoll=0;pausePoll<4;pausePoll++){await api.sleep(500);current=await observe();result.pausedInventory=(current.ocr||[]).some(function(r){return /^(Food|Weapons|Artifacts|Character Development Items|Materials|Gadgets|Quest|Precious Items|Furnishings)$/.test(String(r.text||'').trim())&&r.x>100&&r.x<500&&r.y<80;});if(result.pausedInventory)break;}}
            }
            return result;
        }
        function hasTargetName(o,names) {
            var rows=o&&Array.isArray(o.ocr)?o.ocr:[];
            function inZone(r) { return r.x>=1150&&r.x<=1550&&r.y>=300&&r.y<=800; }
            if(rows.some(function(r){return names.indexOf(String(r.text||'').trim())>=0&&inZone(r);})) return true;
            if(names.indexOf('Temple of the Falcon')>=0||names.indexOf('Temple of the Wolf')>=0||names.indexOf('Temple of the Lion')>=0) {
                var heads=rows.filter(function(r){return String(r.text||'').trim()==='Temple of the'&&inZone(r);});
                var tails=rows.filter(function(r){return ['Falcon','Wolf','Lion'].indexOf(String(r.text||'').trim())>=0&&inZone(r);});
                var pairs=[];
                heads.forEach(function(a){tails.forEach(function(b){var gap=b.y-(a.y+a.height);if(Math.abs(a.x-b.x)<=30&&gap>=-15&&gap<=20)pairs.push([a,b]);});});
                return pairs.length===1;
            }
            return false;
        }
        function hasTargetF(o) {
            return !!(o&&o.hud&&o.hud.interact&&Array.isArray(o.ocr)&&o.ocr.some(function(r){return String(r.text||'').trim()==='F'&&r.x>=1080&&r.x<=1170&&r.y>=490&&r.y<=590;}));
        }
        function plausibleMap(o,target) {
            var p=o&&o.map;
            return !!(p&&p.map===target.map&&Number.isFinite(p.x)&&Number.isFinite(p.y)&&
                Math.hypot(target.x-p.x,target.y-p.y)<=150&&
                (!afterForward||Math.hypot(p.x-afterForward.x,p.y-afterForward.y)<=25));
        }
        if(['Defeat the nearby hilichurls','Clear out the nearby hilichurl camp'].indexOf(request.objective)>=0) {
            for(var resumePoll=0;resumePoll<6 && !current.hud.world && !current.hud.dialogueReady && !current.hud.choice;resumePoll++){api.checkStop();await api.sleep(350);current=await observe();}
        }
        var useAdviser=exploring && request.requireMeasuredGround===true && !!api.gpuAdviserUid &&
            (!request.expectedUid || request.expectedUid===api.gpuAdviserUid);
        try {
        for (var w = 0; w < request.waypoints.length; w++) {
            waypointIndex = w;
            var lastError=0, reversals=0, walkedHeading=null, probed=false, measuring=false;
            var triedAnotherView=false;
            var turnSource=null, lastTurnPixels=0;
            var target = request.waypoints[w];
            const byChest = target?.x === -1121.26 && target.y === 2047.11;
            if (useAdviser) api.setGpuAdviserWaypoint(target);
            var leavingDesk = w === 0 && api.stepSideways && !request.talkTo &&
                request.objective === 'Explore for Adventure Rank' && request.groundHandoff &&
                Math.hypot(target.x+920,target.y-2237) < 1;
            var restoreHorizon=!!api.resetCamera && towardEastRoad(request,target);
            var namedFinal = typeof request.talkTo === 'string' && w === request.waypoints.length - 1;
            while (true) {
                api.checkStop();
                if (api.now() - began >= request.deadlineMs) return stop('Navigation deadline reached');
                if (climbSteps >= 12 && current && current.hud && !current.hud.climbing) return stop('Navigation-wide climb hold limit reached');
                if(current && current.map===null && request.groundHandoff) {
                    if(await regainPosition(target))continue;
                    return stop('Minimap position not confirmed while stationary');
                }
                if (!safeTransientFrame(current)&&!statueHealingApproach(request,current)) return stop('Dialogue, objective, low-health, or missing navigation evidence');
                if(exploring&&!statueHealingApproach(request,current)&&current.hud.health&&current.hud.health.current/current.hud.health.max<0.85)return stop('Exploration health threshold reached');
                if(exploring&&current.hud.climbing&&climbReleases===0&&typeof api.releaseClimb==='function') {
                    var ch=current.hud,cp=ch.health;
                    var recentGround=afterForward&&afterForward.groundWitness;
                    if(reviewedClimbRelease(current,recentGround,api.now(),request.deadlineMs-(api.now()-began),
                        request.requireMeasuredGround?afterForward&&afterForward.groundWitnessAt:undefined)) {
                        var entryHealth=cp.current,recoverySession=current.session,mount=current;
                        var recoveryStart=api.now();await api.releaseClimb();var releasedAt=api.now();totalInputMs+=releasedAt-recoveryStart;climbReleases++;
                        await api.sleep(250);var landed=await observe(),landedCheckedAt=api.now();await api.sleep(700);current=await observe();
                        var recovered=settledClimbLanding(landed,recoverySession,entryHealth,api.now())&&settledClimbLanding(current,recoverySession,entryHealth,api.now())&&current.frameId>landed.frameId&&current.timestamp-landed.timestamp>=700&&Math.hypot(current.map.x-landed.map.x,current.map.y-landed.map.y)<=.5;
                        // Validate each landing capture when received; the first
                        // frame may age during the required second-frame settling.
                        if(request.requireMeasuredGround) recovered=recovered&&
                            groundScanStopReason(landed,landedCheckedAt)===null&&groundScanStopReason(current,api.now())===null;
                        // Both post-detach captures must be new. On a partial-HP low mount they must
                        // independently show unchanged health and a landing beside the original wall.
                        if(request.requireMeasuredGround&&recovered){
                            recovered=landed.frameId>mount.frameId&&landed.hud.captureStamp.capturedAt>=releasedAt&&
                                current.hud.captureStamp.capturedAt-landed.hud.captureStamp.capturedAt>=700;
                            if(entryHealth<cp.max)recovered=recovered&&[landed,current].every(function(o){
                                return !o.fastSample&&!o.mapPositionInherited&&!o.hud.loading&&!o.hud.unknownHud&&
                                    o.hud.health.current===entryHealth&&Math.hypot(o.map.x-mount.map.x,o.map.y-mount.map.y)<=2;
                            });
                        }
                        var recoveryResult=await stop(recovered?'Incidental climb recovered; inspect alternate path':'Climb release did not prove settled ground');
                        recoveryResult.groundRecovered=recovered;recoveryResult.recoveryFrames=[landed.frameId,current.frameId];recoveryResult.fieldFrameId=current.frameId;recoveryResult.fieldHealth=current.hud.health;return recoveryResult;
                    }
                }
                // A qualified release always returns stopped; every other state keeps the original scan gate.
                if (request.requireMeasuredGround && current.hud.world) {
                    if (current.session!==request.session) return stop('Fresh ground enemy scan required');
                    if (current.hud.cameraInsideCharacter) {
                        if (tiltedAtChest || !api.clearCamera) return stop('Kaeya cannot see the road');
                        tiltedAtChest = true;
                        const betterView = await api.clearCamera(current,observe);
                        if (!betterView) return stop('Cannot free the camera here');
                        current = betterView;
                        continue;
                    }
                    var groundStop = groundScanStopReason(current, api.now());
                    if (groundStop) {
                        groundStop=groundStop==='Ground enemy scan did not establish clear ground'?
                            await refreshFlickeringScene(groundStop,target):await refreshExpiredGround(groundStop,target);
                        if (groundStop && !triedAnotherView) {
                            var detour=await recoverRoadView(api,observe,request,current,lastMeasured,target,
                                                         began+request.deadlineMs,turnSource===lastMeasured);
                            if(detour){
                                // A flicker can disappear on the second image. Allow one more
                                // pair in that case, still with at most one actual detour.
                                triedAnotherView=roadViews.length!==0||!detour.proof.clearedWhileStill;
                                roadViews.push(detour.proof);
                                turns+=detour.proof.turns;
                                movements+=detour.proof.steps.length;
                                totalInputMs+=detour.proof.inputMs;
                                turnSource=walkedHeading=null;
                                measuring=false;
                                current=detour.field;
                                groundStop=null;
                                if(detour.error){
                                    detour.proof.reason=detour.error;
                                    groundStop=groundScanStopReason(current,api.now())||detour.error;
                                } else {
                                    if(detour.proof.steps.length)afterForward=null;
                                }
                            }
                        }
                        if (groundStop) return stop(groundStop);
                        continue;
                    }
                    if (current.hud.climbing) return stop('Exploration left measured ground');
                }
                if(guildObjective&&(current.hud.groundControls!==true||current.hud.climbing||(current.hud.enemyBars||[]).length))
                    return stop('Guild approach requires safe grounded travel');
                if(lisaUnsafe(current)) return stop(lisaUnsafeReason(current));
                for (var transientRetry=0; transientRetry<2 && (!validHealth(current.hud.health) ||
                    (!navigationObjective(current) && !hasNewQuestToast(current))); transientRetry++) {
                    if (api.now()-began>=request.deadlineMs) return stop('Navigation deadline reached during evidence retry');
                    await api.sleep(180); api.checkStop(); current=await observe();
                    if (!safeTransientFrame(current)&&!statueHealingApproach(request,current))
                        return stop('Dialogue, objective, low-health, or missing navigation evidence');
                }
                if (!validHealth(current.hud.health)) return stop('Fresh health evidence unavailable');
                if (api.now()-began>=request.deadlineMs) return stop('Navigation deadline reached during evidence retry');
                if (!current.hud.world) return stop('Dialogue, objective, low-health, or missing navigation evidence');
                if (!navigationObjective(current)) {
                    if (!hasNewQuestToast(current)) return stop('Expected objective not visible');
                    var toastDeadline = Math.min(api.now() + 8000, began + request.deadlineMs);
                    while (!navigationObjective(current)) {
                        api.checkStop();
                        if (!safeToastWorld(current)) return stop('Unsafe state while waiting for New Quest toast');
                        if (!hasNewQuestToast(current) && hasObjectiveText(current)) return stop('New Quest toast cleared with unrelated objective');
                        var toastWait = toastDeadline - api.now();
                        if (toastWait <= 0) return stop('New Quest toast did not clear');
                        await api.sleep(Math.min(350, toastWait));
                        current = await observe();
                        if (!safeToastWorld(current)) return stop('Unsafe state while waiting for New Quest toast');
                    }
                    if (api.now() - began >= request.deadlineMs) return stop('Navigation deadline reached');
                }
                if (!current.map || !current.hud.world || current.hud.objectiveChanged || (current.hud.lowHealth || !validHealth(current.hud.health) || current.hud.health.current/current.hud.health.max<0.6)&&!statueHealingApproach(request,current))
                    return stop('Dialogue, objective, low-health, or missing navigation evidence');
                if (!navigationObjective(current)) return stop('Expected objective not visible');
                if (!validHealth(current.hud.health)) return stop('Fresh health evidence unavailable');
                if (!validHealth(initialHealth)) initialHealth = current.hud.health;
                if (initialHealth.current - current.hud.health.current > initialHealth.max * 0.1) return stop('Health dropped more than 10% of maximum during mission');
                for(var coordinateRetry=0;coordinateRetry<2&&!plausibleMap(current,target);coordinateRetry++) {
                    if(request.deadlineMs-(api.now()-began)<180) return stop('Navigation deadline reached during map coordinate retry');
                    await api.sleep(180);api.checkStop();var coordinateFrame=await observe();
                    if(lisaUnsafe(coordinateFrame)) return stop(lisaUnsafeReason(coordinateFrame));
                    if((!safeTransientFrame(coordinateFrame)||!coordinateFrame.hud.world||!validHealth(coordinateFrame.hud.health)||coordinateFrame.hud.health.current/coordinateFrame.hud.health.max<0.6)&&!statueHealingApproach(request,coordinateFrame))
                        return stop('Unsafe HUD during map coordinate retry');
                    if(!navigationObjective(coordinateFrame)) return stop('Objective changed during map coordinate retry');
                    if(initialHealth.current-coordinateFrame.hud.health.current>initialHealth.max*0.1)
                        return stop('Health dropped more than 10% during map coordinate retry');
                    current=coordinateFrame;
                }
                // Coordinate retries can replace the starting frame. Check the final image before any route input.
                if (request.requireMeasuredGround) {
                    var scanCheckedAt = api.now();
                    if (current.session!==request.session) return stop('Fresh ground enemy scan required');
                    var scanStop = groundScanStopReason(current, scanCheckedAt);
                    if (scanStop) {
                        scanStop=await refreshExpiredGround(scanStop,target);
                        if (scanStop) return stop(scanStop);
                        continue;
                    }
                    if (current.session===request.session) lastMeasured=current;
                }
                if(!plausibleMap(current,target)) {
                    if(current&&current.map&&current.map.map!==target.map) return stop('Waypoint map does not match current map');
                    if(afterForward&&current&&current.map&&Math.hypot(current.map.x-afterForward.x,current.map.y-afterForward.y)>25) return stop('Map position jumped');
                    return stop('Waypoint farther than the allowed local segment');
                }
                // Only the original final waypoint can stop early at the requested, aligned F prompt.
                var namedDistance = namedFinal ? Math.hypot(current.map.x-target.x,current.map.y-target.y) : Infinity;
                var namedSelected = namedFinal && namedNpcPrompt(current, request.talkTo).selected;
                if (namedFinal && (namedSelected || namedDistance <= 5)) {
                    var unsafeApproach='Named NPC approach requires fresh same-account safe ground';
                    if (current.session !== request.session ||
                        current.map.map !== target.map || current.hud.world !== true || current.hud.groundControls !== true ||
                        current.hud.climbing || current.hud.unknownHud || current.hud.loading || current.hud.lowHealth ||
                        current.hud.auto || current.hud.choice || current.hud.dialogueReady || current.hud.journal ||
                        current.hud.bigMap || current.hud.tutorialStep || !validHealth(current.hud.health) ||
                        current.hud.health.current/current.hud.health.max < .6)
                        return stop(unsafeApproach);
                    var approachStop = groundScanStopReason(current,api.now());
                    if (approachStop) return stop(approachStop);
                    if (!namedDialogueAccount(current,request.expectedUid)) {
                        // OCR can report the same ID with different bounding boxes.
                        // Look again without input. Require a unique read on the new
                        // image before re-evaluating arrival at the same NPC.
                        if (!namedSelected || namedDistance>5 || namedAccountRefresh ||
                            !namedDialogueAccount(current,request.expectedUid,2))
                            return stop(unsafeApproach);
                        if (api.now()+150>=began+request.deadlineMs)return stop('Navigation deadline reached');
                        api.checkStop();
                        await api.sleep(150);
                        api.checkStop();
                        var again=await observe();
                        namedAccountRefresh=[current.frameId,again&&again.frameId];
                        if (!relookField(again,request,api.now(),false) || again.frameId<=current.frameId ||
                            again.hud.captureStamp.capturedAt<=current.hud.captureStamp.capturedAt ||
                            Math.hypot(again.map.x-current.map.x,again.map.y-current.map.y)>.6 ||
                            groundScanStopReason(again,api.now()) || !namedNpcPrompt(again,request.talkTo).selected)
                            return stop(unsafeApproach);
                        current=again;
                        continue;
                    }
                    if (namedSelected) { afterForward=null; stalled=0; break; }
                }
                if(current.hud.interact&&request.objective==='Enter the Knights of Favonius Headquarters') return stop('Interaction available');
                // An incidental NPC prompt does not end a free-exploration departure.
                if(!exploring&&!namedFinal&&guildObjective&&hasTargetF(current)&&hasTargetName(current,[request.objective==='Offer the Anemoculus to the Statue'?'Statue of The Seven':request.objective==='Speak to Lynn'?'Lynn':request.objective==='Talk to the informant'?'Vile':/^(?:Talk to Kaeya(?: at the meeting spot)?|Report to Kaeya)$/.test(request.objective)?'Kaeya':request.objective==="Go to the Adventurers' Guild and listen to their report"?'Cyrus':request.objective==='Talk to Wagner the blacksmith'?'Wagner':'Katheryne']))return stop('Town quest interaction available');
                if(!namedFinal&&hasTargetF(current)&&['Talk to Amber','Talk to Kaeya','Talk to Lisa'].indexOf(request.objective)>=0&&hasTargetName(current,[request.objective.slice(8)])) return stop('Interaction available');
                if(hasTargetF(current)&&request.objective==='Enter the temple'&&hasTargetName(current,['Temple of the Falcon','Temple of the Wolf','Temple of the Lion'])) return stop('Interaction available');
                if(current.hud.climbing) {
                    if(['Go to the Knights of Favonius Headquarters','Enter the Knights of Favonius Headquarters'].indexOf(request.objective)>=0) return stop('Unexpected climbing on headquarters approach');
                    var cityWallRetreat=request.objective==='Go to the location designated by Amber' &&
                        Math.hypot(current.map.x+849.9,current.map.y-2285)<4 && target.x<=-860;
                    if(cityWallRetreat) {
                        if(climbReleases>=1 || !api.releaseClimb) return stop('City wall retreat did not clear climbing');
                        if(request.deadlineMs-(api.now()-began)<1000) return stop('Navigation deadline reached before wall retreat');
                        var retreatStart=api.now();await api.releaseClimb();totalInputMs+=api.now()-retreatStart;
                        climbReleases++;afterForward=null;stalled=0;current=await observe();continue;
                    }
                    var verifiedCliff=(request.objective==='Defeat the nearby hilichurls' && Math.hypot(current.map.x+1128.5,current.map.y-2217)<5) ||
                        (request.objective==='Clear out the nearby hilichurl camp' &&
                            (Math.hypot(current.map.x+1154.8,current.map.y-2429.3)<5 || Math.hypot(current.map.x+1117.1,current.map.y-2203.8)<5));
                    if(climbLimit===null) {
                        climbIsVerified=verifiedCliff;
                        climbLimit=climbIsVerified?(request.objective==='Clear out the nearby hilichurl camp'?6:12):6;
                    }
                    if(climbIsVerified && climbEpisodeSteps>=climbLimit) return stop('Bounded cliff climb did not reach the top');
                    if(!climbIsVerified && climbSteps>=12) return stop('Navigation-wide climb hold limit reached');
                    if(climbEpisodeSteps>=climbLimit) return stop(climbIsVerified?'Bounded cliff climb did not reach the top':'Bounded ledge climb did not reach the top');
                    if(request.deadlineMs-(api.now()-began)<1000) return stop('Navigation deadline reached before ledge recovery');
                    var climbStart=api.now();await api.forward(800);totalInputMs+=api.now()-climbStart;climbSteps++;climbEpisodeSteps++;await api.sleep(200);current=await observe();afterForward=null;stalled=0;continue;
                }
                // A fresh non-climbing observation ends the current ledge episode;
                // the request-wide counter remains so repeated ledges stay bounded.
                climbLimit=null;climbEpisodeSteps=0;climbIsVerified=false;
                if (request.objective === 'Defeat the nearby hilichurls' && Math.hypot(current.map.x+1148,current.map.y-2193)<40 && current.hud.enemyBars && current.hud.enemyBars.length) return stop('Enemy acquired');
                if (request.objective === 'Clear out the nearby hilichurl camp' && current.hud.enemyBars && current.hud.enemyBars.length) return stop('Enemy acquired');
                if (current.map.map !== target.map) return stop('Waypoint map does not match current map');
                var distance = Math.hypot(target.x - current.map.x, target.y - current.map.y);
                var investigating = clean(request.objective) === clean('Investigate what Paimon has found');
                if (investigating && current.hud.interact) return stop('Interaction available');
                var arrivalRadius=(statueHealingApproach(request,current)||request.objective==='Offer the Anemoculus to the Statue'||request.objective==='Talk to the informant'||request.objective==='Speak to Lynn'||request.objective==='Give the Chicken-Mushroom Skewer to Lynn')?0.5:guildObjective?2:request.objective==='Clear out the nearby hilichurl camp'?3:
                    ['Go to the Knights of Favonius Headquarters','Enter the Knights of Favonius Headquarters','Talk to Amber','Talk to Kaeya','Talk to Lisa','Enter the temple'].indexOf(request.objective)>=0?2:5;
                // Leave room for the base of the lake statue.
                if (arrivalRadius === .5 && target.x === -1323.47 && target.y === 2566.12 &&
                    statueHealingApproach(request, current)) arrivalRadius = 2.5;
                // Leave 0.25 map units for localization jitter during the independent arrival checks.
                // Also walk within reach of an item at the last waypoint.
                if ((request.groundHandoff || pickups) && w === request.waypoints.length - 1)
                    arrivalRadius = Math.min(arrivalRadius, 1.75);
                if (namedFinal) arrivalRadius = Math.min(arrivalRadius, .75);
                if (distance > 150) return stop('Waypoint farther than the allowed local segment');
                if (afterForward) {
                    var moved = Math.hypot(current.map.x - afterForward.x, current.map.y - afterForward.y);
                    if (moved > 25) return stop('Map position jumped');
                    if (measuring) {
                        var along=bearing(afterForward,current.map);
                        var closer=Math.hypot(afterForward.x-target.x,afterForward.y-target.y)-distance;
                        var agrees=walkedHeading===null || Math.abs((along-walkedHeading+540)%360-180)<=12;
                        // On the final approach, a useful step may be shorter than one map unit.
                        var minimum=Math.hypot(afterForward.x-target.x,afterForward.y-target.y)<=4 ? .5:1;
                        var useful=moved>=minimum && moved<=4 && closer/moved>=.8 && agrees;
                        walkedHeading=useful ? along : null;
                        headingSamples.push({from:afterForward.groundWitness.frameId,to:current.frameId,
                            measured:along,minimap:current.map.cameraAngle,moved:moved,closer:closer,used:useful});
                        measuring=false;
                    }
                }
                if (leavingDesk && !leftCounter && api.now()+7000 < began+request.deadlineMs) {
                    try {
                        var reason = await stepOutOfBooth(target);
                        if (!reason && leftCounter) continue;
                    } catch (error) {
                        reason = await recheckWithheld(error,target);
                        if (!reason) continue;
                    }
                    if (reason) return stop(reason);
                }
                // Middle click centers the view behind Kaeya. Let him take
                // his first ordinary step into the meadow to face away
                // from the city before restoring his view of the horizon.
                if (restoreHorizon && afterForward && moved >= 0.5) {
                    restoreHorizon = false;
                    var fromBridge = Math.hypot(afterForward.x + 1052.1, afterForward.y - 2171.9) <= 5;
                    var towardMeadow = bearing(afterForward,current.map) - bearing(afterForward,target);
                    if (fromBridge && moved <= 6 && Math.abs(signedHeading(towardMeadow)) <= 20 &&
                        !current.hud.interact && measuredField(request,current,api.now()) &&
                        began + request.deadlineMs - api.now() >= 2000) {
                        var problem;
                        try {
                            problem = await lookOutFromBridge();
                        } catch (error) {
                            problem = await recheckWithheld(error,target);
                        }
                        if (problem) return stop(problem);
                        continue;
                    }
                }
                if (waitingForLoot) confirmLoot();
                if (pickups && current.hud.interact) {
                    try {
                        if (await collectIfSelected()) continue;
                    } catch (error) {
                        var reason = await recheckWithheld(error,target);
                        if (reason) return stop(reason);
                        continue;
                    }
                }
                // From here Amber can shoot from outside the burning grass.
                // Keep walking toward the chest as he gets onto the ledge. Short
                // steps toward a firing position left Kaeya hanging on the rock.
                if (byChest && exploring && request.burnThorns && pickups && !thorns &&
                    current.hud.groundControls && distance <= 5.5) {
                    const aimUntil = Math.min(began + request.deadlineMs - 6500, api.now() + 25000);
                    if (aimUntil - api.now() >= 19500) {
                        const attempt = await api.burnThorns(current, observe, aimUntil,
                            o => namedDialogueAccount(o, request.expectedUid),
                            o => !o.hud.interact && measuredField(request, o, api.now()));

                        current = attempt.view;
                        thorns = attempt.shot;
                        totalInputMs += attempt.inputMs;
                        if (attempt.problem) return stop(attempt.problem);
                        continue;
                    }
                }
                if ((!investigating || namedFinal) && distance <= arrivalRadius) { afterForward = null; stalled = 0; break; }
                if (afterForward) {
                    stalled = moved < afterForward.minProgress ? stalled + 1 : 0; afterForward = null;
                    if (stalled >= 3) {
                        if(lisaObjective) return stop('Lisa navigation disables jump recovery');
                        var crystalStep = clean(request.objective) === clean('Investigate what Paimon has found') && distance < 12 &&
                            current.hud.objectives.some(function (s) { return /Higher\s+[1-9]m/i.test(s); });
                        var verifiedRoadLedge=request.objective==='Defeat the nearby hilichurls' && distance<30 && Math.hypot(current.map.x+1161,current.map.y-2400)<4;
                        var amberStoneBase=request.objective==='Talk to Amber'&&distance<12&&current.hud.climbing!==true&&current.hud.groundControls===true&&
                            Math.hypot(current.map.x+1159.818,current.map.y-2137.488)<=2;
                        if ((!crystalStep && !verifiedRoadLedge&&!amberStoneBase) || jumpRecoveries >= 1) return stop('Map coordinates stalled');
                        if (request.deadlineMs - (api.now() - began) < 1000) return stop('Navigation deadline reached before recovery');
                        var jumpStart = api.now(); await api.keyPress('VK_SPACE'); await api.sleep(100); await api.forward(500);
                        totalInputMs += api.now() - jumpStart; jumpRecoveries++; movements++; stalled = 0;
                        await api.sleep(150); current = await observe(); continue;
                    }
                }
                var angle = current.map.cameraAngle;
                if (!Number.isFinite(angle)) return stop('Fresh camera orientation unavailable');
                var markerApproach = investigating && distance < 15;
                if (markerApproach && !current.hud.worldMarker) return stop('Unique crystal marker unavailable');
                var markerError = markerApproach ? current.hud.worldMarker.x - 960 : 0;
                var guide=exploring&&request.groundHandoff&&request.requireMeasuredGround&&!namedFinal&&
                    archCenterAhead(current.map,target);
                var aim=guide||target;
                var diff = markerApproach ? -markerError * 0.08 : waypointHeadingError(current.map,aim);
                // Shop icons can obscure the minimap cone on the surveyed guild street.
                // After repeated reversals take one short probe, then verify displacement
                // on every step. Turns still use the native deadline and convergence limit.
                var street=exploring && request.requireMeasuredGround && !namedFinal && !current.hud.interact &&
                    current.hud.groundControls && !current.fastSample && !current.mapPositionInherited &&
                    onSurveyedStreet(current.map) && onSurveyedStreet(target);
                if(!street)walkedHeading=null;
                if(walkedHeading!==null)diff=(walkedHeading-bearing(current.map,aim)+540)%360-180;
                // After two stationary turns fail to align, check the movement
                // of the view cone. Keep a heading measured by walking if available.
                var verifyHeading=turnAttempts>=2&&Math.abs(diff)>8&&turnSource&&
                    request.groundHandoff&&current.map.map==='Teyvat'&&
                    walkedHeading===null&&exploring&&request.requireMeasuredGround&&!namedFinal&&
                    typeof api.headingAfterTurn==='function'&&
                    ![turnSource,current].some(f=>f.fastSample||f.mapPositionInherited)&&
                    Math.hypot(current.map.x-turnSource.map.x,current.map.y-turnSource.map.y)<.10;
                if(verifyHeading){
                    var reading=api.headingAfterTurn(turnSource,current,lastTurnPixels);
                    var expiredScan=groundScanStopReason(current,api.now());
                    if(expiredScan){
                        expiredScan=await refreshExpiredGround(expiredScan,target);
                        if(expiredScan)return stop(expiredScan);
                        continue;
                    }
                    if(reading&&Number.isFinite(reading.yaw)&&reading.yaw>=0&&reading.yaw<360){
                        diff=(reading.yaw-bearing(current.map,aim)+540)%360-180;
                    }
                }
                turnSource=null;
                // Count reversals in the chosen heading. An intermittent view-cone
                // reading can also oscillate. Reset as soon as it actually aligns.
                if(Math.abs(diff)<=8 || Math.abs(diff)>40 || !street || !turnAttempts)reversals=0;
                else if(diff*lastError<0 && Math.abs(lastError)<40)reversals++;
                lastError=diff;
                var probe=street && !probed && reversals>=3 && !stalled;
                if(probe){probed=true;diff=0;}
                var magnitude = Math.abs(diff);
                if (magnitude > (/^Talk to Kaeya/.test(request.objective)?3:8)) {
                    if (turnAttempts >= 16) return stop('Camera did not converge');
                    if(lisaUnsafe(current)) return stop(lisaUnsafeReason(current));
                    // A patrol may have measured a different turn rate from its own game frames.
                    // Keep the normal rate for special guides, quest turns and obstacle recovery.
                    var calibration=useAdviser&&!guide&&!stalled&&current.hud.groundControls&&
                        !current.fastSample&&!current.mapPositionInherited ? api.cameraPixelsPerDegree : null;
                    var pixels=walkedHeading===null ? navigationTurnPixels(diff,calibration)
                        : Math.max(-350,Math.min(350,Math.round(-10*diff)));
                    var rotateStart = api.now();
                    try {
                        await api.rotate(pixels,roadGuard);
                    } catch (turnError) {
                        var turnStop=await recheckWithheld(turnError,target);
                        if (turnStop)return stop(turnStop);
                        continue;
                    }
                    turnAttempts++;
                    turnSource=current;lastTurnPixels=pixels;
                    if(walkedHeading!==null)walkedHeading=normalize(walkedHeading+pixels/10);
                    totalInputMs += api.now() - rotateStart; turns++;
                    await api.sleep(180); current = await observe(); continue;
                }
                turnAttempts = 0;
                var held = Math.floor(Math.min(request.objective==='Talk to the informant'&&distance<3?100:markerApproach || distance < 10 ? 250 : 800, request.deadlineMs - (api.now() - began)));
                var travelHeld = travelHoldMs(request.objective, distance, arrivalRadius, request.deadlineMs - (api.now() - began));
                if (travelHeld !== null) held = travelHeld;
                // A short tap can animate a step without measurable travel. On verified
                // ground give the next attempt enough time to move, within the same retry budget.
                if (exploring && request.requireMeasuredGround && stalled>0 && !namedFinal &&
                    !current.hud.interact && current.hud.groundControls && distance-arrivalRadius<2) {
                    held=Math.min(request.deadlineMs-(api.now()-began), Math.max(held, stalled===1 ? 180 : 250));
                }
                // Slow the last few units, including quest routes that normally use fixed holds.
                if (namedFinal && namedDistance <= 5)
                    held = Math.min(held, Math.max(60, Math.floor((distance-arrivalRadius)/6*1000)));
                measuring=probe || walkedHeading!==null;
                if(measuring){
                    // A 100 ms probe on this street advanced 0.36 units, too
                    // little to distinguish the heading from minimap noise.
                    // Allow the same 250 ms step used for a short stalled tap.
                    held=Math.min(400,Math.max(250,held),Math.floor(request.deadlineMs-(api.now()-began)));
                }
                if(guide)held=Math.min(400,held);
                if (held <= 0) return stop('Navigation deadline reached');
                if(exploring&&typeof api.releaseClimb==='function'&&current.hud.groundControls&&!current.hud.climbing&&request.deadlineMs-(api.now()-began)<held+climbRecoveryMs) return stop('Navigation stopped before movement to reserve incidental-climb recovery time');
                if(lisaUnsafe(current)) return stop(lisaUnsafeReason(current));
                // The GPU may shorten this particular approved forward hold. Rotation, recovery and other input remain native.
                var stream=null;
                // An expiring 291 ms GPU pulse left him hanging on this rock.
                // Use BetterGI's usual full step as he goes over the edge.
                const mountingRock = byChest && Math.hypot(current.map.x+1128,current.map.y-2048.5) <= 5;
                if (!mountingRock && useAdviser && !measuring && stalled===0 && current.session===request.session &&
                    current.hud.groundControls===true && !current.hud.climbing && !current.mapPositionInherited &&
                    !current.hud.interact && !current.hud.loading && !current.hud.unknownHud && !current.hud.swimming &&
                    !current.hud.choice && !current.hud.dialogueReady && !current.hud.tutorialStep && !current.hud.auto &&
                    !current.hud.bigMap && !current.hud.journal && !namedFinal && !markerApproach &&
                    namedDialogueAccount(current,api.gpuAdviserUid) && groundScanStopReason(current,api.now())===null) {
                    const next = request.waypoints[w+1];
                    if (held < 800 && next && !guide && !street && arrivalRadius === 2 &&
                        !request.fightOnContact && !request.collectLoot && !request.talkTo &&
                        roomForStride(current.map, target, next)) {
                        held = travelHoldMs(request.objective, distance, arrivalRadius - 1,
                            request.deadlineMs - (api.now() - began));
                        if (!held) return stop('Navigation deadline reached');
                    }
                    stream={frame:current,target:target,nativeMs:held,routeDeadline:began+request.deadlineMs};
                    // Start each pair of steps from a settled observation.
                    stream.onOpenBridge=api.overlapBridgeReads===true&&held===800&&distance>=20&&
                        !guide&&!request.talkTo&&!request.fightOnContact&&request.expectedUid===api.gpuAdviserUid&&
                        !(current.timings&&current.timings.duringMovement)&&onBridge(current.map)&&onBridge(target);
                    held=api.gpuAdvisedForwardMs(current,target,held,stream);
                    var adviceScan=groundScanStopReason(current,api.now());
                    if (adviceScan) {
                        adviceScan=await refreshExpiredGround(adviceScan,target);
                        if (adviceScan) return stop(adviceScan);
                        continue;
                    }
                    if (api.now()-began+held>request.deadlineMs)
                        return stop('Measured navigation frame expired before forward');
                }
                var inputStarted=api.now(),actualHeld;
                try {
                    actualHeld=await api.forward(held,stream,roadGuard);
                } catch(error) {
                    var heldStop=await recheckWithheld(error,target,stream&&stream.entryDecision);
                    if (heldStop)return stop(heldStop);
                    continue;
                }
                if(guide)archTrack.push({frameId:current.frameId,along:guide.distanceAlong,left:guide.offset});
                afterForward = { x: current.map.x, y: current.map.y, minProgress: travelHeld === null ? 0.5 : Math.min(0.5, held / 1000), groundWitness: current.hud.groundControls&&!current.hud.climbing?current:null, groundWitnessAt: request.requireMeasuredGround?scanCheckedAt:null };
                if(stream && Number.isFinite(actualHeld)){
                    afterForward.minProgress=Math.min(0.5,actualHeld/1000);
                    totalInputMs+=actualHeld;
                } else totalInputMs+=api.now()-inputStarted;
                movements++;
                if(stream&&stream.earlyRead&&distance>=17&&!guide&&!request.talkTo&&!request.fightOnContact&&
                    request.expectedUid===api.gpuAdviserUid){
                    var step=stream.earlyRead;
                    if(step.compare){
                        // Assign only eligible steps so both arms walk the same kinds of road.
                        step.assigned=Math.random()<.5?'early':'regular';
                        if(step.assigned==='regular'){
                            await api.sleep(150);
                            current=await observe();
                            step.controlFrame=current.frameId;
                            continue;
                        }
                    }
                    stream.acceptEarlyPosition=position=>straightAdvance(position,stream)&&(!step.duringMovement||onBridge(position));
                    current=await observe(stream);
                    if(current.timings&&(current.timings.afterRelease||current.timings.duringMovement)){
                        step.observedFrame=current.frameId;
                        if(!stillStraight(current,stream,request,api.now())||!navigationObjective(current)){
                            // Stop on a threat or changed game state. Never mask it
                            // by waiting for a more favorable image.
                            var hud=current.hud||{};
                            if((hud.enemyBars||[]).length||hud.hostileDirectionArrow||
                                hud.enemyBarObservation&&hud.enemyBarObservation.state==='threat')
                                return stop(groundScanStopReason(current,api.now())||'Threat after key release');
                            if(current.session!==request.session||hud.lowHealth||hud.objectiveChanged||
                                hud.health&&hud.health.current<stream.frame.hud.health.current)
                                return stop('Game state changed during forward step');

                            api.checkStop();
                            var wait=step.keyUpAt+150-api.now();
                            if(wait>0)await api.sleep(wait);
                            api.checkStop();
                            current=await observe();
                            step.settledFrame=current.frameId;
                            if(!namedDialogueAccount(current,request.expectedUid))
                                return stop('Account not confirmed after forward step');
                        }
                    }
                }else{
                    if(stream && typeof api.settleAfterForward==='function')await api.settleAfterForward(stream,150);
                    else await api.sleep(150);
                    current=await observe();
                }
            }
        }
        var arrival={ status: 'arrived', nextWaypointIndex: request.waypoints.length, inputMs: totalInputMs, turns: turns, movements: movements, jumpRecoveries: jumpRecoveries, climbSteps:climbSteps, climbReleases:climbReleases };
        if (archTrack.length) arrival.archTrack=archTrack;
        if (roadViews.length) arrival.sideSteps=roadViews;
        if (thorns) arrival.thorns = thorns;
        if (pickups?.length) arrival.pickups=pickups;
        if (leftCounter) arrival.leftCounter=leftCounter;
        if (headingSamples.length) arrival.walkedHeadings=headingSamples;
        if (refreshFrames.length) arrival.passiveGroundRefreshFrames=refreshFrames.slice();
        if (fountainFrames.length) arrival.fountainRecheckFrames=fountainFrames.slice();
        if (burstFrames.length) arrival.burstRecheckFrames=burstFrames.slice();
        if (namedAccountRefresh) arrival.namedAccountRefresh=namedAccountRefresh;
        if (mapFixes.length) arrival.mapFixes=mapFixes;
        return arrival;
        } finally {
            if (useAdviser) api.setGpuAdviserWaypoint(null);
        }
    }
    function selectDialogueChoice(current) {
        if (!current.hud.choice) return null;
        if (actTwoAmberFinalChoice(current.ocr)) return '...Go!';
        var rows = current.ocr || [], speakers = ['Amber', 'Paimon', 'Jean', 'Lisa', 'Kaeya', 'Venti', 'Katheryne', 'Wagner', 'Marjorie', 'Cyrus', 'Vile', 'Lynn', 'Jack', 'Otto', 'Farrah', 'Knight of Favonius'];
        var known = rows.some(function (r) { return speakers.indexOf(r.text.trim()) >= 0 && r.x > 600 && r.x < 1200 && r.y >= 830 && r.y < 900; });
        if(!known)known=rows.some(function(r){return r.text==='yrus'&&r.x>=900&&r.x<=1000&&r.y>=850&&r.y<=880;})&&rows.some(function(r){return r.text==="Branch Master, Adventurers' Guild"&&r.x>=740&&r.x<=800&&r.y>=890&&r.y<=920;});
        var options = rows.filter(function (r) { return r.x > 1000 && r.x < 1800 && r.y > 430 && r.y < 830 && r.text.trim().length > 6; }).sort(function (a,b) { return a.y-b.y || a.x-b.x; });
        var allowed = ["Good thing the dragon didn't notice", "Is talking to dragons normal?"];
        if (options.length < 1 || options.length > 8) return null;
        if (options.some(function (r) { return /purchase|buy|spend|primogem|genesis crystal|intertwined fate|acquaint fate|delete|discard|consume|exchange|resin|pay\b/i.test(r.text); })) return null;
        if(rows.some(function(r){return r.text==='Sara'&&r.x>800&&r.x<1100&&r.y>830&&r.y<900;})){
            var food=options.filter(function(r){return r.text==='Can I get food to-go?';});return food.length===1?food[0].text:null;
        }
        var preferred = options.filter(function (r) { return allowed.indexOf(r.text.trim()) >= 0; });
        if (preferred.length === 1) return preferred[0].text.trim();
        if (!known) return null;
        return options[0].text.trim();
    }
    // Only a uniquely labeled farewell is authorized by a named waypoint conversation.
    function namedMenuOptions(current) {
        return (current.ocr || []).filter(r=>r.x>1000 && r.x<1800 && r.y>430 && r.y<820 && /[A-Za-z]/.test(r.text));
    }
    function pointerFarewell(frame,request,now) {
        if(!frame||!frame.hud||frame.hud.world!==false||frame.hud.health||frame.hud.journal||frame.hud.bigMap||
           frame.hud.tutorialStep||frame.session!==request.session||!Number.isInteger(frame.frameId)||
           !Number.isFinite(frame.timestamp)||now<frame.timestamp||now-frame.timestamp>1000||
           !namedDialogueAccount(frame,request.expectedUid))return null;
        var rows=namedMenuOptions(frame).sort((a,b)=>a.y-b.y);
        var label=namedFarewell(frame,request.talkTo,rows);
        return label?{label:label,signature:JSON.stringify(rows.map(r=>r.text.trim()))}:null;
    }
    function namedFarewell(current, name, options) {
        if (current.hud.choice !== true || current.hud.auto !== true || current.map !== null ||
            !namedSpeakerVisible(current, name)) return null;
        var matches = options.filter(function(r) { return /^(Goodbye|Farewell|See you|Bye)[.!]?$/i.test(r.text.trim()); });
        return matches.length === 1 ? matches[0].text.trim() : null;
    }
    // The game can hide Auto during its keyboard-choice tutorial. Match the named scene and
    // the actual three pieces of UI evidence: the tutorial, option rows, and aligned F marker.
    // Verify the speaker, title and complete greeting or farewell before resuming dialogue.
    function guildLine(o,request,now,closing) {
        var h=o&&o.hud,t=h&&h.captureStamp;
        function centered(text,y) {
            // The final period can disappear against the guild's sunlit wall.
            function readsLine(r) {
                var label=String(r.text).replace(/, */g,', ');
                return label===text||text.endsWith('.')&&label===text.slice(0,-1);
            }
            return o.ocr.filter(r=>readsLine(r)&&r.width>100&&Math.abs(r.x+r.width/2-960)<=30&&
                Math.abs(r.y-y)<=12).length===1;
        }
        var speaking = request.talkTo==='Katheryne'&&o&&o.session===request.session&&o.map===null&&
            Array.isArray(o.ocr)&&o.ocr.every(Boolean)&&namedDialogueAccount(o,request.expectedUid)&&
            t&&t.session===o.session&&Number.isInteger(t.frameId)&&t.frameId===o.frameId&&
            t.source==='game-capture-start'&&Number.isFinite(t.capturedAt)&&now>=t.capturedAt&&now-t.capturedAt<=1000&&
            h.world===false&&!h.health&&!h.bigMap&&!h.journal&&!h.choice&&!h.loading&&!h.tutorialStep&&!h.unknownHud&&
            h.auto===true&&h.dialogueReady===true&&centered('Katheryne',850);
        if(!speaking || optionPromptVisible(o.ocr) || namedMenuOptions(o).length)return false;
        // Sunlight can hide the small receptionist title. Her name and
        // complete closing sentence still identify the farewell.
        if(closing)return centered("Farewell, Adventurer, and thank you for supporting the Adventurers' Guild.",925);
        return centered("Receptionist, Adventurers' Guild",893)&&
            centered('Ad astra abyssosque!',929)&&
            centered("Welcome to the Adventurers' Guild.",965);
    }
    function keyboardFarewell(frame, request, waitingForMarker) {
        var h=frame&&frame.hud, rows=frame&&frame.ocr;
        if(!h||frame.session!==request.session||frame.map!==null||h.world!==false||h.health||h.journal||h.bigMap||
            h.tutorialStep||!Array.isArray(rows)||!namedDialogueAccount(frame,request.expectedUid)||!namedSpeakerVisible(frame,request.talkTo))return null;
        if(!optionPromptVisible(rows))return null;
        var options=rows.filter(r=>r.x>=1260&&r.x<=1780&&r.y>=430&&r.y<820&&r.text.trim()&&Number.isFinite(r.height)).sort((a,b)=>a.y-b.y);
        var labels=options.map(r=>r.text.trim());
        var markers=rows.filter(r=>r.text.trim()==='F'&&r.x>=1150&&r.x<=1260&&r.y>=430&&r.y<820&&Number.isFinite(r.height));
        var missing=waitingForMarker===true&&markers.length===0;
        if((!missing&&markers.length!==1)||options.length<2||options.length>8||new Set(labels).size!==labels.length||
            options.some((r,i)=>i>0&&r.y-options[i-1].y<32))return null;
        var cy=missing?NaN:markers[0].y+markers[0].height/2;
        var active=options.filter(r=>Math.abs(r.y+r.height/2-cy)<23);
        var exits=options.filter(r=>/^(Goodbye|Farewell|See you|Bye)[.!]?$/i.test(r.text.trim()));
        if((!missing&&active.length!==1)||exits.length!==1)return null;
        return {labels:labels,active:options.indexOf(active[0]),exit:options.indexOf(exits[0])};
    }
    // First use the ordinary targeted text click. If the guided menu remains open, use its
    // printed W/S controls and remeasure every selection. F is restricted to the farewell itself.
    async function leaveKeyboardMenu(api,observe,request,initial,end) {
        var first=keyboardFarewell(initial,request,true),current=initial,presses=0,inputMs=0,record=null,menu=first;
        // Full-frame OCR can join a title-cased word to the previous word between two captures.
        // Keep raw labels for the click and receipt. Compare only unambiguous, ordered row keys.
        function menuSignature(proof) {
            var keys=proof.labels.map(function(label,i) {
                if(i===proof.exit)return label;
                // Katheryne's rank-reward row can alternate between "Rank Rewards" and "Rank ReWards".
                if(request.talkTo==='Katheryne' && /^Claim *Adventure *Rank *Rewards$/i.test(label))
                    return 'Claim Adventure Rank Rewards';
                if(request.talkTo==='Katheryne' && /^Who *are *you\?$/.test(label))
                    return 'Who are you?';
                return label.replace(/([a-z]) +(?=[A-Z])/g,'$1');
            });
            return new Set(keys).size===keys.length?JSON.stringify(keys):null;
        }
        var signature=menuSignature(first);
        async function refresh(delay) {
            for(var retry=0;retry<4;retry++){
                if(api.now()+delay>=end)return false;
                api.checkStop();await api.sleep(delay);
                var next=await observe();
                if(!next||next.session!==request.session||!Number.isInteger(next.frameId)||next.frameId<=current.frameId||
                    !Number.isFinite(next.timestamp)||api.now()<next.timestamp||api.now()-next.timestamp>1000)return false;
                current=next;menu=keyboardFarewell(current,request);
                // An unchanged menu with its F marker missing permits only another image.
                // No click or key may use the options-only reading.
                if(retry<3&&!menu) {
                    var pending=keyboardFarewell(current,request,true);
                    if(pending&&signature!==null&&pending.exit===first.exit&&menuSignature(pending)===signature){
                        delay=180;
                        continue;
                    }
                }
                return true;
            }
        }
        function sameMenu(){return signature!==null&&menu&&menu.exit===first.exit&&menuSignature(menu)===signature;}
        function result(reason){return {current:current,presses:presses,inputMs:inputMs,farewell:record,reason:reason};}
        // The options can appear before the highlight. In that case acquire it and
        // still require both fully marked images before sending the first click.
        if(first.active===-1){
            if(!await refresh(180)||!sameMenu())return result('named_menu_changed_before_exit');
            first=menu;
        }
        if(!await refresh(180)||!sameMenu()||menu.active!==first.active)return result('named_menu_changed_before_exit');
        var started=api.now(),label=menu.labels[menu.exit];
        await api.chooseChoice(label,current);presses++;inputMs+=api.now()-started;
        record={label:label,frameId:current.frameId,method:'click',highlightSteps:[]};
        if(!await refresh(850))return result('named_menu_exit_unverified');
        for(var steps=0;steps<=first.labels.length;steps++){
            if(!menu)return result(null); // The caller verifies dialogue/world and supervises the pause.
            if(!sameMenu())return result('named_menu_options_changed');
            var from=menu.active,delta=Math.sign(menu.exit-from),key=delta>0?'VK_S':delta<0?'VK_W':'VK_F';
            if(!await refresh(140)||!sameMenu()||menu.active!==from)return result('named_menu_highlight_changed');
            api.checkStop();started=api.now();await api.keyPress(key,current);presses++;inputMs+=api.now()-started;
            if(delta===0)record.confirmFrameId=current.frameId;
            else record.highlightSteps.push({frameId:current.frameId,key:key,from:menu.labels[from]});
            // Do not replay an input on a slow frame. Wait briefly for the actual next highlight.
            for(var poll=0;poll<4;poll++){
                if(!await refresh(poll===0?300:180))return result('named_menu_exit_unverified');
                if(!menu)return result(null);
                if(!sameMenu())return result('named_menu_options_changed');
                if(delta!==0&&menu.active!==from)break;
            }
            if(delta===0||menu.active!==from+delta)return result('named_menu_highlight_did_not_advance');
        }
        return result('named_menu_exit_unverified');
    }
    function namedSpeakerVisible(current, name) {
        return current.ocr.filter(function(r) {
            return r.text.trim() === name && r.x >= 600 && r.x <= 1200 && r.y >= 820 && r.y < 900;
        }).length === 1;
    }

    // Free overworld rewards that can't open a menu or spend currency.
    var campChests = new Set(['Common Chest','Exquisite Chest','Precious Chest','Luxurious Chest']);
    var campDrops = new Set(['Damaged Mask','Firm Arrowhead','Dead Ley Line Branch',
        "Wanderer's Advice",'Teachings of Freedom',"Adventurer's Tail Feather",
        "Adventurer's Experience",'Enhancement Ore','Fine Enhancement Ore']);

    function selectedLoot(frame) {
        var key;
        var rows = frame.ocr || [];
        for (var r of rows) {
            if (r.text.trim() !== 'F' || !(r.x >= 1080 && r.x <= 1170 && r.y >= 400 && r.y <= 720)) continue;
            if (key) return null;
            key = r;
        }
        if (!key) return null;

        // Long names such as "Teachings of Freedom" wrap at
        // the center of the selected prompt. Ignore tiny glyphs
        // in the item icon (e.g., the count on a stack of books).
        const centerY = r => r.y + r.height/2;
        const lines = rows.filter(r =>
            r.x >= 1150 && r.x <= 1550 && Math.abs(centerY(r) - centerY(key)) < 32 &&
            !(r.x < 1210 && r.x + r.width < 1230 && r.width <= 30));
        if (lines.length !== 1 && lines.length !== 2) return null;
        if (lines.length === 1 && Math.abs(centerY(lines[0]) - centerY(key)) >= 20) return null;
        if (lines.length === 2) {
            lines.sort((a,b) => a.y - b.y);
            const [a,b] = lines;
            // The stack count ends just to the left of the text
            // column. OCR sometimes joins it to "Experience".
            const hasCount = b.x >= 1174 && b.x < 1205 && /^[1-9]\d?\s*[A-Z]/.test(b.text.trim());
            if (hasCount)
                lines[1] = {...b, text:b.text.trim().replace(/^\d+\s*/,'')};
            if (Math.abs(a.x - (hasCount ? 1220 : b.x)) > 16 || centerY(b) - centerY(a) < 18 ||
                centerY(b) - centerY(a) > 40 || centerY(a) >= centerY(key) || centerY(b) <= centerY(key))
                return null;
        }
        const name = lines.map(line => line.text.trim()).join(' ').replace(/\u2019/g, "'");
        return campChests.has(name) || campDrops.has(name) ? name : null;
    }

    // Opening a chest can show a new Adventure EXP banner above
    // the character. Item drops appear on the left under "Obtained".
    function lootReward(frame, name) {
        var chest = campChests.has(name);
        var label = chest ? 'Adventure EXP' : name;
        var row = (frame.ocr || []).find(r => {
            var obtained = r.x >= 35 && r.x < 500 && r.y > 300 && r.y < 850;
            var banner = chest && r.y > 90 && r.y < 220 && Math.abs(r.x + r.width/2 - 960) < 60;
            if (!obtained && !banner) return false;

            var text = r.text.trim().replace(/\u2019/g, "'");
            if (text === label) return !chest;
            return text.startsWith(label) && /^\s*[×x+]\s*[1-9]\d*$/.test(text.slice(label.length));
        });
        return row ? row.text : null;
    }

    // Both navigation and interaction use the same single-frame, vertically aligned F/name pair.
    function namedNpcPrompt(frame, name) {
        var rows = frame.ocr || [];
        var labels = rows.filter(function(r) { return r.text.trim() === name && r.x >= 1150 && r.x <= 1500 && r.y >= 450 && r.y <= 620; });
        var prompts = rows.filter(function(r) { return r.text.trim() === 'F' && r.x >= 1080 && r.x <= 1170 && r.y >= 450 && r.y <= 620; });
        return {labels:labels.length, prompts:prompts.length, selected:frame.hud.interact && labels.length === 1 && prompts.length === 1 &&
            Math.abs(labels[0].y + labels[0].height / 2 - prompts[0].y - prompts[0].height / 2) < 25};
    }
    // Match the account on the actual frame used for input, including after a scene transition.
    // BetterGI reads the UID twice, once at full screen and once in a larger crop.
    // A missing expected reading is inconclusive.
    // Any other whole number in that corner vetoes the frame, even with a bad label.
    function inspectAccount(frame, uid, count=1) {
        var matches=0;
        for(const row of frame.ocr||[]) {
            if(!(row.x>1600 && row.y>1020))continue;
            var text=row.text.trim(), readings=text.match(/[0-9]{9,}/g)||[];
            if(readings.some(value=>value!==uid))return 'mismatch';
            if(/^(?:UID)?[: ]*[0-9]{9,10}$/.test(text))matches++;
        }
        return matches===count?'confirmed':'unreadable';
    }

    function namedDialogueAccount(frame, uid, count=1) {
        return inspectAccount(frame,uid,count)==='confirmed';
    }

    // At the end of Katheryne's farewell the fading bar once read 4015/40115.
    // In another visit her F prompt reappeared before the ground controls.
    // Only the next fresh image can confirm that we're back on clear ground.
    async function confirmFarewellHud(api,observe,current,entry,request,end) {
        var before=entry.hud.health,h=current.hud,p=h.health;
        function atCounter(frame) {
            return frame && frame.hud && !frame.hud.characterAcquired &&
                matchingGroundScanIdentity(frame,api.now()) && frame.map && frame.map.map===entry.map.map &&
                Math.hypot(frame.map.x-entry.map.x,frame.map.y-entry.map.y)<=2;
        }
        if(!validHealth(p) || p.current!==before.current || !atCounter(current) || current.frameId<=entry.frameId ||
            h.captureStamp.capturedAt<=entry.hud.captureStamp.capturedAt)return null;

        var checkHealth=!!(h.lowHealth && p.max>before.max && measuredGroundScene(current,request,false) &&
            !measuredGroundIssue(h));
        var needKatheryne=false;
        if(!checkHealth) {
            var scan=h.enemyBarObservation;
            if(h.groundControls!==false || !recognizedGroundScene(current,request,false) ||
                h.lowHealth || p.max!==before.max || scan.state!=='unavailable' || scan.reason!=='not_recognized_overworld_ground')return null;

            if(!namedNpcPrompt(current,request.talkTo).selected){
                // On lap twelve the minimap and HP came back while the action
                // icons and F prompt were still fading in. Wait for both.
                if(request.talkTo!=='Katheryne'||!atKatheryneCounter(entry)||h.interact||
                    current.ocr.some(r=>r.x>=1080&&r.x<=1500&&r.y>=450&&r.y<=620))return null;
                needKatheryne=true;
            }
        }

        // Even an old frame can tell us to discard its reading. Only a fresh
        // return to clear ground with the original HP can finish the dialogue.
        api.checkStop();
        if(api.now()+100>=end)return null;
        await api.sleep(100);
        api.checkStop();
        if(api.now()>=end)return null;
        var next=await observe();
        api.checkStop();
        var now=api.now();
        if(now<end && atCounter(next) && freshGroundScanIdentity(next,now) &&
            next.frameId>current.frameId && next.hud.captureStamp.capturedAt>h.captureStamp.capturedAt &&
            healthyGroundScene(next,request,false) && !measuredGroundIssue(next.hud) && next.hud.health.current===before.current &&
            next.hud.health.max===before.max && (!needKatheryne||atKatheryneCounter(next)))return {frame:next};
        return {failure:{status:'stopped',reason:checkHealth?
            'Could not confirm health at the NPC after saying goodbye':
            needKatheryne ?
            'Could not confirm clear ground at Katheryne after saying goodbye' :
            'Ground controls did not return after saying goodbye'}};
    }

    // A faded or garbled UID authorizes no input. Give it up to the usual
    // greeting wait to recover, within this phase's remaining budget.
    async function confirmDialogueIdentity(frame, request, end, api, observe) {
        var until=Math.min(end,api.now()+5000);
        function stop(reason){return {failure:{status:'stopped',reason}};}
        for(;;){
            api.checkStop();
            var identity=frame.session===request.session
                ? inspectAccount(frame,request.expectedUid)
                : 'mismatch';
            if(identity==='mismatch')return stop('Named dialogue account changed');
            if(api.now()>=until)return stop('Account ID unreadable within the conversation deadline');

            var h=frame.hud,stamp=h.captureStamp;
            // The health bar is hidden in dialogue; lowHealth alone also
            // reports that absence. The street must have a visible bar.
            var unsafeHealth=h.lowHealth&&(h.world||h.health);
            if(unsafeHealth || h.hostileDirectionArrow || h.aerialBossVisible ||
                    h.enemyBarObservation?.state==='threat' || (h.enemyBars||[]).length)
                return stop(unsafeHealth ? 'Low health during the conversation' : 'Threat during the conversation');

            if(identity==='confirmed')return {frame};
            await api.sleep(180);
            api.checkStop();
            if(api.now()>=until)return stop('No time left to read the account ID');
            var next=await observe(),latest=next.hud.captureStamp;
            if(next.session!==request.session)return stop('Named dialogue account changed');
            var fresh=next.frameId>frame.frameId && next.timestamp>frame.timestamp;
            if(stamp||latest){
                fresh=fresh&&stamp&&latest&&latest.source==='game-capture-start'&&
                    latest.session===next.session&&latest.frameId===next.frameId&&latest.capturedAt>stamp.capturedAt;
            }
            if(!fresh)
                return stop('No fresh image to confirm the account ID');
            frame=next;
        }
    }
    // An arrival may already have triggered the conversation. If still in the field, interact once
    // only with the requested label aligned to the active F key, then witness that NPC's greeting.
    // Resume after Goodbye was already selected. There is no new menu choice to credit.
    async function finishSpokenFarewell(api,observe,first,current,end,request) {
        var failed='Spoken farewell did not return to the world';
        var result={status:'stopped',reason:failed,talkTo:'Katheryne',interactionFrameId:null,presses:0,
            inputMs:0,spokenFarewellFrames:[first.frameId,current.frameId],farewell:null};
        if(api.now()+650>=end)return result;
        api.checkStop();
        var t=api.now();
        await api.keyPress('VK_SPACE',current);
        result.inputMs=api.now()-t;
        result.presses++;
        for(var i=0;i<6&&api.now()+500<end;i++) {
            api.checkStop();await api.sleep(500);
            var next=await observe();
            var player=await confirmDialogueIdentity(next,request,end,api,observe);
            if(player.failure)return player.failure;
            next=player.frame;
            if(next.frameId<=current.frameId)break;
            var h=next.hud;
            current=next;
            if(h.world&&h.groundControls&&validHealth(h.health)&&next.map&&next.map.map==='Teyvat'){
                result.status='completed';
                result.reason='world_returned';
                result.worldFrameId=next.frameId;
                break;
            }
        }
        return result;
    }
    async function runNamedDialogue(api, observe, request) {
        var end = api.now() + request.deadlineMs, current = await observe(), openingFrame = null, entry = null;
        var player=await confirmDialogueIdentity(current,request,end,api,observe);
        if(player.failure)return player.failure;
        current=player.frame;
        var closing=request.resumeGuildLine==='farewell';
        if (request.resumeGuildLine) {
            var first=guildLine(current,request,api.now(),closing)&&current.frameId>request.expectedFrameId&&current;
            if(first){api.checkStop();await api.sleep(150);current=await observe();}
            if(!first||!guildLine(current,request,api.now(),closing)||current.frameId<=first.frameId||
                current.hud.captureStamp.capturedAt<=first.hud.captureStamp.capturedAt)
                return {status:'stopped',reason:'Guild line did not persist on two fresh images'};
            if(closing)return finishSpokenFarewell(api,observe,first,current,end,request);
        }
        if (request.resumeMenuOnly && !keyboardFarewell(current,request) && !pointerFarewell(current,request,api.now()))
            return {status:'stopped',reason:'Verified named farewell menu is no longer open'};
        if (current.hud.world) {
            var previous = null;
            for (var attempt = 0; ; attempt++) {
                var now = api.now(), h = current.hud;
                if (!healthyGroundScene(current, request, false))
                    return {status:'stopped', reason:'Expected player is not on healthy, clear ground'};
                // The edge of Katheryne's red awning can flicker for one frame.
                // Wait within the usual prompt budget. F still requires clear ground.
                const scanned = matchingGroundScanIdentity(current, now);
                const needsWait = scanned && measuredGroundIssue(h);
                if (!scanned ||
                    needsWait && !(request.talkTo === 'Katheryne' && attempt < 2 && isolatedGroundFragments(h)))
                    return {status:'stopped', reason:'Clear ground scan missing at the NPC'};
                var prompt = namedNpcPrompt(current, request.talkTo);
                if (prompt.labels !== 1 || (!prompt.selected && prompt.prompts))
                    return {status:'stopped', reason:'Named NPC is missing or unselected'};
                if (previous && (current.frameId <= previous.frameId ||
                    h.captureStamp.capturedAt <= previous.hud.captureStamp.capturedAt ||
                    Math.hypot(current.map.x - previous.map.x, current.map.y - previous.map.y) > 2 ||
                    h.health.max !== previous.hud.health.max || h.health.current < previous.hud.health.current))
                    return {status:'stopped', reason:'Scene changed while waiting to greet the NPC'};
                var expired = now - h.captureStamp.capturedAt > 1000;
                if (!needsWait && !expired && prompt.selected) break;
                // F appeared one frame after Amber's label (9051/9052). A slow image save at Katheryne
                // also left the first capture too old to use. Only wait and look again in either case.
                if (attempt >= 2 || now + 150 >= end || now - current.timestamp > 1000)
                    return {status:'stopped', reason:expired ? 'NPC image expired before interaction' : 'Named NPC interaction key is missing'};
                api.checkStop();
                await api.sleep(150);
                previous = current;
                current = await observe();
            }
            api.checkStop();
            if (api.now() >= end) return {status:'stopped', reason:'Named conversation deadline reached'};
            openingFrame = current.frameId;
            entry = current;
            await api.keyPress('VK_F', current);
        }
        var greetingDeadline = Math.min(end, api.now() + 5000);
        while (api.now() < greetingDeadline) {
            api.checkStop();
            player=await confirmDialogueIdentity(current,request,greetingDeadline,api,observe);
            if(player.failure)return player.failure;
            current=player.frame;
            if ((openingFrame === null || current.frameId > openingFrame) && namedSpeakerVisible(current, request.talkTo) &&
                current.map === null && current.hud.world === false && !current.hud.health &&
                (current.hud.auto === true && (current.hud.dialogueReady === true || current.hud.choice === true) ||
                 keyboardFarewell(current,request))) {
                var remaining = Math.floor(end - api.now());
                if (remaining < 1000) break;
                // Use the stationary counter as the origin for minimap searches.
                // The hint only lives for this conversation.
                var read=observe;
                if(request.talkTo==='Katheryne' && measuredGroundScene(entry,request,false) && atKatheryneCounter(entry)){
                    const hints={counter:entry};
                    read=()=>observe(hints);
                }
                var result = await runDialogue(api, read, {initial:current, deadlineMs:remaining, namedRequest:request, entryGround:entry});
                result.talkTo = request.talkTo;
                result.interactionFrameId = openingFrame;
                result.greetingFrameId = current.frameId;
                return result;
            }
            if (openingFrame === null || current.hud.choice || current.hud.dialogueReady) break;
            await api.sleep(200);
            current = await observe();
        }
        return {status:'stopped', reason:'Requested NPC greeting was not observed', interactionFrameId:openingFrame};
    }
    // The game renders this prompt before the option labels finish fading in.
    function optionPromptVisible(rows) {
        if(!Array.isArray(rows))return false;
        function one(text,x1,x2,y1,y2){
            return rows.filter(r=>r.text.replace(/\s+/g,'')===text.replace(/\s+/g,'')&&r.x>=x1&&r.x<=x2&&r.y>=y1&&r.y<=y2).length===1;
        }
        // The complete guide names both keys even when OCR misses a separate keycap.
        return one('Use the scroll wheel or WS keys to',600,1050,120,240)&&one('switch options',750,1150,180,280);
    }

    // Katheryne's name and greeting appear before her menu does. While the text is
    // appearing, OCR sometimes reads two letters in the scenery (e.g. on a boot).
    function pendingGuildMenu(current,name,options) {
        if(name!=='Katheryne'||!namedSpeakerVisible(current,name))return false;
        if(optionPromptVisible(current.ocr))return true;
        if(current.hud.choice)return false;
        return options.length>0&&options.every(row=>/^[a-z]{1,2}$/i.test(row.text.trim()))&&
            current.ocr.some(row=>{
                var text=row.text.trim();
                return row.x>=740&&row.x<=980&&row.y>=910&&row.y<=945&&
                    text.startsWith('Ad astra')&&'Ad astra abyssosque!'.startsWith(text);
            });
    }

    async function runDialogue(api, observe, options) {
        var menuWaits=0,menuSeen=false;
        options=options||{};
        if (options.talkTo) return runNamedDialogue(api, observe, options);
        var deadlineMs=Number.isInteger(options.deadlineMs)&&options.deadlineMs>=1000?Math.min(60000,options.deadlineMs):60000;
        var maxPresses=Number.isInteger(options.maxPresses)&&options.maxPresses>=1?Math.min(40,options.maxPresses):40;
        var began = api.now(), presses = 0, inputMs = 0, current = options.initial || await observe(), unknown = 0, tutorialSteps = Object.create(null);
        var dialogueSignature = null, unchangedActions = 0, unchangedSince = api.now(), farewell = null;
        while (api.now() - began < deadlineMs && presses < maxPresses) {
            api.checkStop();
            if (options.namedRequest) {
                if(farewell && options.entryGround && current.frameId>farewell.frameId &&
                    (current.hud.lowHealth || current.hud.world && current.hud.groundControls===false)) {
                    var checked=await confirmFarewellHud(api,observe,current,options.entryGround,options.namedRequest,began+deadlineMs);
                    if(checked && checked.failure)return checked.failure;
                    if(checked)current=checked.frame;
                }
                var player=await confirmDialogueIdentity(current,options.namedRequest,began+deadlineMs,api,observe);
                if(player.failure)return player.failure;
                current=player.frame;
                // The arrival owns conversation only. A tutorial or reward is a different task.
                if (current.hud.tutorialStep || current.hud.characterAcquired ||
                    typeof api.actTwoHideoutTutorialReady === 'function' && api.actTwoHideoutTutorialReady(current))
                    return {status:'stopped', reason:'Named conversation handed off to another activity', presses:presses};
                if (current.hud.world) {
                    if (!current.map || current.map.map !== 'Teyvat' || !current.hud.groundControls || !validHealth(current.hud.health))
                        return {status:'stopped', reason:'Named conversation world return is ambiguous'};
                    return {status:'completed', reason:'world_returned', worldFrameId:current.frameId, presses:presses,
                        inputMs:inputMs, farewell:farewell};
                }
            }
            if(typeof api.actTwoHideoutTutorialReady==='function'&&api.actTwoHideoutTutorialReady(current)&&typeof api.runActTwoHideoutDialogueTutorials==='function'){
                var handoff=await api.runActTwoHideoutDialogueTutorials(current,observe);
                return Object.assign({},handoff,{presses:presses+(handoff.inputs||0),dialoguePresses:presses,inputMs:inputMs,handoff:'hideout_aerial_tutorials'});
            }
            if (isDressingRoomUnlock(current)) {
                // This exact unlock overlay is a noninteractive transition. It
                // consumes neither an action nor the generic unknown-frame budget.
                unknown=0;
                await api.sleep(1000);current=await observe();continue;
            }
            if (current.hud.tutorialStep) {
                if ((tutorialSteps[current.hud.tutorialStep] || 0) >= (current.hud.tutorialStep === 'aimSlime' ? 12 : 1)) return {status:'stopped',reason:'tutorial_did_not_advance',presses:presses,inputMs:inputMs};
                tutorialSteps[current.hud.tutorialStep] = (tutorialSteps[current.hud.tutorialStep] || 0) + 1;
                var tutorialStart = api.now(); var tutorialAction = await api.advanceTutorial(); inputMs += api.now()-tutorialStart; presses++;
                await api.sleep(tutorialAction === 'glideOpen' ? 250 : current.hud.tutorialStep === 'aimSlime' && tutorialAction !== 'shot' ? 250 : 1000);
                current = await observe();
                if (tutorialAction === 'glideOpen') {
                    var glideHealth=current&&current.hud&&current.hud.health;
                    var handoffReady=!!(current&&current.map&&current.map.map==='Teyvat'&&current.hud&&current.hud.world&&
                        !current.hud.dialogueReady&&!current.hud.choice&&!current.hud.journal&&!current.hud.bigMap&&
                        !current.hud.objectiveChanged&&!current.hud.lowHealth&&!current.hud.climbing&&!current.hud.tutorialStep&&
                        validHealth(glideHealth)&&glideHealth.current/glideHealth.max>=0.6&&
                        hasObjective(current,'Meet Amber at the fountain plaza'));
                    if (!handoffReady) return {status:'stopped',reason:'glide_open_handoff_evidence_not_safe',presses:presses,inputMs:inputMs,
                        tutorial:{action:tutorialAction,frameId:current&&current.frameId||null},navigation:null,handoff:false};
                    var navigation=await runNavigation({objective:'Meet Amber at the fountain plaza',deadlineMs:30000,
                        waypoints:[{map:'Teyvat',x:-879,y:2263}]},current,api,observe);
                    var navigationPresses=(navigation.turns||0)+(navigation.movements||0)+(navigation.jumpRecoveries||0)+
                        (navigation.climbSteps||0)+(navigation.climbReleases||0);
                    inputMs+=navigation.inputMs||0;
                    return {status:navigation.status==='arrived'?'completed':'stopped',
                        reason:navigation.status==='arrived'?'glide_open_navigation_arrived':navigation.reason,
                        presses:presses+navigationPresses,tutorialPresses:presses,inputMs:inputMs,tutorial:{action:tutorialAction,frameId:current.frameId},
                        navigation:navigation,handoff:true};
                }
                continue;
            }
            if (current.hud.characterAcquired) {
                var acquiredStart = api.now(); await api.continueCharacter(); inputMs += api.now()-acquiredStart; presses++;
                await api.sleep(900); current = await observe(); continue;
            }
            if (current.hud.world) return { status: 'completed', reason: 'world_returned', presses: presses, inputMs: inputMs };
            if(current.map===null&&current.hud.groundControls&&current.hud.health&&!current.hud.dialogueReady&&!current.hud.choice&&
                (current.ocr||[]).some(function(r){return /^Leaving in \d+ second\(s\)$/.test(r.text.trim())&&r.x>650&&r.x<1000&&r.y>920&&r.y<990;}))
                return {status:'completed',reason:'completed_domain_returned',presses:presses,inputMs:inputMs};
            if ((current.hud.choice || current.hud.dialogueReady) && (current.ocr||[]).some(function(r){return r.y>430&&r.y<980&&r.text.trim();})) {
                var signature=JSON.stringify((current.ocr||[]).filter(function(r){return r.y>430&&r.y<980;}).map(function(r){return r.text.trim();}));
                if(signature!==dialogueSignature){dialogueSignature=signature;unchangedActions=0;unchangedSince=api.now();}
                else if(++unchangedActions>=4&&api.now()-unchangedSince>=4000)
                    return {status:'stopped',reason:'dialogue_did_not_advance',presses:presses,inputMs:inputMs};
            }
            // A short option can be readable even when the general HUD detector misses the menu.
            var namedOptions = options.namedRequest ? namedMenuOptions(current) : [];
            // Once the game has shown a menu, a missed OCR read must never
            // fall through to "advance dialogue" and activate the first item.
            var atGuild = options.namedRequest && options.namedRequest.talkTo==='Katheryne';
            var switchPrompt = atGuild && optionPromptVisible(current.ocr);
            if(switchPrompt)menuSeen=true;
            // After the click the picker fades into a final line of speech.
            // Prove that transition from the current image. Losing sight of
            // the picker alone is never permission to press Space.
            var closingGuild = atGuild && farewell;
            var readingFarewell = closingGuild && !switchPrompt &&
                guildLine(current,options.namedRequest,api.now(),true);
            if (current.hud.choice || namedOptions.length || ((menuSeen || closingGuild) && !readingFarewell)) {
                var choice;
                if (options.namedRequest) {
                    if (farewell) { // A slow closing menu must never receive a second selection.
                        await api.sleep(200); current = await observe(); continue;
                    }
                    if (keyboardFarewell(current,options.namedRequest,current.hud.auto!==true)) {
                        var exit=await leaveKeyboardMenu(api,observe,options.namedRequest,current,began+deadlineMs);
                        presses+=exit.presses;inputMs+=exit.inputMs;current=exit.current;farewell=exit.farewell;
                        if(exit.reason)return {status:'stopped',reason:exit.reason,menuFrameId:current.frameId,
                            presses:presses,inputMs:inputMs,farewell:farewell};
                        continue;
                    }
                    choice = namedFarewell(current, options.namedRequest.talkTo, namedOptions);
                    if(!choice && pendingGuildMenu(current,options.namedRequest.talkTo,namedOptions)
                            && menuWaits<6) {
                        // Keep the unknown text as an input veto and wait for a new,
                        // independently readable menu within the dialogue's original limits.
                        menuWaits++;
                        await api.sleep(180);
                        api.checkStop();
                        var next=await observe();
                        if(next.session===current.session && next.frameId>current.frameId && next.timestamp>current.timestamp &&
                                next.hud.captureStamp && current.hud.captureStamp &&
                                next.hud.captureStamp.capturedAt>current.hud.captureStamp.capturedAt) {
                            current=next;
                            continue;
                        }
                    }
                    if (!choice) return {status:'stopped', reason:'named_dialogue_no_farewell', menuFrameId:current.frameId,
                        presses:presses, inputMs:inputMs};
                    if(options.namedRequest.resumeMenuOnly){
                        // A pointer menu can be verified without a keyboard marker. Inspect it twice, then click its text once.
                        var prior=current, first=pointerFarewell(prior,options.namedRequest,api.now());
                        if(!first||api.now()+180>=began+deadlineMs)return {status:'stopped',reason:'named_pointer_menu_unverified',menuFrameId:prior.frameId};
                        await api.sleep(180);api.checkStop();current=await observe();
                        var second=pointerFarewell(current,options.namedRequest,api.now());
                        if(!second||current.frameId<=prior.frameId||second.label!==first.label||second.signature!==first.signature||
                            api.now()>=began+deadlineMs)return {status:'stopped',reason:'named_pointer_menu_changed',menuFrameId:current.frameId};
                        choice=second.label;
                    }
                    farewell = {label:choice, frameId:current.frameId};
                } else {
                    choice = selectDialogueChoice(current);
                    if (!choice) return {status:'stopped', reason:'dialogue_choice', presses:presses, inputMs:inputMs};
                }
                var choiceStart = api.now(); await api.chooseChoice(choice); inputMs += api.now() - choiceStart; presses++;
                await api.sleep(650); current = await observe(); continue;
            }
            if (!current.hud.dialogueReady) {
                if (++unknown >= 6) return { status: 'stopped', reason: 'unrecognized_dialogue_state', presses: presses, inputMs: inputMs };
                await api.sleep(1000); current = await observe(); continue;
            }
            unknown = 0;
            var t0 = api.now(); await api.keyPress('VK_SPACE'); inputMs += api.now() - t0; presses++;
            await api.sleep(650); current = await observe();
        }
        return { status: 'stopped', reason: 'dialogue_limit_reached', presses: presses, inputMs: inputMs };
    }
    async function pollEntryWorld(current,api,observe,options) {
        options=options||{};
        var began=options.began===undefined?api.now():options.began;
        var deadline=options.deadline===undefined?api.now()+30000:options.deadline;
        var polls=0,sawLoading=false,doorClicked=options.doorClicked===true,doorProof=options.doorProof||null;
        function result(status,reason,postState) {
            var titleClicked=options.titleClicked===true;
            return {status:status,step:options.step||'enterGame',reason:reason,clicks:(titleClicked?1:0)+(doorClicked?1:0),
                phaseClicks:{title:titleClicked?1:0,door:doorClicked?1:0},inputMs:Math.max(0,api.now()-began),
                preflightObservations:options.preflightObservations||0,polls:polls,frameId:current&&current.frameId||null,postState:postState,
                target:doorClicked?doorProof:options.titleProof||null};
        }
        while(api.now()<deadline&&polls<40) {
            api.checkStop();await api.sleep(Math.min(500,deadline-api.now()));current=await observe();polls++;
            if(actOneEnterGameAuthPrompt(current&&current.ocr)) return result('stopped','Authentication or verification prompt appeared; inspect manually','authPrompt');
            if(current&&current.hud&&current.hud.world===true) return result('completed','Game world HUD observed after entry','worldHud');
            if(actOneEnterGameUnknownUi(current&&current.ocr)||current&&current.hud&&
                (current.hud.journal||current.hud.bigMap||current.hud.dialogueReady||current.hud.choice)||current&&current.map!==null)
                return result('stopped','Unknown UI appeared after entry; inspect manually','unknownUi');
            if(actOneEnterGameLoading(current&&current.ocr)) sawLoading=true;
            if(options.autoDoor&&!doorClicked&&actOneEnterWorldTarget(current,api.now())) {
                try {api.checkStop();api.requireInputReady();doorProof=api.startGame('enterWorld');doorClicked=true;}
                catch(e) {return result('stopped',String(e&&e.message||e),'doorClickRejected');}
            }
        }
        var doorVisible=actOneEnterWorldTarget(current,api.now()),titleVisible=actOneEnterGameTitleFrame(current,api.now());
        return result('stopped','World HUD not observed before bounded post-click deadline; no retry sent',
            doorClicked?'doorUnverified':doorVisible?'doorPromptUnclicked':sawLoading?'loadingUnverified':titleVisible?'titlePromptUnverified':'titleClearedUnverified');
    }
    async function runQuestStep(name, observation, api, observe, request, verifyWithReceipt) {
        if(name==='namedWaypointRelook'||name==='explorationWaypointRelook')return waypointRelook(request,observation,api,observe,verifyWithReceipt);
        if(name==='actTwoCombatPhaseReview')return api.runActTwoCombatPhaseReview(observation);
        if(name==='actTwoPartyOcrRegression')return api.runActTwoPartyOcrRegression(observation);
        if(name==='actTwoFieldInspect')return api.runActTwoNavigationWithPause(observation,observe,async function(field){return {status:'completed',step:name,fieldFrameId:field.frameId,actions:0,reason:'Fresh ground observation only; no movement requested'};});
        if(name==='actTwoLionInspectClose'){
            var er=observation.ocr||[];
            if(!Number.isFinite(observation.timestamp)||api.now()<observation.timestamp||api.now()-observation.timestamp>1000||!['Domain Entrance','Domain unlocks at Adventure Rank 16'].every(t=>er.filter(r=>r.text===t).length===1)||er.filter(r=>r.text==='Elemental Trial: Vaporize').length!==2)return {status:'stopped',reason:'Exact locked Elemental Trial entrance required'};
            await api.keyPress('VK_ESCAPE');await api.sleep(700);var closed=await observe();return api.finishActTwoDialogue(observation,observe,{status:'completed',step:name,fieldFrameId:closed.frameId});
        }
        if(name==='actTwoLionInspect')return api.runActTwoNavigationWithPause(observation,observe,async function(field){
            var current=field,moves=0;
            for(var n=0;n<4;n++){
                var h=current.hud,m=current.map,rows=current.ocr||[];
                if(!m||m.map!=='Teyvat'||Math.hypot(m.x+1427.426,m.y-1661.825)>12||!h.world||!h.groundControls||h.climbing||!h.health||h.health.max!==2313||h.health.current<1967||(h.enemyBars||[]).length||(h.objectives||[]).length||!Number.isFinite(current.timestamp)||api.now()-current.timestamp>1000||api.now()<current.timestamp)return {status:'stopped',reason:'Fresh healthy Lion entrance ground required',moves:moves};
                var labels=rows.filter(r=>r.text==='Temple of the Lion'&&r.x>=1150&&r.x<=1500&&r.y>=450&&r.y<=620),prompts=rows.filter(r=>r.text==='F'&&r.x>=1080&&r.x<=1170&&r.y>=450&&r.y<=620);
                if(labels.length===1&&prompts.length===1&&Math.abs(labels[0].y+labels[0].height/2-prompts[0].y-prompts[0].height/2)<25){await api.keyPress('VK_F');await api.sleep(900);current=await observe();return {status:'completed',reason:'Lion entrance opened for inspection; no trial started',moves:moves,entranceOpened:true,frameId:current.frameId};}
                if(n===3||Math.abs(m.cameraAngle-18)>20||h.interact)return {status:'stopped',reason:'Entrance inspection requires reviewed alignment',moves:moves};
                await api.forward(600);moves++;await api.sleep(250);current=await observe();
            }
        });
        if(name==='actTwoPauseProbe')return api.runActTwoPauseProbe(observation,observe);
        if (name === 'clearFieldCamera') {
            const view = await api.clearCamera(observation,observe);
            // If the cape's already gone, there is nothing to do.
            return {status:'completed',step:name,frameId:(view ?? observation).frameId};
        }
        if(name==='actTwoFaceFieldEnemy')return api.faceFieldEnemy(observation,observe);
        if(name==='actTwoFaceRemainingEnemy')return api.faceRemainingEnemy(observation,observe);
        if(name==='actTwoNativeCombat'||name==='actTwoFieldCombat'||name==='actTwoNativeGroup'||name==='actTwoNativeFinish'||name==='actTwoNativeDeadlineProbe'){
            if(name==='actTwoFieldCombat'&&request&&request.resumeAfterTower===true)
                return api.runActTwoNativeCombat(observation,observe,continuousGround.bind(null,request));
            return api.runActTwoNativeCombat(observation,observe);
        }
        if(name==='actTwoEmergencyMap')return api.runActTwoEmergencyMap(observation,observe);
        if(name==='actTwoEmergencySwitch')return api.runActTwoEmergencySwitch(observation,observe);
        if(name==='actTwoLaunchPractice')return api.runActTwoLaunchPractice(observation,observe);
        if(name==='actTwoExam')return api.runActTwoExam(observation,observe);
        if(name==='actTwoFinalTrial')return api.runActTwoNavigationWithPause(observation,observe,async function(field){var resumeMode=api.takeFinalTrialPlan(field,true);if(!resumeMode)return {status:'stopped',reason:'One-use reviewed final trial resume required'};return api.runActTwoFinalTrial(field,observe,null,resumeMode!=='start');});
        if(name==='actTwoLowerClimb')return api.runActTwoLowerClimb(observation,observe);
        if(name==='actTwoRiddleMount')return api.runActTwoRiddleMount(observation,observe);
        if(name==='actTwoWallMount')return api.runActTwoWallMount(observation,observe);
        if(name==='actTwoWallLowRelease')return api.runActTwoWallLowRelease(observation,observe);
        if(name==='actTwoWallStaminaTiming')return api.runActTwoWallStaminaTiming(observation,observe);
        if(name==='actTwoWallAttachmentTiming')return api.runActTwoWallAttachmentTiming(observation,observe);
        if(name==='actTwoWallMicroAscent')return api.runActTwoWallMicroAscent(observation,observe);
        if(name==='actTwoStarfellShore'||name==='actTwoStarfellShoreContinue'||name==='actTwoStarfellNorthShore'||name==='actTwoStarfellShoreCamera'||name==='actTwoStarfellShoreExit')return api.runActTwoStarfellShore(observation,observe);
        if(name==='actTwoBoundedMount')return api.runActTwoBoundedMount(observation,observe);
        if(name==='springvaleFogProbe')return api.runSpringvaleFogProbe(observation,observe);
        if(name==='springvaleFogTrace')return api.runSpringvaleFogTrace(observation,observe);
        if(name==='springvaleFogStep')return api.runSpringvaleFogStep(observation,observe);
        if(name==='actTwoField')return api.runActTwoField(observation,observe);
        if(name==='actTwoHideoutExitInspect')return api.runActTwoHideoutExit(observation,observe);
        if(name==='actTwoHideoutAerial')return api.runActTwoHideoutAerial(observation,observe);
        if(name==='actTwoHideoutStart')return api.runActTwoHideoutEntry(observation,observe,false);
        if(name==='actTwoHideoutPartyStart')return api.runActTwoHideoutParty(observation,observe);
        if(name==='actTwoMagePrep')return api.runActTwoMagePrep(observation,observe);
        if(name==='actTwoMageFinish')return api.runActTwoMagePrep(observation,observe);
        if(name==='actTwoMageNative')return api.runActTwoMageNative(observation,observe);
        if(name==='actTwoMageRetreat')return api.runActTwoMageRetreat(observation,observe);
        if(name==='actTwoShieldPyro')return api.runActTwoShieldPyro(observation,observe);
        if(name==='actTwoMageBurst')return api.runActTwoMageBurst(observation,observe);
        if(name==='actTwoWindriseSlime')return api.runActTwoWindriseSlime(observation,observe);
        if(name==='actTwoWindriseOculus')return api.runActTwoNavigationWithPause(observation,observe,async function(field){
            if(!field.map||Math.hypot(field.map.x+1265.26,field.map.y-1974.11)>3||!field.hud.health||field.hud.health.current!==1700||field.hud.health.max!==1700||hasObjectiveText(field)||Math.abs(field.map.cameraAngle-299.5)>15)return {status:'stopped',reason:'Exact healthy Windrise boulder approach required'};
            if(field.map.cameraAngle>295){await api.rotate(-110);await api.sleep(200);field=await observe();if(!field.hud.world||!field.hud.groundControls||field.hud.climbing)return {status:'stopped',reason:'Boulder alignment changed'};}
            await api.keyPress('VK_SPACE');await api.forward(650);await api.sleep(550);var after=await observe();return {status:'stopped',step:name,frameId:after.frameId,reason:'Single low-boulder jump; inspect Anemoculus pickup'};
        });
        if(name==='actTwoToast'||name==='actTwoResupply')return api.runActTwoToast(observation,observe);
        if(name==='actTwoSaraOpen')return api.runActTwoNavigationWithPause(observation,observe,async function(field){
            var rows=field.ocr||[],labels=rows.filter(function(r){return r.text==='Sara'&&r.x>1200&&r.x<1400&&r.y>480&&r.y<600;}),prompts=rows.filter(function(r){return r.text==='F'&&r.x>1080&&r.x<1170&&r.y>480&&r.y<600;});
            var resupply=hasObjective(field,"Enter Raptor's Hideout")&&field.hud.world&&field.hud.groundControls&&!field.hud.climbing&&field.hud.health&&field.hud.health.current===2764&&field.hud.health.max===2764&&!(field.hud.enemyBars||[]).length;
            if((!hasObjective(field,"Purchase Fisherman's Toast")&&!resupply)||!field.map||field.map.map!=="Teyvat"||Math.hypot(field.map.x+887,field.map.y-2240)>4||labels.length!==1||prompts.length!==1||Math.abs(labels[0].y+labels[0].height/2-prompts[0].y-prompts[0].height/2)>=25)return {status:'stopped',reason:'Exact selected Sara prerequisite interaction required'};
            await api.keyPress('VK_F');await api.sleep(900);var after=await observe();
            for(var poll=0;poll<6&&!after.hud.dialogueReady&&!after.hud.choice;poll++){api.checkStop();await api.sleep(300);after=await observe();}
            return {status:'stopped',step:name,frameId:after.frameId,reason:'Sara opened; inspect quest dialogue'};
        });
        if(name==='actTwoStarfellSelectAmber')return api.runActTwoNavigationWithPause(observation,observe,async function(field){
            var h=field.hud,m=field.map,r=field.ocr||[];
            if(!m||m.map!=='Teyvat'||Math.hypot(m.x+1323.474,m.y-2566.115)>15||!h.world||!h.groundControls||h.climbing||!h.health||h.health.max!==4015||h.health.current!==4015||(h.enemyBars||[]).length||(h.objectives||[]).length||!r.some(function(q){return q.text==='Amber'&&q.x>=1650&&q.x<=1780&&q.y>=320&&q.y<=390;}))return {status:'stopped',reason:'Fresh fully healed Kaeya and Amber slot at safe Starfell Statue required'};
            api.checkStop();await api.keyPress('VK_2');await api.sleep(500);var after=await observe();
            return {status:'stopped',step:name,fieldFrameId:after.frameId,health:after.hud.health,reason:'Amber selected; verify exact health'};
        });
        if(name==='actTwoStarfellStatueOpen')return api.runActTwoNavigationWithPause(observation,observe,async function(field){
            var moves=0,turns=0,selection=eval(file.readTextSync('act-two-interaction.js')+'\nActTwoInteraction;');
            // Statue recovery admits living Kaeya; Amber keeps its original seventy-percent health floor.
            function safe(o){var h=o&&o.hud,m=o&&o.map;return !!(m&&m.map==='Teyvat'&&Math.hypot(m.x+1323.474,m.y-2566.115)<15&&h&&h.world&&h.groundControls&&!h.climbing&&!h.auto&&!h.dialogueReady&&!h.choice&&h.health&&((h.health.max===1733&&h.health.current>=h.health.max*.7)||(h.health.max===4015&&Number.isInteger(h.health.current)&&h.health.current>0&&h.health.current<=h.health.max))&&Array.isArray(h.enemyBars)&&!h.enemyBars.length&&!(h.objectives||[]).length);}
            while(safe(field)&&moves<4&&turns<8){
                api.checkStop();var m=field.map,dx=-1323.474-m.x,dy=2566.115-m.y,dist=Math.hypot(dx,dy);
                // The prompt can appear before the character reaches the statue's interaction radius.
                if(dist<=3&&selection.selection(field.ocr||[],'Statue of The Seven')==='selected')break;
                if(dist<=2.5)break;
                var target=(Math.atan2(-dy,-dx)*180/Math.PI+360)%360,diff=(m.cameraAngle-target+540)%360-180;
                if(!Number.isFinite(m.cameraAngle))break;
                if(Math.abs(diff)>8){await api.rotate(Math.max(-250,Math.min(250,Math.round(-8*diff))));turns++;await api.sleep(250);}
                else {await api.forward(500);moves++;await api.sleep(350);}
                field=await observe();
            }
            for(var settle=0;settle<2&&safe(field)&&selection.selection(field.ocr||[],'Statue of The Seven')!=='selected';settle++){api.checkStop();await api.sleep(250);field=await observe();}
            if(!safe(field)||Math.hypot(field.map.x+1323.474,field.map.y-2566.115)>3||selection.selection(field.ocr||[],'Statue of The Seven')!=='selected')return {status:'stopped',reason:'Fresh selected Starfell Statue interaction required',moves:moves,turns:turns,fieldFrameId:field.frameId};
            api.checkStop();await api.keyPress('VK_F',field);await api.sleep(900);var after=await observe();
            for(var dialoguePoll=0;dialoguePoll<4&&!after.hud.dialogueReady&&!after.hud.choice;dialoguePoll++){api.checkStop();await api.sleep(250);after=await observe();}
            return {status:'stopped',step:name,reason:'Starfell Statue interaction sent; inspect offering options',moves:moves,turns:turns,fieldFrameId:after.frameId};
        });
        if(name==='actTwoStatueInteractionProbe')return api.runActTwoNavigationWithPause(observation,observe,async function(field){
            var h=field.hud,m=field.map;
            if(!m||m.map!=='Teyvat'||Math.hypot(m.x+1266,m.y-1929.5)>5||!h.world||!h.groundControls||h.climbing||!h.health||h.health.max!==4015||h.health.current<=0||(h.enemyBars||[]).length||(h.objectives||[]).length)return {status:'stopped',reason:'Fresh peaceful Windrise Statue ground required'};
            api.checkStop();await api.keyPress('VK_F');await api.sleep(700);var after=await observe();
            return {status:'stopped',step:name,fieldFrameId:after.frameId,reason:'One reviewed Statue interaction probe; inspect exact resulting UI'};
        });
        if(name==='actTwoStatueOpen')return api.runActTwoNavigationWithPause(observation,observe,async function(field){
            var rows=field.ocr||[],selection=eval(file.readTextSync('act-two-interaction.js')+'\nActTwoInteraction;');
            for(var approach=0;approach<6&&selection.selection(rows,'Statue of The Seven')!=='selected'&&field.map&&Math.abs(field.map.x+1266.34)<1&&field.map.y>=1928&&field.map.y<=1934.2&&Math.abs(field.map.cameraAngle-270)<3&&field.hud.world&&field.hud.groundControls&&!field.hud.climbing&&!(field.hud.enemyBars||[]).length&&((!(field.hud.objectives||[]).length&&field.hud.health&&field.hud.health.max===4015&&field.hud.health.current>0)||(field.hud.objectives||[]).some(t=>['Defeattheambush',"EnterRaptor'sHideout",'Lookforthelocationintheriddle'].includes(t.replace(/\s/g,''))));approach++){api.checkStop();await api.descendClimb(600);await api.sleep(250);field=await observe();rows=field.ocr||[];}
            if(selection.selection(rows,'Statue of The Seven')!=='selected'&&field.map&&field.map.map==='Teyvat'&&Math.abs(field.map.x+1266.5)<=.8&&field.map.y>=1927&&field.map.y<1930.4&&field.map.cameraAngle>=248&&field.map.cameraAngle<=258&&field.hud.world&&field.hud.groundControls&&!field.hud.climbing&&field.hud.health&&field.hud.health.max===4015&&field.hud.health.current>0&&!(field.hud.enemyBars||[]).length&&!(field.hud.objectives||[]).length){api.checkStop();await api.forward(600);await api.sleep(500);field=await observe();rows=field.ocr||[];}
            for(var statuePoll=0;statuePoll<3&&selection.selection(rows,'Statue of The Seven')!=='selected';statuePoll++){api.checkStop();await api.sleep(250);field=await observe();rows=field.ocr||[];}
            if(!field.hud.world||!field.hud.groundControls||field.hud.climbing||(field.hud.enemyBars||[]).length)return {status:'stopped',reason:'Safe Statue approach changed'};
            if((!hasObjective(field,'Offer the Anemoculus to the Statue')&&!hasObjective(field,'Check the suspicious location and eliminate any threats')&&!hasObjective(field,'Defeat the attacking monsters')&&!(field.hud.objectives||[]).some(t=>/^Follow Amber's instructions and take the exam/.test(t)||['Followtherouteandflytothefinishlineintime','Defeattheambush',"EnterRaptor'sHideout",'Lookforthelocationintheriddle'].includes(t.replace(/\s/g,'')))&&(field.hud.objectives||[]).length)||!field.map||Math.hypot(field.map.x+1265.917,field.map.y-1928.381)>8||selection.selection(rows,'Statue of The Seven')!=='selected')return {status:'stopped',reason:'Fresh selected Windrise Statue interaction required'};
            await api.keyPress('VK_F');await api.sleep(900);var after=await observe();
            for(var poll=0;poll<6&&!after.hud.dialogueReady&&!after.hud.choice;poll++){api.checkStop();await api.sleep(300);after=await observe();}
            return {status:'stopped',step:name,frameId:after.frameId,reason:'Statue interaction opened; inspect offering options'};
        });
        if(name==='actTwoStatueSelectKaeya')return api.runActTwoNavigationWithPause(observation,observe,async function(field){
            var sm=field.map,sh=field.hud,sr=field.ocr||[];
            // Keep selection inside the existing eight-unit radius of either verified Statue.
            var knownStatue=sm&&(Math.hypot(sm.x+1265.917,sm.y-1928.381)<=8||Math.hypot(sm.x+1323.474,sm.y-2566.115)<=8);
            if(!sm||sm.map!=='Teyvat'||!knownStatue||!sh.world||!sh.groundControls||sh.climbing||!sh.health||[1363,1733,1740,2372,2451,2764].indexOf(sh.health.max)<0||sh.health.current<=0||sh.health.current>sh.health.max||(sh.enemyBars||[]).length||(sh.objectives||[]).length&&!(sh.objectives||[]).some(t=>/^Follow Amber's instructions and take the exam/.test(t)||['Followtherouteandflytothefinishlineintime','Defeattheambush',"EnterRaptor'sHideout"].includes(t.replace(/\s/g,'')))||sr.filter(r=>r.text==='Kaeya'&&r.x>=1650&&r.x<=1770&&r.y>=430&&r.y<=470).length!==1)return {status:'stopped',reason:'Living starter at Windrise or Starfell Statue with Kaeya slot three required'};
            await api.keyPress('VK_3');await api.sleep(800);var selected=await observe();
            return {status:'stopped',step:name,fieldFrameId:selected.frameId,reason:selected.hud.health&&[2313,2635,4015].indexOf(selected.hud.health.max)>=0?'Kaeya selected; verify recovered health':'Character switch unverified; inspect before further input'};
        });
        if(name==='actTwoCooking')return api.runActTwoCooking(observation,observe);
        if(name==='actTwoChallengeStart')return api.runActTwoNavigationWithPause(observation,observe,async function(field){
            var cm=field.map,ch=field.hud,cr=field.ocr||[];
            if(!cm||cm.map!=='Teyvat'||Math.hypot(cm.x+1407.49,cm.y-2339.86)>5||!ch.world||!ch.groundControls||ch.climbing||!ch.health||ch.health.max!==2313||ch.health.current<1967||ch.enemyBars.length||(ch.objectives||[]).length||cr.filter(r=>r.text==='Start Challenge'&&r.x>=1200&&r.x<=1450&&r.y>=500&&r.y<=550).length!==1||cr.filter(r=>r.text==='F'&&r.x>=1080&&r.x<=1150&&r.y>=500&&r.y<=550).length!==1)return {status:'stopped',reason:'Fresh selected northern challenge pedestal required'};
            await api.keyPress('VK_F');await api.sleep(600);var started=await observe();
            return {status:'stopped',step:name,fieldFrameId:started.frameId,reason:'Challenge started once; inspect objective before further input'};
        });
        if(name==='actTwoCookBack'){
            var doneRows=observation.ocr||[];
            function doneText(t,x0,x1,y0,y1){return doneRows.filter(r=>String(r.text).trim()===t&&r.x>=x0&&r.x<=x1&&r.y>=y0&&r.y<=y1).length===1;}
            if(observation.map||observation.hud.world||!doneText('Cook',100,300,0,80)||!doneText('Auto Cook',700,1000,970,1040)||!doneText('Cooking ingredients required',65,400,400,450)||!doneText('Amber',1650,1850,285,340))return {status:'stopped',reason:'Verified mastered cooking panel required'};
            await api.keyPress('VK_ESCAPE');await api.sleep(500);var doneAfter=await observe();
            return {status:'stopped',step:name,frameId:doneAfter.frameId,reason:'Returned from mastered recipe panel; inspect before closing'};
        }
        if(name==='actTwoCookClose'){
            var cookRows=observation.ocr||[];
            if(!cookRows.some(function(r){return r.text==='Cook'&&r.x>100&&r.x<300&&r.y<80;})||!cookRows.some(function(r){return /^Proficiency: [0-5]\/5$/.test(r.text)&&r.x>1300&&r.y>400&&r.y<470;})||!cookRows.some(function(r){return r.text==='Ingredients'&&r.x>1300&&r.y>550&&r.y<620;}))return {status:'stopped',reason:'Exact initial cooking recipe screen required'};
            await api.keyPress('VK_ESCAPE');await api.sleep(500);await observe();return api.finishActTwoDialogue(observation,observe,{status:'completed',step:name});
        }
        if(name==='actTwoGateJournalClose')return api.runActTwoJournalRecovery(observation,observe);
        if(name==='actTwoJournalClose'){
            if(!observation.hud.journal||!(observation.ocr||[]).some(function(r){return ["Kaeya's Troubles",'Mystery of the Arcadian Ruins','The Art of Cooking','Shadow Over Mondstadt','Mondstadt Glider','They Call Him Raptor','Outrider Style','License to Glide','Collector of Anemo Sigils','Not to be Missed'].indexOf(String(r.text).trim())>=0&&r.x>=850&&r.x<=1400&&r.y>=90&&r.y<=180;}))return {status:'stopped',reason:'Verified prerequisite quest journal required'};
            await api.keyPress('VK_ESCAPE');await api.sleep(500);await observe();
            return api.finishActTwoDialogue(observation,observe,{status:'completed',step:name,questComplete:false});
        }
        if(name==='actTwoWoodExit'){
            if(!(observation.ocr||[]).some(function(r){return r.text==='Wood'&&r.x>800&&r.x<1100&&r.y>830&&r.y<900;}))return {status:'stopped',reason:'Exact Wood dialogue required'};
            if(!observation.hud.choice){await api.keyPress('VK_SPACE');await api.sleep(700);observation=await observe();}
            var bye=(observation.ocr||[]).filter(function(r){return /^(Goodbye\.?|See you\.?|Bye\.?)$/.test(r.text.trim())&&r.x>1000&&r.y>430&&r.y<830;});
            if(bye.length===1)await api.chooseChoice(bye[0].text.trim());
            return api.finishActTwoDialogue(observation,observe,await runDialogue(api,observe,{maxPresses:4,deadlineMs:10000}));
        }
        if(name==='actTwoIndoorMove')return api.runActTwoIndoorMove(observation,observe);
        if(name==='actTwoHqEnter')return api.runActTwoNavigationWithPause(observation,observe,async function(field){
            var rows=field.ocr||[],prompt=rows.filter(function(r){return r.x>=1200&&r.x<=1500&&r.y>=495&&r.y<=580;}).map(function(r){return r.text;}).join(' ');
            if(!(hasObjective(field,'Talk to Kaeya')||hasObjective(field,'Solve the mystery (Go to Kaeya at the Knights of Favonius HQ for a hint)'))||!field.map||Math.hypot(field.map.x+778.26,field.map.y-2243.68)>5||
                !/Enter/.test(prompt)||!/Favonius/.test(prompt)||!/Headquarters/.test(prompt)||
                !rows.some(function(r){return r.text==='F'&&r.x>=1080&&r.x<=1170&&r.y>=490&&r.y<=590;}))
                return {status:'stopped',reason:'Exact headquarters entrance and F prompt required',entryAttempted:false};
            await api.keyPress('VK_F');await api.sleep(900);
            var after=await observe(),polls=0;
            while(polls++<20&&!(after.hud.dialogueReady||after.hud.choice||after.hud.groundControls)){
                api.checkStop();await api.sleep(500);after=await observe();
            }
            return {status:'stopped',step:name,entryAttempted:true,frameId:after.frameId,reason:'Entrance pressed once; inspect interior before movement',questComplete:false};
        });
        // Opening the Blessing panel is separate from offering or healing.
        if(name==='statueBlessingOpen')return api.runStatueBlessingOpen(observation,observe);
        if(name==='actTwoStatueHeal')return api.runActTwoStatue(observation,observe);
        if(name==='actTwoRecover'){
            if(observation&&observation.hud&&!observation.hud.world&&!observation.hud.health&&(observation.ocr||[]).some(function(r){return r.text==='Statue of The Seven'&&r.y>=830&&r.y<=910;})&&(observation.ocr||[]).some(function(r){return String(r.text).replace(/[^0-9]/g,'')==='693306810'&&r.x>1600&&r.y>1020;})){
                var statueRecovery=eval(file.readTextSync('recovery.js')+'\nActOneRecovery;');
                var restored=await statueRecovery.run(observation,api,observe);
                return api.finishActTwoDialogue(observation,observe,Object.assign({step:name,statueRecovery:true},restored));
            }
            if(typeof api.actTwoHideoutPauseReady==='function'&&api.actTwoHideoutPauseReady(observation))return api.finishActTwoDialogue(observation,observe,{status:'completed',step:name,reason:'Recognized hideout HUD; pause only',gameplayInputs:0});
            if(typeof api.actTwoSouvenirReady==='function'&&api.actTwoSouvenirReady(observation)){await api.closeActTwoSouvenir(observation);await api.sleep(600);return api.finishActTwoDialogue(observation,observe,await runDialogue(api,observe,{maxPresses:4,deadlineMs:10000}));}
            if(typeof api.actTwoHideoutExitConfirmTarget==='function'&&api.actTwoHideoutExitConfirmTarget(observation))return api.runActTwoHideoutExitConfirm(observation,observe);
            if(typeof api.actTwoHideoutTutorialReady==='function'&&api.actTwoHideoutTutorialReady(observation))return api.runActTwoHideoutTutorial(observation,observe);
            if(typeof api.actTwoHideoutEntryReady==='function'&&api.actTwoHideoutEntryReady(observation))return api.runActTwoHideoutEntry(observation,observe,true);
            if(api.actTwoHandbookRecoveryReady(observation))return api.runActTwoHandbookRecovery(observation,observe);
            if(typeof api.actTwoExamRecoveryReady==='function'&&api.actTwoExamRecoveryReady(observation))return api.runActTwoExamRecovery(observation,observe);
            if(typeof api.actTwoJournalRecoveryReady==='function'&&api.actTwoJournalRecoveryReady(observation))return api.runActTwoJournalRecovery(observation,observe);
            if(observation.hud.journal)return runQuestStep('actTwoJournalClose',observation,api,observe);
            if((observation.ocr||[]).some(function(r){return r.text==='Statue of The Seven'&&r.y>830&&r.y<900||r.text==='Required Anemoculus'&&r.x>1400&&r.y>820&&r.y<880||r.text==='Worship Statue'&&r.x>1300&&r.y>170&&r.y<230;}))return api.runActTwoStatue(observation,observe);
            if(api.pauseProof(observation)||observation.hud.world)return api.finishActTwoDialogue(observation,observe,{status:'completed',step:name});
            if(observation.hud.dialogueReady||observation.hud.choice||observation.hud.tutorialStep==='wagnerChoice')return api.finishActTwoDialogue(observation,observe,await runDialogue(api,observe));
            await api.closeActTwoForge(observation);return api.finishActTwoDialogue(observation,observe,await runDialogue(api,observe));
        }
        if(name==='actTwoCookOpen')return api.runActTwoNavigationWithPause(observation,observe,async function(field){
            var rows=field.ocr||[];
            var lynn=hasObjective(field,'Give the Chicken-Mushroom Skewer to Lynn')&&field.map&&Math.hypot(field.map.x+1091.7,field.map.y-2170.4)<=3;
            var goodHunter=field.map&&field.map.map==='Teyvat'&&Math.hypot(field.map.x+886.7,field.map.y-2240.3)<=8&&field.hud.health&&[2313,2764,4015].indexOf(field.hud.health.max)>=0&&field.hud.health.current>=Math.ceil(field.hud.health.max*0.85)&&field.hud.health.current<=field.hud.health.max;
            if(!lynn&&!goodHunter)return {status:'stopped',reason:'Known Lynn quest or Good Hunter cooking location required'};
            await api.selectActTwoCook();await api.sleep(300);field=await observe();
            var selected=rows=field.ocr||[],label=rows.filter(function(r){return r.text==='Cook'&&r.x>=1200&&r.x<=1400&&r.y>=480&&r.y<=600;}),prompt=rows.filter(function(r){return r.text==='F'&&r.x>=1080&&r.x<=1170&&r.y>=480&&r.y<=600;});
            if(label.length!==1||prompt.length!==1||Math.abs(label[0].y+label[0].height/2-prompt[0].y-prompt[0].height/2)>=25)return {status:'stopped',reason:'Selected Cook prompt required'};
            await api.keyPress('VK_F');await api.sleep(800);var after=await observe();return {status:'stopped',reason:'Cooking opened once; inspect recipe screen',cookingOpened:true,frameId:after.frameId};
        });
        if(name==='actTwoMushroom')return api.runActTwoNavigationWithPause(observation,observe,async function(field){
            var rows=field.ocr||[],labels=rows.filter(function(r){return r.text==='Mushroom'&&r.x>=1150&&r.x<=1500&&r.y>=450&&r.y<=620;}),prompts=rows.filter(function(r){return r.text==='F'&&r.x>=1080&&r.x<=1170&&r.y>=450&&r.y<=620;});
            if(!hasObjective(field,'Give the Chicken-Mushroom Skewer to Lynn')||!field.map||Math.hypot(field.map.x+1092,field.map.y-2171)>30||labels.length!==1||prompts.length!==1||Math.abs(labels[0].y+labels[0].height/2-prompts[0].y-prompts[0].height/2)>=25)return {status:'stopped',reason:'Exact selected Mushroom at Lynn camp required',pickups:0};
            await api.keyPress('VK_F');await api.sleep(500);var after=await observe();return {status:'completed',pickups:1,frameId:after.frameId,reason:'One mushroom pickup attempted; verify obtained reward'};
        });
        if(name==='actTwoForgeClose'){await api.closeActTwoForge(observation);return api.finishActTwoDialogue(observation,observe,await runDialogue(api,observe));}
        if(name==='actTwoSkewer')return api.runActTwoSkewer(observation,observe);
        if(name==='actTwoHeal'||name==='actTwoHealClose')return api.runActTwoHeal(observation,observe);
        if(name==='actTwoQuestItems')return api.runActTwoQuestItems(observation,observe);
        if(name==='actTwoInformantCombat')return api.runActTwoInformantCombat(observation,observe);
        if(name==='actTwoOre')return api.runActTwoOre(observation,observe);
        if(name==='actTwoMapClose')return api.runActTwoMapClose(observation,observe);
        if(name==='actTwoClueCamera'||name==='actTwoWindmillLookUp')return api.runActTwoClueCamera(observation,observe);
        if(name==='actTwoVisual')return api.runActTwoVisual(observation,observe);
        if(name==='actTwoNativeRoute')return api.runActTwoNativeRoute(observation,observe);
        if(name==='actTwoTownRecovery'||name==='actTwoTownClimb'||name==='actTwoTownRail')return api.runActTwoTownRecovery(observation,observe);
        if(name==='actTwoKaeyaLevel')return api.runActTwoKaeyaLevel(observation,observe);
        if(name==='actTwoTeamUi'){
            var teamAction=await api.actTwoTeamUi();await api.sleep(650);var teamFrame=await observe();
            if(teamAction==='luminaRecoveryMap'){
                if(api.actTwoRecoveryMapReady(teamFrame)){await api.keyPress('VK_M');await api.sleep(750);var recoveryMap=await observe();if(recoveryMap.hud.bigMap)return {status:'completed',step:name,action:teamAction,frameId:recoveryMap.frameId,mapOpened:true};}
                return api.finishActTwoDialogue(teamFrame,observe,{status:'stopped',step:name,reason:'Recovery map unavailable'});
            }
            if(teamAction==='close'||teamAction==='luminaClose')return api.finishActTwoDialogue(teamFrame,observe,{status:'completed',action:teamAction,step:name});
            return {status:'completed',step:name,action:teamAction,frameId:teamFrame.frameId,questComplete:false};
        }
        // Catalogue commands end after one explicit operation, even when tracking opens the map.
        if (['handbookCatalogueScroll','handbookCatalogueSelect','handbookCatalogueTrack'].includes(name)) {
            var catalogueTarget = await api.handbookCatalogue(name, observation);
            await api.sleep(650);
            var catalogueFrame = await observe();
            return {status:'completed',step:name,action:catalogueTarget.action,target:catalogueTarget,
                frameId:catalogueFrame.frameId,mapOpened:!!(catalogueFrame.hud && catalogueFrame.hud.bigMap),
                claimAttempted:false,questComplete:false};
        }
        if(['actTwoHandbookTalent','actTwoHandbookWeapon','actTwoHandbookEnemies','actTwoHandbookEasyCategory','actTwoHandbookEasySelect','actTwoHandbookEnemyCategory','actTwoHandbookEnemyScroll','actTwoHandbookScroll','actTwoHandbookRift','actTwoHandbookArtifact','actTwoHandbookPanel','actTwoHandbookExperienceScroll'].includes(name)||name==='actTwoHandbookClaim'||name==='actTwoHandbookNext'||name==='actTwoHandbookPrevious'||name==='actTwoHandbookMage'||name==='actTwoHandbookDomains'||name==='actTwoHandbookExperience'){
            var handbookTarget=await api.actTwoHandbookClaim(name==='actTwoHandbookEasyCategory'?'easyCategory':name==='actTwoHandbookEasySelect'?'easySelect':name==='actTwoHandbookEnemyCategory'?'enemyCategory':name==='actTwoHandbookEnemyScroll'?'enemyScroll':name==='actTwoHandbookExperienceScroll'?'experienceScroll':name==='actTwoHandbookPanel'?'panelScroll':name==='actTwoHandbookArtifact'?'artifact':name==='actTwoHandbookRift'?'rift':name==='actTwoHandbookScroll'?'scrollDomains':name==='actTwoHandbookTalent'?'talent':name==='actTwoHandbookWeapon'?'weapon':name==='actTwoHandbookEnemies'?'enemies':name==='actTwoHandbookExperience'?'experience':name==='actTwoHandbookDomains'?'domains':name==='actTwoHandbookMage'?'mage':name==='actTwoHandbookPrevious'?'previous':name==='actTwoHandbookNext');await api.sleep(650);var handbookFrame=await observe();
            var handbookResult={status:'completed',step:name,action:handbookTarget.action,objective:handbookTarget.objective,frameId:handbookFrame.frameId,claimAttempted:handbookTarget.action==='claim',questComplete:false};
            if(handbookTarget.action==='close'){
                for(var closePoll=0;closePoll<5&&!handbookFrame.hud.world&&!api.pauseProof(handbookFrame);closePoll++){api.checkStop();await api.sleep(250);handbookFrame=await observe();}
                return api.finishActTwoDialogue(observation,observe,handbookResult);
            }
            return handbookResult;
        }
        if(['actTwoHandbook','actTwoCharacter','actTwoWorldMap','actTwoJournalOpen','actTwoAccountMenu'].indexOf(name)>=0)return api.runActTwoMenu(observation,observe);
        if(name==='actTwoRankReward'){
            var rewardAction=await api.actTwoRankReward();await api.sleep(650);var rewardFrame=await observe();
            if(rewardAction==='close')return api.finishActTwoDialogue(observation,observe,await runDialogue(api,observe));
            return {status:'completed',step:name,action:rewardAction,frameId:rewardFrame.frameId,claimAttempted:rewardAction==='claim',questComplete:false};
        }
        if(name==='actTwoAmberTalk'||name==='actTwoLynnTalk'||name==='actTwoVileTalk'||name==='actTwoKaeyaReport'||name==='actTwoJackTalk'||name==='actTwoMarjorieTalk'||name==='actTwoCyrusTalk'||name==='actTwoGuildTalk'||name==='actTwoWagnerTalk'||name==='actTwoKaeyaTalk'||name==='actTwoWaypoint') {
            var townNpc=name==='actTwoMarjorieTalk'?'Marjorie':name==='actTwoJackTalk'?'Jack':name==='actTwoAmberTalk'?'Amber':name==='actTwoLynnTalk'?'Lynn':name==='actTwoVileTalk'?'Vile':name==='actTwoKaeyaReport'?'Kaeya':name==='actTwoCyrusTalk'?'Cyrus':name==='actTwoWaypoint'?'Teleport Waypoint':name==='actTwoKaeyaTalk'?'Kaeya':name==='actTwoWagnerTalk'?'Wagner':'Katheryne',townObjective=name==='actTwoMarjorieTalk'?'Talk to the shop owner, Marjorie':name==='actTwoJackTalk'?'Talk to Jack':name==='actTwoAmberTalk'?'Talk to Amber':name==='actTwoLynnTalk'?'Speak to Lynn':name==='actTwoVileTalk'?'Talk to the informant':name==='actTwoKaeyaReport'?'Report to Kaeya':name==='actTwoCyrusTalk'?"Go to the Adventurers' Guild and listen to their report":(name==='actTwoKaeyaTalk'||name==='actTwoWaypoint')?'Talk to Kaeya':name==='actTwoWagnerTalk'?'Talk to Wagner the blacksmith':'Talk to Katheryne for more details';
            if(observation.hud.dialogueReady||observation.hud.choice||observation.hud.tutorialStep==='wagnerChoice')return api.finishActTwoDialogue(observation,observe,await runDialogue(api,observe));
            return api.runActTwoNavigationWithPause(observation,observe,async function(field){
                if(name==='actTwoLynnTalk'&&hasObjective(field,'Give the Chicken-Mushroom Skewer to Lynn')&&field.map&&Math.hypot(field.map.x+1091.7,field.map.y-2170.4)<1){
                    for(var face=0;face<4;face++){
                        if(!field.hud.world||!field.hud.health||field.hud.health.current!==1700||field.hud.climbing||(field.hud.enemyBars||[]).length||!field.map||!Number.isFinite(field.map.cameraAngle))return {status:'stopped',reason:'Lynn facing evidence changed'};
                        var diff=(field.map.cameraAngle-17+540)%360-180;if(Math.abs(diff)<=8)break;
                        await api.rotate(Math.max(-750,Math.min(750,Math.round(-8*diff))));await api.sleep(250);field=await observe();
                    }
                    if(!(field.ocr||[]).some(function(r){return r.text==='Lynn'&&r.x>=1150&&r.x<=1500&&r.y>=480&&r.y<=600;})){await api.forward(100);await api.sleep(300);field=await observe();}
                }
                var rows=field.ocr||[];
                if(name==='actTwoLynnTalk'&&typeof api.selectActTwoLynn==='function'&&await api.selectActTwoLynn()){await api.sleep(300);field=await observe();rows=field.ocr||[];}
                var lynnDelivery=name==='actTwoLynnTalk'&&(hasObjective(field,'Give the Chicken-Mushroom Skewer to Lynn')||rows.some(function(r){return r.text==='Give the Chicken-Mushroom Skewer'&&r.x>=65&&r.x<=100&&r.y>=230&&r.y<=310;})&&rows.some(function(r){return r.text==='to Lynn'&&r.x>=65&&r.x<=100&&r.y>=260&&r.y<=350;}));
                var ironObjective=name==='actTwoWagnerTalk'&&rows.some(function(r){return r.text==='Collect three Iron Chunks and give'&&r.x>=65&&r.x<=100&&r.y>=230&&r.y<=310;})&&
                    rows.some(function(r){return r.text==='them to Wagner'&&r.x>=65&&r.x<=100&&r.y>=260&&r.y<=345;});
                var rankReturn=name==='actTwoGuildTalk'&&typeof api.actTwoRankReturnReady==='function'&&api.actTwoRankReturnReady();
                var jackAvailable=name==='actTwoJackTalk'&&field.map&&field.map.map==='Teyvat'&&Math.hypot(field.map.x+846.2,field.map.y-2189.2)<8&&field.hud.groundControls&&!field.hud.climbing&&field.hud.health&&field.hud.health.current===2313&&field.hud.health.max===2313&&field.hud.enemyBarDiagnostic&&Array.isArray(field.hud.enemyBars)&&!field.hud.enemyBars.length&&!(field.hud.objectives||[]).length;
                var cyrusAvailable=name==='actTwoCyrusTalk'&&field.map&&field.map.map==='Teyvat'&&Math.hypot(field.map.x+838,field.map.y-2187)<8&&field.hud.groundControls&&!field.hud.climbing&&field.hud.health&&field.hud.health.current===2313&&field.hud.health.max===2313&&field.hud.enemyBarDiagnostic&&Array.isArray(field.hud.enemyBars)&&!field.hud.enemyBars.length&&!(field.hud.objectives||[]).length;
                var cyrusReturn=name==='actTwoCyrusTalk'&&hasObjective(field,'Talk to Cyrus')&&field.map&&field.map.map==='Teyvat'&&Math.hypot(field.map.x+838,field.map.y-2187)<8&&field.hud.groundControls&&!field.hud.climbing&&field.hud.health&&field.hud.health.max===2635&&field.hud.health.current===2635&&field.hud.enemyBarDiagnostic&&Array.isArray(field.hud.enemyBars)&&!field.hud.enemyBars.length;
                for(var amberSettle=0;name==='actTwoAmberTalk'&&amberSettle<2&&!field.hud.interact&&field.hud.world&&field.hud.groundControls&&!field.hud.climbing&&field.hud.health&&field.hud.health.current>=field.hud.health.max*.9&&(rows||[]).some(r=>r.text==='Amber'&&r.x>=1150&&r.x<=1500&&r.y>=480&&r.y<=600);amberSettle++){await api.sleep(150);field=await observe();rows=field.ocr||[];}
                var amberRetry=name==='actTwoAmberTalk'&&field.map&&field.map.map==='Teyvat'&&(Math.hypot(field.map.x+1309.18,field.map.y-1721.85)<=8||Math.hypot(field.map.x+698.99219,field.map.y-2347.92676)<=3||Math.hypot(field.map.x+772.97,field.map.y-2242.88)<=4)&&field.hud.groundControls&&!field.hud.climbing&&field.hud.health&&field.hud.health.max===4015&&field.hud.health.current>=4015*.9&&field.hud.health.current<=4015&&Array.isArray(field.hud.enemyBars)&&field.hud.enemyBars.length===0&&(field.hud.objectives||[]).some(t=>String(t).replace(/\s/g,'')==="FollowAmber'sinstructionsandtaketheexamagain"||Math.hypot(field.map.x+772.97,field.map.y-2242.88)<=4&&String(t).replace(/\s/g,'')==='Followtherouteandflytothefinishlineintime');
                if(!field.hud.interact||!(hasObjective(field,townObjective)||amberRetry||ironObjective||lynnDelivery||rankReturn||jackAvailable||cyrusAvailable||cyrusReturn)||
                    rows.filter(function(r){return r.text===townNpc&&r.x>=1150&&r.x<=1500&&r.y>=480&&r.y<=600;}).length!==1||
                    rows.filter(function(r){return r.text==='F'&&r.x>=1080&&r.x<=1170&&r.y>=480&&r.y<=600;}).length!==1)
                    return {status:'stopped',reason:'Exact '+townNpc+' interaction required'};
                if(name==='actTwoAmberTalk'||name==='actTwoLynnTalk'||name==='actTwoVileTalk'||name==='actTwoJackTalk'||name==='actTwoMarjorieTalk'||name==='actTwoCyrusTalk'||name==='actTwoKaeyaReport'){
                    var label=rows.filter(function(r){return r.text===townNpc&&r.x>=1150&&r.x<=1500&&r.y>=480&&r.y<=600;})[0],prompt=rows.filter(function(r){return r.text==='F'&&r.x>=1080&&r.x<=1170&&r.y>=480&&r.y<=600;})[0];
                    if(!(Math.abs((label.y+label.height/2)-(prompt.y+prompt.height/2))<25))return {status:'stopped',reason:townNpc+' interaction must be selected'};
                }
                var preparedFinal=name==='actTwoAmberTalk'&&typeof api.takeFinalTrialPlan==='function'&&api.takeFinalTrialPlan(field);
                await api.keyPress('VK_F');await api.sleep(900);
                var dialogueResult=await runDialogue(api,observe);
                if(preparedFinal&&dialogueResult.reason==='world_returned')return api.runActTwoFinalTrial(await observe(),observe,dialogueResult);
                return dialogueResult;
            });
        }
        if(name==='actTwoDaytime')return api.runActTwoDaytime(observation,observe);
        if(name==='actTwoMap') {
            api.checkStop();api.requireInputReady();var mapAction=await api.actTwoMap();await api.sleep(600);
            var mapAfter=await observe(),pause=false,polls=0;
            if(mapAction==='teleport'){
                var deadline=api.now()+25000;
                while(api.now()<deadline&&polls++<24){
                    api.checkStop();
                    if(mapAfter.hud.world&&await api.pauseWorldInventory()){
                        await api.sleep(600);mapAfter=await observe();pause=!!api.pauseProof(mapAfter);break;
                    }
                    await api.sleep(350);mapAfter=await observe();
                }
            }
            return {status:'stopped',step:name,action:mapAction,frameId:mapAfter.frameId,pauseVerified:pause,polls:polls,reason:'Map action attempted once; verify destination',questComplete:false};
        }
        if(name==='actTwoJournal') {
            api.checkStop();api.requireInputReady();await api.actTwoJournal();await api.sleep(500);
            var journalAfter=await observe();
            if(journalAfter.hud.world)return api.finishActTwoDialogue(observation,observe,{status:'completed',step:name,questComplete:false});
            return {status:'stopped',step:name,frameId:journalAfter.frameId,reason:'Authorized quest journal action completed; inspect selected objective',questComplete:false};
        }
        if(name==='accountSavedUi') {
            api.checkStop();api.requireInputReady();await api.accountSavedUi();await api.sleep(600);
            var savedAccountScreen=await observe();
            return {status:'stopped',step:name,frameId:savedAccountScreen.frameId,reason:'Saved-account UI action sent once; verify next screen',accountVerified:false};
        }
        if(name==='accountSwitchTitle'||name==='accountSwitchConfirm') {
            api.checkStop();api.requireInputReady();
            if(name==='accountSwitchTitle')api.accountSwitchTitle();else await api.accountSwitchConfirm();
            await api.sleep(600);
            var accountScreen=await observe();
            return {status:'stopped',step:name,frameId:accountScreen.frameId,reason:'Account-switch control clicked once; inspect next screen',accountVerified:false};
        }
        if(name==='accountSwitchClose') {
            api.checkStop();api.requireInputReady();await api.accountSwitchClose();
            await api.sleep(500);
            return {status:'stopped',step:name,reason:'Normal game-close chord sent once for account switching; verify process and title before continuing',accountVerified:false};
        }
        if(name==='reconnectGame') {
            api.checkStop();
            if(!actOneReconnectTarget(observation,api.now()))return {status:'stopped',step:name,clicks:0,reason:'Exact connection-timeout dialog not verified'};
            api.requireInputReady();api.reconnectGame();
            await api.sleep(800);api.checkStop();
            var next=await observe();
            return {status:'stopped',step:name,clicks:1,frameId:next.frameId,
                reason:'Connection-timeout confirmation sent once; inspect fresh state before further input',reconnectionVerified:false};
        }
        if(name==='lisaClimb')return api.runLisaClimb(observation,observe);
        if(name==='lisaTravelAmber')return api.runLisaTravelAmber(observation,observe);
        if(name==='lisaTravelTraveler')return api.runLisaTravelAmber(observation,observe);
        if(name==='lisaCloseThreat')return api.runLisaCloseThreat(observation,observe);
        if(name==='lisaLookDown')return api.runLisaCloseThreat(observation,observe);
        if(name==='lisaGlide')return api.runLisaGlide(observation,observe);
        if(name==='lisaVisualMove')return api.runLisaVisualMove(observation,observe);
        if(name==='lisaTeamClose')return api.runLisaTeamClose(observation,observe);
        if(name==='lisaKaeyaLevel')return api.runLisaKaeyaLevel(observation,observe);
        if(name==='lisaTeamReview')return api.runLisaTeamReview(observation,observe);
        if(name==='lisaWeaponSwitch')return api.runLisaWeaponSwitch(observation,observe);
        if(name==='lisaWeaponChoice')return api.runLisaWeaponChoice(observation,observe);
        if(name==='lisaTeamInspect')return api.runLisaTeamInspect(observation,observe);
        // The fixed Starfell inventory entry has its own admission; legacy map steps remain unchanged.
        if(name==='actTwoStarfellInventoryTeleport')return api.runLisaWindriseTeleport(observation,observe);
        if(name==='lisaWindriseTeleport'||name==='actTwoGateTeleport'||name==='actTwoCityTeleport'||name==='actTwoWindriseTeleport'||name==='actTwoLionTeleport'||name==='actTwoNorthTeleport'||name==='actTwoStarfellTeleport'||name==='actTwoCoastTeleport'||name==='actTwoSpringvaleTeleport')return api.runLisaWindriseTeleport(observation,observe);
        if(name==='lisaTempleMapInspect')return api.runLisaTempleMapInspect(observation,observe);
        if(name==='lisaTempleTeleport')return api.runLisaTempleTeleport(observation,observe);
        if(name==='combatStatueRetreat')return api.runCombatStatueRetreat(observation,observe);
        if(name==='receiveStarfellBlessing')return api.withStarfellBlessing(observation,observe,receiveStarfellBlessing);
        if(name==='combatStatueHeal')return api.runCombatStatueHeal(observation,observe);
        if(name==='lisaStatueRecovery')return api.runLisaStatueRecovery(observation,observe);
        if(name==='lionFieldCombat'||name==='lionFieldProbe')return api.runLionFieldCombat(observation,observe);
        if(name==='windriseReveal')return api.runWindriseReveal(observation,observe);
        if(name==='lionFalconWaypoint'||name==='lisaWolfWaypoint') {
            if(typeof api.lionFalconWaypointReady!=='function'||typeof api.teleportLionFalconWaypoint!=='function'||!api.lionFalconWaypointReady(observation))
                return {status:'stopped',step:name,reason:'Fresh safe Lisa objective required for unlocked waypoint teleport',frameId:observation.frameId};
            var teleportBegan=api.now();await api.teleportLionFalconWaypoint();var teleportMs=api.now()-teleportBegan;
            var arrival=await observe(),polls=0;
            for(;polls<12&&!arrival.hud.world;polls++){api.checkStop();await api.sleep(500);arrival=await observe();}
            var destinationVerified=name==='lionFalconWaypoint'||arrival.map&&arrival.map.map==='Teyvat'&&
                Math.hypot(arrival.map.x+1642.421,arrival.map.y-2163.664)<=20;
            return {status:arrival.hud.world&&destinationVerified?'completed':'stopped',step:name,
                reason:'One unlocked '+(name==='lisaWolfWaypoint'?'Wolf temple':'Falcon waypoint')+' teleport attempted; inspect arrival',
                destinationVerified:!!destinationVerified,nativeTeleportMs:teleportMs,polls:polls,frameId:arrival.frameId};
        }
        if(name==='lionLocalPause') return api.runLionLocalPause(observation,observe);
        if(name==='lionVisualMove') return api.runLionVisualMove(observation,observe);
        if(name==='lionStart') return runLionEntryStart(name,observation,api,observe,false);
        if(name==='lionPartyStart') return runLionEntryStart(name,observation,api,observe,true);
        if(name==='wolfCharactersOpen') {
            var characterClose=api.wolfCharactersFoodCloseReady(observation),characterResume=!characterClose&&typeof api.wolfCharactersPauseContinueReady==='function'&&api.wolfCharactersPauseContinueReady(observation);
            if(!characterClose&&!characterResume)
                return {status:'stopped',step:name,reason:'Fresh Wolf food grid required; no character-menu input sent',inventoryCloseAttempts:0,characterMenuAttempts:0,characterMenuVerified:false,levelUpAttempts:0};
            if(characterClose)await api.wolfCharactersFoodClose();else await api.wolfCharactersPauseContinue();
            await api.sleep(450);
            var characterActive=await observe(),characterPolls=0;
            while(!api.wolfCharactersOpenReady(characterActive)&&characterPolls<3) {
                api.checkStop();await api.sleep(200);characterActive=await observe();characterPolls++;
            }
            if(!api.wolfCharactersOpenReady(characterActive))
                return {status:'stopped',step:name,reason:'Fresh living Wolf HUD unavailable after bounded read-only transition polls',inventoryCloseAttempts:characterClose?1:0,pauseResumeAttempts:characterResume?1:0,readOnlyPolls:characterPolls,characterMenuAttempts:0,characterMenuVerified:false,levelUpAttempts:0,frameId:characterActive&&characterActive.frameId};
            await api.wolfCharactersOpen();await api.sleep(600);
            var characterMenu=await observe(),characterVerified=api.wolfCharactersMenuVisible(characterMenu);
            for(var characterMenuPoll=0;!characterVerified&&characterMenuPoll<3;characterMenuPoll++) {
                api.checkStop();await api.sleep(200);characterMenu=await observe();characterVerified=api.wolfCharactersMenuVisible(characterMenu);
            }
            return {status:characterVerified?'completed':'stopped',step:name,reason:characterVerified?'English character menu verified; no level-up attempted':'One character-menu input sent; menu unverified',
                inventoryCloseAttempts:characterClose?1:0,pauseResumeAttempts:characterResume?1:0,readOnlyPolls:characterPolls,characterMenuAttempts:1,characterMenuVerified:!!characterVerified,levelUpAttempts:0,frameId:characterMenu&&characterMenu.frameId};
        }
        if(name==='wolfObserveBurst'||name==='wolfPlatformObserve') {
            var burst=[],burstStart=api.now(),burstSession=observation&&observation.session;
            var burstCount=name==='wolfPlatformObserve'?16:4;
            function validBurstFrame(o) {
                return !!(typeof burstSession==='string'&&burstSession.length>0&&o&&o.session===burstSession&&Number.isInteger(o.frameId)&&Number.isFinite(o.timestamp)&&
                    api.now()>=o.timestamp&&api.now()-o.timestamp<=1000);
            }
            if(!validBurstFrame(observation)) return {status:'stopped',step:name,reason:'Fresh same-session initial observation required',observationCount:0};
            burst.push({frameId:observation.frameId,elapsedMs:0,timings:observation.timings||null,surface:observation.hud&&observation.hud.wolfSpikeSurface||null});
            for(var bi=1;bi<burstCount;bi++) {
                if(name==='wolfPlatformObserve')await api.sleep(150);
                api.checkStop();var t0=api.now(),bo=await observe();api.checkStop();
                if(!validBurstFrame(bo)||burst.some(function(x){return x.frameId===bo.frameId;}))
                    return {status:'stopped',step:name,reason:'Fresh distinct same-session observation required',observationCount:burst.length,frameIds:burst.map(function(x){return x.frameId;})};
                burst.push({frameId:bo.frameId,elapsedMs:api.now()-t0,timings:bo.timings||null,surface:bo.hud&&bo.hud.wolfSpikeSurface||null});
            }
            var elapsed=burst.slice(1).map(function(x){return x.elapsedMs;}),sum=elapsed.reduce(function(a,b){return a+b;},0);
            return {status:'completed',step:name,frameId:burst[burst.length-1].frameId,observationCount:burst.length,frameIds:burst.map(function(x){return x.frameId;}),
                totalElapsedMs:api.now()-burstStart,perObservationMs:elapsed,minObservationMs:Math.min.apply(null,elapsed),
                maxObservationMs:Math.max.apply(null,elapsed),meanObservationMs:sum/elapsed.length,
                observationTimings:burst.slice(1).map(function(x){return x.timings;})};
        }
        if(name==='wolfLootInteract') {
            var lootFrame=observation,lootContinue=0,picked=[];
            if(api.wolfLootContinueReady(lootFrame)) {
                api.checkStop();api.wolfContinue();lootContinue=1;await api.sleep(450);lootFrame=await observe();
                for(var lootPoll=0;lootPoll<2&&!api.wolfLootReady(lootFrame);lootPoll++) {
                    api.checkStop();await api.sleep(200);lootFrame=await observe();
                }
            }
            if(!api.wolfLootReady(lootFrame)) return {status:'stopped',step:name,reason:'Fresh selected known chest loot not verified; no F sent',
                continueAttempts:lootContinue,lootAttempts:0,frameId:lootFrame&&lootFrame.frameId};
            var lootBaseline={current:lootFrame.hud.health.current,max:lootFrame.hud.health.max};
            for(var lootIndex=0;lootIndex<4&&api.wolfLootReady(lootFrame,lootBaseline);lootIndex++) {
                api.checkStop();picked.push(await api.wolfLootInteract(lootBaseline));await api.sleep(250);lootFrame=await observe();
            }
            return {status:'completed',step:name,reason:'Bounded known chest loot interactions observed; inspect fresh result',
                continueAttempts:lootContinue,lootAttempts:picked.length,items:picked,frameId:lootFrame&&lootFrame.frameId};
        }
        if(name==='wolfChestInteract') {
            var chestFrame=observation,continueCount=0;
            if(api.wolfChestContinueReady(chestFrame)) {
                api.checkStop();api.wolfContinue();continueCount=1;await api.sleep(450);chestFrame=await observe();
                for(var chestPoll=0;chestPoll<3&&!api.wolfChestReady(chestFrame);chestPoll++) {
                    api.checkStop();await api.sleep(250);chestFrame=await observe();
                }
            }
            if(!api.wolfChestReady(chestFrame)) return {status:'stopped',step:name,reason:'Fresh healthy Common Chest prompt not verified; no F sent',
                continueAttempts:continueCount,chestAttempts:0,frameId:chestFrame&&chestFrame.frameId};
            api.checkStop();await api.wolfChestInteract();await api.sleep(800);var chestAfter=await observe();
            return {status:'completed',step:name,reason:'One verified Common Chest interaction; inspect fresh loot or encounter',
                continueAttempts:continueCount,chestAttempts:1,frameId:chestAfter&&chestAfter.frameId};
        }
        if(name==='windowedGame') {
            if(!actOneWindowedGameReady(observation,api.now()))
                return {status:'stopped',step:name,reason:'Fresh safe world HUD with numeric health >= 60% required',frameId:observation&&observation.frameId||null,clicks:0};
            var change;
            try {api.checkStop();api.requireInputReady();change=await api.windowedGame();}
            catch(e) {return {status:'stopped',step:name,reason:String(e&&e.message||e),frameId:observation.frameId||null,clicks:0};}
            if(change&&change.action==='noop') {
                var noopInfo=change.info,noopDecision=actOneWindowModeDecision(noopInfo,noopInfo&&noopInfo.windowsSessionId);
                if(noopDecision!=='noop') return {status:'stopped',step:name,reason:'Already-windowed verification failed',frameId:observation.frameId||null,clicks:0,windowInfo:noopInfo};
                return {status:'completed',step:name,reason:'Game is already windowed; no input sent',frameId:observation.frameId||null,clicks:0,
                    clientWidth:noopInfo.gameWindow.clientWidth,clientHeight:noopInfo.gameWindow.clientHeight,fillsDesktop:noopInfo.fillsDesktop,windowInfo:noopInfo};
            }
            await api.sleep(700);var next=await observe(),info;
            try {info=api.windowInfo();}
            catch(e) {return {status:'stopped',step:name,reason:String(e&&e.message||e),frameId:next&&next.frameId||null,clicks:1,windowInfo:null};}
            var postSafe=actOneWindowedGameReady(next,api.now()),postDecision=actOneWindowModeDecision(info,info&&info.windowsSessionId);
            var verified=postDecision==='noop'&&postSafe;
            return {status:verified?'completed':'stopped',step:name,
                reason:verified?'Windowed 1920x1080 game client verified on 2560x1440 desktop':'Windowed geometry or safe world HUD not verified after Alt+Enter',
                frameId:next&&next.frameId||null,clicks:1,holdMs:change&&change.holdMs||null,
                clientWidth:info&&info.gameWindow&&info.gameWindow.clientWidth||null,
                clientHeight:info&&info.gameWindow&&info.gameWindow.clientHeight||null,
                desktopWidth:info&&info.desktop&&info.desktop.virtualBounds&&info.desktop.virtualBounds.width||null,
                desktopHeight:info&&info.desktop&&info.desktop.virtualBounds&&info.desktop.virtualBounds.height||null,
                fillsDesktop:info&&info.fillsDesktop,windowInfo:info};
        }
        if(name==='windowInfo') {
            try {api.checkStop();api.requireInputReady();return {status:'completed',step:name,reason:'Read-only game window diagnostics',info:api.windowInfo(),frameId:observation&&observation.frameId||null};}
            catch(e) {return {status:'stopped',step:name,reason:String(e&&e.message||e),frameId:observation&&observation.frameId||null};}
        }
        if(name==='enterGame') {
            var current=observation,target=null,preflightObservations=0,preflightDeadline=api.now()+5000;
            while(true) {
                api.checkStop();preflightObservations++;
                if(actOneEnterGameAuthPrompt(current&&current.ocr))
                    return {status:'stopped',step:name,reason:'Authentication or verification prompt appeared; inspect manually',clicks:0,
                        preflightObservations:preflightObservations,frameId:current&&current.frameId||null,preState:'authPrompt'};
                if(current&&current.hud&&current.hud.world===true)
                    return {status:'stopped',step:name,reason:'World HUD appeared before title entry; inspect current session',clicks:0,
                        preflightObservations:preflightObservations,frameId:current.frameId||null,preState:'worldHud'};
                if(!actOneEnterGameTitleFrame(current,api.now()))
                    return {status:'stopped',step:name,reason:'Unknown or unsafe screen before title entry',clicks:0,
                        preflightObservations:preflightObservations,frameId:current&&current.frameId||null,preState:'unknownScreen'};
                target=actOneEnterGameTarget(current,api.now());
                if(target) break;
                if(preflightObservations>=10||api.now()>=preflightDeadline)
                    return {status:'stopped',step:name,reason:'Exact title entry pair did not appear within the bounded wait',clicks:0,
                        preflightObservations:preflightObservations,frameId:current.frameId||null,preState:'titlePromptPulse'};
                await api.sleep(Math.min(300,preflightDeadline-api.now()));
                current=await observe();
            }
            var inputStarted=api.now(),clickProof;
            try {
                api.checkStop();api.requireInputReady();
                clickProof=api.startGame();
            } catch(e) {
                return {status:'stopped',step:name,reason:String(e&&e.message||e),clicks:0,preflightObservations:preflightObservations,frameId:current.frameId};
            }
            return await pollEntryWorld(current,api,observe,{step:name,began:inputStarted,deadline:api.now()+30000,titleClicked:true,
                titleProof:clickProof,preflightObservations:preflightObservations,autoDoor:true});
        }
        if(name==='enterWorld') {
            var doorTarget=actOneEnterWorldTarget(observation,api.now());
            if(!doorTarget) return {status:'stopped',step:name,reason:'Fresh exact bottom door Click to Begin prompt required',clicks:0,
                phaseClicks:{title:0,door:0},preState:actOneEnterGameAuthPrompt(observation&&observation.ocr)?'authPrompt':'unknownScreen',frameId:observation&&observation.frameId||null};
            var doorStart=api.now(),doorProof;
            try {api.checkStop();api.requireInputReady();doorProof=api.startGame('enterWorld');}
            catch(e) {return {status:'stopped',step:name,reason:String(e&&e.message||e),clicks:0,phaseClicks:{title:0,door:0},frameId:observation.frameId||null};}
            return await pollEntryWorld(observation,api,observe,{step:name,began:doorStart,deadline:api.now()+30000,doorClicked:true,doorProof:doorProof});
        }
        if(name==='falconEngage') {
            api.falconContinue();await api.sleep(500);var next=await observe(),hp0=next.hud.health;
            for(var i=0;i<3;i++){if(!hp0||!next.hud.health||hp0.current-next.hud.health.current>hp0.max*0.1||(next.hud.enemyBars||[]).length)break;await api.falconMove('VK_W',800);await api.sleep(200);next=await observe();}
            var paused=false;
            for(var p=0;p<3;p++){await api.falconPause();await api.sleep(600);next=await observe();paused=next.ocr.some(function(r){return r.text.trim()==='Continue Challenge';});if(paused||!next.hud.health)break;}
            return {status:paused?'completed':'stopped',reason:paused?'Bounded approach to enemy room; pause verified':'Domain pause not confirmed',step:name,paused:paused,frameId:next.frameId};
        }
        if(name==='falconRanged') {
            var current=observation,hp0=current.hud.health,shots=0,reason='Ranged shot limit',started=api.now();
            try {
                // The first shot is authorized at the operator-verified crosshair.
                while(shots<5&&api.now()-started<20000){
                    api.checkStop();var hp=current.hud.health;
                    if(!hp0||!hp||hp.current/hp.max<0.6||hp0.current-hp.current>hp0.max*0.2){reason='Ranged health guard';break;}
                    if(shots>0){
                        var bars=current.hud.enemyBars||[];if(!bars.length){reason='No fresh ranged target';break;}
                        for(var a=0;a<2;a++) {bars=current.hud.enemyBars||[];if(!bars.length)break;bars.sort(function(x,y){return Math.abs(x.x-960)-Math.abs(y.x-960);});await api.falconRangedAction('aim',bars[0]);await api.sleep(150);current=await observe();}
                        if(!(current.hud.enemyBars||[]).some(function(b){return Math.abs(b.x-960)<55&&Math.abs(b.y+45-540)<60;})){reason='Ranged aim did not settle';break;}
                    }
                    await api.sleep(1800);current=await observe();
                    if(api.now()-started>=20000){reason='Ranged time limit';break;}
                    hp=current.hud.health;if(!hp||hp.current/hp.max<0.6||hp0.current-hp.current>hp0.max*0.2){reason='Ranged health guard';break;}
                    await api.falconRangedAction('fire');shots++;await api.sleep(1000);current=await observe();
                }
            }catch(e){reason=String(e&&e.message||e);}
            api.checkStop();current=await observe();
            try {await api.falconRangedAction('exit');await api.sleep(350);current=await observe();}catch(e){}
            for(var p=0;p<3&&current.hud.health;p++){await api.falconPause();await api.sleep(600);current=await observe();if(current.ocr.some(function(r){return r.text.trim()==='Continue Challenge';}))break;}
            return {status:'stopped',reason:reason,step:name,shots:shots,paused:current.ocr.some(function(r){return r.text.trim()==='Continue Challenge';}),elapsedMs:api.now()-started,frameId:current.frameId};
        }
        if(/^falconAim(Left|Right|Up|Down)(Fine)?$/.test(name)){api.falconAdjustAim(name);await api.sleep(180);var next=await observe();return {status:'completed',reason:'Bounded aimed camera correction',step:name,frameId:next.frameId};}
        if(name==='falconSelectAmber'||name==='falconSelectTraveler') {await api.falconSelectAmber();await api.sleep(500);var next=await observe();return {status:'completed',reason:'Selected domain character; inspect HP',step:name,frameId:next.frameId};}
        if(/^falcon(FoodTab|CancelFood|SelectEgg|SelectMadame|CloseInventory|UseEgg|ReviveTraveler|UseMadame|FeedTraveler|FeedAmber|SelectAmberFood)$/.test(name)) {await api.falconInventoryAction(name);await api.sleep(500);var next=await observe();return {status:'completed',reason:'Inventory action finished; inspect scene',step:name,frameId:next.frameId};}
        if(name==='falconContinue'||name==='falconInventory') {api.falconContinue();await api.sleep(500);var next=await observe();if(name==='falconInventory'){await api.falconInventory();await api.sleep(600);next=await observe();}return {status:'completed',reason:'Domain menu action finished; inspect scene',step:name,frameId:next.frameId};}
        if(name==='falconResume') {var proof=api.falconResume();await api.sleep(500);var next=await observe();return {status:'completed',reason:'Verified Falcon restart handoff; inspect fresh domain scene',step:name,provenance:proof,frameId:next.frameId};}
        if(name==='falconCombat'||name==='falconAmberCombat') return runFalconCombat(observation,api,observe,name);
        if(name==='falconPause') {await api.falconPause();await api.sleep(350);var next=await observe();return {status:'completed',reason:'Requested pause for domain controller repair',step:name,frameId:next.frameId};}
        if(name==='falconLookDown'||name==='falconLookUp') {api.falconPitch(name==='falconLookDown'?250:-250);await api.sleep(180);var next=await observe();return {status:'completed',reason:'Bounded Falcon pitch finished',step:name,frameId:next.frameId};}
        if(name==='falconSight') {await api.falconSight();await api.sleep(300);var next=await observe();return {status:'completed',reason:'Elemental Sight activated; inspect scene',step:name,frameId:next.frameId};}
        if(name==='falconFireAim'||name==='falconExitAim') {await api.falconAimAction(name.slice(6));await api.sleep(name==='falconFireAim'?1600:450);var next=await observe();return {status:'completed',reason:'Bounded Falcon aimed action finished; inspect scene',step:name,frameId:next.frameId};}
        if(name==='falconEnterAim') {await api.falconEnterAim();await api.sleep(450);var next=await observe();return {status:'completed',reason:'Falcon aim requested; inspect scene',step:name,frameId:next.frameId};}
        if(name==='falconRewardInteract') {await api.falconRewardInteract();await api.sleep(800);var next=await observe();return {status:'completed',reason:'Domain reward or exit interaction; inspect outcome',step:name,frameId:next.frameId};}
        if(name==='falconCrystalStrike') {await api.falconCrystalStrike();await api.sleep(700);var next=await observe();return {status:'completed',reason:'Single crystal attack; inspect progress',step:name,frameId:next.frameId};}
        if(name==='falconWindJump') {await api.falconWindJump();await api.sleep(1800);var next=await observe();return {status:'completed',reason:'Wind-current double jump requested; inspect gliding state',step:name,frameId:next.frameId};}
        if(name==='falconGlideForward') {var next=observation;for(var g=0;g<12;g++){await api.falconGlideForward();await api.sleep(100);next=await observe();if(next.hud.groundControls)break;}return {status:'completed',reason:'Bounded Falcon glide finished; inspect landing',step:name,frameId:next.frameId};}
        if(name==='falconDismissPyro'||name==='falconDismissTutorial') {await api.falconDismissPyro();await api.sleep(500);var next=await observe();return {status:'completed',reason:'Recognized Falcon tutorial advance clicked; inspect scene',step:name,frameId:next.frameId};}
        if(/^falconLook(Right|Left)(Fine|Wide)?$/.test(name)) {api.falconRotate((name.indexOf('Right')>=0?1:-1)*(name.endsWith('Fine')?100:name.endsWith('Wide')?750:250));await api.sleep(180);var next=await observe();return {status:'completed',reason:'Bounded Falcon camera turn',step:name,frameId:next.frameId};}
        if(name==='falconOpenDoor') {api.checkStop();var t=api.now();await api.falconOpenDoor();var ms=api.now()-t;await api.sleep(900);var next=await observe();return {status:'completed',reason:'Opened Falcon door; inspect scene',step:name,inputMs:ms,frameId:next.frameId};}
        if(name==='falconConsoleApproach'||name==='falconCorridorAdvance'||name==='falconForward'||name==='falconLeft'||name==='falconRight') {
            var sequence=name==='falconCorridorAdvance'?[['VK_W',800],['VK_W',800],['VK_W',800]]:name==='falconConsoleApproach'?[['VK_W',800],['VK_W',800],['VK_A',600]]:
                [[name==='falconLeft'?'VK_A':name==='falconRight'?'VK_D':'VK_W',800]];
            var hp0=observation.hud.health,inputMs=0,current=observation;
            for(var i=0;i<sequence.length;i++) {
                api.checkStop();
                if(current.hud.interact&&!(current.ocr||[]).some(function(r){return r.text.trim()==='Common Chest'&&r.x>1150&&r.y>400&&r.y<700;})) return {status:'stopped',reason:'Domain interaction available',step:name,frameId:current.frameId,inputMs:inputMs};
                if(!hp0||!current.hud.health||hp0.current-current.hud.health.current>hp0.max*0.1) return {status:'stopped',reason:'Domain health evidence changed',step:name,inputMs:inputMs};
                var t0=api.now();await api.falconMove(sequence[i][0],sequence[i][1]);inputMs+=api.now()-t0;
                await api.sleep(180);current=await observe();
            }
            return {status:'completed',reason:'Bounded Falcon movement finished; inspect scene',step:name,frameId:current.frameId,inputMs:inputMs};
        }
        if(name==='fieldCombat') {
            var began=api.now(),reason='Native combat returned; inspect enemies',current=observation,paused=false,prepared=false;
            try {await api.fieldFightPrepare();prepared=true;await api.sleep(700);current=await observe();for(var f=0;f<4&&!current.hud.world;f++){await api.sleep(350);current=await observe();}await api.fieldSelectTraveler();await api.sleep(500);current=await observe();await api.fieldNativeFight();}
            catch(e){reason=String(e&&e.message||e);}
            current=await observe();if(prepared&&await api.pauseWorldInventory()){for(var p=0;p<4;p++){await api.sleep(500);current=await observe();paused=current.ocr.some(function(r){return r.text.trim()==='Food'&&r.x>100&&r.x<300&&r.y<80;});if(paused)break;}}
            return {status:'stopped',reason:reason,step:name,pausedInventory:paused,elapsedMs:api.now()-began,frameId:current.frameId};
        }
        if(name==='focusGame') return {status:'completed',step:name,reason:'Game focus recovered; inspect fresh scene',frameId:observation&&observation.frameId};
        if(name==='wolfPause') {
            await api.wolfDomainAction();
            var next=observation,paused=false,polls=0;
            // Escape is a toggle: wait for the menu rather than pressing it again.
            for(var pausePoll=0;pausePoll<3;pausePoll++) {
                await api.sleep(pausePoll===0?600:250);next=await observe();polls++;
                var rows=next.ocr||[];
                paused=rows.some(function(r){return r.text&&r.text.trim()==='Continue Challenge';})&&
                    rows.some(function(r){return r.text&&r.text.trim()==='Leave Domain?';});
                if(paused)break;
            }
            return {status:paused?'completed':'stopped',step:name,reason:paused?'Wolf pause menu verified':'Wolf pause menu not verified; inspect fresh scene',pauseVerified:paused,polls:polls,frameId:next.frameId};
        }
        if(name==='wolfReviveKaeyaPrompt') {
            var reviveSession=observation&&observation.session,continueAttempts=0,selectionAttempts=0,current=observation;
            function reviveFresh(o,previous) {
                return !!(typeof reviveSession==='string'&&reviveSession.length>0&&o&&o.session===reviveSession&&Number.isInteger(o.frameId)&&
                    (!previous||o.frameId>previous.frameId)&&Number.isFinite(o.timestamp)&&api.now()>=o.timestamp&&api.now()-o.timestamp<=1000);
            }
            function reviveResult(promptRequested,reason,frameId) {
                return {status:'stopped',step:name,reason:reason,continueAttempts:continueAttempts,selectionAttempts:selectionAttempts,
                    promptRequested:promptRequested,questComplete:false,frameId:frameId||null};
            }
            if(!reviveFresh(current)||typeof api.wolfRevivePromptContinueReady!=='function'||!api.wolfRevivePromptContinueReady(current))
                return reviveResult(false,'Fresh canonical Wolf pause, same-session entry proof, and unused revival permit required',current&&current.frameId);
            api.checkStop();continueAttempts=1;api.wolfRevivePromptContinue();
            await api.sleep(450);api.checkStop();current=await observe();api.checkStop();
            if(!reviveFresh(current,observation)||typeof api.wolfRevivePromptSelectReady!=='function'||!api.wolfRevivePromptSelectReady(current))
                return reviveResult(false,'Continue sent once; fresh unchanged living Amber ground HUD with party proof unavailable',current&&current.frameId);
            api.checkStop();selectionAttempts=1;await api.wolfRevivePromptSelect(current);
            await api.sleep(350);api.checkStop();var afterSelect=await observe();api.checkStop();
            if(!reviveFresh(afterSelect,current))
                return reviveResult(true,'One Kaeya selection sent; fresh post-selection capture unavailable, revive prompt unverified',afterSelect&&afterSelect.frameId);
            return reviveResult(true,'Continue and one Kaeya selection sent; inspect the exact revival prompt before any further action',afterSelect.frameId);
        }
        if(name==='wolfInventoryRecover') {
            if(!api.wolfInventoryContinueReady(observation))
                return {status:'stopped',step:name,reason:'Fresh exact Wolf pause menu unavailable',continueAttempts:0,inventoryAttempts:0,frameId:observation&&observation.frameId};
            await api.wolfInventoryContinue();
            // The live pause-menu fade ignored B at 150 ms; allow the transition
            // to settle without putting a full OCR capture in the active gap.
            await api.sleep(450);
            await api.wolfInventoryOpen();
            await api.sleep(450);
            var inventory=await observe(),ready=api.wolfFoodInventoryReady(inventory);
            for(var fadePoll=0;fadePoll<4&&!ready;fadePoll++) {
                api.checkStop();await api.sleep(250);inventory=await observe();ready=api.wolfFoodInventoryReady(inventory);
            }
            return {status:ready?'completed':'stopped',step:name,reason:ready?'Food inventory screen verified; healing not attempted':'Food inventory screen not verified after one open attempt',continueAttempts:1,inventoryAttempts:1,
                inventoryVerified:!!ready,healingAttempted:false,readOnlyPolls:fadePoll+1,frameId:inventory&&inventory.frameId};
        }
        if(name==='wolfSelectKaeyaFood') {
            if(!api.wolfKaeyaFoodReady(observation))
                return {status:'stopped',step:name,reason:'Fresh known Sweet Madame and Traveler food modal unavailable',selectionAttempts:0,selectionVerified:false,foodConsumed:false,frameId:observation&&observation.frameId};
            await api.wolfSelectKaeyaFood();
            await api.sleep(300);
            var selected=await observe(),verified=!!api.wolfKaeyaFoodSelected(selected);
            return {status:verified?'completed':'stopped',step:name,reason:verified?'Kaeya selection verified; no food used':'Kaeya selection not verified after one click',selectionAttempts:1,selectionVerified:verified,foodConsumed:false,frameId:selected&&selected.frameId};
        }
        if(name==='wolfFeedKaeya') {
            if(!api.wolfFeedKaeyaReady(observation))
                return {status:'stopped',step:name,reason:'Fresh exact Kaeya Sweet Madame modal and quantity-one crop unavailable',foodUseAttempts:0,foodUseAttempted:false,healingVerified:false,frameId:observation&&observation.frameId};
            await api.wolfFeedKaeya();await api.sleep(500);
            var afterFeed=await observe();
            return {status:'stopped',step:name,reason:'One food-use attempt recorded; healing must be verified from active HUD',foodUseAttempts:1,foodUseAttempted:true,healingVerified:false,frameId:afterFeed&&afterFeed.frameId};
        }
        if(['wolfForward','wolfForwardFine','wolfLeft','wolfRight','wolfLookLeft','wolfLookRight','wolfLookDown','wolfLookUp'].indexOf(name)>=0) {await api.wolfDomainAction();await api.sleep(180);var next=await observe();return {status:'completed',step:name,reason:'Bounded Wolf domain action; inspect fresh scene',frameId:next.frameId};}
        if(name==='wolfAdvance') {
            var current=observation,moves=0,inputMs=0,baseline=null,lastFrame=current&&current.frameId;
            function state(o) {
                if(!o||!o.hud||!api.wolfDomainHud(o)) return {ok:false,reason:'Fresh valid Wolf trial HUD unavailable'};
                var h=o.hud,hp=h.health;
                if(!hp||!Number.isFinite(hp.current)||!Number.isFinite(hp.max)||hp.max<=0||hp.current<0||hp.current>hp.max) return {ok:false,reason:'Wolf health unavailable or nonnumeric'};
                var healthFloor=typeof api.wolfRecoveryTravelReady==='function'&&api.wolfRecoveryTravelReady(o)?0.3:0.6;
                if(hp.current/hp.max<healthFloor) return {ok:false,reason:'Wolf health below '+Math.round(healthFloor*100)+'%'};
                if(baseline&&baseline.current-hp.current>baseline.max*0.05) return {ok:false,reason:'Wolf health dropped more than 5%'};
                if(h.interact) return {ok:false,reason:'Wolf interaction available'};
                if(h.enemyBars&&h.enemyBars.length) return {ok:false,reason:'Wolf enemy bars detected'};
                if(h.dialogueReady||h.choice) return {ok:false,reason:'Wolf dialogue or choice detected'};
                if(h.tutorialStep||h.objectiveChanged||h.auto||h.unknownHud) return {ok:false,reason:'Wolf tutorial or unknown HUD state'};
                if(h.groundControls!==true||h.climbing) return {ok:false,reason:'Wolf character is not confirmed grounded'};
                return {ok:true,hp:hp};
            }
            // This bounded walking step has no wall or position-change detector; a cap never proves arrival.
            function result(status,reason){return {status:status,step:name,reason:reason,moves:moves,inputMs:inputMs,frameId:lastFrame,capReached:moves===4,limitation:'No wall or geometry detection; inspect the fresh scene before another action'};}
            for(var wi=0;wi<4;wi++) {
                api.checkStop();var check=state(current);if(!check.ok)return result('stopped',check.reason);
                if(!baseline)baseline={current:check.hp.current,max:check.hp.max};
                var started=api.now();await api.wolfDomainAction();inputMs+=Math.max(0,api.now()-started);moves++;
                await api.sleep(180);current=await observe();lastFrame=current&&current.frameId;
            }
            var finalCheck=state(current);if(!finalCheck.ok)return result('stopped',finalCheck.reason);
            return result('completed','Four bounded forward moves completed; target not verified');
        }
        if(name==='wolfApproachEnemy') {
            var approachStart=api.now(),continueMs=0,inputMs=0;
            if(typeof api.wolfApproachEnemyReady!=='function'||!api.wolfApproachEnemyReady(observation))
                return {status:'stopped',step:name,reason:'Fresh canonical Wolf pause and unused Hydro tutorial checkpoint required',continueAttempts:0,moveAttempts:0,
                    approachVerified:false,questComplete:false,frameId:observation&&observation.frameId};
            var approachContinueStart=api.now();await api.wolfApproachEnemyContinue();continueMs=api.now()-approachContinueStart;
            api.checkStop();await api.sleep(450);api.checkStop();var approachCurrent=await observe();api.checkStop();
            var target=typeof api.wolfApproachEnemyTarget==='function'?api.wolfApproachEnemyTarget(approachCurrent):null;
            if(!target) return {status:'stopped',step:name,reason:'Continue sent once; fresh safe Trial Kaeya and one anchored enemy bar not verified',
                continueAttempts:1,moveAttempts:0,approachVerified:false,questComplete:false,polls:1,
                phaseTiming:{continueMs:continueMs,totalMs:api.now()-approachStart},frameId:approachCurrent&&approachCurrent.frameId};
            api.checkStop();var approachMoveStart=api.now();await api.wolfApproachEnemyMove(approachCurrent);inputMs=api.now()-approachMoveStart;
            api.checkStop();await api.sleep(180);api.checkStop();var approachAfter=await observe();api.checkStop();
            return {status:'stopped',step:name,reason:'One bounded forward approach attempted; enemy distance and arrival remain unverified',
                continueAttempts:1,moveAttempts:1,inputMs:inputMs,moveMs:500,approachVerified:false,questComplete:false,polls:2,
                phaseTiming:{continueMs:continueMs,moveMs:inputMs,totalMs:api.now()-approachStart},frameId:approachAfter&&approachAfter.frameId};
        }
        if(name==='wolfKaeyaSkill') {
            var initialHp=observation&&observation.hud&&observation.hud.health;
            if(!observation||!api.wolfDomainHud(observation)||!initialHp||!Number.isFinite(initialHp.current)||!Number.isFinite(initialHp.max)||initialHp.max<=0||initialHp.current/initialHp.max<0.6)
                return {status:'stopped',step:name,reason:'Fresh healthy Wolf trial HUD unavailable before Kaeya selection',skillAttempts:0,frameId:observation&&observation.frameId};
            await api.wolfKaeyaSkillSelect();
            await api.sleep(500);
            var selected=await observe();
            if(!api.wolfKaeyaSkillReady(selected))
                return {status:'stopped',step:name,reason:'Fresh Trial Kaeya HUD with captured max HP 1427 not verified after selection',skillAttempts:0,characterSelectionAttempts:1,frameId:selected&&selected.frameId};
            await api.wolfKaeyaSkillCast();
            await api.sleep(500);
            var afterSkill=await observe();
            return {status:'completed',step:name,reason:'One bounded Kaeya skill input attempted; target effect unverified',characterSelectionAttempts:1,skillAttempts:1,targetEffectVerified:false,frameId:afterSkill&&afterSkill.frameId};
        }
        if(name==='wolfDefensiveCryo') {
            if(!api.wolfDefensiveCryoReady(observation))
                return {status:'stopped',step:name,reason:'Fresh living Kaeya Trial HUD unavailable for defensive Cryo',skillAttempts:0,targetEffectVerified:false,frameId:observation&&observation.frameId};
            await api.wolfDefensiveCryo();await api.sleep(500);
            var defensiveAfter=await observe();
            return {status:'stopped',step:name,reason:'One defensive Cryo attempt observed; target effect unverified',skillAttempts:1,targetEffectVerified:false,frameId:defensiveAfter&&defensiveAfter.frameId};
        }
        if(name==='wolfSpikeCrossFirst')return api.runWolfSpike(observation,observe);
        if(name==='wolfSpikeCrossSecond')return api.runWolfSecondSpike(observation,observe);
        if(name==='wolfWitnessAction')return api.runWolfWitnessAction(observation,observe);
        if(name==='wolfCryoWait') {
            var cryoStart=api.now(),cryoSession=observation&&observation.session,continueAttempts=0,skillAttempts=0,pauseAttempts=0,
                inputMs=0,waitMs=0,captureCount=0,captureMs=0,cooldownWaitMs=0,cooldownSource=null,capturedRemainingSeconds=null,cooldownStartedAt=null,cooldownFinishedAt=null,
                reason='Bounded Cryo attempt observed; target effect remains unverified',
                pauseVerified=false,current=observation,lastFrame=observation&&observation.frameId;
            function addCapture(o){captureCount++;captureMs+=Math.max(0,Number(o&&o.timings&&o.timings.captureMs)||0);}
            function validFrame(o,previous){
                return !!(typeof cryoSession==='string'&&cryoSession.length>0&&o&&o.session===cryoSession&&Number.isInteger(o.frameId)&&
                    (!previous||o.frameId>previous.frameId)&&Number.isFinite(o.timestamp)&&api.now()>=o.timestamp&&api.now()-o.timestamp<=1000);
            }
            function result(){return {status:'stopped',step:name,reason:reason,continueAttempts:continueAttempts,skillAttempted:skillAttempts===1,
                skillAttempts:skillAttempts,pauseAttempts:pauseAttempts,inputMs:inputMs,waitMs:waitMs,cooldownSource:cooldownSource,
                capturedRemainingSeconds:capturedRemainingSeconds,cooldownWaitMs:cooldownWaitMs,
                cooldownElapsedMs:cooldownStartedAt===null?0:Math.max(0,(cooldownFinishedAt===null?api.now():cooldownFinishedAt)-cooldownStartedAt),captureCount:captureCount,captureMs:captureMs,
                targetEffectVerified:false,questComplete:false,pauseVerified:pauseVerified,elapsedMs:Math.max(0,api.now()-cryoStart),frameId:lastFrame||null};}
            async function pauseSafeActive(){
                if(cooldownStartedAt!==null&&cooldownFinishedAt===null)cooldownFinishedAt=api.now();
                if(typeof api.wolfCryoWaitPauseReady!=='function'||!api.wolfCryoWaitPauseReady(current))return false;
                api.checkStop();var t=api.now();pauseAttempts=1;await api.wolfCryoWaitEscape();inputMs+=Math.max(0,api.now()-t);
                api.checkStop();await api.sleep(600);waitMs+=600;api.checkStop();var paused=await observe();addCapture(paused);
                if(validFrame(paused,current)&&api.wolfCryoWaitPauseVerified(paused)){pauseVerified=true;lastFrame=paused.frameId;return true;}
                return false;
            }
            try {
                if(!validFrame(observation)||typeof api.wolfCryoWaitContinueReady!=='function'||!api.wolfCryoWaitContinueReady(observation)){
                    reason='Fresh exact same-session Wolf pause and entry proof required';return result();
                }
                api.checkStop();var t=api.now();api.wolfCryoWaitContinue();continueAttempts=1;inputMs+=Math.max(0,api.now()-t);
                api.checkStop();await api.sleep(450);waitMs+=450;api.checkStop();current=await observe();addCapture(current);
                if(!validFrame(current,observation)){reason='Fresh same-session active observation unavailable after one Continue';return result();}
                lastFrame=current.frameId;
                var resumeDeadline=api.now()+3000,retries=0;
                while(!api.wolfCryoWaitActiveReady(current)&&retries<12&&api.now()<resumeDeadline){
                    api.checkStop();var gap=Math.min(250,resumeDeadline-api.now());if(gap<=0)break;await api.sleep(gap);waitMs+=gap;api.checkStop();
                    var retry=await observe();addCapture(retry);if(!validFrame(retry,current)){reason='Stale, duplicate, or wrong-session HUD during bounded resume check';return result();}
                    current=retry;lastFrame=current.frameId;retries++;
                }
                if(!api.wolfCryoWaitActiveReady(current)){
                    reason='Strict safe grounded Trial Kaeya HUD unavailable within three seconds after Continue';await pauseSafeActive();return result();
                }
                var plan=typeof api.wolfCryoWaitCooldownPlan==='function'?api.wolfCryoWaitCooldownPlan(current):null;
                if(!plan||!Number.isInteger(plan.waitMs)||plan.waitMs<1||plan.waitMs>6500){
                    reason='Fresh verified resume state unavailable for bounded cooldown wait';await pauseSafeActive();return result();
                }
                cooldownSource=plan.source;capturedRemainingSeconds=plan.capturedRemainingSeconds;cooldownWaitMs=plan.waitMs;
                cooldownStartedAt=api.now();var cooldownDeadline=cooldownStartedAt+cooldownWaitMs;
                while(api.now()<cooldownDeadline&&api.now()-cryoStart<20000){
                    api.checkStop();var hold=Math.min(500,cooldownDeadline-api.now());await api.sleep(hold);waitMs+=hold;api.checkStop();
                    var fresh=await observe();addCapture(fresh);if(!validFrame(fresh,current)){reason='Stale, duplicate, or wrong-session HUD during local cooldown wait';return result();}
                    current=fresh;lastFrame=current.frameId;
                    if(!api.wolfCryoWaitActiveReady(current)){reason='Strict safe HUD lost or health fell more than five percent during cooldown';await pauseSafeActive();return result();}
                }
                cooldownFinishedAt=api.now();
                if(api.now()-cryoStart>=20000){reason='Twenty-second bounded recovery deadline reached before Cryo';await pauseSafeActive();return result();}
                api.checkStop();t=api.now();skillAttempts=1;await api.wolfCryoWaitCast();inputMs+=Math.max(0,api.now()-t);
                api.checkStop();await api.sleep(250);waitMs+=250;api.checkStop();var after=await observe();addCapture(after);
                if(!validFrame(after,current)){reason='One E attempt sent; fresh same-session observation unavailable';return result();}
                current=after;lastFrame=current.frameId;
                if(!api.wolfCryoWaitPauseReady(current)){reason='One E attempt observed; safe active HUD unavailable for explicit pause';return result();}
                api.checkStop();t=api.now();pauseAttempts=1;await api.wolfCryoWaitEscape();inputMs+=Math.max(0,api.now()-t);
                api.checkStop();await api.sleep(600);waitMs+=600;api.checkStop();var paused=await observe();addCapture(paused);
                if(validFrame(paused,current)&&api.wolfCryoWaitPauseVerified(paused)){pauseVerified=true;reason='One E attempt observed; fresh canonical Wolf pause verified; effect and quest completion remain unverified';lastFrame=paused.frameId;}
                else reason='One E attempt and one Escape sent; canonical Wolf pause not verified';
                return result();
            } catch(e) {
                reason=String(e&&e.message||e);
                if(skillAttempts===1&&pauseAttempts===0)try{
                    api.checkStop();var failureFrame=await observe();addCapture(failureFrame);
                    if(validFrame(failureFrame,current)){
                        current=failureFrame;lastFrame=current.frameId;await pauseSafeActive();
                    }
                }catch(ignorePauseError){}
                return result();
            }
        }
        if(name==='wolfAimCryo') {
            if(!api.wolfAimCryoReady(observation))
                return {status:'stopped',step:name,reason:'Fresh healthy Trial Kaeya HUD with same-session Wolf entry required',orientationAttempts:0,skillAttempts:0,targetEffectVerified:false,frameId:observation&&observation.frameId};
            await api.wolfAimCryo();await api.sleep(100);
            var aimAfter=await observe();
            return {status:'stopped',step:name,reason:'One bounded aim and Cryo sequence observed; turret effect unverified',orientationAttempts:2,skillAttempts:1,targetEffectVerified:false,frameId:aimAfter&&aimAfter.frameId};
        }
        if(name==='wolfCloseFoodCryo') {
            if(!api.wolfCloseFoodCryoReady(observation))
                return {status:'stopped',step:name,reason:'Fresh exact Wolf food grid unavailable',foodCloseAttempts:0,skillAttempts:0,frameId:observation&&observation.frameId};
            await api.wolfCloseFoodCryoAction('close');await api.sleep(450);
            var active=await observe(),hp=active&&active.hud&&active.hud.health;
            if(!api.wolfDefensiveCryoReady(active))
                return {status:'stopped',step:name,reason:'Fresh living grounded Kaeya Trial HUD unavailable after closing inventory',foodCloseAttempts:1,skillAttempts:0,frameId:active&&active.frameId};
            var oriented=false;
            if(hp.current/hp.max>=0.6) {
                await api.wolfCloseFoodCryoAction('look');await api.wolfCloseFoodCryoAction('forward');oriented=true;
            }
            await api.wolfCloseFoodCryoAction('skill');await api.sleep(100);
            var after=await observe();
            return {status:'stopped',step:name,reason:'Inventory closed and one defensive Cryo attempt observed; target effect unverified',foodCloseAttempts:1,
                orientationAttempts:oriented?2:0,skillAttempts:1,targetEffectVerified:false,frameId:after&&after.frameId};
        }
        if(name==='wolfTurretPass') {
            var turretState=api.wolfTurretPassReady(observation,null);
            if(!turretState||!turretState.ok) return {status:'stopped',step:name,reason:turretState&&turretState.reason||'Fresh safe Wolf HUD required',skillAttempts:0,forwardAttempts:0,targetEffectVerified:false,frameId:observation&&observation.frameId};
            await api.wolfTurretPassCast();await api.sleep(100);var turretAfter=await observe();
            return {status:'stopped',step:name,reason:'One Cryo attempt observed; turret shutdown unverified, no passage movement allowed',skillAttempts:1,forwardAttempts:0,targetEffectVerified:false,frameId:turretAfter&&turretAfter.frameId};
        }
        if(name==='wolfExitFlame') {
            if(typeof api.wolfExitFlameReady!=='function'||!api.wolfExitFlameReady(observation))
                return {status:'stopped',step:name,reason:'Fresh pause and latest safe Wolf forward/pause proof required',continueAttempts:0,forwardAttempts:0,frameId:observation&&observation.frameId};
            await api.wolfExitFlame();await api.sleep(150);
            var exitFlameAfter=await observe();
            return {status:'stopped',step:name,reason:'One bounded Continue and forward attempt observed; inspect the fresh scene before another action',
                continueAttempts:1,forwardAttempts:1,forwardMs:300,targetCleared:false,frameId:exitFlameAfter&&exitFlameAfter.frameId};
        }
        if(name==='wolfWindTakeoff') {
            if(typeof api.wolfWindTakeoffReady!=='function'||!api.wolfWindTakeoffReady(observation))
                return {status:'stopped',step:name,reason:'Fresh pause and uninterrupted exact wind-current checkpoint proof required',continueAttempts:0,spacePulses:0,takeoffVerified:false,frameId:observation&&observation.frameId};
            await api.wolfWindTakeoffContinue();await api.sleep(450);var windActive=await observe();
            if(typeof api.wolfWindTakeoffActiveReady!=='function'||!api.wolfWindTakeoffActiveReady(windActive))
                return {status:'stopped',step:name,reason:'Continue sent once; fresh grounded safe Wolf HUD not verified',continueAttempts:1,spacePulses:0,takeoffVerified:false,frameId:windActive&&windActive.frameId};
            await api.wolfWindTakeoffPulses(windActive);await api.sleep(800);var windAfter=await observe();
            return {status:'stopped',step:name,reason:'Two bounded wind-current Space pulses observed; ascent and landing remain unverified',
                continueAttempts:1,spacePulses:2,takeoffVerified:false,glideAttempts:0,frameId:windAfter&&windAfter.frameId};
        }
        if(name==='wolfWindRide') {
            var rideStart=api.now();
            if(typeof api.wolfWindRideReady!=='function'||!api.wolfWindRideReady(observation))
                return {status:'stopped',step:name,reason:'Fresh canonical Wolf pause and latest verified grounded wind-base state required',continueAttempts:0,spacePulses:0,takeoffVerified:false,frameId:observation&&observation.frameId};
            var continueStart=api.now();await api.wolfWindRideContinue();var continueMs=api.now()-continueStart;
            api.checkStop();await api.sleep(450);api.checkStop();var current=await observe(),polls=1,jumpMs=0;api.checkStop();
            if(typeof api.wolfWindRideActiveReady!=='function'||!api.wolfWindRideActiveReady(current))
                return {status:'stopped',step:name,reason:'One Continue sent; fresh grounded safe Trial Kaeya not verified',continueAttempts:1,spacePulses:0,takeoffVerified:false,
                    phaseTiming:{continueMs:continueMs,firstActiveObservationMs:api.now()-rideStart},polls:polls,frameId:current&&current.frameId};
            var jumpStart=api.now();await api.wolfWindRideJump(current);jumpMs=api.now()-jumpStart;
            api.checkStop();await api.sleep(400);api.checkStop();current=await observe();api.checkStop();polls++;
            var airborne=!!api.wolfWindRideAirborne(current),deadline=api.now()+8000;
            while(!airborne&&api.now()<deadline) {
                if(!api.wolfWindRideActiveReady(current)) break;
                api.checkStop();await api.sleep(Math.min(600,deadline-api.now()));api.checkStop();current=await observe();api.checkStop();polls++;
                airborne=!!api.wolfWindRideAirborne(current);
            }
            var state=airborne?'fresh airborne Space cue verified':'bounded wait ended without fresh airborne cue';
            return {status:'stopped',step:name,reason:'Double Space attempted at verified wind base; '+state+'. No glide or landing claimed.',
                continueAttempts:1,spacePulses:2,takeoffVerified:airborne,airborneCueVerified:airborne,glideAttempts:0,landingVerified:false,
                polls:polls,phaseTiming:{continueMs:continueMs,jumpMs:jumpMs,totalMs:api.now()-rideStart},frameId:current&&current.frameId};
        }
        if(name==='wolfGlideForward') {
            var glideStart=api.now(),continueMs=0,moves=0,inputMs=0,polls=0,landed=false;
            if(typeof api.wolfGlideForwardReady!=='function'||!api.wolfGlideForwardReady(observation))
                return {status:'stopped',step:name,reason:'Fresh exact Wolf pause and same-session entry required',continueAttempts:0,moveAttempts:0,inputMs:0,landingVerified:false,frameId:observation&&observation.frameId};
            var continueStart=api.now();await api.wolfGlideForwardContinue();continueMs=api.now()-continueStart;
            api.checkStop();await api.sleep(450);api.checkStop();var current=await observe();api.checkStop();polls++;
            var state=api.wolfGlideState(current);
            if(state==='grounded')return {status:'stopped',step:name,reason:'Already grounded after Continue; no flight or landing verified',
                continueAttempts:1,moveAttempts:0,inputMs:0,groundedBeforeGlide:true,landingVerified:false,questComplete:false,polls:polls,
                phaseTiming:{continueMs:continueMs,totalMs:api.now()-glideStart},frameId:current&&current.frameId};
            if(state!=='airborne')return {status:'stopped',step:name,reason:'Continue sent once; fresh healthy airborne or grounded Trial Kaeya HUD not verified',
                continueAttempts:1,moveAttempts:0,inputMs:0,landingVerified:false,polls:polls,phaseTiming:{continueMs:continueMs,totalMs:api.now()-glideStart},frameId:current&&current.frameId};
            var deadline=api.now()+8000;
            while(state==='airborne'&&moves<4&&api.now()<deadline) {
                api.checkStop();var moveStart=api.now();await api.wolfGlideForwardMove(current);inputMs+=api.now()-moveStart;moves++;
                api.checkStop();await api.sleep(180);api.checkStop();current=await observe();api.checkStop();polls++;
                state=api.wolfGlideState(current);
                if(state==='grounded')landed=true;
                if(state!=='airborne')break;
            }
            var stopReason=landed?'Fresh grounded HUD verified after bounded forward glide':state==='airborne'?
                (moves>=4?'Four observed forward holds used; inspect the wind current':'Eight-second glide deadline reached; inspect scene'):
                'Fresh safe airborne or grounded HUD lost; stopped without another forward hold';
            return {status:'stopped',step:name,reason:stopReason,continueAttempts:1,moveAttempts:moves,inputMs:inputMs,
                perMoveMs:moves?Array(moves).fill(400):[],landingVerified:landed,questComplete:false,polls:polls,
                phaseTiming:{continueMs:continueMs,glideMs:inputMs,totalMs:api.now()-glideStart},frameId:current&&current.frameId};
        }
        if(name==='wolfConsoleInteract') {
            var consoleStart=api.now();
            if(typeof api.wolfConsoleContinueReady!=='function'||!api.wolfConsoleContinueReady(observation))
                return {status:'stopped',step:name,reason:'Fresh exact Wolf pause menu and same-session entry required',continueAttempts:0,interactionAttempts:0,doorOpenVerified:false,frameId:observation&&observation.frameId};
            var consoleContinueStart=api.now();await api.wolfConsoleContinue();var consoleContinueMs=api.now()-consoleContinueStart;
            api.checkStop();await api.sleep(450);api.checkStop();var consoleCurrent=await observe();api.checkStop();
            if(typeof api.wolfConsoleInteractReady!=='function'||!api.wolfConsoleInteractReady(consoleCurrent))
                return {status:'stopped',step:name,reason:'Continue sent once; fresh aligned Open Door and F prompt not verified',continueAttempts:1,interactionAttempts:0,
                    promptLabel:'Open Door',doorOpenVerified:false,polls:1,phaseTiming:{continueMs:consoleContinueMs,totalMs:api.now()-consoleStart},frameId:consoleCurrent&&consoleCurrent.frameId};
            var consoleTarget=api.wolfConsoleInteractTarget?api.wolfConsoleInteractTarget(consoleCurrent):null;
            await api.wolfConsolePressF(consoleCurrent);api.checkStop();await api.sleep(300);api.checkStop();var consoleAfter=await observe();api.checkStop();
            return {status:'stopped',step:name,reason:'One Open Door interaction sent; door state requires visual verification',continueAttempts:1,interactionAttempts:1,
                promptLabel:consoleTarget&&consoleTarget.label||'Open Door',doorOpenVerified:false,polls:2,
                phaseTiming:{continueMs:consoleContinueMs,totalMs:api.now()-consoleStart},frameId:consoleAfter&&consoleAfter.frameId};
        }
        if(name==='wolfContinue') {api.wolfContinue();await api.sleep(450);return {status:'completed',step:name,reason:'Wolf challenge resumed; inspect scene'};}
        if(name==='wolfResume') {
            try { api.checkStop();var proof=api.wolfResume(),resumeResult={status:'completed',step:name,verified:true,fromSession:proof.fromSession,toSession:proof.toSession,
                priorEntryId:proof.priorEntryId,priorPauseId:proof.priorPauseId,betterGiProcessId:proof.betterGiProcessId,rdpSessionId:proof.rdpSessionId,
                gameProcessId:proof.gameProcessId,verifiedAt:proof.verifiedAt,reason:'Read-only Wolf restart handoff verified; no game input sent'};
                if(proof.priorBetterGiProcessId!==undefined)resumeResult.priorBetterGiProcessId=proof.priorBetterGiProcessId;
                return resumeResult; }
            catch(e) { return {status:'stopped',step:name,verified:false,reason:String(e&&e.message||e),inputMs:0}; }
        }
        if(name==='wolfBurstRecovery') {
            var burstStart=api.now(),burstSession=observation&&observation.session,continueAttempts=0,burstAttempts=0,
                pauseAttempts=0,inputMs=0,partyReadRetries=0,hpBefore=null,hpAfter=null,pauseVerified=false;
            function burstResult(reason,frameId) {
                return {status:'stopped',step:name,reason:reason,continueAttempts:continueAttempts,burstAttempted:burstAttempts===1,
                    burstAttempts:burstAttempts,pauseAttempts:pauseAttempts,pauseVerified:pauseVerified,inputMs:inputMs,
                    elapsedMs:Math.max(0,api.now()-burstStart),partyReadRetries:partyReadRetries,hpBefore:hpBefore,hpAfter:hpAfter,
                    burstEffectVerified:false,combatComplete:false,questComplete:false,frameId:frameId||null};
            }
            function validBurstObservation(o,previous) {
                return !!(typeof burstSession==='string'&&burstSession.length>0&&o&&o.session===burstSession&&Number.isInteger(o.frameId)&&
                    (!previous||o.frameId!==previous.frameId)&&Number.isFinite(o.timestamp)&&api.now()>=o.timestamp&&api.now()-o.timestamp<=1000);
            }
            if(!validBurstObservation(observation)||typeof api.wolfBurstContinueReady!=='function'||
               !api.wolfBurstContinueReady(observation)) return burstResult('Fresh exact same-session Wolf pause and entry proof required',observation&&observation.frameId);
            var continueAt=api.now();
            try {
                api.checkStop();continueAttempts=1;api.wolfBurstRecoveryContinue();inputMs+=Math.max(0,api.now()-continueAt);
            } catch(e) {inputMs+=Math.max(0,api.now()-continueAt);return burstResult(String(e&&e.message||e),observation.frameId);}
            await api.sleep(450);
            var current=await observe();
            if(!validBurstObservation(current,observation)) return burstResult('Fresh same-session domain observation unavailable after Continue',current&&current.frameId);
            if(api.now()-burstStart>5000) return burstResult('Five-second pre-burst deadline reached',current.frameId);
            while(!api.wolfBurstRecoveryQReady(current)&&partyReadRetries<2&&api.now()-burstStart<5000&&
                  api.wolfBurstRecoveryRetrySafe(current)) {
                api.checkStop();partyReadRetries++;await api.sleep(250);
                var retry=await observe();
                if(!validBurstObservation(retry,current)) return burstResult('Fresh same-session party OCR retry unavailable',retry&&retry.frameId);
                current=retry;
                if(api.now()-burstStart>5000) return burstResult('Five-second pre-burst deadline reached',current.frameId);
            }
            if(!api.wolfBurstRecoveryQReady(current)) return burstResult('Fresh grounded Trial Kaeya HUD with bottom-row Q unavailable',current.frameId);
            if(api.now()-burstStart>=5000) return burstResult('Five-second pre-burst deadline reached',current.frameId);
            hpBefore=Number(current.hud.health.current);
            var qAt=api.now();
            try {
                api.checkStop();burstAttempts=1;await api.wolfBurstRecoveryQ();inputMs+=Math.max(0,api.now()-qAt);
            } catch(e) {inputMs+=Math.max(0,api.now()-qAt);return burstResult(String(e&&e.message||e),current.frameId);}
            await api.sleep(250);
            var afterQ=await observe();
            if(afterQ&&afterQ.session===burstSession&&afterQ.hud&&afterQ.hud.health&&Number.isFinite(Number(afterQ.hud.health.current))) hpAfter=Number(afterQ.hud.health.current);
            if(!validBurstObservation(afterQ,current)||!api.wolfBurstRecoveryPauseReady(afterQ))
                return burstResult('Active Wolf HUD became stale or ambiguous after the one Q attempt; no further input sent',afterQ&&afterQ.frameId);
            if(api.now()-burstStart>=8000) return burstResult('Eight-second recovery deadline reached before explicit pause',afterQ.frameId);
            var escapeAt=api.now();
            try {
                api.checkStop();pauseAttempts=1;await api.wolfBurstRecoveryEscape();inputMs+=Math.max(0,api.now()-escapeAt);
            } catch(e) {inputMs+=Math.max(0,api.now()-escapeAt);return burstResult(String(e&&e.message||e),afterQ.frameId);}
            await api.sleep(600);
            var paused=await observe();
            if(validBurstObservation(paused,afterQ)&&api.wolfBurstRecoveryPauseVerified(paused)) pauseVerified=true;
            return burstResult(pauseVerified?'One Q attempt made; fresh canonical Wolf pause verified; burst effect and combat completion remain unverified':
                'One Q attempt made; canonical Wolf pause not verified after explicit Escape',paused&&paused.frameId);
        }
        if(name==='wolfCombat')return ActOneCombat.runWolf(observation,api,observe);
        if(name==='wolfRecoveryCombat') {
            var recoveryStart=api.now(),session=observation&&observation.session,continueAttempts=0,lastObserved=observation;
            function validRecoveryFrame(value,previous) {
                return !!(value&&typeof session==='string'&&session.length>0&&value.session===session&&Number.isInteger(value.frameId)&&
                    (!previous||value.frameId!==previous.frameId)&&Number.isFinite(Number(value.timestamp))&&api.now()>=value.timestamp&&api.now()-value.timestamp<=1000);
            }
            async function pauseAfterResumeIfSafe(value) {
                if(!validRecoveryFrame(value,observation)||!api.wolfRecoveryCombatPauseReady||!api.wolfRecoveryCombatPauseReady(value)) return false;
                try {var at=api.now();await api.wolfRecoveryCombatEscape();escapeMs+=Math.max(0,api.now()-at);}
                catch(e) {return false;}
                await api.sleep(600);var paused=await observe();lastObserved=paused;
                return !!(validRecoveryFrame(paused,value)&&api.wolfRecoveryCombatPauseVerified&&api.wolfRecoveryCombatPauseVerified(paused));
            }
            var resultBase={status:'stopped',step:name,reason:'Fresh exact same-session Wolf pause required',continueAttempts:0,
                pauseVerified:false,combatComplete:false,questComplete:false,healthFloorRatio:0.3,damageBudgetRatio:0.2};
            if(!validRecoveryFrame(observation)||!api.wolfRecoveryCombatContinueReady||!api.wolfRecoveryCombatContinueReady(observation)) return resultBase;
            var continueMs=0,escapeMs=0;
            try {api.checkStop();continueAttempts=1;var continueAt=api.now();api.wolfRecoveryCombatContinue();continueMs=Math.max(0,api.now()-continueAt);}
            catch(e) {resultBase.reason=String(e&&e.message||e);resultBase.continueAttempts=continueAttempts;return resultBase;}
            resultBase.continueAttempts=continueAttempts;
            await api.sleep(450);
            var active=await observe();lastObserved=active;
            if(!validRecoveryFrame(active,observation)) {
                resultBase.reason='Fresh active Trial Kaeya HUD unavailable after the one Continue';resultBase.continueAttempts=continueAttempts;
                resultBase.elapsedMs=Math.max(0,api.now()-recoveryStart);resultBase.afterResumeFrame=active&&active.frameId||null;return resultBase;
            }
            resultBase.hpInitial=active.hud&&active.hud.health?Number(active.hud.health.current):null;
            resultBase.maxHp=active.hud&&active.hud.health?Number(active.hud.health.max):null;
            if(resultBase.hpInitial/resultBase.maxHp<0.3) {
                resultBase.reason='Fresh Trial Kaeya health below the 30% recovery floor; no combat input sent';
                resultBase.pauseVerified=await pauseAfterResumeIfSafe(active);resultBase.pauseInputMs=escapeMs;
                resultBase.continueInputMs=continueMs;resultBase.totalInputMs=continueMs+escapeMs;
                resultBase.afterResumeFrame=active.frameId;resultBase.pauseFrame=resultBase.pauseVerified&&lastObserved.frameId||null;
                resultBase.elapsedMs=Math.max(0,api.now()-recoveryStart);return resultBase;
            }
            if(!api.wolfRecoveryCombatActiveReady(active)) {
                resultBase.reason='Fresh active Trial Kaeya HUD unavailable after the one Continue';resultBase.continueAttempts=continueAttempts;
                resultBase.elapsedMs=Math.max(0,api.now()-recoveryStart);resultBase.afterResumeFrame=active.frameId;return resultBase;
            }
            try {api.wolfRecoveryCombatBegin(active);}
            catch(e) {resultBase.reason=String(e&&e.message||e);resultBase.pauseVerified=await pauseAfterResumeIfSafe(active);
                resultBase.continueInputMs=continueMs;resultBase.pauseInputMs=escapeMs;resultBase.totalInputMs=continueMs+escapeMs;
                resultBase.pauseFrame=resultBase.pauseVerified&&lastObserved.frameId||null;resultBase.continueAttempts=continueAttempts;return resultBase;}
            var recoveryApi={now:api.now,sleep:api.sleep,checkStop:api.checkStop,wolfRecoverySelected:true,
                wolfRecoveryCombatKey:function(key){return api.wolfRecoveryCombatKey(key);},wolfRecoveryCombatEscape:async function(){var at=api.now();try{return await api.wolfRecoveryCombatEscape();}finally{escapeMs+=Math.max(0,api.now()-at);}},
                wolfRecoveryCombatStats:api.wolfRecoveryCombatStats};
            var wrappedObserve=async function(){var value=await observe();lastObserved=value;return value;};
            var recoveryResult=await ActOneCombat.runWolfRecovery(active,recoveryApi,wrappedObserve);
            recoveryResult.continueAttempts=continueAttempts;recoveryResult.elapsedMs=Math.max(0,api.now()-recoveryStart);
            recoveryResult.pauseVerified=!!(lastObserved&&api.wolfRecoveryCombatPauseVerified&&api.wolfRecoveryCombatPauseVerified(lastObserved));
            recoveryResult.continueInputMs=continueMs;recoveryResult.pauseInputMs=escapeMs;
            recoveryResult.totalInputMs=(recoveryResult.inputMs||0)+continueMs+escapeMs;
            var finalStats=api.wolfRecoveryCombatStats?api.wolfRecoveryCombatStats():{};
            if(recoveryResult.pauseVerified) recoveryResult.pauseFrame=finalStats.pauseFrame||lastObserved.frameId;
            if(finalStats.hpLast!=null) recoveryResult.hpLast=finalStats.hpLast;
            recoveryResult.combatComplete=false;recoveryResult.questComplete=false;
            return recoveryResult;
        }
        if(name==='wolfOpeningDialogue') {
            var current=observation,presses=0,unknown=0;
            for(var d=0;d<12;d++) {
                var h=current.hud||{};
                if(h.choice) return {status:'stopped',step:name,reason:'Inspect Wolf dialogue choice',presses:presses,frameId:current.frameId};
                if(h.health&&h.groundControls) return {status:'completed',step:name,reason:'Wolf dialogue returned to domain HUD',presses:presses,frameId:current.frameId};
                if(h.dialogueReady) {await api.wolfAdvanceDialogue();presses++;unknown=0;}
                else if(++unknown>4) return {status:'stopped',step:name,reason:'Unrecognized dialogue transition',presses:presses,frameId:current.frameId};
                await api.sleep(650);current=await observe();
            }
            return {status:'stopped',step:name,reason:'Bounded Wolf dialogue limit',presses:presses,frameId:current.frameId};
        }
        if(name==='wolfInfo') {
            if(!observation||!observation.hud||observation.hud.tutorialStep!=='wolfInfo') return {status:'stopped',step:name,reason:'Known Wolf tutorial not present',clicks:0,frameId:observation&&observation.frameId};
            api.wolfDismissInfo();await api.sleep(500);var next=await observe();
            return {status:'completed',step:name,reason:'Known Wolf tutorial clicked once; inspect next slide',clicks:1,frameId:next.frameId};
        }
        if(name==='wolfEntryApproach') {
            var current=observation,hp0=current.hud&&current.hud.health,moves=0;
            for(var i=0;i<4;i++) {
                var h=current.hud||{},hp=h.health;
                if(h.interact||h.dialogueReady||h.choice||h.tutorialStep) return {status:'completed',step:name,reason:'Wolf entrance interaction or dialogue reached',moves:moves,frameId:current.frameId};
                if(!hp0||!hp||hp0.current-hp.current>hp0.max*0.1) return {status:'stopped',step:name,reason:'Wolf approach health changed',moves:moves,frameId:current.frameId};
                await api.wolfEntryForward();moves++;await api.sleep(180);current=await observe();
            }
            return {status:'completed',step:name,reason:'Bounded Wolf entrance approach finished; inspect scene',moves:moves,frameId:current.frameId};
        }
        if(name==='wolfStart'){var label=api.startWolfDomain();await api.sleep(800);var next=await observe();return {status:'completed',step:name,label:label,reason:'Wolf entrance Start clicked; inspect party setup',frameId:next.frameId};}
        if(name==='wolfPartyStart'){api.checkStop();var click0=api.now();api.startWolfParty();var clickMs=api.now()-click0;await api.sleep(800);var next=await observe();return {status:'completed',reason:'Wolf party Start clicked; inspect loading or domain',step:name,clicks:1,inputMs:clickMs,frameId:next.frameId};}
        if(name==='wolfDoorInteract') {for(var d=0;d<2;d++){var action=await api.wolfDoorAction();await api.sleep(action==='scroll'?400:1000);var next=await observe();if(action==='interact')return {status:'completed',step:name,reason:'Selected Wolf entrance interaction',frameId:next.frameId};}return {status:'stopped',step:name,reason:'Wolf row selection did not settle'};}
        if(name==='wolfFalconWaypoint') {await api.wolfFalconWaypoint();var next=await observe();return {status:'completed',step:name,reason:'Native teleport to unlocked Falcon waypoint returned; inspect arrival',frameId:next.frameId};}
        if(name==='wolfReturnToEntrance') return runWolfReturnToEntrance(observation,api,observe);
        if(name==='fieldRetreatToStatue') {await api.fieldRetreatToStatue();var next=await observe();return {status:'completed',step:name,reason:'Native teleport to unlocked Statue returned; inspect world and healing',frameId:next.frameId};}
        if(name==='cityStairRelease') {
            var entry=observation, last=entry, groundedFrames=[];
            function requireStairSource(){
                if(!lowWallClimbSource(entry,entry.session,api.now()))throw new Error('Letting go requires a fresh view of a known low wall with both climb controls visible');
            }
            requireStairSource();
            // The original dismount command is named for the stairs in town.
            let landmark = null;
            if (guildRailLandmark(entry)) landmark = 'Marjorie';
            else if (atHillLedge(entry)) landmark = 'hillLedge';
            else if (atHutNotch(entry)) landmark = 'hutNotch';
            await api.releaseCityStair(entry,requireStairSource,landmark);
            // Observe the landing without steering. A second X could detach on a different surface.
            for(var sample=0;sample<4;sample++){
                await api.sleep(250);
                var landed=await observe();
                if(!landed||landed.frameId<=last.frameId||landed.timestamp<=last.timestamp)break;
                last=landed;
                if(!settledClimbLanding(landed,entry.session,entry.hud.health.current,api.now())||
                    !(Math.hypot(landed.map.x-entry.map.x,landed.map.y-entry.map.y)<=3)){
                    groundedFrames=[];continue;
                }
                groundedFrames.push(landed.frameId);
                if(groundedFrames.length===2)return {status:'completed',step:name,sourceFrameId:entry.frameId,
                    groundedFrames:groundedFrames,frameId:landed.frameId};
            }
            return {status:'stopped',step:name,sourceFrameId:entry.frameId,groundedFrames:groundedFrames,
                reason:'City stair landing was not confirmed twice',frameId:last.frameId};
        }
        if(name==='worldInventoryClose') {
            if(typeof api.worldInventoryCloseReady!=='function'||typeof api.closeWorldInventory!=='function'||!api.worldInventoryCloseReady(observation))
                return {status:'stopped',step:name,reason:'Fresh exact ordinary inventory required; no Escape sent',inputMs:0,frameId:observation.frameId};
            var closeBegan=api.now();await api.closeWorldInventory();var closeMs=api.now()-closeBegan;
            await api.sleep(350);var closeAfter=await observe();
            return {status:'completed',step:name,reason:'One inventory Escape sent; inspect fresh world state',inputMs:closeMs,worldVisible:closeAfter.hud.world===true,frameId:closeAfter.frameId};
        }
        if(name==='worldInventory') {var opened=await api.pauseWorldInventory(),next=observation,paused=false;if(opened){for(var p=0;p<4;p++){await api.sleep(500);next=await observe();paused=next.ocr.some(function(r){return /^(Food|Weapons)$/.test(r.text.trim())&&r.x>100&&r.x<300&&r.y<80;});if(paused)break;}}return {status:paused?'completed':'stopped',step:name,pausedInventory:paused,frameId:next.frameId};}
        if(name==='mapBindingProbe') return {status:'completed',step:name,api:api.mapBindingProbe()};
        if(name==='nativeFightProbe') return {status:'completed',step:name,api:api.nativeFightProbe()};
        if(name==='journalInventory') {await api.journalInventory();await api.sleep(600);var next=await observe();return {status:'completed',reason:'Opened inventory from temple quest journal; inspect food',step:name,frameId:next.frameId};}
        if(name==='falconPartyStart') { api.checkStop();var click0=api.now();api.startFalconParty();var clickMs=api.now()-click0;await api.sleep(800);var next=await observe();return {status:'completed',reason:'Falcon party Start clicked; inspect loading or domain',step:name,clicks:1,inputMs:clickMs,frameId:next.frameId}; }
        if(name==='falconStart') return runFalconStart(observation,api,observe);
        if(name==='falconWaypoint') return runFalconWaypoint(observation,api,observe);
        if(name==='headquartersWall') return runHeadquartersWall(observation,api,observe);
        if(name==='headquartersStairWall') return runHeadquartersWall(observation,api,observe,{x:-821.37,y:2273.58,minAngle:175,maxAngle:225,step:name});
        if(name==='headquartersStairRail') return runHeadquartersWall(observation,api,observe,{x:-815.45,y:2277.52,minAngle:225,maxAngle:280,step:name});
        return {status:'stopped',reason:'Unsupported quest step: '+name,step:name,frameId:observation&&observation.frameId||null,inputMs:0};
    }
    async function runLionEntryStart(name,initial,api,observe,party) {
        var label='Deep Within the Temple of the Lion',readyHook=party?'lionPartyReady':'lionStartReady',startHook=party?'startLionParty':'startLionDomain';
        function result(status,reason,current,clicks,inputMs) {
            return {status:status,step:name,label:label,reason:reason,clicks:clicks,inputMs:inputMs,frameId:current&&current.frameId||initial&&initial.frameId||null};
        }
        if(typeof api[readyHook]!=='function'||typeof api[startHook]!=='function')
            return result('stopped','Lion entry adapter hooks unavailable; no input sent',initial,0,0);
        if(!api[readyHook](initial))
            return result('stopped',party?'Fresh verified Lion party setup required; no input sent':'Fresh exact Lion entrance selection required; no input sent',initial,0,0);
        var started=api.now(),clicks=0;
        try { api.checkStop();api[startHook]();clicks=1; }
        catch(e) { return result('stopped',String(e&&e.message||e),initial,clicks,Math.max(0,api.now()-started)); }
        var inputMs=Math.max(0,api.now()-started);
        await api.sleep(800);api.checkStop();
        var current=await observe();
        return result('completed',party?'Lion party Start clicked; inspect loading or domain':'Lion entrance Start clicked; inspect party setup',current,clicks,inputMs);
    }
    async function runWolfReturnToEntrance(initial,api,observe) {
        var step='wolfReturnToEntrance',target={x:-1642.421,y:2163.664},teleported=false,polls=0,current=initial;
        function result(status,reason) { return {status:status,step:step,reason:reason,teleported:teleported,polls:polls,frameId:current&&current.frameId||null}; }
        if(!api.wolfReturnToEntranceReady(initial)) return result('stopped','Fresh safe starter-party world state and Enter the temple objective required');
        try { api.checkStop();await api.wolfReturnToEntrance();teleported=true; }
        catch(e) { return result('stopped',String(e&&e.message||e)); }
        for(var i=0;i<12;i++) {
            api.checkStop();await api.sleep(500);api.checkStop();current=await observe();polls++;
            var h=current&&current.hud,p=current&&current.map;
            if(h&&(h.journal||h.bigMap||h.dialogueReady||h.choice||h.climbing||h.tutorialStep||h.objectiveChanged||h.auto))
                return result('stopped','Unexpected UI or state during Wolf return teleport');
            if(h&&h.world===true&&p&&p.map==='Teyvat'&&Number.isFinite(p.x)&&Number.isFinite(p.y)) {
                if(!api.wolfReturnToEntranceReady(current)) return result('stopped','Wolf return arrived at an unsafe or ambiguous world state');
                if(Math.hypot(p.x-target.x,p.y-target.y)<=20) return result('completed','Wolf entrance arrival verified within 20 map units');
            }
        }
        return result('stopped','Wolf return loading or arrival verification timed out; no retry');
    }
    async function runFalconCombat(initial,api,observe,name) {
        name=name||'falconCombat';
        var began=api.now(),current=initial,actions=0,reason='Combat action limit',lastSkill=-10000,missing=0,hp0=null,scans=0,stable=0,lastWidth=null,approaches=0;
        try {
            api.falconContinue();await api.sleep(450);current=await observe();
            await api.falconCombatKey(name==='falconAmberCombat'?'VK_2':'VK_1');actions++;await api.sleep(500);current=await observe();hp0=current.hud.health;
            if(hp0&&hp0.current/hp0.max>=0.6&&(current.hud.enemyBars||[]).length){await api.falconCombatKey('VK_Q');actions++;await api.sleep(800);current=await observe();}
            while(actions<30&&api.now()-began<30000) {
                api.checkStop();var h=current.hud,hp=h&&h.health;
                if(!hp||!hp0||hp.current/hp.max<0.6||hp0.current-hp.current>hp0.max*0.2) {reason='Combat health guard';break;}
                if(!h.enemyBars||!h.enemyBars.length) {
                    if(++missing>2) {
                        if(scans<4&&typeof api.falconCombatScan==='function') {await api.falconCombatScan(scans===0);scans++;actions++;missing=0;}
                        else {reason='Enemy evidence absent; inspect completion or camera';break;}
                    }
                    await api.sleep(200);current=await observe();continue;
                }
                missing=0;
                var width=Math.max.apply(null,h.enemyBars.map(function(b){return b.width;}));
                stable=lastWidth!==null&&width>=lastWidth-1?stable+1:0;lastWidth=width;
                if(stable>=5&&typeof api.falconCombatApproach==='function'){
                    if(approaches>=3){reason='No damage progress after bounded approaches';break;}
                    await api.falconCombatApproach();approaches++;actions++;stable=0;lastWidth=null;await api.sleep(200);current=await observe();continue;
                }
                var skill=api.now()-lastSkill>=8500;
                await api.falconCombatKey(skill?'VK_E':'VK_LBUTTON');actions++;
                if(skill) lastSkill=api.now();
                await api.sleep(skill?250:180);current=await observe();
            }
            if(reason==='Combat action limit'&&actions<30&&api.now()-began>=30000) reason='Combat time limit';
        } catch(e) {reason=String(e&&e.message||e);}
        api.checkStop();current=await observe();
        var paused=false;
        if(current.hud&&current.hud.health&&current.map===null&&!current.hud.journal&&!current.hud.bigMap) {
            for(var pauseAttempt=0;pauseAttempt<3;pauseAttempt++){
                await api.falconPause();await api.sleep(600);current=await observe();
                paused=current.ocr.some(function(r){return r.text.trim()==='Continue Challenge';});
                if(paused||!current.hud.health)break;
            }
        }
        return {status:'stopped',reason:reason,step:name,actions:actions,paused:paused,elapsedMs:api.now()-began,frameId:current.frameId};
    }
    async function runFalconStart(initial,api,observe) {
        var clickStarted=api.now(),label,inputMs=0;
        try { api.checkStop(); label=api.startFalconDomain(); inputMs=Math.max(0,api.now()-clickStarted); }
        catch(e) { return {status:'stopped',reason:String(e&&e.message||e),step:'falconStart',frameId:initial&&initial.frameId||null,inputMs:Math.max(0,api.now()-clickStarted),clicks:0}; }
        await api.sleep(800); api.checkStop();
        var current=await observe();
        return {status:'completed',reason:'Falcon Domain Start clicked; fresh screen observed',step:'falconStart',label:label,
            frameId:current&&current.frameId||null,inputMs:inputMs,clicks:1};
    }
    async function runFalconWaypoint(initial,api,observe) {
        var objective='Meet Amber at the temple',target={x:-1122.173,y:2197.455},inputMs=0,polls=0,teleported=false,nativeTeleportMs=0;
        function exactObjective(o) { return !!(o&&o.hud&&Array.isArray(o.hud.objectives)&&o.hud.objectives.some(function(s){return clean(s)===clean(objective);})); }
        function result(status,reason,current) { return {status:status,reason:reason,step:'falconWaypoint',frameId:current&&current.frameId||null,
            polls:polls,teleported:teleported,inputMs:inputMs,nativeTeleportMs:nativeTeleportMs}; }
        function healthState(h) {
            var hp=h&&h.health;
            if(!validHealth(hp)) return 'unknown';
            return hp.current/hp.max>=0.6&&!h.lowHealth?'safe':'low';
        }
        function terminalUnsafe(o) {
            var h=o&&o.hud;
            if(!h) return 'HUD unavailable';
            if(h.journal||h.bigMap||h.dialogueReady||h.choice||h.climbing||h.tutorialStep||h.objectiveChanged) return 'Unexpected UI or state during Falcon waypoint';
            if(healthState(h)==='low') return 'Health below 60% during Falcon waypoint';
            return null;
        }
        function safeToastFrame(o) {
            var h=o&&o.hud;
            return !!(h&&h.world===true&&!h.journal&&!h.bigMap&&!h.dialogueReady&&!h.choice&&!h.climbing&&!h.tutorialStep&&
                !h.objectiveChanged&&healthState(h)==='safe');
        }
        function arrived(o) {
            var h=o&&o.hud,p=o&&o.map;
            return !!(h&&h.world===true&&!terminalUnsafe(o)&&healthState(h)==='safe'&&exactObjective(o)&&
                p&&p.map==='Teyvat'&&Number.isFinite(p.x)&&Number.isFinite(p.y)&&Math.hypot(p.x-target.x,p.y-target.y)<=25);
        }
        if(!initial||!initial.hud||initial.hud.world!==true||!exactObjective(initial)||terminalUnsafe(initial)||healthState(initial.hud)!=='safe')
            return result('stopped','Falcon waypoint requires the exact objective and safe world HUD',initial);
        api.checkStop();
        var teleportStarted=api.now();
        try { await api.teleportFalconWaypoint(); teleported=true; }
        catch(e) { nativeTeleportMs=Math.max(0,api.now()-teleportStarted); return result('stopped',String(e&&e.message||e),initial); }
        nativeTeleportMs=Math.max(0,api.now()-teleportStarted);
        // The pre-teleport frame can never verify arrival, even if its native
        // map coordinates happen to match the destination.
        var deadline=api.now()+15000;
        api.checkStop();
        var current=await observe();polls++;
        var toastDeadline=null;
        while(true) {
            api.checkStop();
            var unsafe=terminalUnsafe(current);
            if(unsafe) return result('stopped',unsafe,current);
            if(!exactObjective(current)) {
                var toast=hasNewQuestToast(current),remaining=deadline-api.now(),waitMs;
                if(toast) {
                    if(!safeToastFrame(current)) return result('stopped','Unsafe state while waiting for Falcon New Quest toast',current);
                    if(toastDeadline===null) toastDeadline=Math.min(api.now()+8000,deadline);
                    remaining=toastDeadline-api.now();
                    if(remaining<=0) return result('stopped','Falcon New Quest toast did not clear',current);
                    waitMs=Math.min(350,remaining);
                } else if(hasObjectiveText(current)) {
                    return result('stopped',toastDeadline===null?'Objective changed during Falcon waypoint':'Falcon New Quest toast cleared with unrelated objective',current);
                } else {
                    if(remaining<=0) break;
                    waitMs=Math.min(350,remaining);
                }
                await api.sleep(waitMs);api.checkStop();current=await observe();polls++;
                if(toastDeadline!==null&&!exactObjective(current)&&!hasNewQuestToast(current)&&hasObjectiveText(current))
                    return result('stopped','Falcon New Quest toast cleared with unrelated objective',current);
                continue;
            }
            if(arrived(current)) return result('completed','Falcon waypoint arrival verified',current);
            var remaining=deadline-api.now();
            if(remaining<=0) break;
            await api.sleep(Math.min(500,remaining)); api.checkStop();
            current=await observe();polls++;
        }
        return result('stopped','Falcon waypoint loading or arrival verification timed out',current);
    }
    async function runHeadquartersWall(initial,api,observe,policy) {
        policy=policy||{x:-795.5,y:2282.95,minAngle:110,maxAngle:190,step:'headquartersWall'};
        var objective='Go to the Knights of Favonius Headquarters',anchor=policy;
        var began=api.now(),deadline=began+20000,holds=0,inputMs=0,grounded=0;
        var initialHealth=initial&&initial.hud&&initial.hud.health;
        function result(status,reason,frame) {
            return {status:status,reason:reason,step:policy.step,holds:holds,inputMs:inputMs,
                frameId:frame&&frame.frameId||null};
        }
        function safe(current,first) {
            var h=current&&current.hud,hp=h&&h.health,p=current&&current.map;
            return !!(current&&p&&p.map==='Teyvat'&&Number.isFinite(p.x)&&Number.isFinite(p.y)&&
                Math.hypot(p.x-anchor.x,p.y-anchor.y)<=(first?5:10)&&h&&h.world===true&&
                !h.dialogueReady&&!h.choice&&!h.journal&&!h.bigMap&&!h.tutorialStep&&!h.objectiveChanged&&!h.lowHealth&&
                validHealth(hp)&&hp.current/hp.max>=0.6&&Array.isArray(h.objectives)&&h.objectives.indexOf(objective)>=0);
        }
        if(!initial||!initial.hud||!initial.hud.climbing||!safe(initial,true)||
            !Number.isFinite(initial.map.cameraAngle)||initial.map.cameraAngle<policy.minAngle||initial.map.cameraAngle>policy.maxAngle)
            return result('stopped','headquarters wall recovery requires exact location, objective, heading, climbing, and safe HUD',initial);
        if(!validHealth(initialHealth)) return result('stopped','headquarters wall recovery health unavailable',initial);
        var healthBaseline={current:initialHealth.current,max:initialHealth.max},current=initial;
        while(true) {
            api.checkStop();
            if(api.now()>=deadline) return result('stopped','headquarters wall recovery deadline reached',current);
            if(!safe(current,false)) return result('stopped','unsafe or changed evidence during headquarters wall recovery',current);
            var hp=current.hud.health;
            if(healthBaseline.current-hp.current>healthBaseline.max*0.1)
                return result('stopped','health dropped more than 10% during headquarters wall recovery',current);
            if(current.hud.climbing) {
                if(holds>=12) return result('stopped','headquarters wall climb reached twelve holds',current);
                if(deadline-api.now()<1000) return result('stopped','headquarters wall deadline reached before hold',current);
                api.checkStop();var started=api.now();await api.forward(800);inputMs+=Math.max(0,api.now()-started);holds++;
                await api.sleep(200);current=await observe();grounded=0;continue;
            }
            if(current.hud.groundControls!==true)
                return result('stopped','ground controls unavailable after headquarters wall climb',current);
            grounded++;
            if(grounded>=3) return result('completed','headquarters wall cleared; three grounded observations confirmed',current);
            if(deadline-api.now()<200) return result('stopped','headquarters wall deadline reached during ground confirmation',current);
            await api.sleep(200);current=await observe();
            if(current&&current.hud&&current.hud.climbing) grounded=0;
        }
    }
    return { namedDialogueAccount:namedDialogueAccount, isJournalButton:isJournalButton, shortGateLabel:shortGateLabel, needsArrivalImage:needsArrivalImage, pauseAtArrival:pauseAtArrival, continuousGround:continuousGround, keyboardFarewell:keyboardFarewell, guildNavigationFromInventory:guildNavigationFromInventory, travelHoldMs:travelHoldMs, reviewedClimbRelease:reviewedClimbRelease, settledClimbLanding:settledClimbLanding, statueHealingApproach:statueHealingApproach, navigationTurnPixels: navigationTurnPixels, runNavigation: runNavigation, runDialogue: runDialogue, runQuestStep:runQuestStep, bearing: bearing, objectiveMatches: objectiveMatches, selectDialogueChoice: selectDialogueChoice };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = ActOneMission;
