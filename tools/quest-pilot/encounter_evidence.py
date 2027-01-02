"""Archive receipt-selected native encounter captures while an owned route leg is current."""
import hashlib
import json
import math
from pathlib import Path
import tempfile
import zlib


MAX_FRAMES = 16
MAX_BYTES = 32 * 1024 * 1024
MAX_JSON = 1024 * 1024
MAX_ISSUES = 16


def _read_native(root, path, budget):
    """Read one immutable native file below the validated pilot root, within the byte budget."""
    if path.resolve(strict=True) != path or not path.is_relative_to(root) or not path.is_file():
        raise ValueError('unexpected native file location')
    expected_size = path.stat().st_size
    if expected_size <= 0 or expected_size > budget:
        raise ValueError('file is empty or exceeds the byte budget')
    with path.open('rb') as handle:
        content = handle.read(expected_size + 1)
    if len(content) != expected_size:
        raise ValueError('file size changed during capture')
    return content


def _is_png(picture):
    """Check PNG chunk lengths and CRCs before presenting an image as reproducible evidence."""
    if not picture.startswith(b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR'):
        return False
    view = memoryview(picture)
    pos = 8
    image_data = False
    while pos + 12 <= len(view):
        size = int.from_bytes(view[pos:pos + 4], 'big')
        end = pos + 8 + size
        if end + 4 > len(view) or zlib.crc32(view[pos + 4:end]) != int.from_bytes(view[end:end + 4], 'big'):
            return False
        kind = view[pos + 4:pos + 8]
        if kind == b'IDAT' and size:
            image_data = True
        if kind == b'IEND':
            return image_data and size == 0 and end + 4 == len(view)
        pos = end + 4
    return False


def tower_destination(points):
    """Recognize the surveyed endpoint on the patrol's watchtower approach."""
    if not isinstance(points, list) or not 1 <= len(points) <= 4 or not isinstance(points[-1], dict):
        return False
    p = points[-1]
    return (p.get('map') == 'Teyvat' and all(type(p.get(k)) in (float, int) for k in ('x', 'y'))
            and math.hypot(p['x'] + 1178.748, p['y'] - 2208.9365) <= 0.1)


HILL_CAMP = dict(map='Teyvat', x=-1478.27, y=2195.04)


def hill_camp_destination(points):
    """Does this walk end in front of the Thousand Winds hut?"""
    return (isinstance(points, list) and 1 <= len(points) <= 4
            and points[-1] == HILL_CAMP)


def combat_destination(points):
    """Walks with a known approach for drawing a weapon on first sight."""
    return tower_destination(points) or hill_camp_destination(points)


def direct_tower_contact(request, receipt):
    """Return the first sighting when the fight started before Kaeya could take a step."""
    contact, duration = request.get('expectedFrameId'), request.get('deadlineMs')
    result = (receipt.get('details') or {}).get('result') or {}
    if (request.get('resumeAfterTower') is True and request.get('groundHandoff') == 'world'
            and request.get('mission') == receipt.get('mission') == 'questStep'
            and request.get('step') == 'actTwoFieldCombat' and 'interruptedWalk' not in result
            and request.get('id') == receipt.get('id') and request.get('session') == receipt.get('session')
            and request.get('objective') == 'Explore for Adventure Rank' and 'talkTo' not in request
            and type(duration) is int and 31000 <= duration <= 35000
            and result.get('entryScene') == request.get('entryScene') == 'world'
            and result.get('status') == receipt.get('status') == 'stopped'
            and type(contact) is int and contact > 0 and type(result.get('entryFrameId')) is int
            and result['entryFrameId'] == contact + 1 and tower_destination(request.get('waypoints'))
            and len(request['waypoints']) == 1):
        return contact
    return None


def camp_interruption(request, receipt):
    """Require one scoped walk with a hostile contact followed by combat's own entry image."""
    result = (receipt.get('details') or {}).get('result')
    walk = result.get('interruptedWalk') if isinstance(result, dict) else None
    return (isinstance(walk, dict)
            and request.get('mission') == receipt.get('mission') == 'navigation'
            and request.get('fightOnContact') is True and request.get('groundHandoff') in ('world', 'park')
            and request.get('objective') == 'Explore for Adventure Rank' and 'talkTo' not in request
            and request.get('requireMeasuredGround') is True and combat_destination(request.get('waypoints'))
            and request.get('id') == receipt.get('id') and request.get('session') == receipt.get('session')
            and result.get('status') == receipt.get('status') == walk.get('status') == 'stopped'
            and type(request.get('deadlineMs')) is int and 31000 <= request['deadlineMs'] <= 45000
            and type(walk.get('nextWaypointIndex')) is int
            and 0 <= walk['nextWaypointIndex'] < len(request['waypoints'])
            and walk.get('reason') == 'Enemy observed during exploration'
            and result.get('entryScene') == 'world'
            and all(type(n) is int for n in (request.get('expectedFrameId'), walk.get('fieldFrameId'),
                                               result.get('entryFrameId'), receipt.get('frameId')))
            and request['expectedFrameId'] < walk['fieldFrameId'] == result['entryFrameId'] - 1
            and result['entryFrameId'] < receipt['frameId'])


def field_combat(request, receipt):
    """Recognize the two ways the route asks BetterGI to fight a field encounter."""
    if request.get('mission') == 'questStep':
        return request.get('step') == 'actTwoFieldCombat'
    return camp_interruption(request, receipt)


def tower_turn(request, receipt):
    """Find the shot that defeated the archer, including after melee rotations."""
    result = (receipt.get('details') or {}).get('result') or {}
    tower = result.get('gateTower') or {}
    chunks = result.get('chunks')
    if tower.get('assessment') != 'defeat' or not isinstance(chunks, list) or not 1 <= len(chunks) <= 6:
        return None
    if len(chunks) == 1:
        return chunks[0]  # Existing single-shot archives predate the combined fight.

    # The one aimed volley must follow every returned melee action. Neither
    # a missing rotation nor a melee reward can establish the archer's defeat.
    events = receipt['details'].get('inputEvents') or []
    attacks = [e for e in events if e.get('type') == 'actTwoNativeCombat']
    if len(attacks) != len(chunks) or receipt.get('id') != request.get('id'):
        return None
    frame, clock = request.get('expectedFrameId'), request.get('createdAt')
    if type(frame) is not int or type(clock) is not int:
        return None
    for i, (chunk, event) in enumerate(zip(chunks, attacks)):
        if not isinstance(chunk, dict) or chunk.get('actionId') != f"{request.get('id')}:rotation:{i}":
            return None
        if (chunk.get('aim') is not None) != (i == len(chunks) - 1):
            return None
        before, after = chunk.get('beforeFrameId'), chunk.get('afterFrameId')
        start, end = chunk.get('startedAt'), chunk.get('finishedAt')
        pressed, returned = event.get('startedAt'), event.get('finishedAt')
        if not all(type(n) is int for n in (before, after, start, end, pressed, returned)):
            return None
        if not (frame <= before < after and clock <= start <= pressed < returned <= end):
            return None
        if event.get('frameId') != before or event.get('actionId') != chunk['actionId']:
            return None
        if chunk.get('nativeReturned') is not True or event.get('nativeReturned') is not True:
            return None
        frame, clock = after, end

    last = chunks[-1]
    if last['afterFrameId'] == tower.get('impactFrameId') and isinstance(last['aim'], dict) and last['aim'].get('shots'):
        return last
    return None


def checkpoint_images(request, receipt):
    """Select the original field captures that establish arrival at a walking checkpoint."""
    session = request['session']
    result = receipt['details']['result']
    arrival = result.get('worldArrival')

    if arrival:
        if ('arrivalBeforePause' in result or arrival['session'] != session
                or arrival['waypoint'] != request['waypoints'][-1]
                or not request['expectedFrameId'] < arrival['arrivalFrameId'] < arrival['confirmedFrameId']):
            raise ValueError('No settled arrival at checkpoint.')
        return [arrival['confirmedFrameId']]

    pause = result.get('pauseProof')
    if (not pause or pause['session'] != session or pause['kind'] != 'inventory'
            or pause['verified'] is not True
            or not request['expectedFrameId'] < pause['sourceFrameId'] < pause['pauseFrameId'] <= receipt['frameId']):
        raise ValueError('No measured position before inventory.')
    if 'arrivalBeforePause' not in result:
        return [pause['sourceFrameId']]

    # An enemy or a torch flicker can send Kaeya to inventory after
    # he arrives. The native receipt still identifies both clear views.
    before = result['arrivalBeforePause']
    pair = before['frames']
    if (request.get('groundHandoff') != 'world' or result['nextWaypointIndex'] != len(request['waypoints'])
            or not isinstance(pair, list) or len(pair) != 2
            or not all(type(n) is int for n in (*pair, before['interruptedAt']))
            or not request['expectedFrameId'] < pair[0] < pair[1] < before['interruptedAt'] <= pause['sourceFrameId']):
        raise ValueError('Arrival pair does not precede the inventory pause.')
    return pair


def _selected(request, receipt, rewards, *, walking_lap=False):
    """Select bounded combat action pairs, verified reward evidence and named dialogue transitions."""
    result = receipt['details']['result']
    contact = direct_tower_contact(request, receipt)
    if contact is not None:
        yield 'camp-contact', contact
        yield 'camp-entry', result['entryFrameId']
    elif camp_interruption(request, receipt):
        yield 'camp-contact', result['interruptedWalk']['fieldFrameId']
        yield 'camp-entry', result['entryFrameId']
    elif request['mission'] == 'navigation':
        if receipt['status'] == 'completed' and result.get('status') == 'arrived':
            place = 'hill-camp' if hill_camp_destination(request.get('waypoints')) else 'bridge-midpoint'
            for number in checkpoint_images(request, receipt):
                yield place, number
        return
    if request['mission'] == 'dialogue':
        if result.get('talkTo', request['talkTo']) != request['talkTo']:
            raise ValueError('dialogue speaker differs from request')
        for role, key in [('npc-selected', 'interactionFrameId'), ('npc-greeting', 'greetingFrameId'),
                          ('npc-menu', 'menuFrameId'),
                          ('npc-world-return', 'worldFrameId')]:
            if result.get(key) is not None:
                yield role, result[key]
        farewell = result.get('farewell')
        if isinstance(farewell, dict) and farewell.get('frameId') is not None:
            yield 'npc-farewell', farewell['frameId']
        return
    if result.get('nativeAttempted') is not True:
        return
    # Save the overall pair and proven reward before spending space on individual rotations.
    for role, key in [('combat-before', 'beforeFrameId'), ('combat-after', 'afterFrameId')]:
        if result.get(key) is not None:
            yield role, result[key]
    volley = tower_turn(request, receipt)
    rewarded_attack = volley or result
    if volley and len(result['chunks']) > 1:
        yield 'tower-before', volley['beforeFrameId']
        yield 'tower-impact', volley['afterFrameId']
    if volley and result.get('clearAfterTower'):
        yield 'tower-road', receipt['frameId']
    if (result.get('gateTower') or {}).get('assessment') == 'defeat' and (result.get('pauseProof') or {}).get('verified'):
        yield 'tower-pause-source', result['pauseProof']['sourceFrameId']
    for reward in rewards:
        if reward.get('requestId') == request['id']:
            if reward.get('attackFrameId') != rewarded_attack.get('beforeFrameId') or not isinstance(reward.get('rewardText'), str):
                raise ValueError('reward differs from the combat request')
            yield 'combat-reward', reward['rewardFrameId']
    for i, chunk in enumerate(result.get('chunks', [])[:8]):
        if chunk.get('nativeReturned') is True and chunk.get('actionId') == f"{request['id']}:rotation:{i}":
            # A fight at the hut ran the lap out of space before he made it
            # back. We need the first rotation to establish that the EXP is
            # new. Also keep every bow shot, including its sight and impact.
            # Leave out intermediate sword swings to make room for the walk.
            if walking_lap and i > 0 and not chunk.get('aim'):
                continue
            for role, key in [('before', 'beforeFrameId'), ('after', 'afterFrameId')]:
                if chunk.get(key) is not None:
                    yield f'rotation-{i}-{role}', chunk[key]
            aim = chunk.get('aim') or {}
            samples, shots = aim.get('samples') or [], aim.get('shots') or []
            if samples and shots:
                yield f'rotation-{i}-bow-sight', samples[0]['frameId']
                for n, shot in enumerate(shots[:3]):
                    yield f'rotation-{i}-bow-release-{n+1}', shot['frameId']


class EncounterArchive:
    """Maintain one byte and frame budget across every leg of a launcher instance."""

    def __init__(self, pilot, output, command, save_manifest, *, gate_circuit=False, crossing_legs=()):
        self.pilot = pilot.resolve(strict=True)
        self.output = output.resolve(strict=True)
        self.command = command
        self.crossing_legs = crossing_legs
        self.save_manifest = save_manifest
        self.revision = 0
        self.persisted = -1
        # Two bounded budgets let one test retain melee, archery and the later NPC exchange.
        scale = 2 if gate_circuit else 1
        self.summary = dict(maxFrames=MAX_FRAMES*scale, maxBytes=MAX_BYTES*scale, bytes=0, frames=[], issues=[], skipped=0)
        self.saved = {}
        self.reviewed = {}
        self.last_snapshot = None

    def issue(self, leg, reason, request_id=None, frame_id=None):
        """Limit diagnostic size even when many retained files have already expired."""
        self.revision += 1
        self.summary['skipped'] += 1
        if len(self.summary['issues']) < MAX_ISSUES:
            self.summary['issues'].append(dict(leg=leg, requestId=request_id, frameId=frame_id, reason=str(reason)[:180]))

    def poll(self, progress, session, leg):
        """Sample only changes to this leg's progress, including its last publication before retirement."""
        try:
            info = progress.stat()
            snapshot = (leg, info.st_size, info.st_mtime_ns)
            if self.last_snapshot == snapshot:
                return
            if info.st_size > 32 * 1024 * 1024:
                raise ValueError('canonical progress exceeds evidence reader limit')
            with progress.open('rb') as handle:
                content = handle.read(info.st_size + 1)
            if len(content) != info.st_size:
                return
            report = json.loads(content)
            self.last_snapshot = snapshot
            self.capture_leg(report, session, leg)
            if self.revision != self.persisted:
                manifest = self.output / 'encounter-evidence.json'
                if any(p.resolve() != p for p in (manifest, manifest.with_name(manifest.name + '.tmp'))):
                    raise ValueError('unexpected evidence manifest location')
                self.save_manifest(manifest, self.summary)
                self.persisted = self.revision
        except FileNotFoundError:
            pass  # The controller has yet to publish its first progress file.
        except Exception as exc:
            self.issue(leg, exc)

    def capture_leg(self, report, session, leg):
        """Join only settled, scoped requests from this worker's own native session."""
        if report.get('session') != session:
            self.issue(leg, 'route session mismatch')
            return
        for record in report.get('records', []):
            rid = None
            try:
                req = record['request']
                if not (req.get('mission') == 'navigation' and leg in self.crossing_legs
                        or req.get('mission') == 'dialogue' and req.get('talkTo')
                        or field_combat(req, record.get('receipt') or {})
                        or req.get('mission') == 'questStep' and req.get('step') == 'actTwoNativeCombat'):
                    continue
                if req.get('session') != session:
                    raise ValueError('request session differs from route session')
                receipt_path = self.command.request_receipt_path(self.pilot, session, req['id'])
                rid = req['id']  # Validated generated identifier; safe to include in diagnostics.
                rewards = [r for r in report.get('fieldCombatRewards', []) if r.get('requestId') == rid]
                reward_frames = tuple(r.get('rewardFrameId') for r in rewards)
                if self.reviewed.get((leg, rid)) == reward_frames:
                    continue
                self.reviewed[(leg, rid)] = reward_frames
                receipt = record['receipt']
                self.command.validate_terminal_receipt(req, receipt, record['observation'])
                if receipt['status'] == 'rejected':
                    continue
                raw = _read_native(self.pilot, receipt_path, MAX_JSON)
                if json.loads(raw) != receipt:
                    raise ValueError('immutable native receipt differs from route record')
                digest = hashlib.sha256(raw).hexdigest()
                for role, frame in _selected(req, receipt, rewards, walking_lap=bool(self.crossing_legs)):
                    try:
                        if type(frame) is not int or type(req.get('expectedFrameId')) is not int or not (
                                req['expectedFrameId'] < frame <= receipt['frameId']):
                            raise ValueError('frame outside request and receipt interval')
                        context = dict(leg=leg, role=role, requestId=rid, receiptSha256=digest)
                        if role == 'combat-reward':
                            context['rewardText'] = next(r['rewardText'] for r in rewards if r['rewardFrameId'] == frame)
                        if req['mission'] == 'dialogue':
                            context['talkTo'] = req['talkTo']
                        self._capture(session, frame, context)
                    except (OSError, ValueError, RuntimeError, TypeError, KeyError) as exc:
                        self.issue(leg, exc, rid, frame if type(frame) is int else None)
            except (OSError, ValueError, RuntimeError, TypeError, KeyError, AttributeError) as exc:
                self.issue(leg, exc, rid)

    def _capture(self, session, frame, context):
        """Archive a verified original pair atomically and attach every role supported by that pair."""
        key = (session, frame)
        if key in self.saved:
            entry, reward_rows = self.saved[key]
            if 'rewardText' in context and context['rewardText'] not in reward_rows:
                raise ValueError('reward text missing from native observation')
            if context not in entry['uses']:
                entry['uses'].append(context)
                self.revision += 1
            return
        if len(self.saved) >= self.summary['maxFrames']:
            raise ValueError('launcher frame budget reached')
        source = self.command.observation_path(self.pilot, session, frame)
        budget = self.summary['maxBytes'] - self.summary['bytes']
        observation = _read_native(self.pilot, source, min(MAX_JSON, budget))
        data = json.loads(observation)
        image_source = source.with_suffix('.png')
        stamp = data['hud']['captureStamp']
        if (data.get('session') != session or type(data.get('frameId')) is not int or data['frameId'] != frame
                or data.get('screenshotPath') != image_source.relative_to(self.pilot).as_posix()
                or stamp.get('session') != session or type(stamp.get('frameId')) is not int
                or stamp['frameId'] != frame or stamp.get('source') != 'game-capture-start'):
            raise ValueError('native observation, capture stamp or screenshot path mismatch')
        reward_rows = {row['text'] for row in data.get('ocr', []) if 0 <= row.get('x', -1) < 650
                       and 300 < row.get('y', -1) < 850 and 'character exp' in row['text'].lower()}
        if 'rewardText' in context and context['rewardText'] not in reward_rows:
            raise ValueError('reward text missing from native observation')
        picture = _read_native(self.pilot, image_source, budget - len(observation))
        if not _is_png(picture):
            raise ValueError('native image has invalid PNG chunks')
        folder = self.output / 'encounters' / session / source.stem
        if folder.resolve() != folder:
            raise ValueError('unexpected archive location')
        folder.parent.mkdir(parents=True, exist_ok=True)
        # Publish both files as a single directory, or clean up the private temporary pair on failure.
        with tempfile.TemporaryDirectory(dir=folder.parent) as temporary:
            pair = Path(temporary) / 'pair'
            pair.mkdir()
            (pair / source.name).write_bytes(observation)
            (pair / image_source.name).write_bytes(picture)
            pair.rename(folder)
        entry = dict(session=session, frameId=frame, uses=[context],
                     json=(folder / source.name).relative_to(self.output).as_posix(),
                     png=(folder / image_source.name).relative_to(self.output).as_posix(),
                     jsonSha256=hashlib.sha256(observation).hexdigest(), pngSha256=hashlib.sha256(picture).hexdigest())
        self.summary['bytes'] += len(observation) + len(picture)
        self.summary['frames'].append(entry)
        self.saved[key] = (entry, reward_rows)
        self.revision += 1
