"""Audit recorded fixed-route endpoint and software-input evidence; no game or GPU access."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import re
import stat
import statistics

from audit_camera_patrol import audit_camera, compare_patrols, yaw_reversals
from audit_destination_retries import RELEASE_REJECTED, RELEASE_RETRY, RETRY, verify_release_reissues, verify_retry_poses
from hybrid_routes import (COURTYARD_ROUTE, PATROL_STATIONS, STAIR_POST_ROUTE, STREET_PATROL_ROUTE,
                           camera_correction, route_heading, route_points)
from observation_timing import observation_timestamp
from destination_queue_limits import ENDURANCE, STANDARD, queue_limits
from hybrid_routes import SURFACE_ROUTES
from navigation_profiles import COURTYARD_PROFILE,SURFACE_PROFILE,SCOUT_PROFILE,SCOUT_PROFILES,validate_capability,allows_pose_scope,required_profile
from reviewed_scout_route import (ReviewedScoutRoute, ReviewedScoutBatch, load_reviewed_route,
    reviewed_route_policy, reviewed_batch_policy, batch_policy_matches, reviewed_leg_count,
    parse_reviewed_route, require_batch_review)
from policy_rgb_archive import open_recording_jsonl, read_recording_jsonl, recording_metadata


# Keep this independent verifier's expected contract explicit; do not delegate it to the runtime ledger.
EXECUTED_HISTORY_MODE='receipt-verified-executed-actions-v1'
EXECUTED_HISTORY_SOURCE_NAMES=('scout_session.py','audit_scout_obstacle.py','audit_hybrid_run.py',
    'resident_runtime.py','stream_client.py','scout_encounter_guard.py','hybrid_navigation.py',
    'reviewed_scout_route.py','run_patrol_series.py','run_rdp_patrol.py','bridge_transport.py',
    'policy_rgb_archive.py','episode_split.py','observation_timing.py','model_adapters.py',
    'native_combat.py','navigation_profiles.py','p2p_startup.py','p2p_temporal_cache.py',
    'p2p_executed_history.py','p2p_action_codec.py','p2p_loader.py','p2p_compat_attention.py',
    'p2p_sampling.py','p2p_rotary.py','p2p_executed_history_graph.py')


def require(condition, message):
    """Fail closed on incomplete evidence rather than inferring successful gameplay."""
    if not condition:
        raise ValueError(message)


def evidence_bytes(path, maximum):
    """Read one bounded regular local file without following symbolic, junction or hard-link aliases."""
    require(isinstance(path,(str,Path)) and str(path),'Missing local evidence path')
    path=Path(path).absolute()
    require(not str(path).startswith(('\\\\','//')) and path.resolve(strict=True)==path,
            'Linked or remote cached-policy evidence is not admitted')
    with path.open('rb') as stream:
        info=os.fstat(stream.fileno())
        require(stat.S_ISREG(info.st_mode) and info.st_nlink==1 and 0<info.st_size<=maximum,
                'Cached-policy evidence is linked, nonregular or exceeds its bounded size')
        # Read one extra byte beyond the observed size to detect growth without
        # allocating the entire safety ceiling for every small image or source file.
        raw=stream.read(info.st_size+1)
    require(len(raw)==info.st_size and len(raw)<=maximum,'Cached-policy evidence changed size while reading')
    return raw


def evidence_document(path, maximum=1024*1024):
    """Decode a bounded evidence object while hashing its exact original bytes."""
    raw=evidence_bytes(path,maximum)
    value=json.loads(raw.decode('utf-8-sig'))
    require(isinstance(value,dict),'Expected cached-policy evidence object')
    return value,hashlib.sha256(raw).hexdigest()


def executed_history_descriptor(hold):
    """State the expected receipt contract independently of the executable runtime helper."""
    return dict(version=1,historyCommitMode=EXECUTED_HISTORY_MODE,actionHoldMs=hold,maxPendingActions=1,
        requiredReceiptStatus='completed',requiredReceiptReason='horizon_complete',maxAppliedSteps=1,
        postTerminalSourceRequired=True,receiptDeadline='original-proposal-and-lease',
        incompleteReceipt='release-reset-retire',mouseDelta='one-shot-unscaled',durationToken=False,
        maxKeyboardTokens=4,maxMouseButtonTokens=2)


def verify_executed_history_sources(configuration, manifest, session_directory, hold):
    """Bind the independent descriptor to the original archived runtime, never current working files."""
    expected=executed_history_descriptor(hold)
    require(json.dumps(configuration.get('executedHistoryPolicy'),sort_keys=True,allow_nan=False)
            ==json.dumps(expected,sort_keys=True,allow_nan=False)
            and json.dumps(manifest.get('configuration'),sort_keys=True,allow_nan=False)
                ==json.dumps(configuration,sort_keys=True,allow_nan=False),
            'Executed-history policy descriptor or manifest configuration changed')
    sources=configuration.get('executedHistorySourceSha256')
    require(isinstance(sources,dict) and set(sources)==set(EXECUTED_HISTORY_SOURCE_NAMES + (('scout_batch_source_hold.py',) if
                configuration.get('arguments',{}).get('batch_source_hold',False) else ())),
            'Executed-history original source contract is incomplete')
    snapshot=Path(session_directory).parent/'source-snapshot'
    for name,digest in sources.items():
        require(isinstance(digest,str) and re.fullmatch('[a-f0-9]{64}',digest) is not None
                and hashlib.sha256(evidence_bytes(snapshot/name,2*1024*1024)).hexdigest()==digest,
                'Executed-history archived source differs: '+name)


def has_executed_history_evidence(value):
    """Prevent a stripped opt-in declaration from reinterpreting new journals as legacy proposals."""
    if isinstance(value,dict):
        return (any(key.startswith('executedHistory') for key in value)
                or value.get('historyCommitMode')==EXECUTED_HISTORY_MODE
                or value.get('historyCommit')==EXECUTED_HISTORY_MODE or value.get('p2p_executed_history') is True
                or value.get('type')=='p2pExecutedHistory' or value.get('proposalJournalVersion')==3
                or any(has_executed_history_evidence(item) for item in value.values()))
    return isinstance(value,list) and any(has_executed_history_evidence(item) for item in value)


def executed_history_encoding(step, hold):
    """Independently encode the bounded scout selection, not the policy's unexecuted prediction."""
    require(isinstance(step,dict) and set(step)=={'keys','durationMs','mouseDx','mouseDy'}
            and type(step.get('durationMs')) is int and step['durationMs']==hold
            and isinstance(step.get('keys'),list) and all(type(key) is str for key in step['keys'])
            and len(step['keys'])==len(set(step['keys'])) and set(step['keys'])<=set('WASD')
            and all(type(step.get(key)) is int and -(2**31)<=step[key]<2**31 for key in ('mouseDx','mouseDy')),
            'Executed-history selected step changed its hold or scout input scope')
    # These are the pinned upstream token IDs and bucket edges, independent of runtime codec calls.
    keys=sorted({'A':6,'D':7,'W':11,'S':12}[key] for key in step['keys'])
    x=(-500.1,-144.1,-76.1,-46.1,-29.1,-18.1,-11.1,-6.1,-3.1,-1.1,-.1,0,1,3,6,11,18,29,46,76,144,500)
    y=(-150.1,-24.1,-12.1,-7.1,-4.1,-3.1,-1.1,-.1,0,1,3,4,7,12,24,150)
    return dict(keys=keys+[0]*(4-len(keys)),mouseButtons=[0,0],
                mouseDxBin=sum(edge<step['mouseDx'] for edge in x),mouseDyBin=sum(edge<step['mouseDy'] for edge in y))


def verify_executed_history(run, parts, frames, entries, recordings, reuse):
    """Join predictions, chosen actions, terminal receipts and cache commits without runtime callbacks."""
    journals=[]
    for entry in entries:
        path=Path(recordings)/f"{entry['number']:05d}"/'events.jsonl'
        # Early historical fixtures did not retain an event journal; new-mode evidence must have one.
        rows=read_recording_jsonl(path.parent,path.name)[0] if path.is_file() or path.with_suffix('.jsonl.gz').is_file() else []
        require(all(isinstance(row,dict) for row in rows),'Invalid original executed-history journal row')
        journals.append(rows)
    if not reuse or reuse.get('historyCommitMode')!=EXECUTED_HISTORY_MODE:
        require(not any(has_executed_history_evidence(value) for value in (run,parts,list(frames.values()),journals)),
                'Historical route contains undeclared executed-history evidence')
        return None
    batch = 'reviewedScoutBatchPolicy' in reuse
    batch_route = parse_reviewed_route(reuse.get('routeSpec')) if batch else None
    if batch:
        require(type(batch_route) is ReviewedScoutBatch
                and batch_policy_matches(reuse['reviewedScoutBatchPolicy'], batch_route.profile_id,
                    source_hold=reuse['reviewedScoutBatchPolicy'].get('version')==2),
                'Executed-history batch policy or geometry is invalid')
    hold=reuse.get('actionHoldMs')
    require(type(hold) is int and hold in (50,60),'Executed-history audit has no pinned selected hold')
    require(parts and len(parts)==len(entries)==len(journals),'Executed-history segment journal coverage differs')
    previous=None
    before_frames=before_index=before_tokens=0
    previous_client_ns=-1
    committed=rejected=0
    request_ids=set()
    submitted_ids=set()
    reset_count = 0
    batch_endpoints = [event for part in parts for event in part.get('hybridNavigationEvents', [])
                       if event.get('type') == 'hybridEndpointVerified'] if batch else []

    def finite(value):
        """Reject boolean and nonfinite timing values before comparing native clock evidence."""
        return type(value) in (int,float) and math.isfinite(value)

    for part,rows in zip(parts,journals):
        metadata=part.get('policyMetadata') or {}
        require(part.get('historyCommitMode')==EXECUTED_HISTORY_MODE
                and metadata.get('historyCommitMode')==metadata.get('historyCommit')==EXECUTED_HISTORY_MODE
                and type(metadata.get('historyFrames')) is int and metadata['historyFrames']==41
                and part.get('proposalJournal')==dict(version=3,historyCommitMode=EXECUTED_HISTORY_MODE)
                and type(part['proposalJournal']['version']) is int,
                'Executed-history report or model metadata differs from the pinned mode')
        policy=executed_history_descriptor(hold)
        starts=[row for row in rows if row.get('type')=='episodeStart']
        require(json.dumps(part.get('executedHistoryPolicy'),sort_keys=True,allow_nan=False)==json.dumps(policy,sort_keys=True)
                and len(starts)==1 and starts[0].get('sessionId')==part['hello'].get('sessionId')
                and starts[0].get('historyCommitMode')==EXECUTED_HISTORY_MODE
                and starts[0].get('executedHistoryPolicy')==policy and starts[0].get('proposalJournal')==part['proposalJournal'],
                'Executed-history initial episode declaration differs from the selected receipt policy')
        recording=part.get('recording') or {}
        require(all(recording.get(key) is True for key in ('complete','lossless','closed','workerRetired'))
                and recording.get('error') is None and type(part.get('serverDroppedReceipts')) is int
                and part['serverDroppedReceipts']==0
                and all(type(recording.get(key)) is int and recording[key]==0 for key in
                        ('droppedFrames','droppedEvents','droppedObservations','abandonedFrames')),
                'Executed-history recording or native receipt retention is incomplete')
        require(not any(part.get(key) for key in ('navigationClimbActions','navigationClimbRecoveryEvents',
                                                'navigationClimbRecovery','inspectedObstacleRecovery')),
                'Executed-history run retained recovery activity')
        paired=[(index,row) for index,row in enumerate(rows) if row.get('type') in ('proposal','p2pExecutedHistory')]
        decisions=part.get('decisions')
        events=part.get('executedHistoryEvents')
        receipts=part.get('receipts')
        require(isinstance(decisions,list) and isinstance(events,list) and isinstance(receipts,list)
                and all(isinstance(value,dict) for value in decisions+events+receipts)
                and len(paired)==2*len(decisions)==2*len(events)
                and [row.get('type') for _,row in paired]==['proposal','p2pExecutedHistory']*len(decisions),
                'Executed-history proposal/commit journals are missing, duplicated or reordered')
        receipt_rows=[(index,row) for index,row in enumerate(rows) if 'requestId' in row and 'status' in row and 'appliedSteps' in row]
        receipt_ids=[receipt.get('requestId') for receipt in receipts]
        require(all(isinstance(value,str) and value for value in receipt_ids) and len(set(receipt_ids))==len(receipt_ids)
                and len(receipt_rows)==len(receipts)
                and {row.get('requestId') for _,row in receipt_rows}==set(receipt_ids),
                'Executed-history native receipt journal is missing or duplicated')
        terminal={receipt['requestId']:receipt for receipt in receipts}
        journal_terminal={row['requestId']:(index,row) for index,row in receipt_rows}
        accepted_here=set()
        resets = [(index, row) for index, row in enumerate(rows) if 'executedHistoryReset' in row]
        require(batch or not resets, 'Legacy executed history contains undeclared endpoint reset authority')
        if batch:
            holds = [row for row in rows if row.get('type') == 'controlTransition'
                     and row.get('state') == 'held' and row.get('reason') == 'hybridEndpoint']
            require([row for _, row in resets] == holds
                    and all(row in part.get('controlTransitions', []) for _, row in resets),
                    'Batch endpoint reset is missing or differs from its retained control transition')
        reset_cursor = 0

        def apply_endpoint_resets(before_index_in_journal):
            """Replay only the original endpoint reset, without dropping its previous terminal receipt."""
            nonlocal reset_cursor, reset_count, before_frames, before_index, before_tokens, previous_client_ns
            while reset_cursor < len(resets) and resets[reset_cursor][0] < before_index_in_journal:
                reset_index, transition = resets[reset_cursor]
                marker = transition['executedHistoryReset']
                require(type(marker) is dict and type(marker.get('version')) is int and marker['version'] == 1
                        and marker.get('routeSpecSha256') == batch_route.sha256
                        and type(marker.get('endpointOrdinal')) is int and marker['endpointOrdinal'] == reset_count + 1
                        and reset_count < len(batch_endpoints), 'Batch reset changed its ordered endpoint authority')
                endpoint = batch_endpoints[reset_count]
                release = marker.get('release') or {}
                at = transition.get('clientTimeNs')
                before, after = marker.get('before') or {}, marker.get('after') or {}
                fields = {'beforeFrames','afterFrames','validFrames','beforeIndex','afterIndex','beforeValidTokens','afterValidTokens'}
                require(set(before) == set(after) == fields
                        and all(type(value) is int and value >= 0 for value in [*before.values(), *after.values()])
                        and (before['afterFrames'], before['afterIndex'], before['afterValidTokens'])
                            == (before_frames, before_index, before_tokens)
                        and all(after[key] == 0 for key in ('afterFrames','afterIndex','afterValidTokens','validFrames')),
                        'Batch endpoint reset changed the settled history counters')
                predecessor = None if previous is None else {key:previous[key] for key in ('requestId','endedAtMs')}
                require(marker.get('previousReceipt') == predecessor and type(at) is int and at > previous_client_ns
                        and transition.get('type') == 'controlTransition' and transition.get('state') == 'held'
                        and transition.get('reason') == 'hybridEndpoint'
                        and marker.get('arrivalFrameId') == endpoint.get('arrivalFrameId')
                        and release.get('type') == 'released' and release.get('serverNowMs') == endpoint.get('releaseAtMs')
                        and finite(release.get('serverNowMs'))
                        and (previous is None or previous['endedAtMs'] <= release['serverNowMs'])
                        and (release.get('worldReadiness') or {}).get('epoch') == endpoint.get('releaseEpoch')
                        and (release.get('worldReadiness') or {}).get('ready') is False
                        and (release.get('worldReadiness') or {}).get('reason') == 'client_release'
                        and ((release.get('worldReadiness') or {}).get('sourceFrame') or {}).get('captureEpoch') == endpoint.get('sourceEpoch')
                        and any(i < reset_index and event.get('type') == 'scoutEncounterGuardRelease'
                                and event.get('reason') == 'hybridEndpoint' and event.get('response') == release
                                and event.get('payloadBytes') == 0 and event.get('clientTimeNs', at+1) <= at
                                for i, event in enumerate(rows)),
                        'Batch reset lost its exact settled receipt, release ACK or confirmed endpoint')
                before_frames = before_index = before_tokens = 0
                previous_client_ns = at
                reset_count += 1
                reset_cursor += 1

        for number,(decision,event) in enumerate(zip(decisions,events)):
            proposal_index,proposal=paired[number*2]
            apply_endpoint_resets(proposal_index)
            event_index,original=paired[number*2+1]
            require(event==original==decision.get('executedHistory') and event.get('type')=='p2pExecutedHistory'
                    and type(event.get('version')) is int and event['version']==1
                    and event.get('historyCommitMode')==EXECUTED_HISTORY_MODE,
                    'Executed-history report differs from its original event journal')
            frame=frames.get(decision.get('frameId'))
            require(isinstance(frame,dict) and type(frame.get('frameId')) is int and frame['frameId']>0,
                    'Executed-history prediction has no original source frame')
            source=frame.get('sourceFrame') or {}
            observed=observation_timestamp(frame)
            require(isinstance(source.get('captureEpoch'),str) and source['captureEpoch']
                    and type(source.get('timestamp100ns')) is int and source['timestamp100ns']>0 and finite(observed)
                    and all(type(value.get('frameId')) is int for value in (event,proposal,decision))
                    and event.get('frameId')==proposal.get('frameId')==decision['frameId']
                    and event.get('sourceFrame')==source
                    and event.get('observationTimestampMs')==proposal.get('observationTimestampMs')
                        ==decision.get('observationTimestampMs')==observed,
                    'Executed-history prediction source or clock differs from retained native evidence')
            predecessor=None if previous is None else {key:previous[key] for key in ('requestId','endedAtMs')}
            require(event.get('previousReceipt')==proposal.get('executedHistoryPredecessor')
                        ==decision.get('executedHistoryPredecessor')==predecessor
                    and 'executedHistoryPredecessor' in proposal and 'executedHistoryPredecessor' in decision
                    and 'previousReceipt' in event,
                    'Executed-history prediction lost its exact preceding terminal receipt')
            if previous is not None:
                require(frame['frameId']>previous['frameId'] and source['captureEpoch']==previous['sourceFrame']['captureEpoch']
                        and source['timestamp100ns']>previous['sourceFrame']['timestamp100ns'] and observed>previous['endedAtMs'],
                        'Executed-history prediction used a source from before the prior action ended')
            step=event.get('step')
            encoded=executed_history_encoding(step,hold)
            acceptance=decision.get('acceptance') or {}
            model=(decision.get('hybridNavigation') or {}).get('owner')
            require(model in ('hybrid-native','open-p2p') and event.get('modelId')==proposal.get('model')==model
                    and decision.get('steps')==proposal.get('steps')==[step]
                    and json.dumps(event.get('encodedAction'),sort_keys=True,allow_nan=False)==json.dumps(encoded,sort_keys=True)
                    and event.get('acceptance')==proposal.get('acceptance')==acceptance
                    and type(proposal.get('proposalJournalVersion')) is int and proposal['proposalJournalVersion']==3
                    and proposal.get('historyCommitMode')==EXECUTED_HISTORY_MODE
                    and proposal.get('hybridNavigation')==decision.get('hybridNavigation')
                    and 'rawPolicySteps' in proposal and proposal['rawPolicySteps']==decision.get('rawPolicySteps')
                    and proposal.get('historyCommitted') is decision.get('historyCommitted'),
                    'Executed-history chosen action, codec or proposal attribution changed')
            require(acceptance.get('type') in ('accepted','rejected','notSubmitted'),
                    'Executed-history proposal has an unknown admission outcome')
            at=event.get('clientTimeNs')
            require(type(at) is int and at>previous_client_ns,'Executed-history commit clock did not advance')
            previous_client_ns=at
            history=event.get('history') or {}
            fields=('beforeFrames','afterFrames','validFrames','beforeIndex','afterIndex','beforeValidTokens','afterValidTokens')
            require(isinstance(history,dict) and set(history)==set(fields)
                    and all(type(history.get(key)) is int and history[key]>=0 for key in fields)
                    and (history['beforeFrames'],history['beforeIndex'],history['beforeValidTokens'])
                        ==(before_frames,before_index,before_tokens),
                    'Executed-history cache counters reset or lost their preceding state')
            is_accepted=acceptance.get('type')=='accepted'
            require(event.get('outcome')==('committed' if is_accepted else 'rejected')
                    and decision.get('historyCommitted') is is_accepted and event.get('error') is None,
                    'Executed-history acceptance was relabeled as a completed commit')
            arguments=event.get('arguments')
            request=event.get('requestId')
            if arguments is not None:
                require(isinstance(arguments,dict) and isinstance(request,str) and request
                        and request not in submitted_ids
                        and arguments.get('requestId')==acceptance.get('requestId')==request
                        and type(arguments.get('version')) is int and arguments['version']==1
                        and arguments.get('command')=='action' and type(arguments.get('frameId')) is int
                        and type(arguments.get('goalVersion')) is int
                        and all(arguments.get(key)==part['hello'].get(key) for key in ('sessionId','ownerEpoch','goalVersion'))
                        and arguments.get('frameId')==frame['frameId'] and arguments.get('modelId')==model
                        and arguments.get('observedAtMs')==frame.get('capturedAtMs') and arguments.get('steps')==[step]
                        and arguments.get('startBeforeMs')==proposal.get('startBeforeMs')==observed+150
                        and finite(arguments.get('expiresAtMs')) and arguments['expiresAtMs']==observed+700,
                        'Executed-history original action envelope changed')
                submitted_ids.add(request)
            if is_accepted:
                require(arguments is not None and request not in request_ids and event.get('error') is None,
                        'Executed-history accepted request is duplicated, missing or failed')
                receipt=terminal.get(request) or {}
                original_receipt=journal_terminal.get(request)
                require(original_receipt and original_receipt[0]<proposal_index<event_index
                        and original_receipt[1]==receipt==event.get('receipt')
                        and receipt.get('requestId')==request and type(receipt.get('frameId')) is int
                        and receipt['frameId']==frame['frameId']
                        and receipt.get('modelId')==model and receipt.get('status')=='completed'
                        and receipt.get('reason')=='horizon_complete'
                        and finite(acceptance.get('acceptedAtMs')) and receipt.get('acceptedAtMs')==acceptance['acceptedAtMs'],
                        'Executed-history commit lacks its exact positive terminal receipt')
                applied=receipt.get('appliedSteps')
                require(isinstance(applied,list) and len(applied)==1 and type(applied[0].get('index')) is int
                        and applied[0]['index']==0 and all(applied[0].get(key)==step[key] for key in ('keys','mouseDx','mouseDy'))
                        and all(type(applied[0].get(key)) is int for key in ('mouseDx','mouseDy'))
                        and finite(applied[0].get('startedAtMs')) and finite(receipt.get('endedAtMs'))
                        and observed<=acceptance['acceptedAtMs']<=applied[0]['startedAtMs']<=arguments['startBeforeMs']
                        and finite(arguments.get('observedAtMs')) and arguments['observedAtMs']<=acceptance['acceptedAtMs']
                        and receipt['endedAtMs']>=acceptance['acceptedAtMs']+hold
                        and applied[0]['startedAtMs']<receipt['endedAtMs']<arguments['expiresAtMs']
                        and receipt['endedAtMs']<=(60000 if batch else 35000),
                        'Executed-history applied step or positive terminal interval changed')
                before_frames+=1;before_index+=12;before_tokens=min(before_tokens+12,41*12)
                previous=dict(requestId=request,endedAtMs=receipt['endedAtMs'],frameId=frame['frameId'],sourceFrame=source)
                request_ids.add(request);accepted_here.add(request);committed+=1
            else:
                require(event.get('receipt') is None
                        and (arguments is not None if acceptance['type']=='rejected' else arguments is None and request is None),
                        'Executed-history refusal retains a receipt or an unsubmitted request')
                rejected+=1
            require((history['afterFrames'],history['afterIndex'],history['afterValidTokens'],history['validFrames'])
                    ==(before_frames,before_index,before_tokens,min(before_frames,41)),
                    'Executed-history cache advance does not match the completed selected action')
        apply_endpoint_resets(len(rows))
        require(accepted_here==set(terminal),'Executed-history accepted actions and terminal receipts are not a bijection')
    if batch:require(reset_count == reviewed_leg_count(batch_route), 'Batch lacks one reset for every confirmed endpoint')
    require(committed==run.get('acceptedInputActions'),'Executed-history accepted total differs from its commits')
    return dict(historyCommitMode=EXECUTED_HISTORY_MODE,actionHoldMs=hold,committedActions=committed,
                rejectedPredictions=rejected,finalHistoryFrames=before_frames,finalValidHistoryFrames=min(before_frames,41),
                physicalInputDeliveryVerified=False)


