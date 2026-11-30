"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { ByokSettingsModal } from "@/components/byok/ByokSettingsModal";
import {
  createEmptyDailyUsageMap,
  type AiFeatureKey,
  type DailyFeatureQuotaSnapshot,
} from "@/lib/auth/features";
import type { ClientAccountUser } from "@/lib/auth/profile";
import {
  clearStoredByokKey,
  getStoredByokKey,
  maskByokKey,
  setStoredByokKey,
  subscribeByokStorage,
} from "@/lib/client/byok-storage";
import { createBrowserSupabaseClient } from "@/lib/supabase/client";

export interface AccountContextValue {
  user: ClientAccountUser | null;
  isLoading: boolean;
  isSigningOut: boolean;
  hasByokKey: boolean;
  maskedByokKey: string | null;
  byokModalOpen: boolean;
  byokModalReason: string | null;
  openByokModal: (reason?: string | null) => void;
  closeByokModal: () => void;
  saveVerifiedByokKey: (apiKey: string) => void;
  removeByokKey: () => void;
  getFeatureQuota: (featureKey: AiFeatureKey) => DailyFeatureQuotaSnapshot;
  updateFeatureQuota: (snapshot: DailyFeatureQuotaSnapshot) => void;
  refreshAccount: () => Promise<void>;
  signOut: () => Promise<void>;
}

const AccountContext = React.createContext<AccountContextValue | null>(null);
const DEFAULT_USAGE_MAP = createEmptyDailyUsageMap();

function getServerByokSnapshot(): string | null {
  return null;
}

function getClientByokSnapshot(): string | null {
  return getStoredByokKey();
}

async function fetchAccountSnapshot(): Promise<ClientAccountUser | null> {
  try {
    const response = await fetch("/api/auth/me", {
      method: "GET",
      cache: "no-store",
    });
    if (!response.ok) {
      return null;
    }

    const payload = (await response.json().catch(() => ({}))) as {
      authenticated?: boolean;
      user?: ClientAccountUser | null;
    };

    if (payload.authenticated && payload.user) {
      return payload.user;
    }
    return null;
  } catch {
    return null;
  }
}

export function AccountProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [user, setUser] = React.useState<ClientAccountUser | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [isSigningOut, setIsSigningOut] = React.useState(false);

  const storedByokKey = React.useSyncExternalStore(
    subscribeByokStorage,
    getClientByokSnapshot,
    getServerByokSnapshot,
  );

  const [byokModalOpen, setByokModalOpen] = React.useState(false);
  const [byokModalReason, setByokModalReason] = React.useState<string | null>(
    null,
  );

  const refreshAccount = React.useCallback(async () => {
    const nextUser = await fetchAccountSnapshot();
    setUser(nextUser);
    setIsLoading(false);
  }, []);

  React.useEffect(() => {
    let active = true;

    async function syncSession() {
      const nextUser = await fetchAccountSnapshot();
      if (!active) return;
      setUser(nextUser);
      setIsLoading(false);
    }

    void syncSession();

    let unsubscribe: (() => void) | null = null;
    try {
      const supabase = createBrowserSupabaseClient();
      const { data } = supabase.auth.onAuthStateChange((event) => {
        if (
          event === "SIGNED_IN" ||
          event === "SIGNED_OUT" ||
          event === "TOKEN_REFRESHED" ||
          event === "USER_UPDATED"
        ) {
          void syncSession();
        }
      });
      unsubscribe = () => {
        data.subscription.unsubscribe();
      };
    } catch {
      // Tetap aman saat env browser belum tersedia pada build statis / pengujian
    }

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);

  const openByokModal = React.useCallback((reason?: string | null) => {
    setByokModalReason(reason ?? null);
    setByokModalOpen(true);
  }, []);

  const closeByokModal = React.useCallback(() => {
    setByokModalOpen(false);
    setByokModalReason(null);
  }, []);

  const handleModalOpenChange = React.useCallback((nextOpen: boolean) => {
    setByokModalOpen(nextOpen);
    if (!nextOpen) {
      setByokModalReason(null);
    }
  }, []);

  const saveVerifiedByokKey = React.useCallback((apiKey: string) => {
    setStoredByokKey(apiKey);
  }, []);

  const removeByokKey = React.useCallback(() => {
    clearStoredByokKey();
  }, []);

  const getFeatureQuota = React.useCallback(
    (featureKey: AiFeatureKey): DailyFeatureQuotaSnapshot => {
      return user?.dailyUsage?.[featureKey] ?? DEFAULT_USAGE_MAP[featureKey];
    },
    [user],
  );

  const updateFeatureQuota = React.useCallback(
    (snapshot: DailyFeatureQuotaSnapshot) => {
      setUser((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          dailyUsage: {
            ...prev.dailyUsage,
            [snapshot.featureKey]: snapshot,
          },
        };
      });
    },
    [],
  );

  const signOut = React.useCallback(async () => {
    setIsSigningOut(true);
    try {
      try {
        const supabase = createBrowserSupabaseClient();
        await supabase.auth.signOut();
      } catch {
        // Lanjutkan pembersihan sesi melalui handler server
      }

      await fetch("/api/auth/logout", {
        method: "POST",
        cache: "no-store",
      }).catch(() => undefined);

      setUser(null);
      router.push("/login");
      router.refresh();
    } finally {
      setIsSigningOut(false);
    }
  }, [router]);

  const hasByokKey = storedByokKey !== null;
  const maskedByokKey = storedByokKey ? maskByokKey(storedByokKey) : null;

  const value = React.useMemo<AccountContextValue>(
    () => ({
      user,
      isLoading,
      isSigningOut,
      hasByokKey,
      maskedByokKey,
      byokModalOpen,
      byokModalReason,
      openByokModal,
      closeByokModal,
      saveVerifiedByokKey,
      removeByokKey,
      getFeatureQuota,
      updateFeatureQuota,
      refreshAccount,
      signOut,
    }),
    [
      user,
      isLoading,
      isSigningOut,
      hasByokKey,
      maskedByokKey,
      byokModalOpen,
      byokModalReason,
      openByokModal,
      closeByokModal,
      saveVerifiedByokKey,
      removeByokKey,
      getFeatureQuota,
      updateFeatureQuota,
      refreshAccount,
      signOut,
    ],
  );

  return (
    <AccountContext.Provider value={value}>
      {children}
      <ByokSettingsModal
        open={byokModalOpen}
        onOpenChange={handleModalOpenChange}
        hasByokKey={hasByokKey}
        maskedByokKey={maskedByokKey}
        reason={byokModalReason}
        onSaveVerifiedKey={saveVerifiedByokKey}
        onRemoveKey={removeByokKey}
      />
    </AccountContext.Provider>
  );
}

export function useAccount(): AccountContextValue {
  const ctx = React.useContext(AccountContext);
  if (!ctx) {
    return {
      user: null,
      isLoading: false,
      isSigningOut: false,
      hasByokKey: false,
      maskedByokKey: null,
      byokModalOpen: false,
      byokModalReason: null,
      openByokModal: () => {},
      closeByokModal: () => {},
      saveVerifiedByokKey: () => {},
      removeByokKey: () => {},
      getFeatureQuota: (featureKey) => DEFAULT_USAGE_MAP[featureKey],
      updateFeatureQuota: () => {},
      refreshAccount: async () => {},
      signOut: async () => {},
    };
  }
  return ctx;
}
