"""Execute one supervised route using bounded BetterGI JSON missions; never replay a timed-out request."""
import argparse
import importlib.util
import json
import math
import os
import re
import time
import uuid
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
APP = Path(os.environ.get('BETTERGI_PILOT_APP_DIR', REPO / 'artifacts/release-r8/BetterGI-English-win-x64'))
ROOT = APP / 'User/JsScript/ActOnePilot'
MAX_DEADLINE_MS = 90_000  # Legacy route limit and default for both CLI modes.
MAX_CONTROLLER_DEADLINE_MS = 300_000
MAX_SEGMENTS = 3
EXPLORATION_OBJECTIVE = 'Explore for Adventure Rank'
CAMP_LANE = [(-1181.3418, 2194.7031), (-1186.1875, 2206.2676)]
# Each name resolves to an existing native teleport that verifies its own destination.
ROUTE_TELEPORT_STEPS = {'temple-of-the-lion': 'actTwoLionTeleport',
                        'mondstadt-gate': 'actTwoGateTeleport', 'mondstadt-city': 'actTwoCityTeleport',
                        'starfell-lake': 'actTwoStarfellTeleport'}
# Leave capture time before another stationary observation; retirement alone cannot grant input.
STATIONARY_OBSERVATION_RESERVE_SECONDS = 1.0
STATIONARY_OBSERVATION_LIMIT_SECONDS = 2.0
# Three passive recaptures can each take about 1.5s through the locked RDP launcher.
STATIONARY_SCAN_WINDOW_SECONDS = 4.5
PASSIVE_TERMINAL_SETTLEMENT_SECONDS = 1.0


class RouteError(RuntimeError):
    """The on-disk route protocol is missing or ambiguous; stop rather than retry."""


class ExpiredInputSource(RouteError):
    """A valid observation exceeded its input age limit before publication."""


class InventoryEntryUnavailable(RouteError):
    """The required inventory was not established before publishing input."""


