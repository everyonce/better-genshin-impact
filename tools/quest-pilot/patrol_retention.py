"""Bound routine screenshot retention inside one patrol's numbered output directories."""
import hashlib
import json
from pathlib import Path
import re

import patrol_paths


def trim_empty_batch(output, number, launcher):
    """Expire verified routine images only. Keep combat evidence, failures and all JSON records."""
    require, read, save = launcher.require, launcher.read, launcher.save
    require(output.is_absolute() and output.resolve() == output and number >= 1, 'Invalid retention root.')
    run = output / f'batch-{number:06d}' / 'route.rdp'
    require(run.resolve(strict=True) == run, 'Retention would follow a link.')
    config, worker = read(run/'launch.json'), read(run/'worker-result.json')
    if worker['status'] != 'arrived' or worker.get('pilotRetired') is not True:
        return
    session = worker['session']
    laps = worker['completedLaps']
    require(re.fullmatch(r'[a-z0-9]+-[a-z0-9]+(?:-r[23])?', session)
            and 1 <= len(laps) == patrol_paths.expected_completions(config, worker, config['patrolLaps'])
            and Path(config['output']) == run, 'Batch identity mismatch.')
    # Preserve the whole batch if anyone fought, even without a confirmed reward.
    for ordinal in range(1, sum(patrol_paths.lap_sizes(config)[:len(laps)])+1):
        leg = read(run/f'leg-{ordinal:03d}'/'progress.json')
        require(leg['session'] == session, 'Mixed batch.')
        if any(r['request'].get('step') == 'actTwoFieldCombat' or
               'interruptedWalk' in ((r.get('receipt') or {}).get('details', {}).get('result') or {})
               for r in leg['records']):
            return
    if any(lap['defeat'] for lap in laps):
        return

    for ordinal, lap in enumerate(laps, 1):
        directory = run / f'lap-{ordinal:03d}'
        require(directory.resolve(strict=True) == directory and read(directory/'result.json') == lap
                and lap['session'] == session, 'Lap contents changed.')
        marker = directory/'image-retention.json'
        if marker.exists():
            continue
        frames = read(directory/'encounter-evidence.json')['frames']
        pictures = []
        for frame in frames:
            require(frame['session'] == session and type(frame['frameId']) is int, 'Invalid encounter frame.')
            launcher.archived_frame(directory, session, frame)
            stem = f"frame-{frame['frameId']:04d}"
            pictures.append((directory/'encounters'/session/stem/(stem+'.png'), frame['pngSha256']))
        require(not marker.with_name(marker.name + '.tmp').exists(), 'Unsettled retention record.')
        with marker.open('x', encoding='utf-8') as stream:
            stream.write(json.dumps(dict(status='eligible to expire', png=[f['png'] for f in frames])))
        for path, digest in pictures:
            require(path.resolve(strict=True) == path and path.is_relative_to(output)
                    and hashlib.sha256(path.read_bytes()).hexdigest() == digest, 'Archived image changed.')
            path.unlink()
        save(marker, dict(status='expired', png=[f['png'] for f in frames]))
