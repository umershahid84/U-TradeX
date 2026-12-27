import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import { Logo } from '../components/Logo';
import { applyUi, loadUi } from '../utils/uiSettings';
import { bridgeMode, setBridgeUser } from './bridge';
import { SessionContext, type Session } from './session';
import { supabase } from './supabase';
import { flush, importGuest, leave, prepare, startSync } from './sync';
import './cloud.css';

// loaded only after the user's data is in place: the app reads it as it starts
const App = React.lazy(() => import('../App'));

const SKIP = 'cloud:skip';
const MIN_PASSWORD = 8;
const friendly = (e: unknown) => {
  const m = e instanceof Error ? e.message : String(e);
  if (/invalid login credentials/i.test(m)) return 'Wrong email or password';
  if (/email not confirmed/i.test(m)) return 'Open the confirmation link we emailed you first, then sign in';
  if (/failed to fetch|network/i.test(m)) return 'No connection to the account server. Check your internet connection and try again';
  if (/rate limit/i.test(m)) return 'Too many emails were sent just now. Wait a while and try again';
  return m;
};

const Shell: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <main className="auth">
    <div className="auth-card">
      <div className="auth-brand"><Logo size={34} /><b>U-Trade<span>X</span></b></div>
      <h1>{title}</h1>
      {children}
    </div>
  </main>
);

type Mode = 'in' | 'up' | 'forgot';
const AuthForm: React.FC<{ onSkip?: () => void }> = ({ onSkip }) => {
  const [mode, setMode] = useState<Mode>('in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [info, setInfo] = useState('');
  const go = (m: Mode) => { setMode(m); setErr(''); setInfo(''); };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(''); setInfo('');
    try {
      const back = window.location.origin;
      if (mode === 'in') {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
      } else if (mode === 'up') {
        const { data, error } = await supabase.auth.signUp({ email, password, options: { emailRedirectTo: back } });
        if (error) throw error;
        if (!data.session) setInfo('Check your email and open the link to finish. If you already have an account, sign in or reset your password.');
      } else {
        const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: back });
        if (error) throw error;
        setInfo('If that address has an account, a link to choose a new password is on its way.');
      }
    } catch (x) {
      setErr(friendly(x));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Shell title={mode === 'in' ? 'Sign in' : mode === 'up' ? 'Create your account' : 'Reset your password'}>
      <form onSubmit={submit}>
        <label>Email<input type="email" name="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus /></label>
        {mode !== 'forgot' && (
          <label>Password
            <input type="password" name="password" autoComplete={mode === 'in' ? 'current-password' : 'new-password'} required minLength={mode === 'up' ? MIN_PASSWORD : undefined} value={password} onChange={(e) => setPassword(e.target.value)} />
            {mode === 'up' && <small>At least {MIN_PASSWORD} characters</small>}
          </label>
        )}
        {err && <p className="auth-err" role="alert">{err}</p>}
        {info && <p className="auth-info" role="status">{info}</p>}
        <button type="submit" className="auth-main" disabled={busy}>{busy ? 'One moment…' : mode === 'in' ? 'Sign in' : mode === 'up' ? 'Create account' : 'Send the link'}</button>
      </form>
      <div className="auth-links">
        {mode !== 'in' && <button type="button" onClick={() => go('in')}>Back to sign in</button>}
        {mode === 'in' && <><button type="button" onClick={() => go('up')}>Create an account</button><button type="button" onClick={() => go('forgot')}>Forgot password?</button></>}
      </div>
      {mode === 'up' && <p className="auth-note">Your paper account, watchlist, indicators, settings and backtests are saved to your account. Your Schwab or Moomoo login never is: it stays on your own computer.</p>}
      {onSkip && <button type="button" className="auth-skip" onClick={onSkip}>Use without an account on this computer</button>}
    </Shell>
  );
};

const NewPassword: React.FC<{ onDone: () => void }> = ({ onDone }) => {
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  return (
    <Shell title="Choose a new password">
      <form onSubmit={async (e) => {
        e.preventDefault();
        const { error } = await supabase.auth.updateUser({ password });
        if (error) setErr(friendly(error)); else onDone();
      }}>
        <label>New password<input type="password" autoComplete="new-password" required minLength={MIN_PASSWORD} value={password} onChange={(e) => setPassword(e.target.value)} autoFocus /><small>At least {MIN_PASSWORD} characters</small></label>
        {err && <p className="auth-err" role="alert">{err}</p>}
        <button type="submit" className="auth-main">Save password</button>
      </form>
    </Shell>
  );
};

