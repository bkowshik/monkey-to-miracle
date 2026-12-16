// Journey charts: reads the summary Jekyll inlines from _data/journey.json
// (written by scripts/journey.py) and draws every chart as plain SVG.
//
// Every chart shows every day. Hovering shows a day's numbers in a tooltip;
// clicking a day pins it in every chart, and the pin is kept between visits.
(() => {
  "use strict";

  const source = document.getElementById("journey-data");
  if (!source) return;
  let data;
  try {
    data = JSON.parse(source.textContent);
  } catch (e) {
    return;
  }
  const days = (data.days || []).slice().sort((a, b) => a.date.localeCompare(b.date));
  if (!days.length) return;
  const root = document.getElementById("journey");
  root.hidden = false;

  const NS = "http://www.w3.org/2000/svg";
  const DAY_MS = 86400000;
  const T = data.thresholds;
  const CUE = Object.fromEntries(data.cues.map((c) => [c.label, c.t]));
  const CLOSE = CUE["Close your eyes"];
  const PLAY = CUE["Start the meditation"];
  const END = CUE["End of meditation"];
  const OPEN = CUE["Open your eyes"];
  const X_MAX = 840;
  const STEP = days[0].alpha.step_s; // seconds per point of the alpha curve

  // Each check: its numbers for the tooltip, and its rule for the calendar's caption, with the limits from the data.
  const CHECKS = [
    {
      key: "reactivity",
      label: "Alpha reacts",
      value: (c) => `${times(c.reactivity.pre)} · ${times(c.reactivity.post)}`,
      rule: () => `at least ${T.reactivity_min}× stronger with eyes closed, ${T.reactivity_post_min}× after the meditation`,
    },
    {
      key: "baseline",
      label: "Rhythm holds",
      value: (c) => `${c.baseline.alpha_centre_hz ?? "–"} Hz`,
      rule: () => `alpha within ${T.centre_band_hz} Hz of my usual ${last.checks.baseline.median_centre_hz?.toFixed(1) ?? "–"} Hz`,
    },
    {
      key: "timing",
      label: "Timing holds",
      value: (c) => `${signed(c.timing.drift_s)} s · blinks ${times(c.timing.blink_ratio)}`,
      rule: () => `eyes closed for ${mmss(OPEN - CLOSE)} ± ${T.timing_s} s, at least ${T.blink_ratio_min}× the blinks when open`,
    },
  ];

  for (const d of days) {
    const dt = new Date(`${d.date}T00:00`);
    d.ms = dt.getTime();
    d.dow = (dt.getDay() + 6) % 7; // Monday = 0
    d.label = dt.toLocaleDateString("en", { month: "short", day: "numeric" });
    d.long = dt.toLocaleDateString("en", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
    d.ok = CHECKS.every((c) => d.checks[c.key].ok);
  }
  const byDate = new Map(days.map((d) => [d.date, d]));
  const last = days[days.length - 1];

  // ---------- helpers ----------

  function el(tag, attrs, parent) {
    const node = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) node.setAttribute(k, v);
    if (parent) parent.appendChild(node);
    return node;
  }

  function html(tag, cls, text, parent) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    if (parent) parent.appendChild(node);
    return node;
  }

  function scale(d0, d1, r0, r1) {
    const f = d1 === d0 ? () => (r0 + r1) / 2 : (v) => r0 + ((v - d0) / (d1 - d0)) * (r1 - r0);
    f.invert = d1 === d0 ? () => d0 : (p) => d0 + ((p - r0) / (r1 - r0)) * (d1 - d0);
    return f;
  }

  function ticks(lo, hi, count) {
    const raw = (hi - lo) / count;
    const mag = 10 ** Math.floor(Math.log10(raw));
    const n = raw / mag;
    const step = (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * mag;
    const out = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(+v.toFixed(10));
    return out;
  }

  function median(values) {
    const v = values.filter((x) => x != null).sort((a, b) => a - b);
    if (!v.length) return null;
    const m = v.length >> 1;
    return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
  }

  const pct = (v) => (v == null ? "–" : `${Math.round(v * 100)}%`);
  const times = (v) => (v == null ? "–" : `${v.toFixed(1)}×`);
  const signed = (v) => (v == null ? "–" : v > 0 ? `+${v}` : v < 0 ? `−${Math.abs(v)}` : "±0");
  const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
  const textWidth = (s, px = 10.5) => s.length * px * 0.55;

  function frame(container, height, m) {
    container.querySelectorAll("svg").forEach((n) => n.remove());
    const width = Math.max(280, container.clientWidth);
    const svg = el("svg", { viewBox: `0 0 ${width} ${height}`, width, height });
    container.prepend(svg);
    return { svg, width, height, x0: m.l, x1: width - m.r, y0: height - m.b, y1: m.t };
  }

  function gridY(f, y, values, fmt) {
    for (const v of values) {
      const py = y(v);
      el("line", { class: "grid", x1: f.x0, x2: f.x1, y1: py, y2: py }, f.svg);
      el("text", { x: f.x0 - 8, y: py + 3.5, "text-anchor": "end" }, f.svg).textContent = fmt(v);
    }
    el("line", { class: "axis", x1: f.x0, x2: f.x1, y1: f.y0, y2: f.y0 }, f.svg);
  }

  function pointer(f, e) {
    const r = f.svg.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * f.width, ((e.clientY - r.top) / r.height) * f.height];
  }

  // One tooltip per chart; rows are built with textContent, never innerHTML.
  function tooltip(container) {
    let tip = container.querySelector(".viz-tip");
    if (!tip) tip = html("div", "viz-tip", null, container);
    tip.hidden = true;
    return {
      show(px, py, title, rows) {
        tip.replaceChildren();
        html("div", "tip-title", title, tip);
        for (const r of rows) {
          const row = html("div", "tip-row", null, tip);
          const key = html("span", `tip-key${r.dash ? " tip-key-dash" : ""}`, null, row);
          if (r.color) key.style.background = r.color;
          else if (!r.dash) key.style.visibility = "hidden";
          html("span", "tip-value", r.value, row);
          html("span", "", r.label, row);
        }
        tip.hidden = false;
        const tw = tip.offsetWidth;
        let left = px + 14;
        if (left + tw > container.clientWidth) left = px - tw - 14;
        tip.style.left = `${Math.max(0, left)}px`;
        tip.style.top = `${Math.max(0, py - tip.offsetHeight / 2)}px`;
      },
      hide() {
        tip.hidden = true;
      },
    };
  }

  // A legend line: each item is a short key and its text.
  function legend(target, items) {
    target.replaceChildren();
    target.hidden = !items.length;
    for (const it of items) {
      const item = html("span", `key-item${it.strong ? " key-strong" : ""}`, null, target);
      if (it.plain) {
        // text only
      } else if (it.swatch) {
        const sw = html("span", `key-swatch ${it.swatch}`, null, item);
        sw.setAttribute("aria-hidden", "true");
      } else if (it.shape) {
        marker(el("svg", { width: 14, height: 14, viewBox: "0 0 14 14" }, item), it.shape, 7, 7, 4.5, it.color);
      } else {
        html("span", `key-line${it.dash ? " key-dash" : ""}${it.faint ? " key-faint" : ""}`, null, item).style.setProperty("--key", it.color);
      }
      item.append(it.label);
    }
  }

  function marker(parent, shape, cx, cy, size, color, attrs) {
    const m =
      shape === "circle"
        ? el("circle", { cx, cy, r: size, ...attrs }, parent)
        : el("path", { d: `M${cx},${cy - size * 1.25}L${cx + size * 1.25},${cy}L${cx},${cy + size * 1.25}L${cx - size * 1.25},${cy}Z`, ...attrs }, parent);
    m.style.fill = color;
    return m;
  }

  // ---------- the pinned day: one click pins it in every chart ----------

  const STORE = "journey-day";
  let pinned = null;
  try {
    pinned = byDate.has(localStorage.getItem(STORE)) ? localStorage.getItem(STORE) : null;
  } catch (e) {}

  function pin(date) {
    pinned = date === pinned ? null : date; // clicking the pinned day again unpins it
    try {
      if (pinned) localStorage.setItem(STORE, pinned);
      else localStorage.removeItem(STORE);
    } catch (e) {}
    showPin();
  }

  function showPin() {
    root.querySelectorAll(".is-selected").forEach((n) => n.classList.remove("is-selected"));
    root.classList.toggle("has-selection", pinned != null);
    if (pinned) {
      root.querySelectorAll(`[data-day="${pinned}"]`).forEach((n) => {
        n.classList.add("is-selected");
        if (n.dataset.raise != null) n.parentNode.appendChild(n); // draw it on top
      });
    }
  }


  // Hover only marks the day inside the chart under the pointer.
  function hoverIn(svg, date) {
    svg.querySelectorAll(".is-hover").forEach((n) => n.classList.remove("is-hover"));
    if (date) svg.querySelectorAll(`[data-day="${date}"]`).forEach((n) => n.classList.add("is-hover"));
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && pinned) pin(pinned);
  });

  // ---------- calendar: one square per day, like a contribution graph ----------

  function calendarChart() {
    const box = document.getElementById("chart-calendar");
    const weekStart = (ms) => {
      const d = new Date(ms);
      return ms - ((d.getDay() + 6) % 7) * DAY_MS;
    };
    // The journey starts on Dec 1, 2026 and the calendar shows four months ahead
    // (Dec to Mar); it grows a month at a time once the sittings go past that.
    const start = Math.min(new Date("2026-12-01T00:00").getTime(), days[0].ms);
    const lastDay = new Date(last.ms);
    const end = Math.max(
      new Date("2027-03-31T00:00").getTime(),
      new Date(lastDay.getFullYear(), lastDay.getMonth() + 1, 0).getTime()
    );
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const firstWeek = weekStart(start);
    const lastWeek = weekStart(end);
    const weeks = Math.round((lastWeek - firstWeek) / (7 * DAY_MS)) + 1;
    const labelW = 30;
    const CELL = 16;
    box.style.flexBasis = `${labelW + weeks * (CELL + 3)}px`; // no wider than its squares, so the checks fit beside it
    const width = Math.max(280, box.clientWidth);
    const cell = Math.max(6, Math.min(CELL, Math.floor((width - labelW) / weeks) - 3));
    const gap = cell >= 10 ? 3 : 2;
    const f = frame(box, 18 + 7 * (cell + gap), { t: 18, r: 0, b: 0, l: labelW });
    const tip = tooltip(box);

    ["Mon", "", "Wed", "", "Fri", "", ""].forEach((name, r) => {
      if (name) el("text", { x: 0, y: f.y1 + r * (cell + gap) + cell - 1 }, f.svg).textContent = name;
    });
    let lastMonth = -1;
    let labelEnd = -Infinity; // where the last month name ends, so names never collide
    for (let w = 0; w < weeks; w++) {
      const ms = firstWeek + w * 7 * DAY_MS;
      // A month is named over the week its first day falls in.
      const lx = f.x0 + w * (cell + gap);
      for (let r = 0; r < 7; r++) {
        const day = new Date(ms + r * DAY_MS + DAY_MS / 2);
        const t = ms + r * DAY_MS;
        if (t < start - DAY_MS / 2 || t > end + DAY_MS / 2) continue;
        if (day.getMonth() === lastMonth || (day.getDate() !== 1 && lastMonth !== -1)) continue;
        lastMonth = day.getMonth();
        if (lx >= labelEnd + 4) {
          el("text", { x: lx, y: 11 }, f.svg).textContent = day.toLocaleDateString("en", { month: "short" });
          labelEnd = lx + 22;
        }
        break;
      }
      for (let r = 0; r < 7; r++) {
        const dayMs = ms + r * DAY_MS;
        if (dayMs < start - DAY_MS / 2 || dayMs > end + DAY_MS / 2) continue;
        const iso = new Date(dayMs - new Date(dayMs).getTimezoneOffset() * 60000).toISOString().slice(0, 10);
        const d = byDate.get(iso);
        const x = f.x0 + w * (cell + gap);
        const y = f.y1 + r * (cell + gap);
        const sq = el("rect", { x, y, width: cell, height: cell, rx: 2, class: `cal-cell ${d ? (d.ok ? "cal-ok" : "cal-flag") : dayMs > today + DAY_MS / 2 ? "cal-ahead" : "cal-none"}` }, f.svg);
        if (!d) continue;
        sq.dataset.day = d.date;
        const show = () => {
          hoverIn(f.svg, d.date);
          tip.show(x + cell, y + cell / 2, d.long, CHECKS.map((c) => ({ color: d.checks[c.key].ok ? "var(--status-good)" : "var(--status-warn)", value: d.checks[c.key].ok ? "✓" : "!", label: `${c.label}: ${c.value(d.checks)}` })));
        };
        sq.addEventListener("pointerenter", show);
        sq.addEventListener("pointerleave", () => {
          hoverIn(f.svg, null);
          tip.hide();
        });
        sq.addEventListener("click", () => {
          pin(d.date);
          show();
        });
      }
    }
    legend(document.getElementById("calendar-legend"), [
      { swatch: "cal-ok", label: `good recording: passes all ${CHECKS.length} checks` },
      { swatch: "cal-flag", label: "look again: misses at least one" },
    ]);
    const caption = document.getElementById("calendar-checks");
    caption.replaceChildren();
    for (const c of CHECKS) {
      const line = html("div", null, null, caption);
      html("strong", null, c.label, line);
      line.append(`: ${c.rule()}`);
    }
  }

  // ---------- alpha through the sitting ----------

  // The sitting, stretch by stretch. Only the seven minutes of meditation are highlighted;
  // the instructions before them are their own stretch.
  const MEDITATE = PLAY + data.instructions_s;
  const STRETCH = {
    open: { label: "eyes open", short: "open" },
    closed: { label: "eyes closed", short: "closed" },
    instructions: { label: "instructions", short: "instr." },
    meditation: { label: "meditation", short: "meditation" },
  };
  const TIMER_BLOCKS = [
    { from: 0, to: CLOSE, kind: "open", fill: "var(--band-open)" },
    { from: CLOSE, to: PLAY, kind: "closed" },
    { from: PLAY, to: MEDITATE, kind: "instructions" },
    { from: MEDITATE, to: END, kind: "meditation", fill: "var(--band-meditation)" },
    { from: END, to: OPEN, kind: "closed" },
    { from: OPEN, to: X_MAX, kind: "open", fill: "var(--band-open)" },
  ];

  function blockAt(t) {
    const b = TIMER_BLOCKS.find((b) => t >= b.from && t < b.to);
    return b ? STRETCH[b.kind].label : "";
  }

  // The timeline above a chart: a strip with one piece per stretch, each named.
  // Names sit in rows so that a short stretch, like the instructions, keeps its name:
  // two rows, or three on a very narrow screen.
  const timelineRows = (width) => (width < 360 ? 3 : 2);
  const timelineH = (width) => 10 + 13 * timelineRows(width); // room the strip and its names need
  function timeline(f, segs, bottom) {
    const h = 4;
    const rows = Array.from({ length: timelineRows(f.width) }, (_, i) => bottom - h - 6 - 13 * i);
    const taken = rows.map(() => []); // [left, right] of each name already in a row
    for (const g of segs) el("rect", { class: `tl-seg tl-${g.kind}`, x: g.x0 + 0.5, y: bottom - h, width: Math.max(1, g.x1 - g.x0 - 1), height: h }, f.svg);
    // The instructions and the meditation are named first, so they never lose their place.
    const first = (g) => (g.kind === "instructions" ? 0 : g.kind === "meditation" ? 1 : 2);
    for (const g of segs.slice().sort((a, b) => first(a) - first(b))) {
      const cx = (g.x0 + g.x1) / 2;
      const { label, short } = STRETCH[g.kind];
      // Lower row: only a name that fits over its own stretch. Otherwise the upper row, with
      // a tick down to the stretch. "instr." is a last resort: the full word reads better.
      const upper = rows.slice(1).map((_, i) => i + 1);
      const tries = g.kind === "instructions"
        ? [[label, 0], ...upper.map((i) => [label, i]), [short, 0], ...upper.map((i) => [short, i])]
        : [[label, 0], [short, 0], ...upper.map((i) => [label, i]), ...upper.map((i) => [short, i])];
      for (const [name, row] of tries) {
        const text = el("text", { class: "band-label", y: rows[row], "text-anchor": "middle" }, f.svg);
        text.textContent = name;
        const w = text.getComputedTextLength() || textWidth(name);
        // A name wider than the first or last stretch leans outward, into the chart's margin.
        let left = cx - w / 2;
        const edge = g === segs[0] || g === segs[segs.length - 1];
        if (row === 0 && w > g.x1 - g.x0) left = g === segs[0] ? g.x1 - 1 - w : edge ? g.x0 + 1 : left;
        left = Math.max(2, Math.min(f.width - w - 2, left));
        const fits = (row > 0 || edge || w <= g.x1 - g.x0 + 6) && taken[row].every(([l, r]) => left >= r + 3 || left + w <= l - 3);
        if (!fits) {
          text.remove();
          continue;
        }
        text.setAttribute("x", left + w / 2);
        taken[row].push([left, left + w]);
        if (row > 0) el("line", { class: "tl-leader", x1: cx, x2: cx, y1: rows[row] + 3, y2: bottom - h - 1 }, f.svg);
        break;
      }
    }
  }

  // Every day is lined up on its eyes closing, so the blocks match the timer.
  const shareAt = (d, t) => d.alpha.share[Math.floor((t + (d.offset_s || 0)) / STEP)] ?? null;

  function minuteAxis(f, x, narrow) {
    const label = "min";
    for (const m of ticks(0, X_MAX / 60, narrow ? 5 : 8)) {
      if (x(m * 60) > f.x1 - 24) continue;
      el("text", { x: x(m * 60), y: f.y0 + 18, "text-anchor": "middle" }, f.svg).textContent = `${m}`;
    }
    el("text", { x: f.x1, y: f.y0 + 18, "text-anchor": "end" }, f.svg).textContent = label;
  }

  // Lines get fainter as days add up, so 100 of them read as a cloud, not a tangle.
  const faint = (n) => (n > 60 ? 0.1 : n > 20 ? 0.18 : n > 5 ? 0.35 : 0.7);

  // The median of all days is drawn once there are two or more, and named above the chart.
  const MEDIAN = "var(--foreground)";
  const medianKey = (n) => (n > 1 ? [{ color: MEDIAN, label: `median of ${n} days` }] : []);

  // Hover and click for the many-line charts: the line nearest the pointer.
  function lineHover(f, box, opts) {
    const cross = el("line", { class: "crosshair", y1: f.y1, y2: f.y0, visibility: "hidden" }, f.svg);
    const hit = el("rect", { class: "hit", x: f.x0, y: f.y1, width: f.x1 - f.x0, height: f.y0 - f.y1 }, f.svg);
    const tip = tooltip(box);
    let near = null;
    const move = (e) => {
      const [px, py] = pointer(f, e);
      const k = opts.index(px);
      cross.setAttribute("x1", opts.x(k));
      cross.setAttribute("x2", opts.x(k));
      cross.setAttribute("visibility", "visible");
      near = null;
      let dist = 28;
      for (const d of days) {
        const v = opts.value(d, k);
        if (v == null) continue;
        const gap = Math.abs(opts.y(v) - py);
        if (gap < dist) {
          dist = gap;
          near = d;
        }
      }
      hoverIn(f.svg, near && near.date);
      if (!near) return tip.hide();
      const rows = [{ color: "var(--day-pin)", value: opts.fmt(opts.value(near, k)), label: opts.where(k) }];
      const med = opts.median(k);
      if (days.length > 1 && med != null) rows.push({ color: MEDIAN, value: opts.fmt(med), label: "median" });
      tip.show(px, py, near.long, rows);
    };
    hit.addEventListener("pointermove", move);
    hit.addEventListener("pointerleave", () => {
      cross.setAttribute("visibility", "hidden");
      hoverIn(f.svg, null);
      tip.hide();
    });
    hit.addEventListener("click", (e) => {
      move(e);
      if (near) {
        pin(near.date);
        move(e);
      }
    });
  }

  function alphaChart() {
    const box = document.getElementById("chart-alpha");
    const narrow = box.clientWidth < 520;
    const tlH = timelineH(box.clientWidth);
    const f = frame(box, (narrow ? 224 : 294) + tlH, { t: tlH, r: 10, b: 30, l: 40 });
    const x = scale(0, X_MAX, f.x0, f.x1);
    const y = scale(0, 0.8, f.y0, f.y1);

    for (const b of TIMER_BLOCKS) {
      if (b.fill) el("rect", { x: x(b.from), y: f.y1, width: x(b.to) - x(b.from), height: f.y0 - f.y1 }, f.svg).style.fill = b.fill;
    }
    timeline(f, TIMER_BLOCKS.map((b) => ({ kind: b.kind, x0: x(b.from), x1: x(b.to) })), f.y1 - 2);
    gridY(f, y, [0, 0.2, 0.4, 0.6, 0.8], pct);
    minuteAxis(f, x, narrow);

    const grid = Array.from({ length: Math.floor(X_MAX / STEP) }, (_, k) => (k + 0.5) * STEP);
    const path = (vals) => {
      let p = "";
      let pen = false;
      vals.forEach((v, k) => {
        if (v == null) return (pen = false);
        p += `${pen ? "L" : "M"}${x(grid[k]).toFixed(1)},${y(Math.min(0.8, v)).toFixed(1)}`;
        pen = true;
      });
      return p;
    };
    const lines = el("g", {}, f.svg);
    lines.style.setProperty("--faint", faint(days.length));
    for (const d of days) el("path", { class: "line line-day", d: path(grid.map((t) => shareAt(d, t))), "data-day": d.date, "data-raise": "" }, lines);
    const med = grid.map((t) => median(days.map((d) => shareAt(d, t))));
    if (days.length > 1) el("path", { class: "line line-median", d: path(med) }, f.svg);

    legend(document.getElementById("alpha-legend"), medianKey(days.length));
    lineHover(f, box, {
      index: (px) => Math.max(0, Math.min(grid.length - 1, Math.floor(x.invert(px) / STEP))),
      x: (k) => x(grid[k]),
      y: (v) => y(Math.min(0.8, v)),
      value: (d, k) => shareAt(d, grid[k]),
      fmt: pct,
      where: (k) => `${mmss(grid[k])} · ${blockAt(grid[k])}`,
      median: (k) => med[k],
    });
  }

  // ---------- state of mind: before, each minute of the meditation, after ----------

  const STATE = [
    { key: "theta", title: "Theta · inward focus, or drowsiness" },
    { key: "alpha", title: "Alpha · relaxed and awake" },
    { key: "beta", title: "Beta · alert, busy thinking" },
  ];

  // A rhythm's median share before, during (each day's mean over its minutes) and after.
  function phases(key) {
    const list = days.filter((d) => d.state);
    const mean = (v) => (v.length ? v.reduce((a, q) => a + q, 0) / v.length : null);
    return [
      median(list.map((d) => d.state[key][0])),
      median(list.map((d) => mean(d.state[key].slice(1, -1).filter((q) => q != null)))),
      median(list.map((d) => d.state[key][d.state[key].length - 1])),
    ];
  }

  function stateChart() {
    const box = document.getElementById("chart-state");
    const list = days.filter((d) => d.state);
    if (!list.length) return;
    const n = list[0].state.alpha.length; // before, the minutes, after
    const minutes = n - 2;
    // Along the x axis: the rest before, a gap for the instructions, the minutes, the rest after.
    const slot = (k) => (k === 0 ? 0 : k === n - 1 ? n + 0.25 : k + 0.85);
    const where = (k) => (k === 0 ? "before" : k === n - 1 ? "after" : `minute ${k}`);

    const narrow = box.clientWidth < 520;
    const panelH = narrow ? 100 : 124;
    const head = narrow ? 40 : 24; // each panel's title, with its summary beside it or under it
    const gapY = 12;
    const top0 = timelineH(box.clientWidth) + 2;
    const f = frame(box, top0 + STATE.length * (head + panelH) + (STATE.length - 1) * gapY + 28, { t: top0, r: 12, b: 28, l: 44 });
    const x = scale(slot(0) - 0.55, slot(n - 1) + 0.55, f.x0, f.x1);
    const restX1 = x(slot(0) + 0.55);
    const medX0 = x(slot(1) - 0.5);
    const medX1 = x(slot(minutes) + 0.5);
    timeline(f, [
      { kind: "closed", x0: f.x0, x1: restX1 },
      { kind: "instructions", x0: restX1, x1: medX0 },
      { kind: "meditation", x0: medX0, x1: medX1 },
      { kind: "closed", x0: medX1, x1: f.x1 },
    ], top0 - 4);

    const panels = STATE.map((b, i) => {
      const top = top0 + i * (head + panelH + gapY) + head;
      const bottom = top + panelH;
      const all = list.flatMap((d) => d.state[b.key]).filter((v) => v != null);
      let lo = Math.min(...all);
      let hi = Math.max(...all);
      const padV = Math.max(0.02, (hi - lo) * 0.15);
      lo = Math.max(0, Math.floor((lo - padV) * 50) / 50);
      hi = Math.ceil((hi + padV) * 50) / 50;
      const y = scale(lo, hi, bottom - 2, top + 2);
      el("text", { class: "panel-title", x: f.x0, y: top - (narrow ? 25 : 9) }, f.svg).textContent = b.title;
      el("rect", { x: medX0, y: top, width: medX1 - medX0, height: panelH }, f.svg).style.fill = "var(--band-meditation)";
      for (const v of ticks(lo, hi, 3)) {
        el("line", { class: "grid", x1: f.x0, x2: f.x1, y1: y(v), y2: y(v) }, f.svg);
        el("text", { x: f.x0 - 8, y: y(v) + 3.5, "text-anchor": "end" }, f.svg).textContent = pct(v);
      }
      el("line", { class: "axis", x1: f.x0, x2: f.x1, y1: bottom, y2: bottom }, f.svg);
      const path = (vals) => {
        let p = "";
        let pen = false;
        vals.forEach((v, k) => {
          if (v == null) return (pen = false);
          p += `${pen ? "L" : "M"}${x(slot(k)).toFixed(1)},${y(v).toFixed(1)}`;
          pen = true;
        });
        return p;
      };
      const lines = el("g", {}, f.svg);
      lines.style.setProperty("--faint", faint(list.length));
      for (const d of list) el("path", { class: "line line-day", d: path(d.state[b.key]), "data-day": d.date, "data-raise": "" }, lines);
      const med = Array.from({ length: n }, (_, k) => median(list.map((d) => d.state[b.key][k])));
      if (list.length > 1) el("path", { class: "line line-median", d: path(med) }, f.svg);

      // The summary: the median day before, during (the mean of its minutes) and after.
      const [, during] = phases(b.key);
      const stat = el("text", { class: "panel-stat", x: narrow ? f.x0 : f.x1, y: top - 9, "text-anchor": narrow ? "start" : "end" }, f.svg);
      [["before", med[0]], ["during", during], ["after", med[n - 1]]].forEach(([name, v], i) => {
        el("tspan", {}, stat).textContent = `${i ? "  →  " : ""}${name} `;
        el("tspan", { class: "panel-stat-value" }, stat).textContent = pct(v);
      });
      return { ...b, top, bottom, y, med };
    });

    for (let k = 0; k < n; k++) {
      const label = k === 0 ? "before" : k === n - 1 ? "after" : `${k}`;
      el("text", { x: x(slot(k)), y: f.y0 + 17, "text-anchor": "middle" }, f.svg).textContent = label;
    }
    legend(document.getElementById("state-legend"), medianKey(list.length));

    // Hover: the day whose line is nearest the pointer, in the panel under it.
    const cross = el("line", { class: "crosshair", y1: panels[0].top, y2: f.y0, visibility: "hidden" }, f.svg);
    const tip = tooltip(box);
    const hit = el("rect", { class: "hit", x: f.x0, y: top0, width: f.x1 - f.x0, height: f.y0 - top0 }, f.svg);
    let near = null;
    const move = (e) => {
      const [px, py] = pointer(f, e);
      let k = 0;
      for (let j = 1; j < n; j++) if (Math.abs(x(slot(j)) - px) < Math.abs(x(slot(k)) - px)) k = j;
      const panel = panels.find((p) => py <= p.bottom + gapY / 2) || panels[panels.length - 1];
      cross.setAttribute("x1", x(slot(k)));
      cross.setAttribute("x2", x(slot(k)));
      cross.setAttribute("visibility", "visible");
      near = null;
      let dist = 28;
      for (const d of list) {
        const v = d.state[panel.key][k];
        if (v == null) continue;
        const gap = Math.abs(panel.y(v) - py);
        if (gap < dist) {
          dist = gap;
          near = d;
        }
      }
      hoverIn(f.svg, near && near.date);
      // Near a day's line: that day, with the median beside it. Otherwise the median alone.
      if (near) tip.show(px, py, `${near.long} · ${where(k)}`, panels.map((p) => ({ color: "var(--day-pin)", value: pct(near.state[p.key][k]), label: list.length > 1 ? `${p.key} · median ${pct(p.med[k])}` : p.key })));
      else if (list.length > 1) tip.show(px, py, `Median of ${list.length} days · ${where(k)}`, panels.map((p) => ({ color: MEDIAN, value: pct(p.med[k]), label: p.key })));
      else tip.hide();
    };
    hit.addEventListener("pointermove", move);
    hit.addEventListener("pointerleave", () => {
      cross.setAttribute("visibility", "hidden");
      hoverIn(f.svg, null);
      tip.hide();
    });
    hit.addEventListener("click", (e) => {
      move(e);
      if (near) pin(near.date);
    });
  }

  // ---------- what each chart shows so far, in a sentence ----------

  const across = days.length > 1 ? `Across ${days.length} days` : `On ${last.label}`;

  function habitInsight() {
    const n = days.length;
    const span = Math.round((last.ms - days[0].ms) / DAY_MS) + 1;
    const missed = span - n;
    let run = 1;
    let longest = 1;
    for (let i = 1; i < n; i++) {
      run = Math.round((days[i].ms - days[i - 1].ms) / DAY_MS) === 1 ? run + 1 : 1;
      longest = Math.max(longest, run);
    }
    const ok = days.filter((d) => d.ok).length;
    const sat = n === 1
      ? `1 day so far, ${last.label}: the habit starts here`
      : missed
        ? `${n} days, ${days[0].label} to ${last.label}, ${missed} missed and a longest run of ${longest}: a sitting on ${Math.round((n / span) * 100)}% of days`
        : `${n} days, ${days[0].label} to ${last.label}, none missed: the habit is unbroken so far`;
    const checks = n === 1
      ? (ok ? "The recording passes every check" : "The recording needs a second look")
      : ok === n ? "Every recording passes its checks" : `${ok} of ${n} recordings ${ok === 1 ? "passes" : "pass"} every check, and the amber ${n - ok === 1 ? "day needs" : "days need"} a second look`;
    return `${sat}. ${checks}.`;
  }

  function sensorInsight() {
    const jumps = days.map((d) => d.checks.reactivity);
    const pre = median(jumps.map((j) => j.pre));
    const post = median(jumps.map((j) => j.post));
    if (pre == null || post == null) return "";
    const weakPre = (v) => v == null || v < T.reactivity_min;
    const weakPost = (v) => v == null || v < T.reactivity_post_min;
    const fact = `${across}, it was ${times(pre)} stronger with eyes closed than open before the meditation and ${times(post)} after; a working sensor shows at least ${T.reactivity_min}× before and ${T.reactivity_post_min}× after.`;
    if (weakPre(pre) || weakPost(post)) return `${fact} That is too weak to trust the rhythms below yet.`;
    const count = (n) => `${n} ${n === 1 ? "day" : "days"}`;
    const once = jumps.filter((j) => weakPre(j.pre) !== weakPost(j.post)).length; // short before or after, not both
    const both = jumps.filter((j) => weakPre(j.pre) && weakPost(j.post)).length;
    const hears = "the sensor is hearing the brain, and the rhythms below are worth reading";
    if (both) return `${fact} It fell short both times on ${count(both)}. On the other ${days.length - both}, ${hears}.`;
    if (once) return `${fact} On ${count(once)} one of the two fell short, but every day reached it at least once. So ${hears}.`;
    return `${fact} So ${hears}.`;
  }

  // "falls from 70% at rest before to 65% during meditation and 59% at rest after", by the shape of the three numbers.
  function movement(values, named) {
    const [b, d, a] = values.map((v) => Math.round(v * 100));
    const B = `${b}%${named ? " at rest before" : ""}`;
    const D = `${d}%${named ? " during meditation" : ""}`;
    const A = `${a}%${named ? " at rest after" : ""}`;
    const dir = (x) => (Math.abs(x) < 2 ? 0 : Math.sign(x)); // under two points is no change
    const one = dir(d - b);
    const two = dir(a - d);
    const verb = (x) => (x > 0 ? "rises" : "falls");
    if (!one && !two) return dir(a - b) ? `${verb(a - b)} from ${B} to ${A}` : `holds near ${b}%${named ? " throughout" : ""}`;
    if (!one) return `holds near ${b}%${named ? " through meditation" : ""}, then ${verb(two)} to ${A}`;
    if (!two) return `${verb(one)} from ${B} to ${D} and holds${named ? " after" : ""}`;
    if (one === two) return named ? `${verb(one)} from ${B} to ${D} and ${A}` : `${verb(one)} from ${B} to ${D} to ${A}`;
    return `${verb(one)} from ${B} to ${D}, then ${verb(two)} to ${A}`;
  }

  // How alpha's move compares with published studies, and whether there are enough days to trust it.
  // Reviews of meditation EEG most often find alpha rising (Lomas et al., 2015).
  const EARLY = 14; // days before a pattern is worth trusting
  function stateContext() {
    const [before, , after] = phases("alpha").map((v) => Math.round(v * 100));
    const net = Math.abs(after - before) < 2 ? 0 : after - before;
    const n = days.length;
    const parts = [];
    if (net) parts.push(net > 0 ? "Studies of meditation most often find alpha rising too" : "Studies of meditation more often find alpha rising");
    if (n < EARLY) parts.push(`${n} ${n === 1 ? "day is" : "days are"} too few to be sure`);
    return parts.length ? ` ${parts.join("; ")}.` : "";
  }

  // The two rhythms that moved most. Shares, not amounts: one can rise only because another falls.
  function stateInsight() {
    if (!days.some((d) => d.state)) return "";
    const bands = STATE.map((b) => {
      const v = phases(b.key);
      return { name: b.key, v, range: Math.max(...v) - Math.min(...v) };
    }).filter((b) => b.v.every((q) => q != null)).sort((p, q) => q.range - p.range);
    if (bands.length < 2) return "";
    if (Math.round(bands[0].range * 100) < 2) return `${across}, the three rhythms hold steady from rest, through meditation, to rest after.`;
    const [first, second] = bands;
    return `${across}, ${first.name}'s share ${movement(first.v, true)}, while ${second.name}'s ${movement(second.v, false)}.${stateContext()}`;
  }

  for (const [id, say] of Object.entries({ "insight-habit": habitInsight, "insight-sensor": sensorInsight, "insight-state": stateInsight })) {
    const node = document.getElementById(id);
    if (node) node.textContent = say();
  }

  // ---------- wiring ----------

  const charts = {
    "chart-calendar": calendarChart,
    "chart-state": stateChart,
    "chart-alpha": alphaChart,
  };
  // Labels are placed by their measured width, so draw again once the web fonts are in.
  if (document.fonts && document.fonts.status !== "loaded") {
    document.fonts.ready.then(() => {
      for (const draw of Object.values(charts)) draw();
      showPin();
    });
  }
  for (const [id, draw] of Object.entries(charts)) {
    const node = document.getElementById(id);
    draw();
    let width = node.clientWidth;
    new ResizeObserver(() => {
      const w = node.clientWidth;
      if (w && w !== width) {
        width = w;
        draw();
        showPin();
      }
    }).observe(node);
  }
  showPin();
})();
