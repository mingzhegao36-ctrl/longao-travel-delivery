import { createContext, useContext } from 'react';
import type { StaffApi, StaffMe } from '@/lib/longao-business';

export const LongaoAuthContext = createContext<{
  me: StaffMe | null;
  api: StaffApi | null;
  loading: boolean;
  error: string;
  signIn(username: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  leave(): void;
} | null>(null);

export function useLongaoAuth() {
  const value = useContext(LongaoAuthContext);
  if (!value) throw new Error('LongaoAuthProvider is required');
  return value;
}
