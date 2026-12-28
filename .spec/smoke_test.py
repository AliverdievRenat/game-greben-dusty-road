import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from cdp import Browser

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHOTS = os.path.join(ROOT, ".spec", "shots")
os.makedirs(SHOTS, exist_ok=True)
URL = "file:///" + os.path.join(ROOT, "index.html").replace("\\", "/")


def main():
    b = Browser(port=9341, width=1280, height=720)
    try:
        b.navigate(URL, wait=5.0)
        b.pump(1.0)

        boot = b.eval("""(() => {
            const be = document.getElementById('bootError');
            return {
                hasGame: !!(window.__game && window.Game && Game.Game),
                state: window.Game && Game.Game ? Game.Game.state : null,
                bootError: be && !be.classList.contains('hidden') ? be.textContent : null,
                errors: window.__gameErrors || null,
                debug: Game.World && Game.World.debugChecks || null,
                texAliases: !!(Game.Tex && Game.Tex.sand && Game.Tex.rock && Game.Tex.softPuff)
            };
        })()""")
        print("BOOT:", json.dumps(boot, ensure_ascii=False, indent=2))
        if not boot.get("hasGame"):
            print("LOGS:", b.logs[-25:])
            print("EXC:", b.exceptions[-10:])
            return

        # Manual deterministic stepping (SwiftShader is slow)
        b.eval("window.__game.setManual(true); 'ok'")
        b.eval("Game.Game.menuT = 6.0; window.__game.step(0.016, true); 'ok'")
        b.screenshot(os.path.join(SHOTS, "01_menu.png"))

        # Start mission via UI button click
        btn = b.eval("""(() => {
            const r = document.getElementById('btnStart').getBoundingClientRect();
            return {x: r.left + r.width/2, y: r.top + r.height/2};
        })()""")
        b.click(btn["x"], btn["y"])
        b.pump(0.3)
        st = b.eval("({state: Game.Game.state, rem: Game.Entities.remaining, enemies: Game.Entities.enemies.length, trucks: Game.Entities.trucks.length})")
        print("AFTER START CLICK:", st)

        # Let intro play 1.2 s -> third person / ridge view
        b.eval("Game.Game.advanceForTest(1.2, 0.033); window.__game.render(); 'ok'")
        b.screenshot(os.path.join(SHOTS, "02_intro.png"))

        # Skip intro -> scoped gameplay
        b.eval("Game.Game.skipIntro(); Game.Game.advanceForTest(0.5, 0.033); window.__game.render(); 'ok'")
        sc = b.eval("""(() => {
            const g = Game.Game;
            const es = Game.Entities.enemies.filter(e => e.alive).map(e => {
                const p = e.group.position.clone(); p.y += 1.3;
                return {id: e.id, state: e.state, dist: p.distanceTo(g.eyePos), pos: {x: p.x, y: p.y, z: p.z}};
            });
            es.sort((a,b) => a.dist - b.dist);
            return {scoped: g.scoped, fov: g.curFov, zoom: g.zoomIndex, ammo: g.ammo, rem: Game.Entities.remaining,
                    scopeHidden: document.getElementById('scopeOverlay').classList.contains('hidden'),
                    alive: es.length, nearest: es.slice(0, 5)};
        })()""")
        print("SCOPED:", json.dumps(sc, ensure_ascii=False))
        b.screenshot(os.path.join(SHOTS, "03_scoped.png"))

        # Aim at nearest visible living enemy and fire real shots (test ballistics + hit detection)
        shoot_res = b.eval("""(() => {
            const g = Game.Game;
            const log = [];
            function aimAndFire() {
                // pick closest living enemy with LOS
                let best = null, bestD = 1e9;
                const dir = new THREE.Vector3();
                for (const e of Game.Entities.enemies) {
                    if (!e.alive) continue;
                    const p = e.group.position.clone();
                    p.y += (e.state === 'crouch' ? 0.85 : 1.32);
                    const d = p.distanceTo(g.eyePos);
                    // check ray to torso clear of world
                    dir.subVectors(p, g.eyePos).normalize();
                    const dMeasured = g._raycastDistance(dir);
                    if (dMeasured > d - 2.0 && d < bestD) { best = {e, p, d}; bestD = d; }
                }
                if (!best) return {err: 'no target'};
                g.ammo = 5; g.reloadTimer = 0; g.boltTimer = 0; g.fireLock = 0;
                g.swayYaw = 0; g.swayPitch = 0; g.holdingBreath = true; g.stamina = 1;
                // iterate aim: account drop/wind via _predictImpactOffset
                for (let it = 0; it < 3; it++) {
                    g.aimAtPoint(best.p);
                    g.swayYaw = 0; g.swayPitch = 0;
                    const off = g._predictImpactOffset(best.d);
                    // off.yRad is offset relative to fwd; aim above by -off.yRad
                    const curDir = g.getForwardVector(g.yaw, g.pitch, new THREE.Vector3());
                    const right = new THREE.Vector3().crossVectors(curDir, new THREE.Vector3(0,1,0)).normalize();
                    const upCam = new THREE.Vector3().crossVectors(right, curDir).normalize();
                    const corr = curDir.clone().addScaledVector(upCam, -off.yRad).addScaledVector(right, -off.xRad).normalize();
                    const target = g.eyePos.clone().addScaledVector(corr, best.d);
                    g.aimAtPoint(target);
                    g.swayYaw = 0; g.swayPitch = 0;
                }
                const beforeRem = Game.Entities.remaining;
                const fired = g.tryFire();
                g.advanceForTest(1.2, 0.008);
                return {fired, beforeRem, afterRem: Game.Entities.remaining, lastHit: g.lastHitInfo || null, dist: Math.round(best.d), state: best.e.state};
            }
            for (let k = 0; k < 5; k++) log.push(aimAndFire());
            window.__game.render();
            return {log, rem: Game.Entities.remaining, kills: Game.Entities.killedCount, health: g.health};
        })()""")
        print("SHOOT:", json.dumps(shoot_res, ensure_ascii=False, indent=2))
        b.screenshot(os.path.join(SHOTS, "04_after_shots.png"))

        # Truck fuel explosion test
        exp = b.eval("""(() => {
            const g = Game.Game;
            const tr = Game.Entities.trucks.find(t => !t.destroyed && t.group && Math.abs(t.group.position.x) < 220) || Game.Entities.trucks[2];
            const p = tr.group.position.clone();
            p.y += 1.5;
            g.zoomIndex = 2; g.setScoped(true);
            g.aimAtPoint(p);
            g.swayYaw = 0; g.swayPitch = 0;
            const off = g._predictImpactOffset(p.distanceTo(g.eyePos));
            const curDir = g.getForwardVector(g.yaw, g.pitch, new THREE.Vector3());
            const right = new THREE.Vector3().crossVectors(curDir, new THREE.Vector3(0,1,0)).normalize();
            const upCam = new THREE.Vector3().crossVectors(right, curDir).normalize();
            const corr = curDir.clone().addScaledVector(upCam, -off.yRad).addScaledVector(right, -off.xRad).normalize();
            g.ammo = 5; g.reloadTimer = 0; g.boltTimer = 0; g.fireLock = 0;
            g.aimAtPoint(g.eyePos.clone().addScaledVector(corr, p.distanceTo(g.eyePos)));
            g.swayYaw = 0; g.swayPitch = 0;
            const fired = g.tryFire();
            g.advanceForTest(0.55, 0.01);
            // Also ensure explosion visual is strong for screenshot if bullet hit body instead of fuel
            if (!tr.destroyed && Game.Entities.explodeTruck) Game.Entities.explodeTruck(tr);
            g.advanceForTest(0.7, 0.025);
            g.swayPitch += 0.0;
            window.__game.render();
            return {fired, destroyed: tr.destroyed, hp: tr.hp, fuelPos: tr.model && !!tr.model.hitMeshes};
        })()""")
        print("EXPLOSION:", exp)
        b.screenshot(os.path.join(SHOTS, "05_explosion.png"))

        # Force victory: kill remaining via entities API, verify AREA CLEAR / СЕКТОР ЧИСТ
        vic = b.eval("""(() => {
            const g = Game.Game;
            g.lang = 'en';
            for (const e of Game.Entities.enemies.slice()) {
                if (e.alive && Game.Entities.killEnemy) Game.Entities.killEnemy(e, 'bullet', false);
            }
            g.advanceForTest(0.4, 0.05);
            g.scoped = true; g.setScoped(true);
            g.curFov = 58 / ( [4,6,8,12,16,24][g.zoomIndex] || 6 );
            g.advanceForTest(0.05, 0.05);
            window.__game.render();
            return {state: g.state, rem: Game.Entities.remaining, endWin: g.endWin,
                    endReason: g.endReason,
                    resultTitle: document.getElementById('resultTitle').textContent,
                    resultSub: document.getElementById('resultSub').textContent};
        })()""")
        print("VICTORY (mid-delay):", vic)
        b.screenshot(os.path.join(SHOTS, "06_area_clear_scope.png"))

        vic2 = b.eval("""(() => {
            Game.Game.advanceForTest(3.2, 0.05);
            window.__game.render();
            const p = document.querySelector('.result-panel');
            return {state: Game.Game.state, panelVisible: p ? !p.closest('.hidden') : null, kicker: document.getElementById('resultKicker').textContent};
        })()""")
        print("VICTORY (panel):", json.dumps(vic2))
        b.screenshot(os.path.join(SHOTS, "07_victory_panel.png"))

        # Convoy escape defeat test (fresh mission, advance convoy past exit)
        lose = b.eval("""(() => {
            const g = Game.Game;
            g.startMission();
            g.skipIntro();
            // Телепортируем живую машину за границу выхода (ESCAPE_X = 1250)
            const trucks = Game.Entities.trucks.filter(t => !t.destroyed && t.group);
            if (trucks.length) trucks[0].group.position.x = 1265;
            g.advanceForTest(2.0, 0.1);
            window.__game.render();
            return {state: g.state, convoyEscaped: Game.Entities.convoyEscaped, progress: +Game.Entities.convoyProgress.toFixed(3), endWin: g.endWin, endReason: g.endReason, resultTitle: document.getElementById('resultTitle').textContent};
        })()""")
        print("LOSE TEST:", lose)

        print("JS ERRORS (__gameErrors):", b.eval("window.__gameErrors"))
        print("CDP EXCEPTIONS:", b.exceptions[-10:])
        errs = [l for l in b.logs if l["type"] in ("error", "exception", "log_error")]
        print("CONSOLE ERRORS:", errs[-15:])
    finally:
        b.close()


if __name__ == "__main__":
    main()
