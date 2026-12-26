import {
  mapInteractionApiError,
  mergeContextualDrugOutcomes,
  type InteractionApiErrorPayload,
  type MappedInteractionApiError,
} from "@/components/clinical/interaction-helpers";
import { runProgressiveContextualBatchLoop } from "@/components/clinical/InteractionSharedCards";
import type { DailyFeatureQuotaSnapshot } from "@/lib/auth/features";
import type {
  ContextualDrugOutcome,
  ContextualInteractionResponse,
  ContextualInteractionType,
  PendingContextualDrug,
} from "@/lib/clinical/contextual-interactions";
import type { InteractionCheckResponse } from "@/lib/clinical/interaction-engine";

export type InteractionResultTab = "drug" | "food" | "disease";

export interface ContextualTabSessionState {
  status: "idle" | "loading" | "batching" | "ready" | "error";
  drugResults: ContextualDrugOutcome[];
  pendingDrugs: PendingContextualDrug[];
  batchProgress: { completed: number; total: number } | null;
  batchWasStopped: boolean;
  accessNotice: MappedInteractionApiError | null;
  byokMaskedAtError: string | null;
  retryingDrugNorm: string | null;
  showNoneSection: boolean;
}

export interface ContextualSessionCoordinator {
  activeSessionToken: string | null;
  sessionEpoch: number;
  inFlightInitialTokenPromise: Promise<void> | null;
}

export const CONTEXTUAL_SESSION_EXPIRED_MESSAGE =
  "Sesi pemeriksaan sudah berakhir. Tekan Periksa Interaksi kembali untuk memuat tab ini.";

export function createInitialContextualTabState(): ContextualTabSessionState {
  return {
    status: "idle",
    drugResults: [],
    pendingDrugs: [],
    batchProgress: null,
    batchWasStopped: false,
    accessNotice: null,
    byokMaskedAtError: null,
    retryingDrugNorm: null,
    showNoneSection: false,
  };
}

export function buildPendingContextualDrugs(
  targetResult: InteractionCheckResponse,
): PendingContextualDrug[] {
  return targetResult.resolvedIngredients.map((ing) => ({
    drugNorm: ing.norm,
    displayName: ing.displayName,
    usanName: ing.usanName,
    searchTerms: ing.searchTerms.slice(0, 12),
    sourceBrands: ing.sourceBrands,
  }));
}

export function getContextualLabel(type: ContextualInteractionType): string {
  return type === "food" ? "obat–makanan" : "obat–penyakit";
}

export function computeContextualByokRestored(params: {
  accessNotice: MappedInteractionApiError | null;
  hasByokKey: boolean;
  maskedByokKey: string | null;
  byokModalOpen: boolean;
  byokMaskedAtError: string | null;
}): boolean {
  if (params.accessNotice?.type !== "byok_required") return false;
  if (!params.hasByokKey || params.byokModalOpen) return false;
  return (
    !params.accessNotice.isInvalidKey ||
    params.maskedByokKey !== params.byokMaskedAtError
  );
}

function waitForPromiseOrAbort(
  promise: Promise<void>,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const onAbort = () => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.finally(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    });
  });
}

