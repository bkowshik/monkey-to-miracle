// Journey charts: reads the summary Jekyll inlines from _data/journey.json
// (written by scripts/journey.py) and draws every chart as plain SVG.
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
  document.getElementById("journey").hidden = false;

  const NS = "http://www.w3.org/2000/svg";
  const T = data.thresholds;
  const CUE = Object.fromEntries(data.cues.map((c) => [c.label, c.t]));
  const CLOSE = CUE["Close your eyes"];
  const PLAY = CUE["Start the meditation"];
  const END = CUE["End of meditation"];
  const OPEN = CUE["Open your eyes"];
  const X_MAX = 840;
  const STEP = days[0].alpha.step_s; // seconds per point of the alpha curve

  // Each day's colour steps from --day-old to --day-new by date, so the newest reads darkest.
  days.forEach((d, i) => {
    const pct = days.length === 1 ? 100 : Math.round((100 * i) / (days.length - 1));
    d.color = `color-mix(in oklch, var(--day-new) ${pct}%, var(--day-old))`;
    d.latest = i === days.length - 1;
    d.label = new Date(`${d.date}T00:00`).toLocaleDateString("en", { month: "short", day: "numeric" });
    d.long = new Date(`${d.date}T00:00`).toLocaleDateString("en", { weekday: "short", month: "short", day: "numeric" });
  });
  const latestFirst = days.slice().reverse();

  const state = { align: "eyes", focus: null };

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
    const f = (v) => r0 + ((v - d0) / (d1 - d0)) * (r1 - r0);
    f.invert = (p) => d0 + ((p - r0) / (r1 - r0)) * (d1 - d0);
    return f;
  }

  function niceStep(span, count) {
    const raw = span / count;
    const mag = 10 ** Math.floor(Math.log10(raw));
    const n = raw / mag;
    return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * mag;
  }

  function ticks(lo, hi, count) {
    const step = niceStep(hi - lo, count);
    const out = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(+v.toFixed(10));
    return out;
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
          const key = html("span", "tip-key", null, row);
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

  function minuteAxis(f, x, narrow, unit) {
    const unitW = textWidth(unit, 11) + 12;
    for (const m of ticks(0, X_MAX / 60, narrow ? 5 : 8)) {
      if (x(m * 60) > f.x1 - unitW) continue;
      el("text", { x: x(m * 60), y: f.y0 + 18, "text-anchor": "middle" }, f.svg).textContent = `${m}`;
    }
    el("text", { x: f.x1, y: f.y0 + 18, "text-anchor": "end" }, f.svg).textContent = unit;
  }

  function dayAxis(f, x, list) {
    const minGap = 52;
    const every = Math.max(1, Math.ceil(minGap / Math.max(1, (f.x1 - f.x0) / Math.max(1, list.length))));
    list.forEach((d, i) => {
      if ((list.length - 1 - i) % every) return;
      el("text", { x: x(i), y: f.y0 + 18, "text-anchor": "middle" }, f.svg).textContent = d.label;
    });
  }

  // ---------- legend: one chip per day, shared by every per-day chart ----------

  const legends = [];
  function dayLegend(target) {
    target.replaceChildren();
    const shown = days.slice(-14);
    if (days.length > shown.length) html("span", "", `+${days.length - shown.length} earlier`, target);
    for (const d of shown) {
      const b = html("button", "", null, target);
      b.type = "button";
      b.dataset.date = d.date;
      b.setAttribute("aria-pressed", "false");
      b.title = "Highlight this day";
      const key = html("span", "key-line", null, b);
      key.style.background = d.color;
      b.append(d.label);
      b.addEventListener("click", () => {
        state.focus = state.focus === d.date ? null : d.date;
        applyFocus();
      });
    }
    legends.push(target);
  }

  function applyFocus() {
    for (const lg of legends) {
      lg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.date === state.focus)));
    }
    document.querySelectorAll("#journey [data-day]").forEach((n) => {
      n.classList.toggle("faded", state.focus != null && n.dataset.day !== state.focus);
    });
  }

  // ---------- status table ----------

  function status(ok, value, note) {
    const cell = html("span", `status ${ok == null ? "status-none" : ok ? "status-ok" : "status-flag"}`);
    const icon = html("span", "status-icon", ok == null ? "–" : ok ? "✓" : "!", cell);
    icon.setAttribute("aria-hidden", "true");
    html("span", "", value, cell);
    html("span", "status-note", ok == null ? "no data" : ok ? "pass" : "look again", cell);
    if (note) cell.title = note;
    return cell;
  }

  function statusTable() {
    const body = document.querySelector("#status-table tbody");
    body.replaceChildren();
    for (const d of latestFirst) {
      const c = d.checks;
      const tr = html("tr", "", null, body);
      html("td", "", d.long, tr);
      const r = c.reactivity;
      html("td", "", null, tr).append(
        status(r.ok, `${times(r.pre)} · ${times(r.post)}`, `Eyes closed over eyes open: ${times(r.pre)} at the start, ${times(r.post)} at the end. Pass: both ≥ ${T.reactivity_min}×.`),
      );
      const b = c.baseline;
      const diff = b.alpha_centre_hz != null && b.median_centre_hz != null ? +(b.alpha_centre_hz - b.median_centre_hz).toFixed(2) : null;
      html("td", "", null, tr).append(
        status(b.ok, `${b.alpha_centre_hz ?? "–"} Hz`, `Alpha centre ${b.alpha_centre_hz} Hz, ${signed(diff)} Hz from the median. Pass: within ${T.centre_band_hz} Hz.`),
      );
      const t = c.timing;
      html("td", "", null, tr).append(
        status(t.ok, `${signed(t.drift_s)} s · blinks ${times(t.blink_ratio)}`, `Eyes closed for ${t.closed_span_s} s against ${t.expected_span_s} s. Blinks eyes open over eyes closed: ${t.blink_ratio}×. Pass: within ${T.timing_s} s and ≥ ${T.blink_ratio_min}×.`),
      );
    }
  }

  function blockTable() {
    const body = document.querySelector("#block-table tbody");
    body.replaceChildren();
    for (const d of latestFirst) {
      for (const b of d.blocks) {
        const tr = html("tr", "", null, body);
        [d.label, b.name, mmss(b.start), mmss(b.end), pct(b.alpha), b.alpha_centre_hz != null ? `${b.alpha_centre_hz} Hz` : "–", b.blinks_per_min ?? "–", pct(b.rejected)].forEach((v) => html("td", "", String(v), tr));
      }
    }
  }

  // ---------- chart: alpha through the session ----------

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

  function shift(d) {
    return state.align === "eyes" ? d.offset_s || 0 : 0;
  }

  function alphaChart() {
    const box = document.getElementById("chart-alpha");
    const narrow = box.clientWidth < 520;
    const f = frame(box, narrow ? 250 : 320, { t: 26, r: 10, b: 30, l: 40 });
    const x = scale(0, X_MAX, f.x0, f.x1);
    const peak = Math.max(...days.flatMap((d) => d.alpha.share.filter((v) => v != null)));
    const yMax = Math.max(0.6, Math.ceil(peak * 10) / 10);
    const y = scale(0, yMax, f.y0, f.y1);

    for (const b of TIMER_BLOCKS) {
      const x0 = x(b.from), x1 = x(Math.min(b.to, X_MAX));
      if (b.fill) el("rect", { x: x0, y: f.y1, width: x1 - x0, height: f.y0 - f.y1, fill: b.fill }, f.svg).style.fill = b.fill;
      if (textWidth(b.label) < x1 - x0 - 6) {
        el("text", { class: "band-label", x: (x0 + x1) / 2, y: f.y1 - 9, "text-anchor": "middle" }, f.svg).textContent = b.label;
      }
    }
    gridY(f, y, ticks(0, yMax, 4), (v) => pct(v));
    minuteAxis(f, x, narrow, state.align === "eyes" ? "min on the timer" : "min since Record");

    for (const d of days) {
      const s = shift(d);
      let path = "";
      let pen = false;
      d.alpha.share.forEach((v, i) => {
        const t = (i + 0.5) * d.alpha.step_s - s; // bin centre
        if (v == null || t < 0 || t > X_MAX) {
          pen = false;
          return;
        }
        path += `${pen ? "L" : "M"}${x(t).toFixed(1)},${y(v).toFixed(1)}`;
        pen = true;
      });
      const line = el("path", { class: `line${d.latest ? " latest" : ""}`, d: path, "data-day": d.date }, f.svg);
      line.style.stroke = d.color;
    }

    const cross = el("line", { class: "crosshair", y1: f.y1, y2: f.y0, visibility: "hidden" }, f.svg);
    const dots = days.map((d) => {
      const c = el("circle", { r: 4, class: "mark", visibility: "hidden", "data-day": d.date }, f.svg);
      c.style.fill = d.color;
      return c;
    });
    const tip = tooltip(box);
    const hit = el("rect", { class: "hit", x: f.x0, y: f.y1, width: f.x1 - f.x0, height: f.y0 - f.y1, tabindex: 0, "aria-label": "Alpha readout; use the arrow keys" }, f.svg);
    let cursor = CLOSE + 30;

    function readout(t) {
      t = Math.max(0, Math.min(X_MAX, t));
      cursor = t;
      const px = x(t);
      cross.setAttribute("x1", px);
      cross.setAttribute("x2", px);
      cross.setAttribute("visibility", "visible");
      const rows = [];
      latestFirst.forEach((d) => {
        const i = Math.floor((t + shift(d)) / d.alpha.step_s);
        const v = d.alpha.share[i];
        const dot = dots[days.indexOf(d)];
        if (v == null) {
          dot.setAttribute("visibility", "hidden");
          return;
        }
        dot.setAttribute("cx", x((i + 0.5) * d.alpha.step_s - shift(d)));
        dot.setAttribute("cy", y(v));
        dot.setAttribute("visibility", "visible");
        rows.push({ color: d.color, value: pct(v), label: d.label });
      });
      tip.show(px, f.y1 + 60, `${mmss(t)} · ${blockAt(t)}`, rows.slice(0, 10));
    }
    function clear() {
      cross.setAttribute("visibility", "hidden");
      dots.forEach((d) => d.setAttribute("visibility", "hidden"));
      tip.hide();
    }
    hit.addEventListener("pointermove", (e) => {
      const r = f.svg.getBoundingClientRect();
      readout(x.invert(((e.clientX - r.left) / r.width) * f.width));
    });
    hit.addEventListener("pointerleave", clear);
    hit.addEventListener("focus", () => readout(cursor));
    hit.addEventListener("blur", clear);
    hit.addEventListener("keydown", (e) => {
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        readout(cursor + (e.key === "ArrowRight" ? 1 : -1) * STEP * (e.shiftKey ? 4 : 1));
      }
    });
    applyFocus();
  }

  // ---------- chart: check 1, alpha reactivity per day ----------

  const REACT = [
    { key: "pre", label: "start of the session", color: "var(--series-before)", shape: "circle" },
    { key: "post", label: "end of the session", color: "var(--series-after)", shape: "diamond" },
  ];

  function marker(parent, shape, cx, cy, size, color, cls) {
    const m =
      shape === "circle"
        ? el("circle", { cx, cy, r: size, class: cls }, parent)
        : el("path", { d: `M${cx},${cy - size * 1.25}L${cx + size * 1.25},${cy}L${cx},${cy + size * 1.25}L${cx - size * 1.25},${cy}Z`, class: cls }, parent);
    m.style.fill = color;
    return m;
  }

  function reactLegend() {
    const target = document.getElementById("react-legend");
    target.replaceChildren();
    for (const s of REACT) {
      const item = html("span", "key-item", null, target);
      const icon = el("svg", { width: 14, height: 14, viewBox: "0 0 14 14" }, item);
      marker(icon, s.shape, 7, 7, 4.5, s.color);
      item.append(s.label);
    }
  }

  function reactChart() {
    const box = document.getElementById("chart-react");
    const f = frame(box, 240, { t: 14, r: 52, b: 30, l: 40 });
    const vals = days.flatMap((d) => [d.checks.reactivity.pre, d.checks.reactivity.post]).filter((v) => v != null);
    const yMax = Math.max(5, Math.ceil(Math.max(...vals) + 0.5));
    const y = scale(0, yMax, f.y0, f.y1);
    const pad = Math.min(60, (f.x1 - f.x0) / (days.length * 2));
    const x = days.length === 1 ? () => (f.x0 + f.x1) / 2 : scale(0, days.length - 1, f.x0 + pad, f.x1 - pad);

    gridY(f, y, ticks(0, yMax, 4), (v) => `${v}×`);
    const ty = y(T.reactivity_min);
    el("line", { class: "threshold", x1: f.x0, x2: f.x1, y1: ty, y2: ty }, f.svg);
    el("text", { x: f.x1 + 6, y: ty + 3.5 }, f.svg).textContent = "pass";
    dayAxis(f, x, days);

    const tip = tooltip(box);
    for (const s of REACT) {
      const pts = days.map((d, i) => [x(i), d.checks.reactivity[s.key]]).filter((p) => p[1] != null);
      if (pts.length > 1) {
        const line = el("path", { class: "line", d: pts.map((p, i) => `${i ? "L" : "M"}${p[0]},${y(p[1])}`).join("") }, f.svg);
        line.style.stroke = s.color;
        line.style.strokeWidth = "1.5";
      }
    }
    days.forEach((d, i) => {
      for (const s of REACT) {
        const v = d.checks.reactivity[s.key];
        if (v == null) continue;
        const cx = x(i) + (s.key === "pre" ? -3 : 3);
        marker(f.svg, s.shape, cx, y(v), 5, s.color, "mark");
        const hit = el("circle", { class: "hit", cx, cy: y(v), r: 12, tabindex: 0, "aria-label": `${d.label}, ${s.label}: ${times(v)}` }, f.svg);
        const show = () =>
          tip.show(cx, y(v), d.long, [
            { color: s.color, value: times(v), label: s.label },
            { value: v >= T.reactivity_min ? "pass" : "below", label: `${T.reactivity_min}× line` },
          ]);
        hit.addEventListener("pointerenter", show);
        hit.addEventListener("focus", show);
        hit.addEventListener("pointerleave", tip.hide);
        hit.addEventListener("blur", tip.hide);
      }
    });
  }

  // ---------- chart: check 2, eyes-closed spectrum per day ----------

  function spectrumChart() {
    const box = document.getElementById("chart-spectrum");
    const f = frame(box, 260, { t: 14, r: 10, b: 30, l: 44 });
    const hz = data.spectrum_hz;
    const withSpec = days.filter((d) => d.spectrum);
    const yMax = Math.ceil(Math.max(...withSpec.flatMap((d) => d.spectrum)) * 2) / 2 || 1;
    const x = scale(hz[0], hz[hz.length - 1], f.x0, f.x1);
    const y = scale(0, yMax, f.y0, f.y1);

    el("rect", { x: x(8), y: f.y1, width: x(12) - x(8), height: f.y0 - f.y1 }, f.svg).style.fill = "var(--band-meditation)";
    el("text", { class: "band-label", x: (x(8) + x(12)) / 2, y: f.y1 + 12, "text-anchor": "middle" }, f.svg).textContent = "alpha";
    gridY(f, y, ticks(0, yMax, 4), (v) => `${v}%`);
    for (const v of [1, 5, 10, 15, 20, 25, 30]) {
      el("text", { x: x(v), y: f.y0 + 18, "text-anchor": "middle" }, f.svg).textContent = v === 30 ? "30 Hz" : `${v}`;
    }

    for (const d of withSpec) {
      const line = el("path", { class: `line${d.latest ? " latest" : ""}`, "data-day": d.date, d: d.spectrum.map((v, i) => `${i ? "L" : "M"}${x(hz[i]).toFixed(1)},${y(v).toFixed(1)}`).join("") }, f.svg);
      line.style.stroke = d.color;
    }

    const cross = el("line", { class: "crosshair", y1: f.y1, y2: f.y0, visibility: "hidden" }, f.svg);
    const tip = tooltip(box);
    const hit = el("rect", { class: "hit", x: f.x0, y: f.y1, width: f.x1 - f.x0, height: f.y0 - f.y1 }, f.svg);
    hit.addEventListener("pointermove", (e) => {
      const r = f.svg.getBoundingClientRect();
      const fx = x.invert(((e.clientX - r.left) / r.width) * f.width);
      const bin = hz[1] - hz[0];
      const i = Math.max(0, Math.min(hz.length - 1, Math.round((fx - hz[0]) / bin)));
      const px = x(hz[i]);
      cross.setAttribute("x1", px);
      cross.setAttribute("x2", px);
      cross.setAttribute("visibility", "visible");
      const rows = latestFirst.filter((d) => d.spectrum).slice(0, 10).map((d) => ({ color: d.color, value: `${d.spectrum[i].toFixed(1)}%`, label: d.label }));
      tip.show(px, f.y1 + 50, `${hz[i] - bin / 2}–${hz[i] + bin / 2} Hz`, rows);
    });
    hit.addEventListener("pointerleave", () => {
      cross.setAttribute("visibility", "hidden");
      tip.hide();
    });
    applyFocus();
  }

  // ---------- chart: check 2, alpha centre per day ----------

  function centreChart() {
    const box = document.getElementById("chart-centre");
    const f = frame(box, 220, { t: 14, r: 16, b: 30, l: 52 });
    const pts = days.map((d, i) => ({ d, i, v: d.checks.baseline.alpha_centre_hz })).filter((p) => p.v != null);
    const median = days[0].checks.baseline.median_centre_hz;
    const band = T.centre_band_hz;
    const lo = Math.min(median - band * 2, ...pts.map((p) => p.v)) - 0.1;
    const hi = Math.max(median + band * 2, ...pts.map((p) => p.v)) + 0.1;
    const y = scale(lo, hi, f.y0, f.y1);
    const pad = Math.min(60, (f.x1 - f.x0) / (days.length * 2));
    const x = days.length === 1 ? () => (f.x0 + f.x1) / 2 : scale(0, days.length - 1, f.x0 + pad, f.x1 - pad);

    el("rect", { x: f.x0, y: y(median + band), width: f.x1 - f.x0, height: y(median - band) - y(median + band) }, f.svg).style.fill = "var(--band-open)";
    gridY(f, y, ticks(lo, hi, 4), (v) => `${v.toFixed(1)} Hz`);
    el("line", { class: "threshold", x1: f.x0, x2: f.x1, y1: y(median), y2: y(median) }, f.svg);
    el("text", { x: f.x1, y: y(median + band) - 6, "text-anchor": "end" }, f.svg).textContent = `median ${median} Hz ± ${band}`;
    dayAxis(f, x, days);

    if (pts.length > 1) {
      el("path", { class: "line", d: pts.map((p, k) => `${k ? "L" : "M"}${x(p.i)},${y(p.v)}`).join("") }, f.svg).style.stroke = "var(--axis)";
    }
    const tip = tooltip(box);
    for (const p of pts) {
      const dot = el("circle", { cx: x(p.i), cy: y(p.v), r: 5.5, class: "mark", "data-day": p.d.date }, f.svg);
      dot.style.fill = p.d.color;
      const hit = el("circle", { class: "hit", cx: x(p.i), cy: y(p.v), r: 12, tabindex: 0, "aria-label": `${p.d.label}: ${p.v} Hz` }, f.svg);
      const b = p.d.checks.baseline;
      const show = () =>
        tip.show(x(p.i), y(p.v), p.d.long, [
          { color: p.d.color, value: `${p.v} Hz`, label: "alpha centre" },
          { value: pct(b.alpha_share), label: "alpha share" },
          { value: b.ok ? "pass" : "outside", label: `± ${band} Hz band` },
        ]);
      hit.addEventListener("pointerenter", show);
      hit.addEventListener("focus", show);
      hit.addEventListener("pointerleave", tip.hide);
      hit.addEventListener("blur", tip.hide);
    }
    applyFocus();
  }

  // ---------- chart: check 3, eyes-closed span against the timer ----------

  function timingChart() {
    const box = document.getElementById("chart-timing");
    const narrow = box.clientWidth < 560;
    const rowH = 30;
    const rows = latestFirst.slice(0, 30);
    const panelW = narrow ? 120 : 200; // drift panel on the right
    const gutter = narrow ? 18 : 32;
    const m = { t: 44, r: panelW + gutter, b: 26, l: 52 };
    const f = frame(box, m.t + m.b + rows.length * rowH, m);
    const x = scale(0, X_MAX, f.x0, f.x1);
    const tol = T.timing_s;

    // Left: the session, with the timer's cues.
    const cueLines = [
      { t: CLOSE, label: "Close your eyes", short: "Close", anchor: "start", row: 0 },
      { t: PLAY, label: "Start the meditation", short: "Start", anchor: "middle", row: 1 },
      { t: END, label: "End of meditation", short: "End", anchor: "middle", row: 1 },
      { t: OPEN, label: "Open your eyes", short: "Open", anchor: "end", row: 0 },
    ];
    for (const c of cueLines) {
      el("line", { class: c.t === OPEN ? "threshold" : "grid", x1: x(c.t), x2: x(c.t), y1: f.y1 - (c.row ? 4 : 18), y2: f.y0 }, f.svg);
      const dx = c.anchor === "start" ? -2 : c.anchor === "end" ? 2 : 0;
      el("text", { x: x(c.t) + dx, y: f.y1 - (c.row ? 8 : 22), "text-anchor": c.anchor }, f.svg).textContent = narrow ? c.short : c.label;
    }
    minuteAxis(f, x, narrow, narrow ? "min" : "min on the timer");

    // Right: drift of the final eyes opening from the cue, in seconds.
    const drifts = rows.map((d) => d.checks.timing.drift_s).filter((v) => v != null);
    const span = Math.max(20, Math.ceil((Math.max(...drifts.map(Math.abs), 0) + 4) / 10) * 10);
    const px0 = f.x1 + gutter, px1 = f.width - 4;
    const dx = scale(-span, span, px0, px1);
    el("rect", { x: dx(-tol), y: f.y1, width: dx(tol) - dx(-tol), height: f.y0 - f.y1 }, f.svg).style.fill = "var(--band-open)";
    el("line", { class: "threshold", x1: dx(0), x2: dx(0), y1: f.y1 - 18, y2: f.y0 }, f.svg);
    el("text", { x: dx(0), y: f.y1 - 22, "text-anchor": "middle" }, f.svg).textContent = narrow ? "drift" : "drift from the cue";
    el("line", { class: "axis", x1: px0, x2: px1, y1: f.y0, y2: f.y0 }, f.svg);
    for (const v of [-span, 0, span]) {
      el("text", { x: dx(v), y: f.y0 + 18, "text-anchor": v < 0 ? "start" : v > 0 ? "end" : "middle" }, f.svg).textContent = v === 0 ? "0" : `${signed(v)} s`;
    }

    const tip = tooltip(box);
    rows.forEach((d, k) => {
      const cy = f.y1 + k * rowH + rowH / 2;
      const e = d.edges;
      const s = d.offset_s || 0;
      const t = d.checks.timing;
      el("text", { class: "row-label", x: f.x0 - 10, y: cy + 4, "text-anchor": "end" }, f.svg).textContent = d.label;
      el("line", { class: "grid", x1: px0, x2: px1, y1: cy, y2: cy }, f.svg);
      const g = el("g", { "data-day": d.date }, f.svg);
      for (const [a, z] of [[e.close, e.play_open], [e.reclose, e.final_open]]) {
        if (a == null || z == null) continue;
        el("rect", { x: x(a - s), y: cy - 6, width: Math.max(1, x(z - s) - x(a - s)), height: 12, rx: 3 }, g).style.fill = d.color;
      }
      if (t.drift_s != null) {
        const v = Math.max(-span, Math.min(span, t.drift_s));
        el("circle", { cx: dx(v), cy, r: 5.5, class: "mark" }, g).style.fill = d.color;
        const right = v <= 0;
        el("text", { class: "row-value", x: dx(v) + (right ? 10 : -10), y: cy + 4, "text-anchor": right ? "start" : "end" }, f.svg).textContent = `${signed(t.drift_s)} s`;
      }
      const hit = el("rect", { class: "hit", x: 0, y: cy - rowH / 2, width: f.width, height: rowH, tabindex: 0, "aria-label": `${d.label}: eyes closed ${t.closed_span_s} s, ${signed(t.drift_s)} s against the timer` }, f.svg);
      const show = () =>
        tip.show(f.x0 + (f.x1 - f.x0) * 0.45, cy, d.long, [
          { color: d.color, value: `${t.closed_span_s} s`, label: `eyes closed (timer: ${t.expected_span_s} s)` },
          { value: `${signed(t.drift_s)} s`, label: t.drift_s != null && Math.abs(t.drift_s) <= tol ? `within ± ${tol} s` : `outside ± ${tol} s` },
          { value: `${t.blinks_open_pre ?? "–"} · ${t.blinks_open_post ?? "–"}`, label: "blinks / min, eyes open (start · end)" },
          { value: `${t.blinks_closed_pre ?? "–"} · ${t.blinks_closed_post ?? "–"}`, label: "blinks / min, eyes closed (start · end)" },
          { value: times(t.blink_ratio), label: `blinks, open over closed (pass ≥ ${T.blink_ratio_min}×)` },
        ]);
      hit.addEventListener("pointerenter", show);
      hit.addEventListener("focus", show);
      hit.addEventListener("pointerleave", tip.hide);
      hit.addEventListener("blur", tip.hide);
    });
    applyFocus();
  }

  // ---------- wiring ----------

  document.querySelectorAll(".viz-toggle button").forEach((b) => {
    b.addEventListener("click", () => {
      state.align = b.dataset.align;
      document.querySelectorAll(".viz-toggle button").forEach((o) => o.setAttribute("aria-pressed", String(o === b)));
      alphaChart();
    });
  });

  statusTable();
  blockTable();
  dayLegend(document.getElementById("day-legend"));
  const specLegend = html("div", "viz-legend");
  document.getElementById("chart-spectrum").before(specLegend);
  dayLegend(specLegend);
  reactLegend();

  const charts = [
    ["chart-alpha", alphaChart],
    ["chart-react", reactChart],
    ["chart-spectrum", spectrumChart],
    ["chart-centre", centreChart],
    ["chart-timing", timingChart],
  ];
  for (const [id, draw] of charts) {
    const node = document.getElementById(id);
    let last = 0;
    new ResizeObserver(() => {
      const w = Math.round(node.clientWidth);
      if (w && w !== last) {
        last = w;
        draw();
      }
    }).observe(node);
  }
})();