type Stage = 'loading' | 'out' | 'preparing' | 'offer' | 'ready' | 'error' | 'guest' | 'leaving';

/** Signs the user in, brings their data into this browser, then opens the app */
export const CloudRoot: React.FC = () => {
  const [stage, setStage] = useState<Stage>('loading');
  const [user, setUser] = useState<User | null>(null);
  const [recovery, setRecovery] = useState(false);
  const [err, setErr] = useState('');
  const current = useRef<string | null>(null);

  const open = useCallback(async (u: User) => {
    current.current = u.id;
    setUser(u);
    setStage('preparing');
    try {
      const start = await prepare(u.id);
      if (current.current !== u.id) return;
      setBridgeUser(u.id);
      applyUi(loadUi());
      setStage(start.kind === 'offer' ? 'offer' : 'ready');
    } catch (e) {
      setErr(friendly(e));
      setStage('error');
    }
  }, []);

  useEffect(() => {
    if (!bridgeMode && localStorage.getItem(SKIP) === '1') {
      setStage('guest');
      return;
    }
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') setRecovery(true);
      const u = session?.user ?? null;
      if (u) {
        // calls to Supabase must not be made inside this callback
        if (current.current !== u.id) setTimeout(() => void open(u), 0);
      } else if (current.current) {
        // signed out here, in another tab, or the login ended
        window.location.reload();
      } else setStage('out');
    });
    return () => data.subscription.unsubscribe();
  }, [open]);

  useEffect(() => (stage === 'ready' && user ? startSync(user.id) : undefined), [stage, user]);

  const end = useCallback(async (finish: () => Promise<unknown>) => {
    current.current = null;
    setStage('leaving'); // closes the app first, so it cannot write anything back
    await new Promise((r) => setTimeout(r, 50));
    await finish();
    leave();
    window.location.reload();
  }, []);

  const session = useMemo<Session | null>(() => (user ? {
    email: user.email ?? '',
    signOut: async () => {
      if (!(await flush()) && !window.confirm('Your last changes could not be saved to your account (no connection?). Sign out anyway and lose them?')) return;
      await end(() => supabase.auth.signOut({ scope: 'local' }));
    },
    changePassword: async (password) => {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw new Error(friendly(error));
    },
    deleteAccount: async () => {
      const { error } = await supabase.rpc('delete_my_account');
      if (error) throw new Error(friendly(error));
      await end(() => supabase.auth.signOut({ scope: 'local' }).catch(() => undefined));
    },
  } : null), [user, end]);

  const wait = <main className="auth"><p className="auth-wait">{stage === 'leaving' ? 'Signing out…' : 'Opening your account…'}</p></main>;
  if (stage === 'guest') return <Suspense fallback={wait}><App /></Suspense>;
  if (recovery && user) return <NewPassword onDone={() => setRecovery(false)} />;
  if (stage === 'out') return <AuthForm onSkip={bridgeMode ? undefined : () => { localStorage.setItem(SKIP, '1'); window.location.reload(); }} />;
  if (stage === 'offer') {
    return (
      <Shell title="Bring your existing data?">
        <p>This browser already has a paper account, watchlist or indicators from before you signed in.</p>
        <button type="button" className="auth-main" onClick={() => { importGuest(); applyUi(loadUi()); setStage('ready'); }}>Copy it into my account</button>
        <div className="auth-links"><button type="button" onClick={() => setStage('ready')}>Start with a new $100,000 paper account</button></div>
      </Shell>
    );
  }
  if (stage === 'error') {
    return (
      <Shell title="Your data could not be loaded">
        <p className="auth-err" role="alert">{err}</p>
        <button type="button" className="auth-main" onClick={() => user && void open(user)}>Try again</button>
        <div className="auth-links"><button type="button" onClick={() => void supabase.auth.signOut({ scope: 'local' })}>Sign out</button></div>
      </Shell>
    );
  }
  if (stage === 'ready') return <SessionContext.Provider value={session}><Suspense fallback={wait}><App /></Suspense></SessionContext.Provider>;
  return wait;
};
export default CloudRoot;
