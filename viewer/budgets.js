import { budgetState } from '../src/budget.js';
import { demoLimits, tokenLimit } from '../src/commands.js';
import { sampleSnapshot } from '../src/usage-snapshot.js';

export function budgetView({ $, t, fmt, node, set, pressed }) {
  let snapshot,
    basis = 'total',
    anchor = 'latest';
  const duration = ['hour', 'day'];
  const inputs = {};
  let saved = {};
  const defaultLimits = () => {
    const limits = demoLimits(basis);
    inputs.hour.value = saved[basis]?.hour ?? (snapshot.sample ? String(limits.hourly) : '');
    inputs.day.value = saved[basis]?.day ?? (snapshot.sample ? String(limits.daily) : '');
  };
  for (const period of duration) {
    const row = node('div', '');
    row.className = 'meter';
    const heading = node('div', '');
    heading.className = 'row';
    const count = node('strong', '');
    count.id = period + 'Used';
    const label = node('label', '');
    const title = node('span', '');
    title.id = period + 'Title';
    const input = (inputs[period] = node('input', ''));
    input.autocomplete = 'off';
    input.maxLength = 20;
    input.id = period + 'Limit';
    input.placeholder = period === 'hour' ? '1m' : '5m';
    input.setAttribute('aria-describedby', 'budgetError');
    input.oninput = renderMeters;
    label.append(title, input);
    heading.append(count, label);
    const gauge = node('div', '');
    gauge.className = 'gauge';
    const fill = node('i', '');
    fill.id = period + 'Gauge';
    gauge.append(fill);
    const status = node('p', '');
    status.id = period + 'Status';
    row.append(heading, gauge, status);
    $('meters').append(row);
  }

  function renderMeters() {
    const data = snapshot[anchor][basis];
    const budgets = {};
    let invalid = false;
    for (const period of duration) {
      const input = inputs[period];
      const window = data[period];
      const used = window[basis];
      const fill = $(period + 'Gauge');
      set(period + 'Title', t(period));
      set(period + 'Used', fmt(used));
      let limit;
      try {
        limit = tokenLimit(input.value.trim() || undefined);
        input.removeAttribute('aria-invalid');
      } catch {
        input.setAttribute('aria-invalid', 'true');
        invalid = true;
      }
      const state = limit ? budgetState(used, limit) : 'none';
      budgets[period] = { limit: limit ?? null, state };
      fill.parentElement.dataset.level = state;
      fill.style.width = limit ? Math.min(100, (100 * used) / limit) + '%' : '0';
      const sessions = t('budgetSessions', { count: fmt(window.sessions) });
      set(
        period + 'Status',
        limit
          ? sessions + ' · ' + t('limit_' + state, { n: fmt(limit), left: fmt(Math.max(0, limit - used)) })
          : sessions,
      );
    }
    $('budgetError').hidden = !invalid;
    set('budgetError', t('badBudget'));
    $('saveUsage').disabled = invalid;
    return invalid ? null : budgets;
  }

  function render() {
    if (!snapshot) {
      snapshot = sampleSnapshot();
      defaultLimits();
    }
    const { coverage } = snapshot[anchor];
    const data = snapshot[anchor][basis];
    const r = data.rate;
    set('provider', snapshot.sample ? t('synthetic') : t('selectionCount', { n: fmt(coverage.files) }));
    set(
      'budgetSource',
      t(snapshot.sample ? 'sampleSource' : anchor === 'latest' ? 'latestSource' : 'openedSource'),
    );
    $('anchorButtons').hidden = snapshot.sample;
    pressed('asOfLatest', anchor === 'latest');
    pressed('asOfOpen', anchor === 'opened');
    pressed('basisTotal', basis === 'total');
    pressed('basisFresh', basis === 'fresh');
    renderMeters();
    set('rateStatus', t('pace_' + r.status));
    $('rateStatus').classList.toggle('high', r.status === 'spike');
    const bars = r.lastHour5m,
      peak = Math.max(...bars, 1);
    $('historyPlot').replaceChildren(
      ...bars.map((n, i) => {
        const bar = node('span', '');
        bar.style.height = Math.max(1, (100 * n) / peak) + '%';
        bar.classList.toggle('zero', n === 0);
        bar.title = t('intervalCount', { before: (12 - i) * 5, after: (11 - i) * 5, n: fmt(n) });
        bar.setAttribute('role', 'img');
        bar.setAttribute('aria-label', bar.title);
        return bar;
      }),
    );
    set(
      'rateEvidence',
      r.status === 'quiet'
        ? t('paceQuiet')
        : r.median === null
          ? t('paceLearning')
          : t('paceEvidence', {
              n: fmt(r.recent),
              mins: r.windowMinutes,
              median: fmt(r.median),
              factor: fmt(r.multiple),
            }),
    );
    $('budgetRows').replaceChildren();
    for (const client of data.clients) {
      const row = node('tr', '');
      row.append(
        node('th', client.provider),
        node('td', fmt(client.hour[basis])),
        node('td', fmt(client.day[basis])),
      );
      $('budgetRows').append(row);
    }
    const d = data.day;
    for (const [key, v] of [
      ['fresh', d.fresh],
      ['read', d.read],
      ['write', d.write],
      ['output', d.out],
    ]) {
      const row = node('tr', '');
      row.className = 'component';
      row.append(
        node('th', t(key)),
        node('td', fmt(data.hour[key === 'output' ? 'out' : key])),
        node('td', fmt(v)),
      );
      $('budgetRows').append(row);
    }
    set(
      'budgetInfo',
      t('windowInfo', {
        n: fmt(data.activity.observations),
        duplicates: fmt(coverage.duplicateUsage),
        compactions: fmt(data.activity.compactionsLastHour),
      }),
    );
    set(
      'budgetCoverage',
      !data.activity.observations
        ? t('oldUsage')
        : coverage.partial
          ? t('incompleteUsage')
          : t('observedUsage'),
    );
    $('budgetCoverage').classList.toggle('high', coverage.partial || !data.activity.observations);
  }

  function load(data) {
    saved = {};
    snapshot = data;
    anchor = 'latest';
    basis = 'total';
    defaultLimits();
  }

  $('asOfLatest').onclick = () => {
    anchor = 'latest';
    render();
  };
  $('asOfOpen').onclick = () => {
    anchor = 'opened';
    render();
  };
  for (const [id, name] of [
    ['basisFresh', 'fresh'],
    ['basisTotal', 'total'],
  ]) {
    $(id).onclick = () => {
      if (basis === name) return;
      saved[basis] = { hour: inputs.hour.value, day: inputs.day.value };
      basis = name;
      defaultLimits();
      render();
    };
  }
  $('saveUsage').onclick = () => {
    const budgets = renderMeters();
    if (!budgets) return;
    const frame = snapshot[anchor];
    const report = {
      version: 1,
      type: 'usage-snapshot',
      demo: snapshot.sample,
      anchor,
      ...frame[basis],
      budgets,
      coverage: frame.coverage,
    };
    const link = node('a', '');
    link.href = URL.createObjectURL(
      new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }),
    );
    link.download = 'wdmtg-usage.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  };
  return { render, load };
}
