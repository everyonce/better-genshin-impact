"""Compare the GPU policies on the live adviser's images before real turns.

Reads an opted-in, completed BetterGI patrol. Never connects to the game.
"""
from __future__ import annotations

import bisect
import collections
import json
import random
import statistics
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MAX_AGE_MS = 250  # The live adviser's camera freshness budget.
HISTORY_GAP_MS = 1000  # The live worker's threshold for resetting P2P history.
CLOCK_MARGIN_MS = 5  # Exclude images concurrent with the native input.


def read(path):
    """Load a native receipt."""
    return json.loads(Path(path).read_bytes())


def turns(job):
    """Pair each expert turn with the last preceding physical input's end time."""
    previous = 0
    annotations = {'controllerRevision', 'gpuSteeringDecision', 'headingAfterTurn'}
    for leg in job['legs']:
        progress = read(leg['progress'])
        if progress['status'] != 'arrived' or progress['session'] != job['session']:
            raise ValueError('Evidence must come from the completed lap in this session')
        for record in progress['records']:
            mission = record['request']['mission']
            for event in record['receipt'].get('details', {}).get('inputEvents') or []:
                kind = event['type']
                if kind == 'rotate':
                    at = event['startedAt']
                    if mission == 'navigation' and event['dx']:
                        yield dict(route=Path(leg['route']['original']).stem, at=at,
                                   previous=previous, expected=event['dx'])
                    previous = max(previous, at)
                elif kind == 'key':
                    previous = max(previous, event['finishedAt'])
                elif kind not in annotations:
                    previous = max(previous, record['observation']['timestamp'])


def recording(job):
    """Validate the seal, file digests and stream continuity, then read its metadata."""
    from advice_recording import recording as verified

    if (job['status'] != 'arrived' or not job['leaseRemoved']
            or not job['stopAcknowledgement'] or job['cleanupErrors']):
        raise ValueError('Wait until the patrol and its adviser retire')
    data = [row for row, _ in verified(job['gpuAdviser']['output'])]
    if not data:
        raise ValueError('The adviser recorded no frames')

    game = job['game']
    epoch = data[0]['header']['sourceEpoch']
    last_id = last_capture = -1
    for row in data:
        header = row['header']
        captured = header['capturedAtUnixMs']
        if (header['windowsSessionId'] != game['windowsSessionId']
                or header['gameProcessId'] != game['processId']
                or header['sourceEpoch'] != epoch
                or header['frameId'] <= last_id or captured <= last_capture):
            raise ValueError('The game, stream or render clock changed during the lap')
        last_id, last_capture = header['frameId'], captured
    return data


def align(events, times, lead=CLOCK_MARGIN_MS):
    """Find the last image that could start inference lead ms before each turn."""
    excluded = collections.Counter()
    pairs = []
    for event in events:
        i = bisect.bisect_right(times, event['at'] - lead) - 1
        if i < 0:
            excluded['noFrame'] += 1
        elif event['at'] - times[i] > MAX_AGE_MS:
            excluded['stale'] += 1
        elif times[i] <= event['previous']:
            excluded['interveningInput'] += 1
        else:
            pairs.append(dict(event, sample=i, ageMs=event['at'] - times[i]))
    return pairs, dict(excluded)


def policy_for(model, embedding, agent):
    """Load the same local weights and decoding configuration used on SIREN."""
    from gpu_adviser import PROFILE, load_policy
    if model == 'p2p':
        return load_policy(embedding, base=agent), dict(observation_profile=PROFILE)

    sys.path.insert(0, str(ROOT/'tools/bettergi-agent'))
    from model_adapters import make_adapter
    goal = read(embedding)['instruction']
    policy = make_adapter(
        "gamescaling",
        source=agent/"sources/GameScaling",
        checkpoint=agent/"models/GameScaling-0.8B-S3",
        cache_root=agent/"compatibility",
        history=0,
        image_width=384,
        cuda_graph=True,
        # Use full prefill. The cache optimization failed numerical parity on SIREN.
        gamescaling_prefix_cache=False,
        max_new_tokens=64,
        instruction=goal,
        dtype="float16",
        sampling="greedy")
    return policy, {}


def seed_sample(seed):
    """Use matching random numbers on the same query image in both histories."""
    import numpy as np
    import torch
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)


def replay(job, metadata, model, embedding, agent, seeds, sampled, *, sampled_only=False):
    """Time one synchronized decision at a time, with no connection to BetterGI."""
    import torch
    from PIL import Image
    from advice_recording import recording as verified

    policy, settings = policy_for(model, embedding, agent)
    first = metadata[0]['header']
    source_size = (first['sourceWidth'], first['sourceHeight'])
    for _ in range(5):
        policy.predict(Image.new('RGB', (192, 192)), source_size, **settings)

    for dense in [True, False] if model == 'p2p' and not sampled_only else [False]:
        for seed in seeds:
            previous = None
            gap = True
            predictions = {}
            for i, (row, pixels) in enumerate(verified(job['gpuAdviser']['output'])):
                if row != metadata[i]:
                    raise ValueError('Adviser recording changed between passes')
                gap = gap or row['resetHistory']
                if not dense and i not in sampled:
                    continue
                h = row['header']
                at = h['capturedAtUnixMs']
                expired = previous is not None and at - previous > HISTORY_GAP_MS
                if model == 'p2p' and (gap or (expired and not dense)):
                    policy.reset()
                previous, gap = at, False

                image = Image.frombytes('RGB', (h['width'], h['height']), pixels)
                seed_sample(seed + i)
                torch.cuda.synchronize()
                started = time.perf_counter()
                raw = policy.predict(image, (h['sourceWidth'], h['sourceHeight']), **settings)
                torch.cuda.synchronize()
                elapsed = (time.perf_counter() - started) * 1000
                step = raw['steps'][0] if raw.get('parseValid') and raw.get('steps') else None
                predictions[i] = dict(dx=step['mouseDx'] if step else None, ms=elapsed)
            yield dict(dense=dense, seed=seed), predictions


