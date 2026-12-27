import { createContext, useContext } from 'react';

export interface Session {
  email: string;
  signOut: () => Promise<void>;
  changePassword: (password: string) => Promise<void>;
  deleteAccount: () => Promise<void>;
}
/** Null while the app runs without accounts */
export const SessionContext = createContext<Session | null>(null);
export const useSession = () => useContext(SessionContext);