function handleContextualLoopFailure(params: {
  type: ContextualInteractionType;
  loopOutcome:
    | { status: "completed" }
    | { status: "aborted" }
    | { status: "auth_required" }
    | { status: "error"; mappedError: MappedInteractionApiError }
    | { status: "network_error" };
  maskedByokKey: string | null;
  updateState: (
    updater: (prev: ContextualTabSessionState) => ContextualTabSessionState,
  ) => void;
  onQuotaExceeded: (quota: DailyFeatureQuotaSnapshot | null) => void;
  onUnauthorized: () => void;
}) {
  const { loopOutcome, type, maskedByokKey, updateState } = params;
  const contextLabel = getContextualLabel(type);

  if (loopOutcome.status === "completed") {
    updateState((prev) => ({
      ...prev,
      status: "ready",
      pendingDrugs: [],
      batchProgress: null,
      batchWasStopped: false,
      accessNotice: null,
      byokMaskedAtError: null,
      retryingDrugNorm: null,
    }));
  } else if (loopOutcome.status === "aborted") {
    updateState((prev) => ({
      ...prev,
      status: "ready",
      batchProgress: null,
      batchWasStopped: true,
    }));
  } else if (loopOutcome.status === "auth_required") {
    params.onUnauthorized();
  } else if (loopOutcome.status === "error") {
    if (loopOutcome.mappedError.type === "quota_exceeded") {
      params.onQuotaExceeded(loopOutcome.mappedError.quota);
    }
    updateState((prev) => ({
      ...prev,
      status: prev.drugResults.length > 0 ? "ready" : "error",
      batchProgress: null,
      batchWasStopped: true,
      accessNotice: loopOutcome.mappedError,
      byokMaskedAtError:
        loopOutcome.mappedError.type === "byok_required"
          ? maskedByokKey
          : null,
    }));
  } else if (loopOutcome.status === "network_error") {
    updateState((prev) => ({
      ...prev,
      status: prev.drugResults.length > 0 ? "ready" : "error",
      batchProgress: null,
      batchWasStopped: true,
      accessNotice: {
        type: "error",
        message: `Koneksi terputus saat melanjutkan verifikasi interaksi ${contextLabel}. Hasil yang sudah terverifikasi tetap ditampilkan.`,
      },
      byokMaskedAtError: null,
    }));
  }
}

export interface ExecuteContextualTabLoadParams {
  type: ContextualInteractionType;
  result: InteractionCheckResponse | null;
  coordinator: ContextualSessionCoordinator;
  getState: () => ContextualTabSessionState;
  updateState: (
    updater: (prev: ContextualTabSessionState) => ContextualTabSessionState,
  ) => void;
  controller: AbortController;
  isControllerCurrent: () => boolean;
  clearController: () => void;
  maskedByokKey: string | null;
  resumeFromPartial?: boolean;
  batchSize?: number;
  fetchFn: typeof fetch;
  buildHeaders: () => HeadersInit;
  onLoadingStageReset?: () => void;
  onQuotaSync: (
    payload: Pick<ContextualInteractionResponse, "aiAccessUsed" | "quota">,
  ) => void;
  onQuotaExceeded: (quota: DailyFeatureQuotaSnapshot | null) => void;
  onUnauthorized: () => void;
}

/**
 * Coordinates lazy loading and progressive batch resumption for Food/Disease tabs,
 * serializing the first unconsumed session token fetch so concurrent clicks on Tab 2
 * and Tab 3 reuse the refreshed `quotaConsumed: true` token instead of double-charging.
 */
