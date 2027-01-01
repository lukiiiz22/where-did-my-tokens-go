import { budgetCommands, tokenLimit } from '../lib/commands.js';

function initPace(traces) {
  const section = byId('budget');
  const cursor = byId('paceCursor');
  const play = byId('pacePlay');
  const plot = byId('trajectory');
  const copy = commandFeedback(byId('paceStatus'));
  const format = (value) => value.toLocaleString('en-US');
  const last = traces.total.frames.length - 1;
  const restart = 40;
  let basis = 'total';
  let mode = 'sample';
  let position = last;
  let timer;
  const originalDescription = byId('metricDescription').textContent;
  function updateBasis() {
    const fresh = basis === 'fresh';
    section.classList.toggle('fresh', fresh);
    byId('metricLead').textContent = fresh ? 'Fresh input.' : 'Same tokens.';
    byId('metricRatio').textContent = traces[basis].frames[last].multiple + '× the pace.';
    byId('metricDescription').textContent = fresh
      ? 'Run 2 reads 68k tokens from cache. Fresh input rises from 400 to 800 tokens per minute.'
      : originalDescription;
    byId('basisTotal').setAttribute('aria-pressed', !fresh);
    byId('basisFresh').setAttribute('aria-pressed', fresh);
    render(position);
    command();
  }
  if ('ResizeObserver' in window) {
    new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (!width || !height) return;
      const scale = width < 520 ? 0.68 : 1;
      byId('dotMatrix').setAttribute(
        'patternTransform',
        'scale(' + (900 / width) * scale + ' ' + (180 / height) * scale + ')',
      );
    }).observe(plot);
  }

  const hourInput = byId('limitHour');
  const dayInput = byId('limitDay');
  const note = byId('limitsNote');
  const hint = note.textContent;
  function command() {
    copy.clear();
    const live = mode === 'live';
    byId('sampleMode').setAttribute('aria-pressed', !live);
    byId('liveMode').setAttribute('aria-pressed', live);
    byId('liveLimits').hidden = !live;
    const code = byId('paceCommand');
    let invalid = false;
    const limits = [hourInput, dayInput].map((field) => {
      const value = live ? field.value.trim() || undefined : undefined;
      try {
        tokenLimit(value);
        field.removeAttribute('aria-invalid');
      } catch {
        field.setAttribute('aria-invalid', 'true');
        invalid = true;
      }
      return value;
    });
    byId('paceCopy').disabled = invalid;
    note.textContent = invalid ? 'Enter a positive token count such as 500k, or leave it blank.' : hint;
    code.replaceChildren();
    if (invalid) {
      code.textContent = 'Check the limits below.';
      return;
    }
    // Only the build selects the installed package. No query parameters or user input.
    const words = budgetCommands(basis, ...limits)
      [mode].replace(/^npx \S+/, () => 'npx ' + code.dataset.distribution)
      .split(/ (?=--)/);
    words.forEach((word, i) => {
      if (i) code.append(' ');
      const span = document.createElement('span');
      span.textContent = word;
      code.append(span);
    });
  }
  hourInput.oninput = dayInput.oninput = command;

  function render(minute) {
    position = minute;
    cursor.value = String(minute);
    const trace = traces[basis];
    const frame = trace.frames[minute];
    const restarted = minute > restart;
    const unit = basis === 'total' ? 'tokens' : 'fresh input tokens';
    const elapsed = 'Minute ' + minute + ' of ' + last;
    const used = format(frame.tokens);
    const limit = format(trace.hourly);
    byId('run').textContent = 'Run ' + (restarted ? 2 : 1) + ' of 2';
    byId('elapsed').textContent = elapsed;
    byId('spent').textContent = used;
    byId('cap').textContent = '/ ' + limit;
    byId('budgetLabel').textContent = trace.hourly / 1000 + 'k hourly budget';
    cursor.setAttribute('aria-valuetext', elapsed + ', ' + used + ' of ' + limit + ' ' + unit);
    section.classList.toggle('urgent', frame.status === 'spike');
    plot.classList.toggle('second', restarted);
    const x = (minute / last) * 900;
    const height = (tokens) => 180 - (tokens / trace.hourly) * 150;
    const y = height(frame.tokens);
    const joint = (900 * restart) / last;
    const corner = joint + ' ' + height(trace.frames[restart].tokens);
    const slowEnd = restarted ? corner : x + ' ' + y;
    byId('paceGhost').setAttribute('d', 'M0 180 L' + corner + ' L900 ' + height(trace.frames[last].tokens));
    byId('slowLine').setAttribute('d', 'M0 180 L' + slowEnd);
    byId('slowArea').setAttribute('d', 'M0 180 L' + slowEnd + ' V180 Z');
    byId('fastLine').setAttribute('d', restarted ? 'M' + corner + ' L' + x + ' ' + y : '');
    byId('fastArea').setAttribute(
      'd',
      restarted ? 'M' + corner + ' L' + x + ' ' + y + ' V180 H' + joint + ' Z' : '',
    );
    plot.style.setProperty('--needle', x / 9 + '%');
    plot.style.setProperty('--y', y / 1.8 + '%');

    const signal =
      minute === last && basis === 'fresh'
        ? 'Below the 3× spike threshold'
        : frame.state === 'reached'
          ? 'Hourly budget reached'
          : frame.status === 'spike'
            ? 'Rate spike detected'
            : minute === restart
              ? 'Run 1 complete'
              : restarted
                ? 'New session, same budget'
                : frame.status === 'learning' || minute === 0
                  ? 'Learning the usual pace'
                  : 'Steady usage';
    if (byId('paceSignal').textContent !== signal) byId('paceSignal').textContent = signal;
    byId('paceEvidence').textContent =
      frame.median !== null
        ? format(frame.recent) +
          ' ' +
          unit +
          ' in 5 min · ' +
          frame.multiple +
          '× the median of ' +
          format(frame.median) +
          '.'
        : 'The monitor needs three active periods before it reports a spike.';
    byId('jumpSpike').textContent =
      basis === 'fresh' ? 'See total →' : minute === trace.firstSpike ? 'See limit →' : 'First spike →';
  }

  function updatePlay() {
    const label =
      timer === undefined ? (position === last ? 'Replay both sessions' : 'Play sessions') : 'Pause sessions';
    play.setAttribute('aria-label', label);
    play.title = label;
    byId('paceGlyph').setAttribute(
      'd',
      timer === undefined ? 'M5 2L18 10 5 18Z' : 'M4 3h4v14H4zM12 3h4v14h-4z',
    );
  }
  function pause() {
    clearTimeout(timer);
    timer = undefined;
    updatePlay();
  }
  function seek(minute) {
    render(minute);
    pause();
  }
  function advance() {
    if (position === last) return pause();
    const delay =
      position === restart
        ? 1300
        : position === traces[basis].firstSpike
          ? 1650
          : position > restart
            ? 650
            : 104;
    timer = setTimeout(() => {
      render(position + 1);
      advance();
    }, delay);
    updatePlay();
  }
  play.onclick = () => {
    if (timer !== undefined) return pause();
    if (position === last) render(0);
    advance();
  };
  cursor.onpointerdown = pause;
  cursor.oninput = () => seek(Number(cursor.value));
  byId('jumpSpike').onclick = () => {
    if (basis === 'fresh') {
      basis = 'total';
      updateBasis();
      seek(last);
      return;
    }
    seek(position === traces[basis].firstSpike ? last : traces[basis].firstSpike);
  };
  byId('basisTotal').onclick = () => {
    basis = 'total';
    updateBasis();
  };
  byId('basisFresh').onclick = () => {
    basis = 'fresh';
    updateBasis();
  };
  for (const name of ['sample', 'live']) {
    byId(name + 'Mode').onclick = () => {
      mode = name;
      command();
    };
  }
  byId('paceCopy').onclick = () =>
    copy.write(byId('paceCopy'), byId('paceCommand'), mode === 'live' ? 'Live' : 'Sample');
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) pause();
  });
  observePlayer(plot, pause);
  seek(last);
  command();
}
initPace(model.pace);
