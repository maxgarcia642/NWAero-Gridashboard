/**
 * NWAero — alert tone.
 *
 * v1 hotlinked https://www.myinstants.com/media/sounds/quack_1.mp3 with
 * preload="auto" and crossorigin="anonymous". Three problems: it fetched
 * a third-party asset on every page load whether or not sound was ever
 * used; the crossorigin attribute made it fail outright unless that host
 * sent CORS headers, which it does not; and browser autoplay policy
 * blocked play() anyway until a user gesture had occurred.
 *
 * A synthesised tone has no network dependency, no CORS surface, no
 * licensing question, and weighs nothing.
 */

let context = null;

function ensureContext() {
  if (context) return context;
  const Ctor = window.AudioContext ?? window.webkitAudioContext;
  if (!Ctor) return null;
  context = new Ctor();
  return context;
}

/** Must be called from a user gesture to satisfy autoplay policy. */
export async function unlockAudio() {
  const ctx = ensureContext();
  if (ctx?.state === 'suspended') {
    try {
      await ctx.resume();
    } catch {
      /* user can retry */
    }
  }
  return audioReady();
}

/** Whether a tone would actually be heard right now. */
export function audioReady() {
  return context?.state === 'running';
}

/**
 * Two rising notes. For a tornado they repeat four times and are louder, so
 * the two cannot be confused from another room.
 */
export function playAlert({ urgent = false, volume = urgent ? 0.4 : 0.18 } = {}) {
  const ctx = ensureContext();
  if (ctx?.state !== 'running') return false;

  const now = ctx.currentTime;
  const master = ctx.createGain();
  master.gain.value = volume;
  master.connect(ctx.destination);

  const notes = Array.from({ length: urgent ? 4 : 1 }, () => [880, 1320]).flat();
  for (const [index, frequency] of notes.entries()) {
    const start = now + index * 0.2 + Math.floor(index / 2) * 0.25;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(frequency, start);
    // Ramped envelope; a bare start/stop produces an audible click.
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(1, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.18);
    osc.connect(gain).connect(master);
    osc.start(start);
    osc.stop(start + 0.2);
  }
  return true;
}