export async function executeContextualTabLoad(
  params: ExecuteContextualTabLoadParams,
): Promise<void> {
  const {
    type,
    result,
    coordinator,
    getState,
    updateState,
    controller,
    isControllerCurrent,
    clearController,
    maskedByokKey,
    resumeFromPartial = false,
    fetchFn,
    buildHeaders,
  } = params;
  const contextLabel = getContextualLabel(type);
  const requestEpoch = coordinator.sessionEpoch;
  const isStale = () =>
    controller.signal.aborted ||
    !isControllerCurrent() ||
    coordinator.sessionEpoch !== requestEpoch;

  const currentState = getState();
  const canResumePartial =
    resumeFromPartial &&
    currentState.drugResults.length > 0 &&
    currentState.pendingDrugs.length > 0;

  if (!result) {
    clearController();
    updateState((prev) => ({
      ...prev,
      status: "error",
      batchProgress: null,
      accessNotice: {
        type: "error",
        message: CONTEXTUAL_SESSION_EXPIRED_MESSAGE,
      },
      byokMaskedAtError: null,
      retryingDrugNorm: null,
    }));
    return;
  }

  if (canResumePartial) {
    while (coordinator.inFlightInitialTokenPromise && !isStale()) {
      await waitForPromiseOrAbort(
        coordinator.inFlightInitialTokenPromise,
        controller.signal,
      );
    }
    if (isStale()) {
      return;
    }

    const sessionToken = coordinator.activeSessionToken;
    if (!sessionToken) {
      clearController();
      updateState((prev) => ({
        ...prev,
        status: "error",
        batchProgress: null,
        accessNotice: {
          type: "error",
          message: CONTEXTUAL_SESSION_EXPIRED_MESSAGE,
        },
        byokMaskedAtError: null,
        retryingDrugNorm: null,
      }));
      return;
    }

    const remainingPending = [...currentState.pendingDrugs];
    params.onLoadingStageReset?.();
    updateState((prev) => ({
      ...prev,
      status: "batching",
      batchProgress: { completed: 0, total: remainingPending.length },
      batchWasStopped: false,
      accessNotice: null,
      byokMaskedAtError: null,
      retryingDrugNorm: null,
    }));

    const loopOutcome = await runProgressiveContextualBatchLoop({
      type,
      pendingDrugs: remainingPending,
      sessionToken,
      batchSize: params.batchSize,
      signal: controller.signal,
      fetchFn,
      buildHeaders,
      onChunkSuccess: (outcomes, completed, total, refreshedToken) => {
        if (isStale()) return;
        if (refreshedToken) {
          coordinator.activeSessionToken = refreshedToken;
        }
        const completedNorms = new Set(outcomes.map((o) => o.drugNorm));
        updateState((prev) => ({
          ...prev,
          drugResults: mergeContextualDrugOutcomes(prev.drugResults, outcomes),
          pendingDrugs: prev.pendingDrugs.filter(
            (drug) => !completedNorms.has(drug.drugNorm),
          ),
          batchProgress: { completed, total },
        }));
      },
    });

    if (isStale()) {
      return;
    }
    clearController();
    handleContextualLoopFailure({
      type,
      loopOutcome,
      maskedByokKey,
      updateState,
      onQuotaExceeded: params.onQuotaExceeded,
      onUnauthorized: params.onUnauthorized,
    });
    return;
  }

  const requestedDrugs = buildPendingContextualDrugs(result);
  if (requestedDrugs.length === 0) {
    clearController();
    updateState(() => ({
      ...createInitialContextualTabState(),
      status: "ready",
    }));
    return;
  }

  params.onLoadingStageReset?.();
  updateState(() => ({
    ...createInitialContextualTabState(),
    status: "loading",
  }));

  while (coordinator.inFlightInitialTokenPromise && !isStale()) {
    await waitForPromiseOrAbort(
      coordinator.inFlightInitialTokenPromise,
      controller.signal,
    );
  }
  if (isStale()) {
    return;
  }

  const sessionToken = coordinator.activeSessionToken;
  if (!sessionToken) {
    clearController();
    updateState((prev) => ({
      ...prev,
      status: "error",
      batchProgress: null,
      accessNotice: {
        type: "error",
        message: CONTEXTUAL_SESSION_EXPIRED_MESSAGE,
      },
      byokMaskedAtError: null,
      retryingDrugNorm: null,
    }));
    return;
  }

  let resolveGate!: () => void;
  const gatePromise = new Promise<void>((resolve) => {
    resolveGate = resolve;
  });
  coordinator.inFlightInitialTokenPromise = gatePromise;

  const releaseGate = () => {
    if (coordinator.inFlightInitialTokenPromise === gatePromise) {
      coordinator.inFlightInitialTokenPromise = null;
    }
    resolveGate();
  };

  let initialData: ContextualInteractionResponse | null = null;
  try {
    const response = await fetchFn("/api/interactions/contextual", {
      method: "POST",
      headers: buildHeaders(),
      body: JSON.stringify({
        type,
        sessionToken,
        drugs: requestedDrugs,
        batchMode: "progressive",
      }),
      signal: controller.signal,
      cache: "no-store",
    });

    const payload = (await response.json().catch(() => ({}))) as
      | ContextualInteractionResponse
      | InteractionApiErrorPayload;

    if (isStale()) {
      return;
    }

    if (!response.ok) {
      clearController();
      const mapped = mapInteractionApiError(
        response.status,
        payload as InteractionApiErrorPayload,
      );

      if (mapped.type === "auth_required") {
        params.onUnauthorized();
        return;
      }

      if (mapped.type === "quota_exceeded") {
        params.onQuotaExceeded(mapped.quota);
      }

      updateState((prev) => ({
        ...prev,
        status: "error",
        batchProgress: null,
        accessNotice: mapped,
        byokMaskedAtError: mapped.type === "byok_required" ? maskedByokKey : null,
      }));
      return;
    }

    const data = payload as ContextualInteractionResponse;
    if (data.refreshedSessionToken) {
      coordinator.activeSessionToken = data.refreshedSessionToken;
    }
    initialData = data;
  } catch {
    if (isStale()) {
      return;
    }
    clearController();
    updateState((prev) => ({
      ...prev,
      status: "error",
      batchProgress: null,
      accessNotice: {
        type: "error",
        message: `Koneksi terputus saat memeriksa interaksi ${contextLabel}. Periksa jaringan internet Anda lalu coba kembali.`,
      },
      byokMaskedAtError: null,
    }));
    return;
  } finally {
    releaseGate();
  }

  if (!initialData || isStale()) {
    return;
  }

  params.onQuotaSync(initialData);

  const initialOutcomes = Array.isArray(initialData.drugResults)
    ? initialData.drugResults
    : [];
  const remainingPending = Array.isArray(initialData.pendingDrugs)
    ? initialData.pendingDrugs
    : [];

  if (remainingPending.length === 0) {
    clearController();
    updateState((prev) => ({
      ...prev,
      status: "ready",
      drugResults: initialOutcomes,
      pendingDrugs: [],
      batchProgress: null,
      batchWasStopped: false,
      accessNotice: null,
      byokMaskedAtError: null,
    }));
    return;
  }

  params.onLoadingStageReset?.();
  updateState((prev) => ({
    ...prev,
    status: "batching",
    drugResults: initialOutcomes,
    pendingDrugs: remainingPending,
    batchProgress: { completed: 0, total: remainingPending.length },
    batchWasStopped: false,
    accessNotice: null,
    byokMaskedAtError: null,
  }));

  const loopOutcome = await runProgressiveContextualBatchLoop({
    type,
    pendingDrugs: remainingPending,
    sessionToken: coordinator.activeSessionToken ?? sessionToken,
    batchSize: initialData.batchSize,
    signal: controller.signal,
    fetchFn,
    buildHeaders,
    onChunkSuccess: (outcomes, completed, total, refreshedToken) => {
      if (isStale()) return;
      if (refreshedToken) {
        coordinator.activeSessionToken = refreshedToken;
      }
      const completedNorms = new Set(outcomes.map((o) => o.drugNorm));
      updateState((prev) => ({
        ...prev,
        drugResults: mergeContextualDrugOutcomes(prev.drugResults, outcomes),
        pendingDrugs: prev.pendingDrugs.filter(
          (drug) => !completedNorms.has(drug.drugNorm),
        ),
        batchProgress: { completed, total },
      }));
    },
  });

  if (isStale()) {
    return;
  }

  clearController();
  handleContextualLoopFailure({
    type,
    loopOutcome,
    maskedByokKey,
    updateState,
    onQuotaExceeded: params.onQuotaExceeded,
    onUnauthorized: params.onUnauthorized,
  });
}

