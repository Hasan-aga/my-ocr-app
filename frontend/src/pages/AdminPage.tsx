import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { deleteUser, fetchUsers, setUserStatus } from "../api";
import type { User } from "../api";
import { useAuth } from "../auth";
import { Icon } from "../icons";

export default function AdminPage() {
  const { user, signOut } = useAuth();
  const [users, setUsers] = useState<User[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(() => {
    fetchUsers()
      .then(setUsers)
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load users"));
  }, []);

  useEffect(reload, [reload]);

  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action failed");
    } finally {
      setBusy(false);
    }
  }

  const pending = users.filter((u) => u.status === "pending");

  return (
    <main className="page">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <Icon name="users" />
          </span>
          <div className="brand-copy">
            <h1>User management</h1>
            <p>Approve, enable, disable, or remove accounts.</p>
          </div>
        </div>
        <div className="topbar-actions">
          <Link to="/" className="btn btn-secondary btn-compact" title="Back to OCR">
            <Icon name="arrow-left" />
            <span>Back to OCR</span>
          </Link>
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            onClick={signOut}
            title="Sign out of this account"
          >
            <Icon name="log-out" />
            <span>Sign out</span>
          </button>
        </div>
      </header>

      {error && (
        <p className="status error" role="alert">
          {error}
        </p>
      )}

      <section className="card">
        <div className="card-heading">
          <div>
            <p className="eyebrow">Approvals</p>
            <h2>Pending approval ({pending.length})</h2>
          </div>
        </div>
        {pending.length === 0 && <p className="muted">Nobody is waiting for approval.</p>}
        {pending.map((entry) => (
          <div className="user-row" key={entry.id}>
            <span className="user-row-name">
              <Icon name="user" />
              {entry.username}
            </span>
            <span className="muted">registered {entry.created_at.slice(0, 19)}Z</span>
            <div className="user-row-actions">
              <button
                type="button"
                className="btn btn-primary btn-compact"
                disabled={busy}
                onClick={() => act(() => setUserStatus(entry.id, "approve"))}
                title={`Approve ${entry.username}`}
              >
                <Icon name="check" />
                <span>Approve</span>
              </button>
              <button
                type="button"
                className="btn btn-danger btn-compact"
                disabled={busy}
                onClick={() => act(() => deleteUser(entry.id))}
                title={`Reject and delete ${entry.username}`}
              >
                <Icon name="trash" />
                <span>Reject</span>
              </button>
            </div>
          </div>
        ))}
      </section>

      <section className="card">
        <div className="card-heading">
          <div>
            <p className="eyebrow">Accounts</p>
            <h2>All users</h2>
          </div>
        </div>
        <div className="table-scroll">
          <table className="user-table">
            <thead>
              <tr>
                <th>Username</th>
                <th>Role</th>
                <th>Status</th>
                <th>Last sign-in</th>
                <th>
                  <span className="visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {users.map((entry) => (
                <tr key={entry.id}>
                  <td>{entry.username}</td>
                  <td>{entry.role}</td>
                  <td>
                    <span className={`badge ${entry.status}`}>{entry.status}</span>
                  </td>
                  <td>{entry.last_login_at ? `${entry.last_login_at.slice(0, 19)}Z` : "—"}</td>
                  <td className="user-actions">
                    {entry.id !== user?.id && entry.status !== "approved" && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-compact"
                        disabled={busy}
                        onClick={() => act(() => setUserStatus(entry.id, "approve"))}
                        title={`Enable ${entry.username}`}
                      >
                        <Icon name="check" />
                        <span>Enable</span>
                      </button>
                    )}
                    {entry.id !== user?.id && entry.status === "approved" && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-compact"
                        disabled={busy}
                        onClick={() => act(() => setUserStatus(entry.id, "disable"))}
                        title={`Disable ${entry.username}`}
                      >
                        <Icon name="ban" />
                        <span>Disable</span>
                      </button>
                    )}
                    {entry.id !== user?.id && (
                      <button
                        type="button"
                        className="btn btn-danger btn-compact"
                        disabled={busy}
                        onClick={() => {
                          if (window.confirm(`Delete ${entry.username}?`)) {
                            void act(() => deleteUser(entry.id));
                          }
                        }}
                        title={`Delete ${entry.username}`}
                      >
                        <Icon name="trash" />
                        <span>Delete</span>
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}
