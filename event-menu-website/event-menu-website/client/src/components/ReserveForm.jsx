import { useState } from 'react';
import { api, dishColor, formatSignUpTime } from '../api';

/**
 * Reservation form opened when the cannon pops a balloon.
 * Always shows a banner with the dish's color, name, description and
 * servings left, then name + phone (required — it identifies the guest)
 * + email (optional) and a Confirm button. A guest may sign up for up
 * to the event's servings-per-person servings across all dishes.
 */
export default function ReserveForm({ eventId, dish, dishes, servingsPerPerson, onClose, onBooked }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  // The sign-up time the database recorded for this reservation
  // (reservations.created_at) — shown in the confirmation below, so
  // the guest sees exactly when they signed up.
  const [signedUpAt, setSignedUpAt] = useState(null);

  const limit = Math.max(1, Number(servingsPerPerson) || 1);

  async function submit(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await api.reserve({ eventId, dishId: dish.id, name, email, phone });
      if (res && res.reservation) setSignedUpAt(res.reservation.created_at || null);
      setDone(true);
      if (onBooked) onBooked();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const color = dishColor(dishes, dish.id);

  if (done) {
    // The confirmation pops up right here, where the sign-up form
    // just was — the guest fired the cannon and filled in the form
    // down here, next to the balloons, so this is where they're
    // looking. It names the exact sign-up time the database recorded,
    // matching the admin's sign-up sheet.
    return (
      <div className="reserve-form success" role="status" id="reserve-form">
        <h3>You&apos;re booked for {dish.name} — see you there!</h3>
        <p>
          We saved one serving of {dish.name} for {name} ({phone}
          {email ? ` · ${email}` : ''}).
        </p>
        {signedUpAt && (
          <p>Signed up {formatSignUpTime(signedUpAt)}.</p>
        )}
        <button type="button" onClick={onClose}>
          Done
        </button>
      </div>
    );
  }

  return (
    <form className="reserve-form" id="reserve-form" onSubmit={submit}>
      <div className="dish-banner">
        <span className="dish-swatch" style={{ background: color }} aria-hidden="true" />
        <div>
          <h2>{dish.name}</h2>
          {dish.description && <p className="dish-desc">{dish.description}</p>}
          <p className="servings-left">
            {dish.remaining} of {dish.total_servings} servings left
          </p>
        </div>
      </div>

      <label>
        Your name
        <input
          type="text"
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Your full name"
          autoComplete="name"
        />
      </label>
      <label>
        Email (optional)
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@example.com"
          autoComplete="email"
        />
      </label>
      <label>
        Phone (required — this identifies you for the servings limit)
        <input
          type="tel"
          required
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          placeholder="(555) 123-4567"
          autoComplete="tel"
        />
      </label>
      <p className="fine-print">
        {limit === 1
          ? 'One serving per person at this event.'
          : `Up to ${limit} servings per person at this event (across all dishes).`}
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="form-actions">
        <button type="submit" disabled={busy}>
          {busy ? 'Reserving…' : 'Confirm reservation'}
        </button>
        <button type="button" className="secondary" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}
