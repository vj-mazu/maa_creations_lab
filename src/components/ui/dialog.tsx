"use client";

import React, { useCallback, useEffect, useState } from "react";
import { AlertTriangle, HelpCircle } from "lucide-react";
import { Button, inputCls, labelCls, useBackLayer } from "./kit";

/**
 * The app's own confirm box, used instead of the browser's confirm()/prompt()
 * popups (which show "localhost says"). Mount <DialogHost /> once.
 */
export interface AskOptions {
  title: string;
  message?: React.ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  /** ask for a text, e.g. a reason; it must be filled in */
  input?: { label: string; placeholder?: string };
}

type Pending = AskOptions & { done: (result: string | null) => void };
let show: ((p: Pending) => void) | null = null;

function ask(options: AskOptions) {
  return new Promise<string | null>((done) => {
    if (!show) return done(null);
    show({ ...options, done });
  });
}

/** true when the user pressed the confirm button */
export async function confirmDialog(options: AskOptions) {
  return (await ask(options)) !== null;
}

/** the typed text, or null when cancelled */
export function promptDialog(options: AskOptions & { input: NonNullable<AskOptions["input"]> }) {
  return ask(options);
}

export function DialogHost() {
  const [pending, setPending] = useState<Pending | null>(null);
  useEffect(() => {
    show = (p) => setPending(p);
    return () => {
      show = null;
    };
  }, []);
  const close = useCallback(
    (result: string | null) => {
      pending?.done(result);
      setPending(null);
    },
    [pending]
  );
  return pending ? <DialogBody {...pending} close={close} /> : null;
}

function DialogBody({ title, message, confirmLabel = "OK", danger, input, close }: Pending & { close: (r: string | null) => void }) {
  const [text, setText] = useState("");
  const cancel = useCallback(() => close(null), [close]);
  useBackLayer(true, cancel);
  useEffect(() => {
    // capture phase: Escape closes only this box, not the screen under it
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      cancel();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [cancel]);

  const ready = !input || !!text.trim();
  const Icon = danger ? AlertTriangle : HelpCircle;

  return (
    <div className="fixed inset-0 z-[65] flex items-center justify-center p-4" role="alertdialog" aria-modal="true" aria-label={title}>
      <div className="absolute inset-0 bg-slate-900/50 animate-[fadeIn_.15s_ease-out]" onClick={cancel} />
      <form
        className="relative w-full max-w-sm rounded-xl bg-white shadow-2xl animate-[fadeIn_.15s_ease-out]"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) close(text.trim());
        }}
      >
        <div className="flex gap-3 p-5">
          <div className={`shrink-0 w-9 h-9 rounded-full flex items-center justify-center ${danger ? "bg-red-50 text-red-600" : "bg-blue-50 text-blue-600"}`}>
            <Icon className="w-5 h-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
            {message && <div className="mt-1 text-xs leading-relaxed text-slate-600 whitespace-pre-line">{message}</div>}
            {input && (
              <div className="mt-3">
                <label className={labelCls}>{input.label}</label>
                <input autoFocus value={text} maxLength={200} onChange={(e) => setText(e.target.value)} placeholder={input.placeholder} className={inputCls} />
              </div>
            )}
          </div>
        </div>
        <div className="flex justify-end gap-2 px-5 py-3 border-t border-slate-200 bg-slate-50 rounded-b-xl">
          <Button variant="secondary" autoFocus={!input && !!danger} onClick={cancel}>
            Cancel
          </Button>
          <Button type="submit" variant={danger ? "danger" : "primary"} autoFocus={!input && !danger} disabled={!ready}>
            {confirmLabel}
          </Button>
        </div>
      </form>
    </div>
  );
}
