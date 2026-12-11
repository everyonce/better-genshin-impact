# Run routes in BetterGI RDP

Connect and minimize the BetterGI RDP window, with Genshin running inside it. From the repository root, run the following command with your game UID and a route that starts near your current position. This example starts at the rock on the Mondstadt inland scouting route.

```powershell
python -B tools/quest-pilot/run-rdp-route.py `
  --route tools/quest-pilot/routes/mondstadt-scout-inland-detour.json `
  --progress artifacts/route-run-01.json `
  --expected-uid YOUR_GAME_UID `
  --allow-field-combat
```

Add `--gpu-adviser` to run the locally installed Open P2P 150M model on the RDP GPU. The launcher warms the model once and keeps it resident across all legs. BetterGI supplies current 192×192 RGB game frames over a read-only pipe. A fresh forward suggestion can adjust the duration of a walk after BetterGI has verified the current game, ground and waypoint. BetterGI handles turns, obstacles, combat and dialogue. The local runtime uses `artifacts/agent/envs/gamescaling/Scripts/python.exe`, the cached checkpoint and the precomputed navigation instruction. To compare instructions, add `--gpu-goal-embedding FILE`. The default remains `ground-street-walk.json`. A custom run snapshots the local embedding and records its source path, SHA-256 and instruction in the GPU result.

Use `--continuous` for consecutive ground-exploration legs. BetterGI verifies the end of an intermediate leg in the game world, then measures the scene again before starting the next leg. The final leg parks normally. Teleports, conversations and encounters use their own transitions.

Each GPU run writes inference and capture-to-publication timings to `gpu-adviser/terminal.json` in the run’s `.rdp` directory. Its accepted-frame count measures images processed. To see which predictions affected gameplay, open the navigation receipt in the leg’s `progress.json` and find a `key` event with `key: "VK_W"` and a `gpuSteering` record.

Open P2P predicts a forward action in 50 ms increments. For a prediction accepted **before key-down**, match `gpuSteeringDecision` to the following W in the same receipt and public `frameId`. Subtract the prediction’s `capturedAtUnixMs` from `gpuSteering.keyDownAtUnixMs` to measure capture through software key-down. For a prediction accepted **during the hold**, W is already down. Find its `sourceEpoch` and `pipeFrameId` in `gpuSteering.pulses`. Each pulse records capture, publication and decision times and its applied `horizonUnixMs`. A later pure-forward prediction can renew the hold up to `nativeDeadlineUnixMs`. If the last pulse expires, BetterGI releases W and observes the game again. With no selected pulse, native timing governs the hold.

Compare `appliedDeadlineUnixMs` with `nativeDeadlineUnixMs` for the commanded change, and `actualHoldMs` for the measured duration. For `reason: "model_pulse_expired"`, subtract the last pulse’s `capturedAtUnixMs` from `keyUpAtUnixMs` for capture through software release. `withheldPolls` counts mailbox checks by reason. Use the next measured position or waypoint receipt to verify game progress.

An optional `teleportTo` field in a route JSON selects `temple-of-the-lion`, `mondstadt-gate`, `mondstadt-city`, or `starfell-lake`. BetterGI opens the map when needed and verifies arrival before walking the waypoints. Travel uses the same route deadline. Each controller leg defaults to 90 seconds. Set `--deadline-ms 150000` for a 150-second leg, up to 300 seconds. The controller shares this time across teleport, combat, and navigation. Each native request keeps its own limit, and the combined plan must fit the one-hour RDP job including setup and cleanup. A route with `startNear` checks its starting position after teleporting.

The launcher discovers the connected child and verifies the running game against BetterGI’s configured executable, Windows session, window, and process start time. Use `--process-id PID` to select a child when several are connected. It uses Node from the console PATH. Use `--node PATH` to select an installed `node.exe`.

- Repeat `--route PATH` for a sequence. Free exploration routes split automatically into ordered legs of up to four waypoints. Set `waypointsPerLeg` to an integer from 1 to 4 to reserve more time for an encounter. The combined plan can have up to 20 legs on one pilot. Each leg starts after the previous one verifies arrival and has its own route deadline. A split route teleports and checks its starting position once, and talks to its NPC after the final waypoint. A verified inventory handoff lets the next route skip an extra menu transition.
- Use `--allow-field-combat` to engage measured enemies during exploration. Use `--allow-dialogue` for routes that support dialogue and `--continue-objective TEXT` for each subsequent quest objective you want to follow.
- Use `--stop-file PATH` to choose a stop signal. Creating that file during the run requests a stop. Choose a fresh progress filename for each run.

