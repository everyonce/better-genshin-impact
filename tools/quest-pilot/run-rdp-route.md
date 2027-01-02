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

To run a new checkout with an existing GPU installation, pass
`--gpu-runtime D:\work\genshin-auto\artifacts\agent` to either the route or
patrol launcher. The new checkout supplies the controller and model adapter.
The selected directory supplies Python, weights, model source and cache.
The launcher checks for the Python executable, checkpoint and model source
before dispatching a route to RDP. If one is missing it names the file.
Its saved walking instruction is copied and verified with the launch.
The route launcher’s `--gpu-goal-embedding` takes precedence if supplied.
Without `--gpu-runtime`, the usual local paths are unchanged.

Use `--continuous` for consecutive ground-exploration legs. BetterGI verifies the end of an intermediate leg in the game world, then measures the scene again before starting the next leg. The final leg parks normally. Teleports, conversations and encounters use their own transitions.

Each GPU run writes inference and capture-to-publication timings to `gpu-adviser/terminal.json` in the run’s `.rdp` directory. Its accepted-frame count measures images processed. To see which predictions affected gameplay, open the navigation receipt in the leg’s `progress.json` and find a `key` event with `key: "VK_W"` and a `gpuSteering` record.

Open P2P predicts a forward action in 50 ms increments. For a prediction accepted **before key-down**, match `gpuSteeringDecision` to the following W in the same receipt and public `frameId`. Subtract the prediction’s `capturedAtUnixMs` from `gpuSteering.keyDownAtUnixMs` to measure capture through software key-down. For a prediction accepted **during the hold**, W is already down. Find its `sourceEpoch` and `pipeFrameId` in `gpuSteering.pulses`. Each pulse records capture, publication and decision times and its applied `horizonUnixMs`. A later pure-forward prediction can renew the hold up to `nativeDeadlineUnixMs`. If the last pulse expires, BetterGI releases W and observes the game again. With no selected pulse, native timing governs the hold.

Compare `appliedDeadlineUnixMs` with `nativeDeadlineUnixMs` for the commanded change, and `actualHoldMs` for the measured duration. For `reason: "model_pulse_expired"`, subtract the last pulse’s `capturedAtUnixMs` from `keyUpAtUnixMs` for capture through software release. `withheldPolls` counts mailbox checks by reason. Use the next measured position or waypoint receipt to verify game progress.

To investigate pauses between forward steps, add one of these options to either GPU launcher.

- `--measure-moving-frames` records an image during a long step. Compare `gpuSteering.movingFrame.capturedAt` with `keyUpAtUnixMs` to see how long movement continued after the game rendered that image. The model can renew the step after sampling. If the image was ready to inspect after release, `readAt` tells you when its HUD was read.
- `--measure-release-frames` measures how soon after release the minimap settles. Compare `gpuSteering.releaseFrame.position` with the next ordinary observation. The game must have rendered the sample at least 40 ms after release. BetterGI takes it during the usual 150 ms wait. A missing position means no usable sample.

Both experiments leave steering to the ordinary observations. Each pilot reads diagnostic positions separately from its navigation history. Use a current native build and leave both options off for a normal patrol.

To **use** an early observation on straight roads, pass `--read-after-release` instead. This is off by default. After releasing W, BetterGI looks for a render at least 60 ms newer than that release. If the minimap already shows a need to turn, BetterGI selects a settled image before starting OCR. Otherwise it runs its ordinary HUD, enemy, health, position and heading checks on the same image. If a step fails to advance along the expected heading, BetterGI gets a settled image before choosing its next input. It keeps the full settling time for NPC and fight requests and near waypoints.

To audit an early step, find `timings.afterRelease` in its observation. The previous W event’s `gpuSteering.afterRelease` identifies both the observation and any settled recheck. A `stationary` fallback means no early image was used. When diagnosing a long pause, `timings.screenshotMs` separates PNG encoding, evidence rotation and disk access from game recognition.

For a comparison under changing GPU load, use `--compare-step-timing`. Each eligible step has an equal chance of using either timing. `gpuSteering.afterRelease.assigned` records which. Count fallbacks and settled rechecks as part of the cost of the timing originally assigned.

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

