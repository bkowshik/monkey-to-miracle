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
  const HEAT_MAX = 0.6; // alpha share drawn strongest

  const CHECKS = [
    { key: "reactivity", label: "Alpha reacts", value: (c) => `${times(c.reactivity.pre)} · ${times(c.reactivity.post)}` },
    { key: "baseline", label: "Rhythm holds", value: (c) => `${c.baseline.alpha_centre_hz ?? "–"} Hz` },
    { key: "timing", label: "Timing holds", value: (c) => `${signed(c.timing.drift_s)} s · blinks ${times(c.timing.blink_ratio)}` },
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
      show(px, py, title, rows, hint) {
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
        if (hint) html("div", "tip-hint", hint, tip);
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
      if (it.swatch) {
        const sw = html("span", `key-swatch ${it.swatch}`, null, item);
        sw.setAttribute("aria-hidden", "true");
      } else if (it.gradient) {
        html("span", "key-gradient", null, item);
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
  const onPin = []; // per-chart extras, such as a rule at the pinned date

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
    onPin.forEach((f) => f(pinned && byDate.get(pinned)));
  }

  const hint = (d) => (d && d.date === pinned ? "Click to unpin" : "Click to pin this day");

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
    const width = Math.max(280, box.clientWidth);
    const cell = Math.max(6, Math.min(16, Math.floor((width - labelW) / weeks) - 3));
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
          tip.show(x + cell, y + cell / 2, d.long, CHECKS.map((c) => ({ color: d.checks[c.key].ok ? "var(--status-good)" : "var(--status-warn)", value: d.checks[c.key].ok ? "✓" : "!", label: `${c.label}: ${c.value(d.checks)}` })), hint(d));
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
      { swatch: "cal-ok", label: "checks pass" },
      { swatch: "cal-flag", label: "look again" },
    ]);
  }

  // ---------- alpha through the sitting ----------

  const TIMER_BLOCKS = [
    { from: 0, to: CLOSE, label: "eyes open", fill: "var(--band-open)" },
    { from: CLOSE, to: PLAY, label: "eyes closed" },
    { from: PLAY, to: END, label: "meditation", fill: "var(--band-meditation)" },
    { from: END, to: OPEN, label: "eyes closed" },
    { from: OPEN, to: X_MAX, label: "eyes open", fill: "var(--band-open)" },
  ];

  function blockAt(t) {
    if (t >= PLAY && t < PLAY + data.instructions_s) return "instructions";
    const b = TIMER_BLOCKS.find((b) => t >= b.from && t < b.to);
    return b ? b.label : "";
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
      const rows = [{ color: "var(--day-new)", value: opts.fmt(opts.value(near, k)), label: opts.where(k) }];
      const med = opts.median(k);
      if (days.length > 2 && med != null) rows.push({ dash: true, value: opts.fmt(med), label: "median" });
      tip.show(px, py, near.long, rows, hint(near));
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
    const f = frame(box, narrow ? 250 : 320, { t: 26, r: 10, b: 30, l: 40 });
    const x = scale(0, X_MAX, f.x0, f.x1);
    const y = scale(0, 0.8, f.y0, f.y1);

    for (const b of TIMER_BLOCKS) {
      const x0 = x(b.from), x1 = x(Math.min(b.to, X_MAX));
      if (b.fill) el("rect", { x: x0, y: f.y1, width: x1 - x0, height: f.y0 - f.y1 }, f.svg).style.fill = b.fill;
      if (textWidth(b.label) < x1 - x0 - 6) el("text", { class: "band-label", x: (x0 + x1) / 2, y: f.y1 - 9, "text-anchor": "middle" }, f.svg).textContent = b.label;
    }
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
    if (days.length > 2) el("path", { class: "line line-median", d: path(med) }, f.svg);

    legend(document.getElementById("alpha-legend"), days.length > 2 ? [{ color: "var(--muted-foreground)", dash: true, label: "median" }] : []);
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

  // Every day as one row, newest on top; colour is alpha share.
  function heatChart() {
    const box = document.getElementById("chart-heat");
    const list = days.slice().reverse();
    const narrow = box.clientWidth < 520;
    const rowH = list.length <= 20 ? 14 : Math.max(3, Math.min(14, Math.floor(480 / list.length)));
    const f = frame(box, 22 + 30 + list.length * rowH, { t: 22, r: 10, b: 30, l: 56 });
    const x = scale(0, X_MAX, f.x0, f.x1);
    const binW = x(STEP) - x(0);

    list.forEach((d, r) => {
      const y = f.y1 + r * rowH;
      d.alpha.share.forEach((v, i) => {
        const t = i * STEP - (d.offset_s || 0);
        if (v == null || t + STEP < 0 || t > X_MAX) return;
        const x0 = Math.max(f.x0, x(t));
        const w = Math.min(f.x1, x(t) + binW) - x0;
        if (w <= 0) return;
        const p = Math.round(Math.min(1, v / HEAT_MAX) * 20) * 5;
        el("rect", { x: x0, y, width: w + 0.4, height: rowH }, f.svg).style.fill = `color-mix(in oklch, var(--heat-hi) ${p}%, var(--heat-lo))`;
      });
    });
    for (const c of [CLOSE, PLAY, END, OPEN]) el("line", { class: "heat-cue", x1: x(c), x2: x(c), y1: f.y1 - 4, y2: f.y0 }, f.svg);
    el("text", { class: "band-label", x: (x(PLAY) + x(END)) / 2, y: f.y1 - 8, "text-anchor": "middle" }, f.svg).textContent = "meditation";

    const every = Math.max(1, Math.ceil(13 / rowH));
    list.forEach((d, r) => {
      const cy = f.y1 + r * rowH + rowH / 2;
      if (r % every === 0) el("text", { x: f.x0 - 8, y: cy + 3.5, "text-anchor": "end" }, f.svg).textContent = d.label;
      el("rect", { class: "heat-outline", x: f.x0 - 1, y: f.y1 + r * rowH - 1, width: f.x1 - f.x0 + 2, height: rowH + 2, "data-day": d.date }, f.svg);
    });
    minuteAxis(f, x, narrow);
    legend(document.getElementById("heat-legend"), [{ gradient: true, label: `alpha share, 0 to ${pct(HEAT_MAX)}` }]);

    const tip = tooltip(box);
    const hit = el("rect", { class: "hit", x: f.x0, y: f.y1, width: f.x1 - f.x0, height: f.y0 - f.y1 }, f.svg);
    let near = null;
    const move = (e) => {
      const [px, py] = pointer(f, e);
      const r = Math.max(0, Math.min(list.length - 1, Math.floor((py - f.y1) / rowH)));
      near = list[r];
      const t = Math.max(0, Math.min(X_MAX - 1, x.invert(px)));
      hoverIn(f.svg, near.date);
      tip.show(px, f.y1 + (r + 0.5) * rowH, near.long, [{ color: "var(--day-new)", value: pct(shareAt(near, t)), label: `${mmss(t)} · ${blockAt(t)}` }], hint(near));
    };
    hit.addEventListener("pointermove", move);
    hit.addEventListener("pointerleave", () => {
      hoverIn(f.svg, null);
      tip.hide();
    });
    hit.addEventListener("click", (e) => {
      move(e);
      pin(near.date);
      move(e);
    });
  }

  // ---------- a chart with one mark per day on a date axis ----------

  function overDays(id, o) {
    const box = document.getElementById(id);
    const f = frame(box, o.height || 220, { t: 14, r: o.refLabel ? 52 : 16, b: 28, l: 52 });
    const pad = days.length > 1 ? Math.max(0.5 * DAY_MS, (last.ms - days[0].ms) * 0.02) : DAY_MS;
    const x = scale(days[0].ms - pad, last.ms + pad, f.x0, f.x1);
    const [lo, hi] = o.domain();
    const y = scale(lo, hi, f.y0, f.y1);

    if (o.band) el("rect", { x: f.x0, y: y(o.band[1]), width: f.x1 - f.x0, height: y(o.band[0]) - y(o.band[1]) }, f.svg).style.fill = "var(--band-open)";
    gridY(f, y, ticks(lo, hi, 4), o.fmt);
    if (o.ref != null) {
      el("line", { class: "threshold", x1: f.x0, x2: f.x1, y1: y(o.ref), y2: y(o.ref) }, f.svg);
      el("text", { x: f.x1 + 6, y: y(o.ref) + 3.5 }, f.svg).textContent = o.refLabel;
    }
    // Date ticks, counted back from the last day.
    const pxPerDay = Math.abs(x(DAY_MS) - x(0)) || Infinity;
    const step = [1, 2, 7, 14, 28, 56].find((s) => s * pxPerDay >= 64) || 56;
    for (let ms = last.ms; ms >= days[0].ms - DAY_MS / 2 && x(ms) >= f.x0 - 1; ms -= step * DAY_MS) {
      el("line", { class: "axis", x1: x(ms), x2: x(ms), y1: f.y0, y2: f.y0 + 4 }, f.svg);
      el("text", { x: x(ms), y: f.y0 + 17, "text-anchor": "middle" }, f.svg).textContent = new Date(ms).toLocaleDateString("en", { month: "short", day: "numeric" });
    }

    const dense = days.length > 40;
    for (const s of o.series) {
      const pts = days.map((d) => [d, s.get(d)]).filter((p) => p[1] != null);
      if (pts.length > 1) {
        el("path", { class: "line line-thin", d: pts.map((p, i) => `${i ? "L" : "M"}${x(p[0].ms).toFixed(1)},${y(p[1]).toFixed(1)}`).join("") }, f.svg).style.stroke = s.color;
      }
      for (const [d, v] of pts) {
        const cx = x(d.ms) + (dense ? 0 : s.nudge || 0);
        marker(f.svg, s.shape || "circle", cx, y(Math.max(lo, Math.min(hi, v))), dense ? 2.75 : 4.5, s.color, { class: "mark", "data-day": d.date });
      }
    }

    // A rule at the pinned day, kept in step by showPin().
    const rule = el("line", { class: "selected-rule", y1: f.y1, y2: f.y0, visibility: "hidden" }, f.svg);
    f.svg.insertBefore(rule, f.svg.firstChild.nextSibling);
    const place = (d) => {
      rule.setAttribute("visibility", d && f.svg.isConnected ? "visible" : "hidden");
      if (d) {
        rule.setAttribute("x1", x(d.ms));
        rule.setAttribute("x2", x(d.ms));
      }
    };
    box._place && onPin.splice(onPin.indexOf(box._place), 1); // a redraw replaces the old hook
    box._place = place;
    onPin.push(place);

    const cross = el("line", { class: "crosshair", y1: f.y1, y2: f.y0, visibility: "hidden" }, f.svg);
    const tip = tooltip(box);
    const hit = el("rect", { class: "hit", x: f.x0, y: f.y1, width: f.x1 - f.x0, height: f.y0 - f.y1 }, f.svg);
    let near = null;
    const move = (e) => {
      const [px] = pointer(f, e);
      near = days[0];
      for (const c of days) if (Math.abs(x(c.ms) - px) < Math.abs(x(near.ms) - px)) near = c;
      cross.setAttribute("x1", x(near.ms));
      cross.setAttribute("x2", x(near.ms));
      cross.setAttribute("visibility", "visible");
      hoverIn(f.svg, near.date);
      tip.show(x(near.ms), f.y1 + 40, near.long, o.tip(near), hint(near));
    };
    hit.addEventListener("pointermove", move);
    hit.addEventListener("pointerleave", () => {
      cross.setAttribute("visibility", "hidden");
      hoverIn(f.svg, null);
      tip.hide();
    });
    hit.addEventListener("click", (e) => {
      move(e);
      pin(near.date);
      move(e);
    });
  }

  // ---------- check 1 ----------

  const REACT = [
    { key: "pre", label: "start of the sitting", color: "var(--series-before)", shape: "circle", nudge: -3 },
    { key: "post", label: "end of the sitting", color: "var(--series-after)", shape: "diamond", nudge: 3 },
  ];

  function reactChart() {
    legend(document.getElementById("react-legend"), REACT.map((s) => ({ shape: s.shape, color: s.color, label: s.label })));
    overDays("chart-react", {
      height: 240,
      domain: () => [0, Math.max(5, Math.ceil(Math.max(...days.flatMap((d) => [d.checks.reactivity.pre || 0, d.checks.reactivity.post || 0])) + 0.5))],
      fmt: (v) => `${v}×`,
      ref: T.reactivity_min,
      refLabel: "pass",
      series: REACT.map((s) => ({ ...s, get: (d) => d.checks.reactivity[s.key] })),
      tip: (d) => REACT.map((s) => ({ color: s.color, value: times(d.checks.reactivity[s.key]), label: s.label })),
    });
  }

  // ---------- check 2 ----------

  function centreChart() {
    const med = days[0].checks.baseline.median_centre_hz;
    const band = T.centre_band_hz;
    overDays("chart-centre", {
      domain: () => {
        const v = days.map((d) => d.checks.baseline.alpha_centre_hz).filter((x) => x != null);
        return [Math.min(med - 2 * band, ...v) - 0.1, Math.max(med + 2 * band, ...v) + 0.1];
      },
      fmt: (v) => `${v.toFixed(1)} Hz`,
      band: [med - band, med + band],
      ref: med,
      refLabel: "median",
      series: [{ color: "var(--day-new)", get: (d) => d.checks.baseline.alpha_centre_hz }],
      tip: (d) => [{ color: "var(--day-new)", value: `${d.checks.baseline.alpha_centre_hz ?? "–"} Hz`, label: `median ${med} Hz` }],
    });
  }

  function spectrumChart() {
    const box = document.getElementById("chart-spectrum");
    const list = days.filter((d) => d.spectrum);
    const hz = data.spectrum_hz;
    const bin = hz[1] - hz[0];
    const f = frame(box, 260, { t: 14, r: 10, b: 30, l: 44 });
    const yMax = Math.max(4, Math.ceil(Math.max(...list.flatMap((d) => d.spectrum)) / 2) * 2);
    const x = scale(hz[0] - bin / 2, hz[hz.length - 1] + bin / 2, f.x0, f.x1);
    const y = scale(0, yMax, f.y0, f.y1);

    el("rect", { x: x(8), y: f.y1, width: x(12) - x(8), height: f.y0 - f.y1 }, f.svg).style.fill = "var(--band-meditation)";
    el("text", { class: "band-label", x: (x(8) + x(12)) / 2, y: f.y1 + 12, "text-anchor": "middle" }, f.svg).textContent = "alpha";
    gridY(f, y, ticks(0, yMax, 4), (v) => `${v}%`);
    for (const v of [1, 5, 10, 15, 20, 25, 30]) el("text", { x: x(v), y: f.y0 + 18, "text-anchor": "middle" }, f.svg).textContent = v === 30 ? "30 Hz" : `${v}`;

    const path = (vals) => vals.map((v, i) => (v == null ? "" : `${i ? "L" : "M"}${x(hz[i]).toFixed(1)},${y(v).toFixed(1)}`)).join("");
    const lines = el("g", {}, f.svg);
    lines.style.setProperty("--faint", faint(list.length));
    for (const d of list) el("path", { class: "line line-day", d: path(d.spectrum), "data-day": d.date, "data-raise": "" }, lines);
    const med = hz.map((_, i) => median(list.map((d) => d.spectrum[i])));
    if (list.length > 2) el("path", { class: "line line-median", d: path(med) }, f.svg);

    legend(document.getElementById("spectrum-legend"), list.length > 2 ? [{ color: "var(--muted-foreground)", dash: true, label: "median" }] : []);
    lineHover(f, box, {
      index: (px) => Math.max(0, Math.min(hz.length - 1, Math.round((x.invert(px) - hz[0]) / bin))),
      x: (i) => x(hz[i]),
      y: (v) => y(v),
      value: (d, i) => (d.spectrum ? d.spectrum[i] : null),
      fmt: (v) => `${v.toFixed(1)}%`,
      where: (i) => `${hz[i] - bin / 2}–${hz[i] + bin / 2} Hz`,
      median: (i) => med[i],
    });
  }

  // ---------- check 3 ----------

  function driftChart() {
    const tol = T.timing_s;
    overDays("chart-drift", {
      domain: () => {
        const top = Math.ceil(Math.max(20, ...days.map((d) => Math.abs(d.checks.timing.drift_s ?? 0) + 4)) / 10) * 10;
        return [-top, top];
      },
      fmt: (v) => (v === 0 ? "0 s" : `${signed(v)} s`),
      band: [-tol, tol],
      ref: 0,
      refLabel: "cue",
      series: [{ color: "var(--day-new)", get: (d) => d.checks.timing.drift_s }],
      tip: (d) => [{ color: "var(--day-new)", value: `${signed(d.checks.timing.drift_s)} s`, label: `pass within ± ${tol} s` }],
    });
  }

  function blinkChart() {
    overDays("chart-blinks", {
      height: 200,
      domain: () => [0, Math.max(10, Math.ceil(Math.max(...days.map((d) => d.checks.timing.blink_ratio || 0)) / 5) * 5)],
      fmt: (v) => `${v}×`,
      ref: T.blink_ratio_min,
      refLabel: "pass",
      series: [{ color: "var(--day-new)", get: (d) => d.checks.timing.blink_ratio }],
      tip: (d) => [{ color: "var(--day-new)", value: times(d.checks.timing.blink_ratio), label: "eyes open ÷ eyes closed" }],
    });
  }

  // ---------- wiring ----------

  const charts = {
    "chart-calendar": calendarChart,
    "chart-alpha": alphaChart,
    "chart-heat": heatChart,
    "chart-react": reactChart,
    "chart-centre": centreChart,
    "chart-spectrum": spectrumChart,
    "chart-drift": driftChart,
    "chart-blinks": blinkChart,
  };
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
