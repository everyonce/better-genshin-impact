import importlib.util
import copy
import json
import subprocess
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

SCRIPT = Path(__file__).resolve().parents[2] / 'tools' / 'quest-pilot' / 'act-one-route.py'
spec = importlib.util.spec_from_file_location('act_one_route', SCRIPT)
route_tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(route_tool)
command_spec = importlib.util.spec_from_file_location('route_test_command', SCRIPT.with_name('act-one-command.py'))
command_tool = importlib.util.module_from_spec(command_spec)
command_spec.loader.exec_module(command_tool)


class FakeClock:
    def __init__(self, root, on_poll=None):
        self.root = root
        self.value = 0.0
        self.on_poll = on_poll
        self.handled = set()

    def monotonic(self):
        return self.value

    def sleep(self, seconds):
        self.value += seconds
        if self.on_poll is None:
            return
        request = json.loads((self.root / 'request.json').read_text(encoding='utf-8'))
        if request['id'] in self.handled:
            return
        self.handled.add(request['id'])
        self.on_poll(request)


class LeavingTheLedgeTests(unittest.TestCase):
    """A slime can jump from above Kaeya to below the field of view."""

    def test_look_even_if_we_cannot_yet_count_the_enemies(self):
        view = controller_scene(objective='')
        view['map'].update(x=-1128.66, y=2049.06)
        record_ground_scan(view)
        hud = view['hud']
        hud['health'].update(current=3900, max=4015)
        hud['enemyBarObservation'].update(candidateCount=188, state='overloaded')
        hud['cameraInsideCharacter'] = dict(hud['captureStamp'])

        def can_see_the_cape():
            return route_tool.inside_kaeya(view, view['session'], '693306810', view['timestamp'])

        self.assertTrue(can_see_the_cape())
        hud['cameraInsideCharacter']['capturedAt'] -= 1
        self.assertFalse(can_see_the_cape())

    def test_look_over_the_grass(self):
        view = controller_scene(objective='')
        view['map'].update(x=-1498.5, y=2177.4, cameraAngle=292)
        record_ground_scan(view)
        h = view['hud']
        h['health'].update(current=4015, max=4015)
        h['enemyBarObservation'].update(candidateCount=1, state='ambiguous',
                                        reason='unanchored_bar_shaped_components')
        dot = dict(x=947.5, y=307.5, width=3, height=3, rectangularity=1)
        h['enemyBarDiagnostic'] = dict(fieldCandidates=[dot])
        label = next(r['text'] for r in view['ocr'] if r['text'].startswith('UID:'))
        args = (view, view['session'], label.removeprefix('UID:').strip(), view['timestamp'])
        self.assertTrue(route_tool.can_clear_camera(*args))
        h['enemyBarObservation']['capturedAt'] -= 1
        self.assertFalse(route_tool.can_clear_camera(*args))

    def test_find_the_slime_again(self):
        view = controller_scene(objective='')
        view['map'].update(x=-1128.66, y=2049.06, cameraAngle=4)
        record_ground_scan(view)
        hud = view['hud']
        hud['health'].update(current=4002, max=4015)
        hud['enemyBarObservation'].update(
            candidateCount=1, state='ambiguous', reason='unanchored_bar_shaped_components')
        diamond = dict(hud['captureStamp'], x=991.5, y=933, warning='enemy-below')
        hud['enemyBarDiagnostic'] = dict(fieldCandidates=[diamond])

        def phase():
            step, _ = route_tool.route_phase(
                view, '693306810', [route_tool.EXPLORATION_OBJECTIVE], allow_dialogue=False,
                journal_resume=False, now_ms=view['timestamp'], allow_field_combat=True)
            return step

        self.assertEqual(phase(), 'fieldCombat')
        diamond['frameId'] -= 1
        self.assertEqual(phase(), 'wait')


class TowerRoadTests(unittest.TestCase):
    """The minimap didn't scroll after the last sidestep. Reopening revealed Kaeya was there."""

    def view(self, i, x=-1181.0566, y=2207.9102):
        frame = controller_scene(objective=route_tool.EXPLORATION_OBJECTIVE)
        frame.update(session='local', frameId=i, timestamp=i*1000,
                     map=dict(map='Teyvat', x=x, y=y, cameraAngle=293.5))
        record_ground_scan(frame)
        return frame

    def setUp(self):
        self.frames = {i: self.view(i) for i in (750, 751, 752)}
        self.uid = self.frames[750]['ocr'][0]['text'].split()[-1]
        self.fresh = self.view(759, -1180.15, 2208.31)
        point = dict(map='Teyvat', x=-1178.748, y=2208.937)
        self.request = dict(waypoints=[point])
        self.result = dict(reason='No progress along road', nextWaypointIndex=0,
            sideSteps=[dict(waypoint=point, steps=[dict(to=751, **{'from': 750})])],
            pauseProof=dict(sourceFrameId=752))
        self.events = [dict(type='key', key='VK_A', frameId=750, durationMs=250),
                       dict(type='key', key='VK_B', frameId=752)]
        self.receipt = dict(frameId=754, details=dict(inputEvents=self.events))

    def inspect(self):
        return route_tool.unmeasured_tower_arrival(
            self.request, self.receipt, self.result, 'local', self.uid, self.frames.__getitem__)

    def arrived(self, now=759010):
        return route_tool.tower_arrival_after_reopen(self.frames[750], self.fresh, 'local', self.uid, now)

    def test_reentered_at_the_waypoint(self):
        self.assertIs(self.inspect(), self.frames[750])
        self.assertTrue(self.arrived())

    def test_still_blocked(self):
        self.assertIsNotNone(self.inspect())
        self.fresh['map'] = self.frames[752]['map']
        self.assertFalse(self.arrived())

    def test_any_unexpected_last_movement_disallows_reopen(self):
        self.events.insert(1, dict(type='key', key='VK_W', frameId=752))
        self.assertIsNone(self.inspect())

    def test_missing_pause_source(self):
        del self.frames[752]
        self.assertIsNone(self.inspect())

    def test_only_the_original_tower_destination(self):
        self.request['waypoints'][0]['x'] -= 1
        self.assertIsNone(self.inspect())

    def test_allow_neither_damage_nor_a_different_account(self):
        self.fresh['hud']['health']['current'] -= 1
        self.assertFalse(self.arrived())
        self.frames[751]['ocr'] = []
        self.assertIsNone(self.inspect())

    def test_known_threat(self):
        self.frames[751]['hud']['enemyBarObservation']['state'] = 'present'
        self.assertIsNone(self.inspect())

    def test_old_scene_or_wrong_session(self):
        self.assertFalse(self.arrived(now=800000))
        self.fresh['session'] = 'other'
        self.assertFalse(self.arrived())


class ActOneRouteResumeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.session = 'session-5-test'
        self.waypoints = [
            {'map': 'Teyvat', 'x': -1200, 'y': 2200},
            {'map': 'Teyvat', 'x': -1180, 'y': 2240},
            {'map': 'Teyvat', 'x': -1160, 'y': 2280},
        ]
        self.route = {'objective': 'Go to Mondstadt', 'waypoints': self.waypoints}
        self.write_observation(1)

    def tearDown(self):
        self.temp.cleanup()

    def write_observation(self, frame):
        (self.root / 'observation.json').write_text(json.dumps({'session': self.session, 'frameId': frame}), encoding='utf-8')

    def write_receipt(self, request, status, result, frame):
        self.write_observation(frame)
        receipt = {'session': self.session, 'id': request['id'], 'mission': 'navigation', 'status': status,
                   'frameId': frame, 'details': {'result': result}}
        (self.root / 'receipt.json').write_text(json.dumps(receipt), encoding='utf-8')

    def test_pending_existing_request_is_refused_before_any_write(self):
        previous = {'id': 'already-running', 'session': self.session, 'mission': 'navigation'}
        (self.root / 'request.json').write_text(json.dumps(previous), encoding='utf-8')
        (self.root / 'receipt.json').write_text(json.dumps({'id': 'already-running', 'session': self.session,
                                                             'mission': 'navigation', 'status': 'started'}), encoding='utf-8')
        with mock.patch.object(route_tool, 'atomic', wraps=route_tool.atomic) as write_request:
            with self.assertRaises(route_tool.RouteError):
                route_tool.run_route(self.root, self.route, self.session, emit=lambda _: None)
        self.assertEqual(write_request.call_count, 0)
        self.assertEqual(json.loads((self.root / 'request.json').read_text()), previous)

    def test_matching_terminal_prior_request_allows_new_route(self):
        previous = {'id': 'already-finished', 'session': self.session, 'mission': 'navigation'}
        (self.root / 'request.json').write_text(json.dumps(previous), encoding='utf-8')
        (self.root / 'receipt.json').write_text(json.dumps({'id': 'already-finished', 'session': self.session,
                                                             'mission': 'navigation', 'status': 'completed'}), encoding='utf-8')

        def on_poll(request):
            self.write_receipt(request, 'completed', {'status': 'arrived',
                                                       'nextWaypointIndex': len(request['waypoints'])}, 2)

        clock = FakeClock(self.root, on_poll)
        with mock.patch.object(route_tool, 'atomic', wraps=route_tool.atomic) as write_request:
            result = route_tool.run_route(self.root, self.route, self.session, deadline_ms=1000,
                                          monotonic=clock.monotonic, sleep=clock.sleep, emit=lambda _: None)
        self.assertEqual(result, 'arrived')
        self.assertEqual(write_request.call_count, 1)
    def test_deadline_checkpoint_resumes_exact_remaining_sequence_with_fresh_id_and_frame(self):
        seen = []

        def on_poll(request):
            seen.append(request)
            if len(seen) == 1:
                self.write_receipt(request, 'failed', {'status': 'stopped', 'reason': 'Navigation deadline reached',
                                                       'nextWaypointIndex': 1}, 2)
            else:
                self.write_receipt(request, 'completed', {'status': 'arrived',
                                                          'nextWaypointIndex': len(request['waypoints'])}, 3)

        clock = FakeClock(self.root, on_poll)
        writes = []
        atomic = route_tool.atomic

        def count_atomic(path, value):
            writes.append(value)
            atomic(path, value)

        output = []
        with mock.patch.object(route_tool, 'atomic', side_effect=count_atomic):
            result = route_tool.run_route(self.root, self.route, self.session, deadline_ms=1000,
                                          monotonic=clock.monotonic, sleep=clock.sleep, emit=output.append)
        self.assertEqual(result, 'arrived')
        self.assertEqual(len(seen), 2)
        self.assertNotEqual(seen[0]['id'], seen[1]['id'])
        self.assertEqual(seen[0]['expectedFrameId'], 1)
        self.assertEqual(seen[1]['expectedFrameId'], 2)
        self.assertEqual(seen[1]['waypoints'], self.waypoints[1:])
        self.assertEqual(len(writes), 2)

    def test_stale_terminal_observation_stops_without_submitting_resume(self):
        def on_poll(request):
            receipt = {'session': self.session, 'id': request['id'], 'mission': 'navigation', 'status': 'failed',
                       'frameId': 2, 'details': {'result': {'status': 'stopped', 'reason': 'Navigation deadline reached',
                                                            'nextWaypointIndex': 1}}}
            (self.root / 'receipt.json').write_text(json.dumps(receipt), encoding='utf-8')
            self.write_observation(1)

        clock = FakeClock(self.root, on_poll)
        output = []
        with mock.patch.object(route_tool, 'atomic', wraps=route_tool.atomic) as write_request:
            with self.assertRaises(route_tool.RouteError):
                route_tool.run_route(self.root, self.route, self.session, deadline_ms=1000,
                                     monotonic=clock.monotonic, sleep=clock.sleep, emit=output.append)
        self.assertEqual(write_request.call_count, 1)

    def test_client_timeout_reports_pending_and_never_replays(self):
        clock = FakeClock(self.root)
        output = []
        with mock.patch.object(route_tool, 'atomic', wraps=route_tool.atomic) as write_request:
            result = route_tool.run_route(self.root, self.route, self.session, deadline_ms=1000,
                                          monotonic=clock.monotonic, sleep=clock.sleep, emit=output.append)
        self.assertEqual(result, 'pending')
        self.assertEqual(write_request.call_count, 1)
        self.assertTrue(any('pending' in line and 'Do not replay' in line for line in output))


    def test_non_deadline_stop_is_terminal_and_never_resumes(self):
        def on_poll(request):
            self.write_receipt(request, 'failed', {'status': 'stopped', 'reason': 'Map coordinates stalled',
                                                   'nextWaypointIndex': 1}, 2)

        clock = FakeClock(self.root, on_poll)
        output = []
        with mock.patch.object(route_tool, 'atomic', wraps=route_tool.atomic) as write_request:
            result = route_tool.run_route(self.root, self.route, self.session, deadline_ms=1000,
                                          monotonic=clock.monotonic, sleep=clock.sleep, emit=output.append)
        self.assertEqual(result, 'stopped')
        self.assertEqual(write_request.call_count, 1)
class ControllerClock:
    """Keep all simulated mission time on one original controller clock."""

    def __init__(self):
        self.value = 100.0

    def monotonic(self):
        return self.value

    def milliseconds(self):
        return int(1_700_000_000_000 + self.value * 1000)

    def advance(self, seconds):
        self.value += seconds


def controller_scene(kind='world', objective='Defeat the nearby hilichurls', *, enemies=False):
    """Use the normal native observation layout, including account and numeric HP."""
    value = {'session': 'route-session', 'frameId': 1, 'timestamp': 0,
             'screenshotPath': 'observations/route-session/frame-0001.png',
             'ocr': [{'text': 'UID: 693306810', 'x': 1720, 'y': 1050}],
             'map': {'map': 'Teyvat', 'x': -1178.0, 'y': 2208.0, 'cameraAngle': 90},
             'hud': {'world': True, 'groundControls': True, 'auto': False,
                     'health': {'current': 900, 'max': 1000}, 'lowHealth': False,
                     'enemyBars': [{'x': 900, 'y': 300, 'width': 100}] if enemies else [],
                     'objectives': [objective]}}
    if kind in ('dialogue', 'journal', 'modal'):
        value['map'] = None
        value['hud'].update(world=False, groundControls=False, health=None)
    if kind == 'dialogue':
        value['hud'].update(auto=True, dialogueReady=True)
        value['ocr'].append({'text': 'Auto', 'x': 45, 'y': 47})
    if kind == 'journal':
        value['hud']['journal'] = True
        value['ocr'].append({'text': 'Going Upon the Breeze', 'x': 130, 'y': 170})
    if kind == 'inventory':
        value['map'] = None
        value['hud'].update(world=False, groundControls=False, health=None,
                            dialogueReady=False, choice=False, journal=False, bigMap=False, climbing=False)
        value['ocr'].extend([
            {'text': 'Food', 'x': 120, 'y': 30, 'width': 90, 'height': 30},
            {'text': 'Inventory capacity 12/2000', 'x': 1500, 'y': 30, 'width': 250, 'height': 30},
            {'text': 'Sweet Madame', 'x': 1400, 'y': 130, 'width': 250, 'height': 40}])
    return value


def measured_guild_fragments():
    """Red highlights recorded while facing the obstructed street from Katheryne."""
    return [
        dict(x=1586.5, y=533.5, width=7, height=13, rectangularity=0),
        dict(x=1449, y=473, width=8, height=8, rectangularity=0.07142857142857142),
        dict(x=1461.5, y=486.5, width=5, height=5, rectangularity=0),
        dict(x=1456.5, y=480.5, width=5, height=5, rectangularity=0.03125),
        dict(x=1162, y=614.5, width=2, height=3, rectangularity=1),
    ]


def record_ground_scan(source):
    """Represent the same-frame measurement produced by an explicit native ground observation."""
    stamp = dict(session=source['session'], frameId=source['frameId'], capturedAt=source['timestamp'])
    hud = source['hud']
    count = len(hud['enemyBars'])
    hud['captureStamp'] = dict(stamp, source='game-capture-start')
    hud['enemyBarObservation'] = dict(stamp, version=1, kind='normal-ground-enemy-observation-v1',
        state='threat' if count else 'clear', candidateCount=count, acceptedCount=count)


class ReplayPilot:
    """Replay serial native-shaped results without any process or input calls."""

    def __init__(self, clock, script=(), source=None):
        self.clock, self.script = clock, list(script)
        self.session, self.pending, self.stop = 'route-session', None, False
        self.source = copy.deepcopy(source or controller_scene())
        self.source['timestamp'] = clock.milliseconds()
        self.calls = []

    def stopped(self):
        return self.stop

    def validate_route(self, route, deadline_ms):
        command_tool.validate_navigation_plan(route, min(45000, deadline_ms))

    def quest_navigation_from_inventory(self, objective, points):
        # Read the same installed mission as the real pilot, without a Windows input endpoint.
        client = types.SimpleNamespace(command=command_tool, root=SCRIPT.parents[2] /
            'BetterGenshinImpact/User/JsScript/ActOnePilot')
        return route_tool.GuardedPilot.quest_navigation_from_inventory(client, objective, points)

    def inventory_ready(self, source):
        return source.get('map') is None and any(row.get('text') == 'Food' for row in source['ocr'])

    def deadline_resume(self, route, start, receipt, request):
        return command_tool.resume_navigation_route(route, dict(session=self.session,
            requestId=request['id'], startIndex=start, routeHash=command_tool.navigation_route_hash(route)),
            receipt, request, self.session)

    def current(self):
        return copy.deepcopy(self.source)

    def execute(self, mission, source, fields, deadline, save_pending):
        if self.pending is not None:
            raise AssertionError('Overlapping mission')
        request = dict(id='mission-' + format(len(self.calls) + 1, '032x'),
                       session=self.session, expectedFrameId=source['frameId'],
                       createdAt=self.clock.milliseconds(), mission=mission, **copy.deepcopy(fields))
        self.calls.append(copy.deepcopy(request))
        self.pending = request
        save_pending(request)
        if mission == 'observe':
            item = dict(status='completed', result=None)
        else:
            if not self.script:
                raise AssertionError('Unexpected additional input mission: ' + mission)
            item = self.script.pop(0)
            if item['mission'] != mission:
                raise AssertionError((item['mission'], mission))
        self.clock.advance(item.get('seconds', .02))
        if item.get('pending'):
            raise route_tool.RouteError('Exact request remains unresolved')
        frame = self.source['frameId'] + item.get('frames', 1)
        self.source = copy.deepcopy(item.get('source', self.source))
        self.source.update(session=self.session, frameId=frame, timestamp=self.clock.milliseconds())
        if (mission == 'observe' or fields.get('step') == 'namedWaypointRelook') and self.source['hud'].get('groundControls'):
            record_ground_scan(self.source)
        receipt = dict(id=request['id'], session=self.session, mission=mission,
                       status=item.get('status', 'completed'), frameId=frame,
                       details=dict(result=copy.deepcopy(item.get('result')), inputEvents=[]))
        if item.get('foreign'):
            receipt['session'] = 'other-session'
        self.pending = None
        return dict(request=request, receipt=receipt, observation=copy.deepcopy(self.source), cancelled=False)


