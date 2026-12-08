import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import BalloonField from './components/BalloonField.jsx';
import ReserveForm from './components/ReserveForm.jsx';
import AdminPanel from './components/AdminPanel.jsx';

export default function App() {
  const [mode, setMode] = useState('guest');
  const [currentEventToken, setCurrentEventToken] = useState(
    () => new URLSearchParams(window.location.search).get('event')
  );
  const [publicEvent, setPublicEvent] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedDish, setSelectedDish] = useState(null);
  const [notice, setNotice] = useState('');

  const loadPublic = useCallback(async (token) => {
    setLoading(true);
    setError('');
    try {
      const data = await api.getPublicEvent(token);
      setPublicEvent(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  // There is NO public listing of events on the main page: without a
  // guest link there is nothing to load. A guest reaches an event only
  // through that event's own private guest link (?event=<share token>),
  // which shows only that one event, only once it is released.
  useEffect(() => {
    if (currentEventToken) loadPublic(currentEventToken);
    else setLoading(false);
  }, [currentEventToken, loadPublic]);

  useEffect(() => {
    if (selectedDish) {
      document.getElementById('reserve-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [selectedDish]);

  if (mode === 'admin') {
    return (
      <div className="app">
        <AdminPanel onBack={() => setMode('guest')} />
      </div>
    );
  }

  const event = publicEvent?.status === 'released' ? publicEvent.event : null;

  return (
    <div className="app">
      <header className="app-header">
        <div>
          <img src="/logo.png" alt="Kittiyaal Ooty logo — a pencil drawing of three people in the Ooty tea gardens, in a circle above a ribbon reading Kittiyaal Ooty" className="site-logo" />
          <p className="tagline" lang="ml">
            വെയ്ക്കെടാ വെടി
          </p>
        </div>
      </header>

      {/* main-area entry for hosts: Manage events (the admin area) */}
      <div className="manage-events-row">
        <button
          type="button"
          className="primary manage-events-btn"
          onClick={() => setMode('admin')}
        >
          Manage events
        </button>
      </div>

      {loading && <p className="muted">Loading…</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="ok-msg" role="status">
          {notice}
        </p>
      )}

      {!loading && !error && currentEventToken && publicEvent?.status === 'not_found' && (
        <div className="card">
          <h2>Event not found.</h2>
          <p>
            This guest link doesn&apos;t match any event. Check the link and try opening it
            again — each event can only be reached through its own link.
          </p>
        </div>
      )}

      {!loading && !error && currentEventToken && publicEvent?.status === 'not_released' && (
        <div className="card">
          <h2>This event hasn&apos;t been released yet.</h2>
          <p>
            The host hasn&apos;t released this event yet, so its name and menu aren&apos;t
            public. This link will start working — showing the event and its balloons —
            as soon as the host releases it. Nothing about the event is shown before then.
          </p>
        </div>
      )}

      {!loading && !error && event && (
        <section>
          <h2>{event.name}</h2>
          {event.event_date && <p className="muted">{event.event_date}</p>}
          {event.location && <p className="muted">{event.location}</p>}
          {event.notes && <p>{event.notes}</p>}
          <p className="muted">
            You&apos;re viewing this event from its guest link — it&apos;s the only event this
            link opens.
          </p>
          <p className="muted">
            {event.servings_per_person > 1
              ? `Each person can sign up for up to ${event.servings_per_person} servings at this event (across all dishes).`
              : 'One serving per person at this event.'}
          </p>

          <BalloonField
            dishes={event.dishes}
            onPop={(dish) => setSelectedDish(dish)}
            pinnedDishId={selectedDish ? selectedDish.id : null}
          />

          <details className="list-view">
            <summary>See the menu as a list</summary>
            <ul className="dish-list">
              {event.dishes.map((d) => (
                <li key={d.id}>
                  <div>
                    <strong>{d.name}</strong>
                    {d.description && <span className="muted"> — {d.description}</span>}
                    <span className="muted">
                      {' '}
                      · {d.remaining} of {d.total_servings} left
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </details>

          {selectedDish && (
            <ReserveForm
              eventId={event.id}
              dish={selectedDish}
              dishes={event.dishes}
              servingsPerPerson={event.servings_per_person}
              onClose={() => setSelectedDish(null)}
              onBooked={() => {
                setNotice(`You're booked for ${selectedDish.name}.`);
                loadPublic(event.share_token);
              }}
            />
          )}
        </section>
      )}

      {!loading && !error && !currentEventToken && (
        <section className="card">
          <h2>Open your event link</h2>
          <p>
            Events aren&apos;t listed here — each event can only be reached through its own
            private guest link. If your host sent you a link, open that link to see the event
            and its menu. If you&apos;re the host, tap Manage events above and enter your email
            to see the events you created.
          </p>
        </section>
      )}
    </div>
  );
}