def verify_scout_goal_state(value, label, *, decision=False):
    """Allow pause/resume epochs while forbidding pending, applied or failed goal replacement."""
    require(isinstance(value,dict) and type(value.get('policyGoalVersion')) is int and value['policyGoalVersion']==0
            and value.get('goalIntent')=='ground-navigation' and type(value.get('controlEpoch')) is int
            and value['controlEpoch']>=0,'Cached scout goal state changed or is missing: '+label)
    fields=('appliedGoalRequestId',) if decision else ('appliedGoalRequestId','goalRequestId','goalRequestStatus','goalError')
    require(all(key in value and value[key] is None for key in fields)
            and all(value.get(key) is None for key in ('goalRequestId','goalRequestStatus','goalError'))
            and value.get('goalChanges',[])==[],'Cached scout has pending/applied goal changes: '+label)


def verify_scout_review(request, owner, points, spec=None, *, include_native_capability=False, include_ground_capability=False):
    """Independently replay original passive review hashes, source joins and stable start observations."""
    profile=spec.profile_id if spec is not None else required_profile(request['routeId'])
    require(profile in SCOUT_PROFILES and request.get('navigationProfile')==profile,'Reviewed scout profile changed')
    review,review_sha=evidence_document(request.get('reviewFile'),16384)
    require(review_sha==request.get('reviewSha256') and review.get('routeId')==request['routeId']
            and review.get('points')==[list(point) for point in points],'Original scout review or route changed')
    if spec is not None:
        require(review.get('routeSpec')==spec.document() and review.get('routeSpecSha256',spec.sha256)==spec.sha256,
                'Original visual review geometry changed')
    else:
        require('routeSpec' not in review and 'routeSpecSha256' not in review,'Fixed review contains undeclared geometry')
    require_batch_review(review, spec)
    require(review.get('attacksAllowed') is False and type(review.get('maximumLegs')) is int
            and review['maximumLegs']==reviewed_leg_count(spec)
            and type(review.get('inspectedHealth')) is int and type(review.get('inspectedMaximumHealth')) is int
            and 0<review['inspectedHealth']<=review['inspectedMaximumHealth']
            and isinstance(review.get('visualReview'),str) and review['visualReview'].strip(),'Original scout scene/health review is incomplete')
    require(isinstance(review.get('nativeEndpoint'),str),'Missing original native review directory')
    endpoint=Path(review['nativeEndpoint']).absolute()
    plan,plan_sha=evidence_document(endpoint/'plan.json')
    result,result_sha=evidence_document(endpoint/'result.json',4*1024*1024)
    require(plan_sha==request.get('nativePlanSha256') and result_sha==request.get('nativeResultSha256'),
            'Original native plan or result bytes changed')
    require(plan.get('owner')==owner and plan.get('enableInput') is False and plan.get('modelLoaded') is False
            and plan.get('navigationProfile')==profile,'Original native review changed owner or passive scope')
    samples,observations=result.get('stableSamples'),result.get('observations')
    require(result.get('status')=='completed' and result.get('inputEnabled') is False and result.get('modelLoaded') is False
            and result.get('ownerIdleMinimizedAfter') is True and not result.get('error')
            and isinstance(samples,list) and len(samples)==3 and isinstance(observations,list)
            and all(isinstance(frame,dict) for frame in observations),'Original passive review did not complete cleanly')

    def finite(value):
        """Reject boolean and nonfinite observation measurements before arithmetic."""
        return type(value) in (int,float) and (type(value) is int or math.isfinite(value))

    def qualified(frame):
        """Join grounded-looking, fresh native evidence to the directed route's reviewed start."""
        require(isinstance(frame,dict) and type(frame.get('frameId')) is int and frame['frameId']>0,'Invalid reviewed source frame')
        pose,world,source=frame.get('navigationPose') or {},frame.get('frameWorldReadiness') or {},frame.get('sourceFrame') or {}
        require(isinstance(pose,dict) and isinstance(world,dict) and isinstance(source,dict)
                and pose.get('state')=='valid' and type(pose.get('frameId')) is int
                and pose['frameId']==frame['frameId'] and allows_pose_scope(pose,profile)
                and finite(pose.get('positionConfidence')) and .99<=pose['positionConfidence']<=1
                and finite(pose.get('yawConfidence')) and .2<=pose['yawConfidence']<=1
                and finite(pose.get('yawDegrees')),'Reviewed pose is outside its qualified scout scope')
        live,motion,execution=frame.get('worldReadiness'),frame.get('motionEvidence'),frame.get('executionContext')
        require(world.get('ready') is True and type(world.get('sourceFrameId')) is int
                and world['sourceFrameId']==frame['frameId'] and world.get('sourceFrame')==source
                and type(world.get('epoch')) is int and world['epoch']>=0
                and isinstance(live,dict) and live.get('ready') is True,'Reviewed world readiness lost its source join')
        require(isinstance(motion,dict) and motion.get('status')=='normal' and motion.get('spaceKeyMatched') is False
                and finite(frame.get('sourceFrameAgeMs')) and 0<=frame['sourceFrameAgeMs']<=150
                and isinstance(execution,dict) and type(execution.get('lastSequence')) is int and execution['lastSequence']==0,
                'Reviewed image is stale, nongrounded or contains input')
        require(isinstance(source.get('captureEpoch'),str) and source['captureEpoch']
                and type(source.get('timestamp100ns')) is int and source['timestamp100ns']>0
                and finite(source.get('freshnessAtMs')) and math.dist((pose['x'],pose['y']),points[0])<=2,
                'Reviewed source provenance or starting position changed')

    for sample in samples:
        require(sample in observations,'Stable review sample is not an original observation')
        qualified(sample)
    for before,after in zip(samples,samples[1:]):
        a,b=before['sourceFrame'],after['sourceFrame'];p,q=before['navigationPose'],after['navigationPose']
        require(a['captureEpoch']==b['captureEpoch'] and a['timestamp100ns']<b['timestamp100ns']
                and before['frameId']<after['frameId'] and 80<=b['freshnessAtMs']-a['freshnessAtMs']<=250
                and before['frameWorldReadiness'].get('epoch')==after['frameWorldReadiness'].get('epoch')
                and math.dist((p['x'],p['y']),(q['x'],q['y']))<=.35
                and abs((p['yawDegrees']-q['yawDegrees']+180)%360-180)<=3,'Reviewed start is not stable in one source/world epoch')
    name=review.get('imageName')
    require(isinstance(name,str) and Path(name).name==name and name.endswith('.png')
            and not any(char in name for char in '/\\:'),'Invalid original reviewed PNG name')
    image=endpoint/name
    image_sha=hashlib.sha256(evidence_bytes(image,16*1024*1024)).hexdigest()
    metadata,metadata_sha=evidence_document(image.with_suffix('.json'),65536)
    require(metadata_sha==request.get('imageMetadataSha256')
            and image_sha==request.get('imageSha256')==review.get('imageSha256')==metadata.get('imageSha256'),
            'Original reviewed PNG or image metadata bytes changed')
    joined=[frame for frame in observations if frame.get('frameId')==metadata.get('frameId')]
    require(joined and all(frame.get('sourceFrame')==metadata.get('sourceFrame') for frame in joined),'Reviewed PNG lost its native source join')
    # Polls of identical pixels may age; immutable source and recognition results must agree.
    fields=('frameId','sourceFrame','navigationPose','frameWorldReadiness','motionEvidence','groundControlEvidence')
    identity={key:joined[0].get(key) for key in fields}
    require(all({key:frame.get(key) for key in fields}==identity for frame in joined),'Repeated image polls contradict original native evidence')
    valid=[]
    for frame in joined:
        try:qualified(frame)
        except (ValueError,KeyError,TypeError):continue
        valid.append(frame)
    require(valid,'Reviewed PNG has no qualified fresh native observation')
    selected=min(valid,key=lambda frame:frame['sourceFrameAgeMs'])
    from native_combat import scene_capability,validate_frame as validate_combat_frame
    native_capability=scene_capability(result)
    from native_ground_control import scene_capability as ground_scene_capability,require_ground_frame,verify_image_crops,policy as ground_policy
    ground_capability=ground_scene_capability(result)
    if ground_capability is not None:
        require(plan.get('scoutGroundControlPolicy')==ground_policy(),'Reviewed plan omitted its ground-control policy')
        for frame in result['stableSamples']:require_ground_frame(frame,replay_pixels=True)
        verify_image_crops(image,selected)
    if native_capability['version']==2:
        require(validate_combat_frame(selected,native_capability) is not None,
                'Reviewed v2 image lacks its exact native evidence')
    require(selected['sourceFrame']['captureEpoch']==samples[0]['sourceFrame']['captureEpoch']
            and selected['frameWorldReadiness'].get('epoch')==samples[0]['frameWorldReadiness'].get('epoch'),
            'Reviewed PNG belongs to another source/world epoch')
    if include_ground_capability:return review,native_capability,ground_capability
    return (review,native_capability) if include_native_capability else review


def has_scout_guard_evidence(value):
    """Find guard fields or journal markers at any retained level without reinterpreting old HUD evidence."""
    if isinstance(value,dict):
        return (any(key.startswith('scoutEncounterGuard') or key in ('scout_encounter_guard','scoutGroundControlPolicy',
                    'nativeGroundControlObservation','nativeGroundControlGate','groundControlPolicy') for key in value)
                or value.get('groundControlEvidence') is not None
                or any(isinstance(value.get(key),str) and value[key].startswith('scoutEncounterGuard')
                       for key in ('type','endReason'))
                or any(has_scout_guard_evidence(item) for item in value.values()))
    return isinstance(value,list) and any(has_scout_guard_evidence(item) for item in value)


