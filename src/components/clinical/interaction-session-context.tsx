"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  MAX_INTERACTION_DRUGS,
  MIN_INTERACTION_DRUGS,
  addInteractionBuilderItem,
  addInteractionBuilderItemsBulk,
  formatInteractionSummaryForClipboard,
  mapInteractionApiError,
  mergeBatchResultsIntoInteractionResponse,
  mergeContextualDrugOutcomes,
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
  runProgressiveContextualBatchLoop,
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
import type {
  ContextualDrugOutcome,
  ContextualInteractionResponse,
  ContextualInteractionType,
  PendingContextualDrug,
} from "@/lib/clinical/contextual-interactions";
import {
  sortInteractionResults,
  type InteractionCheckResponse,
  type InteractionPairOutcome,
} from "@/lib/clinical/interaction-engine";
import type { ExtractedPrescriptionDrug } from "@/lib/services/prescription-ocr";

export type InteractionResultTab = "drug" | "food" | "disease";

export interface ContextualTabSessionState {
  status: "idle" | "loading" | "batching" | "ready" | "error";
  drugResults: ContextualDrugOutcome[];
  pendingDrugs: PendingContextualDrug[];
  batchProgress: { completed: number; total: number } | null;
  batchWasStopped: boolean;
  accessNotice: MappedInteractionApiError | null;
  retryingDrugNorm: string | null;
  showNoneSection: boolean;
}

export function createInitialContextualTabState(): ContextualTabSessionState {
  return {
    status: "idle",
    drugResults: [],
    pendingDrugs: [],
    batchProgress: null,
    batchWasStopped: false,
    accessNotice: null,
    retryingDrugNorm: null,
    showNoneSection: false,
  };
}

function buildPendingContextualDrugs(
  targetResult: InteractionCheckResponse,
): PendingContextualDrug[] {
  return targetResult.resolvedIngredients.map((ing) => ({
    drugNorm: ing.norm,
    displayName: ing.displayName,
    usanName: ing.usanName,
    searchTerms: ing.searchTerms,
    sourceBrands: ing.sourceBrands,
  }));
}

