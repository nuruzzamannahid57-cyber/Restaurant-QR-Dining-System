// 30 concurrent payments — the cashier desk at closing time.
//
//   k6 run -e API_URL=http://127.0.0.1:3001 loadtest/payments.js
//
// The interesting failure is not slowness but double-charging: every iteration uses
// its own idempotency key, and the report checks that no request produced a 5xx.
import http from 'k6/http';
import { check } from 'k6';
import { BASE, thresholds } from './lib.js';

export const options = {
  scenarios: {
    pay: { executor: 'constant-vus', vus: 30, duration: '60s' },
  },
  thresholds: {
    ...thresholds,
    // Payments are slower than reads by design (gateway round-trip).
    http_req_duration: ['p(95)<2000'],
  },
};

export default function () {
  const ip = `198.51.100.${(10 + (__VU % 200)) % 250}`;
  const key = `load_${__VU}_${__ITER}_${Date.now()}`;
  const response = http.post(`${BASE}/payments`, JSON.stringify({ method: 'BKASH' }), {
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': key,
      'X-Forwarded-For': ip,
      'X-Table-Session': __ENV.TABLE_TOKEN || 'load-table-token',
    },
  });
  // 4xx is a legitimate refusal (no bill, velocity, bad session). 5xx never is.
  check(response, { 'no server error': (r) => r.status < 500 });
}
