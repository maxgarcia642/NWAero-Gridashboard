/**
 * Knows which squares of a map did not arrive, and asks for them again.
 *
 * The map asks for each square once. If that fails it leaves a hole until the
 * square goes out of view and comes back. A hole can mislead: in the radar it
 * looks just like dry weather, and in a dated photo the undated picture
 * underneath shows through.
 */

/** After this many failures in a row, only a new connection or the refresh button tries again. */
const TRIES = 5;

/**
 * @param {object} map
 * @param {() => void} onSettled called whenever everything has either arrived or failed
 * @param {(layer: string) => boolean} [isWanted] whether a layer is switched on right now
 */
export function watchGaps(map, onSettled, isWanted = () => true) {
  const failedTiles = new Map();
  const failedSources = new Set();
  const asking = new Set();
  const tries = new Map();

  map.on('error', ({ sourceId, tile }) => {
    if (!sourceId) return;
    if (tile) failedTiles.set(tile, sourceId);
    else failedSources.add(sourceId);
    // The map draws nothing new after a failure, so it would never notice that it is done.
    map.triggerRepaint();
  });

  map.on('idle', () => {
    asking.clear();
    for (const tile of failedTiles.keys()) if (!isHole(tile)) failedTiles.delete(tile);
    for (const source of tries.keys()) if (!has(source)) tries.delete(source);
    onSettled();
  });

  /** Out of view, a square has no users left. In view, it can still arrive late. */
  const isHole = (tile) => tile.uses > 0 && tile.state !== 'loaded';

  /** Whether part of a source is missing. While it is being asked for again, it still is. */
  function has(source) {
    if (asking.has(source)) return true;
    for (const [tile, from] of failedTiles) if (from === source && isHole(tile)) return true;
    return false;
  }

  /** Layers people can see. Frames of the radar loop wait their turn with no opacity. */
  const layersOf = (source) =>
    map
      .getStyle()
      .layers.filter(
        (layer) =>
          layer.source === source &&
          layer.layout?.visibility !== 'none' &&
          layer.paint?.['raster-opacity'] !== 0,
      )
      .map(({ id }) => id);

  function askAgain(source) {
    const layers = layersOf(source);
    if (!layers.length) return;
    asking.add(source);
    tries.set(source, (tries.get(source) ?? 0) + 1);
    // Out of sight for a single frame, the map lets go of the holes and keeps what did arrive.
    // Its own refreshTiles() would try to draw a square that has never had a picture, and stop.
    const show = (visibility, ids) => {
      for (const id of ids) {
        if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visibility);
      }
    };
    show('none', layers);
    // The next frame can be a long time coming in a tab that is out of sight.
    // A layer that was switched off in the meantime stays off.
    map.once('render', () =>
      show(
        'visible',
        layers.filter((id) => isWanted(id)),
      ),
    );
  }

  return {
    has,

    /**
     * Asks for everything on screen that is missing.
     * @param {{ anew?: boolean }} [options] anew forgets how often that has failed before
     */
    retry({ anew = false } = {}) {
      if (anew) tries.clear();
      for (const source of new Set(failedTiles.values())) {
        const again = has(source) && !asking.has(source) && (tries.get(source) ?? 0) < TRIES;
        if (again) askAgain(source);
      }
      // A source whose own description failed has no squares at all until it is read again.
      for (const id of failedSources) {
        const source = map.getSource(id);
        failedSources.delete(id);
        if (source?.url) source.setUrl(source.url);
      }
    },
  };
}
