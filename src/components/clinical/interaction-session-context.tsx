"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  CONTEXTUAL_SESSION_EXPIRED_MESSAGE,
  computeContextualByokRestored,
  createInitialContextualTabState,
  executeContextualSingleDrugRetry,
  executeContextualTabLoad,
  type ContextualSessionCoordinator,
  type ContextualTabSessionState,
  type InteractionResultTab,
} from "@/components/clinical/interaction-contextual-controller";
import {
  MAX_INTERACTION_DRUGS,
  MIN_INTERACTION_DRUGS,
  addInteractionBuilderItem,
  addInteractionBuilderItemsBulk,
  formatInteractionSummaryForClipboard,
  mapInteractionApiError,
  mergeBatchResultsIntoInteractionResponse,
  mergeRetriedPairIntoResult,
  removeInteractionBuilderItem,
  toBuilderItemFromExtractedDrug,
  toInteractionCheckPayload,
  type InteractionApiErrorPayload,
  type InteractionBuilderItem,
  type MappedInteractionApiError,
  type QuickInteractionPreset,
} from "@/components/clinical/interaction-helpers";
import {
  SCREENING_LOADING_STAGES,
  mapPrescriptionOcrApiError,
  runProgressiveInteractionBatchLoop,
  shouldShowAllClearInteractionBanner,
} from "@/components/clinical/InteractionSharedCards";
import { useAccount } from "@/components/providers/account-provider";
import type { DailyFeatureQuotaSnapshot } from "@/lib/auth/features";
import { buildAiRequestHeaders } from "@/lib/client/byok-storage";
import {
  extractImageFileFromClipboardData,
  preparePrescriptionImageForUpload,
  validateClientPrescriptionFile,
} from "@/lib/client/prescription-image";
import type { ContextualInteractionType } from "@/lib/clinical/contextual-interactions";
import {
  sortInteractionResults,
  type InteractionCheckResponse,
  type InteractionPairOutcome,
} from "@/lib/clinical/interaction-engine";
import type { ExtractedPrescriptionDrug } from "@/lib/services/prescription-ocr";

export {
  computeContextualByokRestored,
  createInitialContextualTabState,
  type ContextualTabSessionState,
  type InteractionResultTab,
};

export interface InteractionSessionInitialState {
  initialItems?: InteractionBuilderItem[];
  initialResult?: InteractionCheckResponse | null;
  initialStagedOcrItems?: ExtractedPrescriptionDrug[] | null;
  initialBatchProgress?: { completed: number; total: number } | null;
  initialBatchWasStopped?: boolean;
  initialAccessNotice?: MappedInteractionApiError | null;
  initialActiveResultTab?: InteractionResultTab;
  initialFoodTabState?: ContextualTabSessionState;
  initialDiseaseTabState?: ContextualTabSessionState;
}

export interface InteractionSessionContextValue {
  items: InteractionBuilderItem[];
  existingKeys: ReadonlySet<string>;
  builderFeedback: { tone: "info" | "warning"; message: string } | null;
  isChecking: boolean;
  loadingStageIndex: number;
  loadingStageText: string;
  result: InteractionCheckResponse | null;
  hasUnsyncedListChange: boolean;
  accessNotice: MappedInteractionApiError | null;
  isByokRestored: boolean;
  byokNoticeSource: "interaction" | "ocr" | null;
  retryingPairKey: string | null;
  showNoneSection: boolean;
  setShowNoneSection: React.Dispatch<React.SetStateAction<boolean>>;
  copiedSummary: boolean;
  isExtractingOcr: boolean;
  effectiveOcrError: string | null;
  stagedOcrItems: ExtractedPrescriptionDrug[] | null;
  ocrSessionId: number;
  isBatching: boolean;
  batchProgress: { completed: number; total: number } | null;
  batchWasStopped: boolean;
  sortedInteractions: InteractionPairOutcome[];
  notableInteractions: InteractionPairOutcome[];
  noneInteractions: InteractionPairOutcome[];
  canCheck: boolean;
  showAllClearBanner: boolean;
  interactionQuota: DailyFeatureQuotaSnapshot;
  isAdmin: boolean;
  isPro: boolean;
  isFree: boolean;
  openByokModal: (reason?: string | null) => void;
  handleUnauthorized: () => void;
  handleAddItem: (candidate: InteractionBuilderItem) => void;
  handleRemoveItem: (key: string) => void;
  handleClearList: () => void;
  handleApplyPreset: (preset: QuickInteractionPreset) => void;
  handlePrescriptionImageFile: (rawFile: File) => Promise<void>;
  handleConfirmOcrAppend: (confirmed: ExtractedPrescriptionDrug[]) => void;
  handleConfirmOcrReplace: (confirmed: ExtractedPrescriptionDrug[]) => void;
  handleConfirmOcrAndCheck: (confirmed: ExtractedPrescriptionDrug[]) => void;
  handleCancelOcr: () => void;
  handleRunCheck: () => Promise<void>;
  handleStopBatch: () => void;
  handleRetryUnverifiedPair: (target: InteractionPairOutcome) => Promise<void>;
  handleCopySummary: () => Promise<void>;
  activeResultTab: InteractionResultTab;
  foodTabState: ContextualTabSessionState;
  diseaseTabState: ContextualTabSessionState;
  isFoodByokRestored: boolean;
  isDiseaseByokRestored: boolean;
  handleSelectResultTab: (tab: InteractionResultTab) => void;
  handleStopContextualBatch: (type: ContextualInteractionType) => void;
  handleRetryContextualTab: (type: ContextualInteractionType) => Promise<void>;
  handleRetryUnverifiedContextualDrug: (
    type: ContextualInteractionType,
    drugNorm: string,
  ) => Promise<void>;
  setShowContextualNoneSection: (
    type: ContextualInteractionType,
    updater: boolean | ((prev: boolean) => boolean),
  ) => void;
}

