import { useEffect, useState } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { useAuth } from '../contexts/AuthContext';

// Mirrors firestore.rules' isAdmin(): an admins/{uid} document must exist.
export const useIsAdmin = () => {
  const { user, isDemoMode } = useAuth();
  const [isAdmin, setIsAdmin] = useState(false);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    // A demo/guest session has no real uid and no admins/{uid} document --
    // it can never legitimately be an admin. Several consumers of this hook
    // (CRM.tsx, Automation.tsx) gate admin-only UI on `isAdmin` alone with no
    // separate `!isDemoMode` check of their own, so reporting true here was a
    // real way for any demo visitor to see "All accounts (Admin)" controls.
    if (isDemoMode || !user) {
      setIsAdmin(false);
      setChecking(false);
      return;
    }

    let cancelled = false;
    setChecking(true);
    getDoc(doc(db, 'admins', user.uid))
      .then((snapshot) => {
        if (!cancelled) setIsAdmin(snapshot.exists());
      })
      .catch((error) => {
        console.error('Admin status check failed:', error);
        if (!cancelled) setIsAdmin(false);
      })
      .finally(() => {
        if (!cancelled) setChecking(false);
      });

    return () => {
      cancelled = true;
    };
  }, [user, isDemoMode]);

  return { isAdmin, checking };
};
