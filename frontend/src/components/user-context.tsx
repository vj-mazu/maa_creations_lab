"use client";

import { createContext, useContext } from "react";
import type { AuthUser } from "./LoginView";

export const UserContext = createContext<AuthUser | null>(null);

export function useUser() {
  return useContext(UserContext);
}

export function useIsAdmin() {
  return useContext(UserContext)?.role === "ADMIN";
}

/** Cross-tab navigation (e.g. dashboard → a customer's account). */
export type NavTarget = { tab: string; customerId?: string };
export const NavContext = createContext<(t: NavTarget) => void>(() => {});
export const useNav = () => useContext(NavContext);

/** true when the tab this component lives in is the one on screen. */
export const TabVisibleContext = createContext(true);
export const useTabVisible = () => useContext(TabVisibleContext);
