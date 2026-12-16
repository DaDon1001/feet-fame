/** Datums- und Statistikfunktionen. Alle Tage sind Kalendertage in der Zeitzone STATS_TZ. */
export const METRICS = ["views", "likes", "comments", "shares", "gain"];

export function dateKey(date, tz) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

export function shift(key, n) {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export function daysBetween(a, b) {
  const t = (k) => Date.UTC(...k.split("-").map((v, i) => (i === 1 ? Number(v) - 1 : Number(v))));
  return Math.round((t(b) - t(a)) / 86400000);
}

/** n volle Tage, ältester zuerst, der letzte ist gestern (heute ist noch unvollständig). */
export function lastDays(n, tz, now = new Date()) {
  const today = dateKey(now, tz);
  return Array.from({ length: n }, (_, i) => shift(today, -(n - i)));
}

const sumDays = (daily, keys) => {
  const t = { views: 0, likes: 0, comments: 0, shares: 0, gain: 0 };
  for (const k of keys) for (const m of METRICS) t[m] += daily[k]?.[m] || 0;
  return t;
};

/** Baut die Antwort für GET /stats. */
export function aggregate({ store, platforms, ids, range, tz, now = new Date() }) {
  const keys = lastDays(2 * range, tz, now);
  const prevKeys = keys.slice(0, range), curKeys = keys.slice(range);
  const rows = {};
  for (const id of ids) {
    const daily = store.data.daily[id] || {};
    const snaps = store.data.snapshots[id] || {};
    const latest = Object.keys(snaps).sort().pop();
    rows[id] = {
      cur: sumDays(daily, curKeys),
      prev: sumDays(daily, prevKeys),
      followers: latest ? snaps[latest].followers || 0 : 0,
      days: keys.filter((k) => daily[k]).length,
      missing: platforms[id]?.missing || [],
      unavailable: !!platforms[id]?.statsUnavailable
    };
  }
  const seriesKeys = range === 1 ? lastDays(7, tz, now) : curKeys;
  const series = seriesKeys.map((k) => ({
    label: `${k.slice(8)}.${k.slice(5, 7)}.`,
    vals: Object.fromEntries(ids.map((id) => [id, store.data.daily[id]?.[k]?.views || 0]))
  }));
  return { rows, series, windowDays: 2 * range };
}

/**
 * Holt neue Zahlen für ein Konto und legt sie im Speicher ab.
 * - Plattformen mit Tagesverlauf (fetchDaily): fehlende Tage der letzten 56 nachladen.
 * - Plattformen mit Gesamtzahlen (fetchTotals): täglich ein Schnappschuss, Tageswerte aus der Differenz.
 */
export async function collectAccount({ id, platform, ctx, store, tz, now = new Date() }) {
  const today = dateKey(now, tz);
  const daily = (store.data.daily[id] ||= {});
  const snaps = (store.data.snapshots[id] ||= {});
  let gainFromApi = false;

  if (platform.fetchDaily) {
    const want = lastDays(56, tz, now);
    const refetch = want.slice(-3); // die letzten Tage werden von den Plattformen oft nachträglich korrigiert
    const need = want.filter((k) => !daily[k] || refetch.includes(k));
    const rows = await platform.fetchDaily(ctx, need[0], want[want.length - 1], { skip: (k) => !need.includes(k) });
    for (const r of rows) {
      const cur = (daily[r.date] ||= {});
      for (const m of METRICS) if (r[m] !== undefined) cur[m] = r[m];
      if (r.gain !== undefined) gainFromApi = true;
    }
  }

  if (platform.fetchTotals) {
    const totals = await platform.fetchTotals(ctx);
    const prevDate = Object.keys(snaps).filter((k) => k < today).sort().pop();
    const prev = prevDate && snaps[prevDate];
    snaps[today] = { ...totals };
    if (prev) {
      const gap = daysBetween(prevDate, today);
      const dates = Array.from({ length: gap }, (_, i) => shift(prevDate, i));
      const derive = platform.fetchDaily ? [] : ["views", "likes", "comments", "shares"];
      const spread = (metric, diff) => {
        const each = Math.round(diff / gap);
        for (const d of dates) (daily[d] ||= {})[metric] = each;
      };
      for (const m of derive) {
        if (totals[m] !== undefined && prev[m] !== undefined) spread(m, Math.max(0, totals[m] - prev[m]));
      }
      if (!gainFromApi && totals.followers !== undefined && prev.followers !== undefined) {
        spread("gain", totals.followers - prev.followers);
      }
    }
    for (const k of Object.keys(snaps)) if (daysBetween(k, today) > 120) delete snaps[k];
  }
  for (const k of Object.keys(daily)) if (daysBetween(k, today) > 120) delete daily[k];
  await store.save();
}
