// Shared k6 configuration. Thresholds are the acceptance criteria, not decoration:
// a run that misses them fails, and the report has to explain why.
import http from 'k6/http';
import { check } from 'k6';

export const BASE = __ENV.API_URL || 'http://127.0.0.1:3001';
export const TABLE_TOKEN = __ENV.TABLE_TOKEN || 'load-table-token';

export const thresholds = {
  // The product promise: the menu is usable on a phone on 4G (< 2 s to interactive).
  // On a load generator on the same network, p95 must be far below that.
  http_req_duration: ['p(95)<800', 'p(99)<1500'],
  http_req_failed: ['rate<0.01'],
};

/** Guest bootstrap + ordering, the two calls every table makes. */
export function guestFlow() {
  const menu = http.get(`${BASE}/t/${TABLE_TOKEN}/menu`, {
    headers: { 'X-Forwarded-For': `198.51.100.${__VU % 250}` },
  });
  check(menu, { 'menu 200': (r) => r.status === 200 });
  return menu;
}
