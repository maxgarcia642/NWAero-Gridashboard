/**
 * The demand curve, drawn as plain SVG. One series of 48 points does not
 * justify a charting library.
 *
 * Point at it, touch it, or use the arrow keys to read any hour.
 */

import { el, svg } from '../core/dom.js';
import { fmt } from '../core/util.js';
import { weekdayHour } from '../i18n/format.js';
import { t } from '../i18n/index.js';

const HEIGHT = 150;
const MARGIN = { top: 12, right: 10, bottom: 22, left: 30 };

/** Round axis values that enclose the data, for example 28, 32, 36, 40. */
export function axisTicks(low, high) {
  const step = [0.5, 1, 2, 5, 10, 20].find((size) => (high - low) / size <= 3) ?? 50;
  const from = Math.floor(low / step) * step;
  const to = Math.max(Math.ceil(high / step) * step, from + step);
  const ticks = [];
  for (let value = from; value <= to + step / 1000; value += step) ticks.push(value);
  return ticks;
}

const HOUR = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago',
  hour: 'numeric',
  hourCycle: 'h23',
});

/** The points at noon and midnight Central, which is where labels help most. */
export function hourMarks(series, every = 12) {
  return series.filter(({ time }) => Number(HOUR.format(time)) % every === 0);
}

export function demandChart(series) {
  const values = series.map(({ gigawatts }) => gigawatts);
  const low = Math.min(...values);
  const high = Math.max(...values);

  const host = el('div', {
    class: 'grid-chart',
    role: 'slider',
    tabindex: '0',
    'aria-label': t('grid.chart', { low: fmt(low, 1), high: fmt(high, 1) }),
    'aria-valuemin': '0',
    'aria-valuemax': String(series.length - 1),
  });
  if (series.length < 2) return host;

  let at = series.length - 1;
  let geometry = null;
  let cursor = null;
  const tip = el('p', { class: 'grid-tip', 'aria-hidden': 'true', hidden: true });

  function draw(width) {
    const ticks = axisTicks(low, high);
    const right = width - MARGIN.right;
    const bottom = HEIGHT - MARGIN.bottom;
    const start = series[0].time;
    const span = series.at(-1).time - start;
    const x = (time) => MARGIN.left + ((time - start) / span) * (right - MARGIN.left);
    const y = (value) =>
      bottom - ((value - ticks[0]) / (ticks.at(-1) - ticks[0])) * (bottom - MARGIN.top);
    geometry = { x, y, width };

    const grid = ticks.flatMap((tick) => [
      svg('line', { class: 'grid-rule', x1: MARGIN.left, x2: right, y1: y(tick), y2: y(tick) }),
      label(MARGIN.left - 6, y(tick) + 4, 'end', String(tick)),
    ]);
    const every = width < 340 ? 24 : 12;
    const hours = hourMarks(series, every)
      .filter(({ time }) => x(time) > MARGIN.left + 24 && x(time) < right - 24)
      .map(({ time }) => label(x(time), HEIGHT - 6, 'middle', weekdayHour(time)));

    const path = series
      .map(
        ({ time, gigawatts }, i) =>
          `${i ? 'L' : 'M'}${x(time).toFixed(1)} ${y(gigawatts).toFixed(1)}`,
      )
      .join('');
    const last = series.at(-1);
    cursor = svg('g', { class: 'grid-cursor' }, [
      svg('line', { y1: MARGIN.top, y2: bottom, x1: 0, x2: 0 }),
      svg('circle', { r: 5, cx: 0, cy: 0 }),
    ]);
    cursor.style.display = 'none';

    const picture = svg(
      'svg',
      { width, height: HEIGHT, viewBox: `0 0 ${width} ${HEIGHT}`, 'aria-hidden': 'true' },
      [
        ...grid,
        ...hours,
        svg('path', { class: 'grid-line', d: path }),
        svg('circle', { class: 'grid-end', r: 5, cx: x(last.time), cy: y(last.gigawatts) }),
        cursor,
      ],
    );
    host.replaceChildren(picture, tip);
  }

  function label(x, y, anchor, text) {
    const node = svg('text', { class: 'grid-label', x, y, 'text-anchor': anchor });
    node.textContent = text;
    return node;
  }

  function describe() {
    const { time, gigawatts } = series[at];
    host.setAttribute('aria-valuenow', String(at));
    host.setAttribute(
      'aria-valuetext',
      `${weekdayHour(time)}, ${t('grid.point', { value: fmt(gigawatts, 1) })}`,
    );
  }

  function point(index) {
    at = Math.min(series.length - 1, Math.max(0, index));
    describe();
    const { time, gigawatts } = series[at];
    const x = geometry.x(time);
    cursor.style.display = '';
    cursor.setAttribute('transform', `translate(${x} 0)`);
    cursor.lastElementChild.setAttribute('cy', String(geometry.y(gigawatts)));
    tip.textContent = `${t('grid.point', { value: fmt(gigawatts, 1) })} · ${weekdayHour(time)}`;
    tip.hidden = false;
    // Kept inside the chart, on whichever side has room.
    tip.style.left = `${Math.min(geometry.width - 70, Math.max(70, x))}px`;
  }

  function leave() {
    cursor.style.display = 'none';
    tip.hidden = true;
    at = series.length - 1;
    describe();
  }

  /** The reading closest to a time. */
  const nearest = (time) =>
    series.reduce(
      (best, reading, i) =>
        Math.abs(reading.time - time) < Math.abs(series[best].time - time) ? i : best,
      0,
    );

  const follow = (event) => {
    const box = host.getBoundingClientRect();
    const part =
      (event.clientX - box.left - MARGIN.left) / (box.width - MARGIN.left - MARGIN.right);
    // The line is drawn by time, and an hour that nobody reported leaves a gap
    // in the list. So the pointer picks by time too, not by place in the list.
    const [first, last] = [series[0].time, series.at(-1).time];
    point(nearest(first + part * (last - first)));
  };
  host.addEventListener('pointermove', follow);
  host.addEventListener('pointerdown', follow);
  host.addEventListener('pointerleave', leave);
  host.addEventListener('blur', leave);
  host.addEventListener('keydown', (event) => {
    const next = {
      ArrowLeft: at - 1,
      ArrowDown: at - 1,
      ArrowRight: at + 1,
      ArrowUp: at + 1,
      Home: 0,
      End: series.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    point(next);
  });

  draw(340);
  describe();
  if (globalThis.ResizeObserver) {
    // Drawn at its real width, so text stays the same size on every screen.
    new ResizeObserver(([{ contentRect }]) => {
      const width = Math.round(contentRect.width);
      if (width > 0 && width !== geometry.width) draw(width);
    }).observe(host);
  }
  return host;
}
