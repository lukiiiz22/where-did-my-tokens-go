function observePlayer(section, pause) {
  if (!('IntersectionObserver' in window)) return;
  new IntersectionObserver(
    ([entry]) => {
      if (entry.intersectionRatio < 0.1) pause();
    },
    { threshold: 0.1 },
  ).observe(section);
}

function initReplay(replay, steps) {
  const { totals, alert } = replay;
  const count = steps.length;
  const sizes = steps.map((step) => step.size);
  const max = Math.max(...sizes);
  const range = byId('cursor');
  const stage = byId('replay');
  const play = byId('play');
  const flag = byId('alertStep');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const number = new Intl.NumberFormat('en-US');
  const bars = sizes.map((size) => {
    const bar = document.createElement('span');
    bar.style.height = (100 * size) / max + '%';
    byId('bars').append(bar);
    return bar;
  });
  const center = (result) => ((result - 0.5) * 100) / count + '%';
  byId('marker').style.left = center(alert.result);
  byId('marker').firstElementChild.textContent = '#' + alert.result;
  range.max = count;
  let timer;
  let result;
  let flagged;

  function render(n) {
    const active = n >= alert.result;
    result = n;
    range.value = n;
    range.setAttribute(
      'aria-valuetext',
      'Result ' +
        n +
        ' of ' +
        count +
        ', ' +
        sizes[n - 1] +
        ' distinct long lines, ' +
        number.format(totals[n - 1]) +
        ' tokens so far',
    );
    byId('position').textContent = '#' + n + ' of ' + count + ' · ' + sizes[n - 1] + ' lines';
    byId('tokens').textContent = number.format(totals[n - 1]);
    byId('timeline').style.setProperty('--playhead', center(n));
    bars.forEach((bar, i) => {
      bar.classList.toggle('played', i < n);
      bar.classList.toggle('repeated', active && i >= alert.start - 1 && i < n);
    });
    // Announce the change in evidence once, not each tick of the token counter.
    if (flagged !== active) {
      flagged = active;
      stage.classList.toggle('alert', active);
      byId('signalTitle').textContent = active
        ? 'Possible loop every ' + alert.period + ' results'
        : 'Watching for repeated output';
      byId('signalText').textContent = active
        ? 'Results #' +
          alert.start +
          '–' +
          alert.result +
          ' form three passes. Check JSONL lines ' +
          alert.firstLine +
          ' and ' +
          alert.matchLine +
          ' for progress.'
        : 'The detector compares the text of each result with earlier ones.';
    }
  }

  function transport(running) {
    const label = running ? 'Pause' : result === count ? 'Replay' : 'Play';
    play.setAttribute('aria-label', label);
    play.title = label;
    byId('playGlyph').setAttribute('d', running ? 'M4 3h4v14H4zM12 3h4v14h-4z' : 'M5 2L18 10 5 18Z');
  }
  function pause() {
    clearTimeout(timer);
    timer = undefined;
    transport(false);
  }
  function schedule() {
    if (result === count) return pause();
    // Hold on the first alert so the evidence can be read at the threshold.
    timer = setTimeout(
      () => {
        render(result + 1);
        schedule();
      },
      result === alert.result ? 2020 : 220,
    );
  }
  function start() {
    if (result === count) render(1);
    transport(true);
    schedule();
  }
  function seek(n) {
    render(n);
    pause();
  }
  play.onclick = () => (timer === undefined ? start() : pause());
  range.onpointerdown = pause;
  range.oninput = () => seek(Number(range.value));
  flag.onclick = () => seek(alert.result);
  flag.setAttribute('aria-label', 'Jump to the first alert at result ' + alert.result);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) pause();
  });
  motion.addEventListener('change', () => {
    if (motion.matches) pause();
  });
  observePlayer(byId('timeline'), pause);
  if (motion.matches || window.location.hash !== '#replay' || document.hidden) seek(alert.result);
  else {
    render(1);
    start();
  }
}

function commandFeedback(status) {
  let reset;
  let request = 0;
  let last;
  function clear() {
    request++;
    clearTimeout(reset);
    if (last) {
      last.querySelector('span').textContent = 'Copy';
      last.classList.remove('copied');
    }
    status.textContent = '';
    status.classList.remove('manual');
  }
  async function write(button, code, label) {
    clear();
    last = button;
    const current = request;
    try {
      await navigator.clipboard.writeText(code.textContent);
      if (current !== request) return;
      button.querySelector('span').textContent = 'Copied';
      button.classList.add('copied');
      status.textContent = label + ' command copied.';
      reset = setTimeout(clear, 3500);
    } catch {
      if (current !== request) return;
      const selection = window.getSelection?.();
      const range = document.createRange();
      range.selectNodeContents(code);
      selection?.removeAllRanges();
      selection?.addRange(range);
      status.textContent =
        selection?.toString() === code.textContent
          ? label + ' command selected. Copy it manually.'
          : 'Select and copy the ' + label + ' command manually.';
      status.classList.add('manual');
      status.scrollIntoView({ block: 'nearest' });
    }
  }
  return { clear, write };
}

function initCommands() {
  const copy = commandFeedback(byId('copyStatus'));
  const rows = document.querySelectorAll('.command');
  let preview = rows[0];
  preview.classList.add('active');
  for (const row of rows) {
    const button = row.querySelector('button');
    button.onclick = () => {
      preview.classList.remove('active');
      preview = row;
      preview.classList.add('active');
      return copy.write(button, row.querySelector('code'), row.querySelector('strong').textContent);
    };
  }
}

initReplay(model.replay, model.periodic.steps);
initCommands();
