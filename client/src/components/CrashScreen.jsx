import { Component } from 'react';

/** When a screen crashes: say so, with a way on, instead of a blank page. Going to another address tries again. */
export default class CrashScreen extends Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidUpdate(before) {
    if (this.state.failed && before.at !== this.props.at) this.setState({ failed: false });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="crash">
        <div className="card" role="alert">
          <h1>Something went wrong</h1>
          <p className="muted mt-8">This page couldn’t be shown. What you saved is safe.</p>
          <div className="row wrap mt-16">
            <button type="button" className="btn primary" onClick={() => window.location.reload()}>Reload the page</button>
            <button type="button" className="btn" onClick={() => window.history.back()}>Go back</button>
          </div>
        </div>
      </main>
    );
  }
}
