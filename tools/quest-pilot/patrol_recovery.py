"""Interpret settled native patrol records when choosing a new route after a stop."""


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


def at_city_rail(cli, session, uid, field):
    """Require a measured, healthy scene in the affected part of Mondstadt."""
    if not (cli.positive_parking_field(field, session, uid) and cli.near_path(field['map'], cli.FOUNTAIN_DESCENT)):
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


def obstructed_city_leg(cli, leg, session, uid):
    """All walk attempts stopped on visual obstructions and the route parked after a fresh field check."""
    exit_check, rows = leg['exitProtection'], leg['records']
    reason = 'Maximum route segments reached; retained progress requires inspection.'
    if not (leg['route']['teleportTo'] == 'mondstadt-city'
            and exit_check['originalReason'] == leg['reason'] == reason
            and exit_check['kind'] == 'route-failure-inventory-protection-v1'
            and exit_check['status'] == 'protected' and exit_check['protectionVerified'] is True
            and exit_check['originalRecordCount'] == len(rows)-2
            and exit_check['originalStatus'] == leg['status'] == 'stopped'):
        return False

    observed, parked = rows[-2:]
    walks = [r for r in rows if r['request']['mission'] == 'navigation']
    causes = ('Ground enemy scan did not establish clear ground', 'Travel view obscured before first step')
    if not walks or leg['navigationRequests'] != len(walks):
        return False
    for r in rows:
        q = r['request']
        if q['mission'] == 'navigation':
            if (not navigation_pause(r, session, uid, *causes) or not q.get('requireMeasuredGround')
                    or q['waypoints'] != leg['route']['waypoints']):
                return False
        else:
            if not (q['mission'] == 'observe' or q['mission'] == 'questStep' and q['step'] in (
                    'actTwoWorldMap', 'actTwoCityTeleport', 'explorationWaypointRelook',
                    'worldInventoryClose', 'worldInventory')):
                return False
            if r['receipt']['status'] != 'completed' or not settled(r, session, q['mission']):
                return False

    pause, result = parked['request'], parked['receipt']['details']['result']
    return (exit_check['requestIds'] == [observed['request']['id'], pause['id']]
            and observed['request']['mission'] == 'observe'
            and pause['mission'] == 'questStep' and pause['step'] == result['step'] == 'worldInventory'
            and result['pausedInventory'] is True
            and walks[-1]['receipt']['frameId'] <= observed['request']['expectedFrameId']
            and observed['receipt']['frameId'] == pause['expectedFrameId'] == exit_check['sourceFrameId']
            < result['frameId'] < parked['receipt']['frameId'] == exit_check['terminalFrameId']
            and at_city_rail(cli, session, uid, observed['observation']))
