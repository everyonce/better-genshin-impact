"""Record the exact images evaluated by one finite RDP route's GPU adviser, in order."""

import hashlib
import json
import queue
import shutil
import threading
from pathlib import Path

IMAGE_BYTES = 192 * 192 * 3
MAX_FRAMES = 8192
MAX_BYTES = 1024**3
FREE_BYTES = 20 * 1024**3


class AdviceRecorder:
    """Save a contiguous prefix. Any loss ends the recording without stopping gameplay."""

    def __init__(self, folder):
        """Leave disk operations to the writer and allow at most eight queued images."""
        self.folder = Path(folder)
        self.pending = queue.Queue(8)
        self.stop = threading.Event()
        self.frames = 0
        self.used = 0
        self.reason = None
        self.seal = None
        self.writer = threading.Thread(target=self._write, daemon=True, name='advice-recorder')
        self.writer.start()

    def offer(self, pixels, fields):
        """Called after the live decision to publish or withhold advice."""
        if not self.stop.is_set():
            try:
                self.pending.put_nowait((pixels, fields))
            except queue.Full:
                self.reason = 'queue full'
                self.stop.set()

    def close(self):
        """Don't delay controller retirement when the disk stalls."""
        self.stop.set()
        self.writer.join(timeout=0.5)
        return self.seal or dict(complete=False, reason=self.reason or 'writer did not finish',
                                 frames=self.frames, bytes=self.used)

    def _write(self):
        """Seal only after both files close successfully. The parent result holds the seal."""
        digest = hashlib.sha256()
        try:
            self.folder.mkdir()
            with (self.folder/'frames.rgb').open('xb') as rgb, (self.folder/'index.jsonl').open('xb') as index:
                while not (self.stop.is_set() and self.pending.empty()):
                    try:
                        pixels, fields = self.pending.get(timeout=.05)
                    except queue.Empty:
                        continue
                    if type(pixels) is not bytes or len(pixels) != IMAGE_BYTES:
                        raise ValueError('Expected one complete 192x192 RGB image')
                    meta = dict(fields, sha256=hashlib.sha256(pixels).hexdigest())
                    row = (json.dumps(meta, allow_nan=False)+'\n').encode('utf-8')
                    if len(row) > 8192:
                        raise ValueError('Oversized index row')
                    cost = IMAGE_BYTES + len(row)
                    if self.frames >= MAX_FRAMES or self.used + cost > MAX_BYTES:
                        self.reason = 'recording limit reached'
                        break
                    if self.frames % 64 == 0 and shutil.disk_usage(self.folder).free < FREE_BYTES:
                        self.reason = 'disk reserve reached'
                        break
                    rgb.write(pixels)
                    index.write(row)
                    digest.update(row)
                    self.frames += 1
                    self.used += cost

            self.seal = dict(format='rgb192-jsonl-v1', complete=not self.reason and self.frames > 0,
                             reason=self.reason, frames=self.frames, bytes=self.used,
                             indexSha256=digest.hexdigest())
        except (OSError, ValueError, TypeError) as err:
            self.reason = type(err).__name__
        finally:
            self.stop.set()


def recording(adviser_output):
    """Yield the lossless sequence from a finished job. Fail on incomplete or mixed data."""
    folder = Path(adviser_output)
    terminal = json.loads((folder/'terminal.json').read_bytes())
    seal = terminal['recording']
    count = seal.get('frames')
    if not (terminal.get('status') == 'stopped' and seal.get('format') == 'rgb192-jsonl-v1' and seal.get('complete') is True
            and type(count) is int and 1 <= count <= MAX_FRAMES and count == terminal['counts'].get('accepted')):
        raise ValueError('Incomplete advice recording')
    index, rgb = folder/'recording/index.jsonl', folder/'recording/frames.rgb'
    size = rgb.stat().st_size
    if (size != count * IMAGE_BYTES or index.stat().st_size > count * 8192
            or index.stat().st_size + size != seal['bytes'] or seal['bytes'] > MAX_BYTES):
        raise ValueError('Wrong recording size')
    data = index.read_bytes()
    lines = data.splitlines()
    if len(lines) != count or hashlib.sha256(data).hexdigest() != seal['indexSha256']:
        raise ValueError('Wrong recording index')
    with rgb.open('rb') as file:
        rows = [json.loads(line) for line in lines]
        published = sum(row['published'] is True for row in rows)
        counts = terminal['counts']
        if published != counts.get('published', 0):
            raise ValueError('Recording does not account for every published suggestion')

        # A STOP arriving inside predict() leaves one last completed inference.
        # The worker records it without publishing. Earlier workers didn't count
        # this outcome separately. It can only be the final, unpublished row.
        tail = count - published - counts.get('busyOutput', 0) - counts.get('expiredDuringInference', 0)
        if (tail not in (0, 1) or (tail and rows[-1]['published'] is not False)
                or tail != counts.get('withheldOnStop', tail)):
            raise ValueError('Unaccounted inference in recording')

        for record in rows:
            if record['header']['session'] != terminal['session']:
                raise ValueError('Frame from a different session')
            pixels = file.read(IMAGE_BYTES)
            if len(pixels) != IMAGE_BYTES or hashlib.sha256(pixels).hexdigest() != record['sha256']:
                raise ValueError('Frame does not match its digest')
            yield record, pixels
        if file.read(1):
            raise ValueError('Extra pixels after the last frame')