function getContextualLabel(type: ContextualInteractionType): string {
  return type === "food" ? "obat–makanan" : "obat–penyakit";
}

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
  const activeContextualSessionTokenRef = React.useRef<string | null>(
    initialResult?.contextualSessionToken ?? null,
  );
  const lastSyncedResultTokenRef = React.useRef<string | null>(
    initialResult?.contextualSessionToken ?? null,
  );

  React.useEffect(() => {
    const incoming = result?.contextualSessionToken ?? null;
    if (incoming !== lastSyncedResultTokenRef.current) {
      lastSyncedResultTokenRef.current = incoming;
      activeContextualSessionTokenRef.current = incoming;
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
      const ref =
        type === "food" ? foodAbortControllerRef : diseaseAbortControllerRef;
      const activeController = ref.current;
      ref.current = null;
      activeController?.abort();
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

  const effectiveOcrError =
    byokNoticeSource === "ocr" && isByokRestored ? null : ocrError;

  const abortActiveBatch = React.useCallback(() => {
    const activeController = batchAbortControllerRef.current;
    batchAbortControllerRef.current = null;
    activeController?.abort();
  }, []);

  React.useEffect(() => {
    return () => {
      const activeController = batchAbortControllerRef.current;
      batchAbortControllerRef.current = null;
      activeController?.abort();
      const foodController = foodAbortControllerRef.current;
      foodAbortControllerRef.current = null;
      foodController?.abort();
      const diseaseController = diseaseAbortControllerRef.current;
      diseaseAbortControllerRef.current = null;
      diseaseController?.abort();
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
    abortActiveBatch();
    abortContextualTabs();
    activeContextualSessionTokenRef.current = null;
    lastSyncedResultTokenRef.current = null;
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
      abortActiveBatch();
      abortContextualTabs();
      activeContextualSessionTokenRef.current = null;
      lastSyncedResultTokenRef.current = null;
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

      abortActiveBatch();
      abortContextualTabs();
      activeContextualSessionTokenRef.current = null;
      lastSyncedResultTokenRef.current = null;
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

        activeContextualSessionTokenRef.current =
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

  const loadContextualTab = React.useCallback(
    async (type: ContextualInteractionType) => {
      const stateRef = type === "food" ? foodTabStateRef : diseaseTabStateRef;
      const controllerRef =
        type === "food" ? foodAbortControllerRef : diseaseAbortControllerRef;
      const contextLabel = getContextualLabel(type);

      if (
        stateRef.current.status === "loading" ||
        stateRef.current.status === "batching"
      ) {
        return;
      }

      const sessionToken = activeContextualSessionTokenRef.current;
      if (!result || !sessionToken) {
        updateContextualTabState(type, (prev) => ({
          ...prev,
          status: "error",
          batchProgress: null,
          accessNotice: {
            type: "error",
            message:
              "Sesi pemeriksaan sudah berakhir atau tidak tersedia. Jalankan Periksa Interaksi kembali untuk memulai sesi baru.",
          },
        }));
        return;
      }

      const requestedDrugs = buildPendingContextualDrugs(result);
      if (requestedDrugs.length === 0) {
        updateContextualTabState(type, () => ({
          ...createInitialContextualTabState(),
          status: "ready",
        }));
        return;
      }

      abortContextualTab(type);
      const controller = new AbortController();
      controllerRef.current = controller;

      setLoadingStageIndex(0);
      updateContextualTabState(type, () => ({
        status: "loading",
        drugResults: [],
        pendingDrugs: [],
        batchProgress: null,
        batchWasStopped: false,
        accessNotice: null,
        retryingDrugNorm: null,
        showNoneSection: false,
      }));

      try {
        const response = await fetch("/api/interactions/contextual", {
          method: "POST",
          headers: buildAiRequestHeaders({
            "Content-Type": "application/json",
          }),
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

        if (controllerRef.current !== controller) {
          return;
        }

        if (!response.ok) {
          controllerRef.current = null;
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

          updateContextualTabState(type, (prev) => ({
            ...prev,
            status: "error",
            batchProgress: null,
            accessNotice: mapped,
          }));
          return;
        }

        const data = payload as ContextualInteractionResponse;
        if (data.refreshedSessionToken) {
          activeContextualSessionTokenRef.current = data.refreshedSessionToken;
        }
        syncQuotaAfterAiUse(data);

        const initialOutcomes = Array.isArray(data.drugResults)
          ? data.drugResults
          : [];
        const remainingPending = Array.isArray(data.pendingDrugs)
          ? data.pendingDrugs
          : [];

        if (remainingPending.length === 0) {
          controllerRef.current = null;
          updateContextualTabState(type, (prev) => ({
            ...prev,
            status: "ready",
            drugResults: initialOutcomes,
            pendingDrugs: [],
            batchProgress: null,
            batchWasStopped: false,
            accessNotice: null,
          }));
          return;
        }

        setLoadingStageIndex(0);
        updateContextualTabState(type, (prev) => ({
          ...prev,
          status: "batching",
          drugResults: initialOutcomes,
          pendingDrugs: remainingPending,
          batchProgress: { completed: 0, total: remainingPending.length },
          batchWasStopped: false,
          accessNotice: null,
        }));

        const loopOutcome = await runProgressiveContextualBatchLoop({
          type,
          pendingDrugs: remainingPending,
          sessionToken:
            activeContextualSessionTokenRef.current ?? sessionToken,
          batchSize: data.batchSize,
          signal: controller.signal,
          onChunkSuccess: (outcomes, completed, total, refreshedToken) => {
            if (controllerRef.current !== controller) return;
            if (refreshedToken) {
              activeContextualSessionTokenRef.current = refreshedToken;
            }
            const completedNorms = new Set(outcomes.map((o) => o.drugNorm));
            updateContextualTabState(type, (prev) => ({
              ...prev,
              drugResults: mergeContextualDrugOutcomes(
                prev.drugResults,
                outcomes,
              ),
              pendingDrugs: prev.pendingDrugs.filter(
                (drug) => !completedNorms.has(drug.drugNorm),
              ),
              batchProgress: { completed, total },
            }));
          },
        });

        if (controllerRef.current !== controller) {
          return;
        }

        controllerRef.current = null;

        if (loopOutcome.status === "completed") {
          updateContextualTabState(type, (prev) => ({
            ...prev,
            status: "ready",
            pendingDrugs: [],
            batchProgress: null,
            batchWasStopped: false,
          }));
        } else if (loopOutcome.status === "aborted") {
          updateContextualTabState(type, (prev) => ({
            ...prev,
            status: "ready",
            batchProgress: null,
            batchWasStopped: true,
          }));
        } else if (loopOutcome.status === "auth_required") {
          handleUnauthorized();
        } else if (loopOutcome.status === "error") {
          if (loopOutcome.mappedError.type === "quota_exceeded") {
            if (loopOutcome.mappedError.quota) {
              updateFeatureQuota(loopOutcome.mappedError.quota);
            } else {
              void refreshAccount();
            }
          }
          updateContextualTabState(type, (prev) => ({
            ...prev,
            status: prev.drugResults.length > 0 ? "ready" : "error",
            batchProgress: null,
            batchWasStopped: true,
            accessNotice: loopOutcome.mappedError,
          }));
        } else if (loopOutcome.status === "network_error") {
          updateContextualTabState(type, (prev) => ({
            ...prev,
            status: prev.drugResults.length > 0 ? "ready" : "error",
            batchProgress: null,
            batchWasStopped: true,
            accessNotice: {
              type: "error",
              message: `Koneksi terputus saat melanjutkan verifikasi interaksi ${contextLabel}. Hasil yang sudah terverifikasi tetap ditampilkan.`,
            },
          }));
        }
      } catch {
        if (controller.signal.aborted || controllerRef.current !== controller) {
          return;
        }
        controllerRef.current = null;
        updateContextualTabState(type, (prev) => ({
          ...prev,
          status: "error",
          batchProgress: null,
          accessNotice: {
            type: "error",
            message: `Koneksi terputus saat memeriksa interaksi ${contextLabel}. Periksa jaringan internet Anda lalu coba kembali.`,
          },
        }));
      }
    },
    [
      abortContextualTab,
      handleUnauthorized,
      refreshAccount,
      result,
      syncQuotaAfterAiUse,
      updateContextualTabState,
      updateFeatureQuota,
    ],
  );

  const handleSelectResultTab = React.useCallback(
    (tab: InteractionResultTab) => {
      setActiveResultTab(tab);
      if (tab === "drug") return;

      const stateRef = tab === "food" ? foodTabStateRef : diseaseTabStateRef;
      if (
        stateRef.current.status === "idle" &&
        result &&
        activeContextualSessionTokenRef.current
      ) {
        void loadContextualTab(tab);
      }
    },
    [loadContextualTab, result],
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
      updateContextualTabState(type, (prev) => ({
        ...prev,
        accessNotice: null,
      }));
      await loadContextualTab(type);
    },
    [loadContextualTab, updateContextualTabState],
  );

  const handleRetryUnverifiedContextualDrug = React.useCallback(
    async (type: ContextualInteractionType, drugNorm: string) => {
      if (!result) return;

      const stateRef = type === "food" ? foodTabStateRef : diseaseTabStateRef;
      if (
        stateRef.current.retryingDrugNorm !== null ||
        stateRef.current.status === "loading" ||
        stateRef.current.status === "batching"
      ) {
        return;
      }

      const sessionToken = activeContextualSessionTokenRef.current;
      if (!sessionToken) {
        updateContextualTabState(type, (prev) => ({
          ...prev,
          accessNotice: {
            type: "error",
            message:
              "Sesi pemeriksaan sudah berakhir. Tekan Periksa Interaksi kembali untuk memulai sesi baru.",
          },
        }));
        return;
      }

      const normalizedNorm = drugNorm.trim().toLowerCase();
      const targetDrug = buildPendingContextualDrugs(result).find(
        (d) => d.drugNorm === normalizedNorm,
      );
      if (!targetDrug) return;

      const contextLabel = getContextualLabel(type);
      updateContextualTabState(type, (prev) => ({
        ...prev,
        retryingDrugNorm: targetDrug.drugNorm,
        accessNotice: null,
      }));

      try {
        const response = await fetch("/api/interactions/contextual", {
          method: "POST",
          headers: buildAiRequestHeaders({
            "Content-Type": "application/json",
          }),
          body: JSON.stringify({
            type,
            sessionToken,
            drugs: [targetDrug],
            batchMode: "full",
          }),
          cache: "no-store",
        });

        const payload = (await response.json().catch(() => ({}))) as
          | ContextualInteractionResponse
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
          updateContextualTabState(type, (prev) => ({
            ...prev,
            accessNotice: mapped,
          }));
          return;
        }

        const retryData = payload as ContextualInteractionResponse;
        if (retryData.refreshedSessionToken) {
          activeContextualSessionTokenRef.current =
            retryData.refreshedSessionToken;
        }
        const incomingOutcomes = Array.isArray(retryData.drugResults)
          ? retryData.drugResults
          : [];
        updateContextualTabState(type, (prev) => ({
          ...prev,
          drugResults: mergeContextualDrugOutcomes(
            prev.drugResults,
            incomingOutcomes,
          ),
        }));
        syncQuotaAfterAiUse(retryData);
      } catch {
        updateContextualTabState(type, (prev) => ({
          ...prev,
          accessNotice: {
            type: "error",
            message: `Koneksi terganggu saat memverifikasi ulang interaksi ${contextLabel}. Silakan coba kembali.`,
          },
        }));
      } finally {
        updateContextualTabState(type, (prev) => ({
          ...prev,
          retryingDrugNorm: null,
        }));
      }
    },
    [
      handleUnauthorized,
      refreshAccount,
      result,
      syncQuotaAfterAiUse,
      updateContextualTabState,
      updateFeatureQuota,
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
    const formatted = formatInteractionSummaryForClipboard(items, result, {
      foodResults:
        foodTabState.status === "ready" ? foodTabState.drugResults : undefined,
      diseaseResults:
        diseaseTabState.status === "ready"
          ? diseaseTabState.drugResults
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
    diseaseTabState.status,
    foodTabState.drugResults,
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
      isExtractingOcr,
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