def direction_score(pairs, guesses):
    """Separate abstention, parse errors and wrong turns for each direction."""
    scores = {}
    for side in ['left', 'right']:
        counts = collections.Counter(total=0, correct=0, wrong=0, straight=0, invalid=0)
        for p in pairs:
            if (side == 'left') != (p['expected'] < 0):
                continue
            counts['total'] += 1
            dx = guesses[p['sample']]['dx']
            if dx is None:
                counts['invalid'] += 1
            elif dx == 0:
                counts['straight'] += 1
            elif dx * p['expected'] > 0:
                counts['correct'] += 1
            else:
                counts['wrong'] += 1
        scores[side] = dict(counts)
    return scores


def meets_deadline(event, image_at, guess):
    """Require the measured prediction to finish before the mouse starts moving."""
    return image_at + guess['ms'] + CLOCK_MARGIN_MS <= event['at']


def alternatives(pair, times):
    """Earlier images in the same interval between physical inputs."""
    cutoff = max(pair['previous'] + 1, pair['at'] - MAX_AGE_MS)
    start = bisect.bisect_left(times, cutoff)
    return range(start, pair['sample'] + 1)


def summarize(pairs, times, predictions):
    """Score the latest image and the latest image whose prediction was ready."""
    causal = []
    latest_ready = 0
    for pair in pairs:
        for i in reversed(alternatives(pair, times)):
            if i in predictions and meets_deadline(pair, times[i], predictions[i]):
                causal.append(dict(pair, sample=i, ageMs=pair['at']-times[i]))
                latest_ready += i == pair['sample']
                break

    timings = [predictions[p['sample']]['ms'] for p in pairs]
    p95 = statistics.quantiles(timings, n=20, method='inclusive')[-1] if len(timings) > 1 else timings[0]
    return dict(latest=direction_score(pairs, predictions), latestReady=latest_ready,
                inTime=direction_score(causal, predictions), missedDeadline=len(pairs)-len(causal),
                medianMs=statistics.median(timings), p95Ms=p95, eligiblePairs=causal)


def main():
    """Write the evidence and each replicate as it completes. Never overwrite a run."""
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('worker_result', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--model', required=True, choices=['p2p', 'gamescaling'])
    parser.add_argument('--seeds', nargs='+', type=int, default=[137, 941, 2561])
    parser.add_argument('--agent', type=Path, default=ROOT/'artifacts/agent')
    parser.add_argument('--embedding', type=Path, help="Defaults to the live patrol's goal")
    parser.add_argument('--sampled-only', action='store_true', help='Skip the full P2P stream replay')
    args = parser.parse_args()

    job = read(args.worker_result)
    metadata = recording(job)
    times = [r['header']['capturedAtUnixMs'] for r in metadata]
    pairs, exclusions = align(turns(job), times)
    if not pairs:
        raise ValueError('No turns match this recording')
    live_goal = Path(job['gpuAdviser']['ready']['goalEmbedding'])
    goal = args.embedding or live_goal
    live = [dict(dx=r['prediction']['mouseDx']) for r in metadata]

    # P2P's sparse replay gets only decision images. Both the dense replay
    # and stateless GameScaling can also evaluate the earlier alternatives.
    alternatives_to_keep = {i for p in pairs for i in alternatives(p, times)}
    requested = alternatives_to_keep if args.model == 'gamescaling' else {p['sample'] for p in pairs}
    evidence = dict(worker=str(args.worker_result.resolve()), frames=len(times), turns=pairs, excluded=exclusions,
                    liveGoal=read(live_goal)['instruction'], liveScore=direction_score(pairs, live),
                    model=args.model, historyGapMs=HISTORY_GAP_MS if args.model == 'p2p' else None,
                    goal=read(goal)['instruction'], seeds=args.seeds)

    args.output.mkdir(parents=True)
    (args.output/'episode.json').write_text(json.dumps(evidence, indent=2))
    for trial, predictions in replay(job, metadata, args.model, goal, args.agent, args.seeds, requested,
                                     sampled_only=args.sampled_only):
        subset = {i: p for i, p in predictions.items() if i in alternatives_to_keep}
        trial.update(summary=summarize(pairs, times, subset), predictions=subset)
        cadence = 'stream' if trial['dense'] else 'sampled'
        with (args.output/f"{cadence}-{trial['seed']}.json").open('x') as file:
            json.dump(trial, file, indent=2)

    (args.output/'complete').touch(exist_ok=False)


if __name__ == '__main__':
    main()