def verify_policy_reuse(run, run_path, proof_path):
    """Opt in to a fresh run's cached Open P2P proof; ordinary audits still require one load."""
    if proof_path is None:
        require(run.get('modelLoads') == 1,'The ordinary route audit requires one model load')
        return None

    document=evidence_document
    verify_scout_goal_state(run,'resident summary')
    require(run.get('goalChanges')==[],'Cached resident goal-change journal is missing or nonempty')

    run_path=Path(run_path).resolve()
    require(Path(proof_path).resolve()==Path(str(run_path)+'.reuse.json'),'Reuse proof is not beside its original run')
    reuse,digest=document(proof_path,16384)
    require(reuse==run.get('policyReuse') and digest==run.get('policyReuseSha256')
            and type(run.get('modelLoads')) is int and run['modelLoads']==0 and run.get('modelLoadSeconds')==0,
            'A cached run must honestly report zero loads and its exact reuse proof')
    require(reuse.get('version')==1 and re.fullmatch('[a-f0-9]{32}',str(reuse.get('sessionId','')))
            and re.fullmatch('[a-f0-9]{32}',str(reuse.get('requestId','')))
            and re.fullmatch('[a-f0-9]{32}',str(run.get('runId','')))
            and reuse.get('runId')==run['runId'],'Reuse evidence belongs to another resident run')
    source=Path(reuse['sessionProof']).absolute()
    require(source.name=='policy-proof.json' and source.parent==run_path.parent.parent.parent
            and run_path.parent.name==reuse['requestId'],'Reuse evidence belongs to another session directory or request')
    session,session_sha=document(source)
    require(session_sha==reuse.get('sessionProofSha256') and session.get('version')==1
            and session.get('kind')=='scout-policy-session' and session.get('sessionId')==reuse['sessionId']
            and type(session.get('modelLoads')) is int and session['modelLoads']==1,
            'The original one-load policy session was not proven')
    configuration=session.get('configuration')
    fingerprint=hashlib.sha256(json.dumps(configuration,sort_keys=True,separators=(',',':'),allow_nan=False).encode()).hexdigest()
    from resident_runtime import OPEN_P2P_SHA256
    require(isinstance(configuration,dict) and fingerprint==session.get('modelConfigurationSha256')==reuse.get('modelConfigurationSha256')
            and session.get('checkpointSha256')==configuration.get('checkpointSha256')==OPEN_P2P_SHA256,
            'Cached model configuration or Open P2P checkpoint changed')
    # The original manifest decides whether this was a guarded worker. Removing a derived
    # proof declaration must never select historical semantics for a newer guarded run.
    manifest,_=document(source.parent/'manifest.json')
    require(manifest.get('sessionId')==session['sessionId'] and manifest.get('modelConfigurationSha256')==fingerprint,
            'Original scout manifest belongs to another policy session')
    require(('scoutEncounterGuardPolicy' in session)==('scoutEncounterGuardPolicy' in manifest),
            'Scout encounter guard declaration differs from the original session manifest')
    require(('scoutEncounterGuardPolicies' in session)==('scoutEncounterGuardPolicies' in manifest)
            and session.get('scoutEncounterGuardPolicies')==manifest.get('scoutEncounterGuardPolicies'),
            'Scout encounter supported policies differ from the original session manifest')
    profile=manifest.get('navigationProfile',SCOUT_PROFILE)
    require(profile in SCOUT_PROFILES and session.get('navigationProfile',SCOUT_PROFILE)==profile,
            'Cached worker navigation profile differs from its original manifest')
    if profile!=SCOUT_PROFILE:
        require(manifest.get('routes')=={} and manifest.get('reviewedScoutRoutePolicy')==reviewed_route_policy(profile)
                and 'scoutEncounterGuardPolicy' in manifest,
                'Northern cached scouting lacks its explicit reviewed-only scope')
    settings=configuration.get('arguments') or {}
    batch = 'reviewedScoutBatchPolicy' in manifest
    require(('reviewedScoutBatchPolicy' in session) == batch
            and (settings.get('reviewed_scout_batch', False) is True) == batch,
            'Cached batch startup authority differs from its original policy session')
    source_hold=settings.get('batch_source_hold',False)
    require(type(source_hold) is bool and (not source_hold or batch),'Undeclared source-hold startup authority')
    if batch:
        require(batch_policy_matches(manifest['reviewedScoutBatchPolicy'], profile,source_hold=source_hold)
                and session['reviewedScoutBatchPolicy'] == manifest['reviewedScoutBatchPolicy']
                and 'hybrid_legs' not in settings and settings.get('action_hold_ms') == 50
                and not any(key in manifest for key in ('inspectedObstacleRecoveryPolicy','inspectedSourceGapRecoveryPolicy')),
                'Cached batch policy, hold or automatic-recovery exclusion changed')
    from native_ground_control import policy as ground_policy,SOURCE_NAMES as ground_source_names
    ground_required='scoutGroundControlPolicy' in manifest
    require(('scoutGroundControlPolicy' in session)==ground_required
            and (settings.get('require_ground_control_layout') is True)==ground_required,
            'Ground-control declaration differs from original manifest or immutable arguments')
    if ground_required:
        require(manifest['scoutGroundControlPolicy']==session['scoutGroundControlPolicy']==configuration.get('groundControlPolicy')==ground_policy(),
                'Ground-control policy changed in the original proof chain')
        hashes=configuration.get('groundControlSourceSha256')
        require(isinstance(hashes,dict) and set(hashes)==set(ground_source_names),'Ground-control runtime source binding is missing')
        archive=source.parent.parent/'source-snapshot'
        for name,digest in hashes.items():
            require(hashlib.sha256(evidence_bytes(archive/name,2*1024*1024)).hexdigest()==digest,
                    'Archived ground-control runtime bytes changed')
    else:
        require('groundControlPolicy' not in configuration and 'groundControlSourceSha256' not in configuration,
                'Historical worker retains an undeclared ground-control policy')
    executed_history=settings.get('p2p_executed_history',False)
    hold=settings.get('action_hold_ms')
    require(type(executed_history) is bool and type(hold) is int
            and hold in ((50,60) if executed_history else (100,)),
            'Cached policy history mode or selected hold is invalid')
    require(settings.get('model')=='open-p2p' and settings.get('history')==41 and settings.get('cuda_graph') is True
            and settings.get('p2p_fast_start') is True and settings.get('goal_intent')=='ground-navigation'
            and settings.get('observation_profile')=='p2p-native-hamming-192-v1'
            and settings.get('max_observation_age_ms')==150
            and (batch or settings.get('hybrid_legs')==1) and run.get('observationProfile')==settings['observation_profile'],
            'The cached policy changed its reviewed preprocessing or action limits')
    worker,owner=session.get('worker'),session.get('owner')
    require(isinstance(worker,dict) and isinstance(owner,dict) and worker==reuse.get('worker') and owner==reuse.get('owner'),
            'The cached worker or native owner identity changed')
    require(type(worker.get('processId')) is int and worker['processId']>0
            and worker['processId'] not in (owner['root']['processId'],owner['child']['processId'])
            and worker.get('windowsSessionId')==owner['child']['windowsSessionId']==run.get('windowsSessionId')
            and all(part.get('processId')==owner['child']['processId'] and part.get('instanceNonce')==owner['child']['instanceNonce']
                    for part in run.get('segments',[])), 'Cached run and worker do not share the exact native child')
    request_path=Path(reuse['requestFile']).absolute()
    require(request_path.parent==source.parent/'requests' and request_path.stem==reuse['requestId'],
            'The cached run is not bound to its original explicit request')
    request,request_sha=document(request_path,16384)
    request_spec = parse_reviewed_route(request['routeSpec']) if 'routeSpec' in request else None
    require((type(request_spec) is ReviewedScoutBatch) == batch,
            'Cached request geometry changed its batch or single-leg authority')
    require(request_sha==reuse.get('requestSha256') and request.get('sessionId')==reuse['sessionId']
            and request.get('requestId')==reuse['requestId'] and request.get('modelConfigurationSha256')==fingerprint
            and type(request.get('maximumLegs')) is int and request['maximumLegs']==reviewed_leg_count(request_spec)
            and request.get('navigationProfile')==reuse.get('navigationProfile')==profile
            and request.get('routeId')==reuse.get('routeId'),
            'The fresh reviewed request changed before reuse audit')
    declarations=(manifest,session,request,reuse)
    require(all(('reviewedScoutBatchPolicy' in value) == batch for value in (*declarations, run)),
            'Batch authority is missing or undeclared in the original proof chain')
    if batch:
        require(all(batch_policy_matches(value['reviewedScoutBatchPolicy'], profile,source_hold=source_hold) for value in (*declarations, run))
                and executed_history and ground_required
                and all(not any(key in value for key in ('obstacleRecovery','sourceGapRecovery')) for value in declarations),
                'Batch proof changed its guard, history or no-retry scope')
    if executed_history:
        require(all(value.get('historyCommitMode')==EXECUTED_HISTORY_MODE
                    and type(value.get('actionHoldMs')) is int and value['actionHoldMs']==hold for value in declarations),
                'Executed-history mode or hold differs across its original proof chain')
        require(run.get('historyCommitMode')==EXECUTED_HISTORY_MODE
                and type(run.get('actionHoldMs')) is int and run['actionHoldMs']==hold,
                'Resident summary executed-history mode or hold differs from its original proof')
        require('scoutEncounterGuardPolicy' in manifest and settings.get('p2p_execution_feedback') is True
                and settings.get('navigation_climb_recovery') is False
                and not settings.get('allow_inspected_obstacle_recovery',False)
                and all(not any(key in value for key in ('inspectedObstacleRecoveryPolicy','recoverySourceSha256',
                                                         'inspectedObstacleRecovery','obstacleRecovery')) for value in declarations),
                'Executed-history scouting cannot retain climb or inspected-obstacle recovery authority')
        verify_executed_history_sources(configuration,manifest,source.parent,hold)
    else:
        require(all('historyCommitMode' not in value for value in declarations)
                and all('actionHoldMs' not in value for value in (session,request,reuse))
                and all(key not in configuration for key in ('executedHistoryPolicy','executedHistorySourceSha256')),
                'Historical cached policy retains an undeclared executed-history mode or hold')
    if 'inspectedSourceGapRecoveryPolicy' in manifest:
        from audit_scout_source_gap import recovery_policy,verify_recovery_request,SOURCE_NAMES
        require(executed_history and ground_required
                and manifest['inspectedSourceGapRecoveryPolicy']==session.get('inspectedSourceGapRecoveryPolicy')==recovery_policy(),
                'Inspected source-gap recovery differs from its explicit original session policy')
        hashes=manifest.get('sourceGapRecoverySourceSha256')
        require(isinstance(hashes,dict) and set(hashes)==set(SOURCE_NAMES)
                and session.get('sourceGapRecoverySourceSha256')==hashes,
                'Inspected source-gap runtime source binding is missing')
        for name,digest in hashes.items():
            require(hashlib.sha256(evidence_bytes(source.parent.parent/'source-snapshot'/name,2*1024*1024)).hexdigest()==digest,
                    'Archived inspected source-gap runtime bytes changed')
        require(('sourceGapRecovery' in request)==('sourceGapRecovery' in reuse),
                'Inspected source-gap successor lost its original request binding')
        if 'sourceGapRecovery' in request:
            require(request['sourceGapRecovery']==reuse['sourceGapRecovery'],
                    'Inspected source-gap request and reuse witness differ')
            verify_recovery_request(request,request['sourceGapRecovery'],owner)
    else:
        require(all(not any(key in value for key in ('inspectedSourceGapRecoveryPolicy','sourceGapRecoverySourceSha256',
                                                     'sourceGapRecovery','inspectedSourceGapRecovery'))
                    for value in declarations),
                'Historical scout retains undeclared source-gap recovery authority')
    spec=None
    if 'routeSpec' in reuse or 'routeSpec' in request:
        spec=parse_reviewed_route(request.get('routeSpec'))
        require(session.get('reviewedScoutRoutePolicy')==reviewed_route_policy(profile) and spec.profile_id==profile
                and reuse.get('routeSpec')==request['routeSpec']==spec.document()
                and reuse.get('routeSpecSha256')==request.get('routeSpecSha256')==spec.sha256
                and reuse['routeId']==spec.route_id,'Cached geometry differs from its explicitly authorized reviewed request')
    else:
        require('routeSpecSha256' not in reuse and 'routeSpecSha256' not in request,'Geometry digest has no explicit specification')
        require(required_profile(request['routeId'])==profile,'Cached fixed route changed scout scope')
    review,native_capability,ground_capability=verify_scout_review(request,owner,
        spec.points if spec is not None else route_points(request['routeId']),spec,include_ground_capability=True)
    require((ground_capability is not None)==ground_required,'Reviewed ground-control contract differs from original worker')
    if 'scoutEncounterGuardPolicy' in session:
        from scout_encounter_guard import binding_from_review,declared_guard_policies,validate_binding
        expected=binding_from_review(review,request['reviewSha256'],native_capability,ground_capability)
        policies=declared_guard_policies(manifest)
        require(declared_guard_policies(session)==policies and expected['policy'] in policies
                and manifest.get('stopTemperatureC')==78 and manifest.get('sourceFreshnessMs')==150
                and manifest.get('actionHoldMs')==hold and manifest.get('legDeadlineSeconds')==35
                and settings.get('native_combat_observation') is True,
                'Scout encounter guard session policy or unchanged limits differ')
        require(all(validate_binding(value.get('scoutEncounterGuard'))==expected for value in (request,reuse,run)),
                'Scout encounter guard baseline differs from the original review')
    else:
        # Old recordings retain their original unguarded semantics; never infer a guard retroactively.
        require(not any(has_scout_guard_evidence(value) for value in (manifest,session,request,reuse,run)),
                'Historical scout evidence retains an undeclared encounter guard')
    return reuse


def has_batch_source_hold_evidence(value):
    """Refuse namespace stripping into an older batch or single-leg audit contract."""
    if isinstance(value,dict):
        return (any(key.startswith('scoutBatchSourceHold') for key in value)
                or str(value.get('type','')).startswith('scoutBatchSourceHold')
                or any(has_batch_source_hold_evidence(item) for item in value.values()))
    return isinstance(value,list) and any(has_batch_source_hold_evidence(item) for item in value)


def verify_batch_source_hold(run, parts, frames, entries, recordings, reuse):
    """Replay one idle release against original transactions, receipt history and unchanged clocks."""
    EVENT_PREFIX='scoutBatchSourceHold'
    from reviewed_scout_route import batch_source_hold_policy
    from scout_encounter_guard import sensor_frame
    from native_ground_control import validate_frame as validate_ground_frame
    journals=[]
    for entry in entries:
        path=Path(recordings)/f"{entry['number']:05d}"/'events.jsonl'
        journals.append(read_recording_jsonl(path.parent,path.name)[0] if path.is_file() or path.with_suffix('.jsonl.gz').is_file() else [])
    policy=(reuse or {}).get('reviewedScoutBatchPolicy') or {}
    enabled=policy.get('version')==2
    if not enabled:
        require(not any(has_batch_source_hold_evidence(value) for value in (run,parts,journals)),
                'Undeclared batch source-hold evidence')
        return None
    from scout_batch_source_hold import BatchSourceHold, RELEASE_REASON, immutable_frame
    route=parse_reviewed_route(reuse['routeSpec'])
    require(type(route) is ReviewedScoutBatch and batch_policy_matches(policy,route.profile_id,source_hold=True)
            and len(parts)==len(entries)==1,'Source hold changed batch or single native lease authority')
    part,rows=parts[0],journals[0]
    descriptor=batch_source_hold_policy()
    require(part.get('scoutBatchSourceHoldPolicy')==descriptor,'Source-hold segment policy changed')
    selected=[row for row in rows if str(row.get('type','')).startswith(EVENT_PREFIX)]
    require(selected==part.get('scoutBatchSourceHoldEvents'),'Source-hold report and original journal differ')
    leases=[row for row in selected if row['type']==EVENT_PREFIX+'Lease']
    require(len(leases)==1,'Source-hold original lease clock is missing or repeated')
    lease=leases[0]
    native={key:part['hello'][key] for key in ('sessionId','ownerEpoch','goalVersion')}
    require(lease.get('lease')==native and lease.get('routeSpecSha256')==route.sha256
            and all(type(lease.get(key)) is int for key in ('startedClientNs','deadlineClientNs','clientTimeNs'))
            and 0 < lease['deadlineClientNs']-lease['startedClientNs'] <= 60_000_000_001
            and 0 < lease.get('remainingSeconds',0) <= lease.get('requestedSeconds',0) <= 60
            and abs(lease['deadlineClientNs']-lease['startedClientNs']-lease['remainingSeconds']*1e9)<=2,
            'Source-hold original batch clock changed')
    machine=BatchSourceHold(descriptor,route.profile_id,route.sha256,native,part['scoutEncounterGuard'])
    guard_rows={};history=[];leg=None;legs=[];transaction=None;last_ns=-1;trigger=None;release_rows=[];paired=[]
    pending_endpoint=None;endpoint_transitions=[]
    decisions={row.get('acceptance',{}).get('requestId'):row for row in part['decisions']
               if row.get('acceptance',{}).get('type')=='accepted'}
    for row in rows:
        kind=row.get('type')
        if kind=='scoutEncounterGuardObservation':guard_rows[row['clientReceivedNs']]=row
        if kind=='p2pExecutedHistory':history.append(row)
        if kind=='scoutEncounterGuardRelease' and row.get('reason')==RELEASE_REASON:release_rows.append(row)
        if kind=='controlTransition' and row.get('reason')=='hybridEndpoint':endpoint_transitions.append(row)
        if kind=='hybridEndpointVerified' and machine.selection_barrier:
            require(pending_endpoint is None and row in part['hybridNavigationEvents'],
                    'Source-hold endpoint is missing or repeated')
            pending_endpoint=row
        if not str(kind).startswith(EVENT_PREFIX):continue
        now=row.get('clientTimeNs')
        require(type(now) is int and now>=last_ns,'Source-hold event clock regressed')
        last_ns=now
        require(pending_endpoint is None or kind==EVENT_PREFIX+'Endpoint',
                'Source-hold endpoint retirement was skipped or detached')
        if kind==EVENT_PREFIX+'Lease':
            require(row==lease and transaction is None,'Source-hold lease changed')
        elif kind==EVENT_PREFIX+'Leg':
            ordinal=row.get('completedLegs')
            require(type(ordinal) is int and ordinal==len(legs) and ordinal<len(route.points)-1
                    and row.get('routeSpecSha256')==route.sha256
                    and row.get('target')==list(route.points[ordinal+1])
                    and row.get('targetName')==f'waypoint-{ordinal+1}'
                    and type(row.get('legDeadlineClientNs')) is int
                    and 0 < row['legDeadlineClientNs']-now <= 35_000_000_000
                    and now<lease['deadlineClientNs'],'Source-hold leg clock or target was renewed')
            original=([event for event in part['hybridNavigationEvents'] if event['type']=='hybridStartVerified']
                      if ordinal==0 else [event for event in part['hybridNavigationEvents']
                          if event['type']=='hybridEndpointVerified' and event['completedLegs']==ordinal])
            require(len(original)==1 and row['legStartedAtMs']==(original[0]['atMs'] if ordinal==0
                    else original[0]['samples'][-1]['atMs']),'Source-hold leg did not start at the original endpoint')
            require(not machine.waiting and transaction is None,'Waypoint changed during source hold')
            leg=row;legs.append(row)
        elif kind==EVENT_PREFIX+'Transaction':
            if row.get('phase')=='begin':
                require(transaction is None and leg is not None,'Prediction transaction overlapped')
                matching=[item for item in part['decisions'] if item['frameId']==row.get('frameId')]
                require(len(matching)==1 and row.get('sourceFrame')==frames[row['frameId']]['sourceFrame']
                        and now <= matching[0]['frameTiming']['predictionStartedAtClientNs'],
                        'Source-hold reservation does not precede its exact prediction')
                machine.begin_prediction(frames[row['frameId']]);transaction=row
            else:
                require(row.get('phase')=='settled' and transaction is not None and history
                        and row.get('frameId')==transaction.get('frameId')==history[-1]['frameId']
                        and row.get('sourceFrame')==transaction.get('sourceFrame')==history[-1]['sourceFrame']
                        and row.get('outcome')==history[-1]['outcome']
                        and transaction['clientTimeNs']<=history[-1]['clientTimeNs']<=now,'Prediction reservation ended without exact feedback')
                machine.finish_prediction();paired.append(row['frameId']);transaction=None
        elif kind==EVENT_PREFIX+'Endpoint':
            endpoint=row.get('endpoint');transition=row.get('transition');frame=row.get('frame') or {}
            require(pending_endpoint is not None and endpoint==pending_endpoint
                    and transition in endpoint_transitions and transition in part['controlTransitions']
                    and transaction is None and history and history[-1]==machine.runtime['settled']
                    and immutable_frame(frames.get(frame.get('frameId'),{}))==immutable_frame(frame),
                    'Source-hold endpoint marker is detached from original controller/source evidence')
            validate_ground_frame(frame,replay_pixels=True)
            require(machine.verified_endpoint(endpoint,transition,frame,now)==row,
                    'Source-hold endpoint differs from exact replay')
            pending_endpoint=None
        elif kind==EVENT_PREFIX+'Trigger':
            runtime=row.get('runtime') or {};prior=row.get('previous') or {}
            old=guard_rows.get(prior.get('clientTimeNs'))
            require(old is not None and old['state']['state']=='ready'
                    and old['frame']==sensor_frame(prior['frame'])
                    and immutable_frame(frames.get(prior['frame']['frameId'],{}))==immutable_frame(prior['frame']),
                    'Stale repeat has no original healthy capture/poll')
            require(transaction is None and history and runtime.get('settled')==history[-1]
                    and history[-1]['outcome']=='committed' and leg is not None,
                    'Source hold crossed a pending prediction or unsettled predecessor')
            decision=decisions.get(history[-1]['requestId']) or {}
            require(runtime.get('lastAcceptedClientNs')==history[-1].get('acceptedAtClientNs')
                    ==decision.get('executedHistoryAcceptedClientNs')
                    and type(runtime.get('lastAcceptedClientNs')) is int
                    and runtime['lastAcceptedClientNs']<=history[-1]['clientTimeNs']<=now,
                    'Source hold renewed the original acceptance clock')
            require(runtime.get('acceptedActions')==runtime.get('terminalReceipts')==runtime.get('historyCommits')
                    ==sum(item['outcome']=='committed' for item in history)
                    and runtime.get('deadlineClientNs')==lease['deadlineClientNs']
                    and all(runtime.get(key)==leg[key] for key in
                        ('target','targetName','completedLegs','legStartedAtMs','legDeadlineClientNs')),
                    'Source hold changed receipt accounting, target or original clocks')
            machine.remember_healthy(prior['frame'],prior['clientTimeNs'],prior['roundTripMs'],old['state'])
            require(machine.last==prior and machine.observe(row['frame'],now,runtime,row['roundTripMs'])==row,
                    'Source-hold trigger differs from exact stale-repeat replay')
            trigger=row
        elif kind==EVENT_PREFIX+'Release':
            require(trigger is not None and machine.acknowledge_release(row['response'],row['payloadBytes'],now,row['runtime'])==row,
                    'Source-hold release differs from exact ACK replay')
        elif kind==EVENT_PREFIX+'Observation':
            validate_ground_frame(row['frame'],replay_pixels=True)
            require(machine.observe(row['frame'],now,row['runtime'],row['roundTripMs'])==row,
                    'Source-hold confirmation differs from original native evidence')
            if row['qualified']:
                require(immutable_frame(frames.get(row['frame']['frameId'],{}))==immutable_frame(row['frame']),
                        'Source-hold confirmation lacks its original RGB source')
        else:raise ValueError('Unknown source-hold event')
    require(len(paired)==len(set(paired)) and paired==[item['frameId'] for item in part['decisions']]
            ==[item['frameId'] for item in part['executedHistoryEvents']],
            'Source-hold transactions do not cover every original prediction/history result')
    require(transaction is None and pending_endpoint is None and not machine.waiting and machine.snapshot()==part.get('scoutBatchSourceHoldState'),
            'Source hold ended with pending prediction, recovery or changed state')
    require(len(release_rows)==machine.used,'Source hold lacks its unique existing guard disarm')
    if machine.used:
        ack=machine.release
        require(part.get('scoutBatchSourceHoldReleaseReplies')==[ack]
                and release_rows[0]['response']==ack['response'] and release_rows[0]['payloadBytes']==ack['payloadBytes']
                and release_rows[0]['clientTimeNs']==ack['clientTimeNs'],
                'Source hold disarm differs from its exact retained release ACK')
    return dict(policy=descriptor,holds=machine.used,confirmingSources=len(machine.sources),
                retainedExecutedHistory=True,originalClocksPreserved=True,physicalInputDeliveryVerified=False)


