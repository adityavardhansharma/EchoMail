// The name at the top of the sidebar opens the rarely visited places: setup, privacy, settings, the Resend link, sign out.
import { useEffect, useRef, useState } from "react";
import { Kbd } from "../ui/kit";

type Place = "domains" | "aliases" | "settings";

export function AccountMenu({
  name,
  current,
  aliases,
  resend,
  onGo,
  onReconnect,
  onSignOut,
}: {
  name: string;
  current: string;
  aliases: number;
  resend: "connected" | "API key" | "reconnect";
  onGo: (view: Place) => void;
  onReconnect: () => void;
  onSignOut: () => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setOpen(false);
    };
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", esc, true);
    return () => {
      window.removeEventListener("mousedown", away);
      window.removeEventListener("keydown", esc, true);
    };
  }, [open]);

  const pick = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };
  const place = (view: Place, label: string, trailing?: React.ReactNode) => (
    <button role="menuitem" aria-current={current === view ? "page" : undefined} onClick={pick(() => onGo(view))}>
      <span className="flex-1">{label}</span>
      {trailing}
    </button>
  );
  const onSetup = current === "domains" || current === "aliases" || current === "settings";

  return (
    <div className="relative mb-2 flex-none" ref={box}>
      <button className={`acct ${open ? "open" : ""} ${onSetup ? "here" : ""}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="av">{name.slice(0, 2)}</span>
        <span className="truncate">{name}</span>
        {resend === "reconnect" && <span className="tg h ml-1">reconnect</span>}
        <svg className="ml-auto flex-none" width="10" height="10" viewBox="0 0 10 10" aria-hidden>
          <path d="M2.5 4l2.5 2.5L7.5 4" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div className="menu acct-menu" role="menu">
          {place("domains", "Domains")}
          {place("aliases", "Aliases", aliases > 0 ? <span className="mono d3">{aliases}</span> : undefined)}
          {place("settings", "Settings", <Kbd keys={["Ctrl", ","]} />)}
          <div className="menu-sep" />
          <button role="menuitem" onClick={pick(() => resend === "reconnect" && onReconnect())} title={resend === "reconnect" ? "Reconnect your Resend account" : "Your Resend account is linked"}>
            <span className="flex-1">Resend</span>
            <span className="mono d3">{resend}</span>
          </button>
          <button role="menuitem" onClick={pick(onSignOut)}>
            <span className="flex-1">Sign out</span>
            <Kbd keys={["Ctrl", "Q"]} />
          </button>
        </div>
      )}
    </div>
  );
}
