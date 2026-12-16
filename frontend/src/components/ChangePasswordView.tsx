"use client";

import React, { useState } from "react";
import { KeyRound } from "lucide-react";
import type { AuthUser } from "./LoginView";

/** Shown before the app when a user still has a temporary / default password. */
export function ChangePasswordView({
  user,
  onDone,
  onLogout,
  onCancel,
}: {
  user: AuthUser;
  onDone: () => void;
  onLogout: () => void;
  /** set when the user opened this voluntarily (not forced) */
  onCancel?: () => void;
}) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (next !== again) return setError("The two new passwords do not match.");
    setSaving(true);
    try {
      const res = await fetch("/api/auth/change-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword: current, newPassword: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return setError(data.error || "Could not change the password.");
      onDone();
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    onLogout();
  }

  const input =
    "w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-900";

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-[#0a1628] via-slate-900 to-blue-950 p-4">
      <div className="w-full max-w-md bg-white rounded-lg shadow-2xl border border-slate-200 overflow-hidden">
        <div className="bg-[#0a1628] px-6 py-5 text-white flex items-center gap-3">
          <KeyRound className="w-6 h-6 text-blue-300" />
          <div>
            <h1 className="text-base font-bold">{onCancel ? "Change password" : "Set your own password"}</h1>
            <p className="text-xs text-slate-300">{onCancel ? `${user.name}, choose a new password.` : `Hello ${user.name} — please choose a new password before you continue.`}</p>
          </div>
        </div>
        <form onSubmit={submit} className="p-6 space-y-4">
          {error && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 font-medium">{error}</div>
          )}
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-slate-700">{onCancel ? "Current password" : "Current (temporary) password"}</label>
            <input type="password" required autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} className={input} />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-slate-700">New password (at least 8 characters)</label>
            <input type="password" required minLength={8} autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} className={input} />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-slate-700">New password again</label>
            <input type="password" required minLength={8} autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} className={input} />
          </div>
          <button
            type="submit"
            disabled={saving}
            className="w-full py-2.5 px-4 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg transition disabled:opacity-50 cursor-pointer"
          >
            {saving ? "Saving..." : "Save new password"}
          </button>
          {onCancel ? (
            <button type="button" onClick={onCancel} className="w-full text-xs text-slate-500 hover:text-slate-700 cursor-pointer">
              Cancel
            </button>
          ) : (
            <button type="button" onClick={logout} className="w-full text-xs text-slate-500 hover:text-slate-700 cursor-pointer">
              Sign out
            </button>
          )}
        </form>
      </div>
    </div>
  );
}
