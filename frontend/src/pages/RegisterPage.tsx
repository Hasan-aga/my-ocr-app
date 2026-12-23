import { useState } from "react";
import type { FormEvent } from "react";
import { Link } from "react-router-dom";
import { ApiError, register } from "../api";
import { Icon } from "../icons";

export default function RegisterPage() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const detail = await register(username, password);
      setDone(detail);
    } catch (err) {
      if (err instanceof ApiError) setError(err.message);
      else setError("Registration failed. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="page auth-page">
      <section className="card auth-card">
        <div className="auth-brand">
          <span className="brand-mark" aria-hidden="true">
            <Icon name="user-plus" />
          </span>
          <div>
            <h1>Create account</h1>
            <p className="muted">New accounts need administrator approval before signing in.</p>
          </div>
        </div>
        {done ? (
          <>
            <p className="status success" role="status">
              {done}
            </p>
            <p className="auth-switch muted">
              Once approved, <Link to="/login">sign in</Link>.
            </p>
          </>
        ) : (
          <>
            <form onSubmit={onSubmit}>
              <div className="field-group">
                <label htmlFor="username">Username</label>
                <input
                  id="username"
                  type="text"
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  required
                  minLength={3}
                  maxLength={32}
                  aria-describedby="username-hint"
                />
                <p id="username-hint" className="helper-text">
                  Use 3 to 32 characters.
                </p>
              </div>
              <div className="field-group">
                <label htmlFor="password">Password</label>
                <input
                  id="password"
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  minLength={8}
                  aria-describedby="password-hint"
                />
                <p id="password-hint" className="helper-text">
                  Use at least 8 characters.
                </p>
              </div>
              {error && (
                <p className="status error" role="alert">
                  {error}
                </p>
              )}
              <button
                type="submit"
                className={`btn btn-primary btn-large${busy ? " is-loading" : ""}`}
                disabled={busy}
              >
                <Icon name="user-plus" />
                <span>{busy ? "Creating account..." : "Register"}</span>
              </button>
            </form>
            <p className="auth-switch muted">
              Already have an account? <Link to="/login">Sign in</Link>
            </p>
          </>
        )}
      </section>
    </main>
  );
}
