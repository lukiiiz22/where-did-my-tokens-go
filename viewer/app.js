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
    box(0, 0, w, t('All observations', '全部用量记录') + ' · ' + fmt(totals.total), '#33424d', '#f5ffff');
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
    c.fillText(t('Session → observation → token category', '会话 → 用量记录 → Token 类别'), 1, h - 7);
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
    c.fillText(t('Peak per ' + stride + ' records', '每 ' + stride + ' 条取峰值'), left + width / 2, h - 5);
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
  write(m.steps.length + ' tool results in view', 836, 578, 29, '#bdc9d2', 450);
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

export function startViewer(initial) {
  let local = initial.demo ? null : initial,
    p = initial,
    mode = 'timeline',
    zh = navigator.language?.startsWith('zh');
  let step = 0,
    other = null,
    index = 0,
    boxes = [],
    attempt = 0,
    activeLoop = 0;
  const t = (en, cn) => (zh ? cn : en);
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
    set(
      'observation',
      event ? t('Observation ', '记录 ') + '#' + (index + 1) : t('Usage unknown', '用量未知'),
    );
    set('line', event ? 'JSONL L' + event.line : '');
    const kinds = {
      delta: t('Change in cumulative counters', '累计计数的差值'),
      last: t('Latest usage snapshot', '最近用量快照'),
      response: t('Per-response usage', '单次响应记录'),
      message: t('Reported message usage', '消息用量记录'),
    };
    set('kind', event ? kinds[event.kind] : t('Only tool results were found.', '仅找到工具返回。'));
    if (event) {
      const rows = [
        [t('Input', '输入'), fmt(event.fresh + event.read + event.write)],
        [t('Cache read', '缓存读取'), cache(event)],
        [t('Uncached input', '未命中缓存'), fmt(event.fresh + event.write)],
        [t('Output', '输出'), fmt(event.out)],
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
          ? t(
              shared + ' of ' + result.size + ' long lines also appeared in ' + label(other) + '.',
              '本次 ' + result.size + ' 行长文本中有 ' + shared + ' 行也出现在 ' + label(other) + '。',
            )
          : t(
              result.repeat + ' of ' + result.size + ' long lines seen earlier.',
              '本次 ' + result.size + ' 行长文本中有 ' + result.repeat + ' 行此前出现过。',
            )) +
          '  JSONL ' +
          line +
          (event ? t(' · Nearby usage by log order.', ' · 用量按日志先后就近显示。') : ''),
      );
    } else {
      set('pair', '');
      set(
        'compare',
        t('Token totals still cover all supported usage records.', '用量统计仍覆盖全部支持的记录。'),
      );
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
      set('finding', t('Possible loop', '疑似循环') + '  ·  ' + label(run.start) + '–' + label(run.end));
      set('jump', loops.length > 1 ? t('Next loop →', '下一个 →') : t('Next pair →', '下一对 →'));
      const score = pct(run.score, 1);
      const lines = [steps[run.start].line, steps[run.end].line];
      const window = p.events.filter((e) => e.line >= lines[0] && e.line <= lines[1]);
      const extra = window.length
        ? t(
            ' ' + fmt(sumUsage(window).total) + ' tokens were logged in this interval.',
            ' 此区间内记录了 ' + fmt(sumUsage(window).total) + ' 个 Token。',
          )
        : '';
      set(
        'advice',
        t(
          'Every ' +
            run.period +
            ' steps, tool results share ' +
            score +
            ' of distinct long lines on average.',
          '每隔 ' + run.period + ' 步，工具输出的长行集合平均相似度为 ' + score + '。',
        ) +
          extra +
          t(' Check for repeated reads or intentional retries.', ' 请核对是否重复读取，或有意重试。'),
      );
    } else {
      set(
        'finding',
        steps.length >= 6 && p.matrix.lines
          ? t('No periodic run detected', '未发现周期性重复')
          : t('Limited overlap evidence', '可比较的工具输出不足'),
      );
      set('jump', t('Inspect peak →', '定位峰值 →'));
      const high = p.events[peak()];
      set(
        'advice',
        high
          ? t(
              'Largest input excluding cache reads was ' +
                fmt(high.fresh + high.write) +
                ' at JSONL line ' +
                high.line +
                '. Review that point for context growth.',
              '未命中缓存的输入峰值为 ' +
                fmt(high.fresh + high.write) +
                '，见 JSONL 第 ' +
                high.line +
                ' 行。可检查附近是否出现上下文增长。',
            )
          : t('Review the available tool results.', '可以逐项检查现有工具返回。'),
      );
    }
  }
  function notes() {
    const qualityLabels = {
      malformed: t('Malformed rows', '无效行'),
      invalidUsage: t('Invalid usage', '无效计数'),
      duplicateUsage: t('Repeated or updated readings', '重复或更新的读数'),
      suppressed: t('Secondary snapshots ignored', '忽略的辅助快照'),
      resets: t('Counter resets', '计数回退'),
      noId: t('Usage without stable IDs', '缺少稳定 ID 的用量记录'),
      skippedResults: t('Oversized or empty results', '过大或无文本的返回'),
      duplicateResults: t('Repeated result IDs', '重复返回 ID'),
      omittedBaseline: t('Initial cumulative values excluded', '已排除的初始累计值'),
    };
    const flagged = Object.entries(p.quality).filter(([, n]) => n);
    const compact = p.marks.filter((v) => v.kind === 'compact').length;
    $('notes').querySelector('summary').textContent =
      t('Evidence & limits', '数据依据与局限') +
      (flagged.length ? '  ·  ' + flagged.map(([k, n]) => qualityLabels[k] + ' ' + n).join('  /  ') : '');
    const texts = [
      t(
        'Usage is reported input plus output. Cache reads are a subset of input. Codex cumulative changes can span multiple requests. The first cumulative snapshot without a corresponding request is a baseline. Claude cache writes and reads are added to fresh input.',
        '用量为输入与输出之和，缓存读取计入输入。Codex 累计差值可能跨越多次请求。没有单次请求证据的首个累计值只作基线。Claude 输入由普通输入、缓存读取和写入相加。',
      ),
      t(
        'Gold markers show compaction or counter resets. The orange line spans observations inside a candidate loop. Selection links records by nearby JSONL line, without attributing charges to tools. No estimate of subscription quota or wasted tokens.',
        '金色竖线表示上下文压缩或计数回退。橙线标出疑似循环首尾工具返回之间的用量记录。通过相邻 JSONL 行号联动显示，无法确定单个工具费用、套餐扣费或浪费的 Token 数。',
      ),
      t(
        'Tool results are compared in file order. Each axis uses the same order. The last 128 text results are retained up to 8 Mi UTF-16 units. Each result counts distinct trimmed lines of 24+ units. Brightness shows intersection divided by union. The diagonal is muted.',
        '两轴按文件顺序排列。保留末尾至多 128 条文本返回，上限 8 Mi 个 UTF-16 单元。单次返回内对去首尾空白后长度至少为 24 单元的行去重。亮度表示交集与并集大小之比。主对角线已淡化。',
      ),
      t(
        'Runs require at least three full cycles and six observations, with periods of 1–12. Every matched pair must share five lines and score at least 60%. Similar outputs can be legitimate. Different commands can produce similar results.',
        '检测 1 至 12 步的周期，要求至少三个完整周期且共至少六次返回。每对匹配至少共享五行，相似度不低于 60%。不同命令也可能返回相同信息，合理的复查也可能触发提示。',
      ),
      t('Compaction markers observed', '已观察到压缩标记') +
        ' · ' +
        compact +
        '    /    ' +
        t('Earlier results outside the window', '窗口外的较早返回') +
        ' · ' +
        p.matrix.offset,
      t(
        'Exported images omit text from your transcript, but counts and patterns may still be sensitive. Review before sharing.',
        '导出图片不包含会话原文，但用量和行为模式也可能敏感，分享前请检查。',
      ),
    ];
    $('methods').replaceChildren(...texts.map((text) => node('p', text)));
  }

  function render() {
    document.documentElement.lang = zh ? 'zh-CN' : 'en';
    document.querySelectorAll('[data-en]').forEach((el) => {
      el.textContent = t(el.dataset.en, el.dataset.zh);
    });
    set('lang', t('中文', 'EN'));
    set('version', '· 0.1.0');
    set('drop', t('Drop a JSONL session', '松开以打开会话日志'));
    $('local').hidden = !local;
    for (const key of ['loop', 'steady', 'local']) pressed(key, (p.demo || 'local') === key);
    for (const key of ['timeline', 'flame']) pressed(key, mode === key);
    set('provider', p.provider + ' / ' + (p.demo ? t('Synthetic', '合成数据') : t('Local file', '本地文件')));
    set('eventCount', p.events.length + t(' observations', ' 条用量记录'));
    set('total', p.events.length ? fmt(p.totals.total) : '—');
    set('units', t('observed tokens', '个已记录 Token'));
    const names = {
      fresh: t('Fresh', '普通输入'),
      read: t('Cache read', '缓存读取'),
      write: t('Cache write', '缓存写入'),
      out: t('Output', '输出'),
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
    set(
      'chartLabel',
      mode === 'timeline' ? t('Log order →', '日志顺序 →') : t('Width = tokens', '宽度 = Token 数'),
    );
    $('emptyGraph').hidden = !!p.totals.total;
    set('emptyGraph', t('No measurable usage in this file.', '未找到可绘制的用量数据。'));
    $('graph').setAttribute(
      'aria-label',
      t('Token usage. Arrow keys select a record.', 'Token 用量，方向键选择记录。'),
    );
    $('grid').setAttribute(
      'aria-label',
      t('Tool output similarity. Arrow keys move through results.', '工具输出相似度，方向键浏览。'),
    );
    const m = p.matrix;
    set('tools', m.steps.length + t(' results', ' 次返回'));
    set('rate', pct(m.repeated, m.lines) + t(' repeated lines', ' 重复长行'));
    set('begin', m.steps.length ? label(0) : '');
    set('end', m.steps.length ? label(m.steps.length - 1) : '');
    $('emptyGrid').hidden = m.lines > 0 && m.steps.length > 1;
    set(
      'emptyGrid',
      t('Need two text results with comparable lines.', '需要至少两条具有可比较文本的工具返回。'),
    );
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

  async function loadFile(file) {
    if (!file) return;
    const id = ++attempt;
    $('status').hidden = false;
    set('status', t('Analyzing locally…', '正在本地分析…'));
    try {
      if (file.size > 128 * 1024 * 1024) throw Error('large');
      const result = await readProfile(file.stream());
      if (id !== attempt) return;
      local = result;
      activate(result);
    } catch (e) {
      if (id !== attempt) return;
      set(
        'status',
        e.message === 'large'
          ? t('Over 128 MiB. Use the CLI for larger files.', '文件超过 128 MiB，请使用 CLI。')
          : t(
              'Could not analyze that file. Choose a single supported JSONL session. The previous view is unchanged.',
              '无法解析该文件，请选择单份支持的 JSONL 会话。保留之前的视图。',
            ),
      );
    }
  }
  $('lang').onclick = () => {
    zh = !zh;
    render();
  };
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