If a run stopped before Katheryne displayed her choices, use `"resumeGuildLine": "greeting"` on a single-waypoint visit to her desk. Omit `resumeNamedDialogue` for this scene. Two fresh images must show Katheryne's title, “Ad astra abyssosque!” and “Welcome to the Adventurers' Guild.” BetterGI verifies the Goodbye choice and measures the return to the desk before crediting the visit.

If Goodbye was already selected and she is saying “Farewell, Adventurer,” use `"resumeGuildLine": "farewell"`. This mode verifies the full closing line twice and presses Space once. It records the spoken farewell separately from any menu choice.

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

## Repeat the patrol unattended

Open the game world or inventory in the 1920 × 1080 English client inside BetterGI RDP. From the repository root, start the patrol with this command. This example alternates two routes and keeps playing until you stop it or the game enters a scene BetterGI cannot verify. Add `--laps 3` for a finite test.

```powershell
python -B tools/quest-pilot/run-rdp-patrol.py --allow-field-combat --allow-dialogue `
  --expected-uid (Read-Host "Genshin UID") `
  --travel bridge-and-windmill --laps-per-load 9 `
  --output "artifacts/patrol-$(Get-Date -Format yyyyMMdd-HHmmss)"
```

**You can unlock and use the main desktop during this patrol.** The command above keeps BetterGI RDP minimized and leaves the console's lock state alone. Your usual Windows lock settings still apply.

BetterGI owns the route, combat inputs and dialogue choices. The resident GPU model reads live images and can shorten a forward key hold. BetterGI checks the current image again before moving.

Every lap visits the tower, talks to Katheryne, selects Goodbye, and returns to the gate. BetterGI fights if the archer is present. Only a witnessed experience award followed by clear ground counts as a defeat.

With field combat enabled, BetterGI can attack directly from the last walk to the watchtower. It releases movement and takes a new image to confirm the enemy and Kaeya's position. If the walk has too little time left to fight, BetterGI parks in inventory and lets the controller request combat separately. Both paths use the same targeting and defeat checks.

To inspect a direct handoff, open the leg's progress file and find a navigation result with `interruptedWalk`. It gives the first unfinished waypoint and the frame where the enemy appeared. The lap archive labels that image `camp-contact` and the confirmation image `camp-entry`.

| Travel option | Tower to guild and back | Checkpoints per lap |
| --- | --- | --- |
| `--travel waypoints` (default) | Teleport into the city, walk past the fountain to the guild, then teleport back to the gate. | 12 |
| `--travel bridge` | Walk both ways. Verify the character's position at midspan in both directions. | 28 |
| `--travel stairs` | Teleport into town, take the west alley and its railing shortcut, walk to Katheryne, then teleport back to the gate. | 23 |
| `--travel bridge-and-stairs` | Take the stairs on one lap and walk across the bridge on the next. | 23, 28 |
| `--travel windmill` | Teleport into town, descend the stairs beneath the windmill and follow the lower street to the guild. Teleport back to the gate. | 33 |
| `--travel bridge-and-windmill` | Take the windmill route, walk the bridge on the next lap, then repeat. | 33, 28 |
| `--travel alternate` | Play two waypoint laps and one bridge lap, then repeat. | 12, 12, 28 |

A new run starts with a teleport to the gate. Add `--walk-from-gate` if you're already there. On later laps, Kaeya walks straight from the measured return.

In the example above, nine is the maximum number of laps to play before reloading the model. At the gate, the supervisor checks whether the next complete lap will fit in the RDP job's remaining time, even if every leg takes its full timeout. If time runs short, it parks in inventory and loads a fresh GPU job in the same game. If you omit `--laps-per-load`, it reloads after two waypoint laps or one longer lap.

### Tell whether it is playing

From the repository root, run

```powershell
python tools/quest-pilot/patrol-status.py
```

This reads the current patrol's status twice, six seconds apart. It reports whether the character moved or reached a checkpoint, whether the GPU processed new images, and whether Windows last confirmed the desktop lock and minimized RDP window. A stationary character may be talking or waiting for a menu.

Use `--process-id PID` if more than one BetterGI RDP child is connected. Between jobs or after a stop, use `--output RUN_DIRECTORY` to inspect that patrol. The command prints the path to `status.json` for more detail. Individual input receipts record when each key was released.

Pass `--keep-session-private` **only if you want the patrol to re-lock the main desktop after you unlock it**. If you used this option and need the desktop, park the patrol. Wait for `status` to read `parked`, then unlock.

### Pause or stop

Create one of these files in the directory containing `status.json`.

| File | What happens |
| --- | --- |
| `PARK` | With the settings above, finish the current lap and wait in inventory at the gate. |
| `STOP` | Withhold further commands. An input already in flight may finish. Check its final receipt. |

### Measuring pauses on the bridge

With GPU advice enabled, try `--overlap-bridge-reads`. BetterGI reads
the screen during a long forward step near the center of the bridge.
W still comes up on schedule. If that image shows clear, straight
progress with room for another full step, BetterGI can use it for one
more forward decision. It takes a settled view next. At a corner or
an obstacle the pilot waits for a settled view first.

To measure the effect while the GPU is steering, run the patrol with
`--travel bridge --compare-bridge-reads-with-steering`. Batches 1 and 4 read
after releasing W. Batches 2 and 3 can read while moving. If a GPU update
shortens a step, BetterGI discards the earlier image and takes the normal
stationary view. The receipt records `movingFrame.rejected` as
`step ended early`.

Include those stationary steps when comparing travel times. They’re part of
the cost of the feature. Check completed laps, extra menu visits, distance
traveled over the same time, OCR reads and observation p95. Run builds and
regression tests separately from the live comparison.

To see whether it helped, find W events with
`gpuSteering.duringMovement`. Measure from the first key-up to the
next key-down. Also check how old the image was at key-down. It
expires 400 ms after capture. `settledFrame` indicates a decision
that needed another look. If `fallback` is present the controller
never used that observation for input.

In the observation's timings, `duringMovement` contains the OCR
cost incurred on the walking thread. The ordinary OCR fields count
only work done after key-up. Use these to tell the difference between
a faster recognition pass and one that overlapped the previous step.

### If the camera keeps turning twice

Watch a few turns in a GPU-assisted patrol. If the character stays in
place and the **second turn is usually in the same direction**, the
controller may be underestimating how far it needs to move the mouse.

Try `--camera-pixels-per-degree 10` for the next run. The default
is 8, and 9 is a smaller adjustment. The option applies to measured
walking turns. It leaves Genshin’s sensitivity setting and Amber’s
bow aim unchanged. The pilot still observes the screen after turning
and checks the road before pressing W.

Compare runs on the same route. In each navigation receipt, read the
`key` and `rotate` events in order. Count each rotation followed by
another rotation before any key press. If that happens less often and
the route finishes faster without extra recovery steps, keep the new
value for this machine. Return to the default if the camera starts
oscillating.

### If Amber loses aim before she can shoot

With GPU advice and field combat enabled, add `--check-bow-release`.
Once Amber has charged her shot, BetterGI takes one last look. If the
sight vanished, the enemy moved, or the new capture took more than
100 ms, it withholds the click and reads the full game screen again.
The usual health, account, focus and target checks still apply.

To measure the delay, find a `bowReleaseCheck` event in the combat
receipt and the `VK_LBUTTON` key event for the same frame. Subtract
`startedAt` on the check from `downAt` on the key event. That interval
includes capture, verification and key dispatch. A veto has a reason
in the check event and leaves no corresponding key press or shot.

Use a BetterGI build and launcher from the same revision for either
experiment. Omit each flag to restore its default behavior.

### When a route stalls

- If an image expires before a step, BetterGI can stand still and look again. Repeated disagreement between heading readings can be resolved by measuring a short walk on a surveyed street.
- Red awnings and other scenery can resemble enemy indicators. BetterGI can look down at the paving and walk once an independent scan shows clear ground.
- On a persistent camera or visibility problem, the supervisor can switch to the other route. It first needs the same game and account paused in inventory, with the previous controller stopped and no pending command. Another failure before a full lap succeeds stops the patrol.
- Unknown screens, ownership changes, low disk space and unresolved commands can also stop the patrol. Inspect the recorded leg before restarting into a new output directory.

An interrupted lap never counts toward `verifiedLaps`. Use `currentStreak`, `recoveries`, and `lastInterruptedLap` to distinguish uninterrupted laps from laps completed after an automatic detour. `live.travel` shows the current path. At a stop, `live.stoppedAfter` identifies the last route action before cleanup. `live.lastAction` also includes cleanup actions such as opening inventory.

Local screenshots include the game UID. Keep them out of Git. The supervisor preserves combat and failed batches, the first batch and the two latest batches. Older routine PNGs expire after verification. Their positions, inputs, OCR, and image hashes remain available.

A longer pause can occur if the command store reaches 3,000 files. Continuous patrols now aim to make room for 50 more commands per visit to inventory, rounding up to whole retired sessions. BetterGI verifies independent copies before moving the original records. The byte limit can require a larger archive. The route’s `receiptMaintenance` entry gives the actual number archived.

If screenshots get slower over a long run, look for `captureMaintenance` in `worker-result.json`. Before each Windows departure the idle launcher removes spent, empty session folders. The next screenshot still counts all the remaining files against the usual storage limits.

### Find recordings and reports

Open the patrol’s output folder, then its numbered batch and `route.rdp`. Conversation and fight frame numbers are in `worker-result.json`. To find a failed walk, open that leg’s `progress.json`.

The running and most recent batches keep their reports in BetterGI’s native `reports` folder. Retired reports remain eligible even across supervisor restarts. When a later batch retires, the supervisor moves the older pair to `route.rdp/native-reports` alongside that batch’s recording. The archive includes SHA-256 checksums. The `archivedReportBytes` counter shows how much space this run has freed within BetterGI’s 64 MiB report limit. On the same drive as BetterGI, archiving uses a rename. On another drive, the supervisor verifies a durable copy before releasing the original.

If saving a report fails just after reaching a waypoint, the receipt can still say “started.” The next launch checks the append-only journal, the stopped controller and the hashes of all three arrival captures. When they agree, it preserves the incident under `interrupted-arrival` and starts a new lap. The failed lap stays out of the count.

### Replay recognition on local images

Use the same saved 1920 × 1080 PNGs for each profile. Set `BETTERGI_PATROL_IMAGES` to their directory. Choose `cpu`, `cpu4`, or `directml` with `BETTERGI_REPLAY_ENGINE`. For DirectML, also set `BETTERGI_REPLAY_ADAPTER` to the exact GPU name.

To investigate a missed control, set `BETTERGI_PATROL_CROP` to its `x,y,width,height` in screen pixels. The test enlarges this rectangle threefold, as the live listener does, and saves its coordinates beside the measurements. Leave it unset to check the account footer.

```powershell
dotnet test Test/BetterGenshinImpact.UnitTest --filter FullyQualifiedName~PatrolImageReplay
```

Each profile saves its own local JSON with image hashes, warmup time, and per-image text and timing. Compare matching hashes and recognition results before comparing speed. The output contains game account information.

## Test the full gate round trip

Use the existing minimized BetterGI RDP session with Genshin in the foreground there. The English party calibration expects Amber in slot 2 and Kaeya in slot 3. This preset enables the GPU navigation adviser, continuous travel and the encounter archive. It allows 270 seconds per leg by default. Both gameplay permissions are explicit.

```powershell
python -B tools/quest-pilot/run-rdp-route.py --watchtower-roundtrip `
  --allow-field-combat --allow-dialogue --expected-uid (Read-Host "Genshin UID") `
  --progress "artifacts/gate-$(Get-Date -Format yyyyMMdd-HHmmss).json"
