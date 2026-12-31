// Journey charts: reads the summary Jekyll inlines from _data/journey.json
// (written by scripts/journey.py) and draws every chart as plain SVG.
//
// Every chart shows every day, coloured by its kind: a meditation day, or a silent
// day, the same sitting without the meditation. Hovering shows a day's numbers in a
// tooltip; clicking a day pins it in every chart, and the pin is kept between visits.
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
  // The steps every curve is drawn in, about 30 s each. A new stretch of the sitting always starts a new step.
  const STEPS = data.steps.slice(0, -1).map((from, k) => ({ from, to: data.steps[k + 1], mid: (from + data.steps[k + 1]) / 2 }));

  // Each check: its numbers for the tooltip, and its rule for the calendar's key, with the limits from the data.
  const CHECKS = [
    {
      key: "reactivity",
      label: "Alpha reacts",
      value: (c) => `${times(c.reactivity.pre)} · ${times(c.reactivity.post)}`,
      rule: () => `${T.reactivity_min}× stronger with eyes closed, ${T.reactivity_post_min}× after`,
    },
    {
      key: "baseline",
      label: "Rhythm holds",
      value: (c) => `${c.baseline.alpha_centre_hz ?? "–"} Hz`,
      rule: () => `alpha at ${last.checks.baseline.median_centre_hz?.toFixed(1) ?? "–"} ± ${T.centre_band_hz} Hz`,
    },
    {
      key: "timing",
      label: "Timing holds",
      value: (c) => `${signed(c.timing.drift_s)} s · blinks ${times(c.timing.blink_ratio)}`,
      rule: () => `eyes closed ${mmss(OPEN - CLOSE)} ± ${T.timing_s} s, ${T.blink_ratio_min}× fewer blinks`,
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

  // The two kinds of day. Each keeps its colour in every chart; only kinds with a day are drawn.
  const KINDS = [
    { key: "meditation", label: "meditation day", color: "var(--kind-meditation)", shape: "circle" },
    { key: "silent", label: "silent day", color: "var(--kind-silent)", shape: "diamond" },
  ]
    .map((k) => ({ ...k, days: days.filter((d) => d.kind === k.key) }))
    .filter((k) => k.days.length);
  const KIND = Object.fromEntries(KINDS.map((k) => [k.key, k]));
  for (const d of days) d.title = `${d.long} · ${d.kind}`;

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
  // It goes right of the point, else left, else under it, so it never covers what the pointer
  // is on. Room is measured on the page, not in the chart: the calendar is only as wide as its
  // squares, and a tooltip squeezed into it landed on the day being hovered.
  const TIP_GAP = 14; // between the tooltip and what it points at
  const TIP_EDGE = 8; // kept clear of the window's edges
  function tooltip(container) {
    let tip = container.querySelector(".viz-tip");
    if (!tip) tip = html("div", "viz-tip", null, container);
    tip.hidden = true;
    return {
      // half: half the size of what is pointed at, such as a calendar square, so the tooltip clears all of it.
      show(px, py, title, rows, half = 0) {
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
        tip.style.left = "0px"; // measured where it can't be squeezed
        const tw = tip.offsetWidth;
        const th = tip.offsetHeight;
        const box = container.getBoundingClientRect();
        const minLeft = TIP_EDGE - box.left; // the window's edges, in the chart's own pixels
        const maxRight = document.documentElement.clientWidth - TIP_EDGE - box.left;
        const off = half + TIP_GAP;
        let left = px + off;
        let top = Math.max(0, py - th / 2);
        if (left + tw > maxRight) {
          left = px - off - tw;
          if (left < minLeft) {
            // No room on either side: under the point, as centred on it as the window allows.
            left = Math.max(minLeft, Math.min(maxRight - tw, px - tw / 2));
            top = py + off;
          }
        }
        tip.style.left = `${left}px`;
        tip.style.top = `${top}px`;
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

  let pinned = null; // not saved: a fresh load starts with no day pinned

  function pin(date) {
    pinned = date === pinned ? null : date; // clicking the pinned day again unpins it
    showPin();
  }

  function showPin() {
    root.querySelectorAll(".is-selected").forEach((n) => n.classList.remove("is-selected"));
    root.classList.toggle("has-selection", pinned != null);
    // A median dot can sit exactly on a day's dot. It goes over the days, and the pinned day goes over it.
    root.querySelectorAll(".mark-median").forEach((n) => n.parentNode.appendChild(n));
    if (pinned) {
      root.querySelectorAll(`[data-day="${pinned}"]`).forEach((n) => {
        n.classList.add("is-selected");
        if (n.dataset.raise != null) n.parentNode.appendChild(n); // draw it on top
      });
    }
  }

  // A day keeps its kind's colour, and turns orange only once it is pinned.
  const dayColor = (d) => (d.date === pinned ? "var(--day-pin)" : KIND[d.kind].color);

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
    box.style.flexBasis = `${labelW + weeks * (CELL + 3)}px`; // no wider than its squares, so the key fits beside it
    const width = Math.max(280, box.clientWidth);
    const cell = Math.max(6, Math.min(CELL, Math.floor((width - labelW) / weeks) - 3));
    const gap = cell >= 10 ? 3 : 2;
    const f = frame(box, 18 + 7 * (cell + gap), { t: 18, r: 0, b: 0, l: labelW });
    const tip = tooltip(box);

    ["Mon", "", "Wed", "", "Fri", "", "Sun"].forEach((name, r) => {
      // Right up against its row of squares, with its capitals centred on them.
      if (name) el("text", { x: f.x0 - 5, y: f.y1 + r * (cell + gap) + cell / 2 + 4, "text-anchor": "end" }, f.svg).textContent = name;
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
        const sq = el("rect", { x, y, width: cell, height: cell, rx: 2, class: `cal-cell ${d ? `cal-${d.kind}` : dayMs > today + DAY_MS / 2 ? "cal-ahead" : "cal-none"}` }, f.svg);
        if (!d) continue;
        sq.dataset.day = d.date;
        if (!d.ok) el("circle", { class: "cal-flag", cx: x + cell / 2, cy: y + cell / 2, r: cell * 0.22 }, f.svg);
        const show = () => {
          hoverIn(f.svg, d.date);
          tip.show(x + cell / 2, y + cell / 2, d.title, CHECKS.map((c) => ({ color: d.checks[c.key].ok ? "var(--status-good)" : "var(--status-warn)", value: d.checks[c.key].ok ? "✓" : "!", label: `${c.label}: ${c.value(d.checks)}` })), cell / 2);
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
    const key = document.getElementById("calendar-key");
    key.replaceChildren();
    const row = (name, text, swatch) => {
      const dt = html("dt", null, null, key);
      if (swatch) html("span", `key-swatch ${swatch}`, null, dt).setAttribute("aria-hidden", "true");
      dt.append(name);
      html("dd", null, text, key);
    };
    if (KIND.meditation) row("Meditation", "seven minutes with the app", "cal-meditation");
    if (KIND.silent) row("Silent", "the same sitting without it", "cal-silent");
    row("Amber dot", `misses one of the ${CHECKS.length} checks below`, "cal-flag");
    for (const n of [...key.children].slice(-2)) n.classList.add("key-last"); // the line between the colours and the checks
    for (const c of CHECKS) row(c.label, c.rule());
  }

  // ---------- alpha through the sitting ----------

  // The sitting, stretch by stretch. Only the seven minutes of meditation are highlighted;
  // the instructions before them are their own stretch.
  const MEDITATE = PLAY + data.instructions_s;
  const SEVEN = (END - MEDITATE) / 60; // minutes
  const STRETCH = {
    open: { label: "eyes open", short: "open" },
    closed: { label: "eyes closed", short: "closed" },
    instructions: { label: "instructions", short: "instr." },
    meditation: { label: "meditation", short: "meditation" },
  };
  const TIMER_BLOCKS = [
    { from: 0, to: CLOSE, kind: "open", fill: "var(--band-open)" },
    { from: CLOSE, to: PLAY, kind: "closed" },
    { from: PLAY, to: MEDITATE, kind: "instructions", fill: "var(--band-instructions)" },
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
        // A tight name slides a little to clear the one on its left, rather than move up a row.
        const clear = Math.max(...taken[row].filter(([l]) => l < left).map(([, r]) => r + 3));
        if (row === 0 && !edge && clear > left && clear + w <= g.x1 + 4) left = clear;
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

  // Every chart over time shares one look: panels of one height, the same left and right edges, a dashed
  // line at each minute, and both axes named on every panel, so each one can be read on its own.
  const panelHeight = (width) => (width < 640 ? 112 : 140);
  const AXIS_H = 42; // under a panel: the minutes' numbers, then the axis title
  const EDGE = { l: 68, r: 12 };
  function xTitle(f, text, bottom) {
    el("text", { class: "axis-title", x: (f.x0 + f.x1) / 2, y: bottom + 36, "text-anchor": "middle" }, f.svg).textContent = text;
  }
  function yTitle(f, text, top, bottom) {
    const y = (top + bottom) / 2;
    el("text", { class: "axis-title", x: 11, y, transform: `rotate(-90 11 ${y})`, "text-anchor": "middle" }, f.svg).textContent = text;
  }

  // Minutes 0 to 7 are the meditation's. The rest before counts back from the start of the instructions
  // (−1, −2, −3) and the rest after counts on from the end of the meditation (+1, +2, +3), so the eyes
  // close and open exactly on a line.
  const MINUTES = Array.from({ length: SEVEN + 1 }, (_, m) => m);
  const TIMER_MINUTES = [
    ...[3, 2, 1].map((m) => ({ label: `−${m}`, t: PLAY - m * 60 })),
    ...MINUTES.map((m) => ({ label: `${m}`, t: MEDITATE + m * 60 })),
    ...[1, 2, 3].map((m) => ({ label: `+${m}`, t: END + m * 60 })),
  ];
  function minuteLines(f, marks, top, bottom) {
    for (const { x } of marks) el("line", { class: "minute", x1: x, x2: x, y1: top, y2: bottom }, f.svg);
  }
  function minuteAxis(f, marks, bottom) {
    for (const { label, x } of marks) el("text", { x, y: bottom + 18, "text-anchor": "middle" }, f.svg).textContent = label;
    xTitle(f, "Minutes", bottom);
  }

  // When a step falls, counted as on the axis.
  const clock = (s) => `${s < 0 ? "−" : s > 0 ? "+" : ""}${mmss(Math.abs(s))}`;
  const stepName = (s) =>
    s.to <= PLAY ? `${clock(s.from - PLAY)} to ${clock(s.to - PLAY)}`
      : s.from >= END ? `${clock(s.from - END)} to ${clock(s.to - END)}`
        : s.to <= MEDITATE ? "instructions" : `${mmss(s.from - MEDITATE)}–${mmss(s.to - MEDITATE)}`;

  // Lines get fainter as days add up, so 100 of them read as a cloud, not a tangle.
  // Set once, so a single day has the same shade in every chart.
  const faint = (n) => (n > 60 ? 0.1 : n > 20 ? 0.18 : n > 5 ? 0.35 : 0.7);
  root.style.setProperty("--faint", faint(days.length));

  // Each kind has a strong line: the median of its days, or the day itself while there is only one.
  const strongLabel = (k) => (k.days.length > 1 ? `${k.key} median` : `${k.key}, ${k.days[0].label}`);
  const kindKey = () => KINDS.map((k) => ({ color: k.color, label: strongLabel(k) }));

  // The medians in a panel's title row, such as before → during → after: each kind's numbers sit in columns as wide
  // as their headings, so the arrows line up all the way down. Too narrow for that, they go on a line under the title.
  const isNarrow = (box) => box.clientWidth < 640;
  const headH = (narrow) => (narrow ? 40 : 24); // a panel's title, with its numbers beside it or under it
  const headingH = (narrow) => (narrow ? 0 : 14); // the columns' headings, over the numbers; in the legend where it's narrow
  const ARROW = 20;
  function medianStats(f, names, narrow) {
    const widths = names.map((name) => {
      const t = el("text", { class: "panel-stat" }, f.svg);
      t.textContent = name;
      const w = t.getComputedTextLength() || textWidth(name);
      t.remove();
      return Math.max(w, 26);
    });
    const wide = widths.reduce((a, w) => a + w, (names.length - 1) * ARROW);
    const cols = KINDS.map((_, i) => {
      const left = f.x1 - wide - (KINDS.length - 1 - i) * (wide + 36);
      const at = widths.map((w, j) => left + widths.slice(0, j).reduce((a, v) => a + v + ARROW, 0) + w / 2);
      return { left, at, arrows: at.slice(1).map((_, j) => at[j] + widths[j] / 2 + ARROW / 2) };
    });
    const statRow = (col, y, texts, cls) => {
      texts.forEach((v, j) => (el("text", { class: `panel-stat ${cls}`, x: col.at[j], y, "text-anchor": "middle" }, f.svg).textContent = v));
      col.arrows.forEach((ax) => (el("text", { class: "panel-stat", x: ax, y, "text-anchor": "middle" }, f.svg).textContent = "→"));
    };
    return {
      headings(y) {
        if (!narrow) cols.forEach((col) => statRow(col, y, names, ""));
      },
      // values(kind) gives one kind's numbers, as text.
      row(y, values) {
        if (narrow) {
          const stat = el("text", { class: "panel-stat", x: f.x0, y }, f.svg);
          KINDS.forEach((kind, i) => {
            el("tspan", {}, stat).textContent = i ? "     " : "";
            el("tspan", {}, stat).textContent = kind.shape === "circle" ? "● " : "◆ ";
            stat.lastChild.style.fill = kind.color;
            values(kind).forEach((v, j) => {
              if (j) el("tspan", {}, stat).textContent = " → ";
              el("tspan", { class: "panel-stat-value" }, stat).textContent = v;
            });
          });
        } else {
          KINDS.forEach((kind, i) => {
            marker(f.svg, kind.shape, cols[i].left - 9, y - 4, 4, kind.color);
            statRow(cols[i], y, values(kind), "panel-stat-value");
          });
        }
      },
      key: narrow ? [{ plain: true, label: `Numbers: ${names.join(" → ")}` }] : [],
    };
  }

  // A list of numbers as a line, broken where one is missing. x places a number by its position, y by its value.
  const linePath = (x, y) => (vals) => {
    let p = "";
    let pen = false;
    vals.forEach((v, k) => {
      if (v == null) return (pen = false);
      p += `${pen ? "L" : "M"}${x(k).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    });
    return p;
  };

  // Draws each kind's days and its strong line, and returns the strong values, one list per kind.
  // values(d) gives a day's numbers along the chart; path turns a list of numbers into a line.
  function kindLines(f, values, path) {
    const lines = el("g", {}, f.svg);
    const strong = KINDS.map((k) => {
      for (const d of k.days) {
        const solo = k.days.length === 1 ? " line-solo" : "";
        el("path", { class: `line line-day day-${k.key}${solo}`, d: path(values(d)), "data-day": d.date, "data-raise": "" }, lines).style.setProperty("--kind", k.color);
      }
      const lists = k.days.map(values);
      return { kind: k, med: lists[0].map((_, i) => median(lists.map((v) => v[i]))) };
    });
    for (const { kind, med } of strong) {
      if (kind.days.length > 1) el("path", { class: "line line-median", d: path(med) }, f.svg).style.stroke = kind.color;
    }
    return strong;
  }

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
      const rows = [{ color: dayColor(near), value: opts.fmt(opts.value(near, k)), label: opts.where(k) }];
      for (const { kind, med } of opts.strong) {
        if (med[k] != null && near !== (kind.days.length === 1 && kind.days[0])) rows.push({ color: kind.color, value: opts.fmt(med[k]), label: strongLabel(kind) });
      }
      tip.show(px, py, near.title, rows);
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

  // The median day's alpha share in one stretch of the timer, from the points drawn in it.
  function alphaShare(list, from, to) {
    const inside = (_, k) => STEPS[k].from >= from && STEPS[k].to <= to;
    return median(list.map((d) => median(d.alpha.share.filter(inside))));
  }

  function alphaChart() {
    const box = document.getElementById("chart-alpha");
    const tlH = timelineH(box.clientWidth);
    const narrow = isNarrow(box);
    const head = headingH(narrow) + headH(narrow); // between the timeline and the plot
    const f = frame(box, tlH + head + panelHeight(box.clientWidth) + AXIS_H, { t: tlH + head, b: AXIS_H, ...EDGE });
    const x = scale(0, X_MAX, f.x0, f.x1);
    const y = scale(0, 0.8, f.y0, f.y1);

    for (const b of TIMER_BLOCKS) {
      if (b.fill) el("rect", { x: x(b.from), y: f.y1, width: x(b.to) - x(b.from), height: f.y0 - f.y1 }, f.svg).style.fill = b.fill;
    }
    timeline(f, TIMER_BLOCKS.map((b) => ({ kind: b.kind, x0: x(b.from), x1: x(b.to) })), f.y1 - head - 2);
    el("text", { class: "panel-title", x: f.x0, y: f.y1 - (narrow ? 25 : 9) }, f.svg).textContent = "Alpha · share of the whole signal";
    const stats = medianStats(f, ["open", "closed", "open"], narrow);
    stats.headings(f.y1 - 23);
    stats.row(f.y1 - 9, (kind) => [[0, CLOSE], [CLOSE, OPEN], [OPEN, X_MAX]].map(([from, to]) => pct(alphaShare(kind.days, from, to))));
    gridY(f, y, [0, 0.2, 0.4, 0.6, 0.8], pct);
    const minutes = TIMER_MINUTES.map((m) => ({ ...m, x: x(m.t) }));
    minuteLines(f, minutes, f.y1, f.y0);
    minuteAxis(f, minutes, f.y0);
    yTitle(f, "Share of signal", f.y1, f.y0);

    const grid = STEPS.map((s) => s.mid);
    const path = linePath((k) => x(grid[k]), (v) => y(Math.min(0.8, v)));
    const strong = kindLines(f, (d) => d.alpha.share, path);

    legend(document.getElementById("alpha-legend"), [...kindKey(), ...stats.key]);
    lineHover(f, box, {
      index: (px) => Math.max(0, STEPS.findLastIndex((s) => s.from <= x.invert(px))),
      x: (k) => x(grid[k]),
      y: (v) => y(Math.min(0.8, v)),
      value: (d, k) => d.alpha.share[k],
      fmt: pct,
      where: (k) => [...new Set([stepName(STEPS[k]), blockAt(grid[k])])].join(" · "),
      strong,
    });
  }

  // ---------- state of mind: the rest before, the meditation, the rest after ----------

  const STATE = [
    { key: "theta", title: "Theta · inward focus, or drowsiness" },
    { key: "alpha", title: "Alpha · relaxed and awake" },
    { key: "beta", title: "Beta · alert, busy thinking" },
  ];

  // One kind's median share of a rhythm before, during and after.
  const phases = (key, kind) => [0, 1, 2].map((j) => median(kind.days.filter((d) => d.phases).map((d) => d.phases[key][j])));

  function stateChart() {
    const box = document.getElementById("chart-state");
    const list = days.filter((d) => d.state);
    if (!list.length) return;
    const blank = list[0].state.alpha.map(() => null); // a day whose eye edges were not found
    // Along the x axis: the timer, from the eyes closing to their opening. The instructions have no points.
    const steps = STEPS.filter((s) => s.from >= CLOSE && s.to <= OPEN && !(s.from >= PLAY && s.to <= MEDITATE));
    const n = steps.length;
    const where = (k) => `${steps[k].to <= PLAY ? "before · " : steps[k].from >= END ? "after · " : ""}${stepName(steps[k])}`;

    const narrow = isNarrow(box);
    const panelH = panelHeight(box.clientWidth);
    const head = headH(narrow);
    const gapY = 12;
    const heading = headingH(narrow);
    const top0 = timelineH(box.clientWidth) + 2 + heading;
    const f = frame(box, top0 + STATE.length * (head + panelH + AXIS_H) + (STATE.length - 1) * gapY, { t: top0, b: AXIS_H, ...EDGE });
    const x = scale(CLOSE, OPEN, f.x0, f.x1);
    const at = (k) => x(steps[k].mid);
    const minutes = TIMER_MINUTES.filter((m) => m.t >= CLOSE && m.t <= OPEN).map((m) => ({ ...m, x: x(m.t) }));

    const stats = medianStats(f, ["before", "during", "after"], narrow);
    stats.headings(top0 + 1);

    const restX1 = x(PLAY);
    const medX0 = x(MEDITATE);
    const medX1 = x(END);
    timeline(f, [
      { kind: "closed", x0: f.x0, x1: restX1 },
      { kind: "instructions", x0: restX1, x1: medX0 },
      { kind: "meditation", x0: medX0, x1: medX1 },
      { kind: "closed", x0: medX1, x1: f.x1 },
    ], top0 - heading - 4);

    const panels = STATE.map((b, i) => {
      const top = top0 + i * (head + panelH + AXIS_H + gapY) + head;
      const bottom = top + panelH;
      const all = list.flatMap((d) => d.state[b.key]).filter((v) => v != null);
      let lo = Math.min(...all);
      let hi = Math.max(...all);
      const padV = Math.max(0.02, (hi - lo) * 0.15);
      lo = Math.max(0, Math.floor((lo - padV) * 50) / 50);
      hi = Math.ceil((hi + padV) * 50) / 50;
      const y = scale(lo, hi, bottom - 2, top + 2);
      el("text", { class: "panel-title", x: f.x0, y: top - (narrow ? 25 : 9) }, f.svg).textContent = b.title;
      el("rect", { x: restX1, y: top, width: medX0 - restX1, height: panelH }, f.svg).style.fill = "var(--band-instructions)";
      el("rect", { x: medX0, y: top, width: medX1 - medX0, height: panelH }, f.svg).style.fill = "var(--band-meditation)";
      for (const v of ticks(lo, hi, 3)) {
        el("line", { class: "grid", x1: f.x0, x2: f.x1, y1: y(v), y2: y(v) }, f.svg);
        el("text", { x: f.x0 - 8, y: y(v) + 3.5, "text-anchor": "end" }, f.svg).textContent = pct(v);
      }
      minuteLines(f, minutes, top, bottom);
      minuteAxis(f, minutes, bottom);
      yTitle(f, "Share of 4–30 Hz", top, bottom);
      el("line", { class: "axis", x1: f.x0, x2: f.x1, y1: bottom, y2: bottom }, f.svg);
      const path = linePath(at, y);
      const strong = kindLines(f, (d) => (d.state ? d.state[b.key] : blank), path);

      stats.row(top - 9, (kind) => phases(b.key, kind).map(pct));
      return { ...b, top, bottom, y, strong };
    });

    legend(document.getElementById("state-legend"), [...kindKey(), ...stats.key]);

    // Hover: the day whose line is nearest the pointer, in the panel under it.
    const cross = el("path", { class: "crosshair", visibility: "hidden" }, f.svg);
    const tip = tooltip(box);
    const hit = el("rect", { class: "hit", x: f.x0, y: top0, width: f.x1 - f.x0, height: f.y0 - top0 }, f.svg);
    let near = null;
    const move = (e) => {
      const [px, py] = pointer(f, e);
      let k = 0;
      for (let j = 1; j < n; j++) if (Math.abs(at(j) - px) < Math.abs(at(k) - px)) k = j;
      const panel = panels.find((p) => py <= p.bottom + AXIS_H + gapY / 2) || panels[panels.length - 1];
      cross.setAttribute("d", panels.map((p) => `M${at(k)},${p.top}V${p.bottom}`).join(""));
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
      // Near a day's line: that day's three rhythms. Otherwise each kind's strong line, in the panel under the pointer.
      if (near) tip.show(px, py, `${near.title} · ${where(k)}`, panels.map((p) => ({ color: dayColor(near), value: pct(near.state[p.key][k]), label: p.key })));
      else tip.show(px, py, `${panel.key[0].toUpperCase()}${panel.key.slice(1)} · ${where(k)}`, panel.strong.map(({ kind, med }) => ({ color: kind.color, value: pct(med[k]), label: strongLabel(kind) })));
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
        move(e); // the tooltip's key follows the pin
      }
    });
  }

  // ---------- three questions: the change in each rhythm's own power that each one asks about ----------

  const change = (v) => (v == null ? "–" : `${signed(Math.round(v * 100))}%`);
  // In the order of QUESTIONS in scripts/effect.py, which is the order of each day's change.
  const QUESTIONS = [
    { key: "minutes", asks: "seventh minute against the first" },
    { key: "rests", asks: "rest after against the rest before" },
    { key: "meditation", asks: "meditation against the two rests" },
  ];

  function compareChart() {
    const box = document.getElementById("chart-compare");
    const list = days.filter((d) => d.change);
    if (!list.length) return;
    const narrow = box.clientWidth < 520;
    const rowH = 26;
    const gapY = 14;
    const colW = narrow ? 40 : 52; // the medians, a column for each kind
    const m = { t: 22, r: 18 + KINDS.length * colW, b: AXIS_H, l: narrow ? 104 : 124 };
    const f = frame(box, m.t + STATE.length * QUESTIONS.length * rowH + (STATE.length - 1) * gapY + m.b, m);
    const all = list.flatMap((d) => STATE.flatMap((b) => d.change[b.key])).filter((v) => v != null);
    const x = scale(Math.min(-0.1, Math.floor(Math.min(...all) * 10 - 0.4) / 10), Math.max(0.1, Math.ceil(Math.max(...all) * 10 + 0.4) / 10), f.x0, f.x1);
    for (const v of ticks(x.invert(f.x0), x.invert(f.x1), narrow ? 2 : 8)) {
      el("line", { class: Math.abs(v) < 1e-9 ? "axis" : "grid", x1: x(v), x2: x(v), y1: f.y1, y2: f.y0 }, f.svg);
      el("text", { x: x(v), y: f.y0 + 18, "text-anchor": "middle" }, f.svg).textContent = change(v).replace("±", "");
    }
    el("text", { x: x(0), y: 12, "text-anchor": "middle" }, f.svg).textContent = "no change";
    xTitle(f, "Change in power", f.y0);
    const colX = (i) => f.width - (KINDS.length - 1 - i) * colW;
    KINDS.forEach((k, i) => marker(f.svg, k.shape, colX(i) - 14, 8, 4, k.color));
    const tip = tooltip(box);
    STATE.forEach((b, i) => {
      QUESTIONS.forEach((question, j) => {
        const cy = f.y1 + i * (QUESTIONS.length * rowH + gapY) + (j + 0.5) * rowH;
        if (!j) el("text", { class: "panel-title", x: 0, y: cy + 4 }, f.svg).textContent = `${b.key[0].toUpperCase()}${b.key.slice(1)}`;
        el("text", { class: "row-label", x: f.x0 - 12, y: cy + 4, "text-anchor": "end" }, f.svg).textContent = question.key;
        // Behind the dots, the span the meditation days cover.
        const med = (KIND.meditation?.days || []).map((d) => d.change?.[b.key][j]).filter((v) => v != null);
        if (med.length > 1) el("line", { class: "span", x1: x(Math.min(...med)), x2: x(Math.max(...med)), y1: cy, y2: cy }, f.svg);
        const dots = [];
        const marks = el("g", {}, f.svg); // keeps a raised dot under the hit area
        for (const k of KINDS) {
          for (const d of k.days) {
            const v = d.change?.[b.key][j];
            if (v == null) continue;
            marker(marks, k.shape, x(v), cy, 5, k.color, { class: `mark day-${k.key}${k.days.length === 1 ? " mark-solo" : ""}`, "data-day": d.date, "data-raise": "" });
            dots.push({ d, v });
          }
        }
        KINDS.forEach((k, i) => {
          const mid = median(k.days.map((d) => d.change?.[b.key][j]));
          if (k.days.length > 1 && mid != null) marker(marks, k.shape, x(mid), cy, 6, k.color, { class: "mark-median" });
          el("text", { class: "panel-stat panel-stat-value", x: colX(i), y: cy + 4, "text-anchor": "end" }, f.svg).textContent = change(mid);
        });
        const hit = el("rect", { class: "hit", x: f.x0, y: cy - rowH / 2, width: f.x1 - f.x0, height: rowH }, f.svg);
        let near = null;
        const move = (e) => {
          const [px, py] = pointer(f, e);
          near = dots.reduce((a, q) => (Math.abs(x(q.v) - px) < Math.abs(x(a.v) - px) ? q : a), dots[0]);
          if (near && Math.abs(x(near.v) - px) > 28) near = null;
          hoverIn(f.svg, near && near.d.date);
          if (near) tip.show(px, py, `${near.d.title}: ${question.asks}`, STATE.map((q) => ({ value: change(near.d.change[q.key][j]), label: q.key })));
          else tip.hide();
        };
        hit.addEventListener("pointermove", move);
        hit.addEventListener("pointerleave", () => {
          hoverIn(f.svg, null);
          tip.hide();
        });
        hit.addEventListener("click", (e) => {
          move(e);
          if (near) pin(near.d.date);
        });
      });
    });
    legend(document.getElementById("compare-legend"), KINDS.map((k) => ({ shape: k.shape, color: k.color, label: strongLabel(k) })));
  }

  // ---------- one chart for each question: the path behind its change ----------

  // On a log scale, so half as much and twice as much sit equally far from no change.
  const LEVELS = [-0.5, -0.25, 0, 0.5, 1, 2, 4];
  const lift = (v) => Math.log2(1 + v);

  // Every day's changes along one x axis. all: every number the y axis must hold, so panels side by side share a scale.
  // at: where each number falls on the x axis; dress(f, x) draws what is particular to the chart.
  function changeChart(box, { head, all, axis, domain, at, values, where, dress }) {
    const f = frame(box, head + 140 + AXIS_H, { t: head, b: AXIS_H, ...EDGE });
    const lifts = all.filter((v) => v != null).map(lift);
    const pad = (Math.max(...lifts) - Math.min(...lifts)) * 0.06;
    const log = scale(Math.min(...lifts) - pad, Math.max(...lifts) + pad, f.y0, f.y1);
    const y = (v) => log(lift(v));
    const x = scale(...domain, f.x0, f.x1);
    dress(f, x);
    gridY(f, y, LEVELS.filter((v) => y(v) > f.y1 && y(v) < f.y0), (v) => (v ? change(v) : "0%"));
    el("line", { class: "axis", x1: f.x0, x2: f.x1, y1: y(0), y2: y(0) }, f.svg);
    yTitle(f, axis, f.y1, f.y0);
    const px = at.map(x);
    const list = (d) => values(d) ?? at.map(() => null); // a day whose eye edges were not found
    lineHover(f, box, {
      index: (p) => px.reduce((a, q, k) => (Math.abs(q - p) < Math.abs(px[a] - p) ? k : a), 0),
      x: (k) => px[k],
      y,
      value: (d, k) => list(d)[k],
      fmt: change,
      where,
      strong: kindLines(f, list, linePath((k) => px[k], y)),
    });
  }

  // A rhythm's name and, under it, each kind's median change for one question; stacked puts each kind on its own line.
  function rhythmHead(f, x0, key, question, stacked) {
    const j = QUESTIONS.findIndex((q) => q.key === question);
    const top = f.y1 - 9 - (stacked ? 14 * (KINDS.length - 1) : 0);
    el("text", { class: "panel-title", x: x0, y: top - 16 }, f.svg).textContent = sentence(key);
    KINDS.forEach((k, i) => {
      const [left, y] = stacked ? [x0, top + 14 * i] : [x0 + 60 * i, top];
      marker(f.svg, k.shape, left + 5, y - 4, 4, k.color);
      el("text", { class: "panel-stat panel-stat-value", x: left + 14, y }, f.svg).textContent = change(median(k.days.map((d) => d.change?.[key][j])));
    });
  }

  // Each minute of the meditation against the first.
  const minutesChart = (key) => () =>
    changeChart(document.getElementById(`chart-minutes-${key}`), {
      head: 40,
      all: days.flatMap((d) => STATE.flatMap((b) => d.by_minute?.[b.key] ?? [])),
      axis: "vs 1st minute",
      domain: [0, SEVEN],
      at: MINUTES.slice(1).map((m) => m - 0.5),
      values: (d) => d.by_minute?.[key],
      where: (k) => `minute ${k + 1}`,
      dress(f, x) {
        rhythmHead(f, f.x0, key, "minutes");
        const minutes = MINUTES.map((m) => ({ label: `${m}`, x: x(m) }));
        minuteLines(f, minutes, f.y1, f.y0);
        minuteAxis(f, minutes, f.y0);
      },
    });

  // The rest after against the rest before, 1 Hz at a time. An octave is as wide at 4 Hz as at 15.
  const BANDS = { theta: [4, 8], alpha: [8, 12], beta: [12, 30] };
  function hzChart() {
    const box = document.getElementById("chart-hz");
    const narrow = isNarrow(box);
    changeChart(box, {
      head: narrow ? 54 : 40,
      all: days.flatMap((d) => d.by_hz ?? []),
      axis: "After vs before",
      domain: [BANDS.theta[0], BANDS.beta[1]].map(Math.log2),
      at: Array.from({ length: BANDS.beta[1] - BANDS.theta[0] }, (_, k) => Math.log2(BANDS.theta[0] + k + 0.5)),
      values: (d) => d.by_hz,
      where: (k) => `${BANDS.theta[0] + k}–${BANDS.theta[0] + k + 1} Hz`,
      dress(f, x) {
        for (const [key, [from]] of Object.entries(BANDS)) {
          const x0 = x(Math.log2(from));
          rhythmHead(f, x0, key, "rests", narrow);
          el("line", { class: "axis", x1: x0, x2: x0, y1: f.y1, y2: f.y0 }, f.svg);
        }
        for (const hz of [4, 6, 8, 10, 12, 15, 20, 25, 30]) el("text", { x: x(Math.log2(hz)), y: f.y0 + 18, "text-anchor": "middle" }, f.svg).textContent = hz;
        xTitle(f, "Frequency, Hz", f.y0);
      },
    });
  }

  // The rest before, the meditation and the rest after, each against the two rests together: their geometric mean,
  // so the rests sit equally far from it, one on each side.
  const apart = (d, key) => {
    if (!d.change) return null;
    const [, rests, meditation] = d.change[key];
    return [1 / Math.sqrt(1 + rests) - 1, meditation, Math.sqrt(1 + rests) - 1];
  };
  const apartChart = (key) => () =>
    changeChart(document.getElementById(`chart-apart-${key}`), {
      head: 40,
      all: days.flatMap((d) => STATE.flatMap((b) => apart(d, b.key) ?? [])),
      axis: "vs the two rests",
      domain: [0, 3],
      at: [0.5, 1.5, 2.5],
      values: (d) => apart(d, key),
      where: (k) => ["rest before", "meditation", "rest after"][k],
      dress(f, x) {
        rhythmHead(f, f.x0, key, "meditation");
        el("rect", { x: x(1), y: f.y1, width: x(2) - x(1), height: f.y0 - f.y1 }, f.svg).style.fill = "var(--band-meditation)";
        ["before", "meditation", "after"].forEach((name, k) => (el("text", { x: x(k + 0.5), y: f.y0 + 18, "text-anchor": "middle" }, f.svg).textContent = name));
        xTitle(f, "Part of the sitting", f.y0);
      },
    });

  // ---------- through the seven minutes: five metrics, all in the same 30 s steps ----------

  // The number of steps is the length of each list; scripts/journey.py sets it (COURSE_PARTS).
  const COURSE = [
    { key: "gaps", name: "alpha's gaps", title: "Alpha gaps · time without the relaxed rhythm", axis: "Share of time", fmt: pct },
    { key: "muscle", name: "muscle", title: "Muscle · tension in the face, jaw or neck", axis: "vs day's average", fmt: times, log: true, average: 1 },
    { key: "speed", name: "alpha's speed", title: "Alpha's speed · faster or slower", axis: "vs day's average", average: 0, fmt: (v) => (v == null ? "–" : `${signed(+v.toFixed(2))} Hz`) },
    { key: "swings", name: "alpha's swings", title: "Alpha's swings · how much it comes and goes", axis: "vs day's average", average: 1, fmt: (v) => (v == null ? "–" : change(v - 1)) },
    { key: "complexity", name: "the signal's complexity", title: "Complexity · how hard the signal is to predict", axis: "vs day's average", average: 1, fmt: (v) => (v == null ? "–" : `${signed(+((v - 1) * 100).toFixed(1))}%`) },
  ];

  // One kind of day's median in the first minute and in the seventh, from the points drawn in them.
  function courseEnds(list, key) {
    const minute = (d, k) => {
      const v = d.course[key];
      const part = v.slice((k * v.length) / SEVEN, ((k + 1) * v.length) / SEVEN).filter((q) => q != null);
      return part.length ? part.reduce((a, q) => a + q, 0) / part.length : null;
    };
    return [0, SEVEN - 1].map((k) => median(list.map((d) => minute(d, k))));
  }

  function courseChart() {
    const box = document.getElementById("chart-course");
    const list = days.filter((d) => d.course);
    if (!list.length) return;
    const panelH = panelHeight(box.clientWidth);
    const narrow = isNarrow(box);
    const head = headH(narrow);
    const gapY = 12;
    const topOf = (i) => headingH(narrow) + i * (head + panelH + AXIS_H + gapY) + head;
    const f = frame(box, topOf(COURSE.length) - head - gapY, { t: 0, b: AXIS_H, ...EDGE });
    const x = scale(0, SEVEN, f.x0, f.x1);
    const minutes = MINUTES.map((m) => ({ label: `${m}`, x: x(m) }));
    const stats = medianStats(f, ["1st minute", "7th minute"], narrow);
    stats.headings(11);

    const panels = COURSE.map((m, i) => {
      const top = topOf(i);
      const bottom = top + panelH;
      const n = list[0].course[m.key].length;
      const at = (k) => ((k + 0.5) / n) * SEVEN; // the middle of step k
      const to = m.log ? Math.log2 : (v) => v;
      const all = list.flatMap((d) => d.course[m.key]).filter((v) => v != null).map(to);
      const pad = (Math.max(...all) - Math.min(...all)) * 0.06;
      const lo = m.key === "gaps" ? 0 : Math.min(...all) - pad;
      const y = scale(lo, Math.max(...all) + pad, bottom - 2, top + 2);
      el("text", { class: "panel-title", x: f.x0, y: top - (narrow ? 25 : 9) }, f.svg).textContent = m.title;
      stats.row(top - 9, (kind) => courseEnds(kind.days.filter((d) => d.course), m.key).map(m.fmt));
      const marks = m.log ? [0.25, 0.5, 1, 2, 4, 8].filter((v) => to(v) >= y.invert(bottom) && to(v) <= y.invert(top)) : ticks(y.invert(bottom), y.invert(top), 4);
      for (const v of marks) {
        el("line", { class: "grid", x1: f.x0, x2: f.x1, y1: y(to(v)), y2: y(to(v)) }, f.svg);
        el("text", { x: f.x0 - 8, y: y(to(v)) + 3.5, "text-anchor": "end" }, f.svg).textContent = v === m.average ? "average" : m.fmt(v);
      }
      minuteLines(f, minutes, top, bottom);
      minuteAxis(f, minutes, bottom);
      yTitle(f, m.axis, top, bottom);
      el("line", { class: "axis", x1: f.x0, x2: f.x1, y1: bottom, y2: bottom }, f.svg);
      const path = linePath((k) => x(at(k)), (v) => y(to(v)));
      const strong = kindLines(f, (d) => (d.course ? d.course[m.key] : Array(n).fill(null)), path);
      return { ...m, top, bottom, n, at, strong, y: (v) => y(to(v)) };
    });

    legend(document.getElementById("course-legend"), [...kindKey(), ...stats.key]);

    // Hover: the day whose line is nearest the pointer, in the panel under it.
    const cross = el("path", { class: "crosshair", visibility: "hidden" }, f.svg);
    const tip = tooltip(box);
    const hit = el("rect", { class: "hit", x: f.x0, y: 0, width: f.x1 - f.x0, height: f.y0 }, f.svg);
    let near = null;
    const move = (e) => {
      const [px, py] = pointer(f, e);
      const p = panels.find((q) => py <= q.bottom + AXIS_H + gapY / 2) || panels[panels.length - 1];
      const k = Math.max(0, Math.min(p.n - 1, Math.floor((x.invert(px) / SEVEN) * p.n)));
      cross.setAttribute("d", panels.map((q) => `M${x(p.at(k))},${q.top}V${q.bottom}`).join(""));
      cross.setAttribute("visibility", "visible");
      near = null;
      let dist = 28;
      for (const d of list) {
        const v = d.course[p.key][k];
        if (v == null) continue;
        const gap = Math.abs(p.y(v) - py);
        if (gap < dist) {
          dist = gap;
          near = d;
        }
      }
      hoverIn(f.svg, near && near.date);
      const span = `${mmss((k / p.n) * SEVEN * 60)}–${mmss(((k + 1) / p.n) * SEVEN * 60)}`;
      const rows = p.strong.filter(({ kind, med }) => med[k] != null && !(near && kind.days.length === 1 && kind.days[0] === near)).map(({ kind, med }) => ({ color: kind.color, value: p.fmt(med[k]), label: strongLabel(kind) }));
      if (near) rows.unshift({ color: dayColor(near), value: p.fmt(near.course[p.key][k]), label: `${p.name}, ${span}` });
      tip.show(px, py, near ? near.title : `${sentence(p.name)}, ${span}`, rows);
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
        move(e); // the tooltip's key follows the pin
      }
    });
  }

  // ---------- what each chart shows so far, in a sentence ----------

  const typical = days.length > 1 ? "On the median day" : `On ${last.label}`;
  const onDays = (k) => `on the ${k.days.length > 1 ? "median " : ""}${k.label}`; // the numbers are medians: not every day moves that way
  const sentence = (t) => t[0].toUpperCase() + t.slice(1);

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
    const kinds = KIND.silent ? `: ${KINDS.map((k) => `${k.days.length} ${k.key}`).join(" and ")}` : "";
    if (n === 1) return `1 sitting so far, on ${last.label}. ${ok ? "The recording is good" : "The recording needs a second look"}.`;
    const sat = missed ? `${n} sittings in ${span} days${longest > 1 ? `, ${longest} in a row at best` : ""}` : `${n} days in a row`;
    const withKinds = `${sat}${kinds}`;
    const good = ok === n ? "Every recording is good" : `${ok} of ${n} recordings ${ok === 1 ? "is" : "are"} good`;
    return `${withKinds}. ${good}.`;
  }

  // The sentence uses the chart's own numbers, alpha's share of the signal. The verdict comes from
  // check 1, which compares alpha's own strength; strengthInsight gives those numbers in the notes.
  const strength = (when) => median(days.map((d) => d.checks.reactivity[when]));
  function sensorInsight() {
    const jumps = days.map((d) => d.checks.reactivity);
    const pre = strength("pre");
    const post = strength("post");
    if (pre == null || post == null) return "";
    const share = (from, to) => pct(alphaShare(days, from, to));
    const fact = `${typical}, closing them took it from ${share(0, CLOSE)} of the signal to ${share(CLOSE, PLAY)}, and opening them at the end dropped it from ${share(END, OPEN)} to ${share(OPEN, X_MAX)}`;
    const weakPre = (v) => v == null || v < T.reactivity_min;
    const weakPost = (v) => v == null || v < T.reactivity_post_min;
    if (weakPre(pre) || weakPost(post)) return `${fact}. That is too weak to trust the rhythms below yet.`;
    const both = jumps.filter((j) => weakPre(j.pre) && weakPost(j.post)).length; // days that fell short before and after
    if (both) return `${fact}. ${both} ${both === 1 ? "day" : "days"} fell short both times.`;
    return `${fact}, so the sensor is hearing the brain.`;
  }

  function strengthInsight() {
    const pre = strength("pre");
    const post = strength("post");
    if (pre == null || post == null) return "";
    return `Alpha itself gets stronger, by a median of ${times(pre)} at the start and ${times(post)} at the end, which is what "Alpha reacts" checks in the calendar.`;
  }

  // "falls from 70% to 59%", before to after; the chart itself gives the number during meditation.
  function movement(values) {
    const [b, d, a] = values.map((v) => Math.round(v * 100));
    const verb = (x) => (x > 0 ? "rises" : "falls");
    const moved = (x) => Math.abs(x) >= 2; // under two points is no change
    if (moved(a - b)) return `${verb(a - b)} from ${b}% to ${a}%`;
    if (moved(d - b)) return `${verb(d - b)} from ${b}% to ${d}%, then returns to ${a}%`;
    return `holds near ${b}%`;
  }

  // How alpha's move compares with published studies, and whether there are enough days to trust it.
  // Against rest, studies find alpha up, down and unchanged (Lieberman et al., 2025).
  const EARLY = 14; // days before a pattern is worth trusting
  function stateContext(kind) {
    const [before, , after] = phases("alpha", kind).map((v) => Math.round(v * 100));
    const net = Math.abs(after - before) < 2 ? 0 : after - before;
    const n = kind.days.length;
    const parts = [];
    if (net) parts.push("Studies are split on which way alpha goes");
    if (n < EARLY) parts.push(`${n} ${n === 1 ? "day is" : "days are"} too few to be sure`);
    return parts.length ? ` ${parts.join("; ")}.` : "";
  }

  // The two rhythms that moved most. Shares, not amounts: one can rise only because another falls.
  function stateInsight() {
    const kind = KIND.meditation;
    if (!kind || !kind.days.some((d) => d.state)) return "";
    const where = sentence(onDays(kind));
    const bands = STATE.map((b) => {
      const v = phases(b.key, kind);
      return { name: b.key, v, range: Math.max(...v) - Math.min(...v) };
    }).filter((b) => b.v.every((q) => q != null)).sort((p, q) => q.range - p.range);
    if (bands.length < 2) return "";
    if (Math.round(bands[0].range * 100) < 2) return `${where}, the three rhythms hold steady from rest, through meditation, to rest after.`;
    const [first, second] = bands;
    const silent = KIND.silent && KIND.silent.days.some((d) => d.state)
      ? ` ${sentence(onDays(KIND.silent))}, ${first.name}'s ${movement(phases(first.name, KIND.silent))} and ${second.name}'s ${movement(phases(second.name, KIND.silent))}.`
      : "";
    return `${where}, ${first.name}'s share ${movement(first.v)} and ${second.name}'s ${movement(second.v)}.${silent}${stateContext(kind)}`;
  }

  // The latest sitting's alpha gaps, first minute to seventh, beside each kind's median day.
  function latestInsight() {
    const latest = days.filter((d) => d.course).pop();
    if (!latest) return "";
    const ends = (list) => courseEnds(list, "gaps");
    const [first, end] = ends([latest]);
    if (first == null || end == null) return "";
    const kinds = KINDS.map((k) => [k, k.days.filter((d) => d.course)]).filter(([, list]) => list.length > 1);
    const usual = kinds.map(([k, list]) => `${pct(ends(list)[0])} to ${pct(ends(list)[1])} on the median ${k.label}`).join(" and ");
    return `On ${latest.label}, my latest sitting, alpha was missing ${pct(first)} of the time in the first minute and ${pct(end)} in the seventh.${usual ? ` It goes from ${usual}.` : ""}`;
  }

  // Which metrics climb or fall through the seven minutes on nearly every day. A day's direction is
  // the slope of a straight line through its steps, so one odd step can't set it.
  const NEARLY_ALL = 0.85;
  function courseInsight() {
    const list = days.filter((d) => d.course);
    if (list.length < 4) return "";
    const slope = (v) => v.reduce((a, q, k) => a + (q == null ? 0 : q * (k - (v.length - 1) / 2)), 0);
    const lean = COURSE.map((m) => {
      const up = list.filter((d) => slope(d.course[m.key]) > 0);
      const rises = up.length * 2 > list.length;
      const most = Math.max(up.length, list.length - up.length);
      const silent = list.filter((d) => d.kind === "silent");
      return { m, most, rises, steady: most >= NEARLY_ALL * list.length, silentToo: silent.length > 0 && silent.every((d) => up.includes(d) === rises) };
    });
    const same = lean.filter((q) => q.steady);
    if (!same.length) return "None of the five climbs or falls the same way on nearly every day.";
    const said = same.map(({ m, most, rises }) => `${m.name} ${rises ? "climbs" : "falls"} on ${most} of ${list.length} days`).join(" and ");
    const rest = COURSE.length - same.length;
    const silent = same.every((q) => q.silentToo) ? ", every silent day included" : "";
    return `${sentence(said)}${silent}.${rest ? ` The other ${rest === 1 ? "one rises" : `${["", "", "two", "three", "four"][rest]} rise`} on some days and ${rest === 1 ? "falls" : "fall"} on others.` : ""}`;
  }

  // Does alpha fall without the meditation too? The rule was set before the first silent day:
  // a fall like the meditation days' shows it doesn't need the audio, no fall points to the
  // audio or the meditation, and anything between settles nothing.
  const SILENT_PLANNED = 4; // raised from 3 after the first: scripts/effect.py can't reach its bar with fewer
  const LEVEL = 0.1; // a change smaller than this is level
  function compareInsight() {
    const after = (k) => (k ? k.days.map((d) => d.change?.alpha[1]).filter((v) => v != null) : []);
    const med = after(KIND.meditation);
    const silent = after(KIND.silent);
    if (!med.length || !silent.length) return "";
    const span = (v) => {
      const [lo, hi] = [Math.min(...v.map(Math.abs)), Math.max(...v.map(Math.abs))].map((q) => Math.round(q * 100));
      return lo === hi ? `${lo}%` : `${lo}–${hi}%`;
    };
    const s = median(silent);
    const same = s <= Math.max(...med);
    const told = [...med, ...silent].every((v) => v < 0)
      ? `By the end, alpha's own power is ${span(silent)} lower on silent days and ${span(med)} lower on meditation days`
      : `By the end, alpha's own power has changed by ${change(s)} on silent days and ${change(median(med))} on meditation days`;
    const reading = same
      ? ", so the fall doesn't need the voice, the music or the words"
      : Math.abs(s) < LEVEL
        ? ", so the audio or the meditation seems to lower it"
        : ", too far between to say which causes it";
    const left = SILENT_PLANNED - silent.length;
    return `${told}${reading}.${left > 0 ? ` That is a first hint from ${silent.length} silent ${silent.length === 1 ? "day" : "days"} of ${SILENT_PLANNED} planned.` : ""}`;
  }

  // ---------- is there a difference: the checks of scripts/effect.py ----------

  // The rules are in the page; the numbers and verdicts come from the data, so a new recording updates them.
  // How each measure is named, and how its size is shown.
  const MEASURE = {
    theta: { name: "theta power", power: true },
    alpha: { name: "alpha power", power: true },
    beta: { name: "beta power", power: true },
    alpha_peak: { name: "alpha above the background", power: true },
    theta_peak: { name: "theta above the background", power: true },
    slope: { name: "the slope of the background" },
    alpha_centre: { name: "alpha's centre", unit: "Hz" },
    complexity: { name: "the signal's complexity" },
    spread: { name: "the spread of the spectrum" },
    burst_time: { name: "time in alpha bursts" },
    alpha_swing: { name: "how much alpha waxes and wanes" },
  };
  const nameOf = (key) => MEASURE[key]?.name ?? key;
  const VERDICTS = {
    seen: { tone: "yes", text: "Seen" },
    none: { tone: "none", text: "Not seen" },
    early: { tone: "open", text: "Too early" },
  };
  // A share of shuffles, without rounding a small one to nothing.
  const shuffles = (p) => (p < 0.01 ? "Under 1%" : `${Math.round(p * 100)}%`);
  const rise = (times_) => `${Math.round((times_ - 1) * 100)}%`;

  function driftText(c) {
    const m = MEASURE[c.measure] || {};
    if (m.unit) return `from ${c.first.toFixed(1)} to ${c.last.toFixed(1)} ${m.unit}`;
    if (m.power) return `${change(Math.exp(c.last - c.first) - 1)} from first day to last`;
    return c.last > c.first ? "rising" : "falling";
  }

  const closest = (c) => `Closest: ${nameOf(c.measure)}. ${shuffles(c.p)} of shuffles do as well.`;
  const FOUND = {
    ...Object.fromEntries(QUESTIONS.map((q) => [q.key, closest])),
    together: (c) => `${shuffles(c.p)} of shuffles do as well.`,
    planted: (c) => (c.caught == null ? `Misses even a ${rise(c.missed)} rise.` : `Catches a ${rise(c.caught)} rise${c.missed == null ? "" : `, misses ${rise(c.missed)}`}.`),
    end: (c) => `The true end ranks ${pct(c.rank)} of the way down the list, and ${pct(c.rank_silent)} on silent days. A guess would land at 50%.`,
    drift: (c) => `Closest: ${nameOf(c.measure)}, ${driftText(c)}. ${shuffles(c.p)} of shuffles do as well.`,
  };

  function effectTable() {
    const box = document.getElementById("effect");
    if (!box) return;
    box.hidden = !data.effect; // needs a few days of each kind
    if (!data.effect) return;
    for (const row of box.querySelectorAll("tr[data-check]")) {
      const key = row.dataset.check;
      const c = data.effect[key];
      const [, , found, cell] = row.cells;
      found.textContent = FOUND[key](c);
      let { tone, text } = VERDICTS[c.verdict];
      if (key === "planted") text = c.verdict === "seen" ? "Sharp enough" : "Large effects only";
      cell.replaceChildren();
      html("span", `verdict verdict-${tone}`, text, cell);
    }
  }

  // What one question has found so far, for the line under its heading.
  const asked = (key) => () => {
    const c = data.effect?.[key];
    if (!c) return "";
    if (c.verdict === "seen") return `Here the meditation days stand apart from the silent days, in ${nameOf(c.measure)}.`;
    return `Nothing sets the meditation days apart from the silent days so far. ${sentence(nameOf(c.measure))} comes closest: when I shuffle which days were silent, ${shuffles(c.p).toLowerCase()} of shuffles give some measure a gap as large.`;
  };

  // Alpha's peak moves up: less power just under 10 Hz, more just above 11 Hz.
  function hzInsight() {
    const list = days.filter((d) => d.by_hz);
    const count = (hz, sign) => {
      const n = list.filter((d) => sign * d.by_hz[hz - BANDS.theta[0]] > 0).length;
      return n === list.length ? `all ${n}` : `${n} of ${list.length}`;
    };
    return list.length ? `Alpha also speeds up: power at 9–10 Hz fell on ${count(9, -1)} days, and at 11–12 Hz it rose on ${count(11, 1)}.` : "";
  }

  function effectInsight() {
    const e = data.effect;
    if (!e) return "";
    const seen = QUESTIONS.filter((q) => e[q.key].verdict === "seen");
    if (seen.length) return `A difference is seen in ${seen.map((q) => `${nameOf(e[q.key].measure)}, the ${q.asks}`).join("; and in ")}.`;
    if (QUESTIONS.some((q) => e[q.key].verdict === "early")) {
      const silent = !e.more_silent ? "" : e.more_sittings === 1 ? ", a silent one" : `, ${e.more_silent} of them silent`;
      return `No difference is seen, but it is too early to say there is none: that takes at least ${e.more_sittings} more ${e.more_sittings === 1 ? "sitting" : "sittings"}${silent}.`;
    }
    const { caught } = e.planted;
    return `No difference is seen${caught == null ? "" : `. A change in alpha smaller than ${rise(caught)} could still be missed`}.`;
  }

  effectTable();

  for (const [id, say] of Object.entries({ "insight-habit": habitInsight, "insight-sensor": sensorInsight, "insight-strength": strengthInsight, "insight-state": stateInsight, "insight-compare": compareInsight, "insight-latest": latestInsight, "insight-course": courseInsight, "insight-minutes": asked("minutes"), "insight-hz": hzInsight, "insight-rests": asked("rests"), "insight-meditation": asked("meditation"), "insight-effect": effectInsight })) {
    const node = document.getElementById(id);
    if (node) node.textContent = say();
  }

  // ---------- wiring ----------

  const charts = {
    "chart-calendar": calendarChart,
    "chart-state": stateChart,
    "chart-compare": compareChart,
    "chart-course": courseChart,
    "chart-alpha": alphaChart,
    "chart-hz": hzChart,
    ...Object.fromEntries(STATE.flatMap(({ key }) => [[`chart-minutes-${key}`, minutesChart(key)], [`chart-apart-${key}`, apartChart(key)]])),
  };
  for (const [id, numbers] of [["minutes", "7th minute against 1st"], ["hz", "each rhythm, after against before"], ["apart", "meditation against the two rests"]]) {
    legend(document.getElementById(`${id}-legend`), [...kindKey(), { plain: true, label: `Numbers: ${numbers}` }]);
  }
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
