// Journey charts: reads the summary Jekyll inlines from _data/journey.json
// (written by scripts/journey.py) and draws every chart as plain SVG.
//
// Built for many sessions: every chart shows all sessions in the range (all of
// them by default). Per-session curves are drawn faint behind the selected
// session; everything else is one mark per session on a date axis, or one row
// or column per session.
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
  const all = (data.days || []).slice().sort((a, b) => a.date.localeCompare(b.date));
  if (!all.length) return;
  document.getElementById("journey").hidden = false;

  const NS = "http://www.w3.org/2000/svg";
  const DAY_MS = 86400000;
  const T = data.thresholds;
  const CUE = Object.fromEntries(data.cues.map((c) => [c.label, c.t]));
  const CLOSE = CUE["Close your eyes"];
  const PLAY = CUE["Start the meditation"];
  const END = CUE["End of meditation"];
  const OPEN = CUE["Open your eyes"];
  const X_MAX = 840;
  const STEP = all[0].alpha.step_s; // seconds per point of the alpha curve
  const HEAT_MAX = 0.6; // alpha share drawn darkest

  const CHECKS = [
    { key: "reactivity", label: "1 · Alpha reacts", short: "Alpha", value: (c) => `${times(c.reactivity.pre)} · ${times(c.reactivity.post)}`, rule: () => `both ≥ ${T.reactivity_min}×, start · end` },
    { key: "baseline", label: "2 · Baseline repeats", short: "Baseline", value: (c) => `${c.baseline.alpha_centre_hz ?? "–"} Hz`, rule: (c) => `within ${T.centre_band_hz} Hz of ${c.baseline.median_centre_hz} Hz` },
    { key: "timing", label: "3 · Timing holds", short: "Timing", value: (c) => `${signed(c.timing.drift_s)} s · blinks ${times(c.timing.blink_ratio)}`, rule: () => `within ± ${T.timing_s} s; blinks ≥ ${T.blink_ratio_min}×` },
  ];

  for (const d of all) {
    const dt = new Date(`${d.date}T00:00`);
    d.ms = dt.getTime();
    d.label = dt.toLocaleDateString("en", { month: "short", day: "numeric" });
    d.long = dt.toLocaleDateString("en", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
    d.ok = CHECKS.every((c) => d.checks[c.key].ok);
  }
  const byDate = new Map(all.map((d) => [d.date, d]));
  const last = all[all.length - 1];

  const state = { range: "all", day: last.date, align: "eyes" };

  function range() {
    if (state.range === "all") return all;
    const from = last.ms - (Number(state.range) - 1) * DAY_MS;
    return all.filter((d) => d.ms >= from);
  }
  const selected = () => byDate.get(state.day);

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

  const pct = (v, digits = 0) => (v == null ? "–" : `${(v * 100).toFixed(digits)}%`);
  const times = (v) => (v == null ? "–" : `${v.toFixed(1)}×`);
  const signed = (v) => (v == null ? "–" : v > 0 ? `+${v}` : v < 0 ? `−${Math.abs(v)}` : "±0");
  const mmss = (s) => {
    const sign = s < 0 ? "−" : "";
    s = Math.abs(Math.round(s));
    return `${sign}${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  };
  const textWidth = (s, px = 10.5) => s.length * px * 0.55;

  function frame(container, height, m) {
    container.querySelectorAll("svg").forEach((n) => n.remove());
    const width = Math.max(280, container.clientWidth);
    const svg = el("svg", { viewBox: `0 0 ${width} ${height}`, width, height });
    container.prepend(svg);
    return { svg, width, height, m, x0: m.l, x1: width - m.r, y0: height - m.b, y1: m.t };
  }

  function gridY(f, y, values, fmt) {
    for (const v of values) {
      const py = y(v);
      el("line", { class: "grid", x1: f.x0, x2: f.x1, y1: py, y2: py }, f.svg);
      el("text", { x: f.x0 - 8, y: py + 3.5, "text-anchor": "end" }, f.svg).textContent = fmt(v);
    }
    el("line", { class: "axis", x1: f.x0, x2: f.x1, y1: f.y0, y2: f.y0 }, f.svg);
  }

  function pointerX(f, e) {
    const r = f.svg.getBoundingClientRect();
    return ((e.clientX - r.left) / r.width) * f.width;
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
          else key.style.visibility = "hidden";
          html("span", "tip-value", r.value, row);
          html("span", "", r.label, row);
        }
        tip.hidden = false;
        const cw = container.clientWidth;
        const tw = tip.offsetWidth;
        let left = px + 14;
        if (left + tw > cw) left = px - tw - 14;
        tip.style.left = `${Math.max(0, left)}px`;
        tip.style.top = `${Math.max(0, py - tip.offsetHeight / 2)}px`;
      },
      hide() {
        tip.hidden = true;
      },
    };
  }

  function legend(id, items) {
    const target = document.getElementById(id);
    target.replaceChildren();
    for (const it of items) {
      const item = html("span", "key-item", null, target);
      if (it.gradient) {
        html("span", "key-gradient", null, item);
      } else {
        const key = html("span", `key-line${it.dash ? " key-dash" : ""}${it.faint ? " key-faint" : ""}`, null, item);
        key.style.setProperty("--key", it.color);
      }
      item.append(it.label);
    }
  }

  // ---------- the date axis shared by the per-session charts ----------

  function dateScale(list, x0, x1) {
    const pad = list.length > 1 ? Math.max(0.5 * DAY_MS, (list[list.length - 1].ms - list[0].ms) * 0.02) : DAY_MS;
    return scale(list[0].ms - pad, list[list.length - 1].ms + pad, x0, x1);
  }

  function dateAxis(f, x, list) {
    const pxPerDay = Math.abs(x(DAY_MS) - x(0)) || Infinity;
    const step = [1, 2, 7, 14, 28, 56].find((s) => s * pxPerDay >= 64) || 56;
    for (let ms = last.ms; ms >= list[0].ms - DAY_MS / 2; ms -= step * DAY_MS) {
      const px = x(ms);
      if (px < f.x0 - 1) break;
      el("line", { class: "axis", x1: px, x2: px, y1: f.y0, y2: f.y0 + 4 }, f.svg);
      el("text", { x: px, y: f.y0 + 17, "text-anchor": "middle" }, f.svg).textContent = new Date(ms).toLocaleDateString("en", { month: "short", day: "numeric" });
    }
  }

  function nearest(list, x, px) {
    let best = list[0];
    for (const d of list) if (Math.abs(x(d.ms) - px) < Math.abs(x(best.ms) - px)) best = d;
    return best;
  }

  function select(date) {
    if (!byDate.has(date)) return;
    state.day = date;
    renderAll();
  }

  function marker(parent, shape, cx, cy, size, color, cls) {
    const m =
      shape === "circle"
        ? el("circle", { cx, cy, r: size, class: cls }, parent)
        : el("path", { d: `M${cx},${cy - size * 1.25}L${cx + size * 1.25},${cy}L${cx},${cy + size * 1.25}L${cx - size * 1.25},${cy}Z`, class: cls }, parent);
    m.style.fill = color;
    return m;
  }

  // A chart with one mark per session on the date axis: lines, a pass band or line, a selected-day rule.
  function overDays(id, o) {
    const box = document.getElementById(id);
    const list = range();
    const f = frame(box, o.height || 220, { t: 14, r: o.refLabel ? 52 : 16, b: 28, l: 52 });
    const x = dateScale(list, f.x0, f.x1);
    const [lo, hi] = o.domain(list);
    const y = scale(lo, hi, f.y0, f.y1);

    if (o.band) {
      const [b0, b1] = o.band;
      el("rect", { x: f.x0, y: y(b1), width: f.x1 - f.x0, height: y(b0) - y(b1) }, f.svg).style.fill = "var(--band-open)";
    }
    gridY(f, y, ticks(lo, hi, 4), o.fmt);
    if (o.ref != null) {
      el("line", { class: "threshold", x1: f.x0, x2: f.x1, y1: y(o.ref), y2: y(o.ref) }, f.svg);
      if (o.refLabel) el("text", { x: f.x1 + 6, y: y(o.ref) + 3.5 }, f.svg).textContent = o.refLabel;
    }
    dateAxis(f, x, list);

    const sel = selected();
    if (list.includes(sel)) el("line", { class: "selected-rule", x1: x(sel.ms), x2: x(sel.ms), y1: f.y1, y2: f.y0 }, f.svg);

    const dense = list.length > 40;
    for (const s of o.series) {
      const pts = list.map((d) => [d, s.get(d)]).filter((p) => p[1] != null);
      if (pts.length > 1) {
        const line = el("path", { class: "line line-thin", d: pts.map((p, i) => `${i ? "L" : "M"}${x(p[0].ms).toFixed(1)},${y(p[1]).toFixed(1)}`).join("") }, f.svg);
        line.style.stroke = s.color;
      }
      for (const [d, v] of pts) {
        const size = d === sel ? 5.5 : dense ? 2.75 : 4.5;
        const cx = x(d.ms) + (dense ? 0 : s.nudge || 0);
        marker(f.svg, s.shape || "circle", cx, y(Math.max(lo, Math.min(hi, v))), size, s.color, "mark");
      }
    }

    const cross = el("line", { class: "crosshair", y1: f.y1, y2: f.y0, visibility: "hidden" }, f.svg);
    const tip = tooltip(box);
    const hit = el("rect", { class: "hit hit-pointer", x: f.x0, y: f.y1, width: f.x1 - f.x0, height: f.y0 - f.y1 }, f.svg);
    hit.addEventListener("pointermove", (e) => {
      const d = nearest(list, x, pointerX(f, e));
      cross.setAttribute("x1", x(d.ms));
      cross.setAttribute("x2", x(d.ms));
      cross.setAttribute("visibility", "visible");
      tip.show(x(d.ms), f.y1 + 40, d.long, o.tip(d));
    });
    hit.addEventListener("pointerleave", () => {
      cross.setAttribute("visibility", "hidden");
      tip.hide();
    });
    hit.addEventListener("click", (e) => select(nearest(list, x, pointerX(f, e)).date));
  }

  // ---------- controls ----------

  function syncControls() {
    const list = range();
    if (!list.includes(selected())) state.day = list[list.length - 1].date;
    document.querySelectorAll("#range-toggle button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.range === state.range)));
    document.querySelectorAll("#align-toggle button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.align === state.align)));
    const sel = document.getElementById("day-select");
    sel.replaceChildren();
    for (const d of list.slice().reverse()) {
      const opt = html("option", "", `${d.long}${d.ok ? "" : " · look again"}`, sel);
      opt.value = d.date;
    }
    sel.value = state.day;
    const i = list.indexOf(selected());
    document.getElementById("day-prev").disabled = i <= 0;
    document.getElementById("day-next").disabled = i >= list.length - 1;
  }

  function step(delta) {
    const list = range();
    const i = list.indexOf(selected()) + delta;
    if (i >= 0 && i < list.length) select(list[i].date);
  }

  document.querySelectorAll("#range-toggle button").forEach((b) =>
    b.addEventListener("click", () => {
      state.range = b.dataset.range;
      renderAll();
    }),
  );
  document.querySelectorAll("#align-toggle button").forEach((b) =>
    b.addEventListener("click", () => {
      state.align = b.dataset.align;
      syncControls();
      alphaChart();
      heatChart();
    }),
  );
  document.getElementById("day-select").addEventListener("change", (e) => select(e.target.value));
  document.getElementById("day-prev").addEventListener("click", () => step(-1));
  document.getElementById("day-next").addEventListener("click", () => step(1));

  // ---------- trust: one column per session, one row per check ----------

  function stripChart() {
    const box = document.getElementById("chart-strip");
    const list = range();
    const narrow = box.clientWidth < 560;
    const rowH = 22;
    const f = frame(box, 14 + CHECKS.length * rowH + 26, { t: 8, r: 58, b: 26, l: narrow ? 70 : 140 });
    const cw = (f.x1 - f.x0) / list.length;
    const gap = cw > 8 ? 2 : cw > 4 ? 1 : 0;
    const sel = selected();
    CHECKS.forEach((c, k) => {
      const y = f.y1 + k * rowH;
      el("text", { class: "row-label", x: f.x0 - 10, y: y + rowH / 2 + 2, "text-anchor": "end" }, f.svg).textContent = narrow ? c.short : c.label;
      list.forEach((d, i) => {
        const ok = d.checks[c.key].ok;
        const r = el("rect", { x: f.x0 + i * cw + gap / 2, y: y + 3, width: Math.max(1, cw - gap), height: rowH - 6, rx: cw > 8 ? 2 : 0 }, f.svg);
        r.style.fill = ok ? "var(--status-good)" : "var(--status-warn)";
        if (!ok && cw >= 12) el("text", { class: "cell-glyph", x: f.x0 + (i + 0.5) * cw, y: y + rowH / 2 + 3.5, "text-anchor": "middle" }, f.svg).textContent = "!";
      });
      const pass = list.filter((d) => d.checks[c.key].ok).length;
      el("text", { class: "row-value", x: f.x1 + 8, y: y + rowH / 2 + 4 }, f.svg).textContent = `${pass}/${list.length}`;
    });
    const si = list.indexOf(sel);
    if (si >= 0) el("rect", { class: "selected-box", x: f.x0 + si * cw - 1, y: f.y1, width: cw + 2, height: CHECKS.length * rowH }, f.svg);
    // Dates under the first, the selected and the last column, when they fit.
    const labels = [[si, sel], [0, list[0]], [list.length - 1, list[list.length - 1]]].filter((l) => l[0] >= 0);
    const placed = [];
    for (const [i, d] of labels) {
      const cx = f.x0 + (i + 0.5) * cw;
      if (placed.some((p) => Math.abs(p - cx) < 56)) continue;
      placed.push(cx);
      const anchor = d === sel ? "middle" : i === 0 ? "start" : "end";
      const t = el("text", { x: anchor === "start" ? f.x0 : anchor === "end" ? f.x1 : Math.max(f.x0 + 20, Math.min(f.x1 - 20, cx)), y: f.y0 + 16, "text-anchor": anchor }, f.svg);
      t.textContent = d.label;
      if (d === sel) t.classList.add("selected-label");
    }

    const tip = tooltip(box);
    const hit = el("rect", { class: "hit hit-pointer", x: f.x0, y: f.y1, width: f.x1 - f.x0, height: CHECKS.length * rowH }, f.svg);
    const at = (e) => list[Math.max(0, Math.min(list.length - 1, Math.floor((pointerX(f, e) - f.x0) / cw)))];
    hit.addEventListener("pointermove", (e) => {
      const d = at(e);
      tip.show(f.x0 + (list.indexOf(d) + 0.5) * cw, f.y1 + 30, d.long, CHECKS.map((c) => ({ value: d.checks[c.key].ok ? "✓ pass" : "! look again", label: `${c.short}: ${c.value(d.checks)}` })));
    });
    hit.addEventListener("pointerleave", tip.hide);
    hit.addEventListener("click", (e) => select(at(e).date));
  }

  function status(ok, value) {
    const cell = html("span", `status ${ok == null ? "status-none" : ok ? "status-ok" : "status-flag"}`);
    const icon = html("span", "status-icon", ok == null ? "–" : ok ? "✓" : "!", cell);
    icon.setAttribute("aria-hidden", "true");
    html("span", "", value, cell);
    html("span", "status-note", ok == null ? "no data" : ok ? "pass" : "look again", cell);
    return cell;
  }

  function statusTable() {
    const d = selected();
    document.getElementById("status-day").textContent = d.long;
    const body = document.querySelector("#status-table tbody");
    body.replaceChildren();
    for (const c of CHECKS) {
      const tr = html("tr", "", null, body);
      html("td", "", c.label, tr);
      html("td", "", null, tr).append(status(d.checks[c.key].ok, c.value(d.checks)));
      html("td", "status-note", c.rule(d.checks), tr);
    }
  }

  // ---------- alpha through the session ----------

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

  const shift = (d) => (state.align === "eyes" ? d.offset_s || 0 : 0);
  const shareAt = (d, t) => d.alpha.share[Math.floor((t + shift(d)) / STEP)] ?? null;
  const unit = () => (state.align === "eyes" ? "min on the timer" : "min since Record");

  function minuteAxis(f, x, narrow, label) {
    const unitW = textWidth(label, 11) + 12;
    for (const m of ticks(0, X_MAX / 60, narrow ? 5 : 8)) {
      if (x(m * 60) > f.x1 - unitW) continue;
      el("text", { x: x(m * 60), y: f.y0 + 18, "text-anchor": "middle" }, f.svg).textContent = `${m}`;
    }
    el("text", { x: f.x1, y: f.y0 + 18, "text-anchor": "end" }, f.svg).textContent = label;
  }

  // Faint lines get fainter as sessions add up, so 100 of them read as a cloud, not a tangle.
  const faint = (n) => (n > 60 ? 0.1 : n > 20 ? 0.16 : n > 5 ? 0.28 : 0.45);

  function contextLegend(id, list, sel, others) {
    legend(id, [
      { color: "var(--day-new)", label: sel.long },
      ...(list.length > 2 ? [{ color: "var(--muted-foreground)", dash: true, label: `median of ${list.length} sessions` }] : []),
      ...(others.length ? [{ color: "var(--muted-foreground)", faint: true, label: others.length === 1 ? "the other session" : `each of the other ${others.length}` }] : []),
    ]);
  }

  function alphaChart() {
    const box = document.getElementById("chart-alpha");
    const list = range();
    const sel = selected();
    const others = list.filter((d) => d !== sel);
    const narrow = box.clientWidth < 520;
    const f = frame(box, narrow ? 250 : 320, { t: 26, r: 10, b: 30, l: 40 });
    const x = scale(0, X_MAX, f.x0, f.x1);
    const y = scale(0, 0.8, f.y0, f.y1);

    for (const b of TIMER_BLOCKS) {
      const x0 = x(b.from), x1 = x(Math.min(b.to, X_MAX));
      if (b.fill) el("rect", { x: x0, y: f.y1, width: x1 - x0, height: f.y0 - f.y1 }, f.svg).style.fill = b.fill;
      if (textWidth(b.label) < x1 - x0 - 6) el("text", { class: "band-label", x: (x0 + x1) / 2, y: f.y1 - 9, "text-anchor": "middle" }, f.svg).textContent = b.label;
    }
    gridY(f, y, [0, 0.2, 0.4, 0.6, 0.8], (v) => pct(v));
    minuteAxis(f, x, narrow, unit());

    const path = (d) => {
      let p = "";
      let pen = false;
      d.alpha.share.forEach((v, i) => {
        const t = (i + 0.5) * STEP - shift(d);
        if (v == null || t < 0 || t > X_MAX) return (pen = false);
        p += `${pen ? "L" : "M"}${x(t).toFixed(1)},${y(Math.min(0.8, v)).toFixed(1)}`;
        pen = true;
      });
      return p;
    };
    const g = el("g", { opacity: faint(others.length) }, f.svg);
    for (const d of others) el("path", { class: "line line-context", d: path(d) }, g);

    // Median of every session in the range, on a common 15 s grid.
    const grid = Array.from({ length: Math.floor(X_MAX / STEP) }, (_, k) => (k + 0.5) * STEP);
    const med = grid.map((t) => median(list.map((d) => shareAt(d, t))));
    if (list.length > 2) {
      el("path", { class: "line line-median", d: grid.map((t, k) => (med[k] == null ? "" : `${k && med[k - 1] != null ? "L" : "M"}${x(t).toFixed(1)},${y(med[k]).toFixed(1)}`)).join("") }, f.svg);
    }
    el("path", { class: "line line-selected", d: path(sel) }, f.svg);
    contextLegend("alpha-legend", list, sel, others);

    const cross = el("line", { class: "crosshair", y1: f.y1, y2: f.y0, visibility: "hidden" }, f.svg);
    const dot = el("circle", { r: 4, class: "mark", visibility: "hidden" }, f.svg);
    dot.style.fill = "var(--day-new)";
    const tip = tooltip(box);
    const hit = el("rect", { class: "hit", x: f.x0, y: f.y1, width: f.x1 - f.x0, height: f.y0 - f.y1 }, f.svg);
    hit.addEventListener("pointermove", (e) => {
      const t = Math.max(0, Math.min(X_MAX - 1, x.invert(pointerX(f, e))));
      const k = Math.min(grid.length - 1, Math.floor(t / STEP));
      const px = x(grid[k]);
      cross.setAttribute("x1", px);
      cross.setAttribute("x2", px);
      cross.setAttribute("visibility", "visible");
      const v = shareAt(sel, grid[k]);
      if (v != null) {
        dot.setAttribute("cx", px);
        dot.setAttribute("cy", y(Math.min(0.8, v)));
      }
      dot.setAttribute("visibility", v == null ? "hidden" : "visible");
      const rows = [{ color: "var(--day-new)", value: pct(v), label: sel.label }];
      if (list.length > 2) rows.push({ color: "var(--muted-foreground)", dash: true, value: pct(med[k]), label: "median" });
      tip.show(px, f.y1 + 60, `${mmss(grid[k])} · ${blockAt(grid[k])}`, rows);
    });
    hit.addEventListener("pointerleave", () => {
      cross.setAttribute("visibility", "hidden");
      dot.setAttribute("visibility", "hidden");
      tip.hide();
    });
  }

  // Every session as one row, newest on top; colour is alpha share.
  function heatChart() {
    const box = document.getElementById("chart-heat");
    const list = range().slice().reverse();
    const narrow = box.clientWidth < 520;
    const rowH = list.length <= 20 ? 14 : Math.max(3, Math.min(14, Math.floor(480 / list.length)));
    const m = { t: 22, r: 10, b: 30, l: 56 };
    const f = frame(box, m.t + m.b + list.length * rowH, m);
    const x = scale(0, X_MAX, f.x0, f.x1);
    const binW = x(STEP) - x(0);
    const sel = selected();

    list.forEach((d, r) => {
      const y = f.y1 + r * rowH;
      d.alpha.share.forEach((v, i) => {
        const t = i * STEP - shift(d);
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

    // Row labels: every k-th date, and always the selected one.
    const every = Math.max(1, Math.ceil(13 / rowH));
    const si = list.indexOf(sel);
    list.forEach((d, r) => {
      const isSel = r === si;
      if (!isSel && (r % every || (si >= 0 && Math.abs(r - si) * rowH < 13))) return;
      const t = el("text", { x: f.x0 - 8, y: f.y1 + r * rowH + rowH / 2 + 3.5, "text-anchor": "end" }, f.svg);
      t.textContent = d.label;
      if (isSel) t.classList.add("selected-label");
    });
    if (si >= 0) el("rect", { class: "selected-box", x: f.x0 - 1, y: f.y1 + si * rowH - 1, width: f.x1 - f.x0 + 2, height: rowH + 2 }, f.svg);
    minuteAxis(f, x, narrow, unit());

    legend("heat-legend", [{ gradient: true, label: `alpha share, 0 to ${pct(HEAT_MAX)} or more` }]);

    const tip = tooltip(box);
    const hit = el("rect", { class: "hit hit-pointer", x: f.x0, y: f.y1, width: f.x1 - f.x0, height: f.y0 - f.y1 }, f.svg);
    const at = (e) => {
      const r = f.svg.getBoundingClientRect();
      const py = ((e.clientY - r.top) / r.height) * f.height;
      return list[Math.max(0, Math.min(list.length - 1, Math.floor((py - f.y1) / rowH)))];
    };
    hit.addEventListener("pointermove", (e) => {
      const d = at(e);
      const t = Math.max(0, Math.min(X_MAX - 1, x.invert(pointerX(f, e))));
      tip.show(pointerX(f, e), f.y1 + (list.indexOf(d) + 0.5) * rowH, d.long, [
        { value: pct(shareAt(d, t)), label: `alpha at ${mmss(t)}, ${blockAt(t)}` },
        { value: d.ok ? "✓ pass" : "! look again", label: "checks" },
      ]);
    });
    hit.addEventListener("pointerleave", tip.hide);
    hit.addEventListener("click", (e) => select(at(e).date));
  }

  // ---------- check 1 ----------

  const REACT = [
    { key: "pre", label: "start of the session", color: "var(--series-before)", shape: "circle", nudge: -3 },
    { key: "post", label: "end of the session", color: "var(--series-after)", shape: "diamond", nudge: 3 },
  ];

  function reactChart() {
    const target = document.getElementById("react-legend");
    target.replaceChildren();
    for (const s of REACT) {
      const item = html("span", "key-item", null, target);
      marker(el("svg", { width: 14, height: 14, viewBox: "0 0 14 14" }, item), s.shape, 7, 7, 4.5, s.color);
      item.append(s.label);
    }
    overDays("chart-react", {
      height: 240,
      domain: (list) => [0, Math.max(5, Math.ceil(Math.max(...list.flatMap((d) => [d.checks.reactivity.pre || 0, d.checks.reactivity.post || 0])) + 0.5))],
      fmt: (v) => `${v}×`,
      ref: T.reactivity_min,
      refLabel: "pass",
      series: REACT.map((s) => ({ ...s, get: (d) => d.checks.reactivity[s.key] })),
      tip: (d) => [
        ...REACT.map((s) => ({ color: s.color, value: times(d.checks.reactivity[s.key]), label: s.label })),
        { value: d.checks.reactivity.ok ? "✓ pass" : "! look again", label: `both ≥ ${T.reactivity_min}×` },
      ],
    });
  }

  // ---------- check 2 ----------

  function centreChart() {
    const med = all[0].checks.baseline.median_centre_hz;
    const band = T.centre_band_hz;
    overDays("chart-centre", {
      domain: (list) => {
        const v = list.map((d) => d.checks.baseline.alpha_centre_hz).filter((x) => x != null);
        return [Math.min(med - 2 * band, ...v) - 0.1, Math.max(med + 2 * band, ...v) + 0.1];
      },
      fmt: (v) => `${v.toFixed(1)} Hz`,
      band: [med - band, med + band],
      ref: med,
      refLabel: "median",
      series: [{ color: "var(--day-new)", get: (d) => d.checks.baseline.alpha_centre_hz }],
      tip: (d) => [
        { color: "var(--day-new)", value: `${d.checks.baseline.alpha_centre_hz ?? "–"} Hz`, label: "alpha centre" },
        { value: pct(d.checks.baseline.alpha_share), label: "alpha share" },
        { value: d.checks.baseline.ok ? "✓ pass" : "! look again", label: `within ${band} Hz of ${med} Hz` },
      ],
    });
  }

  function spectrumChart() {
    const box = document.getElementById("chart-spectrum");
    const list = range().filter((d) => d.spectrum);
    const sel = selected();
    const others = list.filter((d) => d !== sel);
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
    const g = el("g", { opacity: faint(others.length) }, f.svg);
    for (const d of others) el("path", { class: "line line-context", d: path(d.spectrum) }, g);
    const med = hz.map((_, i) => median(list.map((d) => d.spectrum[i])));
    if (list.length > 2) el("path", { class: "line line-median", d: path(med) }, f.svg);
    if (sel.spectrum) el("path", { class: "line line-selected", d: path(sel.spectrum) }, f.svg);
    contextLegend("spectrum-legend", list, sel, others);

    const cross = el("line", { class: "crosshair", y1: f.y1, y2: f.y0, visibility: "hidden" }, f.svg);
    const tip = tooltip(box);
    const hit = el("rect", { class: "hit", x: f.x0, y: f.y1, width: f.x1 - f.x0, height: f.y0 - f.y1 }, f.svg);
    hit.addEventListener("pointermove", (e) => {
      const i = Math.max(0, Math.min(hz.length - 1, Math.round((x.invert(pointerX(f, e)) - hz[0]) / bin)));
      cross.setAttribute("x1", x(hz[i]));
      cross.setAttribute("x2", x(hz[i]));
      cross.setAttribute("visibility", "visible");
      const rows = [{ color: "var(--day-new)", value: sel.spectrum ? `${sel.spectrum[i].toFixed(1)}%` : "–", label: sel.label }];
      if (list.length > 2) rows.push({ color: "var(--muted-foreground)", dash: true, value: `${med[i].toFixed(1)}%`, label: "median" });
      tip.show(x(hz[i]), f.y1 + 50, `${hz[i] - bin / 2}–${hz[i] + bin / 2} Hz`, rows);
    });
    hit.addEventListener("pointerleave", () => {
      cross.setAttribute("visibility", "hidden");
      tip.hide();
    });
  }

  // ---------- check 3 ----------

  function driftChart() {
    const tol = T.timing_s;
    overDays("chart-drift", {
      domain: (list) => {
        const v = Math.max(20, ...list.map((d) => Math.abs(d.checks.timing.drift_s ?? 0) + 4));
        const top = Math.ceil(v / 10) * 10;
        return [-top, top];
      },
      fmt: (v) => (v === 0 ? "0 s" : `${signed(v)} s`),
      band: [-tol, tol],
      ref: 0,
      refLabel: "cue",
      series: [{ color: "var(--day-new)", get: (d) => d.checks.timing.drift_s }],
      tip: (d) => {
        const t = d.checks.timing;
        return [
          { color: "var(--day-new)", value: `${signed(t.drift_s)} s`, label: `eyes closed ${t.closed_span_s} s of ${t.expected_span_s} s` },
          { value: Math.abs(t.drift_s ?? Infinity) <= tol ? "✓ pass" : "! look again", label: `within ± ${tol} s` },
        ];
      },
    });
  }

  function blinkChart() {
    overDays("chart-blinks", {
      height: 200,
      domain: (list) => [0, Math.max(10, Math.ceil(Math.max(...list.map((d) => d.checks.timing.blink_ratio || 0)) / 5) * 5)],
      fmt: (v) => `${v}×`,
      ref: T.blink_ratio_min,
      refLabel: "pass",
      series: [{ color: "var(--day-new)", get: (d) => d.checks.timing.blink_ratio }],
      tip: (d) => {
        const t = d.checks.timing;
        return [
          { color: "var(--day-new)", value: times(t.blink_ratio), label: "eyes open ÷ eyes closed" },
          { value: `${t.blinks_open_pre ?? "–"} · ${t.blinks_open_post ?? "–"}`, label: "per min, eyes open (start · end)" },
          { value: `${t.blinks_closed_pre ?? "–"} · ${t.blinks_closed_post ?? "–"}`, label: "per min, eyes closed (start · end)" },
        ];
      },
    });
  }

  // ---------- tables ----------

  function tables() {
    const days = document.querySelector("#days-table tbody");
    days.replaceChildren();
    for (const d of range().slice().reverse()) {
      const c = d.checks;
      const tr = html("tr", d === selected() ? "is-selected" : "", null, days);
      [d.long, `${times(c.reactivity.pre)} · ${times(c.reactivity.post)}`, `${c.baseline.alpha_centre_hz ?? "–"} Hz`, `${signed(c.timing.drift_s)} s`, times(c.timing.blink_ratio)].forEach((v) => html("td", "", v, tr));
    }
    const sel = selected();
    document.getElementById("block-table-title").textContent = `Blocks of ${sel.long}`;
    const blocks = document.querySelector("#block-table tbody");
    blocks.replaceChildren();
    for (const b of sel.blocks) {
      const tr = html("tr", "", null, blocks);
      [b.name, mmss(b.start), mmss(b.end), pct(b.alpha), b.alpha_centre_hz != null ? `${b.alpha_centre_hz} Hz` : "–", b.blinks_per_min ?? "–", pct(b.rejected)].forEach((v) => html("td", "", String(v), tr));
    }
  }

  // ---------- wiring ----------

  const charts = {
    "chart-strip": stripChart,
    "chart-alpha": alphaChart,
    "chart-heat": heatChart,
    "chart-react": reactChart,
    "chart-centre": centreChart,
    "chart-spectrum": spectrumChart,
    "chart-drift": driftChart,
    "chart-blinks": blinkChart,
  };

  function renderAll() {
    syncControls();
    statusTable();
    tables();
    for (const draw of Object.values(charts)) draw();
  }

  renderAll();
  for (const [id, draw] of Object.entries(charts)) {
    const node = document.getElementById(id);
    let width = node.clientWidth;
    new ResizeObserver(() => {
      const w = node.clientWidth;
      if (w && w !== width) {
        width = w;
        draw();
      }
    }).observe(node);
  }
})();
