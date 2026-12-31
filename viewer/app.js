import { budgetView } from './budgets.js';
import { selectionMax, selectionBytes } from '../src/usage-snapshot.js';
import { similarity, sumUsage } from '../src/metrics.js';
import { reviewNote } from '../src/summary.js';
import { demoProfile } from '../src/demo.js';

const $ = (id) => document.getElementById(id);
const fmt = (n) => n.toLocaleString('en-US');
const pct = (n, d) => (d ? ((100 * n) / d).toFixed(1) + '%' : '—');
const colors = { fresh: '#65eac0', read: '#438b99', write: '#f6c268', out: '#b99aff' };
const short = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1000 ? (n / 1000).toFixed(1) + 'k' : n);
const series = Object.keys(colors);

function canvasSize(canvas) {
  const { width, height } = canvas.getBoundingClientRect();
  const scale = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  return { ctx, width, height };
}

function drawMatrix(ctx, matrix, x, y, size, selected, previous) {
  const n = matrix.steps.length;
  if (!n) return;
  const cell = size / n;
  const gap = Math.min(cell * 0.13, 1.5);
  ctx.fillStyle = '#10161d';
  ctx.fillRect(x, y, size, size);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const v = Math.pow(similarity(matrix, i, j), 0.83);
      ctx.fillStyle =
        i === j
          ? '#405158'
          : 'rgb(' +
            Math.round(24 + 79 * v) +
            ',' +
            Math.round(36 + 206 * v) +
            ',' +
            Math.round(44 + 143 * v) +
            ')';
      ctx.fillRect(x + j * cell + gap / 2, y + i * cell + gap / 2, cell - gap, cell - gap);
    }
  }
  if (selected == null) return;
  ctx.fillStyle = '#ffac7b38';
  ctx.fillRect(x, y + selected * cell, size, cell);
  if (previous == null) return;
  ctx.fillRect(x + previous * cell, y, cell, size);
  ctx.fillStyle = '#ffac7b';
  ctx.fillRect(x + previous * cell, y + selected * cell, cell, cell);
  ctx.strokeStyle = 'white';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(x + previous * cell - 1, y + selected * cell - 1, cell + 2, cell + 2);
}

