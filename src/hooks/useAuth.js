import { useEffect, useRef, useState } from 'react';
import { isSupabaseConfigured, supabase, SUPABASE_AUTH_STORAGE_KEY } from '../lib/supabaseClient';
import { observeAuthSession } from '../services/authSession.mjs';
import { authDiagnostics, authErrorDetails, recordAuthLocks, watchAuthEnvironment } from '../services/authDiagnostics.mjs';

export function useAuth() {
  const [session, setSession] = useState(null);
  const [profileState, setProfileState] = useState(null);
  const [loading, setLoading] = useState(isSupabaseConfigured);
  const [recoveryError, setRecoveryError] = useState('');
  const userId = session?.user?.id || null;
  const profile = profileState?.id === userId ? profileState : null;
  const activeUser = useRef(userId), profileRequest = useRef(0);
  activeUser.current = userId;

  async function loadProfile(userId) {
    if (!supabase) return null;
    const request = ++profileRequest.current;
    try {
      const { data, error } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', userId)
        .maybeSingle();

      if (error) throw error;
      if (request === profileRequest.current && activeUser.current === userId) setProfileState(data);
      return data;
    } catch (error) {
      console.warn('[auth] profile load failed');
      authDiagnostics.record('profile_failed', authErrorDetails(error));
      if (request === profileRequest.current && activeUser.current === userId) setProfileState(null);
      return null;
    }
  }

  useEffect(() => {
    if (!supabase) return undefined;

    const stopEnvironment = watchAuthEnvironment();
    const stopSession = observeAuthSession(supabase.auth, {
      diagnose(step, { error, ...details }) {
        authDiagnostics.record(step, { ...details, ...(error ? authErrorDetails(error) : {}) });
        if (step === 'restore_timeout') recordAuthLocks(SUPABASE_AUTH_STORAGE_KEY);
      },
      onSession(nextSession) {
        setSession(nextSession);
        setRecoveryError('');
        setLoading(false);
      },
      onError(code) {
        setRecoveryError(code);
        setLoading(false);
      },
    });
    return () => { stopSession(); stopEnvironment(); };
  }, []);

  useEffect(() => {
    if (userId) loadProfile(userId);
    else setProfileState(null);
    return () => { profileRequest.current++; };
  }, [userId]);

  async function signIn(email, password) {
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
  }

  async function signUp(email, password, displayName) {
    const { error } = await supabase.auth.signUp({
      email,
      password,
      options: { data: { name: displayName || email.split('@')[0] } },
    });
    if (error) throw error;
  }

  async function signOut() {
    const { error } = await supabase.auth.signOut();
    if (error) throw error;
  }

  async function updateProfile(updates) {
    if (!userId || activeUser.current !== userId) throw new Error('로그인이 필요합니다.');
    const request = ++profileRequest.current;
    // The database enforces this allowlist too; never send a profile's role or id.
    const editable = {};
    for (const key of ['display_name', 'avatar_color']) {
      if (Object.hasOwn(updates, key)) editable[key] = updates[key];
    }
    const { data, error } = await supabase
      .from('profiles')
      .update({ ...editable, updated_at: new Date().toISOString() })
      .eq('id', session.user.id)
      .select()
      .single();
    if (error) throw error;
    if (request === profileRequest.current && activeUser.current === data.id) setProfileState(data);
  }

  return {
    configured: isSupabaseConfigured,
    loading,
    recoveryError,
    session,
    userId,
    profile,
    isOwner: ['owner', 'admin'].includes(profile?.role),
    signIn,
    signUp,
    signOut,
    updateProfile,
    refreshProfile: () => session && loadProfile(session.user.id),
  };
}