```

The seven legs start at the gate, follow the tower road, teleport to the city, pass the fountain, visit Katheryne, walk back to the guild street and teleport to the gate. The pilot uses verified inventory pauses for combat and map transitions. A kill with newly observed Character EXP can earn one extra navigation request for that interruption, up to two per leg.

Exit code 0 requires all twelve checkpoints, an aimed tower defeat with new EXP and clear ground, a named conversation and a measured gate return in one pilot session. The worker writes the supporting frame numbers to `gateCircuit` in `worker-result.json`. If the camp was empty, the pilot can finish the journey but the test exits with code 2 and records `canonicalStatus` as `arrived`. It never borrows a prior kill. Allow the archer to respawn before repeating the test. The full preset retains up to 32 encounter frames and 64 MiB across all legs. Recordings include your in-game account ID.

## Test the Mondstadt watchtower

The gate road splits after the third waypoint. This gives the encounter and the two remaining checkpoints their own time and navigation budget. If Kaeya clears enemies on the ground, two matching warnings in the firing lane can turn the camera back toward the tower. BetterGI needs a visible, centered target in a fresh sight frame before releasing a charged arrow. It restores Kaeya and checks for clear ground before walking again. With the archer present, BetterGI selects Amber, enters bow aim, corrects both screen axes and checks the live target and experience award. A previously cleared camp follows the same route without an attack. The encounter archive includes the bow-sight and arrow-release frames when a shot occurs.

```powershell
python -B tools/quest-pilot/run-rdp-route.py --route tools/quest-pilot/routes/mondstadt-gate-watchtower.json --progress artifacts/tower-run-01.json --expected-uid YOUR_GAME_UID --allow-field-combat --gpu-adviser --continuous --save-encounter-frames --deadline-ms 270000 --max-segments 3
```

## Heal Kaeya at Starfell Lake

This trip works with the English client and level-20 Kaeya in the third party slot. His max HP on this route is 4,015 and he must still have at least 60% of it. Start in Inventory or in the field.

```powershell
python -B tools/quest-pilot/run-rdp-route.py `
  --route tools/quest-pilot/routes/mondstadt-rest-at-starfell.json `
  --gpu-adviser --continuous --deadline-ms 180000 --max-segments 3 `
  --progress "artifacts/starfell-$(Get-Date -Format yyyyMMdd-HHmmss).json" `
  --expected-uid (Read-Host "Genshin UID")