function drawGraph(profile, selected, mode, t) {
  const { events, totals } = profile;
  const { ctx: c, width: w, height: h } = canvasSize($('graph'));
  if (!events.length || !totals.total) return [];
  c.font = '11px ui-monospace, monospace';
  const boxes = [];
  if (mode === 'flame') {
    const gap = 4,
      unit = (h - 38 - 2 * gap) / 3;
    function box(x, row, width, label, fill, foreground = '#0a1717') {
      if (width <= 0) return;
      const y = 6 + row * (unit + gap);
      c.fillStyle = fill;
      c.fillRect(x, y, Math.max(0.25, width - 1), unit);
      if (c.measureText(label).width + 12 <= width) {
        c.fillStyle = foreground;
        c.fillText(label, x + 6, y + unit / 2 + 4);
      }
    }
    box(0, 0, w, t('allObservations') + ' · ' + fmt(totals.total), '#33424d', '#f5ffff');
    let x = 0;
    events.forEach((e, i) => {
      const total = series.reduce((s, k) => s + e[k], 0);
      const width = (total / totals.total) * w;
      const active = i === selected;
      box(x, 1, width, '#' + (i + 1), active ? '#ffac7b' : '#51636f', active ? '#112126' : '#fff');
      let part = x;
      for (const key of series) {
        const span = (e[key] / totals.total) * w;
        box(part, 2, span, fmt(e[key]), colors[key]);
        part += span;
      }
      boxes.push({ start: x, end: x + width, index: i });
      if (active) {
        c.strokeStyle = '#ffac7b';
        c.strokeRect(x, 6 + unit + gap, Math.max(width - 1, 1), unit * 2 + gap);
      }
      x += width;
    });
    c.fillStyle = '#a8b7c3';
    c.fillText(t('hierarchy'), 1, h - 7);
    return boxes;
  }
  const left = 48,
    width = w - left,
    top = 14,
    bottom = h - 25;
  const limit = Math.max(2, Math.floor(width / 4));
  const stride = Math.ceil(events.length / limit),
    points = [];
  for (let i = 0; i < events.length; i += stride) {
    let best = i;
    for (let k = i + 1; k < Math.min(i + stride, events.length); k++) {
      const size = (e) => e.fresh + e.read + e.write + e.out;
      if (size(events[k]) > size(events[best])) best = k;
    }
    points.push({ i, best, size: sumUsage([events[best]]) });
  }
  const maximum = Math.max(...points.map((p) => p.size.total), 1);
  const scale = (bottom - top) / maximum,
    unit = width / points.length;
  for (let i = 0; i <= 3; i++) {
    const y = bottom - ((bottom - top) * i) / 3;
    c.fillStyle = '#27333c';
    c.fillRect(left, y, width, 1);
    c.fillStyle = '#a0aebc';
    c.fillText(String(short(Math.round((maximum * i) / 3))), 0, y + 3);
  }
  const periods = profile.scan.findings.map((r) => [r.firstLine, r.lastLine]);
  points.forEach(({ i, best, size }, k) => {
    const x = left + unit * k;
    const active = selected >= i && selected < i + stride;
    const inPeriod = periods.some(([a, b]) => events[best].line >= a && events[best].line <= b);
    if (inPeriod) {
      c.fillStyle = '#ffac7b16';
      c.fillRect(x, top - 7, unit, bottom - top + 7);
      c.fillStyle = '#ffac7ba6';
      c.fillRect(x, top - 8, unit, 2);
    }
    if (active) {
      c.fillStyle = '#ffffff1e';
      c.fillRect(x, top - 4, unit, bottom - top + 4);
    }
    let y = bottom;
    const bar = Math.min(64, unit * 0.78),
      bx = x + (unit - bar) / 2;
    for (const key of ['read', 'write', 'fresh', 'out']) {
      const height = size[key] * scale;
      c.fillStyle = colors[key];
      c.fillRect(bx, y - height, bar, height);
      y -= height;
    }
    if (active) {
      c.strokeStyle = '#fff';
      c.lineWidth = 1.1;
      c.strokeRect(bx - 1, y - 1, bar + 2, bottom - y + 2);
    }
    boxes.push({ start: x, end: x + unit, index: best });
  });
  for (const marker of profile.marks) {
    if (marker.kind !== 'compact' && marker.kind !== 'reset') continue;
    let pos = 0,
      hi = events.length;
    while (pos < hi) {
      const mid = (pos + hi) >> 1;
      if (events[mid].line < marker.line) pos = mid + 1;
      else hi = mid;
    }
    if (pos === events.length) continue;
    c.fillStyle = '#f6c268';
    c.fillRect(left + Math.floor(pos / stride) * unit, top - 4, 2, bottom - top + 4);
  }
  c.fillStyle = '#a8b7c3';
  c.fillText('#1', left, h - 5);
  c.textAlign = 'right';
  c.fillText('#' + events.length, w, h - 5);
  if (stride > 1) {
    c.textAlign = 'center';
    c.fillText(t('peakPer', { size: stride }), left + width / 2, h - 5);
  }
  return boxes;
}

function saveCard(p) {
  const el = document.createElement('canvas');
  el.width = 1440;
  el.height = 840;
  const c = el.getContext('2d');
  c.fillStyle = '#0c1014';
  c.fillRect(0, 0, 1440, 840);
  const write = (s, x, y, px, color = '#f2faf8', weight = 600) => {
    c.font = weight + ' ' + px + 'px system-ui,sans-serif';
    c.fillStyle = color;
    c.fillText(s, x, y, 555);
  };
  const { matrix: m, totals: u } = p;
  if (m.steps.length && m.lines) drawMatrix(c, m, 56, 60, 720);
  else {
    c.fillStyle = '#141d24';
    c.fillRect(56, 60, 720, 720);
    let x = 128;
    for (const k of series) {
      const width = (575 * u[k]) / (u.total || 1);
      c.fillStyle = colors[k];
      c.fillRect(x, 352, width, 104);
      x += width;
    }
    write('TOKEN MIX', 128, 314, 25);
    write('Fresh   /   Read   /   Write   /   Output', 128, 515, 25, '#a9bac4');
  }
  write('WhereDidMyTokensGo?', 835, 132, 42);
  write(p.demo ? 'SYNTHETIC DEMO' : 'LOCAL SESSION', 836, 193, 24, '#ffac7b');
  write(p.events.length ? fmt(u.total) : 'Unknown', 830, 337, 92, '#65eac0');
  write(p.sources ? 'observed tokens · mixed sources' : 'observed tokens', 836, 392, 35);
  write(m.lines ? pct(m.repeated, m.lines) + ' repeated long lines' : 'No comparable text', 836, 525, 31);
  write(m.steps.length + ' of ' + p.scan.count + ' results in view', 836, 578, 29, '#bdc9d2', 450);
  write('Overlap measures repeated text.', 836, 710, 24, '#9fabb9', 420);
  write('Token waste and charges are unknown.', 836, 749, 24, '#9fabb9', 420);
  el.toBlob((blob) => {
    if (!blob) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'wdmtg.png';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  });
}

