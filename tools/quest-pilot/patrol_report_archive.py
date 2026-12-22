"""Keep native report storage bounded without discarding a patrol's history."""
import errno
import json
from pathlib import Path
import re

# Receipt storage uses the same path and durability checks.
from receipt_archive import _atomic, _copy_receipt, _digest, _json, _ordinary


def require(condition, message='Incomplete patrol report archive.'):
    """Refuse to move evidence without a matching retired patrol."""
    if not condition:
        raise ValueError(message)


def preserve(source, dest, digest):
    """Keep interrupted copies out of the final archive."""
    _copy_receipt(source, dest, dict(bytes=source.stat().st_size,sha256=digest))
    require(_digest(source) == digest == _digest(dest), 'The source changed during archival.')


def move(source, dest, digest, before):
    """Prefer rename. On a different volume, verify a durable copy before releasing the original."""
    require(_digest(source) == digest)
    if not dest.exists():
        before()
        try:
            source.rename(dest)
        except OSError as exc:
            if exc.errno != errno.EXDEV:
                raise
        else:
            require(_digest(dest) == digest)
            return
    preserve(source,dest,digest)
    before()
    source.unlink()


def closed_patrol(pilot, output):
    """The patrol worker, launcher and native owner must agree the batch retired."""
    job = _json(_ordinary(output/'launch.json'))
    worker = _json(_ordinary(output/'worker-result.json'))
    launcher = _json(_ordinary(output/'launcher-result.json'))
    session = worker['session']
    require(re.fullmatch('[a-z0-9-]{6,96}', session))
    owner = worker['ownerAfter']
    arrived = worker['status'] == 'arrived'
    require(arrived or worker['status'] == 'failed')
    require(job.get('patrolLaps') and _ordinary(Path(job['output'])) == output
            and _ordinary(Path(job['owner']['child']['appDirectory'])) == pilot.parents[2]
            and all(r['pilotRetired'] is True and r['status'] == worker['status'] for r in (worker, launcher))
            and worker['leaseRemoved'] is True and worker['cleanupErrors'] == []
            and owner['serviceOwnsPilot'] is False and owner['taskRunning'] is False
            and (not arrived or worker['completedLaps'])
            and all(row['session'] == session for row in worker['completedLaps'])
            and owner['scriptSession'] == session
            and all(job['owner']['child'][k] == owner[k] for k in ('processId','windowsSessionId','instanceNonce')))
    return session, arrived


def older_report(pilot, session):
    """Keep any session referenced by the live native slots immediately accessible."""
    for name in ('controller-status.json', 'request.json', 'receipt.json', 'observation.json'):
        current = _json(_ordinary(pilot/name))['session']
        require(current and current != session, 'The native pilot still references this report.')


def archive(pilot, output, *, dry=False, expected_session=None):
    """Put the report pair beside the recording of the run that produced it.

    These are retired patrols with no pending quest handoffs. Same-volume
    renames keep pauses short. The manifest also permits resuming an archive
    interrupted between the two renames without overwriting either original.
    """
    pilot, output = _ordinary(pilot), _ordinary(output)
    require(not output.is_relative_to(pilot))
    session, arrived = closed_patrol(pilot, output)
    require(expected_session is None or expected_session == session)
    older_report(pilot, session)
    folder = _ordinary(output/'native-reports')
    manifest = _ordinary(folder/'sha256.json')
    pairs = [(_ordinary(pilot/'reports'/name), _ordinary(folder/name))
             for name in (session+'.json',session+'.jsonl')]
    hashes = {}
    for src, dest in pairs:
        require(src.is_file() or dest.is_file())
        hashes[src.name] = _digest(src if src.exists() else dest)
        if dest.exists():
            # Both originals can exist after an interrupted cross-volume move.
            require(manifest.is_file() and _digest(dest) == hashes[src.name])
    if manifest.exists():
        require(_json(manifest) == hashes)
    else:
        snapshot, log = [src for src, _ in pairs]
        rows = [json.loads(s) for s in log.read_text('utf-8-sig').splitlines()]
        terminal = {'completed'} if arrived else {'completed','failed','stopped','rejected'}
        last = {r.get('id'):r['status'] for r in rows}
        require(all(v in ('completed','failed','stopped','rejected') for v in last.values())
                and all(r['session'] == session for r in rows) and rows[-1]['status'] in terminal
                and _json(snapshot) == rows[-200:])
        if not dry:
            folder.mkdir(exist_ok=True)
            _atomic(manifest, hashes)

    freed = sum(src.stat().st_size for src, _ in pairs if src.is_file())
    if not dry:
        for src, dest in pairs:
            if src.exists():
                move(src, dest, hashes[src.name], lambda: older_report(pilot, session))
            require(_digest(dest) == hashes[src.name], 'Archived report changed.')
    return freed


