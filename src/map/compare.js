/**
 * Swipe between two dates of the same place.
 *
 * Two maps sit exactly on top of each other and move as one. The upper one is
 * cut off at the handle, so dragging it wipes from the older picture to the
 * newer one.
 */

import { el } from '../core/dom.js';

/** Makes two maps follow each other. Returns a function that separates them again. */
export function linkMaps(a, b) {
  let busy = false;
  const follow = (leader, follower) => () => {
    if (busy) return;
    busy = true;
    follower.jumpTo({
      center: leader.getCenter(),
      zoom: leader.getZoom(),
      bearing: leader.getBearing(),
      pitch: leader.getPitch(),
    });
    busy = false;
  };
  const fromA = follow(a, b);
  const fromB = follow(b, a);
  a.on('move', fromA);
  b.on('move', fromB);
  fromA();
  return () => {
    a.off('move', fromA);
    b.off('move', fromB);
  };
}

const KEYS = { ArrowLeft: -2, ArrowDown: -2, ArrowRight: 2, ArrowUp: 2, PageDown: -10, PageUp: 10 };

/** Where the handle goes after a key press, in percent, or null for keys it ignores. */
export function nextPosition(position, key) {
  if (key === 'Home') return 0;
  if (key === 'End') return 100;
  if (!Object.hasOwn(KEYS, key)) return null;
  return Math.min(100, Math.max(0, position + KEYS[key]));
}

export function createSwipe(stage, upper, { label, valueText }) {
  let position = 50;
  const handle = el('div', {
    class: 'swipe-handle',
    role: 'slider',
    tabindex: '0',
    'aria-label': label,
    'aria-valuemin': '0',
    'aria-valuemax': '100',
  });
  const bar = el('div', { class: 'swipe-bar' }, [handle]);
  stage.append(bar);

  const place = (percent) => {
    position = Math.min(100, Math.max(0, percent));
    bar.style.left = `${position}%`;
    upper.style.clipPath = `inset(0 0 0 ${position}%)`;
    handle.setAttribute('aria-valuenow', String(Math.round(position)));
    handle.setAttribute('aria-valuetext', valueText(Math.round(position)));
  };

  bar.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    handle.focus({ preventScroll: true });
    bar.setPointerCapture(event.pointerId);
    const box = stage.getBoundingClientRect();
    const move = (e) => place(((e.clientX - box.left) / box.width) * 100);
    const stop = () => {
      bar.removeEventListener('pointermove', move);
      bar.removeEventListener('pointerup', stop);
      bar.removeEventListener('pointercancel', stop);
    };
    bar.addEventListener('pointermove', move);
    bar.addEventListener('pointerup', stop);
    bar.addEventListener('pointercancel', stop);
  });
  handle.addEventListener('keydown', (event) => {
    const next = nextPosition(position, event.key);
    if (next === null) return;
    event.preventDefault();
    place(next);
  });

  place(position);
  return {
    place,
    remove() {
      bar.remove();
      upper.style.clipPath = '';
    },
  };
}