export interface ExecuteContextualSingleDrugRetryParams {
  type: ContextualInteractionType;
  drugNorm: string;
  result: InteractionCheckResponse | null;
  coordinator: ContextualSessionCoordinator;
  getState: () => ContextualTabSessionState;
  updateState: (
    updater: (prev: ContextualTabSessionState) => ContextualTabSessionState,
  ) => void;
  controller: AbortController;
  isControllerCurrent: () => boolean;
  clearController: () => void;
  maskedByokKey: string | null;
  fetchFn: typeof fetch;
  buildHeaders: () => HeadersInit;
  onQuotaSync: (
    payload: Pick<ContextualInteractionResponse, "aiAccessUsed" | "quota">,
  ) => void;
  onQuotaExceeded: (quota: DailyFeatureQuotaSnapshot | null) => void;
  onUnauthorized: () => void;
}

/**
 * Retries a single unverified contextual drug with strict AbortController and session
 * epoch guards so stale responses from a previous session can never pollute state or tokens.
 */
export async function executeContextualSingleDrugRetry(
  params: ExecuteContextualSingleDrugRetryParams,
): Promise<void> {
  const {
    type,
    drugNorm,
    result,
    coordinator,
    getState,
    updateState,
    controller,
    isControllerCurrent,
    clearController,
    maskedByokKey,
    fetchFn,
    buildHeaders,
  } = params;

  if (!result) {
    clearController();
    return;
  }

  const current = getState();
  if (
    current.retryingDrugNorm !== null ||
    current.status === "loading" ||
    current.status === "batching"
  ) {
    clearController();
    return;
  }

  const sessionToken = coordinator.activeSessionToken;
  if (!sessionToken) {
    clearController();
    updateState((prev) => ({
      ...prev,
      accessNotice: {
        type: "error",
        message: CONTEXTUAL_SESSION_EXPIRED_MESSAGE,
      },
      byokMaskedAtError: null,
    }));
    return;
  }

  const normalizedNorm = drugNorm.trim().toLowerCase();
  const targetDrug = buildPendingContextualDrugs(result).find(
    (d) => d.drugNorm === normalizedNorm,
  );
  if (!targetDrug) {
    clearController();
    return;
  }

  const requestEpoch = coordinator.sessionEpoch;
  const isStale = () =>
    controller.signal.aborted ||
    !isControllerCurrent() ||
    coordinator.sessionEpoch !== requestEpoch;

  const contextLabel = getContextualLabel(type);
  updateState((prev) => ({
    ...prev,
    retryingDrugNorm: targetDrug.drugNorm,
    accessNotice: null,
    byokMaskedAtError: null,
  }));

  try {
    const response = await fetchFn("/api/interactions/contextual", {
      method: "POST",
      headers: buildHeaders(),
      body: JSON.stringify({
        type,
        sessionToken,
        drugs: [targetDrug],
        batchMode: "full",
      }),
      signal: controller.signal,
      cache: "no-store",
    });

    const payload = (await response.json().catch(() => ({}))) as
      | ContextualInteractionResponse
      | InteractionApiErrorPayload;

    if (isStale()) {
      return;
    }

    if (!response.ok) {
      const mapped = mapInteractionApiError(
        response.status,
        payload as InteractionApiErrorPayload,
      );
      if (mapped.type === "auth_required") {
        params.onUnauthorized();
        return;
      }
      if (mapped.type === "quota_exceeded") {
        params.onQuotaExceeded(mapped.quota);
      }
      updateState((prev) => ({
        ...prev,
        accessNotice: mapped,
        byokMaskedAtError: mapped.type === "byok_required" ? maskedByokKey : null,
      }));
      return;
    }

    const retryData = payload as ContextualInteractionResponse;
    if (retryData.refreshedSessionToken) {
      coordinator.activeSessionToken = retryData.refreshedSessionToken;
    }
    const incomingOutcomes = Array.isArray(retryData.drugResults)
      ? retryData.drugResults
      : [];
    updateState((prev) => ({
      ...prev,
      drugResults: mergeContextualDrugOutcomes(
        prev.drugResults,
        incomingOutcomes,
      ),
    }));
    params.onQuotaSync(retryData);
  } catch {
    if (isStale()) {
      return;
    }
    updateState((prev) => ({
      ...prev,
      accessNotice: {
        type: "error",
        message: `Koneksi terganggu saat memverifikasi ulang interaksi ${contextLabel}. Silakan coba kembali.`,
      },
      byokMaskedAtError: null,
    }));
  } finally {
    if (isControllerCurrent()) {
      clearController();
    }
    if (!isStale()) {
      updateState((prev) => ({
        ...prev,
        retryingDrugNorm: null,
      }));
    }
  }
}