def read(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def encounter_module():
    """Use the same sibling module as the route worker, including in a verified source snapshot."""
    spec = importlib.util.spec_from_file_location('_route_encounters', Path(__file__).with_name('encounter_evidence.py'))
    encounters = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(encounters)
    return encounters


ENCOUNTERS = encounter_module()


def load_command(app):
    """Load the command protocol with the pinned application directory."""
    script = Path(__file__).with_name('act-one-command.py')
    spec = importlib.util.spec_from_file_location('_route_guarded_command', script)
    command = importlib.util.module_from_spec(spec)
    command._VERIFIED_APP_DIRECTORY = str(app)
    exec(compile(script.read_bytes(), str(script), 'exec'), command.__dict__)
    return command


FILE_PROTOCOL = load_command(APP)


def atomic(path, value):
    pending = path.with_suffix('.pending.json')
    pending.write_text(json.dumps(value, separators=(',', ':')), encoding='utf-8')
    FILE_PROTOCOL.replace_pending(pending, path)


def ensure_no_outstanding_request(root):
    request_path = root / 'request.json'
    if not request_path.exists():
        return
    try:
        previous = read(request_path)
        receipt = read(root / 'receipt.json')
    except (OSError, json.JSONDecodeError) as exc:
        raise RouteError('An existing request has no verifiable terminal receipt; refusing to overwrite it.') from exc
    if not isinstance(previous, dict) or not isinstance(receipt, dict):
        raise RouteError('Existing request/receipt state is ambiguous; refusing to overwrite it.')
    if (not isinstance(previous.get('id'), str) or not previous['id']
            or not isinstance(previous.get('session'), str) or not previous['session']
            or receipt.get('id') != previous.get('id')
            or receipt.get('session') != previous.get('session')
            or receipt.get('mission') != previous.get('mission')
            or receipt.get('status') not in ('completed', 'failed', 'rejected', 'stopped')):
        raise RouteError('An existing request is still pending or lacks its matching terminal receipt; refusing to overwrite it.')

def validate_route(value):
    if not isinstance(value, dict) or not isinstance(value.get('objective'), str) or not value['objective'].strip() or len(value['objective']) > 200:
        raise RouteError('Route must contain a non-empty objective.')
    waypoints = value.get('waypoints')
    if not isinstance(waypoints, list) or not waypoints or len(waypoints) > 10:
        raise RouteError('Route must contain waypoints.')
    for point in waypoints:
        if (not isinstance(point, dict) or point.get('map') != 'Teyvat'
                or isinstance(point.get('x'), bool) or not isinstance(point.get('x'), (int, float)) or not math.isfinite(point.get('x'))
                or isinstance(point.get('y'), bool) or not isinstance(point.get('y'), (int, float)) or not math.isfinite(point.get('y'))):
            raise RouteError('Every waypoint must have numeric x/y and map Teyvat.')
        if set(point) != {'map', 'x', 'y'}:
            raise RouteError('Waypoint fields must be exactly map, x, and y.')
    if 'startNear' in value:
        start = value['startNear']
        if (not isinstance(start, dict) or set(start) != {'map', 'x', 'y', 'radius'}
                or start.get('map') != 'Teyvat'
                or any(type(start.get(k)) not in (int, float) or not math.isfinite(start[k])
                       for k in ('x', 'y', 'radius')) or start['radius'] <= 0):
            raise RouteError('startNear requires exactly map Teyvat, finite x/y and a positive finite radius.')
    if 'talkTo' in value and (not isinstance(value['talkTo'], str) or value['talkTo'] != value['talkTo'].strip()
            or re.fullmatch(r"[A-Za-z][A-Za-z '.-]{0,47}", value['talkTo']) is None):
        raise RouteError('talkTo requires the exact displayed NPC name.')
    if 'teleportTo' in value and (not isinstance(value['teleportTo'], str) or value['teleportTo'] not in ROUTE_TELEPORT_STEPS):
        raise RouteError('teleportTo must identify a supported native teleport destination.')
    if 'resumeGuildLine' in value:
        if (value['resumeGuildLine'] not in ('greeting','farewell') or value.get('talkTo') != 'Katheryne' or len(waypoints) != 1
                or 'resumeNamedDialogue' in value or value.get('teleportTo') or value['objective'] != EXPLORATION_OBJECTIVE):
            raise RouteError('Use guild dialogue resume for a single visit to Katheryne.')
    if 'resumeNamedDialogue' in value:
        if (value['resumeNamedDialogue'] is not True or not value.get('talkTo') or len(waypoints) != 1
                or value.get('teleportTo') or value['objective'] != EXPLORATION_OBJECTIVE):
            raise RouteError('Menu-only resume requires one named exploration destination without a teleport.')
        if 'startNear' in value and any(value['startNear'][k] != waypoints[0][k] for k in ('map', 'x', 'y')):
            raise RouteError('Menu-only startNear must be centered on the final waypoint.')
    return value['objective'], waypoints


def current_observation(root, session):
    try:
        observation = read(root / 'observation.json')
    except (FileNotFoundError, json.JSONDecodeError) as exc:
        raise RouteError('Current observation is unavailable or invalid.') from exc
    if (not isinstance(observation, dict) or observation.get('session') != session
            or isinstance(observation.get('frameId'), bool) or not isinstance(observation.get('frameId'), int)):
        raise RouteError('Current observation session/frame is invalid; inspect status before continuing.')
    return observation


def make_request(session, frame_id, objective, waypoints, deadline_ms):
    return {
        'session': session,
        'expectedFrameId': frame_id,
        'id': 'route-' + uuid.uuid4().hex,
        'createdAt': int(time.time() * 1000),
        'mission': 'navigation',
        'objective': objective,
        'waypoints': waypoints,
        'deadlineMs': deadline_ms,
    }


def wait_for_terminal(root, request, wait_seconds, *, monotonic=time.monotonic, sleep=time.sleep, poll_interval=0.2):
    end = monotonic() + wait_seconds
    while monotonic() < end:
        try:
            receipt = read(root / 'receipt.json')
        except (FileNotFoundError, PermissionError, json.JSONDecodeError):
            receipt = None
        if isinstance(receipt, dict) and receipt.get('id') == request['id']:
            if receipt.get('session') != request['session'] or receipt.get('mission') != 'navigation':
                raise RouteError('Matching receipt has the wrong session or mission; route stopped.')
            if receipt.get('status') in ('started', 'running'):
                pass
            elif receipt.get('status') not in ('completed', 'failed', 'rejected', 'stopped'):
                raise RouteError('Matching receipt has an unknown terminal status; route stopped.')
            else:
                details = receipt.get('details')
                result = details.get('result') if isinstance(details, dict) else None
                if (not isinstance(result, dict) or isinstance(receipt.get('frameId'), bool)
                        or not isinstance(receipt.get('frameId'), int)):
                    raise RouteError('Terminal receipt lacks a navigation result/frame; route stopped.')
                latest = current_observation(root, request['session'])
                if latest['frameId'] != receipt['frameId']:
                    raise RouteError('Terminal receipt is stale relative to the current observation; route stopped.')
                return receipt
        sleep(poll_interval)
    return None


def run_route(root, route, session, *, max_segments=MAX_SEGMENTS, deadline_ms=MAX_DEADLINE_MS,
              monotonic=time.monotonic, sleep=time.sleep, emit=print):
    if not isinstance(session, str) or not session:
        raise RouteError('Session is required.')
    if isinstance(max_segments, bool) or not isinstance(max_segments, int) or not 1 <= max_segments <= MAX_SEGMENTS:
        raise RouteError(f'max-segments must be from 1 to {MAX_SEGMENTS}.')
    if isinstance(deadline_ms, bool) or not isinstance(deadline_ms, int) or not 1000 <= deadline_ms <= MAX_DEADLINE_MS:
        raise RouteError(f'deadline-ms must be from 1000 to {MAX_DEADLINE_MS}.')
    objective, original_waypoints = validate_route(route)
    if 'talkTo' in route:
        raise RouteError('Named NPC arrival requires controller mode.')
    if 'startNear' in route or 'teleportTo' in route:
        raise RouteError('startNear and teleportTo require controller mode and a fresh account-bound world measurement.')
    next_index = 0
    for segment_number in range(1, max_segments + 1):
        ensure_no_outstanding_request(root)
        observation = current_observation(root, session)
        remaining = original_waypoints[next_index:]
        if not remaining:
            emit(json.dumps({'status': 'arrived', 'nextWaypointIndex': next_index, 'segments': segment_number - 1}))
            return 'arrived'
        request = make_request(session, observation['frameId'], objective, remaining, deadline_ms)
        atomic(root / 'request.json', request)
        emit(json.dumps({'submitted': request['id'], 'session': session, 'segment': segment_number,
                         'waypointStart': next_index, 'waypointCount': len(remaining)}))
        receipt = wait_for_terminal(root, request, deadline_ms / 1000 + 15, monotonic=monotonic, sleep=sleep)
        if receipt is None:
            emit(json.dumps({'pending': request['id'], 'session': session, 'receiptPath': str(root / 'receipt.json'),
                             'instruction': 'Wait for this receipt and inspect the current observation. Do not replay this segment.'}))
            return 'pending'
        result = receipt['details']['result']
        if receipt['status'] == 'completed' and result.get('status') == 'arrived':
            if result.get('nextWaypointIndex') != len(remaining):
                emit(json.dumps({'stopped': request['id'], 'reason': 'arrival waypoint checkpoint is inconsistent'}))
                return 'stopped'
            emit(json.dumps({'status': 'arrived', 'receipt': receipt['id'], 'nextWaypointIndex': len(original_waypoints)}))
            return 'arrived'
        if (receipt['status'] == 'failed' and result.get('status') == 'stopped'
                and result.get('reason') == 'Navigation deadline reached'):
            checkpoint = result.get('nextWaypointIndex')
            if (isinstance(checkpoint, bool) or not isinstance(checkpoint, int)
                    or checkpoint < 0 or checkpoint >= len(remaining)):
                emit(json.dumps({'stopped': request['id'], 'reason': 'deadline checkpoint is invalid'}))
                return 'stopped'
            next_index += checkpoint
            emit(json.dumps({'resumeAtWaypoint': next_index, 'receipt': receipt['id']}))
            continue
        emit(json.dumps({'stopped': request['id'], 'stopReason': result.get('reason'),
                         'reason': 'Only a terminal navigation deadline may resume; inspect this result.'}))
        return 'stopped'
    emit(json.dumps({'stopped': True, 'reason': 'maximum route segments reached', 'nextWaypointIndex': next_index,
                     'instruction': 'Inspect the latest receipt and observation before approving another route segment.'}))
    return 'stopped'


class GuardedPilot:
    """Dispatch serial missions through the existing authenticated pilot protocol.

    This client never starts a pilot, logs into the game, loads a model, or takes
    over an unresolved request. A pending request leaves the exclusive lock held.
    """

    def __init__(self, app, session, process_id, windows_session_id, stop_paths=(), *, continuous=False):
        """Pin the already-running native lifetime before acquiring a local lease."""
        self.continuous = continuous
        self.inspector = None
        self.command = load_command(app)
        self.root = Path(app).resolve() / 'User/JsScript/ActOnePilot'
        self.session, self.pid, self.wts = session, process_id, windows_session_id
        self.stop_paths = tuple(Path(p) for p in stop_paths)
        self.pending = None
        self.nonce = None
        self.cancelled = False
        self.owner_status = self._owner()
        self.lock = self.root / '.route-controller.lock'
        self.lock_bytes = json.dumps(dict(session=session, processId=process_id,
            windowsSessionId=windows_session_id, controllerId=uuid.uuid4().hex)).encode()
        with self.lock.open('xb') as stream:
            stream.write(self.lock_bytes)

    def _owner(self, frame=None, *, idle=False):
        """Always use the PID/session/SID-verified native pipe, including elevated children."""
        status = self.command.query_verified_service_status(self.pid, self.wts)
        now = int(time.time() * 1000)
        stamp = status.get('heartbeatAtUnixMs') if isinstance(status, dict) else None
        if (not isinstance(status, dict) or status.get('processId') != self.pid
                or status.get('windowsSessionId') != self.wts
                or status.get('instanceType') != 'ChildSession' or status.get('remoteDesktop') is not True
                or status.get('scriptSession') != self.session or status.get('serviceOwnsPilot') is not True
                or status.get('heartbeatFresh') is not True or type(stamp) is not int
                or not 0 <= now - stamp <= 5000
                or Path(status.get('appDirectory', '')).resolve() != self.root.parents[2]):
            raise RouteError('Authenticated pilot owner changed or is unavailable.')
        nonce = status.get('instanceNonce')
        if not isinstance(nonce, str) or re.fullmatch('[a-f0-9]{32}', nonce) is None:
            raise RouteError('Native pilot lifetime nonce is unavailable.')
        if self.nonce is not None and nonce != self.nonce:
            raise RouteError('Native pilot lifetime changed.')
        self.nonce = nonce
        if idle and (status.get('scriptState') != 'idle' or status.get('pilotState') != 'idle'
                or status.get('activeRequestId') not in (None, '') or status.get('frameId') != frame):
            raise RouteError('The exact pilot is not idle at the selected frame.')
        return status

    def stopped(self):
        """Observe caller STOP files and the existing session-specific pilot cancel."""
        if any(path.exists() for path in self.stop_paths):
            return True
        path = self.root / 'stop.json'
        return path.exists() and read(path).get('session') == self.session

    def archived_frame(self, frame):
        """Read the native capture at its original session and frame path."""
        return read(self.command.observation_path(self.root, self.session, frame))

    def current(self):
        """Read the latest source and join its immutable session/frame document."""
        value = current_observation(self.root, self.session)
        immutable = read(self.command.observation_path(self.root, self.session, value['frameId']))
        if value != immutable:
            raise RouteError('Latest source differs from its immutable frame.')
        return value

    def _admit(self, source, *, passive=False):
        """Recheck owner, source, existing request and STOP immediately before publication."""
        if self.stopped():
            raise RouteError('Operator STOP prevents a new mission.')
        if self.current() != source:
            raise RouteError('Source changed before mission publication.')
        heartbeat = self.command.require_live_controller(self.root, self.session, source['frameId'], self.wts)
        if heartbeat['processId'] != self.pid:
            raise RouteError('Pilot heartbeat belongs to another process.')
        self._owner(source['frameId'], idle=True)
        if not passive:
            require_fresh_source(source, self.session, int(time.time() * 1000))
        return heartbeat

    def maintain_while_parked(self):
        """Check capacity before retiring. No input follows until the next leg's observation."""
        image = self.current()
        if self.stopped() or not self.inventory_ready(image):
            return None
        heartbeat = self._admit(image, passive=True)
        return self.command.maintain_receipts_for_controller(self.root, heartbeat, short_pause=self.continuous)

    def supports_field_combat_world_entry(self, source):
        """Check the capability on the live, idle pilot that owns this exact frame."""
        heartbeat = self.command.require_live_controller(self.root, self.session, source['frameId'], self.wts)
        if heartbeat['processId'] != self.pid:
            raise RouteError('Field-combat capability belongs to another process.')
        return heartbeat.get('fieldCombatWorldEntry') is True

    def supports_fighting_on_contact(self, source):
        """Only the idle pilot on this exact input frame may take a fight into a walk."""
        heartbeat = self.command.require_live_controller(self.root, self.session, source['frameId'], self.wts)
        if heartbeat['processId'] != self.pid:
            raise RouteError('Combat-on-contact capability belongs to another process.')
        return heartbeat.get('fightOnContact') is True and heartbeat.get('fieldCombatWorldEntry') is True

    def supports_continuous_navigation(self, source, *, guild=False):
        """Capability is tied to the idle pilot owning the exact current observation."""
        heartbeat = self.command.require_live_controller(self.root, self.session, source['frameId'], self.wts)
        if heartbeat['processId'] != self.pid:
            raise RouteError('Continuous navigation capability belongs to another process.')
        return (heartbeat.get('continuousGroundNavigation') is True
                and (not guild or heartbeat.get('continuousGuildVisit') is True))

    def _cancel_owned(self):
        """Cancel only this exact published request; an unknown/foreign request is never stopped."""
        if self.cancelled or self.pending is None:
            return
        self._owner()
        if read(self.root / 'request.json') != self.pending:
            raise RouteError('Cannot cancel a substituted or foreign request.')
        heartbeat = self.command.require_live_controller(self.root, self.session, None, self.wts,
            allow_active=True, allow_faulted=True)
        if heartbeat['processId'] != self.pid:
            raise RouteError('Cannot cancel another pilot process.')
        self.command.atomic(self.root / 'stop.json', dict(session=self.session, createdAt=int(time.time() * 1000)))
        self.cancelled = True

    def quest_navigation_from_inventory(self, objective, points):
        """Ask the installed native mission which screen its quest-navigation wrapper requires."""
        program = ("const m=require(process.argv[1]), route=JSON.parse(process.argv[2]);"
                   "process.exit(m.guildNavigationFromInventory(route)?0:2)")
        result = self.command.subprocess.run(['node', '-e', program, str(self.root / 'mission.js'),
            json.dumps(dict(objective=objective, waypoints=points))], capture_output=True, text=True, timeout=5)
        if result.returncode not in (0, 2):
            raise RouteError('Could not determine the installed native quest navigation entry screen.')
        return result.returncode == 0

    def inventory_ready(self, source, *, at_ms=None):
        """Reuse the installed, input-free inventory predicate before native navigation."""
        now = int(time.time()*1000) if at_ms is None else at_ms
        stamp = source.get('timestamp')
        if type(stamp) not in (int,float) or not 0 <= now-stamp <= 1000:
            return False
        h = source.get('hud') or {}
        if 'inventoryCheck' in h and at_ms is None:
            # This is advice from this capture. BetterGI checks a fresh image
            # again at input time. Re-run the predicate for historical audits.
            return inventory_capture(source, self.session, now)
        document = json.dumps(source)
        cached = getattr(self,'inventory_gate_cache',None)
        if cached and cached[0] == document:
            return cached[1]
        check = self.command.subprocess.run(['node', '-e',
            "const g=require(process.argv[1]),o=JSON.parse(process.argv[2]);process.exit(g.worldInventoryClosePermission(o,Number(process.argv[3]),process.argv[4])?0:2);",
            str(self.root / 'world-inventory.js'), document, str(now), self.session],
            capture_output=True, text=True, encoding='utf-8', timeout=5)
        allowed = check.returncode == 0
        if check.returncode in (0,2):
            self.inventory_gate_cache = (document,allowed)
        return allowed

    def exploration_continuation(self, progress_path, expected_uid, now_ms):
        """Join one completed route to its still-current slot and original pause evidence.

        The old field is historical evidence evaluated at its actual B event,
        not a fresh observation. Native navigation still measures after opening.
        Missing or inconsistent evidence merely selects the ordinary bootstrap.
        """
        try:
            retained = []

            def saved(path):
                """Retain exact bytes through the one passive observation."""
                raw = path.read_bytes()
                retained.append((path, raw))
                return json.loads(raw.decode('utf-8-sig'))

            progress = saved(Path(progress_path))
            route = progress['route']
            objective, points = validate_route(route)
            if (progress.get('kind') != 'supervised-route-controller-v1' or progress.get('version') != 1
                    or progress.get('status') != 'arrived' or progress.get('pending') is not None
                    or progress.get('session') != self.session or progress.get('expectedUid') != expected_uid
                    or objective != EXPLORATION_OBJECTIVE or type(progress.get('nextWaypointIndex')) is not int
                    or progress['nextWaypointIndex'] != len(points)):
                return None
            record = progress['records'][-1]
            request, receipt, terminal = record['request'], record['receipt'], record['observation']
            slot = (self.root / 'request.json').read_bytes()
            if json.loads(slot.decode('utf-8-sig')) != request:
                return None
            if (request.get('session') != self.session or request.get('mission') != 'navigation'
                    or request.get('objective') != objective or request.get('requireMeasuredGround') is not True
                    or not isinstance(request.get('waypoints'), list) or not request['waypoints']
                    or request['waypoints'] != points[-len(request['waypoints']):]
                    or receipt.get('status') != 'completed'):
                return None
            if saved(self.command.request_receipt_path(self.root, self.session, request['id'])) != receipt:
                return None
            if saved(self.command.observation_path(self.root, self.session, receipt['frameId'])) != terminal:
                return None
            self.command.validate_terminal_receipt(request, receipt, terminal)
            result = receipt['details']['result']
            proof = result['pauseProof']
            if (result.get('status') != 'arrived' or result.get('localHandoff') is True
                    or type(result.get('nextWaypointIndex')) is not int
                    or result['nextWaypointIndex'] != len(request['waypoints'])
                    or result.get('pauseVerified') is not True or proof.get('verified') is not True
                    or proof.get('kind') != 'inventory' or proof.get('session') != self.session
                    or any(type(proof.get(k)) is not int for k in ('sourceFrameId', 'pauseFrameId', 'timestamp'))
                    or not request['expectedFrameId'] < proof['sourceFrameId'] < proof['pauseFrameId'] <= terminal['frameId']):
                return None
            field = saved(self.command.observation_path(self.root, self.session, proof['sourceFrameId']))
            paused = saved(self.command.observation_path(self.root, self.session, proof['pauseFrameId']))
            if (field.get('frameId') != proof['sourceFrameId'] or paused.get('frameId') != proof['pauseFrameId']
                    or field.get('session') != self.session or paused.get('session') != self.session):
                return None
            events = receipt['details']['inputEvents']
            keys = [e for e in events if e.get('type') == 'pauseProtectionKey']
            if len(keys) != 1:
                return None
            key = keys[0]
            input_keys = [e for e in events if e.get('type') in ('key', 'rotate', 'click', 'mouse')]
            if (not input_keys or input_keys[-1].get('type') != 'key'
                    or input_keys[-1].get('key') != 'VK_B' or input_keys[-1].get('durationMs') != 60
                    or input_keys[-1].get('frameId') != field['frameId']
                    or input_keys[-1].get('finishedAt') != key.get('finishedAt')
                    or type(input_keys[-1].get('startedAt')) is not int
                    or not key['startedAt'] <= input_keys[-1]['startedAt'] <= key['finishedAt']
                    or not any(e.get('type') == 'pauseProtectionVerified' and e.get('kind') == 'inventory'
                               and e.get('frameId') == proof['pauseFrameId'] for e in events)):
                return None
            if (key.get('key') != 'VK_B' or key.get('durationMs') != 60
                    or key.get('frameId') != field['frameId']
                    or any(type(key.get(k)) is not int for k in ('startedAt', 'finishedAt'))
                    or not field['timestamp'] <= key['startedAt'] <= key['finishedAt'] <= paused['timestamp']
                    or proof['timestamp'] != paused['timestamp']
                    or not paused['timestamp'] <= terminal['timestamp'] <= receipt['timestamp']
                    or not 0 <= now_ms - field['timestamp'] <= 600000
                    or field.get('fastSample') or field.get('mapPositionInherited')):
                return None
            require_fresh_source(field, self.session, key['startedAt'])
            if route_phase(field, expected_uid, [EXPLORATION_OBJECTIVE], allow_dialogue=False,
                           journal_resume=False, now_ms=key['startedAt']) != ('navigation', EXPLORATION_OBJECTIVE):
                return None
            # Recheck the original protected frames at their recorded times; only
            # the subsequent passive observation may authorize a new request.
            for observation in (paused, terminal):
                if (not source_account_matches(observation, expected_uid)
                        or not self.inventory_ready(observation, at_ms=observation['timestamp'])):
                    return None
            if (not isinstance(proof.get('evidence'), list) or not proof['evidence']
                    or any(row not in paused['ocr'] for row in proof['evidence'])
                    or self.current() != terminal or (self.root / 'request.json').read_bytes() != slot):
                return None
            self._owner(terminal['frameId'], idle=True)
            return dict(requestId=request['id'], sourceFrameId=field['frameId'],
                        pauseFrameId=paused['frameId'], terminalFrameId=terminal['frameId'],
                        requestBytes=slot, retained=retained)
        except (OSError, ValueError, RuntimeError, KeyError, IndexError, TypeError, AttributeError):
            return None

    def continuation_unchanged(self, witness):
        """Refuse reuse if any predecessor evidence changed during the passive refresh."""
        try:
            return all(path.read_bytes() == raw for path, raw in witness['retained'])
        except OSError:
            return False

    def validate_route(self, route, deadline_ms):
        """Keep the existing command's finite route admission before any pause or request."""
        self.command.validate_navigation_plan(route, min(45000, deadline_ms))

    def _start_inspector(self):
        """Load the same native inspector only after receiving this walk's witness on stdin."""
        check = """
            const [plan, world] = JSON.parse(require('fs').readFileSync(0, 'utf8'));
            const guard = require(process.argv[1]);
            const reason = guard.inspect(world, plan.route, plan.createdAt, plan.session);
            if (reason) {
                console.error(reason);
                process.exitCode = 2;
            } else {
                process.stdout.write(plan.requestId);
            }
        """
        proc = self.command.subprocess
        return proc.Popen(['node', '-e', check, str(self.root/'navigation-safety.js')],
            stdin=proc.PIPE, stdout=proc.PIPE, stderr=proc.PIPE, encoding='utf-8',
            creationflags=getattr(proc, 'CREATE_NO_WINDOW', 0))

    def _inspect_once(self, safety, witness):
        """One child per preflight. An unused child exits on EOF if its launcher dies."""
        child = self.inspector or self._start_inspector()
        self.inspector = None
        with child:
            try:
                acknowledgement, error = child.communicate(json.dumps([safety, witness]), timeout=5)
                if child.returncode or acknowledgement != safety['requestId']:
                    raise RouteError(error.strip() or 'Native exploration safety preflight refused.')
            finally:
                if child.poll() is None:
                    child.kill()
                    child.communicate()

    def _prepare_exploration(self, request):
        """Use the existing native safety inspector and exact request-bound sidecar."""
        witness = None
        frames = ([request['expectedFrameId']] if request.get('groundHandoff') else
                  range(request['expectedFrameId'] - 1, max(0, request['expectedFrameId'] - 150), -1))
        for frame in frames:
            path = self.command.observation_path(self.root, self.session, frame)
            if path.exists():
                value = read(path)
                if value.get('hud', {}).get('world') and value.get('map'):
                    witness = value
                    break
        if witness is None:
            raise RouteError('Recent grounded exploration witness is unavailable.')
        safety = dict(reviewed=True, requestId=request['id'], session=self.session,
            frameId=request['expectedFrameId'], createdAt=request['createdAt'],
            witnessFrameId=witness['frameId'],
            route=dict(objective=request['objective'], waypoints=request['waypoints']))
        self._inspect_once(safety, witness)
        self.command.atomic(self.root / 'navigation-safety-request.json', safety)

    def deadline_resume(self, route, start, receipt, request):
        """Validate an inventory-paused checkpoint with the existing command helper."""
        progress = dict(session=self.session, requestId=request['id'], startIndex=start,
                        routeHash=self.command.navigation_route_hash(route))
        return self.command.resume_navigation_route(route, progress, receipt, request, self.session)

    def execute(self, mission, source, fields, deadline, save_pending, *, expected_previous=None):
        """Publish once, retain the original ID, and wait for its exact terminal receipt."""
        if self.pending is not None:
            raise RouteError('A prior request is unresolved; it cannot be replayed.')
        if mission not in ('observe', 'navigation', 'combat', 'dialogue', 'keyPress', 'questStep'):
            raise RouteError('Unsupported route-controller mission.')
        expected_fields = {'observe': set(), 'dialogue': set(), 'keyPress': {'key'},
                           'combat': {'objective', 'deadlineMs'},
                           'navigation': {'objective', 'waypoints', 'deadlineMs'}, 'questStep': {'step'}}
        if mission == 'questStep' and fields.get('step') == 'actTwoFieldCombat' and 'deadlineMs' in fields:
            if type(fields['deadlineMs']) is not int or not 6000 <= fields['deadlineMs'] <= 35000:
                raise RouteError('Invalid field combat deadline.')
            expected_fields['questStep'].add('deadlineMs')
        if mission == 'questStep' and fields.get('step') == 'actTwoFaceFieldEnemy':
            if fields.get('expectedUid') != '693306810' or not field_entry_arrow(source, self.session, fields['expectedUid'], int(time.time()*1000)):
                raise RouteError('First-contact search requires a fresh measured hostile arrow on healthy ground.')
            expected_fields['questStep'].add('expectedUid')
        if mission == 'questStep' and fields.get('step') == 'actTwoFaceRemainingEnemy':
            if (re.fullmatch(r'mission-[0-9a-f]{32}', str(fields.get('combatRequestId'))) is None
                    or type(fields.get('rewardFrameId')) is not int
                    or not 0 < fields['rewardFrameId'] < source['frameId']):
                raise RouteError('Invalid combat reward identity.')
            expected_fields['questStep'].update(('combatRequestId', 'rewardFrameId'))
        if mission == 'questStep' and fields.get('step') == 'actTwoFieldCombat' and 'entryScene' in fields:
            if (fields['entryScene'] != 'world' or 'deadlineMs' not in fields
                    or not isinstance(fields.get('expectedUid'), str) or not re.fullmatch(r'[0-9]{9,10}', fields['expectedUid'])):
                raise RouteError('Invalid direct field combat entry.')
            expected_fields['questStep'].update(('entryScene', 'expectedUid'))
        relook = mission == 'questStep' and fields.get('step') == 'namedWaypointRelook'
        grid_relook = mission == 'questStep' and fields.get('step') == 'explorationWaypointRelook'
        if grid_relook:
            if (fields.get('objective') != EXPLORATION_OBJECTIVE or type(fields.get('deadlineMs')) is not int
                    or not 1000 <= fields['deadlineMs'] <= 5000 or not isinstance(fields.get('expectedUid'), str)
                    or not re.fullmatch(r'[0-9]{9,10}', fields['expectedUid'])):
                raise RouteError('A measured exploration waypoint and expected account are required.')
            expected_fields[mission].update(('objective', 'expectedUid', 'deadlineMs'))
            if 'lowerReturnView' in fields:
                if fields['lowerReturnView'] is not True:
                    raise RouteError('Invalid return camera option.')
                expected_fields[mission].add('lowerReturnView')
        if relook or grid_relook:
            points = fields.get('waypoints')
            if (not isinstance(points, list) or len(points) != 1 or not isinstance(points[0], dict)
                    or set(points[0]) != {'map','x','y'} or points[0]['map'] != 'Teyvat'
                    or any(type(points[0][k]) not in (int, float) or not math.isfinite(points[0][k]) for k in ('x','y'))):
                raise RouteError('One exact named relook waypoint is required.')
            expected_fields[mission].add('waypoints')
        if mission == 'dialogue' and 'resumeGuildLine' in fields:
            if fields['resumeGuildLine'] not in ('greeting','farewell') or fields.get('talkTo') != 'Katheryne' or 'resumeMenuOnly' in fields:
                raise RouteError('Guild line resume requires an explicit conversation with Katheryne.')
            expected_fields['dialogue'].add('resumeGuildLine')
        if mission == 'dialogue' and 'resumeMenuOnly' in fields:
            if fields['resumeMenuOnly'] is not True or 'talkTo' not in fields:
                raise RouteError('Menu-only resume needs an explicit named dialogue.')
            expected_fields['dialogue'].add('resumeMenuOnly')
        if relook or mission in ('dialogue', 'navigation') and 'talkTo' in fields:
            expected_fields[mission].update(('talkTo', 'expectedUid'))
            if not relook:
                expected_fields[mission].add('deadlineMs')
            if (not isinstance(fields.get('talkTo'), str) or fields['talkTo'] != fields['talkTo'].strip()
                    or re.fullmatch(r"[A-Za-z][A-Za-z '.-]{0,47}", fields['talkTo']) is None
                    or not isinstance(fields.get('expectedUid'), str)
                    or re.fullmatch(r'[0-9]{9,10}', fields['expectedUid']) is None
                    or mission == 'dialogue' and (type(fields.get('deadlineMs')) is not int or not 1000 <= fields['deadlineMs'] <= 60000)):
                raise RouteError('Invalid named NPC request.')
        if mission == 'navigation' and fields.get('objective') == EXPLORATION_OBJECTIVE:
            expected_fields['navigation'].add('requireMeasuredGround')
            if 'groundHandoff' in fields:
                if (fields['groundHandoff'] not in ('world','park')
                        or 'talkTo' in fields and (fields['talkTo'] != 'Katheryne' or fields['groundHandoff'] != 'world')
                        or not continuous_ground_ready(source,self.session,fields.get('expectedUid'),int(time.time()*1000))
                        or not self.supports_continuous_navigation(source, guild='talkTo' in fields)):
                    raise RouteError('Continuous navigation requires a supported same-account measured field.')
                expected_fields['navigation'].update(('groundHandoff','expectedUid'))
            if 'fightOnContact' in fields:
                if (fields['fightOnContact'] is not True or fields.get('groundHandoff') not in ('world', 'park')
                        or 'talkTo' in fields or not ENCOUNTERS.tower_destination(fields.get('waypoints'))
                        or not self.supports_fighting_on_contact(source)):
                    raise RouteError('Combat on contact requires a supported walk to the watchtower.')
                expected_fields['navigation'].add('fightOnContact')
            if fields.get('requireMeasuredGround', True) is not True:
                raise RouteError('Exploration requires a measured ground scan.')
            fields = dict(fields, requireMeasuredGround=True)
        if set(fields) != expected_fields[mission]:
            raise RouteError('Unexpected route-controller mission fields.')
        if mission == 'keyPress' and fields != {'key': 'VK_ESCAPE'}:
            raise RouteError('Only the fixed Journal-close operation is available.')
        if mission == 'questStep':
            step = fields['step']
            if step in ROUTE_TELEPORT_STEPS.values():
                if not regional_map_ready(source):
                    raise RouteError('Native map teleport requires an open regional map.')
            elif step == 'actTwoMapClose':
                if not start_regional_map(source):
                    raise RouteError('Start-map close requires a recognized open regional map.')
            elif step == 'actTwoFieldCombat' and fields.get('entryScene') == 'world':
                phase, _ = route_phase(source, fields['expectedUid'], [EXPLORATION_OBJECTIVE], allow_dialogue=False,
                                       journal_resume=False, allow_field_combat=True)
                if phase != 'fieldCombat':
                    raise RouteError('Direct field combat requires a fresh measured world encounter.')
            elif step in ('worldInventoryClose', 'actTwoNativeCombat', 'actTwoFieldCombat', 'actTwoWorldMap',
                          'actTwoStarfellInventoryTeleport'):
                if not self.inventory_ready(source):
                    raise InventoryEntryUnavailable('A recognized inventory is required for this native step.')
            elif step in ('actTwoFaceFieldEnemy', 'actTwoFaceRemainingEnemy'):
                if field_direction_side(source) is None:
                    raise RouteError('A measured single hostile direction arrow is required.')
            elif grid_relook:
                scene = (source, self.session, fields['expectedUid'], fields['waypoints'][0], int(time.time()*1000))
                ready = (clear_route_departure(*scene, interrupted_return=True) if fields.get('lowerReturnView')
                         else grid_relook_ready(*scene))
                if not ready:
                    raise RouteError('The exploration waypoint camera source is no longer eligible.')
            elif relook:
                if not named_relook_ready(source, self.session, fields['expectedUid'], fields['waypoints'][0], int(time.time()*1000)):
                    raise RouteError('A fresh ambiguous ground scan and a different waypoint bearing are required.')
            elif step == 'cityStairRelease':
                if not city_stair_climb(source, self.session, '693306810'):
                    raise RouteError('The original account and the witnessed city stair climb are required.')
            elif step != 'worldInventory':
                raise RouteError('Unsupported exploration inventory operation.')
        if mission == 'navigation':
            self.command.validate_navigation_plan(fields, fields['deadlineMs'])
        heartbeat = self._admit(source, passive=mission == 'observe')
        maintenance = self.command.maintain_receipts_for_controller(
            self.root, heartbeat, defer_for_input=mission != 'observe', short_pause=self.continuous)
        if maintenance.get('status') == 'archived' and mission != 'observe':
            raise RouteError('Receipt maintenance requires a new passive observation.')
        # The request slot must already have a matching terminal receipt. Never
        # overwrite a prepared/unacknowledged command from any caller.
        request_path = self.root / 'request.json'
        previous = request_path.read_bytes() if request_path.exists() else None
        if previous is not None:
            prior = json.loads(previous.decode('utf-8-sig'))
            prior_receipt = read(self.command.request_receipt_path(self.root, prior.get('session'), prior.get('id')))
            prior_source = read(self.command.observation_path(self.root, prior['session'], prior_receipt.get('frameId')))
            self.command.validate_terminal_receipt(prior, prior_receipt, prior_source)
        request = dict(id='mission-' + uuid.uuid4().hex, session=self.session,
            expectedFrameId=source['frameId'], createdAt=int(time.time() * 1000), mission=mission, **fields)
        if mission == 'navigation' and fields['objective'] == EXPLORATION_OBJECTIVE:
            if not fields.get('groundHandoff') and not self.inventory_ready(source):
                raise RouteError('Exploration requires the existing native inventory entry.')
            self._prepare_exploration(request)

        def before_replace():
            """Keep the selected source and prior slot exact through atomic publication."""
            if time.monotonic() >= deadline:
                raise RouteError('Original controller deadline expired before publication.')
            current = request_path.read_bytes() if request_path.exists() else None
            if current != previous:
                raise RouteError('Another request appeared before publication.')
            self._admit(source, passive=mission == 'observe')
            if time.monotonic() >= deadline:
                raise RouteError('Original controller deadline expired during admission.')

        save_pending(request)
        # Retain uncertainty even if a filesystem error follows the actual rename.
        self.pending = request
        try:
            self.command.atomic(request_path, request, before_replace=before_replace)
        except ExpiredInputSource:
            # The pre-rename guard can expire after writing the staging file. Only a matching
            # unrenamed file, intact predecessor and absent native receipt establish nonpublication.
            staged = request_path.with_suffix('.pending.json')
            slot = request_path.read_bytes() if request_path.exists() else None
            if (slot == previous and staged.is_file() and read(staged) == request
                    and not self.command.request_receipt_path(self.root,self.session,request['id']).exists()):
                staged.unlink()
                self.pending = None
                save_pending(None)
            raise
        # Overlap Node startup with this passive capture. If the speculative
        # start fails, settle the capture normally. Walking still requires a
        # successful preflight, including when Node starts synchronously.
        if mission == 'observe' and self.continuous and self.inspector is None:
            try:
                self.inspector = self._start_inspector()
            except OSError:
                pass

        # A passive request already published can outlast the scan window. Share one
        # bounded interval between reading its terminal receipt and verifying the idle owner.
        receipt_deadline = deadline + (PASSIVE_TERMINAL_SETTLEMENT_SECONDS if mission == 'observe' else 0)
        while time.monotonic() < receipt_deadline:
            if self.stopped():
                self._cancel_owned()
            path = self.command.request_receipt_path(self.root, self.session, request['id'])
            try:
                receipt = read(path)
            except (FileNotFoundError, PermissionError, json.JSONDecodeError):
                receipt = None
            if receipt is not None:
                if (not isinstance(receipt, dict) or receipt.get('id') != request['id']
                        or receipt.get('session') != self.session or receipt.get('mission') != mission):
                    raise RouteError('Request-specific receipt identity differs.')
                if receipt.get('status') not in ('started', 'running'):
                    try:
                        observed = read(self.command.observation_path(self.root, self.session, receipt.get('frameId')))
                    except PermissionError:
                        # Windows may still hold the capture during publication. Keep this request and deadline.
                        time.sleep(.1)
                        continue
                    frame = self.command.validate_terminal_receipt(request, receipt, observed)
                    # Settlement does not extend a scan's freshness or any input deadline.
                    now = time.monotonic()
                    settlement_seconds = max(0, min(5, deadline - now))
                    if mission == 'observe':
                        grace = min(PASSIVE_TERMINAL_SETTLEMENT_SECONDS, receipt_deadline - now)
                        settlement_seconds = max(settlement_seconds, grace)
                    settled = self.command.wait_for_controller_quiescence(self.root, self.session, self.pid,
                        self.wts, frame, timeout_seconds=settlement_seconds,
                        stable_seconds=0.05 if mission == 'observe' else 0.4)
                    if not settled['controllerQuiescent']:
                        raise RouteError('Terminal request has no settled controller proof.')
                    self._owner()
                    if read(request_path) != request:
                        raise RouteError('Published request changed before retirement.')
                    self.command.validate_latest_observation(self.current(), self.session, frame)
                    self.pending = None
                    outcome = dict(request=request, receipt=receipt, observation=observed, cancelled=self.cancelled)
                    if expected_previous is not None:
                        outcome['predecessorMatched'] = previous == expected_previous
                    return outcome
            time.sleep(min(.1, max(0, receipt_deadline - time.monotonic())))
        self._cancel_owned()
        raise RouteError('Original deadline expired; terminal outcome is unresolved, do not replay.')

    def close(self):
        """Release only our known-retired lease; unresolved ownership stays visibly reserved."""
        if self.inspector is not None:
            with self.inspector as child:
                self.inspector = None
                child.kill()
                child.communicate()
        if self.pending is None and self.lock.read_bytes() == self.lock_bytes:
            self.lock.unlink()


def inventory_capture(source, session, now, max_age_ms=1000):
    """Match BetterGI's inventory reading to the source frame, including its capture time."""
    h, stamp = source['hud'], source['timestamp']
    check, capture = h.get('inventoryCheck'), h.get('captureStamp')
    return (isinstance(check, dict) and isinstance(capture, dict)
            and type(check.get('version')) is int and check['version'] == 1
            and check.get('canClose') is True and h.get('world') is False and source.get('map') is None
            and capture.get('source') == 'game-capture-start'
            and check.get('session') == capture.get('session') == source.get('session') == session
            and type(check.get('frameId')) is int and check['frameId'] == capture.get('frameId') == source.get('frameId')
            and type(check.get('capturedAt')) is int and check['capturedAt'] == capture.get('capturedAt')
            and check['capturedAt'] <= stamp <= now and now-check['capturedAt'] <= max_age_ms)


def require_fresh_source(source, session, now_ms):
    """Use the normal pilot's original 1000 ms publication clock, never a refreshed timestamp."""
    stamp = source.get('timestamp')
    if source.get('session') == session and type(stamp) in (int,float) and math.isfinite(stamp) and now_ms-stamp > 1000:
        raise ExpiredInputSource('Fresh same-session native source is required.')
    if (source.get('session') != session or type(source.get('frameId')) is not int or source['frameId'] < 1
            or type(stamp) not in (int, float) or not math.isfinite(stamp) or not 0 <= now_ms - stamp <= 1000
            or not isinstance(source.get('hud'), dict) or not isinstance(source.get('ocr'), list)):
        raise RouteError('Fresh same-session native source is required.')


def source_account_matches(source, expected_uid):
    """Accept one physical account read, including a full-screen/cropped pair in older observations."""
    matches = []
    for row in source['ocr']:
        if not isinstance(row, dict) or not isinstance(row.get('text'), str):
            return False
        if (type(row.get('x')) in (int, float) and row['x'] > 1600
                and type(row.get('y')) in (int, float) and row['y'] > 1020):
            match = re.fullmatch(r'(?:UID)?[: ]*([0-9]{9,10})', row['text'].strip())
            if match:
                if match.group(1) != expected_uid:
                    return False
                matches.append(row)
    if len(matches) != 2:
        return len(matches) == 1
    # Old native captures may retain a full-screen row and the enlarged crop of the same digits.
    bare = next((r for r in matches if re.fullmatch(r'[0-9]{9,10}', r['text'].strip())), None)
    named = next((r for r in matches if re.fullmatch(r'UID[: ]+[0-9]{9,10}', r['text'].strip())), None)
    for r in matches:
        if (not all(type(r.get(k)) in (int, float) and math.isfinite(r[k]) for k in ('x','y','width','height'))
                or r['width'] < 60 or r['height'] < 6 or r['y'] < 1040
                or r['x'] + r['width'] > 1870 or r['y'] + r['height'] > 1080):
            return False
    a, b = matches
    small, large = sorted((a['height'], b['height']))
    overlap = min(a['y']+a['height'], b['y']+b['height']) - max(a['y'], b['y'])
    def pixel(edge):
        return math.floor(edge + .5)  # Use the native OCR merger's rounding on scaled boxes.

    if (abs(pixel(a['x']+a['width']) - pixel(b['x']+b['width'])) > 5 or overlap < .75 * small
            or abs(a['y']+a['height']/2 - b['y']-b['height']/2) > 8):
        return False
    if bare and named:
        return named['x'] >= 1680 and 15 <= bare['x'] - named['x'] <= 72
    # Identical digits were verified above. Two prefixed reads may differ only in colon padding.
    return (all(re.fullmatch(r'UID: *[0-9]{9,10}', r['text'].strip()) for r in matches)
            and min(matches, key=lambda r: r['height'])['x'] >= 1680
            and abs(pixel(a['x']) - pixel(b['x'])) <= 5
            and small <= 18 and large >= 1.5 * small)


def regional_map_ready(source):
    """Distinguish the regional map from an unrelated menu before dispatching native map travel."""
    hud = source['hud']
    return hud.get('bigMap') is True and hud.get('world') is False and not hud.get('journal')


def start_regional_map(source):
    """Match the native map-close landmark evidence on an unobstructed regional map."""
    hud = source['hud']
    if (not regional_map_ready(source) or source.get('map') is not None
            or hud.get('health') is not None or any(hud.get(k) for k in
                ('groundControls', 'dialogueReady', 'auto', 'choice', 'loading', 'unknownHud'))):
        return False
    rows = source['ocr']
    if not all(isinstance(row, dict) for row in rows):
        return False
    labels = [row.get('text') for row in rows]
    if (any(labels.count(name) != 1 for name in ('Mondstadt', 'Windrise', 'Cider Lake'))
            or any(name in labels for name in ('Teleport', 'Navigate', 'Confirm', 'Cancel'))):
        return False
    return sum(1 for r in rows if isinstance(r.get('text'), str)
               and re.fullmatch(r'Exploration Progress:\s*\d+(?:\.\d+)?%', r['text'])
               and type(r.get('x')) in (int, float) and 1450 <= r['x'] <= 1810
               and type(r.get('y')) in (int, float) and 995 <= r['y'] <= 1050) == 1


# Maximum age for acting on an enemy scan, measured from screen capture.
GROUND_SCAN_MAX_AGE_MS = 1000


def ground_scan_matches(source, now_ms, state, count, *, candidate_count=None, max_age_ms=GROUND_SCAN_MAX_AGE_MS):
    """Match the requested count to native evidence from this exact, still-fresh ground frame."""
    hud = source['hud']
    scan = hud.get('enemyBarObservation')
    stamp = hud.get('captureStamp')
    if not isinstance(scan, dict) or not isinstance(stamp, dict):
        return False
    captured_at = stamp.get('capturedAt')
    return (stamp.get('source') == 'game-capture-start' and type(captured_at) is int
            and captured_at <= source['timestamp'] <= now_ms and now_ms - captured_at <= max_age_ms
            and stamp.get('session') == scan.get('session') == source['session']
            and type(stamp.get('frameId')) is int and type(scan.get('frameId')) is int
            and stamp['frameId'] == scan['frameId'] == source['frameId']
            and type(scan.get('capturedAt')) is int and scan['capturedAt'] == captured_at
            and type(scan.get('version')) is int and scan['version'] == 1
            and scan.get('kind') == 'normal-ground-enemy-observation-v1' and scan.get('state') == state
            and type(scan.get('candidateCount')) is int
            and scan['candidateCount'] == (count if candidate_count is None else candidate_count)
            and type(scan.get('acceptedCount')) is int and scan['acceptedCount'] == count
            and isinstance(hud.get('enemyBars'), list) and len(hud['enemyBars']) == count)


def close_camp_target(bar):
    """Match GateTowerCombat.closeTargets before handing a four-enemy fight to Kaeya."""
    keys = ('x', 'y', 'width', 'height', 'rectangularity')
    if not isinstance(bar, dict) or not all(type(bar.get(k)) in (int, float) for k in keys):
        return False
    return (100 <= bar['x'] <= 1810 and 25 <= bar['y'] <= 875
            and 85 <= bar['width'] <= 300 and 7 <= bar['height'] <= 22
            and bar['width'] / bar['height'] >= 4 and 0.8 <= bar['rectangularity'] <= 1.05)


def ground_scan_has_combat_pack(source, now_ms):
    """Count accepted hostiles separately from the image components the detector considered."""
    hud = source['hud']
    bars = hud['enemyBars']
    diagnostic = hud.get('enemyBarDiagnostic', {})
    if not isinstance(diagnostic, dict) or diagnostic.get('overloaded') or not 1 <= len(bars) <= 4:
        return False
    # The tower respawns as three melee enemies plus the platform archer.
    # Native camp combat handles four bars on this firing lane.
    if len(bars) == 4:
        p = source.get('map') or {}
        if (not isinstance(diagnostic.get('fieldCandidates'), list)
                or not all(type(p.get(k)) in (int,float) and math.isfinite(p[k]) for k in ('x','y'))
                or path_distance(p, CAMP_LANE) > 9 or not any(close_camp_target(b) for b in bars)):
            return False
    # The full-width detector records its candidates before level/shape rejection. When that
    # list is absent, retain the old exact-count contract for older observations.
    candidates = diagnostic.get('fieldCandidates', bars)
    return (isinstance(candidates, list) and len(bars) <= len(candidates) <= 64
            and ground_scan_matches(source, now_ms, 'threat', len(bars),
                                    candidate_count=len(candidates), max_age_ms=2000))


def ground_scan_is_clear(source, now_ms):
    """Keep ordinary exploration restricted to a measured empty field."""
    return ground_scan_matches(source, now_ms, 'clear', 0)


def unanchored_ground_scan(source, expected_uid, now_ms, *, max_age_ms=GROUND_SCAN_MAX_AGE_MS):
    """Allow passive reacquisition only when unanchored red fragments are the sole refusal."""
    if (source.get('fastSample') or source.get('mapPositionInherited')
            or route_phase(source, expected_uid, [EXPLORATION_OBJECTIVE], allow_dialogue=False,
                           journal_resume=False, now_ms=now_ms) !=
               ('wait', 'Exploration requires a fresh enemy scan showing clear ground')):
        return False
    scan = source['hud'].get('enemyBarObservation')
    count = scan.get('candidateCount') if isinstance(scan, dict) else None
    return (type(count) is int and 1 <= count <= 64
            and scan.get('reason') == 'unanchored_bar_shaped_components'
            and ground_scan_matches(source, now_ms, 'ambiguous', 0, candidate_count=count, max_age_ms=max_age_ms))


def map_delayed_ground_scan(source, expected_uid, now_ms):
    """Request another image if locating the player made this scan expire."""
    timing = source.get('timings')
    map_ms = timing.get('mapMs') if isinstance(timing, dict) else None
    if type(map_ms) is not int or map_ms <= 0:
        return False

    def readable(max_age):
        return (ground_scan_matches(source, now_ms, 'clear', 0, max_age_ms=max_age)
                or unanchored_ground_scan(source, expected_uid, now_ms, max_age_ms=max_age))

    # The capture stamp is validated by readable(). Charge only time actually
    # spent on this image, never time when the controller wasn't responding.
    return (not readable(GROUND_SCAN_MAX_AGE_MS) and readable(GROUND_SCAN_MAX_AGE_MS + map_ms)
            and map_ms <= source['timestamp'] - source['hud']['captureStamp']['capturedAt'])


MARKET_WALK = [
    [-881.6,2264.2],[-893,2257.1],[-902,2244],[-911.31,2240.56],[-913.51,2232.67],[-920,2237],
    [-925.9,2233.1],[-937.3,2227.9],[-962.6,2216.7],[-999.8,2198.8],[-1052.1,2171.9],[-1100,2190],[-1120.64,2190.83]
]


FOUNTAIN_DESCENT = [(-867.68, 2281.37), (-882.15, 2262.4)]


def path_distance(position, points):
    """Measure the shortest distance to a surveyed path on the world map."""
    if position.get('map') != 'Teyvat':
        return math.inf
    nearest = math.inf
    px, py = position['x'], position['y']
    for (ax,ay),(bx,by) in zip(points,points[1:]):
        dx,dy,x,y = bx-ax,by-ay,px-ax,py-ay
        t = max(0,min(1,(x*dx+y*dy)/(dx*dx+dy*dy)))
        nearest = min(nearest, math.hypot(x-t*dx,y-t*dy))
    return nearest


def near_path(position, points):
    """Stay within three map units of a surveyed segment."""
    return path_distance(position, points) < 3


def on_market_walk(position):
    """Check the same surveyed centerline as native steering before requesting a look."""
    return position.get('map') == 'Teyvat' and (
        math.hypot(position['x']+902, position['y']-2246) < 16 or near_path(position, MARKET_WALK))


RETURN_ROAD = [[-1187,2207],[-1174,2196.8],[-1162,2195],[-1148,2193],[-1120.64,2190.83]]


def follows_return_road(points):
    """The same waypoint can be inbound or outbound. Use the order on this leg."""
    return (len(points) >= 2 and all(p['map'] == 'Teyvat' and [p['x'], p['y']] in RETURN_ROAD for p in points)
            and all(a['x'] < b['x'] for a, b in zip(points, points[1:])))


def returning_to_gate(position, target):
    """The same road and direction as the camera-only check in the child."""
    return (target['x'] > position['x'] - 2 and near_path(position, RETURN_ROAD)
            and near_path(target, RETURN_ROAD))


def at_guild_counter(source, target):
    """A gate patrol can end beside the counter even when its canopy obscures the view."""
    p = source.get('map') or {}
    return (p.get('map') == target.get('map') == 'Teyvat' and all(type(p.get(k)) in (int,float) for k in ('x','y'))
            and math.hypot(target['x']+913.51, target['y']-2232.67) < 1
            and math.hypot(p['x']-target['x'],p['y']-target['y']) <= 2)


# Convex district inside Mondstadt's walls, measured on City_102.
# These bounds are only for looking down to get another observation.
CITY_CENTER = ((-817,2313), (-920,2313), (-931,2238), (-911,2211), (-832,2190), (-808,2200))


def inside_city(position):
    """Check the player or waypoint against each edge of the inner district."""
    return (position.get('map') == 'Teyvat'
            and all(type(position.get(k)) in (int,float) and math.isfinite(position[k]) for k in ('x','y'))
            and all(
                (x2-x)*(position['y']-y) >= (y2-y)*(position['x']-x)
                for (x,y),(x2,y2) in zip(CITY_CENTER,CITY_CENTER[1:] + CITY_CENTER[:1])))


def away_from_warning_ring(items):
    """Keep uncertain fragments in the area used by threat icons out of the city look."""
    return isinstance(items,list) and all(
        isinstance(p,dict) and type(p.get('x')) in (int,float) and type(p.get('y')) in (int,float)
        and abs(math.hypot(p['x']-960,p['y']-540)-495) > 55
        for p in items)


# Keep the first view consistent whether the street ahead is already clear
# or the native pilot needs a different angle to resolve a sunset roofline.
CITY_DEPARTURES = {
    'teleport': ((-867.68, 2281.37), (-869, 2278)),
    'city gate': ((-937.3, 2227.9), (-925.9, 2233.1)),
    'guild': ((-913.51, 2232.67), (-920, 2237)),
}


def city_departure(p, target):
    """Name the street from the measured position and the next waypoint."""
    if p.get('map') == target.get('map') == 'Teyvat':
        for name, (start, end) in CITY_DEPARTURES.items():
            if math.dist((p['x'], p['y']), start) <= 2 and math.dist((target['x'], target['y']), end) < 1:
                return name
    return None


def near_city_resident(p,target):
    """Let the native controller verify the selected name before looking away."""
    return inside_city(p) and inside_city(target) and any(
        math.hypot(x-p['x'],y-p['y']) <= radius
        for x,y,radius in [(-844.9,2224.4,4),(-872.8,2275.2,4),(-913.51,2232.67,2)])


def named_relook_ready(source, session, expected_uid, target, now_ms, *, city_look=False):
    """The live route may turn only when unanchored fragments are the sole unresolved field evidence."""
    if (not positive_parking_field(source, session, expected_uid) or not unanchored_ground_scan(source, expected_uid, now_ms)
            or any(source['hud'].get(k) for k in ('aerialBossVisible', 'hostileDirectionArrow'))
            or source['hud'].get('interact') and not (city_look and near_city_resident(source['map'],target))):
        return False
    position = source['map']
    angle = position.get('cameraAngle')
    if type(angle) not in (float, int) or not math.isfinite(angle):
        return False
    x, y = target['x'] - position['x'], target['y'] - position['y']
    bearing = math.degrees(math.atan2(-y, -x))
    items = (source['hud'].get('enemyBarDiagnostic') or {}).get('fieldCandidates')
    if (city_look and (on_market_walk(position) and on_market_walk(target)
                       or returning_to_gate(position, target)
                       or inside_city(position) and inside_city(target)
                       and not near_path(position, FOUNTAIN_DESCENT) and away_from_warning_ring(items))
            and isinstance(items,list) and items and all(isinstance(c,dict)
                and type(c.get('y')) in (int,float) and 30 <= c['y'] <= 540 for c in items)):
        return True
    if math.hypot(x,y) < .75:
        return False
    if abs((angle - bearing + 180) % 360 - 180) > 8:
        return True
    # At the teleport the fountain can be straight ahead. Allow the native
    # controller to check two stationary views before lowering the camera.
    # Near the guild stairs the stalls themselves can glow red at sunset.
    # grid_relook_ready and the native pilot still reject bars and warning arrows.
    if (city_look and position['map'] == target.get('map') == 'Teyvat'
            and math.hypot(position['x']+918, position['y']-2235) <= 7
            and math.hypot(target['x']+920, target['y']-2237) <= 1 and isinstance(items, list)
            and items and all(isinstance(c, dict) and type(c.get('y')) in (int, float) and 30 <= c['y'] <= 540 for c in items)):
        return True
    heading_to_fountain = (
        target.get('map') == 'Teyvat' and math.hypot(target['x']+882.15, target['y']-2262.4) <= 1
        and (near_path(position, FOUNTAIN_DESCENT) or math.hypot(position['x']+867.68, position['y']-2281.37) <= 5))
    return (city_look and (heading_to_fountain or city_departure(position, target) is not None)
            and isinstance(items, list) and bool(items) and all(isinstance(c, dict)
                and all(type(c.get(k)) in (int, float) for k in ('x', 'y', 'width', 'height', 'rectangularity'))
                and 30 <= c['y'] < 900 and 0 < c['width'] <= 40 and 0 < c['height'] <= 20
                and (c['y'] < 400 and c['width'] <= 24 and c['height'] <= 10
                     or c['width'] <= 8 and c['height'] <= 7
                     or c['rectangularity'] <= .5 and abs(math.hypot(c['x']-960, c['y']-540)-495) > 55)
                for c in items))


def at_gate_departure(p, target):
    """A new lap approaching the tower from the gate."""
    return (p.get('map') == target.get('map') == 'Teyvat'
            and math.hypot(p['x']+1120.63, p['y']-2190.83) <= 2
            and math.hypot(target['x']+1148, target['y']-2193) < 1)


def tracker_permits_look(source, *, allow_fragment=False):
    """Only the gate camera reset can resolve a short fragment that appears solely in the tracker crop."""
    rows = source['hud'].get('objectives')
    if not isinstance(rows, list) or not all(isinstance(row, str) for row in rows):
        return False
    if not any(row.strip() for row in rows):
        return True
    if not (allow_fragment and len(rows) == 1 and re.fullmatch('[A-Z]{1,2}|[0-9]{1,2}', rows[0].strip())):
        return False
    full = source.get('ocr')
    return isinstance(full, list) and bool(full) and all(
        isinstance(r, dict) and isinstance(r.get('text'), str) and all(
            type(n) in (int, float) and math.isfinite(n) for n in (r.get('x'), r.get('y'), r.get('height', 0)))
        and not (r['text'].strip() and r['x'] < 700 and r['y'] < 315 and r['y']+r.get('height', 0) >= 230)
        for r in full)


def clear_route_departure(source, session, uid, target, now, *, interrupted_return=False):
    """Set up the camera on a new street or an interrupted return to the gate."""
    fountain = math.hypot(target['x']+882.15,target['y']-2262.4) < 1
    if target.get('map') != 'Teyvat' or not continuous_ground_ready(source, session, uid, now):
        return False
    h, p = source['hud'], source['map']
    gate = at_gate_departure(p, target)
    yaw = p.get('cameraAngle')
    if (type(yaw) not in (int, float) or not math.isfinite(yaw)
            or not tracker_permits_look(source, allow_fragment=gate)
            or h.get('hostileDirectionArrow') or h.get('aerialBossVisible')):
        return False

    if interrupted_return:
        return not h.get('interact') and returning_to_gate(p, target)
    if gate:
        return not h.get('interact')
    street = city_departure(p, target)
    if street:
        # At the Guild the native pilot can also look with Katheryne's exact
        # talk prompt visible on both images.
        return street == 'guild' or not h.get('interact')
    if h.get('interact') or math.hypot(p['x']+867.68, p['y']-2281.37) >= 2:
        return False

    bearing = math.degrees(math.atan2(p['y']-target['y'], p['x']-target['x']))
    return (fountain and abs((yaw-bearing+180)%360-180) <= 8)


def grid_relook_ready(source, session, expected_uid, target, now_ms):
    """An ordinary travel look needs the actual next bearing and no credible marker among the raw fragments."""
    if clear_route_departure(source, session, expected_uid, target, now_ms):
        return True
    if not named_relook_ready(source, session, expected_uid, target, now_ms, city_look=True):
        return False
    hud = source['hud']
    if hud['health']['current'] < .85 * hud['health']['max'] or any(hud['objectives']):
        return False
    return travel_fragments(hud)


def travel_fragments(hud):
    """A second component can mask a warning. Check each raw fragment for a chevron or health bar."""
    items = (hud.get('enemyBarDiagnostic') or {}).get('fieldCandidates')
    if not isinstance(items, list) or len(items) != hud['enemyBarObservation']['candidateCount']:
        return False
    for c in items:
        if (not isinstance(c, dict) or not all(type(c.get(k)) in (int, float) and math.isfinite(c[k])
                for k in ('x','y','width','height','rectangularity')) or min(c['width'], c['height']) <= 0):
            return False
        x,y,w,h=c['x'],c['y'],c['width'],c['height']
        if (10 <= w <= 20 and 7 <= h <= 18 and abs(x-960) >= 390 and abs(y-540) <= 230
                and abs(math.hypot(x-960,y-540)-495) <= 42) or (w >= 16 and w/h >= 3 and c['rectangularity'] >= .65):
            return False
    return True


def field_direction_side(source):
    """Join the native chevron measurement to the one ambiguous component in this capture."""
    hud = source.get('hud', {})
    arrow = hud.get('hostileDirectionArrow')
    components = (hud.get('enemyBarDiagnostic') or {}).get('fieldCandidates')
    if (not isinstance(arrow, dict) or arrow.get('kind') != 'single-hostile-direction-arrow'
            or arrow.get('side') not in ('left', 'right') or not isinstance(components, list)
            or len(components) != 1 or not isinstance(components[0], dict)):
        return None
    x, y = arrow.get('x'), arrow.get('y')
    if (any(type(v) not in (int, float) or not math.isfinite(v) for v in (x, y))
            or x != components[0].get('x') or y != components[0].get('y')
            or abs(x - 960) < 390 or abs(y - 540) > 230
            or abs(math.hypot(x - 960, y - 540) - 495) > 42
            or arrow['side'] != ('right' if x > 960 else 'left')):
        return None
    return arrow['side']


def field_entry_arrow(source, session, expected_uid, now_ms):
    """One field marker can direct a camera turn while only measured bars admit combat."""
    if (expected_uid != '693306810' or not positive_parking_field(source, session, expected_uid)
            or not field_direction_side(source) or not unanchored_ground_scan(source, expected_uid, now_ms)):
        return False
    hud = source['hud']
    hp = hud['health']
    angle = source['map'].get('cameraAngle')
    return (type(angle) in (float, int) and math.isfinite(angle)
            and not any(hud.get(k) for k in ('interact', 'aerialBossVisible', 'lowHealth'))
            and hp['current'] >= .85 * hp['max'] and not any(hud['objectives'])
            and hud['enemyBarObservation']['candidateCount'] == 1)


def field_search_reward(source, expected_uid, now_ms, state):
    """Face a residual enemy once per recent verified EXP receipt, using only a new measured arrow."""
    rewards = state.get('fieldCombatRewards')
    if not rewards or not field_direction_side(source) or not unanchored_ground_scan(source, expected_uid, now_ms):
        return None
    reward = rewards[-1]
    hp = source['hud'].get('health', {})
    # A melee kill can look clear while the tower archer is out of view.
    # Only a new elevated warning in the surveyed camp may reuse that EXP proof.
    pos = source['map']
    tower_warning = (reward.get('measuredClear') is True and pos.get('map') == 'Teyvat'
                     and math.hypot(pos['x'] + 1183, pos['y'] - 2198) <= 11
                     and source['hud']['hostileDirectionArrow']['y'] < 500)
    if (reward.get('minimumDefeated') != 1 or (reward.get('measuredClear') is not False and not tower_warning)
            or any(value.strip() for value in source['hud']['objectives'])
            or source['hud']['enemyBarObservation']['candidateCount'] != 1
            or hp.get('current', 0) < .85 * hp.get('max', 1)
            or any(row['combatRequestId'] == reward['requestId'] for row in state.get('fieldCameraSearches', []))):
        return None
    for record in reversed(state['records']):
        request, receipt = record['request'], record['receipt']
        if request.get('step') == 'actTwoFieldCombat':
            if (request['id'] == reward['requestId'] and receipt.get('session') == source['session']
                    and reward['rewardFrameId'] <= reward['pauseSourceFrameId'] < receipt['frameId'] < source['frameId']
                    and type(receipt.get('timestamp')) is int and 0 <= now_ms - receipt['timestamp'] <= 45000):
                return reward
            break
    return None


def route_phase(source, expected_uid, objectives, *, allow_dialogue, journal_resume, now_ms=None,
                allow_field_combat=False):
    """Select a named existing operation; raw input proposals and unknown objectives are never accepted."""
    hud, rows = source['hud'], source['ocr']
    if any(not isinstance(row, dict) or not isinstance(row.get('text'), str) for row in rows):
        return 'wait', 'OCR evidence is malformed'
    if not source_account_matches(source, expected_uid) or any(hud.get(k) for k in ('loading', 'unknownHud', 'bigMap', 'climbing')):
        return 'wait', 'Account or scene is not positively recognized'
    if hud.get('journal') is True:
        known = any(row.get('text', '').strip() == 'Going Upon the Breeze' for row in rows)
        if journal_resume and known and not any(hud.get(k) for k in ('world', 'auto', 'dialogueReady', 'choice')):
            return 'closeJournal', None
        return 'wait', 'Journal has no completed-combat continuation authority'
    if hud.get('dialogueReady') is True or hud.get('choice') is True:
        if (allow_dialogue and hud.get('auto') is True and hud.get('world') is False
                and source.get('map') is None and hud.get('health') is None):
            return 'dialogue', None
        return 'wait', 'Dialogue is ambiguous or was not explicitly enabled'
    hp, position, bars = hud.get('health'), source.get('map'), hud.get('enemyBars')
    if (hud.get('world') is not True or hud.get('groundControls') is not True or hud.get('auto')
            or hud.get('lowHealth') or hud.get('tutorialStep') or not isinstance(hp, dict)
            or type(hp.get('current')) is not int or type(hp.get('max')) is not int
            or not 0 < hp['current'] <= hp['max'] or hp['current'] < hp['max'] * .6
            or not isinstance(position, dict) or position.get('map') != 'Teyvat'
            or any(type(position.get(k)) not in (int, float) or not math.isfinite(position[k]) for k in ('x', 'y'))
            or not isinstance(bars, list)):
        return 'wait', 'Safe ground, position and numeric health are not established'
    visible_objectives = hud.get('objectives')
    if not isinstance(visible_objectives, list) or any(not isinstance(x, str) for x in visible_objectives):
        return 'wait', 'Objective evidence is malformed'
    if objectives == [EXPLORATION_OBJECTIVE]:
        now_ms = int(time.time() * 1000) if now_ms is None else now_ms
        # This scan authorizes a handoff. Native combat independently rechecks its own fresh world frame.
        defensive_switch = (hp['max'] == 1809 and math.hypot(position['x']+1181.34,position['y']-2194.70) <= 12
                            and any(row['text'].strip() == 'R' and 1550 <= row.get('x',0) <= 1625
                                    and 995 <= row.get('y',0) <= 1055 for row in rows)
                            and (any(row['text'].strip() == '3' and row.get('x',0)>1840 and 420<=row.get('y',0)<=480 for row in rows)
                                 or any(row['text'].strip() == 'Kaeya' and row.get('x',0)>1650 for row in rows)))
        if (allow_field_combat and not any(text.strip() for text in visible_objectives)
                and (defensive_switch and hp['current'] < hp['max']*.9
                     or (hp['current'] >= hp['max']*.85 or defensive_switch) and ground_scan_has_combat_pack(source, now_ms))):
            return 'fieldCombat', None
        if bars or any(re.fullmatch(r'Defeatallopponents[0-9]+/[0-9]+', re.sub(r'\s', '', x)) for x in visible_objectives):
            return 'wait', 'Exploration requires zero visible threat'
        if hp['current'] < hp['max'] * .85:
            return 'wait', 'Existing generic exploration requires at least 85% health'
        if not ground_scan_is_clear(source, now_ms):
            return 'wait', 'Exploration requires a fresh enemy scan showing clear ground'
        return 'navigation', EXPLORATION_OBJECTIVE
    matches = [name for name in objectives if name in visible_objectives]
    if len(matches) != 1:
        return 'wait', 'Current objective is missing, ambiguous or outside the approved continuation'
    objective = matches[0]
    if bars:
        if objective in ('Defeat the nearby hilichurls', 'Clear out the nearby hilichurl camp'):
            return 'combat', objective
        return 'wait', 'Enemy encounter has no supported combat objective'
    return 'navigation', objective


def confirmed_camp_contact(record, expected_uid, frame_at):
    """Check the original sighting and the independent combat-entry capture before resuming."""
    request, receipt = record['request'], record['receipt']
    if request.get('expectedUid') != expected_uid or not ENCOUNTERS.camp_interruption(request, receipt):
        return False
    result = receipt['details']['result']
    contact = result['interruptedWalk']['fieldFrameId']
    entry = result['entryFrameId']
    try:
        captures = []
        for number in (contact, entry):
            field = frame_at(number)
            h, p = field['hud'], field['map']
            if (field['session'] != request['session'] or field['frameId'] != number
                    or not source_account_matches(field, expected_uid)
                    or not all(type(p[k]) in (int, float) and math.isfinite(p[k]) for k in ('x', 'y'))
                    or p['map'] != 'Teyvat' or path_distance(p, CAMP_LANE) > 9
                    or h['world'] is not True or h.get('groundControls') is not True
                    or any(h.get(k) for k in ('loading','unknownHud','journal','bigMap','auto','choice','dialogueReady'))
                    or field.get('fastSample') or field.get('mapPositionInherited')
                    or not ground_scan_has_combat_pack(field, field['timestamp'])):
                return False
            captures.append((p, h['captureStamp']['capturedAt']))
        (seen, first), (combat, second) = captures
        return (request['createdAt'] <= first < second < request['createdAt'] + request['deadlineMs']
                and math.hypot(combat['x']-seen['x'], combat['y']-seen['y']) <= 3)
    except (KeyError, TypeError, ValueError, OSError):
        return False


def field_combat_feedback(record, expected_uid, frame_at, *, retained_clear_frame=None):
    """Join a new character EXP award to a returned attack, then independently check the routing field."""
    request, receipt = record['request'], record['receipt']
    result = receipt['details']['result']
    chunks, events = result.get('chunks'), receipt['details'].get('inputEvents', [])
    timed = type(request.get('deadlineMs')) is int and 6000 <= request['deadlineMs'] <= 35000
    if request.get('mission') == 'navigation':
        if not confirmed_camp_contact(record, expected_uid, frame_at):
            return None
        timed = True
    if not isinstance(chunks, list) or not chunks or len(chunks) > (6 if timed else 3):
        return None

    def reward_rows(source):
        """Ignore currency, unrelated experience, and HUD text outside the reward list."""
        return [r for r in source['ocr'] if 0 <= r.get('x', -1) < 650 and 300 < r.get('y', -1) < 850
                and 'character exp' in r['text'].lower()]

    def world(frame):
        """Require the original capture, account and open-world scene for reward attribution."""
        o = frame_at(frame)
        h = o['hud']
        if (o['session'] != request['session'] or o['frameId'] != frame or not source_account_matches(o, expected_uid)
                or o['map']['map'] != 'Teyvat' or h.get('world') is not True or h.get('health') is None
                or any(h.get(k) for k in ('loading', 'unknownHud', 'journal', 'bigMap', 'auto', 'choice', 'dialogueReady'))
                or not isinstance(h.get('objectives'), list) or any(str(v).strip() for v in h['objectives'])
                or o.get('fastSample') or o.get('mapPositionInherited')):
            raise ValueError('Combat reward capture does not match the field.')
        return o

    try:
        session, first = request['session'], chunks[0]
        proof = result['pauseProof']
        if (not ENCOUNTERS.field_combat(request, receipt) or receipt['status'] != 'stopped'
                or request['id'] != receipt['id'] or receipt['session'] != session or proof['session'] != session
                or proof.get('kind') != 'inventory' or proof.get('verified') is not True
                or result.get('nativeReturned') is not True or result.get('pauseVerified') is not True):
            return None
        before, after, end = first['beforeFrameId'], first['afterFrameId'], proof['sourceFrameId']
        if (not request['expectedFrameId'] < before < after <= end < proof['pauseFrameId'] <= receipt['frameId']
                or end - before > 64 or first.get('nativeReturned') is not True):
            return None
        actions = [e for e in events if e['type'] == 'actTwoNativeCombat' and e.get('frameId') == before
                   and e.get('actionId') == first['actionId'] == request['id'] + ':rotation:0']
        keys = [e for e in events if e['type'] == 'pauseProtectionKey' and e.get('key') == 'VK_B'
                and e.get('frameId') == end]
        if len(actions) != 1 or len(keys) != 1:
            return None
        initial = world(before)
        if (not initial['hud'].get('enemyBars') or reward_rows(initial)
                or not initial['timestamp'] <= actions[0]['startedAt'] < actions[0]['finishedAt'] <= keys[0]['startedAt']):
            return None
        evidence = None
        inspected = range(after, end + 1)
        if retained_clear_frame is not None:
            # Old bounded archives keep impact and the final ground frame, sometimes one
            # capture before parking. Both must belong to the same confirmed aimed defeat.
            if (len(chunks) != 1 or (result.get('gateTower') or {}).get('assessment') != 'defeat' or
                    first.get('assessment', {}).get('evidence') != 'new_character_exp_and_clear_ground' or
                    first['afterFrameId'] != result['gateTower'].get('impactFrameId') or not after < retained_clear_frame <= end or
                    retained_clear_frame not in (end, result.get('afterFrameId')) or end-retained_clear_frame > 1):
                return None
            inspected = (after,retained_clear_frame)
        for frame in inspected:
            source = world(frame)
            stamp = source['hud']['captureStamp']
            if (stamp['session'] != session or stamp['frameId'] != frame or stamp['source'] != 'game-capture-start'
                    or not actions[0]['finishedAt'] <= stamp['capturedAt'] <= source['timestamp'] <= keys[0]['startedAt']):
                return None
            for row in reward_rows(source):
                if re.fullmatch(r'(?:Obtained\s+)?Character EXP\s*(?:[×x+·]\s*)?[1-9][0-9]{0,4}',
                                row['text'].strip(), re.IGNORECASE):
                    if evidence is None:
                        evidence = dict(requestId=request['id'], attackFrameId=before, rewardFrameId=frame,
                                        rewardText=row['text'], minimumDefeated=1)
                    break
        if evidence is not None:
            # An individual defeat can leave other enemies. Only the independent full-width
            # pre-pause scan can skip the field bootstrap; native navigation rechecks on entry.
            phase, _ = route_phase(source, expected_uid, [EXPLORATION_OBJECTIVE], allow_dialogue=False,
                                   journal_resume=False, now_ms=keys[0]['startedAt'])
            evidence.update(pauseSourceFrameId=end, measuredClear=phase == 'navigation')
            if retained_clear_frame is not None:
                if evidence['rewardFrameId'] != after or math.hypot(source['map']['x']-initial['map']['x'],source['map']['y']-initial['map']['y']) > 1.25:
                    return None
                evidence.update(clearFrameId=retained_clear_frame, source='retained-native-captures')
        return evidence
    except (OSError, ValueError, KeyError, IndexError, TypeError):
        return None


def require_start_near(source, session, expected_uid, start, now_ms):
    """Bind an optional route start to the first eligible fresh world, never old progress."""
    require_fresh_source(source, session, now_ms)
    hud, position = source['hud'], source.get('map')
    if (not source_account_matches(source, expected_uid) or hud.get('world') is not True
            or hud.get('groundControls') is not True or hud.get('climbing')
            or not isinstance(position, dict) or position.get('map') != start['map']
            or any(type(position.get(k)) not in (int, float) or not math.isfinite(position[k]) for k in ('x', 'y'))):
        raise RouteError('startNear requires fresh same-account grounded world coordinates.')
    distance = math.hypot(position['x'] - start['x'], position['y'] - start['y'])
    if distance > start['radius']:
        raise RouteError('Fresh route start is outside startNear; no alternate movement was submitted.')
    return dict(session=session, frameId=source['frameId'], timestamp=source['timestamp'],
                position=dict(map=position['map'], x=position['x'], y=position['y']), distance=distance)


def guild_rail_landmark(source):
    """Pair the surveyed low railing with the shopkeeper below it."""
    p = source.get('map') or {}
    return (p.get('map') == 'Teyvat' and all(type(p.get(k)) in (int, float) for k in ('x', 'y'))
            and math.hypot(p['x'] + 902.56, p['y'] - 2250.83) <= 1
            and sum(r.get('text') == 'Marjorie' and type(r.get('x')) in (int, float)
                    and type(r.get('y')) in (int, float) and 780 <= r['x'] <= 1320 and 550 <= r['y'] <= 780
                    for r in source.get('ocr', [])) == 1)


def city_stair_climb(source, session, expected_uid):
    """Limit a single native dismount to the inspected low wall and both visible climb controls."""
    hud = source.get('hud') or {}
    position, health = source.get('map') or {}, hud.get('health') or {}
    if (source.get('session') != session or expected_uid != '693306810'
            or not source_account_matches(source, expected_uid) or source.get('fastSample') or source.get('mapPositionInherited')
            or position.get('map') != 'Teyvat' or any(type(position.get(k)) not in (int, float) for k in ('x', 'y'))
            or not (guild_rail_landmark(source) or math.hypot(position['x'] + 836.08, position['y'] - 2198.67) <= 1.5)
            or hud.get('world') is not True or hud.get('climbing') is not True or hud.get('groundControls') is not False
            or any(hud.get(k) for k in ('loading', 'unknownHud', 'auto', 'swimming', 'lowHealth', 'journal', 'bigMap',
                                       'dialogueReady', 'choice', 'tutorialStep', 'interact'))
            or health.get('max') != 4015 or type(health.get('current')) is not int
            or not .9 * health['max'] <= health['current'] <= health['max'] or hud.get('enemyBars') != []):
        return False
    return all(any(row.get('text') == label and type(row.get('x')) in (int, float)
                   and type(row.get('y')) in (int, float) and low <= row['x'] <= high and 1007 <= row['y'] <= 1038
                   for row in source['ocr']) for label, low, high in (('X', 1572, 1615), ('Space', 1655, 1710)))


def living_field(source, session):
    """Read the scene independently of the account label."""
    hud = source.get('hud', {})
    hp, position = hud.get('health'), source.get('map')
    return (source.get('session') == session and type(source.get('frameId')) is int
            and source['frameId'] > 0 and isinstance(source.get('ocr'), list)
            and not source.get('fastSample') and not source.get('mapPositionInherited')
            and hud.get('world') is True and hud.get('groundControls') is True
            and not any(hud.get(k) for k in ('loading', 'unknownHud', 'auto', 'climbing', 'swimming',
                                           'journal', 'bigMap', 'dialogueReady', 'choice', 'tutorialStep'))
            and isinstance(hp, dict) and type(hp.get('current')) is int and type(hp.get('max')) is int
            and 0 < hp['current'] <= hp['max']
            and isinstance(position, dict) and position.get('map') == 'Teyvat'
            and all(type(position.get(k)) in (int, float) and math.isfinite(position[k]) for k in ('x', 'y')))


def positive_parking_field(source, session, expected_uid):
    """Require the expected account before opening inventory, even for failure cleanup."""
    return living_field(source, session) and source_account_matches(source, expected_uid)


def clear_arrival_scene(source, session, now, max_age_ms):
    """Watch for a healthy character standing on freshly measured clear ground."""
    if not living_field(source, session) or not ground_scan_matches(
            source, now, 'clear', 0, max_age_ms=max_age_ms):
        return False
    hud, hp = source['hud'], source['hud']['health']
    return (not any(hud.get(k) for k in ('lowHealth', 'aerialBossVisible', 'hostileDirectionArrow'))
            and hp['current'] >= .85 * hp['max'])


def continuous_ground_ready(source, session, uid, now, *, max_age_ms=1000):
    """A complete reading on the expected account is required to establish arrival."""
    return (isinstance(uid, str) and re.fullmatch(r'[0-9]{9,10}', uid) is not None
            and clear_arrival_scene(source, session, now, max_age_ms)
            and source_account_matches(source, uid))


def tower_distance(point):
    """Distance to the last surveyed point on the watchtower road."""
    if (not isinstance(point, dict) or point.get('map') != 'Teyvat'
            or any(type(point.get(k)) not in (int, float) or not math.isfinite(point[k]) for k in ('x', 'y'))):
        return math.inf
    return math.hypot(point['x'] + 1178.748, point['y'] - 2208.937)


def tower_field(source, session, expected_uid, now):
    """Require a clear, healthy, identified measurement within one short step of the target."""
    health = (source.get('hud') or {}).get('health') or {}
    return (source.get('session') == session and source_account_matches(source, expected_uid)
        and tower_distance(source.get('map')) <= 3 and ground_scan_is_clear(source, now)
        and type(health.get('current')) is int and type(health.get('max')) is int
        and 0 < health['max'] * .5 <= health['current'] <= health['max'])


def unmeasured_tower_arrival(request, receipt, result, session, expected_uid, archive):
    """Identify a short, settled last sidestep that warrants a read-only position check."""
    if result.get('reason') != 'No progress along road':
        return None
    try:
        proof = result['sideSteps'][-1]
        step = proof['steps'][-1]
        first, after = step['from'], step['to']
        pause = result['pauseProof']['sourceFrameId']
        keys = [e for e in receipt['details']['inputEvents'][::-1] if e['type'] in ('key', 'rotate')]
        if not (0 < first < after <= pause < receipt['frameId'] and result['nextWaypointIndex'] == len(request['waypoints'])-1
                and tower_distance(proof['waypoint']) <= .01 and tower_distance(request['waypoints'][-1]) <= .01
                and keys[0]['key'] == 'VK_B' and keys[0]['frameId'] == pause
                and keys[1]['key'] == 'VK_A' and keys[1]['durationMs'] == 250 and keys[1]['frameId'] == first):
            return None

        # The minimap must be flat even on the pause frame (when separate from the post-step read).
        # Each image still has to qualify independently as safe ground.
        start = None
        previous = 0
        for index in sorted({first, after, pause}):
            shot = archive(index)
            if shot['frameId'] != index or not tower_field(shot, session, expected_uid, shot['timestamp']):
                return None
            if start is None:
                start = shot
            pixels = shot['hud']['captureStamp']['capturedAt']
            drift = math.hypot(*(start['map'][k] - shot['map'][k] for k in ('x', 'y')))
            if pixels <= previous or drift > .25 or any(
                    start['hud']['health'][k] != shot['hud']['health'][k] for k in ('current', 'max')):
                return None
            previous = pixels
        return start
    except (KeyError, IndexError, TypeError, AttributeError, OSError, RouteError):
        return None


def tower_arrival_after_reopen(start, source, session, expected_uid, now):
    """The refreshed position must show actual progress and satisfy the original arrival radius."""
    if not tower_field(source, session, expected_uid, now):
        return False
    before, after = tower_distance(start['map']), tower_distance(source['map'])
    return (source['frameId'] > start['frameId']
        and source['hud']['captureStamp']['capturedAt'] > start['hud']['captureStamp']['capturedAt']
        and all(source['hud']['health'][k] == start['hud']['health'][k] for k in ('max', 'current'))
        and before - after >= .5 and after <= 1.7
        and math.hypot(*(source['map'][k]-start['map'][k] for k in ('x', 'y'))) <= 2.5)


def run_controller(pilot, route, progress_path, expected_uid, *, allow_dialogue=False, allow_field_combat=False,
                   continuation_objectives=(), max_segments=MAX_SEGMENTS, deadline_ms=MAX_DEADLINE_MS,
                   continue_from_progress=None, continuous_ground=None,
                   monotonic=time.monotonic, clock_ms=lambda: int(time.time() * 1000), emit=print):
    """Continue only settled missions; retain exact route progress through combat and dialogue.

    The one original outer deadline and finite mission counts survive all phase
    changes. A failed or unknown command is recorded and never retried.
    """
    objective, points = validate_route(route)
    pilot.validate_route(route, deadline_ms)
    if (type(deadline_ms) is not int or not 1000 <= deadline_ms <= MAX_CONTROLLER_DEADLINE_MS
            or type(max_segments) is not int or not 1 <= max_segments <= MAX_SEGMENTS
            or not isinstance(expected_uid, str) or re.fullmatch(r'[0-9]{9,10}', expected_uid) is None
            or len(continuation_objectives) > 4
            or any(not isinstance(x, str) or not 0 < len(x.strip()) <= 200 for x in continuation_objectives)
            or len(set((objective, *continuation_objectives))) != 1 + len(continuation_objectives)):
        raise RouteError('Invalid finite controller limits, account or continuation objectives.')
    # Keep one durable progress document, not a generated driver or authority chain.
    state = dict(version=1, kind='supervised-route-controller-v1', status='running', session=pilot.session,
        route=dict(objective=objective, waypoints=points), expectedUid=expected_uid,
        nextWaypointIndex=0, navigationRequests=0, handoffs=0, pending=None, records=[],
        originalDeadlineMs=deadline_ms, startedAt=int(clock_ms()))
    talk_to = route.get('talkTo')
    resume_menu = route.get('resumeNamedDialogue') is True
    if resume_menu:
        state['route']['resumeNamedDialogue'] = True
    resume_guild = route.get('resumeGuildLine')
    if resume_guild:
        state['route']['resumeGuildLine'] = resume_guild
    if talk_to:
        state['route']['talkTo'] = talk_to
    destination = route.get('teleportTo')
    if destination is not None:
        state['route']['teleportTo'] = destination
    start_near = route.get('startNear')
    if start_near is not None:
        state['route']['startNear'] = dict(start_near)
    progress_path = Path(progress_path)
    with progress_path.open('x', encoding='utf-8') as stream:
        json.dump(state, stream)
    deadline = monotonic() + deadline_ms / 1000
    authorized_objectives = [objective]
    journal_resume, last_phase, inventory_navigation = False, None, None

    def save():
        """Persist progress and pending identity before and after each one-shot request."""
        atomic(progress_path, state)

    def pending(request):
        """A published or uncertain request prevents any later mission from replacing it."""
        state['pending'] = request
        save()

    inspect_after_encounter = False
    interrupted_navigation = None
    unsent_walk = object()  # Distinguish an expired source from a native result.
    unresolved_field_threat = False
    if allow_field_combat:
        state['fieldRotations'] = 0

    def protected_inventory(result):
        """Native pauses must identify this session's inventory before another action."""
        proof = result.get('pauseProof') if isinstance(result, dict) else None
        return (isinstance(proof, dict) and proof.get('kind') == 'inventory'
                and proof.get('session') == pilot.session and proof.get('verified') is True
                and result.get('pauseVerified') is True)

    def reinspection_checkpoint(result, request, receipt):
        """Keep completed waypoints while a protected navigation interruption is reinspected."""
        if (objective != EXPLORATION_OBJECTIVE or not protected_inventory(result) or result.get('status') != 'stopped'
                or type(result.get('nextWaypointIndex')) is not int):
            return False
        reason = result.get('reason')
        if reason == 'No progress along road':
            check = state.get('towerRecheck')
            return bool(check and check['request'] == request['id'] and check['confirmed'] is False)
        if reason in ('Minimap position not confirmed while stationary','Travel view obscured before first step'):
            proof = result['pauseProof']
            return ('positionRecheck' not in state and request.get('groundHandoff') in ('world','park')
                    and request.get('expectedUid') == expected_uid and (not request.get('talkTo') or reason == 'Travel view obscured before first step')
                    and request.get('requireMeasuredGround') is True
                    and all(type(proof.get(k)) is int for k in ('sourceFrameId','pauseFrameId'))
                    and request['expectedFrameId'] < proof['sourceFrameId'] < proof['pauseFrameId'] == receipt['frameId']
                    and (reason != 'Travel view obscured before first step' or (
                        result['nextWaypointIndex'] == 0 and type(result.get('fieldFrameId')) is int
                        and request['expectedFrameId'] < result['fieldFrameId'] <= proof['sourceFrameId'])))
        if reason == 'Clear ground capture expired after passive refresh':
            frames, proof = result.get('passiveGroundRefreshFrames'), result['pauseProof']
            expired = result.get('expiredGroundCapture')
            # Share the existing navigation budget. Leave the verified inventory
            # open if there is no request left for the remaining waypoints.
            return (state['navigationRequests'] < max_segments + len(state.get('encounterResumes', []))
                    and isinstance(frames, list) and len(frames) == 2
                    and all(type(n) is int for n in frames)
                    and isinstance(expired, dict) and all(type(expired.get(k)) is int for k in ('frameId', 'capturedAt', 'checkedAt'))
                    and expired['checkedAt'] - expired['capturedAt'] > 1000
                    and type(proof.get('sourceFrameId')) is int and type(proof.get('pauseFrameId')) is int
                    and request['expectedFrameId'] < frames[0] < frames[1] <= expired['frameId'] <= proof['sourceFrameId']
                    < proof['pauseFrameId'] <= receipt['frameId'])
        return allow_field_combat and reason in ('Enemy observed during exploration', 'Ground enemy scan did not establish clear ground')

    def returned_rotation(result):
        """A completed software rotation permits fresh field inspection, never a kill claim."""
        return (protected_inventory(result) and result.get('nativeGroup') is False
                and result.get('nativeAttempted') is True and result.get('nativeReturned') is True
                and type(result.get('beforeFrameId')) is int and type(result.get('afterFrameId')) is int
                and result['beforeFrameId'] < result['afterFrameId'])

    def record_rotation(rotation):
        """Apply the same reward and resume rules to a standalone or locally triggered fight."""
        nonlocal inspect_after_encounter, interrupted_navigation, unresolved_field_threat, inventory_navigation
        if (isinstance(rotation,dict) and rotation.get('partyPrepared') is True and protected_inventory(rotation)
                and not rotation.get('nativeAttempted') and rotation.get('closePartySwitch',{}).get('selectedFrameId')):
            state['gatePartyPrepared'] = state['records'][-1]['request']['id']
            inspect_after_encounter = True
            save()
            return True
        if not returned_rotation(rotation):
            raise RouteError('Native field rotation and its inventory pause were not established.')
        state['fieldRotations'] += 1
        tower = rotation.get('gateTower')
        evidence = None
        if rotation.get('chunks'):
            evidence = field_combat_feedback(state['records'][-1], expected_uid, pilot.archived_frame)
        if tower is not None:
            clear_defeat = tower.get('assessment') == 'defeat' and evidence and evidence['measuredClear']
            if not clear_defeat and (tower.get('restored') is not True or tower.get('assessment') not in ('damage', 'defeat')):
                state.update(status='waiting', reason='Gate tower arrow or return to Kaeya was not confirmed')
                save()
                return False
            if clear_defeat:
                state['towerHandoff'] = dict(rewardFrameId=evidence['rewardFrameId'],
                    kaeyaRestored=tower.get('restored') is True, requestId=state['records'][-1]['request']['id'])
        if evidence:
            state.setdefault('fieldCombatRewards', []).append(evidence)
            # A settled interruption followed by new EXP can earn one extra
            # navigation request. Several kills at that stop earn only one.
            if (interrupted_navigation and len(state.get('encounterResumes', [])) < 2
                    and type(evidence.get('rewardFrameId')) is int and evidence.get('minimumDefeated') == 1):
                state.setdefault('encounterResumes', []).append(dict(
                    navigationId=interrupted_navigation, combatId=state['records'][-1]['request']['id'],
                    rewardFrameId=evidence['rewardFrameId']))
                interrupted_navigation = None
        unresolved_field_threat = not (evidence and evidence['measuredClear'])
        if evidence and evidence['measuredClear']:
            inventory_navigation = EXPLORATION_OBJECTIVE
        else:
            inspect_after_encounter = True
        save()
        return True

    def dispatch(mission, source, fields, **options):
        """Return to observation when a direct walk expires before publication."""
        settled_count = len(state['records'])
        try:
            return submit(mission, source, fields, **options)
        except ExpiredInputSource:
            if (mission == 'navigation' and fields.get('groundHandoff') in ('world','park')
                    and state['pending'] is None and getattr(pilot,'pending',None) is None
                    and len(state['records']) == settled_count and monotonic() < deadline
                    and len(state.get('expiredWalkSources', [])) < 2):
                return unsent_walk
            raise

    def submit(mission, source, fields, *, allow_deadline_checkpoint=False, expected_previous=None,
                 observation_deadline=None):
        """Keep the original request/receipt result, including a failed native handoff."""
        check = state.get('towerRecheck')
        if check and not check['confirmed'] and mission != 'observe':
            if mission != 'questStep' or fields.get('step') not in ('worldInventory', 'worldInventoryClose'):
                raise RouteError('Movement is suspended until the last tower waypoint is measured again.')
            if fields['step'] == 'worldInventoryClose':
                if check.get('reopenedFrom') is not None:
                    raise RouteError('Already reopened the world once to measure the tower waypoint.')
                check['reopenedFrom'] = source['frameId']
        options = {} if expected_previous is None else dict(expected_previous=expected_previous)
        # More time for the leg permits more settled phases, never a longer single request.
        active_deadline = min(deadline, monotonic() + MAX_DEADLINE_MS / 1000)
        if observation_deadline is not None:
            active_deadline = min(active_deadline, observation_deadline)
        try:
            outcome = pilot.execute(mission, source, fields, active_deadline, pending, **options)
        except (ExpiredInputSource, InventoryEntryUnavailable):
            # Refresh only an unsubmitted inventory operation. Preserve the original command
            # deadline and rerun its native screen validation on the newly acquired frame.
            if (state['pending'] is not None or expected_previous is not None or mission != 'questStep'
                    or fields.get('step') not in ('worldInventoryClose','actTwoWorldMap','actTwoStarfellInventoryTeleport')
                    or monotonic() >= active_deadline):
                raise
            dispatch('observe',pilot.current(),{},observation_deadline=active_deadline)
            source, _ = refresh_late_image(pilot.current(), cutoff=active_deadline)
            require_fresh_source(source,pilot.session,clock_ms())
            if not source_account_matches(source,expected_uid):
                raise RouteError('Refreshed inventory belongs to another account.')
            outcome = pilot.execute(mission,source,fields,active_deadline,pending,**options)
        if expected_previous is not None:
            state['continuationSlotMatched'] = outcome.get('predecessorMatched') is True
        request, receipt, observed = outcome['request'], outcome['receipt'], outcome['observation']
        if (request.get('session') != pilot.session or request.get('mission') != mission
                or request.get('expectedFrameId') != source['frameId']
                or any(request.get(k) != v for k, v in fields.items())
                or receipt.get('id') != request.get('id') or receipt.get('session') != pilot.session
                or receipt.get('mission') != mission or observed.get('session') != pilot.session
                or type(receipt.get('frameId')) is not int or receipt['frameId'] <= source['frameId']
                or observed.get('frameId') != receipt['frameId']):
            raise RouteError('Mission result does not join the original request and capture.')
        state['pending'] = None
        state['records'].append(dict(request=request, receipt=receipt, observation=observed))
        result = receipt.get('details', {}).get('result')
        if mission == 'navigation' and receipt.get('status') != 'completed' and isinstance(result, dict):
            # A failed mission is never resumed automatically. Its native cursor
            # still records waypoints completed before the failure for inspection.
            navigation = result.get('navigation') if result.get('localHandoff') is True else result
            cursor = navigation.get('nextWaypointIndex') if isinstance(navigation, dict) else None
            if (isinstance(navigation, dict) and navigation.get('status') == 'stopped'
                    and type(cursor) is int and 0 <= cursor < len(fields['waypoints'])):
                state['nextWaypointIndex'] += cursor
                state['checkpointFromFailedRequest'] = request['id']
                if (objective == EXPLORATION_OBJECTIVE and result.get('reason') == 'No progress along road'
                        and 'towerRecheck' not in state and protected_inventory(result)):
                    # Save the movement restriction in the same write as the original receipt.
                    start = unmeasured_tower_arrival(
                        request, receipt, result, pilot.session, expected_uid, getattr(pilot, 'archived_frame', None))
                    if start is not None:
                        state['towerRecheck'] = dict(request=request['id'], before=start['frameId'], confirmed=False)
        save()
        deadline_checkpoint = (allow_deadline_checkpoint and not outcome.get('cancelled')
            and receipt.get('status') in ('failed', 'stopped') and isinstance(result, dict)
            and result.get('status') == 'stopped' and result.get('localHandoff') is not True
            and (str(result.get('reason', '')).startswith('Navigation deadline reached') or
                 fields.get('requireMeasuredGround') is True and result.get('reason') ==
                 'Navigation stopped before movement to reserve incidental-climb recovery time')
            and type(result.get('nextWaypointIndex')) is int
            and 0 < result['nextWaypointIndex'] < len(fields['waypoints']))
        status = receipt.get('status')
        measured_threat = (mission == 'navigation' and status in ('stopped', 'failed') and reinspection_checkpoint(result, request, receipt)
                           and 0 <= result['nextWaypointIndex'] < len(fields['waypoints']))
        rotation = (mission == 'questStep' and fields['step'] == 'actTwoFieldCombat' and status == 'stopped'
                    and returned_rotation(result))
        if mission == 'navigation' and isinstance(result, dict) and 'interruptedWalk' in result:
            rotation = (allow_field_combat and fields.get('fightOnContact') is True and protected_inventory(result)
                        and confirmed_camp_contact(state['records'][-1], expected_uid, pilot.archived_frame)
                        and returned_rotation(result) and result['entryFrameId'] <= result['beforeFrameId']
                        and result['afterFrameId'] <= receipt['frameId'])
            if not rotation:
                raise RouteError('Walk interrupted without a confirmed, parked camp encounter.')
        if outcome.get('cancelled') or not (status == 'completed' or deadline_checkpoint or measured_threat or rotation):
            raise RouteError('Mission did not complete; original result retained without retry.')
        return result

    def refresh_late_image(image, cutoff=deadline):
        """When only the scan's age prevents use, stay still and ask for up to two new captures."""
        now = clock_ms()
        if objective != EXPLORATION_OBJECTIVE:
            return image, now
        for attempt in (1, 2):
            stamp = image.get('timestamp')
            require_fresh_source(image, pilot.session, stamp)
            late_inventory = (inventory_capture(image, pilot.session, now, max_age_ms=5000)
                              and not inventory_capture(image, pilot.session, now)
                              and source_account_matches(image, expected_uid))
            late_ground = (not ground_scan_is_clear(image, now)
                           and positive_parking_field(image, pilot.session, expected_uid)
                           and (ground_scan_matches(image, now, 'clear', 0, max_age_ms=5000)
                                or map_delayed_ground_scan(image, expected_uid, now)))
            if monotonic() >= cutoff or pilot.stopped() or not (late_inventory or late_ground):
                break
            # The longer window only qualifies the image for replacement. Input eligibility
            # still uses the original one-second capture age at every decision.
            previous = image['frameId']
            dispatch('observe', image, {}, observation_deadline=cutoff)
            image, now = pilot.current(), clock_ms()
            require_fresh_source(image, pilot.session, image.get('timestamp'))
            capture = image['hud'].get('captureStamp') or {}
            if (image['frameId'] <= previous or capture.get('frameId') != image['frameId']
                    or capture.get('session') != pilot.session or capture.get('source') != 'game-capture-start'
                    or type(capture.get('capturedAt')) is not int or not stamp < capture['capturedAt'] <= now):
                raise RouteError('Independent image after a late scan is unavailable.')
            label = 'lateInventoryScans' if late_inventory else 'lateGroundScans'
            state.setdefault(label, []).append(dict(previousFrameId=previous, attempt=attempt,
                newFrameId=image['frameId'], capturedAt=capture['capturedAt']))
        return image, now

    def finished_waypoint_look(look):
        """Verify a completed camera turn. Its image cannot authorize new input."""
        # submit matched this exact image to the native receipt. If the
        # controller was delayed, verify what the game saw at completion.
        # The next iteration always requests a fresh, independent observation.
        record = state['records'][-1]
        image, now = record['observation'], clock_ms()
        try:
            require_fresh_source(image, pilot.session, now)
            return image
        except ExpiredInputSource:
            settled = record['receipt'].get('timestamp')
            if type(settled) is not int or not 0 <= now - settled <= 10000:
                raise
            require_fresh_source(image, pilot.session, settled)

            # In this delayed case also require the actual pixels to have
            # been fresh at completion. A new JSON timestamp alone won't do.
            stamp = image['hud'].get('captureStamp') or {}
            if (stamp.get('source') != 'game-capture-start' or stamp.get('session') != pilot.session
                    or stamp.get('frameId') != image['frameId'] or type(stamp.get('capturedAt')) is not int
                    or not settled - 1000 <= stamp['capturedAt'] <= image['timestamp']):
                raise
            look['receiptDelayMs'] = now - settled
            return image

    def ground_at_receipt(image, now, receipt):
        """Was the image fresh when the engine finished its request?"""
        settled = receipt.get('timestamp')
        return (receipt.get('session') == pilot.session and receipt.get('frameId') == image['frameId']
                and type(settled) is int and 0 <= now - settled <= 10000
                and continuous_ground_ready(image, pilot.session, expected_uid, settled))

    def confirm_arrival_field(field, waypoint, evidence, receipt):
        """Wait for a fresh image after a slow OCR pass without repeating the last movement."""
        def at_destination(frame, now, max_age_ms=1000):
            return (continuous_ground_ready(frame, pilot.session, expected_uid, now, max_age_ms=max_age_ms)
                    and math.hypot(frame['map']['x'] - waypoint['x'], frame['map']['y'] - waypoint['y']) <= 2)

        # If only the label is unreadable, ask for one fresh image. Never
        # send an input or establish arrival from the partial reading.
        def unreadable_label(frame, now):
            if (not clear_arrival_scene(frame, pilot.session, now, 1000)
                    or math.hypot(frame['map']['x']-waypoint['x'], frame['map']['y']-waypoint['y']) > 2
                    or any(frame['hud'].get(k) for k in ('aerialBossVisible','hostileDirectionArrow'))):
                return False
            numbers = []
            for row in frame['ocr']:
                if (not isinstance(row, dict) or not isinstance(row.get('text'), str)
                        or not all(type(row.get(k)) in (int,float) and math.isfinite(row[k]) for k in ('x','y'))):
                    return False
                if row['x'] > 1600 and row['y'] > 1020:
                    numbers.extend(re.findall('[0-9]+', row['text']))
            return not numbers or numbers == [expected_uid]

        started = now = clock_ms()
        until = min(deadline, monotonic() + 10)
        captures = []
        image = field
        while not pilot.stopped() and monotonic() < until:
            if at_destination(image, now):
                if captures:
                    evidence['arrivalRefresh'] = dict(previousFrameId=field['frameId'], frameId=image['frameId'],
                        previousAgeMs=int(started - field['hud']['captureStamp']['capturedAt']), frames=captures)
                return image
            # The engine can have settled a fresh arrival even if delivery of the
            # receipt was delayed. Use its timestamp only to request a new look.
            delayed = (not captures and ground_at_receipt(image, now, receipt)
                       and math.hypot(image['map']['x']-waypoint['x'], image['map']['y']-waypoint['y']) <= 2)
            can_refresh = (delayed or at_destination(image, now, max_age_ms=3000)
                           or not captures and unreadable_label(image, now))
            if len(captures) >= 3 or not can_refresh:
                break
            dispatch('observe', image, {}, observation_deadline=min(until, monotonic() + 5))
            newer = state['records'][-1]['observation']
            stamp = newer['hud'].get('captureStamp') or {}
            if (type(stamp.get('capturedAt')) is not int or stamp['capturedAt'] < now
                    or newer['frameId'] <= image['frameId'] or newer['timestamp'] <= image['timestamp']):
                break
            image, now = newer, clock_ms()
            captures.append(image['frameId'])
        raise RouteError('Independent terminal capture did not verify the continuous world arrival.')

    # Only the managed patrol has a verified walking leg waiting after this visit.
    guild_walk = (continuous_ground == 'world' and talk_to == 'Katheryne'
                  and objective == EXPLORATION_OBJECTIVE and not (resume_menu or resume_guild))

    def confirm_conversation_pause(result):
        """If confirmation arrived late, check the inventory once without pressing B again."""
        paused = pilot.current()
        if (not isinstance(result, dict) or result.get('pausedInventory') is not True
                or not source_account_matches(paused, expected_uid)):
            return False
        if pilot.inventory_ready(paused):
            return True

        # submit already joined the original request, receipt and account image.
        # A positive check at receipt time permits a new observation only.
        record = state['records'][-1]
        settled = record['receipt'].get('timestamp')
        now = clock_ms()
        if (record['observation'] != paused or type(settled) is not int
                or not 0 <= now - settled <= 10000 or not pilot.inventory_ready(paused, at_ms=settled)):
            return False
        dispatch('observe', paused, {}, observation_deadline=min(deadline, monotonic() + 5))
        recheck = state['records'][-1]
        image = recheck['observation']
        stamp = image['hud'].get('captureStamp') or {}
        captured = stamp.get('capturedAt')
        if (stamp.get('source') != 'game-capture-start' or stamp.get('frameId') != image['frameId']
                or stamp.get('session') != pilot.session or type(captured) is not int
                or not recheck['request']['createdAt'] <= captured <= image['timestamp'] <= clock_ms()
                or not source_account_matches(image, expected_uid) or not pilot.inventory_ready(image)
                or clock_ms() - captured > 1000):
            return False
        state['conversation']['inventoryRecheck'] = dict(previousFrameId=paused['frameId'], frameId=image['frameId'])
        return True

    def finish_arrival(*, resuming=False):
        """Join the requested NPC interaction to the completed waypoint cursor before declaring arrival."""
        if not talk_to:
            state.update(status='arrived', reason='All native waypoint checkpoints are complete')
            return
        if (deadline - monotonic()) < 10:
            raise RouteError('Reached the destination with insufficient time for the named conversation.')
        dispatch('observe', pilot.current(), {})
        source = pilot.current()
        require_fresh_source(source, pilot.session, clock_ms())
        if not source_account_matches(source, expected_uid):
            raise RouteError('Named conversation arrival belongs to another account.')
        if resuming:
            # Native input requires two independently captured, matching scenes.
            rows = source['ocr']
            seen_speaker = any(r.get('text', '').strip() == talk_to and 600 <= r.get('x', -1) <= 1200
                               and 820 <= r.get('y', -1) < 900 for r in rows)
            seen_exit = any(re.fullmatch(r'(?:goodbye|farewell|see you|bye)[.!]?', r.get('text', '').strip(), re.I)
                            and 1260 <= r.get('x', -1) <= 1780 and 430 <= r.get('y', -1) < 820 for r in rows)
            if source.get('map') is not None or source['hud'].get('world') is not False or not (seen_speaker and (resume_guild or seen_exit)):
                raise RouteError('The requested conversation is no longer open.')
        elif pilot.inventory_ready(source):
            dispatch('questStep', source, dict(step='worldInventoryClose'))
            dispatch('observe', pilot.current(), {})
            source = pilot.current()
        require_fresh_source(source, pilot.session, clock_ms())
        if not source_account_matches(source, expected_uid):
            raise RouteError('Named conversation source belongs to another account.')
        # Leave room for the native terminal capture and inventory protection inside the original clock.
        budget = min(60000, int((deadline - monotonic()) * 1000) - 7000)
        if budget < 1000:
            raise RouteError('Insufficient original deadline for the named conversation.')
        fields = dict(talkTo=talk_to, expectedUid=expected_uid, deadlineMs=budget)
        if resuming:
            fields.update(dict(resumeGuildLine=resume_guild) if resume_guild else dict(resumeMenuOnly=True))
        result = dispatch('dialogue', source, fields)
        terminal = pilot.current()
        receipt = state['records'][-1]['receipt']
        at_desk = (guild_walk and bool(state.get('worldArrival'))
                   and (ground_at_receipt(terminal, clock_ms(), receipt)
                        or continuous_ground_ready(terminal, pilot.session, expected_uid, clock_ms(), max_age_ms=3000))
                   and math.hypot(terminal['map']['x'] - points[-1]['x'], terminal['map']['y'] - points[-1]['y']) <= 2)
        # Only a measured return to this counter is eligible for passive recapture below.
        if not at_desk:
            require_fresh_source(terminal, pilot.session, clock_ms())
        if not isinstance(result, dict):
            raise RouteError('Conversation result is missing.')
        spoken = resuming and resume_guild == 'farewell'
        if spoken:
            pair = result.get('spokenFarewellFrames')
            if (result.get('interactionFrameId') is not None or result.get('presses') != 1
                    or result.get('farewell') is not None or not isinstance(pair,list) or len(pair)!=2
                    or not all(type(frame) is int for frame in pair) or not source['frameId'] < pair[0] < pair[1]):
                raise RouteError('Spoken farewell lacks both observations and a single advance.')
            opening = pair[1]
        else:
            opening = result.get('greetingFrameId')
        if (result.get('status') != 'completed' or result.get('reason') != 'world_returned'
                or result.get('talkTo') != talk_to or type(opening) is not int
                or type(result.get('worldFrameId')) is not int or not
                    source['frameId'] < opening < result['worldFrameId'] <= terminal['frameId']
                or not positive_parking_field(terminal, pilot.session, expected_uid)):
            raise RouteError('Conversation and return to the expected world are unverified.')
        if resuming:
            if not spoken:
                farewell = result.get('farewell') or {}
                if (result.get('interactionFrameId') is not None or type(farewell.get('frameId')) is not int
                        or not result['greetingFrameId'] < farewell['frameId'] < result['worldFrameId']
                        or not re.fullmatch(r'(?:goodbye|farewell|see you|bye)[.!]?', str(farewell.get('label', '')), re.I)):
                    raise RouteError('Resumed conversation lacks the witnessed farewell and resulting world.')
            # The map is unavailable in a conversation. Measure its first world return before parking.
            position = terminal['map']
            distance = math.hypot(position['x'] - points[0]['x'], position['y'] - points[0]['y'])
            state['resumedMenuArrival'] = dict(frameId=terminal['frameId'], x=position['x'], y=position['y'],
                distance=distance, radius=start_near['radius'] if start_near else 2)
        state['conversation'] = dict(npc=talk_to, requestId=state['records'][-1]['request']['id'],
            worldFrameId=result['worldFrameId'])
        if spoken:
            state['conversation']['spokenFarewellFrames'] = pair
        else:
            state['conversation']['greetingFrameId'] = opening
        save()
        # Confirm the fresh dialogue return at the desk before handing back to walking.
        # A distant, hurt or uncertain return follows the original inventory path below.
        if at_desk:
            # Saving the farewell receipt can outlast the capture. Apply the same
            # input-free verification used on the way in before starting the return.
            field = confirm_arrival_field(terminal, points[-1], state['conversation'], receipt)
            state['conversation']['walkFromFrameId'] = field['frameId']
            state.update(status='arrived', reason='Ready to walk from the guild desk')
            return
        parked = dispatch('questStep', terminal, dict(step='worldInventory'))
        if not confirm_conversation_pause(parked):
            raise RouteError('Named conversation completed, but its final inventory pause is unverified.')
        if resuming:
            proof = state['resumedMenuArrival']
            if proof['distance'] > proof['radius']:
                raise RouteError('Named conversation closed and parked, but the returned world is outside the destination radius.')
            state['nextWaypointIndex'] = 1
        state.update(status='arrived', reason='Waypoints and the named conversation are complete')

    def protect_failed_exit():
        """One fresh observation and one existing inventory pause, within the original clock only."""
        protection = dict(kind='route-failure-inventory-protection-v1', status='notAttempted',
            protectionVerified=False, originalStatus=state['status'], originalReason=state.get('reason'),
            originalRecordCount=len(state['records']), startedAt=int(clock_ms()), maximumMilliseconds=8000)
        state['exitProtection'] = protection
        try:
            if pilot.stopped() or state['pending'] is not None or pilot.pending is not None:
                protection['reason'] = 'STOP or pending input prevents exit protection.'
                return
            if monotonic() >= deadline:
                protection['reason'] = 'Original route deadline already elapsed.'
                return
            prior_inputs = [r['request'] for r in state['records'] if r['request']['mission'] != 'observe']
            if prior_inputs and prior_inputs[-1].get('step') == 'worldInventory':
                protection['reason'] = 'Prior inventory preparation is not repeated.'
                return
            source = pilot.current()
            if not positive_parking_field(source, pilot.session, expected_uid):
                protection['reason'] = 'No positively recognized same-account living field.'
                return
            pilot._owner(source['frameId'], idle=True)
            park_deadline = min(deadline, monotonic() + 8)
            protection['status'] = 'observing'
            save()
            dispatch('observe', source, {}, observation_deadline=park_deadline)
            source = pilot.current()
            require_fresh_source(source, pilot.session, clock_ms())
            if (pilot.stopped() or monotonic() >= park_deadline
                    or not positive_parking_field(source, pilot.session, expected_uid)):
                raise RouteError('Refreshed field or original clock does not permit an inventory pause.')
            pilot._owner(source['frameId'], idle=True)
            protection.update(status='pausing', sourceFrameId=source['frameId'])
            save()
            result = dispatch('questStep', source, dict(step='worldInventory'), observation_deadline=park_deadline)
            terminal = pilot.current()
            require_fresh_source(terminal, pilot.session, clock_ms())
            if (not isinstance(result, dict) or result.get('pausedInventory') is not True
                    or not source_account_matches(terminal, expected_uid) or not pilot.inventory_ready(terminal)):
                raise RouteError('Exit protection has no fresh verified inventory terminal.')
            pilot._owner(terminal['frameId'], idle=True)
            protection.update(status='protected', protectionVerified=True, terminalFrameId=terminal['frameId'])
        except Exception as error:
            # Protection may fail independently. Never replace the route outcome or replay a request.
            protection.update(status='pending' if state['pending'] is not None else 'failed', reason=str(error))
        finally:
            protection['requestIds'] = [r['request']['id'] for r in state['records'][protection['originalRecordCount']:]]
            protection['finishedAt'] = int(clock_ms())

    def travel_source(until=deadline, *, landing_inventory=False):
        """Read after each menu transition. Under load even a settled observation can arrive late."""
        source = pilot.current()
        for attempt in range(3):
            dispatch('observe', source, {}, observation_deadline=until)
            record = state['records'][-1]
            source = pilot.current()
            if source != record['observation'] or not source_account_matches(source, expected_uid):
                raise RouteError('The current travel screen does not show the expected account.')
            stamp = source.get('timestamp')
            require_fresh_source(source, pilot.session, stamp)
            try:
                require_fresh_source(source, pilot.session, clock_ms())
                if landing_inventory and not pilot.inventory_ready(source):
                    # Check why the close was denied. Scanning and delivering
                    # the image can outlive the native inventory proof, even
                    # while the more recent HUD publication is still fresh.
                    # If the proof expired in transit, spend this same retry
                    # budget getting a new look. Only current permission on
                    # that new image can let the character leave inventory.
                    if (inventory_capture(source, pilot.session, stamp)
                            and not inventory_capture(source, pilot.session, clock_ms())):
                        raise ExpiredInputSource('Inventory image expired after landing.')
                    raise RouteError('Fresh inventory at the teleport destination is unavailable.')
                return source
            except ExpiredInputSource:
                # Each observation above has its own settled receipt. Leave all
                # previous menu inputs and their receipts untouched.
                if attempt == 2 or monotonic() >= until or pilot.stopped():
                    raise

    def dispatch_inventory_travel(source, step):
        """A cold OCR/Node start may expire an inventory frame before any native command was submitted."""
        for probe in range(2):
            try:
                if not pilot.inventory_ready(source):
                    raise InventoryEntryUnavailable('Travel requires a recognized inventory.')
                return dispatch('questStep',source,dict(step=step))
            except InventoryEntryUnavailable:
                if probe or state['pending'] is not None:
                    raise
                source = travel_source()

    def release_city_stair(source):
        """Continue only after a single guarded dismount has two verified landing frames."""
        stair = dispatch('questStep', source, dict(step='cityStairRelease'))
        terminal = pilot.current()
        require_fresh_source(terminal, pilot.session, clock_ms())
        frames = (stair or {}).get('groundedFrames')
        if (not isinstance(stair, dict) or stair.get('status') != 'completed' or stair.get('step') != 'cityStairRelease'
                or type(stair.get('sourceFrameId')) is not int or stair['sourceFrameId'] < source['frameId']
                or not isinstance(frames, list) or len(frames) != 2 or any(type(f) is not int for f in frames)
                or not stair['sourceFrameId'] < frames[0] < frames[1] == stair.get('frameId') <= terminal['frameId']
                or not positive_parking_field(terminal, pilot.session, expected_uid)):
            raise RouteError('City stair release did not confirm two local grounded frames.')
        state['cityStairRelease'] = dict(requestId=state['records'][-1]['request']['id'], groundedFrames=frames)
        save()

    def teleport_before_route():
        """Travel once, then release the verified arrival inventory for normal route decisions."""
        source = travel_source()
        if (objective == EXPLORATION_OBJECTIVE and destination in ('mondstadt-city', 'mondstadt-gate')
                and guild_rail_landmark(source) and city_stair_climb(source, pilot.session, expected_uid)):
            release_city_stair(source)
            source = travel_source()
        if source['hud'].get('world') is True:
            dispatch('questStep', source, dict(step='worldInventory'))
            source = travel_source()
        step = ROUTE_TELEPORT_STEPS[destination]
        if not regional_map_ready(source) and destination == 'starfell-lake':
            step = 'actTwoStarfellInventoryTeleport'
            result = dispatch_inventory_travel(source,step)
        else:
            if not regional_map_ready(source):
                dispatch_inventory_travel(source,'actTwoWorldMap')
                source = travel_source()
                if not regional_map_ready(source):
                    raise RouteError('The native regional map did not open.')
            # If the publication check expires, the map may still be open.
            # Only try from a new image when we know no click was submitted.
            budget = min(deadline, monotonic() + MAX_DEADLINE_MS / 1000)
            settled = len(state['records'])
            try:
                result = dispatch('questStep', source, dict(step=step), observation_deadline=budget)
            except ExpiredInputSource:
                if (state['pending'] is not None or getattr(pilot, 'pending', None) is not None
                        or len(state['records']) != settled or monotonic() >= budget or pilot.stopped()):
                    raise
                source = travel_source(until=budget)
                if not regional_map_ready(source):
                    raise RouteError('The regional map closed while refreshing the teleport image.')
                result = dispatch('questStep', source, dict(step=step), observation_deadline=budget)
        if (not protected_inventory(result) or result.get('step') != step
                or result.get('teleportAttempted') is not True or result.get('destinationReached') is not True):
            raise RouteError('Native teleport did not confirm the requested destination and inventory.')
        state['teleportArrival'] = dict(destination=destination, requestId=state['records'][-1]['request']['id'],
                                        fieldFrameId=result.get('fieldFrameId'), position=result.get('fieldPosition'))
        save()
        source = travel_source(landing_inventory=True)
        dispatch('questStep', source, dict(step='worldInventoryClose'))

    try:
        if destination is not None:
            teleport_before_route()
        while monotonic() < deadline:
            if pilot.stopped():
                raise RouteError('Operator STOP prevents further route input.')
            source = pilot.current()
            continuation = None
            # A new startNear requires a new world measurement. It cannot borrow
            # a prior route's position, even when the preceding pause is exact.
            if (not state['records'] and continue_from_progress is not None
                    and objective == EXPLORATION_OBJECTIVE and 'startNear' not in route):
                continuation = pilot.exploration_continuation(continue_from_progress, expected_uid, clock_ms())
            dispatch('observe', source, {}, expected_previous=continuation['requestBytes'] if continuation else None)
            source = pilot.current()
            entry_records = len(state['records'])
            source, now_ms = refresh_late_image(source)
            require_fresh_source(source, pilot.session, now_ms)
            entry_camera = state.get('fieldEntryCamera')
            if entry_camera and 'verifiedFrameId' in entry_camera and 'independentFrameId' not in entry_camera:
                stamp = source['hud'].get('captureStamp') or {}
                if (source['frameId'] <= entry_camera['verifiedFrameId'] or stamp.get('frameId') != source['frameId']
                        or stamp.get('session') != pilot.session or stamp.get('source') != 'game-capture-start'
                        or type(stamp.get('capturedAt')) is not int or stamp['capturedAt'] <= entry_camera['capturedAt']):
                    state.update(status='waiting', reason='Independent observation after field arrow turn is unavailable')
                    break
                entry_camera['independentFrameId'] = source['frameId']
            if resume_menu or resume_guild:
                finish_arrival(resuming=True)
                break
            if (continuation is not None and state.get('continuationSlotMatched') is True
                    and pilot.continuation_unchanged(continuation)
                    and source_account_matches(source, expected_uid) and pilot.inventory_ready(source)):
                inventory_navigation = None if continuous_ground in ('world','park') and (not talk_to or guild_walk) else EXPLORATION_OBJECTIVE
                state['continuedFromProgress'] = dict(path=str(continue_from_progress),
                    **{key: continuation[key] for key in ('requestId', 'sourceFrameId', 'pauseFrameId', 'terminalFrameId')})
            # At entry only, let the native map-close operation restore inventory. The
            # ordinary world observation must still locate the avatar inside startNear.
            if (len(state['records']) == 1 and start_near and not destination
                    and objective == EXPLORATION_OBJECTIVE and source_account_matches(source, expected_uid)
                    and start_regional_map(source)):
                if pilot.stopped() or monotonic() >= deadline:
                    raise RouteError('Start-map close stopped before dispatch.')
                closed = dispatch('questStep', source, dict(step='actTwoMapClose'))
                terminal = pilot.current()
                require_fresh_source(terminal, pilot.session, clock_ms())
                pause_frame = closed['pauseProof'].get('pauseFrameId') if protected_inventory(closed) else None
                if (type(pause_frame) is not int or closed.get('step') != 'actTwoMapClose'
                        or closed.get('status') != 'completed'
                        or not source['frameId'] < pause_frame <= terminal['frameId']
                        or not source_account_matches(terminal, expected_uid) or not pilot.inventory_ready(terminal)):
                    raise RouteError('Start-map close did not verify the expected inventory.')
                state['startMapClose'] = dict(requestId=state['records'][-1]['request']['id'],
                    sourceFrameId=source['frameId'], pauseFrameId=pause_frame)
                save()
                if pilot.stopped() or monotonic() >= deadline:
                    raise RouteError('Start-map handoff stopped before inventory close.')
                source = travel_source()
                if pilot.stopped() or monotonic() >= deadline or not pilot.inventory_ready(source):
                    raise RouteError('Fresh inventory after start-map close is unavailable.')
                dispatch('questStep', source, dict(step='worldInventoryClose'))
                continue
            # Native travel ends in inventory. Open it once for a fresh field measurement before
            # navigation; a delayed transition must never turn into a second Escape.
            if (inventory_navigation is None and (objective == EXPLORATION_OBJECTIVE or talk_to)
                    and (entry_records == 1 or inspect_after_encounter)
                    and source['hud'].get('world') is False and source.get('map') is None
                    and source_account_matches(source, expected_uid) and pilot.inventory_ready(source)):
                dispatch('questStep', source, dict(step='worldInventoryClose'))
                inspect_after_encounter = False
                continue
            # Only the previously surveyed bypass is eligible to start on this specific low wall.
            # Every other route retains its existing field, teleport, and start-near admission.
            if (not destination and objective == EXPLORATION_OBJECTIVE and not talk_to
                    and not state.get('cityStairRelease') and len(state['records']) == 1
                    and not guild_rail_landmark(source)
                    and math.hypot(points[0]['x'] + 836, points[0]['y'] - 2204.5) <= 1
                    and city_stair_climb(source, pilot.session, expected_uid)
                    and (not start_near or math.hypot(source['map']['x'] - start_near['x'],
                        source['map']['y'] - start_near['y']) <= start_near['radius'])):
                release_city_stair(source)
                continue
            if inspect_after_encounter:
                raise RouteError('Encounter handoff did not settle in the expected inventory.')
            phase, value = route_phase(source, expected_uid, authorized_objectives,
                allow_dialogue=allow_dialogue, journal_resume=journal_resume, now_ms=now_ms,
                allow_field_combat=allow_field_combat)
            check = state.get('towerRecheck')
            if check and not check['confirmed']:
                start_frame = pilot.archived_frame(check['before'])
                pixels = ((source.get('hud') or {}).get('captureStamp') or {}).get('capturedAt')
                if (phase != 'navigation' or not check.get('reopenedFrom')
                        or not tower_arrival_after_reopen(start_frame, source, pilot.session, expected_uid, clock_ms())):
                    # A real obstruction still leaves us outside the waypoint. Park the game
                    # without repeating the sidestep. The native pause rechecks the field.
                    if source_account_matches(source, expected_uid) and phase == 'navigation':
                        dispatch('questStep', source, dict(step='worldInventory'))
                    raise RouteError('The refreshed minimap did not confirm arrival at the tower.')

                if 'first' not in check:
                    check.update(first=source['frameId'], firstPixels=pixels)
                    continue
                if not (source['frameId'] > check['first'] and pixels > check['firstPixels']):
                    raise RouteError('No independent image to confirm tower arrival.')
                check.update(confirmed=True, second=source['frameId'])
            if phase == 'navigation' and value == EXPLORATION_OBJECTIVE and ground_scan_is_clear(source, now_ms):
                unresolved_field_threat = False
            grid_looks = state.get('explorationWaypointRelooks', [])
            recent_look = grid_looks[-1] if grid_looks else {}
            if recent_look.get('awaitingObservation'):
                retry = recent_look.get('trackerReread')
                stamp = source['hud'].get('captureStamp') or {}
                if (source['frameId'] <= recent_look['postFrameId'] or stamp.get('frameId') != source['frameId']
                        or stamp.get('session') != pilot.session or stamp.get('source') != 'game-capture-start'
                        or type(stamp.get('capturedAt')) is not int or stamp['capturedAt'] <= recent_look['postCapturedAt']
                        or retry and (source['frameId'] <= retry['frameId'] or stamp['capturedAt'] <= retry['capturedAt'])
                        or recent_look['postScan'] == 'threat' and phase != 'fieldCombat'):
                    state.update(status='waiting', reason='Waypoint camera did not independently resolve the field')
                    break
                if recent_look.get('resetAtGate') and not tracker_permits_look(source):
                    # Platform trim sometimes reads as one letter for a frame after
                    # the reset. Wait once, still requiring an empty tracker.
                    target = recent_look['waypoint']
                    if (not retry and clear_route_departure(source, pilot.session, expected_uid, target, now_ms)
                            and at_gate_departure(source['map'], target)):
                        recent_look['trackerReread'] = dict(frameId=source['frameId'], capturedAt=stamp['capturedAt'])
                        save()
                        continue
                    state.update(status='waiting', reason='Quest text is still visible after resetting the camera')
                    break
                recent_look.update(awaitingObservation=False, independentFrameId=source['frameId'])
                save()
            # One stationary retry window per controller, only at initial field
            # entry or after the existing Inventory-close transition. No keys,
            # camera changes or movement occur while the scan is ambiguous.
            new_world = (entry_records == 1 or (entry_records >= 2
                and state['records'][entry_records-2]['request'].get('step') == 'worldInventoryClose'))
            search_allowed = allow_field_combat and objective == EXPLORATION_OBJECTIVE
            reward = field_search_reward(source, expected_uid, now_ms, state) if search_allowed and phase == 'wait' else None
            def can_face_first_enemy():
                return (search_allowed and phase == 'wait' and inventory_navigation is None
                        and not state.get('fieldCombatRewards') and 'fieldEntryCamera' not in state
                        and field_entry_arrow(source, pilot.session, expected_uid, now_ms)
                        and (not start_near or 'startNearVerified' in state or
                             math.hypot(source['map']['x']-start_near['x'], source['map']['y']-start_near['y']) <= start_near['radius']))

            # When the city stalls already fill an eligible view, the guarded look
            # below checks two stationary images. Avoid queuing more copies of that view.
            cursor = state['nextWaypointIndex']
            guild_view = (phase == 'wait' and objective == EXPLORATION_OBJECTIVE
                          and (not talk_to or cursor < len(points)-1 or guild_walk and at_guild_counter(source, points[-1]))
                          and not unresolved_field_threat and cursor < len(points)
                          and math.hypot(points[cursor]['x']+920, points[cursor]['y']-2237) <= 1
                          and grid_relook_ready(source, pilot.session, expected_uid, points[cursor], now_ms))
            if (not reward and not guild_view and not can_face_first_enemy() and objective == EXPLORATION_OBJECTIVE and new_world and 'groundReacquisition' not in state
                    and unanchored_ground_scan(source, expected_uid, now_ms)):
                began = monotonic()
                scan_deadline = min(deadline, began + STATIONARY_SCAN_WINDOW_SECONDS)
                scan = source['hud']['enemyBarObservation']
                samples = [dict(frameId=source['frameId'], capturedAt=scan['capturedAt'],
                                state=scan['state'], reason=scan['reason'])]
                state['groundReacquisition'] = dict(startedAt=int(now_ms), maximumFrames=4,
                    maximumMilliseconds=round((scan_deadline - began) * 1000), frames=samples)
                while (len(samples) < 4
                       and scan_deadline - monotonic() >= STATIONARY_OBSERVATION_RESERVE_SECONDS):
                    if pilot.stopped():
                        raise RouteError('Operator STOP prevents stationary ground reacquisition.')
                    sample_deadline = min(scan_deadline, monotonic() + STATIONARY_OBSERVATION_LIMIT_SECONDS)
                    dispatch('observe', source, {}, observation_deadline=sample_deadline)
                    source = pilot.current()
                    now_ms = clock_ms()
                    require_fresh_source(source, pilot.session, now_ms)
                    scan = source['hud'].get('enemyBarObservation')
                    stamp = scan.get('capturedAt') if isinstance(scan, dict) else None
                    if (monotonic() >= sample_deadline or type(stamp) is not int
                            or source['frameId'] <= samples[-1]['frameId'] or stamp <= samples[-1]['capturedAt']):
                        phase, value = 'wait', 'Stationary reacquisition expired or did not produce a distinct capture'
                        break
                    samples.append(dict(frameId=source['frameId'], capturedAt=stamp,
                                        state=scan.get('state'), reason=scan.get('reason')))
                    phase, value = route_phase(source, expected_uid, authorized_objectives,
                        allow_dialogue=False, journal_resume=False, now_ms=now_ms,
                        allow_field_combat=allow_field_combat)
                    if phase == 'fieldCombat' or (phase == 'navigation' and value == EXPLORATION_OBJECTIVE):
                        break
                    if search_allowed and phase == 'wait':
                        reward = field_search_reward(source, expected_uid, now_ms, state)
                        if reward or can_face_first_enemy():
                            break
                    if not unanchored_ground_scan(source, expected_uid, now_ms):
                        phase, value = 'wait', 'Stationary reacquisition found threat or other unsafe evidence'
                        break
                state['groundReacquisition']['elapsedMilliseconds'] = round((monotonic() - began) * 1000, 3)
                state['groundReacquisition']['measuredClear'] = phase == 'navigation' and value == EXPLORATION_OBJECTIVE
            # The native receipt describes a turn. Only a separate, later passive capture may release this route.
            relook = state.get('namedWaypointRelook')
            if relook and relook.get('awaitingClear'):
                if (source['frameId'] <= relook['postFrameId'] or not ground_scan_is_clear(source, now_ms)
                        or source['hud']['captureStamp']['capturedAt'] <= relook['postCapturedAt']
                        or phase != 'navigation' or value != EXPLORATION_OBJECTIVE):
                    state.update(status='waiting', reason='Named waypoint relook did not settle on independently measured clear ground')
                    break
                relook.update(awaitingClear=False, verifiedFrameId=source['frameId'])
                save()
            paused_navigation = inventory_navigation is not None
            if paused_navigation:
                if not source_account_matches(source, expected_uid) or not pilot.inventory_ready(source):
                    raise RouteError('Owned exploration pause is not verified in the fresh source.')
                phase, value = 'navigation', inventory_navigation
            if can_face_first_enemy() and deadline - monotonic() >= 3:
                search = dict(sourceFrameId=source['frameId'], side=field_direction_side(source), turnSent=None)
                state['fieldEntryCamera'] = search
                save()
                turn = dispatch('questStep', source, dict(step='actTwoFaceFieldEnemy', expectedUid=expected_uid))
                post = pilot.current()
                require_fresh_source(post, pilot.session, clock_ms())
                if isinstance(turn, dict):
                    search.update(turnSent=turn.get('turnSent'), viewChanged=turn.get('viewChanged'))
                if (search['turnSent'] is not True or search.get('viewChanged') is not True or turn.get('side') != search['side']
                        or type(turn.get('sourceFrameId')) is not int or type(turn.get('frameId')) is not int
                        or not source['frameId'] < turn['sourceFrameId'] < turn['frameId'] <= post['frameId']
                        or type(turn.get('capturedAt')) is not int
                        or not source['timestamp'] < turn['capturedAt'] <= post['timestamp']
                        or not positive_parking_field(post, pilot.session, expected_uid)):
                    state.update(status='waiting', reason='Field arrow turn did not confirm a new measured view')
                    break
                search.update(verifiedFrameId=post['frameId'], capturedAt=turn['capturedAt'])
                save()
                continue  # The next ordinary observation must independently qualify combat or navigation.
            if phase == 'wait' and reward and deadline - monotonic() >= 3:
                search = dict(combatRequestId=reward['requestId'], rewardFrameId=reward['rewardFrameId'],
                              frameId=source['frameId'], side=field_direction_side(source), turnSent=None)
                state.setdefault('fieldCameraSearches', []).append(search)
                save()
                result = dispatch('questStep', source, dict(step='actTwoFaceRemainingEnemy',
                                  combatRequestId=reward['requestId'], rewardFrameId=reward['rewardFrameId']))
                if not isinstance(result, dict) or type(result.get('turnSent')) is not bool:
                    raise RouteError('Camera search did not return a measured result.')
                search['turnSent'] = result['turnSent']
                save()
                continue  # A new ordinary ground scan must establish combat or clear travel.
            if (phase == 'wait' and talk_to and objective == EXPLORATION_OBJECTIVE and not reward
                    and not relook and state['nextWaypointIndex'] == len(points)-1 and deadline-monotonic() >= 3
                    and not (talk_to == 'Katheryne' and at_guild_counter(source, points[-1]))
                    and named_relook_ready(source, pilot.session, expected_uid, points[-1], now_ms)
                    and (not start_near or 'startNearVerified' in state or
                         math.hypot(source['map']['x']-start_near['x'],source['map']['y']-start_near['y']) <= start_near['radius'])):
                target = points[state['nextWaypointIndex']]
                relook = dict(npc=talk_to, waypoint=target, sourceFrameId=source['frameId'], awaitingClear=False)
                state['namedWaypointRelook'] = relook
                save()
                turn = dispatch('questStep', source, dict(step='namedWaypointRelook', talkTo=talk_to,
                                                         expectedUid=expected_uid, waypoints=[target]))
                post = pilot.current()
                require_fresh_source(post, pilot.session, clock_ms())
                if (not isinstance(turn, dict) or turn.get('step') != 'namedWaypointRelook' or
                        turn.get('talkTo') != talk_to or turn.get('waypoint') != target or turn.get('turnSent') is not True or
                        type(turn.get('sourceFrameId')) is not int or type(turn.get('frameId')) is not int or
                        not source['frameId'] < turn['sourceFrameId'] < turn['frameId'] <= post['frameId'] or
                        turn.get('measuredClear') is not True or not positive_parking_field(post,pilot.session,expected_uid) or
                        not ground_scan_is_clear(post, clock_ms())):
                    state.update(status='waiting', reason='Named waypoint camera turn did not verify a changed view and clear ground')
                    break
                relook.update(awaitingClear=True, postFrameId=post['frameId'], postCapturedAt=post['hud']['captureStamp']['capturedAt'])
                save()
                continue
            # The NPC interaction belongs to the final waypoint. On the way there,
            # each turn still looks toward the same committed intermediate point.
            # Use the same view when starting on foot at the teleport after an interruption.
            set_departure_view = (phase == 'navigation' and cursor == 0 and not grid_looks
                                  and clear_route_departure(source, pilot.session, expected_uid, points[0], now_ms))
            # A roof can enter the HUD only while moving, then disappear
            # when we stop. Change the view before repeating that same walk.
            lower_return = (phase == 'navigation' and interrupted_navigation and cursor < len(points)
                            and follows_return_road(points)
                            and not any(x.get('interruptedWalk') == interrupted_navigation for x in grid_looks)
                            and clear_route_departure(source, pilot.session, expected_uid, points[cursor], now_ms,
                                                      interrupted_return=True))
            if ((phase == 'wait' or set_departure_view or lower_return) and objective == EXPLORATION_OBJECTIVE and not reward
                    and (not talk_to or state['nextWaypointIndex'] < len(points)-1
                         or talk_to == 'Katheryne' and at_guild_counter(source, points[-1]))
                    and not unresolved_field_threat and not paused_navigation and state['nextWaypointIndex'] < len(points)
                    and deadline-monotonic() >= 4):
                index = state['nextWaypointIndex']
                target = points[index]
                if (sum(look['waypointIndex'] == index for look in grid_looks) < 2
                        and (lower_return or grid_relook_ready(source, pilot.session, expected_uid, target, now_ms))
                        and (not start_near or 'startNearVerified' in state or
                             math.hypot(source['map']['x']-start_near['x'],source['map']['y']-start_near['y']) <= start_near['radius'])):
                    look = dict(waypointIndex=index, waypoint=target, sourceFrameId=source['frameId'])
                    state.setdefault('explorationWaypointRelooks', []).append(look)
                    fields = dict(step='explorationWaypointRelook', objective=objective,
                                  expectedUid=expected_uid, waypoints=[target],
                                  deadlineMs=min(5000,int((deadline-monotonic())*1000)))
                    if lower_return:
                        fields['lowerReturnView'] = True
                        look['interruptedWalk'] = interrupted_navigation
                    save()
                    turn = dispatch('questStep', source, fields)
                    post = finished_waypoint_look(look)
                    settled_pending = (isinstance(turn, dict) and turn.get('loweredCityView') is True
                                       and turn.get('postScan') == 'ambiguous' and turn.get('viewChanged') is False
                                       and turn.get('awaitSettledView') is True and turn.get('measuredClear') is False)
                    already_clear = (isinstance(turn, dict) and turn.get('turnSent') is False
                                     and turn.get('viewChanged') is False and turn.get('measuredClear') is True
                                     and turn.get('postScan') == 'clear' and turn.get('sourceFrameId') == source['frameId']+1)
                    gate_reset = (isinstance(turn, dict) and turn.get('gateVerifiedAfterReset') is True
                                  and at_gate_departure(source['map'], target)
                                  and turn.get('postScan') in ('clear', 'threat'))
                    if (not isinstance(turn, dict) or turn.get('step') != 'explorationWaypointRelook' or turn.get('waypoint') != target
                            or not (already_clear or turn.get('turnSent') is True
                                    and (gate_reset or settled_pending or turn.get('viewChanged') is True))
                            or turn.get('postScan') not in ('clear','ambiguous','threat') or type(turn.get('capturedAt')) is not int
                            or not source['timestamp'] < turn['capturedAt'] <= post['timestamp']
                            or type(turn.get('sourceFrameId')) is not int or type(turn.get('frameId')) is not int
                            or not source['frameId'] < turn['sourceFrameId'] < turn['frameId'] <= post['frameId']
                            or not positive_parking_field(post,pilot.session,expected_uid)):
                        state.update(status='waiting', reason='Waypoint camera did not verify a new view toward the route')
                        break
                    if gate_reset:
                        look['resetAtGate'] = True
                    # A look at a sunset fragment may already have performed
                    # the return camera turn. Do not pitch twice for that walk.
                    if interrupted_navigation and turn.get('loweredCityView') is True:
                        look['interruptedWalk'] = interrupted_navigation
                    look.update(awaitingObservation=True, postFrameId=post['frameId'],
                                postScan=turn['postScan'], postCapturedAt=turn['capturedAt'])
                    save()
                    continue  # A new ordinary observation owns the combat or navigation decision.
            if phase == 'wait':
                state.update(status='waiting', reason=value)
                break
            # Inventory close may expose the field, but neither an inventory
            # checkpoint nor historical progress can authorize the starting pose.
            if start_near is not None and 'startNearVerified' not in state:
                if phase not in ('navigation', 'combat', 'fieldCombat') or paused_navigation:
                    state.update(status='waiting', reason='startNear needs a fresh eligible world before any route action')
                    break
                state['startNearVerified'] = require_start_near(source, pilot.session, expected_uid, start_near, now_ms)
                save()
            if phase in ('combat', 'dialogue') and phase == last_phase:
                state.update(status='waiting', reason='Completed phase has not cleared in fresh evidence')
                break
            if phase in ('combat', 'dialogue') and state['handoffs'] >= max_segments * 2:
                raise RouteError('Maximum encounter/dialogue handoffs reached.')
            remaining = int((deadline - monotonic()) * 1000)
            if phase == 'fieldCombat':
                if state['fieldRotations'] >= max_segments * 2:
                    state.update(status='waiting', reason='Field combat rotation limit reached')
                    break
                if remaining < 12000:
                    raise RouteError('Insufficient route time for another field encounter.')
                fields = dict(step='actTwoFieldCombat')
                combat_source = source
                supports_world = getattr(pilot, 'supports_field_combat_world_entry', None)
                if supports_world and supports_world(source):
                    fields.update(entryScene='world', expectedUid=expected_uid)
                else:
                    pause = dispatch('questStep', source, dict(step='worldInventory'))
                    if not isinstance(pause, dict) or pause.get('pausedInventory') is not True:
                        raise RouteError('Could not verify the inventory handoff to native combat.')
                    dispatch('observe', pilot.current(), {})
                    combat_source = pilot.current()
                    if not source_account_matches(combat_source, expected_uid) or not pilot.inventory_ready(combat_source):
                        raise RouteError('Native combat requires the expected account in inventory.')
                # Reserve six seconds for final protection and receipt on the original route clock.
                fields['deadlineMs'] = min(35000, int((deadline - monotonic()) * 1000) - 6000)
                if fields['deadlineMs'] < 6000:
                    raise RouteError('Insufficient route time for another field encounter.')
                rotation = dispatch('questStep', combat_source, fields)
                if not record_rotation(rotation):
                    break
                continue
            if phase == 'closeJournal':
                # Existing native combat protects with J. This exact guarded
                # Escape is a semantic continuation, never a user-supplied key.
                if remaining < 3000:
                    raise RouteError('Insufficient original deadline for Journal continuation.')
                dispatch('keyPress', source, dict(key='VK_ESCAPE'))
                journal_resume = False
                continue
            if phase == 'dialogue':
                # The existing dialogue mission has a fixed 60-second ceiling.
                if remaining < 65000:
                    raise RouteError('Insufficient original deadline for the existing dialogue mission.')
                result = dispatch('dialogue', source, {})
                if not isinstance(result, dict) or result.get('status') != 'completed':
                    raise RouteError('Dialogue completion is not established.')
                state['handoffs'] += 1
                authorized_objectives = [objective, *continuation_objectives]
                last_phase = 'dialogue'
                continue
            if phase == 'combat':
                if remaining < 6000:
                    raise RouteError('Insufficient original deadline for bounded combat.')
                result = dispatch('combat', source, dict(objective=value, deadlineMs=min(20000, remaining - 5000)))
                if not isinstance(result, dict) or result.get('status') != 'completed' or result.get('outcome') != 'objective_completed':
                    raise RouteError('Native combat objective completion is not established.')
                state['handoffs'] += 1
                authorized_objectives = [objective, *continuation_objectives]
                journal_resume, last_phase = True, 'combat'
                continue
            if state['nextWaypointIndex'] == len(points):
                finish_arrival()
                break
            if state['navigationRequests'] >= max_segments + len(state.get('encounterResumes', [])):
                raise RouteError('Maximum route segments reached; retained progress requires inspection.')
            # A combat navigation request can add the existing native 20s local
            # handoff. Reserve it in the original outer clock before dispatch.
            reserve = 25000 if value in ('Defeat the nearby hilichurls', 'Clear out the nearby hilichurl camp') else 5000
            if reserve == 25000 and state['handoffs'] >= max_segments * 2:
                raise RouteError('No further native combat handoff is authorized.')
            if remaining < reserve + 1000:
                raise RouteError('Insufficient original deadline for navigation and its native handoff.')
            supports_ground = getattr(pilot,'supports_continuous_navigation',None)
            direct_ground = (continuous_ground in ('world','park') and not paused_navigation and (not talk_to or guild_walk)
                             and value==EXPLORATION_OBJECTIVE and continuous_ground_ready(source,pilot.session,expected_uid,clock_ms())
                             and supports_ground and (supports_ground(source, guild=True)
                                                      if guild_walk else supports_ground(source)))
            if (not paused_navigation and not direct_ground and (value == EXPLORATION_OBJECTIVE or talk_to and
                    pilot.quest_navigation_from_inventory(value, points[state['nextWaypointIndex']:]))):
                if remaining < 20000:
                    raise RouteError('Insufficient original deadline for inventory preparation and navigation.')
                result = dispatch('questStep', source, dict(step='worldInventory'))
                if not isinstance(result, dict) or result.get('pausedInventory') is not True:
                    raise RouteError('Navigation inventory preparation did not complete.')
                inventory_navigation = value
                continue
            inventory_navigation = None
            start = state['nextWaypointIndex']
            suffix = points[state['nextWaypointIndex']:]
            fields = dict(objective=value, waypoints=suffix, deadlineMs=min(45000, remaining - reserve))
            if direct_ground:
                fields.update(groundHandoff=continuous_ground,expectedUid=expected_uid)
                if (allow_field_combat and not talk_to
                        and state['fieldRotations'] < max_segments * 2 and fields['deadlineMs'] >= 31000
                        and ENCOUNTERS.tower_destination(suffix)):
                    supports = getattr(pilot, 'supports_fighting_on_contact', None)
                    if supports and supports(source):
                        fields['fightOnContact'] = True
            if talk_to:
                # Every resumed suffix still ends at the original named waypoint.
                fields.update(talkTo=talk_to, expectedUid=expected_uid)
            if value == EXPLORATION_OBJECTIVE:
                fields['requireMeasuredGround'] = True
            state['navigationRequests'] += 1
            result = dispatch('navigation', source, fields, allow_deadline_checkpoint=True)
            if result is unsent_walk:
                retries = state.get('expiredWalkSources', [])
                # Nothing was sent. Re-observe and decide again, including
                # whether an enemy or a different screen has since appeared.
                state['navigationRequests'] -= 1
                state['expiredWalkSources'] = [*retries, source['frameId']]
                save()
                continue
            interrupted_navigation = None
            terminal = state['records'][-1]
            if isinstance(result, dict) and 'interruptedWalk' in result:
                # submit validated the contact frames and cursor against this suffix.
                state['nextWaypointIndex'] += result['interruptedWalk']['nextWaypointIndex']
                interrupted_navigation = terminal['request']['id']
                if not record_rotation(result):
                    break
                continue
            if direct_ground and terminal['receipt']['status']=='completed':
                proof = result.get('worldArrival') if isinstance(result,dict) else None
                if proof is not None:
                    last=suffix[-1]
                    field=terminal['observation']
                    if (result.get('status')!='arrived' or result.get('nextWaypointIndex')!=len(suffix)
                            or continuous_ground!='world' or not isinstance(proof,dict) or proof.get('session')!=pilot.session
                            or proof.get('waypoint')!=last or type(proof.get('arrivalFrameId')) is not int
                            or type(proof.get('confirmedFrameId')) is not int or not terminal['request']['expectedFrameId']
                            < proof['arrivalFrameId'] < proof['confirmedFrameId'] < field['frameId']):
                        raise RouteError('Independent terminal capture did not verify the continuous world arrival.')
                    # An awning can enter the last image after the native arrival pair.
                    # Keep only the approach progress. The ordinary loop can then
                    # look down and verify the last waypoint before requesting F.
                    now_ms = clock_ms()
                    if (guild_walk and not state.get('obscuredCounter') and monotonic() + 14 < deadline
                            and at_guild_counter(field, last)
                            and not continuous_ground_ready(field, pilot.session, expected_uid, now_ms)
                            and grid_relook_ready(field, pilot.session, expected_uid, last, now_ms)):
                        state.update(nextWaypointIndex=len(points)-1,
                                     obscuredCounter=dict(proof, interruptedAt=field['frameId']))
                        save()
                        continue
                    field = confirm_arrival_field(field, last, state, terminal['receipt'])
                    state['worldArrival']=dict(proof, terminalFrameId=field['frameId'])
                elif not protected_inventory(result):
                    raise RouteError('Continuous navigation must end on a verified field arrival or protected inventory.')
            if terminal['receipt']['status'] != 'completed':
                if reinspection_checkpoint(result, terminal['request'], terminal['receipt']):
                    # The native cursor preserves progress. Start from a new measured scene.
                    if result.get('reason') in ('Minimap position not confirmed while stationary','Travel view obscured before first step'):
                        state['positionRecheck'] = dict(reason=result['reason'], requestId=terminal['request']['id'],
                            pauseFrameId=terminal['receipt']['frameId'], nextWaypointIndex=state['nextWaypointIndex'])
                        save()
                    if result.get('reason') in ('Enemy observed during exploration',
                                                 'Ground enemy scan did not establish clear ground'):
                        interrupted_navigation = terminal['request']['id']
                    if result.get('reason') == 'Clear ground capture expired after passive refresh':
                        checkpoint = dict(requestId=terminal['request']['id'],
                            nextWaypointIndex=state['nextWaypointIndex'], frames=result['passiveGroundRefreshFrames'])
                        state['groundRefreshCheckpoint'] = checkpoint
                        state.setdefault('groundRefreshCheckpoints', []).append(checkpoint)
                        save()
                    if result.get('reason') == 'Enemy observed during exploration':
                        unresolved_field_threat = True
                    inspect_after_encounter = True
                    last_phase = 'navigation'
                    continue
                if value == EXPLORATION_OBJECTIVE:
                    pilot.deadline_resume(dict(objective=value, waypoints=points), start,
                        terminal['receipt'], terminal['request'])
                    inventory_navigation = value
                last_phase = 'navigation'
                emit(json.dumps(dict(status='deadlineCheckpoint', nextWaypointIndex=state['nextWaypointIndex'],
                    requestId=terminal['request']['id'])))
                continue
            handoff = isinstance(result, dict) and result.get('localHandoff') is True
            navigation = result.get('navigation') if handoff else result
            cursor = navigation.get('nextWaypointIndex') if isinstance(navigation, dict) else None
            if type(cursor) is not int or not 0 <= cursor <= len(suffix):
                raise RouteError('Native navigation checkpoint is missing or inconsistent.')
            if handoff:
                if (result.get('status') != 'completed' or result.get('outcome') != 'objective_completed'
                        or navigation.get('status') != 'stopped' or navigation.get('reason') != 'Enemy acquired'
                        or cursor >= len(suffix)):
                    raise RouteError('Native local combat handoff is not a completed encounter.')
                state['handoffs'] += 1
                authorized_objectives = [objective, *continuation_objectives]
                journal_resume, last_phase = True, 'combat'
            elif navigation.get('status') != 'arrived' or cursor != len(suffix):
                raise RouteError('Navigation did not establish an arrival or supported handoff.')
            else:
                last_phase = 'navigation'
            state['nextWaypointIndex'] += cursor
            emit(json.dumps(dict(status='checkpoint', nextWaypointIndex=state['nextWaypointIndex'],
                nativeCombatHandoff=handoff, requestId=terminal['request']['id'])))
            save()
            if not handoff:
                finish_arrival()
                break
        else:
            raise RouteError('Original controller deadline reached.')
        if state['status'] == 'arrived' and continuous_ground == 'park' and monotonic() < deadline:
            maintain = getattr(pilot, 'maintain_while_parked', None)
            if maintain:
                state['receiptMaintenance'] = maintain()
    except (OSError, ValueError, RuntimeError) as error:
        state.update(status='pending' if state['pending'] is not None else 'stopped', reason=str(error))
    finally:
        if state['status'] in ('waiting', 'stopped'):
            protect_failed_exit()
        state['finishedAt'] = int(clock_ms())
        save()
    return state


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('route', type=Path, help='JSON file containing objective and ordered waypoints')
    parser.add_argument('--session', required=True)
    parser.add_argument('--deadline-ms', type=int, default=MAX_DEADLINE_MS)
    parser.add_argument('--max-segments', type=int, default=MAX_SEGMENTS)
    parser.add_argument('--root', type=Path, default=ROOT, help=argparse.SUPPRESS)
    parser.add_argument('--controller', action='store_true', help='Replan settled navigation/combat/dialogue phases from fresh evidence')
    parser.add_argument('--app-dir', type=Path, help='Exact already-running BetterGI application; controller mode never starts it')
    parser.add_argument('--process-id', type=int)
    parser.add_argument('--expected-windows-session-id', type=int)
    parser.add_argument('--expected-uid', help='Exact 9- or 10-digit game UID to retain across phases')
    parser.add_argument('--progress', type=Path, help='New progress JSON; an existing or pending run is never replayed')
    parser.add_argument('--continue-from-progress', type=Path,
                        help='Reuse an exact completed exploration pause on the same pilot; otherwise refresh the field normally')
    parser.add_argument('--continuous-ground', choices=('world','park'), help=argparse.SUPPRESS)
    parser.add_argument('--allow-field-combat', action='store_true',
                        help='Engage up to three measured enemies during exploration and resume from fresh field evidence')
    parser.add_argument('--allow-dialogue', action='store_true', help='Permit the existing bounded recognized-dialogue mission')
    parser.add_argument('--continue-objective', action='append', default=[], help='Explicit objective allowed after a completed encounter/dialogue')
    parser.add_argument('--stop-file', action='append', type=Path, default=[], help='Additional caller STOP file')
    args = parser.parse_args()
    try:
        if args.controller:
            if (args.app_dir is None or args.progress is None or args.progress.exists()
                    or type(args.process_id) is not int or args.process_id <= 0
                    or type(args.expected_windows_session_id) is not int or args.expected_windows_session_id <= 1
                    or args.expected_uid is None):
                raise RouteError('Controller mode requires explicit app/PID/RDP session/account and a new progress path.')
            if args.progress.resolve().is_relative_to((args.app_dir / 'User/JsScript/ActOnePilot').resolve()):
                raise RouteError('Progress must be outside the native pilot protocol directory.')
            stops = [args.progress.parent / 'STOP', args.progress.with_suffix('.STOP'),
                     args.app_dir / 'User/JsScript/ActOnePilot/STOP', *args.stop_file]
            pilot = GuardedPilot(args.app_dir, args.session, args.process_id, args.expected_windows_session_id, stops,
                                 continuous=args.continuous_ground is not None)
            try:
                report = run_controller(pilot, read(args.route), args.progress, args.expected_uid,
                    allow_dialogue=args.allow_dialogue, allow_field_combat=args.allow_field_combat,
                    continuation_objectives=args.continue_objective,
                    continue_from_progress=args.continue_from_progress, continuous_ground=args.continuous_ground,
                    max_segments=args.max_segments, deadline_ms=args.deadline_ms)
            finally:
                pilot.close()
            print(json.dumps(dict(status=report['status'], nextWaypointIndex=report['nextWaypointIndex'],
                progress=str(args.progress), reason=report.get('reason'))))
            if report['status'] != 'arrived':
                raise SystemExit(2)
            return
        if args.continue_from_progress is not None:
            raise RouteError('--continue-from-progress requires controller mode.')
        outcome = run_route(args.root, read(args.route), args.session,
                            max_segments=args.max_segments, deadline_ms=args.deadline_ms)
    except (OSError, json.JSONDecodeError, RouteError) as exc:
        raise SystemExit(str(exc)) from exc
    if outcome != 'arrived':
        raise SystemExit(2)


if __name__ == '__main__':
    main()


