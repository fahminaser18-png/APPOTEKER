"use client";

import { InteractionConfirmView } from "@/components/clinical/InteractionConfirmView";
import { InteractionInputView } from "@/components/clinical/InteractionInputView";
import { InteractionResultsView } from "@/components/clinical/InteractionResultsView";
import {
  InteractionSessionProvider,
  type InteractionSessionInitialState,
} from "@/components/clinical/interaction-session-context";

export {
  InteractionByokGateNotice,
  InteractionMetricBar,
  InteractionQuotaExceededNotice,
  OCR_GENERIC_ERROR_MESSAGE,
  ProgressiveBatchStatusCard,
  SCREENING_LOADING_STAGES,
  ScreeningLoadingSkeleton,
  SelectedDrugRow,
  mapPrescriptionOcrApiError,
  runProgressiveContextualBatchLoop,
  runProgressiveInteractionBatchLoop,
  shouldShowAllClearInteractionBanner,
  type InteractionByokGateNoticeProps,
  type InteractionMetricBarProps,
  type InteractionQuotaExceededNoticeProps,
  type ProgressiveBatchLoopOutcome,
  type ProgressiveBatchStatusCardProps,
} from "@/components/clinical/InteractionSharedCards";

export interface InteractionCheckerWorkspaceProps
  extends InteractionSessionInitialState {
  /** Opsional untuk menentukan tampilan aktif saat dirender mandiri di luar nested route */
  activeView?: "input" | "confirm" | "results";
}

/**
 * Compatibility wrapper untuk ruang kerja Cek Interaksi.
 * Di aplikasi produksi, alur 3 halaman dirender langsung melalui nested layout
 * `/interaksi`, `/interaksi/konfirmasi`, dan `/interaksi/hasil`.
 */
export function InteractionCheckerWorkspace({
  activeView,
  initialItems = [],
  initialResult = null,
  initialStagedOcrItems = null,
  initialBatchProgress = null,
  initialBatchWasStopped = false,
  initialAccessNotice = null,
  initialActiveResultTab = "drug",
  initialFoodTabState,
  initialDiseaseTabState,
}: InteractionCheckerWorkspaceProps = {}) {
  const resolvedView =
    activeView ??
    (initialStagedOcrItems !== null
      ? "confirm"
      : initialResult !== null ||
          initialBatchProgress !== null ||
          initialAccessNotice !== null
        ? "results"
        : "input");

  return (
    <InteractionSessionProvider
      initialItems={initialItems}
      initialResult={initialResult}
      initialStagedOcrItems={initialStagedOcrItems}
      initialBatchProgress={initialBatchProgress}
      initialBatchWasStopped={initialBatchWasStopped}
      initialAccessNotice={initialAccessNotice}
      initialActiveResultTab={initialActiveResultTab}
      initialFoodTabState={initialFoodTabState}
      initialDiseaseTabState={initialDiseaseTabState}
    >
      {resolvedView === "confirm" ? (
        <InteractionConfirmView />
      ) : resolvedView === "results" ? (
        <InteractionResultsView />
      ) : (
        <InteractionInputView />
      )}
    </InteractionSessionProvider>
  );
}
