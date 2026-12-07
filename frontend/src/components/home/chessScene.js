// Client-side Three.js 3D chess scene for the ScholarsMate homepage.
// Loads three.min.js lazily only when /home is visited, and cleans up all
// GPU/RAF/event resources on unmount.

const THREE_CDN = 'https://cdn.jsdelivr.net/npm/three@0.149.0/build/three.min.js';

const PALETTES = {
  amber: {
    bg: 0x0e1219, sq1: 0xdad3c2, sq2: 0x2f3847, frame: 0x1a202b,
    white: 0xf1f1ef, black: 0x232a38, king: 0xe0665f, accent: 0xe0665f,
    dust: 0xf3c9a0, key: 0xfff0dc, ground: 0x8a93a6,
  },
  // Clarity / Light — matches the project's Studio Porcelain (#ffffff / #e4e4e7 / #09090b)
  // with a slightly deeper cool-grey backdrop so white pieces and board contrast cleanly.
  clarity: {
    bg: 0xe4e4e7, sq1: 0xfafafa, sq2: 0x52525b, frame: 0x27272a,
    white: 0xffffff, black: 0x27272a, king: 0x09090b, accent: 0x09090b,
    dust: 0x52525b, key: 0xffffff, ground: 0x71717a,
  },
  original: {
    bg: 0x0b0b0c, sq1: 0xd6d6d6, sq2: 0x3a3a3b, frame: 0x19191a,
    white: 0xefefef, black: 0x2b2b2d, king: 0xefefef, accent: 0xefefef,
    dust: 0x9a9a9a, key: 0xffffff, ground: 0x8a93a6,
  },
};

let threePromise = null;
function loadThree() {
  if (typeof window === 'undefined') return Promise.reject(new Error('No window'));
  if (window.THREE) return Promise.resolve(window.THREE);
  if (threePromise) return threePromise;
  threePromise = new Promise((resolve, reject) => {
    const existing = document.querySelector('script[data-sm-three="1"]');
    if (existing) {
      existing.addEventListener('load', () => (window.THREE ? resolve(window.THREE) : reject(new Error('THREE missing'))));
      existing.addEventListener('error', reject);
      return;
    }
    const s = document.createElement('script');
    s.src = THREE_CDN;
    s.async = true;
    s.dataset.smThree = '1';
    s.onload = () => (window.THREE ? resolve(window.THREE) : reject(new Error('THREE missing')));
    s.onerror = () => reject(new Error('Failed to load Three.js'));
    document.head.appendChild(s);
  });
  return threePromise;
}

