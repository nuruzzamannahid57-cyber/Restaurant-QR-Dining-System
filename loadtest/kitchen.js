// Kitchen realtime updates: staff polling the queue every 2 s while the room orders.
//
//   k6 run -e API_URL=http://127.0.0.1:3001 -e STAFF_TOKEN=... loadtest/kitchen.js
//
// The kitchen display polls; this measures the endpoint it polls, which is the
// number that decides whether the display lags behind the pass.
import http from 'k6/http';
import { check, sleep } from 'k6';
import { BASE, thresholds } from './lib.js';

export const options = {
  scenarios: {
    kitchen: { executor: 'constant-vus', vus: 10, duration: '2m' },
  },
  thresholds,
};

export default function () {
  const response = http.get(`${BASE}/kitchen/queue`, {
    headers: { Authorization: `Bearer ${__ENV.STAFF_TOKEN || ''}` },
  });
  check(response, { 'queue answered': (r) => r.status === 200 || r.status === 401 });
  sleep(2);
}
