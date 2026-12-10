import { useEffect, useRef, useState } from 'react';
import { api, FLOAT_SPEEDS, formatSignUpTime } from '../api';

/** Small "Copy link" button with a brief Copied confirmation. */
function CopyButton({ text }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="secondary"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
        } catch {
          const ta = document.createElement('textarea');
          ta.value = text;
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
        }
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }}
    >
      {copied ? 'Copied!' : 'Copy link'}
    </button>
  );
}

/**
 * Admin area. Everything is scoped by creator email: enter your email to
 * see only the events you created. Each event unlocks with its own PIN.
 */
export default function AdminPanel({ onBack, onPreview }) {
  const [email, setEmail] = useState('');
  const [events, setEvents] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [pins, setPins] = useState({});
  const [openId, setOpenId] = useState(null);
  // The "Dish saved" popup: set when an add/edit dish save succeeds,
  // rendered as a floating popup at the bottom of the screen (see the
  // end of this component) and dismissed automatically after a few
  // seconds. Saving a dish used to close the form with no message at
  // all, so the host couldn't tell whether the save had worked.
  const [dishSaved, setDishSaved] = useState(null);
  const dishSavedTimer = useRef(null);
  const showDishSaved = (dishName) => {
    if (dishSavedTimer.current != null) window.clearTimeout(dishSavedTimer.current);
    setDishSaved({ name: dishName, key: Date.now() });
    dishSavedTimer.current = window.setTimeout(() => setDishSaved(null), 5000);
  };
  useEffect(
    () => () => {
      if (dishSavedTimer.current != null) window.clearTimeout(dishSavedTimer.current);
    },
    []
  );

  async function loadMyEvents(e) {
    setError('');
    setMsg('');
    try {
      const data = await api.listAdminEvents(e);
      setEvents(data.events);
      setLoaded(true);
    } catch (err) {
      setError(err.message);
    }
  }

  function setPin(id, pin) {
    setPins((p) => ({ ...p, [id]: pin }));
  }

  return (
    <div className="admin">
      <button type="button" className="link-btn" onClick={onBack}>
        ← Back to guest view
      </button>
      <h2>Manage events</h2>
      <p className="muted">
        Enter the email you used when creating events. You&apos;ll only see events created with
        that email.
      </p>

      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          loadMyEvents(email);
        }}
      >
        <input
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@example.com"
          aria-label="Your creator email"
        />
        <button type="submit">Show my events</button>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {msg && (
        <p className="ok-msg" role="status">
          {msg}
        </p>
      )}

      {loaded && <CreateEventForm creatorEmail={email} onCreated={() => loadMyEvents(email)} />}

      {loaded && events.length === 0 && <p className="muted">No events yet for this email.</p>}

      <ul className="event-list">
        {events.map((ev) => (
          <li key={ev.id} className="event-row">
            <div>
              <strong>{ev.name}</strong>{' '}
              <span className={`badge ${ev.released ? 'released' : 'locked'}`}>
                {ev.released ? 'Released' : 'Locked'}
              </span>
              {ev.event_date && <span className="muted"> · {ev.event_date}</span>}
              {ev.location && <span className="muted"> · {ev.location}</span>}
              <span className="muted">
                {' '}
                · {ev.servings_per_person || 1} serving{ev.servings_per_person > 1 ? 's' : ''} per person
              </span>
            </div>
            {openId === ev.id ? (
              <ManageEvent
                eventId={ev.id}
                pin={pins[ev.id] || ''}
                onClose={() => setOpenId(null)}
                onChanged={() => loadMyEvents(email)}
                onMsg={setMsg}
                onPreview={onPreview}
                onDishSaved={showDishSaved}
              />
            ) : (
              <form
                className="inline-form"
                onSubmit={async (e) => {
                  e.preventDefault();
                  setError('');
                  try {
                    await api.verifyPin(ev.id, pins[ev.id] || '');
                    setOpenId(ev.id);
                  } catch (err) {
                    setError(err.message);
                  }
                }}
              >
                <input
                  type="password"
                  value={pins[ev.id] || ''}
                  onChange={(e) => setPin(ev.id, e.target.value)}
                  placeholder="Event PIN"
                  aria-label={`PIN for ${ev.name}`}
                  autoComplete="off"
                />
                <button type="submit">Unlock &amp; manage</button>
              </form>
            )}
          </li>
        ))}
      </ul>

      {/* "Dish saved" popup: floats above the bottom of the screen
          so the host sees it wherever they are on the page the
          moment a dish save succeeds. It names the dish, stays for
          a few seconds, and can be dismissed right away. */}
      {dishSaved && (
        <div key={dishSaved.key} className="dish-saved-toast">
          <div role="status" className="toast-inner">
            <span>
              ✓ Dish saved — <strong>{dishSaved.name}</strong> is on the menu.
            </span>
            <button
              type="button"
              aria-label="Dismiss dish saved message"
              className="toast-dismiss"
              onClick={() => setDishSaved(null)}
            >
              ×
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */

function CreateEventForm({ creatorEmail, onCreated }) {
  const [name, setName] = useState('');
  const [date, setDate] = useState('');
  const [location, setLocation] = useState('');
  const [notes, setNotes] = useState('');
  const [servingsPerPerson, setServingsPerPerson] = useState(1);
  const [pin, setPin] = useState('');
  const [copyFrom, setCopyFrom] = useState('');
  const [copyable, setCopyable] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [createdLink, setCreatedLink] = useState('');

  async function loadCopyable() {
    try {
      const data = await api.listCopyable(creatorEmail);
      setCopyable(data.events);
    } catch {
      setCopyable([]);
    }
  }

  async function submit(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await api.createEvent({
        name,
        date,
        location,
        notes,
        creatorEmail,
        pin,
        servingsPerPerson: Number(servingsPerPerson),
        copyFromEventId: copyFrom ? Number(copyFrom) : undefined,
      });
      const url = `${window.location.origin}/?event=${res.event.share_token}`;
      setCreatedLink(url);
      setName('');
      setDate('');
      setLocation('');
      setNotes('');
      setServingsPerPerson(1);
      setPin('');
      setCopyFrom('');
      onCreated();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card">
      <h3>Create a new event</h3>
      <p className="muted">
        The event starts locked and hidden. Share its guest link only after you release it.
      </p>
      <form onSubmit={submit} className="stack-form">
        <label>
          Event name
          <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Diwali Potluck" />
        </label>
        <label>
          Date
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label>
          Location
          <input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Community hall" />
        </label>
        <label>
          Notes
          <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Anything guests should know" />
        </label>
        <label>
          Servings per person (across all dishes — 1 by default)
          <input
            type="number"
            min={1}
            required
            value={servingsPerPerson}
            onChange={(e) => setServingsPerPerson(e.target.value)}
            aria-label="Servings per person"
          />
        </label>
        <label>
          Your email (creator)
          <input type="email" required value={creatorEmail} readOnly />
        </label>
        <label>
          Admin PIN for this event (min 4 characters)
          <input
            type="password"
            required
            minLength={4}
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            autoComplete="new-password"
          />
        </label>
        <label>
          Copy a menu from one of your previous events (optional)
          <select value={copyFrom} onChange={(e) => setCopyFrom(e.target.value)} onFocus={loadCopyable}>
            <option value="">— Start with an empty menu —</option>
            {copyable.map((ev) => (
              <option key={ev.id} value={ev.id}>
                {ev.name} ({ev.dishes.length} dish{ev.dishes.length === 1 ? '' : 'es'})
              </option>
            ))}
          </select>
        </label>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" disabled={busy}>
          {busy ? 'Creating…' : 'Create event'}
        </button>
      </form>
      {createdLink && (
        <p className="ok-msg" role="status">
          Event created! Its guest link is <code>{createdLink}</code> — it shows nothing until you
          release the event.{' '}
          <CopyButton text={createdLink} />
        </p>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ */

function ManageEvent({ eventId, pin, onClose, onChanged, onMsg, onPreview, onDishSaved }) {
  const [event, setEvent] = useState(null);
  const [error, setError] = useState('');
  const [sheet, setSheet] = useState(null);
  const [copyable, setCopyable] = useState([]);
  const [copyFrom, setCopyFrom] = useState('');
  const [edit, setEdit] = useState({ name: '', date: '', location: '', notes: '', servingsPerPerson: 1 });
  const [newDish, setNewDish] = useState({ name: '', description: '', totalServings: '', floatSpeed: 'normal' });
  const [dishEdits, setDishEdits] = useState({});
  const [preassign, setPreassign] = useState({ dishId: '', name: '', email: '', phone: '' });
  // Brief "Saved" confirmation after a float-speed change — without
  // it the dropdown gave no sign at all that the new speed had been
  // stored, so it looked as if nothing had happened.
  const [speedSavedId, setSpeedSavedId] = useState(null);
  const speedSavedTimer = useRef(null);
  useEffect(
    () => () => {
      if (speedSavedTimer.current != null) window.clearTimeout(speedSavedTimer.current);
    },
    []
  );

  async function refresh() {
    try {
      const data = await api.getAdminEvent(eventId, pin);
      setEvent(data.event);
      setEdit({
        name: data.event.name,
        date: data.event.event_date || '',
        location: data.event.location || '',
        notes: data.event.notes || '',
        servingsPerPerson: data.event.servings_per_person || 1,
      });
    } catch (err) {
      setError(err.message);
    }
  }

  async function loadSheet() {
    try {
      const data = await api.getSignupSheet(eventId, pin);
      setSheet(data);
    } catch (err) {
      setError(err.message);
    }
  }

  async function loadCopyable() {
    try {
      const data = await api.listCopyable(event.creator_email);
      setCopyable(data.events.filter((ev) => ev.id !== eventId));
    } catch {
      setCopyable([]);
    }
  }

  // Load once when opened.
  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Live: while the admin has this event open, keep re-reading it
  // every few seconds so the dish list updates on its own as guests
  // sign up — servings counts drop and "Sold out" appears without a
  // reload, the same live refresh the guest menu gets. The poll only
  // updates the displayed event, never the in-progress edit form, so
  // typing in "Edit event details" is never clobbered.
  useEffect(() => {
    const timer = window.setInterval(async () => {
      try {
        const data = await api.getAdminEvent(eventId, pin);
        setEvent(data.event);
      } catch {
        // Ignore: keep showing the last good snapshot.
      }
    }, 4000);
    return () => window.clearInterval(timer);
  }, [eventId, pin]);

  // Live: while the sign-up sheet is open, keep re-reading it every
  // few seconds so new sign-ups show up on their own, with the
  // sign-up time the database recorded for each.
  const sheetOpen = sheet !== null;
  useEffect(() => {
    if (!sheetOpen) return undefined;
    const timer = window.setInterval(async () => {
      try {
        const data = await api.getSignupSheet(eventId, pin);
        setSheet(data);
      } catch {
        // Ignore: keep showing the last good snapshot.
      }
    }, 4000);
    return () => window.clearInterval(timer);
  }, [sheetOpen, eventId, pin]);

  if (!event) return <p className="muted">Loading…</p>;

  const guestLink = `${window.location.origin}/?event=${event.share_token}`;

  return (
    <div className="manage">
      <div className="manage-head">
        <h3>{event.name}</h3>
        <span className={`badge ${event.released ? 'released' : 'locked'}`}>
          {event.released ? 'Released — guests can see it' : 'Locked — hidden from guests'}
        </span>
      </div>

      <p className="muted">
        Guest link: <code>{guestLink}</code>{' '}
        <CopyButton text={guestLink} />
        {!event.released && <em>(shows nothing until you release it)</em>}
      </p>
      <p className="muted">
        Servings per person: <strong>{event.servings_per_person || 1}</strong>
        {event.servings_per_person > 1
          ? ' — each guest can sign up for up to that many servings across all dishes, identified by phone number.'
          : ' — each guest can sign up for one serving, identified by phone number.'}
      </p>

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      <div className="manage-actions">
        <button
          type="button"
          onClick={async () => {
            try {
              const data = await api.setReleased(eventId, pin, !event.released);
              setEvent(data.event);
              onChanged();
            } catch (err) {
              setError(err.message);
            }
          }}
        >
          {event.released ? 'Lock event (hide it)' : 'Release event (make it public)'}
        </button>
        <button type="button" onClick={() => onPreview(event.share_token)}>
          Preview guest link
        </button>
        <button
          type="button"
          className="danger"
          onClick={async () => {
            if (!window.confirm(`Delete "${event.name}" and all its dishes and sign-ups?`)) return;
            try {
              await api.deleteEvent(eventId, pin);
              onMsg(`Deleted "${event.name}".`);
              onChanged();
              onClose();
            } catch (err) {
              setError(err.message);
            }
          }}
        >
          Delete event
        </button>
        <button type="button" className="secondary" onClick={onClose}>
          Close
        </button>
      </div>

      <details className="card">
        <summary>Edit event details</summary>
        <form
          className="stack-form"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              const data = await api.updateEvent(eventId, { pin, ...edit });
              setEvent(data.event);
              onChanged();
            } catch (err) {
              setError(err.message);
            }
          }}
        >
          <label>
            Name
            <input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
          </label>
          <label>
            Date
            <input type="date" value={edit.date} onChange={(e) => setEdit({ ...edit, date: e.target.value })} />
          </label>
          <label>
            Location
            <input value={edit.location} onChange={(e) => setEdit({ ...edit, location: e.target.value })} />
          </label>
          <label>
            Notes
            <input value={edit.notes} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} />
          </label>
          <label>
            Servings per person (across all dishes)
            <input
              type="number"
              min={1}
              required
              value={edit.servingsPerPerson}
              onChange={(e) => setEdit({ ...edit, servingsPerPerson: e.target.value })}
            />
          </label>
          <button type="submit">Save details</button>
        </form>
      </details>

      <section className="card">
        <h4>Menu — {event.dishes.length} dish(es)</h4>
        <ul className="dish-list">
          {event.dishes.map((d) => {
            const ed = dishEdits[d.id] || { name: d.name, totalServings: d.total_servings };
            return (
              <li key={d.id}>
                <div>
                  <strong>{d.name}</strong>
                  {d.description && <span className="muted"> — {d.description}</span>}
                  <span className="muted">
                    {' '}
                    · {d.reserved_count} of {d.total_servings} taken ({d.remaining} left)
                  </span>
                </div>
                <div className="inline-form">
                  <input
                    value={ed.name}
                    onChange={(e) => setDishEdits({ ...dishEdits, [d.id]: { ...ed, name: e.target.value } })}
                    aria-label={`Dish name for ${d.name}`}
                  />
                  <input
                    type="number"
                    min={d.reserved_count}
                    value={ed.totalServings}
                    onChange={(e) =>
                      setDishEdits({ ...dishEdits, [d.id]: { ...ed, totalServings: e.target.value } })
                    }
                    aria-label={`Servings for ${d.name}`}
                  />
                  <label className="muted">
                    Float speed
                    <select
                      value={d.float_speed || 'normal'}
                      onChange={async (e) => {
                        try {
                          await api.updateDish(d.id, pin, { floatSpeed: e.target.value });
                          setSpeedSavedId(d.id);
                          if (speedSavedTimer.current != null)
                            window.clearTimeout(speedSavedTimer.current);
                          speedSavedTimer.current = window.setTimeout(
                            () => setSpeedSavedId(null),
                            2500
                          );
                          refresh();
                        } catch (err) {
                          setError(err.message);
                        }
                      }}
                      aria-label={`Float speed for ${d.name}`}
                    >
                      {FLOAT_SPEEDS.map((f) => (
                        <option key={f.value} value={f.value}>
                          {f.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  {speedSavedId === d.id && (
                    <span role="status" className="saved-note">
                      ✓ Saved
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await api.updateDish(d.id, pin, {
                          name: ed.name,
                          totalServings: Number(ed.totalServings),
                        });
                        if (onDishSaved) onDishSaved(ed.name);
                        refresh();
                      } catch (err) {
                        setError(err.message);
                      }
                    }}
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    className="danger"
                    onClick={async () => {
                      if (!window.confirm(`Remove "${d.name}" and its sign-ups?`)) return;
                      try {
                        await api.deleteDish(d.id, pin);
                        refresh();
                      } catch (err) {
                        setError(err.message);
                      }
                    }}
                  >
                    Delete
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
        <form
          className="inline-form"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              const dishName = newDish.name;
              await api.addDish(eventId, pin, {
                name: newDish.name,
                description: newDish.description,
                totalServings: Number(newDish.totalServings),
                floatSpeed: newDish.floatSpeed,
              });
              if (onDishSaved) onDishSaved(dishName);
              setNewDish({ name: '', description: '', totalServings: '', floatSpeed: 'normal' });
              refresh();
            } catch (err) {
              setError(err.message);
            }
          }}
        >
          <input
            required
            value={newDish.name}
            onChange={(e) => setNewDish({ ...newDish, name: e.target.value })}
            placeholder="Dish name"
            aria-label="New dish name"
          />
          <input
            value={newDish.description}
            onChange={(e) => setNewDish({ ...newDish, description: e.target.value })}
            placeholder="Description (optional)"
            aria-label="New dish description"
          />
          <input
            type="number"
            min={1}
            required
            value={newDish.totalServings}
            onChange={(e) => setNewDish({ ...newDish, totalServings: e.target.value })}
            placeholder="Servings"
            aria-label="New dish servings"
          />
          <label className="muted">
            Float speed
            <select
              value={newDish.floatSpeed}
              onChange={(e) => setNewDish({ ...newDish, floatSpeed: e.target.value })}
              aria-label="New dish float speed"
            >
              {FLOAT_SPEEDS.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
          <button type="submit">Add dish</button>
        </form>
      </section>

      <section className="card">
        <h4>Copy a menu from one of your previous events</h4>
        <div className="inline-form">
          <select value={copyFrom} onChange={(e) => setCopyFrom(e.target.value)} onFocus={loadCopyable}>
            <option value="">— Choose an event —</option>
            {copyable.map((ev) => (
              <option key={ev.id} value={ev.id}>
                {ev.name} ({ev.dishes.length} dish{ev.dishes.length === 1 ? '' : 'es'})
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={!copyFrom}
            onClick={async () => {
              try {
                const data = await api.copyMenu(eventId, pin, Number(copyFrom));
                onMsg(`Copied ${data.copied} dish(es) into "${event.name}".`);
                setCopyFrom('');
                refresh();
              } catch (err) {
                setError(err.message);
              }
            }}
          >
            Copy menu
          </button>
        </div>
      </section>

      <section className="card">
        <h4>Preassign a dish</h4>
        <p className="muted">
          Hold a serving for someone by name — it counts as a real reservation, takes a serving,
          and follows the servings-per-person limit (by phone number). Works even before the event
          is released. Phone is required; email is optional.
        </p>
        <form
          className="inline-form"
          onSubmit={async (e) => {
            e.preventDefault();
            setError('');
            try {
              const res = await api.preassign(eventId, pin, {
                dishId: Number(preassign.dishId),
                name: preassign.name,
                email: preassign.email,
                phone: preassign.phone,
              });
              // The preassign response carries the sign-up time the
              // database recorded for the reservation, so the
              // confirmation names it — the same record the sign-up
              // sheet shows.
              const when =
                res && res.reservation ? formatSignUpTime(res.reservation.created_at) : '';
              onMsg(
                `Preassigned a serving for ${preassign.name}${when ? ` — signed up ${when}` : ''}.`
              );
              setPreassign({ dishId: '', name: '', email: '', phone: '' });
              refresh();
              if (sheet) loadSheet();
            } catch (err) {
              setError(err.message);
            }
          }}
        >
          <select
            required
            value={preassign.dishId}
            onChange={(e) => setPreassign({ ...preassign, dishId: e.target.value })}
            aria-label="Dish to preassign"
          >
            <option value="">— Choose a dish —</option>
            {event.dishes.map((d) => (
              <option key={d.id} value={d.id} disabled={d.remaining <= 0}>
                {d.name} ({d.remaining} left)
              </option>
            ))}
          </select>
          <input
            required
            value={preassign.name}
            onChange={(e) => setPreassign({ ...preassign, name: e.target.value })}
            placeholder="Person's name"
            aria-label="Person's name"
          />
          <input
            type="email"
            value={preassign.email}
            onChange={(e) => setPreassign({ ...preassign, email: e.target.value })}
            placeholder="Their email (optional)"
            aria-label="Their email (optional)"
          />
          <input
            type="tel"
            required
            value={preassign.phone}
            onChange={(e) => setPreassign({ ...preassign, phone: e.target.value })}
            placeholder="Phone (required)"
            aria-label="Phone (required)"
          />
          <button type="submit">Preassign</button>
        </form>
      </section>

      <section className="card">
        <h4>Sign-up sheet</h4>
        <div className="manage-actions">
          <button type="button" onClick={loadSheet}>
            {sheet ? 'Refresh sign-up sheet' : 'View sign-up sheet'}
          </button>
          <a className="btn" href={api.signupSheetPdfUrl(eventId, pin)} download>
            Download sign-up sheet (PDF)
          </a>
        </div>
        {sheet && (
          <div className="sheet">
            {sheet.dishes.map((d) => (
              <div key={d.id} className="sheet-dish">
                <strong>
                  {d.name} — {d.reservations.length} of {d.total_servings} taken
                </strong>
                {d.reservations.length === 0 ? (
                  <p className="muted">No sign-ups yet.</p>
                ) : (
                  <ul>
                    {d.reservations.map((r) => (
                      <li key={r.id}>
                        {r.name && <strong>{r.name}</strong>}{' '}
                        {r.phone}
                        {r.email ? ` · ${r.email}` : ''}{' '}
                        {/* The sign-up time the database recorded for
                            this reservation — kept so any dispute about
                            who signed up and when can be settled from
                            the record. */}
                        <span className="muted">
                          · Signed up {formatSignUpTime(r.created_at)}
                        </span>{' '}
                        <button
                          type="button"
                          className="link-btn danger-text"
                          onClick={async () => {
                            try {
                              await api.clearReservation(r.id, eventId, pin);
                              loadSheet();
                              refresh();
                            } catch (err) {
                              setError(err.message);
                            }
                          }}
                        >
                          Clear (release serving)
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