```

If he's already on the island, use `mondstadt-walk-up-to-starfell.json` for the route. That shorter visit also works if he's waiting in the statue conversation or on the Blessing panel.

On SIREN, auto-recovery stops at 50%. If he needs more, the patrol asks for *Statue's Blessing* and selects Kaeya's portrait. Each additional click needs evidence that the statue spent restorative power on the previous one. Look for a `receiveStarfellBlessing` result in the progress file. Its `before` and `after` are the frame numbers of the field views. The visit is complete when Kaeya has 4,015 HP and he's safely back in Inventory. It leaves the auto-recovery setting and food alone.

## Walk from the gate to the hill camp and visit Katheryne

```powershell
python -B tools/quest-pilot/run-rdp-route.py `
  --route tools/quest-pilot/routes/mondstadt-return-to-hill-camp.json `
  --route tools/quest-pilot/routes/mondstadt-hill-camp-to-city.json `
  --route tools/quest-pilot/routes/mondstadt-to-guild.json `
  --route tools/quest-pilot/routes/mondstadt-guild-to-departure.json `
  --gpu-adviser --continuous --deadline-ms 140000 --max-segments 3 `
  --allow-field-combat --allow-dialogue --save-encounter-frames `
  --progress "artifacts/hill-camp-$(Get-Date -Format yyyyMMdd-HHmmss).json" `
  --expected-uid (Read-Host "Genshin UID")
