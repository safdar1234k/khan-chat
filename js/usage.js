// Token counting, cost and chart helpers. No page state lives here.
export const estimateTokens = text => Math.ceil((text || '').length / 4);

export function fmtTokens(n) {
  n = Math.round(n || 0);
  if (n < 1000) return String(n);
  if (n < 1e6) return `${(n / 1000).toFixed(n < 10000 ? 1 : 0)}k`;
  return `${(n / 1e6).toFixed(2)}M`;
}
export function fmtCost(c) {
  if (!c) return '$0';
  if (c < 0.0001) return '<$0.0001';
  return `$${c.toFixed(c < 0.01 ? 4 : c < 1 ? 3 : 2)}`;
}

export const priceKey = (provider, model) => `${provider}/${model}`;
// Prices are US dollars per million tokens. The user's own price wins over one the provider listed.
export const priceFor = (settings, provider, model) =>
  settings.prices?.[priceKey(provider, model)] || settings.listPrices?.[priceKey(provider, model)] || null;
export const costOf = (u, price) => (u.input * price.in + u.output * price.out) / 1e6;

const DAY = 864e5;
const startOfDay = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };

// ledger entries: { t, p: provider, m: model, i: input tokens, o: output tokens, e: 1 if estimated }
export function summarize(ledger, range, now = Date.now()) {
  const days = { today: 1, '7d': 7, '30d': 30 }[range];
  let start = 0;
  if (days) { const d = new Date(startOfDay(now)); d.setDate(d.getDate() - (days - 1)); start = d.getTime(); }
  const entries = ledger.filter(e => e.t >= start);

  let buckets, indexOf;
  if (range === 'today') {
    buckets = Array.from({ length: 24 }, (_, h) => ({ label: `${h}:00`, input: 0, output: 0 }));
    indexOf = t => new Date(t).getHours();
  } else if (days) {
    buckets = Array.from({ length: days }, (_, i) => {
      const d = new Date(start); d.setDate(d.getDate() + i);
      return { label: d.toLocaleDateString('en', { day: 'numeric', month: 'short' }), input: 0, output: 0 };
    });
    indexOf = t => Math.min(days - 1, Math.max(0, Math.round((startOfDay(t) - start) / DAY)));
  } else {
    const first = new Date(entries.length ? Math.min(...entries.map(e => e.t)) : now);
    const last = new Date(now);
    const months = Math.min(24, Math.max(1, (last.getFullYear() - first.getFullYear()) * 12 + last.getMonth() - first.getMonth() + 1));
    const base = new Date(last.getFullYear(), last.getMonth() - months + 1, 1);
    buckets = Array.from({ length: months }, (_, i) => ({
      label: new Date(base.getFullYear(), base.getMonth() + i, 1).toLocaleDateString('en', { month: 'short', year: '2-digit' }), input: 0, output: 0,
    }));
    indexOf = t => { const d = new Date(t); return Math.max(0, (d.getFullYear() - base.getFullYear()) * 12 + d.getMonth() - base.getMonth()); };
  }

  const total = { input: 0, output: 0, replies: 0, estimated: 0, images: 0 };
  const models = new Map();
  for (const e of entries) {
    const key = priceKey(e.p, e.m);
    const row = models.get(key) || { provider: e.p, model: e.m, input: 0, output: 0, replies: 0, images: 0 };
    if (e.g) { total.images += e.g; row.images += e.g; models.set(key, row); continue; }   // an image entry: counted by picture, not tokens
    total.input += e.i; total.output += e.o; total.replies++; total.estimated += e.e ? 1 : 0;
    const b = buckets[Math.min(buckets.length - 1, indexOf(e.t))];
    b.input += e.i; b.output += e.o;
    row.input += e.i; row.output += e.o; row.replies++;
    models.set(key, row);
  }
  return { ...total, buckets, models };
}

// Stacked bars: input at the bottom, output on top. Every value in the markup is a number or a label made here.
export function chartSVG(buckets) {
  const W = 640, H = 200, padX = 8, padTop = 8, padBottom = 22;
  const max = Math.max(1, ...buckets.map(b => b.input + b.output));
  const n = buckets.length, slot = (W - padX * 2) / n, bar = Math.max(2, slot * 0.7);
  const floor = H - padBottom, scale = (floor - padTop) / max, every = Math.ceil(n / 8);
  let out = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Tokens over time, input and output">`;
  out += `<line x1="${padX}" x2="${W - padX}" y1="${floor}" y2="${floor}"/>`;
  buckets.forEach((b, i) => {
    const x = (padX + i * slot + (slot - bar) / 2).toFixed(1);
    const hIn = b.input * scale, hOut = b.output * scale;
    const tip = `${b.label}: ${b.input.toLocaleString()} in, ${b.output.toLocaleString()} out`;
    out += `<g><title>${tip}</title>`;
    if (hIn > 0) out += `<rect class="bar-in" x="${x}" y="${(floor - hIn).toFixed(1)}" width="${bar.toFixed(1)}" height="${Math.max(1, hIn).toFixed(1)}" rx="2"/>`;
    if (hOut > 0) out += `<rect class="bar-out" x="${x}" y="${(floor - hIn - hOut).toFixed(1)}" width="${bar.toFixed(1)}" height="${Math.max(1, hOut).toFixed(1)}" rx="2"/>`;
    out += '</g>';
    if (i % every === 0) out += `<text x="${(+x + bar / 2).toFixed(1)}" y="${H - 7}" text-anchor="middle">${b.label}</text>`;
  });
  return `${out}</svg>`;
}
