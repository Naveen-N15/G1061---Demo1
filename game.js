(() => {
  "use strict";

  // ── Storage Keys ──────────────────────────────────────────────────────────
  const STORAGE_KEY_BEST = "cobalt_rheostat_best_v1";
  const STORAGE_KEY_SECTOR = "cobalt_rheostat_best_sector_v1";
  const STORAGE_KEY_MUTE = "cobalt_rheostat_mute_v1";

  // ── Utilities ─────────────────────────────────────────────────────────────
  const clamp = (v, min, max) => (v < min ? min : v > max ? max : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const smoothstep = (edge0, edge1, x) => {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  };
  const fmt2 = (n) => n.toFixed(2);
  const fmt1 = (n) => n.toFixed(1);
  const pad2 = (n) => String(n).padStart(2, "0");

  // ── Game Dimensions, Scaling & Timing Configuration ──────────────────────
  const GAME_CONFIG = Object.freeze({
    BASE_WIDTH: 1280,
    BASE_HEIGHT: 720,
    MIN_WIDTH: 320,
    MIN_HEIGHT: 360,
    MAX_DPR: 2,
    FIXED_DT: 1 / 60,
    MAX_FRAME_DT: 0.05,
    PARALLAX_OVERSCAN: 48,
    CHASSIS_MAX_WIDTH: 1060,
  });

  // Deterministic PRNG so cavern rock strata stay consistent across resizes
  function createRng(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  // ── Deep Underground Cobalt Mine Background System ────────────────────────
  class MineBackground {
    constructor() {
      this.width = GAME_CONFIG.BASE_WIDTH;
      this.height = GAME_CONFIG.BASE_HEIGHT;
      this.dpr = 1;
      this.overscan = GAME_CONFIG.PARALLAX_OVERSCAN;

      this.farCanvas = null;
      this.midCanvas = null;
      this.cacheKey = "";

      this.time = 0;
      this.conveyorPhase = 0;
      this.parallaxX = 0;
      this.parallaxY = 0;
      this.targetParallaxX = 0;
      this.targetParallaxY = 0;

      this.crystals = [];
      this.lamps = [];
      this.dust = [];
      this.drips = [];
      this.ripples = [];
      this.mistBands = [];
      this.oreObjects = [];
      this.tremor = { timer: 4.5, active: 0, dir: 1, strength: 0 };
      this.moodMix = { cyan: 0, core: 0, danger: 0, damp: 0 };

      this._seedDynamicProps();
    }

    _seedDynamicProps() {
      const rng = createRng(106142);

      // Ambient rock dust motes & luminescent cobalt spores (normalized coords)
      this.dust = [];
      for (let i = 0; i < 64; i++) {
        const isSpore = i % 3 === 0;
        this.dust.push({
          x: rng(),
          y: rng(),
          r: isSpore ? 1.6 + rng() * 2.1 : 0.9 + rng() * 1.5,
          vx: (rng() - 0.5) * (isSpore ? 0.008 : 0.014),
          vy: isSpore ? -(0.007 + rng() * 0.014) : 0.004 + rng() * 0.009,
          phase: rng() * Math.PI * 2,
          alpha: isSpore ? 0.35 + rng() * 0.45 : 0.14 + rng() * 0.24,
          isSpore,
        });
      }

      // Falling mineral water droplets
      this.drips = [];
      for (let i = 0; i < 5; i++) {
        this.drips.push({
          x: 0.08 + rng() * 0.84,
          y: rng() * 0.9,
          vy: 0.28 + rng() * 0.18,
          delay: rng() * 2.6,
          active: false,
        });
      }

      // Soft drifting mist ribbons near cavern floor
      this.mistBands = [];
      for (let i = 0; i < 4; i++) {
        this.mistBands.push({
          x: rng(),
          y: 0.72 + i * 0.068,
          w: 0.45 + rng() * 0.35,
          h: 0.09 + rng() * 0.06,
          speed: (i % 2 === 0 ? 1 : -1) * (0.008 + rng() * 0.009),
          alpha: 0.05 + rng() * 0.045,
        });
      }

      // Overhead hanging brass cage lamps (positions set relative to support beams)
      this.lamps = [
        { nx: 0.115, ny: 0.02, chainLen: 0.115, phase: 0.4, speed: 0.92, amp: 0.048 },
        { nx: 0.885, ny: 0.02, chainLen: 0.13, phase: 2.1, speed: 0.84, amp: 0.042 },
      ];

      // Stateful moving cobalt ore objects riding on left (0) & right (1) conveyors
      // and launching into angled bumper walls for physical rebounds
      this.reset();
    }

    reset() {
      const rng = createRng(106142);
      this.conveyorPhase = 0;
      this.tremor = { timer: 4.5, active: 0, dir: 1, strength: 0 };
      this.oreObjects = [];
      for (let trackIdx = 0; trackIdx < 2; trackIdx++) {
        for (let k = 0; k < 3; k++) {
          this.oreObjects.push({
            trackIdx,
            mode: "belt", // "belt" | "free"
            progress: (k / 3 + rng() * 0.12) % 1,
            velocity: 0.18,
            acceleration: 0,
            x: 0,
            y: 0,
            vx: 0,
            vy: 0,
            radius: 6,
            size: 0.85 + rng() * 0.4,
            bobPhase: rng() * Math.PI * 2,
          });
        }
      }
    }

    setPointerParallax(nx, ny) {
      this.targetParallaxX = clamp(nx, -1, 1);
      this.targetParallaxY = clamp(ny, -1, 1);
    }

    resize(width, height, dpr) {
      this.width = Math.max(GAME_CONFIG.MIN_WIDTH, width);
      this.height = Math.max(GAME_CONFIG.MIN_HEIGHT, height);
      this.dpr = clamp(dpr || 1, 1, GAME_CONFIG.MAX_DPR);
      const nextKey = `${Math.round(this.width)}x${Math.round(this.height)}@${this.dpr}`;
      if (nextKey !== this.cacheKey) {
        this.cacheKey = nextKey;
        this._rebuildLayers();
      }
    }

    _rebuildLayers() {
      const ov = this.overscan;
      const cw = Math.round(this.width + ov * 2);
      const ch = Math.round(this.height + ov * 2);
      const rng = createRng(90421);

      // ── Layer 1: Far Stalactites, Pillars & Cavern Arch ───────────────────
      const far = document.createElement("canvas");
      far.width = Math.round(cw * this.dpr);
      far.height = Math.round(ch * this.dpr);
      const fctx = far.getContext("2d");
      fctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

      // Deep subterranean rock pillars receding into mist
      fctx.fillStyle = "#061124";
      const pillarCount = 4;
      for (let i = 0; i < pillarCount; i++) {
        const px = cw * (0.14 + i * 0.24 + (rng() - 0.5) * 0.04);
        const pw = 36 + rng() * 54;
        fctx.beginPath();
        fctx.moveTo(px - pw * 0.65, 0);
        fctx.lineTo(px + pw * 0.68, 0);
        fctx.lineTo(px + pw * 0.36, ch * 0.38);
        fctx.lineTo(px + pw * 0.52, ch * 0.72);
        fctx.lineTo(px + pw * 0.9, ch);
        fctx.lineTo(px - pw * 0.85, ch);
        fctx.lineTo(px - pw * 0.45, ch * 0.68);
        fctx.lineTo(px - pw * 0.34, ch * 0.34);
        fctx.closePath();
        fctx.fill();
      }

      // Far ceiling arch & stalactites
      fctx.fillStyle = "#040b18";
      fctx.beginPath();
      fctx.moveTo(0, 0);
      fctx.lineTo(cw, 0);
      const topSteps = 34;
      for (let i = topSteps; i >= 0; i--) {
        const t = i / topSteps;
        const x = t * cw;
        const archDip = Math.pow(Math.abs(t - 0.5) * 2, 2.2) * ch * 0.14;
        const jag = (i % 3 === 0 ? 22 + rng() * 36 : rng() * 14);
        fctx.lineTo(x, ch * 0.055 + archDip + jag);
      }
      fctx.closePath();
      fctx.fill();

      // Far floor strata horizon
      fctx.fillStyle = "#050d1c";
      fctx.beginPath();
      fctx.moveTo(0, ch);
      const floorSteps = 22;
      for (let i = 0; i <= floorSteps; i++) {
        const t = i / floorSteps;
        const x = t * cw;
        const edgeLift = Math.pow(Math.abs(t - 0.5) * 2, 2.0) * ch * 0.07;
        fctx.lineTo(x, ch * 0.85 - edgeLift + (rng() - 0.5) * 16);
      }
      fctx.lineTo(cw, ch);
      fctx.closePath();
      fctx.fill();

      this.farCanvas = far;

      // ── Layer 2: Mid Basalt Cavern Walls & Mineral Vein Facets ────────────
      const mid = document.createElement("canvas");
      mid.width = Math.round(cw * this.dpr);
      mid.height = Math.round(ch * this.dpr);
      const mctx = mid.getContext("2d");
      mctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

      // Left terraced rock wall
      const leftPts = this._drawRockWall(mctx, cw, ch, "left", rng);
      // Right terraced rock wall
      const rightPts = this._drawRockWall(mctx, cw, ch, "right", rng);

      // Etched subterranean cobalt mineral veins along rock walls
      this._drawVeins(mctx, leftPts, 1, rng);
      this._drawVeins(mctx, rightPts, -1, rng);

      // Seed glowing crystal clusters anchored cleanly to wall edges
      this.crystals = [];
      const addCluster = (pt, side) => {
        const count = 3 + Math.floor(rng() * 3);
        const shards = [];
        for (let s = 0; s < count; s++) {
          const baseAngle = side === 1 ? -0.35 + rng() * 1.1 : Math.PI - 0.75 + rng() * 1.1;
          shards.push({
            angle: baseAngle,
            len: 20 + rng() * 34,
            w: 7 + rng() * 8,
            tint: rng(),
          });
        }
        this.crystals.push({
          x: pt.x - ov,
          y: pt.y - ov,
          side,
          phase: rng() * Math.PI * 2,
          shards,
        });
      };

      const leftAnchors = [0.22, 0.42, 0.63, 0.81];
      leftAnchors.forEach((f) => {
        const idx = clamp(Math.floor(f * (leftPts.length - 1)), 1, leftPts.length - 2);
        addCluster(leftPts[idx], 1);
      });
      const rightAnchors = [0.26, 0.47, 0.67, 0.84];
      rightAnchors.forEach((f) => {
        const idx = clamp(Math.floor(f * (rightPts.length - 1)), 1, rightPts.length - 2);
        addCluster(rightPts[idx], -1);
      });

      this.midCanvas = mid;
    }

    _drawRockWall(g, cw, ch, side, rng) {
      const isLeft = side === "left";
      const edgeW = clamp(cw * 0.145, 76, 210);
      const pts = [];
      const steps = 16;

      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const y = t * ch;
        const curve = Math.sin(t * Math.PI) * -0.22 + 0.85;
        const ledge = (i % 2 === 0 ? 0.16 : -0.1) + (rng() - 0.5) * 0.22;
        const depth = edgeW * (curve + ledge);
        pts.push({ x: isLeft ? depth : cw - depth, y });
      }

      const grad = g.createLinearGradient(isLeft ? 0 : cw, 0, isLeft ? edgeW * 1.15 : cw - edgeW * 1.15, 0);
      grad.addColorStop(0, "#050b16");
      grad.addColorStop(0.58, "#0c1930");
      grad.addColorStop(1, "#142748");

      g.save();
      g.beginPath();
      g.moveTo(isLeft ? 0 : cw, 0);
      for (const p of pts) g.lineTo(p.x, p.y);
      g.lineTo(isLeft ? 0 : cw, ch);
      g.closePath();
      g.fillStyle = grad;
      g.fill();

      // Faceted rock bevel highlights
      g.clip();
      for (let i = 0; i < pts.length - 1; i++) {
        const p1 = pts[i];
        const p2 = pts[i + 1];
        g.beginPath();
        g.moveTo(isLeft ? 0 : cw, p1.y);
        g.lineTo(p1.x, p1.y);
        g.lineTo(p2.x, p2.y);
        g.lineTo(isLeft ? 0 : cw, p2.y + 18);
        g.closePath();
        g.fillStyle = i % 2 === 0 ? "rgba(96, 165, 250, 0.045)" : "rgba(2, 6, 14, 0.28)";
        g.fill();
      }
      g.restore();

      // Rim edge highlight catching cavern light
      g.beginPath();
      pts.forEach((p, idx) => (idx === 0 ? g.moveTo(p.x, p.y) : g.lineTo(p.x, p.y)));
      g.strokeStyle = "rgba(96, 165, 250, 0.2)";
      g.lineWidth = 2;
      g.stroke();

      return pts;
    }

    _drawVeins(g, pts, dir, rng) {
      g.save();
      g.lineCap = "round";
      for (let i = 2; i < pts.length - 2; i += 2) {
        const start = pts[i];
        let x = start.x - dir * 8;
        let y = start.y;
        g.beginPath();
        g.moveTo(x, y);
        const segs = 3 + Math.floor(rng() * 3);
        for (let s = 0; s < segs; s++) {
          x -= dir * (16 + rng() * 24);
          y += (rng() - 0.35) * 28;
          g.lineTo(x, y);
        }
        g.strokeStyle = "rgba(56, 189, 248, 0.26)";
        g.lineWidth = 2.2;
        g.shadowColor = "#3b82f6";
        g.shadowBlur = 10;
        g.stroke();
      }
      // Advanced sectors (2+) render additional mid-cavern angled deflector bumpers
      if (state.sectorNum >= 2 && w >= 560) {
        const ms = clamp(Math.min(w, h) * 0.065, 28, 52);
        const dx = ox * 0.35;
        const dy = oy * 0.35;
        const midBumpers = [
          [
            { x: dx, y: h * 0.5 - ms + dy },
            { x: dx, y: h * 0.5 + ms + dy },
            { x: ms + dx, y: h * 0.5 + dy },
          ],
          [
            { x: w + dx, y: h * 0.5 - ms + dy },
            { x: w + dx, y: h * 0.5 + ms + dy },
            { x: w - ms + dx, y: h * 0.5 + dy },
          ],
        ];
        for (const tri of midBumpers) {
          g.beginPath();
          g.moveTo(tri[0].x, tri[0].y);
          g.lineTo(tri[1].x, tri[1].y);
          g.lineTo(tri[2].x, tri[2].y);
          g.closePath();
          g.fillStyle = "#0b162c";
          g.fill();
          g.beginPath();
          g.moveTo(tri[0].x, tri[0].y);
          g.lineTo(tri[2].x, tri[2].y);
          g.strokeStyle = "rgba(56, 189, 248, 0.45)";
          g.lineWidth = 2.2;
          g.stroke();
        }
      }
      g.restore();
    }

    _getConveyorTracks(w, h, ox, oy) {
      const beltW = clamp(w * 0.145, 78, 178);
      const tracks = [
        { x: -10 + ox * 0.55, y: h * 0.68 - 10 + oy * 0.5, w: beltW, h: 10, dir: 1 },
        { x: w - beltW + 10 + ox * 0.55, y: h * 0.66 - 10 + oy * 0.5, w: beltW, h: 10, dir: -1 },
      ];
      // Advanced multi-node sectors (2+) add an upper cross-feed conveyor track
      if (state.sectorNum >= 2 && w >= 560) {
        tracks.push({ x: -10 + ox * 0.55, y: h * 0.34 - 10 + oy * 0.5, w: beltW * 0.9, h: 10, dir: 1 });
      }
      return tracks;
    }

    _getBumperSegments(w, h, ox, oy) {
      const s = clamp(Math.min(w, h) * 0.085, 36, 68);
      const dx = ox * 0.35;
      const dy = oy * 0.35;
      const invSqrt2 = Math.SQRT1_2;
      const bumpers = [
        // Top-left 45-deg bumper (inward normal points down-right)
        { x1: s + dx, y1: dy, x2: dx, y2: s + dy, nx: invSqrt2, ny: invSqrt2 },
        // Top-right 45-deg bumper (inward normal points down-left)
        { x1: w - s + dx, y1: dy, x2: w + dx, y2: s + dy, nx: -invSqrt2, ny: invSqrt2 },
        // Bottom-left 45-deg bumper (inward normal points up-right)
        { x1: s + dx, y1: h + dy, x2: dx, y2: h - s + dy, nx: invSqrt2, ny: -invSqrt2 },
        // Bottom-right 45-deg bumper (inward normal points up-left)
        { x1: w - s + dx, y1: h + dy, x2: w + dx, y2: h - s + dy, nx: -invSqrt2, ny: -invSqrt2 },
      ];

      // Advanced sectors (2+) add mid-cavern angled deflector bumpers
      if (state.sectorNum >= 2 && w >= 560) {
        const ms = clamp(Math.min(w, h) * 0.065, 28, 52);
        bumpers.push(
          { x1: dx, y1: h * 0.5 - ms + dy, x2: ms + dx, y2: h * 0.5 + dy, nx: invSqrt2, ny: -invSqrt2 },
          { x1: w + dx, y1: h * 0.5 - ms + dy, x2: w - ms + dx, y2: h * 0.5 + dy, nx: -invSqrt2, ny: -invSqrt2 }
        );
      }
      return bumpers;
    }

    _collideOreWithBumpers(ore, bumpers) {
      const restitution = 0.84;
      for (const b of bumpers) {
        const segDx = b.x2 - b.x1;
        const segDy = b.y2 - b.y1;
        const segLenSq = segDx * segDx + segDy * segDy;
        if (segLenSq < 1) continue;

        const t = clamp(((ore.x - b.x1) * segDx + (ore.y - b.y1) * segDy) / segLenSq, 0, 1);
        const closestX = b.x1 + t * segDx;
        const closestY = b.y1 + t * segDy;
        const distX = ore.x - closestX;
        const distY = ore.y - closestY;
        const dist = Math.hypot(distX, distY);

        if (dist < ore.radius) {
          // Push out of penetration along bumper inward normal
          const overlap = ore.radius - dist;
          ore.x += b.nx * overlap;
          ore.y += b.ny * overlap;

          // Physical vector reflection: v' = v - 2(v·n)n (no direct steering)
          const vn = ore.vx * b.nx + ore.vy * b.ny;
          if (vn < 0) {
            ore.vx = (ore.vx - 2 * vn * b.nx) * restitution;
            ore.vy = (ore.vy - 2 * vn * b.ny) * restitution;
            if (state.phase === "playing") {
              audio.playBumperRebound(clamp(Math.abs(vn) / 240, 0, 1));
            }
            if (state.particles.length < 140) {
              for (let s = 0; s < 3; s++) {
                state.particles.push({
                  x: ore.x,
                  y: ore.y,
                  vx: b.nx * (40 + Math.random() * 70) + (Math.random() - 0.5) * 60,
                  vy: b.ny * (40 + Math.random() * 70) + (Math.random() - 0.5) * 60,
                  life: 0.22 + Math.random() * 0.16,
                  maxLife: 0.38,
                  r: 1.6 + Math.random() * 1.4,
                  color: "#67e8f9",
                });
              }
            }
          }
        }
      }
    }

    _collideOreWithConveyors(ore, tracks) {
      const restitution = 0.45;
      for (const t of tracks) {
        const closestX = clamp(ore.x, t.x, t.x + t.w);
        const closestY = clamp(ore.y, t.y, t.y + t.h);
        const dx = ore.x - closestX;
        const dy = ore.y - closestY;
        const distSq = dx * dx + dy * dy;

        if (distSq < ore.radius * ore.radius) {
          const dist = Math.sqrt(distSq);
          let nx = 0;
          let ny = -1;
          let overlap = ore.radius;

          if (dist > 0.0001) {
            nx = dx / dist;
            ny = dy / dist;
            overlap = ore.radius - dist;
          } else {
            // Center inside AABB: push out along shallowest axis
            const toTop = Math.abs(ore.y - t.y);
            const toBot = Math.abs(t.y + t.h - ore.y);
            const toLeft = Math.abs(ore.x - t.x);
            const toRight = Math.abs(t.x + t.w - ore.x);
            const minAxis = Math.min(toTop, toBot, toLeft, toRight);
            if (minAxis === toTop) {
              nx = 0;
              ny = -1;
              overlap = ore.radius + toTop;
            } else if (minAxis === toBot) {
              nx = 0;
              ny = 1;
              overlap = ore.radius + toBot;
            } else if (minAxis === toLeft) {
              nx = -1;
              ny = 0;
              overlap = ore.radius + toLeft;
            } else {
              nx = 1;
              ny = 0;
              overlap = ore.radius + toRight;
            }
          }

          ore.x += nx * overlap;
          ore.y += ny * overlap;

          const vn = ore.vx * nx + ore.vy * ny;
          if (vn < 0) {
            ore.vx = (ore.vx - (1 + restitution) * vn * nx);
            ore.vy = (ore.vy - (1 + restitution) * vn * ny);
          }
        }
      }
    }

    _resolveOreOverlaps() {
      const restitution = 0.78;
      const n = this.oreObjects.length;
      for (let i = 0; i < n; i++) {
        const a = this.oreObjects[i];
        if (a.mode !== "free") continue;
        for (let j = i + 1; j < n; j++) {
          const b = this.oreObjects[j];
          if (b.mode !== "free") continue;

          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const minDist = a.radius + b.radius;
          const distSq = dx * dx + dy * dy;

          if (distSq < minDist * minDist) {
            const dist = Math.max(0.0001, Math.sqrt(distSq));
            const nx = dx / dist;
            const ny = dy / dist;
            const overlap = (minDist - dist) * 0.5;

            a.x -= nx * overlap;
            a.y -= ny * overlap;
            b.x += nx * overlap;
            b.y += ny * overlap;

            const rvx = b.vx - a.vx;
            const rvy = b.vy - a.vy;
            const velAlongNormal = rvx * nx + rvy * ny;
            if (velAlongNormal < 0) {
              const impulse = (-(1 + restitution) * velAlongNormal) * 0.5;
              a.vx -= impulse * nx;
              a.vy -= impulse * ny;
              b.vx += impulse * nx;
              b.vy += impulse * ny;
            }
          }
        }
      }
    }

    update(dt, env) {
      this.time += dt;
      const cSpeed = env.conveyorSpeed ?? 1;
      this.conveyorPhase += dt * cSpeed;

      const w = this.width;
      const h = this.height;
      const tracks = this._getConveyorTracks(w, h, -this.parallaxX * 22, -this.parallaxY * 8);
      const bumpers = this._getBumperSegments(w, h, -this.parallaxX * 24, -this.parallaxY * 9);

      // Update magnetic ore tremors (dampened by Shunt Damp)
      const dampFactor = env.dampActive ? 0.2 : 1.0;
      if (this.tremor.active > 0) {
        this.tremor.active = Math.max(0, this.tremor.active - dt);
        this.tremor.strength = Math.sin((this.tremor.active / 2.2) * Math.PI) * dampFactor;
      } else {
        this.tremor.strength = 0;
        this.tremor.timer -= dt;
        if (this.tremor.timer <= 0) {
          this.tremor.active = 2.2;
          this.tremor.dir = Math.random() > 0.5 ? 1 : -1;
          this.tremor.timer = 5.5 + Math.random() * 3.5;
        }
      }

      // Sub-stepped physics to prevent tunneling, overlapping & unexpected teleportation
      const baseOreSpeed = 0.22;
      const gravity = 190;
      const subSteps = 3;
      const subDt = dt / subSteps;

      for (let step = 0; step < subSteps; step++) {
        for (const ore of this.oreObjects) {
          const t = tracks[ore.trackIdx];
          if (ore.mode === "belt") {
            const targetVel = baseOreSpeed * cSpeed;
            const accelRate = 3.2;
            ore.acceleration = (targetVel - ore.velocity) * accelRate;
            ore.velocity = Math.max(0, ore.velocity + ore.acceleration * subDt);
            // Magnetic tremor nudges belt ore slightly
            const beltJitter = this.tremor.strength * this.tremor.dir * 0.04 * subDt;
            ore.progress = Math.max(0, ore.progress + ore.velocity * subDt + beltJitter);

            if (ore.progress >= 1 && t) {
              ore.mode = "free";
              ore.x = t.dir === 1 ? t.x + t.w - 14 : t.x + 10;
              ore.y = t.y - ore.radius - 1;
              ore.vx = t.dir * (ore.velocity * t.w * 1.15);
              ore.vy = -38 - cSpeed * 18;
              if (state.phase === "playing") audio.playOreLaunch();
            }
          } else {
            // Magnetic ore tremor deflects free-moving ore laterally
            ore.vx += this.tremor.dir * this.tremor.strength * 145 * subDt;
            ore.vy += gravity * subDt;
            ore.x += ore.vx * subDt;
            ore.y += ore.vy * subDt;
            this._collideOreWithBumpers(ore, bumpers);
            this._collideOreWithConveyors(ore, tracks);

            if (ore.y > h + 26 || ore.x < -40 || ore.x > w + 40) {
              // Respawn only when start of belt is clear to prevent overlapping
              const startBlocked = this.oreObjects.some(
                (other) => other !== ore && other.trackIdx === ore.trackIdx && other.mode === "belt" && other.progress < 0.16
              );
              if (!startBlocked) {
                ore.mode = "belt";
                ore.progress = 0;
              }
            }
          }
        }
        this._resolveOreOverlaps();
      }

      // Smooth damped pointer parallax
      const pSmooth = 1 - Math.exp(-5.5 * dt);
      this.parallaxX = lerp(this.parallaxX, this.targetParallaxX, pSmooth);
      this.parallaxY = lerp(this.parallaxY, this.targetParallaxY, pSmooth);

      // Smoothly blend cavern lighting mood with circuit state
      const mSmooth = 1 - Math.exp(-4.0 * dt);
      this.moodMix.cyan = lerp(this.moodMix.cyan, env.allSweet ? 1 : 0, mSmooth);
      this.moodMix.core = lerp(this.moodMix.core, env.allCore ? 1 : 0, mSmooth);
      this.moodMix.danger = lerp(this.moodMix.danger, env.anyOverload ? 1 : env.heat * 0.65, mSmooth);
      this.moodMix.damp = lerp(this.moodMix.damp, env.dampActive ? 1 : 0, mSmooth);

      // Update floating dust & cobalt spores
      const tremor = env.anyOverload ? 2.2 : 1;
      for (const d of this.dust) {
        d.x += (d.vx + Math.sin(this.time * 0.7 + d.phase) * 0.004) * dt * tremor;
        d.y += d.vy * dt * tremor;
        if (d.y < -0.03) {
          d.y = 1.03;
          d.x = Math.random();
        } else if (d.y > 1.03) {
          d.y = -0.03;
          d.x = Math.random();
        }
        if (d.x < -0.03) d.x = 1.03;
        if (d.x > 1.03) d.x = -0.03;
      }

      // Update mist bands
      for (const b of this.mistBands) {
        b.x += b.speed * dt;
        if (b.x > 1.35) b.x = -b.w - 0.1;
        if (b.x < -b.w - 0.25) b.x = 1.2;
      }

      // Update mineral water drips & ripples
      for (const dr of this.drips) {
        if (!dr.active) {
          dr.delay -= dt;
          if (dr.delay <= 0) {
            dr.active = true;
            dr.y = 0.05;
            dr.x = 0.07 + Math.random() * 0.86;
          }
        } else {
          dr.y += dr.vy * dt;
          if (dr.y >= 0.945) {
            dr.active = false;
            dr.delay = 1.8 + Math.random() * 3.8;
            this.ripples.push({ x: dr.x, y: 0.955, r: 2, maxR: 26 + Math.random() * 18, life: 0.9, maxLife: 0.9 });
          }
        }
      }

      for (let i = this.ripples.length - 1; i >= 0; i--) {
        const rp = this.ripples[i];
        rp.life -= dt;
        if (rp.life <= 0) {
          this.ripples.splice(i, 1);
          continue;
        }
        rp.r = lerp(2, rp.maxR, 1 - rp.life / rp.maxLife);
      }
    }

    render(g) {
      const w = this.width;
      const h = this.height;
      const ov = this.overscan;
      const px = this.parallaxX;
      const py = this.parallaxY;

      // 0. Abyssal Cobalt Cavern Sky/Depth Gradient
      const bg = g.createLinearGradient(0, 0, 0, h);
      bg.addColorStop(0, "#02060f");
      bg.addColorStop(0.32, "#061226");
      bg.addColorStop(0.68, "#0a1c38");
      bg.addColorStop(1, "#040a16");
      g.fillStyle = bg;
      g.fillRect(0, 0, w, h);

      // Distant overhead mine-shaft aperture glow
      const shaftGlow = g.createRadialGradient(w * 0.5, -h * 0.06, 20, w * 0.5, h * 0.14, Math.max(w, h) * 0.62);
      const glowR = Math.round(lerp(56, 244, this.moodMix.danger * 0.55));
      const glowG = Math.round(lerp(130, 80, this.moodMix.danger * 0.55) + this.moodMix.cyan * 45);
      const glowB = Math.round(lerp(246, 120, this.moodMix.danger * 0.55));
      shaftGlow.addColorStop(0, `rgba(${glowR}, ${glowG}, ${glowB}, ${0.22 + this.moodMix.cyan * 0.08 + this.moodMix.damp * 0.1})`);
      shaftGlow.addColorStop(0.45, `rgba(29, 78, 216, ${0.11 + this.moodMix.damp * 0.08})`);
      shaftGlow.addColorStop(1, "rgba(2, 6, 15, 0)");
      g.fillStyle = shaftGlow;
      g.fillRect(0, 0, w, h);

      // 1. Far cached cavern arch & rock pillars (0.18x parallax)
      if (this.farCanvas) {
        g.drawImage(this.farCanvas, -ov - px * 8, -ov - py * 5, w + ov * 2, h + ov * 2);
      }

      // 2. Volumetric mine shaft light rays
      this._renderLightShafts(g, w, h, px);

      // 3. Distant mine cart rails vanishing on cavern floor
      this._renderMineRails(g, w, h, px);

      // 4. Mid cached rock walls & etched veins (0.42x parallax)
      if (this.midCanvas) {
        g.drawImage(this.midCanvas, -ov - px * 18, -ov - py * 10, w + ov * 2, h + ov * 2);
      }

      // 5. Reactive glowing cobalt crystal clusters (locked to mid wall parallax)
      this._renderCrystals(g, -px * 18, -py * 10);

      // 6. Industrial platforms & animated ore conveyor tracks
      this._renderIndustrialPlatforms(g, w, h, -px * 22, -py * 8);
      this._renderConveyorTracks(g, w, h, -px * 22, -py * 8);

      // 7. Angled cobalt-steel bumper walls framing the cavern
      this._renderAngledBumpers(g, w, h, -px * 24, -py * 9);

      // 8. Structural timber & riveted-iron mine supports framing the cavern
      this._renderTimberSupports(g, w, h, -px * 26, -py * 8);

      // 7. Ambient cavern mist bands near floor
      this._renderMist(g, w, h);

      // 8. Dripping mineral water & puddle ripples
      this._renderDripsAndRipples(g, w, h);

      // 9. Swinging hanging brass miner lamps with warm amber pools
      this._renderLamps(g, w, h, -px * 26, -py * 8);

      // 10. Floating rock dust motes & luminous cobalt spores
      this._renderDust(g, w, h, -px * 12, -py * 6);

      // 11. Subtle deep-cavern vignette for depth & focus on workbench
      const vig = g.createRadialGradient(w * 0.5, h * 0.5, Math.min(w, h) * 0.28, w * 0.5, h * 0.5, Math.max(w, h) * 0.78);
      vig.addColorStop(0, "rgba(0, 0, 0, 0)");
      vig.addColorStop(1, "rgba(1, 4, 10, 0.58)");
      g.fillStyle = vig;
      g.fillRect(0, 0, w, h);
    }

    _renderLightShafts(g, w, h, px) {
      g.save();
      const sway = Math.sin(this.time * 0.25) * 18 - px * 12;
      const shafts = [
        { x: w * 0.28 + sway * 0.6, topW: w * 0.08, botW: w * 0.22, skew: w * 0.09, a: 0.045 },
        { x: w * 0.5 + sway, topW: w * 0.12, botW: w * 0.34, skew: w * 0.02, a: 0.06 },
        { x: w * 0.74 + sway * 0.5, topW: w * 0.07, botW: w * 0.2, skew: -w * 0.08, a: 0.042 },
      ];
      for (const s of shafts) {
        const grad = g.createLinearGradient(s.x, 0, s.x + s.skew, h * 0.92);
        const cyanBoost = this.moodMix.cyan * 0.03 + this.moodMix.damp * 0.05;
        grad.addColorStop(0, `rgba(147, 197, 253, ${s.a + cyanBoost})`);
        grad.addColorStop(0.55, `rgba(56, 189, 248, ${(s.a + cyanBoost) * 0.45})`);
        grad.addColorStop(1, "rgba(56, 189, 248, 0)");
        g.fillStyle = grad;
        g.beginPath();
        g.moveTo(s.x - s.topW * 0.5, 0);
        g.lineTo(s.x + s.topW * 0.5, 0);
        g.lineTo(s.x + s.skew + s.botW * 0.5, h);
        g.lineTo(s.x + s.skew - s.botW * 0.5, h);
        g.closePath();
        g.fill();
      }
      // Advanced sectors (2+) render additional mid-cavern angled deflector bumpers
      if (state.sectorNum >= 2 && w >= 560) {
        const ms = clamp(Math.min(w, h) * 0.065, 28, 52);
        const dx = ox * 0.35;
        const dy = oy * 0.35;
        const midBumpers = [
          [
            { x: dx, y: h * 0.5 - ms + dy },
            { x: dx, y: h * 0.5 + ms + dy },
            { x: ms + dx, y: h * 0.5 + dy },
          ],
          [
            { x: w + dx, y: h * 0.5 - ms + dy },
            { x: w + dx, y: h * 0.5 + ms + dy },
            { x: w - ms + dx, y: h * 0.5 + dy },
          ],
        ];
        for (const tri of midBumpers) {
          g.beginPath();
          g.moveTo(tri[0].x, tri[0].y);
          g.lineTo(tri[1].x, tri[1].y);
          g.lineTo(tri[2].x, tri[2].y);
          g.closePath();
          g.fillStyle = "#0b162c";
          g.fill();
          g.beginPath();
          g.moveTo(tri[0].x, tri[0].y);
          g.lineTo(tri[2].x, tri[2].y);
          g.strokeStyle = "rgba(56, 189, 248, 0.45)";
          g.lineWidth = 2.2;
          g.stroke();
        }
      }
      g.restore();
    }

    _renderMineRails(g, w, h, px) {
      g.save();
      const vpX = w * 0.5 - px * 10;
      const vpY = h * 0.79;
      const botY = h + 10;
      const railSpread = Math.min(w * 0.32, 310);

      // Wooden sleepers
      g.strokeStyle = "rgba(46, 31, 20, 0.55)";
      for (let i = 0; i < 8; i++) {
        const t = Math.pow((i + 1) / 8, 1.8);
        const y = lerp(vpY, botY, t);
        const half = lerp(24, railSpread * 1.18, t);
        g.lineWidth = lerp(1.5, 7, t);
        g.beginPath();
        g.moveTo(vpX - half, y);
        g.lineTo(vpX + half, y);
        g.stroke();
      }

      // Twin steel rails catching cobalt light
      g.strokeStyle = "rgba(148, 163, 184, 0.25)";
      g.lineWidth = 2.6;
      for (const side of [-1, 1]) {
        g.beginPath();
        g.moveTo(vpX + side * 18, vpY);
        g.lineTo(vpX + side * railSpread, botY);
        g.stroke();
      }
      // Advanced sectors (2+) render additional mid-cavern angled deflector bumpers
      if (state.sectorNum >= 2 && w >= 560) {
        const ms = clamp(Math.min(w, h) * 0.065, 28, 52);
        const dx = ox * 0.35;
        const dy = oy * 0.35;
        const midBumpers = [
          [
            { x: dx, y: h * 0.5 - ms + dy },
            { x: dx, y: h * 0.5 + ms + dy },
            { x: ms + dx, y: h * 0.5 + dy },
          ],
          [
            { x: w + dx, y: h * 0.5 - ms + dy },
            { x: w + dx, y: h * 0.5 + ms + dy },
            { x: w - ms + dx, y: h * 0.5 + dy },
          ],
        ];
        for (const tri of midBumpers) {
          g.beginPath();
          g.moveTo(tri[0].x, tri[0].y);
          g.lineTo(tri[1].x, tri[1].y);
          g.lineTo(tri[2].x, tri[2].y);
          g.closePath();
          g.fillStyle = "#0b162c";
          g.fill();
          g.beginPath();
          g.moveTo(tri[0].x, tri[0].y);
          g.lineTo(tri[2].x, tri[2].y);
          g.strokeStyle = "rgba(56, 189, 248, 0.45)";
          g.lineWidth = 2.2;
          g.stroke();
        }
      }
      g.restore();
    }

    _renderIndustrialPlatforms(g, w, h, ox, oy) {
      if (w < 520) return;
      g.save();
      const platW = clamp(w * 0.135, 72, 165);
      const platforms = [
        { x: -12 + ox * 0.5, y: h * 0.34 + oy * 0.5, w: platW, h: 14, side: 1 },
        { x: w - platW + 12 + ox * 0.5, y: h * 0.38 + oy * 0.5, w: platW, h: 14, side: -1 },
        { x: -12 + ox * 0.5, y: h * 0.68 + oy * 0.5, w: platW * 1.15, h: 15, side: 1 },
        { x: w - platW * 1.15 + 12 + ox * 0.5, y: h * 0.66 + oy * 0.5, w: platW * 1.15, h: 15, side: -1 },
      ];

      for (const p of platforms) {
        // Under-platform diagonal support struts
        g.strokeStyle = "rgba(30, 58, 138, 0.55)";
        g.lineWidth = 4;
        g.beginPath();
        if (p.side === 1) {
          g.moveTo(p.x + 12, p.y + p.h + 44);
          g.lineTo(p.x + p.w * 0.78, p.y + p.h);
        } else {
          g.moveTo(p.x + p.w - 12, p.y + p.h + 44);
          g.lineTo(p.x + p.w * 0.22, p.y + p.h);
        }
        g.stroke();

        // Steel deck body
        const deckGrad = g.createLinearGradient(0, p.y, 0, p.y + p.h);
        deckGrad.addColorStop(0, "#172b4d");
        deckGrad.addColorStop(1, "#091326");
        g.fillStyle = deckGrad;
        g.fillRect(p.x, p.y, p.w, p.h);

        // Top cobalt safety rim
        g.fillStyle = "rgba(59, 130, 246, 0.45)";
        g.fillRect(p.x, p.y, p.w, 2);

        // Subtle guardrail posts
        g.strokeStyle = "rgba(100, 116, 139, 0.35)";
        g.lineWidth = 1.6;
        g.beginPath();
        const railY = p.y - 16;
        g.moveTo(p.x, railY);
        g.lineTo(p.x + p.w, railY);
        for (let rx = p.x + 18; rx < p.x + p.w - 8; rx += 26) {
          g.moveTo(rx, p.y);
          g.lineTo(rx, railY);
        }
        g.stroke();
      }
      // Advanced sectors (2+) render additional mid-cavern angled deflector bumpers
      if (state.sectorNum >= 2 && w >= 560) {
        const ms = clamp(Math.min(w, h) * 0.065, 28, 52);
        const dx = ox * 0.35;
        const dy = oy * 0.35;
        const midBumpers = [
          [
            { x: dx, y: h * 0.5 - ms + dy },
            { x: dx, y: h * 0.5 + ms + dy },
            { x: ms + dx, y: h * 0.5 + dy },
          ],
          [
            { x: w + dx, y: h * 0.5 - ms + dy },
            { x: w + dx, y: h * 0.5 + ms + dy },
            { x: w - ms + dx, y: h * 0.5 + dy },
          ],
        ];
        for (const tri of midBumpers) {
          g.beginPath();
          g.moveTo(tri[0].x, tri[0].y);
          g.lineTo(tri[1].x, tri[1].y);
          g.lineTo(tri[2].x, tri[2].y);
          g.closePath();
          g.fillStyle = "#0b162c";
          g.fill();
          g.beginPath();
          g.moveTo(tri[0].x, tri[0].y);
          g.lineTo(tri[2].x, tri[2].y);
          g.strokeStyle = "rgba(56, 189, 248, 0.45)";
          g.lineWidth = 2.2;
          g.stroke();
        }
      }
      g.restore();
    }

    _renderConveyorTracks(g, w, h, ox, oy) {
      if (w < 520) return;
      g.save();
      const beltW = clamp(w * 0.145, 78, 178);
      const tracks = [
        { x: -10 + ox * 0.55, y: h * 0.68 - 10 + oy * 0.5, w: beltW, h: 10, dir: 1 },
        { x: w - beltW + 10 + ox * 0.55, y: h * 0.66 - 10 + oy * 0.5, w: beltW, h: 10, dir: -1 },
      ];

      const offset = (this.conveyorPhase * 34) % 18;

      for (let tIdx = 0; tIdx < tracks.length; tIdx++) {
        const t = tracks[tIdx];
        // Belt housing
        g.fillStyle = "#060d1a";
        g.fillRect(t.x, t.y, t.w, t.h);
        g.strokeStyle = "rgba(56, 189, 248, 0.28)";
        g.lineWidth = 1;
        g.strokeRect(t.x, t.y, t.w, t.h);

        // Animated directional belt cleats
        g.save();
        g.beginPath();
        g.rect(t.x + 2, t.y + 1, t.w - 4, t.h - 2);
        g.clip();
        g.strokeStyle = "rgba(96, 165, 250, 0.35)";
        g.lineWidth = 1.6;
        for (let cx = t.x - 18; cx < t.x + t.w + 18; cx += 18) {
          const sx = cx + (t.dir === 1 ? offset : -offset);
          g.beginPath();
          g.moveTo(sx, t.y + 2);
          g.lineTo(sx + t.dir * 4, t.y + t.h * 0.5);
          g.lineTo(sx, t.y + t.h - 2);
          g.stroke();
        }
        g.restore();

        // Stateful moving cobalt ore objects (belt + free-flight bumper rebounds)
        for (const ore of this.oreObjects) {
          if (ore.trackIdx !== tIdx) continue;
          let oreX;
          let oreY;
          if (ore.mode === "belt") {
            oreX =
              t.dir === 1
                ? lerp(t.x + 10, t.x + t.w - 14, ore.progress)
                : lerp(t.x + t.w - 14, t.x + 10, ore.progress);
            const bob = Math.sin(this.time * 9 + ore.bobPhase) * 0.7;
            oreY = t.y - 4 + bob;
          } else {
            oreX = ore.x;
            oreY = ore.y;
          }
          const s = ore.size;

          g.fillStyle = "#38bdf8";
          g.shadowColor = "#3b82f6";
          g.shadowBlur = 8;
          g.beginPath();
          g.moveTo(oreX - 5 * s, oreY + 4);
          g.lineTo(oreX - 2 * s, oreY - 3 * s);
          g.lineTo(oreX + 4 * s, oreY - 2 * s);
          g.lineTo(oreX + 6 * s, oreY + 4);
          g.closePath();
          g.fill();
          g.shadowBlur = 0;
        }

        // End roller hubs
        for (const rx of [t.x + 5, t.x + t.w - 5]) {
          g.beginPath();
          g.arc(rx, t.y + t.h * 0.5, 4.5, 0, Math.PI * 2);
          g.fillStyle = "#1e293b";
          g.fill();
          g.strokeStyle = "#f59e0b";
          g.lineWidth = 1.2;
          g.stroke();
        }
      }
      // Advanced sectors (2+) render additional mid-cavern angled deflector bumpers
      if (state.sectorNum >= 2 && w >= 560) {
        const ms = clamp(Math.min(w, h) * 0.065, 28, 52);
        const dx = ox * 0.35;
        const dy = oy * 0.35;
        const midBumpers = [
          [
            { x: dx, y: h * 0.5 - ms + dy },
            { x: dx, y: h * 0.5 + ms + dy },
            { x: ms + dx, y: h * 0.5 + dy },
          ],
          [
            { x: w + dx, y: h * 0.5 - ms + dy },
            { x: w + dx, y: h * 0.5 + ms + dy },
            { x: w - ms + dx, y: h * 0.5 + dy },
          ],
        ];
        for (const tri of midBumpers) {
          g.beginPath();
          g.moveTo(tri[0].x, tri[0].y);
          g.lineTo(tri[1].x, tri[1].y);
          g.lineTo(tri[2].x, tri[2].y);
          g.closePath();
          g.fillStyle = "#0b162c";
          g.fill();
          g.beginPath();
          g.moveTo(tri[0].x, tri[0].y);
          g.lineTo(tri[2].x, tri[2].y);
          g.strokeStyle = "rgba(56, 189, 248, 0.45)";
          g.lineWidth = 2.2;
          g.stroke();
        }
      }
      g.restore();
    }

    _renderAngledBumpers(g, w, h, ox, oy) {
      if (w < 480) return;
      g.save();
      const s = clamp(Math.min(w, h) * 0.085, 36, 68);
      const corners = [
        // Top-left 45-deg bumper
        [
          { x: ox * 0.35, y: oy * 0.35 },
          { x: s + ox * 0.35, y: oy * 0.35 },
          { x: ox * 0.35, y: s + oy * 0.35 },
        ],
        // Top-right 45-deg bumper
        [
          { x: w + ox * 0.35, y: oy * 0.35 },
          { x: w - s + ox * 0.35, y: oy * 0.35 },
          { x: w + ox * 0.35, y: s + oy * 0.35 },
        ],
        // Bottom-left 45-deg bumper
        [
          { x: ox * 0.35, y: h + oy * 0.35 },
          { x: s + ox * 0.35, y: h + oy * 0.35 },
          { x: ox * 0.35, y: h - s + oy * 0.35 },
        ],
        // Bottom-right 45-deg bumper
        [
          { x: w + ox * 0.35, y: h + oy * 0.35 },
          { x: w - s + ox * 0.35, y: h + oy * 0.35 },
          { x: w + ox * 0.35, y: h - s + oy * 0.35 },
        ],
      ];

      for (const tri of corners) {
        g.beginPath();
        g.moveTo(tri[0].x, tri[0].y);
        g.lineTo(tri[1].x, tri[1].y);
        g.lineTo(tri[2].x, tri[2].y);
        g.closePath();
        g.fillStyle = "#0b162c";
        g.fill();

        // Crisp angled cobalt-cyan bumper edge
        g.beginPath();
        g.moveTo(tri[1].x, tri[1].y);
        g.lineTo(tri[2].x, tri[2].y);
        g.strokeStyle = "rgba(56, 189, 248, 0.42)";
        g.lineWidth = 2.4;
        g.stroke();
      }
      // Advanced sectors (2+) render additional mid-cavern angled deflector bumpers
      if (state.sectorNum >= 2 && w >= 560) {
        const ms = clamp(Math.min(w, h) * 0.065, 28, 52);
        const dx = ox * 0.35;
        const dy = oy * 0.35;
        const midBumpers = [
          [
            { x: dx, y: h * 0.5 - ms + dy },
            { x: dx, y: h * 0.5 + ms + dy },
            { x: ms + dx, y: h * 0.5 + dy },
          ],
          [
            { x: w + dx, y: h * 0.5 - ms + dy },
            { x: w + dx, y: h * 0.5 + ms + dy },
            { x: w - ms + dx, y: h * 0.5 + dy },
          ],
        ];
        for (const tri of midBumpers) {
          g.beginPath();
          g.moveTo(tri[0].x, tri[0].y);
          g.lineTo(tri[1].x, tri[1].y);
          g.lineTo(tri[2].x, tri[2].y);
          g.closePath();
          g.fillStyle = "#0b162c";
          g.fill();
          g.beginPath();
          g.moveTo(tri[0].x, tri[0].y);
          g.lineTo(tri[2].x, tri[2].y);
          g.strokeStyle = "rgba(56, 189, 248, 0.45)";
          g.lineWidth = 2.2;
          g.stroke();
        }
      }
      g.restore();
    }

    _renderCrystals(g, ox, oy) {
      const pulseBase = 0.72 + Math.sin(this.time * 1.8) * 0.14;
      const rMix = this.moodMix.danger;
      const cMix = this.moodMix.cyan;
      const coreMix = this.moodMix.core;

      for (const cluster of this.crystals) {
        const cx = cluster.x + ox;
        const cy = cluster.y + oy;
        const pulse = pulseBase + Math.sin(this.time * 2.4 + cluster.phase) * 0.16;

        // Ambient radial ore glow on surrounding rock
        g.save();
        const halo = g.createRadialGradient(cx, cy, 4, cx, cy, 78);
        if (rMix > 0.25) {
          halo.addColorStop(0, `rgba(244, 63, 94, ${0.26 * rMix * pulse})`);
          halo.addColorStop(0.5, `rgba(245, 158, 11, ${0.1 * rMix})`);
          halo.addColorStop(1, "rgba(0, 0, 0, 0)");
        } else if (coreMix > 0.25) {
          halo.addColorStop(0, `rgba(252, 211, 77, ${0.24 * coreMix * pulse})`);
          halo.addColorStop(0.48, `rgba(34, 211, 238, ${0.18 * pulse})`);
          halo.addColorStop(1, "rgba(0, 0, 0, 0)");
        } else {
          halo.addColorStop(0, `rgba(56, 189, 248, ${(0.22 + cMix * 0.18) * pulse})`);
          halo.addColorStop(0.5, `rgba(37, 99, 235, ${0.12 * pulse})`);
          halo.addColorStop(1, "rgba(0, 0, 0, 0)");
        }
        g.fillStyle = halo;
        g.beginPath();
        g.arc(cx, cy, 78, 0, Math.PI * 2);
        g.fill();

        // Faceted crystal shards
        for (const s of cluster.shards) {
          g.save();
          g.translate(cx, cy);
          g.rotate(s.angle);

          const grad = g.createLinearGradient(0, -s.w * 0.5, s.len, s.w * 0.5);
          if (rMix > 0.35) {
            grad.addColorStop(0, "#4c0519");
            grad.addColorStop(0.55, "#f43f5e");
            grad.addColorStop(1, "#fde68a");
          } else if (cMix > 0.3) {
            grad.addColorStop(0, "#0c4a6e");
            grad.addColorStop(0.55, "#22d3ee");
            grad.addColorStop(1, coreMix > 0.3 ? "#fef08a" : "#e0f2fe");
          } else {
            grad.addColorStop(0, "#172554");
            grad.addColorStop(0.58, s.tint > 0.5 ? "#3b82f6" : "#38bdf8");
            grad.addColorStop(1, "#bae6fd");
          }

          g.beginPath();
          g.moveTo(0, -s.w * 0.48);
          g.lineTo(s.len * 0.72, -s.w * 0.42);
          g.lineTo(s.len, 0);
          g.lineTo(s.len * 0.72, s.w * 0.42);
          g.lineTo(0, s.w * 0.48);
          g.closePath();
          g.fillStyle = grad;
          g.globalAlpha = 0.86;
          g.fill();

          // Bright center facet specular ridge
          g.beginPath();
          g.moveTo(2, 0);
          g.lineTo(s.len - 2, 0);
          g.strokeStyle = "rgba(255, 255, 255, 0.42)";
          g.lineWidth = 1.1;
          g.stroke();

          g.restore();
        }
        g.restore();
      }
    }

    _renderTimberSupports(g, w, h, ox, oy) {
      if (w < 460) return; // Keep narrow mobile canvas airy & unobstructed
      const beamW = clamp(w * 0.022, 16, 28);
      const inset = clamp(w * 0.018, 12, 24);
      const leftX = inset + ox * 0.4;
      const rightX = w - inset - beamW + ox * 0.4;
      const topY = oy * 0.35;

      const woodGrad = (x, width) => {
        const wg = g.createLinearGradient(x, 0, x + width, 0);
        wg.addColorStop(0, "#16100d");
        wg.addColorStop(0.45, "#2b1d14");
        wg.addColorStop(0.8, "#1e140e");
        wg.addColorStop(1, "#0f0a07");
        return wg;
      };

      g.save();
      // Vertical timber pit props
      g.fillStyle = woodGrad(leftX, beamW);
      g.fillRect(leftX, topY, beamW, h + 20);
      g.fillStyle = woodGrad(rightX, beamW);
      g.fillRect(rightX, topY, beamW, h + 20);

      // Top overhead lintel beam
      const lintelH = clamp(h * 0.032, 14, 22);
      const lg = g.createLinearGradient(0, topY, 0, topY + lintelH);
      lg.addColorStop(0, "#1a120d");
      lg.addColorStop(0.55, "#2c1e15");
      lg.addColorStop(1, "#120c09");
      g.fillStyle = lg;
      g.fillRect(0, topY, w, lintelH);

      // Angled corner knee braces
      const braceLen = clamp(w * 0.08, 48, 92);
      g.strokeStyle = "#241811";
      g.lineWidth = beamW * 0.72;
      g.lineCap = "butt";
      g.beginPath();
      g.moveTo(leftX + beamW * 0.5, topY + braceLen);
      g.lineTo(leftX + beamW * 0.5 + braceLen, topY + lintelH * 0.5);
      g.moveTo(rightX + beamW * 0.5, topY + braceLen);
      g.lineTo(rightX + beamW * 0.5 - braceLen, topY + lintelH * 0.5);
      g.stroke();

      // Riveted iron collar brackets
      g.fillStyle = "#334155";
      g.fillRect(leftX - 2, topY + lintelH - 2, beamW + 4, 14);
      g.fillRect(rightX - 2, topY + lintelH - 2, beamW + 4, 14);
      g.fillStyle = "#94a3b8";
      for (const bx of [leftX + 4, leftX + beamW - 4, rightX + 4, rightX + beamW - 4]) {
        g.beginPath();
        g.arc(bx, topY + lintelH + 5, 1.8, 0, Math.PI * 2);
        g.fill();
      }
      // Advanced sectors (2+) render additional mid-cavern angled deflector bumpers
      if (state.sectorNum >= 2 && w >= 560) {
        const ms = clamp(Math.min(w, h) * 0.065, 28, 52);
        const dx = ox * 0.35;
        const dy = oy * 0.35;
        const midBumpers = [
          [
            { x: dx, y: h * 0.5 - ms + dy },
            { x: dx, y: h * 0.5 + ms + dy },
            { x: ms + dx, y: h * 0.5 + dy },
          ],
          [
            { x: w + dx, y: h * 0.5 - ms + dy },
            { x: w + dx, y: h * 0.5 + ms + dy },
            { x: w - ms + dx, y: h * 0.5 + dy },
          ],
        ];
        for (const tri of midBumpers) {
          g.beginPath();
          g.moveTo(tri[0].x, tri[0].y);
          g.lineTo(tri[1].x, tri[1].y);
          g.lineTo(tri[2].x, tri[2].y);
          g.closePath();
          g.fillStyle = "#0b162c";
          g.fill();
          g.beginPath();
          g.moveTo(tri[0].x, tri[0].y);
          g.lineTo(tri[2].x, tri[2].y);
          g.strokeStyle = "rgba(56, 189, 248, 0.45)";
          g.lineWidth = 2.2;
          g.stroke();
        }
      }
      g.restore();
    }

    _renderLamps(g, w, h, ox, oy) {
      if (w < 540) return;
      for (const lamp of this.lamps) {
        const anchorX = w * lamp.nx + ox * 0.4;
        const anchorY = h * lamp.ny + oy * 0.35;
        const chain = h * lamp.chainLen;
        const swing = Math.sin(this.time * lamp.speed + lamp.phase) * lamp.amp;
        const lx = anchorX + Math.sin(swing) * chain;
        const ly = anchorY + Math.cos(swing) * chain;

        const flicker = 0.88 + Math.sin(this.time * 7.3 + lamp.phase * 3) * 0.06 + Math.sin(this.time * 13.1) * 0.04;

        g.save();
        // Hanging chain
        g.strokeStyle = "#475569";
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(anchorX, anchorY);
        g.lineTo(lx, ly);
        g.stroke();

        // Warm golden-amber miner lamp light pool
        const pool = g.createRadialGradient(lx, ly + 8, 4, lx, ly + 10, Math.min(w, h) * 0.24);
        pool.addColorStop(0, `rgba(253, 224, 71, ${0.26 * flicker})`);
        pool.addColorStop(0.35, `rgba(245, 158, 11, ${0.1 * flicker})`);
        pool.addColorStop(1, "rgba(245, 158, 11, 0)");
        g.fillStyle = pool;
        g.beginPath();
        g.arc(lx, ly + 10, Math.min(w, h) * 0.24, 0, Math.PI * 2);
        g.fill();

        // Brass hood & glass cage
        g.translate(lx, ly);
        g.rotate(-swing);
        g.fillStyle = "#b45309";
        g.beginPath();
        g.moveTo(-10, 0);
        g.lineTo(10, 0);
        g.lineTo(6, -6);
        g.lineTo(-6, -6);
        g.closePath();
        g.fill();

        // Glowing filament bulb
        g.fillStyle = "#fef08a";
        g.shadowColor = "#f59e0b";
        g.shadowBlur = 14;
        g.beginPath();
        g.arc(0, 7, 5, 0, Math.PI * 2);
        g.fill();
        g.shadowBlur = 0;

        // Wire cage bars
        g.strokeStyle = "rgba(120, 53, 15, 0.9)";
        g.lineWidth = 1.4;
        g.beginPath();
        g.arc(0, 7, 7, 0, Math.PI * 2);
        g.stroke();
        g.restore();
      }
    }

    _renderMist(g, w, h) {
      g.save();
      for (const b of this.mistBands) {
        const mx = b.x * w;
        const my = b.y * h;
        const mw = b.w * w;
        const mh = b.h * h;
        const grad = g.createRadialGradient(mx + mw * 0.5, my + mh * 0.5, 10, mx + mw * 0.5, my + mh * 0.5, mw * 0.5);
        const alpha = b.alpha + this.moodMix.damp * 0.06;
        grad.addColorStop(0, `rgba(96, 165, 250, ${alpha})`);
        grad.addColorStop(1, "rgba(15, 23, 42, 0)");
        g.fillStyle = grad;
        g.fillRect(mx, my, mw, mh);
      }
      // Advanced sectors (2+) render additional mid-cavern angled deflector bumpers
      if (state.sectorNum >= 2 && w >= 560) {
        const ms = clamp(Math.min(w, h) * 0.065, 28, 52);
        const dx = ox * 0.35;
        const dy = oy * 0.35;
        const midBumpers = [
          [
            { x: dx, y: h * 0.5 - ms + dy },
            { x: dx, y: h * 0.5 + ms + dy },
            { x: ms + dx, y: h * 0.5 + dy },
          ],
          [
            { x: w + dx, y: h * 0.5 - ms + dy },
            { x: w + dx, y: h * 0.5 + ms + dy },
            { x: w - ms + dx, y: h * 0.5 + dy },
          ],
        ];
        for (const tri of midBumpers) {
          g.beginPath();
          g.moveTo(tri[0].x, tri[0].y);
          g.lineTo(tri[1].x, tri[1].y);
          g.lineTo(tri[2].x, tri[2].y);
          g.closePath();
          g.fillStyle = "#0b162c";
          g.fill();
          g.beginPath();
          g.moveTo(tri[0].x, tri[0].y);
          g.lineTo(tri[2].x, tri[2].y);
          g.strokeStyle = "rgba(56, 189, 248, 0.45)";
          g.lineWidth = 2.2;
          g.stroke();
        }
      }
      g.restore();
    }

    _renderDripsAndRipples(g, w, h) {
      g.save();
      for (const dr of this.drips) {
        if (!dr.active) continue;
        const x = dr.x * w;
        const y = dr.y * h;
        g.fillStyle = "rgba(165, 243, 252, 0.55)";
        g.beginPath();
        g.ellipse(x, y, 1.3, 4.2, 0, 0, Math.PI * 2);
        g.fill();
      }

      for (const rp of this.ripples) {
        const a = (rp.life / rp.maxLife) * 0.42;
        g.strokeStyle = `rgba(125, 211, 252, ${a})`;
        g.lineWidth = 1.2;
        g.beginPath();
        g.ellipse(rp.x * w, rp.y * h, rp.r, rp.r * 0.22, 0, 0, Math.PI * 2);
        g.stroke();
      }
      // Advanced sectors (2+) render additional mid-cavern angled deflector bumpers
      if (state.sectorNum >= 2 && w >= 560) {
        const ms = clamp(Math.min(w, h) * 0.065, 28, 52);
        const dx = ox * 0.35;
        const dy = oy * 0.35;
        const midBumpers = [
          [
            { x: dx, y: h * 0.5 - ms + dy },
            { x: dx, y: h * 0.5 + ms + dy },
            { x: ms + dx, y: h * 0.5 + dy },
          ],
          [
            { x: w + dx, y: h * 0.5 - ms + dy },
            { x: w + dx, y: h * 0.5 + ms + dy },
            { x: w - ms + dx, y: h * 0.5 + dy },
          ],
        ];
        for (const tri of midBumpers) {
          g.beginPath();
          g.moveTo(tri[0].x, tri[0].y);
          g.lineTo(tri[1].x, tri[1].y);
          g.lineTo(tri[2].x, tri[2].y);
          g.closePath();
          g.fillStyle = "#0b162c";
          g.fill();
          g.beginPath();
          g.moveTo(tri[0].x, tri[0].y);
          g.lineTo(tri[2].x, tri[2].y);
          g.strokeStyle = "rgba(56, 189, 248, 0.45)";
          g.lineWidth = 2.2;
          g.stroke();
        }
      }
      g.restore();
    }

    _renderDust(g, w, h, ox, oy) {
      g.save();
      for (const d of this.dust) {
        const x = d.x * w + ox * (d.isSpore ? 0.6 : 0.35);
        const y = d.y * h + oy * (d.isSpore ? 0.6 : 0.35);
        const twinkle = 0.6 + Math.sin(this.time * 2.5 + d.phase) * 0.4;
        g.globalAlpha = d.alpha * twinkle;
        if (d.isSpore) {
          g.fillStyle = this.moodMix.danger > 0.4 ? "#fda4af" : this.moodMix.cyan > 0.4 ? "#67e8f9" : "#60a5fa";
        } else {
          g.fillStyle = "#e2e8f0";
        }
        g.beginPath();
        g.arc(x, y, d.r, 0, Math.PI * 2);
        g.fill();
      }
      // Advanced sectors (2+) render additional mid-cavern angled deflector bumpers
      if (state.sectorNum >= 2 && w >= 560) {
        const ms = clamp(Math.min(w, h) * 0.065, 28, 52);
        const dx = ox * 0.35;
        const dy = oy * 0.35;
        const midBumpers = [
          [
            { x: dx, y: h * 0.5 - ms + dy },
            { x: dx, y: h * 0.5 + ms + dy },
            { x: ms + dx, y: h * 0.5 + dy },
          ],
          [
            { x: w + dx, y: h * 0.5 - ms + dy },
            { x: w + dx, y: h * 0.5 + ms + dy },
            { x: w - ms + dx, y: h * 0.5 + dy },
          ],
        ];
        for (const tri of midBumpers) {
          g.beginPath();
          g.moveTo(tri[0].x, tri[0].y);
          g.lineTo(tri[1].x, tri[1].y);
          g.lineTo(tri[2].x, tri[2].y);
          g.closePath();
          g.fillStyle = "#0b162c";
          g.fill();
          g.beginPath();
          g.moveTo(tri[0].x, tri[0].y);
          g.lineTo(tri[2].x, tri[2].y);
          g.strokeStyle = "rgba(56, 189, 248, 0.45)";
          g.lineWidth = 2.2;
          g.stroke();
        }
      }
      g.restore();
    }
  }

  // ── Procedural Web Audio Synthesizer ──────────────────────────────────────
  class AudioEngine {
    constructor() {
      this.ctx = null;
      this.master = null;
      this.humOsc = null;
      this.humSub = null;
      this.humGain = null;
      this.lockOsc = null;
      this.lockGain = null;
      this.muted = false;
      this.ready = false;
      this.lastTickAt = 0;
      this.lastSparkAt = 0;
    }

    setMuted(muted) {
      this.muted = muted;
      if (this.master && this.ctx) {
        this.master.gain.setTargetAtTime(muted ? 0 : 0.32, this.ctx.currentTime, 0.04);
      }
    }

    unlock() {
      if (this.ready) {
        if (this.ctx && this.ctx.state === "suspended") {
          this.ctx.resume().catch(() => { });
        }
        return;
      }
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      try {
        this.ctx = new AC();
        this.master = this.ctx.createGain();
        this.master.gain.value = this.muted ? 0 : 0.32;
        this.master.connect(this.ctx.destination);

        // Transformer ambient hum scaled by live circuit current
        const humFilter = this.ctx.createBiquadFilter();
        humFilter.type = "lowpass";
        humFilter.frequency.value = 180;

        this.humGain = this.ctx.createGain();
        this.humGain.gain.value = 0;

        this.humOsc = this.ctx.createOscillator();
        this.humOsc.type = "sawtooth";
        this.humOsc.frequency.value = 60;

        this.humSub = this.ctx.createOscillator();
        this.humSub.type = "triangle";
        this.humSub.frequency.value = 120;

        this.humOsc.connect(humFilter);
        this.humSub.connect(humFilter);
        humFilter.connect(this.humGain);
        this.humGain.connect(this.master);

        this.humOsc.start();
        this.humSub.start();

        // Harmonic resonance lock-in tone
        this.lockGain = this.ctx.createGain();
        this.lockGain.gain.value = 0;
        this.lockOsc = this.ctx.createOscillator();
        this.lockOsc.type = "sine";
        this.lockOsc.frequency.value = 261.63;
        this.lockOsc.connect(this.lockGain);
        this.lockGain.connect(this.master);
        this.lockOsc.start();

        this.ready = true;
      } catch {
        // Ignore audio init errors gracefully
      }
    }

    updateContinuous(active, currentNorm, lockProgress, inSweet, inOverload) {
      if (!this.ready || !this.ctx) return;
      const now = this.ctx.currentTime;
      if (!active || this.muted) {
        this.humGain.gain.setTargetAtTime(0, now, 0.08);
        this.lockGain.gain.setTargetAtTime(0, now, 0.08);
        return;
      }

      const targetHum = clamp(0.025 + currentNorm * 0.065 + (inOverload ? 0.05 : 0), 0, 0.14);
      this.humGain.gain.setTargetAtTime(targetHum, now, 0.06);
      this.humOsc.frequency.setTargetAtTime(52 + currentNorm * 38, now, 0.08);
      this.humSub.frequency.setTargetAtTime(104 + currentNorm * 76 + (inOverload ? 22 : 0), now, 0.08);

      if (inSweet) {
        const pitch = 293.66 + lockProgress * 293.66; // D4 → D5 rising lock
        this.lockOsc.frequency.setTargetAtTime(pitch, now, 0.06);
        this.lockGain.gain.setTargetAtTime(0.075, now, 0.05);
      } else {
        this.lockGain.gain.setTargetAtTime(0, now, 0.07);
      }

      if (inOverload && now - this.lastSparkAt > 0.11 + Math.random() * 0.12) {
        this.lastSparkAt = now;
        this.playSpark();
      }
    }

    playDetent(norm = 0.5) {
      if (!this.ready || this.muted || !this.ctx) return;
      const now = this.ctx.currentTime;
      if (now - this.lastTickAt < 0.035) return;
      this.lastTickAt = now;

      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(320 + norm * 220, now);
      osc.frequency.exponentialRampToValueAtTime(130, now + 0.028);
      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.03);
      osc.connect(gain);
      gain.connect(this.master);
      osc.start(now);
      osc.stop(now + 0.035);
    }

    playSpark() {
      if (!this.ready || this.muted || !this.ctx) return;
      const now = this.ctx.currentTime;
      const bufSize = Math.floor(this.ctx.sampleRate * 0.045);
      const buf = this.ctx.createBuffer(1, bufSize, this.ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < bufSize; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (bufSize * 0.28));
      }
      const src = this.ctx.createBufferSource();
      src.buffer = buf;

      const filter = this.ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.value = 1800 + Math.random() * 1600;
      filter.Q.value = 2.2;

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.14, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.045);

      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.master);
      src.start(now);
    }

    playVent() {
      if (!this.ready || this.muted || !this.ctx) return;
      const now = this.ctx.currentTime;
      const bufSize = Math.floor(this.ctx.sampleRate * 0.36);
      const buf = this.ctx.createBuffer(1, bufSize, this.ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < bufSize; i++) {
        const env = Math.sin(Math.min(1, i / (bufSize * 0.12)) * Math.PI * 0.5) * Math.exp(-i / (bufSize * 0.42));
        data[i] = (Math.random() * 2 - 1) * env;
      }
      const src = this.ctx.createBufferSource();
      src.buffer = buf;

      const filter = this.ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.setValueAtTime(2200, now);
      filter.frequency.exponentialRampToValueAtTime(480, now + 0.34);
      filter.Q.value = 1.4;

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.28, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);

      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.master);
      src.start(now);

      // Subtle low pneumatic thump
      const osc = this.ctx.createOscillator();
      const og = this.ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(160, now);
      osc.frequency.exponentialRampToValueAtTime(52, now + 0.18);
      og.gain.setValueAtTime(0.2, now);
      og.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
      osc.connect(og);
      og.connect(this.master);
      osc.start(now);
      osc.stop(now + 0.22);
    }

    playSwitch() {
      if (!this.ready || this.muted || !this.ctx) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = "square";
      osc.frequency.setValueAtTime(220, now);
      osc.frequency.exponentialRampToValueAtTime(520, now + 0.045);
      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
      osc.connect(gain);
      gain.connect(this.master);
      osc.start(now);
      osc.stop(now + 0.07);
    }

    playFuseBlow() {
      if (!this.ready || this.muted || !this.ctx) return;
      const now = this.ctx.currentTime;
      // Heavy relay clack + downward alarm sweep
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(185, now);
      osc.frequency.exponentialRampToValueAtTime(42, now + 0.42);
      gain.gain.setValueAtTime(0.24, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
      osc.connect(gain);
      gain.connect(this.master);
      osc.start(now);
      osc.stop(now + 0.48);

      this.playSpark();
    }

    playBumperRebound(speedNorm = 0.5) {
      if (!this.ready || this.muted || !this.ctx) return;
      const now = this.ctx.currentTime;
      if (now - this.lastTickAt < 0.08) return;
      this.lastTickAt = now;

      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = "triangle";
      const baseFreq = 460 + clamp(speedNorm, 0, 1) * 320;
      osc.frequency.setValueAtTime(baseFreq, now);
      osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.62, now + 0.09);
      gain.gain.setValueAtTime(0.065, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
      osc.connect(gain);
      gain.connect(this.master);
      osc.start(now);
      osc.stop(now + 0.1);
    }

    playOreLaunch() {
      if (!this.ready || this.muted || !this.ctx) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(190, now);
      osc.frequency.exponentialRampToValueAtTime(340, now + 0.055);
      gain.gain.setValueAtTime(0.035, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
      osc.connect(gain);
      gain.connect(this.master);
      osc.start(now);
      osc.stop(now + 0.065);
    }

    playTremorRumble() {
      if (!this.ready || this.muted || !this.ctx) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(58, now);
      osc.frequency.exponentialRampToValueAtTime(36, now + 0.55);

      const filter = this.ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = 140;

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.11, now + 0.08);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.58);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(this.master);
      osc.start(now);
      osc.stop(now + 0.6);
    }

    playSectorClear() {
      if (!this.ready || this.muted || !this.ctx) return;
      const now = this.ctx.currentTime;
      const notes = [293.66, 369.99, 440.0, 587.33]; // D major 9th-ish bright chime
      notes.forEach((freq, idx) => {
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = idx === 3 ? "triangle" : "sine";
        const t = now + idx * 0.065;
        osc.frequency.setValueAtTime(freq, t);
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.linearRampToValueAtTime(0.14, t + 0.025);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.62);
        osc.connect(gain);
        gain.connect(this.master);
        osc.start(t);
        osc.stop(t + 0.66);
      });
    }
  }

  // ── Handcrafted + Endless Sector Blueprints ───────────────────────────────
  function buildHandcraftedLevel(num) {
    switch (num) {
      case 1:
        return {
          number: 1,
          name: "IGNITION BUS · TRAINING",
          holdTime: 2.8,
          baseScore: 500,
          heatRate: 0.2,
          coolRate: 0.3,
          rails: [
            {
              id: "A",
              label: "BUS A",
              baseV: 30,
              driftAmp: 0,
              driftSpeed: 0,
              surgeAmp: 0,
              surgePeriod: 0,
              rFixed: 6,
              maxAmps: 3.6,
              overloadAmps: 2.7,
              targetBase: 1.5,
              targetHalf: 0.26,
              coreHalf: 0.09,
              targetDriftAmp: 0,
              targetDriftSpeed: 0,
              coils: [
                { label: "COIL R1", minR: 4, maxR: 40, startT: 0.78, accent: "#3b82f6" },
              ],
            },
          ],
        };
      case 2:
        return {
          number: 2,
          name: "DUAL COIL SERIES",
          holdTime: 3.4,
          baseScore: 700,
          heatRate: 0.28,
          coolRate: 0.26,
          rails: [
            {
              id: "A",
              label: "MAIN BUS",
              baseV: 36,
              driftAmp: 3.4,
              driftSpeed: 0.42,
              surgeAmp: 0,
              surgePeriod: 0,
              rFixed: 5,
              maxAmps: 3.8,
              overloadAmps: 2.85,
              targetBase: 1.75,
              targetHalf: 0.22,
              coreHalf: 0.075,
              targetDriftAmp: 0,
              targetDriftSpeed: 0,
              coils: [
                { label: "COARSE R1", minR: 5, maxR: 35, startT: 0.72, accent: "#3b82f6" },
                { label: "VERNIER R2", minR: 1, maxR: 12, startT: 0.65, accent: "#22d3ee" },
              ],
            },
          ],
        };
      case 3:
        return {
          number: 3,
          name: "SURGE DYNAMO",
          holdTime: 4.0,
          baseScore: 900,
          heatRate: 0.31,
          coolRate: 0.25,
          rails: [
            {
              id: "A",
              label: "DYNAMO BUS",
              baseV: 40,
              driftAmp: 3.0,
              driftSpeed: 0.55,
              surgeAmp: 12,
              surgePeriod: 5.4,
              rFixed: 6,
              maxAmps: 4.5,
              overloadAmps: 3.1,
              targetBase: 2.0,
              targetHalf: 0.23,
              coreHalf: 0.078,
              targetDriftAmp: 0,
              targetDriftSpeed: 0,
              coils: [
                { label: "PRIMARY R1", minR: 4, maxR: 36, startT: 0.74, accent: "#3b82f6" },
                { label: "TRIM R2", minR: 0, maxR: 14, startT: 0.58, accent: "#60a5fa" },
              ],
            },
          ],
        };
      case 4:
        return {
          number: 4,
          name: "TWIN RAIL LOAD",
          holdTime: 4.2,
          baseScore: 1150,
          heatRate: 0.29,
          coolRate: 0.25,
          rails: [
            {
              id: "A",
              label: "CORE RAIL",
              baseV: 34,
              driftAmp: 3.6,
              driftSpeed: 0.45,
              surgeAmp: 0,
              surgePeriod: 0,
              rFixed: 5,
              maxAmps: 3.8,
              overloadAmps: 2.8,
              targetBase: 1.65,
              targetHalf: 0.22,
              coreHalf: 0.075,
              targetDriftAmp: 0,
              targetDriftSpeed: 0,
              coils: [
                { label: "CORE R1", minR: 4, maxR: 38, startT: 0.72, accent: "#3b82f6" },
              ],
            },
            {
              id: "B",
              label: "FIELD RAIL",
              baseV: 38,
              driftAmp: 4.0,
              driftSpeed: 0.52,
              phase: 1.8,
              surgeAmp: 0,
              surgePeriod: 0,
              rFixed: 4,
              maxAmps: 3.8,
              overloadAmps: 2.7,
              targetBase: 1.45,
              targetHalf: 0.22,
              coreHalf: 0.075,
              targetDriftAmp: 0,
              targetDriftSpeed: 0,
              coils: [
                { label: "FIELD R2", minR: 6, maxR: 42, startT: 0.78, accent: "#22d3ee" },
              ],
            },
          ],
        };
      case 5:
        return {
          number: 5,
          name: "HARMONIC DRIFT",
          holdTime: 4.8,
          baseScore: 1400,
          heatRate: 0.31,
          coolRate: 0.24,
          rails: [
            {
              id: "A",
              label: "PHASE α",
              baseV: 38,
              driftAmp: 3.8,
              driftSpeed: 0.56,
              surgeAmp: 0,
              surgePeriod: 0,
              rFixed: 5,
              maxAmps: 4.0,
              overloadAmps: 2.9,
              targetBase: 1.8,
              targetHalf: 0.23,
              coreHalf: 0.075,
              targetDriftAmp: 0.32,
              targetDriftSpeed: 0.36,
              coils: [
                { label: "ALPHA R1", minR: 3, maxR: 36, startT: 0.7, accent: "#3b82f6" },
              ],
            },
            {
              id: "B",
              label: "PHASE β",
              baseV: 42,
              driftAmp: 4.2,
              driftSpeed: 0.62,
              phase: 2.1,
              surgeAmp: 0,
              surgePeriod: 0,
              rFixed: 5,
              maxAmps: 4.0,
              overloadAmps: 2.85,
              targetBase: 1.65,
              targetHalf: 0.23,
              coreHalf: 0.075,
              targetDriftAmp: 0.32,
              targetDriftSpeed: 0.42,
              targetPhase: 1.7,
              coils: [
                { label: "BETA R2", minR: 5, maxR: 40, startT: 0.76, accent: "#22d3ee" },
              ],
            },
          ],
        };
      case 6:
        return {
          number: 6,
          name: "TRI-PHASE BRIDGE",
          holdTime: 5.2,
          baseScore: 1750,
          heatRate: 0.33,
          coolRate: 0.24,
          rails: [
            {
              id: "A",
              label: "PRIMARY BUS",
              baseV: 42,
              driftAmp: 3.5,
              driftSpeed: 0.55,
              surgeAmp: 9,
              surgePeriod: 6.2,
              rFixed: 5,
              maxAmps: 4.5,
              overloadAmps: 3.15,
              targetBase: 1.9,
              targetHalf: 0.22,
              coreHalf: 0.075,
              targetDriftAmp: 0.24,
              targetDriftSpeed: 0.32,
              coils: [
                { label: "MAIN R1", minR: 4, maxR: 32, startT: 0.72, accent: "#3b82f6" },
                { label: "TRIM R2", minR: 0, maxR: 12, startT: 0.55, accent: "#60a5fa" },
              ],
            },
            {
              id: "B",
              label: "SHUNT BUS",
              baseV: 36,
              driftAmp: 4.4,
              driftSpeed: 0.64,
              phase: 2.4,
              surgeAmp: 8,
              surgePeriod: 7.4,
              surgePhase: 3.2,
              rFixed: 6,
              maxAmps: 3.9,
              overloadAmps: 2.8,
              targetBase: 1.5,
              targetHalf: 0.22,
              coreHalf: 0.075,
              targetDriftAmp: 0.26,
              targetDriftSpeed: 0.38,
              targetPhase: 2.1,
              coils: [
                { label: "SHUNT R3", minR: 4, maxR: 38, startT: 0.75, accent: "#22d3ee" },
              ],
            },
          ],
        };
      default:
        return buildEndlessLevel(num);
    }
  }

  function buildEndlessLevel(num) {
    const tier = num - 6;
    const isTri = tier % 2 === 1;
    const band = Math.max(0.165, 0.22 - tier * 0.008);
    const driftSpeed = 0.52 + Math.min(0.45, tier * 0.055);
    const surgeAmp = Math.min(14, 7 + tier * 1.1);
    const names = ["FLUX MATRIX", "COBALT CASCADE", "ARC REGULATOR", "PULSE MANIFOLD", "RESONANCE GRID"];
    const name = names[(tier - 1) % names.length];

    const railA = {
      id: "A",
      label: isTri ? "PRIMARY BUS" : "CORE RAIL",
      baseV: 40 + Math.min(10, tier * 1.2),
      driftAmp: 3.8 + Math.min(3.5, tier * 0.4),
      driftSpeed,
      surgeAmp,
      surgePeriod: Math.max(4.4, 6.4 - tier * 0.2),
      rFixed: 5,
      maxAmps: 4.8,
      overloadAmps: 3.25,
      targetBase: 1.85 + Math.sin(num * 1.3) * 0.25,
      targetHalf: band,
      coreHalf: band * 0.34,
      targetDriftAmp: Math.min(0.42, 0.22 + tier * 0.03),
      targetDriftSpeed: 0.3 + Math.min(0.32, tier * 0.03),
      coils: isTri
        ? [
          { label: "MAIN R1", minR: 4, maxR: 34, startT: 0.72, accent: "#3b82f6" },
          { label: "TRIM R2", minR: 0, maxR: 12, startT: 0.5, accent: "#60a5fa" },
        ]
        : [{ label: "CORE R1", minR: 4, maxR: 40, startT: 0.74, accent: "#3b82f6" }],
    };

    const railB = {
      id: "B",
      label: isTri ? "SHUNT BUS" : "FIELD RAIL",
      baseV: 38 + Math.min(9, tier * 1.1),
      driftAmp: 4.0 + Math.min(3.5, tier * 0.38),
      driftSpeed: driftSpeed * 1.12,
      phase: 1.9 + tier * 0.4,
      surgeAmp: surgeAmp * 0.85,
      surgePeriod: Math.max(4.8, 7.2 - tier * 0.22),
      surgePhase: 2.8,
      rFixed: 5,
      maxAmps: 4.4,
      overloadAmps: 3.05,
      targetBase: 1.65 + Math.cos(num * 1.1) * 0.22,
      targetHalf: band,
      coreHalf: band * 0.34,
      targetDriftAmp: Math.min(0.4, 0.2 + tier * 0.028),
      targetDriftSpeed: 0.32 + Math.min(0.3, tier * 0.028),
      targetPhase: 1.8,
      coils: [{ label: isTri ? "SHUNT R3" : "FIELD R2", minR: 4, maxR: 40, startT: 0.76, accent: "#22d3ee" }],
    };

    return {
      number: num,
      name,
      holdTime: Math.min(6.4, 5.0 + tier * 0.22),
      baseScore: 1750 + tier * 350,
      heatRate: Math.min(0.44, 0.32 + tier * 0.015),
      coolRate: 0.23,
      rails: [railA, railB],
    };
  }

  // ── DOM References ────────────────────────────────────────────────────────
  const dom = {
    canvas: document.getElementById("gameCanvas"),
    stage: document.getElementById("stage"),
    sectorPill: document.getElementById("sectorPill"),
    levelValue: document.getElementById("levelValue"),
    scoreValue: document.getElementById("scoreValue"),
    resistanceValue: document.getElementById("resistanceValue"),
    conveyorValue: document.getElementById("conveyorValue"),
    statusCard: document.getElementById("statusCard"),
    statusValue: document.getElementById("statusValue"),
    streakCard: document.getElementById("streakCard"),
    streakValue: document.getElementById("streakValue"),
    fuseBulbs: Array.from(document.querySelectorAll(".fuse-bulb")),
    dampBtn: document.getElementById("dampBtn"),
    dampFill: document.getElementById("dampFill"),
    helpBtn: document.getElementById("helpBtn"),
    soundBtn: document.getElementById("soundBtn"),
    soundIcon: document.getElementById("soundIcon"),
    pauseBtn: document.getElementById("pauseBtn"),
    restartBtn: document.getElementById("restartBtn"),

    titleOverlay: document.getElementById("titleOverlay"),
    modeStandard: document.getElementById("modeStandard"),
    modeZen: document.getElementById("modeZen"),
    startBtn: document.getElementById("startBtn"),
    titleHelpBtn: document.getElementById("titleHelpBtn"),
    titleBestBadge: document.getElementById("titleBestBadge"),

    helpOverlay: document.getElementById("helpOverlay"),
    closeHelpBtn: document.getElementById("closeHelpBtn"),

    pauseOverlay: document.getElementById("pauseOverlay"),
    resumeBtn: document.getElementById("resumeBtn"),
    pauseRestartBtn: document.getElementById("pauseRestartBtn"),
    pauseMenuBtn: document.getElementById("pauseMenuBtn"),

    clearBanner: document.getElementById("clearBanner"),
    clearRank: document.getElementById("clearRank"),
    clearKicker: document.getElementById("clearKicker"),
    clearStats: document.getElementById("clearStats"),
    nextSectorBtn: document.getElementById("nextSectorBtn"),

    gameOverOverlay: document.getElementById("gameOverOverlay"),
    newBestPill: document.getElementById("newBestPill"),
    finalScore: document.getElementById("finalScore"),
    finalBest: document.getElementById("finalBest"),
    finalSector: document.getElementById("finalSector"),
    finalChain: document.getElementById("finalChain"),
    retryBtn: document.getElementById("retryBtn"),
    gameOverMenuBtn: document.getElementById("gameOverMenuBtn"),
  };

  const ctx = dom.canvas.getContext("2d");
  const audio = new AudioEngine();
  const mineBg = new MineBackground();

  // ── Game State ────────────────────────────────────────────────────────────
  const state = {
    phase: "title", // title | playing | paused | clearing | gameover
    mode: "standard", // standard | zen
    score: 0,
    bestScore: Number(localStorage.getItem(STORAGE_KEY_BEST) || 0),
    bestSector: Number(localStorage.getItem(STORAGE_KEY_SECTOR) || 0),
    streak: 1,
    peakStreak: 1,
    fuses: 3,
    maxFuses: 3,
    sectorNum: 1,
    level: null,
    rails: [],
    coils: [], // flattened interactive coil references
    activeCoilIndex: 0,
    hoveredCoilIndex: -1,
    draggingCoilIndex: -1,
    draggingPointerId: null,

    lockProgress: 0, // 0..1
    heat: 0, // 0..1
    coreLockTime: 0,
    totalLockTime: 0,
    sectorElapsed: 0,
    everLockedOnce: false,
    everAdjustedOnce: false,

    dampCooldown: 0,
    dampMaxCooldown: 7.5,
    dampActiveTimer: 0,

    clearTimer: 0,
    invulnTimer: 0,
    flashAlpha: 0,
    flashColor: "#22d3ee",
    shakeTime: 0,
    shakeMag: 0,

    simTime: 0,
    waveHistory: [],
    particles: [],
    callouts: [],
    arcs: [],
    electrons: [],
    keys: new Set(),

    // Responsive viewport, dimensions & scaling metrics
    width: GAME_CONFIG.BASE_WIDTH,
    height: GAME_CONFIG.BASE_HEIGHT,
    dpr: 1,
    viewport: {
      cssW: GAME_CONFIG.BASE_WIDTH,
      cssH: GAME_CONFIG.BASE_HEIGHT,
      scale: 1,
      aspect: GAME_CONFIG.BASE_WIDTH / GAME_CONFIG.BASE_HEIGHT,
      isCompact: false,
      isPortrait: false,
      isUltrawide: false,
    },
    loop: {
      accumulator: 0,
      lastTs: 0,
      fps: 60,
      rafId: 0,
    },
    chassis: { x: 40, y: 20, w: 1200, h: 680 },
    meterRects: [],
    scopeRect: { x: 0, y: 0, w: 0, h: 0 },
    lockRing: { x: 0, y: 0, r: 44 },
    heatBar: { x: 0, y: 0, w: 0, h: 12 },
    coilRects: [],
    chassisCache: null,
    chassisCacheW: 0,
    chassisCacheH: 0,
  };

  // Load mute preference
  const savedMute = localStorage.getItem(STORAGE_KEY_MUTE) === "1";
  audio.setMuted(savedMute);
  updateSoundIcon();

  // ── Helpers for UI Sync ───────────────────────────────────────────────────
  function updateSoundIcon() {
    dom.soundIcon.src = audio.muted ? "assets/icon-sound-off.svg" : "assets/icon-sound-on.svg";
  }

  function getConveyorSpeed() {
    if (state.phase === "paused" || state.phase === "gameover") return 0;
    if (state.coils.length === 0) return 1.0;
    const avgNormR =
      state.coils.reduce((acc, c) => {
        const span = Math.max(0.001, c.cfg.maxR - c.cfg.minR);
        return acc + clamp((c.resistance - c.cfg.minR) / span, 0, 1);
      }, 0) / state.coils.length;
    // Consistent inverse-resistance formula: min Ω -> 2.20×, max Ω -> 0.50×
    return clamp(2.2 - avgNormR * 1.7, 0.5, 2.2);
  }

  const lastHud = { score: "", streak: "", level: "", ohms: "", conv: "", status: "" };
  function updateHUD() {
    const scoreStr = state.score.toLocaleString();
    if (scoreStr !== lastHud.score) {
      lastHud.score = scoreStr;
      dom.scoreValue.textContent = scoreStr;
    }
    const streakStr = `×${state.streak}`;
    if (streakStr !== lastHud.streak) {
      lastHud.streak = streakStr;
      dom.streakValue.textContent = streakStr;
      dom.streakCard.classList.toggle("is-hot", state.streak >= 2);
    }

    if (state.level) {
      const lvlStr = pad2(state.level.number);
      if (lvlStr !== lastHud.level) {
        lastHud.level = lvlStr;
        dom.sectorPill.textContent = `SECTOR ${lvlStr} · ${state.level.name}`;
        dom.levelValue.textContent = lvlStr;
      }
    }

    const totalOhms = state.coils.reduce((sum, c) => sum + c.resistance, 0);
    const ohmsStr = `${fmt1(totalOhms)} Ω`;
    if (ohmsStr !== lastHud.ohms) {
      lastHud.ohms = ohmsStr;
      dom.resistanceValue.textContent = ohmsStr;
    }

    const convStr = `${getConveyorSpeed().toFixed(2)}×`;
    if (convStr !== lastHud.conv) {
      lastHud.conv = convStr;
      dom.conveyorValue.textContent = convStr;
    }

    const allSweet = state.rails.length > 0 && state.rails.every((r) => r.inSweet);
    const allCore = state.rails.length > 0 && state.rails.every((r) => r.inCore);
    const anyOverload = state.rails.some((r) => r.inOverload);

    let statusText = "STANDBY";
    if (state.phase === "paused") statusText = "PAUSED";
    else if (state.phase === "clearing") statusText = "CLEARED";
    else if (state.phase === "gameover") statusText = "TRIPPED";
    else if (state.phase === "playing") {
      if (anyOverload) statusText = "OVERLOAD";
      else if (allCore) statusText = "CORE LOCK";
      else if (allSweet) statusText = "LOCKING";
      else statusText = "TUNING";
    }
    if (statusText !== lastHud.status) {
      lastHud.status = statusText;
      dom.statusValue.textContent = statusText;
      dom.statusCard.classList.toggle("is-locking", state.phase === "playing" && allSweet && !allCore && !anyOverload);
      dom.statusCard.classList.toggle("is-core", state.phase === "playing" && allCore && !anyOverload);
      dom.statusCard.classList.toggle("is-overload", state.phase === "playing" && anyOverload);
    }

    dom.fuseBulbs.forEach((bulb, idx) => {
      bulb.classList.remove("is-active", "is-blown", "is-zen");
      if (state.mode === "zen") {
        bulb.classList.add("is-zen");
      } else if (idx < state.fuses) {
        bulb.classList.add("is-active");
      } else {
        bulb.classList.add("is-blown");
      }
    });

    const dampRatio = state.dampCooldown <= 0 ? 1 : 1 - state.dampCooldown / state.dampMaxCooldown;
    dom.dampFill.style.transform = `scaleX(${clamp(dampRatio, 0, 1)})`;
    dom.dampBtn.classList.toggle("is-ready", state.dampCooldown <= 0 && state.phase === "playing");
    dom.dampBtn.classList.toggle("is-firing", state.dampActiveTimer > 0);
    dom.dampBtn.disabled = state.phase !== "playing" || state.dampCooldown > 0;

    dom.titleBestBadge.textContent = `BEST ${state.bestScore.toLocaleString()}`;
  }

  // ── Load Sector ───────────────────────────────────────────────────────────
  function loadSector(num, resetProgress = false) {
    state.sectorNum = num;
    state.level = buildHandcraftedLevel(num);
    state.rails = [];
    state.coils = [];
    state.lockProgress = 0;
    state.heat = resetProgress ? 0 : Math.max(0, state.heat * 0.25);
    state.coreLockTime = 0;
    state.totalLockTime = 0;
    state.sectorElapsed = 0;
    state.clearTimer = 0;
    state.draggingCoilIndex = -1;
    state.draggingPointerId = null;
    state.activeCoilIndex = 0;
    state.waveHistory = [];
    state.arcs = [];

    for (const rCfg of state.level.rails) {
      const rail = {
        cfg: rCfg,
        voltage: rCfg.baseV,
        totalR: rCfg.rFixed,
        current: 0,
        needleAmps: 0,
        needleVel: 0,
        targetCenter: rCfg.targetBase,
        inSweet: false,
        inCore: false,
        inOverload: false,
        surgeGlow: 0,
        coils: [],
      };

      for (const cCfg of rCfg.coils) {
        const coil = {
          cfg: cCfg,
          rail,
          t: cCfg.startT, // 0..1 wiper position along resistance coil
          visualT: cCfg.startT,
          resistance: lerp(cCfg.minR, cCfg.maxR, cCfg.startT),
          glow: 0.2,
          lastDetentStep: Math.round(cCfg.startT * 24),
        };
        rail.coils.push(coil);
        state.coils.push(coil);
      }

      // Compute initial current immediately
      rail.totalR = rCfg.rFixed + rail.coils.reduce((s, c) => s + c.resistance, 0);
      rail.current = rail.voltage / rail.totalR;
      rail.needleAmps = rail.current;
      state.rails.push(rail);
    }

    // Seed animated electron pulses along busbars
    state.electrons = [];
    for (let i = 0; i < state.rails.length; i++) {
      const count = 18;
      for (let j = 0; j < count; j++) {
        state.electrons.push({
          railIndex: i,
          s: j / count,
        });
      }
    }

    computeLayout();
    updateHUD();
  }

  // ── Flow Control ──────────────────────────────────────────────────────────
  function startNewRun(modeOverride) {
    audio.unlock();
    audio.playSwitch();
    if (modeOverride) state.mode = modeOverride;
    state.score = 0;
    state.streak = 1;
    state.peakStreak = 1;
    state.fuses = state.maxFuses;
    state.heat = 0;
    state.dampCooldown = 0;
    state.dampActiveTimer = 0;
    state.invulnTimer = 0;
    state.everLockedOnce = false;
    state.everAdjustedOnce = false;
    state.particles = [];
    state.callouts = [];
    mineBg.reset();

    dom.titleOverlay.hidden = true;
    dom.pauseOverlay.hidden = true;
    dom.gameOverOverlay.hidden = true;
    dom.clearBanner.hidden = true;

    state.phase = "playing";
    loadSector(1, true);
    triggerFlash("#3b82f6", 0.22);
  }

  function returnToTitle() {
    audio.playSwitch();
    state.phase = "title";
    dom.titleOverlay.hidden = false;
    dom.pauseOverlay.hidden = true;
    dom.gameOverOverlay.hidden = true;
    dom.clearBanner.hidden = true;
    loadSector(1, true);
  }

  function togglePause() {
    if (state.phase === "playing") {
      state.phase = "paused";
      dom.pauseOverlay.hidden = false;
      audio.playSwitch();
    } else if (state.phase === "paused") {
      state.phase = "playing";
      dom.pauseOverlay.hidden = true;
      audio.playSwitch();
    }
  }

  function triggerDamp() {
    if (state.phase !== "playing" || state.dampCooldown > 0) return;
    audio.unlock();
    audio.playVent();
    state.dampCooldown = state.dampMaxCooldown;
    state.dampActiveTimer = 3.2;
    state.heat = Math.max(0, state.heat - 0.38);
    triggerFlash("#22d3ee", 0.28);
    addShake(0.22, 4);

    // Burst cooling mist particles around all coils
    for (const rect of state.coilRects) {
      for (let i = 0; i < 16; i++) {
        const angle = -Math.PI + Math.random() * Math.PI * 2;
        const speed = 50 + Math.random() * 140;
        state.particles.push({
          x: rect.x + rect.w * Math.random(),
          y: rect.y + rect.h * 0.5,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 30,
          life: 0.45 + Math.random() * 0.35,
          maxLife: 0.8,
          r: 2.5 + Math.random() * 3,
          color: Math.random() > 0.3 ? "#67e8f9" : "#93c5fd",
        });
      }
    }

    spawnCallout(state.lockRing.x, state.lockRing.y - 54, "SHUNT DAMPED", "#67e8f9");
    updateHUD();
  }

  function completeSector() {
    state.phase = "clearing";
    state.clearTimer = 2.6;
    audio.playSectorClear();
    triggerFlash("#22d3ee", 0.36);
    addShake(0.24, 5);

    const precisionRatio = state.totalLockTime > 0 ? state.coreLockTime / state.totalLockTime : 0;
    const speedBonus = Math.round(clamp(1 - state.sectorElapsed / 28, 0, 1) * 320);
    const coreBonus = Math.round(precisionRatio * 360);
    const gained = Math.round((state.level.baseScore + speedBonus + coreBonus) * (1 + (state.streak - 1) * 0.25));
    state.score += gained;

    let rank = "B";
    if (precisionRatio >= 0.55 || state.sectorElapsed <= state.level.holdTime + 3.2) rank = "S";
    else if (precisionRatio >= 0.28 || state.sectorElapsed <= state.level.holdTime + 6.5) rank = "A";

    state.streak = Math.min(8, state.streak + 1);
    state.peakStreak = Math.max(state.peakStreak, state.streak);

    if (state.mode === "standard" && state.score > state.bestScore) {
      state.bestScore = state.score;
      localStorage.setItem(STORAGE_KEY_BEST, String(state.bestScore));
    }
    if (state.sectorNum > state.bestSector) {
      state.bestSector = state.sectorNum;
      localStorage.setItem(STORAGE_KEY_SECTOR, String(state.bestSector));
    }

    // Celebrate with cobalt & brass sparks
    for (let i = 0; i < 48; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = 80 + Math.random() * 240;
      state.particles.push({
        x: state.lockRing.x,
        y: state.lockRing.y,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd,
        life: 0.55 + Math.random() * 0.55,
        maxLife: 1.1,
        r: 2 + Math.random() * 3.5,
        color: i % 3 === 0 ? "#fcd34d" : i % 2 === 0 ? "#22d3ee" : "#60a5fa",
      });
    }

    dom.clearRank.textContent = rank;
    dom.clearKicker.textContent = `SECTOR ${pad2(state.level.number)} STABILIZED`;
    dom.clearStats.textContent = `+${gained.toLocaleString()} PTS · ${Math.round(precisionRatio * 100)}% CORE LOCK`;
    dom.nextSectorBtn.textContent = `NEXT: LEVEL ${pad2(state.level.number + 1)} ›`;
    dom.clearBanner.hidden = false;
    updateHUD();
  }

  function advanceSector() {
    if (state.phase !== "clearing") return;
    dom.clearBanner.hidden = true;
    state.phase = "playing";
    state.dampCooldown = Math.max(0, state.dampCooldown - 2.5);
    loadSector(state.sectorNum + 1, false);
    audio.playSwitch();
  }

  function tripFuse() {
    if (state.mode === "zen" || state.invulnTimer > 0) {
      state.heat = 0.72;
      return;
    }

    audio.playFuseBlow();
    state.fuses -= 1;
    state.streak = 1;
    state.heat = 0;
    state.lockProgress = Math.max(0, state.lockProgress - 0.35);
    state.invulnTimer = 2.0;
    triggerFlash("#f43f5e", 0.52);
    addShake(0.45, 11);

    // Push wipers slightly higher resistance to recover safely
    for (const coil of state.coils) {
      coil.t = Math.max(coil.t, 0.72);
    }

    // Burst red-amber overload sparks
    for (const rect of state.coilRects) {
      for (let i = 0; i < 24; i++) {
        const a = Math.random() * Math.PI * 2;
        const spd = 70 + Math.random() * 260;
        state.particles.push({
          x: rect.x + rect.w * Math.random(),
          y: rect.y + rect.h * 0.45,
          vx: Math.cos(a) * spd,
          vy: Math.sin(a) * spd - 60,
          life: 0.45 + Math.random() * 0.45,
          maxLife: 0.9,
          r: 2 + Math.random() * 3.5,
          color: i % 2 === 0 ? "#fb7185" : "#fcd34d",
        });
      }
    }

    spawnCallout(state.lockRing.x, state.lockRing.y - 40, "FUSE BLOWN!", "#fb7185");

    if (state.fuses <= 0) {
      state.phase = "gameover";
      const isNewBest = state.score > 0 && state.score >= state.bestScore;
      if (state.score > state.bestScore) {
        state.bestScore = state.score;
        localStorage.setItem(STORAGE_KEY_BEST, String(state.bestScore));
      }
      dom.finalScore.textContent = state.score.toLocaleString();
      dom.finalBest.textContent = state.bestScore.toLocaleString();
      dom.finalSector.textContent = pad2(state.sectorNum);
      dom.finalChain.textContent = `×${state.peakStreak}`;
      dom.newBestPill.hidden = !isNewBest;
      dom.gameOverOverlay.hidden = false;
    }

    updateHUD();
  }

  function triggerFlash(color, alpha) {
    state.flashColor = color;
    state.flashAlpha = Math.max(state.flashAlpha, alpha);
  }

  function addShake(time, mag) {
    state.shakeTime = Math.max(state.shakeTime, time);
    state.shakeMag = Math.max(state.shakeMag, mag);
  }

  function spawnCallout(x, y, text, color) {
    state.callouts.push({ x, y, text, color, life: 1.05, maxLife: 1.05 });
  }

  // ── Responsive Layout & Scaling Engine ────────────────────────────────────
  function computeLayout() {
    const rect = dom.stage.getBoundingClientRect();
    state.width = Math.max(GAME_CONFIG.MIN_WIDTH, rect.width);
    state.height = Math.max(GAME_CONFIG.MIN_HEIGHT, rect.height);
    state.dpr = Math.min(window.devicePixelRatio || 1, GAME_CONFIG.MAX_DPR);

    // Update explicit viewport scaling descriptor relative to base 1280×720 space
    const aspect = state.width / state.height;
    const scale = Math.min(state.width / GAME_CONFIG.BASE_WIDTH, state.height / GAME_CONFIG.BASE_HEIGHT);
    state.viewport = {
      cssW: state.width,
      cssH: state.height,
      scale,
      aspect,
      isCompact: state.width < 720,
      isPortrait: aspect < 0.9,
      isUltrawide: aspect > 2.05,
    };

    dom.canvas.width = Math.round(state.width * state.dpr);
    dom.canvas.height = Math.round(state.height * state.dpr);
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);

    // Rebuild underground cobalt mine cached rock layers to match viewport
    mineBg.resize(state.width, state.height, state.dpr);

    const compact = state.viewport.isCompact;
    // Leave generous side margins on desktop so the glowing mine walls, crystals & beams frame the bench
    const padX = compact ? clamp(state.width * 0.04, 12, 24) : clamp(state.width * 0.095, 72, 165);
    const padTop = compact ? 18 : clamp(state.height * 0.06, 30, 52);
    const padBot = compact ? 22 : clamp(state.height * 0.075, 44, 64);

    const maxW = Math.min(GAME_CONFIG.CHASSIS_MAX_WIDTH, Math.max(290, state.width - padX * 2));
    const maxH = Math.max(300, state.height - padTop - padBot);
    state.chassis = {
      x: (state.width - maxW) * 0.5,
      y: padTop + (state.height - padTop - padBot - maxH) * 0.5,
      w: maxW,
      h: maxH,
    };

    const innerPad = compact ? 14 : 26;
    const innerX = state.chassis.x + innerPad;
    const innerW = state.chassis.w - innerPad * 2;
    const innerY = state.chassis.y + (compact ? 14 : 22);
    const innerH = state.chassis.h - (compact ? 26 : 38);

    // Top zone: Analog Meter(s) + Center Lock Ring
    const railCount = Math.max(1, state.rails.length);
    const meterZoneH = clamp(innerH * (compact ? 0.36 : 0.42), 140, 260);
    state.meterRects = [];

    if (railCount === 1) {
      const ringR = clamp(meterZoneH * 0.25, 36, 56);
      const meterW = Math.min(innerW * (compact ? 0.62 : 0.68), 540);
      const gap = compact ? 18 : 34;
      const groupW = meterW + gap + ringR * 2.2;
      const startX = innerX + (innerW - groupW) * 0.5;
      state.meterRects.push({
        x: startX,
        y: innerY,
        w: meterW,
        h: meterZoneH,
      });
      state.lockRing = {
        x: startX + meterW + gap + ringR * 1.1,
        y: innerY + meterZoneH * 0.5,
        r: ringR,
      };
    } else {
      const ringR = clamp(meterZoneH * 0.22, 32, 48);
      const gap = compact ? 12 : 22;
      const meterW = (innerW - ringR * 2.35 - gap * 2) * 0.5;
      state.meterRects.push({
        x: innerX,
        y: innerY,
        w: meterW,
        h: meterZoneH,
      });
      state.lockRing = {
        x: innerX + meterW + gap + ringR * 1.175,
        y: innerY + meterZoneH * 0.5,
        r: ringR,
      };
      state.meterRects.push({
        x: innerX + meterW + gap * 2 + ringR * 2.35,
        y: innerY,
        w: meterW,
        h: meterZoneH,
      });
    }

    // Middle strip: Oscilloscope waveform + Thermal Integrity bar
    const midY = innerY + meterZoneH + (compact ? 10 : 14);
    const scopeH = clamp(innerH * 0.11, 34, 54);
    state.scopeRect = {
      x: innerX,
      y: midY,
      w: innerW * (compact ? 0.56 : 0.62),
      h: scopeH,
    };
    const heatX = state.scopeRect.x + state.scopeRect.w + (compact ? 10 : 18);
    const heatW = innerX + innerW - heatX;
    state.heatBar = {
      x: heatX,
      y: midY + scopeH * 0.5 - 6,
      w: heatW,
      h: 12,
      containerY: midY,
      containerH: scopeH,
    };

    // Bottom zone: Interactive Cobalt Rheostat Coil(s)
    const coilTop = midY + scopeH + (compact ? 16 : 24);
    const coilZoneH = Math.max(110, innerY + innerH - coilTop);
    const coilCount = Math.max(1, state.coils.length);
    const coilGap = compact ? 14 : 20;
    const singleCoilH = Math.min(112, (coilZoneH - coilGap * (coilCount - 1)) / coilCount);
    const totalCoilsH = singleCoilH * coilCount + coilGap * (coilCount - 1);
    const firstCoilY = coilTop + (coilZoneH - totalCoilsH) * 0.5;

    state.coilRects = [];
    for (let i = 0; i < coilCount; i++) {
      const marginX = coilCount === 1 ? innerW * 0.04 : 0;
      const x = innerX + marginX;
      const w = innerW - marginX * 2;
      const y = firstCoilY + i * (singleCoilH + coilGap);
      const trackPad = clamp(w * 0.09, 44, 78);
      state.coilRects.push({
        x,
        y,
        w,
        h: singleCoilH,
        trackX: x + trackPad,
        trackW: Math.max(120, w - trackPad * 2),
        trackY: y + singleCoilH * 0.56,
      });
    }

    // Invalidate cached chassis texture
    state.chassisCache = null;
  }

  function ensureChassisCache() {
    if (
      state.chassisCache &&
      state.chassisCacheW === Math.round(state.width) &&
      state.chassisCacheH === Math.round(state.height)
    ) {
      return;
    }

    const off = document.createElement("canvas");
    off.width = Math.round(state.width * state.dpr);
    off.height = Math.round(state.height * state.dpr);
    const octx = off.getContext("2d");
    octx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);

    const c = state.chassis;
    // Outer chassis shadow
    octx.save();
    octx.shadowColor = "rgba(0, 0, 0, 0.55)";
    octx.shadowBlur = 32;
    octx.shadowOffsetY = 12;
    roundRect(octx, c.x, c.y, c.w, c.h, 20);
    const bgGrad = octx.createLinearGradient(c.x, c.y, c.x, c.y + c.h);
    bgGrad.addColorStop(0, "rgba(16, 28, 52, 0.84)");
    bgGrad.addColorStop(0.45, "rgba(10, 20, 38, 0.82)");
    bgGrad.addColorStop(1, "rgba(6, 13, 27, 0.88)");
    octx.fillStyle = bgGrad;
    octx.fill();
    octx.restore();

    // Brushed metal horizontal lines inside chassis
    octx.save();
    roundRect(octx, c.x, c.y, c.w, c.h, 20);
    octx.clip();
    octx.strokeStyle = "rgba(148, 163, 184, 0.032)";
    octx.lineWidth = 1;
    for (let y = c.y; y < c.y + c.h; y += 3) {
      octx.beginPath();
      octx.moveTo(c.x, y + 0.5);
      octx.lineTo(c.x + c.w, y + 0.5);
      octx.stroke();
    }
    // Subtle top cobalt highlight rim
    const topGlow = octx.createRadialGradient(c.x + c.w * 0.5, c.y, 20, c.x + c.w * 0.5, c.y, c.w * 0.6);
    topGlow.addColorStop(0, "rgba(59, 130, 246, 0.14)");
    topGlow.addColorStop(1, "rgba(59, 130, 246, 0)");
    octx.fillStyle = topGlow;
    octx.fillRect(c.x, c.y, c.w, c.h * 0.5);
    octx.restore();

    // Beveled metallic border
    roundRect(octx, c.x + 0.5, c.y + 0.5, c.w - 1, c.h - 1, 20);
    octx.strokeStyle = "rgba(96, 165, 250, 0.28)";
    octx.lineWidth = 1.5;
    octx.stroke();

    roundRect(octx, c.x + 4, c.y + 4, c.w - 8, c.h - 8, 16);
    octx.strokeStyle = "rgba(255, 255, 255, 0.04)";
    octx.lineWidth = 1;
    octx.stroke();

    // Corner brass hex bolts
    const boltOff = 18;
    const bolts = [
      [c.x + boltOff, c.y + boltOff],
      [c.x + c.w - boltOff, c.y + boltOff],
      [c.x + boltOff, c.y + c.h - boltOff],
      [c.x + c.w - boltOff, c.y + c.h - boltOff],
    ];
    for (const [bx, by] of bolts) {
      drawScrew(octx, bx, by, 5.5);
    }

    state.chassisCache = off;
    state.chassisCacheW = Math.round(state.width);
    state.chassisCacheH = Math.round(state.height);
  }

  function drawScrew(g, x, y, r) {
    g.save();
    const grad = g.createRadialGradient(x - r * 0.3, y - r * 0.3, 0.5, x, y, r);
    grad.addColorStop(0, "#64748b");
    grad.addColorStop(0.65, "#334155");
    grad.addColorStop(1, "#0f172a");
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fillStyle = grad;
    g.fill();
    g.strokeStyle = "rgba(15, 23, 42, 0.9)";
    g.lineWidth = 1;
    g.stroke();

    g.beginPath();
    g.moveTo(x - r * 0.55, y - r * 0.3);
    g.lineTo(x + r * 0.55, y + r * 0.3);
    g.strokeStyle = "rgba(15, 23, 42, 0.78)";
    g.lineWidth = 1.4;
    g.stroke();
    g.restore();
  }

  function roundRect(g, x, y, w, h, r) {
    const rr = Math.min(r, w * 0.5, h * 0.5);
    g.beginPath();
    g.moveTo(x + rr, y);
    g.arcTo(x + w, y, x + w, y + h, rr);
    g.arcTo(x + w, y + h, x, y + h, rr);
    g.arcTo(x, y + h, x, y, rr);
    g.arcTo(x, y, x + w, y, rr);
    g.closePath();
  }

  // ── Input Handling ────────────────────────────────────────────────────────
  function getPointerPos(e) {
    const rect = dom.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  function hitTestCoil(px, py) {
    for (let i = 0; i < state.coilRects.length; i++) {
      const r = state.coilRects[i];
      if (px >= r.x - 10 && px <= r.x + r.w + 10 && py >= r.y - 8 && py <= r.y + r.h + 8) {
        return i;
      }
    }
    return -1;
  }

  function setCoilT(index, newT, playSound = true) {
    const coil = state.coils[index];
    if (!coil) return;
    const clamped = clamp(newT, 0, 1);
    if (Math.abs(clamped - coil.t) < 0.0001) return;
    coil.t = clamped;
    if (state.phase === "playing") state.everAdjustedOnce = true;
    const step = Math.round(coil.t * 26);
    if (playSound && step !== coil.lastDetentStep) {
      coil.lastDetentStep = step;
      audio.playDetent(coil.t);
    }
  }

  function getCoilStepButtons(r) {
    const bw = 24;
    const bh = 20;
    const y = r.y + 6;
    const plusX = r.x + r.w - 14 - bw;
    const minusX = plusX - 6 - bw;
    return {
      minus: { x: minusX, y, w: bw, h: bh },
      plus: { x: plusX, y, w: bw, h: bh },
    };
  }

  dom.canvas.addEventListener("pointerdown", (e) => {
    if (state.phase !== "playing") return;
    audio.unlock();
    const pos = getPointerPos(e);
    const idx = hitTestCoil(pos.x, pos.y);
    if (idx !== -1) {
      state.activeCoilIndex = idx;
      const r = state.coilRects[idx];
      const btns = getCoilStepButtons(r);
      const step = e.shiftKey ? 0.02 : 0.05;

      if (pos.x >= btns.minus.x && pos.x <= btns.minus.x + btns.minus.w && pos.y >= btns.minus.y && pos.y <= btns.minus.y + btns.minus.h) {
        setCoilT(idx, state.coils[idx].t - step, true);
        return;
      }
      if (pos.x >= btns.plus.x && pos.x <= btns.plus.x + btns.plus.w && pos.y >= btns.plus.y && pos.y <= btns.plus.y + btns.plus.h) {
        setCoilT(idx, state.coils[idx].t + step, true);
        return;
      }

      state.draggingCoilIndex = idx;
      state.draggingPointerId = e.pointerId;
      dom.canvas.setPointerCapture(e.pointerId);
      setCoilT(idx, (pos.x - r.trackX) / r.trackW, true);
      dom.canvas.style.cursor = "grabbing";
    }
  });

  dom.canvas.addEventListener("pointermove", (e) => {
    const pos = getPointerPos(e);
    // Subtle subterranean parallax follows cursor/touch smoothly
    mineBg.setPointerParallax((pos.x / state.width) * 2 - 1, (pos.y / state.height) * 2 - 1);

    if (state.draggingCoilIndex !== -1 && e.pointerId === state.draggingPointerId) {
      const r = state.coilRects[state.draggingCoilIndex];
      setCoilT(state.draggingCoilIndex, (pos.x - r.trackX) / r.trackW, true);
      return;
    }

    if (state.phase !== "playing") {
      state.hoveredCoilIndex = -1;
      dom.canvas.style.cursor = "default";
      return;
    }
    const idx = hitTestCoil(pos.x, pos.y);
    state.hoveredCoilIndex = idx;
    dom.canvas.style.cursor = idx !== -1 ? "grab" : "default";
  });

  function endDrag(e) {
    if (state.draggingCoilIndex !== -1 && (!e || e.pointerId === state.draggingPointerId)) {
      state.draggingCoilIndex = -1;
      state.draggingPointerId = null;
      dom.canvas.style.cursor = state.hoveredCoilIndex !== -1 ? "grab" : "default";
    }
  }

  dom.canvas.addEventListener("pointerup", endDrag);
  dom.canvas.addEventListener("pointercancel", endDrag);
  dom.canvas.addEventListener("pointerleave", () => {
    mineBg.setPointerParallax(0, 0);
  });

  dom.canvas.addEventListener(
    "wheel",
    (e) => {
      if (state.phase !== "playing") return;
      e.preventDefault();
      audio.unlock();
      const pos = getPointerPos(e);
      const hit = hitTestCoil(pos.x, pos.y);
      const idx = hit !== -1 ? hit : state.activeCoilIndex;
      if (hit !== -1) state.activeCoilIndex = hit;
      const step = e.shiftKey ? 0.012 : 0.032;
      const dir = e.deltaY > 0 ? 1 : -1;
      setCoilT(idx, state.coils[idx].t + dir * step, true);
    },
    { passive: false }
  );

  window.addEventListener("keydown", (e) => {
    if (e.code === "KeyH") {
      e.preventDefault();
      toggleHelp();
      return;
    }

    if (e.code === "KeyM") {
      audio.unlock();
      audio.setMuted(!audio.muted);
      localStorage.setItem(STORAGE_KEY_MUTE, audio.muted ? "1" : "0");
      updateSoundIcon();
      return;
    }

    if (e.code === "KeyP" || e.code === "Escape") {
      if (state.phase === "playing" || state.phase === "paused") {
        e.preventDefault();
        togglePause();
      }
      return;
    }

    if (e.code === "KeyR" && (state.phase === "playing" || state.phase === "paused" || state.phase === "gameover")) {
      e.preventDefault();
      startNewRun();
      return;
    }

    if (state.phase === "title" && (e.code === "Enter" || e.code === "Space")) {
      e.preventDefault();
      startNewRun();
      return;
    }

    if (state.phase === "clearing" && (e.code === "Enter" || e.code === "Space")) {
      e.preventDefault();
      advanceSector();
      return;
    }

    if (state.phase !== "playing") return;

    if (e.code === "Space") {
      e.preventDefault();
      triggerDamp();
      return;
    }

    if (e.code === "Digit1" && state.coils[0]) {
      state.activeCoilIndex = 0;
      audio.playDetent(0.3);
    } else if (e.code === "Digit2" && state.coils[1]) {
      state.activeCoilIndex = 1;
      audio.playDetent(0.5);
    } else if (e.code === "Digit3" && state.coils[2]) {
      state.activeCoilIndex = 2;
      audio.playDetent(0.7);
    } else if (e.code === "ArrowUp" || e.code === "KeyW") {
      e.preventDefault();
      if (state.coils.length > 1) {
        state.activeCoilIndex = (state.activeCoilIndex - 1 + state.coils.length) % state.coils.length;
        audio.playDetent(0.4);
      }
    } else if (e.code === "ArrowDown" || e.code === "KeyS" || e.code === "Tab") {
      e.preventDefault();
      if (state.coils.length > 1) {
        state.activeCoilIndex = (state.activeCoilIndex + 1) % state.coils.length;
        audio.playDetent(0.6);
      }
    }

    state.keys.add(e.code);
  });

  window.addEventListener("keyup", (e) => {
    state.keys.delete(e.code);
  });

  // UI Button Listeners
  dom.modeStandard.addEventListener("click", () => {
    state.mode = "standard";
    dom.modeStandard.classList.add("is-selected");
    dom.modeZen.classList.remove("is-selected");
    audio.unlock();
    audio.playDetent(0.45);
    updateHUD();
  });

  dom.modeZen.addEventListener("click", () => {
    state.mode = "zen";
    dom.modeZen.classList.add("is-selected");
    dom.modeStandard.classList.remove("is-selected");
    audio.unlock();
    audio.playDetent(0.65);
    updateHUD();
  });

  function toggleHelp(force) {
    const show = typeof force === "boolean" ? force : dom.helpOverlay.hidden;
    dom.helpOverlay.hidden = !show;
    audio.playSwitch();
  }

  dom.helpBtn.addEventListener("click", () => toggleHelp());
  dom.titleHelpBtn.addEventListener("click", () => toggleHelp(true));
  dom.closeHelpBtn.addEventListener("click", () => toggleHelp(false));
  dom.startBtn.addEventListener("click", () => startNewRun());
  dom.resumeBtn.addEventListener("click", () => togglePause());
  dom.pauseBtn.addEventListener("click", () => togglePause());
  dom.pauseRestartBtn.addEventListener("click", () => startNewRun());
  dom.restartBtn.addEventListener("click", () => startNewRun());
  dom.retryBtn.addEventListener("click", () => startNewRun());
  dom.pauseMenuBtn.addEventListener("click", () => returnToTitle());
  dom.gameOverMenuBtn.addEventListener("click", () => returnToTitle());
  dom.nextSectorBtn.addEventListener("click", () => advanceSector());
  dom.dampBtn.addEventListener("click", () => triggerDamp());

  dom.soundBtn.addEventListener("click", () => {
    audio.unlock();
    audio.setMuted(!audio.muted);
    localStorage.setItem(STORAGE_KEY_MUTE, audio.muted ? "1" : "0");
    updateSoundIcon();
  });

  window.addEventListener("resize", () => computeLayout());
  window.addEventListener("orientationchange", () => computeLayout());
  if (typeof ResizeObserver !== "undefined") {
    const stageObserver = new ResizeObserver(() => computeLayout());
    stageObserver.observe(dom.stage);
  }

  // ── Simulation Step ───────────────────────────────────────────────────────
  function updateSimulation(dt) {
    state.simTime += dt;

    if (state.phase === "paused") {
      audio.updateContinuous(false, 0, 0, false, false);
      return;
    }

    // Keyboard fine/normal slider control
    if (state.phase === "playing") {
      const activeCoil = state.coils[state.activeCoilIndex];
      if (activeCoil) {
        let dir = 0;
        if (state.keys.has("ArrowLeft") || state.keys.has("KeyA")) dir -= 1;
        if (state.keys.has("ArrowRight") || state.keys.has("KeyD")) dir += 1;
        if (dir !== 0) {
          const fine = state.keys.has("ShiftLeft") || state.keys.has("ShiftRight");
          const speed = fine ? 0.16 : 0.58;
          setCoilT(state.activeCoilIndex, activeCoil.t + dir * speed * dt, true);
        }
      }

      state.sectorElapsed += dt;
      if (state.dampCooldown > 0) state.dampCooldown = Math.max(0, state.dampCooldown - dt);
      if (state.dampActiveTimer > 0) state.dampActiveTimer = Math.max(0, state.dampActiveTimer - dt);
      if (state.invulnTimer > 0) state.invulnTimer = Math.max(0, state.invulnTimer - dt);
    }

    if (state.phase === "clearing") {
      state.clearTimer -= dt;
      if (state.clearTimer <= 0) {
        advanceSector();
      }
    }

    // Gentle living demo animation on title screen
    if (state.phase === "title" && state.coils.length > 0) {
      state.coils[0].t = 0.42 + Math.sin(state.simTime * 0.65) * 0.18;
    }

    // Update rails using real Ohm's Law: I = V / R_total
    const dampScale = state.dampActiveTimer > 0 ? 0.18 : 1.0;
    let allSweet = true;
    let allCore = true;
    let anySweet = false;
    let anyOverload = false;
    let maxCurrentNorm = 0;

    for (let i = 0; i < state.rails.length; i++) {
      const rail = state.rails[i];
      const cfg = rail.cfg;

      // Smooth dynamo voltage drift + optional surge pulse + magnetic ore tremor ripple
      const tremorRipple =
        state.sectorNum >= 2
          ? mineBg.tremor.strength * mineBg.tremor.dir * 2.6 * dampScale
          : mineBg.tremor.strength * mineBg.tremor.dir * 0.9 * dampScale;
      const drift = cfg.driftAmp * Math.sin(state.simTime * cfg.driftSpeed + (cfg.phase || 0)) * dampScale;
      let surge = 0;
      if (cfg.surgeAmp > 0 && cfg.surgePeriod > 0) {
        const cycle = ((state.simTime + (cfg.surgePhase || 0)) % cfg.surgePeriod) / cfg.surgePeriod;
        // Sharp rise, rounded plateau, smooth fall
        if (cycle > 0.66 && cycle < 0.94) {
          const p = (cycle - 0.66) / 0.28;
          surge = cfg.surgeAmp * Math.sin(p * Math.PI) * dampScale;
        }
      }
      rail.surgeGlow = lerp(rail.surgeGlow, surge > 0.5 ? clamp(surge / Math.max(1, cfg.surgeAmp), 0, 1) : 0, 1 - Math.exp(-8 * dt));
      rail.voltage = Math.max(6, cfg.baseV + drift + surge + tremorRipple);

      // Update target drift window
      if (cfg.targetDriftAmp > 0) {
        rail.targetCenter =
          cfg.targetBase +
          Math.sin(state.simTime * cfg.targetDriftSpeed + (cfg.targetPhase || 0)) * cfg.targetDriftAmp * (state.dampActiveTimer > 0 ? 0.25 : 1);
      } else {
        rail.targetCenter = cfg.targetBase;
      }

      // Compute resistance & Ohm's Law current
      let sumR = cfg.rFixed;
      for (const coil of rail.coils) {
        coil.visualT = lerp(coil.visualT, coil.t, 1 - Math.exp(-24 * dt));
        coil.resistance = lerp(coil.cfg.minR, coil.cfg.maxR, coil.t);
        sumR += coil.resistance;
      }
      rail.totalR = sumR;
      rail.current = rail.voltage / rail.totalR;

      // Spring-damped analog needle physics
      const stiffness = 62;
      const damping = 11.5;
      const accel = (rail.current - rail.needleAmps) * stiffness - rail.needleVel * damping;
      rail.needleVel += accel * dt;
      rail.needleAmps = clamp(rail.needleAmps + rail.needleVel * dt, 0, cfg.maxAmps * 1.06);

      const err = Math.abs(rail.current - rail.targetCenter);
      rail.inSweet = err <= cfg.targetHalf;
      rail.inCore = err <= cfg.coreHalf;
      rail.inOverload = rail.current >= cfg.overloadAmps;

      if (rail.inSweet) anySweet = true;
      else allSweet = false;

      if (!rail.inCore) allCore = false;
      if (rail.inOverload) anyOverload = true;

      const cNorm = clamp(rail.current / cfg.maxAmps, 0, 1.15);
      if (cNorm > maxCurrentNorm) maxCurrentNorm = cNorm;

      // Update coil glow intensity
      for (const coil of rail.coils) {
        const targetGlow = rail.inOverload ? 1.15 : rail.inSweet ? 0.82 : clamp(cNorm * 0.72, 0.14, 0.9);
        coil.glow = lerp(coil.glow, targetGlow, 1 - Math.exp(-10 * dt));
      }
    }

    // Lock-in Capacitor & Thermal Load during active gameplay
    if (state.phase === "playing") {
      if (allSweet) {
        state.everLockedOnce = true;
        const chargeRate = (allCore ? 1.58 : 1.0) / state.level.holdTime;
        state.lockProgress = clamp(state.lockProgress + chargeRate * dt, 0, 1);
        state.totalLockTime += dt;
        if (allCore) state.coreLockTime += dt;

        // Subtle cyan lock sparkles around lock ring
        if (Math.random() < (allCore ? 0.48 : 0.2)) {
          const a = -Math.PI * 0.5 + state.lockProgress * Math.PI * 2;
          state.particles.push({
            x: state.lockRing.x + Math.cos(a) * state.lockRing.r,
            y: state.lockRing.y + Math.sin(a) * state.lockRing.r,
            vx: Math.cos(a) * (25 + Math.random() * 45),
            vy: Math.sin(a) * (25 + Math.random() * 45),
            life: 0.28 + Math.random() * 0.2,
            maxLife: 0.48,
            r: allCore ? 2.8 : 2,
            color: allCore ? "#fcd34d" : "#22d3ee",
          });
        }

        if (state.lockProgress >= 1) {
          completeSector();
        }
      } else if (state.rails.length > 1 && anySweet) {
        // One of two rails locked holds progress steady with tiny decay
        state.lockProgress = Math.max(0, state.lockProgress - dt * 0.04);
      } else {
        state.lockProgress = Math.max(0, state.lockProgress - dt * 0.14);
      }

      if (anyOverload && state.invulnTimer <= 0) {
        const heatMult = state.dampActiveTimer > 0 ? 0.22 : 1.0;
        const maxOver = Math.max(
          ...state.rails.map((r) => Math.max(0, (r.current - r.cfg.overloadAmps) / 0.65))
        );
        state.heat = clamp(state.heat + state.level.heatRate * (0.75 + maxOver * 0.65) * heatMult * dt, 0, 1);

        // Emit flying thermal sparks
        if (Math.random() < 0.45) {
          const rect = state.coilRects[Math.floor(Math.random() * state.coilRects.length)];
          if (rect) {
            state.particles.push({
              x: rect.trackX + Math.random() * rect.trackW,
              y: rect.trackY - 4,
              vx: (Math.random() - 0.5) * 180,
              vy: -50 - Math.random() * 140,
              life: 0.3 + Math.random() * 0.25,
              maxLife: 0.55,
              r: 1.8 + Math.random() * 2,
              color: Math.random() > 0.4 ? "#fb7185" : "#fde047",
            });
          }
        }

        if (state.heat >= 1) {
          tripFuse();
        }
      } else {
        const coolMult = allSweet ? 1.35 : 1.0;
        state.heat = Math.max(0, state.heat - state.level.coolRate * coolMult * dt);
      }
    }

    // Update animated electrons
    for (const el of state.electrons) {
      const rail = state.rails[el.railIndex];
      if (!rail) continue;
      const spd = 0.08 + clamp(rail.current / rail.cfg.maxAmps, 0, 1.3) * 0.52;
      el.s = (el.s + spd * dt) % 1;
    }

    // Record oscilloscope sample
    const sampleVal =
      state.rails.length > 0
        ? state.rails.reduce((acc, r) => acc + clamp(r.needleAmps / r.cfg.maxAmps, 0, 1.1), 0) / state.rails.length
        : 0.4;
    const ripple = Math.sin(state.simTime * 18) * (anyOverload ? 0.09 : allSweet ? 0.012 : 0.032);
    state.waveHistory.push(clamp(sampleVal + ripple, 0.04, 1.0));
    const maxSamples = 140;
    if (state.waveHistory.length > maxSamples) state.waveHistory.shift();

    // Update lightning arcs on high heat
    if ((anyOverload || state.heat > 0.65) && Math.random() < 0.16 && state.coilRects.length > 0) {
      const r = state.coilRects[Math.floor(Math.random() * state.coilRects.length)];
      const x1 = r.trackX + Math.random() * r.trackW * 0.65;
      const x2 = x1 + 35 + Math.random() * 80;
      const pts = [];
      const segs = 6;
      for (let i = 0; i <= segs; i++) {
        pts.push({
          x: lerp(x1, Math.min(r.trackX + r.trackW, x2), i / segs),
          y: r.trackY + (i === 0 || i === segs ? 0 : (Math.random() - 0.5) * 26),
        });
      }
      state.arcs.push({ pts, life: 0.09 + Math.random() * 0.06, maxLife: 0.15 });
    }

    for (let i = state.arcs.length - 1; i >= 0; i--) {
      state.arcs[i].life -= dt;
      if (state.arcs[i].life <= 0) state.arcs.splice(i, 1);
    }

    // Update particles
    for (let i = state.particles.length - 1; i >= 0; i--) {
      const p = state.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        state.particles.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 120 * dt;
    }

    // Update floating callouts
    for (let i = state.callouts.length - 1; i >= 0; i--) {
      const c = state.callouts[i];
      c.life -= dt;
      c.y -= 28 * dt;
      if (c.life <= 0) state.callouts.splice(i, 1);
    }

    // Decay flash & screen shake
    if (state.flashAlpha > 0) state.flashAlpha = Math.max(0, state.flashAlpha - dt * 1.45);
    if (state.shakeTime > 0) state.shakeTime = Math.max(0, state.shakeTime - dt);

    // Sync audio engine
    audio.updateContinuous(state.phase === "playing", maxCurrentNorm, state.lockProgress, allSweet, anyOverload);

    // Light HUD sync for live resistance, conveyor, status & DAMP bar
    if (state.phase === "playing") {
      updateHUD();
    }
  }

  // ── Rendering Pipeline ────────────────────────────────────────────────────
  function render() {
    ensureChassisCache();
    ctx.clearRect(0, 0, state.width, state.height);

    ctx.save();
    if (state.shakeTime > 0) {
      const m = state.shakeMag * (state.shakeTime / 0.45);
      ctx.translate((Math.random() - 0.5) * m * 2, (Math.random() - 0.5) * m * 2);
    }

    // 0. Edge-to-edge deep underground cobalt mine environment
    mineBg.render(ctx);

    // 1. Cached semi-translucent brushed-metal laboratory chassis
    ctx.drawImage(state.chassisCache, 0, 0, state.width, state.height);

    // 2. Copper/cobalt power busbars & drifting electron pulses
    drawBusbars();

    // 3. Analog Ammeter Dial(s)
    for (let i = 0; i < state.rails.length; i++) {
      drawAmmeter(state.rails[i], state.meterRects[i]);
    }

    // 4. Central Capacitor Lock Ring
    drawLockRing();

    // 5. Oscilloscope Waveform & Thermal Load Bar
    drawOscilloscope();
    drawHeatBar();

    // 6. Interactive Cobalt Rheostat Cylinders
    for (let i = 0; i < state.coils.length; i++) {
      drawRheostat(state.coils[i], state.coilRects[i], i);
    }

    // 7. Electric Arcs & Particles
    drawArcs();
    drawParticles();
    drawCallouts();

    // 7b. Beginner-friendly Sector 1 guided training prompt
    if (state.phase === "playing" && state.sectorNum === 1) {
      drawSector1Guide();
    }

    // 8. Shunt Damp cooling aura overlay
    if (state.dampActiveTimer > 0) {
      const alpha = Math.min(0.14, state.dampActiveTimer * 0.055);
      const c = state.chassis;
      roundRect(ctx, c.x, c.y, c.w, c.h, 20);
      ctx.strokeStyle = `rgba(103, 232, 249, ${alpha * 4})`;
      ctx.lineWidth = 3;
      ctx.stroke();
    }

    // 9. Screen flash feedback
    if (state.flashAlpha > 0) {
      ctx.fillStyle = hexToRgba(state.flashColor, state.flashAlpha);
      ctx.fillRect(0, 0, state.width, state.height);
    }

    ctx.restore();
  }

  function hexToRgba(hex, a) {
    const clean = hex.replace("#", "");
    const n = parseInt(clean, 16);
    const r = (n >> 16) & 255;
    const g = (n >> 8) & 255;
    const b = n & 255;
    return `rgba(${r}, ${g}, ${b}, ${a})`;
  }

  function drawBusbars() {
    for (let i = 0; i < state.rails.length; i++) {
      const rail = state.rails[i];
      const mRect = state.meterRects[i];
      if (!mRect) continue;

      const railCoils = [];
      state.coils.forEach((c, idx) => {
        if (c.rail === rail) railCoils.push({ coil: c, rect: state.coilRects[idx] });
      });
      if (railCoils.length === 0) continue;

      const targetRect = railCoils[0].rect;
      const startX = mRect.x + mRect.w * 0.5;
      const startY = mRect.y + mRect.h;
      const endX = targetRect.x + targetRect.w * 0.5;
      const endY = targetRect.y;

      const color = rail.inOverload ? "#f43f5e" : rail.inSweet ? "#22d3ee" : "#3b82f6";

      ctx.save();
      // Dark conduit casing
      ctx.beginPath();
      ctx.moveTo(startX, startY);
      ctx.bezierCurveTo(startX, startY + 38, endX, endY - 38, endX, endY);
      ctx.strokeStyle = "rgba(15, 23, 42, 0.9)";
      ctx.lineWidth = 10;
      ctx.lineCap = "round";
      ctx.stroke();

      // Energized copper/cobalt core
      ctx.strokeStyle = hexToRgba(color, 0.32);
      ctx.lineWidth = 4;
      ctx.stroke();

      // Flowing electrons along bezier
      for (const el of state.electrons) {
        if (el.railIndex !== i) continue;
        const pt = sampleCubicBezier(startX, startY, startX, startY + 38, endX, endY - 38, endX, endY, el.s);
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, rail.inSweet ? 3 : 2.3, 0, Math.PI * 2);
        ctx.fillStyle = rail.inOverload ? "#fda4af" : rail.inSweet ? "#a5f3fc" : "#93c5fd";
        ctx.fill();
      }

      // Series jumper conduit between multiple coils on the same rail
      for (let k = 0; k < railCoils.length - 1; k++) {
        const r1 = railCoils[k].rect;
        const r2 = railCoils[k + 1].rect;
        if (!r1 || !r2) continue;
        const jx = r1.x + r1.w * 0.5;
        const jy1 = r1.y + r1.h;
        const jy2 = r2.y;
        ctx.beginPath();
        ctx.moveTo(jx, jy1);
        ctx.lineTo(jx, jy2);
        ctx.strokeStyle = "rgba(15, 23, 42, 0.9)";
        ctx.lineWidth = 8;
        ctx.stroke();

        ctx.strokeStyle = hexToRgba(color, 0.42);
        ctx.lineWidth = 3;
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  function sampleCubicBezier(x0, y0, x1, y1, x2, y2, x3, y3, t) {
    const u = 1 - t;
    return {
      x: u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
      y: u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3,
    };
  }

  function drawAmmeter(rail, rect) {
    if (!rect) return;
    const cfg = rail.cfg;

    // Instrument housing
    ctx.save();
    roundRect(ctx, rect.x, rect.y, rect.w, rect.h, 16);
    const faceGrad = ctx.createLinearGradient(rect.x, rect.y, rect.x, rect.y + rect.h);
    faceGrad.addColorStop(0, "#101b30");
    faceGrad.addColorStop(1, "#081020");
    ctx.fillStyle = faceGrad;
    ctx.fill();

    // Dynamic border glow based on lock / overload
    let borderCol = "rgba(96, 165, 250, 0.28)";
    if (rail.inOverload) borderCol = "rgba(244, 63, 94, 0.85)";
    else if (rail.inCore) borderCol = "rgba(252, 211, 77, 0.78)";
    else if (rail.inSweet) borderCol = "rgba(34, 211, 238, 0.72)";
    ctx.strokeStyle = borderCol;
    ctx.lineWidth = rail.inSweet || rail.inOverload ? 2 : 1.2;
    ctx.stroke();

    // Subtle glass reflection arc
    ctx.save();
    roundRect(ctx, rect.x + 2, rect.y + 2, rect.w - 4, rect.h - 4, 14);
    ctx.clip();
    const gloss = ctx.createLinearGradient(rect.x, rect.y, rect.x, rect.y + rect.h * 0.45);
    gloss.addColorStop(0, "rgba(255, 255, 255, 0.06)");
    gloss.addColorStop(1, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = gloss;
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h * 0.45);
    ctx.restore();

    // Corner rail label & live voltage pill
    ctx.font = '700 11px "Cascadia Code", ui-monospace, monospace';
    ctx.fillStyle = "#93c5fd";
    ctx.textAlign = "left";
    ctx.fillText(cfg.label, rect.x + 16, rect.y + 22);

    // Voltage badge with surge glow
    const vText = `${fmt1(rail.voltage)}V`;
    const isSurging = rail.surgeGlow > 0.2;
    ctx.textAlign = "right";
    ctx.fillStyle = isSurging ? "#fda4af" : state.dampActiveTimer > 0 ? "#67e8f9" : "#fcd34d";
    ctx.fillText(isSurging ? `⚡ ${vText}` : vText, rect.x + rect.w - 16, rect.y + 22);

    // Dial arc geometry
    const cx = rect.x + rect.w * 0.5;
    const cy = rect.y + rect.h * 0.78;
    const radius = clamp(Math.min(rect.w * 0.41, rect.h * 0.62), 54, 146);
    const startAng = Math.PI * 1.12;
    const endAng = Math.PI * 1.88;
    const span = endAng - startAng;

    const valToAng = (amps) => startAng + clamp(amps / cfg.maxAmps, 0, 1.04) * span;

    // Track background arc
    ctx.beginPath();
    ctx.arc(cx, cy, radius, startAng, endAng);
    ctx.strokeStyle = "rgba(30, 41, 59, 0.9)";
    ctx.lineWidth = 14;
    ctx.lineCap = "round";
    ctx.stroke();

    // Overload danger band (red)
    ctx.beginPath();
    ctx.arc(cx, cy, radius, valToAng(cfg.overloadAmps), endAng);
    ctx.strokeStyle = "rgba(244, 63, 94, 0.72)";
    ctx.lineWidth = 11;
    ctx.lineCap = "butt";
    ctx.stroke();

    // Target sweet spot band (cyan)
    const tLow = clamp(rail.targetCenter - cfg.targetHalf, 0, cfg.maxAmps);
    const tHigh = clamp(rail.targetCenter + cfg.targetHalf, 0, cfg.maxAmps);
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, valToAng(tLow), valToAng(tHigh));
    ctx.strokeStyle = rail.inSweet ? "#22d3ee" : "rgba(34, 211, 238, 0.58)";
    ctx.lineWidth = rail.inSweet ? 14 : 12;
    if (rail.inSweet) {
      ctx.shadowColor = "#22d3ee";
      ctx.shadowBlur = 16;
    }
    ctx.stroke();
    ctx.restore();

    // Narrow gold precision core inside sweet spot
    const cLow = clamp(rail.targetCenter - cfg.coreHalf, 0, cfg.maxAmps);
    const cHigh = clamp(rail.targetCenter + cfg.coreHalf, 0, cfg.maxAmps);
    ctx.beginPath();
    ctx.arc(cx, cy, radius, valToAng(cLow), valToAng(cHigh));
    ctx.strokeStyle = rail.inCore ? "#fef08a" : "rgba(252, 211, 77, 0.85)";
    ctx.lineWidth = rail.inCore ? 15 : 10;
    ctx.stroke();

    // Tick marks & numeric labels
    const majorCount = Math.round(cfg.maxAmps);
    const tickTotal = majorCount * 4;
    ctx.font = '600 10px "Cascadia Code", ui-monospace, monospace';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (let t = 0; t <= tickTotal; t++) {
      const amps = (t / tickTotal) * cfg.maxAmps;
      const ang = valToAng(amps);
      const isMajor = t % 4 === 0;
      const rIn = radius - (isMajor ? 18 : 13);
      const rOut = radius - 8;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * rIn, cy + Math.sin(ang) * rIn);
      ctx.lineTo(cx + Math.cos(ang) * rOut, cy + Math.sin(ang) * rOut);
      ctx.strokeStyle = amps >= cfg.overloadAmps ? "rgba(251, 113, 133, 0.8)" : isMajor ? "#e2e8f0" : "rgba(148, 163, 184, 0.45)";
      ctx.lineWidth = isMajor ? 2 : 1;
      ctx.stroke();

      if (isMajor && radius >= 66) {
        const lr = radius - 30;
        ctx.fillStyle = amps >= cfg.overloadAmps ? "#fda4af" : "#cbd5e1";
        ctx.fillText(String(Math.round(amps)), cx + Math.cos(ang) * lr, cy + Math.sin(ang) * lr);
      }
    }

    // Center unit & live digital current readout
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.font = `800 ${clamp(Math.round(radius * 0.24), 18, 30)}px "Cascadia Code", ui-monospace, monospace`;
    ctx.fillStyle = rail.inOverload ? "#fb7185" : rail.inCore ? "#fef08a" : rail.inSweet ? "#67e8f9" : "#f1f5f9";
    ctx.fillText(`${fmt2(rail.current)} A`, cx, rect.y + rect.h - 24);

    ctx.font = '600 10px "Cascadia Code", ui-monospace, monospace';
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(
      `TARGET ${fmt2(rail.targetCenter)}A · ${fmt1(rail.totalR)}Ω`,
      cx,
      rect.y + rect.h - 9
    );

    // Analog spring-damped needle
    const needleAng = valToAng(rail.needleAmps);
    const needleLen = radius + 2;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(needleAng);

    // Shadow
    ctx.beginPath();
    ctx.moveTo(-14, 3);
    ctx.lineTo(needleLen, 3);
    ctx.strokeStyle = "rgba(0, 0, 0, 0.45)";
    ctx.lineWidth = 4;
    ctx.stroke();

    // Brass-to-tip needle body
    const nGrad = ctx.createLinearGradient(-14, 0, needleLen, 0);
    nGrad.addColorStop(0, "#b45309");
    nGrad.addColorStop(0.35, "#fcd34d");
    nGrad.addColorStop(1, rail.inOverload ? "#fb7185" : rail.inSweet ? "#67e8f9" : "#f8fafc");
    ctx.beginPath();
    ctx.moveTo(-14, 0);
    ctx.lineTo(needleLen, 0);
    ctx.strokeStyle = nGrad;
    ctx.lineWidth = 3.2;
    ctx.lineCap = "round";
    ctx.stroke();
    ctx.restore();

    // Brass pivot cap
    const capGrad = ctx.createRadialGradient(cx - 3, cy - 3, 1, cx, cy, 11);
    capGrad.addColorStop(0, "#fef3c7");
    capGrad.addColorStop(0.55, "#f59e0b");
    capGrad.addColorStop(1, "#78350f");
    ctx.beginPath();
    ctx.arc(cx, cy, 10, 0, Math.PI * 2);
    ctx.fillStyle = capGrad;
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.restore();
  }

  function drawLockRing() {
    const { x, y, r } = state.lockRing;
    const allSweet = state.rails.length > 0 && state.rails.every((rail) => rail.inSweet);
    const allCore = state.rails.length > 0 && state.rails.every((rail) => rail.inCore);
    const pct = Math.round(state.lockProgress * 100);

    ctx.save();
    // Recessed circular bay
    const bay = ctx.createRadialGradient(x, y - 6, r * 0.2, x, y, r + 14);
    bay.addColorStop(0, allSweet ? "rgba(14, 116, 144, 0.32)" : "rgba(15, 23, 42, 0.92)");
    bay.addColorStop(1, "rgba(6, 12, 24, 0.96)");
    ctx.beginPath();
    ctx.arc(x, y, r + 11, 0, Math.PI * 2);
    ctx.fillStyle = bay;
    ctx.fill();
    ctx.strokeStyle = allCore ? "rgba(252, 211, 77, 0.68)" : allSweet ? "rgba(34, 211, 238, 0.62)" : "rgba(148, 163, 184, 0.2)";
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Progress track
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(30, 41, 59, 0.95)";
    ctx.lineWidth = 9;
    ctx.stroke();

    // Active lock arc
    if (state.lockProgress > 0.002) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, r, -Math.PI * 0.5, -Math.PI * 0.5 + state.lockProgress * Math.PI * 2);
      ctx.strokeStyle = allCore ? "#fcd34d" : "#22d3ee";
      ctx.lineWidth = 9;
      ctx.lineCap = "round";
      ctx.shadowColor = allCore ? "#f59e0b" : "#22d3ee";
      ctx.shadowBlur = 14;
      ctx.stroke();
      ctx.restore();
    }

    // Percentage readout
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `800 ${clamp(Math.round(r * 0.44), 16, 24)}px "Cascadia Code", ui-monospace, monospace`;
    ctx.fillStyle = allCore ? "#fef08a" : allSweet ? "#a5f3fc" : "#e2e8f0";
    ctx.fillText(`${pct}%`, x, y - 5);

    ctx.font = '700 9px "Cascadia Code", ui-monospace, monospace';
    ctx.fillStyle = allCore ? "#fcd34d" : allSweet ? "#22d3ee" : "#64748b";
    ctx.fillText(allCore ? "CORE ×1.6" : allSweet ? "LOCKING" : "CAP LOCK", x, y + 14);
    ctx.restore();
  }

  function drawOscilloscope() {
    const r = state.scopeRect;
    const anyOverload = state.rails.some((rail) => rail.inOverload);
    const allSweet = state.rails.length > 0 && state.rails.every((rail) => rail.inSweet);

    ctx.save();
    roundRect(ctx, r.x, r.y, r.w, r.h, 10);
    ctx.fillStyle = "#060c18";
    ctx.fill();
    ctx.strokeStyle = "rgba(96, 165, 250, 0.22)";
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.save();
    roundRect(ctx, r.x + 1, r.y + 1, r.w - 2, r.h - 2, 9);
    ctx.clip();

    // Subtle grid lines
    ctx.strokeStyle = "rgba(59, 130, 246, 0.09)";
    ctx.lineWidth = 1;
    for (let x = r.x + 28; x < r.x + r.w; x += 28) {
      ctx.beginPath();
      ctx.moveTo(x, r.y);
      ctx.lineTo(x, r.y + r.h);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(r.x, r.y + r.h * 0.5);
    ctx.lineTo(r.x + r.w, r.y + r.h * 0.5);
    ctx.stroke();

    // Waveform trace
    if (state.waveHistory.length > 1) {
      const col = anyOverload ? "#fb7185" : allSweet ? "#22d3ee" : "#60a5fa";
      ctx.beginPath();
      const len = state.waveHistory.length;
      for (let i = 0; i < len; i++) {
        const px = r.x + (i / (len - 1)) * r.w;
        const py = r.y + r.h - 5 - state.waveHistory[i] * (r.h - 12);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.strokeStyle = col;
      ctx.lineWidth = 2;
      ctx.shadowColor = col;
      ctx.shadowBlur = 8;
      ctx.stroke();
    }
    ctx.restore();

    ctx.font = '700 9px "Cascadia Code", ui-monospace, monospace';
    ctx.fillStyle = "rgba(148, 163, 184, 0.72)";
    ctx.textAlign = "left";
    ctx.fillText("LIVE WAVEFORM", r.x + 10, r.y + 13);
    ctx.restore();
  }

  function drawHeatBar() {
    const h = state.heatBar;
    const heatPct = Math.round(state.heat * 100);
    const danger = state.heat > 0.65;

    ctx.save();
    roundRect(ctx, h.x, h.containerY, h.w, h.containerH, 10);
    ctx.fillStyle = "#060c18";
    ctx.fill();
    ctx.strokeStyle = danger ? "rgba(244, 63, 94, 0.58)" : "rgba(148, 163, 184, 0.2)";
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.font = '700 9px "Cascadia Code", ui-monospace, monospace';
    ctx.textAlign = "left";
    ctx.fillStyle = danger ? "#fb7185" : "#94a3b8";
    ctx.fillText("THERMAL LOAD", h.x + 12, h.containerY + 14);

    ctx.textAlign = "right";
    ctx.fillStyle = danger ? "#fda4af" : state.mode === "zen" ? "#67e8f9" : "#e2e8f0";
    ctx.fillText(state.mode === "zen" ? "SAFE LAB" : `${heatPct}%`, h.x + h.w - 12, h.containerY + 14);

    // Bar track
    const bx = h.x + 12;
    const bw = Math.max(40, h.w - 24);
    const by = h.containerY + h.containerH - 18;
    const bh = 9;
    roundRect(ctx, bx, by, bw, bh, 5);
    ctx.fillStyle = "rgba(30, 41, 59, 0.9)";
    ctx.fill();

    if (state.heat > 0.005) {
      const grad = ctx.createLinearGradient(bx, by, bx + bw, by);
      grad.addColorStop(0, "#3b82f6");
      grad.addColorStop(0.5, "#f59e0b");
      grad.addColorStop(1, "#f43f5e");
      roundRect(ctx, bx, by, Math.max(8, bw * state.heat), bh, 5);
      ctx.fillStyle = grad;
      ctx.fill();
    }
    ctx.restore();
  }

  function drawRheostat(coil, rect, index) {
    if (!rect) return;
    const isActive = state.phase === "playing" && state.activeCoilIndex === index;
    const isHovered = state.hoveredCoilIndex === index || state.draggingCoilIndex === index;
    const rail = coil.rail;

    ctx.save();
    // Housing bay
    roundRect(ctx, rect.x, rect.y, rect.w, rect.h, 14);
    ctx.fillStyle = "rgba(7, 13, 25, 0.72)";
    ctx.fill();
    ctx.strokeStyle = isActive
      ? "rgba(96, 165, 250, 0.58)"
      : isHovered
        ? "rgba(148, 163, 184, 0.42)"
        : "rgba(148, 163, 184, 0.14)";
    ctx.lineWidth = isActive ? 1.8 : 1;
    ctx.stroke();

    // Header labels
    ctx.font = '700 10px "Cascadia Code", ui-monospace, monospace';
    ctx.textAlign = "left";
    ctx.fillStyle = isActive ? "#93c5fd" : "#94a3b8";
    const keyTag = state.coils.length > 1 ? `[${index + 1}] ` : "";
    ctx.fillText(`${keyTag}${coil.cfg.label} · COBALT ALLOY`, rect.x + 16, rect.y + 20);

    // Variable resistance +/- buttons & live resistance/current value
    const btns = getCoilStepButtons(rect);
    for (const [sym, b] of [
      ["−", btns.minus],
      ["+", btns.plus],
    ]) {
      roundRect(ctx, b.x, b.y, b.w, b.h, 5);
      ctx.fillStyle = "rgba(15, 23, 42, 0.9)";
      ctx.fill();
      ctx.strokeStyle = "rgba(96, 165, 250, 0.45)";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.font = '800 13px "Cascadia Code", ui-monospace, monospace';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#67e8f9";
      ctx.fillText(sym, b.x + b.w * 0.5, b.y + b.h * 0.5 + 0.5);
    }

    ctx.textAlign = "right";
    ctx.textBaseline = "alphabetic";
    ctx.font = '700 11px "Cascadia Code", ui-monospace, monospace';
    ctx.fillStyle = "#fcd34d";
    ctx.fillText(`${fmt1(coil.resistance)} Ω · ${fmt2(rail.current)} A`, btns.minus.x - 10, rect.y + 20);

    // Ceramic rheostat cylinder geometry
    const tx = rect.trackX;
    const tw = rect.trackW;
    const cy = rect.trackY;
    const cylH = clamp(rect.h * 0.42, 30, 44);
    const cylTop = cy - cylH * 0.5;

    // Two-node cobalt alloy terminals (NODE A & NODE B)
    const capW = 22;
    drawEndCap(tx - capW + 2, cylTop - 6, capW, cylH + 12, true);
    drawEndCap(tx + tw - 2, cylTop - 6, capW, cylH + 12, false);

    ctx.font = '700 8px "Cascadia Code", ui-monospace, monospace';
    ctx.textAlign = "center";
    ctx.fillStyle = "#67e8f9";
    ctx.fillText("NODE A", tx - capW * 0.45, cylTop + cylH + 17);
    ctx.fillText("NODE B", tx + tw + capW * 0.45, cylTop + cylH + 17);

    // Steel upper wiper slide rod
    ctx.fillStyle = "#475569";
    ctx.fillRect(tx - 6, cylTop - 13, tw + 12, 4);
    ctx.fillStyle = "rgba(226, 232, 240, 0.35)";
    ctx.fillRect(tx - 6, cylTop - 13, tw + 12, 1.4);

    // Ceramic core cylinder
    const cylGrad = ctx.createLinearGradient(0, cylTop, 0, cylTop + cylH);
    cylGrad.addColorStop(0, "#1e293b");
    cylGrad.addColorStop(0.28, "#334155");
    cylGrad.addColorStop(0.75, "#0f172a");
    cylGrad.addColorStop(1, "#020617");
    roundRect(ctx, tx, cylTop, tw, cylH, 4);
    ctx.fillStyle = cylGrad;
    ctx.fill();

    // Wound cobalt wire turns along the cylinder
    const wiperX = tx + coil.visualT * tw;
    const turnGap = 7.5;
    const turnCount = Math.floor(tw / turnGap);
    for (let i = 1; i < turnCount; i++) {
      const wx = tx + i * turnGap;
      const energized = wx <= wiperX + 2; // Active current path runs left → wiper!
      const isHot = rail.inOverload;

      ctx.beginPath();
      ctx.moveTo(wx, cylTop + 2);
      ctx.lineTo(wx + 2.5, cylTop + cylH - 2);
      if (energized) {
        if (isHot) {
          ctx.strokeStyle = `rgba(251, 113, 133, ${0.72 + Math.sin(state.simTime * 22 + i) * 0.2})`;
        } else if (rail.inSweet) {
          ctx.strokeStyle = "rgba(34, 211, 238, 0.82)";
        } else {
          ctx.strokeStyle = hexToRgba(coil.cfg.accent, 0.55 + coil.glow * 0.38);
        }
        ctx.lineWidth = 2.6;
      } else {
        ctx.strokeStyle = "rgba(100, 116, 139, 0.35)";
        ctx.lineWidth = 1.8;
      }
      ctx.stroke();
    }

    // Subtle energized sheen on active coil portion
    if (wiperX > tx + 4) {
      const glowGrad = ctx.createLinearGradient(0, cylTop, 0, cylTop + cylH);
      const gc = rail.inOverload ? "244, 63, 94" : rail.inSweet ? "34, 211, 238" : "59, 130, 246";
      glowGrad.addColorStop(0, `rgba(${gc}, 0.28)`);
      glowGrad.addColorStop(0.5, `rgba(${gc}, 0.14)`);
      glowGrad.addColorStop(1, `rgba(${gc}, 0.04)`);
      ctx.fillStyle = glowGrad;
      ctx.fillRect(tx, cylTop, wiperX - tx, cylH);
    }

    // Subtle zero-text nudge arrows on Sector 1 before first lock
    if (state.phase === "playing" && state.sectorNum === 1 && !state.everLockedOnce && !rail.inSweet) {
      const nudgeDir = rail.current < rail.targetCenter ? -1 : 1; // lower R = higher I
      const pulse = 0.45 + Math.sin(state.simTime * 6) * 0.45;
      ctx.save();
      ctx.font = '800 18px "Segoe UI", sans-serif';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = `rgba(34, 211, 238, ${pulse})`;
      ctx.fillText(nudgeDir < 0 ? "◄" : "►", wiperX + nudgeDir * 36, cy);
      ctx.restore();
    }

    // Tactile Brass Sliding Wiper
    const knobW = 30;
    const knobH = cylH + 22;
    const knobX = wiperX - knobW * 0.5;
    const knobY = cylTop - 16;

    ctx.save();
    if (isHovered || isActive) {
      ctx.shadowColor = rail.inSweet ? "#22d3ee" : "#f59e0b";
      ctx.shadowBlur = isHovered ? 20 : 12;
    }

    const brassGrad = ctx.createLinearGradient(knobX, knobY, knobX + knobW, knobY + knobH);
    brassGrad.addColorStop(0, "#fef3c7");
    brassGrad.addColorStop(0.32, "#f59e0b");
    brassGrad.addColorStop(0.75, "#b45309");
    brassGrad.addColorStop(1, "#78350f");
    roundRect(ctx, knobX, knobY, knobW, knobH, 7);
    ctx.fillStyle = brassGrad;
    ctx.fill();
    ctx.strokeStyle = "#fef3c7";
    ctx.lineWidth = isHovered ? 1.8 : 1;
    ctx.stroke();
    ctx.restore();

    // Knurled brass grip grooves
    ctx.strokeStyle = "rgba(69, 26, 3, 0.58)";
    ctx.lineWidth = 1.6;
    for (let g = -6; g <= 6; g += 4) {
      ctx.beginPath();
      ctx.moveTo(wiperX + g, knobY + 12);
      ctx.lineTo(wiperX + g, knobY + knobH - 12);
      ctx.stroke();
    }

    // Active wiper LED indicator dot
    ctx.beginPath();
    ctx.arc(wiperX, knobY + 6, 2.8, 0, Math.PI * 2);
    ctx.fillStyle = rail.inOverload ? "#fda4af" : rail.inSweet ? "#67e8f9" : "#fef08a";
    ctx.fill();

    // Bottom resistance direction cues
    ctx.font = '600 9px "Cascadia Code", ui-monospace, monospace';
    ctx.fillStyle = "rgba(251, 113, 133, 0.72)";
    ctx.textAlign = "left";
    ctx.fillText("LOW Ω  ▲ HIGH A", tx, rect.y + rect.h - 7);
    ctx.fillStyle = "rgba(148, 163, 184, 0.65)";
    ctx.textAlign = "right";
    ctx.fillText("LOW A ▼  HIGH Ω", tx + tw, rect.y + rect.h - 7);

    ctx.restore();
  }

  function drawEndCap(x, y, w, h, isLeft) {
    const grad = ctx.createLinearGradient(x, y, x, y + h);
    grad.addColorStop(0, "#64748b");
    grad.addColorStop(0.5, "#334155");
    grad.addColorStop(1, "#0f172a");
    roundRect(ctx, x, y, w, h, 5);
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.strokeStyle = "rgba(226, 232, 240, 0.25)";
    ctx.lineWidth = 1;
    ctx.stroke();

    // Brass terminal post
    const px = isLeft ? x + w * 0.45 : x + w * 0.55;
    const py = y + h * 0.5;
    ctx.beginPath();
    ctx.arc(px, py, 5, 0, Math.PI * 2);
    ctx.fillStyle = "#f59e0b";
    ctx.fill();
    ctx.strokeStyle = "#fef3c7";
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  function drawArcs() {
    for (const arc of state.arcs) {
      const a = arc.life / arc.maxLife;
      ctx.save();
      ctx.beginPath();
      arc.pts.forEach((p, idx) => {
        if (idx === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.strokeStyle = `rgba(253, 224, 71, ${a})`;
      ctx.lineWidth = 2.5;
      ctx.shadowColor = "#f43f5e";
      ctx.shadowBlur = 14;
      ctx.stroke();
      ctx.restore();
    }
  }

  function drawParticles() {
    for (const p of state.particles) {
      const a = clamp(p.life / p.maxLife, 0, 1);
      ctx.save();
      ctx.globalAlpha = a;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fillStyle = p.color;
      ctx.fill();
      ctx.restore();
    }
  }

  function drawSector1Guide() {
    const c = state.chassis;
    let msg = "STEP 1: Slide brass wiper (or − / +) to adjust rheostat Ω";
    let col = "#93c5fd";
    if (state.everLockedOnce) {
      msg = "STEP 3: Hold cyan band to lock! Watch ore rebound off 45° bumpers";
      col = "#67e8f9";
    } else if (state.everAdjustedOnce) {
      msg = "STEP 2: Lower Ω speeds up Conveyor & ore rebounds — steer needle into cyan band";
      col = "#fcd34d";
    }

    ctx.save();
    const bw = Math.min(c.w - 32, 680);
    const bx = c.x + (c.w - bw) * 0.5;
    const by = c.y + c.h - 26;
    roundRect(ctx, bx, by, bw, 20, 6);
    ctx.fillStyle = "rgba(6, 12, 24, 0.84)";
    ctx.fill();
    ctx.strokeStyle = "rgba(96, 165, 250, 0.35)";
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.font = '700 10px "Cascadia Code", ui-monospace, monospace';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = col;
    ctx.fillText(msg, c.x + c.w * 0.5, by + 10);
    ctx.restore();
  }

  function drawCallouts() {
    for (const c of state.callouts) {
      const a = clamp(c.life / c.maxLife, 0, 1);
      ctx.save();
      ctx.globalAlpha = a;
      ctx.font = '800 15px "Cascadia Code", ui-monospace, monospace';
      ctx.textAlign = "center";
      ctx.fillStyle = c.color;
      ctx.shadowColor = "rgba(0,0,0,0.75)";
      ctx.shadowBlur = 8;
      ctx.fillText(c.text, c.x, c.y);
      ctx.restore();
    }
  }

  // ── Structured Game Engine Systems ────────────────────────────────────────
  const GameStateManager = {
    getPhase: () => state.phase,
    setPhase: (phase) => {
      state.phase = phase;
      updateHUD();
    },
    start: (mode) => startNewRun(mode),
    pause: () => togglePause(),
    resume: () => togglePause(),
    returnToTitle: () => returnToTitle(),
    tripFuse: () => tripFuse(),
    completeSector: () => completeSector(),
  };

  const LevelManager = {
    load: (sectorNum, resetProgress = false) => loadSector(sectorNum, resetProgress),
    advance: () => advanceSector(),
    getCurrent: () => state.level,
  };

  const CollisionSystem = {
    hitTestCoil: (x, y) => hitTestCoil(x, y),
    clampTrackT: (coilIndex, pointerX) => {
      const r = state.coilRects[coilIndex];
      return r ? clamp((pointerX - r.trackX) / r.trackW, 0, 1) : 0;
    },
    isWithinChassis: (x, y) =>
      x >= state.chassis.x &&
      x <= state.chassis.x + state.chassis.w &&
      y >= state.chassis.y &&
      y <= state.chassis.y + state.chassis.h,
  };

  const PhysicsSystem = {
    step: (dt) => updateSimulation(dt),
    setCoilResistanceNormalized: (index, t, playSound = true) => setCoilT(index, t, playSound),
    triggerDamp: () => triggerDamp(),
  };

  const InputSystem = {
    getPointerPos: (e) => getPointerPos(e),
    isKeyDown: (code) => state.keys.has(code),
    getActiveCoilIndex: () => state.activeCoilIndex,
    setActiveCoilIndex: (idx) => {
      if (state.coils[idx]) state.activeCoilIndex = idx;
    },
  };

  const RenderSystem = {
    resize: () => computeLayout(),
    render: () => render(),
    updateEnvironment: (dt) => {
      const allSweet = state.rails.length > 0 && state.rails.every((r) => r.inSweet);
      const allCore = state.rails.length > 0 && state.rails.every((r) => r.inCore);
      const anyOverload = state.rails.some((r) => r.inOverload);
      const bgDt = state.phase === "paused" ? dt * 0.22 : dt;
      mineBg.update(bgDt, {
        allSweet,
        allCore,
        anyOverload,
        heat: state.heat,
        dampActive: state.dampActiveTimer > 0,
        conveyorSpeed: getConveyorSpeed(),
      });
    },
  };

  class GameEngine {
    constructor() {
      this.states = GameStateManager;
      this.levels = LevelManager;
      this.collisions = CollisionSystem;
      this.physics = PhysicsSystem;
      this.input = InputSystem;
      this.renderer = RenderSystem;
    }

    update(dt) {
      this.physics.step(dt);
      this.renderer.updateEnvironment(dt);
    }

    render() {
      this.renderer.render();
    }

    boot() {
      this.levels.load(1, true);
      updateHUD();
      const tick = (ts) => {
        if (!state.loop.lastTs) state.loop.lastTs = ts;
        const rawDt = (ts - state.loop.lastTs) / 1000;
        state.loop.lastTs = ts;
        const clampedDt = clamp(rawDt, 0, GAME_CONFIG.MAX_FRAME_DT);

        if (rawDt > 0.001) {
          state.loop.fps = lerp(state.loop.fps, 1 / rawDt, 0.08);
        }

        state.loop.accumulator += clampedDt;
        while (state.loop.accumulator >= GAME_CONFIG.FIXED_DT) {
          this.update(GAME_CONFIG.FIXED_DT);
          state.loop.accumulator -= GAME_CONFIG.FIXED_DT;
        }

        this.render();
        state.loop.rafId = requestAnimationFrame(tick);
      };
      state.loop.rafId = requestAnimationFrame(tick);
    }
  }

  const engine = new GameEngine();

  // Expose structured engine & read-only metrics for inspection/testing
  window.COBALT_ENGINE = {
    config: GAME_CONFIG,
    systems: {
      states: engine.states,
      levels: engine.levels,
      physics: engine.physics,
      collisions: engine.collisions,
      input: engine.input,
      renderer: engine.renderer,
    },
    getMetrics: () => ({
      width: state.width,
      height: state.height,
      dpr: state.dpr,
      scale: Number(state.viewport.scale.toFixed(3)),
      fps: Math.round(state.loop.fps),
      phase: state.phase,
    }),
  };

  // Boot the structured Cobalt Rheostat engine
  engine.boot();
})();
