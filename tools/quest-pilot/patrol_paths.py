"""Patrol routes in walking order. The count excludes respawns and only measures verified waypoints."""
WAYPOINT_LENGTHS = [3,2,1,3,1,1,1]
BRIDGE_LENGTHS = [3,2,3,2,2,2,2,3,4,1,2,2]
BRIDGE_ROUTES = (
    'mondstadt-leave-tower',
    'mondstadt-head-to-waypoint',
    'mondstadt-enter-bridge',
    'mondstadt-bridge-to-city',
    'mondstadt-through-gate',
    'mondstadt-to-guild',
    'mondstadt-leave-city',
    'mondstadt-bridge-to-road',
    'mondstadt-across-bridge',
    'mondstadt-back-to-gate',
)
HILL_ROUTES = (
    'mondstadt-return-to-hill-camp',
    'mondstadt-hill-camp-to-city',
    'mondstadt-to-guild',
    'mondstadt-leave-city',
    'mondstadt-bridge-to-road',
    'mondstadt-from-bridge-midpoint',
)
LAP_LENGTHS = {
    'waypoints': WAYPOINT_LENGTHS,
    'bridge': BRIDGE_LENGTHS,
    # Eight legs to the hut, eight back to town, the guild, then the walk home.
    # Both ways pass beside the cooking pot. Skipping a collinear point on
    # the way back keeps the bridge midpoint at the end of its walk.
    'hill': [4] * 7 + [2] + [4] * 7 + [2] + [3, 4, 1, 4],
    'stairs': [3,2,4,4,4,3,1,1,1],
    'windmill': [3,2,4,4,4,4,4,4,3,1,1],
}
# Both of these legs end at the surveyed bridge midpoint.
OUTBOUND, GUILD_VISIT, INBOUND = 5, 7, 9

# Index of each leg whose arrival we verify against its original image.
WALK_CHECKPOINTS = {
    'bridge': dict(to_city=OUTBOUND, guild=GUILD_VISIT, home=INBOUND),
    'hill': dict(hut=7, to_city=14, guild=16, home=18),
}
BRIDGE_MIDPOINT = dict(map='Teyvat', x=-999.8, y=2198.8)
GUILD_COUNTER = dict(map='Teyvat', x=-913.51, y=2232.67)


def walks_bridge(config):
    """Interpret older waypoint-only launch records without requiring a new field."""
    route = config.get('patrolPath', 'waypoints')
    if route not in LAP_LENGTHS:
        raise ValueError('Unknown Mondstadt patrol path.')
    return route in WALK_CHECKPOINTS


def lengths(config):
    """Use one shared plan for launch validation, lap boundaries and retention."""
    return LAP_LENGTHS[config.get('patrolPath','waypoints')].copy()


MAX_WARM_LAPS = 9
BROKER_SECONDS = 3600
PATROL_RESERVE_SECONDS = 180  # Includes evidence verification, adviser retirement and broker return.
FREE_SPACE = 4 * 1024**3


def itinerary(config):
    """Read the pinned sequence, including fixed sessions recorded before warm patrols were available."""
    count = config['patrolLaps']
    warm = 'patrolPaths' in config
    if type(count) is not int or not 1 <= count <= (MAX_WARM_LAPS if warm else 2):
        raise ValueError('Invalid patrol length.')
    paths = config['patrolPaths'] if warm else [config.get('patrolPath', 'waypoints')] * count
    if not isinstance(paths, list) or len(paths) != count or any(p not in LAP_LENGTHS for p in paths):
        raise ValueError('Invalid patrol itinerary.')
    return paths.copy()


def lap_sizes(config):
    """Count legs using the same surveyed paths as the arrival verifier."""
    return [len(lengths(dict(patrolPath=p))) for p in itinerary(config)]


def expected_completions(config, worker, planned):
    """A warm job can end early only between complete laps with no other leg started."""
    if 'gateHandoff' not in worker:
        return planned
    completed = len(worker['completedLaps'])
    if not ('patrolPaths' in config and worker['gateHandoff'] in ('time', 'storage', 'park') and
            0 < completed < config['patrolLaps'] == planned and
            len(worker['legs']) == sum(lap_sizes(config)[:completed])):
        raise ValueError('Unexpected patrol handoff.')
    return completed


def legs(config, yield_reason, *, handoff):
    """Offer the next lap only after checking the live budget. Other RDP commands retain their fixed sequence."""
    routes = config['routes']
    if 'patrolLaps' not in config:
        for i, route in enumerate(routes):
            yield i, route, config, i, None
        return
    start = 0
    for lap, (path, size) in enumerate(zip(itinerary(config), lap_sizes(config)), 1):
        local = dict(config, patrolPath=path, routes=routes[start:start+size])
        if 'patrolPaths' in config:
            reason = yield_reason(size)
            if reason:
                if lap == 1:
                    raise RuntimeError('Could not admit first lap (' + reason + ').')
                handoff(reason)
                return
        for j, route in enumerate(local['routes']):
            yield start+j, route, local, j, lap
        start += size


def fits_lap(seconds_left, deadline_ms, legs, *, leg_allowance=20):
    """Reserve every leg at its timeout, even after a series of fast laps."""
    return seconds_left >= legs * ((deadline_ms + 999)//1000 + leg_allowance) + PATROL_RESERVE_SECONDS
