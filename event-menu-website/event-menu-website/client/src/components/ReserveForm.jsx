import { useState } from 'react';
import { api, dishColor } from '../api';

/**
 * Reservation form opened when the cannon pops a balloon.
 * Always shows a banner with the dish's color, name, description and
 * servings left, then name + phone (required — it identifies the guest)
 * + email (optional) and a Confirm button. A guest may sign up for up
 * to the event's servings-per-person servings across all dishes.
 *
 * onDone(dishName, signedUpAt) is called when the form finishes: with
 * the dish's name and the sign-up time the database recorded on a
 * successful reservation, or with ('', null) on cancel. The parent
 * clears the sign-up completely on either — form closed, balloon
 * unpinned — so the next sign-up can only start with a fresh cannon
 * shot, and it shows the confirmation where the form was.
 */
export default function ReserveForm({ eventId, dish, dishes, servingsPerPerson, onDone }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const limit = Math.max(1, Number(servingsPerPerson) || 1);

  async function submit(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await api.reserve({ eventId, dishId: dish.id, name, email, phone });
      const signedUpAt =
        res && res.reservation ? res.reservation.created_at || null : null;
      if (onDone) onDone(dish.name, signedUpAt);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const color = dishColor(dishes, dish.id);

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
        <button type="button" className="secondary" onClick={() => onDone && onDone('', null)}>
          Cancel
        </button>
      </div>
    </form>
  );
}
