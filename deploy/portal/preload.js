export function shouldWarm(connection = {}, visibilityState = 'visible') {
  if (visibilityState !== 'visible') {
    return false;
  }
  if (connection.saveData) {
    return false;
  }
  return !['slow-2g', '2g', '3g'].includes(connection.effectiveType);
}

function readAttribute(tag, name) {
  const match = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  if (!match) {
    return null;
  }
  const value = match[1] || match[2] || match[3];
  return value || null;
}

function resolveAsset(rawUrl, base, origin) {
  if (!rawUrl) {
    return null;
  }
  try {
    const url = new URL(rawUrl, base);
    return url.origin === origin ? url.href : null;
  } catch {
    return null;
  }
}

export function extractAssets(html, pageUrl, origin = new URL(pageUrl).origin, limit = 20, includePreloads = false) {
  const base = new URL(pageUrl);
  const assets = [];
  const seen = new Set();
  const tagPattern = /<(script|link)\b[^>]*>/gi;
  let match;
  while ((match = tagPattern.exec(html))) {
    const tag = match[0];
    const name = match[1].toLowerCase();
    if (name === 'script') {
      const src = resolveAsset(readAttribute(tag, 'src'), base, origin);
      if (src && !seen.has(src)) {
        seen.add(src);
        assets.push({ url: src, as: 'script' });
      }
      continue;
    }
    const rel = (readAttribute(tag, 'rel') || '').toLowerCase().split(/\s+/);
    const href = resolveAsset(readAttribute(tag, 'href'), base, origin);
    if (!href || seen.has(href)) {
      continue;
    }
    if (rel.includes('stylesheet')) {
      seen.add(href);
      assets.push({ url: href, as: 'style' });
    } else if (rel.includes('modulepreload')) {
      seen.add(href);
      assets.push({ url: href, as: 'script' });
    } else if (includePreloads && rel.includes('preload') && (readAttribute(tag, 'as') || '').toLowerCase() === 'fetch') {
      seen.add(href);
      assets.push({ url: href, as: 'fetch' });
    }
    if (assets.length >= limit) {
      break;
    }
  }
  return assets.slice(0, limit);
}

export function createWarmer({
  document,
  location,
  fetchImpl = (...args) => fetch(...args),
  getGames = () => [],
  setTimer = (callback, delay) => setTimeout(callback, delay),
  idleCallback = null,
  connection = {},
  stagger = 1200,
  useFetchForAssets = false,
  allowDeepAssets = false,
} = {}) {
  const prefetched = new Set();
  const warmed = new Set();
  let started = false;

  function prefetch(url, as) {
    if (prefetched.has(url)) {
      return;
    }
    prefetched.add(url);
    if (useFetchForAssets) {
      Promise.resolve(fetchImpl(url, { credentials: 'omit', cache: 'force-cache' }))
        .then((response) => {
          if (response && typeof response.arrayBuffer === 'function') {
            response.arrayBuffer().catch(() => {});
          }
        })
        .catch(() => {});
      return;
    }
    const link = document.createElement('link');
    link.rel = 'prefetch';
    link.href = url;
    if (as) {
      link.as = as;
    }
    document.head.appendChild(link);
  }

  async function warm(game) {
    if (!game || game.external) {
      return false;
    }
    if (warmed.has(game.id)) {
      return true;
    }
    let base;
    try {
      base = new URL(game.url, location.href);
    } catch {
      return false;
    }
    if (base.origin !== location.origin) {
      return false;
    }
    warmed.add(game.id);
    try {
      const response = await fetchImpl(base.href, { credentials: 'omit', cache: 'no-store' });
      if (!response.ok) {
        warmed.delete(game.id);
        return false;
      }
      const assets = extractAssets(
        await response.text(),
        base.href,
        location.origin,
        20,
        allowDeepAssets && Boolean(game.warmDeep),
      );
      for (const asset of assets) {
        if (asset.as !== 'fetch') {
          prefetch(asset.url, asset.as);
        }
      }
      for (const asset of assets) {
        if (asset.as === 'fetch') {
          prefetch(asset.url, asset.as);
        }
      }
      if (allowDeepAssets && game.warmDeep && Array.isArray(game.warmAssets)) {
        for (const asset of game.warmAssets) {
          try {
            const url = new URL(asset, location.href);
            if (url.origin === location.origin) {
              prefetch(url.href, 'fetch');
            }
          } catch {
            // 忽略无效地址
          }
        }
      }
      return true;
    } catch {
      warmed.delete(game.id);
      return false;
    }
  }

  function schedule() {
    if (started) {
      return false;
    }
    started = true;
    if (!shouldWarm(connection, document.visibilityState || 'visible')) {
      return false;
    }
    const run = () => {
      if ((document.visibilityState || 'visible') !== 'visible') {
        return;
      }
      const games = [...getGames()].sort((a, b) => (b.warmPriority || 0) - (a.warmPriority || 0));
      games.forEach((game, index) => {
        setTimer(() => warm(game), index * stagger);
      });
    };
    if (idleCallback) {
      idleCallback(run);
    } else {
      setTimer(run, 1800);
    }
    return true;
  }

  return { warm, schedule, prefetched, warmed };
}
