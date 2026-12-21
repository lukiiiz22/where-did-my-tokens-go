import { similarity, sumUsage } from '../src/metrics.js';
import { readProfile } from '../src/profile.js';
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
  const { events, matrix, totals } = profile;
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
  const periods = matrix.loops.map((r) => [matrix.steps[r.start].line, matrix.steps[r.end].line]);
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
  write('observed tokens', 836, 392, 35);
  write(m.lines ? pct(m.repeated, m.lines) + ' repeated long lines' : 'No comparable text', 836, 525, 31);
  write(
    m.steps.length + (m.steps.length === 1 ? ' tool result in view' : ' tool results in view'),
    836,
    578,
    29,
    '#bdc9d2',
    450,
  );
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

export function startViewer(initial, locales) {
  let local = initial.demo ? null : initial,
    p = initial,
    mode = 'timeline';
  let step = 0,
    other = null,
    index = 0,
    boxes = [],
    attempt = 0,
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

  function redraw() {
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
        (prev
          ? t('sharedLines', { shared, count: result.size, other: label(other) })
          : t('earlierLines', { repeated: result.repeat, count: result.size })) +
          '  JSONL ' +
          line +
          (event ? t('nearby') : ''),
      );
    } else {
      set('pair', '');
      set('compare', t('allRecords'));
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
  function chooseEvent(i) {
    if (!p.events.length) return;
    index = Math.min(p.events.length - 1, Math.max(0, i));
    step = nearest(p.matrix.steps, p.events[index].line);
    other = p.matrix.steps[step]?.closest ?? null;
    inspect();
  }
  function peak() {
    return p.events.reduce(
      (best, e, i, a) => (e.fresh + e.write > a[best].fresh + a[best].write ? i : best),
      0,
    );
  }
  function finding() {
    const { steps, loops } = p.matrix;
    const run = loops[activeLoop];
    $('jump').hidden = !run && !p.events.length;
    $('finding').parentElement.parentElement.style.setProperty('--tone', run ? '#ffac7b' : '#65eac0');
    if (run) {
      set('finding', t('possibleLoop') + '  ·  ' + label(run.start) + '–' + label(run.end));
      set('jump', loops.length > 1 ? t('nextLoop') : t('nextPair'));
      const score = pct(run.score, 1);
      const lines = [steps[run.start].line, steps[run.end].line];
      const window = p.events.filter((e) => e.line >= lines[0] && e.line <= lines[1]);
      const extra = window.length ? t('intervalTokens', { tokens: fmt(sumUsage(window).total) }) : '';
      set(
        'advice',
        t(run.period === 1 ? 'eachStep' : 'period', { period: run.period, score }) +
          extra +
          t('checkRetries'),
      );
    } else {
      set('finding', steps.length >= 6 && p.matrix.lines ? t('noLoop') : t('limited'));
      set('jump', t('inspectPeak'));
      const high = p.events[peak()];
      set(
        'advice',
        high
          ? t('largestInput', { tokens: fmt(high.fresh + high.write), line: high.line })
          : t('reviewResults'),
      );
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
    for (const key of ['loop', 'steady', 'local']) pressed(key, (p.demo || 'local') === key);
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
    set('rate', t('repeated', { rate: pct(m.repeated, m.lines) }));
    set('begin', m.steps.length ? label(0) : '');
    set('end', m.steps.length ? label(m.steps.length - 1) : '');
    $('emptyGrid').hidden = m.lines > 0 && m.steps.length > 1;
    set('emptyGrid', t('emptyGrid'));
    notes();
    finding();
    inspect();
  }

  function activate(profile) {
    p = profile;
    activeLoop = 0;
    index = peak();
    step = nearest(p.matrix.steps, p.events[index]?.line ?? 0);
    const run = p.matrix.loops[0];
    if (run) {
      step = run.start + run.period;
      other = run.start;
      index = nearest(p.events, p.matrix.steps[step].line);
    } else other = p.matrix.steps[step]?.closest ?? null;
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

  async function loadFile(file) {
    if (!file) return;
    const id = ++attempt;
    showStatus('loading');
    try {
      if (file.size > 128 * 1024 * 1024) throw Error('large');
      const result = await readProfile(file.stream());
      if (id !== attempt) return;
      local = result;
      activate(result);
    } catch (e) {
      if (id !== attempt) return;
      showStatus(e.message === 'large' ? 'largeFile' : 'invalidFile');
    }
  }
  language.onchange = render;
  $('open').onclick = () => $('file').click();
  $('file').onchange = (e) => {
    loadFile(e.target.files[0]);
    e.target.value = '';
  };
  $('save').onclick = () => saveCard(p);
  for (const key of ['loop', 'steady', 'local'])
    $(key).onclick = () => {
      attempt++;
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
    const loops = p.matrix.loops;
    if (!loops.length) return chooseEvent(peak());
    activeLoop = (activeLoop + 1) % loops.length;
    const r = loops[activeLoop];
    const next =
      loops.length === 1 && step >= r.start + r.period && step < r.end ? step + 1 : r.start + r.period;
    finding();
    chooseStep(next, next - r.period);
    if (matchMedia('(max-width:790px)').matches) $('gridBox').scrollIntoView({ block: 'center' });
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
      else chooseStep(step + delta);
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
    loadFile(e.dataTransfer.files[0]);
  });
  window.addEventListener('resize', redraw);
  activate(initial);
}
