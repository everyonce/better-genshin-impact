// On the ledge above Windrise there is no HP bar over the briars.
// Amber needs to find them again each time her bow moves the camera.
(function(root) {
    'use strict';

    function nearChest(p) {
        return p?.map === 'Teyvat' && Number.isFinite(p.x) && Number.isFinite(p.y) &&
            Math.hypot(p.x + 1121.26, p.y - 2047.11) <= 5.5;
    }

    function visible(b) {
        return !!b && Number.isFinite(b.x) && Number.isFinite(b.y) &&
            Number.isFinite(b.scale) && b.scale > 0 && b.scale <= 3 &&
            Number.isFinite(b.quality) && b.quality >= .85;
    }

    // The thick vine runs diagonally across the lid. Amber can aim
    // anywhere along it. Find the part nearest her crosshair.
    function closest(b) {
        const dx = 70 * b.scale, dy = -22 * b.scale;
        const norm = dx*dx + dy*dy;
        const along = ((960-b.x)*dx + (540-b.y)*dy) / norm;
        const t = Math.max(-1, Math.min(1, along));
        return {x:b.x + dx*t, y:b.y + dy*t};
    }

    function onTarget(b) {
        if (!visible(b)) return false;
        const point = closest(b);
        return Math.hypot(point.x-960, point.y-540) < 22*b.scale;
    }

    async function burn(previous, party, deadline, api) {
        let view = previous, inputMs = 0;
        if (!Number.isFinite(deadline)) throw Error('Amber needs a time limit for the shot');
        const shot = {}, finishAiming = deadline - 3500;


        function current() {
            const s = view.hud?.captureStamp, now = api.now();
            return view.session === api.session && s?.session === view.session &&
                s.frameId === view.frameId && s.source === 'game-capture-start' &&
                Number.isInteger(s.frameId) && Number.isInteger(s.capturedAt) &&
                Number.isInteger(view.timestamp) && view.timestamp <= now &&
                view.timestamp >= s.capturedAt && now - s.capturedAt <= 1000 &&
                now + 200 < deadline && !view.fastSample && api.rightAccount(view);
        }

        async function see(delay, track) {
            requireNew = true;
            api.checkStop();
            await api.sleep(delay);
            const since = api.now(), id = view.frameId;
            // A redraw sometimes outlives the image it took.
            for (let retry = 0; retry < 2; retry++) {
                const last = view.hud?.captureStamp?.capturedAt;
                view = await api.observe(track);
                requireNew = !(current() && view.frameId > id &&
                    view.hud.captureStamp.capturedAt >= since &&
                    (last == null || view.hud.captureStamp.capturedAt > last));
                if (!requireNew) return;
            }
        }
        let requireNew = true;

        const fresh = () => !requireNew && current();
        const active = name => fresh() && nearChest(view.map) && api.roadClear(view) &&
            party.party(view, name, true);
        const kaeya = () => active('Kaeya') && view.hud.amberFit === true;
        const amber = () => active('Amber');
        const target = () => view.hud?.briars;
        const canStart = () => kaeya() && visible(target());
        const canRaise = () => amber() && visible(target());

        async function confirm(name, track) {
            // The party slots are still animating after the switch.
            // Don't press another key while we wait for the name to settle.
            const expected = name === 'Amber' ? 1809 : 4015;
            for (let i = 0; i < 2 && !active(name); i++) {
                if (!fresh() || !nearChest(view.map) || !api.roadClear(view) ||
                    view.hud.health.max !== expected || api.now() + 800 >= finishAiming) break;
                await see(180, track);
            }
        }

        function inSight() {
            return fresh() && party.aimMode(view) && view.hud.sight === true;
        }

        function canTrack() {
            const h = view.hud, p = h?.health;
            return inSight() && visible(target()) &&
                !h.loading && !h.aerialBossVisible && !h.hostileDirectionArrow &&
                Array.isArray(h.bowAimBars) && h.bowAimBars.length === 0 &&
                p?.max === 1809 && Number.isInteger(p.current) &&
                p.current >= p.max * .85 && p.current <= p.max;
        }

        function guard(condition) {
            api.checkStop();
            if (!condition()) throw Error('Amber needs a fresh view of the briars');
        }

        async function press(key, condition) {
            const started = api.now();
            await api.press(key,view,()=>guard(condition));
            inputMs += api.now() - started;
        }

        function result(problem) { return {view, shot, inputMs, problem}; }

        await see(150);
        if (!fresh()) return result('Image of the ledge has expired');
        if (canStart() && api.now() + 15000 < finishAiming) {
            shot.kaeya = view.frameId;
            const track = target();
            await press('VK_2', canStart);
            await see(450, track);
            await confirm('Amber', track);
        } else if (!amber()) {
            return result();
        }

        async function takeShot() {
            if (!canRaise() || api.now() + 15000 >= finishAiming) return;
            shot.amber = view.frameId;
            await press('VK_R', canRaise);
            const charged = api.now() + 1650;
            await see(300);

            // Small camera movements changed the chest's position very
            // little at this distance. Three 155-unit inputs raised the
            // vines by 86 px in Amber's sight.
            const aim = party.bowAim(300, 640, {x:.28,y:.2});
            for (let i = 0; i < 10 && canTrack() && api.now() < finishAiming; i++) {
                const b = target();
                if (!onTarget(b)) {
                    api.look(aim(closest(b)), view, () => guard(canTrack));
                    await see(145, b);
                } else if (api.now() < charged) {
                    await see(Math.min(450, charged - api.now()), b);
                } else {
                    // Check the crosshair and the vines once more just before release.
                    await press('VK_LBUTTON', () => {
                        const {sight, bars, spot} = api.sight(b);
                        return sight && Array.isArray(bars) && !bars.length && onTarget(spot) &&
                            canTrack() && onTarget(target()) && api.now() < finishAiming;
                    });
                    shot.released = view.frameId;
                    await see(400);
                    break;
                }
            }
        }

        try {
            await takeShot();
        } finally {
            // R toggles, so leave it alone if she has already lowered the bow.
            if (requireNew || !fresh()) await see(200);
            if (inSight()) {
                await press('VK_R', inSight);
                await see(280);
                await confirm('Amber');
            }
            if (amber()) {
                await press('VK_3', amber);
                await see(430);
                await confirm('Kaeya');
            }
        }

        if (!active('Kaeya')) return result('Need to recover Kaeya beside the chest');
        shot.restored = view.frameId;
        return result();
    }

    root.AmberAtWindrise = {burn};
    if (typeof module !== 'undefined' && module.exports) module.exports = root.AmberAtWindrise;
})(typeof globalThis === 'undefined' ? this : globalThis);
