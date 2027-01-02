"""Exercise unattended batch transitions without connecting to the Windows game."""
import contextlib
import io
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

patrol = __import__('run-rdp-patrol')
launcher = patrol.launcher


class PatrolTests(unittest.TestCase):
    """Use the real preset, packet writer and status file at simulated broker boundaries."""

    def setUp(self):
        """Isolate evidence, native storage and the fake RDP pair."""
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.output = self.root/'patrol'
        self.owner = dict(root={}, child=dict(appDirectory=str(self.root/'app')))
        pilot = self.root/'app/User/JsScript/ActOnePilot'
        pilot.mkdir(parents=True)
        self.uid = '1'*9
        self.flags = ['--expected-uid', self.uid, '--output', str(self.output),
                      '--allow-field-combat', '--allow-dialogue']

    def run_warm(self, boundary=None, itinerary='alternate', expected_legs=None, *, check_release=False, observe=False):
        """Drive the mixed-route supervisor through its broker, worker, leg commands and retirement."""
        from test_run_rdp_route import Fixture
        rig = self.root/'siren'
        rig.mkdir()
        machine = Fixture(rig, count=0)
        model = Mock(ready=lambda: True, finish=Mock(return_value=True), summary={'status':'verified'})
        self.node = self.root/'node.exe'
        self.node.touch()
        flags = ['--node',str(self.node),'--travel',itinerary,'--laps','3','--laps-per-load','6']
        if check_release:
            flags.append('--check-bow-release')
            flags.append('--overlap-bridge-reads')
            flags.extend(['--camera-pixels-per-degree', '10'])
        if observe:
            flags.append('--observe-forward-advice')

        def adviser(output, pilot, identity, *args, **kwargs):
            """Verify the option in the actual session identity passed to BetterGI."""
            if observe:
                self.assertIs(identity.get('observeForwardAdvice'), True)
            else:
                self.assertNotIn('observeForwardAdvice', identity)
            if check_release:
                self.assertIs(identity.get('checkBowRelease'), True)
                self.assertEqual(identity.get('overlapBridgeReads'), True)
                self.assertEqual(identity.get('cameraPixelsPerDegree'), 10)
            else:
                self.assertNotIn('checkBowRelease', identity)
                self.assertNotIn('overlapBridgeReads', identity)
                self.assertNotIn('cameraPixelsPerDegree', identity)
            return model

        broker, _, cli = launcher.helpers()
        admitted = []

        def landed(config, state, directory, pilot, route_cli, *, return_in_world, **unused):
            """Combat and movement are covered separately with native fixtures and live lap evidence."""
            self.assertFalse(return_in_world)
            self.assertEqual([l['route'] for l in state['legs']], config['routes'])
            admitted.append(config['patrolPath'])
            if boundary == 'park':
                (self.output/'PARK').touch()
            return dict(session=state['session'], defeat=None)

        def dispatch(owner, argv, cwd, python, timeout, *unused):
            """Run real worker code in-process in place of the private RDP hop."""
            config = launcher.read(argv[-2])
            self.assertEqual(timeout, 3600)
            machine.clock = config['brokerDeadline'] - 3500
            if boundary == 'time':
                # Each leg takes two minutes. There is enough time to admit both waypoint
                # laps. Leave the third, longer lap for the next job.
                machine.on_route = lambda: machine.sleep(120)
            worker = launcher.run_worker(config, control=machine, rdp=machine, execute=machine.execute,
                game_probe=lambda *a: machine.game, monotonic=lambda: machine.clock,
                sleep=machine.sleep, adviser_factory=adviser)
            self.assertEqual(worker.get('error'), None)
            self.assertEqual(worker.get('gateHandoff'), boundary)
            self.assertEqual(len(machine.calls), expected_legs or {'time':14, 'park':7, None:26}[boundary])
            self.assertTrue(worker['pilotRetired'])
            (self.output/'PARK').touch()  # Collect just this RDP job.
            return dict(returnCode=0, timedOut=False)

        discovered = dict(instances=list(machine.owner.values()), unavailable=[])
        with patch.object(broker,'run_command',dispatch), patch.object(broker,'discover',lambda:discovered), \
                patch.object(launcher,'helpers',return_value=(broker,None,cli)), \
                patch.object(launcher,'verify_gate_circuit',landed), patch.object(patrol,'check_desktop'), \
                patch.object(patrol.shutil,'disk_usage',return_value=SimpleNamespace(free=10*1024**3)):
            result = patrol.play(patrol.parse_args(self.flags+flags))
            status = launcher.read(self.output/'status.json')
            self.assertEqual(result, 0, status)
        model.start.assert_called_once_with(3600)
        model.finish.assert_called_once()
        self.assertEqual(status['verifiedLaps'],len(admitted))
        return admitted

    def test_patrol_passes_the_same_gpu_runtime_to_each_batch(self):
        runtime = Path('another checkout/artifacts/agent')
        args = patrol.parse_args(self.flags+['--gpu-runtime', str(runtime)])
        for again in (False, True):
            folder = args.output/str(again)
            folder.mkdir(parents=True)
            batch = patrol.batch_args(args, folder, folder/'progress.json', None, 1, after_return=again)
            self.assertEqual(batch.gpu_runtime, runtime.resolve())
        self.assertIsNone(patrol.parse_args(self.flags).gpu_runtime)

    def test_record_adviser_frames_requires_a_finite_single_lap(self):
        with self.assertRaises(SystemExit), patch('sys.stderr'):
            patrol.parse_args(self.flags+['--laps', '0', '--record-adviser-frames'])
        one = patrol.parse_args(self.flags+['--laps', '1', '--record-adviser-frames'])
        self.assertTrue(one.record_adviser_frames)
        normal = patrol.parse_args(self.flags+['--laps', '1'])
        self.assertFalse(normal.record_adviser_frames)

    def test_observe_forward_advice_is_scoped_to_requested_patrol(self):
        self.run_warm(observe=True)

    def test_last_look_before_shooting_reaches_the_adviser(self):
        """Opt in for one batch without changing defaults for other patrols."""
        self.run_warm('time', check_release=True)

    def test_both_patrol_paths_in_one_gpu_load(self):
        """Use the right verifier and evidence directory for every lap."""
        self.assertEqual(self.run_warm(), ['waypoints','waypoints','bridge'])

    def test_broker_retires_before_it_runs_out_of_time(self):
        """Finish the second lap and leave the third untouched."""
        self.assertEqual(self.run_warm('time'), ['waypoints','waypoints'])

    def test_operator_can_park_inside_a_warm_session(self):
        """Honor PARK at the next gate return, even if time remains for two more laps."""
        self.assertEqual(self.run_warm('park'), ['waypoints'])

    def test_play_requires_explicit_permissions(self):
        """Argument errors cannot start a partial game session."""
        for argv in (self.flags[:-1], self.flags[:-2]+['--allow-dialogue'], self.flags+['--laps','-1']):
            with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                patrol.parse_args(argv)

    def test_two_laps_share_one_model_and_handoff_on_foot(self):
        """Verify the snapshots at the actual native command boundary."""
        args = patrol.parse_args(self.flags)
        self.output.mkdir()
        batch = patrol.batch_args(args, self.output, self.output/'a.json', None, 2)
        self.assertEqual(batch.route[0].name, 'mondstadt-tower-road.json')
        self.assertTrue(batch.gpu_adviser and batch.continuous)
        legs, sources = launcher.snapshot_routes(batch.route, self.output/'a.rdp',
                                                 launcher.helpers()[2], broker_leg_limit=14)
        config = dict(routes=legs, splitRoutes=sources, patrolLaps=2, continuous=True,
                      gpuAdviser=True, saveEncounterFrames=True, allowDialogue=True, allowFieldCombat=True)
        launcher.verify_split_routes(config)
        route = lambda i: launcher.read(legs[i]['path'])
        self.assertEqual(launcher.continuous_mode(config, 3, route(3)), 'world')
        self.assertEqual(launcher.continuous_mode(config, 4, route(4)), 'world')
        self.assertIsNone(launcher.continuous_mode(dict(config, allowDialogue=False), 4, route(4)))
        self.assertIsNone(launcher.continuous_mode(config, 4, dict(route(4), talkTo='Cyrus')))
        self.assertEqual(launcher.continuous_mode(config, 6, route(6)), 'world')
        self.assertEqual(launcher.continuous_mode(config, 13, route(13)), 'park')
        self.assertNotIn('teleportTo', route(7))
        with self.assertRaises(RuntimeError):
            launcher.verify_split_routes(dict(config, allowDialogue=False))

    def play(self, *options, park=False, cleanup_failed=False, interrupt_pairs=(), collect_modes=None,
             routes=None, first_game=None, hurt=False):
        """Give each invocation a new session and require the second one to pin the previous game."""
        expected_game = first_game

        rested = False

        def run(args, expected_owner, dependencies, **pins):
            nonlocal rested, expected_game
            if args.route[0].name == 'mondstadt-rest-at-starfell.json':
                self.assertTrue(hurt)
                self.assertFalse(rested)
                self.assertEqual(pins['expected_game'], expected_game)
                self.assertEqual(expected_owner, self.owner)
                self.assertTrue(args.continuous and args.gpu_adviser)
                directory = args.progress.with_suffix('.rdp')
                directory.mkdir(parents=True)
                launcher.save(directory/'worker-result.json', {})
                rested = True
                routes.append('starfell')
                return dict(exitCode=0)

            if collect_modes is not None:
                live = launcher.read(self.output/'status.json')
                collect_modes.append((live.get('bridgeReads'), args.overlap_bridge_reads,
                                      args.observe_forward_advice, args.measure_moving_frames))
            """Write results like the real RDP worker."""
            self.assertEqual(args.patrol_game, expected_game)
            if rested:
                self.assertEqual(launcher.read(args.route[0])['teleportTo'],'mondstadt-gate')
            self.assertEqual(expected_owner, self.owner)
            expected_game = dict(processId=200)
            directory = args.progress.with_suffix('.rdp')
            directory.mkdir(parents=True)
            session = directory.parent.name
            paths = getattr(args, 'patrol_paths', None) or [args.patrol_path] * args.patrol_laps
            state = dict(game=expected_game, session=session, status='arrived',
                         completedLaps=[dict(session=session, defeat=None, path=path,
                                             finalHealth=dict(max=4015,current=3537 if hurt and not rested else 4015))
                                        for path in paths],
                         ownerAfter=dict(scriptSession=session), pilotRetired=True,
                         leaseRemoved=True, groupRemoved=True,
                         cleanupErrors=['failed'] if cleanup_failed else [])
            if routes is not None:
                routes.append(paths[0])
            if calls.call_count-1 in interrupt_pairs:
                self.assertEqual(launcher.read(args.route[0])['teleportTo'], 'mondstadt-gate')
            if calls.call_count in interrupt_pairs:
                state.update(status='failed', completedLaps=state['completedLaps'][:-1])
                launcher.save(directory/'worker-result.json', state)
                return dict(exitCode=2)
            launcher.save(directory/'worker-result.json', state)
            if park:
                (self.output/'PARK').touch()
            return dict(exitCode=0)

        with (patch.object(launcher, 'helpers', return_value=(Mock(),None,None)),
              patch.object(launcher, 'select_owner', return_value=self.owner) as select,
              patch.object(patrol.shutil, 'disk_usage', return_value=SimpleNamespace(free=10*1024**3)),
              patch.object(patrol, 'check_desktop'),
              patch.object(patrol.patrol_report_archive,'retire',return_value=(0,[])),
              patch.object(launcher, 'run', side_effect=run) as calls):
            args = patrol.parse_args(self.flags+list(options))
            if first_game:
                code = patrol.play(args, expected_owner=self.owner, expected_game=first_game)
                self.assertEqual(select.call_args.args[-1], self.owner)
            else:
                code = patrol.play(args)
        return calls.call_count, code, launcher.read(self.output/'status.json')

    def test_rest_when_kaeya_returns_injured(self):
        """Count only the two walks. Start the second one from the statue."""
        routes = []
        with patch.object(patrol, 'confirmed_rest') as healed, patch.object(patrol,'stopped_cleanly',return_value=True):
            calls,code,status = self.play('--travel','hill','--rest-at-starfell','--walk-from-gate',
                                          '--laps','2',routes=routes,hurt=True)
        self.assertEqual(code, 0, status.get('error'))
        self.assertEqual((calls, status['verifiedLaps'], status['rests']), (3, 2, 1))
        self.assertEqual(routes, ['hill','starfell','hill'])
        healed.assert_called_once()

    def test_no_rest_at_full_health(self):
        """Go straight on to the next lap if Kaeya is healthy."""
        routes = []
        calls,code,status = self.play('--travel','hill','--rest-at-starfell','--laps','2',routes=routes)
        self.assertEqual(code, 0, status.get('error'))
        self.assertEqual((calls,routes),(2,['hill','hill']))

    def test_stay_at_the_statue_if_health_is_unverified(self):
        """Even a zero exit code can't replace the game's full-health reading."""
        routes = []
        with patch.object(patrol,'stopped_cleanly',return_value=True):
            calls,code,status = self.play('--travel','hill','--rest-at-starfell',
                                          '--laps','2',routes=routes,hurt=True)
        self.assertEqual((calls,code),(2,2))
        self.assertEqual(routes,['hill','starfell'])
        self.assertEqual(status['verifiedLaps'],1)
        self.assertNotIn('rests',status)

    def test_resume_walking_after_a_successful_detour(self):
        routes = []
        with patch.object(patrol, 'restart_path', return_value='windmill'):
            _, code, status = self.play(
                '--travel', 'bridge', '--retry-bridge', '--laps-per-load', '1', '--laps', '10',
                interrupt_pairs=[1, 3, 6, 12], routes=routes)
        self.assertEqual(code, 0, status)
        self.assertEqual(routes, ['bridge', 'windmill', 'bridge', 'windmill', 'windmill',
                                  'bridge', 'windmill', 'windmill', 'windmill', 'windmill',
                                  'bridge', 'bridge', 'windmill', 'bridge'])

    def test_keep_the_detour_by_default(self):
        routes = []
        with patch.object(patrol, 'restart_path', return_value='windmill'):
            _, code, status = self.play('--travel', 'bridge', '--laps-per-load', '1',
                                        '--laps', '3', interrupt_pairs=[1], routes=routes)
        self.assertEqual(code, 0, status)
        self.assertEqual(routes, ['bridge', 'windmill', 'windmill', 'windmill'])

    def test_no_new_preference_for_another_itinerary(self):
        with self.assertRaises(SystemExit):
            self.play('--travel', 'alternate', '--retry-bridge', '--laps', '1')

    def test_compare_bridge_reads_once_per_gpu_load(self):
        modes = []
        calls, code, status = self.play('--travel','waypoints','--laps','10','--compare-bridge-reads',
                                        collect_modes=modes)
        self.assertEqual(code, 0, status)
        self.assertEqual(calls, 5)
        self.assertEqual(status['verifiedLaps'], 10)
        after = ('afterStep', False, True, False)
        during = ('duringStep', True, True, False)
        self.assertEqual(modes, [after, during, during, after, after])

    def test_active_bridge_comparison_keeps_steering_in_all_four_batches(self):
        modes = []
        calls, code, status = self.play('--travel', 'bridge', '--walk-from-gate', '--laps-per-load', '3',
                                        '--laps', '12', '--compare-bridge-reads-with-steering',
                                        collect_modes=modes)
        self.assertEqual(code, 0, status)
        self.assertEqual(calls, 4)
        self.assertEqual(status['verifiedLaps'], 12)
        after = ('afterStep', False, False, False)
        during = ('duringStep', True, False, False)
        self.assertEqual(modes, [after, during, during, after])

    def test_timing_comparison_is_opt_in(self):
        modes = []
        calls, code, status = self.play('--travel','waypoints','--laps','4','--overlap-bridge-reads',
                                        collect_modes=modes)
        self.assertEqual(code, 0, status)
        self.assertEqual(calls, 2)
        self.assertEqual(modes, [(None, True, False, False)]*2)

    def test_a_partial_walk_can_continue_through_the_surveyed_counter(self):
        """Use the same three legs on a resumed trip, without a booked full lap."""
        routes = Path(__file__).with_name('routes')
        names = ['mondstadt-through-gate', 'mondstadt-to-guild', 'mondstadt-leave-city']
        sources = [routes / (name + '.json') for name in names]
        legs, _ = launcher.snapshot_routes(sources, self.output, launcher.helpers()[2])
        config = dict(continuous=True, allowDialogue=True, routes=legs)
        lead, visit, leave = (launcher.read(r['path']) for r in legs)
        mode = launcher.continuous_mode
        self.assertEqual(mode(config, 0, lead), 'world')
        self.assertEqual(mode(config, 1, visit), 'world')
        self.assertEqual(mode(config, 2, leave), 'park')
        self.assertEqual(mode(dict(config, routes=legs[:2]), 1, visit), 'park')
        self.assertIsNone(mode(dict(config, allowDialogue=False), 1, visit))
        self.assertIsNone(mode(dict(config, continuous=False), 1, visit))
        self.assertIsNone(mode(config, 1, dict(visit, resumeGuildLine='greeting')))
        self.assertIsNone(mode(config, 1, dict(visit, waypoints=lead['waypoints'])))
        # The same walking route in the wrong order no longer connects at the desk.
        self.assertEqual(mode(dict(config, routes=list(reversed(legs))), 1, visit), 'park')
        Path(legs[-1]['path']).write_text('{}', encoding='utf-8')
        with self.assertRaisesRegex(RuntimeError, 'snapshot changed'):
            mode(config, 1, visit)

    def test_hill_laps_keep_the_original_game(self):
        """Switch GPU sessions and script sessions while keeping the same game."""
        calls, code, state = self.play('--travel', 'hill', '--laps', '2', first_game=dict(processId=200))
        self.assertEqual((calls, code, state['verifiedLaps']), (2, 0, 2))

    def test_hill_laps_keep_the_whole_expedition(self):
        """Two planned circuits, with admission at the start of each."""
        self.output.mkdir()
        args = patrol.parse_args(self.flags + ['--travel', 'hill', '--laps', '2', '--laps-per-load', '2'])
        batch = patrol.next_batch(args, self.output, self.output/'trip.json', None, 0, False, 'hill')

        paths = launcher.PATHS
        config = dict(patrolPath='hill', patrolPaths=batch.patrol_paths, patrolLaps=batch.patrol_laps,
                      continuous=True, gpuAdviser=True, saveEncounterFrames=True,
                      allowDialogue=True, allowFieldCombat=True, brokerDeadline=3600)
        setup = 80 + launcher.GPU_SETUP_SECONDS + 17
        sizes = paths.lap_sizes(config)
        self.assertEqual(sizes, [20, 20])
        self.assertTrue(paths.fits_lap(paths.BROKER_SECONDS - setup, batch.deadline_ms, sizes[0]))

        saved, originals = launcher.snapshot_routes(batch.route, self.output/'hill.rdp', launcher.helpers()[2],
                                                    broker_leg_limit=sum(sizes), expansion_limit=sum(sizes))
        launcher.verify_split_routes(dict(config, routes=saved, splitRoutes=originals))
        routes = [launcher.read(entry['path']) for entry in saved]
        self.assertEqual([r.get('teleportTo') for r in routes], ['mondstadt-gate'] + [None]*39)

        names = [*paths.HILL_ROUTES[:3], 'mondstadt-guild-to-departure']
        directory = batch.route[1].parent
        expedition = [point for name in names for point in launcher.read(directory/(name+'.json'))['waypoints']]
        stops = paths.WALK_CHECKPOINTS['hill']
        for lap in (routes[:20], routes[20:]):
            self.assertEqual([p for leg in lap for p in leg['waypoints']], expedition)
            self.assertEqual([len(leg['waypoints']) for leg in lap], paths.lengths(config))
            self.assertEqual(lap[stops['hut']]['waypoints'][-1], launcher.ENCOUNTERS.HILL_CAMP)
            self.assertEqual(lap[stops['to_city']]['waypoints'][-1], paths.BRIDGE_MIDPOINT)
            self.assertEqual(lap[stops['guild']]['talkTo'], 'Katheryne')
            self.assertEqual(lap[stops['home']]['waypoints'][-1], paths.BRIDGE_MIDPOINT)

    def test_bridge_lap_snapshots_both_crossings_and_only_teleports_on_initial_arrival(self):
        """Check the routes expanded under the real broker limit against the verifier's layout."""
        self.output.mkdir()
        args = patrol.parse_args(self.flags + ['--travel','bridge'])
        batch = patrol.batch_args(args, self.output, self.output/'a.json', dict(processId=200), 1, travel=args.travel)
        legs, sources = launcher.snapshot_routes(batch.route, self.output/'a.rdp',
                                                 launcher.helpers()[2], broker_leg_limit=14)
        config = dict(routes=legs, splitRoutes=sources, patrolLaps=1, continuous=True, patrolPath='bridge',
                      gpuAdviser=True, saveEncounterFrames=True, allowDialogue=True, allowFieldCombat=True)
        launcher.verify_split_routes(config)
        plan = launcher.PATHS
        routes = [launcher.read(r['path']) for r in legs]
        self.assertEqual([len(r['waypoints']) for r in routes], plan.BRIDGE_LENGTHS)
        # The way back should turn between the same rocks. Check the distance from
        # each entire path segment to the spot at which the game entered a climb.
        road = routes[0]['waypoints'] + routes[1]['waypoints']
        self.assertEqual(road[-2::-1], routes[2]['waypoints'] + routes[3]['waypoints'][:-1])
        for left, right in zip(road, road[1:]):
            dx, dy = right['x']-left['x'], right['y']-left['y']
            x, y = -1174.62-left['x'], 2190.64-left['y']
            t = max(0, min(1, (x*dx+y*dy)/(dx*dx+dy*dy)))
            self.assertGreater((x-t*dx)**2 + (y-t*dy)**2, 5**2)

        self.assertFalse(any('teleportTo' in r for r in routes))
        self.assertEqual(routes[plan.GUILD_VISIT]['talkTo'], 'Katheryne')
        for i in (plan.OUTBOUND, plan.INBOUND):
            self.assertEqual(routes[i]['waypoints'][-1], plan.BRIDGE_MIDPOINT)
            self.assertEqual(launcher.continuous_mode(config,i,routes[i]), 'world')
        with self.assertRaises(RuntimeError):
            launcher.verify_split_routes(dict(config, patrolPath='waypoints'))

    def test_midspan_verification_follows_only_declared_stationary_rechecks(self):
        """A second image at midspan is still part of the crossing."""
        target = launcher.PATHS.BRIDGE_MIDPOINT
        proof = dict(session='test', waypoint=target, arrivalFrameId=171, confirmedFrameId=172)
        movement = dict(request=dict(mission='navigation'), receipt=dict(frameId=173,
            timestamp=100, status='completed', details=dict(result=dict(worldArrival=proof))))
        identity = dict(mission='observe',session='test',id='recheck')
        last = dict(request=dict(identity, expectedFrameId=173),
                    receipt=dict(identity,status='completed',frameId=174,timestamp=500,details=dict(inputEvents=[])),
                    observation=dict(frameId=174, map=target.copy(), hud=dict(captureStamp=dict(capturedAt=150))))
        leg = dict(session='test', worldArrival=dict(proof,terminalFrameId=174), records=[movement,last],
                   arrivalRefresh=dict(previousFrameId=173,frameId=174,frames=[174]))
        compared = []
        def confirm(clear=True):
            return launcher.final_arrival_record(leg,compared.append,lambda *a,**kw:clear,'test')
        self.assertIs(confirm(),movement)
        self.assertEqual(compared,[last])
        with self.assertRaises(RuntimeError):
            confirm(clear=False)
        for fields,key,wrong in [
                (last['receipt']['details'],'inputEvents',[dict(type='key')]),
                (last['request'],'expectedFrameId',172),
                (leg['worldArrival'],'terminalFrameId',173),
                (last['observation']['map'],'y',target['y']+3)]:
            original = fields[key]
            fields[key] = wrong
            with self.assertRaises(RuntimeError):
                confirm()
            fields[key] = original

    def test_repeats_and_parks(self):
        """Count actual certificates and keep an empty camp separate from a kill."""
        count, code, result = self.play('--laps','5')
        self.assertEqual((count,code,result['status'],result['verifiedLaps'],result['archerDefeats']),
                         (3,0,'parked',5,0))

    def test_operator_can_end_indefinite_run(self):
        """PARK leaves the last completed inventory pause intact."""
        count, code, result = self.play(park=True)
        self.assertEqual((count,code,result['status']), (1,0,'parked'))

    def test_a_recovery_lap_takes_kaeya_back_to_the_hill_route(self):
        routes = []
        with patch.object(patrol, 'restart_path', return_value='bridge'):
            count, code, status = self.play('--travel', 'hill', '--laps', '2', routes=routes, interrupt_pairs=[2])

        self.assertEqual(routes, ['hill', 'hill', 'bridge', 'hill'])
        self.assertEqual((count, code), (4, 0))
        self.assertEqual(status['verifiedLaps'], 2)
        self.assertEqual(status['recoveryLaps'], 1)
        self.assertEqual(status['currentStreak'], 1)

    def test_stops_if_the_hill_is_still_blocked_after_a_recovery_lap(self):
        routes = []
        with patch.object(patrol, 'restart_path', return_value='bridge'):
            _, code, status = self.play('--travel', 'hill', '--laps', '1', routes=routes, interrupt_pairs=[1, 3])

        self.assertEqual(routes, ['hill', 'bridge', 'hill'])
        self.assertEqual(status['status'], 'stopped')
        self.assertNotEqual(code, 0)
        self.assertEqual(status['verifiedLaps'], 0)
        self.assertEqual(status['recoveryLaps'], 1)

    def test_restart_pins_the_game_and_only_credits_new_complete_laps(self):
        """After a stop on lap two, earn lap two again without losing credit for lap one."""
        with patch.object(patrol, 'restart_path', return_value='repeat'):
            count, code, result = self.play('--laps', '2', '--walk-from-gate', interrupt_pairs=[1])
        self.assertEqual((count, code, result['verifiedLaps'], result['currentStreak']), (2, 0, 2, 1))
        self.assertEqual(result['recoveries'], 1)

    def test_accept_another_detour_only_after_a_full_lap(self):
        with patch.object(patrol,'restart_path',side_effect=['bridge','windmill']):
            jobs, code, status = self.play('--laps', '3', '--travel', 'bridge-and-windmill',
                                           '--laps-per-load','2',interrupt_pairs=[1,2])
        self.assertEqual((jobs, code, status['verifiedLaps']), (3, 0, 3))
        self.assertEqual((status['recoveries'], status['currentStreak']), (2, 1))
        self.assertEqual(status['travel'], 'windmill')

    def test_repeat_failure_requires_inspection(self):
        """At most one fresh attempt is authorized per failure."""
        with patch.object(patrol, 'restart_path', return_value='repeat'):
            count, code, result = self.play('--laps', '2', interrupt_pairs=[1,2])
        self.assertEqual((count, code, result['verifiedLaps'], result['recoveries']), (2, 2, 1, 1))

    def test_stairs_and_bridge_share_one_gpu_job(self):
        """Start a stair lap, walk the bridge on the next lap and repeat the stairs."""
        self.assertEqual(self.run_warm(itinerary='bridge-and-stairs',expected_legs=30),
                         ['stairs','bridge','stairs'])

    def test_validate_the_last_windmill_waypoint_before_launch(self):
        """A stale count used to cost a whole lap. Detect it before sending a job."""
        from test_run_rdp_route import Fixture
        rig = self.root/'siren'
        rig.mkdir()
        machine = Fixture(rig, count=0)
        self.output.mkdir()
        node = self.root/'node.exe'
        node.touch()
        args = patrol.parse_args(self.flags + ['--travel','bridge-and-windmill','--node',str(node)])
        batch = patrol.batch_args(args, self.output, self.output/'a.json', dict(processId=200), 1, travel='windmill')
        dependencies = launcher.helpers()
        broker = dependencies[0]
        discovery = dict(instances=list(machine.owner.values()), unavailable=[])
        counts = launcher.PATHS.LAP_LENGTHS['windmill'].copy()
        counts[-3] = 0

        with (patch.dict(launcher.PATHS.LAP_LENGTHS, windmill=counts),
              patch.object(broker, 'discover', return_value=discovery),
              patch.object(broker, 'run_command') as send):
            with self.assertRaisesRegex(RuntimeError, r'Patrol leg \d+ has [1-4] waypoints, expected 0'):
                launcher.run(batch, dependencies=dependencies)
            send.assert_not_called()

    def test_underpass_alternates_with_bridge(self):
        """Include the counter visit in the walk from beneath the windmill."""
        self.assertEqual(self.run_warm(itinerary='bridge-and-windmill',expected_legs=34),
                         ['windmill','bridge','windmill'])

    def test_never_restarts_uncertain_owner(self):
        """An unacknowledged cleanup must leave the next route unsent."""
        count, code, result = self.play(cleanup_failed=True)
        self.assertEqual((count,code,result['status']), (1,2,'stopped'))

    def test_only_a_verified_idle_camera_stop_at_inventory_is_restartable(self):
        """Check the same on-disk request and observation used by the native controller."""
        pilot = self.root/'app/User/JsScript/ActOnePilot'
        self.output.mkdir()
        progress = self.output/'leg.json'
        uid, s = '314159265', 'current-session'
        req = dict(session=s, id='request', mission='navigation', expectedFrameId=135,
                   objective='Explore for Adventure Rank', expectedUid=uid)
        pause = dict(session=s, kind='inventory', verified=True, sourceFrameId=154, pauseFrameId=156)
        result = dict(status='stopped', reason='Camera did not converge', pauseVerified=True, pauseProof=pause)
        receipt = dict(session=s, id='request', mission='navigation', frameId=156,
                       status='failed', details=dict(result=result))
        image = dict(session=s, frameId=156, map=None, hud=dict(world=False),
                     ocr=[dict(text=uid, x=1730, y=1050)])
        record = dict(request=req, receipt=receipt, observation=image)
        leg = dict(session=s, expectedUid=uid, pending=None, status='stopped', records=[record])
        owner = dict(scriptState='idle',pilotState='idle',scriptSession=s,processId=7,windowsSessionId=2,
                     serviceOwnsPilot=False,taskRunning=False,agentStreamState='idle',automationState='game_ready')
        worker = dict(session=s, ownerAfter=owner, legs=[dict(progress=str(progress))], groupReused=True,
                      status='failed', gpuAdviser=dict(status='verified'), pilotRetired=True, leaseRemoved=True, cleanupErrors=[])
        cli = launcher.helpers()[2]

        def fixture():
            """Republish the changed state in both the leg and native slot."""
            launcher.save(progress, leg)
            for name, row in record.items():
                launcher.save(pilot/(name+'.json'), row)
            return patrol.restart_path(cli, self.output, pilot, uid, worker)

        self.assertTrue(fixture())
        ack = dict(owner,serviceOwnsPilot=True,taskRunning=True)
        canceled = dict(scriptState='faulted',pilotState='faulted',scriptError='A task was canceled.')
        with patch.dict(owner,canceled):
            self.assertFalse(fixture())
            with patch.dict(worker,stopAcknowledgement=ack):
                self.assertTrue(fixture())
                for change in (dict(processId=8),dict(scriptSession='old'),dict(serviceOwnsPilot=None)):
                    with patch.dict(ack,change):
                        self.assertFalse(fixture())
                with patch.dict(owner,scriptError='Capture failed'):
                    self.assertFalse(fixture())
        for target, key, value in [(owner,'scriptState','active'), (worker,'leaseRemoved',False), (leg,'pending',req),
                                   (req,'mission','dialogue'), (receipt,'frameId',155), (pause,'session','old'),
                                   (image,'ocr',[]), (result,'reason','Unverified arrival'), (worker,'cleanupErrors',['?'])]:
            with self.subTest(key=key), patch.dict(target, {key:value}):
                self.assertFalse(fixture())
        self.assertTrue(fixture())
        launcher.save(pilot/'receipt.json', dict(receipt, id='later'))
        self.assertFalse(patrol.restart_path(cli, self.output, pilot, uid, worker))

    def check_refreshed_pause(self, leg, make_row, resume):
        """Verify a saved recheck through the actual patrol restart reader."""
        from copy import deepcopy
        case = deepcopy(leg)
        check = case['exitProtection']
        check.update(startedAt=1000, maximumMilliseconds=8000, finishedAt=3520,
                     pauseTerminalFrameId=115, terminalFrameId=116, recheckedAt=3417)
        paused = case['records'][-1]
        read = make_row('observe', 115, 116, 'completed', {}, createdAt=2900)
        case['records'].append(read)
        check['requestIds'].append(read['request']['id'])
        for row, at in [(paused, 1420), (read, 2950)]:
            image = row['observation']
            stamp = dict(session=case['session'], frameId=image['frameId'],
                         source='game-capture-start', capturedAt=at)
            image['hud'].update(captureStamp=stamp, inventoryCheck=dict(stamp, version=1, canClose=True))
            image['timestamp'] = at + 399
            row['receipt']['timestamp'] = at + 419
        self.assertEqual(resume(case), 'bridge')
        for document, change in [
                (check, dict(terminalFrameId=115)), (check, dict(recheckedAt=3951, finishedAt=4100)),
                (paused['receipt'], dict(timestamp=2500)),
                (paused['observation']['hud']['inventoryCheck'], dict(canClose=False)),
                (read['request'], dict(mission='questStep')),
                (read['request'], dict(createdAt=3000)), (read['observation'], dict(ocr=[]))]:
            with self.subTest(change=change), patch.dict(document, change):
                self.assertIsNone(resume(case))

    def test_obstructed_city_leg_can_start_a_new_bridge_lap_from_inventory(self):
        """After the route stops, the last native command must also confirm the inventory pause."""
        pilot = self.root/'app/User/JsScript/ActOnePilot'
        self.output.mkdir()
        progress = self.output/'leg.json'
        session, cli = 'city', launcher.helpers()[2]
        owner = dict(scriptState='idle', pilotState='idle', scriptSession=session,
                     serviceOwnsPilot=False, taskRunning=False)
        worker = dict(session=session, ownerAfter=owner, legs=[dict(progress=str(progress))],
                      status='failed', gpuAdviser=dict(status='verified'), pilotRetired=True,
                      leaseRemoved=True, cleanupErrors=[], groupRemoved=True)
        target = dict(map='Teyvat', x=-882.15, y=2262.4)

        def row(mission, start, end, status, result=None, **kwargs):
            join = dict(mission=mission, session=session, id=f'r-{start}')
            return dict(request=dict(join, expectedFrameId=start, **kwargs),
                        receipt=dict(join, status=status, frameId=end, details=dict(result=result)),
                        observation=dict(session=session, frameId=end, map=None, hud=dict(world=False),
                                         ocr=[dict(text=self.uid, x=1730, y=1050)]))

        paused = dict(status='stopped', pauseVerified=True, reason='Travel view obscured before first step',
                      pauseProof=dict(session=session, verified=True, kind='inventory', sourceFrameId=99, pauseFrameId=105))
        nav = row('navigation', 98, 105, 'failed', paused, requireMeasuredGround=True,
                  expectedUid=self.uid, objective='Explore for Adventure Rank', waypoints=[target])
        close = row('questStep', 105, 109, 'completed', step='worldInventoryClose')
        observed = row('observe', 109, 111, 'completed')
        stamp = dict(session=session, frameId=111, capturedAt=300)
        scan = dict(stamp, kind='normal-ground-enemy-observation-v1', version=1, state='ambiguous',
                    reason='unanchored_bar_shaped_components', candidateCount=1, acceptedCount=0)
        field = observed['observation']
        field.update(timestamp=620, map=dict(map='Teyvat', x=-872.7, y=2275.2, cameraAngle=54))
        flicker = dict(x=1382, y=99, width=3, height=4, rectangularity=.08)
        field['hud'] = dict(world=True, groundControls=True, health=dict(current=3959,max=4015),
                            captureStamp=dict(stamp, source='game-capture-start'), enemyBarObservation=scan,
                            objectives=[], enemyBars=[], enemyBarDiagnostic=dict(fieldCandidates=[flicker]))
        result = dict(step='worldInventory', pausedInventory=True, frameId=114)
        parked = row('questStep', 111, 115, 'completed', result, step='worldInventory')
        reason = 'Maximum route segments reached; retained progress requires inspection.'
        proof = dict(kind='route-failure-inventory-protection-v1', originalRecordCount=2,
                     status='protected', protectionVerified=True, originalStatus='stopped',
                     originalReason=reason, sourceFrameId=111, terminalFrameId=115, requestIds=['r-109','r-111'])
        leg = dict(session=session, expectedUid=self.uid, pending=None, status='stopped', reason=reason,
                   exitProtection=proof, route=dict(objective='Explore for Adventure Rank',teleportTo='mondstadt-city', waypoints=[target]),
                   records=[nav, close, observed, parked], navigationRequests=1)

        def reload(selected=None):
            case = leg if selected is None else selected
            launcher.save(progress, case)
            for name, document in case['records'][-1].items():
                launcher.save(pilot/(name+'.json'), document)
            return patrol.restart_path(cli, self.output, pilot, self.uid, worker)

        self.check_refreshed_pause(leg, row, reload)

        # A street-level leg that has no teleport or accepted walk.
        # A no-input camera refusal is also eligible for a different route.
        original = leg
        cause = 'Mission did not complete; original result retained without retry.'
        refused = row('questStep', 100, 109,'failed',step='explorationWaypointRelook',
                      expectedUid=self.uid, objective=leg['route']['objective'],waypoints=[target])
        details = refused['receipt']['details']
        details.update(inputEvents=[dict(type='controllerRevision')],
                       reason='Exploration waypoint relook requires a stationary pair')
        plan = dict(leg['route'],teleportTo=None,startNear=dict(x=-875,y=2276))
        leg = dict(original, route=plan, navigationRequests=0, records=[refused,observed,parked],
                   reason=cause, exitProtection=dict(proof,originalReason=cause,originalRecordCount=1))
        with patch.dict(worker,currentTravel='bridge'):
            self.assertEqual(reload(),'windmill')
            with patch.dict(details,inputEvents=details['inputEvents']+[dict(type='rotate')]):
                self.assertIsNone(reload())
            with patch.dict(plan,talkTo='Katheryne'):
                self.assertIsNone(reload())
        leg = original

        self.assertEqual(reload(), 'bridge')
        for obj, change in [
                (flicker, dict(width=54,rectangularity=.91)), (field['map'], dict(y=2293)),
                (scan, dict(capturedAt=200)), (field['hud'], dict(hostileDirectionArrow=dict(side='left'))),
                (proof, dict(requestIds=['old'])), (field['hud']['health'], dict(current=129)),
                (leg, dict(pending=nav['request'])), (owner, dict(serviceOwnsPilot=True)),
                (paused, dict(reason='Enemy observed during exploration')),
                (result, dict(pausedInventory=False)), (close['request'], dict(step='talk'))]:
            with self.subTest(change=change), patch.dict(obj,change):
                self.assertIsNone(reload())

    def test_after_a_closed_street_the_next_batch_walks_both_ways(self):
        with patch.object(patrol, 'restart_path', return_value='bridge'):
            count, code, status = self.play('--travel', 'alternate', '--laps', '2',
                                            '--laps-per-load', '3', interrupt_pairs=[1])
        self.assertEqual((count, code, status['travel'], status['currentStreak']), (2,0,'bridge',1))
        self.assertEqual(status['lastInterruptedLap']['recoveryPath'], 'bridge')

    def test_image_age_is_independent_of_the_supervisor_heartbeat(self):
        """Exclude an observation if either it or its capture stamp names a different session."""
        pilot = self.root/'app/User/JsScript/ActOnePilot'
        image = dict(session='one',frameId=5,hud=dict(captureStamp=dict(session='one',frameId=5,capturedAt=8000)))
        launcher.save(pilot/'observation.json', image)
        with patch.object(patrol.time, 'time', return_value=10):
            self.assertEqual(patrol.gameplay(pilot, self.output, dict(session='one'))['gameImageAgeMs'], 2000)
            self.assertEqual(patrol.gameplay(pilot, self.output, dict(session='another')), {})

    def test_cleanup_is_not_reported_as_the_cause_of_a_stop(self):
        """Show the leg, failed step and reason even after two successful cleanup requests."""
        cause = 'Exploration waypoint relook requires a stationary pair'
        leg = dict(reason='Mission did not complete', status='stopped', records=[
            dict(request=dict(step='explorationWaypointRelook'),
                 receipt=dict(status='failed',details=dict(reason=cause))),
            dict(request=dict(mission='observe'),receipt=dict(status='completed')),
            dict(request=dict(step='worldInventory'),receipt=dict(status='completed'))
        ], exitProtection=dict(originalRecordCount=1))
        self.output.mkdir()
        progress = self.output/'progress.json'
        state = dict(status='failed',legs=[dict(progress=str(progress),route=dict(original='street.json'))])
        launcher.save(self.output/'worker-result.json',state)
        launcher.save(progress,leg)
        detail = patrol.leg_progress(self.output)
        self.assertEqual(detail['lastAction'],'worldInventory')
        self.assertEqual(patrol.stop_reason(detail,'Unknown'),f'street / explorationWaypointRelook / {cause}')

    def test_explain_which_desktop_check_stopped_the_patrol(self):
        root = dict(processId=10, windowsSessionId=1, instanceNonce='before')
        owner = dict(root=root, child=dict(windowsSessionId=2))
        base = dict(root, childConnectedState=1, childSessionId=2, childWindowMinimized=True)
        unknown = dict(childConnectedState=0, childSessionId=None, childWindowMinimized=False,
                       automationState='unresponsive')
        for cause, detail in (
            (dict(instanceNonce='after'), 'original BetterGI host'),
            (dict(unknown, uiStatus='timeout'), 'timed out'),
            (unknown, 'could not read RDP status'),
            (dict(childConnectedState=0), 'connected desktop'),
            (dict(childSessionId=3), 'session does not match'),
        ):
            with self.subTest(detail=detail):
                server = Mock()
                server.exchange.return_value = {**base, **cause}
                with self.assertRaisesRegex(RuntimeError, detail):
                    patrol.check_desktop(server, owner, False)
                server.mutate.assert_not_called()

    def test_minimize_rdp_without_relocking_the_console(self):
        """A user can keep working at the console while the patrol runs in the background."""
        server = Mock()
        root = dict(processId=10, windowsSessionId=1, instanceNonce='current')
        owner = dict(root=root, child=dict(windowsSessionId=2))
        visible = dict(root, childConnectedState=1, childSessionId=2, childWindowMinimized=False)
        minimized = dict(visible, childWindowMinimized=True)
        server.exchange.side_effect = [visible, minimized]
        server.wait_status.return_value = minimized
        with patch.object(patrol.patrol_console, 'verify') as console:
            patrol.check_desktop(server, owner, False)
            patrol.check_desktop(server, owner, False)
            console.assert_not_called()
        server.mutate.assert_called_once_with('minimizeChildSession', visible)

    def test_replaced_window_is_never_minimized(self):
        """A stale parent handle must not address another window."""
        server = Mock()
        root = dict(processId=10,windowsSessionId=1,instanceNonce='original')
        owner = dict(root=root,child=dict(windowsSessionId=2))
        server.exchange.return_value = dict(root,childConnectedState=1,childSessionId=2,
                                            childWindowMinimized=False,instanceNonce='different')
        with patch.object(patrol.patrol_console,'verify'), self.assertRaises(RuntimeError):
            patrol.check_desktop(server,owner,True)
        server.mutate.assert_not_called()
