import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Icon } from '../components/Icon';
import { useSession } from './session';
import { clearNotice, onSync, settingsLater, settingsWaiting, syncNotice, syncStatus } from './sync';
import './cloud.css';

const STATUS = { saved: 'Everything is saved to your account', saving: 'Saving…', offline: 'Not saved yet: no connection. It is kept here and saved when the connection returns.' };

/** Top bar: who is signed in, whether everything is saved, password, sign out, delete */
export const AccountMenu: React.FC = () => {
  const session = useSession();
  const status = useSyncExternalStore(onSync, syncStatus);
  const notice = useSyncExternalStore(onSync, syncNotice);
  const waiting = useSyncExternalStore(onSync, settingsWaiting);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<'menu' | 'password' | 'delete'>('menu');
  const [text, setText] = useState('');
  const [msg, setMsg] = useState('');
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key); };
  }, [open]);
  if (!session) return null;
  const go = (v: typeof view) => { setView(v); setText(''); setMsg(''); };
  const run = async (f: () => Promise<void>, done = '') => {
    setMsg('One moment…');
    try { await f(); setText(''); setMsg(done); } catch (e) { setMsg(e instanceof Error ? e.message : String(e)); }
  };
  return (
    <div className="ws-menu-wrap" ref={ref}>
      <button type="button" className="ws-menu-btn" aria-haspopup="menu" aria-expanded={open} aria-label={`Account: ${session.email}`} title={`${session.email}. ${STATUS[status]}`} onClick={() => { setOpen((v) => !v); go('menu'); }}>
        <Icon name="user" size={16} />{status === 'offline' && <span className="acc-dot" />}
      </button>
      {open && (
        <div className="ws-menu acc-menu">
          <div className="acc-who">{session.email}<small>{STATUS[status]}</small></div>
          {view === 'menu' && (
            <>
              <button type="button" onClick={() => go('password')}>Change password</button>
              <button type="button" onClick={() => void session.signOut()}>Sign out</button>
              <button type="button" className="acc-danger" onClick={() => go('delete')}>Delete my account…</button>
            </>
          )}
          {view === 'password' && (
            <form onSubmit={(e) => { e.preventDefault(); void run(() => session.changePassword(text), 'Password changed.'); }}>
              <label>New password (8 or more characters)<input type="password" autoComplete="new-password" minLength={8} required value={text} onChange={(e) => setText(e.target.value)} autoFocus /></label>
              <button type="submit" className="acc-go">Save password</button>
              <button type="button" onClick={() => go('menu')}>Back</button>
            </form>
          )}
          {view === 'delete' && (
            <form onSubmit={(e) => { e.preventDefault(); void run(session.deleteAccount); }}>
              <label>This removes your login, paper account, settings and backtests for good. Type DELETE to confirm.<input value={text} onChange={(e) => setText(e.target.value)} autoFocus /></label>
              <button type="submit" className="acc-go bad" disabled={text !== 'DELETE'}>Delete my account</button>
              <button type="button" onClick={() => go('menu')}>Back</button>
            </form>
          )}
          {msg && <p className="acc-msg" role="status">{msg}</p>}
        </div>
      )}
      {notice && <div className="acc-notice" role="alert">{notice}<button type="button" onClick={clearNotice}>OK</button></div>}
      {!notice && waiting && (
        <div className="acc-notice" role="status">
          Settings were changed on another device. Refresh when it suits you to see them here.
          <button type="button" onClick={() => window.location.reload()}>Refresh</button>
          <button type="button" className="quiet" onClick={settingsLater}>Later</button>
        </div>
      )}
    </div>
  );
};
export default AccountMenu;
