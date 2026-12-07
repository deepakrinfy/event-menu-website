import { useCallback, useEffect, useState } from 'react';
import { api, floatSpeedLabel } from './api';
import BalloonField from './components/BalloonField.jsx';
import ReserveForm from './components/ReserveForm.jsx';
import AdminPanel from './components/AdminPanel.jsx';

export default function App() {
  const [mode, setMode] = useState('guest');
  const [currentEventToken, setCurrentEventToken] = useState(
    () => new URLSearchParams(window.location.search).get('event')
  );
  const [publicEvent, setPublicEvent] = useState(null);
  const [releasedEvents, setReleasedEvents] = useState([]);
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

  const loadState = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await api.getState();
      setReleasedEvents(data.events);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (currentEventToken) loadPublic(currentEventToken);
    else loadState();
  }, [currentEventToken, loadPublic, loadState]);

  function openEvent(ev) {
    window.history.pushState({}, '', `/?event=${ev.share_token}`);
    setSelectedDish(null);
    setNotice('');
    setCurrentEventToken(ev.share_token);
  }

  function goHome() {
    window.history.pushState({}, '', '/');
    setSelectedDish(null);
    setNotice('');
    setPublicEvent(null);
    setCurrentEventToken(null);
  }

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
          <img src="/logo.png" alt="Kittiyaal-Ooty logo" className="site-logo" />
          <p className="tagline" lang="ml">
            വെയ്ക്കെടാ വെടി
          </p>
        </div>
        <button type="button" className="admin-btn" onClick={() => setMode('admin')}>
          Admin
        </button>
      </header>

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

      {!loading && !error && currentEventToken && publicEvent?.status === 'not_released' && (
        <div className="card">
          <h2>This event hasn&apos;t been released yet.</h2>
          <p>
            The admin hasn&apos;t shared this event&apos;s menu yet. Check back once they release it —
            this link will start working then.
          </p>
          <button type="button" className="secondary" onClick={goHome}>
            See all released events
          </button>
        </div>
      )}

      {!loading && !error && event && (
        <section>
          <button type="button" className="link-btn" onClick={goHome}>
            ← All events
          </button>
          <h2>{event.name}</h2>
          {event.event_date && <p className="muted">{event.event_date}</p>}
          {event.location && <p className="muted">{event.location}</p>}
          {event.notes && <p>{event.notes}</p>}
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
                    <span className="speed-tag" title="How fast this dish's balloons float">
                      Float: {floatSpeedLabel(d.float_speed)}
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
        <section>
          <h2>Released events</h2>
          {releasedEvents.length === 0 ? (
            <p className="muted">
              No events are open right now. If an admin sent you a link, it will work once they
              release the event.
            </p>
          ) : (
            <ul className="event-cards">
              {releasedEvents.map((ev) => (
                <li key={ev.id}>
                  <button type="button" className="event-card" onClick={() => openEvent(ev)}>
                    <strong>{ev.name}</strong>
                    {ev.event_date && <span>{ev.event_date}</span>}
                    {ev.location && <span>{ev.location}</span>}
                    <span className="muted">
                      {ev.dishes.length} dish{ev.dishes.length === 1 ? '' : 'es'} ·{' '}
                      {ev.dishes.reduce((n, d) => n + d.remaining, 0)} servings left
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
