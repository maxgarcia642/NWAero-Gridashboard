/**
 * Puts two feeds that run on different clocks onto one timeline.
 *
 * Radar is a few minutes old and the satellite picture about half an hour old,
 * so each step carries both times and the screen always shows both. Neither is
 * ever passed off as being as fresh as the other.
 */

const MAX_CLOUD_AGE = 90 * 60_000;

/** The newest frame at or before a time, unless it is too old to belong there. */
function latestBefore(times, time, maxAge) {
  let best = null;
  for (const candidate of times) if (candidate <= time) best = candidate;
  return best !== null && time - best <= maxAge ? best : null;
}

/** @returns {{time:number, radar:number|null, cloud:number|null}[]} oldest first */
export function buildTimeline(radar, clouds, maxCloudAge = MAX_CLOUD_AGE) {
  const sorted = [...clouds].sort((a, b) => a - b);
  if (!radar.length) return sorted.map((time) => ({ time, radar: null, cloud: time }));
  return [...radar]
    .sort((a, b) => a - b)
    .map((time) => ({ time, radar: time, cloud: latestBefore(sorted, time, maxCloudAge) }));
}

/**
 * Steps through the timeline and pauses a little longer on the newest frame,
 * so it is clear where the loop ends.
 */
export function createPlayer({ onShow, onState, delay = 420, hold = 1600 }) {
  let count = 0;
  let index = 0;
  let timer = null;

  const show = (next, playing) => {
    index = next;
    onShow(index, playing);
  };
  const step = () => {
    show((index + 1) % count, true);
    timer = setTimeout(step, index === count - 1 ? hold : delay);
  };

  const player = {
    get index() {
      return index;
    },
    get playing() {
      return timer !== null;
    },
    /** Sets how many steps there are. A viewer on the newest step stays on the newest. */
    resize(next) {
      const atEnd = index >= count - 1;
      count = next;
      if (count < 2) player.pause();
      if (count) show(atEnd ? count - 1 : Math.min(index, count - 1), false);
    },
    seek(next) {
      player.pause();
      if (count) show(Math.max(0, Math.min(count - 1, next)), false);
    },
    play() {
      if (timer !== null || count < 2) return;
      timer = setTimeout(step, 0);
      onState?.(true);
    },
    pause() {
      if (timer === null) return;
      clearTimeout(timer);
      timer = null;
      onState?.(false);
    },
    toggle() {
      if (timer === null) player.play();
      else player.pause();
    },
  };
  return player;
}
