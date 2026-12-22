"""Interpret settled native patrol records when choosing a new route after a stop."""


import math


def settled(row, session, mission):
    """Match the scene to its native command and final receipt."""
    q, r, image = row['request'], row['receipt'], row['observation']
    return (q['session'] == r['session'] == image['session'] == session and q['id'] == r['id']
            and q['mission'] == r['mission'] == mission
            and q['expectedFrameId'] < r['frameId'] == image['frameId'])


def navigation_pause(row, session, uid, *reasons):
    """Native keys have been released and a subsequent capture verified inventory."""
    q, r = row['request'], row['receipt']
    result = r['details'].get('result') or {}
    pause = result.get('pauseProof') or {}
    return (settled(row, session, 'navigation') and q['expectedUid'] == uid and not q.get('talkTo')
            and q['objective'] == 'Explore for Adventure Rank' and r['status'] == 'failed'
            and result['status'] == 'stopped' and result['reason'] in reasons
            and result['pauseVerified'] is True and pause['verified'] is True and pause['kind'] == 'inventory'
            and pause['session'] == session and q['expectedFrameId'] <= pause['sourceFrameId']
            < pause['pauseFrameId'] == r['frameId'])


def on_route(cli, session, uid, route, field):
    """Require a fresh, healthy character still on this planned stretch of road."""
    points = [(p['x'],p['y']) for p in route['waypoints']]
    if route.get('startNear'):
        start = route['startNear']
        points.insert(0,(start['x'],start['y']))
    if route.get('teleportTo') == 'mondstadt-city':
        points.insert(0,(-867.68,2281.37))
    near_start = math.hypot(field['map']['x']-points[0][0],field['map']['y']-points[0][1])<3
    if not (cli.positive_parking_field(field, session, uid) and (near_start or cli.near_path(field['map'], points))):
        return False
    hud, stamp = field['hud'], field['timestamp']
    hp = hud['health']
    if (hud.get('lowHealth') or hp['current'] < .85*hp['max'] or any(hud['objectives'])
            or hud['enemyBars'] != [] or hud.get('hostileDirectionArrow') or hud.get('aerialBossVisible')):
        return False
    if cli.ground_scan_is_clear(field, stamp):
        return True
    scan = hud['enemyBarObservation']
    count = scan['candidateCount']
    return (scan['reason'] == 'unanchored_bar_shaped_components' and 1 <= count <= 64
            and cli.ground_scan_matches(field, stamp, 'ambiguous', 0, candidate_count=count)
            and cli.travel_fragments(hud))


def covers_cursor(route, row):
    """A resumed walk must be a suffix of the same planned leg."""
    planned = route['waypoints']
    points = row['request']['waypoints']
    return points and points == planned[-len(points):]


def refused_look(row, uid, route):
    """Recognize the camera check refusing an unsettled source before any input."""
    q, r = row['request'], row['receipt']
    return (q.get('step') == 'explorationWaypointRelook' and q['expectedUid'] == uid
            and q['objective'] == 'Explore for Adventure Rank'
            and len(q['waypoints']) == 1 and q['waypoints'][0] in route['waypoints']
            and r['status'] == 'failed'
            and r['details']['reason'] == 'Exploration waypoint relook requires a stationary pair'
            and [e['type'] for e in r['details']['inputEvents']] == ['controllerRevision'])


def obstructed_walk(cli, leg, session, uid):
    """All walk attempts stopped on visual obstructions and the route parked after a fresh field check."""
    exit_check, rows = leg['exitProtection'], leg['records']
    route = leg['route']
    known_causes = {
        'Maximum route segments reached; retained progress requires inspection.',
        'Exploration requires a fresh enemy scan showing clear ground',
        'Mission did not complete; original result retained without retry.',
        'Waypoint camera did not verify a new view toward the route',
    }
    if not (route['objective'] == 'Explore for Adventure Rank' and not route.get('talkTo')
            and exit_check['originalReason'] == leg['reason'] in known_causes
            and exit_check['kind'] == 'route-failure-inventory-protection-v1'
            and exit_check['status'] == 'protected' and exit_check['protectionVerified'] is True
            and exit_check['originalRecordCount'] == len(rows)-2
            and exit_check['originalStatus'] == leg['status'] in ('stopped','waiting')):
        return False

    observed, parked = rows[-2:]
    walks = [r for r in rows if r['request']['mission'] == 'navigation']
    causes = ('Ground enemy scan did not establish clear ground', 'Travel view obscured before first step')
    refused = refused_look(rows[-3], uid, route) if len(rows)>=3 else False
    if (not walks and not refused) or leg['navigationRequests'] != len(walks):
        return False
    for r in rows:
        q = r['request']
        if q['mission'] == 'navigation':
            if (not navigation_pause(r, session, uid, *causes) or not q.get('requireMeasuredGround')
                    or not covers_cursor(route, r)):
                return False
        else:
            if not (q['mission'] == 'observe' or q['mission'] == 'questStep' and q['step'] in (
                    'actTwoWorldMap', 'actTwoCityTeleport', 'explorationWaypointRelook',
                    'worldInventoryClose', 'worldInventory')):
                return False
            if not settled(r, session, q['mission']):
                return False
            if r['receipt']['status'] != 'completed' and not (refused and r is rows[-3]):
                return False

    pause, result = parked['request'], parked['receipt']['details']['result']
    return (exit_check['requestIds'] == [observed['request']['id'], pause['id']]
            and observed['request']['mission'] == 'observe'
            and pause['mission'] == 'questStep' and pause['step'] == result['step'] == 'worldInventory'
            and result['pausedInventory'] is True
            and all(a['receipt']['frameId'] <= b['request']['expectedFrameId'] for a,b in zip(rows,rows[1:]))
            and observed['receipt']['frameId'] == pause['expectedFrameId'] == exit_check['sourceFrameId']
            < result['frameId'] < parked['receipt']['frameId'] == exit_check['terminalFrameId']
            and on_route(cli, session, uid, route, observed['observation']))
