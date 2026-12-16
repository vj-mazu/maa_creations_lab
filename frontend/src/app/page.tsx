"use client";

import React, { useEffect, useState } from "react";
import { AuthUser, LoginView } from "@/components/LoginView";
import { AppShell } from "@/components/AppShell";
import { ChangePasswordView } from "@/components/ChangePasswordView";

export default function HomePage() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/auth/me");
        if (res.ok) {
          const data = await res.json();
          if (active && data.user) setUser(data.user);
        }
      } catch {
        // not logged in
      } finally {
        if (active) setChecking(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  if (checking) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-sm text-slate-500">
        Loading Sree Maa Digi Press...
      </div>
    );
  }

  if (!user) {
    return <LoginView onSuccess={(u) => setUser(u)} />;
  }

  if (user.mustChangePassword) {
    return (
      <ChangePasswordView
        user={user}
        onDone={() => setUser({ ...user, mustChangePassword: false })}
        onLogout={() => setUser(null)}
      />
    );
  }

  return <AppShell user={user} onLogout={() => setUser(null)} />;
}
