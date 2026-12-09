/** Tiny fetch wrapper for the /api endpoints. Throws Error(message) on failure. */
async function req(path, opts = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = { error: text }; }
  if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
  return data;
}

export const api = {
  // No getState: there is no public listing of events. Guests reach an
  // event only through its own share-token link (getPublicEvent), and
  // admins list only their own events (listAdminEvents, by email).
  getPublicEvent: (token) => req(`/api/public-event?token=${encodeURIComponent(token)}`),
  reserve: (body) => req('/api/reserve', { method: 'POST', body: JSON.stringify(body) }),

  createEvent: (body) => req('/api/events', { method: 'POST', body: JSON.stringify(body) }),
  listAdminEvents: (email) => req(`/api/admin/events?creatorEmail=${encodeURIComponent(email)}`),
  listCopyable: (email) => req(`/api/admin/copyable-events?creatorEmail=${encodeURIComponent(email)}`),
  verifyPin: (id, pin) => req(`/api/admin/events/${id}/verify-pin`, { method: 'POST', body: JSON.stringify({ pin }) }),
  getAdminEvent: (id, pin) => req(`/api/admin/events/${id}?pin=${encodeURIComponent(pin)}`),
  updateEvent: (id, body) => req(`/api/admin/events/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteEvent: (id, pin) => req(`/api/admin/events/${id}`, { method: 'DELETE', body: JSON.stringify({ pin }) }),
  setReleased: (id, pin, released) =>
    req(`/api/admin/events/${id}/release`, { method: 'POST', body: JSON.stringify({ pin, released }) }),
  addDish: (id, pin, body) =>
    req(`/api/admin/events/${id}/dishes`, { method: 'POST', body: JSON.stringify({ pin, ...body }) }),
  updateDish: (dishId, pin, body) =>
    req(`/api/admin/dishes/${dishId}`, { method: 'PATCH', body: JSON.stringify({ pin, ...body }) }),
  deleteDish: (dishId, pin) =>
    req(`/api/admin/dishes/${dishId}`, { method: 'DELETE', body: JSON.stringify({ pin }) }),
  copyMenu: (id, pin, fromEventId) =>
    req(`/api/admin/events/${id}/copy-menu`, { method: 'POST', body: JSON.stringify({ pin, fromEventId }) }),
  getSignupSheet: (id, pin) =>
    req(`/api/admin/events/${id}/signup-sheet?pin=${encodeURIComponent(pin)}`),
  signupSheetPdfUrl: (id, pin) =>
    `/api/admin/events/${id}/signup-sheet.pdf?pin=${encodeURIComponent(pin)}`,
  clearReservation: (reservationId, eventId, pin) =>
    req(`/api/admin/reservations/${reservationId}/clear`, {
      method: 'POST',
      body: JSON.stringify({ eventId, pin }),
    }),
  preassign: (id, pin, body) =>
    req(`/api/admin/events/${id}/preassign`, { method: 'POST', body: JSON.stringify({ pin, ...body }) }),
};

/** Balloon colors, one per dish (by dish index). */
export const DISH_COLORS = ['#e63946', '#2a9d8f', '#f4a261', '#4361ee', '#9b5de5', '#f15bb5', '#00b4d8', '#ef476f'];

export function dishColor(dishes, dishId) {
  const idx = dishes.findIndex((d) => d.id === dishId);
  return DISH_COLORS[Math.max(0, idx) % DISH_COLORS.length];
}

/**
 * Per-dish float speed. `rise` is the visible rise time in seconds —
 * how long a balloon takes to float from the bottom of the sky to the
 * top. Normal is a gentle 13–20s; fast is 3.75–5.75s; very fast
 * (1.7–2.9s) is much tougher to shoot. `wander` is the
 * sideways-zigzag pace in seconds (one half of a back-and-forth
 * sway): normal 2.6–4.6s, fast 0.85–1.45s, very fast 0.45–0.85s.
 * (The app also bobs each balloon up and down at a per-speed pace;
 * the standalone has no bob animation, so that pace has no
 * counterpart here.)
 */
export const FLOAT_SPEEDS = [
  { value: 'normal', label: 'Normal', rise: [13, 20], wander: [2.6, 4.6] },
  { value: 'fast', label: 'Fast', rise: [3.75, 5.75], wander: [0.85, 1.45] },
  { value: 'very_fast', label: 'Very fast', rise: [1.7, 2.9], wander: [0.45, 0.85] },
];

export function floatSpeedLabel(speed) {
  const s = FLOAT_SPEEDS.find((f) => f.value === speed);
  return s ? s.label : 'Normal';
}

/** Visible rise-time range [min, max] seconds for a dish's float speed. */
export function riseRangeFor(speed) {
  const s = FLOAT_SPEEDS.find((f) => f.value === speed);
  return s ? s.rise : [13, 20];
}

/** Sideways-zigzag pace [min, max] seconds for a dish's float speed. */
export function wanderRangeFor(speed) {
  const s = FLOAT_SPEEDS.find((f) => f.value === speed);
  return s ? s.wander : [2.6, 4.6];
}

/**
 * Sign-up times are shown to the minute — precise enough to settle who
 * signed up when, without seconds noise. The underlying record
 * (reservations.created_at in the database) keeps full precision.
 * Handles both the Postgres ISO timestamp and the SQLite fallback's
 * 'YYYY-MM-DD HH:MM:SS' (UTC) string.
 */
export function formatSignUpTime(value) {
  if (!value) return '';
  let s = String(value);
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(s)) s = s.replace(' ', 'T') + 'Z';
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s;
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}
