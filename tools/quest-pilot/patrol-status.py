"""Tell whether a patrol has moved since the first reading. This command never changes the game."""
import argparse
import datetime
import math
from pathlib import Path
import time

launcher = __import__('run-rdp-route')
require = launcher.require


def find_run(process_id):
    """Follow the existing child's launcher lease. No artifact scan or window activation."""
    owner = launcher.select_owner(launcher.helpers()[0].discover(), process_id)
    pilot = Path(owner['child']['appDirectory']) / 'User/JsScript/ActOnePilot'
    try:
        lease = launcher.read(pilot / '.rdp-route-launcher.lock')
    except FileNotFoundError:
        raise ValueError('No active route lease. Pass --output RUN_DIRECTORY to inspect a previous run.') from None
    job = Path(lease['output'])
    manifest = launcher.read(job / 'launch.json')
    run = job.parent.parent
    require(lease['launchId'] == manifest['launchId'] and job == Path(manifest['output'])
            and all(launcher.same_owner(manifest['owner'][key], owner[key]) for key in ('root', 'child')),
            'Owner changed during discovery. Try again.')
    require(run / 'STOP' in map(Path, manifest['stopFiles'])
            and Path(launcher.read(run / 'status.json')['runDirectory']) == job,
            'This route is not part of the current patrol.')
    return run


def advanced(before, after, key):
    """Unknown counters do not prove progress."""
    return type(before.get(key)) is int and type(after.get(key)) is int and after[key] > before[key]


def moved(old, new):
    """Ignore jitter at rest and compare only positions on the same map."""
    return (old and new and old['map'] == new['map']
            and math.hypot(new['x'] - old['x'], new['y'] - old['y']) > 3)


def recent(now, timestamp):
    """Allow three supervisor poll intervals including the cost of observing the desktop."""
    return timestamp and 0 <= (now - datetime.datetime.fromisoformat(timestamp)).total_seconds() <= 12


def game_activity(before, after, now):
    """Name the strongest observation the two readings support."""
    if (before['startedUtc'], before['processId']) != (after['startedUtc'], after['processId']):
        return 'Patrol changed while reading. Check again.'
    if after['status'] in ('stopped', 'parked', 'idle'):
        return (after['status'].capitalize() + '. ' + after.get('error', '')).strip()
    if not recent(now, after['updatedUtc']):
        return f"No recent patrol report. Last update {after['updatedUtc']}."
    if advanced(before, after, 'verifiedLaps'):
        return 'Lap completed.'
    if after['status'] == 'recovering':
        incident = after['lastInterruptedLap']
        return f"Recovering on {incident['recoveryPath']}. {incident['reason']}"
    old, new = before.get('live', {}), after.get('live', {})
    if not new.get('session') or new['session'] != old.get('session'):
        return f"Waiting for two captures in the current job ({after['status']})."
    age = now.timestamp()*1000 - new.get('gameCaptureUnixMs', 0)
    if not 0 <= age <= 12000:
        return 'Supervisor responding. No recent game image.'
    if advanced(old, new, 'leg'):
        return 'Advanced to the next leg.'
    if new.get('leg') == old.get('leg') and advanced(old, new, 'checkpoints'):
        return 'Route checkpoint reached.'
    if advanced(old, new, 'gameFrameId'):
        if moved(old.get('position'), new.get('position')):
            return 'Moving in game.'
        return 'New game images. Movement unconfirmed.'
    return 'No new image since the first reading.'


def report(before, after, now):
    """Check inference and privacy independently of route progress."""
    yield game_activity(before, after, now)
    yield f"Verified laps {after['verifiedLaps']}. Archer defeats {after['archerDefeats']}."
    if not recent(now, after['updatedUtc']) or after['status'] != 'running':
        return
    old, new = before.get('live', {}), after.get('live', {})
    if new.get('source'):
        yield f"{new['source']} ({new.get('action') or 'between commands'})."
    gpu = new.get('gpu', {})
    if (old.get('session') and new.get('session') == old['session']
            and advanced(old.get('gpu', {}), gpu, 'lastFrameId')):
        ms = (gpu.get('recentCaptureToPublicationMs') or {}).get('p50')
        yield 'GPU reading new images.' + (f' Median {ms} ms from capture to suggestion.' if ms else '')
    else:
        yield 'No new GPU reading confirmed.'
    desktop = after.get('desktop', {})
    if recent(now, desktop.get('checkedUtc')) and desktop['consoleLocked'] is True and desktop['rdpMinimized'] is True:
        yield 'Console locked and BetterGI RDP minimized at the last check.'
    else:
        yield 'Console lock and RDP window state are unconfirmed.'


def main():
    """Read twice so a parked or frozen game cannot pass on heartbeat alone."""
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    group.add_argument('--process-id', type=int, help='RDP child to inspect if several are connected.')
    group.add_argument('--output', type=Path, help='Also works after the RDP job has retired.')
    args = parser.parse_args()
    try:
        run = args.output.resolve() if args.output else find_run(args.process_id)
        path = run / 'status.json'
        before = launcher.read(path)
        if before['status'] not in ('stopped', 'parked', 'idle'):
            time.sleep(6)
        after = launcher.read(path)
        print('\n'.join(report(before, after, datetime.datetime.now(datetime.timezone.utc))))
        print(path)
        return 0
    except (OSError, ValueError, KeyError, TypeError, AttributeError, RuntimeError) as exc:
        print(f'Could not verify patrol. {exc}')
        return 2


if __name__ == '__main__':
    raise SystemExit(main())
