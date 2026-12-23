import { useState } from "react";
import type { FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { ApiError } from "../api";
import { useAuth } from "../auth";
import { Icon } from "../icons";

export default function LoginPage() {
  const { signIn, user } = useAuth();
  const navigate = useNavigate();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (user) {
    return <Navigate to="/" replace />;
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await signIn(username, password);
      navigate("/", { replace: true });
    } catch (err) {
      if (err instanceof ApiError) setError(err.message);
      else setError("Login failed. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="page auth-page">
      <section className="card auth-card">
        <div className="auth-brand">
          <span className="brand-mark" aria-hidden="true">
            <Icon name="scan" />
          </span>
          <div>
            <h1>My OCR App</h1>
            <p className="muted">Sign in to turn note photos into editable text.</p>
          </div>
        </div>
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
            />
          </div>
          <div className="field-group">
            <label htmlFor="password">Password</label>
            <input
              id="password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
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
            <Icon name="log-in" />
            <span>{busy ? "Signing in..." : "Sign in"}</span>
          </button>
        </form>
        <p className="auth-switch muted">
          No account? <Link to="/register">Register</Link> — access requires admin approval.
        </p>
      </section>
    </main>
  );
}