class SupervisedRouteControllerTests(unittest.TestCase):
    """Cover actual handoff shapes, fresh replanning, limits and durable failures."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.clock = ControllerClock()
        self.progress = Path(self.temp.name) / 'progress.json'
        self.points = [{'map': 'Teyvat', 'x': x, 'y': 2208} for x in (-1178, -1173, -1168)]
        self.route = dict(objective='Defeat the nearby hilichurls', waypoints=self.points)

    def tearDown(self):
        self.temp.cleanup()

    def run_controller(self, pilot, **kwargs):
        return route_tool.run_controller(pilot, self.route, self.progress, '693306810',
            monotonic=self.clock.monotonic, clock_ms=self.clock.milliseconds, emit=lambda _: None, **kwargs)

    def handoff(self, source=None):
        return dict(mission='navigation', source=source or controller_scene(), result=dict(
            status='completed', outcome='objective_completed', localHandoff=True,
            navigation=dict(status='stopped', reason='Enemy acquired', nextWaypointIndex=1)))

    def arrival(self, count=2, source=None):
        return dict(mission='navigation', source=source or controller_scene(),
                    result=dict(status='arrived', nextWaypointIndex=count))

    def test_completed_native_handoff_resumes_only_remaining_waypoints(self):
        pilot = ReplayPilot(self.clock, [self.handoff(), self.arrival()])
        report = self.run_controller(pilot)
        self.assertEqual((report['status'], report['nextWaypointIndex']), ('arrived', 3))
        navigation = [r for r in pilot.calls if r['mission'] == 'navigation']
        self.assertEqual(navigation[0]['waypoints'], self.points)
        self.assertEqual(navigation[1]['waypoints'], self.points[1:])
        self.assertGreater(navigation[1]['expectedFrameId'], navigation[0]['expectedFrameId'])
        self.assertEqual(read_json(self.progress), report)

    def test_combat_dialogue_new_objective_and_route_keep_one_cursor(self):
        world = controller_scene(objective='Go to Mondstadt')
        pilot = ReplayPilot(self.clock, [self.handoff(controller_scene('dialogue')),
            dict(mission='dialogue', result=dict(status='completed', reason='world_returned'), source=world),
            self.arrival(source=world)])
        report = self.run_controller(pilot, allow_dialogue=True, continuation_objectives=['Go to Mondstadt'])
        self.assertEqual(report['status'], 'arrived')
        inputs = [r for r in pilot.calls if r['mission'] != 'observe']
        self.assertEqual([r['mission'] for r in inputs], ['navigation', 'dialogue', 'navigation'])
        self.assertEqual(inputs[-1]['objective'], 'Go to Mondstadt')
        self.assertEqual(inputs[-1]['waypoints'], self.points[1:])

    def test_completed_combat_journal_has_one_fixed_escape_then_fresh_observe(self):
        pilot = ReplayPilot(self.clock, [self.handoff(controller_scene('journal')),
            dict(mission='keyPress', result=None, source=controller_scene()), self.arrival()])
        report = self.run_controller(pilot)
        self.assertEqual(report['status'], 'arrived')
        keys = [r for r in pilot.calls if r['mission'] == 'keyPress']
        self.assertEqual(len(keys), 1)
        self.assertEqual(keys[0]['key'], 'VK_ESCAPE')
        index = pilot.calls.index(keys[0])
        self.assertEqual(pilot.calls[index + 1]['mission'], 'observe')

    def test_initial_journal_does_not_grant_escape(self):
        pilot = ReplayPilot(self.clock, source=controller_scene('journal'))
        self.assertEqual(self.run_controller(pilot)['status'], 'waiting')
        self.assertEqual([x['mission'] for x in pilot.calls], ['observe'])

    def test_city_stair_bootstrap_releases_once_then_uses_surveyed_landing(self):
        self.dismount_from_wall(dict(x=-836.08, y=2198.67), -836, 2204.5)

    def test_get_off_the_rock_and_walk_home(self):
        self.dismount_from_wall(dict(x=-1493.32, y=2161.59, cameraAngle=89.5), -1491.75, 2163.5)

    def dismount_from_wall(self, wall, x, y):
        field = controller_scene(objective='')
        field['map'].update(wall)
        field['hud']['health'] = dict(current=3649, max=4015)
        climb = copy.deepcopy(field)
        climb['hud'].update(climbing=True, groundControls=False)
        climb['ocr'].extend([dict(text='X', x=1594, y=1022), dict(text='Space', x=1680, y=1024)])
        self.route = dict(objective=route_tool.EXPLORATION_OBJECTIVE,
                          waypoints=[dict(map='Teyvat', x=x, y=y)])
        goal, = self.route['waypoints']
        self.assertFalse(route_tool.by_low_wall_exit(climb, dict(goal, x=x+4)))
        pilot = ReplayPilot(self.clock, [dict(mission='questStep', frames=3, source=field,
            result=dict(status='completed', step='cityStairRelease', sourceFrameId=2, groundedFrames=[3, 4], frameId=4)),
            dict(mission='questStep', source=controller_scene('inventory'), result=dict(pausedInventory=True)),
            self.arrival(1)], source=climb)
        report = self.run_controller(pilot)
        self.assertEqual(report['cityStairRelease']['groundedFrames'], [3, 4])
        self.assertEqual([r.get('step',r['mission']) for r in pilot.calls if r['mission'] != 'observe'],
                         ['cityStairRelease', 'worldInventory', 'navigation'])
        self.assertEqual(pilot.calls[1]['step'], 'cityStairRelease')

    def test_dismount_at_the_hill_requires_the_known_pose_and_controls(self):
        for x, y, yaw in ((-1484.09, 2114.08, 19), (-1493.32, 2161.59, 90.5)):
            climb = controller_scene(objective='')
            climb['map'].update(x=x, y=y, cameraAngle=yaw)
            climb['hud'].update(climbing=True, groundControls=False, health=dict(current=4015, max=4015))
            climb['ocr'].extend([dict(text='X', x=1592, y=1024), dict(text='Space', x=1680, y=1024)])
            uid = climb['ocr'][0]['text'].split()[-1]

            def allowed():
                return route_tool.low_wall_climb(climb, climb['session'], uid)

            self.assertTrue(allowed())
            climb['map']['cameraAngle'] += 12
            self.assertFalse(allowed())
            climb['map']['cameraAngle'] = yaw
            climb['ocr'].pop()
            self.assertFalse(allowed())

    def test_city_stair_requires_local_pose_original_uid_and_both_controls(self):
        climb = controller_scene(objective='')
        climb['map'].update(x=-836.08, y=2198.67)
        climb['hud'].update(health=dict(current=3649, max=4015), climbing=True, groundControls=False)
        climb['ocr'].extend([dict(text='X', x=1594, y=1022), dict(text='Space', x=1680, y=1024)])
        ready = lambda o: route_tool.low_wall_climb(o, 'route-session', '693306810')
        self.assertTrue(ready(climb))
        for patch in [dict(map=dict(climb['map'], y=2204)), dict(ocr=climb['ocr'][:-1]),
                      dict(ocr=climb['ocr'][1:]), dict(hud=dict(climb['hud'], enemyBars=[{}])),
                      dict(hud=dict(climb['hud'], groundControls=True))]:
            self.assertFalse(ready(dict(climb, **patch)))

    def named_conversation_visit(self, replay):
        """Prepare a visit that needs to open the inventory after the farewell."""
        self.route['talkTo'] = 'Amber'
        inventory, field = controller_scene('inventory'), controller_scene()
        return replay(self.clock, [
            self.arrival(3, inventory),
            dict(mission='questStep', source=field, result=dict(status='completed')),
            dict(mission='dialogue', source=field, frames=3, result=dict(status='completed', reason='world_returned',
                talkTo='Amber', interactionFrameId=7, greetingFrameId=8, worldFrameId=9)),
            dict(mission='questStep', source=inventory, result=dict(pausedInventory=True))])

    def test_delayed_conversation_pause_gets_one_input_free_recheck(self):
        """A late delivery cannot establish a pause without a fresh image of the same inventory."""
        class SlowPause(ReplayPilot):
            checking = False

            def inventory_ready(self, source, *, at_ms=None):
                now = self.clock.milliseconds() if at_ms is None else at_ms
                return super().inventory_ready(source) and 0 <= now - source['timestamp'] <= 1000

            def execute(self, mission, source, fields, deadline, save_pending):
                answer = super().execute(mission, source, fields, deadline, save_pending)
                answer['receipt']['timestamp'] = self.source['timestamp'] + 9
                if self.checking and mission == 'observe':
                    record_ground_scan(self.source)
                    if fault == 'account':
                        self.source['ocr'][0]['text'] = 'Unidentified'
                    if fault == 'inventory':
                        self.source['ocr'] = self.source['ocr'][:1]
                    if fault == 'capture':
                        self.source['hud']['captureStamp']['capturedAt'] -= 500
                    if fault == 'late':
                        self.clock.advance(1.3)
                if fields.get('step') == 'worldInventory':
                    self.checking = True
                    self.clock.advance(1.679)
                    if fault == 'original':
                        self.source['ocr'] = self.source['ocr'][:1]
                answer['observation'] = self.current()
                return answer

        for fault in (None, 'account', 'inventory', 'capture', 'late', 'original'):
            with self.subTest(fault=fault):
                self.progress = self.progress.with_name(f'inventory-{fault}.json')
                pilot = self.named_conversation_visit(SlowPause)
                state = self.run_controller(pilot)
                self.assertEqual(state['status'], 'stopped' if fault else 'arrived')
                calls = [q.get('step', q['mission']) for q in pilot.calls]
                self.assertEqual(calls[calls.index('worldInventory')+1:], [] if fault == 'original' else ['observe'])

    def test_named_npc_after_arrival_joins_both_frames_then_parks(self):
        pilot = self.named_conversation_visit(ReplayPilot)
        report = self.run_controller(pilot)
        self.assertEqual((report['status'], report['nextWaypointIndex']), ('arrived', 3))
        self.assertEqual(report['conversation']['npc'], 'Amber')
        self.assertEqual([q.get('step') or q['mission'] for q in pilot.calls if q['mission'] != 'observe'],
            ['navigation', 'worldInventoryClose', 'dialogue', 'worldInventory'])
        navigation = next(q for q in pilot.calls if q['mission'] == 'navigation')
        self.assertEqual((navigation['talkTo'], navigation['expectedUid']), ('Amber', '693306810'))
        conversation = next(q for q in pilot.calls if q['mission'] == 'dialogue')
        self.assertEqual((conversation['talkTo'], conversation['expectedUid']), ('Amber', '693306810'))
        self.assertLessEqual(conversation['deadlineMs'], 60000)

    def test_quest_guild_navigation_visits_inventory_after_measuring_the_actual_objective(self):
        objective = "Go to the Adventurers' Guild and listen to their report"
        self.route.update(objective=objective, talkTo='Cyrus')
        inventory = controller_scene('inventory')
        field = controller_scene(objective=objective)
        pilot = ReplayPilot(self.clock, [
            dict(mission='questStep', source=field, result=dict(status='completed')),
            dict(mission='questStep', source=inventory, result=dict(pausedInventory=True)),
            self.arrival(3, inventory),
            dict(mission='questStep', source=field, result=dict(status='completed')),
            dict(mission='dialogue', source=field, frames=3, result=dict(status='completed',
                reason='world_returned', talkTo='Cyrus', greetingFrameId=12, worldFrameId=13)),
            dict(mission='questStep', source=inventory, result=dict(pausedInventory=True))], source=inventory)
        report = self.run_controller(pilot)
        self.assertEqual(report['status'], 'arrived', report.get('reason'))
        actions = [q.get('step') or q['mission'] for q in pilot.calls if q['mission'] != 'observe']
        self.assertEqual(actions, ['worldInventoryClose', 'worldInventory', 'navigation',
                                  'worldInventoryClose', 'dialogue', 'worldInventory'])
        navigation = next(q for q in pilot.calls if q['mission'] == 'navigation')
        self.assertEqual(navigation['objective'], objective)

    def test_open_named_menu_discovers_farewell_closes_without_travel_and_checks_the_return_pose(self):
        self.route.update(objective=route_tool.EXPLORATION_OBJECTIVE, talkTo='Katheryne', resumeNamedDialogue=True,
            waypoints=[dict(map='Teyvat',x=-913.51,y=2232.67)],startNear=dict(map='Teyvat',x=-913.51,y=2232.67,radius=5))
        fixture = Path(__file__).with_name('katheryne-keyboard-menu-35.fixture.json')
        menu = json.loads(fixture.read_bytes())
        clear=controller_scene(objective='')
        clear['map'].update(x=-913.332,y=2233.676)
        inv=controller_scene('inventory')
        for i,(offset,greeting) in enumerate(((0,False),(20,False),(0,True),(20,True))):
            if greeting:
                self.route.pop('resumeNamedDialogue',None)
                self.route['resumeGuildLine'] = 'greeting'
                # Native checks the whole greeting. The launcher must request its
                # greeting check and still verify the return to the same desk.
                menu['ocr'] = [r for r in menu['ocr'] if r['text'] != 'Goodbye.']
            self.progress=Path(self.temp.name)/f'menu-{i}.json'
            world=copy.deepcopy(clear);world['map']['x']+=offset
            pilot=ReplayPilot(self.clock,[dict(mission='dialogue',source=world,frames=6,result=dict(status='completed',
                reason='world_returned',talkTo='Katheryne',interactionFrameId=None,greetingFrameId=4,worldFrameId=8,
                farewell=dict(label='Goodbye.',frameId=5))),dict(mission='questStep',source=inv,result=dict(pausedInventory=True))],
                source=dict(menu,frameId=1))
            report=self.run_controller(pilot)
            self.assertEqual([x.get('step',x['mission']) for x in pilot.calls if x['mission']!='observe'],['dialogue','worldInventory'])
            request=next(r for r in pilot.calls if r['mission']=='dialogue')
            self.assertEqual(request.get('resumeMenuOnly',False),not greeting)
            self.assertEqual(request.get('resumeGuildLine'),'greeting' if greeting else None)
            self.assertEqual(report['status']=='arrived',offset==0)
            self.assertEqual(report['nextWaypointIndex'],1 if offset==0 else 0)
        self.progress=Path(self.temp.name)/'closed.json'
        pilot=ReplayPilot(self.clock,[],source=clear)
        result=self.run_controller(pilot)
        self.assertNotEqual(result['status'],'arrived')
        self.assertEqual([r['mission'] for r in pilot.calls],['observe','observe'])

    def test_named_npc_missing_prompt_keeps_arrival_cursor_without_a_second_interaction(self):
        self.route['talkTo'] = 'Amber'
        pilot = ReplayPilot(self.clock, [
            self.arrival(3), dict(mission='dialogue', status='failed', source=controller_scene(),
                                 result=dict(status='stopped', reason='Named NPC is not selected on clear ground')),
            dict(mission='questStep', source=controller_scene('inventory'), result=dict(pausedInventory=True))])
        report = self.run_controller(pilot, allow_dialogue=True)
        self.assertEqual((report['status'], report['nextWaypointIndex']), ('stopped', 3))
        self.assertNotIn('conversation', report)
        self.assertEqual([q['mission'] for q in pilot.calls].count('dialogue'), 1)

    def test_legacy_route_cannot_ignore_a_named_npc_and_bad_names_are_rejected(self):
        self.route['talkTo'] = 'Amber'
        pilot = ReplayPilot(self.clock)
        with self.assertRaisesRegex(route_tool.RouteError, 'controller mode'):
            route_tool.run_route(Path(self.temp.name), self.route, pilot.session)
        self.assertEqual(pilot.calls, [])
        for value in ('', ' Amber', 'Amber\n', 7):
            with self.assertRaises(route_tool.RouteError):
                route_tool.validate_route(dict(self.route, talkTo=value))

    def test_generic_world_return_without_a_later_named_greeting_cannot_finish_arrival(self):
        self.route['talkTo'] = 'Amber'
        pilot = ReplayPilot(self.clock, [
            self.arrival(3), dict(mission='dialogue', source=controller_scene(), result=dict(
                status='completed', reason='world_returned', talkTo='Amber', greetingFrameId=2, worldFrameId=4)),
            dict(mission='questStep', source=controller_scene('inventory'), result=dict(pausedInventory=True))])
        report = self.run_controller(pilot, allow_dialogue=True)
        self.assertEqual(report['status'], 'stopped')
        self.assertNotIn('conversation', report)

    def test_direct_enemy_uses_existing_bounded_combat_then_route(self):
        pilot = ReplayPilot(self.clock, [dict(mission='combat', source=controller_scene(),
            result=dict(status='completed', outcome='objective_completed')), self.arrival(3)],
            source=controller_scene(enemies=True))
        self.assertEqual(self.run_controller(pilot)['status'], 'arrived')
        combat = [x for x in pilot.calls if x['mission'] == 'combat'][0]
        self.assertEqual(combat['deadlineMs'], 20000)
        self.assertEqual(combat['objective'], self.route['objective'])

    def test_failed_navigation_retains_cursor_without_retry(self):
        pilot = ReplayPilot(self.clock, [dict(mission='navigation', status='failed',
            result=dict(status='stopped', reason='Map coordinates stalled', nextWaypointIndex=1))])
        report = self.run_controller(pilot)
        self.assertEqual((report['status'], report['nextWaypointIndex']), ('stopped', 1))
        self.assertEqual(len(pilot.calls), 2)
        self.assertEqual(report['records'][-1]['receipt']['status'], 'failed')
        self.assertIsNone(report['pending'])

    def test_positive_deadline_checkpoint_resumes_bounded_remaining_route(self):
        pilot = ReplayPilot(self.clock, [dict(mission='navigation', status='failed', seconds=10,
            result=dict(status='stopped', reason='Navigation deadline reached', nextWaypointIndex=1)),
            self.arrival()])
        report = self.run_controller(pilot)
        self.assertEqual((report['status'], report['nextWaypointIndex']), ('arrived', 3))
        navigation = [r for r in pilot.calls if r['mission'] == 'navigation']
        self.assertEqual(navigation[-1]['waypoints'], self.points[1:])
        self.assertEqual(report['records'][1]['receipt']['status'], 'failed')
        self.assertLess(self.clock.value - 100, 90)

    def test_named_deadline_suffix_keeps_the_same_original_final_point_and_contact(self):
        self.route['talkTo'] = 'Katheryne'
        pilot = ReplayPilot(self.clock, [dict(mission='navigation',status='failed',seconds=10,
            result=dict(status='stopped',reason='Navigation deadline reached',nextWaypointIndex=1)),
            dict(mission='navigation',status='failed',result=dict(status='stopped',reason='Map coordinates stalled',nextWaypointIndex=0))])
        self.run_controller(pilot)
        plans = [r for r in pilot.calls if r['mission'] == 'navigation']
        self.assertEqual([r['waypoints'] for r in plans], [self.points, self.points[1:]])
        self.assertEqual([(p['talkTo'],p['expectedUid']) for p in plans], [('Katheryne','693306810')]*2)

    def test_zero_progress_deadline_never_retries(self):
        pilot = ReplayPilot(self.clock, [dict(mission='navigation', status='failed',
            result=dict(status='stopped', reason='Navigation deadline reached', nextWaypointIndex=0))])
        self.assertEqual(self.run_controller(pilot)['status'], 'stopped')
        self.assertEqual(len(pilot.calls), 2)

    def test_guild_native_uid_pair_identifies_one_physical_read_in_archived_frames(self):
        fixture = json.loads(Path(__file__).with_name('guild-uid-frame-6.fixture.json').read_text('utf-8'))
        bare, named = fixture['rows']
        def matches(rows, uid='123456789'):
            return route_tool.source_account_matches(dict(ocr=rows), uid)
        self.assertTrue(matches([bare, named]))
        self.assertTrue(matches([named, bare]))
        self.assertTrue(matches([dict(r, text=r['text'].replace('123456789','1234567890'))
                                 for r in [bare,named]], '1234567890'))
        for pair in [[bare,dict(named,text='UID:123456780')],[bare,dict(named,x=named['x']+12)],
                     [bare,dict(named,y=1066)],[bare,dict(named,width=None)],[bare,dict(named,x=1679)],
                     [bare,dict(named,text=bare['text'])],[named,named],[bare,named,dict(bare,x=1610)]]:
            self.assertFalse(matches(pair), pair)
        self.assertFalse(matches([bare,named], '987654321'))

    def test_same_printed_prefixed_uid_on_two_ocr_scales(self):
        # Stationary city frame 36, with dummy digits and original OCR boxes.
        full = dict(text='UID: 123456789', x=1682, y=1050, width=181, height=27)
        crop = dict(text='UID:123456789', x=1680+1/3, y=1052+1/3, width=180+1/3, height=12+2/3)
        def matches(rows):
            return route_tool.source_account_matches(dict(ocr=rows), '123456789')
        self.assertTrue(matches([full,crop]))
        self.assertTrue(matches([crop,full]))
        self.assertTrue(matches([full,dict(crop,text=full['text'])]))
        for other in (dict(crop,text='UID:123456780'),dict(crop,x=1691,width=170),
                      dict(crop,y=1067),dict(crop,height=25),dict(crop,x=1679)):
            self.assertFalse(matches([full,other]))
        self.assertFalse(matches([full,crop,dict(full)]))

    def test_full_screen_label_crosses_left_edge_of_footer_crop(self):
        full = dict(text='UID: 123456789', x=1679, y=1044, width=185, height=33)
        crop = dict(text='UID:123456789', x=1681+1/3, y=1052, width=179+1/3, height=13)

        def matches(second):
            return route_tool.source_account_matches(dict(ocr=[second, full]), '123456789')

        self.assertTrue(matches(crop))
        self.assertFalse(matches(dict(crop, x=1679)))
        self.assertFalse(matches(dict(crop, text='UID:123456788')))

    def test_uid_expected_plus_conflicting_or_duplicate_is_ambiguous(self):
        for index, text in enumerate(['UID: 111111111', '693306810']):
            self.progress = Path(self.temp.name) / ('uid-' + str(index) + '.json')
            source = controller_scene()
            source['ocr'].append(dict(text=text, x=1710, y=1040))
            pilot = ReplayPilot(self.clock, source=source)
            self.assertEqual(self.run_controller(pilot)['status'], 'waiting')
            self.assertEqual([r['mission'] for r in pilot.calls], ['observe'])


    def test_ask_for_a_blessing_when_kaeya_is_already_in_reach(self):
        self.route.update(objective=route_tool.EXPLORATION_OBJECTIVE,
                          waypoints=[dict(map='Teyvat', x=-1323.47, y=2566.12)])
        lake = controller_scene(objective='')
        lake['map'].update(x=-1329.83, y=2564.20)
        lake['hud']['health'].update(current=3315, max=4015)
        menu = controller_scene('inventory')
        menu['hud']['health'] = None
        self.route.update(blessing='starfell')
        lake['map'].update(x=-1325.181640625, y=2565.7451171875)
        lake['ocr'].extend([dict(text="F", x=1098, y=522), dict(text="Statue of The Seven", x=1216, y=524)])
        record_ground_scan(lake)

        pilot = ReplayPilot(self.clock, [
            dict(mission='questStep', source=menu,
                 result=dict(status='completed', step='receiveStarfellBlessing', healed=False))
        ], source=lake)
        report = self.run_controller(pilot, continuous_ground='park')
        self.assertEqual([q['step'] for q in pilot.calls if q['mission'] != 'observe'], ['receiveStarfellBlessing'], report['reason'])
        self.assertEqual(report['status'], 'stopped')  # He's still injured.

    def test_statue_walk_from_inventory_has_a_short_deadline(self):
        self.route.update(objective=route_tool.EXPLORATION_OBJECTIVE,
                          waypoints=[dict(map='Teyvat', x=-1323.47, y=2566.12)])
        lake = controller_scene(objective='')
        lake['map'].update(x=-1329.83, y=2564.20)
        lake['hud']['health'].update(current=3315, max=4015)
        menu = controller_scene('inventory')
        menu['hud']['health'] = None
        pilot = ReplayPilot(self.clock, [
            dict(mission='questStep', source=menu,
                 result=dict(status='completed', step='worldInventory', pausedInventory=True)),
            self.arrival(1, menu)
        ], source=lake)

        self.assertEqual(self.run_controller(pilot)['status'], 'arrived')
        walk, = (r for r in pilot.calls if r['mission'] == 'navigation')
        self.assertEqual(walk['deadlineMs'], 16500)

    def test_exploration_empty_objectives_uses_owned_inventory_entry(self):
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        source = controller_scene(); source['hud']['objectives'] = []
        inventory = controller_scene('inventory')
        pilot = ReplayPilot(self.clock, [dict(mission='questStep', source=inventory,
            result=dict(status='completed', step='worldInventory', pausedInventory=True)),
            self.arrival(3, inventory)], source=source)
        report = self.run_controller(pilot)
        self.assertEqual(report['status'], 'arrived')
        inputs = [r for r in pilot.calls if r['mission'] != 'observe']
        self.assertEqual([r['mission'] for r in inputs], ['questStep', 'navigation'])
        self.assertEqual(inputs[0]['step'], 'worldInventory')
        self.assertEqual(inputs[1]['objective'], route_tool.EXPLORATION_OBJECTIVE)
        self.assertIs(inputs[1]['requireMeasuredGround'], True)
        self.assertLessEqual(inputs[1]['deadlineMs'], 45000)

    def test_exploration_begins_from_the_inventory_left_by_travel(self):
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        inv = controller_scene('inventory')
        ground = controller_scene(objective='')
        pilot = ReplayPilot(self.clock, [
            dict(mission='questStep', source=ground, result=dict(worldVisible=True)),
            dict(mission='questStep', source=inv, result=dict(pausedInventory=True)),
            self.arrival(3, inv)], source=inv)
        result = self.run_controller(pilot)
        self.assertEqual(result['status'], 'arrived')
        self.assertEqual([r.get('step', r['mission']) for r in pilot.calls],
                         ['observe', 'worldInventoryClose', 'observe', 'worldInventory',
                          'observe', 'navigation'])

    def test_unsettled_inventory_close_stops_without_repeating_escape(self):
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        inv = controller_scene('inventory')
        pilot = ReplayPilot(self.clock, [dict(mission='questStep', source=inv,
                                             result=dict(worldVisible=False))], source=inv)
        self.assertEqual(self.run_controller(pilot)['status'], 'waiting')
        self.assertEqual([r.get('step', r['mission']) for r in pilot.calls],
                         ['observe', 'worldInventoryClose', 'observe'])

    def test_he_waits_beside_the_fire_then_walks_on_clear_ground(self):
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        inv = controller_scene('inventory')
        pilot = self.reacquisition_pilot(['flames'] * 6 + ['clear'], [
            dict(mission='questStep', source=inv, result=dict(pausedInventory=True)), self.arrival(3, inv)])
        waits = []
        report = self.run_controller(pilot, sleep=waits.append)
        self.assertEqual(waits, [1] * 6)
        self.assertEqual(report['status'], 'arrived', report.get('reason'))
        self.assertEqual([r.get('step', r['mission']) for r in pilot.calls],
                         ['observe'] * 7 + ['worldInventory', 'observe', 'navigation'])

    def reacquisition_pilot(self, scans, script=()):
        """Replay fresh capture identities with the actual unanchored-fragment contract."""
        pilot = ReplayPilot(self.clock, script, source=controller_scene(objective=''))
        original = pilot.execute
        pilot.observation_deadlines = []
        previous_capture = None

        def execute(mission, source, fields, deadline, save_pending, **kwargs):
            """Only passive sensor outcomes are substituted; no hidden input is produced."""
            nonlocal previous_capture
            outcome = original(mission, source, fields, deadline, save_pending)
            if mission == 'observe' and pilot.source['hud'].get('groundControls'):
                pilot.observation_deadlines.append(deadline)
                kind = scans.pop(0) if scans else 'clear'
                scan = pilot.source['hud']['enemyBarObservation']
                if kind == 'flames':
                    pilot.source['hud']['enemyBarDiagnostic'] = dict(flamesAwayFromPlayer=True)
                elif pilot.source['hud'].get('enemyBarDiagnostic'):
                    pilot.source['hud']['enemyBarDiagnostic'].pop('flamesAwayFromPlayer', None)
                if kind != 'clear':
                    scan.update(state='ambiguous', reason='unanchored_bar_shaped_components',
                                candidateCount=1, acceptedCount=0)
                if kind == 'threat':
                    pilot.source['hud']['enemyBars'] = [dict(x=950, y=300, width=100, height=8)]
                    scan.update(state='threat', acceptedCount=1, reason='outdoor_bar_candidates')
                elif kind in ('unavailable', 'overloaded'):
                    scan.update(state=kind, reason='detector_overloaded' if kind == 'overloaded' else 'detector_unavailable')
                elif kind == 'low':
                    pilot.source['hud']['health']['current'] = 800
                elif kind == 'foreign':
                    pilot.source['ocr'][0]['text'] = 'UID: 111111111'
                elif kind == 'duplicate':
                    scan['capturedAt'] = previous_capture
                    pilot.source['hud']['captureStamp']['capturedAt'] = previous_capture
                elif kind == 'late':
                    self.clock.advance(2)
                elif kind == 'stale':
                    scan['capturedAt'] -= 1001
                    pilot.source['hud']['captureStamp']['capturedAt'] = scan['capturedAt']
                previous_capture = scan['capturedAt']
                outcome['observation'] = copy.deepcopy(pilot.source)
            return outcome

        pilot.execute = execute
        return pilot

    def test_mondstadt_turn_completed_before_a_controller_delay(self):
        """Use a new capture before walking even if a disk write delayed the completed look."""
        target = dict(map='Teyvat', x=-869, y=2278)
        field = controller_scene(objective='')
        field['map'].update(x=-867.68, y=2281.37, cameraAngle=50)
        self.route.update(objective=route_tool.EXPLORATION_OBJECTIVE, waypoints=[target])
        step = 'explorationWaypointRelook'
        for case in ('delay', 'stale publication', 'old pixels', 'missing timestamp',
                     'future receipt', 'long interruption', 'borrowed capture', 'no new render', 'stop'):
            with self.subTest(case=case):
                self.progress = Path(self.temp.name)/f'{case}.json'
                turn = dict(step=step, waypoint=target, turnSent=True, loweredCityView=True,
                            viewChanged=True, measuredClear=True, postScan='clear')
                pilot = ReplayPilot(self.clock, [
                    dict(mission='questStep', frames=4, result=turn),
                    dict(mission='navigation', pending=True)], source=field)
                pilot.continuous_walk_limit_ms = lambda _: 45000
                replay, terminal = pilot.execute, None

                def execute(mission, source, fields, *args, **kwargs):
                    nonlocal terminal
                    out = replay(mission, source, fields, *args, **kwargs)
                    image, receipt = out['observation'], out['receipt']
                    if fields.get('step') == step:
                        record_ground_scan(image)
                        terminal = image['frameId']
                        receipt['details']['result'].update(sourceFrameId=terminal-2, frameId=terminal-1,
                                                             capturedAt=image['timestamp'])
                        offset = {'stale publication': 1001, 'future receipt': 1189}.get(case, 10)
                        if case != 'missing timestamp':
                            receipt['timestamp'] = image['timestamp'] + offset
                        stamp = image['hud']['captureStamp']
                        if case == 'old pixels':
                            stamp['capturedAt'] -= 1001
                        if case == 'borrowed capture':
                            stamp['frameId'] -= 1
                        self.clock.advance(12 if case == 'long interruption' else 1.188)
                        pilot.stop = case == 'stop'
                    elif case == 'no new render' and terminal and mission == 'observe':
                        pilot.source['hud']['captureStamp']['capturedAt'] -= 1000
                    return out

                pilot.execute = execute
                report = self.run_controller(pilot, allow_field_combat=True, continuous_ground='world')
                calls = [q.get('step', q['mission']) for q in pilot.calls]
                self.assertEqual(calls.count(step), 1, report.get('reason'))
                self.assertEqual('navigation' in calls, case == 'delay', report.get('reason'))
                if case == 'delay':
                    self.assertEqual(calls, ['observe', step, 'observe', 'navigation'])
                    look, = report['explorationWaypointRelooks']
                    self.assertEqual(look['receiptDelayMs'], 1178)
                    self.assertEqual(look['postFrameId'], terminal)
                    self.assertGreater(look['independentFrameId'], terminal)
                    self.assertEqual(pilot.calls[-1]['expectedFrameId'], look['independentFrameId'])

    def test_spires_above_the_low_bend(self):
        field = controller_scene(objective='')
        field['map'].update({"x":-1147.65625,"y":2122.466796875,"map":"Teyvat","cameraAngle":223})
        parts = [{"x":417,"y":146.5,"width":2,"height":7,"rectangularity":0},{"x":417,"y":153.5,"width":4,"height":5,"rectangularity":0.20833333333333334}]
        record_ground_scan(field)
        field['hud']['enemyBarObservation'].update(
            state='ambiguous', candidateCount=2, reason='unanchored_bar_shaped_components')
        field['hud']['enemyBarDiagnostic'] = dict(fieldCandidates=parts)
        target = dict(map='Teyvat', x=-1131, y=2137)
        uid = field['ocr'][0]['text'].split()[-1]
        args = field, field['session'], uid, target, field['timestamp']
        self.assertTrue(route_tool.grid_relook_ready(*args))
        parts[0].update(width=32, height=4, rectangularity=.90)
        self.assertFalse(route_tool.grid_relook_ready(*args))

    def test_look_down_coming_home_from_the_meadow_at_sunset(self):
        field = controller_scene(objective='')
        field['map'].update(x=-1069.001953125, y=2161.388671875, cameraAngle=212)
        target = dict(map='Teyvat', x=-1052.1, y=2171.9)
        record_ground_scan(field)
        field['hud']['enemyBarObservation'].update(
            state='ambiguous', candidateCount=1, reason='unanchored_bar_shaped_components')
        sail = dict(x=418.5, y=77, width=3, height=4, rectangularity=0.4166666666666667)
        field['hud']['enemyBarDiagnostic'] = dict(fieldCandidates=[sail])
        uid = field['ocr'][0]['text'].split()[-1]
        args = (field, field['session'], uid, target, field['timestamp'])
        self.assertTrue(route_tool.grid_relook_ready(*args))

        # Still exclude bars and arrows.
        sail.update(width=48, rectangularity=.92)
        self.assertFalse(route_tool.grid_relook_ready(*args))
        sail.update(width=12, height=12, y=540, x=465)
        self.assertFalse(route_tool.grid_relook_ready(*args))

    def test_aligned_city_look_only_checks_roofs_toward_the_fountain(self):
        field = controller_scene(objective='')
        field['map'].update(x=-867.68, y=2281.37, cameraAngle=53)
        target = dict(map='Teyvat', x=-882.15, y=2262.4)
        record_ground_scan(field)
        field['hud']['enemyBarObservation'].update(state='ambiguous', candidateCount=1,
                                                   reason='unanchored_bar_shaped_components')
        item = dict(x=1109, y=239, width=12, height=5, rectangularity=.59)
        field['hud']['enemyBarDiagnostic'] = dict(fieldCandidates=[item])
        uid = field['ocr'][0]['text'].split()[-1]
        args = (field, field['session'], uid, target, field['timestamp'])
        self.assertFalse(route_tool.named_relook_ready(*args))
        self.assertTrue(route_tool.grid_relook_ready(*args))
        field['map'].update(x=-875.4, y=2272, cameraAngle=52)
        item.update(x=675, y=171.5, width=22, height=5, rectangularity=.54)
        self.assertTrue(route_tool.grid_relook_ready(*args))
        item.update(x=1335, y=465, width=24, height=18, rectangularity=.36)
        self.assertTrue(route_tool.grid_relook_ready(*args))
        item['x'] = 1448
        self.assertFalse(route_tool.grid_relook_ready(*args))
        item['y'] = 239
        target.update(x=-889.15, y=2253.4)
        self.assertFalse(route_tool.grid_relook_ready(*args))

    def test_return_view_clears_only_while_standing_still(self):
        away = dict(map='Teyvat', x=-1174, y=2196.8)
        back = dict(map='Teyvat', x=-1162, y=2195)
        inv = controller_scene('inventory')
        field = controller_scene(objective='')
        halt = dict(status='stopped', reason='Ground enemy scan did not establish clear ground',
                    nextWaypointIndex=1, pauseVerified=True,
                    pauseProof=dict(verified=True, kind='inventory', session='route-session'))
        for end, expect_look in [(back, True), (away, False)]:
            with self.subTest(end=end):
                self.progress = Path(self.temp.name)/f'look-{expect_look}.json'
                self.route.update(objective=route_tool.EXPLORATION_OBJECTIVE,
                                  waypoints=[away if expect_look else back, end])
                # Test direction even when the field measurement says
                # the inbound player is already at the target.
                field['map'].update(end)
                field['map'].update(x=-1167 if expect_look else end['x'], cameraAngle=171.5)
                script = [
                    dict(mission='navigation', status='failed', source=inv, result=halt, pause_source=field, frames=2),
                    dict(mission='questStep', source=field, result=dict(worldVisible=True)),
                    dict(mission='questStep' if expect_look else 'navigation', pending=True),
                ]
                pilot = self.reacquisition_pilot([], script)
                pilot.continuous_walk_limit_ms = lambda _: 45000
                report = self.run_controller(pilot, allow_field_combat=True, continuous_ground='world')
                last = pilot.calls[-1]
                self.assertEqual(report['status'], 'pending', report.get('reason'))
                self.assertEqual(last['waypoints'], [end])
                self.assertEqual(last.get('lowerReturnView', False), expect_look)
                if expect_look:
                    walk = next(q for q in pilot.calls if q['mission'] == 'navigation')
                    self.assertEqual(report['explorationWaypointRelooks'][0]['interruptedWalk'], walk['id'])

    def test_check_the_road_when_the_sun_is_in_kaeyas_eyes(self):
        target = dict(map='Teyvat', x=-1220.5, y=2065.5)
        field = controller_scene(objective='')
        field['map'].update(x=-1223.463, y=2065.441, cameraAngle=181)
        record_ground_scan(field)
        hud = field['hud']
        fleck = dict(x=1032, y=263.5, width=4, height=3, rectangularity=.5)
        sky = dict(hud['captureStamp'], horizon=266)
        hud['enemyBarObservation'].update(state='ambiguous', candidateCount=1,
                                          reason='unanchored_bar_shaped_components')
        hud['enemyBarDiagnostic'] = dict(fieldCandidates=[fleck], sunset=sky)
        uid = field['ocr'][0]['text'].split()[-1]
        scene = field, field['session'], uid, target, field['timestamp']

        self.assertTrue(route_tool.grid_relook_ready(*scene))
        self.assertFalse(route_tool.ground_scan_is_clear(field, field['timestamp']))
        sky['frameId'] -= 1
        self.assertFalse(route_tool.grid_relook_ready(*scene))

    def test_facing_the_red_eaves_at_the_hut(self):
        steps = dict(map='Teyvat', x=-1478.27, y=2195.04)
        field = controller_scene(objective='')
        field['map'].update(x=-1472.37, y=2187.23, cameraAngle=301)
        record_ground_scan(field)
        h = field['hud']
        h['enemyBarObservation'].update(state='ambiguous', candidateCount=1,
                                        reason='unanchored_bar_shaped_components')
        tile = dict(x=747, y=219.5, width=12, height=3, rectangularity=.34)
        h['enemyBarDiagnostic'] = dict(fieldCandidates=[tile])
        uid = field['ocr'][0]['text'].split()[-1]
        self.assertTrue(route_tool.grid_relook_ready(field, field['session'], uid, steps, field['timestamp']))
        self.assertFalse(route_tool.ground_scan_is_clear(field, field['timestamp']))

    def test_check_the_windrise_trail_at_sunset(self):
        target = dict(map='Teyvat', x=-1163.5, y=2055.1)
        field = controller_scene(objective='')
        field['map'].update(x=-1170.535, y=2055.854, cameraAngle=172.5)
        record_ground_scan(field)
        hud = field['hud']
        skyline = [dict(x=1421, y=125.5, width=26, height=15, rectangularity=.023),
                   dict(x=1460.5, y=134.5, width=37, height=3, rectangularity=.347)]
        hud['enemyBarObservation'].update(state='ambiguous', candidateCount=len(skyline),
                                          reason='unanchored_bar_shaped_components')
        hud['enemyBarDiagnostic'] = dict(fieldCandidates=skyline)
        uid = field['ocr'][0]['text'].split()[-1]
        scene = field, field['session'], uid, target, field['timestamp']

        self.assertTrue(route_tool.grid_relook_ready(*scene))
        self.assertFalse(route_tool.ground_scan_is_clear(field, field['timestamp']))

        skyline[0].update(x=1436, y=126, width=96, height=22, rectangularity=.10)
        skyline[1].update(x=1315, y=133)
        self.assertTrue(route_tool.grid_relook_ready(*scene))
        skyline[1]['rectangularity'] = .95
        self.assertFalse(route_tool.grid_relook_ready(*scene))

    def test_look_past_the_torch_after_a_fight(self):
        target = dict(map='Teyvat', x=-1299.41, y=2105.71)
        field = controller_scene(objective='')
        field['map'].update(x=-1307.53, y=2098.47, cameraAngle=214)
        record_ground_scan(field)
        field['hud']['enemyBarObservation'].update(state='ambiguous', candidateCount=1,
            reason='unanchored_bar_shaped_components')
        flame = dict(x=1579, y=415, width=16, height=7, rectangularity=.25)
        field['hud']['enemyBarDiagnostic'] = dict(fieldCandidates=[flame])
        uid = field['ocr'][0]['text'].split()[-1]

        def can_tilt():
            return route_tool.grid_relook_ready(field, field['session'], uid, target, field['timestamp'])

        self.assertTrue(can_tilt())
        flame['x'] = 1440
        self.assertFalse(can_tilt())
        del flame['width']
        self.assertFalse(can_tilt())

    def test_waypoint_return_with_the_sunset_skyline_in_view(self):
        target = dict(map='Teyvat', x=-1120.64, y=2190.83)
        field = controller_scene(objective='')
        field['map'].update(x=-1126, y=2190.5, cameraAngle=180.5)
        record_ground_scan(field)
        hud = field['hud']
        hud['enemyBarObservation'].update(state='ambiguous', candidateCount=1,
            reason='unanchored_bar_shaped_components')
        skyline = dict(x=1231, y=164.5, width=4, height=15, rectangularity=.23)
        hud.update(enemyBarDiagnostic=dict(fieldCandidates=[skyline]))
        uid = field['ocr'][0]['text'].split()[-1]
        args = (field, field['session'], uid, target, field['timestamp'])
        self.assertTrue(route_tool.grid_relook_ready(*args))

        # Sunset above the ridge just outside the camp.
        field['map'].update(x=-1180.1, y=2201.4, cameraAngle=137)
        target.update(x=-1174, y=2196.8)
        skyline.update(x=1883.5, y=221.5, width=33, height=5, rectangularity=.57421875)
        self.assertTrue(route_tool.grid_relook_ready(*args))
        hud['hostileDirectionArrow'] = True
        self.assertFalse(route_tool.grid_relook_ready(*args))
        hud['hostileDirectionArrow'] = False
        field['map'].update(x=-1126, y=2190.5, cameraAngle=180.5)
        for x, y in ((-1148,2193), (-1187,2207), (-1120,2197)):
            target.update(x=x, y=y)
            self.assertFalse(route_tool.returning_to_gate(field['map'], target))

    def test_canopy_on_leaving_katheryne(self):
        target = dict(map='Teyvat', x=-920, y=2237)
        field = controller_scene(objective='')
        field['map'].update(x=-914.1875, y=2233.36, cameraAngle=328)
        record_ground_scan(field)
        hud = field['hud']
        hud['enemyBarObservation'].update(state='ambiguous', candidateCount=1,
            reason='unanchored_bar_shaped_components')
        awning = dict(x=883.5, y=412, width=15, height=4, rectangularity=.12)
        hud.update(interact=True, enemyBarDiagnostic=dict(fieldCandidates=[awning]))
        uid = field['ocr'][0]['text'].split()[-1]
        args = (field, field['session'], uid, target, field['timestamp'])
        self.assertTrue(route_tool.grid_relook_ready(*args))
        field['map']['x'] -= 3
        self.assertFalse(route_tool.grid_relook_ready(*args))

    def test_grid_camera_never_looks_away_from_last_measured_hostile(self):
        self.route['objective']=route_tool.EXPLORATION_OBJECTIVE
        inv=controller_scene('inventory')
        field=controller_scene(objective='')
        field['hud']['enemyBarDiagnostic']=dict(fieldCandidates=[dict(x=945,y=277,width=11,height=6,rectangularity=.16)])
        for reason,turn_expected in [('Enemy observed during exploration',False),
                                     ('Ground enemy scan did not establish clear ground',True)]:
            self.progress=Path(self.temp.name)/('last-threat-%d.json'%turn_expected)
            pause=dict(mission='questStep',source=inv,result=dict(pausedInventory=True))
            halt=dict(mission='navigation',status='failed',source=inv,result=dict(status='stopped',reason=reason,
                nextWaypointIndex=1,pauseVerified=True,pauseProof=dict(verified=True,kind='inventory',session='route-session')))
            script=[pause,halt,dict(mission='questStep',source=field,result=dict(worldVisible=True))]
            if turn_expected:
                script.append(dict(mission='questStep',pending=True))
            pilot=self.reacquisition_pilot(['clear']+['ambiguous']*8,script)
            self.run_controller(pilot,allow_field_combat=True)
            turns=[q for q in pilot.calls if q.get('step')=='explorationWaypointRelook']
            self.assertEqual(bool(turns),turn_expected)
            if turns:
                self.assertEqual(turns[0]['waypoints'],[self.points[1]])

    def test_grid_relook_uses_committed_target_rechecks_then_stops_at_two(self):
        target = dict(map='Teyvat', x=-1390.082, y=1647.763)
        self.route.update(objective=route_tool.EXPLORATION_OBJECTIVE, waypoints=[target, self.points[-1]])
        from itertools import product
        cases = ('clear','ambiguous','threat','stale','settled','clears','clears-wrong-join','unchanged','arrow')
        for mode, named in product(cases, (False, True)):
            if named:
                self.route['talkTo'] = 'Katheryne'
            else:
                self.route.pop('talkTo',None)
            self.progress = Path(self.temp.name)/('grid-look-'+str(named)+'-'+mode+'.json')
            field = controller_scene(objective='')
            field['map'].update(x=-1427.4238,y=1661.8262,cameraAngle=18.5)
            fragment = dict(x=945.5,y=277,width=11,height=6,rectangularity=.16)
            if mode=='arrow':
                fragment.update(x=1451,y=428.5,width=14,height=9)
            field['hud']['enemyBarDiagnostic'] = dict(fieldCandidates=[fragment])
            turn = dict(mission='questStep',source=field,frames=3,result=dict(step='explorationWaypointRelook',
                        waypoint=target,turnSent=True,viewChanged=mode!='unchanged',postScan='ambiguous'))
            if mode=='settled':
                turn['result'].update(loweredCityView=True,viewChanged=False,awaitSettledView=True,measuredClear=False)
            if mode.startswith('clears'):
                turn['result'].update(turnSent=False,viewChanged=False,postScan='clear',measuredClear=True)
            can_walk = mode in ('clear','settled','clears')
            script = [turn, turn] if mode=='ambiguous' else [turn]
            if can_walk:
                script.extend([dict(mission='questStep',source=controller_scene('inventory'),result=dict(pausedInventory=True)),
                               dict(mission='navigation',pending=True)])
            if mode=='threat':
                script.append(dict(mission='questStep',pending=True))
            pilot = self.reacquisition_pilot(['ambiguous']*4+['clear' if can_walk else 'threat' if mode=='threat' else 'ambiguous']*4, script)
            pilot.source.update(map=copy.deepcopy(field['map']))
            pilot.source['hud']['enemyBarDiagnostic'] = copy.deepcopy(field['hud']['enemyBarDiagnostic'])
            replay = pilot.execute
            def execute(mission, source, fields, deadline, save_pending, **kwargs):
                out = replay(mission,source,fields,deadline,save_pending,**kwargs)
                turn_result = out['receipt']['details']['result']
                if fields.get('step') == 'explorationWaypointRelook':
                    start = source['frameId'] + (1 if mode=='clears' else 2)
                    turn_result.update(sourceFrameId=start,frameId=pilot.source['frameId'],
                                       capturedAt=pilot.source['timestamp'])
                if mode=='stale' and mission=='observe' and any(q.get('step')=='explorationWaypointRelook' for q in pilot.calls):
                    pilot.source['hud']['captureStamp']['capturedAt'] -= 100
                return out
            pilot.execute = execute
            report=self.run_controller(pilot,allow_field_combat=True,allow_dialogue=named)
            turns=[q for q in pilot.calls if q.get('step')=='explorationWaypointRelook']
            self.assertEqual(len(turns),{'arrow':0,'ambiguous':2}.get(mode,1), (mode,report.get('reason')))
            self.assertTrue(all(q['waypoints']==[target] and q['objective']==self.route['objective'] for q in turns))
            self.assertEqual(any(q['mission']=='navigation' for q in pilot.calls),can_walk)
            actions=[q.get('step',q['mission']) for q in pilot.calls]
            if mode=='threat':
                self.assertEqual(actions[-3:],['explorationWaypointRelook','observe','worldInventory'])
            if mode=='stale':
                self.assertIn('independently resolve',report.get('reason',''))

    def test_gate_platform_number_conflicts_with_full_image(self):
        scene = controller_scene(objective='27')
        scene['map'].update(x=-1119.3, y=2191, cameraAngle=358.5)
        record_ground_scan(scene)
        goal = dict(map='Teyvat', x=-1148, y=2193)
        uid = scene['ocr'][0]['text'].split()[-1]
        args = scene, scene['session'], uid, goal, scene['timestamp']
        self.assertTrue(route_tool.clear_route_departure(*args))
        self.assertFalse(route_tool.tracker_permits_look(scene))
        # A partially cropped label is still evidence of actual tracker text.
        scene['ocr'].append(dict(text='27', x=100, y=224, height=10))
        self.assertFalse(route_tool.clear_route_departure(*args))

    def test_late_gate_inventory_is_replaced_before_sending_any_keys(self):
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        inv = controller_scene('inventory')
        for case in ('delayed', 'delayed_again', 'mismatched'):
            with self.subTest(case=case):
                self.progress = Path(self.temp.name)/f'{case}.json'
                pilot = ReplayPilot(self.clock, [dict(mission='questStep', pending=True)], source=inv)
                original = pilot.execute

                def execute(*args, **kwargs):
                    out = original(*args, **kwargs)
                    o = pilot.source
                    stamp = dict(session=pilot.session, frameId=o['frameId'], capturedAt=o['timestamp'])
                    o['hud']['captureStamp'] = dict(source='game-capture-start', **stamp)
                    o['hud']['inventoryCheck'] = dict(version=1, canClose=True, **stamp)
                    if case == 'mismatched':
                        o['hud']['inventoryCheck']['frameId'] -= 1
                    if len(pilot.calls) == 1 or case == 'delayed_again':
                        self.clock.advance(1.3)
                    out['observation'] = copy.deepcopy(o)
                    return out

                pilot.execute = execute
                report = self.run_controller(pilot)
                calls = [q.get('step', q['mission']) for q in pilot.calls]
                expected = {
                    'delayed': ['observe', 'observe', 'worldInventoryClose'],
                    'delayed_again': ['observe'] * 3,
                    'mismatched': ['observe'],
                }
                self.assertEqual(calls, expected[case], report.get('reason'))

    def test_turn_toward_camp_if_the_gate_reset_brings_red_roofs_into_view(self):
        """Require independent scans on both sides of the yaw before walking."""
        target = dict(map='Teyvat', x=-1148, y=2193)
        self.route.update(waypoints=[target], objective=route_tool.EXPLORATION_OBJECTIVE)
        field = controller_scene(objective='')
        field['hud']['objectives'] = []
        field['map'].update(x=-1120.65, y=2190.83, cameraAngle=178.5)
        camp = copy.deepcopy(field)
        camp['map']['cameraAngle'] = 250.5
        step = 'explorationWaypointRelook'

        for fault in (None, 'took damage', 'warning', 'repeated capture', 'unverified heading'):
            with self.subTest(fault=fault):
                self.progress = Path(self.temp.name)/f'gate-skyline-{fault}.json'
                reset = dict(mission='questStep', source=field, frames=3, result=dict(
                    dx=0, gateVerifiedAfterReset=False, awaitSettledView=True,
                    measuredClear=False, postScan='ambiguous'))
                yaw = dict(mission='questStep', source=camp, frames=3, result=dict(
                    turnedTowardTowerRoad=fault != 'unverified heading',
                    dx=750, viewChanged=True, measuredClear=True, postScan='clear'))
                park = dict(mission='questStep', source=controller_scene('inventory'), result=dict(pausedInventory=True))
                pilot = ReplayPilot(self.clock, [reset, yaw, park, dict(mission='navigation', pending=True)], source=field)
                replay = pilot.execute
                facing_city, reset_at = False, None

                def execute(mission, source, fields, *args, **kwargs):
                    nonlocal facing_city, reset_at
                    out = replay(mission, source, fields, *args, **kwargs)
                    current, hud = pilot.source['frameId'], pilot.source['hud']
                    stamp = hud.get('captureStamp')
                    if fields.get('step') == step:
                        record_ground_scan(pilot.source)
                        out['observation'] = copy.deepcopy(pilot.source)
                        stamp = hud['captureStamp']
                        captured = stamp['capturedAt']
                        turn = out['receipt']['details']['result']
                        turn.update(step=step, waypoint=target, turnSent=True, frameId=current,
                                    capturedAt=captured, sourceFrameId=source['frameId']+2)
                        facing_city = turn['dx'] == 0
                        if facing_city:
                            reset_at = captured

                    if facing_city:
                        hud['enemyBarObservation'].update(state='ambiguous', candidateCount=1, acceptedCount=0,
                                                          reason='unanchored_bar_shaped_components')
                        hud['enemyBarDiagnostic'] = dict(fieldCandidates=[
                            dict(x=1414, y=230.5, width=24, height=7, rectangularity=.42)])
                        if fault == 'warning':
                            hud['hostileDirectionArrow'] = dict(side='left')
                        if fault == 'took damage':
                            hud['health']['current'] -= 1
                        if fault == 'repeated capture' and mission == 'observe':
                            stamp['capturedAt'] = reset_at
                        out['observation'] = copy.deepcopy(pilot.source)
                    return out

                pilot.execute = execute
                self.run_controller(pilot)
                expected = ['observe', step]
                if fault is None:
                    expected.extend(['observe', step, 'observe', 'worldInventory', 'observe', 'navigation'])
                elif fault == 'repeated capture':
                    expected.append('observe')
                elif fault == 'unverified heading':
                    expected.extend(['observe', step])
                self.assertEqual([q.get('step', q['mission']) for q in pilot.calls], expected)
                if expected.count(step) == 2:
                    second = [q for q in pilot.calls if q.get('step') == step][-1]
                    self.assertIs(second.get('lookTowardTowerRoad'), True)

    def test_gate_reset_requires_a_verified_view_before_walking(self):
        target = dict(map='Teyvat', x=-1148, y=2193)
        self.route.update(waypoints=[target], objective=route_tool.EXPLORATION_OBJECTIVE)
        field = controller_scene(objective='')
        field['map'].update(x=-1120.63, y=2190.83, cameraAngle=355)
        # Independent tracker readings at half-second intervals. The last
        # two cases exercise a persistent fragment and SIREN's flickering G.
        quest = ['Talk to Kaeya']
        cases = [
            (False, []),
            (True, [[]]),
            (True, [quest]),
            (True, [['D'], []]),
            (True, [['D'], quest]),
            (True, [['D'], 'stale']),
            (True, ['warning']),
            (True, [['F']] * 4),
            (True, [['G'], ['G'], []]),
        ]
        for case, (verified, readings) in enumerate(cases):
            with self.subTest(verified=verified, readings=readings):
                self.progress = Path(self.temp.name)/f'gate-{case}.json'
                result = dict(step='explorationWaypointRelook', waypoint=target, turnSent=True,
                              gateVerifiedAfterReset=verified, postScan='clear')
                script = [dict(mission='questStep', source=field, frames=3, result=result),
                          dict(mission='questStep', source=controller_scene('inventory'), result=dict(pausedInventory=True)),
                          dict(mission='navigation', pending=True)]
                pilot = self.reacquisition_pilot([], script)
                pilot.source.update(map=copy.deepcopy(field['map']))
                pilot.source['hud']['objectives'] = ['FE']
                replay = pilot.execute
                first = {}

                def execute(mission, source, fields, deadline, save_pending, **kwargs):
                    if mission == 'observe':
                        self.clock.advance(.49)  # replay adds 20 ms
                    out = replay(mission, source, fields, deadline, save_pending, **kwargs)
                    if fields.get('step') == 'explorationWaypointRelook':
                        receipt = out['receipt']['details']['result']
                        receipt.update(sourceFrameId=source['frameId']+2, frameId=pilot.source['frameId'],
                                       capturedAt=pilot.source['timestamp'])
                    index = len(pilot.calls) - 3
                    if mission == 'observe' and 0 <= index < len(readings):
                        row = readings[index]
                        hud = pilot.source['hud']
                        hud['objectives'] = row if isinstance(row, list) else []
                        if row == 'warning':
                            hud.update(objectives=['D'], hostileDirectionArrow=True)
                        if index == 0:
                            first.update(hud['captureStamp'])
                        if row == 'stale':
                            hud['captureStamp']['capturedAt'] = first['capturedAt']
                        out['observation'] = copy.deepcopy(pilot.source)
                    return out

                pilot.execute = execute
                self.run_controller(pilot)
                actions = [q.get('step', q['mission']) for q in pilot.calls]
                expected = ['observe', 'explorationWaypointRelook']
                expected.extend(['observe'] * len(readings))
                if verified and readings[-1] == []:
                    expected.extend(['worldInventory', 'observe', 'navigation'])
                self.assertEqual(actions, expected)

    def test_resume_on_foot_with_a_clear_view_of_the_street(self):
        # Recorded poses after reopening inventory in the sunset light.
        for name, pose, target in (
            ('teleport', (-867.68, 2281.37, 65.5), (-869, 2278)),
            ('bridge', (-937.7, 2227.4, 228.5), (-925.9, 2233.1)),
        ):
            self.route.update(waypoints=[dict(map='Teyvat', x=target[0], y=target[1])],
                              objective=route_tool.EXPLORATION_OBJECTIVE)
            for scan in ('clear', 'ambiguous'):
                with self.subTest(name=name, scan=scan):
                    self.progress = Path(self.temp.name)/f'{name}-{scan}.json'
                    pilot = self.reacquisition_pilot([scan]*4, [dict(mission='questStep', pending=True)])
                    pilot.source['map'].update(zip(('x','y','cameraAngle'), pose))
                    roof = dict(x=1035, y=461.5, width=20, height=19, rectangularity=.41)
                    pilot.source['hud']['enemyBarDiagnostic'] = dict(fieldCandidates=[roof])
                    self.run_controller(pilot)
                    actions = [q.get('step', q['mission']) for q in pilot.calls if q['mission'] != 'observe']
                    self.assertEqual(actions, ['explorationWaypointRelook'])

    def test_leave_the_counter_with_a_view_of_the_street(self):
        target = dict(map='Teyvat', x=-920, y=2237)
        self.route.update(waypoints=[target], objective=route_tool.EXPLORATION_OBJECTIVE)
        pilot = self.reacquisition_pilot(['clear']*4, [dict(mission='questStep', pending=True)])
        pilot.source['map'].update(x=-914.6, y=2233.0, cameraAngle=228)
        pilot.source['hud'].update(interact=True)
        self.run_controller(pilot)
        operations = [r.get('step', r['mission']) for r in pilot.calls if r['mission'] != 'observe']
        self.assertEqual(operations, ['explorationWaypointRelook'])

    def test_keep_the_clear_view_on_a_guild_departure(self):
        p = dict(map='Teyvat', x=-914.6, y=2232.63, cameraAngle=151)
        image = dict(frameId=1150, map=p, hud=dict(enemyBarObservation=dict(state='clear')))
        target = dict(map='Teyvat', x=-920, y=2237)

        self.assertEqual(route_tool.plan_camera_look([], 0, image, target, False), {'lookTowardGuildExit': True})
        p['cameraAngle'] = 324
        self.assertIsNone(route_tool.plan_camera_look([], 0, image, target, False))

    def test_look_along_the_tower_road_after_leveling_the_camera(self):
        target = dict(map='Teyvat', x=-1148, y=2193)
        scan = dict(state='clear')
        player = dict(map='Teyvat', x=-1120.64, y=2190.83, cameraAngle=178.5)
        image = dict(frameId=6, map=player, hud=dict(enemyBarObservation=scan))
        looks = []

        def choose():
            return route_tool.plan_camera_look(looks, 0, image, target, False)

        self.assertEqual(choose(), {})
        image['frameId'] = 11
        scan['state'] = 'ambiguous'
        looks.append(dict(independentFrameId=11, waypointIndex=0, waypoint=target, resetAtGate=True))
        turn = 'lookTowardTowerRoad'
        self.assertEqual(choose(), {turn: True})

        image['frameId'] = 16
        looks.append(dict(independentFrameId=16, waypointIndex=0, waypoint=target, viewed=turn, exitErrorBefore=177))
        self.assertIsNone(choose())
        player['cameraAngle'] += 71
        self.assertEqual(choose(), {turn: True})
        player['x'] -= 5
        self.assertIsNone(choose())

    def test_walk_out_from_under_the_awning(self):
        target = {'map': 'Teyvat', 'x': -920, 'y': 2237}
        pose = {'x': -914.3046875, 'y': 2232.767578125, 'map': 'Teyvat', 'cameraAngle': 204.99998474121094}
        view = dict(map=pose, ocr=[
            {'text': 'Katheryne', 'x': 1211, 'y': 518, 'width': 165, 'height': 43},
            {'text': 'F', 'x': 1107.3333333333333, 'y': 525, 'width': 22, 'height': 25.666666666666668},
        ])
        self.assertTrue(route_tool.street_beside_kaeya(view, target))
        self.assertFalse(route_tool.street_beside_kaeya(dict(view, ocr=[]), target))
        pose['cameraAngle'] = 163  # Still facing the desk after Katheryne spoke.
        self.assertFalse(route_tool.street_beside_kaeya(view, target))

    def test_finish_turning_from_the_booth_at_sunset(self):
        target = dict(map='Teyvat', x=-920, y=2237)
        image = dict(map=dict(map='Teyvat', x=-914.13, y=2233.32),
                     hud=dict(enemyBarObservation=dict(state='ambiguous')))
        history = []

        def receipt(frame, **result):
            return dict(waypointIndex=0, waypoint=target, independentFrameId=frame, **result)

        def choose(frame, yaw, latest=None):
            image['frameId'] = frame
            image['map']['cameraAngle'] = yaw
            looks = history if latest is None else [*history[:-1], dict(history[-1], **latest)]
            return route_tool.plan_camera_look(looks, 0, image, target, False)

        down = 'lookTowardGuildExit'
        across = 'lookAcrossGuildStreet'

        self.assertEqual(choose(6, 87), {})
        history.append(receipt(11, centeredGuildCamera=True))
        self.assertEqual(choose(11, 87), {down: True})
        history.append(receipt(16, viewed=down, exitErrorBefore=119))
        self.assertEqual(choose(16, 14), {down: True})
        self.assertIsNone(choose(15, 14))
        self.assertIsNone(choose(16, 87))
        for invalid in (dict(waypoint={}), dict(viewed=None), dict(independentFrameId=None)):
            self.assertIsNone(choose(16, 14, invalid))

        # Even valid camera responses can't keep it searching indefinitely.
        budget = list(history)
        history.extend(receipt(i, viewed=down, exitErrorBefore=119) for i in (21, 26, 31))
        self.assertIsNone(choose(31, 14))
        history = budget

        history.append(receipt(21, viewed=down, exitErrorBefore=46))
        self.assertEqual(choose(21, 335), {across: True})
        history.append(receipt(26, viewed=across))
        self.assertIsNone(choose(26, 264))

    def test_choose_the_view_from_the_guild_exit(self):
        self.check_guild_exit(158.5, 230, 750, 'lookTowardGuildExit', 'turnedTowardGuildExit')
        self.check_guild_exit(326, 260, -705, 'lookAcrossGuildStreet', 'turnedAcrossGuildStreet')

    def test_keep_camera_progress_when_parking_before_first_stride(self):
        """The first level view was clear, but the red trim returned at walk entry."""
        target = dict(map='Teyvat', x=-920, y=2237)
        self.route.update(waypoints=[target], objective=route_tool.EXPLORATION_OBJECTIVE)
        field = controller_scene(objective='')
        field['map'].update(x=-915.11, y=2233.67, cameraAngle=355.5)
        field['hud']['enemyBarDiagnostic'] = dict(fieldCandidates=[
            dict(x=1236.5, y=128.5, width=21, height=9, rectangularity=.1)])
        center = dict(step='explorationWaypointRelook', waypoint=target, turnSent=True,
                      centeredGuildCamera=True, postScan='clear', viewChanged=True)
        halt = dict(status='stopped', reason='Travel view obscured before first step',
                    nextWaypointIndex=0, pauseVerified=True,
                    pauseProof=dict(verified=True, kind='inventory', session='route-session'))
        script = [
            dict(mission='questStep', source=field, frames=4, result=center),
            dict(mission='navigation', status='failed', frames=4, result=halt,
                 source=controller_scene('inventory'), pause_source=field),
            dict(mission='questStep', source=field, result=dict(worldVisible=True)),
            dict(mission='questStep', pending=True),
        ]
        pilot = self.reacquisition_pilot(['ambiguous', 'clear'] + ['ambiguous']*4, script)
        pilot.continuous_walk_limit_ms = lambda _: 45000
        pilot.source.update(copy.deepcopy(field))
        replay = pilot.execute

        def execute(mission, source, fields, *args, **kw):
            before = source['frameId']
            outcome = replay(mission, source, fields, *args, **kw)
            if mission == 'navigation':
                result = outcome['receipt']['details']['result']
                result['fieldFrameId'] = before + 1
                result['pauseProof'].update(sourceFrameId=before + 2, pauseFrameId=pilot.source['frameId'])
            if fields.get('step') == 'explorationWaypointRelook':
                outcome['receipt']['details']['result'].update(
                    sourceFrameId=before+2, frameId=pilot.source['frameId'],
                    capturedAt=pilot.source['timestamp'])
            return outcome

        pilot.execute = execute
        report = self.run_controller(pilot, allow_field_combat=True, continuous_ground='world')
        self.assertEqual(report['status'], 'pending', report.get('reason'))
        look, next_look = [q for q in pilot.calls if q.get('step') == 'explorationWaypointRelook']
        confirmed = report['explorationWaypointRelooks'][0]
        self.assertNotIn('lookTowardGuildExit', look)
        self.assertLess(confirmed['independentFrameId'], next_look['expectedFrameId'])
        self.assertTrue(next_look.get('lookTowardGuildExit'))

    def test_camera_collision_under_guild_awning(self):
        """A clear but unchanged view can request one turn. Only progress permits departure."""
        target = dict(map='Teyvat', x=-920, y=2237)
        self.route.update(waypoints=[target], objective=route_tool.EXPLORATION_OBJECTIVE)
        booth = controller_scene(objective='')
        booth['map'].update(x=-914.25, y=2232.70, cameraAngle=165.5)
        booth['hud']['interact'] = True

        def turn(yaw, blocked):
            view = copy.deepcopy(booth)
            view['map']['cameraAngle'] = yaw
            return dict(mission='questStep', source=view, frames=3, result=dict(
                step='explorationWaypointRelook', waypoint=target, turnSent=True, dx=750, postScan='clear',
                viewChanged=not blocked, measuredClear=not blocked, turnedTowardGuildExit=not blocked,
                blockedAtGuildBooth=blocked))

        for case in ('freed', 'still-blocked', 'no-marker', 'wrong-way', 'wrong-position',
                     'same-frames', 'threat', 'ambiguous', 'foreign', 'low', 'stale', 'duplicate'):
            with self.subTest(case=case):
                self.progress = Path(self.temp.name) / (case + '.json')
                failed = turn(167.5, True)
                retry_view = case if case in ('threat', 'ambiguous', 'foreign', 'low', 'stale', 'duplicate') else 'clear'
                if case == 'no-marker':
                    failed['result'].pop('blockedAtGuildBooth')
                elif case == 'wrong-way':
                    failed['result']['dx'] = -750
                elif case == 'wrong-position':
                    failed['source']['map']['x'] += 2

                success = turn(199.5, False)
                followup = turn(167.5, True) if case == 'still-blocked' else success
                pilot = self.reacquisition_pilot(['clear', retry_view, 'clear'],
                                                 [failed, followup, dict(mission='questStep', pending=True)])
                pilot.source.update(copy.deepcopy(booth))
                replay = pilot.execute

                def execute(mission, source, fields, *args, **kwargs):
                    first = source['frameId']
                    out = replay(mission, source, fields, *args, **kwargs)
                    if fields.get('step') == 'explorationWaypointRelook':
                        image = pilot.source
                        record_ground_scan(image)
                        out['observation'] = copy.deepcopy(image)
                        out['receipt']['details']['result'].update(
                            sourceFrameId=first+2, frameId=first if case == 'same-frames' else image['frameId'],
                            capturedAt=image['timestamp'])
                    return out

                pilot.execute = execute
                self.run_controller(pilot)
                look = 'explorationWaypointRelook'
                turns = [q.get('lookTowardGuildExit') for q in pilot.calls if q.get('step') == look]
                actions = [q.get('step', q['mission']) for q in pilot.calls]
                self.assertEqual(turns, [True, True] if case in ('freed', 'still-blocked') else [True], actions)
                self.assertEqual('worldInventory' in actions, case == 'freed', actions)
                if case == 'freed':
                    self.assertEqual(actions[-5:], [look, 'observe', look, 'observe', 'worldInventory'])

    def check_guild_exit(self, start_yaw, end_yaw, dx, option, confirmation):
        target = dict(map='Teyvat', x=-920, y=2237)
        self.route.update(waypoints=[target], objective=route_tool.EXPLORATION_OBJECTIVE)
        booth = controller_scene(objective='')
        booth['map'].update(x=-914.16, y=2233.36, cameraAngle=start_yaw)
        patches = [dict(x=488, y=600.5, width=8, height=7, rectangularity=0)]
        facing_street = option == 'lookAcrossGuildStreet'
        if facing_street:
            # These flecks failed the pitch heuristic on SIREN, although no
            # fragment looked like a warning or a health bar.
            patches = measured_guild_fragments()
        booth['hud'].update(interact=True, enemyBarDiagnostic=dict(fieldCandidates=patches))

        def look(scene, **turn):
            return dict(mission='questStep', source=scene, frames=3, result=dict(
                step='explorationWaypointRelook', waypoint=target, turnSent=True, **turn))

        for mode in ('turned', 'failed-turn', 'missing-receipt'):
            with self.subTest(mode=mode, camera=option):
                self.progress = Path(self.temp.name) / (option + '-' + mode + '.json')
                center = look(booth, centeredGuildCamera=True, postScan='ambiguous',
                             viewChanged=False, awaitSettledView=True, measuredClear=False)
                street = copy.deepcopy(booth)
                street['hud'].update(interact=False, enemyBarDiagnostic=dict(fieldCandidates=[]))
                if mode != 'failed-turn':
                    street['map']['cameraAngle'] = end_yaw
                yaw = look(street, dx=dx, viewChanged=True, postScan='clear')
                if mode != 'missing-receipt':
                    yaw['result'][confirmation] = True

                # Requesting the inventory would be the next step on a clear street.
                views = [center, yaw]
                pilot = self.reacquisition_pilot(['ambiguous'] * len(views) + ['clear'],
                                                 views + [dict(mission='questStep', pending=True)])
                pilot.source.update(copy.deepcopy(booth))
                replay = pilot.execute

                def execute(mission, source, fields, *args, **kwargs):
                    before = source['frameId']
                    out = replay(mission, source, fields, *args, **kwargs)
                    if mission == 'observe' and facing_street and pilot.source['hud'].get('interact'):
                        # Our general replay fixture defaults to one component.
                        pilot.source['hud']['enemyBarObservation']['candidateCount'] = len(patches)
                        out['observation'] = copy.deepcopy(pilot.source)
                    if fields.get('step') == 'explorationWaypointRelook':
                        after = pilot.source
                        out['receipt']['details']['result'].update(
                            sourceFrameId=before+2, frameId=after['frameId'], capturedAt=after['timestamp'])
                    return out

                pilot.execute = execute
                self.run_controller(pilot)
                turns = [q for q in pilot.calls if q.get('step') == 'explorationWaypointRelook']
                self.assertEqual([q.get(option) for q in turns], [None, True])
                actions = [q.get('step', q['mission']) for q in pilot.calls]
                if mode == 'turned':
                    self.assertEqual(actions[-3:], ['explorationWaypointRelook', 'observe', 'worldInventory'])
                else:
                    self.assertEqual(actions[-1], 'explorationWaypointRelook')

    def test_can_request_a_camera_look_at_the_selected_guild_prompt(self):
        target = dict(map='Teyvat', x=-913.51, y=2232.67)
        self.route.update(waypoints=[target], talkTo='Katheryne', objective=route_tool.EXPLORATION_OBJECTIVE)
        pilot = self.reacquisition_pilot(['ambiguous']*4, [dict(mission='questStep', pending=True)])
        pilot.source['map'].update(x=-913.6, y=2233.7, cameraAngle=64)
        fragment = dict(x=1481, y=76, width=14, height=14, rectangularity=.065)
        pilot.source['hud'].update(interact=True, enemyBarDiagnostic=dict(fieldCandidates=[fragment]))
        self.run_controller(pilot, allow_dialogue=True)
        self.assertEqual([q.get('step') for q in pilot.calls if q['mission']!='observe'],
                         ['explorationWaypointRelook'])

    def test_named_relook_needs_an_independent_clear_capture_before_travel(self):
        target = dict(map='Teyvat', x=-913.51, y=2232.67)
        self.route = dict(objective=route_tool.EXPLORATION_OBJECTIVE,talkTo='Katheryne',waypoints=[target])
        for follow, should_walk in [('clear',True), ('ambiguous',False), ('threat',False)]:
            with self.subTest(follow=follow):
                self.progress = Path(self.temp.name) / (follow + '.json')
                field = controller_scene(objective='')
                field['map'].update(x=-908.1582,y=2242.0254,cameraAngle=59)
                result=dict(status='completed',step='namedWaypointRelook',talkTo='Katheryne',waypoint=target,turnSent=True,
                            measuredClear=True,sourceFrameId=6,frameId=7)
                script=[dict(mission='questStep',source=field,frames=3,result=result)]
                if should_walk:
                    script.extend([dict(mission='questStep',source=controller_scene('inventory'),result=dict(pausedInventory=True)),
                                   dict(mission='navigation',pending=True)])
                pilot=self.reacquisition_pilot(['ambiguous']*4+[follow],script)
                pilot.source['map'].update(x=-908.1582,y=2242.0254,cameraAngle=27)
                report=self.run_controller(pilot,allow_dialogue=True)
                turns=[q for q in pilot.calls if q.get('step')=='namedWaypointRelook']
                self.assertEqual(len(turns),1)
                self.assertEqual(turns[0]['waypoints'],[target])
                self.assertEqual(turns[0]['talkTo'],'Katheryne')
                self.assertEqual(any(q['mission']=='navigation' for q in pilot.calls),should_walk,
                                 (report.get('reason'), [(q['mission'],q.get('step')) for q in pilot.calls]))
                self.assertEqual('verifiedFrameId' in report['namedWaypointRelook'], should_walk)

    def test_stationary_fragments_then_clear_allows_only_existing_navigation_entry(self):
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        inv = controller_scene('inventory')
        pilot = self.reacquisition_pilot(['ambiguous', 'ambiguous', 'clear'], [
            dict(mission='questStep', source=inv, result=dict(pausedInventory=True)), self.arrival(3, inv)])
        report = self.run_controller(pilot)
        self.assertEqual(report['status'], 'arrived', report.get('reason'))
        self.assertEqual([r.get('step', r['mission']) for r in pilot.calls],
                         ['observe', 'observe', 'observe', 'worldInventory', 'observe', 'navigation'])
        proof = report['groundReacquisition']
        self.assertEqual([r['state'] for r in proof['frames']], ['ambiguous', 'ambiguous', 'clear'])
        self.assertTrue(proof['measuredClear'])
        self.assertLessEqual(proof['elapsedMilliseconds'], 2000)
        self.assertLess(pilot.observation_deadlines[1], pilot.observation_deadlines[2])
        self.assertLessEqual(pilot.observation_deadlines[2] - pilot.observation_deadlines[1], .021)

    def test_fountain_rdp_rounds_reacquire_clear_only_inside_the_original_leg(self):
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        for budget, admitted in ((150000, True), (3000, False)):
            with self.subTest(budget=budget):
                self.progress = Path(self.temp.name) / f'fountain-{budget}.json'
                inv = controller_scene('inventory')
                pilot = self.reacquisition_pilot(['ambiguous','ambiguous','clear'], [
                    dict(mission='questStep',source=inv,result=dict(pausedInventory=True)), self.arrival(3, inv)])
                original = pilot.execute
                started = self.clock.monotonic()
                # First three passively observed city frames. The launcher round includes capture and acknowledgement.
                durations = (1.458,1.375,1.307)
                ages = (788,672,622)
                def measured(mission, source, fields, deadline, save_pending, **kwargs):
                    index = len(pilot.calls)
                    if mission != 'observe' or index >= len(durations):
                        return original(mission, source, fields, deadline, save_pending, **kwargs)
                    if index:
                        self.assertLessEqual(deadline-self.clock.monotonic(), 2.0001)
                    self.assertLessEqual(deadline, started+budget/1000+.0001)
                    self.clock.advance(durations[index]-.02)
                    outcome = original(mission,source,fields,deadline,save_pending,**kwargs)
                    for name in ('captureStamp','enemyBarObservation'):
                        pilot.source['hud'][name]['capturedAt'] -= ages[index]
                    outcome['observation'] = copy.deepcopy(pilot.source)
                    return outcome
                pilot.execute = measured
                report = self.run_controller(pilot,deadline_ms=budget)
                proof = report['groundReacquisition']
                self.assertEqual(proof['measuredClear'],admitted)
                self.assertEqual([f['state'] for f in proof['frames']],
                                 ['ambiguous','ambiguous','clear'] if admitted else ['ambiguous','ambiguous'])
                if admitted:
                    self.assertEqual(report['status'],'arrived',report.get('reason'))
                    self.assertEqual(proof['maximumMilliseconds'],4500)
                    self.assertGreater(proof['elapsedMilliseconds'],2000)
                else:
                    self.assertTrue(all(request['mission']=='observe' for request in pilot.calls))
                    self.assertLessEqual(proof['maximumMilliseconds'],budget)

    def test_stationary_observe_reserves_one_second_before_the_next_request(self):
        """A completed slow refresh cannot trigger another capture with under one second left."""
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        for remaining, expected_count in ((.999, 2), (1.0, 3)):
            with self.subTest(remaining=remaining):
                self.progress = Path(self.temp.name) / ('reserve-' + str(remaining) + '.json')
                pilot = self.reacquisition_pilot(['ambiguous'] * 5)
                original = pilot.execute

                def delayed(mission, source, fields, deadline, save_pending, **kwargs):
                    """Model capture work before its new publication, retaining a fresh exact source."""
                    outcome = original(mission, source, fields, deadline, save_pending, **kwargs)
                    if len(pilot.calls) == 2:
                        self.clock.value = deadline - remaining
                        pilot.source['timestamp'] = self.clock.milliseconds()
                        for name in ('captureStamp', 'enemyBarObservation'):
                            pilot.source['hud'][name]['capturedAt'] = pilot.source['timestamp']
                        outcome['observation'] = copy.deepcopy(pilot.source)
                    return outcome

                pilot.execute = delayed
                report = self.run_controller(pilot, deadline_ms=2000)
                self.assertEqual(report['status'], 'waiting')
                self.assertEqual([r['mission'] for r in pilot.calls], ['observe'] * expected_count)
                self.assertIsNone(report['pending'])
                self.assertIsNone(pilot.pending)
                self.assertFalse(report['groundReacquisition']['measuredClear'])

    def test_terminal_observe_settlement_does_not_extend_stationary_action_window(self):
        """A retired receipt after the scan deadline remains recorded but cannot grant movement."""
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        pilot = self.reacquisition_pilot(['ambiguous', 'clear'])
        original = pilot.execute

        def after_window(mission, source, fields, deadline, save_pending, **kwargs):
            """Represent read-only settlement finishing after the original scan deadline."""
            outcome = original(mission, source, fields, deadline, save_pending, **kwargs)
            if len(pilot.calls) == 2:
                self.clock.value = deadline + .1
                pilot.source['timestamp'] = self.clock.milliseconds()
                record_ground_scan(pilot.source)
                outcome['observation'] = copy.deepcopy(pilot.source)
            return outcome

        pilot.execute = after_window
        report = self.run_controller(pilot)
        self.assertEqual(report['status'], 'waiting')
        self.assertIn('expired', report['reason'])
        self.assertEqual([r['mission'] for r in pilot.calls], ['observe', 'observe'])
        self.assertEqual(report['records'][-1]['receipt']['status'], 'completed')
        self.assertIsNone(report['pending'])
        self.assertFalse(report['groundReacquisition']['measuredClear'])

    def test_stationary_reacquisition_stops_at_four_distinct_ambiguous_frames(self):
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        pilot = self.reacquisition_pilot(['ambiguous'] * 5)
        report = self.run_controller(pilot)
        self.assertEqual(report['status'], 'waiting')
        self.assertEqual([r['mission'] for r in pilot.calls], ['observe'] * 4)
        self.assertEqual(len(report['groundReacquisition']['frames']), 4)
        self.assertFalse(report['groundReacquisition']['measuredClear'])

    def test_reacquisition_stops_immediately_on_threat_or_other_ambiguity(self):
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        for kind in ('threat', 'unavailable', 'overloaded', 'low', 'foreign', 'duplicate', 'stale', 'late'):
            with self.subTest(kind=kind):
                self.progress = Path(self.temp.name) / ('scan-' + kind + '.json')
                pilot = self.reacquisition_pilot(['ambiguous', kind, 'clear'])
                report = self.run_controller(pilot, allow_field_combat=kind != 'threat')
                self.assertIn(report['status'], ('waiting', 'stopped'))
                self.assertEqual([r['mission'] for r in pilot.calls], ['observe', 'observe'])
                self.assertFalse(report['groundReacquisition'].get('measuredClear', False))

    def test_reacquired_hostile_prepares_opted_in_combat_instead_of_walking(self):
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        inv = controller_scene('inventory')
        pilot = self.reacquisition_pilot(['ambiguous', 'threat'], [
            dict(mission='questStep', source=inv, result=dict(pausedInventory=True)),
            dict(mission='questStep', status='stopped', source=inv, result=dict(nativeAttempted=False))])
        report = self.run_controller(pilot, allow_field_combat=True)
        self.assertEqual(report['groundReacquisition']['frames'][-1]['state'], 'threat')
        self.assertFalse(report['groundReacquisition']['measuredClear'])
        self.assertEqual([r.get('step',r['mission']) for r in pilot.calls],
            ['observe','observe','worldInventory','observe','actTwoFieldCombat'])

    def test_non_fragment_initial_failures_never_enter_reacquisition(self):
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        for kind in ('unavailable', 'overloaded', 'low', 'foreign', 'stale'):
            with self.subTest(kind=kind):
                self.progress = Path(self.temp.name) / ('initial-' + kind + '.json')
                pilot = self.reacquisition_pilot([kind, 'clear'])
                report = self.run_controller(pilot)
                self.assertEqual(report['status'], 'waiting')
                self.assertEqual([r['mission'] for r in pilot.calls], ['observe'])
                self.assertNotIn('groundReacquisition', report)

    def test_reacquisition_budget_is_clipped_to_original_outer_deadline(self):
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        start = self.clock.monotonic()
        pilot = self.reacquisition_pilot(['ambiguous'] * 4)
        report = self.run_controller(pilot, deadline_ms=1000)
        self.assertEqual(report['status'], 'waiting')
        self.assertTrue(all(value <= start + 1 for value in pilot.observation_deadlines))

    def test_actual_camp_fragment_geometry_is_ambiguous_not_clear(self):
        # Actual retained mw3mq547/76, mw3mwa08/5 and mw3n18xv/2 observations:
        # these tiny unanchored red components authorize observation only.
        for x, y, width, height, rectangularity in (
                (1375.5, 180.5, 11, 9, .05625), (1374.5, 184, 9, 6, .25),
                (1352, 188, 12, 14, .03146853146853147)):
            source = controller_scene(objective='')
            source['timestamp'] = self.clock.milliseconds(); record_ground_scan(source)
            source['hud']['enemyBarObservation'].update(state='ambiguous',
                reason='unanchored_bar_shaped_components', candidateCount=1, acceptedCount=0)
            source['hud']['enemyBarDiagnostic'] = dict(fieldCandidates=[dict(
                x=x, y=y, width=width, height=height, rectangularity=rectangularity)])
            self.assertTrue(route_tool.unanchored_ground_scan(source, '693306810', self.clock.milliseconds()))
            self.assertFalse(route_tool.ground_scan_is_clear(source, self.clock.milliseconds()))

    def test_invalid_progress_falls_back_to_existing_inventory_bootstrap(self):
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        inv, ground = controller_scene('inventory'), controller_scene(objective='')
        pilot = ReplayPilot(self.clock, [
            dict(mission='questStep', source=ground, result=dict(worldVisible=True)),
            dict(mission='questStep', source=inv, result=dict(pausedInventory=True)),
            self.arrival(3, inv)], source=inv)
        pilot.exploration_continuation = mock.Mock(return_value=None)
        result = self.run_controller(pilot, continue_from_progress=Path(self.temp.name) / 'missing.json')
        self.assertEqual(result['status'], 'arrived')
        self.assertEqual([r.get('step', r['mission']) for r in pilot.calls],
                         ['observe', 'worldInventoryClose', 'observe', 'worldInventory', 'observe', 'navigation'])
        self.assertNotIn('continuedFromProgress', result)

    def test_new_start_near_never_borrows_previous_route_position(self):
        self.route.update(objective=route_tool.EXPLORATION_OBJECTIVE,
                          startNear=dict(map='Teyvat', x=-1178, y=2208, radius=3))
        inv, ground = controller_scene('inventory'), controller_scene(objective='')
        pilot = ReplayPilot(self.clock, [
            dict(mission='questStep', source=ground, result=dict(worldVisible=True)),
            dict(mission='questStep', source=inv, result=dict(pausedInventory=True)),
            self.arrival(3, inv)], source=inv)
        pilot.exploration_continuation = mock.Mock(side_effect=AssertionError('startNear cannot reuse old world'))
        result = self.run_controller(pilot, continue_from_progress=Path(self.temp.name) / 'prior.json')
        self.assertEqual(result['status'], 'arrived')
        pilot.exploration_continuation.assert_not_called()
        self.assertEqual(pilot.calls[1]['step'], 'worldInventoryClose')

    def test_lone_field_encounter_can_return_to_measured_navigation(self):
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        enemy = controller_scene(objective='', enemies=True)
        inv = controller_scene('inventory')
        clear = controller_scene(objective='')
        pause = dict(mission='questStep', source=inv, result=dict(pausedInventory=True))
        proof = dict(verified=True, kind='inventory', session='route-session')
        returned = dict(mission='questStep', status='stopped', source=inv, result=dict(
            nativeGroup=False, nativeAttempted=True, nativeReturned=True, beforeFrameId=4,
            afterFrameId=5, pauseVerified=True, pauseProof=proof, defeatConfirmed=False))
        pilot = ReplayPilot(self.clock, [pause, returned, dict(mission='questStep', source=clear,
            result=dict(worldVisible=True)), pause, self.arrival(3, inv)], source=enemy)
        report = self.run_controller(pilot, allow_field_combat=True)
        self.assertEqual((report['status'], report['fieldRotations'], report['nextWaypointIndex']), ('arrived', 1, 3))
        self.assertEqual([r.get('step', r['mission']) for r in pilot.calls if r['mission'] != 'observe'],
                         ['worldInventory','actTwoFieldCombat','worldInventoryClose','worldInventory','navigation'])
        self.assertFalse(returned['result']['defeatConfirmed'])

    def test_missed_or_unrestored_tower_shot_does_not_dispatch_another_action(self):
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        for assessment, restored in [('unconfirmed', True), ('damage', False)]:
            self.progress = Path(self.temp.name) / (assessment + '.json')
            enemy, inv = controller_scene(objective='', enemies=True), controller_scene('inventory')
            returned = dict(mission='questStep', status='stopped', source=inv, result=dict(
                nativeGroup=False, nativeAttempted=True, nativeReturned=True, beforeFrameId=3,
                afterFrameId=4, pauseVerified=True, pauseProof=dict(verified=True, kind='inventory', session='route-session'),
                gateTower=dict(assessment=assessment, restored=restored)))
            pilot = ReplayPilot(self.clock, [returned], source=enemy)
            pilot.supports_field_combat_world_entry = mock.Mock(return_value=True)
            report = self.run_controller(pilot, allow_field_combat=True)
            self.assertEqual(report['status'], 'waiting')
            self.assertEqual(report['fieldRotations'], 1)
            self.assertEqual([r.get('step') for r in pilot.calls if r['mission'] != 'observe'], ['actTwoFieldCombat'])

    def test_capable_pilot_enters_measured_world_pack_without_inventory_round_trip(self):
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        enemy = controller_scene(objective='', enemies=True)
        inv, clear = controller_scene('inventory'), controller_scene(objective='')
        proof = dict(verified=True, kind='inventory', session='route-session')
        returned = dict(mission='questStep', status='stopped', source=inv, result=dict(
            nativeGroup=False, nativeAttempted=True, nativeReturned=True, beforeFrameId=3,
            afterFrameId=4, pauseVerified=True, pauseProof=proof, defeatConfirmed=False))
        pilot = ReplayPilot(self.clock, [returned, dict(mission='questStep', source=clear,
            result=dict(worldVisible=True)), dict(mission='questStep', source=inv, result=dict(pausedInventory=True)),
            self.arrival(3, inv)], source=enemy)
        pilot.supports_field_combat_world_entry = mock.Mock(return_value=True)
        report = self.run_controller(pilot, allow_field_combat=True)
        self.assertEqual(report['status'], 'arrived', report.get('reason'))
        active = [r for r in pilot.calls if r['mission'] != 'observe']
        self.assertEqual([r.get('step', r['mission']) for r in active],
                         ['actTwoFieldCombat','worldInventoryClose','worldInventory','navigation'])
        self.assertEqual((active[0]['entryScene'], active[0]['expectedUid']), ('world', '693306810'))
        pilot.supports_field_combat_world_entry.assert_called_once()

    def combat_reward_frames(self):
        # Same sequence as Temple public09: attack, disappearing bar, reappearance, then the parking frame.
        frames = {}
        for frame in range(19, 25):
            o = controller_scene(objective='', enemies=frame in (19, 21))
            o.update(frameId=frame, timestamp=frame * 100)
            record_ground_scan(o)
            frames[frame] = o
        request = dict(mission='questStep', step='actTwoFieldCombat', expectedFrameId=11,
                       id='battle', session='route-session')
        key = dict(type='pauseProtectionKey', key='VK_B', frameId=24, startedAt=2401)
        event = dict(type='actTwoNativeCombat', actionId='battle:rotation:0', frameId=19,
                     startedAt=1901, finishedAt=1990)
        proof = dict(verified=True, kind='inventory', session='route-session', sourceFrameId=24, pauseFrameId=26)
        chunk = dict(nativeReturned=True, actionId=event['actionId'], beforeFrameId=19, afterFrameId=20)
        result = dict(nativeReturned=True, pauseVerified=True, pauseProof=proof, chunks=[chunk])
        receipt = dict(id='battle', status='stopped', session='route-session', frameId=27,
                       details=dict(inputEvents=[event, key], result=result))
        return dict(request=request, receipt=receipt), frames

    def test_attribute_the_second_defeat_to_ambers_volley(self):
        record, frames = self.combat_reward_frames()
        request, receipt = record['request'], record['receipt']
        request.update(createdAt=1000, deadlineMs=30000)
        events = receipt['details']['inputEvents']
        result = receipt['details']['result']
        result.update(nativeAttempted=True, beforeFrameId=19, afterFrameId=24)
        events[0]['nativeReturned'] = True
        result['chunks'][0].update(startedAt=1901, finishedAt=1990)

        # Kaeya earns EXP. A frame later he hands off to Amber.
        xp = dict(text='Character EXP × 15', x=160, y=465)
        frames[20]['ocr'].append(xp)
        timed = dict(actionId='battle:rotation:1', startedAt=2101,
                     finishedAt=2190, nativeReturned=True)
        volley = dict(beforeFrameId=21, afterFrameId=23,
                      assessment=dict(status='defeat', evidence='new_character_exp_and_clear_ground'),
                      aim=dict(shots=[dict(frameId=22)]), **timed)
        result['chunks'].append(volley)
        events.insert(1, dict(type='actTwoNativeCombat', frameId=21, **timed))
        result['gateTower'] = dict(assessment='defeat', impactFrameId=23)

        def earned(**options):
            return route_tool.field_combat_feedback(record, '693306810', frames.__getitem__, **options)

        self.assertIsNone(earned())  # Kaeya's reward cannot establish the archer kill.
        frames[23]['ocr'].append(dict(xp))
        reward = earned()
        self.assertEqual((21, 23), (reward['attackFrameId'], reward['rewardFrameId']))
        self.assertTrue(reward['measuredClear'])
        self.assertEqual(dict(reward, clearFrameId=24, source='retained-native-captures'),
                         earned(retained_clear_frame=24))
        retained = dict(route_tool.ENCOUNTERS._selected(request, receipt, [reward]))
        self.assertEqual((21, 23), (retained['tower-before'], retained['combat-reward']))

        # No new award if it was already there when Amber took aim.
        frames[21]['ocr'].append(xp)
        self.assertIsNone(earned())
        frames[21]['ocr'].remove(xp)
        for obj, key, invalid in [(events[0], 'nativeReturned', False),
                                  (volley, 'actionId', 'battle:rotation:0'),
                                  (events[0], 'finishedAt', 2102),
                                  (result['gateTower'], 'impactFrameId', 20)]:
            with self.subTest(field=key):
                value = obj[key]
                obj[key] = invalid
                self.assertIsNone(earned())
                obj[key] = value

    def test_late_combat_exp_is_joined_to_attack_and_clear_parking_frame(self):
        record, frames = self.combat_reward_frames()
        frames[23]['ocr'].append(dict(text='Character EXP × 15', x=160, y=465))
        def feedback():
            return route_tool.field_combat_feedback(record, '693306810', frames.__getitem__)
        self.assertEqual(feedback(), dict(requestId='battle', attackFrameId=19, rewardFrameId=23,
            rewardText='Character EXP × 15', minimumDefeated=1, pauseSourceFrameId=24, measuredClear=True))
        # A single reward neither establishes an empty pack nor overrides a missing/stale scan.
        for state in ('threat', 'ambiguous', 'unavailable'):
            frames[24]['hud']['enemyBarObservation']['state'] = state
            self.assertFalse(feedback()['measuredClear'])
        del frames[24]['hud']['enemyBarObservation']
        self.assertFalse(feedback()['measuredClear'])

    def test_combat_defeat_excludes_disappearance_currency_old_exp_and_foreign_sources(self):
        cases = ('missing', 'currency', 'rank', 'no quantity', 'outside', 'preexisting', 'foreign', 'foreign action',
                 'early capture', 'missing target', 'wrong original frame')
        for case in cases:
            with self.subTest(case=case):
                record, frames = self.combat_reward_frames()
                row = dict(text='Character EXP +16', x=155, y=478)
                if case != 'missing':
                    frames[22]['ocr'].append(row)
                if case == 'currency':
                    row['text'] = 'Mora × 28'
                if case == 'rank':
                    row['text'] = 'Adventure EXP +10'
                if case == 'no quantity':
                    row['text'] = 'Character EXP'
                if case == 'outside':
                    row['y'] = 180
                if case == 'preexisting':
                    frames[19]['ocr'].append(dict(text='Character EXP +12', x=180, y=470))
                if case == 'foreign':
                    frames[22]['session'] = 'different-session'
                if case == 'foreign action':
                    record['receipt']['details']['inputEvents'][0]['actionId'] = 'other:rotation:0'
                if case == 'early capture':
                    frames[20]['hud']['captureStamp']['capturedAt'] = 1900
                if case == 'missing target':
                    frames[19]['hud']['enemyBars'] = []
                if case == 'wrong original frame':
                    frames[22]['frameId'] = 23
                self.assertIsNone(route_tool.field_combat_feedback(record, '693306810', frames.__getitem__))

    def test_verified_combat_reward_resumes_suffix_in_the_existing_inventory(self):
        self.assertNotIn('towerHandoff', self.verified_reward_handoff())

    def test_verified_tower_defeat_continues_when_amber_is_still_active(self):
        report = self.verified_reward_handoff(dict(assessment='defeat', restored=False))
        self.assertFalse(report['towerHandoff']['kaeyaRestored'])
        self.assertEqual(report['towerHandoff']['rewardFrameId'], 23)

    def test_verified_encounter_resumes_at_the_segment_limit_without_rewalking(self):
        report = self.verified_reward_handoff(max_segments=1)
        self.assertEqual(report['navigationRequests'], 2)
        resume, = report['encounterResumes']
        self.assertEqual(resume['navigationId'], report['checkpointFromFailedRequest'])
        self.assertEqual(resume['rewardFrameId'], 23)

    def test_keep_hut_exp_earned_before_a_tracker_message(self):
        record, frames = self.combat_reward_frames()
        for source in frames.values():
            source['map'].update(x=-1479.46, y=2202.54)
            source['hud']['health'].update(current=4015, max=4015)

        def feedback():
            return route_tool.field_combat_feedback(record, '693306810', frames.__getitem__)

        end = frames[24]
        frames[20]['ocr'].append(dict(text='Character EXP  10', x=153, y=544))
        tracker = ['A new quest']
        end['hud']['objectives'] = tracker
        result = feedback()
        self.assertEqual(result['rewardFrameId'], 20)
        self.assertFalse(result['measuredClear'])

        frames[20]['hud']['objectives'] = tracker
        self.assertIsNone(feedback())
        frames[20]['hud']['objectives'] = []
        end['map']['x'] += 200
        self.assertIsNone(feedback())
        end['map']['x'] -= 200
        end['hud']['captureStamp']['session'] = 'old-session'
        self.assertIsNone(feedback())

    def test_only_a_fresh_elevated_camp_warning_can_follow_a_clear_melee_reward(self):
        scene = controller_scene(objective='')
        scene.update(frameId=107, timestamp=12000)
        scene['map'].update(x=-1178.78, y=2192.65)
        record_ground_scan(scene)
        h = scene['hud']
        h['enemyBarObservation'].update(state='ambiguous', candidateCount=1, acceptedCount=0,
                                         reason='unanchored_bar_shaped_components')
        h['hostileDirectionArrow'] = dict(kind='single-hostile-direction-arrow', side='left', x=474.5, y=411)
        h['enemyBarDiagnostic'] = dict(fieldCandidates=[dict(x=474.5,y=411)])
        reward = dict(requestId='fight', rewardFrameId=98, pauseSourceFrameId=99, minimumDefeated=1, measuredClear=True)
        record = dict(request=dict(id='fight',step='actTwoFieldCombat'),
                      receipt=dict(session=scene['session'],frameId=102,timestamp=10000))
        state = dict(fieldCombatRewards=[reward], records=[record])
        def search(now=12001):
            return route_tool.field_search_reward(scene, scene['ocr'][0]['text'].split()[-1], now, state)
        self.assertEqual(search(),reward)
        self.assertIsNone(search(15000))
        scene['map'].update(x=-1479.46, y=2202.54)
        h['health'].update(current=3957, max=4015)
        self.assertEqual(search(),reward)
        scene['map'].update(x=-1178.78, y=2192.65)
        scene['map']['x'] += 20
        self.assertIsNone(search())
        scene['map']['x'] -= 20
        state['fieldCameraSearches'] = [dict(combatRequestId='fight')]
        self.assertIsNone(search())

    def verified_reward_handoff(self, tower=None, max_segments=3):
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        clear, enemy, inv = controller_scene(objective=''), controller_scene(objective='', enemies=True), controller_scene('inventory')
        pause = dict(mission='questStep', source=inv, result=dict(pausedInventory=True))
        proof = dict(verified=True, kind='inventory', session='route-session')
        interruption = dict(mission='navigation', status='failed', source=inv, result=dict(status='stopped',
            reason='Enemy observed during exploration', nextWaypointIndex=1, pauseVerified=True, pauseProof=proof))
        action = dict(mission='questStep', status='stopped', source=inv, result=dict(nativeGroup=False,
            nativeAttempted=True, nativeReturned=True, beforeFrameId=19, afterFrameId=23,
            pauseVerified=True, pauseProof=proof, chunks=[{}]))
        if tower is not None:
            action['result']['gateTower'] = tower
        pilot = ReplayPilot(self.clock, [pause, interruption, dict(mission='questStep', source=enemy,
            result=dict(worldVisible=True)), pause, action, self.arrival(2, inv)], source=clear)
        pilot.archived_frame = mock.Mock()
        witness = dict(minimumDefeated=1, measuredClear=True, rewardFrameId=23)
        with mock.patch.object(route_tool, 'field_combat_feedback', return_value=witness):
            report = self.run_controller(pilot, allow_field_combat=True, max_segments=max_segments)
        self.assertEqual(report['status'], 'arrived')
        self.assertEqual(report['fieldCombatRewards'], [witness])
        self.assertEqual([r['waypoints'] for r in pilot.calls if r['mission']=='navigation'],
                         [self.points, self.points[1:]])
        combat_index = next(i for i,r in enumerate(pilot.calls) if r.get('step') == 'actTwoFieldCombat')
        self.assertEqual([r['mission'] for r in pilot.calls[combat_index + 1:]], ['observe', 'navigation'])
        return report

    def test_extended_controller_leg_bounds_each_native_request_and_keeps_legacy_limit(self):
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        clear = controller_scene(objective='')
        enemy = controller_scene(objective='', enemies=True)
        inv = controller_scene('inventory')
        pause = dict(mission='questStep', source=inv, seconds=6, result=dict(pausedInventory=True))
        proof = dict(verified=True, kind='inventory', session='route-session')
        interrupted = dict(mission='navigation', seconds=40, status='failed', source=inv, result=dict(
            status='stopped', reason='Enemy observed during exploration', nextWaypointIndex=1,
            pauseVerified=True, pauseProof=proof))
        combat = dict(mission='questStep', status='stopped', source=inv, seconds=33, result=dict(nativeGroup=False,
            nativeAttempted=True, nativeReturned=True, beforeFrameId=19, afterFrameId=23,
            pauseVerified=True, pauseProof=proof, chunks=[{}]))
        pilot = ReplayPilot(self.clock, [pause, interrupted, dict(mission='questStep', source=enemy, seconds=10,
            result=dict(worldVisible=True)), pause, combat, self.arrival(2, inv)], source=clear)
        pilot.archived_frame = mock.Mock()
        budget = []
        execute = pilot.execute
        def bounded(mission, source, fields, deadline, save_pending):
            budget.append(deadline - self.clock.monotonic())
            return execute(mission, source, fields, deadline, save_pending)
        pilot.execute = bounded
        before = self.clock.monotonic()
        with mock.patch.object(route_tool, 'field_combat_feedback', return_value=dict(minimumDefeated=1, measuredClear=True)):
            report = self.run_controller(pilot, allow_field_combat=True, deadline_ms=150000)
        self.assertEqual((report['status'], report['originalDeadlineMs']), ('arrived', 150000))
        self.assertGreater(self.clock.monotonic() - before, 90)
        self.assertLessEqual(max(budget), 90)
        self.assertEqual([r['deadlineMs'] for r in pilot.calls if r['mission']=='navigation'], [45000,45000])
        self.assertEqual([r['deadlineMs'] for r in pilot.calls if r.get('step')=='actTwoFieldCombat'], [35000])
        with self.assertRaises(route_tool.RouteError):
            self.run_controller(pilot, deadline_ms=300001)
        with self.assertRaises(route_tool.RouteError):
            route_tool.run_route(self.progress.parent, self.route, pilot.session, deadline_ms=150000)
        self.assertEqual(route_tool.run_controller.__kwdefaults__['deadline_ms'], 90000)
        self.assertEqual(route_tool.run_route.__kwdefaults__['deadline_ms'], 90000)

    def test_initial_arrow_is_camera_only_and_requires_new_measured_bars(self):
        self.check_camera_only()

    def test_look_toward_the_hut_after_knockback(self):
        self.route['waypoints'] = [dict(map='Teyvat', x=-1478.27, y=2195.04)]
        self.check_camera_only(at_hut=True)

    def test_follow_the_shooter_away_from_our_start(self):
        self.route['waypoints'] = [dict(map='Teyvat', x=-1299.41, y=2105.71)]
        self.route['startNear'] = dict(map='Teyvat', x=-1299.4, y=2102.8, radius=3)
        self.check_camera_only(torch=True)

    def check_camera_only(self, *, at_hut=False, torch=False):
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        for enabled, changed, after_bars in ((False, True, False), (True, False, False),
                                              (True, True, False), (True, True, True),
                                              (True, None, True), (True, None, False)):
            already_seen = changed is None and after_bars
            self.progress = Path(self.temp.name) / ('entry-%s-%s-%s.json' % (enabled,changed,after_bars))
            arrow = controller_scene(objective='')
            post = controller_scene(objective='', enemies=True) if after_bars else arrow
            side = 'left' if at_hut else 'right'
            if at_hut:
                arrow['map'] = post['map'] = dict(map='Teyvat', x=-1496, y=2195, cameraAngle=309)
            else:
                marker = dict(kind='single-hostile-direction-arrow', side='right', x=1451, y=428.5)
                arrow['hud'].update(hostileDirectionArrow=marker,
                                    enemyBarDiagnostic=dict(fieldCandidates=[dict(x=1451, y=428.5)]))
            if torch:
                arrow['map'].update(x=-1299.4, y=2102.8, cameraAngle=270.5)
                if after_bars:
                    post['map'] = dict(arrow['map'])
                    if changed:
                        post['map'].update(x=-1307.1, y=2099.5, cameraAngle=23.5)
            turn = dict(mission='questStep', source=post, frames=2,
                        result=dict(turnSent=True,viewChanged=changed,side=side,sourceFrameId=3,frameId=4))
            if changed is None:
                # The native controller looked again and never sent the turn.
                turn['result'] = dict(status='completed', turnSent=False)
            steps = [turn] if enabled else []
            if after_bars:
                # Stop once the real controller requests combat from its later independent sample.
                steps.append(dict(mission='questStep', status='failed'))
            pilot = ReplayPilot(self.clock, steps, source=arrow)
            execute = pilot.execute
            def measure(mission, source, fields, deadline, save_pending):
                result = execute(mission, source, fields, deadline, save_pending)
                if fields.get('step') == 'actTwoFaceFieldEnemy':
                    result['receipt']['details']['result']['capturedAt'] = self.clock.milliseconds()
                    record_ground_scan(pilot.source)
                    result['observation'] = pilot.current()
                if mission == 'observe' and not pilot.source['hud']['enemyBars']:
                    pilot.source['hud']['enemyBarObservation'].update(state='ambiguous', candidateCount=3 if at_hut else 1,
                        acceptedCount=0, reason='unanchored_bar_shaped_components')
                    result['observation'] = pilot.current()
                return result
            pilot.execute = measure
            result = self.run_controller(pilot, allow_field_combat=enabled)
            calls = [r.get('step', r['mission']) for r in pilot.calls]
            self.assertEqual(calls.count('actTwoFaceFieldEnemy'), int(enabled))
            self.assertNotIn('actTwoFaceRemainingEnemy',calls)
            self.assertNotIn('navigation',calls)
            self.assertFalse(result.get('fieldCombatRewards'))
            if enabled:
                self.assertEqual(pilot.calls[1].get('lookAt'), self.route['waypoints'][-1] if at_hut else None)
                self.assertEqual(calls[:2], ['observe','actTwoFaceFieldEnemy'])
                self.assertEqual(calls[2:], ['observe','worldInventory'] if after_bars else ['observe'] if changed else [])
                if torch:
                    self.assertTrue(pilot.calls[1]['approachShooter'])
                    self.assertLess(result['startNearVerified']['distance'], .1)
                entry = result['fieldEntryCamera']
                self.assertEqual(entry['viewChanged'], changed)
                self.assertEqual('alreadyVisibleFrameId' in entry, already_seen)
            else:
                self.assertEqual(set(calls), {'observe'})

    def test_post_defeat_arrow_requests_only_one_camera_turn_and_rechecks_ground(self):
        self.check_search_after_defeat(hill=False)

    def test_look_for_another_attacker_by_the_hut_after_a_kill(self):
        self.check_search_after_defeat(hill=True)

    def test_new_attacker_appears_after_the_ground_at_the_torch_was_clear(self):
        self.check_search_after_defeat(hill=False, by_torch=True)

    def check_search_after_defeat(self, hill, by_torch=False):
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        enemy, inv = controller_scene(objective='', enemies=True), controller_scene('inventory')
        arrow = controller_scene(objective='')
        marker = dict(kind='single-hostile-direction-arrow', side='right', x=1431.5, y=659.5)
        arrow['hud'].update(hostileDirectionArrow=marker,
                            enemyBarDiagnostic=dict(fieldCandidates=[dict(x=1431.5, y=659.5)]))
        if hill:
            # From the fire Kaeya can still look for another attacker
            # along the path, even without a single clear warning.
            hut = dict(map='Teyvat', x=-1478.27, y=2195.04)
            self.route['waypoints'] = [hut]
            arrow['map'].update(x=-1494.1, y=2194.38, cameraAngle=302)
            arrow['hud'].pop('hostileDirectionArrow')
            arrow['hud']['enemyBarDiagnostic']['fieldCandidates'] = [
                dict(x=1469.5, y=562.5),
                dict(x=1466, y=549),
                dict(x=1459, y=555.5)
            ]

        if by_torch:
            arrow['map'].update(x=-1298.4, y=2102.6)

        pause = dict(mission='questStep', source=inv, result=dict(pausedInventory=True))
        action = dict(mission='questStep', status='stopped', source=inv, frames=5, result=dict(nativeGroup=False,
            nativeAttempted=True, nativeReturned=True, beforeFrameId=4, afterFrameId=5,
            pauseVerified=True, pauseProof=dict(session='route-session', verified=True, kind='inventory'), chunks=[{}]))
        # The torch looked clear after the fight. A second enemy
        # fired at Kaeya as he tried to continue along the road.
        next_steps = []
        if by_torch:
            halt = dict(status='stopped', reason='Ground enemy scan did not establish clear ground',
                        nextWaypointIndex=0, pauseVerified=True,
                        pauseProof=dict(verified=True, kind='inventory', session='route-session'))
            next_steps.append(dict(mission='navigation', status='stopped', source=inv, result=halt))
        pilot = ReplayPilot(self.clock, [pause, action, *next_steps, dict(mission='questStep', source=arrow,
            result=dict(worldVisible=True)), dict(mission='questStep', source=arrow, result=dict(turnSent=True))],
            source=enemy)
        pilot.archived_frame = mock.Mock()
        execute = pilot.execute

        def measured(mission, source, fields, deadline, save_pending):
            outcome = execute(mission, source, fields, deadline, save_pending)
            outcome['receipt']['timestamp'] = self.clock.milliseconds()
            candidates = pilot.source['hud'].get('enemyBarDiagnostic', {}).get('fieldCandidates')
            if mission == 'observe' and candidates and not pilot.source['hud'].get('enemyBars'):
                pilot.source['hud']['enemyBarObservation'].update(
                    state='ambiguous', candidateCount=len(candidates),
                    acceptedCount=0, reason='unanchored_bar_shaped_components')
                outcome['observation'] = pilot.current()
            return outcome

        pilot.execute = measured
        def earned(record, uid, archived):
            return dict(requestId=record['request']['id'], rewardFrameId=5, pauseSourceFrameId=6,
                        minimumDefeated=1, measuredClear=by_torch)
        with mock.patch.object(route_tool, 'field_combat_feedback', side_effect=earned):
            result = self.run_controller(pilot, allow_field_combat=True)
        self.assertEqual(result['status'], 'waiting')
        after_fight = ['observe', 'navigation'] if by_torch else []
        self.assertEqual([r.get('step', r['mission']) for r in pilot.calls],
            ['observe', 'worldInventory', 'observe', 'actTwoFieldCombat', *after_fight,
             'observe', 'worldInventoryClose',
             'observe', 'actTwoFaceRemainingEnemy', 'observe'])
        self.assertEqual(len(result['fieldCameraSearches']), 1)
        self.assertIs(result['fieldCameraSearches'][0]['turnSent'], True)
        if hill:
            self.assertEqual(result['fieldCameraSearches'][0]['side'], 'left')
            turn, = [call for call in pilot.calls if call.get('step') == 'actTwoFaceRemainingEnemy']
            self.assertEqual(turn['lookAt'], hut)

    def test_threat_interrupt_preserves_completed_waypoints_before_reinspection(self):
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        inv, clear = controller_scene('inventory'), controller_scene(objective='')
        pause = dict(mission='questStep', source=inv, result=dict(pausedInventory=True))
        for index, reason in enumerate(('Enemy observed during exploration', 'Ground enemy scan did not establish clear ground')):
            self.progress = Path(self.temp.name) / ('field-interrupt-%d.json' % index)
            interruption = dict(mission='navigation', status='failed', source=inv, result=dict(
                status='stopped', reason=reason, nextWaypointIndex=1, pauseVerified=True,
                pauseProof=dict(verified=True, kind='inventory', session='route-session')))
            pilot = ReplayPilot(self.clock, [pause, interruption, dict(mission='questStep', source=clear,
                result=dict(worldVisible=True)), pause, self.arrival(2, inv)], source=clear)
            report = self.run_controller(pilot, allow_field_combat=True)
            self.assertEqual((report['status'],report['fieldRotations']), ('arrived',0))
            self.assertEqual([r['waypoints'] for r in pilot.calls if r['mission'] == 'navigation'],
                             [self.points,self.points[1:]])

    def test_slow_clear_checkpoint_reinspects_and_submits_only_the_verified_suffix(self):
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        inv, clear = controller_scene('inventory'), controller_scene(objective='')
        pause = dict(mission='questStep', source=inv, result=dict(pausedInventory=True))
        interruption = dict(mission='navigation', status='failed', frames=6, source=inv, result=dict(
            status='stopped', reason='Clear ground capture expired after passive refresh', nextWaypointIndex=1,
            pauseVerified=True, pauseProof=dict(verified=True, kind='inventory', session='route-session')))
        for scenario in ('fresh', 'two_delays','still_slow', 'bad_identity'):
            self.progress = Path(self.temp.name) / ('slow-clear-' + scenario + '.json')
            script = [pause,interruption]
            unpause = dict(mission='questStep', source=clear, result=dict(worldVisible=True))
            double = scenario in ('two_delays', 'still_slow')
            # At the second pause the new capture may expire before reaching another waypoint.
            same_place = dict(interruption, result=dict(interruption['result'], nextWaypointIndex=0))
            if double:
                script.extend([unpause,pause,same_place])
            complete = scenario in ('fresh','two_delays')
            script.extend([unpause,pause,self.arrival(2,inv) if complete else same_place])
            pilot = ReplayPilot(self.clock,script,source=clear)
            native = pilot.execute
            def with_capture_ids(mission,source,fields,deadline,pending):
                out = native(mission,source,fields,deadline,pending)
                receipt = out['receipt']
                result = receipt.get('details',{}).get('result') or {}
                if result.get('reason') == interruption['result']['reason']:
                    frame = receipt['frameId']
                    result['passiveGroundRefreshFrames'] = [frame-3,frame-2] if scenario != 'bad_identity' else [frame-2,frame-2]
                    result['expiredGroundCapture'] = dict(frameId=frame-2,capturedAt=10000,checkedAt=11113)
                    result['pauseProof'].update(sourceFrameId=frame-1,pauseFrameId=frame)
                return out
            pilot.execute = with_capture_ids
            report = self.run_controller(pilot,allow_field_combat=False)
            nav = [r['waypoints'] for r in pilot.calls if r['mission']=='navigation']
            if scenario == 'bad_identity':
                self.assertEqual(nav,[self.points]);self.assertNotIn('groundRefreshCheckpoint',report)
            else:
                count = 2 if double else 1
                self.assertEqual(nav,[self.points]+[self.points[1:]]*count)
                self.assertEqual(len(report['groundRefreshCheckpoints']), count)
                self.assertEqual(report['groundRefreshCheckpoint']['nextWaypointIndex'],1)
            self.assertEqual(report['status'],'arrived' if complete else 'stopped',report.get('reason'))

    def test_position_loss_allows_one_fresh_scene_at_the_interrupted_waypoint(self):
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        clear, inv = controller_scene(objective=''), controller_scene('inventory')
        proof = dict(verified=True, kind='inventory', session='route-session')
        original = dict(mission='navigation', status='failed', frames=4, source=inv, result=dict(
            status='stopped', reason='Minimap position not confirmed while stationary',
            nextWaypointIndex=1, pauseVerified=True, pauseProof=proof))
        for case in ('fresh','lost_again','stale_proof','obscured','skipped'):
            stop = copy.deepcopy(original)
            obscured = case in ('obscured','skipped')
            cursor = 0 if case=='obscured' else 1
            succeeds = case in ('fresh','obscured')
            authorized = case not in ('skipped','stale_proof')
            if obscured:
                stop['result'].update(reason='Travel view obscured before first step',nextWaypointIndex=cursor)
            self.progress = Path(self.temp.name)/('minimap-' + case + '.json')
            end = self.arrival(len(self.points)-cursor, inv) if succeeds else copy.deepcopy(stop)
            if succeeds:
                end['result'].update(pauseVerified=True, pauseProof=proof)
            else:
                end['result']['nextWaypointIndex'] = 0
            pilot = ReplayPilot(self.clock, [stop, dict(mission='questStep',source=clear,
                result=dict(worldVisible=True)),end], source=clear)
            pilot.continuous_walk_limit_ms = lambda _: 45000
            native = pilot.execute
            def measured(mission, source, fields, deadline, pending):
                out = native(mission, source, fields, deadline, pending)
                if mission == 'navigation':
                    receipt = out['receipt']
                    last = receipt['frameId']
                    if obscured:
                        receipt['details']['result']['fieldFrameId'] = last-1
                    receipt['details']['result']['pauseProof'].update(
                        sourceFrameId=last-1 if case!='stale_proof' else last, pauseFrameId=last)
                return out
            pilot.execute = measured
            report = self.run_controller(pilot, continuous_ground='park')
            nav = [r['waypoints'] for r in pilot.calls if r['mission']=='navigation']
            self.assertEqual(nav, [self.points] if not authorized else [self.points, self.points[cursor:]])
            self.assertEqual('positionRecheck' in report, authorized)
            self.assertEqual(report['status'], 'arrived' if succeeds else 'stopped')

    def test_canopy_enters_the_view_after_both_arrival_frames(self):
        counter = dict(map='Teyvat', x=-913.51, y=2232.67)
        stairs = dict(map='Teyvat', x=-920, y=2237)
        self.route.update(waypoints=[stairs, counter], objective=route_tool.EXPLORATION_OBJECTIVE, talkTo='Katheryne')
        desk = controller_scene(objective='')
        desk['map'].update(x=-914.6, y=2233, cameraAngle=156)
        desk['hud']['interact'] = True
        cases = ('roof', 'arrow', 'away', 'still obscured')
        for case, late in ((c, t) for c in cases for t in (False, True)):
            with self.subTest(case=case, late=late):
                self.progress = Path(self.temp.name)/f'counter-{case}-{late}.json'
                steps = [
                    dict(self.arrival(2, desk), frames=6),
                    dict(mission='questStep', source=desk, frames=4, result={}),
                    dict(self.arrival(1, desk), frames=4),
                    dict(mission='dialogue', source=desk, frames=4, result={}),
                ]
                if late:
                    # The walk finished before the canopy entered view. Only
                    # the camera and conversation remain.
                    del steps[2]
                    if case == 'still obscured':
                        steps.insert(2, steps[1].copy())
                pilot = ReplayPilot(self.clock, steps, source=controller_scene(objective=''))
                pilot.continuous_walk_limit_ms = lambda _, guild=False: 45000 if guild else 0
                native = pilot.execute
                obscured = delay_until_stationary = False

                def capture(mission, source, fields, *args):
                    nonlocal obscured, delay_until_stationary
                    response = native(mission, source, fields, *args)
                    image, result = response['observation'], response['receipt']['details']['result']
                    record_ground_scan(image)
                    n, hud = image['frameId'], image['hud']
                    if mission == 'navigation':
                        obscured = not late and (len(fields['waypoints']) > 1 or case == 'still obscured')
                        delay_until_stationary = late
                        result.update(worldArrival=dict(session=pilot.session, arrivalFrameId=n-2,
                                                        confirmedFrameId=n-1, waypoint=counter))
                    if delay_until_stationary and mission == 'observe':
                        obscured = True
                        delay_until_stationary = False
                    if fields.get('step') == 'explorationWaypointRelook':
                        obscured = late and case == 'still obscured'
                        result.update(step=fields['step'], waypoint=counter, turnSent=True, viewChanged=True,
                                      loweredCityView=True, measuredClear=True, sourceFrameId=n-2,
                                      frameId=n-1, postScan='clear', capturedAt=image['timestamp']-1)
                    if obscured:
                        hud['enemyBarObservation'].update(state='ambiguous', reason='unanchored_bar_shaped_components',
                                                          candidateCount=1, acceptedCount=0)
                        canopy = (dict(x=480.5, y=462, width=5, height=4, rectangularity=1/24) if late else
                                  dict(x=452.5, y=440.5, width=5, height=5, rectangularity=.0625))
                        hud['enemyBarDiagnostic'] = dict(fieldCandidates=[canopy])
                        if case == 'arrow':
                            hud['hostileDirectionArrow'] = True
                        if case == 'away':
                            image['map']['x'] -= 5
                    if mission == 'dialogue':
                        result.update(status='completed', reason='world_returned', talkTo='Katheryne',
                                      interactionFrameId=n-2, greetingFrameId=n-1, worldFrameId=n)
                    pilot.source = copy.deepcopy(image)
                    return response

                pilot.execute = capture
                report = self.run_controller(pilot, allow_dialogue=True, continuous_ground='world')
                path = [q['waypoints'] for q in pilot.calls if q['mission'] == 'navigation']
                actions = [q.get('step', q['mission']) for q in pilot.calls]

                retried = case in ('roof', 'still obscured')
                self.assertEqual(path, [[stairs, counter], [counter]] if retried and not late else [[stairs, counter]])
                expected_looks = 2 if late and case == 'still obscured' else int(retried)
                self.assertEqual(actions.count('explorationWaypointRelook'), expected_looks)
                self.assertEqual(actions.count('dialogue'), int(case == 'roof'))
                self.assertEqual(report['status'] == 'arrived', case == 'roof', report['reason'])
                if case == 'roof' and not late:
                    self.assertGreater(report['worldArrival']['arrivalFrameId'], report['obscuredCounter']['interruptedAt'])

    def test_walk_straight_on_after_ambers_defeat(self):
        self.checks_the_road_after_the_defeat('navigation')

    def test_walk_straight_on_when_the_first_action_is_combat(self):
        self.checks_the_road_after_the_defeat('questStep')

    def checks_the_road_after_the_defeat(self, first_action):
        """Make the real pilot do the fight and check the next action the controller sends."""
        self.route.update(objective=route_tool.EXPLORATION_OBJECTIVE,
                          waypoints=[dict(map='Teyvat', x=-1178.748, y=2208.9365)])
        finish = self.arrival(1, controller_scene('inventory'))
        finish['result'].update(pauseVerified=True, pauseProof=dict(
            session='route-session', kind='inventory', verified=True))
        pilot = ReplayPilot(self.clock, [dict(mission=first_action), finish],
                            source=controller_scene(objective='', enemies=first_action == 'questStep'))
        pilot.field_combat_capabilities = lambda _: dict(fieldCombatWorldEntry=True, resumeAfterFieldCombat=True)
        frames = {}
        pilot.archived_frame = frames.__getitem__
        pilot.continuous_walk_limit_ms = lambda _: 45000
        pilot.tower_walk_options = lambda _, *, resume: dict(fightOnContact=True, resumeAfterTower=resume)
        replay = pilot.execute

        def execute(mission, *args):
            """Have the JavaScript pilot play the actual Python-issued combat walk."""
            outcome = replay(mission, *args)
            if mission == first_action and not frames:
                request = outcome['request']
                script = """
                    const {approach,towerFight} = require(process.argv[2]);
                    approach(process.argv[1],towerFight(),{stream:true,request:JSON.parse(process.argv[3])})
                        .then(report=>console.log(JSON.stringify(report)));
                """
                reply = subprocess.run(['node', '-e', script, str(SCRIPT.parents[2]/'BetterGenshinImpact/User/JsScript/ActOnePilot'),
                    str(Path(__file__).resolve().with_name('camp-replay.cjs')), json.dumps(request)],
                    capture_output=True, encoding='utf-8', timeout=30)
                self.assertEqual(reply.returncode, 0, reply.stderr)
                played = json.loads(reply.stdout)
                self.assertNotIn('VK_B', played['inputs'])
                receipt = played['receipt']
                frames.update((o['frameId'], o) for o in played['observations'])
                self.clock.advance((receipt['timestamp'] - self.clock.milliseconds() + 1) / 1000)
                pilot.source = frames[receipt['frameId']]
                outcome.update(receipt=receipt, observation=pilot.current())
            return outcome

        pilot.execute = execute
        result = self.run_controller(pilot, allow_field_combat=True, continuous_ground='world')
        self.assertEqual(result['status'], 'arrived', result.get('reason'))
        self.assertEqual([r['mission'] for r in pilot.calls if r['mission'] != 'observe'], [first_action, 'navigation'])

        # Expire the live capture ring. Use only the images the archive selected.
        combat, walk = (r for r in result['records'] if r['request']['mission'] != 'observe')
        self.assertEqual(walk['request']['groundHandoff'], 'world')
        reward, = result['fieldCombatRewards']
        req, receipt = combat['request'], combat['receipt']
        kept = {n: frames[n] for _, n in route_tool.ENCOUNTERS._selected(req, receipt, [reward])}

        def saved():
            return route_tool.field_combat_feedback(combat, req['expectedUid'], kept.__getitem__,
                                                    retained_clear_frame=receipt['frameId'])

        self.assertEqual(saved(), dict(reward, source='retained-native-captures'))
        self.assertEqual(reward['clearFrameId'], receipt['frameId'])
        field = kept[receipt['frameId']]['hud']
        key = receipt['details']['inputEvents'][-1]
        # A saved win can only authorize walking while both of the original
        # sightings and both clear views can still be verified.
        battle = receipt['details']['result']
        contact = (battle['interruptedWalk']['fieldFrameId'] if first_action == 'navigation'
                   else req['expectedFrameId'])
        with mock.patch.dict(kept[contact]['hud']['captureStamp'], {'session': 'other'}):
            self.assertIsNone(saved())
        with mock.patch.dict(battle, {'entryFrameId': battle['entryFrameId'] + 1}):
            self.assertIsNone(saved())
        for data, name, wrong in ((field, 'hostileDirectionArrow', True),
                                 (field['health'], 'current', 1),
                                 (field['captureStamp'], 'session', 'foreign'),
                                 (key, 'finishedAt', receipt['timestamp']),
                                 (req, 'groundHandoff', 'park'),
                                 (req, 'resumeAfterTower', False)):
            with self.subTest(field=name), mock.patch.dict(data, {name: wrong}):
                self.assertIsNone(saved())

    def test_combat_on_contact_resumes_at_the_first_unfinished_waypoint(self):
        goal = dict(map='Teyvat', x=-1178.748, y=2208.9365)
        points = [dict(goal, x=-1176, y=2200), goal]
        self.route.update(objective=route_tool.EXPLORATION_OBJECTIVE, waypoints=points)
        inv, clear = controller_scene('inventory'), controller_scene(objective='')
        for case in ('contact', 'contact_then_teleport', 'unknown_peer', 'missing_frame', 'bad_cursor', 'field_combat_off'):
            with self.subTest(case=case):
                self.progress = Path(self.temp.name)/f'{case}.json'
                encounter = dict(mission='navigation', status='stopped', source=inv, frames=7)
                finish = dict(self.arrival(1, inv))
                finish['result'].update(pauseVerified=True, pauseProof=dict(
                    session='route-session', kind='inventory', verified=True))
                close = dict(mission='questStep', source=clear, result=dict(worldVisible=True))
                pilot = ReplayPilot(self.clock, [encounter, close, finish], source=clear)
                scenes = {}
                pilot.archived_frame = scenes.__getitem__
                pilot.continuous_walk_limit_ms = lambda _: 45000
                pilot.tower_walk_options = lambda _, *, resume: dict(fightOnContact=True) if case != 'unknown_peer' else {}
                original = pilot.execute

                def execute(mission, source, *args):
                    result = original(mission, source, *args)
                    if mission == 'navigation' and result['receipt']['status'] == 'stopped':
                        contact = source['frameId'] + 2
                        for i in (contact, contact+1):
                            field = controller_scene(objective='', enemies=True)
                            field.update(frameId=i, timestamp=result['request']['createdAt'] + i-contact)
                            field['map'].update(points[0])
                            record_ground_scan(field)
                            scenes[i] = field
                        if case == 'missing_frame':
                            del scenes[contact]
                        result['receipt']['details']['result'] = dict(
                            status='stopped', nativeGroup=False, nativeAttempted=True, nativeReturned=True,
                            entryScene='world', entryFrameId=contact+1, beforeFrameId=contact+1, afterFrameId=contact+2,
                            pauseProof=finish['result']['pauseProof'], pauseVerified=True,
                            interruptedWalk=dict(status='stopped', reason='Enemy observed during exploration',
                                fieldFrameId=contact, nextWaypointIndex=2 if case == 'bad_cursor' else 1))
                    return result

                pilot.execute = execute
                mode = 'park' if case == 'contact_then_teleport' else 'world'
                state = self.run_controller(pilot, allow_field_combat=case != 'field_combat_off', continuous_ground=mode)
                walks = [r for r in pilot.calls if r['mission'] == 'navigation']
                self.assertEqual(walks[0].get('fightOnContact') is True, case not in ('unknown_peer', 'field_combat_off'))
                if case.startswith('contact'):
                    self.assertEqual(state['status'], 'arrived', state.get('reason'))
                    self.assertEqual([r['waypoints'] for r in walks], [points, [goal]])
                    self.assertEqual(state['fieldRotations'], 1)
                    self.assertFalse(state.get('fieldCombatRewards'))
                else:
                    self.assertEqual(state['status'], 'stopped')
                    self.assertEqual((len(walks), state['nextWaypointIndex']), (1, 0))

    def guarded_pilot(self, source, heartbeat):
        """Use the real command writer, stopping just before it publishes to RDP."""
        pilot = object.__new__(route_tool.GuardedPilot)
        pilot.pid, pilot.root, pilot.session, pilot.wts = 123, Path(self.temp.name), source['session'], 7
        pilot.continuous = True
        pilot.pending = None
        pilot.command = mock.Mock(wraps=command_tool)
        pilot.command.require_live_controller.return_value = heartbeat
        pilot.command.maintain_receipts_for_controller.return_value = {}
        pilot._admit = mock.Mock(return_value=heartbeat)
        pilot._prepare_exploration = mock.Mock()
        return pilot

    def test_send_the_request_to_look_past_the_canopy_at_katheryne(self):
        source = controller_scene(objective='')
        source['map'].update(x=-914.69, y=2232.9, cameraAngle=162.5)
        source['timestamp'] = self.clock.milliseconds()
        record_ground_scan(source)
        # At the counter. The selected name is visible but nine pieces
        # of red trim on the canopy leave the ground scan ambiguous.
        shapes = [
            (577.5, 669.5, 17, 11, 0.119),
            (665, 647.5, 14, 11, 0.085),
            (626, 650.5, 10, 9, 0.597),
            (595.5, 663, 3, 8, 0.107),
            (609, 656, 4, 8, 0.333),
            (462.5, 717.5, 5, 5, 0),
            (604, 658.5, 4, 5, 0.25),
            (654, 639, 2, 4, 0.833),
            (673.5, 643.5, 3, 3, 0),
        ]
        parts = [dict(x=x, y=y, width=w, height=h, rectangularity=q) for x, y, w, h, q in shapes]
        source['ocr'].extend([
            {"text":"F","x":1094,"y":518,"width":53,"height":41},
            {"text":"Katheryne","x":1209,"y":515,"width":167,"height":47},
        ])
        hud = source['hud']
        hud.update(interact=True, enemyBarDiagnostic=dict(fieldCandidates=parts))
        hud['enemyBarObservation'].update(state='ambiguous', reason='unanchored_bar_shaped_components',
                                          candidateCount=len(parts))

        counter = dict(map='Teyvat', x=-913.51, y=2232.67)
        fields = dict(step='explorationWaypointRelook', objective=route_tool.EXPLORATION_OBJECTIVE,
                      expectedUid='693306810', waypoints=[counter], deadlineMs=5000, talkTo='Katheryne')
        pilot = self.guarded_pilot(source, dict(processId=123))

        def submit(**changes):
            with mock.patch.object(route_tool.time, 'time', return_value=source['timestamp']/1000):
                pilot.execute('questStep', source, fields | changes, route_tool.time.monotonic() + 90, save)

        save = mock.Mock(side_effect=RuntimeError('reached publication'))
        with self.assertRaisesRegex(RuntimeError, 'reached publication'):
            submit()
        request, = save.call_args.args
        self.assertEqual(request['talkTo'], 'Katheryne')
        save.reset_mock()

        for change in (dict(talkTo='Wagner'), dict(waypoints=[dict(counter, y=2200)])):
            with self.assertRaises(route_tool.RouteError):
                submit(**change)
        hud['hostileDirectionArrow'] = True
        with self.assertRaises(route_tool.RouteError):
            submit()
        save.assert_not_called()

    def test_send_the_long_walk_to_the_pilot_that_advertised_it(self):
        source = controller_scene(objective='')
        source['timestamp'] = self.clock.milliseconds()
        record_ground_scan(source)
        fields = dict(objective=route_tool.EXPLORATION_OBJECTIVE, groundHandoff='world',
                      expectedUid='693306810', requireMeasuredGround=True,
                      waypoints=[dict(map='Teyvat', x=-1100, y=2190)], deadlineMs=65000)
        heartbeat = dict(processId=123, continuousGroundNavigation=True, continuousWalkLimitMs=65000)
        pilot = self.guarded_pilot(source, heartbeat)

        # Stop right before writing to the game. Exercise the real
        # planner and command validator together.
        def submit():
            with mock.patch.object(route_tool.time, 'time', return_value=source['timestamp']/1000):
                pilot.execute('navigation', source, fields, route_tool.time.monotonic() + 90, save)

        save = mock.Mock(side_effect=RuntimeError('reached publication'))
        with self.assertRaisesRegex(RuntimeError, 'reached publication'):
            submit()
        request, = save.call_args.args
        self.assertEqual((request['mission'], request['deadlineMs']), ('navigation', 65000))
        save.reset_mock()

        heartbeat.pop('continuousWalkLimitMs')
        with self.assertRaises(route_tool.RouteError):
            submit()
        save.assert_not_called()
        with self.assertRaises(ValueError):
            command_tool.validate_navigation_plan(fields, 65000)

    def test_limit_belongs_to_the_pilot_that_published_the_current_frame(self):
        pilot = mock.Mock(pid=123, root=self.temp.name, session='a', wts=7)
        heartbeat = dict(processId=123, continuousGroundNavigation=True)
        read = pilot.command.require_live_controller
        read.return_value = heartbeat

        def limit(**kwargs):
            return route_tool.GuardedPilot.continuous_walk_limit_ms(pilot, dict(frameId=57), **kwargs)

        self.assertEqual(limit(), 45000)
        read.assert_called_once_with(self.temp.name, 'a', 57, 7)
        heartbeat['continuousWalkLimitMs'] = 90000
        self.assertEqual(limit(), 65000)
        self.assertEqual(limit(guild=True), 0)
        heartbeat['processId'] = 456
        with self.assertRaises(route_tool.RouteError):
            limit()

    def test_controller_requests_collection_only_on_an_exploration_walk(self):
        self.route.update(collectLoot=True, burnThorns=True, objective=route_tool.EXPLORATION_OBJECTIVE)
        for invalid in (dict(objective='Talk to Amber'), dict(talkTo='Katheryne'), dict(collectLoot='yes'), dict(burnThorns='yes')):
            with self.subTest(invalid), self.assertRaises(route_tool.RouteError):
                route_tool.validate_route(self.route | invalid)

        arrival = self.arrival(len(self.route['waypoints']), controller_scene('inventory'))
        arrival['result'].update(pauseVerified=True,
            pauseProof=dict(verified=True, session='route-session', kind='inventory'))
        pilot = ReplayPilot(self.clock, [arrival], source=controller_scene(objective=''))
        pilot.continuous_walk_limit_ms = lambda _: 45000
        result = self.run_controller(pilot, continuous_ground='park')

        self.assertEqual(result['status'], 'arrived', result.get('reason'))
        walk, = [r for r in pilot.calls if r['mission'] == 'navigation']
        self.assertIs(walk['collectLoot'], True)
        self.assertIs(walk['burnThorns'], True)
        self.assertEqual(walk['expectedUid'], result['expectedUid'])

    def test_only_extend_a_long_walk_if_the_pilot_and_route_both_have_time(self):
        # The controller spends 20 ms observing before it can walk.
        for case, limit, distance, available, expected in [
            ('field', 65000, 120, 140000, 65000),
            ('block', 65000,  32, 140000, 45000),
            ('older', 45000, 120, 140000, 45000),
            ('short', 65000, 120,  60000, 54980),
        ]:
            with self.subTest(case):
                self.progress = Path(self.temp.name) / f'{case}.json'
                start = controller_scene(objective='')
                # Walk out and back. The distance includes both sides of the bend.
                p = start['map']
                points = [dict(map=p['map'], x=p['x'] + dx, y=p['y']) for dx in (distance / 2, 0)]
                self.route.update(objective=route_tool.EXPLORATION_OBJECTIVE, waypoints=points)
                parked = controller_scene('inventory')
                arrival = self.arrival(len(points), parked)
                arrival['result'].update(pauseVerified=True,
                    pauseProof=dict(verified=True, session='route-session', kind='inventory'))

                pilot = ReplayPilot(self.clock, [arrival], source=start)
                pilot.continuous_walk_limit_ms = lambda _: limit
                result = self.run_controller(pilot, continuous_ground='park', deadline_ms=available)
                self.assertEqual(result['status'], 'arrived', result.get('reason'))
                walk, = [r for r in pilot.calls if r['mission'] != 'observe']
                self.assertEqual(walk['waypoints'], points)
                self.assertAlmostEqual(walk['deadlineMs'], expected, delta=1)

    def test_continuous_navigation_uses_normal_waypoints_and_requires_the_independent_terminal_scene(self):
        self.route['objective']=route_tool.EXPLORATION_OBJECTIVE
        for case in ('world','park','foreign','unsupported'):
            self.progress=Path(self.temp.name)/('continuous-'+case+'.json')
            clear=controller_scene(objective='')
            inv=controller_scene('inventory')
            final=copy.deepcopy(clear)
            final['map'].update(self.points[-1])
            if case=='foreign':
                final['ocr'][0]['text']='UID: 123456789'
            nav=self.arrival(3,final if case in ('world','foreign') else inv)
            nav['frames']=5
            if case=='park':
                nav['result'].update(pauseVerified=True,pauseProof=dict(verified=True,session='route-session',kind='inventory'))
            steps=[dict(mission='questStep',source=inv,result=dict(pausedInventory=True)),nav] if case=='unsupported' else [nav]
            pilot=ReplayPilot(self.clock,steps,source=clear)
            pilot.continuous_walk_limit_ms = lambda _: 45000 if case != 'unsupported' else 0
            native=pilot.execute
            def measured(mission,source,fields,deadline,pending):
                out=native(mission,source,fields,deadline,pending)
                if mission=='navigation' and case in ('world','foreign'):
                    observed=out['observation'];record_ground_scan(observed);f=observed['frameId']
                    out['receipt']['details']['result']['worldArrival']=dict(session=pilot.session,arrivalFrameId=f-2,
                        confirmedFrameId=f-1,waypoint=self.points[-1])
                return out
            pilot.execute=measured
            result=self.run_controller(pilot,continuous_ground='park' if case=='park' else 'world')
            inputs=[r for r in pilot.calls if r['mission']!='observe']
            if case=='unsupported':
                self.assertEqual([r['mission'] for r in inputs],['questStep','navigation'])
                self.assertNotIn('groundHandoff',inputs[-1])
            else:
                self.assertEqual([r['mission'] for r in inputs],['navigation'])
                self.assertEqual(inputs[0]['groundHandoff'],'park' if case=='park' else 'world')
                self.assertEqual(inputs[0]['waypoints'],self.points)
            self.assertEqual(result['status'],'stopped' if case=='foreign' else 'arrived',result.get('reason'))
            self.assertEqual('worldArrival' in result,case=='world')

    def test_walk_expired_before_submission_requires_another_decision(self):
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        for case, attempts in [('settled',2), ('new_menu',1), ('in_flight',1), ('overload',3)]:
            self.progress = Path(self.temp.name) / (case + '.json')
            pause = controller_scene('inventory')
            arrival = self.arrival(3,pause)
            arrival['result'].update(pauseVerified=True,
                pauseProof=dict(kind='inventory',session='route-session',verified=True))
            pilot = ReplayPilot(self.clock,[arrival],source=controller_scene(objective=''))
            pilot.continuous_walk_limit_ms = lambda _: 45000
            execute = pilot.execute
            images = []

            def delayed(mission, source, fields, deadline, pending):
                if mission == 'navigation':
                    images.append(source['frameId'])
                    if len(images) == 1 or case == 'overload':
                        self.clock.advance(1.285)
                        if case == 'new_menu':
                            pilot.source['hud'].update(world=False,bigMap=True)
                        if case == 'in_flight':
                            pilot.pending = {'id':'uncertain'}
                            pending(pilot.pending)
                        raise route_tool.ExpiredInputSource('Walk expired')
                return execute(mission,source,fields,deadline,pending)

            pilot.execute = delayed
            report = self.run_controller(pilot, continuous_ground='park')
            self.assertEqual(len(set(images)), attempts, report.get('reason'))
            self.assertEqual(report['status']=='arrived', case=='settled', report.get('reason'))
            submitted = sum(r['mission']=='navigation' for r in pilot.calls)
            self.assertEqual(submitted,int(case=='settled'))
            if submitted:
                self.assertEqual(report['navigationRequests'],1)

    def test_ocr_delay_replaces_the_whole_image_before_any_input(self):
        """Reproduce the 1,002 ms gate scan, both transiently and with sustained overload."""
        self.check_delayed_scan(cold_map=False)

    def test_map_duration_belongs_to_this_scan(self):
        """Elapsed time outside the map read doesn't justify retrying."""
        scene = controller_scene(objective='')
        record_ground_scan(scene)
        scene['timestamp'] += 5927
        now = scene['timestamp'] + 50
        renew = route_tool.map_delayed_ground_scan

        for duration in [None, '5770', True, -1, 1000, 60000]:
            scene['timings'] = dict(mapMs=duration)
            self.assertFalse(renew(scene, None, now))

        scene['timings'] = dict(mapMs=5770)
        self.assertTrue(renew(scene, None, now))
        self.assertFalse(renew(scene, None, now + 1000))
        scene['hud']['enemyBars'] = [dict(width=16)]
        self.assertFalse(renew(scene, None, now))
        scene['hud']['enemyBars'] = []
        scene['frameId'] += 1
        self.assertFalse(renew(scene, None, now))

    def test_cold_map_match_replaces_the_image_before_any_input(self):
        """The first map match after a live child replacement took 5,770 ms."""
        self.check_delayed_scan(cold_map=True)

    def check_delayed_scan(self, cold_map):
        """A fresh scan can resume the walk. Repeated slow scans must stop."""
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        for scene, late in [('transient',1), ('busy',2), ('overloaded',3)]:
            with self.subTest(scene=scene):
                self.progress = Path(self.temp.name) / (scene + '.json')
                clear = controller_scene(objective='')
                end = copy.deepcopy(clear)
                end['map'].update(self.points[-1])
                pilot = ReplayPilot(self.clock, [dict(self.arrival(3,end),frames=5)], source=clear)
                pilot.continuous_walk_limit_ms = lambda _: 45000
                native = pilot.execute
                images, inputs = [], []

                def delay(mission, source, fields, deadline, pending):
                    """Retain capture time through the simulated OCR and publication delay."""
                    if mission == 'observe' and len(images) >= 3:
                        raise route_tool.RouteError('End of replay')
                    out = native(mission,source,fields,deadline,pending)
                    frame = out['observation']
                    if mission == 'observe':
                        images.append(frame['frameId'])
                        if len(images) <= late:
                            if cold_map:
                                frame['hud']['enemyBarObservation'].update(
                                    state='ambiguous', candidateCount=1, reason='unanchored_bar_shaped_components')
                                pilot.source['hud']['enemyBarObservation'] = frame['hud']['enemyBarObservation']
                                pilot.source['timings'] = frame['timings'] = dict(mapMs=5770)
                            self.clock.advance(5.927 if cold_map else 1.002)
                            pilot.source['timestamp'] = frame['timestamp'] = self.clock.milliseconds()
                    else:
                        inputs.append((mission,source['frameId']))
                        record_ground_scan(frame)
                        terminal = frame['frameId']
                        out['receipt']['details']['result']['worldArrival'] = dict(
                            session=pilot.session, arrivalFrameId=terminal-2, waypoint=self.points[-1],
                            confirmedFrameId=terminal-1)

                    return out

                pilot.execute = delay
                report = self.run_controller(pilot,continuous_ground='world')
                self.assertEqual(len(report['lateGroundScans']), min(late,2))
                self.assertEqual(report['status'] == 'arrived', late < 3)
                self.assertEqual(inputs, [] if late == 3 else [('navigation',images[-1])])

    def replay_guild(self, pilot, *, before_greeting=None, after_farewell=None, on_observe=None):
        """Supply native arrival and farewell receipts; let a test delay either handoff."""
        pilot.continuous_walk_limit_ms = lambda _, guild=False: 45000 if guild else 0
        native = pilot.execute

        def visit(mission, *args):
            if mission == 'dialogue' and before_greeting:
                before_greeting(*args)
            out = native(mission, *args)
            frame = out['observation']
            n = frame['frameId']
            receipt = out['receipt']
            record_ground_scan(frame)
            receipt['timestamp'] = frame['timestamp']
            if mission == 'navigation':
                receipt['details']['result']['worldArrival'] = dict(
                    session=pilot.session, arrivalFrameId=n-2, confirmedFrameId=n-1, waypoint=self.points[-1])
            elif mission == 'dialogue':
                receipt['details']['result'] = dict(
                    status='completed', reason='world_returned', talkTo='Katheryne',
                    interactionFrameId=n-2, greetingFrameId=n-1, worldFrameId=n)
                frame['hud']['captureStamp']['capturedAt'] -= 460
                frame['hud']['enemyBarObservation']['capturedAt'] -= 460
                if after_farewell:
                    after_farewell(n)
            elif mission == 'observe' and on_observe:
                on_observe(frame)
            pilot.source = copy.deepcopy(frame)
            return out

        pilot.execute = visit
        return self.run_controller(pilot, allow_dialogue=True, continuous_ground='world')

    def test_guild_walk_rechecks_a_late_farewell_before_leaving_the_counter(self):
        self.route.update(objective=route_tool.EXPLORATION_OBJECTIVE, talkTo='Katheryne')
        field = controller_scene(objective='')
        end = copy.deepcopy(field)
        end['map'].update(self.points[-1])
        for case in ('fresh', 'late', 'older', 'warning', 'account', 'moved'):
            with self.subTest(case=case):
                self.progress = Path(self.temp.name) / f'guild-{case}.json'
                pilot = ReplayPilot(self.clock, [
                    dict(self.arrival(3, end), frames=5), dict(mission='dialogue', source=end, frames=4)
                ], source=field)
                farewell = None

                def after_farewell(n):
                    nonlocal farewell
                    farewell = n
                    if case != 'fresh':
                        self.clock.advance(2 if case == 'older' else .711)

                def on_observe(frame):
                    if farewell:
                        if case == 'warning':
                            frame['hud']['hostileDirectionArrow'] = True
                        if case == 'account':
                            frame['ocr'][0]['text'] = 'ID 000000002'
                        if case == 'moved':
                            frame['map']['y'] += 8

                report = self.replay_guild(pilot, after_farewell=after_farewell, on_observe=on_observe)
                talk = report['conversation']
                if case in ('fresh', 'late', 'older'):
                    self.assertEqual(report['status'], 'arrived', report.get('reason'))
                    self.assertEqual(talk['walkFromFrameId'], farewell + (case != 'fresh'))
                    self.assertEqual('arrivalRefresh' in talk, case != 'fresh')
                else:
                    self.assertEqual(report['status'], 'stopped')
                    self.assertNotIn('walkFromFrameId', talk)
                self.assertEqual([c['mission'] for c in pilot.calls if c['mission'] != 'observe'][:2],
                                 ['navigation', 'dialogue'])
                self.assertEqual(sum(c['mission'] == 'dialogue' for c in pilot.calls), 1)

    def test_offer_a_view_reset_when_arriving_under_the_guild_canopy(self):
        """On SIREN the prompt appeared before the final waypoint completed."""
        target = dict(map='Teyvat', x=-913.51, y=2232.67)
        self.route.update(objective=route_tool.EXPLORATION_OBJECTIVE, talkTo='Katheryne', waypoints=[target])
        source = controller_scene(objective='')
        source['map'].update(x=-914.05, y=2233.4, cameraAngle=160.5)
        source['ocr'].extend([dict(text='F', x=1094, y=518), dict(text='Katheryne', x=1210, y=519)])
        source['hud']['interact'] = True

        def under_canopy(frame):
            scan = frame['hud']['enemyBarObservation']
            scan.update(state='ambiguous', reason='unanchored_bar_shaped_components', candidateCount=1)
            frame['hud']['enemyBarDiagnostic'] = dict(fieldCandidates=[
                dict(x=474, y=660.5, width=16, height=11, rectangularity=.3, guildRoof=dict(
                    session=frame['session'], frameId=frame['frameId'], capturedAt=scan['capturedAt'],
                    left=446, top=637, width=57, height=49, orangePixels=2704,
                    fringe=dict(orangeCenterPixels=221, redPixels=1512, unmatchedPixels=0)))
            ])

        # Until the native side checks the NPC, the route can't advance or speak.
        pilot = ReplayPilot(self.clock, [dict(mission='questStep', pending=True)], source=source)
        self.replay_guild(pilot, on_observe=under_canopy)
        look, = [q for q in pilot.calls if q['mission'] != 'observe']
        self.assertEqual((look['step'], look['talkTo']), ('explorationWaypointRelook', 'Katheryne'))

    def test_unpublished_greeting_can_take_one_fresh_look_at_the_counter(self):
        self.points[-1].update(x=-913.51, y=2232.67)
        self.route.update(objective=route_tool.EXPLORATION_OBJECTIVE, talkTo='Katheryne')
        start = controller_scene(objective='')
        desk = copy.deepcopy(start)
        desk['map'].update(x=-914.043, y=2233.221)  # Recorded position after inventory closed.
        for case in ('fresh', 'late', 'late twice', 'enemy', 'switched', 'hit', 'published'):
            with self.subTest(case=case):
                self.progress = Path(self.temp.name) / f'greeting-{case}.json'
                pilot = ReplayPilot(self.clock, [
                    dict(self.arrival(3, desk), frames=5),
                    dict(mission='dialogue', source=desk, frames=4),
                ], source=start)
                attempts = []

                def before_greeting(source, fields, deadline, save_pending):
                    attempts.append(source['frameId'])
                    if case == 'fresh' or (len(attempts) == 2 and case != 'late twice'):
                        return
                    if case == 'published':
                        pilot.pending = dict(id='already-dispatched')
                        save_pending(pilot.pending)
                    self.clock.advance(1.01)
                    route_tool.require_fresh_source(source, pilot.session, self.clock.milliseconds())

                def on_observe(frame):
                    if attempts:
                        if case == 'enemy':
                            frame['hud']['enemyBars'] = [dict(x=900)]
                        if case == 'switched':
                            frame['ocr'][0]['text'] = 'ID 000000002'
                        if case == 'hit':
                            frame['hud']['health']['current'] -= 1

                report = self.replay_guild(pilot, before_greeting=before_greeting, on_observe=on_observe)

                expected = ('arrived' if case in ('fresh', 'late') else
                            'pending' if case == 'published' else 'stopped')
                self.assertEqual(report['status'], expected, report.get('reason'))
                if case == 'fresh':
                    self.assertNotIn('arrivalRefresh', report)
                if case in ('late', 'late twice'):
                    self.assertEqual(attempts, [attempts[0], attempts[0] + 1])
                else:
                    self.assertEqual(len(attempts), 1)
                conversations = sum(q['mission'] == 'dialogue' for q in pilot.calls)
                self.assertEqual(conversations, int(expected == 'arrived'))

    def test_enemy_appears_after_kaeya_stops_by_the_hut(self):
        waypoint = dict(map='Teyvat', x=-1486.92, y=2176.88)
        self.route.update(objective=route_tool.EXPLORATION_OBJECTIVE, waypoints=[
            dict(map='Teyvat', x=-1481, y=2160), waypoint])

        for case in ('warning', 'combat disabled', 'old scan', 'away', 'still threatened'):
            with self.subTest(case=case):
                self.progress = Path(self.temp.name) / f'steps-{case}.json'
                clear = controller_scene(objective='')
                clear['map'].update(x=-1487.35, y=2176.15, cameraAngle=247.5)
                danger = copy.deepcopy(clear)
                if case == 'away':
                    danger['map']['y'] -= 4
                marker = dict(x=1461, y=494.5)
                danger['hud'].update(
                    hostileDirectionArrow=dict(kind='single-hostile-direction-arrow', side='right', **marker),
                    enemyBarDiagnostic=dict(fieldCandidates=[marker]))
                look = copy.deepcopy(clear)
                look['map']['cameraAngle'] = 280
                end = danger if case == 'still threatened' else look
                script = [dict(self.arrival(2, danger), frames=5),
                          dict(mission='questStep', source=look, frames=2, result={}),
                          dict(self.arrival(1, end), frames=5)]
                pilot = ReplayPilot(self.clock, script, source=clear)
                pilot.continuous_walk_limit_ms = lambda _: 65000
                send = pilot.execute

                def game(mission, source, fields, deadline, save_pending):
                    row = send(mission, source, fields, deadline, save_pending)
                    frame = pilot.source
                    n = frame['frameId']
                    record_ground_scan(frame)
                    if frame['hud'].get('hostileDirectionArrow'):
                        frame['hud']['enemyBarObservation'].update(
                            frameId=n-1 if case == 'old scan' else n, candidateCount=1,
                            state='ambiguous', reason='unanchored_bar_shaped_components')
                    result = row['receipt']['details']['result']
                    if mission == 'navigation':
                        result['worldArrival'] = dict(session=pilot.session, arrivalFrameId=n-2,
                            waypoint=waypoint, confirmedFrameId=n-1)
                    elif fields.get('step') == 'actTwoFaceFieldEnemy':
                        result.update(side='right', sourceFrameId=n-1, frameId=n,
                                      capturedAt=frame['timestamp'], viewChanged=True, turnSent=True)
                    row.update(observation=pilot.current())
                    return row

                pilot.execute = game
                report = self.run_controller(pilot, continuous_ground='world',
                                             allow_field_combat=case != 'combat disabled')
                turned = case in ('warning', 'still threatened')
                calls = ['observe', 'navigation']
                if turned:
                    calls += ['observe', 'actTwoFaceFieldEnemy', 'observe', 'navigation']
                self.assertEqual([r.get('step', r['mission']) for r in pilot.calls], calls)
                self.assertEqual('arrivalThreat' in report, turned)
                self.assertFalse(report.get('fieldCombatRewards'))
                self.assertEqual(report['status'], 'arrived' if case == 'warning' else 'stopped')
                if turned:
                    self.assertEqual(pilot.calls[-1]['waypoints'], [waypoint])
                self.assertEqual('worldArrival' in report, case == 'warning')

    def test_continuous_arrival_late_after_receipt_wait_gets_bounded_stationary_recheck(self):
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        fresh = ('fresh','slow_ocr','no label','damaged','queued')
        for case in (*fresh, 'changed', 'too_old', 'threat', 'moved', 'foreign', 'expired', 'cached', 'brokenProof',
                     'lost receipt', 'old receipt', 'expired before sending', 'moved after queue'):
            with self.subTest(case=case):
                self.progress = Path(self.temp.name) / (case + '-arrival.json')
                clear = controller_scene(objective='')
                end = copy.deepcopy(clear)
                end['map'].update(self.points[-1])
                pilot = ReplayPilot(self.clock, [dict(self.arrival(3, end), frames=5)], source=clear)
                pilot.continuous_walk_limit_ms = lambda _: 45000
                native = pilot.execute
                terminal = None

                def measured(mission, source, fields, deadline, pending):
                    nonlocal terminal
                    out = native(mission, source, fields, deadline, pending)
                    frame = out['observation']
                    if mission == 'navigation':
                        terminal = frame['frameId']
                        record_ground_scan(frame)
                        out['receipt']['details']['result']['worldArrival'] = dict(
                            session=pilot.session, arrivalFrameId=terminal-2, waypoint=self.points[-1],
                            confirmedFrameId=terminal if case == 'brokenProof' else terminal-1)
                        account = next(r for r in frame['ocr'] if r['x'] > 1600 and r['y'] > 1020)
                        if case == 'no label':
                            frame['ocr'].remove(account)
                        elif case == 'damaged':
                            account['text'] = account['text'].replace('UID', 'UD')
                        elif case == 'changed':
                            account['text'] = 'ID 000000001'
                        elif case in ('queued','lost receipt','old receipt','expired before sending','moved after queue'):
                            if case != 'lost receipt':
                                out['receipt']['timestamp'] = frame['timestamp'] + (1001 if case == 'expired before sending' else 0)
                            self.clock.advance(12 if case == 'old receipt' else 3.214)
                        else:
                            self.clock.advance(1.011)
                    elif mission == 'observe' and terminal is not None:
                        if case == 'foreign':
                            frame['ocr'][0]['text'] = 'UID: 123456789'
                        elif case == 'threat':
                            frame['hud']['enemyBarObservation']['state'] = 'threat'
                        elif case in ('moved', 'moved after queue'):
                            frame['map']['x'] += 3
                        elif case == 'too_old':
                            self.clock.advance(3.001)
                        elif case == 'slow_ocr' and frame['frameId'] == terminal + 1:
                            self.clock.advance(1.7)
                            frame['timestamp'] = self.clock.milliseconds()
                        elif case == 'expired':
                            self.clock.advance(1.011)
                        elif case == 'cached':
                            for tag in ('captureStamp', 'enemyBarObservation'):
                                frame['hud'][tag]['capturedAt'] -= 200
                    return out

                pilot.execute = measured
                report = self.run_controller(pilot, continuous_ground='world')
                self.assertEqual(report['status'], 'arrived' if case in fresh else 'stopped', report.get('reason'))
                self.assertEqual([r['mission'] for r in pilot.calls if r['mission'] != 'observe'], ['navigation'])
                self.assertEqual(len([r for r in pilot.calls if r['expectedFrameId'] >= terminal]),
                                 {'changed':0, 'brokenProof':0, 'expired':3, 'slow_ocr':2,
                                  'lost receipt':0, 'old receipt':0, 'expired before sending':0}.get(case,1))
                if case in fresh:
                    self.assertEqual(report['worldArrival']['terminalFrameId'], terminal + (2 if case=='slow_ocr' else 1))
                    self.assertEqual(report['arrivalRefresh']['previousFrameId'], terminal)
                if case in ('fresh', 'slow_ocr'):
                    self.assertGreater(report['arrivalRefresh']['previousAgeMs'], 1000)
                    self.assertEqual(report['nextWaypointIndex'], len(self.points))

    def test_exploration_pack_requires_matching_counts_without_a_candidate_list_and_opt_in(self):
        now = self.clock.milliseconds()
        base = controller_scene(objective='', enemies=True)
        base['timestamp'] = now
        def phase(source, enabled):
            return route_tool.route_phase(source, '693306810', [route_tool.EXPLORATION_OBJECTIVE],
                allow_dialogue=False, journal_resume=False, now_ms=now, allow_field_combat=enabled)[0]
        for count in (1, 2, 3, 4):
            sample = copy.deepcopy(base)
            sample['hud']['enemyBars'] = [dict(x=1069-i*33,y=412-i*34,width=64,height=3,
                                                rectangularity=.95) for i in range(count)]
            record_ground_scan(sample)
            self.assertEqual(phase(sample, True), 'fieldCombat' if count <= 3 else 'wait')
            self.assertEqual(phase(sample, False), 'wait')
            sample['hud']['enemyBarObservation']['candidateCount'] += 1
            self.assertEqual(phase(sample, True), 'wait')



    def test_injured_kaeya_can_get_to_the_lake_statue(self):
        now = self.clock.milliseconds()
        scene = controller_scene(objective='')
        scene['timestamp'] = now
        scene['map'].update(x=-1329.83, y=2564.20)
        scene['hud']['health'].update(current=3315, max=4015)
        statue = dict(map='Teyvat', x=-1323.47, y=2566.12)

        def phase(*waypoints):
            record_ground_scan(scene)
            return route_tool.route_phase(scene, '693306810', [route_tool.EXPLORATION_OBJECTIVE],
                allow_dialogue=False, journal_resume=False, now_ms=now, waypoints=waypoints)[0]

        self.assertEqual(phase(statue), 'navigation')
        self.assertEqual(phase(), 'wait')
        self.assertEqual(phase(statue, dict(statue, x=-1310)), 'wait')

        scene['map']['y'] -= 3
        self.assertEqual(phase(statue), 'wait')
        scene['map']['y'] += 3
        scene['hud']['enemyBars'] = [dict(x=950, y=420, width=68, height=6, rectangularity=1)]
        self.assertEqual(phase(statue), 'wait')

    def test_kaeya_can_engage_the_cooking_group_with_the_hut_guards(self):
        now = self.clock.milliseconds()
        scene = controller_scene(objective='', enemies=True)
        scene['timestamp'] = now
        scene['map'].update(x=-1485.42, y=2178.89)
        hud = scene['hud']
        hud['health'].update(max=4015, current=3820)
        hud['enemyBars'] = [dict(x=1200-150*i, y=530, width=62, height=6, rectangularity=.98)
                            for i in range(5)]
        record_ground_scan(scene)

        def phase():
            return route_tool.route_phase(scene, '693306810', [route_tool.EXPLORATION_OBJECTIVE],
                allow_dialogue=False, journal_resume=False, now_ms=now, allow_field_combat=True)[0]

        hud['enemyBarDiagnostic'] = {'fieldCandidates': hud['enemyBars']}
        self.assertEqual(phase(), 'fieldCombat')

        # The camera was pointed down. A guard's bar appeared near
        # the top alongside the rest of the group.
        hud['enemyBars'][0].update(y=161, width=68, height=4)
        self.assertEqual(phase(), 'fieldCombat')
        hud['enemyBars'][0]['width'] = 23
        self.assertEqual(phase(), 'wait')
        hud['enemyBars'][0]['width'] = 68

        scene['map']['y'] += 100
        self.assertEqual(phase(), 'wait')
        scene['map']['y'] -= 100
        hud['enemyBars'][0]['x'] = 1700
        self.assertEqual(phase(), 'wait')
        hud['enemyBars'][0]['x'] = 1200
        del hud['enemyBarDiagnostic']
        self.assertEqual(phase(), 'wait')

    def test_smaller_guards_reach_kaeya_below_the_platform(self):
        fixture = Path(__file__).with_name('fixtures') / 'gate-guards-joining.json'
        fields = json.loads(fixture.read_text(encoding='utf-8'))[-2:]
        for source in fields:
            now = source['timestamp']
            self.assertTrue(route_tool.ground_scan_has_combat_pack(source, now))
            self.assertFalse(route_tool.ground_scan_has_combat_pack(source, now + 2001))

            # Even when the detector affirms all four bars, three ground
            # enemies in a different scene can't authorize this handoff.
            variants = [
                lambda f: f['map'].update(x=0),
                lambda f: f['map'].update(cameraAngle=120),
                lambda f: min(f['hud']['enemyBars'], key=lambda b: b['y']).update(x=1500),
                lambda f: [b.update(x=200) for b in f['hud']['enemyBars'] if b['y'] > 360],
            ]
            for edit in variants:
                changed = json.loads(json.dumps(source))
                edit(changed)
                self.assertFalse(route_tool.ground_scan_has_combat_pack(changed, now))

    def test_tower_camp_respawn_with_three_melee_enemies_and_an_elevated_archer(self):
        field = controller_scene(objective='', enemies=True)
        field['map'].update(x=-1181.8, y=2202.5)
        hud = field['hud']
        # At the respawn, only the nearest club enemy was already in sword range.
        hud['enemyBars'] = [dict(x=x, y=y, width=w, height=h, rectangularity=0.95) for x, y, w, h in (
            (448.5, 528.5, 109, 9), (438, 490, 78, 6), (570, 467, 72, 6), (598, 218.5, 66, 5))]
        record_ground_scan(field)
        hud['enemyBarDiagnostic'] = dict(fieldCandidates=hud['enemyBars'][:])
        def ready():
            return route_tool.ground_scan_has_combat_pack(field, field['timestamp'])
        self.assertTrue(ready())
        # Displacement to the right of the south end of the firing lane.
        field['map'].update(x=-1181.3418 + 9, y=2194.7031)
        self.assertTrue(ready())
        field['map']['x'] += 0.01
        self.assertFalse(ready())
        field['map']['x'] -= 2
        self.assertTrue(ready())
        field['map']['map'] = 'other'
        self.assertFalse(ready())
        field['map']['map'] = 'Teyvat'
        for bar in [dict(width=84), dict(height=0), dict(rectangularity=None), dict(x='448'), dict(y=900)]:
            closest = hud['enemyBars'][0]
            hud['enemyBars'][0] = {**closest, **bar}
            self.assertFalse(ready())
            hud['enemyBars'][0] = closest
        hud['enemyBarDiagnostic']['fieldCandidates'].pop()
        self.assertFalse(ready())

    def test_temple_accepted_hostiles_survive_rejected_field_fragments(self):
        now = self.clock.milliseconds()
        # Slime clearing frames 25 and 26. The small red pieces below the acceptance threshold
        # remain in the ground diagnostic, but they are not separate hostile targets.
        for geometry, accepted in (
                ([(1344,440,64,6),(1538,446,52,4),(1506,446,8,4),(1498,446,4,4)], 2),
                ([(1535.5,446,57,4),(1498,446,4,4)], 1)):
            source = controller_scene(objective='')
            source['timestamp'] = now
            components = [dict(x=x,y=y,width=w,height=h) for x,y,w,h in geometry]
            hud = source['hud']
            hud['enemyBars'] = components[:accepted]
            record_ground_scan(source)
            scan = hud['enemyBarObservation']
            scan.update(candidateCount=len(components), reason='outdoor_bar_candidates')
            hud['enemyBarDiagnostic'] = dict(level='any', fieldCandidates=components)
            def phase(at=now):
                return route_tool.route_phase(source, '693306810', [route_tool.EXPLORATION_OBJECTIVE],
                    allow_dialogue=False, journal_resume=False, now_ms=at, allow_field_combat=True)[0]
            self.assertEqual(phase(), 'fieldCombat')
            self.assertEqual(phase(now + 2001), 'wait')
            self.assertFalse(route_tool.ground_scan_is_clear(source, now))
            scan['candidateCount'] -= 1
            self.assertEqual(phase(), 'wait')
            scan['candidateCount'] = len(components)
            hud['enemyBarDiagnostic']['overloaded'] = True
            self.assertEqual(phase(), 'wait')
            hud['enemyBarDiagnostic']['overloaded'] = False
            scan['acceptedCount'] = 0
            self.assertEqual(phase(), 'wait')
            hud['enemyBars'] = []
            scan['state'] = 'ambiguous'
            self.assertEqual(phase(), 'wait')
            self.assertFalse(route_tool.ground_scan_is_clear(source, now))

    def test_recent_positive_scan_can_park_for_native_remeasurement_under_capture_load(self):
        now = self.clock.milliseconds()
        source = controller_scene(objective='', enemies=True)
        source['timestamp'] = now - 1316
        record_ground_scan(source)
        source['timestamp'] += 949  # Measured native OCR and publication on Temple frame 36.
        def phase(at):
            return route_tool.route_phase(source, '693306810', [route_tool.EXPLORATION_OBJECTIVE],
                allow_dialogue=False, journal_resume=False, now_ms=at, allow_field_combat=True)[0]
        self.assertEqual(phase(now), 'fieldCombat')
        self.assertEqual(phase(now + 685), 'wait')
        source['hud']['enemyBars'] = []
        source['timestamp'] = now - 1316
        record_ground_scan(source)
        self.assertEqual(phase(now), 'wait')

    def test_field_encounter_rejects_ambiguous_scan_or_failed_rotation(self):
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        now = self.clock.milliseconds()
        enemy = controller_scene(objective='', enemies=True)
        enemy['timestamp'] = now
        record_ground_scan(enemy)
        for key, value in [('candidateCount',2), ('capturedAt',now-1), ('state','clear')]:
            sample = copy.deepcopy(enemy)
            sample['hud']['enemyBarObservation'][key] = value
            phase, _ = route_tool.route_phase(sample, '693306810', [self.route['objective']],
                allow_dialogue=False, journal_resume=False, now_ms=now, allow_field_combat=True)
            self.assertEqual(phase, 'wait')
        inv = controller_scene('inventory')
        pilot = ReplayPilot(self.clock, [dict(mission='questStep', source=inv, result=dict(pausedInventory=True)),
            dict(mission='questStep', status='stopped', source=inv, result=dict(nativeAttempted=False,
                nativeReturned=False, pauseVerified=True))], source=enemy)
        report = self.run_controller(pilot, allow_field_combat=True)
        self.assertEqual((report['status'],report['fieldRotations']), ('stopped',0))
        self.assertEqual(pilot.calls[-1]['step'], 'actTwoFieldCombat')

    def test_exploration_threat_low_health_and_oversized_route_refuse(self):
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        for index, mutation in enumerate([
            lambda x: x['hud'].update(enemyBars=[{}]),
            lambda x: x['hud']['health'].update(current=849),
            lambda x: x['hud'].update(objectives=['Defeat all opponents 1/3'])]):
            self.progress = Path(self.temp.name) / ('explore-' + str(index) + '.json')
            source = controller_scene(); source['hud']['objectives'] = []; mutation(source)
            pilot = ReplayPilot(self.clock, source=source)
            self.assertEqual(self.run_controller(pilot)['status'], 'waiting')
            self.assertEqual([r['mission'] for r in pilot.calls], ['observe'])
        self.route['waypoints'] = self.points * 2
        pilot = ReplayPilot(self.clock)
        with self.assertRaisesRegex(ValueError, '1..4'):
            self.run_controller(pilot)
        self.assertEqual(pilot.calls, [])

    def test_only_same_capture_measured_clear_allows_exploration(self):
        now = self.clock.milliseconds()
        source = controller_scene()
        source.update(timestamp=now)
        source['hud']['objectives'] = []

        def phase(observation, at=now):
            return route_tool.route_phase(observation, '693306810', [route_tool.EXPLORATION_OBJECTIVE],
                allow_dialogue=False, journal_resume=False, now_ms=at)[0]

        # Older reports seeded enemyBars=[] even when the detector never ran.
        self.assertEqual(phase(source), 'wait')
        record_ground_scan(source)
        self.assertEqual(phase(source), 'navigation')
        self.assertEqual(phase(source, now + 1001), 'wait')
        for fields in ({'state': 'ambiguous'}, {'state': 'unavailable'}, {'state': 'overloaded'},
                       {'candidateCount': 1}, {'acceptedCount': 1}, {'candidateCount': False},
                       {'session': 'different'}, {'frameId': 2}, {'capturedAt': now - 1}):
            with self.subTest(fields=fields):
                changed = copy.deepcopy(source)
                changed['hud']['enemyBarObservation'].update(fields)
                self.assertEqual(phase(changed), 'wait')

    def test_climb_time_reserve_resumes_only_unreached_waypoints(self):
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        inv, clear = controller_scene('inventory'), controller_scene(objective='')
        stopped = dict(status='stopped', reason='Navigation stopped before movement to reserve incidental-climb recovery time',
                       nextWaypointIndex=2, pauseVerified=True,
                       pauseProof=dict(verified=True, kind='inventory', session='route-session'))
        pilot = ReplayPilot(self.clock, [dict(mission='questStep', source=inv, result=dict(pausedInventory=True)),
            dict(mission='navigation', status='failed', source=inv, result=stopped),
            self.arrival(1, inv)], source=clear)
        self.assertEqual(self.run_controller(pilot)['status'], 'arrived')
        self.assertEqual([r['waypoints'] for r in pilot.calls if r['mission'] == 'navigation'],
                         [self.points,self.points[2:]])

    def test_exploration_deadline_uses_exact_inventory_pause_proof(self):
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        source = controller_scene(); source['hud']['objectives'] = []
        inventory = controller_scene('inventory')
        pilot = ReplayPilot(self.clock, [dict(mission='questStep', source=inventory,
            result=dict(status='completed', pausedInventory=True)),
            dict(mission='navigation', status='failed', source=inventory, result=dict(status='stopped',
                reason='Navigation deadline reached', nextWaypointIndex=1, pauseVerified=True,
                pauseProof=dict(verified=True, kind='inventory', session='route-session'))),
            self.arrival(2, inventory)], source=source)
        report = self.run_controller(pilot)
        self.assertEqual(report['status'], 'arrived')
        self.assertEqual([r['mission'] for r in pilot.calls if r['mission'] != 'observe'],
                         ['questStep', 'navigation', 'navigation'])

    def test_unknown_terminal_outcome_keeps_pending_and_never_replays(self):
        pilot = ReplayPilot(self.clock, [dict(mission='navigation', pending=True)])
        report = self.run_controller(pilot)
        self.assertEqual(report['status'], 'pending')
        self.assertEqual(report['pending'], pilot.calls[-1])
        self.assertEqual(len(pilot.calls), 2)

    def test_foreign_receipt_is_not_a_retired_mission(self):
        item = self.arrival(3)
        item['foreign'] = True
        pilot = ReplayPilot(self.clock, [item])
        self.assertEqual(self.run_controller(pilot)['status'], 'pending')
        self.assertEqual(len(pilot.calls), 2)

    def test_malformed_cursor_does_not_advance_or_submit_again(self):
        item = self.handoff()
        item['result']['navigation']['nextWaypointIndex'] = True
        pilot = ReplayPilot(self.clock, [item])
        report = self.run_controller(pilot)
        self.assertEqual((report['status'], report['nextWaypointIndex']), ('stopped', 0))
        self.assertEqual(len(pilot.calls), 2)

    def test_account_health_modal_and_objective_refusals_are_passive(self):
        variants = []
        wrong = controller_scene(); wrong['ocr'][0]['text'] = 'UID: 111111111'; variants.append(wrong)
        low = controller_scene(); low['hud']['health']['current'] = 599; variants.append(low)
        variants.extend([controller_scene('modal'), controller_scene(objective='Unreviewed objective')])
        bad = controller_scene(); bad['ocr'].append(None); variants.append(bad)
        for index, source in enumerate(variants):
            with self.subTest(index=index):
                self.progress = Path(self.temp.name) / (str(index) + '.json')
                pilot = ReplayPilot(self.clock, source=source)
                self.assertEqual(self.run_controller(pilot)['status'], 'waiting')
                self.assertEqual([x['mission'] for x in pilot.calls], ['observe'])

    def test_completed_phase_with_unchanged_enemy_is_not_retried(self):
        pilot = ReplayPilot(self.clock, [dict(mission='combat', source=controller_scene(enemies=True),
            result=dict(status='completed', outcome='objective_completed'))], source=controller_scene(enemies=True))
        self.assertEqual(self.run_controller(pilot)['status'], 'waiting')
        self.assertEqual(len([x for x in pilot.calls if x['mission'] == 'combat']), 1)

    def test_unapproved_objective_after_handoff_does_not_continue(self):
        pilot = ReplayPilot(self.clock, [self.handoff(controller_scene(objective='Go to Liyue'))])
        report = self.run_controller(pilot)
        self.assertEqual((report['status'], report['nextWaypointIndex']), ('waiting', 1))
        self.assertEqual(len([x for x in pilot.calls if x['mission'] == 'navigation']), 1)

    def test_original_deadline_is_not_reset_for_dialogue(self):
        item = self.handoff(controller_scene('dialogue')); item['seconds'] = 30
        pilot = ReplayPilot(self.clock, [item])
        report = self.run_controller(pilot, allow_dialogue=True)
        self.assertEqual(report['status'], 'stopped')
        self.assertIn('original deadline', report['reason'])
        self.assertFalse(any(x['mission'] == 'dialogue' for x in pilot.calls))

    def test_stop_before_first_request_has_no_mission(self):
        pilot = ReplayPilot(self.clock); pilot.stop = True
        self.assertEqual(self.run_controller(pilot)['status'], 'stopped')
        self.assertEqual(pilot.calls, [])

    def test_existing_progress_is_never_restarted(self):
        self.progress.write_text('{"pending":"original"}', encoding='utf-8')
        pilot = ReplayPilot(self.clock)
        with self.assertRaises(FileExistsError):
            self.run_controller(pilot)
        self.assertEqual(pilot.calls, [])

    def test_freshness_rejects_old_future_and_foreign_sources(self):
        source = controller_scene(); source['timestamp'] = self.clock.milliseconds()
        for patch in ({'timestamp': source['timestamp'] - 1001}, {'timestamp': source['timestamp'] + 1},
                      {'session': 'foreign-session'}, {'frameId': True}):
            with self.subTest(patch=patch), self.assertRaises(route_tool.RouteError):
                route_tool.require_fresh_source(dict(source, **patch), 'route-session', self.clock.milliseconds())

    def test_real_cli_help_and_controller_entrypoint(self):
        result = subprocess.run([sys.executable, '-B', str(SCRIPT), '--help'], text=True, capture_output=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('--controller', result.stdout)
        self.assertIn('--continue-objective', result.stdout)
        route = Path(self.temp.name) / 'route.json'; route.write_text(json.dumps(self.route), encoding='utf-8')
        pilot = ReplayPilot(self.clock, [self.arrival(3)])
        pilot.close = mock.Mock()
        args = [str(SCRIPT), str(route), '--controller', '--session', pilot.session,
                '--app-dir', str(Path(self.temp.name) / 'app'), '--process-id', '42',
                '--expected-windows-session-id', '3', '--expected-uid', '693306810', '--progress', str(self.progress)]
        actual = route_tool.run_controller
        def run(*args, **kwargs):
            return actual(*args, **kwargs, monotonic=self.clock.monotonic, clock_ms=self.clock.milliseconds, emit=lambda _: None)
        with mock.patch.object(sys, 'argv', args), mock.patch.object(route_tool, 'GuardedPilot', return_value=pilot), \
                mock.patch.object(route_tool, 'run_controller', side_effect=run), mock.patch('builtins.print'):
            route_tool.main()
        pilot.close.assert_called_once()
        self.assertEqual(read_json(self.progress)['status'], 'arrived')


class GuardedPilotProtocolTests(unittest.TestCase):
    """Exercise real file publication/receipt helpers with only OS/native calls replaced."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.app = Path(self.temp.name) / 'app'
        self.root = self.app / 'User/JsScript/ActOnePilot'; self.root.mkdir(parents=True)
        self.clock = ControllerClock(); self.stop = Path(self.temp.name) / 'STOP'
        self.source = controller_scene(); self.source['timestamp'] = self.clock.milliseconds()
        self.writes = []; self.pending_mode = False; self.foreign_on_stop = False
        self.save_frame(self.source)
        self.write_heartbeat('idle', 1)
        with mock.patch.object(route_tool.GuardedPilot, '_owner', return_value={}):
            self.pilot = route_tool.GuardedPilot(self.app, 'route-session', 42, 3, [self.stop])
        self.pilot.nonce = 'a' * 32
        self.command = self.pilot.command
        self.command.query_verified_service_status = mock.Mock(side_effect=self.owner)
        require = self.command.require_live_controller
        self.command.require_live_controller = lambda *args, **kwargs: require(*args, **kwargs,
            now_ms=self.clock.milliseconds(), process_verifier=lambda *_: None,
            service_status_query=self.command.query_verified_service_status)
        self.command.maintain_receipts_for_controller = mock.Mock(return_value={'status': 'unchanged'})
        actual_atomic = self.command.atomic
        def publish(path, value, **kwargs):
            actual_atomic(path, value, **kwargs)
            self.writes.append((path.name, copy.deepcopy(value)))
            if path.name == 'request.json':
                if self.pending_mode:
                    self.write_heartbeat('running', self.source['frameId'], value['id'])
                else:
                    self.terminal(value)
            elif path.name == 'stop.json':
                self.terminal(read_json(self.root / 'request.json'), status='stopped')
        self.command.atomic = publish
        self.fake_time = types.SimpleNamespace(time=lambda: self.clock.milliseconds() / 1000,
            monotonic=self.clock.monotonic, sleep=self.sleep)
        self.route_time = mock.patch.object(route_tool, 'time', self.fake_time); self.route_time.start()
        self.command.time = self.fake_time

    def tearDown(self):
        self.route_time.stop()
        self.temp.cleanup()

    def save_frame(self, source):
        path = self.root / 'observations' / source['session'] / ('frame-' + str(source['frameId']).zfill(4) + '.json')
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(source), encoding='utf-8')
        (self.root / 'observation.json').write_text(json.dumps(source), encoding='utf-8')
        self.source = source

    def test_look_downhill_from_the_steps(self):
        self.check_hut_camera_request(x=-1478.71, y=2201.26, cameraAngle=138)

    def test_look_toward_the_hut_reaches_the_request_file_after_revalidation(self):
        self.check_hut_camera_request(x=-1496, cameraAngle=309.5)

    def test_after_a_fight_on_the_torch_road(self):
        self.source = controller_scene(objective='')
        self.source.update(
            frameId=201, timestamp=self.clock.milliseconds(),
            screenshotPath='observations/route-session/frame-0201.png',
            map=dict(map='Teyvat', x=-1295.35, y=2101.96, cameraAngle=325))
        record_ground_scan(self.source)
        hud = self.source['hud']
        hud['enemyBarObservation'].update(
            state='ambiguous', candidateCount=1, reason='unanchored_bar_shaped_components')
        hud['enemyBarDiagnostic'] = dict(fieldCandidates=[dict(x=1461.5, y=511)])
        hud['hostileDirectionArrow'] = dict(
            kind='single-hostile-direction-arrow', side='right', x=1461.5, y=511)
        self.save_frame(self.source)
        self.write_heartbeat('idle', 201)

        def face_archer(**extra):
            turn = dict(step='actTwoFaceRemainingEnemy',
                        combatRequestId='mission-' + 'a' * 32, rewardFrameId=182)
            self.pilot.execute('questStep', self.source, dict(turn, **extra),
                               self.clock.monotonic() + 10, lambda _: None)

        with self.assertRaisesRegex(route_tool.RouteError, 'mission fields'):
            face_archer(expectedUid='693306810')
        self.assertFalse(self.writes)

        self.assertFalse(route_tool.enemy_search_options({}, self.source, [], 14.9))
        options = route_tool.enemy_search_options({}, self.source, [], 15)
        self.assertEqual(options, dict(approachShooter=True, deadlineMs=9000))
        face_archer(**options)
        request, = [r for path, r in self.writes if path == 'request.json']
        self.assertEqual(request['rewardFrameId'], 182)
        self.assertEqual(request['expectedFrameId'], 201)
        self.assertNotIn('expectedUid', request)

    def check_hut_camera_request(self, **pose):
        hut = dict(map='Teyvat', x=-1478.27, y=2195.04)
        self.source = controller_scene(objective='')
        self.source.update(timestamp=self.clock.milliseconds(),
                           map=dict(hut, **pose))
        record_ground_scan(self.source)
        scan = self.source['hud']['enemyBarObservation']
        scan.update(state='ambiguous', candidateCount=2, acceptedCount=0,
                    reason='unanchored_bar_shaped_components')
        self.save_frame(self.source)

        def turn(**options):
            fields = dict(step='actTwoFaceFieldEnemy', expectedUid='693306810')
            return self.pilot.execute('questStep', self.source, dict(fields, **options),
                                      self.clock.monotonic() + 10, lambda _: None)

        for invalid in ({}, dict(lookAt=None), dict(lookAt=dict(hut, x=-1475)),
                        dict(lookAt=hut, expectedUid='1' * 9)):
            with self.subTest(invalid=invalid), self.assertRaises(route_tool.RouteError):
                turn(**invalid)
        self.assertFalse(self.writes)

        with self.assertRaisesRegex(route_tool.RouteError, 'only follow a shot'):
            turn(lookAt=hut, approachShooter=True)
        self.assertEqual(turn(lookAt=hut)['receipt']['status'], 'completed')
        request, = [q for name, q in self.writes if name == 'request.json']
        self.assertEqual(request['lookAt'], hut)

    def test_guild_seam_can_request_a_look(self):
        self.check_counter_publication(seam=True)

    def test_guild_fragments_can_request_a_horizontal_look_only(self):
        self.check_counter_publication(seam=False)

    def test_turn_if_the_market_tent_lit_up(self):
        fringe = dict(orangeCenterPixels=225, redPixels=739, unmatchedPixels=0)
        self.check_counter_publication(True, orangePixels=2258, fringe=fringe)

    def test_the_statue_can_share_the_instruction_line_with_a_party_heading(self):
        source = dict(hud={}, ocr=[
            dict(text=" In combat Click on the character portrait to restore HP", x=23, y=27),
            dict(text="Statue's Blessing", x=1515, y=23)
        ])
        self.assertTrue(route_tool.at_open_statue(source))
        source['ocr'][0]['y'] += 70
        self.assertFalse(route_tool.at_open_statue(source))
        source['ocr'].pop(0)
        self.assertFalse(route_tool.at_open_statue(source))

    def test_publish_a_blessing_for_the_verified_account(self):
        uid = '123456789'
        self.source['map'].update(x=-1325.43, y=2565.61)
        self.source['hud'].update(health=dict(current=3315, max=4015))
        self.source['ocr'][0]['text'] = 'UID: ' + uid
        self.save_frame(self.source)

        def visit(account):
            args = dict(step='receiveStarfellBlessing', expectedUid=account)
            return self.pilot.execute('questStep', self.source, args, self.clock.monotonic()+40, lambda _: None)

        with self.assertRaisesRegex(route_tool.RouteError, 'original account'):
            visit('987654321')
        self.assertFalse(self.writes)
        self.assertEqual(visit(uid)['receipt']['status'], 'completed')
        request, = [q for filename, q in self.writes if filename == 'request.json']
        self.assertEqual((request['step'], request['expectedUid']), ('receiveStarfellBlessing', uid))

    def check_counter_publication(self, seam, **material):
        """Test the frame on which the old controller never asked the game to turn."""
        uid = '1' * 9
        target = dict(map='Teyvat', x=-920, y=2237)
        self.source['ocr'][0]['text'] = 'UID: ' + uid
        self.source['map'].update(x=-914.08, y=2233.35, cameraAngle=326)
        record_ground_scan(self.source)
        hud = self.source['hud']
        fragments = measured_guild_fragments()
        hud.update(objectives=[], interact=True, enemyBarDiagnostic=dict(fieldCandidates=fragments))
        scan = hud['enemyBarObservation']
        scan.update(state='ambiguous', reason='unanchored_bar_shaped_components', candidateCount=len(fragments))
        self.save_frame(self.source)

        def send(**view):
            args = dict(step='explorationWaypointRelook', waypoints=[target], expectedUid=uid,
                        objective=route_tool.EXPLORATION_OBJECTIVE, deadlineMs=5000, **view)
            return self.pilot.execute('questStep', self.source, args, self.clock.monotonic()+10, lambda _: None)

        for option in [dict(lookTowardGuildExit=True)]:
            with self.assertRaisesRegex(route_tool.RouteError, 'no longer eligible'):
                send(**option)

        # Present a warning, then a solid bar in that exact same view.
        original = fragments[0]
        for replacement in [dict(x=1455, y=540, width=14, height=9, rectangularity=.2),
                            dict(x=960, y=400, width=36, height=6, rectangularity=.9)]:
            fragments[0] = replacement
            self.save_frame(self.source)
            with self.assertRaisesRegex(route_tool.RouteError, 'no longer eligible'):
                send(lookAcrossGuildStreet=True)

        if seam:
            window = dict(session=self.source['session'], frameId=self.source['frameId'],
                          capturedAt=hud['captureStamp']['capturedAt'],
                          left=1424, top=452, width=57, height=49, orangePixels=2793)
            window.update(material)
            original = dict(x=1452, y=476, width=14, height=14, rectangularity=.1, guildRoof=window)
            for field, value in window.items():
                corrupt = dict(window)
                corrupt[field] = value-1 if isinstance(value, int) else 'unrelated'
                if field == 'orangePixels' and 'fringe' in material:
                    corrupt[field] = 1390  # less than half the window
                fragments[0] = dict(original, guildRoof=corrupt)
                self.save_frame(self.source)
                with self.assertRaisesRegex(route_tool.RouteError, 'no longer eligible'):
                    send(lookAcrossGuildStreet=True)

        fragments[0] = original
        self.save_frame(self.source)
        self.assertFalse(self.writes)
        self.assertEqual(send(lookAcrossGuildStreet=True)['receipt']['status'], 'completed')
        request, = [q for filename, q in self.writes if filename == 'request.json']
        self.assertIs(request['lookAcrossGuildStreet'], True)

    def test_offer_to_continue_only_with_a_capable_idle_pilot(self):
        self.check_camp_capabilities(hill=False)

    def test_defend_the_hill_without_requesting_a_tower_continuation(self):
        self.check_camp_capabilities(hill=True)

    def test_look_through_flames_at_the_hut(self):
        tip = dict(x=1475.5, y=514, width=5, height=10)
        fire = dict(x=1489.5, y=549.5, width=105, height=29)
        source = dict(frameId=379, session='hut')
        stamp = dict(**source, source='game-capture-start', capturedAt=12345)
        mark = dict(**source, capturedAt=12345, x=1461.5, y=514, side='right')
        source.update(
            map=dict(map='Teyvat', x=-1487.9, y=2176),
            hud=dict(health=dict(max=4015), hillCameraWarning=mark, captureStamp=stamp,
                     enemyBarObservation=dict(candidateCount=2),
                     enemyBarDiagnostic=dict(fieldCandidates=[fire, tip])))

        self.assertIsNone(route_tool.field_direction_side(source))
        self.assertEqual(route_tool.field_camera_direction(source), 'right')
        for update in (dict(map=dict(source['map'], x=0)), dict(session='other')):
            self.assertIsNone(route_tool.field_camera_direction(dict(source, **update)))
        mark['side'] = 'left'
        self.assertIsNone(route_tool.field_camera_direction(source))
        mark['side'] = 'right'
        stamp['capturedAt'] += 1
        self.assertIsNone(route_tool.field_camera_direction(source))

    def test_face_the_fragmented_bar_below_the_quest_icon(self):
        position = {"map":"Teyvat","x":-1303,"y":2107,"cameraAngle":146}
        parts = [
            {"x":89,"y":224,"width":26,"height":4,"rectangularity":0.94},
            {"x":59,"y":224,"width":26,"height":4,"rectangularity":0.667},
            {"x":1701.5,"y":75.5,"width":15,"height":3,"rectangularity":0.929}
        ]

        def direction(pieces, **changes):
            hud = dict(enemyBarDiagnostic=dict(fieldCandidates=pieces),
                       enemyBarObservation=dict(candidateCount=len(pieces)))
            return route_tool.field_camera_direction(dict(map=position | changes, hud=hud))

        self.assertEqual(direction(parts), 'left')
        self.assertIsNone(direction(parts[1:]))
        self.assertIsNone(direction(parts, y=2490))
        distant = dict(x=821.5, y=133, width=45, height=2, rectangularity=1)
        self.assertEqual(direction([distant]), 'left')
        self.assertEqual(direction([dict(distant, x=1300)]), 'right')
        self.assertIsNone(direction([dict(distant, width=16)]))
        self.assertIsNone(direction([distant, distant]))
        a, b, c = parts
        self.assertIsNone(direction([a, b, dict(c, width=67)]))
        self.assertIsNone(direction([a, dict(b, y=b['y']+6), c]))

    def test_center_a_bar_at_the_edge_of_the_clearing(self):
        bar = dict(x=1663, y=313.5, width=62, height=5, rectangularity=.943)
        source = dict(
            map=dict(map='Teyvat', x=-1487.9, y=2176),
            hud=dict(health=dict(max=4015),
                     enemyBarObservation=dict(candidateCount=1),
                     enemyBarDiagnostic=dict(fieldCandidates=[bar])))
        self.assertIsNone(route_tool.field_direction_side(source))
        self.assertEqual(route_tool.field_camera_direction(source), 'right')
        bar.update(x=1625, y=327, width=72, height=6, rectangularity=.804)
        self.assertEqual(route_tool.field_camera_direction(source), 'right')
        bar['x'] = 1920 - bar['x']
        self.assertEqual(route_tool.field_camera_direction(source), 'left')
        source['map']['x'] = -1300
        self.assertIsNone(route_tool.field_camera_direction(source))
        self.assertIsNone(route_tool.edge_bar_side([bar, dict(bar, x=1663)]))

    def check_camp_capabilities(self, hill):
        path = self.root / 'controller-status.json'
        heartbeat = read_json(path)
        self.assertFalse(self.pilot.tower_walk_options(self.source, resume=True))
        heartbeat.update(continuousGroundNavigation=True, fieldCombatWorldEntry=True, fightOnContact=True)
        path.write_text(json.dumps(heartbeat), encoding='utf-8')
        self.assertEqual(self.pilot.tower_walk_options(self.source, resume=True), dict(fightOnContact=True))

        uid = '1' * 9
        self.source['ocr'][0]['text'] = 'UID: ' + uid
        self.source['hud']['objectives'] = []
        record_ground_scan(self.source)
        self.save_frame(self.source)
        fields = dict(objective=route_tool.EXPLORATION_OBJECTIVE, groundHandoff='world', deadlineMs=45000,
                      waypoints=[dict(map='Teyvat', x=-1178.748, y=2208.9365)], expectedUid=uid,
                      fightOnContact=True, resumeAfterTower=True)
        def send(**changes):
            return self.pilot.execute('navigation', self.source, dict(fields, **changes),
                                      self.clock.monotonic()+60, lambda _: None)

        with self.assertRaisesRegex(route_tool.RouteError, 'combat handoff'):
            send()
        heartbeat.update(resumeAfterTower=True)
        path.write_text(json.dumps(heartbeat), encoding='utf-8')
        self.assertEqual(self.pilot.tower_walk_options(self.source, resume=False), dict(fightOnContact=True))
        with self.assertRaisesRegex(route_tool.RouteError, 'combat handoff'):
            send(groundHandoff='park')
        self.assertFalse(self.writes)
        with mock.patch.object(self.pilot, '_prepare_exploration'):
            if hill:
                # He may defend himself while entering either camp. Only
                # the watchtower supports walking straight past the archer.
                fields['waypoints'] = [dict(map='Teyvat', x=-1478.27, y=2195.04)]
                with self.assertRaises(route_tool.RouteError):
                    send()
                del fields['resumeAfterTower']
                self.assertIs(send()['request']['fightOnContact'], True)
            else:
                self.assertIs(send()['request']['resumeAfterTower'], True)

    def test_continue_on_foot_when_combat_starts_before_the_next_walk(self):
        uid = '1' * 9
        target = dict(map='Teyvat', x=-1178.748, y=2208.9365)
        fields = dict(step='actTwoFieldCombat', entryScene='world', expectedUid=uid, deadlineMs=35000,
                      resumeAfterTower=True, waypoints=[target], groundHandoff='world',
                      objective=route_tool.EXPLORATION_OBJECTIVE)
        self.source['ocr'][0]['text'] = 'UID: ' + uid
        self.source['map'].update(x=-1181, y=2201)
        self.source['hud'].update(objectives=[], enemyBars=controller_scene(enemies=True)['hud']['enemyBars'])
        record_ground_scan(self.source)
        self.save_frame(self.source)

        def send(**options):
            return self.pilot.execute('questStep', self.source, dict(fields, **options),
                                      self.clock.monotonic() + 60, lambda _: None)

        with self.assertRaisesRegex(route_tool.RouteError, 'cannot continue'):
            send()

        path = self.root / 'controller-status.json'
        heartbeat = dict(read_json(path), resumeAfterFieldCombat=True)
        path.write_text(json.dumps(heartbeat), encoding='utf-8')
        for change in (dict(deadlineMs=25000), dict(resumeAfterTower=1), dict(waypoints=[target, target])):
            with self.subTest(change), self.assertRaises(route_tool.RouteError):
                send(**change)
        self.assertFalse(self.writes)
        self.assertIs(send()['request']['resumeAfterTower'], True)

    def test_publish_return_camera_option_only_for_a_clear_return_walk(self):
        uid = '1' * 9
        target = dict(map='Teyvat', x=-1162, y=2195)
        args = dict(step='explorationWaypointRelook', waypoints=[target], expectedUid=uid,
                    objective=route_tool.EXPLORATION_OBJECTIVE, deadlineMs=5000, lowerReturnView=True)
        self.source['ocr'][0]['text'] = 'UID: ' + uid
        self.source['hud']['objectives'] = []
        self.source['map'].update(x=-1174.8, y=2197.1, cameraAngle=161)
        record_ground_scan(self.source)
        self.save_frame(self.source)

        def send(**fields):
            return self.pilot.execute('questStep', self.source, dict(args, **fields),
                                      self.clock.monotonic()+10, lambda _: None)

        with self.assertRaisesRegex(route_tool.RouteError, 'Invalid return camera'):
            send(lowerReturnView=1)
        with self.assertRaisesRegex(route_tool.RouteError, 'no longer eligible'):
            send(waypoints=[dict(target, x=-1178.7, y=2208.9)])
        self.assertFalse(self.writes)
        result = send()
        self.assertEqual(result['receipt']['status'], 'completed')
        request, = [q for name, q in self.writes if name=='request.json']
        self.assertIs(request['lowerReturnView'], True)

    def test_world_entry_capability_belongs_to_this_idle_session_and_frame(self):
        path = self.root / 'controller-status.json'
        self.assertFalse(self.pilot.supports_field_combat_world_entry(self.source))
        heartbeat = read_json(path)
        heartbeat['fieldCombatWorldEntry'] = True
        path.write_text(json.dumps(heartbeat))
        self.assertTrue(self.pilot.supports_field_combat_world_entry(self.source))
        for change in (dict(session='changed-session'), dict(frameId=2), dict(heartbeatAt=heartbeat['heartbeatAt'] - 10000),
                       dict(processId=111), dict(state='running')):
            path.write_text(json.dumps(dict(heartbeat, **change)))
            with self.assertRaises(RuntimeError):
                self.pilot.supports_field_combat_world_entry(self.source)
        self.assertEqual(self.writes, [])

    def write_heartbeat(self, state, frame, active=None):
        value = dict(version=1, processId=42, windowsSessionId=3, remoteDesktop=True,
            heartbeatAt=self.clock.milliseconds(), state=state, session='route-session',
            frameId=frame, activeRequestId=active)
        (self.root / 'controller-status.json').write_text(json.dumps(value), encoding='utf-8')

    def owner(self, *_):
        heartbeat = read_json(self.root / 'controller-status.json')
        return dict(processId=42, windowsSessionId=3, instanceType='ChildSession',
            remoteDesktop=True, serviceOwnsPilot=True, scriptSession='route-session',
            scriptState=heartbeat['state'], pilotState=heartbeat['state'], heartbeatFresh=True,
            heartbeatAtUnixMs=self.clock.milliseconds(), frameId=heartbeat['frameId'],
            activeRequestId=heartbeat['activeRequestId'], instanceNonce='a' * 32, appDirectory=str(self.app))

    def terminal(self, request, status='completed'):
        source = copy.deepcopy(self.source)
        source.update(frameId=source['frameId'] + 1, timestamp=self.clock.milliseconds())
        self.save_frame(source); self.write_heartbeat('idle', source['frameId'])
        receipt = dict(id=request['id'], session=request['session'], mission=request['mission'],
            status=status, frameId=source['frameId'], details=dict(result=None, inputEvents=[]))
        path = self.command.request_receipt_path(self.root, request['session'], request['id'])
        path.parent.mkdir(parents=True, exist_ok=True); path.write_text(json.dumps(receipt), encoding='utf-8')

    def sleep(self, seconds):
        self.clock.advance(seconds)
        if self.pending_mode and not self.stop.exists():
            self.stop.write_text('stop', encoding='utf-8')
            if self.foreign_on_stop:
                request = read_json(self.root / 'request.json'); request['id'] = 'mission-' + 'f' * 32
                (self.root / 'request.json').write_text(json.dumps(request), encoding='utf-8')

    def test_sharing_collision_polls_the_same_submitted_receipt(self):
        original = route_tool.read
        seen = []
        def sharing_once(path):
            if path.parent.parent.name == 'receipts':
                seen.append(path)
                if len(seen) == 1:
                    raise PermissionError('native writer still owns this file')
            return original(path)
        saved = []
        with mock.patch.object(route_tool, 'read', side_effect=sharing_once):
            result = self.pilot.execute('observe', self.source, {}, self.clock.monotonic() + 5, saved.append)
        self.assertEqual(len(saved),1)
        self.assertGreaterEqual(len(seen),2)
        self.assertEqual(len(set(seen)),1)
        self.assertEqual(result['receipt']['id'],saved[0]['id'])

    def test_expired_pre_replace_guard_retires_only_an_unpublished_request(self):
        saved=[]
        with mock.patch.object(self.pilot,'_admit',side_effect=[None,route_tool.ExpiredInputSource('expired')]):
            with self.assertRaises(route_tool.ExpiredInputSource):
                self.pilot.execute('observe',self.source,{},self.clock.monotonic()+5,saved.append)
        self.assertEqual(len(saved),2);self.assertIsNone(saved[-1]);self.assertIsNone(self.pilot.pending)
        self.assertFalse((self.root/'request.json').exists())
        self.assertFalse((self.root/'request.pending.json').exists())

    def run_with_ack(self, enabled=True, reply=None, stop=False):
        """Settle through the real polling and identity checks with two independently varied replies."""
        self.pilot.settled_receipts = enabled
        previous = self.terminal
        ack = None

        def terminal(request):
            nonlocal ack
            previous(request)
            receipt = self.command.request_receipt_path(self.root, request['session'], request['id'])
            receipt.write_text(json.dumps(dict(read_json(receipt), timestamp=self.clock.milliseconds())))
            ack = request['id']
            heartbeat = self.root / 'controller-status.json'
            heartbeat.write_text(json.dumps(dict(read_json(heartbeat), settledRequestId=ack)))

        def owner(*args):
            native = self.owner(*args)
            if ack is not None:
                native = (native | dict(settledRequestId=ack)) | (reply or {})
                if stop:
                    self.stop.touch()
            return native

        start = self.clock.monotonic()
        with mock.patch.object(self, 'terminal', side_effect=terminal), \
                mock.patch.object(self.command, 'query_verified_service_status', side_effect=owner):
            outcome = self.pilot.execute('observe', self.source, {}, start + 5, lambda _:None)

        self.assertIsNone(self.pilot.pending)
        self.assertEqual(outcome['receipt']['status'], 'completed')
        return outcome.get('settlement'), self.clock.monotonic() - start

    def test_authenticated_release_at_this_idle_frame_ends_wait(self):
        """Neither the file nor the native reply alone confirms the release."""
        settlement, elapsed = self.run_with_ack()
        self.assertEqual(settlement, dict(nativeAck=True, waitMs=0))
        self.assertEqual(elapsed, 0)

    def test_ack_without_opt_in_keeps_existing_wait(self):
        """Do not silently change baseline measurements."""
        settlement, elapsed = self.run_with_ack(enabled=False)
        self.assertIsNone(settlement)
        self.assertGreaterEqual(elapsed, 0.05)

    def test_foreign_ack_keeps_existing_wait(self):
        """Fallback covers old hosts and an idle heartbeat from a different request."""
        for native in (dict(settledRequestId=None), dict(settledRequestId='other'),
                       dict(frameId=True), dict(frameId=400), dict(scriptError='fault'),
                       dict(heartbeatAtUnixMs=self.clock.milliseconds() - 10)):
            with self.subTest(reply=native):
                settlement, elapsed = self.run_with_ack(reply=native)
                self.assertFalse(settlement['nativeAck'])
                self.assertGreaterEqual(elapsed, 0.05)
                self.write_heartbeat('idle', self.source['frameId'])

    def test_changed_lifetime_during_settlement_retains_pending_request(self):
        """Keep the exact request and lease for inspection after an ambiguous handoff."""
        with self.assertRaisesRegex(route_tool.RouteError, 'lifetime changed'):
            self.run_with_ack(reply=dict(instanceNonce='b'*32))
        self.assertIsNotNone(self.pilot.pending)
        self.assertTrue(self.pilot.lock.exists())

    def test_stop_during_pipe_read_cannot_accelerate_retirement(self):
        """Observe cancellation even when it arrives during the status query."""
        settlement, elapsed = self.run_with_ack(stop=True)
        self.assertFalse(settlement['nativeAck'])
        self.assertTrue(self.pilot.stopped())
        self.assertGreaterEqual(elapsed, 0.05)

    def test_real_atomic_terminal_and_quiescence_retire_before_next_request(self):
        saved = []
        started = self.clock.monotonic()
        outcome = self.pilot.execute('observe', self.source, {}, started + 5, saved.append)
        self.assertGreaterEqual(self.clock.monotonic() - started, 0.05)
        self.assertLess(self.clock.monotonic() - started, 0.4)
        self.assertEqual(outcome['receipt']['status'], 'completed')
        self.assertIsNone(self.pilot.pending)
        self.assertEqual(saved, [outcome['request']])
        self.pilot.close(); self.assertFalse(self.pilot.lock.exists())

    def test_late_passive_receipt_settles_without_republication(self):
        """Reproduce the dusk scan that finished 467 ms after its two-second window."""
        original, published = self.terminal, []
        began = self.clock.monotonic()
        self.terminal = lambda request, *args, **kwargs: published.append(request)

        def slow_read(seconds):
            """Publish once after the scan has finished."""
            self.clock.advance(seconds)
            if published and self.clock.monotonic() >= began + 2.467:
                original(published.pop())

        self.fake_time.sleep = slow_read
        result = self.pilot.execute('observe', self.source, {}, began+2, lambda _: None)
        self.assertEqual(result['receipt']['status'], 'completed')
        self.assertEqual([name for name, _ in self.writes], ['request.json'])
        self.assertLessEqual(self.clock.monotonic(), began+3.05)
        self.pilot.close()
        self.assertFalse(self.pilot.lock.exists())

    def test_terminal_observe_gets_read_only_grace_and_releases_its_lease(self):
        """Use the real quiescence loop with a valid receipt but delayed native idle publication."""
        original = self.terminal
        began = self.clock.monotonic()
        deadline = began + .2

        def terminal_before_idle(request, status='completed'):
            """Publish exact terminal evidence before the corresponding idle heartbeat."""
            original(request, status)
            self.write_heartbeat('running', self.source['frameId'], request['id'])

        def settle(seconds):
            """Only advance the inert clock and publish the same owner's idle status."""
            self.clock.advance(seconds)
            if self.clock.monotonic() >= began + .4:
                self.write_heartbeat('idle', self.source['frameId'])

        self.terminal = terminal_before_idle
        self.fake_time.sleep = settle
        outcome = self.pilot.execute('observe', self.source, {}, deadline, lambda _: None)
        self.assertEqual(outcome['receipt']['status'], 'completed')
        self.assertGreater(self.clock.monotonic(), deadline)
        self.assertLessEqual(self.clock.monotonic(), began + 1.1)
        self.assertEqual([name for name, _ in self.writes], ['request.json'])
        self.assertIsNone(self.pilot.pending)
        self.pilot.close()
        self.assertFalse(self.pilot.lock.exists())
        # Grace does not renew publication authority for a subsequent input.
        with self.assertRaisesRegex(route_tool.RouteError, 'deadline expired'):
            self.pilot.execute('keyPress', self.source, {'key': 'VK_ESCAPE'}, deadline, lambda _: None)
        self.assertEqual([name for name, _ in self.writes], ['request.json'])

    def test_terminal_observe_grace_is_bounded_and_keeps_unsettled_lease(self):
        """A still-active heartbeat cannot acquire an unlimited retirement wait."""
        original = self.terminal

        def never_idle(request, status='completed'):
            """Retain the valid receipt while keeping the exact controller active."""
            original(request, status)
            self.write_heartbeat('running', self.source['frameId'], request['id'])

        self.terminal = never_idle
        self.fake_time.sleep = self.clock.advance
        began = self.clock.monotonic()
        with mock.patch.object(self.command, 'wait_for_controller_quiescence',
                               wraps=self.command.wait_for_controller_quiescence) as wait:
            with self.assertRaisesRegex(route_tool.RouteError, 'no settled controller'):
                self.pilot.execute('observe', self.source, {}, began + .05, lambda _: None)
        self.assertEqual(wait.call_args.kwargs['timeout_seconds'], 1.0)
        self.assertLessEqual(self.clock.monotonic() - began, 1.11)
        self.assertIsNotNone(self.pilot.pending)
        self.pilot.close()
        self.assertTrue(self.pilot.lock.exists())
        self.assertEqual([name for name, _ in self.writes], ['request.json'])

    def test_terminal_input_mission_receives_no_passive_grace(self):
        """The original input deadline still bounds its 400 ms settlement requirement."""
        began = self.clock.monotonic()
        with mock.patch.object(self.command, 'wait_for_controller_quiescence',
                               wraps=self.command.wait_for_controller_quiescence) as wait:
            with self.assertRaisesRegex(route_tool.RouteError, 'no settled controller'):
                self.pilot.execute('combat', self.source,
                    dict(objective='Defeat the nearby hilichurls', deadlineMs=1000), began + .05, lambda _: None)
        self.assertLessEqual(wait.call_args.kwargs['timeout_seconds'], .051)
        self.assertIsNotNone(self.pilot.pending)
        self.assertEqual([name for name, _ in self.writes], ['request.json'])

    def test_missing_terminal_observe_has_no_grace_or_replay(self):
        """An unresolved request takes the original cancellation path and retains uncertainty."""
        self.pending_mode = True
        self.fake_time.sleep = self.clock.advance
        with mock.patch.object(self.command, 'wait_for_controller_quiescence') as wait:
            with self.assertRaisesRegex(route_tool.RouteError, 'terminal outcome is unresolved'):
                self.pilot.execute('observe', self.source, {}, self.clock.monotonic() + .05, lambda _: None)
        wait.assert_not_called()
        self.assertIsNotNone(self.pilot.pending)
        self.assertEqual([name for name, _ in self.writes], ['request.json', 'stop.json'])

    def test_foreign_terminal_observe_cannot_enter_settlement_grace(self):
        """Receipt identity remains mandatory before any additional read-only wait."""
        original = self.terminal

        def foreign(request, status='completed'):
            """Mutate only the retained terminal envelope's session."""
            original(request, status)
            path = self.command.request_receipt_path(self.root, self.pilot.session, request['id'])
            receipt = read_json(path); receipt['session'] = 'foreign-session'
            path.write_text(json.dumps(receipt), encoding='utf-8')

        self.terminal = foreign
        with mock.patch.object(self.command, 'wait_for_controller_quiescence') as wait:
            with self.assertRaisesRegex(route_tool.RouteError, 'receipt identity differs'):
                self.pilot.execute('observe', self.source, {}, self.clock.monotonic() + .05, lambda _: None)
        wait.assert_not_called()
        self.assertIsNotNone(self.pilot.pending)
        self.assertEqual([name for name, _ in self.writes], ['request.json'])

    def completed_exploration(self):
        """Retain a native-shaped arrived route with field, B, pause and terminal frames."""
        native = SCRIPT.parents[2] / 'BetterGenshinImpact/User/JsScript/ActOnePilot'
        for name in ('world-inventory.js', 'navigation-safety.js'):
            (self.root / name).write_bytes((native / name).read_bytes())
        now = self.clock.milliseconds()
        field = controller_scene(objective='')
        field.update(frameId=2, timestamp=now - 400)
        record_ground_scan(field)
        self.save_frame(field)
        pause = controller_scene('inventory'); pause.update(frameId=3, timestamp=now - 150)
        self.save_frame(pause)
        terminal = copy.deepcopy(pause); terminal.update(frameId=4, timestamp=now - 50)
        self.save_frame(terminal); self.write_heartbeat('idle', 4)
        request = dict(id='mission-' + 'e' * 32, session=self.pilot.session, expectedFrameId=1,
            createdAt=now - 1000, mission='navigation', objective=route_tool.EXPLORATION_OBJECTIVE,
            waypoints=[dict(map='Teyvat', x=-1178, y=2208)], deadlineMs=10000, requireMeasuredGround=True)
        proof = dict(verified=True, kind='inventory', session=self.pilot.session, sourceFrameId=2,
            pauseFrameId=3, timestamp=pause['timestamp'], evidence=[pause['ocr'][1]])
        key = dict(type='pauseProtectionKey', key='VK_B', durationMs=60, frameId=2,
            startedAt=now - 350, finishedAt=now - 290)
        receipt = dict(id=request['id'], session=self.pilot.session, mission='navigation',
            status='completed', frameId=4, timestamp=now,
            details=dict(result=dict(status='arrived', nextWaypointIndex=1, pauseVerified=True, pauseProof=proof),
                inputEvents=[key, dict(key, type='key'),
                    dict(type='pauseProtectionVerified', kind='inventory', frameId=3, startedAt=now - 100)]))
        path = self.command.request_receipt_path(self.root, self.pilot.session, request['id'])
        path.parent.mkdir(parents=True, exist_ok=True); path.write_text(json.dumps(receipt), encoding='utf-8')
        (self.root / 'request.json').write_text(json.dumps(request), encoding='utf-8')
        progress = dict(version=1, kind='supervised-route-controller-v1', status='arrived', pending=None,
            session=self.pilot.session, expectedUid='693306810', nextWaypointIndex=1,
            route=dict(objective=request['objective'], waypoints=request['waypoints']),
            records=[dict(request=request, receipt=receipt, observation=terminal)])
        output = Path(self.temp.name) / 'prior.json'; output.write_text(json.dumps(progress), encoding='utf-8')
        return output, progress, field, pause, terminal

    def test_completed_progress_joins_original_pause_and_unchanged_evidence(self):
        path, _, field, _, _ = self.completed_exploration()
        witness = self.pilot.exploration_continuation(path, '693306810', self.clock.milliseconds())
        self.assertEqual((witness['sourceFrameId'], witness['pauseFrameId'], witness['terminalFrameId']), (2, 3, 4))
        self.assertTrue(self.pilot.continuation_unchanged(witness))
        field['hud']['health']['current'] = 899
        self.command.observation_path(self.root, self.pilot.session, 2).write_text(json.dumps(field), encoding='utf-8')
        self.assertFalse(self.pilot.continuation_unchanged(witness))

    def test_progress_mutations_and_foreign_current_state_cannot_supply_reuse(self):
        mutations = [
            lambda p: p.update(status='stopped'),
            lambda p: p.update(pending=p['records'][0]['request']),
            lambda p: p.update(session='foreign-session'),
            lambda p: p.update(expectedUid='111111111'),
            lambda p: p.update(nextWaypointIndex=0),
            lambda p: p['records'][0]['request'].update(requireMeasuredGround=False),
            lambda p: p['records'][0]['receipt']['details']['result'].update(pauseVerified=False),
            lambda p: p['records'][0]['receipt']['details']['result']['pauseProof'].update(sourceFrameId=3),
        ]
        for mutation in mutations:
            with self.subTest(mutation=mutation):
                path, progress, *_ = self.completed_exploration()
                mutation(progress); path.write_text(json.dumps(progress), encoding='utf-8')
                self.assertIsNone(self.pilot.exploration_continuation(path, '693306810', self.clock.milliseconds()))
        for target in ('slot', 'current', 'receipt', 'source'):
            with self.subTest(target=target):
                path, progress, field, _, terminal = self.completed_exploration()
                if target == 'slot':
                    changed = dict(progress['records'][0]['request'], id='mission-' + 'f' * 32)
                    (self.root / 'request.json').write_text(json.dumps(changed), encoding='utf-8')
                elif target == 'current':
                    terminal['frameId'] = 5; self.save_frame(terminal)
                elif target == 'receipt':
                    receipt = progress['records'][0]['receipt']; receipt['status'] = 'failed'
                    self.command.request_receipt_path(self.root, self.pilot.session, receipt['id']).write_text(json.dumps(receipt), encoding='utf-8')
                else:
                    field['hud']['enemyBarObservation']['state'] = 'unavailable'
                    self.command.observation_path(self.root, self.pilot.session, 2).write_text(json.dumps(field), encoding='utf-8')
                self.assertIsNone(self.pilot.exploration_continuation(path, '693306810', self.clock.milliseconds()))

    def test_historical_source_requires_real_clear_healthy_capture_at_original_pause(self):
        mutations = [
            lambda f: f['hud']['health'].update(current=849),
            lambda f: f.update(mapPositionInherited=True),
            lambda f: f['ocr'].append(dict(text='UID: 111111111', x=1720, y=1050)),
            lambda f: f['hud']['captureStamp'].update(capturedAt=f['timestamp'] - 1001),
            lambda f: f['hud']['enemyBarObservation'].update(candidateCount=1),
        ]
        for mutation in mutations:
            with self.subTest(mutation=mutation):
                path, _, field, *_ = self.completed_exploration(); mutation(field)
                self.command.observation_path(self.root, self.pilot.session, 2).write_text(json.dumps(field), encoding='utf-8')
                self.assertIsNone(self.pilot.exploration_continuation(path, '693306810', self.clock.milliseconds()))
        path, *_ = self.completed_exploration()
        self.assertIsNone(self.pilot.exploration_continuation(path, '693306810', self.clock.milliseconds() + 600001))

    def test_opt_in_performs_only_passive_observe_then_guarded_navigation(self):
        path, *_ = self.completed_exploration()
        original = self.terminal

        def terminal(request, status='completed'):
            """Use real publication/retirement while substituting only native execution."""
            original(request, status)
            if request['mission'] == 'navigation':
                receipt_path = self.command.request_receipt_path(self.root, self.pilot.session, request['id'])
                receipt = read_json(receipt_path)
                receipt['details']['result'] = dict(status='arrived', nextWaypointIndex=1)
                receipt_path.write_text(json.dumps(receipt), encoding='utf-8')

        self.terminal = terminal
        route = dict(objective=route_tool.EXPLORATION_OBJECTIVE,
            waypoints=[dict(map='Teyvat', x=-1170, y=2208)])
        report = route_tool.run_controller(self.pilot, route, Path(self.temp.name) / 'next.json', '693306810',
            continue_from_progress=path, deadline_ms=10000, monotonic=self.clock.monotonic,
            clock_ms=self.clock.milliseconds, emit=lambda _: None)
        self.assertEqual(report['status'], 'arrived', report.get('reason'))
        self.assertEqual([r['request']['mission'] for r in report['records']], ['observe', 'navigation'])
        self.assertEqual(report['continuedFromProgress']['sourceFrameId'], 2)
        self.assertIs(report['records'][-1]['request']['requireMeasuredGround'], True)

    def test_passive_refresh_reports_changed_predecessor_without_granting_shortcut(self):
        path, *_ = self.completed_exploration()
        witness = self.pilot.exploration_continuation(path, '693306810', self.clock.milliseconds())
        outcome = self.pilot.execute('observe', self.source, {}, self.clock.monotonic() + 5,
            lambda _: None, expected_previous=witness['requestBytes'] + b' ')
        self.assertIs(outcome['predecessorMatched'], False)

    def test_owner_nonce_changes_before_rename_without_request_publication(self):
        first = self.owner(); changed = dict(first, instanceNonce='b' * 32)
        self.command.query_verified_service_status.side_effect = [first, changed]
        with self.assertRaisesRegex(route_tool.RouteError, 'lifetime changed'):
            self.pilot.execute('observe', self.source, {}, self.clock.monotonic() + 5, lambda _: None)
        self.assertFalse((self.root / 'request.json').exists())
        self.assertEqual(self.writes, [])

    def test_stop_cancels_only_owned_pending_request_then_waits_for_retirement(self):
        self.pending_mode = True
        outcome = self.pilot.execute('observe', self.source, {}, self.clock.monotonic() + 5, lambda _: None)
        self.assertTrue(outcome['cancelled'])
        self.assertEqual(outcome['receipt']['status'], 'stopped')
        self.assertEqual([name for name, _ in self.writes], ['request.json', 'stop.json'])
        self.assertIsNone(self.pilot.pending)

    def test_foreign_request_is_never_cancelled_or_overwritten(self):
        self.pending_mode = self.foreign_on_stop = True
        with self.assertRaisesRegex(route_tool.RouteError, 'foreign request'):
            self.pilot.execute('observe', self.source, {}, self.clock.monotonic() + 5, lambda _: None)
        self.assertEqual([name for name, _ in self.writes], ['request.json'])
        self.assertFalse((self.root / 'stop.json').exists())
        self.pilot.close(); self.assertTrue(self.pilot.lock.exists())

    def test_global_stop_refuses_before_any_protocol_write(self):
        self.stop.write_text('stop', encoding='utf-8')
        with self.assertRaisesRegex(route_tool.RouteError, 'Operator STOP'):
            self.pilot.execute('observe', self.source, {}, self.clock.monotonic() + 5, lambda _: None)
        self.assertEqual(self.writes, [])

    def test_unused_inspector_exits_on_close(self):
        ready = self.pilot.inspector = self.pilot._start_inspector()
        self.addCleanup(lambda: ready.kill() if ready.poll() is None else None)
        self.pilot.close()
        self.assertIsNotNone(ready.returncode)
        self.assertIsNone(self.pilot.inspector)

    def test_world_is_not_an_inventory_even_without_node(self):
        from unittest.mock import patch
        field = controller_scene()
        field['timestamp'] = self.clock.milliseconds()
        self.assertTrue(field['map'] and field['hud']['world'])
        with patch.object(self.pilot.command.subprocess, 'run', side_effect=AssertionError('Unnecessary Node startup')):
            self.assertFalse(self.pilot.inventory_ready(field))

    def test_real_installed_exploration_and_inventory_predicates(self):
        native = SCRIPT.parents[2] / 'BetterGenshinImpact/User/JsScript/ActOnePilot'
        for name in ('world-inventory.js', 'navigation-safety.js'):
            (self.root / name).write_bytes((native / name).read_bytes())
        source = controller_scene('inventory'); source.update(frameId=2, timestamp=self.clock.milliseconds())
        self.save_frame(source)
        self.assertTrue(self.pilot.inventory_ready(source))
        changed = copy.deepcopy(source); changed['ocr'].append(dict(text='Confirm', x=1100, y=900))
        self.assertFalse(self.pilot.inventory_ready(changed))
        request = dict(id='mission-' + 'c' * 32, session='route-session', expectedFrameId=2,
            createdAt=self.clock.milliseconds(), objective=route_tool.EXPLORATION_OBJECTIVE,
            waypoints=[dict(map='Teyvat', x=-1170, y=2208)])
        ready = self.pilot.inspector = self.pilot._start_inspector()
        self.addCleanup(lambda: ready.kill() if ready.poll() is None else None)
        self.pilot._prepare_exploration(request)
        self.assertEqual(ready.returncode,0)
        self.assertIsNone(self.pilot.inspector)
        safety = read_json(self.root / 'navigation-safety-request.json')
        self.assertEqual((safety['requestId'], safety['witnessFrameId'], safety['frameId']), (request['id'], 1, 2))
        actual = subprocess.run(['node', '-e',
            'const g=require(process.argv[1]);process.exit(g.plan(...JSON.parse(process.argv[2]))?0:2)',
            str(self.root / 'navigation-safety.js'), json.dumps([safety, request,
                read_json(self.command.observation_path(self.root, 'route-session', 1)), self.clock.milliseconds()])],
            capture_output=True, text=True)
        self.assertEqual(actual.returncode, 0, actual.stderr)

        self.write_heartbeat('idle', source['frameId'])
        fields = dict(objective=request['objective'], waypoints=request['waypoints'], deadlineMs=10000,
                      requireMeasuredGround=True)
        deadline = self.clock.monotonic() + 5
        with self.assertRaisesRegex(route_tool.RouteError, 'measured ground'):
            self.pilot.execute('navigation', source, dict(fields, requireMeasuredGround=False), deadline, lambda _: None)
        self.pilot.execute('navigation', source, fields, deadline, lambda _: None)
        self.assertIs(read_json(self.root / 'request.json')['requireMeasuredGround'], True)

    def test_actual_engine_retains_native_navigation_handoff_cursor(self):
        engine = SCRIPT.parents[2] / 'BetterGenshinImpact/User/JsScript/ActOnePilot/engine.js'
        script = """
const engine=require(process.argv[1]), source=JSON.parse(process.argv[2]);let now=1700000100000,writes=[];
const api={now:()=>now,sleep:async ms=>{now+=ms},beginMission:()=>{},events:()=>[],
 checkStop:()=>{},requireInputReady:()=>{},release:()=>{},
 observe:async()=>({...source,timestamp:now}),write:(p,v)=>writes.push([p,JSON.parse(v)])};
(async()=>{const runner=engine.create(api,{session:'route-session',enableInput:true});await runner.observe();
 await runner.process({session:'route-session',id:'mission-'+ 'd'.repeat(32),createdAt:now,
 expectedFrameId:1,mission:'navigation',objective:'Defeat the nearby hilichurls',deadlineMs:1000,
 waypoints:[{map:'Teyvat',x:-1178,y:2208},{map:'Teyvat',x:-1170,y:2208}]},()=>({
 runNavigation:async()=>({status:'stopped',reason:'Enemy acquired',nextWaypointIndex:1}),
 run:async()=>({status:'completed',outcome:'objective_completed'})}));
 console.log(JSON.stringify(writes.filter(x=>x[0]==='receipt.json').at(-1)[1]));})().catch(e=>{console.error(e);process.exit(1)});
"""
        completed = subprocess.run(['node', '-e', script, str(engine), json.dumps(controller_scene())],
                                   capture_output=True, text=True)
        self.assertEqual(completed.returncode, 0, completed.stderr)
        receipt = json.loads(completed.stdout)
        self.assertEqual(receipt['status'], 'completed')
        self.assertTrue(receipt['details']['result']['localHandoff'])
        self.assertEqual(receipt['details']['result']['navigation']['nextWaypointIndex'], 1)


def read_json(path):
    """Read a retained test result without substituting its object identity."""
    return json.loads(path.read_text(encoding='utf-8'))




class RouteStartNearTests(unittest.TestCase):
    """A retained failure location is never a substitute for a fresh route start."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.clock = ControllerClock()
        self.progress = Path(self.temp.name)/'progress.json'
        self.route = dict(objective=route_tool.EXPLORATION_OBJECTIVE,
            waypoints=[dict(map='Teyvat', x=-1134, y=2266)],
            startNear=dict(map='Teyvat', x=-1141.85, y=2274.03, radius=3))

    def world(self, *, far=False, enemies=False):
        """Use ordinary measured native-shaped world data at or away from the rock."""
        source = controller_scene(enemies=enemies)
        source['hud']['objectives'] = []
        source['map'].update(x=-1100 if far else -1141.8515625, y=2274.033203125)
        return source

    def run_route(self, pilot, **kwargs):
        """Run the actual controller with only its process/input boundary replaced."""
        return route_tool.run_controller(pilot, self.route, self.progress, '693306810',
            monotonic=self.clock.monotonic, clock_ms=self.clock.milliseconds, emit=lambda _:None, **kwargs)

    def test_exact_optional_start_shape_and_finite_positive_radius(self):
        route_tool.validate_route(self.route)
        invalid = [None, {}, dict(self.route['startNear'], extra=1), dict(self.route['startNear'], map='City_102')]
        invalid += [dict(self.route['startNear'], **{key:value}) for key,value in
            [('x',True),('y',float('nan')),('radius',False),('radius',0),('radius',-1),('radius',float('inf'))]]
        for start in invalid:
            with self.subTest(start=start), self.assertRaises(route_tool.RouteError):
                route_tool.validate_route(dict(self.route, startNear=start))
        with self.assertRaisesRegex(route_tool.RouteError, 'controller mode'):
            route_tool.run_route(Path(self.temp.name), self.route, 'route-session')
        self.assertFalse((Path(self.temp.name)/'request.json').exists())

    def test_near_world_records_its_actual_measurement_before_navigation(self):
        inventory = controller_scene('inventory')
        pilot = ReplayPilot(self.clock, [dict(mission='questStep', source=inventory, result=dict(pausedInventory=True)),
            dict(mission='navigation', source=inventory, result=dict(status='arrived', nextWaypointIndex=1))], source=self.world())
        result = self.run_route(pilot)
        self.assertEqual(result['status'], 'arrived')
        self.assertEqual(result['route']['startNear'], self.route['startNear'])
        witness = result['startNearVerified']
        self.assertEqual((witness['session'], witness['frameId']), ('route-session', 2))
        self.assertLess(witness['distance'], .01)
        self.assertEqual([p.get('step',p['mission']) for p in pilot.calls if p['mission']!='observe'], ['worldInventory','navigation'])

    def test_far_world_refuses_before_navigation_or_opted_in_combat(self):
        for index, enemy in enumerate((False, True)):
            self.progress = Path(self.temp.name)/f'far-{index}.json'
            pilot = ReplayPilot(self.clock, source=self.world(far=True, enemies=enemy))
            result = self.run_route(pilot, allow_field_combat=True)
            self.assertEqual(result['status'], 'stopped')
            self.assertIn('outside startNear', result['reason'])
            self.assertEqual([p['mission'] for p in pilot.calls], ['observe'])
            self.assertNotIn('startNearVerified', result)

    def test_inventory_close_requires_a_new_eligible_world_start(self):
        inventory = controller_scene('inventory')
        pilot = ReplayPilot(self.clock, [
            dict(mission='questStep', source=self.world(), result=dict(resumedWorld=True)),
            dict(mission='questStep', source=inventory, result=dict(pausedInventory=True)),
            dict(mission='navigation', source=inventory, result=dict(status='arrived', nextWaypointIndex=1))], source=inventory)
        result = self.run_route(pilot)
        self.assertEqual(result['status'], 'arrived')
        self.assertEqual(result['startNearVerified']['frameId'], 4)
        self.assertEqual([p.get('step',p['mission']) for p in pilot.calls if p['mission']!='observe'],
            ['worldInventoryClose','worldInventory','navigation'])

    def regional_map(self):
        """Reproduce the map-close landmarks and footer measured in the west-gate recording."""
        scene = controller_scene('modal')
        scene['hud'].update(bigMap=True, journal=False, dialogueReady=False, choice=False)
        for label, x, y in [('Cider Lake',516,20),('Mondstadt',490,288),('Windrise',978,741),
                            ('Fastarfevalley',1530,980),('Exploration Progress: 16%',1501,1017)]:
            scene['ocr'].append(dict(text=label,x=x,y=y))
        return scene

    def confirmed_map_close(self):
        return dict(mission='questStep',source=controller_scene('inventory'),
            result=dict(status='completed',step='actTwoMapClose',pauseVerified=True,
                pauseProof=dict(kind='inventory',verified=True,session='route-session',pauseFrameId=3)))

    def test_map_start_requires_native_pause_then_an_independent_world_measurement(self):
        inventory = controller_scene('inventory')
        pilot = ReplayPilot(self.clock,[self.confirmed_map_close(),
            dict(mission='questStep',source=self.world(),result=dict(resumedWorld=True)),
            dict(mission='questStep',source=inventory,result=dict(pausedInventory=True)),
            dict(mission='navigation',source=inventory,result=dict(status='arrived',nextWaypointIndex=1))],
            source=self.regional_map())
        result = self.run_route(pilot)
        self.assertEqual(result['status'],'arrived')
        self.assertEqual(result['startNearVerified']['frameId'],6)
        self.assertEqual(result['startMapClose']['pauseFrameId'],3)
        self.assertEqual([p.get('step',p['mission']) for p in pilot.calls],
            ['observe','actTwoMapClose','observe','worldInventoryClose','observe','worldInventory','observe','navigation'])


    def test_resume_at_the_gate_after_bettergi_used_j_to_park(self):
        inventory = controller_scene('inventory')
        point = dict(map='Teyvat',x=-1120.63,y=2190.83)
        self.route.update(startNear=dict(point,radius=10),waypoints=[dict(point,x=-1130)])
        home = self.world()
        home['map'].update(point)

        source = controller_scene('modal')
        source['hud'].update(journal=True, bigMap=False, dialogueReady=False, choice=False)
        source['ocr'].extend(dict(text=label,x=x,y=y) for label,x,y in [
            ('In Progress', 135, 27),
            ('Archon Quests', 150, 117),
            ('Unexpected Encounter', 876, 123),
            ('Prologue: Act II', 188, 206),
            ('Talk to Paimon', 924, 252),
            ('Unexpected Encounter', 188, 268)])
        closed = self.confirmed_map_close()
        closed['result']['step'] = 'actTwoGateJournalClose'
        pilot = ReplayPilot(self.clock,[closed,
            dict(mission='questStep',source=home,result=dict(resumedWorld=True)),
            dict(mission='questStep',source=inventory,result=dict(pausedInventory=True)),
            dict(mission='navigation',source=inventory,result=dict(status='arrived',nextWaypointIndex=1))],
            source=source)
        result = self.run_route(pilot)
        self.assertEqual(result['status'],'arrived')
        self.assertEqual(result['startNearVerified']['frameId'],6)
        self.assertEqual(result['startJournalClose']['pauseFrameId'],3)
        self.assertEqual([p.get('step',p['mission']) for p in pilot.calls],
            ['observe','actTwoGateJournalClose','observe','worldInventoryClose','observe','worldInventory','observe','navigation'])

    def test_ambiguous_foreign_and_menu_maps_cannot_send_a_close(self):
        for index, mutate in enumerate((lambda s:s['ocr'].pop(),lambda s:s['ocr'].append(dict(text='Teleport',x=1660,y=1000)),
                       lambda s:s['hud'].update(loading=True),lambda s:s['ocr'][0].update(text='UID: 123456789'),
                       lambda s:s['ocr'].append(dict(text='Mondstadt',x=555,y=555)))):
            self.progress = Path(self.temp.name)/f'rejected-map-{index}.json'
            s=self.regional_map();mutate(s)
            pilot=ReplayPilot(self.clock,source=s)
            result=self.run_route(pilot)
            self.assertNotEqual(result['status'],'arrived')
            self.assertEqual([p['mission'] for p in pilot.calls],['observe'])

    def test_a_failed_late_or_unverified_map_close_cannot_replay_or_move(self):
        for index, mutate in enumerate((lambda e:e.update(status='failed'),lambda e:e['result']['pauseProof'].update(pauseFrameId=2),
                       lambda e:e['result'].update(step='other'),lambda e:e.update(source=self.regional_map()),
                       lambda e:e.update(seconds=1.05))):
            self.progress = Path(self.temp.name)/f'failed-close-{index}.json'
            event=self.confirmed_map_close();mutate(event)
            pilot=ReplayPilot(self.clock,[event],source=self.regional_map())
            result=self.run_route(pilot,deadline_ms=1000)
            self.assertNotEqual(result['status'],'arrived')
            self.assertNotIn('startNearVerified',result)
            self.assertEqual([p.get('step',p['mission']) for p in pilot.calls if p['mission']!='observe'],['actTwoMapClose'])

    def test_map_start_outside_the_measured_radius_cannot_submit_movement(self):
        pilot=ReplayPilot(self.clock,[self.confirmed_map_close(),
            dict(mission='questStep',source=self.world(far=True),result=dict(resumedWorld=True))],
            source=self.regional_map())
        result=self.run_route(pilot)
        self.assertIn('outside startNear',result['reason'])
        self.assertNotIn('startNearVerified',result)
        self.assertEqual([p.get('step',p['mission']) for p in pilot.calls if p['mission']!='observe'],
                         ['actTwoMapClose','worldInventoryClose'])

    def test_wrong_start_after_inventory_close_has_no_second_key_or_movement(self):
        inventory = controller_scene('inventory')
        pilot = ReplayPilot(self.clock, [dict(mission='questStep', source=self.world(far=True),
            result=dict(resumedWorld=True))], source=inventory)
        result = self.run_route(pilot)
        self.assertEqual(result['status'], 'stopped')
        self.assertEqual([p.get('step',p['mission']) for p in pilot.calls if p['mission']!='observe'], ['worldInventoryClose'])

    def test_foreign_account_or_unlocated_dialogue_cannot_grant_the_start(self):
        foreign = self.world(); foreign['ocr'][0]['text'] = 'UID: 123456789'
        for index, source in enumerate((foreign, controller_scene('dialogue'))):
            self.progress = Path(self.temp.name)/f'foreign-{index}.json'
            pilot = ReplayPilot(self.clock, source=source)
            result = self.run_route(pilot, allow_dialogue=True)
            self.assertEqual(result['status'], 'waiting')
            self.assertEqual([p['mission'] for p in pilot.calls], ['observe'])
            self.assertNotIn('startNearVerified', result)

    def test_start_measurement_refuses_stale_foreign_and_boolean_position(self):
        source = self.world(); source['timestamp'] = self.clock.milliseconds()
        for mutate in (lambda s:s.update(timestamp=s['timestamp']-1001), lambda s:s.update(session='old'),
                       lambda s:s['map'].update(x=True)):
            value = copy.deepcopy(source); mutate(value)
            with self.assertRaises(route_tool.RouteError):
                route_tool.require_start_near(value, 'route-session', '693306810', self.route['startNear'], self.clock.milliseconds())


class ParkingReplayPilot(ReplayPilot):
    """Exercise the real controller exit path with explicit idle-owner and receipt boundaries."""
    def __init__(self, clock, script=(), source=None):
        super().__init__(clock, script, source)
        self.owner_error = None
        self.after_observe = None
        self.observations = 0
        self.deadlines = []

    def _owner(self, frame=None, *, idle=False):
        """A fresh owned idle frame is required before any protection request."""
        if self.owner_error:
            raise route_tool.RouteError(self.owner_error)
        if idle and (self.pending is not None or frame != self.source['frameId']):
            raise route_tool.RouteError('Active request or mismatched frame')
        return dict(scriptSession=self.session, activeRequestId=None, serviceOwnsPilot=True)

    def execute(self, mission, source, fields, deadline, save_pending):
        """Use the existing receipt replay and expose only passive source changes."""
        self.deadlines.append(deadline)
        outcome = super().execute(mission, source, fields, deadline, save_pending)
        if mission == 'observe':
            self.observations += 1
            if self.after_observe:
                self.after_observe(self)
                outcome['observation'] = copy.deepcopy(self.source)
        return outcome


class RouteFailureProtectionTests(unittest.TestCase):
    """Keep failed/waiting route status while qualifying one bounded inventory park."""
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.clock = ControllerClock()
        self.progress = Path(self.temp.name) / 'progress.json'
        self.route = dict(objective='Go to Mondstadt', waypoints=[dict(map='Teyvat', x=-1170, y=2208)])

    def tearDown(self):
        self.temp.cleanup()

    def park(self, **changes):
        """Provide a settled existing worldInventory outcome without a simulated raw-key API."""
        return dict(mission='questStep', source=controller_scene('inventory'),
                    result=dict(pausedInventory=True), **changes)

    def run_route(self, pilot, **options):
        """Execute production controller logic on its original clock."""
        return route_tool.run_controller(pilot, self.route, self.progress, '693306810',
            monotonic=self.clock.monotonic, clock_ms=self.clock.milliseconds, emit=lambda _: None, **options)

    def waiting(self, script=()):
        """A live field with an unapproved objective creates a normal passive waiting outcome."""
        return ParkingReplayPilot(self.clock, script, controller_scene(objective='Other quest'))

    def delayed_pause(self, fault, pause_latency=.987):
        """Reproduce the inventory capture that aged by 1.39 seconds during settlement."""
        pilot = self.waiting([self.park()])
        replay = pilot.execute
        pilot.inventory_ready = lambda s: route_tool.inventory_capture(s, pilot.session, self.clock.milliseconds())

        def execute(mission, source, fields, *args, **kw):
            outcome = replay(mission, source, fields, *args, **kw)
            if pilot.source['hud']['world']:
                return outcome

            self.clock.value += .45
            published = self.clock.milliseconds()
            pilot.source['timestamp'] = published
            capture = dict(session=pilot.session, frameId=pilot.source['frameId'],
                           capturedAt=published-399, source='game-capture-start')
            can_close = not (fault == 'other screen' and mission == 'observe')
            pilot.source['hud'].update(captureStamp=capture, inventoryCheck=dict(
                capture, version=1, canClose=can_close))
            if fault == 'missing account' and mission == 'observe':
                pilot.source['ocr'].clear()
            if fault != 'missing acknowledgment':
                outcome['receipt']['timestamp'] = published + 20
            lag = pause_latency if mission == 'questStep' or fault == 'late twice' else .08
            self.clock.value += lag
            outcome['observation'] = copy.deepcopy(pilot.source)
            return outcome

        pilot.execute = execute
        report = self.run_route(pilot, deadline_ms=10000)
        self.assertEqual(report['status'], 'waiting')
        self.assertEqual(pilot.calls[2]['step'], 'worldInventory')
        reads = [] if fault == 'missing acknowledgment' else ['observe']
        self.assertEqual([r['mission'] for r in pilot.calls[3:]], reads)
        check = report['exitProtection']
        self.assertEqual(report['reason'], check['originalReason'])
        self.assertEqual([r['id'] for r in pilot.calls[1:]], check['requestIds'])
        self.assertIs(check['protectionVerified'], fault is None, check.get('reason'))
        if not fault:
            self.assertEqual(check['terminalFrameId'], pilot.source['frameId'])
            self.assertEqual(check['pauseTerminalFrameId'], pilot.calls[3]['expectedFrameId'])
            self.assertLessEqual(check['recheckedAt'] - check['startedAt'], 8000)

    def test_reobserve_a_settled_pause(self):
        self.delayed_pause(None)

    def test_pause_is_still_open_when_publication_also_expires(self):
        # On SIREN, receipt settlement outlasted both freshness clocks.
        self.delayed_pause(None, pause_latency=1.439)

    def test_stop_if_new_read_is_also_late(self):
        self.delayed_pause('late twice')

    def test_stop_if_account_missing_in_new_pause_view(self):
        self.delayed_pause('missing account')

    def test_stop_if_inventory_no_longer_open(self):
        self.delayed_pause('other screen')

    def test_only_recheck_an_acknowledged_pause(self):
        self.delayed_pause('missing acknowledgment')

    def test_waiting_field_parks_once_and_keeps_original_outcome(self):
        pilot = self.waiting([self.park()])
        report = self.run_route(pilot, deadline_ms=10000)
        protection = report['exitProtection']
        self.assertEqual(report['status'], 'waiting')
        self.assertEqual(report['reason'], protection['originalReason'])
        self.assertEqual(report['nextWaypointIndex'], 0)
        self.assertTrue(protection['protectionVerified'])
        self.assertEqual(protection['originalRecordCount'], 1)
        self.assertEqual([r['mission'] for r in pilot.calls], ['observe', 'observe', 'questStep'])
        self.assertEqual(pilot.calls[-1]['step'], 'worldInventory')
        self.assertEqual(protection['requestIds'], [r['id'] for r in pilot.calls[1:]])
        self.assertEqual(pilot.deadlines[1], pilot.deadlines[2])
        self.assertLessEqual(pilot.deadlines[1], pilot.deadlines[0])
        self.assertLessEqual(pilot.deadlines[1], 108.1)
        self.assertEqual(read_json(self.progress), report)

    def test_settled_failure_keeps_its_original_receipt_and_reason(self):
        failed = dict(mission='navigation', status='stopped', result=dict(status='stopped', reason='Obstacle', nextWaypointIndex=0))
        pilot = ParkingReplayPilot(self.clock, [failed, self.park()], controller_scene(objective='Go to Mondstadt'))
        report = self.run_route(pilot)
        self.assertEqual(report['status'], 'stopped')
        self.assertIn('Mission did not complete', report['reason'])
        self.assertEqual(report['records'][1]['receipt']['status'], 'stopped')
        self.assertTrue(report['exitProtection']['protectionVerified'])
        self.assertEqual([r.get('step') for r in pilot.calls if r['mission'] == 'questStep'], ['worldInventory'])

    def test_stop_pending_unknown_owner_ui_and_elapsed_clock_have_no_exit_input(self):
        for case in ('stop', 'pending', 'active', 'foreign_owner', 'foreign_uid', 'unknown_ui', 'elapsed'):
            with self.subTest(case=case):
                self.progress = Path(self.temp.name) / (case + '.json')
                pilot = self.waiting()
                if case == 'active':
                    pilot.owner_error = 'Active request'
                if case == 'foreign_owner':
                    pilot.owner_error = 'Foreign owner'
                if case == 'foreign_uid':
                    pilot.source['ocr'][0]['text'] = 'UID: 123456789'
                if case == 'unknown_ui':
                    pilot.source['hud']['dialogueReady'] = True
                def mutate(p):
                    """Change only the declared failure boundary after its ordinary passive frame."""
                    if case == 'stop':
                        p.stop = True
                    elif case == 'pending':
                        p.pending = dict(id='unresolved')
                    elif case == 'elapsed':
                        self.clock.advance(91)
                pilot.after_observe = mutate
                report = self.run_route(pilot)
                self.assertFalse(report.get('exitProtection', {}).get('protectionVerified', False))
                self.assertEqual([r['mission'] for r in pilot.calls], ['observe'])

    def test_bad_refreshed_field_or_stop_never_sends_B(self):
        for case in ('foreign_uid', 'unknown_ui', 'stale', 'stop', 'active', 'budget'):
            with self.subTest(case=case):
                self.progress = Path(self.temp.name) / (case + '.json')
                pilot = self.waiting()
                def changed(p):
                    """The one exit refresh may remove authority but cannot renew it artificially."""
                    if p.observations != 2:
                        return
                    if case == 'foreign_uid':
                        p.source['ocr'][0]['text'] = 'UID: 123456789'
                    elif case == 'unknown_ui':
                        p.source['hud']['world'] = False
                    elif case == 'stale':
                        p.source['timestamp'] -= 1001
                    elif case == 'active':
                        p.owner_error = 'Active request appeared during refresh'
                    elif case == 'budget':
                        self.clock.advance(8)
                        p.source['timestamp'] = self.clock.milliseconds()
                    else:
                        p.stop = True
                pilot.after_observe = changed
                report = self.run_route(pilot)
                self.assertEqual(report['status'], 'waiting')
                self.assertFalse(report['exitProtection']['protectionVerified'])
                self.assertEqual([r['mission'] for r in pilot.calls], ['observe', 'observe'])

    def test_failed_or_pending_pause_is_never_repeated(self):
        for pending in (False, True):
            with self.subTest(pending=pending):
                self.progress = Path(self.temp.name) / (str(pending) + '.json')
                item = self.park()
                item.update(pending=pending, result=dict(pausedInventory=False))
                pilot = self.waiting([item])
                report = self.run_route(pilot)
                self.assertEqual(report['status'], 'waiting')
                self.assertFalse(report['exitProtection']['protectionVerified'])
                self.assertEqual(len([r for r in pilot.calls if r['mission'] == 'questStep']), 1)
                self.assertEqual(report['pending'] is not None, pending)

    def test_previous_inventory_preparation_is_not_retried(self):
        source = controller_scene(enemies=True)
        source['hud']['objectives'] = []
        self.route['objective'] = route_tool.EXPLORATION_OBJECTIVE
        pilot = ParkingReplayPilot(self.clock, [dict(mission='questStep', status='stopped',
            result=dict(pausedInventory=False))], source)
        report = self.run_route(pilot, allow_field_combat=True)
        self.assertEqual(report['status'], 'stopped')
        self.assertIn('not repeated', report['exitProtection']['reason'])
        self.assertEqual([r['mission'] for r in pilot.calls], ['observe', 'questStep'])

    def test_arrived_route_has_no_exit_protection_or_extra_request(self):
        pilot = ParkingReplayPilot(self.clock, [dict(mission='navigation', result=dict(status='arrived', nextWaypointIndex=1))],
            controller_scene(objective='Go to Mondstadt'))
        report = self.run_route(pilot)
        self.assertEqual(report['status'], 'arrived')
        self.assertNotIn('exitProtection', report)
        self.assertEqual([r['mission'] for r in pilot.calls], ['observe', 'navigation'])


def replay_route_recording(test, recording, edit=None, *, on_wait=None):
    """Consume only recorded receipts, then report the first new command and its source."""
    case = copy.deepcopy(recording)
    records = case['records']
    if edit:
        edit(records)

    class EndOfRecording(BaseException):
        """Leave the controller at the input boundary, outside its error-recovery handler."""

    pilot = ReplayPilot(ControllerClock())
    pilot.session, pilot.source = case['session'], case['initial']
    pilot.continuous_walk_limit_ms = lambda source: 45000
    pilot.inventory_ready = lambda source: source['hud'].get('inventoryCheck', {}).get('canClose') is True
    now = records[0]['request']['createdAt']

    def wait(seconds):
        """Advance the replay clock instead of holding up the test process."""
        nonlocal now
        now += round(seconds * 1000)
        if on_wait:
            now += on_wait(pilot, now) or 0

    def execute(mission, source, fields, deadline, save_pending, **_):
        """A replay diverges as soon as it asks for a different action, view or destination."""
        nonlocal now
        test.assertEqual(source, pilot.source)
        q = records[0]['request'] if records else {}
        if (q.get('mission') != mission or q.get('expectedFrameId') != source['frameId']
                or any(q.get(k) != v for k, v in fields.items() if k != 'deadlineMs')):
            pilot.stop = True
            raise EndOfRecording(mission, fields.get('step'), source['frameId'])
        row = records.pop(0)
        test.assertLessEqual(now, q['createdAt'])
        now = q['createdAt']
        save_pending(q)
        now = row['receipt']['timestamp']
        pilot.source = copy.deepcopy(row['observation'])
        return row

    pilot.execute = execute
    next_command = None
    with tempfile.TemporaryDirectory() as directory, mock.patch.object(route_tool.time, 'sleep', wait):
        path = Path(directory) / 'progress.json'
        try:
            route_tool.run_controller(pilot, case['route'], path, '123450678', allow_field_combat=True,
                                      continuous_ground='world', monotonic=lambda: now / 1000,
                                      clock_ms=lambda: now, emit=lambda _: None)
        except EndOfRecording as end:
            next_command = end.args
        state = json.loads(path.read_bytes())
    return next_command, state


class WaypointFlareTests(unittest.TestCase):
    """A box above the tracker touched its top edge while the character stood still."""

    @classmethod
    def setUpClass(cls):
        path = Path(__file__).with_name('fixtures') / 'quest-tracker-edge.json'
        cls.scene = json.loads(path.read_text(encoding='utf8'))

    def test_ask_for_another_observation_when_the_flare_persists(self):
        recording = dict(self.scene, records=self.scene['records'][:-1])
        command, _ = replay_route_recording(self, recording)
        self.assertEqual(command, ('observe', None, 12))

    def test_never_walk_from_the_recorded_menu_transition(self):
        # Frame 13 has a blank tracker and no ground scan.
        command, state = replay_route_recording(self, self.scene)
        self.assertTrue(command is None or command[0] == 'observe', command)
        self.assertNotIn('independentFrameId', state['explorationWaypointRelooks'][-1])

    def complete_observation(self, edit=lambda rows: None):
        """Model the reply if BetterGI had fully observed frame 13 in the field."""
        def complete(rows):
            obs = rows[-1]['observation']
            obs['hud']['enemyBars'] = []
            captured = obs['hud']['captureStamp']['capturedAt']
            record_ground_scan(obs)
            obs['hud']['enemyBarObservation']['capturedAt'] = captured
            obs['hud']['captureStamp']['capturedAt'] = captured
            edit(rows)
        return replay_route_recording(self, self.scene, complete)

    def test_walk_from_the_same_blank_view_with_a_complete_scan(self):
        command, state = self.complete_observation()
        self.assertEqual(command, ('navigation', None, 13))
        self.assertEqual(state['explorationWaypointRelooks'][-1]['independentFrameId'], 13)

    def test_stay_put_until_both_readings_clear(self):
        def add_word(o):
            o['ocr'].append(dict(text='Meet Amber', x=86, y=236, width=83, height=19))

        for why, edit in {
            'objective in crop': lambda o: o['hud'].update(objectives=['Meet Amber']),
            'objective in full image': add_word,
            'interaction': lambda o: o['hud'].update(interact=['Talk']),
            'health loss': lambda o: o['hud']['health'].update(current=3200),
            'enemy': lambda o: o['hud'].update(hostileDirectionArrow=True),
            'stale capture': lambda o: o['hud']['captureStamp'].update(capturedAt=1),
            'changed account': lambda o: o.update(ocr=[r for r in o['ocr'] if '123450678' not in r['text']]),
            'movement': lambda o: o['map'].update(x=o['map']['x']-4),
            'camera turned': lambda o: o['map'].update(cameraAngle=90),
        }.items():
            for record in (4, 5, 6):
                with self.subTest(why=why, record=record):
                    command, state = self.complete_observation(
                        lambda rows: edit(rows[record]['observation']))
                    self.assertTrue(command is None or command[0] == 'observe', command)
                    self.assertNotIn('independentFrameId', state['explorationWaypointRelooks'][-1])

    def test_keep_the_original_settling_deadline(self):
        command, state = self.complete_observation(
            lambda rows: rows[6]['receipt'].update(
                timestamp=rows[4]['observation']['hud']['captureStamp']['capturedAt']+1500))
        self.assertTrue(command is None or command[0] == 'observe', command)
        self.assertNotIn('independentFrameId', state['explorationWaypointRelooks'][-1])


class RecordedGateTests(unittest.TestCase):
    """Replay the start of the sixth lap without contacting a controller."""

    @classmethod
    def setUpClass(cls):
        scene = Path(__file__).with_name('fixtures') / 'teleporter-quest-tracker.json'
        cls.gate = json.loads(scene.read_text(encoding='utf8'))

    def replay(self, edit=None):
        """Inspect the gate decision at the end of the original camera reset."""
        next_command, state = replay_route_recording(self, self.gate, edit)
        return next_command, state['explorationWaypointRelooks'][-1], state.get('reason')

    def test_walk_only_after_the_next_empty_tracker(self):
        command, look, _ = self.replay()
        self.assertTrue(look['trackerReread']['confirmBlankTracker'])
        self.assertEqual(look['trackerReread']['frameId'], 696)
        self.assertEqual(look['independentFrameId'], 697)
        self.assertEqual(command, ('navigation', None, 697))

    def test_use_the_matched_banner_on_this_view(self):
        """Avoid rereading the empty tracker when only the matched icon's OCR box overlaps it."""
        def with_banner(*, box=None, crop=(), duplicate=False, **evidence):
            """Keep the misread across frames as it was after the camera reset."""
            def edit(records):
                row = dict(text='Ei', x=28, y=163, width=63, height=73)
                for record in records[4:6]:
                    frame = record['observation']
                    frame['ocr'].extend([box or row] * (2 if duplicate else 1))
                    h = frame['hud']
                    h['objectives'] = list(crop)
                    button = dict(row=row, score=.995, **h['captureStamp'])
                    button.update(evidence)
                    h['trackerMarginButton'] = button
            return edit

        command, look, reason = self.replay(with_banner())
        self.assertEqual(command, ('navigation', None, 696), reason)
        self.assertEqual(look['independentFrameId'], 696)
        self.assertNotIn('trackerReread', look)

        for change in (dict(frameId=695), dict(capturedAt=0), dict(session='previous'),
                       dict(score=.959), dict(crop=['Town']), dict(duplicate=True),
                       dict(box=dict(text='Go', x=65, y=230, width=34, height=16))):
            with self.subTest(change=change):
                command, _, reason = self.replay(with_banner(**change))
                self.assertIsNone(command)
                self.assertIn(reason, ('Could not confirm a blank tracker at the gate',
                                       'Quest text is still visible after resetting the camera'))

    def test_walk_after_quest_button_clears(self):
        """Use the existing tracker recheck when a label on the icon overlaps the empty crop."""
        button = dict(text='ER', x=26, y=158, width=71, height=81)

        def with_button(*, box=None, crop=(), neighbor=False, next_row=None, next_crop=()):
            """Substitute the icon box measured at the gate for the recording's stray ideograph."""
            def edit(rows):
                previous, latest = [r['observation'] for r in rows[4:6]]
                previous['hud']['objectives'] = list(crop)
                previous['ocr'].append(box or button)
                if neighbor:
                    previous['ocr'].append(button)
                if next_row:
                    latest['ocr'].append(next_row)
                latest['hud']['objectives'] = list(next_crop)
            return edit

        command, look, reason = self.replay(with_button())
        self.assertEqual(command, ('navigation', None, 697), reason)
        self.assertEqual(look['trackerReread']['frameId'], 696)
        self.assertEqual(look['independentFrameId'], 697)

        for label, edit in {
            'deeper overlap': with_button(box=dict(button, height=84)),
            'centered over tracker': with_button(box=dict(button, x=35)),
            'right of icon': with_button(box=dict(button, x=82)),
            'below icon': with_button(box=dict(button, y=222)),
            'left of icon': with_button(box=dict(button, x=0, y=183, width=55, height=52)),
            'word': with_button(box=dict(button, text='ERR')),
            'two marginal boxes': with_button(neighbor=True),
            'text in focused crop': with_button(crop=['E']),
            'same button label in next image': with_button(next_row=button),
            'text in next image': with_button(next_row=dict(button, x=275, y=240)),
            'text in next crop': with_button(next_crop=['Talk to Amber']),
        }.items():
            with self.subTest(label):
                command, _, _ = self.replay(edit)
                self.assertIsNone(command)

    def test_no_extra_observation_for_an_empty_tracker(self):
        command, look, _ = self.replay(lambda rows: rows[4]['observation']['hud'].update(objectives=[]))
        self.assertNotIn('trackerReread', look)
        self.assertEqual(command, ('navigation', None, 696))

    def test_do_not_walk_when_the_recheck_disagrees(self):
        edits = {
            'repeated glyph': lambda o: o['hud'].update(objectives=['\u5fc3']),
            'actual quest': lambda o: o['hud'].update(objectives=['Talk to Amber']),
            'full-frame text': lambda o: o['ocr'].append(dict(text='New quest', x=250, y=240, height=40)),
            'health': lambda o: o['hud']['health'].update(current=4000),
            'yaw': lambda o: o['map'].update(cameraAngle=27),
        }
        for name, edit in edits.items():
            with self.subTest(name=name):
                command, look, reason = self.replay(lambda rows: edit(rows[5]['observation']))
                self.assertEqual(reason, 'Could not confirm a blank tracker at the gate')
                self.assertNotIn('independentFrameId', look)
                self.assertIsNone(command)

    def test_no_motion_request_from_an_ambiguous_gate_view(self):
        old, current = [r['observation'] for r in self.gate['records'][3:5]]
        session, uid = self.gate['session'], '123450678'
        target = self.gate['route']['waypoints'][0]
        look = dict(resetAtGate=True, postScan='clear', postFrameId=old['frameId'], waypoint=target)
        now = current['timestamp']
        self.assertFalse(route_tool.clear_route_departure(current, session, uid, target, now))
        self.assertTrue(route_tool.gate_crop_needs_confirmation(look, old, current, session, uid, now))

        # Each mutation prevents even the optional passive recheck.
        changes = [
            ('session', 'other'), ('mapPositionInherited', True), ('fastSample', True),
            ('hud.loading', True), ('hud.interact', True), ('hud.hostileDirectionArrow', True),
            ('hud.groundControls', False), ('hud.health.current', 4014),
            ('hud.captureStamp.source', 'other'), ('hud.enemyBarObservation.frameId', 1),
            ('hud.enemyBarObservation.state', 'threat'), ('timings.duringMovement', True),
            ('map.map', 'other'), ('map.x', -1110), ('map.cameraAngle', 20),
            ('ocr', current['ocr'] + [dict(text='Objective', x=100, y=210, width=400, height=40)]),
            ('hud.objectives', ['Talk to Amber']),
        ]
        for index in (0, 1):
            for name, value in changes:
                with self.subTest(image=index, change=name):
                    views = copy.deepcopy([old, current])
                    obj = views[index]
                    *parents, field = name.split('.')
                    for parent in parents:
                        obj = obj[parent]
                    obj[field] = value
                    self.assertFalse(route_tool.gate_crop_needs_confirmation(look, *views, session, uid, now))
        self.assertFalse(route_tool.gate_crop_needs_confirmation(look, old, current, session, uid, now+1100))


class RecordedInventoryExitTests(unittest.TestCase):
    """Replay the short interval when Kaeya is visible but the field controls are still hidden."""

    @classmethod
    def setUpClass(cls):
        scene = Path(__file__).with_name('fixtures') / 'inventory-exit.json'
        cls.recording = json.loads(scene.read_text(encoding='utf8'))

    def test_wait_at_the_teleporter_until_the_hud_returns(self):
        woke = []
        release = self.recording['records'][1]['receipt']['details']['inputEvents'][-1]['finishedAt']
        next_command, state = replay_route_recording(self, self.recording, on_wait=lambda _, now: woke.append(now))
        self.assertEqual(woke, [release + 2400])
        self.assertEqual([r['request'].get('step', r['request']['mission']) for r in state['records']],
                         ['observe', 'worldInventoryClose', 'observe', 'observe'])
        self.assertEqual(state['startupInventoryFade']['newFrameId'], 7)
        self.assertEqual(next_command, ('questStep', 'explorationWaypointRelook', 7))

    def test_skip_the_retry_when_the_first_view_is_ready(self):
        def skip_fade(records):
            """Use the clear HUD where the incomplete one first appeared."""
            records[-1]['request']['expectedFrameId'] = records[-2]['request']['expectedFrameId']
            del records[-2]

        next_command, state = replay_route_recording(self, self.recording, skip_fade,
                                                    on_wait=lambda *_: self.fail('Waited on clear ground'))
        self.assertNotIn('startupInventoryFade', state)
        self.assertEqual(len(state['records']), 3)
        self.assertEqual(next_command, ('questStep', 'explorationWaypointRelook', 7))

    def test_stop_or_oversleep_spends_no_further_observation_or_input(self):
        def stop(pilot, _):
            pilot.stop = True

        for wait in (stop, lambda *_: 3000):
            with self.subTest(wait=wait):
                command, state = replay_route_recording(self, self.recording, on_wait=wait)
                self.assertIsNone(command)
                self.assertEqual(len(state['records']), 3)
                self.assertEqual(state['navigationRequests'], 0)
                self.assertIsNone(state['pending'])

    def test_wait_if_escape_or_its_first_view_is_uncertain(self):
        # If the controller spends a retry it will consume the fourth record.
        # With these changes it must stop on the third, without sending a key.
        edits = {
            'world already visible': lambda details, image: details['result'].update(worldVisible=True),
            'two keys': lambda details, image: details['inputEvents'].append(details['inputEvents'][-1]),
            'key still down': lambda details, image: details['inputEvents'][-1].pop('finishedAt'),
            'other account': lambda d, o: o['ocr'][0].update(text='UID: 999998888'),
            'extra label': lambda d, o: o['ocr'].append(dict(text='Confirm', x=500, y=500)),
            'enemy': lambda d, o: o['hud']['enemyBars'].append(dict(x=960, y=200)),
            'uncertain scan': lambda d, o: o['hud']['enemyBarObservation'].update(state='ambiguous'),
            'other menu': lambda d, o: o['hud'].update(bigMap=True),
            'moving': lambda d, o: o['hud'].update(climbing=True),
            'quest': lambda d, o: o['hud'].update(objectives=['Talk to Katheryne']),
            'two exposures': lambda d, o: o['hud']['inventoryCheck'].update(frameId=5),
        }
        for name, edit in edits.items():
            with self.subTest(name=name):
                command, state = replay_route_recording(self, self.recording,
                    lambda rows: edit(rows[1]['receipt']['details'], rows[2]['observation']))
                self.assertIsNone(command)
                self.assertEqual(len(state['records']), 3)
                self.assertNotIn('startupInventoryFade', state)

    def test_a_second_unusable_view_never_authorizes_a_turn_or_walk(self):
        edits = {
            'still no HUD': lambda o: o['hud'].update(world=False, health=None),
            'unknown account': lambda o: o['ocr'].clear(),
            'inherited position': lambda o: o.update(mapPositionInherited=True),
            'quest text': lambda o: o['hud'].update(objectives=['Going Upon the Breeze']),
            'enemy': lambda o: o['hud']['enemyBarObservation'].update(state='threat'),
            'low health': lambda o: o['hud'].update(lowHealth=True),
            'different session': lambda o: o.update(session='another'),
            'old exposure': lambda o: o['hud']['captureStamp'].update(capturedAt=1),
        }
        for name, edit in edits.items():
            with self.subTest(name=name):
                command, state = replay_route_recording(self, self.recording,
                    lambda rows: edit(rows[-1]['observation']))
                if name == 'different session':
                    self.assertEqual(state['reason'], 'Mission result does not join the original request and capture.')
                    self.assertEqual(len(state['records']), 3)
                else:
                    self.assertEqual(len(state['records']), 4)
                self.assertEqual(state['navigationRequests'], 0)
                # On a positively recognized field the usual safety stop
                # may park in inventory. It must never retry the close.
                self.assertIn(command, (None, ('questStep', 'worldInventory', 7)))


if __name__ == '__main__':
    unittest.main()

