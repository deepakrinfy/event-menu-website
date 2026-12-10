import { useCallback, useEffect, useState } from 'react';
import { api, formatSignUpTime } from './api';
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
  // The sign-up confirmation, shown right where the sign-up form just
  // was (next to the balloons) — the guest fired the cannon and filled
  // in the form down here, so this is where they're looking. It names
  // the exact sign-up time the database recorded, matching the admin's
  // sign-up sheet.
  const [justReserved, setJustReserved] = useState(null);

  // Fully clears an open sign-up: closes the form and unpins the
  // dish's balloon. A completed sign-up goes through here so nothing
  // about that dish's sign-up stays available afterwards — the next
  // sign-up, for any dish, can only start with a fresh cannon shot.
  const clearSignup = useCallback(() => {
    setSelectedDish(null);
  }, []);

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

  // Silent background refresh: re-reads the event without touching the
  // loading indicator, so the page never flashes while the poll runs.
  // A failed poll keeps the last good snapshot; the next tick retries.
  const refreshPublic = useCallback(async (token) => {
    try {
      const data = await api.getPublicEvent(token);
      setPublicEvent(data);
    } catch {
      // Ignore: keep showing the last good snapshot.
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

  // Live menu: keep re-reading the event from the database every 4
  // seconds for as long as a guest has this page open. Without this
  // the menu is a one-time snapshot from when the link was opened, so
  // when another guest takes the last serving of a dish, its balloons
  // keep floating on this screen until a manual reload. With the poll,
  // a sold-out dish's balloons disappear here within seconds (the
  // balloon field is built from the dishes' remaining counts, which
  // this refresh keeps current). Polls even before release, so a guest
  // waiting on an unreleased link sees the event appear when the host
  // releases it. Only ever re-reads the event behind this link's own
  // share token — never any other event.
  useEffect(() => {
    if (mode !== 'guest' || !currentEventToken) return undefined;
    const timer = window.setInterval(() => refreshPublic(currentEventToken), 4000);
    return () => window.clearInterval(timer);
  }, [mode, currentEventToken, refreshPublic]);

  // Preview guest link (mirror of the app): from the admin panel, open
  // this event exactly as a guest sees it. The panel closes, the page
  // takes the event's own share token, and the guest view loads it
  // fresh from the database — balloons, cannon, view-only list — never
  // from the admin's copy of the event. The admin's event state lives
  // inside the admin panel and unmounts with it, so nothing stale can
  // leak into the guest view; the guest view reads only the live
  // public-event snapshot (re-read every 4 seconds while open).
  const handlePreview = useCallback((token) => {
    setCurrentEventToken(token);
    setMode('guest');
    try {
      window.history.replaceState(null, '', `${window.location.pathname}?event=${token}`);
    } catch {}
    // Immediate fresh read (the 4-second poll would catch up anyway).
    refreshPublic(token);
  }, [refreshPublic]);

  useEffect(() => {
    if (selectedDish) {
      document.getElementById('reserve-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [selectedDish]);

  if (mode === 'admin') {
    return (
      <div className="app">
        <AdminPanel onBack={() => setMode('guest')} onPreview={handlePreview} />
      </div>
    );
  }

  const event = publicEvent?.status === 'released' ? publicEvent.event : null;

  // The form's dish, re-read from the live snapshot on every render:
  // the 4-second poll keeps event.dishes current, so if another guest
  // takes this dish's last serving while the form is open here, the
  // live dish's remaining count drops to zero and the form is replaced
  // with the sold-out notice below instead of letting this guest
  // submit for a serving that no longer exists.
  const liveSelectedDish =
    selectedDish && event ? event.dishes.find((d) => d.id === selectedDish.id) ?? null : null;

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
            onPop={(dish) => {
              setJustReserved(null);
              setSelectedDish(dish);
            }}
            pinnedDishId={selectedDish ? selectedDish.id : null}
            // While a sign-up form is open no shot can be fired, so no
            // bullet can be in flight when a sign-up completes and
            // land on another balloon afterwards: the standalone pops
            // immediately on a cannon hit (there is no 380ms pop
            // timer to cancel, as the app has), so this is the
            // equivalent guard — a completed sign-up can never be
            // followed by a form reopened by a pending shot.
            formOpen={selectedDish != null}
          />

          {/* The list menu is rendered from the same live-refreshed
              guest event as the balloon field (re-read from the
              database every 4 seconds), so when a dish's last serving
              is taken, it flips to "Sold out" here at the same moment
              its balloons disappear — no reload needed. */}
          <details className="list-view">
            <summary>See the menu as a list</summary>
            <ul className="dish-list">
              {event.dishes.map((d) => (
                <li key={d.id}>
                  <div>
                    <strong>{d.name}</strong>
                    {d.description && <span className="muted"> — {d.description}</span>}
                    {d.remaining <= 0 ? (
                      <span className="sold-out"> · Sold out</span>
                    ) : (
                      <span className="muted">
                        {' '}
                        · {d.remaining} of {d.total_servings} left
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </details>

          {selectedDish && liveSelectedDish && liveSelectedDish.remaining <= 0 && (
            // The live refresh just learned another guest took this
            // dish's last serving while the form was open here: say so
            // plainly instead of letting this guest submit for a
            // serving that no longer exists.
            <div role="status" className="card">
              <p>
                Sorry — the last serving of <strong>{liveSelectedDish.name}</strong> was just
                taken by another guest.
              </p>
              <button type="button" className="primary" onClick={clearSignup}>
                Pick another dish
              </button>
            </div>
          )}

          {selectedDish && liveSelectedDish && liveSelectedDish.remaining > 0 && (
            <ReserveForm
              eventId={event.id}
              dish={liveSelectedDish}
              dishes={event.dishes}
              servingsPerPerson={event.servings_per_person}
              onDone={(dishName, signedUpAt) => {
                // A finished sign-up (or a cancel) clears the dish's
                // sign-up completely — form closed, balloon unpinned,
                // no pending shot left to reopen it — so the next
                // sign-up needs a fresh cannon shot.
                clearSignup();
                if (dishName) {
                  setJustReserved({
                    dishName,
                    signedUpAt: signedUpAt ?? null,
                  });
                  // Silent re-read so the counts update at once; the
                  // 4-second poll would catch up anyway.
                  refreshPublic(event.share_token);
                }
              }}
            />
          )}

          {justReserved && (
            // The sign-up confirmation pops up right here, where the
            // sign-up form just was — the guest fired the cannon and
            // filled in the form down here, next to the balloons, so
            // this is where they're looking. It used to appear at the
            // very top of the page, where nobody saw it. It also names
            // the exact sign-up time the database recorded, matching
            // the admin's sign-up sheet.
            <div role="status" className="reserve-form success">
              <h3>
                You&apos;re booked for <strong>{justReserved.dishName}</strong>
                {justReserved.signedUpAt
                  ? ` — signed up ${formatSignUpTime(justReserved.signedUpAt)}`
                  : ''}{' '}
                — see you there!
              </h3>
              <button type="button" onClick={() => setJustReserved(null)}>
                Done
              </button>
            </div>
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
