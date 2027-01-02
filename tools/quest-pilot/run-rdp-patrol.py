"""Repeat the surveyed gate patrol until asked to park or an unhandled scene is encountered."""
import argparse
import contextlib
from copy import copy
import datetime
import json
import os
from pathlib import Path
import shutil
import threading
import time

import patrol_paths
import patrol_console
import patrol_recovery
import patrol_report_archive
from patrol_retention import trim_empty_batch

launcher = __import__('run-rdp-route')
require = launcher.require

# The first itinerary remains available for comparisons with older recordings.
CYCLES = {
    'alternate': ('waypoints','waypoints','bridge'),
    'bridge-and-stairs': ('stairs','bridge'),
    'bridge-and-windmill': ('windmill','bridge'),
}


def utc():
    """Use an unambiguous wall clock for the operator's status file."""
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


def parse_args(argv=None):
    """Patrols always use the GPU adviser and explicitly require both gameplay permissions."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--expected-uid', required=True)
    parser.add_argument('--allow-dialogue', action='store_true', required=True)
    parser.add_argument('--allow-field-combat', action='store_true', required=True)
    parser.add_argument('--output', type=Path, required=True, help='New directory for progress and recordings.')
    parser.add_argument('--travel', choices=(*patrol_paths.LAP_LENGTHS, *CYCLES), default='waypoints',
                        help='Visit the Thousand Winds hut with hill. Try bridge-and-windmill to alternate between '
                             'walking the bridge and taking the street beneath the windmill.')
    parser.add_argument('--laps-per-load', type=int, choices=range(1, patrol_paths.MAX_WARM_LAPS+1),
                        help='Keep the GPU model and pilot across laps in each RDP job. '
                             'Reload sooner when another lap would exceed the one-hour limit.')
    parser.add_argument('--laps', type=int, default=0, help='How many laps to play. Zero continues until stopped.')
    parser.add_argument('--gpu-runtime', type=Path, metavar='DIR',
                        help="Reuse the environment and models in another checkout's artifacts/agent directory.")
    parser.add_argument('--node', type=Path)
    parser.add_argument('--process-id', type=int)
    parser.add_argument('--walk-from-gate', action='store_true', help='Require a measured start at the gate.')
    parser.add_argument('--rest-at-starfell', action='store_true',
                        help='Visit the lake statue between batches if Kaeya returns to the gate below 95% health.')
    parser.add_argument('--keep-session-private', action='store_true',
                        help='Also lock the physical console during patrol. By default, only RDP is kept minimized.')
    parser.add_argument('--settled-receipts', action='store_true',
                        help='Allow the exact native release acknowledgement to end the post-request wait.')
    parser.add_argument('--check-bow-release', action='store_true',
                        help='Check for loss of aim just before each arrow release.')
    parser.add_argument('--camera-pixels-per-degree', type=int, choices=(8, 9, 10),
                        help='Calibrate the mouse distance for walking turns. Does not affect bow aiming.')
    parser.add_argument('--compare-bow-controls', action='store_true',
                        help='Compare reading bow controls from the full screen with the enlarged OCR crop.')
    parser.add_argument('--compare-image-writes', action='store_true',
                        help='Measure the effect of reading the oldest screenshot during PNG encoding.')
    timing = parser.add_mutually_exclusive_group()
    timing.add_argument('--measure-moving-frames', action='store_true',
                        help='Sample the HUD and position during forward movement. Does not change steering.')
    timing.add_argument('--overlap-bridge-reads', action='store_true',
                        help='Read the next straight bridge step while W is still held.')
    parser.add_argument('--observe-forward-advice', action='store_true',
                        help='Log the proposed W holds without applying them.')
    parser.add_argument('--record-adviser-frames', action='store_true',
                        help='Save the exact sequence seen by the GPU model for local replay (one lap, up to 1 GiB).')
    timing.add_argument('--measure-release-frames', action='store_true',
                        help='Compare early and settled minimap positions after key release. Does not change steering.')
    timing.add_argument('--read-after-release', action='store_true',
                        help='Shorten pauses on straight roads using a verified render after key release.')
    timing.add_argument('--compare-step-timing', action='store_true',
                        help='Randomly use early or regular observations on eligible road steps for benchmarking.')
    timing.add_argument('--compare-bridge-reads', action='store_true',
                        help='Benchmark when BetterGI reads the mini-map on the bridge. The GPU observes only and does not steer. '
                             'Read during straight steps in batches 2 and 3 of every four. Read after steps in batches 1 and 4.')
    timing.add_argument('--compare-bridge-reads-with-steering', dest='compare_bridge_reads',
                        action='store_const', const='steer',
                        help='Use the same four-batch comparison with the GPU controlling movement in every batch.')
    parser.add_argument('--retry-bridge', action='store_true',
                        help='Return to walking after a safe detour. Retry less often if still blocked.')
    args = parser.parse_args(argv)
    if args.compare_bridge_reads == 'steer':
        if args.travel != 'bridge':
            parser.error('--compare-bridge-reads-with-steering requires --travel bridge')
        if args.observe_forward_advice:
            parser.error('Omit --observe-forward-advice for a comparison with steering enabled.')
    if args.retry_bridge and args.travel != 'bridge':
        parser.error('--retry-bridge requires --travel bridge')
    if args.record_adviser_frames and args.laps != 1:
        parser.error('--record-adviser-frames requires --laps 1')
    if args.laps < 0:
        parser.error('--laps cannot be negative')
    if args.gpu_runtime is not None:
        args.gpu_runtime = args.gpu_runtime.resolve()
    return args


def batch_args(args, output, progress, game, laps, *, after_return=False, return_to_gate=False, travel='waypoints'):
    """Use the existing preset. After a verified return, omit the redundant gate teleport."""
    batch = launcher.parse_args([
        '--watchtower-roundtrip', '--deadline-ms', '205000', '--expected-uid', args.expected_uid,
        '--progress', str(progress), '--allow-field-combat', '--allow-dialogue',
        '--stop-file', str(output/'STOP')])
    batch.route[0] = batch.route[0].with_name('mondstadt-tower-road.json')
    batch.patrol_path = travel
    batch.measure_moving_frames = getattr(args, 'measure_moving_frames', False)
    batch.overlap_bridge_reads = getattr(args, 'overlap_bridge_reads', False)
    batch.observe_forward_advice = getattr(args, 'observe_forward_advice', False)
    batch.record_adviser_frames = getattr(args, 'record_adviser_frames', False)
    batch.measure_release_frames = getattr(args, 'measure_release_frames', False)
    batch.read_after_release = getattr(args, 'read_after_release', False)
    batch.compare_step_timing = getattr(args, 'compare_step_timing', False)
    batch.settled_receipts = getattr(args, 'settled_receipts', False)
    batch.compare_bow_controls = getattr(args, 'compare_bow_controls', False)
    batch.camera_pixels_per_degree = getattr(args, 'camera_pixels_per_degree', None)
    batch.check_bow_release = getattr(args, 'check_bow_release', False)
    batch.compare_image_writes = getattr(args, 'compare_image_writes', False)
    if travel == 'bridge':
        # The longer walk fits one lap within the same broker and model budgets.
        require(laps == 1, 'Run bridge laps individually.')
        routes = batch.route[0].parent
        batch.route[1:] = [routes/(name+'.json') for name in patrol_paths.BRIDGE_ROUTES]
    elif travel == 'hill':
        require(laps == 1, 'Plan one hill expedition at a time.')
        routes = batch.route[0].parent
        batch.route = [routes/(name+'.json') for name in patrol_paths.HILL_ROUTES]
        batch.deadline_ms = 140000
    elif travel == 'stairs':
        require(laps == 1, 'Build one stair lap at a time.')
        # Replace the approach to the fountain and the street behind it with the surveyed stairs.
        batch.route[1:3] = [batch.route[0].with_name('mondstadt-west-stairs-to-guild.json')]
    elif travel == 'windmill':
        require(laps == 1, 'Build one windmill lap at a time.')
        # This path includes the counter visit and arrives from the south.
        batch.route[1:4] = [batch.route[0].with_name('mondstadt-underpass-to-katheryne.json')]
    road = launcher.read(batch.route[0])
    require(road.pop('teleportTo') == 'mondstadt-gate' and road['startNear']['radius'] <= 10,
            'Missing measured departure gate.')
    walk = output/('walk-to-hill.json' if travel == 'hill' else 'walk-from-gate.json')
    if not walk.exists():
        with walk.open('x', encoding='utf-8') as stream:
            json.dump(road, stream)
    require(launcher.read(walk) == road, 'Walk from gate changed.')
    walking_lap = [walk, *batch.route[1:]]
    if not return_to_gate and (after_return or args.walk_from_gate or game is not None):
        batch.route = walking_lap
    if laps == 2:
        batch.route += walking_lap
    batch.watchtower_roundtrip = False
    batch.patrol_laps, batch.patrol_game = laps, game
    batch.gpu_runtime = getattr(args, 'gpu_runtime', None)
    batch.process_id, batch.node = args.process_id, args.node
    return batch


def trip_to_starfell(args, output, progress):
    """Use the surveyed walk to the statue in the next worker."""
    route = Path(__file__).with_name('routes') / 'mondstadt-rest-at-starfell.json'
    visit = launcher.parse_args([
        '--route', str(route), '--continuous', '--gpu-adviser', '--allow-dialogue', '--allow-field-combat',
        '--expected-uid', args.expected_uid, '--progress', str(progress), '--stop-file', str(output/'STOP')])
    visit.process_id, visit.node, visit.gpu_runtime = args.process_id, args.node, args.gpu_runtime
    visit.camera_pixels_per_degree = args.camera_pixels_per_degree
    visit.settled_receipts = args.settled_receipts
    return visit


def confirmed_rest(worker, game, progress, pilot, uid, route_cli):
    """Require a verified return to full health in this game before resuming the hill route."""
    retired(worker)
    require(worker['game'] == game and worker['status'] == 'arrived'
            and worker['gpuAdviser']['status'] == 'verified' and stopped_cleanly(worker),
            'Healing trip did not finish cleanly.')
    leg, = worker['legs']
    require(leg['status'] == 'arrived' and Path(leg['progress']) == progress, 'Check the Starfell worker report.')
    session = worker['session']
    data = launcher.read(progress)
    last = data['records'][-1]

    def image(n):
        return launcher.read(launcher.FILE_PROTOCOL.observation_path(pilot, session, n))

    require(data['status'] == 'arrived' and data['pending'] is None
            and data['session'] == last['request']['session'] == session
            and data['expectedUid'] == last['request']['expectedUid'] == uid
            and last['receipt']['details']['result']['pauseVerified'] is True
            and route_cli.confirmed_lake_blessing(last, image),
            'Kaeya needs to be safely paused at full health after visiting the statue.')


def next_batch(args, output, progress, game, completed, recovering, travel):
    """Pin one gate-to-gate plan per lap. A clean retry follows the same travel schedule."""
    warm = args.laps_per_load is not None
    count = args.laps_per_load if warm else (2 if travel == 'waypoints' else 1)
    if args.laps:
        count = min(count, args.laps-completed)
    if not warm:
        return batch_args(args, output, progress, game, count, return_to_gate=recovering, travel=travel)

    cycle = CYCLES.get(args.travel, (args.travel,))
    paths = [cycle[(completed+i) % len(cycle)] for i in range(count)]
    batch = batch_args(args, output, progress, game, 1, return_to_gate=recovering, travel=paths[0])
    for path in paths[1:]:
        following = batch_args(args, output, progress, game, 1, travel=path, after_return=True)
        batch.route.extend(following.route)
    batch.patrol_laps, batch.patrol_paths = count, paths
    return batch


def check_desktop(rdp, owner, keep_private):
    """Keep all window operations scoped to the authenticated BetterGI parent."""
    root = owner['root']
    if keep_private:
        patrol_console.verify(root['windowsSessionId'], keep_locked=True)
    now = rdp.exchange('status', root['processId'], root['windowsSessionId'])
    # A timed-out UI read reports the same zeroed fields as a disconnected client.
    # Stop on either, but preserve the distinction for the operator.
    require(launcher.same_owner(now, root), 'The original BetterGI host did not answer.')
    require(now.get('uiStatus') != 'timeout',
            'The host UI timed out reading RDP status. Connection state is unknown.')
    require(now.get('automationState') != 'unresponsive',
            'The host could not read RDP status. Connection state is unknown.')
    require(now.get('childConnectedState') == 1, 'RDP client did not report a connected desktop.')
    require(now.get('childSessionId') == owner['child']['windowsSessionId'],
            'RDP child session does not match the patrol.')
    if now.get('childWindowMinimized') is False:
        rdp.mutate('minimizeChildSession', now)
        now = rdp.wait_status(root, lambda s: s.get('childWindowMinimized') is True, 5)
        require(launcher.same_owner(now, root), 'RDP host changed during minimize.')
    require(now.get('childWindowMinimized') is True, 'BetterGI RDP is visible.')


def gameplay(pilot, output, worker):
    """Report the age of the actual image and the last frame the GPU saw. The heartbeat alone does not prove play."""
    session = worker.get('session')
    data = {}
    if pilot is None or not session:
        return data
    try:
        image = launcher.read(pilot/'observation.json')
        stamp = (image.get('hud') or {}).get('captureStamp') or {}
        if (image.get('session') == stamp.get('session') == session and type(image.get('frameId')) is int
                and stamp.get('frameId') == image['frameId'] and type(stamp.get('capturedAt')) is int):
            data.update(gameFrameId=image['frameId'], gameCaptureUnixMs=stamp['capturedAt'],
                        gameImageAgeMs=int(time.time()*1000) - stamp['capturedAt'],
                        position=image.get('map'), health=image['hud'].get('health'))
    except (OSError, ValueError, TypeError, AttributeError):
        pass  # A replacement in progress temporarily has no reading.
    try:
        gpu = launcher.read(output/'gpu-adviser/stats.json')
        game = worker.get('game') or {}
        if (gpu.get('session') == session and game.get('processId')
                and gpu.get('gameProcessId') == game['processId']
                and gpu.get('windowsSessionId') == game['windowsSessionId']):
            data['gpu'] = dict(lastFrameId=gpu.get('lastFrameId'),
                               recentInferenceMs=gpu.get('inferenceMs'),
                               recentCaptureToPublicationMs=gpu.get('captureToPublicationMs'))
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        pass
    return data


def stop_reason(detail, fallback):
    """Name the leg, action and native reason so a stopped route can be diagnosed without guessing."""
    step = detail.get('stoppedAfter') or detail.get('action') or detail.get('lastAction')
    return ' / '.join(x for x in (detail.get('source'), step, detail.get('reason') or fallback) if x)


def report_last_action(detail, progress):
    """Keep showing the latest action while identifying the original failure after parking."""
    rows = progress.get('records')
    if not rows:
        return

    def action(row):
        return row['request'].get('step') or row['request']['mission']

    detail['lastAction'] = action(rows[-1])
    saved = progress.get('exitProtection') or {}
    i = saved.get('originalRecordCount', len(rows))-1
    if not 0 <= i < len(rows) or progress.get('status') not in ('stopped','waiting'):
        return
    detail['stoppedAfter'] = action(rows[i])
    receipt = rows[i]['receipt']
    if receipt['status'] != 'completed':
        facts = receipt.get('details') or {}
        result = facts.get('result')
        cause = (result.get('reason') if isinstance(result,dict) else None) or facts.get('reason')
        if cause:
            detail['reason'] = cause


def leg_progress(output, pilot=None):
    """Read the current leg once. A locked or half-published file is retried on the next poll."""
    try:
        worker = launcher.read(output/'worker-result.json')
        laps = worker.get('completedLaps', [])
        detail = dict(session=worker.get('session'), travel=worker.get('currentTravel'), phase=worker['status'], verifiedInBatch=len(laps),
                      defeatsInBatch=sum(l['defeat'] is not None for l in laps))
        detail.update(gameplay(pilot, output, worker))
        if worker.get('legs'):
            leg = worker['legs'][-1]
            detail.update(leg=len(worker['legs']), source=Path(leg['route']['original']).stem)
            progress = Path(leg['progress']).resolve()
            if progress.is_relative_to(output) and progress.is_file():
                current = launcher.read(progress)
                request = current.get('pending') or {}
                detail.update(checkpoints=current.get('nextWaypointIndex'),
                              action=request.get('step') or request.get('mission'),
                              reason=current.get('reason') if current.get('status') != 'arrived' else None)
                report_last_action(detail, current)
        return detail
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return {}


@contextlib.contextmanager
def monitor(rdp, owner, output, run_dir, keep_private, status, pilot):
    """Observe without holding up inference. If privacy is lost, signal the native STOP path."""
    stop = threading.Event()
    errors = []
    check_desktop(rdp, owner, keep_private)

    def poll():
        """Only this thread publishes status during the blocking broker call."""
        while not stop.is_set():
            try:
                check_desktop(rdp, owner, keep_private)
                privacy = dict(checkedUtc=utc(), consoleLocked=True if keep_private else None, rdpMinimized=True)
                progress = leg_progress(run_dir, pilot)
                launcher.save(output/'status.json', dict(status, updatedUtc=utc(),
                    desktop=privacy, live=progress,
                    archerDefeats=status['archerDefeats'] + progress.get('defeatsInBatch', 0),
                    currentStreak=status['currentStreak'] + progress.get('verifiedInBatch', 0),
                    verifiedLaps=status['verifiedLaps'] + progress.get('verifiedInBatch', 0)))
            except Exception as exc:
                errors.append(str(exc))
                (output/'STOP').touch(exist_ok=True)
                return
            stop.wait(3)

    watch = threading.Thread(target=poll, name='Patrol desktop status')
    watch.start()
    try:
        yield
    finally:
        stop.set()
        watch.join()
    require(not errors, 'Patrol monitor stopped the batch. ' + ', '.join(errors))
    check_desktop(rdp, owner, keep_private)


def retired(worker):
    """Never start another batch before all ownership and cleanup checks are settled."""
    require(worker.get('pilotRetired') is True and worker.get('leaseRemoved') is True
            and worker.get('cleanupErrors') == [] and (worker.get('groupRemoved') or worker.get('groupReused')),
            'Prior pilot still owns resources. Inspect its worker result.')
    require(worker['ownerAfter']['scriptSession'] == worker['session'], 'Patrol session changed on retirement.')


def stopped_cleanly(worker):
    """Stopping an idle script can leave its background listener reporting a canceled task."""
    final, session = worker['ownerAfter'], worker['session']
    def released(row):
        return (row.get('scriptSession') == session and row.get('serviceOwnsPilot') is False
                and row.get('taskRunning') is False)

    if not released(final) or 'stopError' in worker:
        return False
    if final.get('scriptState') == final.get('pilotState') == 'idle' and not final.get('scriptError'):
        return True
    ack = worker.get('stopAcknowledgement') or {}
    # The command acknowledges the stop before listener cleanup releases ownership.
    return (ack.get('scriptSession') == session and type(ack.get('serviceOwnsPilot')) is bool
            and ack.get('taskRunning') is ack['serviceOwnsPilot'] and ack.get('scriptState') == ack.get('pilotState') == 'idle' and not ack.get('scriptError')
            and final.get('scriptState') == final.get('pilotState') == 'faulted'
            and final.get('scriptError') == 'A task was canceled.'
            and all(row.get('agentStreamState') == 'idle' and row.get('automationState') == 'game_ready'
                    and not row.get('agentStreamError') and not row.get('automationError') for row in (ack, final))
            and all(type(final.get(k)) is int and type(ack.get(k)) is int and 0 < ack[k] == final[k]
                    for k in ('processId','windowsSessionId')))


def restart_path(route_cli, output, pilot, uid, worker):
    """Choose a new lap only after a known navigation stop with native keys released and inventory verified.

    A late acknowledgement, uncertain input, or half-finished fight or conversation cannot
    qualify. This check never authorizes an input. The next worker must independently observe
    the same game and prove its current account and travel screen before returning to the gate.
    """
    try:
        retired(worker)
        if (worker['status'] != 'failed' or not stopped_cleanly(worker)
                or worker['gpuAdviser']['status'] != 'verified'):
            return None
        session = worker['session']
        path = Path(worker['legs'][-1]['progress']).resolve(strict=True)
        if not path.is_relative_to(output):
            return None
        leg = launcher.read(path)
        last = leg['records'][-1]
        image = last['observation']
        if (leg['session'] != session or leg['status'] not in ('stopped','waiting') or leg['pending'] is not None
                or leg['expectedUid'] != uid or image['hud']['world'] is not False or image['map'] is not None
                or not route_cli.source_account_matches(image, uid)
                or any(launcher.read(pilot/(k+'.json')) != last[k] for k in ('request','receipt','observation'))):
            return None
        alternate = 'windmill' if worker.get('currentTravel') == 'bridge' else 'bridge'
        if leg['status'] == 'stopped' and patrol_recovery.navigation_pause(last, session, uid, 'Camera did not converge'):
            return alternate if worker.get('currentTravel') else 'repeat'
        if patrol_recovery.obstructed_walk(route_cli, leg, session, uid):
            return alternate
        return None
    except (OSError, ValueError, TypeError, AttributeError, RuntimeError, LookupError):
        return None


def play(args, *, expected_owner=None, expected_game=None):
    """Hand off serial batches in the same game, leaving diagnostic evidence on any failure."""
    require(args.allow_dialogue and args.allow_field_combat, 'Both gameplay permissions are required.')
    args = copy(args)  # Keep a route change local to this patrol.
    deps = launcher.helpers()
    rdp = deps[0]
    owner = launcher.select_owner(rdp.discover(), args.process_id, expected_owner)
    output = args.output.resolve()
    pilot = Path(owner['child']['appDirectory'])/'User/JsScript/ActOnePilot'
    require(not output.is_relative_to(pilot.resolve()), 'Keep patrol evidence separate from native files.')
    output.mkdir(parents=True)
    hill = args.travel == 'hill'
    hill_retry = False
    status = dict(status='starting', verifiedLaps=0, currentStreak=0, recoveries=0, recoveryLaps=0,
                  requestedTravel=args.travel, archerDefeats=0, startedUtc=utc(), processId=os.getpid())

    def publish(phase, **fields):
        """Between batches the main thread owns status publication."""
        status.update(fields, status=phase, updatedUtc=utc())
        launcher.save(output/'status.json', status)

    travel = CYCLES.get(args.travel, (args.travel,))[0]
    game, number, recovering = None, 0, False
    rest, from_statue = False, False
    next_detour_batches, remaining_detour_batches = 1, 0
    publish('starting')
    try:
        while not args.laps or status['verifiedLaps'] < args.laps:
            if any(p.exists() for p in (output/'PARK', output/'STOP', pilot/'STOP')):
                publish('parked' if number else 'idle')
                return 0
            number += 1
            # Leave space for the native capture quota and the next two lap archives.
            require(all(shutil.disk_usage(p).free > patrol_paths.FREE_SPACE for p in (output,pilot)),
                    'Less than 4 GiB free. Stay at the current boundary.')
            progress = output/f'batch-{number:06d}'/'route.json'
            if rest:
                # The same STOP, desktop and game checks apply to a rest
                # stop. Record the trip separately from completed laps.
                visit = trip_to_starfell(args, output, progress)
                directory = progress.with_suffix('.rdp')
                publish('running', batch=number, travel='starfell', runDirectory=str(directory), live={})
                with monitor(rdp, owner, output, directory, args.keep_session_private, status, pilot):
                    result = launcher.run(visit, expected_owner=owner, expected_game=game, dependencies=deps)
                require(result['exitCode'] == 0, 'Starfell visit interrupted. ' + (result.get('error') or ''))
                confirmed_rest(launcher.read(directory/'worker-result.json'), game, progress, pilot, args.expected_uid, deps[2])
                publish('leaving-starfell', rests=status.get('rests',0)+1)
                rest, from_statue = False, True
                continue

            batch = next_batch(args, output, progress, game, status['verifiedLaps'], recovering or from_statue, travel)
            from_statue = False
            comparison = {}
            if getattr(args, 'compare_bridge_reads', False):
                # One adviser is loaded per batch. Register its timing mode at startup and keep
                # that binding intact until it retires. Reverse the pair to help separate the
                # effect of overlap from changes in background load on the GPU.
                batch.observe_forward_advice = args.compare_bridge_reads != 'steer'
                batch.overlap_bridge_reads = number % 4 in (2, 3)
                comparison['bridgeReads'] = 'duringStep' if batch.overlap_bridge_reads else 'afterStep'
            count = batch.patrol_laps
            directory = progress.with_suffix('.rdp')
            publish('running', batch=number, travel=args.travel if args.laps_per_load else travel, runDirectory=str(directory), live={}, **comparison)
            with monitor(rdp, owner, output, directory, args.keep_session_private, status, pilot):
                if number == 1 and expected_game is not None:
                    # Keep the first batch on the caller's verified game,
                    # including when it still needs the gate teleport.
                    batch.patrol_game = expected_game
                result = launcher.run(batch, expected_owner=owner, dependencies=deps)
            worker = launcher.read(directory/'worker-result.json')
            if 'gateHandoff' in worker:
                itinerary = dict(patrolPaths=batch.patrol_paths, patrolLaps=count) if hasattr(batch, 'patrol_paths') else {}
                count = patrol_paths.expected_completions(itinerary, worker, count)
            # Credit laps verified before any later failure. Keep the status count durable.
            laps = worker.get('completedLaps', [])
            require(all(l['session'] == worker['session'] for l in laps), 'Mixed patrol sessions.')
            if hill:
                require(all(l.get('path') == travel for l in laps), 'Wrong route in completed lap.')
            detour = hill and travel != 'hill'
            earned = 0 if detour else len(laps)
            if earned:
                hill_retry = False
            publish('checking', verifiedLaps=status['verifiedLaps'] + earned,
                    recoveryLaps=status['recoveryLaps'] + (len(laps) if detour else 0),
                    archerDefeats=status['archerDefeats'] + sum(l['defeat'] is not None for l in laps),
                    currentStreak=status['currentStreak'] + earned, live=leg_progress(directory, pilot))
            try:
                freed, warnings = patrol_report_archive.retire(pilot, directory)
            except (ValueError, OSError, LookupError, TypeError, RuntimeError) as exc:
                # Leave the original reports. Give the gameplay result first
                # if the batch did not retire cleanly.
                freed, warnings = 0, [str(exc)]
            publish('checking', archivedReportBytes=status.get('archivedReportBytes',0)+freed, reportWarnings=warnings)
            if result['exitCode'] != 0 or worker.get('status') != 'arrived' or len(laps) != count:
                reason = stop_reason(status['live'], result.get('error') or 'No verified batch arrival.')
                require((not recovering or laps) and result['exitCode'] == 2 and len(laps) < count, reason)
                path = restart_path(deps[2], directory, pilot, args.expected_uid, worker)
                require(path in ('repeat','bridge','windmill'), reason)
                if path != 'repeat':
                    if hill:
                        # If the hill is still blocked after a recovery trip,
                        # leave Kaeya parked with the original failure reason.
                        require(not hill_retry, reason)
                        hill_retry = True
                    if args.retry_bridge and path == 'windmill':
                        # Even a persistent obstacle can clear. Space retries out.
                        if laps:
                            next_detour_batches = 1  # Successfully walked this time.
                        remaining_detour_batches = next_detour_batches
                        next_detour_batches = min(4, next_detour_batches * 2)
                    args.travel = travel = path
                # After a detour, require at least one complete gate circuit
                # before trying another. This also applies across GPU reloads.
                game, recovering = worker['game'], True
                publish('recovering', currentStreak=0, recoveries=status['recoveries']+1,
                        lastInterruptedLap=dict(batch=number, utc=utc(), reason=reason, recoveryPath=path))
                continue
            recovering = False
            retired(worker)
            game = worker['game']
            if args.rest_at_starfell and laps:
                hp = laps[-1]['finalHealth']
                rest = hp['max'] == 4015 and hp['current'] < .95 * hp['max']
                if rest:
                    require(stopped_cleanly(worker), 'Pilot did not settle before the planned rest.')

            if detour:
                args.travel = travel = 'hill'
            elif args.retry_bridge:
                # Change plans only here, with Kaeya back at the gate and the
                # pilot retired. The next batch still checks its start position.
                if travel == 'bridge':
                    next_detour_batches = 1
                elif travel == 'windmill' and remaining_detour_batches:
                    remaining_detour_batches -= 1
                    if not remaining_detour_batches:
                        args.travel = travel = 'bridge'
            elif args.travel in CYCLES:
                cycle = CYCLES[args.travel]
                travel = cycle[status['verifiedLaps'] % len(cycle)]
            # Keep the first batch for comparison and two most recent for diagnosis.
            if number > 3:
                try:
                    trim_empty_batch(output, number-2, launcher)
                except (OSError, ValueError, KeyError, RuntimeError) as error:
                    publish('checking', retentionWarning=str(error))
        publish('parked')
        return 0
    except Exception as exc:
        publish('stopped', currentStreak=0, streakBeforeStop=status['currentStreak'], error=str(exc))
        return 2


if __name__ == '__main__':
    raise SystemExit(play(parse_args()))
