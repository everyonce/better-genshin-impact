(function (root, factory) {
  var api = factory();
  root.ActOneLocalPause = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var KEYS = ['VK_B', 'VK_J', 'VK_ESCAPE'];
  var FRESH_MS = 1000;
  var INPUT_GAP_MS = 750;

  function clone(value) {
    if (value === null || typeof value !== 'object') return value;
    var copy = Array.isArray(value) ? [] : {};
    Object.keys(value).forEach(function (key) { copy[key] = clone(value[key]); });
    return copy;
  }

  function freeze(value) {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
      Object.keys(value).forEach(function (key) { freeze(value[key]); });
      Object.freeze(value);
    }
    return value;
  }

  // Publication may follow capture by several seconds if localization or disk I/O stalls.
  // Legacy clients can omit the exposure time. BetterGI requires the stamped mode.
  function imageTime(o, session, required) {
    var stamp = o.hud && o.hud.captureStamp;
    if (stamp === undefined && !required) return o.timestamp;
    if (!stamp || stamp.source !== 'game-capture-start' || stamp.session !== session ||
        stamp.frameId !== o.frameId) return NaN;
    return stamp.capturedAt;
  }
  function usableImage(o, now, session, required) {
    if (!o || o.session !== session) return false;
    var captured = imageTime(o, session, required);
    return Number.isFinite(now) && Number.isFinite(captured) && Number.isFinite(o.timestamp) &&
      captured <= o.timestamp && o.timestamp <= now && now - captured <= FRESH_MS;
  }

  function ensure(request, api) {
    if (!request || typeof request.session !== 'string' || !request.session || !api)
      return Promise.reject(new Error('local pause requires a pinned session and API'));
    // Host capture/OCR calls are synchronous and cannot be preempted by JS.
    // Measure them, then prohibit any further input once the deadline expires.
    var originalApi=api;
    api=Object.create(originalApi);
    ['release','pauseObserve','pauseProof','pauseInputReady','pauseKey','pauseRecoverFocus','pausePending','pauseResolveKnownUi','pauseDialogueHandoff','sleep'].forEach(function(name){
      if(typeof originalApi[name]!=='function')return;
      api[name]=async function(){
        var begin=originalApi.now();
        try{return await originalApi[name].apply(originalApi,arguments);}
        finally{if(typeof originalApi.pauseTiming==='function')originalApi.pauseTiming({operation:name,startedAt:begin,finishedAt:originalApi.now(),elapsedMs:originalApi.now()-begin});}
      };
    });
    var session = request.session;
    var maxWaitMs=request.maxWaitMs===undefined?60000:request.maxWaitMs;
    if(!Number.isInteger(maxWaitMs)||maxWaitMs<5000||maxWaitMs>60000)return Promise.reject(new Error("local pause deadline must be 5000..60000ms"));
    var hardDeadlineAt=request.hardDeadlineAt;
    if(hardDeadlineAt!==undefined&&!Number.isFinite(hardDeadlineAt))return Promise.reject(new Error('Finite absolute pause deadline required'));
    var afterFrame = request.afterFrameId;
    if (!Number.isInteger(afterFrame) || afterFrame < 0)
      return Promise.reject(new Error('local pause requires a nonnegative integer afterFrameId'));
    var lastFrame = afterFrame;
    var lastTimestamp = -Infinity;
    var lastImageTime = -Infinity;
    var lastInputAt = -Infinity;
    var inputIndex = 0;
    var sourceFrame = afterFrame;
    var events = 0;
    var lastHeartbeat = -Infinity;
    var errors = [];
    var startedAt = api.now();
    // Use one deadline for both the local budget and the caller's outer lease.
    var deadlineAt = Math.min(startedAt + maxWaitMs, hardDeadlineAt === undefined ? Infinity : hardDeadlineAt);
    var seed = request.initialObservation || null;

    function note(where, error) {
      if (errors.length < 20) errors.push({ where: where, error: String(error && error.message || error) });
    }
    function expired(){return api.now()>=deadlineAt;}
    async function assertBudget(){
      if(!expired())return;
      await confirmedRelease();
      await pending();
      var e=new Error('Pause protection exhausted: host call exceeded deadline; pause is UNVERIFIED');
      e.code='PAUSE_PROTECTION_EXHAUSTED';throw e;
    }
    // Never ask the host to sleep beyond the lease or pass a negative duration.
    async function boundedSleep(ms) {
      await assertBudget();
      try { await api.sleep(Math.max(0, Math.min(ms, deadlineAt - api.now()))); }
      finally { await assertBudget(); }
    }
    async function pending() {
      if (typeof api.pausePending !== 'function') return;
      try {
        await api.pausePending({ session: session, events: events, attempts: inputIndex,
          lastFrameId: lastFrame, errors: errors.slice(), waiting: true });
      } catch (error) { note('pausePending', error); }
    }
    function usable(o, now) {
      return usableImage(o, now, session, request.requireCaptureStamp);
    }
    function fresh(o, now) {
      return usable(o, now) && Number.isInteger(o.frameId) && o.frameId > lastFrame &&
        o.timestamp > lastTimestamp && imageTime(o, session, request.requireCaptureStamp) > lastImageTime;
    }
    async function safeRecover(reason) {
      if (typeof api.pauseRecoverFocus !== 'function') return;
      try { await api.pauseRecoverFocus(session, { reason: reason, readOnly: true }); }
      catch (error) { note('pauseRecoverFocus', error); }
    }
    async function observe() {
      try { return await api.pauseObserve(); }
      catch (error) {
        if(error&&error.code==='CAPTURE_STORAGE_BLOCKED'){await confirmedRelease();throw error;}
        note('pauseObserve', error); await safeRecover('capture failed'); return null;
      }
    }
    async function proofFor(o) {
      try {
        var proof = await api.pauseProof(o);
        if (!proof || !usable(o, api.now())) return null;
        if (!proof || !['inventory', 'journal', 'domain', 'menu', 'party', 'map'].includes(proof.kind) ||
            !Array.isArray(proof.evidence) || proof.evidence.length === 0)
          throw new Error('pauseProof returned an invalid proof');
        var result = clone({ verified: true, session: session, sourceFrameId: sourceFrame,
          pauseFrameId: o.frameId, timestamp: o.timestamp, kind: proof.kind, evidence: proof.evidence });
        return freeze(result);
      } catch (error) { note('pauseProof', error); return null; }
    }
    async function confirmedRelease() {
      try { await api.release(); return true; }
      catch (error) { note('release', error); return false; }
    }

    return (async function watchdog() {
      while (true) {
        // A blocked dialogue must not own the controller and write frames forever.
        // Leave a failure, never a synthetic pause proof. The caller latches a fault.
        if (expired() || events >= 120 || api.now() - startedAt >= maxWaitMs) {
          await confirmedRelease();
          await pending();
          var exhausted = new Error('Pause protection exhausted: pause is UNVERIFIED; fresh state and supported recovery required');
          exhausted.code = 'PAUSE_PROTECTION_EXHAUSTED';
          throw exhausted;
        }
        var releasedThisCycle = await confirmedRelease();
        await assertBudget();
        var settledThisCycle = false;
        // A caller may hand off its just-observed post-action frame. It must
        // pass the same session/freshness checks, and adapter input readiness
        // still binds it to the current captured frame and foreground game.
        var reused = !!seed && fresh(seed, api.now());
        var o = reused ? seed : await observe();
        seed = null;
        await assertBudget();
        events = Math.min(events + 1, 1000000);
        var now;
        try { now = api.now(); } catch (error) { now = Date.now(); note('now', error); }
        if (o && o.session !== session) {
          await safeRecover('session changed');
        } else if (fresh(o, now)) {
          lastFrame = o.frameId;
          lastTimestamp = o.timestamp;
          lastImageTime = imageTime(o, session, request.requireCaptureStamp);
          var verified = await proofFor(o);
          await assertBudget();
          if (verified) {
            if (releasedThisCycle) return verified;
          } else {
            await assertBudget();
            if (releasedThisCycle && typeof api.pauseDialogueHandoff === 'function') {
              var conversationActive = await api.pauseDialogueHandoff(o);
              await assertBudget();
              if (conversationActive && usable(o, api.now())) return freeze({conversationActive:true,session:session,frameId:o.frameId,timestamp:o.timestamp});
            }

            if (!expired() && usable(o, api.now()) && releasedThisCycle && api.now() - lastInputAt >= INPUT_GAP_MS) {
              var knownUiResult = null;
              var knownUiFailed = false;
              if (typeof api.pauseResolveKnownUi === 'function') {
                // The hook may resolve a specific known UI state; it cannot establish pause proof.
                verified = await proofFor(o);
                await assertBudget();
                if (verified) {
                  if (releasedThisCycle) return verified;
                } else if (usable(o, api.now())) {
                  await assertBudget();
                  try { knownUiResult = await api.pauseResolveKnownUi(o); }
                  catch (error) {
                    note('pauseResolveKnownUi', error);
                    knownUiFailed = true;
                    await safeRecover('known UI resolution failed');
                  }
                  await assertBudget();
                  if (knownUiResult === true) {
                    // Resolver input may occur late inside its host callback.
                    // Conservatively start the gap when that callback finishes.
                    lastInputAt = api.now();
                    sourceFrame = o.frameId;
                    knownUiFailed = true; // Always observe a new frame before any pause-key fallback.
                  }
                }
              }
              if (inputIndex < KEYS.length && !knownUiFailed && knownUiResult !== true) {
              var ready = false;
              try { ready = !!(await api.pauseInputReady(o)); }
              catch (error) { note('pauseInputReady', error); }
              await assertBudget();
              // Re-check pause recognition immediately before any input. A recognized menu is input-proof.
              verified = await proofFor(o);
              await assertBudget();
              if (verified) {
                if (releasedThisCycle) return verified;
              } else if (ready && !expired() && usable(o, api.now())) {
                await assertBudget();
                var key = KEYS[inputIndex], attemptedAt = api.now(), response = null;
                try { response = await api.pauseKey(o, key, 60); }
                catch (error) { note('pauseKey', error); }

                // If key-down might have happened, never try this key again.
                // Only an explicit refusal leaves it available on a new image.
                if (response !== 'no key sent') {
                  inputIndex++;
                  lastInputAt = attemptedAt;
                  sourceFrame = o.frameId;
                }
                await assertBudget();
                if (reused && response !== 'no key sent') {
                  await boundedSleep(650);
                  settledThisCycle = true;
                }
                // The next pass captures again before any other input.
              }
              }
            }
          }
        } else {
          await safeRecover('stale or invalid observation');
        }
        await assertBudget();
        if (now - lastHeartbeat >= 5000) { lastHeartbeat = now; await pending(); }
        await assertBudget();
        // The seed key already waited for the menu response; capture next rather
        // than adding another polling delay. The independent input gap stays intact.
        if (!settledThisCycle) {
          try { await boundedSleep(events < 8 ? 250 : events < 32 ? 1000 : 5000); }
          catch (error) {
            if (error && error.code === 'PAUSE_PROTECTION_EXHAUSTED') throw error;
            note('sleep', error);
          }
        }
      }
    })();
  }

  return Object.freeze({ ensure: ensure, usableImage: usableImage });
});