```

Start with `mondstadt-gate-to-hill-camp.json` instead if he's already at the gate. He'll take the road east, climb to the lookout, and go around the fence. If he sees enemies on the final approach to the hut, he can defend himself in that same walk. Like the watchtower patrol, this route can finish with an empty camp. Check the combat records and experience awards before logging a kill.

To test two whole laps, use the [unattended patrol command](#repeat-the-patrol-unattended) with `--travel hill --laps 2`. Leave out `--laps-per-load` to give each lap its own GPU session. Omit `--laps` to keep playing.

The patrol follows 72 waypoints per lap. On the way out, Kaeya stays on the road past the lookout unless a fight takes him toward the torch. In both directions he follows the grass beside the ledge and takes the dirt path around the cooking pot below the hut stairs.

The controller records `hillCampFrameId` in each lap's `result.json`. That's the view that proves he reached clear ground in front of the hut. Before starting another lap, he also has to cross the bridge both ways, speak with Katheryne and walk back to the departure point. If he can't verify any of those, he stops.

To collect free items during an exploration walk, set `"collectLoot": true` in its route file. For an example, see [the walk up to the chest](routes/mondstadt-hut-chest.json). Regular patrols leave this off.

When the game offers a known chest or item, BetterGI stops and reads the active F prompt from the current walk image. It skips “Cook,” conversations and ambiguous prompts. In the walk result, `pickups` records what Kaeya tried to collect. A `reward` with a `received` frame means the game also displayed a new matching reward. Without those fields the pickup is unconfirmed. On the way out to the camps, Kaeya also restores the camera at the end of the bridge so the horizon is visible again after looking down in town.

When Kaeya stops at a known obstacle, he may be able to return to the gate on a shorter route and try the hill again. For example, if you ask for two hill laps and he gets blocked on the second, `verifiedLaps` stays at 1 during the recovery trip. If that trip succeeds, `recoveryLaps` increases and he sets off for the hut again. He has to finish a hill lap before he can take another recovery trip. His original assignment is in `requestedTravel`, and `travel` shows the current route.

## Update idle pilot scripts

After a public route has retired, replace named scripts in its existing RDP child. Pass the completed run’s `.rdp` directory, the Git commit matching the installed files, the desired commit and the top-level JavaScript filenames.

```powershell
python -B tools/quest-pilot/update-idle-pilot.py --completed-run artifacts/route-run-01.rdp --from-ref 2958bbb3 --to-ref d4987de2 bgi.js
```

If this checkout shares releases with another, add `--artifacts-directory`
and the path to that installation’s `artifacts` folder. The updater records
the resolved path in the plan. The RDP worker checks it and the loaded
binaries again before writing. Git versions come from the invoking checkout.

To install a new image template with the script that uses it, list both
files in the same command. Give the image name relative to the pilot
directory, for example `assets/guild-emblem.png`. The `assets` directory
must already exist. PNG files are verified byte-for-byte. If the script
update fails, the updater rolls back the template change too.

To add a module and update its callers together, list every changed script, for example `gate-tower-combat.js bgi.js`. Each new name must be absent from the old commit and the installed pilot directory and present as a regular file in the new commit. The updater installs new modules in the order listed before replacing existing callers. List dependencies first among new modules.

The next pilot launch loads the new scripts. The command prints its evidence directory under `artifacts/pilot-updates`. It stores the original bytes and SHA-256 hashes for replacements, and records the absent originals and new hashes for additions. A partial update rolls back in reverse order while the same owner is idle. The updater removes an added script only if its file identity and contents still match the installation. A `recovery_required` receipt lists any files restored before ownership or file verification failed. The remaining leases keep public routes from starting with a partial installation.

## If Kaeya stops at the last point beside the watchtower

Sometimes the minimap stops scrolling just before Kaeya arrives. The route controller can reopen the world once after a short final sidestep to check whether he made it. It needs the original command and inventory pause, the images before and after the step, a clear road, unchanged health and the same account throughout.

No movement is allowed during the check. Two fresh views must agree that Kaeya moved at least half a metre closer and reached the original 1.7 m arrival radius. If he is still blocked, BetterGI parks there. Look for `towerRecheck` in the leg's progress file and the original “No progress along road” result in its history.

## Measure what the GPU model changes

On a custom route, watch for Kaeya lifting his foot without going anywhere. Genshin can miss a 50 ms W tap over RDP. Add `--use-patrol-taps` to use the same timing as the regular patrols. P2P gets a chance to renew its advice while Kaeya is moving. Each suggestion still expires, and the hold cannot exceed BetterGI's original deadline. Look for `minimumTapMs` of 200 in the GPU report.

To test whether P2P's forward advice helps, run the same route with `--observe-forward-advice` and the GPU adviser enabled. All navigation checks remain active. BetterGI chooses its normal W hold while the model processes the live images throughout the press.

- In the regular run, look for accepted decisions and applied `pulses` on the key event.
- In the comparison, a valid suggestion has status `observed`. Its `proposedMs` is what the model wanted. `observedPulses` are also proposals. Use the recorded key-down and key-up times for what the character received.

Compare whole legs or laps, including time between presses, corrections and recovery. One suggestion can change which images both controllers see next.

### Replay the exact stream the model saw

For a local training or evaluation recording, add `--record-adviser-frames` to a single live lap (`--laps 1`). The model records each RGB image it evaluates, the first action it suggests, when its history resets and whether it published the advice. The source in the header can be joined to the controller's actual key receipts. This uses the existing model feed inside RDP and writes to the episode's own `gpu-adviser/recording` directory.

After the job retires, use `recording(job_dir / 'gpu-adviser')` from `advice_recording.py`. It yields metadata and packed 192 × 192 RGB bytes and checks each image digest. To export individual images in the training archive format, pass the row's `header` and pixels to `write_policy_rgb` from `policy_rgb_archive.py`.

The writer stops at 8,192 images or 1 GiB and checks for 20 GiB of free space every 64 frames. If the disk falls behind, gameplay continues. The recording is marked incomplete and excluded from evaluation. Images can include the in-game account ID. Keep these files local.