const InteractionSessionContext =
  React.createContext<InteractionSessionContextValue | null>(null);

export interface InteractionSessionProviderProps
  extends InteractionSessionInitialState {
  children: React.ReactNode;
}

export function InteractionSessionProvider({
  children,
  initialItems = [],
  initialResult = null,
  initialStagedOcrItems = null,
  initialBatchProgress = null,
  initialBatchWasStopped = false,
  initialAccessNotice = null,
  initialActiveResultTab = "drug",
  initialFoodTabState,
  initialDiseaseTabState,
}: InteractionSessionProviderProps) {
  const router = useRouter();
  const pathname = usePathname();
  const {
    user,
    hasByokKey,
    maskedByokKey,
    byokModalOpen,
    getFeatureQuota,
    updateFeatureQuota,
    refreshAccount,
    openByokModal,
  } = useAccount();

  const [items, setItems] =
    React.useState<InteractionBuilderItem[]>(initialItems);
  const [builderFeedback, setBuilderFeedback] = React.useState<{
    tone: "info" | "warning";
    message: string;
  } | null>(null);
  const [isChecking, setIsChecking] = React.useState(false);
  const [loadingStageIndex, setLoadingStageIndex] = React.useState(0);
  const [result, setResult] = React.useState<InteractionCheckResponse | null>(
    initialResult,
  );
  const [hasUnsyncedListChange, setHasUnsyncedListChange] =
    React.useState(false);
  const [accessNotice, setAccessNotice] =
    React.useState<MappedInteractionApiError | null>(initialAccessNotice);
  const [byokMaskedAtError, setByokMaskedAtError] = React.useState<
    string | null
  >(null);
  const [byokNoticeSource, setByokNoticeSource] = React.useState<
    "interaction" | "ocr" | null
  >(null);
  const [retryingPairKey, setRetryingPairKey] = React.useState<string | null>(
    null,
  );
  const [showNoneSection, setShowNoneSection] = React.useState(false);
  const [copiedSummary, setCopiedSummary] = React.useState(false);

  // State OCR Screenshot Resep (WAJIB HITL di /interaksi/konfirmasi)
  const [isExtractingOcr, setIsExtractingOcr] = React.useState(false);
  const isExtractingOcrRef = React.useRef(false);
  const [ocrError, setOcrError] = React.useState<string | null>(null);
  const [stagedOcrItems, setStagedOcrItems] = React.useState<
    ExtractedPrescriptionDrug[] | null
  >(initialStagedOcrItems);
  const [ocrSessionId, setOcrSessionId] = React.useState(0);

  // State Progressive Batching & Tombol Hentikan
  const [isBatching, setIsBatching] = React.useState(
    Boolean(initialBatchProgress),
  );
  const [batchProgress, setBatchProgress] = React.useState<{
    completed: number;
    total: number;
  } | null>(initialBatchProgress);
  const [batchWasStopped, setBatchWasStopped] = React.useState(
    initialBatchWasStopped,
  );
  const batchAbortControllerRef = React.useRef<AbortController | null>(null);

  // State 3-Tab Lazy Interaksi Kontekstual (Obat–Makanan & Obat–Penyakit)
  const [activeResultTab, setActiveResultTab] =
    React.useState<InteractionResultTab>(initialActiveResultTab);
  const [foodTabState, setFoodTabState] =
    React.useState<ContextualTabSessionState>(
      () => initialFoodTabState ?? createInitialContextualTabState(),
    );
  const [diseaseTabState, setDiseaseTabState] =
    React.useState<ContextualTabSessionState>(
      () => initialDiseaseTabState ?? createInitialContextualTabState(),
    );
  const foodTabStateRef = React.useRef<ContextualTabSessionState>(foodTabState);
  const diseaseTabStateRef =
    React.useRef<ContextualTabSessionState>(diseaseTabState);
  const foodAbortControllerRef = React.useRef<AbortController | null>(null);
  const diseaseAbortControllerRef = React.useRef<AbortController | null>(null);
  const foodRetryAbortControllerRef = React.useRef<AbortController | null>(
    null,
  );
  const diseaseRetryAbortControllerRef = React.useRef<AbortController | null>(
    null,
  );
  const coordinatorRef = React.useRef<ContextualSessionCoordinator>({
    activeSessionToken: initialResult?.contextualSessionToken ?? null,
    sessionEpoch: 0,
    inFlightInitialTokenPromise: null,
  });
  const lastSyncedResultTokenRef = React.useRef<string | null>(
    initialResult?.contextualSessionToken ?? null,
  );

  React.useEffect(() => {
    const incoming = result?.contextualSessionToken ?? null;
    if (incoming !== lastSyncedResultTokenRef.current) {
      lastSyncedResultTokenRef.current = incoming;
      coordinatorRef.current.activeSessionToken = incoming;
    }
  }, [result?.contextualSessionToken]);

  const updateContextualTabState = React.useCallback(
    (
      type: ContextualInteractionType,
      updater: (prev: ContextualTabSessionState) => ContextualTabSessionState,
    ) => {
      const ref = type === "food" ? foodTabStateRef : diseaseTabStateRef;
      const setter = type === "food" ? setFoodTabState : setDiseaseTabState;
      const next = updater(ref.current);
      ref.current = next;
      setter(next);
    },
    [],
  );

  const abortContextualTab = React.useCallback(
    (type: ContextualInteractionType) => {
      const loadRef =
        type === "food" ? foodAbortControllerRef : diseaseAbortControllerRef;
      const activeLoad = loadRef.current;
      loadRef.current = null;
      activeLoad?.abort();

      const retryRef =
        type === "food"
          ? foodRetryAbortControllerRef
          : diseaseRetryAbortControllerRef;
      const activeRetry = retryRef.current;
      retryRef.current = null;
      activeRetry?.abort();
    },
    [],
  );

  const abortContextualTabs = React.useCallback(() => {
    abortContextualTab("food");
    abortContextualTab("disease");
  }, [abortContextualTab]);

  const resetContextualTabs = React.useCallback(() => {
    const freshFood = createInitialContextualTabState();
    const freshDisease = createInitialContextualTabState();
    foodTabStateRef.current = freshFood;
    diseaseTabStateRef.current = freshDisease;
    setFoodTabState(freshFood);
    setDiseaseTabState(freshDisease);
    setActiveResultTab("drug");
  }, []);

  const isByokRestored =
    accessNotice?.type === "byok_required" &&
    hasByokKey &&
    (!accessNotice.isInvalidKey || maskedByokKey !== byokMaskedAtError);

  const isFoodByokRestored = computeContextualByokRestored({
    accessNotice: foodTabState.accessNotice,
    hasByokKey,
    maskedByokKey,
    byokModalOpen,
    byokMaskedAtError: foodTabState.byokMaskedAtError,
  });

  const isDiseaseByokRestored = computeContextualByokRestored({
    accessNotice: diseaseTabState.accessNotice,
    hasByokKey,
    maskedByokKey,
    byokModalOpen,
    byokMaskedAtError: diseaseTabState.byokMaskedAtError,
  });

  const effectiveOcrError =
    byokNoticeSource === "ocr" && isByokRestored ? null : ocrError;

  const abortActiveBatch = React.useCallback(() => {
    const activeController = batchAbortControllerRef.current;
    batchAbortControllerRef.current = null;
    activeController?.abort();
  }, []);

  React.useEffect(() => {
    const coordinator = coordinatorRef.current;
    return () => {
      coordinator.sessionEpoch += 1;
      coordinator.inFlightInitialTokenPromise = null;
      const activeController = batchAbortControllerRef.current;
      batchAbortControllerRef.current = null;
      activeController?.abort();
      const foodController = foodAbortControllerRef.current;
      foodAbortControllerRef.current = null;
      foodController?.abort();
      const diseaseController = diseaseAbortControllerRef.current;
      diseaseAbortControllerRef.current = null;
      diseaseController?.abort();
      const foodRetryController = foodRetryAbortControllerRef.current;
      foodRetryAbortControllerRef.current = null;
      foodRetryController?.abort();
      const diseaseRetryController = diseaseRetryAbortControllerRef.current;
      diseaseRetryAbortControllerRef.current = null;
      diseaseRetryController?.abort();
    };
  }, []);

  const isContextualLoading =
    foodTabState.status === "loading" ||
    foodTabState.status === "batching" ||
    diseaseTabState.status === "loading" ||
    diseaseTabState.status === "batching";

  React.useEffect(() => {
    if (!isChecking && !isBatching && !isContextualLoading) {
      return;
    }

    const interval = setInterval(() => {
      setLoadingStageIndex(
        (prev) => (prev + 1) % SCREENING_LOADING_STAGES.length,
      );
    }, 2600);

    return () => clearInterval(interval);
  }, [isChecking, isBatching, isContextualLoading]);

  const existingKeys = React.useMemo(
    () => new Set(items.map((item) => item.key)),
    [items],
  );

  const interactionQuota = getFeatureQuota("interaction_check");
  const isAdmin = user?.role === "admin";
  const isPro = Boolean(user?.isProActive && !isAdmin);
  const isFree = Boolean(user && !isAdmin && !isPro);

  const handleUnauthorized = React.useCallback(() => {
    router.push("/login?next=%2Finteraksi");
  }, [router]);

  const handleAddItem = React.useCallback(
    (candidate: InteractionBuilderItem) => {
      const next = addInteractionBuilderItem(items, candidate);
      if (!next.ok) {
        setBuilderFeedback({ tone: "warning", message: next.message });
        return;
      }
      setItems(next.items);
      setBuilderFeedback(null);
      if (result) {
        setHasUnsyncedListChange(true);
      }
    },
    [items, result],
  );

  const handleRemoveItem = React.useCallback(
    (key: string) => {
      setItems((prev) => removeInteractionBuilderItem(prev, key));
      setBuilderFeedback(null);
      if (result) {
        setHasUnsyncedListChange(true);
      }
    },
    [result],
  );

  const handleStopBatch = React.useCallback(() => {
    if (!isBatching) return;
    batchAbortControllerRef.current?.abort();
    setIsBatching(false);
    setBatchProgress(null);
    setBatchWasStopped(true);
  }, [isBatching]);

  const handleClearList = React.useCallback(() => {
    coordinatorRef.current.sessionEpoch += 1;
    coordinatorRef.current.inFlightInitialTokenPromise = null;
    coordinatorRef.current.activeSessionToken = null;
    lastSyncedResultTokenRef.current = null;
    abortActiveBatch();
    abortContextualTabs();
    resetContextualTabs();
    setItems([]);
    setBuilderFeedback(null);
    setResult(null);
    setAccessNotice(null);
    setByokMaskedAtError(null);
    setByokNoticeSource(null);
    setHasUnsyncedListChange(false);
    setShowNoneSection(false);
    setIsBatching(false);
    setBatchProgress(null);
    setBatchWasStopped(false);
    setStagedOcrItems(null);
    setOcrError(null);
  }, [abortActiveBatch, abortContextualTabs, resetContextualTabs]);

  const handleApplyPreset = React.useCallback(
    (preset: QuickInteractionPreset) => {
      coordinatorRef.current.sessionEpoch += 1;
      coordinatorRef.current.inFlightInitialTokenPromise = null;
      coordinatorRef.current.activeSessionToken = null;
      lastSyncedResultTokenRef.current = null;
      abortActiveBatch();
      abortContextualTabs();
      resetContextualTabs();
      setItems([...preset.items]);
      setBuilderFeedback({
        tone: "info",
        message: `Contoh "${preset.label}" dimasukkan (${preset.items.length} obat). Tekan Periksa Interaksi untuk melihat hasil.`,
      });
      setAccessNotice(null);
      setByokMaskedAtError(null);
      setByokNoticeSource(null);
      setResult(null);
      setHasUnsyncedListChange(false);
      setShowNoneSection(false);
      setIsBatching(false);
      setBatchProgress(null);
      setBatchWasStopped(false);
      setStagedOcrItems(null);
      setOcrError(null);
    },
    [abortActiveBatch, abortContextualTabs, resetContextualTabs],
  );

  const syncQuotaAfterAiUse = React.useCallback(
    (payload: Pick<InteractionCheckResponse, "aiAccessUsed" | "quota">) => {
      if (!payload.aiAccessUsed) return;
      if (payload.quota) {
        updateFeatureQuota(payload.quota);
      } else {
        void refreshAccount();
      }
    },
    [refreshAccount, updateFeatureQuota],
  );

  const executeInteractionCheck = React.useCallback(
    async (targetItems: InteractionBuilderItem[]) => {
      if (
        targetItems.length < MIN_INTERACTION_DRUGS ||
        targetItems.length > MAX_INTERACTION_DRUGS ||
        isChecking ||
        isBatching ||
        isExtractingOcr
      ) {
        return;
      }

      coordinatorRef.current.sessionEpoch += 1;
      coordinatorRef.current.inFlightInitialTokenPromise = null;
      abortActiveBatch();
      abortContextualTabs();
      resetContextualTabs();
      setLoadingStageIndex(0);
      setIsChecking(true);
      setIsBatching(false);
      setBatchProgress(null);
      setBatchWasStopped(false);
      setBuilderFeedback(null);
      setAccessNotice(null);
      setByokMaskedAtError(null);
      setByokNoticeSource(null);
      setCopiedSummary(false);

      if (!pathname.startsWith("/interaksi/hasil")) {
        router.push("/interaksi/hasil");
      }

      try {
        const response = await fetch("/api/interactions/check", {
          method: "POST",
          headers: buildAiRequestHeaders({
            "Content-Type": "application/json",
          }),
          body: JSON.stringify({
            ...toInteractionCheckPayload(targetItems),
            batchMode: "progressive",
          }),
          cache: "no-store",
        });

        const payload = (await response.json().catch(() => ({}))) as
          | InteractionCheckResponse
          | InteractionApiErrorPayload;

        if (!response.ok) {
          const mapped = mapInteractionApiError(
            response.status,
            payload as InteractionApiErrorPayload,
          );

          if (mapped.type === "auth_required") {
            handleUnauthorized();
            return;
          }

          if (mapped.type === "quota_exceeded") {
            if (mapped.quota) {
              updateFeatureQuota(mapped.quota);
            } else {
              void refreshAccount();
            }
          }

          if (mapped.type === "byok_required") {
            setByokMaskedAtError(maskedByokKey);
            setByokNoticeSource("interaction");
          }

          setAccessNotice(mapped);
          return;
        }

        const data = payload as InteractionCheckResponse;
        const sortedResponse: InteractionCheckResponse = {
          ...data,
          interactions: sortInteractionResults(data.interactions),
        };

        coordinatorRef.current.activeSessionToken =
          sortedResponse.contextualSessionToken ?? null;
        lastSyncedResultTokenRef.current =
          sortedResponse.contextualSessionToken ?? null;
        setResult(sortedResponse);
        setHasUnsyncedListChange(false);
        setShowNoneSection(false);
        syncQuotaAfterAiUse(sortedResponse);

        const pendingPairs = sortedResponse.pendingPairs ?? [];
        const continuationToken = sortedResponse.continuationToken ?? null;

        if (pendingPairs.length > 0 && continuationToken) {
          const controller = new AbortController();
          batchAbortControllerRef.current = controller;

          setIsChecking(false);
          setLoadingStageIndex(0);
          setIsBatching(true);
          setBatchProgress({ completed: 0, total: pendingPairs.length });

          const loopOutcome = await runProgressiveInteractionBatchLoop({
            pendingPairs,
            continuationToken,
            batchSize: sortedResponse.batchSize,
            signal: controller.signal,
            onChunkSuccess: (outcomes, completed, total) => {
              if (batchAbortControllerRef.current !== controller) return;
              setResult((prev) =>
                prev
                  ? mergeBatchResultsIntoInteractionResponse(prev, outcomes)
                  : prev,
              );
              setBatchProgress({ completed, total });
            },
          });

          if (batchAbortControllerRef.current !== controller) {
            return;
          }

          batchAbortControllerRef.current = null;
          setIsBatching(false);
          setBatchProgress(null);

          if (loopOutcome.status === "completed") {
            setBatchWasStopped(false);
          } else if (loopOutcome.status === "aborted") {
            setBatchWasStopped(true);
          } else if (loopOutcome.status === "auth_required") {
            handleUnauthorized();
          } else if (loopOutcome.status === "error") {
            if (loopOutcome.mappedError.type === "byok_required") {
              setByokMaskedAtError(maskedByokKey);
              setByokNoticeSource("interaction");
            }
            setAccessNotice(loopOutcome.mappedError);
            setBatchWasStopped(true);
          } else if (loopOutcome.status === "network_error") {
            setAccessNotice({
              type: "error",
              message:
                "Koneksi terputus saat melanjutkan verifikasi pasangan obat. Hasil yang sudah terverifikasi tetap ditampilkan.",
            });
            setBatchWasStopped(true);
          }
        }
      } catch {
        setAccessNotice({
          type: "error",
          message:
            "Koneksi terputus saat memeriksa interaksi obat. Periksa jaringan internet Anda lalu coba kembali.",
        });
      } finally {
        setIsChecking(false);
        setLoadingStageIndex(0);
      }
    },
    [
      abortActiveBatch,
      abortContextualTabs,
      handleUnauthorized,
      isBatching,
      isChecking,
      isExtractingOcr,
      maskedByokKey,
      pathname,
      refreshAccount,
      resetContextualTabs,
      router,
      syncQuotaAfterAiUse,
      updateFeatureQuota,
    ],
  );

  const handleRunCheck = React.useCallback(async () => {
    await executeInteractionCheck(items);
  }, [executeInteractionCheck, items]);

  const handlePrescriptionImageFile = React.useCallback(
    async (rawFile: File) => {
      if (
        isExtractingOcrRef.current ||
        isExtractingOcr ||
        isChecking ||
        isBatching
      ) {
        return;
      }

      const validation = validateClientPrescriptionFile(rawFile);
      if (!validation.ok) {
        setOcrError(validation.error);
        return;
      }

      isExtractingOcrRef.current = true;
      setIsExtractingOcr(true);
      setOcrError(null);
      setBuilderFeedback(null);
      if (byokNoticeSource === "ocr") {
        setAccessNotice(null);
        setByokMaskedAtError(null);
        setByokNoticeSource(null);
      }

      try {
        const preparedFile = await preparePrescriptionImageForUpload(rawFile);
        const formData = new FormData();
        formData.append("image", preparedFile);

        const response = await fetch("/api/ai/prescription-ocr", {
          method: "POST",
          headers: buildAiRequestHeaders(),
          body: formData,
          cache: "no-store",
        });

        const payload = (await response.json().catch(() => ({}))) as
          | {
              isPrescription?: boolean;
              items?: ExtractedPrescriptionDrug[];
              aiAccessUsed?: boolean;
              quota?: DailyFeatureQuotaSnapshot | null;
            }
          | InteractionApiErrorPayload;

        if (!response.ok) {
          const mapped = mapPrescriptionOcrApiError(
            response.status,
            payload as InteractionApiErrorPayload,
          );

          if (mapped.type === "auth_required") {
            handleUnauthorized();
            return;
          }

          if (mapped.type === "quota_exceeded") {
            if (mapped.quota) {
              updateFeatureQuota(mapped.quota);
            } else {
              void refreshAccount();
            }
            setOcrError(mapped.message);
            return;
          }

          if (mapped.type === "byok_required") {
            setByokMaskedAtError(maskedByokKey);
            setByokNoticeSource("ocr");
            setAccessNotice(mapped);
            setOcrError(mapped.message);
            return;
          }

          setOcrError(mapped.message);
          return;
        }

        const ocrData = payload as {
          isPrescription?: boolean;
          items?: ExtractedPrescriptionDrug[];
          aiAccessUsed?: boolean;
          quota?: DailyFeatureQuotaSnapshot | null;
        };

        if (ocrData.quota) {
          updateFeatureQuota(ocrData.quota);
        } else if (ocrData.aiAccessUsed) {
          void refreshAccount();
        }

        const extractedItems = Array.isArray(ocrData.items)
          ? ocrData.items
          : [];
        if (!ocrData.isPrescription || extractedItems.length === 0) {
          setStagedOcrItems(null);
          setOcrError(
            "Tidak ditemukan daftar nama obat yang terbaca jelas pada gambar tersebut. Gunakan screenshot e-resep yang fokus pada daftar obat atau tambahkan secara manual.",
          );
          return;
        }

        // WAJIB HITL (AGENTS.md §4.6): navigasi ke halaman konfirmasi penuh, jangan jalankan interaksi otomatis.
        setOcrSessionId((prev) => prev + 1);
        setStagedOcrItems(extractedItems);
        setOcrError(null);
        router.push("/interaksi/konfirmasi");
      } catch {
        setOcrError(
          "Koneksi terputus saat membaca screenshot resep. Periksa jaringan internet Anda lalu coba kembali.",
        );
      } finally {
        isExtractingOcrRef.current = false;
        setIsExtractingOcr(false);
      }
    },
    [
      byokNoticeSource,
      handleUnauthorized,
      isBatching,
      isChecking,
      isExtractingOcr,
      maskedByokKey,
      refreshAccount,
      router,
      updateFeatureQuota,
    ],
  );

  // Listener Ctrl+V Global hanya aktif pada halaman Susun Obat (/interaksi)
  React.useEffect(() => {
    if (pathname !== "/interaksi") {
      return;
    }

    function onWindowPaste(event: ClipboardEvent) {
      if (
        byokModalOpen ||
        isExtractingOcrRef.current ||
        isExtractingOcr ||
        isChecking ||
        isBatching
      ) {
        return;
      }

      const imageFile = extractImageFileFromClipboardData(event.clipboardData);
      if (!imageFile) {
        return;
      }

      event.preventDefault();
      void handlePrescriptionImageFile(imageFile);
    }

    window.addEventListener("paste", onWindowPaste);
    return () => {
      window.removeEventListener("paste", onWindowPaste);
    };
  }, [
    byokModalOpen,
    handlePrescriptionImageFile,
    isBatching,
    isChecking,
    isExtractingOcr,
    pathname,
  ]);

  const handleConfirmOcrList = React.useCallback(
    (confirmed: ExtractedPrescriptionDrug[], mode: "append" | "replace") => {
      const mapped = confirmed
        .map(toBuilderItemFromExtractedDrug)
        .filter((item): item is InteractionBuilderItem => item !== null);

      const bulk = addInteractionBuilderItemsBulk(items, mapped, mode);
      setItems(bulk.items);
      setStagedOcrItems(null);
      setOcrError(null);
      if (result) {
        setHasUnsyncedListChange(true);
      }

      if (mode === "replace") {
        const capNote =
          bulk.truncatedByCapCount > 0
            ? ` (${bulk.truncatedByCapCount} melebihi batas ${MAX_INTERACTION_DRUGS} obat dilewati.)`
            : "";
        setBuilderFeedback({
          tone: bulk.addedCount > 0 ? "info" : "warning",
          message:
            bulk.addedCount > 0
              ? `Daftar obat diganti dengan ${bulk.addedCount} obat dari screenshot. Tekan Periksa Interaksi untuk memulai.${capNote}`
              : "Tidak ada nama obat valid dari hasil bacaan yang dapat dimasukkan.",
        });
        router.push("/interaksi");
        return;
      }

      if (bulk.addedCount > 0) {
        const notes: string[] = [];
        if (bulk.skippedDuplicateCount > 0) {
          notes.push(`${bulk.skippedDuplicateCount} duplikat dilewati`);
        }
        if (bulk.truncatedByCapCount > 0) {
          notes.push(
            `${bulk.truncatedByCapCount} melebihi batas ${MAX_INTERACTION_DRUGS} obat`,
          );
        }
        const suffix = notes.length > 0 ? ` (${notes.join(", ")}.)` : "";
        setBuilderFeedback({
          tone: "info",
          message: `${bulk.addedCount} obat dari screenshot ditambahkan ke daftar. Tekan Periksa Interaksi untuk memulai.${suffix}`,
        });
      } else if (
        bulk.truncatedByCapCount > 0 &&
        bulk.skippedDuplicateCount === 0
      ) {
        setBuilderFeedback({
          tone: "warning",
          message: `Daftar sudah mencapai batas maksimal ${MAX_INTERACTION_DRUGS} obat.`,
        });
      } else {
        setBuilderFeedback({
          tone: "warning",
          message: "Semua obat dari screenshot sudah ada di dalam daftar.",
        });
      }

      router.push("/interaksi");
    },
    [items, result, router],
  );

  const handleConfirmOcrAppend = React.useCallback(
    (confirmed: ExtractedPrescriptionDrug[]) => {
      handleConfirmOcrList(confirmed, "append");
    },
    [handleConfirmOcrList],
  );

  const handleConfirmOcrReplace = React.useCallback(
    (confirmed: ExtractedPrescriptionDrug[]) => {
      handleConfirmOcrList(confirmed, "replace");
    },
    [handleConfirmOcrList],
  );

  const handleConfirmOcrAndCheck = React.useCallback(
    (confirmed: ExtractedPrescriptionDrug[]) => {
      const mapped = confirmed
        .map(toBuilderItemFromExtractedDrug)
        .filter((item): item is InteractionBuilderItem => item !== null);
      const bulk = addInteractionBuilderItemsBulk([], mapped, "replace");

      setItems(bulk.items);
      setStagedOcrItems(null);
      setOcrError(null);

      if (bulk.items.length < MIN_INTERACTION_DRUGS) {
        setBuilderFeedback({
          tone: "info",
          message: `${bulk.items.length} obat disimpan ke daftar. Tambahkan minimal 1 obat lagi untuk memulai pemeriksaan interaksi.`,
        });
        router.push("/interaksi");
        return;
      }

      void executeInteractionCheck(bulk.items);
    },
    [executeInteractionCheck, router],
  );

  const handleCancelOcr = React.useCallback(() => {
    setStagedOcrItems(null);
    router.push("/interaksi");
  }, [router]);

  const handleRetryUnverifiedPair = React.useCallback(
    async (target: InteractionPairOutcome) => {
      if (retryingPairKey !== null || isChecking || isBatching) return;

      setRetryingPairKey(target.pairKey);
      setAccessNotice(null);
      setByokMaskedAtError(null);
      setByokNoticeSource(null);

      try {
        const response = await fetch("/api/interactions/check", {
          method: "POST",
          headers: buildAiRequestHeaders({
            "Content-Type": "application/json",
          }),
          body: JSON.stringify({
            items: [
              { name: target.drugADisplay },
              { name: target.drugBDisplay },
            ],
          }),
          cache: "no-store",
        });

        const payload = (await response.json().catch(() => ({}))) as
          | InteractionCheckResponse
          | InteractionApiErrorPayload;

        if (!response.ok) {
          const mapped = mapInteractionApiError(
            response.status,
            payload as InteractionApiErrorPayload,
          );
          if (mapped.type === "auth_required") {
            handleUnauthorized();
            return;
          }
          if (mapped.type === "quota_exceeded") {
            if (mapped.quota) {
              updateFeatureQuota(mapped.quota);
            } else {
              void refreshAccount();
            }
          }
          if (mapped.type === "byok_required") {
            setByokMaskedAtError(maskedByokKey);
            setByokNoticeSource("interaction");
          }
          setAccessNotice(mapped);
          return;
        }

        const retryData = payload as InteractionCheckResponse;
        setResult((prev) =>
          prev
            ? mergeRetriedPairIntoResult(prev, retryData, target.pairKey)
            : retryData,
        );
        syncQuotaAfterAiUse(retryData);
      } catch {
        setAccessNotice({
          type: "error",
          message:
            "Koneksi terganggu saat memverifikasi ulang pasangan obat. Silakan coba kembali.",
        });
      } finally {
        setRetryingPairKey(null);
      }
    },
    [
      handleUnauthorized,
      isBatching,
      isChecking,
      maskedByokKey,
      refreshAccount,
      retryingPairKey,
      syncQuotaAfterAiUse,
      updateFeatureQuota,
    ],
  );

  const handleContextualQuotaExceeded = React.useCallback(
    (quota: DailyFeatureQuotaSnapshot | null) => {
      if (quota) {
        updateFeatureQuota(quota);
      } else {
        void refreshAccount();
      }
    },
    [refreshAccount, updateFeatureQuota],
  );

  const loadContextualTab = React.useCallback(
    async (
      type: ContextualInteractionType,
      options?: { resumeFromPartial?: boolean },
    ) => {
      const stateRef = type === "food" ? foodTabStateRef : diseaseTabStateRef;
      const controllerRef =
        type === "food" ? foodAbortControllerRef : diseaseAbortControllerRef;

      if (
        stateRef.current.status === "loading" ||
        stateRef.current.status === "batching"
      ) {
        return;
      }

      abortContextualTab(type);
      updateContextualTabState(type, (prev) =>
        prev.retryingDrugNorm === null
          ? prev
          : { ...prev, retryingDrugNorm: null },
      );
      const controller = new AbortController();
      controllerRef.current = controller;

      await executeContextualTabLoad({
        type,
        result,
        coordinator: coordinatorRef.current,
        getState: () => stateRef.current,
        updateState: (updater) => updateContextualTabState(type, updater),
        controller,
        isControllerCurrent: () => controllerRef.current === controller,
        clearController: () => {
          if (controllerRef.current === controller) {
            controllerRef.current = null;
          }
        },
        maskedByokKey,
        resumeFromPartial: options?.resumeFromPartial ?? false,
        fetchFn: fetch,
        buildHeaders: () =>
          buildAiRequestHeaders({ "Content-Type": "application/json" }),
        onLoadingStageReset: () => setLoadingStageIndex(0),
        onQuotaSync: syncQuotaAfterAiUse,
        onQuotaExceeded: handleContextualQuotaExceeded,
        onUnauthorized: handleUnauthorized,
      });
    },
    [
      abortContextualTab,
      handleContextualQuotaExceeded,
      handleUnauthorized,
      maskedByokKey,
      result,
      syncQuotaAfterAiUse,
      updateContextualTabState,
    ],
  );

  const handleSelectResultTab = React.useCallback(
    (tab: InteractionResultTab) => {
      setActiveResultTab(tab);
      if (tab === "drug") return;

      const stateRef = tab === "food" ? foodTabStateRef : diseaseTabStateRef;
      if (stateRef.current.status !== "idle" || !result) {
        return;
      }

      if (!coordinatorRef.current.activeSessionToken) {
        updateContextualTabState(tab, (prev) => ({
          ...prev,
          status: "error",
          batchProgress: null,
          accessNotice: {
            type: "error",
            message: CONTEXTUAL_SESSION_EXPIRED_MESSAGE,
          },
          byokMaskedAtError: null,
        }));
        return;
      }

      void loadContextualTab(tab);
    },
    [loadContextualTab, result, updateContextualTabState],
  );

  const handleStopContextualBatch = React.useCallback(
    (type: ContextualInteractionType) => {
      const stateRef = type === "food" ? foodTabStateRef : diseaseTabStateRef;
      if (
        stateRef.current.status !== "batching" &&
        stateRef.current.status !== "loading"
      ) {
        return;
      }
      abortContextualTab(type);
      updateContextualTabState(type, (prev) => ({
        ...prev,
        status: "ready",
        batchProgress: null,
        batchWasStopped: true,
      }));
    },
    [abortContextualTab, updateContextualTabState],
  );

  const handleRetryContextualTab = React.useCallback(
    async (type: ContextualInteractionType) => {
      const stateRef = type === "food" ? foodTabStateRef : diseaseTabStateRef;
      if (
        stateRef.current.status === "loading" ||
        stateRef.current.status === "batching"
      ) {
        return;
      }
      updateContextualTabState(type, (prev) => ({
        ...prev,
        accessNotice: null,
        byokMaskedAtError: null,
      }));
      await loadContextualTab(type, { resumeFromPartial: true });
    },
    [loadContextualTab, updateContextualTabState],
  );

  const handleRetryUnverifiedContextualDrug = React.useCallback(
    async (type: ContextualInteractionType, drugNorm: string) => {
      const stateRef = type === "food" ? foodTabStateRef : diseaseTabStateRef;
      const retryControllerRef =
        type === "food"
          ? foodRetryAbortControllerRef
          : diseaseRetryAbortControllerRef;

      if (
        stateRef.current.retryingDrugNorm !== null ||
        stateRef.current.status === "loading" ||
        stateRef.current.status === "batching"
      ) {
        return;
      }

      retryControllerRef.current?.abort();
      const controller = new AbortController();
      retryControllerRef.current = controller;

      await executeContextualSingleDrugRetry({
        type,
        drugNorm,
        result,
        coordinator: coordinatorRef.current,
        getState: () => stateRef.current,
        updateState: (updater) => updateContextualTabState(type, updater),
        controller,
        isControllerCurrent: () => retryControllerRef.current === controller,
        clearController: () => {
          if (retryControllerRef.current === controller) {
            retryControllerRef.current = null;
          }
        },
        maskedByokKey,
        fetchFn: fetch,
        buildHeaders: () =>
          buildAiRequestHeaders({ "Content-Type": "application/json" }),
        onQuotaSync: syncQuotaAfterAiUse,
        onQuotaExceeded: handleContextualQuotaExceeded,
        onUnauthorized: handleUnauthorized,
      });
    },
    [
      handleContextualQuotaExceeded,
      handleUnauthorized,
      maskedByokKey,
      result,
      syncQuotaAfterAiUse,
      updateContextualTabState,
    ],
  );

  const setShowContextualNoneSection = React.useCallback(
    (
      type: ContextualInteractionType,
      updater: boolean | ((prev: boolean) => boolean),
    ) => {
      updateContextualTabState(type, (prev) => ({
        ...prev,
        showNoneSection:
          typeof updater === "function" ? updater(prev.showNoneSection) : updater,
      }));
    },
    [updateContextualTabState],
  );

  const handleCopySummary = React.useCallback(async () => {
    if (!result) return;
    const includeFood =
      foodTabState.status !== "idle" &&
      (foodTabState.drugResults.length > 0 ||
        foodTabState.pendingDrugs.length > 0);
    const includeDisease =
      diseaseTabState.status !== "idle" &&
      (diseaseTabState.drugResults.length > 0 ||
        diseaseTabState.pendingDrugs.length > 0);
    const formatted = formatInteractionSummaryForClipboard(items, result, {
      foodResults: includeFood ? foodTabState.drugResults : undefined,
      diseaseResults: includeDisease ? diseaseTabState.drugResults : undefined,
      foodPendingCount: includeFood
        ? foodTabState.pendingDrugs.length
        : undefined,
      diseasePendingCount: includeDisease
        ? diseaseTabState.pendingDrugs.length
        : undefined,
    });

    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(formatted);
      } else if (typeof document !== "undefined") {
        const textarea = document.createElement("textarea");
        textarea.value = formatted;
        textarea.setAttribute("readonly", "true");
        textarea.style.position = "fixed";
        textarea.style.opacity = "0";
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand("copy");
        document.body.removeChild(textarea);
      }
      setCopiedSummary(true);
      setTimeout(() => setCopiedSummary(false), 2500);
    } catch {
      setCopiedSummary(false);
    }
  }, [
    diseaseTabState.drugResults,
    diseaseTabState.pendingDrugs.length,
    diseaseTabState.status,
    foodTabState.drugResults,
    foodTabState.pendingDrugs.length,
    foodTabState.status,
    items,
    result,
  ]);

  const sortedInteractions = React.useMemo(
    () => (result ? sortInteractionResults(result.interactions) : []),
    [result],
  );

  const notableInteractions = React.useMemo(
    () =>
      sortedInteractions.filter(
        (item) =>
          item.verificationStatus === "unverified" || item.severity !== "none",
      ),
    [sortedInteractions],
  );

  const noneInteractions = React.useMemo(
    () =>
      sortedInteractions.filter(
        (item) =>
          item.verificationStatus === "verified" && item.severity === "none",
      ),
    [sortedInteractions],
  );

  const canCheck =
    items.length >= MIN_INTERACTION_DRUGS &&
    items.length <= MAX_INTERACTION_DRUGS &&
    !isChecking &&
    !isBatching &&
    !isExtractingOcr;

  const showAllClearBanner = shouldShowAllClearInteractionBanner({
    isBatching,
    batchWasStopped,
    result,
    notableCount: notableInteractions.length,
    noneCount: noneInteractions.length,
  });

  const value = React.useMemo<InteractionSessionContextValue>(
    () => ({
      items,
      existingKeys,
      builderFeedback,
      isChecking,
      loadingStageIndex,
      loadingStageText: SCREENING_LOADING_STAGES[loadingStageIndex],
      result,
      hasUnsyncedListChange,
      accessNotice,
      isByokRestored,
      byokNoticeSource,
      retryingPairKey,
      showNoneSection,
      setShowNoneSection,
      copiedSummary,
      isExtractingOcr,
      effectiveOcrError,
      stagedOcrItems,
      ocrSessionId,
      isBatching,
      batchProgress,
      batchWasStopped,
      sortedInteractions,
      notableInteractions,
      noneInteractions,
      canCheck,
      showAllClearBanner,
      interactionQuota,
      isAdmin,
      isPro,
      isFree,
      openByokModal,
      handleUnauthorized,
      handleAddItem,
      handleRemoveItem,
      handleClearList,
      handleApplyPreset,
      handlePrescriptionImageFile,
      handleConfirmOcrAppend,
      handleConfirmOcrReplace,
      handleConfirmOcrAndCheck,
      handleCancelOcr,
      handleRunCheck,
      handleStopBatch,
      handleRetryUnverifiedPair,
      handleCopySummary,
      activeResultTab,
      foodTabState,
      diseaseTabState,
      isFoodByokRestored,
      isDiseaseByokRestored,
      handleSelectResultTab,
      handleStopContextualBatch,
      handleRetryContextualTab,
      handleRetryUnverifiedContextualDrug,
      setShowContextualNoneSection,
    }),
    [
      accessNotice,
      activeResultTab,
      batchProgress,
      batchWasStopped,
      builderFeedback,
      byokNoticeSource,
      canCheck,
      copiedSummary,
      diseaseTabState,
      effectiveOcrError,
      existingKeys,
      foodTabState,
      handleAddItem,
      handleApplyPreset,
      handleCancelOcr,
      handleClearList,
      handleConfirmOcrAndCheck,
      handleConfirmOcrAppend,
      handleConfirmOcrReplace,
      handleCopySummary,
      handlePrescriptionImageFile,
      handleRemoveItem,
      handleRetryContextualTab,
      handleRetryUnverifiedContextualDrug,
      handleRetryUnverifiedPair,
      handleRunCheck,
      handleSelectResultTab,
      handleStopBatch,
      handleStopContextualBatch,
      handleUnauthorized,
      hasUnsyncedListChange,
      interactionQuota,
      isAdmin,
      isBatching,
      isByokRestored,
      isChecking,
      isDiseaseByokRestored,
      isExtractingOcr,
      isFoodByokRestored,
      isFree,
      isPro,
      items,
      loadingStageIndex,
      noneInteractions,
      notableInteractions,
      ocrSessionId,
      openByokModal,
      result,
      retryingPairKey,
      setShowContextualNoneSection,
      showAllClearBanner,
      showNoneSection,
      sortedInteractions,
      stagedOcrItems,
    ],
  );

  return (
    <InteractionSessionContext.Provider value={value}>
      {children}
    </InteractionSessionContext.Provider>
  );
}

export function useInteractionSession(): InteractionSessionContextValue {
  const ctx = React.useContext(InteractionSessionContext);
  if (!ctx) {
    throw new Error(
      "useInteractionSession harus dipanggil di dalam InteractionSessionProvider",
    );
  }
  return ctx;
}