For a single leg, `--progress` contains its native requests and results. For two or more legs, it contains the chain summary, and the adjacent `.rdp` directory contains the individual progress files. Exit code 0 means every route verified arrival and the pilot retired. For an interrupted run, the worker result identifies the last leg and records whether the pilot retired.

For a city-to-NPC example, use `tools/quest-pilot/routes/mondstadt-city-to-cyrus.json`. The road and stair waypoints come from recorded gameplay. Two short connections are inferred, including the final approach from the stair corridor to Cyrus. A split route's evidence directory retains its original bytes as `source-NNN.json`, its SHA-256 in `launch.json`, and a numbered snapshot for each leg.

Other Python callers can retain the exact root and child identities between operations.

```python
args = launcher.parse_args([
    '--route', str(route), '--progress', str(progress), '--expected-uid', uid,
])
result = launcher.run(args, expected_owner={'root': original_root, 'child': original_child})
```

Run `python -B tools/quest-pilot/test_run_rdp_route.py -v` for the launcher regression tests.

To talk to an NPC at the final waypoint, add `"talkTo": "Amber"` (or the NPC's exact English name) to an exploration or quest route. For quest routes, the controller checks the visible objective and prepares the starting screen required by the installed navigation routine. This authorizes that named arrival, while `--allow-dialogue` separately enables dialogue encountered on the way. Place the last waypoint within interaction range. Named routes walk the final approach to within 0.75 map units (or a tighter existing radius) and stop sooner when the named F prompt is already selected on clear ground. BetterGI matches the selected F prompt, confirms the speaker after opening the conversation, advances spoken lines, selects at most one clearly labeled farewell, and verifies a return to the world before parking in inventory. A menu without a unique farewell stops with the greeting and menu frame IDs in the receipt. A missed prompt or a tutorial handoff leaves the waypoint cursor available for inspection. The recorded conversation establishes that the NPC spoke, while quest completion still needs separate objective or reward evidence.

To close an already-open named dialogue menu, set `"resumeNamedDialogue": true` on a single-waypoint exploration route with `talkTo`. Use the NPC's final waypoint and optionally center `startNear` on that point. The controller verifies the visible speaker and farewell, exits the menu, then checks the returned world position within your radius (two units by default) and parks in inventory. A missing menu stops the run before interaction.

The included `routes/mondstadt-city-to-katheryne.json` follows BetterGI's packaged city path to the guild counter. Run it with `--deadline-ms 150000 --save-encounter-frames` to allow time for travel and retain the greeting and farewell captures.

To run the four-leg Mondstadt circuit, enter your game UID when prompted. The route teleports to the city waypoint, walks past the fountain, speaks to Katheryne, and returns to the guild street.

```powershell
python -B tools/quest-pilot/run-rdp-route.py `
  --route tools/quest-pilot/routes/mondstadt-waypoint-to-fountain.json `
  --route tools/quest-pilot/routes/mondstadt-fountain-to-guild-street.json `
  --route tools/quest-pilot/routes/mondstadt-guild-street-to-katheryne.json `
  --route tools/quest-pilot/routes/mondstadt-katheryne-to-guild-street.json `
  --gpu-adviser --continuous --allow-dialogue --deadline-ms 180000 `
  --progress "artifacts/mondstadt-guild-$(Get-Date -Format yyyyMMdd-HHmmss).json" --expected-uid (Read-Host "Genshin UID")
```

For model comparisons, pass `--save-encounter-frames` to the public launcher. During each leg, the worker watches that leg's progress for settled combat and named NPC requests. It retains original PNG/JSON pairs for combat before and after frames, verified Character EXP rewards, and named NPC selection, greeting and return to the world. The default limit is 16 unique frames and 32 MiB of paired files across the whole launch. The capture uses disk files only.

Open `encounter-evidence.json` beside `worker-result.json` to find frame paths, roles, session and frame IDs, request IDs, and SHA-256 digests of both files and their immutable native receipt. A sample can support several roles. The worker verifies the receipt, capture stamp, screenshot path and PNG integrity before publishing each pair. Expired, mismatched and over-budget frames are listed under `issues` (up to 16 diagnostic entries). The canonical progress and exit code continue to describe the gameplay result, including failed legs. Run `python -B tools/quest-pilot/test_encounter_evidence.py -v` for the capture regressions.

If a retired run stopped immediately after a verified defeat, use `--resume-after-defeat PATH_TO_RUN.rdp` in place of the route arguments and choose a new `--progress` path. The launcher checks the native receipt, experience award, clear field, original game lifetime, and remaining waypoints. It starts from the measured post-fight position and preserves the original run's evidence.

## Test the full gate round trip

Use the existing minimized BetterGI RDP session with Genshin in the foreground there. The English party calibration expects Amber in slot 2 and Kaeya in slot 3. This preset enables the GPU navigation adviser, continuous travel and the encounter archive. It allows 270 seconds per leg by default. Both gameplay permissions are explicit.

```powershell
python -B tools/quest-pilot/run-rdp-route.py --watchtower-roundtrip `
  --allow-field-combat --allow-dialogue --expected-uid (Read-Host "Genshin UID") `
  --progress "artifacts/gate-$(Get-Date -Format yyyyMMdd-HHmmss).json"
```

The seven legs start at the gate, follow the tower road, teleport to the city, pass the fountain, visit Katheryne, walk back to the guild street and teleport to the gate. The pilot uses verified inventory pauses for combat and map transitions. A kill with newly observed Character EXP can earn one extra navigation request for that interruption, up to two per leg.

Exit code 0 requires all ten checkpoints, an aimed tower defeat with new EXP and clear ground, a named conversation and a measured gate return in one pilot session. The worker writes the supporting frame numbers to `gateCircuit` in `worker-result.json`. If the camp was empty, the pilot can finish the journey but the test exits with code 2 and records `canonicalStatus` as `arrived`. It never borrows a prior kill. Allow the archer to respawn before repeating the test. The full preset retains up to 32 encounter frames and 64 MiB across all legs. Recordings include your in-game account ID.

## Test the Mondstadt watchtower

The gate road splits after the third waypoint. This gives the encounter and the two remaining checkpoints their own time and navigation budget. If Kaeya clears enemies on the ground, two matching warnings in the firing lane can turn the camera back toward the tower. BetterGI needs a visible, centered target in a fresh sight frame before releasing a charged arrow. It restores Kaeya and checks for clear ground before walking again. With the archer present, BetterGI selects Amber, enters bow aim, corrects both screen axes and checks the live target and experience award. A previously cleared camp follows the same route without an attack. The encounter archive includes the bow-sight and arrow-release frames when a shot occurs.

```powershell
python -B tools/quest-pilot/run-rdp-route.py --route tools/quest-pilot/routes/mondstadt-gate-watchtower.json --progress artifacts/tower-run-01.json --expected-uid YOUR_GAME_UID --allow-field-combat --gpu-adviser --continuous --save-encounter-frames --deadline-ms 270000 --max-segments 3
```

## Update idle pilot scripts

After a public route has retired, replace named scripts in its existing RDP child. Pass the completed run’s `.rdp` directory, the Git commit matching the installed files, the desired commit and the top-level JavaScript filenames, for example:

```powershell
python -B tools/quest-pilot/update-idle-pilot.py --completed-run artifacts/route-run-01.rdp --from-ref 2958bbb3 --to-ref d4987de2 bgi.js
```

To add a module and update its callers together, list every changed script, for example `gate-tower-combat.js bgi.js`. Each new name must be absent from the old commit and the installed pilot directory and present as a regular file in the new commit. The updater installs new modules in the order listed before replacing existing callers. List dependencies first among new modules.

The next pilot launch loads the new scripts. The command prints its evidence directory under `artifacts/pilot-updates`. It stores the original bytes and SHA-256 hashes for replacements, and records the absent originals and new hashes for additions. A partial update rolls back in reverse order while the same owner is idle. The updater removes an added script only if its file identity and contents still match the installation. A `recovery_required` receipt lists any files restored before ownership or file verification failed. The remaining leases keep public routes from starting with a partial installation.
