"""Exercise the native travel prelude through the normal route controller entry point."""
import json
import tempfile
import unittest
from pathlib import Path

from test_route_resume import ControllerClock, ReplayPilot, controller_scene, route_tool


class TeleportRouteTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.progress = Path(self.temp.name) / 'progress.json'
        self.clock = ControllerClock()
        self.field = controller_scene()
        self.inventory = controller_scene('inventory')
        self.map_screen = controller_scene('modal')
        self.map_screen['hud']['bigMap'] = True
        self.route = dict(objective=self.field['hud']['objectives'][0], teleportTo='temple-of-the-lion',
                          waypoints=[dict(map='Teyvat', x=-1178, y=2208)])

    def step(self, source, **result):
        return dict(mission='questStep', source=source, result=result)

    def landed(self, step):
        return self.step(self.inventory, step=step, destinationReached=True, teleportAttempted=True,
                         pauseVerified=True, pauseProof=dict(kind='inventory', session='route-session', verified=True),
                         fieldFrameId=4, fieldPosition=dict(map='Teyvat', x=-1178, y=2208))

    def run_route(self, source, script):
        pilot = ReplayPilot(self.clock, script, source=source)
        report = route_tool.run_controller(pilot, self.route, self.progress, '693306810',
            monotonic=self.clock.monotonic, clock_ms=self.clock.milliseconds, emit=lambda _: None)
        return report, [row.get('step', row['mission']) for row in pilot.calls if row['mission'] != 'observe']

    def windmill_route(self):
        path = Path(route_tool.__file__).with_name('routes') / 'mondstadt-underpass-to-katheryne.json'
        return json.loads(path.read_text(encoding='utf8'))

    def test_windmill_route_clears_both_banner_posts(self):
        route = self.windmill_route()
        points = [complex(p['x'], p['y']) for p in [route['startNear'], *route['waypoints']]]
        posts = [
            complex(-864.4, 2276.4),  # Collision at the teleport stairs in frame 442.
            complex(-904, 2205),     # Market flagpole, estimated from two views of its base.
        ]
        for post in posts:
            with self.subTest(post=post):
                # Include the space between waypoints so Kaeya can't cut the corner.
                for start, end in zip(points, points[1:]):
                    fraction = ((post - start) / (end - start)).real
                    closest = start + min(1, max(0, fraction)) * (end - start)
                    self.assertGreater(abs(post - closest), 3, f'{start} to {end}')

    def test_look_down_the_path_before_stepping_off_the_city_waypoint(self):
        curb = self.windmill_route()['waypoints'][0]
        for x,y in ((-882.15,2262.4), (curb['x'], curb['y'])):
            with self.subTest(destination=(x,y)):
                self.progress = self.progress.with_name(f'depart-{abs(x)}.json')
                self.field = controller_scene(objective='')
                self.field['map'].update(x=-867.68, y=2281.37, cameraAngle=54.5)
                self.route.update(objective=route_tool.EXPLORATION_OBJECTIVE, teleportTo='mondstadt-city',
                                  waypoints=[dict(map='Teyvat',x=x,y=y)])
                script = [self.step(self.map_screen), self.landed('actTwoCityTeleport'),
                          self.step(self.field), dict(mission='questStep',pending=True)]
                report,calls = self.run_route(self.inventory,script)
                self.assertEqual(calls,['actTwoWorldMap','actTwoCityTeleport','worldInventoryClose',
                                        'explorationWaypointRelook'],report.get('reason'))

    def replay_inventory_delivery(self, *, late_count=1, change=None, cancelled=False):
        """Control the interval between taking the image and delivering its receipt."""
        from unittest.mock import patch
        send, can_close = ReplayPilot.execute, ReplayPilot.inventory_ready
        landed = False
        scans, closes = [], []

        def deliver(pilot, mission, source, fields, deadline, save_pending):
            nonlocal landed
            record = send(pilot, mission, source, fields, deadline, save_pending)
            step = (fields or {}).get('step')
            if step == 'actTwoLionTeleport':
                landed = True
            elif landed and mission == 'observe':
                image = pilot.source
                scans.append(image['frameId'])
                hud = image['hud'].copy()
                captured = image['timestamp'] - 394
                hud['captureStamp'] = dict(capturedAt=captured, source='game-capture-start',
                                           session=pilot.session, frameId=scans[-1])
                hud['inventoryCheck'] = dict(version=1, session=pilot.session, frameId=scans[-1],
                                             canClose=True, capturedAt=captured)
                if change:
                    change(hud['inventoryCheck'])
                pilot.source['hud'] = hud
                record['observation']['hud'] = hud
                if len(scans) <= late_count:
                    # On the observed landing the image was 1033 ms old on
                    # delivery. Its HUD publication was only 639 ms old.
                    self.clock.advance(.639)
                if cancelled:
                    pilot.stopped = lambda: True
            elif landed and step == 'worldInventoryClose':
                landed = False
                closes.append(source['frameId'])
            return record

        def ready(pilot, source):
            if source['hud'].get('inventoryCheck') is not None:
                return route_tool.inventory_capture(source, pilot.session, self.clock.milliseconds())
            return can_close(pilot, source)

        script = [self.step(self.inventory), self.step(self.map_screen), self.landed('actTwoLionTeleport'),
                  self.step(self.field), dict(mission='navigation', source=self.field,
                                              result=dict(status='arrived', nextWaypointIndex=1))]
        with patch.object(ReplayPilot, 'execute', deliver), patch.object(ReplayPilot, 'inventory_ready', ready):
            result, calls = self.run_route(self.field, script)
        self.assertEqual(calls.count('actTwoLionTeleport'), 1)
        return result, scans, closes

    def test_close_inventory_using_new_image_after_slow_landing(self):
        result, scans, closes = self.replay_inventory_delivery()
        self.assertEqual(result['status'], 'arrived', result.get('reason'))
        self.assertEqual(len(scans), 2)
        self.assertEqual(closes, scans[-1:])
        self.assertGreater(scans[1], scans[0])

    def test_expiring_inventory_on_every_look_stops_without_a_close(self):
        result, scans, closes = self.replay_inventory_delivery(late_count=3)
        self.assertEqual(result['reason'], 'Inventory image expired after landing.')
        self.assertEqual(len(scans), 3)
        self.assertEqual(closes, [])

    def test_cancellation_after_landing_prevents_another_look(self):
        result, scans, closes = self.replay_inventory_delivery(cancelled=True)
        self.assertEqual(result['status'], 'stopped')
        self.assertEqual(len(scans), 1)
        self.assertEqual(closes, [])

    def test_unverified_landing_is_not_explained_by_a_slow_delivery(self):
        for field, value in [('session','other'), ('frameId',0), ('canClose',False)]:
            with self.subTest(field=field):
                self.progress = Path(self.temp.name) / f'{field}.json'
                result, scans, closes = self.replay_inventory_delivery(
                    change=lambda check: check.update({field:value}))
                self.assertEqual(result['reason'], 'Fresh inventory at the teleport destination is unavailable.')
                self.assertEqual(len(scans), 1)
                self.assertEqual(closes, [])

    def test_world_opens_inventory_and_map_then_walks_after_verified_landing(self):
        script = [self.step(self.inventory), self.step(self.map_screen), self.landed('actTwoLionTeleport'),
                  self.step(self.field), dict(mission='navigation', source=self.field,
                                              result=dict(status='arrived', nextWaypointIndex=1))]
        report, calls = self.run_route(self.field, script)
        self.assertEqual(report['status'], 'arrived', report.get('reason'))
        self.assertEqual(report['teleportArrival']['destination'], 'temple-of-the-lion')
        self.assertEqual(calls, ['worldInventory', 'actTwoWorldMap', 'actTwoLionTeleport', 'worldInventoryClose', 'navigation'])

    def late_return(self, delays):
        from unittest.mock import patch
        execute = ReplayPilot.execute

        def settle(pilot, mission, *a, **kw):
            result = execute(pilot, mission, *a, **kw)
            if mission == 'observe':
                self.clock.advance(next(delays, 0))
            return result

        with patch.object(ReplayPilot, 'execute', settle):
            return self.run_route(self.inventory, [self.step(self.map_screen), self.landed('actTwoLionTeleport'),
                self.step(self.field), dict(mission='navigation', source=self.field,
                                            result=dict(status='arrived', nextWaypointIndex=1))])

    def test_slow_inventory_and_map_observations_keep_the_same_lap(self):
        report,calls = self.late_return(iter([1.27,1.1,0,1.4]))
        self.assertEqual(report['status'], 'arrived', report.get('reason'))
        self.assertEqual(calls,['actTwoWorldMap','actTwoLionTeleport','worldInventoryClose','navigation'])
        self.assertEqual([r['request']['mission'] for r in report['records'][:4]],
                         ['observe','observe','observe','questStep'])

    def test_persistent_delay_never_opens_the_map(self):
        report,calls = self.late_return(iter([1.27]*8))
        self.assertNotEqual(report['status'], 'arrived')
        self.assertEqual(calls, [])
        self.assertIsNone(report['pending'])

    def test_expired_inventory_before_publication_recaptures_without_replaying_map_input(self):
        original = ReplayPilot.inventory_ready
        seen = []
        def cold(pilot,source,*args,**kwargs):
            seen.append(source['frameId'])
            if len(seen) == 1:
                return False
            return original(pilot,source,*args,**kwargs)
        from unittest.mock import patch
        with patch.object(ReplayPilot,'inventory_ready',cold):
            result,calls = self.run_route(self.inventory,[self.step(self.map_screen),self.landed('actTwoLionTeleport'),
                self.step(self.field),dict(mission='navigation',source=self.field,result=dict(status='arrived',nextWaypointIndex=1))])
        self.assertEqual(result['status'],'arrived',result.get('reason'))
        self.assertGreater(seen[1],seen[0])
        self.assertEqual(calls.count('actTwoWorldMap'),1)

    def test_teleport_uses_a_new_map_image_if_the_first_expires_before_publication(self):
        from unittest.mock import patch
        execute = ReplayPilot.execute
        teleport = 'actTwoLionTeleport'
        for pending in (False, True):
            with self.subTest(pending=pending):
                self.progress = self.progress.with_name(f'late-map-{pending}.json')
                images = []
                def delayed(pilot, mission, source, fields, *args, **kw):
                    if fields.get('step') == teleport:
                        images.append(source['frameId'])
                        if len(images) == 1:
                            self.clock.value += 1.102
                            if pending:
                                pilot.pending = dict(id='unsettled')
                            raise route_tool.ExpiredInputSource('delayed map')
                    return execute(pilot, mission, source, fields, *args, **kw)

                with patch.object(ReplayPilot, 'execute', delayed):
                    report, calls = self.run_route(self.map_screen, [
                        self.landed(teleport), self.step(self.field),
                        dict(mission='navigation', source=self.field, result=dict(status='arrived', nextWaypointIndex=1))
                    ])
                if pending:
                    self.assertNotEqual(report['status'], 'arrived')
                    self.assertNotIn(teleport, calls)
                    self.assertEqual(len(images), 1)
                else:
                    self.assertEqual(report['status'], 'arrived', report.get('reason'))
                    self.assertEqual(calls.count(teleport), 1)
                    old, new = images
                    self.assertGreater(new, old)

    def test_expired_unpublished_inventory_exit_refreshes_and_publishes_once(self):
        from unittest.mock import patch
        execute=ReplayPilot.execute
        expired=[]
        def delayed(pilot,mission,source,fields,*args,**kwargs):
            if fields.get('step')=='worldInventoryClose' and not expired:
                expired.append(source['frameId'])
                raise route_tool.ExpiredInputSource('expired before rename')
            return execute(pilot,mission,source,fields,*args,**kwargs)
        with patch.object(ReplayPilot,'execute',delayed):
            report,calls=self.run_route(self.map_screen,[self.landed('actTwoLionTeleport'),self.step(self.field),
                dict(mission='navigation',source=self.field,result=dict(status='arrived',nextWaypointIndex=1))])
        self.assertEqual(report['status'],'arrived',report.get('reason'))
        self.assertEqual(calls.count('worldInventoryClose'),1)
        self.assertGreater(next(r['request']['expectedFrameId'] for r in report['records'] if r['request'].get('step')=='worldInventoryClose'),expired[0])

    def test_open_map_requires_no_extra_menu_transitions(self):
        report, calls = self.run_route(self.map_screen, [self.landed('actTwoLionTeleport'), self.step(self.field),
            dict(mission='navigation', source=self.field, result=dict(status='arrived', nextWaypointIndex=1))])
        self.assertEqual(report['status'], 'arrived', report.get('reason'))
        self.assertEqual(calls[0], 'actTwoLionTeleport')

    def test_mondstadt_city_uses_the_existing_city_waypoint(self):
        self.route['teleportTo'] = 'mondstadt-city'
        report, calls = self.run_route(self.map_screen, [self.landed('actTwoCityTeleport'), self.step(self.field),
            dict(mission='navigation', source=self.field, result=dict(status='arrived', nextWaypointIndex=1))])
        self.assertEqual(report['status'], 'arrived', report.get('reason'))
        self.assertEqual(calls[0], 'actTwoCityTeleport')

    def test_direct_starfell_inventory_travel(self):
        self.route['teleportTo'] = 'starfell-lake'
        report, calls = self.run_route(self.inventory, [self.landed('actTwoStarfellInventoryTeleport'), self.step(self.field),
            dict(mission='navigation', source=self.field, result=dict(status='arrived', nextWaypointIndex=1))])
        self.assertEqual(report['status'], 'arrived', report.get('reason'))
        self.assertEqual(calls[0], 'actTwoStarfellInventoryTeleport')

    def test_wrong_account_sends_no_travel_input(self):
        self.map_screen['ocr'][0]['text'] = 'UID: 123456789'
        report, calls = self.run_route(self.map_screen, [])
        self.assertEqual((report['status'], calls), ('stopped', []))

    def test_unverified_native_landing_does_not_start_navigation(self):
        landing = self.landed('actTwoLionTeleport')
        landing['result']['destinationReached'] = False
        report, calls = self.run_route(self.map_screen, [landing])
        self.assertEqual((report['status'], calls), ('stopped', ['actTwoLionTeleport']))
        self.assertNotIn('teleportArrival', report)

    def test_invalid_destination_cannot_be_used_as_a_native_step(self):
        for invalid in ('actTwoLionTeleport', None, [], 'unknown'):
            with self.subTest(invalid=invalid), self.assertRaises(route_tool.RouteError):
                route_tool.validate_route(dict(self.route, teleportTo=invalid))


if __name__ == '__main__':
    unittest.main()