export function mountChessScene(canvas, { initialTheme = 'amber', introPending = true, onReady, onFail } = {}) {
  let disposed = false;
  let rafId = 0;
  let renderer = null;
  let controller = null;
  let pendingTheme = initialTheme;

  const noop = {
    ok: false,
    setTheme: () => {},
    setProgress: () => {},
    playIntro: () => {},
    endIntro: () => {},
    destroy: () => { disposed = true; },
  };

  loadThree()
    .then((T) => {
      if (disposed || !canvas) return;
      try {
        renderer = new T.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
      } catch {
        onFail?.();
        return;
      }
      if (!renderer.getContext()) {
        onFail?.();
        return;
      }

      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = T.PCFSoftShadowMap;
      renderer.shadowMap.autoUpdate = false;

      const scene = new T.Scene();
      const camera = new T.PerspectiveCamera(34, 1, 0.1, 90);

      let pal = PALETTES[initialTheme] || PALETTES.amber;
      const cBg = new T.Color();
      const cTmp = new T.Color();
      scene.fog = new T.Fog(pal.bg, 11, 26);

      const hemi = new T.HemisphereLight(0xffffff, pal.ground, 0.62);
      scene.add(hemi);
      const key = new T.DirectionalLight(pal.key, 0.92);
      key.position.set(-6, 11, 7);
      key.castShadow = true;
      key.shadow.mapSize.set(2048, 2048);
      const sc = key.shadow.camera;
      sc.left = -8; sc.right = 8; sc.top = 8; sc.bottom = -8; sc.near = 1; sc.far = 30;
      key.shadow.bias = -0.0006;
      scene.add(key);
      scene.add(key.target);

      const glow = new T.PointLight(pal.accent, 0, 7, 2);
      glow.position.set(-0.5, 0.9, -2.5);
      scene.add(glow);

      // Checkerboard floor
      const N = 40;
      const HALF = N / 2;
      const tileInfo = [];
      const tileGeo = new T.PlaneGeometry(1, 1);
      tileGeo.rotateX(-Math.PI / 2);
      const tileMat = new T.MeshStandardMaterial({ roughness: 0.82, metalness: 0 });
      const tiles = new T.InstancedMesh(tileGeo, tileMat, N * N);
      tiles.receiveShadow = true;
      {
        const m = new T.Matrix4();
        const q = new T.Quaternion();
        const p = new T.Vector3();
        const s = new T.Vector3();
        let k = 0;
        for (let i = 0; i < N; i++) {
          for (let j = 0; j < N; j++) {
            const cx = i - HALF + 0.5;
            const cz = j - HALF + 0.5;
            const inB = Math.abs(cx) < 4 && Math.abs(cz) < 4;
            p.set(cx, inB ? 0 : -0.14, cz);
            s.set(inB ? 1 : 0.955, 1, inB ? 1 : 0.955);
            m.compose(p, q, s);
            tiles.setMatrixAt(k, m);
            tileInfo.push({ b: inB, d: (i + j) % 2 });
            k++;
          }
        }
      }
      scene.add(tiles);

      const frameMat = new T.MeshStandardMaterial({ roughness: 0.7, metalness: 0.05 });
      const frameGeo = new T.BoxGeometry(8.5, 0.34, 8.5);
      const frameMesh = new T.Mesh(frameGeo, frameMat);
      frameMesh.position.y = -0.172;
      frameMesh.receiveShadow = true;
      scene.add(frameMesh);

      const hlMat = new T.MeshBasicMaterial({ color: pal.accent, transparent: true, opacity: 0, depthWrite: false });
      const hl = new T.Mesh(new T.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), hlMat);
      hl.position.set(-0.5, 0.006, -2.5);
      scene.add(hl);

      const ringMat = new T.MeshBasicMaterial({ color: pal.accent, transparent: true, opacity: 0, depthWrite: false });
      const ring = new T.Mesh(new T.RingGeometry(0.46, 0.5, 64).rotateX(-Math.PI / 2), ringMat);
      ring.position.set(-0.5, 0.012, -2.5);
      scene.add(ring);

      // Chess pieces
      const matW = new T.MeshStandardMaterial({ roughness: 0.36, metalness: 0.08 });
      const matB = new T.MeshStandardMaterial({ roughness: 0.34, metalness: 0.12 });
      const matK = new T.MeshStandardMaterial({ roughness: 0.34, metalness: 0.1 });
      const V = (a) => a.map((pt) => new T.Vector2(pt[0], pt[1]));
      const arc = (cx, cy, rx, ry, a0, a1, n) => {
        const o = [];
        for (let i = 0; i <= n; i++) {
          const a = a0 + ((a1 - a0) * i) / n;
          o.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
        }
        return o;
      };
      const BASE = [[0, 0], [0.38, 0], [0.4, 0.035], [0.4, 0.09], [0.31, 0.13], [0.22, 0.18]];
      const lathe = (tail, mat) => {
        const g = new T.LatheGeometry(V(BASE.concat(tail)), 40);
        const m = new T.Mesh(g, mat);
        m.castShadow = true;
        m.receiveShadow = true;
        return m;
      };
      const makeMesh = (g, mat, x, y, z) => {
        const m = new T.Mesh(g, mat);
        m.position.set(x, y, z);
        m.castShadow = true;
        m.receiveShadow = true;
        return m;
      };

      const BUILD = {
        pawn: (mat) => {
          const g = new T.Group();
          g.add(lathe([[0.15, 0.3], [0.12, 0.42], [0.14, 0.48], [0.23, 0.5], [0.23, 0.55]].concat(arc(0, 0.74, 0.18, 0.18, -0.9, Math.PI / 2, 14)), mat));
          return g;
        },
        rook: (mat) => {
          const g = new T.Group();
          g.add(lathe([[0.2, 0.3], [0.19, 0.7], [0.3, 0.78], [0.3, 0.92], [0.34, 0.96], [0.34, 1.04], [0, 1.04]], mat));
          for (let i = 0; i < 6; i++) {
            const a = (i / 6) * Math.PI * 2;
            const b = makeMesh(new T.BoxGeometry(0.13, 0.15, 0.1), mat, Math.cos(a) * 0.26, 1.1, Math.sin(a) * 0.26);
            b.rotation.y = -a + Math.PI / 2;
            g.add(b);
          }
          return g;
        },
        bishop: (mat) => {
          const g = new T.Group();
          g.add(lathe([[0.14, 0.4], [0.1, 0.8], [0.2, 0.86], [0.2, 0.9], [0.11, 0.94]].concat(arc(0, 1.2, 0.2, 0.31, -1.0, Math.PI / 2, 16)), mat));
          g.add(makeMesh(new T.SphereGeometry(0.06, 16, 12), mat, 0, 1.55, 0));
          return g;
        },
        queen: (mat) => {
          const g = new T.Group();
          g.add(lathe([[0.15, 0.4], [0.11, 0.85], [0.27, 0.93], [0.27, 0.99], [0.14, 1.03], [0.2, 1.15], [0.31, 1.38], [0.27, 1.41], [0.12, 1.38], [0, 1.4]], mat));
          g.add(makeMesh(new T.SphereGeometry(0.09, 20, 14), mat, 0, 1.47, 0));
          return g;
        },
        king: (mat) => {
          const g = new T.Group();
          g.add(lathe([[0.15, 0.4], [0.11, 0.9], [0.28, 0.98], [0.28, 1.04], [0.14, 1.09], [0.24, 1.22], [0.31, 1.45], [0.24, 1.5], [0, 1.5]], mat));
          g.add(makeMesh(new T.BoxGeometry(0.085, 0.38, 0.085), mat, 0, 1.69, 0));
          g.add(makeMesh(new T.BoxGeometry(0.26, 0.085, 0.085), mat, 0, 1.77, 0));
          return g;
        },
      };

      const SPEC = [
        { t: 'king', m: 'k', c: 3, r: 0, id: 'bk' },
        { t: 'bishop', m: 'b', c: 5, r: 0 },
        { t: 'pawn', m: 'b', c: 2, r: 1 },
        { t: 'pawn', m: 'b', c: 4, r: 1 },
        { t: 'rook', m: 'w', c: 3, r: 4 },
        { t: 'queen', m: 'w', c: 6, r: 4, id: 'wq', to: { c: 3, r: 1 } },
      ];

      const pieces = [];
      let wq = null;
      let bk = null;
      SPEC.forEach((s, i) => {
        const mat = s.m === 'w' ? matW : s.m === 'b' ? matB : matK;
        const body = BUILD[s.t](mat);
        const root = new T.Group();
        const wx = s.c - 3.5;
        const wz = s.r - 3.5;
        const P = { spec: s, root, body, x: wx, z: wz, at: 0.3 + i * 0.085 + (i === 5 ? 0.15 : 0) };
        if (s.id === 'bk') {
          const pv = new T.Group();
          pv.position.set(wx - 0.38, 0, wz);
          body.position.x = 0.38;
          pv.add(body);
          root.add(pv);
          P.pivot = pv;
          root.position.set(0, 0, 0);
          bk = P;
        } else {
          root.add(body);
          root.position.set(wx, 0, wz);
        }
        if (s.id === 'wq') {
          wq = P;
          P.tx = s.to.c - 3.5;
          P.tz = s.to.r - 3.5;
        }
        body.rotation.y = (i * 2.399) % 6.28;
        scene.add(root);
        pieces.push(P);
      });

      // Dust motes
      const DN = 110;
      const dpos = new Float32Array(DN * 3);
      const dseed = [];
      for (let i = 0; i < DN; i++) {
        dpos[i * 3] = (Math.random() - 0.5) * 22;
        dpos[i * 3 + 1] = Math.random() * 7;
        dpos[i * 3 + 2] = (Math.random() - 0.7) * 18;
        dseed.push(Math.random() * 6.28);
      }
      const dgeo = new T.BufferGeometry();
      dgeo.setAttribute('position', new T.BufferAttribute(dpos, 3));
      const dmat = new T.PointsMaterial({ size: 0.05, transparent: true, opacity: 0.45, depthWrite: false, color: pal.dust });
      const dust = new T.Points(dgeo, dmat);
      scene.add(dust);

      const EV = { qAt: 1.95, qDur: 0.95, kAt: 3.0, kDur: 0.55, END: 4.6 };
      let introT = 0;
      let introOn = false;
      let introClock = 0;
      let blend = 1;
      let blendFrom = 0;
      let blendClock = -1;
      let lastMix = -1;
      let prog = 0;
      let progS = 0;
      let ptrX = 0;
      let ptrS = 0;
      let shadowDirty = true;
      let vf = 1;

      const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
      const eOutC = (u) => 1 - Math.pow(1 - u, 3);
      const eIO = (u) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2);
      const eSm = (u) => u * u * u * (u * (6 * u - 15) + 10);
      const lerp = (a, b, u) => a + (b - a) * u;

      function paint(m) {
        lastMix = m;
        const mB = lerp(0.3, 0.64, m);
        const mF = lerp(0.84, 0.88, m);
        const mP = lerp(0.08, 0.38, m);
        const c1 = new T.Color(pal.sq1);
        const c2 = new T.Color(pal.sq2);
        for (let i = 0; i < tileInfo.length; i++) {
          const ti = tileInfo[i];
          cTmp.copy(ti.d ? c2 : c1).lerp(cBg, ti.b ? mB : mF);
          tiles.setColorAt(i, cTmp);
        }
        tiles.instanceColor.needsUpdate = true;
        frameMat.color.set(pal.frame).lerp(cBg, lerp(0, 0.5, m));
        matW.color.set(pal.white).lerp(cBg, mP);
        matB.color.set(pal.black).lerp(cBg, mP * 0.6);
        matK.color.set(pal.king).lerp(cBg, mP);
        hlMat.color.set(pal.accent);
        ringMat.color.set(pal.accent);
        glow.color.set(pal.accent);
        hemi.intensity = lerp(0.55, 0.5, m);
        key.intensity = lerp(0.8, 0.7, m);
      }

      function setTheme(name) {
        pal = PALETTES[name] || PALETTES.amber;
        cBg.set(pal.bg);
        scene.fog.color.copy(cBg);
        renderer.setClearColor(cBg, 1);
        canvas.style.backgroundColor = `#${cBg.getHexString()}`;
        key.color.set(pal.key);
        dmat.color.set(pal.dust);
        dmat.opacity = name === 'clarity' ? 0.5 : 0.42;
        hemi.groundColor.set(pal.ground);
        paint(clamp(blend, 0, 1));
        shadowDirty = true;
      }

      function applyIntro(t) {
        pieces.forEach((P) => {
          const u = clamp((t - P.at) / 1.0, 0, 1);
          P.root.visible = u > 0;
          const y = -2.1 * (1 - eOutC(u));
          P.root.position.y = y;
          if (P === wq) {
            const q = clamp((t - EV.qAt) / EV.qDur, 0, 1);
            const e = eIO(q);
            P.root.position.x = (P.tx - P.x) * e;
            P.root.position.z = (P.tz - P.z) * e;
            P.root.position.y = y + 0.32 * Math.sin(Math.PI * q);
          }
          if (P === bk) {
            const f = clamp((t - EV.kAt) / EV.kDur, 0, 1);
            let ang = (Math.PI / 2) * (f * f * f);
            if (f >= 1) {
              const s2 = clamp((t - EV.kAt - EV.kDur) / 0.3, 0, 1);
              ang -= 0.05 * Math.sin(Math.PI * s2);
            }
            P.pivot.rotation.z = ang;
          }
        });
        const lt = t - (EV.qAt + EV.qDur);
        if (lt > 0) {
          const pulse = lt < 1.6 ? 0.5 + 0.5 * Math.cos(lt * 7.5) : 1;
          hlMat.opacity = lerp(0.5, 0.2, clamp(lt / 1.6, 0, 1)) * (lt < 1.6 ? 0.65 + 0.35 * pulse : 1) * (1 - 0.5 * clamp(blend, 0, 1));
          const rr = clamp(lt / 1.3, 0, 1);
          ring.scale.setScalar(1 + rr * 3.4);
          ringMat.opacity = 0.8 * (1 - rr);
          glow.intensity = lerp(1.6, 0.7, clamp(lt / 2, 0, 1)) * (1 - 0.4 * clamp(blend, 0, 1));
        } else {
          hlMat.opacity = 0;
          ringMat.opacity = 0;
          glow.intensity = 0;
        }
      }

      const camPos = new T.Vector3();
      const camTgt = new T.Vector3();
      const aPos = new T.Vector3();
      const aTgt = new T.Vector3();
      const bPos = new T.Vector3();
      const bTgt = new T.Vector3();

      function poseIntro(t) {
        const u = eOutC(clamp(t / 5.2, 0, 1));
        aPos.set(0, lerp(5.0, 4.1, u), lerp(15.5, 12.4, u) * vf);
        aTgt.set(0, lerp(2.0, 1.55, u), -1.2);
      }
      function poseBg(t) {
        const ang = progS * 0.2 + Math.sin(t * 0.07) * 0.05 + ptrS * 0.05;
        const R = 10.2 * vf;
        bPos.set(Math.sin(ang) * R, 3.5 + Math.sin(progS * 1.1) * 0.4 + Math.sin(t * 0.11) * 0.08, -0.6 + Math.cos(ang) * R);
        bTgt.set(Math.cos(progS * 0.9) * 1.2, 0.5, -1.6);
      }

      let last = performance.now();
      let clock = 0;

      function resize() {
        const W = window.innerWidth;
        const H = window.innerHeight;
        renderer.setSize(W, H, false);
        const asp = W / H;
        camera.aspect = asp;
        camera.fov = asp < 1 ? 52 : 34;
        vf = asp >= 1.55 ? 1 : Math.min(1.9, (1.55 / asp) * 0.95 + (asp < 1 ? 0.1 : 0));
        camera.updateProjectionMatrix();
      }

      function frame(now) {
        if (disposed) return;
        rafId = requestAnimationFrame(frame);
        const dt = Math.min(0.1, (now - last) / 1000);
        last = now;
        clock += dt;
        progS += (prog - progS) * (1 - Math.exp(-dt * 2.4));
        ptrS += (ptrX - ptrS) * (1 - Math.exp(-dt * 2.0));

        if (introOn) {
          introT = (now - introClock) / 1000;
          applyIntro(Math.min(introT, EV.END));
          shadowDirty = true;
          if (introT > EV.END + 0.2) introOn = false;
        }
        if (blendClock >= 0) {
          const bu = clamp((now - blendClock) / 2800, 0, 1);
          blend = lerp(blendFrom, 1, eSm(bu));
          if (bu >= 1) blendClock = -1;
        }
        if (Math.abs(blend - lastMix) > 0.004) paint(blend);

        poseIntro(Math.min(introOn ? introT : EV.END + 2, 99));
        poseBg(clock);
        const e = eSm(clamp(blend, 0, 1));
        camPos.lerpVectors(aPos, bPos, e);
        camTgt.lerpVectors(aTgt, bTgt, e);
        camPos.x += ptrS * 0.35 * (1 - e * 0.4);
        camera.position.copy(camPos);
        camera.lookAt(camTgt);

        for (let i = 0; i < DN; i++) {
          dpos[i * 3 + 1] += dt * 0.12;
          dpos[i * 3] += Math.sin(clock * 0.3 + dseed[i]) * dt * 0.05;
          if (dpos[i * 3 + 1] > 7) dpos[i * 3 + 1] = 0;
        }
        dgeo.attributes.position.needsUpdate = true;
        if (shadowDirty) {
          renderer.shadowMap.needsUpdate = true;
          shadowDirty = false;
        }
        renderer.render(scene, camera);
      }

      const onPointerMove = (e) => {
        ptrX = (e.clientX / window.innerWidth - 0.5) * 2;
      };
      window.addEventListener('resize', resize);
      window.addEventListener('pointermove', onPointerMove, { passive: true });

      resize();
      setTheme(pendingTheme);
      if (!introPending) {
        introOn = false;
        introT = EV.END + 1;
        blend = 1;
        blendClock = -1;
        applyIntro(EV.END + 1);
        paint(1);
        shadowDirty = true;
        canvas.classList.add('on');
      } else {
        applyIntro(0);
      }
      rafId = requestAnimationFrame(frame);

      controller = {
        ok: true,
        setTheme,
        setProgress: (p) => { prog = p; },
        playIntro: () => {
          introOn = true;
          introClock = performance.now();
          introT = 0;
          blend = 0;
          blendClock = -1;
          lastMix = -1;
          applyIntro(0);
          canvas.classList.remove('on');
          void canvas.offsetWidth;
          canvas.classList.add('on');
        },
        endIntro: () => {
          if (!introOn && blend >= 1) {
            canvas.classList.add('on');
            return;
          }
          blendFrom = blend;
          blendClock = performance.now();
          canvas.classList.add('on');
        },
        destroy: () => {
          disposed = true;
          if (rafId) cancelAnimationFrame(rafId);
          window.removeEventListener('resize', resize);
          window.removeEventListener('pointermove', onPointerMove);
          scene.traverse((obj) => {
            if (obj.geometry) obj.geometry.dispose();
            if (obj.material) {
              if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
              else obj.material.dispose();
            }
          });
          renderer?.dispose();
        },
      };

      onReady?.(controller);
    })
    .catch(() => {
      if (!disposed) onFail?.();
    });

  return {
    setTheme: (t) => {
      pendingTheme = t;
      controller?.setTheme(t);
    },
    setProgress: (p) => controller?.setProgress(p),
    playIntro: () => controller?.playIntro(),
    endIntro: () => controller?.endIntro(),
    destroy: () => {
      disposed = true;
      controller?.destroy();
      noop.destroy();
    },
  };
}