def retire(pilot, output):
    """Remember where this session's reports belong, even if this is the final batch.

    Each retired session leaves one ticket until a later batch releases the
    native references. Losing power after either move is safe to retry. Keep
    going if one archive is inaccessible, and tell the operator which one.
    """
    pilot, output = _ordinary(pilot), _ordinary(output)
    queue = _ordinary(pilot.parents[1]/'PatrolReportQueue')
    session, _ = closed_patrol(pilot, output)
    queue.mkdir(exist_ok=True)
    latest = _ordinary(queue/(session+'.json'))
    entry = str(output)
    if latest.exists():
        require(_json(latest) == entry)
    else:
        _atomic(latest, entry)
    freed, warnings = 0, []
    for ticket in queue.glob('*.json'):
        if ticket == latest:
            continue
        try:
            path = Path(_json(_ordinary(ticket)))
            require(path.is_absolute() and not path.as_posix().startswith('//'))
            freed += archive(pilot, path, expected_session=ticket.stem)
            ticket.unlink()
        except (ValueError, OSError, LookupError, TypeError, RuntimeError) as exc:
            warnings.append(f'{ticket.name}: {exc}')
    return freed, warnings


def arrival_after_report_error(pilot, output, current, cli, request, started, *, dry=False):
    """Read an already-finalized walk from the append-only journal to retire its leases.

    The native controller appends before replacing the summary or writing
    the receipt. A full reports folder can leave a started receipt. Retire
    this case only when the journal records the arrival, then the report
    error at that same frame with identical inputs, and all three original
    captures agree. Keep the failed job and both original receipts as-is.
    The next job must observe the field and start a new route.
    """
    pilot, output = _ordinary(pilot), _ordinary(output)
    session = request['session']
    require(re.fullmatch('[a-z0-9-]{6,96}', session))
    error = f'Cannot write reports/{session}.json'
    require(request['mission'] == 'navigation' and request.get('objective') == 'Explore for Adventure Rank'
            and request.get('groundHandoff') == 'world' and not request.get('talkTo')
            and current['scriptState'] == 'faulted' and current['scriptError'] == error)
    log = _ordinary(pilot/'reports'/(session+'.jsonl'))
    report = _ordinary(log.with_suffix('.json'))
    rows = [json.loads(s) for s in log.read_text('utf-8-sig').splitlines()]
    a, b, c = rows[-3:]
    slot = _ordinary(pilot/'receipt.json')
    require(started == a == _json(slot) and a['status'] == 'started' and a['frameId'] == request['expectedFrameId']
            and all(r['session'] == session for r in rows)
            and [r for r in rows if r.get('id') == request['id']] == [a,b,c]
            and a['mission'] == b['mission'] == c['mission'] == request['mission']
            and _json(report) == rows[:-2][-200:])
    result = b['details']['result']
    require(b['status'] == 'completed' and c['status'] == 'failed' and c['details']['reason'] == error
            and c['details']['inputEvents'] == b['details']['inputEvents'] and c['details']['result'] == result
            and result['status'] == 'arrived' and result['nextWaypointIndex'] == len(request['waypoints']))
    proof = result['worldArrival']
    target = request['waypoints'][-1]
    require(proof['session'] == session and proof['waypoint'] == target and target['map'] == 'Teyvat'
            and a['frameId'] < proof['arrivalFrameId'] < proof['confirmedFrameId'] < b['frameId'] == c['frameId'])

    index = _ordinary(pilot/'capture-retention.tsv')
    images = [s.split('\t') for s in index.read_text('utf-8-sig').splitlines()]
    hashes = {p: _digest(p) for p in (log, report, slot, index)}
    previous = a['timestamp']
    for i in (proof['arrivalFrameId'],proof['confirmedFrameId'],b['frameId']):
        png = _ordinary(pilot/'observations'/session/f'frame-{i:04}.png')
        path = _ordinary(png.with_suffix('.json'))
        entry, = (r for r in images if r[0] == png.relative_to(pilot).as_posix())
        hashes[path], hashes[png] = entry[5].lower(), entry[3].lower()
        require(_digest(png).lower() == hashes[png] and _digest(path).lower() == hashes[path])
        frame = _json(path)
        t, p = frame['timestamp'], frame['map']
        require(frame['frameId'] == i and previous < frame['hud']['captureStamp']['capturedAt']
                and cli.continuous_ground_ready(frame, session, request['expectedUid'], t)
                and (p['x']-target['x'])**2 + (p['y']-target['y'])**2 <= 4)
        previous = t
    require(t <= b['timestamp'] <= c['timestamp']
            and frame == _json(_ordinary(pilot/'observation.json')))
    if not dry:
        # Retention may trim these captures once the next session begins.
        folder = _ordinary(output/'interrupted-arrival')
        folder.mkdir(exist_ok=True)
        names = {path.name: digest for path,digest in hashes.items()}
        for src, digest in hashes.items():
            dest = _ordinary(folder/src.name)
            preserve(src, dest, digest)
        manifest = _ordinary(folder/'sha256.json')
        if manifest.exists():
            require(_json(manifest) == names)
        else:
            _atomic(manifest, names)
    return c


def archive_consumed_slot(pilot, output, request, idle):
    """Move this finalized navigation request out of the active slot, keeping its original bytes."""
    pilot = _ordinary(pilot)
    folder = _ordinary(output/'interrupted-arrival')
    slot = _ordinary(pilot/'request.json')
    dest = _ordinary(folder/'request.json')
    require(slot.exists() != dest.exists(), 'The reconciled slot changed.')
    source = slot if slot.exists() else dest
    digest = _digest(source)
    require(idle() and not (pilot/'request.pending.json').exists() and _json(source) == request)
    if source == slot:
        slot.rename(dest)
    require(_digest(dest) == digest and not slot.exists())