def expand_scout_guard_snapshot(state, release_context):
    """Resolve only the current already-replayed release, preserving historical inline state."""
    release=state.get('lastRelease') if isinstance(state,dict) else None
    if not isinstance(release,dict) or 'executionContextReference' not in release:
        return state
    reference=release['executionContextReference']
    response=release.get('response')
    require(isinstance(reference,dict) and release_context is not None
            and isinstance(response,dict) and 'executionContext' not in response,
            'Scout release context reference is missing, mixed or has no causal release')
    expected,context=release_context
    require(json.dumps(reference,sort_keys=True,allow_nan=False)
            ==json.dumps(expected,sort_keys=True,allow_nan=False)
            and type(release.get('number')) is int and release['number']==expected['releaseNumber']
            and state.get('bindingSha256')==expected['bindingSha256']
            and type(state.get('releases')) is int and state['releases']==expected['releaseNumber'],
            'Scout release context reference changed identity, version or digest')
    # Copy only the three dictionaries on the changed path. The exact retained
    # context stays read-only; no growing reference table or repeated hashing.
    expanded=dict(release,response=dict(response,executionContext=context))
    expanded.pop('executionContextReference')
    return dict(state,lastRelease=expanded)


def verify_scout_guard(run, parts, frames, entries, recordings, reuse, *, allow_stale_stop=False):
    """Replay guarded sensor intake independently and join every accepted dispatch to its latest safe poll."""
    require(type(allow_stale_stop) is bool,'Invalid failed-source replay mode')
    binding=reuse.get('scoutEncounterGuard') if reuse else None
    if binding is None:
        require(not any(has_scout_guard_evidence(value) for value in (run,reuse,parts,list(frames.values()))),
                'Historical scout evidence retains an undeclared encounter guard')
        for entry in entries:
            journal=Path(recordings)/f"{entry['number']:05d}"/'events.jsonl'
            # Early clean recordings did not require this journal. When retained, its
            # guard namespace cannot disappear merely by stripping report declarations.
            if journal.is_file() or journal.with_suffix('.jsonl.gz').is_file():
                with open_recording_jsonl(journal) as stream:
                    for line in stream:
                        require(not has_scout_guard_evidence(json.loads(line)),
                                'Historical scout journal retains an undeclared encounter guard')
        return None
    from scout_encounter_guard import ScoutEncounterGuard,sensor_frame,validate_binding
    guard=ScoutEncounterGuard(binding)
    release_context=None
    observations=[]
    dispatches={}
    first_frames={}
    previous_ns=-1
    for entry,part in zip(entries,parts):
        require(validate_binding(part.get('scoutEncounterGuard'))==binding,'Segment scout guard binding changed')
        # Old reports retain their original schema; every v2 lease must retain both sides of negotiation.
        if guard.native_capability['version']==2 or 'nativeCombatObservation' in part:
            from native_combat import validate_capability as validate_combat_capability
            validate_combat_capability(part.get('nativeCombatObservation'),guard.native_capability)
            validate_combat_capability((part.get('hello') or {}).get('combatObservation'),guard.native_capability)
        if guard.ground_capability is not None:
            from native_ground_control import validate_capability as validate_ground_capability,validate_frame as validate_ground_frame
            validate_ground_capability(part.get('nativeGroundControlObservation'))
            validate_ground_capability((part.get('hello') or {}).get('groundControlObservation'))
            acknowledgement=part.get('nativeGroundControlGate') or {}
            require(acknowledgement.get('type')=='groundControlLayout' and acknowledgement.get('requiredForInput') is True,
                    'Native ground-control gate was not explicitly acknowledged')
            validate_ground_capability(acknowledgement.get('capability'))
            require((part.get('hybridNavigation') or {}).get('requireGroundControls') is True,
                    'Hybrid endpoint verifier omitted positive ground-control evidence')
        from policy_rgb_archive import DispatchFrames
        dispatch_frames = DispatchFrames()
        with open_recording_jsonl(Path(recordings)/f"{entry['number']:05d}"/'events.jsonl') as stream:
            for line in stream:
                event=json.loads(line)
                if event.get('type')=='scoutEncounterGuardRelease':
                    at=event.get('clientTimeNs')
                    require(type(at) is int and at>=previous_ns,'Scout release clock crossed intake or dispatch')
                    replay=guard.acknowledge_release(event.get('response'),event.get('payloadBytes'),at,event.get('reason'))
                    require(type(event.get('number')) is int and event['number']==guard.releases,
                            'Scout release number changed')
                    # Only this full release can authorize its own and later
                    # snapshots. Replace the previous cache; never index ahead.
                    release_context=None
                    if 'executionContext' in event['response']:
                        context=event['response']['executionContext']
                        digest=hashlib.sha256(json.dumps(context,sort_keys=True,separators=(',', ':'),
                            allow_nan=False).encode('utf-8')).hexdigest()
                        reference=dict(version=1,kind='scout-release-context-v1',bindingSha256=guard.sha256,
                                       releaseNumber=guard.releases,sha256=digest)
                        release_context=(reference,context)
                    require(dict(replay,state=expand_scout_guard_snapshot(replay.get('state'),release_context))
                            ==dict(event,state=expand_scout_guard_snapshot(event.get('state'),release_context)),
                            'Scout release acknowledgement or disarm transition changed')
                    previous_ns=at
                    continue
                if event.get('type')=='scoutEncounterGuardDispatch':
                    event=dispatch_frames.decode(event)
                    marker=event.get('marker') or {}
                    at=marker.get('clientDispatchNs')
                    request_id=event.get('requestId')
                    require(type(at) is int and at>=previous_ns and isinstance(request_id,str)
                            and request_id not in dispatches,'Scout dispatch journal identity or clock changed')
                    require(guard.check_dispatch(event.get('frame') or {},at)==marker
                            and expand_scout_guard_snapshot(event.get('state'),release_context)
                            ==expand_scout_guard_snapshot(guard.snapshot(),release_context),'Scout dispatch gate differs from sensor replay')
                    dispatches[request_id]=event
                    previous_ns=at
                    continue
                if event.get('type')!='scoutEncounterGuardObservation':continue
                if guard.ground_capability is not None and event.get('frame',{}).get('type')=='frame':
                    validate_ground_frame(event['frame'],replay_pixels=True)
                at=event.get('clientReceivedNs')
                require(type(at) is int and at>previous_ns,'Scout guard intake clock did not advance')
                replay=guard.observe(event.get('frame') or {},at)
                require(dict(replay,state=expand_scout_guard_snapshot(replay.get('state'),release_context))
                        ==dict(event,state=expand_scout_guard_snapshot(event.get('state'),release_context)),
                        'Scout guard journal changed its source, evidence, or decision')
                # Only the separate failed-prefix auditor may replay this exact failure.
                # The normal route audit still rejects every guard trip, including stale sources.
                require(guard.trip is None or (allow_stale_stop and guard.trip.get('reason')=='nativeSensorStale'),
                        'Scout encounter/health stop cannot prove a completed route')
                dispatch_frames.remember(event)
                observations.append(event)
                previous_ns=at
                frame=event['frame']
                if frame.get('type')=='frame':first_frames.setdefault(frame['frameId'],frame)
        require(expand_scout_guard_snapshot(part.get('scoutEncounterGuardState'),release_context)
                ==expand_scout_guard_snapshot(guard.snapshot(),release_context),'Segment scout guard state differs from intake replay')
        if guard.ground_capability is not None:
            from native_ground_control import require_ground_frame
            for proof in part.get('hybridNavigationEvents',[]):
                if proof.get('type') in ('hybridStartVerified','hybridEndpointVerified'):
                    for sample in proof.get('samples',[]):
                        require_ground_frame(frames.get(sample.get('frameId')) or {},replay_pixels=True)
    require(guard.admitted and observations
            and expand_scout_guard_snapshot(run.get('scoutEncounterGuardState'),release_context)
                ==expand_scout_guard_snapshot(guard.snapshot(),release_context),
            'Resident scout guard admission or final state is missing')
    require(set(first_frames)==set(frames) and all(first_frames[key]==sensor_frame(frame) for key,frame in frames.items()),
            'Scout guard sources differ from the original retained native observations')
    for decision in (decision for part in parts
                     for decision in part.get('decisions',[])+part.get('navigationClimbActions',[])):
        if decision.get('acceptance',{}).get('type')!='accepted':continue
        marker=decision.get('scoutEncounterGuard') or {}
        dispatched=dispatches.get(decision['acceptance'].get('requestId')) or {}
        index=marker.get('observationIndex')
        require(type(index) is int and 1<=index<=len(observations),'Accepted scout action lacks its guard intake boundary')
        event=observations[index-1]
        at=marker.get('clientDispatchNs')
        require(marker==dispatched.get('marker') and dispatched.get('frame')==sensor_frame(frames[decision['frameId']])
                and marker.get('bindingSha256')==guard.sha256 and marker.get('frameId')==decision['frameId']
                and event['state']['state']=='ready' and event['state']['trip'] is None
                and marker.get('latestFrameId')==event['state']['lastObservation']['frame']['frameId']
                and type(at) is int and event['clientReceivedNs']<=at
                and (index==len(observations) or at<observations[index]['clientReceivedNs']),
                'Scout dispatch crossed a newer sensor intake or changed its guard binding')
    result=dict(bindingSha256=guard.sha256,observations=len(observations),distinctSources=guard.distinct_sources,
                releases=guard.releases)
    if allow_stale_stop:result['terminalReason']=(guard.trip or {}).get('reason')
    return result


# Derive the expected sequence independently of the planner's leg-advance logic.
PATROL_ORDER = ('stair-front', 'sidewalk-junction', 'west-lamp', 'sidewalk-junction', 'stair-front')


def destination_edges(plan):
    """Independently expand requests on the surveyed three-station line, including direction and ownership."""
    stations = PATROL_ORDER[:3]
    specs = plan.get('requests')
    require(plan.get('version') == 2 and plan.get('mode') == 'destinations' and plan.get('start') in stations
            and isinstance(specs, list) and 2 <= len(specs) <= 4
            and type(plan.get('confirmFirstArrival',False)) is bool, 'Invalid reviewed destination plan')
    edges = []
    here = stations.index(plan['start'])
    for ordinal, spec in enumerate(specs, 1):
        destination = spec.get('destination')
        require(destination in stations and spec.get('targets') == [destination] and 'circuits' not in spec,
                'Each request must name and photograph one reviewed destination')
        goal = stations.index(destination)
        require(goal != here, 'Destination request must require actual movement')
        step = 1 if goal > here else -1
        for index in range(here, goal, step):
            edges.append((stations[index], stations[index+step], ordinal, destination))
        here = goal
    return edges


def batch_edges(plans, *, max_batches=12):
    """Expand the separately committed plans in sequence, preserving global request and segment numbers."""
    require(type(max_batches) is int and 1 <= max_batches <= ENDURANCE.batches
            and isinstance(plans,list) and 1 <= len(plans) <= max_batches, 'Invalid destination batch budget')
    edges, ordinal, station = [], 0, None
    for i,plan in enumerate(plans):
        require(i == 0 or plan.get('start') == station and not plan.get('confirmFirstArrival'),
                'Successor plan starts at another station or requests an undeclared confirmation')
        directed = destination_edges(plan)
        edges.extend((a,b,n+ordinal,g) for a,b,n,g in directed)
        ordinal += len(plan['requests'])
        station = directed[-1][1]
    return edges


