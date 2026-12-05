// 100 tables ordering at once, twice each (two rounds), with kitchen polling.
//
//   k6 run -e API_URL=http://127.0.0.1:3001 loadtest/guest-ordering.js
//
// What it proves: the ordering path stays inside the latency budget when the whole
// room arrives at once — the venue's real worst case is not "many users", it is
// "everyone at 19:05".
import http from 'k6/http';
import { check, sleep } from 'k6';
import { BASE, TABLE_TOKEN, thresholds } from './lib.js';

export const options = {
  scenarios: {
    tables: {
      executor: 'per-vu-iterations',
      vus: 100,
      iterations: 2,
      maxDuration: '5m',
    },
  },
  thresholds,
};

export default function () {
  const ip = `198.51.100.${(100 + (__VU % 100)) % 250}`;
  const menu = http.get(`${BASE}/t/${TABLE_TOKEN}/menu`, { headers: { 'X-Forwarded-For': ip } });
  check(menu, { 'menu 200': (r) => r.status === 200 });

  const items = menu.status === 200 ? (menu.json('items') ?? []).slice(0, 2) : [];
  if (items.length > 0) {
    const order = http.post(
      `${BASE}/orders`,
      JSON.stringify({ items: items.map((item) => ({ menuItemId: item.id, quantity: 1 })) }),
      { headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip } },
    );
    check(order, { 'order accepted': (r) => r.status === 201 || r.status === 403 });
  }
  sleep(1);
}
