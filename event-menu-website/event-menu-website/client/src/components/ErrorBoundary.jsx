import { Component } from 'react';

/**
 * Error boundary: if anything in the page throws while rendering —
 * the failure that used to leave guests staring at a blank white
 * page — the boundary catches it and shows this message with a way
 * back (reload) instead of nothing at all. It wraps the whole app,
 * so a crash anywhere (guest view or admin) lands here rather than
 * on a blank screen. (Mirror of the app's boundary.)
 */
export default class ErrorBoundary extends Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error) {
    // Keep the details in the console for anyone debugging; the
    // guest only sees the plain message below.
    console.error('Kittiyaal-Ooty page error:', error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="error-boundary">
        <div className="error-boundary-card" role="alert">
          <h2>Something went wrong</h2>
          <p className="muted">
            This page hit an error and couldn&rsquo;t finish loading —
            sorry about that. Your sign-ups and events are saved;
            reloading usually fixes it.
          </p>
          <button type="button" className="primary" onClick={() => window.location.reload()}>
            Reload the page
          </button>
        </div>
      </div>
    );
  }
}