export function importError(error) {
  const message = error?.message ?? '';
  if (['noTimedUsage', 'fileCount', 'tooManyCharges'].includes(message)) return message;
  if (message === 'large') return 'largeFile';
  if (message.includes('Zstandard')) return 'badZstd';
  if (message.startsWith('Mixed sessions')) return 'mixedFile';
  if (message.includes('16 Mi')) return 'longRow';
  if (message.includes('20,000')) return 'manyRecords';
  return 'invalidFile';
}

export function startViewer(initial, locales) {
  let local = initial.demo ? null : initial,
    p = initial,
    mode = 'timeline';
  let step = 0,
    other = null,
    index = 0,
    boxes = [],
    activeLoop = 0;
  const language = $('language');
  for (const [code, strings] of Object.entries(locales)) {
    const option = new Option(strings.languageName, code, code === 'en');
    option.lang = code;
    language.add(option);
  }
  language.value = 'en';
  const t = (key, values = {}) => {
    const message = locales[language.value][key] ?? locales.en[key];
    return message.replace(/\{(\w+)\}/g, (_, name) => values[name]);
  };
  const set = (id, value) => {
    $(id).textContent = value;
  };
  const pressed = (id, isOn) => $(id).setAttribute('aria-pressed', String(isOn));
  const label = (i) => '#' + (p.matrix.offset + i + 1);
  const node = (tag, txt) => {
    const e = document.createElement(tag);
    e.textContent = txt;
    return e;
  };
  const cache = (a) => pct(a.read, a.read + a.write + a.fresh);

  const budget = budgetView({ $, t, fmt, node, set, pressed });
  let showingBudget = false;
  function redraw() {
    if (showingBudget) return;
    boxes = drawGraph(p, index, mode, t);
    const { ctx, width } = canvasSize($('grid'));
    drawMatrix(ctx, p.matrix, 0, 0, width, step, other);
  }

  function inspect() {
    const event = p.events[index],
      m = p.matrix,
      result = m.steps[step];
    $('prev').disabled = !event || index === 0;
    $('next').disabled = !event || index === p.events.length - 1;
    $('breakdown').replaceChildren();
    set('observation', event ? t('observation', { number: index + 1 }) : t('unknown'));
    set('line', event ? 'JSONL L' + event.line : '');
    const kinds = {
      delta: t('delta'),
      last: t('last'),
      response: t('response'),
      message: t('message'),
    };
    set('kind', event ? kinds[event.kind] : t('onlyTools'));
    if (event) {
      const rows = [
        [t('input'), fmt(event.fresh + event.read + event.write)],
        [t('read'), cache(event)],
        [t('uncached'), fmt(event.fresh + event.write)],
        [t('output'), fmt(event.out)],
      ];
      for (const [name, value] of rows) {
        const div = node('div', name);
        div.append(node('strong', value));
        $('breakdown').append(div);
      }
    }
    if (result) {
      const prev = m.steps[other];
      set('pair', (prev ? label(other) + ' → ' : '') + label(step) + '  /  ' + result.tool);
      const line = 'L' + (prev ? prev.line + ' → L' : '') + result.line;
      const shared = m.common[step][other] || 0;
      set(
        'compare',
        (!result.size
          ? t('noLongLines')
          : prev
            ? t('sharedLines', { shared, count: result.size, other: label(other) })
            : t('earlierLines', { repeated: result.repeat, count: result.size })) +
          '  JSONL ' +
          line +
          (event ? t('nearby') : ''),
      );
    } else {
      set('pair', '');
      set('compare', t(m.offset ? 'outsideSelection' : 'allRecords'));
    }
    redraw();
  }

  function nearest(rows, line) {
    if (!rows.length) return 0;
    let lo = 0,
      hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (rows[mid].line < line) lo = mid + 1;
      else hi = mid;
    }
    return lo > 0 && (lo === rows.length || line - rows[lo - 1].line <= rows[lo].line - line) ? lo - 1 : lo;
  }
  function chooseStep(i, j) {
    const steps = p.matrix.steps;
    if (!steps.length) return;
    step = Math.min(steps.length - 1, Math.max(0, i));
    other = j ?? steps[step].closest;
    index = nearest(p.events, steps[step].line);
    inspect();
  }
  function stepForEvent() {
    const line = p.events[index]?.line;
    if (p.matrix.offset && line != null && line < p.matrix.steps[0].line) return null;
    return nearest(p.matrix.steps, line ?? 0);
  }
  function chooseEvent(i) {
    if (!p.events.length) return;
    index = Math.min(p.events.length - 1, Math.max(0, i));
    step = stepForEvent();
    other = p.matrix.steps[step]?.closest ?? null;
    inspect();
  }
  function peak() {
    return p.events.reduce(
      (best, e, i, a) => (e.fresh + e.write > a[best].fresh + a[best].write ? i : best),
      0,
    );
  }
  function selectFinding(run, advance = false) {
    const start = run.start - p.matrix.offset;
    const end = run.end - p.matrix.offset;
    const first = start + run.period;
    if (start < 0) {
      step = other = null;
      index = nearest(p.events, run.matchLine);
      return;
    }
    step = advance && step != null && step >= first && step < end ? step + 1 : first;
    other = step - run.period;
    index = nearest(p.events, p.matrix.steps[step].line);
  }
  function finding() {
    const runs = p.scan.findings;
    const run = runs[activeLoop];
    const hasPair = run && run.start >= p.matrix.offset;
    $('jump').hidden = run ? runs.length === 1 && !hasPair : !p.events.length;
    const highlight = run && !['batch', 'progress'].includes(run.kind);
    $('finding').parentElement.parentElement.style.setProperty('--tone', highlight ? '#ffac7b' : '#65eac0');
    if (run) {
      const title = run.kind === 'cycle' ? 'possibleLoop' : run.kind + 'Title';
      set('finding', t(title) + '  ·  #' + (run.start + 1) + '–#' + (run.end + 1));
      set(
        'jump',
        runs.length > 1 ? t('nextFinding', { current: activeLoop + 1, total: runs.length }) : t('nextPair'),
      );
      const interval = p.events.filter((e) => e.line >= run.firstLine && e.line <= run.lastLine);
      const scope = t(run.firstLine === run.matchLine ? 'inspectRow' : 'inspectLines', {
        first: run.firstLine,
        match: run.matchLine,
      });
      const pair = run.firstPair;
      const evidence =
        !hasPair || run.kind === 'progress' ? t(pair.shared ? 'pairCounts' : 'pairTools', pair) : '';
      const detail =
        run.kind === 'cycle'
          ? t(run.period === 1 ? 'eachStep' : 'period', { period: run.period, score: pct(run.score, 1) })
          : t(run.kind + 'Detail');
      const extra = interval.length ? t('intervalTokens', { tokens: fmt(sumUsage(interval).total) }) : '';
      set(
        'advice',
        [
          t('level_' + run.level) + ' ·',
          scope,
          detail,
          evidence,
          extra.trim(),
          hasPair ? '' : t('earlierFinding'),
        ]
          .filter(Boolean)
          .join(' '),
      );
    } else {
      const high = p.events[peak()];
      set('finding', p.scan.count >= 6 && p.matrix.lines ? t('noLoop') : t('limited'));
      set('jump', t('inspectPeak'));
      set(
        'advice',
        high
          ? t('largestInput', { tokens: fmt(high.fresh + high.write), line: high.line })
          : t('reviewResults'),
      );
    }
  }

  function renderEvidence() {
    const { matrix: m, scan, sources } = p;
    const warnings = [];
    if (sources)
      warnings.push(
        t('mixedUsage', {
          selected: t(sources.selected),
          responses: fmt(sources.responses.total),
          snapshots: fmt(sources.snapshots.total),
        }),
      );
    if (scan.limited || scan.truncated) warnings.push(t('partial'));
    if (p.quality.malformed || p.quality.skippedResults || p.quality.invalidUsage)
      warnings.push(t('skipped'));
    $('warning').hidden = !warnings.length;
    set('warning', warnings.join(' '));
    $('coverage').hidden = !m.offset;
    set('coverage', t('coverage', { total: fmt(scan.count), start: m.offset + 1, end: scan.count }));
    $('pairs').hidden = !m.pairs.length;
    $('pairButtons').replaceChildren();
    for (const { i, j, shared } of m.pairs) {
      const btn = node('button', label(j) + ' → ' + label(i));
      btn.append(node('span', t('sharedCount', { count: shared })));
      btn.onclick = () => {
        chooseStep(i, j);
        if (matchMedia('(max-width:790px)').matches) $('gridBox').scrollIntoView({ block: 'center' });
      };
      $('pairButtons').append(btn);
    }
  }
  function renderCoverage() {
    const { checks, tools } = p.coverage;
    const count = (status) => checks.filter((c) => c.status === status).length;
    $('checkCoverage').querySelector('summary').textContent = t('checkSummary', {
      ran: count('ran'),
      partial: count('partial'),
      skipped: count('skipped'),
    });
    const rows = $('checkRows');
    rows.replaceChildren();
    for (const { kind, status, reason, checked } of checks) {
      const row = node('div', '');
      row.dataset.status = status;
      const unit = kind === 'growth' || kind === 'cache' ? 'windowCount' : 'resultCount';
      row.append(
        node('strong', t(kind === 'cycle' ? 'possibleLoop' : 'diag_' + kind)),
        node('span', t('status_' + status)),
        node('code', t(unit, { count: fmt(checked) })),
        node('span', reason ? t('reason_' + reason) : ''),
      );
      rows.append(row);
    }
    set(
      'checkEvidence',
      t('checkEvidence', {
        desktop: fmt(tools.desktop),
        arrays: fmt(tools.arrays),
        failures: fmt(tools.failures),
      }),
    );
  }

  function renderDiagnostics() {
    const panel = $('diagnostics');
    const checks = $('checks');
    panel.hidden = !p.diagnostics.length;
    checks.replaceChildren();
    if (panel.hidden) return;
    const title = (d) => t('diag_' + (d.phase ?? d.kind));
    const first = p.diagnostics[0];
    panel.querySelector('summary').textContent =
      t('diagnostics') +
      ' · ' +
      p.diagnostics.length +
      '   /   ' +
      t('level_' + first.level) +
      ' · ' +
      title(first);
    for (const d of p.diagnostics) {
      const { kind, firstLine, lastLine } = d;
      const row = document.createElement('div');
      const text = document.createElement('div');
      const detail = Object.fromEntries(
        Object.entries(d)
          .filter(([, value]) => typeof value === 'number')
          .map(([key, value]) => [key, fmt(value)]),
      );
      row.dataset.level = d.level;
      text.append(
        node('span', t('level_' + d.level)),
        node('strong', title(d)),
        node('p', t('diag_' + (d.phase ?? kind) + '_detail', detail)),
      );
      const location = 'L' + firstLine + (lastLine === firstLine ? '' : '–' + lastLine);
      const usage = kind === 'cache' || kind === 'growth';
      const rows = usage ? p.events : p.matrix.steps;
      const end = rows.findLastIndex((entry) => entry.line === lastLine);
      const start = rows.findIndex((entry) => entry.line === firstLine);
      row.append(text);
      if (end === -1) {
        const code = node('code', location);
        code.title = t('earlierFinding');
        row.append(code);
      } else {
        const jump = node('button', location + ' ↑');
        jump.setAttribute('aria-label', t('inspectDiagnostic', { location }));
        jump.onclick = () => {
          if (usage) chooseEvent(end);
          else chooseStep(end, start >= 0 && start !== end ? start : undefined);
          const chart = $(usage ? 'graph' : 'grid');
          chart.focus({ preventScroll: true });
          chart.scrollIntoView({ block: 'center' });
        };
        row.append(jump);
      }
      checks.append(row);
    }
  }
  function notes() {
    const qualityLabels = {
      malformed: t('malformed'),
      invalidUsage: t('invalidUsage'),
      duplicateUsage: t('duplicateUsage'),
      suppressed: t('suppressed'),
      resets: t('resets'),
      noId: t('noId'),
      skippedResults: t('skippedResults'),
      duplicateResults: t('duplicateResults'),
      omittedBaseline: t('omittedBaseline'),
    };
    const flagged = Object.entries(p.quality).filter(([, n]) => n);
    const compact = p.marks.filter((v) => v.kind === 'compact').length;
    $('notes').querySelector('summary').textContent =
      t('evidence') +
      (flagged.length ? '  ·  ' + flagged.map(([k, n]) => qualityLabels[k] + ' ' + n).join('  /  ') : '');
    const texts = [
      t('usageNotes'),
      t('markerNotes'),
      t('matrixNotes'),
      t('loopNotes'),
      t('compactions') + ' · ' + compact + '    /    ' + t('outsideWindow') + ' · ' + p.matrix.offset,
      t('exportNotes'),
    ];
    $('methods').replaceChildren(...texts.map((text) => node('p', text)));
  }

  function render() {
    document.documentElement.lang = language.value;
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      el.textContent = t(el.dataset.i18n);
    });
    for (const id of ['prev', 'next', 'language']) $(id).setAttribute('aria-label', t(id));
    if (!$('status').hidden) set('status', t($('status').dataset.message));
    set('drop', t('drop'));
    $('local').hidden = !local;
    $('singleReport').hidden = showingBudget;
    $('budgetPanel').hidden = !showingBudget;
    $('save').hidden = showingBudget;
    pressed('budgets', showingBudget);
    for (const key of ['loop', 'steady', 'local'])
      pressed(key, !showingBudget && (p.demo || 'local') === key);
    if (showingBudget) {
      budget.render();
      return;
    }
    for (const key of ['timeline', 'flame']) pressed(key, mode === key);
    set('provider', p.provider + ' / ' + (p.demo ? t('synthetic') : t('local')));
    set(
      'eventCount',
      p.events.length === 1 ? t('oneObservation') : t('observations', { count: fmt(p.events.length) }),
    );
    set('total', p.events.length ? fmt(p.totals.total) : '—');
    set('units', t('tokens'));
    const names = {
      fresh: t('fresh'),
      read: t('read'),
      write: t('write'),
      out: t('output'),
    };
    $('legend').replaceChildren();
    if (p.events.length)
      for (const key of series) {
        if (!p.totals[key] && key === 'write') continue;
        const span = node('span', '');
        span.style.setProperty('--tone', colors[key]);
        span.append(node('i', ''), document.createTextNode(names[key]), node('b', fmt(p.totals[key])));
        $('legend').append(span);
      }
    set('chartLabel', mode === 'timeline' ? t('logOrder') : t('width'));
    $('emptyGraph').hidden = !!p.totals.total;
    set('emptyGraph', t('emptyGraph'));
    $('graph').setAttribute('aria-label', t('graphNavigation'));
    $('grid').setAttribute('aria-label', t('gridNavigation'));
    const m = p.matrix;
    set('tools', m.steps.length === 1 ? t('oneResult') : t('results', { count: fmt(m.steps.length) }));
    set('rate', m.lines ? t('repeated', { rate: pct(m.repeated, m.lines) }) : t('noRate'));
    set('begin', m.steps.length ? label(0) : '');
    set('end', m.steps.length ? label(m.steps.length - 1) : '');
    $('emptyGrid').hidden = m.lines > 0 && m.steps.length > 1;
    set('emptyGrid', t('emptyGrid'));
    renderEvidence();
    renderDiagnostics();
    renderCoverage();
    notes();
    finding();
    inspect();
  }

  function openBudget(snapshot) {
    stopRead();
    showingBudget = true;
    if (snapshot) budget.load(snapshot);
    $('status').hidden = true;
    render();
  }
  function activate(profile) {
    showingBudget = false;
    p = profile;
    $('diagnostics').open = profile.diagnostics.length > 0 && profile.diagnostics.length <= 3;
    activeLoop = 0;
    index = peak();
    step = stepForEvent();
    other = p.matrix.steps[step]?.closest ?? null;
    if (p.scan.findings.length) selectFinding(p.scan.findings[0]);
    $('status').hidden = true;
    const el = $('gridBox');
    el.classList.remove('pop');
    void el.offsetWidth;
    el.classList.add('pop');
    render();
  }

  function showStatus(key) {
    $('status').dataset.message = key;
    $('status').hidden = false;
    set('status', t(key));
  }

  let stopRead = () => {};
  function loadFiles(selection) {
    const files = Array.from(selection);
    if (!files.length) return;
    stopRead();
    if (files.length > selectionMax) return showStatus('fileCount');
    if (files.reduce((sum, file) => sum + file.size, 0) > selectionBytes) return showStatus('largeFile');
    const aggregate = files.length > 1 || showingBudget;
    showStatus('loading');
    // The reader runs in an isolated worker from this same offline file.
    const url = URL.createObjectURL(new Blob([$('program').textContent], { type: 'text/javascript' }));
    let worker, timer;
    const cancel = () => {
      worker?.terminate();
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      stopRead = () => {};
    };
    stopRead = cancel;
    try {
      worker = new Worker(url);
      timer = setTimeout(() => {
        if (stopRead !== cancel) return;
        cancel();
        showStatus('timeout');
      }, 60000);
      worker.onerror = () => {
        if (stopRead !== cancel) return;
        cancel();
        showStatus('readerError');
      };
      worker.onmessage = ({ data }) => {
        if (stopRead !== cancel) return;
        cancel();
        if (data.error) return showStatus(data.error);
        if (data.snapshot) return openBudget(data.snapshot);
        local = data.profile;
        activate(local);
      };
      worker.postMessage(aggregate ? files : files[0]);
    } catch {
      cancel();
      showStatus('readerError');
    }
  }
  language.onchange = render;
  $('budgets').onclick = () => openBudget();
  $('open').onclick = () => $('file').click();
  $('file').onchange = (e) => {
    loadFiles(e.target.files);
    e.target.value = '';
  };
  $('save').onclick = () => saveCard(p);
  $('note').onclick = () => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([reviewNote(p)], { type: 'text/markdown' }));
    link.download = 'wdmtg-review.md';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  };
  for (const key of ['loop', 'steady', 'local'])
    $(key).onclick = () => {
      stopRead();
      activate(key === 'local' ? local : demoProfile(key));
    };
  for (const key of ['timeline', 'flame'])
    $(key).onclick = () => {
      mode = key;
      render();
    };
  $('prev').onclick = () => chooseEvent(index - 1);
  $('next').onclick = () => chooseEvent(index + 1);
  $('jump').onclick = () => {
    const runs = p.scan.findings;
    if (!runs.length) return chooseEvent(peak());
    activeLoop = (activeLoop + 1) % runs.length;
    selectFinding(runs[activeLoop], runs.length === 1);
    finding();
    inspect();
    if (step != null && matchMedia('(max-width:790px)').matches)
      $('gridBox').scrollIntoView({ block: 'center' });
  };
  $('grid').onclick = (e) => {
    const n = p.matrix.steps.length,
      cell = $('grid').getBoundingClientRect().width / n;
    const i = Math.min(n - 1, Math.floor(e.offsetY / cell)),
      j = Math.min(n - 1, Math.floor(e.offsetX / cell));
    chooseStep(Math.max(i, j), i === j ? null : Math.min(i, j));
  };
  $('graph').onclick = (e) => {
    const hit = boxes.find((b) => e.offsetX >= b.start && e.offsetX < b.end);
    if (hit) chooseEvent(hit.index);
  };
  for (const id of ['grid', 'graph'])
    $(id).onkeydown = (e) => {
      if (!['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(e.key)) return;
      e.preventDefault();
      const delta = ['ArrowRight', 'ArrowDown'].includes(e.key) ? 1 : -1;
      if (id === 'graph') chooseEvent(index + delta);
      else chooseStep(step == null ? 0 : step + delta);
    };
  window.addEventListener('dragover', (e) => {
    e.preventDefault();
    $('drop').hidden = false;
  });
  window.addEventListener('dragleave', (e) => {
    if (!e.relatedTarget) $('drop').hidden = true;
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    $('drop').hidden = true;
    loadFiles(e.dataTransfer.files);
  });
  window.addEventListener('resize', redraw);
  activate(initial);
}
