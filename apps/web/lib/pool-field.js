/*
 * PoolField — the Jinjja hero object (ES module; typed in pool-field.d.ts), vanilla JS + canvas.
 *
 *   const field = new PoolField({
 *     canvas,          // <canvas>, sized and bled by the field itself
 *     band,            // positioned element the object lives in (coordinates are relative to it)
 *     dock,            // the call tag element (CallTag renders into it); the leader docks to it
 *     overlay,         // element for pool labels, the swap tag and the hover tip
 *     ceiling,         // optional: element the tag must never rise above on short screens
 *     data, sequence,  // data shape below; sequence = call ids to loop (default data.heroSequence)
 *     onState,         // (state) => void, every frame: { call, step 0-4, phase, buyP, revealP, clockLeft, slashP, alpha }
 *     reducedMotion,   // true = one settled frame, no loop
 *   });
 *   field.setData(data)        // { pools:[{pair,tvlUsd,priceUsdt,swaps:[{usdt,side,tick,time,tx}]}], calls:[...] }
 *   field.playCall(callOrId)   // replay one call now (sealed → bought → revealed → judged → settled), then keep looping
 *   field.addSwap(pair, swap)  // a live swap from the API becomes an event right away
 *   field.destroy()
 *
 * Liquidity is a field of small discs (1 dot = a fixed number of dollars, the same for every pool),
 * so a pool's area is proportional to its real TVL. Each real swap is a short event: a ring that
 * expands and fades plus a streak up (buy) or down (sell), sized by the square root of its USDT.
 * A call is judged inside its own pool: two TWAP windows condense out of the field into the real
 * start and end ticks, and the move is compared with the threshold.
 *
 * The call tag itself is DOM (see CallTag below) so it stays crisp, accessible and easy to port;
 * PoolField owns the timeline and emits a state object on every frame through onState.
 */

  const TAU = Math.PI * 2;
  const MINUS = '−';
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const prog = (t, a, b) => clamp((t - a) / (b - a), 0, 1);
  const easeOut = (t) => 1 - Math.pow(1 - clamp(t, 0, 1), 3);
  const easeIO = (t) => { t = clamp(t, 0, 1); return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; };
  const expoOut = (t) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * clamp(t, 0, 1)));

  function rng(seed) {
    return () => {
      seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const gauss = (r) => Math.sqrt(-2 * Math.log(Math.max(1e-6, r()))) * Math.cos(TAU * r());
  const esc = (v) => String(v).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const hashSeed = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };

  // ---------- formatting (shared with CallTag) ----------
  const fmt = {
    tick: (v) => (v < 0 ? MINUS : '') + Math.abs(v).toLocaleString('en-US', { maximumFractionDigits: 1 }),
    bps: (v) => (v > 0 ? '+' : v < 0 ? MINUS : '') + Math.abs(v).toLocaleString('en-US', { maximumFractionDigits: 1 }),
    usd: (v) => '$' + v.toFixed(2),
    usdt: (v) => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    hash: (h) => h.slice(0, 8) + '…' + h.slice(-4),
    utc: (iso) => iso.slice(11, 16) + ' UTC',
    utcSec: (iso) => iso.slice(11, 19) + ' UTC',
    day: (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }),
    horizon: (m) => (m % 60 === 0 && m >= 60 ? m / 60 + ' h' : m + ' min'),
    money: (v) => '$' + Math.round(v).toLocaleString('en-US'),
  };

  // ---------- one call's replay, in ms ----------
  const TL = {
    bought: 1500, buyDur: 1500,
    revealed: 3500, revealDur: 650,
    win1: 4700, win2: 6250, winDur: 1300,
    compare: 7800, compareDur: 800,
    settle: 9300,
    release: 9900, releaseDur: 1500,
    endRight: 13200,
    clock: 9300, clockDur: 2600,
    refused: 12000,
    slash: 12900, slashDur: 1400,
    paid: 14400,
    endWrong: 17600,
    fade: 550, gap: 650,
  };
  const HSP_STAGES = ["seller’s terms", 'Payment Mandate', 'wallet signature', 'HSP Gateway'];

  function callLength(c) { return c.outcome === 'right' ? TL.endRight : TL.endWrong; }
  function moveOf(c) { return c.moveBps != null ? c.moveBps : Math.round((c.endTick - c.startTick) * 10) / 10; }

  // Phase of a call at time t (ms since it started). Pure, so the app can reuse it.
  function callPhase(c, t) {
    const wrong = c.outcome !== 'right';
    const s = { t, step: 0, phase: 'sealed', hspStage: -1, buyP: 0, revealP: 0, clockLeft: null, slashP: 0, verdict: false };
    if (t >= TL.bought) { s.step = 1; s.phase = 'buying'; s.buyP = prog(t, TL.bought, TL.bought + TL.buyDur); s.hspStage = Math.min(3, Math.floor(s.buyP * 4)); }
    if (t >= TL.bought + TL.buyDur) { s.phase = 'bought'; s.hspStage = 4; }
    if (t >= TL.revealed) { s.step = 2; s.phase = 'revealing'; s.revealP = prog(t, TL.revealed, TL.revealed + TL.revealDur); }
    if (t >= TL.revealed + TL.revealDur) s.phase = 'revealed';
    if (t >= TL.win1) { s.step = 3; s.phase = 'win1'; }
    if (t >= TL.win2) s.phase = 'win2';
    if (t >= TL.compare) { s.phase = 'compare'; s.verdict = true; }
    if (!wrong && t >= TL.settle) { s.step = 4; s.phase = 'kept'; }
    if (wrong && t >= TL.clock) {
      s.step = 4; s.phase = 'clock';
      const win = (c.settlement && c.settlement.refundWindowMin) || 30;
      if (c.settlement && c.settlement.kind === 'refunded') {
        const at = (c.settlement.minutesAfterVerdict || win) / win;
        s.clockLeft = win * 60 * (1 - Math.min(at, prog(t, TL.clock, TL.clock + TL.clockDur)));
        if (prog(t, TL.clock, TL.clock + TL.clockDur) >= at) s.phase = 'refunded';
      } else {
        s.clockLeft = win * 60 * (1 - prog(t, TL.clock, TL.clock + TL.clockDur));
        if (t >= TL.refused) s.phase = 'refused';
        if (t >= TL.slash) { s.phase = 'slashing'; s.slashP = prog(t, TL.slash, TL.slash + TL.slashDur); }
        if (t >= TL.paid) { s.phase = 'paid'; s.slashP = 1; }
      }
    }
    return s;
  }

  // ======================================================================
  class PoolField {
    constructor(opts) {
      this.canvas = opts.canvas;
      this.band = opts.band;
      this.dock = opts.dock || null;
      this.overlay = opts.overlay;
      this.ceiling = opts.ceiling || null;
      this.onState = opts.onState || null;
      this.reduced = !!opts.reducedMotion;
      this.ctx = this.canvas.getContext('2d');
      this.bleed = { x: 56, top: 40, bottom: 20 };
      this.pointer = { x: -1e4, y: -1e4, inside: false };
      this.events = [];
      this.hover = null;
      this.swapTag = { el: null, ev: null, shownAt: 0, nextAt: 0 };
      this.intro = { at: performance.now() };
      this.seq = { list: [], idx: 0, t0: performance.now() + 700, call: null };
      this.mode = 'wide';
      this.alive = true;
      this.visible = true;
      this._buildOverlay();
      this._bind();
      this.setData(opts.data, opts.sequence);
      if (this.reduced) this.renderStill();
      else this._loop();
      // entrance transforms shift rects for a moment; settle the layout once they are done
      this._settle = setTimeout(() => { this.layout(); if (this.reduced) this.renderStill(); }, 1400);
    }

    // ---------- data ----------
    setData(data, sequence) {
      this.data = data;
      this.events.length = 0;
      const pools = data.pools.slice();
      const main = pools.reduce((a, b) => (b.tvlUsd > a.tvlUsd ? b : a));
      this.pools = pools.map((p, i) => this._pool(p, p === main, i));
      this.main = this.pools.find((g) => g.isMain);
      const sats = this.pools.filter((g) => !g.isMain);
      sats.forEach((g, i) => { g.side = i === 0 ? -1 : 1; });
      const ids = sequence || data.heroSequence;
      const byId = Object.fromEntries((data.calls || []).map((c) => [c.id, c]));
      this.seq.list = (ids ? ids.map((id) => byId[id]).filter(Boolean) : data.calls || []).slice();
      if (!this.seq.list.length && data.calls && data.calls.length) this.seq.list = [data.calls[0]];
      this.seq.idx = 0;
      this.seq.call = this.seq.list[0] || null;
      this._labels();
      this.layout();
    }

    _pool(p, isMain, i) {
      const swaps = (p.swaps || []).slice().sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
      const g = { p, pair: p.pair, isMain, i, side: 0, swaps, vis: 1, target: 1, dots: null, cx: 0, cy: 0, rx: 0, ry: 0 };
      this._schedule(g);
      return g;
    }

    // spread a pool's real swaps over one long idle cycle, keeping their real order and rhythm
    _schedule(g) {
      const CYCLE = 38000;
      const t = g.swaps.map((s) => Date.parse(s.time));
      const w = t.map((v, i) => (i ? Math.sqrt(Math.max(0, (v - t[i - 1]) / 1000) + 4) : 0));
      const tot = w.reduce((a, b) => a + b, 0) || 1;
      let acc = 0;
      g.at = w.map((x) => { acc += x; return (acc / tot) * CYCLE * 0.94; });
      g.cycle = CYCLE;
      g.offset = g.isMain ? 0 : g.i * 11000;
      g.prevCt = -1;
    }

    _dotsFor(g, dotUsd) {
      const n = Math.max(24, Math.round(g.p.tvlUsd / dotUsd));
      if (g.dots && g.dots.n === n) return;
      const r = rng(hashSeed(g.pair) ^ 0x9e3779b9);
      const ux = new Float32Array(n), uy = new Float32Array(n), z = new Float32Array(n), ph = new Float32Array(n), sp = new Float32Array(n), rr = new Float32Array(n), ru = new Float32Array(n);
      const ox = new Float32Array(n), oy = new Float32Array(n);
      const B = 7, buckets = Array.from({ length: B }, () => []);
      for (let i = 0; i < n; i++) {
        let x, y, d;
        do { x = gauss(r) * 0.43; y = gauss(r) * 0.43; d = Math.hypot(x, y); } while (d > 1.06);
        ux[i] = x; uy[i] = y; ru[i] = d;
        z[i] = Math.pow(r(), 1.35);
        ph[i] = r() * TAU; sp[i] = 0.10 + r() * 0.16;
        rr[i] = 0.5 + z[i] * 0.78;
        const fall = 1 - 0.82 * Math.pow(clamp((d - 0.35) / 0.71, 0, 1), 1.4);
        const a = (0.16 + 0.66 * z[i]) * fall;
        buckets[Math.min(B - 1, Math.floor(a / 0.82 * B))].push(i);
      }
      const bucketAlpha = Array.from({ length: B }, (_, k) => ((k + 0.5) / B) * 0.82);
      g.dots = { n, ux, uy, z, ph, sp, rr, ru, ox, oy, buckets: buckets.map((b) => Uint32Array.from(b)), bucketAlpha };
    }

    // ---------- DOM bits owned by the field ----------
    _buildOverlay() {
      const ov = this.overlay;
      ov.querySelectorAll('[data-pf]').forEach((n) => n.remove());
      this.tip = document.createElement('div');
      this.tip.className = 'pf-tip'; this.tip.dataset.pf = '1'; this.tip.setAttribute('role', 'status');
      ov.appendChild(this.tip);
      const st = document.createElement('div');
      st.className = 'pf-swap'; st.dataset.pf = '1'; st.setAttribute('aria-hidden', 'true');
      ov.appendChild(st);
      this.swapTag.el = st;
    }

    _labels() {
      const ov = this.overlay;
      ov.querySelectorAll('.pf-label').forEach((n) => n.remove());
      this.pools.forEach((g) => {
        const d = document.createElement('div');
        d.className = 'pf-label';
        d.dataset.pf = '1';
        d.innerHTML = `<i aria-hidden="true"></i><b>${esc(g.pair)}</b><span class="num">${fmt.money(g.p.tvlUsd)}</span>` +
          `<span class="pf-label-more">liquidity. 1 dot ≈ <span class="num" data-dot></span>, last ${g.swaps.length} real swaps replayed</span>`;
        d.tabIndex = 0;
        d.setAttribute('aria-label', `${esc(g.pair)} pool, ${fmt.money(g.p.tvlUsd)} of liquidity`);
        ov.appendChild(d);
        g.label = d;
      });
    }

    _bind() {
      const move = (e) => {
        const r = this.band.getBoundingClientRect();
        this.pointer.x = e.clientX - r.left; this.pointer.y = e.clientY - r.top; this.pointer.inside = true;
        if (this.reduced) this._hoverPick(performance.now());
      };
      const leave = () => { this.pointer.x = this.pointer.y = -1e4; this.pointer.inside = false; this.hover = null; this.tip.classList.remove('on'); };
      this.band.addEventListener('pointermove', move, { passive: true });
      this.band.addEventListener('pointerleave', leave);
      this._ro = new ResizeObserver(() => { this.layout(); if (this.reduced) this.renderStill(); });
      this._ro.observe(this.band);
      if (this.dock) this._ro.observe(this.dock);
      this._io = new IntersectionObserver((es) => { this.visible = es[0].isIntersecting; }, { threshold: 0 });
      this._io.observe(this.band);
      this._unbind = () => { this.band.removeEventListener('pointermove', move); this.band.removeEventListener('pointerleave', leave); this._ro.disconnect(); this._io.disconnect(); };
    }

    // ---------- layout ----------
    layout() {
      const band = this.band;
      const W = band.clientWidth, H = band.clientHeight;
      if (!W || !H || !this.pools) return;
      const mode = getComputedStyle(band).getPropertyValue('--pf-mode').trim() || 'wide';
      this.mode = mode;
      this.W = W; this.H = H;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      this.dpr = dpr;
      const cw = W + this.bleed.x * 2, ch = H + this.bleed.top + this.bleed.bottom;
      const cv = this.canvas;
      cv.style.left = -this.bleed.x + 'px'; cv.style.top = -this.bleed.top + 'px';
      cv.style.width = cw + 'px'; cv.style.height = ch + 'px';
      if (cv.width !== Math.round(cw * dpr) || cv.height !== Math.round(ch * dpr)) { cv.width = Math.round(cw * dpr); cv.height = Math.round(ch * dpr); }
      const main = this.main;
      const dock = this.dock;

      if (mode === 'wide') {
        const tagW = dock ? dock.offsetWidth : 320, tagH = dock ? dock.offsetHeight : 210;
        const tagL = W - tagW;
        main.rx = Math.min(W * 0.245, (tagL - 46 - W / 2) / 1.08, 340);
        main.ry = main.rx / 2.2;
        const satDims = (g) => { const ratio = g.p.tvlUsd / main.p.tvlUsd; const ry = Math.sqrt(main.rx * main.ry * ratio / 1.9); return [ry * 1.9, ry]; };
        const satRy = () => Math.max(0, ...this.pools.filter((g) => !g.isMain).map((g) => satDims(g)[1]));
        // the tag may rise beside the CTAs on short screens, never above the text it would touch
        let ceil = -24;
        if (this.ceiling) {
          const cr = this.ceiling.getBoundingClientRect(), br = band.getBoundingClientRect();
          ceil = Math.min(-24, cr.bottom - br.top + 16);
        }
        let rise = 0;
        const need = () => Math.max(2.24 * main.ry, tagH - rise + 30 + 2.24 * satRy()) + 44;
        // use spare height for a rounder main cloud
        const roomRy = (H - 52) / 2.24;
        if (roomRy > main.ry) main.ry = Math.min(roomRy, main.rx / 1.8);
        while (need() > H && main.ry > main.rx / 2.2) main.ry -= 1;
        if (need() > H) rise = Math.min(Math.max(0, -ceil), need() - H);
        if (need() > H) {
          // short viewport: flatten the clouds rather than collide
          const k = clamp((H - 44) / (need() - 44), 0.62, 1);
          main.ry *= k; main.rx *= Math.sqrt(k);
        }
        const N = Math.min(need(), Math.max(H, 0));
        const top = Math.max(0, (H - need()) * 0.32);
        const yF = top + N - 30, bottom = yF - 10;
        main.cx = W / 2; main.cy = bottom - 1.08 * main.ry;
        this.pools.forEach((g) => {
          if (g.isMain) return;
          const [rx, ry] = satDims(g);
          g.rx = rx; g.ry = ry; g.cy = bottom - 1.08 * ry;
          g.cx = g.side > 0 ? W - tagW / 2 : tagW / 2;
          g.target = 1;
        });
        main.target = 1;
        const right = this.pools.find((g) => g.side > 0);
        let tagTop = top + 2;
        if (right) tagTop = Math.min(tagTop, right.cy - 1.08 * right.ry - 30 - tagH);
        tagTop = Math.max(ceil, tagTop);
        if (dock) { dock.style.top = tagTop + 'px'; }
        this.tagRect = { l: tagL, t: tagTop, r: W, b: tagTop + tagH, w: tagW, h: tagH };
        this.floorY = yF;
        this.swapSlot = { l: 0, t: Math.max(0, tagTop) + 6, w: Math.min(250, tagW - 30) };
      } else {
        // compact: one cloud (the active call's pool) with the tag docked under it
        const stageH = parseFloat(getComputedStyle(band).getPropertyValue('--pf-stage')) || 190;
        const rx0 = Math.min(W / 2 - 6, 250);
        const ry0 = Math.min(rx0 / 2.3, (stageH - 46) / 2.2);
        const yF = stageH - 28, bottom = yF - 8;
        this.pools.forEach((g) => {
          const s = Math.sqrt(g.p.tvlUsd / main.p.tvlUsd);
          g.rx = rx0 * s; g.ry = ry0 * s; g.cx = W / 2; g.cy = Math.min(bottom - 1.08 * g.ry, stageH / 2 - 4);
        });
        const tTop = dock ? dock.offsetTop : stageH + 26;
        this.tagRect = dock ? { l: dock.offsetLeft, t: tTop, r: dock.offsetLeft + dock.offsetWidth, b: tTop + dock.offsetHeight, w: dock.offsetWidth, h: dock.offsetHeight } : null;
        if (dock) dock.style.top = '';
        this.floorY = yF;
        this.swapSlot = null;
      }

      // one dot = the same number of dollars in every pool
      const area = Math.PI * main.rx * main.ry;
      const target = clamp(area / (mode === 'wide' ? 24 : 28), 500, 4400);
      const raw = main.p.tvlUsd / target;
      const nice = [100, 200, 250, 500, 1000, 2000, 5000].reduce((a, b) => (Math.abs(b - raw) < Math.abs(a - raw) ? b : a));
      this.dotUsd = nice;
      this.pools.forEach((g) => this._dotsFor(g, nice));
      this._placeLabels();
    }

    _placeLabels() {
      const compact = this.mode !== 'wide';
      this.pools.forEach((g) => {
        const d = g.label; if (!d) return;
        d.querySelector('[data-dot]').textContent = '$' + this.dotUsd.toLocaleString('en-US');
        d.style.top = this.floorY + 'px';
        if (compact) {
          // sits just left of the leader that drops from the cloud to the tag
          d.style.left = Math.max(0, g.cx + g.rx * 0.46 - 14 - d.offsetWidth) + 'px';
          d.style.transform = 'none';
          d.classList.add('is-left');
        } else {
          d.style.left = g.cx + 'px';
          d.style.transform = 'translateX(-50%)';
          d.classList.remove('is-left');
        }
      });
    }

    // ---------- sequence ----------
    playCall(c) {
      if (typeof c === 'string') c = (this.data.calls || []).find((x) => x.id === c);
      if (!c) return;
      const i = this.seq.list.indexOf(c);
      if (i >= 0) this.seq.idx = i; else { this.seq.list.splice(this.seq.idx + 1, 0, c); this.seq.idx += 1; }
      this.seq.call = c;
      this.seq.t0 = performance.now() + 150;
      if (this.reduced) this.renderStill(c);
    }

    addSwap(pair, s) {
      const g = this.pools.find((x) => x.pair === pair);
      if (!g) return;
      g.swaps.push(s);
      this._spawn(g, s, performance.now());
    }

    destroy() { this.alive = false; clearTimeout(this._settle); this._unbind && this._unbind(); }

    // ---------- events ----------
    _spawn(g, s, now) {
      const r = rng(hashSeed(s.tx || s.time));
      const ex = clamp(gauss(r) * 0.3, -0.78, 0.78), ey = clamp(gauss(r) * 0.26, -0.62, 0.62);
      const root = Math.sqrt(Math.max(0.01, s.usdt));
      this.events.push({ g, s, born: now, ux: ex, uy: ey, dir: s.side === 'buy' ? -1 : 1, root, life: 7000 });
    }

    _tickSwaps(now) {
      this.pools.forEach((g) => {
        if (!g.swaps.length) return;
        const ct = (now - this.intro.at + g.offset) % g.cycle;
        const pc = g.prevCt;
        if (pc >= 0) {
          for (let i = 0; i < g.at.length; i++) {
            const a = g.at[i];
            const hit = pc <= ct ? a > pc && a <= ct : a > pc || a <= ct;
            if (hit) this._spawn(g, g.swaps[i], now);
          }
        }
        g.prevCt = ct;
      });
      for (let i = this.events.length - 1; i >= 0; i--) if (now - this.events[i].born > this.events[i].life) this.events.splice(i, 1);
    }

    _prewarm(now, ms) {
      this.events.length = 0;
      this.pools.forEach((g) => {
        const ct = (now - this.intro.at + g.offset) % g.cycle;
        g.at.forEach((a, i) => {
          const age = (((ct - a) % g.cycle) + g.cycle) % g.cycle;
          if (age < ms) this._spawn(g, g.swaps[i], now - age);
        });
        g.prevCt = ct;
      });
    }

    // ---------- judged call geometry ----------
    _judge(c, t) {
      const g = this.pools.find((x) => x.pair === c.market);
      if (!g) return null;
      const mv = moveOf(c), sign = c.direction === 'down' ? -1 : 1, thr = sign * c.thresholdBps;
      const lo = Math.min(0, mv, thr), hi = Math.max(0, mv, thr), span = Math.max(hi - lo, 1);
      const ySpan = Math.max(0.52, 30 / g.ry), xSpan = Math.max(0.44, 40 / g.rx);
      const yu = (b) => ySpan - ((b - lo) / span) * ySpan * 2;
      const x1 = -xSpan, x2 = xSpan;
      const W1 = TL.win1, W2 = TL.win2, D = TL.winDur;
      const rel = 1 - easeIO(prog(t, TL.release, TL.release + TL.releaseDur));
      const cond = (w) => easeIO(prog(t, w + 380, w + D - 80)) * 0.93 * rel;
      const stripe = (w) => prog(t, w, w + 260) * (1 - prog(t, w + D - 300, w + D));
      const stripeW = (w) => 0.1 * (1 - 0.8 * easeIO(prog(t, w + 380, w + D - 80)));
      const ok = c.outcome === 'right';
      return {
        g, ok, mv, thr,
        y0: yu(0), y1: yu(mv), yT: yu(thr),
        w: [
          { xu: x1, yu: yu(0), cond: cond(W1), stripe: stripe(W1), sw: stripeW(W1), pt: prog(t, W1 + D - 420, W1 + D - 60) },
          { xu: x2, yu: yu(mv), cond: cond(W2), stripe: stripe(W2), sw: stripeW(W2), pt: prog(t, W2 + D - 420, W2 + D - 60) },
        ],
        base: prog(t, TL.compare, TL.compare + 300),
        moveP: easeOut(prog(t, TL.compare + 150, TL.compare + TL.compareDur)),
        pulse: prog(t, TL.compare + TL.compareDur - 100, TL.compare + TL.compareDur + 900),
      };
    }

    // ---------- frame ----------
    _loop() {
      const step = (now) => {
        if (!this.alive) return;
        if (this.visible && !document.hidden) this.frame(now);
        requestAnimationFrame(step);
      };
      this._prewarm(performance.now(), 6000);
      requestAnimationFrame(step);
    }

    _advance(now) {
      let c = this.seq.call;
      if (!c) return { c: null, t: -1, alpha: 0 };
      let t = now - this.seq.t0;
      const len = callLength(c);
      if (t > len + TL.gap) {
        this.seq.idx = (this.seq.idx + 1) % this.seq.list.length;
        c = this.seq.call = this.seq.list[this.seq.idx];
        this.seq.t0 = now; t = 0;
      }
      const alpha = t < 0 ? 0 : Math.min(prog(t, 0, 420), 1 - prog(t, len - TL.fade, len));
      return { c, t, alpha };
    }

    // fixed = { c, t, alpha } draws one frozen moment (reduced motion); otherwise the sequence advances
    frame(now, fixed) {
      const still = fixed || null;
      const ctx = this.ctx, dpr = this.dpr, W = this.W, H = this.H;
      if (!W) return;
      const { c, t, alpha } = still ? still : this._advance(now);
      const ph = c ? callPhase(c, Math.max(0, t)) : null;
      const J = c && t >= 0 ? this._judge(c, t) : null;
      const compact = this.mode !== 'wide';
      if (!still) this._tickSwaps(now);

      // which pools are on stage (compact shows only the active call's pool)
      this.pools.forEach((g) => {
        g.target = compact ? (c ? (g.pair === c.market ? 1 : 0) : g.isMain ? 1 : 0) : 1;
        g.vis += (g.target - g.vis) * (still ? 1 : 0.07);
        if (Math.abs(g.target - g.vis) < 0.002) g.vis = g.target;
      });

      ctx.setTransform(dpr, 0, 0, dpr, this.bleed.x * dpr, this.bleed.top * dpr);
      ctx.clearRect(-this.bleed.x, -this.bleed.top, W + this.bleed.x * 2, H + this.bleed.top + this.bleed.bottom);

      const entr = still ? 1 : expoOut((now - this.intro.at) / 1100);
      const ts = still ? 3.2 : now / 1000;
      const px = this.pointer.x, py = this.pointer.y, R = 86;

      // ---- liquidity field ----
      for (const g of this.pools) {
        if (g.vis < 0.01 || !g.dots) continue;
        const D = g.dots, n = D.n;
        const jw = J && J.g === g ? J.w : null;
        const nearPtr = px > g.cx - g.rx * 1.2 - R && px < g.cx + g.rx * 1.2 + R && py > g.cy - g.ry * 1.3 - R && py < g.cy + g.ry * 1.3 + R;
        const scale = 0.94 + 0.06 * entr;
        if (!this._xs || this._xs.length < n) { this._xs = new Float32Array(n); this._ys = new Float32Array(n); }
        const xs = this._xs, ys = this._ys;
        for (let i = 0; i < n; i++) {
          const z = D.z[i], a = D.sp[i] * ts + D.ph[i];
          const amp = 1.1 + z * 2.4;
          let x = g.cx + D.ux[i] * g.rx * scale + Math.cos(a) * amp;
          let y = g.cy + D.uy[i] * g.ry * scale + Math.sin(a * 1.31) * amp * 0.7 + Math.sin(D.ux[i] * 5.2 + ts * 0.45) * 1.1;
          // the cursor gently parts the field (critically damped)
          let tx = 0, ty = 0;
          if (nearPtr && !still) {
            const dx = x - px, dy = y - py, dd = dx * dx + dy * dy;
            if (dd < R * R && dd > 0.01) { const d = Math.sqrt(dd), k = (1 - d / R); const f = k * k * 26 * (0.6 + z * 0.6); tx = (dx / d) * f; ty = (dy / d) * f; }
          }
          D.ox[i] += (tx - D.ox[i]) * 0.085; D.oy[i] += (ty - D.oy[i]) * 0.085;
          x += D.ox[i]; y += D.oy[i];
          // two TWAP windows condense out of the field into the real start / end ticks
          if (jw) {
            const hw = Math.max(0.062, 9 / g.rx);
            for (let k = 0; k < 2; k++) {
              const w = jw[k]; if (w.cond <= 0) continue;
              const q = Math.abs(D.ux[i] - w.xu) / hw; if (q >= 1.3) continue;
              const m = (q < 0.8 ? 1 : 1 - easeIO((q - 0.8) / 0.5)) * w.cond;
              // every dot in the window collapses into a tight knot on the tick
              const kx = g.cx + w.xu * g.rx + (D.ux[i] - w.xu) * g.rx * 0.16 + Math.cos(D.ph[i]) * 1.6;
              const ky = g.cy + w.yu * g.ry + D.uy[i] * 9 + Math.sin(D.ph[i]) * 1.6;
              x += (kx - x) * m; y += (ky - y) * m;
            }
          }
          xs[i] = x; ys[i] = y;
        }
        if (this.debug) { (this._dbg || (this._dbg = {}))[g.pair] = { xs: Array.from(xs.subarray(0, n)), ys: Array.from(ys.subarray(0, n)), vis: g.vis }; }
        const ga = g.vis;
        for (let b = 0; b < D.buckets.length; b++) {
          const idx = D.buckets[b]; if (!idx.length) continue;
          ctx.fillStyle = `rgba(24,19,26,${(D.bucketAlpha[b] * ga).toFixed(3)})`;
          ctx.beginPath();
          for (let j = 0; j < idx.length; j++) {
            const i = idx[j];
            if (entr < 1 && D.ru[i] > entr * 1.15) continue;
            const r = D.rr[i];
            ctx.moveTo(xs[i] + r, ys[i]); ctx.arc(xs[i], ys[i], r, 0, TAU);
          }
          ctx.fill();
        }
      }

      // ---- real swaps: a ring that expands and fades, a streak up (buy) or down (sell) ----
      ctx.lineCap = 'round';
      const hits = [];
      for (const e of this.events) {
        const g = e.g; if (g.vis < 0.02) continue;
        const age = (still ? 2200 + (e.root % 1) * 1500 : now - e.born);
        if (age < 0) continue;
        const x = g.cx + e.ux * g.rx, y0 = g.cy + e.uy * g.ry;
        const L = Math.min(3 + e.root * 1.55, g.ry * 0.5);
        const grow = easeOut(age / 650);
        const head = y0 + e.dir * L * grow;
        const fade = 1 - prog(age, 2400, e.life);
        if (age < 1500 && !still) {
          const p = easeOut(age / 1500);
          ctx.strokeStyle = `rgba(24,19,26,${(0.42 * (1 - p) * g.vis).toFixed(3)})`; ctx.lineWidth = 1;
          ctx.beginPath(); ctx.arc(x, y0, 1.5 + p * Math.min(4 + e.root * 1.15, g.ry * 0.62), 0, TAU); ctx.stroke();
        }
        const sa = (1 - prog(age, 900, 2800)) * 0.5 * g.vis;
        if (sa > 0.01) {
          const grd = ctx.createLinearGradient(x, y0, x, head);
          grd.addColorStop(0, 'rgba(24,19,26,0)'); grd.addColorStop(1, `rgba(24,19,26,${sa.toFixed(3)})`);
          ctx.strokeStyle = grd; ctx.lineWidth = 1.1;
          ctx.beginPath(); ctx.moveTo(x, y0); ctx.lineTo(x, head); ctx.stroke();
        }
        const hr = Math.min(2.5, 1.2 + e.root * 0.07);
        ctx.fillStyle = `rgba(24,19,26,${(0.82 * fade * g.vis).toFixed(3)})`;
        ctx.beginPath(); ctx.arc(x, head, hr, 0, TAU); ctx.fill();
        e.x = x; e.y = head; e.y0 = y0; e.hr = hr; e.age = age;
        if (fade > 0.25) hits.push(e);
      }
      this._hits = hits;

      // ---- the call: windows, ticks, threshold, move ----
      const A = `rgba(200,22,96,`; // accent
      if (J && alpha > 0) {
        const g = J.g, va = alpha * g.vis;
        const top = g.cy - g.ry * 1.04, bot = g.cy + g.ry * 1.04;
        J.w.forEach((w) => {
          const x = g.cx + w.xu * g.rx;
          if (w.stripe > 0.01) {
            const half = Math.max(1.5, w.sw * g.rx);
            ctx.fillStyle = A + (0.06 * w.stripe * va).toFixed(3) + ')';
            ctx.fillRect(x - half, top, half * 2, bot - top);
            ctx.strokeStyle = A + (0.42 * w.stripe * va).toFixed(3) + ')'; ctx.lineWidth = 1;
            ctx.beginPath(); ctx.moveTo(x - half, top); ctx.lineTo(x - half, bot); ctx.moveTo(x + half, top); ctx.lineTo(x + half, bot); ctx.stroke();
          }
        });
        const P = J.w.map((w) => ({ x: g.cx + w.xu * g.rx, y: g.cy + w.yu * g.ry, a: w.pt * va }));
        const yT = g.cy + J.yT * g.ry;
        if (J.base > 0) {
          const a = J.base * va;
          ctx.strokeStyle = `rgba(24,19,26,${(0.38 * a).toFixed(3)})`; ctx.lineWidth = 1; ctx.setLineDash([]);
          ctx.beginPath(); ctx.moveTo(P[0].x, P[0].y); ctx.lineTo(P[1].x + 16, P[0].y); ctx.stroke();
          ctx.strokeStyle = A + (0.9 * a).toFixed(3) + ')'; ctx.setLineDash([3, 3]);
          ctx.beginPath(); ctx.moveTo(P[1].x - 24, yT); ctx.lineTo(P[1].x + 24, yT); ctx.stroke(); ctx.setLineDash([]);
          // tiny end caps on the threshold so it reads as a gauge mark
          ctx.beginPath(); ctx.moveTo(P[1].x - 24, yT - 3); ctx.lineTo(P[1].x - 24, yT + 3); ctx.moveTo(P[1].x + 24, yT - 3); ctx.lineTo(P[1].x + 24, yT + 3); ctx.stroke();
        }
        if (J.moveP > 0) {
          const ye = P[0].y + (P[1].y - P[0].y) * J.moveP;
          ctx.strokeStyle = A + (0.95 * va).toFixed(3) + ')'; ctx.lineWidth = 1.4;
          ctx.beginPath(); ctx.moveTo(P[1].x, P[0].y); ctx.lineTo(P[1].x, ye); ctx.stroke(); ctx.lineWidth = 1;
        }
        P.forEach((p, k) => {
          if (p.a <= 0) return;
          ctx.fillStyle = `rgba(246,243,241,${(0.9 * p.a).toFixed(3)})`;
          ctx.beginPath(); ctx.arc(p.x, p.y, 5.2, 0, TAU); ctx.fill();
          ctx.fillStyle = A + p.a.toFixed(3) + ')';
          ctx.beginPath(); ctx.arc(p.x, p.y, 3.1, 0, TAU); ctx.fill();
          ctx.strokeStyle = A + (0.45 * p.a).toFixed(3) + ')';
          ctx.beginPath(); ctx.arc(p.x, p.y, 7.5, 0, TAU); ctx.stroke();
        });
        if (J.pulse > 0 && J.pulse < 1) {
          const p = easeOut(J.pulse);
          ctx.strokeStyle = A + (0.55 * (1 - p) * va).toFixed(3) + ')';
          ctx.beginPath(); ctx.arc(P[1].x, P[1].y, 7.5 + p * 16, 0, TAU); ctx.stroke();
        }
      }

      // ---- leader: the call tag docks to the pool that judges it ----
      if (c && this.tagRect && alpha > 0) {
        const g = this.pools.find((x) => x.pair === c.market);
        if (g && g.vis > 0.02) this._leader(g, alpha * g.vis, now);
      }

      // ---- one swap at a time gets a tag ----
      this._swapTag(now, ph, still);
      if (!still) this._hoverPick(now);
      if (this.onState && c) this.onState({ call: c, ...ph, alpha, mode: this.mode, dotUsd: this.dotUsd });
      this._updateLabelState(c);
    }

    _leader(g, a, now) {
      const ctx = this.ctx, T = this.tagRect, A = 'rgba(200,22,96,';
      let pts;
      if (this.mode === 'wide') {
        if (g.cx > T.l && g.cx < T.r) {
          const yTop = g.cy - g.ry * 0.9;
          pts = [[g.cx, T.b], [g.cx, yTop]];
        } else if (g.cx < T.l) {
          const yL = clamp(g.cy - g.ry * 0.32, T.t + 34, T.b - 34);
          const du = (yL - g.cy) / g.ry;
          const xr = g.cx + g.rx * Math.sqrt(Math.max(0, 1 - du * du)) * 0.9;
          if (g.isMain) pts = [[T.l, yL], [xr, yL]];
          else { const yb = this.floorY + 30; pts = [[T.l + 24, T.b], [T.l + 24, yb], [g.cx + g.rx * 0.5, yb], [g.cx + g.rx * 0.5, g.cy + g.ry * 0.8]]; }
        } else pts = [[T.r, T.t + 40], [g.cx, T.t + 40], [g.cx, g.cy - g.ry * 0.9]];
      } else {
        const x = g.cx + g.rx * 0.46;
        const du = (x - g.cx) / g.rx;
        const yb = g.cy + g.ry * Math.sqrt(Math.max(0, 1 - du * du)) * 0.86;
        pts = [[x, T.t], [x, yb]];
      }
      ctx.strokeStyle = A + (0.6 * a).toFixed(3) + ')'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.stroke();
      const e = pts[pts.length - 1];
      ctx.fillStyle = `rgba(246,243,241,${(0.9 * a).toFixed(3)})`;
      ctx.beginPath(); ctx.arc(e[0], e[1], 4.2, 0, TAU); ctx.fill();
      ctx.fillStyle = A + a.toFixed(3) + ')';
      ctx.beginPath(); ctx.arc(e[0], e[1], 2.3, 0, TAU); ctx.fill();
    }

    _swapTag(now, ph, still) {
      const st = this.swapTag, el = st.el;
      const busy = ph && ph.step >= 3;
      const slot = this.swapSlot;
      if (!slot || still) { el.classList.remove('on'); st.ev = null; return; }
      if (st.ev && (now - st.shownAt > 3400 || busy || !this.events.includes(st.ev))) { st.ev = null; el.classList.remove('on'); st.nextAt = now + 900; }
      if (!st.ev && !busy && now > st.nextAt) {
        const cand = this.events.filter((e) => e.g.isMain && now - e.born < 260 && e.ux < -0.2 && e.age != null);
        if (cand.length) {
          const e = cand[cand.length - 1];
          st.ev = e; st.shownAt = now; st.nextAt = now + 4600;
          const s = e.s, base = esc(e.g.pair.split('/')[0]);
          el.innerHTML = `<span class="pf-swap-h"><b>${s.side === 'buy' ? 'Buy' : 'Sell'}</b> <span class="num">${fmt.usdt(s.usdt)} USDT</span> <span class="pf-dim">${s.side === 'buy' ? 'for' : 'of'} ${base}</span></span>` +
            `<span class="pf-swap-m num">${fmt.utcSec(s.time)} · tick ${fmt.tick(s.tick)}</span>`;
          el.style.left = slot.l + 'px'; el.style.top = slot.t + 'px';
          el.classList.add('on');
        }
      }
      if (st.ev && st.ev.x != null) {
        const e = st.ev, ctx = this.ctx;
        const a = Math.min(prog(now - st.shownAt, 0, 350), 1 - prog(now - st.shownAt, 3000, 3400));
        const r = el.getBoundingClientRect(), b = this.band.getBoundingClientRect();
        const x0 = r.right - b.left + 8, y0 = r.top - b.top + r.height / 2;
        const ex = e.x, ey = e.y0;
        const yH = y0, xv = ex;
        ctx.strokeStyle = `rgba(24,19,26,${(0.34 * a).toFixed(3)})`; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(x0, yH); ctx.lineTo(xv, yH); ctx.lineTo(xv, ey - (ey > yH ? 9 : -9)); ctx.stroke();
        ctx.beginPath(); ctx.arc(ex, ey, 7, 0, TAU); ctx.stroke();
      }
    }

    _hoverPick(now) {
      const hits = this._hits || [];
      const px = this.pointer.x, py = this.pointer.y;
      let best = null, bd = 1e9;
      for (const e of hits) { const d = Math.hypot(e.x - px, e.y - py); if (d < Math.max(10, e.hr + 7) && d < bd) { bd = d; best = e; } }
      if (best !== this.hover) {
        this.hover = best;
        if (best) {
          const s = best.s, base = esc(best.g.pair.split('/')[0]);
          this.tip.innerHTML = `<b>${s.side === 'buy' ? 'Buy' : 'Sell'} ${fmt.usdt(s.usdt)} USDT ${s.side === 'buy' ? 'for' : 'of'} ${base}</b>` +
            `<span class="num">${fmt.day(s.time)} ${fmt.utcSec(s.time)}${s.block ? ' · block ' + s.block.toLocaleString('en-US') : ''}</span>` +
            `<span class="num">tick after ${fmt.tick(s.tick)} · ${esc(fmt.hash(s.tx))}</span>`;
          this.tip.classList.add('on');
        } else this.tip.classList.remove('on');
      }
      if (best) {
        const tw = this.tip.offsetWidth, th = this.tip.offsetHeight;
        let x = best.x + 14, y = best.y - th - 12;
        if (x + tw > this.W) x = best.x - tw - 14;
        if (y < -this.bleed.top) y = best.y + 14;
        this.tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
      }
    }

    _updateLabelState(c) {
      const m = c ? c.market : null;
      if (m === this._activeMarket && this.mode === this._labelMode) return;
      this._activeMarket = m; this._labelMode = this.mode;
      this.pools.forEach((g) => {
        if (!g.label) return;
        g.label.classList.toggle('is-active', g.pair === m);
        g.label.classList.toggle('is-off', this.mode !== 'wide' && g.pair !== m);
      });
    }

    // settled state for prefers-reduced-motion: the first call, judged and kept, nothing moving
    renderStill(c) {
      c = c || this.seq.list[0];
      if (!c || !this.W) return;
      const now = performance.now();
      this.events.length = 0;
      this.pools.forEach((g) => { g.swaps.slice(-6).forEach((s) => { this._spawn(g, s, now); }); g.vis = this.mode === 'wide' || g.pair === c.market ? 1 : 0; });
      this.seq.call = c;
      const t = c.outcome === 'right' ? TL.settle + 200 : TL.paid + 200;
      // keep the condensed ticks visible in the still frame
      const saved = TL.release; TL.release = 1e9;
      this.frame(now, { c, t, alpha: 1 });
      TL.release = saved;
    }
  }

  // ======================================================================
  // CallTag — renders the call state into the docked tag (plain DOM, diffed).
  class CallTag {
    constructor(el) {
      this.el = el;
      this.q = (s) => el.querySelector(s);
      this.f = {
        seller: this.q('[data-f=seller]'), terms: this.q('[data-f=terms]'), hash: this.q('[data-f=hash]'),
        dir: this.q('[data-f=dir]'), dirIcon: this.q('[data-f=dir-icon]'), seal: this.q('.c-seal'),
        status: this.q('[data-f=status]'), steps: [...el.querySelectorAll('.c-steps li')], rail: this.q('.c-rail'),
        pulse: this.q('.c-pulse'), clock: this.q('.c-clock circle'), wipe: this.q('.c-hatch'), market: this.q('[data-f=market]'),
      };
      this.k = {};
    }
    set(key, val, fn) { if (this.k[key] !== val) { this.k[key] = val; fn(val); } }
    render(s) {
      const c = s.call, f = this.f, el = this.el;
      const wrong = c.outcome !== 'right';
      this.set('alpha', Math.round(s.alpha * 50) / 50, (v) => { el.style.setProperty('--c-alpha', v); });
      this.set('id', c.id, () => {
        f.seller.textContent = c.seller;
        f.market.textContent = c.market;
        f.terms.textContent = `≥ ${c.thresholdBps} bps in ${fmt.horizon(c.horizonMin)} · ${fmt.usd(c.priceUsd)}`;
        f.hash.textContent = fmt.hash(c.sealHash);
        f.dir.textContent = c.direction === 'down' ? 'Down' : 'Up';
        f.dirIcon.style.transform = c.direction === 'down' ? 'rotate(180deg)' : '';
        el.dataset.outcome = c.outcome;
      });
      const sealed = s.phase === 'sealed' || s.phase === 'buying' || s.phase === 'bought';
      this.set('seal', sealed ? 'sealed' : s.phase === 'revealing' ? 'revealing' : 'open', (v) => { f.seal.dataset.state = v; });
      if (s.phase === 'revealing') f.wipe.style.clipPath = `inset(0 0 0 ${(easeIO(s.revealP) * 100).toFixed(1)}%)`;
      else this.set('wipe', sealed ? 0 : 1, (v) => { f.wipe.style.clipPath = v ? 'inset(0 0 0 100%)' : 'inset(0 0 0 0)'; });
      // stepper
      this.set('step', s.step + (wrong && s.step >= 3 && s.verdict ? 'x' : ''), () => {
        f.steps.forEach((li, i) => {
          li.classList.toggle('done', i < s.step || (i === 4 && (s.phase === 'kept' || s.phase === 'paid' || s.phase === 'refunded')));
          li.classList.toggle('now', i === s.step && !(i === 4 && (s.phase === 'kept' || s.phase === 'paid' || s.phase === 'refunded')));
        });
      });
      this.set('step4', s.phase, () => {
        f.steps.forEach((li, i) => {
          const fin = i === 4 && (s.phase === 'kept' || s.phase === 'paid' || s.phase === 'refunded');
          li.classList.toggle('done', i < s.step || fin);
          li.classList.toggle('now', i === s.step && !fin);
        });
        el.dataset.phase = s.phase;
      });
      // rail: HSP pulse buyer → seller, slash seller → buyer
      let pulse = null;
      if (s.phase === 'buying') pulse = 1 - easeIO(s.buyP);
      if (s.phase === 'slashing') pulse = easeIO(s.slashP);
      this.set('pulse', pulse == null ? -1 : Math.round(pulse * 400) / 400, (v) => {
        f.pulse.style.opacity = v < 0 ? 0 : 1;
        if (v >= 0) f.pulse.style.left = (v * 100).toFixed(2) + '%';
      });
      this.set('rail', s.phase, (v) => { f.rail.dataset.phase = v; });
      if (s.clockLeft != null) this.set('clk', Math.round(s.clockLeft), (v) => {
        const win = ((c.settlement && c.settlement.refundWindowMin) || 30) * 60;
        f.clock.style.strokeDashoffset = (37.7 * (1 - v / win)).toFixed(2);
      });
      // narration
      const m = (x) => `<span class="num">${x}</span>`;
      const mv = moveOf(c), sign = c.direction === 'down' ? -1 : 1;
      const need = `${fmt.bps(sign * c.thresholdBps)} needed`;
      const clk = s.clockLeft != null ? `${String(Math.floor(s.clockLeft / 60)).padStart(2, '0')}:${String(Math.floor(s.clockLeft % 60)).padStart(2, '0')}` : '';
      const st = {
        sealed: `Sealed on HSK mainnet, bond ${m(c.bondUsdt.toFixed(2) + ' USDT')} locked`,
        buying: `Paying ${m(fmt.usd(c.priceUsd))} through HSP: ${HSP_STAGES[Math.max(0, s.hspStage)]}`,
        bought: `Paid through HSP, ${m('payment-safe')}`,
        revealing: 'Revealed after the sale, checked against the seal',
        revealed: 'Revealed after the sale, matches the seal',
        win1: `Start: pool TWAP to ${m(fmt.utc(c.startAt))}, tick ${m(fmt.tick(c.startTick))}`,
        win2: `End: pool TWAP to ${m(fmt.utc(c.endAt))}, tick ${m(fmt.tick(c.endTick))}`,
        compare: `<b class="c-mv">${fmt.bps(mv)} bps</b> against ${need}. <b>${wrong ? 'Wrong' : 'Right'}</b>`,
        kept: `<b class="c-mv">${fmt.bps(mv)} bps</b> Right. ${esc(c.seller)} keeps ${m(fmt.usd(c.priceUsd))}, bond unlocks`,
        clock: `<b class="c-mv">${fmt.bps(mv)} bps</b> Wrong. Refund due through HSP in ${m(clk)}`,
        refunded: `Wrong. Refunded through HSP after ${m(((c.settlement && c.settlement.minutesAfterVerdict) || '') + ' min')}`,
        refused: `No refund from ${esc(c.seller)}. Anyone can slash the bond`,
        slashing: `Slashing ${esc(c.seller)}’s bond: ${m(fmt.usd((c.settlement && c.settlement.paidToBuyerUsd) || 0))} on its way to you`,
        paid: `Bond slashed. ${m(fmt.usd(c.settlement.paidToBuyerUsd || 0))} paid to you on HSK mainnet`,
      };
      const key = s.phase === 'buying' ? 'buying' + s.hspStage : s.phase === 'clock' ? 'clock' + clk : s.phase;
      this.set('status', c.id + key, () => { f.status.innerHTML = st[s.phase] || ''; });
    }
  }

export const PoolFieldTimeline = { TL, callPhase, callLength, fmt };
export { PoolField, CallTag };