def check_patrol_leg(row, completed, edges=None):
    """Bind source and target names to a particular traversal, including the two visits to B."""
    if edges is not None:
        require(0 <= completed < len(edges) and row.get('navigationMode') == 'itinerary'
                and row.get('segmentIndex') == completed
                and (row.get('fromStation'),row.get('toStation'),row.get('destinationOrdinal'),
                     row.get('requestedDestination')) == edges[completed], 'Directed edge or request differs from plan')
        return
    index = completed % 4
    require((row.get('segmentIndex'), row.get('circuit'), row.get('fromStation'), row.get('toStation')) ==
            (index, completed//4+1, PATROL_ORDER[index], PATROL_ORDER[index+1]), 'Patrol segment identity differs')


def audit_shadow(decisions, frames, receipts, entries, recordings, route, checkpoint, edges=None):
    """Reproduce archived shadow predictions directly from the named weights and original proposal inputs."""
    from steering_head import SteeringHead
    from train_steering import applied_label, steering_point
    head = SteeringHead.load(checkpoint)
    journal = {}
    for e in entries:
        with open_recording_jsonl(Path(recordings)/f"{e['number']:05d}"/'events.jsonl') as stream:
            for line in stream:
                row = json.loads(line)
                if row.get('type') == 'proposal':
                    require(row['frameId'] not in journal, 'Duplicate shadow evaluation source')
                    journal[row['frameId']] = row
    elapsed, predictions, labelled, correct = [], 0, 0, 0
    for d in decisions:
        h, s, f = d['hybridNavigation'], d.get('steeringShadow') or {}, frames[d['frameId']]
        j = journal.pop(d['frameId'], {})
        require(s.get('checkpointId') == head.checkpoint_id and j.get('steeringShadow') == s
                and j.get('rawPolicySteps') == d.get('rawPolicySteps') and j.get('hybridNavigation') == h
                and j.get('model') == h.get('owner') and j.get('acceptance') == d.get('acceptance')
                and h.get('owner') in ('hybrid-native','open-p2p','calibrated-camera'),
                'Shadow result, source proposal, input ownership or checkpoint differs')
        point = steering_point(route, h, edges)
        require(point is not None and type(s.get('elapsedUs')) in (float,int) and math.isfinite(s['elapsedUs'])
                and s['elapsedUs'] >= 0, 'Missing shadow target or timing')
        prediction = head.predict(f, point, d.get('rawPolicySteps',h.get('modelSteps',[])))
        require('prediction' in s and s['prediction'] == prediction, 'Shadow score differs from exact checkpoint replay')
        elapsed.append(s['elapsedUs'])
        predictions += int(prediction is not None)
        label = applied_label(d, f, receipts.get((d.get('acceptance') or {}).get('requestId')))
        if label and prediction:
            labelled += 1
            correct += int(prediction['actionClass'] == label)
    require(not journal and elapsed, 'A shadow proposal is missing from the decision report')
    return dict(checkpointId=head.checkpoint_id, verifiedEvaluations=len(elapsed), classified=predictions,
                abstained=len(elapsed)-predictions, medianElapsedUs=statistics.median(elapsed),
                eligibleNativeLabels=labelled, nativeLabelMatches=correct)


def audit_patrol(start, endpoints, events, frames, parts, run, accepted, receipts, epoch, edges=None, failure_prefix=False):
    """Require an actual arrival, release, traversal and software forward input for each directed leg."""
    require(run.get('runId') and all(p.get('residentRunId') == run['runId'] and p.get('model') == 'open-p2p'
            and p.get('policyMetadata', {}).get('graphCaptureValidated') is True
            and p.get('serverDroppedReceipts') == 0 for p in parts), 'Patrol lacks one resident GPU policy trial')
    ordered = sorted(frames.values(), key=lambda f: f['frameId'])
    require(all((f.get('sourceFrame') or {}).get('captureEpoch') == epoch for f in ordered)
            and all(a['sourceFrame']['timestamp100ns'] < b['sourceFrame']['timestamp100ns']
                    and observation_timestamp(a) < observation_timestamp(b) for a,b in zip(ordered, ordered[1:])),
            'Patrol recording changed capture generation or reused a source')
    check_patrol_leg(start, 0, edges)
    first, next_station = edges[0][:2] if edges is not None else PATROL_ORDER[:2]
    require(start.get('sourceEpoch') == epoch and start.get('station') == first and start.get('target') == next_station,
            'Patrol did not start at its reviewed admission station')
    samples = start.get('samples') or []
    require(len(samples) == 3 and samples[-1]['frameId'] == start['frameId'] and samples[-1]['atMs'] == start['atMs'],
            'Patrol admission lacks three source poses')
    for i, s in enumerate(samples):
        f = frames.get(s['frameId']) or {}
        p = f.get('navigationPose') or {}
        require(p.get('frameId') == s['frameId'] and p.get('state') == 'valid' and p.get('layerId') == 'City_102'
                and .99 <= p['positionConfidence'] <= 1 and .2 <= p['yawConfidence'] <= 1
                and (f.get('frameWorldReadiness') or {}).get('ready') is True
                and (f.get('motionEvidence') or {}).get('status') == 'normal'
                and f['motionEvidence'].get('spaceKeyMatched') is False and observation_timestamp(f) == s['atMs']
                and all(p[k] == s[k] for k in ('x','y','yawDegrees')) and math.dist((p['x'],p['y']), PATROL_STATIONS[first]) <= 2,
                'Unqualified or misplaced initial patrol sample')
        require(all(math.dist((s['x'],s['y']), (a['x'],a['y'])) <= 1.5 and
                    abs((s['yawDegrees']-a['yawDegrees']+180)%360-180) <= 3 for a in samples[:i])
                and (not i or s['frameId'] > samples[i-1]['frameId'] and s['atMs']-samples[i-1]['atMs'] >= 80),
                'Patrol admission samples are stale or unstable')
    held = {t['frameId'] for p in parts for t in p.get('controlTransitions', [])
            if t.get('state') == 'held' and t.get('reason') == 'hybridEndpoint'}
    walks = [[] for _ in endpoints]
    walk_sources = [[] for _ in endpoints]
    mouse_commands = [[] for _ in endpoints]
    applied_actions = [0 for _ in endpoints]
    require(all(request in accepted or r.get('modelId') == 'navigation-climb-drop-v1' for request,r in receipts.items()
                if r.get('appliedSteps')), 'Patrol includes unattributed input')
    for request, decision in accepted.items():
        selected = decision['hybridNavigation']
        leg = selected['completedLegs']
        require(type(leg) is int and 0 <= leg <= len(endpoints), 'Patrol decision belongs to an unknown leg')
        check_patrol_leg(selected, leg, edges)
        require(selected['target'] == selected['toStation'], 'Patrol decision steered toward another station')
        if leg == len(endpoints):
            continue  # No credit for work begun on an unfinished leg.
        lower = start['atMs'] if leg == 0 else endpoints[leg-1]['samples'][-1]['atMs']
        upper = endpoints[leg]['releaseAtMs']
        f = frames[decision['frameId']]
        p = f['navigationPose']
        require(lower <= observation_timestamp(f) < upper and p['state'] == 'valid' and p['frameId'] == f['frameId']
                and f['frameWorldReadiness']['ready'] is True, 'Patrol action is outside its active segment')
        steps = receipts[request].get('appliedSteps') or []
        applied_actions[leg] += int(bool(steps))
        for s in steps:
            if s.get('mouseDx'):
                mouse_commands[leg].append((s['startedAtMs'], 1 if s['mouseDx'] > 0 else -1))
            if s.get('keys') != ['W']:
                continue
            heading = route_heading(p, PATROL_STATIONS[selected['toStation']])
            require(s.get('mouseDy') == 0 and abs(s.get('mouseDx', 0)) <= 3 and
                    abs((p['yawDegrees']-heading+180)%360-180) <= 5,
                    'Applied patrol W was not aligned to the expected station')
            if receipts[request]['endedAtMs'] > s['startedAtMs']:
                walks[leg].append(s['startedAtMs'])
                if edges is not None:
                    walk_sources[leg].append((request, s['startedAtMs'], p['x'], p['y'], f['frameWorldReadiness']['epoch']))
    circuit_events = [e for e in events if e['type'] == 'hybridCircuitVerified']
    milestones = [e for e in events if e['type'] in (
        'hybridStartVerified','hybridEndpointVerified','hybridCircuitVerified','hybridDestinationVerified')]
    expected = [start]
    legs, circuits = [], []
    prior_at = start['atMs']
    for i, e in enumerate(endpoints):
        check_patrol_leg(e, i, edges)
        expected.append(e)
        station = edges[i][1] if edges is not None else PATROL_ORDER[i%4+1]
        require(e.get('routeId') == STREET_PATROL_ROUTE and e.get('station') == e['endpoint'] == station and walks[i],
                'Patrol station lacks a directed walk')
        arrival = frames.get(e.get('arrivalFrameId')) or {}
        pose = arrival.get('navigationPose') or {}
        gate = arrival.get('frameWorldReadiness') or {}
        require(e.get('arrivalFrameId') in held and pose.get('state') == 'valid' and pose.get('frameId') == arrival['frameId']
                and pose.get('layerId') == 'City_102' and .99 <= pose['positionConfidence'] <= 1
                and .2 <= pose['yawConfidence'] <= 1 and arrival['motionEvidence']['status'] == 'normal'
                and arrival['motionEvidence']['spaceKeyMatched'] is False
                and gate.get('ready') is True and type(gate.get('epoch')) is int and gate['epoch']+1 == e['releaseEpoch']
                and math.dist((pose['x'],pose['y']), PATROL_STATIONS[station]) <= 1.1
                and prior_at < observation_timestamp(arrival) <= e['releaseAtMs'], 'Unbound patrol arrival or release epoch')
        # A pair of stationary screenshots and an applied W could conceal a
        # jump between stations. Join a post-dispatch sample inside this leg.
        ax, ay = PATROL_STATIONS[e['fromStation']]
        bx, by = PATROL_STATIONS[station]
        length = math.hypot(bx-ax, by-ay)
        reaction_at, arrival_at = min(walks[i])+60, observation_timestamp(arrival)
        middle = None
        transit_action = None
        for f in ordered:
            if not reaction_at <= observation_timestamp(f) < arrival_at:
                continue
            p = f.get('navigationPose') or {}
            if (p.get('state') != 'valid' or p.get('frameId') != f['frameId'] or p.get('layerId') != 'City_102'
                    or not .99 <= p['positionConfidence'] <= 1 or f['frameWorldReadiness']['ready'] is not True
                    or f['motionEvidence']['status'] != 'normal' or f['motionEvidence']['spaceKeyMatched'] is not False):
                continue
            x, y = p['x']-ax, p['y']-ay
            if (.2 <= (x*(bx-ax)+y*(by-ay))/length**2 <= .8 and abs(x*(by-ay)-y*(bx-ax))/length <= 4):
                if edges is not None:
                    # The transit frame must show forward displacement from a recently applied W's own source.
                    transit_action = next((rid for rid, at, ox, oy, gate in reversed(walk_sources[i])
                            if gate == f['frameWorldReadiness']['epoch'] and 60 <= observation_timestamp(f)-at <= 1000
                            and ((p['x']-ox)*(bx-ax)+(p['y']-oy)*(by-ay))/length >= .1), None)
                    if transit_action is None:
                        continue
                middle = f['frameId']
                break
        require(middle, 'Missing post-dispatch position inside the active patrol leg')
        for s in e['samples']:
            f = frames[s['frameId']]
            require(f['frameWorldReadiness']['epoch'] == e['releaseEpoch'] and f['motionEvidence']['status'] == 'normal'
                    and f['motionEvidence']['spaceKeyMatched'] is False, 'Patrol station sample is outside its release epoch')
        end_at = e['samples'][-1]['atMs']
        require(0 < end_at-prior_at <= 35000 and abs(e['legElapsedMs']-(end_at-prior_at)) < .01,
                'Patrol leg elapsed time or deadline differs')
        require(not any(e['releaseAtMs'] <= s['startedAtMs'] <= end_at
                        for r in receipts.values() for s in r.get('appliedSteps', [])),
                'Patrol dispatched input before station verification finished')
        turns = [sign for _, sign in sorted(mouse_commands[i])]
        leg_frames = (f for f in ordered if prior_at <= observation_timestamp(f) <= arrival_at)
        helpers = [r for r in receipts.values() if r.get('modelId') == 'navigation-climb-drop-v1'
                   and r['appliedSteps'] and prior_at <= r['appliedSteps'][0]['startedAtMs'] < end_at]
        legs.append(dict(fromStation=e['fromStation'], toStation=station, inTransitFrameId=middle, arrivalFrameId=arrival['frameId'],
                         verifiedFrameId=e['samples'][-1]['frameId'], appliedForwardActions=len(walks[i]),
                         elapsedMs=end_at-prior_at, appliedActions=applied_actions[i]+len(helpers), yawReversals=yaw_reversals(leg_frames),
                         commandReversals=sum(a!=b for a,b in zip(turns,turns[1:]))))
        if edges is not None:
            _, _, ordinal, goal = edges[i]
            legs[-1].update(segmentIndex=i,destinationOrdinal=ordinal,requestedDestination=goal,
                            inTransitForwardRequestId=transit_action)
            if station == goal:
                marker = milestones[len(expected)] if len(milestones) > len(expected) else {}
                check_patrol_leg(marker, i, edges)
                require(marker.get('type') == 'hybridDestinationVerified' and marker.get('routeId') == STREET_PATROL_ROUTE
                        and marker.get('sourceEpoch') == epoch and marker.get('completedLegs') == i+1
                        and marker.get('destinationOrdinal') == ordinal and marker.get('requestedDestination') == goal
                        and marker.get('station') == station and marker.get('frameId') == legs[-1]['verifiedFrameId']
                        and marker.get('atMs') == end_at, 'Destination marker differs from its released endpoint')
                expected.append(marker)
        elif (i+1) % 4 == 0:
            number = (i+1)//4
            require(number <= len(circuit_events), 'No circuit completion at the return to A')
            c = circuit_events[number-1]
            require(c.get('station') == PATROL_ORDER[0] and c.get('routeId') == STREET_PATROL_ROUTE
                    and c.get('sourceEpoch') == epoch and c.get('completedLegs') == i+1
                    and c.get('completedCircuits') == number and c.get('atMs') == end_at
                    and c.get('frameId') == legs[-1]['verifiedFrameId'], 'Patrol circuit marker differs from final A arrival')
            expected.append(c)
            circuits.append(dict(circuit=number, endingFrameId=c['frameId'], legs=legs[-4:]))
        prior_at = end_at
    final = parts[-1]['hybridNavigation']
    if edges is not None:
        require(final.get('navigationMode') == 'itinerary' and final.get('completedCircuits',0) == 0
                and final.get('completedDestinations') == sum(e['type'] == 'hybridDestinationVerified' for e in expected)
                and ((final.get('phase') == 'complete') if run.get('endReason') in ('hybridLegLimit','destinationQueueFinished')
                     else final.get('phase') in (('awaitingDestinationBatch','destinationPhotoDecision','failed')
                             if failure_prefix else ('walking','recovering','releaseRequired','verifying','awaitingClimbPose'))),
                'Final directed request count, mode or phase differs')
    require(expected == milestones and (edges is not None or final.get('completedCircuits') == len(circuits)),
            'Patrol milestone sequence or final circuit count differs')
    return circuits, legs[len(circuits)*4:]


def verify_climb_exit(event, frames, actions, receipts, climb_events, epoch):
    """Independently join the native climb, X dispatch, cleanup barrier and two normal source frames."""
    exit_info = event['climbExit']
    attempt = exit_info['climbAttempt']
    action = actions.get(exit_info['dropRequestId']) or {}
    require(action.get('attempt') == attempt and action.get('frameId') == exit_info['dropFrameId'],
            'No matching accepted climb drop')
    receipt = receipts[action['requestId']]
    before = frames.get(event['preClimbFrameId']) or {}
    drop = frames[action['frameId']]
    normal = [frames.get(i) or {} for i in exit_info['exitFrameIds']]
    require(len(normal) == 2 and before and all(normal), 'Missing climb approach or normal exit frames')
    require(exit_info['sourceEpoch'] == event['sourceEpoch'] == epoch
            and all(f['sourceFrame']['captureEpoch'] == epoch for f in (before, drop, *normal))
            and before['navigationPose']['state'] == 'valid' and before['frameWorldReadiness']['ready'] is True
            and before['frameId'] < action['frameId'] < normal[0]['frameId'] < normal[1]['frameId'] < event['frameId'],
            'Climb episode source order or identity differs')
    batch = [e for e in climb_events if e.get('attempt') == attempt]
    releases = [e['response'] for e in batch if e.get('kind') == 'release_returned'
                and e['response'].get('type') == 'released' and e.get('payloadBytes') == 0]
    require(len(releases) == 2 and releases[1]['serverNowMs'] == exit_info['cleanupReleaseAtMs']
            and receipt['endedAtMs'] == exit_info['dropEndedAtMs'] <= releases[1]['serverNowMs']
            and any(e.get('kind') == 'resume' and e.get('climbExit') == exit_info for e in batch),
            'Missing cleanup release or recorded resume for the completed X')

    def hint(frame, state):
        motion = frame.get('motionEvidence') or {}
        return (frame['sourceFrame']['captureEpoch'] == epoch and frame['frameWorldReadiness']['ready'] is True
                and motion.get('method') == 'native_key_tip_templates_v1' and motion.get('status') == state
                and motion.get('spaceKeyMatched') is (state == 'climb') and motion.get('xKeyMatched') is (state == 'climb'))

    pre_release = releases[0]['serverNowMs']
    climb = [f for f in frames.values() if hint(f, 'climb') and
             pre_release-400 <= observation_timestamp(f) <= pre_release]
    require(any(60 <= observation_timestamp(b)-observation_timestamp(a) <= 250
                and a['sourceFrame']['timestamp100ns'] < b['sourceFrame']['timestamp100ns']
                and a['frameId'] < b['frameId'] and a['frameWorldReadiness']['epoch'] == b['frameWorldReadiness']['epoch']
                for a in climb for b in climb), 'No distinct native climb confirmation before release')
    require(hint(drop, 'climb') and observation_timestamp(drop) >= pre_release+60 and
            all(hint(f, 'normal') for f in normal) and observation_timestamp(normal[0]) >= releases[1]['serverNowMs']+60
            and 60 <= observation_timestamp(normal[1])-observation_timestamp(normal[0]) <= 250
            and normal[0]['sourceFrame']['timestamp100ns'] < normal[1]['sourceFrame']['timestamp100ns']
            and normal[1]['frameId'] == exit_info['resumeFrameId']
            and normal[1]['sourceFrame']['timestamp100ns'] == exit_info['resumeSourceId']
            and observation_timestamp(normal[1]) == exit_info['resumeAtMs'] < event['atMs']
            and normal[0]['frameWorldReadiness']['epoch'] == normal[1]['frameWorldReadiness']['epoch']
                == exit_info['resumeWorldEpoch'] >= releases[1]['worldReadiness']['epoch'],
            'Wrong climb X source or post-release normal frames')


def audit_passage(event, endpoint, leg_start, frames, accepted, receipts, route_id, goal,
                  climb_actions, climb_events, transitions):
    """Reconstruct a stalled approach and a passage from poses and executed steps."""
    at = event['atMs']
    climb = event['type'] == 'hybridClimbRecovery'
    result = dict(triggerAtMs=at, attempt=event['attempt'], verified=False,
                  triggerKind='climbDrop' if climb else 'stationaryForward')
    try:
        release = endpoint['releaseAtMs']
        target = endpoint['endpoint']
        leg = endpoint['completedLegs'] - 1
        since = at if climb else at-2000
        require(leg_start <= since <= at < release, 'Recovery window crosses a leg boundary')
        if climb:
            require(event['target'] == target and event['completedLegs'] == leg, 'Climb exit belongs to another leg')
            verify_climb_exit(event, frames, climb_actions, receipts, climb_events, endpoint['sourceEpoch'])
        rows = sorted((stamp, f['frameId'], f) for f in frames.values()
                      if at - 2250 <= (stamp := observation_timestamp(f)) <= endpoint['samples'][-1]['atMs'])
        # Use a continuous, distinct series of native observations around contact.
        # Neither a camera oscillation nor two samples at the same clock establish a stall.
        anchors = [i for i, (stamp, _, _) in enumerate(rows) if stamp <= since]
        require(anchors, 'Missing observation at the start of the stall')
        episode = rows[anchors[-1]:]
        stalled = [(stamp, fid, f) for stamp, fid, f in episode if stamp <= at]
        require(stalled[-1][0] == at and event.get('frameId', stalled[-1][1]) == stalled[-1][1],
                'Trigger has no matching source observation')
        contact_pose = stalled[-1][2]['navigationPose']
        contact = contact_pose['x'], contact_pose['y']
        arrivals = [stamp for stamp, _, f in episode if release-250 <= stamp <= release
                    and (p := f.get('navigationPose') or {}).get('state') == 'valid'
                    and f.get('frameWorldReadiness', {}).get('ready') is True
                    and math.dist((p['x'], p['y']), goal) <= 1.1]
        require(arrivals, 'No source pose within the arrival radius before endpoint release')
        release_frame = next((frames[e['frameId']] for e in transitions
                              if e.get('reason') == 'hybridEndpoint' and e.get('state') == 'held'
                              and e.get('frameId') in frames and observation_timestamp(frames[e['frameId']]) in arrivals),
                             None)
        arrival_epoch = release_frame['frameWorldReadiness'].get('epoch') if release_frame else None
        exit_epoch = frames[endpoint['samples'][0]['frameId']]['frameWorldReadiness'].get('epoch')
        first_restored = next((fid for stamp, fid, f in episode if release <= stamp <= release+1000
                               and (g := f.get('frameWorldReadiness') or {}).get('epoch') == exit_epoch
                               and g.get('ready') is True and (f.get('motionEvidence') or {}).get('status') == 'normal'
                               and (f.get('navigationPose') or {}).get('state') == 'valid'), None)
        require(not any(release <= step['startedAtMs'] <= endpoint['samples'][-1]['atMs']
                        for receipt in receipts.values() for step in receipt.get('appliedSteps', [])),
                'New software input occurred after release before endpoint verification')
        for index, (stamp, fid, frame) in enumerate(episode):
            pose = frame.get('navigationPose') or {}
            source = frame.get('sourceFrame') or {}
            motion = frame.get('motionEvidence') or {}
            gate = frame.get('frameWorldReadiness') or {}
            # A successful endpoint release itself invalidates the ready gate.
            # Limit that expected transition to the interval after measured arrival.
            live = frame.get('worldReadiness') or {}
            release_window = (release_frame and first_restored and release_frame['frameId'] < fid <= first_restored
                              and type(arrival_epoch) is int and exit_epoch == arrival_epoch+1
                              and endpoint.get('releaseEpoch', exit_epoch) == exit_epoch)
            reconfirming = (release_window
                            and ((gate.get('epoch') == exit_epoch and gate.get('ready') is False and gate.get('reason')
                                  in ('world_observation_invalidated', 'world_confirming', 'client_release')) or
                                 (gate.get('epoch') == exit_epoch-1 and gate.get('ready') is True
                                  and live.get('epoch') == exit_epoch and live.get('reason') == 'client_release')))
            require(source.get('captureEpoch') == endpoint['sourceEpoch'] and (reconfirming or
                    (gate.get('ready') is True and pose.get('state') == 'valid' and pose.get('frameId') == fid
                     and pose.get('layerId') == 'City_102' and .99 <= pose['positionConfidence'] <= 1
                     and .2 <= pose['yawConfidence'] <= 1 and motion.get('status') == 'normal'
                     and motion.get('spaceKeyMatched') is False)), 'Unqualified pose during obstacle passage')
            if index:
                prev_at, prev_fid, prev = episode[index-1]
                require(0 < stamp-prev_at <= (1000 if release_window else 250) and fid > prev_fid
                        and source['timestamp100ns'] > prev['sourceFrame']['timestamp100ns'],
                        'Passage observations are stale or discontinuous')
            if stamp <= at:
                require(math.dist(contact, (pose['x'], pose['y'])) <= .5,
                        'Character moved during the claimed stall')
        # Count the union of terminal software holds. A proposal, camera delta or
        # duplicated/overlapping hold must not inflate the evidence of blocked W.
        steps = []
        for request, decision in accepted.items():
            selection = decision['hybridNavigation']
            if (selection.get('completedLegs') != leg or selection.get('target') != target
                    or not stalled[0][0]-150 <= decision['observationTimestampMs'] < release):
                continue
            receipt = receipts[request]
            applied = receipt.get('appliedSteps') or []
            for i, step in enumerate(applied):
                begin = step['startedAtMs']
                end = applied[i+1]['startedAtMs'] if i+1 < len(applied) else receipt['endedAtMs']
                if (begin < end and len(step.get('keys', ())) == 1 and step.get('mouseDy', 0) == 0
                        and abs(step.get('mouseDx', 0)) <= (3 if step['keys'] == ['W'] else 0)):
                    steps.append((begin, end, step['keys'][0], selection['reason'], decision))
        covered, cursor = 0, at - 2000
        retreat_end = sidestep_end = side_origin = resumed = None
        for begin, end, key, reason, decision in sorted(steps, key=lambda s: s[0]):
            pose = frames[decision['frameId']]['navigationPose']
            if key == 'W' and reason in ('modelRouteCompatible', 'modelIdleOrOffRoute'):
                heading = (pose['headingToStartDegrees' if target == 'start' else 'headingToEndDegrees']
                           if route_id == COURTYARD_ROUTE else route_heading(pose, goal))
                if abs((pose['yawDegrees']-heading+180) % 360-180) <= 5:
                    covered += max(0, min(at, end) - max(cursor, begin))
                    cursor = max(cursor, end)
                    if resumed is None and sidestep_end is not None and sidestep_end <= begin < release:
                        resumed = begin, pose
            if (decision['observationTimestampMs'] >= at and begin >= at and end <= release
                    and decision['hybridNavigation']['owner'] == 'hybrid-native'):
                if key == 'S' and reason == 'obstacleRetreat':
                    retreat_end = end
                elif key in ('A', 'D') and reason == 'obstacleSidestep' and retreat_end is not None and begin >= retreat_end:
                    if side_origin is None:
                        side_origin = pose, key
                    sidestep_end = end
        require(climb or covered >= 600, 'Insufficient receipt-confirmed forward movement during stall')
        require(resumed is not None and resumed[0] + 80 <= release,
                'No applied retreat, sidestep and resumed forward movement')
        origin, side = side_origin
        resume_pose = resumed[1]
        # The native yaw uses inverted game-map axes. Check travel on the
        # commanded side against the pose before the first applied side hold.
        yaw = math.radians(origin['yawDegrees'])
        right = (resume_pose['x']-origin['x'])*math.sin(yaw) - (resume_pose['y']-origin['y'])*math.cos(yaw)
        clearance = right if side == 'D' else -right
        require(clearance >= 1, 'Native poses did not confirm motion toward the commanded side')
        # Measure signed displacement toward the outstanding endpoint. Lateral
        # displacement or a long retreat alone can have a large Euclidean norm.
        distance = math.dist(contact, goal)
        require(distance > 0, 'Contact coincides with the endpoint')
        dx, dy = (goal[0]-contact[0])/distance, (goal[1]-contact[1])/distance
        advance = min((s['x']-contact[0])*dx + (s['y']-contact[1])*dy for s in endpoint['samples'])
        require(advance >= 1.5, 'Verified endpoint did not clear the contact plane')
        require(advance - (resume_pose['x']-contact[0])*dx - (resume_pose['y']-contact[1])*dy >= 1,
                'Forward movement after the sidestep did not advance toward the endpoint')
        result.update(verified=True, contactFrameId=stalled[-1][1], contactPosition=list(contact),
                      measuredSideClearance=round(clearance, 3),
                      minimumForwardAdvance=round(advance, 3),
                      completedLegs=endpoint['completedLegs'])
        if climb:
            result.update(dropRequestId=event['climbExit']['dropRequestId'],
                          normalExitFrameIds=event['climbExit']['exitFrameIds'])
        else:
            result['stalledForwardHoldMs'] = round(covered, 2)
    except ValueError as error:
        result['reason'] = str(error)
    return result


def audit_rebind(suspended, rebound, joined, frames, receipts, transitions, decisions=()):
    """Check the release ACK, absence of input, and source-bound readmission to the same corner."""
    since = suspended['releaseAtMs']
    world = suspended['releaseEpoch']
    require(all(suspended[k] == rebound[k] for k in (
        'completedLegs', 'target', 'waypoint', 'bypassPointIndex', 'previousWorldEpoch', 'releaseEpoch', 'releaseAtMs')),
        'Rebind changed its suspended route or release')
    anchor = joined(suspended)
    require(suspended['yawDegrees'] == anchor['yawDegrees'] and 0 <= since-suspended['atMs'] <= 500
            and frames[suspended['frameId']]['frameWorldReadiness']['epoch'] == suspended['previousWorldEpoch']
            and world == suspended['previousWorldEpoch']+1, 'Rebind release is outside the anchor epoch or deadline')
    holds = [t for t in transitions if t.get('state') == 'held' and t.get('reason') == 'hybridStalePose'
             and (t.get('release') or {}).get('serverNowMs') == since]
    require(len(holds) == 1, 'No matching acknowledged stale-pose hold')
    ack = holds[0]['release']
    gate = ack.get('worldReadiness') or {}
    stale = frames.get(holds[0].get('frameId')) or {}
    require(ack.get('inputAvailable') is not True and gate.get('epoch') == world
            and gate.get('reason') == 'client_release' and gate.get('ready') is False
            and (gate.get('sourceFrame') or {}).get('captureEpoch') == suspended['sourceEpoch']
            and (stale.get('sourceFrame') or {}).get('captureEpoch') == suspended['sourceEpoch']
            and stale['frameId'] >= suspended['frameId'] and suspended['atMs'] <= observation_timestamp(stale) <= since
            and all(i in receipts and receipts[i]['endedAtMs'] <= since for i in ack['receiptIds']),
            'Wrong stale-pose release epoch, source or receipt')
    samples = rebound['samples']
    require(len(samples) == 3 and samples[-1]['frameId'] == rebound['frameId']
            and samples[-1]['atMs'] == rebound['atMs'] <= since+1500 and samples[0]['atMs'] >= since+80,
            'Rebind lacks three timely samples after release')
    require(not any(stale['frameId'] <= d['frameId'] <= rebound['frameId'] for d in decisions),
            'A policy proposal used a held or unconfirmed source frame')
    goal = suspended['waypoint']
    gx, gy = goal['x']-anchor['x'], goal['y']-anchor['y']
    distance = math.hypot(gx, gy)
    camera = suspended.get('cameraReceipt')
    require(camera == rebound.get('cameraReceipt'), 'Rebind changed its camera receipt')
    if camera:
        rid = camera['requestId']
        matched = [d for d in decisions if d.get('acceptance', {}).get('type') == 'accepted'
                   and d['acceptance']['requestId'] == rid]
        receipt = receipts.get(rid) or {}
        steps = receipt.get('appliedSteps') or []
        require(len(matched) == len(steps) == 1 and receipt.get('status') == 'completed'
                and receipt.get('modelId') == 'hybrid-native'
                and matched[0]['frameId'] == receipt['frameId'] == camera['frameId'] == suspended['frameId'],
                'Camera allowance has no matching native decision and terminal receipt')
        sel = matched[0]['hybridNavigation']
        retained = ack.get('lastAcceptedAction') or {}
        require(retained.get('requestId') == rid and retained.get('frameId') == suspended['frameId']
                and retained.get('observedAtMs') == matched[0]['observationTimestampMs'] == suspended['atMs']
                and retained.get('sourceEpoch') == suspended['sourceEpoch']
                and retained.get('acceptedAtMs') == matched[0]['acceptance']['acceptedAtMs'] == receipt['acceptedAtMs']
                and retained.get('modelId') == sel['owner'] == 'hybrid-native'
                and all(retained.get(k) == sel.get(k) for k in ('step','reason','target','completedLegs','bypassPointIndex'))
                and sel['reason'] == 'nativeHeading'
                and sel['completedLegs'] == suspended['completedLegs'] and sel['target'] == suspended['target']
                and all(sel['steeringPoint'][k] == goal[k] for k in ('x','y'))
                and sel['steeringPoint'].get('kind') == ('bypass' if suspended['bypassPointIndex'] < 3 else 'endpoint')
                and sel.get('bypassPointIndex', 3) == suspended['bypassPointIndex']
                and all(s['mouseDx'] == camera['mouseDx'] and s.get('keys') == [] and not s.get('mouseButtons')
                        and not s.get('buttons')
                        and s.get('mouseDy') == 0 for s in (sel['step'], steps[0]))
                and camera['mouseDx'] != 0 and camera['mouseDx'] == camera_correction(
                    anchor['yawDegrees'], route_heading(anchor, (goal['x'], goal['y'])))
                and steps[0]['startedAtMs'] == camera['startedAtMs']
                and 0 <= camera['startedAtMs']-suspended['atMs'] <= 150
                and camera['startedAtMs'] < camera['endedAtMs'] == receipt['endedAtMs'] <= since,
                'Camera allowance differs from its applied bounded correction')
        require(not any(suspended['atMs'] <= s['startedAtMs'] <= since
                        for key, other in receipts.items() if key != rid for s in other.get('appliedSteps', [])),
                'Other input followed the camera anchor before release')
    yaw_error = (route_heading(anchor, (goal['x'],goal['y']))-anchor['yawDegrees']+180)%360-180
    for f in frames.values():
        if not stale['frameId'] <= f['frameId'] <= rebound['frameId'] or observation_timestamp(f) < since:
            continue
        require(f['sourceFrame']['captureEpoch'] == suspended['sourceEpoch'], 'Capture changed while input was held')
        if f['frameId'] < samples[0]['frameId']:
            g = f['frameWorldReadiness']
            require(g['epoch'] == world and ((g.get('ready') is False and g.get('reason') in
                    ('client_release','world_observation_invalidated','world_confirming')) or
                    (g.get('ready') is True and (f.get('motionEvidence') or {}).get('status') == 'normal')),
                    'Unexpected gate or movement while awaiting rebind')
            continue
        # A hidden interruption between the selected stable samples voids re-entry.
        joined(dict(frameId=f['frameId'], atMs=observation_timestamp(f)))
        require(f['frameWorldReadiness']['epoch'] == world, 'World readiness changed during rebind')
    for i, s in enumerate(samples):
        p = joined(s)
        f = frames[s['frameId']]
        dx, dy = p['x']-anchor['x'], p['y']-anchor['y']
        turned = (p['yawDegrees']-anchor['yawDegrees']+180)%360-180
        camera_settled = (camera and math.hypot(dx, dy) <= .35 and abs(turned) <= 75
                          and turned*camera['mouseDx'] > 0 and turned*yaw_error > 0
                          and abs(turned) <= abs(yaw_error)+3)
        require(f['frameWorldReadiness']['epoch'] == world and p['yawDegrees'] == s['yawDegrees']
                and math.hypot(dx, dy) <= 2 and (abs(turned) <= 12 or camera_settled),
                'Rebind pose exceeds source, position or yaw bounds')
        if distance > 0:
            require(abs(dx*gy-dy*gx)/distance <= .75 and (dx*gx+dy*gy)/distance >= -.45,
                    'Rebind drifted away from the suspended approach')
        require(all(math.dist((s['x'], s['y']), (a['x'], a['y'])) <= .35 and
                    abs((s['yawDegrees']-a['yawDegrees']+180)%360-180) <= 3 for a in samples[:i]),
                'Rebind source poses are unstable')
        previous = samples[i-1] if i else suspended
        require(s['frameId'] > previous['frameId'] and f['sourceFrame']['timestamp100ns'] >
                frames[previous['frameId']]['sourceFrame']['timestamp100ns'] and
                (i == 0 or 80 <= s['atMs']-previous['atMs'] <= 250), 'Rebind reused a capture or missed cadence')
    for receipt in receipts.values():
        require(not since <= receipt.get('acceptedAtMs', -1) <= rebound['atMs'], 'An action was admitted during rebind')
        steps = receipt.get('appliedSteps') or []
        for i, step in enumerate(steps):
            begin = step['startedAtMs']
            end = steps[i+1]['startedAtMs'] if i+1 < len(steps) else receipt['endedAtMs']
            require(not (begin <= rebound['atMs'] and end > since) and not
                    (begin >= since and receipt['frameId'] <= rebound['frameId']),
                    'An input crossed the hold or used a source from before rebind completion')
    return dict(anchorFrameId=suspended['frameId'], heldFrameId=holds[0]['frameId'], releaseAtMs=since,
                releaseEpoch=world, confirmedFrameIds=[s['frameId'] for s in samples],
                cameraCorrectionRequestId=camera['requestId'] if camera else None,
                cameraAllowanceUsed=any(abs((s['yawDegrees']-anchor['yawDegrees']+180)%360-180) > 12 for s in samples))


def audit_bypasses(events, attempts, frames, accepted, receipts, route_id, epoch, transitions=(), decisions=()):
    """Join learned corner poses, actual holds and replay hits within one controller lease."""
    teachings, replays = [], []
    if not any(e['type'].startswith('hybridBypass') for e in events):
        return teachings, replays
    require(route_id == STAIR_POST_ROUTE, 'Bypass events are outside the reviewed stair route')
    goals = dict(zip(('start', 'end'), route_points(route_id)))

    def joined(point):
        """Require a real qualified pose matching the event clock and any claimed coordinates."""
        fid = point['frameId']
        frame = frames.get(fid) or {}
        pose = frame.get('navigationPose') or {}
        motion = frame.get('motionEvidence') or {}
        require((frame.get('sourceFrame') or {}).get('captureEpoch') == epoch and
                observation_timestamp(frame) == point['atMs'] and pose.get('frameId') == fid
                and pose.get('state') == 'valid' and pose.get('layerId') == 'City_102'
                and .99 <= pose['positionConfidence'] <= 1 and .2 <= pose['yawConfidence'] <= 1
                and frame.get('frameWorldReadiness', {}).get('ready') is True
                and motion.get('status') == 'normal' and motion.get('spaceKeyMatched') is False,
                'Bypass point has no matching qualified native frame')
        require(all(point[k] == pose[k] for k in ('x', 'y') if k in point), 'Bypass coordinates differ from source')
        return pose

    def held(leg, target, key, since, until, waypoint=None, index=None):
        """Measure the union of applied holds. For replay, independently check the commanded bearing."""
        spans = []
        for request, d in accepted.items():
            sel = d['hybridNavigation']
            if sel.get('completedLegs') != leg or sel.get('target') != target:
                continue
            if waypoint is not None:
                aim = sel.get('steeringPoint') or {}
                if sel.get('bypassPointIndex') != index or aim.get('kind') != 'bypass' or (
                        aim.get('x'), aim.get('y')) != waypoint:
                    continue
                pose = frames[d['frameId']]['navigationPose']
                if abs((pose['yawDegrees']-route_heading(pose, waypoint)+180) % 360-180) > 5:
                    continue
            applied = receipts[request].get('appliedSteps') or []
            for i, step in enumerate(applied):
                begin = step['startedAtMs']
                end = applied[i+1]['startedAtMs'] if i+1 < len(applied) else receipts[request]['endedAtMs']
                if (step.get('keys') == [key] and step.get('mouseDy', 0) == 0
                        and abs(step.get('mouseDx', 0)) <= (3 if key == 'W' else 0) and begin < end):
                    spans.append((begin, end))
        total, cursor = 0, since
        for begin, end in sorted(spans):
            total += max(0, min(end, until)-max(cursor, begin))
            cursor = max(cursor, end)
        return total

    # Only an independently audited obstacle passage can seed subsequent traversals.
    last_endpoint = teacher = active = None
    for e in events:
        kind = e['type']
        if kind == 'hybridEndpointVerified':
            if active:
                require(active['leg']+1 == e['completedLegs'] and active['target'] == e['endpoint']
                        and active['suspended'] is None and len(active['hits']) == 3
                        and max(active['at'], active['reboundAt']) < e['releaseAtMs'],
                        'Replay endpoint lacks its ordered waypoint hits')
                require(not any(active['began'] <= step['startedAtMs'] < e['releaseAtMs']
                                and set(step.get('keys', [])) & {'S', 'A', 'D', 'X'}
                                for receipt in receipts.values() for step in receipt.get('appliedSteps', [])),
                        'A recovery action occurred during the replay leg')
                replays.append(dict(completedLegs=e['completedLegs'], target=e['endpoint'],
                                    teachingLeg=teacher['completedLegs'], hitFrameIds=active['hits'],
                                    rebinds=active['rebinds']))
            last_endpoint, active = e, None
        elif kind in ('hybridObstacleRecovery', 'hybridClimbRecovery'):
            # An ordinary recovery wins the leg. It cannot earn a clean replay.
            active = None
        elif kind == 'hybridBypassInvalidated':
            active = teacher = None
        elif kind.startswith('hybridBypass'):
            require(e['routeId'] == route_id and e['sourceEpoch'] == epoch, 'Bypass source or route changed')
            pose = joined(e)
            target = e['target']
            require(target in goals, 'Unknown bypass target')
            if kind == 'hybridBypassLearned':
                contact = e['contact']
                require(last_endpoint and last_endpoint['completedLegs'] == e['completedLegs']
                        and last_endpoint['samples'][-1]['frameId'] == e['frameId']
                        and last_endpoint['endpoint'] == target
                        and any(a['verified'] and a['triggerKind'] == e['triggerKind']
                                and a['contactFrameId'] == contact['frameId']
                                and a['completedLegs'] == e['completedLegs'] for a in attempts),
                        'Bypass teaching has no independently verified stall passage')
                points = e['points']
                require(len(points) == 3, 'Teaching requires three recorded corners')
                trail = [contact, *points, e]
                require(all(a['frameId'] < b['frameId'] and a['atMs'] < b['atMs']
                            for a, b in zip(trail, trail[1:])), 'Taught corner order is invalid')
                c, p, q, r = [joined(point) for point in trail[:-1]]
                leg = e['completedLegs']-1
                yaw = math.radians(p['yawDegrees'])
                right = (q['x']-p['x'])*math.sin(yaw) - (q['y']-p['y'])*math.cos(yaw)
                side = 'D' if right > 0 else 'A'
                distance = math.dist((c['x'], c['y']), goals[target])
                dx, dy = (goals[target][0]-c['x'])/distance, (goals[target][1]-c['y'])/distance
                require(held(leg, target, 'S', contact['atMs'], points[0]['atMs']) >= 200
                        and held(leg, target, side, points[0]['atMs'], points[1]['atMs']) >= 200
                        and abs(right) >= 1.5 and held(leg, target, 'W', points[1]['atMs'], points[2]['atMs']) >= 80
                        and (r['x']-c['x'])*dx+(r['y']-c['y'])*dy >= 1.5
                        and (r['x']-q['x'])*dx+(r['y']-q['y'])*dy >= 1,
                        'Taught corners lack the required retreat, side clearance or resumed progress')
                teacher = e
                teachings.append(dict(completedLegs=e['completedLegs'], contactFrameId=contact['frameId'],
                                      waypointFrameIds=[p['frameId'] for p in points]))
            elif kind == 'hybridBypassStarted':
                require(teacher and active is None and last_endpoint
                        and last_endpoint['completedLegs'] == e['completedLegs']
                        and last_endpoint['endpoint'] != target
                        and last_endpoint['samples'][-1]['atMs'] <= e['atMs'], 'Replay has no valid teaching or start')
                expected = teacher['points'] if target == teacher['target'] else list(reversed(teacher['points']))
                require(e['points'] == expected, 'Replay points differ from the teaching traversal')
                active = dict(leg=e['completedLegs'], target=target, began=last_endpoint['samples'][-1]['atMs'],
                              at=e['atMs'], priorFrame=e['frameId'], points=expected, hits=[],
                              suspended=None, rebinds=[], reboundAt=-1)
            elif kind in ('hybridBypassSuspended', 'hybridBypassRebound'):
                require(active and teacher and active['leg'] == e['completedLegs'] and active['target'] == target
                        and len(active['hits']) == e['bypassPointIndex'], 'Bypass rebind has no active learned traversal')
                index = e['bypassPointIndex']
                desired = active['points'][index] if index < 3 else dict(zip(('x','y'), goals[target]))
                require(e['waypoint'] == {k:desired[k] for k in ('x','y')}, 'Rebind substituted a learned waypoint')
                if kind == 'hybridBypassSuspended':
                    require(active['suspended'] is None and e['frameId'] >= active['priorFrame'],
                            'Unexpected repeated or stale bypass suspension')
                    active['suspended'] = e
                else:
                    require(active['suspended'], 'Bypass rebound without a suspension')
                    active['rebinds'].append(audit_rebind(active['suspended'], e, joined, frames, receipts,
                                                          transitions, decisions))
                    active['reboundAt'] = e['atMs']
                    active['priorFrame'] = e['frameId']
                    active['suspended'] = None
            elif kind == 'hybridBypassPointReached':
                index = len(active['hits']) if active else -1
                require(active and active['suspended'] is None and e['completedLegs'] == active['leg'] and e['target'] == active['target']
                        and 0 <= index < 3 and index == e['bypassPointIndex'], 'Unordered replay waypoint hit')
                point = active['points'][index]
                aim = (point['x'], point['y'])
                require(math.dist((pose['x'], pose['y']), aim) <= .65, 'Replay missed the taught corner')
                require((index == 0 and e['frameId'] == active['priorFrame'] and e['atMs'] == active['at']) or
                        (e['atMs'] > active['at'] and e['frameId'] > active['priorFrame'] and
                         frames[e['frameId']]['sourceFrame']['timestamp100ns'] >
                         frames[active['priorFrame']]['sourceFrame']['timestamp100ns'] and
                         held(active['leg'], target, 'W', active['at'], e['atMs'], aim, index) > 0),
                        'Replay hit lacks applied forward input toward its taught corner')
                active['hits'].append(e['frameId'])
                active['at'] = e['atMs']
                active['priorFrame'] = e['frameId']
            else:
                raise ValueError('Unknown bypass event')
    return teachings, replays


def verify_reviewed_batch(spec, starts, endpoints, decisions, frames):
    """Replay the ordered polyline, original leg clocks and no-input endpoint barriers."""
    require(type(spec) is ReviewedScoutBatch and len(starts) == 1
            and len(endpoints) == reviewed_leg_count(spec), 'Batch lacks its exact start and all reviewed endpoints')
    goals = {'waypoint-'+str(index):point for index,point in enumerate(spec.points[1:],1)}
    prior_at = starts[0]['atMs']
    for count, endpoint in enumerate(endpoints, 1):
        target = 'waypoint-' + str(count)
        end_at = endpoint['samples'][-1]['atMs']
        arrival = frames.get(endpoint.get('arrivalFrameId')) or {}
        require(endpoint.get('batchLegIndex') == count-1 and endpoint.get('routeSpecSha256') == spec.sha256
                and endpoint.get('routeId') == spec.route_id
                and 0 < end_at-prior_at <= 35000
                and abs(endpoint.get('legElapsedMs', -1)-(end_at-prior_at)) < .01
                and arrival.get('frameWorldReadiness', {}).get('ready') is True
                and math.dist((arrival.get('navigationPose', {}).get('x', math.inf),
                               arrival.get('navigationPose', {}).get('y', math.inf)), goals[target]) <= 1.1
                and prior_at <= observation_timestamp(arrival) <= endpoint['releaseAtMs']
                and type(endpoint.get('releaseEpoch')) is int
                and endpoint['releaseEpoch'] == arrival['frameWorldReadiness'].get('epoch', -2)+1,
                'Batch endpoint order, original leg clock or arrival/release join changed')
        require(endpoint.get('completedLegs') == count and endpoint.get('endpoint') == target
                and type(endpoint.get('samples')) is list and len(endpoint['samples']) == 3,
                'Batch endpoint sequence or stable sample count changed')
        for sample in endpoint['samples']:
            frame = frames.get(sample.get('frameId')) or {}
            gate = frame.get('frameWorldReadiness') or {}
            require(gate.get('ready') is True and gate.get('epoch') == endpoint['releaseEpoch']
                    and (gate.get('sourceFrame') or {}).get('captureEpoch') == endpoint.get('sourceEpoch'),
                    'Batch endpoint samples changed the acknowledged release generation')
        prior_at = end_at
    require(0 < prior_at-starts[0]['atMs'] <= 60000, 'Batch exceeded its original total native interval')
    # No decision may skip a waypoint or occur during endpoint release/confirmation.
    for decision in decisions:
        at = decision.get('observationTimestampMs')
        index = sum(endpoint['samples'][-1]['atMs'] < at for endpoint in endpoints)
        require(index < len(endpoints), 'Batch input followed its final verified endpoint')
        beginning = starts[0]['atMs'] if index == 0 else endpoints[index-1]['samples'][-1]['atMs']
        arrival = frames[endpoints[index]['arrivalFrameId']]
        selected = decision.get('hybridNavigation') or {}
        pose = (frames.get(decision.get('frameId')) or {}).get('navigationPose') or {}
        require((at >= beginning if index == 0 else at > beginning) and at < observation_timestamp(arrival)
                and selected.get('completedLegs') == index and selected.get('target') == 'waypoint-'+str(index+1)
                and selected.get('pose') == pose
                and selected.get('reason') in ('nativeHeading','modelIdleOrOffRoute','modelRouteCompatible'),
                'Batch decision escaped its exact active leg or endpoint no-input interval')
        a, b = spec.points[index:index+2]
        dx, dy = b[0]-a[0], b[1]-a[1]
        x, y, length = pose['x']-a[0], pose['y']-a[1], math.dist(a,b)
        require(abs(x*dy-y*dx)/length <= 4 and -3 <= (x*dx+y*dy)/length <= length+3,
                'Batch action source left its original leg corridor')


def audit(run_path, recordings, *, repository, minimum_legs=1, minimum_obstacle_passages=0,
          minimum_climb_passages=0, minimum_bypass_replays=0, minimum_bypass_rebinds=0, minimum_circuits=0,
          camera_checkpoint=None, minimum_calibrated_actions=0, shadow_checkpoint=None,
          landmark_checkpoint=None, ffmpeg='ffmpeg', ffprobe='ffprobe', destination_plan=None, destination_batches=None,
          failure_prefix=False, policy_reuse_proof=None, reviewed_scout_route=None):
    """Join endpoint samples to retained same-frame poses and actions to terminal receipts."""
    require(minimum_legs >= 1 and min(minimum_obstacle_passages, minimum_climb_passages,
                                      minimum_bypass_replays, minimum_bypass_rebinds, minimum_circuits,
                                      minimum_calibrated_actions) >= 0,
            'Require at least one route leg and nonnegative minimum passage counts')
    run = json.loads(Path(run_path).read_text(encoding='utf-8-sig'))
    if isinstance(destination_plan, (str, Path)):
        destination_plan = json.loads(Path(destination_plan).read_bytes())
    edges = destination_edges(destination_plan) if destination_plan is not None else None
    if destination_batches is not None:
        require(destination_plan is not None and destination_batches and destination_batches[0] == destination_plan,
                'Initial plan does not match the first authorized batch')
        admission_path=Path(run_path).with_name('warm-launcher.json')
        admission=json.loads(admission_path.read_bytes()) if admission_path.is_file() else {}
        limits=queue_limits(admission.get('queueLimitsProfile'))
        require(limits!=ENDURANCE or admission.get('openQueue') is True and admission.get('manualSubmission') is False,
                'Extended route proof requires its declared automatic endurance profile')
        edges = batch_edges(destination_batches,max_batches=limits.batches)
    if failure_prefix:
        require(edges and run.get('status')=='failed' and run.get('endReason')=='error' and run.get('failedLeases')==1
                and run.get('evidenceComplete') is False,'Expected an explicitly failed directed lease')
    require(failure_prefix or run.get('status') == 'completed' and run.get('evidenceComplete') is True,
            'Resident run did not finish with complete evidence')
    reuse=verify_policy_reuse(run,run_path,policy_reuse_proof)
    spec=reviewed_scout_route
    if spec is not None:
        require(type(spec) in (ReviewedScoutRoute, ReviewedScoutBatch) and reuse is not None
                and reuse.get('routeSpec')==spec.document() and reuse.get('routeSpecSha256')==spec.sha256,
                'Independent reviewed geometry does not match this run\'s cached request')
        require(not failure_prefix and edges is None and minimum_legs==reviewed_leg_count(spec),'Reviewed geometry requires its exact complete leg count')
    else:
        require(reuse is None or 'routeSpec' not in reuse,'Reviewed geometry must be supplied explicitly for independent replay')
    batch = type(spec) is ReviewedScoutBatch
    require(run.get('inputRequested') is True,'Expected an input-enabled trial')
    parts, frames = [], {}
    for entry in run['segments']:
        part = json.loads((Path(repository)/entry['report']).read_text(encoding='utf-8-sig'))
        if reuse is not None:
            for key in ('initialGoalState','finalGoalState','leaseInitialGoalState'):
                verify_scout_goal_state(part.get(key),key)
            require(part.get('goalChanges')==[],'Cached part goal-change journal is missing or nonempty')
            for decision in part.get('decisions',[]):verify_scout_goal_state(decision,'decision',decision=True)
        parts.append(part)
        recording = part.get('recording') or {}
        recording_metadata(Path(recordings)/f"{entry['number']:05d}",recording)
        require(recording.get('complete') is True and recording.get('workerRetired') is True,
                'Recording is incomplete or its writer has not retired')
        require(not any(recording.get(k, 0) for k in
                ('droppedFrames', 'droppedEvents', 'abandonedFrames', 'droppedObservations')), 'Recording loss')
        path = Path(recordings)/f"{entry['number']:05d}"/'observations.jsonl'
        with open_recording_jsonl(path) as stream:
            for line in stream:
                row = json.loads(line)
                if row.get('continuityContext'):
                    continue
                require(row['frameId'] not in frames, 'Duplicate original frame identity')
                frames[row['frameId']] = row
    require(bool(parts), 'No recorded segments')
    if batch:require(len(parts) == 1, 'A bounded batch must retain one complete recording segment')
    verify_scout_guard(run,parts,frames,run['segments'],recordings,reuse)
    source_hold=verify_batch_source_hold(run,parts,frames,run['segments'],recordings,reuse)
    executed_history=verify_executed_history(run,parts,frames,run['segments'],recordings,reuse)
    lease = tuple(parts[0]['hello'][k] for k in ('sessionId', 'ownerEpoch'))
    require(all(tuple(p['hello'][k] for k in ('sessionId', 'ownerEpoch')) == lease for p in parts),
            'More than one controller lease was used')
    require(all(p.get('status')=='completed' for p in (parts[:-1] if failure_prefix else parts))
            and (not failure_prefix or parts[-1].get('status')=='failed' and parts[-1].get('error')==run['error']),
            'Unexpected segment status')
    events = [e for p in parts for e in p.get('hybridNavigationEvents', [])]
    if any(e['type'].startswith('hybridBypass') for e in events):
        require(all(p['hybridNavigation'].get('rememberBypass') is True for p in parts),
                'Bypass events lack an opt-in lease')
    starts = [e for e in events if e['type'] == 'hybridStartVerified']
    endpoints = [e for e in events if e['type'] == 'hybridEndpointVerified']
    require(len(starts) == 1, 'Expected one independently admitted starting endpoint')
    require(len(endpoints) >= minimum_legs, 'Insufficient verified route legs')
    route_id = starts[0].get('routeId', COURTYARD_ROUTE)
    expected_profile=spec.profile_id if spec is not None else required_profile(route_id)
    if reuse is not None:
        require(route_id==reuse['routeId'] and expected_profile in SCOUT_PROFILES
                and expected_profile==reuse.get('navigationProfile')
                and len(endpoints)==reviewed_leg_count(spec) and run.get('endReason')=='hybridLegLimit',
                'Cached policy source observations belong to another reviewed scout route')
        samples=endpoints[-1].get('samples')
        require(isinstance(samples,list) and len(samples)==3,'Cached scout endpoint lacks its three original samples')
        require(0<=samples[-1]['atMs']-starts[0]['atMs']<=(60000 if batch else 35000),
                'Cached scout leg exceeded its unchanged 35-second deadline')
    navigation_profile=parts[0]['hybridNavigation'].get('profileId',COURTYARD_PROFILE)
    require(all(part['hybridNavigation'].get('profileId',COURTYARD_PROFILE)==navigation_profile for part in parts),
            'Navigation scope changed within the run')
    require(expected_profile==navigation_profile,
            'Fixed route and explicit localization scope differ')
    if navigation_profile!=COURTYARD_PROFILE:
        for part in parts:validate_capability(part.get('navigationGuidance') or {},navigation_profile)
        for frame in frames.values():
            pose=frame.get('navigationPose') or {}
            if pose.get('state')=='valid':
                require(allows_pose_scope(pose,navigation_profile) and pose.get('frameId')==frame['frameId']
                        and .99<=pose.get('positionConfidence',0)<=1 and .2<=pose.get('yawConfidence',0)<=1,
                        'Surface pose left its explicit scope or confidence bounds')
    require(all(p['hybridNavigation'].get('routeId', COURTYARD_ROUTE) == route_id for p in parts),
            'Fixed route changed within the run')
    if spec is not None:
        require(route_id==spec.route_id and starts[0]['target']==('waypoint-1' if batch else 'end')
                and all(row.get('routeSpec')==spec.document() and row.get('routeSpecSha256')==spec.sha256
                        for row in [starts[0],*(part['hybridNavigation'] for part in parts)]),
                'Controller geometry or its directed starting endpoint differs from the explicit review')
    start, end = spec.points[:2] if spec is not None else route_points(route_id)
    patrol = route_id == STREET_PATROL_ROUTE
    if edges is not None:
        closed=run.get('endReason')=='destinationQueueFinished'
        require(not closed or destination_batches and sum(e['type']=='warmQueueFinished' for e in events)==1,
                'Closed destination queue lacks its original finish decision')
        require(patrol and ((run.get('endReason') in ('hybridLegLimit','destinationQueueFinished') and len(endpoints) == len(edges))
                or (run.get('endReason') == 'userStop' and len(endpoints) < len(edges))
                or failure_prefix and len(endpoints)<=len(edges)),
                'Destination run has missing or surplus edges, or an unexpected stop')
        start = PATROL_STATIONS[edges[0][0]]
    goals = ({'waypoint-'+str(index):point for index,point in enumerate(spec.points[1:],1)} if batch
             else PATROL_STATIONS if patrol else dict(start=start, end=end))
    target = starts[0]['target']
    require(target in goals, 'Starting target is unknown')
    prior_frame, prior_at = starts[0]['frameId'], starts[0]['atMs']
    origin = frames.get(prior_frame) or {}
    pose = origin.get('navigationPose') or {}
    source_epoch = (origin.get('sourceFrame') or {}).get('captureEpoch')
    require(source_epoch and origin.get('frameWorldReadiness', {}).get('ready') is True
            and pose.get('state') == 'valid' and pose.get('frameId') == prior_frame
            and observation_timestamp(origin) == prior_at and allows_pose_scope(pose,navigation_profile)
            and .99 <= pose['positionConfidence'] <= 1 and .2 <= pose['yawConfidence'] <= 1
            and math.dist((pose['x'], pose['y']), end if not patrol and target == 'start' else start) <= 2,
            'Admission frame does not match the reviewed starting endpoint')
    for count, endpoint in enumerate(endpoints, 1):
        if batch:target = 'waypoint-' + str(count)
        if patrol:
            target = edges[count-1][1] if edges is not None else PATROL_ORDER[(count-1)%4+1]
        require(endpoint['completedLegs'] == count and endpoint['endpoint'] == target,
                'Endpoint count or alternating route order differs')
        target_point = goals[target]
        samples = endpoint['samples']
        require(len(samples) == 3, 'Endpoint lacks three distinct samples')
        require(endpoint['releaseAtMs'] >= prior_at, 'Endpoint release precedes prior verified progress')
        require(endpoint['sourceEpoch'] == source_epoch, 'Capture generation changed')
        for index, sample in enumerate(samples):
            require(sample['frameId'] > prior_frame and sample['atMs'] > prior_at, 'Source did not advance')
            require(sample['atMs'] >= endpoint['releaseAtMs'] + 80, 'Sample precedes the release barrier')
            if index:
                require(sample['atMs'] - samples[index-1]['atMs'] >= 80, 'Endpoint samples are too close')
            for older in samples[:index]:
                require(math.dist((sample['x'], sample['y']), (older['x'], older['y'])) <= 1.5
                        and abs((sample['yawDegrees']-older['yawDegrees']+180) % 360-180) <= 3,
                        'Endpoint samples are not stable')
            require(sample['frameId'] in frames, 'Endpoint source header is missing')
            frame = frames[sample['frameId']]
            pose = frame.get('navigationPose') or {}
            require(pose.get('state') == 'valid' and pose.get('frameId') == sample['frameId'], 'Invalid joined pose')
            require(all(pose[k] == sample[k] for k in ('x', 'y', 'yawDegrees')), 'Endpoint differs from source pose')
            require(frame['sourceFrame']['captureEpoch'] == source_epoch and
                    observation_timestamp(frame) == sample['atMs'], 'Endpoint source clock differs')
            require(math.dist((pose['x'], pose['y']), target_point) <= 2, 'Endpoint is outside its acceptance radius')
            require(allows_pose_scope(pose,navigation_profile) and .99 <= pose['positionConfidence'] <= 1
                    and .2 <= pose['yawConfidence'] <= 1, 'Unqualified native match')
            require(frame.get('frameWorldReadiness', {}).get('ready') is True, 'Endpoint is not a world frame')
            if batch:
                require(frame['frameWorldReadiness'].get('epoch') == endpoint['releaseEpoch'],
                        'Batch endpoint samples changed the acknowledged release generation')
            prior_frame, prior_at = sample['frameId'], sample['atMs']
        target = 'end' if target == 'start' else 'start'
    decisions = [d for p in parts for d in p.get('decisions', [])]
    if batch:verify_reviewed_batch(spec, starts, endpoints, decisions, frames)
    accepted = {d['acceptance']['requestId']: d for d in decisions if d.get('acceptance', {}).get('type') == 'accepted'}
    receipts = {r['requestId']: r for p in parts for r in p.get('receipts', [])}
    climb_actions = {a['requestId']: a for p in parts for a in p.get('navigationClimbActions', [])
                     if a['acceptance'].get('type') == 'accepted'}
    climb_events = [e for p in parts for e in p.get('navigationClimbRecoveryEvents', [])]
    transitions = [e for p in parts for e in p.get('controlTransitions', [])]
    climb_ages = []
    for request, action in climb_actions.items():
        receipt = receipts.get(request) or {}
        applied = receipt.get('appliedSteps') or []
        frame = frames.get(action['frameId'])
        arguments = action['arguments']
        require(frame and len(applied) == 1 and receipt.get('frameId') == action['frameId']
                and receipt.get('modelId') == action['origin'] == 'navigation-climb-drop-v1'
                and arguments.get('modelId') == action['origin'] and arguments.get('frameId') == action['frameId']
                and arguments.get('requestId') == action['acceptance'].get('requestId') == request
                and receipt.get('acceptedAtMs') == action['acceptance']['acceptedAtMs'] <= applied[0]['startedAtMs']
                and receipt['status'] == 'completed' and receipt['reason'] == 'horizon_complete'
                and arguments['steps'] == [dict(keys=['X'], durationMs=100, mouseDx=0, mouseDy=0)]
                and applied[0].get('keys') == ['X'] and applied[0].get('mouseDx') == applied[0].get('mouseDy') == 0
                and applied[0]['startedAtMs'] < receipt['endedAtMs'] < arguments['expiresAtMs'],
                'Climb drop lacks its exact terminal X receipt')
        source_at = observation_timestamp(frame)
        age = applied[0]['startedAtMs']-source_at
        require(0 <= age < 150 and arguments['startBeforeMs'] == source_at+150
                and arguments['expiresAtMs'] == source_at+250 and applied[0]['startedAtMs'] < arguments['startBeforeMs'],
                'Climb drop exceeded its source deadline')
        climb_ages.append(age)
    require(len(accepted) == run['acceptedInputActions'], 'Accepted-action total differs')
    require(set(accepted) <= set(receipts), 'An accepted action has no terminal receipt')
    dispatch_ages = []
    for request, decision in accepted.items():
        receipt = receipts[request]
        require(decision['frameId'] in frames and
                observation_timestamp(frames[decision['frameId']]) == decision['observationTimestampMs'],
                'Action source clock differs from its recorded frame')
        require(receipt['frameId'] == decision['frameId'], 'Receipt joined to another source frame')
        require(receipt['modelId'] == decision['hybridNavigation']['owner'], 'Controller attribution differs')
        steps = receipt.get('appliedSteps') or []
        if steps:
            age = steps[0]['startedAtMs'] - decision['observationTimestampMs']
            require(0 <= age <= 150, 'First software input exceeded the source deadline')
            dispatch_ages.append(age)
    require(parts[-1]['hybridNavigation']['completedLegs'] == len(endpoints), 'Final leg total differs')
    circuits, partial = audit_patrol(starts[0], endpoints, events, frames, parts, run, accepted, receipts,
                                     source_epoch, edges, failure_prefix) if patrol else ([], [])
    require(edges is not None or not any(e['type'] in (RETRY,RELEASE_REJECTED,RELEASE_RETRY) for e in events),
            'Release and photo retries require a directed route')
    retries = verify_retry_poses(events,frames,parts,receipts,destination_plan.get('confirmFirstArrival',False)) if edges is not None else {}
    reissues = verify_release_reissues(events,frames,parts,receipts) if edges is not None else []
    cameras = audit_camera(parts, run['segments'], recordings, frames, route_id, camera_checkpoint)
    shadow = (audit_shadow(decisions, frames, receipts, run['segments'], recordings, route_id, shadow_checkpoint, edges)
              if shadow_checkpoint else None)
    landmarks = None
    if landmark_checkpoint:
        from audit_patrol_landmarks import audit_landmarks
        require(patrol, 'Visual station validation requires the street patrol')
        landmarks = audit_landmarks(run, parts, events, frames, recordings, source_epoch, landmark_checkpoint, ffmpeg, ffprobe)
    require(cameras['applied'] >= minimum_calibrated_actions, f"Only {cameras['applied']} verified calibrated actions")
    require(len(circuits) >= minimum_circuits, f'Only {len(circuits)} verified patrol circuits')
    attempts = []
    leg_start, pending = starts[0]['atMs'], []
    for event in events:
        if event['type'] in ('hybridObstacleRecovery', 'hybridClimbRecovery'):
            pending.append(event)
        elif event['type'] == 'hybridEndpointVerified':
            for earlier in pending[:-1]:
                attempts.append(dict(triggerAtMs=earlier['atMs'], attempt=earlier['attempt'], verified=False,
                                     triggerKind='climbDrop' if earlier['type'] == 'hybridClimbRecovery' else 'stationaryForward',
                                     reason='Another recovery preceded the verified endpoint'))
            if pending:
                attempts.append(audit_passage(pending[-1], event, leg_start, frames, accepted, receipts,
                                              route_id, goals[event['endpoint']], climb_actions, climb_events,
                                              transitions))
            leg_start, pending = event['samples'][-1]['atMs'], []
    attempts.extend(dict(triggerAtMs=e['atMs'], attempt=e['attempt'], verified=False,
                         triggerKind='climbDrop' if e['type'] == 'hybridClimbRecovery' else 'stationaryForward',
                         reason='No subsequent verified endpoint') for e in pending)
    passages = sum(a['verified'] and a['triggerKind'] == 'stationaryForward' for a in attempts)
    climb_passages = sum(a['verified'] and a['triggerKind'] == 'climbDrop' for a in attempts)
    require(passages >= minimum_obstacle_passages, f'Only {passages} verified stall passages: {attempts}')
    require(climb_passages >= minimum_climb_passages, f'Only {climb_passages} verified climb passages: {attempts}')
    teachings, replays = audit_bypasses(events, attempts, frames, accepted, receipts, route_id, source_epoch,
                                        transitions, decisions)
    require(len(replays) >= minimum_bypass_replays, f'Only {len(replays)} verified bypass replays')
    rebinds = sum(len(r['rebinds']) for r in replays)
    require(rebinds >= minimum_bypass_rebinds, f'Only {rebinds} verified bypass rebinds')
    result=dict(version=1, passed=not failure_prefix, scope='directed-destination-endpoint-and-software-input-joins' if edges is not None
                else 'fixed-route-endpoint-and-software-input-joins', routeId=route_id,
                verifiedLegs=len(endpoints), controllerLeases=1, modelLoads=run['modelLoads'],
                verifiedCircuits=len(circuits), patrolCircuits=circuits, partialPatrolLegs=[] if edges is not None else partial,
                **({'directedLegs':partial,'releaseReissues':reissues,'stationaryPhotoRetries':[dict(originalFrameId=fid,
                    frameIds=[e['frameId'] for e in attempts]) for fid,attempts in retries.items()]} if edges is not None else {}),
                cameraCalibration=cameras, steeringShadow=shadow, landmarkShadow=landmarks,
                verifiedRouteSeconds=(endpoints[-1]['samples'][-1]['atMs']-starts[0]['atMs'])/1000,
                sourceFrames=len(frames), acceptedActions=len(accepted), appliedActions=len(dispatch_ages),
                climbDropAppliedActions=len(climb_ages), totalAppliedActions=len(dispatch_ages)+len(climb_ages),
                maximumClimbDropDispatchAgeMs=max(climb_ages) if climb_ages else None,
                medianFirstSoftwareDispatchAgeMs=statistics.median(dispatch_ages) if dispatch_ages else None,
                maximumFirstSoftwareDispatchAgeMs=max(dispatch_ages) if dispatch_ages else None,
                obstacleAttempts=attempts, verifiedStallPassages=passages, verifiedClimbPassages=climb_passages,
                physicalContactVerified=False,
                bypassTeachings=teachings, bypassReplays=replays, verifiedBypassReplays=len(replays),
                verifiedBypassRebinds=rebinds,
                verifiedCameraRebinds=sum(b['cameraAllowanceUsed'] for r in replays for b in r['rebinds']),
                physicalInputDeliveryVerified=False, generalNavigationQualified=False)
    if reuse is not None:result['policyReuse']=reuse
    if executed_history is not None:result['executedHistory']=executed_history
    if source_hold is not None:result['batchSourceHold']=source_hold
    if spec is not None:
        result.update(scope=('reviewed-scout-batch-endpoint-and-software-input-joins' if batch
                             else 'reviewed-scout-endpoint-and-software-input-joins'),
                      routeSpec=spec.document(),routeSpecSha256=spec.sha256)
    return result


def main():
    """Audit only explicitly supplied local evidence paths and save a small result."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run', required=True)
    parser.add_argument('--recordings', required=True)
    parser.add_argument('--repository', default=str(Path(__file__).resolve().parents[2]))
    parser.add_argument('--policy-reuse-proof',type=Path,help='Explicit fresh-run proof for a zero-load cached scout leg')
    parser.add_argument('--reviewed-scout-route',type=Path,help='Explicit immutable geometry to replay independently against native observations')
    parser.add_argument('--minimum-legs', type=int, default=1)
    parser.add_argument('--destination-plan', help='Verify the exact directed edges of this frozen destination plan')
    parser.add_argument('--batch-intent', action='append', type=Path,
                        help='Published successor .intent.json in order, after the initial --destination-plan')
    parser.add_argument('--minimum-circuits', type=int, default=0,
                        help='Require completed stair-front → junction → west-lamp → junction → stair-front circuits')
    parser.add_argument('--camera-checkpoint', help='Require exact local checkpoint bytes for a calibrated turn')
    parser.add_argument('--shadow-checkpoint', help='Recompute every shadow score from this exact checkpoint')
    parser.add_argument('--landmark-checkpoint', help='Join every live station classification and rescore its archived video frame')
    parser.add_argument('--ffmpeg', default='ffmpeg')
    parser.add_argument('--ffprobe', default='ffprobe')
    parser.add_argument('--minimum-calibrated-actions', type=int, default=0)
    parser.add_argument('--baseline-run', help='Compare against a separately sealed uncalibrated patrol')
    parser.add_argument('--baseline-recordings')
    parser.add_argument('--minimum-obstacle-passages', type=int, default=0,
                        help='Require receipt-backed stalls followed by recovery and forward endpoint passage')
    parser.add_argument('--minimum-bypass-replays', type=int, default=0,
                        help='Require complete traversals of learned corners without a new obstacle recovery')
    parser.add_argument('--minimum-bypass-rebinds', type=int, default=0,
                        help='Require verified stale-pose readmissions on completed bypass replay legs')
    parser.add_argument('--minimum-climb-passages', type=int, default=0,
                        help='Require independently verified X-drop exits, lateral clearance and endpoint passage')
    parser.add_argument('--output', required=True)
    args = parser.parse_args()
    if bool(args.baseline_run) != bool(args.baseline_recordings):
        parser.error('--baseline-run and --baseline-recordings must be supplied together')
    batches = None
    if args.batch_intent:
        if not args.destination_plan:
            parser.error('--batch-intent requires the original --destination-plan')
        batches = [json.loads(Path(args.destination_plan).read_bytes()),
                   *(json.loads(p.read_bytes())['plan'] for p in args.batch_intent)]
    result = audit(args.run, args.recordings, repository=args.repository, minimum_legs=args.minimum_legs,
                   minimum_obstacle_passages=args.minimum_obstacle_passages,
                   minimum_circuits=args.minimum_circuits, destination_plan=args.destination_plan, destination_batches=batches,
                   camera_checkpoint=args.camera_checkpoint, minimum_calibrated_actions=args.minimum_calibrated_actions,
                   shadow_checkpoint=args.shadow_checkpoint,
                   landmark_checkpoint=args.landmark_checkpoint, ffmpeg=args.ffmpeg, ffprobe=args.ffprobe,
                   minimum_climb_passages=args.minimum_climb_passages,
                   minimum_bypass_rebinds=args.minimum_bypass_rebinds,
                   minimum_bypass_replays=args.minimum_bypass_replays,policy_reuse_proof=args.policy_reuse_proof,
                   reviewed_scout_route=load_reviewed_route(args.reviewed_scout_route) if args.reviewed_scout_route else None)
    if args.baseline_run:
        baseline = audit(args.baseline_run, args.baseline_recordings, repository=args.repository, minimum_circuits=1)
        result['patrolComparison'] = compare_patrols(baseline, result)
    Path(args.output).write_text(json.dumps(result, indent=2), encoding='utf-8')
    print(json.dumps(result, indent=2))


if __name__ == '__main__':
    main()
