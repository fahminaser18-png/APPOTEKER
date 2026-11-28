export {
  ClinicalSafetyStrip,
  type ClinicalSafetyStripProps,
} from "@/components/clinical/ClinicalSafetyStrip";
export {
  DrugCombinationTabs,
  type DrugCombinationIngredient,
  type DrugCombinationTabsProps,
} from "@/components/clinical/DrugCombinationTabs";
export {
  SuggestBrandEmptyState,
  type BrandRequestPayload,
  type BrandRequestSuccessData,
  type SuggestBrandEmptyStateProps,
} from "@/components/clinical/SuggestBrandEmptyState";
export {
  CatalogSourceBadge,
  SourceCitationBadge,
  SourceCitationList,
  type CatalogSourceBadgeProps,
  type SourceCitationBadgeProps,
  type SourceCitationListProps,
} from "@/components/clinical/SourceCitationBadge";
export {
  DisclaimerBanner,
  type DisclaimerBannerProps,
} from "@/components/clinical/DisclaimerBanner";
export {
  extractLactationLevel,
  extractPregnancyCategory,
  formatStrength,
  getCatalogSourceMeta,
  getLactationRiskTone,
  getTgaRiskTone,
  isSafeHttpUrl,
  type CatalogSourceMeta,
  type ClinicalRiskTone,
} from "@/components/clinical/clinical-helpers";
